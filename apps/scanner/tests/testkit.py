"""Builders for the harmless test inputs. Nothing here is written into the repository.

The standard antivirus test string is assembled at run time from two halves so that
no file in this public repository contains it whole. MARKER is a harmless string;
the test image (only) carries a signature for it, so tests can tell whether the
engine read a given part of a file.
"""

import base64
import bz2
import gzip
import io
import lzma
import os
import struct
import tarfile
import zipfile
import zlib

MIB = 1024 * 1024

_HALF_A = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-"
_HALF_B = "ANTIVIRUS-TEST-FILE!$H+H*"

MARKER = b"ScannerTest-6E1-Marker-" + b"b41f07d2c9"  # harmless; matched only by the test image's signature
MARKER_SIGNATURE = "ScannerTest.Marker.6E1"


def eicar():
    text = _HALF_A + _HALF_B
    assert len(text) == 68
    return text.encode("ascii")


def marker_ndb():
    """The test-only signature line (written into the TEST image's library by Dockerfile.test)."""
    return "%s:0:*:%s\n" % (MARKER_SIGNATURE, MARKER.hex())


# ---------------------------------------------------------------------- zip


def raw_package(parts, prefix=b"", gap=b"", before_cd=b"", local_extra=b"", central_extra=b"",
                entry_comment=b"", archive_comment=b"", suffix=b""):
    """A stored zip package written by hand, with bytes placed where a package has free room:
    before the first header, between the first two members, before the directory, in the first
    member's local and central extra fields and entry comment, in the archive comment, and after
    the end record. With every placement empty it is an ordinary package."""
    body = bytearray(prefix)
    central = bytearray()
    for i, (name, data) in enumerate(parts):
        name = name.encode()
        crc = zlib.crc32(data)
        lx = local_extra if i == 0 else b""
        cx = central_extra if i == 0 else b""
        cm = entry_comment if i == 0 else b""
        off = len(body)
        body += struct.pack("<IHHHHHIIIHH", 0x04034B50, 20, 0, 0, 0, 0x21, crc, len(data), len(data),
                            len(name), len(lx)) + name + lx + data
        if i == 0:
            body += gap
        central += struct.pack("<IHHHHHHIIIHHHHHII", 0x02014B50, 20, 20, 0, 0, 0, 0x21, crc, len(data),
                               len(data), len(name), len(cx), len(cm), 0, 0, 0, off) + name + cx + cm
    body += before_cd
    cd_off = len(body)
    body += central
    body += struct.pack("<IHHHHIIH", 0x06054B50, 0, 0, len(parts), len(parts), len(central), cd_off,
                        len(archive_comment)) + archive_comment + suffix
    return bytes(body)


def make_zip(members, compression=zipfile.ZIP_DEFLATED):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression) as z:
        for name, data in members:
            z.writestr(name, data)
    return buf.getvalue()


def docx_like():
    return make_zip([
        ("[Content_Types].xml", b'<?xml version="1.0"?><Types/>'),
        ("word/document.xml", b"<w:document>" + b"hello " * 2000 + b"</w:document>"),
    ])


def nested_zip(depth, inner=b"harmless"):
    data = inner
    for i in range(depth):
        data = make_zip([("inner.txt" if i == 0 else "n%d.zip" % i, data)])
    return data


def zip_with_declared_member(size):
    """A zip whose single member really holds `size` zero bytes (compressed to a few KB)."""
    return make_zip([("big.bin", b"\0" * size)])


def encrypted_flag_zip():
    """A zip whose only member carries the 'encrypted' flag (the bytes are not really encrypted)."""
    data = bytearray(make_zip([("secret.txt", b"harmless text")], zipfile.ZIP_STORED))
    for sig, flag_at in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
        i = data.find(sig)
        while i >= 0:
            data[i + flag_at] |= 0x1
            i = data.find(sig, i + 4)
    return bytes(data)


def many_members_zip(count):
    return make_zip([("f%d.txt" % i, b"x") for i in range(count)])


def stored_zip_of_size(total):
    """A valid zip, stored (not compressed), of about `total` bytes, made of random bytes."""
    payload = os.urandom(total - 300)
    return make_zip([("blob.bin", payload)], zipfile.ZIP_STORED)


def big_tail(size, tail=MARKER):
    """`size` zero bytes followed by `tail`."""
    return b"\0" * size + tail


def deflate_raw(data):
    c = zlib.compressobj(6, zlib.DEFLATED, -15)
    return c.compress(data) + c.flush()


def handmade_zip(name, data, claim_usize=None, eocd_count=None):
    """One deflated member; optionally lie about the uncompressed size or the end record's count."""
    nm = name.encode()
    comp = deflate_raw(data)
    crc = zlib.crc32(data) & 0xFFFFFFFF
    us = len(data) if claim_usize is None else claim_usize
    lh = struct.pack("<4s5H3I2H", b"PK\x03\x04", 20, 0, 8, 0, 0, crc, len(comp), us, len(nm), 0) + nm
    cd = struct.pack("<4s6H3I5H2I", b"PK\x01\x02", 20, 20, 0, 8, 0, 0, crc, len(comp), us,
                     len(nm), 0, 0, 0, 0, 0, 0) + nm
    cnt = 1 if eocd_count is None else eocd_count
    body = lh + comp
    eocd = struct.pack("<4s4H2IH", b"PK\x05\x06", 0, 0, cnt, cnt, len(cd), len(body), 0)
    return body + cd + eocd


def fake_eocd_in_comment(real_zip):
    """A real zip whose comment holds a second, fake directory and end record describing a tiny member."""
    pos = real_zip.rfind(b"PK\x05\x06")
    head = real_zip[:pos]
    _sig, d, cd, nt, n, cdsize, cdoff, _clen = struct.unpack("<4s4H2IH", real_zip[pos:pos + 22])
    nm = b"tiny.txt"
    fake_cd = struct.pack("<4s6H3I5H2I", b"PK\x01\x02", 20, 20, 0, 8, 0, 0, 0, 10, 10,
                          len(nm), 0, 0, 0, 0, 0, 0) + nm
    fake_eocd = struct.pack("<4s4H2IH", b"PK\x05\x06", 0, 0, 1, 1, len(fake_cd), pos + 22, 0)
    comment = fake_cd + fake_eocd
    real_eocd = struct.pack("<4s4H2IH", b"PK\x05\x06", d, cd, nt, n, cdsize, cdoff, len(comment))
    return head + real_eocd + comment


GIF_HEADER = b"GIF89a\x01\x00\x01\x00\x00\x00\x00;"


def review_shapes(big):
    """Eight archive shapes the service must never answer `clean` for when `big` is
    larger than the engine's per-file limit.
    """
    return {
        "prefix_byte": b"X" + make_zip([("d.bin", big)]),
        "gif_polyglot": GIF_HEADER + make_zip([("f.bin", big)]),
        "zip_in_zip": make_zip([("inner.zip", make_zip([("h.bin", big)]))]),
        "docx_embedded_zip": make_zip([
            ("[Content_Types].xml", b"<Types/>"),
            ("word/document.xml", b"<w:document/>"),
            ("word/embeddings/oleObject1.bin", make_zip([("i.bin", big)])),
        ]),
        "declared_size_lies": handmade_zip("j.bin", big, claim_usize=1024),
        "end_record_zero": handmade_zip("k.bin", big, eocd_count=0),
        "fake_end_record": fake_eocd_in_comment(make_zip([("l.bin", big)])),
        "prefix_zipcrypto": b"X" + zipcrypto_zip([("secret.txt", b"harmless text " * 10)], b"pw"),
    }


# -------------------------------------------------------------- ZipCrypto


def _crc_table():
    table = []
    for n in range(256):
        c = n
        for _ in range(8):
            c = (c >> 1) ^ 0xEDB88320 if c & 1 else c >> 1
        table.append(c)
    return table


_CRC = _crc_table()


class _Keys(object):
    def __init__(self, password):
        self.k = [0x12345678, 0x23456789, 0x34567890]
        for ch in password:
            self.update(ch)

    def update(self, ch):
        k = self.k
        k[0] = (k[0] >> 8) ^ _CRC[(k[0] ^ ch) & 0xFF]
        k[1] = (k[1] + (k[0] & 0xFF)) & 0xFFFFFFFF
        k[1] = (k[1] * 134775813 + 1) & 0xFFFFFFFF
        k[2] = (k[2] >> 8) ^ _CRC[(k[2] ^ (k[1] >> 24)) & 0xFF]

    def byte(self):
        t = (self.k[2] | 2) & 0xFFFF
        return ((t * (t ^ 1)) >> 8) & 0xFF

    def encrypt(self, data):
        out = bytearray()
        for ch in data:
            c = ch ^ self.byte()
            self.update(ch)
            out.append(c)
        return bytes(out)


def zipcrypto_zip(members, password):
    """A real traditional-PKWARE (ZipCrypto) encrypted zip, stored members."""
    out = bytearray()
    central = bytearray()
    for name, data in members:
        nm = name.encode()
        crc = zlib.crc32(data) & 0xFFFFFFFF
        keys = _Keys(password)
        header = bytearray(os.urandom(11)) + bytes([crc >> 24])
        enc = keys.encrypt(bytes(header)) + keys.encrypt(data)
        off = len(out)
        out += struct.pack("<4s5H3I2H", b"PK\x03\x04", 20, 1, 0, 0, 0, crc, len(enc), len(data), len(nm), 0) + nm + enc
        central += struct.pack("<4s6H3I5H2I", b"PK\x01\x02", 20, 20, 1, 0, 0, 0, crc, len(enc), len(data),
                               len(nm), 0, 0, 0, 0, 0, off) + nm
    eocd = struct.pack("<4s4H2IH", b"PK\x05\x06", 0, 0, len(members), len(members), len(central), len(out), 0)
    return bytes(out + central + eocd)


def zip64_zip():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as z:
        with z.open("a.txt", "w", force_zip64=True) as f:
            f.write(b"harmless text " * 100)
    return buf.getvalue()


# --------------------------------------------------------------------- OLE2

_END, _FREE, _FATSECT, _DIFSECT, _NOSTREAM = 0xFFFFFFFE, 0xFFFFFFFF, 0xFFFFFFFD, 0xFFFFFFFC, 0xFFFFFFFF


def ole2(streams, declare=None):
    """A minimal version-3 compound file (512-byte sectors) holding `streams` [(name, bytes)].

    `declare` maps a stream name to a size to write in its directory entry instead
    of the real size (the bytes stay as they are).
    """
    declare = declare or {}
    ss = 512
    sectors, fat = [], []

    def add_chain(data):
        n = (len(data) + ss - 1) // ss
        if n == 0:
            return _END
        start = len(sectors)
        for i in range(n):
            sectors.append(bytes(data[i * ss:(i + 1) * ss]).ljust(ss, b"\0"))
            fat.append(start + i + 1 if i < n - 1 else _END)
        return start

    mini, mini_fat, starts = bytearray(), [], {}
    for name, data in streams:
        if len(data) < 4096:
            if not data:
                starts[name] = _END
                continue
            n = (len(data) + 63) // 64
            first = len(mini) // 64
            mini += bytes(data).ljust(n * 64, b"\0")
            mini_fat += [first + i + 1 if i < n - 1 else _END for i in range(n)]
            starts[name] = first
    for name, data in streams:
        if len(data) >= 4096:
            starts[name] = add_chain(data)
    mini_start = add_chain(mini)
    mfat = struct.pack("<%dI" % len(mini_fat), *mini_fat) if mini_fat else b""
    if mfat:
        mfat = mfat.ljust(((len(mfat) + ss - 1) // ss) * ss, b"\xff")
    mfat_start = add_chain(mfat) if mfat else _END
    nmfat = len(mfat) // ss

    def entry(name, etype, left, right, child, start, size):
        nm = name.encode("utf-16-le") + b"\0\0"
        return (nm.ljust(64, b"\0") + struct.pack("<HBB3I", len(nm), etype, 1, left, right, child)
                + b"\0" * 16 + struct.pack("<I", 0) + b"\0" * 16 + struct.pack("<III", start, size, 0))

    n = len(streams)
    dir_bytes = entry("Root Entry", 5, _NOSTREAM, _NOSTREAM, 1 if n else _NOSTREAM, mini_start, len(mini))
    for i, (name, data) in enumerate(streams, 1):
        size = declare.get(name, len(data))
        dir_bytes += entry(name, 2, _NOSTREAM, i + 1 if i < n else _NOSTREAM, _NOSTREAM, starts[name], size)
    while len(dir_bytes) % ss:   # an unused entry, as Office writes it: zero but for the three links
        dir_bytes += b"\0" * 68 + struct.pack("<3I", _NOSTREAM, _NOSTREAM, _NOSTREAM) + b"\0" * 48
    dir_start = add_chain(dir_bytes)
    nfat = 1
    while True:   # FAT sectors, and DIFAT sectors for the FAT sectors past the header's 109
        ndif = max(0, (nfat - 109 + 126) // 127)
        if len(sectors) + nfat + ndif <= nfat * (ss // 4):
            break
        nfat += 1
    fat_first = len(sectors)
    fat += [_FATSECT] * nfat + [_DIFSECT] * ndif
    fat += [_FREE] * (nfat * (ss // 4) - len(fat))
    fat_bytes = struct.pack("<%dI" % len(fat), *fat)
    for i in range(nfat):
        sectors.append(fat_bytes[i * ss:(i + 1) * ss])
    fat_secs = [fat_first + i for i in range(nfat)]
    rest = fat_secs[109:]
    for k in range(ndif):
        chunk = rest[k * 127:(k + 1) * 127]
        nxt = fat_first + nfat + k + 1 if k < ndif - 1 else _END
        sectors.append(struct.pack("<128I", *(chunk + [_FREE] * (127 - len(chunk)) + [nxt])))
    difat = fat_secs[:109] + [_FREE] * (109 - min(nfat, 109))
    header = (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 16
              + struct.pack("<HHHHH", 0x3E, 3, 0xFFFE, 9, 6) + b"\0" * 6
              + struct.pack("<9I", 0, nfat, dir_start, 0, 4096, mfat_start, nmfat,
                            fat_first + nfat if ndif else _END, ndif)
              + struct.pack("<109I", *difat))
    assert len(header) == 512
    return header + b"".join(sectors)


def ole2_split_marker(declare_size=None):
    """A compound file whose "Data" stream holds MARKER split over two sectors that are
    not next to each other in the file. `declare_size` writes a larger size into the
    directory entry."""
    data = bytearray(8192)
    at = 4096 - len(MARKER) // 2                      # straddles the 8th and 9th sector
    data[at:at + len(MARKER)] = MARKER
    declare = {"Data": declare_size} if declare_size else None
    raw = bytearray(ole2([("Data", bytes(data)), ("Pad", b"\x01" * 4096)], declare=declare))
    ss = 512

    def off(n):
        return 512 + n * ss

    a, b = off(8), off(16)                            # Data's 9th sector <-> Pad's first
    raw[a:a + ss], raw[b:b + ss] = raw[b:b + ss], raw[a:a + ss]
    fat = off(struct.unpack_from("<I", raw, 0x4C)[0])
    for i, v in ((7, 16), (16, 9), (8, 17)):
        struct.pack_into("<I", raw, fat + 4 * i, v)
    directory = off(struct.unpack_from("<I", raw, 0x30)[0])
    struct.pack_into("<I", raw, directory + 2 * 128 + 116, 8)   # Pad now starts at sector 8
    assert MARKER not in raw
    return bytes(raw)


def ooxml_encrypted():
    """The shape of a password-protected Word/Excel/PowerPoint 2007+ file (harmless random bytes)."""
    return ole2([("EncryptionInfo", os.urandom(5000)), ("EncryptedPackage", os.urandom(9000))])


def doc_encrypted():
    """A Word 97-2003 document whose FIB says it is encrypted."""
    fib = bytearray(4096)
    struct.pack_into("<HH", fib, 0, 0xA5EC, 0x00C1)
    struct.pack_into("<H", fib, 0x0A, 0x0100)
    return ole2([("WordDocument", bytes(fib)), ("1Table", os.urandom(4096))])


def doc_plain(text=b"hello"):
    fib = bytearray(4096)
    struct.pack_into("<HH", fib, 0, 0xA5EC, 0x00C1)
    fib[1024:1024 + len(text)] = text
    return ole2([("WordDocument", bytes(fib)), ("1Table", b"\0" * 4096), ("\x05SummaryInformation", b"\0" * 200)])


def xls_encrypted():
    """An Excel 97-2003 workbook with a FILEPASS record."""
    book = struct.pack("<HH", 0x0809, 16) + b"\0" * 16 + struct.pack("<HH", 0x002F, 54) + b"\1" * 54 \
        + struct.pack("<HH", 0x000A, 0)
    return ole2([("Workbook", book.ljust(4096, b"\0"))])


def ppt_encrypted():
    """A PowerPoint 97-2003 file whose Current User atom carries the encrypted token."""
    cu = struct.pack("<HHI", 0, 0x0FF6, 20) + struct.pack("<II", 20, 0xF3D1C4DF) + b"\0" * 16
    return ole2([("Current User", cu), ("PowerPoint Document", b"\0" * 5000)])


def ole10native(payload, label=b"file.bin"):
    """An Ole10Native stream wrapping `payload` the way Office embeds a package."""
    body = struct.pack("<H", 2) + label + b"\0" + b"C:\\" + label + b"\0" + b"\0" * 8 + b"C:\\tmp\\" + label + b"\0"
    body += struct.pack("<I", len(payload)) + payload
    return struct.pack("<I", len(body)) + body


def doc_with_package(payload):
    """A Word 97-2003 document with one embedded object holding `payload`."""
    return ole2([("WordDocument", doc_plain_fib()), ("\x01Ole10Native", ole10native(payload))])


def doc_plain_fib():
    fib = bytearray(4096)
    struct.pack_into("<HH", fib, 0, 0xA5EC, 0x00C1)
    return bytes(fib)


# ---------------------------------------------------------------------- PDF


def lzw_encode(data):
    """PDF LZW with early change (for tests only)."""
    table = {bytes([i]): i for i in range(256)}
    nxt, width = 258, 9
    out_bits, nbits = 0, 0
    out = bytearray()

    def emit(code):
        nonlocal out_bits, nbits
        out_bits = (out_bits << width) | code
        nbits += width
        while nbits >= 8:
            nbits -= 8
            out.append((out_bits >> nbits) & 0xFF)
        out_bits &= (1 << nbits) - 1

    emit(256)
    w = b""
    for b in data:
        wc = w + bytes([b])
        if wc in table:
            w = wc
            continue
        emit(table[w])
        if nxt < 4096:
            table[wc] = nxt
            nxt += 1
            if nxt + 1 > (1 << width) and width < 12:
                width += 1
        else:
            emit(256)
            table = {bytes([i]): i for i in range(256)}
            nxt, width = 258, 9
        w = bytes([b])
    if w:
        emit(table[w])
    emit(257)
    if nbits:
        out.append((out_bits << (8 - nbits)) & 0xFF)
    return bytes(out)


def rl_encode(data):
    out = bytearray()
    for i in range(0, len(data), 128):
        chunk = data[i:i + 128]
        if chunk == chunk[:1] * len(chunk) and len(chunk) > 1:
            out += bytes([257 - len(chunk)]) + chunk[:1]
        else:
            out += bytes([len(chunk) - 1]) + chunk
    return bytes(out + b"\x80")


def pdf_with_stream(payload, filters=("FlateDecode",), extra=b""):
    """A small valid PDF whose one stream decodes to `payload` through `filters`."""
    data = payload
    for f in reversed(filters):
        if f == "FlateDecode":
            data = zlib.compress(data, 6)
        elif f == "ASCIIHexDecode":
            data = data.hex().encode() + b">"
        elif f == "ASCII85Decode":
            # in 1 MiB pieces (whole 4-byte groups, so the same output): the one-shot encoder
            # needs about 40 times the input in memory
            data = b"".join(base64.a85encode(data[i:i + MIB]) for i in range(0, len(data), MIB)) + b"~>"
        elif f == "RunLengthDecode":
            data = rl_encode(data)
        elif f == "LZWDecode":
            data = lzw_encode(data)
        elif f in ("DCTDecode",):
            pass
        else:
            raise ValueError(f)
    flt = b""
    if filters:
        flt = b" /Filter [" + b" ".join(b"/" + f.encode() for f in filters) + b"]"
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Contents 4 0 R >>",
            b"<< /Length %d%s%s >>\nstream\n" % (len(data), flt, extra) + data + b"\nendstream"]
    out = bytearray(b"%PDF-1.4\n")
    offs = []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += b"%d 0 obj\n" % i + o + b"\nendobj\n"
    x = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for o in offs:
        out += b"%010d 00000 n \n" % o
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, x)
    return bytes(out)


def pdf_many_streams(count):
    """A valid PDF with `count` small Flate streams."""
    data = zlib.compress(b"q 1 0 0 1 cm Q")
    return pdf_document([b"<< /Type /Catalog >>"] + [
        b"<< /Length %d /Filter /FlateDecode >>\nstream\n" % len(data) + data + b"\nendstream" for _ in range(count)])


def pdf_document(objs, prefix=b"", suffix=b"", head=b"%PDF-1.4\n"):
    """A PDF from raw object bodies (numbered from 1), with a correct cross-reference table."""
    out = bytearray(prefix + head)
    offs = []
    for i, o in enumerate(objs, 1):
        offs.append(len(out) - len(prefix))
        out += b"%d 0 obj\n" % i + o + b"\nendobj\n"
    x = len(out) - len(prefix)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for o in offs:
        out += b"%010d 00000 n \n" % o
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, x)
    return bytes(out + suffix)


def pdf_page(contents, more=()):
    """A one-page PDF whose content stream (object 4) is `contents` (a stream object body)."""
    return pdf_document([b"<< /Type /Catalog /Pages 2 0 R >>",
                         b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
                         b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Contents 4 0 R >>",
                         contents] + list(more))


def pdf_picture_page(picture, key=None, indirect_resources=False):
    """A one-page PDF that draws `picture` (a stream object body, object 5) from its /XObject
    resources, or names it under `key` in the page dictionary instead."""
    page = b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Contents 4 0 R "
    if key is not None:
        page += b"/" + key + b" 5 0 R >>"
    elif indirect_resources:
        page += b"/Resources << /XObject 6 0 R >> >>"
    else:
        page += b"/Resources << /XObject << /Im1 5 0 R >> >> >>"
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>", page,
            stream_obj(b"<< /Length LEN >>", b"q 10 0 0 10 0 0 cm /Im1 Do Q"), picture]
    if indirect_resources:
        objs.append(b"<< /Im1 5 0 R >>")
    return pdf_document(objs)


def stream_obj(dict_text, data):
    """A stream object body; `LEN` in `dict_text` becomes the data's length."""
    return dict_text.replace(b"LEN", b"%d" % len(data)) + b"\nstream\n" + data + b"\nendstream"


def encrypted_pdf():
    """A PDF that declares Standard security with a user password nobody knows."""
    body = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n"
    enc_off = len(body)
    u = os.urandom(32).hex().encode()
    o = os.urandom(32).hex().encode()
    body += (b"3 0 obj\n<< /Filter /Standard /V 2 /R 3 /Length 128 /P -3904 /O <" + o + b"> /U <" + u
             + b"> >>\nendobj\n")
    obj4 = len(body)
    body += b"4 0 obj\n<< /Length 20 >>\nstream\n" + os.urandom(20) + b"\nendstream\nendobj\n"
    x = len(body)
    body += (b"xref\n0 5\n0000000000 65535 f \n%010d 00000 n \n%010d 00000 n \n%010d 00000 n \n%010d 00000 n \n"
             % (9, body.find(b"2 0 obj"), enc_off, obj4))
    idv = os.urandom(16).hex().encode()
    body += (b"trailer\n<< /Size 5 /Root 1 0 R /Encrypt 3 0 R /ID [<" + idv + b"><" + idv
             + b">] >>\nstartxref\n%d\n%%%%EOF\n" % x)
    return body


# ----------------------------------------------------------- other containers


def tar_of(name, data, fmt=tarfile.USTAR_FORMAT):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=fmt) as t:
        ti = tarfile.TarInfo(name)
        ti.size = len(data)
        t.addfile(ti, io.BytesIO(data))
    return buf.getvalue()


def tar_v7(name, data):
    """A tar header without the ustar magic, checksum recomputed (old v7 tar)."""
    raw = bytearray(tar_of(name, data))
    raw[257:265] = b"\0" * 8
    raw[148:156] = b" " * 8
    raw[148:156] = b"%06o\0 " % sum(raw[:512])
    return bytes(raw)


def container_samples(payload=b"harmless payload " * 64):
    """One sample per container kind the walker refuses by its leading bytes."""
    lzh = bytearray(b"\x20\x00-lh5-" + b"\0" * 40)
    arj = b"\x60\xea" + struct.pack("<H", 40) + b"\0" * 44
    iso = bytearray(40 * 1024)
    iso[0x8001:0x8006] = b"CD001"
    return {
        "gzip": gzip.compress(payload),
        "bzip2": bz2.compress(payload),
        "xz": lzma.compress(payload),
        "lzma": lzma.compress(payload, format=lzma.FORMAT_ALONE),
        "tar": tar_of("a.txt", payload),
        "tar_v7": tar_v7("a.txt", payload),
        "tar_gz": gzip.compress(tar_of("a.txt", payload)),
        "zstd": b"\x28\xb5\x2f\xfd" + b"\0" * 32,
        "lz4": b"\x04\x22\x4d\x18" + b"\0" * 32,
        "7z": b"7z\xbc\xaf\x27\x1c\x00\x04" + b"\0" * 32,
        "rar": b"Rar!\x1a\x07\x00" + b"\0" * 32,
        "rar5": b"Rar!\x1a\x07\x01\x00" + b"\0" * 32,
        "cab": b"MSCF\x00\x00\x00\x00" + b"\0" * 32,
        "arj": arj,
        "lzh": bytes(lzh),
        "iso": bytes(iso),
        "cpio": b"070701" + b"0" * 104,
        "ar": b"!<arch>\n" + b"\0" * 32,
        "xar": b"xar!" + b"\0" * 32,
        "chm": b"ITSF" + b"\0" * 32,
        "swf_zlib": b"CWS\x0a" + b"\0" * 32,
        "uuencode": b"begin 644 a.txt\nM\n`\nend\n",
        "rtf_object": b"{\\rtf1{\\object\\objemb{\\*\\objdata 0105000002000000}}}",
        "onenote": bytes.fromhex("e4525c7b8cd8a74daeb15378d02996d3") + b"\0" * 32,
        "embedded_rar": b"\xff\xd8\xff\xe0" + b"\0" * 100 + b"Rar!\x1a\x07\x00" + b"\0" * 32,
        "embedded_7z": b"\x89PNG\r\n\x1a\n" + b"\0" * 100 + b"7z\xbc\xaf\x27\x1c" + b"\0" * 32,
        "embedded_cab": b"GIF89a" + b"\0" * 100 + b"MSCF\x00\x00\x00\x00" + b"\0" * 32,
    }


# ------------------------------------------------- files of the kinds on the allow-list


# An 8x8 JPEG and an 8x8 lossless WebP, written by an image library.
JPEG_8x8 = bytes.fromhex(
    "ffd8ffe000104a46494600010100000100010000ffdb004300100b0c0e0c0a100e0d0e1211101318281a181616183123251d283a333d3c3933383740"
    "485c4e404457453738506d51575f626768673e4d71797064785c656763ffdb0043011112121815182f1a1a2f634238426363636363636363636363"
    "636363636363636363636363636363636363636363636363636363636363636363636363636363ffc00011080008000803012200021101031101ff"
    "c4001f0000010501010101010100000000000000000102030405060708090a0bffc400b5100002010303020403050504040000017d01020300041105"
    "122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a5354"
    "55565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4"
    "c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9faffc4001f0100030101010101010101010000000000000102030405"
    "060708090a0bffc400b51100020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f015"
    "6272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a8283848586"
    "8788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5"
    "f6f7f8f9faffda000c03010002110311003f00ad451457987bc7ffd9")
WEBP_8x8 = bytes.fromhex("524946461e000000574542505650384c110000002f07c001000750a82217a5ff8188e87f0000")


def _png_chunk(ctype, body):
    return struct.pack(">I", len(body)) + ctype + body + struct.pack(">I", zlib.crc32(ctype + body) & 0xFFFFFFFF)


def png_image(w=4, h=4, extra=()):
    """A small RGB PNG; `extra` adds (type, body) chunks before the image data."""
    rows = b"".join(b"\0" + bytes((x * 40 + y * 7) & 0xFF for x in range(w * 3)) for y in range(h))
    out = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
    for ctype, body in extra:
        out += _png_chunk(ctype, body)
    return out + _png_chunk(b"IDAT", zlib.compress(rows)) + _png_chunk(b"IEND", b"")


def gif_image(comment=None):
    """A 2x2 GIF with one image (LZW data for four pixels of colour 0)."""
    out = b"GIF89a" + struct.pack("<HHBBB", 2, 2, 0x80, 0, 0) + b"\0\0\0\xff\xff\xff"
    if comment is not None:
        out += b"\x21\xfe" + b"".join(bytes([len(comment[i:i + 255])]) + comment[i:i + 255]
                                      for i in range(0, len(comment), 255)) + b"\0"
    out += b"\x2c" + struct.pack("<HHHHB", 0, 0, 2, 2, 0) + b"\x02\x02\x44\x01\x00"
    return out + b"\x3b"


def _box(t, body):
    return struct.pack(">I", 8 + len(body)) + t + body


def iso_media(brand=b"isom", mdat=b"\x00" * 256):
    """An ISO base media file: ftyp, a moov whose chunk offset points into mdat, then mdat."""
    ftyp = _box(b"ftyp", brand + b"\0\0\0\0" + brand + b"mp41")

    def moov(off):
        stco = _box(b"stco", b"\0\0\0\0" + struct.pack(">II", 1, off))
        stbl = _box(b"stbl", stco)
        trak = _box(b"trak", _box(b"mdia", _box(b"minf", stbl)))
        return _box(b"moov", _box(b"mvhd", b"\0" * 100) + trak)

    m = moov(0)
    off = len(ftyp) + len(m) + 8
    return ftyp + moov(off) + _box(b"mdat", mdat)


def heif_image(data=b"\x00" * 64, brand=b"heic"):
    """A HEIF-style file: ftyp, a meta box whose iloc names one item inside mdat, then mdat."""
    ftyp = _box(b"ftyp", brand + b"\0\0\0\0mif1" + brand)

    def meta(off):
        hdlr = _box(b"hdlr", b"\0" * 8 + b"pict" + b"\0" * 13)
        # version 0; 4-byte offsets and lengths; one item with one extent
        iloc = _box(b"iloc", b"\0\0\0\0" + bytes([0x44, 0x00]) + struct.pack(">HHHHII", 1, 1, 0, 1, off, len(data)))
        return _box(b"meta", b"\0\0\0\0" + hdlr + iloc)

    m = meta(0)
    off = len(ftyp) + len(m) + 8
    return ftyp + meta(off) + _box(b"mdat", data)


def folder_docx():
    """A package written the way folder archivers write one: folder entries and an empty part first."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(zipfile.ZipInfo("_rels/"), b"")
        z.writestr("empty.txt", b"")
        z.writestr("[Content_Types].xml", b'<?xml version="1.0"?><Types/>')
        z.writestr(zipfile.ZipInfo("word/"), b"")
        z.writestr("word/document.xml", b"<w:document>" + b"hello " * 200 + b"</w:document>")
    return buf.getvalue()


def theme_zip():
    return make_zip([("[Content_Types].xml", b'<?xml version="1.0"?><Types/>'),
                     ("theme/theme/theme1.xml", b'<a:theme name="Office">' + b"<a:clr/>" * 200 + b"</a:theme>")])


def doc_with_theme():
    """A Word 97-2003 document as later Office versions write it: a package zip inside the table stream."""
    table = b"\0" * 600 + theme_zip() + b"\0" * 300
    return ole2([("WordDocument", doc_plain_fib()), ("1Table", table.ljust(4096, b"\0"))])


def ppt_with_theme():
    """A PowerPoint 97-2003 stream holding a package zip inside one record."""
    z = theme_zip()
    rec = struct.pack("<HHI", 0x000F, 0x03E8, len(z) + 16) + b"\0" * 16 + z
    rec += struct.pack("<HHI", 0x0000, 0x0FF5, 4) + b"\0" * 4
    return ole2([("PowerPoint Document", rec.ljust(5000, b"\0")), ("Current User", b"\0" * 64)])


# --------------------------------------------- probe files: none may ever be `clean`
#
# Each builder wraps `payload` in one layer. With a small payload (the marker in plain
# text, or a zip holding it) the engine shows whether it reads that layer; with a part
# over the engine's per-file limit the answer must be `found` or `unscannable`.


def a85(data):
    return base64.a85encode(data) + b"~>"


def hexenc(data):
    return data.hex().encode() + b">"


def _zlib_with_endstream(payload):
    lit = b"\nendstream\nendobj\n"
    stored = b"\x00" + struct.pack("<HH", len(lit), 0xFFFF ^ len(lit)) + lit
    body = stored + deflate_raw(payload)
    full = lit + payload
    return b"\x78\x01" + body + struct.pack(">I", zlib.adler32(full) & 0xFFFFFFFF)


def _style_page(payload, before=b"", tag=b"html"):
    return (before + b"<" + tag + b"><style>a{background:url(data:image/png;base64,"
            + base64.b64encode(payload) + b")}</style></" + tag + b">")


def _fat_binary(slice_):
    head = struct.pack(">II", 0xCAFEBABE, 1) + struct.pack(">iiIII", 0x01000007, 3, 4096, len(slice_), 12)
    return head.ljust(4096, b"\0") + slice_


def _cpio_bin(member, name=b"p.html"):
    nm = name + b"\0"
    hdr = struct.pack("<13H", 0o070707, 1, 2, 0o100644, 0, 0, 1, 0, 0, 0, len(nm), len(member) >> 16, len(member) & 0xFFFF)
    out = hdr + nm + (b"\0" if len(nm) % 2 else b"") + member + (b"\0" if len(member) % 2 else b"")
    tr = b"TRAILER!!!\0"
    out += struct.pack("<13H", 0o070707, 0, 0, 0, 0, 0, 1, 0, 0, 0, len(tr), 0, 0) + tr + b"\0"
    return out.ljust((len(out) + 511) // 512 * 512, b"\0")


def _pdf1(dict_text, data):
    return pdf_page(stream_obj(dict_text, data))


PROBES = {
    "pdf_string_in_dict": lambda p: _pdf1(b"<< /Filter /FlateDecode /Note (see obj) /Length LEN >>", zlib.compress(p)),
    "pdf_name_in_dict": lambda p: _pdf1(b"<< /Filter /FlateDecode /Myobj 1 /Length LEN >>", zlib.compress(p)),
    "pdf_comment_in_dict": lambda p: _pdf1(b"<< /Filter %c\n/FlateDecode /Length LEN >>", zlib.compress(p)),
    "pdf_long_dict": lambda p: _pdf1(b"<< /Filter /FlateDecode /Pad (" + b"a" * 70000 + b") /Length LEN >>",
                                     zlib.compress(p)),
    "pdf_two_filter_keys": lambda p: _pdf1(b"<< /Filter /ASCIIHexDecode /Filter /FlateDecode /Length LEN >>",
                                           hexenc(zlib.compress(p))),
    "pdf_filter_then_name": lambda p: _pdf1(b"<< /Filter /ASCIIHexDecode /Foo /FlateDecode /Length LEN >>",
                                            hexenc(zlib.compress(p))),
    "pdf_endstream_in_data": lambda p: _pdf1(b"<< /Filter /FlateDecode /Length LEN >>", _zlib_with_endstream(p)),
    "pdf_hex_lines": lambda p: _pdf1(b"<< /Filter /ASCIIHexDecode /Length LEN >>",
                                     b"\n".join(hexenc(p)[i:i + 64] for i in range(0, len(hexenc(p)), 64))),
    "pdf_raw_under_flate": lambda p: _pdf1(b"<< /Filter /FlateDecode /Length LEN >>", p),
    "pdf_raw_under_hex": lambda p: _pdf1(b"<< /Filter /ASCIIHexDecode /Length LEN >>", p),
    "pdf_raw_under_a85": lambda p: _pdf1(b"<< /Filter /ASCII85Decode /Length LEN >>", p),
    "pdf_filter_in_string": lambda p: _pdf1(b"<< /Length LEN /Note (/Filter /ASCIIHexDecode) >>", p),
    "pdf_embedded_page": lambda p: pdf_page(b"<< /Length 2 >>\nstream\nq\n\nendstream", [
        stream_obj(b"<< /Type /EmbeddedFile /Filter /FlateDecode /Length LEN >>", zlib.compress(_style_page(p)))]),
    "html_style": lambda p: _style_page(p),
    "html_style_zip_type": lambda p: _style_page(p).replace(b"image/png", b"application/zip"),
    "xhtml_style": lambda p: _style_page(p, b'<?xml version="1.0"?>'),
    "text_then_style": lambda p: _style_page(p, b"Order notes\n"),
    "csv_style_cell": lambda p: b'sku,name,notes\n1,Widget,"' + _style_page(p) + b'"\n',
    "gif_then_style": lambda p: gif_image() + _style_page(p),
    "package_part_style": lambda p: make_zip([("[Content_Types].xml", b"<Types/>"), ("word/page.html", _style_page(p))]),
    "fat_binary": _fat_binary,
    "fat_binary_style": lambda p: _fat_binary(_style_page(p)),
    "cpio_style": lambda p: _cpio_bin(_style_page(p)),
}


def probe_files(big_zip, big_ole):
    """Every probe built around a zip whose member is past the limit, and around a compound
    file whose stream is declared past it; plus the compound-file header forms."""
    out = {}
    for name, build in PROBES.items():
        out[name + "/zip"] = build(big_zip)
        if name.startswith(("pdf_raw", "pdf_filter_in", "html_style", "fat_binary")):
            out[name + "/ole2"] = build(big_ole)
    for at in (0x22, 0x23):
        for value in (1, 0x80, 0xFF):
            raw = bytearray(doc_with_package(make_zip([("m.txt", MARKER)])))
            raw[at] = value
            out["ole2_header_%x_%x" % (at, value)] = bytes(raw)
    raw = bytearray(doc_with_package(make_zip([("m.txt", MARKER)])))
    directory = 512 + struct.unpack_from("<I", raw, 0x30)[0] * 512
    for value in (1, 127):
        r = bytearray(raw)
        r[directory + 66] = value
        out["ole2_root_type_%d" % value] = bytes(r)
    return out


def probe_controls():
    """The same layers around the marker itself: `found` shows the engine reads the layer."""
    text = b"plain text " * 30 + MARKER + b" end\n"
    return {name: build(text) for name, build in PROBES.items()}


# --------------------------------------------- the third review's probe files: none may ever be `clean`
#
# Four families: the word `stream` in an object that has none; media that starts like a web page
# (on its own, as a package part and as a compound-file stream); a picture stream that is also an
# attachment or a script; a hexadecimal script string in an object stream.


def _string_closes_at_end(s):
    """Whether a PDF literal string s (from its "(") closes exactly at its last byte."""
    depth, i = 0, 0
    while i < len(s):
        c = s[i]
        if c == 0x5C:
            i += 2
            continue
        if c == 0x28:
            depth += 1
        elif c == 0x29:
            depth -= 1
            if depth == 0:
                return i == len(s) - 1
        i += 1
    return False


def _balanced_body(prefix, payload, suffix):
    """prefix + payload + suffix inside a literal string, with closing parentheses added after the
    payload so that the string closes exactly at its end (a backslash escapes the next byte)."""
    body = prefix + payload
    depth, i = 1, 0
    while i < len(body):
        c = body[i]
        if c == 0x5C:
            i += 2
            continue
        if c == 0x28:
            depth += 1
        elif c == 0x29:
            depth -= 1
            if depth < 1:
                return None
        i += 1
    if i > len(body):
        return None   # a final backslash would escape what follows
    out = body + b")" * (depth - 1) + suffix
    return out if _string_closes_at_end(b"(" + out + b")") else None


def _string_with_flate_stream(payload):
    """`stream` CRLF, a zlib stream of `payload`, CRLF `endstream`, inside a literal string (with
    opening parentheses before the word when the stream's own bytes would close the string)."""
    for opening in (b"", b"((", b"((((((((", b"(" * 32):
        for pad in range(400):
            for level in (1, 6, 9):
                z = zlib.compress(payload + b" " * pad, level)
                if b"endobj" in z or b"stream" in z:
                    continue
                body = _balanced_body(opening + b"stream\r\n", z, b"\r\nendstream")
                if body is not None:
                    return body
    raise RuntimeError("no balanced zlib stream found")


def _string_with_raw_stream(payload):
    body = _balanced_body(b"stream\r\n", payload, b"\r\nendstream")
    if body is None:
        raise RuntimeError("payload does not balance")
    return body


def _three_pages(objs, catalog=b"<< /Type /Catalog /Pages 2 0 R >>"):
    return [catalog, b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>"] + list(objs)


def object_stream(objects, first_num):
    """An object stream (Flate) holding `objects`, numbered from first_num."""
    head = body = b""
    for i, o in enumerate(objects):
        head += b"%d %d " % (first_num + i, len(body))
        body += o + b"\n"
    return stream_obj(b"<< /Type /ObjStm /N %d /First %d /Length LEN /Filter /FlateDecode >>"
                      % (len(objects), len(head) + 1), zlib.compress(head + b"\n" + body))


def pdf_with_xref_stream(body_objs, objstm_objs):
    """PDF 1.5: body objects 1..n, object n+1 an object stream holding objstm_objs (numbered from
    n+2), then a cross-reference stream."""
    n = len(body_objs)
    first = n + 2
    stm = object_stream(objstm_objs, first)
    out = bytearray(b"%PDF-1.5\n")
    offs = []
    for i, o in enumerate(body_objs + [stm], 1):
        offs.append(len(out))
        out += b"%d 0 obj\n" % i + o + b"\nendobj\n"
    xnum = first + len(objstm_objs)
    rows = [b"\x00" + struct.pack(">I", 0) + b"\xff\xff"]
    rows += [b"\x01" + struct.pack(">I", o) + b"\x00\x00" for o in offs]
    rows += [b"\x02" + struct.pack(">I", n + 1) + struct.pack(">H", i) for i in range(len(objstm_objs))]
    xoff = len(out)
    rows.append(b"\x01" + struct.pack(">I", xoff) + b"\x00\x00")
    out += b"%d 0 obj\n" % xnum + stream_obj(b"<< /Type /XRef /Size %d /W [1 4 2] /Root 1 0 R /Length LEN >>"
                                             % (xnum + 1), b"".join(rows)) + b"\nendobj\n"
    out += b"startxref\n%d\n%%%%EOF\n" % xoff
    return bytes(out)


def style_page_zip(payload):
    """A web page whose style holds `payload` in a data: address."""
    return (b"<html><head><style>body{background:url(data:application/zip;base64," + base64.b64encode(payload)
            + b")}</style></head><body>x</body></html>")


def _attachment_picture(payload, lzw=False):
    data = lzw_encode(payload) if lzw else zlib.compress(payload)
    return pdf_document(_three_pages(
        [b"<< /Type /Filespec /F (a.bin) /UF (a.bin) /EF 5 0 R >>", b"<< /F 6 0 R >>",
         stream_obj(b"<< /Subtype /Image /Length LEN /Filter /" + (b"LZWDecode" if lzw else b"FlateDecode") + b" >>", data)],
        b"<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(a.bin) 4 0 R] >> >> >>"))


_RANDOM_64K = bytes((i * 2654435761 >> 13) & 0xFF for i in range(65536))
_SCRIPT = b"app.alert('" + MARKER + b"');"

THIRD_REVIEW = {
    # family, builder, reason the walker gives
    "pdf_word_stream_flate": (lambda p: pdf_document(_three_pages(
        [b"<< /Filter /FlateDecode /Note (" + _string_with_flate_stream(p) + b") >>"])), "pdf_structure"),
    "pdf_word_stream_raw": (lambda p: pdf_document(_three_pages(
        [b"<< /Note (" + _string_with_raw_stream(p) + b") >>"])), "pdf_structure"),
    "iso_page": (lambda p: iso_media(mdat=style_page_zip(p)), "type_not_supported"),
    "heif_page": (lambda p: heif_image(data=style_page_zip(p)), "type_not_supported"),
    "iso_page_then_binary": (lambda p: iso_media(mdat=style_page_zip(p) + _RANDOM_64K), "type_not_supported"),
    "package_part_iso_page": (lambda p: make_zip([("[Content_Types].xml", b'<?xml version="1.0"?><Types/>'),
                                                  ("word/document.xml", b"<w:document/>"),
                                                  ("word/media/clip.mp4", iso_media(mdat=style_page_zip(p)))]),
                              "type_not_supported"),
    "doc_stream_iso_page": (lambda p: ole2([("WordDocument", doc_plain_fib()), ("Clip", iso_media(mdat=style_page_zip(p)))]),
                            "type_not_supported"),
    "pdf_attachment_picture": (lambda p: _attachment_picture(p), "pdf_stream_not_read"),
    "pdf_attachment_picture_lzw": (lambda p: _attachment_picture(p, lzw=True), "pdf_stream_not_read"),
    "pdf_script_picture": (lambda p: pdf_document(_three_pages(
        [b"<< /Type /Action /S /JavaScript /JS 5 0 R >>",
         stream_obj(b"<< /Subtype /Image /Length LEN /Filter /FlateDecode >>", zlib.compress(_SCRIPT))],
        b"<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>")), "pdf_javascript"),
    "pdf_hex_script_object_stream": (lambda p: pdf_document(_three_pages(
        [object_stream([b"<< /Type /Action /S /JavaScript /JS <" + _SCRIPT.hex().encode() + b"> >>"], 5)],
        b"<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R >>")), "pdf_javascript"),
    "pdf_hex_script_xref_stream": (lambda p: pdf_with_xref_stream(
        _three_pages([], b"<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R >>"),
        [b"<< /Type /Action /S /JavaScript /JS <" + _SCRIPT.hex().encode() + b"> >>"]), "pdf_javascript"),
}
_SCRIPT_ONLY = ("pdf_script_picture", "pdf_hex_script_object_stream", "pdf_hex_script_xref_stream")


def third_review_probes(big_zip, big_ole):
    """name -> (bytes, the walker's reason). Each family around the marker (`ctrl`), a small zip
    holding it (`zipctrl`), a zip whose member is over the per-file limit (`evade`) and a
    compound file whose marker stream is declared past it (`evade_ole`)."""
    text = b"plain text " * 30 + MARKER + b" end\n"
    payloads = (("ctrl", text), ("zipctrl", make_zip([("m.txt", text)])), ("evade", big_zip), ("evade_ole", big_ole))
    out = {}
    for name, (build, reason) in THIRD_REVIEW.items():
        if name in _SCRIPT_ONLY:
            out[name + "/ctrl"] = (build(None), reason)
            continue
        for tag, payload in payloads:
            if name == "pdf_word_stream_raw":
                if tag not in ("evade_ole",):
                    continue
            out[name + "/" + tag] = (build(payload), reason)
        if name == "pdf_word_stream_raw":
            out[name + "/ctrl_ole"] = (build(ole2_split_marker()), reason)
    return out


# --------------------------------------------- phone trailers and WebP chunks

XMP_HEAD = b"http://ns.adobe.com/xap/1.0/\x00"


def jpeg_with_xmp(xmp, jpg=JPEG_8x8):
    """A JPEG with an XMP packet in an APP1 segment right after SOI."""
    body = XMP_HEAD + xmp
    return jpg[:2] + b"\xff\xe1" + struct.pack(">H", len(body) + 2) + body + jpg[2:]


def motion_photo(video, length=None, micro=False, padding=b"0"):
    """A Google-style motion photo: XMP that names the appended video, then the video."""
    n = len(video) if length is None else length
    if micro:
        desc = b'GCamera:MicroVideo="1" GCamera:MicroVideoVersion="1" GCamera:MicroVideoOffset="%d"' % n
        items = b""
    else:
        desc = b'GCamera:MotionPhoto="1" GCamera:MotionPhotoVersion="1"'
        items = (b"<Container:Directory><rdf:Seq>"
                 b'<rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary"'
                 b' Item:Length="0" Item:Padding="' + padding + b'"/></rdf:li>'
                 b'<rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto"'
                 b' Item:Length="%d" Item:Padding="0"/></rdf:li>' % n +
                 b"</rdf:Seq></Container:Directory>")
    xmp = (b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
           b'<rdf:Description rdf:about="" xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"'
           b' xmlns:Container="http://ns.google.com/photos/1.0/container/"'
           b' xmlns:Item="http://ns.google.com/photos/1.0/container/item/" ' + desc + b">" + items +
           b"</rdf:Description></rdf:RDF></x:xmpmeta>")
    return jpeg_with_xmp(xmp) + video


def sef_trailer(blocks, gap=b""):
    """Samsung's trailer: [(type, name, data)] blocks, then the SEFH directory, its size and SEFT."""
    body = bytearray(gap)
    spans = []
    for typ, name, data in blocks:
        at = len(body)
        body += struct.pack("<HHI", 0, typ, len(name)) + name + data
        spans.append((typ, at, len(body) - at))
    d = len(body)
    sefh = b"SEFH" + struct.pack("<II", 107, len(blocks))
    for typ, at, size in spans:
        sefh += struct.pack("<HHII", 0, typ, d - at, size)
    return bytes(body) + sefh + struct.pack("<I", len(sefh)) + b"SEFT"


def webp_with_chunks(chunks, pad=b"\0"):
    """An extended WebP (VP8X, the 8x8 image) followed by extra (fourcc, body) chunks."""
    img = WEBP_8x8[12:]
    data = b"VP8X" + struct.pack("<I", 10) + bytes(4) + (7).to_bytes(3, "little") * 2 + img
    for fourcc, body in chunks:
        data += fourcc + struct.pack("<I", len(body)) + body + (pad if len(body) & 1 else b"")
    return b"RIFF" + struct.pack("<I", 4 + len(data)) + b"WEBP" + data
