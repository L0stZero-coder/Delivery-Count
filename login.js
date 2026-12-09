(function(){
    const el=id=>document.getElementById(id),requested=new URLSearchParams(location.search).get('next') || '/';
    let next='/';try{const target=new URL(requested,location.origin);if(target.origin===location.origin && !target.pathname.startsWith('/login'))next=target.pathname+target.search+target.hash;}catch{}
    function destination(result){const path=new URL(next,location.origin).pathname,section=Api.sectionFor(path),allowed=result.is_admin || result.permissions?.[section] || path.startsWith('/delivery') && result.permissions?.edit_deliveries;return section && allowed?next:result.landing_path || '/';}
    el('login-form').addEventListener('submit',async event=>{event.preventDefault();el('sign-in').disabled=true;el('login-message').textContent='';try{const result=await Api.read(await Api.fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:el('username').value,password:el('password').value})}));el('password').value='';location.replace(destination(result));}catch(error){el('login-message').textContent=error.message;}finally{el('sign-in').disabled=false;}});
    Api.fetch('/api/auth/session').then(Api.read).then(result=>{if(result.authenticated)location.replace(destination(result));}).catch(error=>{el('login-message').textContent=error.message;});
})();
