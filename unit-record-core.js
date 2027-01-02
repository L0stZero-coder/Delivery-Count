/* Unit lifecycle data and exact-pence charge calculations. */
(function(root){
 const titles={opening:'Unit Opening',closing:'Unit Closing',upgrade:'Unit Upgrade'};
 function normalize(value){
  if(value==null)return null;
  const fail=message=>{throw Error(message);};
  if(typeof value!=='object'||Array.isArray(value)||!titles[value.type])fail('Choose a valid unit record type.');
  const type=value.type;
  const text=(name,required=false)=>{const s=String(value[name]??'').trim();if(s.length>500||(required&&!s))fail('Complete the '+name.replaceAll('_',' ')+'.');return s;};
  const amount=name=>{const s=String(value[name]??'0');if(!/^\d+(?:\.\d{1,2})?$/.test(s))fail('Enter a valid '+name.replaceAll('_',' ')+'.');const [whole,fraction='']=s.split('.');const n=Number(whole)*100+Number(fraction.padEnd(2,'0'));if(!Number.isSafeInteger(n)||n>99999999900)fail('The amount is too large.');return n;};
  const hours=amount('maintenance_hours');if(hours>1000000)fail('Maintenance hours cannot exceed 10,000.');
  const disposition=type==='opening'?'':text('disposition',true);
  if(disposition&&!['warehouse','binned','sold'].includes(disposition))fail('Choose what happens to the previous kiosk.');
  return {type,stock_value_pence:type==='upgrade'?null:amount('stock_value'),design_cost_pence:type==='closing'?0:amount('design_charge'),maintenance_hours_hundredths:hours,maintenance_rate_pence:1000,maintenance_cost_pence:hours*10,
   from_kiosk_type:type==='upgrade'?text('from_kiosk_type',true):'',to_kiosk_type:type==='closing'?'':text('to_kiosk_type',type==='upgrade'),disposition,buyer:disposition==='sold'?text('buyer',true):'',sale_value_pence:disposition==='sold'?amount('sale_value'):null};
 }
 const cost=o=>o?(o.design_cost_pence||0)+(o.maintenance_cost_pence||0):0;
 function unitStatus(issues){const records=issues.filter(issue=>!issue.deleted_at&&issue.status==='solved'&&['opening','closing'].includes(issue.operation?.type)).sort((a,b)=>(b.solved_date||'').localeCompare(a.solved_date||'')||(b.lifecycle_completed_at||b.created_at||'').localeCompare(a.lifecycle_completed_at||a.created_at||'')||b.id-a.id);return records[0]?.operation.type==='closing'?'closed':'open';}
 const api={titles,normalize,cost,unitStatus};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.UnitOperations=api;
})(typeof window!=='undefined'?window:globalThis);
