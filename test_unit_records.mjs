import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import UnitOperations from './unit-record-core.js';
import {Records,MemoryStore} from './cloud/store.mjs';
import {changes,applyChanges} from './cloud/offline-sync.mjs';
import {saveIssue,readUnits,updateIssueStatus,kioskTypes,addKioskType,setIssueDeleted} from './cloud/maintenance.mjs';
import {Service} from './cloud/service.mjs';
import {today} from './cloud/core.mjs';
const opening={type:'opening',stock_value:'5000',design_charge:'120',maintenance_hours:'2.25',to_kiosk_type:'Island'};
function setup(){const state=new Records();state.set('maintenance_units',1,{id:1,revision:0,details:{'Units number':'172','Kiosk type':'Old'}});return state;}
const body=operation=>({operation,description:'Unit work',cost:'5',parts:operation.type==='closing'?[]:[{name:'Tablet',quantity:2,unit_cost:'50'}],parts_vat_rate:'20',request_id:randomUUID()});

test('warehouse attendance is a planned time, persisted separately from paid maintenance',()=>{
 for(const type of ['issue','opening','closing','upgrade']){
  const state=setup(),operation={...opening,type,disposition:'warehouse',from_kiosk_type:'Old',warehouse_attendance_time:'08:30'};
  const id=saveIssue(state,1,null,{...body(operation),planned_date:'2027-01-05'}),record=readUnits(state)[0].issues.find(row=>row.id===id);
  assert.equal(record.operation.warehouse_attendance_time,'08:30');assert.equal(record.planned_date,'2027-01-05');assert.equal(record.operation.maintenance_cost_pence,2250);
  for(const invalid of ['24:00','09:60','9:00','2027-01-05T08:30'])assert.throws(()=>UnitOperations.normalize({...operation,warehouse_attendance_time:invalid}));
 }
 assert.equal(UnitOperations.normalize({type:'issue',warehouse_attendance_time:'08:30'}).maintenance_cost_pence,0);
 assert.equal(UnitOperations.normalize({type:'issue'}).warehouse_attendance_time,'');
});
test('attendance drives maintenance pay on all record types while travel is recorded separately',()=>{
 for(const type of ['issue','opening','closing','upgrade']){const state=setup(),operation={...opening,type,from_kiosk_type:'Old',disposition:'warehouse',attendance:{start:'2027-01-01T09:00',end:'2027-01-01T17:00',duration_minutes:999},travel_time:{start:'2027-01-01T08:00',end:'2027-01-01T09:00'}};
 const id=saveIssue(state,1,null,body(operation)),record=readUnits(state)[0].issues[0];assert.equal(record.operation.attendance.duration_minutes,480);assert.equal(record.operation.travel_time.duration_minutes,60);assert.equal(record.operation.maintenance_cost_pence,8000);
 assert.equal(record.final_cost_pence,type==='closing'?8500:type==='issue'?20500:32500);
 assert.throws(()=>saveIssue(state,1,id,{...body({...operation,attendance:{start:'2027-01-02T10:00',end:''}}),revision:0}));
 }
});
test('recorded time periods accept ongoing journeys and reject invalid or reversed dates',()=>{
 assert.equal(UnitOperations.recordPeriod(null),null);assert.equal(UnitOperations.recordPeriod({start:'2027-01-01T09:00'}).duration_minutes,null);assert.equal(UnitOperations.recordPeriod({start:'2027-01-01T23:30',end:'2027-01-02T00:30'}).duration_minutes,60);
 for(const value of [{end:'2027-01-01T10:00'},{start:'2027-02-30T09:00'},{start:'2027-01-01T10:00',end:'2027-01-01T09:00'},{start:'2027-01-01T10:00',end:'2030-01-01T09:00'}])assert.throws(()=>UnitOperations.recordPeriod(value));
});
test('ordinary repair issues persist maintenance pay without becoming lifecycle records',()=>{
 const state=setup();state.set('maintenance_contacts',1,{id:1,name:'Alex',role:'maintenance',active:1});
 saveIssue(state,1,null,{...body({type:'closing',disposition:'warehouse'}),status:'solved',solved_date:today()});
 const operation={type:'issue',stock_value:'9999',design_charge:'9999',maintenance_staff:[{contact_id:1,name:'Alex',time_in:'2027-01-01T09:00',time_out:'2027-01-01T11:30'}]};
 const id=saveIssue(state,1,null,{...body(operation),description:'1. Repair light'}),record=readUnits(state)[0].issues.find(row=>row.id===id);
 assert.equal(record.description,'1. Repair light');assert.equal(record.operation.type,'issue');assert.equal(record.operation.design_cost_pence,0);assert.equal(record.operation.stock_value_pence,null);assert.equal(record.final_cost_pence,15000);
 updateIssueStatus(state,id,{revision:0,status:'solved',solved_date:today()});assert.equal(readUnits(state)[0].unit_status,'closed');
 saveIssue(state,1,id,{...body(operation),description:'1. Repair light',operation:null,revision:1});assert.equal(readUnits(state)[0].issues.find(row=>row.id===id).final_cost_pence,12500);
});
test('each M/GM staff member has independent hours and penny-rounded pay with a shared total',()=>{
 const state=setup();for(const [id,name] of [[1,'Alex'],[2,'Sam']])state.set('maintenance_contacts',id,{id,name,role:'maintenance',active:1});
 const staff=[{contact_id:1,name:'forged name',time_in:'2027-01-01T09:00',time_out:'2027-01-01T11:30'},{contact_id:2,name:'Sam',time_in:'2027-01-01T10:00',time_out:'2027-01-01T11:45'}];
 const id=saveIssue(state,1,null,body({...opening,maintenance_hours:'999',maintenance_staff:staff})),record=readUnits(state)[0].issues[0];
 assert.deepEqual(record.operation.maintenance_staff.map(person=>[person.name,person.cost_pence]),[['Alex',2500],['Sam',1750]]);assert.equal(record.operation.maintenance_cost_pence,4250);assert.equal(record.final_cost_pence,28750);
 state.get('maintenance_contacts',1).name='Alexander';assert.equal(readUnits(state)[0].issues[0].operation.maintenance_staff[0].name,'Alexander');
 const oneMinute=staff.map(person=>({...person,name:'Name',time_out:person.time_in.slice(0,14)+'01'}));assert.equal(UnitOperations.maintenance({maintenance_staff:oneMinute}).maintenance_cost_pence,34);
 for(const people of [[staff[0],staff[0]],[{...staff[0],time_out:''}],[{...staff[0],contact_id:999}]])assert.throws(()=>saveIssue(state,1,null,body({...opening,maintenance_staff:people})));
 state.get('maintenance_contacts',1).active=0;assert.throws(()=>saveIssue(state,1,null,body({...opening,maintenance_staff:staff})));
 saveIssue(state,1,id,{...body({...opening,maintenance_staff:staff}),revision:0});assert.equal(readUnits(state)[0].issues[0].operation.maintenance_cost_pence,4250);
});
test('offline staff references remap when another PC has already used that contact ID',async()=>{
 const state=setup(),base=state.export();state.set('maintenance_contacts',1,{id:1,name:'Alex',name_key:'alex',role:'maintenance',phone:'02012345678',active:1,revision:0});
 saveIssue(state,1,null,body({...opening,maintenance_staff:[{contact_id:1,name:'Alex',time_in:'2027-01-01T09:00',time_out:'2027-01-01T10:00'}]}));
 const conflict={collection:'maintenance_contacts',record_id:'1',data:{id:1,name:'Other contact',name_key:'other contact',role:'manager',phone:'02098765432',active:1,revision:0}},store=new MemoryStore([...base,conflict]);
 const actor={username:'admin',section:'unit_maintenance'},actors=Object.fromEntries(state.export().map(row=>[row.collection+':'+row.record_id,actor]));
 const result=await applyChanges(store,{async get(){return null;}},{format:'delivery-offline-changes-v1',id:randomUUID(),changes:changes(base,state.export(),actors)},'admin');assert.equal(result.saved,true);
 const record=await store.read(['maintenance_units','maintenance_contacts','maintenance_issues','maintenance_route_charges','maintenance_route_trips','maintenance_attachments','maintenance_unit_photos'],state=>readUnits(state)[0].issues[0]);assert.equal(record.operation.maintenance_staff[0].name,'Alex');assert.notEqual(record.operation.maintenance_staff[0].contact_id,1);assert.equal(record.operation.maintenance_cost_pence,1000);
});
test('maintenance timestamps calculate overnight pay at £10 per hour and persist through edits',()=>{
 const times={maintenance_time_in:'2026-12-31T23:30',maintenance_time_out:'2027-01-01T02:00'},operation={...opening,...times,maintenance_hours:'999'};
 const quote=UnitOperations.maintenance(operation);assert.equal(quote.maintenance_duration_minutes,150);assert.equal(quote.maintenance_cost_pence,2500);
 const state=setup(),id=saveIssue(state,1,null,body(operation)),record=readUnits(state)[0].issues[0];
 assert.equal(record.operation.maintenance_time_in,times.maintenance_time_in);assert.equal(record.operation.maintenance_time_out,times.maintenance_time_out);assert.equal(record.final_cost_pence,27000);
 saveIssue(state,1,id,{...body({...operation,maintenance_time_out:'2027-01-01T02:30'}),revision:0});assert.equal(readUnits(state)[0].issues[0].operation.maintenance_cost_pence,3000);
});
test('time-based pay uses exact minutes, validates complete dates and preserves manual hours',()=>{
 const base={maintenance_time_in:'2027-01-01T10:00',maintenance_time_out:'2027-01-01T10:01'};
 assert.equal(UnitOperations.maintenance(base).maintenance_cost_pence,17);
 assert.equal(UnitOperations.maintenance({...base,maintenance_time_out:'2027-01-01T10:02'}).maintenance_cost_pence,33);
 assert.equal(UnitOperations.maintenance({maintenance_time_in:'2028-02-28T23:00',maintenance_time_out:'2028-03-01T01:00'}).maintenance_cost_pence,26000);
 assert.equal(UnitOperations.maintenance({maintenance_hours:'2.25'}).maintenance_cost_pence,2250);
 for(const patch of [{maintenance_time_out:''},{maintenance_time_out:'2027-01-01T09:00'},{maintenance_time_out:base.maintenance_time_in},{maintenance_time_in:'2027-02-30T10:00'},{maintenance_time_out:'2027-01-01'},{maintenance_time_out:'2030-01-01T10:00'}])assert.throws(()=>UnitOperations.maintenance({...base,...patch}));
});
test('unit status follows completed opening and closing work, including older planned openings completed later',()=>{
 const state=setup(),status=()=>readUnits(state)[0].unit_status;
 assert.equal(status(),'open');const openingId=saveIssue(state,1,null,body(opening));
 const closing={type:'closing',stock_value:'0',maintenance_hours:'0',disposition:'warehouse'};
 const closingId=saveIssue(state,1,null,{...body(closing),status:'postponed',planned_date:'2099-01-01'});assert.equal(status(),'open');
 updateIssueStatus(state,closingId,{revision:0,status:'solved',solved_date:today()});assert.equal(status(),'closed');assert.ok(state.get('maintenance_issues',closingId).lifecycle_completed_at);
 state.get('maintenance_issues',closingId).lifecycle_completed_at=today()+'T00:00:00.000Z';
 const upgrade={...opening,type:'upgrade',from_kiosk_type:'Old',to_kiosk_type:'New',disposition:'warehouse'};
 saveIssue(state,1,null,{...body(upgrade),status:'solved',solved_date:today()});assert.equal(status(),'closed');
 updateIssueStatus(state,openingId,{revision:0,status:'solved',solved_date:today()});assert.equal(status(),'open');
 saveIssue(state,1,null,{...body(closing),status:'solved',solved_date:'2000-01-01'});assert.equal(status(),'open');
 const actor={is_admin:true,username:'admin'};
 setIssueDeleted(state,openingId,{revision:1},true,actor);assert.equal(status(),'closed');
 setIssueDeleted(state,openingId,{revision:2},false,actor);assert.equal(status(),'open');
 saveIssue(state,1,openingId,{...body(opening),revision:3,status:'open'});assert.equal(status(),'closed');
});
test('opening charges include design, assets VAT, contractor and maintenance exactly once, excluding stock',()=>{
 const state=setup(),id=saveIssue(state,1,null,body(opening)),record=readUnits(state)[0].issues[0];
 assert.equal(record.id,id);assert.equal(record.operation.stock_value_pence,500000);assert.equal(record.operation.maintenance_cost_pence,2250);assert.equal(record.final_cost_pence,26750);
 const changed={...body({...opening,maintenance_hours:'3'}),revision:0};saveIssue(state,1,id,changed);
 assert.equal(readUnits(state)[0].issues[0].final_cost_pence,27500);
 const {operation,...legacy}=changed;saveIssue(state,1,id,{...legacy,revision:1});assert.equal(readUnits(state)[0].issues[0].operation.maintenance_cost_pence,3000);
});
test('closing preserves disposition and proceeds separately; resolving keeps operation history',()=>{
 for(const disposition of ['warehouse','binned','sold']){const state=setup(),operation={type:'closing',stock_value:'400',maintenance_hours:'1.5',disposition,buyer:'Buyer Ltd',sale_value:'200'};
 const id=saveIssue(state,1,null,body(operation));updateIssueStatus(state,id,{revision:0,status:'solved',solved_date:today()});const record=readUnits(state)[0].issues[0];
 assert.equal(record.operation.disposition,disposition);assert.equal(record.final_cost_pence,2000);assert.equal(record.status,'solved');assert.equal(record.operation.sale_value_pence,disposition==='sold'?20000:null);assert.equal(record.operation.design_cost_pence,0);}
});
test('upgrade stores both kiosk types and rejects incomplete or forged charges',()=>{
 const operation={...opening,type:'upgrade',from_kiosk_type:'Counter',to_kiosk_type:'Island',disposition:'warehouse'};
 assert.equal(UnitOperations.normalize({...operation,maintenance_cost_pence:1}).maintenance_cost_pence,2250);
 for(const patch of [{from_kiosk_type:''},{to_kiosk_type:''},{disposition:''},{disposition:'sold',buyer:''},{maintenance_hours:'-1'},{design_charge:'NaN'},{maintenance_hours:'10001'},{type:'unknown'}])assert.throws(()=>UnitOperations.normalize({...operation,...patch}));
 const state=setup();saveIssue(state,1,null,body(operation));assert.equal(readUnits(state)[0].issues[0].operation.from_kiosk_type,'Counter');assert.equal(readUnits(state)[0].details['Kiosk type'],'Old');
 assert.throws(()=>saveIssue(state,1,null,{...body({...operation,type:'closing'}),parts:[{name:'Asset',quantity:1,unit_cost:'1'}]}));
});
test('ordinary issue behaviour stays unchanged',()=>{const state=setup(),values=body(opening);delete values.operation;saveIssue(state,1,null,values);const record=readUnits(state)[0].issues[0];assert.equal(record.operation,null);assert.equal(record.final_cost_pence,12500);});
test('lifecycle records survive offline-to-shared sync with their charges and metadata',async()=>{
 const state=setup(),unit={collection:'maintenance_units',record_id:'1',data:structuredClone(state.get('maintenance_units',1))};
 saveIssue(state,1,null,body(opening));const row={collection:'maintenance_issues',record_id:'1',data:state.get('maintenance_issues',1)};
 const actor={username:'admin',section:'unit_maintenance'},input={format:'delivery-offline-changes-v1',id:randomUUID(),changes:changes([unit],[unit,row],{'maintenance_issues:1':actor})},store=new MemoryStore([unit]);
 assert.equal((await applyChanges(store,{async get(){return null;}},input,'admin')).saved,true);
 const saved=await store.read(['maintenance_units','maintenance_issues','maintenance_route_charges','maintenance_route_trips','maintenance_attachments','maintenance_unit_photos'],readUnits);
 assert.equal(saved[0].issues[0].operation.stock_value_pence,500000);assert.equal(saved[0].issues[0].final_cost_pence,26750);
});
test('kiosk catalogue uses unit types, deduplicates names and saves new types through the API',async()=>{
 const state=setup();state.get('maintenance_units',1).details['Kiosk type']='Y-30';state.set('maintenance_units',2,{id:2,revision:0,details:{'Kiosk type':'  y-30  '}});
 assert.deepEqual(kioskTypes(state),['Y-30']);assert.equal(addKioskType(state,{name:'y-30'}).name,'Y-30');assert.equal(state.rows('maintenance_kiosk_types').length,0);
 const store=new MemoryStore(state.export()),service=new Service({store,files:{async get(){return null;}},local:true});
 const response=await service.handle(new Request('https://site.example/api/maintenance/kiosk-types',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:' Island   4 '})}),{});
 assert.equal(response.status,200);assert.deepEqual((await response.json()).kiosk_types,['Island 4','Y-30']);
 const maintenance=await service.handle(new Request('https://site.example/api/maintenance'),{});assert.deepEqual((await maintenance.json()).kiosk_types,['Island 4','Y-30']);
 const stored=await store.read(['maintenance_kiosk_types'],s=>s.rows('maintenance_kiosk_types'));assert.equal(stored[0].name,'Island 4');
 assert.throws(()=>addKioskType(state,{name:''}));assert.throws(()=>addKioskType(state,{name:'x'.repeat(501)}));
 const cloud=new MemoryStore(),row={collection:'maintenance_kiosk_types',record_id:stored[0].id,data:stored[0]},actor={username:'admin',section:'unit_maintenance'};
 assert.equal((await applyChanges(cloud,{async get(){return null;}},{format:'delivery-offline-changes-v1',id:randomUUID(),changes:changes([],[row],{['maintenance_kiosk_types:'+row.record_id]:actor})},'admin')).saved,true);
 assert.deepEqual(await cloud.read(['maintenance_kiosk_types','maintenance_units'],kioskTypes),['Island 4']);
});
