import {runEmailDiagnostic} from "./email-diagnostic.mjs";

export async function runOneTimeEmailDiagnostic(
    env, request, now = Date.now()
) {
    if (env.EMAIL_DIAGNOSTIC_ENABLED !== "true") {
        return {status: "BLOCKED", reason: "DISABLED"};
    }

    const expiry = Number(env.EMAIL_DIAGNOSTIC_EXPIRES_AT);

    if (!Number.isSafeInteger(expiry) ||
        expiry <= now ||
        expiry - now > 900000) {
        return {status: "BLOCKED", reason: "INVALID_EXPIRATION"};
    }

    if (env.EMAIL_MODE !== "LIVE" ||
        env.EMAIL_SEND_ENABLED !== "true" ||
        typeof env.RESEND_API_KEY !== "string" ||
        !env.RESEND_API_KEY.startsWith("re_") ||
        typeof request !== "function") {
        return {status: "BLOCKED", reason: "CONFIGURATION_INVALID"};
    }

    const db = env.CHAYNOVA_DB;

    if (!db) {
        return {status: "BLOCKED", reason: "DATABASE_UNAVAILABLE"};
    }

    try {
        const result = await db.prepare(
            "INSERT OR IGNORE INTO email_diagnostic_execution " +
            "(diagnostic_id, claimed_at) VALUES (?, ?)"
        ).bind(
            "CHAYNOVA-EMAIL-RECOVERY-06D",
            Math.floor(now / 1000)
        ).run();

        if (result.success !== true ||
            result.meta?.changes !== 1) {
            return {
                status: "BLOCKED",
                reason: "ALREADY_CLAIMED_OR_UNCONFIRMED"
            };
        }
    } catch {
        return {status: "BLOCKED", reason: "CLAIM_FAILED"};
    }

    if (Date.now() >= expiry) {
        return {
            status: "BLOCKED",
            reason: "EXPIRED_AFTER_CLAIM"
        };
    }

    return await runEmailDiagnostic(env, request);
}
