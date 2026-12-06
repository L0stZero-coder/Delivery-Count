"""Unit records and maintenance issue histories, stored with the delivery database."""
import csv
import json
import re
import sqlite3
import uuid
from contextlib import closing
from datetime import date

def initialize(db):
    db.executescript("""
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
    """)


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
        issues = {}
        for row in db.execute("SELECT * FROM maintenance_issues ORDER BY id DESC"):
            issues.setdefault(row["unit"], []).append(dict(row))
        return [{"id": row["id"], "details": json.loads(row["details"]),
                 "issues": issues.get(row["id"], [])}
                for row in db.execute("SELECT * FROM maintenance_units ORDER BY id")]


def valid_date(value):
    if value and (not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) or date.fromisoformat(value).isoformat() != value):
        raise ValueError("Enter a valid date.")
    return value


def save_issue(database, unit_id, issue_id, values):
    description = str(values.get("description", "")).strip()
    assigned = str(values.get("assigned_to", "")).strip()
    status = values.get("status", "open")
    planned = valid_date(str(values.get("planned_date", "")))
    solved = valid_date(str(values.get("solved_date", "")))
    if not description or len(description) > 5000 or len(assigned) > 200:
        raise ValueError("Enter an issue of up to 5,000 characters and an assignee of up to 200 characters.")
    if status not in ("open", "postponed", "solved"):
        raise ValueError("Choose Open, Postponed or Solved.")
    if status == "postponed" and not planned:
        raise ValueError("Set a planned resolution date for a postponed issue.")
    if status == "solved" and (not solved or solved > date.today().isoformat()):
        raise ValueError("Set the solved date to today or an earlier date.")
    if status != "solved":
        solved = ""
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM maintenance_units WHERE id=?", (unit_id,)).fetchone():
            raise ValueError("Unit not found.")
        fields = (description, assigned, status, planned, solved)
        if issue_id:
            revision = values.get("revision")
            if not isinstance(revision, int):
                raise ValueError("Reload the issue before saving.")
            changed = db.execute("""
                UPDATE maintenance_issues SET description=?, assigned_to=?, status=?, planned_date=?,
                    solved_date=?, revision=revision+1 WHERE id=? AND unit=? AND revision=?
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
                    solved_date, request_id) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(request_id) DO NOTHING
            """, (unit_id, *fields, request_id))
    return True
