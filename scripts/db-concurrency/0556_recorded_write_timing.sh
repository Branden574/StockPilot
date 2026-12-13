#!/usr/bin/env bash
#
# Timing of a write with and without the recording triggers of migration 0556.
# Each variant runs in its own transaction that is rolled back (a fresh copy of the same rows, so dead rows
# of one variant never slow another), on a LOCAL stack only
# (docker container supabase_db_stockpilot by default; CONTAINER=<name> for
# another local stack), with made-up rows. The variants run in the order A B C C B A. For each of four statements it times
# N repetitions as the member's own role (the trigger records), as the service
# role (the trigger's WHEN is false: it does not run), and as the member with
# every recording trigger made WHEN (false) as the prepared revert does (the
# base cost). It prints milliseconds per statement and the difference.
#
# Usage: bash scripts/db-concurrency/0556_recorded_write_timing.sh [N]
set -uo pipefail
CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
N="${1:-2000}"
run() { # run <label> <role> <tag> <false-triggers: 0|1>
  docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At -v n="$N" -v role="$2" -v tag="$3" -v off="$4" -v label="$1" <<'SQL'
begin;
set local client_min_messages = warning;
insert into auth.users (id, email, raw_user_meta_data) values ('56100000-0000-0000-0000-0000000000a1', 'timing@s122.test', '{}'::jsonb);
insert into public.organizations (id, name, slug) values ('56100000-0000-0000-0000-00000000000a', 'S122 Timing', 's122-timing');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses)
  values ('56100000-0000-0000-0000-00000000000a', '56100000-0000-0000-0000-0000000000a1', 'manager', now(), true);
insert into public.warehouses (id, organization_id, name, code, status)
  values ('56100000-0000-0000-0000-0000000000d1', '56100000-0000-0000-0000-00000000000a', 'S122 T', 'WH-S122T', 'active');
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, item_type)
  values ('56100000-0000-0000-0000-0000000000e1', '56100000-0000-0000-0000-00000000000a', '56100000-0000-0000-0000-0000000000d1', 'S122-T', 'Timing item', 0, 'active', 'asset');
insert into public.customers (id, organization_id, name) values ('56100000-0000-0000-0000-000000000501', '56100000-0000-0000-0000-00000000000a', 'S122 T customer');
insert into public.schedule_events (id, organization_id, title, starts_at, warehouse_id, created_by)
  values ('56100000-0000-0000-0000-000000000401', '56100000-0000-0000-0000-00000000000a', 'S122 T event', now() + interval '1 day', '56100000-0000-0000-0000-0000000000d1', '56100000-0000-0000-0000-0000000000a1');
insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id, current_status)
  select '56100000-0000-0000-0000-00000000000a', '56100000-0000-0000-0000-0000000000e1', 'T-' || g, '56100000-0000-0000-0000-0000000000d1', 'available' from generate_series(1, 50) g;

create function pg_temp.bench(p_role text, p_n int, p_tag text) returns text language plpgsql as $$
declare t0 timestamptz; t_c numeric; t_e numeric; t_s numeric; t_i numeric; i int;
begin
  perform set_config('request.jwt.claims', '{"sub":"56100000-0000-0000-0000-0000000000a1","role":"authenticated","aal":"aal1"}', true);
  perform set_config('request.jwt.claim.sub', '56100000-0000-0000-0000-0000000000a1', true);
  execute 'set local role ' || quote_ident(p_role);
  t0 := clock_timestamp();
  for i in 1..p_n loop update public.customers set notes = 'n' || i where id = '56100000-0000-0000-0000-000000000501'; end loop;
  t_c := extract(epoch from clock_timestamp() - t0) * 1000;
  t0 := clock_timestamp();
  for i in 1..p_n loop update public.schedule_events set status = case when i % 2 = 0 then 'scheduled' else 'completed' end where id = '56100000-0000-0000-0000-000000000401'; end loop;
  t_e := extract(epoch from clock_timestamp() - t0) * 1000;
  t0 := clock_timestamp();
  for i in 1..p_n loop update public.serial_registry set current_status = case when i % 2 = 0 then 'available' else 'damaged' end where serial_number = 'T-1' and item_id = '56100000-0000-0000-0000-0000000000e1'; end loop;
  t_s := extract(epoch from clock_timestamp() - t0) * 1000;
  t0 := clock_timestamp();
  for i in 1..p_n loop
    insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id, current_status)
      select '56100000-0000-0000-0000-00000000000a', '56100000-0000-0000-0000-0000000000e1', p_tag || i || '-' || g, '56100000-0000-0000-0000-0000000000d1', 'available' from generate_series(1, 10) g;
  end loop;
  t_i := extract(epoch from clock_timestamp() - t0) * 1000;
  execute 'reset role';
  return format('%s: customer update %s ms, event update %s ms, serial update %s ms, serial insert (10 rows) %s ms   [per statement ms: %s / %s / %s / %s]',
                p_role, round(t_c), round(t_e), round(t_s), round(t_i), round(t_c / p_n, 3), round(t_e / p_n, 3), round(t_s / p_n, 3), round(t_i / p_n, 3));
end $$;

select set_config('s122.off', :'off', true);
do $r$
declare r record;
begin
  if current_setting('s122.off') = '1' then
    for r in select pg_get_triggerdef(t.oid) as d from pg_trigger t where t.tgname like 'trg\_zz\_record\_%' and not t.tgisinternal loop
      execute regexp_replace(replace(r.d, 'CREATE TRIGGER', 'CREATE OR REPLACE TRIGGER'), ' WHEN \(.*\) EXECUTE FUNCTION', ' WHEN (false) EXECUTE FUNCTION');
    end loop;
  end if;
end $r$;
select :'label' || ' ' || pg_temp.bench(:'role', :n, :'tag');
rollback;
SQL
}
echo "N = $N statements each, per variant: A = member with the triggers, B = member with every trigger WHEN (false) (the revert), C = service role (the triggers do not run)"
for v in "A|with the triggers  |authenticated|X|0" "B|WHEN (false)         |authenticated|Y|1" "C|service role         |service_role|Z|0" "C|service role         |service_role|Z|0" "B|WHEN (false)         |authenticated|Y|1" "A|with the triggers  |authenticated|X|0"; do
  IFS='|' read -r k lab role tag off <<< "$v"
  run "$k $lab" "$role" "$tag" "$off"
done
