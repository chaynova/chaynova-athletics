import {
    resolvePaymentMode,
    expectedDatabaseLivemode
} from "./payment-mode.mjs";

export function requirePaymentDatabaseMode(
    env,
    databaseMode
) {
    const mode = resolvePaymentMode(env);

    if (
        databaseMode !== "TEST" &&
        databaseMode !== "LIVE"
    ) {
        throw Error("INVALID_DATABASE_MODE");
    }

    if (databaseMode !== mode) {
        throw Error("DATABASE_MODE_MISMATCH");
    }

    return Object.freeze({
        mode,
        livemode: expectedDatabaseLivemode(mode)
    });
}

export async function verifyPaymentDatabase(
    db,
    env
) {
    if (!db || typeof db.prepare !== "function") {
        throw Error("PAYMENT_DATABASE_UNAVAILABLE");
    }

    const row = await db.prepare(
        "SELECT mode FROM payment_environment WHERE id=1"
    ).first();

    if (!row) {
        throw Error("DATABASE_ENVIRONMENT_UNVERIFIED");
    }

    return requirePaymentDatabaseMode(
        env,
        row.mode
    );
}
