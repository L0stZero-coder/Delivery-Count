from contextlib import closing
import sqlite3
import tempfile
import unittest
import uuid
from pathlib import Path
import maintenance
import unit_records


class UnitRecordTests(unittest.TestCase):
    def test_kiosk_types_from_units_and_new_types_are_deduplicated(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'kiosks.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute('INSERT INTO maintenance_units(unit_key,details) VALUES(?,?)', ('1', '{"Kiosk type":"Y-30"}'))
                db.execute('INSERT INTO maintenance_units(unit_key,details) VALUES(?,?)', ('2', '{"Kiosk type":"y-30"}'))
            self.assertEqual(maintenance.read_kiosk_types(database), ['Y-30'])
            self.assertEqual(maintenance.add_kiosk_type(database, {'name': ' y-30 '})['name'], 'Y-30')
            self.assertEqual(maintenance.add_kiosk_type(database, {'name': 'Island   4'})['kiosk_types'], ['Island 4', 'Y-30'])
            self.assertEqual(maintenance.read_kiosk_types(database), ['Island 4', 'Y-30'])
            with self.assertRaises(ValueError):
                maintenance.add_kiosk_type(database, {'name': ''})

    def test_lifecycle_round_trip_and_costs(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'records.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES('test','{}')")
            for kind in ('opening', 'closing', 'upgrade'):
                operation = dict(type=kind, stock_value='5000', design_charge='120', maintenance_hours='2.25',
                                 from_kiosk_type='Counter', to_kiosk_type='Island', disposition='sold', buyer='Buyer', sale_value='200')
                values = dict(description='Unit work', operation=operation, cost='5', parts=[] if kind == 'closing' else [dict(name='Tablet', quantity=2, unit_cost='50')], parts_vat_rate='20', request_id=str(uuid.uuid4()))
                issue = maintenance.save_issue(database, 1, None, values)
                record = next(r for r in maintenance.read_units(database)[0]['issues'] if r['id'] == issue)
                self.assertEqual(record['operation'], unit_records.normalize(operation))
                self.assertEqual(record['final_cost_pence'], 2750 if kind == 'closing' else 26750)
                values.pop('operation')
                self.assertTrue(maintenance.save_issue(database, 1, issue, dict(values, revision=0)))
                record = next(r for r in maintenance.read_units(database)[0]['issues'] if r['id'] == issue)
                self.assertEqual(record['operation']['maintenance_cost_pence'], 2250)

    def test_required_upgrade_and_sale_details(self):
        for value in [dict(type='upgrade', disposition='warehouse'), dict(type='closing', disposition='sold'), dict(type='opening', maintenance_hours='-1')]:
            with self.assertRaises(ValueError):
                unit_records.normalize(value)
