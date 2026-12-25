function integer(value,min=1){
    return Number.isSafeInteger(value)&&value>=min;
}

function measurement(value){
    return typeof value==="number" &&
        Number.isFinite(value)&&value>0&&value<=200;
}

export function canonicalFitCart(items){
    if(!Array.isArray(items)||!items.length||items.length>100){
        throw Error("Invalid certification cart");
    }

    const counts=new Map();
    let total=0;

    for(const item of items){
        if(!integer(item?.variant_id)||
           !integer(item?.quantity)){
            throw Error("Invalid certification item");
        }

        total+=item.quantity;

        if(total>100){
            throw Error("Certification quantity exceeded");
        }

        counts.set(
            item.variant_id,
            (counts.get(item.variant_id)||0)+item.quantity
        );
    }

    return [...counts.entries()]
        .sort((a,b)=>a[0]-b[0])
        .map(([variant_id,quantity])=>({
            variant_id,quantity
        }));
}

export function fitSpecification(pkg,items,variants){
    if(!integer(pkg?.id)||
       typeof pkg.package_code!=="string"||
       !pkg.package_code||
       ![pkg.length_inches,pkg.width_inches,pkg.height_inches]
           .every(measurement)||
       !integer(pkg.empty_weight_grams)||
       !integer(pkg.max_weight_grams)||
       !integer(pkg.max_items)){
        throw Error("Invalid package specification");
    }

    if(!Array.isArray(variants)){
        throw Error("Missing product specifications");
    }

    const cart=canonicalFitCart(items);
    let quantity=0;
    let weight=pkg.empty_weight_grams;

    const merchandise=cart.map(item=>{
        const matches=variants.filter(
            v=>v.id===item.variant_id
        );

        if(matches.length!==1){
            throw Error("Missing or ambiguous product");
        }

        const v=matches[0];

        if(!integer(v.weight_grams)||
           typeof v.sku!=="string"||!v.sku||
           typeof v.size!=="string"||!v.size||
           typeof v.color!=="string"||!v.color||
           typeof v.fit_revision!=="string"||
           !v.fit_revision.trim()){
            throw Error("Unverified product specification");
        }

        quantity+=item.quantity;
        weight+=v.weight_grams*item.quantity;

        return {
            ...item,
            sku:v.sku,
            size:v.size,
            color:v.color,
            weight_grams:v.weight_grams,
            fit_revision:v.fit_revision
        };
    });

    if(!Number.isSafeInteger(weight)||
       quantity>pkg.max_items||
       weight>pkg.max_weight_grams||
       weight>31751){
        throw Error("Package capacity exceeded");
    }

    return {
        package_id:pkg.id,
        package_code:pkg.package_code,
        package_type:pkg.package_type??null,
        dimensions:[
            pkg.length_inches,
            pkg.width_inches,
            pkg.height_inches
        ],
        empty_weight_grams:pkg.empty_weight_grams,
        max_weight_grams:pkg.max_weight_grams,
        max_items:pkg.max_items,
        quantity,
        total_weight_grams:weight,
        merchandise
    };
}

export async function fitDigest(specification){
    const bytes=new TextEncoder().encode(
        JSON.stringify(specification)
    );

    const digest=await crypto.subtle.digest(
        "SHA-256",bytes
    );

    return [...new Uint8Array(digest)]
        .map(b=>b.toString(16).padStart(2,"0"))
        .join("");
}

export async function selectCertifiedPackage({
    packages,
    items,
    variants,
    certifications
}){
    if(!Array.isArray(packages)||
       !Array.isArray(certifications)){
        throw Error("Certification records unavailable");
    }

    canonicalFitCart(items);

    const eligible=[];

    for(const pkg of packages){
        if(pkg.active!==1||
           pkg.verified!==1||
           pkg.auto_select!==1||
           !integer(pkg.stock_quantity)){
            continue;
        }

        let spec;

        try{
            spec=fitSpecification(pkg,items,variants);
        }catch{
            continue;
        }

        const digest=await fitDigest(spec);

        const certified=certifications.some(c=>
            c.package_id===pkg.id&&
            c.specification_digest===digest&&
            c.physical_fit_confirmed===1&&
            c.active===1
        );

        if(!certified)continue;

        eligible.push({
            package_id:pkg.id,
            package_code:pkg.package_code,
            specification_digest:digest,
            total_weight_grams:spec.total_weight_grams,
            volume:spec.dimensions.reduce((a,b)=>a*b,1),
            fit_confirmed:true
        });
    }

    eligible.sort(
        (a,b)=>a.volume-b.volume||
               a.package_id-b.package_id
    );

    return eligible.length
        ? Object.freeze({
            ...eligible[0],
            status:"certified_candidate",
            shipping_allowed:false,
            payment_allowed:false
        })
        : Object.freeze({
            status:"manual_review",
            fit_confirmed:false,
            shipping_allowed:false,
            payment_allowed:false
        });
}
