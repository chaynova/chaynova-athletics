import {
    requirePaymentMode,
    validateDatabasePaymentMode
} from "./payment-mode.mjs";
import { validateManualCapture } from "./stripe-manual-capture.mjs";
import { PAYMENT_HOLD_SECONDS } from "./payment-reservation.mjs";
import {buildCheckoutParams} from './stripe-checkout.mjs';

export async function requestDigest(body) {
    if (typeof body !== 'string' ||
        !body.length || body.length > 65536) {
        throw Error('Invalid request body');
    }

    const bytes = new TextEncoder().encode(body);

    const digest = await crypto.subtle.digest(
        'SHA-256',bytes
    );

    return Array.from(
        new Uint8Array(digest),
        x=>x.toString(16).padStart(2,'0')
    ).join('');
}

export async function prepareStripeRequest(
    order,items,now,mode='TEST'
) {
    if (!Number.isSafeInteger(now) || now < 0 ||
        !order ||
        order.status !== 'CREATING' ||
        !validateDatabasePaymentMode(order,mode) ||
        order.idempotency_key !== 'checkout-'+order.id) {
        throw Error('Invalid request state');
    }

    requirePaymentMode(mode);
    const params = buildCheckoutParams(order,items);

    const expires = order.expires;

    if (
        !Number.isSafeInteger(expires) ||
        expires-now<1800 ||
        expires-now>PAYMENT_HOLD_SECONDS
    ) {
        throw Error('Invalid reserved payment expiration');
    }

    params.expires_at = String(expires);

    const body = new URLSearchParams(params).toString();

    return {
        order_id:order.id,
        request_body:body,
        request_digest:await requestDigest(body),
        expires_at:expires,
        created_at:now
    };
}

export async function validateStoredRequest(
    record,orderId
) {
    if (!record ||
        record.order_id !== orderId ||
        typeof record.request_body !== 'string' ||
        !Number.isSafeInteger(record.created_at) ||
        !Number.isSafeInteger(record.expires_at) ||
        record.expires_at < record.created_at+1800) {
        throw Error('Invalid stored request');
    }

    if (await requestDigest(record.request_body)
        !== record.request_digest) {
        throw Error('Request integrity failure');
    }

    const params = new URLSearchParams(
        record.request_body
    );

    if (params.getAll('expires_at').length !== 1 ||
        params.get('expires_at') !==
            String(record.expires_at) ||
        params.getAll('client_reference_id').length !== 1 ||
        params.get('client_reference_id') !== orderId ||
        params.getAll('metadata[order_id]').length !== 1 ||
        params.get('metadata[order_id]') !== orderId ||
        params.getAll('mode').length !== 1 ||
        params.get('mode') !== 'payment') {
        throw Error('Stored request mismatch');
    }

    validateManualCapture(params);

    return record;
}

export async function getOrCreateStripeRequest(
    db,order,items,now,mode='TEST'
) {
    requirePaymentMode(mode);
    if (!order ||
        order.status !== 'CREATING' ||
        !validateDatabasePaymentMode(order,mode) ||
        order.idempotency_key !== 'checkout-'+order.id) {
        throw Error('Invalid request state');
    }

    const environment=await db.prepare(
        'SELECT mode FROM payment_environment WHERE id=1'
    ).first();
    if(environment?.mode!==mode)throw Error('Request database mode mismatch');

    const persisted=await db.prepare(`
        SELECT p.*,o.status AS order_status,o.expires,o.subtotal,o.shipping,r.tax_cents
        FROM checkout_payments p
        JOIN orders o ON o.id=p.order_id
        JOIN local_checkout_receipts r ON r.order_id=o.id
        WHERE p.order_id=?
    `).bind(order.id).first();
    if(!validateDatabasePaymentMode(persisted,mode) ||
       persisted.status!=='CREATING' || persisted.order_status!=='HELD' ||
       persisted.idempotency_key!==order.idempotency_key ||
       persisted.expected_total_cents!==order.expected_total_cents ||
       persisted.expires!==order.expires ||
       persisted.subtotal!==order.subtotal ||
       persisted.shipping!==order.shipping ||
       persisted.tax_cents!==order.tax_cents){
        throw Error('Stored payment contract mismatch');
    }

    const read = ()=>db.prepare(
        'SELECT * FROM stripe_checkout_requests WHERE order_id=?'
    ).bind(order.id).first();

    let existing = await read();

    if (existing) {
        return validateStoredRequest(existing,order.id);
    }

    const record = await prepareStripeRequest(
        order,items,now,mode
    );

    try {
        await db.prepare(
            'INSERT INTO stripe_checkout_requests '+
            '(order_id,request_body,request_digest,expires_at,created_at) '+
            'VALUES (?,?,?,?,?) ON CONFLICT(order_id) DO NOTHING'
        ).bind(
            record.order_id,
            record.request_body,
            record.request_digest,
            record.expires_at,
            record.created_at
        ).run();
    } catch(error) {
        existing = await read();

        if (!existing) throw error;

        return validateStoredRequest(existing,order.id);
    }

    existing = await read();

    if (!existing) {
        throw Error('Request persistence failed');
    }

    return validateStoredRequest(existing,order.id);
}
