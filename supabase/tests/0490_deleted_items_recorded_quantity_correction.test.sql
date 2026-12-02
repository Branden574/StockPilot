-- supabase/tests/0490_deleted_items_recorded_quantity_correction.test.sql
-- pgTAP proof for migration 0490: the one-time correction of soft-deleted
-- items that still carry a recorded quantity.
--
-- S.  The function's posture: SECURITY INVOKER, search_path empty, EXECUTE
--     for no API role and not for PUBLIC.
-- E.  A database with nothing to correct: nothing happens, whatever the pins
--     (this is what the migration did on this fresh database).
-- C.  The negative control: with the low-stock trigger on, clearing one of the
--     made-up items writes a notice (so the trigger switch is needed).
-- N.  Made-up items, not in the pinned organization: nothing changes, outcome
--     not_this_database; unfilled pins refuse (correction_not_pinned).
-- G.  The pinned organization with a difference: each guard refuses and
--     nothing is kept (G5 fingerprint, G2 count, G2 window, G7 active hold),
--     and the trigger is on after each.
-- A.  The full correction on eleven made-up items in one made-up
--     organization, five holding everything on a rack and six holding nothing
--     on any location, one with a released hold; the test pins them itself
--     by computing their fingerprint and the organization's md5: items and
--     holdings at 0, eleven movement rows of the planned shape (five naming
--     the rack, six with no location), one audit row of the planned shape,
--     no notification, the trigger on, the released hold untouched; a second
--     call finds nothing to correct.
--
-- Fixtures as the test superuser, made-up names. begin/rollback: nothing
-- leaks. Namespace 04900000.

begin;

select plan(45);

\set org   '\'04900000-0000-0000-0000-00000000000a\''
\set wh    '\'04900000-0000-0000-0000-0000000000b1\''
\set rack  '\'04900000-0000-0000-0000-0000000000c1\''
\set mgr   '\'04900000-0000-0000-0000-000000000201\''
\set hold  '\'04900000-0000-0000-0000-0000000000d1\''
\set hold2 '\'04900000-0000-0000-0000-0000000000d2\''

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

create function pg_temp.run(p_fp text, p_org text, p_count integer default 11,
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

-- ═══ Fixtures: one made-up organization, eleven deleted items ═══════════════
insert into auth.users (id, email, raw_user_meta_data)
  values (:mgr, 'manager@t490.test', '{}'::jsonb);
insert into public.organizations (id, name, slug) values (:org, 'T490 Org', 't490-org');
insert into public.organization_members (organization_id, user_id, role, accepted_at)
  values (:org, :mgr, 'manager', now());
insert into public.warehouses (id, organization_id, name, code, status)
  values (:wh, :org, 'T490 Main', 'WH-T490', 'active');
insert into public.locations (id, organization_id, warehouse_id, name, type, kind)
  values (:rack, :org, :wh, 'T490 Rack', 'bin', 'rack');

-- Items 01..05 hold everything on the rack (seeded by trg_seed_initial_level);
-- 06..11 hold nothing on any location (their level row stays, at 0).
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, primary_location_id, deleted_at)
select ('04900000-0000-0000-0000-0000000001' || lpad(g::text, 2, '0'))::uuid, :org, :wh,
       'T490-' || g, 'T490 item ' || g, (g + 1)::numeric, 'archived', :rack,
       '2026-06-25T03:00:00Z'::timestamptz + (g || ' days')::interval
  from generate_series(1, 11) g;
update public.item_stock_levels set quantity = 0
 where organization_id = :org
   and item_id in (select id from public.inventory_items where organization_id = :org and sku in
                   ('T490-6', 'T490-7', 'T490-8', 'T490-9', 'T490-10', 'T490-11'));

-- One released hold (history: the correction leaves it as it is).
insert into public.stock_reservations (id, organization_id, item_id, warehouse_id, quantity, released_at, released_reason)
  values (:hold, :org, '04900000-0000-0000-0000-000000000101', :wh, 1, '2026-05-20T12:00:00Z', 'order completed');

select is((select count(*)::int from public.inventory_items where deleted_at is not null and quantity_on_hand <> 0),
          11, 'F1 eleven made-up deleted items with a recorded quantity');
select is((select count(*)::int from public.item_stock_levels where organization_id = :org and quantity > 0),
          5, 'F2 five of them hold their quantity on the rack');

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
select is(pg_temp.fixture_sum(), 77::numeric, 'C2 the control left nothing behind');

-- ═══ N. Not this database ═══════════════════════════════════════════════════
select throws_like($$ select pg_temp.run('PIN-FINGERPRINT-AT-SITTING', 'PIN-ORGANIZATION-AT-SITTING') $$,
                   '%correction_not_pinned%', 'N1 unfilled pins with something to correct refuse');
select is(pg_temp.run(pg_temp.fp(), md5('04900000-0000-0000-0000-0000000000ff')) ->> 'outcome',
          'not_this_database', 'N2 items not in the pinned organization: nothing done');
select is(pg_temp.fixture_sum(), 77::numeric, 'N3 nothing changed');

-- ═══ G. The pinned organization with a difference: refused ══════════════════
select throws_like($$ select pg_temp.run(md5('another state'), md5('04900000-0000-0000-0000-00000000000a')) $$,
                   '%G5%', 'G1 another fingerprint (the items changed since the read) refuses');
select throws_like($$ select pg_temp.run(pg_temp.fp(), md5('04900000-0000-0000-0000-00000000000a'), 12) $$,
                   '%G2%', 'G2 another count refuses');
select throws_like($$ select pg_temp.run(pg_temp.fp(), md5('04900000-0000-0000-0000-00000000000a'), 11,
                                         '2026-06-25T00:00:00Z', '2026-07-01T00:00:00Z') $$,
                   '%G2%deleted outside%', 'G3 an item deleted outside the window refuses');
insert into public.stock_reservations (id, organization_id, item_id, warehouse_id, quantity)
  values (:hold2, :org, '04900000-0000-0000-0000-000000000102', :wh, 1);
select throws_like($$ select pg_temp.run(pg_temp.fp(), md5('04900000-0000-0000-0000-00000000000a')) $$,
                   '%G7%active hold%', 'G4 an active hold refuses');
delete from public.stock_reservations where id = :hold2;
select is(pg_temp.fixture_sum(), 77::numeric, 'G5 nothing changed after the refusals');
select is((select tgenabled::text from pg_trigger
            where tgrelid = 'public.inventory_items'::regclass and tgname = 'trg_inventory_items_low_stock'),
          'O', 'G6 the low-stock trigger is on after the refusals');

-- ═══ A. The full correction ═════════════════════════════════════════════════
create temp table t490_before as
  select id, quantity_on_hand, deleted_at from public.inventory_items where organization_id = :org;
create temp table t490_fp as select pg_temp.fp() as fp;
create temp table t490_result as
  select pg_temp.run((select fp from t490_fp), md5('04900000-0000-0000-0000-00000000000a')) as r;
create temp table t490_cid as select (r ->> 'correction_id')::uuid as cid from t490_result;

select is((select r ->> 'outcome' from t490_result), 'applied', 'A1 outcome applied');
select is((select (r ->> 'items')::int from t490_result), 11, 'A2 eleven items');
select is((select (r ->> 'movements')::int from t490_result), 11, 'A3 eleven movement rows');
select is((select count(*)::int from public.inventory_items where organization_id = :org and quantity_on_hand <> 0),
          0, 'A4 every recorded quantity is 0');
select is((select count(*)::int from public.item_stock_levels where organization_id = :org and quantity <> 0),
          0, 'A5 every holding is 0');
select is((select count(*)::int from public.item_stock_levels where organization_id = :org),
          11, 'A6 the level rows are kept (none added or removed)');
select is((select count(*)::int from public.inventory_items i join t490_before b on b.id = i.id
            where i.deleted_at is distinct from b.deleted_at),
          0, 'A7 deleted_at unchanged');

-- The movement rows.
select is((select count(*)::int from public.stock_movements m, t490_cid c
            where m.reference_id = c.cid and m.from_location_id = :rack and m.to_location_id is null),
          5, 'A8 five rows name the rack they cleared');
select is((select count(*)::int from public.stock_movements m, t490_cid c
            where m.reference_id = c.cid and m.from_location_id is null and m.to_location_id is null),
          6, 'A9 six rows with no location');
select is((select count(*)::int from public.stock_movements m, t490_cid c
            where m.reference_id = c.cid
              and m.movement_type = 'correction'
              and m.reason = 'Correction: quantity cleared on an item deleted earlier'
              and m.reference_type = 'data_correction'
              and m.user_id is null and m.via_ledger is true and m.draw is null
              and m.new_quantity = 0 and m.previous_quantity = -m.quantity_change
              and m.organization_id = :org),
          11, 'A10 every row has the planned shape and goes from the old quantity to 0');
select is((select sum(m.quantity_change) from public.stock_movements m, t490_cid c where m.reference_id = c.cid),
          -(select sum(quantity_on_hand) from t490_before), 'A11 the rows add up to minus the quantities cleared');

-- The audit row.
select is((select count(*)::int from public.audit_logs a, t490_cid c
            where a.id = c.cid and a.event = 'stock.adjusted' and a.user_id is null
              and a.organization_id = :org
              and a.metadata ->> 'is_system' = 'true'
              and a.metadata ->> 'correction' = 'item-zero-out-2026-12'
              and a.metadata ->> 'movement_type' = 'correction'
              and a.metadata ->> 'reference_type' = 'data_correction'
              and a.metadata ->> 'entity_type' = 'inventory_item'),
          1, 'A12 one audit row, stock.adjusted, System, of the planned shape');
select is((select jsonb_array_length(a.metadata -> 'items') from public.audit_logs a, t490_cid c where a.id = c.cid),
          11, 'A13 it lists the eleven items');
select is((select count(*)::int from public.audit_logs a, t490_cid c,
                  jsonb_array_elements(a.metadata -> 'items') e
            where a.id = c.cid
              and (e ->> 'quantity_before')::numeric =
                  (select b.quantity_on_hand from t490_before b where b.id = (e ->> 'item_id')::uuid)
              and jsonb_array_length(e -> 'movement_ids') = 1
              and e ? 'status' and e ? 'zero_since' and e ? 'archived_at' and e ? 'holdings_before'),
          11, 'A14 each item: its quantity before, its movement, and what a revert needs');
select is((select jsonb_array_length(e -> 'holdings_before') from public.audit_logs a, t490_cid c,
                  jsonb_array_elements(a.metadata -> 'items') e
            where a.id = c.cid and e ->> 'item_id' = '04900000-0000-0000-0000-000000000101'),
          1, 'A15 an in-step item records the holding it cleared');
select is((select a.metadata ->> 'fingerprint' from public.audit_logs a, t490_cid c where a.id = c.cid),
          (select fp from t490_fp), 'A16 the record names the fingerprint it applied under');

-- Nobody was told; the trigger is on; the released hold is untouched.
select is((select count(*)::int from public.notifications n
            where n.created_at >= now()
              and (n.metadata ->> 'item_id') in (select id::text from t490_before)),
          0, 'A17 no notification about these items');
select is((select count(*)::int from public.notifications n
            where n.created_at >= now() and n.user_id = :mgr),
          0, 'A18 no notification to the manager at all');
select is((select tgenabled::text from pg_trigger
            where tgrelid = 'public.inventory_items'::regclass and tgname = 'trg_inventory_items_low_stock'),
          'O', 'A19 the low-stock trigger is on');
select ok((select quantity = 1 and released_at = '2026-05-20T12:00:00Z'::timestamptz
                  and released_reason = 'order completed'
             from public.stock_reservations where id = :hold),
          'A20 the released hold is untouched');

-- Again: nothing left to correct.
select is(pg_temp.run(md5('x'), md5('04900000-0000-0000-0000-00000000000a')) ->> 'outcome',
          'nothing_to_correct', 'A21 a second run finds nothing to correct');

select * from finish();
rollback;
