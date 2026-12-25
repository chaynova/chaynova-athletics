import {
    calculateMerchandise
} from "./checkout-pricing.mjs";

import {
    canonicalCart
} from "./shipping-quote.mjs";

export async function loadQuotePricing(
    db,
    items,
    discountBp
) {
    if (!db) {
        throw new Error("Pricing database unavailable.");
    }

    if (
        !Number.isSafeInteger(discountBp) ||
        discountBp < 0 ||
        discountBp > 10000
    ) {
        throw new Error("Invalid discount.");
    }

    const cart = canonicalCart(items);
    const lines = JSON.parse(cart);
    const merchandise = [];

    for (const [variantId,quantity] of lines) {
        const row = await db.prepare(`
            SELECT
                v.regular_price_cents,
                v.stock_quantity,
                v.reserved_quantity
            FROM product_variants v
            JOIN chaynova_variant_readiness vr
                ON vr.variant_id=v.id
            JOIN chaynova_product_readiness pr
                ON pr.product_id=v.product_id
            WHERE v.id=?
                AND v.active=1
                AND vr.ready=1
                AND pr.active=1
                AND pr.ready=1
                AND v.stock_quantity-v.reserved_quantity>=?
        `).bind(variantId,quantity).first();

        if (!row) {
            throw new Error("Product unavailable.");
        }

        merchandise.push({
            variant_id:variantId,
            quantity,
            regular_price_cents:row.regular_price_cents
        });
    }

    return {
        ...calculateMerchandise(
            merchandise,
            discountBp
        ),
        cart,
        discount_bp:discountBp,
        authoritative:true
    };
}
