/* Whole-year month groups, with shipment IDs so equal box counts remain separate. */
(function(root){
 function build(deliveries,currentYear=new Date().getFullYear()){
  const rows=deliveries.filter(row=>Number.isInteger(row.id)&&row.id>0&&Number.isInteger(row.boxes)&&row.boxes>0&&/^\d{4}-(?:0[1-9]|1[0-2])-\d{2}$/.test(row.arrival)&&Number.isFinite(Date.parse(row.arrival))&&(!row.status||row.status==='arrived'));
  const years=[...new Set([currentYear,...rows.map(row=>Number(row.arrival.slice(0,4)))])].sort((a,b)=>b-a),month=new Intl.DateTimeFormat('en-GB',{month:'long',year:'numeric',timeZone:'UTC'}),date=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'UTC'}),number=new Intl.NumberFormat('en-GB');
  return years.flatMap(year=>Array.from({length:12},(_,index)=>{const prefix=year+'-'+String(index+1).padStart(2,'0');return {label:month.format(new Date(prefix+'-01T00:00:00Z')),options:rows.filter(row=>row.arrival.startsWith(prefix)).sort((a,b)=>b.arrival.localeCompare(a.arrival)||b.id-a.id).map(row=>({value:'d:'+row.id,label:number.format(row.boxes)+' boxes · '+date.format(new Date(row.arrival+'T00:00:00Z'))}))};}));
 }
 function append(query,values){for(const value of values)if(/^d:\d+$/.test(value))query.append('delivery',value.slice(2));else query.append('boxes',value);return query;}
 const api={build,append};if(typeof window!=='undefined')root.DeliveryBoxGroups=api;if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
