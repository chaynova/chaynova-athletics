import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {resolvePaymentMode,validateDatabasePaymentMode,validateStripeSessionId} from "./payment-mode.mjs";
import {verifyPaymentDatabase} from "./payment-database-mode.mjs";
import {
    getSession
} from "./customer-session.mjs";

import {
    loadTrustedCheckoutPolicy
} from "./trusted-checkout-policy.mjs";

import {
    verifyTravelConfirmationPolicy
} from "./travel-checkout-confirmation.mjs";

import {
    buildPreviewRequest,
    checkoutCustomerFields
} from "./travel-checkout-orchestration.mjs";

import {
    hardened
} from "./checkout-local.mjs";

export function createTravelReservationReplay({allowLiveSimulation=false,checkoutEngine=hardened,loadPolicy=loadTrustedCheckoutPolicy}={}){
 return async function replayTravelReservation(db,env,token,input){
    const mode=resolvePaymentMode(env);
    if(mode==="LIVE" && (!liveRuntimeOrSimulation(env,allowLiveSimulation) || (allowLiveSimulation===true && checkoutEngine===hardened)))throw Error("LIVE replay disabled");
    await verifyPaymentDatabase(db,env);
    const now=Math.floor(Date.now()/1000);

    const policy=await loadPolicy(
        db,env
    );

    const acks=verifyTravelConfirmationPolicy(
        input,policy
    );

    const session=await getSession(db,token,now);

    if(!session){
        throw Error("Reservation session unavailable");
    }

    const order=await db.prepare(`
        SELECT id,owner,quote_id,status,expires
        FROM orders
        WHERE owner=? AND request_key=?
    `).bind(
        session.owner,input.request_key
    ).first();

    if(!order)return null;

    if(
        order.quote_id!==input.quote_id ||
        order.status!=="HELD" ||
        order.expires<=now
    ){
        throw Error("Reservation replay conflict");
    }

    const row=await db.prepare(`
        SELECT
            q.snapshot_json,
            q.snapshot_hash,
            a.owner AS accepted_owner,
            a.policy_id,
            a.fingerprint,
            a.discount_type,
            a.discount_bp,
            a.age,
            a.terms,
            a.privacy,
            a.final,
            p.status AS payment_status,
            p.livemode,
            p.expected_total_cents,
            p.idempotency_key,
            p.currency,
            p.stripe_session_id,
            p.session_expires_at,
            sq.owner AS quote_owner
        FROM orders o
        JOIN shipping_quotes sq
            ON sq.id=o.quote_id
        JOIN local_quote_snapshots q
            ON q.quote_id=o.quote_id
        JOIN policy_acceptances a
            ON a.order_id=o.id
        JOIN checkout_payments p
            ON p.order_id=o.id
        WHERE o.id=? AND o.owner=?
    `).bind(
        order.id,session.owner
    ).first();

    if(
        !row ||
        row.accepted_owner!==session.owner ||
        row.quote_owner!==session.owner ||
        row.currency!=="usd" ||
        row.policy_id!==policy.version ||
        row.fingerprint!==input.confirmed ||
        row.discount_type!=="TRAVEL" ||
        row.age!==1 ||
        row.terms!==1 ||
        row.privacy!==1 ||
        row.final!==1 ||
        !validateDatabasePaymentMode(row,mode) ||
        row.idempotency_key!=="checkout-"+order.id ||
        !["CREATING","OPEN"].includes(
            row.payment_status
        )
    ){
        throw Error("Reservation replay conflict");
    }

    if(row.payment_status==="CREATING" &&
        (row.stripe_session_id!==null ||
         row.session_expires_at!==null)
    ){
        throw Error("Invalid creating payment");
    }

    if(row.payment_status==="OPEN" &&
        (
            typeof row.stripe_session_id!=="string" ||
            !validateStripeSessionId(row.stripe_session_id,mode) ||
            !Number.isSafeInteger(row.session_expires_at) ||
            row.session_expires_at<=now ||
            row.session_expires_at>order.expires
        )
    ){
        throw Error("Invalid open payment");
    }

    const bytes=await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(row.snapshot_json)
    );

    const digest=Array.from(
        new Uint8Array(bytes),
        x=>x.toString(16).padStart(2,"0")
    ).join("");

    if(digest!==row.snapshot_hash){
        throw Error("Reservation quote integrity");
    }

    const snapshot=JSON.parse(row.snapshot_json);

    if(
        snapshot.owner!==session.owner ||
        snapshot.mode!==mode ||
        snapshot.discount_bp!==row.discount_bp ||
        snapshot.total_cents!==row.expected_total_cents
    ){
        throw Error("Reservation pricing conflict");
    }

    const request={
        ...buildPreviewRequest({
            input,policy,snapshot
        }),
        confirmed:input.confirmed,
        acks
    };

    return checkoutEngine(
        db,token,request,policy.version,
        Math.floor(Date.now()/1000),false,
        {
            payment:true,
            replayOnly:true,
            customer:checkoutCustomerFields(input.customer),
            env
        }
    );
 };
}
export const replayTravelReservation=createTravelReservationReplay();
