const byId = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('en-GB');
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
let currentSearch;
let searchTimer;
let reportingPeriod = null;
function populatePeriodYears(deliveries=[]) {
    const current=new Date().getFullYear(),select=byId('period-year'),chosen=select.value || String(current);
    const years=[...new Set([current,current-1,current+1,Number(chosen),...deliveries.map(d=>Number(d.arrival.slice(0,4)))])].filter(y=>Number.isInteger(y)&&y>=1000&&y<=9999).sort((a,b)=>b-a);
    select.replaceChildren(...years.map(year=>{const option=document.createElement('option');option.value=String(year);option.textContent=String(year);return option;}));select.value=chosen;
}
function resetReportingPeriod(){reportingPeriod=null;populatePeriodYears();byId('period-year').value=String(new Date().getFullYear());byId('period-month').value=String(new Date().getMonth()+1).padStart(2,'0');byId('period-status').textContent='History · last 7 days';}
function summaryPeriodQuery(){const today=rangeIso(new Date()),year=reportingPeriod?.year || today.slice(0,4),month=reportingPeriod?.month || today.slice(5,7);return new URLSearchParams({summary_year:year,summary_month:year+'-'+month});}


const selected = new Set();
let historyView = location.hash === '#stock-template' ? 'stock' : 'records';
let historyRows = [];
let stockRows = [];
let shownRows = 0;
let shownStockRows = 0;
const reportColumns = [
    'Select', 'Arrival Date', 'Delivery Boxes', 'Product Model', 'Product Name', 'Colour',
    'Total QTY', 'Barcode', 'Box Number + Qty in that Box', 'Boxes Containing Product',
];

function rowKey(row) {
    return row.id + ':' + row.product_id;
}

function reportValues(row, display = false) {
    const quantity = (value) => display ? number.format(value) : value;
    const boxes = row.box_quantities.map(([box, qty]) => box + ' (' + quantity(qty) + ')');
    return [
        display ? date.format(new Date(row.arrival)) : row.arrival,
        quantity(row.boxes), row.model, row.name, row.colour,
        quantity(row.qty), row.barcode, boxes.join(', '), productBoxText(row.product_box_count),
    ];
}

function makeCsv(rows, selection) {
    return [reportColumns, ...rows.map((row) => [
        selection.has(rowKey(row)) ? 'Yes' : 'No', ...reportValues(row),
    ])]
        .map((fields) => fields.map(csvCell).join(','))
        .join('\r\n') + '\r\n';
}

function updateSelection() {
    byId('selection-status').textContent = selected.size
        ? number.format(selected.size) + ' selected · CSV includes selected matching rows'
        : 'No selection · CSV includes all matching deliveries';
    byId('clear-selection').hidden = selected.size === 0;
    for (const checkbox of byId('rows').querySelectorAll('input[data-history-key]')) checkbox.checked = selected.has(checkbox.dataset.historyKey);
    for (const checkbox of byId('stock-template-rows').querySelectorAll('input[data-stock-index]')) {
        Object.assign(checkbox, StockTemplate.selection(stockRows[Number(checkbox.dataset.stockIndex)], selected));
    }
}

byId('clear-selection').addEventListener('click', () => {
    selected.clear();
    updateSelection();
});

function historyQuery() {
    const query = new URLSearchParams({
        q: byId('name-filter').value,
        date_from: byId('date-from').value,
        date_to: byId('date-to').value,
    });
    for (const [id,param] of [['colour-filter','colours'],['status-filter','status']]) {
        for (const value of MultiFilters.values(id)) query.append(param,value);
    }
    DeliveryBoxGroups.append(query,MultiFilters.values('boxes-filter'));
    return query;
}

async function downloadHistoryCsv(view = historyView) {
    const buttons = [byId('export'), byId('export-stock')];
    if (buttons.some(button => button.disabled)) return;
    const status = byId('report-status');
    const selection = new Set(selected);
    const query = historyQuery();
    buttons.forEach(button => { button.disabled = true; });
    status.textContent = '';
    try {
        const response = await Api.fetch('/api/history?' + query);
        if (!response.ok) throw new Error();
        const { rows } = await Api.read(response);
        const report = selection.size ? rows.filter((row) => selection.has(rowKey(row))) : rows;
        const csv = view === 'stock'
            ? [['Product Name','Product Model','Colour','QTY','Boxes Containing Product'], ...StockTemplate.group(report).map(row => [row.name,row.model,row.colour,row.qty,productBoxText(row.product_box_count)])]
                .map(fields => fields.map(csvCell).join(',')).join('\r\n') + '\r\n'
            : makeCsv(report, selection);
        const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = view === 'stock' ? (selection.size ? 'selected-stock-template.csv' : 'stock-template.csv')
            : selection.size ? 'selected-delivery-products.csv' : 'delivery-history.csv';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        status.className = 'success';
        status.textContent = number.format(view === 'stock' ? StockTemplate.group(report).length : report.length) + ' rows exported.';
    } catch {
        status.className = 'error';
        status.textContent = 'Could not download the report. Try again.';
    } finally {
        buttons.forEach(button => { button.disabled = false; });
    }
}
byId('export').addEventListener('click', () => downloadHistoryCsv());
byId('export-stock').addEventListener('click', () => downloadHistoryCsv('stock'));
byId('print-stock').addEventListener('click', async()=>{
    const button=byId('print-stock'),query=historyQuery(),printSelection=new Set(selected);if(button.disabled)return;button.disabled=true;
    const status=byId('report-status');status.className='';status.textContent='Preparing stock template for printing…';
    try{
        const response=await Api.fetch('/api/history?'+query);const data=await Api.read(response);if(!response.ok)throw new Error(data.error || 'Could not load the stock template.');
        const matching=printSelection.size?data.rows.filter(row=>printSelection.has(rowKey(row))):data.rows;
        const rows=StockTemplate.group(matching);if(!rows.length){status.textContent=printSelection.size?'No selected stock matches the current filters.':'No stock matches the current filters.';return;}
        document.getElementById('stock-print-report')?.remove();
        const report=document.createElement('section');report.id='stock-print-report';
        const title=document.createElement('h1');title.textContent='Stock overview';
        const subtitle=document.createElement('p');subtitle.textContent='Delivery Count · '+rangeDisplay(query.get('date_from'))+' – '+rangeDisplay(query.get('date_to'));
        const filterNames=[];for(const [param,label] of [['q','Search'],['colours','Colour'],['boxes','Delivery boxes'],['status','Status']]){const values=query.getAll(param).filter(Boolean);if(values.length)filterNames.push(label+': '+values.join(', '));}
        if(filterNames.length)subtitle.textContent+=' · '+filterNames.join(' · ');
        const summary=document.createElement('p'),total=rows.reduce((sum,row)=>sum+row.qty,0);summary.textContent=number.format(rows.length)+' variants · '+number.format(total)+' units'+(printSelection.size?' · Selected products only':' · All filtered products');
        const table=document.createElement('table');table.className='stock-template-table';
        const header=table.createTHead().insertRow();for(const label of ['Product Name','Product Model','Colour','QTY','Boxes Containing Product']){const th=document.createElement('th');th.scope='col';th.textContent=label;header.append(th);}
        const body=table.createTBody(),spans=StockTemplate.spans(rows);
        rows.forEach((row,index)=>{const tr=body.insertRow();tr.className=spans[index].name?'stock-product-start':spans[index].model?'stock-model-start':'';
            for(const [field,className] of [['name','stock-product-name'],['model','stock-product-model']])if(spans[index][field]){const cell=tr.insertCell();cell.rowSpan=spans[index][field];cell.className=className;cell.textContent=row[field] || '—';}
            tr.insertCell().textContent=row.colour || '—';for(const value of [number.format(row.qty),productBoxText(row.product_box_count)]){const cell=tr.insertCell();cell.className='num';cell.textContent=value;}
        });
        const footer=table.createTFoot().insertRow(),label=document.createElement('th');label.colSpan=3;label.scope='row';label.textContent='Total quantity';footer.append(label);const qty=footer.insertCell();qty.className='num';qty.textContent=number.format(total);footer.insertCell();
        report.append(title,subtitle,summary,table);document.body.append(report);
        const oldTitle=document.title;const cleanup=()=>{document.body.classList.remove('printing-stock');document.title=oldTitle;report.remove();};
        window.addEventListener('afterprint',cleanup,{once:true});document.title='Stock overview';document.body.classList.add('printing-stock');
        status.className='success';status.textContent='Print preview prepared for '+number.format(rows.length)+' product variants.';
        try{window.print();}catch(error){window.removeEventListener('afterprint',cleanup);cleanup();throw error;}
    }catch(error){status.className='error';status.textContent=error.message || 'Could not prepare the stock template for printing.';}
    finally{button.disabled=false;}
});


function historyCount() {
    const stock = historyView === 'stock';
    const count = stock ? stockRows.length : historyRows.length;
    byId('load-more').hidden = (stock ? shownStockRows : shownRows) >= count;
    byId('history-status').textContent = count
        ? 'Showing ' + number.format(stock ? shownStockRows : shownRows) + ' of ' + number.format(count)
            + (stock ? ' product variants · ' + number.format(historyRows.length) + ' delivery records' : ' matching rows')
        : 'No deliveries match this search.';
}

function showStockRows() {
    const visible = stockRows.slice(0, shownStockRows);
    const spans = StockTemplate.spans(visible);
    const fragment = document.createDocumentFragment();
    visible.forEach((row, index) => {
        const tr = document.createElement('tr');
        if (spans[index].name) tr.className = 'stock-product-start';
        else if (spans[index].model) tr.className = 'stock-model-start';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.stockIndex = index;
        checkbox.setAttribute('aria-label', 'Select stock ' + [row.name,row.model,row.colour].join(', '));
        checkbox.title = 'Includes ' + row.sources.length + ' matching delivery records';
        Object.assign(checkbox, StockTemplate.selection(row, selected));
        checkbox.addEventListener('change', () => {
            for (const source of row.sources) {
                if (checkbox.checked) selected.add(source);
                else selected.delete(source);
            }
            updateSelection();
        });
        tr.insertCell().append(checkbox);
        for (const [field, className] of [['name','stock-product-name'],['model','stock-product-model']]) {
            if (!spans[index][field]) continue;
            const cell = tr.insertCell();
            cell.rowSpan = spans[index][field];
            cell.className = className;
            cell.textContent = row[field] || '—';
        }
        tr.insertCell().textContent = row.colour || '—';
        const quantity = tr.insertCell();
        quantity.className = 'num';
        quantity.textContent = number.format(row.qty);
        const boxes = tr.insertCell();
        boxes.className = 'num';
        boxes.textContent = productBoxText(row.product_box_count);
        boxes.title = row.product_box_count.issues.join('; ');
        fragment.append(tr);
    });
    byId('stock-template-rows').replaceChildren(fragment);
    byId('stock-template-total').textContent = number.format(stockRows.reduce((sum,row) => sum + row.qty, 0));
    byId('stock-template-summary').textContent = number.format(stockRows.length) + ' variants · '
        + number.format(stockRows.reduce((sum,row) => sum + row.qty, 0)) + ' units';
}

function setHistoryView(view) {
    historyView = view;
    for (const item of ['records','stock']) {
        const active = item === view;
        const tab = byId('history-' + item + '-tab');
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        byId('history-' + item + '-panel').hidden = !active;
    }
    if (view === 'stock') {
        shownStockRows = Math.min(Math.max(100,shownStockRows),stockRows.length);
        showStockRows();
    }
    historyCount();
}
for (const view of ['records','stock']) {
    const tab = byId('history-' + view + '-tab');
    tab.addEventListener('click', () => {
        setHistoryView(view);
        history.replaceState(null, '', location.pathname + location.search + (view === 'stock' ? '#stock-template' : '#delivery-history'));
    });
    tab.addEventListener('keydown', event => {
        if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 'records' : event.key === 'End' ? 'stock' : view === 'records' ? 'stock' : 'records';
        byId('history-' + next + '-tab').click();
        byId('history-' + next + '-tab').focus();
    });
}

function showMoreRows() {
        if (historyView === 'stock') {
            shownStockRows = Math.min(shownStockRows + 100, stockRows.length);
            showStockRows();
            historyCount();
            return;
        }
        const fragment = document.createDocumentFragment();
        for (const row of historyRows.slice(shownRows, shownRows + 100)) {
            const tr = document.createElement('tr');
            const selection = tr.insertCell();
            const checkbox = document.createElement('input');
            const identity = rowKey(row);
            checkbox.type = 'checkbox';
            checkbox.dataset.historyKey = identity;
            checkbox.checked = selected.has(identity);
            checkbox.setAttribute('aria-label', 'Select ' + [row.name, row.model, row.colour, row.arrival, 'delivery ' + row.id].join(', '));
            checkbox.addEventListener('change', () => {
                if (checkbox.checked) selected.add(identity);
                else selected.delete(identity);
                updateSelection();
            });
            selection.append(checkbox);
            reportValues(row, true).forEach((value, index) => {
                const cell = tr.insertCell();
                if (index === 7 && row.box_quantities.length) {
                    const list = document.createElement('ul');
                    list.className = 'box-list';
                    for (const [box, qty] of row.box_quantities) {
                        const item = document.createElement('li');
                        item.textContent = box + ' (' + number.format(qty) + ')';
                        list.append(item);
                    }
                    cell.append(list);
                } else {
                    cell.textContent = value === '' ? '—' : value;
                }
                if (index === 0) {cell.append(' ', deliveryTag(row.status));if(row.early_shipment)cell.append(' ',earlyShipmentTag());}
                if (index === 1 || index === 5 || index === 8) cell.className = 'num';
                if (index === 8) cell.title = row.product_box_count.issues.join('; ');
            });
            fragment.append(tr);
        }
        byId('rows').append(fragment);
    shownRows = Math.min(shownRows + 100, historyRows.length);
    historyCount();
}

byId('load-more').addEventListener('click', showMoreRows);
const rowObserver = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting) && !byId('load-more').hidden) showMoreRows();
});
rowObserver.observe(byId('load-more'));

async function showHistory() {
    currentSearch?.abort();
    byId('load-more').hidden = true;
    const search = new AbortController();
    currentSearch = search;
    const query = historyQuery();
    const status = byId('history-status');
    try {
        const response = await Api.fetch('/api/history?' + query, { signal: search.signal });
        const result = await Api.read(response);
        if (!response.ok) throw new Error(result.error || 'Could not load delivery history.');
        const { rows, total } = result;
        if (result.filter_options) {
            MultiFilters.setOptions('colour-filter',result.filter_options.colours);
            if(result.filter_options.box_deliveries)MultiFilters.setGroups('boxes-filter',DeliveryBoxGroups.build(result.filter_options.box_deliveries));
            else MultiFilters.setOptions('boxes-filter',result.filter_options.boxes.map(value => ({value,label:number.format(value) + ' boxes'})));
        }
        if (search.signal.aborted) return;
        historyRows = rows;
        stockRows = StockTemplate.group(rows);
        shownRows = 0;
        shownStockRows = Math.min(100,stockRows.length);
        byId('rows').replaceChildren();
        // Prepare the original view even when the template is the active tab.
        const view = historyView;
        historyView = 'records';
        showMoreRows();
        historyView = view;
        if (historyView === 'stock') showStockRows();
        historyCount();
        byId('total').textContent = number.format(total);
        status.className = '';
    } catch (error) {
        if (search.signal.aborted) return;
        byId('rows').replaceChildren();
        historyRows = [];
        stockRows = [];
        shownRows = shownStockRows = 0;
        byId('stock-template-rows').replaceChildren();
        byId('stock-template-summary').textContent = '';
        byId('stock-template-total').textContent = '—';
        byId('total').textContent = '—';
        status.textContent = error.message || 'Could not load delivery history. Refresh to try again.';
        status.className = 'error';
    }
}

byId('arrival').value = new Date().toLocaleDateString('sv-SE');
resetDateRange();
for(let month=1;month<=12;month++){const option=document.createElement('option');option.value=String(month).padStart(2,'0');option.textContent=new Date(2024,month-1,1).toLocaleDateString('en-GB',{month:'long'});byId('period-month').append(option);}
resetReportingPeriod();
byId('period-apply').addEventListener('click',()=>{
    const year=byId('period-year').value,month=byId('period-month').value;
    reportingPeriod={year,month};
    byId('date-from').value=year+'-'+(month || '01')+'-01';
    byId('date-to').value=month?year+'-'+month+'-'+new Date(Number(year),Number(month),0).getDate():year+'-12-31';
    updateDateRangeLabel();closeRange();
    byId('period-status').textContent='History · '+(month?new Date(Number(year),Number(month)-1,1).toLocaleDateString('en-GB',{month:'long',year:'numeric'}):year);
    clearTimeout(searchTimer);showHistory();showDeliverySchedule();
});

for (const id of ['name-filter']) {
    byId(id).addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(showHistory, 150);
    });
}

for (const id of ['colour-filter','boxes-filter','status-filter']) byId(id).addEventListener('change',showHistory);
document.addEventListener('arrival-range-change',()=>{byId('period-status').textContent='History · custom date range';showHistory();});

byId('clear').addEventListener('click', () => {
    byId('name-filter').value = '';
    for (const id of ['colour-filter','boxes-filter','status-filter']) MultiFilters.clear(id);
    resetDateRange();
    resetReportingPeriod();
    clearTimeout(searchTimer);
    showHistory();
    showDeliverySchedule();
});

function earlyShipmentTag(){const tag=document.createElement('span');tag.className='delivery-tag tag-early-shipment';tag.textContent='Early shipment';return tag;}

function deliveryTag(status) {
    const tag = document.createElement('span');
    tag.className = 'delivery-tag tag-' + status;
    tag.textContent = { arrived: 'Arrived', expected: 'Expected', delayed: 'Delayed' }[status];
    return tag;
}

function renderScheduleList(id, deliveries, emptyMessage) {
    const list = byId(id);
    list.replaceChildren();
    if (!deliveries.length) {
        const item = document.createElement('li');
        item.textContent = emptyMessage;
        list.append(item);
        return;
    }
    for (const delivery of deliveries) {
        const item = document.createElement('li');
        const arrival = document.createElement('time');
        arrival.dateTime = delivery.arrival;
        arrival.textContent = date.format(new Date(delivery.arrival));
        const boxes = document.createElement('strong');
        boxes.textContent = number.format(delivery.boxes) + (delivery.boxes === 1 ? ' box' : ' boxes');
        if(delivery.early_shipment)arrival.append(' ',earlyShipmentTag());
        item.append(arrival, boxes, deliveryTag(delivery.status));
        if (delivery.status !== 'arrived' && delivery.arrival <= rangeIso(new Date())) {
            const check = document.createElement('button');
            check.type = 'button';
            check.className = 'arrival-check';
            check.textContent = 'Arrived?';
            check.addEventListener('click', () => openStatusDialog(delivery));
            item.append(check);
        }
        list.append(item);
    }
}

let statusDelivery;
let savingStatus = false;
const statusDialog = byId('delivery-status-dialog');
function openStatusDialog(delivery) {
    if (savingStatus) return;
    statusDelivery = delivery;
    byId('confirm-arrived').hidden = false;
    byId('delivery-status-description').textContent = number.format(delivery.boxes)
        + ' boxes · Expected ' + date.format(new Date(delivery.arrival));
    byId('confirmed-arrival').value = rangeIso(new Date());
    byId('confirmed-arrival').max = rangeIso(new Date());
    byId('delay-date-label').hidden = true;
    byId('confirm-delayed').hidden = true;
    byId('delayed-date').value = '';
    byId('status-save-message').textContent = '';
    statusDialog.showModal();
}
byId('choose-delay').addEventListener('click', () => {
    byId('confirm-arrived').hidden = true;
    byId('delay-date-label').hidden = false;
    byId('confirm-delayed').hidden = false;
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    byId('delayed-date').min = rangeIso(tomorrow);
    byId('delayed-date').focus();
});
byId('cancel-status').addEventListener('click', () => statusDialog.close());
statusDialog.addEventListener('cancel', (event) => { if (savingStatus) event.preventDefault(); });
async function saveDeliveryStatus(status, arrival) {
    if (savingStatus) return;
    savingStatus = true;
    const controls = [...byId('delivery-status-form').elements];
    controls.forEach((control) => { control.disabled = true; });
    byId('status-save-message').textContent = 'Saving…';
    try {
        const response = await Api.fetch('/api/deliveries/' + statusDelivery.id + '/status', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({status, arrival,
                previous_status: statusDelivery.status, previous_arrival: statusDelivery.arrival}),
        });
        const result = await Api.read(response);
        if (!response.ok) throw new Error(result.error);
        statusDialog.close();
        await Promise.all([showDeliverySchedule(), showHistory()]);
    } catch (error) {
        byId('status-save-message').textContent = error.message || 'Could not save. Try again.';
    } finally {
        savingStatus = false;
        controls.forEach((control) => { control.disabled = false; });
    }
}
byId('delivery-status-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!byId('delay-date-label').hidden) {
        byId('confirm-delayed').click();
    } else {
        saveDeliveryStatus('arrived', byId('confirmed-arrival').value);
    }
});
byId('confirm-delayed').addEventListener('click', () => {
    const input = byId('delayed-date');
    if (!input.value) { input.focus(); return; }
    if (input.reportValidity()) saveDeliveryStatus('delayed', input.value);
});

function showDeliverySummary(deliveries, monthlyUnits, yearlyBoxes, yearlyUnits, yearlyDeliveries, monthlyValue, yearlyValue) {
    const today = new Date();
    const start = rangeIso(today);
    const endDate = new Date(today);
    endDate.setDate(endDate.getDate() + 6);
    const end = rangeIso(endDate);
    const period=summaryPeriodQuery(),month=period.get('summary_month'),year=period.get('summary_year');
    const monthLabel=new Date(Number(year),Number(month.slice(5))-1,1).toLocaleDateString('en-GB',{month:'long',year:'numeric'});
    for(const [id,label] of [['arrived','Arrived'],['boxes','Boxes arrived'],['units','Units arrived'],['monthly-value','Stock value']]){const card=byId('summary-'+id).parentElement;card.classList.toggle('summary-period-hidden',reportingPeriod?.month==='');card.querySelector('span').textContent=label+' · '+monthLabel;}
    for(const [id,label] of [['yearly-deliveries','Deliveries arrived'],['yearly-boxes','Boxes arrived'],['yearly-units','Units arrived'],['yearly-value','Stock value']])byId('summary-'+id).parentElement.querySelector('span').textContent=label+' · '+year;
    const pending = deliveries.filter((delivery) => delivery.status !== 'arrived');
    const monthlyArrivals = deliveries.filter((delivery) => delivery.status === 'arrived' && delivery.arrival.startsWith(month));
    const values = {
        upcoming: pending.filter((delivery) => delivery.arrival >= start && delivery.arrival <= end).length,
        overdue: pending.filter((delivery) => delivery.arrival < start).length,
        delayed: deliveries.filter((delivery) => delivery.status === 'delayed').length,
        arrived: monthlyArrivals.length,
        boxes: monthlyArrivals.reduce((total, delivery) => total + delivery.boxes, 0),
        units: monthlyUnits,
        'yearly-deliveries':yearlyDeliveries,
        'yearly-boxes':yearlyBoxes,
        'yearly-units':yearlyUnits,
    };
    for (const [name, value] of Object.entries(values)) {
        byId('summary-' + name).textContent = number.format(value);
    }
    const currency=new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP'});
    for(const [id,value] of [['monthly-value',monthlyValue],['yearly-value',yearlyValue]]){const target=byId('summary-'+id);target.textContent=value?currency.format((value.value_pence ?? value.known_value_pence ?? 0)/100):'—';let note=byId(target.id+'-note');if(!note){note=document.createElement('small');note.id=target.id+'-note';note.className='summary-value-note';target.parentElement.append(note);}note.hidden=!value?.unpriced_lines;note.textContent=value?.unpriced_lines?'Incomplete · '+number.format(value.unpriced_lines)+' lines need costs':'';target.title=value?.unpriced_lines?value.unpriced_lines+' product lines are missing wholesale and purchase costs. Known value: '+currency.format(value.known_value_pence/100):'Wholesale cost × quantity; purchase cost used when wholesale is missing · arrived deliveries only';}
    document.querySelector('.delivery-summary').setAttribute('aria-busy', 'false');
}

let scheduleRequest;
async function showDeliverySchedule() {
    scheduleRequest?.abort();
    const request = new AbortController();
    scheduleRequest = request;
    const status = byId('schedule-status');
    try {
        const response = await Api.fetch('/api/deliveries?' + summaryPeriodQuery(), { signal: request.signal });
        if (!response.ok) throw new Error();
        const { deliveries, monthly_arrived_units, yearly_arrived_boxes, yearly_arrived_units, yearly_arrived_deliveries, monthly_stock_value, yearly_stock_value } = await Api.read(response);
        if (request.signal.aborted) return;
        populatePeriodYears(deliveries);
        showDeliverySummary(deliveries, monthly_arrived_units, yearly_arrived_boxes, yearly_arrived_units, yearly_arrived_deliveries, monthly_stock_value, yearly_stock_value);
        const arrived = deliveries.filter((delivery) => delivery.status === 'arrived').slice(0, 8);
        const expected = deliveries.filter((delivery) => delivery.status !== 'arrived')
            .sort((a, b) => a.arrival.localeCompare(b.arrival) || a.id - b.id).slice(0, 8);
        renderScheduleList('arrived-deliveries', arrived, 'No arrivals recorded.');
        renderScheduleList('expected-deliveries', expected, 'No upcoming deliveries recorded.');
        status.textContent = '';
    } catch {
        if (!request.signal.aborted) {
            status.textContent = 'Could not refresh the summary and schedule. Retrying automatically.';
            for (const name of ['upcoming', 'overdue', 'delayed', 'arrived', 'boxes', 'units','yearly-deliveries','yearly-boxes','yearly-units','monthly-value','yearly-value']) {
                byId('summary-' + name).textContent = '—';
            }
            document.querySelector('.delivery-summary').setAttribute('aria-busy', 'false');
        }
    }
}

function showDuplicateDelivery(matches){return new Promise(resolve=>{let dialog=byId('duplicate-delivery-dialog');if(!dialog){dialog=document.createElement('dialog');dialog.id='duplicate-delivery-dialog';dialog.setAttribute('aria-labelledby','duplicate-delivery-title');document.body.append(dialog);}dialog.replaceChildren();const title=document.createElement('h2');title.id='duplicate-delivery-title';title.textContent='Delivery already exists';const message=document.createElement('p');message.textContent='This spreadsheet contains the same products, models, colours and total quantities as an existing delivery. If this is a separate new delivery, choose Upload anyway to save another record.';const list=document.createElement('ul');for(const match of matches.slice(0,10)){const row=document.createElement('li');row.textContent='Delivery #'+match.id+' · '+date.format(new Date(match.arrival))+' · '+number.format(match.boxes)+' boxes';list.append(row);}const actions=document.createElement('div');actions.className='duplicate-delivery-actions';const close=document.createElement('button');close.type='button';close.className='secondary';close.textContent='Cancel';close.onclick=()=>dialog.close();const upload=document.createElement('button');upload.type='button';upload.textContent='Upload anyway';upload.onclick=()=>{resolve(true);dialog.close();};dialog.onclose=()=>resolve(false);actions.append(close,upload);dialog.append(title,message,list,actions);dialog.showModal();});}

byId('upload').addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = byId('workbook').files[0];
    const button = byId('save');
    if (!file || button.disabled) return;
    if (file.size === 0 || file.size > 100 * 1024 * 1024) {
        byId('upload-status').className = 'error';
        byId('upload-status').textContent = 'Choose a non-empty workbook up to 100 MB.';
        return;
    }
    const query = new URLSearchParams({
        arrival: byId('arrival').value,
        boxes: byId('boxes').value,
        extension: file.name.slice(file.name.lastIndexOf('.')),
    });
    const fields = [button, byId('workbook'), byId('arrival'), byId('boxes')];
    fields.forEach((field) => { field.disabled = true; });
    const status = byId('upload-status');
    status.className = '';
    status.textContent = 'Saving delivery…';
    try {
        let result;
        for(;;){
            const response=await Api.fetch('/api/deliveries?'+query,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
            result=await Api.read(response);
            if(!response.ok)throw new Error(result.error);
            if(!result.duplicate)break;
            status.className='error';status.textContent='Matching delivery found. Review it before saving another delivery.';
            if(!await showDuplicateDelivery(result.matches || [])){status.textContent='Upload cancelled. No duplicate was saved.';return;}
            query.set('allow_duplicate','1');status.className='';status.textContent='Saving as a new delivery…';
        }
        byId('workbook').value = '';
        byId('boxes').value = '';
        status.className = 'success';
        status.textContent = 'Delivery saved. ' + number.format(result.qty) + ' units across '
            + number.format(result.items) + (result.items === 1 ? ' product line.' : ' product lines.')+(result.delivery?.early_shipment?' Marked as Early shipment.':'');
        await Promise.all([showHistory(), showDeliverySchedule()]);
    } catch (error) {
        status.className = 'error';
        status.textContent = error instanceof TypeError
            ? 'Connection lost. Check delivery history before uploading again.'
            : error.message;
    } finally {
        fields.forEach((field) => { field.disabled = false; });
    }
});

setHistoryView(historyView);
showHistory();
showDeliverySchedule();
setInterval(() => {
    if (!document.hidden) showDeliverySchedule();
}, 30_000);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) showDeliverySchedule();
});
