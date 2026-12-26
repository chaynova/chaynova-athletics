import {
    resolvePaymentMode, validateStripeKey, validateStripeObjectMode,
    validateStripeSessionId
} from './payment-mode.mjs';
import {verifyPaymentDatabase} from './payment-database-mode.mjs';
import {paymentRuntimeAllowed} from './payment-runtime.mjs';

const API='https://api.stripe.com/v1/';
const VERSION='2026-12-16.endive';
const actualFetch=(url,options)=>globalThis.fetch(url,options);

function listQuery(params,mode){
    if(!params||typeof params!=='object'||Array.isArray(params)||
       Object.keys(params).some(k=>!['created','limit','starting_after'].includes(k))||
       !params.created||Object.keys(params.created).some(k=>!['gte','lte'].includes(k))||
       !Number.isSafeInteger(params.created.gte)||!Number.isSafeInteger(params.created.lte)||
       params.created.gte<0||params.created.lte<params.created.gte||params.created.lte-params.created.gte>86400||
       !Number.isSafeInteger(params.limit)||params.limit<1||params.limit>100||
       (params.starting_after!=null&&!validateStripeSessionId(params.starting_after,mode))){
        throw Error('Invalid Stripe discovery filter');
    }
    const query=new URLSearchParams({
        'created[gte]':String(params.created.gte),
        'created[lte]':String(params.created.lte),
        limit:String(params.limit)
    });
    if(params.starting_after)query.set('starting_after',params.starting_after);
    return query.toString();
}

export function createStripeRequester({fetcher=actualFetch,allowLiveSimulation=false}={}){
    if(typeof fetcher!=='function'||(allowLiveSimulation===true&&fetcher===actualFetch)){
        throw Error('Invalid isolated transport');
    }
    return async function stripeRequest(env,path,{method='GET',params=null,idempotencyKey=null}={}){
        const key=env.STRIPE_SECRET_KEY,mode=resolvePaymentMode(env);
        if(!validateStripeKey(key,mode))throw Error('Stripe credentials unavailable');
        if(mode==='TEST'&&!paymentRuntimeAllowed(env,mode))throw Error('TEST Stripe transport disabled');
        if(mode==='LIVE'){
            // The production caller requires the hard readiness gate; simulation
            // additionally requires explicit sandbox flags AND injected transport.
            if(!paymentRuntimeAllowed(env,mode,{allowLiveSimulation}))throw Error('LIVE Stripe transport disabled');
            await verifyPaymentDatabase(env.CHAYNOVA_DB,env);
        }
        if(typeof path!=='string'||!['GET','POST'].includes(method))throw Error('Invalid Stripe request');
        const sessionMatch=/^checkout\/sessions\/(cs_(?:test|live)_[A-Za-z0-9_]+)(\/expire)?$/.exec(path);
        const intentMatch=/^payment_intents\/(pi_[A-Za-z0-9_]+)(\/(?:capture|cancel))?$/.exec(path);
        const isList=method==='GET'&&path==='checkout/sessions';
        const allowed=method==='GET'
            ? isList||path==='balance'||Boolean(sessionMatch&&!sessionMatch[2])||Boolean(intentMatch&&!intentMatch[2])
            : path==='checkout/sessions'||path==='tax/calculations'||Boolean(sessionMatch&&sessionMatch[2])||Boolean(intentMatch&&intentMatch[2]);
        if(!allowed||(sessionMatch&&!validateStripeSessionId(sessionMatch[1],mode)))throw Error('Invalid Stripe request');
        let url=API+path;
        const headers={Authorization:'Bearer '+key,'Stripe-Version':VERSION};
        const options={method,headers,redirect:'manual',signal:AbortSignal.timeout(25000)};
        if(method==='POST'){
            if(typeof idempotencyKey!=='string'||!/^[A-Za-z0-9:_-]{1,200}$/.test(idempotencyKey))throw Error('Idempotency key required');
            headers['Idempotency-Key']=idempotencyKey;
            headers['Content-Type']='application/x-www-form-urlencoded';
            options.body=new URLSearchParams(params||{});
        }else if(isList){
            url+='?'+listQuery(params,mode);
        }else if(params!==null){
            throw Error('Unexpected Stripe query');
        }
        const response=await fetcher(url,options);
        // Workers compatibility: never follow redirects or forward the Stripe key.
        if(response.status>=300&&response.status<400)throw Error('Stripe redirect rejected');
        const result=await response.json();
        if(!response.ok)throw Error('Stripe request failed: '+response.status);
        if(isList){
            if(result?.object!=='list'||!Array.isArray(result.data)||result.data.length>params.limit||
              typeof result.has_more!=='boolean'||result.data.some(s=>s?.object!=='checkout.session'||
              !validateStripeSessionId(s.id,mode)||!validateStripeObjectMode(s,mode)))throw Error('Unexpected Stripe discovery environment');
        }else{
            if(!validateStripeObjectMode(result,mode))throw Error('Unexpected Stripe environment');
            if((sessionMatch&&(result.object!=='checkout.session'||result.id!==sessionMatch[1]))||
               (intentMatch&&(result.object!=='payment_intent'||result.id!==intentMatch[1]))||
               (path==='checkout/sessions'&&method==='POST'&&(result.object!=='checkout.session'||!validateStripeSessionId(result.id,mode))))throw Error('Unexpected Stripe object identity');
        }
        return result;
    };
}
// Default transport is still physically locked for LIVE.
export const stripeRequest=createStripeRequester();
export const listStripeCheckoutSessions=(env,params)=>stripeRequest(env,'checkout/sessions',{method:'GET',params});
