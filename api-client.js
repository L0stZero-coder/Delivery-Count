/* API failures must never display an HTML page as a JSON parser exception. */
(function(root) {
    const signals=new WeakMap();
    const pause=(ms,signal)=>new Promise((resolve,reject)=>{
        if(signal?.aborted)return reject(new DOMException('Aborted','AbortError'));
        const abort=()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));};
        const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},ms);
        signal?.addEventListener('abort',abort,{once:true});
    });
    async function read(response) {
        const type=(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if(type!=='application/json' && !type.endsWith('+json')) {
            const detail=response.status===404 ? 'The API route was not found.' : 'The server returned a web page instead of application data.';
            throw new Error(detail+' Check the Netlify deployment server logs.');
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
        const native=root.document?.documentElement?.dataset.hosting==='netlify';
        if(native && options?.method==='POST' && typeof Blob!=='undefined' && options.body instanceof Blob && /^\/api\/(deliveries|maintenance\/)/.test(String(input))) {
            const file=options.body,requestId=root.crypto.randomUUID(),headers=new Headers(options.headers);
            headers.set('Idempotency-Key',requestId);
            if(file.size>3*1024*1024){
                const session=await read(await request('/api/uploads/start',{method:'POST',headers:{'Content-Type':'application/json'},signal:options.signal,body:JSON.stringify({target:String(input),size:file.size,request_id:requestId})}));
                for(let offset=0,index=0;offset<file.size;offset+=3*1024*1024,index++)await read(await request('/api/uploads/'+session.upload_id+'/'+index,{method:'POST',signal:options.signal,headers:{'Content-Type':'application/octet-stream'},body:file.slice(offset,offset+3*1024*1024)}));
                return request('/api/uploads/'+session.upload_id+'/complete',{method:'POST',signal:options.signal});
            }
            options={...options,headers};
        }
        let response;
        try {response=await fetch(input,options);}
        catch(error) {
            if(error.name==='AbortError')throw error;
            throw new Error('Cannot reach the delivery service. Check the connection and backend. If you were saving, check the history before retrying.');
        }
        const type=(response.headers.get('content-type') || '').toLowerCase();
        if(!response.ok || (!type.includes('application/json') && !type.includes('+json')))await read(response);
        if(options?.signal)signals.set(response,options.signal);
        return response;
    }
    root.Api={read,fetch:request};
    if(root.document?.documentElement?.dataset.auth==='required'){
        const nav=root.document.querySelector('.main-nav');if(nav){const button=root.document.createElement('button');button.type='button';button.className='nav-link';button.textContent='Sign out';button.addEventListener('click',async()=>{button.disabled=true;try{await read(await request('/api/auth/logout',{method:'POST'}));root.location.replace('/login');}catch(error){button.disabled=false;button.textContent=error.message;}});nav.append(button);}
    }
    if(typeof module!=='undefined')module.exports=root.Api;
})(typeof window!=='undefined'?window:globalThis);
