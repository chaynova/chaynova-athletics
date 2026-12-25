import { VIP_OPENING, vipOpeningStatus } from "../../lib/vip-opening.mjs";
import { CHECKOUT_READY, getPurchasingState } from "../../_shared/purchasing.js";
import { readPhase1LaunchStatus } from "../../lib/phase1-release-readiness.mjs";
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

async function getSettings(env) {
  return await env.CHAYNOVA_DB.prepare(
    "SELECT * FROM business_settings WHERE id = 1"
  ).first();
}

function validDate(value) {
  if (typeof value !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const date = new Date(value + "T00:00:00Z");

  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

function validDiscount(value) {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value < 100;
}

export function createSettingsHandler({readLaunch=readPhase1LaunchStatus, now=()=>new Date()}={}) {
async function responseState(env, settings) {
  const readiness = await readLaunch(env, settings, CHECKOUT_READY);
  const state = await getPurchasingState(env);
  return {
    settings,
    launch_available: readiness.available===true,
    launch_checks: readiness.checks,
    purchasing_enabled: state.purchasing_enabled===true
  };
}
return async function onRequest({ request, env }) {
  try {
    if (!(await authorized(request, env))) {
      return json({
        status: "error",
        message: "Unauthorized access."
      }, 401);
    }

    if (!env.CHAYNOVA_DB) {
      return json({
        status: "error",
        message: "Database unavailable."
      }, 503);
    }

    const current = await getSettings(env);

    if (!current) {
      return json({
        status: "error",
        message: "Business settings not initialized."
      }, 503);
    }

    if (request.method === "GET") {
      return json({
        status: "success",
        ...await responseState(env,current)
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
        message: "Invalid JSON request."
      }, 400);
    }

    if (!body || typeof body !== "object" ||
        Array.isArray(body)) {
      return json({
        status: "error",
        message: "Invalid request body."
      }, 400);
    }

    const action = String(
      body.action || ""
    ).trim().toUpperCase();

    switch (action) {

      case "HELP":
        return json({
          status: "success",
          commands: [
            "HELP",
            "UPDATE_PROMOTION",
            "SET_PREPARATION",
            "SET_MAINTENANCE",
            "SET_LAUNCH_APPROVAL",
            "LAUNCH_STORE"
          ],
          ...await responseState(env,current)
        });

      case "UPDATE_PROMOTION": {
        const start = body.grand_opening_start;
        const end = body.grand_opening_end;
        const publicDiscount = body.public_discount_percent;
        const privateDiscount = body.private_discount_percent;
        const travelDiscount = body.travel_discount_percent;
        const enabled = body.grand_opening_enabled;

        if (!validDate(start) ||
            !validDate(end) ||
            end < start) {
          return json({
            status: "error",
            message: "Invalid promotion dates."
          }, 400);
        }

        if (![publicDiscount, privateDiscount,
              travelDiscount].every(validDiscount)) {
          return json({
            status: "error",
            message: "Invalid discount percentage."
          }, 400);
        }

        if (enabled !== 0 && enabled !== 1) {
          return json({
            status: "error",
            message: "Invalid promotion status."
          }, 400);
        }

        if (
          start !== VIP_OPENING.start_date ||
          end !== VIP_OPENING.end_date ||
          publicDiscount !== 0 ||
          privateDiscount !== 0 ||
          travelDiscount !== 66.33 ||
          enabled !== 0
        ) {
          return json({
            status: "error",
            message: "Phase 1 requires the approved VIP-only opening dates, standard TRAVEL discount of 66.33%, and disabled public and PRIVATE promotions."
          }, 409);
        }

        await env.CHAYNOVA_DB.prepare(`
          UPDATE business_settings
          SET grand_opening_start = ?,
              grand_opening_end = ?,
              public_discount_percent = ?,
              private_discount_percent = ?,
              travel_discount_percent = ?,
              grand_opening_enabled = ?,
              final_sale_enabled = 1,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `).bind(
          start,
          end,
          publicDiscount,
          privateDiscount,
          travelDiscount,
          enabled
        ).run();

        break;
      }

      case "SET_PREPARATION":
        await env.CHAYNOVA_DB.prepare(`
          UPDATE business_settings
          SET store_mode = 'PREPARATION',
              public_catalog_preview_enabled = 0,
              grand_opening_enabled = 0,
              launch_approved = 0,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `).run();

        break;
case "SET_MAINTENANCE": {
  const message = typeof body.message === "string"
    ? body.message.trim()
    : "Our store is temporarily unavailable for new orders.";

  if (!message || message.length > 500) {
    return json({
      status: "error",
      message: "Invalid maintenance message."
    }, 400);
  }

  await env.CHAYNOVA_DB.prepare(`
    UPDATE business_settings
    SET store_mode = 'MAINTENANCE',
        launch_approved = 0,
        public_catalog_preview_enabled = 0,
        maintenance_message = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = 1
  `).bind(message).run();

  break;
}

      case "SET_LAUNCH_APPROVAL": {
        const approved = body.approved;

        if (approved !== true && approved !== false) {
          return json({
            status: "error",
            message: "Approval must be true or false."
          }, 400);
        }

        await env.CHAYNOVA_DB.prepare(`
          UPDATE business_settings
          SET launch_approved = ?,
              store_mode = CASE
                WHEN ? = 0 AND store_mode = 'LIVE'
                THEN 'PREPARATION'
                ELSE store_mode
              END,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `).bind(
          approved ? 1 : 0,
          approved ? 1 : 0
        ).run();

        break;
      }

      case "LAUNCH_STORE": {
        // No automatic launch, URL toggle, or direct approval-to-LIVE transition.
        if (request.headers.get("Origin") !== new URL(request.url).origin ||
            body.confirmation !== "OPEN PHASE 1 VIP STORE") {
          return json({status:"error", message:"Explicit launch confirmation required."},403);
        }
        const readiness = await readLaunch(env,current,CHECKOUT_READY);
        if (readiness.available!==true || !vipOpeningStatus(true,now()).active) {
          return json({
            status:"error",
            message:"Launch prerequisites are not satisfied. Refresh Business Settings.",
            launch_available:false, launch_checks:readiness.checks
          },409);
        }
        // Recheck the approved settings and payment environment atomically
        // on the store-mode update; concurrent changes must not open the store.
        const result = await env.CHAYNOVA_DB.prepare(`
          UPDATE business_settings
          SET store_mode='LIVE', updated_at=CURRENT_TIMESTAMP
          WHERE id=1 AND store_mode IN ('PREPARATION','MAINTENANCE')
            AND launch_approved=1
            AND timezone=? AND grand_opening_start=? AND grand_opening_end=?
            AND grand_opening_enabled=0 AND final_sale_enabled=1
            AND public_discount_percent=0 AND private_discount_percent=0
            AND travel_discount_percent=66.33
            AND EXISTS (SELECT 1 FROM payment_environment WHERE id=1 AND mode='LIVE')
        `).bind(VIP_OPENING.timezone,VIP_OPENING.start_date,VIP_OPENING.end_date).run();
        if (result?.success!==true || result.meta?.changes!==1) {
          return json({status:"error",message:"Launch settings changed; refresh and review."},409);
        }
        break;
      }

      default:
        return json({
          status: "error",
          message: "Unknown action. Use HELP."
        }, 400);
    }

    return json({
      status: "success",
      message: "Business settings updated.",
      ...await responseState(env,await getSettings(env))
    });

  } catch (error) {
    console.error("Business settings API error.");

    return json({
      status: "error",
      message: "Unable to process business settings."
    }, 500);
  }
};
}
export const onRequest = createSettingsHandler();
