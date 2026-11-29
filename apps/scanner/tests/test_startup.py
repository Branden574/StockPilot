"""Start-up behaviour of the real entrypoint (a child process), run inside the test image."""

import http.client
import json
import os
import signal
import subprocess
import sys
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = next(p for p in (os.path.join(HERE, "..", "server.py"), os.path.join(HERE, "..", "app", "server.py"))
              if os.path.exists(p))
GOOD_ENV = {
    "PATH": os.environ.get("PATH", ""),
    "SCAN_SECRET": "k" * 48,
    "ALLOWED_HOSTS": "storage.test",
    "ALLOWED_PATH_PREFIXES": "/storage/v1/object/sign/",
    "PORT": "18080",
}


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


def healthz():
    c = http.client.HTTPConnection("127.0.0.1", 18080, timeout=3)
    try:
        c.request("GET", "/healthz")
        r = c.getresponse()
        return r.status, r.read()
    finally:
        c.close()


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
        self.assertEqual(p.returncode, 2)
        self.assertIn(needle.encode(), p.stderr)
        self.assertEqual(p.stdout, b"")
        for v in env.values():
            if len(v) >= 32:
                self.assertNotIn(v.encode(), p.stderr)
        self.assertEqual(clamd_pids(), [])

    def test_no_secret(self):
        env = dict(GOOD_ENV)
        del env["SCAN_SECRET"]
        self.check(env, "SCAN_SECRET")

    def test_short_secret(self):
        self.check(dict(GOOD_ENV, SCAN_SECRET="x" * 31), "SCAN_SECRET")

    def test_no_hosts(self):
        self.check(dict(GOOD_ENV, ALLOWED_HOSTS=""), "ALLOWED_HOSTS")

    def test_bad_prefix(self):
        self.check(dict(GOOD_ENV, ALLOWED_PATH_PREFIXES="storage/"), "ALLOWED_PATH_PREFIXES")


class Lifecycle(unittest.TestCase):
    def test_healthz_reveals_nothing_and_term_stops_everything(self):
        proc = subprocess.Popen([sys.executable, SERVER], env=GOOD_ENV, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            body = wait_ready(proc)
            self.assertEqual(json.loads(body), {"ready": True})
            self.assertEqual(body, b'{"ready":true}')
            self.assertEqual(len(clamd_pids()), 1)
            proc.send_signal(signal.SIGTERM)
            self.assertEqual(proc.wait(20), 0)
            time.sleep(0.5)
            self.assertEqual(clamd_pids(), [])
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.communicate()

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


if __name__ == "__main__":
    unittest.main()
