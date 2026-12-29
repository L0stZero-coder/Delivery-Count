import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {MemoryStore,Records} from './cloud/store.mjs';
import {Service} from './cloud/service.mjs';
import {readTransfers,unitDirectory,collection} from './cloud/unit-tracker.mjs';
import {changes,applyChanges} from './cloud/offline-sync.mjs';
const require=createRequire(import.meta.url),XLSX=require('xlsx'),Core=require('./unit-tracker-core.js'),Parser=require('./unit-tracker-import.js');
const headers=['Date','Reference','From Store','To Store','Net Transfer Value','Note','Status','Stock Type','Approved By','Unit Check','Tracking'];
const source=[headers,
 ['2026-12-29','TR_2','Warehouse','172',125.75,'Internal note','Dispatched','Internal Stock','Manager','','FedEx 123456789012, FedEx 123456789013'],
 ['2026-12-28','TR_1','Warehouse','173',0,'External note','Dispatched','External Stock','Manager','','DPD 00123456789012'],
 ['2026-12-27','TR_3','Warehouse','174',7,'Private','Pending','Internal Stock','Manager','','']];
function workbook(rows=source,type='xlsx'){const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),'transfers');return XLSX.write(book,{type:'buffer',bookType:type});}

test('temporary CSV and XLSX reports preserve identifiers, box counts and reporting rules',async()=>{
 for(const extension of ['xlsx','csv']){
  const rows=Parser.orders(workbook(source,extension),'.'+extension,XLSX);
  assert.equal(rows.length,3);assert.equal(rows[0].parcels.length,2);assert.equal(rows[1].parcels[0].number,'00123456789012');
  const report=rows.map(Core.reportValues);
  assert.equal(Core.columns.length,15);assert.ok(!Core.columns.includes('Approved by'));assert.deepEqual(Core.columns.slice(8,10),['Manager','GM']);
  assert.equal(report[0][5],'');assert.equal(report[1][5],'External note');assert.equal(report[0][10],'UNKNOWN');assert.equal(report[2][10],'');
  assert.deepEqual(report[2].slice(11),['','','',0]);assert.deepEqual(report.map(row=>row[14]),[2,1,0]);
  const csv=XLSX.read(Buffer.from(Core.csv(rows)),{type:'buffer',raw:true}),saved=XLSX.utils.sheet_to_json(csv.Sheets[csv.SheetNames[0]],{header:1,raw:true});
  assert.deepEqual(saved[0],Core.columns);assert.equal(saved[2][13],'00123456789012');assert.equal(saved.length,4);
 }
});
test('new import replaces the temporary list and never merges prior order statuses',()=>{
 const old=Parser.orders(workbook(),'.xlsx',XLSX);old[0].parcels[0].status='Delivered';
 const next=Parser.orders(workbook([headers,source[1]]),'.xlsx',XLSX);assert.equal(next.length,1);assert.equal(next[0].parcels[0].status,'Not checked');assert.equal(old.length,3);
});
test('Manager and GM match destination Units, including updated names and ambiguous-number handling',()=>{
 const state=new Records();state.insert('maintenance_units',{details:{'Units number':'172','Unit name':'Example','Manager':'Current Manager','GM':'Current GM'},revision:0});
 const rows=Core.assignUnits([{to_store:'Unit 0172'},{to_store:'Example'},{to_store:'Unknown'}],unitDirectory(state));
 assert.deepEqual(rows.map(row=>[row.manager,row.gm]),[['Current Manager','Current GM'],['Current Manager','Current GM'],['','']]);
 state.get('maintenance_units',1).details.Manager='Updated Manager';assert.equal(Core.assignUnits(rows,unitDirectory(state))[0].manager,'Updated Manager');
 state.insert('maintenance_units',{details:{'Units number':'172','Unit name':'Other','Manager':'Other'}});assert.equal(Core.assignUnits([{to_store:'172'}],unitDirectory(state))[0].manager,'');
});
test('unsafe numeric identifiers, invalid workbooks and conflicting references fail without replacing the previous report',async()=>{
 await assert.rejects(readTransfers(workbook([['Date'],['x']]),'.xlsx'),/Missing column/);
 const duplicate=structuredClone(source);duplicate.push([...source[1]]);duplicate.at(-1)[3]='different';await assert.rejects(readTransfers(workbook(duplicate),'.xlsx'),/Conflicting duplicate/);
 const unsafe=structuredClone(source);unsafe[1][10]=123456789012345680;await assert.rejects(readTransfers(workbook(unsafe),'.xlsx'),/saved as text/);
 assert.equal(Core.reportValues({parcels:Core.parseTracking('FedEx 123456789012, 123456789012'),status:'',stock_type:''}).at(-1),1);
 assert.match(Core.trackingUrl(Core.parseTracking('FedEx 123456789012')[0]),/^https:\/\/www.fedex.com\//);
 assert.equal(Core.trackingUrl(Core.parseTracking('DPD 00123456789012')[0]),'https://track.dpd.co.uk/parcels/00123456789012');
});
test('retired save and chunk-upload paths cannot retain a file or new database record',async()=>{
 const store=new MemoryStore(),files={async set(){throw Error('File must not be stored');}},service=new Service({local:true,store,files});
 for(const [path,data,kind] of [['/api/unit-tracker/import?extension=.xlsx',workbook(),'application/octet-stream'],['/api/unit-tracker/x/status','{}','application/json'],['/api/uploads/start',JSON.stringify({target:'/api/unit-tracker/import?extension=.xlsx',size:123}),'application/json']]){
  const response=await service.handle(new Request('https://example.test'+path,{method:'POST',headers:{'Content-Type':kind},body:data}));assert.ok([400,410].includes(response.status));
 }
 assert.equal(store.rows.length,0);
});
test('administrator cleanup removes old stored transfers and its sync marker purges cloud copies',async()=>{
 const old={collection,record_id:'old',data:{reference:'old'}},cloud=new MemoryStore([old]),current=[{collection:'imports',record_id:'delivery:temporary-unit-tracker',data:{enabled:true}}];
 const actor={username:'admin',section:'delivery_tracker'},actors={[collection+':old']:actor,'imports:delivery:temporary-unit-tracker':actor};
 const input={format:'delivery-offline-changes-v1',id:randomUUID(),changes:changes([old],current,actors)};
 assert.equal((await applyChanges(cloud,{},input,'admin')).saved,true);assert.equal(await cloud.read([collection],s=>s.rows(collection).length),0);
});
