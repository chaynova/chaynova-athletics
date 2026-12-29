import {
    requirePaymentMode,
    validateStripeSessionId,
    validateStripeObjectMode,
    validateDatabasePaymentMode
} from "./payment-mode.mjs";

import {
    verifyPaymentAddress
} from "./payment-contract.mjs";

function requireCondition(condition,message){
    if(!condition){
        throw Error(message);
    }
}

export function verifyStripeAuthorization({
    contract,
    reservation,
    session,
    intent,
    now=Math.floor(Date.now()/1000),
    mode="TEST",
    addressCheck=verifyPaymentAddress
}){
    requirePaymentMode(mode);

    requireCondition(
        contract?.status==="verified" &&
        contract.mode===mode &&
        contract.payment_allowed===false &&
        contract.currency==="usd" &&
        Number.isSafeInteger(contract.total_cents) &&
        contract.total_cents>0,
        "Invalid payment contract"
    );

    requireCondition(
        Number.isSafeInteger(now) &&
        reservation?.order_id===contract.order_id &&
        reservation.order_status==="HELD" &&
        validateDatabasePaymentMode(reservation,mode) &&
        reservation.snapshot_hash===contract.snapshot_hash &&
        Number.isSafeInteger(reservation.expires) &&
        reservation.expires>now,
        "Invalid or expired reservation"
    );

    requireCondition(
        session?.object==="checkout.session" &&
        validateStripeObjectMode(session,mode) &&
        typeof session.id==="string" &&
        validateStripeSessionId(session.id,mode) &&
        session.id===reservation.session_id &&
        session.mode==="payment" &&
        session.status==="complete" &&
        ["paid","unpaid"].includes(session.payment_status) &&
        session.currency==="usd" &&
        session.client_reference_id===contract.order_id &&
        session.metadata?.order_id===contract.order_id &&
        session.expires_at===reservation.expires,
        "Invalid Checkout session"
    );

    requireCondition(
        session.automatic_tax?.enabled===true &&
        session.automatic_tax?.status==="complete",
        "Incomplete automatic tax"
    );

    requireCondition(
        session.amount_subtotal===contract.subtotal_cents &&
        session.total_details?.amount_shipping===
            contract.shipping_cents &&
        session.total_details?.amount_tax===
            contract.tax_cents &&
        session.total_details?.amount_discount===0 &&
        session.amount_total===contract.total_cents,
        "Checkout amount mismatch"
    );

    const currentAddress=
        session.collected_information?.shipping_details?.address;

    const legacyAddress=
        session.shipping_details?.address;

    requireCondition(
        currentAddress || legacyAddress,
        "Missing delivery address"
    );

    if(currentAddress){
        addressCheck(contract,currentAddress,mode);
    }

    if(legacyAddress){
        addressCheck(contract,legacyAddress,mode);
    }

    const intentId=
        typeof session.payment_intent==="string"
            ?session.payment_intent
            :session.payment_intent?.id;

    requireCondition(
        intent?.object==="payment_intent" &&
        typeof intent.id==="string" &&
        /^pi_[A-Za-z0-9_]+$/.test(intent.id) &&
        intent.id===intentId &&
        validateStripeObjectMode(intent,mode) &&
        intent.metadata?.order_id===contract.order_id &&
        intent.currency==="usd",
        "Invalid PaymentIntent identity"
    );

    requireCondition(
        intent.status==="requires_capture" &&
        intent.capture_method==="manual" &&
        intent.amount===contract.total_cents &&
        intent.amount_capturable===contract.total_cents &&
        intent.amount_received===0 &&
        typeof intent.payment_method==="string" &&
        /^pm_[A-Za-z0-9_]+$/.test(intent.payment_method),
        "Invalid payment authorization"
    );

    requireCondition(
        Array.isArray(intent.payment_method_types) &&
        intent.payment_method_types.length===1 &&
        intent.payment_method_types[0]==="card",
        "Unauthorized payment method"
    );

    if(intent.shipping?.address){
        addressCheck(
            contract,
            intent.shipping.address,mode
        );
    }

    return Object.freeze({
        status:"authorization_verified",
        mode,
        order_id:contract.order_id,
        session_id:session.id,
        payment_intent_id:intent.id,
        snapshot_hash:contract.snapshot_hash,
        currency:"usd",
        amount_to_capture:contract.total_cents,
        verified_at:now,
        reservation_expires:reservation.expires,
        capture_performed:false,
        fulfillment_allowed:false
    });
}
