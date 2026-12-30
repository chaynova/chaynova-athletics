import {createResendTransport,emailConfiguration,notificationKey} from "./resend-order-email.mjs";

const TYPE="CUSTOMER_TRACKING";
const VALID_ID=/^[A-Za-z0-9_-]{1,128}$/;
const HASH=/^[0-9a-f]{64}$/;
const EMAIL=/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const ELIGIBLE=new Set(["PENDING","PROCESSING","SHIPPED","DELIVERED"]);
const LINKS={
    USPS:"https://tools.usps.com/go/TrackConfirmAction?tLabels=",
    UPS:"https://www.ups.com/track?tracknum=",
    FEDEX:"https://www.fedex.com/fedextrack/?trknbr="
};
const LABELS={USPS:"USPS",UPS:"UPS",FEDEX:"FedEx"};

// Match the existing Phase 1 fulfillment classifications. A personal-delivery
// placeholder, unrecognized service or invalid tracking value is never mail-eligible.
export function resolveTracking(order){
    if(!order || !ELIGIBLE.has(order.status) || typeof order.tracking_number!=="string")return null;
    const ref=order.tracking_number;
    if(order.delivery_method==="USPS" && order.service==="MANUAL_USPS" &&
       /^[A-Z0-9]{10,40}$/.test(ref) && /[0-9]/.test(ref)){
        return {carrier:"USPS",number:ref};
    }
    if(order.delivery_method==="CHAYNOVA" && order.service==="MANUAL_DIRECT"){
        const match=/^(UPS|FEDEX) ([A-Z0-9]+)$/.exec(ref);
        if(match && (match[1]==="UPS"?/^1Z[A-Z0-9]{16}$/.test(match[2]):/^[0-9]{12,22}$/.test(match[2]))){
            return {carrier:match[1],number:match[2]};
        }
    }
    return null;
}
function validEmail(v){
    return typeof v==="string" && v.length<=254 && EMAIL.test(v) && !/[\x00-\x1f\x7f]/.test(v);
}
function buildMessage(order,tracking){
    const label=LABELS[tracking.carrier];
    return {
        mode:"LIVE",orderId:order.order_id,type:TYPE,to:order.customer_email,
        subject:"CHAYNOVA ATHLETICS – Your "+label+" Tracking Information",
        text:[
            "Hello,",
            "",
            "Thank you for shopping with CHAYNOVA ATHLETICS!",
            "",
            "Tracking information is available for your order.",
            "",
            "Order number: "+order.order_id,
            "Shipping carrier: "+label,
            "Tracking number: "+tracking.number,
            "",
            "Track your package:",
            LINKS[tracking.carrier]+encodeURIComponent(tracking.number),
            "",
            "Please allow time for the carrier to update tracking. A tracking number alone does not confirm carrier pickup.",
            "",
            "Thank you for supporting CHAYNOVA ATHLETICS!",
            "",
            "CHAYNOVA ATHLETICS",
            "https://chaynova.com"
        ].join("\n")
    };
}
async function fingerprint(order,message,config){
    const data=JSON.stringify([
        order.order_id,order.status,order.delivery_method,order.service,order.tracking_number,
        message.to,message.subject,message.text,config.mode,config.from,config.replyTo
    ]);
    const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(data));
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
}
async function load(db,id){
    return db.prepare(`
        SELECT f.order_id,f.status,f.delivery_method,f.service,f.tracking_number,
               u.customer_email,c.livemode,e.mode AS payment_mode,
               n.status AS notification_status,n.created_at AS claimed_at,
               n.sent_at,n.carrier AS sent_carrier,n.provider_message_id
          FROM order_fulfillment f
          JOIN completed_orders c ON c.order_id=f.order_id
          JOIN payment_environment e ON e.id=1
          LEFT JOIN local_order_customers u ON u.order_id=f.order_id
          LEFT JOIN tracking_email_notifications n ON n.order_id=f.order_id
         WHERE f.order_id=?
    `).bind(id).first();
}
function result(id,state,details={}){
    return {status:"success",order_id:id,notification_status:state,...details};
}
function history(order,id,now){
    if(order?.notification_status==="SENT"){
        return result(id,"SENT",{carrier:order.sent_carrier,sent_at:order.sent_at,provider_message_id:order.provider_message_id});
    }
    if(order?.notification_status==="SENDING"){
        return result(id,now<order.claimed_at+60?"SENDING":"REVIEW_REQUIRED");
    }
    if(order?.notification_status==="REVIEW_REQUIRED")return result(id,"REVIEW_REQUIRED");
    if(order?.notification_status!=null)throw Error("Unknown tracking notification status");
    return null;
}
async function change(db,sql,args){
    const r=await db.prepare(sql).bind(...args).run();
    if(r?.success!==true || ![0,1].includes(r.meta?.changes))throw Error("Unconfirmed tracking notification write");
    return r.meta.changes===1;
}

export function createTrackingEmailHandler({
    authorizeAdmin,request,now=()=>Math.floor(Date.now()/1000)
}={}){
    if(typeof authorizeAdmin!=="function" || typeof request!=="function"){
        throw Error("Explicit authorization and transport required");
    }
    const send=createResendTransport({request});
    return async function handle(context,command){
        if(await authorizeAdmin(context)!==true)throw Error("Unauthorized");
        if(typeof command!=="string" || command.length>300)throw Error("Invalid tracking email command");
        const [prefix,action,id,hash,...extra]=command.split("/");
        if(prefix!=="TRACKING-MAIL" || !["INFO","SEND"].includes(action) ||
           !VALID_ID.test(id||"") || extra.length ||
           (action==="INFO"?hash!==undefined:!HASH.test(hash||""))){
            throw Error("Invalid tracking email command");
        }
        const env=context.env,db=env.CHAYNOVA_DB;
        const order=await load(db,id);
        if(!order)return result(id,"NOT_FOUND");
        // Never display customer details for a test order or send to a real customer
        // in TEST, or when the active payment and email environments disagree.
        if(order.livemode!==1 || order.payment_mode!=="LIVE" || env.EMAIL_MODE!=="LIVE"){
            return result(id,"ENVIRONMENT_BLOCKED");
        }
        const existing=history(order,id,now());
        if(existing)return existing;
        const tracking=resolveTracking(order);
        if(!tracking)return result(id,"NO_TRACKING");
        if(!validEmail(order.customer_email))return result(id,"NO_CUSTOMER_EMAIL");

        let config;
        try{config=emailConfiguration(env);}catch{return result(id,"EMAIL_DISABLED");}
        notificationKey(id,TYPE,config.mode);
        const message=buildMessage(order,tracking);
        const currentHash=await fingerprint(order,message,config);
        if(action==="INFO"){
            return result(id,"READY",{carrier:tracking.carrier,tracking_number:tracking.number,
                recipient:message.to,subject:message.subject,text:message.text,preview_hash:currentHash});
        }
        if(hash!==currentHash)return result(id,"PREVIEW_CHANGED");

        // One durable claim per completed order. The recipient, tracking and status
        // must still match the reviewed preview in the same atomic INSERT.
        // Never call the provider if the claim outcome is uncertain.
        const claimedAt=now(),token=crypto.randomUUID();
        const claimed=await change(db,`
            INSERT INTO tracking_email_notifications
                (order_id,carrier,preview_hash,claim_token,status,created_at,updated_at)
            SELECT f.order_id,?,?,?,'SENDING',?,?
              FROM order_fulfillment f
              JOIN completed_orders c ON c.order_id=f.order_id
              JOIN payment_environment e ON e.id=1
              JOIN local_order_customers u ON u.order_id=f.order_id
             WHERE f.order_id=? AND c.livemode=1 AND e.mode='LIVE'
               AND f.status=? AND f.delivery_method=? AND f.service=?
               AND f.tracking_number=? AND u.customer_email=?
            ON CONFLICT(order_id) DO NOTHING
        `,[tracking.carrier,currentHash,token,claimedAt,claimedAt,
            id,order.status,order.delivery_method,order.service,order.tracking_number,order.customer_email]);
        if(!claimed){
            const latest=await load(db,id);
            return history(latest,id,now())||result(id,"PREVIEW_CHANGED");
        }

        // No automatic resend/retry, even after a timeout, lost acknowledgement,
        // interrupted worker, or a provider idempotency-key expiration.
        let accepted=null;
        try{
            const response=await send(env,message);
            if(response?.status==="ACCEPTED")accepted=response.provider_message_id;
        }catch{/* An uncertain outcome must be reviewed, not retried. */}
        const updatedAt=Math.max(claimedAt,now());
        try{
            const finished=await change(db,`
                UPDATE tracking_email_notifications
                   SET status=?,provider_message_id=?,sent_at=?,updated_at=?
                 WHERE order_id=? AND claim_token=? AND status='SENDING'
            `,[accepted?"SENT":"REVIEW_REQUIRED",accepted,accepted?updatedAt:null,updatedAt,id,token]);
            if(!finished)return result(id,"REVIEW_REQUIRED");
        }catch{
            // The claim remains durable. INFO reports a stale claim as REVIEW_REQUIRED.
            return result(id,"REVIEW_REQUIRED");
        }
        return accepted?result(id,"SENT",{carrier:tracking.carrier,sent_at:updatedAt,provider_message_id:accepted}):
            result(id,"REVIEW_REQUIRED");
    };
}
