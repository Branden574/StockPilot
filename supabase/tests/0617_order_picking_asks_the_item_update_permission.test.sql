-- supabase/tests/0617_order_picking_asks_the_item_update_permission.test.sql
-- pgTAP proof for migration 0617: claim_picking, release_picking,
-- partial_pick_line, complete_picking and complete_picking_with_racks also
-- ask has_permission(<the order's organization>, 'items:update'), the
-- permission the web asks for the same four actions, after the warehouse
-- check they already had. A member who holds warehouse write access and does
-- not hold items:update is refused 42501 'forbidden'. Each function is
-- otherwise the body the previous migration left (0499 for three of them,
-- 0613 for the other two); signature, language, SECURITY DEFINER, settings,
-- owner, comment and grants are unchanged.
--
-- NUMBER: no check reads 0617. The preflight, the lock prelude and the
-- post-check are found by their tags ($item_pre$, $item_lock$, $item_post$) in
-- the statements the CLI recorded for the migration's name
-- (order_picking_asks_the_item_update_permission).
--
-- Run against the state without the migration the refusal and structure
-- checks fail and the replays report no recorded statement.
--
-- Personas (organization A unless named; "assigned" = holds a warehouse
-- assignment to warehouse A):
--   ow   owner                          ad   admin, assigned
--   mg   manager                        st   staff, assigned (holds items:update by default)
--   sn   staff, assigned, items:update taken away for this person
--   mn   manager, items:update taken away for this person
--   an   admin, items:update taken away for this person
--   vw   viewer, assigned               ou   member of organization B only
--   sb   staff of organization B, assigned, items:update taken away for the
--        role staff of organization B
-- Orders: oSl (pick slip, no picker), oAs_st / oAs_sn (pick slip, picked by
-- that person), and the same shapes in organization B.
--
-- R.  The refusal: for each person who lost items:update, each of the five
--     functions answers 42501 forbidden (a per-person and a per-role setting;
--     a staff member, a manager, an admin).
-- K.  Kept working: every default role that picks (owner, admin, manager,
--     staff) gets 'ok' from each of the five; the unchanged answers of a
--     viewer, an outsider, the service role and anon.
-- E.  End to end, each change kept (not undone): claim, pick a line, release,
--     claim again, short pick, complete, for owner, admin, manager and staff
--     (racks variant for the admin); a manager completes a pick another
--     person claimed.
-- M.  Mutation: with the block taken out of each live function (undone) the
--     person who lost items:update goes through; with the block asking
--     another permission (undone) the same.
-- H.  Structure: the five new bodies (md5), each equal to its old body (md5)
--     once the block is taken out, the block directly after the warehouse
--     check, posture, ACL and comment unchanged, one overload each.
-- A.  The migration's own preflight, lock prelude and post-check replayed
--     from the recorded statements.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every checked call runs through
-- pg_temp.call, which sets the role and the claims with set_config inside a
-- subtransaction and ALWAYS undoes it. Synthetic ids and example.test
-- addresses only. Namespace 06170000. begin/rollback: nothing leaks.

begin;
select plan(48);

\set orgA '\'06170000-0000-4000-8000-0000000000a0\''
\set orgB '\'06170000-0000-4000-8000-0000000000b0\''
\set ow   '\'06170000-0000-4000-8000-000000000901\''
\set ad   '\'06170000-0000-4000-8000-000000000902\''
\set mg   '\'06170000-0000-4000-8000-000000000903\''
\set st   '\'06170000-0000-4000-8000-000000000904\''
\set sn   '\'06170000-0000-4000-8000-000000000905\''
\set mn   '\'06170000-0000-4000-8000-000000000906\''
\set an   '\'06170000-0000-4000-8000-000000000907\''
\set vw   '\'06170000-0000-4000-8000-000000000908\''
\set ou   '\'06170000-0000-4000-8000-000000000909\''
\set sb   '\'06170000-0000-4000-8000-00000000090a\''
\set whA  '\'06170000-0000-4000-8000-0000000001a1\''
\set whB  '\'06170000-0000-4000-8000-0000000001b1\''
\set itA  '\'06170000-0000-4000-8000-0000000003a1\''
\set itB  '\'06170000-0000-4000-8000-0000000003b1\''

-- ── Fixtures (superuser) ────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:ow, 'pick-ow@example.test', '{}'::jsonb), (:ad, 'pick-ad@example.test', '{}'::jsonb),
  (:mg, 'pick-mg@example.test', '{}'::jsonb), (:st, 'pick-st@example.test', '{}'::jsonb),
  (:sn, 'pick-sn@example.test', '{}'::jsonb), (:mn, 'pick-mn@example.test', '{}'::jsonb),
  (:an, 'pick-an@example.test', '{}'::jsonb), (:vw, 'pick-vw@example.test', '{}'::jsonb),
  (:ou, 'pick-ou@example.test', '{}'::jsonb), (:sb, 'pick-sb@example.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'Pick Probe A', 'pick-probe-a'), (:orgB, 'Pick Probe B', 'pick-probe-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :ow, 'owner', now()), (:orgA, :ad, 'admin', now()), (:orgA, :mg, 'manager', now()),
  (:orgA, :st, 'staff', now()), (:orgA, :sn, 'staff', now()), (:orgA, :mn, 'manager', now()),
  (:orgA, :an, 'admin', now()), (:orgA, :vw, 'viewer', now()),
  (:orgB, :ou, 'manager', now()), (:orgB, :sb, 'staff', now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'Pick Probe WH A', 'PICKWA', 'active'),
  (:whB, :orgB, 'Pick Probe WH B', 'PICKWB', 'active');
select public.ensure_warehouse_placement_locations(:whA) as "ensA" \gset
select public.ensure_warehouse_placement_locations(:whB) as "ensB" \gset
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id) values
  (:orgA, :ad, :whA), (:orgA, :st, :whA), (:orgA, :sn, :whA), (:orgA, :an, :whA), (:orgA, :vw, :whA),
  (:orgB, :sb, :whB)
  on conflict do nothing;
-- items:update taken away: for one person each (A) and for the role staff (B).
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :sn, 'items:update', false), (:orgA, :mn, 'items:update', false), (:orgA, :an, 'items:update', false);
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgB, 'staff', 'items:update', false);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:itA, :orgA, :whA, 'PICK-A', 'Pick probe item A', 500, 'active', 'none'),
  (:itB, :orgB, :whB, 'PICK-B', 'Pick probe item B', 500, 'active', 'none');
-- Orders at pick_slip_generated, inserted by the superuser (the insert guard
-- holds API roles only; the transition trigger fires on UPDATE only).
-- o*: unassigned; oAs_*: assigned to that person; oF*: orders for the flows.
insert into public.order_requests
  (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type, approved_by, approved_at, assigned_picker_id) values
  ('06170000-0000-4000-8000-000000000b01', :orgA, :whA, 'pick_slip_generated', 'internal', :ow, 'Pick Person', 'pickup', :ow, now(), null),
  ('06170000-0000-4000-8000-000000000b02', :orgA, :whA, 'pick_slip_generated', 'internal', :ow, 'Pick Person', 'pickup', :ow, now(), :st),
  ('06170000-0000-4000-8000-000000000b03', :orgA, :whA, 'pick_slip_generated', 'internal', :ow, 'Pick Person', 'pickup', :ow, now(), :sn),
  ('06170000-0000-4000-8000-000000000b04', :orgB, :whB, 'pick_slip_generated', 'internal', :ou, 'Pick Person', 'pickup', :ou, now(), null),
  ('06170000-0000-4000-8000-000000000b05', :orgB, :whB, 'pick_slip_generated', 'internal', :ou, 'Pick Person', 'pickup', :ou, now(), :sb),
  ('06170000-0000-4000-8000-000000000f01', :orgA, :whA, 'pick_slip_generated', 'internal', :ow, 'Pick Person', 'pickup', :ow, now(), null),
  ('06170000-0000-4000-8000-000000000f02', :orgA, :whA, 'pick_slip_generated', 'internal', :ow, 'Pick Person', 'pickup', :ow, now(), null),
  ('06170000-0000-4000-8000-000000000f03', :orgA, :whA, 'pick_slip_generated', 'internal', :ow, 'Pick Person', 'pickup', :ow, now(), null),
  ('06170000-0000-4000-8000-000000000f04', :orgA, :whA, 'pick_slip_generated', 'internal', :ow, 'Pick Person', 'pickup', :ow, now(), null),
  ('06170000-0000-4000-8000-000000000f05', :orgA, :whA, 'pick_slip_generated', 'internal', :ow, 'Pick Person', 'pickup', :ow, now(), null);
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled) values
  ('06170000-0000-4000-8000-000000000c01', '06170000-0000-4000-8000-000000000b01', :itA, 2, 0),
  ('06170000-0000-4000-8000-000000000c02', '06170000-0000-4000-8000-000000000b02', :itA, 2, 0),
  ('06170000-0000-4000-8000-000000000c03', '06170000-0000-4000-8000-000000000b03', :itA, 2, 0),
  ('06170000-0000-4000-8000-000000000c04', '06170000-0000-4000-8000-000000000b04', :itB, 2, 0),
  ('06170000-0000-4000-8000-000000000c05', '06170000-0000-4000-8000-000000000b05', :itB, 2, 0),
  ('06170000-0000-4000-8000-000000000d01', '06170000-0000-4000-8000-000000000f01', :itA, 2, 0),
  ('06170000-0000-4000-8000-000000000d02', '06170000-0000-4000-8000-000000000f02', :itA, 2, 0),
  ('06170000-0000-4000-8000-000000000d03', '06170000-0000-4000-8000-000000000f03', :itA, 2, 0),
  ('06170000-0000-4000-8000-000000000d04', '06170000-0000-4000-8000-000000000f04', :itA, 2, 0),
  ('06170000-0000-4000-8000-000000000d05', '06170000-0000-4000-8000-000000000f05', :itA, 2, 0);

create temp table code_fn (k text primary key, sig regprocedure not null, fn_order int not null);
insert into code_fn values
  ('claim',   to_regprocedure('public.claim_picking(uuid)'),                   1),
  ('release', to_regprocedure('public.release_picking(uuid)'),                 2),
  ('partial', to_regprocedure('public.partial_pick_line(uuid,numeric)'),       3),
  ('cpick',   to_regprocedure('public.complete_picking(uuid)'),                4),
  ('cprk',    to_regprocedure('public.complete_picking_with_racks(uuid,jsonb)'), 5);

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- A setup call that STAYS, made as p_sub, returning the first column of its row.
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
-- One call of p_fn as p_as, signed in as p_sub (null: no account), on the
-- order p_ord (the line p_line for partial), ALWAYS undone: 'ok' when it did
-- not raise, else ERR:<sqlstate>:<message>.
create function pg_temp.call(p_fn text, p_as text, p_sub uuid, p_ord uuid, p_line uuid) returns text language plpgsql as $f$
declare
  v_claims jsonb := jsonb_build_object('role', p_as);
  v_state text; v_msg text;
begin
  if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    if p_fn = 'claim' then
      perform public.claim_picking(p_ord);
    elsif p_fn = 'release' then
      perform public.release_picking(p_ord);
    elsif p_fn = 'partial' then
      perform public.partial_pick_line(p_line, 1);
    elsif p_fn = 'cpick' then
      perform public.complete_picking(p_ord);
    else
      perform public.complete_picking_with_racks(p_ord, null);
    end if;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XX617', message = 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    if v_state = 'XX617' then return 'ok'; end if;
    return 'ERR:' || v_state || ':' || v_msg;
  end;
end $f$;
-- The five answers joined by ' | ' (claim, release, partial, complete, racks):
-- p_unassigned and p_line on an order with no picker; p_assigned for release.
create function pg_temp.five(p_as text, p_sub uuid, p_unassigned uuid, p_line uuid, p_assigned uuid) returns text language sql as $f$
  select string_agg(pg_temp.call(k, p_as, p_sub, case when k = 'release' then p_assigned else p_unassigned end, p_line), ' | ' order by fn_order)
    from code_fn
$f$;
create function pg_temp.pickA(p_who uuid) returns text language sql as $f$
  select pg_temp.five('authenticated', p_who, '06170000-0000-4000-8000-000000000b01', '06170000-0000-4000-8000-000000000c01',
                      '06170000-0000-4000-8000-000000000b02')
$f$;
-- The pieces of the migration.
create function pg_temp.block() returns text language sql immutable as $f$
  select E'  -- The permission the web asks for this action: items:update, through\n'
      || E'  -- has_permission (a per-person or per-role setting applies), as well as\n'
      || E'  -- the warehouse access above.\n'
      || E'  if not public.has_permission(v_req.organization_id, ''items:update'') then\n'
      || E'    raise exception ''forbidden'' using errcode = ''42501'';\n'
      || E'  end if;\n'
$f$;
create function pg_temp.pre() returns text language sql immutable as $f$
  select E'  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, ''write'') then\n'
      || E'    raise exception ''forbidden'' using errcode = ''42501'';\n'
      || E'  end if;\n'
$f$;

\set forb 'ERR:42501:forbidden'
select set_config('t.allforb', concat_ws(' | ', :'forb', :'forb', :'forb', :'forb', :'forb'), false) as "c1" \gset
\set allok 'ok | ok | ok | ok | ok'

-- ── Baseline: the fixture is what the calls assume ──────────────────────────
select is(
  (select string_agg(p.k || '=' || has_permission_text.v, ',' order by p.k)
     from (values ('ow', '06170000-0000-4000-8000-000000000901'), ('ad', '06170000-0000-4000-8000-000000000902'),
                  ('mg', '06170000-0000-4000-8000-000000000903'), ('st', '06170000-0000-4000-8000-000000000904'),
                  ('sn', '06170000-0000-4000-8000-000000000905'), ('mn', '06170000-0000-4000-8000-000000000906'),
                  ('an', '06170000-0000-4000-8000-000000000907'), ('vw', '06170000-0000-4000-8000-000000000908')) p(k, id)
     cross join lateral (select case when
        (select upo.granted from public.user_permission_overrides upo
          where upo.organization_id = '06170000-0000-4000-8000-0000000000a0' and upo.user_id = p.id::uuid and upo.permission = 'items:update') is false
        then 'denied' else 'default' end as v) has_permission_text),
  'ad=default,an=denied,mg=default,mn=denied,ow=default,sn=denied,st=default,vw=default',
  'F1: three people of organization A have items:update taken away, the others keep the default');
select is(
  (select string_agg(rdp.role, ',' order by rdp.role) from public.role_default_permissions rdp where rdp.permission = 'items:update'),
  'admin,manager,staff',
  'F2: items:update is a default of admin, manager and staff (the owner is answered true by has_permission): every default role that picks holds it');

-- ══ R. The refusal ═════════════════════════════════════════════════════════
select is(pg_temp.pickA(:sn), current_setting('t.allforb'),
  'R1: a staff member of the warehouse whose items:update was taken away is refused by all five functions (claim, release, partial pick, complete, complete with racks)');
select is(pg_temp.five('authenticated', :mn, '06170000-0000-4000-8000-000000000b01', '06170000-0000-4000-8000-000000000c01', '06170000-0000-4000-8000-000000000b02'),
  current_setting('t.allforb'),
  'R2: a manager whose items:update was taken away is refused by all five, including taking over another person''s pick');
select is(pg_temp.five('authenticated', :an, '06170000-0000-4000-8000-000000000b01', '06170000-0000-4000-8000-000000000c01', '06170000-0000-4000-8000-000000000b02'),
  current_setting('t.allforb'),
  'R3: an admin whose items:update was taken away is refused by all five');
select is(pg_temp.five('authenticated', :sb, '06170000-0000-4000-8000-000000000b04', '06170000-0000-4000-8000-000000000c04', '06170000-0000-4000-8000-000000000b05'),
  current_setting('t.allforb'),
  'R4: a staff member of organization B, whose role staff lost items:update there, is refused by all five');
select is(pg_temp.five('authenticated', :sn, '06170000-0000-4000-8000-000000000b03', '06170000-0000-4000-8000-000000000c03', '06170000-0000-4000-8000-000000000b03'),
  current_setting('t.allforb'),
  'R5: the refused staff member is refused on the order that person already holds (own claim is not enough)');

-- ══ K. Kept working ════════════════════════════════════════════════════════
select is(pg_temp.pickA(:ow), :'allok', 'K1: the owner picks (all five answer ok)');
select is(pg_temp.pickA(:ad), :'allok', 'K2: an admin with the default picks (all five answer ok)');
select is(pg_temp.pickA(:mg), :'allok', 'K3: a manager with the default picks, including taking over another person''s claim (all five answer ok)');
select is(pg_temp.pickA(:st), :'allok', 'K4: staff assigned to the warehouse with the default picks (all five answer ok)');
select is(pg_temp.five('authenticated', :vw, '06170000-0000-4000-8000-000000000b01', '06170000-0000-4000-8000-000000000c01', '06170000-0000-4000-8000-000000000b02'),
  current_setting('t.allforb'),
  'K5: a viewer assigned to the warehouse is refused as before (no warehouse write access)');
select is(pg_temp.five('authenticated', :ou, '06170000-0000-4000-8000-000000000b01', '06170000-0000-4000-8000-000000000c01', '06170000-0000-4000-8000-000000000b02'),
  'ERR:P0002:order_request_not_found | ERR:P0002:order_request_not_found | ERR:P0002:order_request_line_not_found | ERR:P0002:order_request_not_found | ERR:P0002:order_request_not_found',
  'K6: a member of another organization is answered as an order that does not exist, as before (the permission is asked after that)');
select is(pg_temp.five('service_role', null, '06170000-0000-4000-8000-000000000b01', '06170000-0000-4000-8000-000000000c01', '06170000-0000-4000-8000-000000000b02'),
  'ERR:42501:unauthenticated | ERR:42501:unauthenticated | ERR:42501:unauthenticated | ERR:42501:unauthenticated | ERR:42501:unauthenticated',
  'K7: the service role (no account) is answered unauthenticated by the first check, as before');
select is(
  (select string_agg(split_part(pg_temp.call(k, 'anon', null, '06170000-0000-4000-8000-000000000b01', '06170000-0000-4000-8000-000000000c01'), ':', 2), ',' order by fn_order) from code_fn),
  '42501,42501,42501,42501,42501',
  'K8: anon has no EXECUTE on any of the five, as before');
select is(pg_temp.five('authenticated', :st, '06170000-0000-4000-8000-000000000b01', '06170000-0000-4000-8000-000000000c01', '06170000-0000-4000-8000-000000000b03'),
  'ok | ERR:42501:forbidden | ok | ok | ok',
  'K9: staff with the default may not release another person''s pick, as before (the picker or a manager releases)');

-- ══ E. End to end (changes kept) ═══════════════════════════════════════════
-- Per person: claim, pick one unit, release, claim again, pick the rest, complete.
create function pg_temp.flow(p_who uuid, p_ord uuid, p_line uuid, p_racks boolean) returns text language plpgsql as $f$
declare v text := '';
begin
  v := v || pg_temp.setup_call(p_who, format('select (public.claim_picking(%L)).assigned_picker_id::text', p_ord)) || ',';
  v := v || pg_temp.setup_call(p_who, format('select (public.partial_pick_line(%L, 1)).quantity_picked::text', p_line)) || ',';
  v := v || coalesce(pg_temp.setup_call(p_who, format('select (public.release_picking(%L)).assigned_picker_id::text', p_ord)), 'null') || ',';
  v := v || pg_temp.setup_call(p_who, format('select (public.claim_picking(%L)).assigned_picker_id::text', p_ord)) || ',';
  v := v || pg_temp.setup_call(p_who, format('select (public.partial_pick_line(%L, 2)).quantity_picked::text', p_line)) || ',';
  if p_racks then
    v := v || pg_temp.setup_call(p_who, format('select (public.complete_picking_with_racks(%L, null)).status', p_ord));
  else
    v := v || pg_temp.setup_call(p_who, format('select (public.complete_picking(%L)).status', p_ord));
  end if;
  return v;
end $f$;
select is(pg_temp.flow(:ow, '06170000-0000-4000-8000-000000000f01', '06170000-0000-4000-8000-000000000d01', false),
  :ow::text || ',1.0000,null,' || :ow::text || ',2.0000,picking_complete',
  'E1: the owner claims, picks, releases, claims again, picks the rest and completes');
select is(pg_temp.flow(:ad, '06170000-0000-4000-8000-000000000f02', '06170000-0000-4000-8000-000000000d02', true),
  :ad::text || ',1.0000,null,' || :ad::text || ',2.0000,picking_complete',
  'E2: an admin does the same, completing with the racks variant');
select is(pg_temp.flow(:mg, '06170000-0000-4000-8000-000000000f03', '06170000-0000-4000-8000-000000000d03', false),
  :mg::text || ',1.0000,null,' || :mg::text || ',2.0000,picking_complete',
  'E3: a manager does the same');
select is(pg_temp.flow(:st, '06170000-0000-4000-8000-000000000f04', '06170000-0000-4000-8000-000000000d04', false),
  :st::text || ',1.0000,null,' || :st::text || ',2.0000,picking_complete',
  'E4: assigned staff with the default does the same');
select is(
  pg_temp.setup_call(:st, 'select (public.claim_picking(''06170000-0000-4000-8000-000000000f05'')).assigned_picker_id::text')
  || ',' || pg_temp.setup_call(:mg, 'select (public.partial_pick_line(''06170000-0000-4000-8000-000000000d05'', 1)).quantity_picked::text')
  || ',' || pg_temp.setup_call(:mg, 'select (public.complete_picking(''06170000-0000-4000-8000-000000000f05'')).status'),
  :st::text || ',1.0000,picking_complete',
  'E5: a manager takes over the pick staff claimed, picks one unit short of the request and completes it');
select is(
  (select string_agg(o.id::text || '=' || o.status, ',' order by o.id) from public.order_requests o where o.id::text like '06170000-0000-4000-8000-000000000f0%'),
  '06170000-0000-4000-8000-000000000f01=picking_complete,06170000-0000-4000-8000-000000000f02=picking_complete,06170000-0000-4000-8000-000000000f03=picking_complete,06170000-0000-4000-8000-000000000f04=picking_complete,06170000-0000-4000-8000-000000000f05=picking_complete',
  'E6: the five orders of the flows are picking_complete');

-- ══ M. Mutation ════════════════════════════════════════════════════════════
-- The live function with the block (or the permission it asks) changed,
-- re-created and ALWAYS undone, and one call of it as p_who on the order p_ord.
create function pg_temp.mutated(p_fn text, p_to text, p_who uuid, p_ord uuid, p_line uuid) returns text language plpgsql as $f$
declare v text; v_def text := pg_get_functiondef((select sig from code_fn where k = p_fn));
begin
  if position(pg_temp.block() in v_def) = 0 then return 'block not found'; end if;
  begin
    execute replace(v_def, pg_temp.block(), p_to);
    v := pg_temp.call(p_fn, 'authenticated', p_who, p_ord, p_line);
    raise exception using errcode = 'XX9A7', message = 'undo';
  exception
    when sqlstate 'XX9A7' then null;
    when others then return 'ERR:' || sqlstate;
  end;
  return v;
end $f$;
select is(
  (select string_agg(pg_temp.mutated(k, '', '06170000-0000-4000-8000-000000000905'::uuid,
          case when k = 'release' then '06170000-0000-4000-8000-000000000b03'::uuid else '06170000-0000-4000-8000-000000000b01'::uuid end,
          '06170000-0000-4000-8000-000000000c01'::uuid), ' | ' order by fn_order) from code_fn),
  :'allok',
  'M1: with the block taken out of each function (undone) the staff member who lost items:update goes through: R1 comes from the block');
select is(
  (select string_agg(pg_temp.mutated(k, replace(pg_temp.block(), 'items:update', 'items:create'), '06170000-0000-4000-8000-000000000905'::uuid,
          case when k = 'release' then '06170000-0000-4000-8000-000000000b03'::uuid else '06170000-0000-4000-8000-000000000b01'::uuid end,
          '06170000-0000-4000-8000-000000000c01'::uuid), ' | ' order by fn_order) from code_fn),
  :'allok',
  'M2: with the block asking items:create instead (undone) the same person goes through: the permission name is pinned');
select is(
  (select string_agg(pg_temp.mutated(k, replace(pg_temp.block(), 'v_req.organization_id', '''06170000-0000-4000-8000-0000000000b0'''), '06170000-0000-4000-8000-000000000904'::uuid,
          case when k = 'release' then '06170000-0000-4000-8000-000000000b02'::uuid else '06170000-0000-4000-8000-000000000b01'::uuid end,
          '06170000-0000-4000-8000-000000000c01'::uuid), ' | ' order by fn_order) from code_fn),
  current_setting('t.allforb'),
  'M3: with the block asking organization B (undone) staff with the default are refused: the order''s own organization is what is asked');

-- ══ H. Structure ═══════════════════════════════════════════════════════════
select is(
  (select string_agg(f.k || '=' || md5(p.prosrc), ', ' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig),
  'claim=441d317457b5c0b191dfa241df9fd904, cpick=f00b10fee7f753db314532f880175ff7, cprk=bbaaee512e470117a6cc3a5509bc7bc8, partial=dcf9652b8a1032b6e2e6954fe2ec5e9d, release=2212fb51d8a653424be0ecb327f526f4',
  'H1: the five new bodies are the pinned ones (md5)');
select is(
  (select string_agg(f.k || '=' || md5(replace(p.prosrc, pg_temp.block(), '')), ', ' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig),
  'claim=e1329412b97a4f9607a1fb74e05fe175, cpick=3f70b04d8f684de1c162f7db2caf4ec3, cprk=e451f778cfba5b929daec7e59dd92488, partial=9e5f2eb13fb654a7629b2abdbe51d131, release=aff6a6db7c9639469b91695e03e71001',
  'H2: each body is the old body (0613 for the two complete functions, 0499 for the others, md5) once the block is taken out');
select is(
  (select string_agg(f.k || '=' || (length(p.prosrc) - length(replace(p.prosrc, pg_temp.block(), ''))) / length(pg_temp.block())
                     || '/' || (length(p.prosrc) - length(replace(p.prosrc, pg_temp.pre() || pg_temp.block(), ''))) / length(pg_temp.pre() || pg_temp.block()),
                     ', ' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig),
  'claim=1/1, cpick=1/1, cprk=1/1, partial=1/1, release=1/1',
  'H3: the block is in each body once, directly after the warehouse check');
select is(
  (select string_agg(f.k || '=' || (select count(*) from regexp_matches(p.prosrc, 'public\.has_permission\(', 'g'))::text, ', ' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig),
  'claim=1, cpick=1, cprk=1, partial=1, release=1',
  'H4: each body calls has_permission exactly once');
select is(
  (select string_agg(f.k || '=' || p.prosecdef::text || '|' || p.provolatile::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || l.lanname
          || '|' || pg_get_userbyid(p.proowner) || '|' || coalesce(md5(obj_description(p.oid, 'pg_proc')), ''), ' ; ' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig join pg_language l on l.oid = p.prolang),
  'claim=true|v|search_path=public|plpgsql|postgres| ; cpick=true|v|search_path=public, extensions|plpgsql|postgres|0ce6e221c2dd6e0550c3977b1d1275de ; cprk=true|v|search_path=public, extensions|plpgsql|postgres|24d94847e7984ffb7095920886c720f0 ; partial=true|v|search_path=public|plpgsql|postgres|b545546d65da1bded6a34581a8f564c9 ; release=true|v|search_path=public|plpgsql|postgres|',
  'H5: SECURITY DEFINER, volatile, search_path, language, owner and comment are unchanged');
select is(
  (select string_agg(f.k || '=' || coalesce((select string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ',' order by a.grantee::regrole::text)
                                                from aclexplode(p.proacl) a where a.grantee <> 0), ''), ' ; ' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig),
  'claim=authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE ; cpick=authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE ; cprk=authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE ; partial=authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE ; release=authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE',
  'H6: EXECUTE is for authenticated and service_role (and the owner) only: none for PUBLIC or anon');
select is(
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('claim_picking', 'release_picking', 'partial_pick_line', 'complete_picking', 'complete_picking_with_racks'))::int,
  5, 'H7: one overload of each of the five functions');

-- ══ A. The preflight, the lock prelude and the post-check, replayed ════════
create function pg_temp.mig(p_tag text) returns text language sql stable as $f$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'order_picking_asks_the_item_update_permission' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$f$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $f$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'order_picking_asks_the_item_update_permission' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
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
-- A statement that puts the five functions back to the state before the
-- migration (the block taken out of each live definition), for use as p_prep.
create function pg_temp.before_state() returns text language plpgsql as $f$
declare r record; v text := '';
begin
  for r in select pg_get_functiondef(f.sig) as def from code_fn f loop
    v := v || replace(r.def, pg_temp.block(), '') || ';' || E'\n';
  end loop;
  return v;
end $f$;

select is(pg_temp.mig_count('$item_pre$') || '/' || pg_temp.mig_count('$item_post$') || '/' || pg_temp.mig_count('$item_lock$'), '1/1/1',
  'A1: the CLI recorded the migration''s preflight, post-check and lock prelude once each (this section runs those texts)');
select is(
  left(pg_temp.try_block('$item_pre$', null), 58)
  || '|' || (select count(*) from regexp_matches(pg_temp.try_block('$item_pre$', null), ' drifted \(', 'g'))::text
  || '|' || (select string_agg(m[1], ',' order by m[1]) from regexp_matches(pg_temp.try_block('$item_pre$', null), ' (public\.[a-z_]+)\(', 'g') m),
  '55000:item_update_preflight:item_update_preflight: public.|5|public.claim_picking,public.complete_picking,public.complete_picking_with_racks,public.partial_pick_line,public.release_picking',
  'A2: run again after the migration, the preflight stops (55000) before changing anything and names each of the five functions as drifted');
select is(pg_temp.try_block('$item_pre$', pg_temp.before_state()), 'ok',
  'A3: on the state before the migration (the block taken out of each function) the preflight passes');
select is(pg_temp.try_block('$item_pre$', pg_temp.before_state()
    || 'delete from public.role_default_permissions where permission = ''items:update'' and role = ''staff'''),
  '55000:item_update_preflight:item_update_preflight: the role defaults of items:update are not admin, manager and staff;',
  'A4: on that state, with the staff default of items:update removed (undone), the preflight stops (55000) naming the defaults');
select is(pg_temp.try_block('$item_pre$', pg_temp.before_state()
    || 'create function public.claim_picking(text) returns void language sql as ''select 1'''),
  '55000:item_update_preflight:item_update_preflight: one of the five functions has another overload;',
  'A5: on that state, with another overload of claim_picking (undone), the preflight stops (55000) naming it');
select ok(pg_temp.try_block('$item_pre$', pg_temp.before_state()
    || 'revoke execute on function public.release_picking(uuid) from service_role')
  ~ '^55000:item_update_preflight:item_update_preflight: public\.release_picking\(uuid\) drifted \(aff6a6db7c9639469b91695e03e71001\|true\|v\|search_path=public\|plpgsql\|postgres\|\{postgres=X/postgres,authenticated=X/postgres\}\|\);$',
  'A6: on that state, with service_role''s EXECUTE taken from release_picking (undone), the preflight stops (55000) naming that function as drifted and showing the ACL it found');
select is(pg_temp.try_block('$item_pre$', pg_temp.before_state()
    || 'alter function public.has_permission(uuid, text) security invoker'),
  '55000:item_update_preflight:item_update_preflight: public.has_permission(uuid,text) is not SECURITY DEFINER;',
  'A7: on that state, with has_permission changed to SECURITY INVOKER (undone), the preflight stops (55000) naming it');
select is(pg_temp.try_block('$item_post$', null), 'ok',
  'A8: on the migrated state the post-check passes');
select ok(
  (select count(*) from regexp_matches(pg_temp.try_block('$item_post$', pg_temp.before_state()), ' (public\.[a-z_]+)\([a-z0-9,]*\) is not the intended function \(', 'g')) = 5
  and (select count(*) from regexp_matches(pg_temp.try_block('$item_post$', pg_temp.before_state()), ' does not carry the check after the warehouse check;', 'g')) = 5
  and (select count(*) from regexp_matches(pg_temp.try_block('$item_post$', pg_temp.before_state()), ' differs from its old body by more than the check;', 'g')) = 5
  and pg_temp.try_block('$item_post$', pg_temp.before_state()) like '55000:item_update_postcheck:item_update_postcheck:%',
  'A9: on the state before the migration (the old bodies) the post-check stops (55000) and names each of the five functions three times: not the pinned new body, no check after the warehouse check, not the old body plus the check');
select ok(
  pg_temp.try_block('$item_post$',
    replace(pg_get_functiondef('public.complete_picking(uuid)'::regprocedure),
            pg_temp.block(), pg_temp.block() || E'  null;\n'))
  ~ '^55000:item_update_postcheck:item_update_postcheck: public\.complete_picking\(uuid\) is not the intended function \(.*differs from its old body by more than the check;$',
  'A10: with one extra statement after the block in complete_picking (undone), the post-check stops (55000) naming that function: not the pinned body, not the old body plus the check');
select ok(
  pg_temp.try_block('$item_post$',
    replace(pg_get_functiondef('public.claim_picking(uuid)'::regprocedure),
            pg_temp.pre() || pg_temp.block(), pg_temp.block() || pg_temp.pre()))
  ~ 'public\.claim_picking\(uuid\) does not carry the check after the warehouse check;',
  'A11: with the block ahead of the warehouse check in claim_picking (undone), the post-check stops (55000): the block is not directly after it');
select ok(
  pg_temp.try_block('$item_post$', 'grant execute on function public.partial_pick_line(uuid, numeric) to anon')
  ~ '^55000:item_update_postcheck:item_update_postcheck: public\.partial_pick_line\(uuid,numeric\) is not the intended function \(',
  'A12: with EXECUTE granted to anon on partial_pick_line (undone), the post-check stops (55000) naming that function');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'order_picking_asks_the_item_update_permission'),
  'reset lock_timeout',
  'A13: the migration''s last statement resets lock_timeout, so its 900 ms bound does not carry to a later file');
select is(pg_temp.mig_count('$item_lock$')::text || '/' || pg_temp.try_block('$item_lock$', null), '1/ok',
  'A14: the CLI recorded the lock prelude once, and run again it takes its table locks (ACCESS SHARE) and ends');
select is(
  (select count(*) from regexp_matches(pg_temp.mig('$item_lock$'), 'lock table', 'gi'))::text
  || '|' || (select count(*) from regexp_matches(pg_temp.mig('$item_lock$'), 'lock table only public\.order_request_lines, public\.order_requests, public\.role_default_permissions in access share mode nowait', 'g'))::text,
  '1|1',
  'A15: the prelude locks exactly three tables, public.order_request_lines, public.order_requests and public.role_default_permissions, in access share mode, NOWAIT');

-- ══ Z. Nothing the attempts did stayed ═════════════════════════════════════
select is(
  (select string_agg(f.k || '=' || md5(p.prosrc), ', ' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig)
  || '|' || (select string_agg(o.id::text || '=' || o.status || '/' || coalesce(o.assigned_picker_id::text, '-'), ',' order by o.id)
               from public.order_requests o where o.id::text ~ '^06170000-0000-4000-8000-000000000b0')
  || '|' || (select string_agg(l.id::text || '=' || coalesce(l.quantity_picked, 0)::text, ',' order by l.id)
               from public.order_request_lines l where l.id::text ~ '^06170000-0000-4000-8000-000000000c0'),
  'claim=441d317457b5c0b191dfa241df9fd904, cpick=f00b10fee7f753db314532f880175ff7, cprk=bbaaee512e470117a6cc3a5509bc7bc8, partial=dcf9652b8a1032b6e2e6954fe2ec5e9d, release=2212fb51d8a653424be0ecb327f526f4'
  || '|06170000-0000-4000-8000-000000000b01=pick_slip_generated/-,06170000-0000-4000-8000-000000000b02=pick_slip_generated/06170000-0000-4000-8000-000000000904,06170000-0000-4000-8000-000000000b03=pick_slip_generated/06170000-0000-4000-8000-000000000905,06170000-0000-4000-8000-000000000b04=pick_slip_generated/-,06170000-0000-4000-8000-000000000b05=pick_slip_generated/06170000-0000-4000-8000-00000000090a'
  || '|06170000-0000-4000-8000-000000000c01=0,06170000-0000-4000-8000-000000000c02=0,06170000-0000-4000-8000-000000000c03=0,06170000-0000-4000-8000-000000000c04=0,06170000-0000-4000-8000-000000000c05=0',
  'Z1: every undone attempt changed nothing: the five bodies, the orders of the matrices and their lines');

select * from finish();
rollback;
