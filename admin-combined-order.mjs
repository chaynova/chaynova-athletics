import {effectiveCheck,orderTime,eventSummary,recentHistory,stages} from './order-hover-state.mjs';
import {loadPickPhotos} from './order-print-documents.mjs';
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
.status-editor{padding:10px;background:#edf2ed;border:1px solid #b7c5ba;border-radius:7px;margin:8px 0;display:flex;flex-wrap:wrap;gap:8px;align-items:center}.status-editor textarea{min-width:160px;flex:1}.status-editor button,.status-editor select{font:inherit;color:#355346;padding:5px;border:1px solid #b7c5ba;border-radius:4px;background:white}.history-panel{width:100%}.history-panel article{padding:8px;border-top:1px solid #cdd7cc}
@media print{body{margin:0}.toolbar,.status,.status-editor-host,.phase1-pdf-workspace{display:none!important}.info{grid-template-columns:1fr 1fr}}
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
   let history=completed?await deps.getHistory(id):null;
   if(!current())return;
   if(completed&&(history.order_id!==id||history.order_status!==state.order_status))throw Error('Order changed while loading. Reopen to refresh.');
   let data=completed?await deps.getOrder(id):{order:{order_id:id,status:state.order_status},items:state.items,customer:null};
   if(!current())return;if(data.order?.order_id!==id||!Array.isArray(data.items))throw Error('Order information unavailable.');
   if(completed&&data.order.status!==state.order_status)throw Error('Order status changed while loading. Reopen to refresh.');
   if(completed&&data.customer?.delivery_corrected===true&&(!data.customer.recipient_name||data.customer.delivery_address!==data.order.shipping_address))throw Error('Corrected delivery information unavailable.');
   const photos=new Map();let timeout,expired=false;
   try{await Promise.race([loadPickPhotos(data.items,{getProducts:deps.getProducts,getImages:deps.getImages,getPreview:deps.getPreview,isCurrent:()=>current()&&!expired,photos}),new Promise(resolve=>{timeout=setTimeout(()=>{expired=true;resolve();},12000);})]);}
   finally{expired=true;clearTimeout(timeout);}
   if(!current())return;
   const photoUrls=new Map();for(const [i,blob] of photos){const url=popup.URL.createObjectURL(blob);urls.push(url);photoUrls.set(i,url);}
   const toolbar=el('div',null,'toolbar'),status=el('p',null,'status'),main=el('main'),editor=el('div',null,'status-editor-host');status.setAttribute('role','status');
   let saving=false;
   const button=(text,fn,cls)=>{const b=el('button',text,cls);b.type='button';b.onclick=fn;toolbar.append(b);return b;};
   const openDoc=kind=>{if(current()&&!saving&&completed)deps.openDocument?.(id,kind);};
   const print=button('View Pick List',()=>openDoc('PICK'),'primary');
   const copy=button('Copy',async()=>{if(!current()||saving)return;const text=copyText();try{await popup.navigator.clipboard.writeText(text);status.textContent='Copied.';}catch{const ta=el('textarea');ta.value=text;doc.body.append(ta);ta.select();let ok=false;try{ok=doc.execCommand('copy');}catch{}ta.remove();status.textContent=ok?'Copied.':'Unable to copy; select the document text.';}});
   const share=button('View Packing Slip',()=>openDoc('PACK'));
   const save=button('View Delivery Sheet',()=>openDoc('DELIVERY'));
   button('Close Preview',()=>{if(current())close();});
   function refreshPdf(){print.disabled=share.disabled=save.disabled=!completed||saving;status.textContent=completed?'Select a document for Full or Compact print, share and download.':'Reservation preview only.';}
   function line(host,label,value){const p=el('p');p.append(el('strong',label+': '),el('span',value??'Not recorded'));host.append(p);}
   function checkbox(type,label,variant){
    const r=effectiveCheck(state,history,type,variant),when=r.tooltip,wrap=el('label',null,'checkline'+(r.checked?' checked':''));
    const input=el('input');input.type='checkbox';input.checked=r.checked;input.disabled=r.locked||saving;input.title=wrap.title=when;input.setAttribute('aria-label',label+' — '+when);
    const mark=el('span',input.checked?'✓':'','checkmark');mark.setAttribute('aria-hidden','true');wrap.append(input,mark,el('span',label));
    input.onchange=async()=>{
      if(!current()||!completed||saving||r.locked){input.checked=!!r?.checked;return;}
      saving=true;const wanted=input.checked;input.checked=!!r?.checked;share.disabled=save.disabled=print.disabled=copy.disabled=true;
      for(const n of [...main.querySelectorAll('input'),...editor.querySelectorAll('input,button,select,textarea')])n.disabled=true;status.textContent='Saving completion status…';
      try{const next=await deps.setState({order_id:id,check_type:type,checked:wanted,...(variant!=null?{variant_id:variant}:{})});if(!current())return;if(next.order_id!==id||next.completed!==true)throw Error('Order state mismatch.');state={...state,...next};history=await deps.getHistory(id);if(!current())return;if(history.order_status!==state.order_status)throw Error('Order changed');}
      catch(e){if(!current())return;try{const next=await deps.getState(id);if(next.order_id===id&&next.completed===true)state=next;}catch{}if(current())status.textContent='Save not verified. Refresh the order preview before retrying.';saving=false;render();print.disabled=copy.disabled=true;share.disabled=save.disabled=true;for(const n of [...main.querySelectorAll('input,button,select,textarea'),...editor.querySelectorAll('input,button,select,textarea')])n.disabled=true;return;}
      if(current()){saving=false;render();print.disabled=copy.disabled=false;refreshPdf();}
    };
    return wrap;
   }
   function statusControls(){
    const host=el('section',null,'status-editor'),label=el('label','Update status '),select=el('select'),reason=el('textarea'),apply=el('button','Review status change'),feedback=el('p');
    label.append(select);reason.placeholder='Reason for status change';reason.maxLength=500;reason.setAttribute('aria-label','Reason for status change');
    for(const v of stages){const opt=el('option',v);opt.value=v;select.append(opt);}select.value=state.order_status;select.disabled=!stages.includes(state.order_status)||saving;
    apply.type='button';apply.disabled=select.disabled;
    apply.onclick=async()=>{
     if(!current()||saving||select.disabled)return;
     const target=select.value,why=reason.value.trim(),from=state.order_status;
     if(target===from||!why){feedback.textContent='Select a different status and enter a reason.';return;}
     if(!popup.confirm('Confirm order '+id+' status change: '+from+' → '+target+'? Existing manual checks and tracking are preserved.'))return;
     saving=true;share.disabled=save.disabled=print.disabled=copy.disabled=true;for(const n of [...main.querySelectorAll('input,button,select,textarea'),...editor.querySelectorAll('input,button,select,textarea')])n.disabled=true;
     try{
      const next=await deps.setStatus({order_id:id,expected_status:from,target_status:target,expected_event_id:history.latest_event_id,reason:why});
      if(!current())return;
      const [fresh,updated]=await Promise.all([deps.getState(id),deps.getOrder(id)]);
      if(!current())return;
      if(next.order_id!==id||fresh.order_id!==id||updated.order?.order_id!==id||next.order_status!==target||fresh.order_status!==target||updated.order.status!==target)throw Error('Status changed; refresh.');
      history=next;state=fresh;data=updated;saving=false;render();print.disabled=copy.disabled=false;refreshPdf(); 
     }catch(e){if(current()){feedback.textContent=(e.message||'Update not verified')+' Close and reopen before retrying.';status.textContent='Order state not verified. Reopen preview.';}}
    };
    const historyPanel=el('section',null,'history-panel');historyPanel.hidden=true;
    for(const [name,only] of [['History',false],['Status history',true]]){
     const link=el('button',name);link.type='button';link.title=recentHistory(only?history.recent_status_events:history.events);link.onclick=async()=>{
      if(!current()||saving)return;historyPanel.hidden=false;historyPanel.replaceChildren(el('h2',name),el('p','Loading history…'));
      const key=Symbol();historyPanel.requestKey=key;let cursor=null;
      async function page(){
       try{const result=await deps.getHistory(id,cursor,only);if(!current()||historyPanel.requestKey!==key)return;
        if(cursor===null){const copyHistory=el('button','Copy displayed history');copyHistory.type='button';copyHistory.onclick=async()=>{try{await popup.navigator.clipboard.writeText(Array.from(historyPanel.querySelectorAll('article')).map(n=>n.innerText).join('\n\n'));status.textContent='Displayed history copied.';}catch{status.textContent='Unable to copy. Select the history text.';}};historyPanel.replaceChildren(el('h2',name),copyHistory);}
        if(!result.events.length)historyPanel.append(el('p','No recorded edits.'));
        for(const e of result.events){const n=el('article');n.append(el('strong',eventSummary(e)),el('p',orderTime(e.recorded_at)+' · '+e.source),el('p','Reason: '+(e.reason||'Not recorded')),el('p','Event #'+e.event_id+(e.completed_at?' · Completion: '+orderTime(e.completed_at):'')));historyPanel.append(n);}
        cursor=result.next_before_event_id;
        if(cursor){const more=el('button','Load more');more.onclick=()=>{more.remove();page();};historyPanel.append(more);}
       }catch(e){if(current())historyPanel.append(el('p','Unable to load history.'));}
      }await page();
     };host.append(link);
    }
    host.prepend(label,reason,apply);host.append(feedback,historyPanel);return host;
   }
   function render(){
    const {order,customer}=data;main.replaceChildren();
    const top=el('div',null,'topline'),identity=el('div');identity.append(el('div','CHAYNOVA ATHLETICS','brand'),el('h1',completed?'ORDER PREVIEW':'RESERVATION PREVIEW'),el('p','Order ID: '+id,'muted'));if(order.created_at)identity.append(el('p','Order date: '+time(order.created_at),'muted'));const statusLabel=el('strong',state.order_status||order.status||'Unknown');statusLabel.title=orderTime(history?.status_changed_at);top.append(identity,statusLabel);main.append(top);
    editor.replaceChildren(...(completed?[statusControls()]:[]));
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
    if(completed)prep.append(checkbox('PACKED','All items packed'),checkbox('LABEL_VERIFIED','Shipping label verified'),checkbox('DISPATCHED','Dispatched'),checkbox('DELIVERED','Delivered'));else prep.append(el('p','Read-only reservation.'));
    totals.append(el('h2','Order summary'));line(totals,'Total units',units);if(completed){const t=state.totals||{};line(totals,'Merchandise subtotal',money(t.subtotal_cents));line(totals,'Customer delivery',t.shipping_cents===0?'FREE':money(t.shipping_cents));line(totals,'Tax',money(t.tax_cents));line(totals,'Order total',money(t.total_cents));}
    summary.append(prep,totals);main.append(summary);
    if(completed&&data.customer_record_available&&customer){main.append(el('h2',customer.delivery_corrected?'Special delivery note (not shipping address)':'Delivery instructions'),el('p',customer.delivery_instructions||'None recorded'));}
    main.append(el('p','Internal administrator use only. Not a payment confirmation.','note'));
   }
   function copyText(){
    const lines=[main.innerText];if(!completed)return lines.join('\n');lines.push('','Recorded completion checks:');
    for(const item of data.items){for(const [type,label] of [['PICKED','Picked'],['INSPECTED','Inspected']]){const r=effectiveCheck(state,history,type,item.variant_id);lines.push(item.sku+' · '+label+': '+r.tooltip);}}
    for(const [type,label] of [['PACKED','All items packed'],['LABEL_VERIFIED','Shipping label verified']]){const r=effectiveCheck(state,history,type);lines.push(label+': '+r.tooltip);}
    return lines.join('\n');
   }
   doc.body.replaceChildren(toolbar,status,editor,main);render();refreshPdf();popup.focus();
  })().catch(e=>{if(current()){doc.body.replaceChildren(el('p',e.message||'Order preview unavailable.'));const button=el('button','Close');button.onclick=close;doc.body.append(button);}});
 }
 return {open,close};
}
