const MESSAGES=Object.freeze({
    RESTART_AUTHORIZED:
        "Your previous payment was verified as unpaid. Reloading for a fresh checkout.",
    PAYMENT_PENDING:
        "Your payment is being processed. Do not submit another payment.",

    EXISTING_CHECKOUT:
        "Your original checkout still exists. Do not start another payment.",

    PAYMENT_COMPLETED:
        "Your payment has been recorded. Do not pay again for this order.",

    RELEASE_RECORDED:
        "Your previous reservation was released. Contact CHAYNOVA Support before starting another payment.",

    PAYMENT_PROTECTED:
        "Your existing payment is protected. Please wait for verification.",

    MANUAL_REVIEW:
        "Your checkout requires review. Please contact CHAYNOVA Support.",

    UNRESOLVED:
        "Your payment status could not be confirmed. Do not submit another payment."
});

export function createCustomerRecoveryController({
    safety,
    api,
    onStatus=()=>{}
}={}){

    if(
        typeof safety?.snapshot!=="function" ||
        typeof safety?.recover!=="function" ||
        typeof api?.recovery!=="function"
    ){
        throw Error("Invalid recovery configuration");
    }

    let busy=false;
    let message="";
    let state="IDLE";

    function snapshot(){

        const marker=safety.snapshot();

        return Object.freeze({
            visible:marker.blocked===true,
            blocked:marker.blocked===true,
            recoverable:marker.recoverable===true,
            busy,
            state,
            message,
            reload_required:marker.reload_required===true,
            unlock_allowed:false
        });
    }

    function publish(){
        const current=snapshot();

        try{
            onStatus(current);
        }catch{}

        return current;
    }

    function refresh(){

        const marker=safety.snapshot();

        if(!busy){

            if(!marker.blocked){
                state="IDLE";
                message="";
            }else if(marker.reload_required===true){
                state="RESTART_AUTHORIZED";
                message="Your previous checkout was resolved. Reload this page before starting a new checkout.";
            }else if(!marker.recoverable){
                state="MANUAL_REVIEW";
                message=
                    "Checkout recovery requires assistance. Please contact CHAYNOVA Support.";
            }else if(state==="IDLE"){
                state="VERIFICATION_REQUIRED";
                message=
                    "Your previous checkout requires verification. Check your payment status before continuing.";
            }
        }

        return publish();
    }

    async function checkStatus(){

        const marker=safety.snapshot();

        if(
            busy ||
            marker.blocked!==true ||
            marker.recoverable!==true
        ){
            throw Error("Recovery unavailable");
        }

        busy=true;
        state="CHECKING";
        message="Checking your payment status...";
        publish();

        try{
            const result=await safety.recover(api);

            if(
                result?.blocked!==true ||
                result.unlock_allowed!==false ||
                !Object.hasOwn(MESSAGES,result.state)
            ){
                throw Error("Unverified recovery");
            }

            state=result.state;
            message=MESSAGES[state];

        }catch{
            state="UNAVAILABLE";
            message=
                "Payment verification is temporarily unavailable. Your checkout remains protected. Please try checking again or contact CHAYNOVA Support.";

        }finally{
            busy=false;
            publish();
        }

        return snapshot();
    }

    return Object.freeze({
        snapshot,
        refresh,
        checkStatus
    });
}
