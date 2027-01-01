// CHAYNOVA Product & Inventory API
// Step 12.11.10F.4 — Product and variant activation readiness
import { getProductReadiness, getVariantReadiness } from '../../lib/product-readiness.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}
});
const fail = (message, status=400) => { throw Object.assign(new Error(message), {status}); };
const str = (v, name, max=200) => {
  if(typeof v !== 'string' || !v.trim() || Array.from(v.trim()).length > max || v.includes("\0")) fail(`Invalid ${name}.`);
  return v.trim();
};
const optional = (v,name,max=200) => v == null || v === '' ? null : str(v,name,max);
const int = (v,name,min=0,max=100000000) => {
  if(!Number.isSafeInteger(v)||v<min||v>max) fail(`Invalid ${name}.`);
  return v;
};
const flag = v => int(v,'active',0,1);
async function authorized(request, env) {
  const secret=env.CHAYNOVA_ADMIN_SECRET;
  const header=request.headers.get('Authorization')||'';
  if(!secret || secret.length < 32 || !header.startsWith('Bearer ')) return false;
  const enc=new TextEncoder();
  const a=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(secret)));
  const b=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(header.slice(7))));
  let diff=0; for(let i=0;i<a.length;i++) diff|=a[i]^b[i];
  return diff===0;
}
export async function onRequest({request,env}) {
  try {
    if(!await authorized(request,env)) return json({status:'error',message:'Unauthorized access.'},401);
    const db=env.CHAYNOVA_DB;
    if(!db) return json({status:'error',message:'Database unavailable.'},503);
    if(request.method==='POST' && await db.prepare('SELECT product_id FROM chaynova_primary_guard LIMIT 1').first()) return json({status:'error',code:'GUARD_INTEGRITY_FAILURE',message:'Primary guard integrity failure.'},503);
    const q=(sql,...args)=>db.prepare(sql).bind(...args);
    const get=async(table,id)=>{
      const row=await q(`SELECT * FROM ${table} WHERE id=?`,id).first();
      if(!row) fail('Record not found.',404); return row;
    };
    if(request.method==='GET') {
      const u=new URL(request.url);
      if(u.searchParams.has('colors')) {
        const colors=await q('SELECT MIN(color) AS color, COUNT(*) AS frequency FROM product_variants GROUP BY color COLLATE NOCASE ORDER BY frequency DESC, color COLLATE NOCASE').all();
        return json({status:'success',colors:colors.results});
      }
      if(u.searchParams.has('variant_id')&&u.searchParams.get('inventory_dashboard')!=='1') {
        const id=int(Number(u.searchParams.get('variant_id')),'variant_id',1);
        const variant=await get('product_variants',id);
        const history=await q('SELECT * FROM inventory_transactions WHERE variant_id=? ORDER BY id DESC LIMIT 200',id).all();
        return json({status:'success',variant,transactions:history.results});
      }
      // INVENTORY-DASHBOARD-02: authenticated, read-only reporting. No historical
      // record is edited. The five audited rows are matched by immutable identifiers
      // and their original facts; fail closed if they no longer match.
      if(u.searchParams.get('inventory_dashboard')==='1') {
        const id=u.searchParams.has('product_id')?int(Number(u.searchParams.get('product_id')),'product_id',1):null;
        const detail=u.searchParams.get('detail');
        if(detail!==null&&!['variants','checked_in','damaged','movements','reserved','sold'].includes(detail)) fail('Invalid inventory detail.');
        const variantId=u.searchParams.has('variant_id')?int(Number(u.searchParams.get('variant_id')),'variant_id',1):null;
        if(variantId!==null&&(id===null||detail===null))fail('A model and detail are required for a SKU report.');
        const metric=u.searchParams.get('metric');
        const metricFields={checked_in:'checked_in_quantity',left:'stock_quantity',sold:'sold_quantity',available:'available_quantity',reserved:'reserved_quantity',damaged:'damaged_quantity'};
        if(metric!==null&&(detail!=='variants'||!Object.hasOwn(metricFields,metric)))fail('Invalid inventory metric.');
        const offset=int(Number(u.searchParams.get('offset')||'0'),'offset',0,100000000);
        // IDs 8,9,10 were actual opening receipts entered as adjustments.
        // ID 21 was an accidental duplicate receipt reversed by ID 22.
        const auditPredicate=`(id=8 AND variant_id=7 AND transaction_type='ADJUSTMENT' AND quantity_change=1 AND quantity_before=0 AND quantity_after=1 AND created_at='2026-12-19 03:20:17')
          OR (id=9 AND variant_id=7 AND transaction_type='ADJUSTMENT' AND quantity_change=1 AND quantity_before=1 AND quantity_after=2 AND created_at='2026-12-19 03:21:54')
          OR (id=10 AND variant_id=3 AND transaction_type='ADJUSTMENT' AND quantity_change=2 AND quantity_before=0 AND quantity_after=2 AND created_at='2026-12-19 03:23:12')
          OR (id=21 AND variant_id=14 AND transaction_type='RECEIVED' AND quantity_change=1 AND quantity_before=1 AND quantity_after=2 AND created_at='2026-12-19 03:33:19')
          OR (id=22 AND variant_id=14 AND transaction_type='ADJUSTMENT' AND quantity_change=-1 AND quantity_before=2 AND quantity_after=1 AND created_at='2026-12-19 03:35:21' AND notes='over check in')`;
        const cte=`WITH verified_sales AS (
          SELECT MIN(t.id) AS transaction_id
          FROM inventory_transactions t
          JOIN completed_orders co ON co.order_id=t.reference
          JOIN checkout_payments cp ON cp.order_id=co.order_id AND cp.status='PAID'
            AND cp.stripe_payment_intent_id=co.stripe_payment_intent_id
            AND cp.stripe_session_id=co.stripe_session_id
            AND cp.paid_total_cents=co.total_cents AND cp.livemode=co.livemode
          JOIN order_items oi ON oi.order_id=co.order_id AND oi.variant_id=t.variant_id
          WHERE t.transaction_type='SALE' AND t.quantity_change<0 AND -t.quantity_change=oi.quantity
          GROUP BY t.reference,t.variant_id
        ), classified AS (
          SELECT t.*, CASE
            WHEN t.id=21 THEN 0
            WHEN t.id IN (8,9,10) THEN t.quantity_change
            WHEN t.transaction_type='RECEIVED' AND t.quantity_change>0 THEN t.quantity_change
            ELSE 0 END AS receipt_quantity,
            CASE WHEN t.transaction_type='DAMAGED' AND t.quantity_change<0 THEN -t.quantity_change ELSE 0 END AS damaged_quantity,
            CASE WHEN sale.transaction_id IS NOT NULL THEN -t.quantity_change ELSE 0 END AS sold_quantity
          FROM inventory_transactions t LEFT JOIN verified_sales sale ON sale.transaction_id=t.id
        ), txn_totals AS (
          SELECT variant_id,SUM(receipt_quantity) AS checked_in_quantity,SUM(damaged_quantity) AS damaged_quantity,SUM(sold_quantity) AS sold_quantity
          FROM classified GROUP BY variant_id
        ), inventory_rows AS (
          SELECT v.*,v.stock_quantity-v.reserved_quantity AS available_quantity,
            COALESCE(t.checked_in_quantity,0) AS checked_in_quantity,COALESCE(t.damaged_quantity,0) AS damaged_quantity,COALESCE(t.sold_quantity,0) AS sold_quantity
          FROM product_variants v LEFT JOIN txn_totals t ON t.variant_id=v.id
        )`;
        const audit=q(`SELECT COUNT(*) AS matched FROM inventory_transactions WHERE ${auditPredicate}`);
        const isTest="UPPER(TRIM(p.model_number)) LIKE 'TEST-%'";
        const scope=(id===null?`NOT (${isTest})`:'p.id=?')+(variantId!==null?' AND v.id=?':'');
        const args=id===null?[]:variantId===null?[id]:[id,variantId];
        let statements;
        if(detail!==null) {
          let rows;
          if(detail==='variants'){
            rows=`${cte} SELECT v.id,v.product_id,v.sku,v.color,v.size,v.stock_quantity,v.reserved_quantity,v.available_quantity,
              v.checked_in_quantity,v.damaged_quantity,v.sold_quantity,p.model_number FROM inventory_rows v JOIN products p ON p.id=v.product_id
              WHERE ${scope}${metric===null?'':' AND v.'+metricFields[metric]+'>0'} ORDER BY p.id,v.id LIMIT 101 OFFSET ?`;
          } else if(detail==='reserved'){
            // Reservation rows have no creation timestamp. Checkout creation/expiry are
            // distinct facts, not fabricated reservation timestamps. No customer data.
            rows=`SELECT v.id AS variant_id,v.product_id,v.sku,v.color,v.size,p.model_number,
              r.quantity,r.order_id,o.status AS order_status,o.expires AS expires_at,c.created_at AS checkout_created_at
              FROM inventory_reservations r JOIN product_variants v ON v.id=r.variant_id
              JOIN products p ON p.id=v.product_id LEFT JOIN orders o ON o.id=r.order_id
              LEFT JOIN checkout_payments c ON c.order_id=r.order_id
              WHERE ${scope} ORDER BY c.created_at DESC,r.order_id,v.id LIMIT 101 OFFSET ?`;
          } else if(detail==='sold'){
            // Gross sold units: only a SALE matching a paid completed order and its exact line quantity.
            // Duplicate events for the same order and SKU count once. No write or live Stripe request.
            rows=`${cte} SELECT t.id,t.sold_quantity,t.created_at,t.notes,t.reference AS order_id,
              v.id AS variant_id,v.product_id,v.sku,v.color,v.size,p.model_number
              FROM classified t JOIN product_variants v ON v.id=t.variant_id JOIN products p ON p.id=v.product_id
              WHERE ${scope} AND t.sold_quantity>0 ORDER BY t.created_at DESC,t.id DESC LIMIT 101 OFFSET ?`;
          } else if(detail==='movements'){
            // Only a reference that actually matches an order ID is presented as an order.
            rows=`${cte} SELECT t.id,t.transaction_type,t.quantity_change,t.quantity_before,t.quantity_after,t.created_at,t.notes,
              v.id AS variant_id,v.product_id,v.sku,v.color,v.size,p.model_number,o.id AS order_id,
              CASE WHEN t.id IN (8,9,10) THEN 'Opening receipt' WHEN t.id=21 THEN 'Duplicate receipt (excluded)'
                WHEN t.id=22 THEN 'Duplicate receipt reversal' ELSE t.transaction_type END AS reporting_type
              FROM classified t JOIN product_variants v ON v.id=t.variant_id JOIN products p ON p.id=v.product_id
              LEFT JOIN orders o ON o.id=t.reference WHERE ${scope} ORDER BY t.created_at DESC,t.id DESC LIMIT 101 OFFSET ?`;
          } else {
            rows=`${cte} SELECT t.id,t.transaction_type,t.receipt_quantity,t.damaged_quantity,t.created_at,t.notes,
              v.id AS variant_id,v.product_id,v.sku,v.color,v.size,p.model_number,
              CASE WHEN t.id IN (8,9,10) THEN 'Opening receipt' ELSE t.transaction_type END AS reporting_type
              FROM classified t JOIN product_variants v ON v.id=t.variant_id JOIN products p ON p.id=v.product_id
              WHERE ${scope} AND t.${detail==='checked_in'?'receipt_quantity':'damaged_quantity'}>0
              ORDER BY t.created_at DESC,t.id DESC LIMIT 101 OFFSET ?`;
          }
          statements=[audit,q(rows,...args,offset)];
          // Always include a scope result in slot 2 so additional query indices are stable.
          statements.push(id===null?q('SELECT 1 AS id'):variantId===null?q('SELECT id FROM products WHERE id=?',id):q('SELECT id FROM product_variants WHERE product_id=? AND id=?',id,variantId));
          if(detail==='reserved'){
            statements.push(q(`SELECT
              (SELECT COALESCE(SUM(v.reserved_quantity),0) FROM product_variants v JOIN products p ON p.id=v.product_id WHERE ${scope}) AS reserved_quantity,
              (SELECT COALESCE(SUM(r.quantity),0) FROM inventory_reservations r JOIN product_variants v ON v.id=r.variant_id JOIN products p ON p.id=v.product_id WHERE ${scope}) AS reservation_rows_quantity`,...args,...args));
          }
        } else {
          const models=`${cte} SELECT p.*,CASE WHEN ${isTest} THEN 1 ELSE 0 END AS is_test,
              CASE WHEN ((p.id=1 AND p.model_number='TEST-PHOTO-001') OR (p.id=3 AND p.model_number='TEST-UI-001'))
                AND p.active=0 AND COALESCE(SUM(v.stock_quantity),0)=0 AND COALESCE(SUM(v.reserved_quantity),0)=0
                AND COALESCE(SUM(v.active),0)=0 THEN 1 ELSE 0 END AS archived_test,
              COUNT(v.id) AS variant_count,COALESCE(SUM(v.stock_quantity),0) AS on_hand_quantity,
              COALESCE(SUM(v.reserved_quantity),0) AS reserved_quantity,COALESCE(SUM(v.available_quantity),0) AS available_quantity,
              COALESCE(SUM(v.checked_in_quantity),0) AS checked_in_quantity,COALESCE(SUM(v.damaged_quantity),0) AS damaged_quantity,COALESCE(SUM(v.sold_quantity),0) AS sold_quantity
              FROM products p LEFT JOIN inventory_rows v ON v.product_id=p.id GROUP BY p.id ORDER BY p.id DESC`;
          statements=[audit,q(models)];
          if(id!==null) statements.push(q(`${cte} SELECT * FROM inventory_rows WHERE product_id=? ORDER BY id`,id));
        }
        const result=await db.batch(statements);
        if(!result.every(row=>row.success===true&&Array.isArray(row.results))) fail('Inventory dashboard unavailable.',503);
        if(result[0].results[0]?.matched!==5) fail('Historical inventory classification could not be verified. Refresh or contact administrator; no stock was changed.',503);
        if(detail!==null) {
          if(!result[2].results.length) fail('Record not found.',404);
          const rows=result[1].results;
          const response={status:'success',rows:rows.slice(0,100),next_offset:rows.length>100?offset+100:null};
          if(detail==='reserved')response.reservation_summary=result[3].results[0];
          return json(response);
        }
        const products=result[1].results, real=products.filter(p=>p.is_test===0);
        const inventory_summary=Object.fromEntries(['variant_count','on_hand_quantity','reserved_quantity','available_quantity','checked_in_quantity','damaged_quantity','sold_quantity']
          .map(key=>[key,real.reduce((n,p)=>n+p[key],0)]));
        inventory_summary.model_count=real.length;
        const response={status:'success',products,inventory_summary};
        if(id!==null) {
          const product=products.find(p=>p.id===id);
          if(!product) fail('Record not found.',404);
          response.product=product;response.variants=result[2].results;
        }
        return json(response);
      }
      // Optional dashboard summary: all recorded positive RECEIVED transactions,
      // not the 200-row history preview. Aggregate receipts before joining to
      // avoid multiplying stock quantities by transaction count. All queries
      // are SELECT-only and the existing authenticated route is preserved.
      if(u.searchParams.get('inventory_summary')==='1') {
        const receipts=`WITH receipt_totals AS (
          SELECT variant_id, SUM(quantity_change) AS checked_in_quantity
          FROM inventory_transactions
          WHERE transaction_type='RECEIVED' AND quantity_change>0
          GROUP BY variant_id
        )`;
        const totals=`${receipts}
          SELECT COALESCE(SUM(v.stock_quantity),0) AS on_hand_quantity,
                 COALESCE(SUM(v.reserved_quantity),0) AS reserved_quantity,
                 COALESCE(SUM(v.stock_quantity-v.reserved_quantity),0) AS available_quantity,
                 COALESCE(SUM(r.checked_in_quantity),0) AS checked_in_quantity
          FROM product_variants v LEFT JOIN receipt_totals r ON r.variant_id=v.id`;
        let statements;
        if(u.searchParams.has('product_id')) {
          const id=int(Number(u.searchParams.get('product_id')),'product_id',1);
          statements=[
            q('SELECT * FROM products WHERE id=?',id),
            q(`${receipts}
              SELECT v.*, v.stock_quantity-v.reserved_quantity AS available_quantity,
                COALESCE(r.checked_in_quantity,0) AS checked_in_quantity
              FROM product_variants v LEFT JOIN receipt_totals r ON r.variant_id=v.id
              WHERE v.product_id=? ORDER BY v.id`,id),
            q(totals)
          ];
          const result=await db.batch(statements);
          if(!result.every(row=>row.success===true && Array.isArray(row.results))) fail('Inventory summary unavailable.',503);
          if(!result[0].results[0]) fail('Record not found.',404);
          return json({status:'success',product:result[0].results[0],variants:result[1].results,inventory_summary:result[2].results[0]});
        }
        statements=[q('SELECT * FROM products ORDER BY id DESC LIMIT 500'),q(totals)];
        const result=await db.batch(statements);
        if(!result.every(row=>row.success===true && Array.isArray(row.results))) fail('Inventory summary unavailable.',503);
        return json({status:'success',products:result[0].results,inventory_summary:result[1].results[0]});
      }
      if(u.searchParams.has('product_id')) {
        const id=int(Number(u.searchParams.get('product_id')),'product_id',1);
        const product=await get('products',id);
        const variants=await q('SELECT *, stock_quantity-reserved_quantity AS available_quantity FROM product_variants WHERE product_id=? ORDER BY id',id).all();
        return json({status:'success',product,variants:variants.results});
      }
      const products=await q('SELECT * FROM products ORDER BY id DESC LIMIT 500').all();
      return json({status:'success',products:products.results});
    }
    if(request.method!=='POST') return json({status:'error',message:'Method not allowed.'},405);
    let b; try {b=await request.json();} catch {fail('Invalid JSON.');}
    if(!b||typeof b!=='object'||Array.isArray(b)) fail('Invalid request.');
    const action=str(b.action,'action',40).toUpperCase();
    if(action==='CREATE_PRODUCT'||action==='UPDATE_PRODUCT') {
      const fields={model_number:str(b.model_number,'model number',80),name:str(b.name,'name'),description:optional(b.description,'description',5000),brand:str(b.brand??'Grand Sport','brand'),category:optional(b.category,'category'),country_of_origin:optional(b.country_of_origin??'Thailand','country of origin')};
      const values=Object.values(fields);
      if(action==='CREATE_PRODUCT') {
        const row=await q('INSERT INTO products (model_number,name,description,brand,category,country_of_origin,active) VALUES (?,?,?,?,?,?,0) RETURNING *',...values).first();
        return json({status:'success',product:row},201);
      }
      const id=int(b.product_id,'product_id',1); await get('products',id);
      const row=await q('UPDATE products SET model_number=?,name=?,description=?,brand=?,category=?,country_of_origin=?,updated_at=CURRENT_TIMESTAMP WHERE id=? RETURNING *',...values,id).first();
      return json({status:'success',product:row});
    }
    if(action==='CREATE_VARIANT'||action==='UPDATE_VARIANT') {
      const values=[str(b.sku,'SKU',100),str(b.color,'color',80),str(b.size,'size',80),int(b.purchase_cost_cents,'purchase cost'),int(b.landed_cost_cents,'landed cost'),int(b.regular_price_cents,'regular price'),b.weight_grams==null?null:int(b.weight_grams,'weight',1,100000)];
      if(action==='CREATE_VARIANT') {
        const id=int(b.product_id,'product_id',1); await get('products',id);
        const row=await q('INSERT INTO product_variants (product_id,sku,color,size,purchase_cost_cents,landed_cost_cents,regular_price_cents,weight_grams,stock_quantity,reserved_quantity,active) VALUES (?,?,?,?,?,?,?,?,0,0,0) RETURNING *',id,...values).first();
        return json({status:'success',variant:row},201);
      }
      const id=int(b.variant_id,'variant_id',1); await get('product_variants',id);
      const row=await q('UPDATE product_variants SET sku=?,color=?,size=?,purchase_cost_cents=?,landed_cost_cents=?,regular_price_cents=?,weight_grams=?,updated_at=CURRENT_TIMESTAMP WHERE id=? RETURNING *',...values,id).first();
      return json({status:'success',variant:row});
    }
    if(action==='SET_PRODUCT_ACTIVE'||action==='SET_VARIANT_ACTIVE') {
      const product=action==='SET_PRODUCT_ACTIVE';
      const table=product?'products':'product_variants';
      const id=int(product?b.product_id:b.variant_id,'id',1); const active=flag(b.active);
      await get(table,id);
      let readiness = null;
      // Both activation types require readiness. Deactivation remains allowed.
      if (active === 1) {
        readiness = product
          ? await getProductReadiness(db, id)
          : await getVariantReadiness(db, id);
        if (!readiness.ready) {
          return json({
            status: 'error',
            code: product ? 'PRODUCT_NOT_READY' : 'VARIANT_NOT_READY',
            message: product
              ? 'Product activation blocked: readiness requirements not satisfied.'
              : 'Variant activation blocked: readiness requirements not satisfied.',
            readiness
          }, 409);
        }
      }
      const row=await q(`UPDATE ${table} SET active=?,updated_at=CURRENT_TIMESTAMP WHERE id=? RETURNING *`,active,id).first();
      if (!row) fail('Record not found.',404);
      const response = {status:'success',record:row};
      if (readiness) response.readiness = readiness;
      return json(response);
    }
    if(action==='ADJUST_STOCK') {
      const id=int(b.variant_id,'variant_id',1);
      const type=str(b.transaction_type,'transaction type',30).toUpperCase();
      if(!['RECEIVED','DAMAGED','ADJUSTMENT'].includes(type)) fail('Unsupported manual transaction type.');
      const change=int(b.quantity_change,'quantity change',-1000000,1000000);
      if(!change || (type==='RECEIVED'&&change<0)||(type==='DAMAGED'&&change>0)) fail('Invalid quantity change for transaction type.');
      const notes=str(b.notes,'adjustment notes',1000);
      const reference=optional(b.reference,'reference',200);
      await get('product_variants',id);
      // D1 batch is transactional.
      const results=await db.batch([
        q(`INSERT INTO inventory_transactions (variant_id,transaction_type,quantity_change,quantity_before,quantity_after,reference,notes,created_by)
           SELECT id,?,?,stock_quantity,stock_quantity+?,?,?,'ADMIN' FROM product_variants
           WHERE id=? AND stock_quantity+? >= reserved_quantity AND stock_quantity+? <= 100000000`,type,change,change,reference,notes,id,change,change),
        q('UPDATE product_variants SET stock_quantity=stock_quantity+?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND changes()=1',change,id)
      ]);
      if(results[0].meta.changes!==1) fail('Adjustment exceeds available stock or stock limit.',409);
      return json({status:'success',variant:await get('product_variants',id)});
    }
    fail('Unknown action.');
  } catch(e) {
    const conflict = String(e.message).match(/\b(PRODUCT_NOT_READY|VARIANT_NOT_READY)\b/);
    if(conflict) return json({status:'error',code:conflict[1],message:'Change blocked by merchandise readiness protection.'},409);
    if(e.status) return json({status:'error',message:e.message},e.status);
    if(/UNIQUE constraint failed/i.test(String(e.message))) return json({status:'error',message:'Duplicate model number, SKU, or color/size combination.'},409);
    console.error('Products API:',e.message);
    return json({status:'error',message:'Database operation failed.'},500);
  }
}
