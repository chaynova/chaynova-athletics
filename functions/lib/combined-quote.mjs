import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";

import {
    resolvePaymentMode
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import {
    authorizeQuote
} from "./quote-authorization.mjs";

import {
    loadQuotePricing
} from "./quote-pricing.mjs";

import {
    normalizeAddress,
    canonicalAddress
} from "./checkout-address.mjs";

import {
    prepareShipment
} from "./authoritative-packaging.mjs";

import {
    requestTestShippingRates
} from "./shipping-worker.mjs";

import {
    calculateSandboxTax
} from "./stripe-tax.mjs";

const SERVICES=new Set([
    "GROUND_ADVANTAGE",
    "PRIORITY"
]);

function validCents(value){
    return Number.isSafeInteger(value) &&
        value>=0;
}

function validTaxCode(value){
    return typeof value==="string" &&
        /^txcd_[0-9]{8}$/.test(value);
}

// Internal builder. Default transport remains TEST-only.
// All injected dependencies are server-controlled.
// This module does not expose a public endpoint
// or persist a payable checkout quote.

export function createCombinedQuoteBuilder({
    authorize=authorizeQuote,
    loadPricing=loadQuotePricing,
    prepare=prepareShipment,
    requestRates=requestTestShippingRates,
    calculateTax=calculateSandboxTax,
    resolveTaxCode,
    shippingTaxCode
}={}){

    if(typeof resolveTaxCode!=="function" ||
       !validTaxCode(shippingTaxCode)){
        throw new Error(
            "Authoritative tax configuration required."
        );
    }

    return async function buildQuote(
        db,env,input
    ){

        const mode=resolvePaymentMode(env);

        if(mode==="LIVE" && !liveRuntimeOrSimulation(env,calculateTax!==calculateSandboxTax)){
            throw Error("LIVE quote construction disabled");
        }

        if(!input || input.mode!==mode){
            throw new Error("Quote mode mismatch.");
        }

        const allowed=new Set([
            "mode","token","codeId",
            "items","destination","service"
        ]);

        if(Object.keys(input).some(
            key=>!allowed.has(key)
        )){
            throw new Error(
                "Unexpected quote input."
            );
        }

        await verifyPaymentDatabase(db,env);

        const destination=normalizeAddress(
            input.destination
        );

        const address=canonicalAddress(
            destination
        );

        const auth=await authorize(db,{
            token:input.token,
            codeId:input.codeId??null,
            address
        });

        const now=Math.floor(Date.now()/1000);

        if(!auth ||
           !auth.owner ||
           !/^[a-f0-9]{64}$/.test(
               auth.session_hash
           ) ||
           !Number.isSafeInteger(
               auth.session_expires
           ) ||
           auth.session_expires<now+900 ||
           !Number.isSafeInteger(
               auth.discount_bp
           ) ||
           auth.discount_bp<0 ||
           auth.discount_bp>10000 ||
           typeof auth.final_sale_required
               !=="boolean"){
            throw new Error(
                "Quote authorization unavailable."
            );
        }

        const pricing=await loadPricing(
            db,
            input.items,
            auth.discount_bp
        );

        if(!pricing ||
           pricing.authoritative!==true ||
           pricing.discount_bp!==auth.discount_bp ||
           !validCents(pricing.subtotal_cents) ||
           !Array.isArray(pricing.items) ||
           !pricing.items.length){
            throw new Error(
                "Authoritative pricing unavailable."
            );
        }

        const taxItems=[];

        for(const item of pricing.items){

            const taxCode=await resolveTaxCode(
                db,item.variant_id
            );

            if(!validTaxCode(taxCode)){
                throw new Error(
                    "Product tax classification unavailable."
                );
            }

            taxItems.push({
                variant_id:item.variant_id,
                quantity:item.quantity,
                unit_cents:item.unit_cents,
                tax_code:taxCode
            });
        }

        let shippingCents=0;
        let service="DIRECT";
        let shipment=null;
        let rate=null;

        if(auth.delivery_method==="USPS"){
            // LIVE shipping-provider integration is not part of this batch.
            if(mode==="LIVE")throw Error("LIVE USPS quotes disabled");

            if(auth.free_shipping!==false){
                throw new Error(
                    "Invalid USPS authorization."
                );
            }

            service=input.service??
                "GROUND_ADVANTAGE";

            if(!SERVICES.has(service)){
                throw new Error(
                    "Unsupported USPS service."
                );
            }

            shipment=await prepare(
                db,input.items
            );

            if(!shipment ||
               shipment.status!=="candidate" ||
               shipment.shipping_allowed!==true ||
               shipment.fit_confirmed!==true){
                throw new Error(
                    "Verified shipping package unavailable."
                );
            }

            const rates=await requestRates(
                env,shipment,destination
            );

            rate=Array.isArray(rates)?
                rates.find(
                    r=>r.service===service
                ):null;

            if(!rate ||
               rate.carrier!=="USPS" ||
               rate.currency!=="USD" ||
               !validCents(rate.cents) ||
               rate.cents===0 ||
               typeof rate.rate_id!=="string" ||
               !rate.rate_id.length){
                throw new Error(
                    "Authorized shipping rate unavailable."
                );
            }

            shippingCents=rate.cents;

        }else if(
            auth.delivery_method==="CHAYNOVA" &&
            auth.discount_type==="TRAVEL" &&
            auth.free_shipping===true
        ){

            if(input.service!=null &&
               input.service!=="DIRECT"){
                throw new Error(
                    "Invalid TRAVEL delivery service."
                );
            }

        }else{
            throw new Error(
                "Delivery authorization unavailable."
            );
        }

        const tax=await calculateTax(env,{
            mode,
            items:taxItems,
            address:destination,
            shippingCents,
            shippingTaxCode,
            delivery:auth.delivery_method
        });

        const total=pricing.subtotal_cents+
            shippingCents+
            tax?.taxCents;

        if(!tax ||
           tax.mode!==mode ||
           !/^taxcalc_[A-Za-z0-9_]+$/.test(
               tax.calculation_id
           ) ||
           !validCents(tax.taxCents) ||
           !validCents(total) ||
           tax.taxableSubtotal
               !==pricing.subtotal_cents ||
           tax.shippingCents!==shippingCents ||
           tax.totalCents!==total ||
           !Number.isSafeInteger(tax.expires)){
            throw new Error(
                "Tax calculation mismatch."
            );
        }

        const completedAt=
            Math.floor(Date.now()/1000);

        const expires=Math.min(
            completedAt+900,
            auth.session_expires,
            tax.expires
        );

        if(expires<=completedAt){
            throw new Error(
                "Quote context expired."
            );
        }

        return {
            status:"candidate",
            mode,
            owner:auth.owner,
            session_hash:auth.session_hash,
            code_id:auth.code_id,
            discount_type:auth.discount_type,
            discount_bp:auth.discount_bp,
            cart:pricing.cart,
            items:taxItems,
            address,
            delivery:auth.delivery_method,
            service,
            regular_subtotal_cents:
                pricing.regular_subtotal_cents,
            discount_cents:
                pricing.discount_cents,
            subtotal_cents:
                pricing.subtotal_cents,
            shipping_cents:shippingCents,
            tax_cents:tax.taxCents,
            total_cents:total,
            tax_calculation_id:
                tax.calculation_id,
            shipping_rate_id:
                rate?.rate_id??null,
            package_id:
                shipment?.package_id??null,
            package_code:
                shipment?.package_code??null,
            parcel:
                shipment?.parcel??null,
            final_sale_required:
                auth.final_sale_required,
            expires,
            persisted:false,
            payment_allowed:false
        };
    };
}
