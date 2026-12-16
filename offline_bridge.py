"""Supervise the local offline application as a child of the normal PC service."""
import atexit
import http.client
import json
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path
from uuid import uuid4


class OfflineBridge:
    def __init__(self, root, origin):
        self.root=Path(root); self.origin=origin; self.lock=threading.Lock(); self.process=None; self.port=None
        self.start(); atexit.register(self.close)

    def start(self):
        with self.lock:
            if self.process and self.process.poll() is None: return
            folder=self.root/'data'/'offline'; folder.mkdir(parents=True,exist_ok=True)
            self.port_file=folder/('instance-'+str(uuid4())+'.json')
            bundled=self.root/'data'/'runtime'/'node.exe'
            executable=os.environ.get('DELIVERY_NODE_EXE') or (str(bundled) if bundled.is_file() else shutil.which('node'))
            if not executable: raise RuntimeError('Node.js is required for the local offline service.')
            with (folder/'local-service.log').open('ab') as log:
                self.process=subprocess.Popen([executable,str(self.root/'cloud'/'offline-local.mjs'),self.origin,str(self.port_file)],cwd=self.root,stdin=subprocess.PIPE,stdout=log,stderr=log,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            # Windows sign-in can briefly delay OneDrive-backed files and Node imports.
            # Allow a cold start to finish before treating the child as failed.
            deadline=time.monotonic()+90
            while time.monotonic()<deadline:
                if self.process.poll() is not None: raise RuntimeError('Offline service failed to start. Check data/offline/local-service.log.')
                if self.port_file.exists():
                    try:
                        port=json.loads(self.port_file.read_text(encoding='utf-8'))['port']
                        if type(port) is int and 0<port<65536:
                            self.port=port; return
                    except (OSError,ValueError,KeyError):
                        pass  # The child may still be writing its startup file.
                time.sleep(.1)
            self.process.terminate()
            try:self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:self.process.kill(); self.process.wait(timeout=5)
            self.process.stdin.close()
            self.port_file.unlink(missing_ok=True)
            self.port=None
            raise RuntimeError('Offline service startup timed out after 90 seconds. Check data/offline/local-service.log.')

    @property
    def local_origin(self):
        self.start(); return 'http://127.0.0.1:'+str(self.port)

    def control(self, action, body=None):
        self.start(); connection=http.client.HTTPConnection('127.0.0.1',self.port,timeout=2)
        try:
            connection.request('POST' if body is not None else 'GET','/internal/'+action,body=json.dumps(body) if body is not None else None,headers={'Content-Type':'application/json'})
            response=connection.getresponse(); return json.loads(response.read())
        finally: connection.close()

    def status(self):
        try:return self.control('status')
        except (OSError,ValueError,RuntimeError,http.client.HTTPException):return {'mode':'unavailable','ready':False,'pending':0}

    def unavailable(self):
        try:self.control('unavailable',{})
        except (OSError,ValueError,RuntimeError,http.client.HTTPException):pass

    def refresh(self):
        try:self.control('refresh',{})
        except (OSError,ValueError,RuntimeError,http.client.HTTPException):pass

    def close(self):
        with self.lock:
            if self.process and self.process.poll() is None:
                try:
                    self.process.stdin.close(); self.process.wait(timeout=4)
                except (OSError,subprocess.TimeoutExpired):self.process.terminate()
            self.process=None
            if getattr(self,'port_file',None):self.port_file.unlink(missing_ok=True)
