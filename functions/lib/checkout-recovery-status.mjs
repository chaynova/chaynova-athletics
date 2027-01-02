import {auditedVipRestart} from "./vip-lock-override.mjs";
import {verifyOpenCheckoutResume} from "./stripe-resume-verification.mjs";
import {verifyTerminalPayment} from "./stripe-terminal-verification.mjs";
import {authorizeTravelCheckout} from "./travel-checkout-access.mjs";
import {publicCheckoutState} from "./public-checkout-state.mjs";
import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {resolvePaymentMode,validateDatabasePaymentMode,validateStripeSessionId} from "./payment-mode.mjs";
import {verifyReservationRequestIdentity} from "./reservation-request-identity.mjs";
import {
    getSession
} from "./customer-session.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

const UUID=
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function result(state,mode){
    return Object.freeze({
        status:"success",
        mode,
        state,
        checkout_locked:true,
        unlock_allowed:false,
        replacement_payment_allowed:false,
        capture_allowed:false,
        fulfillment_allowed:false
    });
}

export function createCheckoutRecoveryStatus({
    readSession=getSession,
    verifyIdentity=verifyReservationRequestIdentity,
    verifyTerminal=verifyTerminalPayment,
    verifyAuditedRestart=auditedVipRestart,
    verifyResume=verifyOpenCheckoutResume,
    readPurchasing=publicCheckoutState,
    authorizeTravel=authorizeTravelCheckout,
    verifyDatabase=verifyPaymentDatabase,
    clock=()=>Math.floor(Date.now()/1000),
    allowLiveSimulation=false
}={}){

    return async function recoveryStatus(
        db,env,token,requestKey
    ){

        const mode=resolvePaymentMode(env);
        if(
            !paymentRuntimeAllowed(env,mode,{allowLiveSimulation}) ||
            typeof token!=="string" ||
            !/^[a-f0-9]{64}$/.test(token) ||
            typeof requestKey!=="string" ||
            !UUID.test(requestKey)
        ){
            throw Error("Recovery unavailable");
        }

        await verifyDatabase(db,env);

        const now=clock();

        if(!Number.isSafeInteger(now) || now<0){
            throw Error("Recovery unavailable");
        }

        const session=await readSession(
            db,token,now
        );

        if(
            !session ||
            typeof session.owner!=="string" ||
            !session.owner ||
            !Number.isSafeInteger(session.expires) ||
            session.expires<=now
        ){
            // This response is independent of the supplied checkout reference.
            // No order is looked up when the authenticated session has expired.
            return result("SESSION_REQUIRED",mode);
        }

        const readRow=()=>db.prepare(`
            SELECT
                o.id AS order_id,
                o.owner,
                o.quote_id,
                o.request_key,
                o.status AS order_status,
                o.expires AS order_expires,
                p.status AS payment_status,
                p.livemode,
                p.currency,
                p.expected_total_cents,
                p.paid_total_cents,
                p.stripe_session_id,
                p.stripe_payment_intent_id,
                p.session_expires_at,
                p.idempotency_key,
                EXISTS(
                    SELECT 1
                    FROM completed_orders c
                    WHERE c.order_id=o.id
                ) AS completed,
                EXISTS(
                    SELECT 1
                    FROM inventory_reservations r
                    WHERE r.order_id=o.id
                ) AS inventory_held,
                EXISTS(
                    SELECT 1
                    FROM discount_reservations r
                    WHERE r.order_id=o.id
                ) AS discount_held,
                EXISTS(
                    SELECT 1
                    FROM local_package_reservations r
                    WHERE r.order_id=o.id
                ) AS package_held,
                EXISTS(
                    SELECT 1
                    FROM discount_reservations r
                    JOIN discount_codes d ON d.id=r.code_id
                    JOIN vip_customers v ON v.id=d.customer_id
                    JOIN policy_acceptances a ON a.order_id=r.order_id
                    WHERE r.order_id=o.id AND d.type='TRAVEL'
                    AND d.active=1 AND v.active=1
                    AND d.max_uses=1 AND d.used_count=0
                    AND d.delivery_method='CHAYNOVA' AND d.free_shipping=1
                    AND datetime(d.starts_at)<=datetime('now')
                    AND datetime(d.expires_at)>datetime('now')
                    AND a.legal_hold=0 AND a.completed_at IS NULL
                ) AS resume_policy_ok
            FROM orders o
            LEFT JOIN checkout_payments p
                ON p.order_id=o.id
            WHERE o.owner=?
                AND o.request_key=?
        `).bind(
            session.owner,
            requestKey
        ).first();

        // Only an audited, verified early-expiration operation can bypass the
        // old token binding (VIP re-application rotates the session token).
        // Existing ordinary recovery stays unchanged if no exact proof exists.
        const audited=await verifyAuditedRestart(db,env,token,requestKey,session);
        if(audited?.state==="RESTART_AUTHORIZED") return audited;

        const row=await readRow();

        // Missing records do not prove that an
        // interrupted request cannot still commit.

        if(!row){
            return result("UNRESOLVED",mode);
        }

        if(
            row.owner!==session.owner ||
            row.request_key!==requestKey ||
            typeof row.order_id!=="string" ||
            !UUID.test(row.order_id) ||
            !validateDatabasePaymentMode(row,mode) ||
            row.currency!=="usd" ||
            row.idempotency_key!==
                "checkout-"+row.order_id ||
            !Number.isSafeInteger(
                row.expected_total_cents
            ) ||
            row.expected_total_cents<=0
        ){
            return result("MANUAL_REVIEW",mode);
        }

        try{
            await verifyIdentity(db,token,{orderId:row.order_id,owner:session.owner,requestKey,mode});
        }catch{
            // Do not disclose that another session owns a known request key.
            return result("UNRESOLVED",mode);
        }

        if(
            row.payment_status==="PAID" &&
            row.completed===1 &&
            row.paid_total_cents===
                row.expected_total_cents
        ){
            return result("PAYMENT_COMPLETED",mode);
        }

        if(
            row.completed!==0 ||
            row.paid_total_cents!==null
        ){
            return result("MANUAL_REVIEW",mode);
        }

        if(
            row.payment_status==="EXPIRED" &&
            row.order_status==="EXPIRED" &&
            row.inventory_held===0 &&
            row.discount_held===0 &&
            row.package_held===0 &&
            typeof row.stripe_session_id==="string" &&
            validateStripeSessionId(row.stripe_session_id,mode)
        ){
            try {
                const terminal=await verifyTerminal(env,row);

                if(terminal.status!=="TERMINAL_PAYMENT_VERIFIED" ||
                   terminal.mode!==mode ||
                   terminal.order_id!==row.order_id ||
                   terminal.session_id!==row.stripe_session_id){
                    return result("RELEASE_RECORDED",mode);
                }

                const original=await db.prepare(`
                    SELECT q.snapshot_json,c.delivery_address
                    FROM local_quote_snapshots q
                    JOIN orders o ON o.quote_id=q.quote_id
                    JOIN local_order_customers c ON c.order_id=o.id
                    WHERE o.id=? AND o.owner=? AND o.request_key=?
                `).bind(row.order_id,session.owner,requestKey).first();

                if(!original){
                    return result("RELEASE_RECORDED",mode);
                }

                const quote=JSON.parse(original.snapshot_json);
                const currentTime=clock();

                const purchasing=await readPurchasing(env);
                if(purchasing.purchasing_enabled!==true ||
                   purchasing.payment_mode!==mode){
                    return result("RELEASE_RECORDED",mode);
                }

                const auth=await authorizeTravel(db,env,{
                    token,
                    address:original.delivery_address,
                    now:currentTime
                });

                if(auth.owner!==session.owner ||
                   auth.code_id!==quote.code_id ||
                   auth.discount_bp!==quote.discount_bp ||
                   auth.session_expires<=currentTime){
                    return result("RELEASE_RECORDED",mode);
                }

                await verifyIdentity(db,token,{
                    orderId:row.order_id,
                    owner:session.owner,
                    requestKey,
                    mode
                });

                return Object.freeze({
                    ...result("RESTART_AUTHORIZED",mode),
                    request_key:requestKey,
                    checkout_locked:false,
                    unlock_allowed:true
                });

            }catch{
                return result("RELEASE_RECORDED",mode);
            }
        }

        if(
            row.order_status!=="HELD" ||
            row.inventory_held!==1 ||
            row.discount_held!==1 ||
            row.package_held!==0
        ){
            return result("MANUAL_REVIEW",mode);
        }

        if(row.payment_status==="REVIEW_REQUIRED"){
            return result("MANUAL_REVIEW",mode);
        }

        if(row.stripe_payment_intent_id!==null){
            return result("PAYMENT_PROTECTED",mode);
        }

        if(row.payment_status==="CREATING"){
            return result("PAYMENT_PENDING",mode);
        }

        if(
            row.payment_status==="OPEN" &&
            typeof row.stripe_session_id==="string" &&
            validateStripeSessionId(row.stripe_session_id,mode) &&
            Number.isSafeInteger(
                row.session_expires_at
            ) &&
            row.session_expires_at>now &&
            row.session_expires_at===
                row.order_expires
        ){
            // The existing checkout remains locked unless the exact original
            // hosted session is verified as open and without funds authorized.
            // No session creation, expiry, cancellation, capture or release.
            try{
                if(row.resume_policy_ok!==1) return result("MANUAL_REVIEW",mode);
                const purchasing=await readPurchasing(env);
                if(purchasing.purchasing_enabled!==true || purchasing.payment_mode!==mode)
                    return result("EXISTING_CHECKOUT",mode);
                const verified=await verifyResume(env,row);
                const current=await readRow();
                const currentTime=clock();
                const ownerSession=await readSession(db,token,currentTime);
                if(!current || Object.keys(row).some(k=>current[k]!==row[k]) ||
                   !ownerSession || ownerSession.owner!==session.owner ||
                   !Number.isSafeInteger(ownerSession.expires) ||
                   ownerSession.expires<=currentTime ||
                   row.session_expires_at<=currentTime ||
                   verified.expires_at!==row.session_expires_at){
                    return result("PAYMENT_PROTECTED",mode);
                }
                await verifyIdentity(db,token,{orderId:row.order_id,owner:session.owner,requestKey,mode});
                return Object.freeze({
                    ...result("EXISTING_CHECKOUT_RESUMABLE",mode),
                    request_key:requestKey,
                    checkout_url:verified.checkout_url,
                    expires_at:verified.expires_at
                });
            }catch{
                return result("PAYMENT_PROTECTED",mode);
            }
        }

        return result("MANUAL_REVIEW",mode);
    };
}

export const checkoutRecoveryStatus=
    createCheckoutRecoveryStatus();
