import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {resolvePaymentMode} from "./payment-mode.mjs";
function reply(body,status=200){
    return new Response(JSON.stringify(body),{
        status,
        headers:{
            "Content-Type":"application/json; charset=utf-8",
            "Cache-Control":"no-store, private",
            "X-Content-Type-Options":"nosniff",
            "Referrer-Policy":"no-referrer",
            "Vary":"Cookie"
        }
    });
}

function locked(state="UNAVAILABLE",mode="TEST"){
    return {
        status:"success",
        mode,
        state,
        authenticated:false,
        authorized:false,
        purchasing_allowed:false,
        expires:null,
        discount_percent:0,
        free_shipping:false,
        delivery_method:null,
        final_sale:false
    };
}

export function createVipSessionStatusHandler({
    guard,readToken,restore,allowLiveSimulation=false
}){
    for(const fn of [guard,readToken,restore]){
        if(typeof fn!=="function"){
            throw Error("Invalid session configuration");
        }
    }

    return async function handler(context){
        const {request,env}=context;

        if(request.method!=="GET"){
            return reply({status:"error"},405);
        }

        try{
            const origin=request.headers.get("Origin");

            if(origin &&
               origin!==new URL(request.url).origin){
                return reply({status:"error"},403);
            }

            const site=request.headers.get(
                "Sec-Fetch-Site"
            );

            if(site &&
               site!=="same-origin" &&
               site!=="none"){
                return reply({status:"error"},403);
            }

            const mode=resolvePaymentMode(env);
            if(
                !paymentRuntimeAllowed(env,mode,{allowLiveSimulation})
            ){
                return reply(locked(),503);
            }

            const access=await guard(context);

            if(access?.allowed!==true ||
               access?.state?.vip_soft_opening?.active!==true){
                return reply(locked("CLOSED",mode));
            }

            const ip=request.headers.get(
                "CF-Connecting-IP"
            );

            if(!ip ||
               typeof env.CHECKOUT_RATE_LIMITER?.limit
                   !=="function"){
                return reply(locked(),503);
            }

            const limit=await env.CHECKOUT_RATE_LIMITER.limit({
                key:"vip-status:"+ip
            });

            if(limit?.success!==true){
                return reply(locked(),429);
            }

            const token=readToken(request);

            const result=await restore(
                env.CHAYNOVA_DB,env,token
            );

            if(result?.status!=="success" ||
               result.mode!==mode){
                return reply(locked(),503);
            }

            if(result.state!=="AUTHORIZED"){
                const allowedStates=[
                    "GUEST","CLOSED","EXPIRED",
                    "DISABLED","CONSUMED",
                    "RESERVED","UNAVAILABLE"
                ];

                if(!allowedStates.includes(result.state) ||
                   result.authorized!==false ||
                   result.purchasing_allowed!==false){
                    return reply(locked(),503);
                }

                return reply({
                    ...locked(result.state,mode),
                    authenticated:
                        result.authenticated===true,
                    expires:
                        Number.isSafeInteger(result.expires)
                        ?result.expires:null
                });
            }

            const now=Math.floor(Date.now()/1000);
            const bp=Math.round(
                result.discount_percent*100
            );

            if(
                result.authenticated!==true ||
                result.authorized!==true ||
                result.purchasing_allowed!==true ||
                result.type!=="TRAVEL" ||
                typeof result.discount_percent!=="number" ||
                !Number.isSafeInteger(bp) ||
                bp<1 || bp>9999 ||
                Math.abs(
                    result.discount_percent*100-bp
                )>0.0000001 ||
                result.free_shipping!==true ||
                result.delivery_method!=="CHAYNOVA" ||
                result.final_sale!==true ||
                !Number.isSafeInteger(result.expires) ||
                result.expires<=now
            ){
                return reply(locked(),503);
            }

            return reply({
                status:"success",
                mode,
                state:"AUTHORIZED",
                authenticated:true,
                authorized:true,
                purchasing_allowed:true,
                expires:result.expires,
                type:"TRAVEL",
                discount_percent:bp/100,
                free_shipping:true,
                delivery_method:"CHAYNOVA",
                final_sale:true,
                message:"You're Ready to Shop!"
            });

        }catch{
            return reply(locked(),503);
        }
    };
}
