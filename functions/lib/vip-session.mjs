import {
    resolveVipCode,
    normalizeVipCode
} from "./vip-authorization.mjs";

import {
    sessionHash
} from "./checkout-local.mjs";

import {
    getSession,
    sessionCookie
} from "./customer-session.mjs";

export function createVipSessionToken() {
    return Array.from(
        crypto.getRandomValues(new Uint8Array(32)),
        value => value.toString(16).padStart(2,"0")
    ).join("");
}

// Internal server-only operation.
// Public callers must enforce same-origin checks,
// request limits and rate limiting before calling.
export async function authorizeVipSession(
    db,
    token,
    rawCode,
    now = Math.floor(Date.now()/1000)
) {
    if (!db ||
        !Number.isSafeInteger(now) ||
        now < 0) {
        throw new Error("VIP authorization unavailable.");
    }

    const code = normalizeVipCode(rawCode);

    const vip = await resolveVipCode(
        db, token, code, now
    );

    const session = await getSession(
        db, token, now
    );

    if (!session ||
        session.owner !== vip.owner ||
        session.expires !== vip.session_expires) {
        throw new Error("Customer session unavailable.");
    }

    if (session.vip !== 0 &&
        session.vip !== vip.customer_id) {
        throw new Error("VIP session conflict.");
    }

    const nextToken = createVipSessionToken();

    const oldHash = await sessionHash(token);
    const nextHash = await sessionHash(nextToken);

    // Revalidate the code and session atomically.
    // Never authorize a customer-supplied VIP ID.
    const rotation = db.prepare(`
        UPDATE local_sessions
        SET token_hash = ?,
            vip = ?,
            address = ''
        WHERE token_hash = ?
          AND owner = ?
          AND vip = ?
          AND expires = ?
          AND expires > ?
          AND EXISTS (
              SELECT 1
              FROM discount_codes d
              JOIN vip_customers v
                ON v.id = d.customer_id
              WHERE d.id = ?
                AND d.code = ?
                AND d.customer_id = ?
                AND d.type = ?
                AND d.discount_percent = ?
                AND d.delivery_method = ?
                AND d.free_shipping = ?
                AND d.active = 1
                AND v.active = 1
                AND d.max_uses = 1
                AND d.used_count = 0
                AND datetime(d.starts_at)
                    <= datetime(?, 'unixepoch')
                AND datetime(d.expires_at)
                    > datetime(?, 'unixepoch')
                AND NOT EXISTS (
                    SELECT 1
                    FROM discount_reservations r
                    WHERE r.code_id = d.id
                )
          )
    `).bind(
        nextHash,
        vip.customer_id,
        oldHash,
        session.owner,
        session.vip,
        session.expires,
        now,
        vip.code_id,
        code,
        vip.customer_id,
        vip.type,
        vip.discount_bp / 100,
        vip.delivery_method,
        vip.free_shipping ? 1 : 0,
        now,
        now
    );

    const authorization = db.prepare(`
        INSERT INTO local_vip_authorizations
            (token_hash,code_id,authorized_at,expires)
        VALUES (
            ?,?,?,
            (
                SELECT min(
                    s.expires,
                    CAST(strftime('%s',d.expires_at) AS INTEGER)
                )
                FROM local_sessions s
                JOIN discount_codes d ON d.id=?
                WHERE s.token_hash=?
            )
        )
        ON CONFLICT(token_hash) DO UPDATE SET
            code_id=excluded.code_id,
            authorized_at=excluded.authorized_at,
            expires=excluded.expires
    `).bind(
        nextHash,vip.code_id,now,
        vip.code_id,nextHash
    );

    await db.batch([
        rotation,

        db.prepare(`
            INSERT INTO checkout_local_guard
            SELECT CASE WHEN changes()=1
                THEN 1 ELSE 0 END
        `),

        authorization,

        db.prepare(`
            DELETE FROM checkout_local_guard
        `)
    ]);

    return {
        status: "success",
        token: nextToken,
        cookie: sessionCookie(nextToken).replace(
            /Max-Age=\d+/i,
            "Max-Age=" + Math.max(
                0,
                Math.min(3600, session.expires-now)
            )
        ),
        code_id: vip.code_id,
        type: vip.type,
        discount_bp: vip.discount_bp,
        delivery_method: vip.delivery_method,
        free_shipping: vip.free_shipping,
        delivery_authorization_required:
            vip.delivery_authorization_required,
        session_expires: session.expires,
        code_consumed: false
    };
}
