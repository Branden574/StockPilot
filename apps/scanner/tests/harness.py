"""Shared test infrastructure: a local clamd, a throwaway TLS certificate, a fake
storage server, and a scanner server wired to them through injected settings."""

import http.client
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "app"))
sys.path.insert(0, os.path.join(HERE, ".."))

import scanlib as sl  # noqa: E402
import server  # noqa: E402

SECRET = "".join(chr(97 + (i * 7) % 26) for i in range(48))   # a fixed test value, built at run time
PREFIX = "/storage/v1/object/sign/"
TMP_DIR = "/tmp/scanner"


def make_certificate(directory, name):
    crt, key = os.path.join(directory, "c.pem"), os.path.join(directory, "k.pem")
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt,
         "-days", "2", "-subj", "/CN=" + name, "-addext", "subjectAltName=DNS:" + name],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    return crt, key


class Storage:
    """A fake HTTPS storage service on loopback."""

    def __init__(self, directory, name="storage.test"):
        self.objects = {}
        self.requests = []
        crt, key = make_certificate(directory, name)
        self.cert = crt
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                outer.requests.append(self.path)
                path = self.path.split("?")[0]
                name = path.rsplit("/", 1)[-1]
                if not path.startswith(PREFIX):
                    self.send_response(200)
                    self.send_header("Content-Length", "2")
                    self.end_headers()
                    self.wfile.write(b"ok")
                    return
                if name == "redirect":
                    self.send_response(302)
                    self.send_header("Location", "https://storage.test" + PREFIX + "x/elsewhere")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                elif name == "missing":
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                elif name == "slow":
                    self.send_response(200)
                    self.send_header("Content-Length", "10")
                    self.end_headers()
                    time.sleep(4)
                elif name == "headdrip":
                    # a status line, then one header byte every 0.3 s: each read is quick, the whole is not
                    try:
                        self.wfile.write(b"HTTP/1.1 200 OK\r\nX-Slow: ")
                        self.wfile.flush()
                        for _ in range(60):
                            self.wfile.write(b"a")
                            self.wfile.flush()
                            time.sleep(0.3)
                    except OSError:
                        pass
                    self.close_connection = True
                elif name == "drip":
                    self.send_response(200)
                    self.end_headers()
                    try:
                        for _ in range(40):
                            self.wfile.write(b"x")
                            self.wfile.flush()
                            time.sleep(0.5)
                    except OSError:
                        pass
                elif name == "truncated":
                    self.send_response(200)
                    self.send_header("Content-Length", "1000")
                    self.end_headers()
                    self.wfile.write(b"short")
                elif name == "unbounded":
                    # no Content-Length: the body is as long as the connection stays open
                    self.send_response(200)
                    self.end_headers()
                    block = b"\0" * 65536
                    try:
                        for _ in range(1100):
                            self.wfile.write(block)
                    except OSError:
                        pass
                elif name in outer.objects:
                    data = outer.objects[name]
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    try:
                        self.wfile.write(data)
                    except OSError:
                        pass
                else:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.httpd.daemon_threads = True
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(crt, key)
        self.httpd.socket = ctx.wrap_socket(self.httpd.socket, server_side=True)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def put(self, name, data):
        self.objects[name] = data

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def url(host, name, query="token=QUERYSECRET"):
    return "https://%s%sbucket-PATHSECRET/%s?%s" % (host, PREFIX, name, query)


def start_engine():
    server.prepare_tmp(TMP_DIR)
    proc = server.start_clamd()
    engine = server.Engine("/run/clamav/clamd.sock")
    if not engine.wait_ready(90):
        proc.kill()
        raise RuntimeError("engine did not become ready")
    return proc, engine


def make_cfg(storage, resolver, address_ok=None, **kw):
    """A Config as the service builds it (limits from clamd.conf), then the test's overrides."""
    ctx = ssl.create_default_context(cafile=storage.cert)
    cfg = server.Config(
        secret=SECRET.encode(),
        allowed_hosts=frozenset({"storage.test", "wrongname.test", "private.test"}),
        prefixes=(PREFIX,),
        port=storage.port,
        resolver=resolver,
        ssl_context=ctx,
        read_timeout=1.0,
    )
    if address_ok is not None:
        cfg.address_ok = address_ok
    server.load_derived(cfg)
    for k, v in kw.items():
        if not hasattr(cfg, k):
            raise AttributeError(k)
        setattr(cfg, k, v)
    return cfg


def serve(cfg, engine):
    srv = server.ScanServer(("127.0.0.1", 0), cfg, engine)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def raw_request(srv, chunks, pause=0.0, read=True, timeout=30):
    """Send `chunks` over a plain socket (pausing between them); return (bytes read, seconds until close)."""
    s = socket.create_connection(("127.0.0.1", srv.server_address[1]), timeout=timeout)
    t = time.monotonic()
    try:
        for c in chunks:
            try:
                s.sendall(c)
            except OSError:
                break
            if pause:
                time.sleep(pause)
        out = b""
        if read:
            while True:
                try:
                    d = s.recv(65536)
                except OSError:
                    break
                if not d:
                    break
                out += d
        return out, time.monotonic() - t
    finally:
        s.close()


def post(srv, payload, header="auto", secret=SECRET, stamp=None, path="/scan", raw=None):
    body = raw if raw is not None else json.dumps(payload).encode()
    headers = {"Content-Type": "application/json"}
    if header == "auto":
        headers["X-Scan-Signature"] = sl.sign(secret.encode(), body, stamp if stamp is not None else time.time())
    elif header is not None:
        headers["X-Scan-Signature"] = header
    c = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=120)
    c.request("POST", path, body=body, headers=headers)
    r = c.getresponse()
    data = r.read()
    out = (r.status, data, dict(r.getheaders()))
    c.close()
    return out
