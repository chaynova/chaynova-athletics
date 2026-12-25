function requireZip(zip) {
    if (typeof zip !== "string" ||
        !/^\d{5}$/.test(zip)) {
        throw Error("A five-digit ZIP code is required");
    }

    return zip;
}

function requireDatabase(db) {
    if (!db || typeof db.prepare !== "function") {
        throw Error("Delivery settings database unavailable");
    }
}

export async function listLocalDeliveryZips(db) {
    requireDatabase(db);

    const result = await db.prepare(`
        SELECT zip
        FROM local_delivery_zip_codes
        ORDER BY zip
    `).all();

    if (!result ||
        result.success === false ||
        !Array.isArray(result.results)) {
        throw Error("Unable to read delivery settings");
    }

    return Object.freeze(
        result.results.map(row => requireZip(row.zip))
    );
}

export async function hasLocalDeliveryZip(db, zip) {
    requireDatabase(db);
    requireZip(zip);

    const row = await db.prepare(`
        SELECT zip
        FROM local_delivery_zip_codes
        WHERE zip = ?
    `).bind(zip).first();

    return row !== null && row !== undefined
        && row.zip === zip;
}

export async function addLocalDeliveryZip(db, zip) {
    requireDatabase(db);
    requireZip(zip);

    const result = await db.prepare(`
        INSERT INTO local_delivery_zip_codes (zip)
        VALUES (?)
        ON CONFLICT(zip) DO NOTHING
    `).bind(zip).run();

    if (!result || result.success !== true ||
        ![0, 1].includes(result.meta?.changes)) {
        throw Error("Unable to save delivery ZIP");
    }

    return Object.freeze({
        zip,
        added: result.meta.changes === 1
    });
}

export async function removeLocalDeliveryZip(db, zip) {
    requireDatabase(db);
    requireZip(zip);

    const result = await db.prepare(`
        DELETE FROM local_delivery_zip_codes
        WHERE zip = ?
    `).bind(zip).run();

    if (!result || result.success !== true ||
        ![0, 1].includes(result.meta?.changes)) {
        throw Error("Unable to remove delivery ZIP");
    }

    return Object.freeze({
        zip,
        removed: result.meta.changes === 1
    });
}
