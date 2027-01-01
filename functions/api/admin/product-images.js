import {hasPhotoSlots,photoViews} from "../../lib/photo-slots.mjs";
const MAX = 5 * 1024 * 1024;
const json = (data, status = 200) => Response.json(data, {status, headers: {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fail = (message, status = 400) => json({status:'error',message},status);
async function authorized(request, env) {
  const secret = env.CHAYNOVA_ADMIN_SECRET;
  const header = request.headers.get('Authorization') || '';
  if (!secret || secret.length < 32 || !header.startsWith('Bearer ')) return false;
  const enc = new TextEncoder();
  const a = new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(secret)));
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(header.slice(7))));
  let diff = 0; for(let i=0;i<a.length;i++) diff |= a[i]^b[i];
  return diff === 0;
}
function positive(value) {
  if(typeof value !== 'number' && (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
const JSON_MAX = 16 * 1024;
function validKey(row) {
  return typeof row.object_key === 'string' && row.object_key.startsWith(`products/${row.product_id}/`) && row.object_key.length > `products/${row.product_id}/`.length;
}
async function boundedJSON(request) {
  if(Number(request.headers.get('Content-Length')) > JSON_MAX) return {error:413};
  const reader=request.body?.getReader();
  if(!reader) return {error:400};
  const chunks=[]; let total=0;
  while(true) {
    const {done,value}=await reader.read();
    if(done) break;
    total+=value.byteLength;
    if(total>JSON_MAX) { await reader.cancel(); return {error:413}; }
    chunks.push(value);
  }
  try {
    const body=JSON.parse(await new Blob(chunks).text());
    return body && typeof body==='object' && !Array.isArray(body) ? {body} : {error:400};
  } catch { return {error:400}; }
}
function format(bytes) {
  const s = (...v) => v.every((x,i)=>bytes[i]===x);
  if(s(255,216,255)) return ['image/jpeg','jpg'];
  if(s(137,80,78,71,13,10,26,10)) return ['image/png','png'];
  if(s(82,73,70,70) && bytes[8]===87 && bytes[9]===69 && bytes[10]===66 && bytes[11]===80) return ['image/webp','webp'];
  return null;
}
export async function onRequest(context) {
  const {request,env} = context;
  try {
    if(!await authorized(request,env)) return fail('Unauthorized access.',401);
    const db = env.CHAYNOVA_DB, bucket = env.PRODUCT_IMAGES;
    if(!db || !bucket) return fail('Photo service is not configured.',503);
    const url = new URL(request.url);
    if(request.method==='POST' && await db.prepare('SELECT product_id FROM chaynova_primary_guard LIMIT 1').first()) return fail('Primary guard integrity failure.',503);
    if(request.method==='GET') {
      const id = positive(url.searchParams.get('id'));
      if(id && url.searchParams.get('preview')==='1') {
        const row = await db.prepare('SELECT * FROM product_images WHERE id=?').bind(id).first();
        if(!row || row.deletion_pending) return fail('Photo not found.',404);
        if(!validKey(row)) return fail('Invalid photo storage key.',409);
        const obj = await bucket.get(row.object_key);
        if(!obj) return fail('Photo file not found.',404);
        if(!['image/jpeg','image/png','image/webp'].includes(row.content_type)) return fail('Unsupported image.',415);
        const latest = await db.prepare('SELECT id FROM product_images WHERE id=? AND object_key=? AND deletion_pending=0').bind(id,row.object_key).first();
        if(!latest) { await obj.body?.cancel(); return fail('Photo not found.',404); }
        return new Response(obj.body,{headers:{'Content-Type':row.content_type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
      }
      const product = positive(url.searchParams.get('product_id'));
      if(!product) return fail('Valid product_id required.');
      const result = await db.prepare('SELECT * FROM product_images WHERE product_id=? ORDER BY is_primary DESC, display_order, id').bind(product).all();
      const slotsReady=await hasPhotoSlots(db);
      const assignments=slotsReady?(await db.prepare('SELECT product_id,role,color_key,photo_id FROM chaynova_photo_slots WHERE product_id=?').bind(product).all()).results:[];
      const colors=(await db.prepare('SELECT DISTINCT color FROM product_variants WHERE product_id=? ORDER BY color').bind(product).all()).results.map(v=>v.color);
      const referenceColor=result.results.find(i=>i.is_primary===1&&i.active===1&&!i.deletion_pending)?.color||null;
      const view=(flag)=>photoViews({productId:product,colors,visibleImages:result.results.filter(i=>i[flag]===1),assignments,referenceColor});
      return json({status:'success',images:result.results,slots_ready:slotsReady,assignments,colors,reference_color:referenceColor,live_views:view('active'),preview_views:view('preview_enabled')});
    }
    if(request.method!=='POST') return Response.json({status:'error',message:'Method not allowed.'},{status:405,headers:{'Allow':'GET, POST','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    const type = request.headers.get('Content-Type') || '';
    const mediaType=type.split(';')[0].trim().toLowerCase();
    if(mediaType==='multipart/form-data') {
      const length = Number(request.headers.get('Content-Length'));
      if(length > MAX+65536) return fail('Upload too large.',413);
      // Bound the request even when Content-Length is absent.
      const reader = request.body?.getReader();
      if(!reader) return fail('Missing upload.');
      const chunks=[]; let total=0;
      while(true){const {done,value}=await reader.read(); if(done) break; total+=value.byteLength; if(total>MAX+65536){await reader.cancel();return fail('Upload too large.',413);} chunks.push(value);}
      let form;
      try { form = await new Response(new Blob(chunks),{headers:{'Content-Type':type}}).formData(); }
      catch { return fail('Malformed multipart upload.',400); }
      const product = positive(form.get('product_id'));
      const color = String(form.get('color')||'').trim() || null;
      const file = form.get('file');
      if(!product || !(file instanceof File) || !file.size || file.size>MAX) return fail('Product and image file up to 5 MB required.');
      if(!await db.prepare('SELECT id FROM products WHERE id=?').bind(product).first()) return fail('Product not found.',404);
      if(color && !await db.prepare('SELECT id FROM product_variants WHERE product_id=? AND color=? COLLATE NOCASE').bind(product,color).first()) return fail('Color does not belong to this product.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const detected = format(bytes);
      if(!detected || file.type!==detected[0]) return fail('Only JPEG, PNG and WebP images are accepted.',415);
      const key = `products/${product}/${crypto.randomUUID()}.${detected[1]}`;
      await bucket.put(key,bytes,{httpMetadata:{contentType:detected[0]}});
      let row;
      try {
        row = await db.prepare('INSERT INTO product_images (product_id,color,object_key,original_filename,content_type,file_size_bytes,alt_text,active,preview_enabled) VALUES (?,?,?,?,?,?,?,0,0) RETURNING *').bind(product,color,key,file.name.slice(0,255),detected[0],file.size,String(form.get('alt_text')||'').slice(0,500)).first();
      } catch(e) { try { await bucket.delete(key); } catch(cleanup) { console.error('Photo cleanup failed; orphan reconciliation required',{product_id:product,object_key:key}); } throw e; }
      return json({status:'success',image:row},201);
    }
    if(mediaType!=='application/json') return fail('Unsupported content type.',415);
    const parsed=await boundedJSON(request);
    if(parsed.error) return fail(parsed.error===413?'JSON request too large.':'Invalid JSON request.',parsed.error);
    const body=parsed.body;
    const id = positive(body?.id);
    if(!id) return fail('Valid photo id required.');
    const row = await db.prepare('SELECT * FROM product_images WHERE id=?').bind(id).first();
    if(!row) return fail('Photo not found.',404);
    if(body.action==='ASSIGN_ROLE'||body.action==='CLEAR_ROLE'){
      if(!await hasPhotoSlots(db)) return fail('Photo assignment schema is not installed.',503);
      if(body.action==='CLEAR_ROLE'){
        const cleared=await db.prepare('DELETE FROM chaynova_photo_slots WHERE photo_id=? AND product_id=?').bind(id,row.product_id).run();
        return json({status:'success',cleared:cleared.meta.changes});
      }
      if(row.deletion_pending) return fail('Photo deletion is pending.',409);
      const role=body.role;
      if(!['MAIN','FRONT','SIDE','REAR'].includes(role))return fail('Invalid photo role.');
      const color=String(row.color||'').trim().toLowerCase();
      if(role==='MAIN'&&!color)return fail('Choose a color-specific photograph.');
      if(color&&!await db.prepare('SELECT id FROM product_variants WHERE product_id=? AND lower(trim(color))=?').bind(row.product_id,color).first())return fail('Photo color does not belong to this model.');
      if(role!=='MAIN'&&row.is_primary)return fail('The protected default primary must remain Main.',409);
      if(role==='MAIN'&&!row.is_primary&&await db.prepare('SELECT id FROM product_images WHERE product_id=? AND is_primary=1 AND active=1 AND deletion_pending=0 AND lower(trim(color))=?').bind(row.product_id,color).first())return fail('The default primary already supplies this color. Use the existing primary command to change it.',409);
      const colorKey=role==='MAIN'?color:'';
      const previous=await db.prepare('SELECT role,color_key FROM chaynova_photo_slots WHERE photo_id=?').bind(id).first();
      if(previous&&(previous.role!==role||previous.color_key!==colorKey))return fail('Clear this photo’s existing assignment first.',409);
      if(role!=='MAIN'&&color){
        const images=(await db.prepare('SELECT * FROM product_images WHERE product_id=?').bind(row.product_id).all()).results;
        const slots=(await db.prepare('SELECT product_id,role,color_key,photo_id FROM chaynova_photo_slots WHERE product_id=?').bind(row.product_id).all()).results;
        const reference=images.find(i=>i.is_primary===1&&i.active===1&&!i.deletion_pending)?.color;
        const proposed=[...slots.filter(s=>!(s.role===role&&s.color_key===colorKey)),{product_id:row.product_id,role,color_key:colorKey,photo_id:id}];
        for(const flag of ['active','preview_enabled']){
          const args={productId:row.product_id,colors:[row.color],visibleImages:images.filter(i=>i[flag]===1),referenceColor:reference};
          const before=photoViews({...args,assignments:slots}).main[0]?.id;
          const after=photoViews({...args,assignments:proposed}).main[0]?.id;
          if(before!=null&&after==null)return fail('This angle assignment would remove the only main photograph in one catalog. Assign another main first.',409);
        }
      }
      await db.prepare('INSERT INTO chaynova_photo_slots(product_id,role,color_key,photo_id) VALUES (?,?,?,?) ON CONFLICT(product_id,role,color_key) DO UPDATE SET photo_id=excluded.photo_id').bind(row.product_id,role,colorKey,id).run();
      return json({status:'success',image:row});
    }
    if(row.deletion_pending && body.action !== 'DELETE') return json({status:'error',code:'PHOTO_DELETION_PENDING',message:'Photo deletion is pending.'},409);
    switch(body.action) {
      case 'ENABLE':
        if((await db.prepare('UPDATE product_images SET active=1, preview_enabled=1, updated_at=CURRENT_TIMESTAMP WHERE id=? AND deletion_pending=0').bind(id).run()).meta.changes!==1) return fail('Photo changed or no longer exists.',409); break;
      case 'DISABLE':
        if((await db.prepare('UPDATE product_images SET active=0,is_primary=0,preview_enabled=0,updated_at=CURRENT_TIMESTAMP WHERE id=? AND deletion_pending=0').bind(id).run()).meta.changes!==1) return fail('Photo changed or no longer exists.',409); break;
      case 'PRIMARY':
        if(!row.active) return fail('Enable the photo first.');
        if(await hasPhotoSlots(db)&&await db.prepare("SELECT role FROM chaynova_photo_slots WHERE photo_id=? AND role<>'MAIN'").bind(id).first())return fail('Clear the angle assignment before making this photo the default primary.',409);
        await db.prepare('INSERT INTO chaynova_primary_command(product_id,photo_id) VALUES (?,?)').bind(row.product_id,id).run();
        if(await db.prepare('SELECT product_id FROM chaynova_primary_guard LIMIT 1').first()) return fail('Primary guard integrity failure.',503); break;
      case 'PREVIEW_ENABLE':
        if((await db.prepare('UPDATE product_images SET preview_enabled=1, updated_at=CURRENT_TIMESTAMP WHERE id=? AND deletion_pending=0').bind(id).run()).meta.changes!==1) return fail('Photo changed or no longer exists.',409);
        break;
      case 'PREVIEW_DISABLE':
        if((await db.prepare('UPDATE product_images SET preview_enabled=0, updated_at=CURRENT_TIMESTAMP WHERE id=? AND deletion_pending=0').bind(id).run()).meta.changes!==1) return fail('Photo changed or no longer exists.',409);
        break;
      case 'REORDER': {
        const order=body.display_order;
        if(!Number.isSafeInteger(order)||order<0||order>10000) return fail('Invalid display order.');
        const assigned=await hasPhotoSlots(db)?await db.prepare('SELECT role FROM chaynova_photo_slots WHERE photo_id=?').bind(id).first():null;
        if(row.is_primary||assigned)return fail('Display order is automatic for Main and angle assignments.',409);
        if(order<1)return fail('Gallery display order starts at 1.',409);
        if((await db.prepare('UPDATE product_images SET display_order=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND deletion_pending=0').bind(order,id).run()).meta.changes!==1) return fail('Photo changed or no longer exists.',409); break;
      }
      case 'DELETE':
        if(!validKey(row)) return fail('Invalid photo storage key.',409);
        await db.prepare('UPDATE product_images SET active=0,is_primary=0,preview_enabled=0,deletion_pending=1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND object_key=?').bind(id,row.object_key).run();
        const pending = await db.prepare('SELECT object_key FROM product_images WHERE id=? AND deletion_pending=1 AND object_key=?').bind(id,row.object_key).first();
        if(!pending) return fail('Photo not found or already deleted.',404);
        if(!pending.object_key.startsWith(`products/${row.product_id}/`)) return fail('Invalid photo storage key.',409);
        try { await bucket.delete(pending.object_key); } catch { return json({status:'error',code:'PHOTO_DELETION_PENDING',message:'Storage deletion failed. Retry DELETE.'},503); }
        const removed=await db.prepare('DELETE FROM product_images WHERE id=? AND deletion_pending=1 AND object_key=?').bind(id,pending.object_key).run();
        if(removed.meta.changes!==1) return fail('Photo already removed or changed.',409);
        return json({status:'success',message:'Photo deleted.'});
      default: return fail('Unknown action.');
    }
    const latest=await db.prepare('SELECT * FROM product_images WHERE id=?').bind(id).first();
    if(!latest || latest.deletion_pending) return fail('Photo changed or no longer exists.',409);
    if((body.action==='PRIMARY' && (!latest.active || !latest.is_primary)) || (body.action==='ENABLE' && (!latest.active || !latest.preview_enabled)) || (body.action==='DISABLE' && (latest.active || latest.is_primary || latest.preview_enabled)) || (body.action==='PREVIEW_ENABLE' && !latest.preview_enabled) || (body.action==='PREVIEW_DISABLE' && latest.preview_enabled) || (body.action==='REORDER' && latest.display_order!==body.display_order)) return fail('Photo state changed concurrently.',409);
    return json({status:'success',image:latest});
  } catch(error) { if(/INVALID_PHOTO_SLOT|UNIQUE constraint failed: chaynova_photo_slots/.test(String(error.message)))return fail('Photo assignment is no longer valid or is already in use.',409); const conflict=String(error.message).match(/\b(PRODUCT_NOT_READY|VARIANT_NOT_READY|PHOTO_DELETION_PENDING|INVALID_PRIMARY_PHOTO|INVALID_DELETION_STATE)\b/); if(conflict) return json({status:'error',code:conflict[1],message:'Photo change blocked by database protection.'},409); console.error('Product photo API failed',error); return fail('Unable to process photo request.',500); }
}
