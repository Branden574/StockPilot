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

_END, _FREE, _FATSECT, _NOSTREAM = 0xFFFFFFFE, 0xFFFFFFFF, 0xFFFFFFFD, 0xFFFFFFFF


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
    while len(dir_bytes) % ss:
        dir_bytes += entry("", 0, _NOSTREAM, _NOSTREAM, _NOSTREAM, 0, 0)
    dir_start = add_chain(dir_bytes)
    nfat = 1
    while len(sectors) + nfat > nfat * (ss // 4):
        nfat += 1
    assert nfat <= 109
    fat_first = len(sectors)
    fat += [_FATSECT] * nfat
    fat += [_FREE] * (nfat * (ss // 4) - len(fat))
    fat_bytes = struct.pack("<%dI" % len(fat), *fat)
    for i in range(nfat):
        sectors.append(fat_bytes[i * ss:(i + 1) * ss])
    difat = [fat_first + i for i in range(nfat)] + [_FREE] * (109 - nfat)
    header = (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 16
              + struct.pack("<HHHHH", 0x3E, 3, 0xFFFE, 9, 6) + b"\0" * 6
              + struct.pack("<9I", 0, nfat, dir_start, 0, 4096, mfat_start, nmfat, _END, 0)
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
            data = base64.a85encode(data) + b"~>"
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
    out = bytearray(b"%PDF-1.4\n")
    for i in range(1, count + 1):
        out += b"%d 0 obj\n<< /Length 9 /Filter /FlateDecode >>\nstream\n" % i + zlib.compress(b"q 1 0 0 1 cm Q") \
            + b"\nendstream\nendobj\n"
    out += b"trailer\n<< /Size %d >>\n%%%%EOF\n" % (count + 1)
    return bytes(out)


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
