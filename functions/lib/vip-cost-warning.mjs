import {discountedUnitCents} from "./checkout-pricing.mjs";

export function evaluateVipCost(rows,bp){

    if(!Array.isArray(rows) ||
       !Number.isSafeInteger(bp) ||
       bp<1 || bp>10000){
        throw Error("Invalid discount cost review");
    }

    const belowCost=[];
    const unknownCost=[];
    let checked=0;

    for(const row of rows){

        const price=row.regular_price_cents;
        const landed=row.landed_cost_cents;
        const purchase=row.purchase_cost_cents;

        if(![price,landed,purchase].every(
            value=>Number.isSafeInteger(value) &&
                   value>=0 &&
                   value<=1000000000
        )){
            throw Error("Invalid merchandise cost record");
        }

        checked++;

        if(price===0 || landed===0 || landed<purchase){
            unknownCost.push({
                sku:String(row.sku),
                reason:"Missing or inconsistent landed cost or price"
            });
            continue;
        }

        const discounted=discountedUnitCents(price,bp);

        if(discounted<landed){
            belowCost.push({
                sku:String(row.sku),
                regular_price_cents:price,
                landed_cost_cents:landed,
                estimated_sale_cents:discounted,
                estimated_loss_cents:landed-discounted
            });
        }
    }

    return {
        discount_bp:bp,
        checked_variants:checked,
        below_cost:belowCost,
        unknown_cost:unknownCost,
        warning_required:
            checked===0 ||
            belowCost.length>0 ||
            unknownCost.length>0,
        outbound_shipping_included:false,
        payment_fees_included:false
    };
}

export async function reviewVipCost(db,bp){

    if(!db || typeof db.prepare!=="function"){
        throw Error("Cost review database unavailable");
    }

    const result=await db.prepare(`
        SELECT v.sku,
               v.regular_price_cents,
               v.landed_cost_cents,
               v.purchase_cost_cents
        FROM product_variants v
        JOIN products p ON p.id=v.product_id
        WHERE v.active=1
          AND p.active=1
          AND v.stock_quantity>v.reserved_quantity
        ORDER BY v.sku
    `).all();

    if(result.success!==true ||
       !Array.isArray(result.results)){
        throw Error("Merchandise cost review unavailable");
    }

    return evaluateVipCost(result.results,bp);
}
