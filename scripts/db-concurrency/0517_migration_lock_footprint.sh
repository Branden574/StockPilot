#!/usr/bin/env bash
#
# Lock footprint of migration 0517 (the portal's order submission key). The
# push runs the whole file as one batch, so every lock is held until the file
# commits. The file restates one CHECK on order_submissions (ALTER TABLE:
# ACCESS EXCLUSIVE, and one scan of the table to validate it), restates two
# comments on that table and creates four functions (no table lock beyond the
# one already held). Its NOWAIT prelude (`do $lock$ ... end $lock$;`) takes
# ACCESS EXCLUSIVE on order_submissions first, retried up to 40 times holding
# nothing between attempts, so the file never waits holding a lock. This
# proves, with every migration session ROLLED BACK:
#
#   1a. Before the prelude the file holds no lock on any table outside the
#       catalogs.
#   1b. The prelude takes exactly ACCESS EXCLUSIVE on order_submissions.
#   1c. Nothing after the prelude locks a table the prelude did not lock.
#   2.  The hold, from the prelude to the end of the file, is under 1 s here.
#   3.  An open read of order_submissions (ACCESS SHARE, the shape of a key
#       status read or an order being placed with its key) held 9 s: the file
#       retries, holds NO table lock while paused between attempts (sampled
#       from pg_locks), and fails 55P03 after its 40 attempts, applying
#       nothing.
#   3b. The same read held 0.6 s: the file retries past it and runs to the
#       end.
#   4.  Open sessions that read and write order_requests and
#       order_request_lines without touching order_submissions: the file does
#       not wait for them at all.
#   5.  While the file holds its lock (an artificial 1 s hold), a reader of
#       order_requests goes through at once, and a reader of
#       order_submissions waits for the hold and then goes through.
#   6.  No session sees 40P01.
#
# LOCAL stack only (CONTAINER, default supabase_db_stockpilot; the migration
# scratch stack is supabase_db_spmig, run it holding that stack's slot), at
# the head before 0517. Exit status 0 = every check passed.
#
# Usage: CONTAINER=supabase_db_spmig bash scripts/db-concurrency/0517_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG=""
for f in "$REPO"/supabase/migrations/0517_*.sql; do [ -f "$f" ] && MIG="$f" && break; done
TMP="$(mktemp -d)"

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q() { "${PSQL[@]}" -c "$1"; }
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }
wait_app() { # wait_app <application_name> <wait_event>
  local _
  for _ in $(seq 1 100); do
    [ "$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event = '$2'")" = "1" ] && return 0
    sleep 0.1
  done
  return 1
}
wait_locked() { # wait_locked <application_name>: until it waits on a lock
  local _
  for _ in $(seq 1 100); do
    [ "$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event_type = 'Lock'")" = "1" ] && return 0
    sleep 0.05
  done
  return 1
}
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() { wait 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0517_*.sql"; exit 1; }
applied() { q "select (select count(*) from pg_proc where proname in ('_portal_order_request_hash', 'portal_order_submission_status', '_record_portal_order_submission', 'place_portal_order_request') and pronamespace = 'public'::regnamespace) + (select count(*) from pg_constraint where conrelid = 'public.order_submissions'::regclass and conname = 'order_submissions_surface_check' and pg_get_constraintdef(oid) like '%portal%')"; }
if [ "$(applied)" != "0" ]; then
  echo "needs the head before 0517 (supabase db reset --local --version <the migration before it>)"; exit 1
fi
echo "local head $(q "select max(version) from supabase_migrations.schema_migrations"); order_submissions rows $(q "select count(*) from public.order_submissions")"

# The file split before and after its prelude.
python3 - "$MIG" "$TMP" <<'PY'
import sys
src = open(sys.argv[1]).read()
a = src.index('do $lock$')
b = src.index('end $lock$;') + len('end $lock$;')
open(sys.argv[2] + '/pre.sql', 'w').write(src[:a])
open(sys.argv[2] + '/lock.sql', 'w').write(src[a:b])
open(sys.argv[2] + '/tail.sql', 'w').write(src[b:])
PY
[ -s "$TMP/pre.sql" ] && [ -s "$TMP/lock.sql" ] && [ -s "$TMP/tail.sql" ] || { echo "could not split the file at its prelude"; exit 1; }

LOCKS_SQL="select coalesce(string_agg(distinct c.oid::regclass::text || '=' || l.mode, ',' order by c.oid::regclass::text || '=' || l.mode), '')
  from pg_locks l join pg_class c on c.oid = l.relation
 where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
   and c.relnamespace not in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
   and c.relkind in ('r', 'p')"

# ═══ 1 and 2 ═══════════════════════════════════════════════════════════════
echo "== 1-2. what the file takes before, in and after its prelude"
{
  echo "begin;"
  cat "$TMP/pre.sql"
  echo "select 'BEFORE_PRELUDE=' || ($LOCKS_SQL);"
  cat "$TMP/lock.sql"
  echo "select 'AFTER_PRELUDE=' || ($LOCKS_SQL);"
  echo "select 'T0=' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  cat "$TMP/tail.sql"
  echo "select 'T1=' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  echo "select 'AT_END=' || ($LOCKS_SQL);"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/one.out" 2>&1
BEFORE="$(sed -n 's/^BEFORE_PRELUDE=//p' "$TMP/one.out")"
AFTER="$(sed -n 's/^AFTER_PRELUDE=//p' "$TMP/one.out")"
ATEND="$(sed -n 's/^AT_END=//p' "$TMP/one.out")"
grep -q '^AT_END=' "$TMP/one.out" || bad "the file did not run to the end: $(tail -5 "$TMP/one.out" | tr '\n' ' ')"
if grep -q '^BEFORE_PRELUDE=$' "$TMP/one.out"; then ok "1a: nothing before the prelude took a table lock"; else bad "1a: before the prelude: '$BEFORE'"; fi
if [ "$AFTER" = "order_submissions=AccessExclusiveLock" ]; then ok "1b: the prelude took exactly $AFTER"; else bad "1b: the prelude took '$AFTER'"; fi
EXTRA="$(python3 - "$AFTER" "$ATEND" <<'PY'
import sys
held = {a.split('=')[0] for a in filter(None, sys.argv[1].split(','))}
print(','.join(sorted(a for a in filter(None, sys.argv[2].split(',')) if a.split('=')[0] not in held)))
PY
)"
if [ -z "$EXTRA" ]; then ok "1c: nothing after the prelude locked another table (at the end: $ATEND)"; else bad "1c: also locked $EXTRA"; fi
HOLD=$(( $(sed -n 's/^T1=//p' "$TMP/one.out") - $(sed -n 's/^T0=//p' "$TMP/one.out") ))
if [ "$HOLD" -lt 1000 ]; then ok "2: held from the prelude to the end for $HOLD ms"; else bad "2: held $HOLD ms"; fi
[ "$(applied)" = "0" ] && ok "   (rolled back: nothing applied)"

# ═══ 3 and 3b: an open read of order_submissions ══════════════════════════
holder() { # holder <app> <seconds> <statement>
  ( printf "set application_name to '%s';\nbegin;\n%s\nselect pg_sleep(%s);\nrollback;\n" "$1" "$3" "$2" | "${PSQL[@]}" > "$TMP/$1.out" 2>&1 ) &
}
run_file() { # run_file <tag> [hold seconds]: the whole file in a rolled-back transaction
  { echo "set application_name to 'mig-$1';"; echo "begin;"; cat "$MIG"; echo "select 'DONE';"
    [ -n "${2:-}" ] && echo "select pg_sleep($2);"; echo "rollback;"; } | "${PSQL[@]}" > "$TMP/mig-$1.out" 2>&1
}
KEY_READ="select count(*) from public.order_submissions;"

echo "== 3. a read of order_submissions held open for 9 s"
holder long-reader 9 "$KEY_READ"
wait_app long-reader PgSleep || bad "3: the reader never reached its sleep"
MS0=$(now_ms)
( run_file long ) &
MPID=$!
PAUSED=0; HELD_WHILE_PAUSED=0
while kill -0 "$MPID" 2>/dev/null; do
  if [ "$(q "select count(*) from pg_stat_activity where application_name = 'mig-long' and wait_event = 'PgSleep'")" = "1" ]; then
    PAUSED=$((PAUSED + 1))
    n="$(q "select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid join pg_class c on c.oid = l.relation where a.application_name = 'mig-long' and l.locktype = 'relation' and c.relnamespace not in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace) and c.relkind in ('r', 'p')")"
    [ "$n" != "0" ] && HELD_WHILE_PAUSED=$((HELD_WHILE_PAUSED + 1))
  fi
  sleep 0.05
done
MS1=$(now_ms)
wait
if grep -qE '55P03|could not obtain lock on relation' "$TMP/mig-long.out"; then ok "3: the file gave up with 55P03 after $((MS1 - MS0)) ms"; else bad "3: no 55P03: $(tail -3 "$TMP/mig-long.out" | tr '\n' ' ')"; fi
if [ "$PAUSED" -gt 3 ] && [ "$HELD_WHILE_PAUSED" = "0" ]; then ok "3: $PAUSED paused samples, 0 with a table lock held"; else bad "3: paused samples $PAUSED, holding a lock in $HELD_WHILE_PAUSED"; fi
grep -q '^DONE$' "$TMP/mig-long.out" && bad "3: the file ran to the end"
[ "$(applied)" = "0" ] || bad "3: something was applied"

echo "== 3b. the same read held open for 0.6 s"
holder short-reader 0.6 "$KEY_READ"
wait_app short-reader PgSleep || bad "3b: the reader never reached its sleep"
MS0=$(now_ms); run_file short; MS1=$(now_ms)
if grep -q '^DONE$' "$TMP/mig-short.out"; then ok "3b: retried past it and ran to the end in $((MS1 - MS0)) ms"; else bad "3b: $(tail -3 "$TMP/mig-short.out" | tr '\n' ' ')"; fi
wait

# ═══ 4. order traffic that does not touch order_submissions ═══════════════
echo "== 4. open readers and writers of orders and their lines"
holder order-reader 3 "select count(*) from public.order_requests;"
holder order-writer 3 "lock table only public.order_requests, public.order_request_lines in row exclusive mode;"
if ! { wait_app order-reader PgSleep && wait_app order-writer PgSleep; }; then bad "4: a session never reached its sleep"; fi
MS0=$(now_ms); run_file orders; MS1=$(now_ms)
if grep -q '^DONE$' "$TMP/mig-orders.out" && [ $((MS1 - MS0)) -lt 2000 ]; then
  ok "4: the file ran to the end in $((MS1 - MS0)) ms beside an open reader and an open writer of order_requests and order_request_lines"
else
  bad "4: $((MS1 - MS0)) ms: $(tail -3 "$TMP/mig-orders.out" | tr '\n' ' ')"
fi
wait

# ═══ 5. what waits while the file holds its lock ══════════════════════════
echo "== 5. traffic while the file holds its lock for 1 s"
( run_file hold 1 ) &
wait_app mig-hold PgSleep || bad "5: the file never reached its hold"
timed() { # timed <tag> <statement>: ms to run it in its own transaction
  local t0 t1
  t0=$(now_ms)
  printf "set application_name to '%s';\nbegin;\n%s\nrollback;\n" "$1" "$2" | "${PSQL[@]}" > "$TMP/$1.out" 2>&1
  t1=$(now_ms)
  echo $((t1 - t0))
}
O="$(timed during-orders "select count(*) from public.order_requests;")"
( timed during-key-read "$KEY_READ" > "$TMP/during-key-read.ms" ) &
WPID=$!
if wait_locked during-key-read; then ok "5: a reader of order_submissions waits for the hold"; else bad "5: the reader of order_submissions did not wait"; fi
wait "$WPID"
wait
if [ "$O" -lt 500 ]; then ok "5: a reader of order_requests ($O ms) did not wait"; else bad "5: the reader of order_requests took $O ms"; fi
if ! grep -q ERROR "$TMP/during-key-read.out"; then ok "5: the reader of order_submissions went through after the hold ($(cat "$TMP/during-key-read.ms") ms)"; else bad "5: $(cat "$TMP/during-key-read.out")"; fi

if grep -qE '40P01|deadlock' "$TMP"/*.out; then bad "6: a session saw 40P01"; else ok "6: no session saw 40P01 or a deadlock"; fi
[ "$(applied)" = "0" ] && ok "every migration session rolled back: nothing applied"

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
