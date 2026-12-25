import {
  normalizeShippingRates
} from "./shipping-rates.mjs";

const MAX_RESPONSE_BYTES = 65536;

export function buildShippingWorkerRequest(
  shipment,
  destination
) {
  if (!shipment ||
      shipment.status !== "candidate" ||
      shipment.shipping_allowed !== true ||
      shipment.fit_confirmed !== true) {
    throw new Error(
      "Shipment is not approved for shipping."
    );
  }

  const p = shipment.parcel;

  if (!p ||
      p.distance_unit !== "in" ||
      p.mass_unit !== "g") {
    throw new Error("Invalid parcel units.");
  }

  for (const key of [
    "length", "width", "height", "weight"
  ]) {
    if (typeof p[key] !== "string" ||
        !/^\d+(\.\d+)?$/.test(p[key]) ||
        !Number.isFinite(Number(p[key])) ||
        Number(p[key]) <= 0) {
      throw new Error("Invalid parcel measurement.");
    }
  }

  if ([p.length, p.width, p.height]
      .some(v => Number(v) > 200)) {
    throw new Error("Invalid parcel dimensions.");
  }

  if (!Number.isSafeInteger(
        shipment.total_weight_grams
      ) ||
      Number(p.weight) !==
        shipment.total_weight_grams ||
      Number(p.weight) > 31751) {
    throw new Error("Invalid parcel weight.");
  }

  if (!destination ||
      destination.country !== "US" ||
      typeof destination.postal_code !== "string" ||
      !/^\d{5}(-\d{4})?$/.test(
        destination.postal_code
      ) ||
      typeof destination.state !== "string" ||
      !/^[A-Z]{2}$/.test(destination.state) ||
      typeof destination.city !== "string" ||
      !destination.city.trim() ||
      destination.city.length > 100 ||
      typeof destination.line1 !== "string" ||
      !destination.line1.trim() ||
      destination.line1.length > 100 ||
      (destination.line2 !== undefined &&
       (typeof destination.line2 !== "string" ||
        destination.line2.length > 100))) {
    throw new Error("Invalid shipping destination.");
  }

  return {
    mode: "TEST",
    destination: {
      street1: destination.line1,
      street2: destination.line2 || "",
      city: destination.city,
      state: destination.state,
      zip: destination.postal_code,
      country: "US"
    },
    parcel: {
      length: p.length,
      width: p.width,
      height: p.height,
      weight: p.weight,
      distance_unit: "in",
      mass_unit: "g"
    }
  };
}

export async function requestTestShippingRates(
  env,
  shipment,
  destination
) {
  const payload = buildShippingWorkerRequest(
    shipment,
    destination
  );

  if (!env?.SHIPPING_API ||
      typeof env.SHIPPING_API.fetch !== "function") {
    throw new Error("Shipping service unavailable.");
  }

  if (typeof env.SHIPPING_INTERNAL_SECRET !== "string" ||
      env.SHIPPING_INTERNAL_SECRET.length < 32) {
    throw new Error("Shipping authentication unavailable.");
  }

  const response = await env.SHIPPING_API.fetch(
    "https://shipping.internal/internal/rates",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shipping-Internal-Secret":
          env.SHIPPING_INTERNAL_SECRET
      },
      body: JSON.stringify(payload)
    }
  );

  if (!response.ok) {
    throw new Error("Shipping service request failed.");
  }

  const contentType =
    response.headers.get("content-type") || "";

  if (!contentType.includes("application/json")) {
    throw new Error("Invalid shipping response.");
  }

  const reader = response.body?.getReader();

  if (!reader) {
    throw new Error("Missing shipping response.");
  }

  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";

  try {
    while (true) {
      const {done, value} = await reader.read();

      if (done) break;

      bytes += value.byteLength;

      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("Shipping response too large.");
      }

      text += decoder.decode(value, {stream: true});
    }

    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }

  return normalizeShippingRates(JSON.parse(text));
}
