"""Serve the local interface against the authoritative, authenticated cloud API."""
import http.client
import json
import os
import ssl
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit

from request_body import decode_chunked

LIMIT = 100 * 1024 * 1024


def configured_origin(root):
    value = os.environ.get('DELIVERY_SHARED_CLOUD_URL')
    if value is not None:
        return validate_origin(value)
    path = Path(root) / 'private-config' / 'shared-database.json'
    if not path.exists():
        return None
    return validate_origin(json.loads(path.read_text(encoding='utf-8-sig'))['api_origin'])


def validate_origin(value, allow_http=False):
    parsed = urlsplit(str(value))
    if (parsed.scheme not in (('https', 'http') if allow_http else ('https',))
            or not parsed.hostname or parsed.username or parsed.password
            or parsed.path not in ('', '/') or parsed.query or parsed.fragment
            or not allow_http and (not parsed.hostname.endswith('.netlify.app') or parsed.port not in (None, 443))):
        raise ValueError('Shared database origin must be the HTTPS origin of your Netlify application, without an /api suffix.')
    return parsed.scheme + '://' + parsed.netloc


class CloudGateway:
    def __init__(self, origin, *, allow_http=False, timeout=90, offline=None):
        self.origin = validate_origin(origin, allow_http)
        self.target = urlsplit(self.origin)
        self.timeout = timeout
        self.offline = offline

    def forward(self, handler, force_local=False):
        target = urlsplit(handler.path)
        if target.scheme or target.netloc or not (target.path == '/api' or target.path.startswith('/api/')):
            handler.json(400, {'error': 'Invalid application API path.'})
            return
        try:
            values = handler.headers.get_all('Content-Length', [])
            if len(values) > 1:
                raise ValueError()
            size = int(values[0]) if values else 0
            if not 0 <= size <= LIMIT:
                raise ValueError()
        except ValueError:
            handler.close_connection = True
            handler.json(413, {'error': 'Invalid upload size. Maximum file size is 100 MB.'})
            return
        connection = None
        started = False
        state = self.offline.status() if self.offline else {}
        if self.offline and state.get('ready') and handler.command=='POST' and not target.path.startswith(('/api/auth/','/api/local-state','/api/unit-tracker/browser-agent')) and handler.headers.get('X-Local-Epoch')!=state.get('epoch'):
            handler.json(409,{'error':'The offline changes have been synchronised. Refresh this page before saving again; any open form entries are still visible.','code':'LOCAL_REFRESH_REQUIRED'}); return
        local = self.offline and (force_local or target.path.startswith(('/api/local-state','/api/unit-tracker/browser-agent')) or state.get('ready') and state.get('mode')!='online' and not (state.get('mode')=='syncing' and not state.get('pending')))
        destination = urlsplit(self.offline.local_origin) if local else self.target
        origin = self.offline.local_origin if local else self.origin
        try:
            body = handler.rfile.read(size) if size else None
            if body is not None and len(body) != size:
                handler.json(400, {'error': 'The upload ended before the complete file arrived.'})
                return
            headers = {'Accept': handler.headers.get('Accept', 'application/json'), 'Origin': origin, 'User-Agent':'DeliveryCount-LocalGateway/1.0'}
            for name in ('Content-Type', 'Range', 'If-Range', 'Idempotency-Key'):
                if handler.headers.get(name):
                    headers[name] = handler.headers[name]
            cookie = SimpleCookie()
            try:
                cookie.load(handler.headers.get('Cookie', ''))
                if 'delivery_session' in cookie:
                    headers['Cookie'] = 'delivery_session=' + cookie['delivery_session'].value
            except CookieError:
                pass
            if destination.scheme == 'https':
                connection = http.client.HTTPSConnection(destination.hostname, destination.port, timeout=min(self.timeout,20) if self.offline else self.timeout, context=ssl.create_default_context())
            else:
                connection = http.client.HTTPConnection(destination.hostname, destination.port, timeout=self.timeout)
            connection.request(handler.command, handler.path, body=body, headers=headers)
            response = connection.getresponse()
            if self.offline and not local and response.status in (429,500,502,503,504):
                response.read(); connection.close(); self.offline.unavailable()
                if handler.command=='GET': return self.forward(handler,force_local=True)
                handler.json(503,{'error':'Netlify is unavailable. Offline mode is ready. This cloud save was not confirmed; check the record, then retry saving locally.','code':'OFFLINE_RETRY_REQUIRED'}); return
            if 300 <= response.status < 400:
                handler.json(502, {'error': 'The cloud API redirected unexpectedly. Check the shared database URL.'})
                return
            handler.send_response(response.status)
            allowed = {'content-type', 'content-length', 'content-encoding', 'content-disposition', 'content-range',
                       'accept-ranges', 'etag', 'last-modified', 'retry-after', 'x-nf-request-id'}
            for name, value in response.getheaders():
                if name.lower() in allowed:
                    handler.send_header(name, value)
                elif name.lower() == 'set-cookie' and value.startswith('delivery_session='):
                    # The PC serves HTTP on its local network; retain the cloud's
                    # HttpOnly, SameSite, expiry and path, without an HTTPS-only flag.
                    value = '; '.join(part.strip() for part in value.split(';') if part.strip().lower() != 'secure')
                    handler.send_header('Set-Cookie', value)
            handler.send_header('Cache-Control', 'no-store')
            handler.send_header('X-Content-Type-Options', 'nosniff')
            handler.send_header('Connection', 'close')
            handler.end_headers()
            started = True
            handler.close_connection = True
            while True:
                chunk = response.read(65536)
                if not chunk:
                    break
                handler.wfile.write(chunk)
            if self.offline and not local and response.status<300 and (handler.command=='POST' or target.path.startswith('/api/jobs/')):
                self.offline.refresh()
        except (OSError, http.client.HTTPException):
            handler.close_connection = True
            if self.offline and not local:
                self.offline.unavailable()
                if not started and handler.command=='GET':return self.forward(handler,force_local=True)
            if not started:
                handler.json(503, {'error': 'Cannot reach the shared Netlify database. Check the internet connection. No local copy was changed.', 'code': 'SHARED_CLOUD_UNAVAILABLE'})
        finally:
            if connection:
                connection.close()


def handler_for(base_handler, root):
    root = Path(root)

    class SharedCloudHandler(base_handler):
        def parse_request(self):
            if not BaseHTTPRequestHandler.parse_request(self):
                return False
            path = urlsplit(self.path)
            origin = self.headers.get('Origin')
            if path.scheme or path.netloc or self.command not in ('GET', 'HEAD') and (
                    self.headers.get('Sec-Fetch-Site') == 'cross-site'
                    or origin and urlsplit(origin).netloc != self.headers.get('Host')):
                self.close_connection = True
                self.json(403, {'error': 'Open this form on the local application website before saving.'})
                return False
            encoding = self.headers.get('Transfer-Encoding')
            if encoding:
                if encoding.lower() != 'chunked' or self.headers.get('Content-Length') is not None or self.command != 'POST':
                    self.close_connection = True
                    self.json(400, {'error': 'Invalid upload transfer encoding.'})
                    return False
                try:
                    self.rfile, length = decode_chunked(self.rfile, LIMIT)
                except (ValueError, OverflowError) as error:
                    self.close_connection = True
                    self.json(413 if isinstance(error, OverflowError) else 400, {'error': str(error)})
                    return False
                del self.headers['Transfer-Encoding']
                self.headers['Content-Length'] = str(length)
            return True

        def reply(self, status, content, mime):
            if mime.startswith('text/html'):
                content = content.replace(b'<html ', b'<html data-auth="required" data-hosting="netlify" data-database="shared-cloud" ', 1)
                content = content.replace(b'</nav>', b'<a class="nav-link" href="/cloud-settings">Cloud settings</a></nav>')
                if getattr(self.server.cloud_gateway,'offline',None):
                    epoch=self.server.cloud_gateway.offline.status().get('epoch','')
                    content=content.replace(b'<html ',b'<html data-local-epoch="'+epoch.encode()+b'" ',1).replace(b'</body>',b'<script src="/offline-state.js"></script></body>')
            super().reply(status, content, mime)

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == '/api' or path.startswith('/api/'):
                self.server.cloud_gateway.forward(self)
            elif path in ('/cloud-settings', '/cloud-settings.html', '/cloud-settings.js'):
                filename = 'cloud-settings.js' if path.endswith('.js') else 'cloud-settings.html'
                self.reply(200, (root / filename).read_bytes(), 'text/javascript; charset=utf-8' if filename.endswith('.js') else 'text/html; charset=utf-8')
            elif path=='/offline-state.js':
                self.reply(200,(root/'offline-state.js').read_bytes(),'text/javascript; charset=utf-8')
            elif path == '/healthz':
                self.json(200, {'status': 'ok', 'mode': 'shared-netlify', 'database': self.server.cloud_gateway.origin})
            else:
                super().do_GET()

        def do_POST(self):
            self.server.cloud_gateway.forward(self)

        def do_HEAD(self):
            self.server.cloud_gateway.forward(self)

    return SharedCloudHandler
