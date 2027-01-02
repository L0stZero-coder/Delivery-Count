import json
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener

from server import Handler


class DeliveryFilterTests(unittest.TestCase):
    def test_multiple_values_use_union_within_each_filter_and_intersection_between_filters(self):
        with tempfile.TemporaryDirectory() as folder:
            database=Path(folder)/'filters.sqlite3'
            with closing(sqlite3.connect(database)) as db, db:
                db.executescript('''
                    CREATE TABLE deliveries(id INTEGER PRIMARY KEY,arrival TEXT,status TEXT,boxes INTEGER);
                    CREATE TABLE products(id INTEGER PRIMARY KEY,name_key TEXT,model_key TEXT,colour_key TEXT,name TEXT,model TEXT,colour TEXT);
                    CREATE TABLE delivery_lines(delivery INTEGER,product INTEGER,qty INTEGER,box_number TEXT,barcode TEXT,details TEXT);
                ''')
                db.executemany('INSERT INTO deliveries VALUES(?,?,?,?)',[(1,'2026-12-01','arrived',69),(2,'2026-12-02','expected',80),(3,'2026-12-03','delayed',95),(4,'2026-12-04','arrived',100)])
                db.executemany('INSERT INTO products VALUES(?,?,?,?,?,?,?)',[(1,'case','model','black','Case','Model','Black'),(2,'case','model','blue','Case','Model','Blue'),(3,'case','model','dark blue','Case','Model','Dark Blue'),(4,'case','model','green','Case','Model','Green')])
                db.executemany('INSERT INTO delivery_lines VALUES(?,?,?,?,?,?)',[(1,1,10,'A1','001','{}'),(2,2,20,'A2','002','{}'),(3,3,30,'A3','003','{}'),(4,4,40,'A4','004','{}')])
            with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
                server.database=database
                worker=threading.Thread(target=server.serve_forever)
                worker.start()
                opener=build_opener(ProxyHandler({}))
                base=f'http://127.0.0.1:{server.server_port}'
                def history(**filters):
                    with opener.open(base+'/api/history?'+urlencode(filters,doseq=True)) as response:
                        return json.load(response)
                try:
                    cases=[({},[1,2,3,4]),
                           ({'delivery':['1','4']},[1,4]),
                           ({'status':['arrived','expected']},[1,2,4]),
                           ({'boxes':['69','95','100']},[1,3,4]),
                           ({'colours':['Black','blue']},[1,2]),
                           ({'status':['arrived','expected'],'boxes':['69','80','95'],'colours':['Black','Blue','Dark Blue']},[1,2]),
                           ({'status':['arrived','expected'],'boxes':['69','80','95'],'date_from':'2026-12-02'},[2]),
                           ({'boxes':['69','80'],'q':'002'},[2]),
                           ({'colour':'blue'},[2,3]),
                           ({'boxes':'95','status':'delayed'},[3]),
                           ({'colours':['Unknown','Missing']},[])]
                    for filters,expected in cases:
                        with self.subTest(filters=filters):
                            result=history(**filters)
                            self.assertEqual(sorted(row['id'] for row in result['rows']),expected)
                            self.assertEqual(result['total'],sum(key*10 for key in expected))
                    options=history(status='expected')['filter_options']
                    self.assertEqual(options['boxes'],[69,80,95,100])
                    self.assertEqual(options['colours'],['Black','Blue','Dark Blue','Green'])
                    with opener.open(base+'/multi-filter.js') as response:
                        self.assertIn('window.MultiFilters',response.read().decode())
                finally:
                    server.shutdown()
                    worker.join()


if __name__=='__main__':
    unittest.main()
