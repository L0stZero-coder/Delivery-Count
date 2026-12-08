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
const tripPointUnits = {start:null,finish:null};
const tripPointPickers = {};

function tripSelectedIssues() {
    return units.flatMap(unit => unit.issues.filter(issue => selectedIssues.has(issue.id) && issue.status !== 'solved').map(issue => ({unit,issue})));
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
    el('trip-footer-note').textContent = mode === 'plan' ? 'Charges are applied only when you save the reviewed trip.' : 'Saved charges stay linked to their issues. Reversals preserve the trip history.';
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
function renderTripWork() {
    const entries = tripSelectedIssues();
    const chosenUnits = [...new Map(entries.map(({unit}) => [unit.id,unit])).values()];
    const routeStops = !vanCalculating && vanQuote ? vanQuote.stops : [];
    if (routeStops.length) chosenUnits.sort((a,b) => routeStops.findIndex(stop => stop.unit_id === a.id)-routeStops.findIndex(stop => stop.unit_id === b.id));
    el('trip-selection-note').textContent = entries.length + ' selected '+(entries.length === 1 ? 'issue' : 'issues')+' · ' + chosenUnits.length + (chosenUnits.length === 1 ? ' unit' : ' units');
    el('trip-work-summary').textContent = 'Selected work · ' + entries.length + (entries.length === 1 ? ' issue' : ' issues');
    const list = document.createDocumentFragment();
    for (const unit of chosenUnits) {
        const item = textElement('li');
        const heading = textElement('div','','trip-work-heading');
        const stopIndex = routeStops.findIndex(stop => stop.unit_id === unit.id);
        if (stopIndex >= 0) heading.append(textElement('span','Stop '+(stopIndex+1)+(routeStops[stopIndex].final ? ' · Finish (F)' : ''),'trip-work-stop'));
        heading.append(textElement('strong',unitLabel(unit)));
        item.append(heading,textElement('small',unit.details['Post code'] || 'Postcode not added'));
        for (const {issue} of entries.filter(entry => entry.unit.id === unit.id)) {
            const row = textElement('div','','trip-work-issue');
            const description = textElement('span','Issue #'+issue.id+' · '+issue.description);
            const remove = textElement('button','Remove','secondary trip-work-remove');
            remove.type = 'button';
            remove.disabled = vanCalculating || vanSaving;
            remove.setAttribute('aria-label','Remove issue '+issue.id+' from trip');
            remove.addEventListener('click',() => removeTripWork(issue.id));
            row.append(description,remove);
            item.append(row);
        }
        list.append(item);
    }
    if (!entries.length) list.append(textElement('li','No selected work. Choose issues in Planned repairs.','trip-field-help'));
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
    const base = travelSettings.base_postcode || 'TW5 9PR';
    tripPointUnits.start = tripPointUnits.finish = null;
    el('trip-start-name').value = 'Heston warehouse';
    el('trip-finish-name').value = 'Heston warehouse';
    el('trip-start-postcode').value = base;
    el('trip-finish-postcode').value = base;
    el('trip-start-postcode').readOnly = el('trip-finish-postcode').readOnly = false;
    el('trip-date').value = todayIso();
    el('trip-rate').value = travelSettings.rate_per_mile || '0.50';
    el('trip-preference').value = 'shortest';
    el('trip-driver-options').replaceChildren(...contacts.filter(contact => contact.active).map(contact => new Option(contact.name)));
    renderTripWork();
    for (const picker of Object.values(tripPointPickers)) picker.reset();
}
function openVanPlanner() {
    if (vanSaving || vanCalculating) return;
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
    fragment.append(metrics,tripMapPanel(plan),textElement('p','Charges at ' + formatMileageRate(plan.rate_per_mile) + '/mile. Actual journey mileage at this rate: ' + money.format(plan.actual.total_cost_pence/100) + '. The stop charges below follow the agreed return-trip rule.','trip-field-help'));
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
    const response = await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values),signal});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not save this trip.');
    return result;
}
async function calculateVanTrip() {
    if (vanCalculating || vanSaving) return;
    if (!tripSelectedIssues().length) { tripMessage('Select open or postponed issues in Planned repairs.',true); return; }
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
            issue_ids:tripSelectedIssues().map(({issue}) => issue.id),rate_per_mile:el('trip-rate').value,
            preference:el('trip-preference').value,start_name:el('trip-start-name').value,start_postcode:el('trip-start-postcode').value,
            start_unit_id:tripPointUnits.start?.id ?? null,
            finish_name:el('trip-finish-name').value,finish_postcode:el('trip-finish-postcode').value,finish_unit_id:tripPointUnits.finish?.id ?? null,
        },vanRequest.signal);
        while (generation === vanGeneration && view === 'trips' && vanMode === 'plan') {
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
        renderTripWork();
    }
}
el('trip-form').addEventListener('submit',event => { event.preventDefault(); calculateVanTrip(); });
el('trip-save').addEventListener('click',async () => {
    if (!vanQuote || vanSaving) return;
    if (!el('trip-driver').reportValidity() || !el('trip-date').reportValidity()) return;
    vanSaving = true;
    el('trip-save').disabled = el('trip-back').disabled = true;
    try {
        const result = await tripPost('/api/maintenance/routes/save',{quote_id:vanQuote.quote_id,request_id:vanSaveRequest,
            driver:el('trip-driver').value,trip_date:el('trip-date').value});
        await loadUnits();
        setTripMode('saved');
        await loadVanTrips(result.trip_id);
        vanQuote = null;
        tripMessage('Trip #' + result.trip_id + ' saved. Charges applied to the selected issues and finishing stop.');
    } catch (error) { tripMessage(error.message || 'Connection lost. Retry Save to check this trip safely.',true); }
    finally { vanSaving = false; el('trip-save').disabled = el('trip-back').disabled = false; }
});
async function loadVanTrips(preferredId) {
    const generation = ++vanHistoryGeneration;
    const response = await fetch('/api/maintenance/routes');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load saved trips.');
    const records = result.trips;
    if (preferredId && !records.some(trip => trip.id === preferredId)) {
        const response = await fetch('/api/maintenance/routes/'+preferredId);
        const result = await response.json();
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
    setTripMode('saved');
    if (preferredId) el('trip-history-search').value = '';
    tripMessage('Loading saved trips…');
    try { await loadVanTrips(preferredId); if (view === 'trips' && vanMode === 'saved') tripMessage(''); }
    catch (error) { if (view === 'trips' && vanMode === 'saved') tripMessage(error.message,true); }
}
function beforeTripViewChange(next) {
    if (vanSaving) return false;
    if (next !== 'trips') {
        disposeTripMap();
        vanGeneration++;
        vanHistoryGeneration++;
        vanRequest?.abort();
        for (const picker of Object.values(tripPointPickers)) picker.close();
    }
    return true;
}
function tripFormInProgress() { return vanSaving || vanCalculating || (view === 'trips' && vanMode === 'plan'); }
el('trip-back').addEventListener('click',() => setMaintenanceView('repairs'));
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
        sessionStorage.setItem(key,JSON.stringify({plan:vanPreview,title:vanMode === 'saved' ? 'Van trip #'+vanSelectedTrip : 'Planned van trip',
            driver:vanPreview.driver || el('trip-driver').value,trip_date:vanPreview.trip_date || el('trip-date').value,
            reversed:vanMode === 'saved' && vanTrips.find(trip => trip.id === vanSelectedTrip)?.active === 0}));
        const preview = window.open('/trip-print#'+token,'_blank');
        if (!preview) { sessionStorage.removeItem(key); tripMessage('Allow the print preview tab to open, then choose Print full trip again.',true); }
        else setTimeout(() => sessionStorage.removeItem(key),120000);
    } catch { tripMessage('The print preview could not open. Refresh the page and try again.',true); }
});
for (const prefix of ['start','finish']) initialiseTripPointPicker(prefix);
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
