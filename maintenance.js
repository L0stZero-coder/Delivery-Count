const el = (id) => document.getElementById(id);
const states = {open: 'Open', postponed: 'Postponed', solved: 'Solved'};
const dateFormat = new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium', timeZone: 'UTC'});
const showDate = (value) => value ? dateFormat.format(new Date(value)) : 'Not set';
let units = [];
let editing;
let saving = false;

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

function openIssue(unit, issue = null) {
    if (saving) return;
    editing = {unit, issue, requestId: makeRequestId()};
    el('issue-title').textContent = issue ? 'Update issue' : 'Record an issue';
    el('issue-unit').textContent = unit.details['Units number'] + ' · ' + unit.details['Unit name'];
    el('issue-description').value = issue?.description || '';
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
    const matches = units.filter((unit) => {
        const searchable = [...Object.values(unit.details), ...unit.issues.map((issue) => issue.description + ' ' + issue.assigned_to)].join(' ').toLocaleLowerCase();
        return (!search || searchable.includes(search)) && (!status || unit.issues.some((issue) => issue.status === status));
    });
    const fragment = document.createDocumentFragment();
    for (const unit of matches) {
        const card = textElement('article', '', 'card unit-card');
        const heading = textElement('div', '', 'unit-heading');
        heading.append(textElement('h2', unit.details['Unit name'] || unit.details['Units number']));
        const add = textElement('button', 'Record issue');
        add.type = 'button';
        add.addEventListener('click', () => openIssue(unit));
        heading.append(add);
        card.append(heading, textElement('p', 'Unit ' + unit.details['Units number'] + ' · ' + unit.details['Town / City'], 'unit-subtitle'));
        const details = document.createElement('details');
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
        details.append(fields);
        card.append(details);
        const history = document.createElement('details');
        const unresolved = unit.issues.filter((issue) => issue.status !== 'solved').length;
        history.append(textElement('summary', 'Issues (' + unit.issues.length + ') · ' + unresolved + ' unresolved'));
        history.open = unit.issues.length > 0;
        const list = textElement('ul', '', 'unit-issues');
        for (const issue of unit.issues) {
            const item = document.createElement('li');
            item.append(textElement('span', states[issue.status], 'delivery-tag tag-' + issue.status));
            item.append(textElement('p', issue.description));
            item.append(textElement('div', 'Raised ' + showDate(issue.created_at) + ' · Who can do it: ' + (issue.assigned_to || 'Unassigned'), 'issue-meta'));
            item.append(textElement('div', 'Planned: ' + showDate(issue.planned_date) + (issue.status === 'solved' ? ' · Solved: ' + showDate(issue.solved_date) : ''), 'issue-meta'));
            const edit = textElement('button', 'Update issue', 'secondary issue-edit');
            edit.type = 'button';
            edit.addEventListener('click', () => openIssue(unit, issue));
            item.append(edit);
            list.append(item);
        }
        history.append(list);
        if (!unit.issues.length) history.append(textElement('p', 'No issues recorded.', 'issue-meta'));
        card.append(history);
        fragment.append(card);
    }
    el('units').replaceChildren(fragment);
    el('unit-count').textContent = matches.length + ' of ' + units.length + ' units';
}

async function loadUnits() {
    const response = await fetch('/api/maintenance');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load units.');
    units = result.units;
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
    saving = true;
    const controls = [...el('issue-form').elements];
    controls.forEach((control) => { control.disabled = true; });
    el('issue-message').textContent = 'Saving…';
    try {
        const body = {
            description: el('issue-description').value,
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
        el('issue-dialog').close();
        try { await loadUnits(); } catch { el('page-message').textContent = 'Issue saved. Refresh to load the updated history.'; }
    } catch (error) {
        el('issue-message').textContent = error.message || 'Connection lost. Try saving again.';
    } finally {
        saving = false;
        controls.forEach((control) => { control.disabled = false; });
    }
});
loadUnits().catch(() => { el('page-message').textContent = 'Could not load units. Refresh to try again.'; });
