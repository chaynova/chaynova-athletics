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

// Deliberately limited to common USPS Publication 28 terminal
// suffix pairs. Do not rewrite stored addresses or their snapshot hashes.
const STREET_SUFFIXES = new Map([
    ['STREET','ST'],['ROAD','RD'],['AVENUE','AVE'],
    ['BOULEVARD','BLVD'],['DRIVE','DR'],['LANE','LN'],
    ['COURT','CT'],['PLACE','PL'],['TERRACE','TER'],
    ['CIRCLE','CIR'],['PARKWAY','PKWY'],['TRAIL','TRL'],
    ['HIGHWAY','HWY']
].flatMap(([full,short])=>[[full,short],[short,short]]));

function streetSuffixKey(line){
    // Require a numbered street, a nonempty name, and a known final
    // suffix. Do not expand directions, units, PO boxes or street names.
    const match=/^(\d+[A-Z]?(?:-\d+[A-Z]?)? .+) ([A-Z]+)\.?$/.exec(line);
    if(!match || !STREET_SUFFIXES.has(match[2])) return null;
    if(/(?:^| )(?:APT|APARTMENT|UNIT|SUITE|STE|FLOOR|FL|ROOM|RM|BOX|PO|PMB|LOT|BLDG|BUILDING)(?: |$)|#/.test(match[1])) return null;
    return match[1]+' '+STREET_SUFFIXES.get(match[2]);
}

export function addressesMatch(expected,actual){
    try{
        const a=parseStoredAddress(expected);
        const b=parseStoredAddress(canonicalAddress(actual));
        for(const field of ['line2','city','state','postal_code','country']){
            if(a[field]!==b[field]) return false;
        }
        if(a.line1===b.line1) return true;
        const key=streetSuffixKey(a.line1);
        return key!==null && key===streetSuffixKey(b.line1);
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
       !addressesMatch(canonicalAddress(current),legacy)){
        throw Error('Conflicting shipping addresses');
    }

    const address=current || legacy;

    if(!address){
        throw Error('Missing Stripe shipping address');
    }

    return normalizeAddress(address);
}
