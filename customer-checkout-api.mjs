import {requireCustomerMode} from "./customer-payment-mode.mjs";
const ENDPOINTS=Object.freeze({
    quote:"/api/quote",
    preview:"/api/checkout-preview",
    confirm:"/api/checkout-confirm",
    payment:"/api/checkout",
    recovery:"/api/checkout-recovery"
});

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function validatePaymentRedirect(
    result,orderId,
    now=Math.floor(Date.now()/1000),expectedMode="TEST"
){
    requireCustomerMode(expectedMode);
    if(!result ||
       result.status!==(expectedMode==="TEST"?"sandbox_checkout_ready":"live_checkout_ready") ||
       result.mode!==expectedMode ||
       typeof orderId!=="string" ||
       !UUID.test(orderId) ||
       result.order_id!==orderId ||
       result.payment_enabled!==(expectedMode==="LIVE") ||
       !Number.isSafeInteger(now) ||
       !Number.isSafeInteger(result.expires_at) ||
       result.expires_at<=now ||
       typeof result.checkout_url!=="string" ||
       result.checkout_url.length>4096){
        throw Error("Payment unavailable");
    }

    const url=new URL(result.checkout_url);

    if(url.protocol!=="https:" ||
       url.hostname!=="checkout.stripe.com" ||
       url.username ||
       url.password ||
       url.port ||
       !(expectedMode==="TEST"?/^\/(?:c|g)\/pay\/cs_test_[A-Za-z0-9_]+\/?$/:/^\/(?:c|g)\/pay\/cs_live_[A-Za-z0-9_]+\/?$/).test(url.pathname)){
        throw Error("Payment destination rejected");
    }

    return url.href;
}

export function createCustomerCheckoutAPI({
    fetcher=globalThis.fetch.bind(globalThis),
    timeoutMs=20000,expectedMode="TEST"
}={}){
    requireCustomerMode(expectedMode);
    if(typeof fetcher!=="function" ||
       !Number.isSafeInteger(timeoutMs) ||
       timeoutMs<1 || timeoutMs>60000){
        throw Error("Invalid API configuration");
    }

    async function post(operation,payload){
        if(!Object.hasOwn(ENDPOINTS,operation)){
            throw Error("Checkout operation unavailable");
        }

        if(!payload ||
           typeof payload!=="object" ||
           Array.isArray(payload)){
            throw Error("Invalid checkout request");
        }

        const body=JSON.stringify(payload);

        if(new TextEncoder().encode(body).length>8192){
            throw Error("Checkout request too large");
        }

        try{
            const response=await fetcher(
                ENDPOINTS[operation],{
                    method:"POST",
                    credentials:"same-origin",
                    mode:"same-origin",
                    cache:"no-store",
                    redirect:"error",
                    referrerPolicy:"strict-origin",
                    headers:{
                        "Content-Type":"application/json",
                        "Accept":"application/json"
                    },
                    body,
                    signal:AbortSignal.timeout(timeoutMs)
                }
            );

            // Only recovery accepts the explicit locked 401 contract. All
            // other errors and other operations retain their fail-closed path.
            const lockedSession=operation==="recovery" && response.status===401;
            if(!response.ok && !lockedSession){
                throw Error("Checkout unavailable");
            }

            const type=response.headers.get(
                "Content-Type"
            )||"";

            if(type.split(";")[0].trim().toLowerCase()
                !=="application/json"){
                throw Error("Invalid checkout response");
            }

            const result=await response.json();

            if(!result ||
               typeof result!=="object" ||
               Array.isArray(result) ||
               result.mode!==expectedMode ||
               result.status==="error"){
                throw Error("Invalid checkout response");
            }

            if(lockedSession && !(
                Object.keys(result).length===8 &&
                result.status==="success" &&
                result.state==="SESSION_REQUIRED" &&
                result.checkout_locked===true &&
                result.unlock_allowed===false &&
                result.replacement_payment_allowed===false &&
                result.capture_allowed===false &&
                result.fulfillment_allowed===false
            )){
                throw Error("Invalid locked recovery response");
            }

            return result;

        }catch{
            throw Error(
                "Checkout request could not be verified."
            );
        }
    }

    return Object.freeze({
        quote:payload=>post("quote",payload),
        preview:payload=>post("preview",payload),
        confirm:payload=>post("confirm",payload),
        payment:payload=>post("payment",payload),
        recovery:payload=>post("recovery",payload)
    });
}
