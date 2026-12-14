-- supabase/tests/0613_order_and_return_actions_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0613: approve_order_request, approve_partial,
-- complete_picking, complete_picking_with_racks, approve_return,
-- receive_return, create_return_request and apply_level_delta refuse a session that has not met its account's
-- sign-in factors. Each function starts with
--     if not gate.session_meets_mfa() then
--       raise exception 'Enter your authenticator code to continue.'
--         using errcode = '42501', hint = 'aal2_required';
--     end if;
-- and is otherwise the body the previous migration left (0499, 0394, 0373).
-- Signature, language, SECURITY DEFINER, settings, owner, comment and grants
-- are unchanged.
--
-- NUMBER: no check reads 0613. The preflight and the post-check are found by
-- their tags ($code_pre$, $code_post$) in the statements the CLI recorded for
-- the migration's name (order_and_return_actions_need_the_authenticator_code).
--
-- Run against the state without the migration the behaviour and structure
-- checks fail and the replays report no recorded statement.
--
-- Personas (organization A; an owner passes every inner check of the eight):
--   enr     owner with a verified factor          (refused at aal1)
--   nof     owner with no factor                  (passes at aal1)
--   unv     owner whose only factor is unverified (passes at aal1)
--   out     not a member of A, with a verified factor
-- and the service role, anon, and an authenticated token with no account.
--
-- R.  Behaviour, one call per check, ALWAYS undone (pg_temp.call): the
--     answer is 'ok' (the work was done), or ERR:<sqlstate>:<hint>:<message>.
--       R1  enrolled, aal1: refused 42501 aal2_required with the sentence
--       R2  enrolled, no aal claim: the same
--       R3  enrolled, aal2: ok
--       R4  no factor, aal1: ok
--       R5  only an unverified factor, aal1: ok
--       R6  the service role (no account): the function's own answer, as before
--       R7  anon and an authenticated token with no account: as before
--       R8  an enrolled outsider at aal1: the code refusal comes first
--       R9  the same outsider at aal2: each function's own answer
-- I.  A call made inside the database: a return approval that issues a
--     replacement (approve_return calling approve_partial): refused at the
--     first call for an enrolled aal1 account, done at aal2 and for an
--     account with no factor.
-- M.  Mutation: with the added block taken out of each live function
--     (undone), the enrolled aal1 account is no longer refused, so R1 comes
--     from that block.
-- H.  Structure: the eight new bodies (md5), each equal to its old body
--     (md5) once the block is taken out, the block first, posture, ACL and
--     comment unchanged, the helper unchanged, one overload each.
-- A.  The migration's own preflight and post-check replayed from the recorded
--     statements.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every call runs through pg_temp.call,
-- which sets the role and the claims with set_config inside a subtransaction
-- and ALWAYS undoes it. Synthetic ids and example.test addresses only.
-- Namespace 06130000. begin/rollback: nothing leaks.

begin;
select plan(56);

\set orgA   '\'06130000-0000-4000-8000-0000000000a0\''
\set enr    '\'06130000-0000-4000-8000-000000000901\''
\set nof    '\'06130000-0000-4000-8000-000000000902\''
\set unv    '\'06130000-0000-4000-8000-000000000903\''
\set out    '\'06130000-0000-4000-8000-000000000904\''
\set whA    '\'06130000-0000-4000-8000-0000000001a1\''
\set itA    '\'06130000-0000-4000-8000-0000000003a1\''
\set itX    '\'06130000-0000-4000-8000-0000000003a2\''
\set oP1    '\'06130000-0000-4000-8000-000000000b01\''
\set oP2    '\'06130000-0000-4000-8000-000000000b02\''
\set oSl    '\'06130000-0000-4000-8000-000000000b03\''
\set oDn    '\'06130000-0000-4000-8000-000000000b04\''
\set lP1    '\'06130000-0000-4000-8000-000000000c01\''
\set lP2    '\'06130000-0000-4000-8000-000000000c02\''
\set lSl    '\'06130000-0000-4000-8000-000000000c03\''
\set lDn    '\'06130000-0000-4000-8000-000000000c04\''

-- ── Fixtures (superuser) ────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:enr, 'code-enr@example.test', '{}'::jsonb),
  (:nof, 'code-nof@example.test', '{}'::jsonb),
  (:unv, 'code-unv@example.test', '{}'::jsonb),
  (:out, 'code-out@example.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, phone) values
  ('06130000-0000-4000-8000-000000000a01', :enr, 'code enr', 'totp', 'verified',   now(), now(), null),
  ('06130000-0000-4000-8000-000000000a02', :unv, 'code unv', 'totp', 'unverified', now(), now(), null),
  ('06130000-0000-4000-8000-000000000a03', :out, 'code out', 'totp', 'verified',   now(), now(), null);
insert into public.organizations (id, name, slug) values (:orgA, 'Code Probe A', 'code-probe-a');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :enr, 'owner', now()), (:orgA, :nof, 'owner', now()), (:orgA, :unv, 'owner', now());
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:orgA, 'returns', true, 'optional', '{}'::jsonb)
on conflict (organization_id, module_id) do update set enabled = true;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'Code Probe WH', 'CODEWH', 'active');
select public.ensure_warehouse_placement_locations(:whA) as "ensA" \gset
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:itA, :orgA, :whA, 'CODE-A', 'Code probe item', 100, 'active', 'none'),
  (:itX, :orgA, :whA, 'CODE-X', 'Code probe replacement', 100, 'active', 'none');
-- Orders at their status, inserted by the superuser (the insert guard holds
-- API roles only; the transition trigger fires on UPDATE only).
insert into public.order_requests
  (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type, approved_by, approved_at) values
  (:oP1, :orgA, :whA, 'pending_approval',    'internal', :nof, 'Code Person', 'pickup', null, null),
  (:oP2, :orgA, :whA, 'pending_approval',    'internal', :nof, 'Code Person', 'pickup', null, null),
  (:oSl, :orgA, :whA, 'pick_slip_generated', 'internal', :nof, 'Code Person', 'pickup', :nof, now()),
  (:oDn, :orgA, :whA, 'completed',           'internal', :nof, 'Code Person', 'pickup', :nof, now());
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled) values
  (:lP1, :oP1, :itA, 2, 0), (:lP2, :oP2, :itA, 2, 0), (:lSl, :oSl, :itA, 2, 0), (:lDn, :oDn, :itA, 9, 9);

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- A setup call that STAYS (the fixtures of the return functions), made as p_sub
-- (an account with no factor), returning the first column of its one row.
create function pg_temp.setup_call(p_sub uuid, p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', p_sub::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', p_sub)::text, true);
  perform set_config('role', 'authenticated', true);
  execute p_sql into v;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $f$;
create function pg_temp.rbody(p_line uuid, p_qty numeric, p_exchange jsonb default null) returns jsonb language sql immutable as $f$
  select jsonb_build_object('reasonCode', 'other', 'itemIsHere', false,
           'lines', jsonb_build_array(jsonb_build_object('orderRequestLineId', p_line, 'quantity', p_qty, 'disposition', 'restock')
                                      || case when p_exchange is null then '{}'::jsonb
                                              else jsonb_build_object('exchange', p_exchange) end))
$f$;
create function pg_temp.rdec(p_rma uuid) returns jsonb language sql as $f$
  select jsonb_build_object(
           'lines', (select jsonb_agg(jsonb_build_object('returnLineId', rl.id, 'disposition', 'restock',
                                                         'restock', jsonb_build_object('target', 'staging')))
                       from public.return_lines rl where rl.return_id = p_rma),
           'exchange', coalesce((select jsonb_agg(jsonb_build_object('exchangeLineId', xl.id, 'action', 'approve'))
                                   from public.return_exchange_lines xl
                                  where xl.return_id = p_rma and xl.status = 'requested'), '[]'::jsonb))
$f$;
create function pg_temp.rrev(p_rma uuid) returns integer language sql as $f$
  select coalesce(max(d.revision), 0)::integer from public.return_decisions d
   where d.return_id = p_rma and d.kind in ('approved', 'replacement_changed', 'replacement_cancelled', 'cancelled')
$f$;

-- Three returns on the completed order, made as the owner with no factor:
-- rAp stays requested (approve_return), rRc is approved (receive_return), rXc
-- asks for an exchange (the replacement path of approve_return).
select pg_temp.setup_call(:nof, format('select (public.create_return_request(%L, %L::jsonb, %L)) ->> %L',
         '06130000-0000-4000-8000-000000000b04', pg_temp.rbody('06130000-0000-4000-8000-000000000c04', 1)::text,
         '06130000-0000-4000-8000-000000000e01', 'returnId')) as "rAp" \gset
select pg_temp.setup_call(:nof, format('select (public.create_return_request(%L, %L::jsonb, %L)) ->> %L',
         '06130000-0000-4000-8000-000000000b04', pg_temp.rbody('06130000-0000-4000-8000-000000000c04', 1)::text,
         '06130000-0000-4000-8000-000000000e02', 'returnId')) as "rRc" \gset
select pg_temp.setup_call(:nof, format('select (public.create_return_request(%L, %L::jsonb, %L)) ->> %L',
         '06130000-0000-4000-8000-000000000b04',
         pg_temp.rbody('06130000-0000-4000-8000-000000000c04', 1, jsonb_build_object('itemId', '06130000-0000-4000-8000-0000000003a2'))::text,
         '06130000-0000-4000-8000-000000000e03', 'returnId')) as "rXc" \gset
select pg_temp.setup_call(:nof, format('select (public.approve_return(%L, 0, %L::jsonb, false))::text',
         :'rRc', pg_temp.rdec(:'rRc'::uuid)::text)) as "rRcOut" \gset
select set_config('codes.lAp', (select id::text from public.return_lines where return_id = :'rAp'::uuid limit 1), false) as "c3",
       set_config('codes.rXc', :'rXc', false) as "c4",
       set_config('codes.decX', pg_temp.rdec(:'rXc'::uuid)::text, false) as "c5" \gset
-- One call of p_fn as p_as, signed in as p_sub (null: no account) with an aal
-- claim (null: none), ALWAYS undone. p_fn: aoreq approve_order_request, apart
-- approve_partial, cpick complete_picking, cprk complete_picking_with_racks, cret create_return_request, aret
-- approve_return, rret receive_return, alvl apply_level_delta; xret approve_return of a
-- return with an exchange (it issues the replacement order through approve_partial). 'ok' when the
-- work was done (read as the superuser), else ERR:<sqlstate>:<hint>:<message>.
create function pg_temp.call(p_fn text, p_as text, p_sub uuid, p_aal text) returns text language plpgsql as $f$
declare
  v_claims jsonb := jsonb_build_object('role', p_as);
  v_res text; v_state text; v_hint text; v_msg text; v_n0 bigint; v_s0 numeric;
begin
  if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
  if p_aal is not null then v_claims := v_claims || jsonb_build_object('aal', p_aal); end if;
  begin
    v_n0 := (select count(*) from public.returns where organization_id = '06130000-0000-4000-8000-0000000000a0');
    v_s0 := (select coalesce(sum(quantity), 0) from public.item_stock_levels where item_id = '06130000-0000-4000-8000-0000000003a1');
    if p_fn = 'alvl' then
      -- apply_level_delta answers a signed-in caller only inside a ledger call.
      perform set_config('stockpilot.ledger', pg_current_xact_id()::text, true);
    end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    if p_fn = 'aoreq' then
      perform public.approve_order_request('06130000-0000-4000-8000-000000000b01');
    elsif p_fn = 'apart' then
      perform public.approve_partial('06130000-0000-4000-8000-000000000b02');
    elsif p_fn = 'cpick' then
      perform public.complete_picking('06130000-0000-4000-8000-000000000b03');
    elsif p_fn = 'cprk' then
      perform public.complete_picking_with_racks('06130000-0000-4000-8000-000000000b03', null);
    elsif p_fn = 'cret' then
      perform public.create_return_request('06130000-0000-4000-8000-000000000b04',
        jsonb_build_object('reasonCode', 'other', 'itemIsHere', false, 'lines', jsonb_build_array(jsonb_build_object(
          'orderRequestLineId', '06130000-0000-4000-8000-000000000c04', 'quantity', 1, 'disposition', 'restock'))),
        gen_random_uuid());
    elsif p_fn = 'aret' then
      perform public.approve_return(current_setting('codes.rAp')::uuid, 0,
        jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('returnLineId', current_setting('codes.lAp')::uuid,
          'disposition', 'restock', 'restock', jsonb_build_object('target', 'staging'))), 'exchange', '[]'::jsonb), false);
    elsif p_fn = 'xret' then
      perform public.approve_return(current_setting('codes.rXc')::uuid, 0, current_setting('codes.decX')::jsonb, false);

    elsif p_fn = 'rret' then
      perform public.receive_return(current_setting('codes.rRc')::uuid);
    else
      perform public.apply_level_delta('06130000-0000-4000-8000-0000000003a1', 1, 'placed');
    end if;
    perform set_config('role', 'none', true);
    v_res := case p_fn
      when 'aoreq' then case when (select status from public.order_requests where id = '06130000-0000-4000-8000-000000000b01') = 'approved' then 'ok' else 'not done' end
      when 'apart' then case when (select status from public.order_requests where id = '06130000-0000-4000-8000-000000000b02') <> 'pending_approval' then 'ok' else 'not done' end
      when 'cpick' then case when (select status from public.order_requests where id = '06130000-0000-4000-8000-000000000b03') = 'picking_complete' then 'ok' else 'not done' end
      when 'cprk' then case when (select status from public.order_requests where id = '06130000-0000-4000-8000-000000000b03') = 'picking_complete' then 'ok' else 'not done' end
      when 'cret'  then case when (select count(*) from public.returns where organization_id = '06130000-0000-4000-8000-0000000000a0') = v_n0 + 1 then 'ok' else 'not done' end
      when 'aret'  then case when (select status from public.returns where id = current_setting('codes.rAp')::uuid) = 'approved' then 'ok' else 'not done' end
      when 'rret'  then case when (select status from public.returns where id = current_setting('codes.rRc')::uuid) = 'received' then 'ok' else 'not done' end
      when 'xret'  then case when exists (select 1 from public.order_requests where replacement_for_return_id = current_setting('codes.rXc')::uuid) then 'ok' else 'not done' end
      else              case when (select coalesce(sum(quantity), 0) from public.item_stock_levels where item_id = '06130000-0000-4000-8000-0000000003a1') = v_s0 + 1 then 'ok' else 'not done' end
    end;
    raise exception using errcode = 'XX613', message = v_res;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    if v_state = 'XX613' then return v_msg; end if;
    return 'ERR:' || v_state || ':' || coalesce(v_hint, '') || ':' || v_msg;
  end;
end $f$;

-- The same call for the eight functions, joined by ' | '.
create function pg_temp.call7(p_as text, p_sub uuid, p_aal text) returns text language sql as $f$
  select string_agg(pg_temp.call(k, p_as, p_sub, p_aal), ' | ' order by o)
    from unnest(array['aoreq', 'apart', 'cpick', 'cprk', 'cret', 'aret', 'rret', 'alvl']) with ordinality u(k, o)
$f$;
create function pg_temp.code1(p text) returns text language sql immutable as $f$
  select case when p like 'ERR:%' then split_part(p, ':', 1) || ':' || split_part(p, ':', 2) || ':' || split_part(p, ':', 3) else p end
$f$;
create function pg_temp.codes7(p_as text, p_sub uuid, p_aal text) returns text language sql as $f$
  select string_agg(pg_temp.code1(pg_temp.call(k, p_as, p_sub, p_aal)), ' | ' order by o)
    from unnest(array['aoreq', 'apart', 'cpick', 'cprk', 'cret', 'aret', 'rret', 'alvl']) with ordinality u(k, o)
$f$;

\set refusal 'ERR:42501:aal2_required:Enter your authenticator code to continue.'
select set_config('codes.rAp', :'rAp', false) as "c1", set_config('codes.rRc', :'rRc', false) as "c2" \gset

-- ── Baseline: the fixture is what the calls assume ──────────────────────────
select is(
  (select count(*) from public.returns where organization_id = :orgA)::text || '/'
  || (select string_agg(status, ',' order by status) from public.returns where organization_id = :orgA) || '/'
  || (select string_agg(status, ',' order by status) from public.order_requests where organization_id = :orgA),
  '3/approved,requested,requested/completed,pending_approval,pending_approval,pick_slip_generated',
  'F1: organization A holds three returns (one approved, two requested) and four orders at their statuses');


-- ══ R. Behaviour ═══════════════════════════════════════════════════════════
select is(pg_temp.call('aoreq', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1a: approve_order_request: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call('apart', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1b: approve_partial: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call('cpick', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1c: complete_picking: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call('cprk', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1d: complete_picking_with_racks: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call('cret', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1e: create_return_request: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call('aret', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1f: approve_return: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call('rret', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1g: receive_return: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call('alvl', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1h: apply_level_delta: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call7('authenticated', :enr, null),
  :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal',
  'R2: an enrolled account whose token has no aal claim counts as aal1: refused by all eight');
select is(pg_temp.call7('authenticated', :enr, 'aal2'), 'ok | ok | ok | ok | ok | ok | ok | ok',
  'R3: the same account at aal2 does the work in all eight');
select is(pg_temp.call7('authenticated', :nof, 'aal1'), 'ok | ok | ok | ok | ok | ok | ok | ok',
  'R4: an owner with no factor at aal1 does the work in all eight');
select is(pg_temp.call7('authenticated', :unv, 'aal1'), 'ok | ok | ok | ok | ok | ok | ok | ok',
  'R5: an owner whose only factor is unverified, at aal1, does the work in all eight');
select is(pg_temp.call7('service_role', null, null),
  'ERR:42501::unauthenticated | ERR:42501::unauthenticated | ERR:42501::unauthenticated | ERR:42501::unauthenticated | ERR:42501::permission denied for function create_return_request'
  || ' | ERR:42501::permission denied for function approve_return | ERR:42501::permission denied for function receive_return | ok',
  'R6: the service role (no account) gets each function''s own answer, none of them the code refusal: apply_level_delta does the work for it, the four order functions say unauthenticated, the three return functions were never granted to it');
select is(pg_temp.call7('anon', null, null),
  'ERR:42501::permission denied for function approve_order_request | ERR:42501::permission denied for function approve_partial'
  || ' | ERR:42501::permission denied for function complete_picking | ERR:42501::permission denied for function complete_picking_with_racks | ERR:42501::permission denied for function create_return_request'
  || ' | ERR:42501::permission denied for function approve_return | ERR:42501::permission denied for function receive_return'
  || ' | ERR:42501::permission denied for function apply_level_delta',
  'R7a: anon holds no EXECUTE on any of the eight: the same answer as before');
select is(pg_temp.call7('authenticated', null, 'aal1'),
  'ERR:42501::unauthenticated | ERR:42501::unauthenticated | ERR:42501::unauthenticated | ERR:42501::unauthenticated | ERR:42501:unauthenticated:unauthenticated'
  || ' | ERR:42501:unauthenticated:unauthenticated | ERR:42501:unauthenticated:unauthenticated | ok',
  'R7b: an authenticated token that carries no account reaches each function''s own answer (apply_level_delta, as for the service role, does the work): no code refusal');
select is(pg_temp.call7('authenticated', :out, 'aal1'),
  :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal',
  'R8: an enrolled account that is not a member, at aal1: the code refusal comes first in all eight');
select is(pg_temp.call7('authenticated', :out, 'aal2'),
  'ERR:P0002::order_request_not_found | ERR:P0002::order_request_not_found | ERR:P0002::order_request_not_found | ERR:P0002::order_request_not_found'
  || ' | ERR:P0002:order_not_found:order_not_found | ERR:P0002:return_not_found:return_not_found | ERR:P0002:return_not_found:return_not_found | ERR:42501::forbidden',
  'R9: the same outsider at aal2 gets each function''s own answer, so the check adds nothing after the code');
select is(
  (select count(*) from public.returns where organization_id = :orgA)::text || '/'
  || (select string_agg(status, ',' order by status) from public.order_requests where organization_id = :orgA)
  || '/' || (select coalesce(sum(quantity), 0) from public.item_stock_levels where item_id = :itA)::text,
  '3/completed,pending_approval,pending_approval,pick_slip_generated/100.0000',
  'R10: every call above was undone: the returns, the order statuses and the stock levels are as the fixture left them');

-- ══ I. Calls made inside the database ═══════════════════════════════════════
select is(pg_temp.call('xret', 'authenticated', :enr, 'aal1'), :'refusal',
  'I1: an enrolled account at aal1 is refused a return approval that issues a replacement (approve_return, which then calls approve_partial)');
select is(pg_temp.call('xret', 'authenticated', :enr, 'aal2'), 'ok',
  'I2: the same account at aal2 does it, so the nested call passes the check inside one request');
select is(pg_temp.call('xret', 'authenticated', :nof, 'aal1'), 'ok',
  'I3: an account with no factor does it at aal1');
select is(pg_temp.call('xret', 'service_role', null, null), 'ERR:42501::permission denied for function approve_return',
  'I4: the service role gets that call''s own answer as before (never the code refusal)');

-- ══ M. Mutation ════════════════════════════════════════════════════════════
-- The live function with the block taken out (re-created, ALWAYS undone), and
-- one enrolled aal1 call of it: the answer.
create function pg_temp.without_block(p_fn text, p_sig text) returns text language plpgsql as $f$
declare v text; v_def text := pg_get_functiondef(to_regprocedure(p_sig));
        v_block text := E'  if not gate.session_meets_mfa() then\n    raise exception ''Enter your authenticator code to continue.''\n      using errcode = ''42501'', hint = ''aal2_required'';\n  end if;\n';
begin
  if position(v_block in v_def) = 0 then return 'block not found'; end if;
  begin
    execute replace(v_def, v_block, '');
    v := pg_temp.call(p_fn, 'authenticated', '06130000-0000-4000-8000-000000000901', 'aal1');
    raise exception using errcode = 'XX9A7', message = 'undo';
  exception
    when sqlstate 'XX9A7' then null;
    when others then return 'ERR:' || sqlstate;
  end;
  return v;
end $f$;

select is(pg_temp.without_block('aoreq', 'public.approve_order_request(uuid)'), 'ok',
  'M1a: with the block taken out of approve_order_request (undone) the enrolled aal1 call goes through: R1a comes from the block');
select is(pg_temp.without_block('apart', 'public.approve_partial(uuid)'), 'ok',
  'M1b: with the block taken out of approve_partial (undone) the enrolled aal1 call goes through: R1b comes from the block');
select is(pg_temp.without_block('cpick', 'public.complete_picking(uuid)'), 'ok',
  'M1c: with the block taken out of complete_picking (undone) the enrolled aal1 call goes through: R1c comes from the block');
select is(pg_temp.without_block('cprk', 'public.complete_picking_with_racks(uuid,jsonb)'), 'ok',
  'M1d: with the block taken out of complete_picking_with_racks (undone) the enrolled aal1 call goes through: R1d comes from the block');
select is(pg_temp.without_block('cret', 'public.create_return_request(uuid,jsonb,uuid)'), 'ok',
  'M1e: with the block taken out of create_return_request (undone) the enrolled aal1 call goes through: R1e comes from the block');
select is(pg_temp.without_block('aret', 'public.approve_return(uuid,integer,jsonb,boolean)'), 'ok',
  'M1f: with the block taken out of approve_return (undone) the enrolled aal1 call goes through: R1f comes from the block');
select is(pg_temp.without_block('rret', 'public.receive_return(uuid)'), 'ok',
  'M1g: with the block taken out of receive_return (undone) the enrolled aal1 call goes through: R1g comes from the block');
select is(pg_temp.without_block('alvl', 'public.apply_level_delta(uuid,numeric,text)'), 'ok',
  'M1h: with the block taken out of apply_level_delta (undone) the enrolled aal1 call goes through: R1h comes from the block');

-- ══ H. Structure ═══════════════════════════════════════════════════════════
create temp table code_fn (k text primary key, sig regprocedure not null, old_md5 text not null, new_md5 text not null, comment_md5 text not null);
insert into code_fn (k, sig, old_md5, new_md5, comment_md5) values
  ('aoreq', 'public.approve_order_request(uuid)'::regprocedure,
   '96e1b3bac997a88e9ac7e230d14f43af', '44afdfe7c3952a7eea4a9bf39a90a203', '2d99a26967214db61d278756ae5f8032'),
  ('apart', 'public.approve_partial(uuid)'::regprocedure,
   '155e9e7985033b6030248760261a6a9c', 'e83771e70fc3a8448f3f7a541c60eb83', '4ab28cebd41c41d75b5e27b63209ddf7'),
  ('cpick', 'public.complete_picking(uuid)'::regprocedure,
   '5fa9ac1daa95f6d803287baf478c3f79', '3f70b04d8f684de1c162f7db2caf4ec3', '0ce6e221c2dd6e0550c3977b1d1275de'),
  ('cprk', 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure,
   'e0c4f78444e5e07789b529574216826f', 'e451f778cfba5b929daec7e59dd92488', '24d94847e7984ffb7095920886c720f0'),
  ('cret', 'public.create_return_request(uuid,jsonb,uuid)'::regprocedure,
   '36596e93f472b0f831a6a43bb316a294', '53174e1cc9d2afcc76c7f15e1d89adfb', 'c5d40b35e03c4eb5f014d02d031fcafa'),
  ('aret', 'public.approve_return(uuid,integer,jsonb,boolean)'::regprocedure,
   'edf25c49264c74d8597fa87d6260112b', 'd3f28b100754c129381f0fa0a783ac91', '0af8176a73d3c65a673d3f97897b02ec'),
  ('rret', 'public.receive_return(uuid)'::regprocedure,
   'c44f3942d4ae1028ed86e6ad305866d0', '02a0e576963fc41002094396eefff051', '818f96bf6505a07752aeec5cb401ec1d'),
  ('alvl', 'public.apply_level_delta(uuid,numeric,text)'::regprocedure,
   '7fcd9e854bc09f27ce0b09dbbd05d852', '0619a26c2255c3ccf69bcab3162e9364', '627ae82e5211f10ca9e5ede9723cdfe8');
create function pg_temp.block() returns text language sql immutable as $f$
  select E'  if not gate.session_meets_mfa() then\n    raise exception ''Enter your authenticator code to continue.''\n      using errcode = ''42501'', hint = ''aal2_required'';\n  end if;\n'
$f$;
-- Re-pinned by 0617: complete_picking and complete_picking_with_racks gain the items:update check 0617 adds after the warehouse check (md5 3f70b04d->f00b10fe, e451f778->bbaaee51); the helpers below take that check out where this file compares a body with 0613's (its test H2 proves it is the only change).
create function pg_temp.b0617() returns text language sql immutable as $f$
  select E'  -- The permission the web asks for this action: items:update, through\n  -- has_permission (a per-person or per-role setting applies), as well as\n  -- the warehouse access above.\n  if not public.has_permission(v_req.organization_id, ''items:update'') then\n    raise exception ''forbidden'' using errcode = ''42501'';\n  end if;\n'
$f$;

select is(
  (select string_agg(f.k || '=' || md5(p.prosrc), ', ' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig),
  'alvl=0619a26c2255c3ccf69bcab3162e9364, aoreq=44afdfe7c3952a7eea4a9bf39a90a203, apart=e83771e70fc3a8448f3f7a541c60eb83, aret=d3f28b100754c129381f0fa0a783ac91, cpick=f00b10fee7f753db314532f880175ff7, cprk=bbaaee512e470117a6cc3a5509bc7bc8, cret=53174e1cc9d2afcc76c7f15e1d89adfb, rret=02a0e576963fc41002094396eefff051',
  'H1: the eight new bodies (md5)');
select is(
  (select string_agg(f.k || '=' || (length(p.prosrc) - length(replace(p.prosrc, pg_temp.block(), '')) = length(pg_temp.block()))::text
                     || '/' || (md5(replace(replace(p.prosrc, pg_temp.b0617(), ''), pg_temp.block(), '')) = f.old_md5)::text, ', ' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig),
  'alvl=true/true, aoreq=true/true, apart=true/true, aret=true/true, cpick=true/true, cprk=true/true, cret=true/true, rret=true/true',
  'H2: each body holds the block exactly once and is its old body exactly (0499, 0394, 0373, md5) once the block is taken out');
select is(
  (select string_agg(f.k || '=' || (substr(p.prosrc, position(E'\nbegin\n' in p.prosrc) + 7, length(pg_temp.block())) = pg_temp.block())::text
                     || '/' || (length(p.prosrc) - length(replace(p.prosrc, E'\nbegin\n', ''))) / 7, ', ' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig),
  'alvl=true/1, aoreq=true/1, apart=true/1, aret=true/1, cpick=true/1, cprk=true/1, cret=true/1, rret=true/1',
  'H3: the block is the first statement, straight after the one begin of each body');
select is(
  (select string_agg(f.k || '=' || p.prokind::text || '|' || l.lanname || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|'
                     || p.proisstrict::text || '|' || p.proleakproof::text || '|' || p.proparallel::text || '|'
                     || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || pg_get_userbyid(p.proowner) || '|'
                     || p.pronargs::text || '|' || p.prorettype::regtype::text, E'\n' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig join pg_language l on l.oid = p.prolang),
  'alvl=f|plpgsql|true|v|false|false|u|search_path=public|postgres|3|void' || E'\n'
  || 'aoreq=f|plpgsql|true|v|false|false|u|search_path=public|postgres|1|order_requests' || E'\n'
  || 'apart=f|plpgsql|true|v|false|false|u|search_path=public|postgres|1|order_requests' || E'\n'
  || 'aret=f|plpgsql|true|v|false|false|u|search_path=public, pg_temp;lock_timeout=5s|postgres|4|jsonb' || E'\n'
  || 'cpick=f|plpgsql|true|v|false|false|u|search_path=public, extensions|postgres|1|order_requests' || E'\n'
  || 'cprk=f|plpgsql|true|v|false|false|u|search_path=public, extensions|postgres|2|order_requests' || E'\n'
  || 'cret=f|plpgsql|true|v|false|false|u|search_path=public, pg_temp;lock_timeout=5s|postgres|3|jsonb' || E'\n'
  || 'rret=f|plpgsql|true|v|false|false|u|search_path=public, pg_temp;lock_timeout=5s|postgres|1|jsonb',
  'H4: plain function, PL/pgSQL, SECURITY DEFINER, volatile, not strict, not leakproof, parallel unsafe, each one''s settings, owned by postgres, same arguments and return type');
select is(
  (select string_agg(f.k || '=' || coalesce(p.proacl::text, ''), E'\n' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig),
  'alvl={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' || E'\n'
  || 'aoreq={postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' || E'\n'
  || 'apart={postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' || E'\n'
  || 'aret={postgres=X/postgres,authenticated=X/postgres}' || E'\n'
  || 'cpick={postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' || E'\n'
  || 'cprk={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' || E'\n'
  || 'cret={postgres=X/postgres,authenticated=X/postgres}' || E'\n'
  || 'rret={postgres=X/postgres,authenticated=X/postgres}',
  'H5: the exact ACLs as they were: EXECUTE for the roles each had (the three return functions for authenticated only, the others for authenticated and service_role), nothing for PUBLIC or anon');
select is(
  (select string_agg(f.k || '=' || has_function_privilege('anon', f.sig, 'EXECUTE')::text
                     || ',' || has_function_privilege('authenticated', f.sig, 'EXECUTE')::text
                     || ',' || has_function_privilege('service_role', f.sig, 'EXECUTE')::text, ' ' order by f.k) from code_fn f),
  'alvl=false,true,true aoreq=false,true,true apart=false,true,true aret=false,true,false cpick=false,true,true cprk=false,true,true cret=false,true,false rret=false,true,false',
  'H6: what each API role may execute, by privilege check (direct or through PUBLIC)');
select is(
  (select string_agg(f.k || '=' || (md5(obj_description(f.sig, 'pg_proc')) = f.comment_md5)::text, ', ' order by f.k) from code_fn f),
  'alvl=true, aoreq=true, apart=true, aret=true, cpick=true, cprk=true, cret=true, rret=true',
  'H7: each comment is the one it had (md5)');
select is(
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('approve_order_request', 'approve_partial', 'complete_picking', 'complete_picking_with_racks', 'create_return_request', 'approve_return', 'receive_return', 'apply_level_delta'))::text,
  '8',
  'H8: one overload of each of the eight functions');
select is(
  (select md5(p.prosrc) || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|'
          || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '')
     from pg_proc p where p.oid = to_regprocedure('gate.session_meets_mfa()')),
  '85bf4ab1b6a710b1bb8a5595bb0ffff7|true|search_path=""|postgres|{postgres=X/postgres,authenticated=X/postgres}',
  'H9: the helper the block calls is the 0571 body with EXECUTE for authenticated only');
select is(
  (select string_agg(f.k || '=' || (select count(*) from regexp_matches(p.prosrc, 'gate\.session_meets_mfa', 'g'))::text, ', ' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig),
  'alvl=1, aoreq=1, apart=1, aret=1, cpick=1, cprk=1, cret=1, rret=1',
  'H10: each body calls the helper exactly once, by its schema-qualified name');

-- ══ A. The preflight and the post-check, replayed ══════════════════════════
create function pg_temp.mig(p_tag text) returns text language sql stable as $f$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'order_and_return_actions_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$f$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $f$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'order_and_return_actions_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$f$;

-- The recorded block p_tag run again after p_prep, ALWAYS undone: 'ok', or
-- '<sqlstate>:<hint>:<message>'. 'missing' when the CLI recorded none.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $f$
declare v_state text; v_msg text; v_hint text; v_sql text := pg_temp.mig(p_tag);
begin
  if v_sql = '' then return 'missing'; end if;
  begin
    if p_prep is not null then execute p_prep; end if;
    execute v_sql;
    raise exception using errcode = 'XX9A7', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX9A7' then return 'ok'; end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
end $f$;

-- A statement that puts the eight functions back to the state before the
-- migration (the block taken out of each live definition), for use as p_prep.
create function pg_temp.before_state() returns text language plpgsql as $f$
declare r record; v text := '';
begin
  for r in select pg_get_functiondef(f.sig) as def from code_fn f loop
    v := v || replace(replace(r.def, pg_temp.b0617(), ''), pg_temp.block(), '') || ';' || E'\n';
  end loop;
  return v;
end $f$;

select is(pg_temp.mig_count('$code_pre$') || '/' || pg_temp.mig_count('$code_post$'), '1/1',
  'A1: the CLI recorded the migration''s preflight once and its post-check once (this section runs those texts)');
select is(
  left(pg_temp.try_block('$code_pre$', null), 64)
  || '|' || (select count(*) from regexp_matches(pg_temp.try_block('$code_pre$', null), ' drifted \(', 'g'))::text
  || '|' || (select string_agg(m[1], ',' order by m[1]) from regexp_matches(pg_temp.try_block('$code_pre$', null), ' (public\.[a-z_]+)\(', 'g') m),
  '55000:authenticator_code_preflight:authenticator_code_preflight:|8|public.apply_level_delta,public.approve_order_request,public.approve_partial,public.approve_return,public.complete_picking,public.complete_picking_with_racks,public.create_return_request,public.receive_return',
  'A2: run again after the migration, the preflight stops (55000) before changing anything and names each of the eight functions as drifted');
select is(pg_temp.try_block('$code_pre$', pg_temp.before_state()), 'ok',
  'A3: on the state before the migration (the block taken out of each function) the preflight passes');
select is(pg_temp.try_block('$code_pre$', pg_temp.before_state()
    || replace(pg_get_functiondef(to_regprocedure('gate.session_meets_mfa()')), '= ''aal2''', '= ''aal3''')),
  '55000:authenticator_code_preflight:authenticator_code_preflight: gate.session_meets_mfa() is not the 0571 helper;',
  'A4: on that state, with the helper changed (undone), the preflight stops (55000) naming the helper');
select is(pg_temp.try_block('$code_pre$', pg_temp.before_state()
    || 'create function public.complete_picking(text) returns void language sql as ''select 1'''),
  '55000:authenticator_code_preflight:authenticator_code_preflight: one of the eight functions has another overload;',
  'A5: on that state, with another overload of complete_picking (undone), the preflight stops (55000) naming it');
select ok(pg_temp.try_block('$code_pre$', pg_temp.before_state()
    || 'revoke execute on function public.apply_level_delta(uuid, numeric, text) from service_role')
  ~ ('^55000:authenticator_code_preflight:authenticator_code_preflight: public\.apply_level_delta\(uuid,numeric,text\) drifted \(7fcd9e854bc09f27ce0b09dbbd05d852\|true\|v\|search_path=public\|plpgsql\|postgres\|\{postgres=X/postgres,authenticated=X/postgres\}\|' || (select md5(obj_description('public.apply_level_delta(uuid,numeric,text)'::regprocedure, 'pg_proc'))) || '\);$'),
  'A6: on that state, with service_role''s EXECUTE taken from apply_level_delta (undone), the preflight stops (55000) naming that function as drifted and showing the ACL it found');
select is(pg_temp.try_block('$code_post$', (select string_agg(replace(pg_get_functiondef(f.sig), pg_temp.b0617(), '') || ';', E'\n') from code_fn f where f.k in ('cpick', 'cprk'))), 'ok',
  'A7: on the migrated state the post-check passes');
select ok(
  (select count(*) from regexp_matches(pg_temp.try_block('$code_post$', pg_temp.before_state()), ' (public\.[a-z_]+)\([a-z0-9,]*\) is not the intended function \(', 'g')) = 8
  and (select count(*) from regexp_matches(pg_temp.try_block('$code_post$', pg_temp.before_state()), ' does not start with the check;', 'g')) = 8
  and (select count(*) from regexp_matches(pg_temp.try_block('$code_post$', pg_temp.before_state()), ' differs from its old body by more than the check;', 'g')) = 8
  and pg_temp.try_block('$code_post$', pg_temp.before_state()) like '55000:authenticator_code_postcheck:authenticator_code_postcheck:%',
  'A8: on the state before the migration (the old bodies) the post-check stops (55000) and names each of the eight functions three times: not the pinned new body, no check first, not the old body plus the check');
select ok(
  pg_temp.try_block('$code_post$',
    replace(pg_get_functiondef('public.complete_picking(uuid)'::regprocedure),
            pg_temp.block(), pg_temp.block() || E'  null;\n'))
  ~ '^55000:authenticator_code_postcheck:authenticator_code_postcheck: public\.complete_picking\(uuid\) is not the intended function \(.*differs from its old body by more than the check;$',
  'A9: with one extra statement after the block in complete_picking (undone), the post-check stops (55000) naming that function: not the pinned body, not the old body plus the check');
select ok(
  pg_temp.try_block('$code_post$',
    replace(pg_get_functiondef('public.receive_return(uuid)'::regprocedure),
            pg_temp.block(), 'select 1;' || E'\n' || pg_temp.block()))
  ~ 'public\.receive_return\(uuid\) does not start with the check;',
  'A10: with another statement ahead of the block in receive_return (undone), the post-check stops (55000): the block is not first');
select ok(
  pg_temp.try_block('$code_post$', 'grant execute on function public.receive_return(uuid) to anon')
  ~ '^55000:authenticator_code_postcheck:authenticator_code_postcheck: public\.receive_return\(uuid\) is not the intended function \(',
  'A11: with EXECUTE granted to anon on receive_return (undone), the post-check stops (55000) naming that function');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'order_and_return_actions_need_the_authenticator_code'),
  'reset lock_timeout',
  'A12: the migration''s last statement resets lock_timeout, so its 900 ms bound does not carry to a later file');
select is(pg_temp.mig_count('$lock_actions$')::text || '/' || pg_temp.try_block('$lock_actions$', null), '1/ok',
  'A13: the CLI recorded the lock prelude once, and run again it takes its one table lock (ACCESS SHARE, public.order_requests) and ends');
select is(
  (select count(*) from regexp_matches(pg_temp.mig('$lock_actions$'), 'lock table', 'gi'))::text
  || '|' || (select count(*) from regexp_matches(pg_temp.mig('$lock_actions$'), 'public\.order_requests in access share mode nowait', 'g'))::text,
  '1|1',
  'A14: the prelude locks exactly one table, public.order_requests, in access share mode, NOWAIT');

select is(
  (select string_agg(f.k || '=' || md5(p.prosrc), ', ' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig)
  || '|' || (select count(*) from public.returns where organization_id = :orgA)::text
  || '|' || (select string_agg(status, ',' order by status) from public.returns where organization_id = :orgA)
  || '|' || (select count(*) from public.order_requests where organization_id = :orgA)::text
  || '|' || (select md5(prosrc) from pg_proc where oid = to_regprocedure('gate.session_meets_mfa()')),
  'alvl=0619a26c2255c3ccf69bcab3162e9364, aoreq=44afdfe7c3952a7eea4a9bf39a90a203, apart=e83771e70fc3a8448f3f7a541c60eb83, aret=d3f28b100754c129381f0fa0a783ac91, cpick=f00b10fee7f753db314532f880175ff7, cprk=bbaaee512e470117a6cc3a5509bc7bc8, cret=53174e1cc9d2afcc76c7f15e1d89adfb, rret=02a0e576963fc41002094396eefff051|3|approved,requested,requested|4|85bf4ab1b6a710b1bb8a5595bb0ffff7',
  'Z1: every undone attempt changed nothing: the eight bodies, the helper, the returns and the orders');

select * from finish();
rollback;

