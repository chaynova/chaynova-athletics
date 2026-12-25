import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";

import {
    resolvePaymentMode,
    validateStripeSessionId,
    expectedDatabaseLivemode
} from "./payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "./payment-database-mode.mjs";

import {
    validateCustomerDelivery,
    verifyCustomerQuoteAddress
} from "./customer-delivery.mjs";

import { parseStoredAddress } from "./checkout-address.mjs";
import { vipDiscountBp, validVipDiscountBp } from "./vip-discount.mjs";
import { PAYMENT_HOLD_SECONDS, appendPaymentResourceGuards, appendPackageReservation } from "./payment-reservation.mjs";
import { snapshotHash } from "./combined-quote-store.mjs";
import { requiresFinalSale, validateFinalSaleAcceptance } from "./final-sale.mjs";
import { discountedUnitCents } from "./checkout-pricing.mjs";

const OFFLINE_RESERVATION=Symbol("offline-reservation");

const hash=async x=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(x)))),v=>v.toString(16).padStart(2,'0')).join('');

function customerConfirmationFields(customerRecord){
    return customerRecord ? [[
        customerRecord.name,
        customerRecord.email,
        customerRecord.phone,
        customerRecord.canonical_address,
        customerRecord.delivery_instructions,
        customerRecord.delivery_arrangement
    ]] : [];
}

export async function confirmationFingerprint(
    fields, customerRecord=null
){
    if(!Array.isArray(fields)){
        throw Error("Invalid confirmation fields");
    }
    return hash([
        ...fields,
        ...customerConfirmationFields(customerRecord)
    ]);
}

// Keep the existing durable hash format. Reuse it when authorizing payment
// and recovery so a different token with the same owner cannot reuse a hold.
export async function checkoutRequestHash(r,customerRecord=null,digest=null){
 return hash([r.key,r.quote,[...r.lines].sort((a,b)=>a[0]-b[0]),r.other,r.code??null,r.policy,r.confirmed,r.address,r.acks?.age,r.acks?.terms,r.acks?.privacy,r.acks?.final,
    ...customerConfirmationFields(customerRecord),
    ...(customerRecord && digest!==null
        ? [["CHAYNOVA-SESSION-BOUND-V1",digest]]
        : [])
 ]);
}

const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
const businessDate = now => {
 const parts = new Intl.DateTimeFormat('en-US',{
  timeZone:'America/New_York',
  year:'numeric',
  month:'2-digit',
  day:'2-digit'
 }).formatToParts(new Date(now*1000));
 const get = type => parts.find(p=>p.type===type)?.value;
 return `${get('year')}-${get('month')}-${get('day')}`;
};
const pubSQL="SELECT public_discount_percent AS rate FROM business_settings WHERE id=1 AND grand_opening_enabled=1 AND length(grand_opening_start)=10 AND length(grand_opening_end)=10 AND grand_opening_start<=? AND grand_opening_end>=?";
const codeSQL="SELECT d.id,d.type,d.discount_percent,d.delivery_method,d.free_shipping FROM discount_codes d JOIN vip_customers v ON v.id=d.customer_id WHERE d.id=? AND v.id=? AND v.active=1 AND d.active=1 AND (d.starts_at IS NULL OR datetime(d.starts_at)<=datetime(?,'unixepoch')) AND (d.expires_at IS NULL OR datetime(d.expires_at)>datetime(?,'unixepoch')) AND d.used_count>=0 AND d.used_count+(SELECT count(*) FROM discount_reservations WHERE code_id=d.id)<d.max_uses";
const itemSQL="SELECT v.regular_price_cents AS price FROM product_variants v JOIN chaynova_variant_readiness vr ON vr.variant_id=v.id JOIN chaynova_product_readiness pr ON pr.product_id=v.product_id WHERE v.id=? AND v.active=1 AND vr.ready=1 AND pr.active=1 AND pr.ready=1 AND v.stock_quantity-v.reserved_quantity>=?";
const quoteSQL='SELECT delivery,cents,expires FROM shipping_quotes WHERE id=? AND owner=? AND cart=? AND expires>?';
export async function checkout(db,identity,r,version,now,offer,{preview=false,fail=false,context=null,payment=false,verifiedQuote=null,env={},customer=null,offlineMode=null}={}) {
 const mode=resolvePaymentMode(env);

 if(mode==="LIVE" && (!liveRuntimeOrSimulation(env,offlineMode===OFFLINE_RESERVATION) || !payment || !customer)){
     throw Error("LIVE checkout reservation disabled");
 }

 if(payment){
     await verifyPaymentDatabase(db,env);
 }

 const customerRecord=customer===null
    ? null
    : validateCustomerDelivery(customer);

 if(customerRecord){
    if(!payment){
        throw Error("Customer payment reservation required");
    }

    verifyCustomerQuoteAddress(
        customerRecord,r.address
    );

    if(
        verifiedQuote?.snapshot?.discount_type!=="TRAVEL" ||
        verifiedQuote?.snapshot?.delivery!=="CHAYNOVA" ||
        verifiedQuote?.snapshot?.shipping_cents!==0
    ){
        throw Error("TRAVEL reservation required");
    }

    verifyCustomerQuoteAddress(
        customerRecord,
        verifiedQuote.snapshot.address
    );
 }

 const owner=identity?.owner, vip=identity?.vip??0;
 if(typeof owner!=='string'||!owner||typeof r.key!=='string'||! /^[a-zA-Z0-9-]{1,80}$/.test(r.key)||typeof r.quote!=='string'||!Array.isArray(r.lines)||!r.lines.length||r.lines.length>20||r.lines.some(x=>!Array.isArray(x)||x.length!==2||!x.every(Number.isSafeInteger)||x[0]<1||x[1]<1||x[1]>100)||new Set(r.lines.map(x=>x[0])).size!==r.lines.length||typeof r.other!=='boolean'||(r.code!=null&&!Number.isSafeInteger(r.code))||(r.other&&r.code!=null)) throw Error('request');
 const lines=[...r.lines].sort((a,b)=>a[0]-b[0]), cart=JSON.stringify(lines), s=(sql,...args)=>stmt(db,sql,...args), guards=[];
 const guard=(sql,...args)=>guards.push(s('INSERT INTO checkout_local_guard SELECT CASE WHEN ('+sql+') THEN 1 ELSE 0 END',...args));
 const qa=[r.quote,owner,cart,now], q=await s(quoteSQL,...qa).first(); if(!q) throw Error('quote');
 guard('EXISTS(SELECT 1 FROM ('+quoteSQL+') WHERE delivery=? AND cents=? AND expires=?)',...qa,q.delivery,q.cents,q.expires);

 if(r.code!=null){
    if(!context ||
       typeof context.token!=='string' ||
       !/^[a-f0-9]{64}$/.test(context.token))
        throw Error('VIP session required');

    const authorizationSQL=
        'SELECT 1 FROM local_vip_authorizations a '+
        'JOIN local_sessions s ON s.token_hash=a.token_hash '+
        'WHERE a.token_hash=? AND a.code_id=? '+
        'AND a.expires>? AND s.expires>? '+
        'AND s.owner=? AND s.vip=?';

    const authorizationArgs=[
        context.token,r.code,now,now,owner,vip
    ];

    if(!await s(
        authorizationSQL,...authorizationArgs
    ).first()) throw Error('VIP authorization');

    guard(
        'EXISTS('+authorizationSQL+')',
        ...authorizationArgs
    );
 }

 const day=businessDate(now);const pub=await s(pubSQL,day,day).first(); let kind='REGULAR',bp=0,delivery='USPS';
 if(r.code!=null){const ca=[r.code,vip,now,now], d=await s(codeSQL,...ca).first(); if(!d||!((d.type==='PRIVATE'&&d.free_shipping===0&&d.delivery_method==='USPS')||(d.type==='TRAVEL'&&d.free_shipping===1&&d.delivery_method==='CHAYNOVA')))throw Error('code'); kind=d.type; bp=vipDiscountBp(d.type,d.discount_percent); delivery=d.delivery_method;  guard('EXISTS(SELECT 1 FROM ('+codeSQL+') WHERE type=? AND discount_percent=? AND delivery_method=? AND free_shipping=?)',...ca,kind,d.discount_percent,delivery,d.free_shipping);}
 else {guard(pub?'EXISTS(SELECT 1 FROM ('+pubSQL+') WHERE rate=?)':'NOT EXISTS('+pubSQL+')',...([day,day].concat(pub?[pub.rate]:[]))); if(r.other){if(pub||!offer?.enabled||now<offer.start||now>=offer.end)throw Error('other');kind='OTHER';bp=offer.bp;}else if(pub){kind='PUBLIC';bp=Math.round(pub.rate*100);}}
 if(!Number.isSafeInteger(bp)||bp<0||bp>10000||(kind!=='REGULAR'&&bp===0)||q.delivery!==delivery||(delivery==='CHAYNOVA'&&q.cents!==0))throw Error('discount or delivery');
 const items=[];for(const [id,n] of lines){const v=await s(itemSQL,id,n).first();if(!v)throw Error('stock');guard('EXISTS(SELECT 1 FROM ('+itemSQL+') WHERE price=?)',id,n,v.price);items.push([id,n,discountedUnitCents(v.price,bp)]);}
 const subtotal=items.reduce((a,[i,n,p])=>a+n*p,0);
 if(context){if(context.taxable_subtotal!==subtotal||!Number.isSafeInteger(context.tax_cents)||context.tax_cents<0||context.tax_cents>subtotal+q.cents)throw Error('tax');guard('EXISTS(SELECT 1 FROM local_sessions WHERE token_hash=? AND owner=? AND vip=? AND expires>?)',context.token,owner,vip,now);guard('EXISTS(SELECT 1 FROM local_quote_context WHERE quote_id=? AND address=? AND service=? AND tax_cents=? AND taxable_subtotal=?)',r.quote,r.address,context.service,context.tax_cents,subtotal);}
 guard(pub
        ? 'EXISTS(SELECT 1 FROM ('+pubSQL+') WHERE rate=?)'
        : 'NOT EXISTS('+pubSQL+')',
        ...([day,day].concat(pub?[pub.rate]:[]))
    );

 const finalSaleRequired = requiresFinalSale({
    grandOpeningActive: Boolean(pub),
    discountBp: bp
 });


 // Payment reservations require an internally verified quote.
 if(payment){

    const verified=verifiedQuote;
    const snapshot=verified?.snapshot;

    if(
        !context ||
        !verified ||
        verified.status!=="verified" ||
        verified.mode!==mode ||
        verified.payment_allowed!==false ||
        verified.quote_id!==r.quote ||
        verified.session_hash!==context.token ||
        !/^[a-f0-9]{64}$/.test(verified.snapshot_hash) ||
        !snapshot ||
        snapshot.mode!==mode ||
        snapshot.owner!==owner ||
        snapshot.cart!==cart ||
        snapshot.address!==r.address ||
        snapshot.delivery!==delivery ||
        snapshot.service!==context.service ||
        snapshot.discount_type!==kind ||
        snapshot.discount_bp!==bp ||
        snapshot.code_id!==(r.code??null) ||
        snapshot.subtotal_cents!==subtotal ||
        snapshot.shipping_cents!==q.cents ||
        snapshot.tax_cents!==context.tax_cents ||
        snapshot.total_cents!==
            subtotal+q.cents+context.tax_cents ||
        snapshot.final_sale_required!==finalSaleRequired ||
        snapshot.expires!==q.expires ||
        snapshot.expires<=now ||
        !Array.isArray(snapshot.items)
    ){
        throw Error("Verified payment quote required");
    }

    if(
        await snapshotHash(JSON.stringify(snapshot))
        !==verified.snapshot_hash
    ){
        throw Error("Quote integrity");
    }

    appendPaymentResourceGuards(guard,snapshot);

    // Reject a reservation crossing the New York
    // business-date boundary during checkout.
    guard(
        "date('now',?)=?",
        (() => {
            const parts=new Intl.DateTimeFormat(
                'en-US',{
                    timeZone:'America/New_York',
                    timeZoneName:'longOffset'
                }
            ).formatToParts(new Date(now*1000));

            const offset=parts.find(
                p=>p.type==='timeZoneName'
            )?.value?.replace('GMT','');

            if(!/^[+-][0-9]{2}:[0-9]{2}$/.test(offset||'')){
                throw Error("Business timezone unavailable");
            }

            return offset;
        })(),
        day
    );

    const quotedItems=snapshot.items.map(item=>[
        item.variant_id,
        item.quantity,
        item.unit_cents
    ]).sort((a,b)=>a[0]-b[0]);

    if(JSON.stringify(quotedItems)!==JSON.stringify(items)){
        throw Error("Quote merchandise changed");
    }

    if(r.code!=null && !validVipDiscountBp(kind,bp)){
        throw Error("VIP discount changed");
    }

    guard(
        `EXISTS(
            SELECT 1
            FROM local_quote_snapshots
            WHERE quote_id=?
                AND snapshot_hash=?
                AND snapshot_json=?
                AND discount_type=?
                AND discount_bp=?
                AND code_id IS ?
                AND tax_calculation_id=?
                AND total_cents=?
                AND final_sale_required=?
                AND expires=?
                AND expires>CAST(strftime('%s','now') AS INTEGER)
        )`,
        r.quote,
        verified.snapshot_hash,
        JSON.stringify(snapshot),
        kind,
        bp,
        r.code??null,
        snapshot.tax_calculation_id,
        snapshot.total_cents,
        Number(finalSaleRequired),
        snapshot.expires
    );

    guard(
        `EXISTS(
            SELECT 1 FROM local_sessions
            WHERE token_hash=?
                AND owner=?
                AND expires>CAST(strftime('%s','now') AS INTEGER)
        )`,
        context.token,
        owner
    );

    guard(
        "NOT EXISTS(SELECT 1 FROM orders WHERE quote_id=?)",
        r.quote
    );

    if(r.code!=null){

        guard(
            `EXISTS(
                SELECT 1
                FROM local_vip_authorizations a
                JOIN discount_codes d ON d.id=a.code_id
                JOIN vip_customers v ON v.id=d.customer_id
                WHERE a.token_hash=?
                    AND a.code_id=?
                    AND a.expires>
                        CAST(strftime('%s','now') AS INTEGER)
                    AND d.customer_id=?
                    AND d.active=1
                    AND v.active=1
                    AND d.type=?
                    AND d.discount_percent=?
                    AND d.max_uses=1
                    AND d.used_count=0
                    AND datetime(d.starts_at)<=datetime('now')
                    AND datetime(d.expires_at)>datetime('now')
                    AND NOT EXISTS(
                        SELECT 1 FROM discount_reservations
                        WHERE code_id=d.id
                    )
            )`,
            context.token,
            r.code,
            vip,
            kind,
            bp / 100
        );
    }

    if(delivery==="USPS"){

        const parcel=snapshot.parcel;

        if(
            !parcel ||
            !Number.isSafeInteger(snapshot.package_id) ||
            snapshot.package_id<=0 ||
            parcel.distance_unit!=="in" ||
            parcel.mass_unit!=="g"
        ){
            throw Error("Package verification required");
        }

        const quantity=lines.reduce(
            (sum,item)=>sum+item[1],0
        );

        const weightParts=lines.map(
            ()=>"(SELECT weight_grams * ? FROM product_variants WHERE id=?)"
        );

        const weightArgs=lines.flatMap(
            ([id,n])=>[n,id]
        );

        guard(
            `EXISTS(
                SELECT 1 FROM shipping_packages
                WHERE id=?
                    AND package_code=?
                    AND active=1
                    AND verified=1
                    AND auto_select=1
                    AND stock_quantity>0
                    AND length_inches=?
                    AND width_inches=?
                    AND height_inches=?
                    AND max_items>=?
                    AND max_weight_grams>=?
                    AND empty_weight_grams+
                        (${weightParts.join("+")})=?
            )`,
            snapshot.package_id,
            snapshot.package_code,
            Number(parcel.length),
            Number(parcel.width),
            Number(parcel.height),
            quantity,
            Number(parcel.weight),
            ...weightArgs,
            Number(parcel.weight)
        );

        for(const [id] of lines){
            guard(
                `EXISTS(
                    SELECT 1 FROM product_variants
                    WHERE id=?
                        AND typeof(weight_grams)='integer'
                        AND weight_grams>0
                )`,
                id
            );
        }
    }
 }

 const fp=await confirmationFingerprint(
    [owner,r.quote,items,kind,bp,delivery,q.cents,
     version,finalSaleRequired,r.address??null,
     ...(context?[context.service,context.tax_cents]:[])],
    customerRecord
 ); if(preview)return fp;
 if(r.policy!==version||r.confirmed!==fp||![r.acks?.age,r.acks?.terms,r.acks?.privacy].every(x=>x===true))throw Error('acceptance');
 const finalSaleAccepted =
    validateFinalSaleAcceptance(
        finalSaleRequired,
        r.acks?.final
    );

 if(payment&&(!context||
 !Number.isSafeInteger(subtotal+q.cents+context.tax_cents)||
 subtotal+q.cents+context.tax_cents<=0))
 throw Error('payment context');
 const id=crypto.randomUUID(), batch=[...guards,s('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?,?)',id,owner,r.key,fp,r.quote,'HELD',payment?now+PAYMENT_HOLD_SECONDS:Math.min(now+30,q.expires),items.reduce((a,[i,n,p])=>a+n*p,0),q.cents)];
 if(customerRecord){
    batch.push(s(
        `INSERT INTO local_order_customers
        (
            order_id,
            customer_name,
            customer_email,
            customer_phone,
            delivery_address,
            delivery_instructions,
            delivery_arrangement,
            created_at
        )
        VALUES (?,?,?,?,?,?,?,?)`,
        id,
        customerRecord.name,
        customerRecord.email,
        customerRecord.phone,
        customerRecord.canonical_address,
        customerRecord.delivery_instructions,
        customerRecord.delivery_arrangement,
        now
    ));
 }

 for(const [i,n,p] of items)batch.push(s('INSERT INTO order_items VALUES(?,?,?,?)',id,i,n,p),s('UPDATE product_variants SET reserved_quantity=reserved_quantity+? WHERE id=?',n,i),s('INSERT INTO inventory_reservations VALUES(?,?,?)',id,i,n));
 if(payment){
    appendPackageReservation(
        batch,db,id,verifiedQuote.snapshot,now
    );
 }
 if(r.code!=null)batch.push(s('INSERT INTO discount_reservations VALUES(?,?)',id,r.code));
 const acceptance=s('INSERT INTO policy_acceptances(order_id,owner,policy_id,fingerprint,discount_type,discount_bp,age,terms,privacy,final,accepted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,owner,version,fp,kind,bp,1,1,1,finalSaleAccepted,now);batch.push(acceptance);if(context)batch.push(s('INSERT INTO local_checkout_receipts VALUES(?,?,?,?)',id,context.requestHash,context.tax_cents,subtotal+q.cents+context.tax_cents));if(payment)batch.push(s(
 'INSERT INTO checkout_payments (order_id,idempotency_key,currency,expected_total_cents,livemode,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
 id,'checkout-'+id,'usd',
 subtotal+q.cents+context.tax_cents,
 expectedDatabaseLivemode(mode),'CREATING',now,now
 ));if(fail)batch.push(s('INSERT INTO policy_acceptances SELECT * FROM policy_acceptances WHERE order_id=?',id));batch.push(s('DELETE FROM checkout_local_guard'));await db.batch(batch);return id;
}
export async function sweep(db,now){const s=(sql,...args)=>stmt(db,sql,...args);const due="SELECT id FROM orders WHERE status='HELD' AND expires<=? AND NOT EXISTS (SELECT 1 FROM checkout_payments p WHERE p.order_id=orders.id AND p.status IN ('CREATING','OPEN','PAID','REVIEW_REQUIRED'))";await db.batch([s('UPDATE product_variants SET reserved_quantity=reserved_quantity-(SELECT coalesce(sum(quantity),0) FROM inventory_reservations WHERE variant_id=product_variants.id AND order_id IN ('+due+'))',now),s('DELETE FROM inventory_reservations WHERE order_id IN ('+due+')',now),s('DELETE FROM discount_reservations WHERE order_id IN ('+due+')',now),s('DELETE FROM local_package_reservations WHERE order_id IN ('+due+')',now),s("UPDATE orders SET status='EXPIRED' WHERE id IN (SELECT id FROM orders WHERE status='HELD' AND expires<=? AND NOT EXISTS (SELECT 1 FROM checkout_payments p WHERE p.order_id=orders.id AND p.status IN ('CREATING','OPEN','PAID','REVIEW_REQUIRED')))",now)]);}

export async function hardened(db,token,r,version,now,offer,{preview=false,fail=false,payment=false,replayOnly=false,verifiedQuote=null,env={},customer=null,offlineMode=null}={}){
 if(replayOnly && (preview || fail || !payment || !customer)){
     throw Error("Invalid replay-only request");
 }
 const mode=resolvePaymentMode(env);

 if(mode==="LIVE" && (!liveRuntimeOrSimulation(env,offlineMode===OFFLINE_RESERVATION) || !payment || !customer)){
     throw Error("LIVE hardened checkout disabled");
 }

 if(payment){
     await verifyPaymentDatabase(db,env);
 }

 if(typeof token!=='string'||token.length<32||token.length>256||!Number.isSafeInteger(now)||!r||typeof r!=='object')throw Error('session/request');
 const s=(sql,...args)=>stmt(db,sql,...args), digest=await hash(token);
 const identity=await s('SELECT owner,vip FROM local_sessions WHERE token_hash=? AND expires>?',digest,now).first();if(!identity)throw Error('session');
 if(Object.keys(r).some(k=>!['key','quote','lines','other','code','policy','acks','confirmed','address'].includes(k))||typeof r.address!=='string'||!r.address||r.address.length>300)throw Error('request fields');
 if(!Array.isArray(r.lines)||!r.lines.every(x=>Array.isArray(x)&&x.length===2&&x.every(Number.isSafeInteger)))throw Error('cart');
 parseStoredAddress(r.address);

 const customerRecord=customer===null
    ? null
    : validateCustomerDelivery(customer);

 if(customerRecord){
    if(!payment){
        throw Error("Customer payment reservation required");
    }

    verifyCustomerQuoteAddress(
        customerRecord,r.address
    );
 }
 const requestHash=await checkoutRequestHash(r,customerRecord,payment?digest:null);
 const replay=async()=>{

    const row=await s(
        `SELECT
            o.id,
            o.status,
            o.expires,
            c.request_hash,
            c.total_cents,
            p.status AS payment_status,
            p.livemode AS payment_livemode,
            p.expected_total_cents AS payment_total,
            p.idempotency_key AS payment_key,
            p.currency AS payment_currency,
            p.stripe_session_id AS replay_session_id,
            p.session_expires_at AS replay_session_expires,
            o.quote_id AS replay_quote_id
        FROM orders o
        JOIN local_checkout_receipts c
            ON c.order_id=o.id
        LEFT JOIN checkout_payments p
            ON p.order_id=o.id
        WHERE o.owner=? AND o.request_key=?`,
        identity.owner,
        r.key
    ).first();

    if(!row)return null;

    if(customerRecord && payment){
        const currentSession=await s(
            `SELECT owner,vip
             FROM local_sessions
             WHERE token_hash=? AND expires>?`,
            digest,
            Math.max(now,Math.floor(Date.now()/1000))
        ).first();

        if(
            !currentSession ||
            currentSession.owner!==identity.owner ||
            currentSession.vip!==identity.vip
        ){
            throw Error("Reservation session unavailable");
        }
    }

    if(
        row.request_hash!==requestHash ||
        row.status!=="HELD" ||
        !Number.isSafeInteger(row.total_cents) ||
        row.total_cents<0
    ){
        throw Error("replay conflict");
    }

    if(payment){

        if(
            row.payment_livemode!==
                expectedDatabaseLivemode(mode) ||
            row.payment_total!==row.total_cents ||
            (["CREATING","OPEN"].includes(row.payment_status) &&
                row.expires<=now) ||
            row.total_cents<=0 ||
            row.payment_key!=="checkout-"+row.id ||
            ![
                "CREATING",
                "OPEN",
                "PAID",
                "REVIEW_REQUIRED"
            ].includes(row.payment_status)
        ){
            throw Error("payment replay conflict");
        }

        if(customerRecord){

            if(
                row.replay_quote_id!==r.quote ||
                row.payment_currency!=="usd" ||
                row.expires<=now ||
                !["CREATING","OPEN"].includes(row.payment_status)
            ){
                throw Error("Customer payment replay conflict");
            }

            if(row.payment_status==="CREATING" &&
                (row.replay_session_id!==null ||
                 row.replay_session_expires!==null)
            ){
                throw Error("Invalid creating payment");
            }

            if(row.payment_status==="OPEN" &&
                (
                    typeof row.replay_session_id!=="string" ||
                    !validateStripeSessionId(row.replay_session_id,mode) ||
                    !Number.isSafeInteger(row.replay_session_expires) ||
                    row.replay_session_expires<=now ||
                    row.replay_session_expires>row.expires
                )
            ){
                throw Error("Invalid open payment");
            }

            const saved=await s(
                `SELECT *
                FROM local_order_customers
                WHERE order_id=?`,
                row.id
            ).first();

            if(
                !saved ||
                saved.customer_name!==customerRecord.name ||
                saved.customer_email!==customerRecord.email ||
                saved.customer_phone!==customerRecord.phone ||
                saved.delivery_address!==
                    customerRecord.canonical_address ||
                saved.delivery_instructions!==
                    customerRecord.delivery_instructions ||
                saved.delivery_arrangement!==
                    customerRecord.delivery_arrangement
            ){
                throw Error("customer replay conflict");
            }
        }

    }else if(
        row.expires<=now ||
        row.payment_status!=null
    ){
        throw Error("replay conflict");
    }

    return {
        id:row.id,
        total_cents:row.total_cents,
        payment_enabled:false,
        ...(payment?{
            payment_status:row.payment_status
        }:{})
    };
 };
 if(!preview){const old=await replay();if(old)return old;}
 if(replayOnly)throw Error("Reservation replay unavailable");
 const context=await s('SELECT c.*,q.delivery FROM local_quote_context c JOIN shipping_quotes q ON q.id=c.quote_id WHERE c.quote_id=? AND q.owner=? AND c.address=? AND q.expires>?',r.quote,identity.owner,r.address,now).first();if(!context||!(context.delivery==='USPS'?['GROUND_ADVANTAGE','PRIORITY'].includes(context.service):context.service==='DIRECT'))throw Error('quote context');
 Object.assign(context,{token:digest,requestHash});
 try{const id=await checkout(db,identity,r,version,now,offer,{preview,fail,context,payment,verifiedQuote,env,customer,offlineMode});if(preview)return id;return await replay();}catch(e){if(!preview&&!fail){const old=await replay();if(old)return old;}throw e;}
}
// Explicit development-only entry point; HTTP handlers keep using hardened().
export function createOfflineReservationEngine(){
 return (db,token,r,version,now,offer,options={})=>
    hardened(db,token,r,version,now,offer,{...options,offlineMode:OFFLINE_RESERVATION});
}
export async function sessionHash(token){return hash(token);}
export async function maintenance(db,now){if(!Number.isSafeInteger(now))throw Error('clock');await sweep(db,now);const s=(sql,...args)=>stmt(db,sql,...args);await db.batch([s('DELETE FROM checkout_security_metadata WHERE collected_at<=? AND order_id IN (SELECT order_id FROM policy_acceptances WHERE legal_hold=0)',now-90*86400),s("DELETE FROM policy_acceptances WHERE legal_hold=0 AND completed_at IS NULL AND accepted_at<=? AND order_id IN (SELECT id FROM orders WHERE status IN ('EXPIRED','RELEASED'))",now-30*86400),s("DELETE FROM policy_acceptances WHERE legal_hold=0 AND completed_at IS NOT NULL AND datetime(completed_at,'unixepoch','+7 years')<=datetime(?,'unixepoch')",now),s('DELETE FROM local_sessions WHERE expires<=?',now)]);}

