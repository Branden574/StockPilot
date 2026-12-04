-- supabase/tests/0497_pick_same_item_lines.test.sql
-- pgTAP proof for migration 0497: two lines of one item in one pick. The
-- later line sees what the earlier line took, and no line is skipped.
--
-- P. Text proofs: each body minus its '-- same-item' lines, with the loop's
--    'for update of ii' put back, IS 0496's body (complete_picking 52486d2d,
--    complete_picking_with_racks 530df9bd), and minus 0496's pick-local lines
--    too the 0365 and 0495 bodies; complete_picking_with_racks minus its
--    pick-rack lines is complete_picking exactly; the tagged lines; the whole
--    bodies.
-- A. Posture: SECURITY DEFINER, search_path, owner and EXECUTE unchanged;
--    complete_picking's comment unchanged, complete_picking_with_racks' names
--    0497.
-- S. Same item, under the live bodies and under 0496's (put back inside a
--    rolled-back subtransaction):
--    S1 on hand 10, other orders hold 6, this order 4, one-click lines 3 and
--       3: one line takes 3, the other 1, 2 stay owed; on hand ends 6 and the
--       other order's 6 are still held (0496 took 3 and 3: on hand 4);
--    S2 lines 2 and 2: the same under both;
--    S3 three lines of one item;
--    S4 the same with a rack choice (complete_picking_with_racks): lines of
--       one item are read in line id order, so the shortfall falls on the
--       later line; racks of 3 and 3 while the holds bind are refused
--       (pick_racks_sum_mismatch on the later line);
--    S5 orders whose items are each on one line: the same under both (one-
--       click with a backorder and an organization-level rack, saved
--       quantities, a Staging refusal, eleven lines);
--    S6 an entered (typed) quantity on the second line: taken as keyed, holds
--       not counted; above what live places here still hold after the first
--       line: refused pick_short_in_warehouse; above what is left on hand:
--       refused insufficient_stock by adjust_stock; nothing moves either way
--       (the same under both);
--    S7 eleven lines, the tenth and eleventh one item: 0496 skipped the
--       second of them it read (entered: nothing drawn for it; one-click:
--       unpicked);
--    S8 the same straddle, one-click, while other orders' holds bind;
--    S9 two lines of one item with one unit under a rental hold.
--
-- Roles: fixtures as the test superuser; picks as `authenticated` with
-- request.jwt.claim.sub. begin/rollback: nothing leaks. Namespace c0497000.
-- Made-up data only.

begin;

select plan(33);

\set org  '\'c0497000-0000-0000-0000-000000000001\''
\set mgr  '\'c0497000-0000-0000-0000-000000000002\''
\set wh   '\'c0497000-0000-0000-0000-000000000010\''
\set rA   '\'c0497000-0000-0000-0000-000000000020\''
\set rB   '\'c0497000-0000-0000-0000-000000000021\''
\set rO   '\'c0497000-0000-0000-0000-000000000022\''
\set rD   '\'c0497000-0000-0000-0000-000000000023\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr, 'mgr-0497@test.local', '{}'::jsonb) on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:org, 'Same Item Org 0497', 'same-item-0497') on conflict (id) do nothing;
update public.organization_modules set enabled = true where organization_id = :org and module_id = 'orders';
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org, :mgr, 'manager', now()) on conflict do nothing;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:wh, :org, 'SI One', 'WH-SI-0497', 'active') on conflict (id) do nothing;
insert into public.locations (id, organization_id, warehouse_id, name, type, kind, created_at, deleted_at) values
  (:rO, :org, null, 'SI-ORG',      'shelf', 'rack', '2019-01-01', null),
  (:rD, :org, :wh,  'SI-ARCHIVED', 'shelf', 'rack', '2019-02-01', '2020-06-01'),
  (:rA, :org, :wh,  'SI-A',        'shelf', 'rack', '2020-01-01', null),
  (:rB, :org, :wh,  'SI-B',        'shelf', 'rack', '2020-01-02', null)
  on conflict (id) do nothing;
select public.ensure_warehouse_placement_locations(:wh);

create temp table lbl (id uuid primary key, tag text not null);
grant select on lbl to authenticated;
insert into lbl values (:rA, 'A'), (:rB, 'B'), (:rO, 'ORG'), (:rD, 'ARCH');
insert into lbl select id, 'STG' from public.locations where warehouse_id = :wh and kind = 'staging' and deleted_at is null;
insert into lbl select id, 'U' from public.locations where warehouse_id = :wh and kind = 'unplaced' and deleted_at is null;
select id as "stg" from lbl where tag = 'STG' \gset

-- Items, their holdings and other orders' holds.
create temp table fx_item (k text primary key, id uuid not null, held_others numeric not null default 0);
grant select on fx_item to authenticated;
insert into fx_item (k, id, held_others) values
  ('ex',  'c0497000-0000-0000-0000-0000000001a1', 6),  -- S1: the example
  ('tw',  'c0497000-0000-0000-0000-0000000001a2', 6),  -- S2: lines 2 and 2
  ('th',  'c0497000-0000-0000-0000-0000000001a3', 5),  -- S3: three lines
  ('rk',  'c0497000-0000-0000-0000-0000000001a4', 6),  -- S4: rack choice
  ('p1',  'c0497000-0000-0000-0000-0000000001b1', 2),  -- S5a: backorder
  ('p2',  'c0497000-0000-0000-0000-0000000001b2', 0),  -- S5a: organization-level rack first
  ('p3',  'c0497000-0000-0000-0000-0000000001b3', 0),  -- S5a: enough
  ('q1',  'c0497000-0000-0000-0000-0000000001b4', 0),  -- S5b: saved, fewer than owed
  ('q2',  'c0497000-0000-0000-0000-0000000001b5', 3),  -- S5b: saved, holds not counted
  ('st',  'c0497000-0000-0000-0000-0000000001b6', 0),  -- S5c: stock waits in Staging
  ('ty',  'c0497000-0000-0000-0000-0000000001c1', 6),  -- S6: typed 3 and 3
  ('tz',  'c0497000-0000-0000-0000-0000000001c2', 0),  -- S6b: typed 3 and 8, 10 here and 5 on an archived rack
  ('tq',  'c0497000-0000-0000-0000-0000000001c3', 0),  -- S6c: typed 3 and 8, on hand 10
  ('rn',  'c0497000-0000-0000-0000-0000000001d1', 0);  -- S9: one unit under a rental hold
-- S5d: eleven items, one line each; S7: ten items, the tenth on two lines.
insert into fx_item (k, id)
select 'u' || lpad(g::text, 2, '0'), ('c0497000-0000-0000-0000-0000000004' || lpad(g::text, 2, '0'))::uuid from generate_series(1, 11) g;
insert into fx_item (k, id)
select 's' || lpad(g::text, 2, '0'), ('c0497000-0000-0000-0000-0000000005' || lpad(g::text, 2, '0'))::uuid from generate_series(1, 10) g;
-- S8: ten items, the tenth on two lines, other orders holding 2 of it.
insert into fx_item (k, id, held_others)
select 'w' || lpad(g::text, 2, '0'), ('c0497000-0000-0000-0000-0000000009' || lpad(g::text, 2, '0'))::uuid, case when g = 10 then 2 else 0 end
  from generate_series(1, 10) g;

create temp table fx_hold (k text not null, loc uuid not null, q numeric not null);
insert into fx_hold (k, loc, q) values
  ('ex', :rA, 6), ('ex', :rB, 4),
  ('tw', :rA, 6), ('tw', :rB, 4),
  ('th', :rA, 10),
  ('rk', :rA, 6), ('rk', :rB, 4),
  ('p1', :rA, 5),
  ('p2', :rO, 2), ('p2', :rA, 1),
  ('p3', :rB, 4),
  ('q1', :rA, 5),
  ('q2', :rB, 3),
  ('st', :rA, 1), ('st', :'stg', 3),
  ('ty', :rA, 10),
  ('tz', :rA, 10), ('tz', :rD, 5),
  ('tq', :rA, 10),
  ('rn', :rA, 4);
insert into fx_hold (k, loc, q) select k, :rA, 2 from fx_item where k ~ '^u[0-9]{2}$';
insert into fx_hold (k, loc, q) select k, :rA, 5 from fx_item where k ~ '^[sw][0-9]{2}$';
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type)
select f.id, :org, :wh, 'SI-' || upper(f.k), 'Same item ' || f.k,
       coalesce((select sum(h.q) from fx_hold h where h.k = f.k), 0), 'active', 'none'
  from fx_item f
on conflict (id) do nothing;
delete from public.item_stock_levels where item_id in (select id from fx_item);
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity)
select :org, f.id, h.loc, h.q from fx_hold h join fx_item f on f.k = h.k;

-- Orders and lines. 'oth' is the other order whose holds the picks must leave.
create temp table fx_order (k text primary key, id uuid not null, status text not null, num int not null);
insert into fx_order (k, id, status, num) values
  ('oth', 'c0497000-0000-0000-0000-0000000002a0', 'approved',            9700),
  ('ex',  'c0497000-0000-0000-0000-0000000002a1', 'picking_in_progress', 9701),
  ('tw',  'c0497000-0000-0000-0000-0000000002a2', 'picking_in_progress', 9702),
  ('th',  'c0497000-0000-0000-0000-0000000002a3', 'picking_in_progress', 9703),
  ('rk',  'c0497000-0000-0000-0000-0000000002a4', 'picking_in_progress', 9704),
  ('par', 'c0497000-0000-0000-0000-0000000002b1', 'pick_slip_generated', 9711),
  ('pas', 'c0497000-0000-0000-0000-0000000002b2', 'picking_in_progress', 9712),
  ('pst', 'c0497000-0000-0000-0000-0000000002b3', 'picking_in_progress', 9713),
  ('p11', 'c0497000-0000-0000-0000-0000000002b4', 'picking_in_progress', 9714),
  ('ty1', 'c0497000-0000-0000-0000-0000000002c1', 'picking_in_progress', 9721),
  ('ty2', 'c0497000-0000-0000-0000-0000000002c2', 'picking_in_progress', 9722),
  ('ty3', 'c0497000-0000-0000-0000-0000000002c3', 'picking_in_progress', 9723),
  ('sk1', 'c0497000-0000-0000-0000-0000000002d1', 'picking_in_progress', 9731),
  ('sk2', 'c0497000-0000-0000-0000-0000000002d2', 'picking_in_progress', 9732),
  ('sk3', 'c0497000-0000-0000-0000-0000000002d3', 'picking_in_progress', 9733),
  ('rnt', 'c0497000-0000-0000-0000-0000000002e1', 'picking_in_progress', 9741);
insert into public.order_requests (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type, order_number)
select o.id, :org, :wh, o.status, :mgr, 'internal', 'pickup', o.num from fx_order o
on conflict (id) do nothing;

create temp table fx_line (k text primary key, id uuid not null, ord text not null, item text not null,
                           requested numeric not null, picked numeric);
grant select on fx_line to authenticated;
insert into fx_line (k, id, ord, item, requested, picked) values
  ('ex1', 'c0497000-0000-0000-0000-0000000003a1', 'ex',  'ex', 3, null),
  ('ex2', 'c0497000-0000-0000-0000-0000000003a2', 'ex',  'ex', 3, null),
  ('tw1', 'c0497000-0000-0000-0000-0000000003a3', 'tw',  'tw', 2, null),
  ('tw2', 'c0497000-0000-0000-0000-0000000003a4', 'tw',  'tw', 2, null),
  ('th1', 'c0497000-0000-0000-0000-0000000003a5', 'th',  'th', 2, null),
  ('th2', 'c0497000-0000-0000-0000-0000000003a6', 'th',  'th', 2, null),
  ('th3', 'c0497000-0000-0000-0000-0000000003a7', 'th',  'th', 2, null),
  ('rk1', 'c0497000-0000-0000-0000-0000000003a8', 'rk',  'rk', 3, null),
  ('rk2', 'c0497000-0000-0000-0000-0000000003a9', 'rk',  'rk', 3, null),
  ('p1',  'c0497000-0000-0000-0000-0000000003b1', 'par', 'p1', 4, null),
  ('p2',  'c0497000-0000-0000-0000-0000000003b2', 'par', 'p2', 2, null),
  ('p3',  'c0497000-0000-0000-0000-0000000003b3', 'par', 'p3', 4, null),
  ('q1',  'c0497000-0000-0000-0000-0000000003b4', 'pas', 'q1', 3, 2),
  ('q2',  'c0497000-0000-0000-0000-0000000003b5', 'pas', 'q2', 3, 3),
  ('st',  'c0497000-0000-0000-0000-0000000003b6', 'pst', 'st', 3, null),
  ('ty1', 'c0497000-0000-0000-0000-0000000003c1', 'ty1', 'ty', 3, 3),
  ('ty2', 'c0497000-0000-0000-0000-0000000003c2', 'ty1', 'ty', 3, 3),
  ('tz1', 'c0497000-0000-0000-0000-0000000003c3', 'ty2', 'tz', 3, 3),
  ('tz2', 'c0497000-0000-0000-0000-0000000003c4', 'ty2', 'tz', 8, 8),
  ('tq1', 'c0497000-0000-0000-0000-0000000003c5', 'ty3', 'tq', 3, 3),
  ('tq2', 'c0497000-0000-0000-0000-0000000003c6', 'ty3', 'tq', 8, 8),
  ('rn1', 'c0497000-0000-0000-0000-0000000003d1', 'rnt', 'rn', 2, null),
  ('rn2', 'c0497000-0000-0000-0000-0000000003d2', 'rnt', 'rn', 2, null);
insert into fx_line (k, id, ord, item, requested, picked)
select 'u' || lpad(g::text, 2, '0'), ('c0497000-0000-0000-0000-0000000006' || lpad(g::text, 2, '0'))::uuid, 'p11',
       'u' || lpad(g::text, 2, '0'), 1, null
  from generate_series(1, 11) g;
-- S7: lines 1..11; items s01..s10, the eleventh line s10 again. Read in item
-- order, the tenth and eleventh lines are s10's.
insert into fx_line (k, id, ord, item, requested, picked)
select 'k' || lpad(g::text, 2, '0'), ('c0497000-0000-0000-0000-0000000007' || lpad(g::text, 2, '0'))::uuid, 'sk1',
       's' || lpad(least(g, 10)::text, 2, '0'), 1, 1
  from generate_series(1, 11) g;
insert into fx_line (k, id, ord, item, requested, picked)
select 'n' || lpad(g::text, 2, '0'), ('c0497000-0000-0000-0000-0000000008' || lpad(g::text, 2, '0'))::uuid, 'sk2',
       's' || lpad(least(g, 10)::text, 2, '0'), 1, null
  from generate_series(1, 11) g;
insert into fx_line (k, id, ord, item, requested, picked)
select 'm' || lpad(g::text, 2, '0'), ('c0497000-0000-0000-0000-000000000a' || lpad(g::text, 2, '0'))::uuid, 'sk3',
       'w' || lpad(least(g, 10)::text, 2, '0'), 2, null
  from generate_series(1, 11) g;
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled, quantity_picked)
select l.id, o.id, i.id, l.requested, 0, l.picked
  from fx_line l join fx_order o on o.k = l.ord join fx_item i on i.k = l.item
on conflict (id) do nothing;

-- Holds: the other order's on every item that has some; each order its own
-- (min(owed, what is left after the other order's)).
insert into public.stock_reservations (organization_id, item_id, warehouse_id, order_request_id, quantity)
select :org, f.id, :wh, (select id from fx_order where k = 'oth'), f.held_others from fx_item f where f.held_others > 0;
insert into public.stock_reservations (organization_id, item_id, warehouse_id, order_request_id, quantity)
select :org, i.id, :wh, o.id,
       least(sum(l.requested), (select coalesce(sum(h.q), 0) from fx_hold h where h.k = i.k) - i.held_others)
  from fx_line l join fx_order o on o.k = l.ord join fx_item i on i.k = l.item
 group by i.id, i.k, i.held_others, o.id
having least(sum(l.requested), (select coalesce(sum(h.q), 0) from fx_hold h where h.k = i.k) - i.held_others) > 0;
-- S9: a rental out with a borrower holds 1 of rn (order_request_id NULL).
insert into public.rentals (id, organization_id, warehouse_id, borrower_name, expected_return_at)
values ('c0497000-0000-0000-0000-0000000002f1', :org, :wh, 'Test Borrower', now() + interval '7 days');
insert into public.stock_reservations (organization_id, item_id, warehouse_id, order_request_id, rental_id, quantity)
values (:org, 'c0497000-0000-0000-0000-0000000001d1', :wh, null, 'c0497000-0000-0000-0000-0000000002f1', 1);

-- ── Helpers ──────────────────────────────────────────────────────────────
create function pg_temp.oid(p_k text) returns uuid language sql stable as $$ select id from fx_order where k = p_k $$;
create function pg_temp.iid(p_k text) returns uuid language sql stable as $$ select id from fx_item where k = p_k $$;
create function pg_temp.lid(p_k text) returns uuid language sql stable as $$ select id from fx_line where k = p_k $$;
create function pg_temp.tag(p_loc uuid) returns text language sql stable as $$
  select coalesce((select tag from lbl where id = p_loc), '?')
$$;
-- Line ids in a text, by their keys.
create function pg_temp.keys(p_text text) returns text language plpgsql stable as $$
declare v text := p_text; r record;
begin
  for r in select k, id from fx_line loop
    v := replace(v, r.id::text, r.k);
  end loop;
  return v;
end $$;
-- One item: holdings, on hand, its movements with their draws, and the holds
-- still active ('held own/others').
create function pg_temp.state(p_item uuid) returns text language sql stable as $$
  select coalesce((select string_agg(pg_temp.tag(s.location_id) || '=' || trim_scale(s.quantity)::text, ',' order by pg_temp.tag(s.location_id) collate "C")
                     from public.item_stock_levels s where s.item_id = p_item), '')
         || ' qoh=' || (select trim_scale(quantity_on_hand)::text from public.inventory_items where id = p_item)
         || ' [' || coalesce((
              select string_agg(m.movement_type || ':' || trim_scale(m.quantity_change)::text
                                || coalesce(':' || (select string_agg(pg_temp.tag(h.location_id) || ':' || trim_scale(h.quantity)::text, ',' order by h.ord)
                                                      from unnest((m.draw).holdings) with ordinality as h(location_id, quantity, step, location_kind, location_warehouse_id, actor_scope, ord)), ''),
                                ' ' order by m.movement_type collate "C", m.quantity_change)
                from public.stock_movements m where m.item_id = p_item), '') || ']'
         || ' others=' || coalesce((select trim_scale(sum(r.quantity))::text from public.stock_reservations r
                                     where r.item_id = p_item and r.released_at is null
                                       and r.order_request_id = (select id from fx_order where k = 'oth')), '0')
$$;
-- An order: status, its lines' picked quantities smallest first (which of two
-- lines of one item the loop reads first is not fixed, so the shares are
-- shown as a set), their total, and its own active holds.
create function pg_temp.ostate(p_k text) returns text language sql stable as $$
  select 'order ' || o.status
         || ' picked=' || coalesce((select string_agg(coalesce(trim_scale(l.quantity_picked)::text, '-'), ',' order by l.quantity_picked nulls first)
                                      from public.order_request_lines l where l.order_request_id = o.id), '')
         || ' total=' || coalesce((select trim_scale(sum(l.quantity_picked))::text from public.order_request_lines l where l.order_request_id = o.id), '0')
         || ' held=' || coalesce((select trim_scale(sum(r.quantity))::text from public.stock_reservations r
                                   where r.order_request_id = o.id and r.released_at is null), '0')
    from public.order_requests o where o.id = (select id from fx_order where k = p_k)
$$;
-- The lines of an order by key with what each picked: 'k01:1,...'.
create function pg_temp.lines(p_k text) returns text language sql stable as $$
  select string_agg(f.k || ':' || coalesce(trim_scale(l.quantity_picked)::text, '-'), ',' order by f.k)
    from public.order_request_lines l join fx_line f on f.id = l.id
   where l.order_request_id = (select id from fx_order where k = p_k)
$$;
-- One statement as `authenticated` with p_sub's claims: 'no error' or
-- 'SQLSTATE:message[:detail]'.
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
-- A body minus its same-item lines, with the loop's 'for update of ii' put
-- back (P1 proves this is 0496's body).
create function pg_temp.back(p_src text) returns text language sql immutable as $$
  select replace(regexp_replace(p_src, '\n[^\n]*-- same-item[^\n]*', '', 'g'),
                 E'\n    order by l.item_id\n  loop', E'\n    order by l.item_id\n    for update of ii\n  loop')
$$;
-- Runs p_sql under the live bodies ('0497') or under 0496's (both pick
-- functions put back), and returns its outcome and the state after it:
-- 'i:<item>' an item, 'o:<order>' an order, 'l:<order>' its lines by key.
-- ALWAYS rolled back: every run starts from the same fixture.
create function pg_temp.run(p_body text, p_sql text, p_show text[])
returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_body = '0496' then
      execute pg_temp.back(pg_get_functiondef('public.complete_picking(uuid)'::regprocedure));
      execute pg_temp.back(pg_get_functiondef('public.complete_picking_with_racks(uuid,jsonb)'::regprocedure));
      if (select string_agg(md5(prosrc), ',' order by proname) from pg_proc
           where oid in ('public.complete_picking(uuid)'::regprocedure, 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure))
         is distinct from '52486d2d1661a8667ab3153c8b4e914a,530df9bd601dc8a3eecd58a1366f3a0d' then
        raise exception 'the 0496 bodies were not put back';
      end if;
    elsif p_body <> '0497' then
      raise exception 'body %?', p_body;
    end if;
    v := pg_temp.keys(pg_temp.err_as('c0497000-0000-0000-0000-000000000002'::uuid, p_sql));
    v := v || ' => ' || (select string_agg(case when s like 'o:%' then pg_temp.ostate(substr(s, 3))
                                                when s like 'l:%' then pg_temp.lines(substr(s, 3))
                                                when s like 'r:%' then 'rental holds ' || coalesce((select trim_scale(sum(r.quantity))::text from public.stock_reservations r
                                                                                                     where r.item_id = pg_temp.iid(substr(s, 3)) and r.rental_id is not null and r.released_at is null), '0')
                                                else substr(s, 3) || ' ' || pg_temp.state(pg_temp.iid(substr(s, 3))) end, ' ; ' order by ord)
                           from unnest(p_show) with ordinality as t(s, ord));
    raise exception using errcode = 'ZX497';
  exception when sqlstate 'ZX497' then
    null;
  end;
  return v;
end $$;
-- The same call under both, as 'SAME <outcome>' or '0497 <a> || 0496 <b>'.
create function pg_temp.both(p_sql text, p_show text[]) returns text language plpgsql as $$
declare a text; b text;
begin
  a := pg_temp.run('0497', p_sql, p_show);
  b := pg_temp.run('0496', p_sql, p_show);
  return case when a = b then 'SAME ' || a else '0497 ' || a || ' || 0496 ' || b end;
end $$;
create function pg_temp.pick(p_k text) returns text language sql stable as $$
  select format('select public.complete_picking(%L)', pg_temp.oid(p_k))
$$;
create function pg_temp.racks(p_k text, p_racks jsonb) returns text language sql stable as $$
  select format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid(p_k), p_racks)
$$;

-- ══ P. Text proofs ════════════════════════════════════════════════════════
create function pg_temp.strip(p_src text, p_tag text) returns text language sql immutable as $$
  select regexp_replace(p_src, '\n[^\n]*-- ' || p_tag || '[^\n]*', '', 'g')
$$;
select is(
  (select md5(pg_temp.back(c.prosrc)) || '|' || md5(pg_temp.back(w.prosrc)) || '|'
          || md5(pg_temp.strip(pg_temp.back(c.prosrc), 'pick-local')) || '|' || md5(pg_temp.strip(pg_temp.back(w.prosrc), 'pick-local'))
     from pg_proc c, pg_proc w
    where c.oid = 'public.complete_picking(uuid)'::regprocedure
      and w.oid = 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure),
  '52486d2d1661a8667ab3153c8b4e914a|530df9bd601dc8a3eecd58a1366f3a0d|b8f1ef1fb01efa5c04c916c178129541|21c1c86c683bf16f99be25ed8953b50a',
  'P1: each body minus its same-item lines, with the loop''s for update of ii put back, IS 0496''s; minus 0496''s pick-local lines too, the 0365 and 0495 bodies');
select is(
  (select (pg_temp.strip(w.prosrc, 'pick-rack') = c.prosrc)::text
     from pg_proc c, pg_proc w
    where c.oid = 'public.complete_picking(uuid)'::regprocedure
      and w.oid = 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure),
  'true',
  'P2: complete_picking_with_racks minus its pick-rack lines is complete_picking''s new body exactly (the same lines at the same places)');
select is(
  (select string_agg(p.proname || '=' || (select count(*) from regexp_matches(p.prosrc, '\n[^\n]*-- same-item', 'g'))::text
                     || '/' || (select count(*) from regexp_matches(p.prosrc, 'for update of ii', 'g'))::text
                     || '/' || (select count(*) from regexp_matches(p.prosrc, 'order by ii\.id for update;  -- same-item', 'g'))::text
                     || '/' || (select count(*) from regexp_matches(p.prosrc, 'v_line\.on_hand', 'g'))::text, ',' order by p.proname)
     from pg_proc p
    where p.oid in ('public.complete_picking(uuid)'::regprocedure, 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure)),
  'complete_picking=12/0/1/1,complete_picking_with_racks=12/0/1/1',
  'P3: twelve tagged lines in each (the lock, the line id order and the re-read, each with its note); the loop locks nothing; one lock before it; on_hand from the loop is still read once and then replaced');
select is(
  (select string_agg(md5(prosrc), ',' order by proname) from pg_proc
    where oid in ('public.complete_picking(uuid)'::regprocedure, 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure)),
  '9d9eb27f250340a129eb121ae13b1c2a,7ae7dcb184f062e4cc5606ab09fcaf4b',
  'P4: the two bodies are this file''s');

-- ══ A. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '') || '|'
                     || pg_get_userbyid(p.proowner) || '|' || has_function_privilege('authenticated', p.oid, 'execute')
                     || '|' || has_function_privilege('anon', p.oid, 'execute')
                     || '|' || has_function_privilege('service_role', p.oid, 'execute'),
                     E'\n' order by p.oid::regprocedure::text collate "C")
     from pg_proc p
    where p.oid in ('public.complete_picking(uuid)'::regprocedure, 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure)),
  'complete_picking(uuid)|true|{"search_path=public, extensions"}|postgres|true|false|true' || E'\n' ||
  'complete_picking_with_racks(uuid,jsonb)|true|{"search_path=public, extensions"}|postgres|true|false|true',
  'A1: both keep SECURITY DEFINER, search_path, owner and EXECUTE (authenticated and service_role, never anon)');
select is(
  (select md5(coalesce(obj_description('public.complete_picking(uuid)'::regprocedure, 'pg_proc'), '')))
  || '|' || (select (d like '0495: %' and d like '% Since 0496 (lines tagged -- pick-local%' and d like '% Since 0497 (lines tagged -- same-item%')::text
               from coalesce(obj_description('public.complete_picking_with_racks(uuid,jsonb)'::regprocedure, 'pg_proc'), '') d),
  '0ce6e221c2dd6e0550c3977b1d1275de|true',
  'A2: complete_picking''s comment is unchanged; complete_picking_with_racks'' keeps its 0495 and 0496 text and names 0497');

-- ══ S. Same item ══════════════════════════════════════════════════════════
select is(
  pg_temp.run('0497', pg_temp.pick('ex'), array['i:ex', 'o:ex', 'l:ex']),
  'no error => ex A=2,B=4 qoh=6 [transfer:-3:A:-3 transfer:-1:A:-1] others=6 ; order picking_complete picked=1,3 total=4 held=0 ; ex1:3,ex2:1',
  'S1: on hand 10, another order holds 6, this order 4, one-click lines 3 and 3: line 1 (read first, by line id) takes 3, line 2 takes 1, and 2 stay owed (backordered); on hand ends 6, the other order''s 6 are still held and still there, this order''s hold is released');
select is(
  pg_temp.run('0496', pg_temp.pick('ex'), array['i:ex', 'o:ex']),
  'no error => ex A=0,B=4 qoh=4 [transfer:-3:A:-3 transfer:-3:A:-3] others=6 ; order picking_complete picked=3,3 total=6 held=0',
  'S1b: the same pick under 0496: both lines took 3, so on hand ended 4 under the other order''s 6');
select is(
  pg_temp.both(pg_temp.pick('tw'), array['i:tw', 'o:tw']),
  'SAME no error => tw A=2,B=4 qoh=6 [transfer:-2:A:-2 transfer:-2:A:-2] others=6 ; order picking_complete picked=2,2 total=4 held=0',
  'S2: lines 2 and 2 with 4 to spare: each takes 2, the same as under 0496');
select is(
  pg_temp.run('0497', pg_temp.pick('th'), array['i:th', 'o:th']),
  'no error => th A=5 qoh=5 [transfer:-2:A:-2 transfer:-2:A:-2 transfer:-1:A:-1] others=5 ; order picking_complete picked=1,2,2 total=5 held=0',
  'S3: three lines of 2, on hand 10, another order holds 5: the lines read first take 2 and 2, the last 1, and 1 stays owed; the other order''s 5 are untouched');
select is(
  pg_temp.run('0496', pg_temp.pick('th'), array['i:th', 'o:th']),
  'no error => th A=4 qoh=4 [transfer:-2:A:-2 transfer:-2:A:-2 transfer:-2:A:-2] others=5 ; order picking_complete picked=2,2,2 total=6 held=0',
  'S3b: under 0496 the three took 6, one of the other order''s 5');
select is(
  pg_temp.run('0497', pg_temp.racks('rk', format('[{"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 3}]}, {"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 1}]}]',
                                                   pg_temp.lid('rk1'), :rA, pg_temp.lid('rk2'), :rB)::jsonb), array['i:rk', 'o:rk']),
  'no error => rk A=3,B=3 qoh=6 [transfer:-3:A:-3 transfer:-1:B:-1] others=6 ; order picking_complete picked=1,3 total=4 held=0',
  'S4: with racks chosen, one-click: line 1 (read first) takes its 3 from RC-A, line 2 its 1 from RC-B, exactly as chosen; on hand 6, the other order''s 6 held');
select is(
  pg_temp.run('0496', pg_temp.racks('rk', format('[{"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 3}]}, {"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 1}]}]',
                                                   pg_temp.lid('rk1'), :rA, pg_temp.lid('rk2'), :rB)::jsonb), array['i:rk', 'o:rk']),
  'P0001:pick_racks_sum_mismatch:{"chosen": 1, "line_id": "rk2", "picking": 3} => rk A=6,B=4 qoh=10 [] others=6 ; order picking_in_progress picked=-,- total=0 held=4',
  'S4b: under 0496 the second line''s batch was 3, so its rack choice of 1 was refused and nothing moved');
select is(
  pg_temp.run('0497', pg_temp.racks('rk', format('[{"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 1}]}]',
                                                   pg_temp.lid('rk2'), :rB)::jsonb), array['i:rk', 'o:rk']),
  'no error => rk A=3,B=3 qoh=6 [transfer:-3:A:-3 transfer:-1:B:-1] others=6 ; order picking_complete picked=1,3 total=4 held=0',
  'S4c: a rack chosen for line 2 only: line 1 takes 3 in the usual order (RC-A), line 2 its 1 from RC-B');
select is(
  pg_temp.run('0497', pg_temp.racks('rk', format('[{"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 3}]}, {"line_id": "%s", "racks": [{"location_id": "%s", "quantity": 3}]}]',
                                                   pg_temp.lid('rk1'), :rA, pg_temp.lid('rk2'), :rB)::jsonb), array['i:rk', 'o:rk']),
  'P0001:pick_racks_sum_mismatch:{"chosen": 3, "line_id": "rk2", "picking": 1} => rk A=6,B=4 qoh=10 [] others=6 ; order picking_in_progress picked=-,- total=0 held=4',
  'S4e: racks of 3 and 3 on the two one-click lines while other orders'' holds leave 4: line 2''s batch is 1, so its choice of 3 is refused P0001 pick_racks_sum_mismatch (line 2, chosen 3, picking 1) and line 1''s draw is rolled back with it: nothing moves');
select is(
  pg_temp.run('0497', pg_temp.racks('rk', null), array['i:rk', 'o:rk']) || ' ; '
  || pg_temp.run('0497', pg_temp.racks('rk', '[]'::jsonb), array['i:rk', 'o:rk']),
  pg_temp.run('0497', pg_temp.pick('rk'), array['i:rk', 'o:rk']) || ' ; '
  || pg_temp.run('0497', pg_temp.pick('rk'), array['i:rk', 'o:rk']),
  'S4d: complete_picking_with_racks with NULL and with [] picks the two lines exactly as complete_picking does');
select is(
  pg_temp.both(pg_temp.pick('par'), array['i:p1', 'i:p2', 'i:p3', 'o:par']),
  'SAME no error => p1 A=2 qoh=2 [transfer:-3:A:-3] others=2 ; p2 A=1,ORG=0 qoh=1 [transfer:-2:ORG:-2] others=0 ; p3 B=0 qoh=0 [transfer:-4:B:-4] others=0 ; order picking_complete picked=2,3,4 total=9 held=0',
  'S5a: each item on one line, one-click: a line short for other orders'' holds picks 3 of 4, an organization-level rack is drawn first, a full line takes all; the same as under 0496');
select is(
  pg_temp.both(pg_temp.pick('pas'), array['i:q1', 'i:q2', 'o:pas']),
  'SAME no error => q1 A=3 qoh=3 [transfer:-2:A:-2] others=0 ; q2 B=0 qoh=0 [transfer:-3:B:-3] others=3 ; order picking_complete picked=2,3 total=5 held=0',
  'S5b: saved quantities, each item on one line: taken as saved (other orders'' holds are not counted against an entered quantity), the same as under 0496');
select is(
  pg_temp.both(pg_temp.pick('pst'), array['i:st', 'o:pst']),
  format('SAME P0001:pick_short_in_warehouse:%s => st A=1,STG=3 qoh=4 [] others=0 ; order picking_in_progress picked=- total=0 held=3',
         jsonb_build_object('item_id', pg_temp.iid('st'), 'available', 1, 'picking', 3, 'staging', 3)),
  'S5c: one-click with the stock waiting in Staging: refused, nothing moves, the same as under 0496');
select is(
  pg_temp.both(pg_temp.pick('p11'), array['l:p11', 'o:p11']),
  'SAME no error => u01:1,u02:1,u03:1,u04:1,u05:1,u06:1,u07:1,u08:1,u09:1,u10:1,u11:1 ; order picking_complete picked=1,1,1,1,1,1,1,1,1,1,1 total=11 held=0',
  'S5d: eleven lines of eleven items: every line picked, the same as under 0496');
select is(
  pg_temp.both(pg_temp.pick('ty1'), array['i:ty', 'o:ty1']),
  'SAME no error => ty A=4 qoh=4 [transfer:-3:A:-3 transfer:-3:A:-3] others=6 ; order picking_complete picked=3,3 total=6 held=0',
  'S6: entered 3 and 3 on two lines of one item, another order holds 6: both are taken as entered (the existing rule: an entered quantity is trusted and never capped by holds), the same as under 0496');
select is(
  pg_temp.run('0497', pg_temp.pick('ty2'), array['i:tz', 'o:ty2']),
  format('P0001:pick_short_in_warehouse:%s => tz A=10,ARCH=5 qoh=15 [] others=0 ; order picking_in_progress picked=3,8 total=11 held=11',
         jsonb_build_object('item_id', pg_temp.iid('tz'), 'available', 7, 'picking', 8, 'staging', 0)),
  'S6b: entered 3 and 8, on hand 15 of which 10 here and 5 on an archived rack: after line 1''s 3, line 2 asks 8 of the 7 left here, so the whole pick is refused pick_short_in_warehouse (the 0496 rule) and nothing moves');
select is(
  regexp_replace(pg_temp.run('0496', pg_temp.pick('ty2'), array['i:tz', 'o:ty2']), ':\{[^}]*\}', ''),
  regexp_replace(pg_temp.run('0497', pg_temp.pick('ty2'), array['i:tz', 'o:ty2']), ':\{[^}]*\}', ''),
  'S6b2: under 0496 the same pick is refused the same way and nothing moves (its numbers name whichever line it read second)');
select is(
  pg_temp.both(pg_temp.pick('ty3'), array['i:tq', 'o:ty3']),
  'SAME P0001:insufficient_stock => tq A=10 qoh=10 [] others=0 ; order picking_in_progress picked=3,8 total=11 held=10',
  'S6c: entered 3 and 8 with on hand 10: after the first line''s 3, the second asks 8 of the 7 left on hand, so adjust_stock refuses insufficient_stock (its rule: never below zero) and nothing moves, the same as under 0496');
select is(
  pg_temp.run('0497', pg_temp.pick('sk1'), array['l:sk1', 'i:s10']),
  'no error => k01:1,k02:1,k03:1,k04:1,k05:1,k06:1,k07:1,k08:1,k09:1,k10:1,k11:1 ; s10 A=3 qoh=3 [transfer:-1:A:-1 transfer:-1:A:-1] others=0',
  'S7: eleven entered lines, the tenth and eleventh one item: both are drawn');
select is(
  pg_temp.run('0496', pg_temp.pick('sk1'), array['l:sk1', 'i:s10']),
  'no error => k01:1,k02:1,k03:1,k04:1,k05:1,k06:1,k07:1,k08:1,k09:1,k10:1,k11:1 ; s10 A=4 qoh=4 [transfer:-1:A:-1] others=0',
  'S7b: under 0496 the eleventh line was skipped: it still says 1 picked, but only one unit was drawn');
select is(
  pg_temp.run('0497', pg_temp.pick('sk2'), array['o:sk2', 'i:s10']),
  'no error => order picking_complete picked=1,1,1,1,1,1,1,1,1,1,1 total=11 held=0 ; s10 A=3 qoh=3 [transfer:-1:A:-1 transfer:-1:A:-1] others=0',
  'S7c: the same lines one-click: every line picked');
select is(
  pg_temp.run('0496', pg_temp.pick('sk2'), array['o:sk2', 'i:s10']),
  'no error => order picking_complete picked=-,1,1,1,1,1,1,1,1,1,1 total=10 held=0 ; s10 A=4 qoh=4 [transfer:-1:A:-1] others=0',
  'S7d: under 0496 the second of s10''s lines the loop read was left unpicked (which of the two is not fixed) and the order completed');

select is(
  pg_temp.run('0497', pg_temp.pick('sk3'), array['l:sk3', 'o:sk3', 'i:w10']),
  'no error => m01:2,m02:2,m03:2,m04:2,m05:2,m06:2,m07:2,m08:2,m09:2,m10:2,m11:1 ; order picking_complete picked=1,2,2,2,2,2,2,2,2,2,2 total=21 held=0 ; w10 A=2 qoh=2 [transfer:-2:A:-2 transfer:-1:A:-1] others=2',
  'S8: one-click, eleven lines, w10 on the tenth and eleventh, other orders holding 2 of its 5: the tenth line takes 2, the eleventh the 1 left free, and 1 stays owed; the other orders'' 2 are still there');
select is(
  pg_temp.run('0496', pg_temp.pick('sk3'), array['o:sk3', 'i:w10']),
  'no error => order picking_complete picked=-,2,2,2,2,2,2,2,2,2,2 total=20 held=0 ; w10 A=3 qoh=3 [transfer:-2:A:-2] others=2',
  'S8b: under 0496 the second w10 line was skipped (left unpicked, its hold released) and the order completed');
select is(
  pg_temp.run('0497', pg_temp.pick('rnt'), array['i:rn', 'r:rn', 'o:rnt', 'l:rnt']),
  'no error => rn A=1 qoh=1 [transfer:-2:A:-2 transfer:-1:A:-1] others=0 ; rental holds 1 ; order picking_complete picked=1,2 total=3 held=0 ; rn1:2,rn2:1',
  'S9: on hand 4, a rental out with a borrower holds 1 (a hold with no order), one-click lines 2 and 2: line 1 takes 2, line 2 the 1 left, and the rental''s unit stays (0365''s IS DISTINCT FROM counts it)');
select is(
  pg_temp.run('0496', pg_temp.pick('rnt'), array['i:rn', 'r:rn', 'o:rnt']),
  'no error => rn A=0 qoh=0 [transfer:-2:A:-2 transfer:-2:A:-2] others=0 ; rental holds 1 ; order picking_complete picked=2,2 total=4 held=0',
  'S9b: under 0496 the second line took the rental''s unit too: on hand 0 under a rental hold of 1');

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
  'members 1; orders whose items are each on one line 5 (rows 17); first lines of the others in 11 orders (rows 41); errors 0: the same',
  'X1: (0498) orders whose items are each on one line, and each item''s first line in the others, answer byte-identically under 0496''s pick_rack_options');

select * from finish();
rollback;
