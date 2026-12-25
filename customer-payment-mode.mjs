// Payment mode is selected by the locked release configuration, not by
// an untrusted response, user preference, URL or browser storage.
export function requireCustomerMode(mode){
    if(mode!=='TEST'&&mode!=='LIVE')throw Error('Invalid checkout environment');
    return mode;
}
export function storePaymentModeAllowed(status,expectedMode){
    requireCustomerMode(expectedMode);
    return status?.purchasing_enabled===true &&
        status.payment_mode===expectedMode &&
        status.vip_soft_opening?.active===true;
}
