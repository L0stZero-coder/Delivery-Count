import csv
import sqlite3
import tempfile
import unittest
import uuid
from datetime import date
from pathlib import Path

import maintenance


class MaintenanceTests(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
