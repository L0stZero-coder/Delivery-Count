/* Lifecycle records share the existing unit picker, travel, evidence and save workflow. */
(()=>{
 const $=id=>document.getElementById(id);let kind=null,catalog=[],addingType=false;
 const canonical=value=>String(value||'').trim().replace(/\s+/g,' '),identity=value=>canonical(value).toLocaleLowerCase();
 const allTypes=()=>{const names=new Map();for(const value of [...units.map(unit=>unit.details['Kiosk type']),...catalog]){const name=canonical(value);if(name&&!names.has(identity(name)))names.set(identity(name),name);}return [...names.values()].sort((a,b)=>a.localeCompare(b,'en',{numeric:true,sensitivity:'base'}));};
 function closeKiosk(id){$(id+'-options').hidden=true;$(id).setAttribute('aria-expanded','false');$(id).removeAttribute('aria-activedescendant');}
 function chooseType(id,value){$(id).value=value;$(id).focus();closeKiosk(id);window.MultiIssue?.stash();}
 function renderKiosk(id){
  const input=$(id),list=$(id+'-options'),query=identity(input.value),names=allTypes(),matches=names.filter(name=>identity(name).includes(query)).slice(0,60);list.replaceChildren();
  for(const [index,name] of matches.entries()){const button=document.createElement('button');button.type='button';button.role='option';button.id=id+'-choice-'+index;button.textContent=name;button.setAttribute('aria-selected',String(identity(name)===query));button.onclick=()=>chooseType(id,name);list.append(button);}
  if(query&&!names.some(name=>identity(name)===query)){const add=document.createElement('button');add.type='button';add.className='kiosk-add-new';add.textContent='Add new kiosk type';add.setAttribute('aria-label','Add new kiosk type: '+canonical(input.value));add.disabled=addingType;add.onclick=async()=>{const name=canonical(input.value),owner=editing?.requestId;if(!name)return;addingType=true;add.disabled=true;$('kiosk-type-message').textContent='Saving kiosk type…';try{const result=await Api.read(await Api.fetch('/api/maintenance/kiosk-types',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})}));catalog=result.kiosk_types||[...catalog,result.name];if(editing?.requestId===owner&&$('issue-dialog').open){if(canonical(input.value)===name)chooseType(id,result.name);$('kiosk-type-message').textContent='Kiosk type added: '+result.name;}}catch(error){$('kiosk-type-message').textContent=error.message;}finally{addingType=false;add.disabled=false;}};list.append(add);}
  if(!list.children.length){const empty=document.createElement('p');empty.className='issue-meta';empty.textContent='Type a kiosk type to search or add a new one.';list.append(empty);}
  list.hidden=false;input.setAttribute('aria-expanded','true');
 }
 const titles=UnitOperations.titles,dispositions={warehouse:'Stored in Warehouse',binned:'Dismantled & Binned',sold:'Sold'};
 const fieldLabel=(id,value)=>{const label=$(id).closest('label');for(const node of label.childNodes)if(node.nodeType===3){node.textContent=value;return;}};
 const labelText=(selector,value)=>{const node=document.querySelector(selector);if(node)node.textContent=value;};
 function timeValues(){return {warehouse_attendance_time:$('warehouse-attendance-time').value,maintenance_hours:$('operation-hours').value,maintenance_time_in:$('operation-time-in').value,maintenance_time_out:$('operation-time-out').value,maintenance_staff:window.MaintenanceTeam?.read()||[],attendance:{start:$('operation-time-in').value,end:$('operation-time-out').value},travel_time:{start:$('record-travel-start').value,end:$('record-travel-end').value}};}
 function payload(){const time=timeValues();if(!kind)return time.warehouse_attendance_time||time.maintenance_staff.length||time.maintenance_time_in||time.maintenance_time_out||time.attendance.start||time.attendance.end||time.travel_time.start||time.travel_time.end||Number(time.maintenance_hours)?{type:'issue',...time}:null;return {type:kind,stock_value:$('operation-stock').value,design_charge:$('operation-design').value,...time,from_kiosk_type:$('operation-from').value,to_kiosk_type:$('operation-to').value,disposition:$('operation-disposition').value,buyer:$('operation-buyer').value,sale_value:$('operation-sale').value};}
 function maintenanceQuote(){try{return UnitOperations.maintenance(timeValues());}catch{return null;}}
 function invalidMaintenance(){return !maintenanceQuote();}
 function extraCost(){return (maintenanceQuote()?.maintenance_cost_pence||0)+(kind&&kind!=='closing'?Math.round(Number($('operation-design').value||0)*100):0);}
 function refreshMaintenance(){
  const hasTimes=Boolean($('operation-time-in').value||$('operation-time-out').value||window.MaintenanceTeam?.hasStaff()),hours=$('operation-hours');
  if(!hasTimes&&hours.readOnly)hours.value=Number(hours.value||0).toFixed(2);
  hours.readOnly=hasTimes;hours.step=hasTimes?'any':'0.01';
  for(const id of ['operation-hours','operation-time-in','operation-time-out'])$(id).disabled=false;
  try{const quote=UnitOperations.maintenance(timeValues());if(hasTimes)hours.value=(quote.maintenance_duration_minutes/60).toFixed(4);$('operation-labour').textContent=money.format(quote.maintenance_cost_pence/100);$('operation-hours-summary').textContent=$('operation-labour').textContent;$('operation-time-message').textContent='';$('operation-duration-help').textContent=hasTimes?Math.floor(quote.maintenance_duration_minutes/60)+'h '+quote.maintenance_duration_minutes%60+'m worked · hourly pay £10.':'Enter both dates and times to calculate hours worked, or enter hours manually.';}
  catch(error){$('operation-labour').textContent='Not calculated';$('operation-hours-summary').textContent='Check times';$('operation-time-message').textContent=error.message;}
 }

 function refreshRecordTimes(){
  try{const quote=UnitOperations.maintenance(timeValues()),minutes=quote.maintenance_duration_minutes;const recorded=quote.maintenance_staff.length||$('operation-time-in').value||$('operation-time-out').value||Number($('operation-hours').value);$('attendance-duration').textContent=!recorded?'Not recorded':minutes==null?(quote.maintenance_hours_hundredths/100)+' hours':Math.floor(minutes/60)+'h '+minutes%60+'m';$('attendance-time-message').textContent='';}
  catch(error){$('attendance-duration').textContent='Check times';$('attendance-time-message').textContent=error.message;}
  try{const period=UnitOperations.recordPeriod(timeValues().travel_time,'Travel time');$('record-travel-duration').textContent=!period?'Not recorded':period.duration_minutes==null?'In progress':Math.floor(period.duration_minutes/60)+'h '+period.duration_minutes%60+'m';$('record-travel-time-message').textContent='';}
  catch(error){$('record-travel-duration').textContent='Check times';$('record-travel-time-message').textContent=error.message;}
 }
 function validate(){
  for(const [key,label] of [['attendance','Attendance'],['travel_time','Travel time']])try{UnitOperations.recordPeriod(timeValues()[key],label);}catch(error){if(key==='travel_time')$('issue-travel-details').open=true;throw error;}
  if(invalidMaintenance())UnitOperations.maintenance(timeValues());return UnitOperations.normalize(payload());
 }
 function refresh(){
  $('unit-record-fields').hidden=!kind;$('issue-dialog').dataset.recordKind=kind||'issue';
  if($('multi-issue-stack').nextElementSibling!==$('unit-record-fields'))$('multi-issue-stack').after($('unit-record-fields'));
  $('operation-maintenance-details').hidden=false;$('operation-hours').disabled=false;
  document.querySelector('.issue-description-field').hidden=Boolean(kind);$('issue-description').required=!kind;
  for(const input of $('unit-record-fields').querySelectorAll('input,select'))input.disabled=!kind;
  for(const field of document.querySelectorAll('[data-operation]')){const show=Boolean(kind&&field.dataset.operation.split(' ').includes(kind));field.hidden=!show;for(const input of field.querySelectorAll('input,select'))input.disabled=!show;}
  const sold=kind&&kind!=='opening'&&$('operation-disposition').value==='sold';
  for(const [field,input] of [['operation-buyer-field','operation-buyer'],['operation-sale-field','operation-sale']]){$(field).hidden=!sold;$(input).disabled=!sold;$(input).required=Boolean(sold);}
  $('operation-from').required=kind==='upgrade';$('operation-to').required=kind==='upgrade';$('operation-disposition').required=Boolean(kind&&kind!=='opening');
  refreshMaintenance();refreshRecordTimes();
  $('issue-add-unit').disabled=Boolean(kind||editing?.issue);$('issue-add-unit').hidden=Boolean(kind);
  $('issue-title').textContent=kind?(editing?.issue?'Update '+titles[kind].toLowerCase():titles[kind]):(editing?.issue?'Update issue':'Record an issue');
  if(kind)$('issue-unit').textContent='Choose the unit for this '+kind+' record. Review the charges before saving.';
  $('unit-record-kind').textContent=titles[kind]||'';
  if(kind){document.querySelector('label[for="issue-unit-search"]').textContent='Unit';if(!editing?.unit)$('issue-unit-location').textContent='Search and select the unit for this record.';}
  $('issue-instructions').placeholder=kind?'Instructions for the '+kind:'Instructions for completing the repair';
  labelText('#issue-parts-details > summary',kind?'Assets list':'Parts');
  labelText('#issue-parts-section h3',kind?'Assets list':'Parts used');$('add-part').textContent=kind?'Add asset':'Add part';
  for(const label of document.querySelectorAll('#issue-parts-list .part-name'))label.closest('label').firstChild.textContent=kind?'Asset name':'Part name';
  for(const [id,text] of [['issue-parts-subtotal',kind?'Assets subtotal (GBP)':'Parts subtotal (GBP)'],['issue-parts-total',kind?'Assets total including VAT (GBP)':'Parts total including VAT (GBP)']])$(id).parentElement.querySelector('span').textContent=text;
  labelText('.issue-parts-field > span',kind?'Assets charge':'Parts charge');
  labelText('.issue-parts-field .issue-charge-button > span',kind?'View / edit assets ↗':'View / edit parts ↗');
  $('issue-parts-details').hidden=kind==='closing';document.querySelector('.issue-parts-field').hidden=kind==='closing';
  fieldLabel('issue-description',kind?'Work details':'Issue');fieldLabel('issue-raised',kind?'Record date':'Raised issue date');fieldLabel('issue-planned',kind?'Planned '+kind+' date':'Planned resolution date');
  $('issue-save').textContent=kind?'Save '+kind+' record':(window.MultiIssue?.hasMultiple()?'Save issues':'Save issue');
  updateFinalCost();
 }
 function opened(issue,requested){
  const operation=issue?.operation;kind=operation?.type||requested||null;if(!['opening','closing','upgrade'].includes(kind))kind=null;
  for(const [id,value] of Object.entries({'warehouse-attendance-time':operation?.warehouse_attendance_time||'','record-travel-start':operation?.travel_time?.start||'','record-travel-end':operation?.travel_time?.end||'','operation-stock':operation?.stock_value_pence==null?'0':(operation.stock_value_pence/100).toFixed(2),'operation-design':((operation?.design_cost_pence||0)/100).toFixed(2),'operation-hours':((operation?.maintenance_hours_hundredths||0)/100).toFixed(2),'operation-time-in':operation?.maintenance_time_in||(!operation?.maintenance_staff?.length?operation?.attendance?.start:'')||'','operation-time-out':operation?.maintenance_time_out||(!operation?.maintenance_staff?.length?operation?.attendance?.end:'')||'','operation-from':operation?.from_kiosk_type||editing?.unit?.details['Kiosk type']||'','operation-to':operation?.to_kiosk_type||'','operation-disposition':operation?.disposition||'','operation-buyer':operation?.buyer||'','operation-sale':((operation?.sale_value_pence||0)/100).toFixed(2)}))$(id).value=value;
  window.MaintenanceTeam?.load(operation);
  if(kind)$('issue-description').value=titles[kind];$('operation-maintenance-details').open=false;$('kiosk-type-message').textContent='';closeKiosk('operation-from');closeKiosk('operation-to');refresh();
 }
 function describe(operation){
  if(!operation)return [];const o=operation,result=o.type==='issue'?[]:[titles[o.type]||'Unit record'];
  if(o.stock_value_pence!=null)result.push('Stock value '+money.format(o.stock_value_pence/100));
  if(o.type==='upgrade')result.push('Kiosk '+o.from_kiosk_type+' → '+o.to_kiosk_type);else if(o.to_kiosk_type)result.push('Kiosk '+o.to_kiosk_type);
  if(o.design_cost_pence)result.push('Design '+money.format(o.design_cost_pence/100));
  if(o.warehouse_attendance_time)result.push('Warehouse attendance time: '+o.warehouse_attendance_time+' on the planned date');
  const hours=o.maintenance_duration_minutes==null?o.maintenance_hours_hundredths/100:Number((o.maintenance_duration_minutes/60).toFixed(4));
  if(hours||(o.maintenance_staff||[]).length)result.push('Maintenance '+hours+'h × £10 = '+money.format(o.maintenance_cost_pence/100));
  for(const person of o.maintenance_staff||[]){const format=value=>new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}).format(new Date(value+'Z'));result.push(person.name+': '+format(person.time_in)+' to '+format(person.time_out)+' · '+Math.floor(person.duration_minutes/60)+'h '+person.duration_minutes%60+'m · '+money.format(person.cost_pence/100));}
  if(o.maintenance_time_in&&o.maintenance_time_out){const format=value=>new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}).format(new Date(value+'Z'));result.push('Time in '+format(o.maintenance_time_in)+' · Time out '+format(o.maintenance_time_out));}
  for(const [key,label] of [['attendance','Attendance'],['travel_time','Travel time']]){const period=o[key];if(period?.start){const format=value=>new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}).format(new Date(value+'Z'));result.push((key==='attendance'&&(o.maintenance_staff||[]).length?'Attendance window':label)+': '+format(period.start)+(period.end?' to '+format(period.end)+' · '+Math.floor(period.duration_minutes/60)+'h '+period.duration_minutes%60+'m':' · In progress'));}}
  if(o.disposition)result.push('Previous kiosk: '+dispositions[o.disposition]+(o.disposition==='sold'?' to '+o.buyer+' for '+money.format(o.sale_value_pence/100):''));
  return result;
 }
 for(const id of ['record-travel-start','record-travel-end'])$(id).addEventListener('input',refreshRecordTimes);
 $('record-menu-close').onclick=()=>$('record-menu').close();
 for(const button of document.querySelectorAll('[data-record-kind]'))button.onclick=()=>{$('record-menu').close();openIssue(null,null,button.dataset.recordKind==='issue'?null:button.dataset.recordKind);};
 $('unit-record-fields').addEventListener('input',refresh);$('unit-record-fields').addEventListener('change',refresh);
 for(const id of ['operation-hours','operation-time-in','operation-time-out'])$(id).addEventListener('input',refresh);
 for(const id of ['operation-from','operation-to']){const input=$(id);input.addEventListener('focus',()=>renderKiosk(id));input.addEventListener('input',()=>renderKiosk(id));input.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeKiosk(id);}else if(event.key==='ArrowDown'){event.preventDefault();renderKiosk(id);$(id+'-options').querySelector('button')?.focus();}else if(event.key==='Enter'&&!$(id+'-options').hidden){event.preventDefault();$(id+'-options').querySelector('button')?.click();}});$(id+'-options').addEventListener('keydown',event=>{const buttons=[...$(id+'-options').querySelectorAll('button')],index=buttons.indexOf(document.activeElement);if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();buttons[(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();}else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeKiosk(id);input.focus();closeKiosk(id);}});document.addEventListener('pointerdown',event=>{if(!input.closest('.kiosk-picker').contains(event.target))closeKiosk(id);});input.closest('.kiosk-picker').addEventListener('focusout',event=>{if(!input.closest('.kiosk-picker').contains(event.relatedTarget))closeKiosk(id);});}
 $('issue-unit-search').addEventListener('change',()=>{if(kind==='upgrade'&&!$('operation-from').value)$('operation-from').value=editing?.unit?.details['Kiosk type']||'';});
 $('issue-form').addEventListener('submit',event=>{try{validate();}catch(error){event.preventDefault();event.stopImmediatePropagation();if(invalidMaintenance())$('operation-maintenance-details').open=true;$('issue-message').textContent=error.message;}},true);
 window.UnitRecords={setTypes:values=>{catalog=values;},kind:()=>kind,opened,refresh,payload,extraCost,invalidMaintenance,validate,describe,unitChanged(unit,changed){if(changed&&kind==='upgrade')$('operation-from').value=unit.details['Kiosk type']||'';}};
})();
