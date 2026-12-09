import {readFile} from 'node:fs/promises';
import {createHash,createHmac,timingSafeEqual,pbkdf2,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {can,apiSections,publicUser,policy} from './permissions.mjs';
import {accountSummary,saveAccount} from './accounts.mjs';
const derive=promisify(pbkdf2),seconds=12*60*60,cookieName='delivery_session';
const respond=(status,value,cookie)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...(cookie?{'Set-Cookie':cookie}:{})}});
const equal=(a,b)=>a.length===b.length && timingSafeEqual(a,b);
export class Authentication {
    constructor(options={}){this.options=options;}
    async configuration(){
        if(this.options.config)return this.validate(this.options.config);
        if(!this.loaded)this.loaded=(async()=>{if(process.env.DELIVERY_LOGIN_CONFIG)return this.validate(JSON.parse(process.env.DELIVERY_LOGIN_CONFIG));const bundled=await import('./private-auth-config.mjs').then(module=>module.default).catch(()=>null);if(bundled)return this.validate(bundled);const raw=await readFile(new URL('../private-config/site-auth.json',import.meta.url),'utf8');return this.validate(JSON.parse(raw.replace(/^\uFEFF/,'')));})();
        return this.loaded;
    }
    validate(config){
        if(typeof config.username!=='string' || !config.username || config.username.length>80 || config.algorithm!=='pbkdf2-sha256' || !Number.isInteger(config.iterations) || config.iterations<100000 || config.iterations>2000000)throw Error('Invalid login configuration');
        for(const field of ['salt','password_hash','session_secret'])if(typeof config[field]!=='string' || !/^[A-Za-z0-9_-]+$/.test(config[field]) || Buffer.from(config[field],'base64url').length<32)throw Error('Invalid login configuration');
        return config;
    }
    fingerprint(config){return createHash('sha256').update(config.username+':'+config.password_hash+(config.id!=null?':'+config.revision:'')).digest('hex');}
    async checkPassword(config,username,password){
        if(typeof username!=='string' || typeof password!=='string' || username.length>80 || password.length>1000)return false;
        const actual=await derive(password,Buffer.from(config.salt,'base64url'),config.iterations,32,'sha256');
        return equal(actual,Buffer.from(config.password_hash,'base64url')) && equal(Buffer.from(username),Buffer.from(config.username));
    }
    session(config,expires=Math.floor(Date.now()/1000)+seconds,signing=config){
        const payload=Buffer.from(JSON.stringify({sub:config.username,exp:expires,nonce:randomUUID(),version:this.fingerprint(config)})).toString('base64url');
        return payload+'.'+createHmac('sha256',Buffer.from(signing.session_secret,'base64url')).update(payload).digest('base64url');
    }
    decodeSession(config,header){
        try{const token=(header || '').split(';').map(value=>value.trim()).find(value=>value.startsWith(cookieName+'='))?.slice(cookieName.length+1);if(!token || token.length>2000 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))return false;
            const [payload,signature]=token.split('.');if(!equal(Buffer.from(signature,'base64url'),createHmac('sha256',Buffer.from(config.session_secret,'base64url')).update(payload).digest()))return false;
            const value=JSON.parse(Buffer.from(payload,'base64url').toString());return Number.isInteger(value.exp) && value.exp>Date.now()/1000 && value.exp<=Date.now()/1000+seconds+60?value:null;
        }catch{return false;}
    }
    authorized(config,header){const value=this.decodeSession(config,header);return Boolean(value && value.sub===config.username && value.version===this.fingerprint(config));}
    async identity(config,header,store){const value=this.decodeSession(config,header);if(!value)return null;if(value.sub===config.username && value.version===this.fingerprint(config))return {username:config.username,display_name:'Administrator',is_admin:true,active:true};const account=await store.read(['accounts'],state=>state.rows('accounts').find(row=>row.username===value.sub));return account?.active && !account.is_admin && value.version===this.fingerprint(account)?account:null;}
    async jsonBody(request,limit=16384){if(!request.headers.get('Content-Type')?.startsWith('application/json'))throw Error('Expected JSON');const reader=request.body?.getReader(),chunks=[];let length=0;if(!reader)throw Error('Missing JSON');for(;;){const result=await reader.read();if(result.done)break;length+=result.value.length;if(length>limit){await reader.cancel();throw Error('Too large');}chunks.push(Buffer.from(result.value));}const value=JSON.parse(Buffer.concat(chunks).toString());if(!value || Array.isArray(value) || typeof value!=='object')throw Error('Invalid JSON');return value;}
    cookie(request,token=''){return cookieName+'='+token+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+(token?seconds:0)+(new URL(request.url).protocol==='https:'?'; Secure':'');}
    async intercept(request,context,store){
        let config;try{config=await this.configuration();}catch{return respond(503,{error:'Application login is not configured. Include private-config/site-auth.json in the private source package, or configure DELIVERY_LOGIN_CONFIG in Netlify.'});}
        const path=new URL(request.url).pathname,user=await this.identity(config,request.headers.get('Cookie'),store),valid=Boolean(user);
        if(path==='/api/auth/session' && request.method==='GET')return respond(200,{authenticated:valid,...(valid?publicUser(user):{})});
        if(path==='/api/auth/logout' && request.method==='POST')return respond(200,{saved:true},this.cookie(request));
        if(path==='/api/auth/login' && request.method==='POST'){
            let values;try{if(!request.headers.get('Content-Type')?.startsWith('application/json'))throw Error();const reader=request.body?.getReader(),chunks=[];let length=0;if(!reader)throw Error();for(;;){const result=await reader.read();if(result.done)break;length+=result.value.length;if(length>4096){await reader.cancel();throw Error();}chunks.push(Buffer.from(result.value));}values=JSON.parse(Buffer.concat(chunks).toString());}catch{return respond(400,{error:'Enter your username and password.'});}
            if(!values || typeof values!=='object')return respond(400,{error:'Enter your username and password.'});
            const id='auth-attempt:'+createHash('sha256').update(String(context.ip || 'unknown')).digest('hex'),allowed=await store.write('login-attempt',state=>{const old=state.get('settings',id),current=Date.now(),record=old && current-old.since<900000?old:{id,since:current,count:0};if(record.count>=10)return false;record.count++;state.set('settings',id,record);return true;});
            if(!allowed)return respond(429,{error:'Too many login attempts. Try again in 15 minutes.'});
            const name=typeof values.username==='string'?values.username.toLowerCase():'',candidate=name===config.username.toLowerCase()?config:await store.read(['accounts'],state=>state.rows('accounts').find(account=>account.username_key===name));
            const correct=await this.checkPassword(candidate || config,(candidate || config).username,values.password);
            if(!candidate || candidate.active===false || !correct)return respond(401,{error:'Username or password is incorrect.',code:'INVALID_LOGIN'});
            await store.write('login-success',state=>state.remove('settings',id));
            const loggedIn=candidate===config?{username:config.username,is_admin:true,display_name:'Administrator'}:candidate;
            return respond(200,{authenticated:true,...publicUser(loggedIn)},this.cookie(request,this.session(candidate,undefined,config)));
        }
        if(!valid)return respond(401,{error:'Please sign in to continue.',code:'LOGIN_REQUIRED'});
        context.appUser=user;
        const sections=apiSections(path,request.method);if(sections.length && !sections.some(section=>can(user,section,request.method!=='GET')))return respond(403,{error:'Your account does not have permission for this action.',code:'ACCESS_DENIED'});
        if(path==='/api/admin/accounts' && request.method==='GET')return respond(200,{accounts:await store.read(['accounts'],state=>state.rows('accounts').sort((a,b)=>a.username.localeCompare(b.username)).map(accountSummary)),owner:{username:config.username,is_admin:true},permission_options:policy.filter(item=>!item.admin_only)});
        const edit=/^\/api\/admin\/accounts(?:\/(\d+))?$/.exec(path);if(edit && request.method==='POST'){let values;try{values=await this.jsonBody(request);}catch{return respond(400,{error:'Enter valid account details.'});}try{return respond(200,{saved:true,account:await saveAccount(store,edit[1]?Number(edit[1]):null,values,config.username)});}catch(error){return respond(error.status || 400,{error:error.message});}}
        return null;
    }
}
