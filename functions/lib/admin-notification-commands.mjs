import {recoverNotifications} from "./order-notification-recovery.mjs";

import {
    NOTIFICATION_PROCESSOR_READY,
    createNotificationProcessor
} from "./order-notification-processor.mjs";

import {
    createNotificationStore
} from "./order-notification-store.mjs";

import {
    createResendTransport,
    emailConfiguration,
    notificationKey
} from "./resend-order-email.mjs";

const TYPES=[
    "CUSTOMER_CONFIRMATION",
    "ADMIN_NEW_ORDER"
];

export function createAdminNotificationHandler({
    authorizeAdmin,
    request
}={}){

    if(typeof authorizeAdmin!=="function"){
        throw Error("Administrator authorization required");
    }

    return async function handle(context,command){

        if(await authorizeAdmin(context)!==true){
            throw Error("Unauthorized");
        }

        if(typeof command!=="string" ||
           command.length>200){
            throw Error("Invalid email command");
        }

        const parts=command.split("/");

        if(parts[0]!=="EMAIL"){
            throw Error("Invalid email command");
        }

        if(parts.length===2 &&
           parts[1]==="HELP"){

            return {
                status:"success",
                commands:[
                    "EMAIL/HELP",
                    "EMAIL/INFO/ORDER-ID",
                    "EMAIL/SEND/ORDER-ID",
                    "EMAIL/RECOVER"
                ],
                processor_ready:
                    NOTIFICATION_PROCESSOR_READY
            };
        }


        if(parts.length===2 &&
           parts[1]==="RECOVER"){

            return await recoverNotifications(
                context.env,{request}
            );
        }

        if(parts.length!==3 ||
           !["INFO","SEND"].includes(parts[1])){
            throw Error("Unsupported email command");
        }

        const env=context.env;
        const mode=env.EMAIL_MODE||"TEST";
        const orderId=parts[2];

        notificationKey(
            orderId,TYPES[0],mode
        );

        if(parts[1]==="SEND"){

            if(!NOTIFICATION_PROCESSOR_READY){
                return {
                    status:"locked",
                    message:"Notification processing is disabled"
                };
            }

            emailConfiguration(env);

            const store=createNotificationStore(
                env.CHAYNOVA_DB,mode
            );

            const send=createResendTransport({
                request
            });

            const process=createNotificationProcessor({
                store,send
            });

            const notifications=[];

            for(const type of TYPES){

                const result=await process(
                    env,orderId,type
                );

                notifications.push({
                    type,
                    status:result.status
                });
            }

            return {
                status:"success",
                order_id:orderId,
                notifications
            };
        }

        const store=createNotificationStore(
            env.CHAYNOVA_DB,mode
        );

        const notifications=[];

        for(const type of TYPES){

            const row=await store.load(
                orderId,type
            );

            if(row){
                notifications.push({
                    type,
                    status:row.status,
                    attempts:row.attempts
                });
            }
        }

        return {
            status:notifications.length
                ? "success"
                : "not_found",
            order_id:orderId,
            notifications,
            processor_ready:
                NOTIFICATION_PROCESSOR_READY
        };
    };
}
