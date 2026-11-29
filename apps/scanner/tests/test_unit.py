"""Unit tests for the pure functions. No Docker, no network: python3 -m unittest discover."""

import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "app"))
sys.path.insert(0, HERE)

import scanlib as sl  # noqa: E402
import testkit  # noqa: E402

SECRET = b"s" * 40
HOSTS = frozenset({"storage.example.test"})
PREFIXES = ("/storage/v1/object/sign/",)
GOOD = "https://storage.example.test/storage/v1/object/sign/bucket/file.pdf?token=abc"


class SignatureTests(unittest.TestCase):
    def test_roundtrip(self):
        h = sl.sign(SECRET, b'{"a":1}', 1000)
        self.assertTrue(sl.verify_signature(SECRET, h, b'{"a":1}', 1000))
        self.assertTrue(sl.verify_signature(SECRET, h, b'{"a":1}', 1060))
        self.assertTrue(sl.verify_signature(SECRET, h, b'{"a":1}', 940))

    def test_refusals(self):
        body = b"{}"
        good = sl.sign(SECRET, body, 1000)
        stamp, mac = good.split(",")
        cases = {
            "missing": None,
            "empty": "",
            "no_v1": "t=1000",
            "bad_prefix": "x=1000,v1=" + "0" * 64,
            "short_mac": "t=1000,v1=abcd",
            "non_hex": "t=1000,v1=" + "z" * 64,
            "trailing_newline": good + "\n",
            "extra": good + ",v2=1",
            "wrong_mac": "t=1000,v1=" + "0" * 64,
            "wrong_secret": sl.sign(b"x" * 40, body, 1000),
            "negative": "t=-5,v1=" + "0" * 64,
        }
        for name, header in cases.items():
            self.assertFalse(sl.verify_signature(SECRET, header, body, 1000), name)
        self.assertFalse(sl.verify_signature(SECRET, good, body, 1061), "stale")
        self.assertFalse(sl.verify_signature(SECRET, good, body, 939), "future")
        self.assertFalse(sl.verify_signature(SECRET, good, b'{"x":1}', 1000), "changed body")
        # the timestamp is part of what is signed
        self.assertFalse(sl.verify_signature(SECRET, "t=1001," + mac, body, 1001))

    def test_bytes_header_is_refused(self):
        self.assertFalse(sl.verify_signature(SECRET, b"t=1,v1=" + b"0" * 64, b"", 1))


class AddressTests(unittest.TestCase):
    def test_public(self):
        for a in ("8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"):
            self.assertTrue(sl.is_public_address(a), a)

    def test_not_public(self):
        for a in (
            "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1",
            "0.0.0.0", "224.0.0.1", "240.0.0.1", "255.255.255.255", "192.0.2.1",
            "::1", "::", "fe80::1", "fc00::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
            "::ffff:169.254.169.254", "64:ff9b::7f00:1", "2002:7f00:1::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2",
            "::127.0.0.1", "fe80::1%eth0", "not-an-ip", "",
            # S4 additions: site-local v6, the 6to4 relay anycast block, and the other
            # special-purpose blocks
            "fec0::1", "feff::1", "192.88.99.1", "192.0.0.9", "198.18.0.1", "198.51.100.7", "203.0.113.9",
            "100::1", "2001:db8::1", "3fff::1", "5f00::1", "64:ff9b:1::1", "::ffff:192.88.99.1",
        ):
            self.assertFalse(sl.is_public_address(a), a)

    def test_agrees_with_the_standard_library(self):
        # every address the standard library calls non-global is refused
        import ipaddress
        import random
        rnd = random.Random(6)
        for _ in range(20000):
            v4 = ipaddress.IPv4Address(rnd.getrandbits(32))
            v6 = ipaddress.IPv6Address(rnd.getrandbits(128))
            for ip in (v4, v6):
                if not ip.is_global:
                    self.assertFalse(sl.is_public_address(str(ip)), str(ip))


class VetUrlTests(unittest.TestCase):
    def vet(self, url):
        return sl.vet_url(url, HOSTS, PREFIXES)

    def test_good(self):
        host, target = self.vet(GOOD)
        self.assertEqual(host, "storage.example.test")
        self.assertEqual(target, "/storage/v1/object/sign/bucket/file.pdf?token=abc")
        self.assertEqual(self.vet(GOOD.replace("storage.example", "STORAGE.example"))[0], "storage.example.test")

    def test_refused(self):
        bad = [
            GOOD.replace("https", "http"),
            "ftp://storage.example.test/storage/v1/object/sign/x",
            "file:///etc/passwd",
            "//storage.example.test/storage/v1/object/sign/x",
            "https://other.example.test/storage/v1/object/sign/x",
            "https://evil.storage.example.test/storage/v1/object/sign/x",
            "https://storage.example.test.evil.test/storage/v1/object/sign/x",
            "https://storage.example.test./storage/v1/object/sign/x",
            "https://user@storage.example.test/storage/v1/object/sign/x",
            "https://storage.example.test@evil.test/storage/v1/object/sign/x",
            "https://user:pw@storage.example.test/storage/v1/object/sign/x",
            "https://storage.example.test:8443/storage/v1/object/sign/x",
            "https://storage.example.test:443/storage/v1/object/sign/x",
            "https://storage.example.test:/storage/v1/object/sign/x",
            "https://127.0.0.1/storage/v1/object/sign/x",
            "https://[::1]/storage/v1/object/sign/x",
            "https://2130706433/storage/v1/object/sign/x",
            "https://storage.example.test/other/path",
            "https://storage.example.test/",
            "https://storage.example.test",
            "https://storage.example.test/storage/v1/object/sign/../public/x",
            "https://storage.example.test/storage/v1/object/sign/%2e%2e/public/x",
            "https://storage.example.test/storage/v1/object/sign/a%2f..%2fb",
            "https://storage.example.test/storage/v1/object/sign/a\\b",
            "https://storage.example.test/storage/v1/object/sign/x#frag",
            "https://storage.example.test/storage/v1/object/sign/x y",
            "https://storage.example.test/storage/v1/object/sign/x\r\nHost: evil",
            GOOD + "a" * 3000,
            "", None, 5, ["x"],
            # S4 additions
            "https://storage.example.test/storage/v1/object/sign/x%252e%252e/y",
            "https://storage.example.test/storage/v1/object/sign/%25",
            "https://storage.example.test/storage/v1/object/sign/x;y=1",
            "https://storage.example.test/storage/v1/object/sign/x%3By",
            "https://storage.example.test/storage/v1/object/sign/x%5Cy",
            "https://storage.example.test/storage/v1/object/sign/x%00y",
            "https://storage.example.test/storage/v1/object/sign/x%zz",
            "https://storage.example.test/storage/v1/object/sign/x%",
            "https://storage.example.test/storage/v1/object/sign//x",
            "https://storage.example.test/storage/v1/object/sign/x/",
            "https://storage.example.test/storage/v1/object/sign/./x",
            "https://storage.example.test/storage/v1/object/sign/caf\u00e9",
            "https://storage.example.test/storage/v1/object/sign/x?\u00e9=1",
            "https://st\u043erage.example.test/storage/v1/object/sign/x",
            "https://storage.example.test%2e/storage/v1/object/sign/x",
            "https://storage%2eexample.test/storage/v1/object/sign/x",
        ]
        for url in bad:
            with self.assertRaises(sl.UrlRefused, msg=str(url)[:80]):
                self.vet(url)


class SettingsTests(unittest.TestCase):
    # Test values are generated so that no secret-looking literal sits in the repository.
    STRONG = "".join(chr(33 + (i * 11) % 94) for i in range(36))
    LETTERS = "".join(chr(97 + (i * 7) % 26) for i in range(26))

    def test_secret_accepted(self):
        self.assertIsNone(sl.check_secret(self.STRONG))
        self.assertIsNone(sl.check_secret(self.LETTERS + self.LETTERS[:8]))

    def test_secret_refused(self):
        tail = self.LETTERS
        for bad in (
            "", None, self.STRONG[:31], "k" * 48, "ab" * 24, "abcdefghi" * 6,   # short, too few distinct characters
            " " + self.STRONG, self.STRONG + "\n", self.STRONG + "\u00e9", self.STRONG[:20] + " " + self.STRONG[20:],
            "changeme-" + tail, "your-secret-here-" + tail, "PASSWORD-" + tail, "replace_with_" + tail,
            "xxxx-" + tail, "example-" + tail, "placeholder" + tail,
        ):
            self.assertIsNotNone(sl.check_secret(bad), repr(bad)[:40])

    def test_secret_message_never_echoes_the_value(self):
        for value in ("changeme-" + self.LETTERS, self.STRONG[:31], " " + self.STRONG):
            self.assertNotIn(value.strip(), sl.check_secret(value))

    def test_hosts(self):
        for good in ("abc.supabase.co", "storage.example.test", "a-b.c"):
            self.assertTrue(sl.check_host(good), good)
        for bad in ("", "Storage.example.test", "localhost", "127.0.0.1", "a..b", "-a.b", "a.b-", "a_b.c",
                    "*.example.test", "example.test.", "ex ample.test", "\u00e9.test", "a.b:443"):
            self.assertFalse(sl.check_host(bad), bad)

    def test_prefixes(self):
        for good in ("/storage/v1/object/sign/", "/a/b/"):
            self.assertTrue(sl.check_prefix(good), good)
        for bad in ("", "/", "//", "/storage/", "storage/v1/", "/storage/v1", "/a//b/", "/a/./b/", "/a/../b/",
                    "/a/%2e/b/", "/a;b/c/", "/a/b?/", "/a/b#/", "/a\\b/c/", "/a b/c/", "/caf\u00e9/x/"):
            self.assertFalse(sl.check_prefix(bad), bad)

    def test_lists(self):
        self.assertEqual(sl.split_list("a, b"), ("a", "b"))
        for bad in ("", " ", "a,", ",a", "a,,b", None):
            self.assertIsNone(sl.split_list(bad), bad)


class VerdictTests(unittest.TestCase):
    def v(self, text):
        return sl.map_clamd_reply(text)

    def test_clean_and_found(self):
        self.assertEqual(self.v("stream: OK\0").verdict, "clean")
        f = self.v("stream: Eicar-Test-Signature FOUND\0")
        self.assertEqual((f.verdict, f.signature, f.reason), ("found", "Eicar-Test-Signature", None))

    def test_limits_are_unscannable(self):
        cases = {
            "MaxRecursion": "limit_max_recursion",
            "MaxFiles": "limit_max_files",
            "MaxFileSize": "limit_max_file_size",
            "MaxScanSize": "limit_max_scan_size",
            "MaxScanTime": "limit_max_scan_time",
            "MaxEmbeddedPE": "limit_other",
        }
        for suffix, reason in cases.items():
            v = self.v("stream: Heuristics.Limits.Exceeded.%s FOUND" % suffix)
            self.assertEqual((v.verdict, v.signature, v.reason), ("unscannable", None, reason))

    def test_encrypted_is_unscannable(self):
        v = self.v("stream: Heuristics.Encrypted.Zip FOUND")
        self.assertEqual((v.verdict, v.reason), ("unscannable", "encrypted"))

    def test_other_heuristics_are_unscannable_with_their_name(self):
        for name in ("Heuristics.PDF.ObfuscatedNameObject", "Heuristics.Broken.Executable", "Heuristics.OLE2.ContainsMacros"):
            v = self.v("stream: %s FOUND" % name)
            self.assertEqual((v.verdict, v.signature, v.reason, v.heuristic), ("unscannable", None, "engine_heuristic", name))
        f = self.v("stream: Win.Test.Example FOUND")
        self.assertEqual((f.verdict, f.heuristic), ("found", None))

    def test_errors(self):
        self.assertEqual(self.v("INSTREAM size limit exceeded. ERROR").reason, "too_large")
        self.assertEqual(self.v("stream: Can't allocate memory ERROR").reason, "engine_error")
        self.assertEqual(self.v("").reason, "engine_error")
        self.assertEqual(self.v("garbage").verdict, "error")

    def test_signature_name_is_sanitised(self):
        v = self.v("stream: Bad name\x01<script> FOUND")
        self.assertEqual(v.verdict, "found")
        self.assertRegex(v.signature, r"^[A-Za-z0-9._!:+/-]+$")

    def test_vocabulary_is_fixed(self):
        import walker
        for r in ("too_large", "encrypted", "archive_member_too_large", "too_many_members", "engine_heuristic"):
            self.assertIn(r, sl.UNSCANNABLE_REASONS)
        for r in walker.REASONS:
            self.assertIn(r, sl.UNSCANNABLE_REASONS)
        self.assertEqual(len(set(sl.UNSCANNABLE_REASONS)), len(sl.UNSCANNABLE_REASONS))
        for r in ("fetch_failed", "fetch_status", "redirect", "timeout", "engine_not_ready", "engine_error"):
            self.assertIn(r, sl.ERROR_REASONS)


class ConfFileTests(unittest.TestCase):
    def test_sizes_and_conf(self):
        self.assertEqual(sl.parse_size("64M"), 64 * 1024 * 1024)
        self.assertEqual(sl.parse_size("10"), 10)
        self.assertEqual(sl.parse_size("2G"), 2 * 1024 ** 3)
        with self.assertRaises(ValueError):
            sl.parse_size("abc")
        conf = sl.parse_clamd_conf("# c\nMaxFiles 1000\n\nMaxFileSize 64M\n")
        self.assertEqual(conf, {"MaxFiles": "1000", "MaxFileSize": "64M"})

    def test_shipped_conf_is_consistent(self):
        with open(os.path.join(HERE, "..", "clamd.conf")) as f:
            conf = sl.parse_clamd_conf(f.read())
        self.assertEqual(conf["ConcurrentDatabaseReload"], "no")
        self.assertEqual(conf["AlertExceedsMax"], "yes")
        self.assertEqual(conf["SelfCheck"], "0")
        self.assertNotIn("TCPSocket", conf)
        self.assertEqual(sl.parse_size(conf["StreamMaxLength"]), 64 * 1024 * 1024)
        self.assertEqual(sl.parse_size(conf["MaxFileSize"]), 64 * 1024 * 1024)
        # S1: the engine's own time limit ends a scan well inside the service's 100 s deadline
        self.assertLessEqual(int(conf["MaxScanTime"]), 60000)
        # S8: a private temporary directory
        self.assertEqual(conf["TemporaryDirectory"], "/tmp/scanner")
        self.assertEqual(conf.get("LeaveTemporaryFiles", "no"), "no")
        # the normalisation limits are at least the largest object
        for key in ("MaxHTMLNormalize", "MaxHTMLNoTags", "MaxScriptNormalize", "MaxEmbeddedPE"):
            self.assertGreaterEqual(sl.parse_size(conf[key]), sl.parse_size(conf["StreamMaxLength"]), key)
        for key in ("AlertEncrypted", "AlertEncryptedArchive", "AlertEncryptedDoc", "ScanArchive", "ScanPDF", "ScanOLE2"):
            self.assertEqual(conf[key], "yes", key)


class LibraryHeaderTests(unittest.TestCase):
    def test_header(self):
        head = b"ClamAV-VDB:29 Nov 2026 08-33 +0000:28196:123:90:abc:sig:builder:1795000000" + b"\0" * 400
        h = sl.parse_cvd_header(head)
        self.assertEqual(h["version"], 28196)
        self.assertEqual(h["time"], datetime(2026, 11, 29, 8, 33, tzinfo=timezone.utc))

    def test_offset(self):
        head = b"ClamAV-VDB:29 Nov 2026 03-33 -0500:5:1:1:a:b:c:1"
        self.assertEqual(sl.parse_cvd_header(head)["time"], datetime(2026, 11, 29, 8, 33, tzinfo=timezone.utc))

    def test_bad(self):
        for bad in (b"", b"nope:1:2", b"ClamAV-VDB:yesterday:5:1"):
            with self.assertRaises(ValueError):
                sl.parse_cvd_header(bad)


class LibraryTests(unittest.TestCase):
    def write(self, d, name, stamp, version):
        head = ("ClamAV-VDB:%s:%d:1:90:abc:sig:builder:1" % (stamp, version)).encode().ljust(512, b"\0")
        with open(os.path.join(d, name), "wb") as f:
            f.write(head + b"x" * 100)

    def test_read_and_age(self):
        d = tempfile.mkdtemp()
        self.write(d, "main.cvd", "16 Sep 2021 08-32 -0400", 62)
        self.write(d, "daily.cld", "29 Nov 2026 08-33 +0000", 27900)
        self.write(d, "bytecode.cvd", "25 Feb 2025 05-38 -0500", 336)
        info = sl.read_library(d)
        self.assertEqual((info["main"], info["daily"], info["bytecode"]), (62, 27900, 336))
        self.assertEqual(info["date"], "2026-11-29T08:33:00Z")
        now = datetime(2026, 12, 4, 8, 33, tzinfo=timezone.utc).timestamp()
        self.assertAlmostEqual(sl.library_age_days(info, now), 5.0)

    def test_missing_file(self):
        d = tempfile.mkdtemp()
        self.write(d, "main.cvd", "16 Sep 2021 08-32 -0400", 62)
        with self.assertRaises(ValueError):
            sl.read_library(d)


class ServerPieces(unittest.TestCase):
    """The parts of the service that need no engine: the gate, the hand-over of a busy
    engine connection, the watchdog and the deadline guard."""

    @classmethod
    def setUpClass(cls):
        import server
        cls.server = server

    def test_temporary_directory_is_emptied_at_start(self):
        base = tempfile.mkdtemp()
        outside = os.path.join(base, "outside")
        os.mkdir(outside)
        open(os.path.join(outside, "keep"), "w").close()
        tmp = os.path.join(base, "scanner")
        os.mkdir(tmp)
        open(os.path.join(tmp, "clamav-left-behind.tmp"), "wb").write(b"x" * 1000)
        os.mkdir(os.path.join(tmp, "sub"))
        open(os.path.join(tmp, "sub", "part"), "w").close()
        os.symlink(outside, os.path.join(tmp, "link"))
        self.server.prepare_tmp(tmp)
        self.assertEqual(os.listdir(tmp), [])
        self.assertEqual(os.listdir(outside), ["keep"])     # a link is removed, never followed
        self.assertEqual(os.stat(tmp).st_mode & 0o777, 0o700)

    def test_gate(self):
        g = self.server.Gate(max_waiting=1)
        self.assertTrue(g.enter(0))
        t = time.monotonic()
        self.assertFalse(g.enter(0.2))          # waits, then gives up
        self.assertGreaterEqual(time.monotonic() - t, 0.19)
        g.leave()
        self.assertTrue(g.enter(0))
        g.leave()

    def pending(self, engine_side_reply=None, after=0.0):
        a, b = socket.socketpair()
        eng = self.server.Engine("/nonexistent")
        eng.opened()
        if engine_side_reply is not None:
            def reply():
                time.sleep(after)
                b.sendall(engine_side_reply)
                b.close()
            threading.Thread(target=reply, daemon=True).start()
        return eng, self.server.Pending(eng, a, time.monotonic()), b

    def test_drain_waits_for_the_engine(self):
        eng, p, _b = self.pending(b"stream: OK\0", after=0.3)
        called = []
        t = time.monotonic()
        p.drain(5.0, lambda: called.append(1))
        self.assertGreaterEqual(time.monotonic() - t, 0.28)
        self.assertEqual(called, [])
        self.assertEqual(eng.active, 0)

    def test_drain_past_the_limit_calls_the_overrun_handler(self):
        eng, p, b = self.pending()
        called = []
        t = time.monotonic()
        p.drain(0.3, lambda: called.append(1))
        self.assertEqual(called, [1])
        self.assertLess(time.monotonic() - t, 1.0)
        self.assertEqual(eng.active, 0)
        b.close()

    def test_watchdog(self):
        class Flaky(self.server.Engine):
            answers = [True, True] + [False] * 1000

            def ping(self):
                return self.answers.pop(0)

        sup = self.server.Supervisor(Flaky("/nonexistent"), interval=0.02, dead_after=0.2)
        stop = threading.Event()
        th = threading.Thread(target=sup.run, args=(stop,), daemon=True)
        th.start()
        self.assertTrue(sup.dead.wait(3))
        self.assertFalse(sup.engine.ready.is_set())
        stop.set()

    def test_watchdog_never_ready(self):
        class Never(self.server.Engine):
            def ping(self):
                return False

        sup = self.server.Supervisor(Never("/nonexistent"), interval=0.02, dead_after=10, start_limit=0.2)
        stop = threading.Event()
        threading.Thread(target=sup.run, args=(stop,), daemon=True).start()
        self.assertTrue(sup.dead.wait(3))
        stop.set()

    def test_guard_unblocks_a_read(self):
        a, b = socket.socketpair()
        g = self.server.Guard(time.monotonic() + 0.3)
        g.watch(a)
        t = time.monotonic()
        a.settimeout(5)
        self.assertEqual(a.recv(10), b"")
        self.assertTrue(g.fired)
        self.assertLess(time.monotonic() - t, 1.5)
        g.cancel()
        a.close()
        b.close()

    def test_maxscantime_must_fit_inside_the_deadline(self):
        d = tempfile.mkdtemp()
        conf = os.path.join(d, "clamd.conf")
        with open(os.path.join(HERE, "..", "clamd.conf")) as f:
            text = f.read()
        with open(conf, "w") as f:
            f.write(text.replace("MaxScanTime 60000", "MaxScanTime 95000"))
        cfg = self.server.Config(secret=b"x", allowed_hosts=frozenset(), prefixes=(), clamd_conf=conf, db_dir=d)
        with self.assertRaises(self.server.ConfigError):
            self.server.load_derived(cfg)
        with open(conf, "w") as f:
            f.write(text)
        self.server.load_derived(cfg)
        self.assertEqual(cfg.engine_scan_limit, 60.0)
        self.assertEqual((cfg.max_member, cfg.max_files, cfg.max_recursion), (64 * 1024 * 1024, 1000, 8))
        self.assertIsNone(cfg.db_info)
        self.assertTrue(cfg.library_stale(), "no readable library counts as stale")


class EicarKitTests(unittest.TestCase):
    def test_built_at_run_time(self):
        data = testkit.eicar()
        self.assertEqual(len(data), 68)
        # no source file of the repository holds the whole string
        for name in os.listdir(HERE):
            if name.endswith(".py"):
                with open(os.path.join(HERE, name), "rb") as f:
                    self.assertNotIn(data, f.read(), name)


if __name__ == "__main__":
    unittest.main()
