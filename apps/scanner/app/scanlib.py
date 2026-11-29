"""Pure helpers for the scanner service (standard library only, no I/O).

Everything here is deterministic and unit tested without Docker: the caller
signature check, URL vetting, address classification, the zip central
directory check, the mapping from the engine's reply to a verdict, and the
reading of the virus library headers.
"""

import hashlib
import hmac
import ipaddress
import re
import struct
from collections import namedtuple
from datetime import datetime, timezone
from urllib.parse import unquote, urlsplit

MAX_BODY = 4096
SIGNATURE_WINDOW_S = 60
MIB = 1024 * 1024

# Fixed vocabularies. The app relies on these exact words.
UNSCANNABLE_REASONS = (
    "limit_max_file_size",
    "limit_max_scan_size",
    "limit_max_recursion",
    "limit_max_files",
    "limit_other",
    "too_large",
    "encrypted",
    "archive_member_too_large",
    "too_many_members",
    "archive_unreadable",
)
ERROR_REASONS = (
    "fetch_failed",
    "fetch_status",
    "redirect",
    "timeout",
    "engine_not_ready",
    "engine_error",
    "url_refused",
    "bad_request",
    "busy",
)

Verdict = namedtuple("Verdict", "verdict signature reason")


# ---------------------------------------------------------------- caller check

_SIG_RE = re.compile(r"t=([0-9]{1,12}),v1=([0-9a-fA-F]{64})")


def sign(secret, body, now):
    """Build the X-Scan-Signature header value for a raw body at time `now`."""
    stamp = str(int(now))
    mac = hmac.new(secret, stamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    return "t=%s,v1=%s" % (stamp, mac)


def verify_signature(secret, header, body, now):
    """True only for a well formed, fresh, correct signature.

    The same work is done for every input (a malformed header is checked
    against a dummy value) so that the refusal path does not branch early.
    """
    m = _SIG_RE.fullmatch(header) if isinstance(header, str) else None
    stamp = m.group(1) if m else "0"
    given = m.group(2).lower() if m else "0" * 64
    expected = hmac.new(secret, stamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    mac_ok = hmac.compare_digest(expected, given)
    fresh = abs(int(now) - int(stamp)) <= SIGNATURE_WINDOW_S
    return bool(m) and mac_ok and fresh


# ----------------------------------------------------------------- addresses

_BLOCKED_V6 = [
    ipaddress.ip_network(n)
    for n in ("64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "2001::/32", "::/96")
]


def is_public_address(text):
    """True only for a globally routable unicast address (v4 or v6)."""
    try:
        ip = ipaddress.ip_address(str(text).split("%")[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        elif any(ip in net for net in _BLOCKED_V6):
            return False
    if (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_unspecified
        or ip.is_reserved
        or not ip.is_global
    ):
        return False
    return True


# ---------------------------------------------------------------- URL vetting


class UrlRefused(Exception):
    pass


def vet_url(url, allowed_hosts, allowed_prefixes):
    """Return (host, request_target) for an acceptable URL or raise UrlRefused.

    https only, host exactly one of `allowed_hosts` (no IP literal, no
    userinfo, no port, no fragment), path under one of `allowed_prefixes`
    and free of dot segments.
    """
    if not isinstance(url, str) or not url or len(url) > 2048:
        raise UrlRefused("shape")
    if any(ord(c) <= 0x20 or ord(c) == 0x7F or c == "\\" for c in url):
        raise UrlRefused("characters")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        raise UrlRefused("parse")
    if parts.scheme != "https":
        raise UrlRefused("scheme")
    if parts.fragment or "#" in url:
        raise UrlRefused("fragment")
    netloc = parts.netloc
    if "@" in netloc or ":" in netloc or "[" in netloc or port is not None:
        raise UrlRefused("authority")
    host = (parts.hostname or "").lower()
    try:
        ipaddress.ip_address(host)
        raise UrlRefused("ip_literal")
    except ValueError:
        pass
    if host not in allowed_hosts:
        raise UrlRefused("host")
    path = parts.path
    if not any(path.startswith(p) for p in allowed_prefixes):
        raise UrlRefused("path")
    decoded = unquote(path)
    if "\\" in decoded or any(seg in (".", "..") for seg in decoded.split("/")):
        raise UrlRefused("dot_segment")
    target = path + ("?" + parts.query if parts.query else "")
    return host, target


# ------------------------------------------------------------ zip inspection


class ZipError(Exception):
    pass


ZIP_MAGICS = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")
_EOCD = struct.Struct("<4sHHHHIIH")
_EOCD64_LOC = struct.Struct("<4sIQI")
_EOCD64 = struct.Struct("<4sQHHIIQQQQ")
_CDH = struct.Struct("<4s6H3I5H2I")


def looks_like_zip(head):
    return bytes(head[:4]) in ZIP_MAGICS


def _find_eocd(data):
    n = len(data)
    pos = n
    lowest = max(0, n - (22 + 65535))
    while True:
        pos = data.rfind(b"PK\x05\x06", lowest, pos)
        if pos < 0:
            raise ZipError("no end record")
        if pos + 22 <= n:
            clen = struct.unpack_from("<H", data, pos + 20)[0]
            if pos + 22 + clen <= n:
                return pos


def inspect_zip(data, max_member, max_files):
    """Look at the central directory only. Returns a reason word or None.

    Reasons: too_many_members, encrypted, archive_member_too_large.
    Raises ZipError when the directory cannot be read.
    """
    pos = _find_eocd(data)
    sig, _d, _cd, n_this, n_total, cd_size, cd_off, _c = _EOCD.unpack_from(data, pos)
    if n_total == 0xFFFF or cd_size == 0xFFFFFFFF or cd_off == 0xFFFFFFFF:
        loc_pos = pos - _EOCD64_LOC.size
        if loc_pos < 0:
            raise ZipError("zip64 locator missing")
        lsig, _disk, off64, _disks = _EOCD64_LOC.unpack_from(data, loc_pos)
        if lsig != b"PK\x06\x07" or off64 + _EOCD64.size > len(data):
            raise ZipError("zip64 locator bad")
        e64 = _EOCD64.unpack_from(data, off64)
        if e64[0] != b"PK\x06\x06":
            raise ZipError("zip64 end record bad")
        n_total, cd_off = e64[7], e64[9]
    if n_total > max_files:
        return "too_many_members"
    reason = None
    off = cd_off
    for _ in range(n_total):
        if off + _CDH.size > len(data):
            raise ZipError("directory truncated")
        f = _CDH.unpack_from(data, off)
        if f[0] != b"PK\x01\x02":
            raise ZipError("directory entry bad")
        flags, usize, csize = f[3], f[9], f[8]
        nlen, elen, clen, loff = f[10], f[11], f[12], f[16]
        extra_at = off + _CDH.size + nlen
        if extra_at + elen > len(data):
            raise ZipError("directory truncated")
        if usize == 0xFFFFFFFF or csize == 0xFFFFFFFF or loff == 0xFFFFFFFF:
            usize = _zip64_size(data, extra_at, elen, usize, csize)
        if flags & 0x1 or flags & 0x40:
            reason = "encrypted"
        elif usize > max_member and reason is None:
            reason = "archive_member_too_large"
        off = extra_at + elen + clen
    return reason


def _zip64_size(data, at, length, usize, csize):
    end = at + length
    while at + 4 <= end:
        hid, sz = struct.unpack_from("<HH", data, at)
        body = at + 4
        if hid == 0x0001:
            if usize == 0xFFFFFFFF:
                if body + 8 > end:
                    raise ZipError("zip64 extra short")
                return struct.unpack_from("<Q", data, body)[0]
            return usize
        at = body + sz
    if usize == 0xFFFFFFFF:
        raise ZipError("zip64 extra missing")
    return usize


# --------------------------------------------------------- engine reply -> verdict

_LIMIT_REASONS = {
    "MaxFileSize": "limit_max_file_size",
    "MaxScanSize": "limit_max_scan_size",
    "MaxRecursion": "limit_max_recursion",
    "MaxFiles": "limit_max_files",
}
_SAFE_SIG = re.compile(r"[^A-Za-z0-9._!:+/-]")


def map_clamd_reply(reply):
    """Map one clamd INSTREAM reply line to a Verdict."""
    r = reply.strip("\x00\r\n \t")
    if r.endswith("ERROR"):
        if "size limit exceeded" in r.lower():
            return Verdict("unscannable", None, "too_large")
        return Verdict("error", None, "engine_error")
    if r.endswith(" FOUND"):
        name = r[: -len(" FOUND")]
        if name.startswith("stream: "):
            name = name[len("stream: "):]
        name = _SAFE_SIG.sub("_", name)[:128]
        if name.startswith("Heuristics.Limits.Exceeded."):
            suffix = name[len("Heuristics.Limits.Exceeded."):]
            return Verdict("unscannable", None, _LIMIT_REASONS.get(suffix, "limit_other"))
        if name.startswith("Heuristics.Encrypted."):
            return Verdict("unscannable", None, "encrypted")
        return Verdict("found", name, None)
    if r.endswith("OK"):
        return Verdict("clean", None, None)
    return Verdict("error", None, "engine_error")


def combine(zip_reason, engine_verdict):
    """A real detection wins; otherwise a zip finding beats the engine's answer."""
    if engine_verdict.verdict == "found":
        return engine_verdict
    if zip_reason:
        return Verdict("unscannable", None, zip_reason)
    return engine_verdict


# ------------------------------------------------------------------ clamd.conf


def parse_size(text):
    m = re.fullmatch(r"([0-9]+)([KkMmGg]?)", text.strip())
    if not m:
        raise ValueError("size")
    mult = {"": 1, "k": 1024, "m": MIB, "g": 1024 * MIB}[m.group(2).lower()]
    return int(m.group(1)) * mult


def parse_clamd_conf(text):
    out = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, _, value = line.partition(" ")
        out[key] = value.strip()
    return out


# ------------------------------------------------------------ virus library headers

_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def parse_cvd_header(head):
    """Parse the 512 byte header of a .cvd or .cld file -> dict(time, version)."""
    text = bytes(head[:512]).decode("latin-1")
    parts = text.split(":")
    if len(parts) < 3 or parts[0] != "ClamAV-VDB":
        raise ValueError("not a virus library file")
    m = re.fullmatch(r"(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2})-(\d{2}) ([+-]\d{4})", parts[1])
    if not m or m.group(2) not in _MONTHS:
        raise ValueError("bad library time")
    stamp = datetime(
        int(m.group(3)), _MONTHS.index(m.group(2)) + 1, int(m.group(1)),
        int(m.group(4)), int(m.group(5)), tzinfo=timezone.utc,
    )
    sign_ = 1 if m.group(6)[0] == "+" else -1
    off = sign_ * (int(m.group(6)[1:3]) * 3600 + int(m.group(6)[3:5]) * 60)
    stamp = datetime.fromtimestamp(stamp.timestamp() - off, tz=timezone.utc)
    return {"time": stamp, "version": int(parts[2])}
