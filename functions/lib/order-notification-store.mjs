
import {
    notificationKey
} from "./resend-order-email.mjs";

export function createNotificationStore(db,mode){

    if(typeof db?.prepare!=="function" ||
       !["TEST","LIVE"].includes(mode)){
        throw Error("Invalid notification database");
    }

    const live=mode==="LIVE" ? 1 : 0;

    function identity(orderId,type){
        notificationKey(orderId,type,mode);
    }

    function timestamp(value){
        if(!Number.isSafeInteger(value) || value<1){
            throw Error("Invalid notification timestamp");
        }
    }

    function claimIdentity(value){
        if(typeof value!=="string" ||
           !/^[A-Za-z0-9_-]{1,128}$/.test(value)){
            throw Error("Invalid claim identity");
        }
    }

    async function changed(sql,args){
        const result=await db.prepare(sql)
            .bind(...args).run();

        if(result?.success!==true ||
           ![0,1].includes(result?.meta?.changes)){
            throw Error("Notification database write unconfirmed");
        }

        return result.meta.changes===1;
    }

    const guard=`
        AND EXISTS (
            SELECT 1 FROM completed_orders c
            JOIN payment_environment e ON e.id=1
            WHERE c.order_id=order_notification_queue.order_id
              AND c.livemode=?
              AND c.shipping_cents=0
              AND e.mode=?

    AND EXISTS (
        SELECT 1
        FROM orders o
        JOIN local_quote_snapshots s
          ON s.quote_id=o.quote_id
        JOIN shipping_quotes sq
          ON sq.id=o.quote_id
        JOIN policy_acceptances p
          ON p.order_id=o.id
        WHERE o.id=c.order_id
          AND s.discount_type='TRAVEL'
          AND s.code_id IS NOT NULL
          AND s.discount_bp>0
          AND s.final_sale_required=1
          AND s.total_cents=c.total_cents
          AND sq.delivery='CHAYNOVA'
          AND sq.cents=0
          AND p.discount_type='TRAVEL'
          AND p.discount_bp=s.discount_bp
          AND p.final=1
          AND p.policy_id='CN-VIP-2026-12-26-1.0.7'
    )

        )
    `;


    return {

        async listRecoverable(now,limit=20){

            timestamp(now);

            if(!Number.isInteger(limit) ||
               limit<1 || limit>20){
                throw Error("Invalid recovery limit");
            }

            const result=await db.prepare(`

    SELECT q.order_id,
           q.notification_type,
           q.status,
           q.claim_token
    FROM order_notification_queue q
    JOIN completed_orders c
      ON c.order_id=q.order_id
    JOIN payment_environment e
      ON e.id=1
    WHERE c.livemode=?
      AND e.mode=?
      AND c.shipping_cents=0

    AND EXISTS (
        SELECT 1
        FROM orders o
        JOIN local_quote_snapshots s
          ON s.quote_id=o.quote_id
        JOIN shipping_quotes sq
          ON sq.id=o.quote_id
        JOIN policy_acceptances p
          ON p.order_id=o.id
        WHERE o.id=c.order_id
          AND s.discount_type='TRAVEL'
          AND s.code_id IS NOT NULL
          AND s.discount_bp>0
          AND s.final_sale_required=1
          AND s.total_cents=c.total_cents
          AND sq.delivery='CHAYNOVA'
          AND sq.cents=0
          AND p.discount_type='TRAVEL'
          AND p.discount_bp=s.discount_bp
          AND p.final=1
          AND p.policy_id='CN-VIP-2026-12-26-1.0.7'
    )

      AND (
        (q.status='PENDING' AND q.attempts=0)
        OR
        (q.status='SENDING'
         AND q.lease_expires_at<=?)
      )
    ORDER BY q.created_at,
             q.order_id,
             q.notification_type
    LIMIT ?

            `).bind(
                live,mode,now,limit
            ).all();

            if(result?.success!==true ||
               !Array.isArray(result.results) ||
               result.results.length>limit){
                throw Error("Recovery query unconfirmed");
            }

            return result.results;
        },

        async load(orderId,type){


            identity(orderId,type);

            return await db.prepare(`
                SELECT q.order_id,
                       q.notification_type,
                       q.status,
                       q.attempts,
                       q.claim_token,
                       q.lease_expires_at,
                       c.total_cents,
                       e.mode AS payment_mode,
                       u.customer_email
                FROM order_notification_queue q
                JOIN completed_orders c
                    ON c.order_id=q.order_id
                JOIN payment_environment e
                    ON e.id=1
                LEFT JOIN local_order_customers u
                    ON u.order_id=q.order_id
                WHERE q.order_id=?
                  AND q.notification_type=?
                  AND c.livemode=?
                  AND e.mode=?
                  AND c.shipping_cents=0

    AND EXISTS (
        SELECT 1
        FROM orders o
        JOIN local_quote_snapshots s
          ON s.quote_id=o.quote_id
        JOIN shipping_quotes sq
          ON sq.id=o.quote_id
        JOIN policy_acceptances p
          ON p.order_id=o.id
        WHERE o.id=c.order_id
          AND s.discount_type='TRAVEL'
          AND s.code_id IS NOT NULL
          AND s.discount_bp>0
          AND s.final_sale_required=1
          AND s.total_cents=c.total_cents
          AND sq.delivery='CHAYNOVA'
          AND sq.cents=0
          AND p.discount_type='TRAVEL'
          AND p.discount_bp=s.discount_bp
          AND p.final=1
          AND p.policy_id='CN-VIP-2026-12-26-1.0.7'
    )

            `).bind(
                orderId,type,live,mode
            ).first();
        },

        async claim({
            orderId,type,claimToken,
            now,leaseExpiresAt
        }){

            identity(orderId,type);
            claimIdentity(claimToken);
            timestamp(now);
            timestamp(leaseExpiresAt);

            if(leaseExpiresAt!==now+60){
                throw Error("Invalid notification lease");
            }

            return changed(`
                UPDATE order_notification_queue
                SET status='SENDING',
                    attempts=attempts+1,
                    claim_token=?,
                    lease_expires_at=?,
                    updated_at=MAX(updated_at,?)
                WHERE order_id=?
                  AND notification_type=?
                  AND status='PENDING'
                  AND attempts=0
            `+guard,[
                claimToken,leaseExpiresAt,now,
                orderId,type,live,mode
            ]);
        },

        async claimApprovedRecovery({
            orderId,type,claimToken,
            now,leaseExpiresAt
        }){

            identity(orderId,type);
            claimIdentity(claimToken);
            timestamp(now);
            timestamp(leaseExpiresAt);

            if(mode!=="LIVE" ||
               orderId!=="1d1c02fc-db7a-4e94-9955-21d1b453079a"){
                throw Error("Recovery scope rejected");
            }

            if(leaseExpiresAt!==now+60){
                throw Error("Invalid recovery lease");
            }

            return changed(`
                UPDATE order_notification_queue
                SET status='SENDING',
                    attempts=attempts+1,
                    claim_token=?,
                    lease_expires_at=?,
                    updated_at=MAX(updated_at,?)
                WHERE order_id=?
                  AND notification_type=?
                  AND status='REVIEW_REQUIRED'
                  AND attempts=1
                  AND provider_message_id IS NULL
                  AND claim_token IS NULL
                  AND lease_expires_at IS NULL
                  AND sent_at IS NULL
            `+guard,[
                claimToken,leaseExpiresAt,now,
                orderId,type,live,mode
            ]);
        },

        async finish({
            orderId,type,claimToken,
            status,providerMessageId,now
        }){

            identity(orderId,type);
            claimIdentity(claimToken);
            timestamp(now);

            if(!["SENT","REVIEW_REQUIRED"].includes(status)){
                throw Error("Invalid notification final state");
            }

            if(status==="SENT"){
                claimIdentity(providerMessageId);
            }else if(providerMessageId!==null){
                throw Error("Unexpected provider identity");
            }

            return changed(`
                UPDATE order_notification_queue
                SET status=?,
                    provider_message_id=?,
                    sent_at=?,
                    updated_at=MAX(updated_at,?),
                    claim_token=NULL,
                    lease_expires_at=NULL
                WHERE order_id=?
                  AND notification_type=?
                  AND status='SENDING'
                  AND claim_token=?
            `+guard,[
                status,providerMessageId,
                status==="SENT" ? now : null,
                now,orderId,type,claimToken,
                live,mode
            ]);
        },

        async expire({
            orderId,type,claimToken,now
        }){

            identity(orderId,type);
            claimIdentity(claimToken);
            timestamp(now);

            return changed(`
                UPDATE order_notification_queue
                SET status='REVIEW_REQUIRED',
                    updated_at=MAX(updated_at,?),
                    claim_token=NULL,
                    lease_expires_at=NULL
                WHERE order_id=?
                  AND notification_type=?
                  AND status='SENDING'
                  AND claim_token=?
                  AND lease_expires_at<=?
            `+guard,[
                now,orderId,type,claimToken,now,
                live,mode
            ]);
        }
    };
}
