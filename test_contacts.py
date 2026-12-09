import base64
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
from site_auth import SiteAuth
from test_auth import configuration

PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMwrZj4HwAEYgI+EemlsAAAAABJRU5ErkJggg==')


class ContactTests(unittest.TestCase):
    def test_old_contact_role_constraint_migrates_without_changing_contact_ids(self):
        with tempfile.TemporaryDirectory() as folder:
            database=Path(folder)/'old-roles.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                db.execute("""CREATE TABLE maintenance_contacts (
                    id INTEGER PRIMARY KEY,role TEXT NOT NULL CHECK(role IN ('manager','gm')),
                    name TEXT NOT NULL,name_key TEXT NOT NULL,phone TEXT NOT NULL DEFAULT '',
                    active INTEGER NOT NULL DEFAULT 1,revision INTEGER NOT NULL DEFAULT 0,UNIQUE(role,name_key))""")
                rows=[(13,'manager','Existing Manager','existing manager','07700 900001',1,4),
                      (27,'gm','Removed GM','removed gm','07700 900002',0,8)]
                db.executemany('INSERT INTO maintenance_contacts VALUES(?,?,?,?,?,?,?)',rows)
                maintenance.initialize(db)
                maintenance.initialize(db)
                self.assertEqual(db.execute('SELECT * FROM maintenance_contacts ORDER BY id').fetchall(),rows)
                self.assertEqual(db.execute('PRAGMA quick_check').fetchall(),[('ok',)])
            contact_id=maintenance.save_contact(database,None,dict(role='maintenance',name='Technician',phone='07700 900003'))
            self.assertGreater(contact_id,27)
            with closing(sqlite3.connect(database)) as db, db:
                with self.assertRaises(sqlite3.IntegrityError):
                    db.execute("INSERT INTO maintenance_contacts(role,name,name_key) VALUES('invalid','Wrong','wrong')")

    def test_maintenance_contacts_support_issue_assignments_without_changing_unit_owners(self):
        with tempfile.TemporaryDirectory() as folder:
            database=self.make_database(folder)
            units_before=maintenance.read_units(database)
            values=dict(role='maintenance',name='Repair Technician',phone='07700 900006')
            contact_id=maintenance.save_contact(database,None,values)
            self.assertEqual(maintenance.save_contact(database,None,values),contact_id)
            issue_id=maintenance.save_issue(database,1,None,dict(description='Repair',assignees=['Repair Technician'],assignee_contact_ids=[contact_id],request_id=str(uuid.uuid4())))
            self.assertTrue(maintenance.save_contact(database,contact_id,dict(values,name='Lead Technician',revision=0)))
            self.assertFalse(maintenance.save_contact(database,contact_id,dict(values,revision=0)))
            self.assertEqual(maintenance.read_units(database)[0]['issues'][0]['assignees'],['Lead Technician'])
            self.assertTrue(maintenance.set_contact_active(database,contact_id,dict(active=False,revision=1)))
            self.assertEqual(maintenance.read_units(database)[0]['issues'][0]['id'],issue_id)
            self.assertTrue(maintenance.set_contact_active(database,contact_id,dict(active=True,revision=2)))
            self.assertEqual(next(contact['unit_ids'] for contact in maintenance.read_contacts(database) if contact['id']==contact_id),[])
            for before,after in zip(units_before,maintenance.read_units(database)):
                self.assertEqual((before['details'],before['revision']),(after['details'],after['revision']))
            with self.assertRaises(ValueError):
                maintenance.save_contact(database,None,dict(values,unit_ids=[1],unit_revisions={'1':0}))

    def test_startup_migrates_existing_units_before_serving(self):
        import os
        import socket
        import subprocess
        import sys
        import time
        with tempfile.TemporaryDirectory() as folder:
            database=Path(folder)/'existing.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                db.execute('CREATE TABLE maintenance_units(id INTEGER PRIMARY KEY,unit_key TEXT UNIQUE,details TEXT)')
                db.execute('INSERT INTO maintenance_units VALUES(1,?,?)',('existing',json.dumps({'Units number':'Existing','Manager':'Legacy manager','GM':'Legacy GM'})))
            with socket.socket() as probe:
                probe.bind(('127.0.0.1',0))
                port=probe.getsockname()[1]
            env=os.environ.copy()
            login_config=configuration()
            auth=SiteAuth(login_config)
            cookie=auth.cookie(auth.create_session())
            env['DELIVERY_LOGIN_CONFIG']=json.dumps(login_config)
            env['PYTHONPATH']=os.pathsep.join(sys.path)
            process=subprocess.Popen([sys._base_executable,str(Path(__file__).with_name('server.py')),'--host','127.0.0.1','--port',str(port),'--database',str(database)],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
            opener=build_opener(ProxyHandler({}))
            result=None
            try:
                deadline=time.monotonic()+8
                while time.monotonic()<deadline:
                    if process.poll() is not None:
                        self.fail(process.stderr.read().decode())
                    try:
                        with opener.open(Request(f'http://127.0.0.1:{port}/api/maintenance',headers={'Cookie':cookie}),timeout=.3) as response:
                            result=json.load(response)
                        break
                    except OSError:
                        time.sleep(.05)
                self.assertIsNotNone(result,'Server did not start after migrating contacts')
                self.assertEqual(len(result['contacts']),2)
                self.assertEqual(len(result['units']),1)
            finally:
                process.terminate()
                process.communicate(timeout=5)

    def make_database(self, folder):
        database=Path(folder)/'contacts.sqlite3'
        with closing(sqlite3.connect(database)) as db, db:
            maintenance.initialize(db)
            for number,manager in [('1','Original Manager'),('2','Other Manager')]:
                details=dict.fromkeys(maintenance.UNIT_FIELDS,'')
                details.update({'Units number':number,'Unit name':'Test unit '+number,'Manager':manager,'GM':'Original GM'})
                db.execute('INSERT INTO maintenance_units(unit_key,details) VALUES(?,?)',(number,json.dumps(details)))
            maintenance.initialize(db)
        return database

    def test_contacts_seed_assign_rename_remove_and_restore(self):
        with tempfile.TemporaryDirectory() as folder:
            database=self.make_database(folder)
            contacts=maintenance.read_contacts(database)
            self.assertEqual(len(contacts),3)
            manager=next(item for item in contacts if item['name']=='Original Manager')
            self.assertEqual(manager['unit_ids'],[1])
            issue_id=maintenance.save_issue(database,1,None,dict(description='Keep this history',request_id=str(uuid.uuid4())))
            values=dict(role='manager',name='Updated Manager',phone='+44 7700 900000',unit_ids=[1,2],unit_revisions={'1':0,'2':0},revision=0)
            self.assertEqual(maintenance.save_contact(database,manager['id'],values),manager['id'])
            units=maintenance.read_units(database)
            self.assertTrue(all(unit['details']['Manager']=='Updated Manager' for unit in units))
            self.assertTrue(all(unit['revision']==1 for unit in units))
            contact=next(item for item in maintenance.read_contacts(database) if item['id']==manager['id'])
            self.assertEqual(contact['phone'],values['phone'])
            self.assertEqual(contact['unit_ids'],[1,2])
            self.assertFalse(maintenance.save_contact(database,manager['id'],values))
            self.assertTrue(maintenance.set_contact_active(database,manager['id'],{'active':False,'revision':1}))
            self.assertFalse(maintenance.set_contact_active(database,manager['id'],{'active':False,'revision':1}))
            units=maintenance.read_units(database)
            self.assertTrue(all(unit['details']['Manager']=='' for unit in units))
            self.assertEqual(units[0]['issues'][0]['id'],issue_id)
            with closing(sqlite3.connect(database)) as db, db:
                maintenance.initialize(db)
            removed=next(item for item in maintenance.read_contacts(database) if item['id']==manager['id'])
            self.assertEqual(removed['active'],0)  # Startup cannot recreate a removed staff member.
            self.assertTrue(maintenance.set_contact_active(database,manager['id'],{'active':True,'revision':2}))
            restored=next(item for item in maintenance.read_contacts(database) if item['id']==manager['id'])
            self.assertEqual(restored['unit_ids'],[])

    def test_contact_conflicts_duplicate_roles_and_unit_edits(self):
        with tempfile.TemporaryDirectory() as folder:
            database=self.make_database(folder)
            values=dict(role='manager',name='New Manager',phone='07700 900001',unit_ids=[1],unit_revisions={'1':0})
            manager_id=maintenance.save_contact(database,None,values)
            self.assertEqual(maintenance.save_contact(database,None,values),manager_id)  # Safe create retry.
            with self.assertRaises(ValueError):
                maintenance.save_contact(database,None,dict(values,unit_ids=[]))
            unit=maintenance.read_units(database)[0]
            changed=dict(unit['details'],Manager='Different Manager')
            self.assertTrue(maintenance.save_unit(database,1,dict(details=changed,revision=1)))
            self.assertFalse(maintenance.save_contact(database,manager_id,dict(values,revision=0,phone='07700 900002')))
            self.assertEqual(next(item['phone'] for item in maintenance.read_contacts(database) if item['id']==manager_id),'07700 900001')
            self.assertEqual(maintenance.read_units(database)[0]['details']['Manager'],'Different Manager')
            gm_id=maintenance.save_contact(database,None,dict(values,role='gm',unit_revisions={'1':2}))
            self.assertNotEqual(gm_id,manager_id)
            self.assertEqual(maintenance.read_units(database)[0]['details']['GM'],'New Manager')
            for changes in ({'role':'bad'},{'name':''},{'phone':'bad'},{'unit_ids':[999]},{'unit_ids':[True]}):
                with self.assertRaises(ValueError):
                    maintenance.save_contact(database,None,dict(values,**changes))

    def test_rename_to_existing_contact_combines_assignments_and_shared_updates(self):
        for role in ('manager','gm'):
            with self.subTest(role=role), tempfile.TemporaryDirectory() as folder:
                database=self.make_database(folder)
                if role=='gm':
                    maintenance.save_contact(database,None,dict(role='gm',name='Other GM',phone='07700 900004',unit_ids=[2],unit_revisions={'2':0}))
                contacts=[contact for contact in maintenance.read_contacts(database) if contact['role']==role]
                source=next(contact for contact in contacts if contact['name'] in ('Original Manager','Original GM'))
                target=next(contact for contact in contacts if contact['name'] in ('Other Manager','Other GM'))
                issue_id=maintenance.save_issue(database,1,None,dict(description='Retain issue history',request_id=str(uuid.uuid4())))
                units=maintenance.read_units(database)
                values=dict(role=role,name=target['name'],phone='+44 7700 900005',unit_ids=[1],
                            unit_revisions={str(unit['id']):unit['revision'] for unit in units},revision=source['revision'],merge_revision=target['revision'])
                self.assertFalse(maintenance.save_contact(database,source['id'],dict(values,merge_revision=99)))
                self.assertEqual(maintenance.save_contact(database,source['id'],values),target['id'])
                field='Manager' if role=='manager' else 'GM'
                units=maintenance.read_units(database)
                self.assertTrue(all(unit['details'][field]==target['name'] for unit in units))
                self.assertEqual(units[0]['issues'][0]['id'],issue_id)
                contacts=maintenance.read_contacts(database)
                combined=next(contact for contact in contacts if contact['id']==target['id'])
                self.assertEqual(combined['unit_ids'],[1,2])
                self.assertEqual(combined['phone'],values['phone'])
                self.assertEqual(next(contact['active'] for contact in contacts if contact['id']==source['id']),0)
                self.assertEqual(len([contact for contact in contacts if contact['active'] and contact['role']==role]),1)
                changed=dict(values,name='Updated shared contact',phone='07700 900006',unit_ids=[1,2],revision=combined['revision'],
                             unit_revisions={str(unit['id']):unit['revision'] for unit in units})
                maintenance.save_contact(database,target['id'],changed)
                self.assertTrue(all(unit['details'][field]=='Updated shared contact' for unit in maintenance.read_units(database)))
                self.assertEqual(next(contact['phone'] for contact in maintenance.read_contacts(database) if contact['id']==target['id']),'07700 900006')

    def test_unit_photos_and_database_backup(self):
        with tempfile.TemporaryDirectory() as folder:
            database=self.make_database(folder)
            self.assertTrue(maintenance.save_unit_photo(database,1,'unit.png',PNG,0))
            self.assertTrue(maintenance.save_unit_photo(database,1,'unit.png',PNG,0))
            self.assertFalse(maintenance.save_unit_photo(database,1,'new.png',PNG+b'changed',0))
            self.assertTrue(maintenance.save_unit_photo(database,1,'new.png',PNG+b'changed',1))
            unit=maintenance.read_units(database)[0]
            self.assertEqual(unit['photo']['revision'],2)
            self.assertEqual(unit['photo']['mime'],'image/png')
            self.assertNotIn('content',unit['photo'])
            self.assertEqual(maintenance.read_unit_photo(database,1)['content'],PNG+b'changed')
            for name,content in [('bad.svg',b'<svg/>'),('bad.png',b'not an image'),('large.png',b'0'*(10*1024*1024+1))]:
                with self.assertRaises(ValueError):
                    maintenance.save_unit_photo(database,1,name,content,2)
            backup=Path(folder)/'backup.sqlite3'
            with closing(sqlite3.connect(database)) as source, closing(sqlite3.connect(backup)) as destination:
                source.backup(destination)
            self.assertEqual(maintenance.read_unit_photo(backup,1)['content'],PNG+b'changed')
            self.assertEqual(len(maintenance.read_contacts(backup)),3)

    def test_contact_and_photo_http_endpoints(self):
        from server import Handler
        with tempfile.TemporaryDirectory() as folder:
            database=self.make_database(folder)
            with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
                server.database=database
                worker=threading.Thread(target=server.serve_forever)
                worker.start()
                opener=build_opener(ProxyHandler({}))
                base=f'http://127.0.0.1:{server.server_port}'
                def post(path,values):
                    with opener.open(Request(base+path,data=json.dumps(values).encode(),headers={'Content-Type':'application/json'})) as response:
                        return json.load(response)
                try:
                    contact_id=post('/api/maintenance/contacts',dict(role='manager',name='HTTP Manager',phone='07700 900003',unit_ids=[1],unit_revisions={'1':0}))['contact_id']
                    post(f'/api/maintenance/contacts/{contact_id}/status',dict(active=False,revision=0))
                    with self.assertRaises(HTTPError) as error:
                        post(f'/api/maintenance/contacts/{contact_id}/status',dict(active=True,revision=0))
                    self.assertEqual(error.exception.code,409)
                    error.exception.close()
                    with opener.open(Request(base+'/api/maintenance/units/1/photo?name=unit.png&revision=0',data=PNG,headers={'Content-Type':'application/octet-stream'})) as response:
                        self.assertTrue(json.load(response)['saved'])
                    with opener.open(base+'/api/maintenance/units/1/photo') as response:
                        self.assertEqual(response.headers['Content-Type'],'image/png')
                        self.assertEqual(response.headers['X-Content-Type-Options'],'nosniff')
                        self.assertEqual(response.read(),PNG)
                    with opener.open(base+'/api/maintenance') as response:
                        result=json.load(response)
                        self.assertIn('contacts',result)
                        self.assertEqual(result['units'][0]['photo']['mime'],'image/png')
                finally:
                    server.shutdown()
                    worker.join()


if __name__=='__main__':
    unittest.main()
