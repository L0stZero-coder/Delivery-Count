/* A separate paper layout keeps the full route independent of the planner's map zoom. */
function textElement(tag,text,className) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
}
const printMoney = new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'});
const printStatus = document.getElementById('print-status');
const printButton = document.getElementById('print-trip');
document.getElementById('close-print').addEventListener('click',() => window.close());
printButton.addEventListener('click',() => window.print());
try {
    const token = location.hash.slice(1);
    if (!/^[a-f0-9-]{36}$/i.test(token)) throw new Error('Open this preview using Print full trip in Van trips.');
    const key = 'van-trip-print:'+token;
    const raw = sessionStorage.getItem(key);
    if (!raw) throw new Error('This preview has expired. Open Print full trip again from Van trips.');
    const snapshot = JSON.parse(raw);
    sessionStorage.removeItem(key);
    window.opener = null;
    const plan = snapshot.plan;
    document.title = snapshot.title+' · Route';
    const sheet = document.getElementById('print-sheet');
    sheet.append(textElement('p','DELIVERY COUNT · FLEET OPERATIONS','print-eyebrow'),textElement('h1',snapshot.title));
    const date = snapshot.trip_date ? new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(snapshot.trip_date)) : 'Not set';
    sheet.append(textElement('p','Travel date: '+date+' · Driver: '+(snapshot.driver || 'Not set')+' · '+(plan.preference === 'shortest' ? 'Shortest distance' : 'Fastest journey'),'print-meta'));
    if (snapshot.reversed) sheet.append(textElement('p','REVERSED TRIP — original journey and charges shown for reference.','print-warning'));
    const metrics = textElement('div','','print-metrics');
    for (const [label,value] of [['Road miles',plan.actual.total_miles.toLocaleString('en-GB')],['Driving time',Math.floor(plan.duration_seconds/3600)+'h '+Math.round(plan.duration_seconds%3600/60)+'m'],['Rate per mile',printMoney.format(Number(plan.rate_per_mile))],['Total charges',printMoney.format(plan.total_cost_pence/100)]]) {
        const item = textElement('div');
        item.append(textElement('span',label),textElement('strong',value));
        metrics.append(item);
    }
    sheet.append(metrics);
    if(plan.has_custom_charge_units)sheet.append(textElement('p','Journey charges follow the saved Charge on Unit assignments. Each unit’s assigned total is shared between its selected issues.','print-note'));
    else if(plan.charging_method==='incoming_shared_finish')sheet.append(textElement('p','Each visited stop pays for its incoming leg. The final leg to the finishing point is split equally across visited stops, then each stop’s total is shared between its selected issues.','print-note'));
    let ready = false;
    const timeout = setTimeout(() => {
        if (ready) return;
        printStatus.textContent = 'Map tiles are taking longer to load. You can print now or wait for the background map.';
        printButton.disabled = false;
    },12000);
    const map = tripMapPanel(plan,{printMode:true,onReady:available => {
        ready = true;
        clearTimeout(timeout);
        printButton.disabled = false;
        printStatus.textContent = available ? 'Ready to print. The entire trip route and stop list are included. Use landscape A4.' : 'The map is unavailable for this trip. You can print the complete stop list and charges.';
    }});
    map.classList.add('trip-print-map');
    sheet.append(map,textElement('h2','Trip stops & selected work'));
    const table = document.createElement('table');
    const head = document.createElement('thead'), headRow = document.createElement('tr');
    for (const label of ['Stop','Unit / destination','Postcode','Selected work','Travel charge']) headRow.append(textElement('th',label));
    head.append(headRow);
    const body = document.createElement('tbody');
    const stops = [plan.start,...plan.stops];
    stops.forEach((stop,index) => {
        const row = document.createElement('tr');
        const issueIds = new Set((stop.allocations || []).map(part => part.issue_id));
        const issues = plan.groups.flatMap(group => group.issues).filter(issue => issueIds.has(issue.id));
        row.append(textElement('td',index === 0 ? 'S' : index === stops.length-1 ? 'F' : String(index)),
            textElement('td',stop.name),textElement('td',stop.postcode),
            textElement('td',issues.length ? issues.map(issue => 'Issue #'+issue.id+' · '+issue.description).join('\n\n') : index === 0 ? 'Starting point' : index === stops.length-1 ? 'Finishing stop' : 'Route stop'),
            textElement('td',index ? printMoney.format((stop.total_cost_pence ?? stop.billing.total_cost_pence)/100) : '—'));
        body.append(row);
    });
    table.append(head,body);
    if (snapshot.stop_details) sheet.append(TripStopDetails.render(snapshot.stop_details));
    else sheet.append(table);
    sheet.append(textElement('p','Van: '+plan.vehicle.height_m+' m high · '+plan.vehicle.loaded_weight_kg.toLocaleString('en-GB')+' kg loaded. Chargeable mileage: '+plan.billable_miles.toLocaleString('en-GB')+' miles. Driving times are estimates and exclude time spent repairing units.','print-note'));
} catch (error) {
    printStatus.textContent = error.message || 'The trip preview could not be prepared. Open it again from Van trips.';
}
