"""Configure application login locally without putting credentials in source control."""
import argparse
import base64
import getpass
import hashlib
import json
import secrets
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
def encode(value):
    return base64.urlsafe_b64encode(value).decode().rstrip('=')

def configure(username, password, output):
    if not username or len(username)>80 or not password or len(password)>1000:
        raise ValueError('Enter a username and password.')
    salt = secrets.token_bytes(32)
    config = dict(username=username, algorithm='pbkdf2-sha256', iterations=600000, salt=encode(salt),
                  password_hash=encode(hashlib.pbkdf2_hmac('sha256',password.encode(),salt,600000)),
                  session_secret=encode(secrets.token_bytes(32)))
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix('.tmp')
    temporary.write_text(json.dumps(config,indent=2)+'\n',encoding='utf-8')
    temporary.replace(output)
    print('Private application login configured for '+username+'.')

if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--username',default='admin')
    parser.add_argument('--password-stdin',action='store_true')
    parser.add_argument('--output',type=Path,default=ROOT/'private-config/site-auth.json')
    values=parser.parse_args()
    password=sys.stdin.readline().rstrip('\r\n') if values.password_stdin else getpass.getpass('Password: ')
    configure(values.username,password,values.output.resolve())
