#!/usr/bin/env bash
#
# Timing of a write with and without the recording triggers of migration 0562.
# Each variant runs in its own transaction that is rolled back (a fresh copy of
# the same rows, so dead rows of one variant never slow another), on a LOCAL
# stack only (docker container supabase_db_stockpilot by default;
# CONTAINER=<name> for another local stack), with made-up rows. The variants
# run in the order A B C C B A:
#   A  an admin's token, the eight recording triggers present
#   B  the same, the eight recording triggers dropped inside the transaction
#      (the cost the file adds is A minus B)
#   C  the service role, the triggers present (they do not run: WHEN is false,
#      but the statement triggers capture their transition tables)
#   D  the service role, the eight recording triggers dropped (the base of C)
# For each statement shape it times N repetitions, each undone, and prints
# milliseconds per repetition:
#   single   one member's delivery driver flag set and cleared (2 statements)
#   bulk-flag one statement setting the driver flag of 500 members
#   bulk-del  one statement removing 500 members
#   assign   100 assignments inserted by one statement, then deleted by one
#   override 50 permission exceptions inserted by one statement, then deleted by one
#
# Usage: bash scripts/db-concurrency/0562_recorded_write_timing.sh [N]
set -uo pipefail
CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
N="${1:-30}"
run() { # run <label> <role> <drop triggers: 0|1>
  docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At -v n="$N" -v role="$2" -v off="$3" -v label="$1" <<'SQL'
begin;
set local client_min_messages = warning;
insert into auth.users (id, email, raw_user_meta_data)
  select ('63100000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'timing' || g || '@s107.test', '{}'::jsonb from generate_series(0, 500) g;
insert into public.organizations (id, name, slug) values ('63100000-0000-0000-0000-00000000000a', 'S107 Timing', 's107-timing');
insert into public.organization_members (organization_id, user_id, role, accepted_at)
  select '63100000-0000-0000-0000-00000000000a', ('63100000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid,
         case when g = 0 then 'admin' else 'staff' end, now() from generate_series(0, 500) g;
insert into public.warehouses (id, organization_id, name, code, status)
  values ('63100000-0000-0000-0000-0000000000d1', '63100000-0000-0000-0000-00000000000a', 'S107 T', 'WH-S107T', 'active');

create function pg_temp.undo(p_sql text, p_ms out numeric) language plpgsql as $$
declare t0 timestamptz;
begin
  begin
    t0 := clock_timestamp();
    execute p_sql;
    p_ms := extract(epoch from clock_timestamp() - t0) * 1000;
    raise exception using errcode = 'XXT07', message = 'undo';
  exception when sqlstate 'XXT07' then null;
  end;
end $$;
create function pg_temp.bench(p_role text, p_n int) returns text language plpgsql as $$
declare
  t_s numeric := 0; t_f numeric := 0; t_d numeric := 0; t_a numeric := 0; t_o numeric := 0; i int; x numeric;
  adm text := '63100000-0000-0000-0000-000000000000';
begin
  perform set_config('request.jwt.claims', case when p_role = 'authenticated' then '{"sub":"' || adm || '","role":"authenticated","aal":"aal1"}' else '{"role":"service_role"}' end, true);
  perform set_config('request.jwt.claim.sub', case when p_role = 'authenticated' then adm else '' end, true);
  execute 'set local role ' || quote_ident(p_role);
  for i in 1..p_n loop
    x := (pg_temp.undo($q$update public.organization_members set is_delivery_driver = true where user_id = '63100000-0000-0000-0000-000000000001';
                          update public.organization_members set is_delivery_driver = false where user_id = '63100000-0000-0000-0000-000000000001'$q$)); t_s := t_s + x;
    x := (pg_temp.undo($q$update public.organization_members set is_delivery_driver = true where role = 'staff'$q$)); t_f := t_f + x;
    x := (pg_temp.undo($q$delete from public.organization_members where role = 'staff'$q$)); t_d := t_d + x;
    x := (pg_temp.undo($q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary)
                          select organization_id, user_id, '63100000-0000-0000-0000-0000000000d1', true from public.organization_members where role = 'staff' and user_id < '63100000-0000-0000-0000-000000000101';
                          delete from public.user_warehouse_assignments where warehouse_id = '63100000-0000-0000-0000-0000000000d1'$q$)); t_a := t_a + x;
    x := (pg_temp.undo($q$insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
                          select '63100000-0000-0000-0000-00000000000a', '63100000-0000-0000-0000-000000000001', 'x:p' || g, false from generate_series(1, 50) g;
                          delete from public.user_permission_overrides where user_id = '63100000-0000-0000-0000-000000000001'$q$)); t_o := t_o + x;
  end loop;
  execute 'reset role';
  return format('%s: single %s ms, bulk-flag(500) %s ms, bulk-del(500) %s ms, assign(100+del) %s ms, override(50+del) %s ms (per repetition)',
                p_role, round(t_s / p_n, 2), round(t_f / p_n, 2), round(t_d / p_n, 2), round(t_a / p_n, 2), round(t_o / p_n, 2));
end $$;

select set_config('s107.off', :'off', true);
do $r$
begin
  if current_setting('s107.off') = '1' then
    drop trigger trg_zz_record_member_removed on public.organization_members;
    drop trigger trg_zz_record_member_flags_changed on public.organization_members;
    drop trigger trg_zz_record_assignments_added on public.user_warehouse_assignments;
    drop trigger trg_zz_record_assignments_changed on public.user_warehouse_assignments;
    drop trigger trg_zz_record_assignments_removed on public.user_warehouse_assignments;
    drop trigger trg_zz_record_overrides_added on public.user_permission_overrides;
    drop trigger trg_zz_record_overrides_changed on public.user_permission_overrides;
    drop trigger trg_zz_record_overrides_removed on public.user_permission_overrides;
  end if;
end $r$;
select :'label' || ' ' || pg_temp.bench(:'role', :n);
rollback;
SQL
}
echo "N = $N repetitions per statement shape and variant; A = admin token with the triggers, B = admin token with the triggers dropped (base), C = service role (triggers present, not run), D = service role with the triggers dropped"
for v in "A|with the triggers|authenticated|0" "B|triggers dropped  |authenticated|1" "C|service role       |service_role|0" "D|service, dropped   |service_role|1" "D|service, dropped   |service_role|1" "C|service role       |service_role|0" "B|triggers dropped  |authenticated|1" "A|with the triggers|authenticated|0"; do
  IFS='|' read -r k lab role off <<< "$v"
  run "$k $lab" "$role" "$off"
done
