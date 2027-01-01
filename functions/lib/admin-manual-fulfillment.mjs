import {projectApprovedDelivery} from "./approved-correction-view.mjs";

const HELP=Object.freeze([
    "ORDER/LIST",
    "ORDER/INFO/<ID>",
    "ORDER/DIRECT/<ID>",
    "ORDER/USPS/<ID>",
    "ORDER/SWITCH-USPS/<ID>",
    "ORDER/PROCESS/<ID>",
    "ORDER/SHIP/<ID>/<TRACKING>",
    "ORDER/SHIP/<ID>",
    "ORDER/TRACK/<ID>/<UPS|FEDEX>/<TRACKING>",
    "ORDER/COMBINE/<FIRST-ID>/<SECOND-ID>/<USPS|UPS|FEDEX>/<TRACKING>",
    "ORDER/DELIVERED/<ID>",
    "ORDER/HELP"
]);

function validId(value){
    return typeof value==="string" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function validTracking(value){
    return typeof value==="string" &&
        /^[A-Z0-9]{10,40}$/.test(value);
}

// Explicit pre-shipment exception. Ordinary tracking commands retain their
// duplicate protection. No schema, payment, inventory or notification writes.
function combinedCarrier(carrier,number){
    if(carrier==="USPS" && /^[A-Z0-9]{10,40}$/.test(number) && /[0-9]/.test(number)){
        return {method:"USPS",service:"MANUAL_USPS",reference:number};
    }
    if((carrier==="UPS" && /^1Z[A-Z0-9]{16}$/.test(number)) ||
       (carrier==="FEDEX" && /^[0-9]{12,22}$/.test(number))){
        return {method:"CHAYNOVA",service:"MANUAL_DIRECT",reference:carrier+" "+number};
    }
    throw Error("Invalid combined shipment carrier or tracking number");
}
const identity=value=>typeof value==="string"?value.trim().toLowerCase():"";

async function loadCombineOrder(db,id){
    const row=await db.prepare(`
        SELECT f.order_id,f.status,f.delivery_method,f.service,f.shipping_address,
               f.tracking_number,f.updated_at,c.livemode,c.total_cents,
               p.status AS payment_status,p.livemode AS payment_live,
               p.paid_total_cents,p.expected_total_cents,e.mode AS payment_mode,
               u.customer_name,u.customer_email,u.delivery_address
        FROM order_fulfillment f
        JOIN completed_orders c ON c.order_id=f.order_id
        JOIN checkout_payments p ON p.order_id=f.order_id
        JOIN payment_environment e ON e.id=1
        JOIN local_order_customers u ON u.order_id=f.order_id
        WHERE f.order_id=?
    `).bind(id).first();
    if(!row)throw Error("Completed order not found");
    const customer=await projectApprovedDelivery(db,row,{
        customer_name:row.customer_name,customer_email:row.customer_email,
        delivery_address:row.delivery_address
    });
    // The effective recipient may differ from the purchaser for an approved
    // correction. Require both the same verified contact and final recipient.
    const recipient=identity(customer?.recipient_name??customer?.customer_name);
    if(!recipient || !identity(customer?.customer_email) ||
       customer?.delivery_address!==row.shipping_address){
        throw Error("Verified customer delivery information unavailable");
    }
    return {row,recipient,email:identity(customer.customer_email)};
}

async function combineOrders(db,firstId,secondId,carrier,number){
    if(!validId(firstId)||!validId(secondId)||firstId===secondId)
        throw Error("Two distinct order IDs required");
    const {method,service,reference}=combinedCarrier(carrier,number);
    const first=await loadCombineOrder(db,firstId),second=await loadCombineOrder(db,secondId);
    const a=first.row,b=second.row;
    const paid=r=>r.payment_mode==="LIVE"&&r.livemode===1&&r.payment_live===1&&
        r.payment_status==="PAID"&&r.total_cents>0&&
        r.paid_total_cents===r.total_cents&&r.expected_total_cents===r.total_cents;
    if(a.status!=="PROCESSING"||b.status!=="PROCESSING"||!paid(a)||!paid(b)||
       a.delivery_method!==method||b.delivery_method!==method||
       a.service!==service||b.service!==service)
        throw Error("Both live paid orders must be processing with the same eligible delivery service");
    if(a.shipping_address!==b.shipping_address||first.email!==second.email||
       first.recipient!==second.recipient)
        throw Error("Customer, recipient or delivery address differs");
    if((a.tracking_number!==null&&a.tracking_number!==reference)||b.tracking_number!==null)
        throw Error("First order tracking conflicts or second order already has tracking");

    // The pair is snapshotted at read time. The materialized gate is evaluated
    // once inside a single atomic SQLite statement, before either row changes.
    // Both orders are rechecked, including the exact raw customer fields.
    // The approved-correction record is immutable; its projected address and
    // recipient were checked above; existing raw address identity is rechecked.
    const now=Math.floor(Date.now()/1000),expected=a.tracking_number===null?2:1;
    const sql=`
        WITH eligible AS MATERIALIZED (
          SELECT s.order_id AS source_id,t.order_id AS target_id
            FROM order_fulfillment s
            JOIN order_fulfillment t ON t.order_id=?
            JOIN completed_orders cs ON cs.order_id=s.order_id
            JOIN completed_orders ct ON ct.order_id=t.order_id
            JOIN checkout_payments ps ON ps.order_id=s.order_id
            JOIN checkout_payments pt ON pt.order_id=t.order_id
            JOIN local_order_customers us ON us.order_id=s.order_id
            JOIN local_order_customers ut ON ut.order_id=t.order_id
            JOIN payment_environment e ON e.id=1
           WHERE s.order_id=?
             AND s.status='PROCESSING' AND t.status='PROCESSING'
             AND s.updated_at=? AND t.updated_at=?
             AND s.delivery_method=? AND t.delivery_method=?
             AND s.service=? AND t.service=?
             AND s.shipping_address=? AND t.shipping_address=?
             AND s.tracking_number IS ? AND t.tracking_number IS NULL
             AND us.customer_name IS ? AND ut.customer_name IS ?
             AND us.customer_email IS ? AND ut.customer_email IS ?
             AND us.delivery_address IS ? AND ut.delivery_address IS ?
             AND e.mode='LIVE' AND cs.livemode=1 AND ct.livemode=1
             AND ps.livemode=1 AND pt.livemode=1 AND ps.status='PAID' AND pt.status='PAID'
             AND cs.total_cents=? AND ct.total_cents=?
             AND ps.expected_total_cents=cs.total_cents AND ps.paid_total_cents=cs.total_cents
             AND pt.expected_total_cents=ct.total_cents AND pt.paid_total_cents=ct.total_cents
             AND NOT EXISTS (
                SELECT 1 FROM order_fulfillment x
                 WHERE x.order_id NOT IN (s.order_id,t.order_id)
                   AND x.tracking_number IN (?,?,?)
             )
             AND NOT EXISTS (
                SELECT 1 FROM tracking_email_notifications n
                 WHERE n.order_id=t.order_id OR (s.tracking_number IS NULL AND n.order_id=s.order_id)
             )
        )
        UPDATE order_fulfillment
           SET tracking_number=?,updated_at=MAX(updated_at,?)
         WHERE tracking_number IS NULL
           AND order_id IN (SELECT source_id FROM eligible UNION ALL SELECT target_id FROM eligible)
    `;
    const result=await db.prepare(sql).bind(
        secondId,firstId,a.updated_at,b.updated_at,method,method,service,service,
        a.shipping_address,b.shipping_address,a.tracking_number,
        a.customer_name,b.customer_name,a.customer_email,b.customer_email,
        a.delivery_address,b.delivery_address,a.total_cents,b.total_cents,
        number,"UPS "+number,"FEDEX "+number,reference,now
    ).run();
    if(result.success!==true||result.meta?.changes!==expected)
        throw Error("Combined shipment not confirmed; reopen both orders before retrying");
    return {status:"success",action:"COMBINE",order_id:firstId,second_order_id:secondId,
        tracking_number:reference,orders_updated:expected,
        fulfillment_status_modified:false,payment_modified:false,
        customer_shipping_charge_modified:false,notification_sent:false};
}

export function createManualFulfillmentHandler({
    authorizeAdmin
}){
    if(typeof authorizeAdmin!=="function"){
        throw Error("Administrator authorization required");
    }

    return async function handle(db,command,context){

        if(await authorizeAdmin(context)!==true){
            throw Error("Unauthorized administrator");
        }

        if(typeof command!=="string" ||
           command.length>300){
            throw Error("Invalid order command");
        }

        const parts=command.trim().split("/");
        const [prefix,action,id,tracking]=parts;

        if(prefix!=="ORDER"){
            throw Error("Invalid order command");
        }

        if(action==="HELP" && parts.length===2){
            return {status:"success",commands:HELP};
        }

        if(!db || typeof db.prepare!=="function"){
            throw Error("Database unavailable");
        }

        if(action==="LIST" && parts.length===2){

            const result=await db.prepare(`
                SELECT f.order_id,f.status,
                       f.delivery_method,f.service,
                       f.tracking_number,
                       f.created_at,f.updated_at
                FROM order_fulfillment f
                JOIN completed_orders c
                  ON c.order_id=f.order_id
                ORDER BY f.created_at DESC,
                         f.order_id DESC
                LIMIT 100
            `).all();

            if(result.success!==true){
                throw Error("Order list unavailable");
            }

            return {
                status:"success",
                orders:result.results
            };
        }

        if(!validId(id)){
            throw Error("Invalid order ID");
        }

        if(action==="INFO" && parts.length===3){

            const order=await db.prepare(`
                SELECT f.*,c.total_cents
                FROM order_fulfillment f
                JOIN completed_orders c
                  ON c.order_id=f.order_id
                WHERE f.order_id=?
            `).bind(id).first();

            if(!order){
                throw Error("Completed order not found");
            }

            
            const originalCustomer=await db.prepare(`
                
    SELECT customer_name,customer_email,
           customer_phone,delivery_address,
           delivery_instructions,delivery_arrangement
    FROM local_order_customers
    WHERE order_id=?

            `).bind(id).first();

            const customer=await projectApprovedDelivery(db,order,originalCustomer);

            const items=await db.prepare(`
                
    SELECT i.variant_id,i.quantity,i.unit_cents,
           v.sku,v.color,v.size,
           p.name,p.model_number
    FROM order_items i
    JOIN product_variants v ON v.id=i.variant_id
    JOIN products p ON p.id=v.product_id
    WHERE i.order_id=?
    ORDER BY i.variant_id

            `).bind(id).all();

            if(items.success!==true ||
               !Array.isArray(items.results)){
                throw Error("Order items unavailable");
            }

            return {
                status:"success",
                order,
                customer:customer||null,
                items:items.results,
                customer_record_available:!!customer
            };

        }

        // An explicit two-order operation; normal TRACK remains single-order.
        if(action==="COMBINE" && parts.length===6){
            return combineOrders(db,id,tracking,parts[4],parts[5]);
        }

        // Exceptional carrier supplied by the administrator only.
        // Use the existing MANUAL_DIRECT workflow; never expose an alternate checkout method.
        if(action==="TRACK" && parts.length===5){
            const carrier=tracking;
            const number=parts[4];
            const valid=(carrier==="UPS" && /^1Z[A-Z0-9]{16}$/.test(number)) ||
                        (carrier==="FEDEX" && /^[0-9]{12,22}$/.test(number));
            if(!valid){
                throw Error("Invalid emergency carrier or tracking number");
            }
            const reference=carrier+" "+number;
            const now=Math.floor(Date.now()/1000);
            const result=await db.prepare(`
                UPDATE order_fulfillment
                SET tracking_number=?,updated_at=MAX(updated_at,?)
                WHERE order_id=?
                  AND delivery_method='CHAYNOVA'
                  AND service='MANUAL_DIRECT'
                  AND status IN ('PENDING','PROCESSING')
                  AND tracking_number IS NULL
                  AND EXISTS(SELECT 1 FROM completed_orders WHERE order_id=?)
                  AND NOT EXISTS(
                      SELECT 1 FROM order_fulfillment
                      WHERE order_id<>? AND tracking_number IN (?,?)
                  )
            `).bind(reference,now,id,id,id,reference,number).run();
            if(result.success!==true || result.meta?.changes!==1){
                throw Error("Tracking not recorded: order ineligible, already tracked, or duplicate tracking number");
            }
            return {
                status:"success",order_id:id,action,
                tracking_number:reference,
                delivery_method_modified:false,
                fulfillment_status_modified:false,
                payment_modified:false,
                customer_shipping_charge_modified:false
            };
        }

        // Existing emergency references are stored carrier-prefixed; never change the carrier classification.
        const emergencyReference=
            "((substr(tracking_number,1,6)='UPS 1Z' AND length(tracking_number)=22 "+
            "AND substr(tracking_number,7) NOT GLOB '*[^A-Z0-9]*') OR "+
            "(substr(tracking_number,1,6)='FEDEX ' AND length(tracking_number) BETWEEN 18 AND 28 "+
            "AND substr(tracking_number,7) NOT GLOB '*[^0-9]*'))";

        let set,where,values=[],extraWhereValues=[];

        if(action==="DIRECT" && parts.length===3){
            set="delivery_method='CHAYNOVA',service='MANUAL_DIRECT'";
            where="status IN ('PENDING','PROCESSING') AND tracking_number IS NULL";
        }else if(action==="USPS" && parts.length===3){
            set="delivery_method='USPS',service='MANUAL_USPS'";
            where="status IN ('PENDING','PROCESSING') AND tracking_number IS NULL";
        }else if(action==="SWITCH-USPS" && parts.length===3){
            set="delivery_method='USPS',service='MANUAL_USPS'";
            where="status IN ('PENDING','PROCESSING') AND delivery_method='CHAYNOVA' AND service IN ('DIRECT','MANUAL_DIRECT') AND tracking_number IS NULL";
        }else if(action==="PROCESS" && parts.length===3){
            // Default CHAYNOVA direct orders stay personal; normalize the internal service while starting work.
            set="status='PROCESSING',service=CASE WHEN delivery_method='CHAYNOVA' AND service='DIRECT' THEN 'MANUAL_DIRECT' ELSE service END";
            where="status='PENDING' AND ((delivery_method='CHAYNOVA' AND service IN ('DIRECT','MANUAL_DIRECT')) OR (delivery_method='USPS' AND service='MANUAL_USPS'))";
        }else if(action==="SHIP" && parts.length===4 &&
                 validTracking(tracking)){
            set="status='SHIPPED',tracking_number=?";
            values.push(tracking);
            where="status='PROCESSING' AND delivery_method='USPS' AND service='MANUAL_USPS' AND tracking_number IS NULL"
                +" AND NOT EXISTS (SELECT 1 FROM order_fulfillment x WHERE x.order_id<>? AND x.tracking_number IN (?,?,?))";
            extraWhereValues=[id,tracking,"UPS "+tracking,"FEDEX "+tracking];
        }else if(action==="SHIP" && parts.length===3){
            // Previously saved UPS/FedEx or combined USPS reference. No new tracking or charge.
            set="status='SHIPPED'";
            const savedUsps="(delivery_method='USPS' AND service='MANUAL_USPS' AND length(tracking_number) BETWEEN 10 AND 40 AND tracking_number NOT GLOB '*[^A-Z0-9]*' AND tracking_number GLOB '*[0-9]*')";
            where="status='PROCESSING' AND ((delivery_method='CHAYNOVA' AND service='MANUAL_DIRECT' AND "+emergencyReference+") OR "+savedUsps+")";
        }else if(action==="DELIVERED" && parts.length===3){
            set="status='DELIVERED'";
            where="((status='PROCESSING' AND delivery_method='CHAYNOVA' AND service='MANUAL_DIRECT') OR (status='SHIPPED' AND delivery_method='USPS' AND service='MANUAL_USPS') OR (status='SHIPPED' AND delivery_method='CHAYNOVA' AND service='MANUAL_DIRECT' AND "+emergencyReference+"))";
        }else{
            throw Error("Invalid fulfillment command");
        }

        const now=Math.floor(Date.now()/1000);

        const result=await db.prepare(`
            UPDATE order_fulfillment
            SET ${set},updated_at=MAX(updated_at,?)
            WHERE order_id=?
              AND ${where}
              AND EXISTS(
                  SELECT 1 FROM completed_orders
                  WHERE order_id=?
              )
        `).bind(...values,now,id,...extraWhereValues,id).run();

        if(result.success!==true ||
           result.meta?.changes!==1){
            throw Error("Order not found or invalid fulfillment transition");
        }

        return {
            status:"success",
            order_id:id,
            action,
            payment_modified:false,
            customer_shipping_charge_modified:false
        };
    };
}
