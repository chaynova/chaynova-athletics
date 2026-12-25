import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {verifyPaymentDatabase} from "./payment-database-mode.mjs";
import {resolvePaymentMode,validateStripeSessionId,validateStripeKey} from "./payment-mode.mjs";
import {
    createSessionDiscovery
} from "./stripe-session-discovery.mjs";

import {
    recoverStripePayment
} from "./stripe-recovery-transition.mjs";

export function createStripeRecoveryWorkflow({
    listSessions,
    discover,
    recover=recoverStripePayment
}={}){

    const identify=discover ||
        createSessionDiscovery({listSessions});

    return async function recovery(db,env,orderId){

        const mode=resolvePaymentMode(env);
        if(
            !paymentRuntimeAllowed(env,mode,{allowLiveSimulation:Boolean(discover)&&recover!==recoverStripePayment}) ||
            typeof orderId!=="string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orderId)
        ){
            throw Error("Recovery unavailable");
        }

        await verifyPaymentDatabase(db,env);
        const proof=await identify(db,env,orderId);

        if(
            proof?.status!=="MISSING_SESSION_IDENTIFIED" ||
            proof.mode!==mode ||
            proof.order_id!==orderId ||
            typeof proof.session_id!=="string" ||
            !validateStripeSessionId(proof.session_id,mode) ||
            proof.database_write_allowed!==false ||
            proof.capture_allowed!==false ||
            proof.fulfillment_allowed!==false
        ){
            throw Error("Unverified session");
        }

        const result=await recover(
            db,env,orderId,proof.session_id
        );

        if(
            result?.status!=="SESSION_RECOVERED" ||
            result.mode!==mode ||
            result.order_id!==orderId ||
            result.session_id!==proof.session_id ||
            result.capture_allowed!==false ||
            result.fulfillment_allowed!==false
        ){
            throw Error("Recovery requires review");
        }

        return Object.freeze({
            status:"SESSION_RECOVERED",
            mode,
            order_id:orderId,
            session_id:proof.session_id,
            capture_allowed:false,
            fulfillment_allowed:false
        });
    };
}
