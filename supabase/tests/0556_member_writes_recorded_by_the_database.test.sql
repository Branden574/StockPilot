-- supabase/tests/0556_member_writes_recorded_by_the_database.test.sql
-- pgTAP proof for the migration that records, in audit_logs and in the
-- transaction of the change, every change a signed-in member makes to a
-- schedule event, a serial number, a customer or an item picture, whichever
-- client made it (docket S122, S114). Every line states what the database
-- does with the migration applied. Made-up data only; namespace 56000000;
-- begin/rollback.
--
-- R.  Schedule events: an event added, changed or removed by a member leaves
--     one row each (the member, the event, before and after, the names of the
--     changed columns, no free text); an unchanged save writes nothing.
-- N.  Serial numbers: one row for a whole insert statement (with its count),
--     one row per serial changed or removed; the receipt flow writes none.
-- C.  Customers: a status change, and a change of name, notes or price list
--     named without its value.
-- I.  Item pictures: as serial numbers.
-- W.  Who is recorded: the member's own role only. The service role, direct
--     SQL, a stored function running as its owner and the follow-on of
--     another deletion leave no row of this recorder.
-- K.  Kept working: the stored functions that write these tables still do;
--     deleting an item or an organization that holds rows still works.
-- X.  A change whose audit row cannot be written is refused and does not land.
-- P.  Posture: the triggers, the functions, their grants and comments.
-- Q.  The migration's preflight, post-check and lock prelude, replayed.
-- M.  Mutation controls: each guard cut inside an undone block lets the write
--     it guards through.

begin;

select plan(63);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.audit_logs'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA '\'56000000-0000-0000-0000-00000000000a\''
\set orgZ '\'56000000-0000-0000-0000-00000000000f\''
\set mgr  '\'56000000-0000-0000-0000-0000000000a1\''
\set stf  '\'56000000-0000-0000-0000-0000000000a2\''
\set whA  '\'56000000-0000-0000-0000-0000000000d1\''
\set whZ  '\'56000000-0000-0000-0000-0000000000d9\''
\set itA  '\'56000000-0000-0000-0000-0000000000e1\''
\set itB  '\'56000000-0000-0000-0000-0000000000e2\''
\set itS  '\'56000000-0000-0000-0000-0000000000e3\''
\set itZ  '\'56000000-0000-0000-0000-0000000000e9\''
\set evA  '\'56000000-0000-0000-0000-000000000401\''
\set evZ  '\'56000000-0000-0000-0000-000000000409\''
\set cuA  '\'56000000-0000-0000-0000-000000000501\''
\set cuZ  '\'56000000-0000-0000-0000-000000000509\''
\set imA  '\'56000000-0000-0000-0000-000000000601\''
\set imB  '\'56000000-0000-0000-0000-000000000602\''
\set imZ  '\'56000000-0000-0000-0000-000000000609\''

-- ══ Fixtures (by the superuser: past the member's rules, and not recorded) ═
insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr, 's122-mgr@s122.test', '{}'::jsonb),
  (:stf, 's122-stf@s122.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'S122 Org A', 's122-org-a'),
  (:orgZ, 'S122 Org Z', 's122-org-z');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:orgA, :mgr, 'manager', now(), true),
  (:orgA, :stf, 'staff',   now(), false);
-- Re-pinned by 0547: a staff member adds a Schedule event only while holding schedule:manage, so the fixture grants it.
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :stf, 'schedule:manage', true);
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'S122 Main',  'WH-S122A', 'active'),
  (:whZ, :orgZ, 'S122 Other', 'WH-S122Z', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stf, :whA, true);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, item_type, tracking_type) values
  (:itA, :orgA, :whA, 'S122-A', 'Folding table', 0, 'active', 'asset', 'none'),
  (:itB, :orgA, :whA, 'S122-B', 'Stack chair',   0, 'active', 'asset', 'none'),
  (:itS, :orgA, :whA, 'S122-S', 'Serial item',   0, 'active', 'asset', 'serial'),
  (:itZ, :orgZ, :whZ, 'S122-Z', 'Other item',    0, 'active', 'asset', 'none');
insert into public.schedule_events (id, organization_id, title, starts_at, ends_at, warehouse_id, created_by) values
  (:evA, :orgA, 'S122 Delivery', '2031-02-01T10:00:00Z', '2031-02-01T11:00:00Z', :whA, :mgr),
  (:evZ, :orgZ, 'S122 Other',    '2031-02-01T10:00:00Z', '2031-02-01T11:00:00Z', :whZ, :mgr);
insert into public.customers (id, organization_id, name, notes) values
  (:cuA, :orgA, 'S122 Customer', 'S122 secret note'),
  (:cuZ, :orgZ, 'S122 Customer Z', null);
insert into public.item_images (id, organization_id, item_id, storage_path, alt, sort_order, is_primary) values
  (:imA, :orgA, :itA, '56000000-0000-0000-0000-00000000000a/56000000-0000-0000-0000-0000000000e1/a.png', 'S122 alt text a', 0, true),
  (:imB, :orgA, :itA, '56000000-0000-0000-0000-00000000000a/56000000-0000-0000-0000-0000000000e1/b.png', 'S122 alt text b', 1, false),
  (:imZ, :orgZ, :itZ, '56000000-0000-0000-0000-00000000000f/56000000-0000-0000-0000-0000000000e9/z.png', 'S122 alt z', 0, true);
insert into public.serial_registry (id, organization_id, item_id, serial_number, warehouse_id, current_status) values
  ('56000000-0000-0000-0002-000000000001', :orgA, :itA, 'S122-F1', :whA, 'available'),
  ('56000000-0000-0000-0002-000000000002', :orgA, :itA, 'S122-F2', :whA, 'available'),
  ('56000000-0000-0000-0002-000000000003', :orgA, :itA, 'S122-F3', :whA, 'available'),
  ('56000000-0000-0000-0002-000000000009', :orgZ, :itZ, 'S122-FZ', :whZ, 'available');

insert into public.purchase_orders (id, organization_id, po_number, status) values
  ('56000000-0000-0000-0000-000000000701', :orgA, 'PO-S122-1', 'ordered');
insert into public.purchase_order_items (id, organization_id, purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost) values
  ('56000000-0000-0000-0000-000000000702', :orgA, '56000000-0000-0000-0000-000000000701', :itS, 10, 0, 1);

-- A stored function that runs as its owner and writes all four tables: the
-- shape of the receipt and opening-stock functions.
create function public.s122_probe_writer() returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id, current_status)
  values ('56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-0000000000e1', 'S122-P1', '56000000-0000-0000-0000-0000000000d1', 'available');
  update public.serial_registry set current_status = 'damaged' where serial_number = 'S122-P1';
  delete from public.serial_registry where serial_number = 'S122-P1';
  update public.schedule_events set status = 'cancelled' where id = '56000000-0000-0000-0000-000000000401';
  update public.customers set status = 'archived' where id = '56000000-0000-0000-0000-000000000501';
  insert into public.item_images (organization_id, item_id, storage_path) values ('56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-0000000000e1', 'p');
  update public.item_images set sort_order = 9 where id = '56000000-0000-0000-0000-000000000601';
  delete from public.item_images where storage_path = 'p';
end $$;
grant execute on function public.s122_probe_writer() to authenticated;

-- ══ Helpers ═══════════════════════════════════════════════════════════════
-- p_prep as the test's own role, then p_sql as p_role (authenticated: the
-- manager; service_role: no subject), then p_probe as the test's own role.
-- ALWAYS undone: the probe's text, or '<sqlstate>|<message>'.
create function pg_temp.as_(p_uid uuid, p_sql text, p_probe text, p_prep text default null, p_role text default 'authenticated')
returns text language plpgsql as $$
declare v_state text; v_msg text; v_probe text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claim.role', p_role, true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role, 'aal', 'aal1')::text, true);
    execute 'set local role ' || quote_ident(p_role);
    execute p_sql;
    execute 'reset role';
    execute p_probe into v_probe;
    raise exception using errcode = 'XXS12', message = coalesce(v_probe, 'null');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  if v_state = 'XXS12' then return v_msg; end if;
  return v_state || '|' || v_msg;
end $$;

-- This recorder's audit rows for organization A, one line each:
-- '<user>|<event>|<entity>|<changed keys>|<made_as>|<aal>'; p_like picks the events.
create function pg_temp.rows(p_like text) returns text language sql stable as $$
  select coalesce(string_agg(x, E'\n' order by x collate "C"), 'none') from (
    select coalesce(a.user_id::text, '-') || '|' || a.event || '|' || coalesce(a.metadata ->> 'entity_id', '-')
           || '|' || coalesce(a.metadata ->> 'changed_keys', '-')
           || '|' || coalesce(a.metadata ->> 'made_as', '-') || '|' || coalesce(a.metadata ->> 'aal', '-')
      from public.audit_logs a
     where a.organization_id = '56000000-0000-0000-0000-00000000000a'
       and a.metadata ->> 'source' = 'database' and a.event like p_like) t(x)
$$;
create function pg_temp.n(p_like text) returns bigint language sql stable as $$
  select count(*) from public.audit_logs a
   where a.organization_id in ('56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-00000000000f')
     and a.metadata ->> 'source' = 'database' and a.event like p_like
$$;
-- One field of the one row of an event (text), or 'none' / 'many'.
create function pg_temp.field(p_event text, p_path text[]) returns text language sql stable as $$
  select case count(*) when 0 then 'none' when 1 then coalesce(max(a.metadata #>> p_path), 'null') else 'many' end
    from public.audit_logs a
   where a.organization_id = '56000000-0000-0000-0000-00000000000a'
     and a.metadata ->> 'source' = 'database' and a.event = p_event
$$;
-- True when no row of the event holds p_text anywhere in its metadata.
create function pg_temp.clean(p_like text, p_text text) returns boolean language sql stable as $$
  select not exists (select 1 from public.audit_logs a
                      where a.organization_id = '56000000-0000-0000-0000-00000000000a'
                        and a.metadata ->> 'source' = 'database' and a.event like p_like
                        and a.metadata::text like '%' || p_text || '%')
$$;

-- The statements the CLI recorded for the migration, by its name.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'member_writes_recorded_by_the_database' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'member_writes_recorded_by_the_database' and position(p_tag in st) > 0
$$;
-- A recorded block run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then execute p_prep; end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XXS12', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXS12' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;
-- The state before the migration, rebuilt in an undone subtransaction: the
-- recording triggers of the four tables and the six functions gone (a test
-- may drop; the migration never does).
create function pg_temp.pre_state() returns text language plpgsql as $$
declare r record; v text := '';
begin
  for r in select c.relname, t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
            where t.tgname like 'trg\_zz\_record\_%' and not t.tgisinternal
              and c.relname in ('schedule_events', 'serial_registry', 'customers', 'item_images') loop
    v := v || format('drop trigger %I on public.%I;', r.tgname, r.relname);
  end loop;
  return v || 'drop function public.tg_record_schedule_event_change(); drop function public.tg_record_serial_row_change();'
           || 'drop function public.tg_record_serial_rows_added(); drop function public.tg_record_customer_change();'
           || 'drop function public.tg_record_item_image_change(); drop function public.tg_record_item_images_added();';
end $$;
-- The triggers of the four tables that are not this migration's, as the
-- preflight reads them (the census; RE-PIN here with the migration's census
-- when another migration adds, renames or removes one of them).
create function pg_temp.others() returns text language sql stable as $$
  select coalesce(string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' ' order by c.relname, t.tgname), '')
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'public'::regnamespace and not t.tgisinternal and t.tgname not like 'trg\_zz\_record\_%'
     and c.relname in ('schedule_events', 'serial_registry', 'customers', 'item_images')
$$;

-- ══ R. Schedule events ════════════════════════════════════════════════════
select is(pg_temp.n('%'), 0::bigint, 'R0: the fixture, written by the superuser, leaves no row of this recorder');

select is(
  pg_temp.as_(:mgr,
    $q$insert into public.schedule_events (id, organization_id, title, starts_at, ends_at, warehouse_id, created_by)
       values ('56000000-0000-0000-0000-000000000402', '56000000-0000-0000-0000-00000000000a', 'S122 Secret title', '2031-01-01T10:00:00Z', '2031-01-01T11:00:00Z', '56000000-0000-0000-0000-0000000000d1', auth.uid())$q$,
    $p$select pg_temp.rows('schedule_event.%')$p$),
  '56000000-0000-0000-0000-0000000000a1|schedule_event.row.created|56000000-0000-0000-0000-000000000402|-|authenticated|aal1',
  'R1: an event a member adds leaves one row: the member, the event id, made_as authenticated, the token''s aal');

select is(
  pg_temp.as_(:mgr,
    $q$insert into public.schedule_events (id, organization_id, title, details, starts_at, ends_at, warehouse_id, created_by)
       values ('56000000-0000-0000-0000-000000000402', '56000000-0000-0000-0000-00000000000a', 'S122 Secret title', 'S122 secret details', '2031-01-01T10:00:00Z', '2031-01-01T11:00:00Z', '56000000-0000-0000-0000-0000000000d1', auth.uid())$q$,
    $p$select pg_temp.field('schedule_event.row.created', '{after,status}') || '|' || pg_temp.field('schedule_event.row.created', '{after,warehouse_id}')
              || '|' || pg_temp.field('schedule_event.row.created', '{warehouse_id}') || '|' || pg_temp.field('schedule_event.row.created', '{before}')
              || '|' || pg_temp.clean('schedule_event.%', 'S122 Secret') || '|' || pg_temp.clean('schedule_event.%', 'S122 secret')$p$),
  'scheduled|56000000-0000-0000-0000-0000000000d1|56000000-0000-0000-0000-0000000000d1|null|true|true',
  'R2: the row holds the status and the warehouse after, no before, and neither the title nor the details');

select is(
  pg_temp.as_(:mgr,
    $q$update public.schedule_events set status = 'completed' where id = '56000000-0000-0000-0000-000000000401'$q$,
    $p$select pg_temp.rows('schedule_event.%') || '#' || pg_temp.field('schedule_event.row.changed', '{before,status}') || '>' || pg_temp.field('schedule_event.row.changed', '{after,status}')$p$),
  '56000000-0000-0000-0000-0000000000a1|schedule_event.row.changed|56000000-0000-0000-0000-000000000401|["status"]|authenticated|aal1#scheduled>completed',
  'R3: a change of status leaves one row naming status, with the status before and after');

select is(
  pg_temp.as_(:mgr,
    $q$update public.schedule_events set title = 'S122 Renamed secret', details = 'S122 more secret', location_text = 'S122 dock' where id = '56000000-0000-0000-0000-000000000401'$q$,
    $p$select pg_temp.rows('schedule_event.%') || '#' || pg_temp.clean('schedule_event.%', 'S122 ')$p$),
  '56000000-0000-0000-0000-0000000000a1|schedule_event.row.changed|56000000-0000-0000-0000-000000000401|["details", "location_text", "title"]|authenticated|aal1#true',
  'R4: a change of title, details and location names those columns and holds none of their text');

select is(
  pg_temp.as_(:mgr,
    $q$update public.schedule_events set title = title, status = status where id = '56000000-0000-0000-0000-000000000401'$q$,
    $p$select pg_temp.rows('schedule_event.%')$p$),
  'none',
  'R5: a save that changes nothing writes no row');

select is(
  pg_temp.as_(:mgr,
    $q$delete from public.schedule_events where id = '56000000-0000-0000-0000-000000000401'$q$,
    $p$select pg_temp.rows('schedule_event.%') || '#' || pg_temp.field('schedule_event.row.deleted', '{before,status}') || '#' || pg_temp.field('schedule_event.row.deleted', '{after}')$p$),
  '56000000-0000-0000-0000-0000000000a1|schedule_event.row.deleted|56000000-0000-0000-0000-000000000401|-|authenticated|aal1#scheduled#null',
  'R6: an event a member removes leaves one row with its state before');

-- ══ N. Serial numbers ═════════════════════════════════════════════════════
select is(
  pg_temp.as_(:mgr,
    $q$insert into public.serial_registry (id, organization_id, item_id, serial_number, warehouse_id, current_status)
       select ('56000000-0000-0000-0001-' || lpad(g::text, 12, '0'))::uuid, '56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-0000000000e1', 'S122-B' || g, '56000000-0000-0000-0000-0000000000d1', 'available'
         from generate_series(1, 50) g$q$,
    $p$select pg_temp.rows('serial.%') || '#' || pg_temp.field('serial.row.created', '{count}') || ':' || (select jsonb_array_length(a.metadata -> 'first_ids') from public.audit_logs a where a.event = 'serial.row.created' and a.organization_id = '56000000-0000-0000-0000-00000000000a')
              || ':' || pg_temp.field('serial.row.created', '{item_id}') || ':' || pg_temp.field('serial.row.created', '{warehouse_id}')$p$),
  '56000000-0000-0000-0000-0000000000a1|serial.row.created|56000000-0000-0000-0001-000000000001|-|authenticated|aal1#50:20:56000000-0000-0000-0000-0000000000e1:56000000-0000-0000-0000-0000000000d1',
  'N1: fifty serial numbers added in one statement leave one row: the count, the first twenty ids, the item and the warehouse');

select is(
  pg_temp.as_(:mgr,
    $q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id, current_status) values
         ('56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-0000000000e1', 'S122-M1', '56000000-0000-0000-0000-0000000000d1', 'available'),
         ('56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-0000000000e1', 'S122-M2', '56000000-0000-0000-0000-0000000000d1', 'available'),
         ('56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-0000000000e2', 'S122-M3', '56000000-0000-0000-0000-0000000000d1', 'available')$q$,
    $p$select (select string_agg((a.metadata ->> 'item_id') || '=' || (a.metadata ->> 'count'), ', ' order by a.metadata ->> 'item_id') from public.audit_logs a where a.event = 'serial.row.created' and a.organization_id = '56000000-0000-0000-0000-00000000000a')$p$),
  '56000000-0000-0000-0000-0000000000e1=2, 56000000-0000-0000-0000-0000000000e2=1',
  'N2: one statement over two items leaves one row per item, each with its count');

select is(
  pg_temp.as_(:mgr,
    $q$update public.serial_registry set current_status = 'damaged' where serial_number in ('S122-F1', 'S122-F2', 'S122-F3')$q$,
    $p$select pg_temp.rows('serial.%') || '#' || pg_temp.field('serial.row.changed', '{before,current_status}')$p$),
  '56000000-0000-0000-0000-0000000000a1|serial.row.changed|56000000-0000-0000-0002-000000000001|-|authenticated|aal1' || E'\n' ||
  '56000000-0000-0000-0000-0000000000a1|serial.row.changed|56000000-0000-0000-0002-000000000002|-|authenticated|aal1' || E'\n' ||
  '56000000-0000-0000-0000-0000000000a1|serial.row.changed|56000000-0000-0000-0002-000000000003|-|authenticated|aal1#many',
  'N3: a change of status on three serial numbers leaves three rows');

select is(
  pg_temp.as_(:mgr,
    $q$update public.serial_registry set serial_number = 'S122-F1X', current_status = 'sold' where id = '56000000-0000-0000-0002-000000000001'$q$,
    $p$select pg_temp.field('serial.row.changed', '{before,serial_number}') || '>' || pg_temp.field('serial.row.changed', '{after,serial_number}') || ' ' || pg_temp.field('serial.row.changed', '{before,current_status}') || '>' || pg_temp.field('serial.row.changed', '{after,current_status}') || ' ' || pg_temp.field('serial.row.changed', '{item_id}')$p$),
  'S122-F1>S122-F1X available>sold 56000000-0000-0000-0000-0000000000e1',
  'N4: a renumbered serial number: the number and the status before and after, and the item');

select is(
  pg_temp.as_(:mgr,
    $q$update public.serial_registry set current_status = current_status, receipt_line_id = null where id = '56000000-0000-0000-0002-000000000002'$q$,
    $p$select pg_temp.rows('serial.%')$p$),
  'none',
  'N5: a save that changes none of number, status, warehouse and item writes no row');

select is(
  pg_temp.as_(:mgr,
    $q$delete from public.serial_registry where id = '56000000-0000-0000-0002-000000000003'$q$,
    $p$select pg_temp.rows('serial.%') || '#' || pg_temp.field('serial.row.deleted', '{before,serial_number}') || '#' || pg_temp.field('serial.row.deleted', '{after}')$p$),
  '56000000-0000-0000-0000-0000000000a1|serial.row.deleted|56000000-0000-0000-0002-000000000003|-|authenticated|aal1#S122-F3#null',
  'N6: a serial number a member removes leaves one row with the number it had');

-- ══ C. Customers ══════════════════════════════════════════════════════════
select is(
  pg_temp.as_(:mgr,
    $q$update public.customers set status = 'archived' where id = '56000000-0000-0000-0000-000000000501'$q$,
    $p$select pg_temp.rows('customer.%') || '#' || pg_temp.field('customer.status.changed', '{before}') || '>' || pg_temp.field('customer.status.changed', '{after}')$p$),
  '56000000-0000-0000-0000-0000000000a1|customer.status.changed|56000000-0000-0000-0000-000000000501|["status"]|authenticated|aal1#{"status": "active"}>{"status": "archived"}',
  'C1: a customer archived leaves one customer.status.changed row with the status before and after');

select is(
  pg_temp.as_(:mgr,
    $q$update public.customers set name = 'S122 Renamed customer', notes = 'S122 new secret note' where id = '56000000-0000-0000-0000-000000000501'$q$,
    $p$select pg_temp.rows('customer.%') || '#' || pg_temp.clean('customer.%', 'S122 ') || '#' || pg_temp.field('customer.row.changed', '{before}')$p$),
  '56000000-0000-0000-0000-0000000000a1|customer.row.changed|56000000-0000-0000-0000-000000000501|["name", "notes"]|authenticated|aal1#true#null',
  'C2: a change of name and notes leaves one customer.row.changed row naming them and holding neither text');

select is(
  pg_temp.as_(:mgr,
    $q$update public.customers set status = 'archived', notes = 'S122 other' where id = '56000000-0000-0000-0000-000000000501'$q$,
    $p$select pg_temp.rows('customer.%')$p$),
  '56000000-0000-0000-0000-0000000000a1|customer.status.changed|56000000-0000-0000-0000-000000000501|["notes", "status"]|authenticated|aal1',
  'C3: a status change together with another column is one customer.status.changed row naming both');

select is(
  pg_temp.as_(:mgr,
    $q$update public.customers set name = name, status = status, notes = notes where id = '56000000-0000-0000-0000-000000000501'$q$,
    $p$select pg_temp.rows('customer.%')$p$),
  'none',
  'C4: a save that changes nothing writes no row');

select is(
  pg_temp.as_(:mgr,
    $q$insert into public.customers (id, organization_id, name) values ('56000000-0000-0000-0000-000000000502', '56000000-0000-0000-0000-00000000000a', 'S122 New');
       delete from public.customers where id = '56000000-0000-0000-0000-000000000502'$q$,
    $p$select pg_temp.rows('customer.%')$p$),
  'none',
  'C5: a customer added or removed writes no row of this recorder (only changes of status, name, notes and price list)');

-- ══ I. Item pictures ══════════════════════════════════════════════════════
select is(
  pg_temp.as_(:mgr,
    $q$insert into public.item_images (id, organization_id, item_id, storage_path, alt, sort_order)
       select ('56000000-0000-0000-0003-' || lpad(g::text, 12, '0'))::uuid, '56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-0000000000e1',
              '56000000-0000-0000-0000-00000000000a/56000000-0000-0000-0000-0000000000e1/n' || g || '.png', 'S122 alt ' || g, g from generate_series(1, 3) g$q$,
    $p$select pg_temp.rows('item_image.%') || '#' || pg_temp.field('item_image.row.created', '{count}') || '#' || pg_temp.clean('item_image.%', 'S122') || '#' || pg_temp.clean('item_image.%', '.png')$p$),
  '56000000-0000-0000-0000-0000000000a1|item_image.row.created|56000000-0000-0000-0003-000000000001|-|authenticated|aal1#3#true#true',
  'I1: three pictures added in one statement leave one row with the count, and no path or alt text');

select is(
  pg_temp.as_(:mgr,
    $q$update public.item_images set sort_order = 5, is_primary = false where id = '56000000-0000-0000-0000-000000000601'$q$,
    $p$select pg_temp.rows('item_image.%') || '#' || pg_temp.field('item_image.row.changed', '{before,sort_order}') || '>' || pg_temp.field('item_image.row.changed', '{after,sort_order}') || ' ' || pg_temp.field('item_image.row.changed', '{before,is_primary}') || '>' || pg_temp.field('item_image.row.changed', '{after,is_primary}')$p$),
  '56000000-0000-0000-0000-0000000000a1|item_image.row.changed|56000000-0000-0000-0000-000000000601|["is_primary", "sort_order"]|authenticated|aal1#0>5 true>false',
  'I2: a reordered picture leaves one row with its order and primary flag before and after');

select is(
  pg_temp.as_(:mgr,
    $q$update public.item_images set alt = 'S122 new alt' where id = '56000000-0000-0000-0000-000000000602'$q$,
    $p$select pg_temp.rows('item_image.%') || '#' || pg_temp.clean('item_image.%', 'S122 ')$p$),
  '56000000-0000-0000-0000-0000000000a1|item_image.row.changed|56000000-0000-0000-0000-000000000602|["alt"]|authenticated|aal1#true',
  'I3: a change of alt text names the column and holds no text');

select is(
  pg_temp.as_(:mgr,
    $q$update public.item_images set sort_order = sort_order, alt = alt where id = '56000000-0000-0000-0000-000000000602'$q$,
    $p$select pg_temp.rows('item_image.%')$p$),
  'none',
  'I4: a save that changes nothing writes no row');

select is(
  pg_temp.as_(:mgr,
    $q$delete from public.item_images where id = '56000000-0000-0000-0000-000000000602'$q$,
    $p$select pg_temp.rows('item_image.%') || '#' || pg_temp.field('item_image.row.deleted', '{before,sort_order}')$p$),
  '56000000-0000-0000-0000-0000000000a1|item_image.row.deleted|56000000-0000-0000-0000-000000000602|-|authenticated|aal1#1',
  'I5: a picture a member removes leaves one row with its order before');

-- ══ W. Who is recorded ════════════════════════════════════════════════════
select is(
  pg_temp.as_(null,
    $q$insert into public.schedule_events (organization_id, title, starts_at, created_by) values ('56000000-0000-0000-0000-00000000000a', 'S122 svc', '2031-03-01T10:00:00Z', '56000000-0000-0000-0000-0000000000a1');
       update public.schedule_events set status = 'completed', reminded_24h_at = now() where id = '56000000-0000-0000-0000-000000000401';
       update public.schedule_events set reminded_1h_at = now() where organization_id = '56000000-0000-0000-0000-00000000000a';
       delete from public.schedule_events where title = 'S122 svc';
       insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id) values ('56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-0000000000e1', 'S122-SVC', '56000000-0000-0000-0000-0000000000d1');
       update public.serial_registry set current_status = 'sold' where serial_number = 'S122-SVC';
       delete from public.serial_registry where serial_number = 'S122-SVC';
       update public.customers set status = 'archived', name = 'S122 svc' where id = '56000000-0000-0000-0000-000000000501';
       insert into public.item_images (organization_id, item_id, storage_path) values ('56000000-0000-0000-0000-00000000000a', '56000000-0000-0000-0000-0000000000e1', 'S122/svc.png');
       update public.item_images set sort_order = 7 where storage_path = 'S122/svc.png';
       delete from public.item_images where storage_path = 'S122/svc.png'$q$,
    $p$select pg_temp.n('%')::text$p$, null, 'service_role'),
  '0',
  'W1: the service role''s inserts, updates (reminder stamps included) and deletes on all four tables leave no row');

select is(
  pg_temp.as_(:mgr, $q$select public.s122_probe_writer()$q$, $p$select pg_temp.n('%')::text$p$),
  '0',
  'W2: a stored function that runs as its owner and writes all four tables as the member''s call leaves no row');

select is(
  (select count(*)::int from public.serial_registry where organization_id = :orgA and serial_number = 'S122-P1'),
  0,
  'W3: (control) the probe function really wrote and removed its serial number as the superuser''s own transaction sees it');

-- The probe writes to prove the function works under the member's role:
select is(
  pg_temp.as_(:mgr, $q$select public.s122_probe_writer()$q$,
    $p$select (select status from public.customers where id = '56000000-0000-0000-0000-000000000501') || '/' || (select status from public.schedule_events where id = '56000000-0000-0000-0000-000000000401') || '/' || (select sort_order from public.item_images where id = '56000000-0000-0000-0000-000000000601')$p$),
  'archived/cancelled/9',
  'W4: (control) the probe function''s writes land');

select is(
  pg_temp.as_(:mgr, $q$update public.customers set notes = 'S122 direct' where id = '56000000-0000-0000-0000-000000000501'$q$, $p$select pg_temp.n('customer.%')::text$p$),
  '1',
  'W5: (control) the same member''s own update of the same table is recorded');

-- ══ K0. The real stored flows, as the member's call ══════════════════════
select is(
  pg_temp.as_(:mgr,
    $q$select public.post_receipt_v2('56000000-0000-0000-0000-000000000701'::uuid, '56000000-0000-0000-0000-0000000000d1'::uuid,
         jsonb_build_array(jsonb_build_object('po_line_id', '56000000-0000-0000-0000-000000000702', 'qty_received', 3, 'qty_accepted', 3, 'qty_rejected', 0, 'unit_cost', 1,
           'serials', jsonb_build_array('S122-R1', 'S122-R2', 'S122-R3'))), 'idem-s122-1', 'hash-s122-1', null)$q$,
    $p$select (select count(*) from public.serial_registry where item_id = '56000000-0000-0000-0000-0000000000e3')::text || ':' || pg_temp.n('serial.%')::text$p$),
  '3:0',
  'K0a: a receipt posted as the member writes its three serial numbers inside the ledger call and leaves no serial row of this recorder (the receipt''s own records hold them)');
select is(
  pg_temp.as_(:mgr,
    $q$do $d$ declare v_id uuid; begin
         v_id := (public.post_receipt_v2('56000000-0000-0000-0000-000000000701'::uuid, '56000000-0000-0000-0000-0000000000d1'::uuid,
           jsonb_build_array(jsonb_build_object('po_line_id', '56000000-0000-0000-0000-000000000702', 'qty_received', 3, 'qty_accepted', 3, 'qty_rejected', 0, 'unit_cost', 1,
             'serials', jsonb_build_array('S122-R1', 'S122-R2', 'S122-R3'))), 'idem-s122-2', 'hash-s122-2', null)).id;
         perform public.reverse_receipt(v_id, 'S122 reversal');
       end $d$$q$,
    $p$select (select count(*) from public.serial_registry where item_id = '56000000-0000-0000-0000-0000000000e3')::text || ':' || pg_temp.n('serial.%')::text$p$),
  '0:0',
  'K0b: the same receipt reversed as the member removes the serial numbers again and leaves no serial row of this recorder');
select is(
  pg_temp.as_(:mgr, $q$select public.duplicate_inventory_item('56000000-0000-0000-0000-0000000000e1'::uuid, '{"sku": "S122-DUP"}'::jsonb)$q$,
    $p$select pg_temp.n('item_image.row.created')::text || ':' || pg_temp.field('item_image.row.created', '{count}')$p$),
  '1:2',
  'K0c: duplicating an item as the member copies its two pictures in one statement and leaves one row with the count');

-- A staff member with the item's warehouse is recorded as that person.
select is(
  pg_temp.as_(:stf,
    $q$insert into public.schedule_events (id, organization_id, title, starts_at, warehouse_id, created_by)
       values ('56000000-0000-0000-0000-000000000404', '56000000-0000-0000-0000-00000000000a', 'S122 staff event', '2031-05-01T10:00:00Z', '56000000-0000-0000-0000-0000000000d1', auth.uid())$q$,
    $p$select pg_temp.rows('schedule_event.%')$p$),
  '56000000-0000-0000-0000-0000000000a2|schedule_event.row.created|56000000-0000-0000-0000-000000000404|-|authenticated|aal1',
  'W6: an event added by a staff member is recorded under that staff member');

-- ══ K. Kept working ═══════════════════════════════════════════════════════
-- ══ X. A change whose audit row cannot be written is refused ═════════════
select is(
  pg_temp.as_(:mgr, $q$update public.customers set status = 'archived' where id = '56000000-0000-0000-0000-000000000501'$q$,
    $p$select 'landed'$p$,
    $q$alter table public.audit_logs add constraint s122_refuse check (event not like 'customer.%') not valid$q$),
  '23514|new row for relation "audit_logs" violates check constraint "s122_refuse"',
  'X1: when the audit row cannot be written the member''s change is refused');
select is(
  pg_temp.as_(:mgr, $q$do $d$ begin
                          begin update public.customers set status = 'archived' where id = '56000000-0000-0000-0000-000000000501';
                          exception when check_violation then null; end;
                        end $d$$q$,
    $p$select (select status from public.customers where id = '56000000-0000-0000-0000-000000000501') || '/' || pg_temp.n('customer.%')$p$,
    $q$alter table public.audit_logs add constraint s122_refuse check (event not like 'customer.%') not valid$q$),
  'active/0',
  'X2: and the change does not land');

-- ══ P. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' ' order by c.relname, t.tgname)
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname like 'trg\_zz\_record\_%' and not t.tgisinternal
      and c.relname in ('schedule_events', 'serial_registry', 'customers', 'item_images')),
  'customers:trg_zz_record_customer_changed:17:O item_images:trg_zz_record_item_image_changed:17:O item_images:trg_zz_record_item_image_removed:9:O item_images:trg_zz_record_item_images_added:4:O schedule_events:trg_zz_record_schedule_event_added:5:O schedule_events:trg_zz_record_schedule_event_changed:17:O schedule_events:trg_zz_record_schedule_event_removed:9:O serial_registry:trg_zz_record_serial_row_changed:17:O serial_registry:trg_zz_record_serial_row_removed:9:O serial_registry:trg_zz_record_serial_rows_added:4:O',
  'P1: the four tables carry exactly the ten recording triggers (row or statement, insert, update or delete as named), all enabled');

select is(
  pg_temp.others(),
  'customers:trg_customers_updated_at:19:O customers:trg_zz_customers_organization_fixed:19:O schedule_events:schedule_events_enforce_writer:23:O schedule_events:schedule_events_touch_updated_at:19:O schedule_events:zzz_deleted_users_ins:7:O schedule_events:zzz_deleted_users_upd:19:O serial_registry:serial_registry_updated_at:19:O',
  'P2: the other triggers of the four tables are as before (the census; RE-PIN here with the migration''s census)');

select is(
  (select count(*)::int from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname like 'trg\_zz\_record\_%' and not t.tgisinternal
      and c.relname in ('schedule_events', 'serial_registry', 'customers', 'item_images')
      and pg_get_triggerdef(t.oid) like '%CURRENT_USER = ''authenticated''::name%'),
  10,
  'P3: every recording trigger runs only when the statement''s own role is authenticated');

select is(
  (select string_agg(t.tgname || ':' || t.tgenabled::text, ' ' order by t.tgname) from pg_trigger t
    where t.tgrelid = 'public.audit_logs'::regclass and not t.tgisinternal),
  'zz_fold_app_copy:O zzz_deleted_users_ins:O zzz_deleted_users_upd:O',
  'P4: audit_logs carries the three triggers it had: nothing is added there and nothing is folded');

select is(
  (select string_agg(p.proname || ':' || pg_get_userbyid(p.proowner) || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '')
                     || ':' || (has_function_privilege('public', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')
                                or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))::text
                     || ':' || (obj_description(p.oid, 'pg_proc') is not null)::text, ' ' order by p.proname)
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('tg_record_schedule_event_change', 'tg_record_serial_row_change', 'tg_record_serial_rows_added',
                        'tg_record_customer_change', 'tg_record_item_image_change', 'tg_record_item_images_added')),
  'tg_record_customer_change:postgres:true:search_path="":false:true tg_record_item_image_change:postgres:true:search_path="":false:true tg_record_item_images_added:postgres:true:search_path="":false:true tg_record_schedule_event_change:postgres:true:search_path="":false:true tg_record_serial_row_change:postgres:true:search_path="":false:true tg_record_serial_rows_added:postgres:true:search_path="":false:true',
  'P5: the six recorders are owned by postgres, run as their owner with an empty search path, no API role (nor public) may execute them, and each carries a comment');

select is(
  (select count(*)::int from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname like 'trg\_zz\_record\_%' and c.relname in ('schedule_events', 'serial_registry', 'customers', 'item_images')
      and obj_description(t.oid, 'pg_trigger') is not null),
  10,
  'P6: each recording trigger carries a comment');

select is(
  (select count(*)::int from pg_proc p where p.proname like 'tg\_record\_%' and p.prosrc ~ '[0-9]{4}_'),
  0,
  'P7: no recorder''s body names a migration number');

-- ══ Q. The migration's blocks, replayed ═══════════════════════════════════
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_sql;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted and c.relkind in ('r', 'p')
       and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XXS12', message = 'undo';
  exception when sqlstate 'XXS12' then
    null;
  end;
  return v;
end $$;

select is(
  pg_temp.mig_count('$s122_pre$')::text || '/' || pg_temp.mig_count('$s122_lock$')::text || '/' || pg_temp.mig_count('$s122_post$')::text,
  '1/1/1',
  'Q1: the recorded migration holds one preflight, one lock prelude and one post-check');
select is(
  pg_temp.mig_count('$s122_priv$')::text || '/' || pg_temp.try_block('$s122_priv$', null),
  '1/ok',
  'Q1b: the second preflight block (ledger.active() reachable by authenticated) is recorded once and passes');
select is(
  left(pg_temp.try_block('$s122_priv$', 'revoke execute on function ledger.active() from authenticated'), 15) || ' / '
  || left(pg_temp.try_block('$s122_priv$', 'revoke usage on schema ledger from authenticated'), 15),
  '55000:s122_pre: / 55000:s122_pre:',
  'Q1c: without execute on ledger.active() or usage on its schema for authenticated the second preflight block stops (55000, hint s122_pre)');
select is(
  left(pg_temp.try_block('$s122_pre$', null), 15),
  '55000:s122_pre:',
  'Q2: a second run of the preflight stops (55000, hint s122_pre)');
select is(
  pg_temp.try_block('$s122_pre$', pg_temp.pre_state()),
  'ok',
  'Q3: on the state before the migration the preflight passes');
select is(
  left(pg_temp.try_block('$s122_pre$', pg_temp.pre_state() || 'create function pg_temp.s122_x() returns trigger language plpgsql as $f$ begin return null; end $f$; create trigger s122_extra after update on public.customers for each row execute function pg_temp.s122_x()'), 15),
  '55000:s122_pre:',
  'Q4: a trigger the census does not know on one of the four tables stops the preflight');
select is(
  left(pg_temp.try_block('$s122_pre$', pg_temp.pre_state() || 'alter table public.customers disable trigger trg_customers_updated_at'), 15),
  '55000:s122_pre:',
  'Q5: a disabled trigger of the census stops the preflight');
select is(
  left(pg_temp.try_block('$s122_pre$', pg_temp.pre_state() || 'alter table public.customers rename column notes to notes_x'), 15),
  '55000:s122_pre:',
  'Q6: a missing column stops the preflight');
select is(
  left(pg_temp.try_block('$s122_pre$', pg_temp.pre_state() || 'alter table public.audit_logs force row level security'), 15) || ' / '
  || left(pg_temp.try_block('$s122_pre$', pg_temp.pre_state() || 'create policy s122_ins on public.audit_logs for insert with check (true)'), 15),
  '55000:s122_pre: / 55000:s122_pre:',
  'Q7: an audit_logs that is forced or has an insert rule stops the preflight');
select is(
  pg_temp.try_block('$s122_post$', $q$select set_config('s122.census', pg_temp.others(), true)$q$),
  'ok',
  'Q8: the post-check passes on the migrated state, given the census the preflight saw');
select is(
  left(pg_temp.try_block('$s122_post$', $q$select set_config('s122.census', 'x', true)$q$), 15) || ' / '
  || left(pg_temp.try_block('$s122_post$', $q$select set_config('s122.census', pg_temp.others(), true); alter table public.customers disable trigger trg_zz_record_customer_changed$q$), 15) || ' / '
  || left(pg_temp.try_block('$s122_post$', $q$select set_config('s122.census', pg_temp.others(), true); alter function public.tg_record_customer_change() set search_path = public$q$), 15) || ' / '
  || left(pg_temp.try_block('$s122_post$', $q$select set_config('s122.census', pg_temp.others(), true); grant execute on function public.tg_record_serial_row_change() to authenticated$q$), 15),
  '55000:s122_post / 55000:s122_post / 55000:s122_post / 55000:s122_post',
  'Q9: a changed census, a disabled recording trigger, a changed function setting and an executable recorder each stop the post-check');
select is(
  pg_temp.locks_after(pg_temp.mig('$s122_lock$')),
  'public.customers=ShareRowExclusiveLock, public.item_images=ShareRowExclusiveLock, public.schedule_events=ShareRowExclusiveLock, public.serial_registry=ShareRowExclusiveLock',
  'Q10: the lock prelude takes the four tables SHARE ROW EXCLUSIVE and no other table lock of that strength');

-- ══ M. Mutation controls ══════════════════════════════════════════════════
select is(
  pg_temp.as_(:mgr,
    $q$select public.post_receipt_v2('56000000-0000-0000-0000-000000000701'::uuid, '56000000-0000-0000-0000-0000000000d1'::uuid,
         jsonb_build_array(jsonb_build_object('po_line_id', '56000000-0000-0000-0000-000000000702', 'qty_received', 3, 'qty_accepted', 3, 'qty_rejected', 0, 'unit_cost', 1,
           'serials', jsonb_build_array('S122-R1', 'S122-R2', 'S122-R3'))), 'idem-s122-3', 'hash-s122-3', null)$q$,
    $p$select pg_temp.n('serial.%')::text$p$,
    $q$create or replace trigger trg_zz_record_serial_rows_added after insert on public.serial_registry referencing new table as new_rows for each statement when (current_user = 'authenticated') execute function public.tg_record_serial_rows_added()$q$),
  '3',
  'M0: with the ledger term cut from the serial insert trigger, the receipt''s three serial numbers are recorded, one row each (K0a shows none with it)');
select is(
  pg_temp.as_(:mgr, $q$select public.s122_probe_writer()$q$, $p$select pg_temp.n('serial.%')::text$p$,
    $q$create or replace trigger trg_zz_record_serial_rows_added after insert on public.serial_registry referencing new table as new_rows for each statement execute function public.tg_record_serial_rows_added()$q$),
  '1',
  'M1: with the role test cut from a trigger, the stored function''s insert is recorded (W2 shows none with it)');
select is(
  pg_temp.as_(:mgr, $q$update public.customers set name = name where id = '56000000-0000-0000-0000-000000000501'$q$, $p$select pg_temp.n('customer.%')::text$p$,
    $q$create or replace trigger trg_zz_record_customer_changed after update on public.customers for each row when (current_user = 'authenticated') execute function public.tg_record_customer_change()$q$),
  '1',
  'M2: with the column comparison cut from a trigger, a save that changes nothing is recorded (C4 shows none with it)');
select is(
  pg_temp.as_(null, $q$delete from public.organizations where id = '56000000-0000-0000-0000-00000000000f'$q$, $p$select 'deleted'$p$,
    $q$create or replace trigger trg_zz_record_schedule_event_removed after delete on public.schedule_events for each row execute function public.tg_record_schedule_event_change()$q$, 'postgres'),
  'deleted',
  'M3: with the role test cut from the removal trigger, deleting an organization that holds events still works (the recorder writes nothing for a row whose organization is gone)');
select is(
  left(pg_temp.as_(null, $q$delete from public.organizations where id = '56000000-0000-0000-0000-00000000000f'$q$, $p$select 'deleted'$p$,
    $q$create or replace trigger trg_zz_record_schedule_event_removed after delete on public.schedule_events for each row execute function public.tg_record_schedule_event_change();
       do $d$ begin execute replace(pg_get_functiondef('public.tg_record_schedule_event_change()'::regprocedure), 'and not exists (select 1 from public.organizations o where o.id = old.organization_id)', 'and false'); end $d$$q$, 'postgres'), 6),
  '23503|',
  'M4: with that guard cut as well, the same deletion is refused by the audit row''s foreign key (23503): the guard is what lets it through');

-- ══ K (continued). Deletions that cascade, last: they remove the fixture ══
-- A serial number's item and warehouse links refuse a delete (no cascade): the
-- item goes once its serial numbers are gone, its pictures with it.
select lives_ok(
  $$ delete from public.serial_registry where item_id = '56000000-0000-0000-0000-0000000000e1';
     delete from public.inventory_items where id = '56000000-0000-0000-0000-0000000000e1' $$,
  'K1: deleting an item that holds pictures (its serial numbers removed first) still works');
select is(
  (select count(*)::int from public.item_images where item_id = '56000000-0000-0000-0000-0000000000e1'),
  0,
  'K2: the item''s pictures went with it');
select lives_ok(
  $$ delete from public.organizations where id = '56000000-0000-0000-0000-00000000000f' $$,
  'K3: deleting an organization that holds events, serial numbers, customers and pictures still works');
select is(
  (select count(*)::int from public.schedule_events where organization_id = '56000000-0000-0000-0000-00000000000f')
  + (select count(*)::int from public.serial_registry where organization_id = '56000000-0000-0000-0000-00000000000f')
  + (select count(*)::int from public.customers where organization_id = '56000000-0000-0000-0000-00000000000f')
  + (select count(*)::int from public.item_images where organization_id = '56000000-0000-0000-0000-00000000000f'),
  0,
  'K4: the organization''s rows went with it');

insert into public.warehouses (id, organization_id, name, code, status) values
  ('56000000-0000-0000-0000-0000000000d2', :orgA, 'S122 Annex', 'WH-S122B', 'active');
insert into public.schedule_events (id, organization_id, title, starts_at, warehouse_id, created_by) values
  ('56000000-0000-0000-0000-000000000403', :orgA, 'S122 Annex event', '2031-04-01T10:00:00Z', '56000000-0000-0000-0000-0000000000d2', :mgr);
select lives_ok(
  $$ delete from public.warehouses where id = '56000000-0000-0000-0000-0000000000d2' $$,
  'K5: deleting a warehouse that an event names (the link is set to null) still works');

select * from finish();
rollback;
