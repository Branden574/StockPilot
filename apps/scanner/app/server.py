"""Scanner HTTP service: POST /scan and GET /healthz. Standard library only.

The caller is checked first (signed header over the raw body); every refusal of
an unauthenticated request is the same empty 404. The object is fetched from an
allow-listed storage host over verified TLS, from a vetted address, never
following a redirect, and streamed to clamd over its local socket (never to
disk by this service). Nothing identifying a request is ever logged.
"""

import http.client
import itertools
import json
import os
import signal
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable, Optional

import scanlib as sl

CHUNK = 64 * 1024
HARD_MAX_BYTES = 64 * sl.MIB


class ConfigError(Exception):
    pass


def default_resolver(host):
    infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    seen = []
    for info in infos:
        addr = info[4][0]
        if addr not in seen:
            seen.append(addr)
    return seen


@dataclass
class Config:
    secret: bytes
    allowed_hosts: frozenset
    prefixes: tuple
    clamd_socket: str = "/run/clamav/clamd.sock"
    clamd_conf: str = "/etc/clamav/clamd.conf"
    db_info_path: str = "/app/db-info.json"
    hard_max: int = HARD_MAX_BYTES
    max_member: int = HARD_MAX_BYTES
    max_files: int = 1000
    connect_timeout: float = 5.0
    read_timeout: float = 10.0
    total_timeout: float = 90.0
    ready_wait: float = 20.0
    queue_wait: float = 30.0
    max_waiting: int = 3
    port: int = 443  # the storage port; only tests change it
    resolver: Callable = default_resolver
    address_ok: Callable = sl.is_public_address
    ssl_context: Optional[ssl.SSLContext] = None
    clock: Callable = time.time
    db_info: Optional[dict] = field(default=None)


def config_from_env(env):
    secret = env.get("SCAN_SECRET", "")
    if len(secret) < 32:
        raise ConfigError("SCAN_SECRET must be set and at least 32 characters")
    hosts = frozenset(h.strip().lower() for h in env.get("ALLOWED_HOSTS", "").split(",") if h.strip())
    if not hosts:
        raise ConfigError("ALLOWED_HOSTS must list at least one host")
    prefixes = tuple(p.strip() for p in env.get("ALLOWED_PATH_PREFIXES", "").split(",") if p.strip())
    if not prefixes or any(not p.startswith("/") for p in prefixes):
        raise ConfigError("ALLOWED_PATH_PREFIXES must list at least one path starting with /")
    cfg = Config(secret=secret.encode(), allowed_hosts=hosts, prefixes=prefixes)
    load_derived(cfg)
    return cfg


def load_derived(cfg):
    """Read the limits from clamd.conf (so the two cannot drift) and the library info."""
    try:
        with open(cfg.clamd_conf) as f:
            conf = sl.parse_clamd_conf(f.read())
        cfg.max_member = sl.parse_size(conf["MaxFileSize"])
        cfg.max_files = int(conf["MaxFiles"])
        cfg.hard_max = min(cfg.hard_max, sl.parse_size(conf["StreamMaxLength"]))
    except (OSError, KeyError, ValueError):
        pass
    try:
        with open(cfg.db_info_path) as f:
            cfg.db_info = json.load(f)
    except (OSError, ValueError):
        cfg.db_info = None


# ------------------------------------------------------------------- engine


class Engine:
    def __init__(self, sock_path):
        self.sock_path = sock_path
        self.version = None

    def command(self, cmd, timeout=3.0):
        s = socket.socket(socket.AF_UNIX)
        try:
            s.settimeout(timeout)
            s.connect(self.sock_path)
            s.sendall(b"z" + cmd + b"\0")
            out = b""
            while True:
                d = s.recv(4096)
                if not d:
                    break
                out += d
            return out.rstrip(b"\0").decode("latin-1")
        finally:
            s.close()

    def ping(self):
        try:
            return self.command(b"PING", 1.5) == "PONG"
        except OSError:
            return False

    def wait_ready(self, wait):
        end = time.monotonic() + wait
        while True:
            if self.ping():
                if self.version is None:
                    try:
                        self.version = self.command(b"VERSION").split("/")[0]
                    except OSError:
                        pass
                return True
            if time.monotonic() >= end:
                return False
            time.sleep(0.25)

    def instream(self, chunks, deadline):
        s = socket.socket(socket.AF_UNIX)
        try:
            s.settimeout(15)
            s.connect(self.sock_path)
            s.sendall(b"zINSTREAM\0")
            try:
                for c in chunks:
                    if time.monotonic() > deadline:
                        raise FetchError("timeout")
                    s.sendall(struct.pack("!I", len(c)) + c)
                s.sendall(struct.pack("!I", 0))
            except (BrokenPipeError, ConnectionResetError):
                pass  # the engine closed early; its reply (if any) says why
            s.settimeout(max(1.0, deadline - time.monotonic()))
            out = b""
            while True:
                d = s.recv(4096)
                if not d:
                    break
                out += d
            return out.decode("latin-1")
        finally:
            s.close()


# -------------------------------------------------------------------- fetch


class FetchError(Exception):
    def __init__(self, reason):
        Exception.__init__(self, reason)
        self.reason = reason


class TooLarge(Exception):
    pass


class _Pinned(http.client.HTTPSConnection):
    """HTTPS to a fixed, already vetted address; TLS is verified for the hostname."""

    def __init__(self, host, port, ip, ctx, connect_timeout, read_timeout):
        http.client.HTTPSConnection.__init__(self, host, port, context=ctx, timeout=connect_timeout)
        self._ip = ip
        self._read_timeout = read_timeout

    def connect(self):
        raw = socket.create_connection((self._ip, self.port), self.timeout)
        try:
            raw.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            raw.settimeout(self._read_timeout)
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


def fetch_chunks(cfg, host, target, cap, deadline):
    """Yield body chunks. Raises FetchError or TooLarge; never follows a redirect."""
    try:
        addrs = cfg.resolver(host)
    except OSError:
        raise FetchError("fetch_failed")
    if not addrs or not all(cfg.address_ok(a) for a in addrs):
        raise sl.UrlRefused("address")
    ctx = cfg.ssl_context or ssl.create_default_context()
    conn = None
    resp = None
    last = "fetch_failed"
    try:
        for ip in addrs:
            conn = _Pinned(host, cfg.port, ip, ctx, cfg.connect_timeout, cfg.read_timeout)
            try:
                conn.request(
                    "GET", target,
                    headers={"Accept": "*/*", "Accept-Encoding": "identity", "User-Agent": "scanner/1"},
                )
                resp = conn.getresponse()
                break
            except (socket.timeout, TimeoutError):
                last = "timeout"
            except (OSError, http.client.HTTPException, ssl.SSLError):
                last = "fetch_failed"
            conn.close()
            conn = None
        if resp is None:
            raise FetchError(last)
        if 300 <= resp.status < 400:
            raise FetchError("redirect")
        if resp.status != 200:
            raise FetchError("fetch_status")
        declared = resp.getheader("Content-Length")
        declared_n = None
        if declared is not None:
            try:
                declared_n = int(declared)
            except ValueError:
                raise FetchError("fetch_failed")
            if declared_n > cap:
                raise TooLarge()
        total = 0
        while True:
            if time.monotonic() > deadline:
                raise FetchError("timeout")
            try:
                data = resp.read1(CHUNK)
            except (socket.timeout, TimeoutError):
                raise FetchError("timeout")
            except (OSError, http.client.HTTPException):
                raise FetchError("fetch_failed")
            if not data:
                break
            total += len(data)
            if total > cap:
                raise TooLarge()
            yield data
        if declared_n is not None and total != declared_n:
            raise FetchError("fetch_failed")
    finally:
        if conn is not None:
            conn.close()


def _slices(buf):
    view = memoryview(buf)
    for i in range(0, len(buf), CHUNK):
        yield bytes(view[i:i + CHUNK])


def scan_url(cfg, engine, url, max_bytes):
    """Fetch and scan one object. Returns (http_status, body dict). Never raises."""
    t0 = time.monotonic()
    deadline = t0 + cfg.total_timeout
    cap = min(max_bytes, cfg.hard_max)
    counted = [0]

    def result(verdict, reason=None, signature=None, status=200):
        body = {"verdict": verdict}
        if signature:
            body["signature"] = signature
        if reason:
            body["reason"] = reason
        body["bytes"] = counted[0]
        body["ms"] = int((time.monotonic() - t0) * 1000)
        body["engine"] = engine.version
        body["db"] = cfg.db_info
        return status, body

    try:
        host, target = sl.vet_url(url, cfg.allowed_hosts, cfg.prefixes)
        raw = fetch_chunks(cfg, host, target, cap, deadline)

        def counting():
            for c in raw:
                counted[0] += len(c)
                yield c

        stream = counting()
        head = bytearray()
        pending = []
        for c in stream:
            pending.append(c)
            head += c
            if len(head) >= 4:
                break
        zip_reason = None
        if sl.looks_like_zip(head):
            buf = bytearray()
            for c in pending:
                buf += c
            for c in stream:
                buf += c
            try:
                zip_reason = sl.inspect_zip(buf, cfg.max_member, cfg.max_files)
            except sl.ZipError:
                zip_reason = "archive_unreadable"
            reply = engine.instream(_slices(buf), deadline)
            del buf
        else:
            reply = engine.instream(itertools.chain(pending, stream), deadline)
        v = sl.combine(zip_reason, sl.map_clamd_reply(reply))
        if v.verdict == "error":
            return result("error", v.reason)
        return result(v.verdict, v.reason, v.signature)
    except sl.UrlRefused:
        return result("error", "url_refused")
    except TooLarge:
        return result("unscannable", "too_large")
    except FetchError as e:
        return result("error", e.reason)
    except (socket.timeout, TimeoutError):
        return result("error", "timeout")
    except (OSError, ValueError, MemoryError):
        return result("error", "engine_error")


# --------------------------------------------------------------------- HTTP


class Gate:
    """One scan at a time; a few may wait; the rest are told to come back."""

    def __init__(self, max_waiting, wait):
        self.sem = threading.Semaphore(1)
        self.lock = threading.Lock()
        self.waiting = 0
        self.max_waiting = max_waiting
        self.wait = wait

    def enter(self):
        if self.sem.acquire(blocking=False):
            return True
        with self.lock:
            if self.waiting >= self.max_waiting:
                return False
            self.waiting += 1
        try:
            return self.sem.acquire(timeout=self.wait)
        finally:
            with self.lock:
                self.waiting -= 1

    def leave(self):
        self.sem.release()


def log_line(verdict, reason, nbytes, ms):
    sys.stdout.write("scan verdict=%s reason=%s bytes=%d ms=%d\n" % (verdict, reason or "-", nbytes, ms))
    sys.stdout.flush()


class Handler(BaseHTTPRequestHandler):
    timeout = 15
    protocol_version = "HTTP/1.0"

    def log_message(self, *args):
        pass

    def send_error(self, code, message=None, explain=None):
        self._empty(404)

    def _empty(self, code):
        self.send_response_only(code)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _json(self, code, obj, extra=None):
        data = json.dumps(obj, separators=(",", ":")).encode()
        self.send_response_only(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/healthz":
            ok = self.server.engine.ping()
            return self._json(200 if ok else 503, {"ready": ok})
        self._empty(404)

    do_HEAD = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = lambda self: self._empty(404)

    def do_POST(self):
        cfg = self.server.cfg
        try:
            n = int(self.headers.get("Content-Length", ""))
        except ValueError:
            n = -1
        body = b""
        if 0 <= n <= sl.MAX_BODY and not self.headers.get("Transfer-Encoding"):
            body = self.rfile.read(n)
        ok = len(body) == n and n >= 0
        header = self.headers.get("X-Scan-Signature")
        authentic = sl.verify_signature(cfg.secret, header, body, cfg.clock())
        if not (ok and authentic and self.path == "/scan"):
            return self._empty(404)
        t0 = time.monotonic()
        try:
            req = json.loads(body)
            url = req["url"]
            mb = req.get("max_bytes", cfg.hard_max)
            if not isinstance(url, str) or isinstance(mb, bool) or not isinstance(mb, int) or mb < 1:
                raise ValueError
        except (ValueError, KeyError, TypeError):
            return self._json(400, {"verdict": "error", "reason": "bad_request"})
        engine = self.server.engine
        if not engine.wait_ready(cfg.ready_wait):
            log_line("error", "engine_not_ready", 0, int((time.monotonic() - t0) * 1000))
            return self._json(503, {"verdict": "error", "reason": "engine_not_ready", "bytes": 0,
                                    "ms": int((time.monotonic() - t0) * 1000), "engine": engine.version,
                                    "db": cfg.db_info}, {"Retry-After": "5"})
        if not self.server.gate.enter():
            log_line("error", "busy", 0, int((time.monotonic() - t0) * 1000))
            return self._json(503, {"verdict": "error", "reason": "busy", "bytes": 0,
                                    "ms": int((time.monotonic() - t0) * 1000), "engine": engine.version,
                                    "db": cfg.db_info}, {"Retry-After": "2"})
        try:
            status, out = scan_url(cfg, engine, url, mb)
        finally:
            self.server.gate.leave()
        log_line(out["verdict"], out.get("reason"), out["bytes"], out["ms"])
        self._json(status, out)


class ScanServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 32

    def __init__(self, addr, cfg, engine):
        ThreadingHTTPServer.__init__(self, addr, Handler)
        self.cfg = cfg
        self.engine = engine
        self.gate = Gate(cfg.max_waiting, cfg.queue_wait)


# --------------------------------------------------------------------- main


def start_clamd():
    # stdout is dropped (the engine prints a line per detection); errors still reach the log.
    return subprocess.Popen(
        ["clamd", "--foreground", "-c", "/etc/clamav/clamd.conf"],
        stdout=subprocess.DEVNULL, stderr=None,
    )


def main():
    try:
        cfg = config_from_env(os.environ)
    except ConfigError as e:
        sys.stderr.write("configuration error: %s\n" % e)
        return 2
    engine = Engine(cfg.clamd_socket)
    clamd = start_clamd()
    stop = threading.Event()

    def on_term(*_a):
        stop.set()

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)
    threading.Thread(target=engine.wait_ready, args=(120,), daemon=True).start()
    server = ScanServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), cfg, engine)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    code = 0
    while not stop.is_set():
        if clamd.poll() is not None:
            sys.stderr.write("engine exited; stopping so the platform replaces this instance\n")
            code = 1
            break
        stop.wait(0.5)
    server.shutdown()
    if clamd.poll() is None:
        clamd.terminate()
        try:
            clamd.wait(10)
        except subprocess.TimeoutExpired:
            clamd.kill()
    return code


if __name__ == "__main__":
    sys.exit(main())
