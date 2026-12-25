import {expectedDatabaseLivemode} from "./payment-mode.mjs";

export function appendCompletionResourceGuards(
    db,batch,orderId,snapshotHash,mode="TEST"
){
    if(
        !/^[A-Za-z0-9-]{1,80}$/.test(orderId||"") ||
        !/^[a-f0-9]{64}$/.test(snapshotHash||"")
    ){
        throw Error("Invalid completion identity");
    }

    const stmt=(sql,...args)=>
        db.prepare(sql).bind(...args);

    const guard=(sql,...args)=>batch.push(
        stmt(
            "INSERT INTO checkout_local_guard(ok) "+
            "SELECT CASE WHEN ("+sql+
            ") THEN 1 ELSE 0 END",
            ...args
        )
    );

    // Require a protected order and its original snapshot.
    guard(`
        EXISTS(
            SELECT 1 FROM orders o
            JOIN checkout_payments p
              ON p.order_id=o.id
            JOIN local_quote_snapshots q
              ON q.quote_id=o.quote_id
            WHERE o.id=?
              AND o.status='HELD'
              AND p.status='REVIEW_REQUIRED'
              AND p.livemode=?
              AND p.stripe_payment_intent_id IS NOT NULL
              AND p.paid_total_cents IS NULL
              AND q.snapshot_hash=?
              AND q.total_cents=p.expected_total_cents
        )
        AND NOT EXISTS(
            SELECT 1 FROM completed_orders
            WHERE order_id=?
        )
    `,orderId,expectedDatabaseLivemode(mode),snapshotHash,orderId);

    // Every order must contain merchandise.
    guard(`
        EXISTS(
            SELECT 1 FROM order_items
            WHERE order_id=?
        )
    `,orderId);

    // Every order item must have its exact reservation.
    guard(`
        NOT EXISTS(
            SELECT 1 FROM order_items i
            LEFT JOIN inventory_reservations r
              ON r.order_id=i.order_id
             AND r.variant_id=i.variant_id
            LEFT JOIN product_variants v
              ON v.id=i.variant_id
            WHERE i.order_id=?
              AND (
                  r.variant_id IS NULL
                  OR r.quantity!=i.quantity
                  OR v.id IS NULL
                  OR v.stock_quantity<r.quantity
                  OR v.reserved_quantity<r.quantity
                  OR v.stock_quantity<v.reserved_quantity
              )
        )
    `,orderId);

    // Reject unexpected inventory reservations.
    guard(`
        NOT EXISTS(
            SELECT 1 FROM inventory_reservations r
            LEFT JOIN order_items i
              ON i.order_id=r.order_id
             AND i.variant_id=r.variant_id
            WHERE r.order_id=?
              AND i.variant_id IS NULL
        )
    `,orderId);

    // Require the original VIP reservation when applicable.
    guard(`
        EXISTS(
            SELECT 1 FROM orders o
            JOIN local_quote_snapshots q
              ON q.quote_id=o.quote_id
            WHERE o.id=?
              AND (
                  (
                      q.code_id IS NULL
                      AND NOT EXISTS(
                          SELECT 1
                          FROM discount_reservations r
                          WHERE r.order_id=o.id
                      )
                  )
                  OR (
                      q.code_id IS NOT NULL
                      AND (
                          SELECT COUNT(*)
                          FROM discount_reservations r
                          WHERE r.order_id=o.id
                      )=1
                      AND EXISTS(
                          SELECT 1
                          FROM discount_reservations r
                          JOIN discount_codes d
                            ON d.id=r.code_id
                          WHERE r.order_id=o.id
                            AND r.code_id=q.code_id
                            AND d.used_count>=0
                            AND d.used_count<d.max_uses
                      )
                  )
              )
        )
    `,orderId);

    // Direct delivery must not consume USPS packaging.
    guard(`
        EXISTS(
            SELECT 1 FROM orders o
            JOIN shipping_quotes s
              ON s.id=o.quote_id
            JOIN local_quote_snapshots q
              ON q.quote_id=o.quote_id
            WHERE o.id=?
              AND (
                  (
                      s.delivery='CHAYNOVA'
                      AND NOT EXISTS(
                          SELECT 1
                          FROM local_package_reservations r
                          WHERE r.order_id=o.id
                      )
                  )
                  OR (
                      s.delivery='USPS'
                      AND (
                          SELECT COUNT(*)
                          FROM local_package_reservations r
                          WHERE r.order_id=o.id
                      )=1
                      AND EXISTS(
                          SELECT 1
                          FROM local_package_reservations r
                          JOIN shipping_packages p
                            ON p.id=r.package_id
                          WHERE r.order_id=o.id
                            AND r.quantity=1
                            AND p.stock_quantity>=1
                            AND r.package_id=json_extract(
                                q.snapshot_json,
                                '$.package_id'
                            )
                      )
                  )
              )
        )
    `,orderId);

    return batch;
}
