import { selectPackage } from "./package-selection.js";

export async function prepareShipment(db, items) {
  const result = await selectPackage(db, items);

  if (result.status !== "candidate") {
    return {
      status: "unavailable",
      reason: "No eligible shipping package.",
      shipping_allowed: false
    };
  }

  const dimensions = [
    result.length_inches,
    result.width_inches,
    result.height_inches
  ];

  if (!dimensions.every(
    n => Number.isFinite(n) && n > 0 && n <= 200
  )) {
    throw new Error("Invalid package dimensions.");
  }

  const grams = result.total_weight_grams;

  if (!Number.isSafeInteger(grams) || grams <= 0) {
    throw new Error("Invalid shipment weight.");
  }

  return {
    status: "candidate",
    shipping_allowed: false,
    fit_confirmed: false,
    package_id: result.package_id,
    package_code: result.package_code,
    quantity: result.quantity,
    merchandise_weight_grams:
      result.merchandise_weight_grams,
    packaging_weight_grams:
      result.packaging_weight_grams,
    total_weight_grams: grams,
    parcel: {
      length: String(result.length_inches),
      width: String(result.width_inches),
      height: String(result.height_inches),
      distance_unit: "in",
      weight: String(grams),
      mass_unit: "g"
    }
  };
}
