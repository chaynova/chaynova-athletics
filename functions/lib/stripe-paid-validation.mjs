import {
    requirePaymentMode,
    validateDatabasePaymentMode,
    validateStripeObjectMode,
    validateStripeSessionId,
    expectedDatabaseLivemode
} from "./payment-mode.mjs";

import {
    addressesMatch,
    stripeShippingAddress
} from './checkout-address.mjs';

function cents(value){
    return Number.isSafeInteger(value) && value>=0;
}

export function validatePaidSession(
    session,order,mode="TEST",{addressMatcher=addressesMatch}={}
){
    requirePaymentMode(mode);
    if(!order ||
       typeof order.order_id!=='string' ||
       !/^[A-Za-z0-9-]{1,80}$/.test(order.order_id) ||
       !validateDatabasePaymentMode(order,mode) ||
       order.order_status!=='HELD' ||
       !['OPEN','REVIEW_REQUIRED','PAID'].includes(
           order.status
       )){
        throw Error('Invalid local payment state');
    }

    if(!session ||
       session.object!=='checkout.session' ||
       !validateStripeObjectMode(session,mode) ||
       session.mode!=='payment' ||
       session.status!=='complete' ||
       session.payment_status!=='paid' ||
       session.currency!=='usd' ||
       order.currency!=='usd'){
        throw Error('Payment not confirmed');
    }

    if(typeof session.id!=='string' ||
       !validateStripeSessionId(session.id,mode) ||
       session.id!==order.stripe_session_id ||
       session.client_reference_id!==order.order_id ||
       session.metadata?.order_id!==order.order_id ||
       session.expires_at!==order.session_expires_at){
        throw Error('Payment identity mismatch');
    }

    const intent=session.payment_intent;

    if(typeof intent!=='string' ||
       !/^pi_[A-Za-z0-9_]+$/.test(intent) ||
       (order.stripe_payment_intent_id!=null &&
        order.stripe_payment_intent_id!==intent)){
        throw Error('Payment intent mismatch');
    }

    if(session.automatic_tax?.enabled!==true ||
       session.automatic_tax?.status!=='complete'){
        throw Error('Automatic tax incomplete');
    }

    const subtotal=session.amount_subtotal;
    const total=session.amount_total;
    const tax=session.total_details?.amount_tax;
    const shipping=session.total_details?.amount_shipping;
    const discount=session.total_details?.amount_discount;

    if(![
        subtotal,total,tax,shipping,discount,
        order.subtotal,order.shipping,
        order.tax_cents,order.expected_total_cents
    ].every(cents)){
        throw Error('Invalid payment amounts');
    }

    if(discount!==0 ||
       subtotal!==order.subtotal ||
       shipping!==order.shipping ||
       tax!==order.tax_cents ||
       total!==order.expected_total_cents ||
       total!==order.total_cents ||
       total!==subtotal+shipping+tax ||
       total<=0){
        throw Error('Payment amount mismatch');
    }

    if(session.shipping_cost!=null &&
       session.shipping_cost.amount_subtotal!==shipping){
        throw Error('Shipping amount mismatch');
    }

    if(shipping>0 && !session.shipping_cost){
        throw Error('Missing shipping cost');
    }

    if(order.status==='PAID' &&
       order.paid_total_cents!==total){
        throw Error('Stored paid amount mismatch');
    }

    const address=stripeShippingAddress(session);

    if(!addressMatcher(order.address,address)){
        throw Error('Shipping address mismatch');
    }

    return {
        order_id:order.order_id,
        stripe_session_id:session.id,
        stripe_payment_intent_id:intent,
        currency:'usd',
        subtotal_cents:subtotal,
        shipping_cents:shipping,
        tax_cents:tax,
        total_cents:total,
        livemode:expectedDatabaseLivemode(mode)
    };
}
