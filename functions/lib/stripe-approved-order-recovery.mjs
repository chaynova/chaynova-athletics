import {normalizeAddress,parseStoredAddress,canonicalAddress,stripeShippingAddress,addressesMatch} from "./checkout-address.mjs";
import {loadReservedPaymentContract} from "./stripe-reserved-contract.mjs";
import {verifyStripeAuthorization} from "./stripe-authorization.mjs";
import {validatePaidSession} from "./stripe-paid-validation.mjs";
import {validateCapturedIntent} from "./stripe-capture.mjs";
import {resolvePaymentMode,validateStripeObjectMode,validateStripeSessionId,validateStripeKey} from "./payment-mode.mjs";
import {verifyPaymentDatabase} from "./payment-database-mode.mjs";
import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {stripeRequest} from "./stripe-api.mjs";
import {APPROVED_RECOVERY_PIN} from "./stripe-approved-order-recovery-pin.mjs";

const realClock=()=>Math.floor(Date.now()/1000);
const SUFFIX=Object.freeze({STREET:"ST",ROAD:"RD",AVENUE:"AVE",BOULEVARD:"BLVD",DRIVE:"DR",LANE:"LN",COURT:"CT",PLACE:"PL",TERRACE:"TER",CIRCLE:"CIR",PARKWAY:"PKWY",TRAIL:"TRL",HIGHWAY:"HWY",WAY:"WAY"});
function suffixLine(value){
    const words=value.split(" ");
    if(words.length<2)return null;
    const last=words[words.length-1].replace(/\.$/,"");
    if(!Object.hasOwn(SUFFIX,last)&&!Object.values(SUFFIX).includes(last))return null;
    words[words.length-1]=SUFFIX[last]??last;
    return words.join(" ");
}
export function confirmedSuffixEquivalent(expected,actual){
    try{
        const a=parseStoredAddress(expected),b=normalizeAddress(actual);
        if(["line2","city","state","postal_code","country"].some(k=>a[k]!==b[k]))return false;
        const x=suffixLine(a.line1),y=suffixLine(b.line1);
        return a.line1===b.line1||(x!==null&&x===y);
    }catch{return false}
}
async function hash(value){
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))),v=>v.toString(16).padStart(2,"0")).join("");
}
const linkedIntent=s=>typeof s?.payment_intent==="string"?s.payment_intent:s?.payment_intent?.id;
function insist(condition,message="Approved recovery validation failed"){if(!condition)throw Error(message)}
function validPin(pin){
    return pin&&pin.owner_confirmed_same_location===true&&pin.owner_reported_uncaptured===true&&pin.current_intent_requires_server_verification===true&&
      /^[A-Za-z0-9-]{1,80}$/.test(pin.order_id||"")&&
      ["snapshot_sha256","stripe_session_id_sha256","stripe_event_id_sha256"].every(k=>/^[a-f0-9]{64}$/.test(pin[k]||""))&&
      pin.event_type==="checkout.session.completed"&&Number.isSafeInteger(pin.event_created)&&
      pin.event_created>0&&Number.isSafeInteger(pin.original_expiry)&&pin.event_created<pin.original_expiry&&
      pin.capture_deadline===pin.event_created+86400&&pin.original_expiry<pin.capture_deadline&&
      pin.expected_total_cents===1620&&pin.expected_tax_cents===0&&pin.vip_code_id===20&&pin.vip_discount_percent===88&&
      Array.isArray(pin.variants)&&pin.variants.join(",")==="13,19,28";
}

/*
 * This temporary recovery is deliberately NOT a new checkout or general
 * expiry exception. The signed Stripe event, session, order, snapshot and
 * original expiry are individually pinned. The normal capture path remains
 * unchanged for every other order.
 */
export function createApprovedOrderRecovery({request=stripeRequest,pin=APPROVED_RECOVERY_PIN,clock=realClock}={}){
    const simulated=request!==stripeRequest;
    insist(validPin(pin),"Invalid recovery pin");
    // The factory's synthetic pin is permitted solely with the existing
    // explicitly isolated LIVE simulation transport.
    insist(simulated||(pin===APPROVED_RECOVERY_PIN&&clock===realClock),"Recovery pin or clock substitution prohibited");
    const matchedScopes=new WeakSet();
    const deadline=pin.capture_deadline;

    async function match(event,order,mode){
        if(mode!=="LIVE"||order?.order_id!==pin.order_id)return null;
        const s=event?.data?.object;
        insist(event?.type===pin.event_type&&event.object==="event"&&event.livemode===true&&event.created===pin.event_created&&
            /^[a-zA-Z0-9_]+$/.test(event.id||"")&&await hash(event.id)===pin.stripe_event_id_sha256&&
            s?.object==="checkout.session"&&s.livemode===true&&validateStripeSessionId(s.id,mode)&&
            await hash(s.id)===pin.stripe_session_id_sha256&&s.id===order.stripe_session_id&&
            s.client_reference_id===pin.order_id&&s.metadata?.order_id===pin.order_id&&
            s.mode==="payment"&&s.status==="complete"&&s.currency==="usd"&&s.expires_at===pin.original_expiry&&
            order.session_expires_at===pin.original_expiry&&s.amount_total===pin.expected_total_cents&&
            order.expected_total_cents===pin.expected_total_cents&&order.tax_cents===pin.expected_tax_cents&&
            /^pi_[A-Za-z0-9_]+$/.test(linkedIntent(s)||""),"Approved recovery identity mismatch");
        const eventAddress=canonicalAddress(stripeShippingAddress(s));
        insist(confirmedSuffixEquivalent(order.address,JSON.parse(eventAddress)),"Approved recovery destination differs");
        const expectedAddress=order.address;
        const scope=Object.freeze({
            sessionId:s.id,eventId:event.id,intentId:linkedIntent(s),eventAddress,expectedAddress,
            addressMatcher:(expected,actual)=>expected===expectedAddress&&addressesMatch(eventAddress,actual)&&confirmedSuffixEquivalent(expected,actual),
            authorizationAddressCheck:(contract,actual,actualMode)=>{
                insist(actualMode==="LIVE"&&contract.order_id===pin.order_id&&contract.snapshot_hash===pin.snapshot_sha256&&
                    contract.address===expectedAddress&&confirmedSuffixEquivalent(contract.address,actual),
                    "Approved recovery address mismatch");
                return true;
            }
        });
        matchedScopes.add(scope);
        return scope;
    }

    async function capture(db,env,order,scope){
        const mode=resolvePaymentMode(env);
        insist(mode==="LIVE"&&liveRuntimeOrSimulation(env,simulated)&&validateStripeKey(env.STRIPE_SECRET_KEY,mode),"Approved recovery unavailable");
        await verifyPaymentDatabase(db,env);
        insist(scope&&matchedScopes.has(scope)&&scope.sessionId===order.stripe_session_id&&order.order_id===pin.order_id,"Missing recovery scope");
        const started=clock();
        insist(Number.isSafeInteger(started)&&started>=pin.original_expiry,"Recovery is only for the expired local session");
        // Historical time is used ONLY to prove the original signed event
        // occurred inside the immutable reservation window. Capture below
        // uses fresh Stripe data, a real clock and an explicit deadline.
        const reserved=await loadReservedPaymentContract(db,scope.sessionId,pin.event_created,mode);
        const {contract,reservation}=reserved;
        insist(reserved.status==="RESERVED_CONTRACT_VERIFIED"&&contract.status==="verified"&&
            contract.order_id===pin.order_id&&contract.snapshot_hash===pin.snapshot_sha256&&contract.address===scope.expectedAddress&&
            contract.total_cents===pin.expected_total_cents&&contract.tax_cents===0&&contract.discount_type==="TRAVEL"&&
            contract.discount_bp===8800&&contract.delivery==="CHAYNOVA"&&contract.service==="DIRECT"&&
            contract.shipping_cents===0&&reservation.expires===pin.original_expiry,"Approved contract changed");
        const session=await request(env,"checkout/sessions/"+scope.sessionId);
        insist(session?.id===scope.sessionId&&session.object==="checkout.session"&&session.livemode===true&&
            linkedIntent(session)===scope.intentId&&canonicalAddress(stripeShippingAddress(session))===scope.eventAddress,
            "Current Stripe Checkout differs from confirmed event");
        const intentPath="payment_intents/"+scope.intentId;
        const proofClaim={order_id:pin.order_id,session_id:scope.sessionId,payment_intent_id:scope.intentId,
            snapshot_hash:pin.snapshot_sha256,amount_to_capture:pin.expected_total_cents};
        let intent=await request(env,intentPath);
        const preflight=()=>validatePaidSession({...session,payment_status:"paid"},order,mode,{addressMatcher:scope.addressMatcher});
        // Already-captured funds may be reconciled after the capture deadline,
        // but only if this exact order has the previously persisted claim.
        if(intent?.status==="succeeded"){
            insist(reserved.capture_claimed===true&&reserved.payment_intent_id===scope.intentId&&session.payment_status==="paid",
                "Unclaimed captured payment requires manual review");
            validatePaidSession(session,order,mode,{addressMatcher:scope.addressMatcher});
            return validateCapturedIntent(intent,proofClaim,mode);
        }
        insist(started<=deadline,"Approved recovery capture deadline passed");
        insist(reserved.capture_claimed===false||reserved.payment_intent_id===scope.intentId,"Existing capture claim differs");
        function verifyCurrent(i){
            // All amount, tax, session, intent, card and metadata checks in
            // the original validator still apply. Only the owner-confirmed
            // street-suffix equivalence is scoped to this event.
            const a=verifyStripeAuthorization({contract,reservation,session,intent:i,mode,
                now:pin.event_created,addressCheck:scope.authorizationAddressCheck});
            insist(a.status==="authorization_verified"&&a.payment_intent_id===scope.intentId&&
                a.amount_to_capture===pin.expected_total_cents&&a.snapshot_hash===pin.snapshot_sha256,
                "Approved Stripe authorization changed");
            // Check the other final-session constraints before claiming funds.
            // This is NOT a paid proof; status here is hypothetical only.
            preflight();
        }
        verifyCurrent(intent);
        const claimTime=clock();
        insist(Number.isSafeInteger(claimTime)&&claimTime>=started&&claimTime<=deadline&&claimTime-started<=60,
            "Fresh authorization window passed");
        // Single atomic exact-order claim with the unchanged original expiry.
        // No reservation timestamps, addresses, settings or other orders are
        // updated. The same existing idempotency key is used on retries.
        const guard=`
            order_id=? AND stripe_session_id=? AND currency='usd' AND livemode=1
              AND expected_total_cents=? AND session_expires_at=? AND paid_total_cents IS NULL
              AND ((status='OPEN' AND stripe_payment_intent_id IS NULL)
               OR (status='REVIEW_REQUIRED' AND stripe_payment_intent_id=?))
              AND NOT EXISTS(SELECT 1 FROM completed_orders c WHERE c.order_id=checkout_payments.order_id)
              AND EXISTS(
                SELECT 1 FROM stripe_webhook_events e
                WHERE e.event_id=? AND e.event_type='checkout.session.completed' AND e.livemode=1
                  AND e.received_at=? AND e.processed_at IS NULL AND e.status IN ('RECEIVED','REVIEW_REQUIRED')
                  AND (e.order_id IS NULL OR e.order_id=checkout_payments.order_id)
              )
              AND EXISTS(
                SELECT 1 FROM orders o
                JOIN local_quote_snapshots q ON q.quote_id=o.quote_id
                JOIN local_checkout_receipts r ON r.order_id=o.id
                JOIN local_quote_context x ON x.quote_id=o.quote_id
                JOIN shipping_quotes s ON s.id=o.quote_id
                JOIN local_order_customers u ON u.order_id=o.id
                JOIN policy_acceptances a ON a.order_id=o.id
                WHERE o.id=checkout_payments.order_id AND o.status='HELD' AND o.expires=?
                  AND q.snapshot_hash=? AND q.total_cents=? AND q.code_id=20
                  AND q.discount_type='TRAVEL' AND q.discount_bp=8800 AND q.final_sale_required=1
                  AND r.total_cents=q.total_cents AND r.tax_cents=0
                  AND o.subtotal=q.total_cents AND o.shipping=0 AND s.delivery='CHAYNOVA' AND s.cents=0
                  AND x.tax_cents=0 AND x.taxable_subtotal=o.subtotal AND x.address=? AND u.delivery_address=x.address
                  AND a.discount_type='TRAVEL' AND a.discount_bp=8800 AND a.final=1
                  AND a.policy_id='CN-VIP-2026-12-26-1.0.7'
                  AND a.completed_at IS NULL AND a.payment_ref IS NULL AND a.legal_hold=0 AND a.accepted_at<=?
              )
              AND (SELECT COUNT(*) FROM order_items i WHERE i.order_id=checkout_payments.order_id)=3
              AND (SELECT COALESCE(SUM(i.quantity*i.unit_cents),0) FROM order_items i WHERE i.order_id=checkout_payments.order_id)=?
              AND NOT EXISTS(SELECT 1 FROM order_items i WHERE i.order_id=checkout_payments.order_id AND (i.variant_id NOT IN (13,19,28) OR i.quantity<>1))
              AND (SELECT COUNT(*) FROM inventory_reservations r WHERE r.order_id=checkout_payments.order_id)=3
              AND NOT EXISTS(
                SELECT 1 FROM inventory_reservations r LEFT JOIN product_variants v ON v.id=r.variant_id
                WHERE r.order_id=checkout_payments.order_id AND
                  (r.variant_id NOT IN (13,19,28) OR r.quantity<>1 OR v.id IS NULL OR v.stock_quantity<>1 OR v.reserved_quantity<>1)
              )
              AND EXISTS(SELECT 1 FROM discount_reservations d JOIN discount_codes c ON c.id=d.code_id
                WHERE d.order_id=checkout_payments.order_id AND d.code_id=20
                AND c.type='TRAVEL' AND c.active=1 AND c.used_count=0 AND c.max_uses=1 AND c.discount_percent=88)
              AND NOT EXISTS(SELECT 1 FROM local_package_reservations k WHERE k.order_id=checkout_payments.order_id)
        `;
        const guardArgs=[pin.order_id,scope.sessionId,pin.expected_total_cents,pin.original_expiry,
            scope.intentId,scope.eventId,pin.event_created,pin.original_expiry,pin.snapshot_sha256,pin.expected_total_cents,
            scope.expectedAddress,claimTime,pin.expected_total_cents];
        const claim=await db.prepare("UPDATE checkout_payments SET stripe_payment_intent_id=?,status='REVIEW_REQUIRED',updated_at=max(updated_at,?) WHERE "+guard).bind(scope.intentId,claimTime,...guardArgs).run();
        insist(claim?.success===true&&claim.meta?.changes===1,"Exact approved capture claim unavailable");
        // Fetch again after claim; Stripe's current amount and authorization
        // win over the historical event or any dashboard screenshot.
        intent=await request(env,intentPath);
        if(intent?.status==="succeeded")return validateCapturedIntent(intent,proofClaim,mode);
        verifyCurrent(intent);
        const durable=await db.prepare("SELECT order_id FROM checkout_payments WHERE ("+guard+") AND status='REVIEW_REQUIRED' AND stripe_payment_intent_id=?").bind(...guardArgs,scope.intentId).first();
        insist(durable?.order_id===pin.order_id,"Exact approved capture claim no longer protected");
        const beforeCapture=clock();
        insist(Number.isSafeInteger(beforeCapture)&&beforeCapture>=claimTime&&beforeCapture<=deadline&&beforeCapture-claimTime<=60,
            "Approved recovery capture window passed");
        const captured=await request(env,intentPath+"/capture",{
            method:"POST",idempotencyKey:"capture-"+pin.order_id,
            params:{amount_to_capture:String(pin.expected_total_cents)}
        });
        return validateCapturedIntent(captured,proofClaim,mode);
    }
    return Object.freeze({match,capture});
}
