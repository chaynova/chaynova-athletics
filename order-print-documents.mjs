
export function buildOrderDocument(data,kind){

    if(!data || data.status!=="success" ||
       !data.order ||
       !Array.isArray(data.items)){
        throw Error("Completed order information required");
    }

    if(!["PICK","PACK","DELIVERY"].includes(kind)){
        throw Error("Invalid document type");
    }

    if(kind!=="PICK" &&
       (!data.customer ||
        data.customer_record_available!==true)){
        throw Error("Customer information unavailable");
    }

    const titles={
        PICK:"MERCHANDISE PICK LIST",
        PACK:"PACKING SLIP",
        DELIVERY:"PERSONAL DELIVERY SHEET"
    };

    const lines=[
        "CHAYNOVA ATHLETICS",
        "Performance. Comfort. Everyday Athletics.",
        "chaynova.com",
        "",
        titles[kind],
        "",
        "Order: "+String(data.order.order_id),
        "Status: "+String(data.order.status),
        ""
    ];

    if(kind!=="PICK"){
        const c=data.customer;
        if(c.delivery_corrected===true && (!c.recipient_name || c.delivery_address!==data.order.shipping_address))
            throw Error("Corrected delivery data unavailable.");
        lines.push(
            (c.delivery_corrected===true ? "Recipient: " : "Customer: ")+String(c.delivery_corrected===true ? c.recipient_name : c.customer_name||""),
            "Address: "+String(c.delivery_address||"")
        );

        if(kind==="DELIVERY"){
            lines.push(
                "Phone: "+String(c.customer_phone||""),
                (c.delivery_corrected===true ? "Special delivery note (not shipping address): " : "Instructions: ")+String(c.delivery_instructions||""),
                "Arrangement: "+String(c.delivery_arrangement||"")
            );
        }

        lines.push("");
    }

    let quantity=0;

    for(const item of data.items){

        if(!Number.isSafeInteger(item.quantity) ||
           item.quantity<1){
            throw Error("Invalid merchandise quantity");
        }

        quantity+=item.quantity;

        lines.push(
            (kind==="PICK"?"[ ] ":"")+
            String(item.quantity)+" x "+
            String(item.name||""),
            "SKU: "+String(item.sku||""),
            "Color: "+String(item.color||"")+
            " | Size: "+String(item.size||""),
            ""
        );
    }

    lines.push("Total units: "+quantity);

    if(kind==="PACK"){
        lines.push(
            "Customer delivery: FREE",
            "ALL SALES FINAL, except legally required refunds or approved exceptions."
        );
    }

    if(kind==="DELIVERY"){
        lines.push(
            "",
            "Delivered by: __________________",
            "Date: _________________________",
            "Delivery notes: _______________"
        );
    }

    return lines.join("\n");
}

// PRINT-01B: retain the legacy text builder above, particularly DELIVERY.
const normalized = value => String(value ?? "").trim().toLowerCase();
const enabled = value => value === true || value === 1 || value === "1";
const deleted = value => value != null && value !== false && value !== 0 && value !== "0";
const validId = value => /^[1-9]\d*$/.test(String(value ?? ""));

export function matchPickPhoto(products, images, item){
    const model=normalized(item.model_number), color=normalized(item.color);
    if(!model || !color || !Array.isArray(products) || !Array.isArray(images))return null;
    const matches=products.filter(p=>normalized(p.model_number)===model);
    if(matches.length!==1 || !validId(matches[0].id))return null;
    const product=matches[0];
    const matching=images.filter(p=>validId(p.id) &&
        (p.product_id==null || String(p.product_id)===String(product.id)) &&
        normalized(p.color)===color && enabled(p.active) &&
        !deleted(p.deletion_pending));
    const order=p=>Number.isFinite(Number(p.display_order)) && p.display_order!=null
        ? Number(p.display_order) : Number.MAX_SAFE_INTEGER;
    matching.sort((a,b)=>Number(enabled(b.is_primary))-Number(enabled(a.is_primary)) ||
        order(a)-order(b) || Number(a.id)-Number(b.id));
    return matching[0] || null;
}

export async function loadPickPhotos(items,{getProducts,getImages,getPreview,isCurrent,photos=new Map()}){
    let products;
    try{ products=await getProducts(); }catch{ return photos; }
    if(!isCurrent() || !Array.isArray(products))return photos;
    const imageLists=new Map(), previews=new Map();
    for(let i=0;i<items.length;i++){
        if(!isCurrent())break;
        const item=items[i], model=normalized(item.model_number);
        if(!model)continue;
        const matches=products.filter(p=>normalized(p.model_number)===model);
        if(matches.length!==1 || !validId(matches[0].id))continue;
        const id=String(matches[0].id);
        try{
            if(!imageLists.has(id))imageLists.set(id,await getImages(id));
            if(!isCurrent())break;
            const photo=matchPickPhoto(products,imageLists.get(id),item);
            if(!photo)continue;
            const photoId=String(photo.id);
            if(!previews.has(photoId))previews.set(photoId,await getPreview(photoId));
            if(!isCurrent())break;
            const blob=previews.get(photoId);
            if(blob instanceof Blob && blob.size>0 && blob.size<=5*1024*1024 &&
                ["image/jpeg","image/png","image/webp"].includes(blob.type))photos.set(i,blob);
        }catch{
            // A missing, rejected or unavailable photo must never block picking.
            if(!isCurrent())break;
        }
    }
    return photos;
}

const money = cents => new Intl.NumberFormat("en-US",{
    style:"currency",currency:"USD"
}).format(cents/100);
const validCents = n => Number.isSafeInteger(n) && n>=0;
function addressLines(raw){
    let address=raw;
    if(typeof raw==="string"){
        try{address=JSON.parse(raw);}catch{return raw.split(/\r?\n/).filter(Boolean);}
    }
    if(!address || typeof address!=="object" || Array.isArray(address))return [];
    const city=String(address.city||"").trim();
    const region=[address.state,address.postal_code].filter(Boolean).join(" ");
    return [address.line1,address.line2,[city,region].filter(Boolean).join(", "),
        address.country==="US"?"United States":address.country].filter(Boolean).map(String);
}
function orderDate(seconds){
    const date=new Date(Number(seconds)*1000);
    if(seconds==null || seconds==="" || !Number.isFinite(date.getTime()))return "";
    return new Intl.DateTimeFormat("en-US",{
        dateStyle:"long",timeZone:"America/New_York"
    }).format(date);
}
function deliveryLabel(order){
    const method=String(order.delivery_method||"");
    if(method==="CHAYNOVA")return "CHAYNOVA Direct";
    return method || String(order.service||"Not recorded");
}
function trackingLabel(order){
    const number=String(order.tracking_number??"").trim();
    return normalized(number)==="personal delivery"?"":number;
}

const printCSS=`
@page{size:letter portrait;margin:0.48in}
*{box-sizing:border-box}
body{margin:0;font:11pt/1.4 Arial,Helvetica,sans-serif;color:#151515;background:white}
main{max-width:7.54in;margin:0 auto;overflow-wrap:anywhere}
header{display:flex;align-items:center;gap:12px;border-bottom:1px solid #303030;padding-bottom:10px;margin-bottom:14px}
.brand-logo{width:0.62in;height:auto;max-height:0.42in;object-fit:contain;filter:grayscale(1)}
.brand{font-size:20pt;font-weight:700;letter-spacing:.15pt;line-height:1.15}
.site{font-size:9pt;margin-top:3px}
h1{font-size:15pt;line-height:1.2;margin:0 0 10px}
h2{font-size:10.5pt;text-transform:uppercase;margin:16px 0 5px;letter-spacing:.35pt}
p{margin:3px 0}
.meta{font-size:10pt;line-height:1.5}
.address{margin-bottom:16px}
table{border-collapse:collapse;width:100%;table-layout:fixed;margin-top:12px;font-size:10pt}
th{text-align:left;font-size:9.5pt;border-top:1px solid #333;border-bottom:1px solid #444;padding:7px 4px;background:transparent}
td{vertical-align:top;padding:9px 4px;border-bottom:.6px solid #a8a8a8}
tr{break-inside:avoid;page-break-inside:avoid}
thead{display:table-header-group}
.sku{font-size:9pt;margin-top:3px;line-height:1.25}
.num{text-align:right;font-variant-numeric:tabular-nums}
.center{text-align:center}
.summary{margin-top:12px;break-inside:avoid;page-break-inside:avoid}
.sumline{display:flex;justify-content:space-between;gap:12px;padding:4px 0}
.total{font-size:15pt;font-weight:bold;border-top:1px solid #333;margin-top:5px;padding-top:8px}
.delivery{margin-top:13px;break-inside:avoid;page-break-inside:avoid}
.track{display:flex;gap:8px;align-items:baseline;margin:10px 0}
.track-blank{border-bottom:1px solid #333;display:inline-block;min-width:2.65in;flex:1}
.note{font-size:9pt;margin-top:12px}
.pickrow{display:grid;grid-template-columns:1.02in minmax(0,1fr) 1.15in;gap:12px;align-items:center;border-bottom:1px solid #aaa;padding:10px 0;break-inside:avoid;page-break-inside:avoid}
.thumb{width:1.02in;height:.91in;display:flex;align-items:center;justify-content:center}
.thumb img{width:100%;height:100%;object-fit:contain}
.missing{border:1px dashed #777;font-size:8.5pt;text-align:center;padding:5px;color:#444}
.pickname{font-size:11pt;font-weight:bold}
.pickqty{font-size:11pt;font-weight:bold;margin-top:4px}
.checkline{display:flex;gap:5px;align-items:center;margin:5px 0;font-size:10pt}
.square{width:11px;height:11px;border:1px solid #333;flex:none}
.pickfooter{margin-top:10px;break-inside:avoid;page-break-inside:avoid}
@media screen{body{padding:24px}}
@media print{body{padding:0}main{max-width:none}}
`;

// PRINT-01D: PACK only, use the upper 5.5 inches of each Letter sheet.
const halfLetterPackingCSS=`
@page{size:letter portrait;margin:0.35in 0.48in 5.5in}
body{font:9.5pt/1.22 Arial,Helvetica,sans-serif}
main.packing-slip{padding-bottom:0.09in}
.packing-slip header{gap:8px;padding-bottom:4px;margin-bottom:6px}
.packing-slip .brand-logo{width:0.48in;height:0.29in;max-height:0.29in}
.packing-slip .brand{font-size:15pt;line-height:1.15}
.packing-slip .site{font-size:7.5pt;margin-top:1px}
.packing-slip h1{font-size:12pt;margin:0 0 5px}
.packing-slip h2{font-size:9pt;margin:0 0 3px;letter-spacing:0.15pt}
.packing-slip p{margin:1px 0}
.packing-slip .pack-info{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;align-items:start;break-inside:avoid;page-break-inside:avoid;margin-bottom:6px}
.packing-slip .meta{font-size:9pt;line-height:1.25}
.packing-slip .address{margin:0;font-size:9pt}
.packing-slip table{margin-top:5px;font-size:9pt}
.packing-slip th{font-size:8.5pt;padding:4px 3px}
.packing-slip td{padding:4px 3px;line-height:1.2}
.packing-slip .sku{font-size:8pt;margin-top:1px;line-height:1.15}
.packing-slip .pack-bottom{display:grid;grid-template-columns:minmax(0,0.95fr) minmax(0,1.05fr);gap:18px;margin-top:7px;break-inside:avoid;page-break-inside:avoid}
.packing-slip .summary,.packing-slip .delivery{margin:0}
.packing-slip .sumline{padding:2px 0;gap:6px}
.packing-slip .total{font-size:12pt;margin-top:3px;padding-top:4px}
.packing-slip .track{gap:4px;margin:5px 0;flex-wrap:wrap}
.packing-slip .track-blank{min-width:1.45in}
.packing-slip .note{font-size:8pt;line-height:1.2;margin-top:5px}
.pack-cut-guide{display:none}
@media screen{
    main.packing-slip{position:relative;min-height:5.15in}
    .pack-cut-guide{display:block;position:absolute;top:5.13in;left:0;right:0;border-top:0.5pt dashed #aaa;pointer-events:none}
}
@media print{
    /* The page content box ends at the physical 5.5-inch midpoint.
       Fixed marks repeat on subsequent pages; rows flow to the next
       upper-half content box without being clipped or scaled. */
    .pack-cut-guide{display:block;position:fixed;bottom:0;left:0;right:0;height:0;border-top:0.5pt dashed #aaa;pointer-events:none}
}
`;

// All order and catalog fields are added as textContent; never as HTML.
export function renderFormattedOrder(doc,data,kind,photos=new Map(),createURL=blob=>URL.createObjectURL(blob)){
    buildOrderDocument(data,kind); // same legacy document validation
    if(!["PACK","PICK"].includes(kind))throw Error("Invalid formatted document type");
    const {order,items}=data;
    let units=0,subtotal=0;
    for(const item of items){
        units+=item.quantity;
        if(!Number.isSafeInteger(units))throw Error("Invalid total quantity");
        if(kind==="PACK"){
            if(!validCents(item.unit_cents) || !Number.isSafeInteger(item.unit_cents*item.quantity))
                throw Error("Order item price unavailable");
            subtotal+=item.unit_cents*item.quantity;
            if(!Number.isSafeInteger(subtotal))throw Error("Invalid merchandise subtotal");
        }
    }
    if(kind==="PACK" && !validCents(order.total_cents))throw Error("Order total unavailable");
    const el=(tag,text,className)=>{
        const node=doc.createElement(tag);
        if(text!=null)node.textContent=String(text);
        if(className)node.className=className;
        return node;
    };
    const style=el("style",printCSS+(kind==="PACK"?halfLetterPackingCSS:""));
    doc.head.append(style);
    doc.title="CHAYNOVA "+(kind==="PACK"?"Packing Slip":"Pick List");
    const main=el("main",null,kind==="PACK"?"packing-slip":""), header=el("header"), logo=el("img",null,"brand-logo");
    logo.alt="";
    logo.src=PRINT_LOGO;
    logo.addEventListener("error",()=>logo.remove(),{once:true});
    const name=el("div");
    name.append(el("div","CHAYNOVA ATHLETICS","brand"),el("div","chaynova.com","site"));
    header.append(logo,name);
    main.append(header,el("h1",kind==="PACK"?"ORDER & PACKING SLIP":"MERCHANDISE PICK LIST"));
    const meta=el("div",null,"meta");
    const date=orderDate(order.created_at);
    if(date)meta.append(el("p","Order date: "+date));
    meta.append(el("p","Order ID: "+String(order.order_id)),el("p","Order status: "+String(order.status)));
    if(kind==="PACK"){
        const info=el("div",null,"pack-info");
        info.append(meta);
        const ship=el("section",null,"address");
        ship.append(el("h2","Deliver to"),el("p",data.customer.delivery_corrected===true ? data.customer.recipient_name : data.customer.customer_name||""));
        for(const line of addressLines(order.shipping_address || data.customer.delivery_address))ship.append(el("p",line));
        info.append(ship);main.append(info);
        const table=el("table"), cg=el("colgroup");
        for(const width of [42,17,8,7,13,13]){
            const col=el("col");col.style.width=width+"%";cg.append(col);
        }
        table.append(cg);
        const thead=el("thead"), tr=el("tr");
        ["Product / SKU","Color","Size","Qty","Unit price","Amount"].forEach((label,i)=>{
            const th=el("th",label,i>=4?"num":i>=2?"center":"");th.scope="col";tr.append(th);
        });
        thead.append(tr);table.append(thead);
        const tbody=el("tbody");
        for(const item of items){
            const row=el("tr"), product=el("td");
            product.append(el("div",item.name||""),el("div",item.sku||"","sku"));
            row.append(product,el("td",item.color||""),el("td",item.size||"","center"),
                el("td",item.quantity,"center"),el("td",money(item.unit_cents),"num"),
                el("td",money(item.unit_cents*item.quantity),"num"));
            tbody.append(row);
        }
        table.append(tbody);main.append(table);
        const summary=el("section",null,"summary");
        const line=(label,value,cls="sumline")=>{
            const row=el("div",null,cls);row.append(el("span",label),el("span",value));return row;
        };
        summary.append(line("Total units",units),line("Merchandise subtotal",money(subtotal)),
            line("Customer delivery","FREE"),line("ORDER TOTAL",money(order.total_cents),"sumline total"));
        if(subtotal!==order.total_cents)
            summary.append(el("p","Order total is as recorded; the adjustment/tax breakdown is not supplied.","note"));
        const bottom=el("div",null,"pack-bottom");bottom.append(summary);
        const delivery=el("section",null,"delivery");
        delivery.append(el("h2","Delivery"),el("p","Method: "+deliveryLabel(order)));
        const track=el("div",null,"track");
        track.append(el("span","Tracking number:"),trackingLabel(order)?el("span",trackingLabel(order)):el("span",null,"track-blank"));
        delivery.append(track,el("p","ALL SALES FINAL, except legally required refunds or approved exceptions.","note"),
            el("p","This is an order document, not payment confirmation.","note"));
        bottom.append(delivery);main.append(bottom);
        const guide=el("div",null,"pack-cut-guide");guide.setAttribute("aria-hidden","true");main.append(guide);
    }else{
        main.append(meta);
        main.append(el("p","Internal use only • "+units+" total unit"+(units===1?"":"s"),"meta"));
        const check=label=>{
            const row=el("div",null,"checkline");
            row.append(el("span",null,"square"),el("span",label));return row;
        };
        items.forEach((item,index)=>{
            const row=el("section",null,"pickrow"), thumb=el("div",null,"thumb");
            const fallback=()=>{thumb.classList.add("missing");thumb.textContent="Photo unavailable";};
            const blob=photos.get(index);
            if(blob){
                try{
                    const img=el("img");
                    img.alt="";img.addEventListener("error",fallback,{once:true});
                    img.src=createURL(blob);thumb.append(img);
                }catch{fallback();}
            }else fallback();
            const details=el("div");
            details.append(el("div",item.name||"","pickname"),
                el("div","Model: "+String(item.model_number||"")+"  |  SKU: "+String(item.sku||""),"sku"),
                el("p",String(item.color||"")+"  |  Size "+String(item.size||"")),
                el("div","Qty: "+item.quantity,"pickqty"));
            const checks=el("div");
            checks.append(check("Picked"),check("Inspected"));
            row.append(thumb,details,checks);main.append(row);
        });
        const footer=el("section",null,"pickfooter");
        footer.append(check("All items packed"),check("Shipping label verified"));
        main.append(footer);
    }
    doc.body.replaceChildren(main);
    return main;
}

// Wait for pictures before the print dialog; failed or slow photos fall back.
export async function waitForPrintImages(doc,timeoutMs=4000){
    const images=Array.from(doc.querySelectorAll("main img"));
    await Promise.all(images.map(img=>new Promise(resolve=>{
        if(img.complete){if(!img.naturalWidth)img.dispatchEvent(new (doc.defaultView?.Event || Event)("error"));resolve();return;}
        let timer;
        const finish=()=>{
            clearTimeout(timer);
            img.removeEventListener("load",finish);
            img.removeEventListener("error",finish);
            resolve();
        };
        img.addEventListener("load",finish,{once:true});
        img.addEventListener("error",finish,{once:true});
        timer=setTimeout(()=>{img.dispatchEvent(new (doc.defaultView?.Event || Event)("error"));finish();},timeoutMs);
    })));
}

export const PRINT_LOGO="data:image/png;base64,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";

// PRINT-SHARE-01B: locally create a Letter-size PDF from the existing preview.
// The browser's Print path is intentionally unchanged. No network, storage,
// external library or order mutation is used by these helpers.
const PDF_LETTER={width:816,height:1056}; // CSS px at 96 dpi
const PDF_SCALE=2, PDF_MAX_PAGES=50;

export function pdfBytesFromJpegs(jpegs,annotations=[]){
    const encoder=new TextEncoder(), chunks=[], offsets=[0];
    let length=0;
    const append=value=>{
        const bytes=typeof value==="string"?encoder.encode(value):value;
        chunks.push(bytes);length+=bytes.byteLength;
    };
    const object=(id,body)=>{
        offsets[id]=length;append(id+" 0 obj\n");body();append("\nendobj\n");
    };
    append("%PDF-1.4\n");append(new Uint8Array([37,226,227,207,211,10]));
    const widgets=annotations.flatMap((items,i)=>items.map(a=>({...a,pageIndex:i})));
    const firstWidget=3+jpegs.length*3, appearance=firstWidget+widgets.length;
    const fields=widgets.map((_,i)=>(firstWidget+i)+" 0 R").join(" ");
    object(1,()=>append("<< /Type /Catalog /Pages 2 0 R "+(widgets.length?"/AcroForm << /Fields ["+fields+"] /NeedAppearances false /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv "+(appearance+1)+" 0 R >> >> >> ":"")+">>"));
    object(2,()=>append("<< /Type /Pages /Count "+jpegs.length+
        " /Kids ["+jpegs.map((_,i)=>(3+i*3)+" 0 R").join(" ")+"] >>"));
    jpegs.forEach((jpeg,i)=>{
        const page=3+i*3, image=page+1, content=page+2;
        object(page,()=>append("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "+
            "/Resources << /XObject << /Im0 "+image+" 0 R >> >> /Contents "+content+" 0 R "+
            (widgets.some(w=>w.pageIndex===i)?"/Annots ["+widgets.map((w,j)=>w.pageIndex===i?(firstWidget+j)+" 0 R":"").filter(Boolean).join(" ")+"] ":"")+">>"));
        object(image,()=>{
            append("<< /Type /XObject /Subtype /Image /Width "+PDF_LETTER.width*PDF_SCALE+
                " /Height "+PDF_LETTER.height*PDF_SCALE+
                " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+jpeg.length+" >>\nstream\n");
            append(jpeg);append("\nendstream");
        });
        const commands="q\n612 0 0 792 0 0 cm\n/Im0 Do\nQ\n";
        object(content,()=>append("<< /Length "+commands.length+" >>\nstream\n"+commands+"endstream"));
    });
    const unicodeHex=value=>"<FEFF"+Array.from({length:String(value).length},(_,i)=>String(value).charCodeAt(i).toString(16).padStart(4,"0")).join("")+">";
    widgets.forEach((w,i)=>{
        const rect=w.rect.map(n=>Number(n).toFixed(2)).join(" ");
        object(firstWidget+i,()=>append("<< /Type /Annot /Subtype /Widget /FT /Tx /T (info_"+i+") /TU "+unicodeHex(w.text)+" /Ff 1 /F 0 /Rect ["+rect+"] /P "+(3+w.pageIndex*3)+" 0 R /V () /AP << /N "+appearance+" 0 R >> /Border [0 0 0] >>"));
    });
    if(widgets.length){object(appearance,()=>append("<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Resources << >> /Length 0 >>\nstream\nendstream"));object(appearance+1,()=>append("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"));}
    const xref=length;
    append("xref\n0 "+offsets.length+"\n0000000000 65535 f \n");
    for(let i=1;i<offsets.length;i++)append(String(offsets[i]).padStart(10,"0")+" 00000 n \n");
    append("trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n");
    return new Blob(chunks,{type:"application/pdf"});
}

function canvasJpeg(canvas){
    return new Promise((resolve,reject)=>{
        canvas.toBlob(async blob=>{
            try{
                if(!blob || blob.type!=="image/jpeg")throw Error("PDF image encoding failed");
                resolve(new Uint8Array(await blob.arrayBuffer()));
            }catch(error){reject(error);}
        },"image/jpeg",0.94);
    });
}

// Render only the existing document's text, borders and images, not toolbar
// or admin page. DOM ranges preserve the existing browser wrapping and fonts.
function collectPdfDrawing(root,doc){
    const win=doc.defaultView, base=root.getBoundingClientRect(), operations=[];
    const range=doc.createRange();
    const bounds=rect=>({x:rect.left-base.left,y:rect.top-base.top,w:rect.width,h:rect.height});
    const add=(rect,paint)=>operations.push({...rect,paint});
    const line=(x,y,x2,y2,color,width,dashed)=>{
        const rect={x:Math.min(x,x2),y:Math.min(y,y2)-width/2,w:Math.abs(x2-x)+width,h:Math.abs(y2-y)+width};
        add(rect,ctx=>{
            ctx.strokeStyle=color;ctx.lineWidth=width;
            ctx.setLineDash(dashed?[3,3]:[]);ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x2,y2);ctx.stroke();ctx.setLineDash([]);
        });
    };
    const segments=text=>{
        if(typeof Intl.Segmenter==="function")return Array.from(new Intl.Segmenter(undefined,{granularity:"grapheme"}).segment(text),s=>[s.index,s.segment]);
        let index=0;return Array.from(text,part=>{const result=[index,part];index+=part.length;return result;});
    };
    function walk(node){
        if(node.nodeType===3){
            const text=node.nodeValue||"", style=win.getComputedStyle(node.parentElement);
            const font=style.fontStyle+" "+style.fontWeight+" "+style.fontSize+" "+style.fontFamily;
            let run=null;
            const flush=()=>{
                if(!run)return;
                const {value,x,y,w,h}=run;
                if(value.trim())add({x,y,w,h},ctx=>{
                    ctx.font=font;ctx.fillStyle=style.color;ctx.textAlign="left";ctx.textBaseline="middle";
                    ctx.direction=style.direction;ctx.fillText(value,x,y+h/2,w+1);
                });
                run=null;
            };
            for(const [index,part] of segments(text)){
                range.setStart(node,index);range.setEnd(node,index+part.length);
                const rect=range.getBoundingClientRect();
                if(!rect.width||!rect.height){if(/\r|\n/.test(part)&&style.whiteSpace!=="normal")flush();continue;}
                const r=bounds(rect);
                if(run&&Math.abs(run.y-r.y)<0.8){
                    const right=Math.max(run.x+run.w,r.x+r.w);
                    run.x=Math.min(run.x,r.x);run.w=right-run.x;run.value+=part;run.h=Math.max(run.h,r.h);
                }else{flush();run={...r,value:part};}
            }
            flush();return;
        }
        if(node.nodeType!==1)return;
        const style=win.getComputedStyle(node);
        if(style.display==="none"||style.visibility==="hidden"||node.classList.contains("pack-cut-guide"))return;
        const r=bounds(node.getBoundingClientRect());
        if(r.w&&r.h){
            if(style.backgroundColor!=="rgba(0, 0, 0, 0)"&&style.backgroundColor!=="transparent")
                add(r,ctx=>{ctx.fillStyle=style.backgroundColor;ctx.fillRect(r.x,r.y,r.w,r.h);});
            for(const [side,x,y,x2,y2] of [
                ["Top",r.x,r.y,r.x+r.w,r.y],["Right",r.x+r.w,r.y,r.x+r.w,r.y+r.h],
                ["Bottom",r.x,r.y+r.h,r.x+r.w,r.y+r.h],["Left",r.x,r.y,r.x,r.y+r.h]
            ]){
                const width=parseFloat(style["border"+side+"Width"]),type=style["border"+side+"Style"];
                if(width>0&&type!=="none"&&type!=="hidden")line(x,y,x2,y2,style["border"+side+"Color"],width,type==="dashed");
            }
            if(node.tagName==="IMG"&&node.complete&&node.naturalWidth){
                const ratio=Math.min(r.w/node.naturalWidth,r.h/node.naturalHeight);
                const w=node.naturalWidth*ratio,h=node.naturalHeight*ratio;
                let source=node;
                if(node.classList.contains("brand-logo")){
                    // Match the original low-ink greyscale logo even on browsers
                    // without CanvasRenderingContext2D.filter (including Safari).
                    const copy=doc.createElement("canvas");
                    copy.width=Math.max(1,Math.round(w*PDF_SCALE));copy.height=Math.max(1,Math.round(h*PDF_SCALE));
                    const c=copy.getContext("2d");c.drawImage(node,0,0,copy.width,copy.height);
                    const pixels=c.getImageData(0,0,copy.width,copy.height);
                    for(let i=0;i<pixels.data.length;i+=4){
                        const gray=Math.round(.299*pixels.data[i]+.587*pixels.data[i+1]+.114*pixels.data[i+2]);
                        pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=gray;
                    }
                    c.putImageData(pixels,0,0);source=copy;
                }
                add(r,ctx=>ctx.drawImage(source,r.x+(r.w-w)/2,r.y+(r.h-h)/2,w,h));
            }
        }
        for(const child of node.childNodes)walk(child);
    }
    walk(root);
    return {base,operations};
}

export async function prepareOrderPdf(doc,kind,id,isCurrent=()=>true,options={}){
    if(!["PICK","PACK","DELIVERY"].includes(kind)||!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw Error("Invalid PDF document");
    const modern=options.format==="full"||options.format==="compact";
    const original=doc.querySelector(modern?"body > main":kind==="DELIVERY"?"body > pre":"body > main");
    if(!original||!isCurrent())throw Error("Preview unavailable");
    const clone=original.cloneNode(true), wrapper=doc.createElement("div");
    const half=modern?options.format==="compact"&&kind!=="DELIVERY":kind==="PACK";
    const marginX=46.08, marginTop=half?33.6:46.08;
    const maxY=half?528:PDF_LETTER.height-46.08;
    const capacity=maxY-marginTop;
    wrapper.setAttribute("aria-hidden","true");
    wrapper.className="phase1-pdf-workspace";
    wrapper.style.cssText="position:absolute;left:-20000px;top:0;width:"+
        (PDF_LETTER.width-marginX*2)+"px;pointer-events:none";
    clone.style.cssText+=";width:100%;max-width:none;min-height:0;margin:0;box-sizing:border-box";
    if(kind==="DELIVERY"&&!modern)clone.style.padding="0";
    wrapper.append(clone);doc.body.append(wrapper);
    try{
        await waitForPrintImages(wrapper);
        for(const img of clone.querySelectorAll("img")){
            if(img.complete&&img.naturalWidth)continue;
            if(img.classList.contains("brand-logo"))img.remove();
            else if(img.parentElement?.classList.contains("thumb")){
                img.parentElement.classList.add("missing");
                img.parentElement.textContent="Photo unavailable";
            }else img.remove();
        }
        if(!isCurrent())throw Error("Preview closed");
        const {base,operations}=collectPdfDrawing(clone,doc);
        const bottom=Math.max(base.height,...operations.map(o=>o.y+o.h),1);
        // Choose page boundaries at block/row boundaries, preserving intact
        // text and item rows. Long indivisible content falls back to Print.
        const blocks=[];
        const addBlock=node=>{
            const r=node.getBoundingClientRect();
            blocks.push({top:r.top-base.top,bottom:r.bottom-base.top});
        };
        const table=clone.querySelector("table"), thead=table?.querySelector("thead");
        const headerRect=thead?.getBoundingClientRect();
        const header=headerRect?{top:headerRect.top-base.top,bottom:headerRect.bottom-base.top}:null;
        if(kind==="DELIVERY"&&!modern){
            for(const op of operations)if(op.h>0)blocks.push({top:op.y,bottom:op.y+op.h});
        }else for(const child of clone.children){
            if(child.classList.contains("pack-cut-guide"))continue;
            if(child===table){
                const rows=Array.from(table.querySelectorAll("tbody tr"));
                if(rows.length&&header){
                    blocks.push({top:header.top,bottom:rows[0].getBoundingClientRect().bottom-base.top});
                    rows.slice(1).forEach(addBlock);
                }else addBlock(table);
            }else addBlock(child);
        }
        const tableBottom=table?table.getBoundingClientRect().bottom-base.top:0;
        const images=[],annotationPages=[];
        const hoverNodes=modern?Array.from(clone.querySelectorAll("[data-pdf-tooltip]")).map(n=>{const r=n.getBoundingClientRect();return {x:r.left-base.left,y:r.top-base.top,w:r.width,h:r.height,text:n.dataset.pdfTooltip};}):[];
        for(let start=0;start<bottom-0.25;){
            if(!isCurrent()||images.length>=PDF_MAX_PAGES)throw Error("PDF preview unavailable or too long");
            const repeat=header&&start>=header.bottom-0.5&&start<tableBottom-0.5;
            const headerHeight=repeat?header.bottom-header.top:0;
            let end=Math.min(start+capacity-headerHeight,bottom);
            // Back up to the beginning of a block that would otherwise be cut.
            // Repeat until there are no overlapping blocks at the boundary.
            let crossing;
            while((crossing=blocks.find(b=>b.top<end-0.25&&b.bottom>end+0.25))){
                if(crossing.top<=start+0.25)throw Error("Document section too long for PDF page");
                end=crossing.top;
            }
            if(end<=start+0.25)throw Error("Unable to paginate document");
            const canvas=doc.createElement("canvas");
            canvas.width=PDF_LETTER.width*PDF_SCALE;canvas.height=PDF_LETTER.height*PDF_SCALE;
            try{
                const ctx=canvas.getContext("2d",{alpha:false});
                if(!ctx)throw Error("PDF canvas unavailable");
                ctx.scale(PDF_SCALE,PDF_SCALE);ctx.fillStyle="#fff";
                ctx.fillRect(0,0,PDF_LETTER.width,PDF_LETTER.height);
                const drawBand=(from,to,y)=>{
                    ctx.save();ctx.beginPath();ctx.rect(marginX,y,PDF_LETTER.width-2*marginX,to-from);ctx.clip();
                    ctx.translate(marginX,y-from);
                    for(const op of operations)if(op.y<to&&op.y+op.h>from)op.paint(ctx);
                    ctx.restore();
                };
                if(repeat)drawBand(header.top,header.bottom,marginTop);
                drawBand(start,end,marginTop+headerHeight);
                if(half){
                    ctx.strokeStyle="#aaa";ctx.lineWidth=.67;ctx.setLineDash([3,3]);ctx.beginPath();
                    ctx.moveTo(marginX,528);ctx.lineTo(PDF_LETTER.width-marginX,528);ctx.stroke();ctx.setLineDash([]);
                }
                const ann=[];
                for(const a of hoverNodes){
                    const top=Math.max(a.y,start),bottom=Math.min(a.y+a.h,end);
                    if(bottom<=top||a.w<=0)continue;
                    const x1=Math.max(0,marginX+a.x),x2=Math.min(PDF_LETTER.width,marginX+a.x+a.w);
                    const y1=marginTop+headerHeight+top-start,y2=marginTop+headerHeight+bottom-start;
                    if(x2>x1)ann.push({text:a.text,rect:[x1*.75,(PDF_LETTER.height-y2)*.75,x2*.75,(PDF_LETTER.height-y1)*.75]});
                }
                annotationPages.push(ann);
                images.push(await canvasJpeg(canvas));
            }finally{canvas.width=canvas.height=1;}
            start=end;
        }
        if(!isCurrent())throw Error("Preview closed");
        const blob=pdfBytesFromJpegs(images,annotationPages);
        const name={PICK:"Pick-List",PACK:"Packing-Slip",DELIVERY:"Delivery-Sheet"}[kind];
        return new doc.defaultView.File([blob],"CHAYNOVA-"+name+"-"+(modern?options.format+"-":"")+id+".pdf",{type:"application/pdf"});
    }finally{wrapper.remove();}
}

// Keep the PDF ready before the user taps Share. The native share invocation
// must run directly in the click handler to preserve transient activation.
export function installOrderPdfActions({popup,kind,id,isCurrent,shareButton,saveButton,feedback}){
    const doc=popup.document,nav=popup.navigator,urlAPI=popup.URL;
    let file=null,downloadURL=null,disposed=false,sharing=false;
    const current=()=>!disposed&&isCurrent();
    const report=message=>{if(current())feedback.textContent=message;};
    const refresh=()=>{
        shareButton.disabled=saveButton.disabled=!file||sharing||!current();
    };
    const download=()=>{
        if(!current()||!file)return;
        try{
            if(!downloadURL)downloadURL=urlAPI.createObjectURL(file);
            const link=doc.createElement("a");link.href=downloadURL;link.download=file.name;
            link.rel="noopener";doc.body.append(link);link.click();link.remove();
            report("PDF download requested. You can share the saved file from Files or Finder.");
        }catch{report("Unable to save PDF. Use Print and choose Save as PDF.");}
    };
    shareButton.addEventListener("click",()=>{
        if(!current()||!file||sharing)return;
        const payload={files:[file]};
        let supported=false;
        try{supported=typeof nav.share==="function"&&typeof nav.canShare==="function"&&nav.canShare(payload);}
        catch{/* fall back to local download */}
        if(!supported){download();return;}
        sharing=true;refresh();
        let result;
        try{result=nav.share(payload);}
        catch{sharing=false;refresh();report("Sharing unavailable. Use Save PDF or try Share again.");return;}
        Promise.resolve(result).then(
            ()=>report("Share sheet completed."),
            error=>report(error?.name==="AbortError"?"Sharing canceled.":"Unable to share. Use Save PDF or try Share again.")
        ).finally(()=>{sharing=false;if(current())refresh();});
    });
    saveButton.addEventListener("click",download);
    refresh();
    report("Preparing PDF for sharing…");
    // Defer work to allow the visible toolbar to be painted first.
    const timer=popup.setTimeout(async()=>{
        try{
            const prepared=await prepareOrderPdf(doc,kind,id,current);
            if(!current())return;
            file=prepared;refresh();report("PDF ready. Share or save a copy.");
        }catch{
            if(current()){refresh();report("PDF preparation unavailable. Use Print and choose Save as PDF.");}
        }
    },0);
    return ()=>{
        if(disposed)return;
        disposed=true;
        try{popup.clearTimeout(timer);}catch{/* popup may already be closed */}
        if(downloadURL)urlAPI.revokeObjectURL(downloadURL);
        downloadURL=null;file=null;refresh();
    };
}
