import json
import sqlite3
import tempfile
import threading
import unittest
import uuid
from contextlib import closing
from datetime import date,timedelta
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler,Request,build_opener

import dispatch_tasks as dispatch
import maintenance


class DispatchTests(unittest.TestCase):
    def setUp(self):
        self.folder=tempfile.TemporaryDirectory();self.addCleanup(self.folder.cleanup)
        self.database=Path(self.folder.name)/'dispatch.sqlite3'
        self.today=date.today().isoformat();self.future=(date.today()+timedelta(days=7)).isoformat()
        with closing(sqlite3.connect(self.database)) as db,db:
            maintenance.initialize(db)
            for unit in (1,2):
                db.execute('INSERT INTO maintenance_units(id,unit_key,details) VALUES(?,?,?)',(unit,str(unit),json.dumps({'Units number':str(unit),'Unit name':'Unit '+str(unit),'Post code':'TW5 9PR'})))
            for contact,name in ((10,'Musawer Stanikzai'),(11,'Other person')):
                db.execute("INSERT INTO maintenance_contacts(id,role,name,name_key) VALUES(?,'maintenance',?,?)",(contact,name,name.casefold()))
            dispatch.initialize(db)
        self.issue=self.add_issue(1,[10,11])
        self.unrelated=self.add_issue(2,[11])
        self.resolved=self.add_issue(1,[10])
        maintenance.update_issue_status(self.database,self.resolved,dict(status='solved',solved_date=self.today,revision=0))

    def add_issue(self,unit,people):
        names={10:'Musawer Stanikzai',11:'Other person'}
        return maintenance.save_issue(self.database,unit,None,dict(description='Repair unit '+str(unit),instructions='Keep these instructions',assignees=[names[person] for person in people],assignee_contact_ids=people,request_id=str(uuid.uuid4())))

    def task(self,**changes):
        return dict(title='Prepare dispatch order',instructions='Use the marked cartons',request_id=str(uuid.uuid4()))|changes

    def test_queue_combines_linked_and_standalone_work_without_duplicates(self):
        task=dispatch.save(self.database,None,self.task())
        with closing(sqlite3.connect(self.database)) as db,db:
            db.execute('UPDATE maintenance_issues SET assigned_to=?,assignees=?,assignee_contact_ids=? WHERE id=?',('Dispatch',json.dumps(['Dispatch']),json.dumps([None]),self.unrelated))
        data=dispatch.read(self.database)
        self.assertEqual(data['pending_count'],3)
        self.assertEqual(dispatch.summary(self.database),{'pending_count':3})
        self.assertEqual(len(data['items']),4)
        self.assertEqual(sum(item['kind']=='issue' and item['id']==self.issue for item in data['items']),1)
        self.assertEqual(next(item for item in data['items'] if item['kind']=='task')['id'],task['id'])

    def test_standalone_create_retries_status_changes_reopening_and_stale_updates(self):
        values=self.task();result=dispatch.save(self.database,None,values)
        self.assertEqual(dispatch.save(self.database,None,values|{'unit_id':1}),result)
        self.assertEqual(dispatch.summary(self.database)['pending_count'],2)
        self.assertTrue(dispatch.save(self.database,result['id'],values|{'status':'postponed','planned_date':self.future,'revision':0}))
        self.assertFalse(dispatch.save(self.database,result['id'],values|{'revision':0}))
        dispatch.save(self.database,result['id'],values|{'status':'solved','solved_date':self.today,'revision':1})
        self.assertEqual(dispatch.summary(self.database)['pending_count'],1)
        dispatch.save(self.database,result['id'],values|{'status':'open','revision':2})
        self.assertEqual(dispatch.summary(self.database)['pending_count'],2)

    def test_unit_task_is_one_real_maintenance_issue_and_updates_are_shared(self):
        values=self.task(unit_id=2);result=dispatch.save(self.database,None,values)
        self.assertEqual(result['kind'],'issue')
        self.assertEqual(dispatch.save(self.database,None,values|{'unit_id':None}),result)
        self.assertEqual(len(maintenance.read_units(self.database)[1]['issues']),2)
        self.assertTrue(dispatch.update_issue(self.database,result['id'],dict(status='solved',solved_date=self.today,revision=0)))
        issue=next(issue for unit in maintenance.read_units(self.database) for issue in unit['issues'] if issue['id']==result['id'])
        self.assertEqual(issue['status'],'solved');self.assertEqual(issue['assignee_contact_ids'],[10])
        self.assertEqual(issue['instructions'],'Use the marked cartons')
        self.assertTrue(dispatch.update_issue(self.database,result['id'],dict(status='open',revision=1)))
        self.assertEqual(next(item for item in dispatch.read(self.database)['items'] if item['kind']=='issue' and item['id']==result['id'])['status'],'open')
        self.assertFalse(dispatch.update_issue(self.database,self.unrelated,dict(status='solved',solved_date=self.today,revision=0)))

    def test_contact_rename_merge_and_removal_retain_dispatch_identity(self):
        maintenance.save_contact(self.database,10,dict(role='maintenance',name='Operations contact',phone='+447700900123',unit_ids=[],revision=0))
        self.assertEqual(dispatch.summary(self.database)['pending_count'],1)
        target=maintenance.save_contact(self.database,None,dict(role='maintenance',name='Dispatch',phone='+447700900123',unit_ids=[]))
        self.assertEqual(maintenance.save_contact(self.database,10,dict(role='maintenance',name='Dispatch',phone='+447700900123',unit_ids=[],revision=1,merge_revision=0)),target)
        maintenance.save_contact(self.database,target,dict(role='maintenance',name='Renamed contact',phone='+447700900123',unit_ids=[],revision=1))
        self.assertEqual(dispatch.summary(self.database)['pending_count'],1)
        result=dispatch.save(self.database,None,self.task(unit_id=1))
        issue=next(issue for unit in maintenance.read_units(self.database) for issue in unit['issues'] if issue['id']==result['id'])
        self.assertEqual(issue['assignee_contact_ids'],[target])

    def test_assignment_changes_move_issues_out_of_dispatch_and_preserve_records(self):
        maintenance.save_issue(self.database,1,self.issue,dict(description='Repair unit 1',assignees=['Other person'],assignee_contact_ids=[11],revision=0))
        self.assertEqual(dispatch.summary(self.database)['pending_count'],0)
        self.assertEqual(sum(len(unit['issues']) for unit in maintenance.read_units(self.database)),3)

    def test_bad_values_and_future_resolution_dates_do_not_create_tasks(self):
        for changes in ({'title':''},{'status':'bad'},{'priority':'bad'},{'status':'postponed'},
                        {'status':'solved','solved_date':self.future},{'planned_date':'2026-02-30'},{'unit_id':True},{'unit_id':999}):
            with self.subTest(changes=changes),self.assertRaises(ValueError):dispatch.save(self.database,None,self.task(**changes))
        self.assertEqual(dispatch.summary(self.database)['pending_count'],1)

    def test_dispatch_records_are_in_whole_database_backups(self):
        dispatch.save(self.database,None,self.task())
        backup=Path(self.folder.name)/'backup.sqlite3'
        with closing(sqlite3.connect(self.database)) as source,closing(sqlite3.connect(backup)) as target:source.backup(target)
        self.assertEqual(dispatch.read(backup),dispatch.read(self.database))
        self.assertEqual(dispatch.summary(backup),dispatch.summary(self.database))

    def test_http_dispatch_page_badge_creation_and_status_update(self):
        from server import Handler
        with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
            server.database=self.database
            worker=threading.Thread(target=server.serve_forever);worker.start()
            opener=build_opener(ProxyHandler({}));base=f'http://127.0.0.1:{server.server_port}'
            def get(path):
                with opener.open(base+path) as response:return response.read()
            def post(path,values):
                with opener.open(Request(base+path,data=json.dumps(values).encode(),headers={'Content-Type':'application/json'})) as response:return json.load(response)
            try:
                self.assertIn(b'Dispatch Tasks',get('/dispatch'))
                for path in ('/','/maintenance','/edit','/delivery'):
                    page=get(path);self.assertIn(b'data-dispatch-nav',page);self.assertIn(b'/dispatch-badge.js',page)
                self.assertEqual(json.loads(get('/api/dispatch/summary'))['pending_count'],1)
                task=post('/api/dispatch/tasks',self.task())
                self.assertEqual(json.loads(get('/api/dispatch'))['pending_count'],2)
                post('/api/dispatch/tasks/'+str(task['id']),self.task(status='solved',solved_date=self.today,revision=0))
                post('/api/dispatch/issues/'+str(self.issue)+'/status',dict(status='solved',solved_date=self.today,revision=0))
                self.assertEqual(json.loads(get('/api/dispatch/summary'))['pending_count'],0)
            finally:server.shutdown();worker.join()


if __name__=='__main__':unittest.main()
