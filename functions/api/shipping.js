export async function onRequestGet(context) {
  const { request, env } = context;

  try {
    if (!env.SHIPPING_API) {
      return Response.json({
        status: "error",
        message: "Shipping service is not configured."
      }, { status: 503 });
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
        "Content-Type": "application/json",
        "Cache-Control": "no-store"
      }
    });

  } catch (error) {
    return Response.json({
      status: "error",
      message: "Shipping service temporarily unavailable."
    }, { status: 502 });
  }
}
