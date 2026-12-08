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

function tripSelectedIssues() {
    return units.flatMap(unit => unit.issues.filter(issue => selectedIssues.has(issue.id) && issue.status !== 'solved').map(issue => ({unit,issue})));
}
function updateTripSelection() {
    const count = tripSelectedIssues().length;
    el('plan-van-trip').hidden = view !== 'repairs' || count < 2;
    el('plan-van-trip').textContent = 'Plan van trip · ' + count + ' issues';
    el('saved-van-trips').hidden = view !== 'repairs';
}
function tripMessage(text,error = false) {
    el('trip-message').textContent = text;
    el('trip-message').className = error ? 'error' : '';
}
function setTripMode(mode) {
    vanMode = mode;
    el('trip-controls').hidden = mode !== 'plan';
    el('trip-history').hidden = mode !== 'saved';
    el('trip-view-plan').setAttribute('aria-pressed',String(mode === 'plan'));
    el('trip-view-saved').setAttribute('aria-pressed',String(mode === 'saved'));
    el('trip-save').hidden = mode !== 'plan' || !vanQuote;
    el('trip-footer-note').textContent = mode === 'plan' ? 'Charges are applied only when you save the reviewed trip.' : 'Saved charges stay linked to their issues. Reversals preserve the trip history.';
}
function tripEmpty(message = 'Select at least two issues in Planned repairs, choose your start and finish, then calculate the route.') {
    const empty = textElement('div','','trip-placeholder');
    empty.append(textElement('span','↗','trip-placeholder-mark'),textElement('h3','Your route starts here'),textElement('p',message));
    el('trip-preview').replaceChildren(empty);
    el('trip-export').hidden = true;
    el('trip-save').hidden = true;
    vanPreview = null;
}
function initialiseTripForm() {
    const entries = tripSelectedIssues();
    const chosenUnits = [...new Map(entries.map(({unit}) => [unit.id,unit])).values()];
    const base = travelSettings.base_postcode || 'TW5 9PR';
    el('trip-start-name').value = 'Heston warehouse';
    el('trip-finish-name').value = 'Heston warehouse';
    el('trip-start-postcode').value = base;
    el('trip-finish-postcode').value = base;
    el('trip-start-postcode').readOnly = el('trip-finish-postcode').readOnly = false;
    el('trip-date').value = todayIso();
    el('trip-rate').value = travelSettings.rate_per_mile || '0.50';
    el('trip-preference').value = 'shortest';
    el('trip-selection-note').textContent = entries.length + ' selected issues · ' + chosenUnits.length + ' units';
    el('trip-work-summary').textContent = 'Selected work · ' + entries.length + ' issues';
    el('trip-unit-options').replaceChildren(...chosenUnits.map(unit => new Option(unitLabel(unit))));
    el('trip-driver-options').replaceChildren(...contacts.filter(contact => contact.active).map(contact => new Option(contact.name)));
    const list = document.createDocumentFragment();
    for (const unit of chosenUnits) {
        const item = textElement('li');
        item.append(textElement('strong',unitLabel(unit)),textElement('small',(unit.details['Post code'] || 'Postcode not added') + ' · ' + entries.filter(entry => entry.unit.id === unit.id).length + ' issues'));
        list.append(item);
    }
    el('trip-work-list').replaceChildren(list);
}
function openVanPlanner() {
    if (vanSaving) return;
    vanQuote = null;
    vanSaveRequest = makeRequestId();
    initialiseTripForm();
    setTripMode('plan');
    tripEmpty();
    tripMessage('');
    if (!el('van-trip-dialog').open) el('van-trip-dialog').showModal();
}
function invalidateVanQuote() {
    if (vanCalculating || vanSaving) return;
    if (vanQuote) {
        vanQuote = null;
        tripEmpty('Journey details changed. Calculate the route again to review updated charges.');
        tripMessage('Calculate again to update the route and charges.');
    }
}
function tripPointChanged(prefix) {
    const name = el('trip-' + prefix + '-name').value.trim();
    const selected = tripSelectedIssues().find(({unit}) => unitLabel(unit) === name)?.unit;
    if (selected) el('trip-' + prefix + '-postcode').value = selected.details['Post code'] || '';
    el('trip-' + prefix + '-postcode').readOnly = Boolean(selected);
    invalidateVanQuote();
}
function tripDuration(seconds) {
    const minutes = Math.round(seconds/60);
    return (minutes >= 60 ? Math.floor(minutes/60) + 'h ' : '') + minutes%60 + 'm';
}
function renderVanPlan(plan,saved = null) {
    vanPreview = plan;
    const fragment = document.createDocumentFragment();
    const heading = textElement('div','','trip-plan-heading');
    const text = textElement('div');
    text.append(textElement('h3',saved ? 'Trip #' + saved.id : 'Recommended journey'),textElement('p',
        (plan.preference === 'shortest' ? 'Shortest-distance routing' : 'Fastest-journey routing') + ' · ' + plan.vehicle.height_m + ' m van · ' + (plan.vehicle.loaded_weight_kg/1000).toLocaleString('en-GB') + ' tonnes'));
    heading.append(text,textElement('span',saved ? (saved.active ? 'Saved' : 'Reversed') : (plan.exact_order ? 'Best stop order' : 'Optimised stop order'),'trip-plan-badge' + (saved && !saved.active ? ' reversed' : '')));
    fragment.append(heading);
    if (saved) fragment.append(textElement('p',showDate(plan.trip_date) + ' · Driver: ' + plan.driver,'issue-meta'));
    if (saved && !saved.active) fragment.append(textElement('p','This trip’s charges have been reversed. The original journey and amounts are retained below.','trip-charge-note'));
    const metrics = textElement('div','','trip-metrics');
    for (const [label,value] of [['Road miles',plan.actual.total_miles.toLocaleString('en-GB',{maximumFractionDigits:1})],['Driving time',tripDuration(plan.duration_seconds)],['Chargeable miles',plan.billable_miles.toLocaleString('en-GB',{maximumFractionDigits:1})],[saved && !saved.active ? 'Original charges' : 'Total charges',money.format(plan.total_cost_pence/100)]]) {
        const cell = textElement('div');
        cell.append(textElement('span',label),textElement('strong',value));
        metrics.append(cell);
    }
    fragment.append(metrics,textElement('p','Charges at ' + formatMileageRate(plan.rate_per_mile) + '/mile. Actual journey mileage at this rate: ' + money.format(plan.actual.total_cost_pence/100) + '. The stop charges below follow the agreed return-trip rule.','trip-field-help'));
    const timeline = textElement('ol','','trip-stops');
    const start = textElement('li','','trip-stop');
    const startText = textElement('div','','trip-stop-header');
    const startName = textElement('div');
    startName.append(textElement('strong',plan.start.name),textElement('small','START · ' + plan.start.postcode));
    startText.append(startName);
    start.append(textElement('span','0','trip-stop-index'),startText);
    timeline.append(start);
    plan.stops.forEach((stop,index) => {
        const row = textElement('li','','trip-stop' + (stop.final ? ' finish' : ''));
        const header = textElement('div','','trip-stop-header');
        const name = textElement('div');
        name.append(textElement('strong',stop.name),textElement('small',(stop.final ? 'FINISH · ' : 'STOP · ') + stop.postcode));
        header.append(name,textElement('strong',money.format(stop.billing.total_cost_pence/100)));
        row.append(textElement('span',String(index+1),'trip-stop-index'),header,
            textElement('p',(stop.final ? 'Final leg from ' : 'Return trip from ') + stop.from_name + ' · ' + stop.billing.total_miles.toLocaleString('en-GB',{maximumFractionDigits:3}) + ' chargeable miles','trip-stop-rule'),
            textElement('p','Road leg: ' + plan.actual.legs[index].miles.toLocaleString('en-GB',{maximumFractionDigits:1}) + ' miles · ' + tripDuration(plan.actual_legs[index].duration),'trip-field-help'));
        const allocations = textElement('div','','trip-allocations');
        if (stop.allocations.length) {
            for (const allocation of stop.allocations) {
                const item = textElement('div','','trip-allocation');
                item.append(textElement('span','Issue #' + allocation.issue_id + (stop.allocations.length > 1 ? ' · equal unit share' : '')),textElement('strong',money.format(allocation.cost_pence/100)));
                allocations.append(item);
            }
        } else allocations.append(textElement('div','Charged to this finishing stop in the saved trip.','trip-field-help'));
        row.append(allocations);
        timeline.append(row);
    });
    fragment.append(timeline,textElement('p','Driving estimates: openrouteservice / OpenStreetMap contributors. Vehicle height and loaded weight are applied to the route calculations.','trip-field-help'));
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
                el('trip-close').disabled = true;
                confirm.disabled = keep.disabled = true;
                try {
                    await tripPost('/api/maintenance/routes/'+saved.id+'/reverse',{revision:saved.revision});
                    await loadUnits();
                    await loadVanTrips(saved.id);
                    tripMessage('Trip #' + saved.id + ' reversed. Its issue charges have been removed.');
                } catch (error) { tripMessage(error.message,true); confirm.disabled = keep.disabled = false; }
                finally { vanSaving = false; el('trip-close').disabled = false; }
            });
            reverse.append(confirm,keep);
        });
        reverse.append(button);
        fragment.append(reverse);
    }
    el('trip-preview').replaceChildren(fragment);
    el('trip-export').hidden = false;
    el('trip-save').hidden = Boolean(saved) || vanMode !== 'plan';
    el('trip-save').disabled = false;
}
async function tripPost(path,values,signal) {
    const response = await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values),signal});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not save this trip.');
    return result;
}
el('trip-form').addEventListener('submit',async event => {
    event.preventDefault();
    if (vanCalculating || vanSaving) return;
    if (tripSelectedIssues().length < 2) { tripMessage('Select at least two open or postponed issues in Planned repairs.',true); return; }
    vanCalculating = true;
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
        const finishUnit = tripSelectedIssues().find(({unit}) => unitLabel(unit) === el('trip-finish-name').value.trim())?.unit;
        const started = await tripPost('/api/maintenance/routes/plan',{
            issue_ids:tripSelectedIssues().map(({issue}) => issue.id),rate_per_mile:el('trip-rate').value,
            preference:el('trip-preference').value,start_name:el('trip-start-name').value,start_postcode:el('trip-start-postcode').value,
            finish_name:el('trip-finish-name').value,finish_postcode:el('trip-finish-postcode').value,finish_unit_id:finishUnit?.id ?? null,
        },vanRequest.signal);
        while (generation === vanGeneration && el('van-trip-dialog').open) {
            const response = await fetch('/api/maintenance/routes/jobs/'+started.job_id,{signal:vanRequest.signal});
            const result = await response.json();
            if (!response.ok) throw new Error(result.error);
            tripMessage(result.message);
            if (result.state === 'failed') throw new Error(result.message);
            if (result.state === 'ready') {
                vanQuote = result.plan;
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
    }
});
el('trip-save').addEventListener('click',async () => {
    if (!vanQuote || vanSaving) return;
    if (!el('trip-driver').reportValidity() || !el('trip-date').reportValidity()) return;
    vanSaving = true;
    el('trip-save').disabled = el('trip-close').disabled = true;
    try {
        const result = await tripPost('/api/maintenance/routes/save',{quote_id:vanQuote.quote_id,request_id:vanSaveRequest,
            driver:el('trip-driver').value,trip_date:el('trip-date').value});
        await loadUnits();
        setTripMode('saved');
        await loadVanTrips(result.trip_id);
        vanQuote = null;
        tripMessage('Trip #' + result.trip_id + ' saved. Charges applied to the selected issues and finishing stop.');
    } catch (error) { tripMessage(error.message || 'Connection lost. Retry Save to check this trip safely.',true); }
    finally { vanSaving = false; el('trip-save').disabled = el('trip-close').disabled = false; }
});
async function loadVanTrips(preferredId) {
    const response = await fetch('/api/maintenance/routes');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load saved trips.');
    vanTrips = result.trips;
    if (preferredId && !vanTrips.some(trip => trip.id === preferredId)) {
        const response = await fetch('/api/maintenance/routes/'+preferredId);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        vanTrips.push(result.trip);
    }
    el('trip-selection-note').textContent = vanTrips.length + (vanTrips.length === 1 ? ' recent journey' : ' recent journeys');
    const chosen = vanTrips.find(trip => trip.id === preferredId) || vanTrips[0];
    const list = document.createDocumentFragment();
    for (const trip of vanTrips) {
        const button = textElement('button','','trip-history-item');
        button.type = 'button';
        button.setAttribute('aria-pressed',String(trip.id === chosen?.id));
        button.append(textElement('strong','Trip #' + trip.id + ' · ' + money.format(trip.plan.total_cost_pence/100)),
            textElement('small',showDate(trip.plan.trip_date) + ' · ' + trip.plan.driver + (trip.active ? '' : ' · Reversed')));
        button.addEventListener('click',() => {
            [...el('trip-history-list').children].forEach(item => item.setAttribute('aria-pressed',String(item === button)));
            renderVanPlan(trip.plan,trip);
        });
        list.append(button);
    }
    if (!vanTrips.length) list.append(textElement('p','No van trips saved yet.','trip-field-help'));
    el('trip-history-list').replaceChildren(list);
    if (chosen) renderVanPlan(chosen.plan,chosen);
    else tripEmpty('Saved trips and their charges will appear here after you save your first journey.');
}
async function openSavedVanTrips(preferredId) {
    if (vanSaving) return;
    setTripMode('saved');
    tripMessage('Loading saved trips…');
    if (!el('van-trip-dialog').open) el('van-trip-dialog').showModal();
    try { await loadVanTrips(preferredId); tripMessage(''); }
    catch (error) { tripMessage(error.message,true); }
}
function closeVanPlanner() {
    if (vanSaving) return;
    vanGeneration++;
    vanRequest?.abort();
    el('van-trip-dialog').close();
}
el('trip-close').addEventListener('click',closeVanPlanner);
el('van-trip-dialog').addEventListener('cancel',event => {
    if (vanSaving) event.preventDefault();
    else { vanGeneration++; vanRequest?.abort(); }
});
el('plan-van-trip').addEventListener('click',openVanPlanner);
el('saved-van-trips').addEventListener('click',() => openSavedVanTrips());
el('trip-view-plan').addEventListener('click',() => { if (!vanCalculating && !vanSaving) openVanPlanner(); });
el('trip-view-saved').addEventListener('click',() => { if (!vanCalculating && !vanSaving) openSavedVanTrips(); });
for (const prefix of ['start','finish']) el('trip-'+prefix+'-name').addEventListener('input',() => tripPointChanged(prefix));
for (const id of ['trip-start-postcode','trip-finish-postcode','trip-rate','trip-preference']) el(id).addEventListener('input',invalidateVanQuote);
el('trip-export').addEventListener('click',() => {
    if (!vanPreview) return;
    const plan = vanPreview;
    const rows = plan.stops.flatMap((stop,index) => (stop.allocations.length ? stop.allocations : [{issue_id:'Finishing stop',cost_pence:stop.billing.total_cost_pence}]).map(allocation => [
        index+1,stop.name,stop.postcode,stop.from_name,stop.from_postcode,stop.final ? 'Final leg' : 'Return to previous stop',
        stop.billing.total_miles,plan.rate_per_mile,(stop.billing.total_cost_pence/100).toFixed(2),allocation.issue_id,(allocation.cost_pence/100).toFixed(2),
        plan.driver || el('trip-driver').value,plan.trip_date || el('trip-date').value,
    ]));
    downloadCsv('van-trip.csv',['Stop','Destination','Postcode','From','From postcode','Charge basis','Billable miles','GBP per mile','Unit charge GBP','Issue','Issue share GBP','Driver','Travel date'],rows);
});
updateTripSelection();
