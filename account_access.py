"""Shared page-level account permissions and private local account storage."""
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path
POLICY=json.loads(Path(__file__).with_name('access-policy.json').read_text(encoding='utf-8'))
class Conflict(ValueError):pass

def initialize(db):
    db.execute('CREATE TABLE IF NOT EXISTS site_accounts(id INTEGER PRIMARY KEY,username_key TEXT NOT NULL UNIQUE,payload TEXT NOT NULL)')

def rows(database):
    if database is None:return []
    with closing(sqlite3.connect(database)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='site_accounts'").fetchone():return []
        return [json.loads(row[0]) for row in db.execute('SELECT payload FROM site_accounts ORDER BY username_key')]

def can(user,section,write=False):
    return bool(user and (user.get('is_admin') or user.get('permissions',{}).get(section)=='edit' or not write and user.get('permissions',{}).get(section)=='view'))

def public_user(user):
    permissions={item['key']:'edit' for item in POLICY} if user.get('is_admin') else user.get('permissions',{})
    pages=[item for item in POLICY if can(user,item['key'])]
    return dict(username=user['username'],display_name=user.get('display_name') or user['username'],is_admin=bool(user.get('is_admin')),permissions=permissions,pages=pages,landing_path=pages[0]['path'] if pages else '/login')

def page_sections(path):
    if path in ('/unit-tracker','/unit-tracker.html','/mobile-phones','/mobile-phones.html'):return ['delivery_tracker']
    if path in ('/','/index.html'):return ['delivery_tracker']
    for names,sections in [(['/','/index.html','/delivery','/delivery.html'],['delivery_tracker','edit_deliveries']),(['/maintenance','/maintenance.html','/trip-print','/trip-print.html'],['unit_maintenance']),(['/dispatch','/dispatch.html'],['dispatch_tasks']),(['/edit','/edit.html'],['edit_deliveries']),(['/cloud-settings','/cloud-settings.html'],['cloud_settings']),(['/admin-settings','/admin-settings.html'],['admin_settings'])]:
        if path in names:return sections
    return []

def api_sections(path,method='GET'):
    if path=='/api/maintenance/issues/deleted' or re.fullmatch(r'/api/maintenance/issues/\d+/(delete|restore)',path):return ['admin_settings']
    if path=='/api/maintenance/units/deleted' or re.fullmatch(r'/api/maintenance/units/\d+/(delete|restore)',path):return ['admin_settings']
    if path=='/api/unit-tracker' or path.startswith('/api/unit-tracker/'):return ['delivery_tracker']
    if path=='/api/mobile-phones' or path.startswith('/api/mobile-phones/'):return ['delivery_tracker']
    if path=='/api/essentials' or path.startswith('/api/essentials/'):return ['delivery_tracker']
    if path.startswith('/api/admin/'):return ['admin_settings']
    if path.startswith('/api/cloud/'):return ['cloud_settings']
    if path in ('/api/status','/api/auth/session','/api/auth/logout'):return []
    if re.match(r'/api/jobs/',path) or path.startswith('/api/uploads/'):return ['delivery_tracker','edit_deliveries','unit_maintenance']
    if path=='/api/history' or path=='/api/deliveries' and method=='GET':return ['delivery_tracker','edit_deliveries']
    if path=='/api/deliveries' or re.fullmatch(r'/api/deliveries/\d+/status',path):return ['delivery_tracker']
    if path.startswith('/api/deliveries/') or path.startswith('/api/activity'):return ['edit_deliveries']
    if path.startswith('/api/dispatch'):return ['dispatch_tasks']
    if method=='GET' and re.fullmatch(r'/api/maintenance/attachments/\d+',path):return ['unit_maintenance','dispatch_tasks']
    if path.startswith('/api/maintenance'):return ['unit_maintenance']
    return ['admin_settings']

def clean(values,owner):
    name=str(values.get('username','')).strip()
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,79}',name) or name.lower()==owner.lower():raise ValueError('Choose a unique username using letters, numbers, dots, underscores or hyphens.')
    display=str(values.get('display_name','')).strip()
    if len(display)>120:raise ValueError('Use a display name under 120 characters.')
    permissions=values.get('permissions')
    if not isinstance(permissions,dict) or any(key not in {item['key'] for item in POLICY if not item.get('admin_only')} or value not in ('view','edit') for key,value in permissions.items()) or not permissions or values.get('is_admin'):raise ValueError('Choose at least one permitted section. Cloud and admin settings are reserved for the administrator.')
    active=values.get('active',True)
    if type(active) is not bool:raise ValueError('Choose a valid account status.')
    return dict(username=name,username_key=name.lower(),display_name=display,permissions=permissions,active=active,is_admin=False)
