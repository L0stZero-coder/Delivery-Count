import test from 'node:test';
import assert from 'node:assert/strict';
import {pbkdf2Sync,randomBytes} from 'node:crypto';
import {Authentication} from './cloud/auth.mjs';
import {Service} from './cloud/service.mjs';
import {MemoryStore} from './cloud/store.mjs';
function configuration(){const salt=randomBytes(32);return {username:'admin',algorithm:'pbkdf2-sha256',iterations:100000,salt:salt.toString('base64url'),password_hash:pbkdf2Sync('test-password',salt,100000,32,'sha256').toString('base64url'),session_secret:randomBytes(32).toString('base64url')};}
test('login protects all data, issues private secure sessions, rejects wrong credentials and signs out',async()=>{
    const auth=new Authentication({config:configuration()}),service=new Service({auth,store:new MemoryStore(),files:{}}),context={user:{id:'owner'},ip:'192.0.2.1'};
    const call=(path,body,cookie)=>service.handle(new Request('https://site.example'+path,{...(body!==undefined?{method:'POST',body:JSON.stringify(body)}:{}),headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})}}),context);
    for(const path of ['/api/history','/api/maintenance','/api/cloud/backups/123','/api/maintenance/attachments/1']){const response=await call(path);assert.equal(response.status,401);assert.equal((await response.json()).code,'LOGIN_REQUIRED');}
    assert.equal((await call('/api/auth/login',{username:'admin',password:'wrong'})).status,401);
    const response=await call('/api/auth/login',{username:'admin',password:'test-password'});assert.equal(response.status,200);const cookie=response.headers.get('Set-Cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/Secure/);assert.match(cookie,/SameSite=Lax/);
    assert.equal((await call('/api/history',undefined,cookie)).status,200);assert.equal((await (await call('/api/auth/session',undefined,cookie)).json()).username,'admin');
    const logout=await call('/api/auth/logout',{});assert.match(logout.headers.get('Set-Cookie'),/Max-Age=0/);assert.equal((await call('/api/history')).status,401);
});
test('tampered, expired and old-credential sessions are rejected',()=>{const config=configuration(),auth=new Authentication({config}),token=auth.session(config);assert.equal(auth.authorized(config,'delivery_session='+token),true);assert.equal(auth.authorized(config,'delivery_session='+token.slice(0,-3)+'abc'),false);assert.equal(auth.authorized(config,'delivery_session='+auth.session(config,1)),false);assert.equal(auth.authorized({...config,password_hash:randomBytes(32).toString('base64url')},'delivery_session='+token),false);});
test('login attempts are limited persistently across server instances and cross-site changes are rejected',async()=>{const auth=new Authentication({config:configuration()}),store=new MemoryStore(),context={user:{id:'owner'},ip:'192.0.2.2'};for(let index=0;index<11;index++){const service=new Service({auth,store,files:{}}),response=await service.handle(new Request('https://site.example/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'wrong'})}),context);assert.equal(response.status,index<10?401:429);}const response=await new Service({auth,store}).handle(new Request('https://site.example/api/auth/logout',{method:'POST',headers:{Origin:'https://other.example'}}),context);assert.equal(response.status,403);});
