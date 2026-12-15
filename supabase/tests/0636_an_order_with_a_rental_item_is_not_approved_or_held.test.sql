-- supabase/tests/0636_an_order_with_a_rental_item_is_not_approved_or_held.test.sql
-- pgTAP proof for the migration that keeps rental items out of an order's
-- approval and out of an order's stock holds.
--
-- The rules:
--   A1  An order that has a line whose item is a rental item does not move
--       into approved or into pick_slip_generated from another status, for
--       any role (the data API roles, the service role, the owner, the
--       definer functions). P0001, hint order_line_rental, message "An order
--       with a rental item cannot be approved.", detail {"item_id":"<uuid>"}
--       naming the first such line's item (oldest line first, then smallest
--       line id) and nothing else.
--   A2  Every other status move is untouched: denied, cancelled, completed,
--       back to pending_approval, picking states, a write that leaves the
--       status as it is.
--   H1  A stock hold that belongs to an order is never for a rental item, for
--       any role. P0001, hint order_hold_rental, message "A rental item
--       cannot be held for an order.", detail {"item_id":"<uuid>"}. Holds
--       Rentals keeps (rental_id set, no order) are untouched.
--   X1  An ordinary return exchange still issues and approves its replacement
--       order; one whose item was made a rental afterwards is refused.
--
-- Sections: G (the objects, their text, rights, firing order, census),
-- A (the ways into approved and pick_slip_generated), N (other moves),
-- H (holds), X (exchange replacement orders), W (writers and what remains).
--
-- Personas (real `authenticated` calls with request.jwt.claim.sub):
--   mgr  manager of the organization   own  owner   req  staff assigned to whA

begin;
select plan(49);

\set orgA  '\'06360000-0000-0000-0000-00000000000a\''
\set own   '\'06360000-0000-0000-0000-0000000000a0\''
\set mgr   '\'06360000-0000-0000-0000-0000000000a1\''
\set req   '\'06360000-0000-0000-0000-0000000000a2\''
\set whA   '\'06360000-0000-0000-0000-0000000000d1\''
\set iN    '\'06360000-0000-0000-0000-000000000f01\''
\set iN2   '\'06360000-0000-0000-0000-000000000f02\''
\set iR    '\'06360000-0000-0000-0000-000000000f03\''
\set iR0   '\'06360000-0000-0000-0000-000000000f04\''
\set iR2   '\'06360000-0000-0000-0000-000000000f05\''
\set iL    '\'06360000-0000-0000-0000-000000000f06\''
\set iRent '\'06360000-0000-0000-0000-000000000f07\''
\set rack  '\'06360000-0000-0000-0000-000000000c01\''
\set grp   '\'06360000-0000-0000-0000-000000000a01\''
\set gM    '\'06360000-0000-0000-0000-000000000e02\''
\set gL    '\'06360000-0000-0000-0000-000000000e03\''
\set gX    '\'06360000-0000-0000-0000-000000000e04\''
\set oK1   '\'06360000-0000-0000-0000-000000000101\''
\set oK2   '\'06360000-0000-0000-0000-000000000102\''
\set lK1   '\'06360000-0000-0000-0000-000000000201\''
\set lK2   '\'06360000-0000-0000-0000-000000000202\''
\set oK3   '\'06360000-0000-0000-0000-000000000103\''
\set lK3   '\'06360000-0000-0000-0000-000000000203\''

-- ══ Fixtures (the owner writes them) ══════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, '0636-own@0636.test', '{}'::jsonb),
  (:mgr, '0636-mgr@0636.test', '{}'::jsonb),
  (:req, '0636-req@0636.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values (:orgA, '0636 Rental Lines', '0636-rental-lines');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner',   now()),
  (:orgA, :mgr, 'manager', now()),
  (:orgA, :req, 'staff',   now());
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:orgA, 'returns', true, 'optional', '{}'::jsonb),
  (:orgA, 'rentals', true, 'optional', '{}'::jsonb)
on conflict (organization_id, module_id) do update set enabled = true;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, '0636 Main', 'WH-0636A', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary, charter_id) values
  (:orgA, :req, :whA, true, null);
insert into public.locations (id, organization_id, warehouse_id, name, type, kind, created_at) values
  (:rack, :orgA, :whA, '36-A', 'shelf', 'rack', now() - interval '60 minutes');
insert into public.product_groups (id, organization_id, name, group_key, default_counting_unit, status) values
  (:grp, :orgA, 'Lines Shirt', '0636|lines shirt', 'each', 'active');
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, unit_cost, status, tracking_type,
   primary_location_id, group_id, variant_size, variant_key, is_rental) values
  (:iN,    :orgA, :whA, 'X0636-N',  'Plain item one',    100, 3, 'active', 'none', :rack, null, null, null, false),
  (:iN2,   :orgA, :whA, 'X0636-N2', 'Plain item two',    100, 3, 'active', 'none', :rack, null, null, null, false),
  (:iR,    :orgA, :whA, 'X0636-R',  'Lent item one',     100, 3, 'active', 'none', :rack, null, null, null, true),
  (:iR0,   :orgA, :whA, 'X0636-R0', 'Lent item empty',     0, 3, 'active', 'none', :rack, null, null, null, true),
  (:iR2,   :orgA, :whA, 'X0636-R2', 'Lent item two',     100, 3, 'active', 'none', :rack, null, null, null, true),
  (:iL,    :orgA, :whA, 'X0636-L',  'Later lent item',   100, 3, 'active', 'none', :rack, null, null, null, false),
  (:iRent, :orgA, :whA, 'X0636-RT', 'Rented out item',    10, 3, 'active', 'none', :rack, null, null, null, true),
  (:gM,    :orgA, :whA, '0636-M',   'Lines Shirt',        10, 7, 'active', 'none', :rack, :grp, 'M', 'M', false),
  (:gL,    :orgA, :whA, '0636-L',   'Lines Shirt',        10, 7, 'active', 'none', :rack, :grp, 'L', 'L', false),
  (:gX,    :orgA, :whA, '0636-X',   'Lines Shirt',        10, 7, 'active', 'none', :rack, :grp, 'XL', 'XL', false);

-- ══ Helpers ══════════════════════════════════════════════════════════════
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
-- One statement as p_as with p_sub's claims, then ALWAYS undone.
create function pg_temp.attempt(p_as text, p_sub uuid, p_sql text, p_prep text default null, p_check text default null)
returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_n bigint; v_seen text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_n = row_count;
    perform set_config('role', 'none', true);
    if p_check is not null then
      execute p_check into v_seen;
    end if;
    raise exception using errcode = 'XX636', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  perform set_config('role', 'none', true);
  if v_state = 'XX636' then
    return 'ok:' || v_n::text || coalesce(':' || v_seen, '');
  end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;
create function pg_temp.write_as(p_as text, p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_n bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_n = row_count;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
    perform set_config('role', 'none', true);
    return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
  end;
  return 'ok:' || v_n::text;
end $$;
create function pg_temp.call_as(p_as text, p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
    perform set_config('role', 'none', true);
    return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
  end;
  return coalesce(v, 'null');
end $$;
create function pg_temp.rpc(p_as text, p_sub uuid, p_sql text)
returns jsonb language plpgsql as $$
declare v jsonb; v_state text; v_msg text; v_hint text; v_detail text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text,
                            v_hint = pg_exception_hint, v_detail = pg_exception_detail;
    perform set_config('role', 'none', true);
    return jsonb_build_object('error', v_state, 'hint', pg_temp.hint(v_hint), 'message', v_msg, 'detail', v_detail);
  end;
  return coalesce(v, 'null'::jsonb);
end $$;
-- The call as p_sub after p_prep (run as the superuser), then ALWAYS undone.
create function pg_temp.try_rpc(p_as text, p_sub uuid, p_sql text, p_prep text default null)
returns jsonb language plpgsql as $$
declare v jsonb; v_state text; v_msg text; v_hint text; v_detail text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XX636', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text,
                            v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  end;
  perform set_config('role', 'none', true);
  if v_state = 'XX636' then
    return coalesce(v, 'null'::jsonb);
  end if;
  return jsonb_build_object('error', v_state, 'hint', pg_temp.hint(v_hint), 'message', v_msg, 'detail', v_detail);
end $$;
create function pg_temp.err(j jsonb) returns text language sql immutable as $$
  select case when j ? 'error' then (j->>'error') || ':' || coalesce(j->>'hint', '-') else 'ok' end
$$;
-- sqlstate:hint:message of a refusal (the message tells which check refused:
-- the S7 gate says warehouse_write, 0416's order check says forbidden), or
-- changed=<changed> when the call went through.
create function pg_temp.xbody(p_line uuid, p_qty numeric, p_exchange jsonb default null)
returns jsonb language sql immutable as $$
  select jsonb_build_object('reasonCode', 'other', 'itemIsHere', false,
           'lines', jsonb_build_array(jsonb_build_object('orderRequestLineId', p_line, 'quantity', p_qty, 'disposition', 'restock')
                                      || case when p_exchange is null then '{}'::jsonb
                                              else jsonb_build_object('exchange', p_exchange) end))
$$;
create function pg_temp.mk(p_sub uuid, p_order uuid, p_body jsonb) returns text language plpgsql as $$
declare j jsonb;
begin
  j := pg_temp.rpc('authenticated', p_sub,
                   format('select public.create_return_request(%L, %L::jsonb, gen_random_uuid())', p_order, p_body));
  return coalesce(j->>'returnId', pg_temp.err(j));
end $$;
create function pg_temp.xdec(p_rma uuid, p_action text default 'approve', p_extra jsonb default '{}'::jsonb,
                             p_repl jsonb default null)
returns jsonb language sql as $$
  select jsonb_build_object(
           'lines', (select jsonb_agg(jsonb_build_object('returnLineId', rl.id, 'disposition', 'restock',
                                                         'restock', jsonb_build_object('target', 'staging')))
                       from public.return_lines rl where rl.return_id = p_rma),
           'exchange', coalesce((select jsonb_agg(jsonb_build_object('exchangeLineId', xl.id, 'action', p_action) || p_extra)
                                   from public.return_exchange_lines xl
                                  where xl.return_id = p_rma and xl.status = 'requested' and p_action is not null), '[]'::jsonb))
         || case when p_repl is null then '{}'::jsonb else jsonb_build_object('replacement', p_repl) end
$$;
create function pg_temp.rev(p_rma uuid) returns integer language sql as $$
  select coalesce(max(d.revision), 0)::integer from public.return_decisions d
   where d.return_id = p_rma and d.kind in ('approved', 'replacement_changed', 'replacement_cancelled', 'cancelled')
$$;
create function pg_temp.live(p_rma uuid) returns uuid language sql as $$
  select o.id from public.order_requests o
   where o.replacement_for_return_id = p_rma and o.status not in ('cancelled', 'denied')
$$;
create function pg_temp.holds(p_order uuid) returns numeric language sql as $$
  select coalesce(trim_scale(sum(sr.quantity)), 0) from public.stock_reservations sr
   where sr.order_request_id = p_order and sr.released_at is null
$$;
create function pg_temp.approve(p_sub uuid, p_rma uuid, p_dec jsonb) returns jsonb language plpgsql as $$
begin
  return pg_temp.rpc('authenticated', p_sub,
                     format('select public.approve_return(%L, %s, %L::jsonb, false)', p_rma, pg_temp.rev(p_rma), p_dec));
end $$;
-- An exchange of 1 of p_line's units for p_item, approved (held once).
create function pg_temp.exchange(p_order uuid, p_line uuid, p_item uuid) returns text language plpgsql as $$
declare v_rma text; v_j jsonb;
begin
  v_rma := pg_temp.mk('06360000-0000-0000-0000-0000000000a1', p_order, pg_temp.xbody(p_line, 1, jsonb_build_object('itemId', p_item)));
  v_j := pg_temp.approve('06360000-0000-0000-0000-0000000000a1', v_rma::uuid, pg_temp.xdec(v_rma::uuid));
  if v_j ? 'error' or pg_temp.live(v_rma::uuid) is null then
    raise exception 'exchange setup: % %', v_rma, v_j;
  end if;
  return v_rma;
end $$;

-- Orders and lines, written by the owner (the insert guards hold API roles).
-- o(n) is order n; ln(n, k) is its k-th line.
create function pg_temp.o(n integer) returns uuid language sql immutable as $$
  select ('06360000-0000-0000-0000-000000003' || lpad(n::text, 3, '0'))::uuid $$;
create function pg_temp.ln(n integer, k integer) returns uuid language sql immutable as $$
  select ('06360000-0000-0000-0000-000000' || lpad(n::text, 2, '0') || '4' || lpad(k::text, 2, '0') || '0')::uuid $$;
create function pg_temp.mkorder(n integer, p_status text) returns void language sql as $$
  insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
  values (pg_temp.o(n), '06360000-0000-0000-0000-00000000000a', '06360000-0000-0000-0000-0000000000d1',
          p_status, 'internal', '06360000-0000-0000-0000-0000000000a2', 'Req Person', 'pickup') $$;
create function pg_temp.mkline(n integer, k integer, p_item uuid, p_req numeric, p_done numeric default 0, p_age interval default interval '0')
returns void language sql as $$
  insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled, created_at)
  values (pg_temp.ln(n, k), pg_temp.o(n), p_item, p_req, p_done, now() - p_age) $$;

select pg_temp.mkorder(1, 'pending_approval');  select pg_temp.mkline(1, 1, :iN, 2);
select pg_temp.mkorder(2, 'pending_approval');  select pg_temp.mkline(2, 1, :iR, 2);
select pg_temp.mkorder(3, 'pending_approval');  select pg_temp.mkline(3, 1, :iN, 2); select pg_temp.mkline(3, 2, :iR0, 2);
select pg_temp.mkorder(4, 'pending_approval');  select pg_temp.mkline(4, 1, :iN, 2);
select pg_temp.mkorder(5, 'pending_approval');  select pg_temp.mkline(5, 1, :iR, 2);
select pg_temp.mkorder(6, 'backordered');       select pg_temp.mkline(6, 1, :iN, 10, 5);
select pg_temp.mkorder(7, 'backordered');       select pg_temp.mkline(7, 1, :iR, 10, 5);
select pg_temp.mkorder(8, 'backordered');       select pg_temp.mkline(8, 1, :iN, 10, 5); select pg_temp.mkline(8, 2, :iR0, 10, 5);
select pg_temp.mkorder(9, 'approved');          select pg_temp.mkline(9, 1, :iN, 2);
select pg_temp.mkorder(10, 'approved');         select pg_temp.mkline(10, 1, :iR, 2);
select pg_temp.mkorder(11, 'pending_approval'); select pg_temp.mkline(11, 1, :iL, 2);
select pg_temp.mkorder(12, 'approved');         select pg_temp.mkline(12, 1, :iR, 2);
select pg_temp.mkorder(13, 'approved');         select pg_temp.mkline(13, 1, :iN, 2);
select pg_temp.mkorder(14, 'pending_approval'); select pg_temp.mkline(14, 1, :iR, 2);
select pg_temp.mkorder(15, 'pending_approval'); select pg_temp.mkline(15, 1, :iR, 2);
select pg_temp.mkorder(16, 'approved');         select pg_temp.mkline(16, 1, :iR, 2);
select pg_temp.mkorder(17, 'approved');         select pg_temp.mkline(17, 1, :iR, 2);
-- 18: two rental lines; the older one is for iR2 although its line id is the larger.
select pg_temp.mkorder(18, 'pending_approval');
select pg_temp.mkline(18, 1, :iR,  2, 0, interval '1 hour');
select pg_temp.mkline(18, 2, :iR2, 2, 0, interval '2 hours');
-- 19: two rental lines made at the same moment; the smaller line id is iR's.
select pg_temp.mkorder(19, 'pending_approval');
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, created_at) values
  ('06360000-0000-0000-0000-000000001991', pg_temp.o(19), :iR2, 2, '2026-01-01 00:00:00+00'),
  ('06360000-0000-0000-0000-000000001001', pg_temp.o(19), :iR,  2, '2026-01-01 00:00:00+00');
select pg_temp.mkorder(20, 'pending_approval'); select pg_temp.mkline(20, 1, :iR, 2);
select pg_temp.mkorder(21, 'pending_approval'); select pg_temp.mkline(21, 1, :iR, 2);
select pg_temp.mkorder(22, 'pending_approval'); select pg_temp.mkline(22, 1, :iR, 2);
select pg_temp.mkorder(23, 'picking_complete'); select pg_temp.mkline(23, 1, :iR, 2);
select pg_temp.mkorder(24, 'backordered');      select pg_temp.mkline(24, 1, :iR, 10, 5);
select pg_temp.mkorder(25, 'pending_approval'); select pg_temp.mkline(25, 1, :iN, 2); select pg_temp.mkline(25, 2, :iN2, 2);
select pg_temp.mkorder(26, 'pending_approval'); select pg_temp.mkline(26, 1, :iL, 2);
-- Completed originals for the exchanges.
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type) values
  (:oK1, :orgA, :whA, 'completed', 'internal', :req, 'Req Person', 'pickup'),
  (:oK2, :orgA, :whA, 'completed', 'internal', :req, 'Req Person', 'pickup'),
  (:oK3, :orgA, :whA, 'completed', 'internal', :req, 'Req Person', 'pickup');
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled) values
  (:lK1, :oK1, :gM, 4, 4),
  (:lK2, :oK2, :gM, 4, 4),
  (:lK3, :oK3, :gM, 4, 4);

-- One call as a role and a user, its effects kept when it works: 'ok', or
-- sqlstate|hint|message|detail of the refusal (a refused call's own effects
-- are undone with its subtransaction).
create function pg_temp.go(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_detail text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint, v_detail = pg_exception_detail;
    perform set_config('role', 'none', true);
    return v_state || '|' || coalesce(v_hint, '-') || '|' || v_msg || '|' || coalesce(v_detail, '-');
  end;
  return 'ok';
end $$;
create function pg_temp.st(n integer) returns text language sql as $$
  select status from public.order_requests where id = pg_temp.o(n) $$;
create function pg_temp.hold_n(n integer) returns bigint language sql as $$
  select count(*) from public.stock_reservations where order_request_id = pg_temp.o(n) $$;
create function pg_temp.row_ok(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_state text; v_hint text; v_detail text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    perform set_config('role', 'none', true);
    return v_state || '|' || coalesce(v_hint, '-');
  end;
  return coalesce(v, 'null');
end $$;

-- Guard the fixtures: a silently missing row would let an assertion pass for
-- the wrong reason.
do $$ begin
  if (select count(*) from public.order_requests where organization_id = '06360000-0000-0000-0000-00000000000a') <> 29
     or (select count(*) from public.order_request_lines l join public.order_requests o on o.id = l.order_request_id
          where o.organization_id = '06360000-0000-0000-0000-00000000000a') <> 34
     or (select count(*) from public.inventory_items where organization_id = '06360000-0000-0000-0000-00000000000a') <> 10 then
    raise exception '0636 fixtures missing';
  end if;
end $$;

-- ═══ G. The objects, their text, their rights, their place ════════════════
select is(
  (select string_agg(p.proname || '=' || (select l.lanname from pg_language l where l.oid = p.prolang) || '/' || p.prosecdef || '/' || coalesce(p.proconfig::text, '')
                     || '/' || pg_get_userbyid(p.proowner)
                     || '/' || has_function_privilege('authenticated', p.oid, 'EXECUTE')
                     || '/' || has_function_privilege('service_role', p.oid, 'EXECUTE')
                     || '/' || has_function_privilege('anon', p.oid, 'EXECUTE'), E'\n' order by p.proname)
     from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('tg_order_requests_rental_line_refusal', 'tg_stock_reservations_order_hold_rental')),
  'tg_order_requests_rental_line_refusal=plpgsql/true/{"search_path=public, pg_temp"}/postgres/false/false/false' || E'\n'
  || 'tg_stock_reservations_order_hold_rental=plpgsql/true/{"search_path=public, pg_temp"}/postgres/false/false/false',
  'G1: the two trigger functions are plpgsql, SECURITY DEFINER, owned by postgres, with a fixed search path, and no API role may execute them');

select is(
  (select string_agg(c.relname || '|' || t.tgname || '|' || t.tgenabled::text || '|'
                     || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '), E'\n' order by c.relname, t.tgname)
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname in ('trg_order_requests_zzz_rental_line_refusal', 'trg_stock_reservations_order_hold_rental') and not t.tgisinternal),
  'order_requests|trg_order_requests_zzz_rental_line_refusal|O|CREATE TRIGGER trg_order_requests_zzz_rental_line_refusal BEFORE UPDATE OF status ON public.order_requests FOR EACH ROW WHEN (((new.status = ANY (ARRAY[''approved''::text, ''pick_slip_generated''::text])) AND (new.status IS DISTINCT FROM old.status))) EXECUTE FUNCTION tg_order_requests_rental_line_refusal()' || E'\n'
  || 'stock_reservations|trg_stock_reservations_order_hold_rental|O|CREATE TRIGGER trg_stock_reservations_order_hold_rental BEFORE INSERT ON public.stock_reservations FOR EACH ROW WHEN ((new.order_request_id IS NOT NULL)) EXECUTE FUNCTION tg_stock_reservations_order_hold_rental()',
  'G2: each rule is one enabled BEFORE trigger on its own table with its own WHEN clause, and nothing else');

select is(
  (select string_agg(t.tgname, ',' order by t.tgname collate "C")
     from pg_trigger t
    where t.tgrelid = 'public.order_requests'::regclass and not t.tgisinternal and (t.tgtype & 2) = 2 and (t.tgtype & 16) = 16),
  'order_requests_set_updated_at,trg_order_requests_requester_deleted,trg_order_requests_signature_image_capture,trg_order_requests_validate_transition,trg_order_requests_workflow_guard,trg_order_requests_zz_replacement_header,trg_order_requests_zz_replacement_status,trg_order_requests_zzz_rental_line_refusal,trg_zz_order_requests_replacement_link_upd',
  'G3: the approval rule fires after the edge check, the who-may-act guard and both replacement guards, among the BEFORE UPDATE triggers (name order)');

select is(
  (select string_agg(t.tgname, ',' order by t.tgname collate "C") from pg_trigger t
    where t.tgrelid = 'public.stock_reservations'::regclass and not t.tgisinternal),
  'trg_stock_reservations_order_hold_rental',
  'G4: the hold rule is the only trigger on stock_reservations');

select is(
  (select md5(string_agg(t.tgname || '|' || t.tgenabled::text || '|' || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '), E'\n' order by t.tgname collate "C"))
     from pg_trigger t where t.tgrelid = 'public.order_requests'::regclass and not t.tgisinternal),
  'd0420176934c3f53aea6a5cfe09e9e22',
  'G5: the trigger census of order_requests is the earlier set plus the approval rule (the entry gate among them)');

select is(
  (select string_agg(p.proname || '=' || md5(p.prosrc), ',' order by p.proname) from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('approve_order_request', 'approve_partial', 'resume_fulfillment', 'hold_order_stock', 'create_rental', '_return_replacement_issue',
                        'tg_order_requests_workflow_guard', '_validate_order_request_status_transition')),
  '_return_replacement_issue=51ade3e8e81354580ce0be9d944f79e2,_validate_order_request_status_transition=dee8cd4782ec83abdb31a2b48fcd4ef2,approve_order_request=44afdfe7c3952a7eea4a9bf39a90a203,approve_partial=e83771e70fc3a8448f3f7a541c60eb83,create_rental=00eaea4030f56c28935f8d5a179d8b05,hold_order_stock=3b0691d604823164daaa7f248616f00f,resume_fulfillment=2358dd33a5230f3719bb9d72c52f01fb,tg_order_requests_workflow_guard=55bceafc13d599f8d77d6a4180c28140',
  'G6: no function the rules cover was restated (their bodies are the pinned ones)');

select is(
  (select string_agg(p.n, ',' order by p.n) from (
     select 'order_requests.' || x as n from unnest(array['INSERT', 'UPDATE', 'DELETE']) x
      where false
     union all
     select 'stock_reservations.' || x from unnest(array['INSERT', 'UPDATE', 'DELETE']) x
      where has_table_privilege('authenticated', 'public.stock_reservations', x) or has_table_privilege('anon', 'public.stock_reservations', x)) p),
  null,
  'G7: no API role holds a write right on stock_reservations (the hold rule meets only the service role, the owner and the definer functions)');

select is(
  (select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname collate "C", p.proname collate "C")
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and p.prosrc ~* 'insert[[:space:]]+into[[:space:]]+(public[.])?stock_reservations\y'),
  'public.approve_order_request, public.approve_partial, public.create_rental, public.hold_order_stock, public.resume_fulfillment',
  'G8: the functions that insert stock holds are the five known ones, so each is covered by the hold rule');

select is(
  (select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname collate "C", p.proname collate "C")
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and p.prosrc ~* 'update[[:space:]]+(public[.])?order_requests\y[^;]*set[^;]*status[[:space:]]*=[[:space:]]*''(approved|pick_slip_generated)'''),
  'public.approve_order_request, public.approve_partial, public.resume_fulfillment',
  'G9: the functions that set an order to approved or pick_slip_generated are the three known ones (the pick slip is the web''s own update)');

-- ═══ A. The ways into approved and pick_slip_generated ════════════════════
-- The three approving functions write the holds before the status, so an
-- order with a rental line and stock to hold is refused by the hold rule; a
-- rental line with nothing to reserve reaches the approval rule.
select is(pg_temp.go('authenticated', :mgr, format('select public.approve_order_request(%L)', pg_temp.o(1))) || ':' || pg_temp.st(1) || ':' || pg_temp.hold_n(1),
  'ok:approved:1', 'A1: approve works for an ordinary order');
select is(pg_temp.go('authenticated', :mgr, format('select public.approve_order_request(%L)', pg_temp.o(2))) || ':' || pg_temp.st(2) || ':' || pg_temp.hold_n(2),
  'P0001|order_hold_rental|A rental item cannot be held for an order.|{"item_id":"06360000-0000-0000-0000-000000000f03"}:pending_approval:0',
  'A2: approve of an order with a rental line is refused (the order stays pending, no hold is left)');
select is(pg_temp.go('authenticated', :mgr, format('select public.approve_partial(%L)', pg_temp.o(4))) || ':' || pg_temp.st(4),
  'ok:approved', 'A3: approve partial works for an ordinary order');
select is(pg_temp.go('authenticated', :mgr, format('select public.approve_partial(%L)', pg_temp.o(5))) || ':' || pg_temp.st(5) || ':' || pg_temp.hold_n(5),
  'P0001|order_hold_rental|A rental item cannot be held for an order.|{"item_id":"06360000-0000-0000-0000-000000000f03"}:pending_approval:0',
  'A4: approve partial of an order with a rental line and stock is refused at the hold');
select is(pg_temp.go('authenticated', :mgr, format('select public.approve_partial(%L)', pg_temp.o(3))) || ':' || pg_temp.st(3) || ':' || pg_temp.hold_n(3),
  'P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000f04"}:pending_approval:0',
  'A5: approve partial with a rental line that has nothing to reserve is refused at the approval (nothing is left held)');
select is(pg_temp.go('authenticated', :mgr, format('select public.resume_fulfillment(%L)', pg_temp.o(6))) || ':' || pg_temp.st(6),
  'ok:pick_slip_generated', 'A6: resume from backorder works for an ordinary order');
select is(pg_temp.go('authenticated', :mgr, format('select public.resume_fulfillment(%L)', pg_temp.o(7))) || ':' || pg_temp.st(7) || ':' || pg_temp.hold_n(7),
  'P0001|order_hold_rental|A rental item cannot be held for an order.|{"item_id":"06360000-0000-0000-0000-000000000f03"}:backordered:0',
  'A7: resume of a backordered order with a rental line and stock is refused at the hold');
select is(pg_temp.go('authenticated', :mgr, format('select public.resume_fulfillment(%L)', pg_temp.o(8))) || ':' || pg_temp.st(8) || ':' || pg_temp.hold_n(8),
  'P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000f04"}:backordered:0',
  'A8: resume with a rental line that has nothing to reserve is refused at the approval');
select is(pg_temp.go('authenticated', :mgr, format($q$update public.order_requests set status = 'pick_slip_generated', pick_slip_generated_by = %L where id = %L$q$, :mgr::uuid, pg_temp.o(9))) || ':' || pg_temp.st(9),
  'ok:pick_slip_generated', 'A9: the pick slip (a direct update by the signed-in manager) works for an ordinary order');
select is(pg_temp.go('authenticated', :mgr, format($q$update public.order_requests set status = 'pick_slip_generated', pick_slip_generated_by = %L where id = %L$q$, :mgr::uuid, pg_temp.o(10))) || ':' || pg_temp.st(10),
  'P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000f03"}:approved',
  'A10: the pick slip of an order with a rental line is refused for the signed-in manager');
select is(pg_temp.go('service_role', null, format($q$update public.order_requests set status = 'approved' where id = %L$q$, pg_temp.o(20))) || ':' || pg_temp.st(20),
  'P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000f03"}:pending_approval',
  'A11: the service role is refused too');
select is(pg_temp.go('postgres', null, format($q$update public.order_requests set status = 'approved' where id = %L$q$, pg_temp.o(21))) || ':' || pg_temp.st(21),
  'P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000f03"}:pending_approval',
  'A12: so is the owner');
select is(pg_temp.go('postgres', null, format($q$update public.order_requests set status = 'pick_slip_generated' where id = %L$q$, pg_temp.o(24))) || ':' || pg_temp.st(24),
  'P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000f03"}:backordered',
  'A13: the move from backordered to the pick slip is refused for the owner');
select is(pg_temp.go('postgres', null, format($q$update public.order_requests set status = 'approved' where id = %L$q$, pg_temp.o(18))) || ':' || pg_temp.st(18),
  'P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000f05"}:pending_approval',
  'A14: the detail is the item of the oldest rental line, whatever the line ids');
select is(pg_temp.go('postgres', null, format($q$update public.order_requests set status = 'approved' where id = %L$q$, pg_temp.o(19))) || ':' || pg_temp.st(19),
  'P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000f03"}:pending_approval',
  'A15: lines made at the same moment are ordered by line id');
select is(pg_temp.go('postgres', null, format($q$update public.order_requests set status = 'approved' where id = %L$q$, pg_temp.o(25))) || ':' || pg_temp.st(25),
  'ok:approved', 'A16: an ordinary order with several lines moves freely for the owner');

-- An item made a rental after the order was placed.
update public.inventory_items set is_rental = true where id = :iL;
select is(pg_temp.go('authenticated', :mgr, format('select public.approve_order_request(%L)', pg_temp.o(11))) || ':' || pg_temp.st(11) || ':' || pg_temp.hold_n(11),
  'P0001|order_hold_rental|A rental item cannot be held for an order.|{"item_id":"06360000-0000-0000-0000-000000000f06"}:pending_approval:0',
  'A17: an item made a rental after the order was placed is refused at approval');
select is(pg_temp.go('postgres', null, format($q$update public.order_requests set status = 'approved' where id = %L$q$, pg_temp.o(26))) || ':' || pg_temp.st(26),
  'P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000f06"}:pending_approval',
  'A18: and at the status move itself');

-- ═══ N. Every other move is untouched ═════════════════════════════════════
select is(pg_temp.go('authenticated', :mgr, format($q$update public.order_requests set status = 'denied' where id = %L$q$, pg_temp.o(14))) || ':' || pg_temp.st(14),
  'ok:denied', 'N1: deny of an order with a rental line works');
select is(pg_temp.go('authenticated', :mgr, format('select public.cancel_order_request(%L)', pg_temp.o(15))) || ':' || pg_temp.st(15),
  'ok:cancelled', 'N2: cancel of an order with a rental line works');
select is(pg_temp.go('authenticated', :mgr, format('select public.close_partial(%L)', pg_temp.o(24))) || ':' || pg_temp.st(24),
  'ok:completed', 'N3: close partial of a backordered order with a rental line works');
select is(pg_temp.go('authenticated', :mgr, format($q$select public.reopen_picking(%L, 'recount')$q$, pg_temp.o(23))) || ':' || pg_temp.st(23),
  'ok:picking_in_progress', 'N4: reopening picking (a move into picking, not into the pick slip) works for an order with a rental line');
select is(pg_temp.go('postgres', null, format($q$update public.order_requests set notes = 'a note' where id = %L$q$, pg_temp.o(17))) || ':' || pg_temp.st(17),
  'ok:approved', 'N5: a write that does not touch the status works on an approved order with a rental line');
select is(pg_temp.go('postgres', null, format($q$update public.order_requests set status = status where id = %L$q$, pg_temp.o(17))) || ':' || pg_temp.st(17),
  'ok:approved', 'N6: a write that sets the status to what it is works');
select is(pg_temp.go('postgres', null, format($q$update public.order_requests set status = 'cancelled' where id = %L$q$, pg_temp.o(16))) || ':' || pg_temp.st(16),
  'ok:cancelled', 'N7: the owner can cancel an approved order with a rental line');

-- ═══ H. Stock holds ═══════════════════════════════════════════════════════
select is(pg_temp.go('authenticated', :mgr, format('select public.hold_order_stock(%L)', pg_temp.o(13))) || ':' || pg_temp.hold_n(13),
  'ok:1', 'H1: the hold function works for an ordinary approved order');
select is(pg_temp.go('authenticated', :mgr, format('select public.hold_order_stock(%L)', pg_temp.o(12))) || ':' || pg_temp.hold_n(12),
  'P0001|order_hold_rental|A rental item cannot be held for an order.|{"item_id":"06360000-0000-0000-0000-000000000f03"}:0',
  'H2: the hold function is refused for an approved order with a rental line');
select is(pg_temp.go('postgres', null, format($q$insert into public.stock_reservations (organization_id, item_id, warehouse_id, order_request_id, quantity) values (%L, %L, %L, %L, 1)$q$, :orgA::uuid, :iR::uuid, :whA::uuid, pg_temp.o(12))),
  'P0001|order_hold_rental|A rental item cannot be held for an order.|{"item_id":"06360000-0000-0000-0000-000000000f03"}',
  'H3: a hold row for an order on a rental item is refused for the owner');
select is(pg_temp.go('service_role', null, format($q$insert into public.stock_reservations (organization_id, item_id, warehouse_id, order_request_id, quantity) values (%L, %L, %L, %L, 1)$q$, :orgA::uuid, :iR::uuid, :whA::uuid, pg_temp.o(12))),
  'P0001|order_hold_rental|A rental item cannot be held for an order.|{"item_id":"06360000-0000-0000-0000-000000000f03"}',
  'H4: and for the service role');
select is(pg_temp.go('postgres', null, format($q$insert into public.stock_reservations (organization_id, item_id, warehouse_id, order_request_id, quantity) values (%L, %L, %L, %L, 1)$q$, :orgA::uuid, :iN::uuid, :whA::uuid, pg_temp.o(12))),
  'ok', 'H5: a hold row for an order on an ordinary item is accepted');
select is(pg_temp.go('postgres', null, format($q$insert into public.stock_reservations (organization_id, item_id, warehouse_id, quantity) values (%L, %L, %L, 1)$q$, :orgA::uuid, :iR::uuid, :whA::uuid)),
  'ok', 'H6: a hold with no order on a rental item is accepted (the rule is about order holds)');

create function pg_temp.rh(p_rental uuid) returns text language sql as $$
  select count(*)::text from public.stock_reservations where rental_id = p_rental and released_at is null $$;
select pg_temp.row_ok('authenticated', :mgr,
  format($q$select public.create_rental(%L, null, 'Borrower One', null, now() + interval '3 days', null,
            jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 2)))::text$q$, :whA::uuid, :iRent::uuid)) as "rent1" \gset
select is(
  (:'rent1' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')::text || ':'
  || (select count(*)::text from public.stock_reservations where rental_id = :'rent1'::uuid and order_request_id is null and released_at is null),
  'true:1', 'H7: Rentals holds its own item for a rental through create_rental (a hold with a rental and no order)');
select is(pg_temp.row_ok('authenticated', :mgr, format($q$select public.return_rental(%L, 'back')$q$, :'rent1'::uuid)) || ':' || pg_temp.rh(:'rent1'::uuid),
  'returned:0', 'H8: returning the rental releases its hold');
select pg_temp.row_ok('authenticated', :mgr,
  format($q$select public.create_rental(%L, null, 'Borrower Two', null, now() + interval '3 days', null,
            jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 1)))::text$q$, :whA::uuid, :iRent::uuid)) as "rent2" \gset
select is(pg_temp.row_ok('authenticated', :mgr, format($q$select public.cancel_rental(%L, 'changed')$q$, :'rent2'::uuid)) || ':' || pg_temp.rh(:'rent2'::uuid),
  'cancelled:0', 'H9: cancelling a rental releases its hold');

create function pg_temp.sti(p uuid) returns text language sql as $$ select status from public.order_requests where id = p $$;
-- ═══ X. Replacement orders: no exemption ═══════════════════════════════════
select pg_temp.mk(:mgr, :oK1, pg_temp.xbody(:lK1, 1, jsonb_build_object('itemId', :gL))) as "rA" \gset
select pg_temp.err(pg_temp.approve(:mgr, :'rA', pg_temp.xdec(:'rA'))) as "rAok" \gset
select coalesce(pg_temp.live(:'rA'), '00000000-0000-0000-0000-000000000000'::uuid) as "oA" \gset
select is(:'rAok' || ':' || (select o.status || ':' || (select count(*) from public.order_request_lines l where l.order_request_id = o.id)
                              from public.order_requests o where o.id = :'oA')
          || ':' || pg_temp.holds(:'oA'),
  'ok:approved:1:1', 'X1: an ordinary return exchange issues its replacement order and approves it with its hold');
select pg_temp.err(pg_temp.rpc('authenticated', :mgr,
         format($q$select public.release_return_replacement_early(%L, %L, 'Customer is here today.')$q$, :'rA', :'oA'))) as "rArel" \gset
select is(:'rArel' || ':' || pg_temp.write_as('authenticated', :mgr,
            format($q$update public.order_requests set status = 'pick_slip_generated', pick_slip_generated_by = %L where id = %L$q$, :mgr::uuid, :'oA'::uuid))
          || ':' || pg_temp.sti(:'oA'::uuid),
  'ok:ok:1:pick_slip_generated', 'X2: and the ordinary replacement, released, goes on to its pick slip');

-- A replacement order is an order: its item made a rental after it was
-- issued, its pick slip is refused like any other.
select pg_temp.mk(:mgr, :oK3, pg_temp.xbody(:lK3, 1, jsonb_build_object('itemId', :gL))) as "rC" \gset
select pg_temp.err(pg_temp.approve(:mgr, :'rC', pg_temp.xdec(:'rC'))) as "rCok" \gset
select coalesce(pg_temp.live(:'rC'), '00000000-0000-0000-0000-000000000000'::uuid) as "oC" \gset
select pg_temp.err(pg_temp.rpc('authenticated', :mgr,
         format($q$select public.release_return_replacement_early(%L, %L, 'Customer is here today.')$q$, :'rC', :'oC'))) as "rCrel" \gset
update public.inventory_items set is_rental = true where id = :gL;
select is(:'rCok' || ':' || :'rCrel' || ':' || pg_temp.go('authenticated', :mgr,
            format($q$update public.order_requests set status = 'pick_slip_generated', pick_slip_generated_by = %L where id = %L$q$, :mgr::uuid, :'oC'::uuid))
          || ':' || pg_temp.sti(:'oC'::uuid),
  'ok:ok:P0001|order_line_rental|An order with a rental item cannot be approved.|{"item_id":"06360000-0000-0000-0000-000000000e03"}:approved',
  'X3: a replacement order whose item was made a rental afterwards is refused its pick slip (no exemption for replacement orders)');

-- The exchange approval itself checks the exchange item, so an item made a
-- rental after the request is refused there and no replacement is issued.
select pg_temp.mk(:mgr, :oK2, pg_temp.xbody(:lK2, 1, jsonb_build_object('itemId', :gX))) as "rB" \gset
update public.inventory_items set is_rental = true where id = :gX;
select is(pg_temp.err(pg_temp.approve(:mgr, :'rB', pg_temp.xdec(:'rB'))) || ':'
          || (select count(*)::text from public.order_requests where replacement_for_return_id = :'rB'::uuid),
  'P0001:exchange_item_not_eligible:0'::text,
  'X4: an exchange approved for an item made a rental after the request issues no replacement order');

-- ═══ W. What a refusal says, and what it leaves ═══════════════════════════
select is(
  (select (pg_temp.go('authenticated', :mgr, format('select public.approve_order_request(%L)', pg_temp.o(2))) ~* '(lent item|x0636)')::text
          || ':' || (pg_temp.go('postgres', null, format($q$update public.order_requests set status = 'approved' where id = %L$q$, pg_temp.o(18))) ~* '(lent item|x0636)')::text),
  'false:false',
  'W1: neither refusal names the item (its name or its SKU): the detail is the item id alone');
select is(pg_temp.go('service_role', null, format($q$insert into public.stock_reservations (organization_id, item_id, warehouse_id, quantity, rental_id)
                       select %L, %L, %L, 1, r.id from public.rentals r limit 1$q$, :orgA::uuid, :iRent::uuid, :whA::uuid)),
  'ok', 'W2: a hold for a rental (no order) on a rental item is accepted for the service role');

select * from finish();
rollback;
