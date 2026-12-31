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

        let set,where,values=[];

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
            where="status='PROCESSING' AND delivery_method='USPS' AND service='MANUAL_USPS' AND tracking_number IS NULL";
        }else if(action==="SHIP" && parts.length===3){
            // A previously saved UPS/FedEx tracking reference is required. No new tracking or charge.
            set="status='SHIPPED'";
            where="status='PROCESSING' AND delivery_method='CHAYNOVA' AND service='MANUAL_DIRECT' AND "+emergencyReference;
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
        `).bind(...values,now,id,id).run();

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
