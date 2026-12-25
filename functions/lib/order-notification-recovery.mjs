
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
    createResendTransport
} from "./resend-order-email.mjs";

export function createNotificationRecovery({
    store,process,
    now=()=>Math.floor(Date.now()/1000)
}={}){

    if(typeof store?.listRecoverable!=="function" ||
       typeof store?.expire!=="function" ||
       typeof process!=="function"){
        throw Error("Invalid recovery dependencies");
    }

    return async function recover(env){

        const tasks=await store.listRecoverable(
            now(),20
        );

        if(!Array.isArray(tasks) ||
           tasks.length>20){
            throw Error("Invalid recovery batch");
        }

        const results=[];

        for(const task of tasks){

            const orderId=task.order_id;
            const type=task.notification_type;

            let status="REVIEW_REQUIRED";

            try{

                if(task.status==="SENDING"){

                    const changed=await store.expire({
                        orderId,type,
                        claimToken:task.claim_token,
                        now:now()
                    });

                    status=changed
                        ? "REVIEW_REQUIRED"
                        : "UNCHANGED";

                }else if(task.status==="PENDING"){

                    const result=await process(
                        env,orderId,type
                    );

                    status=result.status;
                }

            }catch{
                status="REVIEW_REQUIRED";
            }

            results.push({
                order_id:orderId,
                type,status
            });
        }

        return {
            status:"PROCESSED",
            count:results.length,
            notifications:results
        };
    };
}

export async function recoverNotifications(
    env,{request}={}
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

    const config=emailConfiguration(env);

    const store=createNotificationStore(
        env.CHAYNOVA_DB,config.mode
    );

    const send=createResendTransport({
        request
    });

    const process=createNotificationProcessor({
        store,send
    });

    return createNotificationRecovery({
        store,process
    })(env);
}
