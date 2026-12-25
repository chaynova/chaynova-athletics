import { parseStoredAddress } from "./checkout-address.mjs";
import { vipDiscountBp } from "./vip-discount.mjs";
import {
    sessionHash
} from "./checkout-local.mjs";

import {
    requiresFinalSale
} from "./final-sale.mjs";

function businessDate(now) {
    const parts = new Intl.DateTimeFormat("en-US",{
        timeZone:"America/New_York",
        year:"numeric",
        month:"2-digit",
        day:"2-digit"
    }).formatToParts(new Date(now*1000));

    const get = type =>
        parts.find(p=>p.type===type)?.value;

    return `${get("year")}-${get("month")}-${get("day")}`;
}

export async function authorizeQuote(
    db,
    {
        token,
        codeId=null,
        address,
        now=Math.floor(Date.now()/1000)
    }
) {
    if (
        !db ||
        typeof token!=="string" ||
        !/^[a-f0-9]{64}$/.test(token) ||
        !Number.isSafeInteger(now) ||
        now<0 ||
        typeof address!=="string" ||
        !address.length ||
        address.length>300 ||
        (
            codeId!==null &&
            (
                !Number.isSafeInteger(codeId) ||
                codeId<1
            )
        )
    ) {
        throw new Error("Invalid quote authorization.");
    }

    parseStoredAddress(address);

    const digest=await sessionHash(token);

    const session=await db.prepare(`
        SELECT owner,vip,address,expires
        FROM local_sessions
        WHERE token_hash=?
            AND expires>?
            AND length(owner)>0
    `).bind(digest,now).first();

    if(!session){
        throw new Error("Customer session unavailable.");
    }

    const day=businessDate(now);

    const promotion=await db.prepare(`
        SELECT public_discount_percent AS rate
        FROM business_settings
        WHERE id=1
            AND grand_opening_enabled=1
            AND length(grand_opening_start)=10
            AND length(grand_opening_end)=10
            AND grand_opening_start<=?
            AND grand_opening_end>=?
    `).bind(day,day).first();

    let type="REGULAR";
    let discountBp=0;
    let delivery="USPS";
    let freeShipping=false;

    if(codeId!==null){
        const code=await db.prepare(`
            SELECT
                d.id,
                d.type,
                d.discount_percent,
                d.delivery_method,
                d.free_shipping
            FROM local_vip_authorizations a
            JOIN discount_codes d
                ON d.id=a.code_id
            JOIN vip_customers v
                ON v.id=d.customer_id
            WHERE a.token_hash=?
                AND a.code_id=?
                AND a.expires>?
                AND d.customer_id=?
                AND d.active=1
                AND v.active=1
                AND d.max_uses=1
                AND d.used_count=0
                AND datetime(d.starts_at)
                    <=datetime(?,'unixepoch')
                AND datetime(d.expires_at)
                    >datetime(?,'unixepoch')
                AND NOT EXISTS(
                    SELECT 1
                    FROM discount_reservations r
                    WHERE r.code_id=d.id
                )
        `).bind(
            digest,codeId,now,
            session.vip,now,now
        ).first();

        if(!code){
            throw new Error("VIP authorization unavailable.");
        }

        type=code.type;
        discountBp=vipDiscountBp(code.type,code.discount_percent);

        if(
            type==="PRIVATE" &&
            code.delivery_method==="USPS" &&
            code.free_shipping===0
        ){
            delivery="USPS";

        }else if(
            type==="TRAVEL" &&
            code.delivery_method==="CHAYNOVA" &&
            code.free_shipping===1
        ){
            delivery="CHAYNOVA";
            freeShipping=true;

        }else{
            throw new Error("Invalid VIP configuration.");
        }

    }else if(promotion){
        if(
            typeof promotion.rate!=="number" ||
            !Number.isFinite(promotion.rate)
        ){
            throw new Error("Invalid promotion.");
        }

        discountBp=Math.round(
            promotion.rate*100
        );

        if(
            discountBp<=0 ||
            discountBp>10000
        ){
            throw new Error("Invalid promotion.");
        }

        type="PUBLIC";
    }

    return {
        owner:session.owner,
        session_hash:digest,
        session_expires:session.expires,
        code_id:codeId,
        discount_type:type,
        discount_bp:discountBp,
        delivery_method:delivery,
        free_shipping:freeShipping,
        final_sale_required:requiresFinalSale({
            grandOpeningActive:Boolean(promotion),
            discountBp
        }),
        authorization_only:true
    };
}
