import {requireCustomerMode} from "./customer-payment-mode.mjs";
import {
    VERSION,
    DIGEST,
    ACKS
} from "./customer-policy-contract.mjs";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function requireValid(condition){
    if(!condition){
        throw Error("Order review could not be verified.");
    }
}

function object(value){
    return value!==null &&
        typeof value==="object" &&
        !Array.isArray(value);
}

function validateCommon(value,now,expectedMode){
    requireCustomerMode(expectedMode);
    requireValid(object(value));

    requireValid(
        Number.isSafeInteger(now) &&
        value.mode===expectedMode &&
        UUID.test(value.quote_id||"") &&
        value.discount_type==="TRAVEL" &&
        value.delivery_method==="CHAYNOVA" &&
        value.shipping_cents===0 &&
        value.final_sale===true &&
        value.payment_allowed===false
    );

    requireValid(
        typeof value.discount_percent==="number" &&
        Number.isFinite(value.discount_percent) &&
        value.discount_percent>=0.01 &&
        value.discount_percent<=100 &&
        Math.abs(
            value.discount_percent*100-
            Math.round(value.discount_percent*100)
        )<0.00000001
    );

    for(const key of [
        "subtotal_cents",
        "tax_cents",
        "total_cents"
    ]){
        requireValid(
            Number.isSafeInteger(value[key]) &&
            value[key]>=0
        );
    }

    requireValid(
        value.total_cents>0 &&
        value.total_cents===
            value.subtotal_cents+value.tax_cents
    );

    requireValid(
        Number.isSafeInteger(value.expires_at) &&
        value.expires_at>now &&
        value.expires_at<=now+900
    );
}

export function validateQuote(
    quote,
    now=Math.floor(Date.now()/1000),expectedMode="TEST"
){
    validateCommon(quote,now,expectedMode);

    requireValid(
        quote.status==="success" &&
        quote.service==="DIRECT"
    );

    return Object.freeze({
        quote_id:quote.quote_id,
        discount_percent:quote.discount_percent,
        subtotal_cents:quote.subtotal_cents,
        shipping_cents:0,
        tax_cents:quote.tax_cents,
        total_cents:quote.total_cents,
        expires_at:quote.expires_at
    });
}

export function validateOrderReview(
    quote,
    preview,
    request,
    now=Math.floor(Date.now()/1000),expectedMode="TEST"
){
    const verified=validateQuote(quote,now,expectedMode);

    validateCommon(preview,now,expectedMode);

    requireValid(
        object(request) &&
        UUID.test(request.request_key||"") &&
        request.quote_id===verified.quote_id &&
        preview.status==="preview_ready" &&
        preview.delivery_service==="DIRECT" &&
        preview.quote_id===verified.quote_id &&
        preview.request_key===request.request_key &&
        /^[a-f0-9]{64}$/.test(
            preview.confirmation||""
        )
    );

    for(const key of [
        "discount_percent",
        "subtotal_cents",
        "shipping_cents",
        "tax_cents",
        "total_cents",
        "expires_at"
    ]){
        requireValid(
            preview[key]===verified[key]
        );
    }

    requireValid(
        preview.policy_version===VERSION &&
        preview.policy_digest===DIGEST &&
        object(preview.acknowledgments) &&
        Object.keys(preview.acknowledgments).length===4
    );

    for(const key of [
        "age","terms","privacy","final"
    ]){
        requireValid(
            Object.hasOwn(
                preview.acknowledgments,key
            ) &&
            typeof ACKS[key]==="string" &&
            preview.acknowledgments[key]===ACKS[key]
        );
    }

    return Object.freeze({
        status:"preview_ready",
        mode:expectedMode,
        quote_id:verified.quote_id,
        request_key:request.request_key,
        confirmation:preview.confirmation,
        policy_version:VERSION,
        policy_digest:DIGEST,
        acknowledgments:Object.freeze({
            age:ACKS.age,
            terms:ACKS.terms,
            privacy:ACKS.privacy,
            final:ACKS.final
        }),
        discount_type:"TRAVEL",
        discount_percent:verified.discount_percent,
        delivery_method:"CHAYNOVA",
        delivery_service:"DIRECT",
        subtotal_cents:verified.subtotal_cents,
        shipping_cents:0,
        tax_cents:verified.tax_cents,
        total_cents:verified.total_cents,
        expires_at:verified.expires_at,
        final_sale:true,
        payment_allowed:false
    });
}
