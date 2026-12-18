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
    purchasing_enabled: false,
    promotion_active: false,
    message: "Our store is temporarily unavailable. Please try again later."
  }, 503);
}

function localDate(timezone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const get = type =>
    parts.find(part => part.type === type)?.value;

  return `${get("year")}-${get("month")}-${get("day")}`;
}

export async function onRequest({ request, env }) {
  if (request.method !== "GET") {
    return json({
      status: "error",
      purchasing_enabled: false,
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
        maintenance_message
      FROM business_settings
      WHERE id = 1
    `).first();

    if (!settings) {
      return unavailable();
    }

    const mode = settings.store_mode;

    if (!["PREPARATION", "MAINTENANCE", "LIVE"].includes(mode)) {
      return unavailable();
    }

    if (mode === "LIVE" && settings.launch_approved !== 1) {
      return unavailable();
    }

    const today = localDate(settings.timezone);

    // Purchasing remains locked during development.
    const checkoutReady = false;

    const purchasingEnabled =
      mode === "LIVE" &&
      settings.launch_approved === 1 &&
      checkoutReady;

    const promotionActive =
      purchasingEnabled &&
      settings.grand_opening_enabled === 1 &&
      Boolean(settings.grand_opening_start) &&
      Boolean(settings.grand_opening_end) &&
      today >= settings.grand_opening_start &&
      today <= settings.grand_opening_end;

    let message = "";

    switch (mode) {
      case "PREPARATION":
        message =
          "CHAYNOVA ATHLETICS is coming soon! You are welcome to browse our store while we prepare for our official launch.";
        break;

      case "MAINTENANCE":
        message = settings.maintenance_message ||
          "Our store is temporarily unavailable for new orders.";
        break;

      case "LIVE":
        message = purchasingEnabled
          ? "Welcome to CHAYNOVA ATHLETICS!"
          : "Our store is not accepting orders yet.";
        break;
    }

    return json({
      status: "success",
      business_name: settings.business_name,
      store_mode: mode,
      timezone: settings.timezone,
      purchasing_enabled: purchasingEnabled,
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
          promotionActive &&
          settings.final_sale_enabled === 1
      }
    });

  } catch (error) {
    console.error("Public store status API error.");
    return unavailable();
  }
}
