-- supabase/tests/0495_pick_rack_choice.test.sql
-- pgTAP proof for migration 0495: the picker confirms or changes the rack at
-- pick time.
--
-- P. Text proofs: the engine minus its '-- pick-rack' lines IS the 0373 body
--    (md5 9c3301fe); complete_picking_with_racks minus its tagged lines IS
--    complete_picking(uuid)'s live body, which is still the 0365 body
--    (b8f1ef1f); the tagged line counts; the 0373 draw loops are untouched.
-- A. Posture: SECURITY DEFINER / INVOKER, search_path, owner, EXECUTE (the
--    two public functions for authenticated and service_role, never anon or
--    PUBLIC; the two helpers for no API role); comments.
-- N. No choice: complete_picking, and complete_picking_with_racks with NULL
--    and with [], on three twin orders: the same levels, movement, draw,
--    stamp, holds and status.
-- C. A chosen rack: one rack that is not the suggested one; a split across a
--    crate, a Site and Unplaced in the picker's order; a chosen draw equal to
--    the automatic one is the same draw value; a line with no choice in the
--    same order draws automatically; two lines of one item on one rack; the
--    flag is put back; the holdings view and the returns reader's shape.
-- D. Refusals, each its own code, SQLSTATE and JSON detail, and nothing
--    changes after one.
-- E. Gates: exactly complete_picking's for every persona (signed out, not
--    the assigned picker, another warehouse, another organization, wrong
--    status), and anon cannot execute.
-- F. The engine flag: honoured only for this transaction, this item, a
--    recorded placed decrement; refused when it cannot cover the draw.
-- G. pick_rack_options: draw order (Unplaced last; Staging, deleted, zero,
--    other-warehouse and organization-level holdings not listed), crate
--    parent, the automatic split worked out for the owed quantity
--    (suggested_take, one unlisted_take a line), visibility (staff of
--    another warehouse sees nothing), the same P0002 for another
--    organization and a random id, signed out 42501, module off P0001.
-- H. Hidden stock stays hidden: the result columns carry no rank or running
--    total; a warehouse-limited staff member, a viewer and a manager get the
--    same rows, and moving stock between hidden places (split across two
--    racks, more stock past the point the pick reaches) changes nothing they
--    get; the automatic pick takes exactly what the suggestion said.
-- O. A one-click pick (no line has a picked quantity) with racks: they must
--    add up to what the line takes (owed, or what is available).
-- J. Two picks on one rack: the second, after the first drained it below
--    what it asks, is refused pick_rack_short. (The suite has no two-session
--    pattern, dblink or other, so the two picks run one after the other in
--    this transaction; between two sessions the item row lock, taken first by
--    both, puts the second after the first in the same way.)
-- Q. Fractional quantities: 0.7 + 0.3 is accepted and drawn exactly;
--    0.30000000000000004 is refused (more than four decimal places).
--
-- Since 0496 a pick with no rack chosen takes only live places in the order's
-- warehouse or at organization level. P1 and P2 strip its '-- pick-local'
-- lines as well; G1, G6 and H expect what the pick does after 0496 (another
-- warehouse and a deleted rack are never taken, and count nowhere). 0496's
-- own test proves the change and that nothing else moved.
--
-- Roles: fixtures as the test superuser; the functions run as
-- `authenticated` with request.jwt.claim.sub. begin/rollback: nothing leaks.
-- Namespace c0495000. Made-up data only.

begin;

select plan(65);

\set org   '\'c0495000-0000-0000-0000-000000000001\''
\set mgr   '\'c0495000-0000-0000-0000-000000000002\''
\set stf   '\'c0495000-0000-0000-0000-000000000003\''
\set stf2  '\'c0495000-0000-0000-0000-000000000004\''
\set stfB  '\'c0495000-0000-0000-0000-000000000005\''
\set forg  '\'c0495000-0000-0000-0000-000000000006\''
\set fusr  '\'c0495000-0000-0000-0000-000000000007\''
\set vwr   '\'c0495000-0000-0000-0000-000000000008\''
\set wh1   '\'c0495000-0000-0000-0000-000000000010\''
\set wh2   '\'c0495000-0000-0000-0000-000000000011\''
\set fwh   '\'c0495000-0000-0000-0000-000000000012\''
\set rA    '\'c0495000-0000-0000-0000-000000000020\''
\set rB    '\'c0495000-0000-0000-0000-000000000021\''
\set cC    '\'c0495000-0000-0000-0000-000000000022\''
\set sS    '\'c0495000-0000-0000-0000-000000000023\''
\set rD    '\'c0495000-0000-0000-0000-000000000026\''
\set rE    '\'c0495000-0000-0000-0000-000000000027\''
\set r2    '\'c0495000-0000-0000-0000-000000000028\''
\set rO    '\'c0495000-0000-0000-0000-000000000029\''
\set fR    '\'c0495000-0000-0000-0000-00000000002a\''
\set rH    '\'c0495000-0000-0000-0000-00000000002b\''
\set rN    '\'c0495000-0000-0000-0000-00000000002c\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr,  'mgr-0495@test.local',  '{}'::jsonb),
  (:stf,  'stf-0495@test.local',  '{}'::jsonb),
  (:stf2, 'stf2-0495@test.local', '{}'::jsonb),
  (:stfB, 'stfb-0495@test.local', '{}'::jsonb),
  (:fusr, 'fusr-0495@test.local', '{}'::jsonb),
  (:vwr,  'vwr-0495@test.local',  '{}'::jsonb) on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:org,  'Rack Choice Org 0495',   'rack-choice-0495'),
  (:forg, 'Rack Choice Other 0495', 'rack-choice-other-0495') on conflict (id) do nothing;
update public.organization_modules set enabled = true where organization_id in (:org, :forg) and module_id = 'orders';
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org,  :mgr,  'manager', now()),
  (:org,  :stf,  'staff',   now()),
  (:org,  :stf2, 'staff',   now()),
  (:org,  :stfB, 'staff',   now()),
  (:org,  :vwr,  'viewer',  now()),
  (:forg, :fusr, 'manager', now()) on conflict do nothing;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:wh1, :org,  'RC One',   'WH-RC-0495-1', 'active'),
  (:wh2, :org,  'RC Two',   'WH-RC-0495-2', 'active'),
  (:fwh, :forg, 'RC Other', 'WH-RC-0495-F', 'active') on conflict (id) do nothing;
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id) values
  (:org, :stf,  :wh1),
  (:org, :stf2, :wh1),
  (:org, :stfB, :wh2),
  (:org, :vwr,  :wh1) on conflict do nothing;

-- Location age decides the automatic order, so it is pinned.
insert into public.locations (id, organization_id, warehouse_id, parent_id, name, type, kind, created_at, deleted_at) values
  (:r2,  :org,  :wh2, null, 'RC-2-R1',     'shelf', 'rack',     '2019-01-01', null),
  (:rH,  :org,  :wh2, null, 'RC-2-R0',     'shelf', 'rack',     '2019-03-01', null),
  (:rN,  :org,  :wh2, null, 'RC-2-NEW',    'shelf', 'rack',     '2021-01-01', null),
  (:rO,  :org,  null, null, 'RC-ORG-R1',   'shelf', 'rack',     '2019-06-01', null),
  (:rD,  :org,  :wh1, null, 'RC-DELETED',  'shelf', 'rack',     '2019-12-01', '2020-02-01'),
  (:rA,  :org,  :wh1, null, 'RC-A',        'shelf', 'rack',     '2020-01-01', null),
  (:rB,  :org,  :wh1, null, 'RC-B',        'shelf', 'rack',     '2020-01-02', null),
  (:cC,  :org,  :wh1, :rB,  'RC Blue 1',   'bin',   'crate',    '2020-01-03', null),
  (:sS,  :org,  :wh1, null, 'RC Site',     'other', null,       '2020-01-04', null),
  (:rE,  :org,  :wh1, null, 'RC-E',        'shelf', 'rack',     '2020-01-06', null),
  (:fR,  :forg, :fwh, null, 'RC-FOREIGN',  'shelf', 'rack',     '2020-01-01', null)
  on conflict (id) do nothing;
-- Each warehouse gets its own Unplaced and Staging (one each, made with it).
select public.ensure_warehouse_placement_locations(:wh1);
select id as "uU" from public.locations where warehouse_id = :wh1 and kind = 'unplaced' and deleted_at is null \gset
select id as "stg" from public.locations where warehouse_id = :wh1 and kind = 'staging' and deleted_at is null \gset

-- Items (all in warehouse one), their holdings, orders and lines. One set per
-- case: every case draws stock. h(item, location, quantity).
create temp table fx_item (k text primary key, id uuid not null, on_hand numeric not null);
insert into fx_item (k, id, on_hand) values
  ('n1', 'c0495000-0000-0000-0000-0000000001a1', 10), ('n2', 'c0495000-0000-0000-0000-0000000001a2', 10),
  ('n3', 'c0495000-0000-0000-0000-0000000001a3', 10),
  ('c1', 'c0495000-0000-0000-0000-0000000001b1', 10), ('c2', 'c0495000-0000-0000-0000-0000000001b2', 8),
  ('c3a', 'c0495000-0000-0000-0000-0000000001b3', 8), ('c3b', 'c0495000-0000-0000-0000-0000000001b4', 8),
  ('c4y', 'c0495000-0000-0000-0000-0000000001b5', 6), ('c4z', 'c0495000-0000-0000-0000-0000000001b6', 6),
  ('c5', 'c0495000-0000-0000-0000-0000000001b7', 10), ('c6', 'c0495000-0000-0000-0000-0000000001b8', 10),
  ('d', 'c0495000-0000-0000-0000-0000000001c1', 15), ('e', 'c0495000-0000-0000-0000-0000000001c2', 10),
  ('f1', 'c0495000-0000-0000-0000-0000000001d1', 10), ('f2', 'c0495000-0000-0000-0000-0000000001d2', 10),
  ('g', 'c0495000-0000-0000-0000-0000000001e1', 45),
  ('h', 'c0495000-0000-0000-0000-0000000001f1', 14), ('k', 'c0495000-0000-0000-0000-0000000001f2', 10),
  ('k2', 'c0495000-0000-0000-0000-0000000001f3', 10), ('j', 'c0495000-0000-0000-0000-0000000001f4', 9),
  ('q', 'c0495000-0000-0000-0000-0000000001f6', 2.7);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type)
select f.id, :org, :wh1, 'RC-' || upper(f.k), 'Rack choice ' || f.k, f.on_hand, 'active', 'none' from fx_item f
on conflict (id) do nothing;
delete from public.item_stock_levels where item_id in (select id from fx_item);
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity)
select :org, f.id, h.loc::uuid, h.q
  from (values
    ('n1', :rA, 3), ('n1', :rB, 5), ('n1', :'uU', 2),
    ('n2', :rA, 3), ('n2', :rB, 5), ('n2', :'uU', 2),
    ('n3', :rA, 3), ('n3', :rB, 5), ('n3', :'uU', 2),
    ('c1', :rA, 5), ('c1', :rB, 5),
    ('c2', :rA, 2), ('c2', :cC, 2), ('c2', :sS, 2), ('c2', :'uU', 2),
    ('c3a', :rA, 4), ('c3a', :rB, 4), ('c3b', :rA, 4), ('c3b', :rB, 4),
    ('c4y', :rA, 3), ('c4y', :rB, 3), ('c4z', :rA, 3), ('c4z', :rB, 3),
    ('c5', :rA, 5), ('c5', :rB, 5), ('c6', :rA, 5), ('c6', :rB, 5),
    ('d', :rA, 5), ('d', :rB, 5), ('d', :'stg', 5),
    ('e', :rA, 5), ('e', :rB, 5),
    ('f1', :rA, 5), ('f1', :rB, 5), ('f2', :rA, 5), ('f2', :rB, 5),
    ('g', :r2, 1), ('g', :rO, 2), ('g', :rD, 3), ('g', :rA, 4), ('g', :rB, 5), ('g', :cC, 6),
    ('g', :sS, 7), ('g', :'uU', 8), ('g', :'stg', 9), ('g', :rE, 0),
    ('h', :r2, 3), ('h', :rA, 2), ('h', :rB, 4), ('h', :'uU', 5),
    ('k', :rA, 5), ('k', :rB, 5), ('k2', :rA, 5), ('k2', :rB, 5),
    ('j', :rA, 5), ('j', :rB, 4),
    ('q', :rA, 0.7), ('q', :rB, 2)
  ) h(k, loc, q)
  join fx_item f on f.k = h.k;

create temp table fx_order (k text primary key, id uuid not null, status text not null, picker uuid, num int not null);
insert into fx_order (k, id, status, picker, num) values
  ('n1', 'c0495000-0000-0000-0000-0000000002a1', 'picking_in_progress', null, 9501),
  ('n2', 'c0495000-0000-0000-0000-0000000002a2', 'picking_in_progress', null, 9502),
  ('n3', 'c0495000-0000-0000-0000-0000000002a3', 'picking_in_progress', null, 9503),
  ('c1', 'c0495000-0000-0000-0000-0000000002b1', 'picking_in_progress', :stf, 9511),
  ('c2', 'c0495000-0000-0000-0000-0000000002b2', 'picking_in_progress', null, 9512),
  ('c3a', 'c0495000-0000-0000-0000-0000000002b3', 'picking_in_progress', null, 9513),
  ('c3b', 'c0495000-0000-0000-0000-0000000002b4', 'picking_in_progress', null, 9514),
  ('c4', 'c0495000-0000-0000-0000-0000000002b5', 'picking_in_progress', null, 9515),
  ('c5', 'c0495000-0000-0000-0000-0000000002b7', 'picking_in_progress', null, 9517),
  ('c6', 'c0495000-0000-0000-0000-0000000002b8', 'picking_in_progress', null, 9518),
  ('d', 'c0495000-0000-0000-0000-0000000002c1', 'picking_in_progress', null, 9521),
  ('x', 'c0495000-0000-0000-0000-0000000002c2', 'picking_in_progress', null, 9522),
  ('e', 'c0495000-0000-0000-0000-0000000002c3', 'picking_in_progress', :mgr, 9523),
  ('ea', 'c0495000-0000-0000-0000-0000000002c4', 'approved', null, 9524),
  ('g', 'c0495000-0000-0000-0000-0000000002e1', 'picking_in_progress', null, 9531),
  ('h', 'c0495000-0000-0000-0000-0000000002f1', 'picking_in_progress', null, 9541),
  ('k', 'c0495000-0000-0000-0000-0000000002f2', 'picking_in_progress', null, 9542),
  ('k2', 'c0495000-0000-0000-0000-0000000002f3', 'picking_in_progress', null, 9543),
  ('j1', 'c0495000-0000-0000-0000-0000000002f4', 'picking_in_progress', null, 9544),
  ('j2', 'c0495000-0000-0000-0000-0000000002f5', 'picking_in_progress', null, 9545),
  ('q', 'c0495000-0000-0000-0000-0000000002f6', 'picking_in_progress', null, 9546);
insert into public.order_requests (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type, order_number, assigned_picker_id)
select o.id, :org, :wh1, o.status, :mgr, 'internal', 'pickup', o.num, o.picker from fx_order o
on conflict (id) do nothing;

create temp table fx_line (k text primary key, id uuid not null, ord text not null, item text not null, requested numeric not null, picked numeric);
insert into fx_line (k, id, ord, item, requested, picked) values
  ('n1', 'c0495000-0000-0000-0000-0000000003a1', 'n1', 'n1', 6, 6),
  ('n2', 'c0495000-0000-0000-0000-0000000003a2', 'n2', 'n2', 6, 6),
  ('n3', 'c0495000-0000-0000-0000-0000000003a3', 'n3', 'n3', 6, 6),
  ('c1', 'c0495000-0000-0000-0000-0000000003b1', 'c1', 'c1', 4, 3),
  ('c2', 'c0495000-0000-0000-0000-0000000003b2', 'c2', 'c2', 5, 5),
  ('c3a', 'c0495000-0000-0000-0000-0000000003b3', 'c3a', 'c3a', 6, 6),
  ('c3b', 'c0495000-0000-0000-0000-0000000003b4', 'c3b', 'c3b', 6, 6),
  ('c4y', 'c0495000-0000-0000-0000-0000000003b5', 'c4', 'c4y', 2, 2),
  ('c4z', 'c0495000-0000-0000-0000-0000000003b6', 'c4', 'c4z', 2, 2),
  ('c5a', 'c0495000-0000-0000-0000-0000000003b7', 'c5', 'c5', 2, 2),
  ('c5b', 'c0495000-0000-0000-0000-0000000003b8', 'c5', 'c5', 3, 3),
  ('c6a', 'c0495000-0000-0000-0000-0000000003b9', 'c6', 'c6', 3, 3),
  ('c6b', 'c0495000-0000-0000-0000-0000000003ba', 'c6', 'c6', 3, 3),
  ('d', 'c0495000-0000-0000-0000-0000000003c1', 'd', 'd', 5, 4),
  ('x', 'c0495000-0000-0000-0000-0000000003c2', 'x', 'd', 1, 1),
  ('e', 'c0495000-0000-0000-0000-0000000003c3', 'e', 'e', 2, 2),
  ('ea', 'c0495000-0000-0000-0000-0000000003c4', 'ea', 'e', 2, 2),
  ('g', 'c0495000-0000-0000-0000-0000000003e1', 'g', 'g', 5, null),
  ('h', 'c0495000-0000-0000-0000-0000000003f1', 'h', 'h', 6, 6),
  ('k', 'c0495000-0000-0000-0000-0000000003f2', 'k', 'k', 4, null),
  ('k2', 'c0495000-0000-0000-0000-0000000003f3', 'k2', 'k2', 4, null),
  ('j1', 'c0495000-0000-0000-0000-0000000003f4', 'j1', 'j', 3, 3),
  ('j2', 'c0495000-0000-0000-0000-0000000003f5', 'j2', 'j', 2, 2),
  ('q', 'c0495000-0000-0000-0000-0000000003f6', 'q', 'q', 1, 1);
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled, quantity_picked)
select l.id, o.id, i.id, l.requested, 0, l.picked
  from fx_line l join fx_order o on o.k = l.ord join fx_item i on i.k = l.item
on conflict (id) do nothing;
-- c1 holds its own 4 (released at completion); another order holds 7 of k2,
-- so a one-click pick of k2 has 3 available.
insert into public.stock_reservations (organization_id, item_id, warehouse_id, order_request_id, quantity)
select :org, i.id, :wh1, o.id, 4 from fx_item i, fx_order o where i.k = 'c1' and o.k = 'c1';
insert into public.stock_reservations (organization_id, item_id, warehouse_id, order_request_id, quantity)
select :org, i.id, :wh1, o.id, 7 from fx_item i, fx_order o where i.k = 'k2' and o.k = 'x';

-- ── Helpers ──────────────────────────────────────────────────────────────
create function pg_temp.oid(p_k text) returns uuid language sql stable as $$ select id from fx_order where k = p_k $$;
create function pg_temp.iid(p_k text) returns uuid language sql stable as $$ select id from fx_item where k = p_k $$;
create function pg_temp.lid(p_k text) returns uuid language sql stable as $$ select id from fx_line where k = p_k $$;
-- SQLSTATE:message:detail of a statement expected to fail (its effects are
-- rolled back with the subtransaction), or 'no error'.
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_detail text;
begin
  execute p_sql;
  return 'no error';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
  return v_state || ':' || v_msg || coalesce(':' || nullif(v_detail, ''), '');
end $$;
-- The levels of one item, location-name ordered: 'RC-A=3,RC-B=2,...'.
create function pg_temp.levels(p_item uuid) returns text language sql stable as $$
  select string_agg(l.name || '=' || trim_scale(s.quantity)::text, ',' order by l.name)
    from public.item_stock_levels s join public.locations l on l.id = s.location_id
   where s.item_id = p_item
$$;
-- The draw of an item's pick movement: 'name:qty:step:kind,...' in draw order.
create function pg_temp.drawn(p_item uuid) returns text language sql stable as $$
  select string_agg(coalesce(l.name, '?') || ':' || trim_scale(h.quantity)::text || ':' || h.step || ':' || coalesce(h.location_kind, 'site'), ',' order by h.ord)
    from public.stock_movements m
   cross join lateral unnest((m.draw).holdings) with ordinality as h(location_id, quantity, step, location_kind, location_warehouse_id, actor_scope, ord)
    left join public.locations l on l.id = h.location_id
   where m.item_id = p_item and m.movement_type = 'transfer'
$$;
-- One statement as `authenticated` with p_sub's claims (the 0394 pattern: the
-- role is a transaction-local setting inside a subtransaction, so an error
-- puts the role and claims back with everything the statement did). KEPT when
-- it succeeds ('no error'); otherwise 'SQLSTATE:message[:detail]'. p_sql must
-- not read the temp tables: the ids are formatted in by the caller.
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
-- The same, for a call that must succeed (the fixture steps): raises if not.
create function pg_temp.call_as(p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  v := pg_temp.err_as(p_sub, p_sql);
  if v <> 'no error' then
    raise exception 'fixture call failed: % -> %', p_sql, v;
  end if;
  return v;
end $$;

-- ══ P. Text proofs ════════════════════════════════════════════════════════
select is(
  (select md5(regexp_replace(p.prosrc, '\n[^\n]*-- (pick-rack|pick-local)[^\n]*', '', 'g')) from pg_proc p
    where p.oid = 'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure),
  '9c3301fedd607398dccc72c7b4cfe371',
  'P1: the engine minus its pick-rack lines (and 0496''s pick-local lines) IS the 0373 body (md5 9c3301fe): with no flag every draw is unchanged');
-- Re-pinned by 0497: both bodies are first taken back to 0496's (the lines
-- tagged -- same-item removed and the loop's for update of ii put back; 0497 P1).
select is(
  (select md5(regexp_replace(replace(regexp_replace(p.prosrc, '\n[^\n]*-- same-item[^\n]*', '', 'g'), E'\n    order by l.item_id\n  loop', E'\n    order by l.item_id\n    for update of ii\n  loop'), '\n[^\n]*-- (pick-rack|pick-local)[^\n]*', '', 'g')) from pg_proc p
    where p.oid = 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure)
  || '|' || (select md5(regexp_replace(replace(regexp_replace(p.prosrc, '\n[^\n]*-- same-item[^\n]*', '', 'g'), E'\n    order by l.item_id\n  loop', E'\n    order by l.item_id\n    for update of ii\n  loop'), '\n[^\n]*-- pick-local[^\n]*', '', 'g')) from pg_proc p
              where p.oid = 'public.complete_picking(uuid)'::regprocedure),
  'b8f1ef1fb01efa5c04c916c178129541|b8f1ef1fb01efa5c04c916c178129541',
  'P2: complete_picking_with_racks minus its pick-rack lines IS complete_picking(uuid)''s live body, and that body is still 0365''s (both minus 0496''s pick-local lines and 0497''s same-item lines)');
select is(
  (select (select count(*) from regexp_matches(e.prosrc, '\n[^\n]*-- pick-rack', 'g'))::text || '|'
          || (select count(*) from regexp_matches(c.prosrc, '\n[^\n]*-- pick-rack', 'g'))::text || '|'
          || (select count(*) from regexp_matches(e.prosrc, 'for v_lvl in\n', 'g'))::text || '|'
          || (select count(*) from regexp_matches(e.prosrc, '\n[^\n]*-- 0373', 'g'))::text
     from pg_proc e, pg_proc c
    where e.oid = 'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure
      and c.oid = 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure),
  '19|9|3|11',
  'P3: 19 tagged lines in the engine, 9 in the pick function; the engine keeps its three draw loops and its eleven 0373 lines');

-- ══ A. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || p.provolatile::text || '|'
                     || coalesce(p.proconfig::text, '') || '|' || pg_get_userbyid(p.proowner), E'\n'
                     order by p.oid::regprocedure::text)
     from pg_proc p
    where p.oid in ('public.complete_picking_with_racks(uuid,jsonb)'::regprocedure,
                    'public.pick_rack_options(uuid)'::regprocedure,
                    'public._pick_racks_parse(uuid,jsonb)'::regprocedure,
                    'public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)'::regprocedure,
                    'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure)),
  '_pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)|false|v|{search_path=public}|postgres' || E'\n' ||
  '_pick_racks_parse(uuid,jsonb)|false|s|{search_path=public}|postgres' || E'\n' ||
  'complete_picking_with_racks(uuid,jsonb)|true|v|{"search_path=public, extensions"}|postgres' || E'\n' ||
  'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)|true|v|{search_path=public}|postgres' || E'\n' ||
  'pick_rack_options(uuid)|true|s|{"search_path=public, pg_temp"}|postgres',
  'A1: security mode, volatility, search_path and owner of the four new functions and the engine');
select is(
  (select string_agg(x.f || '=' || has_function_privilege('anon', x.f, 'execute')::text || '/'
                     || has_function_privilege('authenticated', x.f, 'execute')::text || '/'
                     || has_function_privilege('service_role', x.f, 'execute')::text || '/'
                     || exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                                 where p.oid = x.f::regprocedure and a.grantee = 0)::text, ',' order by x.f)
     from (values ('public.complete_picking_with_racks(uuid,jsonb)'), ('public.pick_rack_options(uuid)'),
                  ('public._pick_racks_parse(uuid,jsonb)'), ('public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)'),
                  ('ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)')) x(f)),
  'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)=false/true/true/false,'
  'public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)=false/false/false/false,'
  'public._pick_racks_parse(uuid,jsonb)=false/false/false/false,'
  'public.complete_picking_with_racks(uuid,jsonb)=false/true/true/false,'
  'public.pick_rack_options(uuid)=false/true/true/false',
  'A2: EXECUTE (anon / authenticated / service_role / PUBLIC): the two public functions for authenticated and service_role only; the helpers for no API role; the engine as 0373 granted it');
select ok(
  (select bool_and(obj_description(x.f::regprocedure, 'pg_proc') like '0495:%')
     from (values ('public.complete_picking_with_racks(uuid,jsonb)'), ('public.pick_rack_options(uuid)'),
                  ('public._pick_racks_parse(uuid,jsonb)'), ('public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)')) x(f))
  and obj_description('ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure, 'pg_proc') like '%Since 0495%',
  'A3: every new function says what it is, and the engine''s comment names the pick-rack branch');

-- ══ N. No choice: three twins, three entry points, one outcome ════════════
select pg_temp.call_as(:mgr, format('select public.complete_picking(%L)', pg_temp.oid('n1')));
select pg_temp.call_as(:mgr, format('select public.complete_picking_with_racks(%L, null)', pg_temp.oid('n2')));
select pg_temp.call_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('n3'), '[]'));
select is(
  (select string_agg(k || '=' || pg_temp.levels(pg_temp.iid(k)) || '|' || pg_temp.drawn(pg_temp.iid(k)), ' ; ' order by k)
     from unnest(array['n1', 'n2', 'n3']) k),
  'n1=RC-A=0,RC-B=2,Unplaced=2|RC-A:-3:placed:rack,RC-B:-3:placed:rack ; '
  'n2=RC-A=0,RC-B=2,Unplaced=2|RC-A:-3:placed:rack,RC-B:-3:placed:rack ; '
  'n3=RC-A=0,RC-B=2,Unplaced=2|RC-A:-3:placed:rack,RC-B:-3:placed:rack',
  'N1: complete_picking, and complete_picking_with_racks with NULL and with [], draw the same holdings in the automatic order');
select is(
  (select string_agg(o.k || '=' || r.status || '/' || l.quantity_picked::int || '/' || ii.quantity_on_hand::int || '/'
                     || (select count(*) from public.stock_movements m where m.item_id = ii.id and m.reference_type = 'order_request' and m.reference_id = o.id and m.reason = 'Order pick (SO-00' || o.num || ')'), ',' order by o.k)
     from fx_order o
     join public.order_requests r on r.id = o.id
     join public.order_request_lines l on l.order_request_id = o.id
     join public.inventory_items ii on ii.id = l.item_id
    where o.k in ('n1', 'n2', 'n3')),
  'n1=picking_complete/6/4/1,n2=picking_complete/6/4/1,n3=picking_complete/6/4/1',
  'N2: the same status, picked quantity, stock on record, reason and order stamp for all three');

-- ══ C. A chosen rack ══════════════════════════════════════════════════════
-- C1: the staff picker takes 3 from RC-B, which the automatic order would not
-- touch (RC-A is older and holds 5).
select pg_temp.call_as(:stf, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('c1'),
  jsonb_build_array(jsonb_build_object('line_id', pg_temp.lid('c1'), 'racks',
    jsonb_build_array(jsonb_build_object('location_id', :rB, 'quantity', 3))))));
select is(
  pg_temp.levels(pg_temp.iid('c1')) || '|' || pg_temp.drawn(pg_temp.iid('c1')),
  'RC-A=5,RC-B=2|RC-B:-3:placed:rack',
  'C1: the chosen rack gives the 3 and the suggested one keeps its 5; the draw names RC-B as a placed step');
select is(
  (select m.quantity_change::int || '|' || m.previous_quantity::int || '|' || m.new_quantity::int || '|'
          || coalesce(m.from_location_id::text, 'null') || '|' || coalesce(m.to_location_id::text, 'null') || '|'
          || m.reference_type || '|' || (m.reference_id = pg_temp.oid('c1'))::text || '|' || m.reason || '|'
          || (m.user_id = :stf)::text || '|' || m.via_ledger::text || '|' || (m.draw).mode || '|'
          || ((m.draw).item_warehouse_id = :wh1)::text || '|' || coalesce((m.draw).actor_scope, 'per-holding') || '|'
          || (((m.draw).holdings[1]).location_warehouse_id = :wh1)::text || '|' || ((m.draw).holdings[1]).actor_scope
     from public.stock_movements m where m.item_id = pg_temp.iid('c1')),
  '-3|10|7|null|null|order_request|true|Order pick (SO-009511)|true|true|placed|true|per-holding|true|in_scope',
  'C1b: one movement, exactly as an automatic draw writes it: no from/to, the order stamp and reason, via the ledger, mode placed, the drawer''s scope per holding');
select is(
  (select r.status || '/' || l.quantity_picked::int || '/' || (select count(*) from public.stock_reservations s
                                                                 where s.order_request_id = r.id and s.released_at is null)
     from public.order_requests r join public.order_request_lines l on l.order_request_id = r.id
    where r.id = pg_temp.oid('c1')),
  'picking_complete/3/0',
  'C1c: the order is picked, the line keeps its 3 and the order''s holds are released');
select is(
  (select string_agg(h.seq || ':' || (h.location_id = :rB)::text || ':' || trim_scale(h.quantity) || ':' || h.step, ',')
     from public.stock_movement_holdings h join public.stock_movements m on m.id = h.movement_id
    where m.item_id = pg_temp.iid('c1')),
  '1:true:-3:placed',
  'C1d: public.stock_movement_holdings reads the chosen rack as the movement''s one holding');
select is(
  coalesce(current_setting('stockpilot.pick_from', true), ''),
  '',
  'C1e: the flag is put back once the pick is done');

-- C2: a split in the picker's order: Unplaced first, then the Site, then the crate.
select pg_temp.call_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('c2'),
  jsonb_build_array(jsonb_build_object('line_id', pg_temp.lid('c2'), 'racks', jsonb_build_array(
    jsonb_build_object('location_id', :'uU', 'quantity', 1),
    jsonb_build_object('location_id', :sS, 'quantity', 2),
    jsonb_build_object('location_id', :cC, 'quantity', 2))))));
select is(
  pg_temp.levels(pg_temp.iid('c2')) || '|' || pg_temp.drawn(pg_temp.iid('c2')),
  'RC Blue 1=0,RC Site=0,RC-A=2,Unplaced=1|Unplaced:-1:placed:unplaced,RC Site:-2:placed:site,RC Blue 1:-2:placed:crate',
  'C2: a split across Unplaced, a Site (kind NULL) and a crate draws each, in the order given, and leaves the older rack alone');

-- C3: naming the racks the automatic order would take gives the same draw value.
select pg_temp.call_as(:mgr, format('select public.complete_picking(%L)', pg_temp.oid('c3a')));
select pg_temp.call_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('c3b'),
  jsonb_build_array(jsonb_build_object('line_id', pg_temp.lid('c3b'), 'racks', jsonb_build_array(
    jsonb_build_object('location_id', :rA, 'quantity', 4),
    jsonb_build_object('location_id', :rB, 'quantity', 2))))));
select is(
  (select m.draw::text || '|' || m.quantity_change || '|' || pg_temp.levels(m.item_id) from public.stock_movements m where m.item_id = pg_temp.iid('c3b')),
  (select m.draw::text || '|' || m.quantity_change || '|' || pg_temp.levels(m.item_id) from public.stock_movements m where m.item_id = pg_temp.iid('c3a')),
  'C3: the automatic draw and the same racks named by the picker write the same draw, change and levels');

-- C4: in one order, the line without a choice draws automatically.
select pg_temp.call_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('c4'),
  jsonb_build_array(jsonb_build_object('line_id', pg_temp.lid('c4z'), 'racks',
    jsonb_build_array(jsonb_build_object('location_id', :rB, 'quantity', 2))))));
select is(
  pg_temp.drawn(pg_temp.iid('c4y')) || ' ; ' || pg_temp.drawn(pg_temp.iid('c4z')),
  'RC-A:-2:placed:rack ; RC-B:-2:placed:rack',
  'C4: the unlisted line takes the automatic RC-A, the listed one its RC-B');

-- C5: two lines of one item on one rack, each checked against what is left.
select pg_temp.call_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('c5'),
  jsonb_build_array(
    jsonb_build_object('line_id', pg_temp.lid('c5a'), 'racks', jsonb_build_array(jsonb_build_object('location_id', :rB, 'quantity', 2))),
    jsonb_build_object('line_id', pg_temp.lid('c5b'), 'racks', jsonb_build_array(jsonb_build_object('location_id', :rB, 'quantity', 3))))));
select is(
  pg_temp.levels(pg_temp.iid('c5')) || '|' || (select count(*) from public.stock_movements m where m.item_id = pg_temp.iid('c5') and m.reference_id = pg_temp.oid('c5')),
  'RC-A=5,RC-B=0|2',
  'C5: both lines draw RC-B (2 then 3) and each movement is stamped to the order');
-- C6: the second line asks for more than the first left behind. Lines of one
-- item are taken in no fixed order, so the refused line's id is masked.
select is(
  regexp_replace(
    pg_temp.err_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('c6'),
      jsonb_build_array(
        jsonb_build_object('line_id', pg_temp.lid('c6a'), 'racks', jsonb_build_array(jsonb_build_object('location_id', :rB, 'quantity', 3))),
        jsonb_build_object('line_id', pg_temp.lid('c6b'), 'racks', jsonb_build_array(jsonb_build_object('location_id', :rB, 'quantity', 3)))))),
    '"line_id": "c0495000-0000-0000-0000-0000000003b[9a]"', '"line_id": "<c6 line>"'),
  format('P0001:pick_rack_short:{"holds": 2, "chosen": 3, "line_id": "<c6 line>", "location_id": "%s"}', :rB),
  'C6: the second line on the same rack is checked against the 2 the first left, and refused');
select is(
  pg_temp.levels(pg_temp.iid('c6')) || '|' || (select status from public.order_requests where id = pg_temp.oid('c6')),
  'RC-A=5,RC-B=5|picking_in_progress',
  'C6b: and the refusal leaves nothing drawn and the order still being picked');

-- ══ D. Refusals ═══════════════════════════════════════════════════════════
create function pg_temp.pick_d(p_racks jsonb) returns text language sql as $$
  select pg_temp.err_as('c0495000-0000-0000-0000-000000000002',
    format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('d'), p_racks))
$$;
create function pg_temp.one(p_line uuid, p_loc uuid, p_q numeric) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('line_id', p_line, 'racks',
    jsonb_build_array(jsonb_build_object('location_id', p_loc, 'quantity', p_q))))
$$;
select is(
  pg_temp.pick_d('{"x": 1}') || ' ; ' || pg_temp.pick_d('[1]') || ' ; '
  || pg_temp.pick_d(format('[{"line_id": "%s"}]', pg_temp.lid('d'))::jsonb) || ' ; '
  || pg_temp.pick_d(format('[{"line_id": "%s", "racks": []}]', pg_temp.lid('d'))::jsonb) || ' ; '
  || pg_temp.pick_d(format('[{"line_id": "not-a-uuid", "racks": [{"location_id": "%s", "quantity": 4}]}]', :rA)::jsonb) || ' ; '
  || pg_temp.pick_d(format('[{"line_id": "%s", "racks": [{"location_id": "%s", "quantity": "4"}]}]', pg_temp.lid('d'), :rA)::jsonb) || ' ; '
  || pg_temp.pick_d(format('[{"line_id": "%s", "racks": {"location_id": "%s"}}]', pg_temp.lid('d'), :rA)::jsonb),
  '22023:pick_racks_invalid:{"reason": "not_an_array"} ; 22023:pick_racks_invalid:{"entry": 1} ; '
  || '22023:pick_racks_invalid:{"entry": 1} ; 22023:pick_racks_invalid:{"entry": 1} ; 22023:pick_racks_invalid:{"entry": 1} ; '
  || format('22023:pick_racks_invalid:{"entry": 1, "line_id": "%s"}', pg_temp.lid('d')) || ' ; 22023:pick_racks_invalid:{"entry": 1}',
  'D1: a choice that is not an array, an entry that is not an object, no racks, empty racks, a bad line id, a quantity that is not a number, racks that are not a list: 22023 pick_racks_invalid');
select is(
  pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :rA, 0)) || ' ; ' || pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :rA, -1))
  || ' ; ' || pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :rA, 1.00001)),
  format('22023:pick_rack_quantity_invalid:{"line_id": "%1$s", "location_id": "%2$s"} ; 22023:pick_rack_quantity_invalid:{"line_id": "%1$s", "location_id": "%2$s"} ; 22023:pick_rack_quantity_invalid:{"line_id": "%1$s", "location_id": "%2$s"}', pg_temp.lid('d'), :rA),
  'D2: zero, negative and more than four decimals: 22023 pick_rack_quantity_invalid');
select is(
  pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :rA, 4) || pg_temp.one(pg_temp.lid('d'), :rB, 4)),
  format('P0001:pick_racks_duplicate_line:{"line_id": "%s"}', pg_temp.lid('d')),
  'D3: one line twice: P0001 pick_racks_duplicate_line');
select is(
  pg_temp.pick_d(pg_temp.one(pg_temp.lid('x'), :rA, 1)),
  format('P0001:pick_racks_line_not_on_order:{"line_id": "%s"}', pg_temp.lid('x')),
  'D4: a line of another order: P0001 pick_racks_line_not_on_order');
select is(
  pg_temp.pick_d(jsonb_build_array(jsonb_build_object('line_id', pg_temp.lid('d'), 'racks', jsonb_build_array(
    jsonb_build_object('location_id', :rA, 'quantity', 2), jsonb_build_object('location_id', :rA, 'quantity', 2))))),
  format('P0001:pick_rack_duplicate:{"line_id": "%s", "location_id": "%s"}', pg_temp.lid('d'), :rA),
  'D5: one rack twice in a line: P0001 pick_rack_duplicate');
select is(
  pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :rA, 3)) || ' ; ' || pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :rA, 5)),
  format('P0001:pick_racks_sum_mismatch:{"chosen": 3, "line_id": "%1$s", "picking": 4} ; P0001:pick_racks_sum_mismatch:{"chosen": 5, "line_id": "%1$s", "picking": 4}', pg_temp.lid('d')),
  'D6: racks adding up to less or more than the 4 the line picks: P0001 pick_racks_sum_mismatch, with both numbers');
select is(
  pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), 'c0495000-0000-0000-0000-0000000000ff', 4)) || ' ; '
  || pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :fR, 4)) || ' ; ' || pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :rD, 4)),
  format('P0002:pick_rack_not_found:{"line_id": "%1$s", "location_id": "c0495000-0000-0000-0000-0000000000ff"} ; P0002:pick_rack_not_found:{"line_id": "%1$s", "location_id": "%2$s"} ; P0002:pick_rack_not_found:{"line_id": "%1$s", "location_id": "%3$s"}', pg_temp.lid('d'), :fR, :rD),
  'D7: no such location, another organization''s rack and a deleted rack all answer P0002 pick_rack_not_found');
select is(
  pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :r2, 4)) || ' ; ' || pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :rO, 4)),
  format('P0001:pick_rack_wrong_warehouse:{"line_id": "%1$s", "location_id": "%2$s"} ; P0001:pick_rack_wrong_warehouse:{"line_id": "%1$s", "location_id": "%3$s"}', pg_temp.lid('d'), :r2, :rO),
  'D8: a rack in the other warehouse and an organization-level rack: P0001 pick_rack_wrong_warehouse');
select is(
  pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :'stg', 4)),
  format('P0001:pick_rack_staging:{"line_id": "%s", "location_id": "%s"}', pg_temp.lid('d'), :'stg'),
  'D9: Staging (which holds 5 of the item): P0001 pick_rack_staging');
select is(
  pg_temp.pick_d(pg_temp.one(pg_temp.lid('d'), :rE, 4)),
  format('P0001:pick_rack_not_holding:{"line_id": "%s", "location_id": "%s"}', pg_temp.lid('d'), :rE),
  'D10: a rack without the item: P0001 pick_rack_not_holding');
select is(
  pg_temp.pick_d(jsonb_build_array(jsonb_build_object('line_id', pg_temp.lid('d'), 'racks', jsonb_build_array(
    jsonb_build_object('location_id', :rB, 'quantity', 1), jsonb_build_object('location_id', :rA, 'quantity', 3))))),
  'no error',
  'D11: (control) the same line with a valid split goes through');
select is(
  pg_temp.levels(pg_temp.iid('d')) || '|' || pg_temp.drawn(pg_temp.iid('d')),
  'RC-A=2,RC-B=4,Staging=5|RC-B:-1:placed:rack,RC-A:-3:placed:rack',
  'D12: only the accepted call drew (every refusal above left the holdings as they were)');
-- D13: more than a rack holds. A fresh order on item d (RC-A now holds 2).
insert into public.order_requests (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type, order_number)
values ('c0495000-0000-0000-0000-0000000002c9', :org, :wh1, 'picking_in_progress', :mgr, 'internal', 'pickup', 9529);
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled, quantity_picked)
values ('c0495000-0000-0000-0000-0000000003c9', 'c0495000-0000-0000-0000-0000000002c9', pg_temp.iid('d'), 3, 0, 3);
select is(
  pg_temp.err_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', 'c0495000-0000-0000-0000-0000000002c9',
    pg_temp.one('c0495000-0000-0000-0000-0000000003c9', :rA, 3))),
  format('P0001:pick_rack_short:{"holds": 2, "chosen": 3, "line_id": "c0495000-0000-0000-0000-0000000003c9", "location_id": "%s"}', :rA),
  'D13: more than the rack holds: P0001 pick_rack_short with what it holds and what was chosen');

-- ══ E. Gates: exactly complete_picking's ══════════════════════════════════
create temp table fx_gate (who text, fn text, answer text);
insert into fx_gate
select w.who, f.fn,
       pg_temp.err_as(w.sub, format(f.sql, pg_temp.oid(w.ord), pg_temp.one(pg_temp.lid(w.ord), :rA, 2)))
  from (values ('signed out', null::uuid, 'e'), ('not the picker', :stf::uuid, 'e'), ('other warehouse', :stfB::uuid, 'e'),
               ('other org', :fusr::uuid, 'e'), ('approved order', :mgr::uuid, 'ea'), ('viewer', :vwr::uuid, 'e')) w(who, sub, ord),
       (values ('complete_picking', 'select public.complete_picking(%L)'),
               ('with_racks', 'select public.complete_picking_with_racks(%L, %L::jsonb)')) f(fn, sql);
select is(
  (select string_agg(a.who || '=' || a.answer, ' ; ' order by a.who)
     from fx_gate a where a.fn = 'with_racks'),
  'approved order=P0001:invalid_status_transition:approved ; not the picker=42501:not_assigned_picker ; '
  'other org=42501:forbidden ; other warehouse=42501:forbidden ; signed out=42501:unauthenticated ; viewer=42501:forbidden',
  'E1: signed out, not the assigned picker, another warehouse, another organization, an order not being picked, a viewer of the order''s warehouse: refused');
select is(
  (select count(*)::int from fx_gate a join fx_gate b on b.who = a.who and b.fn = 'complete_picking'
    where a.fn = 'with_racks' and a.answer is distinct from b.answer),
  0,
  'E2: each answer is exactly what complete_picking gives the same caller');
select ok(
  not has_function_privilege('anon', 'public.complete_picking_with_racks(uuid,jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.pick_rack_options(uuid)', 'execute'),
  'E3: anon cannot run either function');
select is(
  pg_temp.levels(pg_temp.iid('e')),
  'RC-A=5,RC-B=5',
  'E4: nothing was drawn by any refused caller');

-- ══ F. The engine flag ════════════════════════════════════════════════════
-- As the service (no signed-in user), so the engine is reached directly.
-- pg_temp.first(draw) is the first holding's location name.
create function pg_temp.first(p_draw public.stock_draw) returns text language sql stable as $$
  select coalesce((select l.name from public.locations l where l.id = (p_draw.holdings[1]).location_id), '<none>')
$$;
-- A statement sees the levels as they were when it began, so each draw is
-- its own statement and is read back in the next.
select set_config('request.jwt.claim.sub', '', true);
select set_config('stockpilot.pick_from', pg_current_xact_id()::text || '/' || pg_temp.iid('f1') || '/' || :rB || '/2', true);
select pg_temp.first(ledger.apply_level_delta_for(pg_temp.iid('f2'), -2, 'placed', true, null)) as "f1" \gset
select is(
  :'f1' || '|' || pg_temp.levels(pg_temp.iid('f2')),
  'RC-A|RC-A=3,RC-B=5',
  'F1: a flag naming another item is ignored: the automatic order');
select pg_temp.first(ledger.apply_level_delta_for(pg_temp.iid('f1'), -2, 'any', true, null)) as "f2a" \gset
select pg_temp.first(ledger.apply_level_delta_for(pg_temp.iid('f1'), -1, 'staging_first', true, null)) as "f2b" \gset
select is(
  :'f2a' || '|' || :'f2b' || '|' || pg_temp.levels(pg_temp.iid('f1')),
  'RC-A|RC-A|RC-A=2,RC-B=5',
  'F2: the other modes ignore the flag');
select (x.d).holdings::text as "f3" from (select ledger.apply_level_delta_for(pg_temp.iid('f1'), -2, 'placed', true, null) as d) x \gset
select is(
  :'f3' || '|' || pg_temp.levels(pg_temp.iid('f1')),
  format($f${"(%s,-2.0000,placed,rack,%s,)"}|RC-A=2,RC-B=3$f$, :rB, :wh1),
  'F3: a recorded placed draw of the flagged item takes exactly the named rack, as a placed step of a rack in its warehouse (no user, so no scope)');
select is(
  pg_temp.err(format('select ledger.apply_level_delta_for(%L, -3, ''placed'', true, null)', pg_temp.iid('f1'))),
  'P0001:pick_racks_sum_mismatch',
  'F4: a flag that does not cover the draw exactly is refused');
select set_config('stockpilot.pick_from', pg_current_xact_id()::text || '/' || pg_temp.iid('f1') || '/' || :'stg' || '/1', true);
select is(
  pg_temp.err(format('select ledger.apply_level_delta_for(%L, -1, ''placed'', true, null)', pg_temp.iid('f1'))),
  'P0001:pick_rack_short',
  'F5: a flag naming Staging is refused');
select set_config('stockpilot.pick_from', pg_current_xact_id()::text || '/' || pg_temp.iid('f1') || '/' || :rB || '/9', true);
select is(
  pg_temp.err(format('select ledger.apply_level_delta_for(%L, -9, ''placed'', true, null)', pg_temp.iid('f1'))),
  'P0001:pick_rack_short',
  'F6: a flag naming more than the rack holds is refused');
select set_config('stockpilot.pick_from', '1/' || pg_temp.iid('f1') || '/' || :rB || '/1', true);
select is(
  pg_temp.first(ledger.apply_level_delta_for(pg_temp.iid('f1'), -1, 'placed', true, null)),
  'RC-A',
  'F7: a flag of another transaction is ignored');
select set_config('stockpilot.pick_from', pg_current_xact_id()::text || '/' || pg_temp.iid('f1') || '/' || :rB || '/1', true);
select coalesce(ledger.apply_level_delta_for(pg_temp.iid('f1'), -1, 'placed', false, null)::text, '<null>') as "f8" \gset
select is(
  :'f8' || '|' || pg_temp.levels(pg_temp.iid('f1')),
  '<null>|RC-A=0,RC-B=3',
  'F8: an unrecorded draw (the cycle-count wrapper''s) ignores the flag: the automatic order, nothing returned');
select set_config('stockpilot.pick_from', '', true);
select is(
  pg_temp.err_as(:mgr, format('select ledger.apply_level_delta_for(%L, -1, ''placed'', true, %L)', pg_temp.iid('f2'), :mgr)),
  '42501:ledger_only',
  'F9: a signed-in direct call is still refused (ledger_only)');

-- ══ G. pick_rack_options ══════════════════════════════════════════════════
-- The rows as 'name:kind:parent:quantity:list_order:suggested_take', then
-- '|suggested_for|unlisted_take' (one each a line), as p_sub.
create function pg_temp.opts(p_sub uuid, p_order uuid) returns text language plpgsql as $$
declare v_out text;
begin
  perform set_config('request.jwt.claim.sub', p_sub::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  select string_agg(o.location_name || ':' || coalesce(o.location_kind, 'site') || ':' || coalesce(o.parent_name, '-') || ':'
                    || trim_scale(o.quantity) || ':' || o.list_order || ':' || trim_scale(o.suggested_take), ',' order by o.list_order)
         || '|' || trim_scale(min(o.suggested_for)) || '|' || trim_scale(min(o.unlisted_take))
         || case when count(distinct o.suggested_for) > 1 or count(distinct o.unlisted_take) > 1 then '|NOT ONE A LINE' else '' end
    into v_out
    from public.pick_rack_options(p_order) o;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  return coalesce(v_out, '<none>');
end $$;
select is(
  pg_temp.opts(:stf, pg_temp.oid('g')),
  'RC-A:rack:-:4:1:3,RC-B:rack:-:5:2:0,RC Blue 1:crate:RC-B:6:3:0,RC Site:site:-:7:4:0,Unplaced:unplaced:-:8:5:0|5|2',
  'G1: the holdings in the order''s warehouse in the engine''s order (Unplaced last), numbered among themselves, a crate with the rack it sits on; Staging, a deleted rack, an empty rack, the other warehouse and the organization-level rack are not listed; the automatic pick of the 5 owed takes 2 from the organization-level rack (not listed, one number) and 3 from RC-A (since 0496 the other warehouse and the deleted rack count nowhere)');
select is(
  pg_temp.opts(:mgr, pg_temp.oid('g')),
  pg_temp.opts(:stf, pg_temp.oid('g')),
  'G2: the manager sees the same list');
select is(
  pg_temp.opts(:stfB, pg_temp.oid('g')),
  '<none>',
  'G3: staff of the other warehouse see none of these holdings');
select is(
  pg_temp.err_as(:fusr, format('select * from public.pick_rack_options(%L)', pg_temp.oid('g'))) || ' ; '
  || pg_temp.err_as(:mgr, 'select * from public.pick_rack_options(''c0495000-0000-0000-0000-0000000000fe'')') || ' ; '
  || pg_temp.err_as(null, format('select * from public.pick_rack_options(%L)', pg_temp.oid('g'))),
  'P0002:order_request_not_found ; P0002:order_request_not_found ; 42501:unauthenticated',
  'G4: another organization''s manager and a random id get the same P0002; signed out is 42501');
update public.organization_modules set enabled = false where organization_id = :org and module_id = 'orders';
select is(
  pg_temp.err_as(:mgr, format('select * from public.pick_rack_options(%L)', pg_temp.oid('g'))),
  'P0001:module_disabled',
  'G5: the orders module off: P0001 module_disabled');
update public.organization_modules set enabled = true where organization_id = :org and module_id = 'orders';
-- G6: what the suggestion said is what the automatic pick does: 2 from the
-- organization-level rack, then 3 from RC-A (since 0496 never the older
-- holdings in warehouse two or on the deleted rack).
select pg_temp.call_as(:mgr, format('select public.complete_picking(%L)', pg_temp.oid('g')));
select is(
  pg_temp.drawn(pg_temp.iid('g')),
  'RC-ORG-R1:-2:placed:rack,RC-A:-3:placed:rack',
  'G6: with no choice the pick draws the 2 unlisted_take said from the organization-level rack, then the 3 suggested from RC-A; the other warehouse and the deleted rack are left alone (0496)');

-- ══ H. Hidden stock stays hidden ══════════════════════════════════════════
-- Item h: 3 on RC-2-R1 (warehouse two, older than every rack in warehouse
-- one), 2 on RC-A, 4 on RC-B, 5 Unplaced; the order owes 6. Since 0496 the
-- automatic pick takes 2 from RC-A and 4 from RC-B, never warehouse two.
select is(
  pg_get_function_result('public.pick_rack_options(uuid)'::regprocedure),
  'TABLE(line_id uuid, item_id uuid, location_id uuid, location_name text, location_kind text, parent_name text, quantity numeric, list_order integer, suggested_for numeric, suggested_take numeric, unlisted_take numeric)',
  'H1: the answer has no rank or running total over every holding: list_order numbers the listed places only, and what is not listed is one number a line');
select is(
  pg_temp.opts(:stf, pg_temp.oid('h')),
  'RC-A:rack:-:2:1:2,RC-B:rack:-:4:2:4,Unplaced:unplaced:-:5:3:0|6|0',
  'H2: staff limited to warehouse one: its three places and what the pick takes from each (2, 4, 0); warehouse two''s 3 are never taken (0496), so nothing comes from places not listed');
select is(
  pg_temp.opts(:vwr, pg_temp.oid('h')) || ' ; ' || pg_temp.opts(:mgr, pg_temp.oid('h')),
  'RC-A:rack:-:2:1:2,RC-B:rack:-:4:2:4,Unplaced:unplaced:-:5:3:0|6|0 ; RC-A:rack:-:2:1:2,RC-B:rack:-:4:2:4,Unplaced:unplaced:-:5:3:0|6|0',
  'H3: a viewer of warehouse one and a manager (who sees warehouse two) get exactly the same rows');
-- The same 3 hidden units, held differently: 1 on RC-2-R1 and 2 on RC-2-R0
-- (both older than RC-A), and 50 more on RC-2-NEW, which the pick never
-- reaches.
update public.item_stock_levels set quantity = 1 where item_id = pg_temp.iid('h') and location_id = :r2;
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity) values
  (:org, pg_temp.iid('h'), :rH, 2), (:org, pg_temp.iid('h'), :rN, 50);
update public.inventory_items set quantity_on_hand = 64 where id = pg_temp.iid('h');
select is(
  pg_temp.opts(:stf, pg_temp.oid('h')) || ' ; ' || pg_temp.opts(:vwr, pg_temp.oid('h')),
  'RC-A:rack:-:2:1:2,RC-B:rack:-:4:2:4,Unplaced:unplaced:-:5:3:0|6|0 ; RC-A:rack:-:2:1:2,RC-B:rack:-:4:2:4,Unplaced:unplaced:-:5:3:0|6|0',
  'H4: hidden stock split across two racks, and 50 more past the point the pick reaches, change nothing the limited staff member or the viewer gets');
-- The location ids the limited staff member gets, comma-separated.
create function pg_temp.opts_ids(p_sub uuid, p_order uuid) returns text language plpgsql as $$
declare v_out text;
begin
  perform set_config('request.jwt.claim.sub', p_sub::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  select string_agg(o.location_id::text, ',') into v_out from public.pick_rack_options(p_order) o;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  return coalesce(v_out, '');
end $$;
select pg_temp.opts_ids(:stf, pg_temp.oid('h')) as "h_ids" \gset
select is(
  (select count(*) filter (where x in (:r2, :rH, :rN))::text || '|' || count(*)::text
     from unnest(string_to_array(:'h_ids', ',')::uuid[]) x),
  '0|3',
  'H5: no hidden place''s id is among the three rows the limited staff member gets');
select pg_temp.call_as(:mgr, format('select public.complete_picking(%L)', pg_temp.oid('h')));
select is(
  pg_temp.drawn(pg_temp.iid('h')),
  'RC-A:-2:placed:rack,RC-B:-4:placed:rack',
  'H6: the automatic pick takes what the suggestion said: 2 from RC-A and 4 from RC-B, nothing from warehouse two (0496)');

-- ══ O. A one-click pick with racks ════════════════════════════════════════
-- No line of k or k2 has a picked quantity, so complete_picking takes what
-- each line owes, at most what is available net of other orders' holds.
select pg_temp.call_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('k'),
  pg_temp.one(pg_temp.lid('k'), :rB, 4)));
select is(
  pg_temp.levels(pg_temp.iid('k')) || '|' || pg_temp.drawn(pg_temp.iid('k')) || '|'
  || (select status from public.order_requests where id = pg_temp.oid('k')),
  'RC-A=5,RC-B=1|RC-B:-4:placed:rack|picking_complete',
  'O1: a one-click pick with racks draws the 4 owed from the rack chosen, not the older RC-A');
-- Each call its own statement: a statement reads the levels as they were
-- when it began.
select pg_temp.err_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('k2'),
  pg_temp.one(pg_temp.lid('k2'), :rB, 4))) as "o2a" \gset
select pg_temp.err_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('k2'),
  pg_temp.one(pg_temp.lid('k2'), :rB, 3))) as "o2b" \gset
select is(
  :'o2a' || ' ; ' || :'o2b' || ' ; ' || pg_temp.levels(pg_temp.iid('k2')) || '|' || pg_temp.drawn(pg_temp.iid('k2')),
  format('P0001:pick_racks_sum_mismatch:{"chosen": 4, "line_id": "%s", "picking": 3}', pg_temp.lid('k2'))
  || ' ; no error ; RC-A=5,RC-B=2|RC-B:-3:placed:rack',
  'O2: with 7 of 10 held by another order, the one-click pick takes 3: racks for the 4 owed are refused with both numbers, racks for the 3 are drawn');

-- ══ J. Two picks on one rack ══════════════════════════════════════════════
select pg_temp.call_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('j1'),
  pg_temp.one(pg_temp.lid('j1'), :rB, 3)));
select is(
  pg_temp.err_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('j2'),
    pg_temp.one(pg_temp.lid('j2'), :rB, 2))),
  format('P0001:pick_rack_short:{"holds": 1, "chosen": 2, "line_id": "%s", "location_id": "%s"}', pg_temp.lid('j2'), :rB),
  'J1: the second pick on RC-B, after the first took 3 of its 4, is refused pick_rack_short with the 1 it holds now');
select is(
  pg_temp.levels(pg_temp.iid('j')) || '|' || (select string_agg(o.k || '=' || r.status, ',' order by o.k)
                                                from fx_order o join public.order_requests r on r.id = o.id where o.k in ('j1', 'j2')),
  'RC-A=5,RC-B=1|j1=picking_complete,j2=picking_in_progress',
  'J2: only the first pick drew; the second order is still being picked');

-- ══ Q. Fractional quantities ══════════════════════════════════════════════
select is(
  pg_temp.opts(:stf, pg_temp.oid('q')),
  'RC-A:rack:-:0.7:1:0.7,RC-B:rack:-:2:2:0.3|1|0',
  'Q1: the suggestion for 1 owed is 0.7 from RC-A and 0.3 from RC-B, exactly');
select is(
  pg_temp.err_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('q'),
    format('[{"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 0.7}, {"location_id": "%s", "quantity": 0.30000000000000004}]}]',
           pg_temp.lid('q'), :rA, :rB))),
  format('22023:pick_rack_quantity_invalid:{"line_id": "%s", "location_id": "%s"}', pg_temp.lid('q'), :rB),
  'Q2: 0.30000000000000004 (1 - 0.7 in floating point) is refused: more than four decimal places');
select pg_temp.call_as(:mgr, format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid('q'),
  format('[{"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 0.7}, {"location_id": "%s", "quantity": 0.3}]}]',
         pg_temp.lid('q'), :rA, :rB)));
select is(
  pg_temp.levels(pg_temp.iid('q')) || '|' || pg_temp.drawn(pg_temp.iid('q')),
  'RC-A=0,RC-B=1.7|RC-A:-0.7:placed:rack,RC-B:-0.3:placed:rack',
  'Q3: 0.7 + 0.3 is accepted for the line picking 1 and drawn exactly');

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
  'members 5; orders whose items are each on one line 20 (rows 164); first lines of the others in 2 orders (rows 12); errors 0: the same',
  'X1: (0498) orders whose items are each on one line, and each item''s first line in the others, answer byte-identically under 0496''s pick_rack_options');

select * from finish();
rollback;
