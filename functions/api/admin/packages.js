// CHAYNOVA Packaging Management API
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}
});
const fail = (message, status=400) => { throw Object.assign(new Error(message), {status}); };
const str = (v, name, max=200) => {
  if(typeof v !== 'string' || !v.trim() || v.trim().length > max) fail(`Invalid ${name}.`);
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
  if(!secret || !header.startsWith('Bearer ')) return false;
  const enc=new TextEncoder();
  const a=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(secret)));
  const b=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(header.slice(7))));
  let diff=0; for(let i=0;i<a.length;i++) diff|=a[i]^b[i];
  return diff===0;
}
const num = (v,name) => {
  if(typeof v !== 'number' || !Number.isFinite(v) || v<=0 || v>200) fail(`Invalid ${name}.`);
  return v;
};
export async function onRequest({request,env}) {
  try {
    if(!await authorized(request,env)) return json({status:'error',message:'Unauthorized access.'},401);
    const q=(sql,...args)=>env.CHAYNOVA_DB.prepare(sql).bind(...args);
    if(request.method==='GET') {
      const rows=await q('SELECT * FROM shipping_packages ORDER BY display_order,id').all();
      return json({status:'success',packages:rows.results});
    }
    if(request.method!=='POST') return json({status:'error',message:'Method not allowed.'},405);
    let b; try {b=await request.json();} catch {fail('Invalid JSON.');}
    if(!b||typeof b!=='object'||Array.isArray(b)) fail('Invalid request.');
    const action=str(b.action,'action',40).toUpperCase();
    if(!['CREATE_PACKAGE','UPDATE_PACKAGE','SET_STATUS','ADJUST_STOCK'].includes(action)) fail('Unknown action.');
    const id=action==='CREATE_PACKAGE'?null:int(b.package_id,'package_id',1);
    let row;
    if(action==='CREATE_PACKAGE'||action==='UPDATE_PACKAGE') {
      const code=str(b.package_code,'package code',40).toUpperCase();
      if(!/^[A-Z0-9_-]+$/.test(code)) fail('Invalid package code.');
      const type=str(b.package_type,'package type',20);
      if(!['POLY_MAILER','BOX','OTHER'].includes(type)) fail('Invalid package type.');
      const empty=int(b.empty_weight_grams,'empty weight',1,100000);
      const max=int(b.max_weight_grams,'maximum weight',empty+1,100000);
      const vals=[code,str(b.package_name,'package name'),type,num(b.length_inches,'length'),num(b.width_inches,'width'),num(b.height_inches,'height'),empty,int(b.max_items,'maximum items',1,1000),max,int(b.cost_cents,'cost',0),int(b.display_order??0,'display order',0),optional(b.notes,'notes',2000)];
      if(id===null) row=await q('INSERT INTO shipping_packages (package_code,package_name,package_type,length_inches,width_inches,height_inches,empty_weight_grams,max_items,max_weight_grams,cost_cents,display_order,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *',...vals).first();
      else row=await q('UPDATE shipping_packages SET package_code=?,package_name=?,package_type=?,length_inches=?,width_inches=?,height_inches=?,empty_weight_grams=?,max_items=?,max_weight_grams=?,cost_cents=?,display_order=?,notes=?,verified=0,active=0,auto_select=0,updated_at=CURRENT_TIMESTAMP WHERE id=? RETURNING *',...vals,id).first();
    } else if(action==='SET_STATUS') {
      const verified=int(b.verified,'verified',0,1), active=int(b.active,'active',0,1), auto=int(b.auto_select,'auto_select',0,1);
      if(active&&!verified || auto&&!active) fail('Automatic selection requires an active, verified package.');
      row=await q('UPDATE shipping_packages SET verified=?,active=?,auto_select=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND (?=0 OR stock_quantity>0) RETURNING *',verified,active,auto,id,auto).first();
    } else {
      const change=int(b.quantity_change,'quantity change',-1000000,1000000);
      if(!change) fail('Quantity change cannot be zero.');
      row=await q('UPDATE shipping_packages SET stock_quantity=stock_quantity+?,auto_select=CASE WHEN stock_quantity+?=0 THEN 0 ELSE auto_select END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND stock_quantity+? BETWEEN 0 AND 100000000 RETURNING *',change,change,id,change).first();
    }
    if(!row) fail('Package not found or stock requirement not met.',409);
    return json({status:'success',package:row},id===null?201:200);
  } catch(e) {
    if(e.status) return json({status:'error',message:e.message},e.status);
    if(/UNIQUE constraint failed/i.test(String(e.message))) return json({status:'error',message:'Package code already exists.'},409);
    return json({status:'error',message:'Packaging operation failed.'},500);
  }
}
