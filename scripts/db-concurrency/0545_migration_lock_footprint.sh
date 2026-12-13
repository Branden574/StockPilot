#!/usr/bin/env bash
#
# Lock footprint of migration 0545 (the integration records follow their
# permission: the rules org_connections_insert, org_connections_update,
# connection_sync_log_replay, integration_endpoints_manage and
# integration_deliveries_select, the dropped write rules of the mapping and
# shipment tables, and the identity trigger on org_connections). The push runs
# the whole file as one batch, so every table lock a statement takes is held
# until the file commits. DROP POLICY, CREATE POLICY and COMMENT ON POLICY take
# ACCESS EXCLUSIVE on the six integration tables, and on this image
# (supautils) supautils also takes ACCESS EXCLUSIVE on every table
# supautils.policy_grants lists for the role (auth, storage, realtime:
# auth.users and auth.sessions among them). The preflight reads catalogs and
# the rules of the six tables, and role_default_permissions, inside a block it
# always undoes. A file that took one of those tables and then waited for
# another would make every reader of the first (a sign-in reads auth.users)
# queue behind it for the whole wait, so the file takes every lock in one
# NOWAIT prelude (`do $lock545$ ... end $lock545$;`) and never waits holding
# one. A busy table fails one attempt; the attempt's subtransaction rolls back
# (releasing what it took) and the prelude retries after a pause, up to 40
# times, holding no table lock in between. This proves:
#
#   1a. Before the prelude the file holds no lock on any table outside the
#       catalogs.
#   1b. The prelude takes ACCESS EXCLUSIVE on the six tables and on every
#       existing table in supautils.policy_grants for the role, and nothing
#       else. Control: that list holds at least 20 tables here.
#   1c. No statement after the prelude locks a table the prelude did not lock
#       (so the file can never wait while holding one). Tables, not modes.
#   2.  The hold, from the prelude to the end of the file, is under 100 ms.
#   3.  A holder with an open transaction on one of the six tables (a reader),
#       on auth.users or on realtime.subscription, held longer than the
#       retries last: the file retries, holds NO table lock whenever it is
#       paused between attempts (sampled from pg_locks), and fails 55P03 after
#       its bounded retries (40 attempts), writing nothing.
#   3b. The same org_connections reader held only 0.6 s: the file retries past
#       it and runs to the end.
#   3c. An open transaction that writes public.role_default_permissions, held
#       3 s: the file does not wait for it and runs to the end.
#   6.  While the file holds its locks (an artificial 1 s), a new reader of
#       public.org_connections and a new auth.users reader wait only for the
#       hold, then read; a new reader of public.inventory_items and of
#       public.organization_members does not wait at all.
#   7.  CONTROL, the hazard the prelude removes: the same file with the
#       prelude cut out and lock_timeout 5s, with a reader holding auth.users.
#       The rule statement holds the tables it locked before auth.users while
#       it waits for it (the script prints them), and a new reader of one of
#       them queues behind the file for most of the wait. Required: the file
#       held at least one table while waiting, and the new reader waited at
#       least 1.5 s.
#
# The migration sessions ALWAYS roll back, so the script changes nothing and
# writes no rows. It needs the head before 0545. LOCAL stack only (docker
# container supabase_db_stockpilot by default; CONTAINER=<name> for another
# local stack). Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0545_migration_lock_footprint.sh
# (MIG=<path> runs it against the file under another number after a rename.)

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="${MIG:-$(find "$REPO/supabase/migrations" -name '0545_*.sql' | sort | tail -n 1)}"
TMP="$(mktemp -d)"
BG=()

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q() { "${PSQL[@]}" -c "$1"; }
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }
wait_sleeping() {
  local _ n
  for _ in $(seq 1 100); do
    n="$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event = 'PgSleep'")"
    [ "$n" = "1" ] && return 0
    sleep 0.1
  done
  return 1
}
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() {
  local p
  for p in "${BG[@]:-}"; do [ -n "$p" ] && wait "$p" 2> /dev/null; done
  rm -rf "$TMP"
}
trap cleanup EXIT

{ [ -n "$MIG" ] && [ -f "$MIG" ]; } || { echo "missing the 0545 migration ($MIG)"; exit 1; }
HEAD_NOW="$(q "select max(version) from supabase_migrations.schema_migrations")"
STATE_SQL="select md5(coalesce((select string_agg(pol.polname || ':' || pol.polcmd::text || ':' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                                                 || ':' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), '|' order by pol.polrelid::text, pol.polname)
                                  from pg_policy pol
                                 where pol.polrelid in ('public.org_connections'::regclass, 'public.connection_mappings'::regclass,
                                                        'public.connection_sync_log'::regclass, 'public.integration_endpoints'::regclass,
                                                        'public.integration_deliveries'::regclass, 'public.carrier_shipments'::regclass)), '-')
                    || coalesce((select string_agg(d.description, ',' order by d.objoid) from pg_description d
                                  where d.classoid = 'pg_policy'::regclass
                                    and d.objoid in (select oid from pg_policy where polrelid in ('public.org_connections'::regclass,
                                                        'public.connection_mappings'::regclass, 'public.connection_sync_log'::regclass,
                                                        'public.integration_endpoints'::regclass, 'public.integration_deliveries'::regclass,
                                                        'public.carrier_shipments'::regclass))), '-')
                    || coalesce((select string_agg(t.tgname || t.tgenabled::text, ',' order by t.tgname) from pg_trigger t
                                  where t.tgrelid = 'public.org_connections'::regclass and not t.tgisinternal), '-')
                    || coalesce(to_regprocedure('public.tg_org_connection_identity_fixed()')::text, '-'))"
OLD_POLICY="$(q "select count(*)::text from pg_policy pol where pol.polrelid in ('public.org_connections'::regclass, 'public.connection_mappings'::regclass, 'public.connection_sync_log'::regclass, 'public.integration_endpoints'::regclass, 'public.integration_deliveries'::regclass, 'public.carrier_shipments'::regclass) and (coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')) like '%rls_orgs_with_permission%'")"
echo "local head $HEAD_NOW; rules that already ask the key set: $OLD_POLICY; file $(basename "$MIG")"
if [ "$OLD_POLICY" != "0" ]; then
  echo "needs the head before 0545 (supabase db reset --local --version <the migration before it>)"
  exit 1
fi
STATE_BEFORE="$(q "$STATE_SQL")"

# The file in three parts: before the prelude, the prelude, the rest.
# shellcheck disable=SC2016  # a literal $lock545$ dollar tag, not an expansion
P0="$(grep -n '^do \$lock545\$$' "$MIG" | head -n 1 | cut -d: -f1)"
# shellcheck disable=SC2016  # the same literal tag
P1="$(grep -n '^end \$lock545\$;$' "$MIG" | head -n 1 | cut -d: -f1)"
[ -n "$P0" ] && [ -n "$P1" ] || { echo "no lock prelude in $MIG"; exit 1; }
head -n $((P0 - 1)) "$MIG" > "$TMP/part1.sql"
sed -n "${P0},${P1}p" "$MIG" > "$TMP/prelude.sql"
tail -n +$((P1 + 1)) "$MIG" > "$TMP/part3.sql"
LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1 and 2. What the prelude takes, and that nothing comes after it ──────
{
  echo "begin;"
  cat "$TMP/part1.sql"
  echo "select 'BEFORE|' || coalesce(($LOCKS_SQL), 'none');"
  echo "select 'T0|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  cat "$TMP/prelude.sql"
  echo "select 'PRELUDE|' || coalesce(($LOCKS_SQL), 'none');"
  echo "select 'EXPECTED|' || string_agg(x, ',' order by x) from (
          select 'public.org_connections:AccessExclusiveLock' as x
          union select 'public.connection_mappings:AccessExclusiveLock'
          union select 'public.connection_sync_log:AccessExclusiveLock'
          union select 'public.integration_endpoints:AccessExclusiveLock'
          union select 'public.integration_deliveries:AccessExclusiveLock'
          union select 'public.carrier_shipments:AccessExclusiveLock'
          union select n.nspname || '.' || c.relname || ':AccessExclusiveLock'
            from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
            join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e;"
  cat "$TMP/part3.sql"
  echo "select 'T1|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  echo "select 'END|' || coalesce(($LOCKS_SQL), 'none');"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file did not run inside a transaction: $(tr '\n' ' ' < "$TMP/1.err")"
else
  BEFORE="$(sed -n 's/^BEFORE|//p' "$TMP/1.out")"
  PRELUDE="$(sed -n 's/^PRELUDE|//p' "$TMP/1.out")"
  EXPECTED="$(sed -n 's/^EXPECTED|//p' "$TMP/1.out")"
  END="$(sed -n 's/^END|//p' "$TMP/1.out")"
  NGRANTS="$(printf '%s' "$EXPECTED" | tr ',' '\n' | grep -vcE '^public\.(org_connections|connection_mappings|connection_sync_log|integration_endpoints|integration_deliveries|carrier_shipments):')"
  if [ "$BEFORE" = "none" ]; then
    ok "1a: the preflight locks no table (its deparse ran in the undone block)"
  else
    bad "1a: before the prelude the file already holds: $BEFORE"
  fi
  if [ "$NGRANTS" -lt 20 ]; then
    bad "1b control: supautils.policy_grants lists only $NGRANTS existing tables for this role here (expected 20 or more): 1b and 1c would judge the three public tables alone"
  elif [ "$PRELUDE" = "$EXPECTED" ]; then
    ok "1b: the prelude takes exactly the six integration tables and the $NGRANTS supautils.policy_grants tables ACCESS EXCLUSIVE, and nothing else"
  else
    bad "1b: the prelude took: $PRELUDE; expected: $EXPECTED"
  fi
  rels() { printf '%s' "$1" | tr ',' '\n' | sed 's/:.*//' | sort -u; }
  NEW="$(comm -13 <(rels "$PRELUDE") <(rels "$END"))"
  if [ -z "$NEW" ]; then
    ok "1c: nothing after the prelude locks a table it did not lock"
  else
    bad "1c: after the prelude the file also locked: $(printf '%s' "$NEW" | tr '\n' ' ')"
  fi
  T0="$(sed -n 's/^T0|//p' "$TMP/1.out")"
  T1="$(sed -n 's/^T1|//p' "$TMP/1.out")"
  if [ -n "$T0" ] && [ -n "$T1" ] && [ $((T1 - T0)) -lt 100 ]; then
    ok "2: the prelude to the end of the file took $((T1 - T0)) ms (the hold before commit)"
  else
    bad "2: the prelude to the end of the file took $((T1 - T0)) ms"
  fi
fi

# ── 3. An open transaction on a table the prelude needs ─────────────────
# The file's session is named so its locks can be sampled while it pauses
# between attempts (wait_event PgSleep inside the prelude).
LOCKS_OF_SLEEPING_FILE="select count(*) filter (where a.wait_event = 'PgSleep')::text || '|'
       || count(l.relation) filter (where a.wait_event = 'PgSleep')::text
  from pg_stat_activity a
  left join pg_locks l on l.pid = a.pid and l.locktype = 'relation' and l.granted
   and l.relation in (select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
                       where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema'))
 where a.application_name like '0545-lock-file-%'"
run_behind() { # run_behind <label> <holder sql> <holder seconds> <expect: fail|apply>
  local label="$1" holder="$2" secs="$3" expect="$4" app="0545-lock-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(%s);\ncommit;\n" "$app" "$holder" "$secs" \
    | "${PSQL[@]}" > "$TMP/3-$label.h.out" 2>&1 &
  local hp=$!
  if ! wait_sleeping "$app"; then bad "3 $label: the holder never reached pg_sleep"; wait "$hp"; return; fi
  local t0 t1 rc
  t0="$(now_ms)"
  { echo "set application_name = '0545-lock-file-$label';"; echo "begin;"; cat "$MIG"; echo "rollback;"; } \
    | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/3-$label.m.out" 2> "$TMP/3-$label.m.err" &
  local mp=$!
  # Sample the file's locks while it runs: whenever it is paused between
  # attempts it must hold no table lock outside the catalogs.
  local samples=0 sleeping=0 held=0 r
  while kill -0 "$mp" 2> /dev/null; do
    r="$(q "$LOCKS_OF_SLEEPING_FILE")"
    samples=$((samples + 1))
    sleeping=$((sleeping + ${r%%|*}))
    held=$((held + ${r##*|}))
    sleep 0.05
  done
  wait "$mp"
  rc=$?
  t1="$(now_ms)"
  if [ "$held" -ne 0 ]; then
    bad "3 $label: while paused between attempts the file held $held table lock(s)"
  elif [ "$expect" = "fail" ] && [ "$sleeping" -lt 1 ]; then
    bad "3 $label: never saw the file pause between attempts ($samples samples)"
  fi
  if [ "$expect" = "fail" ]; then
    if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/3-$label.m.err" && ! grep -qE '40P01|40001' "$TMP/3-$label.m.err" \
       && [ $((t1 - t0)) -ge 1500 ] && [ $((t1 - t0)) -lt 10000 ]; then
      ok "3 $label: the file retried for $((t1 - t0)) ms holding no table lock while paused ($sleeping paused samples, 0 locks), then failed 55P03 and wrote nothing"
    else
      bad "3 $label: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3-$label.m.err" | cut -c1-300)"
    fi
  else
    if [ "${label#3c}" != "$label" ]; then
      if [ $rc -eq 0 ] && [ "$sleeping" -eq 0 ] && [ $((t1 - t0)) -lt 1500 ] && ! grep -qE '55P03|40P01|40001' "$TMP/3-$label.m.err"; then
        ok "3 $label: the file ran to the end after $((t1 - t0)) ms without pausing while the holder kept its transaction open (ACCESS SHARE does not conflict with it; rolled back)"
      else
        bad "3 $label: rc $rc after $((t1 - t0)) ms, $sleeping paused samples: $(tr '\n' ' ' < "$TMP/3-$label.m.err" | cut -c1-300)"
      fi
    elif [ $rc -eq 0 ] && ! grep -qE '55P03|40P01|40001' "$TMP/3-$label.m.err"; then
      ok "3 $label: the holder let go after ${secs} s and the file retried past it, ran to the end after $((t1 - t0)) ms ($sleeping paused samples, 0 locks while paused; rolled back)"
    else
      bad "3 $label: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3-$label.m.err" | cut -c1-300)"
    fi
  fi
  # The next case must meet its own holder only.
  wait "$hp"
}
run_behind connections-reader "select count(*) from public.org_connections;" 9 fail
run_behind mappings-reader "select count(*) from public.connection_mappings;" 9 fail
run_behind sync-log-reader "select count(*) from public.connection_sync_log;" 9 fail
run_behind endpoints-reader "select count(*) from public.integration_endpoints;" 9 fail
run_behind deliveries-reader "select count(*) from public.integration_deliveries;" 9 fail
run_behind shipments-reader "select count(*) from public.carrier_shipments;" 9 fail
run_behind auth-reader "select count(*) from auth.users;" 9 fail
run_behind realtime-reader "select count(*) from realtime.subscription;" 9 fail
run_behind 3b-short-connections-reader "select count(*) from public.org_connections;" 0.6 apply
run_behind 3c-defaults-writer "update public.role_default_permissions set permission = permission where false; select count(*) from public.role_default_permissions;" 3 apply

# ── 6. While the file holds its locks, new readers wait only for the hold ─
{
  echo "set application_name = '0545-lock-migration-6';"
  echo "begin;"
  cat "$MIG"
  echo "select pg_sleep(1);"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/6m.out" 2> "$TMP/6m.err" &
BG+=("$!")
if ! wait_sleeping 0545-lock-migration-6; then
  bad "6: the migration session never reached pg_sleep: $(tr '\n' ' ' < "$TMP/6m.err")"
else
  for target in public.org_connections auth.users; do
    t0="$(now_ms)"
    R="$(printf "set lock_timeout = '3s';\nselect 'read:' || (count(*) >= 0)::text from %s;\n" "$target" | "${PSQL[@]}" 2>&1)"
    t1="$(now_ms)"
    if [ "$R" = "read:true" ] && [ $((t1 - t0)) -lt 1800 ]; then
      ok "6: a new reader of $target waited for the hold only and read after $((t1 - t0)) ms"
    else
      bad "6: a new reader of $target: $R after $((t1 - t0)) ms"
    fi
  done
  for target in public.inventory_items public.organization_members; do
    t0="$(now_ms)"
    R="$(printf "set lock_timeout = '3s';\nselect 'read:' || (count(*) >= 0)::text from %s;\n" "$target" | "${PSQL[@]}" 2>&1)"
    t1="$(now_ms)"
    if [ "$R" = "read:true" ] && [ $((t1 - t0)) -lt 500 ]; then
      ok "6: a new reader of $target did not wait for the hold (the file does not lock it) and read after $((t1 - t0)) ms"
    else
      bad "6: a new reader of $target: $R after $((t1 - t0)) ms (expected no wait)"
    fi
  done
fi
for p in "${BG[@]}"; do wait "$p" 2> /dev/null; done
BG=()
if grep -q . "$TMP/6m.err"; then bad "6: the migration session reported: $(tr '\n' ' ' < "$TMP/6m.err")"; fi

# ── 7. CONTROL: without the prelude, a reader queues behind a waiting file ─
sed -e "${P0},${P1}d" -e "s/^set lock_timeout = '900ms';$/set lock_timeout = '5s';/" "$MIG" > "$TMP/no-prelude.sql"
# shellcheck disable=SC2016  # the same literal tag
if grep -q 'do \$lock545\$' "$TMP/no-prelude.sql" || ! grep -q "^set lock_timeout = '5s';$" "$TMP/no-prelude.sql"; then
  bad "7: could not build the no-prelude control file"
else
  printf "set application_name = '0545-lock-control-holder';\nbegin;\nselect count(*) from auth.users;\nselect pg_sleep(4);\ncommit;\n" \
    | "${PSQL[@]}" > "$TMP/7.h.out" 2>&1 &
  hp=$!
  if ! wait_sleeping 0545-lock-control-holder; then
    bad "7: the auth.users holder never reached pg_sleep"
    wait "$hp"
  else
    { echo "set application_name = '0545-lock-control-file';"; echo "begin;"; cat "$TMP/no-prelude.sql"; echo "rollback;"; } \
      | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/7.m.out" 2> "$TMP/7.m.err" &
    mp=$!
    # Wait until the file is blocked on a table, then read what it holds.
    WAITING_FOR="" HELD=""
    for _ in $(seq 1 60); do
      WAITING_FOR="$(q "select string_agg(n.nspname || '.' || c.relname, ',') from pg_locks l
                          join pg_stat_activity a on a.pid = l.pid
                          join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
                         where a.application_name = '0545-lock-control-file' and l.locktype = 'relation' and not l.granted")"
      if [ -n "$WAITING_FOR" ]; then
        HELD="$(q "select string_agg(distinct n.nspname || '.' || c.relname, ',' order by n.nspname || '.' || c.relname) from pg_locks l
                     join pg_stat_activity a on a.pid = l.pid
                     join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
                    where a.application_name = '0545-lock-control-file' and l.locktype = 'relation' and l.granted
                      and c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema')")"
        break
      fi
      sleep 0.05
    done
    if [ -z "$WAITING_FOR" ]; then
      bad "7: the file never waited for auth.users (stderr: $(tr '\n' ' ' < "$TMP/7.m.err" | cut -c1-200))"
    elif [ -z "$HELD" ]; then
      bad "7: the file waited for $WAITING_FOR holding no table, so the control did not reproduce the hazard"
    else
      echo "       7: the file waits for $WAITING_FOR while holding: $HELD"
      TARGET="$(printf '%s' "$HELD" | tr ',' '\n' | grep -m 1 -xE 'public\.(org_connections|connection_mappings|connection_sync_log|integration_endpoints|integration_deliveries|carrier_shipments)' || printf '%s' "$HELD" | tr ',' '\n' | head -n 1)"
      t0="$(now_ms)"
      R="$(printf "set lock_timeout = '10s';\nselect 'read:' || (count(*) >= 0)::text from %s;\n" "$TARGET" | "${PSQL[@]}" 2>&1)"
      t1="$(now_ms)"
      if [ "$R" = "read:true" ] && [ $((t1 - t0)) -ge 1500 ]; then
        ok "7: without the prelude a new reader of $TARGET queued behind the waiting file for $((t1 - t0)) ms: the hazard is real, and the prelude removes it (cases 3 and 6)"
      else
        bad "7: a new reader of $TARGET: $R after $((t1 - t0)) ms (expected a wait of 1.5 s or more)"
      fi
    fi
    wait "$mp"
    wait "$hp"
  fi
fi

# Nothing was applied.
HEAD_AFTER="$(q "select max(version) from supabase_migrations.schema_migrations")"
STATE_AFTER="$(q "$STATE_SQL")"
if [ "$HEAD_AFTER" = "$HEAD_NOW" ] && [ "$STATE_AFTER" = "$STATE_BEFORE" ]; then
  ok "the stack is unchanged (head $HEAD_NOW, the rules, triggers and helper as before)"
else
  bad "the stack changed under the script (head $HEAD_AFTER, rules changed: $([ "$STATE_AFTER" = "$STATE_BEFORE" ] && echo no || echo yes))"
fi

if [ "$FAILS" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
  exit 0
fi
echo "$FAILS CHECK(S) FAILED"
exit 1
