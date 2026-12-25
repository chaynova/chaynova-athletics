import {
    canonicalFitCart,
    fitSpecification,
    fitDigest,
    selectCertifiedPackage
} from "./package-fit-certification.mjs";

function requireDB(db){
    if(!db || typeof db.prepare!=="function"){
        throw Error("Certification database unavailable");
    }
}

function requireId(id){
    if(!Number.isSafeInteger(id)||id<1){
        throw Error("Invalid record identifier");
    }
    return id;
}

async function rows(statement){
    const result=await statement.all();

    if(result?.success!==true||
       !Array.isArray(result.results)){
        throw Error("Certification database read failed");
    }

    return result.results;
}

export async function loadFitVariants(db,items){
    requireDB(db);

    const cart=canonicalFitCart(items);
    const variants=[];

    for(const item of cart){
        const records=await rows(db.prepare(`
            SELECT
                v.id,v.sku,v.size,v.color,
                v.weight_grams,v.stock_quantity,
                v.reserved_quantity,v.active,
                p.active AS product_active,
                (
                    SELECT r.fit_revision
                    FROM product_fit_revisions r
                    WHERE r.variant_id=v.id
                    ORDER BY r.id DESC
                    LIMIT 1
                ) AS fit_revision
            FROM product_variants v
            JOIN products p ON p.id=v.product_id
            WHERE v.id=?
        `).bind(item.variant_id));

        if(records.length!==1){
            throw Error("Product unavailable");
        }

        const v=records[0];

        if(v.id!==item.variant_id||
           v.active!==1||
           v.product_active!==1||
           !Number.isSafeInteger(v.stock_quantity)||
           !Number.isSafeInteger(v.reserved_quantity)||
           v.reserved_quantity<0||
           v.stock_quantity<v.reserved_quantity||
           v.stock_quantity-v.reserved_quantity<item.quantity||
           !Number.isSafeInteger(v.weight_grams)||
           v.weight_grams<1||
           typeof v.fit_revision!=="string"||
           !/^[a-f0-9]{32}$/.test(v.fit_revision)){
            throw Error("Product fit or stock unavailable");
        }

        variants.push(Object.freeze(v));
    }

    return Object.freeze(variants);
}

export async function loadFitPackage(db,packageId){
    requireDB(db);
    requireId(packageId);

    const records=await rows(db.prepare(`
        SELECT *
        FROM shipping_packages
        WHERE id=?
    `).bind(packageId));

    if(records.length!==1||
       records[0].id!==packageId){
        throw Error("Package unavailable");
    }

    return Object.freeze(records[0]);
}

export async function previewFitSpecification(
    db,packageId,items
){
    const cart=canonicalFitCart(items);

    const [pkg,variants]=await Promise.all([
        loadFitPackage(db,packageId),
        loadFitVariants(db,cart)
    ]);

    const specification=fitSpecification(
        pkg,cart,variants
    );

    return {
        status:"success",
        specification,
        specification_digest:
            await fitDigest(specification),
        preview_only:true,
        physical_fit_confirmed:false,
        shipping_allowed:false,
        payment_allowed:false
    };
}

export async function readFitCertification(db,id){
    requireDB(db);
    requireId(id);

    const records=await rows(db.prepare(`
        SELECT id,package_id,specification_digest,
               physical_fit_confirmed,active,
               certified_at,revoked_at
        FROM package_fit_certifications
        WHERE id=?
    `).bind(id));

    if(records.length!==1||records[0].id!==id){
        throw Error("Certification unavailable");
    }

    return Object.freeze(records[0]);
}

export async function listFitCertifications(
    db,beforeId=null
){
    requireDB(db);

    if(beforeId!==null)requireId(beforeId);

    const records=await rows(db.prepare(`
        SELECT id,package_id,specification_digest,
               physical_fit_confirmed,active,
               certified_at,revoked_at
        FROM package_fit_certifications
        WHERE (? IS NULL OR id<?)
        ORDER BY id DESC
        LIMIT 100
    `).bind(beforeId,beforeId));

    return Object.freeze(records);
}

export async function selectStoredCertifiedPackage(
    db,items
){
    requireDB(db);

    const cart=canonicalFitCart(items);
    const variants=await loadFitVariants(db,cart);

    const packages=await rows(db.prepare(`
        SELECT *
        FROM shipping_packages
        WHERE active=1 AND verified=1
          AND auto_select=1 AND stock_quantity>0
        ORDER BY id
    `));

    const certifications=[];

    for(const pkg of packages){
        let specification;

        try{
            specification=fitSpecification(
                pkg,cart,variants
            );
        }catch{
            continue;
        }

        const digest=await fitDigest(specification);

        const matching=await rows(db.prepare(`
            SELECT id,package_id,specification_digest,
                   physical_fit_confirmed,active
            FROM package_fit_certifications
            WHERE package_id=?
              AND specification_digest=?
              AND active=1
              AND physical_fit_confirmed=1
        `).bind(pkg.id,digest));

        if(matching.length>1){
            throw Error("Ambiguous certification");
        }

        certifications.push(...matching);
    }

    return selectCertifiedPackage({
        packages,
        items:cart,
        variants,
        certifications
    });
}
