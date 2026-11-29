"""Build-time check of the virus library. Fails the build when it is missing or stale.

Usage: dbinfo.py <library dir> <max age days> <output json>
"""

import json
import os
import sys
from datetime import datetime, timezone

import scanlib


def find(directory, name):
    for ext in ("cvd", "cld"):
        p = os.path.join(directory, "%s.%s" % (name, ext))
        if os.path.isfile(p) and os.path.getsize(p) > 512:
            return p
    return None


def main(argv):
    directory, max_age_days, out = argv[1], float(argv[2]), argv[3]
    info = {}
    for name in ("main", "daily", "bytecode"):
        path = find(directory, name)
        if path is None:
            print("virus library file missing: %s" % name, file=sys.stderr)
            return 1
        with open(path, "rb") as f:
            info[name] = scanlib.parse_cvd_header(f.read(512))
    age = (datetime.now(timezone.utc) - info["daily"]["time"]).total_seconds() / 86400
    if age > max_age_days or age < -1:
        print("virus library is %.1f days old (limit %s)" % (age, max_age_days), file=sys.stderr)
        return 1
    result = {
        "main": info["main"]["version"],
        "daily": info["daily"]["version"],
        "bytecode": info["bytecode"]["version"],
        "date": info["daily"]["time"].strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    with open(out, "w") as f:
        json.dump(result, f)
    print("virus library ok: %s" % json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
