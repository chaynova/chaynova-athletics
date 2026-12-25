import {
    requirePaymentMode,
    validateStripeSessionId,
    validateDatabasePaymentMode,
    expectedDatabaseLivemode
} from "./payment-mode.mjs";

import {
    createPaymentContract
} from "./payment-contract.mjs";

export async function loadReservedPaymentContract(
    db,sessionId,
    now=Math.floor(Date.now()/1000),mode="TEST"
){
    requirePaymentMode(mode);
    if(
        typeof sessionId!=="string" ||
        !validateStripeSessionId(sessionId,mode) ||
        !Number.isSafeInteger(now) ||
        now<0
    ){
        throw Error("Invalid reserved payment request");
    }

    const row=await db.prepare(`
        SELECT
            p.order_id AS id,
            p.status,
            p.idempotency_key,
            p.livemode,
            p.currency,
            p.expected_total_cents,
            p.paid_total_cents,
            p.stripe_session_id,
            p.stripe_payment_intent_id,
            p.session_expires_at,
            o.status AS order_status,
            o.expires,
            o.subtotal,
            o.shipping,
            r.tax_cents,
            r.total_cents AS receipt_total,
            q.snapshot_json,
            q.snapshot_hash,
            q.total_cents AS snapshot_total
        FROM checkout_payments p
        JOIN orders o ON o.id=p.order_id
        JOIN local_checkout_receipts r
          ON r.order_id=o.id
        JOIN local_quote_snapshots q
          ON q.quote_id=o.quote_id
        WHERE p.stripe_session_id=?
          AND p.livemode=?
    `).bind(sessionId,expectedDatabaseLivemode(mode)).first();

    if(
        !row ||
        row.stripe_session_id!==sessionId ||
        !validateDatabasePaymentMode(row,mode) ||
        row.currency!=="usd" ||
        row.order_status!=="HELD" ||
        !["OPEN","REVIEW_REQUIRED"].includes(row.status) ||
        row.paid_total_cents!==null ||
        !Number.isSafeInteger(row.expires) ||
        row.expires!==row.session_expires_at ||
        row.expected_total_cents!==row.receipt_total ||
        row.expected_total_cents!==row.snapshot_total ||
        typeof row.snapshot_json!=="string" ||
        row.snapshot_json.length>32768 ||
        !/^[a-f0-9]{64}$/.test(row.snapshot_hash||"")
    ){
        throw Error("Reserved payment unavailable");
    }

    const claimed=
        row.status==="REVIEW_REQUIRED" &&
        typeof row.stripe_payment_intent_id==="string" &&
        /^pi_[A-Za-z0-9_]+$/.test(
            row.stripe_payment_intent_id
        );

    if(
        (row.status==="OPEN" &&
            row.stripe_payment_intent_id!==null) ||
        (row.status==="REVIEW_REQUIRED" && !claimed) ||
        (!claimed && row.expires<=now)
    ){
        throw Error("Reserved payment requires review");
    }

    const snapshot=JSON.parse(row.snapshot_json);

    const contract=await createPaymentContract(
        row,snapshot,row.snapshot_hash,mode
    );

    return Object.freeze({
        status:"RESERVED_CONTRACT_VERIFIED",
        mode,
        contract:Object.freeze(contract),
        reservation:Object.freeze({
            order_id:row.id,
            order_status:row.order_status,
            livemode:row.livemode,
            snapshot_hash:row.snapshot_hash,
            session_id:row.stripe_session_id,
            expires:row.expires
        }),
        capture_claimed:claimed,
        payment_intent_id:
            row.stripe_payment_intent_id,
        capture_allowed:false,
        fulfillment_allowed:false
    });
}
