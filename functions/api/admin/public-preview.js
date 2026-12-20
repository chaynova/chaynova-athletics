/**
 * CHAYNOVA ATHLETICS
 * Public Catalog Preview Management API
 *
 * Administrator access only.
 * Never changes inventory, prices, product
 * activation, promotions or launch approval.
 */

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: HEADERS
  });
}

async function authorized(request, env) {
  const expected = env.CHAYNOVA_ADMIN_SECRET;
  const header = request.headers.get("Authorization");

  if (!expected || !header?.startsWith("Bearer ")) {
    return false;
  }

  const supplied = header.slice(7);
  const encoder = new TextEncoder();

  const a = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256", encoder.encode(expected)
    )
  );

  const b = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256", encoder.encode(supplied)
    )
  );

  let difference = 0;

  for (let i = 0; i < a.length; i++) {
    difference |= a[i] ^ b[i];
  }

  return difference === 0;
}

async function getStatus(db) {
  const results = await db.batch([
    db.prepare(`
      SELECT
        store_mode,
        public_catalog_preview_enabled,
        launch_approved
      FROM business_settings
      WHERE id = 1
    `),

    db.prepare(`
      SELECT
        id, model_number, name, description,
        brand, category, country_of_origin,
        active, preview_enabled
      FROM products
      WHERE model_number NOT LIKE 'TEST%'
      ORDER BY model_number
    `),

    db.prepare(`
      SELECT
        v.id, v.product_id, v.sku,
        v.color, v.size, v.regular_price_cents,
        v.active, v.preview_enabled
      FROM product_variants v
      JOIN products p ON p.id = v.product_id
      WHERE p.model_number NOT LIKE 'TEST%'
      ORDER BY v.product_id, v.color, v.size
    `),

    db.prepare(`
      SELECT
        i.id, i.product_id, i.color,
        i.alt_text, i.is_primary,
        i.display_order, i.active,
        i.preview_enabled, i.deletion_pending
      FROM product_images i
      JOIN products p ON p.id = i.product_id
      WHERE p.model_number NOT LIKE 'TEST%'
      ORDER BY i.product_id, i.display_order, i.id
    `)
  ]);

  const settings = results[0].results[0];

  if (!settings) {
    throw new Error("Business settings unavailable.");
  }

  const products = results[1].results;
  const variants = results[2].results;
  const images = results[3].results;

  const approvedProducts = products.filter(
    p => p.preview_enabled === 1
  );

  const approvedIds = new Set(
    approvedProducts.map(p => p.id)
  );

  return {
    settings,
    preview_effective:
      settings.store_mode === "PREPARATION" &&
      settings.public_catalog_preview_enabled === 1,

    purchasing_enabled: false,
    launch_available: false,

    summary: {
      total_products: products.length,
      total_variants: variants.length,
      total_images: images.length,

      approved_products: approvedProducts.length,

      approved_variants: variants.filter(
        v => approvedIds.has(v.product_id) &&
             v.preview_enabled === 1 &&
             v.regular_price_cents > 0
      ).length,

      approved_images: images.filter(
        i => approvedIds.has(i.product_id) &&
             i.preview_enabled === 1 && i.deletion_pending === 0
      ).length
    },

    products: products.map(p => ({
      ...p,
      variants: variants.filter(
        v => v.product_id === p.id
      ),
      images: images.filter(
        i => i.product_id === p.id
      )
    }))
  };
}

export async function onRequest(context) {
  const { request, env } = context;

  try {
    if (!(await authorized(request, env))) {
      return json({
        status: "error",
        message: "Unauthorized."
      }, 401);
    }

    const db = env.CHAYNOVA_DB;

    if (!db) {
      return json({
        status: "error",
        message: "Database unavailable."
      }, 503);
    }

    if (request.method === "POST" && await db.prepare("SELECT product_id FROM chaynova_primary_guard LIMIT 1").first()) {
      return json({status:"error",code:"GUARD_INTEGRITY_FAILURE",message:"Primary guard integrity failure."},503);
    }

    if (request.method === "GET") {
      return json({
        status: "success",
        ...(await getStatus(db))
      });
    }

    if (request.method !== "POST") {
      return json({
        status: "error",
        message: "Method not allowed."
      }, 405);
    }

    let body;

    try {
      body = await request.json();
    } catch {
      return json({
        status: "error",
        message: "Invalid JSON."
      }, 400);
    }

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return json({
        status: "error",
        message: "Invalid request."
      }, 400);
    }

    const action = String(
      body.action || ""
    ).trim().toUpperCase();

    const enabled = body.enabled;

    const settings = await db.prepare(`
      SELECT store_mode
      FROM business_settings
      WHERE id = 1
    `).first();

    if (!settings) {
      return json({
        status: "error",
        message: "Business settings unavailable."
      }, 503);
    }

    const toggleActions = [
      "SET_MASTER",
      "SET_PRODUCT",
      "SET_VARIANT",
      "SET_IMAGE"
    ];

    if (
      toggleActions.includes(action) &&
      typeof enabled !== "boolean"
    ) {
      return json({
        status: "error",
        message: "Enabled must be true or false."
      }, 400);
    }

    if (
      (enabled === true || action === "APPROVE_ALL") &&
      settings.store_mode !== "PREPARATION"
    ) {
      return json({
        status: "error",
        message: "Preview approvals require Preparation Mode."
      }, 409);
    }

    const flag = enabled === true ? 1 : 0;

    switch (action) {

      case "SET_MASTER": {
        const result = await db.prepare(`
          UPDATE business_settings
          SET
            public_catalog_preview_enabled = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
          AND (? = 0 OR store_mode = 'PREPARATION')
        `).bind(flag, flag).run();

        if (result.meta.changes !== 1) {
          return json({
            status: "error",
            message: "Master preview update rejected."
          }, 409);
        }

        break;
      }

      case "SET_PRODUCT":
      case "SET_VARIANT":
      case "SET_IMAGE": {
        const id = body.id;

        if (!Number.isSafeInteger(id) || id < 1) {
          return json({
            status: "error",
            message: "Invalid record ID."
          }, 400);
        }

        const statements = {
          SET_PRODUCT: `
            UPDATE products
            SET preview_enabled = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            AND model_number NOT LIKE 'TEST%'
          `,

          SET_VARIANT: `
            UPDATE product_variants
            SET preview_enabled = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            AND (? = 0 OR regular_price_cents > 0)
            AND product_id IN (
              SELECT id FROM products
              WHERE model_number NOT LIKE 'TEST%'
            )
          `,

          SET_IMAGE: `
            UPDATE product_images
            SET preview_enabled = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            AND (? = 0 OR deletion_pending = 0)
            AND product_id IN (
              SELECT id FROM products
              WHERE model_number NOT LIKE 'TEST%'
            )
          `
        };

        const sql = statements[action] + `
          AND (
            ? = 0 OR EXISTS (
              SELECT 1 FROM business_settings
              WHERE id = 1
              AND store_mode = 'PREPARATION'
            )
          )
        `;

        const args = ["SET_VARIANT", "SET_IMAGE"].includes(action)
          ? [flag, id, flag, flag]
          : [flag, id, flag];

        const result = await db.prepare(sql)
          .bind(...args).run();

        if (result.meta.changes !== 1) {
          return json({
            status: "error",
            message: "Record not found or approval rejected."
          }, 409);
        }

        break;
      }

      case "APPROVE_ALL": {
        if (body.confirm !== true) {
          return json({
            status: "error",
            message: "Explicit confirmation required."
          }, 400);
        }

        await db.batch([
          db.prepare(`
            UPDATE products
            SET preview_enabled = 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE model_number NOT LIKE 'TEST%'
            AND EXISTS (
              SELECT 1 FROM business_settings
              WHERE id = 1
              AND store_mode = 'PREPARATION'
            )
          `),

          db.prepare(`
            UPDATE product_variants
            SET preview_enabled = 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE regular_price_cents > 0
            AND product_id IN (
              SELECT id FROM products
              WHERE model_number NOT LIKE 'TEST%'
            )
            AND EXISTS (
              SELECT 1 FROM business_settings
              WHERE id = 1
              AND store_mode = 'PREPARATION'
            )
          `),

          db.prepare(`
            UPDATE product_images
            SET preview_enabled = 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE deletion_pending = 0 AND product_id IN (
              SELECT id FROM products
              WHERE model_number NOT LIKE 'TEST%'
            )
            AND EXISTS (
              SELECT 1 FROM business_settings
              WHERE id = 1
              AND store_mode = 'PREPARATION'
            )
          `)
        ]);

        break;
      }

      case "REVOKE_ALL": {
        if (body.confirm !== true) {
          return json({
            status: "error",
            message: "Explicit confirmation required."
          }, 400);
        }

        await db.batch([
          db.prepare(`
            UPDATE business_settings
            SET public_catalog_preview_enabled = 0,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
          `),

          db.prepare(`
            UPDATE products
            SET preview_enabled = 0,
                updated_at = CURRENT_TIMESTAMP
            WHERE preview_enabled = 1
          `),

          db.prepare(`
            UPDATE product_variants
            SET preview_enabled = 0,
                updated_at = CURRENT_TIMESTAMP
            WHERE preview_enabled = 1
          `),

          db.prepare(`
            UPDATE product_images
            SET preview_enabled = 0,
                updated_at = CURRENT_TIMESTAMP
            WHERE preview_enabled = 1
          `)
        ]);

        break;
      }

      default:
        return json({
          status: "error",
          message: "Unknown preview command."
        }, 400);
    }

    return json({
      status: "success",
      message: "Preview settings updated.",
      ...(await getStatus(db))
    });

  } catch (error) {
    console.error("Public preview management failed.");

    return json({
      status: "error",
      message: "Preview management unavailable."
    }, 500);
  }
}