-- supabase/tests/0516_returns_disposition_grant_and_signature_lookup.test.sql
-- pgTAP proof for migration 0516 (docket S21).
--
--   G1  The EXECUTE lists: public.process_return_disposition is run by its
--       owner and the service role only (authenticated, anon and PUBLIC hold
--       nothing); its body ledger.process_return_disposition keeps the list
--       it had (0516 does not touch it); close_return keeps EXECUTE for
--       authenticated.
--   G2  Nothing else changed: the wrapper, its body and close_return keep
--       their text, security mode, settings and owner.
--   G3  close_return still applies dispositions for a returns manager: a
--       received RMA with a restock line and a scrap line closes; the restock
--       comes back once, the scrap nets to zero, both lines are latched, the
--       order lines' returned quantity moves, holdings equal stock on record,
--       and the close is in the decision log.
--   G4  A direct call of the wrapper by that same manager, on a received
--       RMA they could close, is refused by privilege, and nothing moves. The
--       owner, a viewer, a signed-out caller: the same refusal. The body
--       called directly still answers its own ledger_only (no flag).
--   G5  After the refusals the manager still closes that RMA through
--       close_return (the refusal left nothing behind).
--   G6  The service role keeps EXECUTE and reaches the body, which still
--       answers its own "no signed-in user".
--   L1  order_for_signature_token's shape: STABLE, SECURITY DEFINER,
--       search_path '', owner postgres, jsonb, one overload, EXECUTE for the
--       owner and the service role only.
--   L2  The public path: the raw token of a printed QR or link (its sha256 is
--       the order's column, the mint's own expression) answers the order,
--       via link.
--   L3  The member path: the column value itself (what phones post) answers
--       the order, via member.
--   L4  No order: an unknown value, a cleared column, null, a value that is
--       not 64 hex characters, the digest in capitals.
--   L5  A link is tried first: a value whose sha256 is one order's column and
--       which is itself another order's column answers the first, via link.
--   L6  authenticated and anon may not call it.
--   L7  It reads through the column's unique index (no scan of the orders).
--
-- MUTATION TABLE (each fails the named lines and no other; run on the local
-- scratch stack):
--   M1  the revoke on the wrapper dropped                 -> G1, G4
--   M2  the body's EXECUTE list changed                   -> G1, G4
--   M3  close_return's EXECUTE revoked by mistake         -> G1, G3, G3b, G5, G6
--   M4  the lookup granted to authenticated               -> L1, L6
--   M5  the lookup's link branch dropped                  -> L2, L5
--   M6  the lookup's member branch dropped                -> L3
--   M7  the lookup compares case-insensitively            -> L4
--
-- Made-up data only. Namespace 05160000. begin/rollback: nothing leaks.

begin;

select plan(15);

\set org     '\'05160000-0000-0000-0000-00000000000a\''
\set own     '\'05160000-0000-0000-0000-0000000000a0\''
\set mgr     '\'05160000-0000-0000-0000-0000000000a1\''
\set vwr     '\'05160000-0000-0000-0000-0000000000a2\''
\set wh      '\'05160000-0000-0000-0000-0000000000d1\''
\set rack    '\'05160000-0000-0000-0000-000000000c11\''
\set itemR   '\'05160000-0000-0000-0000-000000000e01\''
\set itemS   '\'05160000-0000-0000-0000-000000000e02\''
\set ord     '\'05160000-0000-0000-0000-000000000101\''
\set ordB    '\'05160000-0000-0000-0000-000000000102\''
\set ordC    '\'05160000-0000-0000-0000-000000000103\''
\set lineR   '\'05160000-0000-0000-0000-000000000201\''
\set lineS   '\'05160000-0000-0000-0000-000000000202\''
-- Made-up tokens: rawA is order A's link token; rawB's sha256 is order B's
-- column, and rawB's own text is order C's column (the L5 case).
\set rawA    '\'a5160000000000000000000000000000000000000000000000000000000000a1\''
\set rawB    '\'b5160000000000000000000000000000000000000000000000000000000000b2\''
\set unknown '\'c5160000000000000000000000000000000000000000000000000000000000c3\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, '0516-own@test.local', '{}'::jsonb),
  (:mgr, '0516-mgr@test.local', '{}'::jsonb),
  (:vwr, '0516-vwr@test.local', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values (:org, '0516 Returns', '0516-returns');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org, :own, 'owner',   now()),
  (:org, :mgr, 'manager', now()),
  (:org, :vwr, 'viewer',  now());
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:org, 'returns', true, 'optional', '{}'::jsonb)
on conflict (organization_id, module_id) do update set enabled = true;
insert into public.warehouses (id, organization_id, name, code, status) values (:wh, :org, '0516 Main', 'WH-0516', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary, charter_id) values
  (:org, :vwr, :wh, true, null);
insert into public.locations (id, organization_id, warehouse_id, name, type, kind, created_at) values
  (:rack, :org, :wh, '16-A', 'shelf', 'rack', now() - interval '1 hour');
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, unit_cost, status, tracking_type, primary_location_id) values
  (:itemR, :org, :wh, '0516-RESTOCK', 'Sample Shirt', 5, 7, 'active', 'none', :rack),
  (:itemS, :org, :wh, '0516-SCRAP',   'Sample Cap',   5, 3, 'active', 'none', :rack);
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
values
  (:ord,  :org, :wh, 'completed', 'internal', :mgr, 'Sample Manager', 'pickup'),
  (:ordB, :org, :wh, 'completed', 'internal', :mgr, 'Sample Manager', 'pickup'),
  (:ordC, :org, :wh, 'completed', 'internal', :mgr, 'Sample Manager', 'pickup');
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled) values
  (:lineR, :ord, :itemR, 5, 5),
  (:lineS, :ord, :itemS, 5, 5);

-- ══ Helpers (the 0387 attempt shape) ══════════════════════════════════════
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
-- One statement as p_as with p_sub's claims, then ALWAYS undone. Answers
-- 'ok:<value>' or '<sqlstate>:<hint>:<message>'.
create function pg_temp.attempt(p_as text, p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare v_state text; v_hint text; v_msg text; v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XX516', message = coalesce(v, 'null');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
  end;
  if v_state = 'XX516' then
    return 'ok:' || v_msg;
  end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;
-- One statement returning jsonb as p_as, KEPT when it succeeds.
create function pg_temp.rpc(p_as text, p_sub uuid, p_sql text)
returns jsonb language plpgsql as $$
declare v jsonb; v_state text; v_hint text;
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
    return jsonb_build_object('error', v_state, 'hint', pg_temp.hint(v_hint));
  end;
  return coalesce(v, 'null'::jsonb);
end $$;
create function pg_temp.err(j jsonb) returns text language sql immutable as $$
  select case when j ? 'error' then (j->>'error') || ':' || coalesce(j->>'hint', '-') else 'ok' end
$$;
create function pg_temp.rev(p_rma uuid) returns integer language sql as $$
  select coalesce(max(d.revision), 0)::integer from public.return_decisions d
   where d.return_id = p_rma and d.kind in ('approved', 'replacement_changed', 'replacement_cancelled', 'cancelled')
$$;
-- A return of one unit of each line: the shirt restocked, the cap scrapped.
create function pg_temp.body() returns jsonb language sql immutable as $$
  select jsonb_build_object('reasonCode', 'other', 'lines', jsonb_build_array(
           jsonb_build_object('orderRequestLineId', '05160000-0000-0000-0000-000000000201', 'quantity', 1, 'disposition', 'restock'),
           jsonb_build_object('orderRequestLineId', '05160000-0000-0000-0000-000000000202', 'quantity', 1, 'disposition', 'scrap')))
$$;
create function pg_temp.decision(p_rma uuid) returns jsonb language sql as $$
  select jsonb_build_object('lines', (
    select jsonb_agg(case when rl.disposition = 'restock'
                          then jsonb_build_object('returnLineId', rl.id, 'disposition', 'restock',
                                                  'restock', jsonb_build_object('target', 'staging'))
                          else jsonb_build_object('returnLineId', rl.id, 'disposition', 'scrap') end)
      from public.return_lines rl where rl.return_id = p_rma))
$$;
-- A received RMA (create, approve, receive as the manager); answers its id.
create function pg_temp.received_rma(p_mgr uuid, p_order uuid) returns uuid language plpgsql as $$
declare v jsonb; v_rma uuid;
begin
  v := pg_temp.rpc('authenticated', p_mgr,
         format('select public.create_return_request(%L, %L::jsonb, gen_random_uuid())', p_order, pg_temp.body()));
  v_rma := (v->>'returnId')::uuid;
  if v_rma is null then raise exception 'fixture create failed: %', v; end if;
  v := pg_temp.rpc('authenticated', p_mgr,
         format('select public.approve_return(%L, %s, %L::jsonb, false)', v_rma, pg_temp.rev(v_rma), pg_temp.decision(v_rma)));
  if v ? 'error' then raise exception 'fixture approve failed: %', v; end if;
  v := pg_temp.rpc('authenticated', p_mgr, format('select public.receive_return(%L)', v_rma));
  if v ? 'error' then raise exception 'fixture receive failed: %', v; end if;
  return v_rma;
end $$;
-- What a close moves, read as the superuser: the RMA's status, both items'
-- stock on record, the two order lines' returned quantity, the RMA's ledger
-- movements, its latched lines, and whether holdings equal stock on record.
create function pg_temp.state(p_rma uuid) returns text language sql as $$
  select (select r.status from public.returns r where r.id = p_rma)
    || ' shirt=' || (select trim_scale(quantity_on_hand)::text from public.inventory_items where id = '05160000-0000-0000-0000-000000000e01')
    || ' cap=' || (select trim_scale(quantity_on_hand)::text from public.inventory_items where id = '05160000-0000-0000-0000-000000000e02')
    || ' returned=' || (select string_agg(trim_scale(l.returned_quantity)::text, '/' order by l.id)
                          from public.order_request_lines l
                         where l.id in ('05160000-0000-0000-0000-000000000201', '05160000-0000-0000-0000-000000000202'))
    || ' moves=' || coalesce((select string_agg(m.movement_type || trim_scale(m.quantity_change)::text, ','
                                                order by m.movement_type collate "C", m.quantity_change)
                                from public.stock_movements m
                               where m.reference_type = 'return' and m.reference_id = p_rma), 'none')
    || ' applied=' || (select count(*) filter (where rl.applied)::text || '/' || count(*)::text
                         from public.return_lines rl where rl.return_id = p_rma)
    || ' holdings=' || (select bool_and(i.quantity_on_hand = (select coalesce(sum(s.quantity), 0)
                                                                from public.item_stock_levels s where s.item_id = i.id))::text
                          from public.inventory_items i
                         where i.id in ('05160000-0000-0000-0000-000000000e01', '05160000-0000-0000-0000-000000000e02'))
$$;

-- ══ G1. The EXECUTE lists ═════════════════════════════════════════════════
select is(
  (select string_agg(f.sig || '=' || (
            select string_agg(case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, '+'
                              order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
              from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
             where p.oid = f.sig::regprocedure and a.privilege_type = 'EXECUTE'), ' | ' order by f.sig collate "C")
     from unnest(array['ledger.process_return_disposition(uuid)', 'public.process_return_disposition(uuid)']) f(sig))
  || ' | member=' || (has_function_privilege('authenticated', 'public.process_return_disposition(uuid)', 'EXECUTE')
                      or has_function_privilege('anon', 'public.process_return_disposition(uuid)', 'EXECUTE')
                      or has_function_privilege('anon', 'ledger.process_return_disposition(uuid)', 'EXECUTE'))::text
  || ' | close_return=' || has_function_privilege('authenticated', 'public.close_return(uuid,jsonb,bigint)', 'EXECUTE')::text
                        || '/' || has_function_privilege('anon', 'public.close_return(uuid,jsonb,bigint)', 'EXECUTE')::text,
  'ledger.process_return_disposition(uuid)=authenticated+postgres+service_role | public.process_return_disposition(uuid)=postgres+service_role'
  || ' | member=false | close_return=true/false',
  'G1: the disposition wrapper is run by its owner and the service role only (no member role, no signed-out caller); its body keeps the list it had; a signed-in member keeps close_return (Mutations M1, M2, M3)');

-- ══ G2. Nothing else changed ══════════════════════════════════════════════
select is(
  (select string_agg(v.sig || ':' || (md5(p.prosrc) = v.want)::text || ':' || p.prosecdef::text || ':'
                     || coalesce(array_to_string(p.proconfig, ';'), '') || ':' || pg_get_userbyid(p.proowner),
                     ' | ' order by v.sig collate "C")
     from (values
       ('ledger.process_return_disposition(uuid)', '69e46c8163600cb55ae70246ca3a85d3'),
       ('public.close_return(uuid,jsonb,bigint)',  'dfdb2be52dfb3be08b42b0cdb6ca2d6e'),
       ('public.process_return_disposition(uuid)', '7ec76cc98b9cefc31707590071ac14d9')
     ) v(sig, want)
     join pg_proc p on p.oid = v.sig::regprocedure),
  'ledger.process_return_disposition(uuid):true:true:search_path=public, extensions:postgres'
  || ' | public.close_return(uuid,jsonb,bigint):true:true:search_path=public, pg_temp;lock_timeout=5s:postgres'
  || ' | public.process_return_disposition(uuid):true:false:search_path=public:postgres',
  'G2: the wrapper, its body and close_return keep their text, security mode, settings and owner (0516 changes grants and comments only)');

-- ══ G3. close_return still applies dispositions for a returns manager ═════
select pg_temp.received_rma(:mgr, :ord) as "rA" \gset
select pg_temp.state(:'rA') as "before" \gset
select pg_temp.rpc('authenticated', :mgr, format('select public.close_return(%L)', :'rA')) as "jX" \gset
select is(
  :'before' || ' -> ' || pg_temp.err(:'jX'::jsonb) || ' ' || coalesce((:'jX'::jsonb)->>'status', '-') || ' ' || pg_temp.state(:'rA')
  || ' log=' || (select string_agg(d.kind, ',' order by d.seq) from public.return_decisions d
                  where d.return_id = :'rA' and d.kind in ('created', 'approved', 'received', 'closed'))
  || ' closedBy=' || (select (r.closed_by = :mgr)::text from public.returns r where r.id = :'rA'),
  'received shirt=5 cap=5 returned=0/0 moves=none applied=0/2 holdings=true'
  || ' -> ok closed closed shirt=6 cap=5 returned=1/1 moves=loss-1,return1,return1 applied=2/2 holdings=true'
  || ' log=created,approved,received,closed closedBy=true',
  'G3: close_return applies the dispositions for a returns manager: the restocked unit comes back once, the scrapped unit nets to zero (a return and a loss), both lines are latched, the order lines'' returned quantity moves, holdings equal stock on record, and the close is in the decision log (Mutation M3)');
select is(
  pg_temp.err(pg_temp.rpc('authenticated', :mgr, format('select public.close_return(%L)', :'rA')))
  || ' ' || (pg_temp.rpc('authenticated', :mgr, format('select public.close_return(%L)', :'rA'))->>'changed')
  || ' ' || pg_temp.state(:'rA'),
  'ok false closed shirt=6 cap=5 returned=1/1 moves=loss-1,return1,return1 applied=2/2 holdings=true',
  'G3b: closing it again is a replay that moves nothing');

-- ══ G4. A direct call by a member is refused ══════════════════════════════
select pg_temp.received_rma(:mgr, :ord) as "rB" \gset
select pg_temp.state(:'rB') as "beforeB" \gset
select is(
  pg_temp.attempt('authenticated', :mgr, format('select (public.process_return_disposition(%L)).status', :'rB'))
  || ' | ' || pg_temp.attempt('authenticated', :mgr, format('select (ledger.process_return_disposition(%L)).status', :'rB'))
  || ' | ' || pg_temp.attempt('authenticated', :own, format('select (public.process_return_disposition(%L)).status', :'rB'))
  || ' | ' || pg_temp.attempt('authenticated', :vwr, format('select (public.process_return_disposition(%L)).status', :'rB'))
  || ' | ' || pg_temp.attempt('anon', null, format('select (public.process_return_disposition(%L)).status', :'rB'))
  || ' | ' || (pg_temp.state(:'rB') = :'beforeB')::text,
  '42501:-:permission denied for function process_return_disposition'
  || ' | 42501:-:ledger_only'
  || ' | 42501:-:permission denied for function process_return_disposition'
  || ' | 42501:-:permission denied for function process_return_disposition'
  || ' | 42501:-:permission denied for function process_return_disposition'
  || ' | true',
  'G4: a direct call of the wrapper by a signed-in member is refused by privilege (the manager who may close this RMA, the owner, a viewer; a signed-out caller too); the body called directly answers its own ledger_only; nothing moves (Mutation M1)');

-- ══ G5. The refused RMA still closes through close_return ═════════════════
select pg_temp.rpc('authenticated', :mgr, format('select public.close_return(%L)', :'rB')) as "jY" \gset
select is(
  pg_temp.err(:'jY'::jsonb) || ' ' || pg_temp.state(:'rB'),
  'ok closed shirt=7 cap=5 returned=2/2 moves=loss-1,return1,return1 applied=2/2 holdings=true',
  'G5: the same manager then closes that RMA through close_return (Mutation M3)');

-- ══ G6. The service role keeps EXECUTE; the body still asks for a user ════
select pg_temp.received_rma(:mgr, :ord) as "rC" \gset
select is(
  pg_temp.attempt('service_role', null, format('select (public.process_return_disposition(%L)).status', :'rC'))
  || ' | ' || pg_temp.state(:'rC'),
  '42501:-:unauthenticated | received shirt=7 cap=5 returned=2/2 moves=none applied=0/2 holdings=true',
  'G6: the service role keeps EXECUTE and reaches the body, whose own first check (a signed-in user) still answers; nothing moves');

-- ══ L1. The lookup function''s shape ═══════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || ':' || p.provolatile::text || ':' || p.prosecdef::text || ':'
                     || coalesce(array_to_string(p.proconfig, ';'), '') || ':' || pg_get_userbyid(p.proowner) || ':'
                     || pg_get_function_result(p.oid) || ':'
                     || (select string_agg(case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, '+'
                                           order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
                           from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                          where a.privilege_type = 'EXECUTE'), ',')
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'order_for_signature_token'),
  'order_for_signature_token(text):s:true:search_path="":postgres:jsonb:postgres+service_role',
  'L1: order_for_signature_token is one STABLE SECURITY DEFINER function with an empty search_path, owned by postgres, answering jsonb, run by its owner and the service role only (Mutation M4)');

-- Order A: a link token minted the way generate_order_packing_slips writes
-- the column (0389: sha256 of the raw token, 64 lowercase hex). Order B: the
-- same for rawB. Order C: its column is rawB's own text (L5).
update public.order_requests set signature_token = encode(extensions.digest(:rawA, 'sha256'), 'hex') where id = :ord;
update public.order_requests set signature_token = encode(extensions.digest(:rawB, 'sha256'), 'hex') where id = :ordB;
update public.order_requests set signature_token = :rawB where id = :ordC;
select encode(extensions.digest(:rawA, 'sha256'), 'hex') as "digestA" \gset

-- ══ L2. The public path: a raw link token ═════════════════════════════════
select is(
  pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', :rawA)),
  jsonb_build_object('orderId', :ord::uuid, 'via', 'link'),
  'L2: the raw token of a printed QR or link (its sha256 is the order''s column) answers its order, via link (Mutation M5)');

-- ══ L3. The member path: the column value ═════════════════════════════════
select is(
  pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', :'digestA')),
  jsonb_build_object('orderId', :ord::uuid, 'via', 'member'),
  'L3: the column value itself (what a signed-in member''s phone posts) answers the same order, via member (Mutation M6)');

-- ══ L4. No order ══════════════════════════════════════════════════════════
select is(
  pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', :unknown))::text
  || ',' || pg_temp.rpc('service_role', null, 'select public.order_for_signature_token(null)')::text
  || ',' || pg_temp.rpc('service_role', null, $q$select public.order_for_signature_token('')$q$)::text
  || ',' || pg_temp.rpc('service_role', null, $q$select public.order_for_signature_token('not-a-token')$q$)::text
  || ',' || pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', left(:'digestA', 63)))::text
  || ',' || pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', :'digestA' || 'a'))::text
  || ',' || pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', upper(:'digestA')))::text
  || ',' || pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', :ord::text))::text,
  'null,null,null,null,null,null,null,null',
  'L4: an unknown value, null, an empty or malformed value, 63 or 65 characters, the digest in capitals and an order id answer no order (Mutation M7)');
update public.order_requests set signature_token = null where id = :ord;
select is(
  pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', :rawA))::text
  || ',' || pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', :'digestA'))::text,
  'null,null',
  'L4b: once the order''s column is cleared (a reopen or a resume) neither the raw token nor the digest answers it');

-- ══ L5. A link is tried first ═════════════════════════════════════════════
select is(
  pg_temp.rpc('service_role', null, format('select public.order_for_signature_token(%L)', :rawB)),
  jsonb_build_object('orderId', :ordB::uuid, 'via', 'link'),
  'L5: a value whose sha256 is one order''s column and which is itself another order''s column answers the first, via link (Mutation M5)');

-- ══ L6. Members may not call it ═══════════════════════════════════════════
select is(
  pg_temp.attempt('authenticated', :mgr, format('select public.order_for_signature_token(%L)::text', :rawB))
  || ' | ' || pg_temp.attempt('authenticated', :own, format('select public.order_for_signature_token(%L)::text', :rawB))
  || ' | ' || pg_temp.attempt('anon', null, format('select public.order_for_signature_token(%L)::text', :rawB)),
  '42501:-:permission denied for function order_for_signature_token'
  || ' | 42501:-:permission denied for function order_for_signature_token'
  || ' | 42501:-:permission denied for function order_for_signature_token',
  'L6: a signed-in member (a manager, the owner) and a signed-out caller may not call the lookup (Mutation M4)');

-- ══ L7. It reads through the unique index ═════════════════════════════════
-- The two reads of the function body, planned with sequential scans made
-- costly only if no index could serve them: both must use the token index.
create function pg_temp.plan_uses_token_index(p_value text) returns boolean language plpgsql as $$
declare v_line text; v_plan text := '';
begin
  for v_line in execute format(
    'explain (costs off) select o.id from public.order_requests o where o.signature_token = %L', p_value)
  loop
    v_plan := v_plan || v_line || E'\n';
  end loop;
  return v_plan like '%order_requests_signature_token_idx%';
end $$;
set local enable_seqscan = off;
select ok(
  pg_temp.plan_uses_token_index(:rawB) and pg_temp.plan_uses_token_index(:'digestA'),
  'L7: a read of an order by its token column is served by order_requests_signature_token_idx');
reset enable_seqscan;

select * from finish();
rollback;
