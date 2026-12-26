import {requireCustomerMode} from "./customer-payment-mode.mjs";
const LOCKED_STATES=new Set([
    "GUEST","CLOSED","EXPIRED","DISABLED",
    "CONSUMED","RESERVED","UNAVAILABLE",
    "CHECKING"
]);

function locked(state="UNAVAILABLE"){
    return Object.freeze({
        state,
        authorized:false,
        purchasing_allowed:false,
        discount_percent:0,
        free_shipping:false,
        final_sale:false,
        expires:null
    });
}

export function validateVipStatus(
    data,now=Math.floor(Date.now()/1000),expectedMode="TEST"
){
    requireCustomerMode(expectedMode);
    if(
        !data ||
        data.status!=="success" ||
        data.mode!==expectedMode ||
        !Number.isSafeInteger(now)
    ){
        throw Error("Invalid VIP response");
    }

    if(data.state!=="AUTHORIZED"){
        if(
            !LOCKED_STATES.has(data.state) ||
            data.state==="CHECKING" ||
            data.authorized!==false ||
            data.purchasing_allowed!==false
        ){
            throw Error("Invalid locked response");
        }

        return locked(data.state);
    }

    const bp=Math.round(data.discount_percent*100);

    if(
        data.authenticated!==true ||
        data.authorized!==true ||
        data.purchasing_allowed!==true ||
        data.type!=="TRAVEL" ||
        typeof data.discount_percent!=="number" ||
        !Number.isSafeInteger(bp) ||
        bp<1 || bp>9999 ||
        Math.abs(
            data.discount_percent*100-bp
        )>0.0000001 ||
        data.free_shipping!==true ||
        data.delivery_method!=="CHAYNOVA" ||
        data.final_sale!==true ||
        !Number.isSafeInteger(data.expires) ||
        data.expires<=now
    ){
        throw Error("Invalid VIP authorization");
    }

    return Object.freeze({
        state:"AUTHORIZED",
        authorized:true,
        purchasing_allowed:true,
        type:"TRAVEL",
        discount_percent:bp/100,
        free_shipping:true,
        delivery_method:"CHAYNOVA",
        final_sale:true,
        expires:data.expires,
        message:"You're Ready to Shop!"
    });
}

export function createVipSessionController({
    fetcher=globalThis.fetch.bind(globalThis),
    clock=()=>Math.floor(Date.now()/1000),
    onChange=()=>{},
    timeoutMs=10000,expectedMode="TEST"
}={}){
    requireCustomerMode(expectedMode);
    if(
        typeof fetcher!=="function" ||
        typeof clock!=="function" ||
        typeof onChange!=="function" ||
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs<1 || timeoutMs>60000
    ){
        throw Error("Invalid VIP configuration");
    }

    let generation=0;
    let current=locked("GUEST");
    let pending=null;
    let hasChecked=false;

    function publish(value){
        current=value;
        onChange(current);
        return current;
    }

    function snapshot(){
        if(
            current.authorized &&
            current.expires<=clock()
        ){
            return publish(locked("EXPIRED"));
        }

        return current;
    }

    function invalidate(){
        generation++;
        pending=null;
        hasChecked=false;
        return publish(locked());
    }

    async function refresh(){
        if(pending){
            return pending;
        }

        const ticket=++generation;

        // Keep an already verified, unexpired lease during routine polling.
        // Near expiry, lock before the request can outlast the lease.
        const before=snapshot();
        if((before.authorized && before.expires<=clock()+Math.ceil(timeoutMs/1000)) ||
           (!before.authorized && !hasChecked)){
            publish(locked("CHECKING"));
        }

        const operation=Promise.resolve().then(
            async()=>{
                try{
                    const response=await fetcher(
                        "/api/vip-session-status",{
                            method:"GET",
                            credentials:"same-origin",
                            mode:"same-origin",
                            cache:"no-store",
                            redirect:"error",
                            referrerPolicy:"no-referrer",
                            headers:{
                                Accept:"application/json"
                            },
                            signal:AbortSignal.timeout(
                                timeoutMs
                            )
                        }
                    );

                    if(!response.ok){
                        throw Error("VIP unavailable");
                    }

                    const type=response.headers.get(
                        "Content-Type"
                    )||"";

                    if(
                        type.split(";")[0]
                            .trim().toLowerCase()
                            !=="application/json"
                    ){
                        throw Error("Invalid response");
                    }

                    const result=validateVipStatus(
                        await response.json(),clock(),expectedMode
                    );

                    if(ticket!==generation){
                        return snapshot();
                    }

                    hasChecked=true;
                    return publish(result);

                }catch{
                    if(ticket!==generation){
                        return snapshot();
                    }

                    hasChecked=true;
                    return publish(locked());

                }finally{
                    if(ticket===generation){
                        pending=null;
                    }
                }
            }
        );

        pending=operation;
        return operation;
    }

    function canShop(storeEnabled,checkoutReady){
        return (
            storeEnabled===true &&
            checkoutReady===true &&
            snapshot().authorized===true &&
            snapshot().purchasing_allowed===true
        );
    }

    return Object.freeze({
        refresh,
        invalidate,
        snapshot,
        canShop
    });
}
