import {
    emailConfiguration,
    createResendTransport,
    notificationKey
} from "./resend-order-email.mjs";

import {
    createNotificationStore
} from "./order-notification-store.mjs";

import {
    buildOrderEmail
} from "./order-notification-processor.mjs";

const ORDER_ID=
    "1d1c02fc-db7a-4e94-9955-21d1b453079a";

const TYPES=[
    "CUSTOMER_CONFIRMATION",
    "ADMIN_NEW_ORDER"
];

export async function recoverApprovedEmail(
    env,
    type,
    {request}={}
){

    if(env.EMAIL_RECOVERY_ENABLED!=="true"){
        return {
            status:"BLOCKED",
            reason:"DISABLED"
        };
    }

    const expiry=Number(
        env.EMAIL_RECOVERY_EXPIRES_AT
    );

    const authorized=()=>{
        const current=Date.now();

        return Number.isSafeInteger(expiry) &&
            expiry>current &&
            expiry-current<=900000;
    };

    if(!authorized()){
        return {
            status:"BLOCKED",
            reason:"INVALID_EXPIRATION"
        };
    }

    if(!TYPES.includes(type) ||
       env.EMAIL_MODE!=="LIVE" ||
       typeof request!=="function"){
        return {
            status:"BLOCKED",
            reason:"INVALID_SCOPE"
        };
    }

    const config=emailConfiguration(env);

    const store=createNotificationStore(
        env.CHAYNOVA_DB,
        config.mode
    );

    const order=await store.load(
        ORDER_ID,type
    );

    if(!order ||
       order.order_id!==ORDER_ID ||
       order.notification_type!==type ||
       order.payment_mode!=="LIVE" ||
       order.status!=="REVIEW_REQUIRED" ||
       order.attempts!==1){

        return {
            status:"BLOCKED",
            reason:"NOT_ELIGIBLE"
        };
    }

    const message=buildOrderEmail(
        order,type,"LIVE"
    );

    const recipient=
        type==="CUSTOMER_CONFIRMATION"
            ? message.to
            : config.admin;

    if(typeof recipient!=="string" ||
       recipient.length>254 ||
       !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(recipient) ||
       /[\x00-\x1f\x7f]/.test(recipient)){

        return {
            status:"BLOCKED",
            reason:"INVALID_RECIPIENT"
        };
    }

    const originalKey=notificationKey(
        ORDER_ID,type,"LIVE"
    );

    const send=createResendTransport({
        request:async(url,options)=>{

            if(!authorized()){
                throw Error("Recovery authorization expired");
            }

            if(url!=="https://api.resend.com/emails" ||
               options.method!=="POST" ||
               options.headers["Idempotency-Key"]!==originalKey){

                throw Error("Recovery transport rejected");
            }

            const payload=JSON.parse(options.body);

            if(payload.from!==config.from ||
               !Array.isArray(payload.to) ||
               payload.to.length!==1 ||
               payload.to[0]!==recipient){

                throw Error("Recovery recipient mismatch");
            }

            // Retain the original sender representation
            // and original notification idempotency key.

            payload.from=
                "CHAYNOVA ATHLETICS <"+
                config.from+">";

            return request(url,{
                ...options,
                body:JSON.stringify(payload)
            });
        }
    });

    if(!authorized()){
        return {
            status:"BLOCKED",
            reason:"EXPIRED"
        };
    }

    const claimToken=crypto.randomUUID();
    const now=Math.floor(Date.now()/1000);

    const claimed=await store.claimApprovedRecovery({
        orderId:ORDER_ID,
        type,
        claimToken,
        now,
        leaseExpiresAt:now+60
    });

    if(!claimed){
        return {
            status:"BLOCKED",
            reason:"CLAIM_CONFLICT"
        };
    }

    let result;

    try{
        result=await send(env,message);
    }catch{
        result={status:"REVIEW_REQUIRED"};
    }

    const accepted=
        result?.status==="ACCEPTED" &&
        typeof result.provider_message_id==="string" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(
            result.provider_message_id
        );

    const status=accepted
        ? "SENT"
        : "REVIEW_REQUIRED";

    try{
        const finished=await store.finish({
            orderId:ORDER_ID,
            type,
            claimToken,
            status,
            providerMessageId:accepted
                ? result.provider_message_id
                : null,
            now:Math.floor(Date.now()/1000)
        });

        if(!finished){
            return {
                status:"REVIEW_REQUIRED",
                reason:"FINAL_WRITE_UNCONFIRMED"
            };
        }

    }catch{
        return {
            status:"REVIEW_REQUIRED",
            reason:"FINAL_WRITE_UNCONFIRMED"
        };
    }

    return {
        status,
        notification_type:type
    };
}
