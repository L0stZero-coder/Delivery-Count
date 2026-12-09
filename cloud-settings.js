(function(){
    const el=id=>document.getElementById(id);
    const date=value=>new Date(value).toLocaleString('en-GB');
    async function load(){
        const data=await Api.read(await Api.fetch('/api/cloud/settings'));
        el('migration-state').textContent=data.migration.state==='complete'?'Migration complete · '+data.migration.records.toLocaleString('en-GB')+' records · '+date(data.migration.completed_at):'Ready to import into an empty cloud database.';
        el('routing-state').textContent=data.routing_configured?'Routing key saved · ready to use':'Routing key not configured';
        el('routing-state').className=data.routing_configured?'routing-saved':'routing-missing';
        el('routing-help').textContent=data.routing_configured?'Your key is stored securely'+(data.routing_source==='environment'?' in the server settings':' in the cloud database')+' and used automatically for every journey. You do not need to enter it again.':'Save your key once to enable van route calculations.';
        el('routing-editor').open=!data.routing_configured;
        el('routing-editor-label').textContent=data.routing_configured?'Replace saved routing key':'Add routing key';
        el('backups').replaceChildren();
        for(const item of data.backups){const li=document.createElement('li'),a=document.createElement('a');a.href='/api/cloud/backups/'+item.id;a.textContent=date(item.created_at)+' · '+item.records.toLocaleString('en-GB')+' records · Download snapshot';li.append(a);el('backups').append(li);}
        if(!data.backups.length){const li=document.createElement('li');li.textContent='No cloud backup yet. The first scheduled run will create one.';el('backups').append(li);}
    }
    el('routing-form').addEventListener('submit',async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;try{await Api.read(await Api.fetch('/api/cloud/settings/routing',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({api_key:el('routing-key').value})}));el('routing-key').value='';el('routing-message').textContent='Routing key saved securely. Future visits and journeys will use it automatically.';await load();}catch(error){el('routing-message').textContent=error.message;}finally{button.disabled=false;}});
    el('migration-form').addEventListener('submit',async event=>{event.preventDefault();const files=[...el('migration-files').files].sort((a,b)=>a.name.localeCompare(b.name)),button=el('migrate');button.disabled=true;try{let result;for(let index=0;index<files.length;index++){if(files[index].size>4*1024*1024)throw new Error('Use migration ZIP parts up to 4 MB, created by the export tool.');el('migration-message').textContent='Importing part '+(index+1)+' of '+files.length+'… Keep this page open.';result=await Api.read(await Api.fetch('/api/cloud/migrate',{method:'POST',headers:{'Content-Type':'application/zip'},body:files[index]}));}el('migration-message').textContent=result?.complete?'Migration complete. All records and attachments are available.':'Parts saved. Upload the remaining ZIP parts to finish.';await load();}catch(error){el('migration-message').textContent=error.message+' You can safely re-upload the same migration parts.';}finally{button.disabled=false;}});
    el('backup').addEventListener('click',async()=>{el('backup').disabled=true;try{const result=await Api.read(await Api.fetch('/api/cloud/backup',{method:'POST'}));el('backup-message').textContent=result.saved?'Backup saved.':result.message;await load();}catch(error){el('backup-message').textContent=error.message;}finally{el('backup').disabled=false;}});
    load().catch(error=>{el('cloud-message').textContent=error.message;});
})();
