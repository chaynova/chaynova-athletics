
/*
 * CHAYNOVA ATHLETICS
 * Private Shipping Worker Connectivity Diagnostic
 * Version 1.0
 *
 * Administrator access only.
 * No shipping quote or database modification.
 */

import { json } from "../../_shared/purchasing.js";

async function authorized(request, env) {
  const secret = env.CHAYNOVA_ADMIN_SECRET;
  const header = request.headers.get("Authorization") || "";

  if (!secret || !header.startsWith("Bearer ")) {
    return false;
  }

  const encoder = new TextEncoder();

  const expected = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(secret)
    )
  );

  const supplied = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(header.slice(7))
    )
  );

  let difference = 0;

  for (let i = 0; i < expected.length; i++) {
    difference |= expected[i] ^ supplied[i];
  }

  return difference === 0;
}

export async function onRequest({ request, env }) {
  try {
    // Authenticate before accessing the service binding.
    if (!(await authorized(request, env))) {
      return json({
        status: "error",
        message: "Unauthorized access."
      }, 401);
    }

    // Restrict supported HTTP methods.
    if (request.method !== "GET") {
      return json({
        status: "error",
        message: "Method not allowed."
      }, 405);
    }

    // Verify the internal service binding exists.
    if (!env.SHIPPING_API) {
      return json({
        status: "error",
        service_binding: "SHIPPING_API",
        binding_configured: false,
        connectivity_verified: false,
        message: "Shipping service is not configured."
      }, 503);
    }

    // Fixed internal URL.
    // No customer-supplied parameters are forwarded.
    const workerURL =
      "https://chaynova-shipping.mikebewise.workers.dev/rates";

    // Intentionally omit shipping parameters.
    const response = await env.SHIPPING_API.fetch(
      workerURL,
      {
        method: "GET",
        headers: {
          "CF-Connecting-IP":
            request.headers.get("CF-Connecting-IP") ||
            "unknown"
        }
      }
    );

    const data = await response.json().catch(() => null);

    const verified =
      response.status === 400 &&
      data?.error ===
        "Valid ZIP, city and state are required";

    return json({
      status: verified ? "success" : "error",
      diagnostic: "SHIPPING_WORKER_CONNECTIVITY",
      service_binding: "SHIPPING_API",
      binding_configured: true,
      connectivity_verified: verified,
      worker_http_status: response.status,
      expected_worker_http_status: 400,
      validation_response_matched: verified,
      shipping_quote_requested: false,
      message: verified
        ? "Private Shipping Worker connectivity verified."
        : "Unexpected Shipping Worker response."
    }, verified ? 200 : 502);

  } catch (error) {
    console.error("CHAYNOVA shipping diagnostic error.");

    return json({
      status: "error",
      connectivity_verified: false,
      message: "Unable to verify Shipping Worker connectivity."
    }, 502);
  }
}
