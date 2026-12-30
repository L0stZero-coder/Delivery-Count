/* FedEx credentials stay in the server's ignored private configuration. */
import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {dirname} from 'node:path';
import {requireValue,AppError} from './core.mjs';

const roots={production:'https://apis.fedex.com',sandbox:'https://apis-sandbox.fedex.com'};
export class FedExSettings {
    constructor(path){this.path=path;this.queue=Promise.resolve();}
    async read(){try{return JSON.parse((await readFile(this.path,'utf8')).replace(/^\uFEFF/,''));}catch(error){if(error.code==='ENOENT')return {environment:'production',api_key:'',secret_key:'',revision:0};throw new AppError('FedEx configuration could not be read.',503);}}
    async status(){const c=await this.read();return {environment:c.environment,api_key_saved:Boolean(c.api_key),secret_key_saved:Boolean(c.secret_key),credentials_saved:Boolean(c.api_key && c.secret_key),configured:Boolean(c.api_key && c.secret_key && c.environment==='production'),revision:c.revision || 0};}
    save(values){const run=this.queue.then(async()=>{
        requireValue(values && typeof values==='object' && !Array.isArray(values),'Invalid FedEx settings.');
        const old=await this.read();requireValue(values.revision===(old.revision || 0),'FedEx settings changed. Reload before saving.',409);
        requireValue(['production','sandbox'].includes(values.environment),'Choose Production or Test.');
        for(const field of ['api_key','secret_key'])requireValue(values[field]==null || typeof values[field]==='string' && values[field].trim().length<=500 && !/[\r\n]/.test(values[field]),'Enter valid FedEx credentials.');
        const api_key=values.api_key?.trim() || old.api_key || '',changed=api_key!==old.api_key;
        const secret_key=values.secret_key?.trim() || (changed?'':old.secret_key) || '';
        requireValue(api_key,'Enter the FedEx API Key.');
        const next={environment:values.environment,api_key,secret_key,revision:(old.revision || 0)+1};
        await mkdir(dirname(this.path),{recursive:true});const temporary=this.path+'.new';await writeFile(temporary,JSON.stringify(next),{mode:0o600});await rename(temporary,this.path);return this.status();
    });this.queue=run.catch(()=>{});return run;}
}

const manual=reason=>({status:'Needs manual check',verified:false,reason,source:'fedex_api'});
function mappedStatus(detail){
    const code=detail.derivedCode || detail.code;
    const codes={DL:'Delivered',OD:'Out for delivery',IT:'In transit',OW:'In transit',PU:'In transit',IP:'In transit',AR:'In transit',DP:'In transit',AF:'In transit',PL:'In transit',OC:'Label created',CA:'Cancelled',DE:'Exception',SE:'Exception',RS:'Returned',HP:'Available for pickup',DD:'Delayed',CD:'Delayed',PD:'Delayed'};
    return codes[code] || null;
}
export function parseFedExResults(payload,numbers){
    const groups=payload?.output?.completeTrackResults;
    if(!Array.isArray(groups))return numbers.map(number=>({number,...manual('FedEx returned an unexpected response.')}));
    return numbers.map(number=>{
        const group=groups.filter(group=>String(group.trackingNumber)===number);
        const matches=group.flatMap(group=>(group.trackResults || []).filter(result=>String(result.trackingNumberInfo?.trackingNumber ?? group.trackingNumber)===number));
        if(matches.some(result=>result.error?.code==='TRACKING.AUTHENTICATEDDELIVERY.ERROR'))return {number,...manual('This shipment requires FedEx authenticated delivery access.')};
        if(matches.length!==1)return {number,...manual(matches.length?'FedEx returned multiple shipments for this tracking number.':'FedEx did not return this tracking number.')};
        const result=matches[0];
        if(result.error)return {number,...manual('FedEx could not retrieve this tracking number.')};
        const status=mappedStatus(result.latestStatusDetail || {});
        if(!status)return {number,...manual('FedEx returned a status that needs manual review.')};
        return {number,status,verified:true,reason:'Returned by the FedEx tracking API.',source:'fedex_api'};
    });
}
export class FedExTracking {
    constructor(settings,{fetcher=fetch,clock=()=>Date.now()}={}){Object.assign(this,{settings,fetcher,clock});this.token=null;this.authorizing=null;}
    async request(url,options,signal){
        let response;try{response=await this.fetcher(url,{...options,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000)});}catch(error){if(signal?.aborted)throw error;throw new AppError('The FedEx API could not be reached. Try again later.',503);}
        return response;
    }
    async accessToken(config,signal,force=false){
        const identity=JSON.stringify([config.environment,config.api_key,config.secret_key]);
        if(!force && this.token?.identity===identity && this.token.expires>this.clock()+30000)return this.token.value;
        if(this.authorizing?.identity===identity)return this.authorizing.promise;
        const promise=(async()=>{
            const body=new URLSearchParams({grant_type:'client_credentials',client_id:config.api_key,client_secret:config.secret_key});
            const response=await this.request(roots[config.environment]+'/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:body.toString()},signal);
            if(response.status===429)throw new AppError('FedEx authentication is rate-limited. Wait before trying again.',429);
            requireValue(response.ok,'FedEx rejected the API Key or Secret Key. Check the matching pair and environment.',400);
            let data;try{data=await response.json();}catch{throw new AppError('FedEx returned an invalid authentication response.',502);}
            requireValue(typeof data.access_token==='string' && Number(data.expires_in)>0,'FedEx did not return an access token.',502);
            this.token={identity,value:data.access_token,expires:this.clock()+Number(data.expires_in)*1000};return data.access_token;
        })();this.authorizing={identity,promise};try{return await promise;}finally{if(this.authorizing?.promise===promise)this.authorizing=null;}
    }
    async testConnection(){const config=await this.settings.read();requireValue(config.api_key && config.secret_key,'Save both the API Key and Secret Key first.');await this.accessToken(config);return {connected:true,environment:config.environment,real_tracking:config.environment==='production'};}
    async track(numbers,{signal,onBatch=()=>{}}={}){
        const unique=[...new Set(numbers)];requireValue(unique.length>0 && unique.length<=500 && unique.every(number=>typeof number==='string' && /^\d{8,30}$/.test(number)),'Choose valid FedEx tracking numbers.');
        const config=await this.settings.read();
        if(!config.api_key || !config.secret_key || config.environment!=='production'){
            const reason=config.environment==='sandbox'?'Test credentials cannot confirm real deliveries. Add the production API Key and Secret Key.':'Add the production API Key and Secret Key in FedEx settings.';
            const results=unique.map(number=>({number,...manual(reason)}));await onBatch(results);return results;
        }
        const all=[];
        for(let offset=0;offset<unique.length;offset+=30){
            if(signal?.aborted)throw new AppError('Tracking check stopped.',409);
            const batch=unique.slice(offset,offset+30);let payload;
            for(let attempt=0;attempt<2;attempt++){
                const token=await this.accessToken(config,signal,attempt>0);
                const response=await this.request(roots.production+'/track/v1/trackingnumbers',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-locale':'en_GB'},body:JSON.stringify({includeDetailedScans:false,trackingInfo:batch.map(trackingNumber=>({trackingNumberInfo:{trackingNumber}}))})},signal);
                if(response.status===401 && attempt===0){this.token=null;continue;}
                if(response.status===429)throw new AppError('The FedEx API usage limit was reached. Wait before checking again.',429);
                requireValue(response.ok,'FedEx tracking access was rejected. Confirm Basic Integrated Visibility is enabled for these production keys.',400);
                try{payload=await response.json();}catch{throw new AppError('FedEx returned an invalid tracking response.',502);}break;
            }
            const results=parseFedExResults(payload,batch);all.push(...results);await onBatch(results);
        }
        return all;
    }
}
