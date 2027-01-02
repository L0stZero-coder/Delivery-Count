from contextlib import closing
import sqlite3
import tempfile
import unittest
import uuid
from datetime import date
from pathlib import Path
import maintenance
import unit_records


class UnitRecordTests(unittest.TestCase):
    def test_warehouse_attendance_is_a_schedule_time_not_paid_hours(self):
        for kind in ('issue', 'opening', 'closing', 'upgrade'):
            operation = dict(type=kind, disposition='warehouse', from_kiosk_type='Old', to_kiosk_type='New', warehouse_attendance_time='08:30', maintenance_hours='2.25')
            normalized = unit_records.normalize(operation)
            self.assertEqual(normalized['warehouse_attendance_time'], '08:30')
            self.assertEqual(normalized['maintenance_cost_pence'], 2250)
            for invalid in ('24:00', '09:60', '9:00', '2027-01-05T08:30'):
                with self.assertRaises(ValueError):
                    unit_records.normalize(dict(operation, warehouse_attendance_time=invalid))
        self.assertEqual(unit_records.normalize(dict(type='issue', warehouse_attendance_time='08:30'))['maintenance_cost_pence'], 0)
        self.assertEqual(unit_records.normalize(dict(type='issue'))['warehouse_attendance_time'], '')

    def test_attendance_calculates_maintenance_pay_and_travel_is_recorded_separately(self):
        period = dict(start='2027-01-01T23:30', end='2027-01-02T00:30', duration_minutes=999)
        self.assertEqual(unit_records.record_period(period)['duration_minutes'], 60)
        self.assertIsNone(unit_records.record_period(dict(start='2027-01-01T09:00'))['duration_minutes'])
        for value in [dict(end='2027-01-01T09:00'), dict(start='2027-02-30T09:00'), dict(start='2027-01-01T09:00', end='2027-01-01T08:00')]:
            with self.assertRaises(ValueError):
                unit_records.record_period(value)
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'record-times.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES('1','{}')")
            for kind in ('issue', 'opening', 'closing', 'upgrade'):
                operation = dict(type=kind, maintenance_hours='2.25', disposition='warehouse', from_kiosk_type='Old', to_kiosk_type='New', attendance=period, travel_time=period)
                issue_id = maintenance.save_issue(database, 1, None, dict(description=kind, parts=[], operation=operation, request_id=str(uuid.uuid4())))
                record = next(row for row in maintenance.read_units(database)[0]['issues'] if row['id'] == issue_id)
                self.assertEqual(record['operation']['attendance']['duration_minutes'], 60)
                self.assertEqual(record['operation']['travel_time']['duration_minutes'], 60)
                self.assertEqual(record['final_cost_pence'], 1000)

    def test_ordinary_issue_can_have_maintenance_pay(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'issue-pay.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES('1','{}')")
            values = dict(description='1. Repair light', cost='5', parts=[], request_id=str(uuid.uuid4()),
                          operation=dict(type='issue', maintenance_time_in='2027-01-01T09:00', maintenance_time_out='2027-01-01T11:30', design_charge='999'))
            issue_id = maintenance.save_issue(database, 1, None, values)
            record = maintenance.read_units(database)[0]['issues'][0]
            self.assertEqual(record['description'], '1. Repair light')
            self.assertEqual(record['operation']['type'], 'issue')
            self.assertEqual(record['operation']['design_cost_pence'], 0)
            self.assertEqual(record['final_cost_pence'], 3000)
            self.assertEqual(maintenance.read_units(database)[0]['unit_status'], 'open')
            maintenance.save_issue(database, 1, issue_id, values | dict(operation=None, revision=0))
            self.assertEqual(maintenance.read_units(database)[0]['issues'][0]['final_cost_pence'], 500)

    def test_separate_staff_hours_pay_and_contact_validation(self):
        staff = [dict(contact_id=1, name='Alex', time_in='2027-01-01T09:00', time_out='2027-01-01T11:30'),
                 dict(contact_id=2, name='Sam', time_in='2027-01-01T10:00', time_out='2027-01-01T11:45')]
        quote = unit_records.maintenance(dict(maintenance_staff=staff))
        self.assertEqual([person['cost_pence'] for person in quote['maintenance_staff']], [2500, 1750])
        self.assertEqual(quote['maintenance_cost_pence'], 4250)
        with self.assertRaises(ValueError):
            unit_records.maintenance(dict(maintenance_staff=[staff[0], staff[0]]))
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'team.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES('1','{}')")
                db.executemany("INSERT INTO maintenance_contacts(id,role,name,name_key) VALUES(?,'maintenance',?,?)", [(1, 'Alex', 'alex'), (2, 'Sam', 'sam')])
            values = dict(description='Unit Opening', operation=dict(type='opening', maintenance_staff=staff), parts=[], request_id=str(uuid.uuid4()))
            maintenance.save_issue(database, 1, None, values)
            record = maintenance.read_units(database)[0]['issues'][0]
            self.assertEqual(record['final_cost_pence'], 4250)
            self.assertEqual(record['operation']['maintenance_staff'][1]['time_out'], '2027-01-01T11:45')
            values['operation']['maintenance_staff'] = [dict(staff[0], contact_id=999)]
            with self.assertRaises(ValueError):
                maintenance.save_issue(database, 1, None, values | dict(request_id=str(uuid.uuid4())))

    def test_maintenance_dates_times_and_minute_accurate_hourly_pay(self):
        base = dict(maintenance_time_in='2026-12-31T23:30', maintenance_time_out='2027-01-01T02:00', maintenance_hours='999')
        result = unit_records.maintenance(base)
        self.assertEqual((result['maintenance_duration_minutes'], result['maintenance_cost_pence']), (150, 2500))
        self.assertEqual(unit_records.maintenance(dict(maintenance_time_in='2027-01-01T10:00', maintenance_time_out='2027-01-01T10:01'))['maintenance_cost_pence'], 17)
        self.assertEqual(unit_records.maintenance(dict(maintenance_hours='2.25'))['maintenance_cost_pence'], 2250)
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'times.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES('1','{}')")
            values = dict(description='Unit Opening', operation=dict(type='opening', **base), parts=[], request_id=str(uuid.uuid4()))
            issue_id = maintenance.save_issue(database, 1, None, values)
            record = maintenance.read_units(database)[0]['issues'][0]
            self.assertEqual(record['operation']['maintenance_time_in'], base['maintenance_time_in'])
            self.assertEqual(record['final_cost_pence'], 2500)
            values['operation']['maintenance_time_out'] = '2027-01-01T02:30'
            maintenance.save_issue(database, 1, issue_id, values | dict(revision=0))
            self.assertEqual(maintenance.read_units(database)[0]['issues'][0]['final_cost_pence'], 3000)
        for change in [dict(maintenance_time_out=''), dict(maintenance_time_out='2026-12-31T22:00'), dict(maintenance_time_in='2027-02-30T10:00'), dict(maintenance_time_out='2030-01-01T10:00')]:
            with self.assertRaises(ValueError):
                unit_records.maintenance(base | change)

    def test_unit_status_tracks_completed_closing_and_reopening(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'status.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES('1','{}')")
            def status():
                return maintenance.read_units(database)[0]['unit_status']
            def record(kind):
                return dict(description='Unit '+kind, operation=dict(type=kind, stock_value='0', design_charge='0', maintenance_hours='0', disposition='warehouse'), request_id=str(uuid.uuid4()))
            self.assertEqual(status(), 'open')
            opening = maintenance.save_issue(database, 1, None, record('opening'))
            closing_id = maintenance.save_issue(database, 1, None, record('closing'))
            self.assertEqual(status(), 'open')
            maintenance.update_issue_status(database, closing_id, dict(revision=0, status='solved', solved_date=date.today().isoformat()))
            self.assertEqual(status(), 'closed')
            with closing(sqlite3.connect(database)) as db, db:
                db.execute("UPDATE maintenance_issues SET lifecycle_completed_at='2000-01-01T00:00:00.000Z' WHERE id=?", (closing_id,))
            maintenance.update_issue_status(database, opening, dict(revision=0, status='solved', solved_date=date.today().isoformat()))
            self.assertEqual(status(), 'open')
            actor = dict(is_admin=True, username='admin')
            maintenance.set_issue_deleted(database, opening, dict(revision=1), True, actor)
            self.assertEqual(status(), 'closed')
            maintenance.set_issue_deleted(database, opening, dict(revision=2), False, actor)
            self.assertEqual(status(), 'open')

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
