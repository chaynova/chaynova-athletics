import {validateRecoveryResponse,validateResumeResponse} from "./checkout-recovery-contract.mjs";
import {takePhase1RateLimit} from "./phase1-rate-limit.mjs";
import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {resolvePaymentMode} from "./payment-mode.mjs";
const UUID=
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const STATES=new Set([
    "UNRESOLVED",
    "SESSION_REQUIRED",
    "MANUAL_REVIEW",
    "PAYMENT_COMPLETED",
    "RELEASE_RECORDED",
    "PAYMENT_PROTECTED",
    "PAYMENT_PENDING",
    "EXISTING_CHECKOUT"
]);

function reply(body,status=200){
    return new Response(JSON.stringify(body),{
        status,
        headers:{
            "Content-Type":"application/json; charset=utf-8",
            "Cache-Control":"no-store, private",
            "X-Content-Type-Options":"nosniff",
            "Referrer-Policy":"no-referrer",
            "Vary":"Cookie, Origin"
        }
    });
}

function locked(state="UNAVAILABLE",mode="TEST"){
    return {
        status:"success",
        mode,
        state,
        checkout_locked:true,
        unlock_allowed:false,
        replacement_payment_allowed:false,
        capture_allowed:false,
        fulfillment_allowed:false
    };
}

export function createCheckoutRecoveryHandler({
    readToken,
    recoverStatus,
    recoverExpired,
    allowLiveSimulation=false
}={}){

    if(typeof readToken!=="function" ||
       typeof recoverStatus!=="function"){
        throw Error("Invalid recovery configuration");
    }

    return async function handler(context){

        const {request,env}=context;

        if(request.method!=="POST"){
            return reply(locked(),405);
        }

        try{
            const origin=request.headers.get("Origin");

            if(origin!==new URL(request.url).origin){
                return reply(locked(),403);
            }

            const site=request.headers.get(
                "Sec-Fetch-Site"
            );

            if(site && site!=="same-origin"){
                return reply(locked(),403);
            }

            const mode=resolvePaymentMode(env);
            if(
                !paymentRuntimeAllowed(env,mode,{allowLiveSimulation})
            ){
                return reply(locked(),503);
            }

            const ip = request.headers.get("CF-Connecting-IP");
            const limit = await takePhase1RateLimit(env, "recovery", ip);

            if(limit?.success!==true){
                return reply(locked(),429);
            }

            const token=readToken(request);

            if(typeof token!=="string" ||
               !/^[a-f0-9]{64}$/.test(token)){
                return reply(locked("SESSION_REQUIRED",mode),401);
            }

            const contentType=request.headers.get(
                "Content-Type"
            )||"";

            if(contentType.split(";")[0]
                .trim().toLowerCase()
                !=="application/json"){
                return reply(locked(),415);
            }

            if(!request.body){
                return reply(locked(),400);
            }

            const reader=request.body.getReader();
            const chunks=[];
            let size=0;

            while(true){
                const {done,value}=await reader.read();

                if(done) break;

                size+=value.byteLength;

                if(size>1024){
                    await reader.cancel();
                    return reply(locked(),413);
                }

                chunks.push(value);
            }

            const bytes=new Uint8Array(size);
            let offset=0;

            for(const chunk of chunks){
                bytes.set(chunk,offset);
                offset+=chunk.byteLength;
            }

            let body;

            try{
                body=JSON.parse(
                    new TextDecoder("utf-8",{
                        fatal:true
                    }).decode(bytes)
                );
            }catch{
                return reply(locked(),400);
            }

            if(
                !body ||
                typeof body!=="object" ||
                Array.isArray(body) ||
                ![1,2].includes(Object.keys(body).length) ||
                Object.keys(body).some(k=>k!=="request_key" && k!=="recovery_code") ||
                (Object.hasOwn(body,"recovery_code") &&
                    (typeof recoverExpired!=="function" || typeof body.recovery_code!=="string" ||
                     !/^[a-f0-9]{64}$/.test(body.recovery_code))) ||
                typeof body.request_key!=="string" ||
                !UUID.test(body.request_key)
            ){
                return reply(locked(),400);
            }

            const result=Object.hasOwn(body,"recovery_code")
                ? await recoverExpired(env.CHAYNOVA_DB,env,token,body.request_key,body.recovery_code)
                : await recoverStatus(env.CHAYNOVA_DB,env,token,body.request_key);

            if(result?.state==="EXISTING_CHECKOUT_RESUMABLE"){
                if(Object.hasOwn(body,"recovery_code") ||
                   !validateResumeResponse(result,mode,body.request_key)){
                    return reply(locked(),503);
                }
                return reply({
                    ...locked(result.state,mode),
                    request_key:body.request_key,
                    checkout_url:result.checkout_url,
                    expires_at:result.expires_at
                });
            }

            if(result?.state==="RESTART_AUTHORIZED"){
                if(!validateRecoveryResponse(
                    result,mode,body.request_key
                )){
                    return reply(locked(),503);
                }

                return reply({
                    status:"success",
                    mode,
                    state:"RESTART_AUTHORIZED",
                    request_key:body.request_key,
                    checkout_locked:false,
                    unlock_allowed:true,
                    replacement_payment_allowed:false,
                    capture_allowed:false,
                    fulfillment_allowed:false
                });
            }

            if(
                result?.status!=="success" ||
                result.mode!==mode ||
                !STATES.has(result.state) ||
                result.checkout_locked!==true ||
                result.unlock_allowed!==false ||
                result.replacement_payment_allowed!==false ||
                result.capture_allowed!==false ||
                result.fulfillment_allowed!==false
            ){
                return reply(locked(),503);
            }

            // Return only explicitly approved fields.
            return reply(locked(result.state,mode));

        }catch{
            return reply(locked(),503);
        }
    };
}
