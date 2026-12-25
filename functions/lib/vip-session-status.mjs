import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {resolvePaymentMode} from "./payment-mode.mjs";
import {sessionHash} from "./checkout-local.mjs";
import {vipDiscountBp} from "./vip-discount.mjs";
import {vipOpeningStatus} from "./vip-opening.mjs";
import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

function locked(state,authenticated=false,expires=null,mode="TEST"){
    return Object.freeze({
        status:"success",
        mode,
        state,
        authenticated,
        authorized:false,
        purchasing_allowed:false,
        expires,
        discount_percent:0,
        free_shipping:false,
        delivery_method:null,
        final_sale:false
    });
}

export function createVipSessionRestorer({allowLiveSimulation=false}={}){
 return async function restoreVipSession(
    db,env,token,
    now=Math.floor(Date.now()/1000)
){
    const mode=resolvePaymentMode(env);
    if(
        !paymentRuntimeAllowed(env,mode,{allowLiveSimulation}) ||
        !Number.isSafeInteger(now) ||
        now<0
    ){
        throw Error("Session restoration unavailable");
    }

    const environment=await verifyPaymentDatabase(db,env);

    if(environment.mode!==mode){
        throw Error("Session restoration unavailable");
    }

    if(!vipOpeningStatus(
        true,new Date(now*1000)
    ).active){
        return locked("CLOSED",false,null,mode);
    }

    if(
        typeof token!=="string" ||
        !/^[a-f0-9]{64}$/.test(token)
    ){
        return locked("GUEST",false,null,mode);
    }

    const row=await db.prepare(`
        SELECT
            s.vip,
            s.expires AS session_expires,
            a.authorized_at,
            a.expires AS authorization_expires,
            d.id AS code_id,
            d.customer_id,
            d.type,
            d.active,
            d.discount_percent,
            d.delivery_method,
            d.free_shipping,
            d.max_uses,
            d.used_count,
            v.active AS customer_active,
            CAST(strftime('%s',d.starts_at)
                AS INTEGER) AS code_start,
            CAST(strftime('%s',d.expires_at)
                AS INTEGER) AS code_expires,
            (
                SELECT count(*)
                FROM discount_reservations r
                WHERE r.code_id=d.id
            ) AS reserved_count
        FROM local_sessions s
        LEFT JOIN local_vip_authorizations a
            ON a.token_hash=s.token_hash
        LEFT JOIN discount_codes d
            ON d.id=a.code_id
        LEFT JOIN vip_customers v
            ON v.id=d.customer_id
        WHERE s.token_hash=?
          AND length(s.owner)>0
    `).bind(await sessionHash(token)).first();

    if(!row){
        return locked("GUEST",false,null,mode);
    }

    if(
        !Number.isSafeInteger(row.session_expires) ||
        row.session_expires<=now
    ){
        return locked("EXPIRED",false,null,mode);
    }

    const deny=state=>
        locked(state,true,row.session_expires,mode);

    if(row.vip===0){
        return deny("GUEST");
    }

    if(
        !Number.isSafeInteger(row.vip) ||
        row.vip<1 ||
        !Number.isSafeInteger(row.code_id) ||
        row.code_id<1 ||
        row.customer_id!==row.vip ||
        row.type!=="TRAVEL" ||
        row.delivery_method!=="CHAYNOVA" ||
        row.free_shipping!==1 ||
        row.max_uses!==1
    ){
        return deny("UNAVAILABLE");
    }

    if(
        row.active!==1 ||
        row.customer_active!==1
    ){
        return deny("DISABLED");
    }

    if(row.used_count!==0){
        return deny("CONSUMED");
    }

    if(
        !Number.isSafeInteger(row.authorized_at) ||
        row.authorized_at<0 ||
        row.authorized_at>now ||
        !Number.isSafeInteger(
            row.authorization_expires
        ) ||
        row.authorization_expires<=now ||
        !Number.isSafeInteger(row.code_start) ||
        !Number.isSafeInteger(row.code_expires) ||
        row.code_start>now ||
        row.code_expires<=now
    ){
        return deny("EXPIRED");
    }

    if(row.reserved_count!==0){
        return deny("RESERVED");
    }

    let bp;

    try{
        bp=vipDiscountBp(
            "TRAVEL",row.discount_percent
        );
    }catch{
        return deny("UNAVAILABLE");
    }

    if(
        !Number.isSafeInteger(bp) ||
        bp<1 ||
        bp>10000
    ){
        return deny("UNAVAILABLE");
    }

    const eventEnd=Math.floor(
        Date.parse("2027-01-07T05:00:00Z")/1000
    );

    return Object.freeze({
        status:"success",
        mode,
        state:"AUTHORIZED",
        authenticated:true,
        authorized:true,
        purchasing_allowed:true,
        expires:Math.min(
            row.session_expires,
            row.authorization_expires,
            row.code_expires,
            eventEnd
        ),
        type:"TRAVEL",
        discount_percent:bp/100,
        free_shipping:true,
        delivery_method:"CHAYNOVA",
        final_sale:true,
        message:"You're Ready to Shop!"
    });
}

}
export const restoreVipSession=createVipSessionRestorer();
