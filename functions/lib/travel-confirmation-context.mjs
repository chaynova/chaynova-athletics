import {
    validateTravelConfirmationInput,
    verifyTravelConfirmationPolicy
} from "./travel-checkout-confirmation.mjs";

import {
    loadTrustedCheckoutPolicy
} from "./trusted-checkout-policy.mjs";

import {
    createTravelCheckoutPreview
} from "./travel-checkout-orchestration.mjs";

export function createTravelConfirmationContext({
    preview = createTravelCheckoutPreview(),
    loadPolicy = loadTrustedCheckoutPolicy
} = {}){
    return async function prepare(db,env,token,raw){
        const input = validateTravelConfirmationInput(raw);

        const policy = await loadPolicy(db,env);

        const acks = verifyTravelConfirmationPolicy(
            input,policy
        );

        const customer = input.customer;

        const customerFields = {
            name:customer.name,
            email:customer.email,
            phone:customer.phone,
            address:customer.address,
            delivery_instructions:
                customer.delivery_instructions,
            delivery_arrangement:
                customer.delivery_arrangement
        };

        const verified = await preview(
            db,env,token,{
                quote_id:input.quote_id,
                request_key:input.request_key,
                customer:customerFields
            }
        );

        if (
            verified.status !== "preview_ready" ||
            verified.mode !== "TEST" ||
            verified.quote_id !== input.quote_id ||
            verified.request_key !== input.request_key ||
            verified.policy_version !== policy.version ||
            verified.policy_digest !== policy.digest ||
            verified.confirmation !== input.confirmed ||
            verified.final_sale !== true ||
            verified.discount_type !== "TRAVEL" ||
            verified.delivery_method !== "CHAYNOVA" ||
            verified.service !== "DIRECT" ||
            verified.shipping_cents !== 0 ||
            verified.payment_allowed !== false ||
            !Number.isSafeInteger(verified.expires_at) ||
            verified.expires_at <=
                Math.floor(Date.now()/1000)
        ){
            throw Error("Checkout confirmation mismatch");
        }

        return Object.freeze({
            status:"confirmation_verified",
            mode:"TEST",
            quote_id:input.quote_id,
            request_key:input.request_key,
            confirmation:input.confirmed,
            policy_version:policy.version,
            policy_digest:policy.digest,
            acks,
            subtotal_cents:verified.subtotal_cents,
            shipping_cents:verified.shipping_cents,
            tax_cents:verified.tax_cents,
            total_cents:verified.total_cents,
            discount_percent:verified.discount_percent,
            expires_at:verified.expires_at,
            final_sale:true,
            reservation_created:false,
            payment_allowed:false
        });
    };
}
