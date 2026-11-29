"""Unit tests for the pure functions. No Docker, no network: python3 -m unittest discover."""

import io
import os
import struct
import sys
import unittest
import zipfile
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
        ):
            self.assertFalse(sl.is_public_address(a), a)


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
        ]
        for url in bad:
            with self.assertRaises(sl.UrlRefused, msg=str(url)[:80]):
                self.vet(url)


class ZipTests(unittest.TestCase):
    MEMBER = 20000
    FILES = 5

    def inspect(self, data):
        return sl.inspect_zip(data, self.MEMBER, self.FILES)

    def test_clean_docx_like(self):
        self.assertIsNone(self.inspect(testkit.docx_like()))
        self.assertIsNone(self.inspect(bytearray(testkit.docx_like())))

    def test_empty_zip(self):
        self.assertIsNone(self.inspect(zipfile_bytes([])))

    def test_member_too_large(self):
        self.assertEqual(self.inspect(testkit.zip_with_declared_member(50000)), "archive_member_too_large")
        self.assertIsNone(self.inspect(testkit.zip_with_declared_member(20000)))

    def test_too_many_members(self):
        self.assertEqual(self.inspect(testkit.many_members_zip(6)), "too_many_members")
        self.assertIsNone(self.inspect(testkit.many_members_zip(5)))

    def test_encrypted_flag(self):
        self.assertEqual(self.inspect(testkit.encrypted_flag_zip()), "encrypted")

    def test_zip_comment_and_prefix(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("a.txt", b"x")
            z.comment = b"c" * 300
        self.assertIsNone(self.inspect(buf.getvalue()))

    def test_zip64_sizes(self):
        data = zip64_member_zip(10 * 1024 ** 3)
        self.assertEqual(self.inspect(data), "archive_member_too_large")
        self.assertIsNone(sl.inspect_zip(zip64_member_zip(500), 1000, 5))

    def test_unreadable(self):
        good = testkit.docx_like()
        for bad in (b"PK\x03\x04" + b"\0" * 10, good[:-30], good[: len(good) // 2], b"PK\x05\x06" + b"\1" * 18):
            with self.assertRaises(sl.ZipError):
                self.inspect(bad)

    def test_looks_like_zip(self):
        self.assertTrue(sl.looks_like_zip(b"PK\x03\x04abc"))
        self.assertFalse(sl.looks_like_zip(b"%PDF"))
        self.assertFalse(sl.looks_like_zip(b"PK"))


def zipfile_bytes(members):
    return testkit.make_zip(members)


def zip64_member_zip(declared):
    """One central directory entry whose real size sits in a zip64 extra field."""
    name = b"big.bin"
    extra = struct.pack("<HHQQ", 1, 16, declared, 100)
    cdh = struct.pack("<4s6H3I5H2I", b"PK\x01\x02", 45, 45, 0, 0, 0, 0, 0, 100, 0xFFFFFFFF,
                      len(name), len(extra), 0, 0, 0, 0, 0) + name + extra
    eocd = struct.pack("<4sHHHHIIH", b"PK\x05\x06", 0, 0, 1, 1, len(cdh), 0, 0)
    return cdh + eocd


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
            "MaxEmbeddedPE": "limit_other",
        }
        for suffix, reason in cases.items():
            v = self.v("stream: Heuristics.Limits.Exceeded.%s FOUND" % suffix)
            self.assertEqual((v.verdict, v.signature, v.reason), ("unscannable", None, reason))

    def test_encrypted_is_unscannable(self):
        v = self.v("stream: Heuristics.Encrypted.Zip FOUND")
        self.assertEqual((v.verdict, v.reason), ("unscannable", "encrypted"))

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
        for r in ("too_large", "encrypted", "archive_member_too_large", "too_many_members"):
            self.assertIn(r, sl.UNSCANNABLE_REASONS)
        for r in ("fetch_failed", "fetch_status", "redirect", "timeout", "engine_not_ready", "engine_error"):
            self.assertIn(r, sl.ERROR_REASONS)

    def test_combine(self):
        found = sl.Verdict("found", "X", None)
        clean = sl.Verdict("clean", None, None)
        err = sl.Verdict("error", None, "engine_error")
        self.assertEqual(sl.combine("encrypted", found), found)
        self.assertEqual(sl.combine("encrypted", clean).reason, "encrypted")
        self.assertEqual(sl.combine("too_many_members", err).verdict, "unscannable")
        self.assertEqual(sl.combine(None, clean), clean)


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
