import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {getPurchasingState} from '../_shared/purchasing.js';
import {verifyPaymentDatabase} from './payment-database-mode.mjs';
import {validateStripeKey} from './payment-mode.mjs';

// Default public routes remain locked. Only isolated factories may simulate LIVE.
// Never use a browser value, URL query, cookie, or request header to select mode.
export function createPublicCheckoutState({
    readState=getPurchasingState, allowLiveSimulation=false
}={}){
    if(typeof readState!=='function')throw Error('Invalid purchasing state');
    const disabled=Object.freeze({purchasing_enabled:false,payment_mode:null});
    return async function publicCheckoutState(env){
        try{
            const state=await readState(env);
            if(state?.available!==true||state.purchasing_enabled!==true||
                state.vip_soft_opening?.active!==true)return disabled;
            const {mode}=await verifyPaymentDatabase(env.CHAYNOVA_DB,env);
            if(!paymentRuntimeAllowed(env,mode,{allowLiveSimulation})||
               !validateStripeKey(env.STRIPE_SECRET_KEY,mode))return disabled;
            return Object.freeze({purchasing_enabled:true,payment_mode:mode});
        }catch{return disabled;}
    };
}
export const publicCheckoutState=createPublicCheckoutState();
