
import {
  json,
  requirePromotion
} from "../_shared/purchasing.js";

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    // Enforce server-side purchasing and promotion rules.
    const guard = await requirePromotion(env);

    if (!guard.allowed) {
      return guard.response;
    }

    const body = await request.json().catch(() => null);

    const code = typeof body?.code === "string"
      ? body.code.trim().toUpperCase()
      : "";

    if (!/^[A-Z0-9_-]{1,64}$/.test(code)) {
      return json({
        status: "error",
        message: "Please enter a valid discount code."
      }, 400);
    }

    const discount = await env.CHAYNOVA_DB.prepare(`
      SELECT type, discount_percent,
             free_shipping, delivery_method
      FROM discount_codes
      WHERE code = ?
        AND active = 1
        AND used_count < max_uses
        AND discount_percent BETWEEN 0 AND 100
        AND (
          starts_at IS NULL
          OR datetime(starts_at) <= datetime('now')
        )
        AND (
          expires_at IS NULL
          OR datetime(expires_at) > datetime('now')
        )
      LIMIT 1
    `).bind(code).first();

    if (!discount) {
      return json({
        status: "error",
        message: "Invalid or unavailable discount code."
      }, 400);
    }

    return json({
      company: "CHAYNOVA ATHLETICS",
      status: "success",
      valid: true,
      type: discount.type,
      discount_percent: discount.discount_percent,
      free_shipping: discount.free_shipping === 1,
      delivery_method: discount.delivery_method,
      validation_only: true,
      message: "Discount code is valid."
    });

  } catch (error) {
    console.error("CHAYNOVA discount validation error.");

    return json({
      status: "error",
      message: "Unable to validate discount code."
    }, 500);
  }
}
