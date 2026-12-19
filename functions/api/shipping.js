
import {
  json,
  requirePurchasing
} from "../_shared/purchasing.js";

export async function onRequestGet(context) {
  const { request, env } = context;

  try {
    // Enforce server-side purchasing restrictions.
    const guard = await requirePurchasing(env);

    if (!guard.allowed) {
      return guard.response;
    }

    // Verify the shipping service binding.
    if (!env.SHIPPING_API) {
      return json({
        status: "error",
        message: "Shipping service is not configured."
      }, 503);
    }

    const url = new URL(request.url);

    const workerURL = new URL(
      "https://chaynova-shipping.mikebewise.workers.dev/rates"
    );

    workerURL.search = url.search;

    const response = await env.SHIPPING_API.fetch(
      workerURL.toString(),
      {
        method: "GET",
        headers: {
          "CF-Connecting-IP":
            request.headers.get("CF-Connecting-IP") || "unknown"
        }
      }
    );

    return new Response(response.body, {
      status: response.status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store, max-age=0",
        "X-Content-Type-Options": "nosniff"
      }
    });

  } catch (error) {
    console.error("CHAYNOVA shipping service error.");

    return json({
      status: "error",
      message: "Shipping service temporarily unavailable."
    }, 502);
  }
}
