// ORDER-HOVER-01D offline candidate. Internal order status/history only.
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fail=(message,status=400)=>json({status:'error',message},status);
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id);
const states=new Set(['PENDING','PROCESSING','SHIPPED','DELIVERED']);
async function authorized(request,env){
 const secret=env.CHAYNOVA_ADMIN_SECRET,header=request.headers.get('Authorization')||'';
 if(typeof secret!=='string'||secret.length<32||!header.startsWith('Bearer '))return false;
 const enc=new TextEncoder(),digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)));
 const a=await digest(secret),b=await digest(header.slice(7));let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];return diff===0;
}
async function bodyJSON(request){
 if(Number(request.headers.get('Content-Length'))>4096||!request.body)return null;
 const r=request.body.getReader(),chunks=[];let n=0;
 for(;;){const {value,done}=await r.read();if(done)break;n+=value.byteLength;if(n>4096){await r.cancel();return null;}chunks.push(value)}
 try{const b=JSON.parse(await new Blob(chunks).text());return b&&typeof b==='object'&&!Array.isArray(b)?b:null}catch{return null}
}
const fields='event_id,kind,variant_id,check_type,old_value,new_value,completed_at,recorded_at,source,reason';
function stateStatements(db,id,before=0,only=false){
 return [
 db.prepare(`SELECT f.order_id,f.status AS order_status,
   COALESCE((SELECT MAX(event_id) FROM chaynova_order_audit_events WHERE order_id=f.order_id),0) AS latest_event_id,
   (SELECT recorded_at FROM chaynova_order_audit_events WHERE order_id=f.order_id AND kind='STATUS' AND new_value=f.status ORDER BY event_id DESC LIMIT 1) AS status_changed_at,
   (SELECT recorded_at FROM chaynova_order_audit_events WHERE order_id=f.order_id AND kind='STATUS' AND new_value IN ('PROCESSING','SHIPPED','DELIVERED') AND (old_value IS NULL OR old_value IN ('PENDING','REVIEW_REQUIRED')) ORDER BY event_id DESC LIMIT 1) AS picked_status_at,
   (SELECT recorded_at FROM chaynova_order_audit_events WHERE order_id=f.order_id AND kind='STATUS' AND new_value IN ('SHIPPED','DELIVERED') AND (old_value IS NULL OR old_value IN ('PENDING','PROCESSING','REVIEW_REQUIRED')) ORDER BY event_id DESC LIMIT 1) AS inspected_status_at,
   (SELECT recorded_at FROM chaynova_order_audit_events WHERE order_id=f.order_id AND kind='STATUS' AND new_value='DELIVERED' AND (old_value IS NULL OR old_value<>'DELIVERED') ORDER BY event_id DESC LIMIT 1) AS delivered_status_at
   FROM order_fulfillment f JOIN completed_orders c ON c.order_id=f.order_id WHERE f.order_id=?`).bind(id),
 db.prepare(`SELECT ${fields} FROM chaynova_order_audit_events WHERE order_id=? AND (?=0 OR event_id<?) AND (?=0 OR kind='STATUS') ORDER BY event_id DESC LIMIT 201`).bind(id,before,before,only?1:0),
 // Status-only history is required to derive the time of each current automatic completion.
 db.prepare(`SELECT event_id,old_value,new_value,recorded_at FROM chaynova_order_audit_events WHERE order_id=? AND kind='STATUS' ORDER BY event_id DESC LIMIT 6`).bind(id)
 ];
}
function resultState(results){
 if(results.some(r=>r.success!==true||!Array.isArray(r.results)))throw Error('History read failed');
 const row=results[0].results[0];if(!row)return null;const events=results[1].results;
 return {...row,events:events.slice(0,200),next_before_event_id:events.length>200?events[199].event_id:null,recent_status_events:results[2].results};
}
export async function onRequest({request,env}){
 try{
 if(!await authorized(request,env))return fail('Unauthorized access.',401);
 const db=env.CHAYNOVA_DB;if(!db)return fail('Database unavailable.',503);
 const url=new URL(request.url),origin=request.headers.get('Origin');if(origin&&origin!==url.origin)return fail('Invalid request origin.',403);
 if(!['GET','POST'].includes(request.method))return fail('Method not allowed.',405);
 const required=await db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name IN ('chaynova_order_audit_events','chaynova_order_status_context','chaynova_order_status_command','chaynova_order_status_command_apply','chaynova_order_audit_status_update','chaynova_order_audit_status_insert','chaynova_order_audit_item_insert','chaynova_order_audit_item_update','chaynova_order_audit_order_insert','chaynova_order_audit_order_update','chaynova_order_audit_immutable_update','chaynova_order_audit_immutable_delete')").first();
 if(Number(required?.n)!==12)return fail('Order history schema not installed.',503);
 if(request.method==='GET'){
  if(url.searchParams.get('list')==='1'){
   const q=url.searchParams.get('query')||'',filter=url.searchParams.get('status')||'',offset=Number(url.searchParams.get('offset')||0);
   if(q.length>128||!/^[-A-Za-z0-9_]*$/.test(q)||filter&&!states.has(filter)&&filter!=='REVIEW_REQUIRED'||!Number.isSafeInteger(offset)||offset<0||offset>1000000)return fail('Invalid order search.');
   const result=await db.prepare(`SELECT f.order_id,f.status,f.delivery_method,f.service,f.created_at AS created_at,
     CASE WHEN upper(f.tracking_number) LIKE 'UPS%' THEN 'UPS' WHEN upper(f.tracking_number) LIKE 'FEDEX%' THEN 'FedEx' ELSE NULL END AS carrier,
     (SELECT recorded_at FROM chaynova_order_audit_events WHERE order_id=f.order_id AND kind='STATUS' AND new_value=f.status ORDER BY event_id DESC LIMIT 1) AS status_changed_at
     FROM order_fulfillment f JOIN completed_orders c ON c.order_id=f.order_id
     WHERE instr(lower(f.order_id),lower(?))>0 AND (?='' OR f.status=?)
     ORDER BY f.created_at DESC,f.order_id DESC LIMIT 101 OFFSET ?`).bind(q,filter,filter,offset).all();
   if(result.success!==true||!Array.isArray(result.results))throw Error('Order search failed');
   return json({status:'success',orders:result.results.slice(0,100),next_offset:result.results.length>100?offset+100:null});
  }
  const id=url.searchParams.get('order_id'),raw=url.searchParams.get('before_event_id'),before=raw===null?0:Number(raw),kind=url.searchParams.get('kind');
  if(!validId(id)||!Number.isSafeInteger(before)||before<0||(raw!==null&&!/^\d+$/.test(raw))||(kind!==null&&kind!=='STATUS'))return fail('Invalid history request.');
  const state=resultState(await db.batch(stateStatements(db,id,before,kind==='STATUS')));
  return state?json({status:'success',...state}):fail('Completed order not found.',404);
 }
 if((request.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase()!=='application/json')return fail('Unsupported content type.',415);
 const b=await bodyJSON(request);if(!b)return fail('Invalid request body.');
 const {order_id:id,expected_status:from,target_status:to,expected_event_id:version,reason}=b;
 if(Object.keys(b).some(k=>!['order_id','expected_status','target_status','expected_event_id','reason'].includes(k))||!validId(id)||!states.has(from)||!states.has(to)||from===to||!Number.isSafeInteger(version)||version<0||typeof reason!=='string'||reason.length>500||!reason.trim()||reason.includes('\0'))return fail('Invalid status change request.');
 const results=await db.batch([db.prepare('INSERT INTO chaynova_order_status_command(order_id,expected_status,target_status,expected_event_id,reason) VALUES(?,?,?,?,?)').bind(id,from,to,version,reason.trim()),...stateStatements(db,id)]);
 if(results[0].success!==true)throw Error('Status command failed');
 const state=resultState(results.slice(1));
 if(!state||state.order_status!==to||state.events[0]?.kind!=='STATUS'||state.events[0]?.old_value!==from||state.events[0]?.new_value!==to||state.events[0]?.source!=='STATUS_COMMAND'||state.events[0]?.reason!==reason.trim()||state.latest_event_id<=version)return fail('Status change could not be confirmed. Refresh before retrying.',409);
 return json({status:'success',...state,payment_modified:false,tracking_modified:false,notifications_modified:false});
 }catch(e){
  const m=String(e?.message||'');
  if(m.includes('STALE_ORDER_STATUS'))return fail('Order changed. Refresh before retrying.',409);
  if(m.includes('INVALID_FULFILLMENT_TRANSITION'))return fail('Invalid fulfillment transition. Use the existing shipping workflow to record a required tracking number.',409);
  if(m.includes('INVALID_STATUS_CORRECTION'))return fail('Invalid status correction.',400);
  console.error('Order status/history request failed');return fail('Order status/history unavailable. Refresh before retrying.',503);
 }
}
