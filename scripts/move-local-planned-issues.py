"""Copy missing pending issues through the cloud application's normal APIs.

Cloud records with an existing request ID are authoritative and never overwritten.
Credentials are read interactively or from stdin, never stored in this script.
"""
import argparse
import getpass
import json
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from contextlib import closing
from datetime import datetime, timezone
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.parse import urlencode
from uuid import uuid5, NAMESPACE_URL

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import maintenance
from cloud_gateway import validate_origin


def money(value):
    return '' if value is None else f'{value // 100}.{value % 100:02d}'


class Client:
    def __init__(self, origin):
        self.origin = validate_origin(origin)
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))

    def request(self, path, values=None, binary=None):
        headers = {'Accept':'application/json'}
        body = binary if binary is not None else json.dumps(values).encode() if values is not None else None
        if body is not None:
            headers.update({'Content-Type':'application/octet-stream' if binary is not None else 'application/json', 'Origin':self.origin})
        for attempt in range(4):
            try:
                with self.opener.open(urllib.request.Request(self.origin+path, data=body, headers=headers), timeout=90) as response:
                    result = json.load(response)
                break
            except urllib.error.HTTPError as error:
                if body is None and error.code in (429,502,503,504) and attempt < 3:
                    time.sleep(2**attempt); continue
                try: message = json.load(error).get('error', 'Cloud API error')
                except ValueError: message = 'Cloud service temporarily unavailable'
                raise RuntimeError(f'{path.split("?")[0]}: {message} (HTTP {error.code})') from None
        if result.get('poll_url'):
            for _ in range(600):
                time.sleep(1)
                job = self.request(result['poll_url'])
                if job['state'] == 'failed': raise RuntimeError(job['message'])
                if job['state'] == 'ready': return job.get('result', job)
            raise RuntimeError('The cloud upload is still processing. Check the records before retrying.')
        return result

    def attachment(self, issue, row):
        target = '/api/maintenance/issues/'+str(issue)+'/attachments?'+urlencode({'name':row['name'],'kind':row['kind']})
        content = row['content']
        if len(content) <= 3*1024*1024:
            self.request(target, binary=content); return
        request_id = str(uuid5(NAMESPACE_URL, f"shared-cloud:{issue}:{row['digest']}"))
        upload = self.request('/api/uploads/start', {'target':target,'size':len(content),'request_id':request_id})['upload_id']
        for index, offset in enumerate(range(0,len(content),3*1024*1024)):
            self.request(f'/api/uploads/{upload}/{index}', binary=content[offset:offset+3*1024*1024])
        self.request('/api/uploads/'+upload+'/complete', {})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, required=True)
    parser.add_argument('--origin', required=True)
    parser.add_argument('--credentials-stdin', action='store_true')
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    credentials = json.load(sys.stdin) if args.credentials_stdin else {'username':input('Cloud administrator username: '), 'password':getpass.getpass('Cloud password: ')}
    client = Client(args.origin)
    signed_in = client.request('/api/auth/login', credentials)
    credentials.clear()
    if not signed_in.get('is_admin'): raise ValueError('Use the cloud administrator for this one-time transfer.')
    cloud = client.request('/api/maintenance')
    local = maintenance.read_units(args.database)
    with closing(sqlite3.connect(args.database)) as db:
        db.row_factory = sqlite3.Row
        contacts = {row['id']:dict(row) for row in db.execute('SELECT * FROM maintenance_contacts')}
    unit_key = lambda details: str(details.get('Units number','')).strip().casefold()
    cloud_units = {unit_key(unit['details']):unit for unit in cloud['units']}
    cloud_issues = {issue['request_id']:issue for unit in cloud['units'] for issue in unit['issues']}
    planned = [(unit,issue) for unit in local for issue in unit['issues'] if issue['status'] in ('open','postponed')]
    missing = [(unit,issue) for unit,issue in planned if issue['request_id'] not in cloud_issues]
    prepared = []
    for unit, issue in missing:
        remote_unit = cloud_units.get(unit_key(unit['details']))
        if not remote_unit: raise ValueError(f"Local unit {unit['id']} is not in the cloud. Add it there before transferring its issues.")
        assigned = []
        for contact_id, name in zip(issue['assignee_contact_ids'], issue['assignees']):
            source = contacts.get(contact_id)
            candidates = [person for person in cloud['contacts'] if person['active'] and person['name'].strip().casefold()==name.strip().casefold() and (not source or person['role']==source['role'])]
            if len(candidates)!=1: raise ValueError(f"An assignee for local issue {issue['id']} cannot be uniquely matched to the active cloud contacts.")
            assigned.append(candidates[0])
        values = {key:issue.get(key,'') for key in ('description','instructions','status','priority','planned_date','solved_date','raised_date','contractor','contractor_contact','invoice_reference','travel','request_id')}
        values.update(cost=money(issue['cost_pence']),assignees=[person['name'] for person in assigned],assignee_contact_ids=[person['id'] for person in assigned],
                      parts=[{'name':part['name'],'quantity':part['quantity'],'unit_cost':money(part['unit_cost_pence'])} for part in issue['parts']])
        prepared.append((remote_unit['id'], issue, values))
    report = {'source':str(args.database.resolve()),'cloud_origin':client.origin,'local_pending':len(planned),'already_present':len(planned)-len(missing),'missing':len(missing),'transferred':[], 'created_at':datetime.now(timezone.utc).isoformat()}
    args.report.parent.mkdir(parents=True,exist_ok=True)
    def save_report(): args.report.write_text(json.dumps(report,indent=2),encoding='utf-8')
    save_report()
    print(json.dumps({key:report[key] for key in ('local_pending','already_present','missing')}),flush=True)
    if not args.apply: return
    if prepared:
        report['cloud_backup'] = client.request('/api/cloud/backup', {})
        save_report()
    for remote_unit, issue, values in prepared:
        remote_id = client.request('/api/maintenance/units/'+str(remote_unit)+'/issues',values)['issue_id']
        with closing(sqlite3.connect(args.database)) as db:
            db.row_factory=sqlite3.Row
            for row in db.execute('SELECT * FROM maintenance_attachments WHERE issue=?',(issue['id'],)):
                client.attachment(remote_id,dict(row))
        report['transferred'].append({'local_id':issue['id'],'cloud_id':remote_id,'request_id':issue['request_id']})
        save_report(); print('Transferred local issue '+str(issue['id'])+' to cloud issue '+str(remote_id),flush=True)
    final = client.request('/api/maintenance')
    requests = {issue['request_id'] for unit in final['units'] for issue in unit['issues']}
    if not all(issue['request_id'] in requests for _,issue in planned): raise RuntimeError('The final planned-issue verification did not pass.')
    report['verified'] = True; save_report()
    print('Verified: every local pending issue is present in Netlify; existing cloud records retained.',flush=True)
    client.request('/api/auth/logout', {})


if __name__ == '__main__': main()
