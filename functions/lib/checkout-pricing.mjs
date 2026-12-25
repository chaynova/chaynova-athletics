export function discountedUnitCents(price, bp) {
    if (!Number.isSafeInteger(price) ||
        price < 0 ||
        !Number.isSafeInteger(bp) ||
        bp < 0 ||
        bp > 10000) {
        throw new Error("Invalid pricing input.");
    }

    const numerator = price * (10000 - bp) + 5000;

    if (!Number.isSafeInteger(numerator)) {
        throw new Error("Pricing overflow.");
    }

    return Math.floor(numerator / 10000);
}

export function calculateMerchandise(lines, bp) {
    if (!Array.isArray(lines) ||
        !lines.length ||
        lines.length > 20) {
        throw new Error("Invalid merchandise.");
    }

    const seen = new Set();
    let subtotal = 0;
    let regularSubtotal = 0;
    let quantity = 0;

    const items = lines.map(line => {
        const id = line?.variant_id;
        const qty = line?.quantity;
        const price = line?.regular_price_cents;

        if (!Number.isSafeInteger(id) ||
            id < 1 ||
            seen.has(id) ||
            !Number.isSafeInteger(qty) ||
            qty < 1 ||
            qty > 100) {
            throw new Error("Invalid merchandise line.");
        }

        seen.add(id);
        quantity += qty;

        const unit = discountedUnitCents(price, bp);

        subtotal += unit * qty;
        regularSubtotal += price * qty;

        if (quantity > 100 ||
            !Number.isSafeInteger(subtotal) ||
            !Number.isSafeInteger(regularSubtotal)) {
            throw new Error("Merchandise limit exceeded.");
        }

        return {
            variant_id: id,
            quantity: qty,
            regular_price_cents: price,
            unit_cents: unit,
            line_cents: unit * qty
        };
    });

    return {
        items,
        quantity,
        discount_bp: bp,
        regular_subtotal_cents: regularSubtotal,
        discount_cents: regularSubtotal - subtotal,
        subtotal_cents: subtotal
    };
}
