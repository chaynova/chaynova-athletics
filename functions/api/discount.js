import {publicCheckoutState} from "../lib/public-checkout-state.mjs";
import {
    json,
    requirePromotion
} from "../_shared/purchasing.js";

import {
    readSessionToken,
    getSession,
    createGuestSession,
    revokeSession,
    clearSessionCookie
} from "../lib/customer-session.mjs";

import {
    authorizeVipSession
} from "../lib/vip-session.mjs";

import {
    enforceVipRateLimit
} from "../lib/vip-rate-limit.mjs";

import {
    normalizeVipCode
} from "../lib/vip-authorization.mjs";

function sameOrigin(request) {
    return request.headers.get("Origin") ===
        new URL(request.url).origin;
}

export function createDiscountPostHandler({promotionGuard=requirePromotion, checkoutState=publicCheckoutState}={}){
 return async function onRequestPost({
    request, env
}) {
    if (!sameOrigin(request)) {
        return json({status:"error"},403);
    }

    const guard = await promotionGuard(env);

    if (!guard.allowed) return guard.response;

    if (guard.state.vip_soft_opening?.active !== true) {
        return json({status:"error"},403);
    }

    const payment=await checkoutState(env);
    if(payment.purchasing_enabled!==true || !["TEST","LIVE"].includes(payment.payment_mode))return json({status:"error"},503);

    const db = env.CHAYNOVA_DB;
    let createdToken = null;

    try {
        await enforceVipRateLimit(
            env,
            request.headers.get("CF-Connecting-IP")
        );
    } catch (error) {
        const limited = error?.code === "VIP_RATE_LIMITED";
        return json({
            status:"error",
            message:limited ? "Too many invitation attempts. Please try again later." :
                "Invitation service unavailable."
        },limited ? 429 : 503);
    }

    try {
        const raw = await request.text();

        if (raw.length > 512) {
            return json({status:"error"},400);
        }

        const body = JSON.parse(raw);
        const code = normalizeVipCode(body?.code);

        if (!code.startsWith("CT")) {
            return json({
                status:"error",
                message:"A TRAVEL invitation is required."
            },400);
        }

        let token = readSessionToken(request);

        const existing = await getSession(db,token);

        if (!existing) {
            const guest = await createGuestSession(db);
            token = guest.token;
            createdToken = token;
        }

        const vip = await authorizeVipSession(
            db,token,code
        );

        if (vip.type !== "TRAVEL" ||
            vip.free_shipping !== true ||
            vip.delivery_method !== "CHAYNOVA") {
            throw new Error("Invalid TRAVEL authorization");
        }

        const response = json({
            status:"success",
            mode:payment.payment_mode,
            valid:true,
            authenticated:true,
            validation_only:false,
            type:vip.type,
            discount_percent:vip.discount_bp / 100,
            free_shipping:true,
            delivery_method:vip.delivery_method,
            final_sale:true,
            code_consumed:false,
            message:"You're Ready to Shop!"
        });

        response.headers.set(
            "Set-Cookie",vip.cookie
        );

        return response;

    } catch {
        if (createdToken) {
            try {
                await revokeSession(db,createdToken);
            } catch {}
        }

        return json({
            status:"error",
            message:"Invitation unavailable. Please try again."
        },400);
    }
}

}
export const onRequestPost=createDiscountPostHandler();

export async function onRequestDelete({
    request,env
}) {
    if (!sameOrigin(request)) {
        return json({status:"error"},403);
    }

    try {
        await revokeSession(
            env.CHAYNOVA_DB,
            readSessionToken(request)
        );

        const response = json({
            status:"success",
            authenticated:false
        });

        response.headers.set(
            "Set-Cookie",clearSessionCookie()
        );

        return response;

    } catch {
        return json({
            status:"error",
            message:"Unable to close VIP session."
        },503);
    }
}
