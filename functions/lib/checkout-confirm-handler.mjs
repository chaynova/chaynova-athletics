import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
const MAX_BYTES=8192;

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const TOKEN=/^[a-f0-9]{64}$/;

function response(status,body){
    return new Response(JSON.stringify(body),{
        status,
        headers:{
            "Content-Type":"application/json; charset=utf-8",
            "Cache-Control":"no-store",
            "X-Content-Type-Options":"nosniff"
        }
    });
}

function reject(status,error){
    return response(status,{
        status:"error",
        error,
        payment_allowed:false
    });
}

async function readBody(request){

    const contentType=request.headers
        .get("Content-Type")||"";

    if(contentType.split(";")[0].trim().toLowerCase()
        !=="application/json"){
        throw Error("Content type");
    }

    const length=request.headers.get("Content-Length");

    if(length!==null && (
        !/^\d+$/.test(length) ||
        Number(length)>MAX_BYTES
    )){
        throw Error("Body size");
    }

    if(!request.body)throw Error("Missing body");

    const reader=request.body.getReader();

    const decoder=new TextDecoder("utf-8",{
        fatal:true
    });

    let size=0;
    let body="";

    try{
        while(true){
            const {done,value}=await reader.read();

            if(done)break;

            size+=value.byteLength;

            if(size>MAX_BYTES){
                await reader.cancel();
                throw Error("Body size");
            }

            body+=decoder.decode(value,{
                stream:true
            });
        }

        body+=decoder.decode();

        return JSON.parse(body);

    }finally{
        reader.releaseLock();
    }
}

export function createCheckoutConfirmHandler({
    guard,
    readToken,
    resolveMode,
    validateInput,
    reserve,
    allowLiveSimulation=false
}){

    for(const fn of [
        guard,readToken,resolveMode,
        validateInput,reserve
    ]){
        if(typeof fn!=="function"){
            throw Error("Invalid confirmation dependency");
        }
    }

    return async function handle(context){

        const {request,env}=context;

        if(request.method!=="POST"){
            return reject(405,"Method not allowed");
        }

        if(request.headers.get("Origin")
            !==new URL(request.url).origin ||
            (request.headers.get("Sec-Fetch-Site") && request.headers.get("Sec-Fetch-Site")!=="same-origin")){
            return reject(403,"Request origin rejected");
        }

        try{

            const mode=await resolveMode(env);
            if(!paymentRuntimeAllowed(env,mode,{allowLiveSimulation})){
                return reject(503,"Checkout unavailable");
            }

            const access=await guard(env);

            if(
                access?.allowed!==true ||
                access?.state?.vip_soft_opening?.active!==true
            ){
                return reject(503,"Checkout unavailable");
            }

            const token=await readToken(request);

            if(
                typeof token!=="string" ||
                !TOKEN.test(token)
            ){
                return reject(401,"Authentication required");
            }

            const ip=request.headers
                .get("CF-Connecting-IP");

            if(
                !ip || ip.length>64 ||
                typeof env.CHECKOUT_RATE_LIMITER?.limit
                    !=="function"
            ){
                return reject(503,"Checkout unavailable");
            }

            const limit=await env.CHECKOUT_RATE_LIMITER
                .limit({key:ip});

            if(limit?.success!==true){
                return reject(429,"Please try again later");
            }

            let input;

            try{
                input=await readBody(request);
                validateInput(input);
            }catch{
                return reject(400,"Invalid checkout confirmation");
            }

            const result=await reserve(
                env.CHAYNOVA_DB,
                env,
                token,
                input
            );

            if(
                !result ||
                typeof result.id!=="string" ||
                !UUID.test(result.id) ||
                !Number.isSafeInteger(result.total_cents) ||
                result.total_cents<=0 ||
                result.payment_enabled!==false ||
                !["CREATING","OPEN"].includes(
                    result.payment_status
                )
            ){
                return reject(503,"Checkout unavailable");
            }

            return response(200,{
                status:"reservation_ready",
                mode,
                order_id:result.id,
                quote_id:input.quote_id,
                request_key:input.request_key,
                total_cents:result.total_cents,
                currency:"usd",
                payment_status:result.payment_status,
                final_sale:true,
                payment_allowed:false
            });

        }catch{
            return reject(503,"Checkout unavailable");
        }
    };
}
