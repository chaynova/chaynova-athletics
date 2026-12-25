export const PAYMENT_MODES = Object.freeze({
    TEST: "TEST",
    LIVE: "LIVE"
});

export function resolvePaymentMode(env = {}) {
    const mode = env.PAYMENT_MODE ?? "TEST";

    if (mode !== "TEST" && mode !== "LIVE") {
        throw new Error("INVALID_PAYMENT_MODE");
    }

    if (
        mode === "LIVE" &&
        env.LIVE_PAYMENTS_ENABLED !== "true"
    ) {
        throw new Error("LIVE_PAYMENTS_DISABLED");
    }

    return mode;
}

export function requirePaymentMode(mode) {
    if (mode !== "TEST" && mode !== "LIVE") {
        throw new Error("INVALID_PAYMENT_MODE");
    }

    return mode;
}

export function expectedStripeLivemode(mode) {
    return requirePaymentMode(mode) === "LIVE";
}

export function expectedDatabaseLivemode(mode) {
    return expectedStripeLivemode(mode) ? 1 : 0;
}

function validateStripeKeyOriginal20261226(key, mode) {
    const live = expectedStripeLivemode(mode);
    const prefix = live ? "sk_live_" : "sk_test_";

    return typeof key === "string" &&
        key.startsWith(prefix) &&
        /^[A-Za-z0-9_]+$/.test(
            key.slice(prefix.length)
        );
}

export function validateStripeSessionId(id, mode) {
    const live = expectedStripeLivemode(mode);
    const pattern = live
        ? /^cs_live_[A-Za-z0-9_]+$/
        : /^cs_test_[A-Za-z0-9_]+$/;

    return typeof id === "string" &&
        pattern.test(id);
}

export function validateStripeObjectMode(object, mode) {
    return object != null &&
        object.livemode === expectedStripeLivemode(mode);
}

export function validateDatabasePaymentMode(row, mode) {
    return row != null &&
        row.livemode === expectedDatabaseLivemode(mode);
}

export function validatePaymentContractMode(contract, mode) {
    requirePaymentMode(mode);

    return contract != null &&
        contract.mode === mode;
}


// Phase 1 restricted LIVE key compatibility. Validation only; never rewrite
// the credential passed to Stripe. Preserve every existing standard-key check.
export function validateStripeKey(key,mode){
    if(mode==='LIVE' && typeof key==='string' && key.startsWith('rk_live_')){
        if(!/^rk_live_[A-Za-z0-9_]{12,}$/.test(key))return false;
        return validateStripeKeyOriginal20261226('sk_live_'+key.slice('rk_live_'.length),mode);
    }
    return validateStripeKeyOriginal20261226(key,mode);
}
