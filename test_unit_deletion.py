import http.client
import json
import sqlite3
import tempfile
import threading
import unittest
import uuid
from contextlib import closing
from pathlib import Path
from http.server import ThreadingHTTPServer
import account_access
import maintenance
from server import Handler
from site_auth import SiteAuth
from test_auth import configuration

class UnitDeletionTests(unittest.TestCase):
    def test_admin_http_deletion_restores_history_and_blocks_staff_and_stale_requests(self):
        with tempfile.TemporaryDirectory() as folder, ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
            server.database=Path(folder)/'units.sqlite3'
            with closing(sqlite3.connect(server.database)) as db,db:
                maintenance.initialize(db)
                account_access.initialize(db)
                db.execute("INSERT INTO maintenance_units(unit_key,details) VALUES ('test',?)",(json.dumps({'Units number':'TEST-1','Unit name':'Test unit'}),))
            issue=maintenance.save_issue(server.database,1,None,dict(description='Preserve this repair',cost='12',request_id=str(uuid.uuid4())))
            maintenance.save_attachment(server.database,issue,'invoice.pdf','invoice',b'%PDF-1.4 preserved')
            before=maintenance.read_units(server.database)[0]
            server.site_auth=SiteAuth(configuration())
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            def request(path,body=None,cookie=None):
                connection=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=10)
                try:
                    headers={'Content-Type':'application/json'}
                    if cookie:headers['Cookie']=cookie
                    connection.request('GET' if body is None else 'POST',path,body=None if body is None else json.dumps(body),headers=headers)
                    response=connection.getresponse();raw=response.read()
                    return response.status,json.loads(raw),response.getheader('Set-Cookie')
                finally:connection.close()
            try:
                owner=request('/api/auth/login',{'username':'admin','password':'test-password'})[2]
                self.assertEqual(request('/api/admin/accounts',{'username':'editor','password':'staff-password','permissions':{'unit_maintenance':'edit'},'active':True},owner)[0],200)
                staff=request('/api/auth/login',{'username':'editor','password':'staff-password'})[2]
                self.assertEqual(request('/api/maintenance/units/1/delete',{'revision':0})[0],401)
                self.assertEqual(request('/api/maintenance/units/1/delete',{'revision':0},staff)[0],403)
                self.assertEqual(request('/api/maintenance/units/deleted',cookie=staff)[0],403)
                self.assertEqual(request('/api/maintenance/units/1/delete',{'revision':99},owner)[0],409)
                self.assertEqual(request('/api/maintenance/units/1/delete',{'revision':0},owner)[0],200)
                self.assertEqual(maintenance.read_units(server.database),[])
                deleted=request('/api/maintenance/units/deleted',cookie=owner)[1]['units'][0]
                self.assertEqual(deleted['issue_count'],1)
                self.assertEqual(deleted['deleted_by'],'admin')
                with self.assertRaises(ValueError):maintenance.save_issue(server.database,1,None,dict(description='Blocked',request_id=str(uuid.uuid4())))
                with self.assertRaises(ValueError):maintenance.save_attachment(server.database,issue,'other.pdf','invoice',b'%PDF-1.4 blocked')
                self.assertFalse(maintenance.update_issue_status(server.database,issue,dict(status='solved',solved_date='2020-01-01',revision=0)))
                self.assertEqual(request('/api/maintenance/units/1/restore',{'revision':1},staff)[0],403)
                self.assertEqual(request('/api/maintenance/units/1/restore',{'revision':0},owner)[0],409)
                self.assertEqual(request('/api/maintenance/units/1/restore',{'revision':1},owner)[0],200)
                restored=maintenance.read_units(server.database)[0]
                self.assertEqual(restored['issues'],before['issues'])
                self.assertEqual(restored['details'],before['details'])
                self.assertEqual(restored['revision'],2)
                self.assertEqual(request('/api/maintenance/units/deleted',cookie=owner)[1]['units'],[])
                self.assertEqual(request('/api/maintenance/issues/1/delete',{'revision':0},staff)[0],403)
                self.assertEqual(request('/api/maintenance/issues/1/delete',{'revision':0},owner)[0],200)
                self.assertEqual(maintenance.read_units(server.database)[0]['issues'],[])
                self.assertEqual(len(request('/api/maintenance/issues/deleted',cookie=owner)[1]['issues']),1)
                self.assertEqual(request('/api/maintenance/issues/1/restore',{'revision':1},owner)[0],200)
                self.assertEqual(len(maintenance.read_units(server.database)[0]['issues'][0]['attachments']),1)
                with self.assertRaises(PermissionError):maintenance.set_unit_deleted(server.database,1,{'revision':2},True,{'is_admin':False})
            finally:server.shutdown();thread.join()

if __name__=='__main__':unittest.main()
