import unittest,tempfile
from pathlib import Path
import mobile_phones as phones
class PhoneStorageTests(unittest.TestCase):
 def test_shared_storage_and_revision_conflicts(self):
  with tempfile.TemporaryDirectory() as folder:
   db=Path(folder)/'phones.sqlite3';row=dict(imei='001234567890123',name='Phone',cost='100',price='150',wholesale_price='120',min_price='110',b2c_price='160');actor={'username':'admin'}
   phones.save(db,'/api/mobile-phones',{'entries':[row]},actor)
   first=phones.read(db)['entries'][0];self.assertEqual(first['imei'],row['imei'])
   phones.save(db,'/api/mobile-phones/'+row['imei'],dict(first,price='180'),actor)
   with self.assertRaises(phones.Conflict):phones.save(db,'/api/mobile-phones/'+row['imei'],first,actor)
   self.assertEqual(phones.read(db)['entries'][0]['price'],'180.00')
   self.assertEqual(next(item for item in phones.read(db)['catalog'] if item['name']=='Phone')['prices']['price'],'180.00')
   phones.save(db,'/api/mobile-phones/'+row['imei']+'/remove',{'revision':1},actor)
   self.assertEqual(phones.read(db)['entries'],[])
if __name__=='__main__':unittest.main()
