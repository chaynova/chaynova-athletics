import {requireCustomerMode} from "./customer-payment-mode.mjs";
const KEY="chaynova.checkout.pending.v1";
const LOCK="chaynova.checkout.payment.v1";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function createCheckoutSafety({
    storage,
    locks,
    clock=()=>Math.floor(Date.now()/1000),expectedMode="TEST"
}={}){
    requireCustomerMode(expectedMode);

    function snapshot(){

        try{
            const value=storage.getItem(KEY);

            if(value===null){
                return Object.freeze({
                    state:"CLEAR",
                    blocked:false
                });
            }

            const record=JSON.parse(value);

            if(
                record?.version!==1 ||
                record.pending!==true ||
                (record.mode!==undefined && !["TEST","LIVE"].includes(record.mode)) ||
                !Number.isSafeInteger(record.started_at) ||
                record.started_at<0 ||
                (record.request_key!==undefined &&
                 (typeof record.request_key!=="string" ||
                  !UUID.test(record.request_key)))
            ){
                throw Error("Invalid safety marker");
            }

            return Object.freeze({
                state:"PENDING_REVIEW",
                blocked:true,
                recoverable:(record.mode??"TEST")===expectedMode && typeof record.request_key==="string"
            });

        }catch{

            return Object.freeze({
                state:"UNAVAILABLE",
                blocked:true
            });
        }
    }

    async function begin(operation,requestKey){
        if(requestKey!==undefined &&
           (typeof requestKey!=="string" ||
            !UUID.test(requestKey))){
            throw Error("Invalid checkout reference");
        }

        if(
            typeof operation!=="function" ||
            typeof locks?.request!=="function"
        ){
            throw Error("Secure checkout unavailable");
        }

        return locks.request(
            LOCK,
            {mode:"exclusive",ifAvailable:true},
            async lock=>{

                if(!lock || snapshot().blocked){
                    throw Error(
                        "Existing checkout requires review"
                    );
                }

                const now=clock();

                if(
                    !Number.isSafeInteger(now) ||
                    now<0
                ){
                    throw Error("Invalid checkout clock");
                }

                const marker=JSON.stringify({
                    version:1,
                    pending:true,
                    mode:expectedMode,
                    started_at:now,
                    ...(requestKey===undefined
                        ? {} : {request_key:requestKey})
                });

                storage.setItem(KEY,marker);

                if(storage.getItem(KEY)!==marker){
                    throw Error(
                        "Checkout safety unavailable"
                    );
                }

                // Retain the marker even when the
                // network request fails or succeeds.
                // Never assume payment status locally.

                return await operation();
            }
        );
    }

    async function recover(api){
        if(typeof locks?.request!=="function" ||
           typeof api?.recovery!=="function"){
            throw Error("Recovery unavailable");
        }

        return locks.request(
            LOCK,
            {mode:"exclusive",ifAvailable:true},
            async lock=>{
                if(!lock ||
                   snapshot().recoverable!==true){
                    throw Error("Recovery unavailable");
                }

                const marker=storage.getItem(KEY);
                const record=JSON.parse(marker);

                const result=await api.recovery({
                    request_key:record.request_key
                });

                const states=[
                    "UNRESOLVED",
                    "MANUAL_REVIEW",
                    "PAYMENT_COMPLETED",
                    "RELEASE_RECORDED",
                    "PAYMENT_PROTECTED",
                    "PAYMENT_PENDING",
                    "EXISTING_CHECKOUT"
                ];

                if(storage.getItem(KEY)!==marker ||
                   result?.status!=="success" ||
                   result.mode!==expectedMode ||
                   !states.includes(result.state) ||
                   result.checkout_locked!==true ||
                   result.unlock_allowed!==false ||
                   result.replacement_payment_allowed!==false ||
                   result.capture_allowed!==false ||
                   result.fulfillment_allowed!==false){
                    throw Error("Recovery not verified");
                }

                return Object.freeze({
                    state:result.state,
                    blocked:true,
                    unlock_allowed:false
                });
            }
        );
    }

    return Object.freeze({
        snapshot,
        recover,
        begin
    });
}
