const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function createRestartMarker(mode,requestKey){
    if(!["TEST","LIVE"].includes(mode) ||
       typeof requestKey!=="string" ||
       !UUID.test(requestKey)){
        throw Error("Invalid restart identity");
    }

    return Object.freeze({
        version:1,
        pending:false,
        recovered:true,
        mode,
        request_key:requestKey
    });
}

export function validRestartMarker(record,mode){
    return Boolean(
        record &&
        typeof record==="object" &&
        !Array.isArray(record) &&
        Object.keys(record).length===5 &&
        ["TEST","LIVE"].includes(mode) &&
        record.version===1 &&
        record.pending===false &&
        record.recovered===true &&
        record.mode===mode &&
        typeof record.request_key==="string" &&
        UUID.test(record.request_key)
    );
}

export function freshRestartRequest(
    record,mode,requestKey
){
    return validRestartMarker(record,mode) &&
        typeof requestKey==="string" &&
        UUID.test(requestKey) &&
        requestKey!==record.request_key;
}
