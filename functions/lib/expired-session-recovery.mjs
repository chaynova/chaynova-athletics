import {snapshotHash} from "./combined-quote-store.mjs";
import {confirmationFingerprint,sessionHash} from "./checkout-local.mjs";
import {validateCustomerDelivery,normalizeCustomerPhone,normalizeCustomerEmail} from "./customer-delivery.mjs";
import {parseStoredAddress} from "./checkout-address.mjs";
import {getSession} from "./customer-session.mjs";
import {authorizeTravelCheckout} from "./travel-checkout-access.mjs";
import {publicCheckoutState} from "./public-checkout-state.mjs";
import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {resolvePaymentMode,expectedDatabaseLivemode,validateStripeSessionId} from "./payment-mode.mjs";
import {verifyPaymentDatabase} from "./payment-database-mode.mjs";
import {verifyTerminalPayment} from "./stripe-terminal-verification.mjs";
import {vipDiscountBp} from "./vip-discount.mjs";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HEX=/^[a-f0-9]{64}$/;
const TTL=900;

function requireCondition(condition){
    if(!condition) throw Error("Expired checkout recovery unavailable");
}
const isUuid=value=>typeof value==="string" && UUID.test(value);
const isHash=value=>typeof value==="string" && HEX.test(value);
const positive=value=>Number.isSafeInteger(value) && value>0;
const cents=value=>Number.isSafeInteger(value) && value>=0;
const grantHash=code=>snapshotHash("CHAYNOVA/EXPIRED-RECOVERY/v1\0"+code);
const newCode=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),
    b=>b.toString(16).padStart(2,"0")).join("");

// The legacy session-bound recovery path is unchanged. This alternate path
// requires an admin's independent identity verification AND a fresh session
// authorized for the exact original invitation; neither a UUID nor VIP alone
// is accepted as proof. No payment, order or reservation mutation occurs.
const FROM=`
    FROM orders o
    JOIN checkout_payments p ON p.order_id=o.id
    JOIN local_checkout_receipts r ON r.order_id=o.id
    JOIN local_quote_snapshots q ON q.quote_id=o.quote_id
    JOIN policy_acceptances a ON a.order_id=o.id
    JOIN local_order_customers c ON c.order_id=o.id
    JOIN discount_codes d ON d.id=q.code_id
    JOIN vip_customers v ON v.id=d.customer_id
`;
// Checked initially and again inside the same SQL statement that issues or
// consumes the grant. A stale read alone can never authorize recovery.
const CANDIDATE_TERMS=Object.freeze([
    `o.request_key=?`,
    `p.livemode=?`,
    `o.status='EXPIRED'`,
    `p.status='EXPIRED'`,
    `p.currency='usd'`,
    `p.paid_total_cents IS NULL`,
    `p.session_expires_at=o.expires`,
    `o.expires>0`,
    `o.expires<=?`,
    `p.idempotency_key='checkout-'||o.id`,
    `p.expected_total_cents>0`,
    `r.total_cents=p.expected_total_cents`,
    `o.shipping=0`,
    `o.subtotal>0`,
    `r.tax_cents>=0`,
    `o.subtotal+r.tax_cents=r.total_cents`,
    `q.total_cents=r.total_cents`,
    `a.owner=o.owner`,
    `a.fingerprint=o.fingerprint`,
    `a.discount_type='TRAVEL'`,
    `q.discount_type='TRAVEL'`,
    `a.discount_bp=q.discount_bp`,
    `q.final_sale_required=1`,
    `a.age=1`,
    `a.terms=1`,
    `a.privacy=1`,
    `a.final=1`,
    `d.type='TRAVEL'`,
    `d.delivery_method='CHAYNOVA'`,
    `d.free_shipping=1`,
    `d.discount_percent=?/100.0`,
    `d.active=1`,
    `v.active=1`,
    `d.max_uses=1`,
    `d.used_count=0`,
    `datetime(d.starts_at)<=datetime(?,'unixepoch')`,
    `datetime(d.expires_at)>datetime(?,'unixepoch')`,
    `NOT EXISTS(SELECT 1 FROM orders x WHERE x.request_key=o.request_key AND x.id<>o.id)`,
    `NOT EXISTS(SELECT 1 FROM local_sessions s WHERE s.owner=o.owner AND s.expires>?)`,
    `NOT EXISTS(SELECT 1 FROM completed_orders x WHERE x.order_id=o.id)`,
    `NOT EXISTS(SELECT 1 FROM inventory_reservations x WHERE x.order_id=o.id)`,
    `NOT EXISTS(SELECT 1 FROM discount_reservations x WHERE x.order_id=o.id OR x.code_id=d.id)`,
    `NOT EXISTS(SELECT 1 FROM local_package_reservations x WHERE x.order_id=o.id)`,
]);
// D1 imposes an expression-depth limit. Keep the exact terms and binding
// order, but build a balanced binary conjunction instead of a long left-
// associated chain. Every predicate remains in the same atomic statement.
function balancedAnd(terms){
    if(terms.length===1)return terms[0];
    const mid=Math.floor(terms.length/2);
    return "("+balancedAnd(terms.slice(0,mid))+" AND "+balancedAnd(terms.slice(mid))+")";
}
const READ_WHERE=balancedAnd(CANDIDATE_TERMS.map(term=>
    term==="d.discount_percent=?/100.0"
        ?"d.discount_percent=q.discount_bp/100.0":term
));
const PINNED_TERMS=Object.freeze([
    `o.id=?`,
    `o.owner=?`,
    `o.quote_id=?`,
    `o.fingerprint=?`,
    `r.request_hash=?`,
    `r.tax_cents=?`,
    `q.snapshot_hash=?`,
    `q.snapshot_json=?`,
    `a.policy_id=?`,
    `c.customer_name=?`,
    `c.customer_email=?`,
    `c.customer_phone=?`,
    `c.delivery_address=?`,
    `c.delivery_instructions IS ?`,
    `c.delivery_arrangement IS ?`,
    `p.stripe_session_id=?`,
    `p.stripe_payment_intent_id IS ?`,
    `p.session_expires_at=?`,
    `p.expected_total_cents=?`,
    `q.code_id=?`,
    `d.customer_id=?`,
    `q.discount_bp=?`,
    `v.full_name=?`,
    `v.phone=?`,
    `v.email IS ?`,
    `EXISTS(SELECT 1 FROM payment_environment WHERE id=1 AND mode=?)`,
]);
const SELECT=`
    SELECT o.id AS order_id,o.owner,o.quote_id,o.request_key,o.fingerprint,
        o.status AS order_status,o.expires AS order_expires,
        p.status AS payment_status,p.livemode,p.currency,p.expected_total_cents,
        p.paid_total_cents,p.stripe_session_id,p.stripe_payment_intent_id,
        p.session_expires_at,p.idempotency_key,
        0 AS completed,0 AS inventory_held,0 AS discount_held,0 AS package_held,
        r.request_hash,r.total_cents,r.tax_cents AS receipt_tax,
        q.snapshot_json,q.snapshot_hash,q.discount_bp,q.code_id,
        a.policy_id,c.customer_name,c.customer_email,c.customer_phone,c.delivery_address,
        c.delivery_instructions,c.delivery_arrangement,
        d.customer_id,v.full_name AS vip_name,v.phone AS vip_phone,v.email AS vip_email
    `+FROM+" WHERE "+READ_WHERE+" LIMIT 2";

async function loadCandidate(db,mode,requestKey,t){
    requireCondition(isUuid(requestKey));
    const records=await db.prepare(SELECT).bind(
        requestKey,expectedDatabaseLivemode(mode),t,t,t,t
    ).all();
    requireCondition(records?.success===true && records.results?.length===1);
    const row=records.results[0];
    requireCondition(isUuid(row.order_id) && isUuid(row.quote_id) &&
        typeof row.owner==="string" && row.owner.length>0 &&
        row.request_key===requestKey &&
        validateStripeSessionId(row.stripe_session_id,mode) &&
        isHash(row.request_hash) && isHash(row.snapshot_hash) && isHash(row.fingerprint) &&
        typeof row.snapshot_json==="string" && row.snapshot_json.length<=32768 &&
        await snapshotHash(row.snapshot_json)===row.snapshot_hash &&
        positive(row.code_id) && positive(row.customer_id) &&
        vipDiscountBp("TRAVEL",row.discount_bp/100)===row.discount_bp &&
        typeof row.policy_id==="string" && row.policy_id.length>0);
    const q=JSON.parse(row.snapshot_json);
    requireCondition(q.mode===mode && q.owner===row.owner &&
        q.discount_type==="TRAVEL" && q.code_id===row.code_id &&
        q.discount_bp===row.discount_bp && q.delivery==="CHAYNOVA" &&
        q.service==="DIRECT" && q.final_sale_required===true &&
        q.address===row.delivery_address && q.shipping_cents===0 &&
        q.shipping_rate_id===null && q.package_id===null &&
        q.package_code===null && q.parcel===null &&
        cents(q.subtotal_cents) && cents(q.tax_cents) &&
        q.tax_cents===row.receipt_tax && q.total_cents===row.total_cents &&
        q.subtotal_cents+q.tax_cents===q.total_cents &&
        positive(q.total_cents) && positive(q.expires) &&
        Array.isArray(q.items) && q.items.length>0 && q.items.length<=20);
    requireCondition(q.items.every(i=>positive(i.variant_id) &&
        positive(i.quantity) && i.quantity<=100 && cents(i.unit_cents)));
    const items=q.items.map(i=>[i.variant_id,i.quantity,i.unit_cents]).sort((a,b)=>a[0]-b[0]);
    requireCondition(new Set(items.map(i=>i[0])).size===items.length &&
        JSON.stringify(items.map(i=>i.slice(0,2)))===q.cart &&
        items.reduce((sum,[,n,p])=>sum+n*p,0)===q.subtotal_cents);
    const customer=validateCustomerDelivery({
        name:row.customer_name,email:row.customer_email,phone:row.customer_phone,
        address:parseStoredAddress(row.delivery_address),
        delivery_instructions:row.delivery_instructions,delivery_arrangement:row.delivery_arrangement
    });
    // Recompute the exact original confirmation, including customer and policy.
    // The old token is unavailable; the receipt hash is pinned, NOT treated as
    // proof of original token possession. Administrator attestation is required.
    requireCondition(await confirmationFingerprint([
        row.owner,row.quote_id,items,"TRAVEL",row.discount_bp,"CHAYNOVA",0,
        row.policy_id,true,q.address,"DIRECT",q.tax_cents
    ],customer)===row.fingerprint);
    requireCondition(typeof row.vip_name==="string" && row.vip_name.trim().length>0);
    normalizeCustomerPhone(row.vip_phone);
    if(row.vip_email!==null && row.vip_email!=="") normalizeCustomerEmail(row.vip_email);

    const recordHash=await snapshotHash(JSON.stringify([
        mode,row.order_id,row.owner,row.quote_id,row.request_key,row.fingerprint,
        row.request_hash,row.snapshot_hash,row.stripe_session_id,row.stripe_payment_intent_id,
        row.session_expires_at,row.expected_total_cents,row.code_id,row.customer_id,
        row.discount_bp,row.vip_name,row.vip_phone,row.vip_email
    ]));
    return {row,recordHash};
}

// Pin the exact verified state, not merely the order ID. The DB mode is
// rechecked here as well, independently of the request environment.
function atomicCandidate(candidate,mode,t){
    const r=candidate.row;
    return {
        sql:`EXISTS(SELECT 1 ${FROM} WHERE ${balancedAnd([...CANDIDATE_TERMS,...PINNED_TERMS])})`,
        args:[r.request_key,expectedDatabaseLivemode(mode),t,r.discount_bp,t,t,t,
            r.order_id,r.owner,r.quote_id,r.fingerprint,r.request_hash,r.receipt_tax,
            r.snapshot_hash,r.snapshot_json,r.policy_id,r.customer_name,r.customer_email,
            r.customer_phone,r.delivery_address,r.delivery_instructions,r.delivery_arrangement,
            r.stripe_session_id,r.stripe_payment_intent_id,r.session_expires_at,r.expected_total_cents,
            r.code_id,r.customer_id,r.discount_bp,r.vip_name,r.vip_phone,r.vip_email,mode]
    };
}

function locked(mode){
    // No information about another customer's order, contact or grant.
    return Object.freeze({status:"success",mode,state:"UNRESOLVED",checkout_locked:true,
        unlock_allowed:false,replacement_payment_allowed:false,capture_allowed:false,fulfillment_allowed:false});
}

export function createExpiredSessionRecovery({
    verifyTerminal=verifyTerminalPayment,
    readPurchasing=publicCheckoutState,
    authorizeTravel=authorizeTravelCheckout,
    readSession=getSession,
    verifyDatabase=verifyPaymentDatabase,
    clock=()=>Math.floor(Date.now()/1000),
    allowLiveSimulation=false
}={}){
    function time(){
        const t=clock();
        requireCondition(Number.isSafeInteger(t) && t>=0 && t<=Number.MAX_SAFE_INTEGER-TTL);
        return t;
    }
    async function modeFor(db,env){
        const mode=resolvePaymentMode(env);
        requireCondition(paymentRuntimeAllowed(env,mode,{allowLiveSimulation}));
        await verifyDatabase(db,env);
        return mode;
    }
    async function purchasing(env,mode){
        const state=await readPurchasing(env);
        requireCondition(state?.purchasing_enabled===true && state.payment_mode===mode);
    }
    async function terminal(env,mode,r){
        const v=await verifyTerminal(env,r);
        requireCondition(v?.status==="TERMINAL_PAYMENT_VERIFIED" && v.mode===mode &&
            v.order_id===r.order_id && v.session_id===r.stripe_session_id &&
            ["EXPIRED_WITHOUT_PAYMENT","EXPIRED_CANCELED_PAYMENT"].includes(v.terminal_state) &&
            v.unlock_allowed===false && v.replacement_payment_allowed===false &&
            v.capture_allowed===false && v.fulfillment_allowed===false);
    }
    async function review(db,env,requestKey){
        const mode=await modeFor(db,env);
        const c=await loadCandidate(db,mode,requestKey,time());
        await terminal(env,mode,c.row);
        const confirmed=await loadCandidate(db,mode,requestKey,time());
        requireCondition(confirmed.recordHash===c.recordHash);
        const r=confirmed.row;
        return {status:"success",mode,order_id:r.order_id,request_key:r.request_key,
            order_total_cents:r.expected_total_cents,checkout_name:r.customer_name,
            registered_vip:{name:r.vip_name,phone:r.vip_phone,email:r.vip_email},
            state:"IDENTITY_VERIFICATION_REQUIRED",review_reference:confirmed.recordHash,
            issue_command:"RECOVERY/ISSUE/"+r.order_id+"/"+r.request_key+"/"+confirmed.recordHash+"/VERIFIED",
            instruction:"Independently contact the registered VIP using the recorded contact details, confirm this checkout belongs to them, and share a grant only through that verified channel. Do not issue based on a reference alone."};
    }
    async function issue(db,env,orderId,requestKey,reviewReference){
        requireCondition(isUuid(orderId) && isUuid(requestKey) && isHash(reviewReference));
        const mode=await modeFor(db,env);
        await purchasing(env,mode);
        const c=await loadCandidate(db,mode,requestKey,time());
        requireCondition(c.row.order_id===orderId && c.recordHash===reviewReference);
        await terminal(env,mode,c.row);
        await purchasing(env,mode);
        const t=time(), code=newCode(), digest=await grantHash(code);
        const guard=atomicCandidate(c,mode,t);
        // A replacement invalidates the preceding code immediately. No grant
        // may be issued for an active original session or a nonterminal order.
        const wrote=await db.prepare(`
            INSERT INTO checkout_expired_recovery_grants
                (order_id,request_key,mode,grant_hash,record_hash,issued_at,expires_at)
            SELECT ?,?,?,?,?,?,? WHERE ${guard.sql}
            ON CONFLICT(order_id) DO UPDATE SET
                request_key=excluded.request_key,mode=excluded.mode,
                grant_hash=excluded.grant_hash,record_hash=excluded.record_hash,
                issued_at=excluded.issued_at,expires_at=excluded.expires_at,
                consumed_at=NULL,consumed_session_hash=NULL
        `).bind(orderId,requestKey,mode,digest,c.recordHash,t,t+TTL,...guard.args).run();
        requireCondition(wrote?.success===true && wrote.meta?.changes===1);
        return {status:"success",mode,order_id:orderId,request_key:requestKey,
            recovery_code:code,expires_at:t+TTL,
            instruction:"Share this one-time code privately with the independently verified customer. They must re-enter their original TRAVEL invitation and paste the recovery code in the same browser."};
    }
    async function redeem(db,env,token,requestKey,code){
        const mode=resolvePaymentMode(env);
        try{
            await modeFor(db,env);
            requireCondition(isHash(token) && isUuid(requestKey) && isHash(code));
            const digest=await grantHash(code), t=time();
            const grant=await db.prepare(`
                SELECT order_id,request_key,mode,record_hash,issued_at,expires_at
                FROM checkout_expired_recovery_grants
                WHERE grant_hash=? AND request_key=? AND mode=? AND consumed_at IS NULL
                    AND issued_at<=? AND expires_at>?
            `).bind(digest,requestKey,mode,t,t).first();
            requireCondition(grant && isUuid(grant.order_id) && isHash(grant.record_hash));
            const session=await readSession(db,token,t);
            requireCondition(session && typeof session.owner==="string" && session.owner.length>0 &&
                positive(session.vip) && positive(session.expires) && session.expires>t);
            const c=await loadCandidate(db,mode,requestKey,t);
            const r=c.row;
            requireCondition(grant.order_id===r.order_id && grant.record_hash===c.recordHash &&
                session.owner!==r.owner && session.vip===r.customer_id);
            const sessionDigest=await sessionHash(token);
            async function verifyAccess(current){
                await purchasing(env,mode);
                const auth=await authorizeTravel(db,env,{token,address:r.delivery_address,now:current});
                requireCondition(auth?.owner===session.owner && auth.session_hash===sessionDigest &&
                    auth.code_id===r.code_id && auth.discount_bp===r.discount_bp &&
                    auth.discount_type==="TRAVEL" && auth.free_shipping===true &&
                    auth.delivery_method==="CHAYNOVA" && auth.final_sale_required===true &&
                    auth.session_expires===session.expires && auth.session_expires>current);
            }
            await verifyAccess(t);
            await terminal(env,mode,r);
            await verifyAccess(time());
            const current=time(), guard=atomicCandidate(c,mode,current);
            // An atomic compare-and-set only consumes the grant if the old
            // terminal state, current original VIP, session, grant, and mode
            // all still match. Concurrent/replayed attempts cannot succeed.
            const wrote=await db.prepare(`
                UPDATE checkout_expired_recovery_grants
                SET consumed_at=?,consumed_session_hash=?
                WHERE grant_hash=? AND order_id=? AND request_key=? AND mode=?
                    AND record_hash=? AND consumed_at IS NULL
                    AND issued_at<=? AND expires_at>?
                    AND ${guard.sql}
                    AND EXISTS(
                        SELECT 1 FROM local_sessions s
                        JOIN local_vip_authorizations a ON a.token_hash=s.token_hash
                        WHERE s.token_hash=? AND s.owner=? AND s.vip=?
                            AND s.expires=? AND s.expires>? AND a.code_id=? AND a.expires>?
                    )
            `).bind(current,sessionDigest,digest,r.order_id,requestKey,mode,c.recordHash,
                current,current,...guard.args,sessionDigest,session.owner,r.customer_id,
                session.expires,current,r.code_id,current).run();
            requireCondition(wrote?.success===true && wrote.meta?.changes===1);
            return Object.freeze({...locked(mode),state:"RESTART_AUTHORIZED",
                request_key:requestKey,checkout_locked:false,unlock_allowed:true});
        }catch{
            return locked(mode);
        }
    }
    return Object.freeze({review,issue,redeem});
}
export const expiredSessionRecovery=createExpiredSessionRecovery();
