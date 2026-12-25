import {
    canonicalFitCart
} from "./package-fit-certification.mjs";

import {
    loadFitPackage,
    previewFitSpecification,
    selectStoredCertifiedPackage
} from "./package-fit-store.mjs";

import {
    buildTravelShippingCandidate
} from "./travel-shipping-adapter.mjs";

import {
    normalizeAddress,
    canonicalAddress
} from "./checkout-address.mjs";

import {
    validateTravelAuthorization
} from "./travel-checkout-access.mjs";

import {
    validateLocalDeliveryZips
} from "./travel-delivery-routing.mjs";

function requireTest(mode){
    if(mode!=="TEST"){
        throw Error("TEST-only certified shipping");
    }
}

function requireToken(token){
    if(typeof token!=="string"||
       !/^[a-f0-9]{64}$/.test(token)){
        throw Error("Invalid customer session");
    }
}

function requireInput(input){
    if(!input||
       typeof input!=="object"||
       Array.isArray(input)){
        throw Error("Invalid shipping input");
    }

    const allowed=new Set([
        "token","items","destination"
    ]);

    if(Object.keys(input).some(
        key=>!allowed.has(key)
    )){
        throw Error("Unexpected shipping input");
    }

    requireToken(input.token);

    if(!Array.isArray(input.items)||
       input.items.length>20){
        throw Error("Invalid merchandise cart");
    }

    for(const item of input.items){
        if(!item||
           typeof item!=="object"||
           Array.isArray(item)||
           Object.keys(item).some(
               key=>!["variant_id","quantity"].includes(key)
           )){
            throw Error("Unexpected merchandise input");
        }
    }

    const items=canonicalFitCart(input.items);

    if(items.length>20){
        throw Error("Maximum 20 merchandise variants");
    }

    const destination=normalizeAddress(
        input.destination
    );

    const address=canonicalAddress(destination);

    if(typeof address!=="string"||
       !address.length||address.length>300){
        throw Error("Invalid canonical address");
    }

    return {
        token:input.token,
        items,
        destination,
        address
    };
}

async function certifiedShipment(db,items){
    const selected=await selectStoredCertifiedPackage(
        db,items
    );

    if(selected.status!=="certified_candidate"||
       selected.fit_confirmed!==true){
        throw Error("Certified package required");
    }

    const pkg=await loadFitPackage(
        db,selected.package_id
    );

    if(pkg.active!==1||
       pkg.verified!==1||
       pkg.auto_select!==1||
       pkg.stock_quantity<1){
        throw Error("Certified package unavailable");
    }

    const preview=await previewFitSpecification(
        db,selected.package_id,items
    );

    if(preview.specification_digest!==
       selected.specification_digest){
        throw Error("Package specification changed");
    }

    const recheck=await selectStoredCertifiedPackage(
        db,items
    );

    if(recheck.status!=="certified_candidate"||
       recheck.package_id!==selected.package_id||
       recheck.specification_digest!==
           selected.specification_digest){
        throw Error("Certification changed");
    }

    const spec=preview.specification;

    return Object.freeze({
        status:"candidate",
        package_id:pkg.id,
        package_code:pkg.package_code,
        total_weight_grams:spec.total_weight_grams,
        specification_digest:
            preview.specification_digest,
        fit_confirmed:true,

        // Candidate-level permission only.
        // No label purchase or payment permission.
        shipping_allowed:true,
        payment_allowed:false,

        parcel:Object.freeze({
            length:String(spec.dimensions[0]),
            width:String(spec.dimensions[1]),
            height:String(spec.dimensions[2]),
            distance_unit:"in",
            weight:String(spec.total_weight_grams),
            mass_unit:"g"
        })
    });
}

export function createCertifiedTravelShipping({
    authorizeTravel,
    verifyTestDatabase,
    readDeliveryZips,
    requestTestRates
}={}){
    for(const dependency of [
        authorizeTravel,
        verifyTestDatabase,
        readDeliveryZips,
        requestTestRates
    ]){
        if(typeof dependency!=="function"){
            throw Error("Trusted dependency required");
        }
    }

    return async function build({
        mode,db,env,input
    }){
        requireTest(mode);

        if(!db||typeof db.prepare!=="function"){
            throw Error("Database unavailable");
        }

        const trusted=requireInput(input);

        await verifyTestDatabase(db,env,mode);

        const authorization=await authorizeTravel(
            db,env,{
                token:trusted.token,
                address:trusted.address
            }
        );

        validateTravelAuthorization(authorization);

        if(authorization.authorization_only!==true||
           authorization.discount_type!=="TRAVEL"||
           authorization.delivery_method!=="CHAYNOVA"||
           authorization.free_shipping!==true||
           authorization.final_sale_required!==true){
            throw Error("TRAVEL authorization required");
        }

        const localDeliveryZips=validateLocalDeliveryZips(
            await readDeliveryZips(db)
        );

        const result=await buildTravelShippingCandidate({
            mode:"TEST",

            authorization:{
                discount_type:"TRAVEL",
                free_shipping:true,
                authorized:true
            },

            // Compatibility with existing adapter.
            // "verified" means canonical validation here,
            // not USPS street-deliverability verification.
            verifiedAddress:{
                verified:true,
                country:trusted.destination.country,
                postal_code:
                    trusted.destination.postal_code
            },

            localDeliveryZips,

            prepareShipment:async()=>
                certifiedShipment(db,trusted.items),

            requestRates:async shipment=>
                requestTestRates(
                    env,shipment,trusted.destination
                )
        });

        if(result.shipping_cents!==0||
           result.payment_allowed!==false){
            throw Error("Invalid shipping candidate");
        }

        if(result.delivery==="USPS"){
            // Recheck certification after the rate request.
            const current=await certifiedShipment(
                db,trusted.items
            );

            if(current.package_id!==
                   result.shipment.package_id||
               current.specification_digest!==
                   result.shipment.specification_digest){
                throw Error("Certification changed");
            }
        }

        return Object.freeze({
            ...result,
            mode:"TEST",
            code_id:authorization.code_id,
            final_sale_required:true,
            canonical_address_validated:true,
            carrier_address_verified:false,
            persisted:false,
            payment_allowed:false
        });
    };
}
