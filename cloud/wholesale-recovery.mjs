import {createHash} from 'node:crypto';
import {key,parseJSON,requireValue,now} from './core.mjs';
import {normalizeModel,stockValue} from './deliveries.mjs';

const identity=(p,matchColour)=>JSON.stringify([key(p.name),key(normalizeModel(p.model)),...(matchColour?[key(p.colour)]:[])]);
// Keep the latest successful workbook for each active delivery; earlier replacements are obsolete.
export async function wholesaleSources(state,readSource){
 const active=new Set(state.rows('deliveries').filter(d=>d.status!=='deleted').map(d=>d.id)),seen=new Set(),sources=[],errors=[];let workbooks=0;
 for(const job of state.rows('jobs').filter(j=>j.kind==='delivery-import'&&j.state==='ready'&&active.has(j.result?.delivery_id)).sort((a,b)=>b.created_at.localeCompare(a.created_at))){
  const delivery=job.result.delivery_id;if(seen.has(delivery))continue;seen.add(delivery);
  try{const items=await readSource(job);workbooks++;for(const item of items)if(item.wholesale_unit_price_pence!=null)sources.push({...item,delivery,source_job:job.id});}
  catch(error){errors.push({delivery,error:error.message});}
 }
 return {sources,workbooks,errors};
}
export function planWholesaleMatches(state,source={sources:[],workbooks:0,errors:[]},{match_colour=true}={}){
 requireValue(typeof match_colour==='boolean','Choose whether to match colour.');
 const products=new Map(state.rows('products').map(p=>[p.id,p])),deliveries=new Map(state.rows('deliveries').filter(d=>d.status!=='deleted').map(d=>[d.id,d])),lines=state.rows('delivery_lines').filter(l=>deliveries.has(l.delivery)),catalog=new Map();
 const add=(product,delivery,unit,reference)=>{if(!product||!key(product.name)||!key(product.model)||(match_colour&&!key(product.colour))||!deliveries.has(delivery)||!Number.isSafeInteger(unit)||unit<0)return;const k=identity(product,match_colour);if(!catalog.has(k))catalog.set(k,[]);catalog.get(k).push({delivery,unit,colour:product.colour,...reference});};
 for(const line of lines){if(line.wholesale_price_source)continue;const value=stockValue([line]);if(!value.unpriced_lines && line.qty>0)add(products.get(line.product),line.delivery,value.known_value_pence/line.qty,{line_id:line.id});}
 for(const item of source.sources)add(item,item.delivery,item.wholesale_unit_price_pence,{source_job:item.source_job});
 const updates=[],unmatched=[],ambiguous=[],invalid=[];
 for(const line of lines){if(!stockValue([line]).unpriced_lines)continue;
  const product=products.get(line.product),details=parseJSON(line.details,{});
  if(line.wholesale_unit_price_pence!=null||line.wholesale_value_pence!=null||details.__wholesale_unit_pence!=null){invalid.push(line.id);continue;}
  const candidates=product?catalog.get(identity(product,match_colour)):null;
  if(!candidates?.length){unmatched.push(line.id);continue;}
  const ranked=[...candidates].sort((a,b)=>deliveries.get(b.delivery).arrival.localeCompare(deliveries.get(a.delivery).arrival)||b.delivery-a.delivery),latest=ranked.filter(c=>c.delivery===ranked[0].delivery),prices=new Set(latest.map(c=>c.unit));
  if(prices.size!==1){ambiguous.push(line.id);continue;}
  const donor=latest[0],value=donor.unit*line.qty;if(!Number.isSafeInteger(value)){invalid.push(line.id);continue;}
  updates.push({line_id:line.id,delivery:line.delivery,product:line.product,qty:line.qty,unit_price_pence:donor.unit,value_pence:value,source_delivery:donor.delivery,source_arrival:deliveries.get(donor.delivery).arrival,source_colour:donor.colour,...(donor.source_job?{source_job:donor.source_job}:{source_line:donor.line_id})});
 }
 updates.sort((a,b)=>a.line_id-b.line_id);
 const signature=createHash('sha256').update(JSON.stringify({match_colour,updates})).digest('hex');
 return {signature,match_colour,matched_lines:updates.length,unmatched_lines:unmatched.length,ambiguous_lines:ambiguous.length,invalid_lines:invalid.length,remaining_lines:unmatched.length+ambiguous.length+invalid.length,added_value_pence:updates.reduce((s,u)=>s+u.value_pence,0),workbooks_checked:source.workbooks,source_errors:source.errors,updates};
}
export function applyWholesaleMatches(state,plan,signature){
 requireValue(signature===plan.signature,'Delivery data changed. Preview price matches again before applying.',409);
 const timestamp=now();for(const update of plan.updates){const line=state.get('delivery_lines',update.line_id);line.wholesale_unit_price_pence=update.unit_price_pence;line.wholesale_price_source={method:plan.match_colour===false?'latest-name-model-upload':'latest-matching-upload',match_colour:plan.match_colour!==false,colour:update.source_colour,matched_at:timestamp,delivery:update.source_delivery,arrival:update.source_arrival,...(update.source_job?{job:update.source_job}:{line:update.source_line})};}
 if(plan.updates.length)state.set('imports','delivery:wholesale-match:'+plan.signature,{id:'delivery:wholesale-match:'+plan.signature,created_at:timestamp,policy:'latest-delivery',...plan});
 return {saved:true,...plan};
}
