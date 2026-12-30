import {
    requirePaymentMode,
    validateDatabasePaymentMode
} from "./payment-mode.mjs";

import { validVipDiscountBp } from "./vip-discount.mjs";
import {
    parseStoredAddress,
    canonicalAddress,
    addressesMatch
} from "./checkout-address.mjs";

import {
    snapshotHash
} from "./combined-quote-store.mjs";

function cents(value){
    return Number.isSafeInteger(value) &&
        value>=0;
}

export async function createPaymentContract(
    order,snapshot,expectedHash,mode="TEST"
){
    requirePaymentMode(mode);
    if(
        !order ||
        !["CREATING","OPEN","REVIEW_REQUIRED"].includes(order.status) ||
        !validateDatabasePaymentMode(order,mode) ||
        typeof order.id!=="string" ||
        !/^[A-Za-z0-9-]{1,80}$/.test(order.id) ||
        order.idempotency_key!=="checkout-"+order.id ||
        !snapshot ||
        snapshot.mode!==mode ||
        typeof expectedHash!=="string" ||
        !/^[a-f0-9]{64}$/.test(expectedHash)
    ){
        throw Error("Invalid payment contract");
    }

    if(
        await snapshotHash(JSON.stringify(snapshot))
        !==expectedHash
    ){
        throw Error("Payment snapshot integrity failure");
    }

    const address=parseStoredAddress(
        snapshot.address
    );

    if(
        !address ||
        address.country!=="US" ||
        canonicalAddress(address)!==snapshot.address
    ){
        throw Error("Invalid payment delivery address");
    }

    if(
        !cents(snapshot.subtotal_cents) ||
        !cents(snapshot.shipping_cents) ||
        !cents(snapshot.tax_cents) ||
        !cents(snapshot.total_cents) ||
        snapshot.total_cents<=0 ||
        snapshot.subtotal_cents+
            snapshot.shipping_cents+
            snapshot.tax_cents!==snapshot.total_cents ||
        order.subtotal!==snapshot.subtotal_cents ||
        order.shipping!==snapshot.shipping_cents ||
        order.tax_cents!==snapshot.tax_cents ||
        order.expected_total_cents!==snapshot.total_cents
    ){
        throw Error("Reserved payment amount mismatch");
    }

    if(
        !/^taxcalc_[A-Za-z0-9_]+$/.test(
            snapshot.tax_calculation_id
        )
    ){
        throw Error("Invalid tax calculation");
    }

    if(
        !Number.isSafeInteger(snapshot.discount_bp) ||
        snapshot.discount_bp<0 ||
        snapshot.discount_bp>10000 ||
        typeof snapshot.final_sale_required!=="boolean"
    ){
        throw Error("Invalid discount contract");
    }

    if(snapshot.discount_type==="REGULAR"){

        if(
            snapshot.discount_bp!==0 ||
            snapshot.code_id!==null
        ){
            throw Error("Invalid regular order");
        }

    }else if(snapshot.discount_type==="PUBLIC"){

        if(
            snapshot.discount_bp<=0 ||
            snapshot.code_id!==null ||
            !snapshot.final_sale_required
        ){
            throw Error("Invalid public order");
        }

    }else if(
        ["PRIVATE","TRAVEL"].includes(
            snapshot.discount_type
        )
    ){

        if(
            !validVipDiscountBp(snapshot.discount_type,snapshot.discount_bp) ||
            !Number.isSafeInteger(snapshot.code_id) ||
            snapshot.code_id<=0 ||
            !snapshot.final_sale_required
        ){
            throw Error("Invalid VIP order");
        }

    }else{
        throw Error("Unknown discount type");
    }

    if(snapshot.discount_type==="TRAVEL"){

        if(
            snapshot.delivery!=="CHAYNOVA" ||
            snapshot.service!=="DIRECT" ||
            snapshot.shipping_cents!==0
        ){
            throw Error("Invalid TRAVEL delivery");
        }

    }else if(
        snapshot.delivery!=="USPS" ||
        !["GROUND_ADVANTAGE","PRIORITY"].includes(
            snapshot.service
        ) ||
        snapshot.shipping_cents<=0
    ){
        throw Error("Invalid USPS delivery");
    }

    if(
        !Array.isArray(snapshot.items) ||
        !snapshot.items.length ||
        snapshot.items.length>20
    ){
        throw Error("Invalid payment merchandise");
    }

    let subtotal=0;
    let quantity=0;

    const seen=new Set();

    for(const item of snapshot.items){

        if(
            !Number.isSafeInteger(item.variant_id) ||
            item.variant_id<=0 ||
            seen.has(item.variant_id) ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity<=0 ||
            item.quantity>100 ||
            !cents(item.unit_cents) ||
            !/^txcd_[0-9]{8}$/.test(item.tax_code)
        ){
            throw Error("Invalid payment item");
        }

        seen.add(item.variant_id);

        subtotal+=item.unit_cents*item.quantity;
        quantity+=item.quantity;

        if(!cents(subtotal)||quantity>100){
            throw Error("Invalid payment merchandise total");
        }
    }

    if(subtotal!==snapshot.subtotal_cents){
        throw Error("Payment merchandise mismatch");
    }

    return {
        status:"verified",
        mode,
        order_id:order.id,
        currency:"usd",
        snapshot_hash:expectedHash,
        address:snapshot.address,
        delivery:snapshot.delivery,
        service:snapshot.service,
        discount_type:snapshot.discount_type,
        discount_bp:snapshot.discount_bp,
        subtotal_cents:snapshot.subtotal_cents,
        shipping_cents:snapshot.shipping_cents,
        tax_cents:snapshot.tax_cents,
        total_cents:snapshot.total_cents,
        tax_calculation_id:
            snapshot.tax_calculation_id,
        final_sale_required:
            snapshot.final_sale_required,
        payment_allowed:false
    };
}

export function verifyPaymentAddress(
    contract,actualAddress,mode="TEST"
){
    requirePaymentMode(mode);
    if(
        contract?.status!=="verified" ||
        contract.mode!==mode ||
        !addressesMatch(contract.address,actualAddress)
    ){
        throw Error("Payment delivery address mismatch");
    }

    return true;
}
