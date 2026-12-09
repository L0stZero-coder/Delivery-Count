import http.client
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from http.server import ThreadingHTTPServer
import account_access
from contextlib import closing
from site_auth import SiteAuth
from server import Handler
from test_auth import configuration

class AccountPermissionsTests(unittest.TestCase):
    def test_local_accounts_are_scoped_and_cannot_escalate_or_reuse_revoked_sessions(self):
        with tempfile.TemporaryDirectory() as folder,ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
            server.database=Path(folder)/'test.sqlite3'
            with closing(sqlite3.connect(server.database)) as db,db:account_access.initialize(db)
            server.site_auth=SiteAuth(configuration())
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            def request(path,body=None,cookie=None):
                connection=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=10)
                try:
                    headers={'Content-Type':'application/json'}
                    if cookie:headers['Cookie']=cookie
                    connection.request('GET' if body is None else 'POST',path,body=json.dumps(body) if body is not None else None,headers=headers)
                    response=connection.getresponse();raw=response.read();data=json.loads(raw) if response.getheader('Content-Type','').startswith('application/json') else None
                    return response.status,data,response.getheader('Set-Cookie'),response.getheader('Location')
                finally:connection.close()
            try:
                owner=request('/api/auth/login',dict(username='admin',password='test-password'))[2]
                status,result,_,_=request('/api/admin/accounts',dict(username='imran',password='staff-password',permissions={'delivery_tracker':'view'},active=True),owner)
                self.assertEqual(status,200);account=result['account']
                status,session,cookie,_=request('/api/auth/login',dict(username='IMRAN',password='staff-password'));self.assertEqual(status,200);self.assertEqual(session['landing_path'],'/')
                self.assertEqual(request('/')[0],302)
                self.assertEqual(request('/',cookie=cookie)[0],200)
                for path in ('/api/admin/accounts','/api/cloud/settings','/api/maintenance','/api/dispatch','/api/activity'):
                    self.assertEqual(request(path,cookie=cookie)[0],403,path)
                self.assertEqual(request('/api/deliveries',{},cookie)[0],403)
                self.assertEqual(request('/maintenance',cookie=cookie)[3],'/')
                self.assertEqual(request('/api/admin/accounts',dict(username='admin',password='xxxx',permissions={'delivery_tracker':'view'}),owner)[0],400)
                self.assertEqual(request('/api/admin/accounts',dict(username='other',password='xxxx',permissions={'admin_settings':'edit'}),owner)[0],400)
                self.assertEqual(request('/api/admin/accounts',dict(username='IMRAN',password='xxxx',permissions={'delivery_tracker':'view'}),owner)[0],409)
                listing=request('/api/admin/accounts',cookie=owner)[1];self.assertNotIn('password_hash',json.dumps(listing))
                changed=dict(account,permissions={'dispatch_tasks':'view'},password='new-password')
                status,result,_,_=request('/api/admin/accounts/'+str(account['id']),changed,owner);self.assertEqual(status,200)
                self.assertFalse(request('/api/auth/session',cookie=cookie)[1]['authenticated'])
                self.assertEqual(request('/api/auth/login',dict(username='imran',password='staff-password'))[0],401)
                _,session,cookie,_=request('/api/auth/login',dict(username='imran',password='new-password'));self.assertEqual(session['landing_path'],'/dispatch')
                self.assertEqual(request('/api/admin/accounts/'+str(account['id']),changed,owner)[0],409)
                status,_,_,_=request('/api/admin/accounts/'+str(account['id']),dict(result['account'],active=False),owner);self.assertEqual(status,200)
                self.assertFalse(request('/api/auth/session',cookie=cookie)[1]['authenticated'])
                self.assertEqual(request('/api/auth/login',dict(username='imran',password='new-password'))[0],401)
            finally:server.shutdown();thread.join()

if __name__=='__main__':unittest.main()
