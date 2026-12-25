import {requireCustomerMode} from "./customer-payment-mode.mjs";
function requireValid(condition){
    if(!condition){
        throw Error("Verified summary unavailable");
    }
}

function cents(value){
    return Number.isSafeInteger(value) && value>=0;
}

export function buildOrderSummary(
    review,
    now=Math.floor(Date.now()/1000),expectedMode="TEST"
){
    requireCustomerMode(expectedMode);
    requireValid(
        review &&
        review.status==="preview_ready" &&
        review.mode===expectedMode &&
        review.discount_type==="TRAVEL" &&
        review.delivery_method==="CHAYNOVA" &&
        review.delivery_service==="DIRECT" &&
        review.final_sale===true &&
        review.payment_allowed===false &&
        typeof review.discount_percent==="number" &&
        Number.isFinite(review.discount_percent) &&
        review.discount_percent>0 &&
        review.discount_percent<=100 &&
        Math.abs(
            review.discount_percent*100-
            Math.round(review.discount_percent*100)
        )<0.00000001 &&
        cents(review.subtotal_cents) &&
        review.shipping_cents===0 &&
        cents(review.tax_cents) &&
        cents(review.total_cents) &&
        review.total_cents>0 &&
        review.total_cents===
            review.subtotal_cents+review.tax_cents &&
        Number.isSafeInteger(review.expires_at) &&
        review.expires_at>now &&
        review.expires_at<=now+900
    );

    return Object.freeze({
        state:"VERIFIED",
        currency:"USD",
        discount_percent:review.discount_percent,
        merchandise_cents:review.subtotal_cents,
        shipping_cents:0,
        tax_cents:review.tax_cents,
        total_cents:review.total_cents,
        expires_at:review.expires_at,
        final_sale:true,
        payment_enabled:false
    });
}

export function formatSummaryMoney(value){
    requireValid(cents(value));

    return new Intl.NumberFormat("en-US",{
        style:"currency",
        currency:"USD"
    }).format(value/100);
}

export function pendingOrderSummary(){
    return Object.freeze({
        state:"UNVERIFIED",
        currency:"USD",
        merchandise_cents:null,
        shipping_cents:null,
        tax_cents:null,
        total_cents:null,
        payment_enabled:false
    });
}
