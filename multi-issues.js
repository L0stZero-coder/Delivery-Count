/* Independent unit drafts in one issue dialog; costs and files always belong to one draft. */
(()=>{
    const form=el('issue-form'),layout=form.querySelector('.issue-information-layout');
    const stack=document.createElement('div');stack.id='multi-issue-stack';layout.before(stack);
    const note=document.createElement('p');note.className='multi-issue-owner';form.querySelector('.issue-costs').before(note);
    let drafts=[],active=0,restoring=false;
    const text=(tag,value,className)=>{const node=document.createElement(tag);node.textContent=value;if(className)node.className=className;return node;};
    function capture(){
        const fields={};for(const input of form.querySelectorAll('input[id],select[id],textarea[id]'))if(input.type!=='file' && !input.closest('.invoice-reader'))fields[input.id]={value:input.value,checked:input.checked};
        return {editing:{...editing},fields,parts:readPartRows(),assignees:issueAssignees.map(person=>({...person})),quote:travelQuote,
            stops:[...el('travel-stops').querySelectorAll('input')].map(input=>input.value),
            files:[...el('issue-files').files],invoices:[...el('invoice-files').files],
            body:issuePayload(),partsText:el('issue-parts-summary').textContent,travelText:el('issue-travel-summary').textContent};
    }
    function stash(){if(drafts.length && !drafts[active].done)Object.assign(drafts[active],capture());}
    function filesInto(input,files){const transfer=new DataTransfer();for(const file of files)transfer.items.add(file);input.files=transfer.files;}
    function restore(draft){
        restoring=true;
        try{
            openIssue(draft.editing.unit,draft.editing.issue);
            editing={...draft.editing};
            for(const [id,value] of Object.entries(draft.fields)){const input=el(id);if(input){input.value=value.value;if(input.type==='checkbox')input.checked=value.checked;}}
            el('issue-parts-list').replaceChildren();
            for(const part of draft.parts){addPartRow({name:part.name,unit_cost_pence:part.unit_cost===''?null:Number(part.unit_cost)*100,quantity:part.quantity});const row=el('issue-parts-list').lastElementChild;row.querySelector('.part-quantity').value=part.quantity;row.querySelector('.part-unit-cost').value=part.unit_cost;}
            if(!draft.parts.length)addPartRow();
            travelQuote=draft.quote;el('travel-stops').replaceChildren();for(const stop of draft.stops)addTravelStop(stop);
            window.MaintenanceTeam?.load(draft.body.operation);window.UnitRecords?.refresh();
            issueAssignees=draft.assignees.map(person=>({...person}));renderAssigneeTags();
            filesInto(el('issue-files'),draft.files);filesInto(el('invoice-files'),draft.invoices);
            updateTravelState();renderTravelBreakdown();updateFinalCost();updateDateFields();window.BatchJourney?.apply();
        }finally{restoring=false;}
    }
    function activate(index,saveCurrent=true){
        if(saving || drafts[index]?.done)return;
        if(saveCurrent){if(!addAssignee())return;stash();}
        active=index;restore(drafts[index]);render();
    }
    function preview(draft,index){
        const grid=document.createElement('div');grid.className='issue-information-grid multi-issue-preview';
        const body=draft.body,unit=draft.editing.unit;
        for(const [area,title,value] of [
            ['unit','Unit '+(index+1),unit?unitLabel(unit):'Choose a unit'],['description','Issue',body.description || 'Not entered'],
            ['priority','Priority',body.priority],['status','Status',states[body.status]],['instructions','Instructions',body.instructions || '—'],
            ['raised','Raised issue date',body.raised_date],['travel','Travel charges',draft.travelText],['parts','Parts charge',draft.partsText],
            ['planned','Planned resolution date',body.planned_date || 'Not set'],['assignee','Who can do it',body.assigned_to || 'Not assigned'],
        ]){const cell=text('div','', 'issue-field issue-'+area+'-field');cell.append(text('span',title,'multi-field-label'),text('div',value,'multi-field-value'));grid.append(cell);}
        return grid;
    }
    function render(){
        // Move the live editor without cloning its handlers, file inputs or IDs.
        layout.remove();stack.replaceChildren();
        drafts.forEach((draft,index)=>{
            const section=document.createElement('section');section.className='multi-unit-block'+(index===active?' is-active':'')+(draft.done?' is-saved':'');
            const header=text('div','', 'multi-unit-heading'),unit=draft.editing.unit;
            header.append(text('strong','Unit '+(index+1)+(unit?' · '+unitLabel(unit):'')));
            const actions=text('div','', 'multi-unit-actions');
            if(draft.done)actions.append(text('span','Saved','delivery-tag tag-solved'));
            else if(index!==active){const edit=text('button','Edit this unit','secondary');edit.type='button';edit.onclick=()=>activate(index);actions.append(edit);}
            else actions.append(text('span','Editing','multi-unit-active'));
            if(drafts.length>1 && !draft.done){const remove=text('button','Remove','secondary');remove.type='button';remove.setAttribute('aria-label','Remove unit block '+(index+1));remove.onclick=()=>{if(saving)return;stash();drafts.splice(index,1);window.BatchJourney?.sync();const next=index<active?active-1:index===active?Math.min(index,drafts.length-1):active;active=next;restore(drafts[next]);render();};actions.append(remove);}
            header.append(actions);section.append(header);
            if(index===active){section.append(layout);layout.querySelector('label[for="issue-unit-search"]').textContent='Unit '+(index+1);}
            else{section.append(preview(draft,index));section.append(text('p',(draft.files.length+draft.invoices.length)+' pending attachment(s) · Parts and costs retained for this unit','multi-unit-files'));}
            stack.append(section);
        });
        note.textContent='Contractor, parts and attachments below belong to Unit '+(active+1)+'. Travel is shared across the selected units.';
        note.hidden=drafts.length<2;
        el('issue-save').textContent=drafts.length>1?(drafts.every(draft=>draft.done)?'Save journey':'Save issues ('+drafts.filter(draft=>!draft.done).length+')'):'Save issue';
    }
    function refresh(){
        // Refresh summaries without moving the live editor or interrupting its focused input.
        [...stack.children].forEach((section,index)=>{
            const draft=drafts[index];if(!draft)return;
            const title=section.querySelector('.multi-unit-heading strong');
            if(title)title.textContent='Unit '+(index+1)+(draft.editing.unit?' · '+unitLabel(draft.editing.unit):'');
            if(index!==active)section.querySelector('.multi-issue-preview')?.replaceWith(preview(draft,index));
        });
    }
    async function save(){
        if(saving || !addAssignee())return;stash();
        // Validate every draft before creating the first issue.
        for(let index=0;index<drafts.length;index++){
            if(drafts[index].done)continue;activate(index,false);
            if(!editing.unit){el('issue-unit-search').setCustomValidity('Choose an existing unit for this issue.');el('issue-unit-search').reportValidity();return;}
            if(!addAssignee() || !form.reportValidity())return;
            if(!el('issue-description').value.replace(/^\s*\d+\.\s*/gm,'').trim()){el('issue-message').textContent='Enter an issue for Unit '+(index+1)+'.';el('issue-description').focus();return;}
            if(el('include-travel').checked && !travelQuote){el('issue-message').textContent='Complete or disable travel charges for Unit '+(index+1)+'.';return;}
            try{window.UnitRecords?.validate();}catch(error){el('issue-message').textContent='Unit '+(index+1)+': '+error.message;return;}
            if(window.UnitRecords?.invalidMaintenance()){el('operation-maintenance-details').open=true;el('issue-message').textContent='Complete the maintenance staff dates and times for Unit '+(index+1)+'.';return;}
            const parts=readPartRows();if(parts.some(part=>!part.name.trim() || part.unit_cost==='' || !Number.isInteger(part.quantity) || part.quantity<1)){el('issue-parts-shortcut').click();el('issue-message').textContent='Complete the parts and costs for Unit '+(index+1)+'.';return;}
            const pending=[...el('issue-files').files,...el('invoice-files').files];if(pending.some(file=>!file.size || file.size>100*1024*1024)){el('issue-message').textContent='Unit '+(index+1)+': choose non-empty attachments up to 100 MB.';return;}
            stash();
        }
        if(window.BatchJourney && !window.BatchJourney.valid())return;
        saving=true;const controls=[...form.elements];controls.forEach(input=>input.disabled=true);let failed=-1;
        try{
            for(let index=0;index<drafts.length;index++){
                const draft=drafts[index];if(draft.done)continue;failed=index;
                el('issue-message').textContent='Saving Unit '+(index+1)+' of '+drafts.length+'…';
                const body=draft.body,path='/api/maintenance/units/'+draft.editing.unit.id+'/issues'+(draft.savedId?'/'+draft.savedId:'');
                const result=await Api.read(await Api.fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}));
                draft.savedId=result.issue_id;body.revision=(body.revision ?? -1)+1;draft.editing.issue={...body,id:result.issue_id,revision:body.revision};
                const uploads=[...draft.files.map(file=>({file,kind:draft.fields['attachment-kind'].value})),...draft.invoices.map(file=>({file,kind:'invoice'}))];
                for(const {file,kind} of uploads){await Api.read(await Api.fetch('/api/maintenance/issues/'+draft.savedId+'/attachments?'+new URLSearchParams({name:file.name,kind}),{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file}));}
                draft.done=true;
            }
            failed=active;await window.BatchJourney?.saveTrip(drafts);
            failed=-1;el('issue-dialog').close();try{await loadUnits();}catch{el('page-message').textContent='Issues saved. Refresh to load the updated history.';}
        }catch(error){el('issue-message').textContent=(drafts.every(draft=>draft.done)?'Shared journey: ':'Unit '+(failed+1)+': ')+error.message+' Completed units will not be saved again.';}
        finally{
            saving=false;controls.forEach(input=>input.disabled=false);
            if(failed>=0){const message=el('issue-message').textContent;activate(failed,false);el('issue-message').textContent=message;}
            if(failed>=0 && drafts.every(draft=>draft.done)){
                render();for(const control of form.elements)control.disabled=!['issue-save','issue-cancel'].includes(control.id);
            }else renumberTravelStops();
        }
    }
    window.MultiIssue={
        opened(){if(restoring)return;for(const control of form.elements)control.disabled=false;drafts=[capture()];active=0;window.BatchJourney?.reset();render();renumberTravelStops();el('issue-add-unit').disabled=Boolean(editing?.issue);},
        add(){if(saving || editing?.issue || !addAssignee())return;stash();restoring=true;try{openIssue();}finally{restoring=false;}drafts.push(capture());active=drafts.length-1;window.BatchJourney?.sync();render();el('issue-unit-search').focus();},
        hasMultiple:()=>drafts.length>1,save,drafts:()=>drafts,activeIndex:()=>active,stash,refresh,
    };
    // Keep summaries current while typing and selecting an existing unit.
    form.addEventListener('input',()=>{if(drafts.length && !saving)Object.assign(drafts[active],capture());});
    form.addEventListener('change',()=>{if(drafts.length && !saving)Object.assign(drafts[active],capture());});
})();
