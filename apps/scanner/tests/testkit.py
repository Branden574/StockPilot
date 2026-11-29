"""Builders for the harmless test inputs. Nothing here is written into the repository.

The standard antivirus test string is assembled at run time from two halves so that
no file in this public repository contains it whole.
"""

import io
import os
import struct
import zipfile

_HALF_A = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-"
_HALF_B = "ANTIVIRUS-TEST-FILE!$H+H*"


def eicar():
    text = _HALF_A + _HALF_B
    assert len(text) == 68
    return text.encode("ascii")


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


def nested_zip(depth):
    data = b"harmless"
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
