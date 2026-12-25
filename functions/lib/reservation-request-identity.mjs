import {checkoutRequestHash,sessionHash} from "./checkout-local.mjs";
import {validateCustomerDelivery} from "./customer-delivery.mjs";
import {parseStoredAddress} from "./checkout-address.mjs";
import {snapshotHash} from "./combined-quote-store.mjs";
import {expectedDatabaseLivemode} from "./payment-mode.mjs";

// Only server-stored customer, quote, policy and cart fields are used.
// The token itself is never stored or returned.
export async function verifyReservationRequestIdentity(db,token,{orderId,owner,requestKey,mode}){
    if(typeof token!=="string" || !/^[a-f0-9]{64}$/.test(token) ||
       typeof orderId!=="string" || typeof owner!=="string" ||
       typeof requestKey!=="string")throw Error("Reservation identity unavailable");
    const row=await db.prepare(`
      SELECT o.id,o.owner,o.request_key,o.quote_id,o.fingerprint,
             p.livemode,p.expected_total_cents,r.request_hash,r.total_cents,q.snapshot_json,q.snapshot_hash,
             a.policy_id,a.owner AS accepted_owner,a.discount_type,a.discount_bp,a.fingerprint AS accepted_fingerprint,a.age,a.terms,a.privacy,a.final,
             c.customer_name,c.customer_email,c.customer_phone,c.delivery_address,
             c.delivery_instructions,c.delivery_arrangement
      FROM orders o
      JOIN checkout_payments p ON p.order_id=o.id
      JOIN local_checkout_receipts r ON r.order_id=o.id
      JOIN local_quote_snapshots q ON q.quote_id=o.quote_id
      JOIN policy_acceptances a ON a.order_id=o.id
      JOIN local_order_customers c ON c.order_id=o.id
      WHERE o.id=? AND o.owner=? AND o.request_key=? AND p.livemode=?
    `).bind(orderId,owner,requestKey,expectedDatabaseLivemode(mode)).first();
    if(!row || row.fingerprint!==row.accepted_fingerprint || row.accepted_owner!==owner ||
       row.discount_type!=="TRAVEL" || row.expected_total_cents!==row.total_cents ||
       !/^[a-f0-9]{64}$/.test(row.request_hash||"") ||
       typeof row.snapshot_json!=="string" || row.snapshot_json.length>32768 ||
       await snapshotHash(row.snapshot_json)!==row.snapshot_hash ||
       row.age!==1 || row.terms!==1 || row.privacy!==1 || row.final!==1)
        throw Error("Reservation identity unavailable");
    const q=JSON.parse(row.snapshot_json);
    if(q.mode!==mode || q.owner!==owner || q.discount_type!=="TRAVEL" ||
       q.delivery!=="CHAYNOVA" || q.service!=="DIRECT" ||
       q.final_sale_required!==true || q.address!==row.delivery_address ||
       q.total_cents!==row.total_cents || q.discount_bp!==row.discount_bp ||
       !Number.isSafeInteger(q.code_id) || q.code_id<1)
        throw Error("Reservation identity unavailable");
    const lines=JSON.parse(q.cart);
    if(!Array.isArray(lines) || !lines.length || lines.length>20 ||
       lines.some(x=>!Array.isArray(x)||x.length!==2||!x.every(Number.isSafeInteger)||x[0]<1||x[1]<1))
        throw Error("Reservation identity unavailable");
    const customer=validateCustomerDelivery({
        name:row.customer_name,email:row.customer_email,phone:row.customer_phone,
        address:parseStoredAddress(row.delivery_address),
        delivery_instructions:row.delivery_instructions,delivery_arrangement:row.delivery_arrangement
    });
    const request={key:requestKey,quote:row.quote_id,lines,other:false,code:q.code_id,
        policy:row.policy_id,confirmed:row.fingerprint,address:q.address,
        acks:{age:true,terms:true,privacy:true,final:true}};
    const digest=await sessionHash(token);
    if(await checkoutRequestHash(request,customer,digest)!==row.request_hash)
        throw Error("Reservation identity unavailable");
    return row.request_hash;
}
