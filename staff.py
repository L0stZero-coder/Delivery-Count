"""Maintenance staff directory and multiple issue assignees."""
import json
import re
import sqlite3
from contextlib import closing


def name_key(value):
    return " ".join(value.split()).casefold()


def issue_names(issue):
    if issue.get("assignees") is not None:
        return json.loads(issue["assignees"]) if isinstance(issue["assignees"],str) else issue["assignees"]
    name=str(issue.get("assigned_to","")).strip()
    return [name] if name else []


def normalize_names(values):
    if not isinstance(values,list) or len(values)>20:
        raise ValueError("Assign up to 20 staff members to an issue.")
    result=[]
    seen=set()
    for value in values:
        if not isinstance(value,str) or not value.strip() or len(value)>200:
            raise ValueError("Each staff name must contain 1–200 characters.")
        name=" ".join(value.split())
        key=name_key(name)
        if key not in seen:
            seen.add(key)
            result.append(name)
    return result


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS maintenance_staff (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
        phone TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 0)""")
    if db.execute("SELECT 1 FROM maintenance_migrations WHERE name='staff-seeded'").fetchone():
        return
    rows=db.execute("SELECT id,assigned_to,assignees FROM maintenance_issues").fetchall()
    if not rows:
        return
    for issue_id,assigned,assignees in rows:
        names=normalize_names(issue_names({"assigned_to":assigned,"assignees":assignees}))
        canonical=ensure_names(db,names,names)
        db.execute("UPDATE maintenance_issues SET assigned_to=?,assignees=? WHERE id=?",("; ".join(canonical),json.dumps(canonical),issue_id))
    db.execute("INSERT INTO maintenance_migrations(name) VALUES('staff-seeded')")


def ensure_names(db,names,previous=()):
    previous={name_key(name) for name in previous}
    result=[]
    for name in names:
        key=name_key(name)
        row=db.execute("SELECT name,active FROM maintenance_staff WHERE name_key=?",(key,)).fetchone()
        if row:
            if not row[1] and key not in previous:
                raise ValueError(f"{row[0]} was removed. Restore them in Staff before assigning them to another issue.")
            result.append(row[0])
        else:
            db.execute("INSERT INTO maintenance_staff(name,name_key) VALUES(?,?)",(name,key))
            result.append(name)
    return result


def read_staff(database):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory=sqlite3.Row
        return [dict(row) for row in db.execute("SELECT * FROM maintenance_staff ORDER BY name COLLATE NOCASE,id")]


def save_staff(database,staff_id,values):
    name=" ".join(str(values.get("name","")).split())
    phone=str(values.get("phone","")).strip()
    role=str(values.get("role","")).strip()
    if not name or len(name)>200 or len(role)>200:
        raise ValueError("Enter a name and an optional role of up to 200 characters each.")
    if not re.fullmatch(r"[+()\d\s.\-]{3,60}",phone) or len(re.sub(r"\D","",phone))<3:
        raise ValueError("Enter a valid phone number, including its area or country code.")
    key=name_key(name)
    with closing(sqlite3.connect(database)) as db, db:
        db.row_factory=sqlite3.Row
        db.execute("BEGIN IMMEDIATE")
        old=db.execute("SELECT * FROM maintenance_staff WHERE id=?",(staff_id,)).fetchone() if staff_id else None
        if staff_id and (not old or not old["active"] or old["revision"]!=values.get("revision")):
            return False
        duplicate=db.execute("SELECT * FROM maintenance_staff WHERE name_key=? AND id<>?",(key,staff_id or 0)).fetchone()
        if duplicate and not old:
            if duplicate["active"] and duplicate["name"]==name and duplicate["phone"]==phone and duplicate["role"]==role:
                return duplicate["id"]
            raise ValueError("That staff name already exists. Edit or restore the existing staff member.")
        if duplicate and values.get("merge_revision") is not None and values["merge_revision"]!=duplicate["revision"]:
            return False
        if old and old["name"]!=name:
            for row in db.execute("SELECT id,assigned_to,assignees FROM maintenance_issues").fetchall():
                names=issue_names(dict(row))
                if not any(name_key(item)==old["name_key"] or (duplicate and name_key(item)==key) for item in names):
                    continue
                updated=normalize_names([name if name_key(item)==old["name_key"] or (duplicate and name_key(item)==key) else item for item in names])
                db.execute("UPDATE maintenance_issues SET assigned_to=?,assignees=?,revision=revision+1 WHERE id=?",("; ".join(updated),json.dumps(updated),row["id"]))
        if old and duplicate:
            db.execute("UPDATE maintenance_staff SET name=?,phone=?,role=?,active=1,revision=revision+1 WHERE id=?",(name,phone,role,duplicate["id"]))
            db.execute("UPDATE maintenance_staff SET active=0,revision=revision+1 WHERE id=?",(staff_id,))
            staff_id=duplicate["id"]
        elif old:
            db.execute("UPDATE maintenance_staff SET name=?,name_key=?,phone=?,role=?,revision=revision+1 WHERE id=?",(name,key,phone,role,staff_id))
        else:
            staff_id=db.execute("INSERT INTO maintenance_staff(name,name_key,phone,role) VALUES(?,?,?,?)",(name,key,phone,role)).lastrowid
    return staff_id


def set_active(database,staff_id,values):
    active=values.get("active")
    if type(active) is not bool or type(values.get("revision")) is not int:
        raise ValueError("Reload the staff member before changing their status.")
    with closing(sqlite3.connect(database)) as db, db:
        changed=db.execute("UPDATE maintenance_staff SET active=?,revision=revision+1 WHERE id=? AND revision=?",(int(active),staff_id,values["revision"])).rowcount
    return bool(changed)
