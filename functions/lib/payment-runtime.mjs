// Production release gate. Changing environment variables alone cannot enable LIVE.
// This lock is independent of new-order CHECKOUT_READY: after an approved release,
// reconciliation of existing payments must remain possible when new orders are paused.
export const LIVE_RUNTIME_READY = false;

export function liveRuntimeEnabled(env){
    return LIVE_RUNTIME_READY===true &&
        env?.PAYMENT_MODE==='LIVE' &&
        env.LIVE_PAYMENTS_ENABLED==='true' &&
        env.LIVE_CHECKOUT_RELEASE_APPROVED==='true' &&
        env.SANDBOX_CHECKOUT_ENABLED==='false';
}

export function paymentRuntimeAllowed(env,mode,{allowLiveSimulation=false}={}){
    if(env?.PAYMENT_MODE!==mode)return false;
    if(mode==='TEST')return env.SANDBOX_CHECKOUT_ENABLED==='true';
    if(mode!=='LIVE')return false;
    if(allowLiveSimulation===true){
        // An explicitly injected simulation must never run in a real LIVE environment.
        return env.LIVE_PAYMENTS_ENABLED==='true' &&
            env.SANDBOX_CHECKOUT_ENABLED==='true' &&
            env.LIVE_CHECKOUT_RELEASE_APPROVED!=='true';
    }
    return liveRuntimeEnabled(env);
}

export function liveRuntimeOrSimulation(env,allowLiveSimulation=false){
    return paymentRuntimeAllowed(env,'LIVE',{allowLiveSimulation});
}

export function checkoutHandoffContract(mode,env){
    if(mode==='TEST')return Object.freeze({status:'sandbox_checkout_ready',payment_enabled:false});
    if(mode==='LIVE'&&liveRuntimeEnabled(env))return Object.freeze({status:'live_checkout_ready',payment_enabled:true});
    if(paymentRuntimeAllowed(env,'LIVE',{allowLiveSimulation:true})&&mode==='LIVE'){
        return Object.freeze({status:'offline_checkout_ready',payment_enabled:false});
    }
    throw Error('Payment handoff disabled');
}
