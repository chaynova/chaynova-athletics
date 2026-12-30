import {stripeRequest} from "./stripe-api.mjs";
import {validateCheckoutSession} from "./stripe-checkout.mjs";
import {resolvePaymentMode,validateStripeKey,validateStripeObjectMode} from "./payment-mode.mjs";
import {paymentRuntimeAllowed} from "./payment-runtime.mjs";

export function createOpenCheckoutResumeVerifier({
    request=stripeRequest,
    clock=()=>Math.floor(Date.now()/1000)
}={}){
    return async function verify(env,row){
        const mode=resolvePaymentMode(env);
        const now=clock();
        if(!paymentRuntimeAllowed(env,mode,{allowLiveSimulation:request!==stripeRequest}) ||
           !validateStripeKey(env.STRIPE_SECRET_KEY,mode) ||
           !Number.isSafeInteger(now) || row.payment_status!=="OPEN" ||
           row.order_status!=="HELD" || row.completed!==0 ||
           row.paid_total_cents!==null || row.stripe_payment_intent_id!==null ||
           row.inventory_held!==1 || row.discount_held!==1 || row.package_held!==0 ||
           row.resume_policy_ok!==1 || row.currency!=="usd" ||
           !Number.isSafeInteger(row.expected_total_cents) || row.expected_total_cents<=0 ||
           row.session_expires_at!==row.order_expires ||
           !Number.isSafeInteger(row.session_expires_at) || row.session_expires_at<=now){
            throw Error("Existing checkout not resumable");
        }
        const session=await request(env,"checkout/sessions/"+row.stripe_session_id,{method:"GET"});
        const verified=validateCheckoutSession(session,{id:row.order_id,livemode:row.livemode},mode);
        if(verified.id!==row.stripe_session_id || verified.expires_at!==row.session_expires_at ||
           session.amount_total!==row.expected_total_cents ||
           !Array.isArray(session.payment_method_types) || session.payment_method_types.length!==1 ||
           session.payment_method_types[0]!=="card" || session.url.length>4096){
            throw Error("Existing checkout contract mismatch");
        }
        // A declined/empty intent can accept another eligible method in its
        // original hosted session. Every potentially authorized state is locked.
        if(session.payment_intent!==null){
            const id=session.payment_intent;
            if(typeof id!=="string" || !/^pi_[A-Za-z0-9_]+$/.test(id)){
                throw Error("Existing checkout identity mismatch");
            }
            const intent=await request(env,"payment_intents/"+id,{method:"GET"});
            if(intent?.object!=="payment_intent" || intent.id!==id ||
               !validateStripeObjectMode(intent,mode) || intent.metadata?.order_id!==row.order_id ||
               intent.currency!=="usd" || intent.capture_method!=="manual" ||
               intent.amount!==row.expected_total_cents || intent.amount_received!==0 ||
               intent.amount_capturable!==0 || intent.status!=="requires_payment_method"){
                throw Error("Existing payment protected");
            }
        }
        if(clock()>=verified.expires_at) throw Error("Existing checkout expired");
        return Object.freeze({checkout_url:verified.url,expires_at:verified.expires_at});
    };
}
export const verifyOpenCheckoutResume=createOpenCheckoutResumeVerifier();
