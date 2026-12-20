
/**
 * CHAYNOVA ATHLETICS
 * Centralized Product Readiness Validation
 *
 * Version: 1.1.1
 * Approved business rules: ACT-01 through ACT-18
 *
 * This module performs read-only validation.
 * It does not activate records, modify inventory,
 * approve publication or enable purchasing.
 */

export const READINESS_VERSION = "1.1.1";

const MAX_PRICE_CENTS = 100000000;
const MAX_WEIGHT_GRAMS = 100000;

function hasText(value, max = 200) {
    return (
        typeof value === "string" &&
        value.trim().length > 0 &&
        Array.from(value.trim()).length <= max && !value.includes("\0")
    );
}

function isTestIdentifier(value) {
    return (
        typeof value === "string" &&
        /^test/i.test(value.trim())
    );
}

function validPositiveInteger(value, max) {
    return (
        Number.isSafeInteger(value) &&
        value > 0 &&
        value <= max
    );
}

function normalizeColor(value) {
    return typeof value === "string"
        ? value.trim().replace(/[A-Z]/g, c => c.toLowerCase())
        : "";
}

function issue(code, message) {
    return { code, message };
}

function result(errors, warnings) {
    return {
        version: READINESS_VERSION,
        ready: errors.length === 0,
        errors,
        warnings
    };
}

/**
 * Validate an individual variant.
 *
 * Parent activation is deliberately independent.
 * Zero available inventory does not block activation.
 */

export function evaluateVariantReadiness(
    product,
    variant,
    images = []
) {
    const errors = [];
    const warnings = [];

    if (!product || !variant) {
        errors.push(issue(
            "RECORD_MISSING",
            "Product or variant record is missing."
        ));

        return result(errors, warnings);
    }

    if (variant.product_id !== product.id) {
        errors.push(issue(
            "INVALID_PARENT",
            "Variant does not belong to this product."
        ));
    }

    // ACT-01 and ACT-02

    if (isTestIdentifier(product.model_number)) {
        errors.push(issue(
            "TEST_PRODUCT",
            "Test products cannot be activated."
        ));
    }

    if (isTestIdentifier(variant.sku)) {
        errors.push(issue(
            "TEST_VARIANT",
            "Test variants cannot be activated."
        ));
    }

    if (!hasText(variant.sku, 100)) {
        errors.push(issue(
            "INVALID_SKU",
            "A valid SKU is required."
        ));
    }

    if (!hasText(variant.color, 80)) {
        errors.push(issue(
            "INVALID_COLOR",
            "A valid color is required."
        ));
    }

    if (!hasText(variant.size, 80)) {
        errors.push(issue(
            "INVALID_SIZE",
            "A valid size is required."
        ));
    }

    // ACT-07

    if (!validPositiveInteger(
        variant.purchase_cost_cents,
        MAX_PRICE_CENTS
    )) {
        errors.push(issue(
            "INVALID_PURCHASE_COST",
            "Purchase cost must be a positive amount."
        ));
    }

    // ACT-08

    if (!validPositiveInteger(
        variant.landed_cost_cents,
        MAX_PRICE_CENTS
    )) {
        errors.push(issue(
            "INVALID_LANDED_COST",
            "Landed cost must be a positive amount."
        ));
    }

    // ACT-09

    if (!validPositiveInteger(
        variant.regular_price_cents,
        MAX_PRICE_CENTS
    )) {
        errors.push(issue(
            "INVALID_REGULAR_PRICE",
            "Regular selling price must be positive."
        ));
    }

    // ACT-10

    if (!validPositiveInteger(
        variant.weight_grams,
        MAX_WEIGHT_GRAMS
    )) {
        errors.push(issue(
            "INVALID_WEIGHT",
            "Shipping weight must be a whole number between 1 and 100000 grams."
        ));
    }

    // ACT-11

    const color = normalizeColor(variant.color);

    const matchingPhoto = images.some(image =>
        image.product_id === product.id &&
        image.active === 1 && (image.deletion_pending ?? 0) === 0 &&
        color !== "" &&
        normalizeColor(image.color) === color
    );

    if (!matchingPhoto) {
        errors.push(issue(
            "MISSING_COLOR_PHOTO",
            `An active photo is required for color: ${variant.color || "Unknown"}.`
        ));
    }

    // ACT-12: Warning only.

    if (
        validPositiveInteger(
            variant.regular_price_cents,
            MAX_PRICE_CENTS
        ) &&
        validPositiveInteger(
            variant.landed_cost_cents,
            MAX_PRICE_CENTS
        ) &&
        variant.regular_price_cents <
        variant.landed_cost_cents
    ) {
        warnings.push(issue(
            "BELOW_LANDED_COST",
            "Regular selling price is below landed cost."
        ));
    }

    // Inventory integrity.

    const validInventory =
        Number.isSafeInteger(variant.stock_quantity) &&
        Number.isSafeInteger(variant.reserved_quantity) &&
        variant.stock_quantity >= 0 &&
        variant.reserved_quantity >= 0 &&
        variant.reserved_quantity <= variant.stock_quantity;

    if (!validInventory) {
        errors.push(issue(
            "INVALID_INVENTORY",
            "Stock or reserved inventory is invalid."
        ));
    }

    // ACT-13: Zero stock is allowed.

    if (
        validInventory &&
        variant.stock_quantity -
        variant.reserved_quantity === 0
    ) {
        warnings.push(issue(
            "OUT_OF_STOCK",
            "This variant has no available inventory."
        ));
    }

    return result(errors, warnings);
}

/**
 * Validate a parent product.
 *
 * At least one variant must satisfy readiness.
 * Incomplete inactive variants may remain drafts.
 * Every active variant must satisfy readiness.
 */

export function evaluateProductReadiness(
    product,
    variants = [],
    images = []
) {
    const errors = [];
    const warnings = [];

    if (!product) {
        errors.push(issue(
            "PRODUCT_MISSING",
            "Product record is missing."
        ));

        return result(errors, warnings);
    }

    // ACT-01

    if (isTestIdentifier(product.model_number)) {
        errors.push(issue(
            "TEST_PRODUCT",
            "Test products cannot be activated."
        ));
    }

    // ACT-03

    const requiredFields = [
        ["model_number", "Model number", 80],
        ["name", "Product name", 200],
        ["description", "Product description", 5000],
        ["brand", "Brand", 200],
        ["category", "Category", 200],
        ["country_of_origin", "Country of origin", 200]
    ];

    for (const [field, label, max] of requiredFields) {
        if (!hasText(product[field], max)) {
            errors.push(issue(
                `INVALID_${field.toUpperCase()}`,
                `${label} is missing or invalid.`
            ));
        }
    }

    const ownImages = images.filter(image =>
        image.product_id === product.id
    );

    const activeImages = ownImages.filter(image =>
        image.active === 1 && (image.deletion_pending ?? 0) === 0
    );

    // ACT-05

    if (activeImages.length === 0) {
        errors.push(issue(
            "MISSING_ACTIVE_PHOTO",
            "At least one active product photo is required."
        ));
    }

    // ACT-06

    const primaryImages = activeImages.filter(image =>
        image.is_primary === 1
    );

    if (primaryImages.length !== 1) {
        errors.push(issue(
            "INVALID_PRIMARY_PHOTO_COUNT",
            "Exactly one active primary photo is required."
        ));
    }

    const ownVariants = variants.filter(variant =>
        variant.product_id === product.id
    );

    const variantResults = ownVariants.map(variant => ({
        variant_id: variant.id,
        sku: variant.sku,
        active: variant.active,
        ...evaluateVariantReadiness(
            product,
            variant,
            ownImages
        )
    }));

    const readyVariants = variantResults.filter(
        variant => variant.ready
    );

    // ACT-04

    if (ownVariants.length === 0) {
        errors.push(issue(
            "MISSING_VARIANTS",
            "At least one variant is required."
        ));
    } else if (readyVariants.length === 0) {
        errors.push(issue(
            "NO_READY_VARIANTS",
            "At least one variant must satisfy readiness requirements."
        ));
    }

    for (const variant of variantResults) {
        if (variant.active === 1 && !variant.ready) {
            errors.push(issue(
                "INVALID_ACTIVE_VARIANT",
                `Active variant ${variant.sku} does not satisfy readiness requirements.`
            ));
        }

        if (variant.active === 0 && !variant.ready) {
            warnings.push(issue(
                "INCOMPLETE_DRAFT_VARIANT",
                `Inactive variant ${variant.sku} is incomplete.`
            ));
        }

        for (const warning of variant.warnings) {
            warnings.push(issue(
                warning.code,
                `${variant.sku}: ${warning.message}`
            ));
        }
    }

    return {
        ...result(errors, warnings),
        summary: {
            total_variants: ownVariants.length,
            ready_variants: readyVariants.length,
            active_variants: ownVariants.filter(
                variant => variant.active === 1
            ).length,
            active_photos: activeImages.length,
            active_primary_photos: primaryImages.length
        },
        variants: variantResults
    };
}

/**
 * Read a product and its associated records.
 * D1 batch provides a consistent read transaction.
 */

export async function loadProductReadinessContext(
    db,
    productId
) {
    if (!db) {
        throw new Error("Database binding is unavailable.");
    }

    if (!validPositiveInteger(productId, 100000000)) {
        throw new Error("Invalid product ID.");
    }

    const results = await db.batch([
        db.prepare(
            "SELECT * FROM products WHERE id = ?"
        ).bind(productId),

        db.prepare(
            `SELECT *
             FROM product_variants
             WHERE product_id = ?
             ORDER BY id`
        ).bind(productId),

        db.prepare(
            `SELECT *
             FROM product_images
             WHERE product_id = ?
             ORDER BY display_order, id`
        ).bind(productId)
    ]);

    return {
        product: results[0].results?.[0] || null,
        variants: results[1].results || [],
        images: results[2].results || []
    };
}

/**
 * Read-only product readiness assessment.
 */

export async function getProductReadiness(
    db,
    productId
) {
    const context = await loadProductReadinessContext(
        db,
        productId
    );

    const assessment = evaluateProductReadiness(context.product, context.variants, context.images);
    const sql = await db.prepare("SELECT ready FROM chaynova_product_readiness WHERE product_id=?").bind(productId).first();
    return enforceDatabaseReadiness(assessment, sql);
}

/**
 * Read-only variant readiness assessment.
 */

export async function getVariantReadiness(
    db,
    variantId
) {
    if (!db) {
        throw new Error("Database binding is unavailable.");
    }

    if (!validPositiveInteger(variantId, 100000000)) {
        throw new Error("Invalid variant ID.");
    }

    const variant = await db.prepare(
        `SELECT *
         FROM product_variants
         WHERE id = ?`
    ).bind(variantId).first();

    if (!variant) {
        return result([
            issue(
                "VARIANT_MISSING",
                "Variant record is missing."
            )
        ], []);
    }

    const context = await loadProductReadinessContext(
        db,
        variant.product_id
    );

    const currentVariant = context.variants.find(
        item => item.id === variantId
    );

    const assessment = evaluateVariantReadiness(context.product, currentVariant, context.images);
    const sql = await db.prepare("SELECT ready FROM chaynova_variant_readiness WHERE variant_id=?").bind(variantId).first();
    return enforceDatabaseReadiness(assessment, sql);
}
function enforceDatabaseReadiness(assessment, sql) {
    if (sql?.ready !== 1) {
        assessment.ready = false;
        assessment.errors.push(issue("DATABASE_NOT_READY", "Database readiness requirements are not satisfied."));
    }
    return assessment;
}
