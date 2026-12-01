# Upload scanner

A small service that checks one stored file for known malware with ClamAV and
answers `clean`, `found`, `unscannable` or `error`. It is a container (Vercel
Container Runtime, its own project with Root Directory `apps/scanner`). It is not
a Node package: the pnpm workspace, turbo and the repository lint ignore it.

The app's server calls it with a short-lived signed link to one object. The
scanner fetches the object itself into memory, has the engine scan it, reads it
itself as well, and never keeps it.

`clean` means: no known signature matched, in one of the listed file types, in a
file this service's readers accounted for in full, with the engine version named
in the answer. It is not a statement that a file is safe. A file made on purpose
to avoid detection can pass any signature scanner; the application's own file
checks and its holding of refused files are separate protections.

## What the answers mean

- `found`: the engine matched a malware signature in the file. A heuristic alert
  of the engine is not a signature and is never `found` (see below).
- `clean`: all three hold. The engine read the file and answered that it found
  nothing, with no alert of any kind. The file is one of the types on the list
  below. And the service's own strict reader for that type accounted for the
  whole file and for every part inside it.
- `unscannable`: anything else that is not an error, with a reason. When in
  doubt, the answer is `unscannable`.

A signature scanner finds **known** malware. It cannot find malware nobody has a
signature for yet, and a file built on purpose to get past a signature scanner
can do so. `clean` means "no known malware was found in a file the service read
in full", not "safe".

Some ordinary files cannot be fully scanned and are answered `unscannable`,
never `clean`: for example older Office files (.doc, .xls, .ppt) with embedded
objects, Office files with macros, password-protected files, and some PDFs with
forms or scripts. Web pages, SVG images and other markup are not plain text and
are answered `type_not_supported`, and so are text files that contain anything
written like a tag in angle brackets (a `<name>` placeholder, an e-mail address in
angle brackets) and UTF-16 text (such as Excel's "Unicode Text" export): they are
not scanned as plain text.

### The types on the list

- Images: JPEG, PNG, GIF, WebP, and HEIC, HEIF and AVIF.
- Video in the ISO base media format: MP4, MOV, M4V.
- PDF.
- Office Open XML: .docx, .xlsx, .pptx, their templates and macro-enabled forms.
- Office 97-2003 compound files: .doc, .xls, .ppt.
- Plain text and CSV (UTF-8, ASCII or another 8-bit encoding) without markup: an
  HTML, XHTML, SVG or other XML file is not plain text.

Everything else is `unscannable` / `type_not_supported` unless the engine finds
a signature in it: archives (a bare .zip included), executables, disk images, scripts, RTF,
OpenDocument, TIFF, BMP and the rest. The same list applies to every part inside
a file (an embedded object, a package part, a PDF attachment), except that parts
of a document may also be data the document format itself defines.

### What the service reads itself

Each reader is part of the service (Python standard library only), works within
time and memory budgets of its own, and refuses whatever it cannot account for:

- Images: the structure must run from the first byte to the image's own end;
  after it, at most 4 KiB of zero padding, or a phone trailer whose documented
  layout accounts for every byte to the end of the file (a motion photo's video
  named by the image's own metadata, or a Samsung trailer), each piece read by
  its own reader. Metadata (comments, profiles, text and private chunks, every
  JPEG segment and GIF extension) is limited to 8 MiB per image.
- ISO media: the box tree must account for the whole file, and the offsets it
  gives must point inside the file. A file whose start looks like a web page is
  refused.
- Office Open XML: one complete, consistent zip package in which every byte
  belongs to a header, a part's data, the directory or the end record, with no
  gap, no comment, extra header fields only of the kinds package writers use and
  in their exact layout, part names of URI characters, and stored or deflated
  parts. Every part is unpacked, its real size checked against the engine's
  limits, and read as a file of its own: embedded documents, objects and
  packages are walked too.
- Office 97-2003: every sector of the compound file must belong to exactly one
  stream or table or be free, every byte outside those structures (free
  sectors, the rest of a stream's last sector, unused directory entries) must be
  zero, the header and directory must be consistent, and every stream (and every
  embedded object or package) is read.
- Office files of either kind with macros are `unscannable` / `macros`: a VBA
  project, an Excel 4.0 macro sheet or a dialog sheet, found by part name,
  content type, relationship type or content. A password-protected one is
  `encrypted`.
- PDF: the whole file is read by a tokenizer into its objects. Every stream the
  engine decodes is decoded too, by strict decoders that refuse malformed or
  ambiguous data, and the decoded bytes are read as a part of their own.
  Picture data used only as a picture (drawn by a page, a mask, a thumbnail)
  is accepted as picture data; any other stream that is not decoded is refused.
  Attachments are read as files of their own. Constructs that the engine and a
  PDF reader may read differently are refused with one of the `pdf_*` reasons
  below.
- Text: no NUL or other control bytes, and no markup (any tag, comment or
  declaration makes a file of its own `type_not_supported`, an attachment or
  embedded file included). Mail messages, encoded attachments and PDF objects
  outside a PDF are refused. Inside other files, where the document format
  defines its own markup, PDF objects are refused, and so is markup with a
  `data:` address where an address is read (an attribute value, a relationship
  target, a style `url()`), character references included; the word in a
  document's text ("Data:") is not an address. The same two rules hold for
  every byte of an image, a media file or a PDF (PDF objects aside in a PDF),
  metadata and media data included.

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

| verdict       | extra field              | meaning                                                              |
| ------------- | ------------------------ | -------------------------------------------------------------------- |
| `clean`       |                          | see "What the answers mean"                                          |
| `found`       | `signature`              | a known malware signature matched                                    |
| `unscannable` | `reason` (`heuristic`)   | the file could not be fully examined; never treat this as clean      |
| `error`       | `reason`                 | nothing could be decided; try again later, never treat this as clean |

`unscannable` reasons:

- `type_not_supported`: the file, or a part inside it, is not a type on the list.
- `too_large`: the object is over `max_bytes` or the 64 MiB ceiling.
- `encrypted`: a part needs a password.
- `engine_heuristic`: the engine raised a heuristic alert (not a signature);
  its name is in `heuristic`.
- `macros`: an Office document with macros (a VBA project, an Excel 4.0 macro
  sheet or a dialog sheet).
- `archive_member_too_large`, `archive_too_large`, `too_many_members`,
  `archive_too_deep`: a part, all parts together, the number of parts, or the
  nesting is over the engine's limits, measured on the real unpacked bytes.
- `archive_unreadable`, `archive_format_not_supported`: a package or compound
  file that is not one complete, consistent structure, or a form of it the
  service does not read itself.
- `trailing_data`, `image_unreadable`, `media_unreadable`, `metadata_too_large`:
  bytes after the end of an image or document, an image or media file whose
  structure does not read to its end, or more metadata than the bound.
- `embedded_object`, `embedded_data_uri`: a container the engine would unpack
  from inside another part, or markup with a `data:` address where one is read.
- `engine_partial_read`: a part the engine would read only in part.
- `pdf_structure`, `pdf_length_mismatch`, `pdf_filter_ambiguous`,
  `pdf_filter_not_supported`, `pdf_filter_error`, `pdf_stream_not_read`,
  `pdf_javascript`, `pdf_xfa`, `pdf_too_many_objects`: a PDF the service cannot
  show the engine read the way a PDF reader reads it.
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

The service's own reading has a budget of 20 seconds and of the engine's
per-file limit plus 8 MiB of unpacked data held at once; past either it answers
`unscannable` / `walk_budget`.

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
- The daily rebuild is started by the web app's daily job
  (`/api/cron/ssl-check`), which calls this project's deploy hook with
  `buildCache=false` so nothing of the last build is reused. The hook's address
  is a setting on the web project (`SCANNER_LIBRARY_REFRESH_HOOK_URL`) and a
  secret, since anyone who has it can start a build. Pushes to main do not build
  the scanner.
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
