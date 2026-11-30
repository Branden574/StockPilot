"""The content walker: the service's own reading of a file before it may answer `clean`.

`clean` needs three things: the engine answered with no alert of any kind, the
file's type is on the allow-list below, and the strict reader for that type
accounts for the whole file. Accounting for the whole file means: every byte
belongs to a structure the reader understands, every part the engine would
unpack is within the engine's limits and is read the same way by the engine and
by this reader, nothing is encrypted, and nothing nested is outside the
allow-list. Anything else is a reason, and the service answers `unscannable`.
When in doubt, the walker answers a reason.

Allow-list for the uploaded file itself: JPEG, PNG, GIF, WebP, ISO base media
files (HEIC, HEIF, AVIF, MP4, MOV), PDF, Office Open XML packages (Word, Excel
and PowerPoint documents, their templates and macro-enabled variants), Office
97-2003 compound files (Word, Excel, PowerPoint), and plain text (UTF-8, ASCII
or 8-bit text, CSV).

Pure standard library, no I/O, and budgeted in time, unpacked bytes, held
memory, members and depth. `walk(data, limits)` returns None or one reason word
from REASONS.
"""

import array
import binascii
import bisect
import re
import struct
import sys
import time
import zlib

MIB = 1024 * 1024

REASONS = (
    "type_not_supported",            # the file, or a part inside it, is not a type on the allow-list
    "trailing_data",                 # bytes after the end of the file's own structure
    "image_unreadable",              # an image whose structure does not read to its end
    "media_unreadable",              # an ISO media file whose box tree does not account for the file
    "metadata_too_large",            # more image metadata than the stated bound
    "embedded_object",               # a file or container the engine would unpack from inside another part
    "embedded_data_uri",             # markup with a data: address where one is read (character references included)
    "macros",                        # Office macros
    "engine_partial_read",           # a part the engine would read only in part
    "archive_unreadable",            # a package or compound file that is not one complete, consistent structure
    "archive_format_not_supported",  # a package or compound-file form the walker does not read itself
    "archive_member_too_large",      # a part whose real unpacked size is over the engine's per-file limit
    "archive_too_large",             # all unpacked bytes together are over the budget
    "too_many_members",              # more parts than the engine's file limit
    "archive_too_deep",              # parts nested deeper than the engine's recursion limit
    "encrypted",                     # content that needs a password
    "pdf_structure",                 # a PDF the tokenizer cannot read to its end, or reads differently from the engine
    "pdf_length_mismatch",           # a stream whose length and the engine's stream end disagree
    "pdf_filter_ambiguous",          # the engine and a reader would apply different filters
    "pdf_filter_not_supported",      # a filter, parameter or predictor the walker does not decode exactly
    "pdf_filter_error",              # a stream that does not decode exactly under its filters
    "pdf_stream_not_read",           # a stream that is not read, other than picture data used as a picture
    "pdf_javascript",                # PDF JavaScript the engine would not read the way a reader does
    "pdf_xfa",                       # an XFA form
    "pdf_too_many_objects",          # more objects than are read
    "walk_budget",                   # the walk ran out of time or memory
)

TYPE = "type_not_supported"
UNREADABLE = "archive_unreadable"
NOT_SUPPORTED = "archive_format_not_supported"
TOO_LARGE = "archive_member_too_large"
EMBEDDED = "embedded_object"
P_STRUCT = "pdf_structure"

PAD_MAX = 4096          # zero bytes allowed after an image's end (measured: see NOTES)
META_MAX = 8 * MIB      # image metadata (APPn/COM segments, ancillary chunks, extensions) per file


class Unscannable(Exception):
    def __init__(self, reason):
        Exception.__init__(self, reason)
        self.reason = reason


class Limits(object):
    """Budgets. The first four are read from the engine's own settings."""

    def __init__(self, max_member=64 * MIB, max_total=256 * MIB, max_files=1000, max_depth=8,
                 hold=None, seconds=20.0, max_candidates=500000):
        self.max_member = max_member        # MaxFileSize
        self.max_total = max_total          # MaxScanSize
        self.max_files = max_files          # MaxFiles
        self.max_depth = max_depth          # MaxRecursion
        self.hold = max_member + 8 * MIB if hold is None else hold  # unpacked bytes held in memory at once
        self.seconds = seconds              # wall clock for one walk
        self.max_candidates = max_candidates  # signature hits examined in one walk


def walk(data, limits, deadline=None, clock=time.monotonic, strict_errors=False):
    """Walk `data` (bytes or bytearray). Returns None or a reason word.

    Any unexpected error inside the walk is answered as `archive_unreadable`
    (fail closed); `strict_errors` re-raises instead, for tests.
    """
    end = clock() + limits.seconds
    if deadline is not None:
        end = min(end, deadline)
    w = _Walk(limits, end, clock)
    try:
        w.obj(data, 0, len(data), 0, TOP)
    except Unscannable as e:
        return e.reason
    except MemoryError:
        return "walk_budget"
    except RecursionError:
        return "archive_too_deep"
    except Exception:
        if strict_errors:
            raise
        return UNREADABLE
    return None


# ------------------------------------------------------------------- kinds

K_JPEG, K_PNG, K_GIF, K_WEBP, K_ISO, K_PDF, K_ZIP, K_OLE2, K_TEXT, K_DATA, K_OTHER = range(11)
KIND_NAMES = ("jpeg", "png", "gif", "webp", "isobmff", "pdf", "zip", "ole2", "text", "data", "other")

# Contexts: where an object sits decides which kinds it may be.
TOP, MEMBER, STREAM, RAWONLY, PDFSTREAM = range(5)
_ANY_PART = frozenset((K_JPEG, K_PNG, K_GIF, K_WEBP, K_ISO, K_PDF, K_ZIP, K_OLE2, K_TEXT, K_DATA))
_ALLOWED = {
    TOP: frozenset((K_JPEG, K_PNG, K_GIF, K_WEBP, K_ISO, K_PDF, K_ZIP, K_OLE2, K_TEXT)),
    MEMBER: _ANY_PART,      # a member of an Office Open XML package
    STREAM: _ANY_PART,      # a stream of a compound file that the engine reads as a file of its own
    RAWONLY: frozenset((K_JPEG, K_PNG, K_GIF, K_WEBP, K_ISO, K_TEXT, K_DATA)),  # read as raw bytes in place
    PDFSTREAM: frozenset((K_JPEG, K_TEXT, K_DATA)),  # a decoded PDF stream that is not an embedded file
}

LFH = b"PK\x03\x04"
CDH = b"PK\x01\x02"
EOCD = b"PK\x05\x06"
DDS = b"PK\x07\x08"
Z64_LOCATOR = b"PK\x06\x07"
OLE2 = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
PNG_SIG = b"\x89PNG\r\n\x1a\n"

_TEXT_BAD = re.compile(rb"[\x00-\x08\x0e-\x1f]")   # NUL and C0 controls other than \t \n \v \f \r
_NONZERO = re.compile(rb"[^\x00]")


def _at(buf, lo, hi, off, sig):
    a = lo + off if off >= 0 else hi + off
    return a >= lo and a + len(sig) <= hi and buf.startswith(sig, a, hi)


# Types the engine recognises by their first bytes and then unpacks, decodes, or
# parses as programs. None of them is on the allow-list, anywhere in a file.
_OTHER_AT = (
    (0, b"MZ"), (0, b"\x7fELF"),
    (0, b"\xfe\xed\xfa\xce"), (0, b"\xfe\xed\xfa\xcf"), (0, b"\xce\xfa\xed\xfe"), (0, b"\xcf\xfa\xed\xfe"),
    (0, b"\xca\xfe\xba\xbe"), (0, b"\xca\xfe\xba\xbf"),
    (0, b"\x1f\x8b"), (0, b"BZh"), (0, b"\xfd7zXZ\x00"), (0, b"7z\xbc\xaf\x27\x1c"), (0, b"Rar!"), (0, b"RE~^"),
    (0, b"\x60\xea"), (0, b"MSCF"), (0, b"ISc("), (0, b"ITSF"), (0, b"SZDD"), (0, b"KWAJ"),
    (0, b"\x78\x9f\x3e\x22"), (0, b"\xb6\xb9\xac\xae\xfe\xff\xff\xff"),
    (0, b"(This file must be converted with BinHex"), (0, b"#@~^"), (0, b"begin "), (0, b"{\\rt"),
    (0, b"FWS"), (0, b"CWS"), (0, b"ZWS"), (0, b"xar!"),
    (0, b"070701"), (0, b"070702"), (0, b"070707"), (0, b"\x71\xc7"), (0, b"\xc7\x71"),
    (0, b"EGGA"), (0, b"ALZ\x01"), (0, b"!<arch>\n"), (0, b"\x4c\x00\x00\x00\x01\x14\x02\x00"),
    (0, b"HWP Document File"), (0, bytes.fromhex("e4525c7b8cd8a74daeb15378d02996d3")), (0, b"[aliases]"),
    (0, b"\x28\xb5\x2f\xfd"), (0, b"\x04\x22\x4d\x18"), (0, b"\x02\x21\x4c\x18"), (0, b"LZIP"),
    (0, b"\x89LZO\x00\r\n\x1a\n"), (0, b"hsqs"), (0, b"sqsh"), (0, b"MSWIM\x00\x00\x00"), (7, b"**ACE**"),
    (20, b"\xdc\xa7\xc4\xfd"), (0, b"SIT!"), (0, b"StuffIt "), (0, b"\xed\xab\xee\xdb"),
    (0, b"\x1f\x9d"), (0, b"\x1f\x1e"), (0, b"\x1f\xa0"),
    (257, b"ustar"), (512, b"EFI PART"), (1024, b"H+\x00\x04"), (1024, b"HX\x00\x05"), (4, OLE2),
    (0x8001, b"CD001"), (0x8801, b"CD001"), (0x9001, b"CD001"), (-512, b"koly"), (510, b"\x55\xaa"),
)
_PYC_PREFIX = frozenset(bytes.fromhex(h) for h in (
    "0209", "0309", "892e", "0417", "994e", "fcc4", "fdc4", "87c6", "88c6", "2aeb", "2beb", "2ded", "2eed",
    "3bf2", "3cf2", "45f2", "59f2", "63f2", "6df2", "6ef2", "77f2", "81f2", "8bf2", "8cf2", "95f2", "9ff2",
    "a9f2", "b3f2", "b4f2", "c7f2", "d1f2", "d2f2", "dbf2", "e5f2", "eff2", "f9f2", "03f3", "04f3", "0af3",
    "b80b", "c20b", "cc0b", "d60b", "e00b", "ea0b", "f40b", "f50b", "ff0b", "090c", "130c", "1d0c", "1f0c",
    "270c", "3b0c", "450c", "4f0c", "580c", "620c", "6c0c", "760c", "800c", "8a0c", "940c", "9e0c", "b20c",
    "bc0c", "c60c", "d00c", "da0c", "e40c", "ee0c", "f80c", "020d", "0c0d", "160d", "f00d", "0001", "5001"))
_LZH = re.compile(rb"-(?:l[hz][0-9a-z]|pm0)-")
_XML_OFFICE = re.compile(rb"<(?:[^\x00]:)?(?:Workbook|wordDocument)|progid=\"Word\.Document\"\?>")
_SIS = re.compile(rb"\x19\x04\x00\x10")


def _engine_type(buf, lo, hi):
    """True when the engine would give buf[lo:hi] a type it unpacks, decodes or runs."""
    for off, sig in _OTHER_AT:
        if _at(buf, lo, hi, off, sig):
            return True
    n = hi - lo
    if n >= 4 and buf[lo + 2:lo + 4] == b"\r\n" and (bytes(buf[lo:lo + 2]) in _PYC_PREFIX or
                                                     buf[lo + 1] in (0x0D, 0x0E)):
        return True
    if n >= 7 and _LZH.match(buf, lo + 2, lo + 7):
        return True
    if n >= 512 and _tar_checksum_ok(bytes(buf[lo:lo + 512])):
        return True
    if buf.find(b"\x00BEA01", lo, min(hi, lo + 32768 + 6)) >= 0:
        return True
    if _at(buf, lo, hi, 0, b"ER") and _at(buf, lo, hi, 512, b"PM\x00\x00"):
        return True
    if _SIS.search(buf, lo + 8, min(hi, lo + 16)):
        return True
    if _at(buf, lo, hi, 0, b'<?xml version="1.0"') and _XML_OFFICE.search(buf, lo, min(hi, lo + 1100)):
        return True
    if (_at(buf, lo, hi, 0, b'\xef\xbb\xbf<?xml version="1.0"') or _at(buf, lo, hi, 0, b'<?xml version="1.0"')) \
            and buf.find(b"<HWPML", lo, min(hi, lo + 65536)) >= 0:
        return True
    if n >= 13 and buf[lo] == 0x5D:   # LZMA alone
        dic = struct.unpack_from("<I", buf, lo + 1)[0]
        if dic and dic & (dic - 1) == 0 and 4096 <= dic <= (1 << 30):
            return True
    if n >= 4 and buf[lo + 1:lo + 4] == b"\x2a\x4d\x18" and 0x50 <= buf[lo] <= 0x5F:
        return True
    return False


def _tar_checksum_ok(h):
    field = h[148:156]
    digits = field.strip(b" \x00")
    if not digits or any(c not in b"01234567" for c in digits):
        return False
    want = int(digits, 8)
    if want == 0:
        return False
    total = sum(h[:148]) + 8 * 32 + sum(h[156:512])
    return want == total and h[0] != 0


def classify(buf, lo, hi, text_scan=True):
    """The kind of buf[lo:hi]. Without `text_scan`, text and data are both K_DATA (no full scan)."""
    if _at(buf, lo, hi, 0, b"\xff\xd8\xff"):
        return K_JPEG
    if _at(buf, lo, hi, 0, PNG_SIG):
        return K_PNG
    if _at(buf, lo, hi, 0, b"GIF87a") or _at(buf, lo, hi, 0, b"GIF89a"):
        return K_GIF
    if _at(buf, lo, hi, 0, b"%PDF-"):
        return K_PDF
    if _at(buf, lo, hi, 0, LFH) or _at(buf, lo, hi, 0, EOCD):
        return K_ZIP
    if _at(buf, lo, hi, 0, OLE2):
        return K_OLE2
    if _engine_type(buf, lo, hi):
        return K_OTHER
    if _at(buf, lo, hi, 0, b"RIFF") and _at(buf, lo, hi, 8, b"WEBP"):
        return K_WEBP
    if _at(buf, lo, hi, 4, b"ftyp"):
        return K_ISO
    if text_scan and not _TEXT_BAD.search(buf, lo, hi):
        return K_TEXT
    return K_DATA


# Signatures the engine looks for at any offset inside a file and then unpacks
# from there (self-extractors, installers, disk images, an Adobe XDP form).
_ANYWHERE = (
    b"Rar!\x1a\x07\x00", b"Rar!\x1a\x07\x01\x00", b"7z\xbc\xaf\x27\x1c", b"MSCF\x00\x00\x00\x00",
    bytes.fromhex("efbeadde4e756c6c736f6674496e7374"),
    bytes.fromhex("a3484bbe986c4aa9994c530a86d6487d41553321454130"),
    b"InstallShield\x00", b"<xdp:xdp", b"\x01CD001",
)
_PDF_ANYWHERE = re.compile(rb"%(?:PDF|pdf)-[\s\S]\.")

# Markup: the start of a tag, a comment, a declaration or a processing instruction, as an HTML or
# XML parser reads it. A file of its own (the top level, a PDF attachment, an embedded file) with
# any markup is a web page, XHTML, SVG or other XML, not plain text on the list. Inside other files
# (package parts, streams, a GIF), markup may hold no data: address where an address is read.
_MARKUP = re.compile(rb"<[A-Za-z!?/]")
_DATA = rb"[Dd][\t\n\r]*[Aa][\t\n\r]*[Tt][\t\n\r]*[Aa]"   # a URL parser drops tabs and line ends anywhere
# the scheme word itself (not the end of a longer word, as in "Metadata:" or a "%%BeginData:" comment)
_DATA_WORD = re.compile(rb"(?<![0-9A-Za-z])" + _DATA + rb"[\x00\t\n\x0c\r ]*:")
# Where an address is read outside a tag: after a style function that takes one, or an import.
_ADDRESS_BEFORE = re.compile(rb"(?i)(?:(?:url|src|image|image-set|-webkit-image-set|cross-fade)[\x00\t\n\x0c\r ]*\("
                             rb"|@import)[\x00\t\n\x0c\r \"']*\Z")
_VALUE_START = re.compile(rb"=[\x00\t\n\x0c\r ]*[\"']?[\x00\t\n\x0c\r ]*\Z")
_TAG_TOKENS = re.compile(rb"[\"'>]")
# Character references that can spell the scheme, a colon, a parenthesis or the white space a URL
# parser drops; quotes and angle brackets become a neutral character so they open nothing.
_CHARREF_ANY = re.compile(rb"&(?:#|(?i:colon|tab|newline|lpar|quot|apos);)")
_CHARREF = re.compile(rb"&#(?:[xX]0*([0-9A-Fa-f]{1,8})|0*([0-9]{1,10}));?|&((?i:colon|tab|newline|lpar|quot|apos));")
_NAMED_REF = {b"colon": b":", b"tab": b"\t", b"newline": b"\n", b"lpar": b"(", b"quot": b"_", b"apos": b"_"}
_REF_KEEP = frozenset(b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz:(\t\n\r\x0c ")
CHARREF_WINDOW = 4 * MIB
CHARREF_LOOKBACK = 64 * 1024
_MIME = re.compile(rb"(?im)^[ \t]*(?:mime-version|content-transfer-encoding)[ \t]*:")
_UUE = re.compile(rb"(?m)^begin(?:-base64)? [0-7]{3,4} \S")

# A file read as ISO media must not start like a web page.
_HTML_START = re.compile(
    rb"(?i)<(?:a[\x00\t\n\x0b\x0c\r ]*href|(?:html|head|body|iframe|img|object|script|table|style|meta|svg|embed"
    rb"|frame|frameset|applet|link|form|base)(?=[\x00\t\n\x0b\x0c\r />]))|<!doctype[\x00\t\n\x0b\x0c\r ]+html|<%@")
HTML_SNIFF = 1024


def _charref_sub(m):
    if m.group(3):
        return _NAMED_REF[m.group(3).lower()]
    try:
        v = int(m.group(1), 16) if m.group(1) is not None else int(m.group(2))
    except ValueError:
        return b"_"
    return bytes((v,)) if v in _REF_KEEP else b"_"


def _in_attribute_value(view, lo, i):
    """Whether view[i] sits in an attribute value of the tag that holds it."""
    lt = view.rfind(b"<", lo, i)
    if lt < 0 or lt + 1 >= i:
        return False
    c = view[lt + 1]
    if not (0x41 <= c <= 0x5A or 0x61 <= c <= 0x7A):
        return False   # a comment, a declaration, a closing tag or a plain "<"
    quote = None
    for t in _TAG_TOKENS.finditer(view, lt + 1, i):
        c = view[t.start()]
        if quote is not None:
            if c == quote:
                quote = None
        elif c == 0x3E:
            return False   # the tag ended before i
        else:
            quote = c
    return quote is not None or bool(_VALUE_START.search(view, max(lt, i - 64), i))


# PDF objects outside a PDF: text or data that a lenient PDF reader would open as a PDF is refused.
_PDF_OBJ = re.compile(rb"\d[\x00\t\n\x0c\r ]+\d+[\x00\t\n\x0c\r ]*obj")


_HELD_AS_DATA = frozenset((K_JPEG, K_PNG, K_GIF, K_WEBP, K_ISO, K_PDF))


def _no_pdf_body(buf, lo, hi):
    if buf.find(b"obj", lo, hi) >= 0 and _PDF_OBJ.search(buf, lo, hi):
        raise Unscannable(P_STRUCT)


# ---------------------------------------------------------------------- walk


class _Walk(object):
    def __init__(self, limits, deadline, clock):
        self.lim = limits
        self.deadline = deadline
        self.clock = clock
        self.total = 0
        self.files = 0
        self.held = 0
        self.candidates = 0
        self.ticks = 0

    # -- budgets

    def tick(self):
        if self.clock() > self.deadline:
            raise Unscannable("walk_budget")

    def light_tick(self):
        self.ticks += 1
        if self.ticks & 255 == 0:
            self.tick()

    def finds(self, buf, sig, lo, hi):
        o = buf.find(sig, lo, hi)
        while o >= 0:
            self.candidates += 1
            if self.candidates > self.lim.max_candidates:
                raise Unscannable("walk_budget")
            self.light_tick()
            yield o
            o = buf.find(sig, o + 1, hi)

    def add_total(self, n):
        self.total += n
        if self.total > self.lim.max_total:
            raise Unscannable("archive_too_large")

    def count_file(self):
        self.files += 1
        if self.files > self.lim.max_files:
            raise Unscannable("too_many_members")

    def take(self, n):
        if self.held + n > self.lim.hold:
            raise Unscannable("walk_budget")
        self.held += n

    def part(self, content, depth, ctx):
        """Walk an unpacked part the walker holds in memory, and release it."""
        try:
            self.count_file()
            self.add_total(len(content))
            self.obj(content, 0, len(content), depth, ctx)
        finally:
            self.held -= len(content)

    # -- one object

    def obj(self, buf, lo, hi, depth, ctx):
        """Walk one object, buf[lo:hi], that sits in context `ctx`."""
        self.tick()
        if depth > self.lim.max_depth:
            raise Unscannable("archive_too_deep")
        kind = classify(buf, lo, hi)
        if kind not in _ALLOWED[ctx]:
            raise Unscannable(TYPE)
        if kind == K_ZIP:
            self.ooxml(buf, lo, hi, depth)
        elif kind == K_OLE2:
            self.ole2(buf, lo, hi, depth, ctx)
        else:
            self.embedded(buf, lo, hi, depth, kind, walk_singles=ctx in (STREAM, RAWONLY))
            if kind == K_JPEG:
                self.jpeg(buf, lo, hi, depth)
            elif kind == K_PNG:
                self.png(buf, lo, hi)
            elif kind == K_GIF:
                self.gif(buf, lo, hi)
            elif kind == K_WEBP:
                self.webp(buf, lo, hi)
            elif kind == K_ISO:
                self.iso(buf, lo, hi)
            elif kind == K_PDF:
                _Pdf(self, buf, lo, hi, depth).run()
            elif kind == K_TEXT:
                if ctx == TOP and (buf.startswith(b"%!", lo, hi) or _MARKUP.search(buf, lo, hi)):
                    raise Unscannable(TYPE)   # a PostScript program or markup is not plain text
                _no_pdf_body(buf, lo, hi)
                self.markup_checks(buf, lo, hi)
            elif kind == K_DATA:
                _no_pdf_body(buf, lo, hi)
                if self.data_address(buf, lo, hi):
                    raise Unscannable("embedded_data_uri")
                self.utf16_checks(buf, lo, hi)
            if kind in _HELD_AS_DATA:
                # every byte of an image, a media file or a PDF, metadata and media data included,
                # is held to the rules for data
                if kind != K_PDF:
                    _no_pdf_body(buf, lo, hi)
                if self.data_address(buf, lo, hi):
                    raise Unscannable("embedded_data_uri")

    def utf16_checks(self, buf, lo, hi):
        """UTF-16 text (with a byte order mark) is read as text."""
        head = bytes(buf[lo:lo + 2])
        if head in (b"\xff\xfe", b"\xfe\xff") and (hi - lo) % 2 == 0:
            if hi - lo > self.lim.max_member:
                raise Unscannable(TOO_LARGE)
            text = bytes(buf[lo + 2:hi]).decode("utf-16-le" if head == b"\xff\xfe" else "utf-16-be", "replace")
            data = text.encode("utf-8", "replace")
            self.markup_checks(data, 0, len(data))

    def markup_checks(self, buf, lo, hi):
        """Text inside another file: no data: address where markup reads one, no mail message,
        encoded attachment or encoded script."""
        if self.data_address(buf, lo, hi):
            raise Unscannable("embedded_data_uri")
        if _MIME.search(buf, lo, hi) or _UUE.search(buf, lo, hi) or buf.find(b"#@~^", lo, hi) >= 0:
            raise Unscannable(EMBEDDED)

    def data_address(self, buf, lo, hi):
        """Whether markup in buf[lo:hi] holds a data: address where one is read: in an attribute
        value (a relationship target included) or after a style function that takes an address.
        Character references are read first. The word in plain text ("Data:", "Metadata:") is not
        an address."""
        if not _MARKUP.search(buf, lo, hi):
            return False
        if self.data_address_in(buf, lo, hi):
            return True
        if not _CHARREF_ANY.search(buf, lo, hi):
            return False
        # again with character references read, a window at a time (each with the 64 KiB before it)
        s = lo
        while s < hi:
            a, b = max(lo, s - CHARREF_LOOKBACK), min(hi, s + CHARREF_WINDOW)
            self.take(b - a)
            try:
                view = _CHARREF.sub(_charref_sub, bytes(buf[a:b]))
                if self.data_address_in(view, 0, len(view)):
                    return True
            finally:
                self.held -= b - a
            s = b
        return False

    def data_address_in(self, view, lo, hi):
        for m in self.finds_re(_DATA_WORD, view, lo, hi):
            i = m.start()
            if _in_attribute_value(view, lo, i) or _ADDRESS_BEFORE.search(view, max(lo, i - 64), i):
                return True
        return False

    def finds_re(self, rx, buf, lo, hi):
        """Matches of `rx`, each counted against the walk's budgets."""
        for m in rx.finditer(buf, lo, hi):
            self.candidates += 1
            if self.candidates > self.lim.max_candidates:
                raise Unscannable("walk_budget")
            self.light_tick()
            yield m

    # -- what the engine finds inside any object

    def embedded(self, buf, lo, hi, depth, kind, walk_singles=False, single_ok=None, pdf_ok=None):
        """Refuse any file the engine would find at an offset and unpack on its own.

        A zip local header the engine would unpack as a single entry is walked
        when `walk_singles` is set or `single_ok(offset)` says so; otherwise the
        file is refused. `pdf_ok(offset)` marks a PDF start the caller reads.
        """
        for sig in _ANYWHERE:
            if buf.find(sig, lo, hi) >= 0:
                raise Unscannable("pdf_xfa" if sig == b"<xdp:xdp" else EMBEDDED)
        for o in self.finds(buf, b"\x60\xea", lo, hi):
            # the engine's self-extractor pattern, then the checks its ARJ reader makes first
            if o + 11 <= hi and buf[o + 10] == 2 and buf[o + 9] in (0, 1, 2):
                size = struct.unpack_from("<H", buf, o + 2)[0]
                if 0 < size <= 2600 and o + 4 + size <= hi and 30 <= buf[o + 4] <= size:
                    raise Unscannable(EMBEDDED)
        for o in self.finds(buf, b"PE\x00\x00", lo, hi):
            if o - 62 >= lo and buf.find(b"MZ", max(lo, o - 302), o - 60) >= 0:
                raise Unscannable(EMBEDDED)
        if kind != K_PDF:
            m = _PDF_ANYWHERE.search(buf, lo + 1, hi)
            while m:
                if pdf_ok is None or not pdf_ok(m.start()):
                    raise Unscannable(EMBEDDED)
                self.light_tick()
                m = _PDF_ANYWHERE.search(buf, m.start() + 1, hi)
        if buf.find(b"\x00BEA01", lo + 1, min(hi, lo + 32768 + 6)) >= 0 or \
                _at(buf, lo, hi, 510, b"\x55\xaa") or _at(buf, lo, hi, -512, b"koly"):
            raise Unscannable(EMBEDDED)
        directory = None
        for o in self.finds(buf, LFH, lo + 1, hi):
            single = _engine_single(buf, o, hi)
            if single is None:
                if directory is None:
                    directory = buf.find(CDH, lo, hi) >= 0 or buf.find(EOCD, lo, hi) >= 0
                if _entry_like(buf, o, hi, directory):
                    raise Unscannable(UNREADABLE)   # an entry other zip readers take as one must read as one
                continue
            if walk_singles or (single_ok is not None and single_ok(o)):
                self.single(buf, single, depth + 1)
            else:
                raise Unscannable(EMBEDDED)

    def single(self, buf, single, depth):
        """One zip entry the engine unpacks on its own from a local header, with no directory."""
        ds, csize, usize, method, flags = single
        _member_kind(flags, method)   # only stored or deflated, unencrypted entries
        if method == 0:
            if csize > self.lim.max_member:
                raise Unscannable(TOO_LARGE)
            self.count_file()
            self.add_total(csize)
            self.obj(buf, ds, ds + csize, depth, MEMBER)
            return
        content = self.inflate(buf, ds, ds + csize, exact=False)
        if content is None:
            return  # an entry that does not inflate holds no part
        self.part(content, depth, MEMBER)

    # -- images

    def jpeg(self, buf, lo, hi, depth):
        end, meta, mpf, xmp = self.jpeg_image(buf, lo, hi)
        first_end = end
        if mpf is not None:
            for off, size in _mpf_entries(buf, mpf):
                a = mpf[0] + off
                if a < end or a > hi or _NONZERO.search(buf, end, a):
                    raise Unscannable("image_unreadable")
                if not _at(buf, a, hi, 0, b"\xff\xd8\xff"):
                    raise Unscannable("image_unreadable")
                e, m2, _mpf, _xmp = self.jpeg_image(buf, a, hi)
                if e != a + size:
                    raise Unscannable("image_unreadable")
                end = e
                meta += m2
        if meta > META_MAX:
            raise Unscannable("metadata_too_large")
        if end < hi and (hi - end > PAD_MAX or _NONZERO.search(buf, end, hi)):
            self.jpeg_trailer(buf, first_end, end, hi, xmp, depth)

    def jpeg_trailer(self, buf, first_end, end, hi, xmp, depth):
        """Bytes after a JPEG's images: only a phone trailer whose documented layout accounts for
        every byte to the end of the file, each piece read by its own reader; otherwise
        `trailing_data`."""
        if hi - end >= 32 and buf.startswith(b"SEFT", hi - 4, hi):
            for a, b in _sef_blocks(buf, end, hi):
                self.trailer_piece(buf, a, b, depth, None)
            return
        if _motion_photo_video(buf, xmp, first_end, end, hi):
            self.trailer_piece(buf, end, hi, depth, K_ISO)
            return
        raise Unscannable("trailing_data")

    def trailer_piece(self, buf, a, b, depth, want):
        if a >= b:
            return
        if want is not None and classify(buf, a, b, text_scan=False) != want:
            raise Unscannable("trailing_data")
        self.count_file()
        self.add_total(b - a)
        self.obj(buf, a, b, depth + 1, RAWONLY)

    def jpeg_image(self, buf, lo, hi):
        """One JPEG from SOI to EOI. Returns (end, metadata bytes, MPF segment span or None,
        XMP packet span or None)."""
        p = lo + 2
        meta = 0
        mpf = xmp = None
        seen_frame = seen_scan = False
        while True:
            self.light_tick()
            if p >= hi or buf[p] != 0xFF:
                raise Unscannable("image_unreadable")
            while p < hi and buf[p] == 0xFF:
                p += 1
            if p >= hi:
                raise Unscannable("image_unreadable")
            m = buf[p]
            p += 1
            if m == 0xD9:
                if not seen_scan:
                    raise Unscannable("image_unreadable")
                return p, meta, mpf, xmp
            if m < 0xC0 or 0xD0 <= m <= 0xD8:
                raise Unscannable("image_unreadable")
            if p + 2 > hi:
                raise Unscannable("image_unreadable")
            seglen = struct.unpack_from(">H", buf, p)[0]
            if seglen < 2 or p + seglen > hi:
                raise Unscannable("image_unreadable")
            body, p = p + 2, p + seglen
            meta += seglen   # every segment counts toward the metadata bound
            if 0xE0 <= m <= 0xEF or m == 0xFE:
                if m == 0xE2 and mpf is None and buf.startswith(b"MPF\x00", body, p):
                    mpf = (body + 4, p)
                elif m == 0xE1 and xmp is None and buf.startswith(_XMP_HEAD, body, p):
                    xmp = (body + len(_XMP_HEAD), p)
            elif m in _SOF:
                seen_frame = True
            elif m == 0xDA:
                if not seen_frame:
                    raise Unscannable("image_unreadable")
                seen_scan = True
                e = _JPEG_SCAN_END.search(buf, p, hi)
                if not e:
                    raise Unscannable("image_unreadable")
                p = e.start()

    def png(self, buf, lo, hi):
        p = lo + 8
        meta = 0
        state = 0          # 0: before the image data, 1: in it, 2: after it
        first = True
        seen_header = False
        while True:
            self.light_tick()
            if p + 12 > hi:
                raise Unscannable("image_unreadable")
            length, ctype = struct.unpack_from(">I4s", buf, p)
            end = p + 12 + length
            if length > 0x7FFFFFFF or end > hi or not ctype.isalpha():
                raise Unscannable("image_unreadable")
            if zlib.crc32(memoryview(buf)[p + 4:p + 8 + length]) != struct.unpack_from(">I", buf, end - 4)[0]:
                raise Unscannable("image_unreadable")
            if first and ctype == b"CgBI":
                pass
            elif ctype == b"IHDR":
                if seen_header or length != 13:
                    raise Unscannable("image_unreadable")
                seen_header = True
            elif not seen_header:
                raise Unscannable("image_unreadable")
            elif ctype == b"IDAT":
                if state == 2:
                    raise Unscannable("image_unreadable")
                state = 1
            else:
                if state == 1:
                    state = 2
                if ctype == b"IEND":
                    if length or state == 0:
                        raise Unscannable("image_unreadable")
                    p = end
                    break
                if ctype == b"PLTE":
                    pass
                elif 0x41 <= ctype[0] <= 0x5A:
                    raise Unscannable("image_unreadable")   # a critical chunk the reader does not know
                elif ctype != b"fdAT":
                    meta += length
            first = False
            p = end
        if meta > META_MAX:
            raise Unscannable("metadata_too_large")
        _tail(buf, p, hi)

    def gif(self, buf, lo, hi):
        p = lo + 6
        if p + 7 > hi:
            raise Unscannable("image_unreadable")
        packed = buf[p + 4]
        p += 7
        if packed & 0x80:
            p += 3 << ((packed & 7) + 1)
        meta = images = 0
        while True:
            if p >= hi:
                raise Unscannable("image_unreadable")
            b = buf[p]
            p += 1
            if b == 0x3B:
                break
            if b == 0x2C:
                if p + 9 > hi:
                    raise Unscannable("image_unreadable")
                packed = buf[p + 8]
                p += 9
                if packed & 0x80:
                    p += 3 << ((packed & 7) + 1)
                if p >= hi or not 1 <= buf[p] <= 12:
                    raise Unscannable("image_unreadable")
                p, _n = self.sub_blocks(buf, p + 1, hi)
                images += 1
            elif b == 0x21:
                if p >= hi:
                    raise Unscannable("image_unreadable")
                p, n = self.sub_blocks(buf, p + 1, hi)
                meta += n   # every extension block counts toward the metadata bound
            else:
                raise Unscannable("image_unreadable")
        if not images:
            raise Unscannable("image_unreadable")
        if meta > META_MAX:
            raise Unscannable("metadata_too_large")
        self.markup_checks(buf, lo, hi)
        _tail(buf, p, hi)

    def sub_blocks(self, buf, p, hi):
        total = 0
        while True:
            if p >= hi:
                raise Unscannable("image_unreadable")
            n = buf[p]
            p += 1
            if n == 0:
                return p, total
            p += n
            total += n
            if p > hi:
                raise Unscannable("image_unreadable")
            self.light_tick()

    def webp(self, buf, lo, hi):
        size = struct.unpack_from("<I", buf, lo + 4)[0] if hi - lo >= 12 else 0
        end = lo + 8 + size
        if size < 4 or end > hi or size & 1:
            raise Unscannable("image_unreadable")
        p = lo + 12
        meta = 0
        first = True
        has_image = False
        while p < end:
            self.light_tick()
            if p + 8 > end:
                raise Unscannable("image_unreadable")
            fourcc, clen = struct.unpack_from("<4sI", buf, p)
            nxt = p + 8 + clen + (clen & 1)
            if nxt > end or not _WEBP_FOURCC.fullmatch(fourcc):
                raise Unscannable("image_unreadable")
            if clen & 1 and buf[nxt - 1] != 0:
                raise Unscannable("image_unreadable")   # the padding byte after an odd-sized chunk is zero
            if first and fourcc not in (b"VP8 ", b"VP8L", b"VP8X"):
                raise Unscannable("image_unreadable")
            if fourcc in (b"VP8 ", b"VP8L", b"ANMF"):
                has_image = True
            elif fourcc not in _WEBP_CHUNKS or fourcc in (b"ICCP", b"EXIF", b"XMP "):
                meta += clen   # metadata, and private chunks, which are read as opaque metadata
            first = False
            p = nxt
        if not has_image:
            raise Unscannable("image_unreadable")
        if meta > META_MAX:
            raise Unscannable("metadata_too_large")
        _tail(buf, end, hi)

    # -- ISO base media (HEIC, HEIF, AVIF, MP4, MOV)

    def iso(self, buf, lo, hi):
        n = hi - lo
        if _HTML_START.search(buf, lo, min(hi, lo + HTML_SNIFF)):
            raise Unscannable(TYPE)   # it starts like a web page, not like media
        boxes = self.iso_boxes(buf, lo, hi, top=True)
        kinds = [t for t, _a, _b, _c in boxes]
        t0, a0, b0, c0 = boxes[0]
        if t0 != b"ftyp" or c0 - a0 > 4096 or c0 - b0 < 8:
            raise Unscannable("media_unreadable")
        brands = {bytes(buf[b0:b0 + 4])}
        for i in range(b0 + 8, c0 - 3, 4):
            brands.add(bytes(buf[i:i + 4]))
        if not brands & _ISO_BRANDS:
            raise Unscannable(TYPE)
        if b"moov" not in kinds and b"meta" not in kinds:
            raise Unscannable("media_unreadable")
        for t, a, b, c in boxes:
            if t in _ISO_CONTAINERS:
                self.iso_tree(buf, b, c, lo, n, 1)
            elif t == b"meta":
                if c - b < 4 or buf[b] != 0:
                    raise Unscannable("media_unreadable")
                for t2, _a2, b2, c2 in self.iso_boxes(buf, b + 4, c):
                    if t2 == b"iloc":
                        _iloc_check(buf, b2, c2, n)
                    elif t2 in _ISO_CONTAINERS:
                        self.iso_tree(buf, b2, c2, lo, n, 2)

    def iso_tree(self, buf, a, b, lo, n, level):
        if level > 12:
            raise Unscannable("media_unreadable")
        for t, _x, c, d in self.iso_boxes(buf, a, b):
            if t in _ISO_CONTAINERS:
                self.iso_tree(buf, c, d, lo, n, level + 1)
            elif t in (b"stco", b"co64"):
                _chunk_offsets_check(buf, c, d, n, 8 if t == b"co64" else 4)

    def iso_boxes(self, buf, a, b, top=False):
        out = []
        p = a
        while p < b:
            self.light_tick()
            if p + 8 > b:
                raise Unscannable("media_unreadable")
            size, t = struct.unpack_from(">I4s", buf, p)
            head = 8
            if size == 1:
                if p + 16 > b:
                    raise Unscannable("media_unreadable")
                size = struct.unpack_from(">Q", buf, p + 8)[0]
                head = 16
            elif size == 0:
                if not top:
                    raise Unscannable("media_unreadable")
                size = b - p
            if size < head or p + size > b:
                raise Unscannable("media_unreadable")
            out.append((t, p, p + head, p + size))
            p += size
            if len(out) > 100000:
                raise Unscannable("media_unreadable")
        if not out:
            raise Unscannable("media_unreadable")
        return out

    # -- Office Open XML packages

    def ooxml(self, buf, lo, hi, depth):
        entries = self.zip_entries(buf, lo, hi)
        if not any(e[6] == b"[Content_Types].xml" for e in entries):
            raise Unscannable(TYPE)
        # Macros: a VBA project, Excel 4.0 macro sheets and dialog sheets, by part name, by content
        # type and relationship type, and (in member) by content.
        for loff, flags, method, crc, csize, usize, name, ds in entries:
            plain = _PCT.sub(lambda m: bytes([int(m.group(1), 16)]), name).lower()
            if _MACRO_PART.search(plain):
                raise Unscannable("macros")
        for loff, flags, method, crc, csize, usize, name, ds in entries:
            if name == b"[Content_Types].xml" or name.lower().endswith(b".rels"):
                if csize > self.lim.max_member or usize > self.lim.max_member:
                    raise Unscannable(TOO_LARGE)
                if method == 0:
                    found = _MACRO_TYPE.search(_xml_text(buf[ds:ds + csize]))
                else:
                    content = self.inflate(buf, ds, ds + csize, exact=True)   # read again when walked
                    try:
                        found = _MACRO_TYPE.search(_xml_text(content))
                    finally:
                        self.held -= len(content)
                if found:
                    raise Unscannable("macros")
        for loff, flags, method, crc, csize, usize, name, ds in entries:
            if name.endswith(b"/") and usize == 0:
                if csize not in (0, 2):
                    raise Unscannable(UNREADABLE)
                continue   # a folder entry
            self.member(buf, ds, csize, usize, method, flags, crc, depth + 1)

    def zip_entries(self, buf, lo, hi):
        """One well-formed archive spanning buf[lo:hi] from its first byte, or a reason."""
        p = buf.rfind(EOCD, lo, hi)
        if p < 0 or p + 22 > hi:
            raise Unscannable(UNREADABLE)
        _s, disk, cd_disk, n_this, n_total, cd_size, cd_off, clen = _EOCD_S.unpack_from(buf, p)
        if p + 22 + clen != hi or clen:
            raise Unscannable(UNREADABLE)   # no archive comment: package writers leave it empty
        if n_total == 0xFFFF or cd_size == 0xFFFFFFFF or cd_off == 0xFFFFFFFF or \
                (p - 20 >= lo and buf.startswith(Z64_LOCATOR, p - 20, hi)):
            raise Unscannable(NOT_SUPPORTED)
        if disk or cd_disk or n_this != n_total or n_total == 0:
            raise Unscannable(UNREADABLE)
        if n_total > self.lim.max_files:
            raise Unscannable("too_many_members")
        cd = lo + cd_off
        if cd + cd_size != p:
            raise Unscannable(UNREADABLE)
        entries = []
        off = cd
        extra_total = 0
        central_extra = {}
        for _ in range(n_total):
            self.light_tick()
            if off + 46 > p:
                raise Unscannable(UNREADABLE)
            f = _CDH_S.unpack_from(buf, off)
            if f[0] != CDH:
                raise Unscannable(UNREADABLE)
            flags, method, crc, csize, usize = f[3], f[4], f[7], f[8], f[9]
            nlen, elen, cmlen, dstart, loff = f[10], f[11], f[12], f[13], f[16]
            name_at = off + 46
            end = name_at + nlen + elen + cmlen
            if end > p or dstart != 0 or cmlen:
                raise Unscannable(UNREADABLE)
            if 0xFFFFFFFF in (csize, usize, loff):
                raise Unscannable(NOT_SUPPORTED)
            name = bytes(buf[name_at:name_at + nlen])
            if not _part_name_ok(name, name.endswith(b"/") and usize == 0):
                raise Unscannable(UNREADABLE)
            _extras(buf, name_at + nlen, elen, name)
            extra_total += elen
            _member_kind(flags, method)
            entries.append([loff, flags, method, crc, csize, usize, name, 0])
            central_extra[loff] = elen
            off = end
        if off != p:
            raise Unscannable(UNREADABLE)

        entries.sort(key=lambda e: e[0])
        expected = lo
        for e in entries:
            loff, flags, method, crc, csize, usize, name, _ds = e
            a = lo + loff
            if a != expected or a + 30 > cd:
                raise Unscannable(UNREADABLE)
            _s, _v, lflags, lmethod, _t, _d, lcrc, lcsize, lusize, lnlen, lelen = _LFH_S.unpack_from(buf, a)
            if a + 30 + lnlen + lelen > cd:
                raise Unscannable(UNREADABLE)
            if _s != LFH or lflags != flags or lmethod != method or bytes(buf[a + 30:a + 30 + lnlen]) != name:
                raise Unscannable(UNREADABLE)
            _extras(buf, a + 30 + lnlen, lelen, name)
            extra_total += lelen
            if lelen + central_extra.get(loff, 0) > ENTRY_EXTRA_MAX or extra_total > PACKAGE_EXTRA_MAX:
                raise Unscannable(UNREADABLE)
            ds = a + 30 + lnlen + lelen
            de = ds + csize
            if flags & F_DESCRIPTOR:
                if (lcrc, lcsize, lusize) not in ((0, 0, 0), (crc, csize, usize)):
                    raise Unscannable(UNREADABLE)
                dd = de + 4 if buf.startswith(DDS, de, cd) else de
                if dd + 12 > cd or struct.unpack_from("<III", buf, dd) != (crc, csize, usize):
                    raise Unscannable(UNREADABLE)
                me = dd + 12
            else:
                if (lcrc, lcsize, lusize) != (crc, csize, usize):
                    raise Unscannable(UNREADABLE)
                me = de
            if me > cd:
                raise Unscannable(UNREADABLE)
            e[7] = ds
            expected = me
        if expected != cd:
            raise Unscannable(UNREADABLE)
        return entries

    def member(self, buf, ds, csize, usize, method, flags, crc, depth):
        _member_kind(flags, method)
        if method == 0:
            if csize != usize:
                raise Unscannable(UNREADABLE)
            if csize > self.lim.max_member:
                raise Unscannable(TOO_LARGE)
            if zlib.crc32(memoryview(buf)[ds:ds + csize]) != crc:
                raise Unscannable(UNREADABLE)
            if _MACRO_ROOT.search(buf, ds, ds + csize):
                raise Unscannable("macros")
            self.count_file()
            self.add_total(csize)
            self.obj(buf, ds, ds + csize, depth, MEMBER)
            return
        content = self.inflate(buf, ds, ds + csize, exact=True)
        bad = len(content) != usize or zlib.crc32(content) != crc
        if bad or _MACRO_ROOT.search(content):
            self.held -= len(content)
            raise Unscannable(UNREADABLE if bad else "macros")
        self.part(content, depth, MEMBER)

    def inflate(self, buf, a, b, exact):
        """Inflate raw deflate data buf[a:b] in bounded chunks, measuring the real size."""
        d = zlib.decompressobj(-15)
        mv = memoryview(buf)
        out = bytearray()
        size = 0
        pos = a
        spilled = False
        try:
            while True:
                self.tick()
                if d.unconsumed_tail:
                    chunk = d.unconsumed_tail
                elif pos < b:
                    n = min(b - pos, IN_CHUNK)
                    chunk = mv[pos:pos + n]
                    pos += n
                else:
                    break
                piece = d.decompress(chunk, OUT_CHUNK)
                if piece:
                    size += len(piece)
                    if size > self.lim.max_member:
                        raise Unscannable(TOO_LARGE)
                    self.add_total(len(piece))
                    if not spilled:
                        if self.held + size > self.lim.hold:
                            spilled = True
                            out = None
                        else:
                            out += piece
                if d.eof:
                    break
        except zlib.error:
            if exact:
                raise Unscannable(UNREADABLE)
            return None
        if exact and (not d.eof or d.unused_data or d.unconsumed_tail or pos < b):
            raise Unscannable(UNREADABLE)
        if spilled:
            raise Unscannable("walk_budget")
        self.held += len(out)
        self.total -= len(out)   # counted again by part()
        return out

    # -- compound files (Office 97-2003 and embedded objects)

    def ole2(self, buf, lo, hi, depth, ctx):
        ole = _Ole2(self, buf, lo, hi)
        try:
            ole.load()
            names = ole.names
            if names & {"encryptedpackage", "encryptioninfo", "_5_encryptedsummary", "encryptedsummary"}:
                raise Unscannable("encrypted")
            if names & _VBA_NAMES:
                raise Unscannable("macros")
            if "fileheader" in names and ole.find_stream("fileheader", b"HWP Document File"):
                raise Unscannable(TYPE)
            if ctx == TOP and not ole.root_names & {"worddocument", "workbook", "book", "powerpoint document"}:
                raise Unscannable(TYPE)
            ole.account(*ole.layout)   # after the checks above, so their own reasons come first
            vba_mode = bool(names & _VBA_MODE_NAMES)
            raw_only = not vba_mode and bool(names & {"workbook", "book"})
            owned = ole.owned_ranges()

            def inside(o):
                i = bisect.bisect_right(owned[0], o) - 1
                return i >= 0 and o < owned[1][i]

            self.embedded(buf, lo, hi, depth, K_OLE2, single_ok=inside,
                          pdf_ok=None if raw_only else inside)
            for entry in ole.streams:
                name = entry.name
                if raw_only and not ole.contiguous(entry):
                    raise Unscannable("engine_partial_read")
                if entry.size > self.lim.max_member:
                    raise Unscannable(TOO_LARGE)
                content = ole.read(entry)
                try:
                    _ole2_stream_checks(name, content)
                    self.count_file()
                    self.add_total(len(content))
                    self.obj(content, 0, len(content), depth + 1, RAWONLY if raw_only else STREAM)
                    if name == "_1_ole10native":
                        span = _ole10_payload(content)
                        if span is None:
                            raise Unscannable(UNREADABLE)
                        self.count_file()
                        self.add_total(span[1] - span[0])
                        self.obj(content, span[0], span[1], depth + 1, TOP)
                    elif name == "powerpoint document":
                        self.ppt(content, depth + 1)
                finally:
                    self.held -= len(content)
        finally:
            self.held -= ole.table_bytes

    def ppt(self, data, depth):
        """Embedded objects in a PowerPoint stream, read as the engine reads them."""
        n = len(data)
        pos = 0
        tops = set()
        objects = []
        while pos + 8 <= n:
            self.light_tick()
            verinst, rtype, rlen = struct.unpack_from("<HHI", data, pos)
            tops.add(pos)
            if rlen == 0:
                if _ppt_any_object(data):
                    raise Unscannable("engine_partial_read")
                break
            if rtype == 0x1011:
                objects.append((pos, verinst, rlen))
            if pos + 8 + rlen > n:
                break
            pos += 8 + rlen
        for o in _ppt_object_headers(data):
            if o not in tops:
                raise Unscannable("engine_partial_read")
        for pos, verinst, rlen in objects:
            if verinst >> 4 != 1 or rlen < 4 or pos + 8 + rlen > n:
                raise Unscannable("engine_partial_read")   # each object must be compressed, whole and inside the stream
            declared = struct.unpack_from("<I", data, pos + 8)[0]
            if declared > self.lim.max_member:
                raise Unscannable(TOO_LARGE)
            content = _zlib_exact(self, memoryview(data)[pos + 12:pos + 8 + rlen])
            if content is None or len(content) != declared:
                if content is not None:
                    self.held -= len(content)
                raise Unscannable("engine_partial_read")
            self.part(content, depth, STREAM)


# --------------------------------------------------------------- image helpers

_SOF = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}
_JPEG_SCAN_END = re.compile(rb"\xff+[^\x00\xd0-\xd7\xff]")
_WEBP_CHUNKS = frozenset((b"VP8 ", b"VP8L", b"VP8X", b"ALPH", b"ANIM", b"ANMF", b"ICCP", b"EXIF", b"XMP "))
_WEBP_FOURCC = re.compile(rb"[0-9A-Za-z][0-9A-Za-z _]{3}")
_XMP_HEAD = b"http://ns.adobe.com/xap/1.0/\x00"
SEF_MAX = 256   # entries in Samsung's trailer directory
_ISO_BRANDS = frozenset((
    b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"hevm", b"hevs", b"mif1", b"msf1", b"miaf",
    b"MiHE", b"MiHA", b"MiHB", b"avif", b"avis", b"avio", b"isom", b"iso2", b"iso3", b"iso4", b"iso5", b"iso6",
    b"iso7", b"iso8", b"iso9", b"mp41", b"mp42", b"mp71", b"avc1", b"dash", b"qt  ", b"M4V ", b"M4VP",
    b"MSNV", b"XAVC", b"3gp4", b"3gp5", b"3gp6", b"3gp7", b"3g2a", b"3g2b", b"3g2c"))
_ISO_CONTAINERS = frozenset((b"moov", b"trak", b"mdia", b"minf", b"stbl", b"dinf", b"edts", b"mvex", b"moof",
                             b"traf", b"mfra", b"iprp", b"ipco"))


def _tail(buf, a, hi):
    """After an image's end: nothing, or a little zero padding."""
    if a < hi and (hi - a > PAD_MAX or _NONZERO.search(buf, a, hi)):
        raise Unscannable("trailing_data")


_SEF_NAME = re.compile(rb"[A-Za-z0-9_]{1,64}")


def _sef_blocks(buf, end, hi):
    """Samsung's trailer after a JPEG: data blocks, then a directory ("SEFH", a version, a count and
    one 12-byte entry per block: two zero bytes, the type, the distance back from the directory to
    the block and the block's size), the directory's size and "SEFT". The blocks must cover every
    byte from `end` to the directory with no gap and no overlap; each block is two zero bytes, the
    type again, a name length, the name and the data. Returns the data spans."""
    try:
        dlen = struct.unpack_from("<I", buf, hi - 8)[0]
        d = hi - 8 - dlen
        if d < end or not buf.startswith(b"SEFH", d, hi):
            raise ValueError
        count = struct.unpack_from("<I", buf, d + 8)[0]
        if not 1 <= count <= SEF_MAX or dlen != 12 + 12 * count:
            raise ValueError
        blocks = []
        for i in range(count):
            zero, typ, back, size = struct.unpack_from("<HHII", buf, d + 12 + 12 * i)
            a = d - back
            if zero or back > d - end or size < 9 or a + size > d:
                raise ValueError
            if buf[a] or buf[a + 1] or struct.unpack_from("<H", buf, a + 2)[0] != typ:
                raise ValueError
            nlen = struct.unpack_from("<I", buf, a + 4)[0]
            if 8 + nlen > size or not _SEF_NAME.fullmatch(buf, a + 8, a + 8 + nlen):
                raise ValueError
            blocks.append((a, a + size, a + 8 + nlen))
        blocks.sort()
        at = end
        for a, b, _ds in blocks:
            if a != at:
                raise ValueError
            at = b
        if at != d:
            raise ValueError
        return [(ds, b) for _a, b, ds in blocks]
    except (ValueError, struct.error, IndexError):
        raise Unscannable("trailing_data")


_MICRO_VIDEO = re.compile(rb'GCamera:MicroVideo(?:="1"|>1</GCamera:MicroVideo>)')
_MICRO_OFFSET = re.compile(rb'GCamera:MicroVideoOffset(?:="(\d{1,10})"|>(\d{1,10})</GCamera:MicroVideoOffset>)')
_CONTAINER_ITEM = re.compile(rb"<Container:Item\b([^<>]*?)/?>")
_ITEM_ATTR = re.compile(rb'\bItem:(Mime|Semantic|Length|Padding)="([^"<>]*)"')


def _motion_photo_video(buf, xmp, first_end, end, hi):
    """Whether the image's own XMP says that exactly buf[end:hi] is its motion-photo video: either
    the older offset from the end of the file, or a container directory whose items after the
    primary image are the images already read (by their lengths, with no padding) and, last, a
    video of exactly the remaining length."""
    if xmp is None:
        return False
    text = bytes(buf[xmp[0]:xmp[1]])
    want = hi - end
    m = _MICRO_OFFSET.search(text)
    if m and _MICRO_VIDEO.search(text) and int(m.group(1) or m.group(2)) == want:
        return True
    items = []
    for it in _CONTAINER_ITEM.finditer(text):
        attrs = {}
        for k, v in _ITEM_ATTR.findall(it.group(1)):
            k = k.decode("ascii")
            if k in attrs:
                return False
            attrs[k] = v
        items.append(attrs)
    if len(items) < 2 or items[0].get("Semantic") != b"Primary" or items[0].get("Mime") != b"image/jpeg":
        return False
    if any(x.get("Padding", b"0") != b"0" for x in items):
        return False
    at = first_end
    for x in items[1:-1]:
        if x.get("Mime") != b"image/jpeg" or not x.get("Length", b"").isdigit():
            return False
        at += int(x["Length"])
    last = items[-1]
    return (at == end and last.get("Semantic") == b"MotionPhoto"
            and last.get("Mime") in (b"video/mp4", b"video/quicktime")
            and last.get("Length", b"").isdigit() and int(last["Length"]) == want)


def _mpf_entries(buf, mpf):
    """The images after the first one in a multi-picture JPEG: (offset from the MPF header, size)."""
    t, end = mpf
    try:
        order = bytes(buf[t:t + 2])
        e = {b"II": "<", b"MM": ">"}[order]
        if struct.unpack_from(e + "H", buf, t + 2)[0] != 42:
            raise ValueError
        ifd = t + struct.unpack_from(e + "I", buf, t + 4)[0]
        count = struct.unpack_from(e + "H", buf, ifd)[0]
        if ifd + 2 + 12 * count > end:
            raise ValueError
        number = table = None
        for i in range(count):
            tag, _typ, cnt, val = struct.unpack_from(e + "HHII", buf, ifd + 2 + 12 * i)
            if tag == 0xB001:
                number = val
            elif tag == 0xB002:
                table = (t + val, cnt)
        if number is None or table is None or not 1 <= number <= 16 or table[1] != 16 * number:
            raise ValueError
        if table[0] + 16 * number > end:
            raise ValueError
        out = []
        for i in range(number):
            _attr, size, off = struct.unpack_from(e + "III", buf, table[0] + 16 * i)
            if i == 0:
                if off != 0:
                    raise ValueError
                continue
            out.append((off, size))
        return out
    except (KeyError, ValueError, struct.error):
        raise Unscannable("image_unreadable")


def _chunk_offsets_check(buf, a, b, n, width):
    if b - a < 8:
        raise Unscannable("media_unreadable")
    count = struct.unpack_from(">I", buf, a + 4)[0]
    if a + 8 + width * count != b:
        raise Unscannable("media_unreadable")
    fmt = ">%d%s" % (count, "Q" if width == 8 else "I")
    for off in struct.unpack_from(fmt, buf, a + 8):
        if off >= n:
            raise Unscannable("media_unreadable")


def _iloc_check(buf, a, b, n):
    """Item locations in a HEIF file must lie inside the file (a cut-off file is not complete)."""
    try:
        version = buf[a]
        p = a + 4
        sizes = buf[p]
        off_size, len_size = sizes >> 4, sizes & 15
        base_size, idx_size = buf[p + 1] >> 4, buf[p + 1] & 15
        p += 2
        if version < 2:
            count = struct.unpack_from(">H", buf, p)[0]
            p += 2
        else:
            count = struct.unpack_from(">I", buf, p)[0]
            p += 4

        def num(q, size):
            if size == 0:
                return 0, q
            if size not in (4, 8):
                raise ValueError
            return struct.unpack_from(">I" if size == 4 else ">Q", buf, q)[0], q + size

        for _ in range(count):
            p += 2 if version < 2 else 4
            method = 0
            if version in (1, 2):
                method = struct.unpack_from(">H", buf, p)[0] & 15
                p += 2
            p += 2
            base, p = num(p, base_size)
            extents = struct.unpack_from(">H", buf, p)[0]
            p += 2
            for _e in range(extents):
                if version in (1, 2) and idx_size:
                    _i, p = num(p, idx_size)
                off, p = num(p, off_size)
                length, p = num(p, len_size)
                if method == 0 and (base + off > n or base + off + length > n):
                    raise Unscannable("media_unreadable")
            if p > b:
                raise ValueError
    except (ValueError, IndexError, struct.error):
        raise Unscannable("media_unreadable")


# ----------------------------------------------------------------- zip helpers

_LFH_S = struct.Struct("<4sHHHHHIIIHH")             # 30 bytes
_CDH_S = struct.Struct("<4sHHHHHHIIIHHHHHII")       # 46 bytes
_EOCD_S = struct.Struct("<4sHHHHIIH")               # 22 bytes

F_ENCRYPTED = 0x0001
F_DESCRIPTOR = 0x0008
F_STRONG = 0x0040
F_MASKED = 0x2000
ENGINE_METHODS = (0, 6, 8, 9, 12)   # methods the engine unpacks: stored, implode, deflate, deflate64, bzip2
WALKER_METHODS = (0, 8)             # methods the walker unpacks itself: stored, deflate

IN_CHUNK = 256 * 1024
OUT_CHUNK = 1024 * 1024


def _engine_single(buf, o, hi):
    """The one entry read from a local header at `o` on its own, with no directory, or None."""
    if hi - o < 30:
        return None
    _s, _v, flags, method, _t, _d, _crc, csize, usize, nlen, elen = _LFH_S.unpack_from(buf, o)
    left = hi - o - 30
    if left <= nlen:
        return None
    left -= nlen
    if flags & F_MASKED or flags & F_DESCRIPTOR:
        return None
    if left <= elen:
        return None
    left -= elen
    if csize == 0 or left < csize:
        return None
    return (o + 30 + nlen + elen, csize, usize, method, flags)


_READER_METHODS = (0, 8, 9, 12, 14, 93, 95, 98, 99)   # methods zip readers unpack (99: AES)


def _entry_like(buf, o, hi, directory):
    """A local header other zip readers take as an entry: a name inside the window, and a
    directory in the same window or a method a stream reader unpacks."""
    if hi - o < 30:
        return False
    method = struct.unpack_from("<H", buf, o + 8)[0]
    nlen = struct.unpack_from("<H", buf, o + 26)[0]
    return 0 < nlen and o + 30 + nlen <= hi and (directory or method in _READER_METHODS)


# Office macros in a package. Part names are read lower case and percent-decoded; content types and
# relationship types in the lower-cased text of [Content_Types].xml and the .rels parts.
_MACRO_PART = re.compile(rb"(?:^|/)(?:vbaproject[^/]*|vbadata\.xml)$|(?:^|/)(?:macrosheets|dialogsheets)/")
_MACRO_TYPE = re.compile(rb"vbaproject|vbadata|macrosheet|dialogsheet")
_MACRO_ROOT = re.compile(rb"(?i)<(?:[A-Za-z_][\w.-]*:)?(?:macrosheet|dialogsheet)[\x00\t\n\x0c\r />]")


def _xml_text(data):
    """An XML part's text as lower-case bytes: UTF-16 decoded, character references read."""
    raw = bytes(data)
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff") or (len(raw) > 1 and not (raw[0] and raw[1])):
        be = raw[:2] == b"\xfe\xff" or (raw[:2] not in (b"\xff\xfe",) and raw[0] == 0)
        raw = raw.decode("utf-16-be" if be else "utf-16-le", "replace").encode("utf-8", "replace")
    if b"&" in raw:
        raw = _CHARREF.sub(_charref_sub, raw)
    return raw.lower()


def _member_kind(flags, method):
    if flags & (F_ENCRYPTED | F_STRONG | F_MASKED) or method == 99:
        raise Unscannable("encrypted")
    if method not in WALKER_METHODS:
        raise Unscannable(NOT_SUPPORTED)


# Extra fields, part names and comments are free-form in the zip format. A package may use only the
# extra-field records its writers use, each in its exact layout, at most once per field, names of
# OPC part-name characters, and no comment at all, so none of them can carry other data. Measured on
# the review's real Office files, the generated corpus and macOS zip/ditto repacks: Office writes the
# padding record, NTFS times and the Unicode name record; Info-ZIP zip writes 0x5455 and 0x7875;
# ditto writes 0x5855; python-docx, openpyxl, python-pptx, XlsxWriter and textutil write none.
EXTRA_MAX = 1100            # bytes in one extra field (measured maximum 520)
EXTRA_RECORDS = 3           # records in one extra field (measured maximum 2)
ENTRY_EXTRA_MAX = 1300      # local and central extra bytes of one entry together (measured maximum 520)
PACKAGE_EXTRA_MAX = 1 * MIB  # extra bytes in a whole package (measured maximum 3,464)
NAME_MAX = 512              # bytes in one part name
_NTFS_HEAD = b"\0\0\0\0\x01\x00\x18\x00"
FT_MIN, FT_MAX = 116444736000000000, 157469184000000000   # FILETIME of 1970-01-01 and 2100-01-01
_NAME_CHARS = rb"A-Za-z0-9._~!$&'()*+,;=:@/-"
_NAME_RAW = re.compile(rb"(?:[" + _NAME_CHARS + rb"]|%[0-9A-Fa-f]{2})+")
_NAME_DECODED = re.compile(rb"[" + _NAME_CHARS + rb"]+")
_PCT = re.compile(rb"%([0-9A-Fa-f]{2})")


def _extras(buf, at, length, name):
    """Check an extra field: at most a few whole records, each of an allowed kind, at most once,
    each in its exact layout."""
    if length > EXTRA_MAX:
        raise Unscannable(UNREADABLE)
    end = at + length
    seen = set()
    while at < end:
        if at + 4 > end:
            raise Unscannable(UNREADABLE)
        hid, size = struct.unpack_from("<HH", buf, at)
        if hid == 0x0001:
            raise Unscannable(NOT_SUPPORTED)
        if hid in (0x0017, 0x9901):
            raise Unscannable("encrypted")
        if hid in seen or len(seen) >= EXTRA_RECORDS or at + 4 + size > end or \
                not _extra_ok(hid, bytes(buf[at + 4:at + 4 + size]), name):
            raise Unscannable(UNREADABLE)
        seen.add(hid)
        at += 4 + size


def _ft_ok(t):
    return t == 0 or FT_MIN <= t < FT_MAX


def _extra_ok(hid, body, name):
    n = len(body)
    if hid == 0xA220:   # Office's padding record: its signature, a value, then one repeated byte
        return 4 <= n <= 1024 and body[:2] == b"\x28\xa0" and len(set(body[4:])) <= 1
    if hid == 0x000A:   # NTFS: reserved zero, alone (Office's local form) or with one record of three times
        return body == b"\0" * 4 or (n == 32 and body[:8] == _NTFS_HEAD and
                                     all(_ft_ok(t) for t in struct.unpack_from("<3Q", body, 8)))
    if hid == 0x554E:   # the part name again, in UTF-16 with backslashes (central: and an empty comment)
        echo = name.decode("ascii", "replace").replace("/", "\\").encode("utf-16-le")
        count = struct.pack("<H", len(echo) // 2)
        return body in (b"NUCX" + count + echo, b"NUCX" + count + b"\0\0" + echo)
    if hid == 0x5455:   # extended times: flags for up to three times, then the local (all) or central (mtime) times
        if n < 1 or body[0] & ~7:
            return False
        flags = body[0]
        return n in (1 + 4 * bin(flags).count("1"), 1 + 4 * (flags & 1))
    if hid == 0x7875:   # Unix ids: version 1, then a sized uid and a sized gid
        if n < 3 or body[0] != 1 or body[1] not in (1, 2, 4):
            return False
        g = 2 + body[1]
        return g < n and body[g] in (1, 2, 4) and n == g + 1 + body[g]
    if hid == 0x7855:   # Unix ids, old form: uid and gid locally, nothing centrally
        return n in (0, 4)
    if hid == 0x5855:   # Unix times and ids, oldest form: two times (central), and the ids (local)
        return n in (8, 12)
    return False


def _part_name_ok(name, folder):
    """A part name of OPC characters (a percent sign only as %HH), checked again once decoded:
    no empty, "." or ".." segment, no segment ending in a dot, no leading slash, and a trailing
    slash only on a folder entry. "[Content_Types].xml" and Office's "[trash]" folder are the
    only names with brackets."""
    if not 0 < len(name) <= NAME_MAX:
        return False
    plain = name
    if name == b"[Content_Types].xml":
        return True
    if name.startswith(b"[trash]/"):
        plain = name[len(b"[trash]/"):]
    if not _NAME_RAW.fullmatch(plain):
        return False
    decoded = _PCT.sub(lambda m: bytes([int(m.group(1), 16)]), plain)
    if not _NAME_DECODED.fullmatch(decoded):
        return False
    if folder:
        if not decoded.endswith(b"/"):
            return False
        decoded = decoded[:-1]
    return all(seg and seg not in (b".", b"..") and not seg.endswith(b".") for seg in decoded.split(b"/"))


def _zlib_exact(w, data):
    """A complete zlib stream that fills `data` exactly, or None."""
    d = zlib.decompressobj()
    out = bytearray()
    try:
        pos, n = 0, len(data)
        while not d.eof:
            w.tick()
            if d.unconsumed_tail:
                chunk = d.unconsumed_tail
            elif pos < n:
                chunk = data[pos:pos + IN_CHUNK]
                pos += len(chunk)
            else:
                return None
            out += d.decompress(chunk, OUT_CHUNK)
            if len(out) > w.lim.max_member:
                raise Unscannable(TOO_LARGE)
            if w.held + len(out) > w.lim.hold:
                raise Unscannable("walk_budget")
    except zlib.error:
        return None
    if d.unused_data or d.unconsumed_tail or pos < len(data):
        return None
    w.held += len(out)
    return out


# --------------------------------------------------------------- OLE2 helpers

_FREE, _END, _FATSECT, _DIFSECT = 0xFFFFFFFF, 0xFFFFFFFE, 0xFFFFFFFD, 0xFFFFFFFC
_ROOT_CLSIDS = frozenset((b"\0" * 16, bytes.fromhex("0609020000000000c000000000000046"),  # Word
                          bytes.fromhex("2008020000000000c000000000000046"),  # Excel
                          bytes.fromhex("108d81649b4fcf1186ea00aa00b929e8")))  # PowerPoint
_NOSTREAM = 0xFFFFFFFF
_VBA_NAMES = frozenset(("_vba_project", "_vba_project_cur", "vba", "macros", "_srp_0", "dir", "projectwm"))
_VBA_MODE_NAMES = frozenset(("_vba_project", "powerpoint document", "worddocument", "_1_ole10native"))


def _ole2_name(raw):
    """A directory entry's name the way the engine spells it (lower case, control characters spelled out)."""
    out = []
    for i in range(0, len(raw) - 1, 2):
        lo_b, hi_b = raw[i], raw[i + 1]
        if lo_b < 0x80 and 0x20 <= lo_b < 0x7F and hi_b == 0:
            out.append(chr(lo_b).lower())
        elif lo_b < 10 and hi_b == 0:
            out.append("_%d_" % lo_b)
        else:
            out.append("_%02x%02x_" % (lo_b, hi_b))   # never one of the names the walker looks for
    return "".join(out)


class _Entry(object):
    __slots__ = ("index", "name", "etype", "start", "size", "chain", "mini")


class _Ole2(object):
    """A compound file read strictly: every sector is accounted for, every chain is exact."""

    def __init__(self, w, buf, lo, hi):
        self.w, self.buf, self.lo, self.hi = w, buf, lo, hi
        self.table_bytes = 0
        self.streams = []
        self.names = set()
        self.root_names = set()

    def u32s(self, data):
        a = array.array("I")
        a.frombytes(data)
        if sys.byteorder == "big":
            a.byteswap()
        return a

    def sector(self, s):
        a = self.lo + 512 + s * 512
        return bytes(self.buf[a:a + 512])

    def chain(self, start, table, limit):
        out = []
        s = start
        while s != _END:
            if s >= limit or s >= len(table) or len(out) >= limit:
                raise Unscannable(UNREADABLE)
            out.append(s)
            s = table[s]
            if len(out) & 1023 == 0:
                self.w.tick()
        return out

    def load(self):
        buf, lo, hi = self.buf, self.lo, self.hi
        n = hi - lo
        if n < 1024 or (n - 512) % 512:
            raise Unscannable(UNREADABLE)
        nsect = (n - 512) // 512
        self.nsect = nsect
        _minor, major, bom, sshift = struct.unpack_from("<HHHH", buf, lo + 0x18)
        mshift = struct.unpack_from("<I", buf, lo + 0x20)[0]
        if bom != 0xFFFE:
            raise Unscannable(UNREADABLE)
        if major == 4 or sshift == 12:
            raise Unscannable(NOT_SUPPORTED)
        if major != 3 or sshift != 9 or mshift != 6 or _NONZERO.search(buf, lo + 0x24, lo + 0x2C):
            raise Unscannable(UNREADABLE)
        nfat, dir_start, txn, cutoff, mfat_start, nmfat, difat_start, ndifat = \
            struct.unpack_from("<8I", buf, lo + 0x2C)
        if cutoff != 4096 or txn != 0:
            raise Unscannable(UNREADABLE)
        fat_secs = list(struct.unpack_from("<109I", buf, lo + 0x4C))
        difat_secs = []
        s = difat_start
        for _ in range(ndifat):
            if s >= nsect:
                raise Unscannable(UNREADABLE)
            difat_secs.append(s)
            entries = self.u32s(self.sector(s))
            fat_secs.extend(entries[:127])
            s = entries[127]
        if s not in (_END, _FREE):
            raise Unscannable(UNREADABLE)
        if nfat > len(fat_secs) or nfat * 128 < nsect or nfat > nsect:
            raise Unscannable(UNREADABLE)
        if any(x != _FREE for x in fat_secs[nfat:]):
            raise Unscannable(UNREADABLE)
        fat_secs = fat_secs[:nfat]
        if any(x >= nsect for x in fat_secs) or len(set(fat_secs)) != nfat:
            raise Unscannable(UNREADABLE)
        self.w.take(nfat * 512)
        self.table_bytes += nfat * 512
        fat = array.array("I")
        for x in fat_secs:
            fat.extend(self.u32s(self.sector(x)))
        if any(fat[i] != _FREE for i in range(nsect, len(fat))):
            raise Unscannable(UNREADABLE)
        claimed = bytearray(nsect)
        # A table sector is marked as one in the FAT (some writers mark it as a chain end);
        # either way no stream may claim it.
        for x in fat_secs:
            if fat[x] not in (_FATSECT, _END):
                raise Unscannable(UNREADABLE)
            claimed[x] = 1
        for x in difat_secs:
            if fat[x] not in (_DIFSECT, _END) or claimed[x]:
                raise Unscannable(UNREADABLE)
            claimed[x] = 1
        self.fat = fat

        def claim(chain):
            for x in chain:
                if claimed[x]:
                    raise Unscannable(UNREADABLE)
                claimed[x] = 1

        dir_chain = self.chain(dir_start, fat, nsect)
        claim(dir_chain)
        raw = b"".join(self.sector(x) for x in dir_chain)
        nent = len(raw) // 128
        ents = []
        for i in range(nent):
            e = raw[i * 128:(i + 1) * 128]
            nlen = struct.unpack_from("<H", e, 64)[0]
            etype, color = e[66], e[67]
            left, right, child = struct.unpack_from("<III", e, 68)
            start, size_lo, size_hi = struct.unpack_from("<III", e, 116)
            ents.append((e, nlen, etype, color, left, right, child, start, size_lo, size_hi))
        if not ents or ents[0][2] != 5:
            raise Unscannable(UNREADABLE)

        # The tree is walked from entry 0 through left, right and child links.
        reach = [None] * nent
        reach[0] = 0
        todo = [(0, 0)]
        order = []
        while todo:
            self.w.light_tick()
            i, level = todo.pop()
            e = ents[i]
            order.append((i, level))
            links = ((e[4], level), (e[5], level), (e[6], level + 1))
            if i == 0 and (e[4] != _NOSTREAM or e[5] != _NOSTREAM):
                raise Unscannable(UNREADABLE)
            for j, lv in links:
                if j == _NOSTREAM:
                    continue
                if j >= nent or j == 0 or reach[j] is not None:
                    raise Unscannable(UNREADABLE)
                if e[2] == 2 and lv == level + 1:
                    raise Unscannable(UNREADABLE)   # a stream has no children
                reach[j] = lv
                todo.append((j, lv))
        for i, e in enumerate(ents):
            if reach[i] is None and e[2] != 0:
                raise Unscannable(UNREADABLE)
        root = ents[0]
        mini_size = root[8]
        if root[9]:
            raise Unscannable(UNREADABLE)
        streams = []
        for i, level in order:
            if i == 0:
                continue
            e, nlen, etype, color, _l, _r, _c, start, size_lo, size_hi = ents[i]
            if etype not in (1, 2) or color > 1 or nlen < 4 or nlen > 64 or nlen & 1:
                raise Unscannable(UNREADABLE)
            raw_name = e[:nlen - 2]
            if e[nlen - 2:nlen] != b"\x00\x00" or \
                    any(raw_name[k] == 0 and raw_name[k + 1] == 0 for k in range(0, len(raw_name), 2)):
                raise Unscannable(UNREADABLE)
            if level > self.w.lim.max_depth:
                raise Unscannable("archive_too_deep")
            name = _ole2_name(raw_name)
            self.names.add(name)
            if level == 1:
                self.root_names.add(name)
            if etype == 2:
                if size_hi:
                    raise Unscannable(UNREADABLE)
                ent = _Entry()
                ent.index, ent.name, ent.etype, ent.start, ent.size = i, name, etype, start, size_lo
                ent.mini = 0 < size_lo < 4096
                streams.append(ent)
        if len(streams) > self.w.lim.max_files:
            raise Unscannable("too_many_members")

        # Mini stream and its table.
        self.mini_chain = []
        if mini_size:
            self.mini_chain = self.chain(root[7], fat, nsect)
            if len(self.mini_chain) != (mini_size + 511) // 512:
                raise Unscannable(UNREADABLE)
            claim(self.mini_chain)
        elif root[7] not in (_END, _FREE, 0):
            raise Unscannable(UNREADABLE)
        mfat_chain = self.chain(mfat_start, fat, nsect) if nmfat else []
        if len(mfat_chain) != nmfat or (not nmfat and mfat_start not in (_END, _FREE)):
            raise Unscannable(UNREADABLE)
        claim(mfat_chain)
        mfat = array.array("I")
        for x in mfat_chain:
            mfat.extend(self.u32s(self.sector(x)))
        self.mfat = mfat
        self.w.take(len(mfat) * 4)
        self.table_bytes += len(mfat) * 4
        nmini = mini_size // 64
        mclaimed = bytearray(max(nmini, len(mfat)))
        for ent in streams:
            if ent.size == 0:
                ent.chain = []
                if ent.start not in (_END, _FREE, 0):
                    raise Unscannable(UNREADABLE)
            elif ent.mini:
                ent.chain = self.chain(ent.start, mfat, nmini)
                if len(ent.chain) != (ent.size + 63) // 64:
                    raise Unscannable(UNREADABLE)
                for x in ent.chain:
                    if mclaimed[x]:
                        raise Unscannable(UNREADABLE)
                    mclaimed[x] = 1
            else:
                ent.chain = self.chain(ent.start, fat, nsect)
                if len(ent.chain) != (ent.size + 511) // 512:
                    raise Unscannable(UNREADABLE)
                claim(ent.chain)
        for i in range(len(mfat)):
            if not (i < nmini and mclaimed[i]) and mfat[i] not in (_FREE, 0):
                raise Unscannable(UNREADABLE)   # some writers leave unused mini entries zero
        for x in range(nsect):
            if not claimed[x] and fat[x] != _FREE:
                raise Unscannable(UNREADABLE)
        self.layout = (ents, streams, claimed, nmini, mclaimed, mini_size)   # for account()
        self.streams = streams

    def account(self, ents, streams, claimed, nmini, mclaimed, mini_size):
        """Every byte outside the structures is zero: the header's class id, the unused part of each
        directory entry and every unused entry, the slack after each stream's end (big and mini),
        the unused part of the mini stream, and every free sector."""
        buf, lo = self.buf, self.lo
        base = lo + 512

        def zero(a, b):
            if a < b and _NONZERO.search(buf, a, b):
                raise Unscannable(UNREADABLE)

        zero(lo + 8, lo + 24)
        for e, nlen, etype, color, _l, _r, _c, _s, _lo32, _hi32 in ents:
            if etype == 0:
                # zero but for the colour, the three links and the start sector (xlwt writes 1,
                # no-stream links and end-of-chain)
                if _NONZERO.search(e, 0, 67) or color > 1 or _NONZERO.search(e, 80, 116) or \
                        e[68:80] not in (b"\xff" * 12, b"\x00" * 12) or _NONZERO.search(e, 120, 128) or \
                        e[116:120] not in (b"\0\0\0\0", b"\xfe\xff\xff\xff", b"\xff\xff\xff\xff"):
                    raise Unscannable(UNREADABLE)
            else:
                # every used entry, the root too: a sane name, nothing after it, no state bits and no
                # creation time; the root may name one of the three measured class ids (Word, Excel,
                # PowerPoint) and a plausible modified time; streams and storages neither (measured:
                # no writer in the corpora sets them)
                if nlen < 4 or nlen > 64 or nlen & 1 or color > 1 or e[nlen - 2:nlen] != b"\0\0" or \
                        _NONZERO.search(e, nlen, 64) or _NONZERO.search(e, 96, 108):
                    raise Unscannable(UNREADABLE)
                if etype == 5:
                    if e[80:96] not in _ROOT_CLSIDS or not _ft_ok(struct.unpack_from("<Q", e, 108)[0]):
                        raise Unscannable(UNREADABLE)
                elif _NONZERO.search(e, 80, 116):
                    raise Unscannable(UNREADABLE)
        for ent in streams:
            if ent.size and not ent.mini:
                last = base + ent.chain[-1] * 512
                zero(last + ent.size - 512 * (len(ent.chain) - 1), last + 512)
        for x in range(len(claimed)):
            if not claimed[x]:
                zero(base + x * 512, base + x * 512 + 512)
            if x & 4095 == 0:
                self.w.light_tick()
        if not self.mini_chain:
            return
        mini_chain = self.mini_chain

        def mini_zero(a, b):
            while a < b:
                s = base + mini_chain[a // 512] * 512
                n = min(b, (a // 512 + 1) * 512) - a
                zero(s + a % 512, s + a % 512 + n)
                a += n

        for ent in streams:
            if ent.size and ent.mini:
                last = ent.chain[-1] * 64
                mini_zero(last + ent.size - 64 * (len(ent.chain) - 1), last + 64)
        for i in range(nmini):
            if not mclaimed[i]:
                mini_zero(i * 64, i * 64 + 64)
        mini_zero(nmini * 64, len(mini_chain) * 512)   # past the last whole mini sector

    def owned_ranges(self):
        """File offsets (sorted starts, ends) that hold stream data."""
        spans = []
        for ent in self.streams:
            if ent.mini:
                continue
            for x in ent.chain:
                a = self.lo + 512 + x * 512
                spans.append((a, a + 512))
        for x in self.mini_chain:
            a = self.lo + 512 + x * 512
            spans.append((a, a + 512))
        spans.sort()
        merged = []
        for a, b in spans:
            if merged and merged[-1][1] == a:
                merged[-1][1] = b
            else:
                merged.append([a, b])
        return [m[0] for m in merged], [m[1] for m in merged]

    def contiguous(self, ent):
        """The stream's bytes lie in one run in the file."""
        if ent.size == 0:
            return True
        ch = ent.chain
        if any(ch[k + 1] != ch[k] + 1 for k in range(len(ch) - 1)):
            return False
        if ent.mini:
            mc = self.mini_chain
            return all(mc[k + 1] == mc[k] + 1 for k in range(len(mc) - 1))
        return True

    def read(self, ent):
        if ent.size == 0:
            return bytearray()
        self.w.take(ent.size)
        out = bytearray()
        if ent.mini:
            for x in ent.chain:
                sec = self.mini_chain[(x * 64) // 512]
                a = self.lo + 512 + sec * 512 + (x * 64) % 512
                out += self.buf[a:a + 64]
        else:
            for x in ent.chain:
                a = self.lo + 512 + x * 512
                out += self.buf[a:a + 512]
                if len(out) & 0xFFFFF == 0:
                    self.w.tick()
        del out[ent.size:]
        return out

    def find_stream(self, name, prefix):
        for ent in self.streams:
            if ent.name == name and ent.size:
                data = self.read(ent)
                try:
                    if data.startswith(prefix):
                        return True
                finally:
                    self.w.held -= len(data)
        return False


def _ole2_stream_checks(name, data):
    """Password-protected Office 97-2003 files, old Word formats, and Excel macro and dialog sheets."""
    if name == "worddocument":
        if len(data) < 12:
            raise Unscannable(UNREADABLE)
        ident, nfib = struct.unpack_from("<HH", data, 0)
        flags, = struct.unpack_from("<H", data, 0x0A)
        if ident == 0xA5EC and flags & 0x0100:
            raise Unscannable("encrypted")
        if ident != 0xA5EC or nfib < 0xC1:
            raise Unscannable(TYPE)   # Word 6/95 and older are not read here
    elif name in ("workbook", "book"):
        _xls_checks(data)
    elif name == "current user" and len(data) >= 16:
        if struct.unpack_from("<I", data, 12)[0] == 0xF3D1C4DF:
            raise Unscannable("encrypted")


def _xls_checks(data):
    pos, n, first = 0, len(data), True
    while pos + 4 <= n:
        rtype, rlen = struct.unpack_from("<HH", data, pos)
        if first:
            if rtype not in (0x0809, 0x0409, 0x0209, 0x0009):
                return
            first = False
        elif rtype == 0x002F:
            raise Unscannable("encrypted")
        elif rtype == 0x0085 and rlen >= 6 and pos + 4 + 6 <= n and data[pos + 4 + 5] in (1, 6):
            raise Unscannable("macros")   # an Excel 4.0 macro sheet or a VBA module sheet
        elif rtype == 0x0081 and rlen >= 2 and pos + 4 + 2 <= n and data[pos + 4] & 0x10:
            raise Unscannable("macros")   # a dialog sheet
        pos += 4 + rlen


def _ole10_payload(data):
    """The embedded file inside an Ole10Native stream, located the way the engine locates it."""
    n = len(data)
    if n < 4:
        return None
    size = struct.unpack_from("<I", data, 0)[0]
    pos = 4
    if n - size >= 4:
        pos += 2
        for _ in range(2):
            z = data.find(b"\x00", pos)
            if z < 0:
                return None
            pos = z + 1
        pos += 8
        z = data.find(b"\x00", pos)
        if z < 0 or z + 5 > n:
            return None
        pos = z + 1
        size = struct.unpack_from("<I", data, pos)[0]
        pos += 4
    return (pos, min(n, pos + size)) if pos <= n else None


def _ppt_object_headers(data):
    """Offsets of every plausible embedded-object record header in a PowerPoint stream."""
    out = []
    o = data.find(b"\x11\x10")
    while o >= 0:
        h = o - 2
        if h >= 0 and h + 8 <= len(data):
            verinst, _t, rlen = struct.unpack_from("<HHI", data, h)
            if verinst & 15 == 0 and verinst >> 4 in (0, 1) and 4 <= rlen <= len(data) - h - 8:
                out.append(h)
        o = data.find(b"\x11\x10", o + 1)
    return out


def _ppt_any_object(data):
    return bool(_ppt_object_headers(data))


# ======================================================================== PDF

_PWS = b"\x00\t\n\x0c\r "
_PWS_SET = frozenset(_PWS)
_PDELIM_SET = frozenset(b"()<>[]{}/%")
_WS_COMMENTS = re.compile(rb"(?:[\x00\t\n\x0c\r ]+|%[^\r\n]*)*")
_NUM_RE = re.compile(rb"[+-]?(?:\d+(?:\.\d*)?|\.\d+)")
_UINT_RE = re.compile(rb"\d+")
_NAME_RE = re.compile(rb"[^\x00\t\n\x0c\r ()<>\[\]{}/%]*")
_HEXSTR_RE = re.compile(rb"<[0-9A-Fa-f\x00\t\n\x0c\r ]*>")
_STR_SPECIAL = re.compile(rb"[()\\]")
_NAME_ESC = re.compile(rb"#([0-9A-Fa-f]{2})")
_OBJ_HDR = re.compile(rb"(\d{1,10})[\x00\t\n\x0c\r ]+(\d{1,5})[\x00\t\n\x0c\r ]+obj(?=[\x00\t\n\x0c\r ()<>\[\]{}/%])")
_OBJ_BACK = re.compile(rb"(?<![0-9])(\d{1,10})[\x00\t\n\x0c\r ]+(\d{1,5})[\x00\t\n\x0c\r ]+obj\Z")
_XREF_SUB = re.compile(rb"(\d{1,10}) (\d{1,10})[ \t]*(?:\r\n|\r|\n)")
_XREF_ENT = re.compile(rb"(\d{10}) (\d{5}) ([nf])(?:\r\n| \r| \n|\r|\n)")
_EOL_ANY = re.compile(rb"\r\n|\r|\n")
_PDF_HEADER = re.compile(rb"%PDF-[12]\.[0-9][\x00\t\x0c ]*(?:\r\n|\r|\n)")

_FILTERS = {
    "ASCIIHexDecode": "AH", "AHx": "AH", "ASCII85Decode": "A85", "A85": "A85", "FlateDecode": "FLATE",
    "Fl": "FLATE", "LZWDecode": "LZW", "LZW": "LZW", "RunLengthDecode": "RL", "RL": "RL",
    "CCITTFaxDecode": "FAX", "CCF": "FAX", "DCTDecode": "DCT", "DCT": "DCT", "JBIG2Decode": "DCT",
    "JPXDecode": "JPX", "Crypt": "CRYPT",
}
_IMAGE_FILTERS = frozenset(("DCT", "JPX", "FAX"))
_PICTURE_KEYS = frozenset(("SMask", "Mask", "Thumb", "Image", "CompositeImage"))
_ENGINE_DUMP = frozenset(("FLATE", "DCT", "AH", "A85", "EMBEDDED", "JS", "OPENACTION", "LAUNCH", "CONTENTS"))

# The engine's PDF name table: name -> (flag, state it applies from, state it moves to).
_N, _F, _ANYS, _LIN, _JS, _OA, _LA, _CO, _S = range(9)
_ENGINE_NAMES = {
    "ASCIIHexDecode": ("AH", _F, _F), "ASCII85Decode": ("A85", _F, _F), "A85": ("A85", _F, _F),
    "AHx": ("AH", _F, _F), "EmbeddedFile": ("EMBEDDED", _N, _N), "FlateDecode": ("FLATE", _F, _F),
    "Fl": ("FLATE", _F, _F), "Image": ("IMAGE", _N, _N), "LZWDecode": ("LZW", _F, _F), "LZW": ("LZW", _F, _F),
    "RunLengthDecode": ("RL", _F, _F), "RL": ("RL", _F, _F), "CCITTFaxDecode": ("FAX", _F, _F),
    "CCF": ("FAX", _F, _F), "JBIG2Decode": ("DCT", _F, _F), "DCTDecode": ("DCT", _F, _F), "DCT": ("DCT", _F, _F),
    "JPXDecode": ("JPX", _F, _F), "Crypt": ("CRYPT", _F, _N), "Standard": ("STANDARD", _F, _F),
    "Sig": ("SIGNED", _ANYS, _N), "V": ("SIGNED", _ANYS, _N), "R": ("SIGNED", _ANYS, _N),
    "Linearized": ("DICT", _N, _LIN), "Filter": ("HASFILTERS", _ANYS, _F), "JavaScript": ("JS", _ANYS, _JS),
    "Length": ("DICT", _F, _N), "S": ("DICT", _N, _S), "Type": ("DICT", _N, _N),
    "OpenAction": ("OPENACTION", _ANYS, _OA), "Launch": ("LAUNCH", _ANYS, _LA), "Page": ("PAGE", _N, _N),
    "Contents": ("CONTENTS", _N, _CO),
}
for _k in ("Author", "Producer", "CreationDate", "ModDate", "Creator", "Title", "Keywords", "Subject", "Pages",
           "Colors", "RichMedia", "AcroForm", "XFA"):
    _ENGINE_NAMES[_k] = ("DICT", _N, _N)
_ENGINE_KNOWN = frozenset(("AH", "RL", "A85", "FLATE", "LZW", "FAX", "DCT", "JPX", "CRYPT"))
_ENGINE_NAME_END = frozenset(b" \t\r\n/>[]<(")
_ENGINE_WS = frozenset(b"\x00\t\n\x0c\r ")


class _Name(str):
    __slots__ = ()


class _Ref(tuple):
    __slots__ = ()


class _Str(bytes):
    __slots__ = ()


class _PDict(dict):
    pass


class _PObj(object):
    __slots__ = ("num", "gen", "hdr", "kw", "kw_end", "value", "stream", "endobj")


def _pdf_nextlinestart(buf, p, end):
    while p < end and buf[p] not in (0x0D, 0x0A):
        p += 1
    if p >= end:
        return None
    while p < end and buf[p] in (0x0D, 0x0A):
        p += 1
    return p if p < end else None


def _pdf_nextobject(buf, p, end):
    """The engine's pdf_nextobject: where the next value starts, or None."""
    inobject = True
    while p < end:
        c = buf[p]
        if c in (0x0A, 0x0D, 0x25):
            q = _pdf_nextlinestart(buf, p, end)
            if q is None:
                return None
            p = q
            inobject = False
        elif c in (0x20, 0x09, 0x5B, 0x0B, 0x0C, 0x3C):
            inobject = False
            p += 1
        elif c in (0x2F, 0x28):
            return p
        elif not inobject:
            return p
        else:
            p += 1
    return None


def _strntol(buf, p, end):
    """The engine's cli_strntol_wrap (base 10, stop at a non-digit): (value, end) or None."""
    q = p
    while q < end and buf[q] in b" \t\n\x0b\x0c\r":
        q += 1
    if q >= end:
        return None
    neg = False
    if buf[q] in b"+-":
        neg = buf[q] == 0x2D
        q += 1
        if q >= end:
            return None
    s = q
    while q < end and 0x30 <= buf[q] <= 0x39:
        q += 1
    if q == s:
        return None
    v = int(bytes(buf[s:q]))
    if v > 0x7FFFFFFFFFFFFFFF:
        return None
    return (-v if neg else v), q


class _Pdf(object):
    """A small real tokenizer for one PDF, checked against the engine's own reading of the same bytes."""

    def __init__(self, w, buf, lo, hi, depth):
        self.w, self.buf, self.lo, self.hi, self.depth = w, buf, lo, hi, depth
        self.objs = []
        self.xref_tables = []     # (keyword offset, {num: (offset, gen)})
        self.trailers = []
        self.startxrefs = []
        self.lengths = {}
        self.objstm_by_num = None
        self.pdf_marks = None

    # -- lexer

    def ws(self, p):
        return _WS_COMMENTS.match(self.buf, p, self.hi).end()

    def delim_at(self, p):
        return p >= self.hi or self.buf[p] in _PWS_SET or self.buf[p] in _PDELIM_SET

    def value(self, p, depth=0):
        if depth > 64:
            raise Unscannable(P_STRUCT)
        buf, hi = self.buf, self.hi
        p = self.ws(p)
        if p >= hi:
            raise Unscannable(P_STRUCT)
        c = buf[p]
        if c == 0x2F:
            return self.name(p)
        if c == 0x3C:
            if p + 1 < hi and buf[p + 1] == 0x3C:
                return self.pdict(p, depth)
            m = _HEXSTR_RE.match(buf, p, hi)
            if not m:
                raise Unscannable(P_STRUCT)
            return _Str(buf[p:m.end()]), m.end()
        if c == 0x28:
            return self.string(p)
        if c == 0x5B:
            out = []
            p += 1
            while True:
                p = self.ws(p)
                if p >= hi:
                    raise Unscannable(P_STRUCT)
                if buf[p] == 0x5D:
                    return out, p + 1
                v, p = self.value(p, depth + 1)
                out.append(v)
                if len(out) & 255 == 0:
                    self.w.light_tick()
        m = _NUM_RE.match(buf, p, hi)
        if m:
            if not self.delim_at(m.end()):
                raise Unscannable(P_STRUCT)
            text = m.group(0)
            if b"." in text:
                return float(text), m.end()
            a = int(text)
            q = self.ws(m.end())
            m2 = _UINT_RE.match(buf, q, hi)
            if m2 and text.isdigit() and self.delim_at(m2.end()):
                r = self.ws(m2.end())
                if r < hi and buf[r] == 0x52 and self.delim_at(r + 1):
                    return _Ref((a, int(m2.group(0)))), r + 1
            return a, m.end()
        for word, val in ((b"true", True), (b"false", False), (b"null", None)):
            if buf.startswith(word, p, hi) and self.delim_at(p + len(word)):
                return val, p + len(word)
        raise Unscannable(P_STRUCT)

    def name(self, p):
        m = _NAME_RE.match(self.buf, p + 1, self.hi)
        raw = m.group(0)
        if b"#" in raw:
            if raw.count(b"#") != len(_NAME_ESC.findall(raw)):
                raise Unscannable(P_STRUCT)
            raw = _NAME_ESC.sub(lambda x: bytes([int(x.group(1), 16)]), raw)
        return _Name(raw.decode("latin-1")), m.end()

    def string(self, p):
        buf, hi = self.buf, self.hi
        depth = 0
        q = p
        while True:
            m = _STR_SPECIAL.search(buf, q, hi)
            if not m:
                raise Unscannable(P_STRUCT)
            s = m.start()
            c = buf[s]
            if c == 0x5C:
                q = s + 2
                continue
            if c == 0x28:
                depth += 1
            else:
                depth -= 1
                if depth == 0:
                    return _Str(buf[p:s + 1]), s + 1
            q = s + 1

    def pdict(self, p, depth):
        buf, hi = self.buf, self.hi
        d = _PDict()
        raws = {}
        start = p
        p += 2
        while True:
            p = self.ws(p)
            if p + 1 < hi and buf[p] == 0x3E and buf[p + 1] == 0x3E:
                d.span = (start, p + 2)
                return d, p + 2
            if p >= hi or buf[p] != 0x2F:
                raise Unscannable(P_STRUCT)
            key, p = self.name(p)
            v0 = self.ws(p)
            val, p = self.value(p, depth + 1)
            raw = bytes(buf[v0:p])
            if key in d and raws[key] != raw:
                raise Unscannable(P_STRUCT)   # the same key twice with different values
            d[key] = val
            raws[key] = raw

    # -- the file, top level

    def run(self):
        w, buf, lo, hi = self.w, self.buf, self.lo, self.hi
        # A file that names /Encrypt near its end is treated as encrypted.
        if buf.find(b"/Encrypt", max(lo, hi - 2048), hi) >= 0:
            raise Unscannable("encrypted")
        self.index_headers()
        self.parse()
        if len(self.objs) >= 65536:
            raise Unscannable("pdf_too_many_objects")
        self.encryption_and_linearized()
        self.engine_objects()
        self.xref_checks()
        self.objstms = {}
        self.decode_structures()
        self.active_content()
        self.streams()

    def index_headers(self):
        """Every `N G obj` header in the file, for resolving indirect stream lengths."""
        self.headers = {}
        buf, lo, hi = self.buf, self.lo, self.hi
        for o in self.w.finds(buf, b"obj", lo + 1, hi):
            if not (self.delim_at(o + 3) and buf[o - 1] in _PWS_SET):
                continue
            a = max(lo, o - 64)
            m = _OBJ_BACK.search(bytes(buf[a:o + 3]))
            if m and (m.start() > 0 or a == lo):
                key = (int(m.group(1)), int(m.group(2)))
                self.headers.setdefault(key, []).append(o + 3)

    def length_of(self, d):
        v = d.get("Length")
        if isinstance(v, int) and not isinstance(v, bool) and v >= 0:
            return v
        if isinstance(v, _Ref):
            if v in self.lengths:
                return self.lengths[v]
            values = set()
            for kw_end in self.headers.get(tuple(v), ()):
                try:
                    val, q = self.value(kw_end)
                except Unscannable:
                    raise Unscannable("pdf_length_mismatch")
                if not (isinstance(val, int) and not isinstance(val, bool)) or val < 0:
                    raise Unscannable("pdf_length_mismatch")
                values.add(val)
            if len(values) != 1:
                raise Unscannable("pdf_length_mismatch")
            self.lengths[v] = values.pop()
            return self.lengths[v]
        raise Unscannable("pdf_length_mismatch")

    def parse(self):
        w, buf, lo, hi = self.w, self.buf, self.lo, self.hi
        m = _PDF_HEADER.match(buf, lo, hi)
        if not m:
            raise Unscannable(P_STRUCT)
        p = m.end()
        last_eof = None
        while True:
            w.light_tick()
            # whitespace and comments, noting the end of the line of each %%EOF
            q = _WS_COMMENTS.match(buf, p, hi).end()
            e = buf.rfind(b"%%EOF", p, q)
            if e >= 0:
                eol = _EOL_ANY.search(buf, e, q)
                last_eof = eol.end() if eol else q
            p = q
            if p >= hi:
                break
            if buf.startswith(b"xref", p, hi) and self.delim_at(p + 4):
                p = self.xref_table(p)
            elif buf.startswith(b"trailer", p, hi) and self.delim_at(p + 7):
                d, p = self.value(p + 7)
                if not isinstance(d, _PDict):
                    raise Unscannable(P_STRUCT)
                self.trailers.append(d)
            elif buf.startswith(b"startxref", p, hi) and self.delim_at(p + 9):
                q = self.ws(p + 9)
                m = _UINT_RE.match(buf, q, hi)
                if not m:
                    raise Unscannable(P_STRUCT)
                self.startxrefs.append(int(m.group(0)))
                p = m.end()
            else:
                m = _OBJ_HDR.match(buf, p, hi)
                if not m:
                    if last_eof is not None and p >= last_eof:
                        raise Unscannable("trailing_data")
                    raise Unscannable(P_STRUCT)
                p = self.indirect(m)
        if last_eof is None:
            raise Unscannable(P_STRUCT)
        if hi - last_eof > 1024:
            raise Unscannable("trailing_data")

    def indirect(self, m):
        buf, hi = self.buf, self.hi
        o = _PObj()
        o.num, o.gen = int(m.group(1)), int(m.group(2))
        o.hdr = m.start()
        o.kw_end = m.end()
        o.kw = m.end() - 3
        o.value, p = self.value(o.kw_end)
        p = self.ws(p)
        o.stream = None
        if isinstance(o.value, _PDict) and buf.startswith(b"stream", p, hi):
            kw = p
            q = p + 6
            if buf.startswith(b"\r\n", q, hi):
                ds = q + 2
            elif buf.startswith(b"\n", q, hi):
                ds = q + 1
            else:
                raise Unscannable(P_STRUCT)
            length = self.length_of(o.value)
            de = ds + length
            if de > hi:
                raise Unscannable("pdf_length_mismatch")
            r = de
            if buf.startswith(b"\r\n", r, hi):
                r += 2
            elif r < hi and buf[r] in (0x0A, 0x0D):
                r += 1
            if not buf.startswith(b"endstream", r, hi):
                raise Unscannable("pdf_length_mismatch")
            o.stream = (kw, ds, de, r)
            p = self.ws(r + 9)
        if not (buf.startswith(b"endobj", p, hi) and self.delim_at(p + 6)):
            raise Unscannable(P_STRUCT)
        o.endobj = p
        self.objs.append(o)
        return p + 6

    def xref_table(self, p):
        buf, hi = self.buf, self.hi
        start = p
        q = p + 4
        while q < hi and buf[q] in b" \t":
            q += 1
        m = _EOL_ANY.match(buf, q, hi)
        if not m:
            raise Unscannable(P_STRUCT)
        q = m.end()
        table = {}
        while True:
            m = _XREF_SUB.match(buf, q, hi)
            if not m:
                break
            first, count = int(m.group(1)), int(m.group(2))
            q = m.end()
            for i in range(count):
                e = _XREF_ENT.match(buf, q, hi)
                if not e:
                    raise Unscannable(P_STRUCT)
                if e.group(3) == b"n":
                    table[first + i] = (int(e.group(1)), int(e.group(2)))
                q = e.end()
                if i & 1023 == 0:
                    self.w.light_tick()
        self.xref_tables.append((start - self.lo, table))
        return q

    # -- the engine's reading of the same bytes

    def encryption_and_linearized(self):
        for d in self.trailers:
            if "Encrypt" in d:
                raise Unscannable("encrypted")
        for o in self.objs:
            v = o.value
            if isinstance(v, _PDict):
                if v.get("Type") == "XRef" and "Encrypt" in v:
                    raise Unscannable("encrypted")
                if "Linearized" in v:
                    # /Encrypt in the 1 KiB before a linearization hint offset counts as well
                    for x in _ints(v):
                        a = self.lo + x
                        if self.lo < a <= self.hi and self.buf.find(b"/Encrypt", max(self.lo, a - 1024), a) >= 0:
                            raise Unscannable("encrypted")

    def engine_objects(self):
        """Every object ends at the first `endobj` after its header, and no `obj` word stands outside a header."""
        buf, lo, hi = self.buf, self.lo, self.hi
        prev = lo
        for o in self.objs:
            self.no_obj_word(prev, o.hdr)
            # the engine's backward reading of the numbers before `obj`
            got = _engine_header(buf, prev, o.kw - 1)
            if got != (o.num, o.gen & 0xFF) or buf[o.kw - 1] not in _ENGINE_WS:
                raise Unscannable(P_STRUCT)
            e = buf.find(b"endobj", o.kw_end, hi)
            if e != o.endobj:
                raise Unscannable(P_STRUCT)
            prev = o.endobj + 6
        self.no_obj_word(prev, hi)

    def no_obj_word(self, a, b):
        for o in self.w.finds(self.buf, b"obj", a + 1, b):
            if self.buf[o - 1] in _ENGINE_WS:
                raise Unscannable(P_STRUCT)

    def xref_checks(self):
        at = {}
        for o in self.objs:
            at[o.hdr - self.lo] = (o.num, o.gen)
        xref_at = {off for off, _t in self.xref_tables}
        stream_xrefs = set()
        for o in self.objs:
            if isinstance(o.value, _PDict) and o.value.get("Type") == "XRef" and o.stream:
                stream_xrefs.add(o.hdr - self.lo)
        for off, table in self.xref_tables:
            for num, (offset, gen) in table.items():
                if num == 0 and gen == 65535 or offset == 0:
                    continue   # offset 0 names no object: readers treat the entry as missing
                if at.get(offset) != (num, gen):
                    raise Unscannable(P_STRUCT)
        targets = xref_at | stream_xrefs
        if not self.startxrefs:
            raise Unscannable(P_STRUCT)
        for x in self.startxrefs:
            if x not in targets and x != 0:   # 0: the first-page trailer of a linearized file
                raise Unscannable(P_STRUCT)
        for d in self.trailers + [o.value for o in self.objs if (o.hdr - self.lo) in stream_xrefs]:
            for key in ("Prev", "XRefStm"):
                v = d.get(key)
                if v is not None and v not in targets:
                    raise Unscannable(P_STRUCT)
        self.at = at
        self.stream_xrefs = stream_xrefs

    # -- object and cross-reference streams

    def decode_structures(self):
        by_num = {}
        for o in self.objs:
            by_num.setdefault(o.num, []).append(o)
        self.by_num = by_num
        for o in self.objs:
            v = o.value
            if not (o.stream and isinstance(v, _PDict)):
                continue
            t = v.get("Type")
            if t not in ("ObjStm", "XRef"):
                continue
            data = self.decoded(o, allow_predictor=t == "XRef")
            held = 0 if data is None else len(data)
            if data is None:
                _kw, ds, de, _es = o.stream
                data = bytes(self.buf[ds:de])
            try:
                if t == "ObjStm":
                    self.objstms[(o.num, o.gen)] = self.read_objstm(o, data)
                else:
                    self.read_xref_stream(o, data)
            finally:
                self.w.held -= held
        if sum(len(x) for x in self.objstms.values()) + len(self.objs) >= 65536:
            raise Unscannable("pdf_too_many_objects")

    def read_objstm(self, o, data):
        d = o.value
        n, first = d.get("N"), d.get("First")
        if not isinstance(n, int) or not isinstance(first, int) or n < 0 or not 0 <= first <= len(data):
            raise Unscannable(P_STRUCT)
        sub = _Pdf(self.w, data, 0, len(data), self.depth)
        p = 0
        pairs = []
        for _ in range(n):
            a, p = sub.value(p)
            b, p = sub.value(p)
            if not (isinstance(a, int) and isinstance(b, int)) or isinstance(a, _Ref):
                raise Unscannable(P_STRUCT)
            pairs.append((a, b))
        if sub.ws(p) > first:
            raise Unscannable(P_STRUCT)
        values = []
        last = -1
        for k, (num, off) in enumerate(pairs):
            if off <= last and k:
                raise Unscannable(P_STRUCT)
            last = off
            at = first + off
            end = first + pairs[k + 1][1] if k + 1 < n else len(data)
            if at > end:
                raise Unscannable(P_STRUCT)
            sub.hi = end
            v, q = sub.value(at)
            if sub.ws(q) != end:
                raise Unscannable(P_STRUCT)
            sub.hi = len(data)
            values.append((num, v, bytes(data[at:end])))
        return values

    def read_xref_stream(self, o, data):
        d = o.value
        wv = d.get("W")
        size = d.get("Size")
        if not (isinstance(wv, list) and len(wv) == 3 and all(isinstance(x, int) and 0 <= x <= 8 for x in wv)):
            raise Unscannable(P_STRUCT)
        index = d.get("Index", [0, size])
        if not (isinstance(index, list) and len(index) % 2 == 0 and all(isinstance(x, int) for x in index)):
            raise Unscannable(P_STRUCT)
        row = sum(wv)
        count = sum(index[1::2])
        data = _xref_unpredict(d, data, row, count)
        if len(data) != row * count:
            raise Unscannable(P_STRUCT)
        pos = 0
        for k in range(0, len(index), 2):
            for num in range(index[k], index[k] + index[k + 1]):
                f = []
                for x in wv:
                    f.append(int.from_bytes(data[pos:pos + x], "big") if x else None)
                    pos += x
                t = 1 if f[0] is None else f[0]
                if t == 1:
                    if self.at.get(f[1]) != (num, f[2] or 0):
                        raise Unscannable(P_STRUCT)
                elif t == 2:
                    if f[1] not in self.by_num:
                        raise Unscannable(P_STRUCT)
                elif t != 0:
                    raise Unscannable(P_STRUCT)
            self.w.light_tick()

    # -- active content, embedded files

    def active_content(self):
        """Embedded-file references, every place that names an object, and the JavaScript strings,
        which are read as parts of their own."""
        self.ef_refs = set()
        self.js_refs = set()
        self.places = {}   # (num, gen) -> {(the object that names it, the key above, the key)}
        items = [(o.value, bytes(self.buf[o.kw_end:o.endobj]), (o.num, o.gen), False) for o in self.objs]
        items += [(d, None, None, False) for d in self.trailers]
        for vals in self.objstms.values():
            items.extend((v, raw, (num, 0), True) for num, v, raw in vals)
        budget = [2000000]
        scripts = []
        ef_dicts = []

        def visit(v, depth, raw, owner, in_objstm, parent, key):
            budget[0] -= 1
            if budget[0] < 0 or depth > 64:
                raise Unscannable(P_STRUCT)
            if isinstance(v, _Ref):
                self.places.setdefault(tuple(v), set()).add((owner, parent, key))
            elif isinstance(v, _PDict):
                for k, x in v.items():
                    if k == "JS" and isinstance(x, (_Str, _Ref)):
                        scripts.append((x, raw, in_objstm))
                    if k == "EF":
                        if isinstance(x, _PDict):
                            for y in x.values():
                                if isinstance(y, _Ref):
                                    self.ef_refs.add(tuple(y))
                        elif isinstance(x, _Ref):
                            ef_dicts.append(tuple(x))
                    visit(x, depth + 1, raw, owner, in_objstm, key, k)
            elif isinstance(v, list):
                for x in v:
                    visit(x, depth + 1, raw, owner, in_objstm, parent, key)

        for v, raw, owner, in_objstm in items:
            visit(v, 0, raw, owner, in_objstm, None, None)
        # an embedded-file dictionary held in an object of its own
        for ref in ef_dicts:
            for val in self.values_of(ref):
                if isinstance(val, _PDict):
                    for y in val.values():
                        if isinstance(y, _Ref):
                            self.ef_refs.add(tuple(y))
        # objects that are resource dictionaries of pictures (named only under /XObject)
        self.xobject_dicts = {r for r, ps in self.places.items() if all(k == "XObject" for _o, _p, k in ps)}
        streams = {(o.num, o.gen) for o in self.objs if o.stream}
        for x, raw, in_objstm in scripts:
            self.w.light_tick()
            if isinstance(x, _Ref):
                if tuple(x) in streams:
                    self.js_refs.add(tuple(x))
                    continue   # a script stream is read with the other streams
                raise Unscannable("pdf_javascript")   # a script string held in another object
            if in_objstm and bytes(x)[:1] != b"(":
                raise Unscannable("pdf_javascript")   # in an object stream, only a literal string as written
            text = _pdf_string_bytes(x)
            if text != _engine_string_bytes(x) or raw is None or \
                    raw.find(b"/JS", raw.find(b"/JavaScript") + 1) < 0 or b"/JavaScript" not in raw:
                raise Unscannable("pdf_javascript")   # the script's bytes must stand as written
            self.w.take(len(text))
            self.w.part(bytearray(text), self.depth + 1, PDFSTREAM)

    def values_of(self, ref):
        """The values of the objects a reference names (in the file body and in object streams)."""
        num, gen = ref
        if self.objstm_by_num is None:
            self.objstm_by_num = {}
            for vals in self.objstms.values():
                for n, v, _raw in vals:
                    self.objstm_by_num.setdefault(n, []).append(v)
        out = [o.value for o in self.by_num.get(num, ()) if o.gen == gen]
        if gen == 0:
            out.extend(self.objstm_by_num.get(num, ()))
        return out

    def picture_only(self, o):
        """Whether every place that names this stream uses it as a picture: an entry of an /XObject
        resource dictionary, or a mask, soft mask, thumbnail, alternate or composite image."""
        for owner, parent, key in self.places.get((o.num, o.gen), ()):
            if not (parent == "XObject" or key in _PICTURE_KEYS or
                    (parent is None and owner in self.xobject_dicts)):
                return False
        return True

    # -- streams

    def streams(self):
        # A stream named as a page's /Contents by an object in the file body is read whatever
        # its filters.
        refs = []
        for o in self.objs:
            self.w.light_tick()
            _engine_dict(self.buf, self.lo, o.kw_end, o.endobj - o.kw_end, self.hi, refs)
        count = {}
        for o in self.objs:
            key = (o.num, o.gen & 0xFF)
            count[key] = count.get(key, 0) + 1
        self.contents = {r for r in refs if count.get(r) == 1}
        for o in self.objs:
            if not o.stream:
                k = self.buf.find(b"stream", o.kw_end, o.endobj)
                if k >= 0:
                    self.w.light_tick()
                    self.word_stream(o, k)
        for o in self.objs:
            if o.stream:
                self.w.tick()
                self.one_stream(o)

    def word_stream(self, o, k):
        """An object with no stream whose text holds the word `stream` (in a string, a name or a
        title): the bytes after the word, to the next `endstream` or the end of the file, must be
        unfiltered plain text or data that does not start like a web page, with no PDF header
        in them."""
        buf, hi = self.buf, self.hi
        q = k + 6
        if buf.startswith(b"\r\n", q, hi):
            q += 2
        elif buf.startswith(b"\n", q, hi):
            q += 1
        e = buf.find(b"endstream", q, hi)
        if e < 0:
            e = hi
        eng = _engine_dict(buf, self.lo, o.kw_end, o.endobj - o.kw_end, hi)
        if eng is None or eng[0] or classify(buf, q, e, text_scan=False) != K_DATA or \
                _HTML_START.search(buf, q, min(e, q + HTML_SNIFF)) or self.pdf_mark_in(q, e):
            raise Unscannable(P_STRUCT)

    def pdf_mark_in(self, a, b):
        """Whether a PDF header (other than the file's own) starts in buf[a:b]."""
        if self.pdf_marks is None:
            self.pdf_marks = [m.start() for m in self.w.finds_re(_PDF_ANYWHERE, self.buf, self.lo + 1, self.hi)]
        i = bisect.bisect_left(self.pdf_marks, a)
        return i < len(self.pdf_marks) and self.pdf_marks[i] < b

    def filters_of(self, d):
        f = d.get("Filter")
        if f is None:
            names = []
        elif isinstance(f, _Name):
            names = [f]
        elif isinstance(f, list) and all(isinstance(x, _Name) for x in f):
            names = list(f)
        else:
            raise Unscannable("pdf_filter_ambiguous")   # an indirect or malformed filter value
        out = []
        for x in names:
            if x not in _FILTERS:
                raise Unscannable("pdf_filter_not_supported")
            out.append(_FILTERS[x])
        if "CRYPT" in out:
            raise Unscannable("encrypted")
        for k, x in enumerate(out):
            if x in _IMAGE_FILTERS and k != len(out) - 1:
                raise Unscannable("pdf_filter_not_supported")
        if len(out) > 4:
            raise Unscannable("pdf_filter_not_supported")
        for key in ("F", "FFilter", "FDecodeParms"):
            if key in d:
                raise Unscannable(P_STRUCT)   # stream data held in another file
        return out

    def params_of(self, d, n):
        p = d.get("DecodeParms", d.get("DP"))
        if p is None:
            return [None] * n
        if isinstance(p, _PDict):
            return [p] + [None] * (n - 1)
        if isinstance(p, list) and len(p) == n and all(x is None or isinstance(x, _PDict) for x in p):
            return p
        raise Unscannable("pdf_filter_not_supported")

    def decoded(self, o, allow_predictor=False, engine_end=None):
        """The stream's data through all of its non-image filters, held (the caller releases it),
        or None when there is nothing to decode (the data is read where it lies)."""
        d = o.value
        filters = self.filters_of(d)
        params = self.params_of(d, len(filters))
        _kw, ds, de, _es = o.stream
        mv = memoryview(self.buf)
        data = mv[ds:de]
        engine_in = mv[ds:engine_end] if engine_end is not None else data
        out = None
        for name, prm in zip(filters, params):
            if name in _IMAGE_FILTERS:
                break
            predictor = prm.get("Predictor", 1) if prm else 1
            if predictor != 1 and not allow_predictor:
                raise Unscannable("pdf_filter_not_supported")
            if name == "LZW":
                if prm and "EarlyChange" in prm or self.buf.find(b"EarlyChange", o.kw_end, ds) >= 0:
                    raise Unscannable("pdf_filter_not_supported")
            src = data if out is None else memoryview(out)
            res = _PDF_DECODERS[name](self.w, src)
            if name == "FLATE":
                _engine_flate_cut(self.w, engine_in if out is None else src, len(res))
            if out is not None:
                self.w.held -= len(out)
            out = res
        return out

    def one_stream(self, o):
        buf, lo, hi = self.buf, self.lo, self.hi
        d = o.value
        kw, ds, de, es = o.stream
        filters = self.filters_of(d)
        # 1. the engine's view of the stream's start and end
        if buf.find(b"stream", o.kw_end, kw) >= 0:
            raise Unscannable(P_STRUCT)
        q = kw + 6
        if buf.startswith(b"\r\n", q, hi):
            eng_ds = q + 2
            if eng_ds + 2 < o.endobj and buf[eng_ds] == 0x0A:
                eng_ds += 1   # a following line feed counts as part of the line end
        elif buf.startswith(b"\n", q, hi):
            eng_ds = q + 1
        else:
            eng_ds = q
        if eng_ds != ds:
            raise Unscannable("pdf_length_mismatch")
        eng_es = buf.find(b"endstream", ds, o.endobj)
        if eng_es != es:
            raise Unscannable("pdf_length_mismatch")
        stream_size = es - ds
        # 2. the engine's filters and flags, from its own reading of the dictionary
        eng = _engine_dict(buf, lo, o.kw_end, o.endobj - o.kw_end, hi)
        if eng is None:
            raise Unscannable("pdf_filter_ambiguous")
        eng_filters, flags = eng
        # 3. the engine's length
        eng_len = self.engine_length(o, ds, "FLATE" in flags, stream_size)
        if eng_len < de - ds:
            # A line end that ends the data of an unfiltered stream may count either way.
            if filters or de - ds - eng_len > 2 or _NONEOL.search(buf, ds + eng_len, de):
                raise Unscannable("pdf_length_mismatch")
        elif _NONEOL.search(buf, de, ds + eng_len):
            raise Unscannable("pdf_length_mismatch")
        extra_flate = False
        if eng_filters != filters:
            if eng_filters == filters + ["FLATE"] and filters and filters[-1] not in _IMAGE_FILTERS:
                extra_flate = True
            else:
                raise Unscannable("pdf_filter_ambiguous")
        if (o.num, o.gen & 0xFF) in self.contents:
            flags = flags | {"CONTENTS"}
        dumped = engine_dumps(flags)
        ef = (o.num, o.gen) in self.ef_refs or d.get("Type") == "EmbeddedFile"
        if not dumped:
            if (o.num, o.gen) in self.js_refs:
                raise Unscannable("pdf_javascript")
            if d.get("Subtype") == "Image" and not ef and d.get("Type") in (None, "XObject") and self.picture_only(o):
                return   # picture data, used only as a picture, is accepted as picture data
            raise Unscannable("pdf_stream_not_read")
        if ef:
            for prm in self.params_of(d, len(filters)):
                if prm and prm.get("Predictor", 1) != 1:
                    raise Unscannable("pdf_filter_not_supported")
        allow_predictor = d.get("Type") == "XRef" or d.get("Subtype") == "Image"
        ctx = TOP if ef else PDFSTREAM
        content = self.decoded(o, allow_predictor=allow_predictor, engine_end=ds + eng_len)
        if content is None:
            if de - ds > self.w.lim.max_member:
                raise Unscannable(TOO_LARGE)
            self.w.count_file()
            self.w.add_total(de - ds)
            self.w.obj(buf, ds, de, self.depth + 1, ctx)
            return
        try:
            if extra_flate and _engine_flate_output(content):
                raise Unscannable("pdf_filter_ambiguous")
            self.w.count_file()
            self.w.add_total(len(content))
            self.w.obj(content, 0, len(content), self.depth + 1, ctx)
        finally:
            self.w.held -= len(content)

    def engine_length(self, o, ds, flate, stream_size):
        """find_length and the size rules of the engine's pdf_extract_obj."""
        buf = self.buf
        start = o.kw_end
        dict_len = ds - start
        length = _engine_find_length(self, buf, start, dict_len, o)
        if length > stream_size:
            length = stream_size
        if not flate and length == 0:
            length = stream_size
            q = ds + stream_size - 1
            if length > 0:
                if buf[q] == 0x0A:
                    length -= 1
                    if length > 0 and buf[q - 1] == 0x0D:
                        length -= 1
                elif buf[q] == 0x0D:
                    length -= 1
        elif stream_size > length + 2:
            length = stream_size
        if length == 0:
            length = stream_size
        return length


_NONEOL = re.compile(rb"[^\r\n]")


_STR_ESC = {0x6E: 0x0A, 0x72: 0x0D, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0C, 0x28: 0x28, 0x29: 0x29, 0x5C: 0x5C}


def _pdf_string_bytes(s):
    """A string's bytes as a PDF reader decodes them (literal or hexadecimal)."""
    raw = bytes(s)
    if raw[:1] == b"<":
        digits = bytes(c for c in raw[1:-1] if c not in _PWS_SET)
        if len(digits) & 1:
            digits += b"0"
        return binascii.a2b_hex(digits)
    body = raw[1:-1]
    out = bytearray()
    i, n = 0, len(body)
    while i < n:
        c = body[i]
        if c == 0x5C and i + 1 < n:
            e = body[i + 1]
            i += 2
            if e in _STR_ESC:
                out.append(_STR_ESC[e])
            elif 0x30 <= e <= 0x37:
                v = e - 0x30
                for _ in range(2):
                    if i < n and 0x30 <= body[i] <= 0x37:
                        v = v * 8 + body[i] - 0x30
                        i += 1
                out.append(v & 0xFF)
            elif e == 0x0D:
                if i < n and body[i] == 0x0A:
                    i += 1
            elif e != 0x0A:
                out.append(e)
        elif c == 0x0D:
            out.append(0x0A)
            i += 1
            if i < n and body[i] == 0x0A:
                i += 1
        else:
            if c != 0x5C:
                out.append(c)
            i += 1
    return bytes(out)


def _engine_string_bytes(s):
    """The bytes a script string must stand for as written: a literal string as it stands in
    the file, a hexadecimal one decoded; cut at the first NUL. None when there are none."""
    raw = bytes(s)
    if raw[:1] == b"<":
        body = raw[1:-1].lstrip(b"\n")
        if len(body) & 1 or not re.fullmatch(rb"[0-9A-Fa-f]*", body):
            return None
        out = binascii.a2b_hex(body)
    else:
        out = raw[1:-1]
    cut = out.find(b"\x00")
    return out if cut < 0 else out[:cut]


def _ints(v, depth=0):
    out = []
    if depth > 8:
        return out
    if isinstance(v, bool):
        return out
    if isinstance(v, int):
        out.append(v)
    elif isinstance(v, (list, _PDict)):
        for x in (v.values() if isinstance(v, _PDict) else v):
            out.extend(_ints(x, depth + 1))
    return out


def _engine_header(buf, start, obj_begin):
    """The engine's backward reading of `N G` before the whitespace at obj_begin."""
    g = obj_begin - 1
    while g > start and buf[g] in _ENGINE_WS:
        g -= 1
    while g > start and 0x30 <= buf[g] <= 0x39:
        g -= 1
    gen = _strntol(buf, g, obj_begin)
    if gen is None or gen[0] < 0:
        return None
    o = g - 1
    while o > start and buf[o] in _ENGINE_WS:
        o -= 1
    while o > start and 0x30 <= buf[o] <= 0x39:
        o -= 1
    num = _strntol(buf, o, g)
    if num is None or num[0] < 0:
        return None
    return num[0], gen[0] & 0xFF


def _engine_find_length(pdf, buf, start, dict_len, obj):
    end = start + dict_len
    if dict_len < 8:
        return 0
    i = buf.find(b"/Length", start, end)
    if i < 0:
        return 0
    i += 1
    v = _pdf_nextobject(buf, i, end)
    if v is None:
        return 0
    got = _strntol(buf, v, end)
    if got is None or got[0] < 0:
        return 0
    length = got[0]
    obj_start = v
    q = v
    while q < end and 0x30 <= buf[q] <= 0x39:
        q += 1
    if q < end and buf[q] == 0x20:
        q += 1
        got = _strntol(buf, q, end)
        if got is None or got[0] < 0:
            return 0
        genid = got[0]
        while q < end and 0x30 <= buf[q] <= 0x39:
            q += 1
        if end - q < 2:
            return 0
        if buf[q] == 0x20 and buf[q + 1] == 0x52:
            target = _engine_find_obj(pdf, obj, length, genid & 0xFF)
            if target is None:
                return 0
            a = target.kw_end
            v2 = _pdf_nextobject(buf, a, pdf.hi)
            if v2 is None:
                return 0
            got = _strntol(buf, v2, pdf.hi)
            if got is None or got[0] < 0:
                return 0
            length = got[0]
    if (obj_start - pdf.lo) + length + 5 > pdf.hi - pdf.lo:
        length = (pdf.hi - pdf.lo) - (obj_start - pdf.lo) - 5
    return max(length, 0)


def _engine_find_obj(pdf, obj, num, gen):
    objs = pdf.objs
    i = objs.index(obj)
    for j in list(range(i, len(objs))) + list(range(0, i)):
        o = objs[j]
        if o.num == num and (o.gen & 0xFF) == gen:
            return o
    return None


def _engine_dict(buf, map_lo, start, size, hi, refs=None):
    """The engine's pdf_parseobj: its dictionary bounds and name scan. Returns (filters, flags) or None.

    `refs`, when given, collects the objects this dictionary names as page contents."""
    q = start
    bytesleft = size
    while True:
        nxt = _pdf_nextobject(buf, q, q + bytesleft)
        if nxt is None:
            return None
        bytesleft -= nxt - q
        if bytesleft < 0:
            return None
        a = q if q == map_lo else q - 1
        q3 = buf.find(b"<", a, nxt)
        nxt += 1
        bytesleft -= 1
        q = nxt
        if q3 >= 0 and q3 + 1 < hi and buf[q3 + 1] == 0x3C:
            break
    d = q3 + 2
    q = d
    blockopens = 1
    bytesleft = size - (q - start)
    if bytesleft < 0:
        return None
    enddict = q + bytesleft - 1
    nextclose = -1
    while q < enddict - 1 and blockopens > 0:
        nextclose = buf.find(b">", q, enddict)
        if nextclose >= 0 and nextclose + 1 < hi and buf[nextclose + 1] == 0x3E:
            while True:
                if q - 1 > nextclose:
                    return None
                nextopen = buf.find(b"<", q - 1, nextclose)
                if nextopen < 0:
                    break
                if buf[nextopen + 1] == 0x3C:
                    blockopens += 1
                q = nextopen + 2
            blockopens -= 1
            q = nextclose + 2
        elif nextclose >= 0:
            q = nextclose + 2
        else:
            break
    if blockopens:
        return None
    enddict = nextclose
    filters = []
    flags = set()
    state = _N
    q = d
    left = enddict - d
    while left > 0:
        q2 = buf.find(b"/", q, q + left)
        if q2 < 0:
            break
        left -= q2 - q
        q = q2
        name = bytearray()
        escapes = False
        i = 0
        while left > 0 and i < 63:
            q += 1
            left -= 1
            c = buf[q] if q < hi else 0
            if c == 0x23:
                h = bytes(buf[q + 1:q + 3])
                if len(h) != 2 or not all(x in b"0123456789abcdefABCDEF" for x in h):
                    break
                name.append(int(h, 16))
                q += 2
                left -= 2
                escapes = True
                i += 1
                continue
            if c in _ENGINE_NAME_END:
                break
            name.append(c)
            i += 1
        state = _engine_name(name.decode("latin-1"), state, flags, filters)
        if state == _LIN:
            state = _N
        if left > 0 and state in (_JS, _OA, _CO):
            if refs is not None and state == _CO:
                ref = _engine_ref(buf, q, q + left)
                if ref is not None:
                    refs.append(ref)
            state = _N
    return filters, flags


def _engine_ref(buf, q, end):
    """The engine's reading of `N G R` after a name (pdf_parseobj)."""
    q2 = _pdf_nextobject(buf, q, end)
    if q2 is None or not 0x30 <= buf[q2] <= 0x39:
        return None
    got = _strntol(buf, q2, end)
    if got is None or got[0] < 0:
        return None
    num = got[0]
    while q2 < end and 0x30 <= buf[q2] <= 0x39:
        q2 += 1
    q2 = _pdf_nextobject(buf, q2, end)
    if q2 is None or not 0x30 <= buf[q2] <= 0x39:
        return None
    got = _strntol(buf, q2, end)
    if got is None or got[0] < 0:
        return None
    gen = got[0] & 0xFF
    q2 = _pdf_nextobject(buf, q2, end)
    if q2 is None or buf[q2] != 0x52:
        return None
    return num, gen


def _engine_name(name, state, flags, filters):
    act = _ENGINE_NAMES.get(name)
    if act is None:
        if state == _F and "SIGNED" not in flags and not (flags & _ENGINE_KNOWN):
            flags.add("UNKNOWN")
        return state
    flag, frm, to = act
    if len(filters) < 64 and state == _F and flag in _ENGINE_KNOWN:
        filters.append(flag)
    if frm == state or frm == _ANYS:
        flags.add(flag)
        return to
    if state == _S:
        return _N
    return state


def engine_dumps(flags):
    """Whether the engine writes a stream out and scans it (pdf_extract_obj's rule; cross-object flags left out)."""
    if "HASFILTERS" in flags and not (flags & _ENGINE_DUMP):
        return False
    if "IMAGE" in flags and "DCT" not in flags:
        return False
    return True


# -- strict decoders: each accepts only input on which the engine's decoder gives the same bytes

def _engine_flate_output(data):
    """Whether `data` could inflate to any output (a doubled Flate filter is refused then)."""
    mv = memoryview(data)
    if bytes(mv[:1]) == b"\r":
        mv = mv[1:]
    for attempt in range(2):
        d = zlib.decompressobj()
        try:
            if d.decompress(mv, 1):
                return True
        except zlib.error:
            pass
        if attempt == 0:
            q = _pdf_nextlinestart(mv, 0, len(mv))
            if q is None:
                return False
            mv = mv[q:]
    return False


_ENGINE_INFLATE_CHUNK = 256 * 1024


def _engine_flate_cut(w, data, total):
    """Refuse a Flate stream whose decoded length the engine and a reader could see differently."""
    ch = _ENGINE_INFLATE_CHUNK
    if total <= ch or total - ((total - 1) // ch) * ch > 32768:
        return
    n = len(data)
    d = zlib.decompressobj()
    pos = produced = 0
    try:
        while not d.eof:
            w.tick()
            room = ch - produced % ch
            if d.unconsumed_tail:
                piece = d.decompress(d.unconsumed_tail, room)
            elif pos < n:
                take = min(IN_CHUNK, n - pos)
                piece = d.decompress(data[pos:pos + take], room)
                pos += take
            else:
                return
            produced += len(piece)
            if len(piece) == room and not d.eof and pos >= n and len(d.unconsumed_tail) <= 16 \
                    and produced < total:
                raise Unscannable("engine_partial_read")
    except zlib.error:
        return


def _pdf_flate(w, data):
    """Inflate a Flate stream: a stream cut short or with a wrong
    checksum gives the output so far (readers show the same); a stream that is corrupt
    before its end, or followed by more data, is refused."""
    head = bytes(data[:2])
    if len(head) < 2 or head[0] & 0x0F != 8 or head[0] >> 4 > 7 or (head[0] << 8 | head[1]) % 31 or head[1] & 0x20:
        raise Unscannable("pdf_filter_error")   # a zlib header first
    d = zlib.decompressobj(-15)
    out = bytearray()
    pos, n = 2, len(data)
    try:
        while not d.eof:
            w.tick()
            if d.unconsumed_tail:
                chunk = d.unconsumed_tail
            elif pos < n:
                chunk = data[pos:pos + IN_CHUNK]
                pos += len(chunk)
            else:
                break   # cut short: the output so far is what the engine and readers get
            out += d.decompress(chunk, OUT_CHUNK)
            if len(out) > w.lim.max_member:
                raise Unscannable(TOO_LARGE)
            if w.held + len(out) > w.lim.hold:
                raise Unscannable("walk_budget")
    except zlib.error:
        raise Unscannable("pdf_filter_error")
    if not out:
        raise Unscannable("pdf_filter_error")
    rest = bytes(d.unused_data) + bytes(data[pos:])
    if rest[4:].strip(_PWS):
        raise Unscannable("pdf_filter_error")   # more data after the checksum
    w.held += len(out)
    return out


_AHX_OK = re.compile(rb"[0-9A-Fa-f ]*")
_AHX_RUN = re.compile(rb"[0-9A-Fa-f]+")


def _pdf_ahx(w, data):
    raw = bytes(data)
    end = raw.find(b">")
    if end < 0 or raw[end + 1:].strip(_PWS):
        raise Unscannable("pdf_filter_error")
    body = raw[:end]
    if _AHX_OK.match(body).end() != len(body):
        raise Unscannable("pdf_filter_error")   # only spaces may separate pairs
    for m in _AHX_RUN.finditer(body):
        if (m.end() - m.start()) & 1:
            raise Unscannable("pdf_filter_error")
    digits = body.replace(b" ", b"")
    if len(digits) // 2 > w.lim.max_member:
        raise Unscannable(TOO_LARGE)
    w.take(len(digits) // 2)
    return bytearray(binascii.a2b_hex(digits))


_A85_ALLOWED = re.compile(rb"[!-uz\t\n\x0c\r ]*")
_A85_RUNS = re.compile(rb"z+|[!-u]+")
_A85_VALUES = bytes.maketrans(bytes(range(33, 118)), bytes(range(85)))
_A85_STEP = 1 << 18


def _a85_groups(values, out):
    """Append the 4-byte groups for `values` (digits 0..84, a multiple of 5 long) to `out`.

    Each group is computed in a 64-bit lane of one big integer, so the work runs at C
    speed. A group whose value does not fit in 32 bits is refused.
    """
    for at in range(0, len(values), 5 * _A85_STEP):
        part = values[at:at + 5 * _A85_STEP]
        k = len(part) // 5
        total = 0
        for i, mult in enumerate((52200625, 614125, 7225, 85, 1)):
            lanes = bytearray(8 * k)
            lanes[0::8] = part[i::5]
            total += int.from_bytes(lanes, "little") * mult
        le = total.to_bytes(8 * k, "little")
        if le[4::8].strip(b"\x00"):
            raise Unscannable("pdf_filter_error")
        group = bytearray(4 * k)
        group[0::4] = le[3::8]
        group[1::4] = le[2::8]
        group[2::4] = le[1::8]
        group[3::4] = le[0::8]
        out += group


def _pdf_a85(w, data):
    raw = bytes(data)
    end = raw.find(b"~>")
    if end < 0 or raw[end + 2:].strip(_PWS) or raw.startswith(b"<~"):
        raise Unscannable("pdf_filter_error")
    if _A85_ALLOWED.match(raw, 0, end).end() != end:
        raise Unscannable("pdf_filter_error")
    body = raw[:end].translate(None, b"\t\n\x0c\r ")
    del raw
    zs = body.count(b"z")
    est = 4 * zs + (len(body) - zs) // 5 * 4 + 4
    if est > w.lim.max_member:
        raise Unscannable(TOO_LARGE)
    w.take(est)
    out = bytearray()
    carry = b""
    try:
        for m in _A85_RUNS.finditer(body):
            w.light_tick()
            pos, e = m.span()
            if body[pos] == 0x7A:
                if carry:
                    raise Unscannable("pdf_filter_error")   # z inside a group
                out += bytes(4 * (e - pos))
                continue
            if carry:
                take = body[pos:min(e, pos + 5 - len(carry))]
                carry += take
                pos += len(take)
                if len(carry) < 5:
                    continue
                _a85_groups(carry.translate(_A85_VALUES), out)
                carry = b""
            full = pos + (e - pos) // 5 * 5
            while pos < full:       # in slices, so no copy of the whole run is held
                w.light_tick()
                step = min(full, pos + 5 * _A85_STEP)
                _a85_groups(body[pos:step].translate(_A85_VALUES), out)
                pos = step
            carry = body[pos:e]
        if len(carry) == 1:
            raise Unscannable("pdf_filter_error")
        if carry:
            q = len(carry)
            total = 0
            for c in carry:
                total = total * 85 + (c - 33)
            total = total * 85 ** (5 - q) + 85 ** (5 - q) - 1
            if total >= 1 << 32:
                raise Unscannable("pdf_filter_error")
            for i in range(q - 1):
                out.append((total >> (24 - 8 * i)) & 0xFF)
    finally:
        w.held -= est
    w.take(len(out))
    return out


def _pdf_rl(w, data):
    raw = bytes(data)
    out = bytearray()
    i, n = 0, len(raw)
    while True:
        if i >= n:
            raise Unscannable("pdf_filter_error")   # no end-of-data byte
        if (i & 0xFFFF) == 0:
            w.tick()
        length = raw[i]
        i += 1
        if length < 128:
            if i + length + 1 > n:
                raise Unscannable("pdf_filter_error")
            out += raw[i:i + length + 1]
            i += length + 1
        elif length > 128:
            if i >= n:
                raise Unscannable("pdf_filter_error")
            out += raw[i:i + 1] * (257 - length)
            i += 1
        else:
            break
        if len(out) > w.lim.max_member:
            raise Unscannable(TOO_LARGE)
    if raw[i:].strip(_PWS):
        raise Unscannable("pdf_filter_error")
    w.take(len(out))
    return out


LZW_MAX_INPUT = 4 * MIB


def _pdf_lzw(w, data):
    """LZW with the default early change; the stream must start with a clear code and end with end-of-data."""
    raw = bytes(data)
    if len(raw) > LZW_MAX_INPUT:
        raise Unscannable("pdf_filter_not_supported")
    out = bytearray()
    table = [bytes([i]) for i in range(256)] + [b"", b""]
    width, acc, nbits, prev = 9, 0, 0, None
    started = False
    ended = False
    pos = 0
    for idx, byte in enumerate(raw):
        if (idx & 0xFFFF) == 0:
            w.tick()
        acc = (acc << 8) | byte
        nbits += 8
        while nbits >= width:
            nbits -= width
            code = (acc >> nbits) & ((1 << width) - 1)
            acc &= (1 << nbits) - 1
            if not started:
                if code != 256:
                    raise Unscannable("pdf_filter_error")
                started = True
            if code == 256:
                table = table[:258]
                width, prev = 9, None
                continue
            if code == 257:
                ended = True
                break
            if code < len(table):
                entry = table[code]
            elif code == len(table) and prev is not None:
                entry = prev + prev[:1]
            else:
                raise Unscannable("pdf_filter_error")
            out += entry
            if len(out) > w.lim.max_member:
                raise Unscannable(TOO_LARGE)
            if prev is not None:
                if len(table) >= 4096:
                    raise Unscannable("pdf_filter_error")
                table.append(prev + entry[:1])
            prev = entry
            if len(table) + 1 >= (1 << width) and width < 12:
                width += 1
        if ended:
            pos = idx + 1
            break
    if not ended or raw[pos:].strip(_PWS):
        raise Unscannable("pdf_filter_error")
    w.take(len(out))
    return out


_PDF_DECODERS = {
    "FLATE": _pdf_flate,
    "LZW": _pdf_lzw,
    "A85": _pdf_a85,
    "AH": _pdf_ahx,
    "RL": _pdf_rl,
}


def _xref_unpredict(d, data, row, count):
    prm = d.get("DecodeParms")
    if not isinstance(prm, _PDict):
        return data
    pred = prm.get("Predictor", 1)
    if pred == 1:
        return data
    if not isinstance(pred, int) or pred < 10 or prm.get("Columns", 1) != row or \
            prm.get("Colors", 1) != 1 or prm.get("BitsPerComponent", 8) != 8:
        raise Unscannable("pdf_filter_not_supported")
    stride = row + 1
    if len(data) != stride * count:
        raise Unscannable(P_STRUCT)
    out = bytearray()
    prev = bytearray(row)
    for r in range(count):
        t = data[r * stride]
        cur = bytearray(data[r * stride + 1:(r + 1) * stride])
        if t == 0:
            pass
        elif t == 1:
            for i in range(1, row):
                cur[i] = (cur[i] + cur[i - 1]) & 0xFF
        elif t == 2:
            for i in range(row):
                cur[i] = (cur[i] + prev[i]) & 0xFF
        elif t == 3:
            for i in range(row):
                left = cur[i - 1] if i else 0
                cur[i] = (cur[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif t == 4:
            for i in range(row):
                a = cur[i - 1] if i else 0
                b = prev[i]
                c = prev[i - 1] if i else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                cur[i] = (cur[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 0xFF
        else:
            raise Unscannable(P_STRUCT)
        out += cur
        prev = cur
    return out
