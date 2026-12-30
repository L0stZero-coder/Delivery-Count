import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {FedExSettings,FedExTracking,parseFedExResults} from './cloud/fedex-tracking.mjs';
import {BrowserTrackingAgent} from './cloud/browser-tracker.mjs';
const config={environment:'production',api_key:'example-api',secret_key:'example-secret',revision:0};
const settings={read:async()=>({...config})};
const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
function results(numbers,code='DL'){return {output:{completeTrackResults:numbers.map(number=>({trackingNumber:number,trackResults:[{trackingNumberInfo:{trackingNumber:number},latestStatusDetail:{code}}]}))}};}
test('private settings return presence flags only and changing a key clears its old secret',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'fedex-private-')),store=new FedExSettings(join(directory,'fedex.json'));
 try{
  const first=await store.save(config);assert.equal(first.configured,true);assert.ok(!JSON.stringify(first).includes('example-secret'));assert.ok(!JSON.stringify(first).includes('example-api'));
  assert.equal((await store.read()).secret_key,'example-secret');
  await assert.rejects(store.save({...config,revision:0}),/changed/);
  await store.save({revision:1,environment:'production',api_key:'',secret_key:''});assert.equal((await store.read()).secret_key,'example-secret');
  const changed=await store.save({revision:2,environment:'production',api_key:'replacement',secret_key:''});assert.equal(changed.secret_key_saved,false);assert.equal(changed.configured,false);
 }finally{await rm(directory,{recursive:true,force:true});}
});
test('OAuth is cached and tracking numbers are deduplicated and batched in groups of 30',async()=>{
 const calls=[],client=new FedExTracking(settings,{fetcher:async(url,options)=>{
  calls.push({url,options});if(url.endsWith('/oauth/token')){const form=new URLSearchParams(options.body);assert.equal(form.get('grant_type'),'client_credentials');assert.equal(form.get('client_id'),'example-api');return reply({access_token:'test-token',expires_in:3600});}
  assert.equal(options.headers.Authorization,'Bearer test-token');const body=JSON.parse(options.body);assert.equal(body.includeDetailedScans,false);assert.ok(body.trackingInfo.length<=30);return reply(results(body.trackingInfo.map(item=>item.trackingNumberInfo.trackingNumber)));
 }});
 const numbers=Array.from({length:61},(_,i)=>String(123456789012+i)),batches=[];
 const output=await client.track([...numbers,numbers[0]],{onBatch:batch=>batches.push(batch.length)});assert.deepEqual(batches,[30,30,1]);assert.equal(output.length,61);assert.ok(output.every(row=>row.verified && row.status==='Delivered'));
 assert.equal(calls.filter(call=>call.url.endsWith('/oauth/token')).length,1);assert.ok(calls.every(call=>call.url.startsWith('https://apis.fedex.com/')));
});
test('sandbox credentials never return simulated results as real shipment statuses',async()=>{
 let contacted=false;const client=new FedExTracking({read:async()=>({...config,environment:'sandbox'})},{fetcher:async()=>{contacted=true;throw Error('Unexpected request');}});
 const results=await client.track(['123456789012']);assert.equal(contacted,false);assert.equal(results[0].verified,false);assert.match(results[0].reason,/Test credentials/);
});
test('a rejected token is refreshed once and quota errors are returned without a request loop',async()=>{
 let auth=0,track=0;
 const client=new FedExTracking(settings,{fetcher:async(url)=>url.endsWith('/oauth/token')?(auth++,reply({access_token:'token-'+auth,expires_in:3600})):(++track===1?reply({},401):reply(results(['123456789012'])))});
 assert.equal((await client.track(['123456789012']))[0].status,'Delivered');assert.equal(auth,2);assert.equal(track,2);
 const limited=new FedExTracking(settings,{fetcher:async url=>url.endsWith('/oauth/token')?reply({access_token:'token',expires_in:3600}):reply({},429)});
 await assert.rejects(limited.track(['123456789012']),/usage limit/);
});
test('mismatched, ambiguous, restricted and unknown tracking responses are never guessed',()=>{
 const number='123456789012',wrong=results([number]);wrong.output.completeTrackResults[0].trackResults[0].trackingNumberInfo.trackingNumber='123456789013';assert.equal(parseFedExResults(wrong,[number])[0].verified,false);
 const ambiguous=results([number]);ambiguous.output.completeTrackResults[0].trackResults.push(ambiguous.output.completeTrackResults[0].trackResults[0]);assert.equal(parseFedExResults(ambiguous,[number])[0].verified,false);
 const restricted=results([number]);restricted.output.completeTrackResults[0].trackResults[0].error={code:'TRACKING.AUTHENTICATEDDELIVERY.ERROR'};assert.equal(parseFedExResults(restricted,[number])[0].verified,false);
 assert.equal(parseFedExResults(results([number],'UNKNOWN'),[number])[0].verified,false);
 assert.equal(parseFedExResults(results([number],'AD'),[number])[0].verified,false);
 assert.equal(parseFedExResults(results([number],'DD'),[number])[0].status,'Delayed');
});
test('FedEx API-only jobs never launch a browser; DPD remains on the browser path',async()=>{
 let launched=0;const agent=new BrowserTrackingAgent({delay:0,fedex:{track:async(numbers,{onBatch})=>onBatch(numbers.map(number=>({number,status:'Delivered',verified:true,source:'fedex_api'})))},launch:async()=>{launched++;return {close:async()=>{}};},check:async()=>({status:'In transit',verified:true})});
 try{
  const first=agent.start('owner',{parcels:[{courier:'FedEx',number:'123456789012'}]});await agent.jobs.get(first.job_id).promise;assert.equal(launched,0);assert.equal(agent.get('owner',first.job_id).results[0].source,'fedex_api');
  const second=agent.start('owner',{parcels:[{courier:'DPD',number:'00123456789012'}]});await agent.jobs.get(second.job_id).promise;assert.equal(launched,1);
 }finally{agent.close();}
});

test('FedEx On the way derived status is recognised for destination-facility scans',()=>{
 const number='123456789012',payload=results([number],'FD');
 payload.output.completeTrackResults[0].trackResults[0].latestStatusDetail={code:'FD',derivedCode:'OW',statusByLocale:'On the way',description:'At FedEx destination facility'};
 const result=parseFedExResults(payload,[number])[0];
 assert.equal(result.verified,true);assert.equal(result.status,'In transit');
 assert.equal(parseFedExResults(results([number],'OW'),[number])[0].status,'In transit');
});
