/* Recoverable unit deletion is restricted to the signed-in administrator. */
(()=>{
    let target=null,working=false;
    const admin=()=>Boolean(Api.user?.is_admin);
    const post=(unit,action)=>Api.fetch('/api/maintenance/units/'+unit.id+'/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:unit.revision})}).then(Api.read);
    function updateAccess(){el('unit-deleted-open').hidden=!admin() || view!=='units';}
    function deleteButton(unit){
        const button=textElement('button','Delete','secondary unit-delete-button');button.type='button';button.setAttribute('aria-label','Delete unit '+unit.details['Units number']);
        button.onclick=()=>{if(!admin() || working)return;target=unit;el('unit-delete-description').textContent=unitLabel(unit)+' · '+unit.issues.length+' recorded '+(unit.issues.length===1?'issue':'issues');el('unit-delete-message').textContent='';el('unit-delete-dialog').showModal();};return button;
    }
    el('unit-delete-cancel').onclick=()=>{if(!working)el('unit-delete-dialog').close();};
    el('unit-delete-dialog').addEventListener('cancel',event=>{if(working)event.preventDefault();});
    el('unit-delete-confirm').onclick=async()=>{
        if(!admin() || !target || working)return;working=true;el('unit-delete-confirm').disabled=true;el('unit-delete-message').textContent='Deleting unit…';
        try{
            await post(target,'delete');selectedUnits.delete(target.id);expandedUnits.delete(target.id);expandedRepairs.delete(target.id);expandedResolved.delete(target.id);
            for(const issue of target.issues)selectedIssues.delete(issue.id);
            el('unit-delete-dialog').close();target=null;
            try{await loadUnits();el('page-message').textContent='Unit deleted. An administrator can restore it from Deleted units.';}catch{el('page-message').textContent='Unit deleted. Refresh to update the directory.';}
        }catch(error){el('unit-delete-message').textContent=error.message;}
        finally{working=false;el('unit-delete-confirm').disabled=false;}
    };
    async function loadDeleted(){
        const list=el('unit-deleted-list');el('unit-deleted-message').textContent='Loading deleted units…';
        try{
            const result=await Api.read(await Api.fetch('/api/maintenance/units/deleted'));list.replaceChildren();
            for(const unit of result.units){
                const row=textElement('div','','unit-deleted-row'),info=textElement('div');info.append(textElement('strong',unitLabel(unit)),textElement('p',unit.issue_count+' recorded '+(unit.issue_count===1?'issue':'issues')+' · Deleted '+showDate(unit.deleted_at),'issue-meta'));
                const restore=textElement('button','Restore','secondary');restore.type='button';restore.setAttribute('aria-label','Restore unit '+unit.details['Units number']);
                restore.onclick=async()=>{if(!admin() || working)return;working=true;restore.disabled=true;el('unit-deleted-message').textContent='Restoring unit…';try{await post(unit,'restore');await loadUnits();await loadDeleted();}catch(error){el('unit-deleted-message').textContent=error.message;restore.disabled=false;}finally{working=false;}};
                row.append(info,restore);list.append(row);
            }
            el('unit-deleted-message').textContent=result.units.length?'':'No deleted units.';
        }catch(error){el('unit-deleted-message').textContent=error.message;}
    }
    el('unit-deleted-open').onclick=()=>{if(!admin())return;el('unit-deleted-dialog').showModal();loadDeleted();};
    el('unit-deleted-close').onclick=()=>{if(!working)el('unit-deleted-dialog').close();};
    el('unit-deleted-dialog').addEventListener('cancel',event=>{if(working)event.preventDefault();});
    const issueDialog=document.createElement('dialog');issueDialog.id='unit-deleted-dialog-issues';issueDialog.style.cssText='width:min(720px,90vw);max-height:85vh;overflow:auto';document.body.append(issueDialog);
    async function showDeletedIssues(){
        issueDialog.replaceChildren(textElement('h2','Deleted repairs'));const close=textElement('button','Close','secondary');close.type='button';close.onclick=()=>issueDialog.close();issueDialog.append(close);if(!issueDialog.open)issueDialog.showModal();
        try{const data=await Api.read(await Api.fetch('/api/maintenance/issues/deleted'));for(const issue of data.issues){const row=textElement('div','','unit-deleted-row');row.append(textElement('span','Unit '+(issue.unit_label || issue.unit)+' · '+issue.description));const restore=textElement('button','Restore','secondary');restore.type='button';restore.onclick=async()=>{restore.disabled=true;try{await issuePost(issue,'restore');await loadUnits();await showDeletedIssues();}catch(error){restore.disabled=false;row.append(textElement('p',error.message));}};row.append(restore);issueDialog.append(row);}if(!data.issues.length)issueDialog.append(textElement('p','No deleted repairs.'));}catch(error){issueDialog.append(textElement('p',error.message));}
    }
    const deletedRepairs=textElement('button','Deleted repairs','secondary');deletedRepairs.type='button';deletedRepairs.hidden=true;deletedRepairs.onclick=showDeletedIssues;el('repair-title').parentElement.append(deletedRepairs);
    const oldAccess=updateAccess;updateAccess=()=>{oldAccess();deletedRepairs.hidden=!admin();};
    const issuePost=(issue,action)=>Api.fetch('/api/maintenance/issues/'+issue.id+'/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:issue.revision})}).then(Api.read);
    function issueDeleteButton(issue){const button=textElement('button','Delete','secondary unit-delete-button');button.type='button';button.onclick=()=>{issueDialog.replaceChildren(textElement('h2','Delete repair?'),textElement('p',issue.description),textElement('p','Remove this repair from active lists. Attachments and trip charges are retained. Restore it from Deleted repairs.'));const cancel=textElement('button','Cancel','secondary'),confirm=textElement('button','Delete repair','unit-delete-button');cancel.type=confirm.type='button';cancel.onclick=()=>issueDialog.close();confirm.onclick=async()=>{confirm.disabled=true;try{await issuePost(issue,'delete');selectedIssues.delete(issue.id);issueDialog.close();await loadUnits();}catch(error){confirm.disabled=false;issueDialog.append(textElement('p',error.message));}};issueDialog.append(cancel,confirm);issueDialog.showModal();};return button;}
    window.UnitAdmin={admin,updateAccess,deleteButton,issueDeleteButton,busy:()=>working || el('unit-delete-dialog').open || el('unit-deleted-dialog').open || issueDialog.open};
    updateAccess();
})();
