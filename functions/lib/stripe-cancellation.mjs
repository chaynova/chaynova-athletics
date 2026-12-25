import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    resolvePaymentMode,
    requirePaymentMode,
    validateStripeKey,
    validateStripeSessionId,
    validateStripeObjectMode,
    validateDatabasePaymentMode
} from "./payment-mode.mjs";

import {stripeRequest} from './stripe-api.mjs';

function requireCondition(ok,message){
    if(!ok) throw Error(message);
}

export function verifyCancellationIdentity(
    payment,session,intent,mode="TEST"
){
    requirePaymentMode(mode);
    requireCondition(
        validateDatabasePaymentMode(payment,mode) &&
        payment.currency==='usd' &&
        payment.order_status==='HELD' &&
        ['OPEN','REVIEW_REQUIRED'].includes(
            payment.status
        ) &&
        payment.paid_total_cents===null &&
        typeof payment.order_id==='string' &&
        /^[A-Za-z0-9-]{1,80}$/.test(
            payment.order_id
        ) &&
        Number.isSafeInteger(
            payment.expected_total_cents
        ) &&
        payment.expected_total_cents>0,
        'Invalid local cancellation state'
    );

    requireCondition(
        session?.object==='checkout.session' &&
        validateStripeObjectMode(session,mode) &&
        session.mode==='payment' &&
        session.currency==='usd' &&
        typeof session.id==='string' &&
        validateStripeSessionId(session.id,mode) &&
        session.id===payment.stripe_session_id &&
        session.client_reference_id===payment.order_id &&
        session.metadata?.order_id===payment.order_id &&
        session.expires_at===payment.session_expires_at &&
        ['complete','expired'].includes(session.status),
        'Invalid cancellation session identity'
    );

    const intentId=
        typeof session.payment_intent==='string'
            ?session.payment_intent
            :session.payment_intent?.id;

    requireCondition(
        intent?.object==='payment_intent' &&
        validateStripeObjectMode(intent,mode) &&
        typeof intent.id==='string' &&
        /^pi_[A-Za-z0-9_]+$/.test(intent.id) &&
        intent.id===intentId &&
        intent.metadata?.order_id===payment.order_id &&
        intent.currency==='usd' &&
        intent.capture_method==='manual' &&
        (
            payment.stripe_payment_intent_id===null ||
            payment.stripe_payment_intent_id===intent.id
        ),
        'Invalid cancellation PaymentIntent identity'
    );

    return true;
}

export function verifyCanceledPayment(
    payment,session,intent,mode="TEST"
){
    requirePaymentMode(mode);
    verifyCancellationIdentity(
        payment,session,intent,mode
    );

    requireCondition(
        session.payment_status==='unpaid' &&
        intent.status==='canceled' &&
        intent.amount_received===0 &&
        intent.amount_capturable===0,
        'Cancellation not confirmed'
    );

    return Object.freeze({
        status:'CANCELLATION_VERIFIED',
        mode,
        order_id:payment.order_id,
        session_id:session.id,
        payment_intent_id:intent.id,
        currency:'usd',
        amount_received:0,
        amount_capturable:0,
        cancellation_confirmed:true,
        capture_allowed:false,
        fulfillment_allowed:false
    });
}

export async function retrieveCanceledPayment(
    env,payment,{request=stripeRequest}={}
){
    const mode=resolvePaymentMode(env);
    if(mode==="LIVE" && !liveRuntimeOrSimulation(env,request!==stripeRequest)){
        throw Error("LIVE cancellation retrieval disabled");
    }
    requireCondition(
        validateStripeKey(env?.STRIPE_SECRET_KEY,mode) &&
        validateDatabasePaymentMode(payment,mode) &&
        payment.paid_total_cents===null &&
        ['OPEN','REVIEW_REQUIRED'].includes(
            payment.status
        ) &&
        payment.order_status==='HELD' &&
        typeof payment.stripe_session_id==='string' &&
        validateStripeSessionId(payment.stripe_session_id,mode),
        'Invalid cancellation retrieval'
    );

    const session=await request(
        env,
        'checkout/sessions/'+payment.stripe_session_id
    );

    const intentId=
        typeof session?.payment_intent==='string'
            ?session.payment_intent
            :session?.payment_intent?.id;

    requireCondition(
        session?.object==='checkout.session' &&
        validateStripeObjectMode(session,mode) &&
        session.id===payment.stripe_session_id &&
        session.client_reference_id===payment.order_id &&
        session.metadata?.order_id===payment.order_id &&
        typeof intentId==='string' &&
        /^pi_[A-Za-z0-9_]+$/.test(intentId),
        'Invalid retrieved cancellation identity'
    );

    const intent=await request(
        env,'payment_intents/'+intentId
    );

    return verifyCanceledPayment(
        payment,session,intent,mode
    );
}
