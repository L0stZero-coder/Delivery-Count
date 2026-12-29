import http.client
import json
import tempfile
import threading
import unittest
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from cloud_gateway import CloudGateway, handler_for, validate_origin
from server import Handler, ROOT


class SharedCloudTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.records = []
        self.seen = []
        owner = self

        class Remote(BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def do_GET(self): self.respond()
            def do_POST(self): self.respond()
            def respond(self):
                body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
                owner.seen.append((self.path, dict(self.headers), body))
                if self.path == '/api/auth/login':
                    values = json.loads(body)
                    self.send_response(200)
                    self.send_header('Set-Cookie', 'delivery_session='+values['username']+'; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=43200')
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers(); self.wfile.write(b'{"authenticated":true}'); return
                cookie = self.headers.get('Cookie', '')
                if cookie not in ('delivery_session=admin', 'delivery_session=viewer'):
                    status, result = 401, {'code': 'LOGIN_REQUIRED'}
                elif self.path == '/api/redirect':
                    self.send_response(302); self.send_header('Location', 'https://example.org'); self.end_headers(); return
                elif self.path == '/api/file':
                    self.send_response(206); self.send_header('Content-Type', 'video/mp4'); self.send_header('Content-Range', 'bytes 1-3/5'); self.send_header('Content-Length', '3'); self.end_headers(); self.wfile.write(b'bcd'); return
                elif self.command == 'POST' and cookie.endswith('viewer'):
                    status, result = 403, {'error': 'Permission denied'}
                elif self.command == 'POST':
                    owner.records.append(body.decode()); status, result = 200, {'saved': True}
                else:
                    status, result = 200, {'records': list(owner.records)}
                self.send_response(status); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(json.dumps(result).encode())

        self.remote = self.start(Remote)
        self.origin = 'http://127.0.0.1:'+str(self.remote.server_port)
        self.local = self.start(handler_for(Handler, ROOT))
        self.local.cloud_gateway = CloudGateway(self.origin, allow_http=True, timeout=2)

    def start(self, handler):
        server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        self.stack.callback(lambda: (server.shutdown(), server.server_close(), thread.join()))
        return server

    def request(self, path, body=None, cookie='delivery_session=admin', headers=None, chunked=False):
        connection = http.client.HTTPConnection('127.0.0.1', self.local.server_port, timeout=5)
        try:
            values = {'Cookie': cookie, 'Content-Type': 'application/json', **(headers or {})}
            if chunked: values['Transfer-Encoding'] = 'chunked'
            connection.request('POST' if body is not None else 'GET', path, body, values, encode_chunked=chunked)
            response = connection.getresponse(); raw = response.read()
            result = json.loads(raw) if 'application/json' in response.getheader('Content-Type', '') else raw
            return response.status, result, dict(response.getheaders())
        finally: connection.close()

    def test_browser_tracking_stays_on_pc_even_when_cloud_is_online(self):
        from types import SimpleNamespace
        class LocalBrowser(BaseHTTPRequestHandler):
            def log_message(self,*_):pass
            def do_POST(self):
                self.rfile.read(int(self.headers.get('Content-Length','0')))
                self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(b'{"local_browser":true}')
        runner=self.start(LocalBrowser)
        self.local.cloud_gateway.offline=SimpleNamespace(local_origin='http://127.0.0.1:'+str(runner.server_port),status=lambda:{'ready':True,'mode':'online','epoch':'test'})
        status,result,_=self.request('/api/unit-tracker/browser-agent/start','{}')
        self.assertEqual(status,200);self.assertEqual(result,{'local_browser':True})
        self.assertEqual(self.seen,[])

    def test_local_reads_and_writes_use_cloud_records_and_cloud_account_permissions(self):
        status, _, headers = self.request('/api/auth/login', json.dumps({'username':'viewer'}))
        self.assertEqual(status, 200)
        self.assertNotIn('Secure', headers['Set-Cookie']); self.assertIn('HttpOnly', headers['Set-Cookie'])
        self.assertEqual(self.request('/api/items', '{}', cookie='delivery_session=viewer')[0], 403)
        self.assertEqual(self.request('/api/items', '{"name":"shared"}')[0], 200)
        self.assertEqual(self.records, ['{"name":"shared"}'])
        self.records.append('changed on cloud')
        self.assertEqual(self.request('/api/items')[1]['records'], self.records)
        self.assertEqual(self.request('/api/items', cookie='')[0], 401)

    def test_headers_ranges_and_streamed_uploads_are_forwarded_without_unrelated_credentials(self):
        status, value, headers = self.request('/api/file', headers={'Range':'bytes=1-3'}, cookie='unrelated=secret; delivery_session=admin')
        self.assertEqual((status, value, headers['Content-Range']), (206, b'bcd', 'bytes 1-3/5'))
        self.assertEqual(self.seen[-1][1]['Cookie'], 'delivery_session=admin')
        self.assertEqual(self.seen[-1][1]['Origin'], self.origin)
        self.assertEqual(self.request('/api/upload', iter([b'ab',b'cd']), chunked=True)[0], 200)
        self.assertEqual(self.seen[-1][2], b'abcd')

    def test_local_pages_use_cloud_accounts_and_expose_cloud_settings_navigation(self):
        status, content, _ = self.request('/maintenance')
        self.assertEqual(status, 200); self.assertIn(b'data-auth="required"', content)
        self.assertIn(b'data-hosting="netlify"', content); self.assertIn(b'/cloud-settings', content)
        self.assertEqual(self.request('/cloud-settings')[0], 200)

    def test_cross_site_writes_and_redirecting_upstreams_are_rejected(self):
        self.assertEqual(self.request('/api/items', '{}', headers={'Origin':'https://attacker.example'})[0], 403)
        self.assertEqual(len(self.seen), 0)
        self.assertEqual(self.request('/api/redirect')[0], 502)
        for origin in ['http://site.netlify.app', 'https://localhost', 'https://site.netlify.app/api', 'https://user:pass@site.netlify.app', 'https://site.netlify.app?token=secret']:
            with self.assertRaises(ValueError): validate_origin(origin)

    def test_cloud_outage_does_not_fall_back_to_sqlite(self):
        self.local.cloud_gateway = CloudGateway('http://127.0.0.1:1', allow_http=True, timeout=.2)
        status, result, _ = self.request('/api/items', '{}')
        self.assertEqual(status, 503); self.assertEqual(result['code'], 'SHARED_CLOUD_UNAVAILABLE')
        self.assertFalse(hasattr(self.local, 'database'))

    def test_enabled_offline_service_handles_reads_and_requires_a_fresh_page_for_writes(self):
        owner=self
        class Cached(BaseHTTPRequestHandler):
            def log_message(self,*_):pass
            def do_GET(self):
                self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(b'{"offline":true}')
        mirror=self.start(Cached)
        class Bridge:
            local_origin='http://127.0.0.1:'+str(mirror.server_port)
            def status(self):return {'mode':'online','ready':True,'epoch':'current','pending':0}
            def unavailable(self):pass
            def refresh(self):pass
        self.local.cloud_gateway=CloudGateway('http://127.0.0.1:1',allow_http=True,offline=Bridge(),timeout=.2)
        self.assertEqual(self.request('/api/items')[1],{'offline':True})
        status,result,_=self.request('/api/items','{}')
        self.assertEqual(status,409);self.assertEqual(result['code'],'LOCAL_REFRESH_REQUIRED')
        self.assertFalse(hasattr(self.local,'database'))


if __name__ == '__main__': unittest.main()
