"""Unit records and maintenance issue histories, stored with the delivery database."""
import csv
import travel
import hashlib
from decimal import Decimal, InvalidOperation
import json
import re
import sqlite3
import uuid
from contextlib import closing
from datetime import date

UNIT_FIELDS = (
    "Units number", "Unit in-charge", "Manager", "GM", "Issue", "Who can do it", "When",
    "postponded", "TG/PRTNR", "Address line 1", "Town / City", "County", "Post code",
    "Country", "Kiosk type", "Virtual view link", "Unit name",
)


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
    additions = {
        "maintenance_units": {"revision": "INTEGER NOT NULL DEFAULT 0", "request_id": "TEXT"},
        "maintenance_issues": {
            "travel": "TEXT",
            "instructions": "TEXT NOT NULL DEFAULT ''",
            "raised_date": "TEXT NOT NULL DEFAULT ''",
            "parts": "TEXT",
            "parts_used": "TEXT NOT NULL DEFAULT ''",
            "parts_cost_pence": "INTEGER",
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
    return len(rows)


def read_units(database):
    with closing(sqlite3.connect(database)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        attachments = {}
        for row in db.execute("SELECT id, issue, name, mime, kind, length(content) AS size, created_at FROM maintenance_attachments ORDER BY id"):
            attachments.setdefault(row["issue"], []).append(dict(row))
        issues = {}
        for row in db.execute("SELECT * FROM maintenance_issues ORDER BY id DESC"):
            record = dict(row)
            record["raised_date"] = record["raised_date"] or record["created_at"][:10]
            record["travel"] = json.loads(record["travel"]) if record["travel"] else None
            record["travel_cost_pence"] = travel.trip_cost(record["travel"])
            record["parts"] = json.loads(record["parts"]) if record["parts"] is not None else legacy_parts(record)
            record["parts_incomplete"] = any(part["unit_cost_pence"] is None for part in record["parts"])
            record["final_cost_pence"] = None if record["parts_incomplete"] or (record["cost_pence"] is None and record["parts_cost_pence"] is None and not record["travel"]) else (record["cost_pence"] or 0) + (record["parts_cost_pence"] or 0) + record["travel_cost_pence"]
            issues.setdefault(row["unit"], []).append(record | {"attachments": attachments.get(row["id"], [])})
        return [{"id": row["id"], "revision": row["revision"], "details": json.loads(row["details"]),
                 "issues": issues.get(row["id"], [])}
                for row in db.execute("SELECT * FROM maintenance_units ORDER BY id")]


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
    status = values.get("status", "open")
    planned = valid_date(str(values.get("planned_date", "")))
    solved = valid_date(str(values.get("solved_date", "")))
    if not description or len(description) > 5000 or len(assigned) > 200:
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
        if (parts_cost or 0) + (cost_pence or 0) > 9007199254740991:
            raise ValueError("The final cost is too large.")
    raised = valid_date(str(values.get("raised_date", date.today().isoformat())))
    if not raised or len(instructions) > 5000 or (parts_json is None and len(parts_used) > 2000):
        raise ValueError("Enter a raised date, instructions up to 5,000 characters and parts up to 2,000 characters.")
    if not re.sub(r"(?m)^\s*\d+\.\s*", "", description).strip():
        raise ValueError("Describe at least one issue.")
    trip = travel.normalize_trip(values.get("travel"))
    if (parts_cost or 0) + (cost_pence or 0) + travel.trip_cost(trip) > 9007199254740991:
        raise ValueError("The final cost is too large.")
    trip_json = json.dumps(trip) if trip else None
    extra = tuple(str(values.get(field, "")).strip() for field in ("contractor", "contractor_contact", "invoice_reference"))
    if any(len(value) > 500 for value in extra):
        raise ValueError("Contractor and invoice details must be under 500 characters.")
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM maintenance_units WHERE id=?", (unit_id,)).fetchone():
            raise ValueError("Unit not found.")
        fields = (description, assigned, status, planned, solved, priority, cost_pence, *extra, instructions, raised, parts_used, parts_cost, parts_json, trip_json)
        if issue_id:
            revision = values.get("revision")
            if not isinstance(revision, int):
                raise ValueError("Reload the issue before saving.")
            changed = db.execute("""
                UPDATE maintenance_issues SET description=?, assigned_to=?, status=?, planned_date=?,
                    solved_date=?, priority=?, cost_pence=?, contractor=?, contractor_contact=?, invoice_reference=?, instructions=?, raised_date=?, parts_used=?, parts_cost_pence=?, parts=?, travel=?, revision=revision+1 WHERE id=? AND unit=? AND revision=?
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
                    solved_date, priority, cost_pence, contractor, contractor_contact, invoice_reference, instructions, raised_date, parts_used, parts_cost_pence, parts, travel, request_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        changed = db.execute("""UPDATE maintenance_issues SET status=?, solved_date=?,
            planned_date=CASE WHEN ?='postponed' THEN ? ELSE planned_date END,
            revision=revision+1 WHERE id=? AND revision=? AND status<>'solved'""",
            (status,solved,status,planned,issue_id,revision)).rowcount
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
            row = db.execute("SELECT details FROM maintenance_units WHERE id=?", (unit_id,)).fetchone()
            if not row:
                raise ValueError("Unit not found.")
            expected_fields = set(json.loads(row[0]))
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
        return db.execute("UPDATE maintenance_units SET details=?, unit_key=?, revision=revision+1 WHERE id=? AND revision=?",
                          (json.dumps(details), details["Units number"].casefold(), unit_id, revision)).rowcount > 0


def save_attachment(database, issue_id, name, kind, content):
    if not content or len(content) > 50 * 1024 * 1024:
        raise ValueError("Choose a file up to 50 MB.")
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
        if not db.execute("SELECT 1 FROM maintenance_issues WHERE id=?", (issue_id,)).fetchone():
            raise ValueError("Issue not found.")
        db.execute("""INSERT INTO maintenance_attachments(issue, name, mime, kind, content, digest)
                   VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(issue, digest, kind) DO NOTHING""",
                   (issue_id, name, mime, kind, content, hashlib.sha256(content).hexdigest()))


def read_attachment(database, attachment_id):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        row = db.execute("SELECT name, mime, content FROM maintenance_attachments WHERE id=?", (attachment_id,)).fetchone()
        return dict(row) if row else None
