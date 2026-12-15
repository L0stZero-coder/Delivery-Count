import {requireValue,uuid,now,parseJSON,clone,mileageRoute,hourlyCharge,splitPence,rateValue,safeTotal,validDate} from './core.mjs';
import {postcode,tripCost} from './travel.mjs';
export const planOf=record=>parseJSON(record.payload,record.plan);
export const originalIssueIds=record=>new Set(record?planOf(record).groups.flatMap(group=>group.issues.map(issue=>issue.id)):[]);
function editedTrip(state,values){if(values.edit_trip_id==null)return null;const record=state.get('maintenance_route_trips',values.edit_trip_id);requireValue(record?.active && record.revision===values.edit_revision,'This saved trip has changed or is unavailable. Reload it.',409);return record;}
export function selection(state,ids,allowed=new Set(),requireCodes=true){
    requireValue(Array.isArray(ids) && ids.length>=1 && ids.length<=200 && ids.every(id=>Number.isInteger(id) && id>0),'Select at least one open or postponed issue.');
    const groups=new Map();
    for(const id of [...new Set(ids)].sort((a,b)=>a-b)){
        const issue=state.get('maintenance_issues',id),unit=issue?state.get('maintenance_units',issue.unit):null;
        requireValue(unit && !unit.deleted_at && issue && !issue.deleted_at && (['open','postponed'].includes(issue.status) || issue.status==='solved' && allowed.has(id)),'Only existing open or postponed issues can be included.');
        const details=parseJSON(unit.details,{}),name=[details['Units number'],details['Unit name']].filter(Boolean).join(' · ') || 'Unit '+unit.id;
        if(!groups.has(unit.id))groups.set(unit.id,{unit_id:unit.id,name,postcode:requireCodes?postcode(details['Post code']):details['Post code'] || '',issues:[],unit_revision:unit.revision});
        groups.get(unit.id).issues.push({id,revision:issue.revision,description:issue.description,status:issue.status});
    }
    requireValue(groups.size<=18,'Plan up to 18 different units in one trip.');return [...groups.values()];
}
export function endpoint(state,values,prefix){
    const id=values[prefix+'_unit_id'];
    if(id!=null){requireValue(Number.isInteger(id),'Choose an existing unit.');const unit=state.get('maintenance_units',id);requireValue(unit,'This endpoint unit no longer exists.');requireValue(!unit.deleted_at,'This unit is deleted. Restore it before planning a journey.');const details=parseJSON(unit.details,{});return {unit_id:id,unit_revision:unit.revision,name:[details['Units number'],details['Unit name']].filter(Boolean).join(' · ') || 'Unit '+id,postcode:postcode(details['Post code'])};}
    const name=String(values[prefix+'_name'] || '').trim();requireValue(name && name.length<=200,'Enter a starting and finishing point name.');return {name,postcode:postcode(values[prefix+'_postcode'])};
}
function selectedRoute(state,points,groups){
    requireValue(Array.isArray(points) && points.length>=2 && points.length<=20,'Choose a starting point, finishing point and up to 18 middle stops.');
    const identifiers=new Set(),result=points.map((point,index)=>{requireValue(point && typeof point==='object','Choose valid route points.');const identifier=point.point_id ?? String(index);requireValue(typeof identifier==='string' && identifier && identifier.length<=80 && !identifiers.has(identifier),'Each route point must have a unique identifier.');identifiers.add(identifier);return {...endpoint(state,Object.fromEntries(Object.entries(point).map(([name,value])=>['point_'+name,value])),'point'),point_id:identifier,issues:[]};});
    for(const group of groups){const positions=result.flatMap((point,index)=>point.unit_id===group.unit_id?[index]:[]);requireValue(positions.length && (positions.length===1 || positions.length===2 && positions[0]===0 && positions[1]===result.length-1),'Every selected unit must appear once, or as both start and finish.');result[positions.at(-1)===result.length-1?positions.at(-1):positions[0]].issues=group.issues;}
    return result;
}
export function bestOrder(matrix,stops,start,finish,metric='distance'){
    const cost=order=>[start,...order,finish].slice(0,-1).reduce((sum,from,index)=>sum+matrix[from][[...order,finish][index]][metric],0);
    if(stops.length<=12){const memo=new Map();function solve(mask,last){if(!mask)return {cost:matrix[last][finish][metric],order:[]};const cacheKey=mask+':'+last;if(memo.has(cacheKey))return memo.get(cacheKey);let best=null;for(let index=0;index<stops.length;index++)if(mask & 1<<index){const tail=solve(mask ^ 1<<index,stops[index]),next={cost:matrix[last][stops[index]][metric]+tail.cost,order:[stops[index],...tail.order]};if(!best || next.cost<best.cost)best=next;}memo.set(cacheKey,best);return best;}return {order:solve((1<<stops.length)-1,start).order,exact:true};}
    let best=null;
    for(const first of stops){let order=[first],remaining=stops.filter(stop=>stop!==first);while(remaining.length){const next=remaining.reduce((a,b)=>matrix[order.at(-1)][a][metric]<=matrix[order.at(-1)][b][metric]?a:b);order.push(next);remaining=remaining.filter(stop=>stop!==next);}let improve=true;while(improve){improve=false;const base=cost(order);outer:for(let a=0;a<order.length-1;a++)for(let b=a+1;b<order.length;b++){const trial=[...order.slice(0,a),...order.slice(a,b+1).reverse(),...order.slice(b+1)];if(cost(trial)+0.001<base){order=trial;improve=true;break outer;}}}if(!best || cost(order)<cost(best))best=order;}
    return {order:best,exact:false};
}
export function prepareRoute(state,values){
    const edited=editedTrip(state,values),draft=values.draft_unit_ids!==undefined;
    requireValue(!draft || Array.isArray(values.draft_unit_ids) && values.draft_unit_ids.length>=1 && values.draft_unit_ids.length<=18 && values.draft_unit_ids.every(Number.isInteger),'Choose up to 18 existing units.');
    const groups=draft?[...new Set(values.draft_unit_ids)].map(id=>({...endpoint(state,{point_unit_id:id},'point'),issues:[]})):selection(state,values.issue_ids,originalIssueIds(edited));
    const rate=rateValue(values.rate_per_mile ?? '0.50'),hourly=rateValue(values.rate_per_hour ?? '10.00',2,1000),preference=values.preference || 'shortest';requireValue(['shortest','fastest'].includes(preference),'Choose shortest distance or fastest journey.');
    let nodes,optimise;
    if(values.route_points!==undefined){nodes=selectedRoute(state,values.route_points,groups);optimise=values.optimise_order ?? false;requireValue(typeof optimise==='boolean','Choose a valid route order.');}
    else{const start=endpoint(state,values,'start'),finish=endpoint(state,values,'finish'),heldFinish=groups.find(group=>group.unit_id===finish.unit_id),heldStart=groups.find(group=>group.unit_id===start.unit_id && group!==heldFinish);start.issues=heldStart?.issues || [];finish.issues=heldFinish?.issues || [];nodes=[start,...groups.filter(group=>group!==heldFinish && group!==heldStart),finish];optimise=true;}
    requireValue(values.charged_legs===undefined || Array.isArray(values.charged_legs) && values.charged_legs.length===nodes.length-1 && values.charged_legs.every(value=>typeof value==='boolean'),'Choose valid route-leg charges.');
    requireValue(values.charge_units===undefined || Array.isArray(values.charge_units) && values.charge_units.length===nodes.length-1 && values.charge_units.every(id=>id===null || Number.isInteger(id) && groups.some(group=>group.unit_id===id)),'Charge each leg to a selected unit or use automatic allocation.');
    return {groups,rate,hourly,preference,nodes,optimise,draft,chargedLegs:values.charged_legs ?? null,chargeUnits:values.charge_units ?? null,...(edited?{edit_trip_id:edited.id,edit_revision:edited.revision}:{})};
}
export function assignChargeUnits(plan,chargeUnits){
    plan.charge_units=chargeUnits || plan.stops.map(()=>null);
    if(!plan.charge_units.some(id=>id!==null))return plan;
    plan.has_custom_charge_units=true;
    const recipients=[plan.start,...plan.stops],visited=plan.stops.slice(0,-1),issueIds=new Map(recipients.map(stop=>[stop,(stop.allocations || []).map(part=>part.issue_id)]));
    for(const stop of recipients)Object.assign(stop,{charge_components:[],assigned_mileage_cost_pence:0,assigned_time_cost_pence:0,assigned_duration_seconds:0,total_cost_pence:0,finish_share_cost_pence:0,finish_share_mileage_cost_pence:0,finish_share_time_cost_pence:0});
    const add=(recipient,index,mileage,time,seconds,miles,shared)=>{
        const leg=plan.stops[index],cost=safeTotal(mileage,time);
        recipient.charge_components.push({leg_index:index,from_name:leg.from_name,to_name:leg.name,from_postcode:leg.from_postcode,to_postcode:leg.postcode,shared,final:leg.final,mileage_cost_pence:mileage,time_cost_pence:time,duration_seconds:seconds,miles,total_cost_pence:cost});
        recipient.assigned_mileage_cost_pence=safeTotal(recipient.assigned_mileage_cost_pence,mileage);recipient.assigned_time_cost_pence=safeTotal(recipient.assigned_time_cost_pence,time);recipient.assigned_duration_seconds+=seconds;recipient.total_cost_pence=safeTotal(recipient.total_cost_pence,cost);
        if(shared){recipient.finish_share_cost_pence=cost;recipient.finish_share_mileage_cost_pence=mileage;recipient.finish_share_time_cost_pence=time;}
    };
    plan.stops.forEach((leg,index)=>{
        const target=plan.charge_units[index];
        if(target!==null){const recipient=recipients.filter(stop=>stop.unit_id===target).at(-1);requireValue(recipient,'The charge unit is no longer in this journey.');add(recipient,index,leg.billing.total_cost_pence,leg.time_cost_pence,leg.billing_duration_seconds,leg.charged?leg.billing.total_miles:0,false);}
        else if(leg.final && visited.length){const indices=visited.map((_,i)=>i),totals=splitPence(leg.incoming_cost_pence,indices),mileage=splitPence(leg.billing.total_cost_pence,indices);visited.forEach((stop,i)=>add(stop,index,mileage[i].cost_pence,totals[i].cost_pence-mileage[i].cost_pence,leg.billing_duration_seconds/visited.length,leg.charged?leg.billing.total_miles/visited.length:0,true));}
        else add(leg,index,leg.billing.total_cost_pence,leg.time_cost_pence,leg.billing_duration_seconds,leg.charged?leg.billing.total_miles:0,false);
        leg.charge_unit_id=target;
    });
    for(const stop of recipients){stop.allocations=splitPence(stop.total_cost_pence,issueIds.get(stop));stop.unallocated_pence=stop.allocations.length?0:stop.total_cost_pence;}
    plan.finish_shared_between=plan.charge_units.at(-1)===null?visited.length:0;
    for(const stop of recipients)stop.finish_shared_between=plan.finish_shared_between;
    plan.unit_charges=plan.groups.map(group=>recipients.filter(stop=>stop.unit_id===group.unit_id).at(-1)).map(stop=>({unit_id:stop.unit_id,name:stop.name,total_cost_pence:stop.total_cost_pence,mileage_cost_pence:stop.assigned_mileage_cost_pence,time_cost_pence:stop.assigned_time_cost_pence,duration_seconds:stop.assigned_duration_seconds,components:stop.charge_components}));
    requireValue(safeTotal(...recipients.map(stop=>stop.total_cost_pence))===plan.total_cost_pence,'Journey charge allocations do not balance.');
    return plan;
}
export async function calculateRoute(prepared,routing,progress=()=>{}){
    const {groups,rate,hourly,preference,nodes,optimise,chargedLegs}=clone(prepared),codes=[...new Set(nodes.map(node=>node.postcode))],{matrix,vehicle}=await routing.matrix(codes,preference,progress);
    const indexed=nodes.map(from=>nodes.map(to=>matrix[codes.indexOf(from.postcode)][codes.indexOf(to.postcode)]));
    const {order,exact}=optimise?bestOrder(indexed,nodes.slice(1,-1).map((_,index)=>index+1),0,nodes.length-1,preference==='shortest'?'distance':'duration'):{order:nodes.slice(1,-1).map((_,index)=>index+1),exact:false};
    const start=nodes[0],finish=nodes.at(-1),ordered=[...order.map(index=>nodes[index]),finish];
    Object.assign(start,{initial:true,final:false,from_name:start.name,from_postcode:start.postcode,billing:mileageRoute([start.postcode,start.postcode],[0],rate),allocations:splitPence(0,(start.issues || []).map(issue=>issue.id)),unallocated_pence:0,billing_duration_seconds:0,time_cost_pence:0,total_cost_pence:0});
    const stops=[],actual_legs=[];let previous=start;
    for(let index=0;index<ordered.length;index++){
        const stop=ordered[index],final=index===ordered.length-1,outbound=matrix[codes.indexOf(previous.postcode)][codes.indexOf(stop.postcode)];
        const charged=chargedLegs?.[index]!==false;
        const billing=mileageRoute([previous.postcode,stop.postcode],[outbound.distance],rate,[charged]),duration=charged?outbound.duration:0,timeCost=hourlyCharge(duration,hourly),total=safeTotal(billing.total_cost_pence,timeCost),allocations=splitPence(total,(stop.issues || []).map(issue=>issue.id));
        stops.push({charged,name:stop.name,postcode:stop.postcode,unit_id:stop.unit_id ?? null,point_id:stop.point_id,from_name:previous.name,from_postcode:previous.postcode,final,billing,allocations,billing_duration_seconds:duration,outbound_duration_seconds:outbound.duration,return_duration_seconds:0,charge_basis:'incoming_shared_finish',incoming_cost_pence:total,time_cost_pence:timeCost,total_cost_pence:total,unallocated_pence:allocations.length?0:total});
        actual_legs.push({from_name:previous.name,to_name:stop.name,from_postcode:previous.postcode,to_postcode:stop.postcode,...outbound,charged});previous=stop;
    }
    // Charge the actual incoming leg, then share the final leg once per middle stop.
    // Split stop totals before splitting their issues, so a unit with more work pays the same finish share.
    const finalStop=stops.at(-1),visited=stops.slice(0,-1),indices=visited.map((_,index)=>index);
    const finishShares=splitPence(finalStop.incoming_cost_pence,indices),mileageShares=splitPence(finalStop.billing.total_cost_pence,indices);
    visited.forEach((stop,index)=>{
        stop.finish_share_cost_pence=finishShares[index].cost_pence;
        stop.finish_share_mileage_cost_pence=mileageShares[index].cost_pence;
        stop.finish_share_time_cost_pence=stop.finish_share_cost_pence-stop.finish_share_mileage_cost_pence;
        stop.finish_shared_between=visited.length;
        stop.total_cost_pence=safeTotal(stop.incoming_cost_pence,stop.finish_share_cost_pence);
        stop.allocations=splitPence(stop.total_cost_pence,stop.allocations.map(part=>part.issue_id));
        stop.unallocated_pence=stop.allocations.length?0:stop.total_cost_pence;
    });
    finalStop.finish_shared_between=visited.length;
    if(visited.length){finalStop.total_cost_pence=0;finalStop.unallocated_pence=0;finalStop.allocations=splitPence(0,finalStop.allocations.map(part=>part.issue_id));}
    const actual=mileageRoute([start.postcode,...stops.map(stop=>stop.postcode)],actual_legs.map(leg=>leg.distance),rate,actual_legs.map(leg=>leg.charged));
    const plan={charged_legs:actual_legs.map(leg=>leg.charged),charging_method:'incoming_shared_finish',finish_shared_between:visited.length,draft:Boolean(prepared.draft),start,finish,stops,groups,actual,actual_legs,route_points:[start,...ordered],order_mode:optimise?'optimised':'manual',duration_seconds:actual_legs.reduce((sum,leg)=>sum+leg.duration,0),exact_order:exact,preference,rate_per_mile:rate,rate_per_hour:hourly,vehicle,mileage_cost_pence:safeTotal(...stops.map(stop=>stop.billing.total_cost_pence)),time_cost_pence:safeTotal(...stops.map(stop=>stop.time_cost_pence)),billable_duration_seconds:stops.reduce((sum,stop)=>sum+stop.billing_duration_seconds,0),total_cost_pence:safeTotal(...stops.map(stop=>stop.total_cost_pence)),billable_miles:Math.round(stops.reduce((sum,stop)=>sum+(stop.charged?stop.billing.total_miles:0),0)*1000)/1000,finishing_stop_cost_pence:finalStop.incoming_cost_pence,...(prepared.edit_trip_id!=null?{edit_trip_id:prepared.edit_trip_id,edit_revision:prepared.edit_revision}:{})};
    assignChargeUnits(plan,prepared.chargeUnits);
    try{plan.map=await routing.map([start,...stops],preference);}catch{plan.map={unavailable:true};}return plan;
}
export function storeQuote(state,plan){const id=crypto.randomUUID();state.set('maintenance_route_quotes',id,{id,payload:plan,expires:new Date(Date.now()+4*3600000).toISOString()});return {quote_id:id,...plan};}
export function editQuote(state,id,revision){const record=editedTrip(state,{edit_trip_id:id,edit_revision:revision}),plan=clone(planOf(record)),allowed=originalIssueIds(record);plan.groups=selection(state,[...allowed].sort((a,b)=>a-b),allowed,false);const points=plan.route_points || [plan.start,...plan.stops];for(const point of [plan.start,plan.finish,...points])if(point.unit_id!=null){const unit=state.get('maintenance_units',point.unit_id);requireValue(unit,'A trip unit is unavailable.');point.unit_revision=unit.revision;}plan.route_points=points;plan.edit_trip_id=id;plan.edit_revision=revision;return storeQuote(state,plan);}
export function trips(state){return state.rows('maintenance_route_trips').sort((a,b)=>b.id-a.id).slice(0,50).map(({payload,...record})=>({...record,plan:parseJSON(payload,record.plan)}));}
export function trip(state,id){const record=state.get('maintenance_route_trips',id);return record?{id:record.id,active:record.active,revision:record.revision,created_at:record.created_at,plan:planOf(record)}:null;}
export function saveTrip(state,values){
    const request=uuid(values.request_id),receipt=state.rows('maintenance_route_trip_saves').find(row=>row.request_id===request || row.quote_id===values.quote_id);if(receipt)return receipt.trip;
    const driver=String(values.driver || '').trim();requireValue(driver && driver.length<=200,'Enter a driver name.');const tripDate=validDate(values.trip_date,true),quote=state.get('maintenance_route_quotes',values.quote_id);requireValue(quote && quote.expires>=now(),'The route preview expired. Calculate it again.');
    const plan=clone(parseJSON(quote.payload));requireValue(!plan.draft,'Save the unit issues and recalculate their journey before saving a trip.');const edited=editedTrip(state,plan),allowed=originalIssueIds(edited);
    for(const point of plan.route_points || [plan.start,plan.finish])if(point.unit_revision!=null)requireValue(state.get('maintenance_units',point.unit_id)?.revision===point.unit_revision,'An endpoint changed. Recalculate the route.',409);
    for(const group of plan.groups){requireValue(state.get('maintenance_units',group.unit_id)?.revision===group.unit_revision,'A unit changed. Recalculate the route.',409);for(const old of group.issues){const current=state.get('maintenance_issues',old.id);requireValue(current && current.unit===group.unit_id && current.revision===old.revision && (['open','postponed'].includes(current.status) || current.status==='solved' && allowed.has(old.id)),'A selected issue changed. Recalculate the route.',409);}}
    plan.driver=driver;plan.trip_date=tripDate;const affected=new Set();let record;
    if(edited){for(const charge of state.rows('maintenance_route_charges'))if(charge.trip===edited.id){affected.add(charge.issue);state.remove('maintenance_route_charges',charge.trip+':'+charge.issue);}state.set('maintenance_route_trip_versions',edited.id+':'+edited.revision,{trip:edited.id,revision:edited.revision,payload:clone(edited.payload),replaced_at:now()});record=edited;Object.assign(record,{quote_id:quote.id,request_id:request,payload:plan,revision:record.revision+1});}
    else record=state.insert('maintenance_route_trips',{quote_id:quote.id,request_id:request,payload:plan,revision:0,active:1,created_at:now()});
    [plan.start,...plan.stops].forEach((stop,index)=>{for(const allocation of stop.allocations || []){const issue=state.get('maintenance_issues',allocation.issue_id);requireValue(issue,'Selected issue not found.');const existing=state.rows('maintenance_route_charges').filter(charge=>charge.issue===issue.id && state.get('maintenance_route_trips',charge.trip)?.active).reduce((sum,charge)=>sum+charge.cost_pence,0);safeTotal(issue.cost_pence,issue.parts_cost_pence,existing,allocation.cost_pence);state.set('maintenance_route_charges',record.id+':'+issue.id,{trip:record.id,issue:issue.id,unit:stop.unit_id,cost_pence:allocation.cost_pence,stop_index:index});affected.add(issue.id);}});
    for(const id of affected)state.get('maintenance_issues',id).revision++;
    state.set('maintenance_route_trip_saves',request,{request_id:request,quote_id:quote.id,trip:record.id,revision:record.revision});return record.id;
}
export function reverseTrip(state,id,values){const record=state.get('maintenance_route_trips',id);requireValue(record?.active && record.revision===values.revision,'This trip changed or has already been reversed.',409);record.active=0;record.revision++;for(const charge of state.rows('maintenance_route_charges'))if(charge.trip===id)state.get('maintenance_issues',charge.issue).revision++;return true;}
