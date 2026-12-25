import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    resolvePaymentMode
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

export const TRUSTED_POLICY_VERSION =
    "CN-VIP-2026-12-26-1.0.7";

export const TRUSTED_POLICY_DIGEST =
    "5bd49edec448ec6ff44c6f9c966979fb42b1456cc9d0c373f53339a2d904cc04";

async function sha256(value){

    const bytes=new TextEncoder().encode(value);

    return Array.from(
        new Uint8Array(
            await crypto.subtle.digest("SHA-256",bytes)
        ),
        byte=>byte.toString(16).padStart(2,"0")
    ).join("");
}

export async function validateTrustedPolicy(row){

    if(
        !row ||
        row.id!==TRUSTED_POLICY_VERSION ||
        row.digest!==TRUSTED_POLICY_DIGEST ||
        typeof row.wording!=="string" ||
        row.wording.length>32768 ||
        await sha256(row.wording)!==TRUSTED_POLICY_DIGEST
    ){
        throw Error("Trusted checkout policy unavailable");
    }

    const policy=JSON.parse(row.wording);

    if(
        policy.version!==TRUSTED_POLICY_VERSION ||
        policy.event!=="PRIVATE_VIP_SOFT_OPENING" ||
        policy.timezone!=="America/New_York" ||
        policy.start!=="2026-12-26T12:00:00-05:00" ||
        policy.end!=="2027-01-06T23:59:59-05:00" ||
        policy.allowed_code_type!=="TRAVEL" ||
        policy.standard_discount_bp!==6633 ||
        policy.custom_discount!==true ||
        policy.free_direct_delivery!==true ||
        policy.free_usps_shipping!==true ||
        policy.customer_shipping_charge_cents!==0 ||
        policy.shipping_paid_by!=="CHAYNOVA" ||
        policy.fulfillment_mode!=="ADMINISTRATOR_MANUAL" ||
        policy.automatic_zip_routing!==false ||
        policy.automatic_shipping_rates!==false ||
        policy.automatic_package_selection!==false ||
        policy.automatic_shipping_labels!==false ||
        policy.manual_address_approval!==false ||
        policy.final_sale!==true
    ){
        throw Error("Invalid checkout policy configuration");
    }

    const a=policy.acknowledgments;

    if(
        !a ||
        Object.keys(a).length!==4 ||
        !["age","terms","privacy","final"].every(
            key=>typeof a[key]==="string" &&
                a[key].trim().length>0 &&
                a[key].length<=1000
        )
    ){
        throw Error("Invalid policy acknowledgments");
    }

    return Object.freeze({
        version:TRUSTED_POLICY_VERSION,
        digest:TRUSTED_POLICY_DIGEST,
        final_sale_required:true,
        acknowledgments:Object.freeze({
            age:a.age,
            terms:a.terms,
            privacy:a.privacy,
            final:a.final
        })
    });
}

export function createTrustedPolicyLoader({allowLiveSimulation=false}={}){
 return async function loadTrustedCheckoutPolicy(db,env){

    if(resolvePaymentMode(env)==="LIVE" && !liveRuntimeOrSimulation(env,allowLiveSimulation)){
        throw Error("LIVE policy integration disabled");
    }

    await verifyPaymentDatabase(db,env);

    const row=await db.prepare(`
        SELECT id,wording,digest
        FROM policy_versions
        WHERE id=?
    `).bind(TRUSTED_POLICY_VERSION).first();

    return validateTrustedPolicy(row);
 };
}
export const loadTrustedCheckoutPolicy=createTrustedPolicyLoader();

export function validateCheckoutAcknowledgments(
    policy,version,acks
){

    if(
        !policy ||
        policy.version!==TRUSTED_POLICY_VERSION ||
        policy.digest!==TRUSTED_POLICY_DIGEST ||
        policy.final_sale_required!==true ||
        version!==TRUSTED_POLICY_VERSION ||
        !acks ||
        typeof acks!=="object" ||
        Array.isArray(acks) ||
        Object.keys(acks).length!==4 ||
        !["age","terms","privacy","final"].every(
            key=>Object.hasOwn(acks,key) &&
                acks[key]===true
        )
    ){
        throw Error("Checkout policy acceptance required");
    }

    return Object.freeze({
        age:true,
        terms:true,
        privacy:true,
        final:true
    });
}
