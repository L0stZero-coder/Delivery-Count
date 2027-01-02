import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {Records} from './cloud/store.mjs';
import {saveDelivery,history} from './cloud/deliveries.mjs';
const groups=createRequire(import.meta.url)('./delivery-box-groups.js');
test('month groups cover whole years, begin collapsed in the UI and keep identical box counts separate',()=>{
 const result=groups.build([{id:1,boxes:69,arrival:'2026-11-01'},{id:2,boxes:69,arrival:'2026-12-01'},{id:3,boxes:20,arrival:'2027-01-01',status:'expected'}],2027);
 assert.equal(result.length,24);assert.equal(result[0].label,'January 2027');assert.equal(result[12].label,'January 2026');
 assert.deepEqual(result.find(group=>group.label==='January 2027').options,[]);
 assert.equal(result.find(group=>group.label==='November 2026').options[0].value,'d:1');assert.equal(result.find(group=>group.label==='December 2026').options[0].value,'d:2');
 const query=groups.append(new URLSearchParams(),['d:1','d:2']);assert.deepEqual(query.getAll('delivery'),['1','2']);assert.deepEqual(query.getAll('boxes'),[]);
});
test('history filters multiple shipment IDs and month choices include arrived deliveries across all dates',()=>{
 const state=new Records(),ids=[];for(const [arrival,qty] of [['2026-11-01',10],['2026-12-01',20],['2026-12-02',30],['2099-01-01',40]])ids.push(saveDelivery(state,[{name:'Case',model:'S24',colour:'Black',qty,box_number:'A1',barcode:'123',details:{}}],new URLSearchParams({arrival,boxes:'69',allow_duplicate:'1'})).delivery_id);
 const query=groups.append(new URLSearchParams(),['d:'+ids[0],'d:'+ids[1]]),result=history(state,query);
 assert.equal(result.total,30);assert.deepEqual(new Set(result.rows.map(row=>row.id)),new Set(ids.slice(0,2)));
 assert.deepEqual(result.filter_options.box_deliveries.map(row=>row.id).sort((a,b)=>a-b),ids.slice(0,3));
 assert.equal(history(state,new URLSearchParams({boxes:'69'})).total,100);
});
