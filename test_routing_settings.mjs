import test from 'node:test';
import assert from 'node:assert/strict';
import {Service} from './cloud/service.mjs';
import {MemoryStore} from './cloud/store.mjs';

const service=store=>new Service({store,local:true});
async function call(app,values){
    const response=await app.handle(new Request('https://site.example/api/cloud/settings'+(values?'/routing':''),values?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)}:{}));
    return {status:response.status,data:await response.json()};
}

test('routing key survives a fresh service and storage instance without exposing the secret',async()=>{
    const store=new MemoryStore(),first=service(store);
    assert.equal((await call(first,{api_key:'test-persistent-routing-key'})).status,200);
    // Rehydrate saved records as a cold server instance would, without any UI state.
    const second=service(new MemoryStore(structuredClone(store.rows)));
    const result=await call(second),routing=await second.routing();
    assert.equal(result.data.routing_configured,true);assert.equal(result.data.routing_source,'saved');
    assert.ok(result.data.routing_saved_at);assert.ok(!JSON.stringify(result.data).includes('test-persistent-routing-key'));
    assert.equal(routing.config.openrouteservice_api_key,'test-persistent-routing-key');
    assert.deepEqual(routing.vehicle(),{height_m:3.25,loaded_weight_kg:4700});
});

test('saved replacement takes precedence over environment fallback and invalid saves retain the working key',async()=>{
    const previous=process.env.OPENROUTESERVICE_API_KEY;
    try {
        process.env.OPENROUTESERVICE_API_KEY='test-environment-key';
        const app=service(new MemoryStore());
        assert.equal((await call(app)).data.routing_source,'environment');
        const initial=await app.routing();assert.equal(initial.config.openrouteservice_api_key,'test-environment-key');
        await call(app,{api_key:'test-saved-key'});
        const replaced=await app.routing();assert.notEqual(initial,replaced);assert.equal(replaced.config.openrouteservice_api_key,'test-saved-key');
        assert.equal((await call(app,{api_key:'   '})).status,400);
        assert.equal((await app.routing()).config.openrouteservice_api_key,'test-saved-key');
        delete process.env.OPENROUTESERVICE_API_KEY;
        assert.equal((await call(app)).data.routing_configured,true);
        assert.equal((await app.routing()).config.openrouteservice_api_key,'test-saved-key');
    } finally {if(previous===undefined)delete process.env.OPENROUTESERVICE_API_KEY;else process.env.OPENROUTESERVICE_API_KEY=previous;}
});
