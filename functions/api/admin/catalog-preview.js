export async function onRequestGet(context) {
    const { request, env } = context;

    const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow"
    };

    function respond(data, status = 200) {
        return new Response(JSON.stringify(data), {
            status,
            headers
        });
    }

    async function authorized() {
        const secret = env.CHAYNOVA_ADMIN_SECRET;
        const authorization =
            request.headers.get("Authorization") || "";

        if (!secret || !authorization.startsWith("Bearer ")) {
            return false;
        }

        const supplied = authorization.slice(7);
        const encoder = new TextEncoder();

        const expectedHash = new Uint8Array(
            await crypto.subtle.digest(
                "SHA-256",
                encoder.encode(secret)
            )
        );

        const suppliedHash = new Uint8Array(
            await crypto.subtle.digest(
                "SHA-256",
                encoder.encode(supplied)
            )
        );

        let difference = 0;

        for (let i = 0; i < expectedHash.length; i++) {
            difference |= expectedHash[i] ^ suppliedHash[i];
        }

        return difference === 0;
    }

    try {
        if (!(await authorized())) {
            return respond({
                status: "error",
                message: "Unauthorized access."
            }, 401);
        }

        const db = env.CHAYNOVA_DB;

        if (!db) {
            throw new Error("Database unavailable");
        }

        const [products, variants, images] = await db.batch([
            db.prepare(`
                SELECT
                    id,
                    model_number,
                    name,
                    description,
                    brand,
                    category,
                    country_of_origin,
                    active
                FROM products
                WHERE model_number NOT LIKE 'TEST%'
                ORDER BY model_number
            `),

            db.prepare(`
                SELECT
                    v.id,
                    v.product_id,
                    v.sku,
                    v.color,
                    v.size,
                    v.regular_price_cents,
                    v.weight_grams,
                    v.stock_quantity - v.reserved_quantity
                        AS available_quantity,
                    v.active
                FROM product_variants v
                JOIN products p ON p.id = v.product_id
                WHERE p.model_number NOT LIKE 'TEST%'
                ORDER BY v.product_id, v.color, v.size
            `),

            db.prepare(`
                SELECT
                    i.id,
                    i.product_id,
                    i.color,
                    i.alt_text,
                    i.is_primary,
                    i.display_order
                FROM product_images i
                JOIN products p ON p.id = i.product_id
                WHERE i.active = 1
                  AND p.model_number NOT LIKE 'TEST%'
                ORDER BY
                    i.product_id,
                    i.is_primary DESC,
                    i.display_order,
                    i.id
            `)
        ]);

        const catalog = products.results.map(product => ({
            ...product,

            variants: variants.results
                .filter(v => v.product_id === product.id)
                .map(v => ({
                    id: v.id,
                    sku: v.sku,
                    color: v.color,
                    size: v.size,
                    regular_price_cents:
                        v.regular_price_cents,
                    weight_grams: v.weight_grams,
                    available_quantity:
                        v.available_quantity,
                    in_stock: v.available_quantity > 0,
                    active: v.active
                })),

            images: images.results
                .filter(i => i.product_id === product.id)
                .map(i => ({
                    id: i.id,
                    color: i.color,
                    alt_text: i.alt_text,
                    is_primary: i.is_primary === 1,
                    display_order: i.display_order,
                    url: `/api/admin/preview-image?id=${i.id}`
                }))
        }));

        return respond({
            status: "success",
            preview_mode: true,
            checkout_enabled: false,
            currency: "USD",
            total_products: catalog.length,
            total_skus: variants.results.length,
            total_images: images.results.length,
            total_available_stock: variants.results.reduce(
                (total, v) => total + v.available_quantity,
                0
            ),
            products: catalog
        });

    } catch (error) {
        console.error("Private catalog preview error:", error);

        return respond({
            status: "error",
            message: "Catalog preview temporarily unavailable."
        }, 500);
    }
}
