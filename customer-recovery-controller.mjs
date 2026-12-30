const MESSAGES=Object.freeze({
    RESTART_AUTHORIZED:
        "Your previous payment was verified as unpaid. Reloading for a fresh checkout.",
    PAYMENT_PENDING:
        "Your payment is being processed. Do not submit another payment.",

    EXISTING_CHECKOUT_RESUMABLE:
        "Your original Stripe checkout is still available. If your card was declined, use another eligible payment method in that same checkout. Do not start a new order.",

    EXISTING_CHECKOUT:
        "Your original checkout is still recorded as open. Leaving Stripe does not cancel it. Return to that same Stripe checkout, or check again after it expires. Do not start another payment.",

    SESSION_REQUIRED:
        "Your original browser session is no longer available. Your checkout remains protected. If you left Stripe, wait for the original checkout to expire, then contact CHAYNOVA Support using the reference below. Do not submit another payment.",

    PAYMENT_COMPLETED:
        "Your payment has been recorded. Do not pay again for this order.",

    RELEASE_RECORDED:
        "Your previous reservation was released. Contact CHAYNOVA Support before starting another payment.",

    PAYMENT_PROTECTED:
        "Your existing payment is protected. Please wait for verification.",

    MANUAL_REVIEW:
        "Your checkout requires review. Please contact CHAYNOVA Support.",

    UNRESOLVED:
        "Your payment status could not be confirmed in this browser session. Contact CHAYNOVA Support using the checkout reference below. Do not submit another payment."
});

export function createCustomerRecoveryController({
    safety,
    api,
    onStatus=()=>{},
    navigate=()=>{throw Error("Payment navigation unavailable")}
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
            reference:marker.recoverable===true && typeof safety.recoveryReference==="function"
                ? safety.recoveryReference():null,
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

    async function checkStatus(recoveryCode,{resume=false}={}){

        const marker=safety.snapshot();

        if(
            busy ||
            (resume && (recoveryCode!==undefined || state!=="EXISTING_CHECKOUT_RESUMABLE")) ||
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
            const result=await safety.recover(api,recoveryCode);

            if(
                result?.blocked!==true ||
                result.unlock_allowed!==false ||
                !Object.hasOwn(MESSAGES,result.state)
            ){
                throw Error("Unverified recovery");
            }

            state=result.state;
            if(resume && state==="EXISTING_CHECKOUT_RESUMABLE"){
                if(typeof result.checkout_url!=="string" ||
                   result.expires_at<=Math.floor(Date.now()/1000) ||
                   safety.snapshot().recoverable!==true){
                    throw Error("Checkout no longer available");
                }
                // Use only the freshly verified destination; never persist it.
                navigate(result.checkout_url);
            }
            message=recoveryCode!==undefined && state!=="RESTART_AUTHORIZED"
                ? state==="SESSION_REQUIRED"
                    ? "Re-apply your original TRAVEL invitation in this browser before verifying the recovery code. Your checkout remains protected."
                    : "Recovery code could not be verified. Re-apply your original TRAVEL invitation and contact CHAYNOVA Support if the code expired or was used. Your checkout remains protected."
                : MESSAGES[state];

        }catch{
            state="UNAVAILABLE";
            message=recoveryCode!==undefined
                ? "Recovery could not be confirmed. Your checkout remains protected. Contact CHAYNOVA Support if a new recovery code is needed."
                : "Payment verification is temporarily unavailable. Your checkout remains protected. Please try checking again or contact CHAYNOVA Support.";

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
