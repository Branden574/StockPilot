# Upload scanner

A small service that checks one stored file for known malware with ClamAV and
answers `clean`, `found`, `unscannable` or `error`. It is a container (Vercel
Container Runtime, its own project with Root Directory `apps/scanner`). It is not
a Node package: the pnpm workspace, turbo and the repository lint ignore it.

The app's server calls it with a short-lived signed link to one object. The
scanner fetches the object itself, streams it to the engine and never keeps it.

## The contract

`POST /scan` with a JSON body and a signature header. `GET /healthz` is the only
other route.

```
POST /scan
X-Scan-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>
Content-Type: application/json

{ "url": "https://<storage host>/<signed object path>?<token>", "max_bytes": 52428800 }
```

The signature is `HMAC-SHA256(secret, "<t>." + <the raw request body bytes>)`
as lower case hex, with `t` the same digits as in the header. The timestamp must
be within 60 seconds of the scanner's clock, either way.

Every request that fails this check (no header, bad format, stale, wrong
signature, a body over 4 KiB, any other path or method) gets the same answer:
HTTP 404 with an empty body. Nothing says why.

`GET /healthz` answers `{"ready":true}` (200) or `{"ready":false}` (503) and
nothing else.

### Answers

Always JSON with `verdict`, `bytes` (bytes read), `ms`, `engine` (for example
`ClamAV 1.4.6`) and `db` (the virus library: `main`, `daily` and `bytecode`
versions and the `date` of the daily file).

| verdict       | extra field | meaning                                                              |
| ------------- | ----------- | -------------------------------------------------------------------- |
| `clean`       |             | scanned completely, nothing known found                              |
| `found`       | `signature` | a known signature matched                                            |
| `unscannable` | `reason`    | the file could not be fully examined; never treat this as clean      |
| `error`       | `reason`    | nothing could be decided; try again later, never treat this as clean |

`unscannable` reasons: `too_large`, `encrypted`, `archive_member_too_large`,
`too_many_members`, `archive_unreadable` and the engine's own limit hits
`limit_max_file_size`, `limit_max_scan_size`, `limit_max_recursion`,
`limit_max_files`, `limit_other`.

`error` reasons: `fetch_failed`, `fetch_status` (the storage answered something
other than 200), `redirect`, `timeout`, `engine_not_ready` (HTTP 503), `engine_error`,
`url_refused` (the link broke a fetch rule), `bad_request` (HTTP 400, body not
as described) and `busy` (HTTP 503 with `Retry-After`).

Every answer is HTTP 200 except the three noted above.

## Environment variables (set in the project, never in the repository)

| name                    | shape                                                                                                           |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| `SCAN_SECRET`           | at least 32 characters; shared with the caller. The service will not start without it.                          |
| `ALLOWED_HOSTS`         | comma separated host names, compared for equality (for example the storage host)                                |
| `ALLOWED_PATH_PREFIXES` | comma separated, each starting with `/`; the storage service's signed-object prefix, `/storage/v1/object/sign/` |
| `PORT`                  | the port to listen on (default 8080)                                                                            |

## What the fetch will and will not do

- https only; the host must equal an allowed host exactly (no suffix match, no
  user info, no port, no IP address as host, no fragment); the path must start
  with an allowed prefix and contain no dot segments.
- The host name is resolved once. Every address must be a public unicast address:
  private, loopback, link-local, multicast, unspecified, reserved, shared (100.64/10)
  and IPv4-mapped or transition-embedded IPv6 forms of those are refused. The
  connection goes to that vetted address and TLS is verified for the host name.
- No redirect is followed (a 3xx is `error` / `redirect`).
- Timeouts: 5 s to connect, 10 s per read, 90 s for the whole scan.
- The body is streamed to the engine in 64 KiB chunks and never written to disk
  by this service. It stops at `max_bytes` or at the ceiling of 64 MiB
  (`unscannable` / `too_large`).

## Limits and why

| setting                                 | value        | why                                                                                                                    |
| --------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| ceiling per object                      | 64 MiB       | the app sends nothing larger; bounds memory and time                                                                   |
| `StreamMaxLength`                       | 64M          | the same number, so the engine never cuts a stream the service accepted                                                |
| `MaxFileSize`                           | 64M          | one file or archive member; equal to the ceiling so a 64 MiB file is scanned                                           |
| `MaxScanSize`                           | 256M         | all bytes the engine may look at for one object, archives included; a 64 MiB archive of stored data counts about twice |
| `MaxRecursion`                          | 8            | archive-in-archive depth; a normal office file is 2 deep                                                               |
| `MaxFiles`                              | 1000         | members per archive; the zip check uses the same number                                                                |
| `MaxScanTime`                           | 90 s         | the engine gives up and says so, below the platform's own limit                                                        |
| `AlertExceedsMax`, `AlertEncrypted`     | yes          | a limit hit or an encrypted archive is reported (and becomes `unscannable`), not called clean                          |
| `ConcurrentDatabaseReload`, `SelfCheck` | no, 0        | the library never reloads while running (a new library is a new deployment); no second copy in memory                  |
| `MaxThreads`                            | 2            | one scan at a time plus a health check                                                                                 |
| listener                                | local socket | no TCP port                                                                                                            |

The engine and the service read the same limits: the service takes `MaxFileSize`,
`MaxFiles` and `StreamMaxLength` from `clamd.conf` when it starts.

For a zip (this includes .docx, .xlsx and .jar) the file is held in memory, up to
64 MiB, and its central directory is read before scanning. A member declaring
more than `MaxFileSize` gives `archive_member_too_large`, more than `MaxFiles`
members gives `too_many_members`, an encrypted member gives `encrypted`, and a
directory that cannot be read gives `archive_unreadable`. The scan still runs, and
a real detection wins over these answers. A file that is not a zip at the start
(for example a zip appended to another file) is left to the engine's own limits.

One scan runs at a time. A request that arrives while one is running waits (up
to three may wait, up to 30 seconds); beyond that it gets `503` / `busy`. The
caller should retry later.

## The virus library

It is downloaded once, while the image is built, with `freshclam` (ClamAV's
rules forbid curl or wget and frequent checks). The build fails when a library
file is missing or the daily file is older than 7 days. The versions and date are
written to a file the service reads at start and reports in every answer.

It is refreshed by rebuilding the image once a day. A failed build leaves the
previous deployment serving, so the caller should look at `db.date` and treat an
old date as a warning. Build with `--build-arg DB_STAMP=<anything new>` to force
a fresh download when Docker layers are cached.

## Running and testing locally

```
make test        # unit tests on the host, then the image and the integration tests in Docker
make unit        # only the unit tests (python3 -m unittest, no Docker)
```

The integration tests run in a second image (`Dockerfile.test`) built on top of
the real one. They use a local fake storage server with a throwaway certificate.
The only malicious-looking input is the standard EICAR antivirus test string,
assembled at run time from two halves; it is never written to the repository.

## What it never logs

One line per authenticated request: `scan verdict=... reason=... bytes=... ms=...`.
Never the link, its host, path or query, any header, the secret, a file name or
any content. Requests refused at the caller check are not logged.
