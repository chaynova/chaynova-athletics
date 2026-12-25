import {requireCustomerMode} from "./customer-payment-mode.mjs";
import {
    VERSION,DIGEST,ACKS
} from "./customer-policy-contract.mjs";

const KEYS=Object.freeze([
    "age","terms","privacy","final"
]);

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH=/^[a-f0-9]{64}$/;

export function createPolicyAcceptance({
    clock=()=>Math.floor(Date.now()/1000),expectedMode="TEST"
}={}){
    requireCustomerMode(expectedMode);
    if(typeof clock!=="function"){
        throw Error("Invalid policy configuration");
    }

    let binding=null;
    let accepted={};

    function clear(){
        binding=null;
        accepted={};
    }

    function validReview(r){
        return Boolean(
            r &&
            typeof r==="object" &&
            r.mode===expectedMode &&
            typeof r.quote_id==="string" &&
            UUID.test(r.quote_id) &&
            typeof r.request_key==="string" &&
            UUID.test(r.request_key) &&
            typeof r.confirmation==="string" &&
            HASH.test(r.confirmation) &&
            r.policy_version===VERSION &&
            r.policy_digest===DIGEST &&
            r.final_sale===true &&
            r.payment_allowed===false &&
            Number.isSafeInteger(r.total_cents) &&
            r.total_cents>0 &&
            Number.isSafeInteger(r.expires_at) &&
            r.expires_at>clock() &&
            r.expires_at<=clock()+900 &&
            r.acknowledgments &&
            Object.keys(r.acknowledgments).length===4 &&
            KEYS.every(key=>
                Object.hasOwn(r.acknowledgments,key) &&
                r.acknowledgments[key]===ACKS[key]
            )
        );
    }

    function snapshot(){
        if(binding && binding.expires_at<=clock()){
            clear();
        }

        const values=Object.freeze(
            Object.fromEntries(
                KEYS.map(key=>[
                    key,
                    Boolean(binding && accepted[key]===true)
                ])
            )
        );

        const count=KEYS.filter(
            key=>values[key]
        ).length;

        return Object.freeze({
            eligible:binding!==null,
            count,
            required:4,
            complete:binding!==null && count===4,
            accepted:values
        });
    }

    function sync(review,eligible){
        if(eligible!==true || !validReview(review)){
            clear();
            return snapshot();
        }

        const key=JSON.stringify([
            expectedMode,review.quote_id,
            review.request_key,
            review.confirmation,
            review.policy_version,
            review.policy_digest,
            review.total_cents,
            review.expires_at
        ]);

        if(!binding || binding.key!==key){
            accepted={};

            binding=Object.freeze({
                key,
                expires_at:review.expires_at
            });
        }

        return snapshot();
    }

    function set(key,value){
        const current=snapshot();

        if(!current.eligible ||
           !KEYS.includes(key) ||
           typeof value!=="boolean"){
            throw Error("Policy acceptance unavailable");
        }

        accepted[key]=value;

        return snapshot();
    }

    function confirmation(review,eligible){
        const state=sync(review,eligible);

        if(!state.complete){
            throw Error("Complete all acknowledgments");
        }

        return Object.freeze({
            age:true,
            terms:true,
            privacy:true,
            final:true
        });
    }

    return Object.freeze({
        sync,
        set,
        clear,
        snapshot,
        confirmation
    });
}
