export const CUSTOMER_FIELDS=Object.freeze({
    name:"deliveryName",
    email:"deliveryEmail",
    phone:"deliveryPhone",
    line1:"deliveryLine1",
    line2:"deliveryLine2",
    city:"deliveryCity",
    state:"deliveryState",
    postal_code:"deliveryZip",
    delivery_instructions:"deliveryInstructions",
    delivery_arrangement:"deliveryArrangement"
});

export function readCustomerDelivery(root){
    if(!root || typeof root.getElementById!=="function"){
        throw Error("Customer form unavailable");
    }

    const section=root.getElementById(
        "vipDeliveryAddress"
    );

    const cart=root.getElementById("cart");

    if(
        !section || section.hidden || section.disabled ||
        !cart || cart.hidden || cart.inert
    ){
        throw Error("Customer form unavailable");
    }

    const values={};

    for(const [key,id] of Object.entries(CUSTOMER_FIELDS)){
        const field=root.getElementById(id);

        if(
            !field || field.disabled ||
            typeof field.value!=="string"
        ){
            throw Error("Customer field unavailable");
        }

        if(/[\u0000-\u001f\u007f]/.test(field.value)){
            throw Error("Invalid customer information");
        }

        values[key]=field.value
            .normalize("NFC")
            .trim()
            .replace(/\s+/g," ");
    }

    for(const key of [
        "name","email","phone","line1",
        "city","state","postal_code"
    ]){
        if(!values[key]){
            throw Error("Complete all required customer fields");
        }
    }

    const limits={
        name:100,
        email:254,
        phone:30,
        line1:100,
        line2:60,
        city:60,
        state:2,
        postal_code:10,
        delivery_instructions:500,
        delivery_arrangement:300
    };

    for(const [key,max] of Object.entries(limits)){
        if(values[key].length>max){
            throw Error("Customer field exceeds maximum length");
        }
    }

    return Object.freeze({
        name:values.name,
        email:values.email,
        phone:values.phone,
        address:Object.freeze({
            line1:values.line1,
            line2:values.line2,
            city:values.city,
            state:values.state.toUpperCase(),
            postal_code:values.postal_code,
            country:"US"
        }),
        delivery_instructions:values.delivery_instructions,
        delivery_arrangement:values.delivery_arrangement
    });
}
