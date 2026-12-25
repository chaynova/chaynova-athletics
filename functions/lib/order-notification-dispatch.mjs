
import {
    NOTIFICATION_PROCESSOR_READY,
    createNotificationProcessor
} from "./order-notification-processor.mjs";

import {
    createNotificationStore
} from "./order-notification-store.mjs";

import {
    EMAIL_LIVE_READY,
    emailConfiguration,
    notificationKey,
    createResendTransport
} from "./resend-order-email.mjs";

const TYPES=[
    "CUSTOMER_CONFIRMATION",
    "ADMIN_NEW_ORDER"
];

export function createOrderNotificationDispatch({
    process
}={}){

    if(typeof process!=="function"){
        throw Error("Notification processor required");
    }

    return async function dispatch(env,orderId){

        const mode=env.EMAIL_MODE||"TEST";

        notificationKey(
            orderId,TYPES[0],mode
        );

        const notifications=[];

        for(const type of TYPES){

            try{
                const result=await process(
                    env,orderId,type
                );

                notifications.push({
                    type,
                    status:result.status
                });

            }catch{
                notifications.push({
                    type,
                    status:"REVIEW_REQUIRED"
                });
            }
        }

        return {
            status:"PROCESSED",
            notifications
        };
    };
}

export async function dispatchCompletedOrder(
    env,orderId,{request}={}
){

    if(!NOTIFICATION_PROCESSOR_READY){
        return {status:"LOCKED"};
    }

    if(env.EMAIL_SEND_ENABLED!=="true"){
        return {status:"DISABLED"};
    }

    if(env.EMAIL_MODE==="LIVE" &&
       !EMAIL_LIVE_READY){
        return {status:"LOCKED"};
    }

    try{

        const config=emailConfiguration(env);

        const store=createNotificationStore(
            env.CHAYNOVA_DB,
            config.mode
        );

        const send=createResendTransport({
            request
        });

        const process=createNotificationProcessor({
            store,send
        });

        const dispatch=createOrderNotificationDispatch({
            process
        });

        return await dispatch(env,orderId);

    }catch{
        return {status:"REVIEW_REQUIRED"};
    }
}
