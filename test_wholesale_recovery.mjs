import test from 'node:test';import assert from 'node:assert/strict';import {Records} from './cloud/store.mjs';import {stockValue} from './cloud/deliveries.mjs';import {planWholesaleMatches,applyWholesaleMatches,wholesaleSources} from './cloud/wholesale-recovery.mjs';
function fixture(){const s=new Records();s.insert('products',{name:'Glass',model:'IP 18',colour:'BLACK'},1);s.insert('products',{name:'glass',model:'iPhone 18',colour:'black'},2);s.insert('products',{name:'Glass',model:'iPhone 18',colour:'Red'},3);s.insert('deliveries',{arrival:'2026-01-01',status:'arrived'},1);s.insert('deliveries',{arrival:'2026-02-01',status:'arrived'},2);s.insert('delivery_lines',{delivery:1,product:1,qty:10,wholesale_unit_price_pence:null},1);s.insert('delivery_lines',{delivery:2,product:2,qty:5,wholesale_unit_price_pence:150},2);return s;}
test('latest delivery price fills exact case-insensitive model-normalised products and recalculates quantity value',()=>{const s=fixture();s.insert('delivery_lines',{delivery:1,product:1,qty:1,wholesale_unit_price_pence:100},3);const p=planWholesaleMatches(s);assert.equal(p.matched_lines,1);assert.equal(p.updates[0].unit_price_pence,150);applyWholesaleMatches(s,p,p.signature);assert.equal(stockValue(s.rows('delivery_lines')).known_value_pence,2350);assert.equal(s.get('delivery_lines',2).wholesale_unit_price_pence,150);assert.equal(s.get('delivery_lines',1).wholesale_price_source.delivery,2);assert.equal(planWholesaleMatches(s).matched_lines,0);});
test('different colours, deleted shipments and conflicting prices within the newest delivery are not guessed',()=>{const s=fixture();s.insert('delivery_lines',{delivery:1,product:3,qty:3},3);s.insert('deliveries',{arrival:'2026-03-01',status:'deleted'},3);s.insert('delivery_lines',{delivery:3,product:1,qty:1,wholesale_unit_price_pence:999},4);assert.equal(planWholesaleMatches(s).updates[0].unit_price_pence,150);s.insert('delivery_lines',{delivery:2,product:2,qty:5,wholesale_unit_price_pence:175},5);const p=planWholesaleMatches(s);assert.equal(p.matched_lines,0);assert.equal(p.ambiguous_lines,1);assert.equal(p.unmatched_lines,1);});
test('zero prices are valid; stale previews and fractional average donor prices are rejected',()=>{const s=fixture();s.get('delivery_lines',2).wholesale_unit_price_pence=0;const p=planWholesaleMatches(s);assert.equal(p.updates[0].unit_price_pence,0);assert.throws(()=>applyWholesaleMatches(s,p,'stale'),/changed/);s.get('delivery_lines',2).wholesale_unit_price_pence=null;s.get('delivery_lines',2).wholesale_value_pence=101;assert.equal(planWholesaleMatches(s).matched_lines,0);});
test('original workbooks contribute missing source prices and obsolete replacements are ignored',async()=>{const s=fixture();s.get('delivery_lines',2).wholesale_unit_price_pence=null;for(const [id,created_at] of [['old','2026-02-01'],['new','2026-02-02']])s.insert('jobs',{id,created_at,kind:'delivery-import',state:'ready',result:{delivery_id:2}},id);const seen=[];const source=await wholesaleSources(s,async j=>{seen.push(j.id);return [{name:'GLASS',model:'18.0',colour:'Black',wholesale_unit_price_pence:160}];});assert.deepEqual(seen,['new']);assert.equal(source.workbooks,1);const p=planWholesaleMatches(s,source);assert.equal(p.matched_lines,2);assert.equal(p.updates[0].source_job,'new');});
import {MemoryStore} from './cloud/store.mjs';
import {Service} from './cloud/service.mjs';
test('wholesale matching endpoint is admin-only, checks preview signature and persists the recalculated costs once',async()=>{
 const state=fixture(),store=new MemoryStore(state.export()),service=new Service({local:true,store,files:{get:async()=>null}});
 const request=async(body,admin)=>service.handle(new Request('http://local.test/api/deliveries/wholesale/match',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),{appUser:{is_admin:admin}});
 assert.equal((await request({},false)).status,403);
 const preview=await(await request({},true)).json();assert.equal(preview.matched_lines,1);
 assert.equal((await request({apply:true,signature:'stale'},true)).status,409);
 const applied=await(await request({apply:true,signature:preview.signature},true)).json();assert.equal(applied.saved,true);
 assert.equal((await(await request({},true)).json()).matched_lines,0);
 assert.equal(await store.read(['delivery_lines'],s=>s.get('delivery_lines',1).wholesale_unit_price_pence),150);
});

test('name/model matching ignores colour only when explicitly selected and uses newest delivery across colours',()=>{
 const s=fixture();s.get('delivery_lines',1).product=3;
 assert.equal(planWholesaleMatches(s).matched_lines,0);
 const p=planWholesaleMatches(s,undefined,{match_colour:false});assert.equal(p.matched_lines,1);assert.equal(p.updates[0].unit_price_pence,150);assert.equal(p.updates[0].source_colour,'black');
 applyWholesaleMatches(s,p,p.signature);assert.equal(s.get('delivery_lines',1).wholesale_price_source.method,'latest-name-model-upload');assert.equal(s.get('delivery_lines',1).wholesale_price_source.match_colour,false);
 assert.equal(s.get('delivery_lines',2).wholesale_unit_price_pence,150);
});
test('colour-independent matching still requires the same model and leaves conflicting newest prices unresolved',()=>{
 const s=fixture();s.get('products',1).model='iPhone 17';assert.equal(planWholesaleMatches(s,undefined,{match_colour:false}).matched_lines,0);
 s.get('products',1).model='iPhone 18';s.insert('delivery_lines',{delivery:2,product:3,qty:1,wholesale_unit_price_pence:200},3);
 const p=planWholesaleMatches(s,undefined,{match_colour:false});assert.equal(p.matched_lines,0);assert.equal(p.ambiguous_lines,1);
 assert.throws(()=>planWholesaleMatches(s,undefined,{match_colour:'false'}),/match colour/);
});
