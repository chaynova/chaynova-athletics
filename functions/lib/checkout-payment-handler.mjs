import {paymentRuntimeAllowed,checkoutHandoffContract} from "./payment-runtime.mjs";
const HASH=/^[a-f0-9]{64}$/;
const MAX_BODY=8192;

function response(status,body){
    return new Response(JSON.stringify(body),{
        status,
        headers:{
            "Content-Type":"application/json; charset=utf-8",
            "Cache-Control":"no-store",
            "X-Content-Type-Options":"nosniff",
            "Referrer-Policy":"no-referrer"
        }
    });
}

async function readBody(request){

    const type=request.headers.get("Content-Type")||"";

    if(type.split(";")[0].trim().toLowerCase()
        !=="application/json"){
        throw Error("Invalid content type");
    }

    const length=request.headers.get("Content-Length");

    if(length!==null &&
        (!/^\d+$/.test(length) ||
        Number(length)>MAX_BODY)){
        throw Error("Invalid body length");
    }

    if(!request.body){
        throw Error("Missing body");
    }

    const reader=request.body.getReader();
    const chunks=[];
    let size=0;

    try{
        while(true){

            const {done,value}=await reader.read();

            if(done) break;

            size+=value.byteLength;

            if(size>MAX_BODY){
                await reader.cancel();
                throw Error("Body too large");
            }

            chunks.push(value);
        }
    }finally{
        reader.releaseLock();
    }

    const bytes=new Uint8Array(size);
    let offset=0;

    for(const chunk of chunks){
        bytes.set(chunk,offset);
        offset+=chunk.byteLength;
    }

    return JSON.parse(
        new TextDecoder("utf-8",{fatal:true})
            .decode(bytes)
    );
}

export function createCheckoutPaymentHandler({
    guard,
    readToken,
    resolveMode,
    validateInput,
    authorize,
    handoff,
    allowLiveSimulation=false
}){

    if(![
        guard,readToken,resolveMode,
        validateInput,authorize,handoff
    ].every(fn=>typeof fn==="function")){
        throw Error("Missing payment dependencies");
    }

    return async function handler(context){

        const {request,env}=context;

        const unavailable=()=>response(503,{
            status:"error",
            message:"Payment unavailable"
        });

        if(request.method!=="POST"){
            return response(405,{
                status:"error",
                message:"Method not allowed"
            });
        }

        try{

            const origin=request.headers.get("Origin");

            if(!origin ||
                origin!==new URL(request.url).origin ||
                (request.headers.get("Sec-Fetch-Site") && request.headers.get("Sec-Fetch-Site")!=="same-origin")){
                return response(403,{
                    status:"error",
                    message:"Request not authorized"
                });
            }

            const mode=await resolveMode(env);
            if(
                !paymentRuntimeAllowed(env,mode,{allowLiveSimulation})
            ){
                return unavailable();
            }

            const access=await guard(context);

            if(
                access?.allowed!==true ||
                access?.state?.vip_soft_opening?.active
                    !==true
            ){
                return unavailable();
            }

            const token=await readToken(request);

            if(typeof token!=="string" ||
                !HASH.test(token)){
                return response(401,{
                    status:"error",
                    message:"Customer session required"
                });
            }

            const ip=request.headers.get(
                "CF-Connecting-IP"
            );

            if(
                !ip ||
                ip.length>64 ||
                !env.CHECKOUT_RATE_LIMITER ||
                typeof env.CHECKOUT_RATE_LIMITER.limit
                    !=="function"
            ){
                return unavailable();
            }

            const rate=await env.CHECKOUT_RATE_LIMITER
                .limit({key:ip});

            if(rate?.success!==true){
                return response(429,{
                    status:"error",
                    message:"Too many requests"
                });
            }

            let input;

            try{
                input=validateInput(
                    await readBody(request)
                );
            }catch{
                return response(400,{
                    status:"error",
                    message:"Invalid payment request"
                });
            }

            const authorized=await authorize(
                env.CHAYNOVA_DB,
                env,token,input
            );

            if(
                !authorized ||
                authorized.order_id!==input.order_id ||
                typeof authorized.owner!=="string" ||
                !authorized.owner ||
                typeof authorized.request_hash!=="string" ||
                !HASH.test(authorized.request_hash)
            ){
                return unavailable();
            }

            const result=await handoff(
                env.CHAYNOVA_DB,
                env,
                authorized
            );

            const contract=checkoutHandoffContract(mode,env);
            if(
                !result ||
                result.status!==contract.status ||
                result.mode!==mode ||
                result.order_id!==input.order_id ||
                result.payment_enabled!==contract.payment_enabled ||
                typeof result.checkout_url!=="string" ||
                !Number.isSafeInteger(result.expires_at) ||
                result.expires_at<=Math.floor(Date.now()/1000)
            ){
                return unavailable();
            }

            const url=new URL(result.checkout_url);

            if(
                url.protocol!=="https:" ||
                url.hostname!=="checkout.stripe.com" ||
                url.username ||
                url.password ||
                url.port
            ){
                return unavailable();
            }

            return response(200,{
                ...contract,
                mode,
                order_id:result.order_id,
                checkout_url:result.checkout_url,
                expires_at:result.expires_at
            });

        }catch{
            return unavailable();
        }
    };
}
