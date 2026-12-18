
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif"
]);

function errorResponse(message, status = 404) {
  return new Response(
    JSON.stringify({
      status: "error",
      message
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      }
    }
  );
}

export async function onRequest(context) {
  const { request, env } = context;

  if (!["GET", "HEAD"].includes(request.method)) {
    return new Response("Method not allowed", {
      status: 405,
      headers: {
        "Allow": "GET, HEAD",
        "Cache-Control": "no-store"
      }
    });
  }

  try {
    const url = new URL(request.url);
    const rawId = url.searchParams.get("id") || "";

    if (!/^[1-9]\d*$/.test(rawId)) {
      return errorResponse("Valid image ID required.", 400);
    }

    const imageId = Number(rawId);

    if (!Number.isSafeInteger(imageId)) {
      return errorResponse("Valid image ID required.", 400);
    }

    if (!env.CHAYNOVA_DB || !env.PRODUCT_IMAGES) {
      return errorResponse("Image service unavailable.", 503);
    }

    const image = await env.CHAYNOVA_DB.prepare(`
      SELECT
        i.id,
        i.product_id,
        i.object_key,
        i.content_type
      FROM product_images AS i
      INNER JOIN products AS p
        ON p.id = i.product_id
      WHERE i.id = ?
        AND i.active = 1
        AND p.active = 1
      LIMIT 1
    `).bind(imageId).first();

    if (!image) {
      return errorResponse("Image not found.");
    }

    if (!ALLOWED_IMAGE_TYPES.has(image.content_type)) {
      return errorResponse("Image not found.");
    }

    if (
      !image.object_key ||
      !image.object_key.startsWith(
        `products/${image.product_id}/`
      )
    ) {
      return errorResponse("Image not found.");
    }

    const object = request.method === "HEAD"
      ? await env.PRODUCT_IMAGES.head(image.object_key)
      : await env.PRODUCT_IMAGES.get(image.object_key);

    if (!object) {
      return errorResponse("Image not found.");
    }

    const headers = new Headers();

    headers.set("Content-Type", image.content_type);
    headers.set("Content-Length", String(object.size));
    headers.set("Content-Disposition", "inline");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "public, max-age=60, must-revalidate");
    headers.set("ETag", object.httpEtag);

    return new Response(
      request.method === "HEAD" ? null : object.body,
      {
        status: 200,
        headers
      }
    );

  } catch (error) {
    console.error("Product image delivery error:", error);

    return errorResponse(
      "Image service temporarily unavailable.",
      500
    );
  }
}
