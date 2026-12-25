import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";

import {
    resolvePaymentMode
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import {
    snapshotHash,
    validateCombinedQuote
} from "./combined-quote-store.mjs";

import {
    authorizeQuote
} from "./quote-authorization.mjs";

import {
    loadQuotePricing
} from "./quote-pricing.mjs";

import {
    prepareShipment
} from "./authoritative-packaging.mjs";

function same(a,b){
    return JSON.stringify(a)===JSON.stringify(b);
}

function reject(){
    throw new Error(
        "Checkout quote unavailable. Request a new quote."
    );
}

function validId(value){
    return typeof value==="string" &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
            .test(value);
}

export function createSecureQuoteReader({
    authorize=authorizeQuote,
    loadPricing=loadQuotePricing,
    prepare=prepareShipment,
    resolveTaxCode,
    allowLiveSimulation=false
}={}){

    if(typeof resolveTaxCode!=="function"){
        throw new Error(
            "Authoritative tax resolver required."
        );
    }

    return async function readQuote(
        db,input,env={}
    ){
        const mode=resolvePaymentMode(env);

        if(mode==="LIVE" && !liveRuntimeOrSimulation(env,allowLiveSimulation)){
            throw Error("LIVE quote retrieval disabled");
        }

        if(
            !input ||
            input.mode!==mode ||
            !validId(input.quote_id) ||
            typeof input.token!=="string" ||
            !/^[a-f0-9]{64}$/.test(input.token)
        ){
            reject();
        }

        const allowed=new Set([
            "mode","quote_id","token"
        ]);

        if(Object.keys(input).some(
            key=>!allowed.has(key)
        )){
            reject();
        }

        await verifyPaymentDatabase(db,env);

        const now=Math.floor(Date.now()/1000);

        const row=await db.prepare(`
            SELECT
                q.id,
                q.owner,
                q.cart,
                q.delivery,
                q.cents AS shipping_cents,
                q.expires AS quote_expires,
                c.address,
                c.service,
                c.tax_cents,
                c.taxable_subtotal,
                s.snapshot_json,
                s.snapshot_hash,
                s.discount_type,
                s.discount_bp,
                s.code_id,
                s.tax_calculation_id,
                s.total_cents,
                s.final_sale_required,
                s.expires AS snapshot_expires
            FROM shipping_quotes q
            JOIN local_quote_context c
                ON c.quote_id=q.id
            JOIN local_quote_snapshots s
                ON s.quote_id=q.id
            WHERE q.id=?
                AND q.expires>?
                AND s.expires>?
        `).bind(
            input.quote_id,now,now
        ).first();

        if(
            !row ||
            typeof row.snapshot_json!=="string" ||
            row.snapshot_json.length>32768 ||
            await snapshotHash(row.snapshot_json)
                !==row.snapshot_hash
        ){
            reject();
        }

        let q;

        try{
            q=JSON.parse(row.snapshot_json);
        }catch{
            reject();
        }

        if(!q || q.mode!==mode){
            reject();
        }

        const auth=await authorize(db,{
            token:input.token,
            codeId:q.code_id,
            address:q.address
        });

        if(
            !auth ||
            auth.owner!==row.owner ||
            auth.owner!==q.owner ||
            auth.session_expires<q.expires ||
            auth.code_id!==q.code_id ||
            auth.discount_type!==q.discount_type ||
            auth.discount_bp!==q.discount_bp ||
            auth.delivery_method!==q.delivery ||
            auth.free_shipping!==
                (q.delivery==="CHAYNOVA") ||
            auth.final_sale_required!==
                q.final_sale_required
        ){
            reject();
        }

        validateCombinedQuote({
            ...q,
            status:"candidate",
            session_hash:auth.session_hash,
            persisted:false,
            payment_allowed:false
        },now,mode);

        if(
            row.cart!==q.cart ||
            row.delivery!==q.delivery ||
            row.address!==q.address ||
            row.service!==q.service ||
            row.shipping_cents!==q.shipping_cents ||
            row.tax_cents!==q.tax_cents ||
            row.taxable_subtotal!==q.subtotal_cents ||
            row.discount_type!==q.discount_type ||
            row.discount_bp!==q.discount_bp ||
            row.code_id!==q.code_id ||
            row.tax_calculation_id!==
                q.tax_calculation_id ||
            row.total_cents!==q.total_cents ||
            row.final_sale_required!==
                Number(q.final_sale_required) ||
            row.quote_expires!==q.expires ||
            row.snapshot_expires!==q.expires
        ){
            reject();
        }

        const items=q.items.map(item=>({
            variant_id:item.variant_id,
            quantity:item.quantity
        }));

        const pricing=await loadPricing(
            db,items,q.discount_bp
        );

        if(
            !pricing ||
            pricing.authoritative!==true ||
            pricing.cart!==q.cart ||
            pricing.discount_bp!==q.discount_bp ||
            pricing.subtotal_cents!==q.subtotal_cents ||
            pricing.regular_subtotal_cents!==
                q.regular_subtotal_cents ||
            pricing.discount_cents!==q.discount_cents ||
            !Array.isArray(pricing.items) ||
            pricing.items.length!==q.items.length
        ){
            reject();
        }

        for(const item of q.items){

            const current=pricing.items.find(
                p=>p.variant_id===item.variant_id
            );

            if(
                !current ||
                current.quantity!==item.quantity ||
                current.unit_cents!==item.unit_cents
            ){
                reject();
            }

            const taxCode=await resolveTaxCode(
                db,item.variant_id
            );

            if(taxCode!==item.tax_code){
                reject();
            }
        }

        if(q.delivery==="USPS"){
            if(mode==="LIVE")throw Error("LIVE USPS quotes disabled");

            const shipment=await prepare(
                db,items
            );

            if(
                !shipment ||
                shipment.status!=="candidate" ||
                shipment.shipping_allowed!==true ||
                shipment.fit_confirmed!==true ||
                shipment.package_id!==q.package_id ||
                shipment.package_code!==q.package_code
            ){
                reject();
            }

            for(const field of [
                "length","width","height","weight",
                "distance_unit","mass_unit"
            ]){
                if(
                    shipment.parcel?.[field]!==
                    q.parcel?.[field]
                ){
                    reject();
                }
            }
        }

        if(
            q.expires<=Math.floor(Date.now()/1000)
        ){
            reject();
        }

        return {
            status:"verified",
            mode,
            quote_id:row.id,
            snapshot_hash:row.snapshot_hash,
            snapshot:q,
            session_hash:auth.session_hash,
            verified_at:
                Math.floor(Date.now()/1000),
            payment_allowed:false
        };
    };
}
