"""Unit tests for the content walker. No Docker, no engine: python3 -m unittest discover.

The walker decides whether `clean` may be answered: None means the engine could
read every part of the file; anything else is the reason it could not. Small
limits keep the inputs small; the integration tests repeat the important cases
with the real limits and the real engine.
"""

import io
import os
import random
import struct
import sys
import time
import unittest
import zipfile
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "app"))
sys.path.insert(0, HERE)

import testkit as tk  # noqa: E402
import walker  # noqa: E402

KIB = 1024
MIB = 1024 * 1024
LIMITS = dict(max_member=64 * KIB, max_total=1 * MIB, max_files=50, max_depth=8, hold=256 * KIB, seconds=20.0)
BIG = tk.big_tail(64 * KIB)       # over the per-member limit
SMALL = tk.big_tail(1000)

UNREADABLE = "archive_unreadable"
NOT_SUPPORTED = "archive_format_not_supported"
TOO_LARGE = "archive_member_too_large"


def walk(data, **kw):
    return walker.walk(data, walker.Limits(**dict(LIMITS, **kw)), strict_errors=True)


class _Stream(object):
    """A write-only, unseekable file: zipfile then writes data descriptors."""

    def __init__(self):
        self.b = bytearray()

    def write(self, d):
        self.b += d
        return len(d)

    def flush(self):
        pass


def streamed_zip(members):
    s = _Stream()
    with zipfile.ZipFile(s, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in members:
            z.writestr(name, data)
    return bytes(s.b)


def zip_with_comment(members, comment):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in members:
            z.writestr(name, data)
        z.comment = comment
    return buf.getvalue()


class ReviewShapes(unittest.TestCase):
    """Archive shapes that must never be answered `clean`."""

    EXPECTED = {
        "prefix_byte": UNREADABLE,
        "gif_polyglot": UNREADABLE,
        "zip_in_zip": TOO_LARGE,
        "docx_embedded_zip": TOO_LARGE,
        "declared_size_lies": TOO_LARGE,
        "end_record_zero": UNREADABLE,
        "fake_end_record": UNREADABLE,
        "prefix_zipcrypto": UNREADABLE,
    }

    def test_none_is_clean(self):
        shapes = tk.review_shapes(BIG)
        self.assertEqual(set(shapes), set(self.EXPECTED))
        for name, data in shapes.items():
            self.assertEqual(walk(data), self.EXPECTED[name], name)

    def test_shape_alone_decides_where_size_does_not(self):
        # with a small member, the honest shapes are clean and the broken ones still are not
        honest = {"zip_in_zip", "docx_embedded_zip"}
        for name, data in tk.review_shapes(SMALL).items():
            if name in honest:
                self.assertIsNone(walk(data), name)
            else:
                self.assertIsNotNone(walk(data), name)

    def test_found_after_a_too_large_member_is_never_clean(self):
        data = tk.make_zip([("big.bin", b"\0" * (64 * KIB + 1)), ("e.txt", tk.eicar())])
        self.assertEqual(walk(data), TOO_LARGE)


class ZipRules(unittest.TestCase):
    def test_ordinary_archives_are_clean(self):
        for name, data in (
            ("docx", tk.docx_like()),
            ("nested3", tk.nested_zip(3)),
            ("stored", tk.make_zip([("a.bin", os.urandom(5000))], zipfile.ZIP_STORED)),
            ("empty", tk.make_zip([])),
            ("streamed", streamed_zip([("a.txt", b"hello " * 500), ("b.txt", b"x")])),
            ("fifty", tk.many_members_zip(50)),
            ("stored_in_stored", tk.make_zip([("in.zip", tk.make_zip([("a", b"b" * 100)], zipfile.ZIP_STORED))],
                                             zipfile.ZIP_STORED)),
        ):
            self.assertIsNone(walk(data), name)

    def test_comment_is_allowed(self):
        self.assertIsNone(walk(zip_with_comment([("a.txt", b"x")], b"c" * 300)))

    def test_reasons(self):
        cases = (
            ("nested too deep", tk.nested_zip(10), "archive_too_deep"),
            ("encrypted flag", tk.encrypted_flag_zip(), "encrypted"),
            ("zipcrypto", tk.zipcrypto_zip([("a.txt", b"harmless " * 20)], b"pw"), "encrypted"),
            ("zip64", tk.zip64_zip(), NOT_SUPPORTED),
            ("bzip2 member", tk.make_zip([("a", b"x" * 100)], zipfile.ZIP_BZIP2), NOT_SUPPORTED),
            ("lzma member", tk.make_zip([("a", b"x" * 100)], zipfile.ZIP_LZMA), NOT_SUPPORTED),
            ("too many", tk.many_members_zip(51), "too_many_members"),
            ("member too large", tk.zip_with_declared_member(64 * KIB + 1), TOO_LARGE),
            ("stored too large", tk.make_zip([("a", b"\0" * (64 * KIB + 1))], zipfile.ZIP_STORED), TOO_LARGE),
            ("total too large", tk.make_zip([("m%d" % i, b"\0" * (60 * KIB)) for i in range(20)]), "archive_too_large"),
            ("trailing junk", tk.docx_like() + b"junk", UNREADABLE),
            ("leading junk", b"junk" + tk.docx_like(), UNREADABLE),
            ("two archives", tk.docx_like() + tk.docx_like(), UNREADABLE),
            ("header only", b"PK\x03\x04" + b"\0" * 40, UNREADABLE),
        )
        for name, data, reason in cases:
            self.assertEqual(walk(data), reason, name)

    def test_member_at_exactly_the_limit_is_clean(self):
        self.assertIsNone(walk(tk.zip_with_declared_member(64 * KIB)))

    def test_eicar_nested_is_walked(self):
        # the walker does not look for signatures; it only says the engine could read it all
        self.assertIsNone(walk(tk.nested_zip(3, inner=tk.eicar())))


class OtherContainers(unittest.TestCase):
    def test_each_container_kind_is_not_supported(self):
        for name, data in tk.container_samples().items():
            self.assertEqual(walk(data), NOT_SUPPORTED, name)

    def test_containers_inside_a_zip(self):
        for name, data in tk.container_samples().items():
            self.assertEqual(walk(tk.make_zip([("x.bin", data)])), NOT_SUPPORTED, name)

    def test_plain_files_are_clean(self):
        rnd = random.Random(1)
        for name, data in (
            ("random", bytes(rnd.getrandbits(8) for _ in range(200000))),
            ("text", b"harmless text line\n" * 5000),
            ("gif", tk.GIF_HEADER),
            ("jpeg-ish", b"\xff\xd8\xff\xe0" + b"\0" * 5000),
            ("empty", b""),
            ("three bytes", b"PK\x03"),
        ):
            self.assertIsNone(walk(data), name)


class Ole2Files(unittest.TestCase):
    def test_encrypted_office_files(self):
        for name, data in (("ooxml", tk.ooxml_encrypted()), ("doc", tk.doc_encrypted()),
                           ("xls", tk.xls_encrypted()), ("ppt", tk.ppt_encrypted())):
            self.assertEqual(walk(data), "encrypted", name)

    def test_plain_and_embedded(self):
        self.assertIsNone(walk(tk.doc_plain()))
        self.assertIsNone(walk(tk.doc_with_package(tk.make_zip([("a.txt", b"hi")]))))
        self.assertIsNone(walk(tk.doc_with_package(tk.make_zip([("a.txt", os.urandom(9000))], zipfile.ZIP_STORED))))
        self.assertEqual(walk(tk.doc_with_package(tk.make_zip([("a.bin", BIG)]))), TOO_LARGE)

    def test_stream_limits(self):
        self.assertEqual(walk(tk.ole2([("Data", b"x" * 5000)], declare={"Data": 64 * KIB + 1})), TOO_LARGE)
        self.assertEqual(walk(tk.ole2([("Data", b"\0" * (64 * KIB + 1))])), TOO_LARGE)
        self.assertEqual(walk(tk.ole2([("Data", tk.container_samples()["gzip"])])), NOT_SUPPORTED)

    def test_stray_zip_outside_a_stream(self):
        data = bytearray(tk.doc_plain())
        z = tk.make_zip([("a.bin", BIG)])
        data[100:100 + 60] = z[:60]  # a local header in the compound file's own header area
        self.assertEqual(walk(bytes(data)), UNREADABLE)


class PdfFiles(unittest.TestCase):
    FILTERS = (("FlateDecode",), ("ASCIIHexDecode",), ("ASCII85Decode",), ("LZWDecode",),
               ("ASCII85Decode", "FlateDecode"))

    def test_streams_are_decoded_and_walked(self):
        small_zip = tk.make_zip([("a.txt", b"hello")])
        big_zip = tk.make_zip([("a.bin", BIG)])
        for f in self.FILTERS:
            self.assertIsNone(walk(tk.pdf_with_stream(b"BT (hello) Tj ET", f)), f)
            self.assertIsNone(walk(tk.pdf_with_stream(small_zip, f)), f)
            self.assertEqual(walk(tk.pdf_with_stream(big_zip, f)), TOO_LARGE, f)

    def test_encrypted_and_unknown(self):
        self.assertEqual(walk(tk.encrypted_pdf()), "encrypted")
        odd = tk.pdf_with_stream(b"x" * 50, ("FlateDecode",)).replace(b"/FlateDecode", b"/OddDecode")
        self.assertEqual(walk(odd), NOT_SUPPORTED)
        crypt = tk.pdf_with_stream(b"x" * 50, ("FlateDecode",)).replace(b"[/FlateDecode]", b"[/Crypt]")
        self.assertEqual(walk(crypt), "encrypted")

    def test_many_streams(self):
        self.assertIsNone(walk(tk.pdf_many_streams(500), max_files=1000))
        self.assertEqual(walk(tk.pdf_many_streams(1200), max_files=1000), "too_many_members")


class PdfDecoders(unittest.TestCase):
    """The ASCII decoders read at least what the engine decodes, in bounded memory."""

    def setUp(self):
        self.w = walker._Walk(walker.Limits(), float("inf"), time.monotonic)

    def a85(self, data):
        out = bytes(walker._pdf_a85(self.w, memoryview(data), 1))
        self.assertEqual(self.w.held, 0)
        return out

    def test_a85_agrees_with_the_standard_library(self):
        import base64
        rnd = random.Random(85)
        for n in list(range(0, 30)) + [4096, 100003]:
            raw = bytes(rnd.getrandbits(8) for _ in range(n))
            raw = raw[:n // 2] + bytes(12) + raw[n // 2:]
            self.assertEqual(self.a85(base64.a85encode(raw, wrapcol=50) + b"~>"), raw, n)

    def test_a85_as_the_engine(self):
        import base64
        self.assertEqual(self.a85(b"zz~>"), bytes(8))
        self.assertEqual(self.a85(b"!!z!!!~>"), b"")                                 # z inside a group stops
        self.assertEqual(self.a85(b"uuuuu~>"), ((85 ** 5 - 1) % 2 ** 32).to_bytes(4, "big"))  # kept modulo 2**32
        self.assertEqual(self.a85(base64.a85encode(b"abcdef")), b"abcd")             # no end marker: last part dropped
        self.assertEqual(self.a85(base64.a85encode(b"abcd") + b"\x00" + base64.a85encode(b"efgh") + b"~>"), b"abcd")

    def test_hex(self):
        self.assertEqual(bytes(walker._pdf_ahx(self.w, memoryview(b"48 65\n6c6c6f>"), 1)), b"Hello")

    def test_large_streams_are_quick_and_bounded(self):
        import tracemalloc
        for f in ("ASCII85Decode", "ASCIIHexDecode"):
            data = tk.pdf_with_stream(os.urandom(8 * MIB), (f,))
            tracemalloc.start()
            t = time.monotonic()
            self.assertIsNone(walker.walk(data, walker.Limits(), strict_errors=True), f)
            secs = time.monotonic() - t
            peak = tracemalloc.get_traced_memory()[1]
            tracemalloc.stop()
            self.assertLess(secs, 3.0, f)
            self.assertLess(peak, 4 * len(data), f)


class Budgets(unittest.TestCase):
    def test_wall_clock(self):
        t = [0.0]

        def clock():
            t[0] += 1.0
            return t[0]

        lim = walker.Limits(**dict(LIMITS, seconds=5))
        self.assertEqual(walker.walk(tk.nested_zip(6), lim, clock=clock, strict_errors=True), "walk_budget")
        self.assertEqual(walker.walk(tk.docx_like(), walker.Limits(**LIMITS), deadline=time.monotonic() - 1),
                         "walk_budget")

    def test_held_memory(self):
        data = tk.make_zip([("a", b"\0" * (50 * KIB))])
        self.assertEqual(walk(data, hold=10 * KIB), "walk_budget")
        self.assertIsNone(walk(data))

    def test_signature_candidates(self):
        data = (b"filler " * 10 + b"PK\x03\x04") * 600
        self.assertEqual(walk(data, max_candidates=100), "walk_budget")

    def test_large_plain_file_is_quick(self):
        data = os.urandom(16 * MIB)
        t = time.monotonic()
        self.assertIsNone(walker.walk(data, walker.Limits(), strict_errors=True))
        self.assertLess(time.monotonic() - t, 5.0)


class Fuzz(unittest.TestCase):
    """Fixed seeds, so a failure is reproducible."""

    def zip_samples(self):
        return {
            "docx": tk.docx_like(),
            "nested": tk.nested_zip(3, inner=SMALL),
            "stored_nested": tk.make_zip([("in.zip", tk.make_zip([("a.bin", SMALL)], zipfile.ZIP_STORED))],
                                         zipfile.ZIP_STORED),
            "streamed": streamed_zip([("a.txt", SMALL), ("b.txt", b"hello " * 300)]),
            "several": tk.many_members_zip(10),
            "comment": zip_with_comment([("a", SMALL)], b"a comment " * 10),
        }

    def test_truncations_are_never_clean(self):
        rnd = random.Random(6001)
        for name, data in self.zip_samples().items():
            self.assertIsNone(walk(data), name)
            cuts = set(rnd.randrange(4, len(data)) for _ in range(80))
            cuts |= set(range(max(4, len(data) - 80), len(data)))
            for n in sorted(cuts):
                self.assertIsNotNone(walk(data[:n]), "%s cut at %d of %d" % (name, n, len(data)))

    def test_added_bytes_are_never_clean(self):
        rnd = random.Random(6002)
        for name, data in self.zip_samples().items():
            for _ in range(20):
                junk = bytes(rnd.getrandbits(8) for _ in range(rnd.randrange(1, 40)))
                self.assertIsNotNone(walk(junk + data), name + " prefixed")
                self.assertIsNotNone(walk(data + junk), name + " suffixed")

    def test_mutations_never_crash(self):
        rnd = random.Random(6003)
        samples = list(self.zip_samples().values()) + [
            tk.doc_plain(), tk.doc_with_package(tk.make_zip([("a", SMALL)])), tk.ooxml_encrypted(),
            tk.pdf_with_stream(tk.make_zip([("a", SMALL)])), tk.pdf_with_stream(b"text", ("ASCII85Decode", "FlateDecode")),
            tk.pdf_with_stream(b"text", ("LZWDecode",)),
        ]
        for i in range(1500):
            data = bytearray(rnd.choice(samples))
            for _ in range(rnd.randrange(1, 5)):
                data[rnd.randrange(len(data))] = rnd.getrandbits(8)
            out = walk(bytes(data))
            self.assertTrue(out is None or out in walker.REASONS, "%d: %r" % (i, out))

    def test_header_field_mutations_in_zip_never_clean_when_sizes_change(self):
        # changing any size or offset field of a well-formed zip leaves it inconsistent
        data = tk.make_zip([("a.txt", SMALL), ("b.txt", b"hello")])
        fields = []
        o = data.find(b"PK\x03\x04")
        while o >= 0:
            fields += [o + 18, o + 22]          # compressed and uncompressed size
            o = data.find(b"PK\x03\x04", o + 4)
        o = data.find(b"PK\x01\x02")
        while o >= 0:
            fields += [o + 20, o + 24, o + 42]  # sizes and local header offset
            o = data.find(b"PK\x01\x02", o + 4)
        e = data.rfind(b"PK\x05\x06")
        fields += [e + 8, e + 10, e + 12, e + 16]
        for at in fields:
            for delta in (1, -1, 7):
                d = bytearray(data)
                v = struct.unpack_from("<I" if (at - e) not in (8, 10) else "<H", d, at)[0]
                fmt = "<H" if (at - e) in (8, 10) else "<I"
                struct.pack_into(fmt, d, at, (v + delta) % (1 << (16 if fmt == "<H" else 32)))
                self.assertIsNotNone(walk(bytes(d)), "field at %d delta %d" % (at, delta))


if __name__ == "__main__":
    unittest.main()
