/* Unit lifecycle data and exact-pence charge calculations. */
(function(root){
 const titles={issue:'Issue',opening:'Unit Opening',closing:'Unit Closing',upgrade:'Unit Upgrade'};
 function minuteDate(text,label){if(!/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text))throw Error('Enter valid dates and times for '+label+'.');const ms=Date.parse(text+'Z');if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,16)!==text)throw Error('Enter valid dates and times for '+label+'.');return ms;}
 function recordPeriod(value,label='Time period'){
  if(value==null)return null;if(typeof value!=='object'||Array.isArray(value))throw Error('Enter valid '+label.toLowerCase()+' details.');
  const start=String(value.start||'').trim(),end=String(value.end||'').trim();if(!start&&!end)return null;
  if(!start)throw Error(label+': enter the starting date and time.');const first=minuteDate(start,label.toLowerCase());
  if(!end)return {start,end:'',duration_minutes:null};const minutes=(minuteDate(end,label.toLowerCase())-first)/60000;
  if(minutes<0)throw Error(label+': the end must not be before the start. Check both dates.');if(minutes>600000)throw Error(label+': check the dates; the period exceeds 10,000 hours.');
  return {start,end,duration_minutes:minutes};
 }
 function singleMaintenance(value){
  const timeIn=String(value.maintenance_time_in||'').trim(),timeOut=String(value.maintenance_time_out||'').trim();
  if(timeIn||timeOut){
   if(!timeIn||!timeOut)throw Error('Enter the date and time for both Time in and Time out.');
   const parse=text=>{if(!/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text))throw Error('Enter valid dates and times for maintenance.');const ms=Date.parse(text+'Z');if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,16)!==text)throw Error('Enter valid dates and times for maintenance.');return ms;};
   const minutes=(parse(timeOut)-parse(timeIn))/60000;
   if(minutes<=0)throw Error('Time out must be after Time in. Check both dates.');
   if(minutes>600000)throw Error('Maintenance hours cannot exceed 10,000.');
   return {maintenance_time_in:timeIn,maintenance_time_out:timeOut,maintenance_duration_minutes:minutes,maintenance_hours_hundredths:Math.floor((minutes*100+30)/60),maintenance_rate_pence:1000,maintenance_cost_pence:Math.floor((minutes*1000+30)/60)};
  }
  const raw=String(value.maintenance_hours??'0');if(!/^\d+(?:\.\d{1,2})?$/.test(raw))throw Error('Enter valid maintenance hours.');
  const [whole,fraction='']=raw.split('.'),hours=Number(whole)*100+Number(fraction.padEnd(2,'0'));if(!Number.isSafeInteger(hours)||hours>1000000)throw Error('Maintenance hours cannot exceed 10,000.');
  return {maintenance_time_in:'',maintenance_time_out:'',maintenance_duration_minutes:null,maintenance_hours_hundredths:hours,maintenance_rate_pence:1000,maintenance_cost_pence:hours*10};
 }
 function maintenance(value){
  const staff=value.maintenance_staff;
  if(staff!==undefined&&(!Array.isArray(staff)||staff.length>50))throw Error('Select up to 50 maintenance staff.');
  if(!staff?.length){const attendance=recordPeriod(value.attendance,'Attendance');return {...singleMaintenance(attendance?{...value,maintenance_time_in:attendance.start,maintenance_time_out:attendance.end}:value),maintenance_staff:[]};}
  const seen=new Set(),people=staff.map(person=>{
   if(!person||!Number.isInteger(person.contact_id)||person.contact_id<1||seen.has(person.contact_id))throw Error('Choose each maintenance staff member once from M/GM.');
   seen.add(person.contact_id);const name=String(person.name||'').trim();if(!name||name.length>200)throw Error('Choose maintenance staff from M/GM.');
   if(!person.time_in||!person.time_out)throw Error('Enter Time in and Time out, including dates, for '+name+'.');
   const quote=singleMaintenance({maintenance_time_in:person.time_in,maintenance_time_out:person.time_out});
   return {contact_id:person.contact_id,name,time_in:quote.maintenance_time_in,time_out:quote.maintenance_time_out,duration_minutes:quote.maintenance_duration_minutes,hours_hundredths:quote.maintenance_hours_hundredths,rate_pence:1000,cost_pence:quote.maintenance_cost_pence};
  });
  const minutes=people.reduce((sum,p)=>sum+p.duration_minutes,0);if(minutes>600000)throw Error('Total maintenance hours cannot exceed 10,000.');
  return {maintenance_time_in:'',maintenance_time_out:'',maintenance_duration_minutes:minutes,maintenance_hours_hundredths:Math.floor((minutes*100+30)/60),maintenance_rate_pence:1000,maintenance_cost_pence:people.reduce((sum,p)=>sum+p.cost_pence,0),maintenance_staff:people};
 }
 function normalize(value){
  if(value==null)return null;
  const fail=message=>{throw Error(message);};
  if(typeof value!=='object'||Array.isArray(value)||!titles[value.type])fail('Choose a valid unit record type.');
  const type=value.type;
  const text=(name,required=false)=>{const s=String(value[name]??'').trim();if(s.length>500||(required&&!s))fail('Complete the '+name.replaceAll('_',' ')+'.');return s;};
  const amount=name=>{const s=String(value[name]??'0');if(!/^\d+(?:\.\d{1,2})?$/.test(s))fail('Enter a valid '+name.replaceAll('_',' ')+'.');const [whole,fraction='']=s.split('.');const n=Number(whole)*100+Number(fraction.padEnd(2,'0'));if(!Number.isSafeInteger(n)||n>99999999900)fail('The amount is too large.');return n;};
  const labour=maintenance(value);
  const warehouseTime=String(value.warehouse_attendance_time??'').trim();if(warehouseTime&&!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(warehouseTime))fail('Enter a valid warehouse attendance time.');
  const timing={warehouse_attendance_time:warehouseTime,attendance:recordPeriod(value.attendance,'Attendance'),travel_time:recordPeriod(value.travel_time,'Travel time')};
  if(labour.maintenance_staff.length){const starts=labour.maintenance_staff.map(person=>person.time_in).sort(),ends=labour.maintenance_staff.map(person=>person.time_out).sort();timing.attendance=recordPeriod({start:starts[0],end:ends.at(-1)},'Attendance');}
  if(type==='issue')return {type,...labour,...timing,stock_value_pence:null,design_cost_pence:0,from_kiosk_type:'',to_kiosk_type:'',disposition:'',buyer:'',sale_value_pence:null};
  const disposition=type==='opening'?'':text('disposition',true);
  if(disposition&&!['warehouse','binned','sold'].includes(disposition))fail('Choose what happens to the previous kiosk.');
  return {type,stock_value_pence:type==='upgrade'?null:amount('stock_value'),design_cost_pence:type==='closing'?0:amount('design_charge'),...labour,...timing,
   from_kiosk_type:type==='upgrade'?text('from_kiosk_type',true):'',to_kiosk_type:type==='closing'?'':text('to_kiosk_type',type==='upgrade'),disposition,buyer:disposition==='sold'?text('buyer',true):'',sale_value_pence:disposition==='sold'?amount('sale_value'):null};
 }
 const cost=o=>o?(o.design_cost_pence||0)+(o.maintenance_cost_pence||0):0;
 function unitStatus(issues){const records=issues.filter(issue=>!issue.deleted_at&&issue.status==='solved'&&['opening','closing'].includes(issue.operation?.type)).sort((a,b)=>(b.solved_date||'').localeCompare(a.solved_date||'')||(b.lifecycle_completed_at||b.created_at||'').localeCompare(a.lifecycle_completed_at||a.created_at||'')||b.id-a.id);return records[0]?.operation.type==='closing'?'closed':'open';}
 const api={titles,normalize,cost,unitStatus,maintenance,singleMaintenance,recordPeriod};if(typeof window!=='undefined')root.UnitOperations=api;if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
