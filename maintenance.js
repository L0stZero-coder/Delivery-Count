const el = (id) => document.getElementById(id);
const states = {open: 'Open', postponed: 'Postponed', solved: 'Resolved'};
const dateFormat = new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium', timeZone: 'UTC'});
const showDate = (value) => value ? dateFormat.format(new Date(value)) : 'Not set';
let units = [];
let contacts = [];
let issueAssignees = [];
let assigneeMatches = [];
let assigneeIndex = -1;
const contactRoles = {manager:'Manager',gm:'General Manager',maintenance:'Maintenance'};
const personKey = name => name.trim().replace(/\s+/g,' ').toLocaleLowerCase();
const assigneeNames = issue => issue?.assignees || (issue?.assigned_to ? [issue.assigned_to] : []);
let editingContact = null;
let contactUnitSelection = new Set();
let savingContact = false;
let contactStatusTarget = null;
let savingContactStatus = false;
let photoUploads = 0;
let editing;
let saving = false;
let travelSettings = {};
let travelQuote = null;
let calculatingTravel = false;
let travelTimer;
let travelRequest;
let routeRevision = 0;
let unitRequest;
let unitsSnapshot;
let snapshotDay;
let refreshing = false;
let view = 'repairs';
let repairFocus = new Set();
let repairOrder = 'priority';
let resolvedOrder = 'recent';
let unitFocus = new Set();
let unitOrder = 'number';
let matchedUnits = [];
let matchedIssues = [];
let editingUnit;
let unitFields = [];
let newUnitRequest;
const expandedUnits = new Set();
const expandedRepairs = new Set();
const expandedResolved = new Set();
let pickerMatches = [];
let pickerIndex = -1;
const selectedUnits = new Set();
const selectedIssues = new Set();
const money = new Intl.NumberFormat('en-GB', {style:'currency', currency:'GBP'});
const todayIso = () => new Date().toLocaleDateString('sv-SE');
const legacyUnitIssueFields = new Set(['Issue', 'Who can do it', 'When', 'postponded']);
const unitInformation = (unit) => [...Object.entries(unit.details).filter(([name]) => !legacyUnitIssueFields.has(name) && name!=='Unit status'),['Unit status',unit.unit_status==='closed'?'Closed':'Open']];
const priorities = {low:'Low', medium:'Medium', high:'High', urgent:'Urgent'};

function textElement(tag, text, className) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
}

function updateDateFields() {
    const solved = el('issue-status').value === 'solved';
    el('solved-label').hidden = !solved;
    el('issue-solved').required = solved;
    el('issue-planned').required = el('issue-status').value === 'postponed';
    if (solved && !el('issue-solved').value) el('issue-solved').value = new Date().toLocaleDateString('sv-SE');
}

function openIssue(unit = null, issue = null, recordKind = null) {
    if (saving) return;
    window.InvoiceReader?.reset();
    editing = {unit, issue, requestId: makeRequestId()};
    el('issue-title').textContent = issue ? 'Update issue' : 'Record an issue';
    el('issue-unit').textContent = issue ? unitLabel(unit) : 'Choose a unit to record an issue.';
    el('issue-unit-search').value = unit ? unitLabel(unit) : '';
    el('issue-unit-search').readOnly = Boolean(issue);
    el('issue-unit-search').setCustomValidity('');
    updateIssueUnitLocation(unit);
    el('issue-add-unit').disabled = Boolean(issue);
    el('issue-add-unit').title = issue ? 'The unit for an existing issue cannot be changed.' : 'Add a unit without losing this issue draft';
    closeUnitPicker();
    el('issue-priority').value = issue?.priority || 'medium';
    el('issue-contractor').value = issue?.contractor || '';
    el('issue-contact').value = issue?.contractor_contact || '';
    el('issue-instructions').value = issue?.instructions || '';
    el('issue-raised').value = issue?.raised_date || issue?.created_at?.slice(0,10) || todayIso();
    el('issue-parts-vat').value=((issue?.parts_vat_rate_bp || 0)/100).toFixed(2);
    el('issue-parts-list').replaceChildren();
    for (const part of issue?.parts || []) addPartRow(part);
    if (!issue?.parts?.length) addPartRow();
    clearTimeout(travelTimer);
    travelRequest?.abort();
    routeRevision++;
    calculatingTravel = false;
    el('calculate-travel').disabled = false;
    travelQuote = hasSavedRouteCharges() || issue?.travel?.billing_method==='saved_route' ? null : issue?.travel || null;
    el('include-travel').checked = hasSavedRouteCharges() ? issue?.travel?.billing_method!=='saved_route' || issue.travel.enabled : Boolean(travelQuote);
    el('travel-driver').value = travelQuote?.driver || '';
    el('travel-date').value = travelQuote?.trip_date || todayIso();
    el('travel-rate').value = travelQuote?.rate_per_mile ?? travelSettings.rate_per_mile ?? '0.50';
    const base = travelSettings.base_postcode || 'TW5 9PR';
    const route = travelQuote?.postcodes || [travelQuote?.from_postcode || base,travelQuote?.to_postcode || unit?.details['Post code'] || '',travelQuote?.from_postcode || base];
    el('travel-start').value = route[0];
    el('travel-end').value = route.at(-1);
    el('travel-stops').replaceChildren();
    for (const code of route.slice(1,-1)) addTravelStop(code);
    el('travel-message').textContent = '';
    updateTravelState();
    renderTravelBreakdown();
    el('invoice-files').value = '';
    el('invoice-attachments').replaceChildren();
    el('issue-cost').value = issue?.cost_pence == null ? '' : (issue.cost_pence / 100).toFixed(2);
    el('issue-files').value = '';
    el('issue-attachments').replaceChildren();
    for (const file of issue?.attachments || []) {
        const li = document.createElement('li');
        const link = textElement('a', file.name + ' · ' + file.kind);
        link.href = '/api/maintenance/attachments/' + file.id;
        li.append(link);
        el(file.kind === 'invoice' ? 'invoice-attachments' : 'issue-attachments').append(li);
    }
    el('issue-description').value = numberIssueLines(issue?.description || '');
    el('issue-route-charge-note').hidden = !issue?.route_charges?.length;
    el('issue-route-charge-note').textContent = issue?.route_charges?.length ? 'Saved van trip charges: ' + money.format(issue.route_cost_pence/100) + '. These are included in the final total and managed in Van trips.' : '';
    updateFinalCost();
    issueAssignees = assigneeEntries(issue);
    el('issue-assignee').value = '';
    el('assignee-picker-message').textContent = '';
    renderAssigneeTags();
    closeAssigneePicker();
    el('issue-status').value = issue?.status || 'open';
    el('issue-planned').value = issue?.planned_date || '';
    el('issue-solved').value = issue?.solved_date || '';
    el('issue-solved').max = new Date().toLocaleDateString('sv-SE');
    el('issue-message').textContent = '';
    updateDateFields();
    el('issue-dialog').showModal();
    window.UnitRecords?.opened(issue,recordKind);
    window.MultiIssue?.opened(unit,issue);
    window.UnitRecords?.refresh();
}

// getRandomValues works when the tracker is opened over local-network HTTP.
function makeRequestId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function renderUnits() {
    window.UnitAdmin?.updateAccess();
    const search = el('unit-search').value.trim().toLocaleLowerCase();
    const statuses = MultiFilters.values('issue-filter');
    const prioritiesSelected = MultiFilters.values('priority-filter').map(value => value.toLowerCase());
    const assigneesSelected = MultiFilters.values('assignee-filter');
    const managers = MultiFilters.values('manager-filter');
    const generalManagers = MultiFilters.values('gm-filter');
    const from = el('planned-from').value;
    const to = el('planned-to').value;
    if (from && to && from > to) {
        el('page-message').textContent = 'Planned from must be on or before Planned to.';
        return;
    }
    el('page-message').textContent = '';
    const issueFilter = statuses.length || prioritiesSelected.length || assigneesSelected.length || from || to;
    matchedIssues = [];
    matchedUnits = units.filter((unit) => {
        if ((managers.length && !managers.includes(unit.details.Manager)) || (generalManagers.length && !generalManagers.includes(unit.details.GM))) return false;
        const unitText = unitInformation(unit).map(([,value]) => value).join(' ').toLocaleLowerCase();
        const issues = unit.issues.filter((issue) => {
            const text = [unitText, issue.description, issue.assigned_to, issue.contractor, issue.instructions, issue.parts_used].join(' ').toLocaleLowerCase();
            return (!search || text.includes(search)) && (!statuses.length || statuses.includes(issue.status))
                && (!prioritiesSelected.length || prioritiesSelected.includes(issue.priority)) && (!assigneesSelected.length || assigneeNames(issue).some(name => assigneesSelected.includes(name)))
                && (!from || issue.planned_date >= from) && (!to || (issue.planned_date && issue.planned_date <= to));
        });
        const matches = issues.length || (!issueFilter && (!search || unitText.includes(search)));
        if (matches) matchedIssues.push(...issues.map((issue) => ({unit, issue})));
        return matches;
    });
    const directoryMatches = matchedUnits;
    for (const focus of ['all','attention','clear']) {
        el('unit-focus-' + focus).textContent = directoryMatches.filter(unit => matchesUnitFocus(unit,focus)).length;
    }
    if (view === 'units') {
        matchedUnits = matchedUnits.filter(unit => matchesUnitFocus(unit));
        const ids = new Set(matchedUnits.map(unit => unit.id));
        matchedIssues = matchedIssues.filter(({unit}) => ids.has(unit.id));
    }
    const unitSortField = {number:'Units number',name:'Unit name',town:'Town / City'}[unitOrder];
    const matches = [...matchedUnits].sort((a,b) => (a.details[unitSortField] || '').localeCompare(b.details[unitSortField] || '', 'en', {numeric:true})
        || a.details['Units number'].localeCompare(b.details['Units number'],'en',{numeric:true}));
    if (view === 'units') matchedUnits = matches;
    el('unit-directory-count').textContent = matches.length + ' of ' + units.length + ' units';
    const allIssues = units.flatMap((unit) => unit.issues);
    for (const statusName of ['open', 'postponed', 'solved']) {
        el('count-' + statusName).textContent = allIssues.filter((issue) => issue.status === statusName).length;
    }
    el('count-overdue').textContent = allIssues.filter(isOverdue).length;
    const openSections = new Map();
    for (const row of el('unit-rows').querySelectorAll('.unit-detail-row')) {
        openSections.set(row.id, [...row.querySelectorAll('details')].map((section) => section.open));
    }
    const fragment = document.createDocumentFragment();
    for (const unit of matches) {
        const row = document.createElement('tr');
        const select = row.insertCell();
        select.append(selectionBox(selectedUnits, unit.id, 'Select unit ' + unit.details['Units number']));
        row.className = 'unit-directory-row';
        for (const field of ['Units number', 'Unit name', 'Kiosk type', 'Town / City', 'Post code', 'Manager', 'GM']) {
            const cell = row.insertCell();
            if (field === 'Units number') cell.append(textElement('span',unit.details[field] || '—','unit-number-label'));
            else if (field === 'Unit name') {
                cell.append(textElement('strong',unit.details[field] || 'Unnamed unit','unit-directory-name'));
                cell.append(unitStatusTag(unit,'unit-status-mobile'));
                cell.append(textElement('span',[unit.details['Units number'],unit.details['Town / City'],unit.details['Post code']].filter(Boolean).join(' · '),'unit-mobile-meta'));
            } else if (['Manager','GM'].includes(field)) {
                const staff = textElement('div','','unit-staff-contact');
                staff.append(textElement('span',unit.details[field] || '—','unit-staff-name'));
                const contact = findUnitContact(field,unit.details[field]);
                if (contact?.phone) {
                    const phone = phoneLink(contact.phone,'unit-phone-tag');
                    phone.setAttribute('aria-label','Call ' + contact.name + ' on ' + contact.phone);
                    staff.append(phone);
                }
                cell.append(staff);
            } else cell.textContent = unit.details[field] || '—';
        }
        const unresolved = unit.issues.filter((issue) => issue.status !== 'solved').length;
        if (unresolved) row.classList.add('unit-needs-attention');
        if (expandedUnits.has(unit.id)) row.classList.add('unit-row-expanded');
        const issueCell = row.insertCell();
        issueCell.append(textElement('span',unresolved ? unresolved + ' unresolved' : 'All clear','unit-state ' + (unresolved ? 'unit-state-attention' : 'unit-state-clear')));
        issueCell.append(textElement('span',unit.issues.length + ' recorded','unit-issue-total'));
        const statusCell=row.insertCell();statusCell.className='unit-status-cell';statusCell.append(unitStatusTag(unit));
        const toggle = textElement('button', expandedUnits.has(unit.id) ? 'Hide details' : 'View details', 'secondary unit-toggle');
        if (unresolved) {
            toggle.classList.add('has-unresolved');
            toggle.title = unresolved + ' unresolved ' + (unresolved === 1 ? 'issue' : 'issues');
        }
        toggle.type = 'button';
        toggle.setAttribute('aria-label', 'View details for unit ' + unit.details['Units number']);
        toggle.setAttribute('aria-expanded', String(expandedUnits.has(unit.id)));
        toggle.setAttribute('aria-controls', 'unit-detail-' + unit.id);
        const unitActions=row.insertCell();unitActions.className='unit-directory-actions';unitActions.append(toggle);if(window.UnitAdmin?.admin())unitActions.append(UnitAdmin.deleteButton(unit));
        const detailRow = document.createElement('tr');
        detailRow.id = 'unit-detail-' + unit.id;
        detailRow.hidden = !expandedUnits.has(unit.id);
        detailRow.className = 'unit-detail-row';
        const detailCell = detailRow.insertCell();
        detailCell.colSpan = 11;
        const card = textElement('div', '', 'unit-expanded');
        detailCell.append(card);
        toggle.addEventListener('click', () => {
            const open = detailRow.hidden;
            detailRow.hidden = !open;
            if (open) expandedUnits.add(unit.id);
            else expandedUnits.delete(unit.id);
            toggle.textContent = open ? 'Hide details' : 'View details';
            toggle.setAttribute('aria-expanded', String(open));
            row.classList.toggle('unit-row-expanded',open);
        });
        const details = document.createElement('details');
        details.className = 'unit-information-panel';
        details.open = openSections.get(detailRow.id)?.[0] ?? true;
        details.append(textElement('summary', 'Unit information'));
        details.append(unitPhotoPanel(unit));
        const information = unitInformation(unit);
        const sections = [
            ['People & ownership',['Unit in-charge','Manager','GM','TG/PRTNR']],
            ['Location',['Address line 1','Town / City','County','Post code','Country']],
            ['Unit details',information.map(([name]) => name).filter(name => !['Unit in-charge','Manager','GM','TG/PRTNR','Address line 1','Town / City','County','Post code','Country'].includes(name))],
        ];
        for (const [title,names] of sections) {
            const entries = information.filter(([name]) => names.includes(name));
            if (!entries.length) continue;
            const section = textElement('section','','unit-information-group');
            section.append(textElement('h3',title));
            const fields = textElement('dl','','unit-data');
            for (const [name,value] of entries) {
                const pair = textElement('div','','unit-information-field');
                const field = textElement('dd',value || '—');
                if (name === 'Virtual view link' && /^https?:\/\//i.test(value)) {
                    const link = textElement('a','Open virtual view');
                    link.href = value;
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer';
                    field.replaceChildren(link);
                }
                pair.append(textElement('dt',name),field);
                if (['Manager','GM'].includes(name)) {
                    const contact = findUnitContact(name,value);
                    if (contact?.phone) field.append(phoneLink(contact.phone,'unit-contact-phone'));
                }
                fields.append(pair);
            }
            section.append(fields);
            details.append(section);
        }
        const editUnit = textElement('button', 'Edit unit information', 'secondary issue-edit');
        editUnit.addEventListener('click', () => openUnit(unit));
        const print = textElement('button', 'Print unit history', 'secondary issue-edit');
        print.addEventListener('click', () => printUnit(unit));
        const profileHeader = textElement('div','','unit-profile-header');
        const profileIdentity = textElement('div');
        profileIdentity.append(textElement('span','UNIT PROFILE','unit-profile-eyebrow'));
        profileIdentity.append(textElement('h3',unit.details['Unit name'] || unit.details['Units number']),unitStatusTag(unit));
        const profileActions = textElement('div','','unit-profile-actions');
        profileActions.append(editUnit,print);
        profileHeader.append(profileIdentity,profileActions);
        card.append(profileHeader);
        card.append(details);
        const history = document.createElement('details');
        history.className = 'unit-history-panel';
        history.append(textElement('summary', 'Issue history · ' + unit.issues.length + ' recorded · ' + unresolved + ' unresolved'));
        history.open = openSections.get(detailRow.id)?.[1] ?? unit.issues.length > 0;
        const list = textElement('ul', '', 'unit-issues');
        for (const {issue} of matchedIssues.filter((entry) => entry.unit.id === unit.id)) {
            const item = document.createElement('li');
            const heading = textElement('div','','unit-history-heading');
            heading.append(selectionBox(selectedIssues, issue.id, 'Select issue ' + issue.id));
            heading.append(textElement('span',(issue.operation ? UnitOperations.titles[issue.operation.type]+' #' : 'Issue #') + issue.id,'repair-reference'));
            heading.append(textElement('span', states[issue.status], 'delivery-tag tag-' + issue.status));
            heading.append(textElement('span', priorities[issue.priority], 'delivery-tag priority-' + issue.priority));
            if (isOverdue(issue)) heading.append(textElement('span', 'Overdue', 'delivery-tag tag-delayed'));
            const edit = textElement('button', 'Update issue' , 'secondary issue-edit');
            edit.type = 'button';
            edit.addEventListener('click', () => openIssue(unit, issue));
            heading.append(edit);
            item.append(heading,textElement('p', issue.description,'unit-history-description'));
            if (issue.instructions) {
                const instructions = textElement('div','','repair-instructions');
                instructions.append(textElement('strong', 'Instructions', 'issue-meta'), textElement('p', issue.instructions));
                item.append(instructions);
            }
            const metadata = textElement('dl','','repair-info');
            for (const [name,value] of [['Raised',showDate(issue.raised_date || issue.created_at)],['Planned',showDate(issue.planned_date)],
                [issue.status === 'solved' ? 'Resolved' : 'Status',issue.status === 'solved' ? showDate(issue.solved_date) : states[issue.status]],['Assigned to',issue.assigned_to || 'Unassigned']]) {
                const field = textElement('div','','repair-info-field');
                field.append(textElement('dt',name),name === 'Assigned to' ? assigneeTags(issue) : textElement('dd',value));
                metadata.append(field);
            }
            item.append(metadata);
            if (issueTravel(issue)) item.append(travelDetails(issueTravel(issue)));
            for (const charge of issue.route_charges || []) item.append(routeChargeDetails(charge,issue.travel?.billing_method!=='saved_route' || issue.travel.enabled));
            if (issue.operation || issue.contractor || issue.contractor_contact || issue.cost_pence != null || issue.parts_used || issue.parts_cost_pence != null || issue.travel) {
                item.append(textElement('div', [issue.contractor, issue.contractor_contact,
                    issueCostText(issue)].filter(Boolean).join(' · '), 'issue-meta'));
            }
            for (const file of issue.attachments) {
                const link = textElement('a', file.name + ' (' + file.kind + ')', 'attachment-link');
                link.href = '/api/maintenance/attachments/' + file.id;
                item.append(link);
            }
            list.append(item);
        }
        history.append(list);
        if (!unit.issues.length) history.append(textElement('p', 'No issues recorded.', 'issue-meta'));
        card.append(history);
        fragment.append(row, detailRow);
    }
    if (!matches.length) {
        const empty = document.createElement('tr');
        const cell = empty.insertCell();
        cell.colSpan = 11;
        cell.textContent = 'No units match these filters.';
        fragment.append(empty);
    }
    el('unit-rows').replaceChildren(fragment);
    const visibleIssues = issuesInCurrentView();
    const visibleCount = view === 'units' ? matches.length : new Set(visibleIssues.map(({unit}) => unit.id)).size;
    el('unit-count').textContent = visibleCount + ' of ' + units.length + ' units · ' + visibleIssues.length + ' matching issues';
    el('units').hidden = view !== 'units';
    el('repairs').hidden = view !== 'repairs';
    el('repair-workspace').hidden = view !== 'repairs';
    el('resolved').hidden = view !== 'resolved';
    el('contacts').hidden = view !== 'contacts';
    el('van-trips').hidden = view !== 'trips';
    el('maintenance-unit-filters').hidden = ['contacts','trips'].includes(view);
    el('maintenance-report-actions').hidden = ['contacts','trips'].includes(view);
    renderRepairs(false);
    renderRepairs(true);
    renderIssueSchedule();
    renderContacts();
    updateSelection();
}

async function loadUnits(auto = false) {
    unitRequest?.abort();
    const request = new AbortController();
    unitRequest = request;
    const response = await Api.fetch('/api/maintenance', {signal:request.signal});
    const result = await Api.read(response);
    if (request.signal.aborted) return;
    if (!response.ok) throw new Error(result.error || 'Could not load units.');
    if (auto && formInProgress()) return;
    const snapshot = JSON.stringify(result);
    const today = todayIso();
    if (auto && snapshot === unitsSnapshot && today === snapshotDay) return;
    unitsSnapshot = snapshot;
    snapshotDay = today;
    units = result.units;
    contacts = result.contacts || [];
    window.UnitRecords?.setTypes(result.kiosk_types || []);
    unitFields = result.unit_fields;
    travelSettings = result.travel_settings || {};
    el('add-unit').disabled = false;
    el('record-issue').disabled = false;
    populateFilters();
    renderUnits();
    el('page-message').textContent = '';
}

function issuePayload() {
    return {
            operation: window.UnitRecords?.payload() ?? null,
            priority: el('issue-priority').value,
            cost: el('issue-cost').value,
            contractor: el('issue-contractor').value,
            contractor_contact: el('issue-contact').value,
            invoice_reference: editing.issue?.invoice_reference || '',
            instructions: el('issue-instructions').value,
            raised_date: el('issue-raised').value,
            parts: readPartRows(),
            parts_vat_rate: el('issue-parts-vat').value,
            travel: readTravel(),
            description: window.UnitRecords?.kind() ? UnitOperations.titles[UnitRecords.kind()] : numberIssueLines(el('issue-description').value).replace(/(?:\n\d+\.\s*)+$/, '').trim(),
            assigned_to: issueAssignees.map(person => person.name).join('; '),
            assignees: issueAssignees.map(person => person.name),
            assignee_contact_ids: issueAssignees.map(person => person.contact_id),
            status: el('issue-status').value,
            planned_date: el('issue-planned').value,
            solved_date: el('issue-solved').value,
            request_id: editing.requestId,
            revision: editing.issue?.revision,
        };
}

el('unit-search').addEventListener('input', renderUnits);
el('issue-filter').addEventListener('change', renderUnits);
el('issue-status').addEventListener('change', updateDateFields);
el('issue-cancel').addEventListener('click', () => el('issue-dialog').close());
el('issue-dialog').addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
el('issue-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    if (window.MultiIssue?.hasMultiple()) { await window.MultiIssue.save(); return; }
    if (!addAssignee()) return;
    if (!editing.unit) {
        el('issue-unit-search').setCustomValidity('Choose a unit from the dropdown.');
        el('issue-unit-search').reportValidity();
        return;
    }
    if (calculatingTravel || (el('include-travel').checked && !travelQuote && !hasSavedRouteCharges())) {
        el('issue-message').textContent = 'Wait for the route calculation, or complete all postcodes and recalculate before saving.';
        return;
    }
    const pendingFiles = [...el('issue-files').files, ...el('invoice-files').files];
    if (pendingFiles.some((file) => !file.size || file.size > 100 * 1024 * 1024)) {
        el('issue-message').textContent = 'Choose non-empty files up to 100 MB each.';
        return;
    }
    saving = true;
    const controls = [...el('issue-form').elements];
    controls.forEach((control) => { control.disabled = true; });
    el('issue-message').textContent = 'Saving…';
    try {
        const body = issuePayload();
        const path = '/api/maintenance/units/' + editing.unit.id + '/issues' + (editing.issue ? '/' + editing.issue.id : '');
        const response = await Api.fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
        const result = await Api.read(response);
        if (!response.ok) throw new Error(result.error || 'Could not save issue.');
        editing.issue = {...body, id: result.issue_id, revision: editing.issue ? editing.issue.revision + 1 : 0};
        const uploads = [
            ...[...el('issue-files').files].map((file) => ({file,kind:el('attachment-kind').value})),
            ...[...el('invoice-files').files].map((file) => ({file,kind:'invoice'})),
        ];
        for (const {file,kind} of uploads) {
            const query = new URLSearchParams({name:file.name, kind});
            const upload = await Api.fetch('/api/maintenance/issues/' + result.issue_id + '/attachments?' + query, {
                method:'POST', headers:{'Content-Type':'application/octet-stream'}, body:file,
            });
            const uploaded = await Api.read(upload);
            if (!upload.ok) throw new Error('Issue saved. Attachment failed: ' + uploaded.error + ' Retry Save issue.');
        }
        el('issue-dialog').close();
        try { await loadUnits(); } catch { el('page-message').textContent = 'Issue saved. Refresh to load the updated history.'; }
    } catch (error) {
        el('issue-message').textContent = error.message || 'Connection lost. Try saving again.';
    } finally {
        saving = false;
        controls.forEach((control) => { control.disabled = false; });
    }
});

function isOverdue(issue) {
    return issue.status !== 'solved' && issue.planned_date && issue.planned_date < todayIso();
}

function selectionBox(selection, id, label) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'maintenance-select';
    input.checked = selection.has(id);
    if (selection === selectedIssues) input.dataset.issueSelection = String(id);
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => {
        if (input.checked) selection.add(id);
        else selection.delete(id);
        updateSelection();
    });
    return input;
}

function updateSelection() {
    for (const input of document.querySelectorAll('input[data-issue-selection]')) input.checked = selectedIssues.has(Number(input.dataset.issueSelection));
    for (const input of document.querySelectorAll('input[data-repair-unit]')) {
        const unit = units.find(unit => unit.id === Number(input.dataset.repairUnit));
        if (unit) syncRepairUnitSelection(input,unit);
    }
    el('clear-selected').hidden = !selectedUnits.size && !selectedIssues.size;
    el('export-units').textContent = selectedUnits.size ? 'Export ' + selectedUnits.size + ' units CSV' : 'Export matching units CSV';
    el('export-issues').textContent = selectedIssues.size ? 'Export ' + selectedIssues.size + ' issues CSV' : 'Export matching issues CSV';
    if (typeof updateTripSelection === 'function') updateTripSelection();
}

function syncRepairUnitSelection(input,unit) {
    const pending = unit.issues.filter(issue => ['open','postponed'].includes(issue.status));
    const count = pending.filter(issue => selectedIssues.has(issue.id)).length;
    input.checked = pending.length > 0 && count === pending.length;
    input.indeterminate = count > 0 && count < pending.length;
}

function repairUnitSelection(unit) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'maintenance-select repair-unit-select';
    input.dataset.repairUnit = String(unit.id);
    input.setAttribute('aria-label','Select all planned issues for '+unitLabel(unit));
    input.title = 'Select all open and postponed issues for this unit, including issues hidden by filters.';
    syncRepairUnitSelection(input,unit);
    input.addEventListener('click',event => event.stopPropagation());
    input.addEventListener('keydown',event => { if ([' ','Enter'].includes(event.key)) event.stopPropagation(); });
    input.addEventListener('change',() => {
        for (const issue of unit.issues.filter(issue => ['open','postponed'].includes(issue.status))) {
            if (input.checked) selectedIssues.add(issue.id);
            else selectedIssues.delete(issue.id);
        }
        updateSelection();
    });
    return input;
}

function populateFilters() {
    for (const [id, values] of [
        ['assignee-filter', units.flatMap((unit) => unit.issues.flatMap(assigneeNames))],
        ['manager-filter', units.map((unit) => unit.details.Manager)],
        ['gm-filter', units.map((unit) => unit.details.GM)],
    ]) {
        MultiFilters.setOptions(id,[...new Set(values.filter(Boolean))].sort((a,b) => a.localeCompare(b)));
    }
}

function issuesInCurrentView() {
    return matchedIssues.filter(({issue}) => view === 'units' ||
        (view === 'repairs' ? issue.status !== 'solved' && matchesRepairType(issue) && matchesRepairFocus(issue) : issue.status === 'solved'));
}

function matchesRepairType(issue) {
    const selected = MultiFilters.values('repair-type-filter');
    return !selected.length || selected.includes(issue.operation?.type || 'issue');
}

function matchesRepairFocus(issue, focus = repairFocus) {
    if (focus instanceof Set) return !focus.size || [...focus].some(value => matchesRepairFocus(issue,value));
    if (focus === 'due') return issue.planned_date && issue.planned_date <= todayIso();
    if (focus === 'priority') return ['high','urgent'].includes(issue.priority);
    if (focus === 'unplanned') return !issue.planned_date;
    return true;
}

function matchesUnitFocus(unit, focus = unitFocus) {
    if (focus instanceof Set) return !focus.size || [...focus].some(value => matchesUnitFocus(unit,value));
    const unresolved = unit.issues.some(issue => issue.status !== 'solved');
    return focus === 'attention' ? unresolved : focus === 'clear' ? !unresolved : true;
}

for (const button of document.querySelectorAll('[data-unit-focus]')) {
    button.addEventListener('click', () => {
        const value = button.dataset.unitFocus;
        if (value === 'all') unitFocus.clear();
        else if (unitFocus.has(value)) unitFocus.delete(value);
        else unitFocus.add(value);
        for (const item of document.querySelectorAll('[data-unit-focus]')) item.setAttribute('aria-pressed',String(item.dataset.unitFocus === 'all' ? !unitFocus.size : unitFocus.has(item.dataset.unitFocus)));
        renderUnits();
    });
}
el('unit-directory-sort').addEventListener('change', () => { unitOrder = el('unit-directory-sort').value; renderUnits(); });
el('resolved-sort').addEventListener('change', () => { resolvedOrder = el('resolved-sort').value; renderUnits(); });

function repairPriority(issue) { return ({urgent:0,high:1,medium:2,low:3})[issue.priority] ?? 2; }
function repairAttention(issue) {
    if (isOverdue(issue)) return 0;
    if (issue.planned_date === todayIso()) return 1;
    if (issue.priority === 'urgent') return 2;
    if (issue.priority === 'high') return 3;
    return issue.planned_date ? 4 : 5;
}

for (const button of document.querySelectorAll('[data-repair-focus]')) {
    button.addEventListener('click', () => {
        const value = button.dataset.repairFocus;
        if (value === 'all') repairFocus.clear();
        else if (repairFocus.has(value)) repairFocus.delete(value);
        else repairFocus.add(value);
        for (const item of document.querySelectorAll('[data-repair-focus]')) item.setAttribute('aria-pressed',String(item.dataset.repairFocus === 'all' ? !repairFocus.size : repairFocus.has(item.dataset.repairFocus)));
        renderUnits();
    });
}
el('repair-sort').addEventListener('change', () => { repairOrder = el('repair-sort').value; renderUnits(); });

function plannedUnitInformation(unit) {
    const panel = textElement('section','','repair-unit-context');
    panel.setAttribute('aria-label','Unit address and contacts');
    const fields = textElement('dl','','repair-unit-context-fields');
    const location = textElement('div','','repair-unit-context-address');
    const address = textElement('address');
    const addressParts = ['Address line 1','Town / City','County','Post code','Country']
        .map(field => (unit.details[field] || '').trim()).filter(Boolean);
    address.textContent = addressParts.filter((part,index) => addressParts.findIndex(value => value.toLocaleLowerCase() === part.toLocaleLowerCase()) === index).join(', ') || 'Address not added';
    const addressValue = textElement('dd');
    addressValue.append(address);
    location.append(textElement('dt','Full address'),addressValue);
    fields.append(location);
    for (const [field,title] of [['Manager','Manager'],['GM','General Manager']]) {
        const item = textElement('div');
        const value = textElement('dd','','repair-unit-context-person');
        const name = unit.details[field];
        value.append(textElement('span',name || 'Not assigned','repair-unit-contact-name'));
        const contact = findUnitContact(field,name);
        if (contact?.phone) value.append(phoneLink(contact.phone,'unit-phone-tag'));
        else if (name) value.append(textElement('span','Phone not added','issue-meta'));
        item.append(textElement('dt',title),value);
        fields.append(item);
    }
    panel.append(fields);
    return panel;
}

function renderRepairs(resolved) {
    const expanded = resolved ? expandedResolved : expandedRepairs;
    const groups = new Map();
    for (const {unit, issue} of matchedIssues) {
        if ((issue.status === 'solved') !== resolved) continue;
        if (!resolved && (!matchesRepairType(issue) || !matchesRepairFocus(issue))) continue;
        if (!groups.has(unit.id)) groups.set(unit.id, {unit, issues: []});
        groups.get(unit.id).issues.push(issue);
    }
    const nameOrder = (a,b) => (a.unit.details['Unit name'] || a.unit.details['Units number']).localeCompare(
        b.unit.details['Unit name'] || b.unit.details['Units number'], 'en', {numeric:true});
    const nextDate = group => group.issues.map(issue => issue.planned_date || '9999').sort()[0];
    const latestResolution = group => group.issues.map(issue => issue.solved_date || '').sort().at(-1) || '';
    const sorted = [...groups.values()].sort((a,b) => {
        if (resolved) return (resolvedOrder === 'recent' ? latestResolution(b).localeCompare(latestResolution(a)) : 0) || nameOrder(a,b);
        if (repairOrder === 'unit') return nameOrder(a,b);
        if (repairOrder === 'priority') {const rank=Math.min(...a.issues.map(repairPriority))-Math.min(...b.issues.map(repairPriority));if(rank)return rank;}
        if (repairOrder === 'attention') {
            const attention = Math.min(...a.issues.map(repairAttention)) - Math.min(...b.issues.map(repairAttention));
            if (attention) return attention;
        }
        return nextDate(a).localeCompare(nextDate(b)) || nameOrder(a,b);
    });
    if (!resolved) {
        const pending = matchedIssues.filter(({issue}) => issue.status !== 'solved' && matchesRepairType(issue));
        for (const focus of ['all','due','priority','unplanned']) {
            el('repair-focus-' + focus).textContent = pending.filter(({issue}) => matchesRepairFocus(issue,focus)).length;
        }
        const count = sorted.reduce((total,group) => total + group.issues.length,0);
        el('repair-queue-count').textContent = sorted.length + (sorted.length === 1 ? ' unit' : ' units') + ' · ' + count + (count === 1 ? ' issue' : ' issues');
    } else {
        const count = sorted.reduce((total,group) => total + group.issues.length,0);
        const latest = sorted.map(latestResolution).sort().at(-1);
        el('resolved-queue-count').textContent = sorted.length + (sorted.length === 1 ? ' unit' : ' units') + ' · ' + count + (count === 1 ? ' resolved issue' : ' resolved issues');
        el('resolved-issue-count').textContent = count;
        el('resolved-unit-count').textContent = sorted.length;
        el('resolved-latest-date').textContent = latest ? showDate(latest) : 'Not set';
    }
    const fragment = document.createDocumentFragment();
    for (const {unit, issues} of sorted) {
        const group = textElement('details', '', 'repair-unit');
        group.open = expanded.has(unit.id);
        const summary = textElement('summary','','repair-unit-summary');
        if (resolved) {
            const identity = textElement('span','','repair-unit-identity');
            identity.append(textElement('strong',unit.details['Unit name'] || unit.details['Units number']));
            identity.append(textElement('span',issues.length + (issues.length === 1 ? ' resolved issue' : ' resolved issues'),'repair-unit-subtitle'));
            const schedule = textElement('span','','repair-unit-schedule');
            schedule.append(textElement('span','Resolved','delivery-tag tag-solved'),textElement('span',showDate(latestResolution({issues})),'repair-next-date'));
            summary.append(identity,schedule,textElement('span','','repair-disclosure'));
        }
        else {
            const identity = textElement('span','','repair-unit-identity');
            const title = textElement('span','','repair-unit-title');
            title.append(repairUnitSelection(unit),textElement('strong',unit.details['Unit name'] || unit.details['Units number']));
            identity.append(title);
            const open = issues.filter(issue => issue.status === 'open').length;
            const postponed = issues.length - open;
            identity.append(textElement('span',[
                issues.length + (issues.length === 1 ? ' outstanding issue' : ' outstanding issues'),
                open ? open + ' open' : '', postponed ? postponed + ' postponed' : '',
            ].filter(Boolean).join(' · '),'repair-unit-subtitle'));
            const priorityOrder = ['urgent','high','medium','low'];
            const priority = priorityOrder.find(value => issues.some(issue => issue.priority === value));
            const schedule = textElement('span','','repair-unit-schedule');
            schedule.append(textElement('span',priorities[priority], 'delivery-tag priority-' + priority));
            const dueDate = issues.map(issue => issue.planned_date).filter(Boolean).sort()[0];
            const due = !dueDate ? 'Schedule needed' : dueDate < todayIso() ? 'Overdue · ' + showDate(dueDate)
                : dueDate === todayIso() ? 'Due today' : 'Next · ' + showDate(dueDate);
            schedule.append(textElement('span',due,'repair-next-date' + (dueDate && dueDate <= todayIso() ? ' repair-needs-attention' : '')));
            summary.append(identity,schedule,textElement('span','','repair-disclosure'));
            if (issues.some(isOverdue)) group.classList.add('repair-overdue');
        }
        group.append(summary);
        const list = textElement('div', '', 'repair-issues');
        if (!resolved) list.append(plannedUnitInformation(unit));
        issues.sort((a,b) => resolved ? b.solved_date.localeCompare(a.solved_date) || b.id-a.id
            : (repairOrder === 'priority' ? repairPriority(a)-repairPriority(b) : repairOrder === 'attention' ? repairAttention(a)-repairAttention(b) : 0)
                || (a.planned_date || '9999').localeCompare(b.planned_date || '9999') || b.id-a.id);
        for (const issue of issues) {
            const row = textElement('article', '', 'repair-issue');
            const content = textElement('div', '', 'repair-issue-content');
            const heading = textElement('div', '', 'repair-issue-heading');
            heading.append(selectionBox(selectedIssues, issue.id, 'Select issue ' + issue.id));
            heading.append(textElement('span',(issue.operation ? UnitOperations.titles[issue.operation.type]+' #' : 'Issue #') + issue.id,'repair-reference'));
            heading.append(textElement('span', states[issue.status], 'delivery-tag tag-' + issue.status));
            heading.append(textElement('span', priorities[issue.priority], 'delivery-tag priority-' + issue.priority));
            if (isOverdue(issue)) heading.append(textElement('span', 'Overdue', 'delivery-tag tag-delayed'));
            const button = textElement('button', issue.operation&&issue.operation.type!=='issue'?'Update record':'Update issue', 'secondary issue-edit');
            button.type = 'button';
            button.addEventListener('click', () => openIssue(unit, issue));
            heading.append(button);
            if(window.UnitAdmin?.admin())heading.append(UnitAdmin.issueDeleteButton(issue));
            content.append(heading, textElement('p', issue.description, 'repair-description'));
            if (issue.instructions) {
                const instructions = textElement('div','','repair-instructions');
                instructions.append(textElement('strong', 'Instructions', 'issue-meta'), textElement('p', issue.instructions, 'repair-description'));
                content.append(instructions);
            }
            const info = textElement('dl', '', 'repair-info');
            for (const [label, value] of [
                ['Raised', showDate(issue.raised_date || issue.created_at)],
                ['Planned', showDate(issue.planned_date)],
                [resolved ? 'Resolved' : 'Evidence', resolved ? showDate(issue.solved_date) : issue.attachments.length + (issue.attachments.length === 1 ? ' file' : ' files')],
                ['Total cost', issue.final_cost_pence == null ? 'Not recorded' : money.format(issue.final_cost_pence / 100)],
                ['Who can do it', issue.assigned_to || 'Unassigned'],
            ]) {
                const field = textElement('div','','repair-info-field');
                if (label === 'Total cost') field.classList.add('repair-total-cost');
                field.append(textElement('dt', label), label === 'Who can do it' ? assigneeTags(issue,!resolved) : textElement('dd', value));
                info.append(field);
            }
            content.append(info);
            if (issueTravel(issue)) content.append(travelDetails(issueTravel(issue)));
            for (const charge of issue.route_charges || []) content.append(routeChargeDetails(charge,issue.travel?.billing_method!=='saved_route' || issue.travel.enabled));
            if (issue.operation || issue.contractor || issue.contractor_contact || issue.cost_pence != null || issue.parts_used || issue.parts_cost_pence != null || issue.travel) {
                content.append(textElement('p', [issue.contractor, issue.contractor_contact,
                    issueCostText(issue)].filter(Boolean).join(' · '), 'issue-meta'));
            }
            const media = textElement('div', '', 'repair-media');
            for (const file of issue.attachments) {
                const figure = textElement('figure', '', 'repair-attachment');
                const url = '/api/maintenance/attachments/' + file.id;
                if (file.mime.startsWith('image/') || file.mime.startsWith('video/')) {
                    const isVideo = file.mime.startsWith('video/');
                    const preview = document.createElement(isVideo ? 'video' : 'img');
                    preview.dataset.preview = url + '?preview=1';
                    if (isVideo) {
                        preview.controls = true;
                        preview.preload = 'none';
                        preview.playsInline = true;
                        preview.setAttribute('aria-label', file.name);
                    } else {
                        preview.alt = file.name;
                        preview.loading = 'lazy';
                    }
                    figure.append(preview);
                }
                const link = textElement('a', file.name, 'attachment-link');
                link.href = url;
                figure.append(link);
                media.append(figure);
            }
            if (issue.attachments.length) content.append(media);
            row.append(content);
            list.append(row);
        }
        group.append(list);
        const updateGroup = () => {
            if (group.open) {
                expanded.add(unit.id);
                for (const preview of group.querySelectorAll('[data-preview]')) {
                    preview.src = preview.dataset.preview;
                    delete preview.dataset.preview;
                }
            } else {
                expanded.delete(unit.id);
                for (const video of group.querySelectorAll('video')) video.pause();
            }
        };
        group.addEventListener('toggle', updateGroup);
        if (group.open) updateGroup();
        fragment.append(group);
    }
    if (!sorted.length) {
        const empty = textElement('div','','repair-empty');
        empty.append(textElement('strong',resolved ? 'No resolved issues match these filters.' : 'No repairs in this view.'));
        if (!resolved) empty.append(textElement('p','Choose another queue view or adjust the filters above.'));
        fragment.append(empty);
    }
    el(resolved ? 'resolved-list' : 'repair-list').replaceChildren(fragment);
}

function renderIssueSchedule() {
    const entries = units.flatMap(unit => unit.issues.map(issue => ({unit, issue})));
    const resolved = entries.filter(({issue}) => issue.status === 'solved').sort((a,b) =>
        b.issue.solved_date.localeCompare(a.issue.solved_date) || b.issue.id - a.issue.id).slice(0,8);
    const pending = entries.filter(({issue}) => issue.status !== 'solved').sort((a,b) =>
        (a.issue.planned_date || '9999').localeCompare(b.issue.planned_date || '9999') || a.issue.id - b.issue.id).slice(0,8);
    for (const [id, items] of [['schedule-resolved',resolved], ['schedule-pending',pending]]) {
        const fragment = document.createDocumentFragment();
        for (const {unit,issue} of items) {
            const row = document.createElement('li');
            const name = textElement('button', unit.details['Unit name'] || unit.details['Units number'], 'issue-schedule-name');
            name.type = 'button';
            name.addEventListener('click', () => openIssue(unit,issue));
            const excerpt = issue.description.replace(/\s+/g,' ').trim();
            const description = textElement('p', excerpt.length > 85 ? excerpt.slice(0,82) + '…' : excerpt, 'issue-schedule-excerpt');
            description.title = issue.description;
            const meta = textElement('div', '', 'issue-schedule-meta');
            const dateValue = issue.status === 'solved' ? issue.solved_date : issue.planned_date;
            const date = textElement('time', dateValue ? showDate(dateValue) : 'Date not set');
            if (dateValue) date.dateTime = dateValue;
            meta.append(date, textElement('span',states[issue.status],'delivery-tag tag-' + issue.status));
            if (issue.status !== 'solved' && issue.planned_date && issue.planned_date <= todayIso()) {
                const check = textElement('button','Resolved?','issue-schedule-check');
                check.type = 'button';
                check.setAttribute('aria-label','Resolved? ' + unitLabel(unit) + ', issue ' + issue.id);
                check.addEventListener('click', () => openIssueCheck(unit,issue));
                meta.append(check);
            }
            row.append(name,description,meta);
            fragment.append(row);
        }
        if (!items.length) fragment.append(textElement('li',id === 'schedule-resolved' ? 'No resolved issues yet.' : 'No pending issues.','issue-meta'));
        el(id).replaceChildren(fragment);
    }
}

let checkingIssue = null;
let savingOutcome = false;
function openIssueCheck(unit,issue) {
    checkingIssue = issue;
    el('issue-check-unit').textContent = unitLabel(unit);
    el('issue-check-description').textContent = issue.description;
    el('issue-check-outcome').value = 'solved';
    el('issue-check-resolved').value = todayIso();
    el('issue-check-resolved').max = todayIso();
    el('issue-check-planned').value = '';
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate()+1);
    el('issue-check-planned').min = tomorrow.toLocaleDateString('sv-SE');
    el('issue-check-message').textContent = '';
    updateOutcomeFields();
    el('issue-check-dialog').showModal();
}
function updateOutcomeFields() {
    const resolved = el('issue-check-outcome').value === 'solved';
    el('issue-check-resolved-label').hidden = !resolved;
    el('issue-check-resolved').required = resolved;
    el('issue-check-planned-label').hidden = resolved;
    el('issue-check-planned').required = !resolved;
}
el('issue-check-outcome').addEventListener('change',updateOutcomeFields);
el('issue-check-cancel').addEventListener('click', () => { if (!savingOutcome) el('issue-check-dialog').close(); });
el('issue-check-dialog').addEventListener('cancel', event => { if (savingOutcome) event.preventDefault(); });
el('issue-check-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (savingOutcome) return;
    savingOutcome = true;
    const controls = [...el('issue-check-form').elements];
    controls.forEach(control => { control.disabled = true; });
    el('issue-check-message').textContent = 'Saving…';
    try {
        const response = await Api.fetch('/api/maintenance/issues/' + checkingIssue.id + '/status', {
            method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
                status:el('issue-check-outcome').value, solved_date:el('issue-check-resolved').value,
                planned_date:el('issue-check-planned').value, revision:checkingIssue.revision})});
        const result = await Api.read(response);
        if (!response.ok) throw new Error(result.error || 'Could not update issue.');
        el('issue-check-dialog').close();
        try { await loadUnits(); } catch { el('page-message').textContent = 'Outcome saved. Refresh to load the updated schedule.'; }
    } catch (error) {
        el('issue-check-message').textContent = error.message || 'Connection lost. Try again.';
    } finally {
        savingOutcome = false;
        controls.forEach(control => { control.disabled = false; });
    }
});

function unitContactPicker(field, value) {
    const title = field === 'GM' ? 'General Manager' : 'Manager';
    const role = field === 'GM' ? 'gm' : 'manager';
    const picker = textElement('div','','unit-contact-picker');
    const label = textElement('label',title);
    const search = document.createElement('input');
    search.id = 'unit-' + role + '-search';
    label.htmlFor = search.id;
    search.type = 'text';
    search.autocomplete = 'off';
    search.spellcheck = false;
    search.placeholder = 'Search name or phone number';
    search.value = value || '';
    search.setAttribute('role','combobox');
    search.setAttribute('aria-autocomplete','list');
    search.setAttribute('aria-expanded','false');
    const selected = document.createElement('input');
    selected.type = 'hidden';
    selected.dataset.field = field;
    selected.value = value || '';
    const controls = textElement('div','','unit-contact-control');
    const clear = textElement('button','×','unit-contact-clear');
    clear.type = 'button';
    clear.setAttribute('aria-label','Clear ' + title);
    clear.hidden = !search.value;
    const toggle = textElement('button','','unit-contact-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-label','Show ' + title + ' options');
    const list = textElement('div','','unit-contact-options');
    list.id = 'unit-' + role + '-options';
    list.setAttribute('role','listbox');
    list.setAttribute('aria-label','Matching ' + title + ' contacts');
    list.hidden = true;
    search.setAttribute('aria-controls',list.id);
    let matches = [];
    let activeIndex = -1;
    const available = contacts.filter(contact => contact.active && contact.role === role)
        .sort((a,b) => a.name.localeCompare(b.name,'en',{numeric:true}));
    const close = () => {
        list.hidden = true;
        search.setAttribute('aria-expanded','false');
        search.removeAttribute('aria-activedescendant');
        activeIndex = -1;
    };
    const choose = contact => {
        selected.value = contact?.name || '';
        search.value = selected.value;
        search.setCustomValidity('');
        clear.hidden = !search.value;
        search.focus();
        close();
    };
    const show = () => {
        const query = search.value === selected.value ? '' : search.value.trim().replace(/\s+/g,' ').toLocaleLowerCase();
        const phoneQuery = query.replace(/[\s().-]/g,'');
        matches = available.filter(contact => !query || contact.name.toLocaleLowerCase().includes(query)
            || (phoneQuery && contact.phone.replace(/[\s().-]/g,'').includes(phoneQuery)));
        if (!query) matches.unshift(null);
        activeIndex = -1;
        search.removeAttribute('aria-activedescendant');
        const fragment = document.createDocumentFragment();
        matches.forEach((contact,index) => {
            const option = textElement('button','','unit-contact-option');
            option.type = 'button';
            option.id = list.id + '-' + index;
            option.setAttribute('role','option');
            option.setAttribute('aria-selected',String((contact?.name || '') === selected.value));
            option.tabIndex = -1;
            option.append(textElement('span',contact?.name || 'Not assigned'));
            if (contact?.phone) option.append(textElement('small',contact.phone));
            option.addEventListener('mousedown',event => event.preventDefault());
            option.addEventListener('click',() => choose(contact));
            fragment.append(option);
        });
        if (!matches.length) fragment.append(textElement('p','No matching contacts. Add contacts in M/GM.','issue-meta'));
        list.replaceChildren(fragment);
        list.hidden = false;
        search.setAttribute('aria-expanded','true');
    };
    search.addEventListener('focus',show);
    search.addEventListener('click',show);
    search.addEventListener('input',() => {
        selected.value = '';
        clear.hidden = !search.value;
        search.setCustomValidity(search.value.trim() ? 'Choose a ' + title + ' from the matching contacts, or clear this field.' : '');
        show();
    });
    picker.addEventListener('focusout',event => {
        if (picker.contains(event.relatedTarget)) return;
        if (!search.value.trim()) {
            selected.value = '';
            search.value = '';
            search.setCustomValidity('');
            clear.hidden = true;
        } else if (!selected.value) {
            const exact = available.find(contact => contact.name.toLocaleLowerCase() === search.value.trim().toLocaleLowerCase());
            if (exact) { selected.value = exact.name; search.value = exact.name; search.setCustomValidity(''); }
        }
        close();
    });
    search.addEventListener('keydown',event => {
        if (event.key === 'Escape' && !list.hidden) {
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === 'Enter' && !list.hidden) {
            event.preventDefault();
            if (matches.length) choose(matches[Math.max(0,activeIndex)]);
        } else if (['ArrowDown','ArrowUp'].includes(event.key)) {
            event.preventDefault();
            if (list.hidden) show();
            if (!matches.length) return;
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            activeIndex = activeIndex < 0 ? (direction > 0 ? 0 : matches.length-1) : (activeIndex+direction+matches.length)%matches.length;
            const options = [...list.querySelectorAll('[role="option"]')];
            options.forEach((option,index) => option.setAttribute('aria-selected',String(index === activeIndex)));
            const active = options[activeIndex];
            search.setAttribute('aria-activedescendant',active.id);
            active.scrollIntoView({block:'nearest'});
        }
    });
    toggle.addEventListener('click',() => {
        if (!list.hidden) close();
        else { search.focus(); show(); }
    });
    clear.addEventListener('click',() => choose(null));
    controls.append(search,clear,toggle);
    picker.append(label,controls,selected,list);
    return picker;
}

function openUnit(unit = null) {
    editingUnit = unit;
    newUnitRequest = makeRequestId();
    el('unit-edit-title').textContent = unit ? 'Edit unit information' : 'Add Unit';
    el('unit-fields').replaceChildren();
    const details = unit ? unit.details : Object.fromEntries(unitFields.map((name) => [name, '']));
    for (const [name, value] of Object.entries(details)) {
        if (legacyUnitIssueFields.has(name)) continue;
        if (['Manager','GM'].includes(name)) {
            el('unit-fields').append(unitContactPicker(name,value));
            continue;
        }
        const label = textElement('label',name);
        const input = document.createElement('input');
        input.maxLength = 2000;
        input.value = value;
        input.dataset.field = name;
        input.required = name === 'Units number';
        label.append(input);
        el('unit-fields').append(label);
    }
    el('unit-message').textContent = '';
    el('unit-dialog').showModal();
}

el('add-unit').addEventListener('click', () => openUnit());
el('issue-add-unit').addEventListener('click', () => window.MultiIssue?.add());
el('unit-cancel').addEventListener('click', () => el('unit-dialog').close());
let savingUnit = false;
el('unit-dialog').addEventListener('cancel', (event) => { if (savingUnit) event.preventDefault(); });
el('unit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (savingUnit) return;
    savingUnit = true;
    const controls = [...el('unit-form').elements];
    controls.forEach((control) => { control.disabled = true; });
    const details = editingUnit ? {...editingUnit.details} : Object.fromEntries(unitFields.map((name) => [name, '']));
    for (const input of el('unit-fields').querySelectorAll('[data-field]')) {
        details[input.dataset.field] = input.value;
    }
    try {
        const path = editingUnit ? '/api/maintenance/units/' + editingUnit.id + '/edit' : '/api/maintenance/units';
        const response = await Api.fetch(path, {
            method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({details, revision:editingUnit?.revision, request_id:newUnitRequest}),
        });
        const result = await Api.read(response);
        if (!response.ok) throw new Error(result.error);
        el('unit-dialog').close();
        try {
            await loadUnits();
        } catch { el('page-message').textContent = 'Unit saved. Refresh to load updated information.'; }
    } catch (error) {
        el('unit-message').textContent = error.message || 'Could not save unit.';
    } finally {
        savingUnit = false;
        controls.forEach((control) => { control.disabled = false; });
    }
});

function csvCell(value) {
    let text = String(value ?? '');
    if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
}

function downloadCsv(name, headings, rows) {
    const csv = [headings, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], {type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

el('export-units').addEventListener('click', () => {
    const visibleIds = new Set(issuesInCurrentView().map(({unit}) => unit.id));
    const report = selectedUnits.size ? units.filter((unit) => selectedUnits.has(unit.id))
        : matchedUnits.filter((unit) => view === 'units' || visibleIds.has(unit.id));
    const phoneColumns = {Manager:'Manager number',GM:'General Manager number'};
    const fields = [...new Set(units.flatMap((unit) => unitInformation(unit).map(([name]) => name)))];
    const headings = [...new Set(fields.flatMap(field => phoneColumns[field] ? [field,phoneColumns[field]] : [field]))];
    downloadCsv('maintenance-units.csv', headings, report.map(unit => headings.map(heading => {
        if (heading === 'Unit status') return unit.unit_status==='closed'?'Closed':'Open';
        if (heading === phoneColumns.Manager) return findUnitContact('Manager',unit.details.Manager || '')?.phone || '';
        if (heading === phoneColumns.GM) return findUnitContact('GM',unit.details.GM || '')?.phone || '';
        return unit.details[heading] || '';
    })));
});

el('export-issues').addEventListener('click', () => {
    const report = selectedIssues.size
        ? units.flatMap((unit) => unit.issues.filter((issue) => selectedIssues.has(issue.id)).map((issue) => ({unit,issue})))
        : issuesInCurrentView();
    const headings = ['Unit number','Unit name','Manager','GM','Issue','Priority','Status','Who can do it','Raised','Planned resolution','Resolved date','Contractor','Contractor contact','Repair cost GBP','Parts used','Parts subtotal GBP','Parts VAT %','Parts VAT GBP','Parts cost GBP','Final cost GBP','Instructions','Driver','Travel date','Initial postcode','Destination stops','Final postcode','Total miles','Charge per mile GBP','Travel cost GBP','Travel legs','Legacy diesel GBP per litre','Attachments','Record type','Stock value GBP','Design charge GBP','Maintenance hours','Maintenance charge GBP','Previous kiosk type','New kiosk type','Previous kiosk outcome','Buyer','Sale value GBP','Maintenance time in','Maintenance time out','Maintenance staff and pay','Warehouse attendance time','Attendance time in','Attendance time out','Attendance window hours','Travel departure time','Travel arrival time','Recorded travel hours'];
    downloadCsv('maintenance-issues.csv', headings, report.map(({unit,issue}) => [
        unit.details['Units number'],unit.details['Unit name'],unit.details.Manager,unit.details.GM,
        issue.description,priorities[issue.priority],states[issue.status],issue.assigned_to,issue.raised_date || issue.created_at,issue.planned_date,issue.solved_date,
        issue.contractor,issue.contractor_contact,issue.cost_pence == null ? '' : (issue.cost_pence/100).toFixed(2),
        issue.parts?.map(partDescription).join('; ') || '', issue.parts_net_cost_pence==null?(issue.parts_cost_pence==null?'':(issue.parts_cost_pence/100).toFixed(2)):(issue.parts_net_cost_pence/100).toFixed(2), (issue.parts_vat_rate_bp || 0)/100, ((issue.parts_vat_pence || 0)/100).toFixed(2), issue.parts_cost_pence == null ? '' : (issue.parts_cost_pence/100).toFixed(2),
        issue.final_cost_pence == null ? '' : (issue.final_cost_pence/100).toFixed(2), issue.instructions,
        issueTravel(issue)?.driver || issue.route_charges?.[0]?.driver || '', issueTravel(issue)?.trip_date || issue.route_charges?.[0]?.trip_date || '', issueTravel(issue) ? tripPostcodes(issueTravel(issue))[0] : '',
        issueTravel(issue) ? tripPostcodes(issueTravel(issue)).slice(1,-1).join('; ') : '', issueTravel(issue) ? tripPostcodes(issueTravel(issue)).at(-1) : '',
        issueTravel(issue) ? tripMiles(issueTravel(issue)) : '', issueTravel(issue)?.rate_per_mile ?? '',
        issue.travel || issue.route_charges?.length ? (issue.travel_cost_pence/100).toFixed(2) : '', [issueTravel(issue) ? travelLegDescription(issueTravel(issue)) : '',...(issue.route_charges || []).map(charge => 'Van trip #' + charge.trip + ': ' + money.format(charge.cost_pence/100)+(issue.travel?.billing_method==='saved_route' && !issue.travel.enabled?' (excluded)':''))].filter(Boolean).join('; '), issueTravel(issue)?.price_per_litre || '',
        issue.attachments.map((file) => file.name).join('; '),
        issue.operation?UnitOperations.titles[issue.operation.type]:'Issue',issue.operation?.stock_value_pence==null?'':(issue.operation.stock_value_pence/100).toFixed(2),issue.operation?(issue.operation.design_cost_pence/100).toFixed(2):'',issue.operation?(issue.operation.maintenance_duration_minutes==null?issue.operation.maintenance_hours_hundredths/100:(issue.operation.maintenance_duration_minutes/60).toFixed(4)):'',issue.operation?(issue.operation.maintenance_cost_pence/100).toFixed(2):'',issue.operation?.from_kiosk_type||'',issue.operation?.to_kiosk_type||'',issue.operation?.disposition||'',issue.operation?.buyer||'',issue.operation?.sale_value_pence==null?'':(issue.operation.sale_value_pence/100).toFixed(2),issue.operation?.maintenance_time_in?.replace('T',' ')||'',issue.operation?.maintenance_time_out?.replace('T',' ')||'',(issue.operation?.maintenance_staff||[]).map(person=>person.name+' | '+person.time_in.replace('T',' ')+' to '+person.time_out.replace('T',' ')+' | '+(person.duration_minutes/60).toFixed(4)+'h | GBP '+(person.cost_pence/100).toFixed(2)).join('; '),issue.operation?.warehouse_attendance_time||'',issue.operation?.attendance?.start?.replace('T',' ')||'',issue.operation?.attendance?.end?.replace('T',' ')||'',issue.operation?.attendance?.duration_minutes==null?'':(issue.operation.attendance.duration_minutes/60).toFixed(4),issue.operation?.travel_time?.start?.replace('T',' ')||'',issue.operation?.travel_time?.end?.replace('T',' ')||'',issue.operation?.travel_time?.duration_minutes==null?'':(issue.operation.travel_time.duration_minutes/60).toFixed(4),
    ]));
});

function printUnit(unit) {
    const output = el('maintenance-print');
    output.replaceChildren(textElement('h1', unit.details['Unit name'] || unit.details['Units number']));
    const info = textElement('dl', '', 'unit-data');
    for (const [name,value] of unitInformation(unit)) info.append(textElement('dt',name),textElement('dd',value || '—'));
    output.append(info, textElement('h2','Maintenance history'));
    for (const issue of unit.issues) {
        const item = textElement('article','','print-issue');
        item.append(textElement('h3',issue.description));
        if (issue.instructions) item.append(textElement('h4','Instructions'),textElement('p',issue.instructions));
        item.append(textElement('p', priorities[issue.priority] + ' · ' + states[issue.status] + ' · ' + (issue.assigned_to || 'Unassigned')));
        item.append(textElement('p','Raised ' + showDate(issue.raised_date || issue.created_at) + ' · Planned ' + showDate(issue.planned_date) + ' · Resolved ' + showDate(issue.solved_date)));
        item.append(textElement('p',[issue.contractor,issue.contractor_contact,issueCostText(issue)].filter(Boolean).join(' · ')));
        if (issueTravel(issue)) item.append(textElement('p',travelDescription(issueTravel(issue))),textElement('p',travelLegDescription(issueTravel(issue))));
        for (const charge of issue.route_charges || []) item.append(textElement('p','Van trip #' + charge.trip + ' · ' + showDate(charge.trip_date) + ' · ' + charge.driver + ' · Issue share ' + money.format(charge.cost_pence/100)+(issue.travel?.billing_method==='saved_route' && !issue.travel.enabled?' (excluded from current total)':'')));
        item.append(textElement('p',issue.attachments.map((file) => file.name).join(', ')));
        output.append(item);
    }
    if (!unit.issues.length) output.append(textElement('p','No issues recorded.'));
    window.print();
}

for (const id of ['repair-type-filter','priority-filter','assignee-filter','manager-filter','gm-filter','planned-from','planned-to']) {
    el(id).addEventListener('change',renderUnits);
}
el('clear-filters').addEventListener('click', () => {
    for (const id of ['unit-search','planned-from','planned-to']) el(id).value = '';
    for (const id of ['repair-type-filter','issue-filter','priority-filter','assignee-filter','manager-filter','gm-filter']) MultiFilters.clear(id);
    repairFocus.clear();
    unitFocus.clear();
    for (const button of document.querySelectorAll('[data-repair-focus]')) {
        button.setAttribute('aria-pressed',String(button.dataset.repairFocus === 'all'));
    }
    for (const button of document.querySelectorAll('[data-unit-focus]')) {
        button.setAttribute('aria-pressed',String(button.dataset.unitFocus === 'all'));
    }
    renderUnits();
});
el('clear-selected').addEventListener('click', () => {
    selectedUnits.clear(); selectedIssues.clear(); renderUnits();
});
function setMaintenanceView(name) {
    if (typeof beforeTripViewChange === 'function' && !beforeTripViewChange(name)) return false;
    view = name;
    for (const tab of ['repairs','trips','resolved','units','contacts']) {
        el('view-' + tab).setAttribute('aria-pressed',String(view === tab));
    }
    renderUnits();
    return true;
}
for (const name of ['units','repairs','trips','resolved','contacts']) {
    el('view-' + name).addEventListener('click', () => {
        if (setMaintenanceView(name) && name === 'trips') openSavedVanTrips();
    });
}
function unitStatusTag(unit,extra='') {
    const closed=unit.unit_status==='closed';
    const tag=textElement('span',closed?'Closed':'Open','unit-operating-tag '+(closed?'unit-operating-closed':'unit-operating-open')+' '+extra);
    tag.setAttribute('aria-label','Unit status: '+(closed?'Closed':'Open'));
    return tag;
}

function unitLabel(unit) {
    return unit.details['Units number'] + ' · ' + (unit.details['Unit name'] || 'Unnamed unit');
}

function updateIssueUnitLocation(unit) {
    el('issue-unit-location').textContent = unit
        ? ['Address line 1','Town / City','Post code'].map(field => unit.details[field]).filter(Boolean).join(', ') || 'Address not added'
        : 'Search and select the unit for this issue.';
}

function closeUnitPicker() {
    el('unit-options').hidden = true;
    el('issue-unit-search').setAttribute('aria-expanded', 'false');
    el('issue-unit-search').removeAttribute('aria-activedescendant');
    pickerIndex = -1;
}

function chooseUnit(unit) {
    const changed = editing.unit?.id !== unit.id;
    editing.unit = unit;
    window.UnitRecords?.unitChanged(unit,changed);
    if (changed && !window.MultiIssue?.hasMultiple()) {
        const firstStop = el('travel-stops').querySelector('input');
        if (firstStop) firstStop.value = unit.details['Post code'] || '';
        scheduleTravelCalculation();
    }
    updateFinalCost();
    el('issue-unit-search').value = unitLabel(unit);
    el('issue-unit-search').setCustomValidity('');
    el('issue-unit').textContent = unitLabel(unit);
    updateIssueUnitLocation(unit);
    closeUnitPicker();
    el('issue-unit-search').focus();
    window.BatchJourney?.unitChanged();
}

function showUnitOptions() {
    if (!editing || editing.issue) return;
    const query = el('issue-unit-search').value.trim().toLocaleLowerCase();
    pickerMatches = units.filter((unit) => !query || unitLabel(unit).toLocaleLowerCase().includes(query))
        .sort((a,b) => unitLabel(a).localeCompare(unitLabel(b), 'en', {numeric:true}));
    pickerIndex = -1;
    el('issue-unit-search').removeAttribute('aria-activedescendant');
    const fragment = document.createDocumentFragment();
    for (const unit of pickerMatches) {
        const option = textElement('button', unitLabel(unit), 'unit-option');
        option.type = 'button';
        option.id = 'unit-option-' + unit.id;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.tabIndex = -1;
        option.addEventListener('mousedown', (event) => event.preventDefault());
        option.addEventListener('click', () => chooseUnit(unit));
        fragment.append(option);
    }
    if (!pickerMatches.length) fragment.append(textElement('p', 'No matching units.', 'issue-meta'));
    el('unit-options').replaceChildren(fragment);
    el('unit-options').hidden = false;
    el('issue-unit-search').setAttribute('aria-expanded', 'true');
}

el('record-issue').addEventListener('click', () => el('record-menu').showModal());
el('issue-unit-search').addEventListener('focus', showUnitOptions);
el('issue-unit-search').addEventListener('click', showUnitOptions);
el('issue-unit-search').addEventListener('input', () => {
    editing.unit = null;
    el('issue-unit-search').setCustomValidity('');
    el('issue-unit').textContent = 'Choose a unit to record an issue.';
    updateIssueUnitLocation(null);
    showUnitOptions();
});
el('issue-unit-search').addEventListener('blur', closeUnitPicker);
el('issue-unit-search').addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !el('unit-options').hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeUnitPicker();
        return;
    }
    if (event.key === 'Enter' && !el('unit-options').hidden) {
        event.preventDefault();
        if (pickerMatches.length) chooseUnit(pickerMatches[Math.max(0, pickerIndex)]);
        return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    if (editing.issue) return;
    event.preventDefault();
    if (el('unit-options').hidden) showUnitOptions();
    if (!pickerMatches.length) return;
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    pickerIndex = (pickerIndex + direction + pickerMatches.length) % pickerMatches.length;
    for (const option of el('unit-options').querySelectorAll('[role="option"]')) option.setAttribute('aria-selected', 'false');
    const active = el('unit-option-' + pickerMatches[pickerIndex].id);
    active.setAttribute('aria-selected', 'true');
    active.scrollIntoView({block:'nearest'});
    el('issue-unit-search').setAttribute('aria-activedescendant', active.id);
});
function numberIssueLines(value) {
    return value.replace(/\r\n?/g, '\n').split('\n')
        .map((line, index) => (index + 1) + '. ' + line.replace(/^\s*\d+\.\s*/, '')).join('\n');
}

el('issue-description').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    const input = event.target;
    const previous = input.value;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const lineIndex = input.value.slice(0, start).split('\n').length;
    input.setRangeText('\n', start, end, 'end');
    const value = numberIssueLines(input.value);
    if (value.length > input.maxLength) {
        input.value = previous;
        input.setSelectionRange(start, end);
        return;
    }
    input.value = value;
    const lines = value.split('\n');
    const caret = lines.slice(0,lineIndex).reduce((length,line) => length + line.length + 1, 0) + (lineIndex + 1).toString().length + 2;
    input.setSelectionRange(caret, caret);
});

function addPartRow(part = null) {
    const row = textElement('div', '', 'part-row');
    const fields = [
        [window.UnitRecords?.kind()?'Asset name':'Part name', 'part-name', 'text', part?.name || ''],
        ['Unit cost (GBP)', 'part-unit-cost', 'number', part?.unit_cost_pence == null ? '' : (part.unit_cost_pence / 100).toFixed(2)],
        ['Qty used', 'part-quantity', 'number', part?.quantity || 1],
    ];
    for (const [labelText, className, type, value] of fields) {
        const label = textElement('label', labelText);
        const input = document.createElement('input');
        input.type = type;
        input.className = className;
        input.value = value;
        if (className === 'part-name') input.maxLength = 500;
        else {
            input.min = className === 'part-quantity' ? '1' : '0';
            input.max = className === 'part-quantity' ? '1000000' : '999999999';
            input.step = className === 'part-quantity' ? '1' : '0.01';
        }
        input.addEventListener('input', updateFinalCost);
        label.append(input);
        row.append(label);
    }
    const total = textElement('div', '', 'part-line-total');
    total.append(textElement('span', 'Line total'));
    total.append(textElement('output', '£0.00'));
    row.append(total);
    const remove = textElement('button', 'Remove', 'secondary remove-part');
    remove.type = 'button';
    remove.addEventListener('click', () => { row.remove(); updateFinalCost(); });
    row.append(remove);
    el('issue-parts-list').append(row);
}

function readPartRows() {
    return [...el('issue-parts-list').querySelectorAll('.part-row')].filter((row) =>
        row.querySelector('.part-name').value.trim() || row.querySelector('.part-unit-cost').value || Number(row.querySelector('.part-quantity').value) !== 1
    ).map((row) => ({
        name: row.querySelector('.part-name').value,
        unit_cost: row.querySelector('.part-unit-cost').value,
        quantity: Number(row.querySelector('.part-quantity').value),
    }));
}

function updateFinalCost() {
    const repair = Math.round(Number(el('issue-cost').value || 0) * 100);
    let total = 0;
    let incomplete = false;
    for (const row of el('issue-parts-list').querySelectorAll('.part-row')) {
        const name = row.querySelector('.part-name').value.trim();
        const cost = row.querySelector('.part-unit-cost').value;
        const quantity = Number(row.querySelector('.part-quantity').value);
        const active = Boolean(name || cost || quantity !== 1);
        const valid = !active || (name && cost !== '' && Number.isInteger(quantity) && quantity > 0 && Number(cost) >= 0);
        const subtotal = active ? Math.round(Number(cost || 0) * 100) * quantity : 0;
        row.querySelector('output').textContent = valid ? money.format(subtotal / 100) : 'Not set';
        if (active && !valid) incomplete = true;
        total += subtotal;
    }
    const vatRate=el('issue-parts-vat').value,vatBp=Math.round(Number(vatRate || 0)*100);
    if(!Number.isFinite(Number(vatRate)) || Number(vatRate)<0 || Number(vatRate)>100 || !Number.isSafeInteger(total))incomplete=true;
    const vat=incomplete?0:Number((BigInt(total)*BigInt(vatBp)+5000n)/10000n);
    el('issue-parts-subtotal').textContent=incomplete?'Not set':money.format(total/100);
    el('issue-parts-vat-total').textContent=incomplete?'Not set':money.format(vat/100);
    total+=vat;
    el('issue-parts-total').textContent = incomplete ? 'Not set' : money.format(total / 100);
    el('issue-parts-summary').textContent = el('issue-parts-total').textContent;
    el('issue-route-charge-note').hidden=!hasSavedRouteCharges();
    if(hasSavedRouteCharges())el('issue-route-charge-note').textContent=el('include-travel').checked?'Using saved van-trip charges of '+money.format(savedRouteCost()/100)+'. No separate travel charge is added. Edit the trip in Van trips to change its route charges.':'Saved van-trip charges are excluded from this issue total. Enable travel to include them.';
    const travelPence = travelCost();
    const travelIncomplete = el('include-travel').checked && travelPence == null;
    el('issue-final-cost').textContent = incomplete || travelIncomplete || window.UnitRecords?.invalidMaintenance() ? 'Not set' : money.format((repair + total + (travelPence || 0) + savedRouteCost() + (window.UnitRecords?.extraCost() || 0)) / 100);
    el('travel-miles').textContent = travelQuote ? tripMiles(travelQuote).toLocaleString('en-GB', {maximumFractionDigits:3}) + ' miles' : 'Not calculated';
    el('travel-charge').textContent = travelPence == null ? 'Not calculated' : money.format(travelPence / 100);
    el('issue-travel-summary').textContent = travelPence == null ? 'Not calculated'
        : money.format((travelPence + savedRouteCost()) / 100);
}
for (const [button,section,focus] of [
    ['issue-parts-shortcut','issue-parts-section','.part-name'],
    ['issue-travel-shortcut','issue-travel-section','#include-travel'],
]) el(button).addEventListener('click', () => {
    el(section).closest('details').open = true;
    el(section).scrollIntoView({block:'nearest'});
    el(section).querySelector(focus)?.focus({preventScroll:true});
});
el('issue-cost').addEventListener('input', updateFinalCost);
el('issue-parts-vat').addEventListener('input',updateFinalCost);
el('add-part').addEventListener('click', () => { addPartRow(); updateFinalCost(); });

function partDescription(part) {
    return part.name + ' · ' + part.quantity + ' × ' + (part.unit_cost_pence == null ? 'cost not set' : money.format(part.unit_cost_pence / 100))
        + (part.unit_cost_pence == null ? '' : ' = ' + money.format(part.quantity * part.unit_cost_pence / 100));
}

function issueCostText(issue) {
    const values = window.UnitRecords?.describe(issue.operation) || [];
    if (issue.cost_pence != null) values.push('Repair ' + money.format(issue.cost_pence / 100));
    if (issue.parts?.length) values.push((issue.operation&&issue.operation.type!=='issue'?'Assets: ':'Parts: ') + issue.parts.map(partDescription).join('; '));
    if (issue.parts_vat_pence) values.push('Parts VAT '+(issue.parts_vat_rate_bp/100)+'% '+money.format(issue.parts_vat_pence/100));
    if (issue.parts_cost_pence != null) values.push('Parts cost ' + money.format(issue.parts_cost_pence / 100));
    if (issue.travel || issue.route_charges?.length) values.push('Travel ' + money.format(issue.travel_cost_pence / 100));
    if (issue.parts_incomplete) values.push('Total not set — missing part cost');
    if (issue.final_cost_pence != null) values.push('Total ' + money.format(issue.final_cost_pence / 100));
    return values.join(' · ');
}

function tripCost(trip) {
    return trip?.total_cost_pence ?? trip?.fuel_cost_pence ?? 0;
}
function tripMiles(trip) {
    return trip?.total_miles ?? trip?.return_miles ?? 0;
}
function tripPostcodes(trip) {
    return trip.postcodes || [trip.from_postcode,trip.to_postcode,trip.from_postcode];
}
function formatMileageRate(value) {
    return '£' + Number(value).toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:3});
}
function routeInputs() {
    return [el('travel-start'),...el('travel-stops').querySelectorAll('input'),el('travel-end')];
}
function routeValues() {
    return routeInputs().map(input => input.value.trim().toUpperCase().replace(/\s+/g,''));
}
function validMileageRate() {
    return el('travel-rate').value !== '' && el('travel-rate').checkValidity();
}
function issueTravel(issue) { return issue.route_charges?.length || issue.travel?.billing_method==='saved_route' ? null : issue.travel; }
function hasSavedRouteCharges() { return Boolean(editing?.issue?.route_charges?.length); }
function savedRouteCost() { return hasSavedRouteCharges() && el('include-travel').checked ? editing.issue.route_charges.reduce((sum,charge)=>sum+charge.cost_pence,0) : 0; }
function updateTravelState() {
    const enabled = el('include-travel').checked;
    el('travel-fields').hidden = !enabled || hasSavedRouteCharges();
    for (const input of [el('travel-driver'),el('travel-date'),el('travel-rate'),...routeInputs()]) input.required = enabled && !hasSavedRouteCharges();
    el('mileage-rate-note').textContent = 'Default rate: ' + formatMileageRate(travelSettings.rate_per_mile ?? '0.50') + '/mile. Change the rate for this trip or save it as the default for future trips.';
}
function renumberTravelStops() {
    const rows = [...el('travel-stops').children];
    rows.forEach((row,index) => {
        row.querySelector('label span').textContent = index === 0 ? 'First destination postcode' : 'Destination ' + (index+1) + ' postcode';
        const remove = row.querySelector('.travel-stop-remove');
        remove.disabled = Boolean(row.dataset.unitId && window.MultiIssue?.hasMultiple());
        remove.hidden = rows.length === 1;
        remove.setAttribute('aria-label','Remove destination ' + (index+1));
        row.querySelector('.travel-stop-up').disabled=index===0;row.querySelector('.travel-stop-down').disabled=index===rows.length-1;
        if(row.dataset.unitName)row.querySelector('label span').textContent='Stop '+(index+1)+' - '+row.dataset.unitName;
    });
    el('add-travel-stop').disabled = rows.length >= 18;
}
function addTravelStop(value = '') {
    if (el('travel-stops').children.length >= 18) return;
    const row = textElement('div','','travel-stop-row');
    const label = textElement('label');
    const input = document.createElement('input');
    input.className = 'travel-postcode';
    input.maxLength = 10;
    input.placeholder = 'e.g. UB2 4BD';
    input.value = value;
    input.required = el('include-travel').checked;
    label.append(textElement('span'),input);
    const remove = textElement('button','Remove','secondary travel-stop-remove');
    remove.type = 'button';
    remove.addEventListener('click', () => { row.remove(); renumberTravelStops(); scheduleTravelCalculation(); });
    row.append(label,remove);
    for(const [direction,symbol] of [[-1,'Up'],[1,'Down']]){const move=textElement('button',symbol,'secondary travel-stop-'+(direction<0?'up':'down'));move.type='button';move.setAttribute('aria-label',direction<0?'Move stop up':'Move stop down');move.onclick=()=>{const other=direction<0?row.previousElementSibling:row.nextElementSibling;if(!other)return;if(direction<0)other.before(row);else other.after(row);renumberTravelStops();scheduleTravelCalculation();};row.append(move);}
    el('travel-stops').append(row);
    renumberTravelStops();
    return input;
}
function repriceTravel() {
    if (travelQuote?.billing_method !== 'mileage' || !validMileageRate()) return;
    const rate = Number(el('travel-rate').value);
    const rateUnits = Math.round(rate * 1000);
    travelQuote = {...travelQuote,rate_per_mile:el('travel-rate').value,
        legs:travelQuote.legs.map(leg => ({...leg,cost_pence:Math.floor((Math.round(leg.miles*1000)*rateUnits+5000)/10000)}))};
    travelQuote.legs.forEach(leg=>{leg.full_cost_pence=leg.cost_pence;if(leg.charged===false)leg.cost_pence=0;});
    travelQuote.total_cost_pence = travelQuote.legs.reduce((sum,leg) => sum+leg.cost_pence,0);
}
function travelCost() {
    if(hasSavedRouteCharges())return 0;
    if(window.MultiIssue?.hasMultiple())return window.BatchJourney?.share() ?? null;
    if (!el('include-travel').checked) return 0;
    if (!travelQuote || (travelQuote.billing_method === 'mileage' && !validMileageRate())) return null;
    return tripCost(travelQuote);
}
function readTravel() {
    if(hasSavedRouteCharges())return {billing_method:'saved_route',enabled:el('include-travel').checked};
    if(window.MultiIssue?.hasMultiple())return null;
    if (!el('include-travel').checked) return null;
    return {...travelQuote,driver:el('travel-driver').value,trip_date:el('travel-date').value};
}
function travelDescription(trip) {
    const rate = trip.billing_method === 'mileage' ? formatMileageRate(trip.rate_per_mile) + '/mile' : 'Saved diesel-based charge';
    return 'Driver ' + trip.driver + ' · ' + showDate(trip.trip_date) + ' · ' + tripPostcodes(trip).join(' → ')
        + ' · ' + tripMiles(trip).toLocaleString('en-GB',{maximumFractionDigits:3}) + ' miles · ' + rate + ' · Travel ' + money.format(tripCost(trip)/100);
}
function travelLegDescription(trip) {
    return trip.legs?.map(leg => leg.from_postcode + ' to ' + leg.to_postcode + ': ' + leg.miles + ' miles, ' + money.format(leg.cost_pence/100)+(leg.charged===false?' (not charged)':'')).join('; ') || '';
}
function formatDrivingTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return 'Not recorded';
    const minutes = Math.round(seconds / 60);
    return Math.floor(minutes / 60) + 'h ' + String(minutes % 60).padStart(2,'0') + 'm (' + (seconds / 3600).toFixed(3) + ' h)';
}
function journeyPostcodeLabel(value,unitId) {
    const key = code => String(code || '').replace(/\s+/g,'').toUpperCase();
    const matches = unitId != null ? units.filter(unit => unit.id === unitId)
        : units.filter(unit => key(unit.details['Post code']) === key(value));
    const numbers = [...new Set(matches.map(unit => String(unit.details['Units number'] || '').trim()).filter(Boolean))];
    return numbers.length ? value + ' · ' + (numbers.length === 1 ? 'Unit ' : 'Units ') + numbers.join(', ') : value;
}
function routeTable(trip,editable=false) {
    const scroll = textElement('div','','travel-leg-table-scroll');
    const table = document.createElement('table');
    const chargeUnits=editable ? [...new Map((window.MultiIssue?.hasMultiple()?window.MultiIssue.drafts().map(draft=>draft.editing.unit):[editing?.unit]).filter(Boolean).map(unit=>[unit.id,unit])).values()] : [];
    const showUnits=editable || trip.legs.some(leg=>leg.charge_unit_id!=null);
    const timed = trip.legs.length > 0 && trip.legs.every(leg => Number.isFinite(leg.duration) && leg.duration >= 0);
    table.append(textElement('caption','Route charges · ' + formatMileageRate(trip.rate_per_mile) + '/mile'));
    const head = document.createElement('thead');
    const headers = document.createElement('tr');
    for (const title of [...(editable?['Charge']:[]),'From','To','Miles',...(showUnits?['Charge on Unit']:[]),...(timed ? ['Driving time'] : []),'Mileage charge']) {
        const th = textElement('th',title);
        th.scope = 'col';
        headers.append(th);
    }
    head.append(headers);
    table.append(head);
    const body = document.createElement('tbody');
    trip.legs.forEach((leg,index) => {
        const row = document.createElement('tr');
        const from = journeyPostcodeLabel(leg.from_postcode,leg.from_unit_id), to = journeyPostcodeLabel(leg.to_postcode,leg.to_unit_id);
        if(leg.charged===false)row.classList.add('travel-leg-excluded');
        if(editable){const cell=document.createElement('td'),check=document.createElement('input');check.type='checkbox';check.checked=leg.charged!==false;check.setAttribute('aria-label','Charge leg '+(index+1)+': '+from+' to '+to);check.onchange=()=>{if(window.MultiIssue?.hasMultiple()){window.BatchJourney.setLegCharged(index,check.checked);return;}leg.charged=check.checked;leg.full_cost_pence ??= leg.cost_pence;leg.cost_pence=check.checked?leg.full_cost_pence:0;trip.total_cost_pence=trip.legs.reduce((sum,item)=>sum+item.cost_pence,0);renderTravelBreakdown();updateFinalCost();window.MultiIssue?.stash();};cell.append(check);row.append(cell);}
        for(const value of [from,to,leg.miles.toLocaleString('en-GB',{minimumFractionDigits:3,maximumFractionDigits:3})])row.append(textElement('td',value));
        if(showUnits){const cell=document.createElement('td');
            if(editable){const select=document.createElement('select'),shared=window.MultiIssue?.hasMultiple() && index===trip.legs.length-1;
                select.className='journey-charge-unit';select.setAttribute('aria-label','Charge leg '+(index+1)+' on unit');select.append(new Option(shared?'Share across units':'Automatic allocation',''));
                for(const unit of chargeUnits)select.append(new Option(unitLabel(unit),String(unit.id)));
                const destination=chargeUnits.find(unit=>unit.id===leg.to_unit_id);
                select.value=String(leg.charge_unit_id ?? (shared?'':destination?.id ?? (chargeUnits.length===1?chargeUnits[0].id:'')));
                select.disabled=leg.charged===false;
                select.onchange=()=>{const id=select.value===''?null:Number(select.value);if(window.MultiIssue?.hasMultiple()){window.BatchJourney.setLegUnit(index,id);return;}leg.charge_unit_id=id;window.MultiIssue?.stash();};cell.append(select);
            }else cell.textContent=units.find(unit=>unit.id===leg.charge_unit_id)?unitLabel(units.find(unit=>unit.id===leg.charge_unit_id)):'Automatic allocation';
            row.append(cell);
        }
        for(const value of [...(timed?[formatDrivingTime(leg.duration)]:[]),money.format(leg.cost_pence/100)])row.append(textElement('td',value));
        body.append(row);
    });
    table.append(body);
    if (timed) {
        const foot = document.createElement('tfoot'), row = document.createElement('tr');
        for (const value of [...(editable?['']:[]),'Total','',trip.total_miles.toLocaleString('en-GB',{minimumFractionDigits:3,maximumFractionDigits:3}),...(showUnits?['']:[]),formatDrivingTime(trip.legs.reduce((sum,leg) => sum + leg.duration,0)),money.format(trip.total_cost_pence/100)]) row.append(textElement('td',value));
        foot.append(row);table.append(foot);
    }
    scroll.append(table);
    return scroll;
}
function travelDetails(trip) {
    const details = textElement('details','','saved-travel-details');
    details.append(textElement('summary','Travel · ' + money.format(tripCost(trip)/100) + ' · ' + trip.driver));
    details.append(textElement('p',travelDescription(trip),'issue-meta'));
    if (trip.legs) details.append(routeTable(trip));
    return details;
}
function routeChargeDetails(charge,included=true) {
    const details = textElement('details','','saved-route-charge');
    details.append(textElement('summary','Van trip #' + charge.trip + ' · ' + money.format(charge.cost_pence/100)+(included?'':' · Excluded')));
    if(!included)details.append(textElement('p','This recorded charge is excluded from the issue’s current total.'));
    details.append(textElement('p',showDate(charge.trip_date) + ' · Driver ' + charge.driver));
    details.append(textElement('p',charge.stop.charge_components ? 'Assigned journey legs: '+charge.stop.charge_components.map(part=>'Leg '+(part.leg_index+1)+' '+part.from_postcode+' to '+part.to_postcode+(part.shared?' (shared)':'')).join('; ')+'. This issue’s share: '+money.format(charge.cost_pence/100)+'.' : charge.stop.initial ? 'Work at the starting point: '+charge.stop.name+'. No incoming travel charge.' : (charge.stop.final ? 'Final leg from ' : charge.stop.charge_basis==='incoming_shared_finish' ? 'Incoming leg from ' : 'Return trip from ') + charge.stop.from_name + ' to ' + charge.stop.name + '. Unit charge ' + money.format((charge.stop.total_cost_pence ?? charge.stop.billing.total_cost_pence)/100) + ' at ' + formatMileageRate(charge.rate_per_mile) + '/mile' + (charge.rate_per_hour ? ' + ' + money.format(Number(charge.rate_per_hour)) + '/hour' : '') + '. This issue’s share: ' + money.format(charge.cost_pence/100) + '.'));
    if(charge.stop.charge_basis==='incoming_shared_finish' && !charge.stop.initial)details.append(textElement('p',charge.stop.final && charge.stop.finish_shared_between
        ? 'The final-leg charge is shared across '+charge.stop.finish_shared_between+' visited stops.'
        : charge.stop.final ? 'This journey has no middle stops; its single leg is charged to the finishing destination.'
        : 'Includes an equal final-leg share of '+money.format((charge.stop.finish_share_cost_pence || 0)/100)+' for this stop.'));
    const button = textElement('button','View trip','secondary');
    button.type = 'button';
    button.addEventListener('click',() => openSavedVanTrips(charge.trip));
    details.append(button);
    return details;
}
function renderTravelBreakdown() {
    const breakdown = el('travel-breakdown');
    breakdown.replaceChildren();
    breakdown.hidden = !travelQuote;
    if (!travelQuote) return;
    if (travelQuote.billing_method === 'mileage') breakdown.append(routeTable(travelQuote,true));
    else breakdown.append(textElement('p','This saved trip uses the previous diesel calculation. Recalculate the route to switch it to the mileage rate.','travel-legacy-note'));
}
function stopTravelRequest() {
    clearTimeout(travelTimer);
    travelRequest?.abort();
    routeRevision++;
    calculatingTravel = false;
    el('calculate-travel').disabled = false;
}
function scheduleTravelCalculation() {
    if(hasSavedRouteCharges())return;
    if(window.MultiIssue?.hasMultiple()){window.BatchJourney?.schedule();return;}
    stopTravelRequest();
    travelQuote = null;
    renderTravelBreakdown();
    updateFinalCost();
    if (!el('include-travel').checked) return;
    el('travel-message').textContent = 'Complete all postcodes to calculate the route automatically.';
    const values = routeValues();
    if (!validMileageRate() || !values.every(value => /^(?:[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}|GIR0AA)$/.test(value))) return;
    el('travel-message').textContent = 'Route updated. Calculating…';
    travelTimer = setTimeout(calculateTravel,700);
}
async function calculateTravel() {
    if(hasSavedRouteCharges())return;
    if(window.MultiIssue?.hasMultiple()){await window.BatchJourney?.calculate();return;}
    clearTimeout(travelTimer);
    if (!el('include-travel').checked) return;
    if (!validMileageRate()) { el('travel-rate').reportValidity(); return; }
    const values = routeValues();
    if (!values.every(value => /^(?:[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}|GIR0AA)$/.test(value))) {
        el('travel-message').textContent = 'Enter a complete UK postcode for the start, every stop and the final destination.';
        return;
    }
    stopTravelRequest();
    const revision = routeRevision;
    const target = editing;
    const request = new AbortController();
    travelRequest = request;
    const current = () => revision === routeRevision && editing === target && el('issue-dialog').open;
    calculatingTravel = true;
    el('calculate-travel').disabled = true;
    el('travel-message').textContent = 'Calculating driving miles for each leg…';
    try {
        const response = await Api.fetch('/api/maintenance/travel/estimate',{method:'POST',signal:request.signal,
            headers:{'Content-Type':'application/json'},body:JSON.stringify({postcodes:values,rate_per_mile:el('travel-rate').value})});
        const result = await Api.read(response);
        if (!current()) return;
        if (!response.ok) throw new Error(result.error || 'Could not calculate the route.');
        travelQuote = result.travel;
        repriceTravel();
        renderTravelBreakdown();
        updateFinalCost();
        el('travel-message').textContent = 'Route calculated · ' + travelQuote.legs.length + ' legs. Tick only the route legs to charge. Unticked legs cost £0.';
    } catch (error) {
        if (!current() || error.name === 'AbortError') return;
        travelQuote = null;
        renderTravelBreakdown();
        updateFinalCost();
        el('travel-message').textContent = error.message || 'Could not calculate the route. Try Recalculate route.';
    } finally {
        if (current()) { calculatingTravel = false; el('calculate-travel').disabled = false; }
    }
}
el('include-travel').addEventListener('change', () => {
    updateTravelState();
    if (!el('include-travel').checked) stopTravelRequest();
    else if (!travelQuote) scheduleTravelCalculation();
    updateFinalCost();
});
el('add-travel-stop').addEventListener('click', () => { const input = addTravelStop(); scheduleTravelCalculation(); input?.focus(); });
for (const id of ['travel-start','travel-end','travel-stops']) el(id).addEventListener('input',scheduleTravelCalculation);
el('travel-rate').addEventListener('input', () => {
    if(window.MultiIssue?.hasMultiple()){window.BatchJourney?.schedule();return;}
    if (travelQuote?.billing_method === 'mileage') { repriceTravel(); renderTravelBreakdown(); updateFinalCost(); }
    else scheduleTravelCalculation();
});
el('calculate-travel').addEventListener('click',calculateTravel);
el('issue-dialog').addEventListener('close',stopTravelRequest);
el('save-mileage-rate').addEventListener('click', async () => {
    if (!validMileageRate()) { el('travel-rate').reportValidity(); return; }
    const button = el('save-mileage-rate');
    button.disabled = true;
    try {
        const response = await Api.fetch('/api/maintenance/travel/rate',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({rate_per_mile:el('travel-rate').value,revision:travelSettings.revision || 0})});
        const result = await Api.read(response);
        if (!response.ok) throw new Error(result.error);
        travelSettings = result.travel_settings;
        updateTravelState();
        el('travel-message').textContent = 'Default mileage rate saved. Previously saved trips keep their recorded rates.';
    } catch (error) {
        el('travel-message').textContent = error.message || 'Could not save the mileage rate.';
    } finally { button.disabled = false; }
});

function findUnitContact(field, name) {
    const key = String(name || '').trim().replace(/\s+/g,' ').toLocaleLowerCase();
    return contacts.find(contact => contact.active && contact.role === (field === 'GM' ? 'gm' : 'manager') && contact.name_key === key);
}
function phoneLink(phone, className = '') {
    const link = textElement('a',phone,className);
    link.href = 'tel:' + phone.replace(/[\s().-]/g,'');
    return link;
}
function unitPhotoPanel(unit) {
    const panel = textElement('section','','unit-photo-panel');
    panel.setAttribute('aria-label','Unit image');
    if (unit.photo) {
        const url = '/api/maintenance/units/' + unit.id + '/photo?v=' + unit.photo.digest;
        const link = document.createElement('a');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label','Open image of ' + (unit.details['Unit name'] || unit.details['Units number']));
        const image = document.createElement('img');
        image.src = url;
        image.alt = 'Unit image: ' + (unit.details['Unit name'] || unit.details['Units number']);
        image.loading = 'lazy';
        link.append(image);
        panel.append(link);
    } else panel.append(textElement('div','No unit image added','unit-photo-placeholder'));
    const controls = textElement('div','','unit-photo-controls');
    const button = textElement('button',unit.photo ? 'Replace image' : 'Upload image','secondary');
    button.type = 'button';
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = '.jpg,.jpeg,.png,.gif,.webp';
    file.hidden = true;
    const message = textElement('p','','issue-meta');
    message.setAttribute('role','status');
    button.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
        const image = file.files[0];
        if (!image) return;
        if (!image.size || image.size > 10*1024*1024) { message.textContent = 'Choose an image up to 10 MB.'; return; }
        photoUploads++;
        button.disabled = true;
        button.textContent = 'Uploading…';
        message.textContent = '';
        try {
            const query = new URLSearchParams({name:image.name,revision:unit.photo?.revision || 0});
            const response = await Api.fetch('/api/maintenance/units/' + unit.id + '/photo?' + query,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:image});
            const result = await Api.read(response);
            if (!response.ok) throw new Error(result.error);
            try { await loadUnits(); } catch { message.textContent = 'Image saved. Refresh to see the updated photo.'; }
        } catch (error) {
            message.textContent = error.message || 'Could not upload the image. Try again.';
        } finally {
            photoUploads--;
            button.disabled = false;
            button.textContent = unit.photo ? 'Replace image' : 'Upload image';
            file.value = '';
        }
    });
    controls.append(button,textElement('span','JPG, PNG, GIF or WebP · up to 10 MB','issue-meta'));
    panel.append(controls,file,message);
    return panel;
}
function renderContacts() {
    const query = el('contact-search').value.trim().toLocaleLowerCase();
    const compactQuery = query.replace(/\s+/g,'');
    const roles = MultiFilters.values('contact-filter');
    const removed = el('contact-show-removed').checked;
    const matches = contacts.filter(contact => (removed || contact.active) && (!roles.length || roles.includes(contact.role))
        && (!query || contact.name.toLocaleLowerCase().includes(query) || contact.phone.replace(/\s+/g,'').includes(compactQuery)))
        .sort((a,b) => b.active-a.active || a.name.localeCompare(b.name,'en',{numeric:true}));
    el('contact-count').textContent = matches.length + ' shown · ' + contacts.filter(contact => contact.active).length + ' active';
    const fragment = document.createDocumentFragment();
    for (const contact of matches) {
        const row = document.createElement('tr');
        if (!contact.active) row.className = 'contact-removed-row';
        const name = row.insertCell();
        name.append(textElement('strong',contact.name));
        const roleText = contactRoles[contact.role];
        name.append(textElement('span',roleText + (contact.active ? '' : ' · Removed'),'contact-role-mobile'));
        const roleCell = row.insertCell();
        roleCell.append(textElement('span',roleText,'contact-role-tag contact-role-' + contact.role));
        if (!contact.active) roleCell.append(textElement('span','Removed','contact-removed-tag'));
        const phone = row.insertCell();
        phone.append(contact.phone ? phoneLink(contact.phone) : textElement('span','Not added','contact-phone-empty'));
        const assigned = row.insertCell();
        if (contact.role === 'maintenance') assigned.append(textElement('span','—','contact-phone-empty'));
        else {
            assigned.append(textElement('strong',String(contact.unit_ids.length)));
            assigned.append(textElement('span',contact.unit_ids.length === 1 ? ' unit' : ' units','issue-meta'));
        }
        const actions = textElement('div','','contact-row-actions');
        if (contact.active) {
            const edit = textElement('button','Edit','secondary');
            edit.type = 'button';
            edit.setAttribute('aria-label','Edit contact ' + contact.name);
            edit.addEventListener('click', () => openContact(contact));
            const remove = textElement('button','Remove','contact-remove');
            remove.type = 'button';
            remove.setAttribute('aria-label','Remove contact ' + contact.name);
            remove.addEventListener('click', () => openContactStatus(contact,false));
            actions.append(edit,remove);
        } else {
            const restore = textElement('button','Restore','secondary');
            restore.type = 'button';
            restore.setAttribute('aria-label','Restore contact ' + contact.name);
            restore.addEventListener('click', () => openContactStatus(contact,true));
            actions.append(restore);
        }
        row.insertCell().append(actions);
        fragment.append(row);
    }
    if (!matches.length) {
        const row = document.createElement('tr');
        row.className = 'contact-empty-row';
        const cell = row.insertCell();
        cell.colSpan = 5;
        cell.append(textElement('strong','No contacts in this view.'),textElement('p','Add a contact or adjust your search and role filter.','issue-meta'));
        fragment.append(row);
    }
    el('contact-rows').replaceChildren(fragment);
}
function contactMergeTarget() {
    if (!editingContact) return null;
    const key=el('contact-name').value.trim().replace(/\s+/g,' ').toLocaleLowerCase();
    return contacts.find(contact => contact.id!==editingContact.id && contact.role===el('contact-role').value && contact.name_key===key) || null;
}
function renderContactUnits() {
    const query = el('contact-unit-search').value.trim().toLocaleLowerCase();
    const maintenance = el('contact-role').value === 'maintenance';
    el('contact-assignments').hidden = maintenance;
    el('contact-maintenance-help').hidden = !maintenance;
    if (maintenance) contactUnitSelection.clear();
    const roleField = el('contact-role').value === 'gm' ? 'GM' : 'Manager';
    const merge=contactMergeTarget();
    const keptUnits=new Set(merge?.unit_ids || []);
    const selectionCount=() => new Set([...contactUnitSelection,...keptUnits]).size;
    el('contact-merge-note').hidden=!merge;
    el('contact-merge-note').textContent=merge ? (maintenance ? 'This name already exists for this role. Saving will combine both entries, update assigned issues, and use this name and phone number.' : 'This name already exists for this role. Saving will combine both entries, keep the existing contact’s units, and apply this name and phone number to all assigned units.') : '';
    const fragment = document.createDocumentFragment();
    if (maintenance) {
        el('contact-unit-options').replaceChildren();
        el('contact-selected-count').textContent = '';
        return;
    }
    for (const unit of units.filter(unit => [unitLabel(unit),unit.details['Town / City']].join(' ').toLocaleLowerCase().includes(query))) {
        const label = textElement('label','','contact-unit-option');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = contactUnitSelection.has(unit.id) || keptUnits.has(unit.id);
        checkbox.disabled = keptUnits.has(unit.id);
        checkbox.setAttribute('aria-label','Assign unit ' + unitLabel(unit));
        checkbox.addEventListener('change', () => {
            if (checkbox.checked) contactUnitSelection.add(unit.id);
            else contactUnitSelection.delete(unit.id);
            el('contact-selected-count').textContent = selectionCount() + ' units selected';
        });
        const text = textElement('span');
        text.append(textElement('strong',unitLabel(unit)),textElement('small','Current ' + (roleField === 'GM' ? 'GM' : 'manager') + ': ' + (unit.details[roleField] || 'Unassigned') + (keptUnits.has(unit.id) ? ' · retained when combined' : '')));
        label.append(checkbox,text);
        fragment.append(label);
    }
    if (!fragment.childNodes.length) fragment.append(textElement('p','No units match this search.','issue-meta'));
    el('contact-unit-options').replaceChildren(fragment);
    el('contact-selected-count').textContent = selectionCount() + ' units selected';
}
function openContact(contact = null) {
    editingContact = contact;
    contactUnitSelection = new Set(contact?.unit_ids || []);
    el('contact-edit-title').textContent = contact ? 'Edit contact' : 'Add contact';
    el('contact-role').value = contact?.role || 'manager';
    el('contact-role').disabled = Boolean(contact);
    el('contact-name').value = contact?.name || '';
    el('contact-phone').value = contact?.phone || '';
    el('contact-unit-search').value = '';
    el('contact-message').textContent = '';
    renderContactUnits();
    el('contact-dialog').showModal();
}
function openContactStatus(contact,active) {
    contactStatusTarget = {contact,active};
    el('contact-status-title').textContent = active ? 'Restore contact?' : 'Remove contact?';
    el('contact-status-save').textContent = active ? 'Restore contact' : 'Remove contact';
    el('contact-status-description').textContent = active ? 'Restore ' + contact.name + ' to the contact directory and Who can do it suggestions?'
        : contact.role === 'maintenance' ? 'Remove ' + contact.name + ' from the active directory? Existing issue assignments and histories stay saved. You can restore this contact from Show removed.'
        : 'Remove ' + contact.name + ' from the active directory and unassign ' + contact.unit_ids.length + (contact.unit_ids.length === 1 ? ' unit?' : ' units?') + ' Issue histories remain saved. You can restore this contact from Show removed.';
    el('contact-status-message').textContent = '';
    el('contact-status-dialog').showModal();
}
for (const id of ['contact-filter','contact-show-removed']) el(id).addEventListener('change',renderContacts);
el('contact-search').addEventListener('input',renderContacts);
el('add-contact').addEventListener('click', () => openContact());
el('contact-unit-search').addEventListener('input',renderContactUnits);
el('contact-role').addEventListener('change',renderContactUnits);
el('contact-name').addEventListener('input',renderContactUnits);
el('contact-cancel').addEventListener('click', () => { if (!savingContact) el('contact-dialog').close(); });
el('contact-dialog').addEventListener('cancel',event => { if (savingContact) event.preventDefault(); });
el('contact-form').addEventListener('submit',async event => {
    event.preventDefault();
    if (savingContact) return;
    savingContact = true;
    const controls = [...el('contact-form').elements];
    controls.forEach(control => { control.disabled = true; });
    el('contact-message').textContent = 'Saving…';
    try {
        const response = await Api.fetch('/api/maintenance/contacts' + (editingContact ? '/' + editingContact.id : ''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
            role:el('contact-role').value,name:el('contact-name').value,phone:el('contact-phone').value,
            unit_ids:el('contact-role').value === 'maintenance' ? [] : [...contactUnitSelection],unit_revisions:Object.fromEntries(units.map(unit => [unit.id,unit.revision])),revision:editingContact?.revision,
            merge_revision:contactMergeTarget()?.revision})});
        const result = await Api.read(response);
        if (!response.ok) throw new Error(result.error);
        el('contact-dialog').close();
        try { await loadUnits(); } catch { el('page-message').textContent = 'Contact saved. Refresh to load updated details.'; }
    } catch (error) { el('contact-message').textContent = error.message || 'Could not save the contact. Try again.'; }
    finally {
        savingContact = false;
        controls.forEach(control => { control.disabled = false; });
        el('contact-role').disabled = Boolean(editingContact);
        if (el('contact-dialog').open) renderContactUnits();
    }
});
el('contact-status-cancel').addEventListener('click', () => { if (!savingContactStatus) el('contact-status-dialog').close(); });
el('contact-status-dialog').addEventListener('cancel',event => { if (savingContactStatus) event.preventDefault(); });
el('contact-status-save').addEventListener('click',async () => {
    if (savingContactStatus) return;
    savingContactStatus = true;
    el('contact-status-save').disabled = true;
    el('contact-status-cancel').disabled = true;
    const {contact,active} = contactStatusTarget;
    try {
        const response = await Api.fetch('/api/maintenance/contacts/' + contact.id + '/status',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({active,revision:contact.revision})});
        const result = await Api.read(response);
        if (!response.ok) throw new Error(result.error);
        el('contact-status-dialog').close();
        try { await loadUnits(); } catch { el('page-message').textContent = 'Contact updated. Refresh to load the directory.'; }
    } catch (error) { el('contact-status-message').textContent = error.message || 'Could not update the contact.'; }
    finally { savingContactStatus = false; el('contact-status-save').disabled = false; el('contact-status-cancel').disabled = false; }
});

function assigneeEntries(issue) {
    return assigneeNames(issue).map((name,index) => ({name,contact_id:issue?.assignee_contact_ids?.[index] ?? null}));
}
function assigneeTitle(person) {
    const contact = contacts.find(contact => contact.id === person.contact_id);
    return contact ? [contactRoles[contact.role],contact.phone,contact.active ? '' : 'Removed from M/GM'].filter(Boolean).join(' · ') : 'Previous assignment';
}
function assigneeContact(person) {
    if (person.contact_id != null) return contacts.find(contact => contact.id === person.contact_id);
    const matches = contacts.filter(contact => contact.active && personKey(contact.name) === personKey(person.name));
    return matches.length === 1 ? matches[0] : null;
}
function assigneeTags(issue,showPhones = false) {
    const tags = textElement('dd','','assignee-tags');
    const people = assigneeEntries(issue);
    if (!people.length) tags.textContent = 'Unassigned';
    for (const person of people) {
        const tag = textElement('span',person.name,'assignee-tag');
        tag.title = assigneeTitle(person);
        if (showPhones) {
            const contact = assigneeContact(person);
            const group = textElement('span','','assignee-contact');
            group.append(tag);
            if (contact?.phone) {
                const phone = phoneLink(contact.phone,'unit-phone-tag');
                phone.setAttribute('aria-label','Call ' + person.name + ' on ' + contact.phone);
                group.append(phone);
            }
            tags.append(group);
        } else tags.append(tag);
    }
    return tags;
}
function renderAssigneeTags() {
    const fragment = document.createDocumentFragment();
    for (const person of issueAssignees) {
        const tag = textElement('span','','assignee-tag');
        tag.title = assigneeTitle(person);
        const remove = textElement('button','×','assignee-tag-remove');
        remove.type = 'button';
        remove.setAttribute('aria-label','Remove assigned contact ' + person.name);
        remove.addEventListener('click', () => {
            issueAssignees = issueAssignees.filter(item => item !== person);
            renderAssigneeTags();
            window.MaintenanceTeam?.removeContact(person);
            el('assignee-picker-message').textContent = person.name + ' removed from this issue.';
            el('issue-assignee').focus();
        });
        tag.append(textElement('span',person.name),remove);
        fragment.append(tag);
    }
    el('issue-assignee-tags').replaceChildren(fragment);
}
function closeAssigneePicker() {
    el('assignee-options').hidden = true;
    el('issue-assignee').setAttribute('aria-expanded','false');
    el('issue-assignee').removeAttribute('aria-activedescendant');
    assigneeIndex = -1;
}
function matchingAssignees(value) {
    const query = value.trim().toLocaleLowerCase();
    const compact = query.replace(/\s+/g,'');
    return contacts.filter(person => person.active && (!query || [person.name,contactRoles[person.role],person.phone].join(' ').toLocaleLowerCase().includes(query)
        || person.phone.replace(/\s+/g,'').includes(compact))).sort((a,b) => a.name.localeCompare(b.name,'en') || a.role.localeCompare(b.role));
}
function addAssignee(value = el('issue-assignee').value) {
    if (typeof value === 'string' && !value.trim()) return true;
    let person = typeof value === 'object' ? value : null;
    if (!person) {
        const matches = matchingAssignees(value);
        const exact = matches.filter(person => personKey(person.name) === personKey(value));
        person = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null;
    }
    if (!person?.active) {
        el('assignee-picker-message').textContent = 'Choose a contact from the M/GM list. Add or edit contacts in M/GM.';
        return false;
    }
    if (issueAssignees.some(item => item.contact_id === person.id)) {
        el('assignee-picker-message').textContent = person.name + ' is already selected.';
    } else {
        const previous = issueAssignees.findIndex(item => item.contact_id === null && personKey(item.name) === personKey(person.name));
        if (issueAssignees.length >= 20 && previous < 0) {
            el('assignee-picker-message').textContent = 'Assign up to 20 people to an issue.';
            return false;
        }
        const entry = {name:person.name,contact_id:person.id};
        if (previous >= 0) issueAssignees[previous] = entry;
        else issueAssignees.push(entry);
        el('assignee-picker-message').textContent = person.name + ' added.';
    }
    el('issue-assignee').value = '';
    renderAssigneeTags();
    window.MaintenanceTeam?.addContact(person);
    closeAssigneePicker();
    return true;
}
function renderAssigneePicker() {
    const selected = new Set(issueAssignees.map(person => person.contact_id));
    assigneeMatches = matchingAssignees(el('issue-assignee').value).filter(person => !selected.has(person.id));
    assigneeIndex = -1;
    el('issue-assignee').removeAttribute('aria-activedescendant');
    const fragment = document.createDocumentFragment();
    assigneeMatches.forEach(person => {
        const option = textElement('div','','assignee-option');
        option.id = 'assignee-option-' + person.id;
        option.setAttribute('role','option');
        option.setAttribute('aria-selected','false');
        option.append(textElement('strong',person.name),textElement('small',[contactRoles[person.role],person.phone].filter(Boolean).join(' · ')));
        option.addEventListener('pointerdown',event => event.preventDefault());
        option.addEventListener('click', () => { addAssignee(person); el('issue-assignee').focus(); });
        fragment.append(option);
    });
    if (!assigneeMatches.length) fragment.append(textElement('p','No matching contacts. Manage contacts in M/GM.','issue-meta assignee-empty'));
    el('assignee-options').replaceChildren(fragment);
    el('assignee-options').hidden = false;
    el('issue-assignee').setAttribute('aria-expanded','true');
}
el('issue-assignee').addEventListener('input',renderAssigneePicker);
el('issue-assignee').addEventListener('focus',renderAssigneePicker);
el('issue-assignee').addEventListener('blur',closeAssigneePicker);
el('issue-assignee').addEventListener('keydown',event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
        event.preventDefault();
        const suggestion = !el('assignee-options').hidden && assigneeIndex >= 0 ? assigneeMatches[assigneeIndex] : null;
        addAssignee(suggestion || el('issue-assignee').value);
    } else if (['ArrowDown','ArrowUp'].includes(event.key)) {
        event.preventDefault();
        if (el('assignee-options').hidden) renderAssigneePicker();
        if (!assigneeMatches.length) return;
        assigneeIndex = assigneeIndex < 0 ? (event.key === 'ArrowDown' ? 0 : assigneeMatches.length-1)
            : (assigneeIndex + (event.key === 'ArrowDown' ? 1 : -1) + assigneeMatches.length) % assigneeMatches.length;
        [...el('assignee-options').children].forEach((option,index) => option.setAttribute('aria-selected',String(index === assigneeIndex)));
        const option = el('assignee-options').children[assigneeIndex];
        el('issue-assignee').setAttribute('aria-activedescendant',option.id);
        option.scrollIntoView({block:'nearest'});
    } else if (event.key === 'Escape' && !el('assignee-options').hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeAssigneePicker();
    }
});
el('add-assignee').addEventListener('click', () => { addAssignee(); el('issue-assignee').focus(); });

loadUnits().then(() => {
    const value = new URLSearchParams(location.search).get('issue');
    if (!value || !/^\d+$/.test(value)) return;
    const id = Number(value), unit = units.find(unit => unit.issues.some(issue => issue.id === id));
    if (unit) openIssue(unit,unit.issues.find(issue => issue.id === id));
    else el('page-message').textContent = 'This unit issue is no longer available.';
}).catch(error => { el('page-message').textContent = error.message || 'Could not load units. Refresh to try again.'; });

function formInProgress() {
    return MultiFilters.isOpen() || saving || savingUnit || savingOutcome || savingContact || savingContactStatus || photoUploads || (typeof tripFormInProgress === 'function' && tripFormInProgress()) || el('issue-dialog').open || el('unit-dialog').open || el('issue-check-dialog').open || el('contact-dialog').open || el('contact-status-dialog').open || Boolean(window.UnitAdmin?.busy());
}

async function refreshMaintenance() {
    if (document.hidden || refreshing || Api.busy || formInProgress()) return;
    refreshing = true;
    try {
        await loadUnits(true);
        el('refresh-status').textContent = 'Updates every 3 seconds.';
    } catch (error) {
        if (error.name !== 'AbortError') el('refresh-status').textContent = 'Could not refresh. Retrying automatically…';
    } finally {
        refreshing = false;
    }
}

setInterval(refreshMaintenance, 3000);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshMaintenance();
});
