// Offline candidate: narrow abandoned TRAVEL checkout override. No capture,
// refund, payment-intent cancellation, code edits or stock changes.
import {stripeRequest} from './stripe-api.mjs';
import {resolvePaymentMode, expectedDatabaseLivemode, validateStripeSessionId, validateStripeKey} from './payment-mode.mjs';
import {paymentRuntimeAllowed} from './payment-runtime.mjs';
import {verifyPaymentDatabase} from './payment-database-mode.mjs';
import {snapshotHash} from './combined-quote-store.mjs';
import {authorizeTravelCheckout} from './travel-checkout-access.mjs';
import {publicCheckoutState} from './public-checkout-state.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HEX=/^[a-f0-9]{64}$/;
const check=(ok)=>{if(!ok)throw Error('VIP override protected; review required');};
const clock=()=>Math.floor(Date.now()/1000);
const statement=(db,sql,...args)=>db.prepare(sql).bind(...args);
const rows=async s=>{const r=await s.all();check(r?.success===true&&Array.isArray(r.results));return r.results;};
const wrote=r=>r?.success===true&&r.meta?.changes===1;
const base=`
 SELECT o.id AS order_id,o.request_key,o.owner,o.status AS order_status,o.expires AS order_expires,
 p.status AS payment_status,p.livemode,p.stripe_session_id,p.stripe_payment_intent_id,p.paid_total_cents,
 p.currency,p.expected_total_cents,p.session_expires_at,p.updated_at AS payment_updated_at,p.idempotency_key,
 d.id AS code_id,d.code,d.customer_id,d.discount_percent,v.full_name,v.phone,
 q.snapshot_json,q.snapshot_hash,r.request_hash,c.delivery_address,a.discount_bp,
 (SELECT count(*) FROM discount_reservations z WHERE z.code_id=d.id) AS code_holds,
 EXISTS(SELECT 1 FROM completed_orders z WHERE z.order_id=o.id) AS completed,
 (SELECT count(*) FROM local_package_reservations z WHERE z.order_id=o.id) AS package_count,
 (SELECT json_group_array(json_array(variant_id,quantity)) FROM
   (SELECT variant_id,quantity FROM inventory_reservations WHERE order_id=o.id ORDER BY variant_id)) AS inventory_json,
 (SELECT json_group_array(json_array(variant_id,quantity)) FROM
   (SELECT variant_id,quantity FROM order_items WHERE order_id=o.id ORDER BY variant_id)) AS items_json,
 json_array(o.id,o.request_key,o.owner,o.fingerprint,o.quote_id,o.expires,p.updated_at,
 p.stripe_session_id,p.expected_total_cents,p.session_expires_at,q.snapshot_hash,q.snapshot_json,r.request_hash,
 d.id,d.code,d.customer_id,d.discount_percent,d.starts_at,d.expires_at,v.full_name,v.phone,c.delivery_address,
 a.discount_bp,a.policy_id,
 (SELECT json_group_array(json_array(variant_id,quantity)) FROM
   (SELECT variant_id,quantity FROM inventory_reservations WHERE order_id=o.id ORDER BY variant_id)),
 (SELECT json_group_array(json_array(variant_id,quantity)) FROM
   (SELECT variant_id,quantity FROM order_items WHERE order_id=o.id ORDER BY variant_id))) AS pin
 FROM orders o JOIN checkout_payments p ON p.order_id=o.id
 JOIN discount_reservations dr ON dr.order_id=o.id
 JOIN discount_codes d ON d.id=dr.code_id JOIN vip_customers v ON v.id=d.customer_id
 JOIN local_quote_snapshots q ON q.quote_id=o.quote_id
 JOIN local_checkout_receipts r ON r.order_id=o.id
 JOIN local_order_customers c ON c.order_id=o.id
 JOIN policy_acceptances a ON a.order_id=o.id
 WHERE o.id=? AND p.livemode=? AND o.status='HELD' AND p.status='OPEN'
 AND p.currency='usd' AND p.paid_total_cents IS NULL AND p.stripe_payment_intent_id IS NULL
 AND p.session_expires_at=o.expires AND o.expires>? AND p.idempotency_key='checkout-'||o.id
 AND p.expected_total_cents=r.total_cents AND q.total_cents=r.total_cents AND o.shipping=0
 AND q.code_id=d.id AND q.discount_type='TRAVEL' AND q.discount_bp=a.discount_bp
 AND d.type='TRAVEL' AND d.delivery_method='CHAYNOVA' AND d.free_shipping=1
 AND d.active=1 AND v.active=1 AND d.max_uses=1 AND d.used_count=0
 AND datetime(d.starts_at)<=datetime(?,'unixepoch') AND datetime(d.expires_at)>datetime(?,'unixepoch')
 AND d.discount_percent=a.discount_bp/100.0 AND a.discount_type='TRAVEL'
 AND a.owner=o.owner AND a.fingerprint=o.fingerprint AND a.legal_hold=0 AND a.completed_at IS NULL
 AND a.age=1 AND a.terms=1 AND a.privacy=1 AND a.final=1
 AND NOT EXISTS(SELECT 1 FROM completed_orders z WHERE z.order_id=o.id)
 AND NOT EXISTS(SELECT 1 FROM orders z WHERE z.request_key=o.request_key AND z.id<>o.id)
 AND (SELECT count(*) FROM discount_reservations z WHERE z.code_id=d.id)=1
 AND EXISTS(SELECT 1 FROM inventory_reservations z WHERE z.order_id=o.id)
 AND NOT EXISTS(SELECT 1 FROM local_package_reservations z WHERE z.order_id=o.id)
 AND NOT EXISTS(SELECT 1 FROM inventory_reservations z LEFT JOIN product_variants pv ON pv.id=z.variant_id
  WHERE z.order_id=o.id AND (pv.id IS NULL OR pv.reserved_quantity<z.quantity))
 AND EXISTS(SELECT 1 FROM payment_environment WHERE id=1 AND mode=?)`;
const baseArgs=(id,mode,now)=>[id,expectedDatabaseLivemode(mode),now,now,now,mode];
async function candidate(db,mode,id,now){
 const found=await rows(statement(db,base,...baseArgs(id,mode,now)));check(found.length===1);
 const r=found[0];
 check(UUID.test(r.order_id)&&UUID.test(r.request_key)&&validateStripeSessionId(r.stripe_session_id,mode)&&
  HEX.test(r.snapshot_hash)&&HEX.test(r.request_hash)&&typeof r.snapshot_json==='string'&&r.snapshot_json.length<=32768&&
  await snapshotHash(r.snapshot_json)===r.snapshot_hash&&r.code_holds===1&&r.completed===0&&r.package_count===0&&
  r.inventory_json===r.items_json&&Number.isSafeInteger(r.expected_total_cents)&&r.expected_total_cents>0);
 const q=JSON.parse(r.snapshot_json);
 check(q.mode===mode&&q.owner===r.owner&&q.code_id===r.code_id&&q.discount_type==='TRAVEL'&&
  q.discount_bp===r.discount_bp&&q.delivery==='CHAYNOVA'&&q.service==='DIRECT'&&q.package_id===null&&
  q.final_sale_required===true&&q.address===r.delivery_address&&q.total_cents===r.expected_total_cents&&
  q.shipping_cents===0&&q.cart===r.items_json);
 return r;
}
export function matchesStripe(s,r,mode,status){
 return !!s&&s.object==='checkout.session'&&s.mode==='payment'&&s.currency==='usd'&&
  s.id===r.stripe_session_id&&validateStripeSessionId(s.id,mode)&&s.livemode===(mode==='LIVE')&&
  s.client_reference_id===r.order_id&&s.metadata?.order_id===r.order_id&&
  s.expires_at===(r.session_expires_at??r.scheduled_expires_at)&&s.amount_total===r.expected_total_cents&&
  s.status===status&&s.payment_status==='unpaid'&&s.payment_intent===null;
}
async function mac(secret,value){
 const enc=new TextEncoder(),key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
}
function equal(a,b){if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
const reviewProof=(env,r,t)=>mac(env.CHAYNOVA_ADMIN_SECRET,'VIP-UNLOCK-v1\n'+t+'\n'+r.pin);
const operation=(db,id)=>statement(db,'SELECT * FROM chaynova_vip_unlock_operations WHERE order_id=?',id).first();
const finalGuard=`
 EXISTS(SELECT 1 FROM chaynova_vip_unlock_operations u
 JOIN checkout_payments p ON p.order_id=u.order_id JOIN orders o ON o.id=u.order_id
 JOIN local_quote_snapshots q ON q.quote_id=o.quote_id JOIN local_checkout_receipts r ON r.order_id=o.id
 WHERE u.order_id=? AND u.operation_id=? AND u.state='CLAIMED'
 AND p.livemode=u.livemode AND p.stripe_session_id=u.stripe_session_id
 AND p.session_expires_at=u.scheduled_expires_at AND p.expected_total_cents=u.expected_total_cents
 AND p.stripe_payment_intent_id IS NULL AND p.paid_total_cents IS NULL
 AND p.status='EXPIRED' AND o.status='EXPIRED' AND o.request_key=u.request_key AND o.expires=u.scheduled_expires_at AND p.currency='usd'
 AND q.snapshot_hash=u.quote_hash AND r.request_hash=u.request_hash
 AND EXISTS(SELECT 1 FROM payment_environment WHERE id=1 AND mode=CASE u.livemode WHEN 1 THEN 'LIVE' ELSE 'TEST' END)
 AND NOT EXISTS(SELECT 1 FROM completed_orders z WHERE z.order_id=u.order_id)
 AND NOT EXISTS(SELECT 1 FROM inventory_reservations z WHERE z.order_id=u.order_id)
 AND NOT EXISTS(SELECT 1 FROM local_package_reservations z WHERE z.order_id=u.order_id)
 AND NOT EXISTS(SELECT 1 FROM discount_reservations z WHERE z.order_id=u.order_id))`;
export function createVipLockOverride({request=stripeRequest,now=clock,verifyDB=verifyPaymentDatabase}={}){
 async function modeFor(db,env){
  const mode=resolvePaymentMode(env);check(paymentRuntimeAllowed(env,mode,{allowLiveSimulation:request!==stripeRequest})&&validateStripeKey(env.STRIPE_SECRET_KEY,mode));
  await verifyDB(db,env);return mode;
 }
 async function list(db,env){
  const mode=await modeFor(db,env);
  const locks=await rows(statement(db,`SELECT d.code,d.type,v.full_name,o.id AS order_id,o.status AS order_status,p.status AS payment_status,
  p.livemode,CASE WHEN p.paid_total_cents IS NULL THEN 0 ELSE 1 END AS paid_recorded,
  p.session_expires_at,CASE WHEN p.stripe_payment_intent_id IS NULL THEN 0 ELSE 1 END AS intent_recorded,
  u.state AS operation_state FROM discount_reservations dr JOIN discount_codes d ON d.id=dr.code_id
  LEFT JOIN vip_customers v ON v.id=d.customer_id LEFT JOIN orders o ON o.id=dr.order_id
  LEFT JOIN checkout_payments p ON p.order_id=o.id LEFT JOIN chaynova_vip_unlock_operations u ON u.order_id=o.id
  ORDER BY o.expires DESC LIMIT 100`));
  const history=await rows(statement(db,`SELECT u.order_id,d.code,u.state,u.claimed_at,u.verified_at,u.actor
   FROM chaynova_vip_unlock_operations u JOIN discount_codes d ON d.id=u.code_id
   WHERE u.livemode=? ORDER BY u.claimed_at DESC LIMIT 100`,expectedDatabaseLivemode(mode)));
  return {locks:locks.map(r=>({...r,review_available:r.type==='TRAVEL'&&r.livemode===expectedDatabaseLivemode(mode)&&r.paid_recorded===0&&r.order_status==='HELD'&&r.payment_status==='OPEN'&&r.intent_recorded===0&&Number.isSafeInteger(r.session_expires_at)&&r.session_expires_at>now()&&!r.operation_state})),history};
 }
 async function review(db,env,id){
  const mode=await modeFor(db,env);check(UUID.test(id)&&!await operation(db,id));
  const t=now(),r=await candidate(db,mode,id,t);
  const stripe=await request(env,'checkout/sessions/'+r.stripe_session_id);
  check(matchesStripe(stripe,r,mode,'open')&&now()-t<=120);
  return {order_id:id,code:r.code,customer:r.full_name,phone:r.phone,total_cents:r.expected_total_cents,
   expires_at:r.session_expires_at,reviewed_at:t,review_proof:await reviewProof(env,r,t)};
 }
 async function settle(db,env,u,mode){
  // Reconciliation NEVER repeats the POST. Only a verified expired session is eligible.
  const s=await request(env,'checkout/sessions/'+u.stripe_session_id);
  check(matchesStripe(s,u,mode,'expired'));
  // If normal Stripe webhook already released the order, record only the terminal audit.
  // Otherwise atomically release the exact pinned order and audit the operation.
  const t=now();
  const p=await statement(db,'SELECT status FROM checkout_payments WHERE order_id=?',u.order_id).first();
  const guard=(sql,...args)=>statement(db,'INSERT INTO checkout_local_guard(ok) SELECT CASE WHEN '+sql+' THEN 1 ELSE 0 END',...args);
  const id=u.order_id;
  if(p?.status==='OPEN'){
   const sqlGuard=`EXISTS(SELECT 1 FROM chaynova_vip_unlock_operations u JOIN checkout_payments p ON p.order_id=u.order_id
    JOIN orders o ON o.id=u.order_id JOIN local_quote_snapshots q ON q.quote_id=o.quote_id
    JOIN local_checkout_receipts r ON r.order_id=o.id JOIN discount_reservations d ON d.order_id=o.id
    WHERE u.order_id=? AND u.operation_id=? AND u.state='CLAIMED' AND p.status='OPEN' AND o.status='HELD'
    AND p.livemode=u.livemode AND p.stripe_session_id=u.stripe_session_id AND p.session_expires_at=u.scheduled_expires_at
    AND p.expected_total_cents=u.expected_total_cents AND p.stripe_payment_intent_id IS NULL AND p.paid_total_cents IS NULL
    AND o.request_key=u.request_key AND o.expires=u.scheduled_expires_at AND p.currency='usd' AND q.snapshot_hash=u.quote_hash AND r.request_hash=u.request_hash AND d.code_id=u.code_id
    AND EXISTS(SELECT 1 FROM payment_environment WHERE id=1 AND mode=CASE u.livemode WHEN 1 THEN 'LIVE' ELSE 'TEST' END)
    AND NOT EXISTS(SELECT 1 FROM completed_orders z WHERE z.order_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM local_package_reservations z WHERE z.order_id=o.id)
    AND EXISTS(SELECT 1 FROM inventory_reservations z WHERE z.order_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM inventory_reservations z LEFT JOIN product_variants v ON v.id=z.variant_id
     WHERE z.order_id=o.id AND (v.id IS NULL OR v.reserved_quantity<z.quantity))
    AND NOT EXISTS(SELECT variant_id,quantity FROM inventory_reservations WHERE order_id=o.id
       EXCEPT SELECT variant_id,quantity FROM order_items WHERE order_id=o.id)
    AND NOT EXISTS(SELECT variant_id,quantity FROM order_items WHERE order_id=o.id
       EXCEPT SELECT variant_id,quantity FROM inventory_reservations WHERE order_id=o.id))`;
   const batch=[
    guard(sqlGuard,id,u.operation_id),
    statement(db,"UPDATE checkout_payments SET status='EXPIRED',updated_at=max(updated_at,?) WHERE order_id=? AND status='OPEN'",t,id),
    guard('changes()=1'),
    statement(db,`UPDATE product_variants SET reserved_quantity=reserved_quantity-(SELECT quantity FROM inventory_reservations r WHERE r.order_id=? AND r.variant_id=product_variants.id)
      WHERE id IN (SELECT variant_id FROM inventory_reservations WHERE order_id=?)`,id,id),
    statement(db,'DELETE FROM inventory_reservations WHERE order_id=?',id),
    statement(db,'DELETE FROM discount_reservations WHERE order_id=?',id),
    statement(db,"UPDATE orders SET status='EXPIRED' WHERE id=? AND status='HELD'",id),
    guard('changes()=1'),guard(finalGuard,id,u.operation_id),
    statement(db,"UPDATE chaynova_vip_unlock_operations SET state='RELEASED',verified_at=? WHERE order_id=? AND operation_id=? AND state='CLAIMED'",t,id,u.operation_id),
    guard('changes()=1'),statement(db,'DELETE FROM checkout_local_guard')];
   const result=await db.batch(batch);check(result?.length===batch.length&&result.every(x=>x.success===true));
  }else{
   // Existing expiration webhook can win a race; never subtract inventory twice.
   check(p?.status==='EXPIRED');
   check(wrote(await statement(db,`UPDATE chaynova_vip_unlock_operations SET state='RELEASED',verified_at=?
    WHERE order_id=? AND operation_id=? AND state='CLAIMED' AND ${finalGuard}`,t,id,u.operation_id,id,u.operation_id).run()));
  }
  check((await operation(db,id))?.state==='RELEASED');
  return {outcome:'RELEASED',order_id:id};
 }
 async function confirm(db,env,b){
  const mode=await modeFor(db,env),id=b.order_id,t=now();
  check(UUID.test(id)&&b.phrase==='Alex2010'&&b.identity_verified===true&&b.abandonment_confirmed===true&&
   Number.isSafeInteger(b.reviewed_at)&&t>=b.reviewed_at&&t-b.reviewed_at<=120&&!await operation(db,id));
  const r=await candidate(db,mode,id,t);
  check(equal(b.review_proof,await reviewProof(env,r,b.reviewed_at)));
  const s=await request(env,'checkout/sessions/'+r.stripe_session_id);
  check(matchesStripe(s,r,mode,'open')&&now()-b.reviewed_at<=120);
  const op=crypto.randomUUID(),at=now();
  // Exact current candidate and review pin in the atomic insert. One claim can win.
  const claim=await statement(db,`INSERT INTO chaynova_vip_unlock_operations
   (order_id,operation_id,request_key,code_id,customer_id,stripe_session_id,livemode,expected_total_cents,
    scheduled_expires_at,quote_hash,request_hash,review_hash,actor,claimed_at,state)
   SELECT order_id,?,request_key,code_id,customer_id,stripe_session_id,livemode,expected_total_cents,
     session_expires_at,snapshot_hash,request_hash,?,'SHARED_ADMIN',?,'CLAIMED'
   FROM (${base}) WHERE pin=? ON CONFLICT(order_id) DO NOTHING`,op,b.review_proof,at,...baseArgs(id,mode,at),r.pin).run();
  check(wrote(claim));
  const u=await operation(db,id);check(u?.operation_id===op&&u.state==='CLAIMED');
  // A timeout/ambiguous response is deliberately left CLAIMED; no automatic retry.
  try{
   const current=await candidate(db,mode,id,now());check(current.pin===r.pin);
   const fresh=await request(env,'checkout/sessions/'+u.stripe_session_id);
   check(matchesStripe(fresh,u,mode,'open'));
   await request(env,'checkout/sessions/'+u.stripe_session_id+'/expire',{method:'POST',idempotencyKey:'vip-unlock-'+op});
   return await settle(db,env,u,mode);
  }catch{return {outcome:'RECONCILIATION_REQUIRED',order_id:id};}
 }
 async function reconcile(db,env,id){
  const mode=await modeFor(db,env);check(UUID.test(id));
  const u=await operation(db,id);check(u&&u.livemode===expectedDatabaseLivemode(mode));
  if(u.state==='RELEASED')return {outcome:'ALREADY_RELEASED',order_id:id};
  try{return await settle(db,env,u,mode);}catch{return {outcome:'RECONCILIATION_REQUIRED',order_id:id};}
 }
 return {list,review,confirm,reconcile};
}
export const vipLockOverride=createVipLockOverride();

// Read-only restart authorization: cannot authorize payment or alter a code.
// Unlike legacy recovery this is allowed only for the exact audited operation,
// with the fresh original VIP authorization and original browser request marker.
// Token rotation on re-applying a code is expected; never use an old token as proof.
export function createAuditedVipRestart({request=stripeRequest,authorize=authorizeTravelCheckout,purchasing=publicCheckoutState,now=clock}={}){
 return async function restart(db,env,token,requestKey,session){
  try{
   const mode=resolvePaymentMode(env),t=now();
   if(!UUID.test(requestKey)||!session||!session.owner||!Number.isSafeInteger(session.vip)||session.vip<=0||session.expires<=t)return null;
   const read=()=>rows(statement(db,`SELECT u.*,c.delivery_address,q.snapshot_json,a.discount_bp
    FROM chaynova_vip_unlock_operations u JOIN orders o ON o.id=u.order_id
    JOIN checkout_payments p ON p.order_id=o.id JOIN local_quote_snapshots q ON q.quote_id=o.quote_id
    JOIN local_checkout_receipts r ON r.order_id=o.id JOIN local_order_customers c ON c.order_id=o.id
    JOIN policy_acceptances a ON a.order_id=o.id JOIN discount_codes d ON d.id=u.code_id
    WHERE u.request_key=? AND u.livemode=? AND u.customer_id=? AND u.state='RELEASED'
    AND u.verified_at<=? AND u.claimed_at<=u.verified_at
    AND o.request_key=u.request_key AND o.status='EXPIRED' AND p.status='EXPIRED'
    AND p.livemode=u.livemode AND p.stripe_session_id=u.stripe_session_id
    AND p.session_expires_at=u.scheduled_expires_at AND o.expires=u.scheduled_expires_at
    AND p.expected_total_cents=u.expected_total_cents AND p.stripe_payment_intent_id IS NULL AND p.paid_total_cents IS NULL
    AND q.snapshot_hash=u.quote_hash AND r.request_hash=u.request_hash AND q.code_id=u.code_id
    AND d.customer_id=u.customer_id AND a.legal_hold=0 AND a.completed_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM completed_orders z WHERE z.order_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM inventory_reservations z WHERE z.order_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM local_package_reservations z WHERE z.order_id=o.id)
    AND NOT EXISTS(SELECT 1 FROM discount_reservations z WHERE z.order_id=o.id OR z.code_id=u.code_id)
    LIMIT 2`,requestKey,expectedDatabaseLivemode(mode),session.vip,now()));
   const list=await read();if(list.length!==1)return null;const r=list[0];
   check(await snapshotHash(r.snapshot_json)===r.quote_hash);
   const q=JSON.parse(r.snapshot_json);
   check(q.code_id===r.code_id&&q.mode===mode&&q.discount_type==='TRAVEL'&&q.service==='DIRECT'&&
    q.address===r.delivery_address&&q.discount_bp===r.discount_bp&&q.total_cents===r.expected_total_cents);
   async function access(){
    const allowed=await purchasing(env);
    check(allowed.purchasing_enabled===true&&allowed.payment_mode===mode);
    const auth=await authorize(db,env,{token,address:r.delivery_address,now:now()});
    check(auth.owner===session.owner&&auth.code_id===r.code_id&&auth.discount_bp===r.discount_bp&&
     auth.discount_type==='TRAVEL'&&auth.free_shipping===true&&auth.delivery_method==='CHAYNOVA'&&
     auth.final_sale_required===true&&auth.session_expires===session.expires&&auth.session_expires>now());
   }
   await access();
   const s=await request(env,'checkout/sessions/'+r.stripe_session_id);
   check(matchesStripe(s,r,mode,'expired'));
   await access();
   const current=await read();check(current.length===1&&JSON.stringify(current[0])===JSON.stringify(r));
   return Object.freeze({status:'success',mode,state:'RESTART_AUTHORIZED',request_key:requestKey,checkout_locked:false,
    unlock_allowed:true,replacement_payment_allowed:false,capture_allowed:false,fulfillment_allowed:false});
  }catch{return null;}
 };
}
export const auditedVipRestart=createAuditedVipRestart();
