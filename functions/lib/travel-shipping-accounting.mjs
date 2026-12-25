const MAX_CENTS=99999999;

function cents(value,name){
    if(
        !Number.isSafeInteger(value) ||
        value<0 ||
        value>MAX_CENTS
    ){
        throw Error("Invalid "+name);
    }

    return value;
}

function positiveId(value){
    return Number.isSafeInteger(value)&&value>0;
}

export function buildTravelShippingAccounting(
    authorization,
    shipping
){
    if(
        !authorization ||
        authorization.discount_type!=="TRAVEL" ||
        authorization.delivery_method!=="CHAYNOVA" ||
        authorization.free_shipping!==true ||
        authorization.final_sale_required!==true ||
        authorization.authorization_only!==true ||
        !positiveId(authorization.code_id) ||
        !Number.isSafeInteger(authorization.discount_bp) ||
        authorization.discount_bp<1 ||
        authorization.discount_bp>10000
    ){
        throw Error("TRAVEL authorization required");
    }

    if(
        !shipping ||
        shipping.mode!=="TEST" ||
        shipping.code_id!==authorization.code_id ||
        shipping.shipping_cents!==0 ||
        shipping.shipping_paid_by!=="CHAYNOVA" ||
        shipping.final_sale_required!==true ||
        shipping.canonical_address_validated!==true ||
        shipping.payment_allowed!==false ||
        shipping.persisted!==false
    ){
        throw Error("Invalid trusted shipping candidate");
    }

    let expense=0;
    let rateId=null;
    let packageId=null;
    let digest=null;

    if(shipping.delivery==="CHAYNOVA"){
        if(
            shipping.service!=="DIRECT" ||
            shipping.carrier_expense_cents!==null ||
            shipping.shipping_rate_id!==null ||
            shipping.shipment!==null
        ){
            throw Error("Invalid direct delivery");
        }
    }else if(shipping.delivery==="USPS"){
        const shipment=shipping.shipment;

        if(
            shipping.service!=="GROUND_ADVANTAGE" ||
            !shipment ||
            shipment.status!=="candidate" ||
            shipment.fit_confirmed!==true ||
            shipment.shipping_allowed!==true ||
            shipment.payment_allowed!==false ||
            !positiveId(shipment.package_id) ||
            typeof shipment.specification_digest!=="string" ||
            !/^[a-f0-9]{64}$/.test(
                shipment.specification_digest
            ) ||
            typeof shipping.shipping_rate_id!=="string" ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(
                shipping.shipping_rate_id
            )
        ){
            throw Error("Invalid certified USPS shipment");
        }

        expense=cents(
            shipping.carrier_expense_cents,
            "carrier expense"
        );

        if(expense===0){
            throw Error("USPS expense required");
        }

        rateId=shipping.shipping_rate_id;
        packageId=shipment.package_id;
        digest=shipment.specification_digest;

    }else{
        throw Error("Unsupported delivery method");
    }

    return Object.freeze({
        mode:"TEST",
        code_id:authorization.code_id,
        discount_type:"TRAVEL",
        discount_bp:authorization.discount_bp,
        entitlement_delivery:"CHAYNOVA",
        free_shipping:true,
        fulfillment_method:shipping.delivery,
        fulfillment_service:shipping.service,
        customer_shipping_cents:0,
        carrier_expense_cents:expense,
        shipping_paid_by:"CHAYNOVA",
        shipping_rate_id:rateId,
        package_id:packageId,
        specification_digest:digest,
        final_sale_required:true,
        payment_allowed:false,
        persisted:false
    });
}

export function calculateTravelQuoteTotals(
    pricing,
    accounting,
    taxCents
){
    if(
        !accounting ||
        accounting.mode!=="TEST" ||
        accounting.discount_type!=="TRAVEL" ||
        accounting.customer_shipping_cents!==0 ||
        accounting.shipping_paid_by!=="CHAYNOVA" ||
        accounting.payment_allowed!==false ||
        accounting.persisted!==false
    ){
        throw Error("Invalid shipping accounting");
    }

    const regular=cents(
        pricing?.regular_subtotal_cents,
        "regular subtotal"
    );

    const discount=cents(
        pricing?.discount_cents,
        "discount"
    );

    const subtotal=cents(
        pricing?.subtotal_cents,
        "subtotal"
    );

    const tax=cents(taxCents,"tax");

    const expense=cents(
        accounting.carrier_expense_cents,
        "carrier expense"
    );

    if(discount>regular||regular-discount!==subtotal){
        throw Error("Inconsistent merchandise totals");
    }

    const total=cents(
        subtotal+tax,
        "customer total"
    );

    return Object.freeze({
        regular_subtotal_cents:regular,
        discount_cents:discount,
        subtotal_cents:subtotal,
        shipping_cents:0,
        tax_cents:tax,
        total_cents:total,
        carrier_expense_cents:expense,
        revenue_after_carrier_expense_cents:
            subtotal-expense,
        carrier_expense_exceeds_revenue:
            expense>subtotal,
        payment_allowed:false,
        persisted:false
    });
}
