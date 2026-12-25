import {
    normalizeDeliveryZip,
    validateLocalDeliveryZips
} from "./travel-delivery-routing.mjs";

export async function buildTravelShippingCandidate({
    mode,
    authorization,
    verifiedAddress,
    localDeliveryZips,
    prepareShipment,
    requestRates
}) {
    if (mode !== "TEST") {
        throw Error("TEST-only shipping adapter");
    }

    if (
        authorization?.discount_type !== "TRAVEL" ||
        authorization?.free_shipping !== true ||
        authorization?.authorized !== true
    ) {
        throw Error("TRAVEL authorization required");
    }

    if (
        verifiedAddress?.verified !== true ||
        verifiedAddress?.country !== "US"
    ) {
        throw Error("Verified US address required");
    }

    const zip = normalizeDeliveryZip(
        verifiedAddress.postal_code
    );

    if (!zip) throw Error("Invalid ZIP");

    const zips = validateLocalDeliveryZips(
        localDeliveryZips
    );

    if (zips.includes(zip)) {
        return Object.freeze({
            delivery: "CHAYNOVA",
            service: "DIRECT",
            shipping_cents: 0,
            carrier_expense_cents: null,
            shipping_rate_id: null,
            shipping_paid_by: "CHAYNOVA",
            shipment: null,
            payment_allowed: false
        });
    }

    if (
        typeof prepareShipment !== "function" ||
        typeof requestRates !== "function"
    ) {
        throw Error("Trusted shipping services required");
    }

    const shipment = await prepareShipment();

    if (
        shipment?.status !== "candidate" ||
        shipment.shipping_allowed !== true ||
        shipment.fit_confirmed !== true
    ) {
        throw Error("Verified package required");
    }

    const rates = await requestRates(shipment);

    if (!Array.isArray(rates)) {
        throw Error("Shipping rates unavailable");
    }

    const eligible = rates.filter(rate =>
        rate?.carrier === "USPS" &&
        rate.service === "GROUND_ADVANTAGE" &&
        rate.currency === "USD" &&
        Number.isSafeInteger(rate.cents) &&
        rate.cents > 0 &&
        typeof rate.rate_id === "string" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(rate.rate_id)
    ).sort((a,b) => a.cents-b.cents);

    if (!eligible.length) {
        throw Error("Ground Advantage unavailable");
    }

    const rate = eligible[0];

    return Object.freeze({
        delivery: "USPS",
        service: "GROUND_ADVANTAGE",
        shipping_cents: 0,
        carrier_expense_cents: rate.cents,
        shipping_rate_id: rate.rate_id,
        shipping_paid_by: "CHAYNOVA",
        shipment,
        payment_allowed: false
    });
}
