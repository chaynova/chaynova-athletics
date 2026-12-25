import {liveRuntimeOrSimulation} from "./payment-runtime.mjs";

import {
    resolvePaymentMode,
    requirePaymentMode,
    validateStripeKey,
    validateStripeObjectMode
} from "./payment-mode.mjs";

import {
    stripeRequest
} from "./stripe-api.mjs";

import {
    normalizeAddress
} from "./checkout-address.mjs";

function validCents(value) {
    return Number.isSafeInteger(value) &&
        value >= 0;
}

function validTaxCode(value) {
    return typeof value === "string" &&
        /^txcd_[0-9]{8}$/.test(value);
}

// All pricing and tax classifications must originate
// from trusted server-side sources.

export function buildTaxParams({
    items,
    address,
    shippingCents,
    shippingTaxCode,
    delivery
}) {
    if (
        !Array.isArray(items) ||
        !items.length ||
        items.length > 20 ||
        !validCents(shippingCents) ||
        !["USPS","CHAYNOVA"].includes(delivery) ||
        (
            delivery === "CHAYNOVA" &&
            shippingCents !== 0
        ) ||
        (
            delivery === "USPS" &&
            shippingCents === 0
        )
    ) {
        throw new Error("Invalid tax context.");
    }

    const destination = normalizeAddress(address);

    const params = {
        currency:"usd",
        "customer_details[address_source]":"shipping"
    };

    for (const [key,value] of
        Object.entries(destination)) {

        if (value !== "") {
            params[
                `customer_details[address][${key}]`
            ] = value;
        }
    }

    let subtotal = 0;
    let quantity = 0;

    const seen = new Set();

    items.forEach((item,index)=>{
        if (
            !Number.isSafeInteger(item.variant_id) ||
            item.variant_id < 1 ||
            seen.has(item.variant_id) ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1 ||
            item.quantity > 100 ||
            !validCents(item.unit_cents) ||
            !validTaxCode(item.tax_code)
        ) {
            throw new Error("Invalid tax merchandise.");
        }

        seen.add(item.variant_id);

        const amount =
            item.unit_cents * item.quantity;

        if (!validCents(amount)) {
            throw new Error("Invalid line amount.");
        }

        subtotal += amount;
        quantity += item.quantity;

        if (
            !validCents(subtotal) ||
            quantity > 100
        ) {
            throw new Error("Tax calculation limit exceeded.");
        }

        const prefix = `line_items[${index}]`;

        params[`${prefix}[amount]`] =
            String(amount);

        params[`${prefix}[quantity]`] =
            String(item.quantity);

        params[`${prefix}[reference]`] =
            `variant-${item.variant_id}`;

        params[`${prefix}[tax_code]`] =
            item.tax_code;

        params[`${prefix}[tax_behavior]`] =
            "exclusive";
    });

    if (shippingCents > 0) {
        if (!validTaxCode(shippingTaxCode)) {
            throw new Error("Shipping tax code required.");
        }

        params["shipping_cost[amount]"] =
            String(shippingCents);

        params["shipping_cost[tax_code]"] =
            shippingTaxCode;

        params["shipping_cost[tax_behavior]"] =
            "exclusive";
    }

    if (
        !validCents(subtotal + shippingCents) ||
        subtotal + shippingCents <= 0
    ) {
        throw new Error("Invalid tax calculation amount.");
    }

    return {
        params,
        subtotal,
        shippingCents
    };
}

export function validateTaxCalculation(
    result,
    expected,
    now = Math.floor(Date.now()/1000),
    mode="TEST"
) {
    requirePaymentMode(mode);
    if (
        !result ||
        result.object !== "tax.calculation" ||
        !validateStripeObjectMode(result,mode) ||
        result.currency !== "usd" ||
        typeof result.id !== "string" ||
        !/^taxcalc_[A-Za-z0-9_]+$/.test(result.id) ||
        !Number.isSafeInteger(result.expires_at) ||
        result.expires_at <= now ||
        !validCents(result.tax_amount_exclusive) ||
        result.tax_amount_inclusive !== 0 ||
        !validCents(result.amount_total) ||
        !validCents(expected?.subtotal) ||
        !validCents(expected?.shippingCents)
    ) {
        throw new Error("Unexpected Stripe Tax calculation.");
    }

    const expectedTotal =
        expected.subtotal +
        expected.shippingCents +
        result.tax_amount_exclusive;

    if (
        !validCents(expectedTotal) ||
        result.amount_total !== expectedTotal
    ) {
        throw new Error("Stripe Tax total mismatch.");
    }

    return {
        mode,
        calculation_id:result.id,
        taxCents:result.tax_amount_exclusive,
        taxableSubtotal:expected.subtotal,
        shippingCents:expected.shippingCents,
        totalCents:result.amount_total,
        expires:result.expires_at
    };
}

// Default transport stays TEST-only; injected transport is for offline simulation.
export function createTaxCalculator({request=stripeRequest}={}){
    return async function calculateTax(env,input){
        const mode=resolvePaymentMode(env);

        if(mode==="LIVE" && !liveRuntimeOrSimulation(env,request!==stripeRequest)){
            throw Error("LIVE tax calculation disabled");
        }

        if (!validateStripeKey(env?.STRIPE_SECRET_KEY,mode) || input?.mode !== mode) {
            throw new Error("Tax mode or credentials mismatch.");
        }

        const expected = buildTaxParams(input);

        const result = await request(
            env,
            "tax/calculations",
            {
                method:"POST",
                params:expected.params,
                idempotencyKey:
                    "tax-" + crypto.randomUUID()
            }
        );

        return validateTaxCalculation(
            result,
            expected,
            Math.floor(Date.now()/1000),
            mode
        );
    };
}

export const calculateSandboxTax=createTaxCalculator();
