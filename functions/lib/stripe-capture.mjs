import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    resolvePaymentMode,
    requirePaymentMode,
    validateStripeKey,
    validateStripeSessionId,
    validateStripeObjectMode,
    expectedDatabaseLivemode
} from "./payment-mode.mjs";

import {verifyPaymentDatabase} from "./payment-database-mode.mjs";
import {stripeRequest} from "./stripe-api.mjs";

export function validateCapturedIntent(intent,claim,mode="TEST"){
    requirePaymentMode(mode);
    if(!validateStripeSessionId(claim?.session_id,mode)){
        throw Error("Capture session mode mismatch");
    }
    if(
        intent?.object!=="payment_intent" ||
        intent.id!==claim.payment_intent_id ||
        !validateStripeObjectMode(intent,mode) ||
        intent.metadata?.order_id!==claim.order_id ||
        intent.currency!=="usd" ||
        intent.capture_method!=="manual" ||
        intent.status!=="succeeded" ||
        intent.amount!==claim.amount_to_capture ||
        intent.amount_received!==claim.amount_to_capture ||
        intent.amount_capturable!==0
    ){
        throw Error("Capture requires reconciliation");
    }

    return Object.freeze({
        status:"CAPTURE_VERIFIED",
        mode,
        order_id:claim.order_id,
        session_id:claim.session_id,
        payment_intent_id:intent.id,
        snapshot_hash:claim.snapshot_hash,
        currency:"usd",
        captured_cents:intent.amount_received,
        capture_performed:true,
        fulfillment_allowed:false
    });
}

export async function executeStripeCapture(
    db,env,claim,
    {
        request=stripeRequest,
        clock=()=>Math.floor(Date.now()/1000)
    }={}
){
    const mode=resolvePaymentMode(env);
    // Actual LIVE Stripe transport remains disabled. Injected transport is for isolated tests.
    if(mode==="LIVE" && !liveRuntimeOrSimulation(env,request!==stripeRequest)){
        throw Error("LIVE capture execution disabled");
    }
    const c=claim;
    const now=clock();

    if(
        !validateStripeKey(env?.STRIPE_SECRET_KEY,mode) ||
        c?.status!=="CAPTURE_CLAIMED" ||
        c.mode!==mode ||
        c.capture_allowed!==true ||
        c.capture_performed!==false ||
        c.fulfillment_allowed!==false ||
        !/^[A-Za-z0-9-]{1,80}$/.test(c.order_id||"") ||
        !validateStripeSessionId(c.session_id,mode) ||
        !/^pi_[A-Za-z0-9_]+$/.test(c.payment_intent_id||"") ||
        !/^[a-f0-9]{64}$/.test(c.snapshot_hash||"") ||
        !Number.isSafeInteger(c.amount_to_capture) ||
        c.amount_to_capture<=0 ||
        c.idempotency_key!=="capture-"+c.order_id ||
        !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(c.claimed_at) ||
        c.claimed_at>now ||
        now-c.claimed_at>60 ||
        !Number.isSafeInteger(c.reservation_expires) ||
        c.reservation_expires<=now
    ){
        throw Error("Invalid capture claim");
    }

    await verifyPaymentDatabase(db,env);

    const stored=await db.prepare(`
        SELECT p.order_id
        FROM checkout_payments p
        JOIN orders o ON o.id=p.order_id
        JOIN local_quote_snapshots q
          ON q.quote_id=o.quote_id
        WHERE p.order_id=?
          AND p.stripe_session_id=?
          AND p.stripe_payment_intent_id=?
          AND p.status='REVIEW_REQUIRED'
          AND p.livemode=?
          AND p.currency='usd'
          AND p.expected_total_cents=?
          AND p.paid_total_cents IS NULL
          AND p.session_expires_at=?
          AND o.status='HELD'
          AND o.expires=?
          AND o.expires>?
          AND q.snapshot_hash=?
          AND q.total_cents=?
          AND NOT EXISTS(
              SELECT 1 FROM completed_orders x
              WHERE x.order_id=p.order_id
          )
    `).bind(
        c.order_id,
        c.session_id,
        c.payment_intent_id,
        expectedDatabaseLivemode(mode),
        c.amount_to_capture,
        c.reservation_expires,
        c.reservation_expires,
        now,
        c.snapshot_hash,
        c.amount_to_capture
    ).first();

    if(stored?.order_id!==c.order_id){
        throw Error("Durable capture claim unavailable");
    }

    const path="payment_intents/"+c.payment_intent_id;

    const intent=await request(env,path);

    if(intent?.status==="succeeded"){
        return validateCapturedIntent(intent,c,mode);
    }

    if(
        intent?.object!=="payment_intent" ||
        intent.id!==c.payment_intent_id ||
        !validateStripeObjectMode(intent,mode) ||
        intent.metadata?.order_id!==c.order_id ||
        intent.currency!=="usd" ||
        intent.capture_method!=="manual" ||
        intent.status!=="requires_capture" ||
        intent.amount!==c.amount_to_capture ||
        intent.amount_capturable!==c.amount_to_capture ||
        intent.amount_received!==0 ||
        !Array.isArray(intent.payment_method_types) ||
        intent.payment_method_types.length!==1 ||
        intent.payment_method_types[0]!=="card"
    ){
        throw Error("Payment authorization changed");
    }

    const beforeCapture=clock();

    if(
        !Number.isSafeInteger(beforeCapture) ||
        beforeCapture<now ||
        beforeCapture>=c.reservation_expires ||
        beforeCapture-c.claimed_at>60
    ){
        throw Error("Capture authorization expired");
    }

    const captured=await request(
        env,path+"/capture",{
            method:"POST",
            idempotencyKey:c.idempotency_key,
            params:{
                amount_to_capture:
                    String(c.amount_to_capture)
            }
        }
    );

    return validateCapturedIntent(captured,c,mode);
}
