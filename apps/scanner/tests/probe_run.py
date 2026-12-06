"""Run probe families through the engine and the service's own reader, exactly as a scan combines
them (the engine first; the reader only when the engine finds nothing), minus the fetch, and
compare every answer with a recorded baseline. Runs inside the test image.

    python3 /app/tests/probe_run.py PROBES_DIR                    # compare with PROBES_DIR/baseline.jsonl
    python3 /app/tests/probe_run.py PROBES_DIR --write-baseline   # print a new baseline instead

PROBES_DIR (kept outside the repository) holds families.txt, one module name per line; each module
defines cases(), a list of (group, name, note, build) where build() returns the file's bytes.

The run fails when a case answers `clean` and its baseline answer is not `clean` (or it has none),
when a case the baseline records as `found` is no longer found, when a case cannot be built or
answers `error`, or when the reader raises anything other than a refusal. Every other change is
listed. One JSON line per case on stdout, a summary last; exit status 1 on any failure.
"""
import importlib
import json
import os
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "app"))

import harness as h  # noqa: E402
import scanlib as sl  # noqa: E402
import server  # noqa: E402
import walker  # noqa: E402


def families(probes):
    with open(os.path.join(probes, "families.txt")) as f:
        return [line.strip() for line in f if line.strip() and not line.startswith("#")]


def verdict_of(engine, limits, data):
    try:
        reply = engine.instream(data, time.monotonic() + 100)
    except Exception as e:
        reply = "EXC " + type(e).__name__
    v = sl.map_clamd_reply(reply) if not reply.startswith("EXC") else sl.Verdict("error", None, "engine_error")
    if v.verdict != "clean":
        return v.verdict + "/" + (v.signature or v.reason or "")
    try:
        alone = walker.walk(data, limits, strict_errors=True)
    except Exception as e:
        return "crash/" + type(e).__name__
    return "unscannable/" + alone if alone else "clean"


def main():
    probes = sys.argv[1]
    write = "--write-baseline" in sys.argv[2:]
    sys.path.insert(0, probes)
    baseline = {}
    if not write:
        with open(os.path.join(probes, "baseline.jsonl")) as f:
            for line in f:
                r = json.loads(line)
                baseline[r["id"]] = r["final"]
    cfg = server.Config(secret=b"x" * 40, allowed_hosts=frozenset(), prefixes=())
    server.load_derived(cfg)
    limits = cfg.walk_limits()
    proc, engine = h.start_engine()
    failures, changes, seen = [], [], set()
    try:
        for module in families(probes):
            for group, name, _note, build in importlib.import_module(module).cases():
                cid = "%s:%s/%s" % (module, group, name)
                seen.add(cid)
                try:
                    data = build()
                except Exception:
                    failures.append({"id": cid, "why": "build", "detail": traceback.format_exc()[-300:]})
                    continue
                final = verdict_of(engine, limits, data)
                if proc.poll() is not None:
                    failures.append({"id": cid, "why": "engine stopped"})
                    proc, engine = h.start_engine()
                print(json.dumps({"id": cid, "final": final, "bytes": len(data)}), flush=True)
                if write:
                    continue
                was = baseline.get(cid)
                if final.split("/")[0] in ("error", "crash"):
                    failures.append({"id": cid, "why": "error", "now": final})
                elif final == "clean" and was != "clean":
                    failures.append({"id": cid, "why": "newly clean", "was": was})
                elif was is not None and was.startswith("found/") and not final.startswith("found/"):
                    failures.append({"id": cid, "why": "no longer found", "was": was, "now": final})
                elif was != final:
                    changes.append({"id": cid, "was": was, "now": final})
    finally:
        proc.terminate()
    missing = sorted(set(baseline) - seen)
    summary = {"summary": True, "cases": len(seen), "failures": failures, "changes": changes,
               "baseline_cases_not_run": missing[:50], "baseline_cases_not_run_count": len(missing)}
    print(json.dumps(summary), flush=True)
    sys.exit(1 if failures or missing else 0)


if __name__ == "__main__":
    main()
