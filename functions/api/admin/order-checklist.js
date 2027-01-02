// ORDER-HOVER-01D offline candidate: STATUS-controlled checks cannot be manually edited.
// PHOTO-11B: authenticated internal fulfillment checklist only.
// Never changes order status, stock, reservations, payment, VIP or delivery settings.
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fail=(message,status=400)=>json({status:'error',message},status);
async function authorized(request,env){
  const secret=env.CHAYNOVA_ADMIN_SECRET,header=request.headers.get('Authorization')||'';
  if(typeof secret!=='string'||secret.length<32||!header.startsWith('Bearer '))return false;
  const enc=new TextEncoder(),digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)));
  const a=await digest(secret),b=await digest(header.slice(7));let diff=0;
  for(let i=0;i<a.length;i++)diff|=a[i]^b[i];return diff===0;
}
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id);
const validVariant=v=>Number.isSafeInteger(v)&&v>0;
const manualAllowed=(status,check)=>status==='PENDING'||(status==='PROCESSING'&&check!=='PICKED');
const itemChecks=new Set(['PICKED','INSPECTED']),orderChecks=new Set(['PACKED','LABEL_VERIFIED']);
async function boundedJSON(request){
  if(Number(request.headers.get('Content-Length'))>4096||!request.body)return null;
  const reader=request.body.getReader(),chunks=[];let bytes=0;
  for(;;){const {value,done}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>4096){await reader.cancel();return null;}chunks.push(value);}
  try{const j=JSON.parse(await new Blob(chunks).text());return j&&typeof j==='object'&&!Array.isArray(j)?j:null;}catch{return null;}
}
async function completed(db,id){
  return db.prepare('SELECT f.order_id,f.status,c.subtotal_cents,c.shipping_cents,c.tax_cents,c.total_cents FROM order_fulfillment f JOIN completed_orders c ON c.order_id=f.order_id WHERE f.order_id=?').bind(id).first();
}
async function getChecks(db,id){
  const result=await db.batch([
    db.prepare('SELECT variant_id,check_type,checked,completed_at,updated_at FROM chaynova_order_item_checks WHERE order_id=? ORDER BY variant_id,check_type').bind(id),
    db.prepare('SELECT check_type,checked,completed_at,updated_at FROM chaynova_order_checks WHERE order_id=? ORDER BY check_type').bind(id)
  ]);
  if(result.some(r=>r.success!==true||!Array.isArray(r.results)))throw Error('Checklist read failed');
  return {item_checks:result[0].results,order_checks:result[1].results};
}
export async function onRequest({request,env}){
  try{
    if(!await authorized(request,env))return fail('Unauthorized access.',401);
    const db=env.CHAYNOVA_DB;if(!db)return fail('Database unavailable.',503);
    const url=new URL(request.url),origin=request.headers.get('Origin');
    if(origin&&origin!==url.origin)return fail('Invalid request origin.',403);
    if(!['GET','POST'].includes(request.method))return fail('Method not allowed.',405);
    const tables=await db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('chaynova_order_item_checks','chaynova_order_checks')").first();
    if(Number(tables?.n)!==2)return fail('Checklist schema not installed.',503);
    if(request.method==='GET'){
      const id=url.searchParams.get('order_id');if(!validId(id))return fail('Invalid order ID.');
      const order=await completed(db,id);
      if(order)return json({status:'success',completed:true,order_id:id,order_status:order.status,totals:{subtotal_cents:order.subtotal_cents,shipping_cents:order.shipping_cents,tax_cents:order.tax_cents,total_cents:order.total_cents},...await getChecks(db,id)});
      // Reserved checkout rows are not completed orders; display only a
      // read-only reservation snapshot, never enable fulfillment checkboxes.
      const held=await db.prepare("SELECT id,status,expires FROM orders WHERE id=? AND status='HELD' AND EXISTS(SELECT 1 FROM inventory_reservations r WHERE r.order_id=orders.id)").bind(id).first();
      if(!held)return fail('Completed or held order not found.',404);
      const result=await db.prepare(`SELECT i.variant_id,i.quantity,i.unit_cents,v.sku,v.color,v.size,p.name,p.model_number
        FROM order_items i JOIN product_variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id
        WHERE i.order_id=? ORDER BY i.variant_id`).bind(id).all();
      if(result.success!==true||!Array.isArray(result.results))throw Error('Reservation read failed');
      return json({status:'success',completed:false,order_id:id,order_status:held.status,expires:held.expires,items:result.results,item_checks:[],order_checks:[]});
    }
    if((request.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase()!=='application/json')return fail('Unsupported content type.',415);
    const body=await boundedJSON(request);if(!body)return fail('Invalid request body.');
    const {order_id:id,variant_id:variant,check_type:check,checked}=body;
    if(!validId(id)||typeof checked!=='boolean'||!(itemChecks.has(check)||orderChecks.has(check)))return fail('Invalid checklist request.');
    const item=itemChecks.has(check);
    if(item?!validVariant(variant):variant!==undefined&&variant!==null)return fail('Invalid checklist item.');
    const order=await completed(db,id);if(!order)return fail('Fulfillment checks require a completed order.',409);
    if(!manualAllowed(order.status,check))return fail('This checklist item is controlled by the current order status.',409);
    if(item&&!await db.prepare('SELECT variant_id FROM order_items WHERE order_id=? AND variant_id=?').bind(id,variant).first())return fail('Item does not belong to this order.',404);
    const now=Math.floor(Date.now()/1000),value=checked?1:0,at=checked?now:null;
    const stmt=item?db.prepare(`INSERT INTO chaynova_order_item_checks(order_id,variant_id,check_type,checked,completed_at,updated_at)
      SELECT i.order_id,i.variant_id,?,?,?,? FROM order_items i JOIN order_fulfillment f ON f.order_id=i.order_id JOIN completed_orders c ON c.order_id=i.order_id
      WHERE i.order_id=? AND i.variant_id=? AND (f.status='PENDING' OR (f.status='PROCESSING' AND ?<>'PICKED'))
      ON CONFLICT(order_id,variant_id,check_type) DO UPDATE SET checked=excluded.checked,completed_at=excluded.completed_at,updated_at=MAX(updated_at,excluded.updated_at)
      WHERE checked<>excluded.checked`).bind(check,value,at,now,id,variant,check)
      :db.prepare(`INSERT INTO chaynova_order_checks(order_id,check_type,checked,completed_at,updated_at)
      SELECT f.order_id,?,?,?,? FROM order_fulfillment f JOIN completed_orders c ON c.order_id=f.order_id WHERE f.order_id=? AND f.status IN ('PENDING','PROCESSING')
      ON CONFLICT(order_id,check_type) DO UPDATE SET checked=excluded.checked,completed_at=excluded.completed_at,updated_at=MAX(updated_at,excluded.updated_at)
      WHERE checked<>excluded.checked`).bind(check,value,at,now,id);
    const result=await stmt.run();if(result.success!==true)throw Error('Checklist write failed');
    const latest=await completed(db,id);if(!latest||!manualAllowed(latest.status,check))return fail('Order status changed. Refresh before retrying.',409);
    const state=await getChecks(db,id),row=(item?state.item_checks:state.order_checks).find(r=>r.check_type===check&&(!item||r.variant_id===variant));
    if(!row||row.checked!==value)return fail('Checklist changed concurrently. Refresh before retrying.',409);
    return json({status:'success',completed:true,order_id:id,order_status:latest.status,...state});
  }catch(e){console.error('Order checklist request failed');return fail('Order checklist unavailable. Refresh before retrying.',503);}
}
