
export const EMAIL_LIVE_READY=true;

const TYPES=new Set([
    "CUSTOMER_CONFIRMATION",
    "ADMIN_NEW_ORDER",
    "CUSTOMER_TRACKING"
]);

function validEmail(value){
    return typeof value==="string" &&
        value.length<=254 &&
        /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value) &&
        !/[\x00-\x1f\x7f]/.test(value);
}

export function notificationKey(orderId,type,mode){

    if(typeof orderId!=="string" ||
       !/^[A-Za-z0-9_-]{1,128}$/.test(orderId) ||
       !TYPES.has(type) ||
       !["TEST","LIVE"].includes(mode)){
        throw Error("Invalid notification identity");
    }

    return "chaynova/"+mode+"/"+orderId+"/"+type;
}

export function emailConfiguration(env){

    const mode=env.EMAIL_MODE||"TEST";

    if(!["TEST","LIVE"].includes(mode)){
        throw Error("Invalid email mode");
    }

    if(mode==="LIVE" && !EMAIL_LIVE_READY){
        throw Error("LIVE email transport locked");
    }

    if(env.EMAIL_SEND_ENABLED!=="true"){
        throw Error("Email transport disabled");
    }

    const apiKey=env.RESEND_API_KEY;

    if(typeof apiKey!=="string" ||
       !/^re_[A-Za-z0-9_-]{16,}$/.test(apiKey)){
        throw Error("Email provider secret unavailable");
    }

    const from=env.EMAIL_FROM;
    const replyTo=env.EMAIL_REPLY_TO;
    const admin=env.EMAIL_ADMIN_TO;
    const testTo=env.EMAIL_TEST_TO;

    if(!validEmail(from) ||
       !from.toLowerCase().endsWith("@chaynova.com") ||
       !validEmail(replyTo) ||
       !replyTo.toLowerCase().endsWith("@chaynova.com") ||
       !validEmail(admin)){
        throw Error("Invalid email configuration");
    }

    if(mode==="TEST" && !validEmail(testTo)){
        throw Error("TEST recipient required");
    }

    return {
        mode,apiKey,from,replyTo,admin,testTo
    };
}

export function createResendTransport({
    request
}={}){

    if(typeof request!=="function"){
        throw Error("Explicit email transport required");
    }

    return async function send(env,message){

        const config=emailConfiguration(env);

        if(!message ||
           message.mode!==config.mode ||
           !TYPES.has(message.type)){
            throw Error("Email environment mismatch");
        }

        const key=notificationKey(
            message.orderId,
            message.type,
            message.mode
        );

        const intendedRecipient=
            message.type==="ADMIN_NEW_ORDER"
                ? config.admin
                : message.to;

        if(!validEmail(intendedRecipient)){
            throw Error("Invalid notification recipient");
        }

        if(typeof message.subject!=="string" ||
           message.subject.length<1 ||
           message.subject.length>160 ||
           /[\x00-\x1f\x7f]/.test(message.subject) ||
           typeof message.text!=="string" ||
           message.text.length<1 ||
           message.text.length>20000){
            throw Error("Invalid email content");
        }

        const isTest=config.mode==="TEST";

        const payload={
            from:config.from,

            to:[
                isTest
                    ? config.testTo
                    : intendedRecipient
            ],

            reply_to:config.replyTo,

            subject:isTest
                ? "[TEST] CHAYNOVA notification"
                : message.subject,

            text:isTest
                ? "Synthetic CHAYNOVA notification test."
                : message.text
        };

        let response;
        const started=Date.now();

        try{
            response=await request(
                "https://api.resend.com/emails",
                {
                    method:"POST",
                    redirect:"manual",
                    signal:AbortSignal.timeout(15000),

                    headers:{
                        "Authorization":
                            "Bearer "+config.apiKey,

                        "Content-Type":
                            "application/json",

                        "Idempotency-Key":key
                    },

                    body:JSON.stringify(payload)
                }
            );
        }catch(error){
            return {
                status:"REVIEW_REQUIRED",
                reason:"PROVIDER_OUTCOME_UNKNOWN",
                failure_stage:"REQUEST",
                failure_class:error?.name==="TimeoutError"
                    ? "TIMEOUT"
                    : "TRANSPORT_ERROR",
                elapsed_ms:Date.now()-started
            };
        }

        if(!response ||
           typeof response.status!=="number"){
            return {
                status:"REVIEW_REQUIRED",
                reason:"INVALID_PROVIDER_RESPONSE"
            };
        }

        if(response.status<200 ||
           response.status>=300){

            return {
                status:"REVIEW_REQUIRED",
                reason:"PROVIDER_REQUEST_UNCONFIRMED",
                http_status:response.status,
                failure_stage:"HTTP_RESPONSE",
                elapsed_ms:Date.now()-started
            };
        }

        let body;

        try{
            body=await response.json();
        }catch{
            return {
                status:"REVIEW_REQUIRED",
                reason:"INVALID_PROVIDER_RESPONSE"
            };
        }

        if(typeof body?.id!=="string" ||
           !/^[A-Za-z0-9_-]{1,128}$/.test(body.id)){
            return {
                status:"REVIEW_REQUIRED",
                reason:"PROVIDER_ID_UNAVAILABLE"
            };
        }

        return {
            status:"ACCEPTED",
            provider_message_id:body.id
        };
    };
}
