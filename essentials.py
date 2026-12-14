"""Unique product catalogue for standalone SQLite installations."""
import hashlib
import json
import re
import sqlite3
import unicodedata
from contextlib import closing

def label(value):
    return ' '.join(unicodedata.normalize('NFKC', str(value or '')).split())

def product_key(name, model):
    value=json.dumps([label(name).lower(),label(model).lower()],ensure_ascii=False,separators=(',',':'))
    return hashlib.sha256(value.encode('utf-8')).hexdigest()

def initialize(db):
    db.execute('CREATE TABLE IF NOT EXISTS product_images(id TEXT PRIMARY KEY,name TEXT NOT NULL,mime TEXT NOT NULL,content BLOB NOT NULL,digest TEXT NOT NULL,revision INTEGER NOT NULL)')

def products(db, normalise_model):
    result={}
    for name,model,colour in db.execute('SELECT name,model,colour FROM products ORDER BY id'):
        model=normalise_model(model)
        identity=product_key(name,model)
        if identity not in result:
            result[identity]=dict(id=identity,name=label(name),model=model,colours=[],image_revision=0,image_url=None)
        colour=label(colour)
        if colour and colour.lower() not in [value.lower() for value in result[identity]['colours']]:
            result[identity]['colours'].append(colour)
    for item in result.values():item['colours'].sort(key=str.lower)
    return result

def catalogue(database, normalise_model):
    with closing(sqlite3.connect(database)) as db:
        items=products(db,normalise_model)
        for identity,digest,revision in db.execute('SELECT id,digest,revision FROM product_images'):
            if identity in items:
                items[identity].update(image_revision=revision,image_url='/api/essentials/'+identity+'/image?v='+digest)
        return list(items.values())

def read_image(database, identity):
    with closing(sqlite3.connect(database)) as db:
        db.row_factory=sqlite3.Row
        row=db.execute('SELECT name,mime,content FROM product_images WHERE id=?',(identity,)).fetchone()
        return dict(row) if row else None

def save_image(database,identity,name,content,revision,normalise_model):
    if not content or len(content)>10*1024*1024: raise ValueError('Choose an image up to 10 MB.')
    mime=next((mime for signature,mime in [(b'\x89PNG\r\n\x1a\n','image/png'),(b'\xff\xd8\xff','image/jpeg'),(b'GIF87a','image/gif'),(b'GIF89a','image/gif')] if content.startswith(signature)),None)
    if content[:4]==b'RIFF' and content[8:12]==b'WEBP': mime='image/webp'
    if not mime: raise ValueError('Choose a JPG, PNG, GIF or WebP image.')
    name=name.replace('\\','/').split('/')[-1].strip()
    if not name or len(name)>200 or re.search(r'[\x00-\x1f]',name): raise ValueError('Choose a valid image filename under 200 characters.')
    with closing(sqlite3.connect(database)) as db,db:
        db.execute('BEGIN IMMEDIATE')
        if identity not in products(db,normalise_model): raise ValueError('Product not found.')
        old=db.execute('SELECT digest,revision FROM product_images WHERE id=?',(identity,)).fetchone()
        digest=hashlib.sha256(content).hexdigest()
        current=old[1] if old else 0
        if revision!=current: return bool(old and old[0]==digest)
        db.execute('INSERT INTO product_images VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,mime=excluded.mime,content=excluded.content,digest=excluded.digest,revision=excluded.revision',(identity,name,mime,content,digest,current+1))
        return True
