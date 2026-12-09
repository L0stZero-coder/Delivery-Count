(function(){
    const el=id=>document.getElementById(id),requested=new URLSearchParams(location.search).get('next') || '/';
    let next='/';try{const target=new URL(requested,location.origin);if(target.origin===location.origin && !target.pathname.startsWith('/login'))next=target.pathname+target.search+target.hash;}catch{}
    el('login-form').addEventListener('submit',async event=>{event.preventDefault();el('sign-in').disabled=true;el('login-message').textContent='';try{await Api.read(await Api.fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:el('username').value,password:el('password').value})}));el('password').value='';location.replace(next);}catch(error){el('login-message').textContent=error.message;}finally{el('sign-in').disabled=false;}});
    Api.fetch('/api/auth/session').then(Api.read).then(result=>{if(result.authenticated)location.replace(next);}).catch(error=>{el('login-message').textContent=error.message;});
})();
