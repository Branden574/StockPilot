#!/usr/bin/env bash
#
# Two-session checks of held files (supabase/migrations/*_held_uploads.sql).
# A finalize may be retried or doubled, one account may upload many refused
# files at once, the retention job may overlap itself, and two admins may
# press Release and Remove on one file at once while the job runs. This
# proves, with real sessions:
#
#   1. Twenty holds of the same object at once: one row, one history row; one
#      answer says it was new and nineteen answer the same row.
#   2. Thirty holds of different objects by one account at once: exactly
#      twenty held, ten refused uploader_cap, and the day's count says ten.
#   3. Two retention claims overlap: while the first holds its transaction
#      open, the second answers busy at once and claims nothing; after the
#      first commits, a third claims nothing (every due file is claimed once).
#   4. Twenty Release and Remove presses on one file at once: exactly one
#      claims it, nineteen are told busy.
#   5. A release claim and the retention claim on one due file, both ways
#      round: while the release holds the row, the purge skips it at once;
#      while the purge holds it, the release waits and is told busy.
#   6. The ROLLBACK block, read out of the migration file and run in a
#      transaction that is always rolled back: it refuses while a file is held,
#      and while an object is in the bucket with nothing held; with neither,
#      it drops everything and the bucket row.
#   7. A hold for an organization whose deletion is in progress waits for it
#      BEFORE the cap lock: a hold for another organization meanwhile answers
#      at once. When the deletion is undone the waiting hold is held; when it
#      commits, the waiting hold is answered unknown_organization (no 23503).
#
# LOCAL stack only (docker container supabase_db_stockpilot by default;
# CONTAINER=<name> for another local stack, the migration scratch stack is
# supabase_db_spmig). It needs the head at or after this migration. Every
# organization, account and object it writes is made up and carries the
# namespace a0483900; all of them are removed at the end (the held rows and
# their history with their guards switched off for that one transaction, as
# the owner: no API role can remove one).
# Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0483_held_uploads_race.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
HERE="$(cd "$(dirname "$0")" && pwd)"
MIGRATION="$(ls "$HERE"/../../supabase/migrations/*_held_uploads.sql 2>/dev/null | head -1)"
TMP="$(mktemp -d)"
FAILS=0
ok()  { printf 'ok     %s\n' "$*"; }
bad() { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q()   { docker exec -i "$CONTAINER" psql -U postgres -X -q -At -c "$1" 2>&1; }
# qa <application_name> <sql>: one session with a name pg_stat_activity shows.
qa()  { docker exec -i -e PGAPPNAME="$1" "$CONTAINER" psql -U postgres -X -q -At -c "$2" 2>&1; }
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }
wait_for() { # <application_name> <wait_event>
  local _ n
  for _ in $(seq 1 100); do
    n="$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event = '$2'")"
    [ "$n" = "1" ] && return 0
    sleep 0.1
  done
  return 1
}
waits_on_lock() { # <application_name>: is that session waiting for a lock now?
  [ "$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event_type = 'Lock'")" = "1" ]
}
wait_lock() { # <application_name>
  local _
  for _ in $(seq 1 50); do
    waits_on_lock "$1" && return 0
    sleep 0.05
  done
  return 1
}
SVC="set local role service_role;"

ORG=a0483900-0000-0000-0000-0000000000a1
ORG2=a0483900-0000-0000-0000-0000000000a2
ORG3=a0483900-0000-0000-0000-0000000000a3
UP1=a0483900-0000-0000-0000-0000000000d1
UP2=a0483900-0000-0000-0000-0000000000d2
UP3=a0483900-0000-0000-0000-0000000000d3
ADM=a0483900-0000-0000-0000-0000000000e1

ref() { # <text> -> SHA-256 hex, as the server computes object_ref
  printf '%s' "$1" | shasum -a 256 | cut -d' ' -f1
}
xid() { # <n> -> a made-up lower-case uuid of this script
  printf 'a0483900-0000-4000-8000-%012x' "$1"
}

cleanup() {
  q "begin;
     alter table public.held_upload_events disable trigger held_upload_events_guard;
     alter table public.held_uploads disable trigger held_uploads_guard;
     delete from public.held_upload_events
      where held_upload_id in (select id from public.held_uploads where organization_id = '$ORG'
                                  or uploaded_by::text like 'a0483900-%');
     delete from public.held_uploads where organization_id = '$ORG' or uploaded_by::text like 'a0483900-%';
     alter table public.held_uploads enable trigger held_uploads_guard;
     alter table public.held_upload_events enable trigger held_upload_events_guard;
     commit;
     delete from public.organizations where id::text like 'a0483900-%';
     delete from auth.users where id::text like 'a0483900-%';" >/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

if [ "$(q "select to_regprocedure('public.held_upload_purge_claim(integer)') is not null")" != "t" ]; then
  echo "the stack has no 0483: apply the migrations first" >&2
  exit 2
fi
if [ -z "$MIGRATION" ]; then
  echo "the migration file is not next to this script" >&2
  exit 2
fi
if [ "$(q "select count(*) from public.held_uploads where state = 'held' and organization_id is distinct from '$ORG'")" != "0" ] \
   || [ "$(q "select count(*) from storage.objects where bucket_id = 'held-uploads'")" != "0" ]; then
  echo "the stack holds files or objects that are not this script's: run it on a stack of its own" >&2
  exit 2
fi
cleanup
TMP="$(mktemp -d)"

q "
insert into auth.users (id, email, raw_user_meta_data) values
  ('$UP1', 'held-race-one@test.local', '{\"full_name\": \"Held Race One\"}'::jsonb),
  ('$UP2', 'held-race-two@test.local', '{\"full_name\": \"Held Race Two\"}'::jsonb),
  ('$UP3', 'held-race-three@test.local', '{\"full_name\": \"Held Race Three\"}'::jsonb),
  ('$ADM', 'held-race-admin@test.local', '{\"full_name\": \"Held Race Admin\"}'::jsonb);
insert into public.organizations (id, name, slug) values
  ('$ORG', 'Held Race Org', 'a0483900-race'),
  ('$ORG2', 'Held Race Org Two', 'a0483900-race-two'),
  ('$ORG3', 'Held Race Org Three', 'a0483900-race-three');" >/dev/null

hold() { # <uploader> <object_ref> [key] -> the SQL of one hold as service_role
  local key="null"
  [ -n "${3:-}" ] && key="'$3'"
  printf "begin; %s select public.held_upload_record('%s', 'po_attachment', 'pdf', 1000, 'upload_wrong_type', '%s', '%s', %s); commit;" \
    "$SVC" "$ORG" "$1" "$2" "$key"
}
hold_in() { # <organization> <uploader> <object_ref> -> the same, in another organization, with no key
  printf "begin; %s select public.held_upload_record('%s', 'po_attachment', 'pdf', 1000, 'upload_wrong_type', '%s', '%s', null); commit;" \
    "$SVC" "$1" "$2" "$3"
}

# ── 1. Twenty holds of one object at once. ──
R1="$(ref 'race-object-one')"
for i in $(seq 1 20); do
  qa "held_same_$i" "$(hold "$UP2" "$R1")" > "$TMP/same.$i" &
done
wait
r="$(python3 - "$TMP" <<'PY'
import glob, json, sys
new = already = other = 0
ids = set()
for f in glob.glob(sys.argv[1] + '/same.*'):
    try:
        a = json.loads(open(f).read().strip())
    except Exception:
        other += 1
        continue
    if a.get('held') is not True:
        other += 1
        continue
    ids.add(a['id'])
    if a['already_held']:
        already += 1
    else:
        new += 1
print(new, already, other, len(ids))
PY
)"
rows="$(q "select count(*) || ':' || (select count(*) from public.held_upload_events e join public.held_uploads h on h.id = e.held_upload_id where h.object_ref = '$R1') from public.held_uploads where object_ref = '$R1'")"
if [ "$r" = "1 19 0 1" ] && [ "$rows" = "1:1" ]; then
  ok "1. twenty holds of one object at once: one row and one history row; one answer new, nineteen the same row"
else
  bad "1. twenty holds of one object at once: new/already/other/ids '$r', rows:history '$rows' (want '1 19 0 1', '1:1')"
fi

# ── 2. Thirty holds by one account at once. ──
for i in $(seq 1 30); do
  qa "held_many_$i" "$(hold "$UP1" "$(ref "race-object-many-$i")")" > "$TMP/many.$i" &
done
wait
r="$(python3 - "$TMP" <<'PY'
import glob, json, sys
held = cap = other = 0
for f in glob.glob(sys.argv[1] + '/many.*'):
    try:
        a = json.loads(open(f).read().strip())
    except Exception:
        other += 1
        continue
    if a.get('held') is True and not a['already_held']:
        held += 1
    elif a.get('refused') == 'uploader_cap':
        cap += 1
    else:
        other += 1
print(held, cap, other)
PY
)"
rows="$(q "select (select count(*) from public.held_uploads where uploaded_by = '$UP1' and state = 'held') || ':' ||
               coalesce((select refused from public.held_upload_refusals where organization_id = '$ORG' and reason = 'uploader_cap'
                          and day = (now() at time zone 'UTC')::date), 0)")"
if [ "$r" = "20 10 0" ] && [ "$rows" = "20:10" ]; then
  ok "2. thirty holds by one account at once: exactly twenty held, ten refused uploader_cap, counted ten"
else
  bad "2. thirty holds by one account at once: held/cap/other '$r', rows:count '$rows' (want '20 10 0', '20:10')"
fi

# Make five of the account's files due (their guard off for that one statement).
q "begin;
   alter table public.held_uploads disable trigger held_uploads_guard;
   update public.held_uploads set held_at = now() - interval '40 days'
    where id in (select id from public.held_uploads where uploaded_by = '$UP1' and state = 'held' order by id limit 5);
   alter table public.held_uploads enable trigger held_uploads_guard;
   commit;" >/dev/null

# ── 3. Two retention claims overlap. ──
PURGE="$SVC select public.held_upload_purge_claim(100);"
qa held_purge_a "begin; $PURGE select pg_sleep(3); commit;" > "$TMP/purge.a" &
A=$!
if wait_for held_purge_a PgSleep; then
  t0="$(now_ms)"
  qa held_purge_b "begin; $PURGE commit;" > "$TMP/purge.b"
  t1="$(now_ms)"
  wait "$A"
  qa held_purge_c "begin; $PURGE commit;" > "$TMP/purge.c"
  r="$(python3 - "$TMP" <<'PY'
import json, sys
d = sys.argv[1]
a = json.loads(open(d + '/purge.a').read().strip().split('\n')[0])
b = json.loads(open(d + '/purge.b').read().strip())
c = json.loads(open(d + '/purge.c').read().strip())
print(len(a['claimed']), b['busy'], len(b['claimed']), c['busy'], len(c['claimed']))
PY
)"
  if [ "$r" = "5 True 0 False 0" ] && [ $((t1 - t0)) -lt 1500 ]; then
    ok "3. overlapping retention claims: the first claimed 5, the second answered busy in $((t1 - t0)) ms with nothing, a third after the commit nothing"
  else
    bad "3. overlapping retention claims: got '$r' (want '5 True 0 False 0'), the second took $((t1 - t0)) ms"
  fi
else
  bad "3. the first retention claim never reached its sleep"
  wait "$A"
fi

# ── 4. Twenty Release and Remove presses on one file at once. ──
K4="$ORG/$(xid 1)/$(xid 2).pdf"
R4="$(ref "po-attachments/$K4")"
F4="$(q "begin; $SVC select public.held_upload_record('$ORG', 'po_attachment', 'pdf', 1000, 'upload_wrong_type', '$UP2', '$R4', '$K4') ->> 'id'; commit;")"
for i in $(seq 1 20); do
  action=release
  [ $((i % 2)) = 0 ] && action=remove
  qa "held_press_$i" "begin; $SVC select public.held_upload_claim('$F4', '$action', '$ADM'); commit;" > "$TMP/press.$i" &
done
wait
r="$(python3 - "$TMP" <<'PY'
import glob, json, sys
claimed = busy = other = 0
for f in glob.glob(sys.argv[1] + '/press.*'):
    try:
        a = json.loads(open(f).read().strip())
    except Exception:
        other += 1
        continue
    if a.get('claimed') is True:
        claimed += 1
    elif a.get('refused') == 'busy':
        busy += 1
    else:
        other += 1
print(claimed, busy, other)
PY
)"
if [ "$r" = "1 19 0" ]; then
  ok "4. twenty Release and Remove presses on one file at once: one claimed it, nineteen were told busy"
else
  bad "4. twenty presses at once: claimed/busy/other '$r' (want '1 19 0')"
fi

# ── 5. A release claim and the retention claim on one due file. ──
due_file() { # <n> -> the id of a new releasable file of UP3, held 40 days ago
  local k r id
  k="$ORG/$(xid "$1")/$(xid $(($1 + 1))).pdf"
  r="$(ref "po-attachments/$k")"
  id="$(q "begin; $SVC select public.held_upload_record('$ORG', 'po_attachment', 'pdf', 1000, 'upload_wrong_type', '$UP3', '$r', '$k') ->> 'id'; commit;")"
  q "begin;
     alter table public.held_uploads disable trigger held_uploads_guard;
     update public.held_uploads set held_at = now() - interval '40 days' where id = '$id';
     alter table public.held_uploads enable trigger held_uploads_guard;
     commit;" >/dev/null
  echo "$id"
}
F5="$(due_file 10)"
qa held_rel_a "begin; $SVC select public.held_upload_claim('$F5', 'release', '$ADM') ->> 'claimed'; select pg_sleep(2); commit;" > "$TMP/rel.a" &
A=$!
if wait_for held_rel_a PgSleep; then
  t0="$(now_ms)"
  qa held_purge_d "begin; $PURGE commit;" > "$TMP/purge.d"
  t1="$(now_ms)"
  wait "$A"
  qa held_purge_e "begin; $PURGE commit;" > "$TMP/purge.e"
  r="$(python3 - "$TMP" "$F5" <<'PY'
import json, sys
d, f5 = sys.argv[1], sys.argv[2]
dd = json.loads(open(d + '/purge.d').read().strip())
e = json.loads(open(d + '/purge.e').read().strip())
print(open(d + '/rel.a').read().strip().split('\n')[0], f5 in [x['id'] for x in dd['claimed']], f5 in [x['id'] for x in e['claimed']])
PY
)"
  if [ "$r" = "true False False" ] && [ $((t1 - t0)) -lt 1500 ]; then
    ok "5a. while a release holds a due file, the retention claim skips it at once ($((t1 - t0)) ms), and after the commit skips its live claim"
  else
    bad "5a. release before purge: '$r' (want 'true False False'), the purge took $((t1 - t0)) ms"
  fi
else
  bad "5a. the release claim never reached its sleep"
  wait "$A"
fi
F6="$(due_file 20)"
# (Shorter than the claim's own 2 s lock wait, so the release waits and is answered, not timed out.)
qa held_purge_f "begin; $PURGE select pg_sleep(1.5); commit;" > "$TMP/purge.f" &
A=$!
if wait_for held_purge_f PgSleep; then
  t0="$(now_ms)"
  qa held_rel_b "begin; $SVC select public.held_upload_claim('$F6', 'release', '$ADM'); commit;" > "$TMP/rel.b"
  t1="$(now_ms)"
  wait "$A"
  r="$(python3 - "$TMP" "$F6" <<'PY'
import json, sys
d, f6 = sys.argv[1], sys.argv[2]
f = json.loads(open(d + '/purge.f').read().strip().split('\n')[0])
b = json.loads(open(d + '/rel.b').read().strip())
print(f6 in [x['id'] for x in f['claimed']], b.get('refused'), b.get('busy_action'))
PY
)"
  if [ "$r" = "True busy purge" ] && [ $((t1 - t0)) -ge 900 ]; then
    ok "5b. while the retention claim holds a due file, a release waits ($((t1 - t0)) ms) and is told busy (purge)"
  else
    bad "5b. purge before release: '$r' (want 'True busy purge'), the release waited $((t1 - t0)) ms"
  fi
else
  bad "5b. the retention claim never reached its sleep"
  wait "$A"
fi

# ── 6. The ROLLBACK block, always rolled back. ──
python3 - "$MIGRATION" > "$TMP/rollback.sql" <<'PY'
import re, sys
lines = open(sys.argv[1]).read().split('\n')
start = next(i for i, l in enumerate(lines) if l.startswith('-- ── ROLLBACK'))
body = [l[len('--   '):] for l in lines[start:] if l.startswith('--   ')]
body = [l for l in body if l.strip() not in ('begin;', 'commit;')]
print('\n'.join(body))
PY
if ! grep -q 'held_uploads_rollback_refused' "$TMP/rollback.sql" || ! grep -q 'delete from storage.buckets' "$TMP/rollback.sql"; then
  bad "6. the ROLLBACK block could not be read out of $MIGRATION"
else
  RB="$(cat "$TMP/rollback.sql")"
  out="$(q "begin; $RB rollback;")"
  if printf '%s' "$out" | grep -q 'held_uploads_rollback_refused'; then
    ok "6a. the rollback refuses while files are held"
  else
    bad "6a. the rollback with files held: '$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-300)'"
  fi
  CLOSE_ALL="alter table public.held_uploads disable trigger held_uploads_guard;
    update public.held_uploads set state = 'removed', closed_at = now(), closed_by = '$ADM',
           claim_id = null, claim_action = null, claimed_at = null
     where state = 'held';
    alter table public.held_uploads enable trigger held_uploads_guard;"
  out="$(q "begin; $CLOSE_ALL insert into storage.objects (bucket_id, name) values ('held-uploads', '$(xid 99)'); $RB rollback;")"
  if printf '%s' "$out" | grep -q 'held_uploads_rollback_refused'; then
    ok "6b. the rollback refuses while an object is in the bucket, though nothing is held"
  else
    bad "6b. the rollback with an object in the bucket: '$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-300)'"
  fi
  out="$(q "begin; $CLOSE_ALL $RB
    select coalesce(to_regclass('public.held_uploads')::text, 'gone') || ':' ||
           coalesce(to_regclass('public.held_upload_events')::text, 'gone') || ':' ||
           coalesce(to_regprocedure('public.held_upload_record(uuid, text, text, bigint, text, uuid, text, text)')::text, 'gone') || ':' ||
           (select count(*) from storage.buckets where id = 'held-uploads') || ':' ||
           (select count(*) from pg_proc where proname like '%held\_upload%');
    rollback;")"
  if [ "$(printf '%s' "$out" | tail -1)" = "gone:gone:gone:0:0" ]; then
    ok "6c. with nothing held and the bucket empty, the rollback drops every table and function and the bucket row (then rolled back)"
  else
    bad "6c. the rollback with nothing held: '$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-300)'"
  fi
  if [ "$(q "select to_regclass('public.held_uploads') is not null and exists (select 1 from storage.buckets where id = 'held-uploads')")" = "t" ]; then
    ok "6d. (and everything is still there)"
  else
    bad "6d. the rollback checks left the stack changed"
  fi
fi

# ── 7. A hold for an organization being deleted waits before the cap lock. ──
# (The deletion holds its row 1.5 s, under the hold's own 2 s lock wait.)
qa held_orgdel_a "begin; delete from public.organizations where id = '$ORG2'; select pg_sleep(1.5); rollback;" > "$TMP/orgdel.a" &
A=$!
if wait_for held_orgdel_a PgSleep; then
  t0="$(now_ms)"
  qa held_orgwait_b "$(hold_in "$ORG2" "$UP2" "$(ref 'race-object-org-two')")" > "$TMP/orgwait.b" &
  B=$!
  if wait_lock held_orgwait_b; then
    t1="$(now_ms)"
    qa held_free_c "$(hold "$UP3" "$(ref 'race-object-free')")" > "$TMP/free.c"
    t2="$(now_ms)"
    if waits_on_lock held_orgwait_b; then still=waiting; else still=done; fi
    wait "$B"
    t3="$(now_ms)"
    wait "$A"
    r="$(python3 - "$TMP" <<'PY'
import json, sys
d = sys.argv[1]
b = json.loads(open(d + '/orgwait.b').read().strip())
c = json.loads(open(d + '/free.c').read().strip())
print(b.get('held'), b.get('refused'), c.get('held'), c.get('refused'))
PY
)"
    if [ "$r" = "True None True None" ] && [ "$still" = "waiting" ] && [ $((t2 - t1)) -lt 1000 ] && [ $((t3 - t0)) -ge 900 ]; then
      ok "7a. a hold for an organization being deleted waits ($((t3 - t0)) ms) before the cap lock; a hold elsewhere meanwhile answered in $((t2 - t1)) ms; the deletion undone, the waiting hold is held"
    else
      bad "7a. hold during an organization's deletion: '$r' (want 'True None True None'), other hold $((t2 - t1)) ms while the first was $still, the first took $((t3 - t0)) ms"
    fi
  else
    bad "7a. the hold for the organization being deleted never waited for its row"
    wait "$B"
    wait "$A"
  fi
else
  bad "7a. the organization's deletion never reached its sleep"
  wait "$A"
fi
qa held_orgdel_d "begin; delete from public.organizations where id = '$ORG3'; select pg_sleep(1); commit;" > "$TMP/orgdel.d" &
A=$!
if wait_for held_orgdel_d PgSleep; then
  qa held_orgwait_e "$(hold_in "$ORG3" "$UP2" "$(ref 'race-object-org-three')")" > "$TMP/orgwait.e"
  wait "$A"
  r="$(python3 - "$TMP" <<'PY'
import json, sys
try:
    e = json.loads(open(sys.argv[1] + '/orgwait.e').read().strip())
    print(e.get('held'), e.get('refused'))
except Exception:
    print('error:', open(sys.argv[1] + '/orgwait.e').read().strip().replace('\n', ' ')[:200])
PY
)"
  if [ "$r" = "False unknown_organization" ]; then
    ok "7b. a hold that waited for an organization's deletion that then committed is answered unknown_organization (no 23503)"
  else
    bad "7b. hold after a committed organization deletion: '$r' (want 'False unknown_organization')"
  fi
else
  bad "7b. the organization's deletion never reached its sleep"
  wait "$A"
fi

cleanup
TMP="$(mktemp -d)"
left="$(q "select (select count(*) from public.held_uploads where organization_id::text like 'a0483900-%' or uploaded_by::text like 'a0483900-%')
             + (select count(*) from public.held_upload_refusals where organization_id::text like 'a0483900-%')
             + (select count(*) from public.organizations where id::text like 'a0483900-%')
             + (select count(*) from auth.users where id::text like 'a0483900-%')")"
if [ "$left" = "0" ]; then ok "the made-up rows are gone"; else bad "$left made-up rows are left"; fi

if [ "$FAILS" -eq 0 ]; then echo "all checks passed"; exit 0; fi
echo "$FAILS check(s) failed"
exit 1
