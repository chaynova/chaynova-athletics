export const PAYMENT_HOLD_SECONDS=1860;

export async function resolveStoredTaxCode(
    db,variantId
){
    if(
        !Number.isSafeInteger(variantId) ||
        variantId<=0
    ){
        throw Error("Invalid tax classification request");
    }

    const row=await db.prepare(`
        SELECT tax_code
        FROM local_product_tax_codes
        WHERE variant_id=?
    `).bind(variantId).first();

    if(
        !row ||
        typeof row.tax_code!=="string" ||
        !/^txcd_[0-9]{8}$/.test(row.tax_code)
    ){
        throw Error("Product tax classification unavailable");
    }

    return row.tax_code;
}

export function appendPaymentResourceGuards(
    guard,snapshot
){
    if(
        typeof guard!=="function" ||
        !snapshot ||
        !Array.isArray(snapshot.items) ||
        !snapshot.items.length
    ){
        throw Error("Invalid payment resources");
    }

    for(const item of snapshot.items){

        if(
            !Number.isSafeInteger(item.variant_id) ||
            item.variant_id<=0 ||
            !/^txcd_[0-9]{8}$/.test(item.tax_code)
        ){
            throw Error("Invalid product tax classification");
        }

        guard(
            `EXISTS(
                SELECT 1
                FROM local_product_tax_codes
                WHERE variant_id=?
                    AND tax_code=?
            )`,
            item.variant_id,
            item.tax_code
        );
    }

    if(snapshot.delivery==="USPS"){

        if(
            !Number.isSafeInteger(snapshot.package_id) ||
            snapshot.package_id<=0
        ){
            throw Error("Invalid package reservation");
        }

        guard(
            `EXISTS(
                SELECT 1
                FROM shipping_packages p
                WHERE p.id=?
                    AND p.active=1
                    AND p.verified=1
                    AND p.auto_select=1
                    AND p.stock_quantity>(
                        SELECT coalesce(sum(r.quantity),0)
                        FROM local_package_reservations r
                        WHERE r.package_id=p.id
                    )
            )`,
            snapshot.package_id
        );

    }else if(
        snapshot.delivery!=="CHAYNOVA" ||
        snapshot.package_id!==null
    ){
        throw Error("Invalid delivery reservation");
    }
}

export function appendPackageReservation(
    batch,db,orderId,snapshot,now
){
    if(
        !Array.isArray(batch) ||
        typeof orderId!=="string" ||
        !orderId.length ||
        !Number.isSafeInteger(now) ||
        now<0 ||
        !snapshot
    ){
        throw Error("Invalid package reservation request");
    }

    if(snapshot.delivery==="CHAYNOVA"){

        if(snapshot.package_id!==null){
            throw Error("Unexpected USPS package");
        }

        return;
    }

    if(
        snapshot.delivery!=="USPS" ||
        !Number.isSafeInteger(snapshot.package_id) ||
        snapshot.package_id<=0
    ){
        throw Error("Invalid package reservation");
    }

    batch.push(
        db.prepare(`
            INSERT INTO local_package_reservations
            (order_id,package_id,quantity,created_at)
            VALUES (?,?,1,?)
        `).bind(
            orderId,
            snapshot.package_id,
            now
        )
    );
}
