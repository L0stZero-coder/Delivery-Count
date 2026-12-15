const test=require('node:test');
const assert=require('node:assert/strict');
const {read}=require('./api-client.js');
const client=require('./api-client.js');
const load=import('./netlify/legacy-gateway/gateway.mjs');
const config={DELIVERY_API_URL:'https://backend.example.com',DELIVERY_API_TOKEN:'x'.repeat(40),DELIVERY_SITE_USERNAME:'dispatch',DELIVERY_SITE_PASSWORD:'a-long-test-password'};
const env=values=>name=>values[name];
const context={next:()=>new Response('static website')};
const auth='Basic '+Buffer.from('dispatch:a-long-test-password').toString('base64');
const request=(path='/api/history',options={})=>new Request('https://dispatch-wye.netlify.app'+path,{...options,headers:{Authorization:auth,...options.headers}});

test('the client handles HTML, bad JSON, JSON error messages and good API results',async()=>{
    await assert.rejects(read(new Response('<!DOCTYPE html><title>Login</title>',{status:401,headers:{'Content-Type':'text/html'}})),error=>!error.message.includes('Unexpected token') && error.message.includes('server'));
    await assert.rejects(read(new Response('{broken',{headers:{'Content-Type':'application/json'}})),/invalid response/);
    await assert.rejects(read(new Response('{"error":"Backend setup incomplete"}',{status:503,headers:{'Content-Type':'application/json'}})),/Backend setup incomplete/);
    assert.deepEqual(await read(Response.json({rows:[]})),{rows:[]});
});
test('the fetch wrapper exposes JSON setup errors and keeps cancellation intact',async()=>{
    const original=global.fetch;
    try {
        global.fetch=async()=>Response.json({error:'Netlify backend setup is incomplete.'},{status:503,headers:{'Retry-After':'61'}});
        await assert.rejects(client.fetch('/api/history'),/setup is incomplete/);
        global.fetch=async()=>new Response('<!DOCTYPE html>',{headers:{'Content-Type':'text/html'}});
        await assert.rejects(client.fetch('/api/history'),/web page/);
        global.fetch=async()=>{throw new DOMException('Cancelled','AbortError');};
        await assert.rejects(client.fetch('/api/history'),error=>error.name==='AbortError');
    } finally {global.fetch=original;}
});

test('safe reads recover from a temporary HTML rate-limit response and ask explicitly for JSON',async()=>{
    const original=global.fetch;let calls=0;
    try {
        global.fetch=async(input,options)=>{calls++;assert.equal(options.headers.get('Accept'),'application/json');assert.equal(options.credentials,'same-origin');return calls===1?new Response('<html>Too many requests</html>',{status:429,headers:{'Content-Type':'text/html','Retry-After':'0'}}):Response.json({trips:[{id:1}]});};
        assert.deepEqual(await read(await client.fetch('/api/maintenance/routes')),{trips:[{id:1}]});
        assert.equal(calls,2);assert.equal(client.busy,false);
    } finally {global.fetch=original;}
});

test('mutating requests are never replayed when the service is busy',async()=>{
    const original=global.fetch;let calls=0;
    try {
        global.fetch=async()=>{calls++;return new Response('<html>Busy</html>',{status:429,headers:{'Content-Type':'text/html','Retry-After':'0'}});};
        await assert.rejects(client.fetch('/api/maintenance/routes/save',{method:'POST',body:'{}'}),/service is busy.*HTTP 429/i);
        assert.equal(calls,1);
    } finally {global.fetch=original;}
});

test('repeated rate limits stop after bounded reads and remain cancellable during backoff',async()=>{
    const original=global.fetch;let calls=0;
    try {
        global.fetch=async()=>{calls++;return new Response('Busy',{status:429,headers:{'Retry-After':'0'}});};
        await assert.rejects(client.fetch('/api/maintenance/routes'),/service is busy.*HTTP 429/i);assert.equal(calls,4);
        const controller=new AbortController();calls=0;
        global.fetch=async()=>{calls++;setTimeout(()=>controller.abort(),5);return new Response('Busy',{status:503,headers:{'Retry-After':'0.05'}});};
        await assert.rejects(client.fetch('/api/maintenance/routes',{signal:controller.signal}),error=>error.name==='AbortError');assert.equal(calls,1);
    } finally {global.fetch=original;}
});
test('missing configuration and missing login never forward private API requests',async()=>{
    const {gateway}=await load;let calls=0;const fetcher=()=>{calls++;};
    for(const settings of [{},{...config,DELIVERY_API_TOKEN:'short'},{...config,DELIVERY_SITE_PASSWORD:''}]) {
        const result=await gateway(request(),context,env(settings),fetcher);assert.equal(result.status,503);assert.ok((await result.json()).error);
    }
    const result=await gateway(new Request('https://site.example/api/history'),context,env(config),fetcher);assert.equal(result.status,401);assert.equal(calls,0);
    const page=await gateway(new Request('https://site.example/'),context,env(config),fetcher);assert.equal(page.status,401);assert.match(page.headers.get('WWW-Authenticate'),/Basic/);
});
test('authenticated static pages pass through, and platform protection can replace the added login',async()=>{
    const {gateway}=await load;
    assert.equal(await (await gateway(request('/maintenance'),context,env(config))).text(),'static website');
    const response=await gateway(new Request('https://site.example/api/history'),context,env({...config,DELIVERY_SITE_AUTH:'netlify',DELIVERY_SITE_PASSWORD:''}),async()=>Response.json({rows:[]}));
    assert.deepEqual(await response.json(),{rows:[]});
});
test('queries and streaming uploads survive, and browser credentials are replaced with a server token',async()=>{
    const {gateway}=await load;let seen;
    const response=await gateway(request('/api/deliveries?arrival=2026-12-08&boxes=69',{method:'POST',body:'workbook',headers:{'Content-Type':'application/octet-stream','Cookie':'private=browser','X-Delivery-Token':'spoof'}}),context,env(config),async(url,options)=>{
        seen={url:String(url),options,body:await new Response(options.body).text()};return Response.json({delivery_id:5});
    });
    assert.equal(response.status,200);assert.equal(seen.url,'https://backend.example.com/api/deliveries?arrival=2026-12-08&boxes=69');assert.equal(seen.body,'workbook');
    assert.equal(seen.options.headers.get('authorization'),null);assert.equal(seen.options.headers.get('cookie'),null);assert.equal(seen.options.headers.get('x-delivery-token'),config.DELIVERY_API_TOKEN);
});
test('HTML upstream errors, redirects and failed connections become clear JSON errors',async()=>{
    const {gateway}=await load;
    for(const upstream of [()=>new Response('<!DOCTYPE html>',{headers:{'Content-Type':'text/html'}}),()=>new Response(null,{status:302,headers:{Location:'https://elsewhere.example'}}),()=>{throw Error('private backend address');}]){
        const result=await gateway(request(),context,env(config),upstream);assert.equal(result.status,502);assert.match(result.headers.get('content-type'),/application\/json/);assert.ok((await result.json()).error);
    }
});
test('video range responses keep media bytes and range headers',async()=>{
    const {gateway}=await load;
    const result=await gateway(request('/api/maintenance/attachments/7?preview=1',{headers:{Range:'bytes=0-2'}}),context,env(config),async(url,options)=>{
        assert.equal(options.headers.get('range'),'bytes=0-2');return new Response(new Uint8Array([1,2,3]),{status:206,headers:{'Content-Type':'video/mp4','Content-Range':'bytes 0-2/10'}});
    });
    assert.equal(result.status,206);assert.equal(result.headers.get('content-range'),'bytes 0-2/10');assert.deepEqual([...new Uint8Array(await result.arrayBuffer())],[1,2,3]);
});
test('private network URLs and URL credentials cannot be used as the hosted backend',async()=>{
    const {gateway}=await load;
    for(const url of ['http://backend.example.com','https://localhost:8765','https://192.168.0.80:8765','https://172.16.1.1','https://user:password@example.com','https://example.com/wrong-path']) {
        const result=await gateway(request(),context,env({...config,DELIVERY_API_URL:url}));assert.equal(result.status,503);
    }
});

 test('LAN HTTP media uploads work without secure-context crypto.randomUUID',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');const calls=[];
 const context={Headers,Response,Blob,Uint8Array,WeakMap,console,setTimeout,clearTimeout,crypto:{getRandomValues:array=>crypto.randomFillSync(array)},document:{documentElement:{dataset:{hosting:'netlify'}}},fetch:async(path,options)=>{calls.push({path,options});return Response.json({saved:true});}};
 vm.runInNewContext(fs.readFileSync('api-client.js','utf8'),context);
 for(const name of ['image.png','video.mp4'])await context.Api.read(await context.Api.fetch('/api/maintenance/issues/1/attachments?name='+name,{method:'POST',body:new Blob(['test'])}));
 assert.equal(calls.length,2);for(const call of calls)assert.match(call.options.headers.get('Idempotency-Key'),/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
 });
