import {
    requirePaymentMode,
    validateStripeObjectMode,
    validateStripeSessionId,
    validateDatabasePaymentMode,
    expectedDatabaseLivemode
} from "./payment-mode.mjs";

import {verifyStripeWebhook} from './stripe-webhook-crypto.mjs';

const supported = new Set([
    'checkout.session.completed',
    'checkout.session.expired',
    'checkout.session.async_payment_succeeded',
    'checkout.session.async_payment_failed'
]);

export async function authenticateStripeEvent(
    raw, signature, secret, now, mode="TEST"
) {
    requirePaymentMode(mode);
    if (!(raw instanceof Uint8Array) ||
        raw.length === 0 ||
        raw.length > 1048576) {
        throw Error('Invalid webhook body');
    }

    if (!await verifyStripeWebhook(
        raw,signature,secret,now
    )) {
        throw Error('Invalid webhook signature');
    }

    let event;

    try {
        event = JSON.parse(
            new TextDecoder('utf-8',{fatal:true}).decode(raw)
        );
    } catch {
        throw Error('Invalid webhook JSON');
    }

    if (!event ||
        event.object !== 'event' ||
        !validateStripeObjectMode(event,mode) ||
        typeof event.id !== 'string' ||
        !/^evt_[A-Za-z0-9_]{1,200}$/.test(event.id) ||
        typeof event.type !== 'string' ||
        event.type.length > 150 ||
        !Number.isSafeInteger(event.created) ||
        event.created < 0) {
        throw Error('Invalid payment event');
    }

    if (supported.has(event.type)) {
        const session = event.data?.object;

        if (!session ||
            session.object !== 'checkout.session' ||
            !validateStripeObjectMode(session,mode) ||
            typeof session.id !== 'string' ||
            !validateStripeSessionId(session.id,mode)) {
            throw Error('Invalid payment session');
        }
    }

    return event;
}

export async function storeStripeEvent(db,event,now,mode="TEST") {
    requirePaymentMode(mode);
    if (!event ||
        !validateStripeObjectMode(event,mode) ||
        !/^evt_[A-Za-z0-9_]{1,200}$/.test(event.id) ||
        typeof event.type !== 'string' ||
        !Number.isSafeInteger(now) ||
        now < 0) {
        throw Error('Invalid event record');
    }

    const status = supported.has(event.type)
        ? 'RECEIVED' : 'IGNORED';

    await db.prepare(
        'INSERT INTO stripe_webhook_events '+
        '(event_id,event_type,livemode,received_at,status) '+
        'VALUES (?,?,?,?,?) '+
        'ON CONFLICT(event_id) DO NOTHING'
    ).bind(
        event.id,event.type,expectedDatabaseLivemode(mode),now,status
    ).run();

    const saved = await db.prepare(
        'SELECT * FROM stripe_webhook_events WHERE event_id=?'
    ).bind(event.id).first();

    if (!saved ||
        saved.event_type !== event.type ||
        !validateDatabasePaymentMode(saved,mode)) {
        throw Error('Webhook event identity conflict');
    }

    return saved;
}
