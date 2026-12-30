import {createServer} from 'node:http';
import {readFile,writeFile,rename,mkdir,open} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {Service,json} from './service.mjs';
import {BrowserTrackingAgent} from './browser-tracker.mjs';
import {FedExSettings,FedExTracking} from './fedex-tracking.mjs';
import {DPDSettings} from './dpd-settings.mjs';
import {Authentication} from './auth.mjs';
import {Records,Files} from './store.mjs';
import {changes,writable,snapshotCollections} from './offline-sync.mjs';
import {can,apiSections} from './permissions.mjs';
import {AppError,now} from './core.mjs';

const actorContext=new AsyncLocalStorage();
export class OfflineStore {
    constructor(path){this.path=path;this.queue=Promise.resolve();this.frozen=false;this.data={base:[],rows:[],actors:{},synced_at:null,batch_id:randomUUID(),epoch:randomUUID(),resolutions:{}};}
    async load(){try{this.data=JSON.parse(await readFile(this.path,'utf8'));this.frozen=Boolean(this.data.inflight);}catch(error){if(error.code!=='ENOENT')throw error;}return this;}
    async persist(data){await mkdir(resolve(this.path,'..'),{recursive:true});const temporary=this.path+'.new',file=await open(temporary,'w');try{await file.writeFile(JSON.stringify(data));await file.sync();}finally{await file.close();}await rename(temporary,this.path);this.data=data;}
    read(needed,handler){return this.queue.then(()=>handler(new Records(this.data.rows.filter(row=>needed.includes(row.collection)))));}
    write(operation,handler){const result=this.queue.then(async()=>{if(this.frozen)throw new AppError('Confirming cloud synchronisation. Your offline records are preserved; retry in a moment.',503);const state=new Records(this.data.rows),value=await handler(state),rows=state.export(),modified=changes(this.data.rows,rows),next=structuredClone(this.data);next.rows=rows;const context=actorContext.getStore(),user=context?.appUser;if(modified.length){if(!user)throw new AppError('Sign in before changing offline records.',401);const job=/\/jobs\/([^/]+)$/.exec(context.path),record=job?state.get('jobs',job[1]):null;const choices=record?[(record.kind==='delivery-import'?(record.input.replaceId?'edit_deliveries':'delivery_tracker'):record.kind==='binary-upload'?apiSections(record.input.target,'POST')[0]:'unit_maintenance')]:apiSections(context.path,'POST');const section=choices.find(section=>can(user,section,true));if(!section)throw new AppError('This action is not available offline.',403);next.resolutions={};for(const change of modified)next.actors[change.collection+':'+change.record_id]={username:user.username,section};}await this.persist(next);return value;});this.queue=result.catch(()=>{});return result;}
    pending(){return changes(this.data.base,this.data.rows,this.data.actors);}
    async accept(snapshot,changedIds=false){await this.persist({base:structuredClone(snapshot.records),rows:structuredClone(snapshot.records),actors:{},synced_at:snapshot.synced_at,batch_id:randomUUID(),epoch:changedIds?randomUUID():this.data.epoch || randomUUID(),resolutions:{}});}
}

export async function startOffline({origin,directory,config,portFile,interval=60000,trackingAgent,fedexSettings,dpdSettings}){
    await mkdir(directory,{recursive:true});const store=await new OfflineStore(join(directory,'mirror.json')).load(),files=new Files(join(directory,'files')),auth=new Authentication({config}),service=new Service({local:true,store,files,auth});
    const fedexConfig=fedexSettings || new FedExSettings(join(directory,'..','..','private-config','fedex-tracking.json'));
    const dpdConfig=dpdSettings || new DPDSettings(join(directory,'..','..','private-config','dpd-tracking.json'));
    const fedex=new FedExTracking(fedexConfig);
    const browserAgent=trackingAgent || new BrowserTrackingAgent({fedex});
    let mode='starting',lastError='',conflicts=[],syncing=false,active=0,lastPull=0,scheduled=null,failures=0,nextProbe=0,editingUntil=0;
    const status=admin=>({mode,ready:Boolean(store.data.synced_at),last_synced:store.data.synced_at,pending:store.pending().length,syncing,holding:store.frozen,epoch:store.data.epoch,error:lastError,conflicts:admin?conflicts:[],conflict_count:conflicts.length});
    const cookie=()=> 'delivery_session='+auth.session(config);
    async function remote(path,options={}){const response=await fetch(origin+path,{...options,headers:{Accept:'application/json',Cookie:cookie(),...(options.body?{'Content-Type':'application/json',Origin:origin}:{}),...options.headers},signal:AbortSignal.timeout(15000)});if(!response.ok){let message='Cloud connection returned HTTP '+response.status+'.';try{message=(await response.json()).error || message;}catch{}const error=new AppError(message,response.status);error.path=path;throw error;}return response;}
    async function cacheFiles(snapshot){for(const row of snapshot.records.filter(row=>['maintenance_attachments','maintenance_unit_photos','product_images'].includes(row.collection))){const file=row.data,cached=await files.get(file.blob_key);if(cached && createHash('sha256').update(cached).digest('hex')===file.digest)continue;const response=await remote('/api/cloud/offline/files/'+file.digest),bytes=Buffer.from(await response.arrayBuffer());if(createHash('sha256').update(bytes).digest('hex')!==file.digest)throw Error('Offline file verification failed.');await files.set(file.blob_key,bytes);}}
    async function pushFiles(pending){for(const change of pending.filter(row=>['maintenance_attachments','maintenance_unit_photos','product_images'].includes(row.collection) && row.after)){const file=change.after,bytes=await files.get(file.blob_key);if(!bytes)throw Error('An offline attachment is unavailable.');let parts=0;for(let offset=0;offset<bytes.length;offset+=3*1024*1024){await remote('/api/cloud/offline/files/'+file.digest+'/'+parts++,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes.subarray(offset,offset+3*1024*1024)});}await remote('/api/cloud/offline/files/'+file.digest+'/complete',{method:'POST',body:JSON.stringify({parts,name:file.name,photo:['maintenance_unit_photos','product_images'].includes(change.collection)})});}}
    async function reconcile(force=false){
        if(syncing || active || service.jobRunner?.active.size || !force && (Date.now()<nextProbe || mode!=='online' && Date.now()<editingUntil))return;syncing=true;mode='syncing';
        try{
            await remote('/api/status');
            await store.queue;store.frozen=true;const pending=store.pending();
            if(pending.length){await pushFiles(pending);const bundle=store.data.inflight || {format:'delivery-offline-changes-v1',id:store.data.batch_id,changes:pending,resolutions:store.data.resolutions};const payload=gzipSync(Buffer.from(JSON.stringify(bundle))).toString('base64');if(payload.length>3.8*1024*1024)throw Error('The pending package is large. It is preserved locally for administrator review.');if(!store.data.inflight)await store.persist({...store.data,inflight:bundle});const result=await (await remote('/api/cloud/offline/sync',{method:'POST',body:JSON.stringify({payload})})).json();if(!result.saved){await store.persist({...store.data,inflight:null});conflicts=result.conflicts || [];mode='review';lastError='Cloud records changed too. Review the differences before syncing.';return;}}
            const fresh=await (await remote('/api/cloud/offline/snapshot')).json();if(fresh.format!=='delivery-offline-v1')throw Error('Invalid offline snapshot.');await cacheFiles(fresh);await store.accept(fresh,pending.length>0);conflicts=[];lastError='';mode='online';lastPull=Date.now();failures=0;nextProbe=0;
        }catch(error){if(error.path==='/api/cloud/offline/sync' && [400,403,404,409,413].includes(error.status) && store.data.inflight)await store.persist({...store.data,inflight:null});mode=store.pending().length && [403,404,409,413].includes(error.status)?'review':'offline';lastError=error.status===401?'Cloud administrator credentials changed. Update the private local configuration to reconnect.':error.status===404 && error.path?.startsWith('/api/cloud/offline/')?'The prepared cloud sync update must be deployed when Netlify credits are restored. Pending work is safe on this PC.':error.message || 'Cloud connection unavailable.';failures++;nextProbe=Date.now()+Math.min(300,15*2**Math.min(failures-1,5))*1000;}
        finally{store.frozen=Boolean(store.data.inflight);syncing=false;}
    }
    function soon(delay=1000,force=false){if(scheduled)return;scheduled=setTimeout(()=>{scheduled=null;reconcile(force);},delay);scheduled.unref?.();}
    const server=createServer(async(req,res)=>{
        let response;try{
            const url=new URL(req.url,'http://127.0.0.1'),chunks=[];for await(const chunk of req){chunks.push(chunk);if(chunks.reduce((sum,item)=>sum+item.length,0)>101*1024*1024)throw new AppError('Upload too large.',413);}const body=Buffer.concat(chunks);
            if(req.method!=='GET' && (req.headers['sec-fetch-site']==='cross-site' || req.headers.origin && req.headers.origin!=='http://'+req.headers.host))throw new AppError('Open this form on the local website before saving.',403);
            if(url.pathname.startsWith('/internal/')){
                if(url.pathname==='/internal/status')response=json(200,status(false));
                else if(url.pathname==='/internal/unavailable'){mode='offline';response=json(200,status(false));soon(15000);}
                else if(url.pathname==='/internal/refresh'){soon();response=json(200,{scheduled:true});}
                else response=json(404,{error:'Not found.'});
            }else if(url.pathname.startsWith('/api/unit-tracker/browser-agent')){
                const user=await auth.identity(config,req.headers.cookie,store);
                if(!user)response=json(401,{error:'Sign in to use the tracking browser.',code:'LOGIN_REQUIRED'});
                else if(!can(user,'delivery_tracker',req.method!=='GET'))response=json(403,{error:'You do not have permission to run tracking checks.'});
                else if(url.pathname==='/api/unit-tracker/browser-agent/fedex' || url.pathname==='/api/unit-tracker/browser-agent/fedex/test'){
                    if(!user.is_admin)response=json(403,{error:'Administrator access required for FedEx settings.'});
                    else if(req.method==='GET' && !url.pathname.endsWith('/test'))response=json(200,await fedexConfig.status());
                    else if(req.method==='POST' && url.pathname.endsWith('/test'))response=json(200,await fedex.testConnection());
                    else if(req.method==='POST'){
                        if(body.length>4096)throw new AppError('FedEx settings are too large.',413);
                        let values;try{values=JSON.parse(body.toString());}catch{throw new AppError('Invalid FedEx settings.');}
                        response=json(200,await fedexConfig.save(values));
                    }else response=json(405,{error:'Method not allowed.'});
                }
                else if(url.pathname==='/api/unit-tracker/browser-agent/dpd'){
                    if(!user.is_admin)response=json(403,{error:'Administrator access required for DPD settings.'});
                    else if(req.method==='GET')response=json(200,await dpdConfig.status());
                    else if(req.method==='POST'){
                        if(body.length>4096)throw new AppError('DPD settings are too large.',413);
                        let values;try{values=JSON.parse(body.toString());}catch{throw new AppError('Invalid DPD settings.');}
                        response=json(200,await dpdConfig.save(values));
                    }else response=json(405,{error:'Method not allowed.'});
                }
                else if(req.method==='GET' && url.pathname==='/api/unit-tracker/browser-agent/status'){
                    const settings=await fedexConfig.status();response=json(200,{available:true,running:Boolean(browserAgent.running),fedex_configured:settings.configured,message:settings.configured?'FedEx uses the official API; DPD uses the local browser. Results remain temporary.':'FedEx needs production credentials in FedEx API settings. DPD uses the local browser.'});
                }
                else if(req.method==='POST' && url.pathname==='/api/unit-tracker/browser-agent/start'){
                    if(body.length>150000)throw new AppError('Select fewer parcels for one run.',413);
                    let values;try{values=JSON.parse(body.toString());}catch{throw new AppError('Invalid tracking request.');}
                    response=json(200,browserAgent.start(user.username,values || {}));
                }else{
                    const match=/^\/api\/unit-tracker\/browser-agent\/jobs\/([a-f0-9-]{36})(\/cancel)?$/.exec(url.pathname);
                    if(match && req.method==='GET' && !match[2])response=json(200,browserAgent.get(user.username,match[1],user.is_admin));
                    else if(match?.[2] && req.method==='POST')response=json(200,browserAgent.cancel(user.username,match[1],user.is_admin));
                    else response=json(404,{error:'Tracking operation not found.'});
                }
            }else if(url.pathname.startsWith('/api/local-state')){
                const user=await auth.identity(config,req.headers.cookie,store);if(!user)response=json(401,{error:'Sign in to use offline records.',code:'LOGIN_REQUIRED'});
                else if(req.method==='GET' && url.pathname==='/api/local-state'){if(url.searchParams.get('editing')==='1')editingUntil=Date.now()+10000;response=json(200,{...status(user.is_admin),is_admin:Boolean(user.is_admin)});}
                else if(!user.is_admin)response=json(403,{error:'Administrator access required.'});
                else if(req.method==='GET' && url.pathname==='/api/local-state/backup')response=new Response(JSON.stringify(store.data),{headers:{'Content-Type':'application/json','Content-Disposition':'attachment; filename="offline-recovery.json"','Cache-Control':'no-store'}});
                else if(req.method==='POST'){const values=body.length?JSON.parse(body.toString()):{};if(values.resolutions || values.adopt){if(store.data.inflight || syncing)throw new AppError('Confirm the interrupted sync before changing conflict decisions.',409);store.frozen=true;try{await store.queue;const next=structuredClone(store.data);next.resolutions=values.resolutions || {};next.batch_id=randomUUID();if(values.adopt)for(const change of store.pending())next.actors[change.collection+':'+change.record_id]={username:user.username,section:'unit_maintenance'};await store.persist(next);}finally{store.frozen=false;}}soon(0,true);response=json(200,{scheduled:true});}
            }else{
                if(!store.data.synced_at)response=json(503,{error:'The offline copy is not ready yet. Connect to Netlify once before using offline mode.'});
                else if(req.method!=='GET' && (/^\/api\/(?:cloud|admin)\//.test(url.pathname)))response=json(503,{error:'Account and cloud settings changes require the live Netlify service.'});
                else{
                    active++;const context={path:url.pathname,waitUntil:promise=>promise.catch(()=>{})};
                    try{response=await actorContext.run(context,()=>service.handle(new Request('http://127.0.0.1'+req.url,{method:req.method,headers:{...req.headers,...(req.headers.origin?{origin:'http://127.0.0.1'}:{})},...(body.length?{body}:{})}),context));}finally{active--;}
                }
            }
        }catch(error){response=json(error.status || 503,{error:error.message || 'Local offline service unavailable.'});}
        response ||=json(404,{error:'Not found.'});res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));await writeFile(portFile,JSON.stringify({port:server.address().port,pid:process.pid}));
    if(store.data.synced_at)mode='offline';soon(0);const timer=setInterval(()=>{if(mode!=='online' || Date.now()-lastPull>=interval)reconcile();},15000);timer.unref();
    return {server,store,reconcile,status,close:()=>{browserAgent.close();clearInterval(timer);if(scheduled)clearTimeout(scheduled);server.close();}};
}

if(process.argv[1] && resolve(process.argv[1])===resolve(fileURLToPath(import.meta.url))){
    const root=resolve('.'),config=JSON.parse((await readFile(join(root,'private-config','site-auth.json'),'utf8')).replace(/^\uFEFF/,''));
    const app=await startOffline({origin:process.argv[2],directory:join(root,'data','offline'),config,portFile:process.argv[3]});
    process.stdin.resume();process.stdin.on('end',()=>{app.close();process.exit(0);});
}
