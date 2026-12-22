-- supabase/tests/0499_order_functions_member_lookup.test.sql
-- Re-pinned by 0521: the md5(prosrc) pin of reopen_picking 83afabed->a5db242d moved. In R1, the body without the lookup block is 0521's without it (038f268f, was b62fbb68).
-- That body gained one block, after the update that rewinds the order, that leaves the order with no
-- picker when the picker is no longer a member of its organization (0521's test P3 proves it is the only change).
-- pgTAP proof for 0499: thirteen order functions look the order (for
-- partial_pick_line, the order line) up in the organizations the caller is
-- an active member of first, and answer one outside them as an id that does
-- not exist (P0002 order_request_not_found / order_request_line_not_found,
-- no detail, no hint). The status and permission checks come after that,
-- and every answer a member of the order's organization got is kept.
--
-- "Active member" is is_org_member (0310), the rule that reads orders and
-- order lines: an accepted membership whose "act as" seat has not expired,
-- of an account that is not disabled.
--
-- Personas (organization A unless named):
--   mgr     manager
--   stf     staff assigned to warehouse A, the picker of oSlip
--   vwr     viewer assigned to warehouse A
--   req     staff assigned to warehouse A, the requester of A's internal orders
--   outZ    a manager of organization Z
--   rmv     a manager of organization A, then removed; still staff of Z
--   dis     a manager of organization A whose account is then disabled
--   exp     an "act as" seat in organization A (an owner row) that expired
--   pend    invited to organization A as a manager, not yet accepted
--   nobody  signed in, a member of no organization
--   ptl     a portal customer of organization A (customer_users, no member),
--           the requester of oPtl
--   both    a manager of organization A and of organization Z
--   seat    a live "act as" seat in organization A (an owner row that
--           expires in 30 minutes)
-- Orders of organization A, one line each: oPend (pending approval), oPtl
-- (pending approval, placed through the portal), oSlip (pick slip, picker
-- stf), oPick (picking in progress, no picker), oBack (backordered), oPc
-- (picking complete), oDone (completed), oCanc (cancelled). oZ is a pending
-- order of organization Z. oRnd and lRnd are ids nothing has.
--
-- F.  The fixture is what the matrices assume.
-- O.  Outside the order's organization: one answer from each function for
--     every order of A (and every line, for partial_pick_line) and for an id
--     nothing has; organization A's manager gets the same for Z's order.
-- I.  Inside: for every member persona, order and function, the answer with
--     the S88 block is the answer without it (each body re-created without
--     the block inside an undone attempt); a few answers pinned in words;
--     the server client is refused as unauthenticated first, as before.
-- R.  One change per function: md5(prosrc) is the new body's, the block is
--     there once, and taking it out gives the body it replaced exactly.
-- C.  The block comes before the row lock and every status or permission
--     check in each body.
-- P.  Posture (arguments, result, volatility, SECURITY DEFINER, search_path,
--     owner, EXECUTE) unchanged.
-- M.  Mutation: the O answers depend on the S88 block.
-- Z.  Every undone attempt changed nothing.
--
-- Every call runs through pg_temp.attempt (always undone), which switches
-- role and claims inside a subtransaction. begin/rollback: nothing leaks.
-- Namespace 58800000; made-up data only.

begin;

select plan(16);

\set orgA   '\'58800000-0000-0000-0000-00000000000a\''
\set orgZ   '\'58800000-0000-0000-0000-00000000000b\''
\set mgr    '\'58800000-0000-0000-0000-0000000000a1\''
\set stf    '\'58800000-0000-0000-0000-0000000000a2\''
\set vwr    '\'58800000-0000-0000-0000-0000000000a3\''
\set req    '\'58800000-0000-0000-0000-0000000000a4\''
\set outZ   '\'58800000-0000-0000-0000-0000000000b1\''
\set rmv    '\'58800000-0000-0000-0000-0000000000b2\''
\set dis    '\'58800000-0000-0000-0000-0000000000b3\''
\set exp    '\'58800000-0000-0000-0000-0000000000b4\''
\set pend   '\'58800000-0000-0000-0000-0000000000b5\''
\set nobody '\'58800000-0000-0000-0000-0000000000c1\''
\set ptl    '\'58800000-0000-0000-0000-0000000000c2\''
\set both   '\'58800000-0000-0000-0000-0000000000c3\''
\set seat   '\'58800000-0000-0000-0000-0000000000c4\''
\set whA    '\'58800000-0000-0000-0000-0000000000d1\''
\set whZ    '\'58800000-0000-0000-0000-0000000000d2\''
\set itA    '\'58800000-0000-0000-0000-0000000000e1\''
\set itZ    '\'58800000-0000-0000-0000-0000000000e2\''
\set cusA   '\'58800000-0000-0000-0000-0000000000f1\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr,    's88-mgr@s88.test',    '{}'::jsonb),
  (:stf,    's88-stf@s88.test',    '{}'::jsonb),
  (:vwr,    's88-vwr@s88.test',    '{}'::jsonb),
  (:req,    's88-req@s88.test',    '{}'::jsonb),
  (:outZ,   's88-outz@s88.test',   '{}'::jsonb),
  (:rmv,    's88-rmv@s88.test',    '{}'::jsonb),
  (:dis,    's88-dis@s88.test',    '{}'::jsonb),
  (:exp,    's88-exp@s88.test',    '{}'::jsonb),
  (:pend,   's88-pend@s88.test',   '{}'::jsonb),
  (:nobody, 's88-nobody@s88.test', '{}'::jsonb),
  (:ptl,    's88-ptl@s88.test',    '{}'::jsonb),
  (:both,   's88-both@s88.test',   '{}'::jsonb),
  (:seat,   's88-seat@s88.test',   '{}'::jsonb)
  on conflict (id) do nothing;
-- An org insert enables the default modules (orders among them).
insert into public.organizations (id, name, slug) values
  (:orgA, 'S88 Order Org A', 's88-order-org-a'),
  (:orgZ, 'S88 Order Org Z', 's88-order-org-z');
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :mgr,  'manager', now(), null),
  (:orgA, :stf,  'staff',   now(), null),
  (:orgA, :vwr,  'viewer',  now(), null),
  (:orgA, :req,  'staff',   now(), null),
  (:orgA, :rmv,  'manager', now(), null),
  (:orgA, :dis,  'manager', now(), null),
  (:orgA, :exp,  'owner',   now(), now() - interval '1 hour'),
  (:orgA, :pend, 'manager', null,  null),
  (:orgZ, :outZ, 'manager', now(), null),
  (:orgZ, :rmv,  'staff',   now(), null),
  (:orgA, :both, 'manager', now(), null),
  (:orgZ, :both, 'manager', now(), null),
  (:orgA, :seat, 'owner',   now(), now() + interval '30 minutes');
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'S88 Main', 'WH-S88A', 'active'),
  (:whZ, :orgZ, 'S88 Zed',  'WH-S88Z', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stf, :whA, true),
  (:orgA, :vwr, :whA, true),
  (:orgA, :req, :whA, true);
insert into public.customers (id, organization_id, name) values
  (:cusA, :orgA, 'S88 Customer');
insert into public.customer_users (customer_id, user_id, email, accepted_at) values
  (:cusA, :ptl, 's88-ptl@s88.test', now());

select public.ensure_warehouse_placement_locations(:whA) as "ensA" \gset
select public.ensure_warehouse_placement_locations(:whZ) as "ensZ" \gset
-- Opening stock lands in each warehouse's Unplaced bucket.
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:itA, :orgA, :whA, 'S88-A', 'Main item', 100, 'active', 'none'),
  (:itZ, :orgZ, :whZ, 'S88-Z', 'Zed item',  100, 'active', 'none');

create temp table ord (label text primary key, id uuid, line_id uuid, org uuid, status text);
insert into ord (label, id, line_id, org, status) values
  ('oPend', '58800000-0000-0000-0000-000000000101', '58800000-0000-0000-0000-000000000201', :orgA, 'pending_approval'),
  ('oPtl',  '58800000-0000-0000-0000-000000000102', '58800000-0000-0000-0000-000000000202', :orgA, 'pending_approval'),
  ('oSlip', '58800000-0000-0000-0000-000000000103', '58800000-0000-0000-0000-000000000203', :orgA, 'pick_slip_generated'),
  ('oPick', '58800000-0000-0000-0000-000000000104', '58800000-0000-0000-0000-000000000204', :orgA, 'picking_in_progress'),
  ('oBack', '58800000-0000-0000-0000-000000000105', '58800000-0000-0000-0000-000000000205', :orgA, 'backordered'),
  ('oPc',   '58800000-0000-0000-0000-000000000106', '58800000-0000-0000-0000-000000000206', :orgA, 'picking_complete'),
  ('oDone', '58800000-0000-0000-0000-000000000107', '58800000-0000-0000-0000-000000000207', :orgA, 'completed'),
  ('oCanc', '58800000-0000-0000-0000-000000000108', '58800000-0000-0000-0000-000000000208', :orgA, 'cancelled'),
  ('oZ',    '58800000-0000-0000-0000-000000000109', '58800000-0000-0000-0000-000000000209', :orgZ, 'pending_approval'),
  ('oRnd',  '58800000-0000-0000-0000-0000000001ff', '58800000-0000-0000-0000-0000000002ff', null,  null);

-- Orders at their status, inserted by the superuser (the insert guard holds
-- API roles only; the transition trigger fires on UPDATE only).
insert into public.order_requests
  (id, organization_id, warehouse_id, status, source, requester_user_id, customer_id, fulfillment_type,
   approved_by, approved_at, assigned_picker_id)
select o.id, o.org, case when o.org = :orgA then :whA::uuid else :whZ::uuid end, o.status,
       case when o.label = 'oPtl' then 'portal' else 'internal' end,
       case when o.label = 'oPtl' then :ptl::uuid when o.org = :orgA then :req::uuid else :outZ::uuid end,
       case when o.label = 'oPtl' then :cusA::uuid end,
       'pickup',
       case when o.status in ('pending_approval', 'cancelled') then null else :mgr::uuid end,
       case when o.status in ('pending_approval', 'cancelled') then null else now() end,
       case when o.label = 'oSlip' then :stf::uuid end
  from ord o where o.org is not null;
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled, quantity_picked)
select o.line_id, o.id, case when o.org = :orgA then :itA::uuid else :itZ::uuid end, 2,
       case when o.status in ('backordered') then 1 when o.status = 'completed' then 2 else 0 end,
       case when o.status in ('picking_complete') then 2 end
  from ord o where o.org is not null;

-- rmv leaves organization A as Team removes a member; dis is disabled as the
-- account-disable service does it (service_role).
delete from public.organization_members where organization_id = :orgA and user_id = :rmv;
set local role to 'service_role';
update public.user_profiles set disabled_at = now(), disabled_reason = 'policy_violation' where id = :dis;
reset role;

-- ══ Helpers ═══════════════════════════════════════════════════════════════
create temp table persona (who text primary key, id uuid);
insert into persona (who, id) values
  ('mgr', :mgr), ('stf', :stf), ('vwr', :vwr), ('req', :req), ('outZ', :outZ), ('rmv', :rmv),
  ('dis', :dis), ('exp', :exp), ('pend', :pend), ('nobody', :nobody), ('ptl', :ptl), ('both', :both), ('seat', :seat);

create temp table fn (name text primary key, sig text, param text, line boolean, call text, old_md5 text, new_md5 text);
-- Re-pinned by 0508 (S53; assign_picking was d6e8dc7c2f92863a88ed381dc883637c ->
-- d7dd701430f6e6835d9fbe73cff5df45): its picker check asks the definer-only twin, one line
-- tagged -- S53, so both its values carry that line; 0508 R3 proves it is the only change.
insert into fn (name, sig, param, line, call, old_md5, new_md5) values
  -- Re-pinned by 0613: approve_order_request, approve_partial, complete_picking and complete_picking_with_racks each gain the session check 0613 adds first, so their new md5 (96e1b3ba->44afdfe7, 155e9e79->e83771e7, 5fa9ac1d->3f70b04d, e0c4f784->e451f778) and the body left once the S88 block is out (0fb614dd->adcd8cfc, 897c5329->eb78ae03, 9d9eb27f->28106e5f, 7ae7dcb1->8408ec8d) moved.
  ('approve_order_request',       'public.approve_order_request(uuid)',             'p_id',       false, 'select public.approve_order_request(%L)',                         'adcd8cfc9796e049a7462788cbff2440', '44afdfe7c3952a7eea4a9bf39a90a203'),
  ('approve_partial',             'public.approve_partial(uuid)',                   'p_id',       false, 'select public.approve_partial(%L)',                               'eb78ae033ad1829fffd86386ac4dcb83', 'e83771e70fc3a8448f3f7a541c60eb83'),
  ('assign_picking',              'public.assign_picking(uuid, uuid)',              'p_order_id', false, 'select public.assign_picking(%L, ''58800000-0000-0000-0000-0000000000a2'')', '707b990038d585a9830c84215ac997b7', '5ed9b12743ea8c600d57d7dec692766d'),
  ('cancel_order_request',        'public.cancel_order_request(uuid, text)',        'p_id',       false, 'select public.cancel_order_request(%L, ''Plans changed'')',       'dfbd31ed1083df82ae6de3cbb13b6c27', 'bf4aefeecb77b031edfda0414a507be8'),
  -- Re-pinned by 0617: claim_picking, release_picking, partial_pick_line, complete_picking and complete_picking_with_racks each gain the items:update check 0617 adds after the warehouse check, so their new md5 moved (claim e1329412->441d3174, release aff6a6db->2212fb51, partial_pick_line 9e5f2eb1->dcf9652b, complete_picking 3f70b04d->f00b10fe, complete_picking_with_racks e451f778->bbaaee51) and R1 takes that check out before the S88 block (its test H2 proves it is the only change).
  ('claim_picking',               'public.claim_picking(uuid)',                     'p_order_id', false, 'select public.claim_picking(%L)',                                 '8a7b50496e509034589757d1836a5276', '441d317457b5c0b191dfa241df9fd904'),
  ('close_partial',               'public.close_partial(uuid)',                     'p_id',       false, 'select public.close_partial(%L)',                                 '44852737eedc1959e887b8621925d157', 'f0097da454213eaad6e384b3b0e59e4a'),
  ('complete_picking',            'public.complete_picking(uuid)',                  'p_order_id', false, 'select public.complete_picking(%L)',                              '28106e5facf734c85e448e4bb0f0cab1', 'f00b10fee7f753db314532f880175ff7'),
  ('complete_picking_with_racks', 'public.complete_picking_with_racks(uuid, jsonb)', 'p_order_id', false, 'select public.complete_picking_with_racks(%L, null)',           '8408ec8da49137574f82db0c539fc598', 'bbaaee512e470117a6cc3a5509bc7bc8'),
  ('confirm_physical_signature',  'public.confirm_physical_signature(uuid, text)',  'p_id',       false, 'select public.confirm_physical_signature(%L, ''Pat Example'')',  'c0d1c11d31dd86e072f05b72f299535c', '2954db8b4084e9700afa224bfda85612'),
  ('partial_pick_line',           'public.partial_pick_line(uuid, numeric)',        'p_line_id',  true,  'select public.partial_pick_line(%L, 1)',                          'b52a9877d54f13fb17ba44dafe5645c9', 'dcf9652b8a1032b6e2e6954fe2ec5e9d'),
  ('release_picking',             'public.release_picking(uuid)',                   'p_order_id', false, 'select public.release_picking(%L)',                               '3bc3fd32fc55140863258c74d00b5546', '2212fb51d8a653424be0ecb327f526f4'),
  ('reopen_picking',              'public.reopen_picking(uuid, text)',              'p_id',       false, 'select public.reopen_picking(%L, ''Recount'')',                   '038f268fda24b0c1615f6d02fda73cf5', 'a5db242dbec47f6e74404fbc9bae3fb6'),
  ('resume_fulfillment',          'public.resume_fulfillment(uuid)',                'p_id',       false, 'select public.resume_fulfillment(%L)',                            'ce593a9203c41c1a7311b1af27d4cbd3', '2358dd33a5230f3719bb9d72c52f01fb');

-- The S88 blocks, as the migration adds them (%PARAM% is the id parameter).
create temp table blk (line boolean primary key, t text);
insert into blk (line, t) values
  (false, $blk$  -- S88: the order is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads orders). An
  -- order outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_requests o
     where o.id = %PARAM%
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
$blk$),
  (true, $blk$  -- S88: the line is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads order lines).
  -- A line outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_request_lines l
      join public.order_requests o on o.id = l.order_request_id
     where l.id = %PARAM%
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_line_not_found' using errcode = 'P0002';
  end if;
$blk$);
create function pg_temp.block(p_fn text) returns text language sql stable as $$
  select replace(b.t, '%PARAM%', f.param) from fn f join blk b on b.line = f.line where f.name = p_fn
$$;

-- One statement as p_role with p_sub's claims, ALWAYS undone. 'ok' (plus
-- ':' and p_check's value, read as the superuser inside the undone
-- subtransaction), else '<sqlstate>|<message>|<detail or ->|<hint or ->'.
-- p_prep runs first, as the superuser, inside the same undone subtransaction.
create function pg_temp.attempt(p_sub uuid, p_sql text, p_prep text default null, p_check text default null,
                                p_role text default 'authenticated')
returns text language plpgsql as $$
declare v_state text; v_msg text; v_det text; v_hint text; v_seen text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_role, true);
    perform set_config('role', p_role, true);
    execute p_sql;
    perform set_config('role', 'none', true);
    if p_check is not null then
      execute p_check into v_seen;
    end if;
    raise exception using errcode = 'XXS88', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text,
                            v_det = pg_exception_detail, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXS88' then
    return 'ok' || coalesce(':' || v_seen, '');
  end if;
  return v_state || '|' || v_msg || '|' || coalesce(nullif(v_det, ''), '-') || '|'
         || case when v_hint is null or v_hint = ''
                   or v_hint like 'Grant the required privileges to the current role with:%'
                 then '-' else v_hint end;
end $$;
-- The id a function takes for order p_label (its line for partial_pick_line).
create function pg_temp.target(p_fn text, p_label text) returns uuid language sql stable as $$
  select case when f.line then o.line_id else o.id end from fn f, ord o where f.name = p_fn and o.label = p_label
$$;
-- The order's status and its line's picked quantity, read after a call.
create function pg_temp.check_sql(p_label text) returns text language sql stable as $$
  select format('select coalesce((select r.status || ''/'' || coalesce(l.quantity_picked::text, ''-'')'
                ' from public.order_requests r join public.order_request_lines l on l.order_request_id = r.id'
                ' where r.id = %L), ''none'')', o.id)
    from ord o where o.label = p_label
$$;
-- Re-create a function without its S88 block (always inside an undone
-- attempt). Refuses when the block is not there, so a mutation never passes
-- by cutting nothing.
create function pg_temp.unpatch(p_fn text) returns void language plpgsql as $$
declare v_def text; v_cut text := pg_temp.block(p_fn);
begin
  v_def := pg_get_functiondef(to_regprocedure((select f.sig from fn f where f.name = p_fn)));
  if position(v_cut in v_def) = 0 then
    raise exception 'unpatch: the block is not in %', p_fn;
  end if;
  execute replace(v_def, v_cut, '');
end $$;
-- Every pair of personas and orders through function p_fn, each call undone:
-- '<n> calls: <distinct answers>' (p_cut: without the S88 block).
create function pg_temp.matrix(p_fn text, p_who text[], p_orders text[], p_cut boolean default false)
returns text language sql as $$
  select count(*)::text || ' calls: ' || string_agg(distinct a.v, ' ; ')
    from unnest(p_who) w(who)
    cross join unnest(p_orders) k(label)
    cross join lateral (
      select pg_temp.attempt((select p.id from persona p where p.who = w.who),
                             format((select f.call from fn f where f.name = p_fn), pg_temp.target(p_fn, k.label)),
                             case when p_cut then format('select pg_temp.unpatch(%L)', p_fn) end) as v
    ) a
$$;
-- Every answer, in order, for the personas and orders through p_fn, with
-- the order's state read after each successful call.
create function pg_temp.answers(p_fn text, p_who text[], p_orders text[], p_cut boolean default false)
returns text language sql as $$
  select string_agg(w.who || '@' || k.label || '=' || a.v, ' ; ' order by w.o, k.o)
    from unnest(p_who) with ordinality w(who, o)
    cross join unnest(p_orders) with ordinality k(label, o)
    cross join lateral (
      select pg_temp.attempt((select p.id from persona p where p.who = w.who),
                             format((select f.call from fn f where f.name = p_fn), pg_temp.target(p_fn, k.label)),
                             case when p_cut then format('select pg_temp.unpatch(%L)', p_fn) end,
                             pg_temp.check_sql(k.label)) as v
    ) a
$$;

-- ══ F. The fixture is what the matrices assume ═══════════════════════════
create function pg_temp.member(p_who text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', (select p.id::text from persona p where p.who = p_who), true);
  v := p_who || '=' || public.is_org_member('58800000-0000-0000-0000-00000000000a')::text;
  perform set_config('request.jwt.claim.sub', '', true);
  return v;
end $$;
select is(
  (select string_agg(pg_temp.member(u.w), ' ' order by u.o)
     from unnest(array['mgr', 'stf', 'vwr', 'req', 'outZ', 'rmv', 'dis', 'exp', 'pend', 'nobody', 'ptl'])
          with ordinality u(w, o)),
  'mgr=true stf=true vwr=true req=true outZ=false rmv=false dis=false exp=false pend=false nobody=false ptl=false',
  'F1: is_org_member in organization A: mgr, stf, vwr and req are active members; the other organization''s manager, the removed member, the disabled account, the expired act-as seat, the invitation not yet accepted, the account with no organization and the portal customer are not');
select is(
  (select string_agg(o.label || '=' || coalesce(r.status, 'none') || '/' || coalesce(l.id::text = o.line_id::text, false)::text, ', ' order by o.label)
     from ord o
     left join public.order_requests r on r.id = o.id
     left join public.order_request_lines l on l.order_request_id = r.id),
  'oBack=backordered/true, oCanc=cancelled/true, oDone=completed/true, oPc=picking_complete/true, oPend=pending_approval/true, '
  'oPick=picking_in_progress/true, oPtl=pending_approval/true, oRnd=none/false, oSlip=pick_slip_generated/true, oZ=pending_approval/true',
  'F2: each order''s status and its one line; oRnd is no order');

-- Everything below must leave this unchanged (Z1): every attempt is undone.
create function pg_temp.state() returns text language sql stable as $$
  select (select md5(string_agg(r.id::text || r.status || coalesce(r.assigned_picker_id::text, '-')
                                || coalesce(r.cancelled_at::text, '-') || coalesce(r.denied_reason, '-') || r.updated_at::text, ',' order by r.id))
            from public.order_requests r
           where r.organization_id in ('58800000-0000-0000-0000-00000000000a', '58800000-0000-0000-0000-00000000000b'))
      || '|' || (select md5(string_agg(l.id::text || coalesce(l.quantity_picked::text, '-') || l.quantity_fulfilled::text, ',' order by l.id))
                   from public.order_request_lines l
                   join public.order_requests r on r.id = l.order_request_id
                  where r.organization_id in ('58800000-0000-0000-0000-00000000000a', '58800000-0000-0000-0000-00000000000b'))
      || '|' || (select md5(string_agg(s.id::text || s.quantity::text, ',' order by s.id))
                   from public.item_stock_levels s
                  where s.organization_id in ('58800000-0000-0000-0000-00000000000a', '58800000-0000-0000-0000-00000000000b'))
      || '|' || (select count(*) from public.notifications n
                  where n.organization_id in ('58800000-0000-0000-0000-00000000000a', '58800000-0000-0000-0000-00000000000b'))
      || '|' || (select md5(string_agg(p.oid::text || md5(p.prosrc), ',' order by p.oid))
                   from pg_proc p where p.oid in (select to_regprocedure(f.sig) from fn f))
$$;
create temp table snap as select pg_temp.state() as v;

-- ══ O. Outside the order's organization: one answer ══════════════════════
select is(
  (select string_agg(f.name || ': ' || pg_temp.matrix(f.name, array['outZ', 'rmv', 'dis', 'exp', 'pend', 'nobody', 'ptl'],
                                                       array['oPend', 'oPtl', 'oSlip', 'oPick', 'oBack', 'oPc', 'oDone', 'oCanc', 'oRnd']),
                     E'\n' order by f.name)
     from fn f where not f.line),
  (select string_agg(f.name || ': 63 calls: P0002|order_request_not_found|-|-', E'\n' order by f.name) from fn f where not f.line),
  'O1: each of the twelve order functions answers every caller outside organization A (the other organization''s manager, the removed member, the disabled account, the expired act-as seat, the invitation not yet accepted, the account with no organization, the portal customer) the same for each order of A, whatever its status, and for an id no order has: P0002 order_request_not_found, no detail, no hint');
select is(
  pg_temp.matrix('partial_pick_line', array['outZ', 'rmv', 'dis', 'exp', 'pend', 'nobody', 'ptl'],
                 array['oPend', 'oPtl', 'oSlip', 'oPick', 'oBack', 'oPc', 'oDone', 'oCanc', 'oRnd']),
  '63 calls: P0002|order_request_line_not_found|-|-',
  'O2: partial_pick_line answers every caller outside organization A the same for each order line of A and for an id no line has: P0002 order_request_line_not_found, no detail, no hint');
select is(
  (select string_agg(f.name || ': ' || pg_temp.matrix(f.name, array['mgr'], array['oZ', 'oRnd']), E'\n' order by f.name) from fn f),
  (select string_agg(f.name || ': 2 calls: P0002|' || case when f.line then 'order_request_line_not_found' else 'order_request_not_found' end || '|-|-',
                     E'\n' order by f.name) from fn f),
  'O3: organization A''s manager gets not found for organization Z''s order (and its line) from each function, as for an id nothing has');

-- ══ I. Inside the order's organization: every answer kept ════════════════
select is(
  (select string_agg(f.name, ', ' order by f.name)
     from fn f
    where pg_temp.answers(f.name, array['mgr', 'stf', 'vwr', 'req', 'both', 'seat'],
                          array['oPend', 'oPtl', 'oSlip', 'oPick', 'oBack', 'oPc', 'oDone', 'oCanc', 'oRnd'])
          is distinct from
          pg_temp.answers(f.name, array['mgr', 'stf', 'vwr', 'req', 'both', 'seat'],
                          array['oPend', 'oPtl', 'oSlip', 'oPick', 'oBack', 'oPc', 'oDone', 'oCanc', 'oRnd'], true)),
  null,
  'I1: for the manager, the picker, the viewer, the requester, a manager of both organizations and a live act-as seat of organization A, on every order of A and an unknown id, each of the thirteen functions gives exactly the answer (and leaves the order in exactly the state) it gives with the S88 block taken out');
select is(
  pg_temp.attempt(:mgr, format('select public.cancel_order_request(%L, ''Plans changed'')', pg_temp.target('cancel_order_request', 'oDone'))) || ' / '
  || pg_temp.attempt(:stf, format('select public.approve_order_request(%L)', pg_temp.target('approve_order_request', 'oPend'))) || ' / '
  || pg_temp.attempt(:stf, format('select public.claim_picking(%L)', pg_temp.target('claim_picking', 'oPick')), null, pg_temp.check_sql('oPick')) || ' / '
  || pg_temp.attempt(:req, format('select public.cancel_order_request(%L, ''Plans changed'')', pg_temp.target('cancel_order_request', 'oPend')), null, pg_temp.check_sql('oPend')) || ' / '
  || pg_temp.attempt(:mgr, format('select public.release_picking(%L)', pg_temp.target('release_picking', 'oRnd'))),
  'P0001|invalid_status_transition|completed|- / 42501|forbidden|-|- / ok:picking_in_progress/- / ok:cancelled/- / P0002|order_request_not_found|-|-',
  'I2: inside organization A, as before: a closed order is answered with its status, staff without approval are refused approval, staff assigned to the warehouse claim a pick, the requester cancels their pending order, and an unknown id is not found');
select is(
  (select string_agg(distinct pg_temp.attempt(null, format(f.call, pg_temp.target(f.name, k.label)), null, null, 'service_role'), ' ; ')
     from fn f cross join unnest(array['oPend', 'oDone', 'oZ', 'oRnd']) k(label)),
  '42501|unauthenticated|-|-',
  'I3: the server client (service_role, no signed-in user) is refused as unauthenticated by each function for every id, before any lookup, as before');

select is(
  pg_temp.attempt(:both, format('select public.approve_order_request(%L)', pg_temp.target('approve_order_request', 'oPend')), null, pg_temp.check_sql('oPend')) || ' / '
  || pg_temp.attempt(:both, format('select public.claim_picking(%L)', pg_temp.target('claim_picking', 'oPick')), null, pg_temp.check_sql('oPick')) || ' / '
  || pg_temp.attempt(:both, format('select public.partial_pick_line(%L, 1)', pg_temp.target('partial_pick_line', 'oPick')), null, pg_temp.check_sql('oPick')) || ' / '
  || pg_temp.attempt(:both, format('select public.approve_order_request(%L)', pg_temp.target('approve_order_request', 'oZ')), null, pg_temp.check_sql('oZ')),
  'ok:approved/- / ok:picking_in_progress/- / ok:picking_in_progress/1.0000 / ok:approved/-',
  'I4: a manager active in both organizations approves, claims and picks organization A''s orders, and approves organization Z''s, as a member of each');
select is(
  pg_temp.attempt(:seat, format('select public.approve_order_request(%L)', pg_temp.target('approve_order_request', 'oPend')), null, pg_temp.check_sql('oPend')) || ' / '
  || pg_temp.attempt(:seat, format('select public.claim_picking(%L)', pg_temp.target('claim_picking', 'oPick')), null, pg_temp.check_sql('oPick')) || ' / '
  || pg_temp.attempt(:seat, format('select public.cancel_order_request(%L, ''Plans changed'')', pg_temp.target('cancel_order_request', 'oDone'))),
  'ok:approved/- / ok:picking_in_progress/- / P0001|invalid_status_transition|completed|-',
  'I5: a live act-as seat (an owner row not yet expired) is an active member: it approves and claims organization A''s orders and is told a closed order''s status, as a member is');

-- ══ R. One change per function ═══════════════════════════════════════════
select is(
  (select string_agg(f.name || '=' || md5(p.prosrc) || '|' || md5(replace(replace(p.prosrc, E'  -- The permission the web asks for this action: items:update, through\n  -- has_permission (a per-person or per-role setting applies), as well as\n  -- the warehouse access above.\n  if not public.has_permission(v_req.organization_id, ''items:update'') then\n    raise exception ''forbidden'' using errcode = ''42501'';\n  end if;\n', ''), pg_temp.block(f.name), ''))
                     || '|' || ((length(p.prosrc) - length(replace(p.prosrc, pg_temp.block(f.name), ''))) / length(pg_temp.block(f.name)))::text,
                     E'\n' order by f.name)
     from fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  (select string_agg(f.name || '=' || f.new_md5 || '|' || f.old_md5 || '|1', E'\n' order by f.name) from fn f),
  'R1: each body is the new one, holds the S88 block once, and taking it out gives the body it replaced exactly (complete_picking and complete_picking_with_racks: 0497''s; the rest: their latest migrations'')');

-- ══ C. The lookup comes first ════════════════════════════════════════════
select is(
  (select string_agg(f.name, ', ' order by f.name)
     from fn f join pg_proc p on p.oid = to_regprocedure(f.sig)
    where not (position(pg_temp.block(f.name) in p.prosrc) > 0
               and position(pg_temp.block(f.name) in p.prosrc) < position('for update' in p.prosrc)
               and (position('invalid_status_transition' in p.prosrc) = 0
                    or position(pg_temp.block(f.name) in p.prosrc) < position('invalid_status_transition' in p.prosrc))
               and position(pg_temp.block(f.name) in p.prosrc) < position('''forbidden''' in p.prosrc))),
  null,
  'C1: in each body the lookup in the caller''s organizations comes before the row lock (for update), the status check and the first permission check');

-- ══ P. Posture unchanged ═════════════════════════════════════════════════
select is(
  (select string_agg(f.name || '|' || p.provolatile::text || '|' || p.prosecdef::text || '|'
                     || pg_get_userbyid(p.proowner) || '|'
                     || (select string_agg(g.v, ',' order by g.v)
                           from (select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
                                        || ':' || a.privilege_type as v
                                   from aclexplode(p.proacl) a) g),
                     E'\n' order by f.name)
     from fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  (select string_agg(f.name || '|v|true|postgres|authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE', E'\n' order by f.name) from fn f),
  'P1: each function stays volatile, SECURITY DEFINER, owned by postgres, EXECUTE to authenticated and service_role only (not anon, not PUBLIC)');
select is(
  (select string_agg(f.name || '=' || coalesce(array_to_string(p.proconfig, ';'), ''), E'\n' order by f.name)
     from fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  'approve_order_request=search_path=public' || E'\n' || 'approve_partial=search_path=public' || E'\n'
  || 'assign_picking=search_path=public' || E'\n' || 'cancel_order_request=search_path=public, extensions' || E'\n'
  || 'claim_picking=search_path=public' || E'\n' || 'close_partial=search_path=public' || E'\n'
  || 'complete_picking=search_path=public, extensions' || E'\n' || 'complete_picking_with_racks=search_path=public, extensions' || E'\n'
  || 'confirm_physical_signature=search_path=public' || E'\n' || 'partial_pick_line=search_path=public' || E'\n'
  || 'release_picking=search_path=public' || E'\n' || 'reopen_picking=search_path=public, extensions' || E'\n'
  || 'resume_fulfillment=search_path=public',
  'P2: each function keeps its search_path');

-- ══ M. Mutation: the O answers come from the S88 block ═══════════════════
select is(
  (select string_agg(f.name, ', ' order by f.name)
     from fn f
    where pg_temp.matrix(f.name, array['outZ', 'rmv', 'dis', 'exp', 'pend', 'nobody', 'ptl', 'mgr'],
                         array['oPend', 'oPtl', 'oSlip', 'oPick', 'oBack', 'oPc', 'oDone', 'oCanc', 'oZ', 'oRnd'], true)
          not like '% calls: P0002|order_request%not_found|-|-'),
  (select string_agg(f.name, ', ' order by f.name) from fn f),
  'M1: with the S88 block taken out (undone), no function gives callers outside the order''s organization one answer any more: the O lines depend on it');

-- ══ Z. Nothing changed ═══════════════════════════════════════════════════
select is(pg_temp.state(), (select v from snap),
  'Z1: every attempt was undone: orders, lines, stock levels, notices and the thirteen bodies are as they were');

select * from finish();
rollback;
