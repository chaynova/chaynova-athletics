import { phase1RateLimiterReady } from "./phase1-rate-limit.mjs";
// Pure/read-only readiness checks for the approved Phase 1 release.
// Provider dashboard configuration and actual live transactions require
// independent verification; a passing check here does not certify them.
import { VIP_OPENING, vipOpeningStatus } from "./vip-opening.mjs";
import { liveRuntimeEnabled } from "./payment-runtime.mjs";
import { validateStripeKey } from "./payment-mode.mjs";
import { verifyPaymentDatabase } from "./payment-database-mode.mjs";
import { EMAIL_LIVE_READY, emailConfiguration } from "./resend-order-email.mjs";
import { NOTIFICATION_PROCESSOR_READY } from "./order-notification-processor.mjs";
import { loadTrustedCheckoutPolicy } from "./trusted-checkout-policy.mjs";

export function approvedPhase1Settings(s) {
    return s?.timezone === VIP_OPENING.timezone &&
        s.grand_opening_start === VIP_OPENING.start_date &&
        s.grand_opening_end === VIP_OPENING.end_date &&
        s.grand_opening_enabled === 0 &&
        s.final_sale_enabled === 1 &&
        s.public_discount_percent === 0 &&
        s.private_discount_percent === 0 &&
        s.travel_discount_percent === 66.33;
}

export async function phase1RuntimeChecks(env = {}) {
    const rateReady = await phase1RateLimiterReady(env);
    let email = false;
    try {
        email = EMAIL_LIVE_READY && NOTIFICATION_PROCESSOR_READY &&
            emailConfiguration(env).mode === "LIVE";
    } catch {}
    return {
        live_payment_runtime: liveRuntimeEnabled(env),
        stripe_key_format: validateStripeKey(env.STRIPE_SECRET_KEY, "LIVE"),
        webhook_configuration: env.STRIPE_WEBHOOK_MODE === "LIVE" &&
            typeof env.STRIPE_WEBHOOK_SECRET === "string" &&
            /^whsec_[A-Za-z0-9_]+$/.test(env.STRIPE_WEBHOOK_SECRET),
        live_email_configuration: email,
        shipping_tax_code: /^txcd_[0-9]{8}$/.test(env.SHIPPING_TAX_CODE || ""),
        vip_rate_limiter: rateReady,
        quote_rate_limiter: rateReady,
        checkout_rate_limiter: rateReady
    };
}

export async function phase1NewOrdersReady(env) {
    try {
        if (!Object.values(await phase1RuntimeChecks(env)).every(v => v === true)) return false;
        return (await verifyPaymentDatabase(env.CHAYNOVA_DB, env)).mode === "LIVE";
    } catch { return false; }
}

async function inventoryReady(db) {
    // Nonzero sellable inventory, no active test items, valid tax mapping and
    // no negative available quantities. Counts are not frozen after the first sale.
    const row = await db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM product_variants v
           JOIN products p ON p.id=v.product_id
           WHERE v.active=1 AND p.active=1
             AND v.stock_quantity>v.reserved_quantity
             AND v.regular_price_cents>0
             AND p.model_number NOT LIKE 'TEST%'
             AND v.sku NOT LIKE 'TEST%') AS sellable,
          (SELECT COUNT(*) FROM product_variants v
           LEFT JOIN products p ON p.id=v.product_id
           WHERE v.active=1 AND (
             p.id IS NULL OR p.active<>1 OR
             p.model_number LIKE 'TEST%' OR v.sku LIKE 'TEST%' OR
             v.regular_price_cents<=0 OR v.stock_quantity<0 OR
             v.reserved_quantity<0 OR v.reserved_quantity>v.stock_quantity OR
             NOT EXISTS (SELECT 1 FROM local_product_tax_codes t
               WHERE t.variant_id=v.id
               AND t.tax_code GLOB 'txcd_[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'))
          ) AS invalid_variants,
          (SELECT COUNT(*) FROM products
           WHERE active=1 AND model_number LIKE 'TEST%') AS active_test_products
    `).first();
    return Number.isSafeInteger(row?.sellable) && row.sellable>0 &&
        row.invalid_variants===0 && row.active_test_products===0;
}

export function createPhase1LaunchReader({
    now=()=>new Date(), checkPolicy=loadTrustedCheckoutPolicy
}={}) {
    return async function readLaunchStatus(env, settings, checkoutReady) {
        const checks = {
            checkout_source_ready: checkoutReady===true,
            ...await phase1RuntimeChecks(env),
            approved_opening_settings: approvedPhase1Settings(settings),
            approved_opening_window: vipOpeningStatus(true, now()).active===true,
            store_mode_ready: ["PREPARATION","MAINTENANCE"].includes(settings?.store_mode),
            owner_approval_recorded: settings?.launch_approved===1,
            live_database: false,
            trusted_policy: false,
            sellable_inventory: false
        };
        try {
            checks.live_database = (await verifyPaymentDatabase(env.CHAYNOVA_DB,env)).mode==="LIVE";
        } catch {}
        if (checks.live_database && checks.live_payment_runtime) {
            try {
                checks.trusted_policy = (await checkPolicy(env.CHAYNOVA_DB, env))?.final_sale_required===true;
            } catch {}
            try { checks.sellable_inventory = await inventoryReady(env.CHAYNOVA_DB); } catch {}
        }
        return {checks, available:Object.values(checks).every(v=>v===true)};
    };
}
export const readPhase1LaunchStatus = createPhase1LaunchReader();
