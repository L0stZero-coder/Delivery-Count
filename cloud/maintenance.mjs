import UnitOperations from '../unit-record-core.js';
import {requireValue,key,label,text,uuid,now,today,validDate,moneyPence,positiveInt,parseJSON,safeTotal,checkRevision,clone} from './core.mjs';
import {normalizeTravel,tripCost} from './travel.mjs';
export const unitFields=['Units number','Unit in-charge','Manager','GM','Issue','Who can do it','When','postponded','TG/PRTNR','Address line 1','Town / City','County','Post code','Country','Kiosk type','Virtual view link','Unit name'];
export function kioskTypes(state){const names=new Map();for(const name of [...state.rows('maintenance_units').filter(unit=>!unit.deleted_at).map(unit=>parseJSON(unit.details,{})['Kiosk type']),...state.rows('maintenance_kiosk_types').map(row=>row.name)]){if(typeof name!=='string'||!label(name))continue;const canonical=label(name);if(!names.has(key(canonical)))names.set(key(canonical),canonical);}return [...names.values()].sort((a,b)=>a.localeCompare(b,'en',{numeric:true,sensitivity:'base'}));}
export function addKioskType(state,values){const name=label(values.name);requireValue(name&&name.length<=500,'Enter a kiosk type under 500 characters.');const existing=kioskTypes(state).find(value=>key(value)===key(name));if(existing)return {name:existing,kiosk_types:kioskTypes(state)};state.set('maintenance_kiosk_types',key(name),{id:key(name),name});return {name,kiosk_types:kioskTypes(state)};}
const roleField={manager:'Manager',gm:'GM'};
export const issueNames=issue=>parseJSON(issue?.assignees,null) ?? (issue?.assigned_to?[issue.assigned_to]:[]);
export const issueIds=issue=>parseJSON(issue?.assignee_contact_ids,null) ?? issueNames(issue).map(()=>null);
export const isDispatchName=name=>['dispatch','musawer stanikzai','dispatch & musawer stanikzai','musawer stanikzai & dispatch'].includes(key(name));
export function dispatchIds(state){return new Set([...state.rows('dispatch_contacts').map(row=>row.contact),...state.rows('maintenance_contacts').filter(row=>isDispatchName(row.name)).map(row=>row.id)]);}
export function assignedToDispatch(state,issue){if(issue.deleted_at || state.get('maintenance_units',issue.unit)?.deleted_at)return false;const ids=dispatchIds(state);return issueIds(issue).some(id=>ids.has(id)) || issueNames(issue).some(isDispatchName);}
function resolveAssignees(state,names,ids,previous={}){
    requireValue(Array.isArray(names) && names.length<=20 && names.every(name=>typeof name==='string' && label(name) && name.length<=200),'Assign up to 20 named contacts from M/GM.');
    names=names.map(label);const oldIds=issueIds(previous),oldNames=issueNames(previous),legacy=new Set(oldNames.filter((name,i)=>oldIds[i]==null).map(key));
    const contacts=new Map(state.rows('maintenance_contacts').map(contact=>[contact.id,contact]));
    if(ids==null)ids=names.map(name=>{const matches=[...contacts.values()].filter(contact=>contact.active && key(contact.name)===key(name));if(matches.length===1)return matches[0].id;requireValue(legacy.has(key(name)),'Choose each assignee from the M/GM list.');return null;});
    requireValue(Array.isArray(ids) && ids.length===names.length && ids.every(id=>id==null || (Number.isInteger(id) && id>0)),'Choose valid M/GM contacts.');
    const result=[],seen=new Set();
    names.forEach((name,index)=>{const id=ids[index];if(id==null)requireValue(legacy.has(key(name)),'Choose each new assignee from the M/GM list.');else {const person=contacts.get(id);requireValue(person && (person.active || oldIds.includes(id)),'This M/GM contact is unavailable.');name=person.name;}const identity=id==null?'name:'+key(name):'id:'+id;if(!seen.has(identity)){seen.add(identity);result.push({name,id});}});
    return {assignees:result.map(person=>person.name),assignee_contact_ids:result.map(person=>person.id),assigned_to:result.map(person=>person.name).join('; ')};
}
function syncContacts(state,details){
    for(const [role,field] of Object.entries(roleField)){const name=details[field];if(!name)continue;let contact=state.rows('maintenance_contacts').find(row=>row.role===role && row.name_key===key(name));requireValue(!contact || contact.active,'This contact was removed. Choose an active contact.');if(!contact)contact=state.insert('maintenance_contacts',{name:label(name),name_key:key(name),role,phone:'',active:1,revision:0});details[field]=contact.name;}
}
export function readContacts(state){return state.rows('maintenance_contacts').sort((a,b)=>key(a.name).localeCompare(key(b.name)) || a.id-b.id).map(contact=>({...contact,unit_ids:roleField[contact.role]?state.rows('maintenance_units').filter(unit=>key(parseJSON(unit.details,{})[roleField[contact.role]])===contact.name_key).map(unit=>unit.id):[]}));}
export function saveContact(state,id,values){
    requireValue(Array.isArray(values.unit_ids || []),'Choose valid units.');
    const role=values.role,name=label(values.name),phone=text(values.phone),selected=new Set(values.unit_ids || []),revisions=values.unit_revisions || {};
    requireValue(['manager','gm','maintenance'].includes(role) && name && name.length<=200,'Choose a role and enter a name under 200 characters.');
    requireValue(/^[+()\d\s.\-]{3,60}$/.test(phone) && phone.replace(/\D/g,'').length>=3,'Enter a valid phone number.');
    requireValue(Array.isArray(values.unit_ids || []) && [...selected].every(Number.isInteger),'Choose valid units.');
    requireValue(role!=='maintenance' || !selected.size,'Assign Maintenance contacts to issues through Who can do it.');
    const old=id!=null?state.get('maintenance_contacts',id):null,field=roleField[role],duplicate=state.rows('maintenance_contacts').find(row=>row.role===role && row.name_key===key(name) && row.id!==id);
    const wasDispatch=old && (isDispatchName(old.name) || state.rows('dispatch_contacts').some(row=>row.contact===old.id));
    if(id!=null){checkRevision(old,values.revision);requireValue(old.active,'Restore this contact before editing.');requireValue(old.role===role,'Keep this role or add a separate contact.');}
    if(!old && duplicate){const assigned=readContacts(state).find(row=>row.id===duplicate.id).unit_ids;requireValue(duplicate.active && duplicate.name===name && duplicate.phone===phone && assigned.length===selected.size && assigned.every(id=>selected.has(id)),'That name already exists for this role. Edit or restore it.');return duplicate.id;}
    const units=field?state.rows('maintenance_units'):[];requireValue([...selected].every(id=>units.some(unit=>unit.id===id)),'One of these units is unavailable.');
    if(old && duplicate)for(const unit of units)if(key(parseJSON(unit.details,{})[field])===duplicate.name_key)selected.add(unit.id);
    const changes=[];
    for(const unit of units){const details=parseJSON(unit.details,{}),current=details[field] || '',desired=selected.has(unit.id)?name:old && key(current)===old.name_key?'':current;if(desired!==current){requireValue(revisions[String(unit.id)]===unit.revision,'One of these units changed. Reload before saving.',409);changes.push({unit,details:{...details,[field]:desired}});}}
    let contact;
    if(duplicate){contact=duplicate;Object.assign(contact,{name,phone,active:1,revision:contact.revision+1});old.active=0;old.revision++;}
    else if(old){contact=old;Object.assign(contact,{name,name_key:key(name),phone,revision:contact.revision+1});}
    else contact=state.insert('maintenance_contacts',{role,name,name_key:key(name),phone,active:1,revision:0});
    if(old){
        for(const issue of state.rows('maintenance_issues')){const ids=issueIds(issue),names=issueNames(issue);if(!ids.includes(old.id) && !ids.includes(contact.id))continue;const seen=new Set(),next=[];ids.forEach((id,index)=>{id=id===old.id?contact.id:id;const nextName=id===contact.id?name:names[index],identity=id==null?'name:'+key(nextName):'id:'+id;if(!seen.has(identity)){seen.add(identity);next.push({id,name:nextName});}});Object.assign(issue,{assignees:next.map(person=>person.name),assignee_contact_ids:next.map(person=>person.id),assigned_to:next.map(person=>person.name).join('; '),revision:issue.revision+1});}
        if(wasDispatch)state.set('dispatch_contacts',contact.id,{contact:contact.id});
    }
    if(isDispatchName(contact.name))state.set('dispatch_contacts',contact.id,{contact:contact.id});
    for(const {unit,details} of changes){unit.details=details;unit.revision++;}return contact.id;
}
export function setContactActive(state,id,values){const contact=state.get('maintenance_contacts',id);checkRevision(contact,values.revision);requireValue(typeof values.active==='boolean','Choose a valid contact status.');if(!values.active && roleField[contact.role])for(const unit of state.rows('maintenance_units')){const details=parseJSON(unit.details,{}),field=roleField[contact.role];if(key(details[field])===contact.name_key){unit.details={...details,[field]:''};unit.revision++;}}contact.active=Number(values.active);contact.revision++;return true;}
export function saveUnit(state,id,values){
    const details=values.details;requireValue(details && !Array.isArray(details) && typeof details==='object','Invalid unit information.');
    const previous=id!=null?state.get('maintenance_units',id):null;if(id!=null){checkRevision(previous,values.revision);requireValue(!previous.deleted_at,'Restore this unit before editing it.',409);}
    const expected=id!=null?Object.keys(parseJSON(previous.details,{})):unitFields;
    requireValue(JSON.stringify(Object.keys(details).sort())===JSON.stringify([...expected].sort()) && Object.values(details).every(value=>typeof value==='string' && value.length<=2000) && text(details['Units number']),'Enter valid unit information with a unit number.');
    const clean=Object.fromEntries(Object.entries(details).map(([name,value])=>[name,value.trim()]));
    if(id==null){const request=uuid(values.request_id),duplicate=state.rows('maintenance_units').find(unit=>unit.request_id===request);if(duplicate){requireValue(JSON.stringify(parseJSON(duplicate.details,{}))===JSON.stringify(clean),'This unit has already been saved. Reload to edit it.');return duplicate.id;}requireValue(!state.rows('maintenance_units').some(unit=>unit.unit_key===key(clean['Units number'])),'That unit number is already in use.');syncContacts(state,clean);const unit=state.insert('maintenance_units',{details:clean,unit_key:key(clean['Units number']),revision:0,request_id:request});if(clean.Issue)state.insert('maintenance_issues',{unit:unit.id,description:clean.Issue,instructions:'',assigned_to:clean['Who can do it'] || '',status:/^(yes|true|postponed|1)$/i.test(clean.postponded)?'postponed':'open',planned_date:validDate(clean.When),solved_date:'',raised_date:today(),priority:'medium',cost_pence:null,parts_cost_pence:null,parts_used:'',parts:null,travel:null,revision:0,request_id:request,created_at:now()});return unit.id;}
    requireValue(!state.rows('maintenance_units').some(unit=>unit.id!==id && unit.unit_key===key(clean['Units number'])),'That unit number is already in use.');syncContacts(state,clean);Object.assign(previous,{details:clean,unit_key:key(clean['Units number']),revision:previous.revision+1});return true;
}
export function routeCharges(state,issueId){
    return state.rows('maintenance_route_charges').filter(charge=>charge.issue===issueId).flatMap(charge=>{const trip=state.get('maintenance_route_trips',charge.trip);if(!trip?.active)return [];const plan=parseJSON(trip.payload,trip.plan);return [{...charge,driver:plan.driver,trip_date:plan.trip_date,rate_per_mile:plan.rate_per_mile,rate_per_hour:plan.rate_per_hour || '0',stop:charge.stop_index===0?plan.start:plan.stops[charge.stop_index-1]}];}).sort((a,b)=>b.trip-a.trip);
}
export function readUnits(state){
    const issues=new Map();
    for(const original of state.rows('maintenance_issues').filter(issue=>!issue.deleted_at).sort((a,b)=>b.id-a.id)){
        const row=clone(original),travel=parseJSON(row.travel),parts=parseJSON(row.parts,null) ?? (!row.parts_used && row.parts_cost_pence==null?[]:[{name:row.parts_used || 'Previously recorded parts',quantity:1,unit_cost_pence:row.parts_cost_pence}]);
        Object.assign(row,{assignees:issueNames(row),assignee_contact_ids:issueIds(row),raised_date:row.raised_date || row.created_at?.slice(0,10),travel,parts,parts_incomplete:parts.some(part=>part.unit_cost_pence==null),route_charges:routeCharges(state,row.id)});
        row.assigned_to=row.assignees.join('; ');row.recorded_route_cost_pence=row.route_charges.reduce((sum,charge)=>sum+charge.cost_pence,0);row.route_cost_pence=travel?.billing_method==='saved_route' && !travel.enabled?0:row.recorded_route_cost_pence;row.travel_cost_pence=row.route_charges.length?row.route_cost_pence:tripCost(travel);row.travel_source=row.route_charges.length?'saved_route':travel?'issue':'none';
        row.operation=parseJSON(row.operation,null);
        if(row.operation?.maintenance_staff)row.operation.maintenance_staff=row.operation.maintenance_staff.map(person=>({...person,name:state.get('maintenance_contacts',person.contact_id)?.name||person.name}));
        row.final_cost_pence=row.parts_incomplete || (row.cost_pence==null && row.parts_cost_pence==null && !travel && !row.route_charges.length && !row.operation)?null:safeTotal(row.cost_pence,row.parts_cost_pence,row.travel_cost_pence,UnitOperations.cost(row.operation));
        row.attachments=state.rows('maintenance_attachments').filter(file=>file.issue===row.id).map(({blob_key,digest,...file})=>file);
        if(!issues.has(row.unit))issues.set(row.unit,[]);issues.get(row.unit).push(row);
    }
    return state.rows('maintenance_units').filter(unit=>!unit.deleted_at).sort((a,b)=>a.id-b.id).map(unit=>{const photo=state.rows('maintenance_unit_photos').find(photo=>photo.unit===unit.id);return {id:unit.id,revision:unit.revision,unit_status:UnitOperations.unitStatus(issues.get(unit.id)||[]),details:parseJSON(unit.details,{}),photo:photo?Object.fromEntries(Object.entries(photo).filter(([key])=>!['blob_key','content','id'].includes(key))):null,issues:issues.get(unit.id) || []};});
}
export function deletedUnits(state){return state.rows('maintenance_units').filter(unit=>unit.deleted_at).sort((a,b)=>b.deleted_at.localeCompare(a.deleted_at)).map(unit=>({id:unit.id,revision:unit.revision,details:parseJSON(unit.details,{}),deleted_at:unit.deleted_at,deleted_by:unit.deleted_by,issue_count:state.rows('maintenance_issues').filter(issue=>issue.unit===unit.id).length}));}
export function setUnitDeleted(state,id,values,deleted,actor){
    requireValue(actor?.is_admin,'Only an administrator can delete or restore units.',403);
    const unit=state.get('maintenance_units',id);checkRevision(unit,values.revision);
    requireValue(Boolean(unit.deleted_at)!==deleted,deleted?'This unit is already deleted.':'This unit has already been restored.',409);
    Object.assign(unit,{deleted_at:deleted?now():null,deleted_by:deleted?actor.username:null,revision:unit.revision+1});return true;
}
function parseParts(values){requireValue(Array.isArray(values) && values.length<=100,'Use up to 100 parts.');return values.map(item=>{requireValue(item && text(item.name) && text(item.name).length<=500 && Number.isInteger(item.quantity) && item.quantity>=1 && item.quantity<=1000000,'Each part needs a name and a positive whole-number quantity.');return {name:text(item.name),quantity:item.quantity,unit_cost_pence:moneyPence(item.unit_cost)};});}
function normalizeOperation(state,value,previous){
    if(value&&Array.isArray(value.maintenance_staff)){const old=parseJSON(previous?.operation,null),allowed=new Set((old?.maintenance_staff||[]).map(person=>person.contact_id));value={...value,maintenance_staff:value.maintenance_staff.map(person=>{const contact=person&&state.get('maintenance_contacts',person.contact_id);requireValue(contact&&(contact.active||allowed.has(contact.id)),'Choose available maintenance staff from M/GM.');return {...person,name:contact.name};})};}
    return UnitOperations.normalize(value);
}
export function saveIssue(state,unitId,id,values){
    const unit=state.get('maintenance_units',unitId);requireValue(unit && !unit.deleted_at,'Restore this unit before recording or updating its issues.');const previous=id!=null?state.get('maintenance_issues',id):null;if(id!=null){checkRevision(previous,values.revision);requireValue(previous.unit===unitId && !previous.deleted_at,'Restore this repair before editing it.');}
    let operation;try{operation=values.operation===undefined?parseJSON(previous?.operation,null):normalizeOperation(state,values.operation,previous);}catch(error){requireValue(false,error.message);}
    requireValue(!(operation?.type==='closing' && (values.parts?.length || values.parts_cost || values.parts_used)),'Closing records do not have an assets list.');
    const description=text(values.description),instructions=text(values.instructions),status=values.status || 'open',priority=values.priority || 'medium',planned=validDate(values.planned_date || ''),solved=status==='solved'?validDate(values.solved_date,true):'',raised=validDate(values.raised_date ?? today(),true);
    requireValue(description && description.length<=5000 && description.replace(/^\s*\d+\.\s*/gm,'').trim() && instructions.length<=5000,'Describe at least one issue, up to 5,000 characters.');
    requireValue(['open','postponed','solved'].includes(status) && ['low','medium','high','urgent'].includes(priority),'Choose a valid status and priority.');requireValue(status!=='postponed' || planned,'Set a planned date for a postponed issue.');requireValue(status!=='solved' || solved<=today(),'Set the resolved date to today or earlier.');
    const cost=moneyPence(values.cost);let parts=null,partsUsed=text(values.parts_used),partsCost=moneyPence(values.parts_cost);
    if(values.parts!==undefined){parts=parseParts(values.parts);partsUsed=parts.map(part=>part.name).join(', ');partsCost=!parts.length || parts.some(part=>part.unit_cost_pence==null)?null:safeTotal(...parts.map(part=>part.quantity*part.unit_cost_pence));}
    else requireValue(partsUsed.length<=2000,'Parts description is too long.');
    const partsVatRate=moneyPence(values.parts_vat_rate ?? ((previous?.parts_vat_rate_bp || 0)/100).toFixed(2)) ?? 0;
    requireValue(partsVatRate<=10000,'Parts VAT must be between 0 and 100 percent.');
    const partsNet=partsCost,partsVat=partsNet==null?null:Number((BigInt(partsNet)*BigInt(partsVatRate)+5000n)/10000n);
    if(partsCost!=null)partsCost=safeTotal(partsNet,partsVat);
    const travel=normalizeTravel(values.travel),names=values.assignees ?? (text(values.assigned_to)?[text(values.assigned_to)]:[]),assignments=resolveAssignees(state,names,values.assignee_contact_ids,previous || {});
    requireValue(travel?.billing_method!=='mileage' || travel.legs.every(leg=>leg.charge_unit_id==null || leg.charge_unit_id===unitId),'Charge standalone travel to this issue’s unit.');
    const extra=Object.fromEntries(['contractor','contractor_contact','invoice_reference'].map(field=>[field,text(values[field])]));requireValue(Object.values(extra).every(value=>value.length<=500),'Contractor and invoice details must be under 500 characters.');
    const charges=id!=null?routeCharges(state,id):[];
    safeTotal(UnitOperations.cost(operation),cost,partsCost,travel?.billing_method==='saved_route' && !travel.enabled?0:charges.length?charges.reduce((sum,row)=>sum+row.cost_pence,0):tripCost(travel));
    const fields={lifecycle_completed_at:status==='solved'&&['opening','closing'].includes(operation?.type)?(previous?.status==='solved'&&previous.lifecycle_completed_at?previous.lifecycle_completed_at:now()):null,operation,description,instructions,status,priority,planned_date:planned,solved_date:solved,raised_date:raised,cost_pence:cost,parts,parts_used:partsUsed,parts_cost_pence:partsCost,parts_net_cost_pence:partsNet,parts_vat_rate_bp:partsVatRate,parts_vat_pence:partsVat,travel,...assignments,...extra};
    if(previous){Object.assign(previous,fields,{revision:previous.revision+1});return id;}
    const request=uuid(values.request_id),duplicate=state.rows('maintenance_issues').find(issue=>issue.request_id===request);if(duplicate)return duplicate.id;
    return state.insert('maintenance_issues',{unit:unitId,...fields,request_id:request,revision:0,created_at:now()}).id;
}
export function updateIssueStatus(state,id,values,allowReopen=false){const issue=state.get('maintenance_issues',id);checkRevision(issue,values.revision);requireValue(!issue.deleted_at && !state.get('maintenance_units',issue.unit)?.deleted_at,'Restore this unit before updating its issues.');const status=values.status;requireValue((allowReopen?['open','postponed','solved']:['postponed','solved']).includes(status),'Choose a valid issue outcome.');requireValue(allowReopen || issue.status!=='solved','This issue has already been resolved.',409);const planned=validDate(values.planned_date ?? issue.planned_date),solved=status==='solved'?validDate(values.solved_date,true):'';requireValue(status!=='solved' || solved<=today(),'Set the resolved date to today or earlier.');requireValue(status!=='postponed' || (planned && (issue.status==='postponed' && issue.planned_date===planned || planned>today())),'Enter a new planned date after today.');Object.assign(issue,{lifecycle_completed_at:status==='solved'&&['opening','closing'].includes(parseJSON(issue.operation,null)?.type)?(issue.status==='solved'&&issue.lifecycle_completed_at?issue.lifecycle_completed_at:now()):null,status,solved_date:solved,planned_date:status==='postponed' || allowReopen?planned:issue.planned_date,revision:issue.revision+1});return true;}

export function setIssueDeleted(state,id,values,deleted,actor){requireValue(actor?.is_admin,'Administrator access required.',403);const issue=state.get('maintenance_issues',id);checkRevision(issue,values.revision);Object.assign(issue,{deleted_at:deleted?now():null,deleted_by:deleted?actor.username:null,revision:issue.revision+1});return true;}
export function deletedIssues(state){return state.rows('maintenance_issues').filter(issue=>issue.deleted_at).map(issue=>({id:issue.id,revision:issue.revision,description:issue.description,unit:issue.unit,unit_label:parseJSON(state.get('maintenance_units',issue.unit)?.details,{})['Units number'] || issue.unit}));}
