import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    resolvePaymentMode
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import {
    authorizeTravelCheckout,
    validateTravelAuthorization
} from "./travel-checkout-access.mjs";

import {
    createCombinedQuoteBuilder
} from "./combined-quote.mjs";

import {
    persistCombinedQuote
} from "./combined-quote-store.mjs";

import {
    createSecureQuoteReader
} from "./combined-quote-read.mjs";

import {
    resolveStoredTaxCode
} from "./payment-reservation.mjs";

import {
    normalizeAddress
} from "./checkout-address.mjs";

export function validateTravelQuoteInput(input){

    if(
        !input ||
        typeof input!=="object" ||
        Array.isArray(input) ||
        Object.keys(input).some(
            key=>!["items","destination"].includes(key)
        ) ||
        !Array.isArray(input.items) ||
        input.items.length<1 ||
        input.items.length>20
    ){
        throw Error("Invalid quote request");
    }

    const seen=new Set();
    let quantity=0;

    const items=input.items.map(item=>{

        if(
            !item ||
            typeof item!=="object" ||
            Array.isArray(item) ||
            Object.keys(item).some(
                key=>!["variant_id","quantity"].includes(key)
            ) ||
            !Number.isSafeInteger(item.variant_id) ||
            item.variant_id<1 ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity<1 ||
            item.quantity>100 ||
            seen.has(item.variant_id)
        ){
            throw Error("Invalid merchandise request");
        }

        seen.add(item.variant_id);
        quantity+=item.quantity;

        return {
            variant_id:item.variant_id,
            quantity:item.quantity
        };
    });

    if(quantity>100){
        throw Error("Merchandise limit exceeded");
    }

    const destination=normalizeAddress(
        input.destination
    );

    if(Object.keys(input.destination).some(
        key=>![
            "line1","line2","city",
            "state","postal_code","country"
        ].includes(key)
    )){
        throw Error("Unexpected address field");
    }

    return {items,destination};
}

function requireTravelQuote(q,mode){

    if(
        !q ||
        q.mode!==mode ||
        q.discount_type!=="TRAVEL" ||
        q.delivery!=="CHAYNOVA" ||
        q.service!=="DIRECT" ||
        q.shipping_cents!==0 ||
        q.final_sale_required!==true ||
        q.payment_allowed!==false
    ){
        throw Error("Invalid TRAVEL quote");
    }

    return q;
}

export function createTravelQuoteWorkflow({
    shippingTaxCode,
    authorize=authorizeTravelCheckout,
    resolveTaxCode=resolveStoredTaxCode,
    calculateTax,
    loadPricing,
    persist=persistCombinedQuote,
    allowLiveSimulation=false
}={}){

    if(!/^txcd_[0-9]{8}$/.test(
        shippingTaxCode||""
    )){
        throw Error("Tax configuration required");
    }

    function dependencies(env){

        return {
            resolveTaxCode,
            ...(loadPricing?{loadPricing}:{}),

            authorize:async(db,input)=>{

                const auth=await authorize(
                    db,env,{
                        token:input.token,
                        address:input.address
                    }
                );

                validateTravelAuthorization(auth);

                if(
                    input.codeId!=null &&
                    input.codeId!==auth.code_id
                ){
                    throw Error("VIP quote mismatch");
                }

                return auth;
            }
        };
    }

    async function checkEnvironment(db,env,token){

        const mode=resolvePaymentMode(env);
        if(mode==="LIVE" && (!liveRuntimeOrSimulation(env,allowLiveSimulation) || (allowLiveSimulation===true && (!calculateTax || persist===persistCombinedQuote || authorize===authorizeTravelCheckout)))){
            throw Error("LIVE TRAVEL quotes disabled");
        }

        if(
            typeof token!=="string" ||
            !/^[a-f0-9]{64}$/.test(token)
        ){
            throw Error("Customer session required");
        }

        await verifyPaymentDatabase(db,env);
        return mode;
    }

    return Object.freeze({

        async create(db,env,token,input){

            const clean=validateTravelQuoteInput(input);

            const mode=await checkEnvironment(db,env,token);

            const build=createCombinedQuoteBuilder({
                ...dependencies(env),
                shippingTaxCode,
                ...(calculateTax?{calculateTax}:{}),

                prepare:async()=>{
                    throw Error("USPS disabled");
                },

                requestRates:async()=>{
                    throw Error("USPS disabled");
                }
            });

            const candidate=requireTravelQuote(
                await build(db,env,{
                    mode,
                    token,
                    items:clean.items,
                    destination:clean.destination,
                    service:"DIRECT"
                }),mode
            );

            const result=requireTravelQuote(
                await persist(db,candidate,env),mode
            );

            if(
                result.status!=="success" ||
                result.persisted!==true ||
                result.total_cents!==candidate.total_cents ||
                result.discount_bp!==candidate.discount_bp
            ){
                throw Error("Quote persistence failed");
            }

            return result;
        },

        async read(db,env,token,quoteId){

            const mode=await checkEnvironment(db,env,token);

            const read=createSecureQuoteReader({
                ...dependencies(env),
                allowLiveSimulation,

                prepare:async()=>{
                    throw Error("USPS disabled");
                }
            });

            const result=await read(db,{
                mode,
                token,
                quote_id:quoteId
            },env);

            requireTravelQuote({
                ...result.snapshot,
                payment_allowed:result.payment_allowed
            },mode);

            return result;
        }
    });
}
