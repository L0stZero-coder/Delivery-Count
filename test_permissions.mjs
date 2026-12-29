import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,pbkdf2Sync,randomUUID} from 'node:crypto';
import {Authentication} from './cloud/auth.mjs';
import {Service} from './cloud/service.mjs';
import {MemoryStore} from './cloud/store.mjs';
import {policy} from './cloud/permissions.mjs';
import {backupNow,migrationUpload} from './cloud/migration.mjs';
import {gunzipSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
async function fixture(){
    const salt=randomBytes(32),config={username:'admin',algorithm:'pbkdf2-sha256',iterations:100000,salt:salt.toString('base64url'),password_hash:pbkdf2Sync('owner-password',salt,100000,32,'sha256').toString('base64url'),session_secret:randomBytes(32).toString('base64url')},store=new MemoryStore(),service=new Service({auth:new Authentication({config}),store,files:{async get(){return Buffer.from('image');}}});
    await store.write('seed',s=>{s.insert('deliveries',{arrival:'2026-12-09',boxes:1,status:'arrived',revision:0});s.insert('products',{name:'Case',model:'iPhone 18',colour:'Black',name_key:'case',model_key:'iphone 18',colour_key:'black'});s.insert('delivery_lines',{delivery:1,product:1,qty:5,box_number:'A1',barcode:'00123',details:{}});s.insert('maintenance_contacts',{name:'Dispatch',name_key:'dispatch',role:'maintenance',active:1});s.insert('maintenance_contacts',{name:'Other',name_key:'other',role:'maintenance',active:1});s.insert('maintenance_units',{details:{'Units number':'1'},revision:0});for(let id=1;id<=2;id++){s.insert('maintenance_issues',{unit:1,description:'Repair',status:'open',assignees:[id===1?'Dispatch':'Other'],assignee_contact_ids:[id],revision:0},id);s.insert('maintenance_attachments',{issue:id,name:'test.png',mime:'image/png',blob_key:'file-'+id},id);}});
    async function request(path,body,cookie){const response=await service.handle(new Request('https://site.example'+path,{...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})}}),{user:{id:'netlify-owner'},ip:'192.0.2.5'});const type=response.headers.get('content-type') || '';return {status:response.status,data:type.includes('json')?await response.json():null,cookie:response.headers.get('Set-Cookie')};}
    const owner=(await request('/api/auth/login',{username:'admin',password:'owner-password'})).cookie;
    const create=async(username,permissions)=>{const created=await request('/api/admin/accounts',{username,password:'staff-password',permissions,active:true},owner);assert.equal(created.status,200);const login=await request('/api/auth/login',{username,password:'staff-password'});assert.equal(login.status,200);return {account:created.data.account,cookie:login.cookie,session:login.data};};
    return {store,service,request,owner,create};
}
test('only an authenticated administrator can delete, list deleted units and restore their complete history',async()=>{
    const f=await fixture(),staff=await f.create('maintenance-editor',{unit_maintenance:'edit'});
    assert.equal((await f.request('/api/maintenance/units/1/delete',{revision:0},staff.cookie)).status,403);
    assert.equal((await f.request('/api/maintenance/units/deleted',undefined,staff.cookie)).status,403);
    assert.equal((await f.request('/api/maintenance/units/1/delete',{revision:0})).status,401);
    assert.equal((await f.request('/api/maintenance/units/1/delete',{revision:99},f.owner)).status,409);
    const before=(await f.request('/api/maintenance',undefined,f.owner)).data.units[0];
    assert.equal((await f.request('/api/maintenance/units/1/delete',{revision:0},f.owner)).status,200);
    assert.equal((await f.request('/api/maintenance',undefined,f.owner)).data.units.length,0);
    assert.equal((await f.request('/api/dispatch/summary',undefined,f.owner)).data.pending_count,0);
    const deleted=(await f.request('/api/maintenance/units/deleted',undefined,f.owner)).data.units[0];
    assert.equal(deleted.issue_count,2);assert.equal(deleted.deleted_by,'admin');
    assert.equal((await f.request('/api/maintenance/units/1/restore',{revision:deleted.revision},staff.cookie)).status,403);
    assert.equal((await f.request('/api/maintenance/units/1/restore',{revision:0},f.owner)).status,409);
    assert.equal((await f.request('/api/maintenance/units/1/issues',{description:'Not allowed',request_id:randomUUID()},f.owner)).status,400);
    assert.equal((await f.request('/api/maintenance/units/1/restore',{revision:deleted.revision},f.owner)).status,200);
    const restored=(await f.request('/api/maintenance',undefined,f.owner)).data.units[0];assert.deepEqual(restored.issues,before.issues);assert.deepEqual(restored.details,before.details);assert.equal(restored.revision,2);
    assert.equal((await f.request('/api/maintenance/units/deleted',undefined,f.owner)).data.units.length,0);
});
test('delivery-only account cannot read other sections, mutate deliveries, or administer accounts',async()=>{const f=await fixture(),user=await f.create('imran',{delivery_tracker:'view'});assert.equal(user.session.landing_path,'/');assert.deepEqual(user.session.pages.map(page=>page.key),['delivery_tracker']);for(const path of ['/api/history','/api/deliveries'])assert.equal((await f.request(path,undefined,user.cookie)).status,200);for(const path of ['/api/admin/accounts','/api/cloud/settings','/api/maintenance','/api/dispatch','/api/dispatch/summary','/api/activity','/api/maintenance/attachments/1'])assert.equal((await f.request(path,undefined,user.cookie)).status,403,path);for(const path of ['/api/deliveries','/api/admin/accounts','/api/cloud/backup','/api/deliveries/1/status','/api/essentials/'+ 'a'.repeat(64)+'/image'])assert.equal((await f.request(path,{},user.cookie)).status,403,path);});
test('Dispatch preset permits all operational sections and excludes admin/cloud settings',async()=>{const f=await fixture(),permissions=Object.fromEntries(policy.filter(item=>!item.admin_only).map(item=>[item.key,'edit'])),user=await f.create('dispatch',permissions);assert.equal(user.session.pages.length,4);for(const path of ['/api/history','/api/maintenance','/api/dispatch','/api/activity'])assert.equal((await f.request(path,undefined,user.cookie)).status,200,path);for(const path of ['/api/admin/accounts','/api/cloud/settings','/api/cloud/migrate'])assert.equal((await f.request(path,path.endsWith('migrate')?{}:undefined,user.cookie)).status,403,path);const task=await f.request('/api/dispatch/tasks',{title:'Prepare shipment',request_id:randomUUID()},user.cookie);assert.equal(task.status,200);});
test('account updates, password resets and deactivation revoke previous sessions immediately',async()=>{const f=await fixture(),user=await f.create('staff',{delivery_tracker:'edit'});let update=await f.request('/api/admin/accounts/'+user.account.id,{...user.account,permissions:{dispatch_tasks:'view'},password:'new-password'},f.owner);assert.equal(update.status,200);assert.equal((await f.request('/api/history',undefined,user.cookie)).status,401);assert.equal((await f.request('/api/auth/login',{username:'staff',password:'staff-password'})).status,401);const login=await f.request('/api/auth/login',{username:'STAFF',password:'new-password'});assert.equal(login.status,200);assert.equal(login.data.landing_path,'/dispatch');assert.equal((await f.request('/api/history',undefined,login.cookie)).status,403);assert.equal((await f.request('/api/admin/accounts/'+user.account.id,{...user.account,permissions:{delivery_tracker:'view'}},f.owner)).status,409);update=await f.request('/api/admin/accounts/'+user.account.id,{...update.data.account,active:false},f.owner);assert.equal(update.status,200);assert.equal((await f.request('/api/auth/session',undefined,login.cookie)).data.authenticated,false);assert.equal((await f.request('/api/auth/login',{username:'staff',password:'new-password'})).status,401);});
test('reserved administrator, duplicate usernames and attempted permission escalation are blocked; hashes never leave admin API',async()=>{const f=await fixture();await f.create('imran',{delivery_tracker:'view'});for(const username of ['admin','ADMIN'])assert.equal((await f.request('/api/admin/accounts',{username,password:'test',permissions:{delivery_tracker:'view'}},f.owner)).status,400);assert.equal((await f.request('/api/admin/accounts',{username:'IMRAN',password:'test',permissions:{delivery_tracker:'view'}},f.owner)).status,409);for(const values of [{permissions:{admin_settings:'edit'}},{permissions:{cloud_settings:'view'}},{permissions:{delivery_tracker:'view'},is_admin:true},{permissions:{}}])assert.equal((await f.request('/api/admin/accounts',{username:'other',password:'test',...values},f.owner)).status,400);const list=await f.request('/api/admin/accounts',undefined,f.owner);assert.equal(list.status,200);assert.ok(!JSON.stringify(list.data).includes('password_hash'));assert.ok(!JSON.stringify(list.data).includes('salt'));});
test('Dispatch-only access cannot enumerate attachments belonging to other maintenance issues',async()=>{const f=await fixture(),user=await f.create('dispatch-only',{dispatch_tasks:'view'});assert.equal((await f.request('/api/maintenance/attachments/1',undefined,user.cookie)).status,200);assert.equal((await f.request('/api/maintenance/attachments/2',undefined,user.cookie)).status,403);});
test('uploads and background jobs cannot bypass section and account ownership checks',async()=>{const f=await fixture(),user=await f.create('uploader',{delivery_tracker:'edit'});assert.equal((await f.request('/api/uploads/start',{target:'/api/maintenance/issues/1/attachments',size:10},user.cookie)).status,403);const upload=await f.request('/api/uploads/start',{target:'/api/deliveries?arrival=2026-12-09&boxes=1&extension=.xlsx',size:10},user.cookie);assert.equal(upload.status,200);const other=await f.create('other-uploader',{delivery_tracker:'edit'});assert.equal((await f.request('/api/uploads/'+upload.data.upload_id+'/0',{},other.cookie)).status,403);const id=randomUUID();await f.store.write('job',s=>s.set('jobs',id,{id,owner:'uploader',kind:'route',state:'ready',result:{plan:{private:true}}}));assert.equal((await f.request('/api/jobs/'+id,undefined,user.cookie)).status,403);});

test('account backups include credentials privately and legacy migration preserves existing cloud accounts',async()=>{const f=await fixture();await f.create('imran',{delivery_tracker:'view'});const account=await f.store.read(['accounts'],s=>s.rows('accounts')[0]);const store=new MemoryStore([{collection:'accounts',record_id:String(account.id),data:account}]),values=new Map(),files={async set(key,value){values.set(key,Buffer.from(value));},async get(key){return values.get(key);}};const backup=await backupNow(store,files,true);const snapshot=JSON.parse(gunzipSync(values.get(backup.path || await store.read(['backups'],s=>s.rows('backups')[0].blob_key))));assert.ok(JSON.stringify(snapshot).includes(account.password_hash));
const records=[{collection:'accounts',record_id:'1',data:{...account,password_hash:'A'.repeat(43)}},{collection:'accounts',record_id:'2',data:{...account,id:2,username:'newstaff',username_key:'newstaff'}}];
const manifest={format:'delivery-count-native-v1',source_id:'a'.repeat(64),records,files:[]};const python=process.platform==='win32'?'.venv/Scripts/python.exe':'python3';const zip=spawnSync(python,['-c',"import io,json,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,'w'); z.writestr('manifest.json',sys.stdin.buffer.read()); z.close(); sys.stdout.buffer.write(b.getvalue())"],{input:JSON.stringify(manifest),windowsHide:true});assert.equal(zip.status,0);const result=await migrationUpload(store,files,zip.stdout);assert.equal(result.complete,true);const accounts=await store.read(['accounts'],s=>s.rows('accounts'));assert.equal(accounts.length,2);assert.equal(accounts.find(row=>row.username==='imran').password_hash,account.password_hash);assert.equal(accounts.find(row=>row.username==='newstaff').permissions.delivery_tracker,'view');
});

test('application-only access is explicit, fails closed without authentication, and retains every account check',async()=>{const f=await fixture(),user=await f.create('imran',{delivery_tracker:'view'}),previous=process.env.DELIVERY_ACCESS_MODE;const request=(path,cookie)=>new Request('https://site.example'+path,{headers:cookie?{Cookie:cookie}:{}});try{delete process.env.DELIVERY_ACCESS_MODE;assert.equal((await f.service.handle(request('/api/history',user.cookie))).status,401);process.env.DELIVERY_ACCESS_MODE='app-login';const anonymous=await f.service.handle(request('/api/history'));assert.equal(anonymous.status,401);assert.equal((await anonymous.json()).code,'LOGIN_REQUIRED');assert.equal((await f.service.handle(request('/api/history',user.cookie))).status,200);assert.equal((await f.service.handle(request('/api/admin/accounts',user.cookie))).status,403);assert.equal((await new Service({store:f.store}).handle(request('/api/history',user.cookie))).status,401);}finally{if(previous===undefined)delete process.env.DELIVERY_ACCESS_MODE;else process.env.DELIVERY_ACCESS_MODE=previous;}});

test('admin can delete and restore a planned repair without deleting media',async()=>{const f=await fixture(),staff=await f.create('editor',{unit_maintenance:'edit'});assert.equal((await f.request('/api/maintenance/issues/1/delete',{revision:0},staff.cookie)).status,403);assert.equal((await f.request('/api/maintenance/issues/1/delete',{revision:0},f.owner)).status,200);const units=(await f.request('/api/maintenance',undefined,f.owner)).data.units;assert.equal(units[0].issues.length,1);assert.equal((await f.request('/api/dispatch/summary',undefined,f.owner)).data.pending_count,0);const removed=(await f.request('/api/maintenance/issues/deleted',undefined,f.owner)).data.issues;assert.equal(removed.length,1);assert.equal((await f.request('/api/maintenance/issues/1/restore',{revision:1},f.owner)).status,200);assert.equal((await f.request('/api/maintenance',undefined,f.owner)).data.units[0].issues.length,2);assert.equal(await f.store.read(['maintenance_attachments'],s=>s.rows('maintenance_attachments').length),2);});

test('shared phone API obeys delivery view and edit permissions',async()=>{const f=await fixture(),viewer=await f.create('phone-viewer',{delivery_tracker:'view'}),editor=await f.create('phone-editor',{delivery_tracker:'edit'}),body={entries:[{imei:'001234567890123',name:'Phone',cost:'100',price:'150',wholesale_price:'120',min_price:'110',b2c_price:'160'}]};assert.equal((await f.request('/api/mobile-phones',undefined,viewer.cookie)).status,200);assert.equal((await f.request('/api/mobile-phones',body,viewer.cookie)).status,403);assert.equal((await f.request('/api/mobile-phones',body,editor.cookie)).status,200);assert.equal((await f.request('/api/mobile-phones',undefined,viewer.cookie)).data.entries.length,1);});


test('delivery deletion excludes stock and history, preserves lines, and Undo restores it',async()=>{
 const f=await fixture(),viewer=await f.create('read-stock',{edit_deliveries:'view'}),editor=await f.create('edit-stock',{edit_deliveries:'edit'});
 const values={revision:0,previous_arrival:'2026-12-09',previous_boxes:1,previous_status:'arrived'};
 assert.equal((await f.request('/api/deliveries/1/delete',values,viewer.cookie)).status,403);
 assert.equal((await f.request('/api/deliveries/1/delete',{...values,revision:99},editor.cookie)).status,409);
 assert.equal((await f.request('/api/deliveries/1/delete',values,editor.cookie)).status,200);
 assert.equal((await f.request('/api/history',undefined,f.owner)).data.rows.length,0);
 assert.equal((await f.request('/api/deliveries',undefined,f.owner)).data.deliveries.length,0);
 assert.equal(await f.store.read(['delivery_lines'],s=>s.rows('delivery_lines').length),1);
 assert.equal((await f.request('/api/deliveries/1/delete',values,editor.cookie)).status,409);
 const activity=(await f.request('/api/activity',undefined,f.owner)).data.activity.find(row=>row.kind==='delete');
 assert.equal((await f.request('/api/activity/'+activity.id+'/undo',{},editor.cookie)).status,200);
 assert.equal((await f.request('/api/history',undefined,f.owner)).data.total,5);
 assert.equal((await f.request('/api/deliveries',undefined,f.owner)).data.deliveries[0].status,'arrived');
});

test('Essentials cleanup removes only image records and unshared files, and is retryable',async()=>{
 const f=await fixture(),staff=await f.create('stock-editor',{delivery_tracker:'edit'}),removed=[];
 const first='files/'+'a'.repeat(64),shared='files/'+'b'.repeat(64);
 f.service.files.remove=async key=>removed.push(key);
 await f.store.write('seed-images',s=>{
  s.set('product_images','first',{blob_key:first});s.set('product_images','shared',{blob_key:shared});
  s.set('maintenance_unit_photos','1',{unit:1,blob_key:shared});
 });
 assert.equal((await f.request('/api/essentials/remove-images',{},staff.cookie)).status,403);
 assert.equal((await f.request('/api/essentials/remove-images',{},f.owner)).status,200);
 assert.deepEqual(removed,[first]);
 assert.equal(await f.store.read(['product_images'],s=>s.rows('product_images').length),0);
 assert.equal(await f.store.read(['products','delivery_lines','maintenance_unit_photos'],s=>s.rows('products').length+s.rows('delivery_lines').length+s.rows('maintenance_unit_photos').length),3);
 assert.equal((await f.request('/api/essentials',undefined,f.owner)).status,404);
 assert.equal((await f.request('/api/essentials/remove-images',{},f.owner)).data.removed_images,2);
});


test('Unit Tracker shares delivery permissions and forbids status edits for a viewer',async()=>{
 const f=await fixture(),viewer=await f.create('transfers-viewer',{delivery_tracker:'view'}),editor=await f.create('transfers-editor',{delivery_tracker:'edit'}),maintenance=await f.create('transfers-other',{unit_maintenance:'edit'});
 const {importOrders}=await import('./cloud/unit-tracker.mjs');
 await f.store.write('seed-transfer',state=>importOrders(state,[{date:'2026-12-29',reference:'TR_1',from_store:'Warehouse',to_store:'172',net_transfer_value:'1',note:'',status:'Dispatched',stock_type:'Internal Stock',approved_by:'Manager',unit_check:'',parcels:[{courier:'FedEx',number:'123456789012',status:'Not checked',checked_at:''}]}],'test'));
 const read=await f.request('/api/unit-tracker',undefined,viewer.cookie);assert.equal(read.status,200);assert.equal(read.data.orders.length,1);
 assert.equal((await f.request('/api/unit-tracker',undefined,maintenance.cookie)).status,403);
 const order=read.data.orders[0],values={revision:order.revision,parcels:order.parcels.map(p=>({...p,status:'Delivered'}))};
 assert.equal((await f.request('/api/unit-tracker/'+order.id+'/status',values,viewer.cookie)).status,403);
 assert.equal((await f.request('/api/unit-tracker/'+order.id+'/status',values,editor.cookie)).status,200);
 assert.equal((await f.request('/api/unit-tracker',undefined,viewer.cookie)).data.orders[0].parcels[0].status,'Delivered');
});
