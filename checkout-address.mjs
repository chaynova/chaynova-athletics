const STATES = new Set(
    ('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN '+
     'IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH '+
     'NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT '+
     'VT VA WA WV WI WY').split(' ')
);

function clean(value,max,required=true){
    if(value==null && !required) return '';

    if(typeof value!=='string' ||
       /[\u0000-\u001f\u007f]/.test(value)){
        throw Error('Invalid address field');
    }

    const result=value
        .normalize('NFC')
        .trim()
        .replace(/\s+/g,' ')
        .toUpperCase();

    if((required && !result) ||
       result.length>max){
        throw Error('Invalid address field');
    }

    return result;
}

export function normalizeAddress(address){
    if(!address ||
       typeof address!=='object' ||
       Array.isArray(address)){
        throw Error('Invalid shipping address');
    }

    const result={
        line1:clean(address.line1,100),
        line2:clean(address.line2,60,false),
        city:clean(address.city,60),
        state:clean(address.state,2),
        postal_code:clean(address.postal_code,10),
        country:clean(address.country,2)
    };

    if(result.country!=='US' ||
       !STATES.has(result.state) ||
       !/^[0-9]{5}(-[0-9]{4})?$/.test(
           result.postal_code
       )){
        throw Error('Unsupported shipping address');
    }

    return result;
}

export function canonicalAddress(address){
    const result=JSON.stringify(
        normalizeAddress(address)
    );

    if(result.length>300){
        throw Error('Address exceeds storage limit');
    }

    return result;
}

export function parseStoredAddress(value){
    if(typeof value!=='string' ||
       value.length>300){
        throw Error('Invalid stored address');
    }

    let address;

    try{
        address=JSON.parse(value);
    }catch{
        throw Error('Unstructured stored address');
    }

    const normalized=normalizeAddress(address);

    if(canonicalAddress(normalized)!==value){
        throw Error('Noncanonical stored address');
    }

    return normalized;
}

export function addressesMatch(expected,actual){
    try{
        return canonicalAddress(
            parseStoredAddress(expected)
        )===canonicalAddress(actual);
    }catch{
        return false;
    }
}

export function stripeShippingAddress(session){
    const current=
        session?.collected_information
            ?.shipping_details?.address;

    const legacy=
        session?.shipping_details?.address;

    if(current && legacy &&
       canonicalAddress(current)!==
       canonicalAddress(legacy)){
        throw Error('Conflicting shipping addresses');
    }

    const address=current || legacy;

    if(!address){
        throw Error('Missing Stripe shipping address');
    }

    return normalizeAddress(address);
}
