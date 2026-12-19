
import {
  CATALOG_MODE,
  getCatalogVisibility,
  getCatalogConditions
} from "../lib/catalog-visibility.js";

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
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store, max-age=0",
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
      return errorResponse(
        "Valid image ID required.",
        400
      );
    }

    const imageId = Number(rawId);

    if (!Number.isSafeInteger(imageId)) {
      return errorResponse(
        "Valid image ID required.",
        400
      );
    }

    if (!env.CHAYNOVA_DB || !env.PRODUCT_IMAGES) {
      return errorResponse(
        "Image service unavailable.",
        503
      );
    }

    const db = env.CHAYNOVA_DB;

    const visibility = await getCatalogVisibility(env);

    if (
      !visibility ||
      visibility.visible !== true ||
      ![
        CATALOG_MODE.PREVIEW,
        CATALOG_MODE.LIVE
      ].includes(visibility.mode)
    ) {
      return errorResponse("Image not found.");
    }

    const isPreview =
      visibility.mode === CATALOG_MODE.PREVIEW;

    const conditions =
      getCatalogConditions(visibility.mode);

    const settingsGuard = isPreview
      ? `
          EXISTS (
            SELECT 1
            FROM business_settings bs
            WHERE bs.id = 1
              AND bs.store_mode = 'PREPARATION'
              AND bs.public_catalog_preview_enabled = 1
          )
        `
      : `
          EXISTS (
            SELECT 1
            FROM business_settings bs
            WHERE bs.id = 1
              AND bs.store_mode = 'LIVE'
              AND bs.launch_approved = 1
          )
        `;

    const imageColorGuard = isPreview
      ? `
          AND EXISTS (
            SELECT 1
            FROM product_variants v
            WHERE v.product_id = p.id
              AND (${conditions.variant})
              AND (
                i.color IS NULL
                OR TRIM(i.color) = ''
                OR v.color = i.color COLLATE NOCASE
              )
          )
        `
      : "";

    const imageQuery = `
      SELECT
        i.id,
        i.product_id,
        i.object_key,
        i.content_type
      FROM product_images i
      INNER JOIN products p
        ON p.id = i.product_id
      WHERE i.id = ?
        AND (${conditions.product})
        AND (${conditions.image})
        AND (${settingsGuard})
        ${imageColorGuard}
      LIMIT 1
    `;

    const image = await db.prepare(
      imageQuery
    ).bind(imageId).first();

    if (!image) {
      return errorResponse("Image not found.");
    }

    if (!ALLOWED_IMAGE_TYPES.has(image.content_type)) {
      return errorResponse("Image not found.");
    }

    if (
      typeof image.object_key !== "string" ||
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

    // Recheck permissions before delivering the image.
    const latestVisibility =
      await getCatalogVisibility(env);

    if (
      !latestVisibility ||
      latestVisibility.visible !== true ||
      latestVisibility.mode !== visibility.mode
    ) {
      if (object.body) {
        await object.body.cancel();
      }

      return errorResponse("Image not found.");
    }

    const latestImage = await db.prepare(
      imageQuery
    ).bind(imageId).first();

    if (
      !latestImage ||
      latestImage.object_key !== image.object_key ||
      latestImage.content_type !== image.content_type
    ) {
      if (object.body) {
        await object.body.cancel();
      }

      return errorResponse("Image not found.");
    }

    const headers = new Headers();

    headers.set(
      "Content-Type",
      image.content_type
    );

    headers.set(
      "Content-Length",
      String(object.size)
    );

    headers.set(
      "Content-Disposition",
      "inline"
    );

    headers.set(
      "X-Content-Type-Options",
      "nosniff"
    );

    headers.set(
      "Cache-Control",
      "no-store, max-age=0"
    );

    if (object.httpEtag) {
      headers.set("ETag", object.httpEtag);
    }

    return new Response(
      request.method === "HEAD"
        ? null
        : object.body,
      {
        status: 200,
        headers
      }
    );

  } catch (error) {
    console.error(
      "Product image delivery unavailable."
    );

    return errorResponse(
      "Image service temporarily unavailable.",
      503
    );
  }
}
