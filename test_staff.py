import json
import sqlite3
import tempfile
import threading
import unittest
import uuid
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import maintenance
import staff


class StaffTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.database = Path(self.folder.name) / 'staff.sqlite3'
        with closing(sqlite3.connect(self.database)) as db, db:
            maintenance.initialize(db)
            db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES('unit','{}')")

    def issue(self, names, **changes):
        return maintenance.save_issue(self.database,1,None,dict(description='Repair',assignees=names,request_id=str(uuid.uuid4()),**changes))

    def records(self):
        return {issue['id']:issue for issue in maintenance.read_units(self.database)[0]['issues']}

    def test_legacy_migration_keeps_original_assignment_and_runs_once(self):
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("INSERT INTO maintenance_issues(unit,description,assigned_to,status,request_id) VALUES(1,'Repair','Ali / Bob, team','open',?)",(str(uuid.uuid4()),))
            maintenance.initialize(db)
            maintenance.initialize(db)
        self.assertEqual(self.records()[1]['assignees'],['Ali / Bob, team'])
        self.assertEqual([person['name'] for person in staff.read_staff(self.database)],['Ali / Bob, team'])

    def test_multiple_staff_are_canonical_and_deduplicated(self):
        staff.save_staff(self.database,None,dict(name='Alice Smith',phone='07700 900001'))
        issue_id=self.issue([' alice   smith ','Bob','BOB'])
        record=self.records()[issue_id]
        self.assertEqual(record['assignees'],['Alice Smith','Bob'])
        self.assertEqual(record['assigned_to'],'Alice Smith; Bob')
        self.assertEqual(len(staff.read_staff(self.database)),2)
        self.assertEqual(staff.read_staff(self.database)[0]['role'],'')
        long_names=['A'*150,'B'*150]
        long_issue=self.issue(long_names)
        self.assertEqual(self.records()[long_issue]['assignees'],long_names)
        for invalid in ('Alice',[None],[''],['a']*21):
            with self.assertRaises(ValueError): self.issue(invalid)

    def test_staff_rename_updates_all_issues_and_prevents_stale_overwrite(self):
        staff_id=staff.save_staff(self.database,None,dict(name='Alice',phone='07700 900001',role='Technician'))
        first=self.issue(['Alice','Bob'])
        second=self.issue(['Alice'])
        values=dict(name='Alicia',phone='07700 900002',role='',revision=0)
        self.assertEqual(staff.save_staff(self.database,staff_id,values),staff_id)
        self.assertFalse(staff.save_staff(self.database,staff_id,values))
        records=self.records()
        self.assertEqual(records[first]['assignees'],['Alicia','Bob'])
        self.assertEqual(records[second]['assignees'],['Alicia'])
        self.assertEqual(records[first]['revision'],1)
        self.assertFalse(maintenance.save_issue(self.database,1,first,dict(description='Stale',assignees=['Alice'],revision=0)))
        self.assertNotIn('Alice',[person['name'] for person in staff.read_staff(self.database)])

    def test_merge_collapses_duplicate_tags_and_keeps_all_assignments(self):
        first=self.issue(['Alice','Bob'])
        second=self.issue(['Bob'])
        people={person['name']:person for person in staff.read_staff(self.database)}
        result=staff.save_staff(self.database,people['Alice']['id'],dict(name='Bob',phone='07700 900001',revision=0,merge_revision=0))
        self.assertEqual(result,people['Bob']['id'])
        self.assertEqual(self.records()[first]['assignees'],['Bob'])
        self.assertEqual(self.records()[second]['assignees'],['Bob'])
        self.assertEqual(len([person for person in staff.read_staff(self.database) if person['active']]),1)

    def test_removed_staff_keep_history_but_cannot_receive_new_assignments(self):
        issue_id=self.issue(['Alice'])
        person=staff.read_staff(self.database)[0]
        self.assertTrue(staff.set_active(self.database,person['id'],dict(active=False,revision=0)))
        self.assertFalse(staff.set_active(self.database,person['id'],dict(active=True,revision=0)))
        self.assertTrue(maintenance.save_issue(self.database,1,issue_id,dict(description='Updated',assignees=['Alice'],revision=0)))
        with self.assertRaises(ValueError): self.issue(['Alice'])
        self.assertTrue(staff.set_active(self.database,person['id'],dict(active=True,revision=1)))
        self.issue(['Alice'])

    def test_staff_and_tags_are_in_database_backups(self):
        self.issue(['Alice','Bob'])
        backup=Path(self.folder.name)/'backup.sqlite3'
        with closing(sqlite3.connect(self.database)) as source, closing(sqlite3.connect(backup)) as destination:
            source.backup(destination)
        self.assertEqual(staff.read_staff(backup),staff.read_staff(self.database))
        self.assertEqual(maintenance.read_units(backup),maintenance.read_units(self.database))

    def test_http_staff_and_issue_arrays(self):
        from server import Handler
        with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
            server.database=self.database
            worker=threading.Thread(target=server.serve_forever)
            worker.start()
            opener=build_opener(ProxyHandler({}))
            base=f'http://127.0.0.1:{server.server_port}'
            def post(path,values):
                with opener.open(Request(base+path,data=json.dumps(values).encode(),headers={'Content-Type':'application/json'})) as response:
                    return json.load(response)
            try:
                staff_id=post('/api/maintenance/staff',dict(name='Alice',phone='07700 900001'))['staff_id']
                post('/api/maintenance/staff/'+str(staff_id),dict(name='Alice',phone='07700 900002',role='Engineer',revision=0))
                post('/api/maintenance/units/1/issues',dict(description='Repair',assignees=['Alice','Bob'],request_id=str(uuid.uuid4())))
                with opener.open(base+'/api/maintenance') as response:
                    result=json.load(response)
                self.assertEqual(result['units'][0]['issues'][0]['assignees'],['Alice','Bob'])
                self.assertEqual(result['staff'][0]['role'],'Engineer')
                post(f'/api/maintenance/staff/{staff_id}/status',dict(active=False,revision=1))
                with self.assertRaises(HTTPError) as error:
                    post(f'/api/maintenance/staff/{staff_id}/status',dict(active=True,revision=1))
                self.assertEqual(error.exception.code,409)
                error.exception.close()
            finally:
                server.shutdown()
                worker.join()


if __name__=='__main__':
    unittest.main()
