import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    resolvePaymentMode,
    validateStripeKey,
    expectedDatabaseLivemode,
    validateDatabasePaymentMode,
    validateStripeSessionId
} from './payment-mode.mjs';
import {verifyPaymentDatabase} from './payment-database-mode.mjs';
import {stripeRequest} from './stripe-api.mjs';
import {validateCheckoutSession} from './stripe-checkout.mjs';
import {validateStoredRequest} from './stripe-request-store.mjs';

// Default entry point still blocks LIVE before database mutation or transport.
export function createStoredCheckoutSubmitter({request=stripeRequest}={}){
    return async function submitStoredCheckout(db,env,orderId,now){
        if (typeof orderId !== 'string' ||
            !/^[a-zA-Z0-9-]{1,80}$/.test(orderId) ||
            !Number.isSafeInteger(now) ||
            now < 0) {
            throw Error('Invalid payment request');
        }

        const mode = resolvePaymentMode(env);

        // Keep LIVE submission blocked until explicitly released.
        if (mode === 'LIVE' && !liveRuntimeOrSimulation(env,request!==stripeRequest)) {
            throw Error('LIVE checkout submission disabled');
        }

        if(!validateStripeKey(env?.STRIPE_SECRET_KEY,mode))throw Error('Invalid payment credentials');
        await verifyPaymentDatabase(db,env);
        const livemode=expectedDatabaseLivemode(mode);

        const read = ()=>db.prepare(
            'SELECT p.*,o.subtotal,o.shipping,o.expires AS order_expires,o.status AS order_status '+
            'FROM checkout_payments p '+
            'JOIN orders o ON o.id=p.order_id '+
            'WHERE p.order_id=? AND p.livemode=?'
        ).bind(orderId,livemode).first();

        const payment = await read();

        if (!payment ||
            !validateDatabasePaymentMode(payment,mode) ||
            payment.order_status !== 'HELD' ||
            payment.idempotency_key !== 'checkout-'+orderId) {
            throw Error('Payment unavailable');
        }

        const order = {...payment,id:orderId};

        if (payment.status === 'OPEN') {
            if (!validateStripeSessionId(
                payment.stripe_session_id,mode
            )) {
                throw Error('Session environment mismatch');
            }

            const session = await request(
                env,'checkout/sessions/'+payment.stripe_session_id
            );

            const result = validateCheckoutSession(session,order,mode);

            if (result.id !== payment.stripe_session_id ||
                !Number.isSafeInteger(session.amount_subtotal) ||
                session.amount_subtotal !== payment.subtotal ||
                result.expires_at !== payment.session_expires_at ||
                 result.expires_at !== payment.order_expires ||
                result.expires_at <= now) {
                throw Error('Session reconciliation required');
            }

            return result;
        }

        if (payment.status !== 'CREATING') {
            throw Error('Payment reconciliation required');
        }

        const record = await db.prepare(
            'SELECT * FROM stripe_checkout_requests WHERE order_id=?'
        ).bind(orderId).first();

        await validateStoredRequest(record,orderId);

        async function markReview() {
            await db.prepare(
                "UPDATE checkout_payments "+
                "SET status='REVIEW_REQUIRED',"+
                "updated_at=max(updated_at,?) "+
                "WHERE order_id=? AND livemode=? AND status='CREATING'"
            ).bind(now,orderId,livemode).run();
        }

        if (now < record.created_at ||
             record.expires_at !== payment.order_expires ||
             record.expires_at-now < 1800) {
            await markReview();
            throw Error('Payment request window closed');
        }

        try {
            const session = await request(
                env,'checkout/sessions',{
                    method:'POST',
                    params:new URLSearchParams(record.request_body),
                    idempotencyKey:payment.idempotency_key
                }
            );

            const result = validateCheckoutSession(session,order,mode);

            if (result.expires_at !== record.expires_at ||
                !Number.isSafeInteger(session.amount_subtotal) ||
                session.amount_subtotal !== payment.subtotal) {
                throw Error('Stripe session mismatch');
            }

            await db.prepare(
                "UPDATE checkout_payments "+
                "SET status='OPEN',stripe_session_id=?,"+
                "session_expires_at=?,updated_at=max(updated_at,?) "+
                "WHERE order_id=? AND livemode=? AND status='CREATING'"
            ).bind(
                result.id,
                result.expires_at,
                now,
                orderId,livemode
            ).run();

            const saved = await read();

            if (!saved ||
                !validateDatabasePaymentMode(saved,mode) ||
                saved.status !== 'OPEN' ||
                saved.stripe_session_id !== result.id ||
                saved.session_expires_at !== result.expires_at) {
                throw Error('Payment persistence conflict');
            }

            return result;

        } catch(error) {
            await markReview();
            throw Error('Payment reconciliation required');
        }
    };
}

export const submitStoredCheckout=createStoredCheckoutSubmitter();
