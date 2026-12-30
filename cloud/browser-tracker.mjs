/* Local-only browser worker. Inputs/results live in memory, never in Records or Files. */
import {randomUUID} from 'node:crypto';
import {requireValue,AppError} from './core.mjs';
import Core from '../unit-tracker-core.js';

export const parcelKey=p=>p.courier+':'+p.number;
export function uniqueParcels(input){
    requireValue(Array.isArray(input) && input.length>0 && input.length<=5000,'Choose orders with up to 500 unique parcels.');
    const unique=new Map();
    for(const p of input){requireValue(p && typeof p.number==='string' && p.number.length>0 && p.number.length<=100 && ['FedEx','DPD',''].includes(p.courier),'Invalid parcel details.');unique.set(parcelKey(p),{courier:p.courier,number:p.number});}
    requireValue(unique.size<=500,'Check up to 500 unique parcels at a time. Select fewer orders.');return [...unique.values()];
}
function statusPhrase(value){
    const s=String(value || '').replace(/\s+/g,' ').trim();
    const phrases=[
        [/^(?:your parcel (?:has been|was|is) |shipment |package |parcel )?delivered\b/i,'Delivered'],
        [/^(?:your parcel is |package is |shipment is )?out for delivery\b/i,'Out for delivery'],
        [/^(?:delivery (?:was )?attempted|we (?:missed you|tried to deliver)|unable to deliver)/i,'Delivery attempted'],
        [/^(?:return(?:ed|ing)? to (?:the )?sender|returned\b)/i,'Returned'],
        [/^(?:delivery exception|exception\b)/i,'Exception'],
        [/^(?:delivery delayed|delayed\b|operational delay)/i,'Delayed'],
        [/^(?:cancelled|canceled)/i,'Cancelled'],
        [/^(?:available for (?:pickup|collection)|ready (?:for|to collect))/i,'Available for pickup'],
        [/^(?:label created|shipment information (?:sent|received)|we.re expecting your parcel)/i,'Label created'],
        [/^(?:in transit|on (?:the|its) way|we.ve (?:got|received) your parcel|your parcel is (?:at|on)|at (?:our|local) (?:depot|facility))/i,'In transit'],
    ];
    return phrases.find(([pattern])=>pattern.test(s))?.[1] || null;
}
export function classifyPage(snapshot,parcel){
    const text=String(snapshot.text || ''),title=String(snapshot.title || ''),url=new URL(snapshot.url || Core.trackingUrl(parcel));
    const manual=(reason,blocked=false)=>({status:'Needs manual check',verified:false,reason,blocked});
    const allowed=parcel.courier==='FedEx'?url.hostname==='www.fedex.com' || url.hostname==='fedex.com':url.hostname==='track.dpd.co.uk' || url.hostname.endsWith('.dpd.co.uk');
    if(!allowed || url.protocol!=='https:')return manual('The courier redirected away from its tracking website.');
    if(snapshot.httpStatus===429 || snapshot.httpStatus===403 || /access denied|access blocked|don.t have permission to view|you do not have permission|verify (?:that )?you are human|captcha|unusual traffic|automated (?:access|requests)|request (?:has been )?blocked/i.test(title+' '+text))return manual('The courier blocked automated access or requested human verification.',true);
    if(/(?:enter|provide|confirm|need).{0,40}(?:post\s?code|zip code)|(?:post\s?code|zip code).{0,35}(?:required|to continue)/i.test(text) && !snapshot.numberPresent)return manual('The courier requires a delivery postcode or additional information.');
    if(!snapshot.numberPresent)return manual('The page did not show this tracking number, so its status could not be verified.');
    const found=[];
    for(const evidence of snapshot.statusNodes || []){
        if(!evidence.current || evidence.text.length>350)continue;
        const status=statusPhrase(evidence.text);if(status)found.push(status);
    }
    for(const match of text.matchAll(/(?:current|shipment|delivery|parcel)\s+status\s*[:\n]\s*([^\n]{1,100})/gi)){const status=statusPhrase(match[1]);if(status)found.push(status);}
    const statuses=[...new Set(found)];
    if(statuses.length===1)return {status:statuses[0],verified:true,reason:'Read from the courier tracking page.',blocked:false};
    return manual(statuses.length?'The courier page showed conflicting status labels.':'The current delivery status could not be identified confidently.');
}

export async function launchTrackingBrowser(showBrowser=false){
    const {chromium}=await import('playwright-core');
    for(const channel of ['chrome','msedge']){
        try{return await chromium.launch({channel,headless:!showBrowser});}
        catch(error){if(!/executable|distribution.*not found|doesn.t exist/i.test(error.message))throw error;}
    }
    throw new AppError('Install Chrome or Microsoft Edge on the server PC before running tracking checks.',503);
}
export async function readParcel(browser,parcel,{timeout=20000,signal}={}){
    if(!/^\d{8,30}$/.test(parcel.number) || !parcel.courier)return {status:'Needs manual check',verified:false,reason:'Choose a courier and a valid parcel tracking number.',blocked:false};
    const context=await browser.newContext({acceptDownloads:false,locale:'en-GB'}),page=await context.newPage();
    const abort=()=>context.close().catch(()=>{});signal?.addEventListener('abort',abort,{once:true});
    let httpStatus;
    try{
        const response=await page.goto(Core.trackingUrl(parcel),{waitUntil:'domcontentloaded',timeout});httpStatus=response?.status();
        const snapshot=async()=>page.evaluate(({number,httpStatus})=>{
            const text=(document.body?.innerText || '').slice(0,100000),selectors='[data-testid="tracking-status"],[data-testid="shipment-status"],[data-testid="delivery-status"],[data-testid="status-description"],[class*="current-status" i],[class*="shipment-status" i],[class*="delivery-status" i],[class*="deliverystatus" i],[class*="shipmentstatus" i],[class*="primary-status" i],[class*="statusheader" i],[aria-current="step"],h1';
            const statusNodes=[...document.querySelectorAll(selectors)].filter(el=>!el.closest('footer,nav,[class*="faq" i],[class*="history" i],[class*="timeline" i]') || el.getAttribute('aria-current')==='step').filter(el=>el.getClientRects().length).map(el=>({text:(el.innerText || '').trim().slice(0,351),current:true}));
            return {url:location.href,title:document.title,text,numberPresent:new RegExp('(^|[^0-9])'+number+'([^0-9]|$)').test(text.replace(/\s/g,'')),statusNodes,httpStatus};
        },{number:parcel.number,httpStatus});
        let result=classifyPage(await snapshot(),parcel);
        if(result.blocked || result.verified)return result;
        // Allow the ordinary client-rendered tracking view to finish; never solve challenges.
        for(let attempt=0;attempt<4;attempt++){
            if(signal?.aborted)throw new AppError('Tracking check stopped.',409);
            await page.waitForTimeout(2000);result=classifyPage(await snapshot(),parcel);
            if(result.blocked || result.verified)return result;
        }
        return result;
    }catch(error){
        if(signal?.aborted)throw error;
        return {status:'Needs manual check',verified:false,blocked:false,reason:/timeout/i.test(error.message)?'The courier page timed out.':'The courier page could not be read.'};
    }finally{signal?.removeEventListener('abort',abort);await context.close().catch(()=>{});}
}

export class BrowserTrackingAgent {
    constructor({fedex=null,launch=launchTrackingBrowser,check=readParcel,clock=()=>Date.now(),delay=1000,idleMs=180000,retentionMs=600000}={}){Object.assign(this,{fedex,launch,check,clock,delay,idleMs,retentionMs});this.jobs=new Map();this.running=null;this.timer=setInterval(()=>this.expire(),15000);this.timer.unref?.();}
    expire(){for(const [id,job] of this.jobs)if(this.clock()-job.touched>(['queued','running'].includes(job.state)?this.idleMs:this.retentionMs)){job.controller.abort();this.jobs.delete(id);}}
    start(owner,input){
        this.expire();requireValue(!this.running,'Another tracking check is running on this PC. Wait for it to finish or stop it.',409);
        const parcels=uniqueParcels(input.parcels);requireValue(input.show_browser==null || typeof input.show_browser==='boolean','Invalid browser option.');
        for(const [id,job] of this.jobs)if(job.owner===owner)this.jobs.delete(id);
        const job={id:randomUUID(),owner,state:'queued',total:parcels.length,completed:0,results:[],message:'Preparing courier tracking…',touched:this.clock(),controller:new AbortController()};this.jobs.set(job.id,job);this.running=job.id;
        job.promise=this.run(job,parcels,Boolean(input.show_browser));return {job_id:job.id,total:job.total};
    }
    get(owner,id,admin=false){this.expire();const job=this.jobs.get(id);requireValue(job && (job.owner===owner || admin),'This temporary tracking run is no longer available.',404);job.touched=this.clock();return {id:job.id,state:job.state,total:job.total,completed:job.completed,results:job.results,message:job.message};}
    cancel(owner,id,admin=false){const result=this.get(owner,id,admin),job=this.jobs.get(id);job.controller.abort();job.state='cancelled';job.message='Tracking check stopped.';this.jobs.delete(id);return {stopped:true};}
    async run(job,parcels,showBrowser){
        let browser;
        try{
            job.state='running';const blocked=new Set();
            const record=result=>{job.results.push({...result,checked_at:new Date(this.clock()).toISOString()});job.completed++;};
            const apiParcels=this.fedex?parcels.filter(parcel=>parcel.courier==='FedEx' && /^\d{8,30}$/.test(parcel.number)):[];
            if(apiParcels.length){
                job.message='Checking FedEx through the official API…';
                try{await this.fedex.track(apiParcels.map(parcel=>parcel.number),{signal:job.controller.signal,onBatch:results=>{if(!job.controller.signal.aborted)for(const result of results)record({...result,courier:'FedEx'});}});}
                catch(error){if(job.controller.signal.aborted)throw error;const checked=new Set(job.results.filter(result=>result.courier==='FedEx').map(result=>result.number));for(const parcel of apiParcels)if(!checked.has(parcel.number))record({...parcel,status:'Needs manual check',verified:false,source:'fedex_api',reason:error instanceof AppError?error.message:'The FedEx API could not finish this check.'});}
            }
            for(const parcel of parcels.filter(parcel=>!apiParcels.includes(parcel))){
                if(job.controller.signal.aborted)break;
                job.message='Checking '+parcel.courier+' '+parcel.number+'…';
                if(!browser && parcel.courier && /^\d{8,30}$/.test(parcel.number))browser=await this.launch(showBrowser);
                const result=blocked.has(parcel.courier)?{status:'Needs manual check',verified:false,reason:'This courier blocked automated access; further requests were skipped.',blocked:true}:await this.check(browser,parcel,{signal:job.controller.signal});
                if(job.controller.signal.aborted)break;
                if(result.blocked)blocked.add(parcel.courier);
                record({...parcel,...result});
                if(!blocked.has(parcel.courier) && job.completed<parcels.length && this.delay)await new Promise(resolve=>setTimeout(resolve,this.delay));
            }
            if(job.controller.signal.aborted){job.state='cancelled';job.message='Tracking check stopped.';}
            else{job.state='done';const verified=job.results.filter(result=>result.verified).length;job.message=verified+' status updates confirmed · '+(job.total-verified)+' need manual checking.';}
        }catch(error){job.state=job.controller.signal.aborted?'cancelled':'failed';job.message=error instanceof AppError?error.message:'The local tracking browser could not start. Check Chrome or Edge on this PC.';}
        finally{await browser?.close().catch(()=>{});if(this.running===job.id)this.running=null;}
    }
    close(){clearInterval(this.timer);for(const job of this.jobs.values())job.controller.abort();this.jobs.clear();}
}
