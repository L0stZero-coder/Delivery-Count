from decimal import Decimal,InvalidOperation
import argparse
import os
import hmac
import io
import json
import re
import sqlite3
import sys
import unicodedata
import zipfile
from contextlib import closing
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit, quote

import xlrd
from defusedxml.ElementTree import fromstring
from openpyxl import load_workbook
from openpyxl.utils.cell import range_boundaries

import maintenance
import mobile_phones
import travel
import route_planner
import dispatch_tasks
import deployment
from request_body import decode_chunked
from site_auth import SiteAuth
import account_access

from backup import BACKUPS, start_backup_worker
from box_counts import count_boxes

ROOT = Path(__file__).resolve().parent
INVOICE_ASSETS = {"/"+p.relative_to(ROOT).as_posix():(p.relative_to(ROOT).as_posix(), {".js":"text/javascript", ".mjs":"text/javascript", ".wasm":"application/wasm", ".gz":"application/gzip"}.get(p.suffix,"application/octet-stream")) for p in (ROOT/"vendor"/"invoice").rglob("*") if p.is_file()}
LIMIT = 100 * 1024 * 1024
HEADERS = ("product name", "product model", "qty", "colour")
OPTIONAL_HEADERS = ("box number", "barcode")
COST_HEADERS=("wholesale price","wholesale_price","wholesale cost","wholesale_cost","wh price","wh cost","wh","w price","purchase cost","purchase_cost","purchase price","purchase_price","cost")
IGNORED_HEADERS = set(COST_HEADERS) | {"product image", "w price", "price", "retail price", "wholesale price", "wholesale_price"}
EXTENSIONS = (".xlsx", ".xls", ".xl", ".ods")
ODS_NS = {
    "office": "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
    "table": "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
    "text": "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
}


def label(value):
    return " ".join(unicodedata.normalize("NFKC", str(value if value is not None else "")).split())


def key(value):
    return label(value).casefold()


def normalize_model(value):
    model = label(value)
    model = re.sub(r"\b(?:ip|iphone)(?=\b|\d)", "iPhone", model, flags=re.I)
    model = re.sub(r"\b(?:pad|ipad)\b", "iPad", model, flags=re.I)
    model = re.sub(r"^iPhone\s*", "iPhone ", model)
    if re.match(r"^\d+(?:\.0+)?(?=\b|[eEcC](?:\b|/))", model):
        model = "iPhone " + model
    if model.startswith("iPhone "):
        model = re.sub(r"\b(\d+)\.0+\b", r"\1", model)
    model = re.sub(r"^(?:samsung\s+galaxy|samsung|galaxy|sam)(?=\b|[a-z]?\d)\s*",
                   "Samsung ", model, flags=re.I)
    if re.match(r"^s\s*\d", model, flags=re.I):
        model = "Samsung " + model
    if model.startswith("Samsung "):
        model = re.sub(r"\bs\s*(?=\d)", "S", model, flags=re.I)
    return model.strip()


def normalize_existing_models(db):
    for product_id, name_key, model, colour_key in db.execute(
        "SELECT id, name_key, model, colour_key FROM products ORDER BY id"
    ).fetchall():
        normalized = normalize_model(model)
        target = db.execute(
            "SELECT id FROM products WHERE name_key=? AND model_key=? AND colour_key=?",
            (name_key, key(normalized), colour_key),
        ).fetchone()
        if target and target[0] != product_id:
            db.execute("UPDATE delivery_lines SET product=? WHERE product=?", (target[0], product_id))
            db.execute("UPDATE delivery_activity_lines SET product=? WHERE product=?", (target[0], product_id))
            db.execute("DELETE FROM products WHERE id=?", (product_id,))
        else:
            db.execute("UPDATE products SET model=?, model_key=? WHERE id=?",
                       (normalized, key(normalized), product_id))


def positive_int(value, field):
    if isinstance(value, bool) or not re.fullmatch(r"[0-9]+(?:\.0+)?", str(value).strip()):
        raise ValueError(f"{field} must be a whole number greater than zero.")
    number = int(str(value).strip().split(".")[0])
    if not 0 < number <= 2_147_483_647:
        raise ValueError(f"{field} must be between 1 and 2,147,483,647.")
    return number


def sheet_one(names):
    for name in names:
        if key(name).replace(" ", "") == "sheet1":
            return name
    raise ValueError('The workbook needs a worksheet named "Sheet 1" or "Sheet1".')


def spreadsheet_text(value):
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return "" if value is None else str(value).strip()


def merged_rows(rows, ranges):
    spans = {}
    for start, end, column in ranges:
        if end > start:
            spans.setdefault(start, []).append((end, column))
    active = {}
    for index, original in enumerate(rows):
        row = list(original)
        active = {column: span for column, span in active.items() if span[0] > index}
        for column, (_, value) in active.items():
            if column >= len(row):
                row.extend([None] * (column + 1 - len(row)))
            row[column] = value
        for end, column in spans.get(index, ()):
            if column < len(row):
                active[column] = (end, row[column])
        yield row


def read_rows(rows):
    rows = iter(rows)
    for row in rows:
        if any(label(cell) for cell in row):
            labels = [spreadsheet_text(cell) for cell in row]
            headers = ["product model" if key(cell) == "model" else key(cell) for cell in labels]
            break
    else:
        raise ValueError("Sheet 1 is empty.")
    if any(headers.count(header) != 1 for header in HEADERS):
        raise ValueError("Sheet 1 needs one column each for Product Name, Product Model, QTY and Colour.")
    indexes = [headers.index(header) for header in HEADERS]
    optional = {header: headers.index(header) for header in OPTIONAL_HEADERS if header in headers}
    extras = [(i, labels[i]) for i, header in enumerate(headers)
              if header and header not in (*HEADERS, *OPTIONAL_HEADERS) and header not in IGNORED_HEADERS]
    price_indices=[headers.index(name) for name in COST_HEADERS if name in headers]
    items = {}
    for row_number, row in enumerate(rows, 2):
        if row_number > 50_001:
            raise ValueError("Use at most 50,000 data rows per delivery.")
        name, model, qty, colour = [row[i] if i < len(row) else None for i in indexes]
        if not any(label(cell) for cell in (name, model, qty, colour)):
            continue
        names = (label(name), normalize_model(model), label(colour))
        if not all(names):
            raise ValueError(f"Data row {row_number - 1} needs a product name, model and colour.")
        quantity = positive_int(qty, f"QTY on data row {row_number - 1}")
        def value_at(index):
            return spreadsheet_text(row[index]) if 0 <= index < len(row) else ""

        box, barcode = (value_at(optional.get(header, -1)) for header in OPTIONAL_HEADERS)
        detail_values={heading: value_at(index) for index, heading in extras}
        for price_index in price_indices:
            raw_price=re.sub(r'^(?:£|GBP)\s*','',value_at(price_index).strip().replace(',',''),flags=re.I)
            if re.fullmatch(r'\d+(?:\.\d{1,2})?',raw_price):
                detail_values['__wholesale_unit_pence']=int(Decimal(raw_price)*100);break
        details = json.dumps(detail_values)
        identity = (*map(key, names), box, barcode, details)
        previous = items.get(identity)
        items[identity] = (*previous[:3], previous[3] + quantity) if previous else (*names, quantity)
    if not items:
        raise ValueError("Sheet 1 contains no delivery items.")
    return items


def ods_tag(namespace, name):
    return f"{{{ODS_NS[namespace]}}}{name}"


def ods_rows(content):
    root = fromstring(content)
    sheets = {sheet.get(ods_tag("table", "name"), ""): sheet
              for sheet in root.findall("office:body/office:spreadsheet/table:table", ODS_NS)}
    sheet = sheets[sheet_one(sheets)]
    active = {}
    for row in sheet.iter(ods_tag("table", "table-row")):
        values = []
        spans = {}
        for cell in row:
            if cell.tag not in (ods_tag("table", "table-cell"), ods_tag("table", "covered-table-cell")):
                continue
            value = cell.get(ods_tag("office", "value"))
            if value is None:
                value = cell.get(ods_tag("office", "string-value"))
            if value is None:
                value = " ".join("".join(p.itertext()) for p in cell.findall("text:p", ODS_NS))
            copies = int(cell.get(ods_tag("table", "number-columns-repeated"), "1"))
            copies = min(copies, 16_384 - len(values))
            span = int(cell.get(ods_tag("table", "number-rows-spanned"), "1"))
            if span > 1:
                for column in range(len(values), len(values) + copies):
                    spans[column] = (span, value)
            values.extend([value] * copies)
            if len(values) == 16_384:
                break
        repeats = int(row.get(ods_tag("table", "number-rows-repeated"), "1"))
        if not any(values) and not active and not spans:
            yield []
            continue
        for _ in range(min(repeats, 50_002)):
            active.update(spans)
            expanded = values.copy()
            for column, (_, value) in active.items():
                if column < len(expanded):
                    expanded[column] = value
            yield expanded
            active = {column: (remaining - 1, value) for column, (remaining, value) in active.items()
                      if remaining > 1}


def read_workbook(data, extension):
    try:
        if extension == ".xl":
            extension = ".xlsx" if zipfile.is_zipfile(io.BytesIO(data)) else ".xls"
        if extension == ".xls":
            workbook = xlrd.open_workbook(file_contents=data, on_demand=True, formatting_info=True)
            try:
                sheet = workbook.sheet_by_name(sheet_one(workbook.sheet_names()))
                rows = (sheet.row_values(i) for i in range(sheet.nrows))
                spans = ((start, end, col) for start, end, col, _ in sheet.merged_cells)
                return read_rows(merged_rows(rows, spans))
            finally:
                workbook.release_resources()
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if sum(entry.file_size for entry in archive.infolist()) > 80 * 1024 * 1024:
                raise ValueError("The workbook is too large once expanded.")
            if extension == ".ods":
                return read_rows(ods_rows(archive.read("content.xml")))
            workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
            try:
                sheet = workbook[sheet_one(workbook.sheetnames)]
                sheet.reset_dimensions()
                # Read-only worksheets stream cells but do not expose merged ranges.
                root = fromstring(archive.read(sheet._worksheet_path))
                spans = []
                for cell in root.findall("./{*}mergeCells/{*}mergeCell"):
                    col, start, _, end = range_boundaries(cell.attrib["ref"])
                    spans.append((start - 1, end, col - 1))
                return read_rows(merged_rows(sheet.iter_rows(values_only=True), spans))
            finally:
                workbook.close()
    except ValueError:
        raise
    except Exception as error:
        raise ValueError("Could not read Sheet 1. Check that this is a valid Excel workbook.") from error


def model_sort_key(row):
    return tuple(
        (0, int(part)) if part.isdecimal() else (1, part)
        for part in re.split(r"(\d+)", key(row["model"])) if part
    )


def grouped_history(rows):
    groups = {}
    for row in rows:
        identity = (row["id"], row["product_id"])
        if identity not in groups:
            groups[identity] = {
                field: row[field] for field in ("id", "product_id", "arrival", "status", "boxes", "name", "model", "colour")
            } | {"early_shipment": bool(row["early_shipment"]) if "early_shipment" in row.keys() else False, "qty": 0, "box_number": {}, "barcode": {}, "details": {}, "recorded_box_labels": []}
        group = groups[identity]
        group["qty"] += row["qty"]
        box = row["box_number"]
        group["recorded_box_labels"].append(box)
        if box:
            group["box_number"][box] = group["box_number"].get(box, 0) + row["qty"]
        if row["barcode"]:
            group["barcode"][row["barcode"]] = None
        for heading, value in json.loads(row["details"]).items():
            if heading=="__wholesale_unit_pence":continue
            values = group["details"].setdefault(heading, {})
            if value:
                values[value] = None

    for group in groups.values():
        group["product_box_count"] = count_boxes(group.pop("recorded_box_labels"))
        group["box_quantities"] = list(group["box_number"].items())
        for field in ("box_number", "barcode"):
            group[field] = ", ".join(group[field])
        group["details"] = {heading: ", ".join(values) for heading, values in group["details"].items()}
    return sorted(sorted(groups.values(), key=model_sort_key), key=lambda row: row["arrival"], reverse=True)


def stock_value(db,period):
    total=0;missing=0
    for qty,details in db.execute("SELECT i.qty,i.details FROM delivery_lines i JOIN deliveries d ON d.id=i.delivery WHERE d.status='arrived' AND substr(d.arrival,1,?)=?",(len(period),period)):
        values=json.loads(details or '{}');price=values.get('__wholesale_unit_pence')
        if price is None:
            for name in COST_HEADERS:
                raw=next((str(value) for key_name,value in values.items() if key(key_name)==name),'')
                raw=re.sub(r'^(?:£|GBP)\s*','',raw.strip().replace(',',''),flags=re.I)
                if re.fullmatch(r'\d+(?:\.\d{1,2})?',raw):price=int(Decimal(raw)*100);break
        if not isinstance(price,int) or price<0:missing+=1
        else:total+=qty*price
    return dict(value_pence=None if missing else total,known_value_pence=total,unpriced_lines=missing)


def duplicate_deliveries(db,items):
    def signature(rows):
        totals={}
        for name,model,colour,qty in rows:
            identity=(key(name),key(normalize_model(model)),key(colour));totals[identity]=totals.get(identity,0)+qty
        return sorted(totals.items())
    incoming=signature(items.values());groups={}
    for delivery,name,model,colour,qty in db.execute('SELECT l.delivery,p.name,p.model,p.colour,l.qty FROM delivery_lines l JOIN products p ON p.id=l.product'):
        groups.setdefault(delivery,[]).append((name,model,colour,qty))
    matching={ident for ident,rows in groups.items() if signature(rows)==incoming}
    return [dict(id=ident,arrival=arrival,boxes=boxes) for ident,arrival,boxes in db.execute("SELECT id,arrival,boxes FROM deliveries WHERE status<>'deleted' ORDER BY arrival DESC,id DESC") if ident in matching]


def delivery_box_numbers(db, delivery):
    return [row[0] for row in db.execute(
        "SELECT DISTINCT box_number FROM delivery_lines WHERE delivery=? AND box_number<>'' ORDER BY rowid",
        (delivery,))]


def delivery_box_count(db, delivery, declared):
    labels = (row[0] for row in db.execute(
        "SELECT box_number FROM delivery_lines WHERE delivery=?", (delivery,)))
    return count_boxes(labels, declared)


class Handler(BaseHTTPRequestHandler):
    def handle_one_request(self):
        original = self.rfile
        try:
            super().handle_one_request()
        finally:
            if self.rfile is not original:
                self.rfile.close()
                self.rfile = original

    def parse_request(self):
        if not super().parse_request():
            return False
        path = urlsplit(self.path).path
        token = getattr(self.server,'api_token','')
        if token and (path=='/api' or path.startswith('/api/')) and not hmac.compare_digest(self.headers.get('X-Delivery-Token','').encode(),token.encode()):
            self.close_connection = True
            self.json(401,{'error':'Backend access denied. Check the server-side DELIVERY_API_TOKEN configuration.'})
            return False
        encoding = self.headers.get('Transfer-Encoding')
        auth = getattr(self.server, 'site_auth', None)
        if auth:
            origin = self.headers.get('Origin')
            if self.command not in ('GET','HEAD') and (self.headers.get('Sec-Fetch-Site') == 'cross-site'
                    or origin and urlsplit(origin).netloc != self.headers.get('Host')):
                self.close_connection = True
                self.json(403, {'error':'Open this form on the application website before saving.'})
                return False
            public = {'/healthz','/login','/login.html','/login.js','/style.css','/api-client.js',
                      '/api/auth/login','/api/auth/logout','/api/auth/session'}
            self.app_user=auth.identity(self.headers.get('Cookie'),getattr(self.server,'database',None))
            if path not in public and not self.app_user:
                self.close_connection = True
                if path == '/api' or path.startswith('/api/') or self.command != 'GET':
                    self.json(401, {'error':'Please sign in to continue.','code':'LOGIN_REQUIRED'})
                else:
                    self.send_response(302)
                    self.send_header('Location', '/login?next='+quote(self.path, safe=''))
                    self.send_header('Cache-Control','no-store')
                    self.send_header('Content-Length','0')
                    self.end_headers()
                return False
            if path not in public and self.app_user:
                sections=account_access.api_sections(path,self.command) if path.startswith('/api') else account_access.page_sections(path)
                if sections and not any(account_access.can(self.app_user,section,self.command not in ('GET','HEAD')) for section in sections):
                    self.close_connection=True
                    if path.startswith('/api'):self.json(403,{'error':'Your account does not have permission for this action.','code':'ACCESS_DENIED'})
                    else:
                        self.send_response(302);self.send_header('Location',account_access.public_user(self.app_user)['landing_path']);self.send_header('Cache-Control','no-store');self.send_header('Content-Length','0');self.end_headers()
                    return False
                attachment=re.fullmatch(r'/api/maintenance/attachments/(\d+)',path)
                if attachment and not account_access.can(self.app_user,'unit_maintenance'):
                    with sqlite3.connect(self.server.database) as db:
                        db.row_factory=sqlite3.Row
                        allowed={row['id'] for row in dispatch_tasks.assigned_issues(db)}
                        file=db.execute('SELECT issue FROM maintenance_attachments WHERE id=?',(int(attachment[1]),)).fetchone()
                    if not file or file['issue'] not in allowed:self.close_connection=True;self.json(403,{'error':'You do not have permission to view this attachment.'});return False
        if encoding:
            self.close_connection = True
            if encoding.lower()!='chunked' or self.headers.get('Content-Length') is not None or self.command!='POST':
                self.json(400,{'error':'Invalid upload transfer encoding.'})
                return False
            try:
                self.rfile,length = decode_chunked(self.rfile,LIMIT)
            except (ValueError,OverflowError) as error:
                self.json(413 if isinstance(error,OverflowError) else 400,{'error':str(error)})
                return False
            del self.headers['Transfer-Encoding']
            self.headers['Content-Length'] = str(length)
        return True

    def log_message(self, format, *args):
        if sys.stderr is not None:
            super().log_message(format, *args)

    def reply(self, status, content, mime):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def json(self, status, value):
        self.reply(status, json.dumps(value).encode(), "application/json")

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == '/api/auth/session':
            auth = getattr(self.server,'site_auth',None)
            user=auth.identity(self.headers.get('Cookie'),getattr(self.server,'database',None)) if auth else None
            self.json(200, {'authenticated':bool(user), **(account_access.public_user(user) if user else {})})
            return
        if url.path=='/api/admin/accounts':
            auth=getattr(self.server,'site_auth',None)
            if not auth:self.json(503,{'error':'Application login is not configured.'});return
            self.json(200,{'accounts':[auth.account_summary(row) for row in account_access.rows(self.server.database)],'owner':{'username':auth.config['username'],'is_admin':True},'permission_options':[item for item in account_access.POLICY if not item.get('admin_only')]})
            return
        if url.path=='/healthz':
            self.json(200,{'status':'ok'})
            return
        if url.path=='/api/mobile-phones':
            self.json(200,mobile_phones.read(self.server.database));return
        if url.path.startswith('/api/essentials'):
            self.json(404,{'error':'Essential items has been removed.'});return
        if url.path in ('/api/dispatch','/api/dispatch/summary'):
            self.json(200,dispatch_tasks.summary(self.server.database) if url.path.endswith('/summary') else dispatch_tasks.read(self.server.database))
            return
        job = re.fullmatch(r'/api/maintenance/routes/jobs/([a-f0-9-]{36})',url.path)
        if job:
            result = route_planner.job(job[1])
            self.json(200 if result else 404,result or {'error':'This calculation is no longer available. Calculate the trip again.'})
            return
        if url.path == '/api/maintenance/routes':
            self.json(200,{'trips':route_planner.trips(self.server.database)})
            return
        saved_trip = re.fullmatch(r'/api/maintenance/routes/(\d+)',url.path)
        if saved_trip:
            result = route_planner.trip(self.server.database,int(saved_trip[1]))
            self.json(200 if result else 404,{'trip':result} if result else {'error':'Trip not found.'})
            return
        unit_photo = re.fullmatch(r"/api/maintenance/units/(\d+)/photo",url.path)
        if unit_photo:
            photo=maintenance.read_unit_photo(self.server.database,int(unit_photo[1]))
            if not photo:
                self.json(404,{"error":"No unit image has been uploaded."})
                return
            self.send_response(200)
            self.send_header("Content-Type",photo["mime"])
            self.send_header("Content-Length",str(len(photo["content"])))
            self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Cache-Control","no-store")
            self.end_headers()
            self.wfile.write(photo["content"])
            return
        assets = {"/vendor/xlsx.full.min.js": ("vendor/xlsx.full.min.js", "text/javascript"), "/unit-tracker-import.js": ("unit-tracker-import.js", "text/javascript"), "/unit-tracker": ("unit-tracker.html", "text/html"), "/unit-tracker.html": ("unit-tracker.html", "text/html"), "/unit-tracker.css": ("unit-tracker.css", "text/css"), "/unit-tracker.js": ("unit-tracker.js", "text/javascript"), "/unit-tracker-core.js": ("unit-tracker-core.js", "text/javascript"), "/mobile-names.js": ("mobile-names.js", "text/javascript"),"/mobile-phones": ("mobile-phones.html", "text/html"), "/mobile-phones.html": ("mobile-phones.html", "text/html"), "/mobile-phones.js": ("mobile-phones.js", "text/javascript"), "/mobile-core.js": ("mobile-core.js", "text/javascript"), "/mobile-phones.css": ("mobile-phones.css", "text/css"),"/maintenance": ("maintenance.html", "text/html"), "/maintenance.js": ("maintenance.js", "text/javascript"), "/maintenance.css": ("maintenance.css", "text/css"), "/delivery": ("delivery.html", "text/html"), "/delivery.js": ("delivery.js", "text/javascript"), "/report.js": ("report.js", "text/javascript"), "/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
                  "/unit-admin.js": ("unit-admin.js", "text/javascript"),
                  "/style.css": ("style.css", "text/css"),
                  "/stock-template.js": ("stock-template.js", "text/javascript"),
                  "/date-range.js": ("date-range.js", "text/javascript"),
                  "/multi-filter.js": ("multi-filter.js", "text/javascript"),
                  "/multi-issues.js": ("multi-issues.js", "text/javascript"),
                  "/batch-journey.js": ("batch-journey.js", "text/javascript"),
                  "/van-trips.js": ("van-trips.js", "text/javascript"),
                  "/trip-map.js": ("trip-map.js", "text/javascript"),
                  "/trip-stop-details.js": ("trip-stop-details.js", "text/javascript"),
                  "/trip-stop-details.css": ("trip-stop-details.css", "text/css"),
                  "/api-client.js": ("api-client.js", "text/javascript"),
                  "/trip-map.css": ("trip-map.css", "text/css"),
                  "/trip-print": ("trip-print.html", "text/html"),
                  "/trip-print.js": ("trip-print.js", "text/javascript"),
                  "/trip-print.css": ("trip-print.css", "text/css"),
                  "/dispatch": ("dispatch.html", "text/html"),
                  "/dispatch.js": ("dispatch.js", "text/javascript"),
                  "/dispatch.css": ("dispatch.css", "text/css"),
                  "/dispatch-badge.js": ("dispatch-badge.js", "text/javascript"),
                  "/vendor/leaflet/leaflet.js": ("vendor/leaflet/leaflet.js", "text/javascript"),
                  "/vendor/leaflet/leaflet.css": ("vendor/leaflet/leaflet.css", "text/css"),
                  "/edit": ("edit.html", "text/html"), "/edit.js": ("edit.js", "text/javascript")}
        assets.update({'/login':('login.html','text/html'),'/login.html':('login.html','text/html'),'/login.js':('login.js','text/javascript'),'/admin-settings':('admin-settings.html','text/html'),'/admin-settings.html':('admin-settings.html','text/html'),'/admin-settings.js':('admin-settings.js','text/javascript'),'/admin-settings.css':('admin-settings.css','text/css')})
        assets.update({"/delivery-box-groups.js":("delivery-box-groups.js","text/javascript"),"/maintenance-team.js":("maintenance-team.js","text/javascript"),"/unit-record-core.js":("unit-record-core.js","text/javascript"),"/unit-records.js":("unit-records.js","text/javascript")})
        assets.update(INVOICE_ASSETS)
        assets.update({"/invoice-core.js":("invoice-core.js","text/javascript"),"/invoice-runtime.js":("invoice-runtime.js","text/javascript"),"/invoice-reader.js":("invoice-reader.js","text/javascript")})
        if url.path in assets:
            filename, mime = assets[url.path]
            content = (ROOT / filename).read_bytes()
            if mime == 'text/html' and getattr(self.server,'site_auth',None):
                content = content.replace(b'<html ', b'<html data-auth="required" ', 1)
            self.reply(200, content, mime + "; charset=utf-8")
        elif re.fullmatch(r"/api/maintenance/attachments/\d+", url.path):
            attachment = maintenance.read_attachment(self.server.database, int(url.path.rsplit("/", 1)[1]))
            if attachment is None:
                self.json(404, {"error": "Attachment not found."})
                return
            self.serve_maintenance_attachment(attachment, parse_qs(url.query).get("preview") == ["1"])
        elif url.path == '/api/maintenance/issues/deleted':
            if not getattr(self,'app_user',{}).get('is_admin'):self.json(403,{'error':'Administrator access required.'})
            else:self.json(200,{'issues':maintenance.read_deleted_issues(self.server.database)})
        elif url.path == '/api/maintenance/units/deleted':
            if not getattr(self,'app_user',{}).get('is_admin'):self.json(403,{'error':'Only an administrator can view deleted units.'})
            else:self.json(200,{'units':maintenance.read_deleted_units(self.server.database)})
        elif url.path == "/api/maintenance":
            self.json(200, {"units": maintenance.read_units(self.server.database), "contacts":maintenance.read_contacts(self.server.database), "unit_fields": maintenance.UNIT_FIELDS,"kiosk_types":maintenance.read_kiosk_types(self.server.database), "fuel_settings":travel.fuel_settings(self.server.database),"travel_settings":travel.settings(self.server.database)})
        elif url.path == "/api/deliveries":
            query=parse_qs(url.query)
            summary_month=query.get("summary_month", [date.today().isoformat()[:7]])[0]
            year=query.get("summary_year", [summary_month[:4]])[0]
            if not re.fullmatch(r"\d{4}-(?:0[1-9]|1[0-2])",summary_month) or not re.fullmatch(r"\d{4}",year) or summary_month[:4]!=year:
                self.json(400, {"error":"Choose a valid summary month and year."});return
            with sqlite3.connect(self.server.database) as db:
                db.row_factory = sqlite3.Row
                db.execute("BEGIN")
                monthly_units = db.execute("""
                    SELECT COALESCE(SUM(i.qty), 0) FROM delivery_lines i
                    JOIN deliveries d ON d.id=i.delivery
                    WHERE d.status='arrived' AND substr(d.arrival, 1, 7)=?
                """, (summary_month,)).fetchone()[0]
                monthly_value=stock_value(db,summary_month);yearly_value=stock_value(db,year)
                yearly_deliveries=db.execute("SELECT COUNT(*) FROM deliveries WHERE status='arrived' AND substr(arrival,1,4)=?",(year,)).fetchone()[0]
                yearly_boxes=db.execute("SELECT COALESCE(SUM(boxes),0) FROM deliveries WHERE status='arrived' AND substr(arrival,1,4)=?",(year,)).fetchone()[0]
                yearly_units=db.execute("SELECT COALESCE(SUM(i.qty),0) FROM delivery_lines i JOIN deliveries d ON d.id=i.delivery WHERE d.status='arrived' AND substr(d.arrival,1,4)=?",(year,)).fetchone()[0]
                deliveries = []
                for row in db.execute("SELECT * FROM deliveries WHERE status<>'deleted' ORDER BY arrival DESC, id DESC"):
                    deliveries.append(dict(row) | {"box_numbers": delivery_box_numbers(db, row["id"]),
                        "box_count": delivery_box_count(db, row["id"], row["boxes"])})
            self.json(200, {"deliveries": deliveries, "backup_path": str(BACKUPS), "monthly_arrived_units": monthly_units, "monthly_stock_value":monthly_value,"yearly_stock_value":yearly_value, "yearly_arrived_deliveries":yearly_deliveries,"yearly_arrived_boxes":yearly_boxes,"yearly_arrived_units":yearly_units})
        elif url.path == "/api/activity":
            with sqlite3.connect(self.server.database) as db:
                db.row_factory = sqlite3.Row
                activity = db.execute("""
                    SELECT a.*, (a.undone_at IS NULL AND a.id = (
                        SELECT MAX(id) FROM delivery_activity
                        WHERE delivery=a.delivery AND undone_at IS NULL
                    )) AS can_undo
                    FROM delivery_activity a ORDER BY a.id DESC
                """).fetchall()
            self.json(200, {"activity": [dict(row) for row in activity]})
        elif url.path == "/api/history":
            filters = parse_qs(url.query)
            terms = [key(filters.get(field, [""])[0]) for field in ("name", "colour")]
            with closing(sqlite3.connect(self.server.database)) as db, db:
                db.row_factory = sqlite3.Row
                db.execute("BEGIN")
                early_column='d.early_shipment' if 'early_shipment' in {column[1] for column in db.execute('PRAGMA table_info(deliveries)')} else 'NULL'
                rows = db.execute(f"""
                    SELECT d.id, d.arrival, d.status, d.boxes, {early_column} AS early_shipment, p.id AS product_id,
                           p.name_key || ' ' || p.model_key || ' ' || p.colour_key AS search_text,
                           p.name, p.model, p.colour, i.qty, i.box_number, i.barcode, i.details
                    FROM delivery_lines i JOIN deliveries d ON d.id = i.delivery
                    JOIN products p ON p.id = i.product
                    WHERE d.status<>'deleted' AND instr(p.name_key, ?) > 0 AND instr(p.colour_key, ?) > 0
                    ORDER BY d.arrival DESC, d.id DESC, p.name_key, p.model_key, p.colour_key, i.rowid
                """, terms).fetchall()
                delivery_counts = {
                    row["id"]: delivery_box_count(db, row["id"], row["boxes"])
                    for row in db.execute("SELECT id, boxes FROM deliveries")
                }
                filter_options = {
                    "box_deliveries": [dict(row) for row in db.execute("SELECT id,arrival,boxes FROM deliveries WHERE status='arrived' ORDER BY arrival DESC,id DESC")],
                    "colours": [row[0] for row in db.execute("""SELECT MIN(p.colour) FROM delivery_lines i
                        JOIN products p ON p.id=i.product WHERE p.colour_key<>''
                        GROUP BY p.colour_key ORDER BY p.colour_key""")],
                    "boxes": [row[0] for row in db.execute("SELECT DISTINCT boxes FROM deliveries ORDER BY boxes")],
                }
            start = filters.get("date_from", [""])[0]
            end = filters.get("date_to", [""])[0]
            try:
                for boundary in (start, end):
                    if boundary and (not re.fullmatch(r"\d{4}-\d{2}-\d{2}", boundary)
                                     or date.fromisoformat(boundary).isoformat() != boundary):
                        raise ValueError()
                if start and end and start > end:
                    raise ValueError()
            except ValueError:
                self.json(400, {"error": "Choose valid arrival dates with From on or before To."})
                return
            rows = [row for row in rows if (not start or row["arrival"] >= start)
                    and (not end or row["arrival"] <= end)]
            statuses = {value.strip() for value in filters.get("status", []) if value.strip()}
            if statuses:
                rows = [row for row in rows if row["status"] in statuses]
            delivery_ids = {value.strip() for value in filters.get("delivery", []) if value.strip()}
            if delivery_ids:
                rows = [row for row in rows if str(row["id"]) in delivery_ids]
            boxes = {value.strip() for value in filters.get("boxes", []) if value.strip()}
            if boxes:
                rows = [row for row in rows if str(row["boxes"]) in boxes]
            colours = {key(value) for value in filters.get("colours", []) if value.strip()}
            if colours:
                rows = [row for row in rows if key(row["colour"]) in colours]
            query = key(filters.get("q", [""])[0]).split()
            if query:
                matching_products = {
                    (row["id"], row["product_id"]) for row in rows
                    if all(term in row["search_text"] + " " + key(row["barcode"]) for term in query)
                }
                rows = [row for row in rows if (row["id"], row["product_id"]) in matching_products]
            rows = grouped_history(rows)
            for row in rows:
                row["delivery_box_count"] = delivery_counts[row["id"]]
            self.json(200, {"rows": rows, "total": sum(row["qty"] for row in rows), "filter_options":filter_options})
        else:
            self.json(404, {"error": "Page not found."})

    def edit_delivery(self, delivery_id):
        if self.headers.get("Content-Type") != "application/json":
            self.json(415, {"error": "Expected delivery details as JSON."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 4096:
                raise ValueError("Invalid delivery details.")
            values = json.loads(self.rfile.read(length))
            if not isinstance(values, dict):
                raise ValueError("Invalid delivery details.")
            arrival = str(values.get("arrival", ""))
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", arrival):
                raise ValueError("Enter a valid arrival date.")
            date.fromisoformat(arrival)
            boxes = positive_int(values.get("boxes", ""), "Delivery boxes")
            previous_arrival = str(values.get("previous_arrival", ""))
            previous_boxes = positive_int(values.get("previous_boxes", ""), "Previous delivery boxes")
            with sqlite3.connect(self.server.database) as db:
                db.execute("BEGIN IMMEDIATE")
                previous = db.execute(
                    "SELECT status FROM deliveries WHERE status<>'deleted' AND id=? AND arrival=? AND boxes=?",
                    (delivery_id, previous_arrival, previous_boxes),
                ).fetchone()
                if previous is None:
                    self.json(409, {"error": "This delivery has changed. Reload the page before editing it."})
                    return
                old_status = previous[0]
                status = old_status
                if arrival != previous_arrival and arrival > date.today().isoformat():
                    status = "expected"
                if (arrival, boxes) != (previous_arrival, previous_boxes):
                    db.execute("UPDATE deliveries SET arrival=?, boxes=?, status=? WHERE id=?",
                               (arrival, boxes, status, delivery_id))
                    db.execute("""
                        INSERT INTO delivery_activity(delivery, kind, old_arrival, old_boxes,
                            new_arrival, new_boxes, old_status, new_status)
                        VALUES (?, 'edit', ?, ?, ?, ?, ?, ?)
                    """, (delivery_id, previous_arrival, previous_boxes, arrival, boxes, old_status, status))
                summary = delivery_box_count(db, delivery_id, boxes)
            self.json(200, {"arrival": arrival, "boxes": boxes, "status": status, "box_count": summary})
        except (ValueError, UnicodeDecodeError):
            self.json(400, {"error": "Enter a valid arrival date and a positive whole-number box count."})
        except sqlite3.Error:
            self.json(503, {"error": "Could not save the delivery. Please try again."})

    def undo_activity(self, activity_id):
        if self.headers.get("Content-Type") != "application/json":
            self.json(415, {"error": "Expected a JSON request."})
            return
        try:
            if self.headers.get("Content-Length") != "2" or self.rfile.read(2) != b"{}":
                self.json(400, {"error": "Invalid undo request."})
                return
            with sqlite3.connect(self.server.database) as db:
                db.row_factory = sqlite3.Row
                db.execute("BEGIN IMMEDIATE")
                activity = db.execute("""
                    SELECT * FROM delivery_activity WHERE id=? AND undone_at IS NULL
                    AND id=(SELECT MAX(id) FROM delivery_activity
                            WHERE delivery=(SELECT delivery FROM delivery_activity WHERE id=?)
                            AND undone_at IS NULL)
                """, (activity_id, activity_id)).fetchone()
                if activity is None:
                    self.json(409, {"error": "Only the latest change for a delivery can be undone. Refresh the activity log."})
                    return
                delivery = activity["delivery"]
                if activity["kind"] == "delete":
                    db.execute("UPDATE deliveries SET status=?,revision=revision+1 WHERE id=?",(activity['old_status'],delivery))
                elif activity["kind"] == "status":
                    db.execute("UPDATE deliveries SET arrival=?, status=? WHERE id=?",
                               (activity["old_arrival"], activity["old_status"], delivery))
                elif activity["kind"] == "edit":
                    db.execute("UPDATE deliveries SET arrival=?, boxes=?, status=COALESCE(?, status) WHERE id=?",
                               (activity["old_arrival"], activity["old_boxes"], activity["old_status"], delivery))
                else:
                    db.execute("DELETE FROM delivery_lines WHERE delivery=?", (delivery,))
                    db.execute("""
                        INSERT INTO delivery_lines(delivery, product, qty, box_number, barcode, details)
                        SELECT ?, product, qty, box_number, barcode, details FROM delivery_activity_lines
                        WHERE activity=? ORDER BY rowid
                    """, (delivery, activity_id))
                    db.execute("UPDATE deliveries SET revision=revision+1 WHERE id=?", (delivery,))
                db.execute("UPDATE delivery_activity SET undone_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",
                           (activity_id,))
                record = dict(db.execute("SELECT * FROM deliveries WHERE id=?", (delivery,)).fetchone())
                record["box_numbers"] = delivery_box_numbers(db, delivery)
                record["box_count"] = delivery_box_count(db, delivery, record["boxes"])
            self.json(200, {"delivery": record, "kind": activity["kind"]})
        except sqlite3.Error:
            self.log_error("Delivery undo failed")
            self.json(503, {"error": "Could not undo this change. Please try again."})

    def change_delivery_status(self, delivery_id):
        if self.headers.get("Content-Type") != "application/json":
            self.json(415, {"error": "Expected JSON."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 4096:
                raise ValueError()
            values = json.loads(self.rfile.read(length))
            if not isinstance(values, dict) or values.get("status") not in ("arrived", "delayed"):
                raise ValueError()
            status = values["status"]
            arrival = str(values.get("arrival", ""))
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", arrival):
                raise ValueError()
            parsed = date.fromisoformat(arrival)
            if (status == "delayed" and parsed <= date.today()) or (status == "arrived" and parsed > date.today()):
                raise ValueError()
            with sqlite3.connect(self.server.database) as db:
                db.row_factory = sqlite3.Row
                db.execute("BEGIN IMMEDIATE")
                previous = db.execute("SELECT * FROM deliveries WHERE id=?", (delivery_id,)).fetchone()
                if previous is None or previous["status"] in ("arrived", "deleted") or (
                    previous["status"], previous["arrival"]
                ) != (values.get("previous_status"), values.get("previous_arrival")):
                    self.json(409, {"error": "This delivery has changed. Close this window and refresh the schedule."})
                    return
                db.execute("UPDATE deliveries SET arrival=?, status=? WHERE id=?", (arrival, status, delivery_id))
                db.execute("""
                    INSERT INTO delivery_activity(delivery, kind, old_arrival, new_arrival,
                        old_status, new_status)
                    VALUES (?, 'status', ?, ?, ?, ?)
                """, (delivery_id, previous["arrival"], arrival, previous["status"], status))
            self.json(200, {"status": status, "arrival": arrival})
        except (ValueError, UnicodeDecodeError):
            self.json(400, {"error": "Choose a valid date. Delayed deliveries need a future expected date."})
        except sqlite3.Error:
            self.json(503, {"error": "Could not update delivery status. Try again."})

    def serve_maintenance_attachment(self, attachment, preview):
        content = attachment["content"]
        size = len(content)
        inline = preview and attachment["mime"].startswith(("image/", "video/"))
        start, end = 0, size - 1
        partial = False
        requested = self.headers.get("Range")
        if inline and requested:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", requested)
            if match and any(match.groups()):
                first, last = match.groups()
                if first:
                    start = int(first)
                    end = min(int(last), size - 1) if last else size - 1
                else:
                    start = max(0, size - int(last))
                if start >= size or end < start:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                partial = True
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", attachment["mime"])
        disposition = "inline" if inline else "attachment"
        self.send_header("Content-Disposition", disposition + "; filename*=UTF-8''" + quote(attachment["name"]))
        if inline:
            self.send_header("Accept-Ranges", "bytes")
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content[start:end + 1])

    def maintenance_issue(self, unit_id, issue_id, edit_unit=False):
        try:
            if self.headers.get("Content-Type") != "application/json":
                self.json(415, {"error": "Expected JSON."})
                return
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 100000:
                raise ValueError("Issue details are too large.")
            values = json.loads(self.rfile.read(length))
            if not isinstance(values, dict):
                raise ValueError("Invalid issue details.")
            if edit_unit:
                saved = maintenance.save_unit(self.server.database, unit_id, values)
            else:
                saved = maintenance.save_issue(self.server.database, unit_id, issue_id, values)
            if not saved:
                self.json(409, {"error": "This record has changed. Reload the page before editing it."})
                return
            self.json(200, {"saved": True, "issue_id": saved if not edit_unit else None})
        except (ValueError, UnicodeDecodeError) as error:
            self.json(400, {"error": str(error)})
        except sqlite3.Error:
            self.json(503, {"error": "Could not save the issue. Try again."})

    def maintenance_status(self, issue_id):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Content-Type") != "application/json" or not 0 < length <= 5000:
                raise ValueError("Invalid issue outcome.")
            values = json.loads(self.rfile.read(length))
            if not isinstance(values,dict):
                raise ValueError("Invalid issue outcome.")
            if not maintenance.update_issue_status(self.server.database,issue_id,values):
                self.json(409,{"error":"This issue has changed. Close this window and refresh the schedule."})
                return
            self.json(200,{"saved":True})
        except (ValueError,UnicodeDecodeError) as error:
            self.json(400,{"error":str(error)})
        except sqlite3.Error:
            self.json(503,{"error":"Could not save the issue outcome. Try again."})

    def maintenance_contact(self, contact_id, status=False):
        try:
            length=int(self.headers.get("Content-Length","0"))
            if self.headers.get("Content-Type")!="application/json" or not 0<length<=100000:
                raise ValueError("Invalid contact details.")
            values=json.loads(self.rfile.read(length))
            if not isinstance(values,dict):
                raise ValueError("Invalid contact details.")
            saved=maintenance.set_contact_active(self.server.database,contact_id,values) if status else maintenance.save_contact(self.server.database,contact_id,values)
            if not saved:
                self.json(409,{"error":"The contact or one of its units has changed. Close this form and reload before saving."})
                return
            self.json(200,{"saved":True,"contact_id":contact_id if status else saved})
        except (ValueError,UnicodeDecodeError) as error:
            self.json(400,{"error":str(error)})
        except sqlite3.Error:
            self.json(503,{"error":"Could not save the contact. Try again."})

    def maintenance_unit_photo(self, unit_id, query):
        try:
            length=int(self.headers.get("Content-Length","0"))
            if not 0<length<=10*1024*1024:
                raise ValueError("Choose an image up to 10 MB.")
            options=parse_qs(query)
            revision=int(options.get("revision",[""])[0])
            if not maintenance.save_unit_photo(self.server.database,unit_id,options.get("name",[""])[0],self.rfile.read(length),revision):
                self.json(409,{"error":"This unit image has changed. Reload before replacing it."})
                return
            self.json(200,{"saved":True})
        except ValueError as error:
            self.json(400,{"error":str(error)})
        except sqlite3.Error:
            self.json(503,{"error":"Could not save the unit image. Try again."})

    def maintenance_route(self, operation):
        try:
            length = int(self.headers.get('Content-Length','0'))
            if self.headers.get('Content-Type') != 'application/json' or not 0 < length <= 100000:
                raise ValueError('Invalid trip request.')
            values = json.loads(self.rfile.read(length))
            if not isinstance(values,dict):
                raise ValueError('Invalid trip details.')
            if operation == 'plan':
                self.json(202,{'job_id':route_planner.start_job(self.server.database,values)})
            elif operation == 'save':
                trip_id = route_planner.save(self.server.database,values)
                self.json(200 if trip_id else 409,{'trip_id':trip_id} if trip_id else {'error':'This trip, a selected issue or a unit has changed. Reload the saved trip or calculate the route again before saving.'})
            elif operation.endswith('/edit'):
                self.json(200,{'plan':route_planner.edit_quote(self.server.database,int(operation.split('/')[0]),values.get('revision'))})
            else:
                if type(values.get('revision')) is not int:
                    raise ValueError('Reload the trip before reversing its charges.')
                changed = route_planner.reverse(self.server.database,int(operation.split('/')[0]),values['revision'])
                self.json(200 if changed else 409,{'saved':True} if changed else {'error':'This trip has already changed. Reload the trip list.'})
        except (ValueError,UnicodeDecodeError) as error:
            self.json(400,{'error':str(error)})
        except sqlite3.Error:
            self.json(503,{'error':'Could not save the trip. Try again.'})

    def maintenance_travel(self, operation):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Content-Type") != "application/json" or not 0 < length <= 5000:
                raise ValueError("Invalid travel request.")
            values = json.loads(self.rfile.read(length))
            if not isinstance(values,dict):
                raise ValueError("Invalid travel details.")
            if operation == "fuel":
                if not travel.save_fuel(self.server.database,values):
                    self.json(409,{"error":"Fuel rate changed. Close the form and reload before saving."})
                    return
                self.json(200,{"fuel_settings":travel.fuel_settings(self.server.database)})
            elif operation == "rate":
                if not travel.save_rate(self.server.database,values):
                    self.json(409,{"error":"Mileage rate changed. Close the form and reload before saving."})
                    return
                self.json(200,{"travel_settings":travel.settings(self.server.database)})
            else:
                route = travel.estimate_route(values["postcodes"],values.get("rate_per_mile","0.50")) if "postcodes" in values else travel.estimate(values.get("postcode",""))
                self.json(200,{"travel":route})
        except (ValueError,UnicodeDecodeError) as error:
            self.json(400,{"error":str(error)})
        except sqlite3.Error:
            self.json(503,{"error":"Could not save travel settings. Try again."})

    def maintenance_attachment(self, issue_id, query):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 100 * 1024 * 1024:
                raise ValueError("Choose a file up to 100 MB.")
            options = parse_qs(query)
            maintenance.save_attachment(self.server.database, issue_id,
                options.get("name", [""])[0], options.get("kind", ["document"])[0], self.rfile.read(length))
            self.json(200, {"saved": True})
        except ValueError as error:
            self.json(400, {"error": str(error)})
        except sqlite3.Error:
            self.json(503, {"error": "Could not save attachment. Try again."})

    def do_POST(self):
        url = urlsplit(self.path)
        account=re.fullmatch(r'/api/admin/accounts(?:/(\d+))?',url.path)
        if account:
            try:
                auth=getattr(self.server,'site_auth',None)
                if not auth:raise ValueError('Application login is not configured.')
                length=int(self.headers.get('Content-Length','0'))
                if not 0<length<=16384 or not self.headers.get('Content-Type','').startswith('application/json'):raise ValueError('Enter valid account details.')
                values=json.loads(self.rfile.read(length))
                if not isinstance(values,dict):raise ValueError('Enter valid account details.')
                self.json(200,{'saved':True,'account':auth.save_account(self.server.database,int(account[1]) if account[1] else None,values)})
            except account_access.Conflict as error:self.json(409,{'error':str(error)})
            except (ValueError,UnicodeError) as error:self.json(400,{'error':str(error)})
            except sqlite3.Error:self.json(503,{'error':'Could not save this account. Try again.'})
            return
        if url.path in ('/api/auth/login','/api/auth/logout'):
            auth = getattr(self.server,'site_auth',None)
            if not auth:
                self.json(503,{'error':'Application login is not configured.'})
                return
            if url.path.endswith('/logout'):
                try:
                    length = int(self.headers.get('Content-Length','0'))
                    if not 0 <= length <= 4096:
                        raise ValueError()
                    if length:
                        self.rfile.read(length)
                except ValueError:
                    self.close_connection = True
                    self.json(400,{'error':'Invalid sign-out request.'})
                    return
                status, result, cookie = 200, {'saved':True}, auth.cookie()
            else:
                try:
                    length = int(self.headers.get('Content-Length','0'))
                    if not 0 < length <= 4096 or not self.headers.get('Content-Type','').startswith('application/json'):
                        raise ValueError()
                    values = json.loads(self.rfile.read(length))
                    if not isinstance(values,dict):
                        raise ValueError()
                    session, status = auth.login(self.client_address[0], values.get('username'), values.get('password'),getattr(self.server,'database',None))
                except (ValueError,UnicodeError):
                    self.close_connection = True
                    self.json(400,{'error':'Enter your username and password.'})
                    return
                result = {'authenticated':True,**account_access.public_user(auth.identity(auth.cookie(session),getattr(self.server,'database',None)))} if session else {'error':'Too many login attempts. Try again in 15 minutes.' if status==429 else 'Username or password is incorrect.','code':'INVALID_LOGIN'}
                cookie = auth.cookie(session) if session else None
            content = json.dumps(result).encode()
            self.send_response(status)
            self.send_header('Content-Type','application/json')
            self.send_header('Content-Length',str(len(content)))
            self.send_header('Cache-Control','no-store')
            self.send_header('X-Content-Type-Options','nosniff')
            if cookie:
                self.send_header('Set-Cookie',cookie)
            self.end_headers()
            self.wfile.write(content)
            return
        dispatch = re.fullmatch(r'/api/dispatch/tasks(?:/(\d+))?',url.path)
        dispatch_issue = re.fullmatch(r'/api/dispatch/issues/(\d+)/status',url.path)
        if dispatch or dispatch_issue:
            try:
                length = int(self.headers.get('Content-Length','0'))
                if self.headers.get('Content-Type')!='application/json' or not 0<length<=50000:
                    raise ValueError('Invalid task request.')
                values = json.loads(self.rfile.read(length))
                if not isinstance(values,dict):
                    raise ValueError('Invalid task details.')
                result = dispatch_tasks.update_issue(self.server.database,int(dispatch_issue[1]),values) if dispatch_issue else dispatch_tasks.save(self.server.database,int(dispatch[1]) if dispatch[1] else None,values)
                self.json(200 if result else 409,result if result else {'error':'This task has changed. Refresh it before saving.'})
            except (ValueError,UnicodeDecodeError) as error:
                self.json(400,{'error':str(error)})
            except sqlite3.Error:
                self.json(503,{'error':'Could not save this task. Try again.'})
            return
        if url.path.startswith('/api/essentials'):
            self.json(404,{'error':'Essential items has been removed.'});return
        if re.fullmatch(r'/api/mobile-phones(?:/catalog|/clear|/\d{15}(?:/remove)?)?',url.path):
            try:
                length=int(self.headers.get('Content-Length','0'))
                if not 0<length<=1000000 or not self.headers.get('Content-Type','').startswith('application/json'):raise ValueError('Invalid phone request.')
                values=json.loads(self.rfile.read(length))
                if not isinstance(values,dict):raise ValueError('Invalid phone details.')
                self.json(200,mobile_phones.save(self.server.database,url.path,values,self.app_user))
            except mobile_phones.Conflict as error:self.json(409,{'error':str(error)})
            except (ValueError,UnicodeDecodeError) as error:self.json(400,{'error':str(error)})
            except sqlite3.Error:self.json(503,{'error':'Could not save phone records.'})
            return
        unit_removal=re.fullmatch(r'/api/maintenance/(units|issues)/(\d+)/(delete|restore)',url.path)
        if unit_removal:
            actor=getattr(self,'app_user',None)
            if not actor or not actor.get('is_admin'):
                self.json(403,{'error':'Only an administrator can delete or restore units.'});return
            try:
                length=int(self.headers.get('Content-Length','0'))
                if self.headers.get('Content-Type')!='application/json' or not 0<length<=4096:raise ValueError('Invalid unit request.')
                values=json.loads(self.rfile.read(length))
                if not isinstance(values,dict):raise ValueError('Invalid unit request.')
                action=maintenance.set_unit_deleted if unit_removal[1]=='units' else maintenance.set_issue_deleted
                saved=action(self.server.database,int(unit_removal[2]),values,unit_removal[3]=='delete',actor)
                self.json(200 if saved else 409,{'saved':True} if saved else {'error':'This unit changed. Refresh before deleting or restoring it.'})
            except (ValueError,UnicodeDecodeError) as error:self.json(400,{'error':str(error)})
            except sqlite3.Error:self.json(503,{'error':'Could not update this unit. Try again.'})
            return
        route_action = re.fullmatch(r'/api/maintenance/routes/(plan|save|\d+/(?:reverse|edit))',url.path)
        if route_action:
            self.maintenance_route(route_action[1])
            return
        photo=re.fullmatch(r"/api/maintenance/units/(\d+)/photo",url.path)
        if photo:
            self.maintenance_unit_photo(int(photo[1]),url.query)
            return
        contact=re.fullmatch(r"/api/maintenance/contacts(?:/(\d+))?(?:/(status))?",url.path)
        if contact:
            contact_id=int(contact[1]) if contact[1] else None
            if contact[2] and not contact_id:
                self.json(404,{"error":"Contact not found."})
                return
            self.maintenance_contact(contact_id,status=bool(contact[2]))
            return
        issue_status = re.fullmatch(r"/api/maintenance/issues/(\d+)/status", url.path)
        if issue_status:
            self.maintenance_status(int(issue_status[1]))
            return
        if url.path in ("/api/maintenance/travel/estimate","/api/maintenance/travel/fuel","/api/maintenance/travel/rate"):
            self.maintenance_travel(url.path.rsplit("/",1)[1])
            return
        attachment = re.fullmatch(r"/api/maintenance/issues/(\d+)/attachments", url.path)
        if attachment:
            self.maintenance_attachment(int(attachment[1]), url.query)
            return
        if url.path == "/api/maintenance/kiosk-types":
            try:
                if self.headers.get("Content-Type") != "application/json":
                    raise ValueError("Expected JSON.")
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 10000:
                    raise ValueError("Enter a valid kiosk type.")
                values = json.loads(self.rfile.read(length))
                if not isinstance(values, dict):
                    raise ValueError("Invalid kiosk type.")
                self.json(200, maintenance.add_kiosk_type(self.server.database, values))
            except (ValueError, UnicodeDecodeError) as error:
                self.json(400, {"error": str(error)})
            return
        if url.path == "/api/maintenance/units":
            self.maintenance_issue(None, None, edit_unit=True)
            return
        unit = re.fullmatch(r"/api/maintenance/units/(\d+)/edit", url.path)
        if unit:
            self.maintenance_issue(int(unit[1]), None, edit_unit=True)
            return
        issue = re.fullmatch(r"/api/maintenance/units/(\d+)/issues(?:/(\d+))?", url.path)
        if issue:
            self.maintenance_issue(int(issue[1]), int(issue[2]) if issue[2] else None)
            return
        undo = re.fullmatch(r"/api/activity/(\d+)/undo", url.path)
        if undo:
            self.undo_activity(int(undo[1]))
            return
        removal=re.fullmatch(r'/api/deliveries/(\d+)/delete',url.path)
        if removal:
            try:
                length=int(self.headers.get('Content-Length','0'))
                if not 0<length<=4096:raise ValueError('Invalid delivery request.')
                values=json.loads(self.rfile.read(length))
                if not isinstance(values,dict):raise ValueError('Invalid delivery request.')
                ident=int(removal[1])
                with closing(sqlite3.connect(self.server.database)) as db,db:
                    db.row_factory=sqlite3.Row;db.execute('BEGIN IMMEDIATE');row=db.execute('SELECT * FROM deliveries WHERE id=?',(ident,)).fetchone()
                    if not row or row['status']=='deleted' or type(values.get('revision')) is not int or values['revision']!=row['revision'] or values.get('previous_arrival')!=row['arrival'] or str(values.get('previous_boxes'))!=str(row['boxes']) or values.get('previous_status')!=row['status']:
                        self.json(409,{'error':'This delivery changed. Refresh before deleting.'});return
                    db.execute("INSERT INTO delivery_activity(delivery,kind,old_status,new_status) VALUES(?,'delete',?,'deleted')",(ident,row['status']))
                    db.execute("UPDATE deliveries SET status='deleted',revision=revision+1 WHERE id=?",(ident,))
                self.json(200,{'saved':True})
            except ValueError as error:self.json(400,{'error':str(error)})
            except sqlite3.Error:self.json(503,{'error':'Could not delete this delivery.'})
            return
        status_change = re.fullmatch(r"/api/deliveries/(\d+)/status", url.path)
        if status_change:
            self.change_delivery_status(int(status_change[1]))
            return
        edit = re.fullmatch(r"/api/deliveries/(\d+)/edit", url.path)
        if edit:
            self.edit_delivery(int(edit[1]))
            return
        replacement = re.fullmatch(r"/api/deliveries/(\d+)/replace", url.path)
        if url.path != "/api/deliveries" and not replacement:
            self.json(404, {"error": "Page not found."})
            return
        if self.headers.get("Content-Type") != "application/octet-stream":
            self.json(415, {"error": "Upload an Excel workbook from the delivery form."})
            return
        try:
            options = parse_qs(url.query)
            if not replacement:
                arrival = options.get("arrival", [""])[0]
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", arrival):
                    raise ValueError("Enter the delivery arrival date.")
                try:
                    date.fromisoformat(arrival)
                except ValueError:
                    raise ValueError("Enter a valid delivery arrival date.") from None
                boxes = positive_int(options.get("boxes", [""])[0], "Boxes")
            extension = options.get("extension", [""])[0].lower()
            if extension not in EXTENSIONS:
                raise ValueError("Choose an .xlsx, .xls, .xl or .ods workbook.")
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= LIMIT:
                raise ValueError("Choose a non-empty workbook up to 100 MB.")
            data = self.rfile.read(length)
            if len(data) != length:
                raise ValueError("The workbook upload was incomplete.")
            items = read_workbook(data, extension)
            with closing(sqlite3.connect(self.server.database)) as db, db:
                db.execute('BEGIN IMMEDIATE')
                if 'early_shipment' not in {column[1] for column in db.execute('PRAGMA table_info(deliveries)')}:db.execute('ALTER TABLE deliveries ADD COLUMN early_shipment INTEGER')
                if not replacement:
                    matches=duplicate_deliveries(db,items)
                    if matches and options.get('allow_duplicate',[''])[0]!='1':
                        self.json(200,{'duplicate':True,'matches':matches});return
                if replacement:
                    delivery = int(replacement[1])
                    revision = int(options.get("revision", ["-1"])[0])
                    updated = db.execute(
                        "UPDATE deliveries SET revision=revision+1 WHERE status<>'deleted' AND id=? AND revision=?",
                        (delivery, revision),
                    ).rowcount
                    if not updated:
                        self.json(409, {"error": "This delivery has changed or is unavailable. Reload before re-uploading."})
                        return
                    activity = db.execute("""
                        INSERT INTO delivery_activity(delivery, kind, old_qty, new_qty)
                        VALUES (?, 'replace', (SELECT COALESCE(SUM(qty), 0) FROM delivery_lines WHERE delivery=?), ?)
                    """, (delivery, delivery, sum(item[3] for item in items.values()))).lastrowid
                    db.execute("""
                        INSERT INTO delivery_activity_lines(activity, product, qty, box_number, barcode, details)
                        SELECT ?, product, qty, box_number, barcode, details FROM delivery_lines
                        WHERE delivery=? ORDER BY rowid
                    """, (activity, delivery))
                    db.execute("DELETE FROM delivery_lines WHERE delivery=?", (delivery,))
                else:
                    delivery = db.execute("INSERT INTO deliveries(arrival, boxes, status, early_shipment) VALUES (?, ?, ?, ?)",
                                          (arrival, boxes, "arrived" if arrival <= date.today().isoformat() else "expected", int(arrival <= "2026-08-27"))).lastrowid
                for identity, (name, model, colour, qty) in items.items():
                    *product, box, barcode, details = identity
                    db.execute("""
                        INSERT INTO products(name_key, model_key, colour_key, name, model, colour)
                        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(name_key, model_key, colour_key) DO NOTHING
                    """, (*product, name, model, colour))
                    db.execute("""
                        INSERT INTO delivery_lines(delivery, product, qty, box_number, barcode, details)
                        SELECT ?, id, ?, ?, ?, ? FROM products WHERE name_key=? AND model_key=? AND colour_key=?
                    """, (delivery, qty, box, barcode, details, *product))
            result = {"items": len(items), "qty": sum(item[3] for item in items.values())}
            if replacement:
                with closing(sqlite3.connect(self.server.database)) as db, db:
                    declared = db.execute("SELECT boxes FROM deliveries WHERE id=?", (delivery,)).fetchone()[0]
                    result["box_count"] = delivery_box_count(db, delivery, declared)
                result.update(revision=revision + 1, box_numbers=list(dict.fromkeys(
                    identity[3] for identity in items if identity[3])))
            self.json(200 if replacement else 201, result)
        except ValueError as error:
            self.json(400, {"error": str(error)})
        except sqlite3.Error:
            self.log_error("Delivery database write failed")
            self.json(503, {"error": "Could not save the delivery. Please try again."})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=int(os.environ.get('PORT','8765')))
    parser.add_argument("--database", type=Path, help='Explicit standalone SQLite database (also used by isolated tests).')
    parser.add_argument('--local-database', action='store_true', help='Explicitly use the separate SQLite database instead of the configured shared cloud.')
    args = parser.parse_args()
    from cloud_gateway import CloudGateway, configured_origin, handler_for
    shared = None if args.local_database or args.database is not None else configured_origin(ROOT)
    if shared:
        from offline_bridge import OfflineBridge
        offline=OfflineBridge(ROOT,shared)
        try:
            with ThreadingHTTPServer((args.host, args.port), handler_for(Handler, ROOT)) as server:
                server.cloud_gateway = CloudGateway(shared,offline=offline)
                print(f'Delivery Count is listening on {args.host}:{args.port}; shared Netlify database: {shared}', flush=True)
                server.serve_forever()
        finally:offline.close()
        return
    args.database = args.database or deployment.DATA / 'deliveries.sqlite3'
    token = deployment.api_token()
    auth = SiteAuth(json.loads(os.environ['DELIVERY_LOGIN_CONFIG'])) if os.environ.get('DELIVERY_LOGIN_CONFIG') else SiteAuth.load(ROOT/'private-config/site-auth.json')
    backup_days = int(os.environ.get('DELIVERY_BACKUP_INTERVAL_DAYS','0'))
    if backup_days<0:
        raise ValueError('DELIVERY_BACKUP_INTERVAL_DAYS must be zero or greater.')
    args.database.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(args.database) as db:
        db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS deliveries (
                id INTEGER PRIMARY KEY, arrival TEXT NOT NULL, boxes INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY, name_key TEXT NOT NULL, model_key TEXT NOT NULL,
                colour_key TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL,
                colour TEXT NOT NULL, UNIQUE(name_key, model_key, colour_key)
            );
            CREATE TABLE IF NOT EXISTS delivery_lines (
                delivery INTEGER NOT NULL REFERENCES deliveries(id),
                product INTEGER NOT NULL REFERENCES products(id),
                qty INTEGER NOT NULL, box_number TEXT NOT NULL DEFAULT '',
                barcode TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '{}'
            );
            CREATE TABLE IF NOT EXISTS delivery_activity (
                id INTEGER PRIMARY KEY, delivery INTEGER NOT NULL REFERENCES deliveries(id),
                kind TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                undone_at TEXT, old_arrival TEXT, new_arrival TEXT, old_boxes INTEGER, new_boxes INTEGER,
                old_qty INTEGER, new_qty INTEGER
            );
            CREATE INDEX IF NOT EXISTS delivery_activity_latest ON delivery_activity(delivery, id)
                WHERE undone_at IS NULL;
            CREATE TABLE IF NOT EXISTS delivery_activity_lines (
                activity INTEGER NOT NULL REFERENCES delivery_activity(id),
                product INTEGER NOT NULL REFERENCES products(id), qty INTEGER NOT NULL,
                box_number TEXT NOT NULL, barcode TEXT NOT NULL, details TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS delivery_activity_snapshot ON delivery_activity_lines(activity);
        """)
        maintenance.initialize(db)
        mobile_phones.initialize(db)
        account_access.initialize(db)
        db.commit()  # Finish contact seeding before the delivery migration transaction.
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='items'").fetchone():
            db.execute("INSERT INTO delivery_lines(delivery, product, qty) SELECT delivery, product, qty FROM items")
            db.execute("DROP TABLE items")
        if "early_shipment" not in {column[1] for column in db.execute("PRAGMA table_info(deliveries)")}:
            db.execute("ALTER TABLE deliveries ADD COLUMN early_shipment INTEGER")
        if "revision" not in {column[1] for column in db.execute("PRAGMA table_info(deliveries)")}:
            db.execute("ALTER TABLE deliveries ADD COLUMN revision INTEGER NOT NULL DEFAULT 0")
        if "status" not in {column[1] for column in db.execute("PRAGMA table_info(deliveries)")}:
            db.execute("ALTER TABLE deliveries ADD COLUMN status TEXT NOT NULL DEFAULT 'expected'")
            db.execute("UPDATE deliveries SET status='arrived' WHERE arrival<=?", (date.today().isoformat(),))
        activity_columns = {column[1] for column in db.execute("PRAGMA table_info(delivery_activity)")}
        for column in ("old_status", "new_status"):
            if column not in activity_columns:
                db.execute(f"ALTER TABLE delivery_activity ADD COLUMN {column} TEXT")
        normalize_existing_models(db)
    with ThreadingHTTPServer((args.host, args.port), Handler) as server:
        server.database = args.database
        server.api_token = token
        server.site_auth = auth
        if backup_days:
            start_backup_worker(args.database,backup_days)
        print(f"Delivery Count is listening on {args.host}:{args.port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
