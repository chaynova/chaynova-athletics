import { selectPackage, chooseSinglePackage } from '../../lib/package-selection.js';

const json = (data, status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
async function authorized(request, env) {
  const expected=env.CHAYNOVA_ADMIN_SECRET;
  const supplied=request.headers.get('Authorization') || '';
  if (!expected || !supplied.startsWith('Bearer ')) return false;
  const hash=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
  const [a,b]=await Promise.all([hash(expected),hash(supplied.slice(7))]);
  let diff=0; for(let i=0;i<a.length;i++) diff|=a[i]^b[i];
  return diff===0;
}
export async function onRequest(context) {
  const {request,env}=context;
  if (!(await authorized(request,env))) return json({status:'error',message:'Unauthorized access.'},401);
  if(request.method!=='POST') return json({status:'error',message:'Method not allowed.'},405);
  if(!env.CHAYNOVA_DB) return json({status:'error',message:'Database unavailable.'},503);
  let body;
  try { const raw=await request.text(); if(raw.length>16000) return json({status:'error',message:'Request too large.'},413); body=JSON.parse(raw); } catch { return json({status:'error',message:'Invalid JSON.'},400); }
  const items=body?.items, mode=body?.mode;
  if(!['SIMULATION','STRICT'].includes(mode)||!Array.isArray(items)||!items.length||items.length>100) return json({status:'error',message:'Invalid mode or cart.'},400);
  const counts=new Map(); let quantity=0;
  for(const item of items){
    if(!item||!Number.isSafeInteger(item.variant_id)||item.variant_id<1||!Number.isSafeInteger(item.quantity)||item.quantity<1||item.quantity>100) return json({status:'error',message:'Invalid cart item.'},400);
    quantity+=item.quantity; counts.set(item.variant_id,(counts.get(item.variant_id)||0)+item.quantity);
  }
  if(quantity>100) return json({status:'error',message:'Cart exceeds quantity limit.'},400);
  const db=env.CHAYNOVA_DB;
  try {
    let result;
    if(mode==='STRICT') result=await selectPackage(db,items);
    else {
      let grams=0;
      for(const [id,qty] of counts){
        const v=await db.prepare('SELECT weight_grams, stock_quantity, reserved_quantity FROM product_variants WHERE id=?').bind(id).first();
        if(!v) throw new Error('Product unavailable.');
        if(v.stock_quantity-v.reserved_quantity<qty) throw new Error('Insufficient product stock.');
        if(!Number.isSafeInteger(v.weight_grams)||v.weight_grams<=0) throw new Error('Missing or invalid SKU weight.');
        grams+=v.weight_grams*qty;
      }
      const {results}=await db.prepare("SELECT * FROM shipping_packages WHERE package_code IN ('CHAY-SMALL','CHAY-MEDIUM','CHAY-LARGE')").all();
      result=chooseSinglePackage(results.map(p=>({...p,active:1,verified:1,auto_select:1,stock_quantity:1})),quantity,grams);
    }
    return json({...result,mode,preview_only:true,fit_confirmed:false,shippo_called:false,simulation_overrides_eligibility:mode==='SIMULATION'});
  } catch(e){
    const known=['Product unavailable.','Insufficient product stock.','Missing or invalid SKU weight.','Invalid shipment totals.'];
    return known.includes(e.message)?json({status:'error',message:e.message},400):json({status:'error',message:'Package preview unavailable.'},500);
  }
}
