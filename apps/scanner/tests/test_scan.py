"""Integration tests against a real clamd, run inside the test image (see scripts/test.sh).

The test image (only) carries one harmless signature for testkit.MARKER, so a test
can show whether the engine read a given part of a file. The standard antivirus
test string is built at run time.
"""

import base64
import contextlib
import http.client
import io
import json
import os
import socket
import stat
import struct
import sys
import tempfile
import threading
import time
import unittest
import zipfile
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import harness as h  # noqa: E402
import testkit as tk  # noqa: E402

MIB = 1024 * 1024
LOG_LINE = r"^scan verdict=[a-z]+ reason=[a-z_-]+ bytes=\d+ ms=\d+$"
MARKER_SIG = tk.MARKER_SIGNATURE + ".UNOFFICIAL"   # the engine's suffix for a signature outside the official library
STORE = None
CLAMD = None
SRV = None       # loopback allowed (the fake storage lives there)
REAL = None      # the real address policy
BUSY = None
QUICK = None     # a 1 s request deadline, for the raw-socket tests
ENGINE = None
TMP = None
CLEAN_PDF = None
PROBES = 0       # how many probe files the store holds
HIDING_PLACES = ("prefix", "gap", "before_cd", "local_extra", "central_extra", "entry_comment",
                 "archive_comment", "suffix")


def loopback_ok(addr):
    return addr == "127.0.0.1"


def resolver(host):
    return {
        "storage.test": ["127.0.0.1"],
        "wrongname.test": ["127.0.0.1"],
        "private.test": ["10.0.0.5"],
    }[host]


def setUpModule():
    global STORE, CLAMD, SRV, REAL, BUSY, QUICK, ENGINE, TMP, CLEAN_PDF, PROBES
    TMP = tempfile.mkdtemp()
    STORE = h.Storage(TMP)
    CLAMD, ENGINE = h.start_engine()
    SRV = h.serve(h.make_cfg(STORE, resolver, loopback_ok), ENGINE)
    REAL = h.serve(h.make_cfg(STORE, resolver), ENGINE)
    BUSY = h.serve(h.make_cfg(STORE, resolver, loopback_ok, max_waiting=0), ENGINE)
    QUICK = h.serve(h.make_cfg(STORE, resolver, loopback_ok, request_read_timeout=1.0, max_connections=4), ENGINE)
    put = STORE.put
    CLEAN_PDF = tk.pdf_with_stream(b"BT (harmless text line.) Tj ET\n" * 400)
    put("clean.pdf", CLEAN_PDF)
    put("doc.docx", tk.docx_like())
    put("eicar.txt", tk.eicar())
    put("eicar.zip", tk.make_zip([("a.txt", tk.eicar())]))
    put("eicar_nested.zip", tk.nested_zip(3, inner=tk.eicar()))
    put("eicar_after_big.zip", tk.make_zip([("big.bin", b"\0" * (64 * MIB + 1)), ("e.txt", tk.eicar())]))
    put("nested.zip", tk.nested_zip(12))
    put("bigmember.zip", tk.zip_with_declared_member(70 * MIB))
    put("encrypted.zip", tk.encrypted_flag_zip())
    put("zipcrypto.zip", tk.zipcrypto_zip([("a.txt", b"harmless text " * 20)], b"pw"))
    put("zip64.zip", tk.zip64_zip())
    put("manyfiles.zip", tk.many_members_zip(1200))
    put("broken.zip", b"PK\x03\x04" + b"\0" * 40)
    put("two_mib.txt", base64.b64encode(os.urandom(3 * MIB // 2)))
    put("exact.txt", base64.b64encode(os.urandom(48 * MIB)))      # 64 MiB of plain text, fresh each run
    put("marker.txt", b"plain text around " + tk.MARKER + b" the marker\n")
    put("marker.zip", tk.make_zip([("m.txt", tk.MARKER)]))
    put("marker_nested.zip", tk.nested_zip(3, inner=tk.MARKER))
    put("marker.doc", tk.doc_with_package(tk.make_zip([("m.txt", tk.MARKER)])))
    put("marker.pdf", tk.pdf_with_stream(tk.MARKER))
    put("marker_zip.pdf", tk.pdf_with_stream(tk.make_zip([("m.txt", tk.MARKER)])))
    put("enc_ooxml.docx", tk.ooxml_encrypted())
    put("enc.doc", tk.doc_encrypted())
    put("enc.xls", tk.xls_encrypted())
    put("enc.ppt", tk.ppt_encrypted())
    put("enc.pdf", tk.encrypted_pdf())
    put("plain.doc", tk.doc_plain())
    put("streams1200.pdf", tk.pdf_many_streams(1200))
    # parts over the engine's per-file limit
    put("ole2_split.doc", tk.ole2_split_marker())
    put("ole2_split_65m.doc", tk.ole2_split_marker(65 * MIB))
    put("ole2_split_300m.doc", tk.ole2_split_marker(300 * MIB))
    put("pdf_big_stream.pdf", tk.pdf_with_stream(tk.big_tail(64 * MIB)))
    put("zip_big_member.zip", tk.make_zip([("big.bin", tk.big_tail(64 * MIB))]))
    for name, data in tk.container_samples().items():
        put("c_" + name, data)
    big = tk.big_tail(64 * MIB)   # over the engine's per-file limit
    for name, data in tk.review_shapes(big).items():
        put("shape_" + name, data)
    del big
    for name, data in tk.review_shapes(tk.big_tail(1000)).items():
        put("small_" + name, data)
    # the second review's probe files, at the real limits, and their controls
    big_zip = tk.make_zip([("big.bin", tk.big_tail(64 * MIB + 1024))])
    PROBES = 0
    for name, data in tk.probe_files(big_zip, tk.ole2_split_marker(300 * MIB)).items():
        put("probe_" + name.replace("/", "_"), data)
        PROBES += 1
    for name, data in tk.probe_controls().items():
        put("control_" + name, data)
    # the third review's probe files, at the real limits
    for name, (data, _reason) in tk.third_review_probes(big_zip, tk.ole2_split_marker(300 * MIB)).items():
        put("third_" + name.replace("/", "_"), data)
    put("heuristic.pdf", tk.pdf_page(tk.stream_obj(b"<< /Filter /Fl#61teDecode /Length LEN >>",
                                                   zlib.compress(b"BT (hello) Tj ET"))))
    # bytes hidden outside a package's structures: the marker itself, and a deflated zip holding it
    parts = [("[Content_Types].xml", b"<Types/>"), ("word/document.xml", b"<w:document/>" * 20)]
    hidden = {"marker": tk.MARKER, "zip": tk.make_zip([("m.txt", tk.MARKER * 3)])}
    put("package_plain.docx", tk.raw_package(parts))
    for what, payload in hidden.items():
        for place in HIDING_PLACES:
            put("hidden_%s_%s.docx" % (what, place), tk.raw_package(parts, **{place: payload}))
    # ordinary files of each kind on the allow-list
    for name, data in (("a.jpg", tk.JPEG_8x8), ("a.png", tk.png_image(32, 32)), ("a.gif", tk.gif_image()),
                       ("a.webp", tk.WEBP_8x8), ("a.mp4", tk.iso_media()), ("a.heic", tk.heif_image()),
                       ("folders.docx", tk.folder_docx()), ("theme.doc", tk.doc_with_theme()),
                       ("theme.ppt", tk.ppt_with_theme()), ("a.csv", b"sku,qty\nA-1,4\nA-2,9\n"),
                       ("pdf_streams.pdf", tk.pdf_with_stream(b"BT (x) Tj ET " * 50, ("ASCII85Decode", "FlateDecode"))),
                       ("motion_photo.jpg", tk.motion_photo(tk.iso_media())),
                       ("samsung_trailer.jpg", tk.JPEG_8x8 + tk.sef_trailer([(0x0A01, b"Image_UTC_Data", b"1700000000000"),
                                                                             (0x0A30, b"MotionPhoto_Data", tk.iso_media())])),
                       ("private_chunk.webp", tk.webp_with_chunks([(b"PSAI", b"x" * 78)])),
                       ("data_in_text.docx", tk.make_zip([("[Content_Types].xml", b'<?xml version="1.0"?><Types/>'),
                                                          ("word/document.xml", b"<w:document><w:t>Data: 42. Metadata: none."
                                                           b"</w:t></w:document>")])),
                       ("upstream_title.pdf", tk.pdf_document([b"<< /Type /Catalog /Pages 2 0 R >>",
                                                               b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
                                                               b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>",
                                                               b"<< /Title (Upstream/downstream report) >>"])),
                       ("picture.pdf", tk.pdf_picture_page(tk.stream_obj(
                           b"<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray "
                           b"/Filter /FlateDecode /Length LEN >>", zlib.compress(b"\x7f"))))):
        put("kind_" + name, data)


def tearDownModule():
    for s in (SRV, REAL, BUSY, QUICK):
        s.shutdown()
    STORE.stop()
    CLAMD.terminate()
    CLAMD.wait(10)


def scan(name, host="storage.test", srv=None, **extra):
    payload = {"url": h.url(host, name)}
    payload.update(extra)
    status, data, _ = h.post(srv or SRV, payload)
    return status, json.loads(data)


def engine_scans():
    """How many scans clamd is running now, from its STATS answer (one line per busy thread)."""
    out = ENGINE.command(b"STATS", 5.0)
    if "QUEUE: 0 items" not in out:
        return 99
    return sum(1 for line in out.splitlines() if line.strip().startswith(("INSTREAM", "SCAN", "CONTSCAN", "MULTISCAN")))


def engine_idle(limit=120):
    """Wait until clamd runs no scan."""
    end = time.time() + limit
    while time.time() < end:
        try:
            if engine_scans() == 0:
                return True
        except OSError:
            pass
        time.sleep(0.5)
    return False


class AuthTests(unittest.TestCase):
    def assert_refused(self, status, data):
        self.assertEqual(status, 404)
        self.assertEqual(data, b"")

    def test_refusals_are_identical(self):
        payload = {"url": h.url("storage.test", "clean.pdf")}
        now = time.time()
        results = {
            "no header": h.post(SRV, payload, header=None),
            "empty header": h.post(SRV, payload, header=""),
            "bad format": h.post(SRV, payload, header="Bearer abc"),
            "stale": h.post(SRV, payload, stamp=now - 120),
            "future": h.post(SRV, payload, stamp=now + 120),
            "wrong secret": h.post(SRV, payload, secret=h.SECRET[::-1]),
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

    def test_oversize_and_malformed_bodies_are_refused_the_same(self):
        status, data, _ = h.post(SRV, None, raw=b"x" * 5000)
        self.assert_refused(status, data)

    def test_unauthenticated_get_and_other_methods(self):
        for method, path in (("GET", "/scan"), ("GET", "/"), ("PUT", "/scan"), ("DELETE", "/scan"),
                             ("GET", "/healthz/x"), ("BREW", "/scan")):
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
        for raw in (b'"a string"', b"[1]", b"5"):
            status, data, _ = h.post(SRV, None, raw=raw)
            self.assertEqual(status, 400, raw)


def dribble(srv, first, byte=b"a", every=0.2, limit=8.0, linger_reset=False):
    """Send `first`, then one `byte` every `every` seconds (None: nothing more) until the
    server closes. Returns (bytes received, seconds until the close or None)."""
    s = socket.create_connection(("127.0.0.1", srv.server_address[1]), timeout=5)
    try:
        s.sendall(first)
        t = time.monotonic()
        s.settimeout(every)
        got = b""
        while time.monotonic() - t < limit:
            try:
                d = s.recv(65536)
                if not d:
                    return got, time.monotonic() - t
                got += d
            except socket.timeout:
                if byte:
                    try:
                        s.sendall(byte)
                    except OSError:
                        return got, time.monotonic() - t
            except OSError:
                return got, time.monotonic() - t
        return got, None
    finally:
        s.close()


class RequestDeadlineTests(unittest.TestCase):
    """S3 and S2: one short deadline for the whole request before the caller check, a cap
    on connections, and nothing logged but the fixed line."""

    def run_quietly(self, fn):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            fn()
        text = buf.getvalue()
        self.assertNotIn("Traceback", text)
        for line in (x for x in text.splitlines() if x):
            self.assertRegex(line, LOG_LINE)
        return text

    def test_slow_and_broken_requests(self):
        results = {}

        def go():
            results["slow headers"] = dribble(QUICK, b"POST /scan HTTP/1.1\r\nX-A: ")
            results["slow body"] = dribble(QUICK, b"POST /scan HTTP/1.1\r\nContent-Length: 1000\r\n\r\n{")
            results["no body"] = dribble(QUICK, b"POST /scan HTTP/1.1\r\nContent-Length: 100\r\n\r\n", byte=None)
            results["nothing"] = dribble(QUICK, b"", byte=None)
            results["oversized"] = dribble(QUICK, b"POST /scan HTTP/1.1\r\nContent-Length: 100000\r\n\r\n", byte=None)
            results["chunked"] = dribble(QUICK, b"POST /scan HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n", byte=None)
            results["huge header"] = dribble(QUICK, b"POST /scan HTTP/1.1\r\nX-A: " + b"a" * 70000 + b"\r\n\r\n",
                                             byte=None)
            for _ in range(5):  # reset in the middle of a request
                s = socket.create_connection(("127.0.0.1", QUICK.server_address[1]))
                s.sendall(b"POST /scan HTTP/1.1\r\nContent-Length: 50\r\n\r\n{\"url\"")
                s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                s.close()
            time.sleep(0.3)
            results["after"] = scan("clean.pdf", srv=QUICK)

        self.run_quietly(go)
        for name in ("slow headers", "slow body", "no body", "nothing"):
            got, secs = results[name]
            self.assertEqual(got, b"", name)
            self.assertIsNotNone(secs, name + " was never closed")
            self.assertLess(secs, 2.5, name)
            self.assertGreater(secs, 0.8, name)
        for name in ("oversized", "chunked"):
            got, secs = results[name]
            self.assertTrue(got.startswith(b"HTTP/1.0 404"), (name, got[:40]))
            self.assertIsNotNone(secs, name)
            self.assertLess(secs, 1.5, name)
        # the server stops reading a header line over its limit; the unread rest may reset the connection
        got, secs = results["huge header"]
        self.assertTrue(got == b"" or got.startswith(b"HTTP/1.0 404"), got[:40])
        self.assertIsNotNone(secs)
        self.assertLess(secs, 1.5)
        self.assertEqual(results["after"][1]["verdict"], "clean")

    def test_connection_cap(self):
        socks = []
        try:
            before = threading.active_count()
            for _ in range(40):
                s = socket.create_connection(("127.0.0.1", QUICK.server_address[1]), timeout=5)
                s.sendall(b"POST /scan HTTP/1.1\r\nX-A: ")
                socks.append(s)
            time.sleep(0.3)
            grown = threading.active_count() - before
            self.assertLessEqual(grown, 2 * 4 + 2, "threads grew past the connection cap")
            closed = 0
            for s in socks:
                s.settimeout(0.05)
                try:
                    if s.recv(10) == b"":
                        closed += 1
                except socket.timeout:
                    pass
                except OSError:
                    closed += 1
            self.assertGreaterEqual(closed, 36, "connections over the cap must be closed at once")
            time.sleep(1.5)
            self.assertLessEqual(threading.active_count(), before + 1)
        finally:
            for s in socks:
                s.close()
        self.assertEqual(scan("clean.pdf", srv=QUICK)[1]["verdict"], "clean")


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
            "https://storage.test" + h.PREFIX + "x%252e%252e/y",
            "https://storage.test" + h.PREFIX + "x;y",
            "https://storage.test" + h.PREFIX + "caf\u00e9",
        ):
            self.refused(bad)
        self.assertEqual(len(STORE.requests), before, "a refused URL must not be fetched")

    def test_private_resolution_is_refused(self):
        self.refused(h.url("private.test", "clean.pdf"), srv=SRV)

    def test_real_policy_refuses_loopback_and_mixed(self):
        self.refused(h.url("storage.test", "clean.pdf"), srv=REAL)
        for addrs in (["10.0.0.5"], ["::ffff:10.0.0.5"], ["8.8.8.8", "169.254.169.254"], ["fec0::1"],
                      ["192.88.99.1"], []):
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

    def test_silent_server_times_out_in_the_handshake(self):
        lsock = socket.socket()
        lsock.bind(("127.0.0.1", 0))
        lsock.listen(5)
        try:
            cfg = h.make_cfg(STORE, resolver, loopback_ok, port=lsock.getsockname()[1])
            srv = h.serve(cfg, ENGINE)
            try:
                t = time.time()
                status, out = scan("clean.pdf", srv=srv)
                self.assertEqual((out["verdict"], out["reason"]), ("error", "timeout"))
                self.assertLess(time.time() - t, 3.0)
            finally:
                srv.shutdown()
        finally:
            lsock.close()

    def test_truncated_body(self):
        status, out = scan("truncated")
        self.assertEqual((out["verdict"], out["reason"]), ("error", "fetch_failed"))

    def test_total_deadline(self):
        cfg = h.make_cfg(STORE, resolver, loopback_ok, total_timeout=2.0)
        srv = h.serve(cfg, ENGINE)
        try:
            for name in ("drip", "headdrip"):
                t = time.time()
                status, out = scan(name, srv=srv)
                self.assertEqual((out["verdict"], out["reason"]), ("error", "timeout"), name)
                self.assertLess(time.time() - t, 3.5, name)
        finally:
            srv.shutdown()

    def test_body_over_max_bytes(self):
        status, out = scan("two_mib.txt", max_bytes=MIB)
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "too_large"))
        status, out = scan("two_mib.txt", max_bytes=3 * MIB)
        self.assertEqual(out["verdict"], "clean")
        self.assertEqual(out["bytes"], 2 * MIB)

    def test_stream_over_ceiling(self):
        status, out = scan("unbounded")
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "too_large"))
        self.assertLessEqual(out["bytes"], 64 * MIB + 65536)

    def test_exactly_the_ceiling_is_scanned(self):
        status, out = scan("exact.txt")
        self.assertEqual(out["verdict"], "clean", out)
        self.assertEqual(out["bytes"], 64 * MIB)


class VerdictTests(unittest.TestCase):
    def verdict(self, name):
        return scan(name)[1]

    def assert_found(self, name, signature):
        out = self.verdict(name)
        self.assertEqual((out["verdict"], out.get("signature")), ("found", signature), (name, out))
        self.assertNotIn("reason", out)

    def assert_unscannable(self, name, *reasons):
        out = self.verdict(name)
        self.assertEqual(out["verdict"], "unscannable", (name, out))
        if reasons:
            self.assertIn(out["reason"], reasons, name)
        return out

    def test_clean_answer_shape(self):
        out = self.verdict("clean.pdf")
        self.assertEqual(out["verdict"], "clean")
        self.assertNotIn("signature", out)
        self.assertEqual(out["bytes"], len(CLEAN_PDF))
        self.assertIsInstance(out["ms"], int)
        self.assertTrue(out["engine"].startswith("ClamAV "))
        self.assertEqual(set(out["db"]), {"main", "daily", "bytecode", "date", "age_days"})
        self.assertLess(out["db"]["age_days"], 5)

    def test_docx_like_is_clean(self):
        self.assertEqual(self.verdict("doc.docx")["verdict"], "clean")
        self.assertEqual(self.verdict("plain.doc")["verdict"], "clean")

    def test_eicar_found(self):
        for name in ("eicar.txt", "eicar.zip", "eicar_nested.zip"):
            self.assert_found(name, "Eicar-Test-Signature")

    def test_eicar_after_a_too_large_member_is_never_clean(self):
        out = self.verdict("eicar_after_big.zip")
        self.assertIn(out["verdict"], ("found", "unscannable"), out)

    def test_marker_signature_works_in_each_carrier(self):
        # controls: the test signature is seen wherever the engine reads the bytes
        for name in ("marker.txt", "marker.zip", "marker_nested.zip", "marker.doc", "marker.pdf", "marker_zip.pdf"):
            self.assert_found(name, MARKER_SIG)

    def test_review_shapes_are_never_clean(self):
        seen = {}
        for name in tk.review_shapes(b"x"):
            out = self.verdict("shape_" + name)
            seen[name] = (out["verdict"], out.get("reason") or out.get("signature"))
            self.assertIn(out["verdict"], ("found", "unscannable"), (name, out))
        sys.stderr.write("\n  review shapes, real limits: %s\n" % json.dumps(seen, sort_keys=True))

    def test_review_shapes_with_a_small_member(self):
        # found always wins; otherwise the shape alone decides
        seen = {}
        for name in tk.review_shapes(b"x"):
            out = self.verdict("small_" + name)
            seen[name] = (out["verdict"], out.get("reason") or out.get("signature"))
            if name in ("zip_in_zip", "docx_embedded_zip"):
                self.assertEqual((out["verdict"], out.get("signature")), ("found", MARKER_SIG), name)
            else:
                self.assertIn(out["verdict"], ("found", "unscannable"), (name, out))
        sys.stderr.write("\n  review shapes, small member: %s\n" % json.dumps(seen, sort_keys=True))

    def test_parts_over_the_engine_limit(self):
        """Parts over the engine's per-file limit are never answered clean (the engine's own
        answer is printed beside the service's)."""
        self.assert_found("ole2_split.doc", MARKER_SIG)   # control: the engine reads the stream
        seen = {}
        for name in ("ole2_split_65m.doc", "ole2_split_300m.doc", "pdf_big_stream.pdf", "zip_big_member.zip"):
            engine_alone = ENGINE.instream(bytes(STORE.objects[name]), time.monotonic() + 90).strip("\0 ")
            out = self.verdict(name)
            seen[name] = {"engine alone": engine_alone, "service": [out["verdict"], out.get("reason")]}
            self.assertIn(out["verdict"], ("found", "unscannable"), (name, out))
        sys.stderr.write("\n  parts over the limit: %s\n" % json.dumps(seen, sort_keys=True))

    def test_nested_archive_limit(self):
        self.assert_unscannable("nested.zip", "limit_max_recursion", "archive_too_deep", "type_not_supported")

    def test_member_too_large(self):
        self.assert_unscannable("bigmember.zip", "limit_max_file_size", "archive_member_too_large", "type_not_supported")

    def test_encrypted(self):
        for name in ("enc_ooxml.docx", "enc.doc", "enc.xls", "enc.ppt", "enc.pdf"):
            self.assert_unscannable(name, "encrypted")
        for name in ("encrypted.zip", "zipcrypto.zip"):   # a bare zip is not on the list either
            self.assert_unscannable(name, "encrypted", "type_not_supported")

    def test_zip64(self):
        self.assert_unscannable("zip64.zip", "archive_format_not_supported", "type_not_supported")

    def test_too_many_members(self):
        self.assert_unscannable("manyfiles.zip", "too_many_members", "limit_max_files", "type_not_supported")

    def test_probe_files_are_never_clean(self):
        """The second review's probe files with a part past the engine's limit (the engine
        alone answers OK for most of them)."""
        seen = {}
        for name in sorted(STORE.objects):
            if not name.startswith("probe_"):
                continue
            out = self.verdict(name)
            seen[name[6:]] = "%s/%s" % (out["verdict"], out.get("reason") or out.get("signature"))
            self.assertIn(out["verdict"], ("found", "unscannable"), (name, out))
        self.assertEqual(len(seen), PROBES)
        self.assertGreaterEqual(PROBES, 39)
        sys.stderr.write("\n  probe files, real limits: %s\n" % json.dumps(seen, sort_keys=True))

    def test_probe_controls(self):
        # the marker itself in each layer: never clean; where the engine reads the layer, found
        seen = {}
        for name in sorted(STORE.objects):
            if not name.startswith("control_"):
                continue
            out = self.verdict(name)
            seen[name[8:]] = "%s/%s" % (out["verdict"], out.get("reason") or out.get("signature"))
            self.assertIn(out["verdict"], ("found", "unscannable"), (name, out))
        for name in ("pdf_string_in_dict", "pdf_name_in_dict", "pdf_comment_in_dict", "pdf_long_dict", "html_style"):
            self.assertEqual(seen[name], "found/" + MARKER_SIG, name)
        sys.stderr.write("\n  probe controls: %s\n" % json.dumps(seen, sort_keys=True))

    def test_third_review_probe_files_are_never_clean(self):
        """The third review's four families at the real limits: never clean; where the engine reads
        the layer (the marker and the small zip in the first two families), found."""
        seen = {}
        for name in sorted(STORE.objects):
            if not name.startswith("third_"):
                continue
            out = self.verdict(name)
            seen[name[6:]] = "%s/%s" % (out["verdict"], out.get("reason") or out.get("signature"))
            self.assertIn(out["verdict"], ("found", "unscannable"), (name, out))
        self.assertEqual(len(seen), 37)
        for family in ("pdf_word_stream_flate", "iso_page", "heif_page", "iso_page_then_binary", "package_part_iso_page",
                       "doc_stream_iso_page"):
            for tag in ("ctrl", "zipctrl"):
                self.assertEqual(seen[family + "_" + tag], "found/" + MARKER_SIG, (family, tag))
        self.assertEqual(seen["pdf_word_stream_raw_ctrl_ole"], "found/" + MARKER_SIG)
        sys.stderr.write("\n  third review probe files, real limits: %s\n" % json.dumps(seen, sort_keys=True))

    def test_package_bytes_are_accounted_for(self):
        # auto-review finding: bytes outside a package's structures are never clean
        self.assertEqual(self.verdict("package_plain.docx")["verdict"], "clean")
        seen = {}
        for what in ("marker", "zip"):
            for place in HIDING_PLACES:
                out = self.verdict("hidden_%s_%s.docx" % (what, place))
                seen["%s_%s" % (what, place)] = "%s/%s" % (out["verdict"], out.get("reason") or out.get("signature"))
                self.assertIn(out["verdict"], ("found", "unscannable"), (what, place, out))
        sys.stderr.write("\n  hidden in a package: %s\n" % json.dumps(seen, sort_keys=True))

    def test_heuristic_alerts_are_their_own_reason(self):
        out = self.verdict("heuristic.pdf")
        self.assertEqual((out["verdict"], out["reason"]), ("unscannable", "engine_heuristic"), out)
        self.assertTrue(out["heuristic"].startswith("Heuristics."), out)
        self.assertNotIn("signature", out)

    def test_ordinary_files_of_each_kind_are_clean(self):
        for name in sorted(STORE.objects):
            if name.startswith("kind_"):
                out = self.verdict(name)
                self.assertEqual(out["verdict"], "clean", (name, out))

    def test_pdf_with_many_streams(self):
        out = self.assert_unscannable("streams1200.pdf", "too_many_members", "limit_max_files")
        sys.stderr.write("\n  pdf with 1200 streams: %s\n" % out["reason"])

    def test_broken_zip(self):
        self.assert_unscannable("broken.zip", "archive_unreadable")

    def test_other_containers(self):
        seen = {}
        for name in tk.container_samples():
            out = self.verdict("c_" + name)
            seen[name] = out.get("reason") or out.get("signature")
            self.assertEqual(out["verdict"], "unscannable", (name, out))
        sys.stderr.write("\n  containers: %s\n" % json.dumps(seen, sort_keys=True))

    def test_temporary_directory_is_private_and_emptied(self):
        self.verdict("marker.zip")
        st = os.stat(h.TMP_DIR)
        self.assertEqual(stat.S_IMODE(st.st_mode), 0o700)
        self.assertEqual(st.st_uid, os.getuid())
        self.assertEqual(os.listdir(h.TMP_DIR), [])

    def test_library_is_read_only(self):
        self.assertFalse(os.access("/var/lib/clamav", os.W_OK))
        with self.assertRaises(PermissionError):
            open("/var/lib/clamav/new.ndb", "w")
        for name in os.listdir("/var/lib/clamav"):
            st = os.stat(os.path.join("/var/lib/clamav", name))
            self.assertEqual(st.st_uid, 0, name)
            self.assertFalse(st.st_mode & 0o022, name)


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

    def test_engine_is_never_shared_after_a_timeout(self):
        """S1: the service gives up at its deadline, but the next scan waits for the engine."""
        self.assertTrue(engine_idle())
        cfg = h.make_cfg(STORE, resolver, loopback_ok, total_timeout=3.0, read_timeout=30.0)
        srv = h.serve(cfg, ENGINE)
        ENGINE.max_active = ENGINE.active
        STORE.put("slowscan.zip", tk.stored_zip_of_size(64 * MIB))   # fresh bytes: the engine caches clean results
        try:
            t = time.time()
            first = scan("slowscan.zip", srv=srv)[1]
            given_up = time.time() - t
            self.assertEqual((first["verdict"], first["reason"]), ("error", "timeout"))
            self.assertLess(given_up, 4.5)
            busy_seen = False
            answers = []
            for _ in range(3):
                status, data, _ = h.post(srv, {"url": h.url("storage.test", "slowscan.zip")})
                answers.append((status, json.loads(data).get("reason")))
                busy_seen |= status == 503
            self.assertTrue(engine_idle())
            later = scan("clean.pdf", srv=srv)[1]
            self.assertEqual(later["verdict"], "clean")
            self.assertEqual(ENGINE.max_active, 1, "two scans shared the engine")
            sys.stderr.write("\n  overlap: first gave up after %.1fs; next answers %s; max active %d\n"
                             % (given_up, answers, ENGINE.max_active))
        finally:
            srv.shutdown()
            engine_idle()

    def test_overrun_stops_the_service(self):
        """S1: an engine that does not finish within its own limit plus a grace ends the process."""
        self.assertTrue(engine_idle())
        called = threading.Event()
        cfg = h.make_cfg(STORE, resolver, loopback_ok, total_timeout=2.0, read_timeout=30.0,
                         engine_scan_limit=1.0, overrun_grace=0.5, on_overrun=called.set)
        srv = h.serve(cfg, ENGINE)
        STORE.put("slowscan2.zip", tk.stored_zip_of_size(64 * MIB))   # fresh bytes, as above
        try:
            out = scan("slowscan2.zip", srv=srv)[1]
            self.assertEqual((out["verdict"], out.get("reason")), ("error", "timeout"), out)
            self.assertTrue(called.wait(10), "the overrun handler was not called")
            status, data, _ = h.post(srv, {"url": h.url("storage.test", "clean.pdf")})
            self.assertEqual(status, 200, "the gate is released after an overrun")
        finally:
            srv.shutdown()
            self.assertTrue(engine_idle())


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
            self.assertRegex(line, LOG_LINE)
        for secret in ("storage.test", "PATHSECRET", "QUERYSECRET", "bucket", h.PREFIX, h.SECRET, "v1=", "X-Scan"):
            self.assertNotIn(secret, text)


if __name__ == "__main__":
    unittest.main()
