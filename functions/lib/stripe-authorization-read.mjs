import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    resolvePaymentMode,
    validateStripeKey,
    validateStripeSessionId,
    validateStripeObjectMode,
    validateDatabasePaymentMode
} from "./payment-mode.mjs";

import {stripeRequest} from "./stripe-api.mjs";
import {verifyStripeAuthorization} from "./stripe-authorization.mjs";

export async function retrieveStripeAuthorization(
    env,contract,reservation,
    {
        request=stripeRequest,
        now=Math.floor(Date.now()/1000)
    }={}
){
    const mode=resolvePaymentMode(env);
    // Actual LIVE Stripe transport remains disabled. Injected transport is for isolated tests.
    if(mode==="LIVE" && !liveRuntimeOrSimulation(env,request!==stripeRequest)){
        throw Error("LIVE authorization retrieval disabled");
    }
    if(
        !validateStripeKey(env?.STRIPE_SECRET_KEY,mode) ||
        contract?.status!=="verified" ||
        contract.mode!==mode ||
        contract.payment_allowed!==false ||
        reservation?.order_id!==contract.order_id ||
        reservation.order_status!=="HELD" ||
        !validateDatabasePaymentMode(reservation,mode) ||
        reservation.snapshot_hash!==contract.snapshot_hash ||
        !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(reservation.expires) ||
        reservation.expires<=now ||
        typeof reservation.session_id!=="string" ||
        !validateStripeSessionId(reservation.session_id,mode)
    ){
        throw Error("Invalid authorization retrieval");
    }

    const session=await request(
        env,
        "checkout/sessions/"+reservation.session_id
    );

    if(
        session?.object!=="checkout.session" ||
        !validateStripeObjectMode(session,mode) ||
        session.id!==reservation.session_id ||
        session.status!=="complete" ||
        session.mode!=="payment" ||
        session.client_reference_id!==contract.order_id ||
        session.metadata?.order_id!==contract.order_id
    ){
        throw Error("Invalid retrieved Checkout session");
    }

    const intentId=
        typeof session.payment_intent==="string"
            ?session.payment_intent
            :session.payment_intent?.id;

    if(
        typeof intentId!=="string" ||
        !/^pi_[A-Za-z0-9_]+$/.test(intentId)
    ){
        throw Error("Invalid retrieved PaymentIntent ID");
    }

    const intent=await request(
        env,
        "payment_intents/"+intentId
    );

    return verifyStripeAuthorization({
        contract,
        reservation,
        session,
        intent,
        now,
        mode
    });
}
