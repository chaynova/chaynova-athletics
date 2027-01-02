import {vipLockOverride} from '../../lib/vip-lock-override.mjs';
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store, private','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
async function authorized(request,env){
 const secret=env.CHAYNOVA_ADMIN_SECRET,header=request.headers.get('Authorization')||'';
 if(typeof secret!=='string'||secret.length<32||!header.startsWith('Bearer '))return false;
 const enc=new TextEncoder(),digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)));
 const a=await digest(secret),b=await digest(header.slice(7));let diff=0;
 for(let i=0;i<a.length;i++)diff|=a[i]^b[i];return diff===0;
}
export function createVipLocksHandler({service=vipLockOverride}={}){
 return async ({request,env})=>{
  try{
   if(!await authorized(request,env))return reply({status:'error',message:'Administrator authentication required.'},401);
   if(request.method!=='POST')return reply({status:'error',message:'POST required.'},405);
   if(request.headers.get('Origin')!==new URL(request.url).origin||
    (request.headers.get('Sec-Fetch-Site')&&request.headers.get('Sec-Fetch-Site')!=='same-origin'))return reply({status:'error',message:'Same-origin required.'},403);
   if((request.headers.get('Content-Type')||'').split(';')[0].trim()!=='application/json'||!request.body)return reply({status:'error',message:'JSON required.'},415);
   const reader=request.body.getReader(),chunks=[];let size=0;
   while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2048){await reader.cancel();return reply({status:'error',message:'Request too large.'},413);}chunks.push(value);}
   const bytes=new Uint8Array(size);let offset=0;for(const b of chunks){bytes.set(b,offset);offset+=b.length;}
   const b=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
   const fields={list:['action'],review:['action','order_id'],reconcile:['action','order_id'],
    confirm:['action','order_id','phrase','identity_verified','abandonment_confirmed','reviewed_at','review_proof']};
   if(!b||typeof b!=='object'||Array.isArray(b)||!Object.hasOwn(fields,b.action)||
     Object.keys(b).length!==fields[b.action].length||Object.keys(b).some(k=>!fields[b.action].includes(k)))return reply({status:'error',message:'Invalid request.'},400);
   const db=env.CHAYNOVA_DB;
   const result=b.action==='list'?await service.list(db,env):b.action==='confirm'?await service.confirm(db,env,b):await service[b.action](db,env,b.order_id);
   return reply({status:'success',...result});
  }catch{return reply({status:'error',message:'VIP lock review unavailable or payment protected. Refresh before retrying.'},409);}
 };
}
export const onRequest=createVipLocksHandler();
