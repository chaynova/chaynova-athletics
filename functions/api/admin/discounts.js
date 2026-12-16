
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

async function authenticate(request, env) {
  const secret = env.CHAYNOVA_ADMIN_SECRET;

  if (!secret || secret.length < 32) return false;

  const supplied = request.headers.get("Authorization") || "";

  if (!supplied.startsWith("Bearer ")) return false;

  const encoder = new TextEncoder();

  const expected = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256", encoder.encode(secret)
    )
  );

  const received = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256", encoder.encode(supplied.slice(7))
    )
  );

  let difference = 0;

  for (let i = 0; i < expected.length; i++) {
    difference |= expected[i] ^ received[i];
  }

  return difference === 0;
}

async function generateCode(db, type) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const prefix = type === "TRAVEL" ? "CT" : "CP";

  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = crypto.getRandomValues(new Uint8Array(7));

    const code = prefix + Array.from(bytes)
      .map(b => alphabet[b % alphabet.length])
      .join("");

    const existing = await db.prepare(
      "SELECT id FROM discount_codes WHERE code = ?"
    ).bind(code).first();

    if (!existing) {
      return code;
    }
  }

  throw new Error("Unable to generate unique discount code.");
}

export async function onRequest(context) {
  const { request, env } = context;

  if (!await authenticate(request, env)) {
    return json({
      status: "error",
      message: "Unauthorized access."
    }, 401);
  }

  const db = env.CHAYNOVA_DB;

  if (!db) {
    return json({
      status: "error",
      message: "Database unavailable."
    }, 503);
  }

  try {
    if (request.method === "GET") {
      const result = await db.prepare(`
        SELECT *
        FROM discount_codes
        ORDER BY id DESC
        LIMIT 500
      `).all();

      return json({
        status: "success",
        codes: result.results
      });
    }

    if (request.method !== "POST") {
      return json({
        status: "error",
        message: "Method not allowed."
      }, 405);
    }

    let body;

    try {
      body = await request.json();
    } catch {
      return json({
        status: "error",
        message: "Invalid JSON."
      }, 400);
    }

    if (!body || typeof body !== "object") {
      return json({
        status: "error",
        message: "Invalid request."
      }, 400);
    }

    const action = String(body.action || "")
      .trim().toUpperCase();

    if (action === "CREATE" || action === "ACTIVATE") {
  return json({
    status: "error",
    message: "Use the VIP Command Center to create or activate discount codes."
  }, 403);
}

if (action === "CREATE") {
      const type = String(body.type || "")
        .trim().toUpperCase();

      if (!["PRIVATE", "TRAVEL"].includes(type)) {
        return json({
          status: "error",
          message: "Invalid discount type."
        }, 400);
      }

      const maxUses = Number(body.max_uses ?? 1);

      if (!Number.isInteger(maxUses) ||
          maxUses < 1 || maxUses > 1000) {
        return json({
          status: "error",
          message: "Invalid usage limit."
        }, 400);
      }

      let expiresAt = null;

      if (body.expires_at) {
        const date = new Date(body.expires_at);

        if (!Number.isFinite(date.getTime()) ||
            date.getTime() <= Date.now()) {
          return json({
            status: "error",
            message: "Invalid expiration date."
          }, 400);
        }

        expiresAt = date.toISOString();
      }

      const code = await generateCode(db, type);
      const freeShipping = type === "TRAVEL" ? 1 : 0;

      const deliveryMethod =
        type === "TRAVEL" ? "CHAYNOVA" : "USPS";

      await db.prepare(`
        INSERT INTO discount_codes (
          code,
          type,
          discount_percent,
          free_shipping,
          delivery_method,
          active,
          max_uses,
          used_count,
          expires_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        code,
        type,
        66.33,
        freeShipping,
        deliveryMethod,
        1,
        maxUses,
        0,
        expiresAt
      ).run();

      return json({
        status: "success",
        code,
        type,
        discount_percent: 66.33,
        free_shipping: Boolean(freeShipping),
        delivery_method: deliveryMethod,
        max_uses: maxUses,
        expires_at: expiresAt
      }, 201);
    }

    if (action === "ACTIVATE" ||
        action === "DEACTIVATE") {

      const code = String(body.code || "")
        .trim().toUpperCase();

      if (!/^[A-Z0-9-]{1,64}$/.test(code)) {
        return json({
          status: "error",
          message: "Invalid code."
        }, 400);
      }

      const active = action === "ACTIVATE" ? 1 : 0;

      const result = await db.prepare(`
        UPDATE discount_codes
        SET active = ?
        WHERE code = ?
      `).bind(active, code).run();

      if (!result.meta.changes) {
        return json({
          status: "error",
          message: "Code not found."
        }, 404);
      }

      return json({
        status: "success",
        code,
        active: Boolean(active)
      });
    }

    return json({
      status: "error",
      message: "Invalid action."
    }, 400);

  } catch {
    return json({
      status: "error",
      message: "Administrator operation failed."
    }, 500);
  }
}
