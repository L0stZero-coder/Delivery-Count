import hashlib
import http.client
import json
import secrets
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from server import Handler
from site_auth import SiteAuth, encode

def configuration():
    salt=secrets.token_bytes(32)
    return dict(username='admin',algorithm='pbkdf2-sha256',iterations=100000,salt=encode(salt),
                password_hash=encode(hashlib.pbkdf2_hmac('sha256',b'test-password',salt,100000)),
                session_secret=encode(secrets.token_bytes(32)))

class LoginTests(unittest.TestCase):
    def test_password_sessions_expiry_and_tampering(self):
        auth=SiteAuth(configuration())
        self.assertTrue(auth.check_password('admin','test-password'))
        self.assertFalse(auth.check_password('admin','wrong'))
        token=auth.create_session()
        self.assertTrue(auth.authorized(auth.cookie(token)))
        self.assertFalse(auth.authorized(auth.cookie(token[:-3]+'abc')))
        self.assertFalse(auth.authorized(auth.cookie(auth.create_session(expires=time.time()-1))))
        self.assertFalse(auth.authorized('malformed'))

    def test_local_login_redirects_protects_data_sets_cookie_and_logs_out(self):
        with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
            server.site_auth=SiteAuth(configuration())
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            connection=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=10)
            def call(method,path,value=None,cookie=None,origin=None):
                headers={'Content-Type':'application/json'}
                if cookie:headers['Cookie']=cookie
                if origin:headers['Origin']=origin
                connection.request(method,path,body=json.dumps(value) if value is not None else None,headers=headers)
                response=connection.getresponse();body=response.read();connection.close()
                return response,body
            try:
                response,_=call('GET','/');self.assertEqual(response.status,302);self.assertTrue(response.getheader('Location').startswith('/login'))
                response,body=call('GET','/api/maintenance');self.assertEqual(response.status,401);self.assertEqual(json.loads(body)['code'],'LOGIN_REQUIRED')
                response,body=call('GET','/login');self.assertEqual(response.status,200);self.assertIn(b'Welcome back',body)
                response,_=call('POST','/api/auth/login',{'username':'admin','password':'wrong'});self.assertEqual(response.status,401)
                response,_=call('POST','/api/auth/login',{'username':'admin','password':'test-password'});self.assertEqual(response.status,200);cookie=response.getheader('Set-Cookie');self.assertIn('HttpOnly',cookie);self.assertNotIn('; Secure',cookie)
                response,body=call('GET','/api/auth/session',cookie=cookie);self.assertTrue(json.loads(body)['authenticated'])
                response,body=call('GET','/',cookie=cookie);self.assertEqual(response.status,200);self.assertIn(b'data-auth="required"',body)
                response,_=call('POST','/api/auth/logout',{},cookie,origin='https://other.example');self.assertEqual(response.status,403)
                response,_=call('POST','/api/auth/logout',{});self.assertIn('Max-Age=0',response.getheader('Set-Cookie'))
                response,_=call('GET','/api/maintenance');self.assertEqual(response.status,401)
            finally:connection.close();server.shutdown();thread.join()

    def test_repeated_wrong_passwords_are_rate_limited(self):
        auth=SiteAuth(configuration())
        for index in range(11):
            token,status=auth.login('test-address','admin','wrong')
            self.assertIsNone(token);self.assertEqual(status,401 if index<10 else 429)

if __name__=='__main__':unittest.main()
