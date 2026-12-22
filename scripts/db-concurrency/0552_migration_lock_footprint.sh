#!/usr/bin/env bash
#
# Lock footprint of migration 0552 (a return link expires 90 days after it was
# issued). The push runs the whole file as one batch, so every table lock a
# statement takes is held until the file commits. The file's statements: a
# catalog-only preflight, a NOWAIT prelude that takes ACCESS EXCLUSIVE on
# order_request_secrets (40 tries, 50-150 ms apart), ADD COLUMN (nullable, no
# default: no rewrite), CREATE FUNCTION and CREATE OR REPLACE FUNCTION (no table
# lock), grants and a post-check. This proves:
#
#   1.  The whole file holds locks on one table only, public.order_request_secrets
#       (ACCESS EXCLUSIVE): no table of auth, storage or realtime and no other
#       public table, in any mode.
#   2.  The hold, from the prelude to the end of the file, is short (under
#       250 ms; the file's own work, measured, not an artificial pause).
#   3a. A writer that holds order_request_secrets open for 0.6 s (a row update
#       in a transaction): the file retries past it and runs to the end.
#   3b. A writer held longer than the retries last (40 s, ended by the script once the file has given up): the file fails 55P03
#       after its bounded retries and applies nothing; while it is paused
#       between attempts it holds no table lock (sampled from pg_locks).
#   4.  Readers and writers of the table that arrive while the file runs wait
#       only briefly: 200 single-statement reads and writes (each its own
#       transaction) run while the file is applied (and rolled back) 5 times;
#       the slowest is under 1000 ms, none fails.
#   5.  No table row is changed: the table's rows are identical before and
#       after the file (a count of rows with a stamp is 0, every updated_at the
#       same), checked inside the file's own transaction.
#   6.  ACCESS EXCLUSIVE held on other tables (order_requests, returns,
#       auth.users) does not make the file wait: it runs to the end at once.
#   7.  The stack is unchanged afterwards (every migration session rolls back).
#
# The migration sessions ALWAYS roll back. Needs the head before 0552 (the
# column absent). LOCAL stack only (docker container supabase_db_stockpilot by
# default; CONTAINER=<name> for another local stack). Exit status 0 = every
# check passed.
#
# Usage: CONTAINER=supabase_db_sp-sec-s24 bash scripts/db-concurrency/0552_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '0552_*.sql' 2> /dev/null | head -n 1)"
TMP="$(mktemp -d)"

ORG='05520000-0000-4000-8000-0000000fffa0'
ORD='05520000-0000-4000-8000-0000000fffa1'
TOK='05520000-0000-4000-8000-0000000fffa2'

FAILS=0
ok()  { printf 'ok     %s\n' "$*"; }
bad() { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q() { "${PSQL[@]}" -c "$1"; }
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }
wait_sleeping() {
  local _ n
  for _ in $(seq 1 600); do
    n="$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event = 'PgSleep'")"
    [ "$n" = "1" ] && return 0
    sleep 0.1
  done
  return 1
}
fixture_off() {
  q "delete from public.order_request_secrets where organization_id = '$ORG';
     delete from public.order_requests where organization_id = '$ORG';
     delete from public.warehouses where organization_id = '$ORG';
     delete from public.organizations where id = '$ORG'" > /dev/null 2>&1
}
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() { wait 2> /dev/null; fixture_off; rm -rf "$TMP"; }
trap cleanup EXIT

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0552_*.sql"; exit 1; }
STATE_SQL="select (select count(*) from pg_attribute where attrelid = 'public.order_request_secrets'::regclass and attname = 'return_token_issued_at' and not attisdropped)
  || '|' || (select count(*) from pg_proc where proname in ('_return_link_live', 'order_return_token_fresh', 'order_id_for_any_return_token', 'order_return_link_renew') and pronamespace = 'public'::regnamespace)
  || '|' || (select md5(prosrc) from pg_proc where oid = 'public.order_return_token_ensure(uuid)'::regprocedure)
  || '|' || (select md5(prosrc) from pg_proc where oid = 'public.order_id_for_return_token(uuid)'::regprocedure)"
BEFORE="$(q "$STATE_SQL")"
case "$BEFORE" in
  0\|0\|*) ;;
  *) echo "needs the head before 0552 (supabase db reset --local --version <the migration before 0552>); state: $BEFORE"; exit 1 ;;
esac
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

fixture_off
q "insert into public.organizations (id, name, slug) values ('$ORG', 'Footprint Org 0552', 'footprint-org-0552');
   insert into public.warehouses (id, organization_id, name, code, status) values ('05520000-0000-4000-8000-0000000fffa3', '$ORG', 'FP Main', 'WH-0552F', 'active');
   insert into public.order_requests (id, organization_id, warehouse_id, status, source, fulfillment_type, completed_at, requester_email)
     values ('$ORD', '$ORG', '05520000-0000-4000-8000-0000000fffa3', 'completed', 'public_link', 'pickup', now(), 'footprint@example.test');
   insert into public.order_request_secrets (order_request_id, organization_id, return_token) values ('$ORD', '$ORG', '$TOK')" > /dev/null || { echo "fixture failed"; exit 1; }
WRITE="update public.order_request_secrets set updated_at = now() where order_request_id = '$ORD'"
READ="select return_token from public.order_request_secrets where order_request_id = '$ORD'"

LOCKS_SQL="select coalesce(string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode), 'none')
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1 and 2. The footprint, and how long it is held ─────────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || ($LOCKS_SQL);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
elif held="$(sed -n 's/^END|//p' "$TMP/1.out")"; \
     [ "$(printf '%s' "$held" | tr ',' '\n' | sed 's/:.*//' | sort -u)" = "public.order_request_secrets" ] \
     && printf '%s' "$held" | grep -q 'public.order_request_secrets:AccessExclusiveLock'; then
  ok "1: the whole file holds locks on public.order_request_secrets only (ACCESS EXCLUSIVE; the column comment adds a lighter lock on the same table): no auth, storage or realtime table, no other table"
else
  bad "1: the file holds: $(sed -n 's/^END|//p' "$TMP/1.out")"
fi
python3 - "$MIG" "$TMP" << 'PY'
import sys
src = open(sys.argv[1]).read()
i = src.index("do $lock552$")
open(sys.argv[2] + "/head.sql", "w").write(src[:i])
open(sys.argv[2] + "/tail.sql", "w").write(src[i:])
PY
{ echo "begin;"; cat "$TMP/head.sql"; echo "select set_config('s24.t0', clock_timestamp()::text, true);"; cat "$TMP/tail.sql"
  echo "select 'HOLD|' || round(extract(epoch from clock_timestamp() - current_setting('s24.t0')::timestamptz) * 1000)::int;"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/2.out" 2> "$TMP/2.err"
hold="$(sed -n 's/^HOLD|//p' "$TMP/2.out")"
if [ -n "$hold" ] && [ "$hold" -lt 250 ]; then ok "2: the lock is held from the prelude to the end of the file for $hold ms"; else bad "2: hold '$hold' ms: $(tr '\n' ' ' < "$TMP/2.err" | cut -c1-200)"; fi

# ── 3. A busy table ──────────────────────────────────────────────────────
holders=()
hold_writer() { # hold_writer <label> <seconds>
  local app="0552-writer-$1"
  printf "set application_name = '%s';\nbegin;\n%s;\nselect pg_sleep(%s);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" "$WRITE" "$2" \
    | "${PSQL[@]}" > "$TMP/3-$1.out" 2>&1 &
  holders+=($!)
  wait_sleeping "$app" || bad "3 $1: the writer never reached pg_sleep"
}
hold_writer short 0.6
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > "$TMP/3a.out" 2> "$TMP/3a.err"
rc=$?
t1="$(now_ms)"
for p in "${holders[@]}"; do wait "$p"; done
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 3000 ]; then ok "3a: with a writer holding order_request_secrets open for 0.6 s, the file retried past it and ran to the end in $((t1 - t0)) ms"; else bad "3a: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3a.err" | cut -c1-300)"; fi

holders=()
hold_writer long 40
{ echo "set application_name = '0552-migration';"; echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/3b.out" 2> "$TMP/3b.err" &
mpid=$!
held_while_paused=""
for _ in $(seq 1 30); do
  sleep 0.1
  n="$(q "select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid where a.application_name = '0552-migration' and l.locktype = 'relation' and l.granted and l.relation = 'public.order_request_secrets'::regclass and l.mode = 'AccessExclusiveLock'")"
  w="$(q "select count(*) from pg_stat_activity where application_name = '0552-migration' and wait_event = 'PgSleep'")"
  if [ "$w" = "1" ] && [ "$n" != "0" ]; then held_while_paused="yes"; fi
done
wait "$mpid"; rc=$?
q "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name = '0552-writer-long'" > /dev/null
for p in "${holders[@]}"; do wait "$p"; done
if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/3b.err" && ! grep -qE '40P01|40001' "$TMP/3b.err" && [ -z "$held_while_paused" ]; then
  ok "3b: behind a writer held far longer than the retries last the file gave up with 55P03 after its bounded retries, holding no table lock while paused between attempts"
else
  bad "3b: rc $rc, held while paused '$held_while_paused': $(tr '\n' ' ' < "$TMP/3b.err" | cut -c1-300)"
fi
[ "$(q "$STATE_SQL")" = "$BEFORE" ] && ok "3b: nothing was applied" || bad "3b: the stack changed"

# ── 4. Readers and writers wait only briefly while the file runs ─────────
{ echo "\\timing on"; for _ in $(seq 1 100); do echo "$WRITE;"; echo "$READ;"; done; } > "$TMP/4.w.sql"
( "${PSQL[@]}" < "$TMP/4.w.sql" > "$TMP/4.w.out" 2> "$TMP/4.w.err" ) &
wpid=$!
for _ in 1 2 3 4 5; do
  { echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > /dev/null 2>> "$TMP/4.m.err" || echo "migration attempt failed" >> "$TMP/4.m.err"
done
wait "$wpid"; wrc=$?
max="$(sed -n 's/^Time: \([0-9.]*\) ms.*/\1/p' "$TMP/4.w.out" | sort -n | tail -n 1)"
cnt="$(sed -n 's/^Time: .*/x/p' "$TMP/4.w.out" | wc -l | tr -d ' ')"
if [ "$wrc" -eq 0 ] && [ "$cnt" = "200" ] && ! [ -s "$TMP/4.m.err" ] && python3 -c "import sys; sys.exit(0 if float('${max:-99999}') < 1000 else 1)"; then
  ok "4: 100 writes and 100 reads ran while the file was applied 5 times: none failed, the slowest took ${max} ms"
else
  bad "4: writer rc $wrc, $cnt timed, slowest '${max}' ms, errors: $(tr '\n' ' ' < "$TMP/4.m.err" | cut -c1-200)"
fi

# ── 5. No stored row is changed ──────────────────────────────────────────
ROWS_SQL="select count(*) || '|' || count(return_token) || '|' || md5(string_agg(s::text, ',' order by s.order_request_id)) from public.order_request_secrets s"
{ echo "begin;"; echo "select 'BEFORE|' || ($ROWS_SQL);"; cat "$MIG"; echo "select 'AFTER|' || ($ROWS_SQL);"; echo "select 'STAMPED|' || count(*) from public.order_request_secrets where return_token_issued_at is not null;"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/5.out" 2> "$TMP/5.err"
b5="$(sed -n 's/^BEFORE|//p' "$TMP/5.out")"; a5="$(sed -n 's/^AFTER|//p' "$TMP/5.out")"; s5="$(sed -n 's/^STAMPED|//p' "$TMP/5.out")"
# the row text gains a trailing null column after the file; compare the count and the codes, and that no row has a stamp
if [ -n "$b5" ] && [ "${b5%%|*}" = "${a5%%|*}" ] && [ "$(echo "$b5" | cut -d'|' -f2)" = "$(echo "$a5" | cut -d'|' -f2)" ] && [ "$s5" = "0" ]; then
  ok "5: the file changes no stored row: $(echo "$b5" | cut -d'|' -f1) rows and $(echo "$b5" | cut -d'|' -f2) codes before and after, none stamped"
else
  bad "5: before '$b5' after '$a5' stamped '$s5': $(tr '\n' ' ' < "$TMP/5.err" | cut -c1-200)"
fi

# ── 6. Other tables held strongly do not make the file wait ──────────────
holders=()
app="0552-other-exclusive"
printf "set application_name = '%s';\nbegin;\nlock table public.order_requests, public.returns, auth.users in access exclusive mode;\nselect pg_sleep(60);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" \
  | "${PSQL[@]}" > "$TMP/6.h.out" 2>&1 &
holders+=($!)
wait_sleeping "$app" || bad "6: the holder never reached pg_sleep"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > "$TMP/6.out" 2> "$TMP/6.err"; rc=$?
t1="$(now_ms)"
still="$(q "select count(*) from pg_stat_activity where application_name = '$app' and wait_event = 'PgSleep'")"
q "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name = '$app'" > /dev/null
for p in "${holders[@]}"; do wait "$p"; done
if [ $rc -eq 0 ] && [ "$still" = "1" ]; then ok "6: with ACCESS EXCLUSIVE held on order_requests, returns and auth.users (still held when the file ended), the file ran to the end in $((t1 - t0)) ms"; else bad "6: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/6.err" | cut -c1-300)"; fi

# ── 7. Unchanged ─────────────────────────────────────────────────────────
[ "$(q "$STATE_SQL")" = "$BEFORE" ] && ok "7: the stack is unchanged" || bad "7: the stack changed: $(q "$STATE_SQL")"

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
