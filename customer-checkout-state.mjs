import {
    createRequestKey,
    buildPaymentRequest
} from "./customer-checkout-request.mjs";

import {
    validatePaymentRedirect
} from "./customer-checkout-api.mjs";

export function createCheckoutState({
    clock=()=>Math.floor(Date.now()/1000)
}={}){
    let phase="CART";
    let generation=0;
    let active=null;
    let requestKey=null;
    let review=null;
    let reservation=null;
    let redirect=null;

    function requirePhase(...allowed){
        if(!allowed.includes(phase)){
            throw Error("Checkout operation unavailable");
        }
    }

    function begin(next){
        if(active){
            throw Error("Checkout already processing");
        }

        active=Object.freeze({
            generation,
            id:crypto.randomUUID(),
            phase:next
        });

        phase=next;
        return active;
    }

    function verify(ticket,expected){
        if(!active ||
           active!==ticket ||
           ticket.generation!==generation ||
           phase!==expected){
            throw Error("Stale checkout operation");
        }
    }

    function fresh(){
        if(!review ||
           !Number.isSafeInteger(review.expires_at) ||
           review.expires_at<=clock()){
            throw Error("Order review expired");
        }
    }

    function invalidate(){
        requirePhase("CART","QUOTING","REVIEW");

        generation++;
        active=null;
        requestKey=null;
        review=null;
        reservation=null;
        redirect=null;
        phase="CART";
    }

    function beginQuote(){
        requirePhase("CART");

        requestKey=createRequestKey();
        return begin("QUOTING");
    }

    function acceptReview(ticket,data){
        verify(ticket,"QUOTING");

        if(!data ||
           data.request?.request_key!==requestKey ||
           !Number.isSafeInteger(data.total_cents) ||
           data.total_cents<=0 ||
           !Number.isSafeInteger(data.expires_at) ||
           data.expires_at<=clock()){
            throw Error("Invalid order review");
        }

        review=structuredClone(data);
        active=null;
        phase="REVIEW";
    }

    function beginConfirmation(){
        requirePhase("REVIEW");
        fresh();
        return begin("CONFIRMING");
    }

    function acceptReservation(ticket,data){
        verify(ticket,"CONFIRMING");

        buildPaymentRequest(
            data,
            review.request,
            review.total_cents
        );

        reservation=structuredClone(data);
        active=null;
        phase="RESERVED";
    }

    function beginPayment(){
        requirePhase("RESERVED");

        const payload=buildPaymentRequest(
            reservation,
            review.request,
            review.total_cents
        );

        const ticket=begin("PAYMENT");

        return {ticket,payload};
    }

    function acceptPayment(ticket,data){
        verify(ticket,"PAYMENT");

        redirect=validatePaymentRedirect(
            data,reservation.order_id,clock()
        );

        active=null;
        phase="REDIRECT_READY";
        return redirect;
    }

    function fail(ticket){
        if(!active || active!==ticket ||
           ticket.generation!==generation){
            return false;
        }

        active=null;

        if(phase==="QUOTING"){
            invalidate();
        }else if(phase==="CONFIRMING"){
            phase="CONFIRMATION_UNCERTAIN";
        }else if(phase==="PAYMENT"){
            phase="PAYMENT_UNCERTAIN";
        }else{
            throw Error("Invalid checkout state");
        }

        return true;
    }

    function snapshot(){
        return structuredClone({
            phase,
            generation,
            busy:active!==null,
            request_key:requestKey,
            review,
            reservation,
            redirect
        });
    }

    return Object.freeze({
        invalidate,
        beginQuote,
        acceptReview,
        beginConfirmation,
        acceptReservation,
        beginPayment,
        acceptPayment,
        fail,
        snapshot
    });
}
