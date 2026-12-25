export async function verifyStripeWebhook(
    rawBody, header, secret,
    now = Math.floor(Date.now()/1000)
) {
    if (!(rawBody instanceof Uint8Array) ||
        typeof header !== 'string' ||
        header.length > 8192 ||
        typeof secret !== 'string' ||
        !secret.startsWith('whsec_') ||
        !Number.isSafeInteger(now)) {
        return false;
    }

    const parts = header.split(',').map(
        value => value.trim().split('=')
    );

    const timestamps = parts.filter(
        value => value[0] === 't'
    );

    if (timestamps.length !== 1 ||
        timestamps[0].length !== 2 ||
        !/^[0-9]+$/.test(timestamps[0][1])) {
        return false;
    }

    const timestamp = Number(timestamps[0][1]);

    if (!Number.isSafeInteger(timestamp) ||
        Math.abs(now-timestamp)>300) {
        return false;
    }

    const encoder = new TextEncoder();
    const prefix = encoder.encode(timestamps[0][1]+'.');

    const signed = new Uint8Array(
        prefix.length + rawBody.length
    );

    signed.set(prefix);
    signed.set(rawBody, prefix.length);

    const key = await crypto.subtle.importKey(
        'raw',
        encoder.encode(secret),
        {name:'HMAC',hash:'SHA-256'},
        false,
        ['verify']
    );

    for (const part of parts) {
        if (part[0]!=='v1' ||
            part.length!==2 ||
            !/^[a-fA-F0-9]{64}$/.test(part[1])) {
            continue;
        }

        const bytes = Uint8Array.from(
            part[1].match(/../g),
            value => parseInt(value,16)
        );

        if (await crypto.subtle.verify(
            'HMAC',key,bytes,signed
        )) return true;
    }

    return false;
}
