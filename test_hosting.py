import json
import io
import http.client
import os
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, ProxyHandler, build_opener

import deployment
from server import Handler
import travel
import maintenance
from request_body import decode_chunked


class HostingTests(unittest.TestCase):
    def test_backend_token_guards_all_api_methods_and_leaves_health_available(self):
        with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
            server.api_token='private-test-token-that-is-long-enough'
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            opener=build_opener(ProxyHandler({}));base='http://127.0.0.1:'+str(server.server_port)
            try:
                for method in ('GET','POST','DELETE'):
                    with self.subTest(method=method),self.assertRaises(HTTPError) as raised:opener.open(Request(base+'/api/unknown',method=method))
                    self.assertEqual(raised.exception.code,401)
                    self.assertIn('error',json.load(raised.exception))
                    raised.exception.close()
                with opener.open(base+'/healthz') as response:self.assertEqual(json.load(response),{'status':'ok'})
                with self.assertRaises(HTTPError) as raised:opener.open(Request(base+'/api/unknown',headers={'X-Delivery-Token':server.api_token}))
                self.assertEqual(raised.exception.code,404)
                self.assertIn('error',json.load(raised.exception))
                raised.exception.close()
            finally:server.shutdown();thread.join()

    def test_cloud_mode_requires_a_long_token_and_local_mode_retains_its_defaults(self):
        with patch.dict(os.environ,{},clear=True):self.assertEqual(deployment.api_token(),'')
        for settings in ({'DELIVERY_CLOUD_MODE':'1'},{'DELIVERY_API_TOKEN':'short'}):
            with patch.dict(os.environ,settings,clear=True),self.assertRaises(ValueError):deployment.api_token()
        with patch.dict(os.environ,{'DELIVERY_CLOUD_MODE':'1','DELIVERY_API_TOKEN':'x'*40},clear=True):self.assertEqual(deployment.api_token(),'x'*40)

    def test_routing_key_can_be_configured_without_copying_private_files(self):
        with tempfile.TemporaryDirectory() as folder,patch.object(travel,'CONFIG',Path(folder)/'absent.json'),patch.dict(os.environ,{'OPENROUTESERVICE_API_KEY':'test-private-key'}):
            config=travel.load_config()
            self.assertEqual(config['openrouteservice_api_key'],'test-private-key')
            self.assertEqual(config['vehicle'],{'height_m':3.25,'loaded_weight_kg':4700})

    def test_streamed_upload_decoding_is_bounded_and_rejects_incomplete_files(self):
        body,length=decode_chunked(io.BytesIO(b'3;extension=yes\r\nabc\r\n2\r\nde\r\n0\r\nX-Info: ignored\r\n\r\n'),10)
        with body:self.assertEqual(body.read(),b'abcde')
        self.assertEqual(length,5)
        for data in (b'no\r\n',b'4\r\nab',b'2\r\nabxx',b'0\r\n'):
            with self.subTest(data=data),self.assertRaises(ValueError):decode_chunked(io.BytesIO(data),10)
        with self.assertRaises(OverflowError):decode_chunked(io.BytesIO(b'b\r\n'),10)

    def test_real_chunked_post_reaches_the_existing_json_handler(self):
        with tempfile.TemporaryDirectory() as folder,ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
            server.database=Path(folder)/'test.sqlite3'
            with closing(sqlite3.connect(server.database)) as db,db:maintenance.initialize(db)
            server.api_token='x'*40
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            connection=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=10)
            payload=json.dumps({'role':'maintenance','name':'Gateway test','phone':'07700900123','unit_ids':[]}).encode()
            try:
                connection.request('POST','/api/maintenance/contacts',body=iter([payload[:20],payload[20:]]),headers={'Content-Type':'application/json','X-Delivery-Token':server.api_token},encode_chunked=True)
                response=connection.getresponse()
                self.assertEqual(response.status,200)
                self.assertTrue(json.load(response)['contact_id'])
                with closing(sqlite3.connect(server.database)) as db:self.assertEqual(db.execute('SELECT name FROM maintenance_contacts').fetchone()[0],'Gateway test')
            finally:connection.close();server.shutdown();thread.join()


if __name__=='__main__':unittest.main()
