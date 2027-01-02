import {createHash} from 'node:crypto';
import {AppError,requireValue,text,uuid,now,parseJSON} from './core.mjs';
import {PostgresStore,Files,collections} from './store.mjs';
import * as deliveries from './deliveries.mjs';
import {wholesaleSources,planWholesaleMatches,applyWholesaleMatches} from './wholesale-recovery.mjs';
import * as mobilePhones from './mobile-phones.mjs';
import * as unitTracker from './unit-tracker.mjs';
import * as maintenance from './maintenance.mjs';
import * as dispatch from './dispatch.mjs';
import * as routes from './routes.mjs';
import {Routing,settings,fuelSettings,saveTravelSettings,routingConfiguration,routingStatus} from './travel.mjs';
import {readWorkbook} from './spreadsheets.mjs';
import {inspectFile,saveAttachment,savePhoto,fileResponse,removeUnusedProductImages} from './files.mjs';
import {Jobs} from './jobs.mjs';
import {migrationUpload,migrationStatus,backupNow,backupList} from './migration.mjs';
import {can,apiSections} from './permissions.mjs';
import {snapshot,snapshotCollections,applyChanges} from './offline-sync.mjs';
import {gunzipSync} from 'node:zlib';

export const json=(status,data)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const maintenanceCollections=['maintenance_kiosk_types','maintenance_units','maintenance_contacts','maintenance_issues','maintenance_attachments','maintenance_unit_photos','maintenance_route_trips','maintenance_route_charges','maintenance_fuel','maintenance_mileage','dispatch_contacts'];
const deliveryCollections=['deliveries','products','delivery_lines','delivery_activity','delivery_activity_lines'];
const dispatchCollections=[...maintenanceCollections,'dispatch_tasks'];
export class Service {
    constructor(options={}){this.options=options;this.files=options.files || new Files();this.inflight=new Set();}
    get store(){return this.database ||= this.options.store || new PostgresStore();}
    get jobs(){return this.jobRunner ||= new Jobs(this.store,(job,progress)=>this.execute(job,progress));}
    async routing(){if(this.options.routing)return this.options.routing;const config=await this.store.read(['settings'],routingConfiguration);const identity=createHash('sha256').update(JSON.stringify(config)).digest('hex');if(this.routingIdentity!==identity){this.routingIdentity=identity;this.routingClient=new Routing(config);}return this.routingClient;}
    async body(request,limit=100000){requireValue((request.headers.get('content-type') || '').split(';')[0]==='application/json','Expected JSON.',415);const bytes=await this.bytes(request,limit);let value;try{value=JSON.parse(bytes.toString());}catch{throw new AppError('Invalid JSON request.');}requireValue(value && typeof value==='object' && !Array.isArray(value),'Invalid request details.');return value;}
    async bytes(request,limit=100*1024*1024){const reader=request.body?.getReader();requireValue(reader,'Upload a non-empty file.');const chunks=[];let length=0;for(;;){const {value,done}=await reader.read();if(done)break;length+=value.length;if(length>limit){await reader.cancel();throw new AppError('The upload is too large.',413);}chunks.push(Buffer.from(value));}requireValue(length,'Upload a non-empty file.');return Buffer.concat(chunks,length);}
    async execute(job,progress){
        if(job.kind==='route'){const routing=await this.routing(),plan=await routes.calculateRoute(job.input,routing,progress);return this.store.write('route-quote',state=>({plan:routes.storeQuote(state,plan)}));}
        if(job.kind==='travel'){await progress('Calculating van-compatible driving distances…');return {travel:await (await this.routing()).estimate(job.input)};}
        if(job.kind==='delivery-import'){
            await progress('Reading Sheet 1…');const bytes=await this.source(job.input),items=await readWorkbook(bytes,job.input.extension),query=new URLSearchParams(job.input.query);
            await progress('Saving delivery records…');return this.store.write('import-delivery',state=>{const receipt=job.request_id?state.get('imports','delivery:'+job.request_id):null;if(receipt?.result)return receipt.result;const result=deliveries.saveDelivery(state,items,query,job.input.replaceId);if(job.request_id)state.set('imports','delivery:'+job.request_id,{id:'delivery:'+job.request_id,result});return result;});
        }
        if(job.kind==='binary-upload'){await progress('Checking and saving the file…');return this.binary(job.input.target,new URLSearchParams(job.input.query),await this.source(job.input));}
        if(job.kind==='migration'){await progress('Checking and importing this migration part…');return migrationUpload(this.store,this.files,await this.source(job.input));}
        throw new AppError('Unknown operation.');
    }
    async source(input){if(input.parts){const chunks=[];for(const part of input.parts){const value=await this.files.get(part);requireValue(value,'A file chunk is missing. Upload the file again.');chunks.push(value);}return Buffer.concat(chunks);}const value=await this.files.get(input.blob_key);requireValue(value,'The uploaded file is unavailable.');return value;}
    checkUpload(upload,context){if(!this.options.auth)return;const user=context.appUser;requireValue(user && (user.is_admin || upload.owner===user.username) && apiSections(new URL(upload.target,'https://local.invalid').pathname,'POST').some(section=>can(user,section,true)),'You do not have permission for this upload.',403);}
    async binary(path,query,bytes){
        let match=/^\/api\/maintenance\/issues\/(\d+)\/attachments$/.exec(path);
        const photo=/^\/api\/maintenance\/units\/(\d+)\/photo$/.exec(path);requireValue(match || photo,'Upload endpoint not found.',404);
        const file=inspectFile(bytes,query.get('name'),Boolean(photo));await this.files.set(file.blob_key,bytes);
        return this.store.write(photo?'unit-photo':'issue-attachment',state=>{if(photo)savePhoto(state,Number(photo[1]),Number(query.get('revision')),file);else saveAttachment(state,Number(match[1]),query.get('kind') || 'document',file);return {saved:true};});
    }
    async handle(request,context={}){
        const url=new URL(request.url),path=url.pathname,query=url.searchParams,method=request.method;
        if(path==='/healthz')return json(200,{status:'ok',mode:'netlify-native'});
        if(path!=='/api' && !path.startsWith('/api/'))return json(404,{error:'Page not found.'});
        if(!this.options.local && !context.user && !(process.env.DELIVERY_ACCESS_MODE==='app-login' && this.options.auth))return json(401,{error:'Sign in to this private Netlify project to access its records.'});
        if(method!=='GET' && (request.headers.get('Sec-Fetch-Site')==='cross-site' || request.headers.get('Origin') && request.headers.get('Origin')!==url.origin))return json(403,{error:'Open this form on the application website before saving.'});
        try{
            if(this.options.auth){const response=await this.options.auth.intercept(request,context,this.store);if(response)return response;}
            if(path==='/api/maintenance/issues/deleted' || /^\/api\/maintenance\/issues\/\d+\/(delete|restore)$/.test(path) || path==='/api/maintenance/units/deleted' || /^\/api\/maintenance\/units\/\d+\/(delete|restore)$/.test(path))requireValue(context.appUser?.is_admin,'Only an administrator can delete or restore units.',403);
            if(path==='/api/essentials/remove-images' && method==='POST'){requireValue(context.appUser?.is_admin,'Administrator access required.',403);const receipt=await this.store.write('remove-essentials-images',state=>{const old=state.get('imports','delivery:removed-essentials-images') || {keys:[],count:0};const rows=state.rows('product_images');const result={id:'delivery:removed-essentials-images',keys:[...new Set([...old.keys,...rows.map(row=>row.blob_key)])],count:old.count+rows.length};for(const row of state.export().filter(row=>row.collection==='product_images'))state.remove('product_images',row.record_id);state.set('imports',result.id,result);return result;});await removeUnusedProductImages(this.store,this.files,receipt.keys);return json(200,{saved:true,removed_images:receipt.count});}
            if(path.startsWith('/api/essentials'))return json(404,{error:'Essential items has been removed.'});
            if(path==='/api/unit-tracker/clear-stored' && method==='POST'){requireValue(context.appUser?.is_admin,'Administrator access required.',403);const cleaned=await this.store.write('clear-stored-transfers',state=>{const count=unitTracker.purgeStored(state);state.set('imports','delivery:temporary-unit-tracker',{id:'delivery:temporary-unit-tracker',enabled:true});return {saved:true,removed:count};});return json(200,cleaned);}
            if(path.startsWith('/api/unit-tracker/') && method!=='GET')return json(410,{error:'Unit Tracker files are temporary and must be processed in the browser tab.'});
            let result,match;
            if(method==='GET'){
                if(path==='/api/maintenance/issues/deleted')return json(200,{issues:await this.store.read(maintenanceCollections,maintenance.deletedIssues)});
                if(path==='/api/maintenance/units/deleted')return json(200,{units:await this.store.read(maintenanceCollections,maintenance.deletedUnits)});
                if(path==='/api/status')result=await this.store.read(['settings'],()=>({status:'ok',mode:'netlify-native'}));
                else if(path==='/api/cloud/offline/snapshot')result=await this.store.read(snapshotCollections,state=>{const result=snapshot(state),routing=routingConfiguration(state);if(routing.openrouteservice_api_key){result.records=result.records.filter(row=>!(row.collection==='settings' && row.record_id==='routing'));result.records.push({collection:'settings',record_id:'routing',data:routing});}return result;});
                else if((match=/^\/api\/cloud\/offline\/files\/([a-f0-9]{64})$/.exec(path))){const bytes=await this.files.get('files/'+match[1]);requireValue(bytes,'File not found.',404);return new Response(bytes,{headers:{'Content-Type':'application/octet-stream','Cache-Control':'no-store'}});}
                else if(path==='/api/history')result=await this.store.read(deliveryCollections,state=>deliveries.history(state,query));
                else if(path==='/api/unit-tracker/browser-agent/status')result={available:false,message:'Browser tracking runs on the local server PC. Open the local application to run checks.'};
                else if(path==='/api/unit-tracker')result={orders:[],temporary:true};
                else if(path==='/api/unit-tracker/units')result=await this.store.read(['maintenance_units'],state=>({units:unitTracker.unitDirectory(state)}));
                else if(path==='/api/mobile-phones')result=await this.store.read(['mobile_phone_entries','mobile_phone_catalog'],mobilePhones.read);
                else if(path==='/api/deliveries')result=await this.store.read(deliveryCollections,state=>deliveries.deliveryList(state,query));
                else if(path==='/api/activity')result=await this.store.read(deliveryCollections,deliveries.activities);
                else if(path==='/api/maintenance')result=await this.store.read(maintenanceCollections,state=>({units:maintenance.readUnits(state),contacts:maintenance.readContacts(state),unit_fields:maintenance.unitFields,kiosk_types:maintenance.kioskTypes(state),fuel_settings:fuelSettings(state),travel_settings:settings(state)}));
                else if(path==='/api/dispatch')result=await this.store.read(dispatchCollections,dispatch.dispatchRead);
                else if(path==='/api/dispatch/summary')result=await this.store.read(['maintenance_units','maintenance_contacts','maintenance_issues','dispatch_contacts','dispatch_tasks'],dispatch.dispatchSummary);
                else if(path==='/api/maintenance/routes')result=await this.store.read(['maintenance_route_trips'],state=>({trips:routes.trips(state)}));
                else if((match=/^\/api\/maintenance\/routes\/(\d+)$/.exec(path)))result=await this.store.read(['maintenance_route_trips'],state=>{const trip=routes.trip(state,Number(match[1]));requireValue(trip,'Trip not found.',404);return {trip};});
                else if((match=/^\/api\/(?:maintenance\/routes\/jobs|jobs)\/([a-f0-9-]{36})$/.exec(path)))result=await this.jobs.read(match[1],context);
                else if((match=/^\/api\/maintenance\/(attachments\/(\d+)|units\/(\d+)\/photo)$/.exec(path))){const photo=Boolean(match[3]),file=await this.store.read([photo?'maintenance_unit_photos':'maintenance_attachments'],state=>state.get(photo?'maintenance_unit_photos':'maintenance_attachments',Number(match[3] || match[2])));requireValue(file,'File not found.',404);if(this.options.auth && !can(context.appUser,'unit_maintenance')){requireValue(!photo && can(context.appUser,'dispatch_tasks') && await this.store.read(['maintenance_units','maintenance_issues','maintenance_contacts','dispatch_contacts'],state=>{const issue=state.get('maintenance_issues',file.issue);return issue && maintenance.assignedToDispatch(state,issue);}),'You do not have permission to view this attachment.',403);}return fileResponse(file,await this.files.get(file.blob_key),request,photo || query.get('preview')==='1');}
                else if(path==='/api/cloud/settings')result=await this.store.read(['settings','backups','imports'],state=>({mode:'netlify-native',...routingStatus(state),backups:backupList(state),migration:migrationStatus(state)}));
                else if((match=/^\/api\/cloud\/backups\/([a-f0-9-]+)$/.exec(path))){const backup=await this.store.read(['backups'],state=>state.get('backups',match[1]));requireValue(backup,'Backup not found.',404);return new Response(await this.files.get(backup.blob_key),{headers:{'Content-Type':'application/gzip','Content-Disposition':'attachment; filename="delivery-backup-'+backup.id+'.json.gz"','Cache-Control':'no-store'}});}
                else throw new AppError('API endpoint not found.',404);
            }else if(method==='POST'){
                if(path==='/api/cloud/offline/sync'){
                    const values=await this.body(request,4*1024*1024);let input;try{input=JSON.parse(gunzipSync(Buffer.from(values.payload,'base64'),{maxOutputLength:30*1024*1024}).toString());}catch{throw new AppError('Invalid offline sync package.');}
                    const owner=(await this.options.auth.configuration()).username;result=await applyChanges(this.store,this.files,input,owner);
                }else if((match=/^\/api\/cloud\/offline\/files\/([a-f0-9]{64})\/(\d+)$/.exec(path))){const index=Number(match[2]);requireValue(index<34,'Too many offline file parts.');const bytes=await this.bytes(request,3*1024*1024);await this.files.set('offline-parts/'+match[1]+'/'+index,bytes);result={saved:true};
                }else if((match=/^\/api\/cloud\/offline\/files\/([a-f0-9]{64})\/complete$/.exec(path))){const values=await this.body(request);requireValue(Number.isInteger(values.parts) && values.parts>=1 && values.parts<=34,'Invalid offline file parts.');const chunks=[];for(let i=0;i<values.parts;i++){const part=await this.files.get('offline-parts/'+match[1]+'/'+i);requireValue(part,'An offline file part is missing.');chunks.push(part);}const bytes=Buffer.concat(chunks);requireValue(createHash('sha256').update(bytes).digest('hex')===match[1],'Offline file checksum did not match.');const file=inspectFile(bytes,values.name,Boolean(values.photo));await this.files.set(file.blob_key,bytes);result={saved:true};
                }else if(path==='/api/uploads/start'){
                    const value=await this.body(request);requireValue(/^\/api\/(deliveries(?:\/\d+\/replace)?|maintenance\/(?:issues\/\d+\/attachments|units\/\d+\/photo))$/.test(new URL(value.target,'https://local.invalid').pathname) && !String(value.target).startsWith('//'),'Choose a valid upload target.');requireValue(Number.isInteger(value.size) && value.size>0 && value.size<=100*1024*1024,'Choose a file up to 100 MB.');
                    const id=crypto.randomUUID(),upload={id,target:value.target,size:value.size,parts:[],created_at:now(),request_id:value.request_id || id,owner:context.appUser?.username};this.checkUpload(upload,context);await this.store.write('start-upload',state=>state.set('imports','upload:'+id,upload));result={upload_id:id};
                }else if((match=/^\/api\/uploads\/([a-f0-9-]{36})\/(\d+)$/.exec(path))){
                    const index=Number(match[2]),id=match[1],upload=await this.store.read(['imports'],state=>state.get('imports','upload:'+id));requireValue(upload,'Upload session not found.',404);this.checkUpload(upload,context);const bytes=await this.bytes(request,4*1024*1024);requireValue(index<40,'Too many upload chunks.');const hash=createHash('sha256').update(bytes).digest('hex'),blobKey='uploads/'+id+'/'+index+'/'+hash;await this.files.set(blobKey,bytes);await this.store.write('upload-chunk',state=>{state.get('imports','upload:'+id).parts[index]={key:blobKey,size:bytes.length};});result={saved:true};
                }else if((match=/^\/api\/uploads\/([a-f0-9-]{36})\/complete$/.exec(path))){
                    const upload=await this.store.read(['imports'],state=>state.get('imports','upload:'+match[1]));requireValue(upload && upload.parts.length && Array.from(upload.parts).every(Boolean) && upload.parts.reduce((sum,part)=>sum+part.size,0)===upload.size,'The file upload is incomplete.');const target=new URL(upload.target,'https://local.invalid'),replace=/^\/api\/deliveries\/(\d+)\/replace$/.exec(target.pathname),delivery=target.pathname==='/api/deliveries' || replace;
                    this.checkUpload(upload,context);const job=await this.jobs.create(delivery?'delivery-import':'binary-upload',{parts:upload.parts.map(part=>part.key),target:target.pathname,query:target.search,extension:target.searchParams.get('extension')?.toLowerCase(),replaceId:replace?Number(replace[1]):null},context,upload.request_id);return json(202,{job_id:job,poll_url:'/api/jobs/'+job,auto_wait:true});
                }else if(path==='/api/deliveries' || /^\/api\/deliveries\/\d+\/replace$/.test(path)){
                    const bytes=await this.bytes(request),id=crypto.randomUUID(),blobKey='workbooks/'+id;await this.files.set(blobKey,bytes);const replace=/^\/api\/deliveries\/(\d+)\/replace$/.exec(path),job=await this.jobs.create('delivery-import',{blob_key:blobKey,query:url.search,extension:query.get('extension')?.toLowerCase(),replaceId:replace?Number(replace[1]):null},context,query.get('request_id') || request.headers.get('Idempotency-Key'));return json(202,{job_id:job,poll_url:'/api/jobs/'+job,auto_wait:true});
                }else if(/^\/api\/maintenance\/(issues\/\d+\/attachments|units\/\d+\/photo)$/.test(path))result=await this.binary(path,query,await this.bytes(request));
                else if(path==='/api/deliveries/wholesale/match'){
                    requireValue(context.appUser?.is_admin,'Administrator access required.',403);const values=await this.body(request);
                    requireValue(values.apply==null || typeof values.apply==='boolean','Choose preview or apply.');
                    const options={match_colour:values.match_colour ?? true};requireValue(typeof options.match_colour==='boolean','Choose whether to match colour.');
                    const sourceState=await this.store.read([...deliveryCollections,'jobs'],state=>state);
                    const sources=await wholesaleSources(sourceState,async job=>readWorkbook(await this.source(job.input),job.input.extension));
                    result=values.apply?await this.store.write('match-missing-wholesale',state=>applyWholesaleMatches(state,planWholesaleMatches(state,sources,options),values.signature)):await this.store.read(deliveryCollections,state=>planWholesaleMatches(state,sources,options));
                }
                else if((match=/^\/api\/deliveries\/(\d+)\/wholesale\/source$/.exec(path))){requireValue(context.appUser?.is_admin,'Administrator access required.',403);const items=await readWorkbook(await this.bytes(request),query.get('extension'));result=await this.store.write('recover-wholesale-source',state=>deliveries.recoverWholesale(state,Number(match[1]),items));}
                else if((match=/^\/api\/deliveries\/(\d+)\/wholesale\/recover$/.exec(path))){requireValue(context.appUser?.is_admin,'Administrator access required.',403);const id=Number(match[1]),values=await this.body(request),job=await this.store.read(['jobs'],state=>state.rows('jobs').filter(job=>job.kind==='delivery-import' && job.state==='ready' && job.result?.delivery_id===id).sort((a,b)=>b.created_at.localeCompare(a.created_at))[0]);requireValue(job && job.id===values.job_id,'Choose the latest saved upload for this delivery.',409);const items=await readWorkbook(await this.source(job.input),job.input.extension);result=await this.store.write('recover-wholesale',state=>deliveries.recoverWholesale(state,id,items));}
                else if(path==='/api/maintenance/routes/plan'){const values=await this.body(request),prepared=await this.store.read(maintenanceCollections,state=>routes.prepareRoute(state,values)),id=await this.jobs.create('route',prepared,context);return json(202,{job_id:id});}
                else if(path==='/api/maintenance/travel/estimate'){const values=await this.body(request),id=await this.jobs.create('travel',values,context);return json(202,{job_id:id,poll_url:'/api/jobs/'+id,auto_wait:true});}
                else if(path==='/api/cloud/migrate'){const bytes=await this.bytes(request,4*1024*1024),blobKey='migration-uploads/'+crypto.randomUUID();await this.files.set(blobKey,bytes);const id=await this.jobs.create('migration',{blob_key:blobKey},context);return json(202,{job_id:id,poll_url:'/api/jobs/'+id,auto_wait:true});}
                else if(path==='/api/cloud/backup')result=await backupNow(this.store,this.files,true);
                else {
                    const values=await this.body(request,path.startsWith('/api/mobile-phones')?1000000:100000);
                    result=await this.store.write(path,state=>{
                        let match;
                        if((match=/^\/api\/maintenance\/issues\/(\d+)\/(delete|restore)$/.exec(path)))return {saved:maintenance.setIssueDeleted(state,Number(match[1]),values,match[2]==='delete',context.appUser)};
                        if((match=/^\/api\/deliveries\/(\d+)\/delete$/.exec(path)))return deliveries.deleteDelivery(state,Number(match[1]),values);
                        if((match=/^\/api\/deliveries\/(\d+)\/(edit|status)$/.exec(path)))return match[2]==='edit'?deliveries.editDelivery(state,Number(match[1]),values):deliveries.changeDeliveryStatus(state,Number(match[1]),values);
                        if((match=/^\/api\/activity\/(\d+)\/undo$/.exec(path)))return deliveries.undoActivity(state,Number(match[1]));
                        if(path==='/api/mobile-phones')return mobilePhones.add(state,values,context.appUser);
                        if(path==='/api/mobile-phones/clear')return mobilePhones.clearQueue(state,values,context.appUser);
                        if(path==='/api/mobile-phones/catalog')return mobilePhones.saveCatalog(state,values,context.appUser);
                        if((match=/^\/api\/mobile-phones\/(\d{15})(\/remove)?$/.exec(path)))return mobilePhones.update(state,match[1],values,context.appUser,Boolean(match[2]));
                        if(path==='/api/maintenance/kiosk-types')return maintenance.addKioskType(state,values);
                        if(path==='/api/maintenance/units')return {unit_id:maintenance.saveUnit(state,null,values)};
                        if((match=/^\/api\/maintenance\/units\/(\d+)\/(delete|restore)$/.exec(path)))return {saved:maintenance.setUnitDeleted(state,Number(match[1]),values,match[2]==='delete',context.appUser)};
                        if((match=/^\/api\/maintenance\/units\/(\d+)\/edit$/.exec(path)))return {saved:maintenance.saveUnit(state,Number(match[1]),values)};
                        if((match=/^\/api\/maintenance\/units\/(\d+)\/issues(?:\/(\d+))?$/.exec(path)))return {saved:true,issue_id:maintenance.saveIssue(state,Number(match[1]),match[2]?Number(match[2]):null,values)};
                        if((match=/^\/api\/maintenance\/issues\/(\d+)\/status$/.exec(path)))return {saved:maintenance.updateIssueStatus(state,Number(match[1]),values)};
                        if((match=/^\/api\/maintenance\/contacts(?:\/(\d+))?(?:\/(status))?$/.exec(path)))return match[2]?{saved:maintenance.setContactActive(state,Number(match[1]),values)}:{contact_id:maintenance.saveContact(state,match[1]?Number(match[1]):null,values)};
                        if((match=/^\/api\/maintenance\/travel\/(fuel|rate)$/.exec(path)))return saveTravelSettings(state,match[1],values);
                        if(path==='/api/maintenance/routes/save')return {trip_id:routes.saveTrip(state,values)};
                        if((match=/^\/api\/maintenance\/routes\/(\d+)\/(edit|reverse)$/.exec(path)))return match[2]==='edit'?{plan:routes.editQuote(state,Number(match[1]),values.revision)}:{saved:routes.reverseTrip(state,Number(match[1]),values)};
                        if((match=/^\/api\/dispatch\/tasks(?:\/(\d+))?$/.exec(path)))return dispatch.saveTask(state,match[1]?Number(match[1]):null,values);
                        if((match=/^\/api\/dispatch\/issues\/(\d+)\/status$/.exec(path)))return dispatch.updateDispatchIssue(state,Number(match[1]),values);
                        if(path==='/api/cloud/settings/routing'){const apiKey=text(values.api_key);requireValue(apiKey && apiKey.length<=500,'Enter the routing API key.');state.set('settings','routing',{...(state.get('settings','routing') || {}),openrouteservice_api_key:apiKey,base_postcode:'TW5 9PR',vehicle:{height_m:3.25,loaded_weight_kg:4700},saved_at:now()});return {saved:true};}
                        throw new AppError('API endpoint not found.',404);
                    });
                }
            }else throw new AppError('Method not allowed.',405);
            return json(200,result);
        }catch(error){if(error instanceof AppError)return json(error.status,{error:error.message});console.error('Delivery API failed:',error.name);return json(503,{error:'The Netlify data service is temporarily unavailable. Try again. If you were saving, check the records before retrying.'});}
    }
}
