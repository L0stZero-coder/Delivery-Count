"""Private password configuration and signed, expiring application sessions."""
import base64
import hashlib
import hmac
import json
import secrets
import threading
import time
from http.cookies import SimpleCookie, CookieError
from pathlib import Path

COOKIE = 'delivery_session'
SESSION_SECONDS = 12 * 60 * 60

def encode(value):
    return base64.urlsafe_b64encode(value).decode().rstrip('=')

def decode(value):
    return base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))

class SiteAuth:
    def __init__(self, config):
        self.config = config
        if not isinstance(config.get('username'), str) or not 1 <= len(config['username']) <= 80:
            raise ValueError('Invalid login username configuration.')
        if config.get('algorithm') != 'pbkdf2-sha256' or not 100000 <= config.get('iterations', 0) <= 2000000:
            raise ValueError('Invalid login password configuration.')
        self.salt = decode(config['salt'])
        self.password_hash = decode(config['password_hash'])
        self.secret = decode(config['session_secret'])
        if min(len(self.salt), len(self.password_hash), len(self.secret)) < 32:
            raise ValueError('Invalid login secret configuration.')
        self.fingerprint = hashlib.sha256((config['username'] + ':' + config['password_hash']).encode()).hexdigest()
        self.attempts = {}
        self.lock = threading.Lock()

    @classmethod
    def load(cls, path):
        try:
            return cls(json.loads(Path(path).read_text(encoding='utf-8-sig')))
        except FileNotFoundError:
            raise ValueError('Login is not configured. Run scripts/setup-auth.py before starting the application.') from None

    def check_password(self, username, password):
        if not isinstance(username, str) or not isinstance(password, str) or len(username) > 80 or len(password) > 1000:
            return False
        actual = hashlib.pbkdf2_hmac('sha256', password.encode(), self.salt, self.config['iterations'])
        return hmac.compare_digest(actual, self.password_hash) and hmac.compare_digest(username.encode(), self.config['username'].encode())

    def login(self, ip, username, password):
        current = time.time()
        with self.lock:
            self.attempts = {key: value for key, value in self.attempts.items() if current - value[0] < 900}
            first, count = self.attempts.get(ip, (current, 0))
            if count >= 10:
                return None, 429
            self.attempts[ip] = (first, count + 1)
        if not self.check_password(username, password):
            return None, 401
        with self.lock:
            self.attempts.pop(ip, None)
        return self.create_session(), 200

    def create_session(self, expires=None):
        payload = encode(json.dumps({'sub': self.config['username'], 'exp': int(expires or time.time() + SESSION_SECONDS),
                                     'nonce': secrets.token_hex(16), 'version': self.fingerprint}, separators=(',', ':')).encode())
        return payload + '.' + encode(hmac.digest(self.secret, payload.encode(), 'sha256'))

    def authorized(self, cookie_header):
        try:
            cookie = SimpleCookie()
            cookie.load(cookie_header or '')
            token = cookie[COOKIE].value
            if len(token) > 2000:
                return False
            payload, signature = token.split('.')
            if not hmac.compare_digest(decode(signature), hmac.digest(self.secret, payload.encode(), 'sha256')):
                return False
            value = json.loads(decode(payload))
            return (value.get('sub') == self.config['username'] and value.get('version') == self.fingerprint
                    and isinstance(value.get('exp'), int) and time.time() < value['exp'] <= time.time() + SESSION_SECONDS + 60)
        except (ValueError, KeyError, TypeError, UnicodeError, CookieError):
            return False

    @staticmethod
    def cookie(token='', secure=False):
        return COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + str(SESSION_SECONDS if token else 0) + ('; Secure' if secure else '')
