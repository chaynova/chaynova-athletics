"use strict";
(async()=>{
 const el=document.getElementById("promotion"); if(!el)return;
 const fallback="Current promotion information is unavailable. Confirm current offers in the shop before ordering.";
 function parse(v){
  if(typeof v!=="string")throw Error("Invalid date");
  const day=/^\d{4}-\d{2}-\d{2}$/.test(v);
  if(!day&&!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(v))throw Error("Invalid timestamp");
  const calendar=new Date(v.slice(0,10)+"T12:00:00Z");
  if(!Number.isFinite(+calendar)||calendar.toISOString().slice(0,10)!==v.slice(0,10))throw Error("Invalid calendar date");
  const date=new Date(day?v+"T12:00:00Z":v);
  if(!Number.isFinite(+date))throw Error("Invalid date");
  return {day,date,label:new Intl.DateTimeFormat("en-US",day?{dateStyle:"long",timeZone:"UTC"}:{dateStyle:"long",timeStyle:"short",timeZone:"America/New_York"}).format(date)};
 }
 try{
  const r=await fetch("/api/store-status",{cache:"no-store",credentials:"omit"});
  if(!r.ok)throw Error("HTTP error");
  const d=await r.json(),g=d.grand_opening;
  if(d.status!=="success"||!g)throw Error("Invalid response");
  if(typeof d.purchasing_enabled!=="boolean")throw Error("Invalid purchasing flag");
  if(typeof g.active!=="boolean"||typeof d.promotion_active!=="boolean"||g.active!==d.promotion_active)throw Error("Invalid status");
   if(!Object.prototype.hasOwnProperty.call(g,"start_date")||!Object.prototype.hasOwnProperty.call(g,"end_date"))throw Error("Missing dates");
   if(typeof g.public_discount_percent!=="number"||!Number.isFinite(g.public_discount_percent)||g.public_discount_percent<0||g.public_discount_percent>100)throw Error("Invalid discount");
   if(g.start_date===null&&g.end_date===null){if(g.active||g.public_discount_percent!==0)throw Error("Invalid unscheduled promotion");el.textContent="No grand opening dates are currently published.";return;}
  const a=parse(g.start_date),b=parse(g.end_date),n=g.public_discount_percent;
  if(a.day!==b.day||+b.date<+a.date||(!a.day&&+b.date===+a.date))throw Error("Invalid date sequence");
  if(typeof n!=="number"||!Number.isFinite(n)||n<0||n>100)throw Error("Invalid discount");
  if(typeof g.active!=="boolean"||typeof d.promotion_active!=="boolean")throw Error("Invalid status");
  const active=g.active&&d.promotion_active;
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  const part=k=>today.find(x=>x.type===k).value;
  const easternDay=part("year")+"-"+part("month")+"-"+part("day");
  const ended=b.day?easternDay>g.end_date:Date.now()>=+b.date;
  const message=active?(d.purchasing_enabled?`Public merchandise discount: ${n}%. Promotion active.`:"Online ordering is currently unavailable."):(ended?"Promotion no longer active.":"Promotion not currently active.");
  el.textContent=`Grand opening: ${a.label} – ${b.label} (Eastern Time). ${message} Confirm eligibility and current offers in the shop.`;
 }catch{el.textContent=fallback;}
})();

(() => {
 const input = document.getElementById("faq-search");
 if (!input) return;
 const groups = [...document.querySelectorAll(".faq-group")];
 const count = document.getElementById("faq-count");
 input.addEventListener("input", () => {
  const words = input.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  let total = 0;
  for (const group of groups) {
   let matches = 0;
   for (const item of group.querySelectorAll("details")) {
    const text = (group.querySelector("h2").textContent + " " + item.querySelector("summary").textContent + " " + item.querySelector("p").textContent).toLowerCase();
    const visible = words.every(word => text.includes(word));
    item.hidden = !visible;
    if (visible) matches++;
   }
   group.hidden = matches === 0;
   total += matches;
  }
  count.textContent = total ? `${total} matching question${total===1?"":"s"}` : "No matching questions. Try another search.";
 });
})();
