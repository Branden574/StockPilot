"""Integration tests against a real clamd, run inside the test image (see scripts/test.sh)."""

import contextlib
import io
import json
import os
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import harness as h  # noqa: E402
import testkit  # noqa: E402

MIB = 1024 * 1024
STORE = None
CLAMD = None
SRV = None       # loopback allowed (the fake storage lives there)
REAL = None      # the real address policy
BUSY = None
ENGINE = None
TMP = None


def loopback_ok(addr):
    return addr == "127.0.0.1"


def resolver(host):
    return {
        "storage.test": ["127.0.0.1"],
        "wrongname.test": ["127.0.0.1"],
        "private.test": ["10.0.0.5"],
    }[host]


def setUpModule():
    global STORE, CLAMD, SRV, REAL, BUSY, ENGINE, TMP
    TMP = tempfile.mkdtemp()
    STORE = h.Storage(TMP)
    CLAMD, ENGINE = h.start_engine()
    SRV = h.serve(h.make_cfg(STORE, resolver, loopback_ok), ENGINE)
    REAL = h.serve(h.make_cfg(STORE, resolver), ENGINE)
    BUSY = h.serve(h.make_cfg(STORE, resolver, loopback_ok, max_waiting=0), ENGINE)
    STORE.put("clean.pdf", b"%PDF-1.4\n" + b"harmless text line. " * 5000)
    STORE.put("doc.docx", testkit.docx_like())
    STORE.put("eicar.txt", testkit.eicar())
    STORE.put("eicar.zip", testkit.make_zip([("a.txt", testkit.eicar())]))
    STORE.put("nested.zip", testkit.nested_zip(12))
    STORE.put("bigmember.zip", testkit.zip_with_declared_member(70 * MIB))
    STORE.put("encrypted.zip", testkit.encrypted_flag_zip())
    STORE.put("manyfiles.zip", testkit.many_members_zip(1200))
    STORE.put("broken.zip", b"PK\x03\x04" + b"\0" * 40)
    STORE.put("two_mib.bin", os.urandom(2 * MIB))
    STORE.put("exact.bin", os.urandom(64 * MIB))


def tearDownModule():
    for s in (SRV, REAL, BUSY):
        s.shutdown()
    STORE.stop()
    CLAMD.terminate()
    CLAMD.wait(10)


def scan(name, host="storage.test", srv=None, **extra):
    payload = {"url": h.url(host, name)}
    payload.update(extra)
    status, data, _ = h.post(srv or SRV, payload)
    return status, json.loads(data)


class AuthTests(unittest.TestCase):
    def assert_refused(self, status, data):
        self.assertEqual(status, 404)
        self.assertEqual(data, b"")

    def test_refusals_are_identical(self):
        payload = {"url": h.url("storage.test", "clean.pdf")}
        body = json.dumps(payload).encode()
        now = time.time()
        results = {
            "no header": h.post(SRV, payload, header=None),
            "empty header": h.post(SRV, payload, header=""),
            "bad format": h.post(SRV, payload, header="Bearer abc"),
            "stale": h.post(SRV, payload, stamp=now - 120),
            "future": h.post(SRV, payload, stamp=now + 120),
            "wrong secret": h.post(SRV, payload, secret="u" * 48),
            "wrong mac": h.post(SRV, payload, header="t=%d,v1=%s" % (now, "0" * 64)),
            "changed body": h.post(SRV, payload, header=h.sl.sign(h.SECRET.encode(), b"{}", now)),
            "wrong path": h.post(SRV, payload, path="/other"),
            "root path": h.post(SRV, payload, path="/"),
        }
        shapes = set()
        for name, (status, data, headers) in results.items():
            self.assert_refused(status, data)
            shapes.add((status, tuple(sorted(k.lower() for k in headers))))
        self.assertEqual(len(shapes), 1, "refusals differ in shape")
        self.assertEqual(len(body) > 0, True)

    def test_oversize_and_malformed_bodies_are_refused_the_same(self):
        status, data, _ = h.post(SRV, None, raw=b"x" * 5000)
        self.assert_refused(status, data)

    def test_unauthenticated_get_and_other_methods(self):
        import http.client
        for method, path in (("GET", "/scan"), ("GET", "/"), ("PUT", "/scan"), ("DELETE", "/scan"), ("GET", "/healthz/x")):
            c = http.client.HTTPConnection("127.0.0.1", SRV.server_address[1], timeout=10)
            c.request(method, path)
            r = c.getresponse()
            self.assertEqual((r.status, r.read()), (404, b""), method + path)
            c.close()

    def test_valid_signature_passes(self):
        status, out = scan("clean.pdf")
        self.assertEqual(status, 200)
        self.assertEqual(out["verdict"], "clean")

    def test_healthz_says_only_ready(self):
        import http.client
        c = http.client.HTTPConnection("127.0.0.1", SRV.server_address[1], timeout=10)
        c.request("GET", "/healthz")
        r = c.getresponse()
        self.assertEqual((r.status, json.loads(r.read())), (200, {"ready": True}))

    def test_bad_request_after_valid_signature(self):
        status, data, _ = h.post(SRV, {"nope": 1})
        self.assertEqual(status, 400)
        self.assertEqual(json.loads(data)["reason"], "bad_request")
        status, data, _ = h.post(SRV, None, raw=b"not json")
        self.assertEqual(status, 400)
        for bad in (0, -1, "5", True, 1.5):
            status, data, _ = h.post(SRV, {"url": "x", "max_bytes": bad})
            self.assertEqual(status, 400, bad)


class FetchRuleTests(unittest.TestCase):
    def refused(self, url, srv=None):
        status, data, _ = h.post(srv or SRV, {"url": url})
        out = json.loads(data)
        self.assertEqual((out["verdict"], out["reason"]), ("error", "url_refused"), url)
        return out

    def test_url_rules(self):
        ok = h.url("storage.test", "clean.pdf")
        before = len(STORE.requests)
        for bad in (
            ok.replace("https", "http"),
            h.url("other.test", "clean.pdf"),
            h.url("user@storage.test", "clean.pdf"),
            h.url("storage.test:8443", "clean.pdf"),
            h.url("127.0.0.1", "clean.pdf"),
            h.url("[::1]", "clean.pdf"),
            "https://storage.test/elsewhere/clean.pdf",
            "https://storage.test" + h.PREFIX + "../x",
        ):
            self.refused(bad)
        self.assertEqual(len(STORE.requests), before, "a refused URL must not be fetched")

    def test_private_resolution_is_refused(self):
        self.refused(h.url("private.test", "clean.pdf"), srv=SRV)

    def test_real_policy_refuses_loopback_and_mixed(self):
        self.refused(h.url("storage.test", "clean.pdf"), srv=REAL)
        import server as s
        for addrs in (["10.0.0.5"], ["::ffff:10.0.0.5"], ["8.8.8.8", "169.254.169.254"], []):
            cfg = h.make_cfg(STORE, lambda host, a=addrs: a)
            srv = h.serve(cfg, ENGINE)
            try:
                self.refused(h.url("storage.test", "clean.pdf"), srv=srv)
            finally:
                srv.shutdown()

    def test_wrong_certificate_name(self):
        status, out = scan("clean.pdf", host="wrongname.test")
        self.assertEqual((out["verdict"], out["reason"]), ("error", "fetch_failed"))

    def test_redirect_not_followed(self):
        before = len(STORE.requests)
        status, out = scan("redirect")
        self.assertEqual((out["verdict"], out["reason"]), ("error", "redirect"))
        self.assertEqual(len(STORE.requests) - before, 1)

    def test_status(self):
        status, out = scan("missing")
        self.assertEqual((out["verdict"], out["reason"]), ("error", "fetch_status"))

    def test_slow_server_times_out(self):
        t = time.time()
        status, out = scan("slow")
        self.assertEqual((out["verdict"], out["reason"]), ("error", "timeout"))
        self.assertLess(time.time() - t, 3.5)

    def test_truncated_body(self):
        status, out = scan("truncated")
        self.assertEqual((out["verdict"], out["reason"]), ("error", "fetch_failed"))

    def test_total_deadline(self):
        cfg = h.make_cfg(STORE, resolver, loopback_ok, total_timeout=2.0)
        srv = h.serve(cfg, ENGINE)
        try:
            t = time.time()
            status, out = scan("drip", srv=srv)
            self.assertEqual((out["verdict"], out["reason"]), ("error", "timeout"))
            self.assertLess(time.time() - t, 6)
        finally:
            srv.shutdown()

    def test_body_over_max_bytes(self):
        status, out = scan("two_mib.bin", max_bytes=MIB)
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "too_large"))
        status, out = scan("two_mib.bin", max_bytes=3 * MIB)
        self.assertEqual(out["verdict"], "clean")
        self.assertEqual(out["bytes"], 2 * MIB)

    def test_stream_over_ceiling(self):
        status, out = scan("unbounded")
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "too_large"))
        self.assertLessEqual(out["bytes"], 64 * MIB)

    def test_exactly_the_ceiling_is_scanned(self):
        status, out = scan("exact.bin")
        self.assertEqual(out["verdict"], "clean", out)
        self.assertEqual(out["bytes"], 64 * MIB)


class VerdictTests(unittest.TestCase):
    def test_clean_answer_shape(self):
        status, out = scan("clean.pdf")
        self.assertEqual(out["verdict"], "clean")
        self.assertNotIn("signature", out)
        self.assertGreater(out["bytes"], 1000)
        self.assertIsInstance(out["ms"], int)
        self.assertTrue(out["engine"].startswith("ClamAV "))
        self.assertEqual(set(out["db"]), {"main", "daily", "bytecode", "date"})

    def test_docx_like_is_clean(self):
        self.assertEqual(scan("doc.docx")[1]["verdict"], "clean")

    def test_eicar_found(self):
        out = scan("eicar.txt")[1]
        self.assertEqual((out["verdict"], out["signature"]), ("found", "Eicar-Test-Signature"))
        self.assertNotIn("reason", out)

    def test_eicar_in_zip_found(self):
        out = scan("eicar.zip")[1]
        self.assertEqual((out["verdict"], out["signature"]), ("found", "Eicar-Test-Signature"))

    def test_nested_archive_limit(self):
        out = scan("nested.zip")[1]
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "limit_max_recursion"))

    def test_member_declares_oversize(self):
        out = scan("bigmember.zip")[1]
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "archive_member_too_large"))

    def test_encrypted_member(self):
        out = scan("encrypted.zip")[1]
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "encrypted"))

    def test_too_many_members(self):
        out = scan("manyfiles.zip")[1]
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "too_many_members"))

    def test_broken_zip(self):
        out = scan("broken.zip")[1]
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "archive_unreadable"))


class ConcurrencyTests(unittest.TestCase):
    def test_second_request_is_told_to_come_back(self):
        results = {}

        def hold():
            results["first"] = scan("slow", srv=BUSY)

        t = threading.Thread(target=hold)
        t.start()
        time.sleep(0.4)
        status, data, headers = h.post(BUSY, {"url": h.url("storage.test", "clean.pdf")})
        t.join()
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(data)["reason"], "busy")
        self.assertIn("Retry-After", headers)
        self.assertEqual(results["first"][1]["reason"], "timeout")
        self.assertEqual(scan("clean.pdf", srv=BUSY)[1]["verdict"], "clean")

    def test_engine_not_ready_is_503(self):
        class Dead(h.server.Engine):
            def ping(self):
                return False
        dead = Dead("/nonexistent.sock")
        cfg = h.make_cfg(STORE, resolver, loopback_ok, ready_wait=0.5)
        srv = h.serve(cfg, dead)
        try:
            status, data, _ = h.post(srv, {"url": h.url("storage.test", "clean.pdf")})
            self.assertEqual(status, 503)
            self.assertEqual(json.loads(data)["reason"], "engine_not_ready")
        finally:
            srv.shutdown()


class LoggingTests(unittest.TestCase):
    def test_nothing_identifying_is_logged(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            for name in ("clean.pdf", "eicar.txt", "redirect", "missing", "nested.zip"):
                scan(name)
            scan("clean.pdf", host="other.test")
            h.post(SRV, {"url": h.url("storage.test", "clean.pdf")}, header="t=1,v1=" + "0" * 64)
            sig = h.sl.sign(h.SECRET.encode(), b"{}", time.time())
            h.post(SRV, None, raw=b"{}", header=sig)
        text = buf.getvalue()
        lines = [x for x in text.splitlines() if x]
        self.assertGreaterEqual(len(lines), 6)
        for line in lines:
            self.assertRegex(line, r"^scan verdict=[a-z]+ reason=[a-z_-]+ bytes=\d+ ms=\d+$")
        for secret in ("storage.test", "PATHSECRET", "QUERYSECRET", "bucket", h.PREFIX, h.SECRET, "v1=", "X-Scan"):
            self.assertNotIn(secret, text)


if __name__ == "__main__":
    unittest.main()
