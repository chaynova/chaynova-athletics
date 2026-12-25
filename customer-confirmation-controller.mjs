import {requireCustomerMode} from "./customer-payment-mode.mjs";
import {
    buildConfirmationRequest,
    buildPaymentRequest
} from "./customer-checkout-request.mjs";

import {
    createCustomerCheckoutAPI
} from "./customer-checkout-api.mjs";

import {
    VERSION as POLICY_VERSION,
    DIGEST as POLICY_DIGEST
} from "./customer-policy-contract.mjs";

export function createConfirmationController({
    expectedMode="TEST",
    api=createCustomerCheckoutAPI({expectedMode}),
    canShop,
    getReview,
    getAcknowledgments,
    onStatus=()=>{},
    clock=()=>Math.floor(Date.now()/1000)
}={}){
    requireCustomerMode(expectedMode);
    let phase="IDLE";
    let pending=null;
    let reservation=null;
    let paymentRequest=null;

    function snapshot(){
        return Object.freeze({
            phase,
            locked:phase!=="IDLE",
            request_key:pending?.request_key||null,
            order_id:reservation?.order_id||null
        });
    }

    function publish(){
        try{
            onStatus(snapshot());
        }catch{
            // UI errors must not reset reservation state.
        }
    }

    async function confirm(){
        if(phase!=="IDLE"){
            throw Error("Confirmation already started");
        }

        if(canShop()!==true){
            throw Error("Purchasing unavailable");
        }

        const current=getReview();

        if(!current?.review || !current?.request){
            throw Error("Verified review required");
        }

        const review=structuredClone(current.review);
        const request=structuredClone(current.request);

        if(review.status!=="preview_ready" ||
           review.mode!==expectedMode ||
           review.discount_type!=="TRAVEL" ||
           review.final_sale!==true ||
           review.payment_allowed!==false ||
           review.policy_version!==POLICY_VERSION ||
           review.policy_digest!==POLICY_DIGEST ||
           review.quote_id!==request.quote_id ||
           review.request_key!==request.request_key ||
           !Number.isSafeInteger(review.total_cents) ||
           review.total_cents<=0 ||
           !Number.isSafeInteger(review.expires_at) ||
           review.expires_at<=clock()){
            throw Error("Verified review unavailable");
        }

        const payload=buildConfirmationRequest(
            request,
            review,
            getAcknowledgments()
        );

        const expectedTotal=review.total_cents;
        pending=structuredClone(payload);
        phase="CONFIRMING";
        publish();

        try{
            const result=await api.confirm(
                structuredClone(pending)
            );

            paymentRequest=buildPaymentRequest(
                result,
                pending,
                expectedTotal,expectedMode
            );

            reservation=structuredClone(result);
            phase="RESERVED";
            publish();

            return snapshot();

        }catch{
            phase="CONFIRMATION_UNCERTAIN";
            publish();

            throw Error(
                "Confirmation could not be verified. "+
                "Do not submit another order."
            );
        }
    }

    function getPaymentRequest(){
        if(phase!=="RESERVED" || !paymentRequest){
            throw Error("Reservation unavailable");
        }

        return structuredClone(paymentRequest);
    }

    return Object.freeze({
        confirm,
        snapshot,
        getPaymentRequest
    });
}
