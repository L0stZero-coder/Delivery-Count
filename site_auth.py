"""Private password configuration and signed, expiring application sessions."""
import base64
import hashlib
import hmac
import json
import secrets
import threading
import time
import sqlite3
from contextlib import closing
import account_access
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

    def check_password(self, username, password, account=None):
        if not isinstance(username, str) or not isinstance(password, str) or len(username) > 80 or len(password) > 1000:
            return False
        config=account or self.config
        actual = hashlib.pbkdf2_hmac('sha256', password.encode(), decode(config['salt']), config['iterations'])
        return hmac.compare_digest(actual, decode(config['password_hash'])) and hmac.compare_digest(username.encode(), config['username'].encode())

    def login(self, ip, username, password, database=None):
        current = time.time()
        with self.lock:
            self.attempts = {key: value for key, value in self.attempts.items() if current - value[0] < 900}
            first, count = self.attempts.get(ip, (current, 0))
            if count >= 10:
                return None, 429
            self.attempts[ip] = (first, count + 1)
        name=username.lower() if isinstance(username,str) else ''
        candidate=self.config if name==self.config['username'].lower() else next((row for row in account_access.rows(database) if row['username_key']==name),None)
        check=candidate or self.config
        correct=self.check_password(check['username'],password,check)
        if not candidate or candidate.get('active') is False or not correct:
            return None, 401
        with self.lock:
            self.attempts.pop(ip, None)
        return self.create_session(account=None if candidate is self.config else candidate), 200

    def account_fingerprint(self,account=None):
        return self.fingerprint if account is None else hashlib.sha256((account['username']+':'+account['password_hash']+':'+str(account['revision'])).encode()).hexdigest()

    def create_session(self, expires=None, account=None):
        payload = encode(json.dumps({'sub': (account or self.config)['username'], 'exp': int(expires or time.time() + SESSION_SECONDS),
                                     'nonce': secrets.token_hex(16), 'version': self.account_fingerprint(account)}, separators=(',', ':')).encode())
        return payload + '.' + encode(hmac.digest(self.secret, payload.encode(), 'sha256'))

    def decode_session(self, cookie_header):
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
            return value if isinstance(value.get('exp'),int) and time.time()<value['exp']<=time.time()+SESSION_SECONDS+60 else None
        except (ValueError, KeyError, TypeError, UnicodeError, CookieError):
            return False

    def identity(self,cookie_header,database=None):
        value=self.decode_session(cookie_header)
        if not value:return None
        if value.get('sub')==self.config['username'] and value.get('version')==self.fingerprint:return dict(username=self.config['username'],display_name='Administrator',is_admin=True,active=True)
        account=next((row for row in account_access.rows(database) if row['username']==value.get('sub')),None)
        return account if account and account.get('active') and not account.get('is_admin') and value.get('version')==self.account_fingerprint(account) else None

    def authorized(self,cookie_header,database=None):return bool(self.identity(cookie_header,database))

    @staticmethod
    def account_summary(account):return {key:account.get(key) for key in ('id','username','display_name','permissions','active','revision')}

    def save_account(self,database,account_id,values):
        clean=account_access.clean(values,self.config['username'])
        password=values.get('password','')
        if not isinstance(password,str):raise ValueError('Enter a valid password.')
        credential={}
        if password or account_id is None:
            if not 4<=len(password)<=1000:raise ValueError('Enter a password with 4–1,000 characters.')
            salt=secrets.token_bytes(32)
            credential=dict(algorithm='pbkdf2-sha256',iterations=600000,salt=encode(salt),password_hash=encode(hashlib.pbkdf2_hmac('sha256',password.encode(),salt,600000)))
        with closing(sqlite3.connect(database)) as db, db:
            db.execute('BEGIN IMMEDIATE')
            previous=db.execute('SELECT payload FROM site_accounts WHERE id=?',(account_id,)).fetchone() if account_id is not None else None
            previous=json.loads(previous[0]) if previous else None
            if account_id is not None and (not previous or type(values.get('revision')) is not int or values['revision']!=previous['revision']):raise account_access.Conflict('This account changed. Reload before saving.')
            if db.execute('SELECT 1 FROM site_accounts WHERE username_key=? AND id<>?',(clean['username_key'],account_id or -1)).fetchone():raise account_access.Conflict('That username is already in use.')
            if account_id is None:account_id=db.execute('SELECT COALESCE(MAX(id),0)+1 FROM site_accounts').fetchone()[0]
            record=dict(previous or {},**clean,**credential,id=account_id,revision=previous['revision']+1 if previous else 0)
            db.execute('INSERT INTO site_accounts(id,username_key,payload) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET username_key=excluded.username_key,payload=excluded.payload',(account_id,clean['username_key'],json.dumps(record)))
        return self.account_summary(record)

    @staticmethod
    def cookie(token='', secure=False):
        return COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + str(SESSION_SECONDS if token else 0) + ('; Secure' if secure else '')
