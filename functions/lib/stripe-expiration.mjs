import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    resolvePaymentMode,
    expectedDatabaseLivemode,
    requirePaymentMode,
    validateStripeKey,
    validateStripeSessionId,
    validateStripeObjectMode,
    validateDatabasePaymentMode
} from "./payment-mode.mjs";

import {stripeRequest} from './stripe-api.mjs';

export function validateExpiredSession(
    session,payment,mode="TEST"
){
    requirePaymentMode(mode);
    if(!payment ||
       !validateDatabasePaymentMode(payment,mode) ||
       payment.currency!=='usd' ||
       payment.order_status!=='HELD' ||
       !['OPEN','REVIEW_REQUIRED'].includes(
           payment.status
       )){
        throw Error('Invalid local payment state');
    }

    if(!session ||
       session.object!=='checkout.session' ||
       !validateStripeObjectMode(session,mode) ||
       session.mode!=='payment' ||
       session.currency!=='usd' ||
       session.status!=='expired' ||
       session.payment_status!=='unpaid'){
        throw Error('Expiration not confirmed');
    }

    if(typeof session.id!=='string' ||
       !validateStripeSessionId(session.id,mode) ||
       session.id!==payment.stripe_session_id ||
       session.client_reference_id!==payment.order_id ||
       session.metadata?.order_id!==payment.order_id ||
       !Number.isSafeInteger(session.expires_at) ||
       session.expires_at!==payment.session_expires_at){
        throw Error('Expiration identity mismatch');
    }

    if(payment.stripe_payment_intent_id!=null ||
       payment.paid_total_cents!=null ||
       session.payment_intent!=null){
        throw Error('Payment intent requires review');
    }

    return true;
}

import {verifyPaymentDatabase} from "./payment-database-mode.mjs";

// Default LIVE entry is blocked; explicit dependency injection is offline-only.
export function createExpirationRecovery({request=stripeRequest}={}){
    return async function recoverPayment(db,env,orderId,now){
        const mode=resolvePaymentMode(env);
        if(mode==="LIVE" && !liveRuntimeOrSimulation(env,request!==stripeRequest)){
            throw Error("LIVE expiration recovery disabled");
        }
        if(!validateStripeKey(env?.STRIPE_SECRET_KEY,mode)){
            throw Error("Invalid recovery credentials");
        }
        if(typeof orderId!=='string' ||
           !/^[A-Za-z0-9-]{1,80}$/.test(orderId) ||
           !Number.isSafeInteger(now) ||
           now<0){
            throw Error('Invalid recovery request');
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

        if(payment.status==='EXPIRED' &&
           payment.order_status==='EXPIRED'){
            return {status:released(payment)?'ALREADY_RELEASED':'REVIEW_REQUIRED'};
        }

        if(payment.status==='PAID'){
            return {status:'PAID_PROTECTED'};
        }

        if(!['OPEN','REVIEW_REQUIRED'].includes(
            payment.status
        ) ||
           payment.order_status!=='HELD' ||
           !validateStripeSessionId(payment.stripe_session_id,mode)){
            return {status:'RESERVATION_PROTECTED'};
        }

        const session=await request(
            env,
            'checkout/sessions/'+payment.stripe_session_id
        );

        if(session?.object!=='checkout.session' ||
            !validateStripeObjectMode(session,mode) ||
            session.mode!=='payment' || session.currency!=='usd' ||
            session.id!==payment.stripe_session_id ||
            session.client_reference_id!==payment.order_id ||
            session.metadata?.order_id!==payment.order_id ||
            session.expires_at!==payment.session_expires_at){
            return {status:'REVIEW_REQUIRED'};
        }

        if(session.status==='complete' ||
           session.payment_status==='paid'){
            return {status:'PAYMENT_PROTECTED'};
        }

        if(session.status==='open'){
            return {status:'STILL_OPEN'};
        }

        try{
            validateExpiredSession(session,payment,mode);
        }catch{
            return {status:'REVIEW_REQUIRED'};
        }

        try{
            const results=await db.batch([
                s(`
                    INSERT INTO checkout_local_guard(ok)
                    SELECT CASE WHEN EXISTS(
                        SELECT 1
                        FROM checkout_payments p
                        JOIN orders o ON o.id=p.order_id
                        WHERE p.order_id=?
                          AND p.stripe_session_id=?
                          AND p.session_expires_at=?
                          AND p.livemode=?
                          AND p.status IN (
                              'OPEN','REVIEW_REQUIRED'
                          )
                          AND p.stripe_payment_intent_id IS NULL
                          AND p.paid_total_cents IS NULL
                          AND o.status='HELD'
                          AND NOT EXISTS(
                              SELECT 1 FROM completed_orders c
                              WHERE c.order_id=p.order_id
                          )
                    ) THEN 1 ELSE 0 END
                `,
                    orderId,
                    payment.stripe_session_id,
                    payment.session_expires_at,
                    livemode
                ),

                s(`
                    UPDATE checkout_payments
                    SET status='EXPIRED',
                        updated_at=max(updated_at,?)
                    WHERE order_id=? AND livemode=?
                      AND status IN ('OPEN','REVIEW_REQUIRED')
                `,now,orderId,livemode),

                s(`INSERT INTO checkout_local_guard(ok) SELECT CASE WHEN changes()=1 THEN 1 ELSE 0 END`),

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
            ]);

            if(
                !Array.isArray(results) ||
                results.length!==10 ||
                results.some(r=>r?.success!==true)
            ){
                throw Error('Expiration batch failed');
            }
        }catch(error){
            const current=await read();

            if(released(current)){
                return {status:'ALREADY_RELEASED'};
            }

            throw Error('Expiration recovery requires reconciliation');
        }

        const final=await read();

        if(!released(final)){
            throw Error('Expiration verification failed');
        }

        return {
            status:'RELEASED',
            order_id:orderId
        };
    };
}

export const recoverExpiredPayment=createExpirationRecovery();
