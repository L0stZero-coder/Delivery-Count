const dispatchEl = id => document.getElementById(id);
const dispatchStates = {open:'Open',postponed:'Postponed',solved:'Resolved'};
const dispatchPriorities = {low:'Low',medium:'Medium',high:'High',urgent:'Urgent'};
const dispatchToday = () => new Date().toLocaleDateString('sv-SE');
const dispatchDate = value => value ? new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(value)) : 'Not scheduled';
const dispatchText = (tag,value,className) => { const node=document.createElement(tag);node.textContent=value;if(className)node.className=className;return node; };
let dispatchData={items:[],units:[]}, dispatchView='pending', dispatchSnapshot='', dispatchEditing=null, dispatchSaving=false, dispatchLoading=false;
let dispatchUnit=null, dispatchUnitMatches=[], dispatchUnitIndex=-1;
const dispatchExpanded=new Set();
const dispatchKey = item => item.kind+'-'+item.id;
const dispatchUnitLabel = unit => [unit.number,unit.name].filter(Boolean).join(' · ');
const dispatchRequestId = () => window.crypto?.randomUUID?.() || 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,char => {const n=Math.random()*16|0;return (char==='x'?n:(n&3|8)).toString(16);});

function renderDispatch() {
    const all=dispatchData.items, today=dispatchToday();
    const pending=all.filter(item => item.status!=='solved');
    dispatchEl('dispatch-pending').textContent=pending.length;
    dispatchEl('dispatch-overdue').textContent=pending.filter(item => item.planned_date && item.planned_date<today).length;
    dispatchEl('dispatch-postponed').textContent=pending.filter(item => item.status==='postponed').length;
    dispatchEl('dispatch-resolved').textContent=all.length-pending.length;
    window.dispatchEvent(new CustomEvent('dispatch-count',{detail:pending.length}));
    const query=dispatchEl('dispatch-search').value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const sources=MultiFilters.values('dispatch-source'), priorities=MultiFilters.values('dispatch-priority');
    const matches=all.filter(item => (item.status==='solved')===(dispatchView==='completed')
        && (!sources.length || sources.includes(item.kind)) && (!priorities.length || priorities.includes(item.priority))
        && query.every(token => [item.title,item.instructions,item.unit?.number,item.unit?.name,item.unit?.address].join(' ').toLocaleLowerCase().includes(token)));
    const priorityOrder={urgent:0,high:1,medium:2,low:3};
    matches.sort((a,b) => dispatchView==='completed' ? (b.solved_date || '').localeCompare(a.solved_date || '') || b.id-a.id
        : Number(!(a.planned_date && a.planned_date<today))-Number(!(b.planned_date && b.planned_date<today))
            || priorityOrder[a.priority]-priorityOrder[b.priority] || (a.planned_date || '9999').localeCompare(b.planned_date || '9999') || b.id-a.id);
    dispatchEl('dispatch-matching').textContent=matches.length+(matches.length===1?' task':' tasks');
    dispatchEl('dispatch-view-pending').setAttribute('aria-pressed',String(dispatchView==='pending'));
    dispatchEl('dispatch-view-completed').setAttribute('aria-pressed',String(dispatchView==='completed'));
    const fragment=document.createDocumentFragment();
    for(const item of matches) {
        const row=document.createElement('tr'), task=row.insertCell(), details=document.createElement('details');
        details.open=dispatchExpanded.has(dispatchKey(item));
        const heading=dispatchText('summary',item.title,'dispatch-task-summary');
        details.append(heading);
        const body=dispatchText('div','','dispatch-task-details');
        body.append(dispatchText('p',item.instructions || 'No additional instructions.'));
        body.append(dispatchText('p','Assigned to Dispatch · '+(item.kind==='issue'?'Issue #':'Task #')+item.id+' · Raised '+dispatchDate(item.raised_date || item.created_at.slice(0,10))));
        if(item.unit) {
            body.append(dispatchText('p',item.unit.address || 'Address not added.'));
            const link=dispatchText('a','Open unit issue in Unit Maintenance');link.href='/maintenance?issue='+item.id;body.append(link);
        }
        for(const file of item.attachments) {
            const link=dispatchText('a',(file.kind==='invoice'?'Invoice: ':'Evidence: ')+file.name);
            link.href='/api/maintenance/attachments/'+file.id+'?preview=1';link.target='_blank';link.rel='noopener';body.append(link);
        }
        details.append(body); task.append(details);
        if(item.unit) task.append(dispatchText('span',dispatchUnitLabel(item.unit),'dispatch-task-unit'));
        details.addEventListener('toggle',() => {if(details.open)dispatchExpanded.add(dispatchKey(item));else dispatchExpanded.delete(dispatchKey(item));});
        row.insertCell().append(dispatchText('span',item.kind==='issue'?'Unit issue':'Dispatch task','dispatch-tag dispatch-source'));
        const due=row.insertCell();due.className='dispatch-date';due.textContent=dispatchDate(dispatchView==='completed'?item.solved_date:item.planned_date);
        if(item.status!=='solved' && item.planned_date && item.planned_date<today) due.append(dispatchText('small','Overdue'));
        row.insertCell().append(dispatchText('span',dispatchPriorities[item.priority],'dispatch-tag dispatch-priority-'+item.priority));
        row.insertCell().append(dispatchText('span',dispatchStates[item.status],'dispatch-tag dispatch-'+item.status));
        const update=dispatchText('button',item.kind==='issue'?'Update status':'Update task','secondary');update.type='button';update.addEventListener('click',() => openDispatchTask(item));
        row.insertCell().append(update);fragment.append(row);
    }
    if(!matches.length) {const row=document.createElement('tr'),cell=row.insertCell();cell.colSpan=6;cell.className='dispatch-empty';cell.textContent=dispatchView==='completed'?'No resolved tasks match this view.':'No pending tasks match this view.';fragment.append(row);}
    dispatchEl('dispatch-rows').replaceChildren(fragment);
}
async function loadDispatch(auto=false) {
    if(dispatchLoading || (auto && (dispatchEl('dispatch-task-dialog').open || MultiFilters.isOpen())))return;
    dispatchLoading=true;
    try {
        const response=await Api.fetch('/api/dispatch'),data=await Api.read(response);
        if(!response.ok)throw new Error(data.error || 'Could not load Dispatch tasks.');
        if(auto && dispatchEl('dispatch-task-dialog').open)return;
        const snapshot=JSON.stringify(data)+'|'+dispatchToday();
        if(!auto || snapshot!==dispatchSnapshot) {dispatchSnapshot=snapshot;dispatchData=data;renderDispatch();}
        dispatchEl('add-dispatch-task').disabled=false;
        dispatchEl('dispatch-refresh-status').textContent='Updates every 3 seconds.';
        if(!auto)dispatchEl('dispatch-message').textContent='';
    } catch(error) {
        if(auto)dispatchEl('dispatch-refresh-status').textContent='Connection lost. Retrying automatically…';
        else {dispatchEl('dispatch-message').textContent=error.message;dispatchEl('dispatch-message').className='error';}
    } finally {dispatchLoading=false;}
}
function dispatchDateFields() {
    const status=dispatchEl('dispatch-task-status').value;
    dispatchEl('dispatch-solved-field').hidden=status!=='solved';
    dispatchEl('dispatch-solved').required=status==='solved';
    dispatchEl('dispatch-planned').required=status==='postponed';
    if(status==='solved' && !dispatchEl('dispatch-solved').value)dispatchEl('dispatch-solved').value=dispatchToday();
}
function closeDispatchUnits() {dispatchEl('dispatch-unit-options').hidden=true;dispatchEl('dispatch-unit-search').setAttribute('aria-expanded','false');dispatchEl('dispatch-unit-search').removeAttribute('aria-activedescendant');dispatchUnitIndex=-1;}
function chooseDispatchUnit(unit) {
    dispatchUnit=unit;dispatchEl('dispatch-unit-search').value=unit?dispatchUnitLabel(unit):'';dispatchEl('dispatch-unit-search').setCustomValidity('');closeDispatchUnits();
}
function showDispatchUnits() {
    const input=dispatchEl('dispatch-unit-search'),query=dispatchUnit && input.value===dispatchUnitLabel(dispatchUnit)?'':input.value.trim().toLocaleLowerCase();
    const tokens=query.split(/\s+/).filter(Boolean);
    dispatchUnitMatches=dispatchData.units.filter(unit => tokens.every(token => [unit.number,unit.name,unit.address].join(' ').toLocaleLowerCase().includes(token)));
    if(!query)dispatchUnitMatches.unshift(null);
    const list=dispatchEl('dispatch-unit-options'),fragment=document.createDocumentFragment();
    dispatchUnitIndex=-1;input.removeAttribute('aria-activedescendant');
    dispatchUnitMatches.forEach((unit,index) => {
        const button=dispatchText('button',unit?dispatchUnitLabel(unit):'No unit · standalone Dispatch task','dispatch-unit-option');button.type='button';button.tabIndex=-1;button.id='dispatch-unit-option-'+index;button.setAttribute('role','option');button.setAttribute('aria-selected',String(unit?.id===dispatchUnit?.id));
        if(unit)button.append(dispatchText('small',unit.postcode));
        button.addEventListener('mousedown',event => event.preventDefault());button.addEventListener('click',() => chooseDispatchUnit(unit));fragment.append(button);
    });
    if(!dispatchUnitMatches.length)fragment.append(dispatchText('p','No matching units.','dispatch-dialog-help'));
    list.replaceChildren(fragment);list.hidden=false;input.setAttribute('aria-expanded','true');
}
function openDispatchTask(item=null) {
    if(dispatchSaving)return;
    dispatchEditing={item,requestId:dispatchRequestId()};
    dispatchEl('dispatch-task-title').textContent=item?(item.kind==='issue'?'Update unit issue status':'Update Dispatch task'):'Add task for Dispatch';
    dispatchEl('dispatch-unit-field').hidden=Boolean(item);chooseDispatchUnit(null);
    dispatchEl('dispatch-title').value=item?.title || '';dispatchEl('dispatch-instructions').value=item?.instructions || '';
    dispatchEl('dispatch-title').readOnly=dispatchEl('dispatch-instructions').readOnly=item?.kind==='issue';
    dispatchEl('dispatch-task-priority').value=item?.priority || 'medium';dispatchEl('dispatch-task-priority').disabled=item?.kind==='issue';
    dispatchEl('dispatch-task-status').value=item?.status || 'open';dispatchEl('dispatch-planned').value=item?.planned_date || '';dispatchEl('dispatch-solved').value=item?.solved_date || '';
    dispatchEl('dispatch-form-message').textContent='';dispatchDateFields();dispatchEl('dispatch-task-dialog').showModal();
}
dispatchEl('dispatch-task-form').addEventListener('submit',async event => {
    event.preventDefault();if(dispatchSaving)return;
    const item=dispatchEditing.item;
    const values={title:dispatchEl('dispatch-title').value,instructions:dispatchEl('dispatch-instructions').value,priority:dispatchEl('dispatch-task-priority').value,
        status:dispatchEl('dispatch-task-status').value,planned_date:dispatchEl('dispatch-planned').value,solved_date:dispatchEl('dispatch-solved').value,
        revision:item?.revision,request_id:dispatchEditing.requestId,unit_id:dispatchUnit?.id ?? null};
    const path=item?.kind==='issue'?'/api/dispatch/issues/'+item.id+'/status':'/api/dispatch/tasks'+(item?'/'+item.id:'');
    dispatchSaving=true;dispatchEl('dispatch-task-save').disabled=dispatchEl('dispatch-task-cancel').disabled=true;dispatchEl('dispatch-form-message').textContent='Saving…';
    try {
        const response=await Api.fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)}),result=await Api.read(response);
        if(!response.ok)throw new Error(result.error || 'Could not save this task.');
        dispatchEl('dispatch-task-dialog').close();await loadDispatch();
        dispatchEl('dispatch-message').className='success';dispatchEl('dispatch-message').textContent=item?'Task updated.':result.kind==='issue'?'Task recorded as a unit issue and assigned to Dispatch.':'Task added for Dispatch.';
    } catch(error) {dispatchEl('dispatch-form-message').textContent=error.message || 'Connection lost. Retry Save to check this task safely.';}
    finally {dispatchSaving=false;dispatchEl('dispatch-task-save').disabled=dispatchEl('dispatch-task-cancel').disabled=false;}
});
dispatchEl('add-dispatch-task').addEventListener('click',() => openDispatchTask());
dispatchEl('dispatch-task-cancel').addEventListener('click',() => {if(!dispatchSaving)dispatchEl('dispatch-task-dialog').close();});
dispatchEl('dispatch-task-dialog').addEventListener('cancel',event => {if(dispatchSaving)event.preventDefault();});
dispatchEl('dispatch-task-status').addEventListener('change',dispatchDateFields);
for(const mode of ['pending','completed'])dispatchEl('dispatch-view-'+mode).addEventListener('click',() => {dispatchView=mode;renderDispatch();});
for(const id of ['dispatch-source','dispatch-priority'])dispatchEl(id).addEventListener('change',renderDispatch);
dispatchEl('dispatch-search').addEventListener('input',renderDispatch);
dispatchEl('dispatch-clear').addEventListener('click',() => {dispatchEl('dispatch-search').value='';MultiFilters.clear('dispatch-source');MultiFilters.clear('dispatch-priority');renderDispatch();});
const dispatchUnitInput=dispatchEl('dispatch-unit-search');
dispatchUnitInput.addEventListener('focus',showDispatchUnits);dispatchUnitInput.addEventListener('click',showDispatchUnits);
dispatchUnitInput.addEventListener('input',() => {dispatchUnit=null;dispatchUnitInput.setCustomValidity(dispatchUnitInput.value.trim()?'Choose a unit from the list, or clear this field.':'');showDispatchUnits();});
dispatchUnitInput.addEventListener('keydown',event => {
    const list=dispatchEl('dispatch-unit-options');
    if(event.key==='Escape' && !list.hidden){event.preventDefault();event.stopPropagation();closeDispatchUnits();}
    else if(event.key==='Enter' && !list.hidden){event.preventDefault();if(dispatchUnitMatches.length)chooseDispatchUnit(dispatchUnitMatches[Math.max(0,dispatchUnitIndex)]);}
    else if(['ArrowDown','ArrowUp'].includes(event.key)) {
        event.preventDefault();if(list.hidden)showDispatchUnits();if(!dispatchUnitMatches.length)return;
        const step=event.key==='ArrowDown'?1:-1;dispatchUnitIndex=dispatchUnitIndex<0?(step>0?0:dispatchUnitMatches.length-1):(dispatchUnitIndex+step+dispatchUnitMatches.length)%dispatchUnitMatches.length;
        [...list.children].forEach((option,index) => option.setAttribute('aria-selected',String(index===dispatchUnitIndex)));
        dispatchUnitInput.setAttribute('aria-activedescendant',list.children[dispatchUnitIndex].id);list.children[dispatchUnitIndex].scrollIntoView({block:'nearest'});
    }
});
dispatchEl('dispatch-unit-field').addEventListener('focusout',event => {if(!dispatchEl('dispatch-unit-field').contains(event.relatedTarget))closeDispatchUnits();});
loadDispatch();setInterval(() => {if(!document.hidden)loadDispatch(true);},3000);
