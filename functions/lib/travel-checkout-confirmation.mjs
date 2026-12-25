import {
    validateCheckoutPreviewInput
} from "./travel-checkout-preview.mjs";

import {
    TRUSTED_POLICY_VERSION,
    TRUSTED_POLICY_DIGEST,
    validateCheckoutAcknowledgments
} from "./trusted-checkout-policy.mjs";

const FIELDS = Object.freeze([
    "quote_id",
    "request_key",
    "customer",
    "confirmed",
    "policy_version",
    "policy_digest",
    "acks"
]);

function invalid(){
    throw Error("Invalid checkout confirmation");
}

export function validateTravelConfirmationInput(input){
    if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        Object.getPrototypeOf(input) !== Object.prototype
    ) invalid();

    const keys = Reflect.ownKeys(input);

    if (
        keys.length !== FIELDS.length ||
        keys.some(key => !FIELDS.includes(key)) ||
        FIELDS.some(key => !Object.hasOwn(input,key))
    ) invalid();

    if (
        typeof input.confirmed !== "string" ||
        !/^[a-f0-9]{64}$/.test(input.confirmed) ||
        input.policy_version !== TRUSTED_POLICY_VERSION ||
        input.policy_digest !== TRUSTED_POLICY_DIGEST
    ) invalid();

    const preview = validateCheckoutPreviewInput({
        quote_id: input.quote_id,
        request_key: input.request_key,
        customer: input.customer
    });

    const acks = input.acks;
    const required = ["age","terms","privacy","final"];

    if (
        !acks ||
        typeof acks !== "object" ||
        Array.isArray(acks) ||
        Object.getPrototypeOf(acks) !== Object.prototype ||
        Reflect.ownKeys(acks).length !== required.length ||
        required.some(key =>
            !Object.hasOwn(acks,key) || acks[key] !== true
        )
    ) invalid();

    return Object.freeze({
        quote_id: preview.quote_id,
        request_key: preview.request_key,
        customer: preview.customer,
        confirmed: input.confirmed,
        policy_version: TRUSTED_POLICY_VERSION,
        policy_digest: TRUSTED_POLICY_DIGEST,
        acks: Object.freeze({
            age: true,
            terms: true,
            privacy: true,
            final: true
        })
    });
}

export function verifyTravelConfirmationPolicy(
    input,
    trustedPolicy
){
    if (
        !trustedPolicy ||
        trustedPolicy.version !== TRUSTED_POLICY_VERSION ||
        trustedPolicy.digest !== TRUSTED_POLICY_DIGEST ||
        trustedPolicy.final_sale_required !== true ||
        input.policy_version !== trustedPolicy.version ||
        input.policy_digest !== trustedPolicy.digest
    ) invalid();

    return validateCheckoutAcknowledgments(
        trustedPolicy,
        input.policy_version,
        input.acks
    );
}
