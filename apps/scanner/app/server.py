"""Scanner HTTP service: POST /scan and GET /healthz. Standard library only.

Each connection must deliver its whole request within one short deadline, and
only a few connections are served at once. The caller is checked first (signed
header over the raw body); every refusal of an unauthenticated request is the
same empty 404. The object is fetched once, from an allow-listed storage host
over verified TLS, from a vetted address, never following a redirect, into
memory. The engine and the content walker read those same bytes: `clean` is
answered only when the engine found nothing and the walker shows the engine
read the whole file. One deadline covers the whole scan. One scan runs at a
time, and the next one starts only after the engine has really finished. The
engine writes the object to a private temporary directory while it scans and
removes it afterwards. Nothing identifying a request is ever logged.
"""

import http.client
import json
import os
import shutil
import signal
import socket
import ssl
import stat
import struct
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable, Optional

import scanlib as sl
import walker

CHUNK = 64 * 1024
STREAM_CHUNK = 1024 * 1024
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


_ENGINE_PROCESS = []   # the clamd child, once started (so an overrun can stop it too)


def exit_on_overrun():
    """The engine could not be interrupted: stop it and this process; the platform starts a new instance."""
    log_fixed("engine did not finish within its time limit; stopping so the platform replaces this instance")
    for proc in _ENGINE_PROCESS:
        try:
            proc.kill()
        except OSError:
            pass
    os._exit(3)


@dataclass
class Config:
    secret: bytes
    allowed_hosts: frozenset
    prefixes: tuple
    clamd_socket: str = "/run/clamav/clamd.sock"
    clamd_conf: str = "/etc/clamav/clamd.conf"
    db_dir: str = "/var/lib/clamav"
    tmp_dir: str = "/tmp/scanner"
    hard_max: int = HARD_MAX_BYTES
    max_member: int = HARD_MAX_BYTES
    max_files: int = 1000
    max_scan_size: int = 256 * sl.MIB
    max_recursion: int = 8
    engine_scan_limit: float = 60.0      # clamd MaxScanTime, read from clamd.conf
    connect_timeout: float = 5.0
    read_timeout: float = 10.0
    total_timeout: float = 100.0         # one deadline for a whole scan, from the moment it is accepted
    ready_wait: float = 20.0
    queue_wait: float = 30.0
    max_waiting: int = 3
    request_read_timeout: float = 5.0    # the whole request (line, headers, body), before the caller check
    write_timeout: float = 10.0
    max_connections: int = 16
    walk_seconds: float = 20.0
    walk_hold: Optional[int] = None      # unpacked bytes held at once; None: the per-file limit plus 8 MiB
    overrun_grace: float = 20.0
    library_max_age_days: float = 5.0
    port: int = 443  # the storage port; only tests change it
    resolver: Callable = default_resolver
    address_ok: Callable = sl.is_public_address
    ssl_context: Optional[ssl.SSLContext] = None
    clock: Callable = time.time
    on_overrun: Callable = exit_on_overrun
    db_info: Optional[dict] = field(default=None)

    def walk_limits(self):
        return walker.Limits(max_member=self.max_member, max_total=self.max_scan_size, max_files=self.max_files,
                             max_depth=self.max_recursion, hold=self.walk_hold, seconds=self.walk_seconds)

    def library_age(self):
        if not self.db_info:
            return None
        return sl.library_age_days(self.db_info, self.clock())

    def library_stale(self):
        age = self.library_age()
        return age is None or age > self.library_max_age_days or age < -1

    def db_answer(self):
        if not self.db_info:
            return None
        out = {k: self.db_info[k] for k in ("main", "daily", "bytecode", "date")}
        out["age_days"] = round(self.library_age(), 2)
        return out


def config_from_env(env):
    problem = sl.check_secret(env.get("SCAN_SECRET", ""))
    if problem:
        raise ConfigError(problem)
    hosts = sl.split_list(env.get("ALLOWED_HOSTS", ""))
    if not hosts or not all(sl.check_host(h) for h in hosts):
        raise ConfigError("ALLOWED_HOSTS must list exact lower-case host names, comma separated, no empty entry")
    prefixes = sl.split_list(env.get("ALLOWED_PATH_PREFIXES", ""))
    if not prefixes or not all(sl.check_prefix(p) for p in prefixes):
        raise ConfigError("ALLOWED_PATH_PREFIXES must list paths like /a/b/ (two or more segments, "
                          "leading and trailing slash), comma separated, no empty entry")
    try:
        max_age = float(env.get("LIBRARY_MAX_AGE_DAYS", "5"))
        if not 0 < max_age <= 30:
            raise ValueError
    except ValueError:
        raise ConfigError("LIBRARY_MAX_AGE_DAYS must be a number of days between 0 and 30")
    cfg = Config(secret=env["SCAN_SECRET"].encode(), allowed_hosts=frozenset(hosts), prefixes=prefixes,
                 library_max_age_days=max_age)
    load_derived(cfg)
    return cfg


def load_derived(cfg):
    """Read the limits from clamd.conf (so the two cannot drift) and the library the engine loads."""
    try:
        with open(cfg.clamd_conf) as f:
            conf = sl.parse_clamd_conf(f.read())
        cfg.max_member = sl.parse_size(conf["MaxFileSize"])
        cfg.max_files = int(conf["MaxFiles"])
        cfg.max_scan_size = sl.parse_size(conf["MaxScanSize"])
        cfg.max_recursion = int(conf["MaxRecursion"])
        cfg.engine_scan_limit = int(conf["MaxScanTime"]) / 1000.0
        cfg.hard_max = min(cfg.hard_max, sl.parse_size(conf["StreamMaxLength"]))
    except (OSError, KeyError, ValueError):
        raise ConfigError("clamd.conf is missing or lacks a limit the service reads")
    if not 0 < cfg.engine_scan_limit < cfg.total_timeout - 10:
        raise ConfigError("MaxScanTime must be shorter than the service's own deadline")
    try:
        cfg.db_info = sl.read_library(cfg.db_dir)
    except (OSError, ValueError):
        cfg.db_info = None


def prepare_tmp(path):
    """The engine's temporary directory: private to the service user, and empty.

    A scan cut short (the engine killed) can leave its copy of an object behind;
    everything in the directory is removed at start, without following links.
    """
    os.makedirs(path, mode=0o700, exist_ok=True)
    st = os.lstat(path)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid():
        raise OSError("temporary directory is not ours")
    os.chmod(path, 0o700)
    for entry in os.scandir(path):
        if entry.is_dir(follow_symlinks=False):
            shutil.rmtree(entry.path)
        else:
            os.unlink(entry.path)


# ------------------------------------------------------------------- engine


class EngineOverrun(Exception):
    """The deadline passed while the engine was still busy; `pending` finishes the wait."""

    def __init__(self, pending):
        Exception.__init__(self, "engine still busy")
        self.pending = pending


class Pending(object):
    def __init__(self, engine, sock, since):
        self.engine, self.sock, self.since = engine, sock, since

    def drain(self, limit, on_overrun):
        """Wait until the engine answers or closes; past `limit` seconds call on_overrun."""
        end = self.since + limit
        try:
            while True:
                left = end - time.monotonic()
                if left <= 0:
                    on_overrun()
                    return
                self.sock.settimeout(left)
                try:
                    data = self.sock.recv(4096)
                except (socket.timeout, TimeoutError):
                    on_overrun()
                    return
                if not data:
                    return
        except OSError:
            return
        finally:
            self.sock.close()
            self.engine.closed()


class Engine:
    def __init__(self, sock_path):
        self.sock_path = sock_path
        self.version = None
        self.ready = threading.Event()
        self._lock = threading.Lock()
        self.active = 0
        self.max_active = 0

    def opened(self):
        with self._lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)

    def closed(self):
        with self._lock:
            self.active -= 1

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

    def check(self):
        """One health check; keeps the cached ready flag that /healthz and scans read."""
        ok = self.ping()
        if ok and self.version is None:
            try:
                self.version = self.command(b"VERSION").split("/")[0]
            except OSError:
                pass
        if ok:
            self.ready.set()
        else:
            self.ready.clear()
        return ok

    def wait_ready(self, wait):
        end = time.monotonic() + wait
        while True:
            if self.check():
                return True
            if time.monotonic() >= end:
                return False
            time.sleep(0.25)

    def instream(self, buf, deadline):
        """Send buf to the engine and return its reply. Raises EngineOverrun at the deadline."""
        s = socket.socket(socket.AF_UNIX)
        try:
            s.settimeout(max(0.5, min(5.0, deadline - time.monotonic())))
            s.connect(self.sock_path)
        except BaseException:
            s.close()
            raise
        self.opened()
        handed = False
        try:
            s.settimeout(max(0.5, min(30.0, deadline - time.monotonic())))
            try:
                s.sendall(b"zINSTREAM\0")
                mv = memoryview(buf)
                for i in range(0, len(buf), STREAM_CHUNK):
                    piece = mv[i:i + STREAM_CHUNK]
                    s.sendall(struct.pack("!I", len(piece)))
                    s.sendall(piece)
                s.sendall(struct.pack("!I", 0))
            except (BrokenPipeError, ConnectionResetError):
                pass  # the engine closed early; its reply (if any) says why
            except (socket.timeout, TimeoutError):
                try:
                    s.shutdown(socket.SHUT_WR)  # an unfinished stream: the engine drops it
                except OSError:
                    pass
                handed = True
                raise EngineOverrun(Pending(self, s, time.monotonic()))
            since = time.monotonic()
            out = b""
            while True:
                left = deadline - time.monotonic()
                if left <= 0:
                    handed = True
                    raise EngineOverrun(Pending(self, s, since))
                s.settimeout(left)
                try:
                    d = s.recv(4096)
                except (socket.timeout, TimeoutError):
                    handed = True
                    raise EngineOverrun(Pending(self, s, since))
                if not d:
                    break
                out += d
            return out.decode("latin-1")
        finally:
            if not handed:
                s.close()
                self.closed()


class Supervisor(object):
    """Refreshes the engine's ready flag; reports an engine that stopped answering."""

    def __init__(self, engine, interval=2.0, dead_after=60.0, start_limit=300.0):
        self.engine, self.interval, self.dead_after, self.start_limit = engine, interval, dead_after, start_limit
        self.dead = threading.Event()

    def run(self, stop):
        started = time.monotonic()
        last_ok = None
        while not stop.is_set():
            ok = self.engine.check()
            now = time.monotonic()
            if ok:
                last_ok = now
            elif (now - last_ok > self.dead_after) if last_ok is not None else (now - started > self.start_limit):
                self.dead.set()
                return
            stop.wait(self.interval)


# -------------------------------------------------------------------- fetch


class FetchError(Exception):
    def __init__(self, reason):
        Exception.__init__(self, reason)
        self.reason = reason


class TooLarge(Exception):
    pass


def _shutdown(sock):
    try:
        socket.socket.shutdown(sock, socket.SHUT_RDWR)
    except OSError:
        pass


class Guard(object):
    """Shuts a socket down when a deadline passes, so that any blocked read or handshake returns."""

    def __init__(self, deadline):
        self._lock = threading.Lock()
        self._sock = None
        self.fired = False
        self._done = False
        self._timer = threading.Timer(max(0.0, deadline - time.monotonic()), self._fire)
        self._timer.daemon = True
        self._timer.start()

    def watch(self, sock):
        with self._lock:
            self._sock = sock
            if self.fired:
                _shutdown(sock)

    def _fire(self):
        with self._lock:
            if self._done:
                return
            self.fired = True
            if self._sock is not None:
                _shutdown(self._sock)

    def cancel(self):
        with self._lock:
            self._done = True
        self._timer.cancel()


class _Pinned(http.client.HTTPSConnection):
    """HTTPS to a fixed, already vetted address; TLS is verified for the host name."""

    def __init__(self, host, port, ip, ctx, cfg, deadline, guard):
        http.client.HTTPSConnection.__init__(self, host, port, context=ctx, timeout=cfg.connect_timeout)
        self._ip, self._cfg, self._deadline, self._guard = ip, cfg, deadline, guard
        self.held = None  # the socket; closed by fetch() itself once the body is read

    def close(self):
        # http.client calls this as soon as a response says the connection will close, while
        # the body is still to be read; fetch() closes the socket itself afterwards.
        self.sock = None

    def connect(self):
        left = self._deadline - time.monotonic()
        if left <= 0:
            raise socket.timeout()
        raw = socket.create_connection((self._ip, self.port), min(self._cfg.connect_timeout, left))
        try:
            raw.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            raw.settimeout(min(self._cfg.read_timeout, max(0.05, self._deadline - time.monotonic())))
            self._guard.watch(raw)
            s = self._context.wrap_socket(raw, server_hostname=self.host, do_handshake_on_connect=False)
        except BaseException:
            raw.close()
            raise
        self.sock = self.held = s
        self._guard.watch(s)
        s.do_handshake()


def _resolve(cfg, host, deadline):
    box = {}

    def run():
        try:
            box["addrs"] = cfg.resolver(host)
        except Exception:
            box["error"] = True

    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(max(0.0, min(cfg.connect_timeout, deadline - time.monotonic())))
    if t.is_alive():
        raise FetchError("timeout")
    if "error" in box:
        raise FetchError("fetch_failed")
    return box["addrs"]


def fetch(cfg, host, target, cap, deadline, meter):
    """The whole object, into memory. Raises FetchError, TooLarge or UrlRefused; never follows a redirect."""
    addrs = _resolve(cfg, host, deadline)
    if not addrs or not all(cfg.address_ok(a) for a in addrs):
        raise sl.UrlRefused("address")
    ctx = cfg.ssl_context or ssl.create_default_context()
    guard = Guard(deadline)
    last = "fetch_failed"
    try:
        for ip in addrs:
            if guard.fired or deadline - time.monotonic() <= 0:
                raise FetchError("timeout")
            conn = _Pinned(host, cfg.port, ip, ctx, cfg, deadline, guard)
            try:
                try:
                    conn.connect()
                    conn.request("GET", target,
                                 headers={"Accept": "*/*", "Accept-Encoding": "identity", "User-Agent": "scanner/1"})
                    resp = conn.getresponse()
                except (socket.timeout, TimeoutError):
                    last = "timeout"
                    continue
                except (OSError, http.client.HTTPException, ssl.SSLError, ValueError):
                    last = "timeout" if guard.fired else "fetch_failed"
                    continue
                try:
                    return _read_body(cfg, conn.held, resp, cap, deadline, guard, meter)
                finally:
                    resp.close()
            finally:
                conn.close()
                if conn.held is not None:
                    conn.held.close()
        raise FetchError("timeout" if guard.fired else last)
    finally:
        guard.cancel()


def _read_body(cfg, sock, resp, cap, deadline, guard, meter):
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
        if declared_n < 0:
            raise FetchError("fetch_failed")
        if declared_n > cap:
            raise TooLarge()
    buf = bytearray()
    while True:
        left = deadline - time.monotonic()
        if left <= 0:
            raise FetchError("timeout")
        try:
            sock.settimeout(min(cfg.read_timeout, left))
            data = resp.read1(CHUNK)
        except (socket.timeout, TimeoutError):
            raise FetchError("timeout")
        except (OSError, http.client.HTTPException, ValueError):
            raise FetchError("timeout" if guard.fired else "fetch_failed")
        if not data:
            break
        buf += data
        meter["bytes"] = len(buf)
        if len(buf) > cap:
            raise TooLarge()
    if guard.fired:
        raise FetchError("timeout")  # a socket shut at the deadline looks like a clean end
    if declared_n is not None and len(buf) != declared_n:
        raise FetchError("fetch_failed")
    return buf


# --------------------------------------------------------------------- scan


def scan_object(cfg, engine, url, max_bytes, t0, deadline):
    """Fetch and scan one object. Returns ((http_status, body), pending_or_None). Never raises."""
    meter = {"bytes": 0}

    def result(verdict, reason=None, signature=None, status=200, heuristic=None):
        body = {"verdict": verdict}
        if signature:
            body["signature"] = signature
        if reason:
            body["reason"] = reason
        if heuristic:
            body["heuristic"] = heuristic
        body["bytes"] = meter["bytes"]
        body["ms"] = int((time.monotonic() - t0) * 1000)
        body["engine"] = engine.version
        body["db"] = cfg.db_answer()
        return status, body

    try:
        host, target = sl.vet_url(url, cfg.allowed_hosts, cfg.prefixes)
        buf = fetch(cfg, host, target, min(max_bytes, cfg.hard_max), deadline, meter)
        if deadline - time.monotonic() < 1.0:
            return result("error", "timeout"), None
        reply = engine.instream(buf, deadline)
        v = sl.map_clamd_reply(reply)
        if v.verdict != "clean":
            return result(v.verdict, v.reason, v.signature, heuristic=v.heuristic), None
        reason = walker.walk(buf, cfg.walk_limits(), deadline=deadline)
        if reason:
            return result("unscannable", reason), None
        return result("clean"), None
    except EngineOverrun as e:
        return result("error", "timeout"), e.pending
    except sl.UrlRefused:
        return result("error", "url_refused"), None
    except TooLarge:
        return result("unscannable", "too_large"), None
    except FetchError as e:
        return result("error", e.reason), None
    except (socket.timeout, TimeoutError):
        return result("error", "timeout"), None
    except Exception:
        return result("error", "engine_error"), None


# --------------------------------------------------------------------- HTTP


class Gate:
    """One scan at a time; a few may wait; the rest are told to come back."""

    def __init__(self, max_waiting):
        self.sem = threading.Semaphore(1)
        self.lock = threading.Lock()
        self.waiting = 0
        self.max_waiting = max_waiting

    def enter(self, wait):
        if self.sem.acquire(blocking=False):
            return True
        with self.lock:
            if self.waiting >= self.max_waiting:
                return False
            self.waiting += 1
        try:
            return self.sem.acquire(timeout=max(0.0, wait))
        finally:
            with self.lock:
                self.waiting -= 1

    def leave(self):
        self.sem.release()


def log_fixed(text):
    try:
        sys.stdout.write(text + "\n")
        sys.stdout.flush()
    except (OSError, ValueError):
        pass


def log_line(verdict, reason, nbytes, ms):
    log_fixed("scan verdict=%s reason=%s bytes=%d ms=%d" % (verdict, reason or "-", nbytes, ms))


def _finish(pending, gate, cfg):
    try:
        pending.drain(cfg.engine_scan_limit + cfg.overrun_grace, cfg.on_overrun)
    finally:
        gate.leave()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def setup(self):
        BaseHTTPRequestHandler.setup(self)
        cfg = self.server.cfg
        self.connection.settimeout(cfg.request_read_timeout)
        self._guard = Guard(time.monotonic() + cfg.request_read_timeout)
        self._guard.watch(self.connection)

    def handle(self):
        try:
            BaseHTTPRequestHandler.handle(self)
        except Exception:
            pass
        finally:
            self._guard.cancel()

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
            ok = self.server.engine.ready.is_set() and not self.server.cfg.library_stale()
            return self._json(200 if ok else 503, {"ready": ok})
        self._empty(404)

    do_HEAD = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = lambda self: self._empty(404)

    def _refusal(self, status, reason, t0, retry=None):
        ms = int((time.monotonic() - t0) * 1000)
        log_line("error", reason, 0, ms)
        body = {"verdict": "error", "reason": reason, "bytes": 0, "ms": ms,
                "engine": self.server.engine.version, "db": self.server.cfg.db_answer()}
        return self._json(status, body, {"Retry-After": retry} if retry else None)

    def do_POST(self):
        cfg = self.server.cfg
        try:
            n = int(self.headers.get("Content-Length", ""))
        except ValueError:
            n = -1
        body = b""
        if 0 <= n <= sl.MAX_BODY and not self.headers.get("Transfer-Encoding"):
            body = self.rfile.read(n)
        self._guard.cancel()
        if self._guard.fired:
            return
        self.connection.settimeout(cfg.write_timeout)
        ok = len(body) == n and n >= 0
        header = self.headers.get("X-Scan-Signature")
        authentic = sl.verify_signature(cfg.secret, header, body, cfg.clock())
        if not (ok and authentic and self.path == "/scan"):
            return self._empty(404)
        t0 = time.monotonic()
        deadline = t0 + cfg.total_timeout
        try:
            req = json.loads(body)
            url = req["url"]
            mb = req.get("max_bytes", cfg.hard_max)
            if not isinstance(url, str) or isinstance(mb, bool) or not isinstance(mb, int) or mb < 1:
                raise ValueError
        except (ValueError, KeyError, TypeError):
            log_line("error", "bad_request", 0, int((time.monotonic() - t0) * 1000))
            return self._json(400, {"verdict": "error", "reason": "bad_request"})
        engine, gate = self.server.engine, self.server.gate
        if cfg.library_stale():
            return self._refusal(503, "library_stale", t0)
        if not engine.ready.wait(max(0.0, min(cfg.ready_wait, deadline - time.monotonic()))):
            return self._refusal(503, "engine_not_ready", t0, "5")
        if not gate.enter(min(cfg.queue_wait, deadline - time.monotonic())):
            return self._refusal(503, "busy", t0, "2")
        pending = None
        try:
            (status, out), pending = scan_object(cfg, engine, url, mb, t0, deadline)
        finally:
            if pending is None:
                gate.leave()
            else:
                threading.Thread(target=_finish, args=(pending, gate, cfg), daemon=True).start()
        log_line(out["verdict"], out.get("reason"), out["bytes"], out["ms"])
        self._json(status, out)


class ScanServer(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False
    request_queue_size = 64

    def __init__(self, addr, cfg, engine):
        self.cfg = cfg
        self.engine = engine
        self.gate = Gate(cfg.max_waiting)
        self.slots = threading.BoundedSemaphore(cfg.max_connections)
        ThreadingHTTPServer.__init__(self, addr, Handler)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)  # over the connection cap: closed at once, nothing read
            return
        try:
            ThreadingHTTPServer.process_request(self, request, client_address)
        except Exception:
            self.slots.release()
            self.shutdown_request(request)

    def process_request_thread(self, request, client_address):
        try:
            ThreadingHTTPServer.process_request_thread(self, request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        pass  # no traceback, no address: a broken connection is not worth a log line


# --------------------------------------------------------------------- main


def start_clamd():
    # stdout is dropped (the engine prints a line per detection); errors still reach the log.
    return subprocess.Popen(
        ["clamd", "--foreground", "-c", "/etc/clamav/clamd.conf"],
        stdout=subprocess.DEVNULL, stderr=None,
    )


def _quiet_thread_errors(args):
    pass


def main():
    os.umask(0o077)
    threading.excepthook = _quiet_thread_errors
    try:
        return _main()
    except Exception:
        log_fixed("internal error; stopping")
        return 1


def _main():
    try:
        cfg = config_from_env(os.environ)
        prepare_tmp(cfg.tmp_dir)
    except ConfigError as e:
        sys.stderr.write("configuration error: %s\n" % e)
        return 2
    except OSError:
        sys.stderr.write("configuration error: the temporary directory cannot be made private\n")
        return 2
    engine = Engine(cfg.clamd_socket)
    stop = threading.Event()

    def on_term(*_a):
        stop.set()

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)
    clamd = None
    supervisor = None
    if cfg.library_stale():
        if cfg.db_info:
            log_fixed("virus library dated %s is older than %g days; scans answer library_stale"
                      % (cfg.db_info["date"], cfg.library_max_age_days))
        else:
            log_fixed("virus library cannot be read; scans answer library_stale")
    else:
        clamd = start_clamd()
        _ENGINE_PROCESS.append(clamd)
        supervisor = Supervisor(engine)
        threading.Thread(target=supervisor.run, args=(stop,), daemon=True).start()
    server = ScanServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), cfg, engine)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    code = 0
    while not stop.is_set():
        if clamd is not None and clamd.poll() is not None:
            log_fixed("engine exited; stopping so the platform replaces this instance")
            code = 1
            break
        if supervisor is not None and supervisor.dead.is_set():
            log_fixed("engine stopped answering; stopping so the platform replaces this instance")
            code = 1
            break
        stop.wait(0.5)
    server.shutdown()
    if clamd is not None and clamd.poll() is None:
        clamd.terminate()
        try:
            clamd.wait(10)
        except subprocess.TimeoutExpired:
            clamd.kill()
    return code


if __name__ == "__main__":
    sys.exit(main())
