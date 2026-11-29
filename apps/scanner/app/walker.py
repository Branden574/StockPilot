"""The content walker: the service's own reading of a file before it may answer `clean`.

`clean` means the engine was given every byte that matters and read all of it.
The walker shows that, or names the reason it cannot: every part of the file the
engine would unpack must be in a form the walker can read itself and within the
engine's limits, measured on the real unpacked bytes. Pure standard library, no
I/O, and budgeted in time, unpacked bytes, held memory, members and depth.

`walk(data, limits)` returns None (nothing found that the engine could have read
only in part) or one reason word from REASONS.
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
    "archive_unreadable",            # an archive structure that is not one complete, consistent archive
    "archive_format_not_supported",  # a container or compression the walker does not read itself
    "archive_member_too_large",      # a member whose real unpacked size is over the engine's per-file limit
    "archive_too_large",             # all unpacked bytes together are over the budget
    "too_many_members",              # more members than the engine's file limit
    "archive_too_deep",              # containers nested deeper than the engine's recursion limit
    "encrypted",                     # content that needs a password
    "walk_budget",                   # the walk ran out of time or memory
)

UNREADABLE = "archive_unreadable"
NOT_SUPPORTED = "archive_format_not_supported"
TOO_LARGE = "archive_member_too_large"


class Unscannable(Exception):
    def __init__(self, reason):
        Exception.__init__(self, reason)
        self.reason = reason


class Limits(object):
    """Budgets. The first four are read from the engine's own settings."""

    def __init__(self, max_member=64 * MIB, max_total=256 * MIB, max_files=1000, max_depth=8,
                 hold=64 * MIB, seconds=20.0, max_candidates=500000):
        self.max_member = max_member        # MaxFileSize
        self.max_total = max_total          # MaxScanSize
        self.max_files = max_files          # MaxFiles
        self.max_depth = max_depth          # MaxRecursion
        self.hold = hold                    # unpacked bytes held in memory at once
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
        w.file(data, 0, len(data), 0)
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


# ---------------------------------------------------------------- signatures

LFH = b"PK\x03\x04"
CDH = b"PK\x01\x02"
EOCD = b"PK\x05\x06"
DDS = b"PK\x07\x08"
Z64_LOCATOR = b"PK\x06\x07"
OLE2 = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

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


# Containers recognised by their leading bytes (offset from the start of a file;
# a negative offset counts from the end). Any file or nested member that starts
# like one of these is a container the walker does not unpack itself.
_LEADING = (
    (0, b"7z\xbc\xaf\x27\x1c"),                # 7-Zip
    (0, b"Rar!"),                              # RAR 1.5 to 5
    (0, b"RE~^"),                              # RAR before 1.5
    (0, b"\xfd7zXZ\x00"),                      # xz
    (0, b"\x28\xb5\x2f\xfd"),                  # Zstandard frame
    (0, b"\x04\x22\x4d\x18"),                  # LZ4 frame
    (0, b"\x02\x21\x4c\x18"),                  # LZ4 legacy frame
    (0, b"LZIP"),                              # lzip
    (0, b"\x89LZO\x00\r\n\x1a\n"),             # lzop
    (0, b"MSCF\x00\x00\x00\x00"),              # Microsoft Cabinet
    (0, b"ISc("),                              # InstallShield cabinet
    (0, b"!<arch>\n"),                         # Unix ar, Debian package
    (0, b"070701"),                            # cpio, new ASCII
    (0, b"070702"),                            # cpio, new ASCII with checksum
    (0, b"070707"),                            # cpio, old ASCII
    (257, b"ustar"),                           # POSIX and GNU tar
    (0x8001, b"CD001"),                        # ISO 9660, first volume descriptor
    (0x8801, b"CD001"),                        # ISO 9660, second volume descriptor
    (0x9001, b"CD001"),                        # ISO 9660, third volume descriptor
    (0, b"xar!"),                              # XAR, macOS installer package
    (0, b"hsqs"),                              # SquashFS, little endian
    (0, b"sqsh"),                              # SquashFS, big endian
    (0, b"MSWIM\x00\x00\x00"),                 # Windows Imaging
    (0, b"EGGA"),                              # EGG (ALZip)
    (0, b"ALZ\x01"),                           # ALZ (ALZip)
    (7, b"**ACE**"),                           # ACE
    (20, b"\xdc\xa7\xc4\xfd"),                 # Zoo
    (0, b"SIT!"),                              # StuffIt
    (0, b"StuffIt "),                          # StuffIt 5
    (0, b"ITSF"),                              # Compiled HTML Help
    (0, b"\x78\x9f\x3e\x22"),                  # TNEF (winmail.dat)
    (0, b"SZDD\x88\xf0\x27\x33"),              # MS compress.exe (SZDD)
    (0, b"KWAJ\x88\xf0\x27\xd1"),              # MS compress.exe (KWAJ)
    (0, b"\xb6\xb9\xac\xae\xfe\xff\xff\xff"),  # CryptFF
    (0, b"(This file must be converted with BinHex"),  # BinHex 4
    (0, b"CWS"),                               # Flash, zlib compressed
    (0, b"ZWS"),                               # Flash, LZMA compressed
    (0, b"\xed\xab\xee\xdb"),                  # RPM package
    (0, bytes.fromhex("e4525c7b8cd8a74daeb15378d02996d3")),  # OneNote (embedded files)
    (512, b"EFI PART"),                        # disk image, GUID partition table
    (1024, b"H+\x00\x04"),                     # HFS+ volume
    (1024, b"HX\x00\x05"),                     # HFSX volume
    (-512, b"koly"),                           # Apple disk image (UDIF trailer)
    (0, b"HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05"),  # Hangul 3 (compressed body)
    (4, OLE2),                                 # Hangul document with an embedded compound file
)

_ARJ_MAX_HEADER = 2600                         # the engine's largest ARJ header
_UUENCODE = re.compile(rb"begin [0-7]{3,4} ")
_LZH = re.compile(rb"-l[hz][0-9a-z]-")
_XML_OFFICE = re.compile(rb"<(?:[A-Za-z0-9]{1,16}:)?(?:Workbook|wordDocument)|progid=\"Word\.Document\"\?>")
_RTF_OBJECT = re.compile(rb"(?i)objdata")


def _at(buf, lo, hi, off, sig):
    a = lo + off if off >= 0 else hi + off
    return a >= lo and a + len(sig) <= hi and buf.startswith(sig, a)


def leading_container(buf, lo, hi):
    """True when the file in buf[lo:hi] starts like a container from the table."""
    for off, sig in _LEADING:
        if _at(buf, lo, hi, off, sig):
            return True
    n = hi - lo
    head = bytes(buf[lo:lo + min(n, 16)])
    # gzip: magic, deflate method, no reserved flag bits
    if len(head) >= 4 and head[:3] == b"\x1f\x8b\x08" and head[3] & 0xE0 == 0:
        return True
    # bzip2: "BZh", block size digit, then a block or end-of-stream magic
    if len(head) >= 10 and head[:3] == b"BZh" and 0x31 <= head[3] <= 0x39 and \
            head[4:10] in (b"\x31\x41\x59\x26\x53\x59", b"\x17\x72\x45\x38\x50\x90"):
        return True
    # compress (.Z) with a valid bit count, pack, and LZH-compress
    if len(head) >= 3 and head[:2] == b"\x1f\x9d" and 9 <= (head[2] & 0x1F) <= 16 and head[2] & 0x60 == 0:
        return True
    if head[:2] in (b"\x1f\x1e", b"\x1f\xa0"):
        return True
    # LZMA alone: properties byte, power-of-two dictionary
    if len(head) >= 13 and head[0] == 0x5D:
        dic = struct.unpack_from("<I", head, 1)[0]
        if dic and dic & (dic - 1) == 0 and 4096 <= dic <= (1 << 30):
            return True
    # zstd skippable frame
    if len(head) >= 4 and head[1:4] == b"\x2a\x4d\x18" and 0x50 <= head[0] <= 0x5F:
        return True
    # ARJ: the engine types any file starting 60 EA with a sane header size as ARJ
    if len(head) >= 4 and head[:2] == b"\x60\xea":
        size = struct.unpack_from("<H", head, 2)[0]
        if 0 < size <= _ARJ_MAX_HEADER and size + 4 <= n:
            return True
    # cpio, old binary (either byte order) with a sane name length
    if len(head) >= 26 and head[:2] in (b"\x71\xc7", b"\xc7\x71"):
        fmt = "<H" if head[:2] == b"\xc7\x71" else ">H"
        namesize = struct.unpack_from(fmt, bytes(buf[lo + 20:lo + 22]))[0]
        if 0 < namesize <= 4096:
            return True
    # LHA / LZH: method id at offset 2
    if n >= 7 and _LZH.match(bytes(buf[lo + 2:lo + 7])):
        return True
    # tar without the ustar magic: a header whose checksum is right
    if n >= 512 and _tar_checksum_ok(bytes(buf[lo:lo + 512])):
        return True
    # UDF volume recognition sequence in the first 32 KiB
    if buf.find(b"\x00BEA01", lo, min(hi, lo + 32768 + 6)) >= 0:
        return True
    # Apple partition map
    if _at(buf, lo, hi, 0, b"ER") and _at(buf, lo, hi, 512, b"PM\x00\x00"):
        return True
    # uuencoded data (the engine decodes it)
    if _UUENCODE.match(head):
        return True
    # RTF with an embedded object (the engine decodes it)
    if _at(buf, lo, hi, 0, b"{\\rt") and _RTF_OBJECT.search(buf, lo, hi):
        return True
    # Office 2003 XML and HWPML: the engine decodes parts held inside the text
    if _at(buf, lo, hi, 0, b'<?xml version="1.0"') and _XML_OFFICE.search(buf, lo, min(hi, lo + 4096)):
        return True
    if _at(buf, lo, hi, 0, b'\xef\xbb\xbf<?xml version="1.0"') and buf.find(b"<HWPML", lo, min(hi, lo + 65536)) >= 0:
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


# Containers the engine finds and unpacks at ANY offset inside a file.
_ANYWHERE = (
    b"Rar!\x1a\x07\x00",                                       # RAR 4 self-extractor
    b"Rar!\x1a\x07\x01\x00",                                   # RAR 5 self-extractor
    b"7z\xbc\xaf\x27\x1c",                                     # 7-Zip self-extractor
    b"MSCF\x00\x00\x00\x00",                                   # Cabinet self-extractor
    bytes.fromhex("efbeadde4e756c6c736f6674496e7374"),          # NSIS installer
    bytes.fromhex("a3484bbe986c4aa9994c530a86d6487d41553321454130"),  # AutoIt script
    b"InstallShield\x00",                                      # InstallShield MSI
    b"<xdp:xdp",                                               # Adobe XDP (embedded PDF)
    b"\x01CD001",                                              # ISO 9660 volume
)


def embedded_container(w, buf, lo, hi):
    for sig in _ANYWHERE:
        if buf.find(sig, lo, hi) >= 0:
            return True
    # ARJ self-extractor: 60 EA, 7 bytes, 00|01|02, 02, with a sane header size
    for o in w.finds(buf, b"\x60\xea", lo, hi):
        if o + 11 <= hi and buf[o + 10] == 2 and buf[o + 9] in (0, 1, 2):
            size = struct.unpack_from("<H", buf, o + 2)[0]
            if 0 < size <= _ARJ_MAX_HEADER and o + 4 + size <= hi:
                return True
    return False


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

    # -- one file

    def file(self, buf, lo, hi, depth, span=None):
        """Walk one file, buf[lo:hi]. `span` is a part of it that is a member's data (see no_zip)."""
        self.tick()
        if depth > self.lim.max_depth:
            raise Unscannable("archive_too_deep")
        if leading_container(buf, lo, hi) or embedded_container(self, buf, lo, hi):
            raise Unscannable(NOT_SUPPORTED)
        is_zip = buf.startswith(LFH, lo)
        if is_zip:
            self.zip(buf, lo, hi, depth)
        elif hi - lo >= 512 and buf.startswith(OLE2, lo):
            self.ole2(buf, lo, hi, depth)
        elif not _empty_zip(buf, lo, hi):
            allowed = (lambda o: span[0] <= o < span[1]) if span else None
            for ds, csize, usize, method, flags in self.no_zip(buf, lo, hi, allowed):
                self.member(buf, ds, csize, usize, method, flags, None, depth + 1, exact=False)
        if buf.startswith((b"%PDF-", b"%pdf-"), lo) or (not is_zip and _PDF_ANYWHERE.search(buf, lo, hi)):
            self.pdf(buf, lo, hi, depth)

    # -- zip

    def no_zip(self, buf, lo, hi, allowed=None):
        """No archive starts here: any zip entry the engine could unpack from this file is refused.

        `allowed(offset)` marks regions that are the data of a member the walker
        reads anyway (OLE2 streams); an entry there is unpacked the way the engine
        unpacks a single entry and walked, and the list of those is returned.
        """
        singles = []
        for o in self.finds(buf, LFH, lo, hi):
            single = _engine_single(buf, o, hi)
            if single is None:
                continue
            if allowed is not None and allowed(o):
                singles.append(single)
            elif single[4] & F_ENCRYPTED or single[3] in ENGINE_METHODS:
                raise Unscannable(UNREADABLE)
        for e in self.finds(buf, EOCD, lo, hi):
            if e + 22 <= hi and not (allowed is not None and allowed(e)):
                cd_size = struct.unpack_from("<I", buf, e + 12)[0]
                if e - cd_size >= lo and buf.startswith(CDH, e - cd_size):
                    raise Unscannable(UNREADABLE)
        return singles

    def zip(self, buf, lo, hi, depth):
        """One well-formed archive spanning buf[lo:hi] from its first byte, or a reason."""
        p = buf.rfind(EOCD, lo, hi)
        if p < 0 or p + 22 > hi:
            raise Unscannable(UNREADABLE)
        _s, disk, cd_disk, n_this, n_total, cd_size, cd_off, clen = _EOCD_S.unpack_from(buf, p)
        if p + 22 + clen != hi:
            raise Unscannable(UNREADABLE)
        if n_total == 0xFFFF or cd_size == 0xFFFFFFFF or cd_off == 0xFFFFFFFF or \
                (p - 20 >= lo and buf.startswith(Z64_LOCATOR, p - 20)):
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
            if end > p or dstart != 0:
                raise Unscannable(UNREADABLE)
            if 0xFFFFFFFF in (csize, usize, loff) or _has_zip64_extra(buf, name_at + nlen, elen):
                raise Unscannable(NOT_SUPPORTED)
            _member_kind(flags, method)
            entries.append((loff, flags, method, crc, csize, usize, bytes(buf[name_at:name_at + nlen])))
            off = end
        if off != p:
            raise Unscannable(UNREADABLE)

        entries.sort(key=lambda e: e[0])
        expected = lo
        own = set()
        regions = []
        for loff, flags, method, crc, csize, usize, name in entries:
            a = lo + loff
            if a != expected or a + 30 > cd:
                raise Unscannable(UNREADABLE)
            _s, _v, lflags, lmethod, _t, _d, lcrc, lcsize, lusize, lnlen, lelen = _LFH_S.unpack_from(buf, a)
            if a + 30 + lnlen + lelen > cd:
                raise Unscannable(UNREADABLE)
            if _s != LFH or lflags != flags or lmethod != method or bytes(buf[a + 30:a + 30 + lnlen]) != name:
                raise Unscannable(UNREADABLE)
            if _has_zip64_extra(buf, a + 30 + lnlen, lelen):
                raise Unscannable(NOT_SUPPORTED)
            ds = a + 30 + lnlen + lelen
            de = ds + csize
            if flags & F_DESCRIPTOR:
                if (lcrc, lcsize, lusize) not in ((0, 0, 0), (crc, csize, usize)):
                    raise Unscannable(UNREADABLE)
                dd = de + 4 if buf.startswith(DDS, de) else de
                if dd + 12 > cd or struct.unpack_from("<III", buf, dd) != (crc, csize, usize):
                    raise Unscannable(UNREADABLE)
                me = dd + 12
            else:
                if (lcrc, lcsize, lusize) != (crc, csize, usize):
                    raise Unscannable(UNREADABLE)
                me = de
            if me > cd:
                raise Unscannable(UNREADABLE)
            own.add(a)
            regions.append((ds, de))
            expected = me
        if expected != cd:
            raise Unscannable(UNREADABLE)

        # Every other zip signature must sit inside a member's data. A local
        # header there is unpacked the way the engine unpacks a single entry.
        starts = [r[0] for r in regions]

        def inside(o):
            i = bisect.bisect_right(starts, o) - 1
            return i >= 0 and regions[i][0] <= o < regions[i][1]

        singles = []
        for o in self.finds(buf, LFH, lo, hi):
            if o in own:
                continue
            if not inside(o):
                raise Unscannable(UNREADABLE)
            single = _engine_single(buf, o, hi)
            if single is not None:
                singles.append(single)
        for o in self.finds(buf, EOCD, lo, p):
            if not inside(o):
                raise Unscannable(UNREADABLE)

        for (loff, flags, method, crc, csize, usize, _n), (ds, _de) in zip(entries, regions):
            self.member(buf, ds, csize, usize, method, flags, crc, depth + 1, exact=True)
        for ds, csize, usize, method, flags in singles:
            self.member(buf, ds, csize, usize, method, flags, None, depth + 1, exact=False)

    def member(self, buf, ds, csize, usize, method, flags, crc, depth, exact):
        if not exact and not (flags & F_ENCRYPTED) and method not in ENGINE_METHODS:
            return  # the engine unpacks nothing from such an entry
        _member_kind(flags, method)
        self.count_file()
        if method == 0:
            if csize != usize:
                raise Unscannable(UNREADABLE)
            if csize > self.lim.max_member:
                raise Unscannable(TOO_LARGE)
            self.add_total(csize)
            if exact and zlib.crc32(memoryview(buf)[ds:ds + csize]) != crc:
                raise Unscannable(UNREADABLE)
            self.file(buf, ds, ds + csize, depth)
            return
        content = self.inflate(buf, ds, ds + csize, exact)
        if content is None:
            return  # the engine scans nothing from an entry that does not inflate
        try:
            if exact and (len(content) != usize or zlib.crc32(content) != crc):
                raise Unscannable(UNREADABLE)
            self.file(content, 0, len(content), depth)
        finally:
            self.held -= len(content)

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
        return out

    # -- OLE2 compound files (Office 97-2003, Outlook, embedded objects)

    def ole2(self, buf, lo, hi, depth):
        ole = _Ole2(self, buf, lo, hi)
        ole.load()
        names = [e[0] for e in ole.entries]
        if any(n in ("EncryptedPackage", "EncryptionInfo", "EncryptedSummary") for n in names):
            raise Unscannable("encrypted")
        # Zip entries in the raw bytes: the engine finds them at any offset here.
        owned = ole.stream_sectors()
        singles = self.no_zip(buf, lo, hi, allowed=lambda o: ((o - lo) // ole.ssize - 1) in owned)
        for ds, csize, usize, method, flags in singles:
            self.member(buf, ds, csize, usize, method, flags, None, depth + 1, exact=False)
        for name, etype, start, size in ole.entries:
            if etype != 2:
                continue
            if size > self.lim.max_member:
                raise Unscannable(TOO_LARGE)
            content = ole.read_stream(start, size)
            try:
                self.count_file()
                self.add_total(len(content))
                _ole2_stream_checks(name, content)
                span = _ole10_payload(content) if name == "\x01Ole10Native" else None
                self.file(content, 0, len(content), depth + 1, span=span)
                if span is not None:
                    self.count_file()
                    self.add_total(span[1] - span[0])
                    self.file(content, span[0], span[1], depth + 1)
            finally:
                self.held -= len(content)
        self.held -= ole.table_bytes

    # -- PDF

    def pdf(self, buf, lo, hi, depth):
        """Every stream the engine would decode is decoded here and walked as a file of its own."""
        if buf.find(b"/Encrypt", lo, hi) >= 0:
            raise Unscannable("encrypted")
        for o in self.finds(buf, b"stream", lo, hi):
            if o - 3 >= lo and buf[o - 3:o] == b"end":
                continue
            dict_lo = buf.rfind(b"obj", max(lo, o - 65536), o)
            if dict_lo < 0:
                continue  # the engine reads streams only inside objects
            filters, early = _pdf_filters(bytes(buf[dict_lo:o]))
            for start in _pdf_stream_starts(buf, o + 6, hi):
                end = buf.find(b"endstream", start, hi)
                end = hi if end < 0 else end
                self.count_file()  # the engine counts each stream it extracts against its file limit
                if not filters or filters[0] in _PDF_IMAGE_FILTERS:
                    if end - start > self.lim.max_member:
                        raise Unscannable(TOO_LARGE)
                    self.add_total(end - start)
                    self.file(buf, start, end, depth + 1)
                    continue
                content = self.pdf_decode(memoryview(buf)[start:end], filters, early)
                try:
                    self.add_total(len(content))
                    self.file(content, 0, len(content), depth + 1)
                finally:
                    self.held -= len(content)

    def pdf_decode(self, src, filters, early):
        data = None
        for name in filters:
            if name in _PDF_IMAGE_FILTERS:
                break  # image data: what is decoded so far is what the engine scans
            if name == "Crypt":
                raise Unscannable("encrypted")
            if name not in _PDF_DECODERS:
                raise Unscannable(NOT_SUPPORTED)
            out = _PDF_DECODERS[name](self, src if data is None else memoryview(data), early)
            if data is not None:
                self.held -= len(data)
            if len(out) > self.lim.max_member:
                raise Unscannable(TOO_LARGE)
            self.take(len(out))
            data = out
        return data


# ---------------------------------------------------------------- zip helpers


def _empty_zip(buf, lo, hi):
    if hi - lo < 22 or not buf.startswith(EOCD, lo):
        return False
    _s, disk, cd_disk, n_this, n_total, cd_size, cd_off, clen = _EOCD_S.unpack_from(buf, lo)
    return (disk, cd_disk, n_this, n_total, cd_size, cd_off) == (0, 0, 0, 0, 0, 0) and lo + 22 + clen == hi \
        and buf.find(b"PK", lo + 22, hi) < 0


def _engine_single(buf, o, hi):
    """What the engine unpacks from one local header at `o` with no directory (its self-extractor path)."""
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


def _member_kind(flags, method):
    if flags & (F_ENCRYPTED | F_STRONG | F_MASKED) or method == 99:
        raise Unscannable("encrypted")
    if method not in WALKER_METHODS:
        raise Unscannable(NOT_SUPPORTED)


def _has_zip64_extra(buf, at, length):
    end = min(at + length, len(buf))
    while at + 4 <= end:
        hid, size = struct.unpack_from("<HH", buf, at)
        if hid == 0x0001:
            return True
        at += 4 + size
    return False


# --------------------------------------------------------------- OLE2 helpers

_FREE, _END = 0xFFFFFFFF, 0xFFFFFFFE


class _Ole2(object):
    """Reads the sector tables, the directory and streams of one compound file."""

    def __init__(self, w, buf, lo, hi):
        self.w, self.buf, self.lo, self.hi = w, buf, lo, hi
        self.table_bytes = 0
        self.entries = []

    def sector(self, n):
        a = self.lo + (n + 1) * self.ssize
        if n >= self.nsect or a >= self.hi:
            raise Unscannable(UNREADABLE)
        return bytes(self.buf[a:min(a + self.ssize, self.hi)]).ljust(self.ssize, b"\x00")

    def u32s(self, data):
        a = array.array("I")
        a.frombytes(data)
        if sys.byteorder == "big":
            a.byteswap()
        return a

    def chain(self, start, table, limit):
        out = []
        s = start
        while s != _END:
            if s >= len(table) or s >= limit or len(out) > limit:
                raise Unscannable(UNREADABLE)
            out.append(s)
            s = table[s]
            if len(out) & 1023 == 0:
                self.w.tick()
        return out

    def load(self):
        buf, lo = self.buf, self.lo
        _minor, major, bom, sshift, mshift = struct.unpack_from("<HHHHH", buf, lo + 0x18)
        if bom != 0xFFFE or (major, sshift) not in ((3, 9), (4, 12)) or mshift != 6:
            raise Unscannable(UNREADABLE)
        self.ssize = 1 << sshift
        self.nsect = max(0, (self.hi - lo + self.ssize - 1) // self.ssize - 1)
        nfat, dir_start, _t, self.cutoff, mfat_start, _nmfat, difat, _ndifat = \
            struct.unpack_from("<8I", buf, lo + 0x2C)
        if nfat > self.nsect:
            raise Unscannable(UNREADABLE)
        fat_secs = list(struct.unpack_from("<109I", buf, lo + 0x4C))
        seen = 0
        while difat not in (_FREE, _END):
            seen += 1
            if seen > self.nsect:
                raise Unscannable(UNREADABLE)
            entries = self.u32s(self.sector(difat))
            fat_secs.extend(entries[:-1])
            difat = entries[-1]
        fat_secs = fat_secs[:nfat]
        self.w.take(nfat * self.ssize)
        self.table_bytes += nfat * self.ssize
        fat = array.array("I")
        for s in fat_secs:
            fat.extend(self.u32s(self.sector(s)))
        self.fat = fat
        dir_chain = self.chain(dir_start, fat, self.nsect)
        root = None
        for s in dir_chain:
            sec = self.sector(s)
            for i in range(0, self.ssize, 128):
                e = sec[i:i + 128]
                nlen = struct.unpack_from("<H", e, 64)[0]
                etype = e[66]
                if etype not in (1, 2, 5):
                    continue
                name = e[:max(0, min(nlen, 64) - 2)].decode("utf-16-le", "replace")
                start, size_lo, size_hi = struct.unpack_from("<III", e, 116)
                size = size_lo if major == 3 else size_lo | (size_hi << 32)
                if etype == 5 and root is None:
                    root = (start, size)
                self.entries.append((name, etype, start, size))
                if len(self.entries) > self.w.lim.max_files * 4:
                    raise Unscannable("too_many_members")
        self.mini = None
        if root is not None and any(t == 2 and 0 < sz < self.cutoff for _n, t, _s, sz in self.entries):
            mfat = array.array("I")
            if mfat_start not in (_FREE, _END):
                for s in self.chain(mfat_start, fat, self.nsect):
                    mfat.extend(self.u32s(self.sector(s)))
            self.mfat = mfat
            self.w.take(len(mfat) * 4)
            self.table_bytes += len(mfat) * 4
            if root[1] > self.w.lim.max_member:
                raise Unscannable(TOO_LARGE)
            self.mini = self.read_big(root[0], root[1])
            self.table_bytes += len(self.mini)

    def stream_sectors(self):
        """Sector numbers that hold stream data (regular streams and the mini stream container)."""
        owned = set()
        for _n, etype, start, size in self.entries:
            if (etype == 2 and size >= self.cutoff) or etype == 5:
                if size and start not in (_FREE, _END):
                    owned.update(self.chain(start, self.fat, self.nsect))
        return owned

    def read_big(self, start, size):
        if size == 0:
            return bytearray()
        self.w.take(size)
        out = bytearray()
        try:
            for s in self.chain(start, self.fat, self.nsect):
                out += self.sector(s)
                if len(out) >= size:
                    break
        except Unscannable:
            self.w.held -= size
            raise
        del out[size:]
        self.w.held -= size - len(out)
        return out

    def read_stream(self, start, size):
        if size >= self.cutoff or self.mini is None:
            return self.read_big(start, size)
        self.w.take(size)
        out = bytearray()
        limit = len(self.mini) // 64
        try:
            for s in self.chain(start, self.mfat, limit):
                out += self.mini[s * 64:s * 64 + 64]
                if len(out) >= size:
                    break
        except Unscannable:
            self.w.held -= size
            raise
        del out[size:]
        self.w.held -= size - len(out)
        return out


def _ole2_stream_checks(name, data):
    """Password-protected Office 97-2003 files and Hangul bodies."""
    if name == "WordDocument" and len(data) >= 12:
        ident, = struct.unpack_from("<H", data, 0)
        flags, = struct.unpack_from("<H", data, 0x0A)
        if ident == 0xA5EC and flags & 0x0100:
            raise Unscannable("encrypted")
    elif name in ("Workbook", "Book"):
        if _xls_filepass(data):
            raise Unscannable("encrypted")
    elif name == "Current User" and len(data) >= 16:
        if struct.unpack_from("<I", data, 12)[0] == 0xF3D1C4DF:
            raise Unscannable("encrypted")
    elif name == "FileHeader" and data.startswith(b"HWP Document File"):
        raise Unscannable(NOT_SUPPORTED)


def _xls_filepass(data):
    pos, n, first = 0, len(data), True
    while pos + 4 <= n:
        rtype, rlen = struct.unpack_from("<HH", data, pos)
        if first:
            if rtype not in (0x0809, 0x0409, 0x0209, 0x0009):
                return False
            first = False
        elif rtype == 0x002F:
            return True
        elif rtype == 0x000A:
            return False
        pos += 4 + rlen
    return False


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


# ---------------------------------------------------------------- PDF helpers

_PDF_ANYWHERE = re.compile(rb"%(?:PDF|pdf)-[\s\S]\.")   # the engine finds a PDF at any offset
_PDF_FILTER = re.compile(rb"/Filter\s*(\[[^\]]*\]|/[^\s/\[\]<>()%{}]+|\d+\s+\d+\s+R)")
_PDF_NAME = re.compile(rb"/([^\s/\[\]<>()%{}]+)")
_PDF_EARLY = re.compile(rb"/EarlyChange\s+(\d+)")
_PDF_ABBREV = {"Fl": "FlateDecode", "LZW": "LZWDecode", "A85": "ASCII85Decode", "AHx": "ASCIIHexDecode",
               "RL": "RunLengthDecode", "DCT": "DCTDecode", "CCF": "CCITTFaxDecode"}
_PDF_IMAGE_FILTERS = ("DCTDecode", "JPXDecode", "CCITTFaxDecode", "JBIG2Decode")


def _pdf_name(raw):
    name = re.sub(rb"#([0-9A-Fa-f]{2})", lambda m: bytes([int(m.group(1), 16)]), raw).decode("latin-1")
    return _PDF_ABBREV.get(name, name)


def _pdf_filters(d):
    found = _PDF_FILTER.findall(d)
    early = _PDF_EARLY.search(d)
    early = int(early.group(1)) if early else 1
    if not found:
        return [], early
    value = found[-1]
    if value.endswith(b"R") and not value.startswith((b"/", b"[")):
        return ["?indirect"], early
    return [_pdf_name(n) for n in _PDF_NAME.findall(value)], early


def _pdf_stream_starts(buf, at, hi):
    """Where the engine starts reading stream data after the `stream` keyword."""
    starts = [at]
    if buf[at:at + 2] == b"\r\n":
        starts = [at + 2]
        if buf[at + 2:at + 3] == b"\n":
            starts.append(at + 3)
    elif buf[at:at + 1] == b"\n":
        starts = [at + 1]
    return [s for s in starts if s <= hi]


def _pdf_flate(w, src, _early):
    data = src[1:] if bytes(src[:1]) == b"\r" else src
    out = _inflate_zlib(w, data)
    if out is None:
        # as the engine does: when nothing inflates, try again from the next line
        head = bytes(data[:65536])
        m = re.search(rb"[\r\n]+", head)
        if m:
            out = _inflate_zlib(w, data[m.end():])
    return out if out is not None else bytearray()


def _inflate_zlib(w, data):
    """zlib-format inflate; output kept on a later error (as the engine keeps it); None if nothing came out."""
    d = zlib.decompressobj()
    out = bytearray()
    pos = 0
    n = len(data)
    try:
        while not d.eof:
            w.tick()
            if d.unconsumed_tail:
                chunk = d.unconsumed_tail
            elif pos < n:
                chunk = data[pos:pos + IN_CHUNK]
                pos += len(chunk)
            else:
                break
            piece = d.decompress(chunk, OUT_CHUNK)
            out += piece
            if len(out) > w.lim.max_member:
                raise Unscannable(TOO_LARGE)
            if w.held + len(out) > w.lim.hold:
                raise Unscannable("walk_budget")
    except zlib.error:
        return out if out else None
    return out


_PDF_SPACE = b"\x00\t\n\x0b\x0c\r "
_AHX_DIGITS = re.compile(rb"[0-9A-Fa-f]*")


def _pdf_ahx(w, src, _early):
    """Hex pairs up to `>`. Reads at least what the engine decodes (it also stops at other characters)."""
    data = bytes(src)
    end = data.find(b">")
    if end >= 0:
        data = data[:end]
    data = data.translate(None, _PDF_SPACE)
    digits = _AHX_DIGITS.match(data).group(0)
    del data
    if len(digits) % 2:
        digits += b"0"
    if len(digits) // 2 > w.lim.max_member:
        raise Unscannable(TOO_LARGE)
    w.tick()
    return bytearray(binascii.a2b_hex(digits))


_A85_BAD = re.compile(rb"[^!-uz\t\n\x0b\x0c\r ]")      # the engine stops with an error at any other byte
_A85_RUNS = re.compile(rb"z+|[!-u]+")
_A85_VALUES = bytes.maketrans(bytes(range(33, 118)), bytes(range(85)))
_A85_STEP = 1 << 18                                     # groups per big-integer step


def _a85_groups(values, out):
    """Append the 4-byte groups for `values` (digits 0..84, a multiple of 5 long) to `out`.

    Each group is computed in a 64-bit lane of one big integer, so the work runs at C
    speed; like the engine, a group's value is kept modulo 2**32.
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
        group = bytearray(4 * k)
        group[0::4] = le[3::8]
        group[1::4] = le[2::8]
        group[2::4] = le[1::8]
        group[3::4] = le[0::8]
        out += group


def _pdf_a85(w, src, _early):
    """ASCII85 decoded the way the engine decodes it (on its errors, the part before them)."""
    data = bytes(src)
    end = data.find(b"~>")
    eof = end >= 0
    if eof:
        data = data[:end]
    bad = _A85_BAD.search(data)
    if bad:
        data, eof = data[:bad.start()], False
    data = data.translate(None, b"\t\n\x0b\x0c\r ")
    zs = data.count(b"z")
    if 4 * zs + (len(data) - zs) // 5 * 4 + 4 > w.lim.max_member:
        raise Unscannable(TOO_LARGE)
    w.take(4 * zs + (len(data) - zs) // 5 * 4 + 4)
    out = bytearray()
    carry = b""
    try:
        for m in _A85_RUNS.finditer(data):
            w.light_tick()
            run = m.group(0)
            if run[0] == 0x7A:                          # z
                if carry:
                    return out                          # z inside a group: the engine stops
                out += bytes(4 * len(run))
                continue
            if carry:
                run = carry + run
            n = len(run) - len(run) % 5
            if n:
                _a85_groups(run[:n].translate(_A85_VALUES), out)
            carry = run[n:]
        if carry and eof and len(carry) > 1:
            q = len(carry)
            total = 0
            for c in carry:
                total = total * 85 + (c - 33)
            total = total * 85 ** (5 - q) + (0xFFFFFF >> ((q - 2) * 8))
            for i in range(q - 1):
                out.append((total >> (24 - 8 * i)) & 0xFF)
        return out
    finally:
        w.held -= 4 * zs + (len(data) - zs) // 5 * 4 + 4


def _pdf_rl(w, src, _early):
    data = bytes(src)
    out = bytearray()
    i, n = 0, len(data)
    while i < n:
        if (i & 0xFFFF) == 0:
            w.tick()
        length = data[i]
        i += 1
        if length < 128:
            out += data[i:i + length + 1]
            i += length + 1
        elif length > 128:
            if i >= n:
                break
            out += data[i:i + 1] * (257 - length)
            i += 1
        else:
            break
        if len(out) > w.lim.max_member:
            raise Unscannable(TOO_LARGE)
    return out


def _pdf_lzw(w, src, early):
    data = bytes(src)
    out = bytearray()
    table = [bytes([i]) for i in range(256)] + [b"", b""]
    width, acc, nbits, prev = 9, 0, 0, None
    early = 1 if early else 0
    for idx, byte in enumerate(data):
        if (idx & 0xFFFF) == 0:
            w.tick()
        acc = (acc << 8) | byte
        nbits += 8
        while nbits >= width:
            nbits -= width
            code = (acc >> nbits) & ((1 << width) - 1)
            acc &= (1 << nbits) - 1
            if code == 256:
                table = table[:258]
                width, prev = 9, None
                continue
            if code == 257:
                return out
            if code < len(table) and code not in (256, 257):
                entry = table[code]
            elif code == len(table) and prev is not None:
                entry = prev + prev[:1]
            else:
                return out
            out += entry
            if len(out) > w.lim.max_member:
                raise Unscannable(TOO_LARGE)
            if prev is not None and len(table) < 4096:
                table.append(prev + entry[:1])
            prev = entry
            if len(table) + early >= (1 << width) and width < 12:
                width += 1
    return out


_PDF_DECODERS = {
    "FlateDecode": _pdf_flate,
    "LZWDecode": _pdf_lzw,
    "ASCII85Decode": _pdf_a85,
    "ASCIIHexDecode": _pdf_ahx,
    "RunLengthDecode": _pdf_rl,
}
