import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes,pbkdf2Sync} from 'node:crypto';
import {Authentication} from './cloud/auth.mjs';
import {DPDSettings} from './cloud/dpd-settings.mjs';
import {startOffline} from './cloud/offline-local.mjs';

test('DPD credentials remain private, survive restart and require revision and matching secret on rotation',async()=>{
 const folder=await mkdtemp(join(tmpdir(),'dpd-settings-')),path=join(folder,'dpd.json'),store=new DPDSettings(path);
 try{
  assert.equal((await store.status()).credentials_saved,false);
  const saved=await store.save({revision:0,environment:'production',api_key:'sample-dpd-key',secret_key:'sample-dpd-secret'});
  assert.equal(saved.configured,true);assert.equal(saved.tracking_connected,false);
  assert.ok(!JSON.stringify(saved).includes('sample-dpd'));
  assert.equal((await new DPDSettings(path).status()).secret_key_saved,true);
  await store.save({revision:1,environment:'production',api_key:'',secret_key:''});
  assert.equal((await store.read()).secret_key,'sample-dpd-secret');
  await assert.rejects(store.save({revision:1,environment:'production'}),/changed/);
  const changed=await store.save({revision:2,environment:'production',api_key:'replacement'});
  assert.equal(changed.secret_key_saved,false);assert.equal(changed.configured,false);
  await assert.rejects(store.save({revision:3,environment:'invalid',api_key:'key'}),/Production or Test/);
 }finally{await rm(folder,{recursive:true,force:true});}
});

test('local DPD settings require admin, reject cross-site writes and never modify shared records',async()=>{
 const folder=await mkdtemp(join(tmpdir(),'dpd-local-')),salt=randomBytes(32),config={username:'admin',algorithm:'pbkdf2-sha256',iterations:100000,salt:salt.toString('base64url'),password_hash:pbkdf2Sync('test-pass',salt,100000,32,'sha256').toString('base64url'),session_secret:randomBytes(32).toString('base64url')};
 const staffAccount={...config,id:1,username:'tracker',username_key:'tracker',revision:0,active:true,is_admin:false,permissions:{delivery_tracker:'edit'}};
 const accountRow={collection:'accounts',record_id:'1',data:staffAccount};
 await writeFile(join(folder,'mirror.json'),JSON.stringify({base:[accountRow],rows:[accountRow],actors:{},synced_at:'2026-12-30',batch_id:'test',epoch:'test',resolutions:{}}));
 const store=new DPDSettings(join(folder,'private','dpd.json'));
 const app=await startOffline({origin:'http://127.0.0.1:1',directory:folder,config,portFile:join(folder,'port.json'),dpdSettings:store}),origin='http://127.0.0.1:'+app.server.address().port,path='/api/unit-tracker/browser-agent/dpd';
 const request=async(path,body,cookie,headers={})=>{const r=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')};};
 try{
  assert.equal((await request(path)).status,401);
  const admin=(await request('/api/auth/login',{username:'admin',password:'test-pass'})).cookie;
  const staff='delivery_session='+new Authentication().session(staffAccount,undefined,config);
  assert.equal((await request(path,undefined,staff)).status,403);
  assert.equal((await request(path,{revision:0,environment:'production',api_key:'sample-key'},staff)).status,403);
  const before=await readFile(join(folder,'mirror.json'),'utf8');
  const input={revision:0,environment:'production',api_key:'sample-key',secret_key:'sample-secret'};
  assert.equal((await request(path,input,admin,{Origin:'https://attacker.example'})).status,403);
  const saved=await request(path,input,admin);assert.equal(saved.status,200);assert.equal(saved.data.credentials_saved,true);assert.ok(!JSON.stringify(saved.data).includes('sample-'));
  assert.equal((await request(path,undefined,admin)).data.secret_key_saved,true);
  assert.equal(await readFile(join(folder,'mirror.json'),'utf8'),before);
 }finally{app.close();await rm(folder,{recursive:true,force:true});}
});
