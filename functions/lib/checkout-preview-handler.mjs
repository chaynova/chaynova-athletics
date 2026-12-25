import {paymentRuntimeAllowed} from "./payment-runtime.mjs";
import {VERSION,DIGEST,ACKS} from "./policy-contract.mjs";

export function createCheckoutPreviewHandler({
    guard,
    readToken,
    resolveMode,
    validateInput,
    preview,
    allowLiveSimulation=false
} = {}) {

    for (const fn of [
        guard, readToken, resolveMode,
        validateInput, preview
    ]) {
        if (typeof fn !== "function") {
            throw Error("Missing dependency");
        }
    }

    function reply(data, status = 200) {
        return Response.json(data, {
            status,
            headers: {
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            }
        });
    }

    return async function handler({request, env}) {
        try {
            if (request.method !== "POST") {
                return reply({status:"error"},405);
            }

            if (
                request.headers.get("Origin") !==
                new URL(request.url).origin ||
                (request.headers.get("Sec-Fetch-Site") && request.headers.get("Sec-Fetch-Site")!=="same-origin")
            ) {
                return reply({status:"error"},403);
            }

            const mode=await resolveMode(env);
            if (!paymentRuntimeAllowed(env,mode,{allowLiveSimulation})) {
                return reply({status:"error"},503);
            }

            const access = await guard(env);

            if (
                access?.allowed !== true ||
                access?.state?.vip_soft_opening?.active !== true
            ) {
                return reply({status:"error"},503);
            }

            const token = readToken(request);

            if (
                typeof token !== "string" ||
                !/^[a-f0-9]{64}$/.test(token)
            ) {
                return reply({status:"error"},401);
            }

            const type = (
                request.headers.get("Content-Type") || ""
            ).split(";")[0].trim().toLowerCase();

            if (type !== "application/json") {
                return reply({status:"error"},415);
            }

            const ip = request.headers.get("CF-Connecting-IP");

            if (
                !ip || ip.length>64 ||
                typeof env.CHECKOUT_RATE_LIMITER?.limit
                    !== "function"
            ) {
                return reply({status:"error"},503);
            }

            const limit = await env.CHECKOUT_RATE_LIMITER.limit({
                key: ip
            });

            if (limit?.success !== true) {
                return reply({status:"error"},429);
            }

            let input;

            try {
                const reader = request.body?.getReader();

                if (!reader) {
                    return reply({status:"error"},400);
                }

                const decoder = new TextDecoder(
                    "utf-8",{fatal:true}
                );

                let raw = "";
                let size = 0;

                while (true) {
                    const {done,value} = await reader.read();

                    if (done) break;

                    size += value.byteLength;

                    if (size > 8192) {
                        await reader.cancel();
                        return reply({status:"error"},413);
                    }

                    raw += decoder.decode(value,{
                        stream:true
                    });
                }

                raw += decoder.decode();

                input = JSON.parse(raw);
                validateInput(input);

            } catch {
                return reply({status:"error"},400);
            }

            const result = await preview(
                env.CHAYNOVA_DB, env, token, input
            );

            if (
                result?.status !== "preview_ready" ||
                result.mode !== mode ||
                result.quote_id !== input.quote_id ||
                result.request_key !== input.request_key ||
                result.discount_type !== "TRAVEL" ||
                result.delivery_method !== "CHAYNOVA" ||
                result.service !== "DIRECT" ||
                result.shipping_cents !== 0 ||
                result.final_sale !== true ||
                result.payment_allowed !== false ||
                result.policy_version !== VERSION ||
                result.policy_digest !== DIGEST ||
                !result.acknowledgments ||
                typeof result.acknowledgments !== "object" ||
                Array.isArray(result.acknowledgments) ||
                Object.keys(result.acknowledgments).length !== 4 ||
                !Object.keys(ACKS).every(key =>
                    Object.hasOwn(result.acknowledgments,key) &&
                    result.acknowledgments[key] === ACKS[key]
                ) ||
                typeof result.discount_percent !== "number" ||
                !Number.isFinite(result.discount_percent) ||
                result.discount_percent < 0.01 ||
                result.discount_percent > 100 ||
                Math.abs(
                    result.discount_percent * 100 -
                    Math.round(result.discount_percent * 100)
                ) > 0.00000001 ||
                !/^[a-f0-9]{64}$/.test(
                    result.confirmation || ""
                ) ||
                !Number.isSafeInteger(result.subtotal_cents) ||
                result.subtotal_cents < 0 ||
                !Number.isSafeInteger(result.tax_cents) ||
                result.tax_cents < 0 ||
                !Number.isSafeInteger(result.total_cents) ||
                result.total_cents <= 0 ||
                result.total_cents !==
                    result.subtotal_cents + result.tax_cents ||
                !Number.isSafeInteger(result.expires_at) ||
                result.expires_at <= Math.floor(Date.now()/1000) ||
                result.expires_at > Math.floor(Date.now()/1000)+900
            ) {
                throw Error("Invalid preview result");
            }

            return reply({
                status: result.status,
                mode: result.mode,
                quote_id: result.quote_id,
                request_key: result.request_key,
                confirmation: result.confirmation,
                policy_version: result.policy_version,
                policy_digest: result.policy_digest,
                acknowledgments: {
                    age:ACKS.age,
                    terms:ACKS.terms,
                    privacy:ACKS.privacy,
                    final:ACKS.final
                },
                discount_type: result.discount_type,
                discount_percent: result.discount_percent,
                delivery_method: result.delivery_method,
                delivery_service: result.service,
                subtotal_cents: result.subtotal_cents,
                shipping_cents: result.shipping_cents,
                tax_cents: result.tax_cents,
                total_cents: result.total_cents,
                expires_at: result.expires_at,
                final_sale: true,
                payment_allowed: false
            });

        } catch {
            return reply({
                status:"error",
                message:"Checkout preview unavailable."
            },503);
        }
    };
}
