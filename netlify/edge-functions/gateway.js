/* Stream requests to the persistent Python backend, with credentials kept at the edge. */
const json=(status,error) => new Response(JSON.stringify({error}),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const isApi=path => path==='/api' || path.startsWith('/api/');
async function digest(value) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
}
async function authenticated(request,user,password) {
    const authorization=request.headers.get('authorization') || '';
    if(!authorization.startsWith('Basic '))return false;
    try {
        const value=new TextDecoder().decode(Uint8Array.from(atob(authorization.slice(6)),char=>char.charCodeAt(0)));
        const [actual,expected]=await Promise.all([digest(value),digest(user+':'+password)]);
        let mismatch=0;for(let i=0;i<actual.length;i++)mismatch|=actual[i]^expected[i];
        return mismatch===0;
    } catch {return false;}
}
export async function gateway(request,context,env,fetchBackend=fetch) {
    const url=new URL(request.url),api=isApi(url.pathname);
    const base=env('DELIVERY_API_URL'),token=env('DELIVERY_API_TOKEN'),user=env('DELIVERY_SITE_USERNAME'),password=env('DELIVERY_SITE_PASSWORD');
    const platformLogin=env('DELIVERY_SITE_AUTH')==='netlify';
    if(!base || !token || token.length<32 || (!platformLogin && (!user || !password || password.length<12))) {
        return api ? json(503,'Netlify backend setup is incomplete. Configure DELIVERY_API_URL, DELIVERY_API_TOKEN and the site login in Netlify, then redeploy.') : context.next();
    }
    if(!platformLogin && !await authenticated(request,user,password)) {
        if(api)return json(401,'Your session has expired. Reload the website and sign in again.');
        return new Response('Sign in to Delivery Count.',{status:401,headers:{'WWW-Authenticate':'Basic realm="Delivery Count", charset="UTF-8"','Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'}});
    }
    if(!api)return context.next();
    let backend;
    try {
        backend=new URL(base);
        if(backend.protocol!=='https:' || backend.username || backend.password || backend.search || backend.hash || !['','/'].includes(backend.pathname))throw new Error();
        const host=backend.hostname.toLowerCase();
        if(host==='localhost' || host.endsWith('.local') || host==='[::1]' || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host))throw new Error();
    } catch {return json(503,'DELIVERY_API_URL must be the public HTTPS origin of the Python backend, without a path. A localhost or private Wi-Fi address cannot be reached by Netlify.');}
    const headers=new Headers(request.headers);
    for(const name of ['authorization','cookie','host','connection','content-length','transfer-encoding','te','upgrade','keep-alive','x-delivery-token','accept-encoding'])headers.delete(name);
    headers.set('X-Delivery-Token',token);
    headers.set('Accept-Encoding','identity');
    const target=new URL(url.pathname+url.search,backend);
    try {
        const response=await fetchBackend(target,{method:request.method,headers,body:['GET','HEAD'].includes(request.method)?undefined:request.body,
            duplex:'half',redirect:'manual',signal:AbortSignal.timeout(55000)});
        const type=(response.headers.get('content-type') || '').toLowerCase();
        const binary=request.method==='GET' && /^\/api\/maintenance\/(attachments\/\d+|units\/\d+\/photo)$/.test(url.pathname);
        if(response.status>=300 && response.status<400 && response.status!==304)return json(502,'The backend redirected this API request. Check DELIVERY_API_URL points directly to the running Python service.');
        if(type.includes('text/html') || (!binary && !type.includes('application/json') && !type.includes('+json')))
            return json(502,'The backend returned a web page instead of application data. Check DELIVERY_API_URL and that the Python service is running.');
        const resultHeaders=new Headers(response.headers);
        for(const name of ['content-encoding','content-length','set-cookie','www-authenticate'])resultHeaders.delete(name);
        resultHeaders.set('Cache-Control','no-store');resultHeaders.set('X-Content-Type-Options','nosniff');
        return new Response(response.body,{status:response.status,headers:resultHeaders});
    } catch {
        return json(502,'The delivery backend could not be reached. Check the backend is online. If you were saving or uploading, check the history before retrying.');
    }
}
export default (request,context) => gateway(request,context,name=>Netlify.env.get(name));
