import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {verifyPaymentDatabase} from "./payment-database-mode.mjs";

import {
    resolvePaymentMode,
    validateStripeKey,
    validateStripeSessionId,
    validateStripeObjectMode
} from "./payment-mode.mjs";

import {
    loadReservedPaymentContract
} from "./stripe-reserved-contract.mjs";

import {
    retrieveStripeAuthorization
} from "./stripe-authorization-read.mjs";

import {
    claimStripeCapture
} from "./stripe-capture-claim.mjs";

import {
    executeStripeCapture,
    validateCapturedIntent
} from "./stripe-capture.mjs";

import {
    stripeRequest
} from "./stripe-api.mjs";

export function createStripeCaptureWorkflow({
    load=loadReservedPaymentContract,
    authorize=retrieveStripeAuthorization,
    claim=claimStripeCapture,
    capture=executeStripeCapture,
    request=stripeRequest,
    clock=()=>Math.floor(Date.now()/1000)
}={}){
    return async function processCapture(
        db,env,sessionId
    ){
        const mode=resolvePaymentMode(env);
        // Actual LIVE Stripe transport remains disabled. Injected transport is for isolated tests.
        if(mode==="LIVE" && !liveRuntimeOrSimulation(env,request!==stripeRequest)){
            throw Error("LIVE capture workflow disabled");
        }
        if(
            !validateStripeKey(env?.STRIPE_SECRET_KEY,mode) ||
            typeof sessionId!=="string" ||
            !validateStripeSessionId(sessionId,mode)
        ){
            throw Error("Invalid sandbox capture request");
        }

        const now=clock();

        if(!Number.isSafeInteger(now)||now<0){
            throw Error("Invalid capture clock");
        }

        await verifyPaymentDatabase(db,env);

        const reserved=await load(db,sessionId,now,mode);

        if(
            reserved?.status!=="RESERVED_CONTRACT_VERIFIED" ||
            reserved.mode!==mode ||
            reserved.capture_allowed!==false ||
            reserved.fulfillment_allowed!==false ||
            reserved.reservation?.session_id!==sessionId ||
            reserved.contract?.status!=="verified" ||
            reserved.contract.mode!==mode ||
            reserved.contract.order_id!==
                reserved.reservation.order_id ||
            reserved.contract.snapshot_hash!==
                reserved.reservation.snapshot_hash
        ){
            throw Error("Invalid reserved payment contract");
        }

        const contract=reserved.contract;
        const reservation=reserved.reservation;

        if(reserved.capture_claimed===true){
            const intentId=reserved.payment_intent_id;

            if(
                typeof intentId!=="string" ||
                !/^pi_[A-Za-z0-9_]+$/.test(intentId)
            ){
                throw Error("Invalid stored PaymentIntent");
            }

            const session=await request(
                env,"checkout/sessions/"+sessionId
            );

            const linkedIntent=
                typeof session?.payment_intent==="string"
                    ?session.payment_intent
                    :session?.payment_intent?.id;

            if(
                session?.object!=="checkout.session" ||
                session.id!==sessionId ||
                !validateStripeObjectMode(session,mode) ||
                session.status!=="complete" ||
                session.mode!=="payment" ||
                session.client_reference_id!==contract.order_id ||
                session.metadata?.order_id!==contract.order_id ||
                linkedIntent!==intentId
            ){
                throw Error("Stored capture identity mismatch");
            }

            const intent=await request(
                env,"payment_intents/"+intentId
            );

            if(intent?.status!=="succeeded"){
                return {
                    status:"RECONCILIATION_REQUIRED",
                    order_id:contract.order_id,
                    capture_performed:false,
                    fulfillment_allowed:false
                };
            }

            return validateCapturedIntent(intent,{
                order_id:contract.order_id,
                session_id:sessionId,
                payment_intent_id:intentId,
                snapshot_hash:contract.snapshot_hash,
                amount_to_capture:contract.total_cents
            },mode);
        }

        if(reserved.capture_claimed!==false){
            throw Error("Unknown capture claim state");
        }

        const authorization=await authorize(
            env,contract,reservation,{
                request,
                now:clock()
            }
        );

        if(
            authorization?.status!=="authorization_verified" ||
            authorization.mode!==mode ||
            authorization.order_id!==contract.order_id ||
            authorization.session_id!==sessionId ||
            authorization.snapshot_hash!==contract.snapshot_hash ||
            authorization.amount_to_capture!==contract.total_cents
        ){
            throw Error("Authorization contract mismatch");
        }

        const claimed=await claim(
            db,authorization,clock(),mode
        );

        if(claimed?.status==="CLAIM_NOT_GRANTED"){
            return {
                status:"RECONCILIATION_REQUIRED",
                order_id:contract.order_id,
                capture_performed:false,
                fulfillment_allowed:false
            };
        }

        if(
            claimed?.status!=="CAPTURE_CLAIMED" ||
            claimed.mode!==mode ||
            claimed.capture_allowed!==true ||
            claimed.order_id!==contract.order_id ||
            claimed.session_id!==sessionId ||
            claimed.payment_intent_id!==
                authorization.payment_intent_id ||
            claimed.snapshot_hash!==contract.snapshot_hash ||
            claimed.amount_to_capture!==contract.total_cents
        ){
            throw Error("Capture claim contract mismatch");
        }

        return capture(db,env,claimed,{
            request,clock
        });
    };
}

export const processStripeCapture=
    createStripeCaptureWorkflow();
