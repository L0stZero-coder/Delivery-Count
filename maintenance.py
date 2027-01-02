"""Unit records and maintenance issue histories, stored with the delivery database."""
import csv
import travel
import unit_records
import assignees
import route_planner
import dispatch_tasks
import hashlib
from decimal import Decimal, InvalidOperation
import json
import re
import sqlite3
import uuid
from contextlib import closing
from datetime import date, datetime, timezone


def read_kiosk_types(database):
    with closing(sqlite3.connect(database)) as db:
        names = [json.loads(row[0]).get('Kiosk type', '') for row in db.execute('SELECT details FROM maintenance_units WHERE deleted_at IS NULL')]
        names.extend(row[0] for row in db.execute('SELECT name FROM maintenance_kiosk_types'))
    unique = {}
    for value in names:
        name = ' '.join(str(value or '').split())
        if name:
            unique.setdefault(name.casefold(), name)
    return sorted(unique.values(), key=lambda name: [int(part) if part.isdigit() else part.casefold() for part in re.split(r'(\d+)', name)])


def add_kiosk_type(database, values):
    name = ' '.join(str(values.get('name', '')).split())
    if not name or len(name) > 500:
        raise ValueError('Enter a kiosk type under 500 characters.')
    existing = next((value for value in read_kiosk_types(database) if value.casefold() == name.casefold()), None)
    if existing:
        return dict(name=existing, kiosk_types=read_kiosk_types(database))
    with closing(sqlite3.connect(database)) as db, db:
        db.execute('INSERT OR IGNORE INTO maintenance_kiosk_types(id,name) VALUES(?,?)', (name.casefold(), name))
    return dict(name=name, kiosk_types=read_kiosk_types(database))

UNIT_FIELDS = (
    "Units number", "Unit in-charge", "Manager", "GM", "Issue", "Who can do it", "When",
    "postponded", "TG/PRTNR", "Address line 1", "Town / City", "County", "Post code",
    "Country", "Kiosk type", "Virtual view link", "Unit name",
)
CONTACT_UNIT_FIELDS = {"manager": "Manager", "gm": "GM"}
CONTACT_ROLES = (*CONTACT_UNIT_FIELDS, "maintenance")


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS maintenance_fuel (
            id INTEGER PRIMARY KEY CHECK(id=1), price_per_litre TEXT NOT NULL,
            effective_date TEXT NOT NULL, source TEXT NOT NULL, revision INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS maintenance_mileage (
            id INTEGER PRIMARY KEY CHECK(id=1), rate_per_mile TEXT NOT NULL, revision INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS maintenance_units (
            id INTEGER PRIMARY KEY, unit_key TEXT NOT NULL UNIQUE, details TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS maintenance_contacts (
            id INTEGER PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('manager','gm','maintenance')),
            name TEXT NOT NULL, name_key TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 0,
            UNIQUE(role,name_key)
        );
        CREATE TABLE IF NOT EXISTS maintenance_migrations (name TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS maintenance_unit_photos (
            unit INTEGER PRIMARY KEY REFERENCES maintenance_units(id), name TEXT NOT NULL,
            mime TEXT NOT NULL, content BLOB NOT NULL, digest TEXT NOT NULL,
            revision INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS maintenance_kiosk_types (id TEXT PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS maintenance_issues (
            id INTEGER PRIMARY KEY, unit INTEGER NOT NULL REFERENCES maintenance_units(id),
            description TEXT NOT NULL, assigned_to TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL, planned_date TEXT NOT NULL DEFAULT '',
            solved_date TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0,
            request_id TEXT NOT NULL UNIQUE,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        );
        CREATE INDEX IF NOT EXISTS maintenance_unit_issues ON maintenance_issues(unit, id);
        CREATE TABLE IF NOT EXISTS maintenance_attachments (
            id INTEGER PRIMARY KEY, issue INTEGER NOT NULL REFERENCES maintenance_issues(id),
            name TEXT NOT NULL, mime TEXT NOT NULL, kind TEXT NOT NULL,
            content BLOB NOT NULL, digest TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            UNIQUE(issue, digest, kind)
        );
    """)
    expand_contact_roles(db)
    route_planner.initialize(db)
    additions = {
        "maintenance_units": {"revision": "INTEGER NOT NULL DEFAULT 0", "request_id": "TEXT", "deleted_at": "TEXT", "deleted_by": "TEXT"},
        "maintenance_issues": {"lifecycle_completed_at":"TEXT", "operation":"TEXT", "deleted_at":"TEXT", "deleted_by":"TEXT",
            "assignees": "TEXT",
            "assignee_contact_ids": "TEXT",
            "travel": "TEXT",
            "instructions": "TEXT NOT NULL DEFAULT ''",
            "raised_date": "TEXT NOT NULL DEFAULT ''",
            "parts": "TEXT",
            "parts_used": "TEXT NOT NULL DEFAULT ''",
            "parts_cost_pence": "INTEGER",
            "parts_net_cost_pence": "INTEGER",
            "parts_vat_rate_bp": "INTEGER NOT NULL DEFAULT 0",
            "parts_vat_pence": "INTEGER",
            "priority": "TEXT NOT NULL DEFAULT 'medium'",
            "cost_pence": "INTEGER",
            "contractor": "TEXT NOT NULL DEFAULT ''",
            "contractor_contact": "TEXT NOT NULL DEFAULT ''",
            "invoice_reference": "TEXT NOT NULL DEFAULT ''",
        },
    }
    for table, columns in additions.items():
        existing = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
        for column, definition in columns.items():
            if column not in existing:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")

    db.execute("CREATE UNIQUE INDEX IF NOT EXISTS maintenance_unit_request ON maintenance_units(request_id)")
    seed_contacts(db)
    assignees.initialize(db)
    dispatch_tasks.initialize(db)


def expand_contact_roles(db):
    schema = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='maintenance_contacts'").fetchone()[0]
    if "'maintenance'" in schema:
        return
    # Rebuild the CHECK constraint while preserving IDs used by issue assignments.
    db.execute("SAVEPOINT contact_roles")
    try:
        db.execute("""CREATE TABLE maintenance_contacts_expanded (
            id INTEGER PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('manager','gm','maintenance')),
            name TEXT NOT NULL, name_key TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 0,
            UNIQUE(role,name_key))""")
        db.execute("INSERT INTO maintenance_contacts_expanded SELECT id,role,name,name_key,phone,active,revision FROM maintenance_contacts")
        db.execute("DROP TABLE maintenance_contacts")
        db.execute("ALTER TABLE maintenance_contacts_expanded RENAME TO maintenance_contacts")
    except Exception:
        db.execute("ROLLBACK TO contact_roles")
        raise
    finally:
        db.execute("RELEASE contact_roles")


def contact_key(value):
    return " ".join(value.split()).casefold()


def seed_contacts(db):
    if db.execute("SELECT 1 FROM maintenance_migrations WHERE name='contacts-seeded'").fetchone():
        return
    rows = db.execute("SELECT details FROM maintenance_units").fetchall()
    if not rows:
        return
    for row in rows:
        details = json.loads(row[0])
        for field,role in (("Manager","manager"),("GM","gm")):
            name = details.get(field, "").strip()
            if name:
                db.execute("INSERT INTO maintenance_contacts(role,name,name_key) VALUES(?,?,?) ON CONFLICT(role,name_key) DO NOTHING",(role,name,contact_key(name)))
    db.execute("INSERT INTO maintenance_migrations(name) VALUES('contacts-seeded')")


def read_contacts(database):
    with closing(sqlite3.connect(database)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        assignments = {}
        for unit in db.execute("SELECT id,details FROM maintenance_units"):
            details = json.loads(unit["details"])
            for field,role in (("Manager","manager"),("GM","gm")):
                assignments.setdefault((role,contact_key(details.get(field,""))),[]).append(unit["id"])
        return [dict(row) | {"unit_ids":assignments.get((row["role"],row["name_key"]),[])}
                for row in db.execute("SELECT * FROM maintenance_contacts ORDER BY name COLLATE NOCASE,id")]


def save_contact(database, contact_id, values):
    role = values.get("role")
    name = " ".join(str(values.get("name","")).split())
    phone = str(values.get("phone","")).strip()
    selected = values.get("unit_ids",[])
    revisions = values.get("unit_revisions",{})
    if role not in CONTACT_ROLES or not name or len(name)>200:
        raise ValueError("Choose Manager, General Manager or Maintenance and enter a name of up to 200 characters.")
    if not re.fullmatch(r"[+()\d\s.\-]{3,60}",phone) or len(re.sub(r"\D","",phone))<3:
        raise ValueError("Enter a valid phone number, including its area or country code.")
    if not isinstance(selected,list) or any(type(item) is not int for item in selected) or not isinstance(revisions,dict):
        raise ValueError("Choose valid units for this contact.")
    selected = set(selected)
    if role == "maintenance" and selected:
        raise ValueError("Assign Maintenance contacts to issues through Who can do it.")
    key = contact_key(name)
    field = CONTACT_UNIT_FIELDS.get(role)
    with closing(sqlite3.connect(database)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN IMMEDIATE")
        old = db.execute("SELECT * FROM maintenance_contacts WHERE id=?",(contact_id,)).fetchone() if contact_id else None
        if contact_id and (not old or not old["active"] or old["revision"]!=values.get("revision")):
            return False
        if old and old["role"]!=role:
            raise ValueError("Keep this contact's role or create a separate contact for the other role.")
        duplicate = db.execute("SELECT * FROM maintenance_contacts WHERE role=? AND name_key=? AND id<>?",(role,key,contact_id or 0)).fetchone()
        if duplicate:
            if old:
                merge_revision=values.get("merge_revision")
                if merge_revision is not None and merge_revision!=duplicate["revision"]:
                    return False
            elif duplicate["active"] and duplicate["name"]==name and duplicate["phone"]==phone:
                # A repeated create request may safely return the existing contact.
                current_units = {row["id"] for row in db.execute("SELECT id,details FROM maintenance_units") if contact_key(json.loads(row["details"]).get(field,""))==key}
                if current_units==selected:
                    return duplicate["id"]
                raise ValueError("That name already exists for this role. Edit or restore the existing contact.")
            else:
                raise ValueError("That name already exists for this role. Edit or restore the existing contact.")
        unit_rows = db.execute("SELECT id,details,revision FROM maintenance_units").fetchall() if field else []
        if not selected.issubset({row["id"] for row in unit_rows}):
            raise ValueError("One of these units no longer exists. Reload the page.")
        if old and duplicate:
            # Keep the existing entry's assignments when a renamed contact is combined with it.
            selected.update(unit["id"] for unit in unit_rows if contact_key(json.loads(unit["details"]).get(field,""))==duplicate["name_key"])
        changes = []
        for unit in unit_rows:
            details = json.loads(unit["details"])
            current = details.get(field,"")
            desired = name if unit["id"] in selected else "" if old and contact_key(current)==old["name_key"] else current
            if current != desired:
                if revisions.get(str(unit["id"])) != unit["revision"]:
                    return False
                details[field]=desired
                changes.append((json.dumps(details),unit["id"]))
        if old:
            assignees.update_contact(db, old["id"], duplicate["id"] if duplicate else old["id"], name)
            dispatch_tasks.update_contact(db,old['id'],duplicate['id'] if duplicate else old['id'])
        if old and duplicate:
            db.execute("UPDATE maintenance_contacts SET name=?,phone=?,active=1,revision=revision+1 WHERE id=?",(name,phone,duplicate["id"]))
            db.execute("UPDATE maintenance_contacts SET active=0,revision=revision+1 WHERE id=?",(contact_id,))
            contact_id=duplicate["id"]
        elif old:
            db.execute("UPDATE maintenance_contacts SET name=?,name_key=?,phone=?,revision=revision+1 WHERE id=?",(name,key,phone,contact_id))
        else:
            contact_id = db.execute("INSERT INTO maintenance_contacts(role,name,name_key,phone) VALUES(?,?,?,?)",(role,name,key,phone)).lastrowid
        db.executemany("UPDATE maintenance_units SET details=?,revision=revision+1 WHERE id=?",changes)
    return contact_id


def set_contact_active(database, contact_id, values):
    active = values.get("active")
    if type(active) is not bool or type(values.get("revision")) is not int:
        raise ValueError("Reload the contact before changing its status.")
    with closing(sqlite3.connect(database)) as db, db:
        db.row_factory=sqlite3.Row
        db.execute("BEGIN IMMEDIATE")
        contact=db.execute("SELECT * FROM maintenance_contacts WHERE id=?",(contact_id,)).fetchone()
        if not contact or contact["revision"]!=values["revision"]:
            return False
        if not active and contact["role"] in CONTACT_UNIT_FIELDS:
            field=CONTACT_UNIT_FIELDS[contact["role"]]
            for unit in db.execute("SELECT id,details FROM maintenance_units").fetchall():
                details=json.loads(unit["details"])
                if contact_key(details.get(field,""))==contact["name_key"]:
                    details[field]=""
                    db.execute("UPDATE maintenance_units SET details=?,revision=revision+1 WHERE id=?",(json.dumps(details),unit["id"]))
        db.execute("UPDATE maintenance_contacts SET active=?,revision=revision+1 WHERE id=?",(int(active),contact_id))
    return True


def sync_unit_contacts(db, details):
    for field,role in (("Manager","manager"),("GM","gm")):
        name=details.get(field,"")
        if not name:
            continue
        row=db.execute("SELECT name,active FROM maintenance_contacts WHERE role=? AND name_key=?",(role,contact_key(name))).fetchone()
        if row and not row[1]:
            raise ValueError("This contact was removed. Choose an active contact or leave the field blank.")
        if row:
            details[field]=row[0]
        else:
            db.execute("INSERT INTO maintenance_contacts(role,name,name_key) VALUES(?,?,?)",(role,name,contact_key(name)))


def import_units(database, source):
    with open(source, encoding="utf-8-sig", newline="") as stream:
        rows = [{k.strip(): (v or "").strip() for k, v in row.items()} for row in csv.DictReader(stream)]
    with closing(sqlite3.connect(database)) as db, db:
        initialize(db)
        for row in rows:
            number = row.get("Units number", "")
            if not number:
                raise ValueError("Every unit needs a unit number.")
            db.execute("INSERT INTO maintenance_units(unit_key, details) VALUES (?, ?) ON CONFLICT(unit_key) DO NOTHING",
                       (number.casefold(), json.dumps(row)))
        seed_contacts(db)
    return len(rows)


def read_units(database):
    with closing(sqlite3.connect(database)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        attachments = {}
        for row in db.execute("SELECT id, issue, name, mime, kind, length(content) AS size, created_at FROM maintenance_attachments ORDER BY id"):
            attachments.setdefault(row["issue"], []).append(dict(row))
        issues = {}
        photos = {row["unit"]:dict(row) for row in db.execute("SELECT unit,name,mime,digest,revision,length(content) AS size FROM maintenance_unit_photos")}
        charges = route_planner.issue_charges(db)
        for row in db.execute("SELECT * FROM maintenance_issues WHERE deleted_at IS NULL ORDER BY id DESC"):
            record = dict(row)
            record["assignees"] = assignees.issue_names(record)
            record["assigned_to"] = "; ".join(record["assignees"])
            record["assignee_contact_ids"] = assignees.issue_ids(record)
            record["raised_date"] = record["raised_date"] or record["created_at"][:10]
            record["travel"] = json.loads(record["travel"]) if record["travel"] else None
            record["route_charges"] = charges.get(record['id'],[])
            record['recorded_route_cost_pence'] = sum(charge['cost_pence'] for charge in record['route_charges'])
            disabled=record['travel'] and record['travel'].get('billing_method')=='saved_route' and not record['travel'].get('enabled')
            record['route_cost_pence'] = 0 if disabled else record['recorded_route_cost_pence']
            record['travel_cost_pence'] = record['route_cost_pence'] if record['route_charges'] else travel.trip_cost(record['travel'])
            record['travel_source'] = 'saved_route' if record['route_charges'] else 'issue' if record['travel'] else 'none'
            record["parts"] = json.loads(record["parts"]) if record["parts"] is not None else legacy_parts(record)
            record["operation"] = json.loads(record["operation"]) if record["operation"] else None
            if record['operation'] and record['operation'].get('maintenance_staff'):
                for person in record['operation']['maintenance_staff']:
                    contact = db.execute('SELECT name FROM maintenance_contacts WHERE id=?', (person['contact_id'],)).fetchone()
                    if contact:
                        person['name'] = contact[0]
            record["parts_incomplete"] = any(part["unit_cost_pence"] is None for part in record["parts"])
            record["final_cost_pence"] = None if record["parts_incomplete"] or (record["cost_pence"] is None and record["parts_cost_pence"] is None and not record["travel"] and not record['route_charges'] and not record["operation"]) else (record["cost_pence"] or 0) + (record["parts_cost_pence"] or 0) + record["travel_cost_pence"] + unit_records.cost(record["operation"])
            issues.setdefault(row["unit"], []).append(record | {"attachments": attachments.get(row["id"], [])})
        return [{"id": row["id"], "revision": row["revision"], "unit_status":unit_records.unit_status(issues.get(row["id"], [])), "details": json.loads(row["details"]), "photo":photos.get(row["id"]),
                 "issues": issues.get(row["id"], [])}
                for row in db.execute("SELECT * FROM maintenance_units WHERE deleted_at IS NULL ORDER BY id")]


def read_deleted_units(database):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory=sqlite3.Row
        return [dict(id=row['id'],revision=row['revision'],details=json.loads(row['details']),deleted_at=row['deleted_at'],deleted_by=row['deleted_by'],issue_count=row['issue_count']) for row in db.execute('SELECT u.*, (SELECT COUNT(*) FROM maintenance_issues i WHERE i.unit=u.id) AS issue_count FROM maintenance_units u WHERE u.deleted_at IS NOT NULL ORDER BY u.deleted_at DESC')]


def set_unit_deleted(database, unit_id, values, deleted, actor):
    if not actor or not actor.get('is_admin'):raise PermissionError('Only an administrator can delete or restore units.')
    with closing(sqlite3.connect(database)) as db,db:
        db.execute('BEGIN IMMEDIATE')
        row=db.execute('SELECT revision,deleted_at FROM maintenance_units WHERE id=?',(unit_id,)).fetchone()
        if not row or type(values.get('revision')) is not int or row[0]!=values['revision']:return False
        if bool(row[1])==deleted:raise ValueError('This unit is already deleted.' if deleted else 'This unit has already been restored.')
        db.execute('UPDATE maintenance_units SET deleted_at=?,deleted_by=?,revision=revision+1 WHERE id=?',(datetime.now(timezone.utc).isoformat() if deleted else None,actor['username'] if deleted else None,unit_id))
    return True


def valid_date(value):
    if value and (not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) or date.fromisoformat(value).isoformat() != value):
        raise ValueError("Enter a valid date.")
    return value


def money_pence(value):
    text = str(value).strip()
    if not text:
        return None
    try:
        amount = Decimal(text)
        if not amount.is_finite() or amount < 0 or amount > 999999999 or amount.as_tuple().exponent < -2:
            raise ValueError()
        return int(amount * 100)
    except (InvalidOperation, ValueError):
        raise ValueError("Enter a non-negative GBP cost with up to two decimal places.") from None


def legacy_parts(record):
    if not record["parts_used"] and record["parts_cost_pence"] is None:
        return []
    return [{"name": record["parts_used"] or "Previously recorded parts",
             "quantity": 1, "unit_cost_pence": record["parts_cost_pence"]}]


def parse_parts(values):
    if not isinstance(values, list) or len(values) > 100:
        raise ValueError("Use up to 100 parts.")
    parts = []
    for item in values:
        if not isinstance(item, dict):
            raise ValueError("Enter valid part details.")
        name = str(item.get("name", "")).strip()
        quantity = item.get("quantity")
        if not name or len(name) > 500 or isinstance(quantity, bool) or not isinstance(quantity, int) or not 1 <= quantity <= 1000000:
            raise ValueError("Each part needs a name and a positive whole-number quantity.")
        parts.append({"name":name, "quantity":quantity, "unit_cost_pence":money_pence(item.get("unit_cost", ""))})
    return parts


def save_issue(database, unit_id, issue_id, values):
    description = str(values.get("description", "")).strip()
    assigned = str(values.get("assigned_to", "")).strip()
    names=assignees.normalize_names(values["assignees"]) if "assignees" in values else assignees.normalize_names([assigned] if assigned else [])
    status = values.get("status", "open")
    planned = valid_date(str(values.get("planned_date", "")))
    solved = valid_date(str(values.get("solved_date", "")))
    if not description or len(description) > 5000 or ("assignees" not in values and len(assigned) > 200):
        raise ValueError("Enter an issue of up to 5,000 characters and an assignee of up to 200 characters.")
    if status not in ("open", "postponed", "solved"):
        raise ValueError("Choose Open, Postponed or Resolved.")
    if status == "postponed" and not planned:
        raise ValueError("Set a planned resolution date for a postponed issue.")
    if status == "solved" and (not solved or solved > date.today().isoformat()):
        raise ValueError("Set the resolved date to today or an earlier date.")
    if status != "solved":
        solved = ""
    priority = values.get("priority", "medium")
    if priority not in ("low", "medium", "high", "urgent"):
        raise ValueError("Choose a valid priority.")
    if issue_id and "operation" not in values:
        with closing(sqlite3.connect(database)) as operation_db:
            old_operation = operation_db.execute("SELECT operation FROM maintenance_issues WHERE id=? AND unit=?", (issue_id, unit_id)).fetchone()
            operation = json.loads(old_operation[0]) if old_operation and old_operation[0] else None
    else:
        raw_operation = values.get("operation")
        if isinstance(raw_operation, dict) and isinstance(raw_operation.get('maintenance_staff'), list):
            with closing(sqlite3.connect(database)) as staff_db:
                people = {row[0]: dict(id=row[0], name=row[1], active=row[2]) for row in staff_db.execute('SELECT id,name,active FROM maintenance_contacts')}
                old = staff_db.execute('SELECT operation FROM maintenance_issues WHERE id=? AND unit=?', (issue_id, unit_id)).fetchone() if issue_id else None
                previous_operation = json.loads(old[0]) if old and old[0] else {}
            allowed = {person['contact_id'] for person in previous_operation.get('maintenance_staff', [])}
            clean_staff = []
            for person in raw_operation['maintenance_staff']:
                contact = people.get(person.get('contact_id')) if isinstance(person, dict) else None
                if not contact or not (contact['active'] or contact['id'] in allowed):
                    raise ValueError('Choose available maintenance staff from M/GM.')
                clean_staff.append(dict(person, name=contact['name']))
            raw_operation = dict(raw_operation, maintenance_staff=clean_staff)
        operation = unit_records.normalize(raw_operation)
    if operation and operation['type'] == 'closing' and (values.get('parts') or values.get('parts_cost') or values.get('parts_used')):
        raise ValueError('Closing records do not have an assets list.')
    operation_json = json.dumps(operation) if operation else None
    cost_pence = money_pence(values.get("cost", ""))
    parts_cost = money_pence(values.get("parts_cost", ""))
    instructions = str(values.get("instructions", "")).strip()
    parts_used = str(values.get("parts_used", "")).strip()
    parts_json = None
    if "parts" in values:
        parts = parse_parts(values["parts"])
        parts_json = json.dumps(parts)
        parts_used = ", ".join(part["name"] for part in parts)
        parts_cost = None if not parts or any(part["unit_cost_pence"] is None for part in parts) else sum(part["quantity"] * part["unit_cost_pence"] for part in parts)
        if unit_records.cost(operation) + (parts_cost or 0) + (cost_pence or 0) > 9007199254740991:
            raise ValueError("The final cost is too large.")
    old_vat = 0
    if issue_id and "parts_vat_rate" not in values:
        with closing(sqlite3.connect(database)) as vat_db:
            existing_vat = vat_db.execute("SELECT parts_vat_rate_bp FROM maintenance_issues WHERE id=? AND unit=?", (issue_id,unit_id)).fetchone()
            old_vat = (existing_vat[0] or 0) if existing_vat else 0
    vat_rate = money_pence(values.get("parts_vat_rate", str(Decimal(old_vat)/100))) or 0
    if vat_rate > 10000:
        raise ValueError("Parts VAT must be between 0 and 100 percent.")
    parts_net = parts_cost
    parts_vat = None if parts_net is None else (parts_net * vat_rate + 5000) // 10000
    if parts_cost is not None:
        parts_cost += parts_vat
    if unit_records.cost(operation) + (parts_cost or 0) + (cost_pence or 0) > 9007199254740991:
        raise ValueError("The final cost is too large.")
    raised = valid_date(str(values.get("raised_date", date.today().isoformat())))
    if not raised or len(instructions) > 5000 or (parts_json is None and len(parts_used) > 2000):
        raise ValueError("Enter a raised date, instructions up to 5,000 characters and parts up to 2,000 characters.")
    if not re.sub(r"(?m)^\s*\d+\.\s*", "", description).strip():
        raise ValueError("Describe at least one issue.")
    trip = travel.normalize_trip(values.get("travel"))
    if trip and trip.get('billing_method')=='mileage' and any(leg.get('charge_unit_id') not in (None,unit_id) for leg in trip['legs']):
        raise ValueError('Charge standalone travel to this issue’s unit.')
    if not issue_id and unit_records.cost(operation) + (parts_cost or 0) + (cost_pence or 0) + travel.trip_cost(trip) > 9007199254740991:
        raise ValueError("The final cost is too large.")
    trip_json = json.dumps(trip) if trip else None
    extra = tuple(str(values.get(field, "")).strip() for field in ("contractor", "contractor_contact", "invoice_reference"))
    if any(len(value) > 500 for value in extra):
        raise ValueError("Contractor and invoice details must be under 500 characters.")
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM maintenance_units WHERE id=? AND deleted_at IS NULL", (unit_id,)).fetchone():
            raise ValueError("Unit not found.")
        previous={}
        if issue_id:
            old=db.execute("SELECT revision,assigned_to,assignees,assignee_contact_ids,status,lifecycle_completed_at FROM maintenance_issues WHERE id=? AND unit=? AND deleted_at IS NULL",(issue_id,unit_id)).fetchone()
            if not old or old[0]!=values.get("revision"):
                return False
            previous={"assigned_to":old[1],"assignees":old[2],"assignee_contact_ids":old[3]}
            route_cost = db.execute('''SELECT COALESCE(SUM(c.cost_pence),0),COUNT(*) FROM maintenance_route_charges c
                JOIN maintenance_route_trips t ON t.id=c.trip WHERE c.issue=? AND t.active=1''',(issue_id,)).fetchone()
            effective_travel=0 if trip and trip.get('billing_method')=='saved_route' and not trip['enabled'] else route_cost[0] if route_cost[1] else travel.trip_cost(trip)
            if unit_records.cost(operation)+(parts_cost or 0)+(cost_pence or 0)+effective_travel > 9007199254740991:
                raise ValueError('The final cost is too large.')
        names,contact_ids=assignees.resolve(db,names,values.get("assignee_contact_ids"),previous)
        assigned="; ".join(names)
        completed_at = (old[5] if issue_id and old[4] == 'solved' and old[5] else datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')) if status == 'solved' and operation and operation['type'] in ('opening', 'closing') else None
        fields = (description, assigned, status, planned, solved, priority, cost_pence, *extra, instructions, raised, parts_used, parts_cost, parts_json, trip_json,json.dumps(names),json.dumps(contact_ids),parts_net,vat_rate,parts_vat,operation_json,completed_at)
        if issue_id:
            revision = values.get("revision")
            if not isinstance(revision, int):
                raise ValueError("Reload the issue before saving.")
            changed = db.execute("""
                UPDATE maintenance_issues SET description=?, assigned_to=?, status=?, planned_date=?,
                    solved_date=?, priority=?, cost_pence=?, contractor=?, contractor_contact=?, invoice_reference=?, instructions=?, raised_date=?, parts_used=?, parts_cost_pence=?, parts=?, travel=?, assignees=?, assignee_contact_ids=?, parts_net_cost_pence=?, parts_vat_rate_bp=?, parts_vat_pence=?, operation=?, lifecycle_completed_at=?, revision=revision+1 WHERE id=? AND unit=? AND revision=?
            """, (*fields, issue_id, unit_id, revision)).rowcount
            if not changed:
                return False
        else:
            request_id = str(values.get("request_id", ""))
            try:
                uuid.UUID(request_id)
            except ValueError:
                raise ValueError("Reload the page before adding an issue.") from None
            db.execute("""
                INSERT INTO maintenance_issues(unit, description, assigned_to, status, planned_date,
                    solved_date, priority, cost_pence, contractor, contractor_contact, invoice_reference, instructions, raised_date, parts_used, parts_cost_pence, parts, travel, assignees, assignee_contact_ids, parts_net_cost_pence, parts_vat_rate_bp, parts_vat_pence, operation, lifecycle_completed_at, request_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(request_id) DO NOTHING
            """, (unit_id, *fields, request_id))
            issue_id = db.execute("SELECT id FROM maintenance_issues WHERE request_id=?", (request_id,)).fetchone()[0]
    return issue_id


def update_issue_status(database, issue_id, values):
    status = values.get("status")
    revision = values.get("revision")
    if status not in ("solved", "postponed") or type(revision) is not int:
        raise ValueError("Choose Resolved or Postponed and reload the issue before saving.")
    today = date.today().isoformat()
    solved = valid_date(str(values.get("solved_date", ""))) if status == "solved" else ""
    planned = valid_date(str(values.get("planned_date", ""))) if status == "postponed" else ""
    if status == "solved" and (not solved or solved > today):
        raise ValueError("Set the resolved date to today or an earlier date.")
    if status == "postponed" and (not planned or planned <= today):
        raise ValueError("Enter a new planned resolution date after today.")
    with closing(sqlite3.connect(database)) as db, db:
        row = db.execute("SELECT operation FROM maintenance_issues WHERE id=?", (issue_id,)).fetchone()
        operation = json.loads(row[0]) if row and row[0] else None
        completed_at = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z') if status == 'solved' and operation and operation['type'] in ('opening', 'closing') else None
        changed = db.execute("""UPDATE maintenance_issues SET status=?, solved_date=?, lifecycle_completed_at=?,
            planned_date=CASE WHEN ?='postponed' THEN ? ELSE planned_date END,
            revision=revision+1 WHERE id=? AND revision=? AND status<>'solved' AND deleted_at IS NULL AND unit IN (SELECT id FROM maintenance_units WHERE deleted_at IS NULL)""",
            (status,solved,completed_at,status,planned,issue_id,revision)).rowcount
    return bool(changed)


def save_unit(database, unit_id, values):
    details = values.get("details")
    revision = values.get("revision")
    if not isinstance(details, dict) or (unit_id is not None and not isinstance(revision, int)):
        raise ValueError("Invalid unit information.")
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if unit_id is None:
            expected_fields = set(UNIT_FIELDS)
        else:
            row = db.execute("SELECT details,revision FROM maintenance_units WHERE id=? AND deleted_at IS NULL", (unit_id,)).fetchone()
            if not row:
                raise ValueError("Unit not found.")
            expected_fields = set(json.loads(row[0]))
            if row[1]!=revision:
                return False
        if set(details) != expected_fields or any(not isinstance(v, str) or len(v) > 2000 for v in details.values()):
            raise ValueError("Keep all unit fields and use up to 2,000 characters per field.")
        details = {k: v.strip() for k, v in details.items()}
        if not details["Units number"]:
            raise ValueError("Unit number is required.")
        if unit_id is None:
            request_id = str(values.get("request_id", ""))
            try:
                uuid.UUID(request_id)
            except ValueError:
                raise ValueError("Reload the page before adding a unit.") from None
            previous = db.execute("SELECT id, details FROM maintenance_units WHERE request_id=?", (request_id,)).fetchone()
            if previous:
                if json.loads(previous[1]) != details:
                    raise ValueError("This unit has already been saved. Reload to edit it.")
                return previous[0]
            if db.execute("SELECT 1 FROM maintenance_units WHERE unit_key=?", (details["Units number"].casefold(),)).fetchone():
                raise ValueError("That unit number is already in use.")
            planned = valid_date(details["When"]) if details["Issue"] else ""
            postponed = details["postponded"].casefold() in ("yes", "true", "postponed", "1")
            if details["Issue"] and postponed and not planned:
                raise ValueError("Set a planned date for the postponed issue.")
            sync_unit_contacts(db,details)
            created_id = db.execute("INSERT INTO maintenance_units(unit_key, details, request_id) VALUES (?, ?, ?)",
                                    (details["Units number"].casefold(), json.dumps(details), request_id)).lastrowid
            if details["Issue"]:
                db.execute("""INSERT INTO maintenance_issues(unit, description, assigned_to, status, planned_date, request_id)
                           VALUES (?, ?, ?, ?, ?, ?)""",
                           (created_id, details["Issue"], details["Who can do it"],
                            "postponed" if postponed else "open", planned, request_id))
            return created_id
        duplicate = db.execute("SELECT id FROM maintenance_units WHERE unit_key=? AND id<>?",
                               (details["Units number"].casefold(), unit_id)).fetchone()
        if duplicate:
            raise ValueError("That unit number is already in use.")
        sync_unit_contacts(db,details)
        return db.execute("UPDATE maintenance_units SET details=?, unit_key=?, revision=revision+1 WHERE id=? AND revision=?",
                          (json.dumps(details), details["Units number"].casefold(), unit_id, revision)).rowcount > 0


def save_attachment(database, issue_id, name, kind, content):
    if not content or len(content) > 100 * 1024 * 1024:
        raise ValueError("Choose a file up to 100 MB.")
    if kind not in ("photo", "document", "invoice", "completion"):
        raise ValueError("Choose an attachment category.")
    mime = None
    for signature, detected in ((b"%PDF-", "application/pdf"), (b"\x89PNG\r\n\x1a\n", "image/png"),
                                (b"\xff\xd8\xff", "image/jpeg"), (b"GIF87a", "image/gif"), (b"GIF89a", "image/gif")):
        if content.startswith(signature):
            mime = detected
            break
    if content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        mime = "image/webp"
    extension = name.rsplit(".", 1)[-1].casefold()
    if content[4:8] == b"ftyp" and len(content) >= 12:
        brand = content[8:12]
        if extension == "mov" and brand == b"qt  ":
            mime = "video/quicktime"
        elif extension in ("mp4", "m4v", "mov") and brand in (
            b"isom", b"iso2", b"iso3", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42",
            b"avc1", b"M4V ", b"M4VH", b"MSNV", b"dash"
        ):
            mime = "video/mp4"
    if extension == "webm" and content.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in content[:4096]:
        mime = "video/webm"
    if mime is None:
        raise ValueError("Use a PDF, JPG, PNG, GIF, WebP, MP4, M4V, MOV or WebM file.")
    name = name.replace("\\", "/").split("/")[-1].strip()
    if not name or len(name) > 200 or any(ord(c) < 32 for c in name):
        raise ValueError("Choose a valid filename under 200 characters.")
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM maintenance_issues i JOIN maintenance_units u ON u.id=i.unit WHERE i.id=? AND i.deleted_at IS NULL AND u.deleted_at IS NULL", (issue_id,)).fetchone():
            raise ValueError("Issue not found.")
        db.execute("""INSERT INTO maintenance_attachments(issue, name, mime, kind, content, digest)
                   VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(issue, digest, kind) DO NOTHING""",
                   (issue_id, name, mime, kind, content, hashlib.sha256(content).hexdigest()))


def read_attachment(database, attachment_id):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        row = db.execute("SELECT name, mime, content FROM maintenance_attachments WHERE id=?", (attachment_id,)).fetchone()
        return dict(row) if row else None


def save_unit_photo(database, unit_id, name, content, revision):
    if not content or len(content)>10*1024*1024:
        raise ValueError("Choose an image up to 10 MB.")
    mime=None
    for signature,detected in ((b"\x89PNG\r\n\x1a\n","image/png"),(b"\xff\xd8\xff","image/jpeg"),(b"GIF87a","image/gif"),(b"GIF89a","image/gif")):
        if content.startswith(signature):
            mime=detected
            break
    if content[:4]==b"RIFF" and content[8:12]==b"WEBP":
        mime="image/webp"
    if not mime:
        raise ValueError("Choose a JPG, PNG, GIF or WebP image.")
    name=name.replace("\\","/").split("/")[-1].strip()
    if not name or len(name)>200 or any(ord(char)<32 for char in name):
        raise ValueError("Choose a valid image filename of up to 200 characters.")
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM maintenance_units WHERE id=? AND deleted_at IS NULL",(unit_id,)).fetchone():
            raise ValueError("Unit not found.")
        old=db.execute("SELECT revision,digest FROM maintenance_unit_photos WHERE unit=?",(unit_id,)).fetchone()
        current=old[0] if old else 0
        digest=hashlib.sha256(content).hexdigest()
        if revision!=current:
            return bool(old and old[1]==digest)  # Safe retry after a lost upload response.
        db.execute("""INSERT INTO maintenance_unit_photos(unit,name,mime,content,digest,revision) VALUES(?,?,?,?,?,?)
            ON CONFLICT(unit) DO UPDATE SET name=excluded.name,mime=excluded.mime,content=excluded.content,digest=excluded.digest,revision=excluded.revision""",
            (unit_id,name,mime,content,digest,current+1))
    return True


def read_unit_photo(database, unit_id):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory=sqlite3.Row
        row=db.execute("SELECT name,mime,content FROM maintenance_unit_photos WHERE unit=?",(unit_id,)).fetchone()
        return dict(row) if row else None


def set_issue_deleted(database, issue_id, values, deleted, actor):
    if not actor or not actor.get('is_admin'):raise PermissionError('Administrator access required.')
    with closing(sqlite3.connect(database)) as db,db:
        return bool(db.execute('UPDATE maintenance_issues SET deleted_at=?,deleted_by=?,revision=revision+1 WHERE id=? AND revision=?',(datetime.now(timezone.utc).isoformat() if deleted else None,actor['username'] if deleted else None,issue_id,values.get('revision'))).rowcount)

def read_deleted_issues(database):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory=sqlite3.Row
        return [dict(row) for row in db.execute('SELECT id,unit,description,revision FROM maintenance_issues WHERE deleted_at IS NOT NULL')]
