import {notifyAfterCompletion} from "./post-completion-notification.mjs";
import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    resolvePaymentMode,
    expectedDatabaseLivemode,
    validateStripeKey,
    validateStripeObjectMode,
    validateStripeSessionId
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import {stripeRequest} from './stripe-api.mjs';
import {createApprovedOrderRecovery} from './stripe-approved-order-recovery.mjs';
import {APPROVED_RECOVERY_PIN} from './stripe-approved-order-recovery-pin.mjs';
import {createStripeCaptureWorkflow} from './stripe-capture-workflow.mjs';
import {validateCapturedIntent} from './stripe-capture.mjs';
import {validatePaidSession} from './stripe-paid-validation.mjs';
import {storeStripeEvent} from './stripe-event-store.mjs';
import {appendCompletionResourceGuards} from './payment-resource-completion.mjs';
import {appendCompletionResourceMutations} from './payment-resource-mutations.mjs';

// Injected transport is for synthetic offline regression tests only.
export function createPaidEventProcessor({request=stripeRequest,recoveryPin=APPROVED_RECOVERY_PIN,clock}={}){
    const processStripeCapture=createStripeCaptureWorkflow({request});
    const approvedRecovery=createApprovedOrderRecovery({request,pin:recoveryPin,...(clock?{clock}:{})});
    return async function processPaidEvent(db,env,event,now){
        const mode=resolvePaymentMode(env);

        if(mode==="LIVE" && !liveRuntimeOrSimulation(env,request!==stripeRequest)){
            throw Error("LIVE order completion disabled");
        }

        if(!validateStripeKey(env?.STRIPE_SECRET_KEY,mode)){
            throw Error("Invalid completion credentials");
        }

        if(!Number.isSafeInteger(now) ||
           now<0 ||
           !event ||
           !validateStripeObjectMode(event,mode) ||
           event.type!=='checkout.session.completed'){
            throw Error('Unsupported payment event');
        }

        const eventSession=event.data?.object;
        const sessionId=eventSession?.id;

        if(eventSession?.object!=='checkout.session' ||
           !validateStripeObjectMode(eventSession,mode) ||
           typeof sessionId!=='string' ||
           !validateStripeSessionId(sessionId,mode)){
            throw Error('Invalid session identity');
        }

        await verifyPaymentDatabase(db,env);

        const livemode=expectedDatabaseLivemode(mode);

        const saved=await storeStripeEvent(
            db,event,now,mode
        );

        if(saved.status==='PROCESSED'){
            return {status:'ALREADY_PROCESSED'};
        }

        if(saved.status!=='RECEIVED' &&
           saved.status!=='REVIEW_REQUIRED'){
            throw Error('Invalid webhook state');
        }

        const stmt=(sql,...args)=>
            db.prepare(sql).bind(...args);

        const order=await stmt(`
            SELECT p.*,
                   o.status AS order_status,
                   o.subtotal,
                   o.shipping,
                   c.tax_cents,
                   c.total_cents,
                   x.address
            FROM checkout_payments p
            JOIN orders o ON o.id=p.order_id
            JOIN local_checkout_receipts c
              ON c.order_id=o.id
            JOIN local_quote_context x
              ON x.quote_id=o.quote_id
            WHERE p.stripe_session_id=?
              AND p.livemode=?
        `,sessionId,livemode).first();

        async function markReview(orderId=null){
            const statements=[];

            if(orderId){
                statements.push(stmt(`
                    UPDATE checkout_payments
                    SET status='REVIEW_REQUIRED',
                        updated_at=max(updated_at,?)
                    WHERE order_id=?
                      AND status='OPEN'
                `,now,orderId));
            }

            statements.push(stmt(`
                UPDATE stripe_webhook_events
                SET status='REVIEW_REQUIRED',
                    order_id=?
                WHERE event_id=?
                  AND status IN (
                      'RECEIVED','REVIEW_REQUIRED'
                  )
            `,orderId,event.id));

            await db.batch(statements);
        }

        if(!order){
            await markReview();
            return {status:'REVIEW_REQUIRED'};
        }

        // Retrieve authoritative information directly from Stripe.
        // Network failures propagate so delivery can be retried.

        const recoveryScope=await approvedRecovery.match(event,order,mode);
        let captureProof=null;

        if(order.status!=='PAID'){
            captureProof=recoveryScope
                ?await approvedRecovery.capture(db,env,order,recoveryScope)
                :await processStripeCapture(db,env,sessionId);

            if(
                captureProof?.status!=='CAPTURE_VERIFIED' ||
                captureProof.mode!==mode ||
                captureProof.order_id!==order.order_id ||
                captureProof.session_id!==sessionId ||
                captureProof.captured_cents!==
                    order.expected_total_cents ||
                captureProof.capture_performed!==true ||
                captureProof.fulfillment_allowed!==false
            ){
                return {status:'REVIEW_REQUIRED'};
            }
        }

        const current=await stmt(`
            SELECT p.*,
                   o.status AS order_status,
                   o.subtotal,
                   o.shipping,
                   c.tax_cents,
                   c.total_cents,
                   x.address,
                   q.snapshot_hash
            FROM checkout_payments p
            JOIN orders o ON o.id=p.order_id
            JOIN local_checkout_receipts c
              ON c.order_id=o.id
            JOIN local_quote_context x
              ON x.quote_id=o.quote_id
            JOIN local_quote_snapshots q
              ON q.quote_id=o.quote_id
            WHERE p.stripe_session_id=?
              AND p.livemode=?
        `,sessionId,livemode).first();

        if(
            !current ||
            current.order_id!==order.order_id ||
            !['REVIEW_REQUIRED','PAID'].includes(
                current.status
            ) ||
            !/^pi_[A-Za-z0-9_]+$/.test(
                current.stripe_payment_intent_id||''
            ) ||
            !/^[a-f0-9]{64}$/.test(
                current.snapshot_hash||''
            )
        ){
            return {status:'REVIEW_REQUIRED'};
        }

        if(captureProof && (
            captureProof.payment_intent_id!==
                current.stripe_payment_intent_id ||
            captureProof.snapshot_hash!==
                current.snapshot_hash ||
            captureProof.captured_cents!==
                current.expected_total_cents
        )){
            return {status:'REVIEW_REQUIRED'};
        }

        const session=await request(
            env,'checkout/sessions/'+sessionId
        );

        const intent=await request(
            env,
            'payment_intents/'+
                current.stripe_payment_intent_id
        );

        let payment;

        try{
            validateCapturedIntent(intent,{
                order_id:current.order_id,
                session_id:sessionId,
                payment_intent_id:
                    current.stripe_payment_intent_id,
                snapshot_hash:current.snapshot_hash,
                amount_to_capture:
                    current.expected_total_cents
            },mode);

            payment=validatePaidSession(
                session,current,mode,recoveryScope?{addressMatcher:recoveryScope.addressMatcher}:{}
            );

            if(
                payment.stripe_payment_intent_id!==
                    current.stripe_payment_intent_id
            ){
                throw Error('Captured intent mismatch');
            }
        }catch{
            await markReview(order.order_id);
            return {status:'REVIEW_REQUIRED'};
        }

        const completed=()=>stmt(`
            SELECT *
            FROM completed_orders
            WHERE order_id=?
        `,payment.order_id).first();

        function matches(record){
            return record &&
                Object.entries(payment).every(
                    ([key,value])=>record[key]===value
                );
        }

        const existing=await completed();

        if(existing){
            if(!matches(existing)){
                await markReview(order.order_id);
                return {status:'REVIEW_REQUIRED'};
            }

            await stmt(`
                UPDATE stripe_webhook_events
                SET status='PROCESSED',
                    processed_at=?,
                    order_id=?
                WHERE event_id=?
                  AND status IN (
                      'RECEIVED','REVIEW_REQUIRED'
                  )
            `,now,payment.order_id,event.id).run();

            return {status:'ALREADY_COMPLETED'};
        }

        try{
            const batch=[];

            appendCompletionResourceGuards(
                db,batch,
                payment.order_id,
                current.snapshot_hash,mode
            );

            batch.push(stmt(`
                INSERT INTO checkout_local_guard(ok)
                SELECT CASE WHEN EXISTS(
                    SELECT 1
                    FROM checkout_payments
                    WHERE order_id=?
                      AND stripe_session_id=?
                      AND stripe_payment_intent_id=?
                      AND expected_total_cents=?
                      AND currency='usd'
                      AND livemode=?
                      AND status='REVIEW_REQUIRED'
                      AND paid_total_cents IS NULL
                ) THEN 1 ELSE 0 END
            `,
                payment.order_id,
                payment.stripe_session_id,
                payment.stripe_payment_intent_id,
                payment.total_cents,
                livemode
            ));

            appendCompletionResourceMutations(
                db,batch,payment.order_id
            );

            batch.push(
                stmt(`
                    UPDATE checkout_payments
                    SET status='PAID',
                        stripe_payment_intent_id=?,
                        paid_total_cents=?,
                        updated_at=max(updated_at,?)
                    WHERE order_id=?
                      AND stripe_session_id=?
                      AND livemode=?
                      AND status='REVIEW_REQUIRED'
                      AND stripe_payment_intent_id=?
                      AND expected_total_cents=?
                      AND paid_total_cents IS NULL
                `,
                    payment.stripe_payment_intent_id,
                    payment.total_cents,
                    now,
                    payment.order_id,
                    payment.stripe_session_id,
                    livemode,
                    payment.stripe_payment_intent_id,
                    payment.total_cents
                ),

                stmt(`
                    INSERT INTO checkout_local_guard(ok)
                    SELECT CASE WHEN changes()=1
                        THEN 1 ELSE 0 END
                `),

                stmt(`
                    INSERT INTO completed_orders (
                        order_id,
                        stripe_session_id,
                        stripe_payment_intent_id,
                        currency,
                        subtotal_cents,
                        shipping_cents,
                        tax_cents,
                        total_cents,
                        livemode,
                        completed_at
                    )
                    VALUES (?,?,?,?,?,?,?,?,?,?)
                `,
                    payment.order_id,
                    payment.stripe_session_id,
                    payment.stripe_payment_intent_id,
                    payment.currency,
                    payment.subtotal_cents,
                    payment.shipping_cents,
                    payment.tax_cents,
                    payment.total_cents,
                    payment.livemode,
                    now
                ),

                stmt(`
                    UPDATE stripe_webhook_events
                    SET status='PROCESSED',
                        processed_at=?,
                        order_id=?
                    WHERE event_id=?
                      AND status IN (
                          'RECEIVED','REVIEW_REQUIRED'
                      )
                `,now,payment.order_id,event.id),

                stmt(`
                    INSERT INTO checkout_local_guard(ok)
                    SELECT CASE WHEN changes()=1
                        THEN 1 ELSE 0 END
                `),

                stmt('DELETE FROM checkout_local_guard')
            );

            const results=await db.batch(batch);

            if(
                !Array.isArray(results) ||
                results.length!==batch.length ||
                results.some(r=>r?.success!==true)
            ){
                throw Error('Atomic completion failed');
            }
        }catch(error){
            // A concurrent webhook may have completed the order.
            const concurrent=await completed();

            if(!matches(concurrent)){
                // Do not acknowledge a failed completion.
                // Preserve reservations and allow retry.
                throw Error('Order completion requires reconciliation');
            }

            await stmt(`
                UPDATE stripe_webhook_events
                SET status='PROCESSED',
                    processed_at=?,
                    order_id=?
                WHERE event_id=?
                  AND status IN (
                      'RECEIVED','REVIEW_REQUIRED'
                  )
            `,now,payment.order_id,event.id).run();

            return {status:'ALREADY_COMPLETED'};
        }

        if(!matches(await completed())){
            throw Error('Completion verification failed');
        }

        return {
            status:'COMPLETED',
            order_id:payment.order_id
        };
    };
}


const processVerifiedPayment=createPaidEventProcessor();

export async function processPaidEvent(
    db,env,event,now
){
    const result=await processVerifiedPayment(
        db,env,event,now
    );

    if(result?.status==="COMPLETED"){
        try{
            await notifyAfterCompletion(
                {...env,CHAYNOVA_DB:db},
                result,
                {
                    request:(url,options)=>
                        fetch(url,options)
                }
            );
        }catch{
            // Notification failures cannot invalidate
            // an already committed payment.
        }
    }

    return result;
}

