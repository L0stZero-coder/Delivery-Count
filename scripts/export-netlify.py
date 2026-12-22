"""Create private, resumable Netlify migration parts from a consistent SQLite snapshot."""
import argparse
import hashlib
import json
import sqlite3
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TABLES = ['mobile_phone_entries','mobile_phone_catalog','deliveries','products','product_images','delivery_lines','delivery_activity','delivery_activity_lines',
          'maintenance_units','maintenance_contacts','maintenance_issues','maintenance_attachments',
          'maintenance_unit_photos','maintenance_route_trips','maintenance_route_charges',
          'maintenance_route_quotes','maintenance_route_trip_versions','maintenance_route_trip_saves',
          'maintenance_fuel','maintenance_mileage','maintenance_staff','dispatch_contacts','dispatch_tasks','site_accounts']

def export(database, output, include_sqlite=False):
    output.mkdir(parents=True, exist_ok=False)
    records, files, blobs = [], {}, {}
    with sqlite3.connect(database) as original, sqlite3.connect(':memory:') as snapshot:
        original.backup(snapshot)
        if include_sqlite:
            with sqlite3.connect(output/'deliveries.sqlite3') as copy:
                snapshot.backup(copy)
        snapshot.row_factory = sqlite3.Row
        available = {row[0] for row in snapshot.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for table in TABLES:
            if table not in available:
                continue
            for source in snapshot.execute(f'SELECT rowid AS _rowid, * FROM "{table}" ORDER BY rowid'):
                row = dict(source)
                rowid = row.pop('_rowid')
                if table in ('mobile_phone_entries','mobile_phone_catalog'):
                    records.append(dict(collection=table,record_id=str(row['id']),data=json.loads(row['payload'])))
                    continue
                if table == 'site_accounts':
                    records.append(dict(collection='accounts',record_id=str(row['id']),data=json.loads(row['payload'])))
                    continue
                if table in ('delivery_lines', 'delivery_activity_lines'):
                    row['id'] = rowid
                if 'content' in row:
                    content = row.pop('content')
                    digest = hashlib.sha256(content).hexdigest()
                    if row.get('digest') != digest:
                        raise ValueError(f'Attachment checksum failed in {table}; source was not changed.')
                    row.update(size=len(content), blob_key='files/'+digest)
                    chunks = [content[i:i+1024*1024] for i in range(0,len(content),1024*1024)]
                    files[digest] = dict(digest=digest, key=row['blob_key'], size=len(content), parts=[
                        dict(size=len(chunk), digest=hashlib.sha256(chunk).hexdigest()) for chunk in chunks])
                    for i, chunk in enumerate(chunks):
                        blobs[f'parts/{digest}/{i}'] = chunk
                if table == 'maintenance_route_charges':
                    identity = f"{row['trip']}:{row['issue']}"
                elif table == 'maintenance_route_trip_versions':
                    identity = f"{row['trip']}:{row['revision']}"
                elif table == 'maintenance_route_trip_saves':
                    identity = row['request_id']
                elif table == 'maintenance_unit_photos':
                    identity = row['unit']
                elif table == 'dispatch_contacts':
                    identity = row['contact']
                else:
                    identity = row['id']
                records.append(dict(collection=table, record_id=str(identity), data=row))
    manifest = dict(format='delivery-count-native-v1', records=records, files=list(files.values()))
    canonical = lambda value: json.dumps(value, ensure_ascii=False, separators=(',',':')).encode('utf-8')
    manifest['source_id'] = hashlib.sha256(canonical(manifest)).hexdigest()
    metadata = canonical(manifest)
    if len(metadata)>8*1024*1024:
        raise ValueError('Export metadata exceeds the supported migration size.')
    batches, batch, size = [], [], 0
    for name, content in blobs.items():
        if batch and size+len(content)>2*1024*1024:
            batches.append(batch)
            batch, size = [], 0
        batch.append((name,content))
        size += len(content)
    batches.append(batch)
    for index, batch in enumerate(batches,1):
        path=output/f'delivery-migration-{index:03d}-of-{len(batches):03d}.zip'
        with zipfile.ZipFile(path,'w',compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('manifest.json',metadata)
            for name,content in batch:
                archive.writestr(name,content)
        if path.stat().st_size>4*1024*1024:
            raise ValueError('A migration part exceeds 4 MB; reduce metadata or chunk size.')
    (output/'PRIVATE-README.txt').write_text(
        'PRIVATE RECORDS AND ATTACHMENTS. Keep these files out of GitHub and the public dist directory.\n'
        'After deploying the native Netlify website, open Cloud settings and select ALL numbered ZIP parts.\n'
        'Import only into an empty destination. Re-uploading the same parts is safe. The source PC database is unchanged.\n'
        'If deliveries.sqlite3 is included, it is a complete consistent PC database snapshot, including original binary attachments.\n'
        'A folder or ZIP containing this directory is private. Publish only dist, never this data directory or its parent as static files.\n',encoding='utf-8')
    print(f'Exported {len(records)} records and {len(files)} files in {len(batches)} private ZIP parts.\n{output}')

if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--database',type=Path,default=ROOT/'data/deliveries.sqlite3')
    parser.add_argument('--output',type=Path,default=ROOT/'data/netlify-migration'/datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S'))
    parser.add_argument('--include-sqlite',action='store_true',help='Include the complete consistent SQLite snapshot alongside migration parts')
    options=parser.parse_args()
    export(options.database.resolve(),options.output.resolve(),options.include_sqlite)
