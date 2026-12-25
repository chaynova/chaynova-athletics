import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {resolvePaymentMode} from "./payment-mode.mjs";
import {
    prepareCheckoutPreviewContext,
    publicCheckoutPreview
} from "./travel-checkout-preview.mjs";

import {
    hardened
} from "./checkout-local.mjs";

import {
    createTravelQuoteWorkflow
} from "./travel-quote.mjs";

import {
    validateCustomerDelivery
} from "./customer-delivery.mjs";

import {
    TRUSTED_POLICY_VERSION,
    TRUSTED_POLICY_DIGEST
} from "./trusted-checkout-policy.mjs";

import {
    vipOpeningStatus
} from "./vip-opening.mjs";

export function checkoutCustomerFields(customer){

    const fields={
        name:customer.name,
        email:customer.email,
        phone:customer.phone,
        address:customer.address,
        delivery_instructions:
            customer.delivery_instructions,
        delivery_arrangement:
            customer.delivery_arrangement
    };

    const verified=validateCustomerDelivery(fields);

    if(
        verified.canonical_address!==
        customer.canonical_address
    ){
        throw Error("Customer address mismatch");
    }

    return fields;
}

export function buildPreviewRequest(context){

    const {input,policy,snapshot}=context;

    if(
        policy.version!==TRUSTED_POLICY_VERSION ||
        policy.digest!==TRUSTED_POLICY_DIGEST ||
        policy.final_sale_required!==true ||
        snapshot.discount_type!=="TRAVEL" ||
        snapshot.delivery!=="CHAYNOVA" ||
        snapshot.service!=="DIRECT" ||
        snapshot.shipping_cents!==0 ||
        snapshot.final_sale_required!==true ||
        !Number.isSafeInteger(snapshot.code_id) ||
        snapshot.code_id<1 ||
        snapshot.address!==
            input.customer.canonical_address ||
        typeof snapshot.cart!=="string" ||
        !Array.isArray(snapshot.items)
    ){
        throw Error("Invalid checkout context");
    }

    const lines=JSON.parse(snapshot.cart);

    if(
        !Array.isArray(lines) ||
        lines.length<1 ||
        lines.length>20 ||
        lines.some(line=>
            !Array.isArray(line) ||
            line.length!==2 ||
            !line.every(Number.isSafeInteger) ||
            line[0]<1 ||
            line[1]<1 ||
            line[1]>100
        ) ||
        new Set(lines.map(x=>x[0])).size!==lines.length ||
        lines.reduce((sum,x)=>sum+x[1],0)>100
    ){
        throw Error("Invalid checkout merchandise");
    }

    const sorted=[...lines].sort((a,b)=>a[0]-b[0]);

    if(JSON.stringify(sorted)!==snapshot.cart){
        throw Error("Noncanonical checkout merchandise");
    }

    const items=snapshot.items.map(item=>[
        item.variant_id,
        item.quantity
    ]).sort((a,b)=>a[0]-b[0]);

    if(JSON.stringify(items)!==snapshot.cart){
        throw Error("Checkout merchandise mismatch");
    }

    return {
        key:input.request_key,
        quote:input.quote_id,
        lines:sorted,
        other:false,
        code:snapshot.code_id,
        policy:policy.version,
        confirmed:"",
        address:snapshot.address
    };
}

export function createTravelCheckoutPreview({
    workflowFactory=createTravelQuoteWorkflow,
    prepareContext=prepareCheckoutPreviewContext,
    checkoutEngine=hardened,
    allowLiveSimulation=false
}={}){

    return async function preview(
        db,env,token,input
    ){

        const mode=resolvePaymentMode(env);
        if(mode==="LIVE" && (!liveRuntimeOrSimulation(env,allowLiveSimulation) || (allowLiveSimulation===true && checkoutEngine===hardened)))throw Error("LIVE preview disabled");
        const workflow=workflowFactory({
            shippingTaxCode:env.SHIPPING_TAX_CODE
        });

        const context=await prepareContext(
            db,env,token,input,workflow
        );

        if(context.mode!==mode && !(mode==="TEST" && context.mode===undefined))throw Error("Preview mode mismatch");
        const now=Math.floor(Date.now()/1000);

        if(!vipOpeningStatus(
            true,new Date(now*1000)
        ).active){
            throw Error("VIP opening unavailable");
        }

        const request=buildPreviewRequest(context);

        const customer=checkoutCustomerFields(
            context.input.customer
        );

        const fingerprint=await checkoutEngine(
            db,
            token,
            request,
            context.policy.version,
            now,
            false,
            {
                preview:true,
                payment:true,
                verifiedQuote:context.verified,
                env,
                customer
            }
        );

        return publicCheckoutPreview(
            context,fingerprint
        );
    };
}
