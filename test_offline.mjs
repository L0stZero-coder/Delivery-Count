import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {randomBytes,pbkdf2Sync,randomUUID} from 'node:crypto';
import {MemoryStore,Files} from './cloud/store.mjs';
import {Authentication} from './cloud/auth.mjs';
import {Service} from './cloud/service.mjs';
import {changes,snapshot,applyChanges,version} from './cloud/offline-sync.mjs';
import {OfflineStore,startOffline} from './cloud/offline-local.mjs';
import * as routes from './cloud/routes.mjs';
import {today,mileageRoute} from './cloud/core.mjs';

const actor={username:'admin',section:'unit_maintenance'};
const row=(collection,id,data)=>({collection,record_id:String(id),data:{...data,id}});
const unit=row('maintenance_units',1,{unit_key:'1',details:{'Units number':'1','Unit name':'Test unit','Post code':'SW1A 1AA'},revision:0});
const issue=(id,request_id=randomUUID())=>row('maintenance_issues',id,{unit:1,description:'Repair',instructions:'',status:'open',priority:'medium',planned_date:today(),raised_date:today(),request_id,revision:0,cost_pence:1000,parts_cost_pence:null,assignees:[],assignee_contact_ids:[]});
const fileStub={async get(){return null;}};
function bundle(base,current){const actors=Object.fromEntries(current.map(row=>[row.collection+':'+row.record_id,actor]));return {format:'delivery-offline-changes-v1',id:randomUUID(),changes:changes(base,current,actors)};}
test('new offline IDs cannot collide with simultaneous cloud records, including trip allocations and charges',async()=>{
    const base=[unit],localIssue=issue(1),offline=new MemoryStore([unit,localIssue]);
    const routing={async matrix(codes){return {matrix:codes.map((_,i)=>codes.map((_,j)=>({distance:i===j?0:1609.344,duration:i===j?0:3600}))),vehicle:{height_m:3.25,loaded_weight_kg:4700}};},async map(){return {unavailable:true};}};
    await offline.write('trip',async state=>{const prepared=routes.prepareRoute(state,{issue_ids:[1],start_name:'Depot',start_postcode:'TW5 9PR',finish_name:'Depot',finish_postcode:'TW5 9PR',rate_per_mile:'0.5',rate_per_hour:'10'}),plan=routes.storeQuote(state,await routes.calculateRoute(prepared,routing));routes.saveTrip(state,{quote_id:plan.quote_id,request_id:randomUUID(),driver:'Test Driver',trip_date:today()});});
    const cloud=new MemoryStore([unit,issue(1)]),input=bundle(base,offline.rows),result=await applyChanges(cloud,fileStub,input,'admin');
    assert.equal(result.saved,true);assert.equal(result.mapping['maintenance_issues:1'],2);
    const state=await cloud.read(['maintenance_issues','maintenance_route_trips','maintenance_route_charges'],state=>state);
    const trip=state.rows('maintenance_route_trips')[0];assert.equal(trip.payload.rate_per_hour,'10');assert.equal(trip.payload.groups[0].issues[0].id,2);assert.equal(trip.payload.stops[0].allocations[0].issue_id,2);
    assert.equal(state.rows('maintenance_route_charges')[0].issue,2);assert.equal(state.rows('maintenance_issues').length,2);
    assert.deepEqual(await applyChanges(cloud,fileStub,input,'admin'),result);assert.equal((await cloud.read(['maintenance_route_charges'],s=>s.rows('maintenance_route_charges'))).length,1);
});
test('offline unit charge assignments are remapped together with their selected units and issue travel',async()=>{
    const freshUnit=row('maintenance_units',2,{unit_key:'offline-new',details:{'Units number':'B','Unit name':'Offline unit','Post code':'UB2 4BD'},revision:0}),freshIssue=issue(2);freshIssue.data.unit=2;freshIssue.data.travel={...mileageRoute(['TW5 9PR','UB2 4BD','TW5 9PR'],[1609.344,1609.344],'0.50'),driver:'Alex',trip_date:today()};for(const leg of freshIssue.data.travel.legs)leg.charge_unit_id=2;
    const offline=new MemoryStore([unit,freshUnit,freshIssue]);
    const routing={async matrix(codes){return {matrix:codes.map((a,i)=>codes.map((b,j)=>({distance:i===j?0:1609.344,duration:i===j?0:3600}))),vehicle:{}};},async map(){return {unavailable:true};}};
    await offline.write('trip',async state=>{const plan=routes.storeQuote(state,await routes.calculateRoute(routes.prepareRoute(state,{issue_ids:[2],charge_units:[2,2],start_name:'Depot',start_postcode:'TW5 9PR',finish_name:'Depot',finish_postcode:'TW5 9PR'}),routing));routes.saveTrip(state,{quote_id:plan.quote_id,driver:'Alex',trip_date:today(),request_id:randomUUID()});});
    const cloudUnit=row('maintenance_units',2,{unit_key:'cloud-existing',details:{},revision:0}),cloud=new MemoryStore([unit,cloudUnit,issue(2)]);
    const result=await applyChanges(cloud,fileStub,bundle([unit],offline.rows),'admin');assert.equal(result.saved,true);
    const mappedUnit=result.mapping['maintenance_units:2'],mappedIssue=result.mapping['maintenance_issues:2'];assert.notEqual(mappedUnit,2);
    const state=await cloud.read(['maintenance_issues','maintenance_route_trips'],state=>state),plan=state.rows('maintenance_route_trips')[0].payload;
    assert.deepEqual(plan.charge_units,[mappedUnit,mappedUnit]);assert.equal(plan.stops[0].charge_unit_id,mappedUnit);assert.equal(plan.unit_charges[0].unit_id,mappedUnit);assert.equal(state.get('maintenance_issues',mappedIssue).travel.legs[0].charge_unit_id,mappedUnit);
});
test('unit deletion flags cannot be injected by an ordinary offline maintenance account',async()=>{
    const base=[unit],after=structuredClone(unit);after.data.deleted_at='2026-12-15T00:00:00Z';after.data.deleted_by='editor';after.data.revision=1;
    const cloud=new MemoryStore(base);await cloud.write('staff',s=>s.insert('accounts',{username:'editor',active:true,permissions:{unit_maintenance:'edit'}}));
    const input=bundle(base,[after]);input.changes[0].actor={username:'editor',section:'unit_maintenance'};
    await assert.rejects(applyChanges(cloud,fileStub,input,'admin'),/administrator/);
    input.changes[0].actor=actor;assert.equal((await applyChanges(cloud,fileStub,input,'admin')).saved,true);
    assert.equal((await cloud.read(['maintenance_units'],s=>s.get('maintenance_units',1))).deleted_at,after.data.deleted_at);
});
test('conflicting edits are preserved until an administrator explicitly chooses a version',async()=>{
    const original=issue(1),local=structuredClone(original),remote=structuredClone(original);local.data.description='Offline repair';local.data.revision++;remote.data.description='Cloud repair';remote.data.revision++;
    const cloud=new MemoryStore([unit,remote]),input=bundle([unit,original],[unit,local]);let result=await applyChanges(cloud,fileStub,input,'admin');assert.equal(result.saved,false);assert.equal(result.conflicts.length,1);
    assert.equal(await cloud.read(['maintenance_issues'],s=>s.get('maintenance_issues',1).description),'Cloud repair');
    input.resolutions={'maintenance_issues:1':{choice:'offline',version:version(remote.data)}};result=await applyChanges(cloud,fileStub,input,'admin');assert.equal(result.saved,true);assert.equal(await cloud.read(['maintenance_issues'],s=>s.get('maintenance_issues',1).description),'Offline repair');
});
test('revoked permissions and account/settings injection cannot be synced',async()=>{
    const account=row('accounts',1,{username:'staff',active:false,permissions:{unit_maintenance:'edit'}}),cloud=new MemoryStore([unit,account]),input=bundle([unit],[unit,issue(1)]);input.changes[0].actor={username:'staff',section:'unit_maintenance'};
    await assert.rejects(applyChanges(cloud,fileStub,input,'admin'),/permission/);
    input.changes=[{collection:'accounts',record_id:'2',before:null,after:{id:2,is_admin:true},actor}];await assert.rejects(applyChanges(cloud,fileStub,input,'admin'),/Invalid/);
});
test('incomplete attachment transfers and broken financial links never commit a partial sync',async()=>{
    const cloud=new MemoryStore([unit]),input=bundle([unit],[unit,issue(1),row('maintenance_attachments',1,{issue:1,digest:'a'.repeat(64),blob_key:'files/'+'a'.repeat(64)})]);await assert.rejects(applyChanges(cloud,fileStub,input,'admin'),/attachment/);assert.equal(await cloud.read(['maintenance_issues'],s=>s.rows('maintenance_issues').length),0);
});
test('local mirror writes are atomic and a restart retains queued records',async()=>{
    const directory=await mkdtemp(join(tmpdir(),'delivery-offline-store-'));try{const path=join(directory,'mirror.json'),store=await new OfflineStore(path).load();await store.accept({records:[unit],synced_at:new Date().toISOString()});store.data.rows.push(issue(1));await store.persist(store.data);const restored=await new OfflineStore(path).load();assert.equal(restored.pending().length,1);assert.equal(restored.data.rows.length,2);assert.ok(JSON.parse(await readFile(path,'utf8')));}finally{await rm(directory,{recursive:true,force:true});}
});
test('real offline service permits cached sign-in and edits, then synchronises to the cloud once',async()=>{
    const directory=await mkdtemp(join(tmpdir(),'delivery-offline-app-')),salt=randomBytes(32),config={username:'admin',algorithm:'pbkdf2-sha256',iterations:100000,salt:salt.toString('base64url'),password_hash:pbkdf2Sync('test-pass',salt,100000,32,'sha256').toString('base64url'),session_secret:randomBytes(32).toString('base64url')},auth=new Authentication({config}),store=new MemoryStore([unit]),files=new Files(join(directory,'cloud-files')),service=new Service({local:true,store,files,auth});let unavailable=false,app;
    let loseSyncReply=false;
    const server=createServer(async(req,res)=>{if(unavailable){res.writeHead(503,{'Content-Type':'text/html'});res.end('Cloud unavailable');return;}const parts=[];for await(const part of req)parts.push(part);const response=await service.handle(new Request('http://127.0.0.1:'+server.address().port+req.url,{method:req.method,headers:req.headers,...(parts.length?{body:Buffer.concat(parts)}:{})}),{});if(loseSyncReply && req.url==='/api/cloud/offline/sync'){loseSyncReply=false;res.writeHead(503,{'Content-Type':'text/html'});res.end('Reply lost after commit');return;}res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const wait=async condition=>{for(let i=0;i<500;i++){if(condition())return;await new Promise(resolve=>setTimeout(resolve,10));}throw Error('Offline state did not settle');};
    try{app=await startOffline({origin:'http://127.0.0.1:'+server.address().port,directory:join(directory,'local'),config,portFile:join(directory,'port.json')});await wait(()=>app.status(true).mode==='online');unavailable=true;await app.reconcile(true);assert.equal(app.status(true).mode,'offline');
        const origin='http://127.0.0.1:'+app.server.address().port,login=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'test-pass'})});assert.equal(login.status,200);const cookie=login.headers.get('Set-Cookie');
        const created=await fetch(origin+'/api/maintenance/units/1/issues',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({description:'Offline repair',request_id:randomUUID(),cost:'25',assignees:[],assignee_contact_ids:[],raised_date:today()})});assert.equal(created.status,200);assert.equal(app.status(true).pending,1);
        assert.equal(await store.read(['maintenance_issues'],s=>s.rows('maintenance_issues').length),0);const epoch=app.status(true).epoch;unavailable=false;loseSyncReply=true;await app.reconcile(true);assert.equal(app.status(true).holding,true);assert.ok((await new OfflineStore(join(directory,'local','mirror.json')).load()).data.inflight);assert.equal(await store.read(['maintenance_issues'],s=>s.rows('maintenance_issues').length),1);
        await app.reconcile(true);assert.equal(app.status(true).mode,'online');assert.equal(app.status(true).pending,0);assert.notEqual(app.status(true).epoch,epoch);assert.equal(await store.read(['maintenance_issues'],s=>s.rows('maintenance_issues').length),1);
        await app.reconcile(true);assert.equal(await store.read(['maintenance_issues'],s=>s.rows('maintenance_issues').length),1);
    }finally{app?.close();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});}
});


test('Essentials image removal sync deletes cloud files after removing metadata and preserves business records',async()=>{
 const key='files/'+'a'.repeat(64),image={collection:'product_images',record_id:'old',data:{blob_key:key}},delivery=row('deliveries',1,{arrival:today(),status:'arrived',boxes:1,revision:0});
 const base=[image,delivery],current=[delivery,{collection:'imports',record_id:'delivery:removed-essentials-images',data:{id:'delivery:removed-essentials-images',keys:[key],count:1}}],removed=[];
 const actors=Object.fromEntries([...base,...current].map(r=>[r.collection+':'+r.record_id,{username:'admin',section:'delivery_tracker'}]));
 const input={format:'delivery-offline-changes-v1',id:randomUUID(),changes:changes(base,current,actors)},cloud=new MemoryStore(base);
 const files={async get(){return null;},async remove(key){removed.push(key);}};
 assert.equal((await applyChanges(cloud,files,input,'admin')).saved,true);
 assert.deepEqual(removed,[key]);assert.equal(await cloud.read(['product_images'],s=>s.rows('product_images').length),0);
 assert.equal(await cloud.read(['deliveries'],s=>s.rows('deliveries').length),1);
 assert.equal((await applyChanges(cloud,files,input,'admin')).saved,true);
 const staff=new MemoryStore([...base,row('accounts',2,{username:'staff',active:true,permissions:{delivery_tracker:'edit'}})]);
 for(const change of input.changes)change.actor.username='staff';
 await assert.rejects(applyChanges(staff,files,{...input,id:randomUUID()},'admin'),/administrator/);
 assert.equal(await staff.read(['product_images'],s=>s.rows('product_images').length),1);
});
