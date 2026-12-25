import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {resolvePaymentMode,expectedDatabaseLivemode,validateDatabasePaymentMode,validateStripeSessionId} from "./payment-mode.mjs";
import {verifyPaymentDatabase} from "./payment-database-mode.mjs";
import {
    reconcileStripeSession
} from "./stripe-session-reconciliation.mjs";

export function createRecoveryTransition({
    reconcile=reconcileStripeSession,
    clock=()=>Math.floor(Date.now()/1000)
}={}){

    return async function recover(
        db,env,orderId,sessionId
    ){

        const mode=resolvePaymentMode(env);
        if(
            !paymentRuntimeAllowed(env,mode,{allowLiveSimulation:reconcile!==reconcileStripeSession}) ||
            typeof orderId!=="string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orderId) ||
            typeof sessionId!=="string" ||
            !validateStripeSessionId(sessionId,mode)
        ){
            throw Error("Recovery unavailable");
        }

        await verifyPaymentDatabase(db,env);
        const proof=await reconcile(
            db,env,orderId,sessionId,clock()
        );

        const now=clock();

        if(
            proof?.status!=="SESSION_RECOVERY_VERIFIED" ||
            proof.mode!==mode ||
            proof.order_id!==orderId ||
            proof.session_id!==sessionId ||
            proof.database_write_allowed!==false ||
            proof.capture_allowed!==false ||
            proof.fulfillment_allowed!==false ||
            !Number.isSafeInteger(proof.expires_at) ||
            proof.expires_at<=now ||
            !Number.isSafeInteger(
                proof.expected_total_cents
            ) ||
            proof.expected_total_cents<=0
        ){
            throw Error("Invalid recovery proof");
        }

        await db.prepare(`
            UPDATE checkout_payments
            SET status='OPEN',
                stripe_session_id=?,
                session_expires_at=?,
                updated_at=?
            WHERE order_id=?
              AND livemode=?
              AND currency='usd'
              AND status IN (
                  'CREATING','REVIEW_REQUIRED'
              )
              AND idempotency_key=?
              AND expected_total_cents=?
              AND paid_total_cents IS NULL
              AND stripe_payment_intent_id IS NULL
              AND updated_at<=?
              AND (
                  stripe_session_id IS NULL
                  OR stripe_session_id=?
              )
              AND (
                  session_expires_at IS NULL
                  OR session_expires_at=?
              )
              AND EXISTS (
                  SELECT 1 FROM payment_environment
                  WHERE id=1 AND mode=?
              )
              AND EXISTS (
                  SELECT 1 FROM orders o
                  JOIN local_checkout_receipts r
                    ON r.order_id=o.id
                  WHERE o.id=checkout_payments.order_id
                    AND o.status='HELD'
                    AND o.expires=?
                    AND o.expires>?
                    AND o.shipping=0
                    AND o.subtotal>0
                    AND r.tax_cents>=0
                    AND r.total_cents=
                        checkout_payments.expected_total_cents
                    AND o.subtotal+r.tax_cents=
                        r.total_cents
              )
              AND EXISTS (
                  SELECT 1 FROM stripe_checkout_requests s
                  WHERE s.order_id=
                      checkout_payments.order_id
                    AND s.expires_at=?
              )
        `).bind(
            sessionId,
            proof.expires_at,
            now,
            orderId,
            expectedDatabaseLivemode(mode),
            "checkout-"+orderId,
            proof.expected_total_cents,
            now,
            sessionId,
            proof.expires_at,
            mode,
            proof.expires_at,
            now,
            proof.expires_at
        ).run();

        const row=await db.prepare(`
            SELECT p.*,o.status AS order_status,
                   o.expires AS order_expires
            FROM checkout_payments p
            JOIN orders o ON o.id=p.order_id
            WHERE p.order_id=?
        `).bind(orderId).first();

        if(
            !row ||
            row.status!=="OPEN" ||
            !validateDatabasePaymentMode(row,mode) ||
            row.currency!=="usd" ||
            row.idempotency_key!=="checkout-"+orderId ||
            row.order_status!=="HELD" ||
            row.order_expires!==proof.expires_at ||
            row.stripe_session_id!==sessionId ||
            row.session_expires_at!==proof.expires_at ||
            row.expected_total_cents!==
                proof.expected_total_cents ||
            row.paid_total_cents!==null ||
            row.stripe_payment_intent_id!==null ||
            row.order_expires<=clock()
        ){
            throw Error("Recovery requires manual review");
        }

        return Object.freeze({
            status:"SESSION_RECOVERED",
            mode,
            order_id:orderId,
            session_id:sessionId,
            expires_at:proof.expires_at,
            capture_allowed:false,
            fulfillment_allowed:false
        });
    };
}

export const recoverStripePayment=
    createRecoveryTransition();
