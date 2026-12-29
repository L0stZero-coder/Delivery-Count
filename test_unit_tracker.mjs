import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {MemoryStore,Records} from './cloud/store.mjs';
import {Service} from './cloud/service.mjs';
import {readTransfers,importOrders,updateStatus,read,collection} from './cloud/unit-tracker.mjs';
import {changes,applyChanges} from './cloud/offline-sync.mjs';
const require=createRequire(import.meta.url),XLSX=require('xlsx'),Core=require('./unit-tracker-core.js');
const headers=['Date','Reference','From Store','To Store','Net Transfer Value','Note','Status','Stock Type','Approved By','Unit Check','Tracking'];
const source=[headers,
 ['2026-12-29','TR_2','Warehouse','172',125.75,'Internal note','Dispatched','Internal Stock','Manager','','FedEx 123456789012, FedEx 123456789013'],
 ['2026-12-28','TR_1','Warehouse','173',0,'External note','Dispatched','External Stock','Manager','','DPD 00123456789012'],
 ['2026-12-27','TR_3','Warehouse','174',7,'Private','Pending','Internal Stock','Manager','','']];
function workbook(rows=source,type='xlsx'){const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),'transfers');return XLSX.write(book,{type:'buffer',bookType:type});}
test('CSV and XLSX imports retain all orders, exact tracking digits and requested reporting rules',async()=>{
 for(const extension of ['xlsx','csv']){
  const items=await readTransfers(workbook(source,extension),'.'+extension),state=new Records();
  assert.equal(items.length,3);assert.equal(items[0].parcels.length,2);assert.equal(items[1].parcels[0].number,'00123456789012');
  assert.equal(items[0].net_transfer_value,'125.75');assert.equal(items[1].net_transfer_value,'0');
  assert.deepEqual(importOrders(state,items,'test.'+extension),{saved:true,added:3,updated:0,unchanged:0,total:3});
  const rows=read(state).orders,report=rows.map(Core.reportValues);
  assert.equal(Core.columns.length,13);assert.equal(report[0][5],'');assert.equal(report[1][5],'External note');
  assert.equal(report[0][9],'UNKOWN');assert.equal(report[2][9],'');assert.deepEqual(report[2].slice(10),['','','']);
  assert.equal(report[0][10],'Not checked');assert.equal(report[1][11],'DPD');
  const csv=XLSX.read(Buffer.from(Core.csv(rows)),{type:'buffer',raw:true}),saved=XLSX.utils.sheet_to_json(csv.Sheets[csv.SheetNames[0]],{header:1,raw:true});
  assert.deepEqual(saved[0],Core.columns);assert.equal(saved[2][12],'00123456789012');assert.equal(saved.length,4);
 }
});
test('re-import updates a reference, preserves matching parcel statuses and clears removed tracking',async()=>{
 const items=await readTransfers(workbook(),'.xlsx'),state=new Records();importOrders(state,items,'a');
 const order=read(state).orders[0];updateStatus(state,order.id,{revision:0,parcels:order.parcels.map((parcel,index)=>({...parcel,status:index?'In transit':'Delivered'}))},{username:'tester'});
 const saved=state.get(collection,order.id);assert.match(Core.deliveryStatus(saved),/123456789012: Delivered/);assert.ok(saved.parcels[0].checked_at);assert.equal(saved.parcels[0].checked_by,'tester');
 assert.throws(()=>updateStatus(state,order.id,{revision:0,parcels:saved.parcels}),/changed/);
 assert.equal(importOrders(state,items,'b').unchanged,3);assert.equal(state.get(collection,order.id).parcels[0].status,'Delivered');
 items[0].to_store='200';assert.equal(importOrders(state,items,'c').updated,1);assert.equal(state.rows(collection).length,3);
 items[0].parcels=[];importOrders(state,items,'d');assert.deepEqual(Core.reportValues(state.get(collection,order.id)).slice(10),['','','']);
});
test('unsafe numeric identifiers, missing headers and conflicting duplicate references fail atomically',async()=>{
 await assert.rejects(readTransfers(workbook([['Date'],['x']]),'.xlsx'),/Missing column/);
 const duplicate=structuredClone(source);duplicate.push([...source[1]]);duplicate.at(-1)[3]='different';await assert.rejects(readTransfers(workbook(duplicate),'.xlsx'),/Conflicting duplicate/);
 const unsafe=structuredClone(source);unsafe[1][10]=123456789012345680;await assert.rejects(readTransfers(workbook(unsafe),'.xlsx'),/saved as text/);
 assert.match(Core.csv([{...Object.fromEntries(['date','reference','from_store','to_store','net_transfer_value','note','status','stock_type','approved_by','unit_check'].map(k=>[k,''])),reference:'=1+1',parcels:[]}]),/"'=1\+1"/);
});
test('courier links use official hosts and preserve parcel identifiers',()=>{
 assert.match(Core.trackingUrl(Core.parseTracking('FedEx 123456789012')[0]),/^https:\/\/www.fedex.com\//);
 assert.equal(Core.trackingUrl(Core.parseTracking('DPD 00123456789012')[0]),'https://track.dpd.co.uk/parcels/00123456789012');
 assert.equal(Core.trackingUrl({courier:'other',number:'123'}),'');assert.deepEqual(Core.parseTracking(''),[]);
});
test('chunked transfer imports finish through the normal native upload service',async()=>{
 const store=new MemoryStore(),values=new Map(),pending=[],files={async set(k,v){values.set(k,v);},async get(k){return values.get(k);}},service=new Service({local:true,store,files}),context={waitUntil:promise=>pending.push(promise)};
 async function request(path,data,binary=false){const response=await service.handle(new Request('https://example.test'+path,{method:'POST',headers:{'Content-Type':binary?'application/octet-stream':'application/json'},body:binary?data:JSON.stringify(data)}),context);assert.equal(response.status<300,true,await response.clone().text());return response.json();}
 const data=workbook(),upload=await request('/api/uploads/start',{target:'/api/unit-tracker/import?extension=.xlsx&name=example.xlsx',size:data.length});
 await request('/api/uploads/'+upload.upload_id+'/0',data,true);const result=await request('/api/uploads/'+upload.upload_id+'/complete',{});
 while(pending.length)await Promise.all(pending.splice(0));
 const job=await service.jobs.read(result.job_id,context);assert.equal(job.state,'ready');assert.equal(job.result.added,3);assert.equal(await store.read([collection],s=>s.rows(collection).length),3);
});
test('shared transfer orders sync offline edits and reject conflicting cloud versions',async()=>{
 const state=new Records();importOrders(state,await readTransfers(workbook(),'.xlsx'),'test');
 const base=state.export(),id=read(state).orders[0].id;
 updateStatus(state,id,{revision:0,parcels:state.get(collection,id).parcels.map(p=>({...p,status:'Delivered'}))},{username:'admin'});
 const actors=Object.fromEntries(state.export().map(r=>[r.collection+':'+r.record_id,{username:'admin',section:'delivery_tracker'}])),input={format:'delivery-offline-changes-v1',id:randomUUID(),changes:changes(base,state.export(),actors)},cloud=new MemoryStore(base);
 assert.equal((await applyChanges(cloud,{},input,'admin')).saved,true);assert.equal(await cloud.read([collection],s=>s.get(collection,id).parcels[0].status),'Delivered');
 const conflict=new MemoryStore(base);await conflict.write('concurrent',s=>updateStatus(s,id,{revision:0,parcels:s.get(collection,id).parcels.map(p=>({...p,status:'Delayed'}))},{username:'other'}));
 assert.equal((await applyChanges(conflict,{},input,'admin')).saved,false);
});
