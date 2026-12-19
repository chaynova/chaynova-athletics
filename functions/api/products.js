export async function onRequestGet(context) {
    const { env } = context;

    const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };

    try {
        if (!env.CHAYNOVA_DB) {
            throw new Error("Database unavailable");
        }

        const db = env.CHAYNOVA_DB;

        const products = await db.prepare(`
            SELECT
                id,
                model_number,
                name,
                description,
                brand,
                category,
                country_of_origin
            FROM products
            WHERE active = 1
              AND model_number NOT LIKE 'TEST%'
            ORDER BY model_number
        `).all();

        const variants = await db.prepare(`
            SELECT
                v.id,
                v.product_id,
                v.sku,
                v.color,
                v.size,
                v.regular_price_cents,
                v.weight_grams,
                v.stock_quantity - v.reserved_quantity
                    AS available_quantity
            FROM product_variants v
            JOIN products p ON p.id = v.product_id
            WHERE p.active = 1
              AND v.active = 1
              AND p.model_number NOT LIKE 'TEST%'
            ORDER BY v.product_id, v.color, v.size
        `).all();

        const images = await db.prepare(`
            SELECT
                i.id,
                i.product_id,
                i.color,
                i.alt_text,
                i.is_primary,
                i.display_order
            FROM product_images i
            JOIN products p ON p.id = i.product_id
            WHERE p.active = 1
              AND i.active = 1
              AND p.model_number NOT LIKE 'TEST%'
            ORDER BY
                i.product_id,
                i.is_primary DESC,
                i.display_order,
                i.id
        `).all();

        const catalog = products.results.map(product => {
            const productVariants = variants.results.filter(
                v => v.product_id === product.id
            );

            const productImages = images.results.filter(
                i => i.product_id === product.id
            );

            return {
                ...product,

                variants: productVariants.map(v => ({
                    id: v.id,
                    sku: v.sku,
                    color: v.color,
                    size: v.size,
                    regular_price_cents:
                        v.regular_price_cents,
                    weight_grams: v.weight_grams,
                    available_quantity:
                        v.available_quantity,
                    in_stock: v.available_quantity > 0
                })),

                images: productImages.map(i => ({
                    id: i.id,
                    color: i.color,
                    alt_text: i.alt_text,
                    is_primary: i.is_primary === 1,
                    display_order: i.display_order,
                    url: `/api/product-image?id=${i.id}`
                }))
            };
        }).filter(product => product.variants.length > 0);

        return new Response(JSON.stringify({
            status: "success",
            currency: "USD",
            total_products: catalog.length,
            products: catalog
        }), {
            status: 200,
            headers
        });

    } catch (error) {
        console.error("Product catalog error:", error);

        return new Response(JSON.stringify({
            status: "error",
            message: "Product catalog temporarily unavailable."
        }), {
            status: 500,
            headers
        });
    }
}
