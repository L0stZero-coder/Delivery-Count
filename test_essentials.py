import base64
import sqlite3
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
import essentials

class EssentialProductsTests(unittest.TestCase):
    def test_existing_colours_are_combined_and_future_rows_appear(self):
        with tempfile.TemporaryDirectory() as folder:
            database=Path(folder)/'products.sqlite3'
            with closing(sqlite3.connect(database)) as db,db:
                db.execute('CREATE TABLE products(id INTEGER PRIMARY KEY,name TEXT,model TEXT,colour TEXT)')
                essentials.initialize(db)
                db.executemany('INSERT INTO products VALUES(?,?,?,?)',[(1,'Glass','iPhone 17','Black'),(2,' GLASS ','IPHONE 17','Clear'),(3,'glass','iPhone 17',' BLACK ')])
            self.assertEqual(len(essentials.catalogue(database,lambda value:value)),1)
            self.assertEqual(essentials.catalogue(database,lambda value:value)[0]['colours'],['Black','Clear'])
            with closing(sqlite3.connect(database)) as db,db:
                db.execute('INSERT INTO products VALUES(4,?,?,?)',('Cable','DC1','White'))
                db.execute('INSERT INTO products VALUES(5,?,?,?)',('Glass','iPhone 17','Dark Blue'))
            self.assertEqual(len(essentials.catalogue(database,lambda value:value)),2)
            self.assertEqual(essentials.catalogue(database,lambda value:value)[0]['colours'],['Black','Clear','Dark Blue'])
            image=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=')
            identity=essentials.product_key('Glass','iPhone 17')
            self.assertTrue(essentials.save_image(database,identity,'glass.png',image,0,lambda value:value))
            self.assertTrue(essentials.save_image(database,identity,'glass.png',image,0,lambda value:value))
            self.assertFalse(essentials.save_image(database,identity,'glass.png',image+b'changed',0,lambda value:value))
            self.assertEqual(essentials.read_image(database,identity)['content'],image)
            self.assertEqual(next(row for row in essentials.catalogue(database,lambda value:value) if row['id']==identity)['image_revision'],1)
            with self.assertRaises(ValueError):essentials.save_image(database,identity,'bad.svg',b'<svg/>',1,lambda value:value)

if __name__=='__main__':unittest.main()
