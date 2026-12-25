import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {resolvePaymentMode} from "./payment-mode.mjs";
import {
    replayTravelReservation
} from "./travel-reservation-replay.mjs";

import {
    validateTravelConfirmationInput,
    verifyTravelConfirmationPolicy
} from "./travel-checkout-confirmation.mjs";

import {
    prepareCheckoutPreviewContext
} from "./travel-checkout-preview.mjs";

import {
    buildPreviewRequest,
    checkoutCustomerFields
} from "./travel-checkout-orchestration.mjs";

import {
    createTravelQuoteWorkflow
} from "./travel-quote.mjs";

import {
    vipOpeningStatus
} from "./vip-opening.mjs";

import {
    hardened
} from "./checkout-local.mjs";

export function createTravelConfirmationReservation({
    workflowFactory=createTravelQuoteWorkflow,
    checkoutEngine=hardened,
    prepareContext=prepareCheckoutPreviewContext,
    replayReservation=replayTravelReservation,
    allowLiveSimulation=false
}={}){
    return async function reserve(db,env,token,raw){
        const mode=resolvePaymentMode(env);
        if(mode==="LIVE" && (!liveRuntimeOrSimulation(env,allowLiveSimulation) || (allowLiveSimulation===true && checkoutEngine===hardened)))throw Error("LIVE reservation disabled");
        if(!vipOpeningStatus(true,new Date()).active)throw Error("VIP opening unavailable");
        const input=validateTravelConfirmationInput(raw);

        const replay=await replayReservation(
            db,env,token,input
        );

        if(replay)return replay;


        const customer=checkoutCustomerFields(
            input.customer
        );

        const workflow=workflowFactory({
            shippingTaxCode:env.SHIPPING_TAX_CODE
        });

        const context=await prepareContext(
            db,env,token,{
                quote_id:input.quote_id,
                request_key:input.request_key,
                customer
            },
            workflow
        );

        if(context.mode!==mode && !(mode==="TEST" && context.mode===undefined))throw Error("Reservation mode mismatch");
        const policy=context.policy;

        const acks=verifyTravelConfirmationPolicy(
            input,policy
        );

        const request={
            ...buildPreviewRequest(context),
            confirmed:input.confirmed,
            acks
        };

        const now=Math.floor(Date.now()/1000);

        if(
            !vipOpeningStatus(
                true,new Date(now*1000)
            ).active ||
            context.snapshot.expires<=now
        ){
            throw Error("Checkout authorization expired");
        }

        return checkoutEngine(
            db,
            token,
            request,
            policy.version,
            now,
            false,
            {
                payment:true,
                preview:false,
                verifiedQuote:context.verified,
                customer,
                env
            }
        );
    };
}
