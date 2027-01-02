export const stages=['PENDING','PROCESSING','SHIPPED','DELIVERED'];
export function orderTime(n){return Number.isSafeInteger(n)&&n>0?new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'}).format(new Date(n*1000)):'Timestamp not recorded';}
export function effectiveCheck(state,history,type,variant){
 const row=(variant==null?state.order_checks:state.item_checks)?.find(r=>r.check_type===type&&(variant==null||r.variant_id===variant));
 const stage=stages.indexOf(state.order_status),threshold=type==='PICKED'?1:type==='DELIVERED'?3:2;
 const automatic=stage>=threshold,manual=row?.checked===1;
 const timestamp=manual?row.completed_at:automatic?history?.[threshold===1?'picked_status_at':threshold===3?'delivered_status_at':'inspected_status_at']:null;
 const completed=automatic||manual;
 return {checked:completed,locked:!state.completed||stage<0||automatic||['DISPATCHED','DELIVERED'].includes(type),timestamp,tooltip:completed?(manual?'Manual completion: ':'Status completion: ')+orderTime(timestamp):'Not '+({PICKED:'picked',INSPECTED:'inspected',PACKED:'packed',LABEL_VERIFIED:'verified',DISPATCHED:'dispatched',DELIVERED:'delivered'}[type]||'completed')+' yet'};
}
export function eventSummary(e){const target=e.kind==='STATUS'?'Status':(e.variant_id!=null?'Item '+e.variant_id+' · ':'')+String(e.check_type||e.kind).replaceAll('_',' ');const value=v=>v==null?'—':e.kind==='STATUS'?v:String(v)==='1'?'Checked':String(v)==='0'?'Unchecked':v;return target+': '+value(e.old_value)+' → '+value(e.new_value);}
export function recentHistory(events){return (events||[]).slice(0,6).map(e=>orderTime(e.recorded_at)+' · '+eventSummary(e)).join('\n')||'No recorded edits yet.';}
