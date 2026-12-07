"""Build-time check of the virus library. Fails the build when a file is missing or stale.

Usage: dbinfo.py <library dir> <max age days>

The service reads the same headers again at start (scanlib.read_library) and refuses to
scan when the library is older than LIBRARY_MAX_AGE_DAYS, so a stale image cannot answer
`clean` even if this build check is bypassed.
"""

import json
import sys
import time

import scanlib


def main(argv):
    directory, max_age_days = argv[1], float(argv[2])
    try:
        info = scanlib.read_library(directory)
    except (OSError, ValueError) as e:
        print("virus library unreadable: %s" % e, file=sys.stderr)
        return 1
    age = scanlib.library_age_days(info, time.time())
    if age > max_age_days or age < -1:
        print("virus library is %.1f days old (limit %s)" % (age, max_age_days), file=sys.stderr)
        return 1
    shown = {k: info[k] for k in ("main", "daily", "bytecode", "date")}
    print("virus library ok: %s" % json.dumps(shown))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
