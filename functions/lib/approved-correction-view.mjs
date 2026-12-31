// Candidate read-only projection. Only the pinned completed order uses it.
const TARGET='a65a5ecb-6bc7-4a51-a10d-5389c3e0c10b';
export async function projectApprovedDelivery(db,order,customer){
    if(order?.order_id!==TARGET)return customer;
    const row=await db.prepare(`
        SELECT a.recipient_name,a.original_address,a.corrected_address,a.delivery_instructions,a.delivery_arrangement
        FROM phase1_approved_delivery_corrections a
        JOIN completed_orders c ON c.order_id=a.order_id
        JOIN checkout_payments p ON p.order_id=a.order_id
        JOIN order_fulfillment f ON f.order_id=a.order_id
        JOIN orders o ON o.id=a.order_id
        JOIN local_quote_snapshots q ON q.quote_id=o.quote_id
        WHERE a.order_id=? AND p.status='PAID' AND p.livemode=1 AND c.livemode=1
        AND p.paid_total_cents=a.amount_cents AND c.total_cents=a.amount_cents
        AND p.stripe_session_id=a.stripe_session_id AND c.stripe_session_id=a.stripe_session_id
        AND p.stripe_payment_intent_id=a.stripe_payment_intent_id AND c.stripe_payment_intent_id=a.stripe_payment_intent_id
        AND q.snapshot_hash=a.snapshot_hash AND f.shipping_address=a.corrected_address
    `).bind(TARGET).first();
    if(!customer||!row||row.original_address!==customer.delivery_address||row.corrected_address!==order.shipping_address||typeof row.recipient_name!=='string'||!row.recipient_name.trim()){
        throw Error('Approved corrected delivery record unavailable; do not print or fulfill');
    }
    // Preserve purchaser identity/phone/email; shipping recipient is distinct.
    return {...customer,recipient_name:row.recipient_name,delivery_address:row.corrected_address,
      delivery_instructions:row.delivery_instructions,delivery_arrangement:row.delivery_arrangement,
      delivery_corrected:true};
}
