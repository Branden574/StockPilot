"""Measurements with the real image: python3 -m tests.measure (inside the test image).

For each input: the whole request (fetch, engine, walker) through the service, the
engine's and the service's resident memory, and the walker on its own (time and the
peak of the memory it allocates, from tracemalloc).
"""

import base64
import json
import os
import sys
import tempfile
import time
import tracemalloc
import zipfile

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


def walker_alone(cfg, data):
    import walker
    tracemalloc.start()
    t = time.monotonic()
    reason = walker.walk(data, cfg.walk_limits())
    secs = time.monotonic() - t
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    return reason, secs, peak / MIB


def main():
    tmp = tempfile.mkdtemp()
    store = h.Storage(tmp)
    t0 = time.time()
    proc, engine = h.start_engine()
    print("engine ready after %.1f s" % (time.time() - t0))
    cpid = clamd_pid()
    print("clamd after load (MiB):", status_of(cpid), " service:", status_of(os.getpid()))
    cfg = h.make_cfg(store, lambda host: ["127.0.0.1"], lambda a: a == "127.0.0.1", read_timeout=30.0)
    srv = h.serve(cfg, engine)
    fib = testkit.doc_plain_fib()
    ctype = ("[Content_Types].xml", b"<Types/>")
    zeros = b"\0" * (60 * MIB)
    # Each input is made when its turn comes and dropped after it, so the harness holds one at a
    # time next to the engine (the container has the service's 2 GB). Fresh random bytes in every
    # run: the engine caches clean results by content.
    inputs = [
        ("eicar.txt", lambda: testkit.eicar()),
        ("text_1MiB.pdf", lambda: testkit.pdf_with_stream(b"BT (harmless text line.) Tj ET\n" * 33000, ())),
        ("docx.docx", lambda: testkit.docx_like()),
        ("plain_64MiB.txt", lambda: base64.b64encode(os.urandom(48 * MIB))),
        ("stored_64MiB.docx", lambda: testkit.make_zip([ctype, ("blob.bin", os.urandom(64 * MIB - 400))],
                                                       zipfile.ZIP_STORED)),
        ("five_60MiB.docx", lambda: testkit.make_zip([ctype] + [("m%d.bin" % i, zeros) for i in range(5)])),
        ("one_60MiB.docx", lambda: testkit.make_zip([ctype, ("m.bin", zeros)])),
        ("a85_56MiB.pdf", lambda: testkit.pdf_with_stream(os.urandom(44 * MIB), ("ASCII85Decode",))),
        ("hex_60MiB.pdf", lambda: testkit.pdf_with_stream(os.urandom(30 * MIB), ("ASCIIHexDecode",))),
        ("lzw_4MiB.pdf", lambda: testkit.pdf_with_stream(os.urandom(5 * MIB // 2), ("LZWDecode",))),
        ("stream_64MiB.doc", lambda: testkit.ole2([("WordDocument", fib), ("Data", os.urandom(64 * MIB))])),
    ]
    only = set(sys.argv[1:])   # optional: names of the inputs to run
    for name, make in inputs:
        if only and name not in only:
            continue
        data = make()
        store.put(name, data)
        t = time.time()
        status, body, _ = h.post(srv, {"url": h.url("storage.test", name)})
        out = json.loads(body)
        wall = (time.time() - t) * 1000
        reason, wsecs, wpeak = walker_alone(cfg, data)
        print("%-17s %8d bytes  %6.0f ms  verdict=%s %s" % (
            name, len(data), wall, out["verdict"], out.get("reason") or out.get("signature") or ""))
        print("   engine %s  service %s  walker alone: %s in %.2f s, peak %.1f MiB allocated" % (
            status_of(cpid), status_of(os.getpid()), reason, wsecs, wpeak))
        sys.stdout.flush()
        store.objects.pop(name, None)
        del data
    proc.terminate()


main()
