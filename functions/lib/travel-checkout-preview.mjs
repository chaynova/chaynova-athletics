import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    validateCustomerDelivery
} from "./customer-delivery.mjs";

import {
    loadTrustedCheckoutPolicy
} from "./trusted-checkout-policy.mjs";

import {
    resolvePaymentMode
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import {
    vipOpeningStatus
} from "./vip-opening.mjs";

const UUID =
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

const HASH=/^[a-f0-9]{64}$/;

export function validateCheckoutPreviewInput(input){

    if(
        !input ||
        typeof input!=="object" ||
        Array.isArray(input) ||
        Object.keys(input).length!==3 ||
        !["quote_id","request_key","customer"].every(
            key=>Object.hasOwn(input,key)
        ) ||
        typeof input.quote_id!=="string" ||
        !UUID.test(input.quote_id) ||
        typeof input.request_key!=="string" ||
        !UUID.test(input.request_key)
    ){
        throw Error("Invalid checkout preview request");
    }

    const customer=validateCustomerDelivery(
        input.customer
    );

    return Object.freeze({
        quote_id:input.quote_id,
        request_key:input.request_key,
        customer
    });
}

export function validateCheckoutPreviewQuote(
    verified,input,now,mode="TEST"
){

    const q=verified?.snapshot;

    if(
        verified?.status!=="verified" ||
        verified.mode!==mode ||
        verified.quote_id!==input.quote_id ||
        verified.payment_allowed!==false ||
        typeof verified.snapshot_hash!=="string" ||
        !HASH.test(verified.snapshot_hash) ||
        typeof verified.session_hash!=="string" ||
        !HASH.test(verified.session_hash) ||
        !q || q.mode!==mode ||
        q.discount_type!=="TRAVEL" ||
        q.delivery!=="CHAYNOVA" ||
        q.service!=="DIRECT" ||
        q.shipping_cents!==0 ||
        q.final_sale_required!==true ||
        !Number.isSafeInteger(q.code_id) ||
        q.code_id<1 ||
        !Number.isSafeInteger(q.discount_bp) ||
        q.discount_bp<1 ||
        q.discount_bp>10000 ||
        !Number.isSafeInteger(q.subtotal_cents) ||
        q.subtotal_cents<0 ||
        !Number.isSafeInteger(q.tax_cents) ||
        q.tax_cents<0 ||
        !Number.isSafeInteger(q.total_cents) ||
        q.total_cents<=0 ||
        q.total_cents!==q.subtotal_cents+q.tax_cents ||
        !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(q.expires) ||
        q.expires<=now ||
        q.expires>now+900 ||
        q.address!==input.customer.canonical_address
    ){
        throw Error("Checkout quote unavailable");
    }

    return q;
}

export function createCheckoutPreviewContext({allowLiveSimulation=false,loadPolicy=loadTrustedCheckoutPolicy}={}){
 return async function prepareCheckoutPreviewContext(db,env,token,rawInput,workflow){
    const mode=resolvePaymentMode(env);

    if(
        (mode==="LIVE" && !liveRuntimeOrSimulation(env,allowLiveSimulation)) ||
        typeof token!=="string" ||
        !HASH.test(token) ||
        !workflow ||
        typeof workflow.read!=="function"
    ){
        throw Error("Checkout preview unavailable");
    }

    const now=Math.floor(Date.now()/1000);

    if(!vipOpeningStatus(
        true,new Date(now*1000)
    ).active){
        throw Error("VIP opening unavailable");
    }

    await verifyPaymentDatabase(db,env);

    const input=validateCheckoutPreviewInput(
        rawInput
    );

    const policy=await loadPolicy(
        db,env
    );

    const verified=await workflow.read(
        db,env,token,input.quote_id
    );

    const snapshot=validateCheckoutPreviewQuote(
        verified,input,Math.floor(Date.now()/1000),mode
    );

    return {
        input,
        policy,
        verified,
        snapshot,mode
    };
 };
}
export const prepareCheckoutPreviewContext=createCheckoutPreviewContext();

export function publicCheckoutPreview(
    context,fingerprint
){

    if(
        typeof fingerprint!=="string" ||
        !HASH.test(fingerprint)
    ){
        throw Error("Invalid confirmation fingerprint");
    }

    const {input,policy,verified,mode="TEST"}=context;

    const q=validateCheckoutPreviewQuote(
        verified,input,Math.floor(Date.now()/1000),mode
    );

    return Object.freeze({
        status:"preview_ready",
        mode,
        quote_id:input.quote_id,
        request_key:input.request_key,
        confirmation:fingerprint,
        policy_version:policy.version,
        policy_digest:policy.digest,
        acknowledgments:policy.acknowledgments,
        discount_type:"TRAVEL",
        discount_percent:q.discount_bp/100,
        delivery_method:"CHAYNOVA",
        service:"DIRECT",
        subtotal_cents:q.subtotal_cents,
        shipping_cents:0,
        tax_cents:q.tax_cents,
        total_cents:q.total_cents,
        expires_at:q.expires,
        final_sale:true,
        payment_allowed:false
    });
}
