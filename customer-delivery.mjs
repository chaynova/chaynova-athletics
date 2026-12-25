import {
    normalizeAddress,
    canonicalAddress
} from "./checkout-address.mjs";

function clean(value,max,required=true){

    if(value==null && !required){
        return "";
    }

    if(
        typeof value!=="string" ||
        /[\u0000-\u001f\u007f]/.test(value)
    ){
        throw Error("Invalid customer information");
    }

    const result=value
        .normalize("NFC")
        .trim()
        .replace(/\s+/g," ");

    if(
        (required && !result) ||
        result.length>max
    ){
        throw Error("Invalid customer information");
    }

    return result;
}

export function normalizeCustomerEmail(value){

    const email=clean(value,254);

    if(
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        /[<>()\[\],;:"\\]/.test(email) ||
        email.includes("..")
    ){
        throw Error("Invalid email address");
    }

    const index=email.lastIndexOf("@");

    if(
        index<1 ||
        index>64 ||
        email.startsWith(".") ||
        email[index-1]==="."
    ){
        throw Error("Invalid email address");
    }

    const domain=email.slice(index+1).toLowerCase();

    if(!domain.split(".").every(
        part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
            .test(part)
    )){
        throw Error("Invalid email domain");
    }

    return email.slice(0,index)+"@"+domain;
}

export function normalizeCustomerPhone(value){

    const raw=clean(value,40);

    if(!/^\+?[0-9 ().-]+$/.test(raw)){
        throw Error("Invalid phone number");
    }

    let digits=raw.replace(/\D/g,"");

    if(digits.length===10){
        digits="1"+digits;
    }

    if(!/^1[2-9][0-9]{2}[2-9][0-9]{6}$/.test(digits)){
        throw Error("Invalid US phone number");
    }

    return "+"+digits;
}

export function validateCustomerDelivery(input){

    if(
        !input ||
        typeof input!=="object" ||
        Array.isArray(input)
    ){
        throw Error("Invalid customer delivery");
    }

    const allowed=new Set([
        "name",
        "email",
        "phone",
        "address",
        "delivery_instructions",
        "delivery_arrangement"
    ]);

    if(Object.keys(input).some(
        key=>!allowed.has(key)
    )){
        throw Error("Unexpected customer field");
    }

    const address=normalizeAddress(input.address);

    const addressFields=new Set([
        "line1","line2","city",
        "state","postal_code","country"
    ]);

    if(Object.keys(input.address).some(
        key=>!addressFields.has(key)
    )){
        throw Error("Unexpected address field");
    }

    return Object.freeze({
        name:clean(input.name,100),
        email:normalizeCustomerEmail(input.email),
        phone:normalizeCustomerPhone(input.phone),
        address:Object.freeze(address),
        canonical_address:canonicalAddress(address),
        delivery_instructions:clean(
            input.delivery_instructions,500,false
        ),
        delivery_arrangement:clean(
            input.delivery_arrangement,300,false
        )
    });
}

export function verifyCustomerQuoteAddress(
    customer,quoteAddress
){
    if(
        !customer ||
        typeof quoteAddress!=="string" ||
        canonicalAddress(customer.address)!==quoteAddress ||
        customer.canonical_address!==quoteAddress
    ){
        throw Error("Customer quote address mismatch");
    }

    return true;
}
