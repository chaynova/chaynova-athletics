import * as module from "./trusted-checkout-policy.mjs";

export const VERSION = module.TRUSTED_POLICY_VERSION;
export const DIGEST = module.TRUSTED_POLICY_DIGEST;

export const ACKS = Object.freeze({
    age:"I confirm that I am 18 years of age or older.",
    terms:"I have reviewed and agree to the Terms and Conditions and applicable shipping and return policies.",
    privacy:"I acknowledge the Privacy Policy.",
    final:"I acknowledge that ALL SALES FINAL applies to this purchase. No change-of-mind returns or exchanges, except as required by law or under approved exceptions."
});

if (
    VERSION !== "CN-VIP-2026-12-26-1.0.7" ||
    DIGEST !== "5bd49edec448ec6ff44c6f9c966979fb42b1456cc9d0c373f53339a2d904cc04"
) {
    throw Error("Trusted policy version or digest changed");
}
