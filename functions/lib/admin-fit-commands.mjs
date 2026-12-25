import {
    canonicalFitCart
} from "./package-fit-certification.mjs";

import {
    loadFitPackage,
    previewFitSpecification,
    readFitCertification,
    listFitCertifications
} from "./package-fit-store.mjs";

const COMMANDS=Object.freeze([
    "FIT/HELP",
    "FIT/LIST",
    "FIT/LIST/<before_id>",
    "FIT/INFO/<certification_id>",
    "FIT/PREVIEW/<package_id>/<variant_id:quantity>",
    "FIT/REVISION/<variant_id>/CONFIRM",
    "FIT/CERTIFY/<package_id>/<cart>/<digest>/CONFIRM",
    "FIT/REVOKE/<certification_id>/CONFIRM"
]);

function id(value){
    if(typeof value!=="string"||
       !/^[1-9][0-9]{0,14}$/.test(value)){
        throw Error("Invalid identifier");
    }

    const n=Number(value);

    if(!Number.isSafeInteger(n)){
        throw Error("Invalid identifier");
    }

    return n;
}

function cart(value){
    if(typeof value!=="string"||
       !value.length||value.length>600){
        throw Error("Invalid merchandise cart");
    }

    return canonicalFitCart(
        value.split(",").map(entry=>{
            const pair=entry.split(":");

            if(pair.length!==2){
                throw Error("Invalid merchandise entry");
            }

            return {
                variant_id:id(pair[0]),
                quantity:id(pair[1])
            };
        })
    );
}

function confirmed(value){
    if(value!=="CONFIRM"){
        throw Error("Explicit confirmation required");
    }
}

async function write(statement){
    const result=await statement.run();

    if(result?.success!==true||
       result?.meta?.changes!==1){
        throw Error("Certification write rejected");
    }

    return result.meta;
}

function revision(){
    const bytes=crypto.getRandomValues(
        new Uint8Array(16)
    );

    return [...bytes]
        .map(b=>b.toString(16).padStart(2,"0"))
        .join("");
}

function success(data={}){
    return {
        status:"success",
        ...data,
        shipping_allowed:false,
        payment_allowed:false
    };
}

export function createAdminFitCommandHandler({
    authorizeAdmin
}={}){
    if(typeof authorizeAdmin!=="function"){
        throw Error("Administrator authorization required");
    }

    return async function handleFitCommand(
        db,command,context
    ){
        if(await authorizeAdmin(context)!==true){
            throw Error("Unauthorized administrator");
        }

        if(typeof command!=="string"||
           !command.length||command.length>1000){
            throw Error("Invalid FIT command");
        }

        const parts=command.trim()
            .split("/")
            .map(p=>p.trim());

        if(parts[0]?.toUpperCase()!=="FIT"){
            throw Error("Invalid FIT command");
        }

        const action=parts[1]?.toUpperCase();

        if(action==="HELP"&&parts.length===2){
            return success({
                commands:COMMANDS,
                cart_example:"101:2,102:1",
                physical_testing_required:true
            });
        }

        if(!db||typeof db.prepare!=="function"){
            throw Error("Certification database unavailable");
        }

        if(action==="LIST"&&
           (parts.length===2||parts.length===3)){
            return success({
                certifications:
                    await listFitCertifications(
                        db,
                        parts.length===3?id(parts[2]):null
                    )
            });
        }

        if(action==="INFO"&&parts.length===3){
            return success({
                certification:
                    await readFitCertification(
                        db,id(parts[2])
                    )
            });
        }

        if(action==="PREVIEW"&&parts.length===4){
            return previewFitSpecification(
                db,id(parts[2]),cart(parts[3])
            );
        }

        if(action==="REVISION"&&parts.length===4){
            confirmed(parts[3]);

            const variantId=id(parts[2]);
            const nextRevision=revision();

            await write(db.prepare(`
                INSERT INTO product_fit_revisions
                (variant_id,fit_revision)
                SELECT id,?
                FROM product_variants
                WHERE id=?
            `).bind(nextRevision,variantId));

            return success({
                variant_id:variantId,
                fit_revision:nextRevision,
                previous_fit_invalidated:true
            });
        }

        if(action==="CERTIFY"&&parts.length===6){
            confirmed(parts[5]);

            const packageId=id(parts[2]);
            const items=cart(parts[3]);
            const expectedDigest=parts[4];

            if(!/^[a-f0-9]{64}$/.test(expectedDigest)){
                throw Error("Invalid specification digest");
            }

            const pkg=await loadFitPackage(
                db,packageId
            );

            if(pkg.active!==1||
               pkg.verified!==1||
               pkg.auto_select!==1||
               pkg.stock_quantity<1){
                throw Error("Package not eligible");
            }

            const preview=await previewFitSpecification(
                db,packageId,items
            );

            if(preview.specification_digest!==
               expectedDigest){
                throw Error("Specification changed");
            }

            const spec=preview.specification;

            // Guard the write against concurrent changes
            // to package and merchandise specifications.
            const conditions=[];
            const args=[
                packageId,
                expectedDigest,
                packageId,
                spec.package_code,
                spec.package_type,
                ...spec.dimensions,
                spec.empty_weight_grams,
                spec.max_weight_grams,
                spec.max_items
            ];

            for(const v of spec.merchandise){
                conditions.push(`
                    AND EXISTS (
                        SELECT 1
                        FROM product_variants v
                        JOIN products p
                          ON p.id=v.product_id
                        WHERE v.id=?
                          AND v.sku=?
                          AND v.size=?
                          AND v.color=?
                          AND v.weight_grams=?
                          AND v.active=1
                          AND p.active=1
                          AND v.stock_quantity
                              -v.reserved_quantity>=?
                          AND (
                              SELECT r.fit_revision
                              FROM product_fit_revisions r
                              WHERE r.variant_id=v.id
                              ORDER BY r.id DESC
                              LIMIT 1
                          )=?
                    )
                `);

                args.push(
                    v.variant_id,
                    v.sku,
                    v.size,
                    v.color,
                    v.weight_grams,
                    v.quantity,
                    v.fit_revision
                );
            }

            const meta=await write(db.prepare(`
                INSERT INTO package_fit_certifications
                (
                    package_id,
                    specification_digest,
                    physical_fit_confirmed,
                    active
                )
                SELECT ?,?,1,1
                FROM shipping_packages s
                WHERE s.id=?
                  AND s.package_code=?
                  AND s.package_type=?
                  AND s.length_inches=?
                  AND s.width_inches=?
                  AND s.height_inches=?
                  AND s.empty_weight_grams=?
                  AND s.max_weight_grams=?
                  AND s.max_items=?
                  AND s.active=1
                  AND s.verified=1
                  AND s.auto_select=1
                  AND s.stock_quantity>0
                ${conditions.join("\n")}
            `).bind(...args));

            return success({
                certification_id:meta.last_row_id??null,
                package_id:packageId,
                specification_digest:expectedDigest,
                physical_fit_confirmed:true
            });
        }

        if(action==="REVOKE"&&parts.length===4){
            confirmed(parts[3]);

            const certificationId=id(parts[2]);

            await write(db.prepare(`
                UPDATE package_fit_certifications
                SET active=0,
                    revoked_at=CURRENT_TIMESTAMP
                WHERE id=? AND active=1
            `).bind(certificationId));

            return success({
                certification_id:certificationId,
                revoked:true
            });
        }

        throw Error("Use FIT/HELP for instructions");
    };
}
