"""Measurements with the real image: python3 -m tests.measure (inside the test image)."""

import json
import os
import sys
import tempfile
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import harness as h  # noqa: E402
import testkit  # noqa: E402

MIB = 1024 * 1024


def status_of(pid):
    out = {}
    with open("/proc/%d/status" % pid) as f:
        for line in f:
            if line.startswith(("VmRSS", "VmHWM")):
                k, v = line.split(":")
                out[k] = int(v.split()[0]) // 1024
    return out


def clamd_pid():
    for n in os.listdir("/proc"):
        if n.isdigit():
            try:
                if open("/proc/%s/cmdline" % n, "rb").read().split(b"\0")[0].endswith(b"clamd"):
                    return int(n)
            except OSError:
                pass


def main():
    tmp = tempfile.mkdtemp()
    store = h.Storage(tmp)
    t0 = time.time()
    proc, engine = h.start_engine()
    print("engine ready after %.1f s" % (time.time() - t0))
    cpid = clamd_pid()
    print("clamd after load (MiB):", status_of(cpid), " python:", status_of(os.getpid()))
    cfg = h.make_cfg(store, lambda host: ["127.0.0.1"], lambda a: a == "127.0.0.1")
    cfg.read_timeout = 30
    srv = h.serve(cfg, engine)
    store.put("one.bin", b"%PDF-1.4\n" + b"harmless text line. " * 52000)
    store.put("twenty.bin", os.urandom(20 * MIB))
    store.put("eicar.txt", testkit.eicar())
    store.put("zip64.zip", testkit.stored_zip_of_size(64 * MIB))
    store.put("plain64.bin", os.urandom(64 * MIB))
    store.put("docx.docx", testkit.docx_like())
    for name in ("eicar.txt", "one.bin", "one.bin", "twenty.bin", "twenty.bin", "docx.docx", "plain64.bin", "zip64.zip"):
        t = time.time()
        status, data, _ = h.post(srv, {"url": h.url("storage.test", name)})
        out = json.loads(data)
        print("%-12s %5.0f ms wall  verdict=%s sig=%s reason=%s bytes=%d engine_ms=%d" % (
            name, (time.time() - t) * 1000, out["verdict"], out.get("signature"), out.get("reason"), out["bytes"], out["ms"]))
        print("   clamd", status_of(cpid), "python", status_of(os.getpid()))
    proc.terminate()


main()
