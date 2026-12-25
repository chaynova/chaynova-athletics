
export function buildOrderDocument(data,kind){

    if(!data || data.status!=="success" ||
       !data.order ||
       !Array.isArray(data.items)){
        throw Error("Completed order information required");
    }

    if(!["PICK","PACK","DELIVERY"].includes(kind)){
        throw Error("Invalid document type");
    }

    if(kind!=="PICK" &&
       (!data.customer ||
        data.customer_record_available!==true)){
        throw Error("Customer information unavailable");
    }

    const titles={
        PICK:"MERCHANDISE PICK LIST",
        PACK:"PACKING SLIP",
        DELIVERY:"PERSONAL DELIVERY SHEET"
    };

    const lines=[
        "CHAYNOVA ATHLETICS",
        "Performance. Comfort. Everyday Athletics.",
        "chaynova.com",
        "",
        titles[kind],
        "",
        "Order: "+String(data.order.order_id),
        "Status: "+String(data.order.status),
        ""
    ];

    if(kind!=="PICK"){
        const c=data.customer;

        lines.push(
            "Customer: "+String(c.customer_name||""),
            "Address: "+String(c.delivery_address||"")
        );

        if(kind==="DELIVERY"){
            lines.push(
                "Phone: "+String(c.customer_phone||""),
                "Instructions: "+String(c.delivery_instructions||""),
                "Arrangement: "+String(c.delivery_arrangement||"")
            );
        }

        lines.push("");
    }

    let quantity=0;

    for(const item of data.items){

        if(!Number.isSafeInteger(item.quantity) ||
           item.quantity<1){
            throw Error("Invalid merchandise quantity");
        }

        quantity+=item.quantity;

        lines.push(
            (kind==="PICK"?"[ ] ":"")+
            String(item.quantity)+" x "+
            String(item.name||""),
            "SKU: "+String(item.sku||""),
            "Color: "+String(item.color||"")+
            " | Size: "+String(item.size||""),
            ""
        );
    }

    lines.push("Total units: "+quantity);

    if(kind==="PACK"){
        lines.push(
            "Customer delivery: FREE",
            "ALL SALES FINAL, except legally required refunds or approved exceptions."
        );
    }

    if(kind==="DELIVERY"){
        lines.push(
            "",
            "Delivered by: __________________",
            "Date: _________________________",
            "Delivery notes: _______________"
        );
    }

    return lines.join("\n");
}
