-- supabase/tests/0490_deleted_items_recorded_quantity_correction.test.sql
-- pgTAP proof for migration 0490: the one-time correction of soft-deleted
-- items that still carry a recorded quantity. Every row here is made up; the
-- fixture's shape is the test's own (seven items, the count passed as 7).
--
-- S.  The function's posture: SECURITY INVOKER, search_path empty, EXECUTE
--     for no API role and not for PUBLIC.
-- E.  A database with nothing to correct: nothing happens, whatever the pins
--     (this is what the migration did on this fresh database).
-- C.  The negative control: with the low-stock trigger on, clearing one of the
--     made-up items writes a notice (so the trigger switch is needed).
-- N.  Not the pinned organization: nothing changes (not_this_database), also
--     when the pin is the md5 of the organization id alone (the pin folds in
--     created_at); unfilled pins refuse (correction_not_pinned).
-- G.  The pinned organization with a difference: each guard refuses and
--     nothing is kept: G5 fingerprint, G2 count, G2 window, G2 a second
--     organization, G7 active hold, G8 a holding above its item, G9 an active
--     item with auto-archive on, G10 the trigger already off; and a failure
--     injected AFTER the trigger is switched off (a planted stock_movements
--     trigger that raises on the third item): the call throws, the trigger
--     reads O again, and nothing of the partial work is kept.
--     Not tested here: G1 (the role; pgTAP runs as postgres) and the 55P03
--     path (needs a second session holding the table).
-- A.  The full correction on seven made-up items: one placed on rack 1, one
--     split over racks 1 and 2, one partly placed on rack 2, four placed
--     nowhere, one released hold; the test pins them itself (fingerprint and
--     organization pin computed here): items and holdings at 0, nine movement
--     rows of the planned shape in order, one audit row, updated_by null, no
--     notification, the trigger on, the hold untouched; a second call finds
--     nothing to correct.
--
-- Fixtures as the test superuser. begin/rollback: nothing leaks.
-- Namespace 04900000.

begin;

select plan(55);

\set org   '\'04900000-0000-0000-0000-00000000000a\''
\set orgB  '\'04900000-0000-0000-0000-00000000000b\''
\set wh    '\'04900000-0000-0000-0000-0000000000b1\''
\set whB   '\'04900000-0000-0000-0000-0000000000b2\''
\set r1    '\'04900000-0000-0000-0000-0000000000c1\''
\set r2    '\'04900000-0000-0000-0000-0000000000c2\''
\set mgr   '\'04900000-0000-0000-0000-000000000201\''
\set hold  '\'04900000-0000-0000-0000-0000000000d1\''
\set hold2 '\'04900000-0000-0000-0000-0000000000d2\''
\set it1   '\'04900000-0000-0000-0000-000000000101\''
\set it2   '\'04900000-0000-0000-0000-000000000102\''
\set it3   '\'04900000-0000-0000-0000-000000000103\''
\set it4   '\'04900000-0000-0000-0000-000000000104\''
\set itB   '\'04900000-0000-0000-0000-0000000001b1\''

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The fingerprint, as the rollout kit's read computes it (and 01-read.sql).
create function pg_temp.fp() returns text language sql as $$
  with t as (select i.* from public.inventory_items i
              where i.deleted_at is not null and i.quantity_on_hand <> 0)
  select md5(
           coalesce((select string_agg(concat_ws(':', x.id, x.organization_id, x.quantity_on_hand), ',' order by x.id)
                       from t x), '')
        || '#' ||
           coalesce((select string_agg(concat_ws(':', l.id, l.item_id, l.location_id, l.quantity), ',' order by l.id)
                       from public.item_stock_levels l where l.item_id in (select id from t)), '')
        || '#' ||
           coalesce((select string_agg(concat_ws(':', r.id, r.item_id, r.quantity, r.released_at is null), ',' order by r.id)
                       from public.stock_reservations r where r.item_id in (select id from t)), ''))
$$;

-- The organization pin, as the kit's read computes it.
create function pg_temp.orgpin(p uuid) returns text language sql as $$
  select md5(o.id::text || '/' || (extract(epoch from o.created_at))::text) from public.organizations o where o.id = p
$$;

create function pg_temp.run(p_fp text, p_org text, p_count integer default 7,
                            p_from timestamptz default '2026-06-25T00:00:00Z',
                            p_before timestamptz default '2026-08-23T00:00:00Z')
returns jsonb language sql as $$
  select public._correct_deleted_items_quantity_2026_12(p_fp, p_org, p_count, p_from, p_before)
$$;

create function pg_temp.fixture_sum() returns numeric language sql as $$
  select coalesce(sum(quantity_on_hand), 0) from public.inventory_items
   where organization_id = '04900000-0000-0000-0000-00000000000a'
$$;

-- ═══ S. Posture ═════════════════════════════════════════════════════════════
select has_function('public', '_correct_deleted_items_quantity_2026_12',
  array['text', 'text', 'integer', 'timestamp with time zone', 'timestamp with time zone', 'boolean'],
  'S1 the function exists');
select is((select prosecdef from pg_proc
            where oid = 'public._correct_deleted_items_quantity_2026_12(text,text,integer,timestamptz,timestamptz,boolean)'::regprocedure),
          false, 'S2 SECURITY INVOKER');
select is((select proconfig from pg_proc
            where oid = 'public._correct_deleted_items_quantity_2026_12(text,text,integer,timestamptz,timestamptz,boolean)'::regprocedure),
          array['search_path=""'], 'S3 search_path empty');
select ok(not has_function_privilege('anon',
            'public._correct_deleted_items_quantity_2026_12(text,text,integer,timestamptz,timestamptz,boolean)', 'execute'),
          'S4 anon cannot execute');
select ok(not has_function_privilege('authenticated',
            'public._correct_deleted_items_quantity_2026_12(text,text,integer,timestamptz,timestamptz,boolean)', 'execute'),
          'S5 authenticated cannot execute');
select ok(not has_function_privilege('service_role',
            'public._correct_deleted_items_quantity_2026_12(text,text,integer,timestamptz,timestamptz,boolean)', 'execute'),
          'S6 service_role cannot execute');
select is((select count(*)::int from pg_proc p, aclexplode(p.proacl) a
            where p.oid = 'public._correct_deleted_items_quantity_2026_12(text,text,integer,timestamptz,timestamptz,boolean)'::regprocedure
              and a.grantee = 0),
          0, 'S7 no EXECUTE for PUBLIC');

-- ═══ E. Nothing to correct ══════════════════════════════════════════════════
select is((select count(*)::int from public.inventory_items where deleted_at is not null and quantity_on_hand <> 0),
          0, 'E0 precondition: this database has no deleted item with a recorded quantity');
select is(pg_temp.run('PIN-FINGERPRINT-AT-SITTING', 'PIN-ORGANIZATION-AT-SITTING') ->> 'outcome',
          'nothing_to_correct', 'E1 unfilled pins on an empty set: nothing to correct (the migration''s own run here)');
select is(pg_temp.run(md5('x'), md5('y')) ->> 'outcome',
          'nothing_to_correct', 'E2 filled pins on an empty set: nothing to correct');
select is((select count(*)::int from public.audit_logs
            where event = 'stock.adjusted' and metadata ->> 'correction' = 'item-zero-out-2026-12'),
          0, 'E3 no correction record exists');

-- ═══ Fixtures: two made-up organizations, seven deleted items in the first ══
insert into auth.users (id, email, raw_user_meta_data)
  values (:mgr, 'lead@t490.test', '{}'::jsonb);
insert into public.organizations (id, name, slug, created_at) values
  (:org,  'T490 Lantern Co', 't490-lantern', '2025-02-03T04:05:06.789Z'),
  (:orgB, 'T490 Harbor Co',  't490-harbor',  '2025-09-10T11:12:13Z');
insert into public.organization_members (organization_id, user_id, role, accepted_at)
  values (:org, :mgr, 'manager', now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:wh,  :org,  'T490 North', 'WH-T490N', 'active'),
  (:whB, :orgB, 'T490 South', 'WH-T490S', 'active');
insert into public.locations (id, organization_id, warehouse_id, name, type, kind) values
  (:r1, :org, :wh, 'T490 Rack 1', 'bin', 'rack'),
  (:r2, :org, :wh, 'T490 Rack 2', 'bin', 'rack');

-- Seven items, quantities 4 9 6 3 8 5 2 (37 in all); trg_seed_initial_level
-- puts each quantity on its primary rack, then the shape is set by hand:
--   item 1: 4 on rack 1 (in step); item 2: 5 on rack 1 and 4 on rack 2;
--   item 3: 2 of its 6 on rack 2; items 4-7: placed nowhere (level kept at 0).
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, primary_location_id, deleted_at)
select ('04900000-0000-0000-0000-00000000010' || g)::uuid, :org, :wh,
       'T490-L' || g, 'T490 lamp ' || g,
       (array[4, 9, 6, 3, 8, 5, 2])[g]::numeric, 'archived',
       case when g = 3 then :r2::uuid else :r1::uuid end,
       '2026-07-02T15:40:00Z'::timestamptz + (g * 3 || ' days')::interval
  from generate_series(1, 7) g;
update public.item_stock_levels set quantity = 5 where item_id = :it2 and location_id = :r1;
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity) values (:org, :it2, :r2, 4);
update public.item_stock_levels set quantity = 2 where item_id = :it3;
update public.item_stock_levels set quantity = 0
 where item_id in (select id from public.inventory_items where organization_id = :org and sku in ('T490-L4', 'T490-L5', 'T490-L6', 'T490-L7'));

-- One released hold.
insert into public.stock_reservations (id, organization_id, item_id, warehouse_id, quantity, released_at, released_reason)
  values (:hold, :org, :it4, :wh, 2, '2026-03-11T09:30:00Z', 'test release');

select is((select count(*)::int from public.inventory_items where deleted_at is not null and quantity_on_hand <> 0),
          7, 'F1 seven made-up deleted items with a recorded quantity');
select is((select count(*)::int from public.item_stock_levels where organization_id = :org and quantity > 0),
          4, 'F2 four holdings above 0 (rack 1: items 1 and 2; rack 2: items 2 and 3)');

-- ═══ C. Negative control: the trigger would notify ═════════════════════════
create function pg_temp.control() returns integer language plpgsql as $$
declare v integer;
begin
  begin
    update public.inventory_items set quantity_on_hand = 0 where id = '04900000-0000-0000-0000-000000000101';
    select count(*) into v from public.notifications
     where created_at >= now() and metadata ->> 'item_id' = '04900000-0000-0000-0000-000000000101';
    raise exception using errcode = 'XX490', message = v::text;
  exception when sqlstate 'XX490' then
    return v;
  end;
end $$;
select is(pg_temp.control(), 1, 'C1 with the trigger on, clearing one item notifies its one manager (then undone)');
select is(pg_temp.fixture_sum(), 37::numeric, 'C2 the control left nothing behind');

-- ═══ N. Not this database ═══════════════════════════════════════════════════
select throws_like($$ select pg_temp.run('PIN-FINGERPRINT-AT-SITTING', 'PIN-ORGANIZATION-AT-SITTING') $$,
                   '%correction_not_pinned%', 'N1 unfilled pins with something to correct refuse');
select is(pg_temp.run(pg_temp.fp(), pg_temp.orgpin(:orgB)) ->> 'outcome',
          'not_this_database', 'N2 items not in the pinned organization: nothing done');
select is(pg_temp.run(pg_temp.fp(), md5(:org::text)) ->> 'outcome',
          'not_this_database', 'N3 a pin of the organization id alone does not match (created_at is folded in)');
select is(pg_temp.fixture_sum(), 37::numeric, 'N4 nothing changed');

-- ═══ G. The pinned organization with a difference: refused ══════════════════
select throws_like($$ select pg_temp.run(md5('another state'), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a')) $$,
                   '%G5%', 'G1 another fingerprint (the items changed since the read) refuses');
select throws_like($$ select pg_temp.run(pg_temp.fp(), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a'), 8) $$,
                   '%G2%', 'G2 another count refuses');
select throws_like($$ select pg_temp.run(pg_temp.fp(), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a'), 7,
                                         '2026-06-25T00:00:00Z', '2026-07-10T00:00:00Z') $$,
                   '%G2%deleted outside%', 'G3 an item deleted outside the window refuses');
insert into public.stock_reservations (id, organization_id, item_id, warehouse_id, quantity)
  values (:hold2, :org, :it2, :wh, 1);
select throws_like($$ select pg_temp.run(pg_temp.fp(), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a')) $$,
                   '%G7%active hold%', 'G4 an active hold refuses');
delete from public.stock_reservations where id = :hold2;

update public.item_stock_levels set quantity = 5 where item_id = :it1;
select throws_like($$ select pg_temp.run(pg_temp.fp(), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a')) $$,
                   '%G8%', 'G5 a holding above its item''s recorded quantity refuses');
update public.item_stock_levels set quantity = 4 where item_id = :it1;

update public.inventory_items set status = 'active' where id = :it4;
insert into public.organization_modules (organization_id, module_id, tier, settings)
  values (:org, 'inventory', 'core', '{"autoArchiveOnZeroStock":{"enabled":true,"dwellDays":5}}')
  on conflict (organization_id, module_id) do update set settings = excluded.settings;
select throws_like($$ select pg_temp.run(pg_temp.fp(), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a')) $$,
                   '%G9%', 'G6 an active item with auto-archive on refuses');
update public.inventory_items set status = 'archived' where id = :it4;
update public.organization_modules set settings = '{}'::jsonb where organization_id = :org and module_id = 'inventory';

alter table public.inventory_items disable trigger trg_inventory_items_low_stock;
select throws_like($$ select pg_temp.run(pg_temp.fp(), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a')) $$,
                   '%G10%', 'G7 the low-stock trigger already off refuses');
alter table public.inventory_items enable trigger trg_inventory_items_low_stock;

insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, deleted_at)
  values (:itB, :orgB, :whB, 'T490-H1', 'T490 harbor buoy', 3, 'archived', '2026-07-20T08:00:00Z');
select throws_like($$ select pg_temp.run(pg_temp.fp(), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a'), 8) $$,
                   '%G2%organization%', 'G8 a matching item in a second organization refuses');
delete from public.inventory_items where id = :itB;

-- A failure AFTER the trigger switch: a planted trigger raises on the third item's movement row.
create function public.t490_injected_failure() returns trigger language plpgsql as $$
begin
  if new.item_id = '04900000-0000-0000-0000-000000000103' and new.reference_type = 'data_correction' then
    raise exception 't490 injected failure after the trigger switch';
  end if;
  return new;
end $$;
create trigger t490_injected_failure before insert on public.stock_movements
  for each row execute function public.t490_injected_failure();
select throws_like($$ select pg_temp.run(pg_temp.fp(), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a')) $$,
                   '%t490 injected failure%', 'G9 a failure after the switch makes the call throw');
drop trigger t490_injected_failure on public.stock_movements;
drop function public.t490_injected_failure();
select is((select tgenabled::text from pg_trigger
            where tgrelid = 'public.inventory_items'::regclass and tgname = 'trg_inventory_items_low_stock'),
          'O', 'G10 after the failure the low-stock trigger reads O (the switch rolled back with the call)');
select is(pg_temp.fixture_sum(), 37::numeric, 'G11 nothing of the partial work is kept (items 1 and 2 were already cleared in the call)');
select is((select count(*)::int from public.stock_movements where reference_type = 'data_correction')
          + (select count(*)::int from public.audit_logs where metadata ->> 'correction' = 'item-zero-out-2026-12'),
          0, 'G12 no correction row or record is kept after any refusal');

-- ═══ A. The full correction ═════════════════════════════════════════════════
create temp table t490_before as
  select id, quantity_on_hand, deleted_at from public.inventory_items where organization_id = :org;
create temp table t490_fp as select pg_temp.fp() as fp;
create temp table t490_result as
  select pg_temp.run((select fp from t490_fp), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a')) as r;
create temp table t490_cid as select (r ->> 'correction_id')::uuid as cid from t490_result;

select is((select r ->> 'outcome' from t490_result), 'applied', 'A1 outcome applied');
select is((select (r ->> 'items')::int from t490_result), 7, 'A2 seven items');
select is((select (r ->> 'movements')::int from t490_result), 9, 'A3 nine movement rows');
select is((select count(*)::int from public.inventory_items where organization_id = :org and quantity_on_hand <> 0),
          0, 'A4 every recorded quantity is 0');
select is((select count(*)::int from public.item_stock_levels where organization_id = :org and quantity <> 0),
          0, 'A5 every holding is 0');
select is((select count(*)::int from public.item_stock_levels where organization_id = :org),
          8, 'A6 the level rows are kept (none added or removed)');
select is((select count(*)::int from public.inventory_items i join t490_before b on b.id = i.id
            where i.deleted_at is distinct from b.deleted_at),
          0, 'A7 deleted_at unchanged');
select is((select count(*)::int from public.inventory_items where organization_id = :org and updated_by is not null),
          0, 'A8 updated_by is null (System)');

select is((select count(*)::int from public.stock_movements m, t490_cid c
            where m.reference_id = c.cid and m.from_location_id in (:r1, :r2) and m.to_location_id is null),
          4, 'A9 four rows name the rack they cleared');
select is((select count(*)::int from public.stock_movements m, t490_cid c
            where m.reference_id = c.cid and m.from_location_id is null and m.to_location_id is null),
          5, 'A10 five rows with no location');
select is((select count(*)::int from public.stock_movements m, t490_cid c
            where m.reference_id = c.cid
              and m.movement_type = 'correction'
              and m.reason = 'Correction: quantity cleared on an item deleted earlier'
              and m.reference_type = 'data_correction'
              and m.user_id is null and m.via_ledger is true and m.draw is null
              and m.new_quantity = m.previous_quantity + m.quantity_change and m.quantity_change < 0
              and m.organization_id = :org),
          9, 'A11 every row has the planned shape');
select is((select sum(m.quantity_change) from public.stock_movements m, t490_cid c where m.reference_id = c.cid),
          -37::numeric, 'A12 the rows add up to minus the quantities cleared');
select is((select string_agg(m.previous_quantity::int || '>' || m.new_quantity::int || ':' ||
                             coalesce((select l.name from public.locations l where l.id = m.from_location_id), '-'), ' '
                             order by m.created_at)
             from public.stock_movements m, t490_cid c where m.reference_id = c.cid and m.item_id = :it2),
          '9>4:T490 Rack 1 4>0:T490 Rack 2', 'A13 the split item reads 9, 4, 0, rack by rack');
select is((select string_agg(m.previous_quantity::int || '>' || m.new_quantity::int || ':' ||
                             coalesce((select l.name from public.locations l where l.id = m.from_location_id), '-'), ' '
                             order by m.created_at)
             from public.stock_movements m, t490_cid c where m.reference_id = c.cid and m.item_id = :it3),
          '6>4:T490 Rack 2 4>0:-', 'A14 the partly placed item: its holding, then what no location held');

select is((select count(*)::int from public.audit_logs a, t490_cid c
            where a.id = c.cid and a.event = 'stock.adjusted' and a.user_id is null
              and a.organization_id = :org
              and a.metadata ->> 'is_system' = 'true'
              and a.metadata ->> 'correction' = 'item-zero-out-2026-12'
              and a.metadata ->> 'movement_type' = 'correction'
              and a.metadata ->> 'reference_type' = 'data_correction'
              and a.metadata ->> 'entity_type' = 'inventory_item'),
          1, 'A15 one audit row, stock.adjusted, System, of the planned shape');
select is((select jsonb_array_length(a.metadata -> 'items') from public.audit_logs a, t490_cid c where a.id = c.cid),
          7, 'A16 it lists the seven items');
select is((select count(*)::int from public.audit_logs a, t490_cid c,
                  jsonb_array_elements(a.metadata -> 'items') e
            where a.id = c.cid
              and (e ->> 'quantity_before')::numeric =
                  (select b.quantity_on_hand from t490_before b where b.id = (e ->> 'item_id')::uuid)
              and jsonb_array_length(e -> 'movement_ids') >= 1
              and e ? 'status' and e ? 'zero_since' and e ? 'archived_at' and e ? 'updated_by' and e ? 'holdings_before'),
          7, 'A17 each item: its quantity before, its movements, and what a revert needs');
select is((select jsonb_array_length(e -> 'holdings_before') from public.audit_logs a, t490_cid c,
                  jsonb_array_elements(a.metadata -> 'items') e
            where a.id = c.cid and e ->> 'item_id' = '04900000-0000-0000-0000-000000000102'),
          2, 'A18 the split item records both holdings it cleared');
select is((select a.metadata ->> 'fingerprint' from public.audit_logs a, t490_cid c where a.id = c.cid),
          (select fp from t490_fp), 'A19 the record names the fingerprint it applied under');

select is((select count(*)::int from public.notifications n
            where n.created_at >= now()
              and (n.metadata ->> 'item_id') in (select id::text from t490_before)),
          0, 'A20 no notification about these items');
select is((select count(*)::int from public.notifications n
            where n.created_at >= now() and n.user_id = :mgr),
          0, 'A21 no notification to the manager at all');
select is((select tgenabled::text from pg_trigger
            where tgrelid = 'public.inventory_items'::regclass and tgname = 'trg_inventory_items_low_stock'),
          'O', 'A22 the low-stock trigger is on');
select ok((select quantity = 2 and released_at = '2026-03-11T09:30:00Z'::timestamptz
                  and released_reason = 'test release'
             from public.stock_reservations where id = :hold),
          'A23 the released hold is untouched');

select is(pg_temp.run(md5('x'), pg_temp.orgpin('04900000-0000-0000-0000-00000000000a')) ->> 'outcome',
          'nothing_to_correct', 'A24 a second run finds nothing to correct');

select * from finish();
rollback;
