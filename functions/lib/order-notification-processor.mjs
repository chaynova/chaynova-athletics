
import {
    emailConfiguration,
    notificationKey
} from "./resend-order-email.mjs";

export const NOTIFICATION_PROCESSOR_READY=true;

const TYPES=new Set([
    "CUSTOMER_CONFIRMATION",
    "ADMIN_NEW_ORDER"
]);

function reportNotificationFailure(type,result){
    try{
        const reasons=new Set([
            "PROVIDER_OUTCOME_UNKNOWN",
            "INVALID_PROVIDER_RESPONSE",
            "PROVIDER_REQUEST_UNCONFIRMED",
            "PROVIDER_ID_UNAVAILABLE",
            "TRANSPORT_EXCEPTION"
        ]);

        const stages=new Set([
            "REQUEST",
            "HTTP_RESPONSE"
        ]);

        const classes=new Set([
            "TIMEOUT",
            "TRANSPORT_ERROR"
        ]);

        const entry={
            event:"CHAYNOVA_NOTIFICATION_FAILURE",
            notification_type:TYPES.has(type)
                ? type : "UNKNOWN",
            reason:reasons.has(result?.reason)
                ? result.reason : "UNCLASSIFIED"
        };

        if(stages.has(result?.failure_stage)){
            entry.failure_stage=result.failure_stage;
        }

        if(classes.has(result?.failure_class)){
            entry.failure_class=result.failure_class;
        }

        if(Number.isInteger(result?.http_status) &&
           result.http_status>=100 &&
           result.http_status<=599){
            entry.http_status=result.http_status;
        }

        if(Number.isSafeInteger(result?.elapsed_ms) &&
           result.elapsed_ms>=0 &&
           result.elapsed_ms<=60000){
            entry.elapsed_ms=result.elapsed_ms;
        }

        console.warn(JSON.stringify(entry));
    }catch{
        // Logging must never interrupt notification processing.
    }
}

export function buildOrderEmail(order,type,mode){

    if(!order ||
       !TYPES.has(type) ||
       !["TEST","LIVE"].includes(mode)){
        throw Error("Invalid order notification");
    }

    notificationKey(order.order_id,type,mode);

    if(!Number.isSafeInteger(order.total_cents) ||
       order.total_cents<0){
        throw Error("Invalid completed order total");
    }

    const total=new Intl.NumberFormat(
        "en-US",
        {style:"currency",currency:"USD"}
    ).format(order.total_cents/100);

    const customer=type==="CUSTOMER_CONFIRMATION";

    const lines=customer ? [
        "Thank you for shopping with CHAYNOVA ATHLETICS.",
        "",
        "Your payment has been confirmed.",
        "Order: "+order.order_id,
        "Total paid: "+total,
        "Delivery: FREE",
        "",
        "CHAYNOVA will arrange your delivery.",
        "ALL SALES FINAL, except as required by law or approved exceptions.",
        "",
        "Questions? support@chaynova.com",
        "Performance. Comfort. Everyday Athletics."
    ] : [
        "CHAYNOVA ATHLETICS — New paid order",
        "",
        "Order: "+order.order_id,
        "Total paid: "+total,
        "Customer delivery charge: FREE",
        "",
        "Open the administrator dashboard to review",
        "the order and arrange fulfillment.",
        "",
        "Performance. Comfort. Everyday Athletics."
    ];

    return {
        mode,
        orderId:order.order_id,
        type,
        to:customer ? order.customer_email : undefined,
        subject:customer
            ? "CHAYNOVA Order Confirmation"
            : "CHAYNOVA New Paid Order",
        text:lines.join("\n")
    };
}

export function createNotificationProcessor({
    store,
    send,
    now=()=>Math.floor(Date.now()/1000),
    token=()=>crypto.randomUUID()
}={}){

    for(const name of [
        "load","claim","finish","expire"
    ]){
        if(typeof store?.[name]!=="function"){
            throw Error("Notification store unavailable");
        }
    }

    if(typeof send!=="function"){
        throw Error("Email transport unavailable");
    }

    return async function process(env,orderId,type){

        const config=emailConfiguration(env);

        notificationKey(
            orderId,type,config.mode
        );

        const order=await store.load(orderId,type);

        if(!order){
            return {status:"NOT_FOUND"};
        }

        if(order.order_id!==orderId ||
           order.notification_type!==type){
            throw Error("Notification identity mismatch");
        }

        if(order.payment_mode!==config.mode){
            throw Error("Payment and email environment mismatch");
        }

        if(order.status==="SENDING"){

            if(order.lease_expires_at<=now()){
                const changed=await store.expire({
                    orderId,type,
                    claimToken:order.claim_token,
                    now:now()
                });

                return {
                    status:changed
                        ? "REVIEW_REQUIRED"
                        : "CLAIM_CONFLICT"
                };
            }

            return {status:"BUSY"};
        }

        if(order.status!=="PENDING"){
            return {status:order.status};
        }

        const message=buildOrderEmail(
            order,type,config.mode
        );

        const claimToken=token();
        const timestamp=now();

        const claimed=await store.claim({
            orderId,type,claimToken,
            now:timestamp,
            leaseExpiresAt:timestamp+60
        });

        if(!claimed){
            return {status:"CLAIM_CONFLICT"};
        }

        let result;

        try{
            result=await send(env,message);
        }catch{
            result={
                status:"REVIEW_REQUIRED",
                reason:"TRANSPORT_EXCEPTION"
            };
        }

        const accepted=
            result?.status==="ACCEPTED" &&
            typeof result.provider_message_id==="string" &&
            /^[A-Za-z0-9_-]{1,128}$/.test(
                result.provider_message_id
            );

        const finalStatus=accepted
            ? "SENT"
            : "REVIEW_REQUIRED";

        if(!accepted){
            reportNotificationFailure(type,result);
        }

        const finished=await store.finish({
            orderId,type,claimToken,
            status:finalStatus,
            providerMessageId:accepted
                ? result.provider_message_id
                : null,
            now:now()
        });

        if(!finished){
            return {status:"REVIEW_REQUIRED"};
        }

        return {status:finalStatus};
    };
}
