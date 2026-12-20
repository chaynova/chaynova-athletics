
// CHAYNOVA Product & Inventory API
// Step 12.11.10F.2 — Product activation readiness protection

import {
  getProductReadiness
} from '../../lib/product-readiness.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }
});

const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), {status});
};

const str = (v, name, max = 200) => {
  if (
    typeof v !== 'string' ||
    !v.trim() ||
    v.trim().length > max
  ) fail(`Invalid ${name}.`);

  return v.trim();
};

const optional = (v, name, max = 200) =>
  v == null || v === '' ? null : str(v, name, max);

const int = (v, name, min = 0, max = 100000000) => {
  if (
    !Number.isSafeInteger(v) ||
    v < min ||
    v > max
  ) fail(`Invalid ${name}.`);

  return v;
};

const flag = v => int(v, 'active', 0, 1);

async function authorized(request, env) {
  const secret = env.CHAYNOVA_ADMIN_SECRET;
  const header = request.headers.get('Authorization') || '';

  if (!secret || !header.startsWith('Bearer ')) {
    return false;
  }

  const enc = new TextEncoder();

  const a = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      enc.encode(secret)
    )
  );

  const b = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      enc.encode(header.slice(7))
    )
  );

  let diff = 0;

  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }

  return diff === 0;
}

export async function onRequest({request, env}) {
  try {
    if (!await authorized(request, env)) {
      return json({
        status: 'error',
        message: 'Unauthorized access.'
      }, 401);
    }

    const db = env.CHAYNOVA_DB;

    const q = (sql, ...args) =>
      db.prepare(sql).bind(...args);

    const get = async (table, id) => {
      const row = await q(
        `SELECT * FROM ${table} WHERE id=?`,
        id
      ).first();

      if (!row) fail('Record not found.', 404);

      return row;
    };

    // ==========================================
    // READ OPERATIONS
    // ==========================================

    if (request.method === 'GET') {
      const u = new URL(request.url);

      if (u.searchParams.has('colors')) {
        const colors = await q(`
          SELECT
            MIN(color) AS color,
            COUNT(*) AS frequency
          FROM product_variants
          GROUP BY color COLLATE NOCASE
          ORDER BY frequency DESC, color COLLATE NOCASE
        `).all();

        return json({
          status: 'success',
          colors: colors.results
        });
      }

      if (u.searchParams.has('variant_id')) {
        const id = int(
          Number(u.searchParams.get('variant_id')),
          'variant_id',
          1
        );

        const variant = await get(
          'product_variants',
          id
        );

        const history = await q(`
          SELECT *
          FROM inventory_transactions
          WHERE variant_id=?
          ORDER BY id DESC
          LIMIT 200
        `, id).all();

        return json({
          status: 'success',
          variant,
          transactions: history.results
        });
      }

      if (u.searchParams.has('product_id')) {
        const id = int(
          Number(u.searchParams.get('product_id')),
          'product_id',
          1
        );

        const product = await get('products', id);

        const variants = await q(`
          SELECT *,
            stock_quantity-reserved_quantity
            AS available_quantity
          FROM product_variants
          WHERE product_id=?
          ORDER BY id
        `, id).all();

        return json({
          status: 'success',
          product,
          variants: variants.results
        });
      }

      const products = await q(`
        SELECT *
        FROM products
        ORDER BY id DESC
        LIMIT 500
      `).all();

      return json({
        status: 'success',
        products: products.results
      });
    }

    // ==========================================
    // REQUEST VALIDATION
    // ==========================================

    if (request.method !== 'POST') {
      return json({
        status: 'error',
        message: 'Method not allowed.'
      }, 405);
    }

    let b;

    try {
      b = await request.json();
    } catch {
      fail('Invalid JSON.');
    }

    if (!b || typeof b !== 'object' || Array.isArray(b)) {
      fail('Invalid request.');
    }

    const action = str(
      b.action,
      'action',
      40
    ).toUpperCase();

    // ==========================================
    // CREATE / UPDATE PRODUCT
    // ==========================================

    if (
      action === 'CREATE_PRODUCT' ||
      action === 'UPDATE_PRODUCT'
    ) {
      const fields = {
        model_number: str(
          b.model_number,
          'model number',
          80
        ),
        name: str(b.name, 'name'),
        description: optional(
          b.description,
          'description',
          5000
        ),
        brand: str(
          b.brand ?? 'Grand Sport',
          'brand'
        ),
        category: optional(
          b.category,
          'category'
        ),
        country_of_origin: optional(
          b.country_of_origin ?? 'Thailand',
          'country of origin'
        )
      };

      const values = Object.values(fields);

      if (action === 'CREATE_PRODUCT') {
        const row = await q(`
          INSERT INTO products (
            model_number,
            name,
            description,
            brand,
            category,
            country_of_origin,
            active
          )
          VALUES (?,?,?,?,?,?,0)
          RETURNING *
        `, ...values).first();

        return json({
          status: 'success',
          product: row
        }, 201);
      }

      const id = int(
        b.product_id,
        'product_id',
        1
      );

      await get('products', id);

      const row = await q(`
        UPDATE products SET
          model_number=?,
          name=?,
          description=?,
          brand=?,
          category=?,
          country_of_origin=?,
          updated_at=CURRENT_TIMESTAMP
        WHERE id=?
        RETURNING *
      `, ...values, id).first();

      return json({
        status: 'success',
        product: row
      });
    }

    // ==========================================
    // CREATE / UPDATE VARIANT
    // ==========================================

    if (
      action === 'CREATE_VARIANT' ||
      action === 'UPDATE_VARIANT'
    ) {
      const values = [
        str(b.sku, 'SKU', 100),
        str(b.color, 'color', 80),
        str(b.size, 'size', 80),
        int(b.purchase_cost_cents, 'purchase cost'),
        int(b.landed_cost_cents, 'landed cost'),
        int(b.regular_price_cents, 'regular price'),
        b.weight_grams == null
          ? null
          : int(b.weight_grams, 'weight', 1, 100000)
      ];

      if (action === 'CREATE_VARIANT') {
        const id = int(
          b.product_id,
          'product_id',
          1
        );

        await get('products', id);

        const row = await q(`
          INSERT INTO product_variants (
            product_id,
            sku,
            color,
            size,
            purchase_cost_cents,
            landed_cost_cents,
            regular_price_cents,
            weight_grams,
            stock_quantity,
            reserved_quantity,
            active
          )
          VALUES (?,?,?,?,?,?,?,?,0,0,0)
          RETURNING *
        `, id, ...values).first();

        return json({
          status: 'success',
          variant: row
        }, 201);
      }

      const id = int(
        b.variant_id,
        'variant_id',
        1
      );

      await get('product_variants', id);

      const row = await q(`
        UPDATE product_variants SET
          sku=?,
          color=?,
          size=?,
          purchase_cost_cents=?,
          landed_cost_cents=?,
          regular_price_cents=?,
          weight_grams=?,
          updated_at=CURRENT_TIMESTAMP
        WHERE id=?
        RETURNING *
      `, ...values, id).first();

      return json({
        status: 'success',
        variant: row
      });
    }

    // ==========================================
    // PRODUCT / VARIANT ACTIVATION
    // ==========================================

    if (
      action === 'SET_PRODUCT_ACTIVE' ||
      action === 'SET_VARIANT_ACTIVE'
    ) {
      const product =
        action === 'SET_PRODUCT_ACTIVE';

      const table = product
        ? 'products'
        : 'product_variants';

      const id = int(
        product ? b.product_id : b.variant_id,
        'id',
        1
      );

      const active = flag(b.active);

      await get(table, id);

      let readiness = null;

      // Product activation requires readiness.
      // Deactivation remains unrestricted.
      // Variant readiness integration follows in F.3.

      if (product && active === 1) {
        readiness = await getProductReadiness(
          db,
          id
        );

        if (!readiness.ready) {
          return json({
            status: 'error',
            code: 'PRODUCT_NOT_READY',
            message: 'Product activation blocked: readiness requirements not satisfied.',
            readiness
          }, 409);
        }
      }

      const row = await q(`
        UPDATE ${table}
        SET active=?,
            updated_at=CURRENT_TIMESTAMP
        WHERE id=?
        RETURNING *
      `, active, id).first();

      if (!row) {
        fail('Record not found.', 404);
      }

      const response = {
        status: 'success',
        record: row
      };

      if (readiness) {
        response.readiness = readiness;
      }

      return json(response);
    }

    // ==========================================
    // STOCK ADJUSTMENT
    // ==========================================

    if (action === 'ADJUST_STOCK') {
      const id = int(
        b.variant_id,
        'variant_id',
        1
      );

      const type = str(
        b.transaction_type,
        'transaction type',
        30
      ).toUpperCase();

      if (
        !['RECEIVED', 'DAMAGED', 'ADJUSTMENT']
          .includes(type)
      ) {
        fail('Unsupported manual transaction type.');
      }

      const change = int(
        b.quantity_change,
        'quantity change',
        -1000000,
        1000000
      );

      if (
        !change ||
        (type === 'RECEIVED' && change < 0) ||
        (type === 'DAMAGED' && change > 0)
      ) {
        fail('Invalid quantity change for transaction type.');
      }

      const notes = str(
        b.notes,
        'adjustment notes',
        1000
      );

      const reference = optional(
        b.reference,
        'reference',
        200
      );

      await get('product_variants', id);

      const results = await db.batch([
        q(`
          INSERT INTO inventory_transactions (
            variant_id,
            transaction_type,
            quantity_change,
            quantity_before,
            quantity_after,
            reference,
            notes,
            created_by
          )
          SELECT
            id,
            ?,
            ?,
            stock_quantity,
            stock_quantity+?,
            ?,
            ?,
            'ADMIN'
          FROM product_variants
          WHERE id=?
            AND stock_quantity+? >= reserved_quantity
            AND stock_quantity+? <= 100000000
        `,
          type,
          change,
          change,
          reference,
          notes,
          id,
          change,
          change
        ),

        q(`
          UPDATE product_variants
          SET stock_quantity=stock_quantity+?,
              updated_at=CURRENT_TIMESTAMP
          WHERE id=?
            AND changes()=1
        `, change, id)
      ]);

      if (results[0].meta.changes !== 1) {
        fail(
          'Adjustment exceeds available stock or stock limit.',
          409
        );
      }

      return json({
        status: 'success',
        variant: await get('product_variants', id)
      });
    }

    fail('Unknown action.');

  } catch (e) {
    if (e.status) {
      return json({
        status: 'error',
        message: e.message
      }, e.status);
    }

    if (
      /UNIQUE constraint failed/i.test(
        String(e.message)
      )
    ) {
      return json({
        status: 'error',
        message: 'Duplicate model number, SKU, or color/size combination.'
      }, 409);
    }

    console.error('Products API:', e.message);

    return json({
      status: 'error',
      message: 'Database operation failed.'
    }, 500);
  }
}
