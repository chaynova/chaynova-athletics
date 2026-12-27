import {expiredSessionRecovery} from "./expired-session-recovery.mjs";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HEX=/^[a-f0-9]{64}$/;

// Only the authenticated admin command endpoint may construct this handler.
// Explicit VERIFIED suffix documents human verification, not a client claim.
export function createAdminCheckoutRecoveryHandler({authorizeAdmin,recovery=expiredSessionRecovery}={}){
    if(typeof authorizeAdmin!=="function") throw Error("Admin authorization required");
    return async function handle(context,command){
        const request=context.request;
        if(request.method!=="POST" ||
            request.headers.get("Origin")!==new URL(request.url).origin ||
            (request.headers.has("Sec-Fetch-Site") && request.headers.get("Sec-Fetch-Site")!=="same-origin") ||
            !await authorizeAdmin(context)){
            throw Error("Admin authorization required");
        }
        if(typeof command!=="string" || command.length>300) throw Error("Invalid recovery command");
        const {env}=context, db=env.CHAYNOVA_DB;
        const parts=command.split("/");
        if(command==="RECOVERY/HELP"){
            return {status:"success",commands:[
                "RECOVERY/REVIEW/<customer checkout reference>",
                "RECOVERY/ISSUE/<order ID>/<checkout reference>/<review reference>/VERIFIED"
            ],instruction:"Review and independently verify the registered VIP using the contact information on file before issuing. A checkout reference alone does not identify a customer. Never accept card information."};
        }
        if(parts.length===3 && parts[0]==="RECOVERY" && parts[1]==="REVIEW" && UUID.test(parts[2])){
            return recovery.review(db,env,parts[2]);
        }
        if(parts.length===6 && parts[0]==="RECOVERY" && parts[1]==="ISSUE" &&
            UUID.test(parts[2]) && UUID.test(parts[3]) && HEX.test(parts[4]) && parts[5]==="VERIFIED"){
            return recovery.issue(db,env,parts[2],parts[3],parts[4]);
        }
        throw Error("Invalid recovery command");
    };
}
