/* API failures must never display an HTML page as a JSON parser exception. */
(function(root) {
    const signals=new WeakMap();
    const uploadId=()=>{if(root.crypto?.randomUUID)return root.crypto.randomUUID();const bytes=new Uint8Array(16);root.crypto.getRandomValues(bytes);bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;const hex=[...bytes].map(value=>value.toString(16).padStart(2,'0')).join('');return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);};
    let pendingRequests=0,retryNotBefore=0;
    const pause=(ms,signal)=>new Promise((resolve,reject)=>{
        if(signal?.aborted)return reject(new DOMException('Aborted','AbortError'));
        const abort=()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));};
        const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},ms);
        signal?.addEventListener('abort',abort,{once:true});
    });
    async function read(response) {
        const type=(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if(type!=='application/json' && !type.endsWith('+json')) {
            const detail=response.status===429 ? 'The service is busy. Please wait a moment and try again.' : [502,503,504].includes(response.status) ? 'The delivery service is temporarily unavailable. Please try again shortly.' : response.status===404 ? 'The API route was not found.' : 'The server returned a web page instead of application data.';
            let path='';try{path=new URL(response.url).pathname;}catch{ /* Synthetic test responses have no URL. */ }
            const reference=response.headers.get('x-nf-request-id');
            const diagnostic={status:response.status,path,contentType:type || 'missing',redirected:response.redirected,requestId:reference || undefined};
            root.console?.warn('Unexpected delivery API response',diagnostic);
            throw new Error(detail+' (HTTP '+response.status+(path?' · '+path:'')+').'+(reference?' Reference: '+reference+'.':'')+' Try refreshing the page.');
        }
        let result;
        try { result=await response.json(); }
        catch { throw new Error('The delivery service returned an invalid response. Try again, or check the backend connection.'); }
        if(!result || typeof result!=='object')throw new Error('The delivery service returned an incomplete response. Try again.');
        if(!response.ok){if(response.status===401 && result.code==='LOGIN_REQUIRED' && root.location && !root.location.pathname.startsWith('/login'))root.location.assign('/login?next='+encodeURIComponent(root.location.pathname+root.location.search+root.location.hash));throw new Error(result.error || 'The delivery service could not complete this request (HTTP '+response.status+').');}
        if(result.auto_wait && result.poll_url && /^\/api\/jobs\/[a-f0-9-]{36}$/.test(result.poll_url)) {
            const signal=signals.get(response),deadline=Date.now()+15*60*1000;
            while(Date.now()<deadline){
                await pause(1000,signal);
                const job=await read(await request(result.poll_url,{signal}));
                if(job.state==='failed')throw new Error(job.message || 'The operation failed.');
                if(job.state==='ready')return job.result;
            }
            throw new Error('The operation is still processing. Check the records before retrying.');
        }
        return result;
    }
    async function request(input,options) {
        pendingRequests++;
        try{return await performRequest(input,options);}finally{pendingRequests--;}
    }
    async function performRequest(input,options) {
        if(root.Api?.ready && !String(input).startsWith('/api/auth/'))await root.Api.ready;
        const accept=new Headers(options?.headers);if(!accept.has('Accept'))accept.set('Accept','application/json');
        if(root.document?.documentElement?.dataset.localEpoch)accept.set('X-Local-Epoch',root.document.documentElement.dataset.localEpoch);
        options={...options,headers:accept,credentials:options?.credentials || 'same-origin'};
        const native=root.document?.documentElement?.dataset.hosting==='netlify';
        if(native && options?.method==='POST' && typeof Blob!=='undefined' && options.body instanceof Blob && /^\/api\/(deliveries|unit-tracker\/import|maintenance\/)/.test(String(input))) {
            const file=options.body,requestId=uploadId(),headers=new Headers(options.headers);
            headers.set('Idempotency-Key',requestId);
            if(file.size>3*1024*1024){
                const session=await read(await request('/api/uploads/start',{method:'POST',headers:{'Content-Type':'application/json'},signal:options.signal,body:JSON.stringify({target:String(input),size:file.size,request_id:requestId})}));
                for(let offset=0,index=0;offset<file.size;offset+=3*1024*1024,index++)await read(await request('/api/uploads/'+session.upload_id+'/'+index,{method:'POST',signal:options.signal,headers:{'Content-Type':'application/octet-stream'},body:file.slice(offset,offset+3*1024*1024)}));
                return request('/api/uploads/'+session.upload_id+'/complete',{method:'POST',signal:options.signal});
            }
            options={...options,headers};
        }
        let response;
        const method=(options.method || (typeof Request!=='undefined' && input instanceof Request?input.method:'GET')).toUpperCase();
        try {
            for(let attempt=0;;attempt++){
                if(method==='GET' && retryNotBefore>Date.now())await pause(retryNotBefore-Date.now(),options.signal);
                response=await fetch(input,options);
                if(method!=='GET' || attempt>=3 || ![429,502,503,504].includes(response.status))break;
                const header=response.headers.get('Retry-After');
                const specified=header && (/^\d+(?:\.\d+)?$/.test(header)?Number(header)*1000:Date.parse(header)-Date.now());
                const delay=Number.isFinite(specified) && specified>=0?specified:1000*2**attempt;
                // Respect long provider delays without keeping this screen waiting indefinitely.
                if(delay>30000)break;
                await response.body?.cancel();
                retryNotBefore=Math.max(retryNotBefore,Date.now()+delay);
            }
        }
        catch(error) {
            if(error.name==='AbortError')throw error;
            throw new Error('Cannot reach the delivery service. Check the connection and backend. If you were saving, check the history before retrying.');
        }
        const type=(response.headers.get('content-type') || '').toLowerCase();
        if(!response.ok || (!type.includes('application/json') && !type.includes('+json')))await read(response);
        if(options?.signal)signals.set(response,options.signal);
        return response;
    }
    const sectionFor=path=>path.startsWith('/unit-tracker')?'delivery_tracker':path.startsWith('/mobile-phones')?'delivery_tracker':path==='/' || path==='/index.html'?'delivery_tracker':path.startsWith('/maintenance') || path.startsWith('/trip-print')?'unit_maintenance':path.startsWith('/dispatch')?'dispatch_tasks':path.startsWith('/edit')?'edit_deliveries':path.startsWith('/cloud-settings')?'cloud_settings':path.startsWith('/admin-settings')?'admin_settings':path.startsWith('/delivery')?'delivery_tracker':null;
    root.Api={read,fetch:request,user:null,sectionFor,can:(section,write=false)=>!root.document?.documentElement?.dataset.auth || Boolean(root.Api.user?.is_admin || root.Api.user?.permissions?.[section]==='edit' || !write && root.Api.user?.permissions?.[section]==='view')};
    Object.defineProperty(root.Api,'busy',{get:()=>pendingRequests>0 || retryNotBefore>Date.now()});
    async function initializeAccess(){
        const data=await read(await fetch('/api/auth/session'));
        if(!data.authenticated){root.location.replace('/login?next='+encodeURIComponent(root.location.pathname+root.location.search));throw new Error('Please sign in to continue.');}
        root.Api.user=data;
        const section=sectionFor(root.location.pathname),detail=root.location.pathname.startsWith('/delivery');
        if(section && !root.Api.can(section) && !(detail && root.Api.can('edit_deliveries'))){root.location.replace(data.landing_path || '/login');throw new Error('This section is not permitted for your account.');}
        const nav=root.document.querySelector('.main-nav');
        if(nav){for(const link of nav.querySelectorAll('a[href]')){const path=new URL(link.href,root.location.origin).pathname,permission=sectionFor(path);if(permission && (!root.Api.can(permission) || permission==='cloud_settings' && root.document.documentElement.dataset.hosting!=='netlify'))link.remove();}if(data.is_admin && !nav.querySelector('[href="/admin-settings"]')){const link=root.document.createElement('a');link.href='/admin-settings';link.className='nav-link';link.textContent='Admin settings';if(section==='admin_settings')link.setAttribute('aria-current','page');const signout=nav.querySelector('button');nav.insertBefore(link,signout || null);}}
        if(section && !root.Api.can(section,true)){
            root.document.body.classList.add('view-only');
            const upload=root.document.querySelector('[aria-labelledby="upload-title"]');if(upload){upload.hidden=true;const overview=upload.parentElement;if(overview?.classList.contains('delivery-overview'))overview.style.gridTemplateColumns='1fr';}
            const note=root.document.createElement('p');note.className='access-notice';note.textContent='View-only access';(root.document.querySelector('main .hero') || root.document.querySelector('main'))?.append(note);
            const hideActions=()=>{for(const button of root.document.querySelectorAll('main button,dialog button'))if(/^(?:(?:save|update|add|record|edit|remove|restore|replace|re-upload|undo|reverse|postpone|mark)\b|plan(?: a| van)? trip\b|arrived\?|resolved\?)/i.test(button.textContent.trim()) && !button.hidden){button.hidden=true;button.dataset.accessHidden='true';}for(const form of root.document.querySelectorAll('form'))if(form.querySelector('[data-access-hidden]'))for(const input of form.querySelectorAll('input,select,textarea'))if(!input.disabled)input.disabled=true;};
            hideActions();new MutationObserver(hideActions).observe(root.document.body,{childList:true,subtree:true});
        }
        const hideLinks=()=>{for(const link of root.document.querySelectorAll('main a[href]')){const url=new URL(link.href,root.location.origin),permission=sectionFor(url.pathname);if(url.origin===root.location.origin && permission && !root.Api.can(permission) && !(url.pathname.startsWith('/delivery') && root.Api.can('edit_deliveries')))link.hidden=true;}};hideLinks();new MutationObserver(hideLinks).observe(root.document.body,{childList:true,subtree:true});
        return data;
    }
    if(root.document?.documentElement?.dataset.auth==='required'){
        if(!root.location.pathname.startsWith('/login')){root.Api.ready=initializeAccess();root.Api.ready.catch(()=>{});}
        const nav=root.document.querySelector('.main-nav');if(nav){const button=root.document.createElement('button');button.type='button';button.className='nav-link';button.textContent='Sign out';button.addEventListener('click',async()=>{button.disabled=true;try{await read(await request('/api/auth/logout',{method:'POST'}));root.location.replace('/login');}catch(error){button.disabled=false;button.textContent=error.message;}});nav.append(button);}
    }
    if(typeof module!=='undefined')module.exports=root.Api;
})(typeof window!=='undefined'?window:globalThis);
