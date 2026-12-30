const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function validateRecoveryResponse(
    result,mode,requestKey
){
    return Boolean(
        result &&
        typeof result==="object" &&
        !Array.isArray(result) &&
        Object.keys(result).length===9 &&
        ["LIVE","TEST"].includes(mode) &&
        typeof requestKey==="string" &&
        UUID.test(requestKey) &&
        result.status==="success" &&
        result.mode===mode &&
        result.state==="RESTART_AUTHORIZED" &&
        result.request_key===requestKey &&
        result.checkout_locked===false &&
        result.unlock_allowed===true &&
        result.replacement_payment_allowed===false &&
        result.capture_allowed===false &&
        result.fulfillment_allowed===false
    );
}

export function validateResumeResponse(result,mode,requestKey,now=Math.floor(Date.now()/1000)){
    if(!result || typeof result!=="object" || Array.isArray(result) ||
       Object.keys(result).length!==11 ||
       !["TEST","LIVE"].includes(mode) || !UUID.test(requestKey||"") ||
       result.status!=="success" || result.mode!==mode ||
       result.state!=="EXISTING_CHECKOUT_RESUMABLE" ||
       result.request_key!==requestKey ||
       result.checkout_locked!==true || result.unlock_allowed!==false ||
       result.replacement_payment_allowed!==false || result.capture_allowed!==false ||
       result.fulfillment_allowed!==false ||
       !Number.isSafeInteger(now) || !Number.isSafeInteger(result.expires_at) ||
       result.expires_at<=now || typeof result.checkout_url!=="string" ||
       result.checkout_url.length>4096) return false;
    try{
        const url=new URL(result.checkout_url);
        const pattern=mode==="LIVE"?/^\/(?:c|g)\/pay\/cs_live_[A-Za-z0-9_]+\/?$/:/^\/(?:c|g)\/pay\/cs_test_[A-Za-z0-9_]+\/?$/;
        return url.protocol==="https:" && url.hostname==="checkout.stripe.com" &&
            !url.port && !url.username && !url.password && pattern.test(url.pathname);
    }catch{return false;}
}
