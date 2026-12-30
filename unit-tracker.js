(async function() {
    const $=id=>document.getElementById(id),Core=window.UnitTracker,selected=new Set();
    let orders=[],matching=[],limit=100,editing=null,units=[],agentAvailable=false,currentRun=null,fedexSettings=null,dpdSettings=null;
    const number=new Intl.NumberFormat('en-GB'),money=new Intl.NumberFormat('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2});
    const message=(id,value,error=false)=>{const node=$(id);node.textContent=value;node.className=error?'error':'success';};
    const delivered=row=>row.parcels.length>0 && row.parcels.every(parcel=>parcel.status==='Delivered');
    const category=row=>!row.parcels.length?'untracked':delivered(row)?'delivered':row.parcels.every(parcel=>['Not checked','Needs manual check'].includes(parcel.status))?'unchecked':'pending';
    function cell(tr,value,className=''){const td=tr.insertCell();td.textContent=value ?? '';td.className=className;return td;}
    function parcelLink(parcel){const url=Core.trackingUrl(parcel),node=document.createElement(url?'a':'span');node.textContent=(parcel.courier || 'Choose courier')+' · '+parcel.number;node.className='tracker-link';if(url){node.href=url;node.target='_blank';node.rel='noopener noreferrer';node.title='Open official courier tracking';}return node;}
    function selection(){
        const count=matching.filter(row=>selected.has(row.id)).length;
        $('selection-count').textContent=count?number.format(count)+' selected · CSV includes selected matching orders':'No selection · CSV includes all matching orders';
        $('clear-selected').hidden=selected.size===0;$('select-all').checked=matching.length>0 && count===matching.length;$('select-all').indeterminate=count>0 && count<matching.length;
    }
    function render(){
        const q=Core.key($('search').value),filters=MultiFilters.values('delivery-filter'),couriers=MultiFilters.values('courier-filter'),stocks=MultiFilters.values('stock-filter').map(Core.key);
        matching=orders.filter(row=>(!q || Core.key([row.reference,row.from_store,row.to_store,...row.parcels.map(p=>p.number)].join(' ')).includes(q)) && (!filters.length || filters.some(filter=>filter==='pending'?row.parcels.length>0 && !delivered(row):category(row)===filter)) && (!couriers.length || row.parcels.some(p=>couriers.includes(p.courier))) && (!stocks.length || stocks.includes(Core.key(row.stock_type))));
        const ids=new Set(matching.map(row=>row.id));for(const id of selected)if(!ids.has(id))selected.delete(id);
        const fragment=document.createDocumentFragment();
        for(const row of matching.slice(0,limit)){
            const tr=document.createElement('tr'),box=document.createElement('input');box.type='checkbox';box.checked=selected.has(row.id);box.setAttribute('aria-label','Select '+row.reference);box.onchange=()=>{box.checked?selected.add(row.id):selected.delete(row.id);selection();};cell(tr,'').append(box);
            cell(tr,row.date);cell(tr,row.reference,'tracker-reference');cell(tr,row.from_store);cell(tr,row.to_store);
            const amount=Number(row.net_transfer_value.replace(/[£,]/g,''));cell(tr,row.net_transfer_value!=='' && Number.isFinite(amount)?money.format(amount):row.net_transfer_value,'num');
            cell(tr,Core.key(row.stock_type)==='external stock'?row.note:'');cell(tr,row.status);cell(tr,row.stock_type);cell(tr,row.manager);cell(tr,row.gm);cell(tr,Core.reportValues(row)[10]);
            const status=document.createElement(row.parcels.length && Api.can('delivery_tracker',true)?'button':'span');if(status.tagName==='BUTTON'){status.type='button';status.title='Click to update delivery status';status.setAttribute('aria-label','Update delivery status for '+row.reference);status.onclick=()=>openStatus(row);status.disabled=Boolean(currentRun);}status.textContent=Core.deliveryStatus(row);status.className='tracker-status '+(delivered(row)?'delivered':row.parcels.some(p=>['Exception','Delayed','Returned','Delivery attempted','Needs manual check'].includes(p.status))?'problem':category(row)==='pending'?'pending':'');cell(tr,'').append(status);
            const links=cell(tr,'');for(const parcel of row.parcels){links.append(parcelLink(parcel));const checked=document.createElement('small');checked.className='tracker-checked';checked.textContent=parcel.check_error || (parcel.checked_at?parcel.status+' · '+(/^(?:Browser agent|FedEx API)$/.test(parcel.checked_by)?'Checked':'Recorded')+' '+new Date(parcel.checked_at).toLocaleString('en-GB'):parcel.status);links.append(checked);}
            cell(tr,Core.reportValues(row)[14],'num');
            const action=cell(tr,'');if(row.parcels.length && Api.can('delivery_tracker',true)){const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent='Update status';button.disabled=Boolean(currentRun);button.onclick=()=>openStatus(row);action.append(button);}
            fragment.append(tr);
        }
        $('transfer-rows').replaceChildren(fragment);$('empty-state').hidden=matching.length>0;$('load-more').hidden=matching.length<=limit;
        $('result-count').textContent=number.format(Math.min(limit,matching.length))+' of '+number.format(matching.length)+' matching orders';
        $('count-orders').textContent=number.format(orders.length);$('count-delivered').textContent=number.format(orders.filter(delivered).length);$('count-pending').textContent=number.format(orders.filter(row=>row.parcels.length && !delivered(row)).length);$('count-unchecked').textContent=number.format(orders.filter(row=>category(row)==='unchecked').length);$('count-untracked').textContent=number.format(orders.filter(row=>!row.parcels.length).length);selection();agentButtons();
    }
    const agentPath='/api/unit-tracker/browser-agent';
    function agentButtons(){
        $('check-tracking').disabled=!agentAvailable || Boolean(currentRun) || !matching.some(row=>row.parcels.length) || !Api.can('delivery_tracker',true);
        $('stop-tracking').hidden=!currentRun;$('show-tracking-browser').disabled=Boolean(currentRun);
    }
    async function cancelRun(run){if(!run?.id)return;try{await Api.read(await Api.fetch(agentPath+'/jobs/'+run.id+'/cancel',{method:'POST'}));}catch{/* The temporary run may already have expired. */}}
    async function stopTracking(quiet=false){const run=currentRun;if(!run)return;run.stopped=true;currentRun=null;await cancelRun(run);render();if(!quiet)$('agent-message').textContent='Stopped. Results already received remain in this temporary report.';}
    function fedexState(settings){
        fedexSettings=settings;
        $('fedex-environment').value=settings.environment;
        $('fedex-api-key').placeholder=settings.api_key_saved?'API Key saved — leave blank to keep it':'Paste the production API Key';
        $('fedex-secret-key').placeholder=settings.secret_key_saved?'Secret Key saved — leave blank to keep it':'Paste the matching production Secret Key';
        $('fedex-state').textContent=settings.configured?'Production credentials saved. Use Test connection to verify them.':settings.credentials_saved?'Test credentials saved. Production credentials are required for real tracking.':settings.api_key_saved?'API Key saved. Add its matching Secret Key.':'Add the production API Key and Secret Key.';
    }
    function dpdState(settings){
        dpdSettings=settings;$('dpd-environment').value=settings.environment;
        $('dpd-api-key').placeholder=settings.api_key_saved?'API Key saved — leave blank to keep it':'Paste the DPD Local Live Key';
        $('dpd-secret-key').placeholder=settings.secret_key_saved?'Secret Key saved — leave blank to keep it':'Paste the matching DPD Local Secret';
        $('dpd-state').textContent=settings.credentials_saved?'DPD Local '+(settings.environment==='production'?'Live':'Sandbox')+' credentials saved privately. API tracking is not connected yet.':settings.api_key_saved?'API Key saved. Add its matching Secret Key.':'Add your DPD Local Key and Secret when available.';
    }
    async function refreshAgent(){
        const agent=await Api.read(await Api.fetch(agentPath+'/status'));agentAvailable=agent.available;$('agent-message').textContent=agent.message;
        if(agentAvailable)$('tracker-mode').textContent=agent.fedex_configured?'FedEx API · DPD browser':'FedEx setup needed · DPD browser';
        $('fedex-settings').hidden=!agentAvailable || !Api.user?.is_admin;
        if(!$('fedex-settings').hidden)fedexState(await Api.read(await Api.fetch(agentPath+'/fedex')));
        $('dpd-settings').hidden=!agentAvailable || !Api.user?.is_admin;
        if(!$('dpd-settings').hidden)dpdState(await Api.read(await Api.fetch(agentPath+'/dpd')));
        agentButtons();
    }
    $('fedex-form').onsubmit=async event=>{
        event.preventDefault();$('save-fedex').disabled=true;
        try{
            const result=await Api.read(await Api.fetch(agentPath+'/fedex',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:fedexSettings?.revision || 0,environment:$('fedex-environment').value,api_key:$('fedex-api-key').value,secret_key:$('fedex-secret-key').value})}));
            $('fedex-form').reset();fedexState(result);await refreshAgent();message('fedex-message',result.configured?'Production credentials saved privately. Test the connection next.':'Settings saved. Complete the production credentials to enable live tracking.');
        }catch(error){message('fedex-message',error.message,true);}finally{$('save-fedex').disabled=false;}
    };
    $('test-fedex').onclick=async()=>{
        $('test-fedex').disabled=true;message('fedex-message','Checking FedEx credentials…');
        try{const result=await Api.read(await Api.fetch(agentPath+'/fedex/test',{method:'POST'}));message('fedex-message',result.real_tracking?'FedEx accepted the production credentials. You can check real shipments now.':'FedEx accepted the test credentials. Add production credentials for real shipments.');}
        catch(error){message('fedex-message',error.message,true);}finally{$('test-fedex').disabled=false;}
    };
    $('dpd-form').onsubmit=async event=>{
        event.preventDefault();$('save-dpd').disabled=true;
        try{
            const result=await Api.read(await Api.fetch(agentPath+'/dpd',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:dpdSettings?.revision || 0,environment:$('dpd-environment').value,api_key:$('dpd-api-key').value,secret_key:$('dpd-secret-key').value})}));
            $('dpd-form').reset();dpdState(result);message('dpd-message','DPD Local settings saved privately on this PC. API tracking is not connected yet.');
        }catch(error){message('dpd-message',error.message,true);}finally{$('save-dpd').disabled=false;}
    };
    $('check-tracking').onclick=async()=>{
        if(currentRun || !agentAvailable)return;
        const rows=selected.size?matching.filter(row=>selected.has(row.id)):matching;
        const parcels=[...new Map(rows.flatMap(row=>row.parcels).map(p=>[p.courier+':'+p.number,{number:p.number,courier:p.courier}])).values()];
        if(!parcels.length)return;
        const run={id:null,stopped:false};currentRun=run;render();$('agent-message').textContent='Starting checks for '+parcels.length+' unique parcels…';
        try{
            const created=await Api.read(await Api.fetch(agentPath+'/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({parcels,show_browser:$('show-tracking-browser').checked})}));run.id=created.job_id;
            if(run.stopped){await cancelRun(run);return;}
            for(;;){
                const result=await Api.read(await Api.fetch(agentPath+'/jobs/'+run.id));
                if(run.stopped || currentRun!==run)return;
                Core.mergeTrackingResults(orders,result.results);render();$('agent-message').textContent=result.completed+' / '+result.total+' unique parcels · '+result.message;
                if(!['queued','running'].includes(result.state))break;
                await new Promise(resolve=>setTimeout(resolve,1200));
            }
        }catch(error){if(!run.stopped)$('agent-message').textContent=error.message;}
        finally{await cancelRun(run);if(currentRun===run){currentRun=null;render();}}
    };
    $('stop-tracking').onclick=()=>stopTracking();
    addEventListener('pagehide',()=>{if(currentRun?.id)navigator.sendBeacon(agentPath+'/jobs/'+currentRun.id+'/cancel','');});
    function openStatus(row){
        editing=row;$('status-order').textContent=row.reference+' · '+row.from_store+' → '+row.to_store;$('status-message').textContent='';
        const fragment=document.createDocumentFragment();row.parcels.forEach((parcel,index)=>{
            const group=document.createElement('section');group.className='tracker-parcel';const summary=document.createElement('div'),label=document.createElement('strong');label.textContent='Parcel '+(index+1);summary.append(label,parcelLink(parcel));group.append(summary);
            for(const [field,title,options] of [['courier','Courier',['','FedEx','DPD']],['status','Delivery status',Core.statuses]]){
                const label=document.createElement('label');label.textContent=title;const select=document.createElement('select');select.dataset.parcel=index;select.dataset.field=field;
                for(const value of options){const option=document.createElement('option');option.value=value;option.textContent=value || 'Choose courier';select.append(option);}select.value=parcel[field] || '';label.append(select);group.append(label);
            }
            const note=document.createElement('small');note.className='tracker-checked';note.textContent=parcel.checked_at?'Last recorded '+new Date(parcel.checked_at).toLocaleString('en-GB')+(parcel.checked_by?' by '+parcel.checked_by:''):'Not yet checked on the courier website.';group.append(note);fragment.append(group);
        });$('parcel-fields').replaceChildren(fragment);$('status-dialog').showModal();
    }
    $('status-form').onsubmit=async event=>{event.preventDefault();const current=editing,parcels=structuredClone(current.parcels);for(const field of $('parcel-fields').querySelectorAll('select'))parcels[Number(field.dataset.parcel)][field.dataset.field]=field.value;$('save-status').disabled=true;try{for(const parcel of parcels){if(parcel.status!=='Not checked' && !parcel.courier)throw new Error('Choose a courier before recording the delivery status.');parcel.checked_at=parcel.status==='Not checked'?'':new Date().toISOString();parcel.checked_by=Api.user?.username || 'This tab';}current.parcels=parcels;$('status-dialog').close();render();message('tracker-message','Statuses updated for this temporary report.');}catch(error){message('status-message',error.message,true);}finally{$('save-status').disabled=false;}};
    $('close-status').onclick=()=>$('status-dialog').close();
    $('import-form').onsubmit=async event=>{event.preventDefault();const file=$('transfer-file').files[0];if(!file)return;if(file.size>100*1024*1024){message('import-message','Choose a file up to 100 MB.',true);return;}$('import-button').disabled=true;message('import-message','Importing transfers…');try{units=(await Api.read(await Api.fetch('/api/unit-tracker/units'))).units;const parsed=UnitTransferImport.orders(new Uint8Array(await file.arrayBuffer()),'.'+file.name.split('.').pop().toLowerCase(),XLSX);await stopTracking(true);orders=Core.assignUnits(parsed,units);selected.clear();limit=100;render();message('import-message',orders.length+' temporary orders loaded. The previous list has been replaced.');$('import-form').reset();}catch(error){message('import-message',error.message,true);}finally{$('import-button').disabled=false;}};
    $('download-csv').onclick=()=>{const rows=selected.size?matching.filter(row=>selected.has(row.id)):matching;const url=URL.createObjectURL(new Blob(['\uFEFF',Core.csv(rows)],{type:'text/csv;charset=utf-8'})),link=document.createElement('a');link.href=url;link.download='unit-tracker-'+new Date().toISOString().slice(0,10)+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);message('tracker-message',number.format(rows.length)+' orders exported.');};
    for(const id of ['search','delivery-filter','courier-filter','stock-filter'])$(id).addEventListener(id==='search'?'input':'change',()=>{limit=100;render();});
    $('clear-filters').onclick=()=>{$('search').value='';for(const id of ['delivery-filter','courier-filter','stock-filter'])MultiFilters.clear(id);limit=100;render();};
    $('clear-selected').onclick=()=>{selected.clear();render();};$('select-all').onchange=()=>{if($('select-all').checked)for(const row of matching)selected.add(row.id);else selected.clear();render();};$('load-more').onclick=()=>{limit+=100;render();};
    try{await Api.ready;const data=await Api.read(await Api.fetch('/api/unit-tracker/units'));units=data.units;orders=Core.assignUnits(orders,units);render();await refreshAgent();}catch(error){message('tracker-message','Could not load the Units directory: '+error.message,true);}
})();
