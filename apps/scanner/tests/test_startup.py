"""Start-up behaviour of the real entrypoint (a child process), run inside the test image."""

import http.client
import json
import os
import signal
import socket
import struct
import subprocess
import sys
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
SERVER = next(p for p in (os.path.join(HERE, "..", "server.py"), os.path.join(HERE, "..", "app", "server.py"))
              if os.path.exists(p))
import harness as h  # noqa: E402

GOOD_SECRET = "".join(chr(97 + (i * 11) % 26) for i in range(40))   # a fixed test value, built at run time
GOOD_ENV = {
    "PATH": os.environ.get("PATH", ""),
    "SCAN_SECRET": GOOD_SECRET,
    "ALLOWED_HOSTS": "storage.test",
    "ALLOWED_PATH_PREFIXES": "/storage/v1/object/sign/",
    "PORT": "18080",
}
LOG_LINE = r"^scan verdict=[a-z]+ reason=[a-z_-]+ bytes=\d+ ms=\d+$"


def run(env, timeout=20):
    return subprocess.run([sys.executable, SERVER], env=env, capture_output=True, timeout=timeout)


def clamd_pids():
    pids = []
    for name in os.listdir("/proc"):
        if name.isdigit():
            try:
                with open("/proc/%s/cmdline" % name, "rb") as f:
                    if f.read().split(b"\0")[0].endswith(b"clamd"):
                        pids.append(int(name))
            except OSError:
                pass
    return pids


def request(method, path, body=None, headers=None):
    c = http.client.HTTPConnection("127.0.0.1", 18080, timeout=10)
    try:
        c.request(method, path, body=body, headers=headers or {})
        r = c.getresponse()
        return r.status, r.read()
    finally:
        c.close()


def healthz():
    return request("GET", "/healthz")


def signed_scan(secret=GOOD_SECRET):
    body = json.dumps({"url": h.url("storage.test", "x.pdf")}).encode()
    sig = h.sl.sign(secret.encode(), body, time.time())
    return request("POST", "/scan", body, {"X-Scan-Signature": sig, "Content-Type": "application/json"})


def wait_listening(proc, limit=30):
    end = time.time() + limit
    while time.time() < end:
        if proc.poll() is not None:
            raise AssertionError("server exited early")
        try:
            return healthz()
        except OSError:
            time.sleep(0.2)
    raise AssertionError("never listened")


def wait_ready(proc, limit=60):
    end = time.time() + limit
    while time.time() < end:
        if proc.poll() is not None:
            raise AssertionError("server exited early")
        try:
            status, body = healthz()
            if status == 200:
                return body
        except OSError:
            pass
        time.sleep(0.3)
    raise AssertionError("never became ready")


class RefusesToStart(unittest.TestCase):
    def check(self, env, needle):
        p = run(env)
        self.assertEqual(p.returncode, 2, p.stderr)
        self.assertIn(needle.encode(), p.stderr)
        self.assertNotIn(b"Traceback", p.stderr)
        self.assertEqual(p.stdout, b"")
        for v in env.values():
            if len(v) >= 16 and v != env.get("PATH"):
                self.assertNotIn(v.encode(), p.stderr)
        self.assertEqual(clamd_pids(), [])

    def test_no_secret(self):
        env = dict(GOOD_ENV)
        del env["SCAN_SECRET"]
        self.check(env, "SCAN_SECRET")

    def test_weak_secrets(self):
        letters = "".join(chr(97 + (i * 7) % 26) for i in range(26))
        for weak in ("x" * 31, "k" * 48, "ab" * 24, "changeme-" + letters, "your-secret-" + letters,
                     " " + GOOD_SECRET):
            self.check(dict(GOOD_ENV, SCAN_SECRET=weak), "SCAN_SECRET")

    def test_hosts(self):
        for bad in ("", "storage.test,", "Storage.Test", "127.0.0.1", "localhost"):
            self.check(dict(GOOD_ENV, ALLOWED_HOSTS=bad), "ALLOWED_HOSTS")

    def test_prefixes(self):
        for bad in ("storage/", "/", "/storage/", "/storage/v1/object/sign/,", "/storage/v1/object/sign/,/",
                    "/a/%2e/b/", "/a;b/c/"):
            self.check(dict(GOOD_ENV, ALLOWED_PATH_PREFIXES=bad), "ALLOWED_PATH_PREFIXES")

    def test_library_age_setting(self):
        for bad in ("0", "-1", "abc", "31"):
            self.check(dict(GOOD_ENV, LIBRARY_MAX_AGE_DAYS=bad), "LIBRARY_MAX_AGE_DAYS")


class Lifecycle(unittest.TestCase):
    def test_healthz_reveals_nothing_and_term_stops_everything(self):
        proc = subprocess.Popen([sys.executable, SERVER], env=GOOD_ENV, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            body = wait_ready(proc)
            self.assertEqual(json.loads(body), {"ready": True})
            self.assertEqual(body, b'{"ready":true}')
            self.assertEqual(len(clamd_pids()), 1)
            # broken connections leave no trace in the log
            for first in (b"POST /scan HTTP/1.1\r\nContent-Length: 50\r\n\r\n{", b"GARBAGE\r\n\r\n", b"\x16\x03\x01"):
                s = socket.create_connection(("127.0.0.1", 18080))
                s.sendall(first)
                s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                s.close()
            status, _ = signed_scan()
            self.assertEqual(status, 200)
            proc.send_signal(signal.SIGTERM)
            self.assertEqual(proc.wait(20), 0)
            time.sleep(0.5)
            self.assertEqual(clamd_pids(), [])
        finally:
            if proc.poll() is None:
                proc.kill()
            out, err = proc.communicate()
        self.assertNotIn(b"Traceback", out + err)
        lines = [x for x in out.decode().splitlines() if x]
        self.assertEqual(len(lines), 1, lines)
        self.assertRegex(lines[0], LOG_LINE)

    def test_process_exits_when_the_engine_dies(self):
        proc = subprocess.Popen([sys.executable, SERVER], env=GOOD_ENV, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            wait_ready(proc)
            for pid in clamd_pids():
                os.kill(pid, signal.SIGKILL)
            code = proc.wait(15)
            self.assertNotEqual(code, 0)
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.communicate()
            time.sleep(0.5)

    def test_stale_library_refuses_to_scan(self):
        # every real library is older than about nine seconds
        env = dict(GOOD_ENV, LIBRARY_MAX_AGE_DAYS="0.0001")
        proc = subprocess.Popen([sys.executable, SERVER], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            status, body = wait_listening(proc)
            self.assertEqual((status, json.loads(body)), (503, {"ready": False}))
            status, body = signed_scan()
            out = json.loads(body)
            self.assertEqual((status, out["verdict"], out["reason"]), (503, "error", "library_stale"))
            self.assertGreater(out["db"]["age_days"], 0.0001)
            self.assertEqual(clamd_pids(), [], "the engine is not started with a stale library")
            proc.send_signal(signal.SIGTERM)
            self.assertEqual(proc.wait(20), 0)
        finally:
            if proc.poll() is None:
                proc.kill()
            out, err = proc.communicate()
        self.assertIn(b"older than", out)
        self.assertNotIn(b"Traceback", out + err)


if __name__ == "__main__":
    unittest.main()
