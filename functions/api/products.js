import {hasPhotoSlots,photoViews} from "../lib/photo-slots.mjs";

import {publicCheckoutState} from "../lib/public-checkout-state.mjs";
import {
    CATALOG_MODE,
    getCatalogVisibility,
    getCatalogConditions
} from "../lib/catalog-visibility.js";

const HEADERS = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, max-age=0",
    "X-Content-Type-Options": "nosniff"
};

function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: HEADERS
    });
}

function emptyCatalog() {
    return json({
        status: "success",
        currency: "USD",
        catalog_mode: CATALOG_MODE.HIDDEN,
        catalog_visible: false,
        purchasing_enabled: false,
    payment_mode: null,
        total_products: 0,
        products: []
    });
}

function unavailable() {
    return json({
        status: "error",
        message: "Product catalog temporarily unavailable.",
        catalog_mode: CATALOG_MODE.HIDDEN,
        catalog_visible: false,
        purchasing_enabled: false,
    payment_mode: null,
        total_products: 0,
        products: []
    }, 503);
}

export function createProductsHandler({checkoutState=publicCheckoutState}={}){
 return async function onRequestGet(context) {
    const { env } = context;

    try {
        if (!env.CHAYNOVA_DB) {
            return unavailable();
        }

        const db = env.CHAYNOVA_DB;

        const visibility = await getCatalogVisibility(env);

        if (
            !visibility ||
            visibility.visible !== true ||
            ![
                CATALOG_MODE.PREVIEW,
                CATALOG_MODE.LIVE
            ].includes(visibility.mode)
        ) {
            return emptyCatalog();
        }

        const isPreview =
            visibility.mode === CATALOG_MODE.PREVIEW;

        const conditions =
            getCatalogConditions(visibility.mode);

        const settingsGuard = isPreview
            ? `
                EXISTS (
                    SELECT 1
                    FROM business_settings bs
                    WHERE bs.id = 1
                      AND bs.store_mode = 'PREPARATION'
                      AND bs.public_catalog_preview_enabled = 1
                )
            `
            : `
                EXISTS (
                    SELECT 1
                    FROM business_settings bs
                    WHERE bs.id = 1
                      AND bs.store_mode = 'LIVE'
                      AND bs.launch_approved = 1
                )
            `;

        const inventoryFields = isPreview
            ? ""
            : `,
                v.weight_grams,
                v.stock_quantity - v.reserved_quantity
                    AS available_quantity
            `;

        const imageColorGuard = isPreview
            ? `
                AND EXISTS (
                    SELECT 1
                    FROM product_variants v
                    WHERE v.product_id = p.id
                      AND (${conditions.variant})
                      AND (
                          i.color IS NULL
                          OR TRIM(i.color) = ''
                          OR v.color = i.color COLLATE NOCASE
                      )
                )
            `
            : "";

        const slotsReady = await hasPhotoSlots(db);
        const [products, variants, images, referenceRows, slotRows] = await db.batch([
            db.prepare(`
                SELECT
                    p.id,
                    p.model_number,
                    p.name,
                    p.description,
                    p.brand,
                    p.category,
                    p.country_of_origin
                FROM products p
                WHERE (${conditions.product})
                  AND (${settingsGuard})
                ORDER BY p.model_number
            `),

            db.prepare(`
                SELECT
                    v.id,
                    v.product_id,
                    v.sku,
                    v.color,
                    v.size,
                    v.regular_price_cents
                    ${inventoryFields}
                FROM product_variants v
                JOIN products p ON p.id = v.product_id
                WHERE (${conditions.product})
                  AND (${conditions.variant})
                  AND (${settingsGuard})
                ORDER BY
                    v.product_id,
                    v.color,
                    v.size
            `),

            db.prepare(`
                SELECT
                    i.id,
                    i.product_id,
                    i.color,
                    i.alt_text,
                    i.object_key,
                    i.is_primary,
                    i.display_order
                FROM product_images i
                JOIN products p ON p.id = i.product_id
                WHERE (${conditions.product})
                  AND (${conditions.image})
                  AND (${settingsGuard})
                  ${imageColorGuard}
                ORDER BY
                    i.product_id,
                    i.is_primary DESC,
                    i.display_order,
                    i.id
            `),
            db.prepare(`
                SELECT i.product_id,i.color FROM product_images i
                JOIN products p ON p.id=i.product_id
                WHERE i.is_primary=1 AND i.active=1 AND i.deletion_pending=0
                  AND (${conditions.product}) AND (${settingsGuard})
                ORDER BY i.id
            `),
            slotsReady ? db.prepare("SELECT product_id,role,color_key,photo_id FROM chaynova_photo_slots")
                : db.prepare("SELECT NULL AS product_id,NULL AS role,NULL AS color_key,NULL AS photo_id WHERE 0")
        ]);

        const latestVisibility =
            await getCatalogVisibility(env);

        if (
            !latestVisibility ||
            latestVisibility.visible !== true ||
            latestVisibility.mode !== visibility.mode
        ) {
            return emptyCatalog();
        }

        const catalog = products.results.map(product => {
            const productVariants = variants.results.filter(
                v => v.product_id === product.id
            );

            const productImages = images.results.filter(
                i => i.product_id === product.id
            );

            return {
                ...product,
                photo_views: photoViews({
                    productId:product.id,
                    colors:[...new Set(productVariants.map(v=>v.color))],
                    visibleImages:productImages,
                    assignments:slotRows.results,
                    referenceColor:referenceRows.results.find(r=>r.product_id===product.id)?.color
                }),

                variants: productVariants.map(v => {
                    const variant = {
                        id: v.id,
                        sku: v.sku,
                        color: v.color,
                        size: v.size,
                        regular_price_cents:
                            v.regular_price_cents
                    };

                    if (!isPreview) {
                        variant.weight_grams =
                            v.weight_grams;

                        variant.available_quantity =
                            v.available_quantity;

                        variant.in_stock =
                            v.available_quantity > 0;
                    }

                    return variant;
                }),

                images: productImages.map(i => ({
                    id: i.id,
                    color: i.color,
                    alt_text: i.alt_text,
                    is_primary: i.is_primary === 1,
                    display_order: i.display_order,
                    url: `/api/product-image?id=${i.id}`
                }))
            };
        }).filter(
            product => product.variants.length > 0
        );

        const gate=await checkoutState(env);
        const purchasingEnabled=visibility.mode===CATALOG_MODE.LIVE && gate.purchasing_enabled===true;
        return json({
            status: "success",
            currency: "USD",
            catalog_mode: visibility.mode,
            catalog_visible: true,
            purchasing_enabled: purchasingEnabled,
            payment_mode:purchasingEnabled?gate.payment_mode:null,
            total_products: catalog.length,
            products: catalog
        });

    } catch (error) {
        console.error("Product catalog unavailable.");

        return unavailable();
    }
}

}
export const onRequestGet=createProductsHandler();
