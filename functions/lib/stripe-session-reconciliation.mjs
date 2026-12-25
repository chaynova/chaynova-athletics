import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {
    resolvePaymentMode,
    validateDatabasePaymentMode,
    validateStripeSessionId,
    validateStripeKey
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import {
    validateStoredRequest
} from "./stripe-request-store.mjs";

import {
    validateCheckoutSession
} from "./stripe-checkout.mjs";

import {stripeRequest} from "./stripe-api.mjs";

export function createSessionReconciliation({
    request=stripeRequest
}={}){

    return async function reconcile(
        db,env,orderId,sessionId,
        now=Math.floor(Date.now()/1000)
    ){

        const mode=resolvePaymentMode(env);
        if(
            !paymentRuntimeAllowed(env,mode,{allowLiveSimulation:request!==stripeRequest}) ||
            !validateStripeKey(
                env.STRIPE_SECRET_KEY,mode
            ) ||
            typeof orderId!=="string" ||
            !/^[a-z0-9-]{1,80}$/.test(orderId) ||
            !validateStripeSessionId(sessionId,mode) ||
            !Number.isSafeInteger(now) ||
            now<0
        ){
            throw Error("Recovery unavailable");
        }

        await verifyPaymentDatabase(db,env);

        const payment=await db.prepare(`
            SELECT
                p.*,
                o.subtotal,
                o.shipping,
                o.status AS order_status,
                o.expires AS order_expires,
                r.tax_cents,
                r.total_cents AS receipt_total
            FROM checkout_payments p
            JOIN orders o ON o.id=p.order_id
            JOIN local_checkout_receipts r
                ON r.order_id=o.id
            WHERE p.order_id=?
        `).bind(orderId).first();

        if(
            !payment ||
            payment.order_id!==orderId ||
            !validateDatabasePaymentMode(payment,mode) ||
            payment.currency!=="usd" ||
            payment.order_status!=="HELD" ||
            !["CREATING","REVIEW_REQUIRED","OPEN"]
                .includes(payment.status) ||
            payment.idempotency_key!==
                "checkout-"+orderId ||
            payment.paid_total_cents!==null ||
            payment.stripe_payment_intent_id!==null ||
            (
                payment.stripe_session_id!==null &&
                payment.stripe_session_id!==sessionId
            ) ||
            !Number.isSafeInteger(payment.order_expires) ||
            payment.order_expires<=now ||
            !Number.isSafeInteger(payment.subtotal) ||
            payment.subtotal<=0 ||
            payment.shipping!==0 ||
            !Number.isSafeInteger(payment.tax_cents) ||
            payment.tax_cents<0 ||
            payment.expected_total_cents!==
                payment.subtotal+payment.tax_cents ||
            payment.expected_total_cents!==
                payment.receipt_total
        ){
            throw Error("Reservation requires review");
        }

        const stored=await db.prepare(`
            SELECT *
            FROM stripe_checkout_requests
            WHERE order_id=?
        `).bind(orderId).first();

        await validateStoredRequest(stored,orderId);

        if(
            stored.expires_at!==payment.order_expires ||
            stored.created_at>now
        ){
            throw Error("Stored request mismatch");
        }

        // Retrieve an existing session only.
        // Never create a replacement session.

        const session=await request(
            env,
            "checkout/sessions/"+sessionId,
            {method:"GET"}
        );

        const verified=validateCheckoutSession(
            session,
            {...payment,id:orderId},
            mode
        );

        if(
            verified.id!==sessionId ||
            verified.expires_at!==payment.order_expires ||
            verified.expires_at<=now ||
            session.amount_subtotal!==payment.subtotal ||
            session.payment_intent!==null ||
            (
                payment.session_expires_at!==null &&
                payment.session_expires_at!==
                    verified.expires_at
            )
        ){
            throw Error("Stripe session requires review");
        }

        // Read-only recovery proof.
        // Database transition requires separate verification.

        return Object.freeze({
            status:"SESSION_RECOVERY_VERIFIED",
            mode,
            order_id:orderId,
            session_id:verified.id,
            expires_at:verified.expires_at,
            expected_total_cents:
                payment.expected_total_cents,
            database_write_allowed:false,
            capture_allowed:false,
            fulfillment_allowed:false
        });
    };
}

export const reconcileStripeSession=
    createSessionReconciliation();
