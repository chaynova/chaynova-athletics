const ZIP_PATTERN = /^\d{5}$/;

export function normalizeDeliveryZip(value) {
    if (typeof value !== "string") {
        throw Error("Invalid delivery ZIP");
    }

    const clean = value.trim();

    if (!/^\d{5}(?:-\d{4})?$/.test(clean)) {
        throw Error("Invalid delivery ZIP");
    }

    return clean.slice(0, 5);
}

export function validateLocalDeliveryZips(values) {
    if (!Array.isArray(values) || values.length > 10000) {
        throw Error("Invalid local delivery configuration");
    }

    const result = new Set();

    for (const value of values) {
        if (typeof value !== "string" ||
            !ZIP_PATTERN.test(value)) {
            throw Error("Invalid configured ZIP");
        }

        result.add(value);
    }

    return Object.freeze([...result].sort());
}

export function resolveTravelDelivery({
    authorization,
    verifiedAddress,
    localDeliveryZips,
    uspsEligible
}) {
    if (!authorization ||
        authorization.discount_type !== "TRAVEL" ||
        authorization.free_shipping !== true ||
        authorization.authorized !== true) {
        throw Error("Authorized TRAVEL session required");
    }

    if (!verifiedAddress ||
        verifiedAddress.verified !== true ||
        verifiedAddress.country !== "US") {
        throw Error("Verified US delivery address required");
    }

    const zip = normalizeDeliveryZip(
        verifiedAddress.postal_code
    );

    const local = validateLocalDeliveryZips(
        localDeliveryZips
    );

    if (local.includes(zip)) {
        return Object.freeze({
            delivery_method: "CHAYNOVA",
            service: "DIRECT",
            postal_code: zip,
            shipping_cents: 0,
            shipping_paid_by: "CHAYNOVA"
        });
    }

    if (uspsEligible !== true) {
        throw Error("USPS delivery unavailable");
    }

    return Object.freeze({
        delivery_method: "USPS",
        service: "GROUND_ADVANTAGE",
        postal_code: zip,
        shipping_cents: 0,
        shipping_paid_by: "CHAYNOVA"
    });
}

export function verifyTravelShippingExpense(route, rate) {
    if (!route ||
        route.shipping_cents !== 0 ||
        route.shipping_paid_by !== "CHAYNOVA") {
        throw Error("Invalid free delivery route");
    }

    if (route.delivery_method === "CHAYNOVA" &&
        route.service === "DIRECT") {
        if (rate !== null) {
            throw Error("Unexpected carrier rate");
        }

        return Object.freeze({
            customer_shipping_cents: 0,
            carrier_expense_cents: null,
            carrier_rate_id: null
        });
    }

    if (route.delivery_method !== "USPS" ||
        route.service !== "GROUND_ADVANTAGE" ||
        !rate ||
        rate.carrier !== "USPS" ||
        rate.service !== "GROUND_ADVANTAGE" ||
        !Number.isSafeInteger(rate.cents) ||
        rate.cents <= 0 ||
        typeof rate.id !== "string" ||
        !rate.id.trim()) {
        throw Error("Invalid USPS Ground Advantage rate");
    }

    return Object.freeze({
        customer_shipping_cents: 0,
        carrier_expense_cents: rate.cents,
        carrier_rate_id: rate.id
    });
}
