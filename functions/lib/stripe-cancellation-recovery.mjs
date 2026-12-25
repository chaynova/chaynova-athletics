import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    resolvePaymentMode,
    expectedDatabaseLivemode,
    validateStripeKey,
    validateStripeSessionId
} from "./payment-mode.mjs";
import {stripeRequest} from "./stripe-api.mjs";
import {
    retrieveCanceledPayment
} from './stripe-cancellation.mjs';

import {verifyPaymentDatabase} from "./payment-database-mode.mjs";

// Default LIVE entry is blocked; explicit dependency injection is offline-only.
export function createCancellationRecovery({request=stripeRequest}={}){
    return async function recoverPayment(db,env,orderId,now){
        const mode=resolvePaymentMode(env);
        if(mode==="LIVE" && !liveRuntimeOrSimulation(env,request!==stripeRequest)){
            throw Error("LIVE cancellation recovery disabled");
        }
        if(
            !validateStripeKey(env?.STRIPE_SECRET_KEY,mode) ||
            typeof orderId!=='string' ||
            !/^[A-Za-z0-9-]{1,80}$/.test(orderId) ||
            !Number.isSafeInteger(now) ||
            now<0
        ){
            throw Error('Invalid cancellation recovery request');
        }

        await verifyPaymentDatabase(db,env);
        const livemode=expectedDatabaseLivemode(mode);

        const s=(sql,...args)=>
            db.prepare(sql).bind(...args);

        const read=()=>s(`
            SELECT p.*,o.status AS order_status,
                EXISTS(SELECT 1 FROM inventory_reservations r WHERE r.order_id=p.order_id) AS inventory_held,
                EXISTS(SELECT 1 FROM discount_reservations r WHERE r.order_id=p.order_id) AS discount_held,
                EXISTS(SELECT 1 FROM local_package_reservations r WHERE r.order_id=p.order_id) AS package_held,
                EXISTS(SELECT 1 FROM completed_orders c WHERE c.order_id=p.order_id) AS completed
            FROM checkout_payments p
            JOIN orders o ON o.id=p.order_id
            WHERE p.order_id=? AND p.livemode=?
        `,orderId,livemode).first();

        const released=row=>row?.status==='EXPIRED' &&
            row.order_status==='EXPIRED' && row.paid_total_cents===null &&
            row.inventory_held===0 && row.discount_held===0 &&
            row.package_held===0 && row.completed===0 &&
            validateStripeSessionId(row.stripe_session_id,mode);

        const payment=await read();

        if(!payment){
            return {status:'NOT_FOUND'};
        }

        if(
            payment.status==='EXPIRED' &&
            payment.order_status==='EXPIRED'
        ){
            return {status:released(payment)?'ALREADY_RELEASED':'REVIEW_REQUIRED'};
        }

        if(payment.status==='PAID'){
            return {status:'PAID_PROTECTED'};
        }

        if(
            !['OPEN','REVIEW_REQUIRED'].includes(
                payment.status
            ) ||
            payment.order_status!=='HELD' ||
            payment.paid_total_cents!==null
        ){
            return {status:'RESERVATION_PROTECTED'};
        }

        let proof;

        try{
            proof=await retrieveCanceledPayment(
                env,payment,{request}
            );
        }catch{
            return {status:'REVIEW_REQUIRED'};
        }

        if(
            proof.status!=='CANCELLATION_VERIFIED' ||
            proof.mode!==mode ||
            proof.cancellation_confirmed!==true ||
            proof.order_id!==orderId ||
            proof.session_id!==payment.stripe_session_id ||
            proof.amount_received!==0 ||
            proof.amount_capturable!==0 ||
            proof.capture_allowed!==false ||
            proof.fulfillment_allowed!==false
        ){
            return {status:'REVIEW_REQUIRED'};
        }

        const intentId=proof.payment_intent_id;

        try{
            const batch=[
                s(`
                    INSERT INTO checkout_local_guard(ok)
                    SELECT CASE WHEN EXISTS(
                        SELECT 1
                        FROM checkout_payments p
                        JOIN orders o ON o.id=p.order_id
                        WHERE p.order_id=?
                          AND p.stripe_session_id=?
                          AND p.session_expires_at=?
                          AND p.currency='usd'
                          AND p.livemode=?
                          AND p.status IN (
                              'OPEN','REVIEW_REQUIRED'
                          )
                          AND p.paid_total_cents IS NULL
                          AND (
                              p.stripe_payment_intent_id IS NULL
                              OR p.stripe_payment_intent_id=?
                          )
                          AND o.status='HELD'
                          AND NOT EXISTS(
                              SELECT 1
                              FROM completed_orders c
                              WHERE c.order_id=p.order_id
                          )
                    ) THEN 1 ELSE 0 END
                `,
                    orderId,
                    payment.stripe_session_id,
                    payment.session_expires_at,
                    livemode,
                    intentId
                ),

                s(`
                    UPDATE checkout_payments
                    SET status='EXPIRED',
                        stripe_payment_intent_id=?,
                        updated_at=max(updated_at,?)
                    WHERE order_id=? AND livemode=?
                      AND status IN (
                          'OPEN','REVIEW_REQUIRED'
                      )
                `,intentId,now,orderId,livemode),

                s(`
                    INSERT INTO checkout_local_guard(ok)
                    SELECT CASE WHEN changes()=1
                        THEN 1 ELSE 0 END
                `),

                s(`
                    UPDATE product_variants
                    SET reserved_quantity=
                        reserved_quantity-(
                            SELECT quantity
                            FROM inventory_reservations r
                            WHERE r.order_id=?
                              AND r.variant_id=product_variants.id
                        )
                    WHERE id IN (
                        SELECT variant_id
                        FROM inventory_reservations
                        WHERE order_id=?
                    )
                `,orderId,orderId),

                s(`
                    DELETE FROM inventory_reservations
                    WHERE order_id=?
                `,orderId),

                s(`
                    DELETE FROM discount_reservations
                    WHERE order_id=?
                `,orderId),

                s(`
                    DELETE FROM local_package_reservations
                    WHERE order_id=?
                `,orderId),

                s(`
                    UPDATE orders
                    SET status='EXPIRED'
                    WHERE id=? AND status='HELD'
                `,orderId),

                s(`
                    INSERT INTO checkout_local_guard(ok)
                    SELECT CASE WHEN changes()=1
                        THEN 1 ELSE 0 END
                `),

                s('DELETE FROM checkout_local_guard')
            ];

            const results=await db.batch(batch);

            if(
                !Array.isArray(results) ||
                results.length!==batch.length ||
                results.some(r=>r?.success!==true)
            ){
                throw Error('Cancellation recovery batch failed');
            }

        }catch{
            const current=await read();

            if(
                released(current) &&
                current.stripe_payment_intent_id===intentId
            ){
                return {status:'ALREADY_RELEASED'};
            }

            throw Error(
                'Cancellation recovery requires reconciliation'
            );
        }

        const final=await read();

        if(
            !released(final) ||
            final.stripe_payment_intent_id!==intentId ||
            final.paid_total_cents!==null
        ){
            throw Error('Cancellation recovery verification failed');
        }

        return {
            status:'RELEASED',
            order_id:orderId,
            cancellation_confirmed:true,
            fulfillment_allowed:false
        };
    };
}

export const recoverCanceledPayment=createCancellationRecovery();
