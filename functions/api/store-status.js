import {
  getCatalogVisibility,
  CATALOG_MODE
} from "../lib/catalog-visibility.js";

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, max-age=0",
  "X-Content-Type-Options": "nosniff"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: HEADERS
  });
}

function unavailable() {
  return json({
    status: "error",
    store_mode: "UNAVAILABLE",
    catalog_mode: CATALOG_MODE.HIDDEN,
    catalog_visible: false,
    public_catalog_preview_enabled: false,
    purchasing_enabled: false,
    promotion_active: false,
    message: "Our store is temporarily unavailable.",
    grand_opening: {
      active: false,
      start_date: null,
      end_date: null,
      public_discount_percent: 0,
      final_sale: false
    }
  }, 503);
}

function localDate(timezone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map(part => [part.type, part.value])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== "GET") {
    return json({
      status: "error",
      message: "Method not allowed."
    }, 405);
  }

  try {
    if (!env.CHAYNOVA_DB) {
      return unavailable();
    }

    const settings = await env.CHAYNOVA_DB.prepare(`
      SELECT
        business_name,
        store_mode,
        timezone,
        grand_opening_enabled,
        grand_opening_start,
        grand_opening_end,
        public_discount_percent,
        final_sale_enabled,
        launch_approved,
        maintenance_message,
        public_catalog_preview_enabled
      FROM business_settings
      WHERE id = 1
    `).first();

    if (!settings) {
      return unavailable();
    }

    const validModes = [
      "PREPARATION",
      "MAINTENANCE",
      "LIVE"
    ];

    if (!validModes.includes(settings.store_mode)) {
      return unavailable();
    }

    if (
      settings.store_mode === "LIVE" &&
      settings.launch_approved !== 1
    ) {
      return unavailable();
    }

    const visibility = await getCatalogVisibility(env);

    const expectedCatalogMode =
      settings.store_mode === "LIVE"
        ? CATALOG_MODE.LIVE
        : settings.store_mode === "PREPARATION" &&
          settings.public_catalog_preview_enabled === 1
          ? CATALOG_MODE.PREVIEW
          : CATALOG_MODE.HIDDEN;

    if (
      visibility.mode !== expectedCatalogMode ||
      ![0, 1].includes(
        settings.public_catalog_preview_enabled
      ) ||
      ![0, 1].includes(settings.launch_approved) ||
      [
        "DATABASE_UNAVAILABLE",
        "SETTINGS_UNAVAILABLE",
        "INVALID_SETTINGS",
        "INVALID_STORE_MODE",
        "VISIBILITY_CHECK_FAILED"
      ].includes(visibility.reason)
    ) {
      return unavailable();
    }

    // Checkout remains intentionally locked.
    const checkoutReady = false;

    const purchasingEnabled =
      settings.store_mode === "LIVE" &&
      settings.launch_approved === 1 &&
      checkoutReady;

    const today = localDate(
      settings.timezone || "America/New_York"
    );

    const promotionActive = Boolean(
      purchasingEnabled &&
      settings.grand_opening_enabled === 1 &&
      settings.grand_opening_start &&
      settings.grand_opening_end &&
      today >= settings.grand_opening_start &&
      today <= settings.grand_opening_end
    );

    let message;

    switch (settings.store_mode) {
      case "PREPARATION":
        message = visibility.preview
          ? "Explore our upcoming collection! Online ordering will be available after our official launch."
          : "CHAYNOVA ATHLETICS is coming soon!";
        break;

      case "MAINTENANCE":
        message =
          settings.maintenance_message ||
          "Our store is temporarily unavailable.";
        break;

      case "LIVE":
        message = purchasingEnabled
          ? "Welcome to CHAYNOVA ATHLETICS!"
          : "Our store is not accepting orders yet.";
        break;

      default:
        return unavailable();
    }

    return json({
      status: "success",
      business_name: settings.business_name,
      store_mode: settings.store_mode,
      timezone: settings.timezone,

      catalog_mode: visibility.mode,
      catalog_visible: visibility.visible,
      public_catalog_preview_enabled:
        visibility.preview,

      purchasing_enabled: purchasingEnabled,
      promotion_active: promotionActive,
      message,

      grand_opening: {
        active: promotionActive,
        start_date: promotionActive
          ? settings.grand_opening_start
          : null,
        end_date: promotionActive
          ? settings.grand_opening_end
          : null,
        public_discount_percent: promotionActive
          ? settings.public_discount_percent
          : 0,
        final_sale:
          settings.final_sale_enabled === 1
      }
    });

  } catch (error) {
    console.error("Store status check failed.");
    return unavailable();
  }
}
