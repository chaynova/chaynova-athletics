/**
 * CHAYNOVA ATHLETICS
 * Shared Catalog Visibility Engine
 *
 * Controls public catalog visibility only.
 * Does not authorize purchases, payments,
 * inventory changes or discount redemption.
 */

export const CATALOG_MODE = Object.freeze({
  HIDDEN: "HIDDEN",
  PREVIEW: "PREVIEW",
  LIVE: "LIVE"
});

function hidden(reason) {
  return {
    mode: CATALOG_MODE.HIDDEN,
    visible: false,
    preview: false,
    reason
  };
}

export async function getCatalogVisibility(env) {
  try {
    if (!env?.CHAYNOVA_DB) {
      return hidden("DATABASE_UNAVAILABLE");
    }

    const settings = await env.CHAYNOVA_DB.prepare(`
      SELECT
        store_mode,
        launch_approved,
        public_catalog_preview_enabled
      FROM business_settings
      WHERE id = 1
    `).first();

    if (!settings) {
      return hidden("SETTINGS_UNAVAILABLE");
    }

    if (
      ![0, 1].includes(settings.launch_approved) ||
      ![0, 1].includes(
        settings.public_catalog_preview_enabled
      )
    ) {
      return hidden("INVALID_SETTINGS");
    }

    switch (settings.store_mode) {

      case "MAINTENANCE":
        return hidden("MAINTENANCE_MODE");

      case "PREPARATION":
        if (
          settings.public_catalog_preview_enabled !== 1
        ) {
          return hidden("PREVIEW_DISABLED");
        }

        return {
          mode: CATALOG_MODE.PREVIEW,
          visible: true,
          preview: true,
          reason: "PREVIEW_ENABLED"
        };

      case "LIVE":
        if (settings.launch_approved !== 1) {
          return hidden("LAUNCH_NOT_APPROVED");
        }

        return {
          mode: CATALOG_MODE.LIVE,
          visible: true,
          preview: false,
          reason: "LIVE_CATALOG"
        };

      default:
        return hidden("INVALID_STORE_MODE");
    }

  } catch (error) {
    console.error("Catalog visibility check failed.");

    return hidden("VISIBILITY_CHECK_FAILED");
  }
}

/**
 * Fixed SQL conditions.
 * Expected aliases:
 * p = products
 * v = product_variants
 * i = product_images
 *
 * Never construct these conditions
 * from user-supplied input.
 */

export function getCatalogConditions(mode) {
  switch (mode) {

    case CATALOG_MODE.PREVIEW:
      return {
        product: `
          p.preview_enabled = 1
          AND p.model_number NOT LIKE 'TEST%'
        `,
        variant: `
          v.preview_enabled = 1
          AND v.regular_price_cents > 0
        `,
        image: `
          i.preview_enabled = 1
          AND i.deletion_pending = 0
        `
      };

    case CATALOG_MODE.LIVE:
      return {
        product: `
          p.active = 1
          AND p.model_number NOT LIKE 'TEST%'
        `,
        variant: `
          v.active = 1
        `,
        image: `
          i.active = 1
          AND i.deletion_pending = 0
        `
      };

    default:
      return {
        product: "1 = 0",
        variant: "1 = 0",
        image: "1 = 0"
      };
  }
}
