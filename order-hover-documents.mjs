import {buildOrderDocument,PRINT_LOGO,loadPickPhotos,prepareOrderPdf,waitForPrintImages} from './order-print-documents.mjs';
import {FULL_LOGO} from './order-full-logo.mjs';
import {effectiveCheck,orderTime} from './order-hover-state.mjs';
const names={PICK:'Pick List',PACK:'Packing Slip',DELIVERY:'Delivery Sheet'};
const money=n=>Number.isSafeInteger(n)&&n>=0?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100):'Not recorded';
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id);
const labels=[['PACKED','All items packed'],['LABEL_VERIFIED','Shipping label verified'],['DISPATCHED','Dispatched'],['DELIVERED','Delivered']];
const css=`
*{box-sizing:border-box}body{margin:16px;background:#f0f3ef;color:#17221c;font:14px/1.32 Arial,sans-serif}
main.cn-document{width:724px;max-width:100%;margin:0 auto;background:#fff;color:#181818;font:13px/1.28 Arial,sans-serif;overflow-wrap:anywhere}
.cn-document p{margin:3px 0}.cn-document h1{font-size:20px;margin:0 0 6px}.cn-document h2{font-size:15px;margin:0 0 4px}
.cn-head{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:5px 0 9px;border-bottom:1px solid #555}.cn-head .brand-logo{width:140px;height:66px;object-fit:contain}.cn-compact .cn-head .brand-logo{width:72px;height:36px}.cn-head>div{text-align:right}
.cn-meta{padding:6px 0;border-bottom:1px solid #aaa}.cn-row{display:grid;grid-template-columns:78px minmax(0,1fr) 150px;gap:10px;align-items:center;padding:6px 0;border-bottom:1px solid #aaa;break-inside:avoid}.cn-compact .cn-row{grid-template-columns:minmax(0,1fr) 150px;padding:4px 0}.cn-row .thumb{width:78px;height:76px;display:flex;align-items:center;justify-content:center}.cn-row .thumb img{width:100%;height:100%;object-fit:contain}.cn-row .missing{font-size:10px;color:#555;text-align:center;border:1px dashed #aaa}
.cn-check{display:flex;align-items:center;gap:6px;margin:3px 0;font-size:12px;min-height:15px}.cn-square{display:inline-block;width:13px;height:13px;border:1px solid #333;flex:none;font-size:12px;text-align:center;line-height:11px;font-weight:bold}.cn-summary{display:grid;grid-template-columns:1fr 1fr;gap:15px;padding:7px 0;border-bottom:1px solid #aaa}.cn-summary p{margin:2px 0}.cn-small{font-size:11px}.cn-muted{color:#555}
.cn-ship-label{height:481.92px;display:flex;flex-direction:column;gap:8px;padding:8px 0 15px;border-bottom:1px dashed #777;break-inside:avoid}
.cn-label-top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.cn-label-top .brand-logo{width:145px;height:65px;object-fit:contain}.cn-compact .cn-label-top .brand-logo{width:75px;height:42px}
.cn-sender{text-align:left;font-size:12px;line-height:1.35}.cn-recipient{text-align:center;margin:14px auto 0;font-size:20px;line-height:1.32;max-width:95%;width:100%}.cn-recipient strong{font-size:27px}.cn-delivery-meta{text-align:center;font-size:12px;margin-top:auto}.cn-delivery-title{text-align:center;font-size:16px;font-weight:bold;letter-spacing:.5px}
.cn-record-title{padding-top:12px}.cn-doc-toolbar{max-width:724px;margin:0 auto 12px;padding:10px;background:#fff;border:1px solid #c5d0c5;border-radius:8px}.cn-doc-toolbar div{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:5px 0}.cn-doc-toolbar button{font:600 13px Arial;padding:8px 10px;border:1px solid #789487;border-radius:5px;background:#fff;color:#244e3e;cursor:pointer}.cn-doc-toolbar button[aria-pressed=true]{background:#315948;color:#fff}.cn-doc-toolbar button:disabled{opacity:.55;cursor:wait}.cn-doc-toolbar p{margin:4px 0;font-size:12px}
@media screen{main.cn-document{padding:0;outline:12px solid white}}@media print{@page{size:letter;margin:.48in}body{margin:0;background:white}.cn-doc-toolbar{display:none!important}main.cn-document{width:auto;max-width:none;outline:none}.phase1-pdf-workspace{display:none!important}}
`;
function addressLines(raw){let a=raw;if(typeof a==='string'){try{a=JSON.parse(a);}catch{return a.split(/\r?\n/).filter(Boolean);}}if(!a||typeof a!=='object'||Array.isArray(a))return [];return [a.line1,a.line2,[a.city,a.state,a.postal_code].filter(Boolean).join(' '),a.country==='US'?'United States':a.country].filter(Boolean).map(String);}
export function validateSnapshot(id,data,state,history){
 if(!validId(id)||data?.status!=='success'||data.order?.order_id!==id||state?.order_id!==id||state.completed!==true||history?.order_id!==id||data.order.status!==state.order_status||history.order_status!==state.order_status)throw Error('Order changed while loading. Refresh the preview.');
 if(data.customer?.delivery_corrected===true&&(!data.customer.recipient_name||data.customer.delivery_address!==data.order.shipping_address))throw Error('Corrected delivery data unavailable.');
 if(!Array.isArray(data.items)||data.items.some(i=>!Number.isSafeInteger(i.quantity)||i.quantity<1||!Number.isSafeInteger(i.unit_cents)||i.unit_cents<0||!Number.isSafeInteger(i.quantity*i.unit_cents)))throw Error('Invalid order items.');
 return {data,state,history};
}
export function renderDocument(doc,snapshot,kind,format,photos=new Map(),createURL=blob=>URL.createObjectURL(blob)){
 if(!names[kind]||!['full','compact'].includes(format))throw Error('Invalid document format');
 const {data,state,history}=snapshot,{order,items,customer}=data;
 validateSnapshot(order.order_id,data,state,history);buildOrderDocument(data,kind);
 const full=format==='full',el=(tag,text,cls)=>{const n=doc.createElement(tag);if(text!=null)n.textContent=String(text);if(cls)n.className=cls;return n;};
 if(!doc.getElementById('cn-document-css')){const style=el('style',css);style.id='cn-document-css';doc.head.append(style);}
 const main=el('main',null,'cn-document cn-'+format);
 const logo=()=>{const img=el('img',null,'brand-logo');img.alt=full?'CHAYNOVA ATHLETICS logo':'CHAYNOVA three birds';img.src=full?FULL_LOGO:PRINT_LOGO;return img;};
 const hover=(node,info)=>{node.title=info;node.dataset.pdfTooltip=info;return node;};
 const check=(type,label,variant)=>{const e=effectiveCheck(state,history,type,variant),row=el('div',null,'cn-check');row.append(el('span',e.checked?'✓':'','cn-square'),el('span',label));return hover(row,e.tooltip);};
 const idline=()=>hover(el('p','Order ID: '+order.order_id),order.order_id+' · '+orderTime(order.created_at));
 const statusline=()=>hover(el('p','Status: '+order.status),order.status+' · '+orderTime(history.status_changed_at));
 const recipient=customer?.delivery_corrected?customer.recipient_name:customer?.customer_name;
 const address=addressLines(order.shipping_address||customer?.delivery_address);
 const deliveryMethod=order.delivery_method==='CHAYNOVA'?'CHAYNOVA Direct':order.delivery_method||'Not recorded';
 const header=()=>{const h=el('header',null,'cn-head'),r=el('div');r.append(el('h1',names[kind]),el('p','chaynova.com','cn-small'));h.append(logo(),r);return h;};
 const meta=()=>{const n=el('section',null,'cn-meta');n.append(idline(),statusline(),el('p','Order date: '+orderTime(order.created_at),'cn-small'));return n;};
 if(kind==='DELIVERY'){
  if(!recipient||!address.length)throw Error('Recipient or shipping address unavailable.');
  const label=el('section',null,'cn-ship-label'),top=el('div',null,'cn-label-top'),sender=el('div',null,'cn-sender');
  sender.append(el('strong','CHAYNOVA ATHLETICS'),el('p','Albany, NY, USA'),el('p','chaynova.com'),el('p','support@chaynova.com'));top.append(sender,logo());
  const dest=el('div',null,'cn-recipient');dest.append(el('p','DELIVER TO','cn-small'),el('strong',recipient));for(const part of address)dest.append(el('p',part));if(customer.customer_phone)dest.append(el('p',customer.customer_phone,'cn-small'));
  const footer=el('div',null,'cn-delivery-meta');footer.append(idline(),statusline(),el('p',customer.delivery_instructions?'Instructions: '+customer.delivery_instructions:'', 'cn-small'),el('p','CHAYNOVA personal delivery only · Not carrier postage','cn-small'));
  label.append(top,el('div','CHAYNOVA DIRECT DELIVERY','cn-delivery-title'),dest,footer);main.append(label);
  if(!full)return main;
  main.append(el('h2','DELIVERY RECORD','cn-record-title'),meta());
 }else main.append(header(),meta());
 if(kind!=='PICK'){
  const ship=el('section',null,'cn-meta');ship.append(el('strong','Deliver to: '+(recipient||'Not recorded')),el('p',address.join(' · ')),el('p','Delivery method: '+deliveryMethod+' | '+(order.service||'Not recorded')),el('p','Tracking: '+(order.tracking_number||'Not recorded')));
  if(kind==='DELIVERY')ship.append(el('p','Phone: '+(customer.customer_phone||'Not recorded')),el('p','Arrangement: '+(customer.delivery_arrangement||'Not recorded')),el('p',(customer.delivery_corrected?'Special delivery note (not shipping address): ':'Instructions: ')+(customer.delivery_instructions||'None recorded')));
  main.append(ship);
 }
 let units=0;
 for(const [index,item] of items.entries()){
  units+=item.quantity;if(!Number.isSafeInteger(units))throw Error('Invalid total quantity');
  const row=el('section',null,'cn-row');
  if(full){const thumb=el('div',null,'thumb');const b=photos.get(index);if(b){const img=el('img');img.alt='';img.src=createURL(b);img.onerror=()=>{thumb.classList.add('missing');thumb.textContent='Photo unavailable';};thumb.append(img);}else{thumb.classList.add('missing');thumb.textContent='Photo unavailable';}row.append(thumb);}
  const details=el('div');details.append(el('strong',item.name||''),el('p','Model: '+item.model_number+' · SKU: '+item.sku+' · '+money(item.unit_cents)+'/unit','cn-small'),el('p',item.color+' · Size '+item.size),el('strong','Qty: '+item.quantity+' · '+money(item.unit_cents*item.quantity)));
  const checks=el('div');checks.append(check('PICKED','Picked',item.variant_id),check('INSPECTED','Inspected',item.variant_id));row.append(details,checks);main.append(row);
 }
 const sum=el('section',null,'cn-summary'),l=el('div'),r=el('div');l.append(el('h2','Fulfillment checks'));for(const [type,label] of labels)l.append(check(type,label));
 const t=state.totals||{};r.append(el('h2','Order summary'),el('p','Total units: '+units),el('p','Merchandise subtotal: '+money(t.subtotal_cents)),el('p','Customer delivery: '+(t.shipping_cents===0?'FREE':money(t.shipping_cents))),el('p','Tax: '+money(t.tax_cents)),el('strong','Order total: '+money(t.total_cents)));sum.append(l,r);main.append(sum);
 if(kind==='DELIVERY')main.append(el('section','Delivered by: __________________  Date: __________________  Delivery notes: __________________','cn-meta'));
 main.append(el('p',kind==='PACK'?'ALL SALES FINAL, except legally required refunds or approved exceptions. Not a payment confirmation.':'Internal administrator use only. Not a payment confirmation.','cn-small'));
 return main;
}
export async function readDocumentSnapshot(id,deps,current=()=>true){
 const h1=await deps.getHistory(id);
 const [data,state]=await Promise.all([deps.getOrder(id),deps.getState(id)]);
 const h2=await deps.getHistory(id);
 if(!current()||h1.latest_event_id!==h2.latest_event_id||h1.order_status!==h2.order_status)throw Error('Order changed while reading. Try again.');
 return validateSnapshot(id,data,state,h2);
}
const fingerprint=s=>JSON.stringify([s.data.order,s.data.customer,s.data.customer_record_available,s.data.items,s.state.item_checks,s.state.order_checks,s.state.totals,s.history.latest_event_id,s.history.status_changed_at,s.history.picked_status_at,s.history.inspected_status_at,s.history.delivered_status_at]);
export function createOrderDocumentOpener(deps){
 let popup=null,generation=0,cleanup=null;
 function close(){generation++;if(cleanup)cleanup();cleanup=null;if(popup&&!popup.closed)popup.close();popup=null;}
 function open(id,kind,onLoaded=()=>{}){
  if(!validId(id)||!names[kind]||!deps.sessionValid())return false;
  close();const w=window.open('about:blank','_blank','width=840,height=850');if(!w){deps.report('Allow popups to view order documents.');return false;}
  popup=w;w.opener=null;const g=++generation,session=deps.sessionToken(),current=()=>generation===g&&deps.sessionValid()&&deps.sessionToken()===session&&!w.closed;
  const doc=w.document,el=(tag,text)=>{const n=doc.createElement(tag);if(text!=null)n.textContent=text;return n;};
  const toolbar=el('section');toolbar.className='cn-doc-toolbar';const title=el('strong',names[kind]+' · '+id),formats=el('div'),actions=el('div'),feedback=el('p');feedback.setAttribute('role','status');
  toolbar.append(title,formats,actions,feedback);doc.body.replaceChildren(toolbar);doc.title='CHAYNOVA '+names[kind];
  const style=el('style',css);style.id='cn-document-css';doc.head.append(style);
  let revision=0,format='full',snapshot=null,main=null,photos=new Map(),file=null,urls=[],prepared=null,busy=false;
  const release=()=>{for(const u of urls.splice(0))try{w.URL.revokeObjectURL(u);}catch{}};
  cleanup=release;w.addEventListener('pagehide',()=>{release();if(popup===w){popup=null;cleanup=null;generation++;}},{once:true});
  const btn=(host,text,fn)=>{const b=el('button',text);b.type='button';b.onclick=fn;host.append(b);return b;};
  const full=btn(formats,'Full',()=>load('full')),compact=btn(formats,'Compact',()=>load('compact'));
  const print=btn(actions,'Print',()=>action('print')),share=btn(actions,'Share PDF',()=>action('share')),download=btn(actions,'Download PDF',()=>action('download')),view=btn(actions,'View PDF',()=>action('view'));
  btn(actions,'Close Preview',close);
  const update=()=>{full.setAttribute('aria-pressed',String(format==='full'));compact.setAttribute('aria-pressed',String(format==='compact'));for(const b of [print,share,download,view])b.disabled=busy||!file;full.disabled=compact.disabled=busy;};
  async function load(next){
   if(!current()||busy)return;busy=true;format=next;share.textContent='Share PDF';let rev=++revision;file=null;prepared=null;update();feedback.textContent='Reading current order and preparing '+format+' document…';
   try{
    snapshot=await readDocumentSnapshot(id,deps,current);if(!current())return;onLoaded(id);
    if(next==='full'){
     photos=new Map();let timer,expired=false;
     try{await Promise.race([loadPickPhotos(snapshot.data.items,{getProducts:deps.getProducts,getImages:deps.getImages,getPreview:deps.getPreview,isCurrent:()=>!expired&&current()&&rev===revision,photos}),new Promise(r=>{timer=setTimeout(()=>{expired=true;r();},12000);})]);}finally{expired=true;clearTimeout(timer);}
    }
    if(!current())return;
    release();main?.remove();main=renderDocument(doc,snapshot,kind,format,next==='full'?photos:new Map(),b=>{const u=w.URL.createObjectURL(b);urls.push(u);return u;});doc.body.append(main);
    await waitForPrintImages(doc);if(!current())return;
    // A direct label must fit inside the specified upper half, never clip.
    const label=main.querySelector('.cn-ship-label');if(label&&label.scrollHeight>label.clientHeight+1)throw Error('Delivery address or instructions too long for half-sheet label. Use the existing delivery workflow.');
    file=await prepareOrderPdf(doc,kind,id,()=>current()&&rev===revision,{format});if(!current())return;
    feedback.textContent='Ready · '+format+' PDF. Hover over status and checklist text before printing.';
   }catch(e){if(current()){file=null;main?.remove();main=null;feedback.textContent=e.message||'Unable to prepare document.';}}
   finally{if(current()){busy=false;update();}}
  }
  function saveFile(){const u=w.URL.createObjectURL(file);urls.push(u);const a=el('a');a.href=u;a.download=file.name;doc.body.append(a);a.click();a.remove();}
  function nativeShare(){
   let supported=false;try{supported=typeof w.navigator.share==='function'&&w.navigator.canShare?.({files:[file]});}catch{}
   if(!supported){saveFile();feedback.textContent='Sharing unsupported; PDF download requested.';return;}
   try{Promise.resolve(w.navigator.share({files:[file]})).then(()=>{if(current())feedback.textContent='Share sheet completed.';},()=>{if(current())feedback.textContent='Share canceled or unavailable.';});}catch{feedback.textContent='Share unavailable. Use Download PDF.';}
  }
  async function action(type){
   if(!current()||busy||!file)return;
   // Native sharing requires a fresh user gesture after asynchronous verification.
   if(type==='share'&&prepared&&prepared.revision===revision&&Date.now()-prepared.at<15000){prepared=null;share.textContent='Share PDF';nativeShare();return;}
   prepared=null;share.textContent='Share PDF';busy=true;update();feedback.textContent='Checking latest order status…';
   try{
    const latest=await readDocumentSnapshot(id,deps,current);if(!current())return;
    if(fingerprint(latest)!==fingerprint(snapshot)){busy=false;feedback.textContent='Order changed; refreshing. Review before retrying.';await load(format);return;}
    if(type==='print'){
     const already=latest.state.order_status!=='PENDING'||(latest.state.item_checks||[]).some(x=>x.check_type==='PICKED'&&x.checked===1);
     if(already&&!w.confirm('This order is '+latest.state.order_status+' or already picked. Confirm reprint to avoid duplicate fulfillment.')){feedback.textContent='Print canceled.';return;}
     // Print the generated Letter PDF, not the interactive HTML or tooltip.
     const u=w.URL.createObjectURL(file);urls.push(u);const frame=el('iframe');frame.style.cssText='position:fixed;left:-10000px;width:1px;height:1px;border:0';frame.title='Print PDF';frame.onload=()=>{if(current())try{frame.contentWindow.focus();frame.contentWindow.print();}catch{feedback.textContent='Use View PDF and the viewer Print button.';}};frame.src=u;doc.body.append(frame);
     const fallback=el('a','Open verified PDF and print');fallback.href=u;fallback.target='_blank';fallback.rel='noopener';feedback.replaceChildren(doc.createTextNode('Print requested. If no dialog appears: '),fallback);
    }else if(type==='download'){saveFile();feedback.textContent='PDF download requested.';}
    else if(type==='view'){const u=w.URL.createObjectURL(file);urls.push(u);const a=el('a');a.href=u;a.target='_blank';a.rel='noopener';a.textContent='Open verified PDF';feedback.replaceChildren(a);feedback.append(doc.createTextNode(' — opens in your PDF viewer. Hover support depends on viewer.'));}
    else{prepared={revision,at:Date.now()};share.textContent='Share verified PDF';feedback.textContent='Order verified. Click Share verified PDF within 15 seconds.';}
   }catch(e){if(current()){file=null;feedback.textContent=(e.message||'Verification failed')+' Select Full or Compact to retry.';}}
   finally{if(current()){busy=false;update();}}
  }
  load('full');w.focus();return true;
 }
 return {open,close};
}
