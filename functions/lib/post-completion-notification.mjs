
import {
    dispatchCompletedOrder
} from "./order-notification-dispatch.mjs";

export function createPostCompletionNotification({
    dispatch=dispatchCompletedOrder
}={}){

    if(typeof dispatch!=="function"){
        throw Error("Invalid notification dispatcher");
    }

    return async function notify(
        env,result,options={}
    ){

        if(!result ||
           result.status!=="COMPLETED" ||
           typeof result.order_id!=="string" ||
           !/^[A-Za-z0-9_-]{1,128}$/.test(
               result.order_id
           )){
            return result;
        }

        try{
            await dispatch(
                env,result.order_id,options
            );
        }catch{
            // Email failures must not reverse
            // or invalidate a completed payment.
        }

        return result;
    };
}

export const notifyAfterCompletion=
    createPostCompletionNotification();
