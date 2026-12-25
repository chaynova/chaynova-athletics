import {requireCustomerMode} from "./customer-payment-mode.mjs";
import {
    createConfirmationController
} from "./customer-confirmation-controller.mjs";

import {
    createPaymentController
} from "./customer-payment-controller.mjs";

import {
    createCustomerCheckoutAPI
} from "./customer-checkout-api.mjs";

export function createPaymentWorkflow({
    expectedMode="TEST",
    api=createCustomerCheckoutAPI({expectedMode}),
    canShop,
    canContinue,
    getReview,
    getAcknowledgments,
    onStatus=()=>{},
    clock=()=>Math.floor(Date.now()/1000)
}={}){
    requireCustomerMode(expectedMode);
    let phase="IDLE";
    let active=false;
    let navigationAllowed=true;
    let confirmation;
    let payment;

    function snapshot(){
        const c=confirmation?.snapshot();
        const p=payment?.snapshot();

        return Object.freeze({
            phase,
            locked:phase!=="IDLE",
            busy:active,
            request_key:c?.request_key||null,
            order_id:c?.order_id||null,
            expires_at:p?.expires_at||null
        });
    }

    function publish(){
        try{
            onStatus(snapshot());
        }catch{
            // UI failures cannot unlock checkout.
        }
    }

    confirmation=createConfirmationController({
        api,expectedMode,
        canShop,
        getReview,
        getAcknowledgments,
        clock,
        onStatus:s=>{
            phase=s.phase;
            publish();
        }
    });

    payment=createPaymentController({
        api,expectedMode,
        confirmation,
        clock,
        canContinue:()=>
            navigationAllowed &&
            canContinue()===true,
        onStatus:s=>{
            phase=s.phase;
            publish();
        }
    });

    async function start(){
        if(active || phase!=="IDLE"){
            throw Error("Checkout already started");
        }

        if(!navigationAllowed ||
           canShop()!==true ||
           canContinue()!==true){
            throw Error("Checkout unavailable");
        }

        active=true;

        try{
            await confirmation.confirm();

            if(!navigationAllowed ||
               canContinue()!==true){
                phase="RESERVATION_HELD";
                throw Error("Payment continuation unavailable");
            }

            await payment.start();

            return payment.getRedirect();

        }catch{
            const c=confirmation.snapshot();
            const p=payment.snapshot();

            if(p.phase==="PAYMENT_UNCERTAIN" ||
               p.phase==="PAYMENT_PENDING" ||
               p.phase==="REDIRECT_READY"){
                phase="PAYMENT_UNCERTAIN";

            }else if(c.phase==="RESERVED"){
                phase="RESERVATION_HELD";

            }else if(c.phase==="CONFIRMATION_UNCERTAIN" ||
                     c.phase==="CONFIRMING"){
                phase="CONFIRMATION_UNCERTAIN";

            }else{
                phase="IDLE";
            }

            throw Error(
                phase==="IDLE"
                    ? "Review your order before continuing."
                    : "Checkout requires verification. "+
                      "Do not submit another order."
            );

        }finally{
            active=false;
            publish();
        }
    }

    function suspendNavigation(){
        navigationAllowed=false;
        publish();
    }

    function getRedirect(){
        if(active ||
           phase!=="REDIRECT_READY" ||
           !navigationAllowed ||
           canContinue()!==true){
            throw Error("Checkout destination unavailable");
        }

        return payment.getRedirect();
    }

    return Object.freeze({
        start,
        snapshot,
        suspendNavigation,
        getRedirect
    });
}
