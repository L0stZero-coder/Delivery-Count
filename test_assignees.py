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


class AssigneeTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.database = Path(self.folder.name) / 'assignees.sqlite3'
        with closing(sqlite3.connect(self.database)) as db, db:
            maintenance.initialize(db)
            db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES('unit','{}')")
        self.manager = self.contact('Alice', 'manager')
        self.gm = self.contact('Bob', 'gm')

    def contact(self, name, role):
        return maintenance.save_contact(self.database, None, dict(name=name,role=role,phone='07700 900001'))

    def issue(self, names, ids=None):
        values=dict(description='Repair',assignees=names,request_id=str(uuid.uuid4()))
        if ids is not None:
            values['assignee_contact_ids']=ids
        return maintenance.save_issue(self.database,1,None,values)

    def records(self):
        return {issue['id']:issue for issue in maintenance.read_units(self.database)[0]['issues']}

    def rename(self, contact_id, name):
        current=next(person for person in maintenance.read_contacts(self.database) if person['id']==contact_id)
        return maintenance.save_contact(self.database,contact_id,dict(role=current['role'],name=name,phone=current['phone'],revision=current['revision']))

    def test_migration_links_matches_and_preserves_unmatched_and_ambiguous_names(self):
        self.contact('Alice','gm')
        with closing(sqlite3.connect(self.database)) as db, db:
            for name in ('Bob','Usman Tahir','Alice'):
                db.execute("INSERT INTO maintenance_issues(unit,description,assigned_to,status,request_id) VALUES(1,'Keep history',?,'open',?)",(name,str(uuid.uuid4())))
            maintenance.initialize(db)
            maintenance.initialize(db)
        records=self.records()
        self.assertEqual(records[1]['assignee_contact_ids'],[self.gm])
        self.assertEqual(records[2]['assignees'],['Usman Tahir'])
        self.assertEqual(records[2]['assignee_contact_ids'],[None])
        self.assertEqual(records[3]['assignee_contact_ids'],[None])
        self.assertEqual(records[2]['revision'],0)
        self.assertTrue(maintenance.save_issue(self.database,1,2,dict(description='Updated',assignees=['Usman Tahir'],assignee_contact_ids=[None],revision=0)))
        with self.assertRaises(ValueError): self.issue(['Usman Tahir'],[None])

    def test_multiple_assignments_use_contact_names_and_deduplicate_ids(self):
        issue_id=self.issue(['stale text','Bob','Alice'],[self.manager,self.gm,self.manager])
        record=self.records()[issue_id]
        self.assertEqual(record['assignees'],['Alice','Bob'])
        self.assertEqual(record['assignee_contact_ids'],[self.manager,self.gm])
        self.assertEqual(record['assigned_to'],'Alice; Bob')
        legacy_client=self.issue([' alice ','bob'])
        self.assertEqual(self.records()[legacy_client]['assignee_contact_ids'],[self.manager,self.gm])

    def test_invalid_new_assignments_do_not_create_directory_entries(self):
        for names,ids in [(['Unknown'],None),(['Unknown'],[None]),(['Alice'],[999]),(['Alice'],[True]),(['Alice'],[]),(['Alice'],['1']),(['Alice']*21,[self.manager]*21)]:
            with self.subTest(names=names,ids=ids), self.assertRaises(ValueError): self.issue(names,ids)
        self.assertEqual(len(maintenance.read_contacts(self.database)),2)
        self.assertEqual(self.records(),{})

    def test_contact_rename_updates_all_assigned_issues_and_rejects_stale_edits(self):
        first=self.issue(['Alice','Bob'],[self.manager,self.gm])
        second=self.issue(['Alice'],[self.manager])
        self.rename(self.manager,'Alicia')
        records=self.records()
        self.assertEqual(records[first]['assignees'],['Alicia','Bob'])
        self.assertEqual(records[second]['assignees'],['Alicia'])
        self.assertEqual(records[first]['revision'],1)
        self.assertFalse(maintenance.save_issue(self.database,1,first,dict(description='Stale',assignees=['Alice'],assignee_contact_ids=[self.manager],revision=0)))

    def test_same_name_in_two_roles_stays_distinct_and_merge_updates_ids(self):
        second=self.contact('Alice','gm')
        issue_id=self.issue(['Alice','Alice','Bob'],[self.manager,second,self.gm])
        with self.assertRaises(ValueError): self.issue(['Alice'])
        self.rename(self.manager,'Alicia')
        self.assertEqual(self.records()[issue_id]['assignees'],['Alicia','Alice','Bob'])
        self.assertEqual(self.rename(second,'Bob'),self.gm)
        record=self.records()[issue_id]
        self.assertEqual(record['assignees'],['Alicia','Bob'])
        self.assertEqual(record['assignee_contact_ids'],[self.manager,self.gm])

    def test_removed_contacts_keep_existing_assignments_but_cannot_receive_new_ones(self):
        issue_id=self.issue(['Alice'],[self.manager])
        self.assertTrue(maintenance.set_contact_active(self.database,self.manager,dict(active=False,revision=0)))
        with self.assertRaises(ValueError): self.issue(['Alice'],[self.manager])
        self.assertTrue(maintenance.save_issue(self.database,1,issue_id,dict(description='Updated',assignees=['Alice'],assignee_contact_ids=[self.manager],revision=0)))
        self.assertTrue(maintenance.set_contact_active(self.database,self.manager,dict(active=True,revision=1)))
        self.issue(['Alice'],[self.manager])

    def test_assignments_are_preserved_in_backups(self):
        self.issue(['Alice','Bob'],[self.manager,self.gm])
        backup=Path(self.folder.name)/'backup.sqlite3'
        with closing(sqlite3.connect(self.database)) as source, closing(sqlite3.connect(backup)) as destination:
            source.backup(destination)
        self.assertEqual(maintenance.read_units(backup),maintenance.read_units(self.database))

    def test_http_uses_contacts_and_staff_section_and_api_are_removed(self):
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
                post('/api/maintenance/units/1/issues',dict(description='Repair',assignees=['Alice','Bob'],assignee_contact_ids=[self.manager,self.gm],request_id=str(uuid.uuid4())))
                with opener.open(base+'/api/maintenance') as response:
                    result=json.load(response)
                self.assertNotIn('staff',result)
                self.assertEqual(result['units'][0]['issues'][0]['assignee_contact_ids'],[self.manager,self.gm])
                with opener.open(base+'/maintenance') as response:
                    html=response.read().decode()
                self.assertNotIn('id="view-staff"',html)
                self.assertNotIn('id="staff-dialog"',html)
                for path in ('/api/maintenance/staff','/api/maintenance/staff/1','/api/maintenance/staff/1/status'):
                    with self.assertRaises(HTTPError) as error: post(path,{})
                    self.assertEqual(error.exception.code,404)
                    error.exception.close()
            finally:
                server.shutdown()
                worker.join()


if __name__=='__main__':
    unittest.main()
