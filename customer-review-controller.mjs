import {requireCustomerMode} from "./customer-payment-mode.mjs";
import {
    createCustomerCheckoutAPI
} from "./customer-checkout-api.mjs";

import {
    buildQuoteRequest,
    buildPreviewRequest,
    createRequestKey
} from "./customer-checkout-request.mjs";

import {
    validateQuote,
    validateOrderReview
} from "./customer-order-review.mjs";

export function createCustomerReviewController({
    expectedMode="TEST",
    api=createCustomerCheckoutAPI({expectedMode}),
    canShop,
    getCart,
    getCustomer,
    getDiscount,
    onStatus=()=>{},
    clock=()=>Math.floor(Date.now()/1000)
}={}){
    requireCustomerMode(expectedMode);
    for(const fn of [
        canShop,getCart,getCustomer,
        getDiscount,onStatus,clock
    ]){
        if(typeof fn!=="function"){
            throw Error("Invalid review configuration");
        }
    }

    let generation=0;
    let phase="CART";
    let current=null;

    function publish(){
        onStatus(Object.freeze({
            phase,
            review:current?.review||null
        }));
    }

    function capture(){
        if(canShop()!==true){
            throw Error("Shopping unavailable");
        }

        const customer=structuredClone(getCustomer());
        const quote=buildQuoteRequest(
            getCart(),customer
        );
        const discount=getDiscount();

        if(typeof discount!=="number" ||
           !Number.isFinite(discount) ||
           discount<=0 ||
           discount>100){
            throw Error("Invalid VIP discount");
        }

        return {
            customer,quote,discount,
            fingerprint:JSON.stringify({
                customer,quote,discount
            })
        };
    }

    function invalidate(){
        generation++;
        phase="CART";
        current=null;
        publish();
    }

    function assertCurrent(ticket,fingerprint){
        if(ticket!==generation ||
           capture().fingerprint!==fingerprint){
            throw Error("Order review changed");
        }
    }

    async function review(){
        if(phase==="QUOTING"){
            throw Error("Review already in progress");
        }

        const ticket=++generation;
        current=null;

        try{
            const input=capture();
            const requestKey=createRequestKey();

            phase="QUOTING";
            publish();

            const quote=await api.quote(input.quote);

            assertCurrent(ticket,input.fingerprint);

            const verified=validateQuote(
                quote,clock(),expectedMode
            );

            if(verified.discount_percent!==
               input.discount){
                throw Error("VIP discount changed");
            }

            const request=buildPreviewRequest(
                verified.quote_id,
                requestKey,
                input.customer
            );

            const preview=await api.preview(request);

            assertCurrent(ticket,input.fingerprint);

            const result=validateOrderReview(
                quote,preview,request,clock(),expectedMode
            );

            current={
                review:result,
                request:structuredClone(request),
                fingerprint:input.fingerprint
            };

            phase="REVIEW";
            publish();

            return result;

        }catch{
            if(ticket===generation){
                current=null;
                phase="CART";
                publish();
            }

            throw Error(
                "Order review could not be verified."
            );
        }
    }

    function snapshot(){
        if(phase!=="REVIEW" || !current){
            return null;
        }

        try{
            if(current.review.expires_at<=clock() ||
               capture().fingerprint!==
                   current.fingerprint){
                invalidate();
                return null;
            }

            return structuredClone({
                review:current.review,
                request:current.request
            });

        }catch{
            invalidate();
            return null;
        }
    }

    return Object.freeze({
        review,
        invalidate,
        snapshot,
        getPhase:()=>phase
    });
}
