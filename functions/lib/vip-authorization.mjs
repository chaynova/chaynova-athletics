import { vipDiscountBp } from "./vip-discount.mjs";
import { getSession } from "./customer-session.mjs";

export function normalizeVipCode(value) {
    if (typeof value !== "string" ||
        value.length > 64) {
        throw new Error("Invalid VIP code.");
    }

    const code = value.trim().toUpperCase();

    if (!/^C[PT][ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{7}$/.test(code)) {
        throw new Error("Invalid VIP code.");
    }

    return code;
}

export function validateVipRecord(row, code) {
    if (!row ||
        !Number.isSafeInteger(row.id) ||
        row.id < 1 ||
        !Number.isSafeInteger(row.customer_id) ||
        row.customer_id < 1) {
        throw new Error("VIP code unavailable.");
    }

    const expectedType = code.startsWith("CP")
        ? "PRIVATE"
        : "TRAVEL";

    if (row.type !== expectedType ||
        row.active !== 1 ||
        row.customer_active !== 1 ||
        row.max_uses !== 1 ||
        row.used_count !== 0 ||
        row.reserved_count !== 0) {
        throw new Error("VIP code unavailable.");
    }

    const travel = row.type === "TRAVEL";

    if (row.delivery_method !==
            (travel ? "CHAYNOVA" : "USPS") ||
        row.free_shipping !== (travel ? 1 : 0)) {
        throw new Error("Invalid VIP configuration.");
    }

    return {
        code_id: row.id,
        customer_id: row.customer_id,
        type: row.type,
        discount_bp: vipDiscountBp(row.type, row.discount_percent),
        delivery_method: row.delivery_method,
        free_shipping: travel,
        delivery_authorization_required: false
    };
}

// Internal server-only authorization lookup.
// This does not consume a code or grant a session.
export async function resolveVipCode(
    db,
    token,
    rawCode,
    now = Math.floor(Date.now() / 1000)
) {
    if (!db ||
        !Number.isSafeInteger(now) ||
        now < 0) {
        throw new Error("VIP authorization unavailable.");
    }

    const code = normalizeVipCode(rawCode);

    const session = await getSession(db, token, now);

    if (!session) {
        throw new Error("Customer session unavailable.");
    }

    const row = await db.prepare(`
        SELECT
            d.id,
            d.customer_id,
            d.type,
            d.active,
            d.discount_percent,
            d.delivery_method,
            d.free_shipping,
            d.max_uses,
            d.used_count,
            v.active AS customer_active,
            (
                SELECT count(*)
                FROM discount_reservations r
                WHERE r.code_id = d.id
            ) AS reserved_count
        FROM discount_codes d
        JOIN vip_customers v
            ON v.id = d.customer_id
        WHERE d.code = ?
          AND d.active = 1
          AND v.active = 1
          AND d.starts_at IS NOT NULL
          AND d.expires_at IS NOT NULL
          AND datetime(d.starts_at)
              <= datetime(?, 'unixepoch')
          AND datetime(d.expires_at)
              > datetime(?, 'unixepoch')
        LIMIT 1
    `).bind(code, now, now).first();

    const vip = validateVipRecord(row, code);

    return {
        ...vip,
        owner: session.owner,
        session_expires: session.expires,
        authorization_only: true,
        session_granted: false,
        code_consumed: false
    };
}
