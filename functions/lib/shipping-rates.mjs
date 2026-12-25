const SERVICES = Object.freeze({
  usps_ground_advantage: "GROUND_ADVANTAGE",
  usps_priority: "PRIORITY"
});

export function amountToCents(amount) {
  if (
    typeof amount !== "string" ||
    !/^\d{1,6}(\.\d{1,2})?$/.test(amount)
  ) {
    throw new Error("Invalid shipping amount.");
  }

  const [whole, fraction = ""] = amount.split(".");
  const cents =
    Number(whole) * 100 +
    Number(fraction.padEnd(2, "0"));

  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new Error("Invalid shipping charge.");
  }

  return cents;
}

export function normalizeShippingRates(data) {
  if (
    !data ||
    data.status !== "success" ||
    data.mode !== "TEST" ||
    !Array.isArray(data.rates)
  ) {
    throw new Error("Shipping rates unavailable.");
  }

  const selected = new Map();

  for (const rate of data.rates) {
    if (
      !rate ||
      rate.carrier !== "USPS" ||
      rate.currency !== "USD" ||
      !Object.hasOwn(SERVICES, rate.service_code) ||
      typeof rate.rate_id !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(rate.rate_id)
    ) {
      continue;
    }

    let cents;

    try {
      cents = amountToCents(rate.amount);
    } catch {
      continue;
    }

    const service = SERVICES[rate.service_code];

    const normalized = {
      carrier: "USPS",
      service,
      service_code: rate.service_code,
      cents,
      currency: "USD",
      rate_id: rate.rate_id,
      estimated_days:
        Number.isSafeInteger(rate.estimated_days) &&
        rate.estimated_days >= 0
          ? rate.estimated_days
          : null
    };

    const previous = selected.get(service);

    if (!previous || cents < previous.cents) {
      selected.set(service, normalized);
    }
  }

  if (!selected.size) {
    throw new Error("No valid USPS rates.");
  }

  return [...selected.values()].sort(
    (a, b) =>
      Number(b.service === "GROUND_ADVANTAGE") -
      Number(a.service === "GROUND_ADVANTAGE")
  );
}
