import {
    requirePaymentMode,
    validateStripeSessionId,
    expectedDatabaseLivemode
} from "./payment-mode.mjs";

export async function claimStripeCapture(
    db,authorization,
    now=Math.floor(Date.now()/1000),mode="TEST"
){
    requirePaymentMode(mode);
    const a=authorization;

    if(
        a?.status!=="authorization_verified" ||
        a.mode!==mode ||
        a.currency!=="usd" ||
        a.capture_performed!==false ||
        a.fulfillment_allowed!==false ||
        !/^[A-Za-z0-9-]{1,80}$/.test(a.order_id||"") ||
        !validateStripeSessionId(a.session_id,mode) ||
        !/^pi_[A-Za-z0-9_]+$/.test(a.payment_intent_id||"") ||
        !/^[a-f0-9]{64}$/.test(a.snapshot_hash||"") ||
        !Number.isSafeInteger(a.amount_to_capture) ||
        a.amount_to_capture<=0 ||
        !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(a.verified_at) ||
        a.verified_at>now ||
        now-a.verified_at>60 ||
        !Number.isSafeInteger(a.reservation_expires) ||
        a.reservation_expires<=now
    ){
        throw Error("Invalid capture authorization");
    }

    const result=await db.prepare(`
        UPDATE checkout_payments
        SET stripe_payment_intent_id=?,
            status='REVIEW_REQUIRED',
            updated_at=max(updated_at,?)
        WHERE order_id=?
          AND stripe_session_id=?
          AND currency='usd'
          AND livemode=?
          AND expected_total_cents=?
          AND session_expires_at=?
          AND session_expires_at>?
          AND status='OPEN'
          AND paid_total_cents IS NULL
          AND stripe_payment_intent_id IS NULL
          AND EXISTS(
              SELECT 1
              FROM orders o
              JOIN local_quote_snapshots q
                ON q.quote_id=o.quote_id
              WHERE o.id=checkout_payments.order_id
                AND o.status='HELD'
                AND o.expires=?
                AND o.expires>?
                AND q.snapshot_hash=?
                AND q.total_cents=?
          )
          AND NOT EXISTS(
              SELECT 1 FROM completed_orders c
              WHERE c.order_id=checkout_payments.order_id
          )
    `).bind(
        a.payment_intent_id,
        now,
        a.order_id,
        a.session_id,
        expectedDatabaseLivemode(mode),
        a.amount_to_capture,
        a.reservation_expires,
        now,
        a.reservation_expires,
        now,
        a.snapshot_hash,
        a.amount_to_capture
    ).run();

    if(result?.success!==true){
        throw Error("Capture claim database failure");
    }

    if(result.meta?.changes!==1){
        return {
            status:"CLAIM_NOT_GRANTED",
            capture_allowed:false,
            fulfillment_allowed:false
        };
    }

    return Object.freeze({
        status:"CAPTURE_CLAIMED",
        mode,
        order_id:a.order_id,
        session_id:a.session_id,
        payment_intent_id:a.payment_intent_id,
        snapshot_hash:a.snapshot_hash,
        amount_to_capture:a.amount_to_capture,
        reservation_expires:a.reservation_expires,
        claimed_at:now,
        idempotency_key:"capture-"+a.order_id,
        capture_allowed:true,
        capture_performed:false,
        fulfillment_allowed:false
    });
}
