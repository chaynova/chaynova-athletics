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
