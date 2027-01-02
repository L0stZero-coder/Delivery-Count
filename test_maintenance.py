import csv
import sqlite3
import tempfile
import unittest
import uuid
from contextlib import closing
from datetime import date
from pathlib import Path

import maintenance


class MaintenanceTests(unittest.TestCase):
    def test_schedule_outcomes_preserve_issue_details_and_check_revision(self):
        from contextlib import closing
        from datetime import timedelta
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "schedule.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES ('test','{}')")
            issue_id = maintenance.save_issue(database, 1, None, dict(description="Keep description", instructions="Keep instructions",
                planned_date=date.today().isoformat(), cost="20", parts=[dict(name="Hinge",quantity=2,unit_cost="3")], request_id=str(uuid.uuid4())))
            maintenance.save_attachment(database, issue_id, "invoice.pdf", "invoice", b"%PDF-1.4 invoice")
            tomorrow = (date.today()+timedelta(days=1)).isoformat()
            postponed = dict(status="postponed",planned_date=tomorrow,revision=0)
            self.assertTrue(maintenance.update_issue_status(database,issue_id,postponed))
            self.assertFalse(maintenance.update_issue_status(database,issue_id,postponed))
            record = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual((record["status"],record["planned_date"]),("postponed",tomorrow))
            self.assertTrue(maintenance.update_issue_status(database,issue_id,dict(status="solved",solved_date=date.today().isoformat(),revision=1)))
            record = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(record["status"],"solved")
            self.assertEqual(record["solved_date"],date.today().isoformat())
            self.assertEqual(record["planned_date"],tomorrow)
            self.assertEqual(record["description"],"Keep description")
            self.assertEqual(record["instructions"],"Keep instructions")
            self.assertEqual(record["final_cost_pence"],2600)
            self.assertEqual(len(record["attachments"]),1)
            for changes in (dict(status="solved",solved_date=tomorrow,revision=2),
                            dict(status="postponed",planned_date=date.today().isoformat(),revision=2),
                            dict(status="postponed",planned_date="",revision=2)):
                with self.assertRaises(ValueError):
                    maintenance.update_issue_status(database,issue_id,changes)

    def test_one_unit_multiple_issues_and_resolution_dates(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "test.sqlite3"
            source = Path(folder) / "units.csv"
            columns = ["Units number", "Unit name", "Issue", "Who can do it", "When", "postponded", "Address line 1"]
            with source.open("w", encoding="utf-8", newline="") as stream:
                writer = csv.writer(stream)
                writer.writerow(columns)
                writer.writerow(["A1", "Test unit", "", "", "", "", "Somewhere"])
            maintenance.import_units(database, source)
            maintenance.import_units(database, source)
            units = maintenance.read_units(database)
            self.assertEqual(len(units), 1)
            self.assertEqual(set(units[0]["details"]), set(columns))
            unit = units[0]["id"]
            with closing(sqlite3.connect(database)) as db, db:
                db.execute("INSERT INTO maintenance_contacts(role,name,name_key) VALUES('manager','Team','team')")
            values = dict(description="Door repair", assigned_to="Team", status="open",
                          planned_date="", solved_date="", request_id=str(uuid.uuid4()))
            maintenance.save_issue(database, unit, None, values)
            maintenance.save_issue(database, unit, None, values)
            values = dict(values, description="Lighting repair", request_id=str(uuid.uuid4()))
            maintenance.save_issue(database, unit, None, values)
            units = maintenance.read_units(database)
            self.assertEqual(len(units), 1)
            self.assertEqual(len(units[0]["issues"]), 2)
            issue = units[0]["issues"][0]
            values.update(status="postponed", revision=0)
            with self.assertRaises(ValueError):
                maintenance.save_issue(database, unit, issue["id"], values)
            values["planned_date"] = date.today().isoformat()
            self.assertTrue(maintenance.save_issue(database, unit, issue["id"], values))
            self.assertFalse(maintenance.save_issue(database, unit, issue["id"], values))
            values.update(status="solved", solved_date=date.today().isoformat(), revision=1)
            self.assertTrue(maintenance.save_issue(database, unit, issue["id"], values))
            issue = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(issue["status"], "solved")
            self.assertEqual(issue["solved_date"], date.today().isoformat())
            self.assertEqual(issue["planned_date"], date.today().isoformat())

    def test_priorities_costs_unit_edits_and_attachments(self):
        from contextlib import closing
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "test.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                import json
                db.execute("INSERT INTO maintenance_units(unit_key, details) VALUES ('a1', ?)",
                           (json.dumps({"Units number":"A1", "Manager":"Manager"}),))
            values = dict(description="Repair", priority="urgent", cost="12.34", contractor="Company",
                          contractor_contact="01234", invoice_reference="INV1", request_id=str(uuid.uuid4()))
            issue_id = maintenance.save_issue(database, 1, None, values)
            issue = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual((issue["priority"], issue["cost_pence"], issue["contractor"]), ("urgent", 1234, "Company"))
            for invalid in ("-1", "NaN", "1.001", "Infinity"):
                with self.assertRaises(ValueError):
                    maintenance.save_issue(database, 1, None, dict(values, cost=invalid))
            details = {"Units number":"A1", "Manager":"New manager"}
            self.assertTrue(maintenance.save_unit(database, 1, {"details":details, "revision":0}))
            self.assertFalse(maintenance.save_unit(database, 1, {"details":details, "revision":0}))
            self.assertEqual(maintenance.read_units(database)[0]["details"], details)
            content = b"%PDF-1.4 test"
            maintenance.save_attachment(database, issue_id, "invoice.pdf", "invoice", content)
            maintenance.save_attachment(database, issue_id, "invoice.pdf", "invoice", content)
            files = maintenance.read_units(database)[0]["issues"][0]["attachments"]
            self.assertEqual(len(files), 1)
            self.assertEqual(maintenance.read_attachment(database, files[0]["id"])["content"], content)
            with self.assertRaises(ValueError):
                maintenance.save_attachment(database, issue_id, "bad.html", "document", b"<html>")
            videos = [
                ("clip.mp4", b"\x00\x00\x00\x18ftypisom", "video/mp4"),
                ("clip.m4v", b"\x00\x00\x00\x18ftypM4V ", "video/mp4"),
                ("clip.mov", b"\x00\x00\x00\x18ftypqt  ", "video/quicktime"),
                ("clip.webm", b"\x1a\x45\xdf\xa3webm", "video/webm"),
            ]
            for filename, data, mime in videos:
                maintenance.save_attachment(database, issue_id, filename, "completion", data)
                saved = maintenance.read_units(database)[0]["issues"][0]["attachments"][-1]
                self.assertEqual(saved["mime"], mime)
                self.assertEqual(maintenance.read_attachment(database, saved["id"])["content"], data)
            with self.assertRaises(ValueError):
                maintenance.save_attachment(database, issue_id, "fake.mp4", "completion", b"fake video")

            # Migration can safely run again and retains saved records and blobs.
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
            self.assertEqual(len(maintenance.read_units(database)[0]["issues"]), 1)



    def test_create_unit_all_fields_retry_and_duplicate(self):
        from contextlib import closing
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "new.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
            details = dict.fromkeys(maintenance.UNIT_FIELDS, "")
            details.update({"Units number":"New 1", "Unit name":"New unit", "Manager":"Manager",
                            "Issue":"Door repair", "When":"2026-12-20", "postponded":"Yes"})
            values = {"details":details, "request_id":str(uuid.uuid4())}
            unit_id = maintenance.save_unit(database, None, values)
            self.assertEqual(maintenance.save_unit(database, None, values), unit_id)
            records = maintenance.read_units(database)
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0]["details"], details)
            self.assertEqual(records[0]["issues"][0]["status"], "postponed")
            with self.assertRaises(ValueError):
                maintenance.save_unit(database, None, dict(values, request_id=str(uuid.uuid4())))
            values = {"details":dict(details, **{"Units number":"New 2", "When":""}), "request_id":str(uuid.uuid4())}
            with self.assertRaises(ValueError):
                maintenance.save_unit(database, None, values)
            self.assertEqual(len(maintenance.read_units(database)), 1)



    def test_attachment_preview_and_video_ranges(self):
        import json
        import threading
        from contextlib import closing
        from http.server import ThreadingHTTPServer
        from urllib.request import build_opener, ProxyHandler, Request
        from urllib.error import HTTPError
        from server import Handler
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "preview.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES ('test','{}')")
            maintenance.save_issue(database, 1, None, {"description":"Preview", "request_id":str(uuid.uuid4())})
            data = b"\x00\x00\x00\x18ftypisom" + b"0123456789"
            maintenance.save_attachment(database, 1, "clip.mp4", "completion", data)
            with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
                server.database = database
                worker = threading.Thread(target=server.serve_forever)
                worker.start()
                opener = build_opener(ProxyHandler({}))
                url = f"http://127.0.0.1:{server.server_port}/api/maintenance/attachments/1"
                try:
                    with opener.open(url) as response:
                        self.assertTrue(response.headers["Content-Disposition"].startswith("attachment;"))
                    for requested, expected in [("bytes=2-6", data[2:7]), ("bytes=7-", data[7:]), ("bytes=-4", data[-4:])]:
                        with opener.open(Request(url+"?preview=1", headers={"Range":requested})) as response:
                            self.assertEqual(response.status, 206)
                            self.assertEqual(response.read(), expected)
                            self.assertTrue(response.headers["Content-Disposition"].startswith("inline;"))
                    with self.assertRaises(HTTPError) as caught:
                        opener.open(Request(url+"?preview=1", headers={"Range":"bytes=9999-"}))
                    self.assertEqual(caught.exception.code, 416)
                    caught.exception.close()
                finally:
                    server.shutdown()
                    worker.join()



    def test_instructions_raised_date_and_parts_total(self):
        from contextlib import closing
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "costs.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES ('test','{}')")
            values = dict(description="1. Replace hinge\n2. Check door", instructions="Use matching hinge",
                          raised_date="2026-11-01", cost="0.10", parts_used="Hinge", parts_cost="0.20",
                          request_id=str(uuid.uuid4()))
            issue_id = maintenance.save_issue(database, 1, None, values)
            saved = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(saved["final_cost_pence"], 30)
            self.assertEqual(saved["instructions"], values["instructions"])
            self.assertEqual(saved["raised_date"], "2026-11-01")
            self.assertEqual(saved["parts_used"], "Hinge")
            values.update(revision=0, parts_cost="25.99", raised_date="2026-10-01")
            self.assertTrue(maintenance.save_issue(database, 1, issue_id, values))
            saved = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(saved["final_cost_pence"], 2609)
            self.assertEqual(saved["raised_date"], "2026-10-01")
            for changes in ({"parts_cost":"-1"}, {"raised_date":"2026-02-30"}, {"description":"1. \n2. "}):
                with self.assertRaises(ValueError):
                    maintenance.save_issue(database, 1, None, dict(values, **changes))



    def test_itemized_parts_calculation_and_legacy_records(self):
        from contextlib import closing
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / "parts.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES ('test','{}')")
            values = dict(description="Parts test", cost="10.00", request_id=str(uuid.uuid4()),
                          parts=[{"name":"Hinge", "unit_cost":"2.15", "quantity":3},
                                 {"name":"Bolt", "unit_cost":"0.10", "quantity":4}])
            issue_id = maintenance.save_issue(database, 1, None, values)
            record = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(record["parts_cost_pence"], 685)
            self.assertEqual(record["final_cost_pence"], 1685)
            self.assertEqual(record["parts"][0]["quantity"], 3)
            self.assertEqual(record["parts"][1]["unit_cost_pence"], 10)
            for quantity in (0, -1, 1.5, True):
                with self.assertRaises(ValueError):
                    maintenance.save_issue(database, 1, None, dict(values, parts=[{"name":"Part", "unit_cost":"1", "quantity":quantity}]))
            maintenance.save_issue(database, 1, issue_id, dict(values, revision=0, parts=[]))
            record = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(record["parts"], [])
            self.assertEqual(record["final_cost_pence"], 1000)
            legacy = dict(description="Existing", parts_used="Old part", parts_cost="12.34", request_id=str(uuid.uuid4()))
            maintenance.save_issue(database, 1, None, legacy)
            record = maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual(record["parts"], [{"name":"Old part", "quantity":1, "unit_cost_pence":1234}])



    def test_parts_vat(self):
        from contextlib import closing
        with tempfile.TemporaryDirectory() as folder:
            database=Path(folder)/"vat.sqlite3"
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES ('vat','{}')")
            values=dict(description="VAT test",cost="10.00",parts=[dict(name="Hinge",quantity=3,unit_cost="2.15")],parts_vat_rate="20",request_id=str(uuid.uuid4()))
            issue_id=maintenance.save_issue(database,1,None,values)
            record=maintenance.read_units(database)[0]["issues"][0]
            self.assertEqual((record["parts_net_cost_pence"],record["parts_vat_pence"],record["parts_cost_pence"],record["final_cost_pence"]),(645,129,774,1774))
            for rate in ("-1","100.01","bad"):
                with self.assertRaises(ValueError):maintenance.save_issue(database,1,None,dict(values,parts_vat_rate=rate,request_id=str(uuid.uuid4())))
            maintenance.save_issue(database,1,issue_id,dict(values,revision=0,parts_vat_rate="0"))
            self.assertEqual(maintenance.read_units(database)[0]["issues"][0]["parts_cost_pence"],645)


if __name__ == "__main__":
    unittest.main()
