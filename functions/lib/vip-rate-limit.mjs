// Server-only. The caller must supply a trusted client IP.
// Missing rate-limiter bindings fail closed.

export async function enforceVipRateLimit(env, clientIP) {
    if (
        typeof clientIP !== "string" ||
        !/^[0-9a-fA-F:.]{3,45}$/.test(clientIP)
    ) {
        throw new Error("VIP authorization unavailable.");
    }

    const limiter = env?.VIP_RATE_LIMITER;

    if (!limiter || typeof limiter.limit !== "function") {
        throw new Error("VIP authorization unavailable.");
    }

    const result = await limiter.limit({
        key: "vip:" + clientIP
    });

    if (result?.success !== true) {
        throw new Error("VIP authorization rate limited.");
    }

    return true;
}
