"""One Dispatch queue for linked maintenance issues and standalone tasks."""
import json
import sqlite3
import uuid
from contextlib import closing
from datetime import date, datetime, timezone

import assignees

ALIASES = {'dispatch','musawer stanikzai','dispatch & musawer stanikzai','musawer stanikzai & dispatch'}


def initialize(db):
    db.executescript('''
        CREATE TABLE IF NOT EXISTS dispatch_contacts (
            contact INTEGER PRIMARY KEY REFERENCES maintenance_contacts(id));
        CREATE TABLE IF NOT EXISTS dispatch_tasks (
            id INTEGER PRIMARY KEY, title TEXT NOT NULL, instructions TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'open', priority TEXT NOT NULL DEFAULT 'medium',
            planned_date TEXT NOT NULL DEFAULT '', solved_date TEXT NOT NULL DEFAULT '',
            revision INTEGER NOT NULL DEFAULT 0, request_id TEXT NOT NULL UNIQUE,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
    ''')
    for contact_id,name in db.execute('SELECT id,name FROM maintenance_contacts'):
        if assignees.name_key(name) in ALIASES:
            db.execute('INSERT OR IGNORE INTO dispatch_contacts VALUES(?)',(contact_id,))


def update_contact(db, source_id, target_id):
    old = db.execute('SELECT name FROM maintenance_contacts WHERE id=?',(source_id,)).fetchone()
    if db.execute('SELECT 1 FROM dispatch_contacts WHERE contact=?',(source_id,)).fetchone() or (old and assignees.name_key(old[0]) in ALIASES):
        db.execute('INSERT OR IGNORE INTO dispatch_contacts VALUES(?)',(target_id,))


def contact_ids(db):
    ids = {row[0] for row in db.execute('SELECT contact FROM dispatch_contacts')}
    ids.update(contact_id for contact_id,name in db.execute('SELECT id,name FROM maintenance_contacts') if assignees.name_key(name) in ALIASES)
    return ids


def assigned_issues(db):
    ids = contact_ids(db)
    result = []
    for row in db.execute('SELECT * FROM maintenance_issues WHERE deleted_at IS NULL AND unit IN (SELECT id FROM maintenance_units WHERE deleted_at IS NULL) ORDER BY id DESC'):
        issue = dict(row)
        if ids.intersection(value for value in assignees.issue_ids(issue) if value is not None) or any(assignees.name_key(name) in ALIASES for name in assignees.issue_names(issue)):
            result.append(issue)
    return result


def summary(database):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        count = db.execute("SELECT COUNT(*) FROM dispatch_tasks WHERE status<>'solved'").fetchone()[0]
        count += sum(issue['status']!='solved' for issue in assigned_issues(db))
        return {'pending_count':count}


def read(database):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        units = {}
        for row in db.execute('SELECT id,details FROM maintenance_units WHERE deleted_at IS NULL'):
            details = json.loads(row['details'])
            units[row['id']] = {'id':row['id'],'number':details.get('Units number',''),'name':details.get('Unit name',''),
                'address':', '.join(str(details.get(field,'')).strip() for field in ('Address line 1','Town / City','County','Post code','Country') if str(details.get(field,'')).strip()),
                'postcode':details.get('Post code','')}
        items = [dict(row)|{'kind':'task','unit':None,'attachments':[]} for row in db.execute('SELECT * FROM dispatch_tasks ORDER BY id DESC')]
        files = {}
        for row in db.execute('SELECT id,issue,name,mime,kind FROM maintenance_attachments ORDER BY id'):
            files.setdefault(row['issue'],[]).append(dict(row))
        for issue in assigned_issues(db):
            items.append({key:issue.get(key,'') for key in ('id','instructions','status','priority','planned_date','solved_date','revision','created_at','raised_date')} |
                {'kind':'issue','title':issue['description'],'unit':units.get(issue['unit']), 'attachments':files.get(issue['id'],[])})
        return {'items':items,'units':sorted(units.values(),key=lambda unit:(unit['name'].casefold(),unit['number'])),
                'pending_count':sum(item['status']!='solved' for item in items)}


def normalize(values):
    title = str(values.get('title','')).strip()
    instructions = str(values.get('instructions','')).strip()
    status,priority = values.get('status','open'),values.get('priority','medium')
    if not title or len(title)>5000 or len(instructions)>5000:
        raise ValueError('Enter a task and instructions of up to 5,000 characters each.')
    if status not in ('open','postponed','solved') or priority not in ('low','medium','high','urgent'):
        raise ValueError('Choose a valid status and priority.')
    dates = {}
    for field in ('planned_date','solved_date'):
        value = values.get(field,'')
        if not isinstance(value,str):
            raise ValueError('Choose a valid task date.')
        if value:
            try:
                if date.fromisoformat(value).isoformat()!=value:
                    raise ValueError()
            except ValueError:
                raise ValueError('Choose a valid task date.') from None
        dates[field] = value
    if status=='postponed' and not dates['planned_date']:
        raise ValueError('Choose a planned date for the postponed task.')
    if status=='solved' and (not dates['solved_date'] or dates['solved_date']>date.today().isoformat()):
        raise ValueError('Choose a resolved date of today or earlier.')
    if status!='solved':
        dates['solved_date']=''
    return {'title':title,'instructions':instructions,'status':status,'priority':priority,**dates}


def save(database, task_id, values):
    clean = normalize(values)
    unit_id = values.get('unit_id')
    if task_id is None:
        try:
            request_id = str(uuid.UUID(str(values.get('request_id',''))))
        except ValueError:
            raise ValueError('Reload the form before adding a task.') from None
        with closing(sqlite3.connect(database)) as db:
            for table,kind in (('dispatch_tasks','task'),('maintenance_issues','issue')):
                existing = db.execute('SELECT id FROM '+table+' WHERE request_id=?',(request_id,)).fetchone()
                if existing:
                    return {'kind':kind,'id':existing[0]}
        if unit_id is not None:
            if type(unit_id) is not int or unit_id<=0:
                raise ValueError('Choose a unit from the list.')
            with closing(sqlite3.connect(database)) as db:
                ids = contact_ids(db)
                contacts = db.execute('SELECT id,name FROM maintenance_contacts WHERE active=1 ORDER BY id').fetchall()
                contact = next((row for row in contacts if row[0] in ids),None)
            if not contact:
                raise ValueError('Add or restore Dispatch / Musawer Stanikzai in M/GM before assigning a new unit issue.')
            import maintenance
            issue_id = maintenance.save_issue(database,unit_id,None,{'description':clean['title'],'instructions':clean['instructions'],
                'assignees':[contact[1]],'assignee_contact_ids':[contact[0]],'priority':clean['priority'],'planned_date':clean['planned_date'],
                'status':clean['status'],'solved_date':clean['solved_date'],'request_id':request_id})
            return {'kind':'issue','id':issue_id}
    with closing(sqlite3.connect(database)) as db,db:
        db.execute('BEGIN IMMEDIATE')
        if task_id is None:
            db.execute('''INSERT INTO dispatch_tasks(title,instructions,status,priority,planned_date,solved_date,request_id)
                VALUES(?,?,?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING''',(*clean.values(),request_id))
            task_id = db.execute('SELECT id FROM dispatch_tasks WHERE request_id=?',(request_id,)).fetchone()[0]
        else:
            if unit_id is not None:
                raise ValueError('A standalone task cannot be changed into a unit issue. Add a new unit task instead.')
            if type(values.get('revision')) is not int:
                raise ValueError('Reload this task before updating it.')
            changed = db.execute('''UPDATE dispatch_tasks SET title=?,instructions=?,status=?,priority=?,planned_date=?,solved_date=?,revision=revision+1
                WHERE id=? AND revision=?''',(*clean.values(),task_id,values['revision'])).rowcount
            if not changed:
                return False
    return {'kind':'task','id':task_id}


def update_issue(database, issue_id, values):
    with closing(sqlite3.connect(database)) as db,db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN IMMEDIATE')
        previous = next((issue for issue in assigned_issues(db) if issue['id']==issue_id),None)
        if not previous or type(values.get('revision')) is not int or previous['revision']!=values['revision']:
            return False
        clean = normalize({'title':previous['description'],'instructions':previous['instructions'],'priority':previous['priority'],
            'status':values.get('status'),'planned_date':values.get('planned_date',previous['planned_date']),'solved_date':values.get('solved_date','')})
        if clean['status']=='postponed' and (clean['planned_date']!=previous['planned_date'] or previous['status']!='postponed') and clean['planned_date']<=date.today().isoformat():
            raise ValueError('Choose a new planned date after today when postponing an issue.')
        operation = json.loads(previous['operation']) if previous.get('operation') else None
        completed_at = (previous.get('lifecycle_completed_at') if previous['status'] == 'solved' and previous.get('lifecycle_completed_at') else datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')) if clean['status'] == 'solved' and operation and operation['type'] in ('opening', 'closing') else None
        db.execute('UPDATE maintenance_issues SET status=?,planned_date=?,solved_date=?,lifecycle_completed_at=?,revision=revision+1 WHERE id=?',
                   (clean['status'],clean['planned_date'],clean['solved_date'],completed_at,issue_id))
    return {'kind':'issue','id':issue_id}
