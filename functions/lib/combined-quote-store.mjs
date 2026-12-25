import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";

import {
    requirePaymentMode,
    resolvePaymentMode
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import { validVipDiscountBp } from "./vip-discount.mjs";
import {
    canonicalCart
} from "./shipping-quote.mjs";

import {
    parseStoredAddress
} from "./checkout-address.mjs";

import {
    discountedUnitCents
} from "./checkout-pricing.mjs";

function cents(value){
    return Number.isSafeInteger(value) &&
        value>=0;
}

function positive(value){
    return Number.isSafeInteger(value) &&
        value>0;
}

export async function snapshotHash(value){
    const digest=await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(value)
    );

    return Array.from(
        new Uint8Array(digest),
        b=>b.toString(16).padStart(2,"0")
    ).join("");
}

export function validateCombinedQuote(
    q,
    now=Math.floor(Date.now()/1000),
    mode="TEST"
){
    requirePaymentMode(mode);
    if(
        !q ||
        q.status!=="candidate" ||
        q.mode!==mode ||
        q.persisted!==false ||
        q.payment_allowed!==false ||
        typeof q.owner!=="string" ||
        !q.owner.length ||
        q.owner.length>200 ||
        !/^[a-f0-9]{64}$/.test(q.session_hash) ||
        !positive(q.expires) ||
        q.expires<=now ||
        q.expires>now+900 ||
        !cents(q.regular_subtotal_cents) ||
        !cents(q.discount_cents) ||
        !cents(q.subtotal_cents) ||
        !cents(q.shipping_cents) ||
        !cents(q.tax_cents) ||
        !positive(q.total_cents) ||
        !cents(q.discount_bp) ||
        q.discount_bp>10000 ||
        typeof q.final_sale_required!=="boolean" ||
        !/^taxcalc_[A-Za-z0-9_]+$/.test(
            q.tax_calculation_id
        )
    ){
        throw new Error("Invalid combined quote.");
    }

    parseStoredAddress(q.address);

    if(
        q.regular_subtotal_cents-
            q.discount_cents!==q.subtotal_cents ||
        q.subtotal_cents+
            q.shipping_cents+
            q.tax_cents!==q.total_cents
    ){
        throw new Error("Quote total mismatch.");
    }

    if(!Array.isArray(q.items) ||
       !q.items.length){
        throw new Error("Invalid quote items.");
    }

    const cart=canonicalCart(q.items);

    if(cart!==q.cart){
        throw new Error("Quote cart mismatch.");
    }

    let subtotal=0;

    for(const item of q.items){
        if(
            !cents(item.unit_cents) ||
            !/^txcd_[0-9]{8}$/.test(item.tax_code)
        ){
            throw new Error("Invalid quote item.");
        }

        subtotal+=item.unit_cents*item.quantity;

        if(!cents(subtotal)){
            throw new Error("Quote amount overflow.");
        }
    }

    if(subtotal!==q.subtotal_cents){
        throw new Error("Quote merchandise mismatch.");
    }

    if(q.discount_type==="REGULAR"){
        if(q.code_id!==null || q.discount_bp!==0){
            throw new Error("Invalid regular discount.");
        }

    }else if(q.discount_type==="PUBLIC"){
        if(
            q.code_id!==null ||
            q.discount_bp<=0 ||
            !q.final_sale_required
        ){
            throw new Error("Invalid public discount.");
        }

    }else if(
        ["PRIVATE","TRAVEL"].includes(q.discount_type)
    ){
        if(
            !positive(q.code_id) ||
            !validVipDiscountBp(q.discount_type,q.discount_bp) ||
            !q.final_sale_required
        ){
            throw new Error("Invalid VIP discount.");
        }

    }else{
        throw new Error("Unknown discount type.");
    }

    if(q.discount_type==="TRAVEL"){
        if(
            q.delivery!=="CHAYNOVA" ||
            q.service!=="DIRECT" ||
            q.shipping_cents!==0 ||
            q.shipping_rate_id!==null ||
            q.package_id!==null ||
            q.package_code!==null ||
            q.parcel!==null
        ){
            throw new Error("Invalid TRAVEL quote.");
        }

    }else{
        if(
            q.delivery!=="USPS" ||
            !["GROUND_ADVANTAGE","PRIORITY"]
                .includes(q.service) ||
            !positive(q.shipping_cents) ||
            !positive(q.package_id) ||
            typeof q.package_code!=="string" ||
            !q.package_code.length ||
            typeof q.shipping_rate_id!=="string" ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(
                q.shipping_rate_id
            ) ||
            !q.parcel ||
            q.parcel.distance_unit!=="in" ||
            q.parcel.mass_unit!=="g"
        ){
            throw new Error("Invalid USPS quote.");
        }

        for(const field of [
            "length","width","height"
        ]){
            const value=q.parcel[field];

            if(
                typeof value!=="string" ||
                !/^\d+(\.\d+)?$/.test(value) ||
                Number(value)<=0 ||
                Number(value)>200
            ){
                throw new Error("Invalid parcel dimensions.");
            }
        }

        if(
            typeof q.parcel.weight!=="string" ||
            !/^\d+$/.test(q.parcel.weight) ||
            !positive(Number(q.parcel.weight)) ||
            Number(q.parcel.weight)>31751
        ){
            throw new Error("Invalid parcel weight.");
        }
    }

    return true;
}

// Production-facing export remains TEST-only. This factory permits an
// explicitly constructed offline LIVE regression path; never pass client flags.
export function createCombinedQuotePersister({allowLiveSimulation=false}={}){
    return async function persistCombinedQuote(db,q,env={}){
        const mode=resolvePaymentMode(env);

        if(mode==="LIVE" && !liveRuntimeOrSimulation(env,allowLiveSimulation)){
            throw Error("LIVE quote persistence disabled");
        }

        const now=Math.floor(Date.now()/1000);

        validateCombinedQuote(q,now,mode);
        if(mode==="LIVE" && q.delivery!=="CHAYNOVA")throw Error("LIVE USPS quotes disabled");

        await verifyPaymentDatabase(db,env);

        const quoteId=crypto.randomUUID();

        // Explicit allowlist: do not store session tokens
        // or arbitrary additional customer input.

        const snapshot={
            mode,
            owner:q.owner,
            cart:q.cart,
            items:q.items.map(item=>({
                variant_id:item.variant_id,
                quantity:item.quantity,
                unit_cents:item.unit_cents,
                tax_code:item.tax_code
            })),
            code_id:q.code_id,
            discount_type:q.discount_type,
            discount_bp:q.discount_bp,
            address:q.address,
            delivery:q.delivery,
            service:q.service,
            regular_subtotal_cents:
                q.regular_subtotal_cents,
            discount_cents:q.discount_cents,
            subtotal_cents:q.subtotal_cents,
            shipping_cents:q.shipping_cents,
            tax_cents:q.tax_cents,
            total_cents:q.total_cents,
            tax_calculation_id:q.tax_calculation_id,
            shipping_rate_id:q.shipping_rate_id,
            package_id:q.package_id,
            package_code:q.package_code,
            parcel:q.parcel===null?null:{
                length:q.parcel.length,
                width:q.parcel.width,
                height:q.parcel.height,
                weight:q.parcel.weight,
                distance_unit:q.parcel.distance_unit,
                mass_unit:q.parcel.mass_unit
            },
            final_sale_required:q.final_sale_required,
            expires:q.expires
        };

        const json=JSON.stringify(snapshot);

        if(json.length>32768){
            throw new Error("Quote snapshot too large.");
        }

        const digest=await snapshotHash(json);

        const statements=[];

        const guard=(condition,...args)=>{
            statements.push(
                db.prepare(`
                    INSERT INTO checkout_local_guard
                    SELECT CASE WHEN ${condition}
                        THEN 1 ELSE 0 END
                `).bind(...args)
            );
        };

        guard(`
            EXISTS(
                SELECT 1 FROM local_sessions
                WHERE token_hash=?
                    AND owner=?
                    AND expires>=?
            )
        `,q.session_hash,q.owner,q.expires);

        if(q.code_id!==null){
            guard(`
                EXISTS(
                    SELECT 1
                    FROM local_vip_authorizations a
                    JOIN local_sessions s
                        ON s.token_hash=a.token_hash
                    JOIN discount_codes d
                        ON d.id=a.code_id
                    JOIN vip_customers v
                        ON v.id=d.customer_id
                    WHERE a.token_hash=?
                        AND a.code_id=?
                        AND a.expires>=?
                        AND s.vip=d.customer_id
                        AND d.type=?
                        AND d.discount_percent=?
                        AND d.delivery_method=?
                        AND d.free_shipping=?
                        AND d.active=1
                        AND v.active=1
                        AND d.max_uses=1
                        AND d.used_count=0
                        AND datetime(d.starts_at)
                            <=datetime(?,'unixepoch')
                        AND datetime(d.expires_at)
                            >=datetime(?,'unixepoch')
                        AND NOT EXISTS(
                            SELECT 1
                            FROM discount_reservations r
                            WHERE r.code_id=d.id
                        )
                )
            `,
            q.session_hash,
            q.code_id,
            q.expires,
            q.discount_type,
            q.discount_bp / 100,
            q.delivery,
            q.delivery==="CHAYNOVA"?1:0,
            now,
            q.expires);
        }

        // Recheck current merchandise prices and stock.
        // A price change between quote construction
        // and persistence must invalidate the quote.

        let regularSubtotal=0;

        for(const item of q.items){

            const row=await db.prepare(`
                SELECT v.regular_price_cents AS price
                FROM product_variants v
                JOIN chaynova_variant_readiness vr
                    ON vr.variant_id=v.id
                JOIN chaynova_product_readiness pr
                    ON pr.product_id=v.product_id
                WHERE v.id=?
                    AND v.active=1
                    AND vr.ready=1
                    AND pr.active=1
                    AND pr.ready=1
                    AND v.stock_quantity-
                        v.reserved_quantity>=?
            `).bind(
                item.variant_id,item.quantity
            ).first();

            if(
                !row ||
                discountedUnitCents(
                    row.price,q.discount_bp
                )!==item.unit_cents
            ){
                throw new Error("Merchandise price changed.");
            }

            regularSubtotal+=row.price*item.quantity;

            guard(`
                EXISTS(
                    SELECT 1
                    FROM product_variants v
                    JOIN chaynova_variant_readiness vr
                        ON vr.variant_id=v.id
                    JOIN chaynova_product_readiness pr
                        ON pr.product_id=v.product_id
                    WHERE v.id=?
                        AND v.regular_price_cents=?
                        AND v.active=1
                        AND vr.ready=1
                        AND pr.active=1
                        AND pr.ready=1
                        AND v.stock_quantity-
                            v.reserved_quantity>=?
                )
            `,
            item.variant_id,
            row.price,
            item.quantity);
        }

        if(regularSubtotal!==q.regular_subtotal_cents){
            throw new Error("Regular subtotal changed.");
        }

        statements.push(
            db.prepare(`
                INSERT INTO shipping_quotes
                (id,owner,cart,delivery,cents,expires)
                VALUES (?,?,?,?,?,?)
            `).bind(
                quoteId,q.owner,q.cart,q.delivery,
                q.shipping_cents,q.expires
            ),

            db.prepare(`
                INSERT INTO local_quote_context
                (
                    quote_id,address,service,
                    tax_cents,taxable_subtotal
                )
                VALUES (?,?,?,?,?)
            `).bind(
                quoteId,q.address,q.service,
                q.tax_cents,q.subtotal_cents
            ),

            db.prepare(`
                INSERT INTO local_quote_snapshots
                (
                    quote_id,snapshot_json,snapshot_hash,
                    discount_type,discount_bp,code_id,
                    tax_calculation_id,total_cents,
                    final_sale_required,created_at,expires
                )
                VALUES (?,?,?,?,?,?,?,?,?,?,?)
            `).bind(
                quoteId,json,digest,
                q.discount_type,q.discount_bp,q.code_id,
                q.tax_calculation_id,q.total_cents,
                Number(q.final_sale_required),
                now,q.expires
            ),

            db.prepare(`
                DELETE FROM checkout_local_guard
            `)
        );

        await db.batch(statements);

        // Return only customer-safe quote information.
        return {
            status:"success",
            mode,
            quote_id:quoteId,
            discount_type:q.discount_type,
            discount_bp:q.discount_bp,
            delivery:q.delivery,
            service:q.service,
            subtotal_cents:q.subtotal_cents,
            shipping_cents:q.shipping_cents,
            tax_cents:q.tax_cents,
            total_cents:q.total_cents,
            final_sale_required:q.final_sale_required,
            expires:q.expires,
            persisted:true,
            payment_allowed:false
        };
    };
}

export const persistCombinedQuote=createCombinedQuotePersister();
