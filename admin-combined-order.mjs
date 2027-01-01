import {loadPickPhotos,prepareOrderPdf} from './order-print-documents.mjs';
const valid=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id);
const money=n=>Number.isSafeInteger(n)&&n>=0?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100):'Not recorded';
const time=n=>Number.isSafeInteger(n)&&n>0?new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'medium',timeStyle:'long'}).format(new Date(n*1000)):'Not completed';
function addressLines(raw){
 try{const a=typeof raw==='string'?JSON.parse(raw):raw;if(a&&typeof a==='object'&&!Array.isArray(a))return [a.line1,a.line2,[a.city,a.state,a.postal_code].filter(Boolean).join(' '),a.country].filter(Boolean).map(String);}catch{}
 return typeof raw==='string'?raw.split(/\r?\n/).filter(Boolean):[];
}
function checkRow(state,type,variant){
 const rows=variant==null?state.order_checks:state.item_checks;
 return rows.find(r=>r.check_type===type&&(variant==null||r.variant_id===variant))||null;
}
const css=`
@page{size:letter portrait;margin:.48in}
*{box-sizing:border-box}body{font:14px/1.35 Arial,sans-serif;color:#23342b;margin:12px;background:#fff}
main{max-width:7.54in;margin:0 auto}h1{font-size:19px;margin:2px 0}h2{font-size:15px;margin:8px 0 4px}p{margin:3px 0}
.topline{display:flex;justify-content:space-between;gap:10px;border-bottom:1px solid #aab8ac;padding:8px 0}.brand{font-weight:700;font-size:18px}.muted{font-size:12px;color:#55665a;overflow-wrap:anywhere}
.info{display:grid;grid-template-columns:1fr 1fr;gap:18px;padding:7px 0;border-bottom:1px solid #cdd7cc}.info section{min-width:0;overflow-wrap:anywhere}.pickrow{display:grid;grid-template-columns:78px minmax(0,1fr) 116px;gap:10px;align-items:center;border-bottom:1px solid #cdd7cc;padding:8px 0;break-inside:avoid}
.thumb{width:78px;height:82px;border:1px solid #dfe4dc;background:#f5f6f2;display:flex;align-items:center;justify-content:center;color:#65726a;font-size:11px;text-align:center}.thumb img{max-width:100%;max-height:100%;object-fit:contain}.checkline{display:flex;gap:6px;align-items:center;position:relative;font-size:12px;margin:5px 0;cursor:pointer}.checkline input{position:absolute;opacity:0;width:15px;height:15px;margin:0}.checkline:focus-within{outline:1px solid #799486}.checkmark{width:15px;height:15px;border:1px solid #819586;border-radius:3px;text-align:center;line-height:13px;flex:none;font-weight:bold}.checked .checkmark{background:#dcebdd;color:#315d40}.checkline:has(input:disabled){opacity:.65;cursor:default}.sumline{display:flex;justify-content:space-between;gap:10px}.total{border-top:1px solid #cdd7cc;padding-top:4px;margin-top:4px;font-weight:bold}
.toolbar{max-width:7.54in;margin:0 auto 10px;border:1px solid #b7c5ba;border-radius:8px;background:#f1f5f0;padding:9px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}.toolbar button{appearance:none;cursor:pointer;padding:8px 11px;border:1px solid #355346;border-radius:5px;color:#20342a;background:white;font:600 13px Arial}.toolbar button.primary{background:#355346;color:white}.toolbar button:disabled{opacity:.55;cursor:wait}.status{max-width:7.54in;margin:4px auto;color:#355346;min-height:16px;font-size:12px}.note{font-size:12px;margin-top:8px;color:#53615b}
@media(max-width:490px){.info{grid-template-columns:1fr}.pickrow{grid-template-columns:60px 1fr}.pickrow>div:last-child{grid-column:2}.thumb{width:60px;height:70px}}
@media print{body{margin:0}.toolbar,.status,.phase1-pdf-workspace{display:none!important}.info{grid-template-columns:1fr 1fr}}
`;
export function createCombinedOrderOpener(deps){
 let generation=0,currentPopup=null,release=null;
 function close(){generation++;if(release)release();release=null;if(currentPopup&&!currentPopup.closed)currentPopup.close();currentPopup=null;}
 function open(id){
  if(!valid(id)||!deps.sessionValid())return;close();
  const popup=window.open('about:blank','_blank','width=760,height=820');if(!popup){deps.report('Allow popups to view the order.');return;}
  popup.opener=null;currentPopup=popup;const token=++generation,session=deps.sessionToken();
  const current=()=>generation===token&&deps.sessionValid()&&deps.sessionToken()===session&&!popup.closed;
  const doc=popup.document,el=(tag,text,cls)=>{const node=doc.createElement(tag);if(text!=null)node.textContent=String(text);if(cls)node.className=cls;return node;};
  const urls=[],clean=()=>{for(const url of urls.splice(0))try{popup.URL.revokeObjectURL(url);}catch{}};
  release=clean;popup.addEventListener('pagehide',()=>{clean();if(currentPopup===popup){currentPopup=null;release=null;generation++;}},{once:true});
  doc.title='CHAYNOVA Combined Order Preview';doc.head.append(el('style',css));doc.body.replaceChildren(el('p','Loading order preview…'));
  (async()=>{
   let state=await deps.getState(id);if(!current())return;
   if(state.order_id!==id)throw Error('Order ID mismatch.');
   const completed=state.completed===true;
   const data=completed?await deps.getOrder(id):{order:{order_id:id,status:state.order_status},items:state.items,customer:null};
   if(!current())return;if(data.order?.order_id!==id||!Array.isArray(data.items))throw Error('Order information unavailable.');
   if(completed&&data.customer?.delivery_corrected===true&&(!data.customer.recipient_name||data.customer.delivery_address!==data.order.shipping_address))throw Error('Corrected delivery information unavailable.');
   const photos=new Map();let timeout,expired=false;
   try{await Promise.race([loadPickPhotos(data.items,{getProducts:deps.getProducts,getImages:deps.getImages,getPreview:deps.getPreview,isCurrent:()=>current()&&!expired,photos}),new Promise(resolve=>{timeout=setTimeout(()=>{expired=true;resolve();},12000);})]);}
   finally{expired=true;clearTimeout(timeout);}
   if(!current())return;
   const photoUrls=new Map();for(const [i,blob] of photos){const url=popup.URL.createObjectURL(blob);urls.push(url);photoUrls.set(i,url);}
   const toolbar=el('div',null,'toolbar'),status=el('p',null,'status'),main=el('main');status.setAttribute('role','status');
   let saving=false,pdfGeneration=0,pdfFile=null;
   const button=(text,fn,cls)=>{const b=el('button',text,cls);b.type='button';b.onclick=fn;toolbar.append(b);return b;};
   const print=button('Print',()=>{if(current()&&!saving)popup.print();},'primary');
   const copy=button('Copy',async()=>{if(!current()||saving)return;const text=copyText();try{await popup.navigator.clipboard.writeText(text);status.textContent='Copied.';}catch{const ta=el('textarea');ta.value=text;doc.body.append(ta);ta.select();let ok=false;try{ok=doc.execCommand('copy');}catch{}ta.remove();status.textContent=ok?'Copied.':'Unable to copy; select the document text.';}});
   const share=button('Share',()=>{if(!current()||!pdfFile||saving)return;let supported=false;try{supported=typeof popup.navigator.share==='function'&&popup.navigator.canShare?.({files:[pdfFile]});}catch{}if(supported)popup.navigator.share({files:[pdfFile]}).catch(()=>{if(current())status.textContent='Share canceled or unavailable.';});else savePdf();});
   const save=button('Save PDF',()=>savePdf());
   button('Close Preview',()=>{if(current())close();});
   function savePdf(){if(!current()||!pdfFile||saving)return;const url=popup.URL.createObjectURL(pdfFile);urls.push(url);const a=el('a');a.href=url;a.download=pdfFile.name;a.rel='noopener';doc.body.append(a);a.click();a.remove();}
   function refreshPdf(){
    const revision=++pdfGeneration;pdfFile=null;share.disabled=save.disabled=true;
    if(saving||!current())return;
    status.textContent='Preparing internal PDF…';
    popup.setTimeout(async()=>{try{const p=await prepareOrderPdf(doc,'PICK',id,()=>current()&&!saving&&revision===pdfGeneration);if(!current()||revision!==pdfGeneration)return;pdfFile=new popup.File([p],'CHAYNOVA-Combined-Order-'+id+'.pdf',{type:'application/pdf'});share.disabled=save.disabled=false;status.textContent='Internal PDF ready.';}catch{if(current()&&revision===pdfGeneration)status.textContent='PDF unavailable. Use Print → Save as PDF.';}},0);
   }
   function line(host,label,value){const p=el('p');p.append(el('strong',label+': '),el('span',value??'Not recorded'));host.append(p);}
   function checkbox(type,label,variant){
    const r=checkRow(state,type,variant),when=r?.checked===1?time(r.completed_at):'Not completed',wrap=el('label',null,'checkline'+(r?.checked===1?' checked':''));
    const input=el('input');input.type='checkbox';input.checked=r?.checked===1;input.disabled=!completed||saving;input.title=wrap.title=when;input.setAttribute('aria-label',label+' — '+when);
    const mark=el('span',input.checked?'✓':'','checkmark');mark.setAttribute('aria-hidden','true');wrap.append(input,mark,el('span',label));
    input.onchange=async()=>{
      if(!current()||!completed||saving){input.checked=!!r?.checked;return;}
      saving=true;const wanted=input.checked;input.checked=!!r?.checked;pdfGeneration++;pdfFile=null;share.disabled=save.disabled=print.disabled=copy.disabled=true;
      for(const n of main.querySelectorAll('input'))n.disabled=true;status.textContent='Saving completion status…';
      try{const next=await deps.setState({order_id:id,check_type:type,checked:wanted,...(variant!=null?{variant_id:variant}:{})});if(!current())return;if(next.order_id!==id||next.completed!==true)throw Error('Order state mismatch.');state={...state,...next};}
      catch(e){if(!current())return;try{const next=await deps.getState(id);if(next.order_id===id&&next.completed===true)state=next;}catch{}if(current())status.textContent='Save not verified. Refresh the order preview before retrying.';saving=false;render();print.disabled=copy.disabled=false;share.disabled=save.disabled=true;for(const n of main.querySelectorAll('input'))n.disabled=true;return;}
      if(current()){saving=false;render();print.disabled=copy.disabled=false;refreshPdf();}
    };
    return wrap;
   }
   function render(){
    const {order,customer}=data;main.replaceChildren();
    const top=el('div',null,'topline'),identity=el('div');identity.append(el('div','CHAYNOVA ATHLETICS','brand'),el('h1',completed?'ORDER PREVIEW':'RESERVATION PREVIEW'),el('p','Order ID: '+id,'muted'));if(order.created_at)identity.append(el('p','Order date: '+time(order.created_at),'muted'));top.append(identity,el('strong',state.order_status||order.status||'Unknown'));main.append(top);
    if(completed){
      const info=el('div',null,'info'),recipient=el('section'),delivery=el('section');recipient.append(el('h2','Deliver to'));
      if(data.customer_record_available===true&&customer){
        const corrected=customer.delivery_corrected===true;
        if(corrected&&(!customer.recipient_name||customer.delivery_address!==order.shipping_address)){recipient.append(el('p','Corrected delivery data unavailable.'));}else{
          recipient.append(el('strong',corrected?customer.recipient_name:customer.customer_name||'Not recorded'));
          for(const part of addressLines(order.shipping_address||customer.delivery_address))recipient.append(el('p',part));
          line(recipient,'Phone',customer.customer_phone||'Not recorded');
        }
      }else recipient.append(el('p','Customer information unavailable.'));
      delivery.append(el('h2','Delivery'));line(delivery,'Method',order.delivery_method==='CHAYNOVA'?'CHAYNOVA Direct':order.delivery_method||'Not recorded');line(delivery,'Service',order.service||'Not recorded');line(delivery,'Tracking',order.tracking_number||'Not recorded');if(customer)line(delivery,'Arrangement',customer.delivery_arrangement||'Not recorded');info.append(recipient,delivery);main.append(info);
    }else main.append(el('p','Reserved checkout only. Picking and packing checks are disabled until a completed order exists.','note'));
    main.append(el('h2','Merchandise Pick List'));
    let units=0;for(const [i,item] of data.items.entries()){
      const row=el('section',null,'pickrow'),thumb=el('div',null,'thumb'),url=photoUrls.get(i);
      if(url){const image=el('img');image.src=url;image.alt='';image.onerror=()=>thumb.textContent='Photo unavailable';thumb.append(image);}else thumb.textContent='Photo unavailable';
      const names=el('div');names.append(el('strong',item.name||''),el('p','Model: '+item.model_number+' | SKU: '+item.sku+' · '+money(item.unit_cents)+'/unit','muted'),el('p',item.color+' · Size '+item.size),el('strong','Qty: '+item.quantity));
      if(Number.isSafeInteger(item.quantity)&&item.quantity>0)units+=item.quantity;
      const checks=el('div');if(completed&&Number.isSafeInteger(item.variant_id)){checks.append(checkbox('PICKED','Picked',item.variant_id),checkbox('INSPECTED','Inspected',item.variant_id));}
      row.append(thumb,names,checks);main.append(row);
    }
    const summary=el('div',null,'info'),prep=el('section'),totals=el('section');prep.append(el('h2','Preparation'));
    if(completed)prep.append(checkbox('PACKED','All items packed'),checkbox('LABEL_VERIFIED','Shipping label verified'));else prep.append(el('p','Read-only reservation.'));
    totals.append(el('h2','Order summary'));line(totals,'Total units',units);if(completed){const t=state.totals||{};line(totals,'Merchandise subtotal',money(t.subtotal_cents));line(totals,'Customer delivery',t.shipping_cents===0?'FREE':money(t.shipping_cents));line(totals,'Tax',money(t.tax_cents));line(totals,'Order total',money(t.total_cents));}
    summary.append(prep,totals);main.append(summary);
    if(completed&&data.customer_record_available&&customer){main.append(el('h2',customer.delivery_corrected?'Special delivery note (not shipping address)':'Delivery instructions'),el('p',customer.delivery_instructions||'None recorded'));}
    main.append(el('p','Internal administrator use only. Not a payment confirmation.','note'));
   }
   function copyText(){
    const lines=[main.innerText];if(!completed)return lines.join('\n');lines.push('','Recorded completion checks:');
    for(const item of data.items){for(const [type,label] of [['PICKED','Picked'],['INSPECTED','Inspected']]){const r=checkRow(state,type,item.variant_id);lines.push(item.sku+' · '+label+': '+(r?.checked===1?time(r.completed_at):'Not completed'));}}
    for(const [type,label] of [['PACKED','All items packed'],['LABEL_VERIFIED','Shipping label verified']]){const r=checkRow(state,type);lines.push(label+': '+(r?.checked===1?time(r.completed_at):'Not completed'));}
    return lines.join('\n');
   }
   doc.body.replaceChildren(toolbar,status,main);render();refreshPdf();popup.focus();
  })().catch(e=>{if(current()){doc.body.replaceChildren(el('p',e.message||'Order preview unavailable.'));const button=el('button','Close');button.onclick=close;doc.body.append(button);}});
 }
 return {open,close};
}
