import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {
    stripeRequest
} from "./stripe-api.mjs";

import {
    resolvePaymentMode,
    validateStripeSessionId,
    validateDatabasePaymentMode,
    validateStripeObjectMode,
    validateStripeKey
} from "./payment-mode.mjs";

const UUID=
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function requireCondition(value){
    if(!value){
        throw Error("Terminal payment not verified");
    }
}

export function createTerminalVerification({
    request=stripeRequest,
    clock=()=>Math.floor(Date.now()/1000)
}={}){

    return async function verify(env,row){

        const mode=resolvePaymentMode(env);
        requireCondition(
            paymentRuntimeAllowed(env,mode,{allowLiveSimulation:request!==stripeRequest}) &&
            validateStripeKey(
                env.STRIPE_SECRET_KEY,mode
            )
        );

        const now=clock();

        requireCondition(
            Number.isSafeInteger(now) &&
            now>=0 &&
            row &&
            typeof row.order_id==="string" &&
            UUID.test(row.order_id) &&
            validateDatabasePaymentMode(row,mode) &&
            row.currency==="usd" &&
            row.order_status==="EXPIRED" &&
            row.payment_status==="EXPIRED" &&
            row.paid_total_cents===null &&
            row.completed===0 &&
            row.inventory_held===0 &&
            row.discount_held===0 &&
            row.package_held===0 &&
            row.idempotency_key===
                "checkout-"+row.order_id &&
            Number.isSafeInteger(
                row.expected_total_cents
            ) &&
            row.expected_total_cents>0 &&
            typeof row.stripe_session_id==="string" &&
            validateStripeSessionId(row.stripe_session_id,mode) &&
            Number.isSafeInteger(
                row.session_expires_at
            ) &&
            row.session_expires_at>0 &&
            row.session_expires_at<=now &&
            row.session_expires_at===
                row.order_expires
        );

        const session=await request(
            env,
            "checkout/sessions/"+row.stripe_session_id,
            {method:"GET"}
        );

        requireCondition(
            session?.object==="checkout.session" &&
            validateStripeObjectMode(session,mode) &&
            session.mode==="payment" &&
            session.currency==="usd" &&
            session.id===row.stripe_session_id &&
            session.client_reference_id===row.order_id &&
            session.metadata?.order_id===row.order_id &&
            session.expires_at===row.session_expires_at &&
            session.status==="expired" &&
            session.payment_status==="unpaid"
        );

        let terminalState="EXPIRED_WITHOUT_PAYMENT";

        if(session.payment_intent===null){

            requireCondition(
                row.stripe_payment_intent_id===null
            );

        }else{

            const intentId=session.payment_intent;

            requireCondition(
                typeof intentId==="string" &&
                /^pi_[A-Za-z0-9_]+$/.test(intentId) &&
                (
                    row.stripe_payment_intent_id===null ||
                    row.stripe_payment_intent_id===intentId
                )
            );

            const intent=await request(
                env,
                "payment_intents/"+intentId,
                {method:"GET"}
            );

            requireCondition(
                intent?.object==="payment_intent" &&
                intent.id===intentId &&
                validateStripeObjectMode(intent,mode) &&
                intent.currency==="usd" &&
                intent.metadata?.order_id===row.order_id &&
                intent.capture_method==="manual" &&
                intent.status==="canceled" &&
                intent.amount_received===0 &&
                intent.amount_capturable===0
            );

            terminalState="EXPIRED_CANCELED_PAYMENT";
        }

        return Object.freeze({
            status:"TERMINAL_PAYMENT_VERIFIED",
            mode,
            order_id:row.order_id,
            session_id:row.stripe_session_id,
            terminal_state:terminalState,
            verified_at:now,
            unlock_allowed:false,
            replacement_payment_allowed:false,
            capture_allowed:false,
            fulfillment_allowed:false
        });
    };
}

export const verifyTerminalPayment=
    createTerminalVerification();
