
/*
 * CHAYNOVA ATHLETICS
 * Shared Server-Side Purchasing Guard
 * Version 1.0
 */

// Keep purchasing locked until checkout and payment
// enforcement have been completed and tested.
export const CHECKOUT_READY = false;

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

export function localDate(timezone) {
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

export async function getPurchasingState(env) {
  try {
    if (!env.CHAYNOVA_DB) {
      throw new Error("Database unavailable.");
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
      throw new Error("Business settings unavailable.");
    }

    const mode = settings.store_mode;

    if (!["PREPARATION", "MAINTENANCE", "LIVE"].includes(mode)) {
      throw new Error("Invalid store mode.");
    }

    if (mode === "LIVE" && settings.launch_approved !== 1) {
      throw new Error("Launch approval missing.");
    }

    const today = localDate(settings.timezone);

    const purchasingEnabled =
      mode === "LIVE" &&
      settings.launch_approved === 1 &&
      CHECKOUT_READY === true;

    const promotionActive =
      purchasingEnabled &&
      settings.grand_opening_enabled === 1 &&
      Boolean(settings.grand_opening_start) &&
      Boolean(settings.grand_opening_end) &&
      today >= settings.grand_opening_start &&
      today <= settings.grand_opening_end;

    let message;

    switch (mode) {
      case "PREPARATION":
        message =
          "CHAYNOVA ATHLETICS is coming soon! You are welcome to browse our store while we prepare for our official launch.";
        break;

      case "MAINTENANCE":
        message =
          settings.maintenance_message ||
          "Our store is temporarily unavailable for new orders.";
        break;

      case "LIVE":
        message = purchasingEnabled
          ? "Welcome to CHAYNOVA ATHLETICS!"
          : "Our store is not accepting orders yet.";
        break;
    }

    return {
      available: true,
      settings,
      store_mode: mode,
      purchasing_enabled: purchasingEnabled,
      promotion_active: promotionActive,
      message
    };

  } catch (error) {
    console.error("CHAYNOVA purchasing guard error.");

    return {
      available: false,
      settings: null,
      store_mode: "UNAVAILABLE",
      purchasing_enabled: false,
      promotion_active: false,
      message:
        "Our store is temporarily unavailable. Please try again later."
    };
  }
}

export async function requirePurchasing(env) {
  const state = await getPurchasingState(env);

  if (!state.available) {
    return {
      allowed: false,
      state,
      response: json({
        status: "error",
        store_mode: state.store_mode,
        purchasing_enabled: false,
        message: state.message
      }, 503)
    };
  }

  if (!state.purchasing_enabled) {
    return {
      allowed: false,
      state,
      response: json({
        status: "error",
        store_mode: state.store_mode,
        purchasing_enabled: false,
        message: state.message
      }, 403)
    };
  }

  return {
    allowed: true,
    state,
    response: null
  };
}

export async function requirePromotion(env) {
  const guard = await requirePurchasing(env);

  if (!guard.allowed) {
    return guard;
  }

  if (!guard.state.promotion_active) {
    return {
      allowed: false,
      state: guard.state,
      response: json({
        status: "error",
        promotion_active: false,
        message: "Discount codes are unavailable right now."
      }, 403)
    };
  }

  return guard;
}
