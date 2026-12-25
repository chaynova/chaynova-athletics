// Server-only: use only the trusted Cloudflare client IP.
import { takePhase1RateLimit } from "./phase1-rate-limit.mjs";
export async function enforceVipRateLimit(env, clientIP) {
    const result = await takePhase1RateLimit(env, "vip", clientIP);
    if (result?.success !== true) {
        const error = new Error("VIP authorization rate limited.");
        error.code = "VIP_RATE_LIMITED";
        throw error;
    }
    return true;
}
