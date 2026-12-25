import {requireCustomerMode} from "./customer-payment-mode.mjs";
import {validateCustomerDelivery} from "./customer-delivery.mjs";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH=/^[a-f0-9]{64}$/;

export function readCustomer(doc){
    const value=id=>{
        const field=doc.getElementById(id);

        if(!field || typeof field.value!=="string"){
            throw Error("Customer field unavailable");
        }

        return field.value;
    };

    const raw={
        name:value("deliveryName"),
        email:value("deliveryEmail"),
        phone:value("deliveryPhone"),
        address:{
            line1:value("deliveryLine1"),
            line2:value("deliveryLine2"),
            city:value("deliveryCity"),
            state:value("deliveryState"),
            postal_code:value("deliveryZip"),
            country:"US"
        },
        delivery_instructions:value("deliveryInstructions"),
        delivery_arrangement:value("deliveryArrangement")
    };

    const validated=validateCustomerDelivery(raw);

    return {
        name:validated.name,
        email:validated.email,
        phone:validated.phone,
        address:{...validated.address},
        delivery_instructions:validated.delivery_instructions,
        delivery_arrangement:validated.delivery_arrangement
    };
}

export function buildQuoteRequest(cart,customer){
    if(!cart || typeof cart!=="object" ||
       Array.isArray(cart)){
        throw Error("Invalid cart");
    }

    const items=Object.entries(cart).map(([id,quantity])=>{
        const variant_id=Number(id);

        if(!/^[1-9]\d*$/.test(id) ||
           !Number.isSafeInteger(variant_id) ||
           !Number.isSafeInteger(quantity) ||
           quantity<1 || quantity>100){
            throw Error("Invalid merchandise");
        }

        return {variant_id,quantity};
    }).sort((a,b)=>a.variant_id-b.variant_id);

    if(items.length<1 || items.length>20 ||
       items.reduce((sum,x)=>sum+x.quantity,0)>100){
        throw Error("Invalid cart quantity");
    }

    return {
        items,
        destination:{...customer.address}
    };
}

export function createRequestKey(){
    return crypto.randomUUID();
}

export function buildPreviewRequest(
    quote_id,request_key,customer
){
    if(typeof quote_id!=="string" ||
       !UUID.test(quote_id) ||
       typeof request_key!=="string" ||
       !UUID.test(request_key)){
        throw Error("Invalid checkout reference");
    }

    return {
        quote_id,
        request_key,
        customer:structuredClone(customer)
    };
}

export function readAcknowledgments(doc){
    const fields={
        age:"ackAge",
        terms:"ackTerms",
        privacy:"ackPrivacy",
        final:"ackFinal"
    };

    const acks={};

    for(const [key,id] of Object.entries(fields)){
        const field=doc.getElementById(id);

        if(!field || field.checked!==true ||
           field.disabled!==false){
            throw Error("Complete all acknowledgments");
        }

        acks[key]=true;
    }

    return acks;
}

export function buildConfirmationRequest(
    request,preview,acks
){
    if(!preview ||
       !HASH.test(preview.confirmation||"") ||
       typeof preview.policy_version!=="string" ||
       !preview.policy_version ||
       !HASH.test(preview.policy_digest||"")){
        throw Error("Invalid checkout review");
    }

    if(!acks ||
       Object.keys(acks).length!==4 ||
       !["age","terms","privacy","final"].every(
           key=>acks[key]===true
       )){
        throw Error("Policy acknowledgment required");
    }

    return {
        ...buildPreviewRequest(
            request.quote_id,
            request.request_key,
            request.customer
        ),
        confirmed:preview.confirmation,
        policy_version:preview.policy_version,
        policy_digest:preview.policy_digest,
        acks:{
            age:true,
            terms:true,
            privacy:true,
            final:true
        }
    };
}

export function buildPaymentRequest(
    reservation,request,expectedTotal,expectedMode="TEST"
){
    requireCustomerMode(expectedMode);
    if(!reservation ||
       reservation.status!=="reservation_ready" ||
       reservation.mode!==expectedMode ||
       typeof reservation.order_id!=="string" ||
       !UUID.test(reservation.order_id) ||
       reservation.quote_id!==request.quote_id ||
       reservation.request_key!==request.request_key ||
       reservation.currency!=="usd" ||
       reservation.final_sale!==true ||
       reservation.payment_allowed!==false ||
       !["CREATING","OPEN"].includes(
           reservation.payment_status
       ) ||
       !Number.isSafeInteger(expectedTotal) ||
       expectedTotal<=0 ||
       reservation.total_cents!==expectedTotal){
        throw Error("Invalid reservation");
    }

    return {
        order_id:reservation.order_id,
        request_key:request.request_key
    };
}
