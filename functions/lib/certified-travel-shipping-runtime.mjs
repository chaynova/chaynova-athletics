import {authorizeTravelCheckout} from "./travel-checkout-access.mjs";
import {verifyPaymentDatabase} from "./payment-database-mode.mjs";
import {listLocalDeliveryZips} from "./local-delivery-settings.mjs";
import {requestTestShippingRates} from "./shipping-worker.mjs";

import {
    createCertifiedTravelShipping
} from "./certified-travel-shipping.mjs";

export const certifiedTravelShippingTestRuntime=
    createCertifiedTravelShipping({

        authorizeTravel:authorizeTravelCheckout,

        verifyTestDatabase:async(db,env,mode)=>{
            if(mode!=="TEST"){
                throw Error("TEST database required");
            }

            const verified=await verifyPaymentDatabase(db, env);

            if(verified.mode!=="TEST"||
               verified.livemode!==0){
                throw Error("TEST database required");
            }
        },

        readDeliveryZips:listLocalDeliveryZips,

        requestTestRates:requestTestShippingRates
    });
