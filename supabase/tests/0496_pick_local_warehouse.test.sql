-- supabase/tests/0496_pick_local_warehouse.test.sql
-- pgTAP proof for migration 0496: a pick with no rack choice takes stock only
-- from its order's warehouse, and only from live places; every other caller of
-- the draw engine draws exactly as before.
--
-- P. Text proofs: each of the five bodies minus its '-- pick-local' lines IS
--    the body it was built from (the engine: 0495's 6a942013, and minus
--    0495's lines too the 0373 body 9c3301fe; complete_picking: 0365's
--    b8f1ef1f; complete_picking_with_racks: 0495's 21c1c86c, and minus its
--    pick-rack lines it is complete_picking's new body exactly;
--    pick_rack_options: 0495's; order_readiness_facts: 0390's 2f3fb057); the
--    tagged line counts; only the two picks set the flag, and only the
--    engine reads it.
-- A. Posture: SECURITY DEFINER, search_path, owner and EXECUTE of the five
--    unchanged; the comments name 0496.
-- L. The pick: other-warehouse and archived stock untouched; organization-
--    level racks and Sites, and Sites and Unplaced in the order's warehouse,
--    still drawn, in the same order; short in the order's warehouse:
--    P0001 pick_short_in_warehouse with its numbers and nothing moved (an
--    explicit pick, nothing local at all, a one-click pick, and through
--    complete_picking_with_racks); complete_picking_with_racks with NULL and
--    with [] is complete_picking exactly; a line with chosen racks draws as
--    in 0495 while a line without draws locally. One-click takes at most
--    what live places here hold (Staging counted) and the rest stays owed;
--    stock waiting in Staging still refuses. A refused line 2 rolls back
--    line 1; a smaller entered quantity completes; a later draw in the same
--    transaction after a caught refusal is unaffected; limited staff get the
--    same refusal; a created_at tie is broken by the place's id.
-- K. The facts: order_readiness_facts counts here exactly what the pick
--    draws (an archived place nowhere), the shared rule of the approval
--    warning: here's pickable and Staging are the refusal's numbers.
-- D. The difference, shown on one fixture: the same pick under 0495's engine
--    (its body put back inside a rolled-back subtransaction) took warehouse
--    two's rack and the archived rack.
-- N. Every other caller, each on a fixture that reaches another warehouse or
--    an archived place: manual removal (placed, the phone shape; 'any', the
--    web), shipments, receipt reversal, kits, returns, cycle counts and the
--    cancel restock. Each runs under the live engine and under 0495's, in
--    rolled-back subtransactions: holdings, on hand, movements, draws and
--    errors are identical, and the literal shows the other warehouse or the
--    archived place drawn.
-- R. pick_rack_options counts only the places a pick takes: suggested_take
--    and unlisted_take are what the pick does; other-warehouse and archived
--    holdings change nothing it returns.
-- F. The flag: put back after the pick; a value for another item or another
--    transaction is ignored; honoured only for a recorded placed decrement.
--
-- Roles: fixtures as the test superuser; calls as `authenticated` with
-- request.jwt.claim.sub (the shipment posting, closed to every API role since
-- 0356, as the superuser with the manager's claim). begin/rollback: nothing
-- leaks. Namespace c0496000. Made-up data only.

begin;

select plan(42);

\set org   '\'c0496000-0000-0000-0000-000000000001\''
\set mgr   '\'c0496000-0000-0000-0000-000000000002\''
\set stf   '\'c0496000-0000-0000-0000-000000000003\''
\set stfB  '\'c0496000-0000-0000-0000-000000000004\''
\set wh1   '\'c0496000-0000-0000-0000-000000000010\''
\set wh2   '\'c0496000-0000-0000-0000-000000000011\''
\set r2    '\'c0496000-0000-0000-0000-000000000020\''
\set rD    '\'c0496000-0000-0000-0000-000000000021\''
\set rO    '\'c0496000-0000-0000-0000-000000000022\''
\set sO    '\'c0496000-0000-0000-0000-000000000023\''
\set s2    '\'c0496000-0000-0000-0000-000000000024\''
\set rA    '\'c0496000-0000-0000-0000-000000000025\''
\set sS    '\'c0496000-0000-0000-0000-000000000026\''
\set rB    '\'c0496000-0000-0000-0000-000000000027\''
\set chr   '\'c0496000-0000-0000-0000-000000000030\''
\set shp   '\'c0496000-0000-0000-0000-000000000031\''
\set po    '\'c0496000-0000-0000-0000-000000000032\''
\set pol   '\'c0496000-0000-0000-0000-000000000033\''
\set bnd   '\'c0496000-0000-0000-0000-000000000034\''
\set ret   '\'c0496000-0000-0000-0000-000000000035\''
\set cc    '\'c0496000-0000-0000-0000-000000000036\''
\set ccl   '\'c0496000-0000-0000-0000-000000000037\''
\set rT1   '\'c0496000-0000-0000-0000-000000000028\''
\set rT2   '\'c0496000-0000-0000-0000-000000000029\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr,  'mgr-0496@test.local',  '{}'::jsonb),
  (:stf,  'stf-0496@test.local',  '{}'::jsonb),
  (:stfB, 'stfb-0496@test.local', '{}'::jsonb) on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:org, 'Local Pick Org 0496', 'local-pick-0496') on conflict (id) do nothing;
update public.organization_modules set enabled = true where organization_id = :org and module_id = 'orders';
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org, :mgr,  'manager', now()),
  (:org, :stf,  'staff',   now()),
  (:org, :stfB, 'staff',   now()) on conflict do nothing;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:wh1, :org, 'LP One', 'WH-LP-0496-1', 'active'),
  (:wh2, :org, 'LP Two', 'WH-LP-0496-2', 'active') on conflict (id) do nothing;
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id) values
  (:org, :stf,  :wh1),
  (:org, :stfB, :wh2) on conflict do nothing;

-- Location age decides the automatic order, so it is pinned. Warehouse two's
-- rack and the archived rack are the OLDEST: without 0496 a pick took them
-- first.
insert into public.locations (id, organization_id, warehouse_id, name, type, kind, created_at, deleted_at) values
  (:r2, :org, :wh2, 'LP-2-R1',     'shelf', 'rack', '2019-01-01', null),
  (:rD, :org, :wh1, 'LP-ARCHIVED', 'shelf', 'rack', '2019-02-01', '2020-06-01'),
  (:rO, :org, null, 'LP-ORG-R1',   'shelf', 'rack', '2019-03-01', null),
  (:sO, :org, null, 'LP Org Site', 'other', null,   '2019-04-01', null),
  (:s2, :org, :wh2, 'LP Two Site', 'other', null,   '2019-05-01', null),
  (:rA, :org, :wh1, 'LP-A',        'shelf', 'rack', '2020-01-01', null),
  (:sS, :org, :wh1, 'LP Site',     'other', null,   '2020-01-02', null),
  (:rB, :org, :wh1, 'LP-B',        'shelf', 'rack', '2020-01-03', null),
  -- Two racks made at the same instant: the place's id breaks the tie.
  (:rT2, :org, :wh1, 'LP-T2',      'shelf', 'rack', '2021-01-01', null),
  (:rT1, :org, :wh1, 'LP-T1',      'shelf', 'rack', '2021-01-01', null)
  on conflict (id) do nothing;
select public.ensure_warehouse_placement_locations(:wh1);
select public.ensure_warehouse_placement_locations(:wh2);

-- Short labels for every place (two warehouses each have a Staging and an
-- Unplaced of the same name).
create temp table lbl (id uuid primary key, tag text not null);
grant select on lbl to authenticated;
insert into lbl values (:r2, 'R2'), (:rD, 'ARCH'), (:rO, 'ORG'), (:sO, 'ORGSITE'), (:s2, 'SITE2'),
                       (:rA, 'A'), (:sS, 'SITE'), (:rB, 'B'), (:rT1, 'T1'), (:rT2, 'T2');
insert into lbl select id, 'U1' from public.locations where warehouse_id = :wh1 and kind = 'unplaced' and deleted_at is null;
insert into lbl select id, 'STG1' from public.locations where warehouse_id = :wh1 and kind = 'staging' and deleted_at is null;
insert into lbl select id, 'U2' from public.locations where warehouse_id = :wh2 and kind = 'unplaced' and deleted_at is null;
insert into lbl select id, 'STG2' from public.locations where warehouse_id = :wh2 and kind = 'staging' and deleted_at is null;
select id as "u1" from lbl where tag = 'U1' \gset
select id as "stg1" from lbl where tag = 'STG1' \gset
select id as "stg2" from lbl where tag = 'STG2' \gset

-- Items (all in warehouse one) and their holdings. h(item, place, quantity).
create temp table fx_item (k text primary key, id uuid not null);
grant select on fx_item to authenticated;
insert into fx_item (k, id) values
  ('loc', 'c0496000-0000-0000-0000-0000000001a1'),  -- L1: every kind of place
  ('unp', 'c0496000-0000-0000-0000-0000000001a2'),  -- L2: Unplaced last
  ('shr', 'c0496000-0000-0000-0000-0000000001a3'),  -- L3: short here, plenty elsewhere
  ('zer', 'c0496000-0000-0000-0000-0000000001a4'),  -- L4: nothing here
  ('one', 'c0496000-0000-0000-0000-0000000001a5'),  -- L5: one-click, short here
  ('rck', 'c0496000-0000-0000-0000-0000000001a6'),  -- L8: racks chosen
  ('rc2', 'c0496000-0000-0000-0000-0000000001a7'),  -- L8: no racks, same order
  ('flg', 'c0496000-0000-0000-0000-0000000001a8'),  -- F1
  ('tw1', 'c0496000-0000-0000-0000-0000000001c1'),  -- L9: line one, enough here
  ('tw2', 'c0496000-0000-0000-0000-0000000001c2'),  -- L9: line two, short here
  ('sml', 'c0496000-0000-0000-0000-0000000001c3'),  -- L10: fewer entered
  ('osg', 'c0496000-0000-0000-0000-0000000001c4'),  -- L11: one-click, Staging here
  ('lim', 'c0496000-0000-0000-0000-0000000001c5'),  -- L13: limited staff
  ('tie', 'c0496000-0000-0000-0000-0000000001c6'),  -- L14: created_at tie
  ('x',   'c0496000-0000-0000-0000-0000000001b1'),  -- N: manual removal, shipment, cancel, flag
  ('v',   'c0496000-0000-0000-0000-0000000001b2'),  -- N: receipt reversal
  ('k1',  'c0496000-0000-0000-0000-0000000001b3'),  -- N: kit part one
  ('k2',  'c0496000-0000-0000-0000-0000000001b4'),  -- N: kit part two
  ('r',   'c0496000-0000-0000-0000-0000000001b5'),  -- N: return scrap
  ('c',   'c0496000-0000-0000-0000-0000000001b6');  -- N: cycle count
create temp table fx_hold (k text not null, loc uuid not null, q numeric not null);
insert into fx_hold (k, loc, q) values
  ('loc', :r2, 3), ('loc', :rD, 2), ('loc', :rO, 1), ('loc', :sO, 1), ('loc', :s2, 1),
  ('loc', :rA, 2), ('loc', :sS, 1), ('loc', :'u1', 1),
  ('unp', :r2, 5), ('unp', :rA, 1), ('unp', :'u1', 3),
  ('shr', :r2, 10), ('shr', :rD, 5), ('shr', :rA, 2), ('shr', :'stg1', 3), ('shr', :'stg2', 4),
  ('zer', :r2, 5),
  ('one', :r2, 6), ('one', :rA, 1),
  ('rck', :r2, 4), ('rck', :rA, 2), ('rck', :rB, 3),
  ('rc2', :r2, 1), ('rc2', :rA, 2),
  ('flg', :r2, 1), ('flg', :rA, 1),
  ('tw1', :rA, 2),
  ('tw2', :r2, 5), ('tw2', :rA, 1),
  ('sml', :r2, 5), ('sml', :rA, 2),
  ('osg', :r2, 5), ('osg', :rA, 1), ('osg', :'stg1', 2),
  ('lim', :r2, 4), ('lim', :rA, 1),
  ('tie', :rT2, 1), ('tie', :rT1, 1),
  ('x', :r2, 2), ('x', :rD, 1), ('x', :rA, 1), ('x', :sS, 1), ('x', :'u1', 1), ('x', :'stg1', 2), ('x', :'stg2', 5),
  ('v', :'stg2', 6),
  ('k1', :r2, 1), ('k1', :rA, 2),
  ('k2', :rD, 1), ('k2', :rA, 1),
  ('r', :'stg1', 1), ('r', :'stg2', 5),
  ('c', :r2, 2), ('c', :rA, 2), ('c', :sS, 1);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type)
select f.id, :org, :wh1, 'LP-' || upper(f.k), 'Local pick ' || f.k,
       coalesce((select sum(h.q) from fx_hold h where h.k = f.k), 0), 'active', 'none'
  from fx_item f
on conflict (id) do nothing;
delete from public.item_stock_levels where item_id in (select id from fx_item);
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity)
select :org, f.id, h.loc, h.q from fx_hold h join fx_item f on f.k = h.k;

-- Orders (all in warehouse one) and lines.
create temp table fx_order (k text primary key, id uuid not null, status text not null, num int not null);
insert into fx_order (k, id, status, num) values
  ('loc', 'c0496000-0000-0000-0000-0000000002a1', 'picking_in_progress', 9601),
  ('unp', 'c0496000-0000-0000-0000-0000000002a2', 'picking_in_progress', 9602),
  ('shr', 'c0496000-0000-0000-0000-0000000002a3', 'picking_in_progress', 9603),
  ('zer', 'c0496000-0000-0000-0000-0000000002a4', 'picking_in_progress', 9604),
  ('one', 'c0496000-0000-0000-0000-0000000002a5', 'pick_slip_generated', 9605),
  ('rck', 'c0496000-0000-0000-0000-0000000002a6', 'picking_in_progress', 9606),
  ('flg', 'c0496000-0000-0000-0000-0000000002a7', 'picking_in_progress', 9607),
  ('two', 'c0496000-0000-0000-0000-0000000002a8', 'picking_in_progress', 9608),
  ('sml', 'c0496000-0000-0000-0000-0000000002a9', 'picking_in_progress', 9609),
  ('osg', 'c0496000-0000-0000-0000-0000000002aa', 'pick_slip_generated', 9610),
  ('lim', 'c0496000-0000-0000-0000-0000000002ab', 'picking_in_progress', 9613),
  ('tie', 'c0496000-0000-0000-0000-0000000002ac', 'picking_in_progress', 9614),
  ('cn',  'c0496000-0000-0000-0000-0000000002b1', 'picking_complete',    9611),
  ('ret', 'c0496000-0000-0000-0000-0000000002b2', 'in_transit',          9612);
insert into public.order_requests (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type, order_number)
select o.id, :org, :wh1, o.status, :mgr, 'internal', 'pickup', o.num from fx_order o
on conflict (id) do nothing;
create temp table fx_line (k text primary key, id uuid not null, ord text not null, item text not null,
                           requested numeric not null, fulfilled numeric not null, picked numeric);
grant select on fx_line to authenticated;
insert into fx_line (k, id, ord, item, requested, fulfilled, picked) values
  ('loc', 'c0496000-0000-0000-0000-0000000003a1', 'loc', 'loc', 5, 0, 5),
  ('unp', 'c0496000-0000-0000-0000-0000000003a2', 'unp', 'unp', 3, 0, 3),
  ('shr', 'c0496000-0000-0000-0000-0000000003a3', 'shr', 'shr', 4, 0, 4),
  ('zer', 'c0496000-0000-0000-0000-0000000003a4', 'zer', 'zer', 2, 0, 2),
  ('one', 'c0496000-0000-0000-0000-0000000003a5', 'one', 'one', 3, 0, null),
  ('rck', 'c0496000-0000-0000-0000-0000000003a6', 'rck', 'rck', 3, 0, 3),
  ('rc2', 'c0496000-0000-0000-0000-0000000003a7', 'rck', 'rc2', 2, 0, 2),
  ('flg', 'c0496000-0000-0000-0000-0000000003a8', 'flg', 'flg', 1, 0, 1),
  ('tw1', 'c0496000-0000-0000-0000-0000000003c1', 'two', 'tw1', 2, 0, 2),
  ('tw2', 'c0496000-0000-0000-0000-0000000003c2', 'two', 'tw2', 3, 0, 3),
  ('sml', 'c0496000-0000-0000-0000-0000000003c3', 'sml', 'sml', 4, 0, 2),
  ('osg', 'c0496000-0000-0000-0000-0000000003c4', 'osg', 'osg', 3, 0, null),
  ('lim', 'c0496000-0000-0000-0000-0000000003c5', 'lim', 'lim', 3, 0, 3),
  ('tie', 'c0496000-0000-0000-0000-0000000003c6', 'tie', 'tie', 1, 0, 1),
  ('cn',  'c0496000-0000-0000-0000-0000000003b1', 'cn',  'x',   2, 0, 2),
  ('ret', 'c0496000-0000-0000-0000-0000000003b2', 'ret', 'r',   5, 5, null);
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled, quantity_picked)
select l.id, o.id, i.id, l.requested, l.fulfilled, l.picked
  from fx_line l join fx_order o on o.k = l.ord join fx_item i on i.k = l.item
on conflict (id) do nothing;

-- The limited staff member (warehouse one only) is the order's picker.
update public.order_requests set assigned_picker_id = :stf where id = 'c0496000-0000-0000-0000-0000000002ab';

-- The other callers' fixtures (the 0373 D shapes).
insert into public.charters (id, organization_id, name) values (:chr, :org, 'LP Charter 0496') on conflict (id) do nothing;
insert into public.shipments (id, organization_id, source_warehouse_id, work_order_number, status, destination_charter_id)
values (:shp, :org, :wh1, 'WO-LP-0496', 'draft', :chr);
insert into public.shipment_lines (shipment_id, organization_id, item_id, qty_shipped, line_order)
select :shp, :org, id, 2, 1 from fx_item where k = 'x';
insert into public.purchase_orders (id, organization_id, po_number, status)
values (:po, :org, 'LP-PO-0496', 'ordered');
insert into public.purchase_order_items (id, organization_id, purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost)
select :pol, :org, :po, id, 10, 0, 5 from fx_item where k = 'v';
insert into public.bundles (id, organization_id, name, sku, is_active, preassembly_enabled)
values (:bnd, :org, 'LP Kit 0496', 'LP-KIT-0496', true, true);
insert into public.bundle_components (bundle_id, item_id, quantity, is_optional)
select :bnd, id, 1, false from fx_item where k in ('k1', 'k2');
insert into public.returns (id, organization_id, order_request_id, status)
select :ret, :org, id, 'received' from fx_order where k = 'ret';
insert into public.return_lines (return_id, organization_id, order_request_line_id, item_id, quantity, disposition)
select :ret, :org, l.id, i.id, 2, 'scrap' from fx_line l join fx_item i on i.k = l.item where l.k = 'ret';
-- The count: item c holds stock at three places, so no counted place is
-- inferred and the whole variance goes through the engine (0373 D24).
insert into public.cycle_counts (id, organization_id, warehouse_id, status, scope, started_by, started_at)
values (:cc, :org, :wh1, 'in_progress', 'selection', :mgr, now() - interval '1 hour');
insert into public.cycle_count_lines (id, cycle_count_id, item_id, warehouse_id, expected_quantity)
select :ccl, :cc, id, :wh1, 5 from fx_item where k = 'c';
update public.cycle_count_lines set counted_quantity = 3, counted_by = :mgr, counted_at = now() where id = :ccl;

-- ── Helpers ──────────────────────────────────────────────────────────────
create function pg_temp.oid(p_k text) returns uuid language sql stable as $$ select id from fx_order where k = p_k $$;
create function pg_temp.iid(p_k text) returns uuid language sql stable as $$ select id from fx_item where k = p_k $$;
create function pg_temp.lid(p_k text) returns uuid language sql stable as $$ select id from fx_line where k = p_k $$;
create function pg_temp.tag(p_loc uuid) returns text language sql stable as $$
  select coalesce((select tag from lbl where id = p_loc), '?')
$$;
-- One item's holdings, on hand, and every movement with its draw:
-- 'A=1,B=2 qoh=3 [transfer:-2:A:-1:placed,B:-1:placed]'.
create function pg_temp.state(p_item uuid) returns text language sql stable as $$
  select coalesce((select string_agg(pg_temp.tag(s.location_id) || '=' || trim_scale(s.quantity)::text, ',' order by pg_temp.tag(s.location_id) collate "C")
                     from public.item_stock_levels s where s.item_id = p_item), '')
         || ' qoh=' || (select trim_scale(quantity_on_hand)::text from public.inventory_items where id = p_item)
         || ' [' || coalesce((
              select string_agg(m.movement_type || ':' || trim_scale(m.quantity_change)::text
                                || coalesce(':' || (select string_agg(pg_temp.tag(h.location_id) || ':' || trim_scale(h.quantity)::text || ':' || h.step, ',' order by h.ord)
                                                      from unnest((m.draw).holdings) with ordinality as h(location_id, quantity, step, location_kind, location_warehouse_id, actor_scope, ord)), ''),
                                ' ' order by m.movement_type collate "C", m.quantity_change)
                from public.stock_movements m where m.item_id = p_item), '') || ']'
$$;
-- An order's status and its lines' picked quantities, in line order:
-- 'order picking_complete picked=1/3' (picked/requested).
create function pg_temp.ostate(p_k text) returns text language sql stable as $$
  select 'order ' || o.status || ' picked=' || coalesce((
           select string_agg(coalesce(trim_scale(l.quantity_picked)::text, '-') || '/' || trim_scale(l.quantity_requested)::text, ',' order by l.id)
             from public.order_request_lines l where l.order_request_id = o.id), '')
    from public.order_requests o where o.id = (select id from fx_order where k = p_k)
$$;
-- One statement as `authenticated` with p_sub's claims, in a subtransaction:
-- KEPT when it succeeds ('no error'); otherwise 'SQLSTATE:message[:detail]'.
create function pg_temp.err_as(p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_detail text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('role', 'authenticated', true);
    execute p_sql;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    return v_state || ':' || v_msg || coalesce(':' || nullif(v_detail, ''), '');
  end;
  return 'no error';
end $$;
-- The same as the superuser with p_sub's claim (no role switch).
create function pg_temp.err_su(p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_detail text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    execute p_sql;
    perform set_config('request.jwt.claim.sub', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    return v_state || ':' || v_msg || coalesce(':' || nullif(v_detail, ''), '');
  end;
  return 'no error';
end $$;
-- Runs p_sql under the live engine ('live') or under 0495's ('0495': the
-- live definition minus its '-- pick-local' lines, which P1 proves is 0495's
-- body), and returns its outcome and the items' state after it. ALWAYS rolled
-- back: every run starts from the same fixture.
create function pg_temp.run(p_engine text, p_sub uuid, p_sql text, p_items text[], p_su boolean default false)
returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_engine = '0495' then
      execute regexp_replace(pg_get_functiondef('ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure),
                             '\n[^\n]*-- pick-local[^\n]*', '', 'g');
      if (select md5(prosrc) from pg_proc where oid = 'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure)
         is distinct from '6a9420130554a73e02d6578c2845d46b' then
        raise exception 'the 0495 engine was not put back';
      end if;
    elsif p_engine <> 'live' then
      raise exception 'engine %?', p_engine;
    end if;
    v := case when p_su then pg_temp.err_su(p_sub, p_sql) else pg_temp.err_as(p_sub, p_sql) end;
    v := v || ' => ' || (select string_agg(case when k like 'order:%' then pg_temp.ostate(substr(k, 7))
                                                else k || ' ' || pg_temp.state(pg_temp.iid(k)) end, ' ; ' order by ord)
                           from unnest(p_items) with ordinality as t(k, ord));
    raise exception using errcode = 'ZX496';
  exception when sqlstate 'ZX496' then
    null;
  end;
  return v;
end $$;
-- The same call under both engines, as 'live || 0495' when they differ, or
-- the one outcome when they are the same.
create function pg_temp.both(p_sub uuid, p_sql text, p_items text[], p_su boolean default false)
returns text language plpgsql as $$
declare a text; b text;
begin
  a := pg_temp.run('live', p_sub, p_sql, p_items, p_su);
  b := pg_temp.run('0495', p_sub, p_sql, p_items, p_su);
  return case when a = b then 'SAME ' || a else 'LIVE ' || a || ' || 0495 ' || b end;
end $$;
create function pg_temp.pick(p_k text) returns text language sql stable as $$
  select format('select public.complete_picking(%L)', pg_temp.oid(p_k))
$$;
-- pick_rack_options as p_sub: 'tag:quantity:list_order:suggested_take,...|suggested_for|unlisted_take'.
create function pg_temp.opts(p_sub uuid, p_order uuid) returns text language plpgsql as $$
declare v_out text;
begin
  perform set_config('request.jwt.claim.sub', p_sub::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  select string_agg(pg_temp.tag(o.location_id) || ':' || trim_scale(o.quantity) || ':' || o.list_order || ':' || trim_scale(o.suggested_take), ',' order by o.list_order)
         || '|' || trim_scale(min(o.suggested_for)) || '|' || trim_scale(min(o.unlisted_take))
    into v_out
    from public.pick_rack_options(p_order) o;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  return coalesce(v_out, '<none>');
end $$;

-- ══ P. Text proofs ════════════════════════════════════════════════════════
create function pg_temp.strip(p_src text, p_tag text) returns text language sql immutable as $$
  select regexp_replace(p_src, '\n[^\n]*-- ' || p_tag || '[^\n]*', '', 'g')
$$;
select is(
  (select md5(pg_temp.strip(prosrc, 'pick-local')) || '|' || md5(pg_temp.strip(pg_temp.strip(prosrc, 'pick-local'), 'pick-rack'))
     from pg_proc where oid = 'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure),
  '6a9420130554a73e02d6578c2845d46b|9c3301fedd607398dccc72c7b4cfe371',
  'P1: the engine minus its pick-local lines IS 0495''s body, and minus 0495''s too the 0373 body: without the flag every draw is unchanged');
-- Re-pinned by 0497: both bodies are first taken back to 0496's (the lines
-- tagged -- same-item removed and the loop's for update of ii put back; 0497 P1).
select is(
  (select md5(pg_temp.strip(replace(regexp_replace(c.prosrc, '\n[^\n]*-- same-item[^\n]*', '', 'g'), E'\n    order by l.item_id\n  loop', E'\n    order by l.item_id\n    for update of ii\n  loop'), 'pick-local')) || '|' || md5(pg_temp.strip(replace(regexp_replace(w.prosrc, '\n[^\n]*-- same-item[^\n]*', '', 'g'), E'\n    order by l.item_id\n  loop', E'\n    order by l.item_id\n    for update of ii\n  loop'), 'pick-local')) || '|'
          || (pg_temp.strip(w.prosrc, 'pick-rack') = c.prosrc)::text
     from pg_proc c, pg_proc w
    where c.oid = 'public.complete_picking(uuid)'::regprocedure
      and w.oid = 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure),
  'b8f1ef1fb01efa5c04c916c178129541|21c1c86c683bf16f99be25ed8953b50a|true',
  'P2: complete_picking minus its pick-local lines (and 0497''s same-item lines) IS the 0365 body; complete_picking_with_racks minus them IS 0495''s, and minus its pick-rack lines it is complete_picking''s new body exactly');
-- Re-pinned by 0498: pick_rack_options is first taken back to 0496's (the
-- lines tagged -- item-walk removed, its two reads of walked read as
-- drawable; 0498 P1).
select is(
  (select md5(pg_temp.strip(replace(pg_temp.strip(prosrc, 'item-walk'), 'from walked d', 'from drawable d'), 'pick-local')) from pg_proc where oid = 'public.pick_rack_options(uuid)'::regprocedure)
  || '|' || (select md5(pg_temp.strip(prosrc, 'pick-local')) from pg_proc where oid = 'public.order_readiness_facts(uuid)'::regprocedure),
  '7c2f7f7d065b14de294f966234bae4f5|2f3fb057bacda8143377ecd9c2c5e6e2',
  'P3: pick_rack_options minus its pick-local lines (and 0498''s item-walk lines) IS 0495''s body; order_readiness_facts minus its pick-local lines IS 0390''s');
select is(
  (select string_agg(p.proname || '=' || (select count(*) from regexp_matches(p.prosrc, '\n[^\n]*-- pick-local', 'g'))::text, ',' order by p.proname)
     from pg_proc p
    where p.oid in ('ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure,
                    'public.complete_picking(uuid)'::regprocedure,
                    'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure,
                    'public.pick_rack_options(uuid)'::regprocedure,
                    'public.order_readiness_facts(uuid)'::regprocedure))
  || '|' || (select (select count(*) from regexp_matches(prosrc, 'for v_lvl in\n', 'g'))::text || '|'
                    || (select count(*) from regexp_matches(prosrc, '\n[^\n]*-- 0373', 'g'))::text || '|'
                    || (select count(*) from regexp_matches(prosrc, '\n[^\n]*-- pick-rack', 'g'))::text
               from pg_proc where oid = 'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure),
  'apply_level_delta_for=22,complete_picking=8,complete_picking_with_racks=8,order_readiness_facts=2,pick_rack_options=3|3|11|19',
  'P4: 22 tagged lines in the engine, 8 in each pick function (the flag and the one-click cap), 3 in pick_rack_options and 2 in order_readiness_facts; the engine keeps its three draw loops, its eleven 0373 lines and its nineteen pick-rack lines');
select is(
  (select string_agg(p.oid::regprocedure::text, ',' order by p.oid::regprocedure::text collate "C")
     from pg_proc p where p.prosrc like '%stockpilot.pick_local%')
  || '|' || (select string_agg(p.oid::regprocedure::text, ',' order by p.oid::regprocedure::text collate "C")
               from pg_proc p where p.prosrc ~ $r$set_config\('stockpilot\.pick_local'$r$),
  'complete_picking(uuid),complete_picking_with_racks(uuid,jsonb),ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'
  || '|complete_picking(uuid),complete_picking_with_racks(uuid,jsonb)',
  'P5: only the two pick functions set stockpilot.pick_local; the engine alone reads it');

-- ══ A. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '') || '|'
                     || pg_get_userbyid(p.proowner) || '|' || has_function_privilege('authenticated', p.oid, 'execute')
                     || '|' || has_function_privilege('anon', p.oid, 'execute')
                     || '|' || (coalesce(obj_description(p.oid, 'pg_proc'), '') like '%0496%'),
                     E'\n' order by p.oid::regprocedure::text collate "C")
     from pg_proc p
    where p.oid in ('ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure,
                    'public.complete_picking(uuid)'::regprocedure,
                    'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure,
                    'public.pick_rack_options(uuid)'::regprocedure,
                    'public.order_readiness_facts(uuid)'::regprocedure)),
  'complete_picking(uuid)|true|{"search_path=public, extensions"}|postgres|true|false|false' || E'\n' ||
  'complete_picking_with_racks(uuid,jsonb)|true|{"search_path=public, extensions"}|postgres|true|false|true' || E'\n' ||
  'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)|true|{search_path=public}|postgres|true|false|true' || E'\n' ||
  'order_readiness_facts(uuid)|true|{"search_path=public, pg_temp"}|postgres|true|false|true' || E'\n' ||
  'pick_rack_options(uuid)|true|{"search_path=public, pg_temp"}|postgres|true|false|true',
  'A1: the five keep SECURITY DEFINER, search_path, owner and EXECUTE (authenticated, never anon); every comment but complete_picking''s names 0496');

-- ══ L. The pick ═══════════════════════════════════════════════════════════
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('loc'), array['loc']),
  'no error => loc A=0,ARCH=2,ORG=0,ORGSITE=0,R2=3,SITE=0,SITE2=1,U1=1 qoh=7 [transfer:-5:ORG:-1:placed,ORGSITE:-1:placed,A:-2:placed,SITE:-1:placed]',
  'L1: with no choice the pick takes the organization-level rack, the organization-level Site, then RC-A and the Site in warehouse one (the same order as before, Unplaced last); warehouse two''s rack and Site and the archived rack are left alone');
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('unp'), array['unp']),
  'no error => unp A=0,R2=5,U1=1 qoh=6 [transfer:-3:A:-1:placed,U1:-2:placed]',
  'L2: Unplaced in the order''s warehouse is still taken, after its racks; warehouse two''s older rack is not');
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('shr'), array['shr']),
  format('P0001:pick_short_in_warehouse:%s => shr A=2,ARCH=5,R2=10,STG1=3,STG2=4 qoh=24 []',
         jsonb_build_object('item_id', pg_temp.iid('shr'), 'available', 2, 'picking', 4, 'staging', 3)),
  'L3: warehouse one holds 2 to pick (3 more in its Staging), warehouse two and an archived rack 15: the pick of 4 is refused pick_short_in_warehouse with those numbers, and nothing moves');
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('zer'), array['zer']),
  format('P0001:pick_short_in_warehouse:%s => zer R2=5 qoh=5 []',
         jsonb_build_object('item_id', pg_temp.iid('zer'), 'available', 0, 'picking', 2, 'staging', 0)),
  'L4: nothing in the order''s warehouse: refused with available 0, nothing moves');
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('one'), array['one', 'order:one']),
  'no error => one A=0,R2=6 qoh=6 [transfer:-1:A:-1:placed] ; order picking_complete picked=1/3',
  'L5: a one-click pick (no picked quantities) on a line short here takes what live places here hold (1 of 3 owed) and completes; the other 2 stay owed and are backordered at hand-over, as when on hand is short; warehouse two''s 6 are left alone');
select is(
  pg_temp.run('live', :mgr, format('select public.complete_picking_with_racks(%L, null)', pg_temp.oid('shr')), array['shr'])
  || ' ; ' || pg_temp.run('live', :mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('shr'), '[]'), array['shr']),
  pg_temp.run('live', :mgr, pg_temp.pick('shr'), array['shr'])
  || ' ; ' || pg_temp.run('live', :mgr, pg_temp.pick('shr'), array['shr']),
  'L6: complete_picking_with_racks with NULL and with [] refuses exactly as complete_picking does');
select is(
  pg_temp.run('live', :mgr, format('select public.complete_picking_with_racks(%L, null)', pg_temp.oid('loc')), array['loc'])
  || ' ; ' || pg_temp.run('live', :mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('loc'), '[]'), array['loc']),
  pg_temp.run('live', :mgr, pg_temp.pick('loc'), array['loc'])
  || ' ; ' || pg_temp.run('live', :mgr, pg_temp.pick('loc'), array['loc']),
  'L7: and draws exactly as complete_picking does');
select is(
  pg_temp.both(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('rck'),
    format('[{"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 3}]}]', pg_temp.lid('rck'), :rB)), array['rck', 'rc2']),
  'LIVE no error => rck A=2,B=0,R2=4 qoh=6 [transfer:-3:B:-3:placed] ; rc2 A=0,R2=1 qoh=1 [transfer:-2:A:-2:placed]'
  || ' || 0495 no error => rck A=2,B=0,R2=4 qoh=6 [transfer:-3:B:-3:placed] ; rc2 A=1,R2=0 qoh=1 [transfer:-2:R2:-1:placed,A:-1:placed]',
  'L8: a line with a chosen rack draws exactly that rack, as under 0495''s engine; the line with no choice in the same order takes RC-A, not warehouse two''s older rack');
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('two'), array['tw1', 'tw2', 'order:two']),
  format('P0001:pick_short_in_warehouse:%s => tw1 A=2 qoh=2 [] ; tw2 A=1,R2=5 qoh=6 [] ; order picking_in_progress picked=2/2,3/3',
         jsonb_build_object('item_id', pg_temp.iid('tw2'), 'available', 1, 'picking', 3, 'staging', 0)),
  'L9: line two is refused (1 here, 3 entered), so line one''s draw, already made, is rolled back with it: nothing moved, the order and its lines as they were');
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('sml'), array['sml', 'order:sml']),
  'no error => sml A=0,R2=5 qoh=5 [transfer:-2:A:-2:placed] ; order picking_complete picked=2/4',
  'L10: a smaller quantity entered on a line short here (2 of 4, what RC-A holds) completes; the other 2 stay owed (backordered at hand-over)');
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('osg'), array['osg', 'order:osg']),
  format('P0001:pick_short_in_warehouse:%s => osg A=1,R2=5,STG1=2 qoh=8 [] ; order pick_slip_generated picked=-/3',
         jsonb_build_object('item_id', pg_temp.iid('osg'), 'available', 1, 'picking', 3, 'staging', 2)),
  'L11: one-click counts Staging here in its cap, so stock waiting in Staging still refuses (put it away first), as before 0496; warehouse two''s 5 never count');
select is(
  pg_temp.run('live', :mgr, format($d$do $x$
begin
  begin
    perform public.complete_picking(%L);
  exception when others then
    if sqlerrm <> 'pick_short_in_warehouse' then raise; end if;
  end;
  perform public.adjust_stock(%L, -3, 'remove', null, 'L12 later', null);
end $x$$d$, pg_temp.oid('zer'), pg_temp.iid('x')), array['x', 'zer']),
  pg_temp.run('live', :mgr, format($$select public.adjust_stock(%L, -3, 'remove', null, 'L12 later', null)$$, pg_temp.iid('x')), array['x', 'zer']),
  'L12: after a refused pick is caught, a later draw in the same transaction draws exactly as with no pick before it (the flag went with the failed subtransaction)');
select is(
  pg_temp.run('live', :stf, pg_temp.pick('lim'), array['lim']),
  format('P0001:pick_short_in_warehouse:%s => lim A=1,R2=4 qoh=5 []',
         jsonb_build_object('item_id', pg_temp.iid('lim'), 'available', 1, 'picking', 3, 'staging', 0)),
  'L13: run by the order''s picker, staff limited to warehouse one, the refusal is the same, with warehouse one''s numbers only');
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('tie'), array['tie']) || ' ; ' || pg_temp.opts(:stf, pg_temp.oid('tie')),
  'no error => tie T1=0,T2=1 qoh=1 [transfer:-1:T1:-1:placed] ; T1:1:1:1,T2:1:2:0|1|0',
  'L14: two racks made at the same instant: the pick takes the one with the lower id, the one pick_rack_options lists first and suggests');

-- ══ K. The facts count what the pick draws ════════════════════════════════
-- order_readiness_facts as p_sub: one item's here and elsewhere, and on hand.
create function pg_temp.facts(p_sub uuid, p_order uuid, p_item uuid) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claim.sub', p_sub::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  select jsonb_build_object('here', it->'here', 'elsewhere', it->'elsewhere', 'onHand', it->'onHand')
    into v
    from jsonb_array_elements(public.order_readiness_facts(p_order)->'items') it
   where (it->>'itemId')::uuid = p_item;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  return v;
end $$;
select is(
  pg_temp.facts(:mgr, pg_temp.oid('loc'), pg_temp.iid('loc')),
  '{"here": {"rack": 3, "site": 2, "staging": 0, "unplaced": 1}, "onHand": 12, "elsewhere": {"staging": 0, "pickable": 4}}'::jsonb,
  'K1: the facts count here exactly the places the pick draws (the organization-level rack and Site, RC-A, the Site and Unplaced in warehouse one: 6), warehouse two as elsewhere (4), and the archived rack''s 2 nowhere (on record only)');
select is(
  (select trim_scale((f->'here'->>'rack')::numeric + (f->'here'->>'site')::numeric + (f->'here'->>'unplaced')::numeric)::text
          || '/' || trim_scale((f->'here'->>'staging')::numeric)::text
     from pg_temp.facts(:stf, pg_temp.oid('shr'), pg_temp.iid('shr')) f),
  (select trim_scale((d->>'available')::numeric)::text || '/' || trim_scale((d->>'staging')::numeric)::text
     from (select substring(pg_temp.run('live', :mgr, pg_temp.pick('shr'), array['shr']) from 'pick_short_in_warehouse:(\{[^}]*\})')::jsonb as d) x),
  'K2: for staff limited to warehouse one, the facts'' pickable here and Staging here are exactly the numbers the pick''s refusal reports (2 and 3): the approval warning and the pick read one rule');

-- ══ D. The difference ═════════════════════════════════════════════════════
select is(
  pg_temp.run('0495', :mgr, pg_temp.pick('loc'), array['loc']),
  'no error => loc A=2,ARCH=0,ORG=1,ORGSITE=1,R2=0,SITE=1,SITE2=1,U1=1 qoh=7 [transfer:-5:R2:-3:placed,ARCH:-2:placed]',
  'D1: under 0495''s engine the same pick took warehouse two''s rack and the archived rack first (what 0496 stops)');
select is(
  pg_temp.run('0495', :mgr, pg_temp.pick('shr'), array['shr']),
  'no error => shr A=2,ARCH=5,R2=6,STG1=3,STG2=4 qoh=20 [transfer:-4:R2:-4:placed]',
  'D2: and the short pick completed from warehouse two');

-- ══ N. Every other caller draws exactly as before ═════════════════════════
select is(
  pg_temp.both(:stf, format($$select public.adjust_stock(%L, -3, 'remove', null, 'N1 phone', null)$$, pg_temp.iid('x')), array['x']),
  'SAME no error => x A=1,ARCH=0,R2=0,SITE=1,STG1=2,STG2=5,U1=1 qoh=10 [remove:-3:R2:-2:placed,ARCH:-1:placed]',
  'N1: manual removal, the phone shape (placed): the same under both engines, and it takes warehouse two''s rack and the archived rack');
select is(
  pg_temp.both(:stf, format($$select public.adjust_stock(%L, -9, 'remove', null, 'N2 web', null, 'any')$$, pg_temp.iid('x')), array['x']),
  'SAME no error => x A=0,ARCH=0,R2=0,SITE=0,STG1=2,STG2=2,U1=0 qoh=4 [remove:-9:R2:-2:placed,ARCH:-1:placed,A:-1:placed,SITE:-1:placed,U1:-1:placed,STG2:-3:any_staging]',
  'N2: manual removal from the web (any): the same, every placed holding in both warehouses, then warehouse two''s larger Staging');
select is(
  pg_temp.both(:mgr, format('select * from public.post_shipment_shipped(%L)', :shp), array['x'], true),
  'SAME no error => x A=1,ARCH=1,R2=0,SITE=1,STG1=2,STG2=5,U1=1 qoh=11 [transfer:-2:R2:-2:placed]',
  'N3: a shipment: the same, warehouse two''s rack first');
select is(
  pg_temp.both(:mgr, format($d$do $x$
declare r public.receipts;
begin
  select * into r from public.post_receipt_v2(%L::uuid, %L::uuid,
    jsonb_build_array(jsonb_build_object('po_line_id', %L, 'qty_received', 3, 'qty_accepted', 3, 'qty_rejected', 0, 'unit_cost', 5)),
    'idem-0496-v', 'hash-0496-v', null);
  perform public.reverse_receipt(r.id, 'N4 reverse');
end $x$$d$, :po, :wh1, :pol), array['v']),
  'SAME no error => v STG1=3,STG2=3 qoh=6 [correction:-3:STG2:-3:staging_first receive_po:3]',
  'N4: a receipt reversal (staging_first): the same, the larger Staging first, which is warehouse two''s');
select is(
  pg_temp.both(:mgr, format($$select public.assemble_bundle(%L, 1, %L, 'N5 assemble')$$, :bnd, :wh1), array['k1', 'k2']),
  'SAME no error => k1 A=2,R2=0 qoh=2 [bundle_assembly:-1:R2:-1:placed] ; k2 A=1,ARCH=0 qoh=1 [bundle_assembly:-1:ARCH:-1:placed]',
  'N5: a kit assembly (placed component draws): the same, part one from warehouse two''s rack and part two from the archived rack');
select is(
  pg_temp.both(:mgr, format('select public.process_return_disposition(%L)', :ret), array['r']),
  'SAME no error => r STG1=3,STG2=3 qoh=6 [loss:-2:STG2:-2:staging_first return:2:STG1:2:increment]',
  'N6: a return scrapped (staging_first): the same, the loss from warehouse two''s larger Staging');
select is(
  pg_temp.both(:mgr, format('select public.post_cycle_count(%L)', :cc), array['c']),
  'SAME no error => c A=2,R2=0,SITE=1 qoh=3 [adjust:-2]',
  'N7: a cycle count''s variance (staging_first, not recorded): the same, warehouse two''s rack first');
select is(
  pg_temp.both(:mgr, format($$select public.cancel_order_request(%L, 'N8 cancel')$$, pg_temp.oid('cn')), array['x']),
  'SAME no error => x A=1,ARCH=1,R2=2,SITE=1,STG1=4,STG2=5,U1=1 qoh=15 [return:2:STG1:2:increment]',
  'N8: the cancel restock (an increment into Staging): the same');

-- ══ R. pick_rack_options ══════════════════════════════════════════════════
select is(
  pg_temp.opts(:stf, pg_temp.oid('loc')),
  'A:2:1:2,SITE:1:2:1,U1:1:3:0|5|2',
  'R1: the places a pick takes, as listed: RC-A 2 and the Site 1 suggested, Unplaced 0, and 2 from places not listed (the organization-level rack and Site); warehouse two and the archived rack count nowhere');
select is(
  pg_temp.opts(:stfB, pg_temp.oid('loc')) || ' ; ' || pg_temp.opts(:mgr, pg_temp.oid('loc')),
  '<none> ; A:2:1:2,SITE:1:2:1,U1:1:3:0|5|2',
  'R2: staff of warehouse two see none of warehouse one''s places; a manager gets the same rows as warehouse one''s staff');
select is(
  pg_temp.opts(:stf, pg_temp.oid('shr')),
  'A:2:1:2|4|0',
  'R3: short here: the takes add up to 2 of the 4 owed, nothing unlisted (warehouse two''s 10, its Staging and the archived rack''s 5 count nowhere)');
-- More stock in warehouse two and on the archived rack changes nothing listed.
update public.item_stock_levels set quantity = quantity + 40
 where item_id = pg_temp.iid('loc') and location_id in (:r2, :rD, :s2);
select is(
  pg_temp.opts(:stf, pg_temp.oid('loc')),
  'A:2:1:2,SITE:1:2:1,U1:1:3:0|5|2',
  'R4: 40 more each in warehouse two''s rack and Site and on the archived rack change nothing pick_rack_options returns');
select is(
  pg_temp.run('live', :mgr, pg_temp.pick('loc'), array['loc']),
  'no error => loc A=0,ARCH=42,ORG=0,ORGSITE=0,R2=43,SITE=0,SITE2=41,U1=1 qoh=7 [transfer:-5:ORG:-1:placed,ORGSITE:-1:placed,A:-2:placed,SITE:-1:placed]',
  'R5: and the pick still takes exactly what R1 said: 1 + 1 not listed, 2 from RC-A, 1 from the Site');
update public.item_stock_levels set quantity = quantity - 40
 where item_id = pg_temp.iid('loc') and location_id in (:r2, :rD, :s2);

-- ══ F. The flag ═══════════════════════════════════════════════════════════
select pg_temp.err_as(:mgr, format($d$do $x$ begin perform set_config('stockpilot.pick_local', 'outer value', true); perform public.complete_picking(%L); end $x$$d$, pg_temp.oid('flg'))) as "f1" \gset
select is(
  :'f1' || ' | ' || coalesce(current_setting('stockpilot.pick_local', true), '<unset>') || ' | ' || pg_temp.state(pg_temp.iid('flg')),
  'no error | outer value | A=0,R2=1 qoh=1 [transfer:-1:A:-1:placed]',
  'F1: the pick puts back the value it found (and took RC-A, not warehouse two''s older rack)');
select set_config('stockpilot.pick_local', '', true);
-- The flag raised by hand, as no API role can: this transaction, item x,
-- warehouse one; or another item; or another transaction.
create function pg_temp.flagged(p_flag text, p_sql text) returns text language sql as $f$
  select format($d$do $x$ begin perform set_config('stockpilot.pick_local', %L, true); execute %L; end $x$$d$, p_flag, p_sql)
$f$;
select is(
  pg_temp.run('live', :stf, pg_temp.flagged(pg_current_xact_id()::text || '/' || pg_temp.iid('one') || '/' || :wh1,
    format($$select public.adjust_stock(%L, -3, 'remove', null, 'N1 phone', null)$$, pg_temp.iid('x'))), array['x'])
  || ' ; ' || pg_temp.run('live', :stf, pg_temp.flagged('1/' || pg_temp.iid('x') || '/' || :wh1,
    format($$select public.adjust_stock(%L, -3, 'remove', null, 'N1 phone', null)$$, pg_temp.iid('x'))), array['x']),
  pg_temp.run('live', :stf, format($$select public.adjust_stock(%L, -3, 'remove', null, 'N1 phone', null)$$, pg_temp.iid('x')), array['x'])
  || ' ; ' || pg_temp.run('live', :stf, format($$select public.adjust_stock(%L, -3, 'remove', null, 'N1 phone', null)$$, pg_temp.iid('x')), array['x']),
  'F2: a flag naming another item, or another transaction, is ignored: the removal draws as it always has');
select is(
  pg_temp.run('live', :stf, pg_temp.flagged(pg_current_xact_id()::text || '/' || pg_temp.iid('x') || '/' || :wh1,
    format($$select public.adjust_stock(%L, -9, 'remove', null, 'N2 web', null, 'any')$$, pg_temp.iid('x'))), array['x'])
  || ' ; ' || pg_temp.run('live', null, pg_temp.flagged(pg_current_xact_id()::text || '/' || pg_temp.iid('x') || '/' || :wh1,
    format($$select public.apply_level_delta(%L, -3, 'placed')$$, pg_temp.iid('x'))), array['x'], true),
  pg_temp.run('live', :stf, format($$select public.adjust_stock(%L, -9, 'remove', null, 'N2 web', null, 'any')$$, pg_temp.iid('x')), array['x'])
  || ' ; ' || pg_temp.run('live', null, format($$select public.apply_level_delta(%L, -3, 'placed')$$, pg_temp.iid('x')), array['x'], true),
  'F3: even for this transaction and item, a draw in mode any, and a draw that is not recorded (the count''s wrapper), ignore the flag');
select is(
  pg_temp.run('live', :stf, pg_temp.flagged(pg_current_xact_id()::text || '/' || pg_temp.iid('x') || '/' || :wh1,
    format($$select public.adjust_stock(%L, -3, 'remove', null, 'N1 phone', null)$$, pg_temp.iid('x'))), array['x']),
  'no error => x A=0,ARCH=1,R2=2,SITE=0,STG1=2,STG2=5,U1=0 qoh=10 [remove:-3:A:-1:placed,SITE:-1:placed,U1:-1:placed]',
  'F4: it is honoured for a recorded placed decrement of that item: only live places in warehouse one (no organization-level stock here), in the placed order');

-- ══ X. 0498 side by side ═════════════════════════════════════════════════
-- Added by 0498 (pgTAP 0498 S1 uses the same two helpers): over this file's
-- fixtures as they stand here, for every order of the organization, as
-- every member, pick_rack_options' rows as text (numeric scale included),
-- under the live body and under 0496's (0498's item-walk lines taken out,
-- put back inside a rolled-back subtransaction). Orders whose items are each
-- on one line: every row. Other orders: the rows of each item's first line
-- (lowest id). An answer with no row, or an error, counts as one entry.
create function pg_temp.racks_rows(p_org uuid) returns text[] language plpgsql as $$
declare
  u       record;
  o       record;
  v_first uuid[];
  v_rows  text[];
  v_out   text[] := '{}';
  v_state text;
  v_msg   text;
begin
  select coalesce(array_agg(f.id), '{}') into v_first
    from (select distinct on (l.order_request_id, l.item_id) l.id
            from public.order_request_lines l join public.order_requests r on r.id = l.order_request_id
           where r.organization_id = p_org
           order by l.order_request_id, l.item_id, l.id) f;
  for u in select m.user_id from public.organization_members m where m.organization_id = p_org order by m.user_id loop
    for o in select r.id,
                    not exists (select 1 from public.order_request_lines l where l.order_request_id = r.id
                                 group by l.item_id having count(*) > 1) as single
               from public.order_requests r where r.organization_id = p_org order by r.id loop
      begin
        perform set_config('request.jwt.claim.sub', u.user_id::text, true);
        perform set_config('request.jwt.claim.role', 'authenticated', true);
        perform set_config('role', 'authenticated', true);
        select array_agg(case when o.single then 'one|' else 'first|' end || u.user_id || '|' || o.id || '|' || x::text
                         order by x.line_id, x.list_order)
          into v_rows
          from public.pick_rack_options(o.id) x
         where o.single or x.line_id = any(v_first);
        perform set_config('role', 'none', true);
        perform set_config('request.jwt.claim.sub', '', true);
        perform set_config('request.jwt.claim.role', '', true);
        v_out := v_out || coalesce(v_rows, array[case when o.single then 'one|' else 'first|' end || u.user_id || '|' || o.id || '|no rows']);
      exception when others then
        get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
        v_out := v_out || array['error|' || u.user_id || '|' || o.id || '|' || v_state || ' ' || v_msg];
      end;
    end loop;
  end loop;
  return v_out;
end $$;
create function pg_temp.racks_side_by_side(p_org uuid) returns text language plpgsql as $$
declare
  v_live text[];
  v_old  text[];
  i      integer;
begin
  v_live := pg_temp.racks_rows(p_org);
  begin
    execute replace(regexp_replace(pg_get_functiondef('public.pick_rack_options(uuid)'::regprocedure),
                                   '\n[^\n]*-- item-walk[^\n]*', '', 'g'),
                    'from walked d', 'from drawable d');
    if (select md5(prosrc) from pg_proc where oid = 'public.pick_rack_options(uuid)'::regprocedure)
       is distinct from '2e35b2fcf092a9709e7454e9e5a5a411' then
      raise exception 'pick_rack_options: 0496''s body was not put back';
    end if;
    v_old := pg_temp.racks_rows(p_org);
    raise exception using errcode = 'ZX498';
  exception when sqlstate 'ZX498' then
    null;
  end;
  if v_live is distinct from v_old then
    for i in 1 .. greatest(cardinality(v_live), cardinality(v_old)) loop
      if v_live[i] is distinct from v_old[i] then
        return format('differs at %s: live %s, 0496 %s', i, v_live[i], v_old[i]);
      end if;
    end loop;
  end if;
  return format('members %s; orders whose items are each on one line %s (rows %s); first lines of the others in %s orders (rows %s); errors %s: the same',
                (select count(distinct split_part(x, '|', 2)) from unnest(v_live) x),
                (select count(distinct split_part(x, '|', 3)) from unnest(v_live) x where x like 'one|%'),
                (select count(*) from unnest(v_live) x where x like 'one|%' and x not like '%|no rows'),
                (select count(distinct split_part(x, '|', 3)) from unnest(v_live) x where x like 'first|%'),
                (select count(*) from unnest(v_live) x where x like 'first|%' and x not like '%|no rows'),
                (select count(*) from unnest(v_live) x where x like 'error|%'));
end $$;
select is(
  pg_temp.racks_side_by_side(:org),
  'members 3; orders whose items are each on one line 14 (rows 40); first lines of the others in 0 orders (rows 0); errors 0: the same',
  'X1: (0498) orders whose items are each on one line, and each item''s first line in the others, answer byte-identically under 0496''s pick_rack_options');

select * from finish();
rollback;
