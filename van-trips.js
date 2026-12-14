/* Dispatch planning and reviewed per-issue mileage charges. */
let vanQuote = null;
let vanPreview = null;
let vanTrips = [];
let vanMode = 'plan';
let vanGeneration = 0;
let vanSaving = false;
let vanCalculating = false;
let vanRequest;
let vanSaveRequest = null;
let vanSelectedTrip = null;
let vanHistoryGeneration = 0;
let vanHistoryRequest = null;
const tripPointUnits = {start:null,finish:null};
const tripPointPickers = {};
let vanRoute = [];
let vanManualOrder = false;
let vanEditingTrip = null;
const vanLegCharges = new Map(), vanLegUnits = new Map();
const legChargeKey=(points,index)=>points[index].point_id+'>'+points[index+1].point_id;

function tripSelectedIssues() {
    return units.flatMap(unit => unit.issues.filter(issue => selectedIssues.has(issue.id) && (issue.status !== 'solved' || vanEditingTrip?.originalIssueIds.has(issue.id))).map(issue => ({unit,issue})));
}
function updateTripSelection() {
    const count = tripSelectedIssues().length;
    el('plan-van-trip').hidden = view !== 'repairs' || !count;
    el('plan-van-trip').textContent = 'Plan van trip · ' + count + ' issues';
}
function tripMessage(text,error = false) {
    el('trip-message').textContent = text;
    el('trip-message').className = error ? 'error' : '';
}
function setTripMode(mode) {
    vanMode = mode;
    el('trip-controls').hidden = mode !== 'plan';
    el('trip-history').hidden = mode !== 'saved';
    el('trip-refresh').hidden = mode !== 'saved';
    for (const picker of Object.values(tripPointPickers)) picker.close();
    el('trip-view-plan').setAttribute('aria-pressed',String(mode === 'plan'));
    el('trip-view-saved').setAttribute('aria-pressed',String(mode === 'saved'));
    el('trip-save').hidden = mode !== 'plan' || !vanQuote;
    el('trip-save').textContent = vanEditingTrip ? 'Save trip changes' : 'Save trip & apply charges';
    el('trip-cancel-edit').hidden = !vanEditingTrip || mode !== 'plan';
    el('trip-footer-note').textContent = mode === 'plan' ? (vanEditingTrip ? 'Editing trip #'+vanEditingTrip.id+'. Saving replaces its previous charges.' : 'Charges are applied only when you save the reviewed trip.') : 'Saved charges stay linked to their issues. Reversals preserve the trip history.';
}
function finishTripEditing() {
    if (!vanEditingTrip) return;
    const previous = vanEditingTrip.previousSelection;
    vanEditingTrip = null;
    selectedIssues.clear();
    for (const id of previous) selectedIssues.add(id);
    updateSelection();
    el('trip-cancel-edit').hidden = true;
}
async function editSavedVanTrip(saved) {
    if (vanSaving || vanCalculating) return;
    vanSaving = true;
    tripMessage('Opening trip #'+saved.id+' for editing…');
    try {
        const result = await tripPost('/api/maintenance/routes/'+saved.id+'/edit',{revision:saved.revision});
        await loadUnits();
        const ids = result.plan.groups.flatMap(group => group.issues.map(issue => issue.id));
        vanEditingTrip = {id:saved.id,revision:saved.revision,originalIssueIds:new Set(ids),previousSelection:[...selectedIssues]};
        selectedIssues.clear(); ids.forEach(id => selectedIssues.add(id));
        initialiseTripForm();
        vanRoute = [result.plan.start,...result.plan.stops].map(point => ({point_id:point.point_id || makeRequestId(),unit_id:point.unit_id ?? null,
            name:point.name,postcode:point.postcode,work_stop:result.plan.groups.some(group => group.unit_id === point.unit_id)}));
        vanManualOrder = true;
        result.plan.stops.forEach((stop,index)=>{vanLegCharges.set(legChargeKey(vanRoute,index),stop.charged!==false);vanLegUnits.set(legChargeKey(vanRoute,index),result.plan.charge_units?.[index] ?? null);});
        syncTripEndpointFields();
        el('trip-driver').value = result.plan.driver;
        el('trip-date').value = result.plan.trip_date;
        el('trip-rate').value = result.plan.rate_per_mile;
        el('trip-hourly-rate').value = result.plan.rate_per_hour || '0.00';
        el('trip-preference').value = result.plan.preference;
        vanQuote = result.plan;
        vanSaveRequest = makeRequestId();
        setTripMode('plan');
        renderVanPlan(vanQuote);
        tripMessage('Editing trip #'+saved.id+'. Its recorded route and charges are loaded. Save changes when ready, or cancel to keep the saved version.');
    } catch (error) { tripMessage(error.message || 'Could not open this trip for editing.',true); }
    finally { vanSaving = false; if (vanEditingTrip) renderTripWork(); }
}
async function cancelTripEditing() {
    if (!vanEditingTrip || vanSaving) return;
    const id = vanEditingTrip.id;
    vanGeneration++; vanRequest?.abort();
    finishTripEditing(); vanQuote = null;
    setTripMode('saved'); tripEmpty('Loading the saved trip…');
    try { await loadVanTrips(id); tripMessage('Editing cancelled. The saved trip is unchanged.'); }
    catch (error) { tripMessage(error.message,true); }
}
function tripEmpty(message = 'Select work in Planned repairs, choose your start and finish, then calculate the route.') {
    disposeTripMap();
    const empty = textElement('div','','trip-placeholder');
    empty.append(textElement('span','↗','trip-placeholder-mark'),textElement('h3','Your route starts here'),textElement('p',message));
    el('trip-preview').replaceChildren(empty);
    el('trip-export').hidden = true;
    el('trip-print').hidden = true;
    el('trip-save').hidden = true;
    vanPreview = null;
}
function routePointFromForm(prefix) {
    return {point_id:makeRequestId(),unit_id:tripPointUnits[prefix]?.id ?? null,
        name:el('trip-'+prefix+'-name').value,postcode:el('trip-'+prefix+'-postcode').value,work_stop:false};
}
function reconcileTripRoute() {
    const selected = [...new Map(tripSelectedIssues().map(({unit}) => [unit.id,unit])).values()];
    if (!vanRoute.length) vanRoute = [routePointFromForm('start'),routePointFromForm('finish')];
    vanRoute = vanRoute.filter((point,index) => index === 0 || index === vanRoute.length-1 || !point.work_stop || selected.some(unit => unit.id === point.unit_id));
    for (const unit of selected) {
        if (!vanRoute.some(point => point.unit_id === unit.id)) vanRoute.splice(vanRoute.length-1,0,{
            point_id:makeRequestId(),unit_id:unit.id,name:unitLabel(unit),postcode:unit.details['Post code'] || '',work_stop:true,
        });
    }
}
function routeEndpointsEdited() {
    if (!vanRoute.length) return;
    vanRoute[0] = {...routePointFromForm('start'),point_id:vanRoute[0].point_id};
    const last = vanRoute.length-1;
    vanRoute[last] = {...routePointFromForm('finish'),point_id:vanRoute[last].point_id};
    const endpointIds = [vanRoute[0].unit_id,vanRoute[last].unit_id].filter(id => id != null);
    vanRoute = vanRoute.filter((point,index) => index === 0 || index === last || !endpointIds.includes(point.unit_id));
    reconcileTripRoute();
}
function syncTripEndpointFields() {
    for (const [prefix,point] of [['start',vanRoute[0]],['finish',vanRoute[vanRoute.length-1]]]) {
        tripPointUnits[prefix] = units.find(unit => unit.id === point.unit_id) || null;
        el('trip-'+prefix+'-name').value = point.name;
        el('trip-'+prefix+'-postcode').value = point.postcode;
        el('trip-'+prefix+'-postcode').readOnly = point.unit_id != null;
        tripPointPickers[prefix]?.reset();
    }
}
function refreshSelectedRoute(message) {
    vanQuote = null;
    tripEmpty(message);
    renderTripWork();
    if (tripSelectedIssues().length && el('trip-form').checkValidity()) calculateVanTrip();
    else tripMessage(message+' Complete the journey setup and select work before calculating.');
}
function moveTripStop(pointId,direction) {
    if (vanCalculating || vanSaving) return;
    const index = vanRoute.findIndex(point => point.point_id === pointId), target = index+direction;
    if (index < 0 || target < 0 || target >= vanRoute.length) return;
    [vanRoute[index],vanRoute[target]] = [vanRoute[target],vanRoute[index]];
    vanManualOrder = true;
    syncTripEndpointFields();
    refreshSelectedRoute('Route order changed. Updating the map and charges in your chosen order.');
}
function renderTripWork() {
    const entries = tripSelectedIssues();
    reconcileTripRoute();
    el('trip-selection-note').textContent = 'Selected route · '+vanRoute.length+' points · '+entries.length+(entries.length === 1 ? ' issue' : ' issues');
    el('trip-work-summary').textContent = 'Selected route · '+vanRoute.length+' points';
    el('trip-optimise').disabled = vanCalculating || vanSaving || vanRoute.length < 4;
    el('trip-order-note').textContent = vanManualOrder ? 'Your stop order is kept. Road routes are calculated between each point.' : 'Middle stops will be optimised. Move a point to set your own order.';
    if (!vanCalculating) el('trip-calculate').textContent = vanManualOrder ? 'Update route' : 'Calculate best route';
    const list = document.createDocumentFragment();
    vanRoute.forEach((point,index) => {
        const item = textElement('li');
        const heading = textElement('div','','trip-work-heading');
        heading.append(textElement('span',index === 0 ? 'Start (S)' : index === vanRoute.length-1 ? 'Finish (F)' : 'Stop '+index,'trip-work-stop'),textElement('strong',point.name || 'Choose a location'));
        const controls = textElement('div','','trip-route-controls');
        for (const [direction,label,symbol] of [[-1,'up','↑'],[1,'down','↓']]) {
            const move = textElement('button',symbol,'secondary trip-route-move');
            move.type = 'button';
            move.setAttribute('aria-label','Move '+point.name+' '+label);
            move.disabled = vanCalculating || vanSaving || index+direction < 0 || index+direction >= vanRoute.length;
            move.addEventListener('click',() => moveTripStop(point.point_id,direction));
            controls.append(move);
        }
        item.append(heading,textElement('small',point.postcode || 'Postcode not added'),controls);
        const assignedIndex = vanRoute[vanRoute.length-1].unit_id === point.unit_id ? vanRoute.length-1 : vanRoute.findIndex(record => record.unit_id === point.unit_id);
        const work = point.unit_id != null && index === assignedIndex ? entries.filter(entry => entry.unit.id === point.unit_id) : [];
        if (index === 0 && work.length) item.append(textElement('small','Starting work · no incoming travel charge'));
        for (const {issue} of work) {
            const row = textElement('div','','trip-work-issue');
            const description = textElement('span','Issue #'+issue.id+' · '+(issue.status === 'solved' ? 'Resolved · ' : '')+issue.description);
            const remove = textElement('button','Remove','secondary trip-work-remove');
            remove.type = 'button';
            remove.disabled = vanCalculating || vanSaving;
            remove.setAttribute('aria-label','Remove issue '+issue.id+' from trip');
            remove.addEventListener('click',() => removeTripWork(issue.id));
            row.append(description,remove);
            item.append(row);
        }
        if (index > 0 && index < vanRoute.length-1 && !work.length) {
            const remove = textElement('button','Remove stop','secondary trip-work-remove');
            remove.type = 'button';
            remove.disabled = vanCalculating || vanSaving;
            remove.addEventListener('click',() => {
                if (vanCalculating || vanSaving) return;
                vanRoute = vanRoute.filter(record => record.point_id !== point.point_id);
                syncTripEndpointFields(); refreshSelectedRoute('Stop removed. Updating the route.');
            });
            item.append(remove);
        }
        list.append(item);
    });
    el('trip-work-list').replaceChildren(list);
}
function removeTripWork(issueId) {
    if (vanCalculating || vanSaving) return;
    selectedIssues.delete(issueId);
    updateSelection();
    vanQuote = null;
    tripEmpty('Selected work changed. Updating the visiting order and travel charges.');
    renderTripWork();
    if (!tripSelectedIssues().length) {
        tripEmpty('No selected work remains. Choose issues in Planned repairs to plan another route.');
        tripMessage('All work removed from this trip. No charges have been applied.');
    } else if (el('trip-form').checkValidity()) calculateVanTrip();
    else tripMessage('Work removed. Complete the journey setup, then calculate the updated route.');
}
function initialiseTripForm() {
    vanLegCharges.clear();vanLegUnits.clear();
    const base = travelSettings.base_postcode || 'TW5 9PR';
    vanRoute = [];
    vanManualOrder = false;
    tripPointUnits.start = tripPointUnits.finish = null;
    el('trip-start-name').value = 'Heston warehouse';
    el('trip-finish-name').value = 'Heston warehouse';
    el('trip-start-postcode').value = base;
    el('trip-finish-postcode').value = base;
    el('trip-start-postcode').readOnly = el('trip-finish-postcode').readOnly = false;
    el('trip-date').value = todayIso();
    el('trip-rate').value = travelSettings.rate_per_mile || '0.50';
    el('trip-hourly-rate').value = '10.00';
    el('trip-preference').value = 'shortest';
    el('trip-driver-options').replaceChildren(...contacts.filter(contact => contact.active).map(contact => new Option(contact.name)));
    renderTripWork();
    for (const picker of Object.values(tripPointPickers)) picker.reset();
}
function openVanPlanner() {
    if (vanSaving || vanCalculating) return;
    if (vanEditingTrip && vanMode === 'plan') return;
    if (!tripSelectedIssues().length) {
        setMaintenanceView('repairs');
        el('page-message').textContent = 'Select open or postponed issues, then choose Plan van trip.';
        return;
    }
    if (!setMaintenanceView('trips')) return;
    vanHistoryGeneration++;
    vanQuote = null;
    vanSaveRequest = makeRequestId();
    initialiseTripForm();
    setTripMode('plan');
    tripEmpty();
    tripMessage('');
}
function invalidateVanQuote() {
    if (vanCalculating || vanSaving) return;
    if (vanQuote) {
        vanQuote = null;
        tripEmpty('Journey details changed. Calculate the route again to review updated charges.');
        renderTripWork();
        tripMessage('Calculate again to update the route and charges.');
    }
    renderTripWork();
}
function tripPointChanged(prefix) {
    const name = el('trip-' + prefix + '-name').value.trim();
    const previous = tripPointUnits[prefix];
    const selected = units.find(unit => unitLabel(unit).toLocaleLowerCase() === name.toLocaleLowerCase());
    tripPointUnits[prefix] = selected || null;
    if (selected) el('trip-' + prefix + '-postcode').value = selected.details['Post code'] || '';
    else if (name.toLocaleLowerCase() === 'heston warehouse') el('trip-' + prefix + '-postcode').value = travelSettings.base_postcode || 'TW5 9PR';
    else if (previous) el('trip-' + prefix + '-postcode').value = '';
    el('trip-' + prefix + '-postcode').readOnly = Boolean(selected);
    routeEndpointsEdited();
    invalidateVanQuote();
}
function initialiseTripPointPicker(prefix) {
    const input = el('trip-'+prefix+'-name');
    const label = input.parentElement;
    const picker = textElement('div','','unit-contact-picker trip-unit-picker');
    label.before(picker);
    label.htmlFor = input.id;
    input.remove();
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('role','combobox');
    input.setAttribute('aria-autocomplete','list');
    input.setAttribute('aria-expanded','false');
    const controls = textElement('div','','unit-contact-control');
    const clear = textElement('button','×','unit-contact-clear');
    clear.type = 'button';
    clear.setAttribute('aria-label','Clear '+prefix+' point');
    const toggle = textElement('button','','unit-contact-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-label','Show '+prefix+' units');
    const list = textElement('div','','unit-contact-options');
    list.id = 'trip-'+prefix+'-options';
    list.setAttribute('role','listbox');
    list.setAttribute('aria-label',prefix === 'start' ? 'Starting point units' : 'Finishing point units');
    input.setAttribute('aria-controls',list.id);
    let matches = [], activeIndex = -1;
    const close = () => {
        list.hidden = true;
        input.setAttribute('aria-expanded','false');
        input.removeAttribute('aria-activedescendant');
        activeIndex = -1;
    };
    const choose = point => {
        input.value = point?.name || '';
        tripPointChanged(prefix);
        clear.hidden = !input.value;
        input.focus();
        close();
    };
    const show = () => {
        const chosenName = tripPointUnits[prefix] ? unitLabel(tripPointUnits[prefix]) : 'Heston warehouse';
        const query = input.value === chosenName ? '' : input.value.trim().toLocaleLowerCase();
        const tokens = query.split(/\s+/).filter(Boolean);
        const points = [{name:'Heston warehouse',postcode:travelSettings.base_postcode || 'TW5 9PR',town:'Heston',unit:null},
            ...[...units].sort((a,b) => unitLabel(a).localeCompare(unitLabel(b),'en',{numeric:true})).map(unit => ({
                name:unitLabel(unit),postcode:unit.details['Post code'] || '',town:unit.details['Town / City'] || '',unit,
            }))];
        matches = points.filter(point => {
            const haystack = (point.name+' '+point.postcode+' '+point.town).toLocaleLowerCase().replace(/\s+/g,'');
            return tokens.every(token => haystack.includes(token));
        });
        activeIndex = -1;
        input.removeAttribute('aria-activedescendant');
        const fragment = document.createDocumentFragment();
        matches.forEach((point,index) => {
            const option = textElement('button','','unit-contact-option');
            option.type = 'button';
            option.id = list.id+'-'+index;
            option.setAttribute('role','option');
            option.setAttribute('aria-selected',String(input.value === point.name));
            option.tabIndex = -1;
            option.append(textElement('span',point.name),textElement('small',[point.postcode || 'Postcode not added',point.town].filter(Boolean).join(' · ')));
            option.addEventListener('mousedown',event => event.preventDefault());
            option.addEventListener('click',() => choose(point));
            fragment.append(option);
        });
        if (!matches.length) fragment.append(textElement('p','No matching units. You can enter a separate warehouse name and postcode.','issue-meta'));
        list.replaceChildren(fragment);
        list.hidden = false;
        input.setAttribute('aria-expanded','true');
    };
    input.addEventListener('focus',show);
    input.addEventListener('click',show);
    input.addEventListener('input',() => { tripPointChanged(prefix); clear.hidden = !input.value; show(); });
    picker.addEventListener('focusout',event => { if (!picker.contains(event.relatedTarget)) close(); });
    input.addEventListener('keydown',event => {
        if (event.key === 'Escape' && !list.hidden) { event.preventDefault(); event.stopPropagation(); close(); }
        else if (event.key === 'Enter' && !list.hidden && matches.length) { event.preventDefault(); choose(matches[Math.max(0,activeIndex)]); }
        else if (['ArrowDown','ArrowUp'].includes(event.key)) {
            event.preventDefault();
            if (list.hidden) show();
            if (!matches.length) return;
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            activeIndex = activeIndex < 0 ? (direction > 0 ? 0 : matches.length-1) : (activeIndex+direction+matches.length)%matches.length;
            const options = [...list.querySelectorAll('[role="option"]')];
            options.forEach((option,index) => option.setAttribute('aria-selected',String(index === activeIndex)));
            input.setAttribute('aria-activedescendant',options[activeIndex].id);
            options[activeIndex].scrollIntoView({block:'nearest'});
        }
    });
    toggle.addEventListener('click',() => { if (!list.hidden) close(); else { input.focus(); show(); } });
    clear.addEventListener('click',() => { choose(null); el('trip-'+prefix+'-postcode').value = ''; show(); });
    controls.append(input,clear,toggle);
    picker.append(label,controls,list);
    close();
    tripPointPickers[prefix] = {close,reset:() => { close(); clear.hidden = !input.value; }};
}
function tripDuration(seconds) {
    const minutes = Math.round(seconds/60);
    return (minutes >= 60 ? Math.floor(minutes/60) + 'h ' : '') + minutes%60 + 'm';
}
function renderVanPlan(plan,saved = null) {
    disposeTripMap();
    vanPreview = plan;
    const fragment = document.createDocumentFragment();
    const heading = textElement('div','','trip-plan-heading');
    const text = textElement('div');
    text.append(textElement('h3',saved ? 'Trip #' + saved.id : vanEditingTrip ? 'Editing trip #'+vanEditingTrip.id : plan.order_mode === 'manual' ? 'Selected journey' : 'Recommended journey'),textElement('p',
        (plan.preference === 'shortest' ? 'Shortest-distance routing' : 'Fastest-journey routing') + ' · ' + plan.vehicle.height_m + ' m van · ' + (plan.vehicle.loaded_weight_kg/1000).toLocaleString('en-GB') + ' tonnes'));
    heading.append(text,textElement('span',saved ? (saved.active ? 'Saved' : 'Reversed') : (plan.order_mode === 'manual' ? 'Your stop order' : plan.exact_order ? 'Best stop order' : 'Optimised stop order'),'trip-plan-badge' + (saved && !saved.active ? ' reversed' : '')));
    fragment.append(heading);
    if (saved) fragment.append(textElement('p',showDate(plan.trip_date) + ' · Driver: ' + plan.driver,'issue-meta'));
    if (saved?.active) {
        const edit = textElement('button','Edit trip','secondary trip-edit-button');
        edit.type = 'button';
        edit.addEventListener('click',() => editSavedVanTrip(saved));
        fragment.append(edit);
        if (saved.revision) fragment.append(textElement('p','Updated · revision '+saved.revision,'issue-meta'));
    }
    if (saved && !saved.active) fragment.append(textElement('p','This trip’s charges have been reversed. The original journey and amounts are retained below.','trip-charge-note'));
    const metrics = textElement('div','','trip-metrics');
    for (const [label,value] of [['Road miles',plan.actual.total_miles.toLocaleString('en-GB',{maximumFractionDigits:1})],['Driving time',tripDuration(plan.duration_seconds)],['Chargeable miles',plan.billable_miles.toLocaleString('en-GB',{maximumFractionDigits:1})],[saved && !saved.active ? 'Original charges' : 'Total charges',money.format(plan.total_cost_pence/100)]]) {
        const cell = textElement('div');
        cell.append(textElement('span',label),textElement('strong',value));
        metrics.append(cell);
    }
    const shareVersion = saved ? 'trip-'+saved.id+'-revision-'+(saved.revision || 0) : plan.quote_id ? 'preview-'+plan.quote_id : '';
    fragment.append(metrics,tripMapPanel(plan,{shareVersion}),textElement('p','Mileage at ' + formatMileageRate(plan.rate_per_mile) + '/mile' + (plan.rate_per_hour != null ? ' + journey time at ' + money.format(Number(plan.rate_per_hour)) + '/hour' : ' · mileage-only saved version') + (plan.has_custom_charge_units ? '. Charges follow the Charge on Unit assignments.' : plan.charging_method==='incoming_shared_finish' ? '. Each stop pays its incoming leg plus an equal share of the final leg.' : '. This saved version uses the previous outward-and-return charging rule.'),'trip-field-help'));
    if (saved) {
        fragment.append(textElement('p','Unit contacts and issue status use current records. Journey costs are from this saved trip version.','saved-stop-note'));
        fragment.append(TripStopDetails.render(TripStopDetails.models(plan,units,contacts)));
    } else {
        const timeline = textElement('ol','','trip-stops');
        const start = textElement('li','','trip-stop');
        const startText = textElement('div','','trip-stop-header');
        const startName = textElement('div');
        startName.append(textElement('strong',plan.start.name),textElement('small','START · ' + plan.start.postcode));
        startText.append(startName);
        start.append(textElement('span','0','trip-stop-index'),startText);
        if (plan.start.allocations?.length) start.append(textElement('p','Selected work at the starting point · no incoming travel charge.','trip-field-help'));
        timeline.append(start);
        plan.stops.forEach((stop,index) => {
            const row = textElement('li','','trip-stop' + (stop.final ? ' finish' : ''));
            const header = textElement('div','','trip-stop-header');
            const name = textElement('div');
            name.append(textElement('strong',stop.name),textElement('small',(stop.final ? 'FINISH · ' : 'STOP · ') + stop.postcode));
            const chargeLabel=textElement('label','','trip-leg-charge'),check=document.createElement('input');check.type='checkbox';check.checked=stop.charged!==false;check.setAttribute('aria-label','Charge leg '+(index+1)+' to '+stop.name);check.onchange=()=>{vanLegCharges.set(legChargeKey(vanRoute,index),check.checked);vanManualOrder=true;calculateVanTrip();};chargeLabel.append(check,textElement('span','Charge this leg'));
            const payer=document.createElement('select');payer.className='journey-charge-unit';payer.setAttribute('aria-label','Charge leg '+(index+1)+' on unit');payer.append(new Option(stop.final?'Share across units':'Automatic allocation',''));for(const unit of [...new Map(tripSelectedIssues().map(({unit})=>[unit.id,unit])).values()])payer.append(new Option(unitLabel(unit),String(unit.id)));payer.value=String(plan.charge_units?.[index] ?? '');payer.disabled=stop.charged===false;payer.onchange=()=>{vanLegUnits.set(legChargeKey(vanRoute,index),payer.value===''?null:Number(payer.value));vanManualOrder=true;calculateVanTrip();};
            header.append(name,chargeLabel,payer,textElement('strong',money.format((stop.total_cost_pence ?? stop.billing.total_cost_pence)/100)));
            row.append(textElement('span',String(index+1),'trip-stop-index'),header,
                textElement('p',(stop.final ? 'Final leg from ' : plan.charging_method==='incoming_shared_finish' ? 'Incoming leg from ' : 'Return trip from ') + stop.from_name + ' · ' + stop.billing.total_miles.toLocaleString('en-GB',{maximumFractionDigits:3}) + (stop.charged===false?' miles (not charged)':' chargeable miles'),'trip-stop-rule'),
                textElement('p','Road leg: ' + plan.actual.legs[index].miles.toLocaleString('en-GB',{maximumFractionDigits:1}) + ' miles · ' + tripDuration(plan.actual_legs[index].duration),'trip-field-help'),
                textElement('p','Mileage ' + money.format(stop.billing.total_cost_pence/100) + ' · Time ' + money.format((stop.time_cost_pence || 0)/100) + ' (' + TripStopDetails.duration(stop.billing_duration_seconds ?? null) + ')','trip-field-help'));
            if(plan.charging_method==='incoming_shared_finish')row.append(textElement('p',plan.charge_units?.[index]!=null ? 'This leg is charged to '+(plan.groups.find(group=>group.unit_id===plan.charge_units[index])?.name || 'the selected unit')+'.' : stop.final && stop.finish_shared_between
                ? money.format(stop.incoming_cost_pence/100)+' final leg shared equally across '+stop.finish_shared_between+' visited stops; included above.'
                : !stop.final ? 'Plus final-leg share '+money.format((stop.finish_share_cost_pence || 0)/100)+' · divided equally by stop.' : 'No middle stops: final leg charged to this destination.','trip-field-help'));
            const allocations = textElement('div','','trip-allocations');
            if (stop.allocations.length) {
                for (const allocation of stop.allocations) {
                    const item = textElement('div','','trip-allocation');
                    item.append(textElement('span','Issue #' + allocation.issue_id + (stop.allocations.length > 1 ? ' · equal unit share' : '')),textElement('strong',money.format(allocation.cost_pence/100)));
                    allocations.append(item);
                }
            } else allocations.append(textElement('div',stop.final && stop.finish_shared_between ? 'Final-leg charge allocated to the visited stops.' : 'Charged to this stop in the saved trip.','trip-field-help'));
            row.append(allocations);
            timeline.append(row);
        });
        fragment.append(timeline,textElement('p','Driving estimates: openrouteservice / OpenStreetMap contributors. Vehicle height and loaded weight are applied to the route calculations.','trip-field-help'));
    }
    if (saved?.active) {
        const reverse = textElement('div','','trip-reverse');
        const button = textElement('button','Reverse trip charges','secondary');
        button.type = 'button';
        button.addEventListener('click',() => {
            reverse.replaceChildren(textElement('p','Reverse this trip’s issue and finishing-stop charges? The trip history will remain saved.'));
            const confirm = textElement('button','Confirm reversal','contact-remove');
            const keep = textElement('button','Keep trip','secondary');
            confirm.type = keep.type = 'button';
            keep.addEventListener('click',() => renderVanPlan(plan,saved));
            confirm.addEventListener('click',async () => {
                vanSaving = true;
                el('trip-back').disabled = true;
                confirm.disabled = keep.disabled = true;
                try {
                    await tripPost('/api/maintenance/routes/'+saved.id+'/reverse',{revision:saved.revision});
                    await loadUnits();
                    await loadVanTrips(saved.id);
                    tripMessage('Trip #' + saved.id + ' reversed. Its issue charges have been removed.');
                } catch (error) { tripMessage(error.message,true); confirm.disabled = keep.disabled = false; }
                finally { vanSaving = false; el('trip-back').disabled = false; }
            });
            reverse.append(confirm,keep);
        });
        reverse.append(button);
        fragment.append(reverse);
    }
    el('trip-preview').replaceChildren(fragment);
    el('trip-export').hidden = false;
    el('trip-print').hidden = false;
    el('trip-save').hidden = Boolean(saved) || vanMode !== 'plan';
    el('trip-save').disabled = false;
}
async function tripPost(path,values,signal) {
    const response = await Api.fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values),signal});
    const result = await Api.read(response);
    if (!response.ok) throw new Error(result.error || 'Could not save this trip.');
    return result;
}
async function calculateVanTrip() {
    if (vanCalculating || vanSaving) return;
    if (!tripSelectedIssues().length) { tripMessage('Select open or postponed issues in Planned repairs.',true); return; }
    reconcileTripRoute();
    for (const picker of Object.values(tripPointPickers)) picker.close();
    vanCalculating = true;
    renderTripWork();
    vanQuote = null;
    vanRequest?.abort();
    vanRequest = new AbortController();
    const generation = ++vanGeneration;
    const controls = [...el('trip-form').elements];
    controls.forEach(control => { control.disabled = true; });
    el('trip-calculate').textContent = 'Calculating route…';
    tripEmpty('Calculating van-compatible roads and comparing the visiting order. Your existing issues are unchanged.');
    tripMessage('Calculating the route. Larger trips may take a few minutes.');
    try {
        const started = await tripPost('/api/maintenance/routes/plan',{
            issue_ids:tripSelectedIssues().map(({issue}) => issue.id),rate_per_mile:el('trip-rate').value,rate_per_hour:el('trip-hourly-rate').value,
            preference:el('trip-preference').value,start_name:el('trip-start-name').value,start_postcode:el('trip-start-postcode').value,
            start_unit_id:tripPointUnits.start?.id ?? null,
            finish_name:el('trip-finish-name').value,finish_postcode:el('trip-finish-postcode').value,finish_unit_id:tripPointUnits.finish?.id ?? null,
            route_points:vanRoute.map(({point_id,unit_id,name,postcode}) => ({point_id,unit_id,name,postcode})),optimise_order:!vanManualOrder,
            ...(vanManualOrder?{charged_legs:vanRoute.slice(1).map((point,index)=>vanLegCharges.get(legChargeKey(vanRoute,index))!==false),charge_units:vanRoute.slice(1).map((point,index)=>vanLegUnits.get(legChargeKey(vanRoute,index)) ?? null)}:{}),
            ...(vanEditingTrip ? {edit_trip_id:vanEditingTrip.id,edit_revision:vanEditingTrip.revision} : {}),
        },vanRequest.signal);
        while (generation === vanGeneration && view === 'trips' && vanMode === 'plan') {
            const response = await Api.fetch('/api/maintenance/routes/jobs/'+started.job_id,{signal:vanRequest.signal});
            const result = await Api.read(response);
            if (!response.ok) throw new Error(result.error);
            tripMessage(result.message);
            if (result.state === 'failed') throw new Error(result.message);
            if (result.state === 'ready') {
                vanQuote = result.plan;
                if (vanQuote.route_points) {
                    const selectedIds = new Set(tripSelectedIssues().map(({unit}) => unit.id));
                    vanRoute = vanQuote.route_points.map(point => ({point_id:point.point_id || makeRequestId(),unit_id:point.unit_id ?? null,name:point.name,postcode:point.postcode,work_stop:selectedIds.has(point.unit_id)}));
                    syncTripEndpointFields();
                }
                vanSaveRequest = makeRequestId();
                renderVanPlan(vanQuote);
                break;
            }
            await new Promise(resolve => setTimeout(resolve,850));
        }
    } catch (error) { if (error.name !== 'AbortError' && generation === vanGeneration) tripMessage(error.message || 'Could not calculate the route.',true); }
    finally {
        vanCalculating = false;
        controls.forEach(control => { control.disabled = false; });
        el('trip-calculate').textContent = 'Calculate best route';
        if (view === 'trips' && vanMode === 'plan') renderTripWork();
    }
}
el('trip-form').addEventListener('submit',event => { event.preventDefault(); calculateVanTrip(); });
el('trip-optimise').addEventListener('click',() => {
    if (vanCalculating || vanSaving) return;
    vanManualOrder = false;
    refreshSelectedRoute('Optimising middle stops while keeping your starting and finishing points.');
});
el('trip-save').addEventListener('click',async () => {
    if (!vanQuote || vanSaving) return;
    if (!el('trip-driver').reportValidity() || !el('trip-date').reportValidity()) return;
    vanSaving = true;
    const editingId = vanEditingTrip?.id;
    el('trip-save').disabled = el('trip-back').disabled = true;
    try {
        const result = await tripPost('/api/maintenance/routes/save',{quote_id:vanQuote.quote_id,request_id:vanSaveRequest,
            driver:el('trip-driver').value,trip_date:el('trip-date').value});
        await loadUnits();
        finishTripEditing();
        setTripMode('saved');
        await loadVanTrips(result.trip_id);
        vanQuote = null;
        tripMessage(editingId ? 'Trip #'+result.trip_id+' updated. Its previous charges have been replaced.' : 'Trip #' + result.trip_id + ' saved. Travel charges applied to the selected issues.');
    } catch (error) { tripMessage(error.message || 'Connection lost. Retry Save to check this trip safely.',true); }
    finally { vanSaving = false; el('trip-save').disabled = el('trip-back').disabled = false; }
});
async function loadVanTrips(preferredId) {
    const generation = ++vanHistoryGeneration;
    vanHistoryRequest?.abort();
    const request = new AbortController();vanHistoryRequest = request;
    el('trip-refresh').disabled = true;
    try {
        const response = await Api.fetch('/api/maintenance/routes',{signal:request.signal});
        const result = await Api.read(response);
        if (!response.ok) throw new Error(result.error || 'Could not load saved trips.');
        const records = result.trips;
        if (preferredId && !records.some(trip => trip.id === preferredId)) {
            const response = await Api.fetch('/api/maintenance/routes/'+preferredId,{signal:request.signal});
            const result = await Api.read(response);
            if (!response.ok) throw new Error(result.error);
            records.push(result.trip);
        }
        if (generation !== vanHistoryGeneration || view !== 'trips' || vanMode !== 'saved') return;
        vanTrips = records;
        el('trip-selection-note').textContent = vanTrips.length + (vanTrips.length === 1 ? ' recent journey' : ' recent journeys');
        const chosen = vanTrips.find(trip => trip.id === preferredId) || vanTrips[0];
        vanSelectedTrip = chosen?.id ?? null;
        renderVanTripList();
        if (chosen) renderVanPlan(chosen.plan,chosen);
        else tripEmpty('Saved trips and their charges will appear here after you save your first journey.');
    } finally {if(vanHistoryRequest===request){vanHistoryRequest=null;el('trip-refresh').disabled=false;}}
}
function renderVanTripList() {
    const query = el('trip-history-search').value.trim().toLocaleLowerCase();
    const tokens = query.split(/\s+/).filter(Boolean);
    const matches = vanTrips.filter(trip => {
        const haystack = [trip.id,trip.plan.driver,trip.plan.trip_date,trip.active ? 'saved' : 'reversed',trip.plan.start.name,trip.plan.start.postcode,
            ...trip.plan.stops.flatMap(stop => [stop.name,stop.postcode])].join(' ').toLocaleLowerCase();
        return tokens.every(token => haystack.includes(token));
    });
    const list = document.createDocumentFragment();
    for (const trip of matches) {
        const button = textElement('button','','trip-history-item');
        button.type = 'button';
        button.setAttribute('aria-pressed',String(trip.id === vanSelectedTrip));
        button.append(textElement('strong','Trip #' + trip.id + ' · ' + money.format(trip.plan.total_cost_pence/100)),
            textElement('small',showDate(trip.plan.trip_date) + ' · ' + trip.plan.driver + (trip.active ? '' : ' · Reversed')));
        button.addEventListener('click',() => {
            if (vanSaving) return;
            vanSelectedTrip = trip.id;
            [...el('trip-history-list').children].forEach(item => item.setAttribute('aria-pressed',String(item === button)));
            renderVanPlan(trip.plan,trip);
        });
        list.append(button);
    }
    if (!matches.length) list.append(textElement('p',vanTrips.length ? 'No trips match your search.' : 'No van trips saved yet.','trip-field-help'));
    el('trip-history-list').replaceChildren(list);
}
async function openSavedVanTrips(preferredId) {
    if (vanSaving || vanCalculating || !setMaintenanceView('trips')) return;
    finishTripEditing();
    setTripMode('saved');
    if (preferredId) el('trip-history-search').value = '';
    tripMessage('Loading saved trips…');
    try { await loadVanTrips(preferredId); if (view === 'trips' && vanMode === 'saved') tripMessage(''); }
    catch (error) { if (view === 'trips' && vanMode === 'saved') tripMessage(error.message,true); }
}
function beforeTripViewChange(next) {
    if (vanSaving) return false;
    if (next !== 'trips') {
        finishTripEditing();
        disposeTripMap();
        vanGeneration++;
        vanHistoryGeneration++;
        vanHistoryRequest?.abort();vanHistoryRequest=null;
        el('trip-refresh').disabled=false;
        vanRequest?.abort();
        for (const picker of Object.values(tripPointPickers)) picker.close();
    }
    return true;
}
function tripFormInProgress() { return vanSaving || vanCalculating || (view === 'trips' && vanMode === 'plan'); }
el('trip-back').addEventListener('click',() => setMaintenanceView('repairs'));
el('trip-cancel-edit').addEventListener('click',cancelTripEditing);
el('plan-van-trip').addEventListener('click',openVanPlanner);
el('trip-view-plan').addEventListener('click',() => { if (!vanCalculating && !vanSaving) openVanPlanner(); });
el('trip-view-saved').addEventListener('click',() => { if (!vanCalculating && !vanSaving) openSavedVanTrips(); });
el('trip-refresh').addEventListener('click',async () => {
    if (vanSaving) return;
    try { await loadVanTrips(vanSelectedTrip); tripMessage('Trips refreshed.'); }
    catch (error) { tripMessage(error.message,true); }
});
el('trip-history-search').addEventListener('input',renderVanTripList);
el('trip-print').addEventListener('click',() => {
    if (!vanPreview || vanCalculating || vanSaving) return;
    const token = makeRequestId();
    const key = 'van-trip-print:'+token;
    try {
        sessionStorage.setItem(key,JSON.stringify({plan:vanPreview,title:vanMode === 'saved' ? 'Van trip #'+vanSelectedTrip : vanEditingTrip ? 'Trip #'+vanEditingTrip.id+' · Edit preview' : 'Planned van trip',
            driver:vanMode === 'plan' ? el('trip-driver').value : vanPreview.driver,trip_date:vanMode === 'plan' ? el('trip-date').value : vanPreview.trip_date,
            stop_details:vanMode === 'saved' ? TripStopDetails.models(vanPreview,units,contacts) : null,
            reversed:vanMode === 'saved' && vanTrips.find(trip => trip.id === vanSelectedTrip)?.active === 0}));
        const preview = window.open('/trip-print#'+token,'_blank');
        if (!preview) { sessionStorage.removeItem(key); tripMessage('Allow the print preview tab to open, then choose Print full trip again.',true); }
        else setTimeout(() => sessionStorage.removeItem(key),120000);
    } catch { tripMessage('The print preview could not open. Refresh the page and try again.',true); }
});
for (const prefix of ['start','finish']) initialiseTripPointPicker(prefix);
for (const id of ['trip-start-postcode','trip-finish-postcode','trip-rate','trip-hourly-rate','trip-preference']) el(id).addEventListener('input',() => {
    if (id.includes('postcode')) routeEndpointsEdited();
    invalidateVanQuote();
});
el('trip-export').addEventListener('click',() => {
    if (!vanPreview) return;
    const plan = vanPreview;
    const rows = [plan.start,...plan.stops].flatMap((stop,index) => ((stop.allocations || []).length ? stop.allocations : [{issue_id:index === 0 ? 'Starting point' : 'Route stop',cost_pence:stop.total_cost_pence ?? stop.billing?.total_cost_pence ?? 0}]).map(allocation => [
        index,stop.name,stop.postcode,stop.from_name || stop.name,stop.from_postcode || stop.postcode,index === 0 ? 'Starting point — no incoming charge' : plan.charging_method==='incoming_shared_finish' ? stop.final && stop.finish_shared_between ? 'Final leg shared across visited stops' : stop.final ? 'Final leg' : 'Incoming leg plus equal final-leg share' : stop.final ? 'Final leg' : 'Return to previous stop',
        stop.charge_components?stop.charge_components.reduce((sum,part)=>sum+part.miles,0):stop.billing?.total_miles || 0,plan.rate_per_mile,((stop.total_cost_pence ?? stop.billing?.total_cost_pence ?? 0)/100).toFixed(2),allocation.issue_id,(allocation.cost_pence/100).toFixed(2),
        vanMode === 'plan' ? el('trip-driver').value : plan.driver,vanMode === 'plan' ? el('trip-date').value : plan.trip_date,
        (stop.assigned_mileage_cost_pence ?? stop.billing?.total_cost_pence ?? 0)/100,(stop.assigned_duration_seconds ?? stop.billing_duration_seconds) == null ? '' : (stop.assigned_duration_seconds ?? stop.billing_duration_seconds)/3600,plan.rate_per_hour || '0',(stop.assigned_time_cost_pence ?? stop.time_cost_pence ?? 0)/100,
        (stop.finish_share_cost_pence || 0)/100,(stop.finish_share_mileage_cost_pence || 0)/100,(stop.finish_share_time_cost_pence || 0)/100,
        (stop.charge_components || []).map(part=>'Leg '+(part.leg_index+1)+': '+part.from_postcode+' to '+part.to_postcode+(part.shared?' (shared)':'')).join('; '),
    ]));
    downloadCsv('van-trip.csv',['Stop','Destination','Postcode','From','From postcode','Charge basis','Billable miles','GBP per mile','Unit charge GBP','Issue','Issue share GBP','Driver','Travel date','Mileage charge GBP','Billable journey hours','GBP per hour','Journey time charge GBP','Final leg share GBP','Final leg mileage share GBP','Final leg time share GBP','Assigned legs'],rows);
});
updateTripSelection();
