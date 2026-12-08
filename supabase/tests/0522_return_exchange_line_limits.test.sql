-- supabase/tests/0522_return_exchange_line_limits.test.sql
-- pgTAP proof for migration 0522 (docket B21 part 13.15 and B109 part 1):
-- public.return_exchange_line_limits(order) tells the server how many units
-- of each handed-over line can still be exchanged.
--
--   S0  The fixture (passes before the migration too): a line's only unit
--       replaced and handed over under a return that was then cancelled; one
--       of a line's two units likewise; a line whose only unit is on an open
--       return; a line whose only unit was replaced that way and is now on
--       an open return only as well (its budget is below 0).
--   U1  Shape: one STABLE SECURITY DEFINER function, empty search_path, owned
--       by postgres, answering jsonb, run by its owner and the service role.
--   U2  No member and no signed-out caller may run it; the service role may.
--   U3  The used-up line answers 0 and its sibling line answers its 1.
--   U4  The partly used-up line answers 1 of its 2.
--   U5  A line whose only unit is on an open return answers 0; an untouched
--       line answers what was handed over; a line with nothing handed over
--       is left out.
--   U5b A line whose budget is below 0 answers 0, never a negative number.
--   U6  It agrees with return_exchange_options: every line that is offered
--       sizes has a limit above 0, and no line at 0 is offered sizes.
--   U7  An unknown order, a missing order id and an order with nothing
--       handed over answer [].
--   U8  The create is unchanged and agrees (passes before the migration
--       too): an exchange on the used-up line is refused for staff and for a
--       requester with 0 available; on the partly used-up line 2 is refused
--       with 1 available and 1 is accepted.
--   U9  For every handed-over line of the fixture the answer is the line
--       budget for no return, floored at 0, and there is one entry per such
--       line.
--   U10 The exact answer: an array of {exchangeable, orderRequestLineId} in
--       line id order, the count a plain JSON number.
--   U11 The bodies it stands on keep their md5 (passes before the migration
--       too): the line budget, the handed-over share, the requester options.
--   U12 The new body's md5.
--
-- Before the migration S0, U8 and U11 pass and the other eleven fail (the
-- function does not exist). With it all fourteen pass.
--
-- MUTATIONS (each run on a local stack; each fails the named lines):
--   M1  drop the floor at 0 (greatest)                       -> U5b, U9, U12
--   M2  ask the budget for a real return, not the nil uuid   -> U3, U4, U5,
--       U6, U9, U10, U12
--   M3  grant EXECUTE to authenticated                       -> U1, U2
--   M4  drop the handed-over filter                          -> U5, U7, U9,
--       U10, U12
--   M5  SECURITY INVOKER (the service role may not run the
--       budget, so every call is refused)                    -> U1, U3 to
--       U7, U9, U10
--
-- Roles: fixtures as the test superuser; every call through helpers that
-- switch role and claims (rpc / call_as / write_as kept, try_rpc undone).
-- begin/rollback: nothing leaks. Made-up data only. Namespace 05227000.

begin;

select plan(14);

\set orgA    '\'05227000-0000-0000-0000-00000000000a\''
\set mgr     '\'05227000-0000-0000-0000-0000000000a1\''
\set req     '\'05227000-0000-0000-0000-0000000000a2\''
\set whA     '\'05227000-0000-0000-0000-0000000000d1\''
\set r31C    '\'05227000-0000-0000-0000-000000000c31\''
\set r12B    '\'05227000-0000-0000-0000-000000000c12\''
\set grp     '\'05227000-0000-0000-0000-000000000a01\''
\set gS      '\'05227000-0000-0000-0000-000000000e01\''
\set gM      '\'05227000-0000-0000-0000-000000000e02\''
\set gL      '\'05227000-0000-0000-0000-000000000e03\''
\set oF      '\'05227000-0000-0000-0000-000000000101\''
\set oP      '\'05227000-0000-0000-0000-000000000102\''
\set oO      '\'05227000-0000-0000-0000-000000000103\''
\set oN      '\'05227000-0000-0000-0000-000000000104\''
\set oV      '\'05227000-0000-0000-0000-000000000105\''
\set lF      '\'05227000-0000-0000-0000-000000000201\''
\set lF2     '\'05227000-0000-0000-0000-000000000202\''
\set lP      '\'05227000-0000-0000-0000-000000000203\''
\set lO      '\'05227000-0000-0000-0000-000000000204\''
\set lO2     '\'05227000-0000-0000-0000-000000000205\''
\set lO3     '\'05227000-0000-0000-0000-000000000206\''
\set lN      '\'05227000-0000-0000-0000-000000000207\''
\set lV      '\'05227000-0000-0000-0000-000000000208\''
\set nobody  '\'05227000-0000-0000-0000-0000000009ff\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr, '0522-mgr@test.local', '{}'::jsonb),
  (:req, '0522-req@test.local', '{}'::jsonb)
  on conflict (id) do nothing;
-- An org insert enables the default modules (orders among them); returns is
-- off by default and is turned on here.
insert into public.organizations (id, name, slug) values
  (:orgA, '0522 Limits A', '0522-limits-a');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :mgr, 'manager', now()),
  (:orgA, :req, 'staff',   now());
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:orgA, 'returns', true, 'optional', '{}'::jsonb)
on conflict (organization_id, module_id) do update set enabled = true;
-- The 0188 trigger creates Staging and Unplaced for the warehouse.
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, '0522 Main', 'WH-0522A', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary, charter_id) values
  (:orgA, :req, :whA, true, null);
insert into public.locations (id, organization_id, warehouse_id, name, type, kind, created_at) values
  (:r31C, :orgA, :whA, '31-C', 'shelf', 'rack', now() - interval '60 minutes'),
  (:r12B, :orgA, :whA, '12-B', 'shelf', 'rack', now() - interval '59 minutes');
insert into public.product_groups (id, organization_id, name, group_key, default_counting_unit, status) values
  (:grp, :orgA, 'Walk Limit Shirt', '0522|walk limit shirt', 'each', 'active');
-- Single-rack items seed their holding at primary_location_id (the seed
-- trigger). No item carries a reorder point.
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, unit_cost, status, tracking_type,
   primary_location_id, group_id, variant_size, variant_key) values
  (:gS, :orgA, :whA, '0522-S', 'Walk Limit Shirt', 5, 7, 'active', 'none', :r12B, :grp, 'S', 'S'),
  (:gM, :orgA, :whA, '0522-M', 'Walk Limit Shirt', 5, 7, 'active', 'none', :r31C, :grp, 'M', 'M'),
  (:gL, :orgA, :whA, '0522-L', 'Walk Limit Shirt', 5, 7, 'active', 'none', :r12B, :grp, 'L', 'L');

-- Handed-over originals, by the superuser (the insert guard holds API roles
-- only; the transition trigger fires on UPDATE only).
insert into public.order_requests
  (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type) values
  (:oF, :orgA, :whA, 'completed', 'internal', :req, 'Req Person', 'pickup'),
  (:oP, :orgA, :whA, 'completed', 'internal', :req, 'Req Person', 'pickup'),
  (:oO, :orgA, :whA, 'completed', 'internal', :req, 'Req Person', 'pickup'),
  (:oN, :orgA, :whA, 'approved',  'internal', :req, 'Req Person', 'pickup'),
  (:oV, :orgA, :whA, 'completed', 'internal', :req, 'Req Person', 'pickup');
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled) values
  (:lF,  :oF, :gM, 1, 1),
  (:lF2, :oF, :gS, 1, 1),
  (:lP,  :oP, :gM, 2, 2),
  (:lO,  :oO, :gM, 1, 1),
  (:lO2, :oO, :gS, 2, 2),
  (:lO3, :oO, :gL, 1, 0),
  (:lN,  :oN, :gM, 3, 0),
  (:lV,  :oV, :gM, 1, 1);

-- ══ Helpers (the 0397 file's, unchanged in shape) ═════════════════════════
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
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
    return jsonb_build_object('error', v_state, 'hint', pg_temp.hint(v_hint), 'message', v_msg, 'detail', v_detail);
  end;
  return coalesce(v, 'null'::jsonb);
end $$;
-- One call, then ALWAYS undone.
create function pg_temp.try_rpc(p_as text, p_sub uuid, p_sql text)
returns jsonb language plpgsql as $$
declare v jsonb; v_state text; v_msg text; v_hint text; v_detail text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XX522', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text,
                            v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  end;
  if v_state = 'XX522' then
    return coalesce(v, 'null'::jsonb);
  end if;
  return jsonb_build_object('error', v_state, 'hint', pg_temp.hint(v_hint), 'message', v_msg, 'detail', v_detail);
end $$;
create function pg_temp.err(j jsonb) returns text language sql immutable as $$
  select case when j ? 'error' then (j->>'error') || ':' || coalesce(j->>'hint', '-') else 'ok' end
$$;
-- A refusal with the room the create found: 'P0001:exchange_already_sent:0'.
create function pg_temp.err_room(j jsonb) returns text language sql immutable as $$
  select pg_temp.err(j) || case when j->>'hint' = 'exchange_already_sent'
                                then ':' || ((j->>'detail')::jsonb->>'available') else '' end
$$;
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
create function pg_temp.xdec(p_rma uuid) returns jsonb language sql as $$
  select jsonb_build_object(
           'lines', (select jsonb_agg(jsonb_build_object('returnLineId', rl.id, 'disposition', 'restock',
                                                         'restock', jsonb_build_object('target', 'staging')))
                       from public.return_lines rl where rl.return_id = p_rma),
           'exchange', coalesce((select jsonb_agg(jsonb_build_object('exchangeLineId', xl.id, 'action', 'approve'))
                                   from public.return_exchange_lines xl
                                  where xl.return_id = p_rma and xl.status = 'requested'), '[]'::jsonb))
$$;
create function pg_temp.rev(p_rma uuid) returns integer language sql as $$
  select coalesce(max(d.revision), 0)::integer from public.return_decisions d
   where d.return_id = p_rma and d.kind in ('approved', 'replacement_changed', 'replacement_cancelled', 'cancelled')
$$;
create function pg_temp.live(p_rma uuid) returns uuid language sql as $$
  select o.id from public.order_requests o
   where o.replacement_for_return_id = p_rma and o.status not in ('cancelled', 'denied')
$$;
create function pg_temp.pick(p_sub uuid, p_order uuid) returns text language plpgsql as $$
declare v text;
begin
  v := pg_temp.write_as('authenticated', p_sub,
         format($q$update public.order_requests set status = 'pick_slip_generated', pick_slip_generated_by = %L where id = %L$q$,
                p_sub, p_order));
  if v <> 'ok:1' then
    return v;
  end if;
  return pg_temp.call_as('authenticated', p_sub, format('select (public.complete_picking(%L)).status', p_order));
end $$;
create function pg_temp.stage(p_sub uuid, p_order uuid) returns text language plpgsql as $$
declare v text;
begin
  v := pg_temp.call_as('authenticated', p_sub, format('select (public.generate_order_packing_slips(%L)).status', p_order));
  if v <> 'packing_slip_generated' then
    return v;
  end if;
  return pg_temp.write_as('authenticated', p_sub,
           format($q$update public.order_requests set status = 'staged_for_pickup', staged_by = %L where id = %L$q$, p_sub, p_order));
end $$;
-- 0397's F1 sequence as the manager: p_qty of the line's units exchanged for
-- p_item, approved, released early (the in-person preset), picked, staged
-- and signed (handed over in full), then the return cancelled with the
-- original not back: the customer kept those units.
create function pg_temp.replaced_then_cancelled(p_order uuid, p_line uuid, p_qty numeric, p_item uuid)
returns text language plpgsql as $$
declare
  c_mgr constant uuid := '05227000-0000-0000-0000-0000000000a1';
  v_rma text; v_live uuid; v_out text; j jsonb;
begin
  v_rma := pg_temp.mk(c_mgr, p_order, pg_temp.xbody(p_line, p_qty, jsonb_build_object('itemId', p_item)));
  if v_rma !~ '^[0-9a-f-]{36}$' then
    return 'create ' || v_rma;
  end if;
  j := pg_temp.rpc('authenticated', c_mgr,
                   format('select public.approve_return(%L, %s, %L::jsonb, false)', v_rma, pg_temp.rev(v_rma::uuid),
                          pg_temp.xdec(v_rma::uuid)));
  if j ? 'error' then
    return 'approve ' || pg_temp.err(j);
  end if;
  j := pg_temp.rpc('authenticated', c_mgr,
                   format($q$select public.release_return_replacement_early(%L, %L, 'Customer is completing an in-person exchange today.')$q$,
                          v_rma, pg_temp.live(v_rma::uuid)));
  if j ? 'error' then
    return 'release ' || pg_temp.err(j);
  end if;
  v_live := pg_temp.live(v_rma::uuid);
  v_out := pg_temp.pick(c_mgr, v_live) || '/' || pg_temp.stage(c_mgr, v_live) || '/'
        || pg_temp.call_as('authenticated', c_mgr,
                           format($q$select (public.confirm_physical_signature(%L, 'Walk tester')).status$q$, v_live));
  j := pg_temp.rpc('authenticated', c_mgr,
                   format($q$select public.cancel_return(%L, %s, 'Original not returned')$q$, v_rma, pg_temp.rev(v_rma::uuid)));
  return v_out || ':' || coalesce(j->>'status', pg_temp.err(j));
end $$;
-- The function under test as the service role: its answer when it is an
-- array, else null (so a missing function fails a line, never passes one).
create function pg_temp.limits(p_order uuid) returns jsonb language plpgsql as $$
declare j jsonb;
begin
  j := pg_temp.rpc('service_role', null, format('select public.return_exchange_line_limits(%L)', p_order));
  return case when jsonb_typeof(j) = 'array' then j end;
end $$;
create function pg_temp.name_of(p_line text) returns text language sql immutable as $$
  select case p_line
           when '05227000-0000-0000-0000-000000000201' then 'lF'
           when '05227000-0000-0000-0000-000000000202' then 'lF2'
           when '05227000-0000-0000-0000-000000000203' then 'lP'
           when '05227000-0000-0000-0000-000000000204' then 'lO'
           when '05227000-0000-0000-0000-000000000205' then 'lO2'
           when '05227000-0000-0000-0000-000000000206' then 'lO3'
           when '05227000-0000-0000-0000-000000000207' then 'lN'
           when '05227000-0000-0000-0000-000000000208' then 'lV'
           else 'other' end
$$;
-- 'lF=0,lF2=1' in line id order; 'none' for an empty answer, null for none.
create function pg_temp.show(p_limits jsonb) returns text language sql immutable as $$
  select case when p_limits is null then null
              else coalesce((select string_agg(pg_temp.name_of(e->>'orderRequestLineId') || '=' || (e->>'exchangeable'),
                                               ',' order by e->>'orderRequestLineId')
                               from jsonb_array_elements(p_limits) e), 'none') end
$$;

-- Statement discipline (as 0396): a write a later check depends on runs in
-- its OWN statement, and every check reads in a later statement.

-- ══ S0. The fixture ═══════════════════════════════════════════════════════
-- lF: its only unit replaced and handed over, the return then cancelled.
select pg_temp.replaced_then_cancelled(:oF, :lF, 1, :gL) as "sF" \gset
-- lP: one of its two units likewise.
select pg_temp.replaced_then_cancelled(:oP, :lP, 1, :gL) as "sP" \gset
-- lO: its only unit on an open return (return only, still requested).
select pg_temp.mk(:mgr, :oO, pg_temp.xbody(:lO, 1)) as "rO" \gset
-- lV: its only unit replaced and handed over under a cancelled return, and
-- then put on an open return only: the unit is claimed twice, so the line
-- budget is -1.
select pg_temp.replaced_then_cancelled(:oV, :lV, 1, :gL) as "sV" \gset
select pg_temp.mk(:mgr, :oV, pg_temp.xbody(:lV, 1)) as "rV" \gset
select is(
  :'sF' || ' | ' || :'sP' || ' | '
  || coalesce((select r.status from public.returns r where r.id::text = :'rO'), :'rO') || ' | '
  || :'sV' || '+' || coalesce((select r.status from public.returns r where r.id::text = :'rV'), :'rV')
  || ' budget ' || trim_scale(public._return_exchange_line_budget('00000000-0000-0000-0000-000000000000'::uuid, :lV))::text,
  'picking_complete/ok:1/completed:cancelled | picking_complete/ok:1/completed:cancelled | requested | '
  || 'picking_complete/ok:1/completed:cancelled+requested budget -1',
  'S0: the fixture: a line''s only unit, and one of another line''s two, replaced and handed over under returns that were then cancelled; a third line''s only unit on an open return; a fourth line''s only unit replaced that way and then put on an open return only (budget -1)');

-- ══ U1, U2. Shape and who may run it ══════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || ':' || p.provolatile::text || ':' || p.prosecdef::text || ':'
                     || coalesce(array_to_string(p.proconfig, ';'), '') || ':' || pg_get_userbyid(p.proowner) || ':'
                     || pg_get_function_result(p.oid) || ':'
                     || (select string_agg(case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, '+'
                                           order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
                           from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                          where a.privilege_type = 'EXECUTE'), ',')
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'return_exchange_line_limits'),
  'return_exchange_line_limits(uuid):s:true:search_path="":postgres:jsonb:postgres+service_role',
  'U1: return_exchange_line_limits is one STABLE SECURITY DEFINER function with an empty search_path, owned by postgres, answering jsonb, run by its owner and the service role only (Mutations M3, M5)');
select is(
  split_part(pg_temp.call_as('authenticated', :mgr, format('select public.return_exchange_line_limits(%L)::text', :oF)), ':', 1)
  || ',' || split_part(pg_temp.call_as('authenticated', :req, format('select public.return_exchange_line_limits(%L)::text', :oF)), ':', 1)
  || ',' || split_part(pg_temp.call_as('anon', null, format('select public.return_exchange_line_limits(%L)::text', :oF)), ':', 1)
  || ',' || coalesce(has_function_privilege('authenticated', to_regprocedure('public.return_exchange_line_limits(uuid)'), 'EXECUTE')::text, 'missing')
  || ',' || coalesce(has_function_privilege('anon', to_regprocedure('public.return_exchange_line_limits(uuid)'), 'EXECUTE')::text, 'missing')
  || ',' || coalesce(has_function_privilege('service_role', to_regprocedure('public.return_exchange_line_limits(uuid)'), 'EXECUTE')::text, 'missing'),
  '42501,42501,42501,false,false,true',
  'U2: a manager, the order''s own requester and a signed-out caller are refused (42501); only the service role holds EXECUTE (Mutation M3)');

-- ══ U3 to U5. The numbers ═════════════════════════════════════════════════
select is(
  pg_temp.show(pg_temp.limits(:oF)),
  'lF=0,lF2=1',
  'U3: a line whose only unit already got a replacement under a cancelled return has 0 left to exchange, and the order''s other line still has its 1 (Mutation M2)');
select is(
  pg_temp.show(pg_temp.limits(:oP)),
  'lP=1',
  'U4: a line of 2 with one unit replaced under a cancelled return has 1 left to exchange (Mutation M2)');
select is(
  pg_temp.show(pg_temp.limits(:oO)),
  'lO=0,lO2=2',
  'U5: a line whose only unit is on an open return has 0 left, an untouched line has everything handed over, and a line with nothing handed over is left out (Mutation M4)');
select is(
  pg_temp.show(pg_temp.limits(:oV)),
  'lV=0',
  'U5b: a line whose budget is below 0 (its unit kept under a cancelled return and now on an open return only) answers 0, never a negative number (Mutation M1)');

-- ══ U6. Agreement with the requester options ══════════════════════════════
select is(
  (select string_agg(o.tag || ':'
                     || coalesce((select string_agg(pg_temp.name_of(g->>'orderRequestLineId'), '+' order by g->>'orderRequestLineId')
                                    from jsonb_array_elements(pg_temp.rpc('service_role', null,
                                           format('select public.return_exchange_options(%L)', o.id))) g), 'none')
                     || '/'
                     || coalesce((select string_agg(pg_temp.name_of(e->>'orderRequestLineId'), '+' order by e->>'orderRequestLineId')
                                    from jsonb_array_elements(pg_temp.limits(o.id)) e
                                   where (e->>'exchangeable')::numeric > 0), 'none'),
                     ' ' order by o.id)
     from (values ('oF', :oF::uuid), ('oP', :oP::uuid), ('oO', :oO::uuid)) o(tag, id)),
  'oF:lF2/lF2 oP:lP/lP oO:lO2/lO2',
  'U6: order by order, the lines return_exchange_options offers sizes for are lines with a limit above 0, and no line at 0 is offered sizes');

-- ══ U7. Nothing to say ════════════════════════════════════════════════════
select is(
  pg_temp.call_as('service_role', null, format('select public.return_exchange_line_limits(%L)::text', :nobody))
  || ',' || pg_temp.call_as('service_role', null, 'select public.return_exchange_line_limits(null)::text')
  || ',' || pg_temp.call_as('service_role', null, format('select public.return_exchange_line_limits(%L)::text', :oN)),
  '[],[],[]',
  'U7: an unknown order, a missing order id and an order with nothing handed over answer an empty list (Mutation M4)');

-- ══ U8. The create is unchanged, and agrees ═══════════════════════════════
select is(
  pg_temp.err_room(pg_temp.try_rpc('authenticated', :mgr,
       format('select public.create_return_request(%L, %L::jsonb, gen_random_uuid())', :oF,
              pg_temp.xbody(:lF, 1, jsonb_build_object('itemId', :gL)))))
  || ' | ' || pg_temp.err_room(pg_temp.try_rpc('service_role', null,
       format($q$select public.create_requester_return_request(%L, %L::jsonb, gen_random_uuid(), '{"channel":"token"}'::jsonb)$q$, :oF,
              jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('orderRequestLineId', :lF, 'quantity', 1,
                                                                               'exchange', jsonb_build_object('note', 'Bigger please'))))::text)))
  || ' | ' || pg_temp.err_room(pg_temp.try_rpc('authenticated', :mgr,
       format('select public.create_return_request(%L, %L::jsonb, gen_random_uuid())', :oP,
              pg_temp.xbody(:lP, 2, jsonb_build_object('itemId', :gL, 'quantity', 2)))))
  || ' | ' || pg_temp.err_room(pg_temp.try_rpc('authenticated', :mgr,
       format('select public.create_return_request(%L, %L::jsonb, gen_random_uuid())', :oP,
              pg_temp.xbody(:lP, 2, jsonb_build_object('itemId', :gL, 'quantity', 1))))),
  'P0001:exchange_already_sent:0 | P0001:exchange_already_sent:0 | P0001:exchange_already_sent:1 | ok',
  'U8: the create still decides: an exchange on the used-up line is refused for staff and for a requester with 0 available; on the partly used-up line 2 is refused with 1 available and 1 is accepted');

-- ══ U9. The number is the line budget for no return, floored at 0 ═════════
select is(
  (select count(*)::text || ':' || count(*) filter (where x.got is not null and x.got = x.want)::text
     from (select l.id,
                  trim_scale(greatest(public._return_exchange_line_budget('00000000-0000-0000-0000-000000000000'::uuid, l.id), 0)) as want,
                  (select (e->>'exchangeable')::numeric
                     from jsonb_array_elements(pg_temp.limits(l.order_request_id)) e
                    where e->>'orderRequestLineId' = l.id::text) as got
             from public.order_request_lines l
            where l.order_request_id in (:oF, :oP, :oO, :oN, :oV) and l.quantity_fulfilled > 0) x)
  || ' of '
  || (select coalesce(sum(jsonb_array_length(pg_temp.limits(o.id))), 0)::text
        from (values (:oF::uuid), (:oP::uuid), (:oO::uuid), (:oN::uuid), (:oV::uuid)) o(id)),
  '6:6 of 6',
  'U9: every handed-over line of the five orders has one entry, equal to _return_exchange_line_budget for no return floored at 0, and there are no other entries (Mutation M1)');

-- ══ U10. The exact answer ═════════════════════════════════════════════════
select is(
  pg_temp.call_as('service_role', null, format('select public.return_exchange_line_limits(%L)::text', :oO)),
  format('[{"exchangeable": 0, "orderRequestLineId": "%s"}, {"exchangeable": 2, "orderRequestLineId": "%s"}]', :lO, :lO2),
  'U10: the answer is a list of {exchangeable, orderRequestLineId} in line id order, the count a plain number with no trailing zeros (Mutation M4)');

-- ══ U11, U12. The bodies ══════════════════════════════════════════════════
select is(
  (select string_agg(x.sig || '=' || coalesce(md5(p.prosrc), 'missing'), ',' order by x.n)
     from (values (1, 'public._return_exchange_line_budget(uuid,uuid)'),
                  (2, 'public._return_exchange_fulfilled(uuid)'),
                  (3, 'public.return_exchange_options(uuid)')) x(n, sig)
     left join pg_proc p on p.oid = to_regprocedure(x.sig)),
  'public._return_exchange_line_budget(uuid,uuid)=a19c4994d724a227dfbb5d35b7f0d7c0,'
  || 'public._return_exchange_fulfilled(uuid)=dc2e72b4986dca15bb400e22cc140ab6,'
  || 'public.return_exchange_options(uuid)=fc8becfb40a84ff7746522e8c5f01838',
  'U11: the bodies the limits stand on keep their md5: the line budget, the handed-over share it reads, and the requester options it must agree with');
select is(
  (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.return_exchange_line_limits(uuid)')),
  '786e7655982afbd52d9fc9272665028b',
  'U12: the new function''s body is the one migration 0522 states (Mutations M1, M2)');

select * from finish();

rollback;
