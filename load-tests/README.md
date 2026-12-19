# StockPilot load tests

k6 load tests for capacity planning and before/after comparisons. They run
against a **local** production build of the app and a **local** Supabase stack,
signed in as real roles, doing real inventory and order work. They are not a CI
gate.

---

## Hard rules

1. **This machine only.** Every scenario and every tool refuses an address that
   is not `127.0.0.1` or `[::1]` (`k6/lib/safety.js`), before the first
   request, and the name `localhost` too. There is no default address anywhere
   and no override. A preview deploy or the production site cannot be a
   target. k6 never follows a redirect, and the Node tools refuse one.
   A literal address is not enough on its own: with Node's environment proxy
   on (`NODE_USE_ENV_PROXY=1` or `--use-env-proxy`, and `HTTP_PROXY` set),
   Node's fetch sends even `127.0.0.1` and `[::1]` to the proxy, with the
   service key. So every tool refuses to run with the proxy on
   (`k6/tools/local.mjs`), no child process gets a proxy setting or
   `NODE_OPTIONS`, and the app env file writes them all empty.
2. **The app under test reaches nothing outside this machine.**
   - `run-scale.mjs` starts the app itself, from this worktree, as
     `node --require k6/tools/outbound-guard.cjs next start`, with an
     environment made only of the app env file plus `PATH` and `HOME`. It
     refuses a port that is already taken and stops the app at the end.
   - The outbound guard refuses every connection the server tries to make to
     anything but this machine (every TCP and TLS socket, and `fetch`) and logs
     it. Any refusal fails the run, whenever it happens: in a step (the ladder
     stops at once), while seeding, between steps, after the last step, or
     while the server shuts down (late work it finishes after answering, such
     as email or push). Each one is listed with its phase in the report and in
     `outbound-refusals.json`. **This is what stops services that need
     no key**: Expo push, Google Books and UPCitemdb lookups, the PostHog
     ingest proxy, and integrations whose credentials are stored in the
     database. Empty keys alone do not stop those.
   - The app env file written by `local-env.mjs` also sets every
     outside-service key the app reads (email, AI, book lookups, payments,
     analytics, maps, accounting, push, error webhooks, hosting) to empty, so
     none can come from a checkout file (`k6/tools/app-env.mjs`).
   - Every scenario runs through `run-scale.mjs` (`--scenario`, or
     `--all-scenarios` for `run-all.sh`'s list). `run-all.sh` refuses to run
     unless the runner started it: no scenario runs against an app started by
     hand.
   - Build only in a worktree with **no `apps/web/.env*` file** (Next.js reads
     those, and a checkout's file may hold real keys); `run-scale.mjs` refuses
     a checkout that has one, and an app whose Content-Security-Policy names a
     Supabase address other than the local stack.
   - Not covered: connections the database itself makes (`pg_net`, used by
     the push trigger). The synthetic accounts have no push tokens.
3. **Keys stay in the environment.** The env files live outside the repository
   (mode 600) and are loaded without printing. The service key is read only by
   the seeder and inside k6 `setup()`; it is never logged, tagged or written to
   a summary. The k6 summary drops `setup_data`, which holds the session tokens.
4. **Made-up data only.** The seeder makes a throwaway organization
   (`loadtest-<id>`, named `Load Test Org <id>`) with
   `loadtest+...@example.com` accounts; teardown removes all of it and fails if
   a row is left.
5. **A run fails loudly.** A redirect to sign-in, a 401, an authenticator
   demand, another warehouse's item seen by one-warehouse staff, a viewer write
   that is not refused, or a resend that does not replay stops or fails the run,
   as does a correctness check on the data afterwards. Slowness fails the p95
   targets, and a run that could not deliver its offered load (dropped
   iterations) fails too.

`apps/web/src/test/load-tests-safety.guard.test.ts` checks rules 1 and 2 and
the session cookie on every CI run.

---

## Set up once

You need Docker, the Supabase CLI (the version CI pins), k6 (`brew install k6`)
and Node 22.

Use a worktree with no `apps/web/.env*` file (`ls -a apps/web` shows none
but `.env.example`).

```bash
STACK=~/Developer/stockpilot-work/loadtest-stack     # any folder OUTSIDE the repo

# 1. A separate local Supabase stack (own project id and ports 58420-58424).
node load-tests/k6/tools/prepare-stack.mjs --dir "$STACK" --project-id spload --port-base 58420
supabase start --workdir "$STACK" -x studio,imgproxy,edge-runtime,logflare,vector,supavisor,postgres-meta,mailpit

# 2. The env files, written from the stack's status without printing a value.
supabase status -o env --workdir "$STACK" | \
  node load-tests/k6/tools/local-env.mjs --app-env "$STACK/app.env" --loadtest-env "$STACK/loadtest.env" --port 3600

# 3. Build the app against that stack (production build). run-scale.mjs starts it.
( cd apps/web && set -a && . "$STACK/app.env" && set +a && pnpm build )
```

`local-env.mjs` pins `NEXT_PUBLIC_LIQUID_GLASS` (it is built into the pages
measured): `opt-in` by default, the web app's released setting on 2026-11-11;
`--liquid-glass off|opt-in|default` changes it. Build with the same file the
runner is given; the report states the value.

`prepare-stack.mjs` copies `supabase/` (never its `.temp` or `.branches`
folders, where a linked checkout keeps the link, and it checks the copy holds no
link) and changes only the copy's `config.toml`: its own project id and ports, studio and edge functions off, and
GoTrue's rate limits raised (one machine mints hundreds of sessions in
`setup()`; the default allows 30 sign-ins per 5 minutes). Rebuild the app
whenever the code under test changes; restart the stack (`supabase stop
--workdir "$STACK"`, then start) to begin from an empty database.

---

## Run a scale point

```bash
node --env-file="$STACK/loadtest.env" load-tests/k6/run-scale.mjs --app-env "$STACK/app.env" \
  --items 10001 --users-per-role 40 \
  --ladder 25,50,100,250 --duration 5m --warmup 60s \
  --label "main abc1234" --out load-tests/results/main-10k
```

One command: start the app (port taken: refused), seed, warm up, run each step
of the ladder, check the data after each step, write `report.md` and
`report.json` in `--out`, tear down, stop the app. The app's log is
`server.log` and the guard's refusals `outbound-refused.log` in `--out`.

| Option | Default | Meaning |
|---|---|---|
| `--app-env` | | The app env file `local-env.mjs` wrote (required) |
| `--all-scenarios` | | Run `run-all.sh`'s scenarios one after another (the first `--ladder` value as actors) instead of a ladder, then one data check over all of them |
| `--items` | 1000 | Items to seed: 1,000 / 10,001 / 50,000 are the scale points |
| `--users-per-role` | 20 | Accounts per role; 40-50 for the 250 step so per-person limits are not the bottleneck |
| `--ladder` | 25,50,100,250 | Concurrent people per step |
| `--duration` | 3m | Steady time per step (at most 50m: sessions last an hour) |
| `--warmup` | 30s | One run at the first step before the ladder, not reported (`0` skips it) |
| `--manifest` | | Reuse an organization seeded earlier (no seeding, no teardown) |
| `--keep` | | Keep the seeded organization at the end |
| `--continue-on-fail` | | Run the next step even when a p95 target failed (a sign-in, scope or correctness failure always stops the ladder) |
| `--scenario` | `scenarios/10-roles-workload.js` | Another scenario built on `lib/workload.js` (only a `.js` file in `k6/scenarios/`) |

Other knobs, as environment variables: `LOADTEST_P95_SSR_MS` (1500),
`LOADTEST_P95_API_READ_MS` (800), `LOADTEST_P95_WRITE_MS` (2000),
`LOADTEST_MIX` (role shares as JSON, e.g. `{"staff":0.6,"viewer":0.4}`),
`LOADTEST_SESSIONS_PER_ROLE` (50), `LOADTEST_REPLAY_SHARE` (0.1),
`LOADTEST_MAX_DROPPED_PCT` (1: the share of planned iterations a step may drop).

For a before/after comparison, run the same command on both builds against
freshly started stacks and compare the two `report.md` files.

### Seed and tear down by hand

```bash
node --env-file="$STACK/loadtest.env" load-tests/k6/tools/seed.mjs --items 1000 --users-per-role 20 --out /tmp/lt/manifest.json
node --env-file="$STACK/loadtest.env" load-tests/k6/tools/teardown.mjs --manifest /tmp/lt/manifest.json
node --env-file="$STACK/loadtest.env" load-tests/k6/tools/teardown.mjs --all         # lists what it would delete
node --env-file="$STACK/loadtest.env" load-tests/k6/tools/teardown.mjs --all --yes   # deletes it
```

`--all` finds only what the seeder makes: organizations whose slug is
`loadtest-<4-16 letters or digits>` and whose name is `Load Test Org <the same
id>`, and `loadtest+<id>-<role>-<n>@example.com` accounts in no other
organization. `--manifest` deletes one seeded organization, its accounts and
only those accounts' rate-limit rows. Both refuse a database that is not on this
machine.

What the seeder makes: one organization (enterprise plan, every module on,
authenticator policy optional), accounts for owner, admin, manager, staff,
viewer and staff limited to the first warehouse, two warehouses (70% of items
in the first), 12 categories, 3 suppliers, N items with stock (the item insert
trigger `tg_seed_initial_level` creates each holding in the warehouse's
Unplaced location; an `initial` stock movement is written beside it, as the
app's create does), 8 open purchase orders x 25 lines of 1,000,000 units, then
`ANALYZE`. Writes go in transactions of at most ~36k rows (12k items, their
holdings and their opening movements). The manifest lists the accounts and the
id pools the workload draws from; it holds no keys or tokens.

---

## The workload (`k6/scenarios/10-roles-workload.js`)

Each role is a k6 scenario with a **constant arrival rate** (an open model: the
offered load is the same however slow the build is). One iteration is one
action by one signed-in person, then that person's think time: **3-8 s on the
web, 1-3 s on the phone**. The rate for `A` concurrent people is `A / (mean
think + mean answer)` per role, so "100 actors" means about 100 people working
at human speed. Default shares: staff 45%, viewer 20%, manager 15%, one-warehouse
staff 10%, admin 8%, owner 2%.

| Action | Surface | Kind | Request |
|---|---|---|---|
| dashboard_home | web | ssr | `GET /dashboard` |
| items_list | web | ssr | `GET /dashboard/inventory` pages 1-5, with status, low stock, sort or search |
| low_stock | web | ssr | `GET /dashboard/inventory?stock=low` |
| item_detail | web | ssr | `GET /dashboard/inventory/[id]` (must show the item's SKU) |
| web_search | web | api_read | `GET /api/search?q=` with the session cookie |
| orders_new | web | ssr | `GET /dashboard/orders/new` |
| phone_permissions | phone | api_read | `GET /api/v1/me/permissions` |
| phone_storefront | phone | api_read | `GET /api/v1/orders/storefront` |
| phone_catalog | phone | api_read | `GET /api/v1/orders/catalog?warehouseId=` |
| phone_lookup | phone | api_read | `GET /api/v1/items/lookup?code=` (barcode or SKU; must find the item) |
| phone_history | phone | api_read | `GET /api/v1/items/[id]/history?limit=50` |
| place_order | phone | write | `POST /api/v1/orders` (201); 10% resent with the same key must replay (200, same order) |
| adjust_pair | phone | write | `POST /api/v1/items/[id]/adjust` +1 then -1 |
| receive_line | phone | write | `POST /api/v1/po/[id]/receive-line` qty 1 (manager and above); 10% resent must answer the same receipt |
| viewer_write_denied | phone | write_refused | a viewer's adjust must be refused with 403 |
| scope_probe | web/phone | probe | one-warehouse staff search, scan, open and list the other warehouse's items and must see none |

Every request is tagged `kind`, `role` and `action`. The p95 targets hold the
timed kinds: `ssr`, `api_read` and `write` (a write that changes data). The
resends (`write_replay`, answered from the stored result), the viewer's refused
writes (`write_refused`) and the scope probes (`probe`) are reported apart, so
a fast refusal does not flatter the write numbers. Pages are sent with the
session cookie and `redirects: 0`; `/api/v1` with the bearer token, as the
phone sends them.

### Sessions

In `setup()` (`k6/lib/auth.js`), for each seeded account: the local GoTrue
password sign-in, `POST /auth/v1/token?grant_type=password` with the anon key,
the way the app's own sign-in does it. Each seeded account's password is derived
from the local stack's service key and its email (HMAC-SHA256, made up, never a
real person's): the seeder sets it and `setup()` derives it again, so no
password is stored anywhere. The answer must name the expected account. The
access token is the bearer; the same session encoded the way the installed `@supabase/ssr` stores it
is the cookie (`k6/lib/cookie.js`: name `sb-<host's first label>-auth-token`,
value `base64-` + base64url of the session JSON, split into `.0`, `.1`, ...
past 3180 characters). `setup()` then checks every account's
`/api/v1/me/permissions` answers its role, that a gated read (`/api/search`)
does not answer `mfa_required` (the permissions route answers even when an
authenticator is owed), and that one page per role opens with the cookie (200,
not a redirect).
Each VU keeps one session for the whole run.

### What fails a run

| Threshold | Fails when |
|---|---|
| `checks` | under 99% of checks pass |
| `auth_ok` (abort) | any answer is a 401, a redirect to sign-in or an authenticator demand |
| `signin_redirects`, `mfa_required` (abort) | any |
| `scope_violations` (abort) | one-warehouse staff see any other-warehouse item |
| `viewer_write_allowed` (abort) | a viewer write is not refused |
| `replay_mismatch` | a resend with the same key does not replay |
| `http_req_failed` | 1% or more of answers are not the expected status (2xx, or the 403/404 a probe expects; a 3xx counts as failed) |
| `http_req_duration{kind:ssr / api_read / write}` | p95 over 1500 / 800 / 2000 ms (configurable) |
| `dropped_iterations` | more than `LOADTEST_MAX_DROPPED_PCT` (1%) of the planned iterations could not start on time: the step did not deliver the load it reports |
| outbound guard (runner) | the app tried to connect to anything off this machine (stops the ladder) |

After each step `tools/check-correctness.mjs` checks the data: on hand equals
the sum of holdings (items touched, and every item), no negative holding or on
hand, orders created equal the 201 answers with one order per submission key,
receipts equal the receive answers with no key used twice and one line and one
movement each, purchase order received quantities equal their receipt lines,
and adjust movements equal the adjust answers with a net change of up minus
down. Adjusts are checked exactly, by token: each adjust's reason carries a
token of its own, k6 logs every token sent and the status of every one
answered (`k6-console.log` in the step folder), and every movement must carry
a token the run sent, no token may appear twice, every adjust answered 200
must have exactly one movement with the change it asked for, and one answered
with an error none. The runner first waits for the database to go quiet (no request from the
app still running). A write the end of the step cut off (sent, never answered:
k6 stops requests still in flight when `gracefulStop` runs out) may or may not
have been committed; the check allows each such write either way and the
report shows how many there were (`unanswered writes`).

### The report

Per step: offered arrivals per role, planned and dropped iterations,
requests, throughput (workload requests over the configured step time; the
sign-ins in `setup()` and the graceful stop are left out), failures, checks,
unanswered writes,
p50/p95/p99 by kind, by kind and role and by action, response size, database
statements per request and the 15 costliest statements (pg_stat_statements
before and after, by database role, top-level statements only), connection
counts before, after and the sampled peak, and the correctness result.

## The cadence workload (`k6/scenarios/11-cadence-workload.js`, `12-burst-workload.js`)

**Read this first: November's "actors" are not "people doing one action every 30
seconds".** An actor in scenario 10 thinks 3-8 s (web) or 1-3 s (phone) between
actions, so one actor makes about 0.26 requests a second, roughly one action
every 4 s. "100 actors" is therefore about 25 actions a second, which is the
load of far more than 100 people who each act every 30 s (500 of those make
about 17 actions a second). Scenarios 11 and 12 model the second thing: `A`
accounts, each doing exactly one action every `cadence` seconds, so the offered
rate is `A x 60 / cadence` actions a minute. The numbers of the two modes must
not be compared.

How it works:

- One constant-arrival-rate scenario. The account of each iteration comes from a
  seeded shuffled round robin (`lib/cadence.js`): in every round of `A` iterations
  each account acts once, in a seeded random order, so the report can show how
  many actions each account made (a per-account histogram).
- Stock writes are a share of the **actions** (default 10%, `LOADTEST_STOCK_WRITE_SHARE`):
  adjust (`adjust_one`), receive (`receive_line`) and pick completion (`pick_line`, which
  records the line and then completes the order, where the stock moves). Orders placed and
  cycle counts are counted apart. Writes spread over the warehouses (`LOADTEST_HOT_WAREHOUSE_SHARE`
  skews them to one hot warehouse; `LOADTEST_HOT_ITEM_SHARE` sends a share to one hot item).
- Seven personas: the six of November plus a viewer limited to one warehouse. The default
  head-count for 500 accounts is 5 owners, 25 admins, 60 managers, 120 staff, 160 one-warehouse
  staff, 80 viewers and 50 one-warehouse viewers over 4 warehouses (`--headcount` overrides).
- New actions: `pick_line`, `cycle_count_line` (records a count line; managers and above also post
  the count). Two background scenarios, not actions: `mobile_sync` (a first full snapshot, then
  "since" pulls) and `version_poll`.
- Scenario 12 is the burst: the same workload at a 10 s cadence with a 40% stock-write share and
  one hot warehouse. Run it as the step named `burst`, after the steady step and followed by a
  recovery step at the steady cadence to compare.
- Every stock-writing action has an exact check in `tools/check-correctness.mjs` per warehouse
  (adjust net, receipts by key, pick draw by order, count variance by count), and the stock
  on record of every item must equal the sum of its movements.

Run it with `--steps` instead of `--ladder`, and seed the cadence layout with `--accounts`:

```
node load-tests/k6/run-scale.mjs --accounts 50 --items 1000 --warehouses 4 \
  --steps "steady=30s:5m,fast=10s:2m" --warmup 30s
```

Seeder options for this layout: `--accounts N`, `--headcount 5,25,60,120,160,80,50`, `--pick-orders-per-account S`,
`--count-slots S` (both set by the runner from the steps), `--movements-per-item N` (history rows per
item, default 1) and `--photos N` (item image metadata rows only, no files). `tools/explain.mjs --manifest`
runs EXPLAIN (ANALYZE) of the screens' reads as one account of each persona (rolled back; nothing is
written). November's defaults, scenarios and seeder output are unchanged when none of these options is set.

What a laptop run can and cannot say: it measures this machine's database, app server and k6 sharing
one set of cores and memory. It judges the brief's goals (reads p95 under 500 ms, stock commands p95
under 1 s, screens under 2 s, failures under 0.1%) for this machine only. The server actions the web
screens call are not driven by k6 and stay unmeasured.

---

## Single-purpose scenarios

Every one runs through `run-scale.mjs --scenario`, which starts the app under
the outbound guard with the clean app env, seeds the organization the
scenario reads (`LOADTEST_MANIFEST`), checks the data and tears down. There is
no `k6 run` against an app started by hand: 06 places orders, and a
hand-started app could send their email. 01, 02, 99 and 99b set their own
stages, so give them `--ladder 1`.

| # | File | What it does | Auth |
|---|------|--------------|------|
| 01 | `01-anon-marketing.js` | `/` and `/pricing` | none |
| 02 | `02-signin.js` | local Supabase `/auth/v1/token` password grant for the first seeded staff account (`setup()` derives its password) | n/a |
| 03 | `03-inventory-list.js` | items list pages, filters, low stock (staff, managers) | cookie |
| 04 | `04-search-palette.js` | `/api/search` spread over every staff, viewer and manager account | cookie |
| 05 | `05-item-detail.js` | item pages | cookie |
| 06 | `06-inventory-write.js` | adjust pairs, receive lines, place orders | bearer |
| 07 | `07-procedure-list.js` | `/dashboard/procedures` | cookie |
| 10 | `10-roles-workload.js` | the full signed-in workload above | both |
| 99 | `99-capacity-anon.js` | signed-out stair-step to 500 VUs | none |
| 99b | `99b-sustained-250.js` | 250 signed-out VUs for 2 minutes | none |

```bash
node --env-file="$STACK/loadtest.env" load-tests/k6/run-scale.mjs --app-env "$STACK/app.env" \
  --scenario scenarios/03-inventory-list.js --ladder 25 --duration 2m --warmup 0
node --env-file="$STACK/loadtest.env" load-tests/k6/run-scale.mjs --app-env "$STACK/app.env" \
  --scenario scenarios/99b-sustained-250.js --ladder 1 --warmup 0
node --env-file="$STACK/loadtest.env" load-tests/k6/run-scale.mjs --app-env "$STACK/app.env" \
  --all-scenarios --ladder 10 --duration 1m   # run-all.sh's list (01, 03-07) in a row, then one data check
```

Run them against a stack you can throw away: 06 writes.

---

## Capacity table

Measured with `run-scale.mjs` on a local production build and local stack
(one machine: the app, the database and k6 share its CPU, so these are
comparisons between builds, not production capacity). Fill in from
`report.md`; leave a cell empty until a run measured it. The 1,000 item rows
are the suite's proof runs (10 accounts per role, 2 minutes per step, after a
30 s warm-up, on an Apple silicon laptop that was also running the stack and
k6). The first two rows ran on a build without `NEXT_PUBLIC_LIQUID_GLASS`
(read as `off`) and a server started by hand; the next two on a build pinned to
`opt-in`, served by `run-scale.mjs` under the outbound guard, on a freshly
started stack; their p95 times are higher. A later 5-actor run of that same
`opt-in` build (row 5) measured times close to the first rows, so the flag is
not the likely cause; what made the difference was not measured. The 25 row is from an earlier version of the runner: its
requests/s counted the `setup()` sign-ins in the step time, and its write p95
included the viewer's refused writes and the resends.

| Scale point | Actors | Requests/s | Dropped | ssr p95 ms | api_read p95 ms | write p95 ms | Failed | Correctness | Liquid Glass | Build | Date |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1,000 items | 5 | 1.3 | 0 / 144 | 280 | 209 | 224 | 0.00% | pass | unset (off) | main d565102a7 | 2026-11-17 |
| 1,000 items | 10 | 2.8 | 0 / 296 | 190 | 138 | 153 | 0.00% | pass | unset (off) | main d565102a7 | 2026-11-17 |
| 1,000 items | 5 | 1.4 | 0 / 144 | 1073 | 352 | 671 | 0.00% | pass | opt-in | main d565102a7 | 2026-11-17 |
| 1,000 items | 10 | 2.7 | 0 / 296 | 574 | 442 | 431 | 0.00% | pass | opt-in | main d565102a7 | 2026-11-17 |
| 1,000 items | 5 | 1.3 | 0 / 144 | 259 | 168 | 136 | 0.00% | pass | opt-in | main d565102a7 | 2026-11-17 |
| 1,000 items | 25 | (5.3) | | 1480 | 779 | (905) | 0.00% | pass | unset (off) | main d565102a7 | 2026-11-17 |
| 10,001 items | 25-250 | | | | | | | | | | |
| 50,000 items | 25-250 | | | | | | | | | | |

---

## Troubleshooting

- **"LOADTEST_BASE_URL is not set" / "does not point at this machine"**: load
  the env file (`node --env-file=...`, or `set -a; . file; set +a` for k6) and
  use a `127.0.0.1` address.
- **setup() stops with "answered /api/v1/me/permissions with 401"**: the app
  was built against another stack. Rebuild with the stack's `app.env`.
- **setup() stops with "did not open /dashboard: 307"**: the cookie was not
  accepted; check `NEXT_PUBLIC_SUPABASE_URL` in the build is the same address
  as `LOADTEST_SUPABASE_URL` (the cookie name comes from its host).
- **The password sign-in in `setup()` answers 429**: the stack was not
  prepared with `prepare-stack.mjs` (GoTrue's default sign-in limit). A 400
  `invalid_credentials` means the accounts were seeded against another stack's
  service key: seed again.
- **run-scale refuses with "app env files" or "connect-src"**: the app was
  built or is served from a checkout with an `apps/web/.env*` file, or built
  without the stack's `app.env`. Build it in a clean worktree with
  `set -a; . "$STACK/app.env"; set +a` in that shell.
- **`rate_limited` above 0**: more VUs than accounts in a role; seed more
  `--users-per-role`.
- **`dropped_iterations` above 0**: k6 needed more VUs than it had ready (it
  starts about twice the actors up front and more as needed, up to four
  times); a large number means the app fell behind the offered rate, and over
  the limit the step fails.
