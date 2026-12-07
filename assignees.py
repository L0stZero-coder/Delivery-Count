"""Issue assignments linked to the Manager / General Manager directory."""
import json


def name_key(value):
    return ' '.join(value.split()).casefold()


def issue_names(issue):
    value = issue.get('assignees')
    if value is not None:
        return json.loads(value) if isinstance(value, str) else value
    name = str(issue.get('assigned_to', '')).strip()
    return [name] if name else []


def issue_ids(issue):
    value = issue.get('assignee_contact_ids')
    if value is None:
        return [None] * len(issue_names(issue))
    return json.loads(value) if isinstance(value, str) else value


def normalize_names(values):
    if not isinstance(values, list) or len(values) > 20:
        raise ValueError('Assign up to 20 people to an issue.')
    if any(not isinstance(value, str) or not value.strip() or len(value) > 200 for value in values):
        raise ValueError('Each assignee name must contain 1–200 characters.')
    return [' '.join(value.split()) for value in values]


def initialize(db):
    """Link unambiguous existing names; keep all other historical assignments."""
    contacts = {}
    for contact_id, name in db.execute('SELECT id,name FROM maintenance_contacts WHERE active=1'):
        contacts.setdefault(name_key(name), []).append(contact_id)
    rows = db.execute('SELECT id,assigned_to,assignees FROM maintenance_issues WHERE assignee_contact_ids IS NULL').fetchall()
    for issue_id, assigned, names_json in rows:
        names = issue_names({'assigned_to': assigned, 'assignees': names_json})
        ids = [matches[0] if len(matches := contacts.get(name_key(name), [])) == 1 else None for name in names]
        db.execute('UPDATE maintenance_issues SET assignees=?,assignee_contact_ids=? WHERE id=?',
                   (json.dumps(names), json.dumps(ids), issue_id))


def resolve(db, names, ids=None, previous=None):
    """Allow new assignments only from active M/GM contacts."""
    names = normalize_names(names)
    previous = previous or {}
    previous_names = issue_names(previous)
    previous_ids = issue_ids(previous)
    old_ids = {item for item in previous_ids if item is not None}
    legacy = {name_key(name) for name, contact_id in zip(previous_names, previous_ids) if contact_id is None}
    contacts = {row[0]: {'name': row[1], 'active': row[2]} for row in db.execute('SELECT id,name,active FROM maintenance_contacts')}
    if ids is None:
        ids = []
        for name in names:
            matches = [key for key, person in contacts.items() if person['active'] and name_key(person['name']) == name_key(name)]
            if len(matches) == 1:
                ids.append(matches[0])
            elif name_key(name) in legacy:
                ids.append(None)
            else:
                raise ValueError('Choose each assignee from the M/GM list.')
    if not isinstance(ids, list) or len(ids) != len(names) or any(item is not None and (type(item) is not int or item <= 0) for item in ids):
        raise ValueError('Choose valid M/GM contacts for this issue.')
    result_names, result_ids, seen = [], [], set()
    for name, contact_id in zip(names, ids):
        if contact_id is None:
            if name_key(name) not in legacy:
                raise ValueError('Choose each new assignee from the M/GM list.')
            identity = ('legacy', name_key(name))
        else:
            person = contacts.get(contact_id)
            if not person or (not person['active'] and contact_id not in old_ids):
                raise ValueError('This M/GM contact is unavailable. Refresh the list before assigning them.')
            name = person['name']
            identity = ('contact', contact_id)
        if identity not in seen:
            seen.add(identity)
            result_names.append(name)
            result_ids.append(contact_id)
    return result_names, result_ids


def update_contact(db, source_id, target_id, name):
    """Keep issue assignments current when a contact is renamed or combined."""
    for row in db.execute('SELECT id,assigned_to,assignees,assignee_contact_ids FROM maintenance_issues').fetchall():
        issue = dict(zip(('id', 'assigned_to', 'assignees', 'assignee_contact_ids'), row))
        names, ids = issue_names(issue), issue_ids(issue)
        if source_id not in ids and target_id not in ids:
            continue
        result_names, result_ids, seen = [], [], set()
        for old_name, old_id in zip(names, ids):
            new_id = target_id if old_id == source_id else old_id
            new_name = name if new_id == target_id else old_name
            identity = ('contact', new_id) if new_id is not None else ('legacy', name_key(new_name))
            if identity not in seen:
                seen.add(identity)
                result_names.append(new_name)
                result_ids.append(new_id)
        if result_names != names or result_ids != ids:
            db.execute('UPDATE maintenance_issues SET assigned_to=?,assignees=?,assignee_contact_ids=?,revision=revision+1 WHERE id=?',
                       ('; '.join(result_names), json.dumps(result_names), json.dumps(result_ids), issue['id']))
