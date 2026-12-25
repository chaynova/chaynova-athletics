import {
  prepareShipment
} from "./authoritative-packaging.mjs";

import {
  requestTestShippingRates
} from "./shipping-worker.mjs";

import {
  canonicalCart,
  persistTestShippingQuote
} from "./shipping-quote.mjs";

const SERVICES = new Set([
  "GROUND_ADVANTAGE",
  "PRIORITY"
]);

function validCents(value) {
  return Number.isSafeInteger(value) &&
    value >= 0;
}

// Internal TEST-only orchestration.
// Dependencies are server-controlled.
// Never expose dependency injection to customers.

export function createTestShippingWorkflow({
  prepare = prepareShipment,
  requestRates = requestTestShippingRates,
  persist = persistTestShippingQuote,
  normalizeAddress,
  calculateTax
} = {}) {

  if (typeof normalizeAddress !== "function" ||
      typeof calculateTax !== "function") {
    throw new Error(
      "Trusted address and tax services required."
    );
  }

  return async function createQuote(
    db,
    env,
    input
  ) {
    if (!input || input.mode !== "TEST") {
      throw new Error("TEST mode required.");
    }

    const {
      sessionHash,
      items,
      destination,
      service = "GROUND_ADVANTAGE"
    } = input;

    if (typeof sessionHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(sessionHash)) {
      throw new Error("Invalid session.");
    }

    if (!SERVICES.has(service)) {
      throw new Error("Unsupported shipping service.");
    }

    const cart = canonicalCart(items);

    const now = Math.floor(Date.now() / 1000);

    const session = await db.prepare(`
      SELECT owner, vip, address, expires
      FROM local_sessions
      WHERE token_hash = ?
        AND expires >= ?
        AND length(owner) > 0
    `).bind(
      sessionHash,
      now + 900
    ).first();

    if (!session) {
      throw new Error("Customer session unavailable.");
    }

    const normalized = await normalizeAddress(
      destination
    );

    if (!normalized ||
        typeof normalized.canonical !== "string" ||
        !normalized.canonical.length ||
        normalized.canonical.length > 300 ||
        normalized.destination?.country !== "US") {
      throw new Error("Invalid normalized address.");
    }

    const shipment = await prepare(db, items);

    if (!shipment ||
        shipment.status !== "candidate" ||
        shipment.shipping_allowed !== true ||
        shipment.fit_confirmed !== true) {
      throw new Error(
        "Verified shipping package unavailable."
      );
    }

    const rates = await requestRates(
      env,
      shipment,
      normalized.destination
    );

    if (!Array.isArray(rates)) {
      throw new Error("Shipping rates unavailable.");
    }

    const selected = rates.find(
      rate => rate.service === service
    );

    if (!selected ||
        selected.carrier !== "USPS" ||
        selected.currency !== "USD" ||
        !validCents(selected.cents) ||
        selected.cents === 0) {
      throw new Error(
        "Selected shipping service unavailable."
      );
    }

    const tax = await calculateTax({
      db,
      session,
      items,
      cart,
      address: normalized.canonical,
      shippingCents: selected.cents,
      delivery: "USPS"
    });

    if (!tax ||
        !validCents(tax.taxCents) ||
        !validCents(tax.taxableSubtotal)) {
      throw new Error(
        "Authoritative tax context unavailable."
      );
    }

    const quote = await persist(db, {
      sessionHash,
      items,
      address: normalized.canonical,
      rate: selected,
      taxCents: tax.taxCents,
      taxableSubtotal: tax.taxableSubtotal,
      mode: "TEST"
    });

    return {
      ...quote,
      package_code: shipment.package_code,
      total_weight_grams:
        shipment.total_weight_grams,
      estimated_days: selected.estimated_days
    };
  };
}
