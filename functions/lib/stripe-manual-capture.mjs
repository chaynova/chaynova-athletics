export function configureManualCapture(params){

    if(!(params instanceof URLSearchParams)){
        throw Error("Invalid Stripe request");
    }

    if(
        params.getAll("mode").length!==1 ||
        params.get("mode")!=="payment"
    ){
        throw Error("Invalid payment mode");
    }

    for(const key of [...params.keys()]){

        if(
            key==="payment_method_types" ||
            key.startsWith("payment_method_types[") ||
            key==="allowed_payment_method_types" ||
            key.startsWith("allowed_payment_method_types[") ||
            key==="excluded_payment_method_types" ||
            key.startsWith("excluded_payment_method_types[") ||
            key==="payment_intent_data[capture_method]" ||
            key==="payment_method_options[card][capture_method]"
        ){
            params.delete(key);
        }
    }

    params.set(
        "allowed_payment_method_types[0]",
        "card"
    );

    params.set(
        "payment_intent_data[capture_method]",
        "manual"
    );

    validateManualCapture(params);

    return params;
}

export function validateManualCapture(params){

    if(!(params instanceof URLSearchParams)){
        throw Error("Invalid Stripe request");
    }

    const exact=(key,value)=>
        params.getAll(key).length===1 &&
        params.get(key)===value;

    if(
        !exact("mode","payment") ||
        !exact("allowed_payment_method_types[0]","card") ||
        !exact(
            "payment_intent_data[capture_method]",
            "manual"
        ) ||
        !exact("automatic_tax[enabled]","true")
    ){
        throw Error("Unsafe payment configuration");
    }

    for(const key of params.keys()){

        if(
            key==="payment_method_types" ||
            key.startsWith("payment_method_types[") ||
            key==="excluded_payment_method_types" ||
            key.startsWith("excluded_payment_method_types[") ||
            key==="allowed_payment_method_types" ||
            (
                key.startsWith("allowed_payment_method_types[") &&
                key!=="allowed_payment_method_types[0]"
            ) ||
            key==="payment_method_options[card][capture_method]"
        ){
            throw Error("Conflicting payment configuration");
        }
    }

    return true;
}
