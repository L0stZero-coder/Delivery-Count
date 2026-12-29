import io,json,http.client,sqlite3,tempfile,threading,unittest
from contextlib import closing
from pathlib import Path
from http.server import ThreadingHTTPServer
from openpyxl import Workbook
from server import Handler,read_rows
class DeliveryDuplicateTests(unittest.TestCase):
 def test_upload_flags_existing_contents_and_keeps_database_unchanged(self):
  with tempfile.TemporaryDirectory() as folder,ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
   server.database=Path(folder)/'test.sqlite3'
   with closing(sqlite3.connect(server.database)) as db,db:
    db.executescript("CREATE TABLE deliveries(id INTEGER PRIMARY KEY,arrival TEXT,boxes INTEGER,status TEXT,revision INTEGER DEFAULT 0);CREATE TABLE products(id INTEGER PRIMARY KEY,name_key TEXT,model_key TEXT,colour_key TEXT,name TEXT,model TEXT,colour TEXT,UNIQUE(name_key,model_key,colour_key));CREATE TABLE delivery_lines(delivery INTEGER,product INTEGER,qty INTEGER,box_number TEXT,barcode TEXT,details TEXT);")
   worker=threading.Thread(target=server.serve_forever,daemon=True);worker.start()
   def upload(rows,arrival='2026-12-01',boxes=1,allow=False):
    workbook=Workbook();sheet=workbook.active;sheet.title='Sheet 1';sheet.append(['Product Name','Product Model','Colour','QTY','Box Number'])
    for row in rows:sheet.append(row)
    stream=io.BytesIO();workbook.save(stream)
    connection=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=10)
    try:
     connection.request('POST',f'/api/deliveries?arrival={arrival}&boxes={boxes}&extension=.xlsx&allow_duplicate={1 if allow else 0}',body=stream.getvalue(),headers={'Content-Type':'application/octet-stream'});response=connection.getresponse();return response.status,json.loads(response.read())
    finally:connection.close()
   try:
    original=[['Case','s24','Black',100,'A1']];self.assertEqual(upload(original)[0],201)
    status,result=upload([['CASE','Samsung S24','BLACK',40,'B1'],['case','Sam S24','black',60,'B2']],'2027-01-01',99)
    self.assertEqual(status,200);self.assertTrue(result['duplicate']);self.assertEqual(result['matches'][0]['id'],1)
    with closing(sqlite3.connect(server.database)) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM deliveries').fetchone()[0],1);self.assertEqual(db.execute('SELECT SUM(qty) FROM delivery_lines').fetchone()[0],100)
    self.assertEqual(upload(original,'2027-01-01',99,True)[0],201)
    with closing(sqlite3.connect(server.database)) as db:self.assertEqual(db.execute('SELECT COUNT(*) FROM deliveries').fetchone()[0],2);self.assertEqual(db.execute('SELECT arrival,boxes FROM deliveries WHERE id=2').fetchone(),('2027-01-01',99))
    self.assertEqual(upload([['Case','s24','Black',101,'A1']])[0],201)
    for arrival in ('2026-08-26','2026-08-27','2026-08-28'):self.assertEqual(upload(original,arrival,1,True)[0],201)
    with closing(sqlite3.connect(server.database)) as db:self.assertEqual(db.execute('SELECT early_shipment FROM deliveries WHERE id>=4 ORDER BY id').fetchall(),[(1,),(1,),(0,)])
   finally:server.shutdown();worker.join()
 def test_wholesale_cost_falls_back_to_purchase_cost(self):
  items=read_rows(iter([['Product Name','Model','Colour','QTY','WH','Purchase Cost','Price'],['A','S24','Black',2,'1.25','9','99'],['B','S24','Black',3,'','2.50','99'],['C','S24','Black',1,'0','5','99']]))
  self.assertEqual([json.loads(identity[-1])['__wholesale_unit_pence'] for identity in items],[125,250,0])
if __name__=='__main__':unittest.main()
