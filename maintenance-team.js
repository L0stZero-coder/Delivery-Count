/* Individual M/GM time entries; no staff hours or pay are duplicated in legacy hours. */
(()=>{
 const $=id=>document.getElementById(id),entries=new Map();let restoring=false;
 const select=$('operation-staff-select'),list=$('operation-staff-rows');
 const pay=pence=>money.format(pence/100);
 function read(){return [...entries.values()].map(person=>({...person}));}
 function updateRows(){
  for(const row of list.children){const person=entries.get(Number(row.dataset.contact));if(!person)continue;
   try{const quote=UnitOperations.singleMaintenance({maintenance_time_in:person.time_in,maintenance_time_out:person.time_out});if(!person.time_in||!person.time_out)throw Error();row.querySelector('[data-staff-hours]').textContent=Math.floor(quote.maintenance_duration_minutes/60)+'h '+quote.maintenance_duration_minutes%60+'m';row.querySelector('[data-staff-pay]').textContent=pay(quote.maintenance_cost_pence);}
   catch{row.querySelector('[data-staff-hours]').textContent='—';row.querySelector('[data-staff-pay]').textContent='Enter both times';}
  }
 }
 function update(){
  updateRows();$('operation-manual-time-details').hidden=entries.size>0;
  window.UnitRecords?.refresh();window.MultiIssue?.stash();
 }
 function render(){list.replaceChildren();for(const person of entries.values()){
  const row=document.createElement('section');row.className='maintenance-staff-row';row.dataset.contact=person.contact_id;
  const heading=document.createElement('div');heading.className='maintenance-staff-heading';const name=document.createElement('strong');name.textContent=person.name;const rate=document.createElement('span');rate.textContent='£10/hour';heading.append(name,rate);row.append(heading);
  const fields=document.createElement('div');fields.className='maintenance-staff-fields';
  for(const [key,labelText] of [['time_in','Time in · date & time'],['time_out','Time out · date & time']]){const label=document.createElement('label');label.textContent=labelText;const input=document.createElement('input');input.type='datetime-local';input.step='60';input.value=person[key]||'';input.setAttribute('aria-label',labelText+' for '+person.name);input.oninput=()=>{person[key]=input.value;update();};label.append(input);fields.append(label);}
  const total=document.createElement('div');total.className='maintenance-staff-subtotal';const hours=document.createElement('span');hours.dataset.staffHours='';const charge=document.createElement('strong');charge.dataset.staffPay='';total.append(hours,charge);fields.append(total);
  const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent='Remove';remove.setAttribute('aria-label','Remove maintenance staff '+person.name);remove.onclick=()=>MultiFilters.setValues('operation-staff-select',read().filter(p=>p.contact_id!==person.contact_id).map(p=>String(p.contact_id)),true);fields.append(remove);row.append(fields);list.append(row);
 }}
 function load(operation){restoring=true;try{
  entries.clear();for(const person of operation?.maintenance_staff||[])entries.set(person.contact_id,{contact_id:person.contact_id,name:contacts.find(c=>c.id===person.contact_id)?.name||person.name,time_in:person.time_in,time_out:person.time_out});
  const available=contacts.filter(person=>person.active||entries.has(person.id));
  MultiFilters.setValues('operation-staff-select',[]);
  MultiFilters.setOptions('operation-staff-select',available.map(person=>({value:person.id,label:person.name+' · '+(contactRoles[person.role]||'Contact')+(person.phone?' · '+person.phone:'')+(!person.active?' (inactive)':'')})));
  MultiFilters.setValues('operation-staff-select',[...entries.keys()].map(String));render();updateRows();
  $('operation-manual-time-details').hidden=entries.size>0;$('operation-manual-time-details').open=!entries.size&&Boolean(operation?.maintenance_hours_hundredths||operation?.maintenance_time_in);
 }finally{restoring=false;}}
 select.addEventListener('change',()=>{if(restoring)return;const selected=new Set(MultiFilters.values('operation-staff-select').map(Number)),first=!entries.size;
  for(const id of [...entries.keys()])if(!selected.has(id))entries.delete(id);
  for(const id of selected)if(!entries.has(id)){const person=contacts.find(c=>c.id===id);if(person)entries.set(id,{contact_id:id,name:person.name,time_in:first?$('operation-time-in').value:'',time_out:first?$('operation-time-out').value:''});}
  if(first&&entries.size){$('operation-time-in').value='';$('operation-time-out').value='';$('operation-hours').value='0';}
  if(!entries.size){$('operation-time-in').value='';$('operation-time-out').value='';$('operation-hours').value='0';$('operation-hours').readOnly=false;}
  render();update();
 });
 function addContact(person){
  if(!person?.active||entries.has(person.id))return;
  MultiFilters.setValues('operation-staff-select',[...entries.keys(),person.id].map(String),true);
 }
 function removeContact(person){
  let id=person?.contact_id;
  if(id==null){const matches=read().filter(entry=>personKey(entry.name)===personKey(person?.name||''));if(matches.length!==1)return;id=matches[0].contact_id;}
  if(!entries.has(id))return;
  MultiFilters.setValues('operation-staff-select',[...entries.keys()].filter(key=>key!==id).map(String),true);
 }
 window.MaintenanceTeam={load,read,hasStaff:()=>entries.size>0,update,addContact,removeContact};
})();
