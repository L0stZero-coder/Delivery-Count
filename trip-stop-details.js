/* Recorded journey costs, paired with current unit and issue information. */
(function(root) {
    const key = value => String(value || '').trim().replace(/\s+/g,' ').toLocaleLowerCase();
    const currency = new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'});
    const amount = pence => currency.format(pence/100);
    const date = value => value ? new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(value.slice(0,10))) : 'Not recorded';
    const duration = seconds => {
        if(seconds == null)return 'Not recorded';
        const minutes=Math.round(seconds/60);
        return Math.floor(minutes/60)+'h '+String(minutes%60).padStart(2,'0')+'m';
    };
    function models(plan,units=[],contacts=[]) {
        return [plan.start,...plan.stops].map((stop,index) => {
            const unit=units.find(unit => unit.id===stop.unit_id), details=unit?.details || {};
            const person=(role,name,id) => {
                const contact=id!=null ? contacts.find(contact => contact.id===id) : contacts.find(contact => contact.active && contact.role===role && key(contact.name)===key(name));
                return {name:contact?.name || name || 'Not assigned',phone:contact?.phone || ''};
            };
            const snapshots=plan.groups.flatMap(group => group.issues);
            const issues=(stop.allocations || []).map(allocation => {
                const original=snapshots.find(issue => issue.id===allocation.issue_id), current=unit?.issues?.find(issue => issue.id===allocation.issue_id);
                const issue=current || original || {}, names=issue.assignees || (issue.assigned_to ? [issue.assigned_to] : []);
                return {id:allocation.issue_id,description:original?.description || issue.description || 'Issue no longer available',
                    instructions:issue.instructions || '',status:issue.status || '',priority:issue.priority || '',
                    raised:issue.raised_date || issue.created_at?.slice(0,10) || '',planned:issue.planned_date || '',solved:issue.solved_date || '',
                    people:names.map((name,i) => {
                        const id=issue.assignee_contact_ids?.[i], contact=id!=null ? contacts.find(contact => contact.id===id) : contacts.find(contact => contact.active && key(contact.name)===key(name));
                        return {name:contact?.name || name,phone:contact?.phone || ''};
                    }),cost:allocation.cost_pence,current:Boolean(current)};
            });
            const seconds=index===0 ? 0 : stop.billing_duration_seconds ?? (stop.final ? plan.actual_legs?.[index-1]?.duration ?? null : null);
            return {index,name:stop.name,postcode:stop.postcode,unitId:stop.unit_id,kiosk:details['Kiosk type'] || '',
                address:['Address line 1','Town / City','County','Post code','Country'].map(field => details[field]?.trim()).filter(Boolean).join(', ') || stop.postcode,
                manager:person('manager',details.Manager),gm:person('gm',details.GM),
                initial:index===0,final:Boolean(stop.final),from:stop.from_name || stop.name,fromPostcode:stop.from_postcode || stop.postcode,
                miles:stop.billing?.total_miles || 0,mileage:stop.billing?.total_cost_pence || 0,rate:plan.rate_per_mile,
                seconds,outboundSeconds:index ? plan.actual_legs?.[index-1]?.duration ?? null : 0,returnSeconds:stop.return_duration_seconds ?? null,
                hourly:plan.rate_per_hour ?? '0',timeCost:stop.time_cost_pence || 0,
                chargeComponents:stop.charge_components,chargingMethod:plan.charging_method,finishSharedBetween:stop.finish_shared_between || 0,finishShare:stop.finish_share_cost_pence || 0,
                finishShareMileage:stop.finish_share_mileage_cost_pence || 0,finishShareTime:stop.finish_share_time_cost_pence || 0,
                total:stop.total_cost_pence ?? stop.billing?.total_cost_pence ?? 0,legacy:plan.rate_per_hour==null,issues};
        });
    }
    function render(records) {
        const node=(tag,value='',cls='') => {const element=document.createElement(tag);element.textContent=value;if(cls)element.className=cls;return element;};
        const field=(label,value) => {const wrap=node('div','','stop-field');wrap.append(node('dt',label),node('dd',value));return wrap;};
        const contact=(label,person) => {
            const wrap=field(label,person.name);
            if(person.phone){const link=node('a',person.phone,'stop-phone');link.href='tel:'+person.phone.replace(/[^+\d]/g,'');wrap.append(link);}
            return wrap;
        };
        const list=node('ol','','saved-stop-list');
        records.forEach(record => {
            const card=node('li','','saved-stop-card'+(record.initial?' is-start':'')+(record.final?' is-finish':''));
            const heading=node('div','','saved-stop-heading'),title=node('div');
            title.append(node('span',record.initial?'DEPARTURE':record.final?'FINAL DESTINATION':'SERVICE STOP','stop-eyebrow'),node('h4',record.name));
            heading.append(node('span',record.initial?'S':record.final?'F':String(record.index),'saved-stop-number'),title,node('span',record.postcode,'stop-postcode'));
            if(record.initial && record.unitId==null && !record.issues.length) {
                card.classList.add('stop-departure-compact');
                card.append(heading,node('p','Journey starts here · '+record.address+' · No incoming travel charge.','stop-departure-note'));
                list.append(card);return;
            }
            const grid=node('div','','saved-stop-grid'),aside=node('aside','','saved-stop-unit');
            aside.append(node('h5',record.unitId!=null?'UNIT INFORMATION':'DESTINATION'),node('address',record.address));
            const info=node('dl');
            if(record.kiosk)info.append(field('Kiosk type',record.kiosk));
            if(record.unitId!=null)info.append(contact('Manager',record.manager),contact('General Manager',record.gm));aside.append(info);
            const work=node('div','','saved-stop-work');
            const band=node('div','','stop-cost-band');
            const journey=node('div','','stop-journey');
            journey.append(field('From',record.from+' · '+record.fromPostcode),node('span','→','stop-arrow'),field('To',record.name+' · '+record.postcode));
            work.append(journey);
            function costRow(label,value,rateLabel,rate,cost,help) {
                const row=node('div','','stop-cost-row'),metric=node('div');
                metric.append(node('span',label,'stop-label'),node('strong',value));
                if(help)metric.append(node('small',help));
                const unit=node('div');unit.append(node('span',rateLabel,'stop-label'),node('strong',rate));
                const total=node('div','','stop-line-cost');total.append(node('span','TOTAL COST','stop-label'),node('strong',amount(cost)));
                row.append(metric,unit,total);return row;
            }
            const shared=record.chargingMethod==='incoming_shared_finish',distributed=shared && record.final && record.finishSharedBetween>0;
            if(record.chargeComponents){for(const part of record.chargeComponents){
                const help=part.from_postcode+' → '+part.to_postcode+(part.shared?' · Shared leg':'');
                band.append(costRow('Leg '+(part.leg_index+1)+' mileage',part.miles.toLocaleString('en-GB',{maximumFractionDigits:3})+' miles','Charge per mile',currency.format(Number(record.rate)),part.mileage_cost_pence,help));
                band.append(costRow('Leg '+(part.leg_index+1)+' driving time',duration(part.duration_seconds),'Charge per hour',currency.format(Number(record.hourly)),part.time_cost_pence,help));
            }if(!record.chargeComponents.length)band.append(node('p','No journey legs are charged to this unit.','stop-leg-times'));}
            else {
            const scope=record.initial?'No incoming leg':record.final?'Final leg · one way':shared?'Incoming leg · one way':'Outward + return';
            band.append(costRow('Total distance',record.miles.toLocaleString('en-GB',{maximumFractionDigits:3})+' miles','Charge per mile',currency.format(Number(record.rate)),record.mileage,scope));
            band.append(costRow('Journey time',duration(record.seconds),'Charge per hour',currency.format(Number(record.hourly)),record.timeCost,
                record.legacy ? 'Hourly charge not included in this saved version' : scope+' · driving only'+(record.seconds!=null?' · '+(record.seconds/3600).toFixed(3)+' hours':'')));
            if(shared && !record.initial && !record.final)band.append(costRow('Share of final leg','1 of '+record.finishSharedBetween+' stops','Allocation','Equal per stop',record.finishShare,'Mileage '+amount(record.finishShareMileage)+' · Time '+amount(record.finishShareTime)));
            if(distributed)band.append(node('p',amount(record.mileage+record.timeCost)+' final-leg charge shared equally across '+record.finishSharedBetween+' visited stops. Included in their subtotals.','stop-leg-times'));
            if(!record.initial)band.append(node('p',(shared?'Incoming: ':'Outward: ')+duration(record.outboundSeconds)+(record.final?' · Final leg':shared?'':' · Return: '+duration(record.returnSeconds)),'stop-leg-times'));
            if(record.seconds==null)band.append(node('p','Return-leg time was not stored for this older trip. Edit and recalculate to include hourly charges.','stop-legacy-note'));
            }
            const subtotal=node('div','','stop-subtotal');subtotal.append(node('div',record.chargeComponents ? 'Charges assigned from selected journey legs' : distributed ? 'Final leg allocated to visited stops' : record.issues.length ? record.issues.length+' selected '+(record.issues.length===1?'issue':'issues')+' · '+(record.issues.length>1?'shared equally':'allocated below') : record.initial?'Starting point · no incoming charge':'Charge retained against this destination'),node('span','STOP SUBTOTAL'),node('strong',amount(record.total)));
            band.append(subtotal);work.append(band);
            const issues=node('section','','stop-work-orders');issues.append(node('h5','SELECTED WORK'+(record.issues.length?' · '+record.issues.length:'')));
            for(const issue of record.issues) {
                const item=node('article','','stop-work-order'),header=node('div','','stop-work-order-heading');
                header.append(node('strong','Issue #'+issue.id),node('span',({open:'Open',postponed:'Postponed',solved:'Resolved'})[issue.status] || 'Not recorded','stop-issue-status '+issue.status),node('span',issue.priority ? issue.priority[0].toUpperCase()+issue.priority.slice(1)+' priority' : '', 'stop-priority'),node('strong',amount(issue.cost),'stop-issue-share'));
                item.append(header,node('p',issue.description,'stop-issue-description'));
                if(issue.instructions)item.append(node('p','Instructions\n'+issue.instructions,'stop-instructions'));
                const meta=node('dl','','stop-issue-meta');meta.append(field('Raised',date(issue.raised)),field('Planned',issue.planned?date(issue.planned):'Not scheduled'));
                if(issue.solved)meta.append(field('Resolved',date(issue.solved)));
                const people=node('div','','stop-issue-people');people.append(node('dt','Who can do it'));
                if(!issue.people.length)people.append(node('dd','Not assigned'));
                for(const person of issue.people)people.append(contact('',person));
                meta.append(people);item.append(meta);
                if(issue.current){const link=node('a','Open issue →','stop-issue-link');link.href='/maintenance?issue='+issue.id;item.append(link);}
                issues.append(item);
            }
            if(!record.issues.length)issues.append(node('p',record.initial?'Journey starts here. No selected work at this point.':'No selected maintenance issues at this destination.','stop-no-work'));
            work.append(issues);grid.append(aside,work);card.append(heading,grid);list.append(card);
        });
        return list;
    }
    root.TripStopDetails={models,render,duration};
    if(typeof module!=='undefined')module.exports=root.TripStopDetails;
})(typeof window!=='undefined'?window:globalThis);
