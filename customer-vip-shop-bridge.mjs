import {
    createVipSessionController
} from "./customer-vip-session.mjs";

import {
    createVipLifecycle
} from "./customer-vip-lifecycle.mjs";

export function createVipShopBridge({
    isStoreEnabled,
    isCheckoutReady,
    onStatus,
    fetcher,
    lifecycleOptions={},expectedMode="TEST"
}){
    for(const fn of [
        isStoreEnabled,
        isCheckoutReady,
        onStatus
    ]){
        if(typeof fn!=="function"){
            throw Error("Invalid shopping configuration");
        }
    }

    let changing=false;

    const controller=createVipSessionController({
        ...(fetcher?{fetcher}:{}),
        expectedMode,

        onChange(state){
            const allowed=
                !changing &&
                isStoreEnabled()===true &&
                isCheckoutReady()===true &&
                state.authorized===true &&
                state.purchasing_allowed===true;

            onStatus(Object.freeze({
                allowed,
                state:state.state,
                discount:allowed
                    ?Object.freeze({
                        type:"TRAVEL",
                        discount_percent:
                            state.discount_percent,
                        free_shipping:true,
                        delivery_method:"CHAYNOVA",
                        final_sale:true
                    })
                    :null
            }));
        }
    });

    const lifecycle=createVipLifecycle({
        ...lifecycleOptions,
        controller
    });

    function canShop(){
        return !changing &&
            controller.canShop(
                isStoreEnabled(),
                isCheckoutReady()
            );
    }

    function beginChange(){
        changing=true;
        controller.invalidate();
    }

    async function finishChange(){
        changing=false;
        controller.invalidate();
        return lifecycle.refresh();
    }

    function invalidate(){
        return controller.invalidate();
    }

    return Object.freeze({
        start:lifecycle.start,
        stop:lifecycle.stop,
        refresh:lifecycle.refresh,
        beginChange,
        finishChange,
        invalidate,
        canShop
    });
}
