/* Transfer files are parsed locally; no upload or database write is needed. */
(function(root) {
    const Core=typeof module!=='undefined' && module.exports?require('./unit-tracker-core.js'):root.UnitTracker;
    function requireValue(condition,message){if(!condition)throw new Error(message);}
    function inspectArchive(bytes){
        const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
        if(bytes.length<4 || view.getUint32(0,true)!==0x04034b50)return;
        let end=-1;
        for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(view.getUint32(i,true)===0x06054b50){end=i;break;}
        requireValue(end>=0,'Could not read this workbook archive.');
        const count=view.getUint16(end+10,true);let offset=view.getUint32(end+16,true),size=0;
        requireValue(count<=10000,'The workbook contains too many files.');
        for(let i=0;i<count;i++){
            requireValue(offset+46<=bytes.length && view.getUint32(offset,true)===0x02014b50,'Could not read this workbook archive.');
            size+=view.getUint32(offset+24,true);requireValue(size<=80*1024*1024,'The workbook is too large once expanded.');
            offset+=46+view.getUint16(offset+28,true)+view.getUint16(offset+30,true)+view.getUint16(offset+32,true);
        }
    }
const fields={date:['date'],reference:['reference'],from_store:['from store'],to_store:['to store'],net_transfer_value:['net transfer value'],note:['note','note (only for external stock)'],status:['status','dispatch status'],stock_type:['stock type'],approved_by:['approved by'],unit_check:['unit check'],tracking:['tracking','tracking number'],courier:['courier service','courier']};
function readTransfers(bytes,extension,XLSX){
    requireValue(['.csv','.xlsx','.xls','.xl','.ods'].includes(extension),'Choose a CSV or Excel workbook.');
    requireValue(bytes.length>0 && bytes.length<=100*1024*1024,'Choose a file up to 100 MB.');
    inspectArchive(bytes);
    let workbook;try{workbook=XLSX.read(bytes,{type:'array',cellDates:true,cellNF:true,sheetRows:10002,raw:extension==='.csv'});}catch{requireValue(false,'Could not read this transfer file.');}
    const name=workbook.SheetNames.find(name=>Core.key(name)==='transfers') || workbook.SheetNames[0],sheet=workbook.Sheets[name];
    requireValue(sheet,'The file contains no worksheet.');
    const range=XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref'] || 'A1');requireValue(range.e.r<=10000,'Import up to 10,000 orders at a time.');
    const rows=XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',raw:true,blankrows:true});
    const first=rows.findIndex(row=>row.some(value=>Core.text(value)));requireValue(first>=0,'The file is empty.');
    const headers=rows[first].map(Core.key),indexes=Object.fromEntries(Object.entries(fields).map(([field,aliases])=>[field,headers.findIndex(name=>aliases.includes(name))]));
    for(const field of ['date','reference','from_store','to_store','net_transfer_value','status','stock_type'])requireValue(indexes[field]>=0,'Missing column: '+fields[field][0]+'.');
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

    function orders(bytes,extension,XLSX){return readTransfers(bytes,extension,XLSX).map((row,index)=>({...row,id:String(index),revision:0})).sort((a,b)=>b.date.localeCompare(a.date) || a.reference.localeCompare(b.reference,undefined,{numeric:true}));}
    const api={readTransfers,orders};
    if(typeof module!=='undefined' && module.exports)module.exports=api;else root.UnitTransferImport=api;
})(typeof window!=='undefined'?window:globalThis);
