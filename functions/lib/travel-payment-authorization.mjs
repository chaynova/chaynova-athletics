import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {resolvePaymentMode,expectedDatabaseLivemode} from "./payment-mode.mjs";
import {verifyReservationRequestIdentity} from "./reservation-request-identity.mjs";
import {sessionHash} from "./checkout-local.mjs";
import {getSession} from "./customer-session.mjs";
import {verifyPaymentDatabase} from "./payment-database-mode.mjs";
import {vipOpeningStatus} from "./vip-opening.mjs";
import {snapshotHash} from "./combined-quote-store.mjs";

import {
    loadTrustedCheckoutPolicy
} from "./trusted-checkout-policy.mjs";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH=/^[a-f0-9]{64}$/;

export function validatePaymentInput(input){
    if(
        !input ||
        typeof input!=="object" ||
        Array.isArray(input) ||
        Object.keys(input).length!==2 ||
        !Object.hasOwn(input,"order_id") ||
        !Object.hasOwn(input,"request_key") ||
        typeof input.order_id!=="string" ||
        !UUID.test(input.order_id) ||
        typeof input.request_key!=="string" ||
        !/^[a-zA-Z0-9-]{1,80}$/.test(input.request_key)
    ){
        throw Error("Invalid payment request");
    }

    return {
        order_id:input.order_id,
        request_key:input.request_key
    };
}

export function createReservedTravelPaymentAuthorizer({allowLiveSimulation=false,loadPolicy=loadTrustedCheckoutPolicy}={}){
 return async function authorizeReservedTravelPayment(db,env,token,raw,now=Math.floor(Date.now()/1000)){
    const mode=resolvePaymentMode(env);
    const input=validatePaymentInput(raw);

    if(
        !paymentRuntimeAllowed(env,mode,{allowLiveSimulation}) ||
        typeof token!=="string" ||
        !HASH.test(token) ||
        !Number.isSafeInteger(now) ||
        now<0 ||
        !vipOpeningStatus(
            true,new Date(now*1000)
        ).active
    ){
        throw Error("Payment unavailable");
    }

    await verifyPaymentDatabase(db,env);

    const policy=await loadPolicy(db,env);

    const session=await getSession(db,token,now);

    if(
        !session ||
        typeof session.owner!=="string" ||
        !session.owner ||
        !Number.isSafeInteger(session.vip) ||
        session.vip<1
    ){
        throw Error("Payment unavailable");
    }

    const digest=await sessionHash(token);

    const row=await db.prepare(`
        SELECT
            o.id,
            o.owner,
            o.fingerprint,
            o.expires,
            r.request_hash,
            r.total_cents,
            p.expected_total_cents,
            q.snapshot_json,
            q.snapshot_hash,
            q.code_id,
            q.discount_bp
        FROM orders o
        JOIN local_checkout_receipts r
            ON r.order_id=o.id
        JOIN checkout_payments p
            ON p.order_id=o.id
        JOIN local_quote_snapshots q
            ON q.quote_id=o.quote_id
        JOIN policy_acceptances a
            ON a.order_id=o.id
        JOIN discount_reservations dr
            ON dr.order_id=o.id
        JOIN discount_codes d
            ON d.id=dr.code_id
        JOIN vip_customers v ON v.id=d.customer_id AND v.active=1
        JOIN local_vip_authorizations va
            ON va.code_id=d.id
        JOIN local_sessions s
            ON s.token_hash=va.token_hash
        WHERE o.id=?
          AND o.owner=?
          AND o.request_key=?
          AND o.status='HELD'
          AND o.expires>?
          AND p.status IN ('CREATING','OPEN')
          AND p.livemode=?
          AND p.currency='usd'
          AND p.paid_total_cents IS NULL
          AND p.stripe_payment_intent_id IS NULL
          AND p.idempotency_key='checkout-'||o.id
          AND r.total_cents=p.expected_total_cents
          AND q.total_cents=r.total_cents
          AND q.discount_type='TRAVEL'
          AND q.final_sale_required=1
          AND q.code_id=d.id
          AND a.policy_id=?
          AND a.owner=o.owner
          AND a.fingerprint=o.fingerprint
          AND a.discount_type='TRAVEL'
          AND a.discount_bp=q.discount_bp
          AND a.age=1
          AND a.terms=1
          AND a.privacy=1
          AND a.final=1
          AND a.completed_at IS NULL
          AND a.payment_ref IS NULL
          AND d.type='TRAVEL'
          AND d.active=1
          AND d.free_shipping=1
          AND d.delivery_method='CHAYNOVA'
          AND d.max_uses=1
          AND d.used_count=0
          AND ROUND(d.discount_percent*100)=q.discount_bp
          AND datetime(d.starts_at)<=datetime(?,'unixepoch')
          AND datetime(d.expires_at)>datetime(?,'unixepoch')
          AND d.customer_id=s.vip
          AND s.owner=o.owner
          AND s.vip=?
          AND s.token_hash=?
          AND s.expires>?
          AND va.expires>?
    `).bind(
        input.order_id,
        session.owner,
        input.request_key,
        now,
        expectedDatabaseLivemode(mode),
        policy.version,
        now,
        now,
        session.vip,
        digest,
        now,
        now
    ).first();

    if(
        !row ||
        row.id!==input.order_id ||
        row.owner!==session.owner ||
        typeof row.request_hash!=="string" ||
        !HASH.test(row.request_hash) ||
        typeof row.snapshot_json!=="string" ||
        row.snapshot_json.length>32768 ||
        await snapshotHash(row.snapshot_json)
            !==row.snapshot_hash
    ){
        throw Error("Payment unavailable");
    }

    const snapshot=JSON.parse(row.snapshot_json);

    if(
        snapshot.mode!==mode ||
        snapshot.owner!==session.owner ||
        snapshot.discount_type!=="TRAVEL" ||
        snapshot.code_id!==row.code_id ||
        snapshot.discount_bp!==row.discount_bp ||
        snapshot.delivery!=="CHAYNOVA" ||
        snapshot.service!=="DIRECT" ||
        snapshot.shipping_cents!==0 ||
        snapshot.final_sale_required!==true ||
        snapshot.total_cents!==row.total_cents ||
        snapshot.total_cents!==row.expected_total_cents
    ){
        throw Error("Payment unavailable");
    }

    const bound=await verifyReservationRequestIdentity(db,token,{orderId:row.id,owner:session.owner,requestKey:input.request_key,mode});
    if(bound!==row.request_hash)throw Error("Payment unavailable");

    return Object.freeze({
        owner:session.owner,
        order_id:row.id,
        request_hash:row.request_hash
    });
 };
}
export const authorizeReservedTravelPayment=createReservedTravelPaymentAuthorizer();
