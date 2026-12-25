import {listStripeCheckoutSessions} from "./stripe-api.mjs";
import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {
    reconcileStripeSession
} from "./stripe-session-reconciliation.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import {
    resolvePaymentMode,
    validateDatabasePaymentMode,
    validateStripeSessionId,
    validateStripeObjectMode,
    validateStripeKey
} from "./payment-mode.mjs";

export function createSessionDiscovery({
    listSessions=listStripeCheckoutSessions,
    reconcile=reconcileStripeSession,
    clock=()=>Math.floor(Date.now()/1000)
}={}){

    return async function discover(db,env,orderId){

        const mode=resolvePaymentMode(env);
        if(
            !paymentRuntimeAllowed(env,mode,{allowLiveSimulation:reconcile!==reconcileStripeSession}) ||
            !validateStripeKey(
                env.STRIPE_SECRET_KEY,mode
            ) ||
            typeof listSessions!=="function" ||
            typeof orderId!=="string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orderId)
        ){
            throw Error("Discovery unavailable");
        }

        await verifyPaymentDatabase(db,env);

        const row=await db.prepare(`
            SELECT p.*,o.status AS order_status,
                   o.expires AS order_expires
            FROM checkout_payments p
            JOIN orders o ON o.id=p.order_id
            WHERE p.order_id=?
        `).bind(orderId).first();

        const now=clock();

        if(
            !row ||
            row.order_id!==orderId ||
            !validateDatabasePaymentMode(row,mode) ||
            row.currency!=="usd" ||
            row.status!=="REVIEW_REQUIRED" ||
            row.order_status!=="HELD" ||
            row.stripe_session_id!==null ||
            row.stripe_payment_intent_id!==null ||
            row.paid_total_cents!==null ||
            row.idempotency_key!=="checkout-"+orderId ||
            !Number.isSafeInteger(row.created_at) ||
            row.created_at>now ||
            !Number.isSafeInteger(row.order_expires) ||
            row.order_expires<=now
        ){
            throw Error("Manual review required");
        }

        const matches=new Set();
        const seen=new Set();

        let cursor=null;
        let finished=false;

        for(let page=0;page<10;page++){

            const result=await listSessions(env,{
                created:{
                    gte:Math.max(0,row.created_at-60),
                    lte:now
                },
                limit:100,
                starting_after:cursor
            });

            if(
                result?.object!=="list" ||
                !Array.isArray(result.data) ||
                result.data.length>100 ||
                typeof result.has_more!=="boolean"
            ){
                throw Error("Invalid discovery response");
            }

            for(const session of result.data){

                if(
                    typeof session?.id!=="string" ||
                    !validateStripeSessionId(session.id,mode) ||
                    !validateStripeObjectMode(session,mode) ||
                    seen.has(session.id)
                ){
                    throw Error("Untrusted discovery result");
                }

                seen.add(session.id);

                const reference=
                    session.client_reference_id===orderId;

                const metadata=
                    session.metadata?.order_id===orderId;

                if(reference || metadata){

                    if(!reference || !metadata){
                        throw Error("Conflicting order identity");
                    }

                    matches.add(session.id);
                }
            }

            if(matches.size>1){
                throw Error("Multiple sessions require review");
            }

            if(!result.has_more){
                finished=true;
                break;
            }

            if(result.data.length===0){
                throw Error("Incomplete discovery");
            }

            cursor=result.data.at(-1).id;
        }

        if(!finished || matches.size!==1){
            throw Error("Manual reconciliation required");
        }

        const sessionId=[...matches][0];

        const proof=await reconcile(
            db,env,orderId,sessionId,clock()
        );

        if(
            proof?.status!=="SESSION_RECOVERY_VERIFIED" ||
            proof.mode!==mode ||
            proof.order_id!==orderId ||
            proof.session_id!==sessionId ||
            !Number.isSafeInteger(proof.expires_at) ||
            proof.expires_at<=clock() ||
            proof.expected_total_cents!==row.expected_total_cents ||
            proof.capture_allowed!==false ||
            proof.fulfillment_allowed!==false ||
            proof.database_write_allowed!==false
        ){
            throw Error("Unverified recovery result");
        }

        return Object.freeze({
            status:"MISSING_SESSION_IDENTIFIED",
            mode,
            order_id:orderId,
            session_id:sessionId,
            database_write_allowed:false,
            capture_allowed:false,
            fulfillment_allowed:false
        });
    };
}
