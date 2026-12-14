const test=require('node:test');
const assert=require('node:assert/strict');
const {models,duration}=require('./trip-stop-details.js');
const plan={start:{name:'Depot',postcode:'TW5 9PR'},stops:[{name:'172 · Unit',unit_id:172,postcode:'LE3 3GB',from_name:'Depot',from_postcode:'TW5 9PR',billing:{total_miles:21,total_cost_pence:1050},allocations:[{issue_id:1,cost_pence:700},{issue_id:2,cost_pence:700}],billing_duration_seconds:1260,return_duration_seconds:660,time_cost_pence:350,total_cost_pence:1400}],groups:[{issues:[{id:1,description:'Recorded work'},{id:2,description:'Other work'}]}],actual_legs:[{duration:600}],rate_per_mile:'0.50',rate_per_hour:'10'};
test('selected work retains saved descriptions and charges with current contacts and scheduling',()=>{
    const units=[{id:172,details:{'Address line 1':'Main Street','Post code':'LE3 3GB',Manager:'Manager','GM':'GM'},issues:[{id:1,description:'Changed work',raised_date:'2026-12-01',planned_date:'2026-12-09',assignees:['Old name'],assignee_contact_ids:[9]}]}];
    const contacts=[{id:9,name:'New name',phone:'07700900123',active:true},{name:'Manager',role:'manager',phone:'07700900456',active:true}];
    const stop=models(plan,units,contacts)[1];
    assert.equal(stop.issues.length,2);assert.equal(stop.issues[0].description,'Recorded work');assert.equal(stop.issues[0].planned,'2026-12-09');
    assert.equal(stop.issues[0].people[0].name,'New name');assert.equal(stop.issues[0].people[0].phone,'07700900123');assert.equal(stop.manager.phone,'07700900456');
    assert.equal(stop.issues[1].current,false);assert.equal(stop.total,1400);assert.equal(stop.seconds,1260);assert.equal(stop.returnSeconds,660);
});
test('legacy return time is unknown and is never inferred by doubling the outward time',()=>{
    const legacy=structuredClone(plan);delete legacy.rate_per_hour;
    for(const key of ['billing_duration_seconds','return_duration_seconds','time_cost_pence','total_cost_pence'])delete legacy.stops[0][key];
    const stop=models(legacy)[1];assert.equal(stop.seconds,null);assert.equal(stop.outboundSeconds,600);assert.equal(stop.timeCost,0);assert.equal(stop.total,1050);assert.equal(stop.legacy,true);
    legacy.stops[0].final=true;assert.equal(models(legacy)[1].seconds,600);
});
test('starting points and warehouse endpoints render without unit records or invented work',()=>{
    const start=models(plan)[0];assert.equal(start.total,0);assert.equal(start.seconds,0);assert.deepEqual(start.issues,[]);assert.equal(start.address,'TW5 9PR');assert.equal(start.manager.name,'Not assigned');
    assert.equal(duration(3599),'1h 00m');assert.equal(duration(null),'Not recorded');
});
test('shared-finish trip details retain incoming costs, final-leg shares and the allocated stop subtotal',()=>{
    const current=structuredClone(plan);current.charging_method='incoming_shared_finish';
    Object.assign(current.stops[0],{finish_shared_between:2,finish_share_cost_pence:1000,finish_share_mileage_cost_pence:750,finish_share_time_cost_pence:250,billing:{total_miles:10,total_cost_pence:500},billing_duration_seconds:600,time_cost_pence:167,total_cost_pence:1667});
    const stop=models(current)[1];assert.equal(stop.chargingMethod,'incoming_shared_finish');assert.equal(stop.mileage,500);assert.equal(stop.timeCost,167);assert.equal(stop.finishShare,1000);assert.equal(stop.finishShareMileage+stop.finishShareTime,stop.finishShare);assert.equal(stop.total,1667);
    assert.equal(models(plan)[1].chargingMethod,undefined);
});
