const UUID=
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function fingerprint(current){

    if(
        !current?.request ||
        !current?.review ||
        typeof current.request.request_key!=="string" ||
        !UUID.test(current.request.request_key)
    ){
        throw Error("Verified checkout required");
    }

    return JSON.stringify({
        request:current.request,
        review:current.review
    });
}

export function bindCheckoutRequest(current){

    const requestKey=current?.request?.request_key;
    const original=fingerprint(current);

    return Object.freeze({

        request_key:requestKey,

        verify(latest){

            if(
                latest?.request?.request_key!==requestKey ||
                fingerprint(latest)!==original
            ){
                throw Error("Checkout review changed");
            }

            return true;
        }
    });
}
