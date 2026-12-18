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
function positive(value) { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null; }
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
    if(request.method==='GET') {
      const id = positive(url.searchParams.get('id'));
      if(id && url.searchParams.get('preview')==='1') {
        const row = await db.prepare('SELECT * FROM product_images WHERE id=?').bind(id).first();
        if(!row) return fail('Photo not found.',404);
        const obj = await bucket.get(row.object_key);
        if(!obj) return fail('Photo file not found.',404);
        if(!['image/jpeg','image/png','image/webp'].includes(row.content_type)) return fail('Unsupported image.',415);
        return new Response(obj.body,{headers:{'Content-Type':row.content_type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
      }
      const product = positive(url.searchParams.get('product_id'));
      if(!product) return fail('Valid product_id required.');
      const result = await db.prepare('SELECT * FROM product_images WHERE product_id=? ORDER BY is_primary DESC, display_order, id').bind(product).all();
      return json({status:'success',images:result.results});
    }
    if(request.method!=='POST') return fail('Method not allowed.',405);
    const type = request.headers.get('Content-Type') || '';
    if(type.startsWith('multipart/form-data')) {
      const length = Number(request.headers.get('Content-Length'));
      if(length > MAX+65536) return fail('Upload too large.',413);
      // Bound the request even when Content-Length is absent.
      const reader = request.body?.getReader();
      if(!reader) return fail('Missing upload.');
      const chunks=[]; let total=0;
      while(true){const {done,value}=await reader.read(); if(done) break; total+=value.byteLength; if(total>MAX+65536){await reader.cancel();return fail('Upload too large.',413);} chunks.push(value);}
      const form = await new Response(new Blob(chunks),{headers:{'Content-Type':type}}).formData();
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
        row = await db.prepare('INSERT INTO product_images (product_id,color,object_key,original_filename,content_type,file_size_bytes,alt_text,active) VALUES (?,?,?,?,?,?,?,0) RETURNING *').bind(product,color,key,file.name.slice(0,255),detected[0],file.size,String(form.get('alt_text')||'').slice(0,500)).first();
      } catch(e) { try { await bucket.delete(key); } catch(cleanup) { console.error('Photo cleanup failed',key); } throw e; }
      return json({status:'success',image:row},201);
    }
    const body = await request.json().catch(()=>null);
    const id = positive(body?.id);
    if(!id) return fail('Valid photo id required.');
    const row = await db.prepare('SELECT * FROM product_images WHERE id=?').bind(id).first();
    if(!row) return fail('Photo not found.',404);
    switch(body.action) {
      case 'ENABLE':
        await db.prepare('UPDATE product_images SET active=1, updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(id).run(); break;
      case 'DISABLE':
        await db.prepare('UPDATE product_images SET active=0,is_primary=0,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(id).run(); break;
      case 'PRIMARY':
        if(!row.active) return fail('Enable the photo first.');
        await db.batch([
          db.prepare("UPDATE product_images SET is_primary=0,updated_at=CURRENT_TIMESTAMP WHERE product_id=? AND COALESCE(color,'')=COALESCE(?,'') COLLATE NOCASE").bind(row.product_id,row.color),
          db.prepare('UPDATE product_images SET is_primary=1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND active=1').bind(id)
        ]); break;
      case 'REORDER': {
        const order=body.display_order;
        if(!Number.isSafeInteger(order)||order<0) return fail('Invalid display order.');
        await db.prepare('UPDATE product_images SET display_order=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(order,id).run(); break;
      }
      case 'DELETE':
        // Hide first; retain the record if R2 deletion fails so it can be retried.
        await db.prepare('UPDATE product_images SET active=0,is_primary=0,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(id).run();
        await bucket.delete(row.object_key);
        await db.prepare('DELETE FROM product_images WHERE id=?').bind(id).run();
        return json({status:'success',message:'Photo deleted.'});
      default: return fail('Unknown action.');
    }
    return json({status:'success',image:await db.prepare('SELECT * FROM product_images WHERE id=?').bind(id).first()});
  } catch(error) { console.error('Product photo API failed',error); return fail('Unable to process photo request.',500); }
}
