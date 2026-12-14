/* One ordered journey for the independent issues in the record-issue dialog. */
(()=>{
    const shared=['include-travel','travel-driver','travel-date','travel-start','travel-end','travel-rate'];
    const overview=textElement('section','','batch-journey-summary');
    overview.id='batch-journey-summary';overview.hidden=true;overview.setAttribute('aria-live','polite');
    el('travel-breakdown').after(overview);
    let journey=null,timer,request,generation=0,tripRequest=makeRequestId(),savedQuote=null,singleRecalculate=false;
    const drafts=()=>window.MultiIssue.drafts();
    const multiple=()=>window.MultiIssue?.hasMultiple();
    const code=value=>String(value || '').trim().toUpperCase().replace(/\s+/g,'');
    const validCode=value=>/^(?:[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}|GIR0AA)$/.test(code(value));
    const enabled=()=>Boolean(journey?.fields['include-travel'].checked);
    function cancel(){clearTimeout(timer);request?.abort();request=null;generation++;calculatingTravel=false;el('calculate-travel').disabled=false;}
    function capture(){
        if(!journey)return;
        for(const id of shared)journey.fields[id]={value:el(id).value,checked:el(id).checked};
        journey.stops=[...el('travel-stops').children].map(row=>({
            id:row.dataset.pointId || makeRequestId(),unitId:row.dataset.unitId?Number(row.dataset.unitId):null,
            name:row.dataset.unitName || '',postcode:row.querySelector('input').value,
        }));
    }
    function points(){return [
        {point_id:'start',name:'Starting point',postcode:journey.fields['travel-start'].value},
        ...journey.stops.map(stop=>({point_id:stop.id,...(stop.unitId?{unit_id:stop.unitId}:{name:stop.name || 'Additional stop',postcode:stop.postcode})})),
        {point_id:'finish',name:'Finishing point',postcode:journey.fields['travel-end'].value},
    ];}
    function ready(){return drafts().every(draft=>draft.editing.unit) && journey.stops.length>0 && journey.stops.length<=18
        && [journey.fields['travel-start'].value,...journey.stops.map(stop=>stop.postcode),journey.fields['travel-end'].value].every(validCode)
        && validMileageRate();}
    function allocation(index){
        if(!enabled())return 0;
        if(!journey.plan)return null;
        const unitId=drafts()[index]?.editing.unit?.id;
        const stop=(journey.plan.unit_charges || journey.plan.stops).find(stop=>stop.unit_id===unitId);
        if(!stop)return null;
        // Draft order is creation order, matching the issue IDs used by the saved ledger.
        const peers=drafts().flatMap((draft,i)=>draft.editing.unit?.id===unitId?[i]:[]),position=peers.indexOf(index);
        return Math.floor(stop.total_cost_pence/peers.length)+(position<stop.total_cost_pence%peers.length?1:0);
    }
    function summary(){
        overview.replaceChildren();overview.hidden=!multiple();if(!multiple() || !journey)return;
        overview.append(textElement('h3','Shared unit journey'));
        overview.append(textElement('p',journey.plan?.has_custom_charge_units?'Leg charges follow the Charge on Unit selections above. Issues at the same unit share its assigned total equally.':'Unit stops follow the order above. Each unit pays for its incoming leg plus an equal share of the final leg, with journey time at £10/hour. Issues at the same unit share its total equally.','issue-meta'));
        for(let index=0;index<drafts().length;index++){
            const draft=drafts()[index],amount=allocation(index);
            draft.travelText=amount==null?'Not calculated':money.format(amount/100);
            draft.body.travel=null;
        }
        if(!enabled()){overview.append(textElement('p','Travel charges are switched off for this journey.'));return;}
        if(!journey.plan){overview.append(textElement('p','Choose each unit and complete the route to preview its charges.'));return;}
        const table=document.createElement('table'),head=document.createElement('thead'),headers=document.createElement('tr');
        for(const label of (journey.plan.has_custom_charge_units?['Unit','Mileage charge','Time charge','Allocated driving time','Charged legs','Total charge']:['Stop','Incoming mileage','Incoming time','Final leg share','Allocated driving time','Total charge'])){const th=textElement('th',label);th.scope='col';headers.append(th);}head.append(headers);table.append(head);
        const body=document.createElement('tbody');
        const final=journey.plan.stops.at(-1),stopCount=journey.plan.stops.length-1;
        const finalSeconds=final.billing_duration_seconds;
        const sharedSeconds=Number.isFinite(finalSeconds) && stopCount>0 ? finalSeconds/stopCount : null;
        if(journey.plan.has_custom_charge_units){
            for(const charge of journey.plan.unit_charges){const row=document.createElement('tr');for(const value of [charge.name,money.format(charge.mileage_cost_pence/100),money.format(charge.time_cost_pence/100),formatDrivingTime(charge.duration_seconds),charge.components.map(part=>'Leg '+(part.leg_index+1)+(part.shared?' (shared)':'')).join(', ') || 'None',money.format(charge.total_cost_pence/100)])row.append(textElement('td',value));body.append(row);}
        }else journey.plan.stops.filter(stop=>!stop.final).forEach((stop,index)=>{
            const row=document.createElement('tr');
            row.append(textElement('td',String(index+1)+' · '+stop.name),textElement('td',money.format(stop.billing.total_cost_pence/100)));
            const incoming=textElement('td');incoming.append(textElement('strong',formatDrivingTime(stop.billing_duration_seconds)),textElement('small',money.format(stop.time_cost_pence/100)+' time charge','journey-time-detail'));
            const finish=textElement('td');finish.append(textElement('strong',money.format((stop.finish_share_cost_pence || 0)/100)),textElement('small',formatDrivingTime(sharedSeconds)+' · '+money.format((stop.finish_share_time_cost_pence || 0)/100)+' time charge','journey-time-detail'));
            const allocated=Number.isFinite(stop.billing_duration_seconds) && Number.isFinite(sharedSeconds) ? stop.billing_duration_seconds+sharedSeconds : null;
            row.append(incoming,finish,textElement('td',formatDrivingTime(allocated)),textElement('td',money.format(stop.total_cost_pence/100)));
            body.append(row);
        });table.append(body);const scroll=textElement('div','','travel-leg-table-scroll');scroll.append(table);overview.append(scroll);
        overview.append(textElement('p','Total driving time: '+formatDrivingTime(journey.plan.duration_seconds)+' · Charged driving time: '+formatDrivingTime(journey.plan.billable_duration_seconds)+' · Total allocated journey: '+money.format(journey.plan.total_cost_pence/100)+' · Mileage '+formatMileageRate(journey.plan.rate_per_mile)+'/mile + £10/hour. '+(final.charged===false?'The final leg is not charged.':journey.plan.charge_units?.at(-1)!=null?'The final leg is charged to '+unitLabel(drafts().find(draft=>draft.editing.unit?.id===journey.plan.charge_units.at(-1)).editing.unit)+'.':'The final leg ('+formatDrivingTime(finalSeconds)+' · '+money.format(journey.plan.finishing_stop_cost_pence/100)+') is already included in the equal shares above.'),'batch-journey-total'));
    }
    function apply(){
        if(!multiple() || !journey){overview.hidden=true;if(singleRecalculate){singleRecalculate=false;scheduleTravelCalculation();}return;}
        for(const id of shared){el(id).value=journey.fields[id].value;if(el(id).type==='checkbox')el(id).checked=journey.fields[id].checked;}
        el('travel-stops').replaceChildren();
        for(const stop of journey.stops){const input=addTravelStop(stop.postcode);if(!input)continue;const row=input.closest('.travel-stop-row');row.dataset.pointId=stop.id;
            if(stop.unitId){row.dataset.unitId=stop.unitId;row.dataset.unitName=stop.name;input.readOnly=true;input.title='Postcode from the selected unit. Change this in Units if required.';}}
        renumberTravelStops();
        const routePoints=journey.plan ? [journey.plan.start,...journey.plan.stops] : [];
        travelQuote=enabled() && journey.plan ? {...journey.plan.actual,legs:journey.plan.actual.legs.map((leg,index)=>({...leg,duration:journey.plan.actual_legs?.[index]?.duration ?? null,from_unit_id:routePoints[index]?.unit_id,to_unit_id:routePoints[index+1]?.unit_id,charge_unit_id:journey.plan.charge_units?.[index] ?? null}))}:null;
        updateTravelState();renderTravelBreakdown();updateFinalCost();summary();
        el('travel-charge').parentElement.firstChild.textContent='This issue’s travel charge ';
        const caption=el('travel-breakdown').querySelector('caption');if(caption)caption.textContent='Actual driving journey · '+formatMileageRate(journey.plan.rate_per_mile)+'/mile';
    }
    function invalidate(){cancel();journey.plan=null;savedQuote=null;travelQuote=null;renderTravelBreakdown();updateFinalCost();summary();}
    function sync(){
        if(!multiple()){
            if(journey){
                // Return to the ordinary single-issue editor without retaining a removed unit's route.
                const remaining=drafts()[0];
                for(const id of shared)remaining.fields[id]={...journey.fields[id]};
                remaining.stops=journey.stops.filter(stop=>!stop.unitId || stop.unitId===remaining.editing.unit?.id).map(stop=>stop.postcode);
                if(!remaining.stops.length)remaining.stops=[remaining.editing.unit?.details['Post code'] || ''];
                remaining.quote=null;remaining.body.travel=null;
                remaining.travelText=enabled()?'Not calculated':money.format(0);
                cancel();journey=null;travelQuote=null;overview.hidden=true;singleRecalculate=true;
            }
            el('travel-charge').parentElement.firstChild.textContent='Total travel charge ';
            return;
        }
        if(!journey){
            stopTravelRequest();const first=drafts()[0];
            journey={chargeUnits:null,chargedLegs:null,selectionRoute:null,fields:Object.fromEntries(shared.map(id=>[id,{...first.fields[id]}])),stops:[],plan:null};
            // Retain extra manual stops from the first draft; bind its unit to its own postcode.
            const unit=first.editing.unit;
            for(const postcode of first.stops)if(code(postcode) && code(postcode)!==code(unit?.details['Post code']))journey.stops.push({id:makeRequestId(),postcode});
            if(unit)journey.stops.unshift({id:makeRequestId(),unitId:unit.id,name:unitLabel(unit),postcode:unit.details['Post code'] || ''});
        }
        const chosen=new Map(drafts().filter(draft=>draft.editing.unit).map(draft=>[draft.editing.unit.id,draft.editing.unit]));
        journey.stops=journey.stops.filter(stop=>!stop.unitId || chosen.has(stop.unitId));
        for(const [id,unit] of chosen){let stop=journey.stops.find(stop=>stop.unitId===id);
            if(!stop){stop={id:makeRequestId(),unitId:id};journey.stops.push(stop);}
            Object.assign(stop,{name:unitLabel(unit),postcode:unit.details['Post code'] || ''});
        }
        for(const draft of drafts())draft.body.travel=null;
        const route=JSON.stringify(points());if(route!==journey.selectionRoute){journey.chargeUnits=null;journey.chargedLegs=null;}journey.selectionRoute=route;invalidate();apply();window.MultiIssue.refresh();queue();
    }
    function queue(){
        if(!enabled())return;
        el('travel-message').textContent='Choose all units and complete the postcodes to calculate their shared journey.';
        if(!ready())return;
        el('travel-message').textContent='Route updated. Calculating shared journey…';timer=setTimeout(calculate,700);
    }
    function schedule(){if(!multiple())return;capture();const route=JSON.stringify(points());if(route!==journey.selectionRoute)journey.chargeUnits=null;journey.chargedLegs=null;journey.selectionRoute=route;invalidate();window.MultiIssue.refresh();queue();}
    async function post(path,body,signal){return Api.read(await Api.fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal}));}
    async function plan(selection,signal){
        const started=await post('/api/maintenance/routes/plan',{...selection,route_points:points(),optimise_order:false,
            rate_per_mile:journey.fields['travel-rate'].value,rate_per_hour:'10.00',preference:'shortest',...(journey.chargedLegs?{charged_legs:journey.chargedLegs}:{}),...(journey.chargeUnits?{charge_units:journey.chargeUnits}:{})},signal);
        for(;;){
            if(signal.aborted)throw new DOMException('Cancelled','AbortError');
            const job=await Api.read(await Api.fetch('/api/maintenance/routes/jobs/'+started.job_id,{signal}));
            if(job.state==='ready')return job.plan || job.result?.plan;
            if(job.state==='failed')throw new Error(job.message || 'Could not calculate the route.');
            el('travel-message').textContent=job.message || 'Calculating the shared journey…';
            await new Promise((resolve,reject)=>{const abort=()=>{clearTimeout(timeout);reject(new DOMException('Cancelled','AbortError'));};const timeout=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},850);signal.addEventListener('abort',abort,{once:true});});
        }
    }
    async function calculate(){
        if(!multiple())return;capture();cancel();
        if(!enabled() || !ready()){el('travel-message').textContent='Choose all units and enter complete UK postcodes for this journey.';return;}
        journey.plan=null;travelQuote=null;updateFinalCost();summary();
        request=new AbortController();const controller=request,version=generation;
        calculatingTravel=true;el('calculate-travel').disabled=true;
        try{
            const result=await plan({draft_unit_ids:[...new Set(drafts().map(draft=>draft.editing.unit.id))]},controller.signal);
            if(version!==generation || !el('issue-dialog').open)return;
            journey.plan=result;journey.chargedLegs=result.charged_legs;journey.chargeUnits=result.charge_units;apply();window.MultiIssue.refresh();
            el('travel-message').textContent='Shared journey calculated. Use Up / Down to change the visiting order. Charges are shown per unit below.';
        }catch(error){if(error.name!=='AbortError' && version===generation){journey.plan=null;travelQuote=null;updateFinalCost();summary();el('travel-message').textContent=error.message;}}
        finally{if(version===generation){calculatingTravel=false;el('calculate-travel').disabled=false;request=null;}}
    }
    function valid(){
        if(!multiple() || !enabled())return true;
        capture();
        let message='';
        if(!ready() || !journey.plan || calculatingTravel)message='Complete and calculate the shared journey before saving.';
        else if(!journey.fields['travel-driver'].value.trim() || !journey.fields['travel-date'].value)message='Enter the driver and travel date for the shared journey.';
        else if(drafts().some(draft=>draft.body.status==='solved'))message='Shared van trips can be assigned to open or postponed issues. Save these issues before marking them resolved.';
        if(message)el('issue-message').textContent=message;
        return !message;
    }
    async function saveTrip(records){
        if(!multiple() || !enabled())return;
        el('issue-message').textContent='Issues saved. Saving their shared van trip and allocated charges…';
        const controller=new AbortController();
        // The same receipt is reused after a lost response, preventing a second trip charge.
        savedQuote ||= await plan({issue_ids:records.map(draft=>draft.savedId)},controller.signal);
        await post('/api/maintenance/routes/save',{quote_id:savedQuote.quote_id,request_id:tripRequest,
            driver:journey.fields['travel-driver'].value,trip_date:journey.fields['travel-date'].value},controller.signal);
    }
    window.BatchJourney={setLegUnit(index,id){journey.chargeUnits=journey.plan.charge_units.slice();journey.chargeUnits[index]=id;invalidate();queue();},setLegCharged(index,charged){journey.chargedLegs=journey.plan.charged_legs.slice();journey.chargedLegs[index]=charged;invalidate();queue();},apply,sync,schedule,calculate,valid,saveTrip,share:()=>allocation(window.MultiIssue.activeIndex()),
        reset(){cancel();journey=null;savedQuote=null;singleRecalculate=false;tripRequest=makeRequestId();overview.hidden=true;el('travel-charge').parentElement.firstChild.textContent='Total travel charge ';},
        unitChanged(){if(!multiple())return;window.MultiIssue.stash();sync();},
    };
    for(const id of ['travel-driver','travel-date'])el(id).addEventListener('input',()=>{if(multiple())capture();});
    el('include-travel').addEventListener('change',()=>{if(multiple())schedule();});
    el('issue-unit-search').addEventListener('input',()=>{if(multiple()){window.MultiIssue.stash();sync();}});
    el('issue-dialog').addEventListener('close',cancel);
})();
