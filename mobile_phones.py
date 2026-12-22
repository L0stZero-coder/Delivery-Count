"""Standalone SQLite storage for the shared phone-entry API."""
import json,re,sqlite3,unicodedata
from pathlib import Path
from contextlib import closing
from datetime import datetime,timezone
from decimal import Decimal
FIELDS=('cost','price','wholesale_price','min_price','b2c_price')
def name_key(value):return re.sub(r'\s+','',unicodedata.normalize('NFKC',str(value))).lower()
def unique_catalog(items,entries=()):
    groups={}
    for original in items:
        item=dict(original);key=name_key(item.get('name',''))
        if not key:continue
        updated=item.get('price_updated_at','')
        for entry in (() if updated else entries):
            if name_key(entry['name'])==key and all(str(item.get('prices',{}).get(f,''))!='' and Decimal(str(entry[f]))==Decimal(str(item['prices'][f])) for f in FIELDS):updated=max(updated,entry.get('updated_at',''))
        if updated:item['price_updated_at']=updated
        if key not in groups or updated>=groups[key].get('price_updated_at',''):groups[key]=item
    return sorted(groups.values(),key=lambda item:item['name'].lower())
class Conflict(ValueError):pass
def initialize(db):
    for table in ('mobile_phone_entries','mobile_phone_catalog'):db.execute(f'CREATE TABLE IF NOT EXISTS {table}(id TEXT PRIMARY KEY,payload TEXT NOT NULL)')
def clean(value):
    if not isinstance(value,dict) or not re.fullmatch(r'\d{15}',str(value.get('imei',''))):raise ValueError('Enter a 15-digit IMEI.')
    row={'imei':value['imei'],'name':str(value.get('name','')).strip()}
    if not row['name'] or len(row['name'])>500:raise ValueError('Choose a valid phone name.')
    for field in FIELDS:
        amount=str(value.get(field,''))
        if not re.fullmatch(r'\d+(?:\.\d{1,2})?',amount) or Decimal(amount)>999999999:raise ValueError('Enter a valid '+field+'.')
        row[field]=format(Decimal(amount),'.2f')
    return row
def read(database):
    with closing(sqlite3.connect(database)) as db,db:
        initialize(db);entries=[json.loads(row[0]) for row in db.execute('SELECT payload FROM mobile_phone_entries')];row=db.execute("SELECT payload FROM mobile_phone_catalog WHERE id='main'").fetchone();catalog=json.loads(row[0]) if row else None
    return {'entries':sorted([r for r in entries if not r.get('deleted')],key=lambda r:r['updated_at'],reverse=True),'catalog':unique_catalog(catalog['items'] if catalog else json.loads((Path(__file__).parent/'mobile-catalog.json').read_text(encoding='utf-8')),entries),'catalog_revision':catalog['revision'] if catalog else 0}
def save(database,path,values,actor):
    table='mobile_phone_entries';ident=path.split('/')[3] if path.count('/')>=3 else None
    with closing(sqlite3.connect(database)) as db,db:
        initialize(db);db.execute('BEGIN IMMEDIATE')
        def get(table,id):
            row=db.execute(f'SELECT payload FROM {table} WHERE id=?',(id,)).fetchone();return json.loads(row[0]) if row else None
        def put(table,id,row):db.execute(f'INSERT INTO {table}(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',(id,json.dumps(row)))
        stamp={'updated_at':datetime.now(timezone.utc).isoformat(),'updated_by':actor['username']}
        def remember(row):
            old=get('mobile_phone_catalog','main');items=old['items'] if old else json.loads((Path(__file__).parent/'mobile-catalog.json').read_text(encoding='utf-8'));items=unique_catalog(items,[json.loads(record[0]) for record in db.execute('SELECT payload FROM mobile_phone_entries')]);prices={field:row[field] for field in FIELDS};index=next((i for i,item in enumerate(items) if name_key(item['name'])==name_key(row['name'])),None)
            if index is not None and items[index]['prices']==prices:return
            item={'name':row['name'],'prices':prices,'price_updated_at':stamp['updated_at']}
            if index is None:items.append(item)
            else:items[index]=item
            put('mobile_phone_catalog','main',dict(items=items,revision=(old['revision'] if old else 0)+1,**stamp))
        if ident=='clear':
            entries=values.get('entries')
            if not isinstance(entries,list) or len(entries)>10000:raise ValueError('Invalid queue selection.')
            seen=set()
            for entry in entries:
                if not isinstance(entry,dict) or not re.fullmatch(r'\d{15}',str(entry.get('imei',''))) or entry['imei'] in seen:raise ValueError('Invalid queue selection.')
                seen.add(entry['imei']);old=get(table,entry['imei'])
                if not old or old.get('deleted') or type(entry.get('revision')) is not int or entry['revision']!=old['revision']:raise Conflict('The queue changed. Refresh before clearing.')
            for entry in entries:
                old=get(table,entry['imei']);put(table,entry['imei'],dict(old,**stamp,revision=old['revision']+1,deleted=True))
        elif ident=='catalog':
            old=get('mobile_phone_catalog','main');items=values.get('items')
            if values.get('revision')!=(old['revision'] if old else 0):raise Conflict('Phone data changed. Refresh first.')
            if not isinstance(items,list) or not 0<len(items)<=10000:raise ValueError('Choose valid phone data.')
            for item in items:
                if not isinstance(item,dict) or not str(item.get('name','')).strip():raise ValueError('Invalid phone name.')
                for field in FIELDS:
                    amount=str(item.get('prices',{}).get(field,''))
                    if amount and (not re.fullmatch(r'\d+(?:\.\d{1,2})?',amount) or Decimal(amount)>999999999):raise ValueError('Invalid default price.')
            put('mobile_phone_catalog','main',dict(items=unique_catalog(items+[item for item in unique_catalog(old['items'] if old else [],[json.loads(record[0]) for record in db.execute('SELECT payload FROM mobile_phone_entries')]) if item.get('price_updated_at')],[json.loads(record[0]) for record in db.execute('SELECT payload FROM mobile_phone_entries')]),revision=(old['revision'] if old else 0)+1,**stamp))
        elif ident:
            old=get(table,ident)
            if not old or old.get('deleted') or type(values.get('revision')) is not int or values['revision']!=old['revision']:raise Conflict('This phone changed. Refresh before editing.')
            remove=path.endswith('/remove');row={} if remove else clean(dict(values,imei=ident));put(table,ident,dict(old,**row,**stamp,revision=old['revision']+1,deleted=remove))
            if not remove:remember(row)
        else:
            items=values.get('entries')
            if not isinstance(items,list) or not 0<len(items)<=1000:raise ValueError('Add up to 1,000 phones at once.')
            for row in map(clean,items):
                old=get(table,row['imei'])
                if old and not old.get('deleted'):
                    if any(old[k]!=v for k,v in row.items()):raise Conflict('This IMEI already exists with different details.')
                else:
                    put(table,row['imei'],dict(row,**stamp,revision=old['revision']+1 if old else 0,deleted=False))
                    remember(row)
    return {'saved':True}
