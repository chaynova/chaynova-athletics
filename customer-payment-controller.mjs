import {requireCustomerMode} from "./customer-payment-mode.mjs";
import {
    createCustomerCheckoutAPI,
    validatePaymentRedirect
} from "./customer-checkout-api.mjs";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function validId(value){
    return typeof value==="string" &&
        UUID.test(value);
}

export function createPaymentController({
    expectedMode="TEST",
    api=createCustomerCheckoutAPI({expectedMode}),
    confirmation,
    canContinue,
    onStatus=()=>{},
    clock=()=>Math.floor(Date.now()/1000)
}={}){
    requireCustomerMode(expectedMode);
    let phase="IDLE";
    let pending=null;
    let destination=null;
    let expiresAt=null;

    function snapshot(){
        return Object.freeze({
            phase,
            locked:phase!=="IDLE",
            order_id:pending?.order_id||null,
            request_key:pending?.request_key||null,
            expires_at:expiresAt
        });
    }

    function publish(){
        try{
            onStatus(snapshot());
        }catch{
            // UI failure cannot reset payment state.
        }
    }

    async function start(){
        if(phase!=="IDLE"){
            throw Error("Payment already started");
        }

        if(canContinue()!==true){
            throw Error("Payment unavailable");
        }

        const state=confirmation.snapshot();

        if(state.phase!=="RESERVED"){
            throw Error("Verified reservation required");
        }

        const payload=confirmation.getPaymentRequest();

        if(!payload ||
           !validId(payload.order_id) ||
           !validId(payload.request_key) ||
           payload.order_id!==state.order_id ||
           payload.request_key!==state.request_key){
            throw Error("Invalid reservation references");
        }

        pending=Object.freeze({
            order_id:payload.order_id,
            request_key:payload.request_key
        });

        phase="PAYMENT_PENDING";
        publish();

        try{
            const result=await api.payment({
                ...pending
            });

            const url=validatePaymentRedirect(
                result,pending.order_id,clock(),expectedMode
            );

            if(canContinue()!==true){
                throw Error("Payment continuation unavailable");
            }

            destination=url;
            expiresAt=result.expires_at;
            phase="REDIRECT_READY";

            publish();

            return snapshot();

        }catch{
            destination=null;
            expiresAt=null;
            phase="PAYMENT_UNCERTAIN";

            publish();

            throw Error(
                "Payment could not be verified. "+
                "Do not submit another order."
            );
        }
    }

    function getRedirect(){
        if(phase!=="REDIRECT_READY" ||
           !destination ||
           expiresAt<=clock() ||
           canContinue()!==true){
            throw Error("Payment destination unavailable");
        }

        return destination;
    }

    return Object.freeze({
        start,
        snapshot,
        getRedirect
    });
}
