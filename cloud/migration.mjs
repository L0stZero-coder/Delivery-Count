import {createHash,randomUUID} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createRequire} from 'node:module';
import {collections} from './store.mjs';
import {requireValue,now,parseJSON,AppError} from './core.mjs';
import {cleanAccount} from './accounts.mjs';
const require=createRequire(import.meta.url),yauzl=require('yauzl');
const business=collections.filter(name=>!['settings','jobs','imports','backups','accounts'].includes(name));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export function migrationStatus(state){const complete=state.get('settings','legacy-migration');return complete?{state:'complete',completed_at:complete.completed_at,records:complete.records}: {state:'not-imported'};}
export function backupList(state){return state.rows('backups').filter(row=>row.state==='ready').sort((a,b)=>b.created_at.localeCompare(a.created_at)).map(({id,created_at,records,size})=>({id,created_at,records,size}));}
async function zipEntries(buffer){
    return new Promise((resolve,reject)=>yauzl.fromBuffer(buffer,{lazyEntries:true},(error,zip)=>{
        if(error)return reject(new AppError('Choose a valid Delivery Count export ZIP.'));const entries=new Map();let total=0;
        zip.on('error',reject);zip.on('end',()=>resolve(entries));zip.on('entry',entry=>{
            if(/\/$/.test(entry.fileName)){zip.readEntry();return;}
            total+=entry.uncompressedSize;if(total>40*1024*1024 || entries.size>1000 || entry.uncompressedSize>8*1024*1024){zip.close();reject(new AppError('This migration part is too large. Use the export tool to create smaller parts.'));return;}
            zip.openReadStream(entry,(error,stream)=>{if(error){reject(error);return;}const chunks=[];stream.on('data',value=>chunks.push(value));stream.on('error',reject);stream.on('end',()=>{entries.set(entry.fileName,Buffer.concat(chunks));zip.readEntry();});});
        });zip.readEntry();
    }));
}
function validateManifest(manifest){
    requireValue(manifest?.format==='delivery-count-native-v1' && /^[a-f0-9]{64}$/.test(manifest.source_id) && Array.isArray(manifest.files) && Array.isArray(manifest.records),'Invalid Delivery Count export manifest.');
    requireValue(manifest.records.length<=500000 && manifest.files.length<=10000,'This export contains too many records.');const identities=new Set();
    for(const row of manifest.records){requireValue((business.includes(row.collection) || row.collection==='accounts') && typeof row.record_id==='string' && row.record_id.length<=200 && row.data && typeof row.data==='object' && !Array.isArray(row.data) && !('content' in row.data),'Invalid export record.');if(row.collection==='accounts'){const account=cleanAccount(row.data,'');requireValue(Number.isSafeInteger(row.data.id) && row.data.id>0 && String(row.data.id)===row.record_id && row.data.username_key===account.username_key && Number.isSafeInteger(row.data.revision) && row.data.revision>=0,'Invalid exported account identity.');requireValue(row.data.algorithm==='pbkdf2-sha256' && row.data.iterations>=100000 && row.data.iterations<=2000000 && /^[A-Za-z0-9_-]{43}$/.test(row.data.password_hash) && /^[A-Za-z0-9_-]{43}$/.test(row.data.salt),'Invalid exported account.');}const identity=row.collection+'\0'+row.record_id;requireValue(!identities.has(identity),'Duplicate export record.');identities.add(identity);}
    for(const file of manifest.files)requireValue(/^[a-f0-9]{64}$/.test(file.digest) && file.key==='files/'+file.digest && Number.isInteger(file.size) && file.size>0 && file.size<=100*1024*1024 && Array.isArray(file.parts) && file.parts.length<=100 && file.parts.every(part=>/^[a-f0-9]{64}$/.test(part.digest) && Number.isInteger(part.size) && part.size>0 && part.size<=3*1024*1024),'Invalid export file metadata.');
}
export async function migrationUpload(store,files,buffer){
    const entries=await zipEntries(buffer),raw=entries.get('manifest.json');requireValue(raw,'This ZIP is missing its migration manifest.');let manifest;try{manifest=JSON.parse(raw.toString());}catch{throw new AppError('Invalid export manifest JSON.');}validateManifest(manifest);
    const source=manifest.source_id,sessionId='migration:'+source;
    const initial=await store.write('migration-start',state=>{
        const old=state.get('settings','legacy-migration');if(old?.source_id===source)return {complete:true,records:old.records};
        requireValue(!business.some(name=>state.rows(name).length),'This Netlify database already contains records. Import is only allowed into an empty database, so existing work cannot be overwritten.',409);
        let session=state.get('imports',sessionId);if(!session){session={id:sessionId,source_id:source,manifest_sha:sha(raw),received:[],completed:[],created_at:now()};state.set('imports',sessionId,session);}requireValue(session.manifest_sha===sha(raw),'These export parts do not belong together.');return {complete:false};
    });
    if(initial.complete)return {saved:true,complete:true,records:initial.records};
    const accepted=[];
    for(const file of manifest.files)for(let index=0;index<file.parts.length;index++){
        const name='parts/'+file.digest+'/'+index,bytes=entries.get(name);if(!bytes)continue;const part=file.parts[index];requireValue(bytes.length===part.size && sha(bytes)===part.digest,'A migration file chunk failed its integrity check.');await files.set('migration/'+source+'/'+file.digest+'/'+index,bytes);accepted.push(name);
    }
    let session=await store.write('migration-part',state=>{const session=state.get('imports',sessionId);session.received=[...new Set([...session.received,...accepted])];return structuredClone(session);});
    for(const file of manifest.files){if(session.completed.includes(file.digest) || !file.parts.every((part,index)=>session.received.includes('parts/'+file.digest+'/'+index)))continue;const chunks=[];for(let index=0;index<file.parts.length;index++){const value=await files.get('migration/'+source+'/'+file.digest+'/'+index);requireValue(value,'A migration chunk is unavailable. Upload the part again.');chunks.push(value);}const bytes=Buffer.concat(chunks);requireValue(bytes.length===file.size && sha(bytes)===file.digest,'A migrated file failed its final integrity check.');await files.set(file.key,bytes);await store.write('migration-file',state=>{const current=state.get('imports',sessionId);current.completed=[...new Set([...current.completed,file.digest])];});}
    return store.write('migration-commit',state=>{
        const old=state.get('settings','legacy-migration');if(old?.source_id===source)return {saved:true,complete:true,records:old.records};
        const session=state.get('imports',sessionId),pending=manifest.files.filter(file=>!session.completed.includes(file.digest)).length;
        if(pending)return {saved:true,complete:false,pending_files:pending,uploaded_files:session.completed.length,total_files:manifest.files.length};
        requireValue(!business.some(name=>state.rows(name).length),'The destination acquired records during import. Existing work has been protected.',409);
        for(const row of manifest.records){if(row.collection==='accounts'){if(state.rows('accounts').some(account=>account.username_key===row.data.username_key))continue;const id=state.get('accounts',row.record_id)?state.next('accounts'):Number(row.record_id);state.set('accounts',id,{...row.data,id,is_admin:false});}else state.set(row.collection,row.record_id,row.data);}
        const issues=new Set(state.rows('maintenance_issues').map(row=>row.id)),units=new Set(state.rows('maintenance_units').map(row=>row.id)),products=new Set(state.rows('products').map(row=>row.id)),deliveries=new Set(state.rows('deliveries').map(row=>row.id));
        requireValue(state.rows('maintenance_issues').every(row=>units.has(row.unit)) && state.rows('maintenance_attachments').every(row=>issues.has(row.issue)) && state.rows('maintenance_unit_photos').every(row=>units.has(row.unit)) && state.rows('delivery_lines').every(row=>products.has(row.product) && deliveries.has(row.delivery)),'The export contains incomplete linked records. Import was cancelled.');
        const filesByKey=new Set(manifest.files.map(file=>file.key));requireValue([...state.rows('maintenance_attachments'),...state.rows('maintenance_unit_photos'),...state.rows('product_images')].every(row=>filesByKey.has(row.blob_key)),'An exported attachment or unit image is missing.');
        state.set('settings','legacy-migration',{source_id:source,records:manifest.records.length,completed_at:now()});session.state='complete';return {saved:true,complete:true,records:manifest.records.length};
    });
}
export async function backupNow(store,files,force=false){
    const claimed=await store.write('backup-start',state=>{const ready=backupList(state)[0];if(!force && ready && Date.now()-Date.parse(ready.created_at)<4*86400000)return null;const running=state.rows('backups').some(row=>row.state==='running' && row.lease_until>now());if(running)return null;const id=randomUUID();state.set('backups',id,{id,state:'running',created_at:now(),lease_until:new Date(Date.now()+300000).toISOString()});return id;});if(!claimed)return {saved:false,message:'The latest backup is current, or another backup is running.'};
    const snapshot=await store.read(collections,state=>({format:'delivery-count-backup-v1',created_at:now(),records:state.export().filter(row=>!['jobs','imports','backups'].includes(row.collection))}));
    const bytes=gzipSync(Buffer.from(JSON.stringify(snapshot))),key='backups/'+claimed+'.json.gz';await files.set(key,bytes);await store.write('backup-complete',state=>{const row=state.get('backups',claimed);Object.assign(row,{state:'ready',blob_key:key,size:bytes.length,records:snapshot.records.length,digest:sha(bytes),lease_until:''});});return {saved:true,backup_id:claimed};
}
