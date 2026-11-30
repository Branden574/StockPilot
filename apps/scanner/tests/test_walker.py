"""Unit tests for the content walker. No Docker, no engine: python3 -m unittest discover.

The walker decides whether `clean` may be answered after the engine found nothing:
None means the file is a type on the allow-list and its strict reader accounted for
every byte the way the engine reads it; anything else is the reason it is not. Small
limits keep the inputs small; the integration tests repeat the important cases with
the real limits and the real engine.
"""

import base64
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
BIG_ZIP = tk.make_zip([("big.bin", BIG)])
BIG_OLE = tk.ole2_split_marker(300 * MIB)

TYPE = "type_not_supported"
UNREADABLE = "archive_unreadable"
EMBEDDED = "embedded_object"
NOT_SUPPORTED = "archive_format_not_supported"
TOO_LARGE = "archive_member_too_large"


def walk(data, **kw):
    return walker.walk(data, walker.Limits(**dict(LIMITS, **kw)), strict_errors=True)


def package(parts):
    """A minimal Office Open XML package holding `parts` [(name, bytes)]."""
    return tk.make_zip([("[Content_Types].xml", b'<?xml version="1.0"?><Types/>')] + list(parts))


class _Stream(object):
    """A write-only, unseekable file: zipfile then writes data descriptors."""

    def __init__(self):
        self.b = bytearray()

    def write(self, d):
        self.b += d
        return len(d)

    def flush(self):
        pass


def streamed_package(parts):
    s = _Stream()
    with zipfile.ZipFile(s, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", b"<Types/>")
        for name, data in parts:
            z.writestr(name, data)
    return bytes(s.b)


class AllowList(unittest.TestCase):
    def test_kinds_on_the_list_are_clean(self):
        for name, data in (
            ("jpeg", tk.JPEG_8x8), ("png", tk.png_image()), ("gif", tk.gif_image()), ("webp", tk.WEBP_8x8),
            ("mp4", tk.iso_media()), ("mov", tk.iso_media(b"qt  ")), ("heic", tk.heif_image()),
            ("avif", tk.heif_image(brand=b"avif")), ("pdf", tk.pdf_with_stream(b"BT (hello) Tj ET")),
            ("docx", tk.docx_like()), ("doc", tk.doc_plain()), ("text", b"harmless text line\n" * 5000),
            ("csv", b"sku,name,qty\nA-1,\"bolt, small\",4\nA-2,caf\xc3\xa9,9\n"), ("latin-1 csv", b"a;b\n\xe9t\xe9;2\n"),
            ("empty", b""),
        ):
            self.assertIsNone(walk(data), name)

    def test_other_kinds_are_not_supported(self):
        rnd = random.Random(1)
        for name, data in (
            ("bare zip", tk.make_zip([("a.txt", b"hello")])),
            ("random bytes", bytes(rnd.getrandbits(8) for _ in range(20000))),
            ("nul in text", b"text\x00text"),
            ("tiff", b"II*\x00" + b"\0" * 100),
            ("bmp", b"BM" + b"\0" * 100),
            ("postscript", b"%!PS-Adobe-3.0\n%%EOF\n"),
            ("mach-o fat", tk.PROBES["fat_binary"](b"x" * 100)),
            ("mp4 brand unknown", tk.iso_media(b"zzzz").replace(b"mp41", b"zzzz")),
            ("compound file that is not a document", tk.ole2([("Data", b"x" * 100)])),
        ):
            self.assertEqual(walk(data), TYPE, name)

    def test_each_container_kind_is_refused(self):
        for name, data in tk.container_samples().items():
            self.assertIn(walk(data), (TYPE, "embedded_object"), name)
            self.assertIn(walk(package([("word/x.bin", data)])), (TYPE, "embedded_object"), name)


class ReviewShapes(unittest.TestCase):
    """The first review's archive shapes and the second review's probe files are never `clean`."""

    def test_first_review_shapes(self):
        for name, data in tk.review_shapes(BIG).items():
            self.assertIsNotNone(walk(data), name)
            self.assertIsNotNone(walk(package([("word/embeddings/o.bin", data)])), name)

    def test_probe_files_are_never_clean(self):
        for name, data in tk.probe_files(BIG_ZIP, BIG_OLE).items():
            self.assertIsNotNone(walk(data), name)

    def test_probe_controls_that_the_engine_cannot_read_whole(self):
        # with the marker itself, the forms whose bytes the engine reads differently are refused as well
        refused = ("pdf_two_filter_keys", "pdf_filter_then_name", "pdf_endstream_in_data", "pdf_hex_lines",
                   "pdf_raw_under_flate", "pdf_raw_under_hex", "pdf_raw_under_a85", "html_style", "csv_style_cell",
                   "gif_then_style", "text_then_style", "xhtml_style", "fat_binary", "cpio_style")
        controls = tk.probe_controls()
        for name in refused:
            self.assertIsNotNone(walk(controls[name]), name)

    def test_differential_fuzz_findings(self):
        # the shapes of the first differential fuzz run: a script string with escapes (the engine
        # scans it as it stands), and markup with a data: URI inside a binary stream
        escaped = b"".join(b"\\%03o" % c if i % 3 == 0 else bytes([c]) for i, c in enumerate(tk.MARKER))
        js = tk.pdf_document([b"<< /Type /Catalog /OpenAction 2 0 R >>", b"<< /S /JavaScript /JS (" + escaped + b") >>"])
        self.assertEqual(walk(js), "pdf_javascript")
        self.assertEqual(walk(package([("word/embeddings/o.bin", js)])), "pdf_javascript")
        html = tk.PROBES["html_style"](tk.MARKER)
        for pad in ((0, 1), (1, 0), (700, 2000)):
            stream = b"\0" * pad[0] + html + b"\0" * pad[1]
            self.assertEqual(walk(tk.ole2([("WordDocument", tk.doc_plain_fib()), ("Data", stream)])), "embedded_data_uri", pad)
            self.assertEqual(walk(package([("word/a.bin", stream)])), "embedded_data_uri", pad)
        # a PDF whose header is damaged: the engine reads bytes, a lenient PDF reader reads the objects
        for pdf in (tk.pdf_with_stream(b"BT (x) Tj ET", ("ASCIIHexDecode",)), tk.pdf_with_stream(b"BT (x) Tj ET")):
            for head in (b"%PDg-", b"%PDF\xff"):
                broken = head + pdf[5:]
                self.assertEqual(walk(broken), "pdf_structure" if b"\0" not in broken else TYPE, head)
                ole = tk.ole2([("WordDocument", tk.doc_plain_fib()), ("Data", b"\0" * 100 + broken)])
                self.assertEqual(walk(ole), "pdf_structure", head)
        # a zip entry the engine skips (a size past the end, a data descriptor) but a directory or
        # stream reader unpacks
        inner = tk.make_zip([("[Content_Types].xml", b"<Types/>"), ("word/a.xml", b"<a/>" * 50)])
        bad_size = bytearray(inner)
        second = inner.find(b"PK\x03\x04", 4)
        bad_size[second + 18:second + 22] = (0x0A0002E2).to_bytes(4, "little")
        described = bytearray(inner)
        described[second + 6] |= 0x08
        for z in (bytes(bad_size), bytes(described)):
            ole = tk.ole2([("WordDocument", tk.doc_plain_fib()), ("ObjectPool", b"\0" * 700 + z + b"\0" * 300)])
            self.assertEqual(walk(ole), UNREADABLE)
        # a chance local-header signature in compressed data, with no directory and an unknown method, is not an entry
        rng = random.Random(11)
        blob = bytearray(rng.getrandbits(8) for _ in range(20000))
        blob[5000:5010] = b"PK\x03\x04\x14\x00\x00\x00\x34\x12"
        self.assertIsNone(walk(tk.ole2([("WordDocument", tk.doc_plain_fib()), ("Data", bytes(blob).replace(b"PK\x01\x02", b"PK\x01\x00")
                                                                                         .replace(b"PK\x05\x06", b"PK\x05\x00"))])))


class ThirdReview(unittest.TestCase):
    """The third review's probe files are never `clean`, and the ordinary shapes next to each rule are."""

    def test_probe_files_are_never_clean(self):
        probes = tk.third_review_probes(BIG_ZIP, BIG_OLE)
        self.assertEqual(len(probes), 37)
        for name, (data, reason) in probes.items():
            self.assertEqual(walk(data), reason, name)

    def test_the_word_stream_in_an_object_without_one(self):
        def info(title, dict_extra=b""):
            return tk.pdf_document([b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
                                    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>",
                                    b"<< " + dict_extra + b"/Title (" + title + b") >>"])
        # ordinary titles and notes stay clean
        for title in (b"Upstream/downstream report", b"Upstream\r\nnotes and more notes", b"Livestream schedule"):
            self.assertIsNone(walk(info(title)), title)
        # what follows the word must be plain text or data, unfiltered, and start no page or PDF
        for title, extra in ((b"Upstream notes", b"/Filter /FlateDecode "),
                             (b"Upstream\n" + tk.JPEG_8x8.replace(b"(", b"x").replace(b")", b"x").replace(b"\\", b"x"), b""),
                             (b"Upstream\n<html><head></head></html>", b""),
                             (b"Upstream notes %PDF-1.4 more", b"")):
            self.assertEqual(walk(info(title, extra)), "pdf_structure", title[:30])

    def test_picture_streams(self):
        picture = tk.stream_obj(b"<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 "
                                b"/ColorSpace /DeviceGray /Filter /FlateDecode /Length LEN >>", zlib.compress(b"\x7f"))
        self.assertIsNone(walk(tk.pdf_picture_page(picture)))
        self.assertIsNone(walk(tk.pdf_picture_page(picture, indirect_resources=True)))
        for key in (b"Thumb", b"CompositeImage"):
            self.assertIsNone(walk(tk.pdf_picture_page(picture, key=key)), key)
        # named anywhere else, it is a stream that is not read
        for key in (b"Annots", b"F", b"Metadata", b"AA"):
            self.assertEqual(walk(tk.pdf_picture_page(picture, key=key)), "pdf_stream_not_read", key)
        self.assertEqual(walk(tk.pdf_page(picture)), "pdf_stream_not_read")

    def test_scripts_in_object_streams(self):
        js = b"app.alert(1);"
        catalog = b"<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R >>"
        lit = tk.pdf_with_xref_stream(tk._three_pages([], catalog), [b"<< /Type /Action /S /JavaScript /JS (" + js + b") >>"])
        self.assertIsNone(walk(lit))
        for form in (b"<" + js.hex().encode() + b">", b"(app.alert\\(1\\);)"):
            data = tk.pdf_with_xref_stream(tk._three_pages([], catalog), [b"<< /Type /Action /S /JavaScript /JS " + form + b" >>"])
            self.assertEqual(walk(data), "pdf_javascript", form)

    def test_media_that_starts_like_a_web_page(self):
        head = len(tk.iso_media(mdat=b""))
        for tag in (b"<html>", b"<HEAD>", b"<a href=x>", b"<iframe>", b"<img src=x>", b"<object>", b"<table>", b"<script>"):
            for at in (head, 500, 1024 - len(tag)):
                data = tk.iso_media(mdat=b"\0" * (at - head) + tag)
                self.assertEqual(data.find(tag), at)
                self.assertEqual(walk(data), TYPE, (tag, at))
            self.assertEqual(walk(tk.heif_image(data=tag + b"x" * 64)), TYPE, tag)
        # ordinary metadata markup is not a web page
        self.assertIsNone(walk(tk.iso_media(mdat=b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF/></x:xmpmeta>')))


class PackageRules(unittest.TestCase):
    def test_ordinary_packages_are_clean(self):
        for name, data in (
            ("docx", tk.docx_like()),
            ("folders and an empty part", tk.folder_docx()),
            ("streamed", streamed_package([("a.xml", b"<a/>" * 500), ("b.xml", b"<b/>")])),
            ("stored", tk.make_zip([("[Content_Types].xml", b"<Types/>"), ("media/a.png", tk.png_image())],
                                   zipfile.ZIP_STORED)),
            ("embedded package", package([("word/embeddings/sheet.xlsx", package([("xl/workbook.xml", b"<w/>")]))])),
            ("embedded image", package([("word/media/image1.jpeg", tk.JPEG_8x8)])),
            ("embedded object", package([("word/embeddings/oleObject1.bin", tk.doc_with_package(tk.png_image()))])),
        ):
            self.assertIsNone(walk(data), name)

    def test_reasons(self):
        cases = (
            ("nested too deep", package([("a.docx", tk.nested_zip(9, inner=b"x"))]), TYPE),
            ("encrypted part", package([("a", tk.encrypted_flag_zip())]), "encrypted"),
            ("member too large", package([("big.bin", b"\0" * (64 * KIB + 1))]), TOO_LARGE),
            ("total too large", package([("m%d" % i, b"\0" * (60 * KIB)) for i in range(20)]), "archive_too_large"),
            ("too many parts", package([("f%d" % i, b"x") for i in range(51)]), "too_many_members"),
            ("trailing junk", tk.docx_like() + b"junk", UNREADABLE),
            ("leading junk", b"junk" + tk.docx_like(), TYPE),
            ("two packages", tk.docx_like() + tk.docx_like(), UNREADABLE),
            ("archive comment", tk.docx_like()[:-2] + struct.pack("<H", 5) + b"hello", UNREADABLE),
            ("header only", b"PK\x03\x04" + b"\0" * 40, UNREADABLE),
        )
        for name, data, reason in cases:
            self.assertEqual(walk(data), reason, name)

    def test_methods_and_flags(self):
        flagged = bytearray(tk.docx_like())
        for sig, at in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
            i = flagged.find(sig)
            flagged[i + at] |= 1
        self.assertEqual(walk(bytes(flagged)), "encrypted")
        for method, reason in ((zipfile.ZIP_BZIP2, NOT_SUPPORTED), (zipfile.ZIP_LZMA, NOT_SUPPORTED)):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", method) as z:
                z.writestr("[Content_Types].xml", b"<Types/>")
            self.assertEqual(walk(buf.getvalue()), reason, method)

    def test_extra_fields(self):
        def with_extra(hid, body):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
                zi = zipfile.ZipInfo("[Content_Types].xml")
                zi.compress_type = zipfile.ZIP_DEFLATED
                zi.extra = struct.pack("<HH", hid, len(body)) + body
                z.writestr(zi, b"<Types/>")
            return buf.getvalue()
        self.assertIsNone(walk(with_extra(0x5455, b"\x01" + b"\0" * 4)))
        self.assertIsNone(walk(with_extra(0xA220, b"\x28\xa0\x02\x00" + b"\xff" * 20)))
        self.assertIsNone(walk(with_extra(0x000A, b"\0" * 4)))
        ntfs_2016 = struct.pack("<Q", 131000000000000000)
        self.assertIsNone(walk(with_extra(0x000A, b"\0\0\0\0\x01\x00\x18\x00" + ntfs_2016 * 3)))
        name16 = "[Content_Types].xml".encode("utf-16-le")
        self.assertIsNone(walk(with_extra(0x554E, b"NUCX\x13\x00" + name16)))
        self.assertIsNone(walk(with_extra(0x554E, b"NUCX\x13\x00\x00\x00" + name16)))   # Office's central form
        self.assertEqual(walk(with_extra(0x554E, b"NUCX\x13\x00\x02\x00" + name16 + b"x\x00y\x00")), UNREADABLE)
        self.assertEqual(walk(with_extra(0xCAFF, b"\0" * 20)), UNREADABLE)
        self.assertEqual(walk(with_extra(0x9901, b"\0" * 7)), "encrypted")
        # each kind only in its exact layout, so no record can carry other bytes
        for hid, body in ((0xA220, b"\0" * 20), (0xA220, b"\x28\xa0\0\0" + tk.MARKER),
                          (0xA220, b"\x28\xa0\0\0" + b"\0" * 1100), (0x000A, b"\0" * 8 + tk.MARKER),
                          (0x554E, b"NUCX\x13\x00" + tk.MARKER), (0x5455, b"\x01" + tk.MARKER),
                          (0x7875, b"\x01\x04" + tk.MARKER), (0x7075, b"\x01" + tk.MARKER),
                          (0x6375, b"\x01" + tk.MARKER), (0xCAFE, tk.MARKER)):
            self.assertEqual(walk(with_extra(hid, body)), UNREADABLE, hex(hid))

    def test_extra_layouts_exact(self):
        # auto-review finding 2: every allowed kind only in its exact layout, at most once, bounded
        def with_records(*records):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
                zi = zipfile.ZipInfo("[Content_Types].xml")
                zi.compress_type = zipfile.ZIP_DEFLATED
                zi.extra = b"".join(struct.pack("<HH", h, len(b)) + b for h, b in records)
                z.writestr(zi, b"<Types/>")
            return buf.getvalue()
        t = struct.pack("<I", 1700000000)
        good = [
            [(0x5455, b"\x03" + t + t)], [(0x5455, b"\x03" + t)], [(0x5455, b"\x01" + t)], [(0x5455, b"\x00")],
            [(0x7875, b"\x01\x04" + t + b"\x04" + t)], [(0x7875, b"\x01\x02\x01\x00\x02\x01\x00")],
            [(0x7855, b"")], [(0x7855, b"\x01\x00\x02\x00")], [(0x5855, t + t)],
            [(0x5855, t + t + b"\x01\x00\x02\x00")],
            [(0x000A, b"\0" * 4), (0xA220, b"\x28\xa0\x01\x00" + b"\0" * 8)],
        ]
        for recs in good:
            self.assertIsNone(walk(with_records(*recs)), recs)
        ntfs_head = b"\0\0\0\0\x01\x00\x18\x00"
        bad = [
            [(0x5455, b"\x03" + t + t + t)],                  # three times for two flags
            [(0x5455, b"\x08" + t)], [(0x5455, b"\x07" + t + t)],
            [(0x7875, b"\x02\x04" + t + b"\x04" + t)], [(0x7875, b"\x01\x04" + t + b"\x04" + t + b"x")],
            [(0x7875, b"\x01\x03abc\x04" + t)], [(0x7855, b"\x01\x00")], [(0x5855, t + t + b"\x01")],
            [(0x000A, ntfs_head + struct.pack("<3Q", 1, 2, 3))],     # not plausible dates
            [(0x000A, b"\0\0\0\0\x02\x00\x18\x00" + b"\0" * 24)],   # another tag
            [(0x000A, b"\0" * 4), (0x000A, b"\0" * 4)],             # the same kind twice
            [(0x000A, b"\0" * 4), (0x5455, b"\x00"), (0x7855, b""), (0x5855, t + t)],   # four records
        ]
        for recs in bad:
            self.assertEqual(walk(with_records(*recs)), UNREADABLE, recs)
        # the per-entry and per-package bounds
        pad = struct.pack("<HH", 0xA220, 1000) + b"\x28\xa0\x01\x00" + b"\0" * 996
        one_entry = tk.raw_package([("[Content_Types].xml", b"<Types/>")], local_extra=pad, central_extra=pad)
        self.assertEqual(walk(one_entry), UNREADABLE)   # 2,008 extra bytes for one entry
        parts = [("[Content_Types].xml", b"<Types/>")] + [("word/p%d.xml" % i, b"<p/>") for i in range(3)]
        saved = walker.PACKAGE_EXTRA_MAX
        try:
            walker.PACKAGE_EXTRA_MAX = 1500
            self.assertIsNone(walk(tk.raw_package(parts, local_extra=pad)))
            walker.PACKAGE_EXTRA_MAX = 1000
            self.assertEqual(walk(tk.raw_package(parts, local_extra=pad)), UNREADABLE)
        finally:
            walker.PACKAGE_EXTRA_MAX = saved

    def test_every_byte_is_accounted_for(self):
        # auto-review finding: bytes outside the package's structures are never clean
        parts = [("[Content_Types].xml", b"<Types/>"), ("word/document.xml", b"<w:document/>" * 20),
                 ("word/styles.xml", b"<w:styles/>")]
        self.assertIsNone(walk(tk.raw_package(parts)))
        for hidden in (tk.MARKER, tk.eicar(), tk.make_zip([("big.bin", b"\0" * 100)])):
            for place in ("prefix", "gap", "before_cd", "local_extra", "central_extra", "entry_comment",
                          "archive_comment", "suffix"):
                data = tk.raw_package(parts, **{place: hidden})
                self.assertIsNotNone(walk(data), place)
                nested = walk(package([("word/embeddings/p.docx", data)]))
                if place == "prefix":
                    self.assertIn(nested, (TYPE, EMBEDDED, UNREADABLE), place)
                else:
                    self.assertEqual(nested, UNREADABLE, place)

    def test_part_names(self):
        # auto-review finding 3: the raw name and its percent-decoded form are both checked
        for name in ("word/media/image%2B1.png", "[trash]/0001.dat", "_rels/.rels", "word/a-b_c~d(1).xml"):
            self.assertIsNone(walk(tk.raw_package([("[Content_Types].xml", b"<Types/>"), (name, b"x")])), name)
        for name in ("word/" + "a" * 600, "word/a b.xml", "word/%PDF-1.4.xml", "word/a\x00.xml",
                     "word/<p>.xml", "word/é.xml", "word/media/image%201.png", "word/a%25.xml",
                     "word/a%00.xml", "word/a%5C.xml", "word/a%2f..%2fb.xml", "word/a%zz.xml", "word/a%4.xml",
                     "word/a%C3%A9.xml", "word\\a.xml", "/word/a.xml", "word//a.xml", "word/./a.xml",
                     "word/../a.xml", "word/a./b.xml", "word/a.", "word/[x].xml", "[trash]/../a.xml", "word/a/"):
            self.assertEqual(walk(tk.raw_package([("[Content_Types].xml", b"<Types/>"), (name, b"x")])),
                             UNREADABLE, name)

    def test_parts_are_walked(self):
        self.assertEqual(walk(package([("word/page.html", tk.PROBES["html_style"](b"x"))])), "embedded_data_uri")
        self.assertEqual(walk(package([("word/x.bin", tk.container_samples()["gzip"])])), TYPE)
        self.assertEqual(walk(package([("word/x.pdf", tk.encrypted_pdf())])), "encrypted")
        self.assertIsNone(walk(package([("word/x.pdf", tk.pdf_with_stream(b"hello"))])))

    def test_eicar_inside_is_walked(self):
        # the walker does not look for signatures; it only says the engine could read it all
        self.assertIsNone(walk(package([("word/a.txt", tk.eicar())])))

    def test_macros_in_every_form(self):
        ct = b'<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        sheet = b'<?xml version="1.0"?><xm:macrosheet xmlns:xm="x"><sheetData/></xm:macrosheet>'
        dialog = b'<?xml version="1.0"?><dialogsheet xmlns="x"><sheetData/></dialogsheet>'
        plain = b'<?xml version="1.0"?><worksheet xmlns="x"><sheetData/></worksheet>'

        def pkg(types, parts):
            return tk.make_zip([("[Content_Types].xml", ct + types + b"</Types>")] + parts)
        override = b'<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.ms-excel.%s+xml"/>'
        cases = {
            # by part name
            "macro sheet folder": pkg(b"", [("xl/macrosheets/sheet1.xml", plain)]),
            "dialog sheet folder": pkg(b"", [("xl/dialogsheets/sheet1.xml", plain)]),
            "vba project by name": pkg(b"", [("xl/vbaProject.bin", b"\0" * 64)]),
            "vba project, percent-encoded name": pkg(b"", [("word/vbaProj%65ct.bin", b"\0" * 64)]),
            "vba data by name": pkg(b"", [("word/vbaData.xml", plain)]),
            # by content type
            "macro sheet content type": pkg(override % b"macrosheet", [("xl/worksheets/sheet2.xml", plain)]),
            "international macro sheet": pkg(override % b"intlmacrosheet", [("xl/worksheets/sheet2.xml", plain)]),
            "vba project content type": pkg(b'<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>',
                                            [("word/a.bin", b"\0" * 64)]),
            "content type spelled with references": pkg(b'<Default Extension="bin" ContentType="application/vnd.ms-office.'
                                                        b'&#118;baProject"/>', [("word/a.bin", b"\0" * 64)]),
            # by relationship type
            "relationship": pkg(b"", [("xl/_rels/workbook.xml.rels",
                                       b'<Relationships><Relationship Id="rId1" Target="worksheets/sheet2.xml" Type="http://'
                                       b'schemas.microsoft.com/office/2006/relationships/xlMacrosheet"/></Relationships>')]),
            # by content
            "macro sheet by content": pkg(b"", [("xl/worksheets/sheet2.xml", sheet)]),
            "dialog sheet by content": pkg(b"", [("xl/worksheets/sheet3.xml", dialog)]),
            "vba project by content": pkg(b"", [("word/media/image1.png", tk.ole2([("_VBA_PROJECT", b"\xcc\x61" + b"\0" * 200),
                                                                                  ("dir", b"\x01" * 300)]))]),
        }
        for name, data in cases.items():
            self.assertEqual(walk(data), "macros", name)
        self.assertIsNone(walk(pkg(b"", [("xl/worksheets/sheet1.xml", plain)])))
        # the same rule inside a compound file: an Excel 97-2003 dialog sheet
        bof = struct.pack("<HH", 0x0809, 16) + b"\0" * 16
        wsbool = struct.pack("<HHBB", 0x0081, 2, 0x10, 0x04)
        self.assertEqual(walk(tk.ole2([("Workbook", (bof + wsbool + struct.pack("<HH", 0x000A, 0)).ljust(4096, b"\0"))])),
                         "macros")
        wsbool_plain = struct.pack("<HHBB", 0x0081, 2, 0xC1, 0x04)
        self.assertIsNone(walk(tk.ole2([("Workbook", (bof + wsbool_plain + struct.pack("<HH", 0x000A, 0)).ljust(4096, b"\0"))])))


class Ole2Files(unittest.TestCase):
    def test_every_byte_is_accounted_for(self):
        # bytes outside every structure must be zero: the header's class id, free sectors, the
        # slack after a stream's end (big and mini) and unused directory entries
        big, small = b"b" * 5000 + b"BIGTAIL!", b"s" * 90 + b"SMALLTAIL"
        base = tk.ole2([("WordDocument", tk.doc_plain_fib()), ("Data", big), ("1Table", small), ("Extra", b"e" * 10)])
        self.assertIsNone(walk(base))
        self.assertGreater(base.find(b"\0" * 68 + b"\xff" * 12 + b"\0" * 48), 0)   # it has unused entries

        def put(data, at, payload):
            d = bytearray(data)
            d[at:at + len(payload)] = payload
            return bytes(d)

        unused = b"\0" * 68 + b"\xff" * 12 + b"\0" * 48
        cases = {
            "class id": put(base, 8, tk.MARKER[:16]),
            "free sector": base + tk.MARKER.ljust(512, b"\0"),
            "big stream slack": put(base, base.find(b"BIGTAIL!") + 8, tk.MARKER),
            "mini stream slack": put(base, base.find(b"SMALLTAIL") + 9, b"slack!"),
            "unused directory entry": put(base, base.find(unused), tk.MARKER),
        }
        for name, data in cases.items():
            self.assertEqual(len(data) % 512, 0, name)
            self.assertEqual(walk(data), UNREADABLE, name)
        # auto-review finding 1: every used entry, the root too, in its exact form
        root = base.find("Root Entry".encode("utf-16-le"))
        stream = base.find("WordDocument".encode("utf-16-le"))
        word_clsid = bytes.fromhex("0609020000000000c000000000000046")
        filetime_2016 = struct.pack("<Q", 131000000000000000)
        self.assertIsNone(walk(put(put(base, root + 80, word_clsid), root + 108, filetime_2016)))
        entry_cases = {
            "root name length odd": put(base, root + 64, b"\x15\x00"),
            "root name length 70": put(base, root + 64, b"\x46\x00"),
            "root name terminator": put(base, root + 20, b"x\x00"),
            "root name slack": put(base, root + 40, b"x"),
            "root class id unknown": put(base, root + 80, b"\x01" * 16),
            "root created time": put(base, root + 100, filetime_2016),
            "root modified implausible": put(base, root + 108, b"\xff" * 8),
            "root state bits": put(base, root + 96, b"\x01"),
            "stream name length 70": put(base, stream + 64, b"\x46\x00"),
            "stream name slack": put(base, stream + 50, b"x"),
            "stream class id": put(base, stream + 80, word_clsid),
            "stream state bits": put(base, stream + 96, b"\x01"),
            "stream created": put(base, stream + 100, filetime_2016),
            "stream modified": put(base, stream + 108, filetime_2016),
        }
        for name, data in entry_cases.items():
            self.assertEqual(walk(data), UNREADABLE, name)
        # xlwt marks unused entries with colour 1: still an unused entry
        xlwt_style = put(put(base, base.find(unused) + 67, b"\x01"), base.find(unused) + 116, b"\xfe\xff\xff\xff")
        self.assertIsNone(walk(xlwt_style))
        self.assertEqual(walk(put(base, base.find(unused) + 116, b"\x07\x00\x00\x00")), UNREADABLE)

    def test_documents_are_clean(self):
        for name, data in (("doc", tk.doc_plain()), ("theme in the table stream", tk.doc_with_theme()),
                           ("theme in a slide stream", tk.ppt_with_theme()),
                           ("package", tk.doc_with_package(tk.docx_like())),
                           ("package with an image", tk.doc_with_package(tk.png_image()))):
            self.assertIsNone(walk(data), name)

    def test_encrypted_office_files(self):
        for name, data in (("ooxml", tk.ooxml_encrypted()), ("doc", tk.doc_encrypted()),
                           ("xls", tk.xls_encrypted()), ("ppt", tk.ppt_encrypted())):
            self.assertEqual(walk(data), "encrypted", name)

    def test_package_payloads_are_walked(self):
        self.assertIn(walk(tk.doc_with_package(tk.make_zip([("a.bin", BIG)]))), (TYPE, TOO_LARGE))
        self.assertEqual(walk(tk.doc_with_package(package([("a.bin", BIG)]))), TOO_LARGE)
        self.assertEqual(walk(tk.doc_with_package(tk.container_samples()["gzip"])), TYPE)

    def test_stream_limits(self):
        fib = tk.doc_plain_fib()
        self.assertEqual(walk(tk.ole2([("WordDocument", fib), ("Data", b"x" * 5000)], declare={"Data": 64 * KIB + 1})),
                         UNREADABLE)
        self.assertEqual(walk(tk.ole2([("WordDocument", fib), ("Data", b"\0" * (64 * KIB + 1))])), TOO_LARGE)

    def test_header_and_directory_fields_the_engine_checks(self):
        base = tk.doc_with_package(tk.docx_like())
        self.assertIsNone(walk(base))
        for at in (0x22, 0x23, 0x24, 0x28):
            for v in (1, 0x80, 0xFF):
                d = bytearray(base)
                d[at] = v
                self.assertEqual(walk(bytes(d)), UNREADABLE, (hex(at), v))
        directory = 512 + struct.unpack_from("<I", base, 0x30)[0] * 512
        for t in (0, 1, 2, 127):
            d = bytearray(base)
            d[directory + 66] = t
            self.assertEqual(walk(bytes(d)), UNREADABLE, t)

    def test_difat_sectors(self):
        # more than 109 FAT sectors: the rest are listed in DIFAT sectors
        data = tk.ole2([("WordDocument", tk.doc_plain_fib()), ("Data", b"\0" * (7 * MIB))])
        self.assertEqual(struct.unpack_from("<I", data, 0x48)[0], 1)
        big = dict(max_member=8 * MIB, max_total=16 * MIB, hold=9 * MIB)
        self.assertIsNone(walk(data, **big))
        difat_start = struct.unpack_from("<I", data, 0x44)[0]
        at = 512 + difat_start * 512
        for off, value in ((0, 0), (126 * 4, 0), (127 * 4, 0), (127 * 4, difat_start)):
            d = bytearray(data)
            struct.pack_into("<I", d, at + off, value)
            self.assertEqual(walk(bytes(d), **big), UNREADABLE, (off, value))
        d = bytearray(data)
        struct.pack_into("<I", d, 0x48, 0)   # the DIFAT sector not counted
        self.assertEqual(walk(bytes(d), **big), UNREADABLE)

    def test_macros(self):
        self.assertEqual(walk(tk.ole2([("WordDocument", tk.doc_plain_fib()), ("Macros", b"x" * 100)])), "macros")

    def test_truncation(self):
        data = tk.doc_with_package(tk.docx_like())
        for cut in (1, 100, 511, 512, 513, 2000):
            self.assertIsNotNone(walk(data[:-cut]), cut)


class PdfFiles(unittest.TestCase):
    FILTERS = (("FlateDecode",), ("ASCIIHexDecode",), ("ASCII85Decode",), ("LZWDecode",), ("RunLengthDecode",),
               ("ASCII85Decode", "FlateDecode"))

    def test_streams_are_decoded_and_walked(self):
        for f in self.FILTERS:
            self.assertIsNone(walk(tk.pdf_with_stream(b"BT (hello) Tj ET " * 20, f)), f)
            self.assertIn(walk(tk.pdf_with_stream(BIG_ZIP, f)), (TYPE, "embedded_object"), f)   # not page content

    def test_embedded_files_are_walked_as_files(self):
        def attach(data):
            return tk.pdf_page(b"<< /Length 2 >>\nstream\nq\n\nendstream", [
                tk.stream_obj(b"<< /Type /EmbeddedFile /Filter /FlateDecode /Length LEN >>", zlib.compress(data))])
        self.assertIsNone(walk(attach(tk.docx_like())))
        self.assertIsNone(walk(attach(tk.png_image())))
        self.assertEqual(walk(attach(package([("a", BIG)]))), TOO_LARGE)
        self.assertEqual(walk(attach(BIG_ZIP)), TYPE)

    def test_encrypted_and_unknown(self):
        self.assertEqual(walk(tk.encrypted_pdf()), "encrypted")
        # same-length replacements keep the cross-reference offsets right
        odd = tk.pdf_with_stream(b"x" * 50, ("FlateDecode",)).replace(b"/FlateDecode", b"/OddlyDecode")
        self.assertEqual(walk(odd), "pdf_filter_not_supported")
        crypt = tk.pdf_with_stream(b"x" * 50, ("FlateDecode",)).replace(b"[/FlateDecode]", b"[/Crypt]      ")
        self.assertEqual(walk(crypt), "encrypted")

    def test_encrypt_named_in_text_far_from_the_end(self):
        page = tk.stream_obj(b"<< /Length LEN >>", b"BT (see /Encrypt in the spec) Tj ET")
        filler = [tk.stream_obj(b"<< /Length LEN >>", b"BT (" + b"x" * 3000 + b") Tj ET")]
        self.assertIsNone(walk(tk.pdf_page(page, filler)))

    def test_structure(self):
        good = tk.pdf_with_stream(b"BT (hello) Tj ET", ())
        self.assertEqual(walk(good + b"x" * 2000), "trailing_data")
        self.assertIsNotNone(walk(b"junk" + good))
        self.assertEqual(walk(good.replace(b"endobj", b"endobx", 1)), "pdf_structure")
        self.assertEqual(walk(good.replace(b"/Length 16", b"/Length 12")), "pdf_length_mismatch")
        self.assertIsNone(walk(good + b"\n" * 10))

    def test_many_streams(self):
        self.assertIsNone(walk(tk.pdf_many_streams(500), max_files=1000))
        self.assertEqual(walk(tk.pdf_many_streams(1200), max_files=1000), "too_many_members")

    def test_javascript_strings(self):
        def action(js):
            return tk.pdf_document([b"<< /Type /Catalog /OpenAction 2 0 R >>", b"<< /S /JavaScript /JS " + js + b" >>"])
        self.assertIsNone(walk(action(b"(app.alert(1);)")))
        self.assertIsNone(walk(action(b"<" + b"app.alert(1);".hex().encode() + b">")))
        # the engine scans a literal script string as it stands, so any escape (or a CR a
        # reader would turn into a line feed) is refused
        for js in (b"(app.alert\\(1\\);)", b"(app.alert(1); \\1x)", b"(a\\141)", b"(a\\\nb)", b"(a\\qb)", b"(a\rb)"):
            self.assertEqual(walk(action(js)), "pdf_javascript", js)
        # a hexadecimal one the engine would not decode
        self.assertEqual(walk(action(b"<61 62>")), "pdf_javascript")
        self.assertEqual(walk(action(b"<" + tk.PROBES["html_style"](b"x").hex().encode() + b">")),
                         "embedded_data_uri")
        late = tk.pdf_document([b"<< /Type /Catalog /OpenAction 2 0 R >>", b"<< /JS (a\\(\\)) /S /JavaScript >>"])
        self.assertEqual(walk(late), "pdf_javascript")

    def test_xfa(self):
        form = tk.pdf_page(tk.stream_obj(b"<< /Length LEN >>", b"<xdp:xdp xmlns:xdp=\"x\"></xdp:xdp>"))
        self.assertEqual(walk(form), "pdf_xfa")

    def test_predictor_only_outside_embedded_files(self):
        picture = tk.stream_obj(b"<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 "
                                b"/ColorSpace /DeviceGray /Filter /FlateDecode /DecodeParms << /Predictor 15 "
                                b"/Columns 1 >> /Length LEN >>", zlib.compress(b"\x00\x7f"))
        self.assertIsNone(walk(tk.pdf_picture_page(picture)))
        self.assertEqual(walk(tk.pdf_page(picture)), "pdf_stream_not_read")   # a picture named as page content
        att = tk.pdf_page(b"<< /Length 2 >>\nstream\nq\n\nendstream", [tk.stream_obj(
            b"<< /Type /EmbeddedFile /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >> /Length LEN >>",
            zlib.compress(b"\x00abcd"))])
        self.assertEqual(walk(att), "pdf_filter_not_supported")


class PdfDecoders(unittest.TestCase):
    """The decoders accept only input on which the engine's decoder gives the same bytes."""

    def setUp(self):
        self.w = walker._Walk(walker.Limits(), float("inf"), time.monotonic)

    def a85(self, data):
        out = bytes(walker._pdf_a85(self.w, memoryview(data)))
        self.w.held = 0
        return out

    def test_a85_agrees_with_the_standard_library(self):
        rnd = random.Random(85)
        for n in list(range(1, 30)) + [4096, 100003]:
            raw = bytes(rnd.getrandbits(8) for _ in range(n))
            raw = raw[:n // 2] + bytes(12) + raw[n // 2:]
            self.assertEqual(self.a85(base64.a85encode(raw, wrapcol=50) + b"~>"), raw, n)

    def test_a85_forms_the_engine_reads_differently_are_refused(self):
        for data in (b"!!z!!!~>", base64.a85encode(b"abcdef"), b"uuuuu~>", b"<~" + base64.a85encode(b"abcd") + b"~>"):
            with self.assertRaises(walker.Unscannable):
                self.a85(data)

    def test_hex(self):
        self.assertEqual(bytes(walker._pdf_ahx(self.w, memoryview(b"48 65 6c6c6f>"))), b"Hello")
        self.w.held = 0
        # a line break between pairs stops the engine's decoder: refused, never read differently
        for data in (b"4865\n6c6c6f>", b"48656c6c6f", b"486>"):
            with self.assertRaises(walker.Unscannable):
                walker._pdf_ahx(self.w, memoryview(data))

    def test_flate(self):
        good = zlib.compress(b"hello " * 100)
        self.assertEqual(bytes(walker._pdf_flate(self.w, memoryview(good))), b"hello " * 100)
        self.w.held = 0
        self.assertEqual(bytes(walker._pdf_flate(self.w, memoryview(good[:-4]))), b"hello " * 100)  # no checksum
        self.w.held = 0
        for data in (b"\r" + good, good + zlib.compress(b"x"), tk.deflate_raw(b"hello"), b"xx"):
            with self.assertRaises(walker.Unscannable):
                walker._pdf_flate(self.w, memoryview(data))

    def test_large_streams_are_quick_and_bounded(self):
        import tracemalloc
        for f in ("ASCII85Decode", "ASCIIHexDecode", "FlateDecode"):
            data = tk.pdf_with_stream(os.urandom(8 * MIB), (f,))
            tracemalloc.start()
            t = time.monotonic()
            self.assertIsNone(walker.walk(data, walker.Limits(), strict_errors=True), f)
            secs = time.monotonic() - t
            peak = tracemalloc.get_traced_memory()[1]
            tracemalloc.stop()
            self.assertLess(secs, 3.0, f)
            self.assertLess(peak, 4 * len(data), f)

    def test_lzw_input_is_bounded(self):
        data = tk.pdf_with_stream(b"BT (x) Tj ET " * 10, ("LZWDecode",))
        self.assertIsNone(walk(data))
        big = tk.pdf_page(tk.stream_obj(b"<< /Filter /LZWDecode /Length LEN >>", b"\x80" * (walker.LZW_MAX_INPUT + 1)))
        self.assertEqual(walk(big, max_member=64 * MIB, max_total=256 * MIB, hold=72 * MIB), "pdf_filter_not_supported")


class TextFiles(unittest.TestCase):
    HTML = b"<!DOCTYPE html>\n<html><body><p>hello</p><img src=\"logo.png\"></body></html>\n"
    SVG = b'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>\n'
    XHTML = (b'<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml">'
             b"<head><title>t</title></head><body><p>hello</p></body></html>\n")

    def test_markup_is_not_plain_text(self):
        # a file of its own with markup is a web page, XHTML, SVG or XML: not on the list
        for name, data in (("html", self.HTML), ("svg", self.SVG), ("xhtml", self.XHTML),
                           ("xml", b'<?xml version="1.0"?><order><sku>A-1</sku></order>'),
                           ("comment only", b"<!-- note -->\n"), ("closing tag only", b"text </p> text"),
                           ("after a byte order mark", b"\xef\xbb\xbf<p>hello</p>"),
                           ("after plain lines", b"Order notes\n" * 100 + b"<b>late</b>\n"),
                           ("csv with a tag in a cell", b'sku,notes\nA-1,"<b>bold</b> text"\n')):
            self.assertEqual(walk(data), TYPE, name)
        # the same as an embedded object or a PDF attachment, which are read as files of their own
        attach = tk.pdf_page(b"<< /Length 2 >>\nstream\nq\n\nendstream", [
            tk.stream_obj(b"<< /Type /EmbeddedFile /Filter /FlateDecode /Length LEN >>", zlib.compress(self.HTML))])
        self.assertEqual(walk(attach), TYPE)
        self.assertEqual(walk(tk.doc_with_package(self.SVG)), TYPE)
        # "<" and ">" that start no tag are plain characters
        for data in (b'sku,rule\nA-1,"qty < 5 and > 2"\nA-2,<=3\nA-3,a<5>b\n', b"x < y, y > z, 3<4, 1 <> 2\n",
                     b"=> -> <- << >> <3 <% %>\n"):
            self.assertIsNone(walk(data), data)
        # inside a package, XML parts are markup as the format defines (only data: URIs count there)
        self.assertIsNone(walk(package([("word/a.xml", self.XHTML), ("word/b.svg", self.SVG)])))

    def test_markup_rules(self):
        for data in (b"<img src=\"data:image/png;base64,AAAA\">", b"<p>&#100;ata:x</p>",
                     b"<img src=\"da\nt\ta:image/png;base64,AAAA\">"):
            self.assertEqual(walk(data), TYPE, data)
        for data in (b"From: a@example.com\nMIME-Version: 1.0\n\nhi\n", b"note\nbegin 644 a.bin\nM\n`\nend\n"):
            self.assertEqual(walk(data), "embedded_object", data)
        for name in ("word/a.xml", "word/a.bin"):
            self.assertEqual(walk(package([(name, b"\0<p><img src=\"da\nta:x\"></p>")])), "embedded_data_uri", name)
        # in binary data, only the word itself counts
        self.assertIsNone(walk(package([("word/a.bin", b"\0<<%%BeginData: 12\r\nXI\n\0\0")])))

    def test_data_addresses_only_where_they_are_read(self):
        doc = b'<?xml version="1.0"?><w:document xmlns:w="w"><w:body>%s</w:body></w:document>'
        # the word in a document's text is not an address
        for text in (b"<w:p><w:t>Data: 42</w:t></w:p>", b"<w:t>Metadata: none</w:t>", b"<w:t>(Data: 2023)</w:t>",
                     b"<w:t>see data:image/png;base64,AAAA here</w:t>", b"<d:data:item xmlns:d=\"x\"/>"):
            self.assertIsNone(walk(package([("word/document.xml", doc % text)])), text)
        # an attribute value, a relationship target, a style address, spelled with references or not
        for text in (b'<img src="data:image/png;base64,AAAA"/>', b"<img src=data:x>", b'<img src="  DATA:x"/>',
                     b"<img alt='a' src='d&#97;ta&colon;x'/>", b'<img src="&#x64;ata:x"/>', b'<a href="#" srcset="a 1x, data:x"/>',
                     b"<style>a{background:url(data:x)}</style>", b'<style>a{background:url( "data:x")}</style>',
                     b"<style>@import 'data:text/css,x';</style>", b"<style>a{background:url(&#100;ata:x)}</style>",
                     b"<style>a{background:url&lpar;data:x)}</style>"):
            self.assertEqual(walk(package([("word/document.xml", doc % text)])), "embedded_data_uri", text)
        rels = (b'<Relationships><Relationship Id="rId1" TargetMode="External" Target="data:text/html,x" '
                b'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"/></Relationships>')
        self.assertEqual(walk(package([("word/_rels/document.xml.rels", rels)])), "embedded_data_uri")
        # the same in a large part, with references far from the start
        big = doc % (b"<w:t>x &#38; y</w:t>" * 50000 + b'<img src="&#100;ata:x"/>')
        self.assertEqual(walk(package([("word/document.xml", big)]), max_member=4 * MIB, max_total=8 * MIB, hold=8 * MIB),
                         "embedded_data_uri")

    def test_utf16(self):
        text = "﻿<p>hello</p>".encode("utf-16-le")
        self.assertEqual(walk(text), TYPE)   # not plain UTF-8 or Latin-1 text
        self.assertEqual(walk(package([("a.txt", "﻿<img src=data:x>".encode("utf-16-le"))])), "embedded_data_uri")


class Images(unittest.TestCase):
    def test_trailing_bytes(self):
        for name, img in (("jpeg", tk.JPEG_8x8), ("png", tk.png_image()), ("gif", tk.gif_image()), ("webp", tk.WEBP_8x8),
                          ("mp4", tk.iso_media()), ("heic", tk.heif_image())):
            self.assertIn(walk(img + b"PK\x03\x04junk"), ("trailing_data", "media_unreadable", "embedded_object"), name)
            self.assertIsNotNone(walk(img + BIG_ZIP), name)
            if name in ("jpeg", "png", "gif", "webp"):
                self.assertIsNone(walk(img + b"\0" * 16), name)
                self.assertEqual(walk(img + b"\0" * (walker.PAD_MAX + 1)), "trailing_data", name)

    def test_truncation_is_never_clean(self):
        for name, img in (("jpeg", tk.JPEG_8x8), ("png", tk.png_image()), ("gif", tk.gif_image()), ("webp", tk.WEBP_8x8),
                          ("mp4", tk.iso_media()), ("heic", tk.heif_image())):
            for cut in range(12, len(img)):
                self.assertIsNotNone(walk(img[:cut]), (name, cut))

    def test_metadata_is_bounded(self):
        big_text = [(b"tEXt", b"Comment\0" + b"x" * 1000)] * 10
        self.assertIsNone(walk(tk.png_image(extra=big_text)))
        self.assertEqual(walker.walk(tk.png_image(extra=big_text), walker.Limits(), strict_errors=True), None)
        # every JPEG segment, every GIF extension block and private WebP chunks count too
        segs = b"".join(b"\xff\xf0" + struct.pack(">H", 1002) + b"j" * 1000 for _ in range(10))
        jpeg = tk.JPEG_8x8[:2] + segs + tk.JPEG_8x8[2:]
        control = b"\x21\xf9\x04\x00\x00\x00\x00\x00" * 1300
        gif = tk.gif_image()
        gif = gif[:13 + 6] + control + gif[13 + 6:]
        webp = tk.webp_with_chunks([(b"PSAI", b"p" * 10000)])
        for name, data in (("png", tk.png_image(extra=big_text)), ("jpeg", jpeg), ("gif", gif), ("webp", webp)):
            self.assertIsNone(walk(data), name)
        old = walker.META_MAX
        try:
            walker.META_MAX = 5000
            for name, data in (("png", tk.png_image(extra=big_text)), ("jpeg", jpeg), ("gif", gif), ("webp", webp)):
                self.assertEqual(walk(data), "metadata_too_large", name)
        finally:
            walker.META_MAX = old

    def test_webp_chunks(self):
        self.assertIsNone(walk(tk.webp_with_chunks([(b"PSAI", b"x" * 78), (b"abc1", b"y" * 3)])))
        self.assertEqual(walk(tk.webp_with_chunks([(b"PSAI", b"x" * 77)], pad=b"\x01")), "image_unreadable")
        self.assertEqual(walk(tk.webp_with_chunks([(b"\x00SAI", b"x" * 8)])), "image_unreadable")
        self.assertEqual(walk(tk.webp_with_chunks([(b"PSAI", tk.make_zip([("a.txt", b"hello")]))])), "embedded_object")
        self.assertIsNotNone(walk(tk.webp_with_chunks([(b"PSAI", BIG_ZIP)])))

    def test_metadata_with_data_addresses(self):
        page = b'<html><body><img src="data:application/zip;base64,UEsDBA=="></body></html>'
        note = b"<x:note>Data: taken on site</x:note>"
        p = tk.png_image(4, 4)
        j = tk.JPEG_8x8
        for name, holder in (
            ("webp private chunk", lambda body: tk.webp_with_chunks([(b"PSAI", body)])),
            ("webp XMP chunk", lambda body: tk.webp_with_chunks([(b"XMP ", body)])),
            ("png private chunk", lambda body: p[:33] + tk._png_chunk(b"prVt", body) + p[33:]),
            ("png text chunk", lambda body: p[:33] + tk._png_chunk(b"tEXt", b"Comment\0" + body) + p[33:]),
            ("jpeg comment", lambda body: j[:2] + b"\xff\xfe" + struct.pack(">H", len(body) + 2) + body + j[2:]),
            ("jpeg XMP", lambda body: tk.jpeg_with_xmp(body)),
        ):
            self.assertEqual(walk(holder(page)), "embedded_data_uri", name)
            self.assertIsNone(walk(holder(note)), name)
            # media inside a private chunk is held to the same rule
            self.assertEqual(walk(holder(tk.iso_media(mdat=b"\0" * 2000 + page))), "embedded_data_uri", name)
        # media data anywhere in the file, and a phone's appended video
        self.assertEqual(walk(tk.iso_media(mdat=b"\0" * 2000 + page)), "embedded_data_uri")
        self.assertIsNone(walk(tk.iso_media(mdat=b"\0" * 2000 + note)))
        held = tk.ole2([("WordDocument", tk.doc_plain_fib()), ("Data", b"\0" * 3000 + page)])
        self.assertEqual(walk(tk.motion_photo(tk.iso_media(mdat=held))), "embedded_data_uri")

    def test_phone_trailers(self):
        mp4 = tk.iso_media()
        self.assertIsNone(walk(tk.motion_photo(mp4)))
        self.assertIsNone(walk(tk.motion_photo(mp4, micro=True)))
        sef = [(0x0A01, b"Image_UTC_Data", b"1700000000000"), (0x0A30, b"MotionPhoto_Data", mp4)]
        self.assertIsNone(walk(tk.JPEG_8x8 + tk.sef_trailer(sef)))
        # every byte must be accounted for exactly, and every piece read by its own reader
        for name, data in (
            ("length one more", tk.motion_photo(mp4, len(mp4) + 1)),
            ("offset one less", tk.motion_photo(mp4, len(mp4) - 1, micro=True)),
            ("padding", tk.motion_photo(mp4, padding=b"4")),
            ("not media", tk.motion_photo(b"\x01" * len(mp4))),
            ("cut short", tk.motion_photo(mp4)[:-1]),
            ("no XMP", tk.JPEG_8x8 + mp4),
            ("gap before the blocks", tk.JPEG_8x8 + tk.sef_trailer(sef, gap=b"\x01")),
            ("name", tk.JPEG_8x8 + tk.sef_trailer([(0x0A01, b"Bad Name", b"17")])),
            ("directory size", (tk.JPEG_8x8 + tk.sef_trailer(sef))[:-8] + struct.pack("<I", 99) + b"SEFT"),
        ):
            self.assertEqual(walk(data), "trailing_data", name)
        for name, data in (
            ("media that starts like a web page", tk.motion_photo(tk.iso_media(mdat=b"<html>" + b"\0" * 64))),
            ("a zip in a block", tk.JPEG_8x8 + tk.sef_trailer([(0x0A01, b"Data", tk.make_zip([("a.txt", b"hello")]))])),
            ("a bare zip in a block", tk.JPEG_8x8 + tk.sef_trailer([(0x0A01, b"Data", BIG_ZIP)])),
            ("a document in a block", tk.JPEG_8x8 + tk.sef_trailer([(0x0A01, b"Data", tk.pdf_with_stream(b"BT ET"))])),
        ):
            self.assertIsNotNone(walk(data), name)


class Budgets(unittest.TestCase):
    def test_wall_clock(self):
        t = [0.0]

        def clock():
            t[0] += 1.0
            return t[0]

        lim = walker.Limits(**dict(LIMITS, seconds=5))
        self.assertEqual(walker.walk(package([("a%d" % i, b"x" * 100) for i in range(20)]), lim, clock=clock,
                                     strict_errors=True), "walk_budget")
        self.assertEqual(walker.walk(tk.docx_like(), walker.Limits(**LIMITS), deadline=time.monotonic() - 1),
                         "walk_budget")

    def test_held_memory(self):
        data = package([("a", b"\0" * (50 * KIB))])
        self.assertEqual(walk(data, hold=10 * KIB), "walk_budget")
        self.assertIsNone(walk(data))

    def test_signature_candidates(self):
        data = package([("a.bin", (b"filler " * 10 + b"\x60\xea") * 600)])
        self.assertEqual(walk(data, max_candidates=100), "walk_budget")
        self.assertIsNone(walk(data))

    def test_large_plain_file_is_quick(self):
        data = base64.b64encode(os.urandom(12 * MIB))
        t = time.monotonic()
        self.assertIsNone(walker.walk(data, walker.Limits(), strict_errors=True))
        self.assertLess(time.monotonic() - t, 5.0)

    def test_a_stream_at_the_per_file_limit_fits_the_default_hold(self):
        # the default hold is the per-file limit plus room for the compound file's own tables
        data = tk.ole2([("WordDocument", tk.doc_plain_fib()), ("Data", b"\x01" * (4 * MIB))])
        self.assertIsNone(walker.walk(data, walker.Limits(max_member=4 * MIB), strict_errors=True))


class Fuzz(unittest.TestCase):
    """Fixed seeds, so a failure is reproducible."""

    def samples(self):
        return {
            "docx": tk.docx_like(),
            "folders": tk.folder_docx(),
            "streamed": streamed_package([("a.txt", SMALL), ("b.txt", b"hello " * 300)]),
            "doc": tk.doc_with_package(tk.docx_like()),
            "pdf": tk.pdf_with_stream(b"BT (hello) Tj ET " * 30, ("ASCII85Decode", "FlateDecode")),
            "png": tk.png_image(16, 16),
            "jpeg": tk.JPEG_8x8,
            "mp4": tk.iso_media(),
        }

    def test_truncations_are_never_clean(self):
        rnd = random.Random(6001)
        for name, data in self.samples().items():
            self.assertIsNone(walk(data), name)
            # from 12 bytes on: a shorter prefix can be a few bytes of plain text
            cuts = set(rnd.randrange(12, len(data)) for _ in range(80))
            cuts |= set(range(max(12, len(data) - 80), len(data)))
            for n in sorted(cuts):
                if not data[n:].strip():
                    continue   # only a final line end removed
                self.assertIsNotNone(walk(data[:n]), "%s cut at %d of %d" % (name, n, len(data)))

    def test_added_bytes_are_never_clean(self):
        rnd = random.Random(6002)
        for name, data in self.samples().items():
            for _ in range(20):
                junk = bytes(rnd.getrandbits(8) for _ in range(rnd.randrange(1, 40))).replace(b"\0", b"\1")
                self.assertIsNotNone(walk(junk + data), name + " prefixed")
                self.assertIsNotNone(walk(data + junk + b"PK"), name + " suffixed")

    def test_mutations_never_crash(self):
        rnd = random.Random(6003)
        samples = list(self.samples().values()) + [
            tk.ooxml_encrypted(), tk.pdf_with_stream(b"text", ("LZWDecode",)), tk.ppt_with_theme(), tk.heif_image(),
            tk.gif_image(b"x" * 300), tk.WEBP_8x8,
        ]
        for i in range(1500):
            data = bytearray(rnd.choice(samples))
            for _ in range(rnd.randrange(1, 5)):
                data[rnd.randrange(len(data))] = rnd.getrandbits(8)
            out = walk(bytes(data))
            self.assertTrue(out is None or out in walker.REASONS, "%d: %r" % (i, out))

    def test_header_field_mutations_in_a_package_are_never_clean(self):
        data = package([("a.txt", SMALL), ("b.txt", b"hello")])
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
                fmt = "<H" if (at - e) in (8, 10) else "<I"
                v = struct.unpack_from(fmt, d, at)[0]
                struct.pack_into(fmt, d, at, (v + delta) % (1 << (16 if fmt == "<H" else 32)))
                self.assertIsNotNone(walk(bytes(d)), "field at %d delta %d" % (at, delta))


if __name__ == "__main__":
    unittest.main()
