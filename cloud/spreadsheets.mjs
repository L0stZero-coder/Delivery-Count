import {createRequire} from 'node:module';
import {requireValue,key,label,positiveInt,moneyPence} from './core.mjs';
import {normalizeModel} from './deliveries.mjs';
const require=createRequire(import.meta.url),XLSX=require('xlsx'),yauzl=require('yauzl');
const headers=['product name','product model','qty','colour'];
const costHeaders=['wholesale price','wholesale_price','wholesale cost','wholesale_cost','wh price','wh cost','wh','w price','purchase cost','purchase_cost','purchase price','purchase_price','cost'];
const ignored=new Set(['product image','price','retail price',...costHeaders]);
export async function inspectArchive(buffer){
    if(buffer.readUInt32LE(0)!==0x04034b50)return;
    await new Promise((resolve,reject)=>yauzl.fromBuffer(buffer,{lazyEntries:true},(error,zip)=>{
        if(error)return reject(error);let total=0,count=0;zip.on('error',reject);zip.on('end',resolve);
        zip.on('entry',entry=>{total+=entry.uncompressedSize;count++;if(total>80*1024*1024 || count>10000){zip.close();reject(Error('The workbook is too large once expanded.'));}else zip.readEntry();});zip.readEntry();
    }));
}
export async function readWorkbook(buffer,extension){
    requireValue(['.xlsx','.xls','.xl','.ods'].includes(extension),'Choose an .xlsx, .xls, .xl or .ods workbook.');
    requireValue(buffer.length>0 && buffer.length<=100*1024*1024,'Choose a non-empty workbook up to 100 MB.');
    if(buffer.length>=4)await inspectArchive(buffer);
    let workbook;try{workbook=XLSX.read(buffer,{type:'buffer',cellDates:false,cellNF:true,cellText:true,sheetRows:50002});}catch{throw Error('Could not read Sheet 1. Check this is a valid Excel workbook.');}
    const sheetName=workbook.SheetNames.find(name=>key(name).replace(/ /g,'')==='sheet1');requireValue(sheetName,'The workbook needs a worksheet named "Sheet 1" or "Sheet1".');
    const sheet=workbook.Sheets[sheetName],range=XLSX.utils.decode_range(sheet['!ref'] || 'A1'),full=XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref'] || 'A1');requireValue(full.e.r<50002,'Use at most 50,000 data rows per delivery.');
    const rows=XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',blankrows:true,raw:false,range:{s:{r:0,c:0},e:range.e}});
    const header=rows.findIndex(row=>row.some(value=>label(value))),quantityColumn=header<0?-1:rows[header].findIndex(value=>key(value)==='qty');
    if(quantityColumn>=0)for(let row=header+1;row<rows.length;row++){const cell=sheet[XLSX.utils.encode_cell({r:row,c:quantityColumn})];if(typeof cell?.v==='number')rows[row][quantityColumn]=cell.v;}
    for(const merge of sheet['!merges'] || [])if(merge.e.r>merge.s.r){const value=rows[merge.s.r]?.[merge.s.c] ?? '';for(let row=merge.s.r+1;row<=Math.min(merge.e.r,50001);row++){rows[row]??=[];rows[row][merge.s.c]=value;}}
    return readRows(rows);
}
export function readRows(rows){
    const first=rows.findIndex(row=>row.some(value=>label(value)));requireValue(first>=0,'Sheet 1 is empty.');
    const names=rows[first].map(value=>String(value)),columns=names.map(value=>key(value)==='model'?'product model':key(value));
    requireValue(headers.every(name=>columns.filter(value=>value===name).length===1),'Sheet 1 needs one column each for Product Name, Product Model, QTY and Colour.');
    const indexes=headers.map(name=>columns.indexOf(name)),boxIndex=columns.indexOf('box number'),barcodeIndex=columns.indexOf('barcode'),extras=columns.map((name,index)=>[name,index]).filter(([name])=>name && !headers.includes(name) && !['box number','barcode'].includes(name) && !ignored.has(name));
    const priceIndices=costHeaders.map(name=>columns.indexOf(name)).filter(index=>index>=0);
    const items=new Map();
    for(let index=first+1;index<rows.length;index++){
        requireValue(index-first<=50000,'Use at most 50,000 data rows per delivery.');const row=rows[index] || [],values=indexes.map(index=>row[index] ?? '');if(!values.some(value=>label(value)))continue;
        const [name,model,qty,colour]=[label(values[0]),normalizeModel(values[1]),positiveInt(values[2],'QTY on data row '+(index-first)),label(values[3])];
        requireValue(name && model && colour,'Data row '+(index-first)+' needs a product name, model and colour.');
        let wholesale_unit_price_pence=null;for(const priceIndex of priceIndices){try{const amount=moneyPence(label(row[priceIndex]).replace(/^£\s*|^GBP\s*/i,'').replace(/,/g,''));if(amount!=null){wholesale_unit_price_pence=amount;break;}}catch{}}
        const details=Object.fromEntries(extras.map(([,column])=>[names[column],String(row[column] ?? '')])),box=String(row[boxIndex] ?? ''),barcode=String(row[barcodeIndex] ?? ''),identity=JSON.stringify([key(name),key(model),key(colour),box,barcode,details,wholesale_unit_price_pence]);
        if(items.has(identity))items.get(identity).qty+=qty;else items.set(identity,{name,model,colour,qty,box_number:box,barcode,details,wholesale_unit_price_pence});
    }
    requireValue(items.size,'Sheet 1 contains no delivery items.');return [...items.values()];
}
