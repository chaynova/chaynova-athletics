import { configureManualCapture } from "./stripe-manual-capture.mjs";
import { stripeRequest } from './stripe-api.mjs';
import {
    resolvePaymentMode,
    requirePaymentMode,
    validateDatabasePaymentMode,
    validateStripeObjectMode,
    validateStripeSessionId
} from './payment-mode.mjs';

const STORE = 'https://chaynova.com';

export function buildCheckoutParams(order,items) {
    if (!order ||
        typeof order.id !== 'string' ||
        !/^[a-zA-Z0-9-]{1,80}$/.test(order.id) ||
        !Number.isSafeInteger(order.expected_total_cents) ||
        order.expected_total_cents <= 0 ||
        !Number.isSafeInteger(order.shipping) ||
        order.shipping < 0 ||
        !Number.isSafeInteger(order.tax_cents) ||
        order.tax_cents < 0 ||
        !Array.isArray(items) ||
        !items.length ||
        items.length > 20) {
        throw Error('Invalid checkout order');
    }

    const params = {
        mode:'payment',
        client_reference_id:order.id,
        'metadata[order_id]':order.id,
        'payment_intent_data[metadata][order_id]':order.id,
        'automatic_tax[enabled]':'true',
        'allowed_payment_method_types[0]':'card',
        'shipping_address_collection[allowed_countries][0]':'US',
        success_url:STORE+'/shop.html?payment=return',
        cancel_url:STORE+'/shop.html?payment=cancelled'
    };

    let subtotal = 0;

    items.forEach((item,i)=>{
        if (!Number.isSafeInteger(item.variant_id) ||
            item.variant_id < 1 ||
            !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1 ||
            item.quantity > 100 ||
            !Number.isSafeInteger(item.unit_cents) ||
            item.unit_cents < 0 ||
            typeof item.name !== 'string' ||
            !item.name.trim() ||
            item.name.length > 200 ||
            !/^txcd_[0-9]{8}$/.test(item.tax_code)) {
            throw Error('Invalid checkout item');
        }

        const p = 'line_items['+i+']';

        params[p+'[quantity]'] =
            String(item.quantity);

        params[p+'[price_data][currency]'] =
            'usd';

        params[p+'[price_data][unit_amount]'] =
            String(item.unit_cents);

        params[p+'[price_data][tax_behavior]'] =
            'exclusive';

        params[p+'[price_data][product_data][name]'] =
            item.name;

        params[p+'[price_data][product_data][tax_code]'] =
            item.tax_code;

        subtotal += item.quantity * item.unit_cents;
    });

    if (!Number.isSafeInteger(subtotal) ||
        subtotal !== order.subtotal ||
        subtotal + order.shipping + order.tax_cents
            !== order.expected_total_cents) {
        throw Error('Checkout total mismatch');
    }

    if (order.shipping > 0) {
        params[
            'shipping_options[0][shipping_rate_data][type]'
        ] = 'fixed_amount';

        params[
            'shipping_options[0][shipping_rate_data][display_name]'
        ] = 'Shipping';

        params[
            'shipping_options[0][shipping_rate_data][fixed_amount][amount]'
        ] = String(order.shipping);

        params[
            'shipping_options[0][shipping_rate_data][fixed_amount][currency]'
        ] = 'usd';

        params[
            'shipping_options[0][shipping_rate_data][tax_behavior]'
        ] = 'exclusive';
    }

    return Object.fromEntries(
        configureManualCapture(
            new URLSearchParams(params)
        )
    );
}

export function validateCheckoutSession(session,order,mode="TEST") {
    requirePaymentMode(mode);
    if (!session ||
        session.object !== "checkout.session" ||
        !validateDatabasePaymentMode(order,mode) ||
        !validateStripeObjectMode(session,mode) ||
        !validateStripeSessionId(session.id,mode) ||
        session.mode !== 'payment' ||
        session.status !== 'open' ||
        session.payment_status !== 'unpaid' ||
        session.currency !== 'usd' ||
        session.client_reference_id !== order.id ||
        session.metadata?.order_id !== order.id ||
        session.automatic_tax?.enabled !== true ||
        !Number.isSafeInteger(session.expires_at) ||
        typeof session.url !== 'string') {
        throw Error('Unexpected Stripe session');
    }

    const url = new URL(session.url);

    if (url.protocol !== 'https:' ||
        url.hostname !== 'checkout.stripe.com' ||
        url.username ||
        url.password ||
        url.port ||
        !["/c/pay/"+session.id,"/c/pay/"+session.id+"/","/g/pay/"+session.id,"/g/pay/"+session.id+"/"].includes(url.pathname)) {
        throw Error('Invalid Stripe Checkout URL');
    }

    return {
        id:session.id,
        url:session.url,
        expires_at:session.expires_at
    };
}

export async function createSandboxCheckout(
    env,order,items,expiresAt
) {
    const mode = resolvePaymentMode(env);

    // Sandbox entry point must never initiate LIVE checkout.
    if (mode !== "TEST") {
        throw Error("Sandbox checkout requires TEST mode");
    }

    if (!order ||
        order.status !== 'CREATING' ||
        !validateDatabasePaymentMode(order,mode) ||
        order.idempotency_key !== 'checkout-'+order.id ||
        !Number.isSafeInteger(expiresAt)) {
        throw Error('Invalid payment state');
    }

    const params = buildCheckoutParams(order,items);

    params.expires_at = String(expiresAt);

    const session = await stripeRequest(
        env,'checkout/sessions',{
            method:'POST',
            params,
            idempotencyKey:order.idempotency_key
        }
    );

    return validateCheckoutSession(session,order,mode);
}
