export function appendCompletionResourceMutations(
    db,batch,orderId
){
    if(
        typeof orderId!=="string" ||
        !/^[A-Za-z0-9-]{1,80}$/.test(orderId)
    ){
        throw Error("Invalid completion order");
    }

    const stmt=(sql,...args)=>
        db.prepare(sql).bind(...args);

    // Consume reserved USPS packaging, if applicable.
    batch.push(stmt(`
        UPDATE shipping_packages
        SET stock_quantity=stock_quantity-(
            SELECT r.quantity
            FROM local_package_reservations r
            WHERE r.order_id=?
              AND r.package_id=shipping_packages.id
        )
        WHERE id IN (
            SELECT package_id
            FROM local_package_reservations
            WHERE order_id=?
        )
    `,orderId,orderId));

    // Merchandise and VIP reservations are handled
    // by the completed_order_apply database trigger.
    batch.push(stmt(`
        DELETE FROM local_package_reservations
        WHERE order_id=?
    `,orderId));

    return batch;
}
