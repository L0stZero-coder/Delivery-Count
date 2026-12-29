import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,rm,readFile,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,pbkdf2Sync} from 'node:crypto';
import {BrowserTrackingAgent,classifyPage,uniqueParcels,readParcel} from './cloud/browser-tracker.mjs';
import {startOffline} from './cloud/offline-local.mjs';
const Core=createRequire(import.meta.url)('./unit-tracker-core.js');
const fedex={courier:'FedEx',number:'123456789012'},dpd={courier:'DPD',number:'00123456789012'};
const snapshot=(parcel,text,statusNodes=[])=>({url:Core.trackingUrl(parcel),title:'Track your parcel',text:parcel.number+'\n'+text,numberPresent:true,statusNodes});

test('only a current parcel status is accepted, never generic delivered text or future milestones',()=>{
    assert.equal(classifyPage(snapshot(fedex,'FAQ: What does delivered mean? Expected delivery tomorrow.'),fedex).verified,false);
    assert.equal(classifyPage(snapshot(fedex,'Timeline',[{text:'Delivered',current:false}]),fedex).verified,false);
    assert.equal(classifyPage({...snapshot(fedex,'Delivered',[{text:'Delivered',current:true}]),numberPresent:false},fedex).verified,false);
    assert.equal(classifyPage(snapshot(fedex,'Delivered',[{text:'Delivered Tuesday, 29 December',current:true}]),fedex).status,'Delivered');
    assert.equal(classifyPage(snapshot(dpd,'Current status:\nOut for delivery'),dpd).status,'Out for delivery');
    assert.equal(classifyPage(snapshot(fedex,'',[{text:'Delivered',current:true},{text:'In transit',current:true}]),fedex).verified,false);
    assert.equal(classifyPage({...snapshot(fedex,'Delivered',[{text:'Delivered',current:true}]),url:'https://example.test/'},fedex).verified,false);
});
test('access barriers and postcode challenges are flagged, with no challenge completion',()=>{
    assert.equal(classifyPage({...snapshot(fedex,'You do not have permission to view this webpage.'),httpStatus:403},fedex).blocked,true);
    assert.equal(classifyPage(snapshot(dpd,'Verify you are human. CAPTCHA'),dpd).blocked,true);
    assert.equal(classifyPage({...snapshot(dpd,'Enter your postcode to continue'),numberPresent:false},dpd).verified,false);
});
test('deduplication is per courier, rejects arbitrary destinations and bounds each run',async()=>{
    assert.equal(uniqueParcels([fedex,fedex,dpd]).length,2);
    assert.throws(()=>uniqueParcels([{number:'123456789012',courier:'http://internal/'}]),/Invalid/);
    assert.throws(()=>uniqueParcels(Array.from({length:501},(_,n)=>({...fedex,number:String(123456789012+n)}))),/500/);
    assert.equal((await readParcel({}, {courier:'FedEx',number:'https://example.test/'})).verified,false);
});
test('one courier barrier skips subsequent requests, while the other courier can finish',async()=>{
    const opened=[],agent=new BrowserTrackingAgent({delay:0,launch:async()=>({close:async()=>{}}),check:async(_,p)=>{opened.push(p);return p.courier==='FedEx'?{status:'Needs manual check',verified:false,blocked:true,reason:'blocked'}:{status:'Delivered',verified:true};}});
    try{
        const started=agent.start('owner',{parcels:[fedex,fedex,{...fedex,number:'123456789013'},dpd]});
        assert.throws(()=>agent.get('another',started.job_id),/no longer/);
        assert.throws(()=>agent.start('another',{parcels:[dpd]}),/running/);
        await agent.jobs.get(started.job_id).promise;
        const result=agent.get('owner',started.job_id);assert.equal(result.total,3);assert.equal(result.completed,3);assert.equal(result.state,'done');
        assert.equal(opened.length,2);assert.equal(result.results.at(-1).status,'Delivered');
        agent.cancel('owner',started.job_id);assert.equal(agent.jobs.size,0);
    }finally{agent.close();}
});
test('closing a tab or expiring its heartbeat cancels the browser and drops in-memory data',async()=>{
    let time=0,release;const agent=new BrowserTrackingAgent({clock:()=>time,idleMs:10,launch:async()=>({close:async()=>{}}),check:async(_,p,{signal})=>new Promise(resolve=>{release=()=>resolve({status:'Delivered',verified:true});signal.addEventListener('abort',()=>resolve({status:'Needs manual check',verified:false}));})});
    try{const job=agent.start('owner',{parcels:[fedex]});await new Promise(resolve=>setImmediate(resolve));time=11;agent.expire();assert.equal(agent.jobs.size,0);await new Promise(resolve=>setImmediate(resolve));assert.equal(agent.running,null);}finally{release?.();agent.close();}
});
test('results update every duplicate in the report and a failed check preserves an earlier confirmed status',()=>{
    const rows=[{parcels:[{...fedex,status:'Not checked'}]},{parcels:[{...fedex,status:'Delivered',checked_at:'old',checked_by:'admin'}]}];
    Core.mergeTrackingResults(rows,[{...fedex,status:'Needs manual check',verified:false,reason:'blocked'}]);
    assert.equal(rows[0].parcels[0].status,'Needs manual check');assert.equal(rows[1].parcels[0].status,'Delivered');assert.equal(rows[1].parcels[0].checked_at,'old');
    Core.mergeTrackingResults(rows,[{...fedex,status:'Out for delivery',verified:true,checked_at:'new'}]);assert.ok(rows.every(row=>row.parcels[0].status==='Out for delivery'));assert.ok(rows.every(row=>row.parcels[0].checked_by==='Browser agent'));
});
test('local tracking routes require sign-in and keep the offline database file untouched',async()=>{
    const folder=await mkdtemp(join(tmpdir(),'delivery-browser-agent-')),salt=randomBytes(32),config={username:'admin',algorithm:'pbkdf2-sha256',iterations:100000,salt:salt.toString('base64url'),password_hash:pbkdf2Sync('test-pass',salt,100000,32,'sha256').toString('base64url'),session_secret:randomBytes(32).toString('base64url')};
    const mirror={base:[],rows:[],actors:{},synced_at:'2026-12-29',batch_id:'test',epoch:'test',resolutions:{}};await mkdir(folder,{recursive:true});await writeFile(join(folder,'mirror.json'),JSON.stringify(mirror));
    const agent=new BrowserTrackingAgent({delay:0,launch:async()=>({close:async()=>{}}),check:async()=>({status:'Delivered',verified:true})});
    const app=await startOffline({origin:'http://127.0.0.1:1',directory:folder,config,portFile:join(folder,'port.json'),trackingAgent:agent}),origin='http://127.0.0.1:'+app.server.address().port;
    try{
        const before=await readFile(join(folder,'mirror.json'),'utf8');
        assert.equal((await fetch(origin+'/api/unit-tracker/browser-agent/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({parcels:[fedex]})})).status,401);
        const login=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'test-pass'})}),cookie=login.headers.get('set-cookie');
        const start=await fetch(origin+'/api/unit-tracker/browser-agent/start',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({parcels:[fedex,fedex]})});assert.equal(start.status,200);
        const job=await start.json();await agent.jobs.get(job.job_id).promise;
        const result=await(await fetch(origin+'/api/unit-tracker/browser-agent/jobs/'+job.job_id,{headers:{Cookie:cookie}})).json();assert.equal(result.total,1);assert.equal(result.results[0].status,'Delivered');
        assert.equal((await fetch(origin+'/api/unit-tracker/browser-agent/start',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie,Origin:'https://attacker.example'},body:JSON.stringify({parcels:[fedex]})})).status,403);
        assert.equal(await readFile(join(folder,'mirror.json'),'utf8'),before);
    }finally{app.close();await rm(folder,{recursive:true,force:true});}
});
