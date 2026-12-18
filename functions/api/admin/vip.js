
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
    await crypto.subtle.digest("SHA-256", encoder.encode(secret))
  );

  const received = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(supplied.slice(7)))
  );

  let difference = 0;

  for (let i = 0; i < expected.length; i++) {
    difference |= expected[i] ^ received[i];
  }

  return difference === 0;
}

function fail(message, status = 400) {
  return json({ status: "error", message }, status);
}

function success(data = {}) {
  return json({ status: "success", ...data });
}

function normalizePhone(value) {
  let phone = String(value || "").replace(/\D/g, "");

  if (phone.length === 11 && phone.startsWith("1")) {
    phone = phone.slice(1);
  }

  return /^\d{10}$/.test(phone) ? "+1" + phone : null;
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

const SELECT_CODES = `
  SELECT
    d.id,
    d.code,
    d.type,
    d.discount_percent,
    d.free_shipping,
    d.delivery_method,
    d.active,
    d.max_uses,
    d.used_count,
    d.starts_at,
    d.expires_at,
    d.created_at,
    c.id AS customer_id,
    c.full_name,
    c.phone,
    c.email,
    c.street_address,
    c.city,
    c.state,
    c.zip,
    c.active AS customer_active,
    c.sms_consent,
    c.sms_opt_out_at
  FROM discount_codes d
  LEFT JOIN vip_customers c
    ON d.customer_id = c.id
`;

const COMMANDS = [
  "VIP/P/name/phone/email/address/city state zip",
  "VIP/T/name/phone/email/address/city state zip",
  "VIP/CODE/P",
  "VIP/CODE/T",
  "VIP/CODE/INFO",
  "VIP/CODE/SEND",
  "VIP/CODE/OFF",
  "VIP/CODE/ON",
  "VIP/FIND/name",
  "VIP/FIND/phone",
  "VIP/FIND/email",
  "VIP/FIND/code",
  "VIP/LIST",
  "VIP/LIST/P",
  "VIP/LIST/T",
  "VIP/HELP"
];

const ZONE = "America/New_York";

function dateValue(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? date : null;
}

function midnight(date) {
  const day = date.toISOString().slice(0, 10);
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  for (const hour of [4, 5]) {
    const candidate = new Date(+date + hour * 3600000);
    const parts = Object.fromEntries(fmt.formatToParts(candidate).map(p => [p.type, p.value]));
    if (`${parts.year}-${parts.month}-${parts.day}` === day && parts.hour === "00" && parts.minute === "00") return candidate.toISOString();
  }
  throw new Error("Unable to resolve New York midnight.");
}

async function promotion(db, type) {
  const settings = await db.prepare(`
    SELECT timezone, grand_opening_start, grand_opening_end,
           private_discount_percent, travel_discount_percent
    FROM business_settings WHERE id = 1
  `).first();
  if (!settings || settings.timezone !== ZONE) return null;
  const start = dateValue(settings.grand_opening_start);
  const end = dateValue(settings.grand_opening_end);
  const percent = type === "TRAVEL" ? settings.travel_discount_percent : settings.private_discount_percent;
  if (!start || !end || +end < +start || !Number.isFinite(percent) || percent <= 0 || percent > 100) return null;
  const startsAt = midnight(start);
  const expiresAt = midnight(new Date(+end + 86400000));
  if (Date.now() >= Date.parse(expiresAt)) return null;
  return { percent, startsAt, expiresAt };
}

function displayDate(value, inclusiveEnd = false) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: ZONE, month: "short", day: "numeric", year: "numeric"
  }).format(new Date(timestamp - (inclusiveEnd ? 1 : 0)));
}

function codeStatement(db, customerId, type, code, promo) {
  return db.prepare(`
    INSERT INTO discount_codes (
      customer_id,
      code,
      type,
      discount_percent,
      free_shipping,
      delivery_method,
      active,
      max_uses,
      used_count,
      starts_at,
      expires_at
    )
    VALUES (?, ?, ?, ?, ?, ?, 1, 1, 0, ?, ?)
  `).bind(
    customerId,
    code,
    type,
    promo.percent,
    type === "TRAVEL" ? 1 : 0,
    type === "TRAVEL" ? "CHAYNOVA" : "USPS",
    promo.startsAt,
    promo.expiresAt
  );
}

async function findCode(db, code) {
  return db.prepare(
    SELECT_CODES + " WHERE d.code = ?"
  ).bind(code).first();
}

function invitation(row) {
  const shipping = row.type === "TRAVEL"
    ? "Free CHAYNOVA delivery in eligible areas."
    : "USPS shipping charges apply.";

  return [
    `Hi ${row.full_name}!`,
    "CHAYNOVA ATHLETICS invites you to our Grand Opening.",
    `Enjoy ${row.discount_percent}% OFF merchandise.`,
    shipping,
    `Your exclusive code: ${row.code}`,
    "Shop: https://chaynova.com/shop.html",
    `Valid ${displayDate(row.starts_at) || "upon activation"} through ${displayDate(row.expires_at, true) || "the stated expiration"}.`,
    "ALL SALES FINAL during Grand Opening, except legally required refunds or approved exceptions.",
    "Phone verification required at checkout.",
    "Reply STOP to opt out."
  ].join("\n");
}

export async function onRequest(context) {
  const { request, env } = context;

  if (!await authenticate(request, env)) {
    return fail("Unauthorized access.", 401);
  }

  const db = env.CHAYNOVA_DB;

  if (!db) {
    return fail("Database unavailable.", 503);
  }

  try {
    if (request.method === "GET") {
      const result = await db.prepare(
        SELECT_CODES + " ORDER BY d.id DESC LIMIT 500"
      ).all();

      return success({ codes: result.results });
    }

    if (request.method !== "POST") {
      return fail("Method not allowed.", 405);
    }

    let body;

    try {
      body = await request.json();
    } catch {
      return fail("Invalid JSON.");
    }

    if (!body || typeof body.command !== "string") {
      return fail("A VIP command is required.");
    }

    const command = body.command.trim();

    if (command.length > 1000) {
      return fail("Command is too long.");
    }

    const parts = command.split("/").map(p => p.trim());
    const upper = parts.map(p => p.toUpperCase());

    if (upper[0] !== "VIP") {
      return fail("Use VIP/HELP for instructions.");
    }

    if (upper[1] === "HELP" && parts.length === 2) {
      return success({ commands: COMMANDS });
    }

    // LIST ALL, PRIVATE OR TRAVEL CODES
    if (upper[1] === "LIST") {
      const filter = upper[2] || "";

      if (parts.length > 3 ||
          !["", "P", "T"].includes(filter)) {
        return fail("Use VIP/LIST, VIP/LIST/P or VIP/LIST/T.");
      }

      let query = SELECT_CODES;
      let statement;

      if (filter) {
        query += " WHERE d.type = ?";
        query += " ORDER BY d.id DESC LIMIT 500";

        statement = db.prepare(query).bind(
          filter === "P" ? "PRIVATE" : "TRAVEL"
        );
      } else {
        statement = db.prepare(
          query + " ORDER BY d.id DESC LIMIT 500"
        );
      }

      const result = await statement.all();

      return success({
        count: result.results.length,
        codes: result.results
      });
    }

    // FIND BY NAME, PHONE, EMAIL OR CODE
    if (upper[1] === "FIND") {
      const search = parts[2] || "";

      if (parts.length !== 3 || search.length < 2) {
        return fail("Enter a name, phone, email or code.");
      }

      const phone = normalizePhone(search);
      const term = "%" + search + "%";

      const result = await db.prepare(
        SELECT_CODES + `
          WHERE c.full_name LIKE ?
             OR c.email LIKE ?
             OR c.phone = ?
             OR d.code LIKE ?
          ORDER BY d.id DESC
          LIMIT 100
        `
      ).bind(term, term, phone || search, term).all();

      return success({
        count: result.results.length,
        codes: result.results
      });
    }

    // REGISTER NEW CUSTOMER AND CREATE CODE
    if (["P", "T"].includes(upper[1])) {
      if (parts.length < 4 || parts.length > 7) {
        return fail("Use VIP/P/name/phone or VIP/T/name/phone.");
      }

      const type = upper[1] === "P" ? "PRIVATE" : "TRAVEL";
      const name = parts[2];
      const phone = normalizePhone(parts[3]);
      const email = parts[4] || null;
      const address = parts[5] || null;
      const location = parts[6] || "";

      if (!name || name.length > 120 || !phone) {
        return fail("Valid name and US phone number required.");
      }

      if (email && (
        email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      )) {
        return fail("Invalid email address.");
      }

      if (address && address.length > 250) {
        return fail("Address is too long.");
      }

      let city = null;
      let state = null;
      let zip = null;

      if (location) {
        const match = location.match(
          /^(.+?)\s+([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/
        );

        if (!match) {
          return fail("Use city, state and ZIP format: Albany NY 12206");
        }

        city = match[1].replace(/,$/, "").trim();
        state = match[2].toUpperCase();
        zip = match[3];
      }

      const existing = await db.prepare(`
        SELECT id FROM vip_customers WHERE phone = ?
      `).bind(phone).first();

      if (existing) {
        return fail(
          "Customer already exists. Use VIP/FIND/phone.",
          409
        );
      }

      const promo = await promotion(db, type);
      if (!promo) return fail("Configure valid, unexpired Grand Opening dates and discounts first.", 409);

     const code = await generateCode(db, type);

      // Atomic customer and discount creation
      await db.batch([
        db.prepare(`
          INSERT INTO vip_customers (
            full_name, phone, email,
            street_address, city, state, zip
          )
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).bind(
          name, phone, email,
          address, city, state, zip
        ),

        db.prepare(`
          INSERT INTO discount_codes (
            customer_id, code, type,
            discount_percent, free_shipping,
            delivery_method, active,
            max_uses, used_count,
            starts_at, expires_at
          )
          VALUES (
            (SELECT id FROM vip_customers WHERE phone = ?),
            ?, ?, ?, ?, ?, 1, 1, 0, ?, ?
          )
        `).bind(
          phone,
          code,
          type,
          promo.percent,
          type === "TRAVEL" ? 1 : 0,
          type === "TRAVEL" ? "CHAYNOVA" : "USPS",
          promo.startsAt,
          promo.expiresAt
        )
      ]);

      const row = await findCode(db, code);

      return success({
        message: "VIP customer registered.",
        code: row,
        invitation_preview: invitation(row),
        sms_sent: false
      });
    }

    // MANAGE EXISTING CODE
    if (parts.length !== 3) {
      return fail("Use VIP/HELP for instructions.");
    }

    const code = upper[1];
    const action = upper[2];

    if (!/^[A-Z0-9-]{1,64}$/.test(code)) {
      return fail("Invalid discount code.");
    }

    const row = await findCode(db, code);

    if (!row) {
      return fail("Discount code not found.", 404);
    }

    // CUSTOMER INFORMATION
    if (action === "INFO") {
      return success({ code: row });
    }

    // ACTIVATE OR DEACTIVATE
    if (action === "OFF" || action === "ON") {
      const active = action === "ON" ? 1 : 0;

      if (active) {
        if (!row.customer_id || !row.customer_active) {
          return fail("Active VIP customer required.");
        }

        if (row.used_count >= row.max_uses) {
          return fail("Code usage limit reached.");
        }

        if (row.expires_at &&
            Date.parse(row.expires_at) <= Date.now()) {
          return fail("Code has expired.");
        }
      }

      await db.prepare(`
        UPDATE discount_codes
        SET active = ?
        WHERE id = ?
      `).bind(active, row.id).run();

      return success({
        code,
        active: Boolean(active)
      });
    }

    // CREATE NEW CODE FOR EXISTING CUSTOMER
    if (action === "P" || action === "T") {
      if (!row.customer_id || !row.customer_active) {
        return fail("Active VIP customer required.");
      }

      const type = action === "P" ? "PRIVATE" : "TRAVEL";
      const promo = await promotion(db, type);
      if (!promo) return fail("Configure valid, unexpired Grand Opening dates and discounts first.", 409);
      const newCode = await generateCode(db, type);

      await codeStatement(
        db, row.customer_id, type, newCode, promo
      ).run();

      const created = await findCode(db, newCode);

      return success({
        message: "New discount code created.",
        code: created,
        invitation_preview: invitation(created),
        sms_sent: false
      });
    }

    // PREPARE INVITATION
    if (action === "SEND") {
      if (!row.customer_id || !row.customer_active ||
          !row.active || !row.phone) {
        return fail("Active customer and code required.");
      }

      if (row.used_count >= row.max_uses ||
          (row.expires_at &&
           Date.parse(row.expires_at) <= Date.now())) {
        return fail("Code expired or already used.");
      }

      if (!row.sms_consent || row.sms_opt_out_at) {
        return fail("Customer SMS consent is required.", 403);
      }

      const message = invitation(row);

      const result = await db.prepare(`
        INSERT INTO vip_invitations (
          discount_code_id,
          customer_id,
          phone,
          message,
          status
        )
        VALUES (?, ?, ?, ?, 'PENDING')
      `).bind(
        row.id,
        row.customer_id,
        row.phone,
        message
      ).run();

      return success({
        message: "Invitation prepared. SMS provider not connected.",
        invitation_id: result.meta.last_row_id,
        phone: row.phone,
        invitation: message,
        invitation_status: "PENDING",
        sms_sent: false
      });
    }

    return fail("Unknown command. Use VIP/HELP.");

  } catch {
    return fail("VIP operation failed.", 500);
  }
}
