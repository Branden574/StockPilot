-- supabase/tests/0498_pick_same_item_racks.test.sql
-- pgTAP proof for migration 0498: the racks a pick suggests for two lines of
-- one item, and the refusal when two lines together ask more of one rack than
-- it held.
--
-- P. Text proofs: pick_rack_options minus its '-- item-walk' lines, its two
--    reads of walked read as drawable, IS 0496's body (2e35b2fc);
--    _pick_racks_flag minus its '-- item-walk' lines IS 0495's (019190f9);
--    the whole bodies and the tagged line counts.
-- A. Posture: SECURITY DEFINER / INVOKER, volatility, search_path, owner and
--    EXECUTE unchanged; each comment is the one before plus a 0498 sentence.
-- R. The phone walk's finding (R1 step 8), under the live bodies and under
--    0497's state (0496's pick_rack_options and 0495's _pick_racks_flag put
--    back inside a rolled-back subtransaction):
--    R1 an item on lines of 2 and 1, its first rack holding 1: the second line
--       is no longer offered that rack (0497: suggested for both lines);
--    R2 every line's suggestion sent as its racks: the pick completes (0497:
--       refused pick_rack_not_holding, nothing moved);
--    R3 0497's suggestion sent anyway: pick_rack_short, nothing left on the
--       rack for the second line (0497: pick_rack_not_holding);
--    R4 the same with decimals (lines of 1.25 and 1, racks of 1.5 and 2.25).
-- W. The walk: three lines with an organization-level (unlisted) place first;
--    a line the earlier line leaves nothing for; a fulfilled line (owing 0) in
--    front; left alone, the pick takes from each place what each line was
--    shown (the pick is the same under both).
-- L. Hidden stock: each later line's numbers are the differences of what
--    single-line orders owing what comes before it, and that plus its own,
--    are shown; an item's lines' takes add up to one line owing their total.
-- M. Two lines choosing one rack (complete_picking_with_racks): 1 and 1 from a
--    rack holding 2 completes (both); 2 and 2 from 2 is refused pick_rack_short
--    with nothing left for the second line (0497: not_holding); 1+1 and 2
--    from 2 is pick_rack_short with the 1 left (both, 0495's rule); an
--    automatic first line that empties the rack the second chose:
--    pick_rack_short (0497: not_holding); a place no earlier line touched: as
--    before (not_holding; short with its own numbers); an automatic first
--    line and a rack it left: completes.
-- S. Side by side: every order of this file whose items are each on one
--    line, and every item's first line in the others, answer byte-identically
--    under the live body and 0496's (the same check is in the 0495, 0496 and
--    0497 tests, over their fixtures).
--
-- Roles: fixtures as the test superuser; calls as `authenticated` with
-- request.jwt.claim.sub. begin/rollback: nothing leaks. Namespace c0498000.
-- Made-up data only.

begin;

select plan(23);

\set org  '\'c0498000-0000-0000-0000-000000000001\''
\set mgr  '\'c0498000-0000-0000-0000-000000000002\''
\set wh   '\'c0498000-0000-0000-0000-000000000010\''
\set rO   '\'c0498000-0000-0000-0000-000000000020\''
\set rA   '\'c0498000-0000-0000-0000-000000000021\''
\set rB   '\'c0498000-0000-0000-0000-000000000022\''
\set rC   '\'c0498000-0000-0000-0000-000000000023\''
\set rE   '\'c0498000-0000-0000-0000-000000000024\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr, 'mgr-0498@test.local', '{}'::jsonb) on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:org, 'Rack Walk Org 0498', 'rack-walk-0498') on conflict (id) do nothing;
update public.organization_modules set enabled = true where organization_id = :org and module_id = 'orders';
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org, :mgr, 'manager', now()) on conflict do nothing;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:wh, :org, 'RW One', 'WH-RW-0498', 'active') on conflict (id) do nothing;
insert into public.locations (id, organization_id, warehouse_id, name, type, kind, created_at, deleted_at) values
  (:rO, :org, null, 'RW-ORG', 'shelf', 'rack', '2019-01-01', null),
  (:rA, :org, :wh,  'RW-A',   'shelf', 'rack', '2020-01-01', null),
  (:rB, :org, :wh,  'RW-B',   'shelf', 'rack', '2020-01-02', null),
  (:rC, :org, :wh,  'RW-C',   'shelf', 'rack', '2020-01-03', null),
  (:rE, :org, :wh,  'RW-E',   'shelf', 'rack', '2020-01-04', null)
  on conflict (id) do nothing;
select public.ensure_warehouse_placement_locations(:wh);

create temp table lbl (id uuid primary key, tag text not null);
grant select on lbl to authenticated;
insert into lbl values (:rO, 'ORG'), (:rA, 'A'), (:rB, 'B'), (:rC, 'C'), (:rE, 'E');
insert into lbl select id, 'STG' from public.locations where warehouse_id = :wh and kind = 'staging' and deleted_at is null;
insert into lbl select id, 'U' from public.locations where warehouse_id = :wh and kind = 'unplaced' and deleted_at is null;
select id as "stg" from lbl where tag = 'STG' \gset
select id as "unp" from lbl where tag = 'U' \gset

create temp table fx_item (k text primary key, id uuid not null);
grant select on fx_item to authenticated;
insert into fx_item (k, id) values
  ('f1', 'c0498000-0000-0000-0000-0000000001a1'),  -- R1-R3: the walk's finding
  ('dc', 'c0498000-0000-0000-0000-0000000001a2'),  -- R4: decimals
  ('wk', 'c0498000-0000-0000-0000-0000000001a3'),  -- W1, W4, L: three lines, an organization-level place first
  ('ex', 'c0498000-0000-0000-0000-0000000001a4'),  -- W2: nothing left for the second line
  ('fz', 'c0498000-0000-0000-0000-0000000001a5'),  -- W3: a fulfilled first line
  ('mc', 'c0498000-0000-0000-0000-0000000001a6'),  -- M1
  ('md', 'c0498000-0000-0000-0000-0000000001a7'),  -- M2-M6
  ('sg', 'c0498000-0000-0000-0000-0000000001a8');  -- S1: an order of single lines, Unplaced and Staging too
create temp table fx_hold (k text not null, loc uuid not null, q numeric not null);
insert into fx_hold (k, loc, q) values
  ('f1', :rA, 1), ('f1', :rB, 5),
  ('dc', :rA, 1.5), ('dc', :rB, 2.25),
  ('wk', :rO, 3), ('wk', :rA, 2), ('wk', :rB, 4),
  ('ex', :rA, 2),
  ('fz', :rA, 1), ('fz', :rB, 1),
  ('mc', :rA, 2), ('mc', :rB, 5),
  ('md', :rA, 2), ('md', :rB, 5), ('md', :rC, 1),
  ('sg', :rO, 2), ('sg', :rA, 3), ('sg', :rB, 1), ('sg', :'unp', 2), ('sg', :'stg', 1);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type)
select f.id, :org, :wh, 'RW-' || upper(f.k), 'Rack walk ' || f.k,
       coalesce((select sum(h.q) from fx_hold h where h.k = f.k), 0), 'active', 'none'
  from fx_item f
on conflict (id) do nothing;
delete from public.item_stock_levels where item_id in (select id from fx_item);
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity)
select :org, f.id, h.loc, h.q from fx_hold h join fx_item f on f.k = h.k;

create temp table fx_order (k text primary key, id uuid not null, num int not null);
grant select on fx_order to authenticated;
insert into fx_order (k, id, num) values
  ('f1', 'c0498000-0000-0000-0000-0000000002a1', 9801),
  ('dc', 'c0498000-0000-0000-0000-0000000002a2', 9802),
  ('wk', 'c0498000-0000-0000-0000-0000000002a3', 9803),
  ('w2', 'c0498000-0000-0000-0000-0000000002a4', 9804),
  ('w4', 'c0498000-0000-0000-0000-0000000002a5', 9805),
  ('w7', 'c0498000-0000-0000-0000-0000000002a6', 9806),
  ('ex', 'c0498000-0000-0000-0000-0000000002a7', 9807),
  ('fz', 'c0498000-0000-0000-0000-0000000002a8', 9808),
  ('mc', 'c0498000-0000-0000-0000-0000000002a9', 9809),
  ('md', 'c0498000-0000-0000-0000-0000000002b1', 9810),
  ('sg', 'c0498000-0000-0000-0000-0000000002b2', 9811);
insert into public.order_requests (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type, order_number)
select o.id, :org, :wh, 'picking_in_progress', :mgr, 'internal', 'pickup', o.num from fx_order o
on conflict (id) do nothing;

-- Lines: within an order, the key order is the line id order (the pick's).
create temp table fx_line (k text primary key, id uuid not null, ord text not null, item text not null,
                           requested numeric not null, fulfilled numeric not null);
grant select on fx_line to authenticated;
insert into fx_line (k, id, ord, item, requested, fulfilled) values
  ('f1a', 'c0498000-0000-0000-0000-0000000003a1', 'f1', 'f1', 2,    0),
  ('f1b', 'c0498000-0000-0000-0000-0000000003a2', 'f1', 'f1', 1,    0),
  ('dc1', 'c0498000-0000-0000-0000-0000000003a3', 'dc', 'dc', 1.25, 0),
  ('dc2', 'c0498000-0000-0000-0000-0000000003a4', 'dc', 'dc', 1,    0),
  ('wk1', 'c0498000-0000-0000-0000-0000000003a5', 'wk', 'wk', 2,    0),
  ('wk2', 'c0498000-0000-0000-0000-0000000003a6', 'wk', 'wk', 2,    0),
  ('wk3', 'c0498000-0000-0000-0000-0000000003a7', 'wk', 'wk', 3,    0),
  ('w2',  'c0498000-0000-0000-0000-0000000003a8', 'w2', 'wk', 2,    0),
  ('w4',  'c0498000-0000-0000-0000-0000000003a9', 'w4', 'wk', 4,    0),
  ('w7',  'c0498000-0000-0000-0000-0000000003b1', 'w7', 'wk', 7,    0),
  ('ex1', 'c0498000-0000-0000-0000-0000000003b2', 'ex', 'ex', 2,    0),
  ('ex2', 'c0498000-0000-0000-0000-0000000003b3', 'ex', 'ex', 1,    0),
  ('fz1', 'c0498000-0000-0000-0000-0000000003b4', 'fz', 'fz', 2,    2),
  ('fz2', 'c0498000-0000-0000-0000-0000000003b5', 'fz', 'fz', 1,    0),
  ('mc1', 'c0498000-0000-0000-0000-0000000003b6', 'mc', 'mc', 1,    0),
  ('mc2', 'c0498000-0000-0000-0000-0000000003b7', 'mc', 'mc', 1,    0),
  ('md1', 'c0498000-0000-0000-0000-0000000003b8', 'md', 'md', 2,    0),
  ('md2', 'c0498000-0000-0000-0000-0000000003b9', 'md', 'md', 2,    0),
  ('sg1', 'c0498000-0000-0000-0000-0000000003c1', 'sg', 'sg', 6,    0),
  ('sg2', 'c0498000-0000-0000-0000-0000000003c2', 'sg', 'f1', 3,    0),
  ('sg3', 'c0498000-0000-0000-0000-0000000003c3', 'sg', 'dc', 2.5,  0);
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled, quantity_picked)
select l.id, o.id, i.id, l.requested, l.fulfilled, null
  from fx_line l join fx_order o on o.k = l.ord join fx_item i on i.k = l.item
on conflict (id) do nothing;

-- ── Helpers ──────────────────────────────────────────────────────────────
create function pg_temp.oid(p_k text) returns uuid language sql stable as $$ select id from fx_order where k = p_k $$;
create function pg_temp.iid(p_k text) returns uuid language sql stable as $$ select id from fx_item where k = p_k $$;
create function pg_temp.tag(p_loc uuid) returns text language sql stable as $$
  select coalesce((select tag from lbl where id = p_loc), '?')
$$;
-- Line and place ids in a text as their keys and tags, and back ("key" in JSON).
create function pg_temp.keys(p_text text) returns text language plpgsql stable as $$
declare v text := p_text; r record;
begin
  for r in select k, id from fx_line union all select tag, id from lbl loop
    v := replace(v, r.id::text, r.k);
  end loop;
  return v;
end $$;
create function pg_temp.ids(p_text text) returns text language plpgsql stable as $$
declare v text := p_text; r record;
begin
  for r in select k, id from fx_line union all select tag, id from lbl loop
    v := replace(v, '"' || r.k || '"', '"' || r.id::text || '"');
  end loop;
  return v;
end $$;
-- pick_rack_options for an order, as the manager, a line at a time in line id
-- order: 'key tag:quantity:list_order:suggested_take,...|suggested_for|unlisted_take',
-- or 'key <none>' for a line with no row.
create function pg_temp.opts(p_k text) returns text language plpgsql as $$
declare v_out text;
begin
  perform set_config('request.jwt.claim.sub', 'c0498000-0000-0000-0000-000000000002', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  select string_agg(f.k || ' ' || coalesce(o.rows, '<none>'), ' ; ' order by f.id)
    into v_out
    from fx_line f
    left join (select x.line_id,
                      string_agg(pg_temp.tag(x.location_id) || ':' || trim_scale(x.quantity) || ':' || x.list_order || ':' || trim_scale(x.suggested_take), ',' order by x.list_order)
                      || '|' || trim_scale(min(x.suggested_for)) || '|' || trim_scale(min(x.unlisted_take))
                      || case when count(distinct x.suggested_for) > 1 or count(distinct x.unlisted_take) > 1 then '|NOT ONE A LINE' else '' end as rows
                 from public.pick_rack_options(pg_temp.oid(p_k)) x
                group by x.line_id) o on o.line_id = f.id
   where f.ord = p_k;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  return v_out;
end $$;
-- One item: its holdings, and each of its movements as 'change:draws' in text order.
create function pg_temp.state(p_item uuid) returns text language sql stable as $$
  select coalesce((select string_agg(pg_temp.tag(s.location_id) || '=' || trim_scale(s.quantity)::text, ',' order by pg_temp.tag(s.location_id) collate "C")
                     from public.item_stock_levels s where s.item_id = p_item), '')
         || ' [' || coalesce((select string_agg(x.t, ' ' order by x.t collate "C") from (
              select trim_scale(m.quantity_change)::text
                     || coalesce(':' || (select string_agg(pg_temp.tag(h.location_id) || trim_scale(h.quantity)::text, ',' order by h.ord)
                                           from unnest((m.draw).holdings) with ordinality as h(location_id, quantity, step, location_kind, location_warehouse_id, actor_scope, ord)), '') as t
                from public.stock_movements m where m.item_id = p_item) x), '') || ']'
$$;
-- An order: its status and each line's picked quantity.
create function pg_temp.ostate(p_k text) returns text language sql stable as $$
  select 'order ' || o.status || ' ' || coalesce((select string_agg(f.k || ':' || coalesce(trim_scale(l.quantity_picked)::text, '-'), ',' order by f.id)
                                                    from public.order_request_lines l join fx_line f on f.id = l.id
                                                   where l.order_request_id = o.id), '')
    from public.order_requests o where o.id = pg_temp.oid(p_k)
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
-- p_sql as the manager, then the order and its item: 'outcome => order ... ; item ...'.
-- Two statements: the state is read after the call (a later snapshot).
create function pg_temp.act(p_k text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  v := pg_temp.keys(pg_temp.err_as('c0498000-0000-0000-0000-000000000002'::uuid, p_sql));
  return v || ' => ' || pg_temp.ostate(p_k) || ' ; ' || pg_temp.state((select i.id from fx_line l join fx_item i on i.k = l.item where l.ord = p_k limit 1));
end $$;
-- complete_picking_with_racks for an order with racks by key and tag.
create function pg_temp.racks(p_k text, p_json text) returns text language sql stable as $$
  select format('select public.complete_picking_with_racks(%L, %L::jsonb)', pg_temp.oid(p_k), pg_temp.ids(p_json))
$$;
-- complete_picking_with_racks for an order with each line's suggestion
-- (pick_rack_options' suggested takes) as its racks, as the pick screen
-- sends it when the picker takes the suggested racks.
create function pg_temp.suggested(p_k text) returns text language sql stable as $$
  select format($f$select public.complete_picking_with_racks(%1$L, (
    select jsonb_agg(jsonb_build_object('line_id', x.line_id, 'racks', x.racks) order by x.line_id)
      from (select o.line_id, jsonb_agg(jsonb_build_object('location_id', o.location_id, 'quantity', o.suggested_take) order by o.list_order) as racks
              from public.pick_rack_options(%1$L) o
             where o.suggested_take > 0
             group by o.line_id) x))$f$, pg_temp.oid(p_k))
$$;
create function pg_temp.strip(p_src text, p_tag text) returns text language sql immutable as $$
  select regexp_replace(p_src, '\n[^\n]*-- ' || p_tag || '[^\n]*', '', 'g')
$$;
-- 0497's state: both bodies minus their item-walk lines (P1: 0496's and 0495's).
create function pg_temp.put_back() returns void language plpgsql as $$
begin
  execute replace(pg_temp.strip(pg_get_functiondef('public.pick_rack_options(uuid)'::regprocedure), 'item-walk'), 'from walked d', 'from drawable d');
  execute pg_temp.strip(pg_get_functiondef('public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)'::regprocedure), 'item-walk');
  if (select string_agg(md5(prosrc), ',' order by proname) from pg_proc
       where oid in ('public.pick_rack_options(uuid)'::regprocedure, 'public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)'::regprocedure))
     is distinct from '019190f96bc2612f830e0fc9986a152b,2e35b2fcf092a9709e7454e9e5a5a411' then
    raise exception 'the 0497 state was not put back';
  end if;
end $$;
-- p_sql (one text value) under the live bodies ('0498') or under 0497's state.
-- ALWAYS rolled back: every run starts from the same fixture.
create function pg_temp.under(p_body text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_body = '0497' then
      perform pg_temp.put_back();
    elsif p_body <> '0498' then
      raise exception 'body %?', p_body;
    end if;
    execute p_sql into v;
    raise exception using errcode = 'ZX498';
  exception when sqlstate 'ZX498' then
    null;
  end;
  return v;
end $$;
create function pg_temp.both(p_sql text) returns text language plpgsql as $$
declare a text; b text;
begin
  a := pg_temp.under('0498', p_sql);
  b := pg_temp.under('0497', p_sql);
  return case when a = b then 'SAME ' || a else '0498 ' || a || ' || 0497 ' || b end;
end $$;
create function pg_temp.both_act(p_k text, p_sql text) returns text language sql as $$
  select pg_temp.both(format('select pg_temp.act(%L, %L)', p_k, p_sql))
$$;

-- 0498 side by side (the same two helpers are in the 0495, 0496 and 0497
-- tests): for every order of p_org, as every member, pick_rack_options' rows
-- as text (numeric scale included), under the live body and under 0496's
-- (0498's item-walk lines taken out, put back inside a rolled-back
-- subtransaction). Orders whose items are each on one line: every row. Other
-- orders: the rows of each item's first line (lowest id). An answer with no
-- row, or an error, counts as one entry.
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

-- ══ P. Text proofs ════════════════════════════════════════════════════════
select is(
  (select md5(replace(pg_temp.strip(o.prosrc, 'item-walk'), 'from walked d', 'from drawable d')) || '|' || md5(pg_temp.strip(f.prosrc, 'item-walk'))
     from pg_proc o, pg_proc f
    where o.oid = 'public.pick_rack_options(uuid)'::regprocedure
      and f.oid = 'public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)'::regprocedure),
  '2e35b2fcf092a9709e7454e9e5a5a411|019190f96bc2612f830e0fc9986a152b',
  'P1: pick_rack_options minus its item-walk lines, its two reads of walked read as drawable, IS 0496''s body; _pick_racks_flag minus its item-walk lines IS 0495''s');
select is(
  (select string_agg(p.proname || '=' || md5(p.prosrc)
                     || '/' || (select count(*) from regexp_split_to_table(p.prosrc, E'\n') x where x like '%-- item-walk%')
                     || '/' || (select count(*) from regexp_split_to_table(p.prosrc, E'\n') x where x like '%walked%' and x not like '%-- item-walk%'),
                     ',' order by p.proname)
     from pg_proc p
    where p.oid in ('public.pick_rack_options(uuid)'::regprocedure, 'public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)'::regprocedure)),
  '_pick_racks_flag=caa5d39f4abcf5cbf4f53c5171aa4efd/20/0,pick_rack_options=37584d30ba6a949c374d8a89677a80e8/31/2',
  'P2: the whole bodies; 20 tagged lines in _pick_racks_flag and 31 in pick_rack_options, whose only untagged lines naming walked are its two reads');

-- ══ A. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || p.provolatile::text || '|' || coalesce(p.proconfig::text, '')
                     || '|' || pg_get_userbyid(p.proowner) || '|' || has_function_privilege('anon', p.oid, 'execute')
                     || '/' || has_function_privilege('authenticated', p.oid, 'execute') || '/' || has_function_privilege('service_role', p.oid, 'execute'),
                     E'\n' order by p.proname)
     from pg_proc p
    where p.oid in ('public.pick_rack_options(uuid)'::regprocedure, 'public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)'::regprocedure)),
  '_pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)|false|v|{search_path=public}|postgres|false/false/false' || E'\n' ||
  'pick_rack_options(uuid)|true|s|{"search_path=public, pg_temp"}|postgres|false/true/true',
  'A1: SECURITY DEFINER / INVOKER, volatility, search_path, owner and EXECUTE as before (no API role may run _pick_racks_flag)');
select is(
  (select string_agg(p.proname || '=' || md5(regexp_replace(d, ' Since 0498.*$', '')) || '/' || (d ~ ' Since 0498[: ]'), ',' order by p.proname)
     from pg_proc p, coalesce(obj_description(p.oid, 'pg_proc'), '') d
    where p.oid in ('public.pick_rack_options(uuid)'::regprocedure, 'public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)'::regprocedure)),
  '_pick_racks_flag=c4fb3d4a595f219891eb24c7e85c7b98/true,pick_rack_options=498eacf6ed5c3e537e6fb45a5ffa658f/true',
  'A2: each comment is the one 0495 / 0496 left, plus a sentence from 0498 on');

-- ══ R. The phone walk's finding ═══════════════════════════════════════════
select is(
  pg_temp.both('select pg_temp.opts(''f1'')'),
  '0498 f1a A:1:1:1,B:5:2:1|2|0 ; f1b B:4:1:1|1|0 || 0497 f1a A:1:1:1,B:5:2:1|2|0 ; f1b A:1:1:1,B:5:2:0|1|0',
  'R1: lines of 2 and 1, rack A holding 1: the first line takes A''s unit, so the second is offered B with the 4 left there, and not A (0497: A suggested for both)');
select is(
  pg_temp.both_act('f1', pg_temp.suggested('f1')),
  '0498 no error => order picking_complete f1a:2,f1b:1 ; A=0,B=3 [-1:B-1 -2:A-1,B-1]'
  || ' || 0497 P0001:pick_rack_not_holding:{"line_id": "f1b", "location_id": "A"} => order picking_in_progress f1a:-,f1b:- ; A=1,B=5 []',
  'R2: every line''s suggestion sent as its racks: the pick completes as suggested (0497: refused on the second line, nothing moved)');
select is(
  pg_temp.both_act('f1', pg_temp.racks('f1', '[{"line_id": "f1a", "racks": [{"location_id": "A", "quantity": 1}, {"location_id": "B", "quantity": 1}]},
                                              {"line_id": "f1b", "racks": [{"location_id": "A", "quantity": 1}]}]')),
  '0498 P0001:pick_rack_short:{"holds": 0, "chosen": 1, "line_id": "f1b", "location_id": "A"} => order picking_in_progress f1a:-,f1b:- ; A=1,B=5 []'
  || ' || 0497 P0001:pick_rack_not_holding:{"line_id": "f1b", "location_id": "A"} => order picking_in_progress f1a:-,f1b:- ; A=1,B=5 []',
  'R3: 0497''s suggestion sent anyway: pick_rack_short, the first line left nothing on A for the second (0497: "no longer holds"); nothing moves');
select is(
  pg_temp.both('select pg_temp.opts(''dc'')'),
  '0498 dc1 A:1.5:1:1.25,B:2.25:2:0|1.25|0 ; dc2 A:0.25:1:0.25,B:2.25:2:0.75|1|0 || 0497 dc1 A:1.5:1:1.25,B:2.25:2:0|1.25|0 ; dc2 A:1.5:1:1,B:2.25:2:0|1|0',
  'R4: decimals: the second line is offered the 0.25 left on A and 0.75 from B');
select is(
  pg_temp.both_act('dc', pg_temp.suggested('dc')),
  '0498 no error => order picking_complete dc1:1.25,dc2:1 ; A=0,B=1.5 [-1.25:A-1.25 -1:A-0.25,B-0.75]'
  || ' || 0497 P0001:pick_rack_short:{"holds": 0.25, "chosen": 1, "line_id": "dc2", "location_id": "A"} => order picking_in_progress dc1:-,dc2:- ; A=1.5,B=2.25 []',
  'R4b: those suggestions sent: the pick completes (0497: refused, A held 0.25 when the second line came to it)');

-- ══ W. The walk ═══════════════════════════════════════════════════════════
select is(
  pg_temp.both('select pg_temp.opts(''wk'')'),
  '0498 wk1 A:2:1:0,B:4:2:0|2|2 ; wk2 A:2:1:1,B:4:2:0|2|1 ; wk3 A:1:1:1,B:4:2:2|3|0'
  || ' || 0497 wk1 A:2:1:0,B:4:2:0|2|2 ; wk2 A:2:1:0,B:4:2:0|2|2 ; wk3 A:2:1:0,B:4:2:0|3|3',
  'W1: lines of 2, 2 and 3 over the organization-level rack (3, not listed), A (2) and B (4): 2 from it; 1 from it and 1 from A; 1 from A and 2 from B');
select is(
  pg_temp.both('select pg_temp.opts(''ex'')'),
  '0498 ex1 A:2:1:2|2|0 ; ex2 <none> || 0497 ex1 A:2:1:2|2|0 ; ex2 A:2:1:1|1|0',
  'W2: the first line takes all of A: nothing is listed for the second');
select is(
  pg_temp.both('select pg_temp.opts(''fz'')'),
  'SAME fz1 A:1:1:0,B:1:2:0|0|0 ; fz2 A:1:1:1,B:1:2:0|1|0',
  'W3: a fulfilled first line (owing 0) takes nothing, so the second walks from the start');
select is(
  pg_temp.both_act('wk', format('select public.complete_picking(%L)', pg_temp.oid('wk'))),
  'SAME no error => order picking_complete wk1:2,wk2:2,wk3:3 ; A=0,B=2,ORG=0 [-2:ORG-1,A-1 -2:ORG-2 -3:A-1,B-2]',
  'W4: left alone, the pick takes from each place what W1 shows each line (2 not listed; 1 not listed and 1 from A; 1 from A and 2 from B)');

-- ══ L. Hidden stock ═══════════════════════════════════════════════════════
-- Each line of wk against single-line orders of the item: w2, w4 and w7 owe 2,
-- 4 and 7 (what comes before wk2 and wk3, and those plus their own). A line's
-- takes, its unlisted_take and what it is shown left of a place are the
-- difference of the two single-line answers; a place with nothing left is
-- not shown.
create temp table l_rows (src text, line_id uuid, location_id uuid, quantity numeric, list_order int,
                          suggested_take numeric, unlisted_take numeric);
grant select, insert on l_rows to authenticated;
do $l$
begin
  perform set_config('request.jwt.claim.sub', 'c0498000-0000-0000-0000-000000000002', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  insert into l_rows
  select f.k, x.line_id, x.location_id, x.quantity, x.list_order, x.suggested_take, x.unlisted_take
    from unnest(array['wk', 'w2', 'w4', 'w7']) v(o)
   cross join lateral public.pick_rack_options(pg_temp.oid(v.o)) x
    join fx_line f on f.id = x.line_id;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
end $l$;
create function pg_temp.shown(p_line text) returns text language sql stable as $$
  select coalesce(string_agg(pg_temp.tag(r.location_id) || ':' || trim_scale(r.quantity) || ':' || trim_scale(r.suggested_take), ',' order by r.list_order)
                  || '|' || trim_scale(min(r.unlisted_take)), '<none>')
    from l_rows r where r.src = p_line
$$;
-- From single-line answers: p_end's places, less what p_before (null: owing 0) takes.
create function pg_temp.derived(p_before text, p_end text) returns text language sql stable as $$
  select coalesce(string_agg(pg_temp.tag(e.location_id) || ':' || trim_scale(e.quantity - coalesce(b.suggested_take, 0)) || ':'
                             || trim_scale(e.suggested_take - coalesce(b.suggested_take, 0)), ',' order by e.list_order)
                    filter (where e.quantity - coalesce(b.suggested_take, 0) > 0)
                  || '|' || trim_scale(min(e.unlisted_take) - coalesce((select min(x.unlisted_take) from l_rows x where x.src = p_before), 0)), '<none>')
    from l_rows e
    left join l_rows b on b.src = p_before and b.location_id = e.location_id
   where e.src = p_end
$$;
select is(
  'wk1 ' || pg_temp.shown('wk1') || ' ; wk2 ' || pg_temp.shown('wk2') || ' ; wk3 ' || pg_temp.shown('wk3'),
  'wk1 ' || pg_temp.derived(null, 'w2') || ' ; wk2 ' || pg_temp.derived('w2', 'w4') || ' ; wk3 ' || pg_temp.derived('w4', 'w7'),
  'L1: each line of wk is the difference of two single-line answers (owing 0 and 2, 2 and 4, 4 and 7): nothing more is shown about places not listed');
select is(
  (select string_agg(pg_temp.tag(location_id) || '=' || trim_scale(t), ',' order by pg_temp.tag(location_id))
     from (select location_id, sum(suggested_take) as t from l_rows where src in ('wk1', 'wk2', 'wk3') group by location_id) s)
  || '|' || (select trim_scale(sum(u)) from (select distinct src, unlisted_take as u from l_rows where src in ('wk1', 'wk2', 'wk3')) s),
  (select string_agg(pg_temp.tag(location_id) || '=' || trim_scale(suggested_take), ',' order by pg_temp.tag(location_id)) from l_rows where src = 'w7')
  || '|' || (select trim_scale(min(unlisted_take)) from l_rows where src = 'w7'),
  'L2: the three lines'' takes from each place, and from places not listed, add up to one line owing their 7');

-- ══ M. Two lines choosing one rack ════════════════════════════════════════
select is(
  pg_temp.both_act('mc', pg_temp.racks('mc', '[{"line_id": "mc1", "racks": [{"location_id": "A", "quantity": 1}]},
                                              {"line_id": "mc2", "racks": [{"location_id": "A", "quantity": 1}]}]')),
  'SAME no error => order picking_complete mc1:1,mc2:1 ; A=0,B=5 [-1:A-1 -1:A-1]',
  'M1: 1 and 1 from a rack holding 2: drawn');
select is(
  pg_temp.both_act('md', pg_temp.racks('md', '[{"line_id": "md1", "racks": [{"location_id": "A", "quantity": 2}]},
                                              {"line_id": "md2", "racks": [{"location_id": "A", "quantity": 2}]}]')),
  '0498 P0001:pick_rack_short:{"holds": 0, "chosen": 2, "line_id": "md2", "location_id": "A"} => order picking_in_progress md1:-,md2:- ; A=2,B=5,C=1 []'
  || ' || 0497 P0001:pick_rack_not_holding:{"line_id": "md2", "location_id": "A"} => order picking_in_progress md1:-,md2:- ; A=2,B=5,C=1 []',
  'M2: 2 and 2 from a rack holding 2: pick_rack_short, nothing left for the second line (0497: "no longer holds"); nothing moves');
select is(
  pg_temp.both_act('md', pg_temp.racks('md', '[{"line_id": "md1", "racks": [{"location_id": "A", "quantity": 1}, {"location_id": "B", "quantity": 1}]},
                                              {"line_id": "md2", "racks": [{"location_id": "A", "quantity": 2}]}]')),
  'SAME P0001:pick_rack_short:{"holds": 1, "chosen": 2, "line_id": "md2", "location_id": "A"} => order picking_in_progress md1:-,md2:- ; A=2,B=5,C=1 []',
  'M3: 1 (with 1 from B) and 2 from a rack holding 2: pick_rack_short with the 1 left for the second line, as 0495 has it');
select is(
  pg_temp.both_act('md', pg_temp.racks('md', '[{"line_id": "md2", "racks": [{"location_id": "A", "quantity": 1}, {"location_id": "B", "quantity": 1}]}]')),
  '0498 P0001:pick_rack_short:{"holds": 0, "chosen": 1, "line_id": "md2", "location_id": "A"} => order picking_in_progress md1:-,md2:- ; A=2,B=5,C=1 []'
  || ' || 0497 P0001:pick_rack_not_holding:{"line_id": "md2", "location_id": "A"} => order picking_in_progress md1:-,md2:- ; A=2,B=5,C=1 []',
  'M4: the first line left alone takes both of A, the second chose 1 from A: pick_rack_short, nothing left for it (0497: "no longer holds")');
select is(
  pg_temp.both_act('md', pg_temp.racks('md', '[{"line_id": "md2", "racks": [{"location_id": "B", "quantity": 2}]}]')),
  'SAME no error => order picking_complete md1:2,md2:2 ; A=0,B=3,C=1 [-2:A-2 -2:B-2]',
  'M5: the first line left alone takes A, the second chose B: drawn');
select is(
  pg_temp.both_act('md', pg_temp.racks('md', '[{"line_id": "md1", "racks": [{"location_id": "B", "quantity": 2}]},
                                              {"line_id": "md2", "racks": [{"location_id": "E", "quantity": 2}]}]')),
  'SAME P0001:pick_rack_not_holding:{"line_id": "md2", "location_id": "E"} => order picking_in_progress md1:-,md2:- ; A=2,B=5,C=1 []',
  'M6a: a place that never held the item, no earlier line having taken from it: pick_rack_not_holding, as before');
select is(
  pg_temp.both_act('md', pg_temp.racks('md', '[{"line_id": "md1", "racks": [{"location_id": "B", "quantity": 2}]},
                                              {"line_id": "md2", "racks": [{"location_id": "C", "quantity": 2}]}]')),
  'SAME P0001:pick_rack_short:{"holds": 1, "chosen": 2, "line_id": "md2", "location_id": "C"} => order picking_in_progress md1:-,md2:- ; A=2,B=5,C=1 []',
  'M6b: a rack holding less than the line chose, no earlier line having taken from it: pick_rack_short with its own numbers, as before');

-- ══ S. Side by side ═══════════════════════════════════════════════════════
select is(
  pg_temp.racks_side_by_side(:org),
  'members 1; orders whose items are each on one line 4 (rows 13); first lines of the others in 7 orders (rows 14); errors 0: the same',
  'S1: orders whose items are each on one line, and each item''s first line in the others, answer byte-identically under 0496''s pick_rack_options');

select * from finish();
rollback;
