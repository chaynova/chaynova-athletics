import {paymentRuntimeAllowed,checkoutHandoffContract} from "./payment-runtime.mjs";
import {
    resolvePaymentMode,
    requirePaymentMode,
    expectedDatabaseLivemode,
    validateDatabasePaymentMode,
    validateStripeKey,
    validateStripeSessionId
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import {
    getOrCreateStripeRequest
} from "./stripe-request-store.mjs";

import {
    submitStoredCheckout
} from "./stripe-session-submit.mjs";

import {
    snapshotHash
} from "./combined-quote-store.mjs";


export function buildReservedMerchandiseName(item){

    if(!item || typeof item!=="object"){
        throw Error("Invalid merchandise description");
    }

    const clean=(value)=>{

        if(typeof value!=="string"){
            throw Error("Invalid merchandise description");
        }

        for(const char of value){

            const code=char.codePointAt(0);

            if(code<32 || (code>=127 && code<=159)){
                throw Error("Invalid merchandise description");
            }
        }

        const normalized=value.normalize("NFC")
            .trim().split(" ").filter(Boolean).join(" ");

        if(!normalized){
            throw Error("Missing merchandise description");
        }

        return normalized;
    };

    const brand=clean(item.product_brand);
    const name=clean(item.product_name);
    const color=clean(item.variant_color);
    const size=clean(item.variant_size);

    const title=name.toLowerCase().startsWith(
        brand.toLowerCase()+" "
    ) || name.toLowerCase()===brand.toLowerCase()
        ? name
        : brand+" — "+name;

    const result=title+" ("+color+" / "+size+")";

    if(result.length>200){
        throw Error("Merchandise description too long");
    }

    return result;
}

export function validateTravelPaymentHandoff(
    order,items,snapshot,now,mode="TEST"
){
    requirePaymentMode(mode);

    if(
        !order ||
        typeof order.id!=="string" ||
        !/^[a-zA-Z0-9-]{1,80}$/.test(order.id) ||
        order.order_status!=="HELD" ||
        !["CREATING","OPEN"].includes(order.status) ||
        !validateDatabasePaymentMode(order,mode) ||
        order.currency!=="usd" ||
        order.idempotency_key!=="checkout-"+order.id ||
        !Number.isSafeInteger(now) ||
        !Number.isSafeInteger(order.expires) ||
        order.expires<=now ||
        !snapshot ||
        snapshot.mode!==mode ||
        snapshot.discount_type!=="TRAVEL" ||
        snapshot.delivery!=="CHAYNOVA" ||
        snapshot.service!=="DIRECT" ||
        snapshot.shipping_cents!==0 ||
        snapshot.final_sale_required!==true ||
        !Number.isSafeInteger(snapshot.code_id) ||
        snapshot.code_id<1 ||
        !Number.isSafeInteger(snapshot.discount_bp) ||
        snapshot.discount_bp<=0 ||
        snapshot.discount_bp>10000 ||
        order.shipping!==0 ||
        order.subtotal!==snapshot.subtotal_cents ||
        order.tax_cents!==snapshot.tax_cents ||
        order.expected_total_cents!==snapshot.total_cents ||
        order.receipt_total!==snapshot.total_cents ||
        order.customer_address!==snapshot.address ||
        order.owner!==snapshot.owner ||
        order.final_accepted!==1 ||
        order.accepted_discount_type!=="TRAVEL" ||
        order.accepted_discount_bp!==snapshot.discount_bp
    ){
        throw Error("Invalid TRAVEL payment reservation");
    }

    if(
        !Number.isSafeInteger(order.subtotal) ||
        order.subtotal<0 ||
        !Number.isSafeInteger(order.tax_cents) ||
        order.tax_cents<0 ||
        !Number.isSafeInteger(order.expected_total_cents) ||
        order.expected_total_cents<=0 ||
        order.subtotal+order.tax_cents!==
            order.expected_total_cents ||
        !Array.isArray(items) ||
        !Array.isArray(snapshot.items) ||
        items.length<1 ||
        items.length>20 ||
        items.length!==snapshot.items.length
    ){
        throw Error("Payment amount mismatch");
    }

    const seen=new Set();
    let subtotal=0;

    for(const item of items){

        if(
            !Number.isSafeInteger(item.variant_id) ||
            item.variant_id<1 ||
            seen.has(item.variant_id) ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity<1 ||
            item.quantity>100 ||
            !Number.isSafeInteger(item.unit_cents) ||
            item.unit_cents<0 ||
            typeof item.name!=="string" ||
            !item.name.trim() ||
            item.name.length>200 ||
            !/^txcd_[0-9]{8}$/.test(item.tax_code)
        ){
            throw Error("Invalid reserved merchandise");
        }

        seen.add(item.variant_id);

        const quoted=snapshot.items.find(
            x=>x.variant_id===item.variant_id
        );

        if(
            !quoted ||
            quoted.quantity!==item.quantity ||
            quoted.unit_cents!==item.unit_cents ||
            quoted.tax_code!==item.tax_code
        ){
            throw Error("Reserved merchandise mismatch");
        }

        subtotal+=item.quantity*item.unit_cents;
    }

    if(subtotal!==order.subtotal){
        throw Error("Reserved subtotal mismatch");
    }

    return true;
}

export function createTravelPaymentHandoff({
    prepare=getOrCreateStripeRequest,
    submit=submitStoredCheckout
}={}){

    return async function handoff(
        db,env,input
    ){

        const mode=resolvePaymentMode(env);

        if(!paymentRuntimeAllowed(env,mode,{allowLiveSimulation:submit!==submitStoredCheckout})){
            throw Error(mode==="LIVE"?"LIVE payment handoff disabled":"Sandbox checkout disabled");
        }

        if(!validateStripeKey(
            env.STRIPE_SECRET_KEY,mode
        )){
            throw Error("Invalid sandbox credentials");
        }

        if(
            !input ||
            typeof input.owner!=="string" ||
            !input.owner ||
            typeof input.order_id!=="string" ||
            !/^[a-zA-Z0-9-]{1,80}$/.test(input.order_id) ||
            typeof input.request_hash!=="string" ||
            !/^[a-f0-9]{64}$/.test(input.request_hash)
        ){
            throw Error("Invalid payment handoff");
        }

        await verifyPaymentDatabase(db,env);

        const now=Math.floor(Date.now()/1000);

        const order=await db.prepare(`
            SELECT
                o.id,
                o.owner,
                o.status AS order_status,
                o.subtotal,
                o.shipping,
                o.expires,
                p.status,
                p.livemode,
                p.currency,
                p.idempotency_key,
                p.expected_total_cents,
                p.stripe_session_id,
                r.request_hash,
                r.tax_cents,
                r.total_cents AS receipt_total,
                c.delivery_address AS customer_address,
                a.final AS final_accepted,
                a.discount_type AS accepted_discount_type,
                a.discount_bp AS accepted_discount_bp,
                q.snapshot_json,
                q.snapshot_hash
            FROM orders o
            JOIN checkout_payments p
                ON p.order_id=o.id
            JOIN local_checkout_receipts r
                ON r.order_id=o.id
            JOIN local_order_customers c
                ON c.order_id=o.id
            JOIN policy_acceptances a
                ON a.order_id=o.id
            JOIN local_quote_snapshots q
                ON q.quote_id=o.quote_id
            WHERE o.id=?
                AND o.owner=?
                AND r.request_hash=?
                AND p.livemode=?
        `).bind(
            input.order_id,
            input.owner,
            input.request_hash,
            expectedDatabaseLivemode(mode)
        ).first();

        if(
            !order ||
            order.id!==input.order_id ||
            order.owner!==input.owner ||
            order.request_hash!==input.request_hash ||
            typeof order.snapshot_json!=="string" ||
            order.snapshot_json.length>32768 ||
            await snapshotHash(order.snapshot_json)
                !==order.snapshot_hash
        ){
            throw Error("Payment reservation unavailable");
        }

        const snapshot=JSON.parse(order.snapshot_json);

        const result=await db.prepare(`
            SELECT
                i.variant_id,
                i.quantity,
                i.unit_cents,
                p.name AS product_name,
                p.brand AS product_brand,
                v.color AS variant_color,
                v.size AS variant_size
            FROM order_items i
            JOIN product_variants v
                ON v.id=i.variant_id
            JOIN products p
                ON p.id=v.product_id
            WHERE i.order_id=?
            ORDER BY i.variant_id
        `).bind(order.id).all();

        if(!Array.isArray(result?.results)){
            throw Error("Reserved merchandise unavailable");
        }

        const items=result.results.map(item=>{

            const quoted=snapshot.items?.find(
                x=>x.variant_id===item.variant_id
            );

            return {
                ...item,
                name:buildReservedMerchandiseName(item),
                tax_code:quoted?.tax_code
            };
        });

        validateTravelPaymentHandoff(
            order,items,snapshot,now,mode
        );

        if(order.status==="CREATING"){

            await prepare(
                db,order,items,now,mode
            );

        }else if(!validateStripeSessionId(
            order.stripe_session_id,mode
        )){
            throw Error("Stored session unavailable");
        }

        const session=await submit(
            db,env,order.id,now
        );

        if(
            !validateStripeSessionId(session?.id,mode) ||
            !Number.isSafeInteger(session.expires_at) ||
            session.expires_at!==order.expires ||
            session.expires_at<=now ||
            (
                order.status==="OPEN" &&
                session.id!==order.stripe_session_id
            )
        ){
            throw Error("Payment session mismatch");
        }

        const url=new URL(session.url);

        if(
            url.protocol!=="https:" ||
            url.hostname!=="checkout.stripe.com" ||
            url.username ||
            url.password ||
            url.port ||
            !["/c/pay/"+session.id,"/c/pay/"+session.id+"/","/g/pay/"+session.id,"/g/pay/"+session.id+"/"].includes(url.pathname)
        ){
            throw Error("Invalid payment session URL");
        }

        return {
            ...checkoutHandoffContract(mode,env),
            mode,
            order_id:order.id,
            checkout_url:session.url,
            expires_at:session.expires_at
        };
    };
}
