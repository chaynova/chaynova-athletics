import {paymentRuntimeAllowed} from "../lib/payment-runtime.mjs";
import {
    requirePurchasing
} from "../_shared/purchasing.js";

import {
    readSessionToken
} from "../lib/customer-session.mjs";

import {
    resolvePaymentMode
} from "../lib/payment-mode.mjs";

import {
    createTravelQuoteWorkflow,
    validateTravelQuoteInput
} from "../lib/travel-quote.mjs";

function reply(data,status=200){
    return Response.json(data,{
        status,
        headers:{
            "Cache-Control":"no-store",
            "X-Content-Type-Options":"nosniff"
        }
    });
}

function unavailable(){
    return reply({
        status:"error",
        message:"Quote service unavailable."
    },503);
}

export function publicQuote(q,mode="TEST"){

    if(
        !q ||
        q.status!=="success" ||
        q.mode!==mode ||
        q.persisted!==true ||
        q.payment_allowed!==false ||
        q.discount_type!=="TRAVEL" ||
        q.delivery!=="CHAYNOVA" ||
        q.service!=="DIRECT" ||
        q.shipping_cents!==0 ||
        q.final_sale_required!==true ||
        typeof q.quote_id!=="string" ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
            .test(q.quote_id) ||
        !Number.isSafeInteger(q.discount_bp) ||
        q.discount_bp<1 ||
        q.discount_bp>10000 ||
        !Number.isSafeInteger(q.subtotal_cents) ||
        q.subtotal_cents<0 ||
        !Number.isSafeInteger(q.tax_cents) ||
        q.tax_cents<0 ||
        !Number.isSafeInteger(q.total_cents) ||
        q.total_cents<=0 ||
        q.total_cents!==q.subtotal_cents+q.tax_cents ||
        !Number.isSafeInteger(q.expires) ||
        q.expires<=Math.floor(Date.now()/1000) ||
        q.expires>Math.floor(Date.now()/1000)+900
    ){
        throw Error("Invalid quote result");
    }

    return {
        status:"success",
        mode,
        quote_id:q.quote_id,
        discount_type:"TRAVEL",
        discount_percent:q.discount_bp/100,
        delivery_method:"CHAYNOVA",
        service:"DIRECT",
        subtotal_cents:q.subtotal_cents,
        shipping_cents:0,
        tax_cents:q.tax_cents,
        total_cents:q.total_cents,
        final_sale:true,
        expires_at:q.expires,
        payment_allowed:false
    };
}

export function createQuoteHandler({
    purchasingGuard=requirePurchasing,
    workflowFactory=createTravelQuoteWorkflow,
    allowLiveSimulation=false
}={}){

    return async function({request,env}){

        if(request.method!=="POST"){
            return reply({status:"error"},405);
        }

        if(
            request.headers.get("Origin")!==
            new URL(request.url).origin ||
            (request.headers.get("Sec-Fetch-Site") && request.headers.get("Sec-Fetch-Site")!=="same-origin")
        ){
            return reply({status:"error"},403);
        }

        try{

            const guard=await purchasingGuard(env);

            if(!guard.allowed){
                return unavailable();
            }

            if(
                guard.state?.vip_soft_opening?.active!==true
            ){
                return unavailable();
            }

            const mode=resolvePaymentMode(env);
            if(!paymentRuntimeAllowed(env,mode,{allowLiveSimulation})){
                return unavailable();
            }

            const token=readSessionToken(request);

            if(!token){
                return reply({
                    status:"error",
                    message:"A TRAVEL invitation is required."
                },401);
            }

            const contentType=
                request.headers.get("Content-Type")||"";

            if(
                contentType.split(";")[0]
                    .trim().toLowerCase()!=="application/json"
            ){
                return reply({status:"error"},415);
            }

            const limiter=env.QUOTE_RATE_LIMITER;

            if(
                !limiter ||
                typeof limiter.limit!=="function"
            ){
                return unavailable();
            }

            const ip=request.headers.get(
                "CF-Connecting-IP"
            );

            if(!ip || ip.length>64){
                return unavailable();
            }

            const rate=await limiter.limit({
                key:ip
            });

            if(rate?.success!==true){
                return reply({
                    status:"error",
                    message:"Please try again later."
                },429);
            }

            let input;

            try{

                const reader=request.body?.getReader();

                if(!reader){
                    return reply({status:"error"},400);
                }

                const decoder=new TextDecoder(
                    "utf-8",{fatal:true}
                );

                let raw="";
                let size=0;

                while(true){

                    const {done,value}=await reader.read();

                    if(done)break;

                    size+=value.byteLength;

                    if(size>8192){
                        await reader.cancel();
                        return reply({status:"error"},413);
                    }

                    raw+=decoder.decode(value,{
                        stream:true
                    });
                }

                raw+=decoder.decode();

                input=validateTravelQuoteInput(
                    JSON.parse(raw)
                );

            }catch{
                return reply({
                    status:"error",
                    message:"Invalid quote request."
                },400);
            }

            const workflow=workflowFactory({
                shippingTaxCode:env.SHIPPING_TAX_CODE
            });

            const quote=await workflow.create(
                env.CHAYNOVA_DB,
                env,
                token,
                input
            );

            return reply(publicQuote(quote,mode));

        }catch{
            return unavailable();
        }
    };
}

export const onRequestPost=createQuoteHandler();
