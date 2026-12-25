import {
    readCustomer,
    buildQuoteRequest
} from "./customer-checkout-request.mjs";

export const DELIVERY_FIELDS=Object.freeze([
    "deliveryName",
    "deliveryEmail",
    "deliveryPhone",
    "deliveryLine1",
    "deliveryLine2",
    "deliveryCity",
    "deliveryState",
    "deliveryZip",
    "deliveryInstructions",
    "deliveryArrangement"
]);

export function createDeliveryController({
    doc,
    canShop,
    getCart,
    canEdit=()=>true,
    onInvalidate=()=>{},
    onStatus=()=>{}
}={}){
    if(
        !doc ||
        typeof doc.getElementById!=="function" ||
        typeof canShop!=="function" ||
        typeof getCart!=="function" ||
        typeof canEdit!=="function" ||
        typeof onInvalidate!=="function" ||
        typeof onStatus!=="function"
    ){
        throw Error("Invalid delivery controller");
    }

    let started=false;
    let touched=false;
    let fields=[];

    function evaluate(){
        if(!canEdit()){
            return {
                ready:false,
                state:"CHECKOUT_BUSY",
                message:"Your order is being processed."
            };
        }

        if(!canShop()){
            return {
                ready:false,
                state:"LOCKED",
                message:"A valid TRAVEL invitation is required."
            };
        }

        let customer;

        try{
            customer=readCustomer(doc);
        }catch{
            return {
                ready:false,
                state:"INVALID_CUSTOMER",
                message:"Please enter valid contact and delivery information."
            };
        }

        try{
            buildQuoteRequest(getCart(),customer);
        }catch{
            return {
                ready:false,
                state:"INVALID_CART",
                message:"Please add valid items to your cart."
            };
        }

        return {
            ready:true,
            state:"READY",
            message:"Delivery information format is valid."
        };
    }

    function refresh(){
        const status=Object.freeze({
            ...evaluate(),
            touched
        });

        onStatus(status);

        return status;
    }

    function changed(){
        touched=true;
        onInvalidate();
        return refresh();
    }

    function snapshot(){
        if(!evaluate().ready){
            throw Error("Delivery information is not ready");
        }

        const customer=readCustomer(doc);

        return {
            customer,
            quote:buildQuoteRequest(
                getCart(),customer
            )
        };
    }

    function start(){
        if(started){
            return refresh();
        }

        fields=DELIVERY_FIELDS.map(id=>{
            const field=doc.getElementById(id);

            if(
                !field ||
                typeof field.addEventListener!=="function" ||
                typeof field.removeEventListener!=="function"
            ){
                throw Error("Delivery field unavailable");
            }

            return field;
        });

        for(const field of fields){
            field.addEventListener("input",changed);
            field.addEventListener("change",changed);
        }

        started=true;

        return refresh();
    }

    function stop(){
        for(const field of fields){
            field.removeEventListener("input",changed);
            field.removeEventListener("change",changed);
        }

        fields=[];
        started=false;
    }

    function clear(){
        if(!canEdit()){
            throw Error("Checkout is busy");
        }

        const targets=DELIVERY_FIELDS.map(id=>{
            const field=doc.getElementById(id);

            if(!field){
                throw Error("Delivery field unavailable");
            }

            return field;
        });

        for(const field of targets){
            field.value="";
        }

        touched=false;
        onInvalidate();

        return refresh();
    }

    return Object.freeze({
        start,
        stop,
        refresh,
        changed,
        snapshot,
        clear
    });
}
