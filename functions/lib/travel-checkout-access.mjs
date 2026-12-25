import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";
import {
    sessionHash
} from "./checkout-local.mjs";

import {
    authorizeQuote
} from "./quote-authorization.mjs";

import {
    vipOpeningStatus
} from "./vip-opening.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

export function validateTravelAuthorization(auth){

    if(
        !auth ||
        auth.discount_type!=="TRAVEL" ||
        auth.delivery_method!=="CHAYNOVA" ||
        auth.free_shipping!==true ||
        auth.final_sale_required!==true ||
        !Number.isSafeInteger(auth.code_id) ||
        auth.code_id<1 ||
        !Number.isSafeInteger(auth.discount_bp) ||
        auth.discount_bp<1 ||
        auth.discount_bp>10000
    ){
        throw Error("TRAVEL authorization required");
    }

    return auth;
}

export function createTravelCheckoutAuthorizer({allowLiveSimulation=false}={}){
    return async function authorizeTravelCheckout(db,env,{
        token,
        address,
        now=Math.floor(Date.now()/1000)
    }
){
    if(
        typeof token!=="string" ||
        !/^[a-f0-9]{64}$/.test(token) ||
        !Number.isSafeInteger(now) ||
        now<0 ||
        typeof address!=="string" ||
        !address.length ||
        address.length>300
    ){
        throw Error("Invalid customer request");
    }

    if(!vipOpeningStatus(
        true,new Date(now*1000)
    ).active){
        throw Error("VIP opening unavailable");
    }

    const environment=await verifyPaymentDatabase(
        db,env
    );

    if(environment.mode==="LIVE" && !liveRuntimeOrSimulation(env,allowLiveSimulation)){
        throw Error("LIVE TRAVEL checkout disabled");
    }

    const digest=await sessionHash(token);

    const rows=await db.prepare(`
        SELECT a.code_id
        FROM local_vip_authorizations a
        JOIN local_sessions s
            ON s.token_hash=a.token_hash
        JOIN discount_codes d
            ON d.id=a.code_id
        WHERE a.token_hash=?
            AND a.expires>?
            AND s.expires>?
            AND d.customer_id=s.vip
            AND d.type='TRAVEL'
        LIMIT 2
    `).bind(digest,now,now).all();

    if(
        !rows ||
        rows.success!==true ||
        !Array.isArray(rows.results) ||
        rows.results.length!==1
    ){
        throw Error("TRAVEL session required");
    }

    const codeId=rows.results[0].code_id;

    if(!Number.isSafeInteger(codeId)||codeId<1){
        throw Error("Invalid TRAVEL session");
    }

    const auth=await authorizeQuote(db,{
        token,
        codeId,
        address,
        now
    });

    validateTravelAuthorization(auth);

    if(
        auth.code_id!==codeId ||
        auth.session_hash!==digest ||
        auth.session_expires<=now
    ){
        throw Error("TRAVEL session mismatch");
    }

    return auth;
    };
}
export const authorizeTravelCheckout=createTravelCheckoutAuthorizer();
