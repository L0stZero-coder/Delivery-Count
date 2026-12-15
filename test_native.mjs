import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {MemoryStore,Records,collections} from './cloud/store.mjs';
import {Service} from './cloud/service.mjs';
import {today,mileageRoute,hourlyCharge,splitPence} from './cloud/core.mjs';
import * as delivery from './cloud/deliveries.mjs';
import * as maintenance from './cloud/maintenance.mjs';
import * as routes from './cloud/routes.mjs';
import {readWorkbook} from './cloud/spreadsheets.mjs';
import {backupNow,backupList} from './cloud/migration.mjs';
const require=createRequire(import.meta.url),XLSX=require('xlsx');
const files=()=>({values:new Map(),async set(key,value){this.values.set(key,Buffer.from(value));},async get(key){return this.values.get(key) || null;}});
const unit=(number,postcode='UB2 4BD')=>Object.fromEntries(maintenance.unitFields.map(field=>[field,field==='Units number'?String(number):field==='Unit name'?'Unit '+number:field==='Post code'?postcode:'']));
const workbook=(type='xlsx')=>{const book=XLSX.utils.book_new(),sheet=XLSX.utils.aoa_to_sheet([
    ['Product Name','Model','QTY','Colour','Box Number','Barcode','W Price','Product Image','Supplier'],
    ['Tempered Glass','IP18 Pro',2000,'Black','G1~G3','001234',30,'image','Acme'],
    ['tempered glass','iphone18 pro',2000,'BLACK','','001234',30,'image','Acme']]);
    sheet['!merges']=[{s:{r:1,c:4},e:{r:2,c:4}}];XLSX.utils.book_append_sheet(book,sheet,'Sheet 1');XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Ignore this']]),'Sheet 2');return XLSX.write(book,{bookType:type,type:'buffer'});};
async function fixture(){const store=new MemoryStore(),blob=files(),pending=[];const service=new Service({store,files:blob,local:true}),context={waitUntil:promise=>pending.push(promise)};
    const request=async(path,value,body)=>{const options=value===undefined?{}:{method:'POST',headers:{'Content-Type':body?'application/octet-stream':'application/json'},body:body || JSON.stringify(value)};const response=await service.handle(new Request('https://site.example'+path,options),context);return {status:response.status,data:await response.json()};};
    const drain=async()=>{while(pending.length)await Promise.all(pending.splice(0));};return {store,blob,service,request,drain,context};}
test('private native API denies anonymous requests and unknown API responses are JSON',async()=>{const service=new Service({store:new MemoryStore(),files:files()});assert.equal((await service.handle(new Request('https://site.example/api/history'))).status,401);const response=await service.handle(new Request('https://site.example/api/missing'),{user:{id:'user'}});assert.equal(response.status,404);assert.match(response.headers.get('content-type'),/json/);});
for(const [type,extension] of [['xlsx','.xlsx'],['xls','.xls'],['ods','.ods'],['xls','.xl']])test(extension+' import reads only Sheet 1, merged boxes and formatted barcode',async()=>{const items=await readWorkbook(workbook(type),extension);assert.equal(items.length,1);assert.equal(items[0].qty,4000);assert.equal(items[0].barcode,'001234');assert.equal(items[0].model,'iPhone 18 Pro');assert.equal(items[0].box_number,'G1~G3');assert.deepEqual(items[0].details,{Supplier:'Acme'});});
test('invalid workbooks and oversized row quantities are rejected',async()=>{await assert.rejects(readWorkbook(Buffer.from('broken'),'.xlsx'));const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Product Name','Model','QTY','Colour'],['a','s24',-1,'Red']]),'Sheet1');await assert.rejects(readWorkbook(XLSX.write(book,{type:'buffer',bookType:'xlsx'}),'.xlsx'),/positive/);});
test('range expansion deduplicates physical boxes and reports uncertainty',()=>{assert.equal(delivery.countBoxes(['KE1~KE5','KE3-7']).count,7);assert.equal(delivery.countBoxes(['R197–206']).count,10);assert.equal(delivery.countBoxes(['Ki6','ki6']).count,1);assert.equal(delivery.countBoxes(['A10-A2'],5).difference,null);assert.equal(delivery.countBoxes(['A1-A3'],4).difference,-1);});
test('model normalization applies equivalent brand spelling',()=>{for(const [from,to] of [['7/8/se','iPhone 7/8/se'],['17.0','iPhone 17'],['Sam S24','Samsung S24'],['galaxy S21','Samsung S21'],['s26','Samsung S26'],['Pad 12','iPad 12']])assert.equal(delivery.normalizeModel(from),to);});
test('delivery import jobs, idempotency, replacement response and undo retain existing UI contract',async()=>{const f=await fixture(),path='/api/deliveries?arrival='+today()+'&boxes=3&extension=.xlsx&request_id='+randomUUID();const first=await f.request(path,{},workbook());assert.equal(first.status,202);await f.drain();let job=await f.request(first.data.poll_url);assert.equal(job.data.state,'ready');const id=job.data.result.delivery_id;let history=await f.request('/api/history?q=18%20glass%20black%20001234');assert.equal(history.data.rows.length,1);assert.equal(history.data.total,4000);assert.equal(history.data.rows[0].product_box_count.count,3);
    await f.request(path,{},workbook());await f.drain();assert.equal((await f.request('/api/deliveries')).data.deliveries.length,1);
    const replaced=await f.request('/api/deliveries/'+id+'/replace?revision=0&extension=.xlsx',{},workbook());await f.drain();job=await f.request(replaced.data.poll_url);assert.equal(job.data.result.revision,1);assert.deepEqual(job.data.result.box_numbers,['G1~G3']);assert.equal(job.data.result.box_count.count,3);
    const activity=(await f.request('/api/activity')).data.activity[0];assert.equal((await f.request('/api/activity/'+activity.id+'/undo',{})).status,200);assert.equal((await f.request('/api/history')).data.total,4000);
});
test('chunked uploads reject holes, complete once and reject invalid targets',async()=>{const f=await fixture(),data=workbook(),session=await f.request('/api/uploads/start',{target:'/api/deliveries?arrival='+today()+'&boxes=3&extension=.xlsx',size:data.length});const id=session.data.upload_id;await f.request('/api/uploads/'+id+'/1',{},data);assert.equal((await f.request('/api/uploads/'+id+'/complete',{})).status,400);await f.request('/api/uploads/'+id+'/0',{},data);assert.equal((await f.request('/api/uploads/'+id+'/complete',{})).status,400);const invalid=await f.request('/api/uploads/start',{target:'/api/cloud/settings',size:10});assert.equal(invalid.status,400);});
test('complete chunk uploads and simultaneous completion requests save only one delivery',async()=>{const f=await fixture(),data=workbook(),session=await f.request('/api/uploads/start',{target:'/api/deliveries?arrival='+today()+'&boxes=3&extension=.xlsx',size:data.length});const id=session.data.upload_id,half=Math.floor(data.length/2);await f.request('/api/uploads/'+id+'/1',{},data.subarray(half));await f.request('/api/uploads/'+id+'/0',{},data.subarray(0,half));const results=await Promise.all([f.request('/api/uploads/'+id+'/complete',{}),f.request('/api/uploads/'+id+'/complete',{})]);assert.equal(results[0].data.job_id,results[1].data.job_id);await f.drain();assert.equal((await f.request('/api/deliveries')).data.deliveries.length,1);assert.equal((await f.request('/api/history')).data.total,4000);});
test('delivery status requires confirmation and future date edits become expected',async()=>{const state=new Records();const result=delivery.saveDelivery(state,[{name:'Case',model:'S24',colour:'Red',qty:1,box_number:'A1',barcode:'',details:{}}],new URLSearchParams({arrival:today(),boxes:'1'}));const row=state.get('deliveries',result.delivery_id);delivery.editDelivery(state,row.id,{previous_arrival:row.arrival,previous_boxes:1,arrival:'2099-01-01',boxes:1});assert.equal(row.status,'expected');delivery.changeDeliveryStatus(state,row.id,{previous_status:'expected',previous_arrival:'2099-01-01',arrival:'2099-01-02',status:'delayed'});assert.equal(row.status,'delayed');assert.throws(()=>delivery.changeDeliveryStatus(state,row.id,{previous_status:'expected',previous_arrival:'2099-01-01',arrival:today(),status:'arrived'}));});
test('units, contacts, issue histories, parts, Dispatch and revision conflicts',async()=>{const f=await fixture();let response=await f.request('/api/maintenance/units',{details:unit(172),request_id:randomUUID()}),id=response.data.unit_id;assert.equal(response.status,200);
    response=await f.request('/api/maintenance/contacts',{role:'maintenance',name:'Dispatch',phone:'02012345678',unit_ids:[]});const person=response.data.contact_id;
    const values={description:'1. Fix sign',instructions:'Bring tools',request_id:randomUUID(),assignees:['Dispatch'],assignee_contact_ids:[person],parts:[{name:'Lamp',quantity:3,unit_cost:'2.50'}],cost:'10',planned_date:today()};response=await f.request('/api/maintenance/units/'+id+'/issues',values);const issueId=response.data.issue_id;assert.equal(response.status,200);
    await f.request('/api/maintenance/units/'+id+'/issues',{...values,request_id:randomUUID(),description:'2. Repair door'});
    let data=(await f.request('/api/maintenance')).data;assert.equal(data.units.length,1);assert.equal(data.units[0].issues.length,2);assert.equal(data.units[0].issues[0].final_cost_pence,1750);assert.equal((await f.request('/api/dispatch/summary')).data.pending_count,2);
    response=await f.request('/api/maintenance/units/'+id+'/issues/'+issueId,{...values,revision:7});assert.equal(response.status,409);
    response=await f.request('/api/maintenance/issues/'+issueId+'/status',{status:'solved',solved_date:today(),revision:0});assert.equal(response.status,200);assert.equal((await f.request('/api/dispatch/summary')).data.pending_count,1);
    response=await f.request('/api/maintenance/contacts/'+person,{role:'maintenance',name:'Dispatch renamed',phone:'02087654321',revision:0,unit_ids:[]});assert.equal(response.status,200);data=(await f.request('/api/dispatch')).data;assert.equal(data.items.length,2);
});
test('contact edits propagate manager assignments and detect stale unit revisions',()=>{const s=new Records();const id=maintenance.saveUnit(s,null,{details:unit(7),request_id:randomUUID()});const contact=maintenance.saveContact(s,null,{role:'manager',name:'Manager A',phone:'0123456789',unit_ids:[id],unit_revisions:{[id]:0}});maintenance.saveContact(s,contact,{role:'manager',name:'Manager B',phone:'0123456788',revision:0,unit_ids:[id],unit_revisions:{[id]:1}});assert.equal(maintenance.readUnits(s)[0].details.Manager,'Manager B');assert.throws(()=>maintenance.saveContact(s,contact,{role:'manager',name:'Manager C',phone:'0123456788',revision:1,unit_ids:[id],unit_revisions:{[id]:0}}),/changed/);});
test('media uploads deduplicate and support video range playback',async()=>{const f=await fixture();await f.store.write('seed',s=>{s.insert('maintenance_units',{details:unit(1),revision:0});s.insert('maintenance_issues',{unit:1});});const bytes=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(50)]);for(let i=0;i<2;i++)assert.equal((await f.request('/api/maintenance/issues/1/attachments?name=clip.mp4&kind=document',{},bytes)).status,200);assert.equal(await f.store.read(['maintenance_attachments'],s=>s.rows('maintenance_attachments').length),1);const response=await f.service.handle(new Request('https://site.example/api/maintenance/attachments/1?preview=1',{headers:{Range:'bytes=4-7'}}));assert.equal(response.status,206);assert.equal(await response.text(),'ftyp');assert.equal(response.headers.get('content-range'),'bytes 4-7/'+bytes.length);});
function routeFixture(){const s=new Records();for(const [id,code] of [[172,'UB2 4BD'],[173,'UB3 1EZ']])s.insert('maintenance_units',{details:unit(id,code),revision:0},id);const ids=[172,172,173].map(id=>maintenance.saveIssue(s,id,null,{description:'Repair',cost:'10',request_id:randomUUID()}));const values={issue_ids:ids,rate_per_mile:'0.50',rate_per_hour:'10.00',start_name:'Heston',start_postcode:'TW5 9PR',finish_name:'Warehouse',finish_postcode:'TW5 9PR'};const distances={'TW5 9PR|UB2 4BD':10,'UB2 4BD|TW5 9PR':11,'UB2 4BD|UB3 1EZ':20,'UB3 1EZ|UB2 4BD':22,'TW5 9PR|UB3 1EZ':100,'UB3 1EZ|TW5 9PR':30};const routing={async matrix(codes){return {matrix:codes.map(a=>codes.map(b=>({distance:(distances[a+'|'+b] || 0)*1609.344,duration:(distances[a+'|'+b] || 0)*60}))),vehicle:{height_m:3.25,loaded_weight_kg:4700}};},async map(){return {unavailable:true};}};return {s,ids,values,routing};}
test('actual incoming legs, equal final-leg shares, hourly charge and per-issue allocation',async()=>{const {s,ids,values,routing}=routeFixture(),plan=await routes.calculateRoute(routes.prepareRoute(s,values),routing);assert.deepEqual(plan.stops.map(stop=>stop.unit_id),[172,173,null]);assert.equal(plan.actual.total_miles,60);assert.deepEqual(plan.stops.map(stop=>stop.billing.total_cost_pence),[500,1000,1500]);assert.deepEqual(plan.stops.map(stop=>stop.time_cost_pence),[167,333,500]);assert.equal(plan.total_cost_pence,4000);assert.equal(plan.finishing_stop_cost_pence,2000);assert.equal(plan.billable_duration_seconds,3600);assert.deepEqual(plan.stops[0].allocations,[{issue_id:ids[0],cost_pence:834},{issue_id:ids[1],cost_pence:833}]);});
test('unsaved unit journey preview respects manual stop order, cannot charge issues, and becomes one idempotent shared trip',async()=>{
    const {s,ids,values,routing}=routeFixture();
    const points=[{point_id:'start',name:'Depot',postcode:'TW5 9PR'},{point_id:'second',unit_id:173},{point_id:'first',unit_id:172},{point_id:'finish',name:'Depot',postcode:'TW5 9PR'}];
    const preview=routes.storeQuote(s,await routes.calculateRoute(routes.prepareRoute(s,{...values,issue_ids:undefined,draft_unit_ids:[172,173,172],route_points:points,optimise_order:false}),routing));
    assert.equal(preview.draft,true);assert.equal(preview.groups.length,2);assert.deepEqual(preview.stops.map(stop=>stop.unit_id),[173,172,null]);assert.equal(preview.actual.total_miles,133);
    assert.equal(preview.total_cost_pence,8867);assert.equal(preview.stops[0].allocations.length,0);assert.equal(s.rows('maintenance_route_charges').length,0);
    assert.throws(()=>routes.saveTrip(s,{quote_id:preview.quote_id,driver:'Alex',trip_date:today(),request_id:randomUUID()}),/Save the unit issues/);
    const plan=routes.storeQuote(s,await routes.calculateRoute(routes.prepareRoute(s,{...values,route_points:points,optimise_order:false}),routing));
    assert.equal(plan.total_cost_pence,preview.total_cost_pence);assert.deepEqual(plan.stops[1].allocations.map(a=>a.cost_pence),[917,916]);
    const request={quote_id:plan.quote_id,driver:'Alex',trip_date:today(),request_id:randomUUID()},trip=routes.saveTrip(s,request);
    assert.equal(routes.saveTrip(s,request),trip);assert.equal(s.rows('maintenance_route_trips').length,1);assert.equal(s.rows('maintenance_route_charges').length,ids.length);
    assert.equal(s.rows('maintenance_route_charges').reduce((sum,charge)=>sum+charge.cost_pence,0),plan.total_cost_pence);
    assert.throws(()=>routes.prepareRoute(s,{...values,draft_unit_ids:[99999]}),/no longer exists/);
    assert.throws(()=>routes.prepareRoute(s,{...values,draft_unit_ids:[]}),/18 existing units/);
});
test('saved trips apply charges once, edits replace charges, stale edits roll back and reversals remove charges',async()=>{const {s,ids,values,routing}=routeFixture(),store=new MemoryStore(s.export());let quote=await store.write('quote',async state=>routes.storeQuote(state,await routes.calculateRoute(routes.prepareRoute(state,values),routing)));const request={quote_id:quote.quote_id,driver:'Alex',trip_date:today(),request_id:randomUUID()},id=await store.write('save',s=>routes.saveTrip(s,request));assert.equal(await store.write('retry',s=>routes.saveTrip(s,request)),id);assert.equal(await store.read(collections,s=>maintenance.readUnits(s).find(u=>u.id===172).issues.find(issue=>issue.id===ids[0]).final_cost_pence),1834);
    quote=await store.write('edit',s=>routes.editQuote(s,id,0));const edit={quote_id:quote.quote_id,driver:'Alex',trip_date:today(),request_id:randomUUID()};assert.equal(await store.write('save-edit',s=>routes.saveTrip(s,edit)),id);await assert.rejects(store.write('stale',s=>routes.editQuote(s,id,0)),/changed/);assert.equal(await store.read(collections,s=>s.rows('maintenance_route_charges').length),3);await store.write('reverse',s=>routes.reverseTrip(s,id,{revision:1}));assert.equal(await store.read(collections,s=>maintenance.readUnits(s).find(u=>u.id===172).issues[0].route_cost_pence),0);
});
test('money rounding and split charges conserve pennies',()=>{assert.equal(hourlyCharge(3,'6'),1);assert.deepEqual(splitPence(100,[8,6,7]),[{issue_id:6,cost_pence:34},{issue_id:7,cost_pence:33},{issue_id:8,cost_pence:33}]);assert.equal(mileageRoute(['TW5 9PR','UB2 4BD'],[1609.344],'0.5').total_cost_pence,50);});
test('recoverable unit deletion retains trips, financial allocations and original issue history',async()=>{
    const {s,values,routing}=routeFixture(),plan=routes.storeQuote(s,await routes.calculateRoute(routes.prepareRoute(s,values),routing));
    const tripId=routes.saveTrip(s,{quote_id:plan.quote_id,request_id:randomUUID(),driver:'Alex',trip_date:today()}),before=maintenance.readUnits(s).find(unit=>unit.id===172),trip=structuredClone(routes.trip(s,tripId)),charges=structuredClone(s.rows('maintenance_route_charges'));
    assert.throws(()=>maintenance.setUnitDeleted(s,172,{revision:0},true,{is_admin:false}),/administrator/);
    maintenance.setUnitDeleted(s,172,{revision:0},true,{is_admin:true,username:'admin'});
    assert.equal(maintenance.readUnits(s).some(unit=>unit.id===172),false);assert.equal(maintenance.deletedUnits(s)[0].issue_count,2);assert.deepEqual(routes.trip(s,tripId),trip);assert.deepEqual(s.rows('maintenance_route_charges'),charges);
    assert.throws(()=>routes.prepareRoute(s,values),/existing open/);
    maintenance.setUnitDeleted(s,172,{revision:1},false,{is_admin:true,username:'admin'});
    assert.deepEqual(maintenance.readUnits(s).find(unit=>unit.id===172).issues,before.issues);
});
test('selected charge units move mileage and time between units, persist across edits and keep the total balanced',async()=>{
    const {s,ids,values,routing}=routeFixture();
    let plan=routes.storeQuote(s,await routes.calculateRoute(routes.prepareRoute(s,{...values,charge_units:[173,null,null]}),routing));
    assert.equal(plan.total_cost_pence,4000);assert.deepEqual(plan.unit_charges.map(unit=>unit.total_cost_pence),[1000,3000]);
    assert.deepEqual(plan.stops[0].allocations.map(part=>part.cost_pence),[500,500]);assert.equal(plan.stops[1].allocations[0].cost_pence,3000);
    const request={quote_id:plan.quote_id,driver:'Alex',trip_date:today(),request_id:randomUUID()},id=routes.saveTrip(s,request);
    assert.equal(routes.saveTrip(s,request),id);assert.deepEqual(routes.editQuote(s,id,0).charge_units,[173,null,null]);
    plan=routes.storeQuote(s,await routes.calculateRoute(routes.prepareRoute(s,{...values,edit_trip_id:id,edit_revision:0,charge_units:[172,172,172]}),routing));
    assert.deepEqual(plan.unit_charges.map(unit=>unit.total_cost_pence),[4000,0]);assert.equal(plan.finish_shared_between,0);
    routes.saveTrip(s,{quote_id:plan.quote_id,driver:'Alex',trip_date:today(),request_id:randomUUID()});
    const issues=maintenance.readUnits(s).flatMap(unit=>unit.issues);assert.equal(issues.find(issue=>issue.id===ids[2]).route_cost_pence,0);assert.equal(issues.find(issue=>issue.id===ids[0]).route_cost_pence,2000);
    assert.equal(s.rows('maintenance_route_charges').reduce((sum,charge)=>sum+charge.cost_pence,0),4000);
    for(const charge_units of [[999,null,null],[true,null,null],[172]])assert.throws(()=>routes.prepareRoute(s,{...values,charge_units}),/selected unit/);
});
test('issue travel charges only checked legs and the server recalculates selected totals',()=>{
    const {s,ids}=routeFixture(),trip={...mileageRoute(['TW5 9PR','UB2 4BD','TW5 9PR'],[1609.344,1609.344],'0.50'),driver:'Alex',trip_date:today()};
    trip.legs[1].charged=false;trip.total_cost_pence=99999;
    maintenance.saveIssue(s,172,ids[0],{description:'Repair',cost:'10',revision:0,travel:trip});
    let record=maintenance.readUnits(s).flatMap(unit=>unit.issues).find(issue=>issue.id===ids[0]);
    assert.equal(record.travel_cost_pence,50);assert.equal(record.final_cost_pence,1050);assert.equal(record.travel.legs[1].charged,false);
    assert.equal(record.travel.legs[1].cost_pence,0);assert.equal(record.travel.legs[1].full_cost_pence,50);
    maintenance.saveIssue(s,172,ids[0],{description:'Repair',cost:'10',revision:1,travel:null});
    record=maintenance.readUnits(s).flatMap(unit=>unit.issues).find(issue=>issue.id===ids[0]);assert.equal(record.travel_cost_pence,0);
    assert.throws(()=>mileageRoute(['A','B','C'],[1,2],'.5',[true]),/valid route-leg/);
    assert.throws(()=>mileageRoute(['A','B','C'],[1,2],'.5',[true,'false']),/valid route-leg/);
});
test('shared travel excludes unchecked incoming and final legs without changing the driving journey',async()=>{
    const {s,ids,values,routing}=routeFixture();const plan=routes.storeQuote(s,await routes.calculateRoute(routes.prepareRoute(s,{...values,charged_legs:[true,false,false]}),routing));
    assert.equal(plan.total_cost_pence,667);assert.equal(plan.billable_miles,10);assert.equal(plan.duration_seconds,3600);assert.equal(plan.billable_duration_seconds,600);
    assert.equal(plan.actual.total_miles,60);assert.deepEqual(plan.charged_legs,[true,false,false]);assert.deepEqual(plan.stops.map(stop=>stop.finish_share_cost_pence || 0),[0,0,0]);
    routes.saveTrip(s,{quote_id:plan.quote_id,driver:'Alex',trip_date:today(),request_id:randomUUID()});
    assert.equal(maintenance.readUnits(s).flatMap(unit=>unit.issues).find(issue=>issue.id===ids[2]).route_cost_pence,0);
    assert.throws(()=>routes.prepareRoute(s,{...values,charged_legs:[true]}),/valid route-leg/);
});
test('saved van-trip charges replace standalone travel and can be disabled and enabled for the issue',async()=>{
    const {s,ids,values,routing}=routeFixture(),trip={...mileageRoute(['TW5 9PR','UB2 4BD','TW5 9PR'],[1609.344,1609.344],'0.50'),driver:'Alex',trip_date:today()};
    maintenance.saveIssue(s,172,ids[0],{description:'Repair',cost:'10',revision:0,travel:trip});
    const plan=routes.storeQuote(s,await routes.calculateRoute(routes.prepareRoute(s,values),routing));routes.saveTrip(s,{quote_id:plan.quote_id,driver:'Alex',trip_date:today(),request_id:randomUUID()});
    const read=()=>maintenance.readUnits(s).flatMap(unit=>unit.issues).find(issue=>issue.id===ids[0]);
    assert.equal(read().travel_cost_pence,834);assert.equal(read().final_cost_pence,1834);assert.equal(read().travel_source,'saved_route');
    maintenance.saveIssue(s,172,ids[0],{description:'Repair',cost:'10',revision:read().revision,travel:{billing_method:'saved_route',enabled:false}});
    assert.equal(read().final_cost_pence,1000);assert.equal(read().recorded_route_cost_pence,834);assert.equal(read().travel_cost_pence,0);
    maintenance.saveIssue(s,172,ids[0],{description:'Repair',cost:'10',revision:read().revision,travel:{billing_method:'saved_route',enabled:true}});
    assert.equal(read().final_cost_pence,1834);
});
test('final-leg shares are equal per stop before issue splitting, and conserve pennies across mileage and time',async()=>{
    const {s,values}=routeFixture(),routing={async matrix(codes){return {matrix:codes.map(a=>codes.map(b=>({distance:a==='UB3 1EZ' && b==='TW5 9PR'?16.09344:0,duration:a==='UB3 1EZ' && b==='TW5 9PR'?3:0}))),vehicle:{}};},async map(){return {unavailable:true};}};
    const plan=await routes.calculateRoute(routes.prepareRoute(s,{...values,rate_per_hour:'6',optimise_order:false,route_points:[{name:'Depot',postcode:'TW5 9PR'},{unit_id:172},{unit_id:173},{name:'Depot',postcode:'TW5 9PR'}]}),routing);
    assert.equal(plan.total_cost_pence,2);assert.equal(plan.finishing_stop_cost_pence,2);
    assert.deepEqual(plan.stops.map(stop=>stop.total_cost_pence),[1,1,0]);
    assert.deepEqual(plan.stops.slice(0,-1).map(stop=>stop.finish_share_cost_pence),[1,1]);
    assert.deepEqual(plan.stops.slice(0,-1).map(stop=>stop.finish_share_time_cost_pence),[0,1]);
    assert.equal(plan.stops.flatMap(stop=>stop.allocations).reduce((sum,part)=>sum+part.cost_pence,0),2);
    assert.equal(plan.mileage_cost_pence+plan.time_cost_pence,plan.total_cost_pence);
});
test('a journey with no middle stops allocates its single leg to the finishing destination',async()=>{
    const {s,ids,values,routing}=routeFixture();const plan=await routes.calculateRoute(routes.prepareRoute(s,{...values,issue_ids:[ids[2]],finish_unit_id:173}),routing);
    assert.equal(plan.finish_shared_between,0);assert.equal(plan.total_cost_pence,6667);assert.deepEqual(plan.stops[0].allocations,[{issue_id:ids[2],cost_pence:6667}]);
});
test('automatic backups are due after four days and concurrent runs create one snapshot',async()=>{const store=new MemoryStore(),blob=files();await store.write('seed',s=>s.insert('deliveries',{arrival:today(),boxes:1,status:'arrived'}));const results=await Promise.all([backupNow(store,blob),backupNow(store,blob)]);assert.equal(results.filter(r=>r.saved).length,1);assert.equal((await backupNow(store,blob)).saved,false);assert.equal(await store.read(['backups'],s=>backupList(s).length),1);await store.write('age',s=>s.rows('backups')[0].created_at='2020-01-01T00:00:00Z');assert.equal((await backupNow(store,blob)).saved,true);});
