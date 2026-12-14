#!/usr/bin/env bash
#
# Lock footprint of migration 0620 (this script finds the file by its name,
# *_organization_platform_notes_readable_by_the_platform_only.sql, not by its
# number). The file runs a catalog preflight, takes one lock prelude, revokes
# the whole-table SELECT of authenticated on public.organizations, grants SELECT
# on 31 columns by name, comments three columns, and runs a catalog post-check.
# What it locks:
#
#   - One table, public.organizations, ACCESS EXCLUSIVE (GRANT and REVOKE), taken
#     by the prelude NOWAIT, retried up to 40 times, held to the commit. The
#     table is read on every request: a reader that arrives while the lock is
#     held waits for it (a few milliseconds of work).
#   - Its three column comments add SHARE UPDATE EXCLUSIVE on the same table. No
#     other table; the only object lock held to commit is the access share lock
#     of the role the grant names (pg_authid).
#
# Checked:
#
#   0.  The stack is at the state before the file (authenticated holds the
#       whole-table SELECT), and the file has no transaction control of its own.
#   1.  Run as one transaction, rolled back: after its preflight the file holds
#       no table lock outside the catalogs; at its end exactly one table,
#       public.organizations (AccessExclusive, with ShareUpdateExclusive from
#       the comments); and the one role lock named above.
#   2.  It runs in under 250 ms.
#   3.  No other table at any point: with ACCESS EXCLUSIVE held by another
#       session on every table in public, ledger, auth and extensions that
#       postgres may lock except public.organizations, the file runs to its end
#       under its lock_timeout.
#   3b. The one table is retried, not waited for: with ACCESS EXCLUSIVE held on
#       public.organizations for about 1.5 s, the file (rolled back) ends
#       normally after that time; held for 9 s, the file ends with 55P03 after
#       its 40 attempts and applies nothing.
#   4.  The preflight refuses a second run: with the file applied earlier in the
#       same transaction, a second copy stops with 55000 (hint s147_preflight);
#       nothing is kept.
#   5.  Readers of the table while the file runs (rolled back, twenty times):
#       three reader sessions select from public.organizations in a loop; none
#       sees an error, and the slowest read is under 1 s.
#   6.  No session in checks 1-3 saw 55P03, 40001 or 40P01.
#
# Every migration session rolls back or fails; the stack is left as it was.
# Runs against a LOCAL stack only (CONTAINER names the database container,
# default the dev stack's supabase_db_stockpilot; HOSTPORT its published port,
# for the reader sessions), at the state before the file. It plants no row.
# Exit status 0 = every check passed.
#
# Usage: CONTAINER=supabase_db_<project> HOSTPORT=<port> bash scripts/db-concurrency/0620_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
HOSTPORT="${HOSTPORT:-54322}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
# MIG may name a mutated copy of the file, to prove a check sees what it says.
MIG="${MIG:-}"
if [ -z "$MIG" ]; then
  for f in "$REPO"/supabase/migrations/*_organization_platform_notes_readable_by_the_platform_only.sql; do [ -f "$f" ] && MIG="$f" && break; done
fi
TMP="$(mktemp -d)"

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
check() { # check <label> <actual> <expected>
  if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1: got '$2', want '$3'"; fi
}
below() { # below <label> <actual ms> <limit ms>
  if [ -n "$2" ] && [ "$2" -lt "$3" ]; then ok "$1 ($2 ms < $3 ms)"; else bad "$1: got '$2' ms, want under $3 ms"; fi
}
q() { "${PSQL[@]}" -c "$1"; }
wait_event() { # wait_event <application_name> <wait_event>
  local _
  for _ in $(seq 1 200); do
    if [ "$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event = '$2'")" = "1" ]; then
      return 0
    fi
    sleep 0.05
  done
  return 1
}
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }

# A session that runs <sql> and sleeps, then rolls back.
hold() { # hold <application_name> <sql> <seconds> <out>
  "${PSQL[@]}" > "$4" 2>&1 <<SQL
set application_name to '$1';
set lock_timeout = '2s';
begin;
$2
select 'H=locked';
select pg_sleep($3);
rollback;
SQL
}

state() { # the privileges of the three roles on the table, as text
  q "select string_agg(r.role || '=' || has_table_privilege(r.role, 'public.organizations', 'select')::text
            || '/' || (select count(*) from pg_attribute a where a.attrelid = 'public.organizations'::regclass and a.attnum > 0 and not a.attisdropped
                         and has_column_privilege(r.role, 'public.organizations', a.attname, 'select'))::text, ',' order by r.role)
       from (values ('anon'), ('authenticated'), ('service_role')) r(role)"
}
BEFORE_WANT='anon=true/34,authenticated=true/34,service_role=true/34'

# shellcheck disable=SC2329 # called from the EXIT trap below
on_exit() {
  wait 2>/dev/null
  rm -rf "$TMP"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# ═══ 0. Preconditions ═════════════════════════════════════════════════════
[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/*_organization_platform_notes_readable_by_the_platform_only.sql"; exit 1; }
if [ "$(state)" != "$BEFORE_WANT" ]; then
  echo "needs the state before the file (authenticated holds the whole-table SELECT); found $(state)"; exit 1
fi
if grep -qiE '^[[:space:]]*(begin|commit|rollback|start transaction)[[:space:]]*;' "$MIG"; then
  echo "the file has its own transaction control: this script wraps it in one"; exit 1
fi
PRE_END="$(awk '/^\$pre620\$;$/ { print NR; exit }' "$MIG")"
[ -n "$PRE_END" ] || { echo "could not find the end of the preflight block (\$pre620\$;) in the file"; exit 1; }
echo "local head $(q "select max(version) from supabase_migrations.schema_migrations"); file $(basename "$MIG")"

TABLES_SQL="select 'tables=' || coalesce(string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode), 'none')
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema');"
OBJECTS_SQL="select 'objects=' || coalesce(string_agg(x, ',' order by x), 'none')
  from (select l.locktype || ':' || coalesce(l.classid::regclass::text, '-') || ':' || l.objid::text || ':' || l.mode as x
          from pg_locks l
         where l.pid = pg_backend_pid() and l.granted
           and l.locktype not in ('relation', 'virtualxid', 'transactionid')) s;"
MS_SQL="select 'ms=' || round(extract(epoch from clock_timestamp() - now()) * 1000);"

# The file in one transaction, its locks read after the preflight and at the
# end, rolled back.
run_file() { # run_file <application_name> <out>
  { echo "set application_name to '$1';"; echo "begin;"
    head -n "$PRE_END" "$MIG"
    echo "${TABLES_SQL/tables=/pre_tables=}"
    tail -n +"$((PRE_END + 1))" "$MIG"
    echo "$TABLES_SQL"; echo "$OBJECTS_SQL"; echo "$MS_SQL"; echo "rollback;"; } \
    | "${PSQL[@]}" -v VERBOSITY=verbose > "$2" 2>&1
}

# The file as the push runs it: one transaction, committed if it reaches its
# end. Used only where the file is expected to fail.
push_file() { # push_file <application_name> <out>
  { echo "set application_name to '$1';"; echo "begin;"; cat "$MIG"; echo "commit;"; } \
    | "${PSQL[@]}" -v VERBOSITY=verbose > "$2" 2>&1
}

# ═══ 1 and 2. The file alone ══════════════════════════════════════════════
echo "== 1-2. the file in one transaction, rolled back"
if run_file 0620-fp-alone "$TMP/alone.out"; then ok "1: the file ran"; else bad "1: the file failed: $(cat "$TMP/alone.out")"; fi
check "1: after the preflight, no table lock outside the catalogs" "$(grep '^pre_tables=' "$TMP/alone.out")" "pre_tables=none"
check "1: at the end, exactly the one table (ACCESS EXCLUSIVE from the grants; the three column comments add SHARE UPDATE EXCLUSIVE on the same table)" "$(grep '^tables=' "$TMP/alone.out")" "tables=public.organizations:AccessExclusiveLock,public.organizations:ShareUpdateExclusiveLock"
check "1: the only object lock at the end is the access share lock of a role the grant names (pg_authid)" "$(grep '^objects=' "$TMP/alone.out" | sed -E 's/pg_authid:[0-9]+/pg_authid:ROLE/g')" "objects=object:pg_authid:ROLE:AccessShareLock"
below "2: the file runs fast" "$(grep '^ms=' "$TMP/alone.out" | cut -d= -f2)" 250
check "2: rolled back: the privileges as before" "$(state)" "$BEFORE_WANT"

# ═══ 3. No other table at any point ═══════════════════════════════════════
echo "== 3. ACCESS EXCLUSIVE held on every table in public, ledger, auth and extensions that postgres may lock, but public.organizations: the file, rolled back"
IN_SCHEMAS="c.relkind in ('r', 'p') and n.nspname in ('public', 'ledger', 'auth', 'extensions')"
NOT_THE_ONE="not (n.nspname = 'public' and c.relname = 'organizations')"
LOCKABLE="(has_table_privilege(c.oid, 'UPDATE') or has_table_privilege(c.oid, 'DELETE')
           or has_table_privilege(c.oid, 'TRUNCATE') or has_table_privilege(c.oid, 'MAINTAIN'))"
ALL="$(q "select string_agg(format('%I.%I', n.nspname, c.relname), ', ' order by n.nspname, c.relname)
            from pg_class c join pg_namespace n on n.oid = c.relnamespace where $IN_SCHEMAS and $LOCKABLE and $NOT_THE_ONE")"
NALL="$(q "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where $IN_SCHEMAS and $LOCKABLE and $NOT_THE_ONE")"
hold 0620-fp-all-holder "lock table $ALL in access exclusive mode;" 3 "$TMP/all-holder.out" &
PH=$!
if wait_event 0620-fp-all-holder PgSleep; then
  ok "3: another session holds ACCESS EXCLUSIVE on $NALL tables (every one but public.organizations)"
else
  bad "3: the holder never got its locks: $(cat "$TMP/all-holder.out")"
fi
if run_file 0620-fp-all "$TMP/all.out"; then ok "3: the file ran to its end"; else bad "3: the file failed: $(cat "$TMP/all.out")"; fi
below "3: under its lock_timeout" "$(grep '^ms=' "$TMP/all.out" | cut -d= -f2)" 900
check "3: the holder still held them when the file finished" "$(q "select count(*) from pg_stat_activity where application_name = '0620-fp-all-holder' and wait_event = 'PgSleep'")" "1"
wait "$PH"

# ═══ 3b. The one table: retried, not waited for ═══════════════════════════
echo "== 3b. ACCESS EXCLUSIVE held on public.organizations: the file retries, then runs (1.5 s) or gives up (9 s)"
hold 0620-fp-one-holder "lock table only public.organizations in access exclusive mode;" 1.5 "$TMP/one-holder.out" &
PH=$!
wait_event 0620-fp-one-holder PgSleep || bad "3b: the holder never got its lock: $(cat "$TMP/one-holder.out")"
T0="$(now_ms)"
if run_file 0620-fp-one "$TMP/one.out"; then ok "3b: the file ran to its end once the table was free"; else bad "3b: the file failed: $(cat "$TMP/one.out")"; fi
T1="$(now_ms)"
wait "$PH"
below "3b: it waited for the holder, in retries (over 600 ms)" "$(( (T1 - T0) > 600 ? 0 : 1 ))" 1
below "3b: and ended well before 40 attempts ran out" "$(( T1 - T0 ))" 6000
hold 0620-fp-long-holder "lock table only public.organizations in access exclusive mode;" 9 "$TMP/long-holder.out" &
PH=$!
wait_event 0620-fp-long-holder PgSleep || bad "3b: the long holder never got its lock: $(cat "$TMP/long-holder.out")"
T0="$(now_ms)"
push_file 0620-fp-long "$TMP/long.x55"
T1="$(now_ms)"
wait "$PH"
check "3b: held for 9 s the file ends with 55P03 (one)" "$(grep -c 'ERROR:  55P03' "$TMP/long.x55")" "1"
below "3b: after about 40 attempts (over 1.5 s, under 8 s)" "$(( (T1 - T0) > 1500 && (T1 - T0) < 8000 ? 0 : 1 ))" 1
check "3b: nothing kept (the privileges as before)" "$(state)" "$BEFORE_WANT"

# ═══ 4. The preflight refuses a second run ════════════════════════════════
echo "== 4. a second run stops the file before it changes anything"
{ echo "begin;"; cat "$MIG"; cat "$MIG"; echo "select 'DONE';"; echo "rollback;"; } \
  | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/second.x55" 2>&1
if grep -q 'ERROR:  55000' "$TMP/second.x55" && grep -q 'HINT:  s147_preflight' "$TMP/second.x55" \
   && grep -qF 'authenticated(select) drifted' "$TMP/second.x55" && ! grep -q '^DONE$' "$TMP/second.x55"; then
  ok "4: 55000 s147_preflight naming the whole-table SELECT of authenticated as drifted"
else
  bad "4: $(grep -E 'ERROR|HINT' "$TMP/second.x55" | head -3 | tr '\n' ' ')"
fi
check "4: nothing kept" "$(state)" "$BEFORE_WANT"

# ═══ 5. Readers while the file runs ═══════════════════════════════════════
echo "== 5. three reader sessions select from public.organizations while the file runs (rolled back) twenty times"
reader() { # reader <n> <out>: 150 reads, each timed in ms, errors counted
  local i t0 t1 worst=0 errs=0
  for i in $(seq 1 150); do
    t0="$(now_ms)"
    if ! PGPASSWORD=postgres psql -h 127.0.0.1 -p "$HOSTPORT" -U postgres -X -q -At -c "select id from public.organizations limit 1" > /dev/null 2>&1; then errs=$((errs + 1)); fi
    t1="$(now_ms)"
    [ $((t1 - t0)) -gt "$worst" ] && worst=$((t1 - t0))
  done
  echo "worst=$worst errors=$errs" > "$2"
}
if command -v psql > /dev/null 2>&1; then
  reader 1 "$TMP/r1.out" & R1=$!
  reader 2 "$TMP/r2.out" & R2=$!
  reader 3 "$TMP/r3.out" & R3=$!
  for i in $(seq 1 20); do run_file "0620-fp-rd-$i" "$TMP/rd-$i.out" || bad "5: run $i failed: $(cat "$TMP/rd-$i.out")"; done
  wait "$R1" "$R2" "$R3"
  WORST="$(cat "$TMP"/r?.out | sed -n 's/^worst=\([0-9]*\).*/\1/p' | sort -n | tail -1)"
  ERRS="$(cat "$TMP"/r?.out | sed -n 's/.*errors=\([0-9]*\)$/\1/p' | paste -sd+ - | bc)"
  check "5: no reader saw an error" "$ERRS" "0"
  below "5: the slowest read (includes the client's own start-up)" "$WORST" 1000
else
  bad "5: psql is not on the path (the reader sessions need it)"
fi

# ═══ 6. Never a lock timeout or a retryable error ═════════════════════════
echo "== 6. no session in checks 1-3 saw 55P03, 40001 or 40P01"
check "6: none in any session's output" "$(cat "$TMP/alone.out" "$TMP/all.out" "$TMP/all-holder.out" "$TMP/one.out" | grep -cE '55P03|40001|40P01|lock timeout|could not serialize|deadlock detected')" "0"

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; else echo "$FAILS CHECK(S) FAILED"; fi
exit "$FAILS"
