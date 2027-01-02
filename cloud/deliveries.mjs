import {requireValue,label,key,positiveInt,moneyPence,validDate,today,now,parseJSON,ascending,checkRevision,clone} from './core.mjs';

export function normalizeModel(value){
    let model=label(value).replace(/\b(?:ip|iphone)(?=\b|\d)/gi,'iPhone').replace(/\b(?:pad|ipad)\b/gi,'iPad').replace(/^iPhone\s*/,'iPhone ');
    if(/^\d+(?:\.0+)?(?=\b|[eEcC](?:\b|\/))/.test(model))model='iPhone '+model;
    if(model.startsWith('iPhone '))model=model.replace(/\b(\d+)\.0+\b/g,'$1');
    model=model.replace(/^(?:samsung\s+galaxy|samsung|galaxy|sam)(?=\b|[a-z]?\d)\s*/i,'Samsung ');
    if(/^s\s*\d/i.test(model))model='Samsung '+model;
    if(model.startsWith('Samsung '))model=model.replace(/\bs\s*(?=\d)/gi,'S');return model.trim();
}
export function parseBoxes(value){
    const boxes=new Set(),issues=[];value=String(value || '').normalize('NFKC').trim();
    if(!value)return {boxes,issues:['Missing box number']};
    for(let token of value.split(/[,;\n\r]+/)){
        token=token.trim();if(!token)continue;
        const compact=token.replace(/\s+/g,'').toUpperCase().replace(/[–—~]/g,'-'),match=/^([A-Z]*)([0-9]{1,9})(?:-([A-Z]*)([0-9]{1,9}))?$/.exec(compact);
        if(!match){issues.push('Unrecognised box label: '+token);continue;}
        const [,prefix,first,endPrefix,last]=match,start=Number(first),end=last?Number(last):start;
        if((endPrefix && endPrefix!==prefix) || end<start || end-start+1>10000){issues.push('Invalid or excessive box range: '+token);continue;}
        if(boxes.size+end-start+1>10000){issues.push('Too many box identifiers in one label');break;}
        for(let number=start;number<=end;number++)boxes.add(prefix+number);
    }
    if(!boxes.size && !issues.length)issues.push('No box identifiers found');return {boxes,issues};
}
export function countBoxes(labels,declared=null){
    const boxes=new Set(),issues=new Set();if(!labels.length)issues.add('No product rows recorded');
    for(const value of labels){const parsed=parseBoxes(value);for(const box of parsed.boxes)boxes.add(box);for(const issue of parsed.issues)issues.add(issue);}
    return {count:boxes.size,complete:!issues.size,issues:[...issues].sort(),difference:!issues.size && declared!=null?boxes.size-declared:null};
}
export function deliverySummary(state,delivery){const lines=state.rows('delivery_lines').filter(row=>row.delivery===delivery.id);return {...delivery,box_numbers:[...new Set(lines.map(row=>row.box_number).filter(Boolean))],box_count:countBoxes(lines.map(row=>row.box_number),delivery.boxes)};}
const costHeaders=['wholesale price','wholesale_price','wholesale cost','wholesale_cost','wh price','wh cost','wh','w price','purchase cost','purchase_cost','purchase price','purchase_price','cost'];
function detailCost(details){for(const name of costHeaders){const entry=Object.entries(details).find(([k])=>key(k)===name);if(entry)try{const amount=moneyPence(label(entry[1]).replace(/^£\s*|^GBP\s*/i,'').replace(/,/g,''));if(amount!=null)return amount;}catch{}}return null;}
export function stockValue(lines){let total=0,missing=0;for(const line of lines){const details=parseJSON(line.details,{}),unit=line.wholesale_unit_price_pence ?? details.__wholesale_unit_pence ?? detailCost(details);const value=line.wholesale_value_pence ?? (unit!=null?unit*line.qty:null);if(!Number.isSafeInteger(value) || value<0){missing++;continue;}total+=value;}return {value_pence:missing || !Number.isSafeInteger(total)?null:total,known_value_pence:total,unpriced_lines:missing};}
export function deliveryList(state,query=new URLSearchParams()){
    const month=query.get('summary_month') || today().slice(0,7),year=query.get('summary_year') || month.slice(0,4);
    requireValue(/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) && /^\d{4}$/.test(year) && year===month.slice(0,4),'Choose a valid summary month and year.');
    const deliveries=state.rows('deliveries').filter(row=>row.status!=='deleted').sort((a,b)=>b.arrival.localeCompare(a.arrival) || b.id-a.id).map(delivery=>deliverySummary(state,delivery));
    const arrived=new Set(deliveries.filter(row=>row.status==='arrived' && row.arrival.slice(0,7)===month).map(row=>row.id));
    const yearly=deliveries.filter(row=>row.status==='arrived' && row.arrival.slice(0,4)===year),yearlyIds=new Set(yearly.map(row=>row.id));
    return {deliveries,summary_month:month,summary_year:year,monthly_stock_value:stockValue(state.rows('delivery_lines').filter(line=>arrived.has(line.delivery))),yearly_stock_value:stockValue(state.rows('delivery_lines').filter(line=>yearlyIds.has(line.delivery))),yearly_arrived_deliveries:yearly.length,yearly_arrived_boxes:yearly.reduce((sum,row)=>sum+row.boxes,0),yearly_arrived_units:state.rows('delivery_lines').filter(line=>yearlyIds.has(line.delivery)).reduce((sum,line)=>sum+line.qty,0),monthly_arrived_units:state.rows('delivery_lines').filter(line=>arrived.has(line.delivery)).reduce((sum,line)=>sum+line.qty,0),backup_path:'Netlify Blobs / delivery-files / backups'};
}
export function groupedHistory(rows){
    const groups=new Map();
    for(const row of rows){const identity=row.id+':'+row.product_id;let group=groups.get(identity);
        if(!group){group=Object.fromEntries(['id','product_id','arrival','status','boxes','name','model','colour'].map(field=>[field,row[field]]));Object.assign(group,{early_shipment:Boolean(row.early_shipment),qty:0,boxesMap:new Map(),barcodes:new Set(),detailMap:new Map(),labels:[]});groups.set(identity,group);}
        group.qty+=row.qty;group.labels.push(row.box_number);
        if(row.box_number)group.boxesMap.set(row.box_number,(group.boxesMap.get(row.box_number) || 0)+row.qty);
        if(row.barcode)group.barcodes.add(row.barcode);
        for(const [name,value] of Object.entries(parseJSON(row.details,{}))){if(name==='__wholesale_unit_pence')continue;if(!group.detailMap.has(name))group.detailMap.set(name,new Set());if(value)group.detailMap.get(name).add(value);}
    }
    return [...groups.values()].map(group=>{
        const {boxesMap,barcodes,detailMap,labels,...row}=group;
        return {...row,product_box_count:countBoxes(labels),box_quantities:[...boxesMap],box_number:[...boxesMap.keys()].join(', '),barcode:[...barcodes].join(', '),details:Object.fromEntries([...detailMap].map(([name,values])=>[name,[...values].join(', ')]))};
    }).sort((a,b)=>b.arrival.localeCompare(a.arrival) || ascending(a.model,b.model));
}
export function history(state,query){
    const products=new Map(state.rows('products').map(row=>[row.id,row])),deliveries=new Map(state.rows('deliveries').filter(row=>row.status!=='deleted').map(row=>[row.id,row]));
    const start=validDate(query.get('date_from') || ''),end=validDate(query.get('date_to') || '');requireValue(!start || !end || start<=end,'Choose valid arrival dates with From on or before To.');
    let rows=state.rows('delivery_lines').map(line=>{
        const product=products.get(line.product),delivery=deliveries.get(line.delivery);if(!product || !delivery)return null;
        return {...line,...product,...delivery,product_id:product.id,search_text:[product.name_key,product.model_key,product.colour_key].join(' ')};
    }).filter(Boolean).sort((a,b)=>b.arrival.localeCompare(a.arrival) || b.id-a.id || ascending(a.name,b.name) || ascending(a.model,b.model) || ascending(a.colour,b.colour));
    const colourOptions=new Map();for(const row of rows)if(row.colour_key && (!colourOptions.has(row.colour_key) || row.colour<colourOptions.get(row.colour_key)))colourOptions.set(row.colour_key,row.colour);
    const filter_options={box_deliveries:[...deliveries.values()].filter(row=>row.status==='arrived').map(({id,arrival,boxes})=>({id,arrival,boxes})),colours:[...colourOptions].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,colour])=>colour),boxes:[...new Set([...deliveries.values()].map(row=>row.boxes))].sort((a,b)=>a-b)};
    const deliveryIds=query.getAll('delivery').filter(Boolean),statuses=query.getAll('status').filter(Boolean),boxes=query.getAll('boxes').filter(Boolean),colours=query.getAll('colours').filter(Boolean).map(key),name=key(query.get('name')),colour=key(query.get('colour'));
    rows=rows.filter(row=>(!start || row.arrival>=start) && (!end || row.arrival<=end) && (!statuses.length || statuses.includes(row.status)) && (!boxes.length || boxes.includes(String(row.boxes))) && (!colours.length || colours.includes(key(row.colour))) && (!deliveryIds.length || deliveryIds.includes(String(row.id))) && row.name_key.includes(name) && row.colour_key.includes(colour));
    const terms=key(query.get('q')).split(/\s+/).filter(Boolean);
    if(terms.length){const matches=new Set(rows.filter(row=>terms.every(term=>(row.search_text+' '+key(row.barcode)).includes(term))).map(row=>row.id+':'+row.product_id));rows=rows.filter(row=>matches.has(row.id+':'+row.product_id));}
    rows=groupedHistory(rows);
    for(const row of rows)row.delivery_box_count=deliverySummary(state,deliveries.get(row.id)).box_count;
    return {rows,total:rows.reduce((sum,row)=>sum+row.qty,0),filter_options};
}
function activity(state,delivery,kind,values={}){return state.insert('delivery_activity',{delivery,kind,created_at:now(),undone_at:null,old_arrival:null,new_arrival:null,old_boxes:null,new_boxes:null,old_qty:null,new_qty:null,old_status:null,new_status:null,...values});}
export function editDelivery(state,id,values){
    const row=state.get('deliveries',id);requireValue(row && row.status!=='deleted' && row.arrival===values.previous_arrival && row.boxes===Number(values.previous_boxes),'This delivery has changed. Reload it before editing.',409);
    const arrival=validDate(values.arrival,true),boxes=positiveInt(values.boxes,'Delivery boxes'),status=arrival!==row.arrival && arrival>today()?'expected':row.status;
    if(arrival!==row.arrival || boxes!==row.boxes){activity(state,id,'edit',{old_arrival:row.arrival,old_boxes:row.boxes,old_status:row.status,new_arrival:arrival,new_boxes:boxes,new_status:status});Object.assign(row,{arrival,boxes,status});}
    return {arrival,boxes,status,box_count:deliverySummary(state,row).box_count};
}
export function changeDeliveryStatus(state,id,values){
    const row=state.get('deliveries',id),arrival=validDate(values.arrival,true),status=values.status;
    requireValue(['arrived','delayed'].includes(status) && (status==='delayed'?arrival>today():arrival<=today()),'Choose a valid date. Delayed deliveries need a future expected date.');
    requireValue(row && row.status!=='deleted' && row.status!=='arrived' && row.status===values.previous_status && row.arrival===values.previous_arrival,'This delivery has changed. Refresh the schedule.',409);
    activity(state,id,'status',{old_arrival:row.arrival,new_arrival:arrival,old_status:row.status,new_status:status});Object.assign(row,{arrival,status});return {arrival,status};
}
function contentSignature(items){const totals=new Map();for(const item of items){const identity=JSON.stringify([key(item.name),key(normalizeModel(item.model)),key(item.colour)]);totals.set(identity,(totals.get(identity) || 0)+item.qty);}return JSON.stringify([...totals].sort(([a],[b])=>a<b?-1:a>b?1:0));}
export function duplicateDeliveries(state,items){const signature=contentSignature(items),products=new Map(state.rows('products').map(row=>[row.id,row])),groups=new Map();for(const line of state.rows('delivery_lines')){const product=products.get(line.product);if(!product)continue;if(!groups.has(line.delivery))groups.set(line.delivery,[]);groups.get(line.delivery).push({...product,qty:line.qty});}return state.rows('deliveries').filter(row=>row.status!=='deleted' && groups.has(row.id) && contentSignature(groups.get(row.id))===signature).map(({id,arrival,boxes})=>({id,arrival,boxes})).sort((a,b)=>b.arrival.localeCompare(a.arrival) || b.id-a.id);}
export function saveDelivery(state,items,query,replaceId=null){
    if(replaceId==null){validDate(query.get('arrival'),true);positiveInt(query.get('boxes'),'Boxes');const matches=duplicateDeliveries(state,items);if(matches.length && query.get('allow_duplicate')!=='1')return {duplicate:true,matches};}
    let delivery;
    if(replaceId!=null){delivery=state.get('deliveries',replaceId);checkRevision(delivery,Number(query.get('revision')));requireValue(delivery.status!=='deleted','Restore this delivery before replacing its spreadsheet.',409);
        const old=state.rows('delivery_lines').filter(line=>line.delivery===replaceId),record=activity(state,replaceId,'replace',{old_qty:old.reduce((sum,line)=>sum+line.qty,0),new_qty:items.reduce((sum,item)=>sum+item.qty,0)});
        for(const line of old){state.insert('delivery_activity_lines',{...clone(line),activity:record.id},state.next('delivery_activity_lines'));state.remove('delivery_lines',line.id);}
        delivery.revision++;
    }else{const arrival=validDate(query.get('arrival'),true);delivery=state.insert('deliveries',{arrival,boxes:positiveInt(query.get('boxes'),'Boxes'),status:arrival>today()?'expected':'arrived',early_shipment:arrival<='2026-08-27',revision:0});}
    let lineId=state.next('delivery_lines');
    const lookup=new Map(state.rows('products').map(product=>[[product.name_key,product.model_key,product.colour_key].join('\0'),product]));
    for(const item of items){const identity=[key(item.name),key(item.model),key(item.colour)].join('\0');let product=lookup.get(identity);
        if(!product){product=state.insert('products',{name:item.name,model:item.model,colour:item.colour,name_key:key(item.name),model_key:key(item.model),colour_key:key(item.colour)});lookup.set(identity,product);}
        state.insert('delivery_lines',{delivery:delivery.id,product:product.id,qty:item.qty,box_number:item.box_number,barcode:item.barcode,details:item.details,wholesale_unit_price_pence:item.wholesale_unit_price_pence ?? null},lineId++);
    }
    const summary=deliverySummary(state,delivery);return {delivery_id:delivery.id,items:items.length,qty:items.reduce((sum,item)=>sum+item.qty,0),delivery:summary,revision:delivery.revision,box_count:summary.box_count,box_numbers:summary.box_numbers};
}
export function activities(state){const latest=new Map();for(const row of state.rows('delivery_activity'))if(!row.undone_at)latest.set(row.delivery,Math.max(row.id,latest.get(row.delivery) || 0));return {activity:state.rows('delivery_activity').sort((a,b)=>b.id-a.id).map(row=>({...row,can_undo:!row.undone_at && latest.get(row.delivery)===row.id}))};}
export function undoActivity(state,id){
    const row=activities(state).activity.find(row=>row.id===id);requireValue(row?.can_undo,'Only the latest change for a delivery can be undone.',409);
    const delivery=state.get('deliveries',row.delivery);requireValue(delivery,'Delivery not found.',404);
    if(row.kind==='replace'){for(const line of state.rows('delivery_lines'))if(line.delivery===delivery.id)state.remove('delivery_lines',line.id);for(const line of state.rows('delivery_activity_lines').filter(line=>line.activity===id)){const {id:oldId,activity,...data}=line;state.insert('delivery_lines',{...data,delivery:delivery.id});}delivery.revision++;}
    else if(row.kind==='delete'){delivery.status=row.old_status;delivery.revision++;}
    else {delivery.arrival=row.old_arrival;delivery.status=row.old_status ?? delivery.status;if(row.kind==='edit')delivery.boxes=row.old_boxes;}
    state.get('delivery_activity',id).undone_at=now();return {delivery:deliverySummary(state,delivery),kind:row.kind};
}

export function recoverWholesale(state,id,items){const products=new Map(state.rows('products').map(row=>[row.id,row])),lines=state.rows('delivery_lines').filter(line=>line.delivery===id),current=lines.map(line=>({...products.get(line.product),qty:line.qty}));requireValue(state.get('deliveries',id) && contentSignature(current)===contentSignature(items),'The saved workbook does not match this delivery. Prices were not changed.',409);const bucketKey=item=>JSON.stringify([key(item.name),key(normalizeModel(item.model)),key(item.colour),String(item.box_number || ''),String(item.barcode || ''),Object.entries(parseJSON(item.details,{})).filter(([k])=>k!=='__wholesale_unit_pence' && !costHeaders.includes(key(k))).sort(([a],[b])=>a.localeCompare(b))]);const buckets=new Map();for(const item of items){const k=bucketKey(item);if(!buckets.has(k))buckets.set(k,{qty:0,value:0,missing:false});const b=buckets.get(k);b.qty+=item.qty;if(item.wholesale_unit_price_pence==null)b.missing=true;else b.value+=item.qty*item.wholesale_unit_price_pence;}const counts=new Map();for(const line of lines){const k=bucketKey({...products.get(line.product),...line});counts.set(k,(counts.get(k)||0)+1);}let recovered=0;for(const line of lines){if(line.wholesale_unit_price_pence!=null || line.wholesale_value_pence!=null || parseJSON(line.details,{}).__wholesale_unit_pence!=null)continue;const k=bucketKey({...products.get(line.product),...line}),b=buckets.get(k);if(b && !b.missing && b.qty===line.qty && counts.get(k)===1 && Number.isSafeInteger(b.value)){line.wholesale_value_pence=b.value;recovered++;}}return {saved:true,recovered_lines:recovered,unpriced_lines:stockValue(lines).unpriced_lines};}

export function deleteDelivery(state,id,values){const row=state.get('deliveries',id);checkRevision(row,values.revision);requireValue(row.status!=='deleted' && row.arrival===values.previous_arrival && row.boxes===Number(values.previous_boxes) && row.status===values.previous_status,'This delivery changed. Refresh before deleting.',409);activity(state,id,'delete',{old_status:row.status,new_status:'deleted'});row.status='deleted';row.revision++;return {saved:true};}
