import {createRequire} from 'node:module';
import Core from '../unit-tracker-core.js';
import {createHash} from 'node:crypto';
import {requireValue,now,checkRevision} from './core.mjs';
import {inspectArchive} from './spreadsheets.mjs';
const require=createRequire(import.meta.url),XLSX=require('xlsx');
export const collection='unit_transfer_orders';
const fields={date:['date'],reference:['reference'],from_store:['from store'],to_store:['to store'],net_transfer_value:['net transfer value'],note:['note','note (only for external stock)'],status:['status','dispatch status'],stock_type:['stock type'],approved_by:['approved by'],unit_check:['unit check'],tracking:['tracking','tracking number'],courier:['courier service','courier']};
export async function readTransfers(bytes,extension){
    requireValue(['.csv','.xlsx','.xls','.xl','.ods'].includes(extension),'Choose a CSV or Excel workbook.');
    requireValue(bytes.length>0 && bytes.length<=100*1024*1024,'Choose a file up to 100 MB.');
    if(bytes.length>=4)await inspectArchive(bytes);
    let workbook;try{workbook=XLSX.read(bytes,{type:'buffer',cellDates:true,cellNF:true,sheetRows:10002,raw:extension==='.csv'});}catch{requireValue(false,'Could not read this transfer file.');}
    const name=workbook.SheetNames.find(name=>Core.key(name)==='transfers') || workbook.SheetNames[0],sheet=workbook.Sheets[name];
    requireValue(sheet,'The file contains no worksheet.');
    const range=XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref'] || 'A1');requireValue(range.e.r<=10000,'Import up to 10,000 orders at a time.');
    const rows=XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',raw:true,blankrows:true});
    const first=rows.findIndex(row=>row.some(value=>Core.text(value)));requireValue(first>=0,'The file is empty.');
    const headers=rows[first].map(Core.key),indexes=Object.fromEntries(Object.entries(fields).map(([field,aliases])=>[field,headers.findIndex(name=>aliases.includes(name))]));
    for(const field of ['date','reference','from_store','to_store','net_transfer_value','status','stock_type','approved_by'])requireValue(indexes[field]>=0,'Missing column: '+fields[field][0]+'.');
    const items=[],seen=new Map();
    for(let n=first+1;n<rows.length;n++){
        const input=rows[n];if(!input.some(value=>Core.text(value)))continue;
        const item={};for(const [field,index] of Object.entries(indexes)){
            let value=input[index] ?? '';
            if(value instanceof Date)value=value.toISOString().replace('T',' ').replace(/ 00:00:00\.000Z$/,'').replace(/\.000Z$/,'');
            if(field==='tracking' && typeof value==='number'){requireValue(Number.isSafeInteger(value) && value>=0,'Tracking number on row '+(n+1)+' must be saved as text to preserve its digits.');const cell=sheet[XLSX.utils.encode_cell({r:n,c:index})];value=/^0+$/.test(cell?.z || '')?XLSX.utils.format_cell(cell):String(value);}
            item[field]=Core.text(value);requireValue(item[field].length<=8000,'Row '+(n+1)+' contains an oversized value.');
        }
        requireValue(item.reference,'Row '+(n+1)+' needs a Reference.');
        item.parcels=Core.parseTracking(item.tracking,item.courier);requireValue(item.parcels.length<=100,'Use up to 100 parcels per order.');delete item.tracking;delete item.courier;
        const identity=Core.key(item.reference);requireValue(!seen.has(identity) || JSON.stringify(seen.get(identity))===JSON.stringify(item),'Conflicting duplicate reference '+item.reference+' in this file.');
        if(!seen.has(identity)){seen.set(identity,item);items.push(item);}
    }
    requireValue(items.length,'The file contains no transfer rows.');return items;
}
export function importOrders(state,items,filename){
    let added=0,updated=0,unchanged=0;
    for(const item of items){
        const id=createHash('sha256').update(Core.key(item.reference)).digest('hex'),old=state.get(collection,id);
        const parcels=item.parcels.map(parcel=>{const previous=old?.parcels.find(value=>value.number===parcel.number && value.courier===parcel.courier);return previous?{...previous}:parcel;});
        const next={...item,parcels};
        if(old && Object.keys(next).every(field=>JSON.stringify(next[field])===JSON.stringify(old[field]))){unchanged++;continue;}
        state.set(collection,id,{...next,id,revision:old?old.revision+1:0,source_file:String(filename || 'Transfer upload').slice(0,250),imported_at:now(),updated_at:now()});
        if(old)updated++;else added++;
    }
    return {saved:true,added,updated,unchanged,total:items.length};
}
export function read(state){return {orders:state.rows(collection).sort((a,b)=>b.date.localeCompare(a.date) || a.reference.localeCompare(b.reference,undefined,{numeric:true}))};}
export function updateStatus(state,id,values,actor){
    const old=state.get(collection,id);checkRevision(old,values.revision);
    requireValue(Array.isArray(values.parcels) && values.parcels.length===old.parcels.length,'The parcel list changed. Refresh before saving.');
    const parcels=values.parcels.map((parcel,index)=>{
        const original=old.parcels[index];requireValue(parcel.number===original.number && ['FedEx','DPD',''].includes(parcel.courier) && Core.statuses.includes(parcel.status) && (parcel.status==='Not checked' || parcel.courier),'Choose a valid courier and delivery status.');
        if(parcel.courier===original.courier && parcel.status===original.status)return original;
        return {...original,courier:parcel.courier,status:parcel.status,checked_at:parcel.status==='Not checked'?'':now(),checked_by:parcel.status==='Not checked'?'':actor?.username || 'admin'};
    });
    state.set(collection,id,{...old,parcels,revision:old.revision+1,updated_at:now()});return {saved:true};
}
export function validateOrder(row){
    requireValue(typeof row.reference==='string' && row.reference.trim() && row.id===createHash('sha256').update(Core.key(row.reference)).digest('hex'),'Invalid transfer reference.');
    for(const field of Object.keys(fields).filter(field=>!['tracking','courier'].includes(field)))requireValue(typeof row[field]==='string' && row[field].length<=8000,'Invalid transfer field.');
    requireValue(Array.isArray(row.parcels) && row.parcels.length<=100 && row.parcels.every(parcel=>typeof parcel.number==='string' && parcel.number.length>0 && parcel.number.length<=8000 && ['','FedEx','DPD'].includes(parcel.courier) && Core.statuses.includes(parcel.status)),'Invalid transfer parcels.');
}
