#!/usr/bin/env bash
#
# Lock footprint of migration 0526 (docket B9): one CREATE FUNCTION
# (public.apply_industry_pack, plpgsql), a REVOKE, a GRANT and a COMMENT on
# it, between a catalog-only preflight and post-check. All of them write the
# catalogs only, so the file has no lock prelude.
#
#   1.  The whole file holds no lock on any table outside the catalogs.
#   2.  While another session holds ACCESS EXCLUSIVE on organizations and
#       organization_modules (stronger than any reader or writer in flight),
#       and a second one is reading organizations, the file runs to the end
#       at once: it never queues behind them, and they finish too.
#   3.  A new reader of organizations, and a new session asking for ACCESS
#       EXCLUSIVE on organizations and organization_modules, that arrive
#       while the file's transaction is still open (its changes made, not
#       yet committed) go ahead at once: nothing queues behind the file.
#   4.  A second run is refused by the preflight (55000, hint b9_preflight),
#       inside one transaction with the first, and nothing is kept.
#   5.  The stack is unchanged afterwards (every migration session rolls
#       back).
#
# Needs the head before 0526 (no function named apply_industry_pack). LOCAL
# stack only (docker container supabase_db_stockpilot unless CONTAINER names
# another). Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0526_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '0526_*.sql' 2>/dev/null | head -n 1)"
TMP="$(mktemp -d)"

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
cleanup() { wait 2> /dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0526_*.sql"; exit 1; }
STATE_SQL="select count(*) from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname = 'apply_industry_pack'"
BEFORE="$(q "$STATE_SQL")"
if [ "$BEFORE" != "0" ]; then
  echo "needs the head before 0526 (supabase db reset --local --version <the migration before 0526>); functions named apply_industry_pack: $BEFORE"
  exit 1
fi
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1. No table lock ─────────────────────────────────────────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || coalesce(($LOCKS_SQL), 'none');"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
elif [ "$(sed -n 's/^END|//p' "$TMP/1.out")" = "none" ]; then
  ok "1: the whole file holds no lock on any table outside the catalogs"
else
  bad "1: the file holds: $(sed -n 's/^END|//p' "$TMP/1.out")"
fi

# ── 2. Never queues behind the strongest table lock, or a reader ─────────
holders=()
hold() { # hold <label> <sql>
  local app="0526-lock-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(4);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" "$2" \
    | "${PSQL[@]}" > "$TMP/2-$1.out" 2>&1 &
  holders+=($!)
  wait_sleeping "$app" || bad "2 $1: the holder never reached pg_sleep"
}
hold reader "select count(*) from public.organizations;"
hold exclusive "lock table public.organization_modules in access exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/2.m.out" 2> "$TMP/2.m.err"
rc=$?
t1="$(now_ms)"
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1500 ]; then
  ok "2a: with a reader of organizations and ACCESS EXCLUSIVE held on organization_modules, the file ran to the end in $((t1 - t0)) ms (rolled back)"
else
  bad "2a: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2.m.err" | cut -c1-300)"
fi
for p in "${holders[@]}"; do wait "$p"; done
for f in "$TMP"/2-*.out; do
  if grep -q 'HOLDER_DONE' "$f"; then ok "2a: $(basename "$f" .out) finished"; else bad "2a: $(basename "$f" .out) did not finish: $(tr '\n' ' ' < "$f" | cut -c1-200)"; fi
done
# organizations itself under ACCESS EXCLUSIVE: the preflight names the table,
# its policies and its columns, and reads only the catalogs for them.
holders=()
hold orgs-exclusive "lock table public.organizations in access exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/2b.m.out" 2> "$TMP/2b.m.err"
rc=$?
t1="$(now_ms)"
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1500 ]; then
  ok "2b: with ACCESS EXCLUSIVE held on organizations, the file ran to the end in $((t1 - t0)) ms (rolled back)"
else
  bad "2b: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2b.m.err" | cut -c1-300)"
fi
for p in "${holders[@]}"; do wait "$p"; done
if grep -q 'HOLDER_DONE' "$TMP/2-orgs-exclusive.out"; then ok "2b: orgs-exclusive finished"; else bad "2b: the holder did not finish"; fi

# ── 3. Nothing queues behind the file ────────────────────────────────────
{ echo "set application_name = '0526-migration';"; echo "begin;"; cat "$MIG"; echo "select pg_sleep(3);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/3.m.out" 2> "$TMP/3.m.err" &
mpid=$!
if wait_sleeping "0526-migration"; then
  t0="$(now_ms)"
  n="$(q "select count(*) from public.organizations" 2> "$TMP/3.r.err")"
  rrc=$?
  w="$(q "begin; lock table public.organizations, public.organization_modules in access exclusive mode nowait; rollback; select 'locked'" 2> "$TMP/3.w.err")"
  wrc=$?
  t1="$(now_ms)"
  if [ $rrc -eq 0 ] && [ -n "$n" ] && [ $wrc -eq 0 ] && [ "$w" = "locked" ] && [ $((t1 - t0)) -lt 1000 ]; then
    ok "3: while the file's transaction was open with its changes made, a new reader read organizations and a new session took ACCESS EXCLUSIVE NOWAIT on organizations and organization_modules, in $((t1 - t0)) ms"
  else
    bad "3: reader rc $rrc, locker rc $wrc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3.r.err" | cut -c1-150) $(tr '\n' ' ' < "$TMP/3.w.err" | cut -c1-150)"
  fi
else
  bad "3: the file never reached its pause: $(tr '\n' ' ' < "$TMP/3.m.err" | cut -c1-300)"
fi
wait "$mpid"

# ── 4. A second run is refused, and nothing is kept ──────────────────────
{ echo "begin;"; cat "$MIG"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/4.out" 2> "$TMP/4.err"
rc=$?
if [ $rc -ne 0 ] && grep -q '55000' "$TMP/4.err" && grep -q 'b9_preflight' "$TMP/4.err" \
   && grep -q 'already exists' "$TMP/4.err"; then
  ok "4: a second run in the same transaction is refused by the preflight (55000, b9_preflight)"
else
  bad "4: rc $rc: $(tr '\n' ' ' < "$TMP/4.err" | cut -c1-300)"
fi

# ── 5. Unchanged ─────────────────────────────────────────────────────────
AFTER="$(q "$STATE_SQL")"
if [ "$AFTER" = "$BEFORE" ]; then
  ok "5: the stack is unchanged (no function named apply_industry_pack)"
else
  bad "5: the stack changed: $AFTER function(s) named apply_industry_pack"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
