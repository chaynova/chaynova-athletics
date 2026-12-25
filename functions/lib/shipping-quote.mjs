const SERVICES = new Set([
  "GROUND_ADVANTAGE",
  "PRIORITY"
]);

export const QUOTE_TTL_SECONDS = 900;

export function canonicalCart(items) {
  if (!Array.isArray(items) ||
      !items.length ||
      items.length > 20) {
    throw new Error("Invalid cart.");
  }

  const seen = new Set();
  let quantity = 0;

  const lines = items.map(item => {
    const id = item?.variant_id;
    const qty = item?.quantity;

    if (!Number.isSafeInteger(id) ||
        id < 1 ||
        !Number.isSafeInteger(qty) ||
        qty < 1 ||
        qty > 100 ||
        seen.has(id)) {
      throw new Error("Invalid cart item.");
    }

    seen.add(id);
    quantity += qty;
    return [id, qty];
  });

  if (quantity > 100) {
    throw new Error("Cart quantity exceeded.");
  }

  return JSON.stringify(
    lines.sort((a, b) => a[0] - b[0])
  );
}

function validCents(value) {
  return Number.isSafeInteger(value) &&
    value >= 0;
}

// Internal server-only foundation.
// Never pass raw customer request data here.
// Address, rate and tax must be established
// by trusted server-side integration.

export async function persistTestShippingQuote(
  db,
  {
    sessionHash,
    items,
    address,
    rate,
    taxCents,
    taxableSubtotal,
    mode
  }
) {
  if (mode !== "TEST") {
    throw new Error("TEST mode required.");
  }

  if (typeof sessionHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(sessionHash)) {
    throw new Error("Invalid session.");
  }

  if (typeof address !== "string" ||
      !address.length ||
      address.length > 300) {
    throw new Error("Invalid address.");
  }

  if (!rate ||
      rate.carrier !== "USPS" ||
      rate.currency !== "USD" ||
      !SERVICES.has(rate.service) ||
      !validCents(rate.cents) ||
      rate.cents === 0) {
    throw new Error("Invalid shipping rate.");
  }

  if (!validCents(taxCents) ||
      !validCents(taxableSubtotal)) {
    throw new Error("Invalid tax context.");
  }

  const cart = canonicalCart(items);
  const now = Math.floor(Date.now() / 1000);
  const expires = now + QUOTE_TTL_SECONDS;
  const id = crypto.randomUUID();

  await db.batch([
    db.prepare(`
      INSERT INTO shipping_quotes
      (id, owner, cart, delivery, cents, expires)
      VALUES (
        ?,
        (
          SELECT owner
          FROM local_sessions
          WHERE token_hash = ?
            AND expires >= ?
            AND length(owner) > 0
        ),
        ?, 'USPS', ?, ?
      )
    `).bind(
      id,
      sessionHash,
      expires,
      cart,
      rate.cents,
      expires
    ),

    db.prepare(`
      INSERT INTO local_quote_context
      (
        quote_id,
        address,
        service,
        tax_cents,
        taxable_subtotal
      )
      VALUES (?, ?, ?, ?, ?)
    `).bind(
      id,
      address,
      rate.service,
      taxCents,
      taxableSubtotal
    )
  ]);

  return {
    status: "success",
    mode: "TEST",
    quote_id: id,
    delivery: "USPS",
    service: rate.service,
    shipping_cents: rate.cents,
    tax_cents: taxCents,
    expires
  };
}
