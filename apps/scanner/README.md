# Upload scanner

A small service that checks one stored file for known malware with ClamAV and
answers `clean`, `found`, `unscannable` or `error`. It is a container (Vercel
Container Runtime, its own project with Root Directory `apps/scanner`). It is not
a Node package: the pnpm workspace, turbo and the repository lint ignore it.

The app's server calls it with a short-lived signed link to one object. The
scanner fetches the object itself into memory, has the engine scan it, reads it
itself as well, and never keeps it.

## What `clean` means

`clean` means the engine was given every byte of the object, found nothing, and
read every part of it in full. The service does not take the engine's word for
the last part: after the engine answers, the service reads the same bytes itself
and answers `clean` only when it can show that nothing in the file was cut short,
skipped or left unread. Otherwise the answer is `unscannable` with a reason. A
detection always wins.

What the service reads itself, in time, memory and size budgets of its own:

- A zip archive (this includes .docx, .xlsx, .pptx and .jar) must be one complete,
  consistent archive that starts at the first byte and ends at the last. Its
  members must be stored or deflated; the service unpacks each one, measures its
  real size against the engine's limits, and reads what is inside, nested
  archives included, down to the engine's depth limit.
- Office 97-2003 files (and other compound files) are opened stream by stream,
  with the same size limits; a password-protected one is `encrypted`.
- PDF streams are decoded the way the engine decodes them and read the same way;
  an encrypted PDF is `encrypted`.
- Any other archive or compressed format is `unscannable` /
  `archive_format_not_supported` unless the engine finds something in it.

## The contract

`POST /scan` with a JSON body and a signature header. `GET /healthz` is the only
other route.

```text
POST /scan
X-Scan-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>
Content-Type: application/json

{ "url": "https://<storage host>/<signed object path>?<token>", "max_bytes": 52428800 }
```

The signature is `HMAC-SHA256(secret, "<t>." + <the raw request body bytes>)`
as lower case hex, with `t` the same digits as in the header. The timestamp must
be within 60 seconds of the scanner's clock, either way.

Every request that fails this check (no header, bad format, stale, wrong
signature, a body over 4 KiB, any other path or method, a request not complete
within 5 seconds) gets the same answer: HTTP 404 with an empty body, or the
connection is closed. Nothing says why.

`GET /healthz` answers `{"ready":true}` (200) or `{"ready":false}` (503) and
nothing else. It reads a flag the service refreshes every 2 seconds; it never
reaches the engine itself.

### Answers

Always JSON with `verdict`, `bytes` (bytes read), `ms`, `engine` (for example
`ClamAV 1.4.6`) and `db` (the virus library: `main`, `daily` and `bytecode`
versions, the `date` of the daily file and its `age_days`).

| verdict       | extra field | meaning                                                              |
| ------------- | ----------- | -------------------------------------------------------------------- |
| `clean`       |             | read completely, nothing known found (see above)                     |
| `found`       | `signature` | a known signature matched                                            |
| `unscannable` | `reason`    | the file could not be fully examined; never treat this as clean      |
| `error`       | `reason`    | nothing could be decided; try again later, never treat this as clean |

`unscannable` reasons:

- `too_large`: the object is over `max_bytes` or the 64 MiB ceiling.
- `encrypted`: a part needs a password.
- `archive_member_too_large`, `archive_too_large`, `too_many_members`,
  `archive_too_deep`: a part, all parts together, the number of parts, or the
  nesting is over the engine's limits, measured on the real unpacked bytes.
- `archive_unreadable`: an archive structure that is not one complete,
  consistent archive.
- `archive_format_not_supported`: a container or compression the service does
  not read itself.
- `walk_budget`: the service's own reading ran out of time or memory.
- `limit_max_file_size`, `limit_max_scan_size`, `limit_max_recursion`,
  `limit_max_files`, `limit_max_scan_time`, `limit_other`: the engine reported
  that it stopped at one of its limits.

`error` reasons: `fetch_failed`, `fetch_status` (the storage answered something
other than 200), `redirect`, `timeout`, `engine_not_ready` (HTTP 503),
`engine_error`, `library_stale` (HTTP 503: the virus library is older than
`LIBRARY_MAX_AGE_DAYS`), `url_refused` (the link broke a fetch rule),
`bad_request` (HTTP 400, body not as described) and `busy` (HTTP 503 with
`Retry-After`).

Every answer is HTTP 200 except the four noted above.

## Environment variables (set in the project, never in the repository)

| name                    | shape                                                                                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCAN_SECRET`           | shared with the caller; at least 32 printable ASCII characters with at least 10 different ones, not a placeholder. Generate it randomly. The service will not start without a good one. |
| `ALLOWED_HOSTS`         | comma separated lower-case host names, compared for equality (for example the storage host); no empty entry                                                                             |
| `ALLOWED_PATH_PREFIXES` | comma separated paths of at least two segments, each starting and ending with `/`; the storage service's signed-object prefix, `/storage/v1/object/sign/`                               |
| `LIBRARY_MAX_AGE_DAYS`  | optional, default 5: the service refuses to scan (`error` / `library_stale`) once the daily virus library is older                                                                      |
| `PORT`                  | the port to listen on (default 8080)                                                                                                                                                    |

## What the fetch will and will not do

- https only; plain printable ASCII; the host must equal an allowed host exactly
  (no suffix match, no user info, no port, no IP address as host, no fragment);
  the path must start with an allowed prefix and contain no dot or empty
  segments, no `;` parameters and no double encoding.
- The host name is resolved once. Every address must be a globally routable
  unicast address: anything the Python standard library calls non-global is
  refused, and so are the documentation, benchmarking, 6to4-relay, site-local,
  multicast, IPv4-mapped and transition-embedded forms of those. The connection
  goes to that vetted address and TLS is verified for the host name.
- No redirect is followed (a 3xx is `error` / `redirect`).
- Time: 5 s to connect, 10 s for any single read, and one deadline of 100 s for
  the whole scan (resolving, connecting, TLS, headers, body, the engine and the
  service's own reading). A connection that is still busy at the deadline is
  closed.
- The body is held in memory, up to `max_bytes` or the ceiling of 64 MiB
  (`unscannable` / `too_large`). This service never writes it to disk. The
  engine does: it writes the object, and the pieces it unpacks, to its private
  temporary directory (`/tmp/scanner`, mode 0700, owned by the service user)
  while it scans, and removes them when the scan ends. Allow about twice the
  object size there.

## Limits and why

| setting                                                                    | value        | why                                                                                                                    |
| -------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| ceiling per object                                                         | 64 MiB       | the app sends nothing larger; bounds memory and time                                                                   |
| `StreamMaxLength`                                                          | 64M          | the same number, so the engine never cuts a stream the service accepted                                                |
| `MaxFileSize`                                                              | 64M          | one file or archive member; equal to the ceiling so a 64 MiB file is scanned                                           |
| `MaxScanSize`                                                              | 256M         | all bytes the engine may look at for one object, archives included; a 64 MiB archive of stored data counts about twice |
| `MaxRecursion`                                                             | 8            | archive-in-archive depth; a normal office file is 2 deep                                                               |
| `MaxFiles`                                                                 | 1000         | parts per object                                                                                                       |
| `MaxScanTime`                                                              | 60 s         | the engine stops and says so well inside the service's 100 s deadline                                                  |
| `MaxEmbeddedPE`, `MaxHTMLNormalize`, `MaxHTMLNoTags`, `MaxScriptNormalize` | 64M          | at least the ceiling, so these never cut a file short                                                                  |
| `AlertExceedsMax`, `AlertEncrypted`                                        | yes          | a limit hit or encrypted content is reported (and becomes `unscannable`), not called clean                             |
| `ConcurrentDatabaseReload`, `SelfCheck`                                    | no, 0        | the library never reloads while running (a new library is a new deployment); no second copy in memory                  |
| `MaxThreads`                                                               | 2            | one scan at a time plus a health check                                                                                 |
| listener                                                                   | local socket | no TCP port                                                                                                            |

The engine and the service read the same limits: the service takes them from
`clamd.conf` when it starts, and refuses to start if `MaxScanTime` does not fit
well inside its own deadline.

The service's own reading has a budget of 20 seconds and 64 MiB of unpacked data
held at once; past either it answers `unscannable` / `walk_budget`.

## Load

- At most 16 connections are served at once; more are closed straight away.
  Each must deliver its whole request within 5 seconds.
- One scan runs at a time. A request that arrives while one is running waits
  (up to three may wait, up to 30 seconds); beyond that it gets `503` / `busy`.
  The caller should retry later.
- When the service gives up on a scan at its deadline, the next scan still waits
  until the engine has really finished. If the engine does not finish within its
  own time limit plus 20 seconds, the service stops so the platform replaces the
  instance.
- If the engine exits, or stops answering for 60 seconds, the service stops so
  the platform replaces the instance.

## The virus library

It is downloaded once, while the image is built, with `freshclam` (ClamAV's
rules forbid curl or wget and frequent checks). Pass the build date as
`--build-arg DB_STAMP=<YYYY-MM-DD>` so a cached copy is never reused on a new
day. The build fails when a library file is missing or the daily file is older
than 3 days. The library then belongs to root and is read-only for the service.

At start the service reads the versions and date from the library files, and
reports them, with the age in days, in every answer. Once the daily file is
older than `LIBRARY_MAX_AGE_DAYS` (default 5) the service answers every scan with
`error` / `library_stale` and `/healthz` says not ready, so an image that missed
its rebuilds can never answer `clean`.

## Deploying on Vercel

- `vercel.json` turns off deployments from Git pushes (`git.deploymentEnabled`
  false): the image is built only on purpose, through a deploy hook or the CLI.
  Its `ignoreCommand` still skips any build that is not for production.
- Deployment Protection must cover every URL of the project: scope **All
  Deployments**, method Vercel Authentication, with the calling app's project
  added under Trusted Sources (production to production). Do not create a
  Protection Bypass for Automation secret or shareable links for this project.
- The caller then sends two headers with every scan: its Vercel OIDC token in
  `x-vercel-trusted-oidc-idp-token` (from `getVercelOidcToken()` in
  `@vercel/oidc`), which gets the request past Deployment Protection, and
  `X-Scan-Signature`, which this service checks.

## Running and testing locally

```sh
make test        # unit tests on the host, then the image and the integration tests in Docker
make unit        # only the unit tests (python3 -m unittest, no Docker)
make measure     # image size, memory and timings
```

The integration tests run in a second image (`Dockerfile.test`) built on top of
the real one. They use a local fake storage server with a throwaway certificate.
The only malicious-looking input is the standard EICAR antivirus test string,
assembled at run time from two halves; it is never written to the repository.
The test image, and only the test image, adds one signature for a harmless
made-up string, so the tests can show which parts of a file the engine read.

## What it logs

One line per authenticated request: `scan verdict=... reason=... bytes=... ms=...`,
and a fixed line when it starts refusing or stops. Never the link, its host,
path or query, any header, the secret, a file name, any content or a
connection's address. Requests refused at the caller check are not logged, and a
broken connection leaves no trace.
