import {
    createRestartMarker,
    validRestartMarker,
    freshRestartRequest
} from "./customer-restart-marker.mjs";
import {validateRecoveryResponse,validateResumeResponse} from "./customer-recovery-contract.mjs";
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

    let initialMarker;
    let storageReady=false;

    try{
        initialMarker=storage.getItem(KEY);
        storageReady=true;
    }catch{}

    function snapshot(){

        try{
            if(!storageReady){
                throw Error("Checkout storage unavailable");
            }

            const value=storage.getItem(KEY);

            if(value===null){
                return Object.freeze({
                    state:"CLEAR",
                    blocked:false
                });
            }

            const record=JSON.parse(value);

            if(validRestartMarker(record,expectedMode)){
                const freshPage=value===initialMarker;

                return Object.freeze({
                    state:freshPage?"CLEAR":"RELOAD_REQUIRED",
                    blocked:!freshPage,
                    recoverable:false,
                    reload_required:!freshPage
                });
            }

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

                const previous=storage.getItem(KEY);

                if(previous!==null){
                    const recovered=JSON.parse(previous);

                    if(!freshRestartRequest(
                        recovered,expectedMode,requestKey
                    )){
                        throw Error("Fresh checkout required");
                    }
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

    // A reference identifies the blocked local attempt for Support; it is
    // never a credential and is not sufficient to authorize recovery.
    function recoveryReference(){
        try{
            if(snapshot().recoverable!==true) return null;
            const r=JSON.parse(storage.getItem(KEY));
            return r?.pending===true && (r.mode??"TEST")===expectedMode &&
                typeof r.request_key==="string" && UUID.test(r.request_key) ? r.request_key : null;
        }catch{return null;}
    }

    async function recover(api,recoveryCode){
        if(recoveryCode!==undefined &&
           (typeof recoveryCode!=="string" || !/^[a-f0-9]{64}$/.test(recoveryCode))){
            throw Error("Invalid recovery code");
        }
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
                    request_key:record.request_key,
                    ...(recoveryCode===undefined?{}:{recovery_code:recoveryCode})
                });

                if(storage.getItem(KEY)!==marker){
                    throw Error("Checkout marker changed");
                }

                if(validateRecoveryResponse(
                    result,expectedMode,record.request_key
                )){
                    const recovered=JSON.stringify(
                        createRestartMarker(
                            expectedMode,record.request_key
                        )
                    );

                    storage.setItem(KEY,recovered);

                    if(storage.getItem(KEY)!==recovered){
                        throw Error("Recovery storage unavailable");
                    }

                    return Object.freeze({
                        state:"RESTART_AUTHORIZED",
                        blocked:true,
                        unlock_allowed:false,
                        reload_required:true
                    });
                }

                if(recoveryCode===undefined &&
                   validateResumeResponse(result,expectedMode,record.request_key,clock())){
                    return Object.freeze({
                        state:result.state,
                        blocked:true,
                        unlock_allowed:false,
                        checkout_url:result.checkout_url,
                        expires_at:result.expires_at
                    });
                }

                const states=[
                    "UNRESOLVED",
                    "SESSION_REQUIRED",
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
        recoveryReference,
        recover,
        begin
    });
}
