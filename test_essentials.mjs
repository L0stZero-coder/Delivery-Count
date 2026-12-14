import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,pbkdf2Sync} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MemoryStore,Records} from './cloud/store.mjs';
import {catalogue,catalogueId} from './cloud/essentials.mjs';
import {saveDelivery} from './cloud/deliveries.mjs';
import {Service} from './cloud/service.mjs';
import {changes,applyChanges} from './cloud/offline-sync.mjs';
import {inspectFile} from './cloud/files.mjs';
import {Authentication} from './cloud/auth.mjs';
import {startOffline} from './cloud/offline-local.mjs';

const product=(id,name,model,colour)=>({collection:'products',record_id:String(id),data:{id,name,model,colour,name_key:name.toLowerCase(),model_key:model.toLowerCase(),colour_key:colour.toLowerCase()}});
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=','base64');
const files=()=>({values:new Map(),async get(key){return this.values.get(key);},async set(key,value){this.values.set(key,Buffer.from(value));}});

test('catalogue groups case differences, colours and normalized models and sees later delivery imports automatically',()=>{
    const state=new Records([product(1,'Glass','IP17 Pro','Black'),product(2,' GLASS ','iPhone 17 Pro','Clear'),product(3,'Glass','iPhone 18 Pro','Black'),product(4,'glass','iPhone 17 Pro','  BLACK ')]);
    assert.equal(catalogue(state).length,2);
    assert.deepEqual(catalogue(state)[0].colours,['Black','Clear']);
    saveDelivery(state,[{name:'New cable',model:'DC2',colour:'White',qty:5,box_number:'G1',barcode:'',details:{}}],new URLSearchParams({arrival:'2026-12-14',boxes:'1'}));
    assert.equal(catalogue(state).length,3);
    saveDelivery(state,[{name:'Glass',model:'iPhone 17 Pro',colour:'Dark Blue',qty:5,box_number:'G2',barcode:'',details:{}}],new URLSearchParams({arrival:'2026-12-14',boxes:'1'}));
    assert.deepEqual(catalogue(state).find(item=>item.model==='iPhone 17 Pro').colours,['Black','Clear','Dark Blue']);
    assert.equal(catalogue(state).length,3);
    assert.equal(new Set(catalogue(state).map(item=>item.id)).size,3);
    assert.equal(catalogueId('GLASS','IP17 Pro'),catalogueId(' Glass ','iPhone 17 Pro'));
});

test('images are validated, shared across colours, and protected from stale replacements',async()=>{
    const store=new MemoryStore([product(1,'Glass','iPhone 17','Black'),product(2,'Glass','iPhone 17','Clear')]),blob=files(),service=new Service({local:true,store,files:blob});
    const id=catalogueId('Glass','iPhone 17'),path='/api/essentials/'+id+'/image';
    const upload=(bytes,revision)=>service.handle(new Request('https://test.local'+path+'?name=glass.png&revision='+revision,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes}));
    assert.equal((await upload(Buffer.from('<svg/>'),0)).status,400);
    assert.equal((await upload(image,0)).status,200);
    assert.equal((await upload(image,0)).status,200);
    assert.equal((await upload(Buffer.concat([image,Buffer.from('changed')]),0)).status,409);
    const response=await service.handle(new Request('https://test.local/api/essentials')),items=(await response.json()).products;
    assert.equal(items.length,1);assert.equal(items[0].image_revision,1);assert.ok(items[0].image_url.startsWith(path));
    const saved=await service.handle(new Request('https://test.local'+path));assert.equal(saved.headers.get('Content-Type'),'image/png');assert.deepEqual(Buffer.from(await saved.arrayBuffer()),image);
});

test('chunked catalogue uploads use the same validated binary upload path',async()=>{
    const store=new MemoryStore([product(1,'Cable','DC1','White')]),blob=files(),pending=[],service=new Service({local:true,store,files:blob}),context={waitUntil:promise=>pending.push(promise)};
    const request=async(path,values,bytes)=>{const response=await service.handle(new Request('https://test.local'+path,{method:'POST',headers:{'Content-Type':bytes?'application/octet-stream':'application/json'},body:bytes || JSON.stringify(values)}),context);assert.equal(response.ok,true);return response.json();};
    const target='/api/essentials/'+catalogueId('Cable','DC1')+'/image?name=cable.png&revision=0';
    const session=await request('/api/uploads/start',{target,size:image.length}),id=session.upload_id;
    await request('/api/uploads/'+id+'/0',null,image);
    await request('/api/uploads/'+id+'/complete',{});
    while(pending.length)await Promise.all(pending.splice(0));
    assert.equal((await store.read(['product_images'],s=>s.rows('product_images'))).length,1);
});

test('offline image creation detects a different cloud image instead of silently overwriting it',async()=>{
    const item=product(1,'Glass','iPhone 17','Black'),id=catalogueId('Glass','iPhone 17'),first=inspectFile(image,'first.png',true),second=inspectFile(Buffer.concat([image,Buffer.from('other')]),'second.png',true),blob=files();
    await blob.set(first.blob_key,image);await blob.set(second.blob_key,Buffer.concat([image,Buffer.from('other')]));
    const local={collection:'product_images',record_id:id,data:{id,...first,revision:1}},remote={...local,data:{id,...second,revision:1}},cloud=new MemoryStore([item,remote]);
    const input={format:'delivery-offline-changes-v1',id:randomUUID(),changes:changes([item],[item,local],{['product_images:'+id]:{username:'admin',section:'delivery_tracker'}})};
    const result=await applyChanges(cloud,blob,input,'admin');assert.equal(result.saved,false);assert.equal(result.conflicts.length,1);
    assert.equal(await cloud.read(['product_images'],s=>s.get('product_images',id).digest),second.digest);
});

test('an offline image is saved durably and its bytes and metadata sync together when the cloud returns',async()=>{
    const directory=await mkdtemp(join(tmpdir(),'essential-image-offline-')),salt=randomBytes(32),config={username:'admin',algorithm:'pbkdf2-sha256',iterations:100000,salt:salt.toString('base64url'),password_hash:pbkdf2Sync('test-password',salt,100000,32,'sha256').toString('base64url'),session_secret:randomBytes(32).toString('base64url')};
    const auth=new Authentication({config}),store=new MemoryStore([product(1,'Glass','iPhone 17','Black')]),blob=files(),service=new Service({local:true,store,files:blob,auth});let down=false,app;
    const cloud=createServer(async(req,res)=>{if(down){res.writeHead(503);res.end('Unavailable');return;}const chunks=[];for await(const chunk of req)chunks.push(chunk);const response=await service.handle(new Request('http://127.0.0.1:'+cloud.address().port+req.url,{method:req.method,headers:req.headers,...(chunks.length?{body:Buffer.concat(chunks)}:{})}),{});res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));});await new Promise(resolve=>cloud.listen(0,'127.0.0.1',resolve));
    try{
        const localDirectory=join(directory,'local');app=await startOffline({origin:'http://127.0.0.1:'+cloud.address().port,directory:localDirectory,config,portFile:join(directory,'port.json')});
        for(let count=0;count<500 && app.status(true).mode!=='online';count++)await new Promise(resolve=>setTimeout(resolve,10));
        assert.equal(app.status(true).mode,'online');down=true;await app.reconcile(true);
        const origin='http://127.0.0.1:'+app.server.address().port,cookie='delivery_session='+auth.session(config),id=catalogueId('Glass','iPhone 17');
        const saved=await fetch(origin+'/api/essentials/'+id+'/image?name=glass.png&revision=0',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/octet-stream'},body:image});assert.equal(saved.status,200);await saved.arrayBuffer();assert.equal(app.status(true).pending,1);
        const mirror=JSON.parse(await readFile(join(localDirectory,'mirror.json'),'utf8'));assert.ok(mirror.rows.some(row=>row.collection==='product_images' && row.record_id===id));assert.equal(mirror.actors['product_images:'+id].section,'delivery_tracker');
        down=false;await app.reconcile(true);assert.equal(app.status(true).mode,'online');assert.equal(app.status(true).pending,0);
        const metadata=await store.read(['product_images'],state=>state.get('product_images',id));assert.deepEqual(await blob.get(metadata.blob_key),image);
        down=true;await app.reconcile(true);const cached=await fetch(origin+'/api/essentials/'+id+'/image',{headers:{Cookie:cookie}});assert.equal(cached.status,200);assert.deepEqual(Buffer.from(await cached.arrayBuffer()),image);
    }finally{app?.close();await new Promise(resolve=>cloud.close(resolve));await rm(directory,{recursive:true,force:true});}
});
