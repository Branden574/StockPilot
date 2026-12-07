"""Pure helpers for the scanner service (standard library only, no network I/O).

Everything here is deterministic and unit tested without Docker: the caller
signature check, the start-up checks of the settings, URL vetting, address
classification, the mapping from the engine's reply to a verdict, and the
reading of the virus library headers. The content walker is in walker.py.
"""

import hashlib
import hmac
import ipaddress
import os
import re
from collections import namedtuple
from datetime import datetime, timezone
from urllib.parse import unquote, urlsplit

MAX_BODY = 4096
SIGNATURE_WINDOW_S = 60
MIB = 1024 * 1024

# Fixed vocabularies. The app relies on these exact words.
UNSCANNABLE_REASONS = (
    # from the engine
    "limit_max_file_size",
    "limit_max_scan_size",
    "limit_max_recursion",
    "limit_max_files",
    "limit_max_scan_time",
    "limit_other",
    "too_large",
    "encrypted",
    "engine_heuristic",
    # from the content walker (walker.REASONS)
    "type_not_supported",
    "trailing_data",
    "image_unreadable",
    "media_unreadable",
    "metadata_too_large",
    "embedded_object",
    "embedded_data_uri",
    "macros",
    "engine_partial_read",
    "archive_unreadable",
    "archive_format_not_supported",
    "archive_member_too_large",
    "archive_too_large",
    "too_many_members",
    "archive_too_deep",
    "pdf_structure",
    "pdf_length_mismatch",
    "pdf_filter_ambiguous",
    "pdf_filter_not_supported",
    "pdf_filter_error",
    "pdf_stream_not_read",
    "pdf_javascript",
    "pdf_xfa",
    "pdf_too_many_objects",
    "walk_budget",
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
    "library_stale",
)

# `heuristic` names the engine's heuristic alert behind an `engine_heuristic` answer.
Verdict = namedtuple("Verdict", "verdict signature reason heuristic", defaults=(None,))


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


# ------------------------------------------------------------ start-up checks

SECRET_MIN_LENGTH = 32
SECRET_MIN_DISTINCT = 10
_PLACEHOLDERS = ("changeme", "change-me", "secret", "password", "example", "placeholder", "replace", "xxxx",
                 "your")


def check_secret(secret):
    """None when the shared secret looks like a real random value; else why not (no value is echoed)."""
    if not secret:
        return "SCAN_SECRET must be set"
    if secret != secret.strip():
        return "SCAN_SECRET has leading or trailing whitespace"
    if any(ord(c) < 0x21 or ord(c) > 0x7E for c in secret):
        return "SCAN_SECRET must be printable ASCII"
    if len(secret) < SECRET_MIN_LENGTH:
        return "SCAN_SECRET must be at least %d characters" % SECRET_MIN_LENGTH
    if len(set(secret)) < SECRET_MIN_DISTINCT:
        return "SCAN_SECRET must use at least %d different characters" % SECRET_MIN_DISTINCT
    low = secret.lower()
    if any(word in low for word in _PLACEHOLDERS):
        return "SCAN_SECRET looks like a placeholder"
    return None


def check_host(host):
    if not host or len(host) > 253 or host != host.lower() or "." not in host:
        return False
    if not re.fullmatch(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+", host):
        return False
    try:
        ipaddress.ip_address(host)
        return False
    except ValueError:
        return True


def check_prefix(prefix):
    """A non-trivial path prefix: '/a/b/' at least, plain ASCII, no escapes or dot segments."""
    if not prefix or not prefix.startswith("/") or not prefix.endswith("/"):
        return False
    if any(ord(c) <= 0x20 or ord(c) >= 0x7F for c in prefix):
        return False
    if any(c in prefix for c in "%;\\?#"):
        return False
    segments = prefix.strip("/").split("/")
    if len(segments) < 2 or any(s in ("", ".", "..") for s in segments):
        return False
    return True


def split_list(value):
    """Comma list -> tuple of stripped items, or None when an item is empty."""
    items = tuple(x.strip() for x in (value or "").split(","))
    if not items or any(not x for x in items):
        return None
    return items


# ----------------------------------------------------------------- addresses

# Ranges that are never a storage host, beyond what ipaddress calls non-global.
_NOT_PUBLIC = [
    ipaddress.ip_network(n)
    for n in (
        "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
        "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15",
        "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
        "::/96", "::1/128", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "2001::/23", "2001:db8::/32",
        "2002::/16", "3fff::/20", "5f00::/16", "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8",
    )
]


def is_public_address(text):
    """True only for a globally routable unicast address (v4 or v6)."""
    try:
        ip = ipaddress.ip_address(str(text))
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if not ip.is_global or ip.is_multicast or ip.is_unspecified or ip.is_reserved:
        return False
    return not any(ip.version == net.version and ip in net for net in _NOT_PUBLIC)


# ---------------------------------------------------------------- URL vetting


class UrlRefused(Exception):
    pass


_ESCAPE = re.compile(r"%(?![0-9A-Fa-f]{2})")


def vet_url(url, allowed_hosts, allowed_prefixes):
    """Return (host, request_target) for an acceptable URL or raise UrlRefused.

    https only; plain printable ASCII; host exactly one of `allowed_hosts` (no
    IP literal, no userinfo, no port, no fragment); path under one of
    `allowed_prefixes`, with no dot or empty segments, no path parameters and no
    double encoding.
    """
    if not isinstance(url, str) or not url or len(url) > 2048:
        raise UrlRefused("shape")
    if any(ord(c) <= 0x20 or ord(c) >= 0x7F or c == "\\" for c in url):
        raise UrlRefused("characters")
    if _ESCAPE.search(url) or "%25" in url.lower():
        raise UrlRefused("escape")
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
    if "@" in netloc or ":" in netloc or "[" in netloc or "%" in netloc or port is not None:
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
    if ";" in path:
        raise UrlRefused("path_parameter")
    if not any(path.startswith(p) for p in allowed_prefixes):
        raise UrlRefused("path")
    decoded = unquote(path)
    if any(c in decoded for c in "\\%;") or any(ord(c) < 0x20 or ord(c) == 0x7F for c in decoded):
        raise UrlRefused("decoded")
    segments = decoded.split("/")[1:]
    if any(seg in ("", ".", "..") for seg in segments):
        raise UrlRefused("dot_segment")
    target = path + ("?" + parts.query if parts.query else "")
    return host, target


# --------------------------------------------------------- engine reply -> verdict

_LIMIT_REASONS = {
    "MaxFileSize": "limit_max_file_size",
    "MaxScanSize": "limit_max_scan_size",
    "MaxRecursion": "limit_max_recursion",
    "MaxFiles": "limit_max_files",
    "MaxScanTime": "limit_max_scan_time",
}
_SAFE_SIG = re.compile(r"[^A-Za-z0-9._!:+/-]")


def map_clamd_reply(reply):
    """Map one clamd INSTREAM reply line to a Verdict.

    `found` means the engine matched a malware signature. Its heuristic alerts are
    not signatures: `Heuristics.Limits.Exceeded.*` (the engine stopped early) and
    `Heuristics.Encrypted.*` (it could not read the content) keep their own reasons,
    and every other `Heuristics.*` alert is `unscannable` with reason
    `engine_heuristic` and the alert's name in `heuristic`. None is ever `clean`.
    """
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
        if name.startswith("Heuristics."):
            return Verdict("unscannable", None, "engine_heuristic", name)
        return Verdict("found", name, None)
    if r == "stream: OK" or r == "OK":
        return Verdict("clean", None, None)
    return Verdict("error", None, "engine_error")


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


def read_library(directory):
    """Versions and date of the library files the engine loads. Raises ValueError when one is missing."""
    info = {}
    for name in ("main", "daily", "bytecode"):
        for ext in ("cvd", "cld"):
            path = os.path.join(directory, "%s.%s" % (name, ext))
            if os.path.isfile(path) and os.path.getsize(path) > 512:
                with open(path, "rb") as f:
                    info[name] = parse_cvd_header(f.read(512))
                break
        else:
            raise ValueError("virus library file missing: %s" % name)
    return {
        "main": info["main"]["version"],
        "daily": info["daily"]["version"],
        "bytecode": info["bytecode"]["version"],
        "date": info["daily"]["time"].strftime("%Y-%m-%dT%H:%M:%SZ"),
        "time": info["daily"]["time"].timestamp(),
    }


def library_age_days(info, now):
    return (now - info["time"]) / 86400.0
