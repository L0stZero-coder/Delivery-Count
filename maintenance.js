const el = (id) => document.getElementById(id);
const states = {open: 'Open', postponed: 'Postponed', solved: 'Resolved'};
const dateFormat = new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium', timeZone: 'UTC'});
const showDate = (value) => value ? dateFormat.format(new Date(value)) : 'Not set';
let units = [];
let editing;
let saving = false;
let unitRequest;
let unitsSnapshot;
let snapshotDay;
let refreshing = false;
let view = 'units';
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

function openIssue(unit = null, issue = null) {
    if (saving) return;
    editing = {unit, issue, requestId: makeRequestId()};
    el('issue-title').textContent = issue ? 'Update issue' : 'Record an issue';
    el('issue-unit').textContent = issue ? unitLabel(unit) : 'Choose a unit to record an issue.';
    el('issue-unit-search').value = unit ? unitLabel(unit) : '';
    el('issue-unit-search').readOnly = Boolean(issue);
    el('issue-unit-search').setCustomValidity('');
    closeUnitPicker();
    el('issue-priority').value = issue?.priority || 'medium';
    el('issue-contractor').value = issue?.contractor || '';
    el('issue-contact').value = issue?.contractor_contact || '';
    el('issue-instructions').value = issue?.instructions || '';
    el('issue-raised').value = issue?.raised_date || issue?.created_at?.slice(0,10) || todayIso();
    el('issue-parts-list').replaceChildren();
    for (const part of issue?.parts || []) addPartRow(part);
    if (!issue?.parts?.length) addPartRow();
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
    updateFinalCost();
    el('issue-assignee').value = issue?.assigned_to || '';
    el('issue-status').value = issue?.status || 'open';
    el('issue-planned').value = issue?.planned_date || '';
    el('issue-solved').value = issue?.solved_date || '';
    el('issue-solved').max = new Date().toLocaleDateString('sv-SE');
    el('issue-message').textContent = '';
    updateDateFields();
    el('issue-dialog').showModal();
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
    const search = el('unit-search').value.trim().toLocaleLowerCase();
    const status = el('issue-filter').value;
    const priority = el('priority-filter').value.toLowerCase();
    const assignee = el('assignee-filter').value;
    const manager = el('manager-filter').value;
    const gm = el('gm-filter').value;
    const from = el('planned-from').value;
    const to = el('planned-to').value;
    if (from && to && from > to) {
        el('page-message').textContent = 'Planned from must be on or before Planned to.';
        return;
    }
    el('page-message').textContent = '';
    const issueFilter = status || priority || assignee || from || to;
    matchedIssues = [];
    matchedUnits = units.filter((unit) => {
        if ((manager && unit.details.Manager !== manager) || (gm && unit.details.GM !== gm)) return false;
        const unitText = Object.values(unit.details).join(' ').toLocaleLowerCase();
        const issues = unit.issues.filter((issue) => {
            const text = [unitText, issue.description, issue.assigned_to, issue.contractor, issue.instructions, issue.parts_used].join(' ').toLocaleLowerCase();
            return (!search || text.includes(search)) && (!status || issue.status === status)
                && (!priority || issue.priority === priority) && (!assignee || issue.assigned_to === assignee)
                && (!from || issue.planned_date >= from) && (!to || (issue.planned_date && issue.planned_date <= to));
        });
        const matches = issues.length || (!issueFilter && (!search || unitText.includes(search)));
        if (matches) matchedIssues.push(...issues.map((issue) => ({unit, issue})));
        return matches;
    });
    const matches = matchedUnits;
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
        for (const field of ['Units number', 'Unit name', 'Town / City', 'Manager']) {
            row.insertCell().textContent = unit.details[field] || '—';
        }
        const unresolved = unit.issues.filter((issue) => issue.status !== 'solved').length;
        row.insertCell().textContent = unit.issues.length ? unresolved + ' unresolved / ' + unit.issues.length + ' total' : 'No issues';
        const toggle = textElement('button', expandedUnits.has(unit.id) ? 'Hide details' : 'View details', 'secondary unit-toggle');
        if (unresolved) {
            toggle.classList.add('has-unresolved');
            toggle.title = unresolved + ' unresolved ' + (unresolved === 1 ? 'issue' : 'issues');
        }
        toggle.type = 'button';
        toggle.setAttribute('aria-label', 'View details for unit ' + unit.details['Units number']);
        toggle.setAttribute('aria-expanded', String(expandedUnits.has(unit.id)));
        toggle.setAttribute('aria-controls', 'unit-detail-' + unit.id);
        row.insertCell().append(toggle);
        const detailRow = document.createElement('tr');
        detailRow.id = 'unit-detail-' + unit.id;
        detailRow.hidden = !expandedUnits.has(unit.id);
        detailRow.className = 'unit-detail-row';
        const detailCell = detailRow.insertCell();
        detailCell.colSpan = 7;
        const card = textElement('div', '', 'unit-expanded');
        detailCell.append(card);
        toggle.addEventListener('click', () => {
            const open = detailRow.hidden;
            detailRow.hidden = !open;
            if (open) expandedUnits.add(unit.id);
            else expandedUnits.delete(unit.id);
            toggle.textContent = open ? 'Hide details' : 'View details';
            toggle.setAttribute('aria-expanded', String(open));
        });
        const details = document.createElement('details');
        details.open = openSections.get(detailRow.id)?.[0] || false;
        details.append(textElement('summary', 'Unit information'));
        const fields = textElement('dl', '', 'unit-data');
        for (const [name, value] of Object.entries(unit.details)) {
            fields.append(textElement('dt', name));
            const field = textElement('dd', value || '—');
            if (name === 'Virtual view link' && /^https?:\/\//i.test(value)) {
                const link = textElement('a', 'Open virtual view');
                link.href = value;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                field.replaceChildren(link);
            }
            fields.append(field);
        }
        const editUnit = textElement('button', 'Edit unit information', 'secondary issue-edit');
        editUnit.addEventListener('click', () => openUnit(unit));
        const print = textElement('button', 'Print unit history', 'secondary issue-edit');
        print.addEventListener('click', () => printUnit(unit));
        details.append(fields, editUnit, print);
        card.append(details);
        const history = document.createElement('details');
        history.append(textElement('summary', 'Issues (' + unit.issues.length + ') · ' + unresolved + ' unresolved'));
        history.open = openSections.get(detailRow.id)?.[1] ?? unit.issues.length > 0;
        const list = textElement('ul', '', 'unit-issues');
        for (const {issue} of matchedIssues.filter((entry) => entry.unit.id === unit.id)) {
            const item = document.createElement('li');
            item.append(selectionBox(selectedIssues, issue.id, 'Select issue ' + issue.id));
            item.append(textElement('span', priorities[issue.priority], 'delivery-tag priority-' + issue.priority));
            if (isOverdue(issue)) item.append(textElement('span', 'Overdue', 'delivery-tag tag-delayed'));
            item.append(textElement('span', states[issue.status], 'delivery-tag tag-' + issue.status));
            item.append(textElement('p', issue.description));
            if (issue.instructions) {
                item.append(textElement('strong', 'Instructions', 'issue-meta'), textElement('p', issue.instructions));
            }
            item.append(textElement('div', 'Raised ' + showDate(issue.raised_date || issue.created_at) + ' · Who can do it: ' + (issue.assigned_to || 'Unassigned'), 'issue-meta'));
            item.append(textElement('div', 'Planned: ' + showDate(issue.planned_date) + (issue.status === 'solved' ? ' · Resolved: ' + showDate(issue.solved_date) : ''), 'issue-meta'));
            if (issue.contractor || issue.contractor_contact || issue.cost_pence != null || issue.parts_used || issue.parts_cost_pence != null) {
                item.append(textElement('div', [issue.contractor, issue.contractor_contact,
                    issueCostText(issue)].filter(Boolean).join(' · '), 'issue-meta'));
            }
            for (const file of issue.attachments) {
                const link = textElement('a', file.name + ' (' + file.kind + ')', 'attachment-link');
                link.href = '/api/maintenance/attachments/' + file.id;
                item.append(link);
            }
            const edit = textElement('button', 'Update issue' , 'secondary issue-edit');
            edit.type = 'button';
            edit.addEventListener('click', () => openIssue(unit, issue));
            item.append(edit);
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
        cell.colSpan = 7;
        cell.textContent = 'No units match these filters.';
        fragment.append(empty);
    }
    el('unit-rows').replaceChildren(fragment);
    const visibleIssues = issuesInCurrentView();
    const visibleCount = view === 'units' ? matches.length : new Set(visibleIssues.map(({unit}) => unit.id)).size;
    el('unit-count').textContent = visibleCount + ' of ' + units.length + ' units · ' + visibleIssues.length + ' matching issues';
    el('units').hidden = view !== 'units';
    el('repairs').hidden = view !== 'repairs';
    el('resolved').hidden = view !== 'resolved';
    renderRepairs(false);
    renderRepairs(true);
    updateSelection();
}

async function loadUnits(auto = false) {
    unitRequest?.abort();
    const request = new AbortController();
    unitRequest = request;
    const response = await fetch('/api/maintenance', {signal:request.signal});
    const result = await response.json();
    if (request.signal.aborted) return;
    if (!response.ok) throw new Error(result.error || 'Could not load units.');
    if (auto && formInProgress()) return;
    const snapshot = JSON.stringify(result);
    const today = todayIso();
    if (auto && snapshot === unitsSnapshot && today === snapshotDay) return;
    unitsSnapshot = snapshot;
    snapshotDay = today;
    units = result.units;
    unitFields = result.unit_fields;
    el('add-unit').disabled = false;
    el('record-issue').disabled = false;
    populateFilters();
    renderUnits();
    el('page-message').textContent = '';
}

el('unit-search').addEventListener('input', renderUnits);
el('issue-filter').addEventListener('change', renderUnits);
el('issue-status').addEventListener('change', updateDateFields);
el('issue-cancel').addEventListener('click', () => el('issue-dialog').close());
el('issue-dialog').addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
el('issue-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    if (!editing.unit) {
        el('issue-unit-search').setCustomValidity('Choose a unit from the dropdown.');
        el('issue-unit-search').reportValidity();
        return;
    }
    const pendingFiles = [...el('issue-files').files, ...el('invoice-files').files];
    if (pendingFiles.some((file) => !file.size || file.size > 50 * 1024 * 1024)) {
        el('issue-message').textContent = 'Choose non-empty files up to 50 MB each.';
        return;
    }
    saving = true;
    const controls = [...el('issue-form').elements];
    controls.forEach((control) => { control.disabled = true; });
    el('issue-message').textContent = 'Saving…';
    try {
        const body = {
            priority: el('issue-priority').value,
            cost: el('issue-cost').value,
            contractor: el('issue-contractor').value,
            contractor_contact: el('issue-contact').value,
            invoice_reference: editing.issue?.invoice_reference || '',
            instructions: el('issue-instructions').value,
            raised_date: el('issue-raised').value,
            parts: readPartRows(),
            description: numberIssueLines(el('issue-description').value).replace(/(?:\n\d+\.\s*)+$/, '').trim(),
            assigned_to: el('issue-assignee').value,
            status: el('issue-status').value,
            planned_date: el('issue-planned').value,
            solved_date: el('issue-solved').value,
            request_id: editing.requestId,
            revision: editing.issue?.revision,
        };
        const path = '/api/maintenance/units/' + editing.unit.id + '/issues' + (editing.issue ? '/' + editing.issue.id : '');
        const response = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not save issue.');
        editing.issue = {...body, id: result.issue_id, revision: editing.issue ? editing.issue.revision + 1 : 0};
        const uploads = [
            ...[...el('issue-files').files].map((file) => ({file,kind:el('attachment-kind').value})),
            ...[...el('invoice-files').files].map((file) => ({file,kind:'invoice'})),
        ];
        for (const {file,kind} of uploads) {
            const query = new URLSearchParams({name:file.name, kind});
            const upload = await fetch('/api/maintenance/issues/' + result.issue_id + '/attachments?' + query, {
                method:'POST', headers:{'Content-Type':'application/octet-stream'}, body:file,
            });
            const uploaded = await upload.json();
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
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => {
        if (input.checked) selection.add(id);
        else selection.delete(id);
        updateSelection();
    });
    return input;
}

function updateSelection() {
    el('clear-selected').hidden = !selectedUnits.size && !selectedIssues.size;
    el('export-units').textContent = selectedUnits.size ? 'Export ' + selectedUnits.size + ' units CSV' : 'Export matching units CSV';
    el('export-issues').textContent = selectedIssues.size ? 'Export ' + selectedIssues.size + ' issues CSV' : 'Export matching issues CSV';
}

function populateFilters() {
    for (const [id, values, label] of [
        ['assignee-filter', units.flatMap((unit) => unit.issues.map((issue) => issue.assigned_to)), 'All assignees'],
        ['manager-filter', units.map((unit) => unit.details.Manager), 'All managers'],
        ['gm-filter', units.map((unit) => unit.details.GM), 'All GMs'],
    ]) {
        const select = el(id);
        const previous = select.value;
        select.replaceChildren(new Option(label, ''));
        for (const value of [...new Set(values.filter(Boolean))].sort((a,b) => a.localeCompare(b))) {
            select.add(new Option(value, value));
        }
        select.value = previous;
    }
}

function issuesInCurrentView() {
    return matchedIssues.filter(({issue}) => view === 'units' || (issue.status === 'solved') === (view === 'resolved'));
}

function renderRepairs(resolved) {
    const expanded = resolved ? expandedResolved : expandedRepairs;
    const groups = new Map();
    for (const {unit, issue} of matchedIssues) {
        if ((issue.status === 'solved') !== resolved) continue;
        if (!groups.has(unit.id)) groups.set(unit.id, {unit, issues: []});
        groups.get(unit.id).issues.push(issue);
    }
    const sorted = [...groups.values()].sort((a,b) =>
        (a.unit.details['Unit name'] || a.unit.details['Units number']).localeCompare(
            b.unit.details['Unit name'] || b.unit.details['Units number'], 'en', {numeric:true}));
    const fragment = document.createDocumentFragment();
    for (const {unit, issues} of sorted) {
        const group = textElement('details', '', 'repair-unit');
        group.open = expanded.has(unit.id);
        group.append(textElement('summary', unit.details['Unit name'] || unit.details['Units number']));
        const list = textElement('div', '', 'repair-issues');
        issues.sort((a,b) => (a.planned_date || '9999').localeCompare(b.planned_date || '9999') || b.id - a.id);
        for (const issue of issues) {
            const row = textElement('article', '', 'repair-issue');
            const content = textElement('div', '', 'repair-issue-content');
            const heading = textElement('div', '', 'repair-issue-heading');
            heading.append(selectionBox(selectedIssues, issue.id, 'Select issue ' + issue.id));
            heading.append(textElement('span', states[issue.status], 'delivery-tag tag-' + issue.status));
            heading.append(textElement('span', priorities[issue.priority], 'delivery-tag priority-' + issue.priority));
            if (isOverdue(issue)) heading.append(textElement('span', 'Overdue', 'delivery-tag tag-delayed'));
            content.append(heading, textElement('p', issue.description, 'repair-description'));
            if (issue.instructions) {
                content.append(textElement('strong', 'Instructions', 'issue-meta'), textElement('p', issue.instructions, 'repair-description'));
            }
            const info = textElement('dl', '', 'repair-info');
            for (const [label, value] of [
                ['Raised', showDate(issue.raised_date || issue.created_at)],
                ['Planned', showDate(issue.planned_date)],
                ['Resolved', issue.solved_date ? showDate(issue.solved_date) : '—'],
                ['Who can do it', issue.assigned_to || 'Unassigned'],
            ]) {
                info.append(textElement('dt', label), textElement('dd', value));
            }
            content.append(info);
            if (issue.contractor || issue.contractor_contact || issue.cost_pence != null || issue.parts_used || issue.parts_cost_pence != null) {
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
            else content.append(textElement('p', 'No attachments', 'issue-meta'));
            const button = textElement('button', 'Update issue', 'secondary issue-edit');
            button.type = 'button';
            button.addEventListener('click', () => openIssue(unit, issue));
            row.append(content, button);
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
    if (!sorted.length) fragment.append(textElement('p', resolved ? 'No resolved issues match these filters.' : 'No planned repairs match these filters.'));
    el(resolved ? 'resolved-list' : 'repair-list').replaceChildren(fragment);
}

function openUnit(unit = null) {
    editingUnit = unit;
    newUnitRequest = makeRequestId();
    el('unit-edit-title').textContent = unit ? 'Edit unit information' : 'Add Unit';
    el('unit-fields').replaceChildren();
    const details = unit ? unit.details : Object.fromEntries(unitFields.map((name) => [name, '']));
    for (const [name, value] of Object.entries(details)) {
        if (!unit && ['Who can do it', 'When', 'postponded'].includes(name)) continue;
        const label = textElement('label', name);
        const input = document.createElement('input');
        input.maxLength = 2000;
        if (!unit && name === 'Issue') label.textContent = 'Initial issue (optional)';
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
el('unit-cancel').addEventListener('click', () => el('unit-dialog').close());
let savingUnit = false;
el('unit-dialog').addEventListener('cancel', (event) => { if (savingUnit) event.preventDefault(); });
el('unit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (savingUnit) return;
    savingUnit = true;
    const controls = [...el('unit-form').elements];
    controls.forEach((control) => { control.disabled = true; });
    const details = editingUnit ? {} : Object.fromEntries(unitFields.map((name) => [name, '']));
    for (const input of el('unit-fields').querySelectorAll('[data-field]')) {
        details[input.dataset.field] = input.value;
    }
    try {
        const path = editingUnit ? '/api/maintenance/units/' + editingUnit.id + '/edit' : '/api/maintenance/units';
        const response = await fetch(path, {
            method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({details, revision:editingUnit?.revision, request_id:newUnitRequest}),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        el('unit-dialog').close();
        try { await loadUnits(); } catch { el('page-message').textContent = 'Unit saved. Refresh to load updated information.'; }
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
    const headings = [...new Set(units.flatMap((unit) => Object.keys(unit.details)))];
    downloadCsv('maintenance-units.csv', headings, report.map((unit) => headings.map((heading) => unit.details[heading] || '')));
});

el('export-issues').addEventListener('click', () => {
    const report = selectedIssues.size
        ? units.flatMap((unit) => unit.issues.filter((issue) => selectedIssues.has(issue.id)).map((issue) => ({unit,issue})))
        : issuesInCurrentView();
    const headings = ['Unit number','Unit name','Manager','GM','Issue','Priority','Status','Who can do it','Raised','Planned resolution','Resolved date','Contractor','Contractor contact','Repair cost GBP','Parts used','Parts cost GBP','Final cost GBP','Instructions','Attachments'];
    downloadCsv('maintenance-issues.csv', headings, report.map(({unit,issue}) => [
        unit.details['Units number'],unit.details['Unit name'],unit.details.Manager,unit.details.GM,
        issue.description,priorities[issue.priority],states[issue.status],issue.assigned_to,issue.raised_date || issue.created_at,issue.planned_date,issue.solved_date,
        issue.contractor,issue.contractor_contact,issue.cost_pence == null ? '' : (issue.cost_pence/100).toFixed(2),
        issue.parts?.map(partDescription).join('; ') || '', issue.parts_cost_pence == null ? '' : (issue.parts_cost_pence/100).toFixed(2),
        issue.final_cost_pence == null ? '' : (issue.final_cost_pence/100).toFixed(2), issue.instructions,
        issue.attachments.map((file) => file.name).join('; '),
    ]));
});

function printUnit(unit) {
    const output = el('maintenance-print');
    output.replaceChildren(textElement('h1', unit.details['Unit name'] || unit.details['Units number']));
    const info = textElement('dl', '', 'unit-data');
    for (const [name,value] of Object.entries(unit.details)) info.append(textElement('dt',name),textElement('dd',value || '—'));
    output.append(info, textElement('h2','Maintenance history'));
    for (const issue of unit.issues) {
        const item = textElement('article','','print-issue');
        item.append(textElement('h3',issue.description));
        if (issue.instructions) item.append(textElement('h4','Instructions'),textElement('p',issue.instructions));
        item.append(textElement('p', priorities[issue.priority] + ' · ' + states[issue.status] + ' · ' + (issue.assigned_to || 'Unassigned')));
        item.append(textElement('p','Raised ' + showDate(issue.raised_date || issue.created_at) + ' · Planned ' + showDate(issue.planned_date) + ' · Resolved ' + showDate(issue.solved_date)));
        item.append(textElement('p',[issue.contractor,issue.contractor_contact,issueCostText(issue)].filter(Boolean).join(' · ')));
        item.append(textElement('p',issue.attachments.map((file) => file.name).join(', ')));
        output.append(item);
    }
    if (!unit.issues.length) output.append(textElement('p','No issues recorded.'));
    window.print();
}

for (const id of ['priority-filter','assignee-filter','manager-filter','gm-filter','planned-from','planned-to']) {
    el(id).addEventListener('change',renderUnits);
}
el('clear-filters').addEventListener('click', () => {
    for (const id of ['unit-search','issue-filter','priority-filter','assignee-filter','manager-filter','gm-filter','planned-from','planned-to']) el(id).value = '';
    renderUnits();
});
el('clear-selected').addEventListener('click', () => {
    selectedUnits.clear(); selectedIssues.clear(); renderUnits();
});
for (const name of ['units','repairs','resolved']) {
    el('view-' + name).addEventListener('click', () => {
        view = name;
        el('view-units').setAttribute('aria-pressed', String(view === 'units'));
        el('view-repairs').setAttribute('aria-pressed', String(view === 'repairs'));
        el('view-resolved').setAttribute('aria-pressed', String(view === 'resolved'));
        renderUnits();
    });
}
function unitLabel(unit) {
    return unit.details['Units number'] + ' · ' + (unit.details['Unit name'] || 'Unnamed unit');
}

function closeUnitPicker() {
    el('unit-options').hidden = true;
    el('issue-unit-search').setAttribute('aria-expanded', 'false');
    el('issue-unit-search').removeAttribute('aria-activedescendant');
    pickerIndex = -1;
}

function chooseUnit(unit) {
    editing.unit = unit;
    el('issue-unit-search').value = unitLabel(unit);
    el('issue-unit-search').setCustomValidity('');
    el('issue-unit').textContent = unitLabel(unit);
    closeUnitPicker();
    el('issue-unit-search').focus();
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

el('record-issue').addEventListener('click', () => openIssue());
el('issue-unit-search').addEventListener('focus', showUnitOptions);
el('issue-unit-search').addEventListener('click', showUnitOptions);
el('issue-unit-search').addEventListener('input', () => {
    editing.unit = null;
    el('issue-unit-search').setCustomValidity('');
    el('issue-unit').textContent = 'Choose a unit to record an issue.';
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
        ['Part name', 'part-name', 'text', part?.name || ''],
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
    el('issue-parts-total').textContent = incomplete ? 'Not set' : money.format(total / 100);
    el('issue-final-cost').textContent = incomplete ? 'Not set' : money.format((repair + total) / 100);
}
el('issue-cost').addEventListener('input', updateFinalCost);
el('add-part').addEventListener('click', () => { addPartRow(); updateFinalCost(); });

function partDescription(part) {
    return part.name + ' · ' + part.quantity + ' × ' + (part.unit_cost_pence == null ? 'cost not set' : money.format(part.unit_cost_pence / 100))
        + (part.unit_cost_pence == null ? '' : ' = ' + money.format(part.quantity * part.unit_cost_pence / 100));
}

function issueCostText(issue) {
    const values = [];
    if (issue.cost_pence != null) values.push('Repair ' + money.format(issue.cost_pence / 100));
    if (issue.parts?.length) values.push('Parts: ' + issue.parts.map(partDescription).join('; '));
    if (issue.parts_cost_pence != null) values.push('Parts cost ' + money.format(issue.parts_cost_pence / 100));
    if (issue.parts_incomplete) values.push('Total not set — missing part cost');
    if (issue.final_cost_pence != null) values.push('Total ' + money.format(issue.final_cost_pence / 100));
    return values.join(' · ');
}

loadUnits().catch(() => { el('page-message').textContent = 'Could not load units. Refresh to try again.'; });

function formInProgress() {
    return saving || savingUnit || el('issue-dialog').open || el('unit-dialog').open;
}

async function refreshMaintenance() {
    if (document.hidden || refreshing || formInProgress()) return;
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
