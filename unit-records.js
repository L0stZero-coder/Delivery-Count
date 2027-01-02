/* Lifecycle records share the existing unit picker, travel, evidence and save workflow. */
(()=>{
 const $=id=>document.getElementById(id);let kind=null;
 const titles=UnitOperations.titles,dispositions={warehouse:'Stored in Warehouse',binned:'Dismantled & Binned',sold:'Sold'};
 const fieldLabel=(id,value)=>{const label=$(id).closest('label');for(const node of label.childNodes)if(node.nodeType===3){node.textContent=value;return;}};
 const labelText=(selector,value)=>{const node=document.querySelector(selector);if(node)node.textContent=value;};
 function payload(){return kind?{type:kind,stock_value:$('operation-stock').value,design_charge:$('operation-design').value,maintenance_hours:$('operation-hours').value,from_kiosk_type:$('operation-from').value,to_kiosk_type:$('operation-to').value,disposition:$('operation-disposition').value,buyer:$('operation-buyer').value,sale_value:$('operation-sale').value}:null;}
 function extraCost(){return kind?Math.round(Number($('operation-hours').value||0)*100)*10+(kind==='closing'?0:Math.round(Number($('operation-design').value||0)*100)):0;}
 function refresh(){
  $('unit-record-fields').hidden=!kind;$('issue-dialog').dataset.recordKind=kind||'issue';
  for(const input of $('unit-record-fields').querySelectorAll('input,select'))input.disabled=!kind;
  for(const field of document.querySelectorAll('[data-operation]')){const show=Boolean(kind&&field.dataset.operation.split(' ').includes(kind));field.hidden=!show;for(const input of field.querySelectorAll('input,select'))input.disabled=!show;}
  const sold=kind&&kind!=='opening'&&$('operation-disposition').value==='sold';
  for(const [field,input] of [['operation-buyer-field','operation-buyer'],['operation-sale-field','operation-sale']]){$(field).hidden=!sold;$(input).disabled=!sold;$(input).required=Boolean(sold);}
  $('operation-from').required=kind==='upgrade';$('operation-to').required=kind==='upgrade';$('operation-disposition').required=Boolean(kind&&kind!=='opening');
  $('operation-labour').textContent=money.format(Math.round(Number($('operation-hours').value||0)*100)*10/100);
  $('issue-add-unit').disabled=Boolean(kind||editing?.issue);$('issue-add-unit').hidden=Boolean(kind);
  $('issue-title').textContent=kind?(editing?.issue?'Update '+titles[kind].toLowerCase():titles[kind]):(editing?.issue?'Update issue':'Record an issue');
  if(kind)$('issue-unit').textContent='Choose the unit for this '+kind+' record. Review the charges before saving.';
  $('unit-record-kind').textContent=titles[kind]||'';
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
  const operation=issue?.operation;kind=operation?.type||requested||null;if(!titles[kind])kind=null;
  for(const [id,value] of Object.entries({'operation-stock':operation?.stock_value_pence==null?'0':(operation.stock_value_pence/100).toFixed(2),'operation-design':((operation?.design_cost_pence||0)/100).toFixed(2),'operation-hours':((operation?.maintenance_hours_hundredths||0)/100).toFixed(2),'operation-from':operation?.from_kiosk_type||editing?.unit?.details['Kiosk type']||'','operation-to':operation?.to_kiosk_type||'','operation-disposition':operation?.disposition||'','operation-buyer':operation?.buyer||'','operation-sale':((operation?.sale_value_pence||0)/100).toFixed(2)}))$(id).value=value;
  if(kind&&!issue)$('issue-description').value='1. '+titles[kind];refresh();
 }
 function describe(operation){if(!operation)return [];const o=operation,result=[titles[o.type]||'Unit record'];if(o.stock_value_pence!=null)result.push('Stock value '+money.format(o.stock_value_pence/100));if(o.type==='upgrade')result.push('Kiosk '+o.from_kiosk_type+' → '+o.to_kiosk_type);else if(o.to_kiosk_type)result.push('Kiosk '+o.to_kiosk_type);if(o.design_cost_pence)result.push('Design '+money.format(o.design_cost_pence/100));result.push('Maintenance '+(o.maintenance_hours_hundredths/100)+'h × £10 = '+money.format(o.maintenance_cost_pence/100));if(o.disposition)result.push('Previous kiosk: '+dispositions[o.disposition]+(o.disposition==='sold'?' to '+o.buyer+' for '+money.format(o.sale_value_pence/100):''));return result;}
 $('record-menu-close').onclick=()=>$('record-menu').close();
 for(const button of document.querySelectorAll('[data-record-kind]'))button.onclick=()=>{$('record-menu').close();openIssue(null,null,button.dataset.recordKind==='issue'?null:button.dataset.recordKind);};
 $('unit-record-fields').addEventListener('input',refresh);$('unit-record-fields').addEventListener('change',refresh);
 $('issue-unit-search').addEventListener('change',()=>{if(kind==='upgrade'&&!$('operation-from').value)$('operation-from').value=editing?.unit?.details['Kiosk type']||'';});
 $('issue-form').addEventListener('submit',event=>{if(!kind)return;try{UnitOperations.normalize(payload());}catch(error){event.preventDefault();event.stopImmediatePropagation();$('issue-message').textContent=error.message;}},true);
 window.UnitRecords={kind:()=>kind,opened,refresh,payload,extraCost,describe,unitChanged(unit,changed){if(changed&&kind==='upgrade')$('operation-from').value=unit.details['Kiosk type']||'';}};
})();
