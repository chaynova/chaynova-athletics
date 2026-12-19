export async function onRequestGet(context) {
    const { request, env } = context;

    const headers = {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow",
        "Cross-Origin-Resource-Policy": "same-origin"
    };

    function respond(data, status = 200) {
        return new Response(JSON.stringify(data), {
            status,
            headers: {
                ...headers,
                "Content-Type": "application/json; charset=utf-8"
            }
        });
    }

    async function authorized() {
        const secret = env.CHAYNOVA_ADMIN_SECRET;
        const authorization =
            request.headers.get("Authorization") || "";

        if (!secret || !authorization.startsWith("Bearer ")) {
            return false;
        }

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
                encoder.encode(authorization.slice(7))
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

        const url = new URL(request.url);
        const imageId = Number(url.searchParams.get("id"));

        if (!Number.isSafeInteger(imageId) || imageId <= 0) {
            return respond({
                status: "error",
                message: "Valid image ID required."
            }, 400);
        }

        const db = env.CHAYNOVA_DB;
        const bucket = env.PRODUCT_IMAGES;

        if (!db || !bucket) {
            throw new Error("Required binding unavailable.");
        }

        const image = await db.prepare(`
            SELECT
                i.id,
                i.object_key,
                i.content_type
            FROM product_images i
            JOIN products p ON p.id = i.product_id
            WHERE i.id = ?
              AND i.active = 1
              AND p.model_number NOT LIKE 'TEST%'
        `).bind(imageId).first();

        if (!image) {
            return respond({
                status: "error",
                message: "Image not found."
            }, 404);
        }

        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/gif",
            "image/avif"
        ];

        if (!allowedTypes.includes(image.content_type)) {
            return respond({
                status: "error",
                message: "Unsupported image type."
            }, 415);
        }

        const object = await bucket.get(image.object_key);

        if (!object) {
            return respond({
                status: "error",
                message: "Image file not found."
            }, 404);
        }

        return new Response(object.body, {
            status: 200,
            headers: {
                ...headers,
                "Content-Type": image.content_type,
                "Content-Length": String(object.size),
                "Content-Disposition": "inline",
                "Content-Security-Policy": "default-src 'none'; sandbox"
            }
        });

    } catch (error) {
        console.error("Private preview image error:", error);

        return respond({
            status: "error",
            message: "Image temporarily unavailable."
        }, 500);
    }
}
