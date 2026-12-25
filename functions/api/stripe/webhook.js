import {paymentRuntimeAllowed} from "../../lib/payment-runtime.mjs";
import {expectedDatabaseLivemode} from "../../lib/payment-mode.mjs";
import {
    resolvePaymentMode,
    validateStripeKey
} from "../../lib/payment-mode.mjs";

import {
    verifyPaymentDatabase
} from "../../lib/payment-database-mode.mjs";

import {
    authenticateStripeEvent,
    storeStripeEvent
} from '../../lib/stripe-event-store.mjs';

import {
    processPaidEvent
} from '../../lib/stripe-payment-completion.mjs';

import {
    recoverExpiredPayment
} from '../../lib/stripe-expiration.mjs';

const MAX_BODY=1048576;

function reply(status,message){
    return new Response(
        JSON.stringify({status:message}),
        {
            status,
            headers:{
                'Content-Type':'application/json',
                'Cache-Control':'no-store',
                'X-Content-Type-Options':'nosniff'
            }
        }
    );
}

async function readBody(request){
    if(!request.body){
        throw Error('Missing request body');
    }

    const reader=request.body.getReader();
    const chunks=[];
    let length=0;

    try{
        while(true){
            const {done,value}=await reader.read();

            if(done) break;

            length+=value.byteLength;

            if(length>MAX_BODY){
                await reader.cancel();
                throw Error('Request too large');
            }

            chunks.push(value);
        }
    }finally{
        reader.releaseLock();
    }

    const body=new Uint8Array(length);
    let offset=0;

    for(const chunk of chunks){
        body.set(chunk,offset);
        offset+=chunk.byteLength;
    }

    return body;
}

export function createStripeWebhookHandler({
    paid=processPaidEvent,expire=recoverExpiredPayment,allowLiveSimulation=false
}={}){
 if(allowLiveSimulation===true&&(paid===processPaidEvent||expire===recoverExpiredPayment)){
    throw Error('Isolated webhook dependencies required');
 }
 return async function onRequest(context){
    const {request,env}=context;

    if(request.method!=='POST'){
        return new Response(null,{
            status:405,
            headers:{
                Allow:'POST',
                'Cache-Control':'no-store'
            }
        });
    }

    let mode;

    try{
        mode=resolvePaymentMode(env);
    }catch{
        return reply(503,'UNAVAILABLE');
    }

    // The hard runtime release gate is independent of new-order activation.
    if(!paymentRuntimeAllowed(env,mode,{allowLiveSimulation})){
        return reply(503,'UNAVAILABLE');
    }
    if(
        env.STRIPE_WEBHOOK_MODE!==mode ||
        !validateStripeKey(env.STRIPE_SECRET_KEY,mode) ||
        typeof env.STRIPE_WEBHOOK_SECRET!=='string' ||
        !/^whsec_[A-Za-z0-9_]+$/.test(env.STRIPE_WEBHOOK_SECRET) ||
        !env.CHAYNOVA_DB
    ){
        return reply(503,'UNAVAILABLE');
    }

    const signature=request.headers.get(
        'Stripe-Signature'
    );

    if(!signature || signature.length>4096){
        return reply(400,'INVALID_SIGNATURE');
    }

    const declared=request.headers.get(
        'Content-Length'
    );

    if(declared!==null &&
       (!/^[0-9]+$/.test(declared) ||
        Number(declared)>MAX_BODY)){
        return reply(413,'PAYLOAD_TOO_LARGE');
    }

    let raw;

    try{
        raw=await readBody(request);
    }catch{
        return reply(400,'INVALID_PAYLOAD');
    }

    const now=Math.floor(Date.now()/1000);

    let event;

    try{
        event=await authenticateStripeEvent(
            raw,
            signature,
            env.STRIPE_WEBHOOK_SECRET,
            now,mode
        );
    }catch{
        return reply(400,'INVALID_EVENT');
    }

    const db=env.CHAYNOVA_DB;

    try{
        await verifyPaymentDatabase(db,env);
    }catch{
        return reply(503,'UNAVAILABLE');
    }

    try{
        if(event.type==='checkout.session.completed'){
            const result=await paid(
                db,env,event,now
            );

            if([
                'COMPLETED',
                'ALREADY_COMPLETED',
                'ALREADY_PROCESSED'
            ].includes(result.status)){
                return reply(200,'PROCESSED');
            }

            return reply(503,'RECONCILIATION_PENDING');
        }

        const saved=await storeStripeEvent(
            db,event,now,mode
        );

        if(saved.status==='PROCESSED' ||
           saved.status==='IGNORED'){
            return reply(200,saved.status);
        }

        if(event.type==='checkout.session.expired'){
            const sessionId=event.data.object.id;

            const payment=await db.prepare(`
                SELECT order_id
                FROM checkout_payments
                WHERE stripe_session_id=?
                  AND livemode=?
            `).bind(sessionId,expectedDatabaseLivemode(mode)).first();

            if(!payment){
                return reply(
                    503,'RECONCILIATION_PENDING'
                );
            }

            const result=await expire(
                db,env,payment.order_id,now
            );

            if([
                'RELEASED',
                'ALREADY_RELEASED',
                'PAID_PROTECTED'
            ].includes(result.status)){
                await db.prepare(`
                    UPDATE stripe_webhook_events
                    SET status='PROCESSED',
                        processed_at=?,
                        order_id=?
                    WHERE event_id=? AND livemode=?
                      AND status IN (
                          'RECEIVED','REVIEW_REQUIRED'
                      )
                `).bind(
                    now,payment.order_id,event.id,expectedDatabaseLivemode(mode)
                ).run();

                return reply(200,'PROCESSED');
            }

            return reply(
                503,'RECONCILIATION_PENDING'
            );
        }

        // Delayed payment methods are not enabled.
        // Unexpected asynchronous events require review.
        await db.prepare(`
            UPDATE stripe_webhook_events
            SET status='REVIEW_REQUIRED'
            WHERE event_id=? AND livemode=?
              AND status='RECEIVED'
        `).bind(event.id,expectedDatabaseLivemode(mode)).run();

        return reply(503,'RECONCILIATION_PENDING');

    }catch{
        // Never expose credentials, customer information,
        // database errors or Stripe response bodies.
        return reply(503,'PROCESSING_RETRY_REQUIRED');
    }
}

}
export const onRequest=createStripeWebhookHandler();
