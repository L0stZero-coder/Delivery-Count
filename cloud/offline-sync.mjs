import {removeUnusedProductImages} from './files.mjs';
import {purgeStored} from './unit-tracker.mjs';
import {clean as cleanPhone} from './mobile-phones.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {collections} from './store.mjs';
import {requireValue,now,parseJSON} from './core.mjs';
import {can} from './permissions.mjs';
import {assignedToDispatch} from './maintenance.mjs';

export const writable=collections.filter(name=>!['accounts','settings','jobs','backups','maintenance_staff','maintenance_route_quotes'].includes(name));
export const snapshotCollections=collections.filter(name=>!['jobs','backups','unit_transfer_orders'].includes(name));
const identity=row=>row.collection+':'+row.record_id;
export const version=value=>createHash('sha256').update(canonical(value)).digest('hex');
function canonical(value){return value===undefined?'null':value===null || typeof value!=='object'?JSON.stringify(value):Array.isArray(value)?'['+value.map(canonical).join(',')+']':'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';}
export const snapshot=state=>({format:'delivery-offline-v1',synced_at:now(),records:state.export().filter(row=>snapshotCollections.includes(row.collection) && (row.collection!=='imports' || row.record_id.startsWith('delivery:')))});
export function changes(base,current,actors={}){
    const eligible=row=>writable.includes(row.collection) && (row.collection!=='imports' || row.record_id.startsWith('delivery:'));
    const before=new Map(base.filter(eligible).map(row=>[identity(row),row])),after=new Map(current.filter(eligible).map(row=>[identity(row),row]));
    return [...new Set([...before.keys(),...after.keys()])].filter(key=>!same(before.get(key)?.data,after.get(key)?.data)).map(key=>({collection:(after.get(key) || before.get(key)).collection,record_id:(after.get(key) || before.get(key)).record_id,before:before.get(key)?.data ?? null,after:after.get(key)?.data ?? null,actor:actors[key]}));
}
const numeric=new Set(['deliveries','products','delivery_lines','delivery_activity','delivery_activity_lines','maintenance_units','maintenance_contacts','maintenance_issues','maintenance_attachments','maintenance_route_trips','dispatch_tasks']);
function transform(collection,data,mapping){
    if(data==null)return null;data=structuredClone(data);
    const map=(name,id)=>mapping[name+':'+id] ?? id;
    const fields={delivery_lines:{delivery:'deliveries',product:'products'},delivery_activity:{delivery:'deliveries'},delivery_activity_lines:{activity:'delivery_activity',product:'products'},maintenance_issues:{unit:'maintenance_units'},maintenance_attachments:{issue:'maintenance_issues'},maintenance_unit_photos:{unit:'maintenance_units'},maintenance_route_charges:{trip:'maintenance_route_trips',issue:'maintenance_issues',unit:'maintenance_units'},maintenance_route_trip_versions:{trip:'maintenance_route_trips'},maintenance_route_trip_saves:{trip:'maintenance_route_trips'},dispatch_contacts:{contact:'maintenance_contacts'}};
    if(numeric.has(collection) && data.id!=null)data.id=map(collection,data.id);
    for(const [field,target] of Object.entries(fields[collection] || {}))if(data[field]!=null)data[field]=map(target,data[field]);
    if(collection==='maintenance_issues'){const operation=parseJSON(data.operation);if(operation?.maintenance_staff){operation.maintenance_staff=operation.maintenance_staff.map(person=>({...person,contact_id:map('maintenance_contacts',person.contact_id)}));data.operation=operation;}const ids=parseJSON(data.assignee_contact_ids,null);if(ids)data.assignee_contact_ids=ids.map(id=>id==null?null:map('maintenance_contacts',id));const trip=parseJSON(data.travel);if(trip?.legs){for(const leg of trip.legs)if(leg.charge_unit_id!=null)leg.charge_unit_id=map('maintenance_units',leg.charge_unit_id);data.travel=trip;}}
    if(collection==='imports' && data.result?.delivery_id!=null)data.result.delivery_id=map('deliveries',data.result.delivery_id);
    if(collection.startsWith('maintenance_route_') && data.payload){const walk=value=>{if(!value || typeof value!=='object')return;for(const [key,item] of Object.entries(value)){if(['unit_id','charge_unit_id','from_unit_id','to_unit_id'].includes(key) && item!=null)value[key]=map('maintenance_units',item);else if(key==='charge_units' && Array.isArray(item))value[key]=item.map(id=>id==null?null:map('maintenance_units',id));else if(key==='issue_id' && item!=null)value[key]=map('maintenance_issues',item);else if(key==='edit_trip_id' && item!=null)value[key]=map('maintenance_route_trips',item);else if(key==='issues' && Array.isArray(item))for(const issue of item){issue.id=map('maintenance_issues',issue.id);walk(issue);}else walk(item);}};const plan=parseJSON(data.payload);walk(plan);data.payload=plan;}
    return data;
}
function recordId(collection,id,data,mapping){
    if(numeric.has(collection))return String(mapping[collection+':'+id] ?? id);
    if(collection==='maintenance_unit_photos')return String(data?.unit ?? mapping['maintenance_units:'+id] ?? id);
    if(collection==='dispatch_contacts')return String(data?.contact ?? mapping['maintenance_contacts:'+id] ?? id);
    if(collection==='maintenance_route_charges')return data?data.trip+':'+data.issue:id;
    if(collection==='maintenance_route_trip_versions')return data?data.trip+':'+data.revision:id;
    return id;
}
function permitted(state,change,owner){
    const actor=change.actor;requireValue(actor && typeof actor.username==='string','This offline change needs an administrator review.',409);
    const user=actor.username===owner?{is_admin:true}:state.rows('accounts').find(row=>row.username===actor.username && row.active);
    requireValue(user && can(user,actor.section,true),'An offline author no longer has permission. Keep these changes locally for administrator review.',409);
    const section=actor.section,c=change.collection;
    requireValue(user.is_admin || (['delivery_tracker','edit_deliveries'].includes(section) && ['unit_transfer_orders','mobile_phone_entries','mobile_phone_catalog','deliveries','products','product_images','delivery_lines','delivery_activity','delivery_activity_lines','imports'].includes(c)) || section==='unit_maintenance' && (c.startsWith('maintenance_') || c==='dispatch_contacts') || section==='dispatch_tasks' && ['dispatch_tasks','maintenance_issues'].includes(c),'The offline author cannot change this section.',403);
    if(c==='unit_transfer_orders')requireValue(user.is_admin && change.after===null,'Unit Tracker reports are temporary and cannot be saved.',403);
    if(c==='imports' && change.record_id==='delivery:temporary-unit-tracker')requireValue(user.is_admin,'Administrator access required.',403);
    if(c==='imports' && change.record_id==='delivery:removed-essentials-images' || c==='product_images' && change.after===null)requireValue(user.is_admin,'Only an administrator can remove Essentials images.',403);
    if(['maintenance_units','maintenance_issues'].includes(c) && (change.after===null || (change.before?.deleted_at || null)!==(change.after?.deleted_at || null) || (change.before?.deleted_by || null)!==(change.after?.deleted_by || null)))requireValue(user.is_admin,'Only an administrator can delete or restore units.',403);
    if(!user.is_admin && section==='dispatch_tasks' && c==='maintenance_issues')requireValue(assignedToDispatch(state,change.after || change.before),'This issue is no longer assigned to Dispatch.',409);
}
function validate(state){
    for(const row of state.rows('mobile_phone_entries'))cleanPhone(row);
    for(const [table,relations] of Object.entries({delivery_lines:{delivery:'deliveries',product:'products'},delivery_activity:{delivery:'deliveries'},delivery_activity_lines:{activity:'delivery_activity',product:'products'},maintenance_issues:{unit:'maintenance_units'},maintenance_attachments:{issue:'maintenance_issues'},maintenance_unit_photos:{unit:'maintenance_units'},maintenance_route_charges:{trip:'maintenance_route_trips',issue:'maintenance_issues',unit:'maintenance_units'},maintenance_route_trip_versions:{trip:'maintenance_route_trips'},maintenance_route_trip_saves:{trip:'maintenance_route_trips'}}))for(const row of state.rows(table))for(const [field,target] of Object.entries(relations))requireValue(row[field]==null || state.get(target,row[field]),'Linked offline records need review before syncing.',409);
    for(const [table,fields] of [['maintenance_units',['unit_key']],['maintenance_contacts',['role','name_key']],['products',['name_key','model_key','colour_key']]]){const seen=new Set();for(const row of state.rows(table)){const key=fields.map(field=>row[field]).join('\0');requireValue(!seen.has(key),'A matching '+table.replaceAll('_',' ')+' record already exists. Review it before syncing.',409);seen.add(key);}}
    for(const row of state.rows('maintenance_issues')){requireValue(['open','postponed','solved'].includes(row.status),'Invalid offline issue status.');for(const field of ['cost_pence','parts_cost_pence'])requireValue(row[field]==null || Number.isSafeInteger(row[field]) && row[field]>=0,'Invalid offline charge.');}
    for(const row of state.rows('maintenance_route_charges')){requireValue(Number.isSafeInteger(row.cost_pence) && row.cost_pence>=0,'Invalid offline trip charge.');const trip=state.get('maintenance_route_trips',row.trip),plan=parseJSON(trip.payload,trip.plan),stop=[plan.start,...plan.stops][row.stop_index],allocation=stop?.allocations?.find(item=>item.issue_id===row.issue);requireValue(allocation && allocation.cost_pence===row.cost_pence,'Trip charge allocation does not match its saved trip.',409);}
}
export async function applyChanges(store,files,input,owner){
    requireValue(input?.format==='delivery-offline-changes-v1' && /^[a-f0-9-]{36}$/.test(input.id) && Array.isArray(input.changes) && input.changes.length<=100000,'Invalid offline change package.');
    const hash=version(input),seen=new Set();
    for(const change of input.changes){requireValue(writable.includes(change.collection) && typeof change.record_id==='string' && change.record_id.length<=200 && (change.collection!=='imports' || change.record_id.startsWith('delivery:')) && !seen.has(identity(change)),'Invalid or duplicate offline record.');seen.add(identity(change));for(const value of [change.before,change.after]){requireValue(value==null || typeof value==='object' && !Array.isArray(value) && !('content' in value),'Invalid offline record contents.');if(value && numeric.has(change.collection))requireValue(Number.isSafeInteger(value.id) && value.id>0 && String(value.id)===change.record_id,'Invalid offline numeric identity.');}
        if(['maintenance_attachments','maintenance_unit_photos','product_images'].includes(change.collection) && change.after){const row=change.after;requireValue(/^[a-f0-9]{64}$/.test(row.digest) && row.blob_key==='files/'+row.digest,'Invalid offline file reference.');const content=await files.get(row.blob_key);requireValue(content && createHash('sha256').update(content).digest('hex')===row.digest,'An offline attachment has not finished uploading.',409);}}
    const outcome=await store.write('offline-sync',state=>{
        const receipt=state.get('imports','offline-sync:'+input.id);if(receipt){requireValue(receipt.hash===hash,'This sync identifier was already used.',409);return receipt.result;}
        const conflicts=[],mapping={},skip=new Set(),replaceDuplicate=new Set();
        for(const change of input.changes){permitted(state,change,owner);const current=state.get(change.collection,change.record_id) ?? null;
            if((change.before!==null || ['unit_transfer_orders','product_images','mobile_phone_entries','mobile_phone_catalog'].includes(change.collection) && current!==null) && !same(current,change.before) && !same(current,change.after)){
                const decision=input.resolutions?.[identity(change)];if(decision?.version===version(current) && ['cloud','offline'].includes(decision.choice)){if(decision.choice==='cloud')skip.add(identity(change));}
                else conflicts.push({key:identity(change),collection:change.collection,id:change.record_id,cloud:current,offline:change.after,version:version(current)});
            }
        }
        if(conflicts.length)return {saved:false,conflicts};
        // Allocate fresh cloud IDs, then rewrite every foreign key as one transaction.
        for(const change of input.changes)if(change.before===null && change.after && numeric.has(change.collection)){
            let duplicate;const row=change.after;
            if(row.request_id)duplicate=state.rows(change.collection).find(item=>item.request_id===row.request_id);
            if(change.collection==='products')duplicate=state.rows('products').find(item=>['name_key','model_key','colour_key'].every(field=>item[field]===row[field]));
            if(change.collection==='maintenance_units')duplicate=state.rows(change.collection).find(item=>item.unit_key===row.unit_key);
            if(change.collection==='maintenance_contacts')duplicate=state.rows(change.collection).find(item=>item.role===row.role && item.name_key===row.name_key);
            if(duplicate){mapping[identity(change)]=duplicate.id;const comparable=value=>Object.fromEntries(Object.entries(value).filter(([key])=>!['id','revision','created_at','request_id','quote_id'].includes(key)).map(([key,value])=>[key,key==='details'?parseJSON(value,{}):value]));if(change.collection!=='products' && !same(comparable(duplicate),comparable(row))){const decision=input.resolutions?.[identity(change)];if(decision?.version===version(duplicate) && decision.choice==='offline')replaceDuplicate.add(identity(change));else if(decision?.version===version(duplicate) && decision.choice==='cloud')skip.add(identity(change));else conflicts.push({key:identity(change),collection:change.collection,id:change.record_id,cloud:duplicate,offline:row,version:version(duplicate)});}else skip.add(identity(change));}else mapping[identity(change)]=state.next(change.collection);
        }
        if(conflicts.length)return {saved:false,conflicts};
        for(const change of input.changes){if(skip.has(identity(change)))continue;const after=transform(change.collection,change.after,mapping),before=transform(change.collection,change.before,mapping),id=recordId(change.collection,change.record_id,after || before,mapping);if(after){const current=state.get(change.collection,id);if(same(current,after))continue;if((change.before!==null || replaceDuplicate.has(identity(change))) && current?.revision!=null && !same(current,change.before))after.revision=Math.max(current.revision,after.revision || 0)+1;state.set(change.collection,id,after);}else state.remove(change.collection,id);}
        if(state.get('imports','delivery:temporary-unit-tracker')?.enabled)purgeStored(state);
        validate(state);
        const result={saved:true,changes:input.changes.length,mapping};state.set('imports','offline-sync:'+input.id,{id:input.id,hash,result,created_at:now()});return result;
    });
    if(outcome.saved){const receipt=await store.read(['imports'],state=>state.get('imports','delivery:removed-essentials-images'));if(receipt?.keys)await removeUnusedProductImages(store,files,receipt.keys);}
    return outcome;
}
