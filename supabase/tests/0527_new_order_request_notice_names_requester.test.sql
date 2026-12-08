-- supabase/tests/0527_new_order_request_notice_names_requester.test.sql
-- pgTAP proof for migration 0527 (docket B20, part 11.8).
--
-- The New order request notice goes to everyone who approves orders for the
-- order's warehouse. Its title ended with " from <name>" only when a name was
-- typed on the order, so an order a member placed for themselves read just
-- "New order request". Since 0527 such an order is named from the
-- requester's profile. WHO IS TOLD DOES NOT CHANGE: the audience lines below
-- pin it as it was, case by case, and pass on 0508's function too.
--
-- Personas, organization A (warehouses W1 and W2):
--   own      owner                    adm     admin
--   mgr      manager                  mgrRev  manager, orders:approve revoked
--   stfAp    staff granted orders:approve, W1: places an order themselves
--   stfCh    staff granted orders:approve, W1 through a charter row
--   stfMute  staff granted orders:approve, W1, New order requests turned off
--   stfW2    staff granted orders:approve, W2 only
--   vwrAp    viewer granted orders:approve, W1 (reads W1, may not write)
--   stf      staff, W1, no grant: places orders for themselves
--   noName   staff, W1, no grant, no profile name
--   blank    staff, W1, no grant, a profile name of spaces only
--   trim     staff, W1, no grant, a profile name with spaces around it
--   dis      manager whose account is disabled
--   inv      manager invited, not yet accepted
--   seat     a live support Act-as seat (an owner row with an expiry ahead)
--   old      an expired Act-as seat not yet swept
--   gone     staff granted orders:approve, W1, then removed from the team
-- Organization B: ownB owner (told nothing about A's orders).
--
--   A1-A9  Who is told, one line each: the approvers of the order's
--          warehouse, once each; not the requester who does not approve; an
--          approver who placed the order is told (decided, no change); not
--          another warehouse's approver, a viewer, a revoked manager, a
--          disabled account, an invitation, a live or expired Act-as seat, a
--          removed member or another organization; the other warehouse has
--          its own set; a muted approver stays muted and is told again once
--          they turn it back on.
--   N1-N9  The title: a member's own order is named from their profile
--          (trimmed); no profile name, a blank one or no requester keeps
--          "New order request"; never an email address; a typed name stays
--          and wins over the profile; a portal order keeps its typed name;
--          nothing is written while an order waits for confirmation and the
--          confirmed request-link order's title is unchanged.
--   B1-B2  The body, link, type and metadata of the notice, and the
--          requester's own "approved" notice, are as they were.
--   P1     No push left this test: none of these people has a device
--          registered, so the push trigger queued no request.
--   S1-S3  The function keeps its shape (returns trigger, SECURITY DEFINER,
--          search_path public, owner postgres, run by the owner and the
--          service role only); the trigger is the one it was and is on; the
--          body is 0508's text with the one title expression changed and
--          nothing else.
--
-- On the function as 0508 left it, N1, N2, N3, N4 and S3 fail and every
-- other line passes (run on a local scratch stack).
--
-- Made-up data only. Namespace 05270000. begin/rollback: nothing leaks.

begin;

select plan(24);

\set orgA    '\'05270000-0000-0000-0000-0000000000a1\''
\set orgB    '\'05270000-0000-0000-0000-0000000000b1\''
\set own     '\'05270000-0000-0000-0001-000000000001\''
\set adm     '\'05270000-0000-0000-0001-000000000002\''
\set mgr     '\'05270000-0000-0000-0001-000000000003\''
\set mgrRev  '\'05270000-0000-0000-0001-000000000004\''
\set stfAp   '\'05270000-0000-0000-0001-000000000005\''
\set stfCh   '\'05270000-0000-0000-0001-000000000006\''
\set stfMute '\'05270000-0000-0000-0001-000000000007\''
\set stfW2   '\'05270000-0000-0000-0001-000000000008\''
\set vwrAp   '\'05270000-0000-0000-0001-000000000009\''
\set stf     '\'05270000-0000-0000-0001-00000000000a\''
\set noName  '\'05270000-0000-0000-0001-00000000000b\''
\set blank   '\'05270000-0000-0000-0001-00000000000c\''
\set trim    '\'05270000-0000-0000-0001-00000000000d\''
\set dis     '\'05270000-0000-0000-0001-00000000000e\''
\set inv     '\'05270000-0000-0000-0001-00000000000f\''
\set seat    '\'05270000-0000-0000-0001-000000000010\''
\set old     '\'05270000-0000-0000-0001-000000000011\''
\set gone    '\'05270000-0000-0000-0001-000000000012\''
\set ownB    '\'05270000-0000-0000-0001-000000000013\''
\set whA1    '\'05270000-0000-0000-0002-000000000001\''
\set whA2    '\'05270000-0000-0000-0002-000000000002\''
\set whB1    '\'05270000-0000-0000-0002-000000000003\''
\set chA     '\'05270000-0000-0000-0003-000000000001\''
\set oSelf   '\'05270000-0000-0000-0004-000000000001\''
\set oAppr   '\'05270000-0000-0000-0004-000000000002\''
\set oW2     '\'05270000-0000-0000-0004-000000000003\''
\set oMuteOn '\'05270000-0000-0000-0004-000000000004\''
\set oNoName '\'05270000-0000-0000-0004-000000000005\''
\set oBlank  '\'05270000-0000-0000-0004-000000000006\''
\set oTrim   '\'05270000-0000-0000-0004-000000000007\''
\set oNoReq  '\'05270000-0000-0000-0004-000000000008\''
\set oBehalf '\'05270000-0000-0000-0004-000000000009\''
\set oBoth   '\'05270000-0000-0000-0004-00000000000a\''
\set oPortal '\'05270000-0000-0000-0004-00000000000b\''
\set oLink   '\'05270000-0000-0000-0004-00000000000c\''

-- ── Fixtures ───────────────────────────────────────────────────────────────
-- Nobody here has a row in push_tokens, so the push trigger on notifications
-- has no device to send to (P1 proves it queued nothing).
insert into auth.users (id, email, raw_user_meta_data) values
  (:own,     'own.b20@example.test',     '{}'::jsonb),
  (:adm,     'adm.b20@example.test',     '{}'::jsonb),
  (:mgr,     'mgr.b20@example.test',     '{}'::jsonb),
  (:mgrRev,  'mgrrev.b20@example.test',  '{}'::jsonb),
  (:stfAp,   'stfap.b20@example.test',   '{}'::jsonb),
  (:stfCh,   'stfch.b20@example.test',   '{}'::jsonb),
  (:stfMute, 'stfmute.b20@example.test', '{}'::jsonb),
  (:stfW2,   'stfw2.b20@example.test',   '{}'::jsonb),
  (:vwrAp,   'vwrap.b20@example.test',   '{}'::jsonb),
  (:stf,     'stf.b20@example.test',     '{}'::jsonb),
  (:noName,  'noname.b20@example.test',  '{}'::jsonb),
  (:blank,   'blank.b20@example.test',   '{}'::jsonb),
  (:trim,    'trim.b20@example.test',    '{}'::jsonb),
  (:dis,     'dis.b20@example.test',     '{}'::jsonb),
  (:inv,     'inv.b20@example.test',     '{}'::jsonb),
  (:seat,    'seat.b20@example.test',    '{}'::jsonb),
  (:old,     'old.b20@example.test',     '{}'::jsonb),
  (:gone,    'gone.b20@example.test',    '{}'::jsonb),
  (:ownB,    'ownb.b20@example.test',    '{}'::jsonb);
-- Profile names (the sign-up trigger made the rows).
update public.user_profiles set full_name = 'Posy Approver'  where id = :stfAp;
update public.user_profiles set full_name = 'Marlo Quince'   where id = :stf;
update public.user_profiles set full_name = null             where id = :noName;
update public.user_profiles set full_name = '   '            where id = :blank;
update public.user_profiles set full_name = '  Ines Tarrow ' where id = :trim;
insert into public.organizations (id, name, slug) values
  (:orgA, 'B20 Org A', 'b20-org-a'),
  (:orgB, 'B20 Org B', 'b20-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :own,     'owner',   now(), null),
  (:orgA, :adm,     'admin',   now(), null),
  (:orgA, :mgr,     'manager', now(), null),
  (:orgA, :mgrRev,  'manager', now(), null),
  (:orgA, :stfAp,   'staff',   now(), null),
  (:orgA, :stfCh,   'staff',   now(), null),
  (:orgA, :stfMute, 'staff',   now(), null),
  (:orgA, :stfW2,   'staff',   now(), null),
  (:orgA, :vwrAp,   'viewer',  now(), null),
  (:orgA, :stf,     'staff',   now(), null),
  (:orgA, :noName,  'staff',   now(), null),
  (:orgA, :blank,   'staff',   now(), null),
  (:orgA, :trim,    'staff',   now(), null),
  (:orgA, :dis,     'manager', now(), null),
  (:orgA, :inv,     'manager', null,  null),
  (:orgA, :seat,    'owner',   now(), now() + interval '30 minutes'),
  (:orgA, :old,     'owner',   now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :gone,    'staff',   now(), null),
  (:orgB, :ownB,    'owner',   now(), null);
update public.user_profiles set disabled_at = now() where id = :dis;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA1, :orgA, 'B20 W1', 'B20-W1', 'active'),
  (:whA2, :orgA, 'B20 W2', 'B20-W2', 'active'),
  (:whB1, :orgB, 'B20 B1', 'B20-B1', 'active');
insert into public.charters (id, organization_id, name, code, status) values
  (:chA, :orgA, 'B20 North', 'CB20N', 'active');
insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values
  (:orgA, :whA1, :chA);
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id, is_primary) values
  (:orgA, :stfAp,   :whA1, null, true),
  (:orgA, :stfCh,   :whA1, :chA, true),
  (:orgA, :stfMute, :whA1, null, true),
  (:orgA, :stfW2,   :whA2, null, true),
  (:orgA, :vwrAp,   :whA1, null, true),
  (:orgA, :stf,     :whA1, null, true),
  (:orgA, :noName,  :whA1, null, true),
  (:orgA, :blank,   :whA1, null, true),
  (:orgA, :trim,    :whA1, null, true),
  (:orgA, :gone,    :whA1, null, true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :mgrRev,  'orders:approve', false),
  (:orgA, :stfAp,   'orders:approve', true),
  (:orgA, :stfCh,   'orders:approve', true),
  (:orgA, :stfMute, 'orders:approve', true),
  (:orgA, :stfW2,   'orders:approve', true),
  (:orgA, :vwrAp,   'orders:approve', true),
  (:orgA, :gone,    'orders:approve', true);
insert into public.notification_preferences (user_id, push_order_request_created) values (:stfMute, false)
  on conflict (user_id) do update set push_order_request_created = false;
-- gone is removed: only the membership row goes (team removal).
delete from public.organization_members where organization_id = :orgA and user_id = :gone;

create temp table names (id uuid primary key, name text not null);
insert into names (id, name) values
  (:own, 'own'), (:adm, 'adm'), (:mgr, 'mgr'), (:mgrRev, 'mgrRev'), (:stfAp, 'stfAp'), (:stfCh, 'stfCh'),
  (:stfMute, 'stfMute'), (:stfW2, 'stfW2'), (:vwrAp, 'vwrAp'), (:stf, 'stf'), (:noName, 'noName'),
  (:blank, 'blank'), (:trim, 'trim'), (:dis, 'dis'), (:inv, 'inv'), (:seat, 'seat'), (:old, 'old'),
  (:gone, 'gone'), (:ownB, 'ownB');
create temp table push_before as select count(*) as n from net.http_request_queue;

-- Who got a New order request notice about this order (by name).
create function pg_temp.who(p_order uuid) returns text language sql as $$
  select coalesce(string_agg(coalesce(nm.name, n.user_id::text), ',' order by coalesce(nm.name, n.user_id::text) collate "C"), '')
    from public.notifications n
    left join pg_temp.names nm on nm.id = n.user_id
   where n.type = 'order_request.created' and n.metadata->>'order_request_id' = p_order::text
$$;
-- The titles of those notices, each once.
create function pg_temp.titles(p_order uuid) returns text language sql as $$
  select coalesce(string_agg(distinct n.title, ' || ' order by n.title), '(none)')
    from public.notifications n
   where n.type = 'order_request.created' and n.metadata->>'order_request_id' = p_order::text
$$;

-- ── The orders ─────────────────────────────────────────────────────────────
-- A member's own order: no typed name, as place_order_request writes it.
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
  values (:oSelf, :orgA, :whA1, 'pending_approval', 'internal', :stf, null, 'pickup');
-- An approver's own order.
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
  values (:oAppr, :orgA, :whA1, 'pending_approval', 'internal', :stfAp, null, 'pickup');
-- The other warehouse.
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
  values (:oW2, :orgA, :whA2, 'pending_approval', 'internal', :stf, null, 'pickup');

-- ══ A. Who is told (unchanged by 0527) ════════════════════════════════════
select is(pg_temp.who(:oSelf), 'adm,mgr,own,stfAp,stfCh',
  'A1: a W1 order tells the owner, the admin, the manager and the staff who approve orders in W1 (one of them through a charter row), once each');
select is(
  (select count(*)::int from public.notifications n
    where n.type = 'order_request.created' and n.metadata->>'order_request_id' = (:oSelf)::text and n.user_id = :stf),
  0,
  'A2: the requester, who does not approve orders, is not told about their own order');
select is(pg_temp.who(:oAppr), 'adm,mgr,own,stfAp,stfCh',
  'A3: an approver who places an order is told about it with the other approvers, once (decided: no change)');
select is(
  (select coalesce(string_agg(nm.name, ',' order by nm.name collate "C"), '')
     from pg_temp.names nm
    where nm.name in ('stfW2', 'vwrAp', 'mgrRev', 'stfMute')
      and exists (select 1 from public.notifications n
                   where n.type = 'order_request.created' and n.user_id = nm.id
                     and n.metadata->>'order_request_id' in ((:oSelf)::text, (:oAppr)::text))),
  '',
  'A4: nobody is told about a W1 order they may not act on or asked not to hear about: the approver of W2 only, the viewer who holds orders:approve, the manager whose orders:approve was revoked, the approver who turned the notice off');
select is(
  (select coalesce(string_agg(nm.name, ',' order by nm.name collate "C"), '')
     from pg_temp.names nm
    where nm.name in ('dis', 'inv', 'seat', 'old', 'gone', 'ownB')
      and exists (select 1 from public.notifications n where n.user_id = nm.id)),
  '',
  'A5: a disabled account, an invitation not yet accepted, a live and an expired Act-as seat, a removed member and another organization''s owner are told nothing at all');
select is(pg_temp.who(:oW2), 'adm,mgr,own,stfW2',
  'A6: a W2 order tells the owner, the admin, the manager and W2''s approver, and none of W1''s staff');
select is(
  (select count(*)::int || '/' || count(distinct (n.user_id, n.metadata->>'order_request_id'))::int
     from public.notifications n
    where n.type = 'order_request.created' and n.organization_id = :orgA),
  '14/14',
  'A7: one notice for each person and order (fourteen in all for the three orders), never two');

-- The muted approver turns the notice back on, and the next order tells them.
select is(
  (select count(*)::int from public.notifications n where n.user_id = :stfMute),
  0,
  'A8: the approver who turned New order requests off has been told nothing so far');
update public.notification_preferences set push_order_request_created = true where user_id = :stfMute;
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
  values (:oMuteOn, :orgA, :whA1, 'pending_approval', 'internal', :stf, null, 'pickup');
select is(pg_temp.who(:oMuteOn), 'adm,mgr,own,stfAp,stfCh,stfMute',
  'A9: once they turn it back on they are told about the next order, with the same people as before');
update public.notification_preferences set push_order_request_created = false where user_id = :stfMute;

-- ══ N. The title ═══════════════════════════════════════════════════════════
select is(pg_temp.titles(:oSelf), 'New order request from Marlo Quince',
  'N1: a member''s own order is named from their profile, for every person told');
select is(pg_temp.titles(:oAppr), 'New order request from Posy Approver',
  'N2: an approver''s own order is named from their profile too');
select is(pg_temp.titles(:oW2) || ' | ' || pg_temp.titles(:oMuteOn),
  'New order request from Marlo Quince | New order request from Marlo Quince',
  'N3: the same in the other warehouse and on a later order');

insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
  values (:oTrim, :orgA, :whA1, 'pending_approval', 'internal', :trim, null, 'pickup');
select is(pg_temp.titles(:oTrim), 'New order request from Ines Tarrow',
  'N4: spaces around the profile name are left out');

insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
  values (:oNoName, :orgA, :whA1, 'pending_approval', 'internal', :noName, null, 'pickup'),
         (:oBlank,  :orgA, :whA1, 'pending_approval', 'internal', :blank,  null, 'pickup');
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, requester_email, fulfillment_type)
  values (:oNoReq, :orgA, :whA1, 'pending_approval', 'internal', null, null, 'walkup.b20@example.test', 'pickup');
select is(pg_temp.titles(:oNoName) || ' | ' || pg_temp.titles(:oBlank) || ' | ' || pg_temp.titles(:oNoReq),
  'New order request | New order request | New order request',
  'N5: a member with no profile name, one whose name is only spaces and an order with no member behind it keep the plain title');
select is(
  (select count(*)::int from public.notifications n
    where n.type = 'order_request.created' and n.organization_id = :orgA and n.title like '%@%'),
  0,
  'N6: no title carries an email address');

insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, requester_email, fulfillment_type)
  values (:oBehalf, :orgA, :whA1, 'pending_approval', 'internal', null, 'Typed Name', 'typed.b20@example.test', 'pickup');
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
  values (:oBoth, :orgA, :whA1, 'pending_approval', 'internal', :stf, 'Typed Over Profile', 'pickup');
select is(pg_temp.titles(:oBehalf) || ' | ' || pg_temp.titles(:oBoth),
  'New order request from Typed Name | New order request from Typed Over Profile',
  'N7: a name typed on the order stays as it was, and wins over the profile name when both are there');

insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type)
  values (:oPortal, :orgA, :whA1, 'pending_approval', 'portal', :ownB, 'Portal Buyer', 'pickup');
select is(pg_temp.who(:oPortal) || ' | ' || pg_temp.titles(:oPortal),
  'adm,mgr,own,stfAp,stfCh | New order request from Portal Buyer',
  'N8: a portal order keeps its typed name and tells W1''s approvers, not the buyer');

-- A request-link order: nothing while it waits for its requester, then the
-- notice on confirmation, titled as before.
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_name, requester_email, fulfillment_type)
  values (:oLink, :orgA, :whA1, 'pending_confirmation', 'public_link', 'Link Person', 'link.b20@example.test', 'pickup');
create temp table link_before as select pg_temp.who(:oLink) as w;
update public.order_requests set status = 'pending_approval' where id = :oLink;
select is((select w from link_before) || ' | ' || pg_temp.who(:oLink) || ' | ' || pg_temp.titles(:oLink),
  ' | adm,mgr,own,stfAp,stfCh | New order request from Link Person',
  'N9: a request-link order tells nobody while it waits for confirmation, then W1''s approvers once, with the typed name');

-- ══ B. The rest of the notice ═════════════════════════════════════════════
select is(
  (select string_agg(distinct n.type || '|' || n.body || '|' || n.link || '|' || n.metadata::text, ' ## ')
     from public.notifications n
    where n.type = 'order_request.created' and n.metadata->>'order_request_id' = (:oSelf)::text),
  'order_request.created|A request is waiting for approval.|/dashboard/orders/05270000-0000-0000-0004-000000000001|'
  || jsonb_build_object('order_request_id', (:oSelf)::uuid, 'warehouse_id', (:whA1)::uuid, 'source', 'internal',
                        'requester_user_id', (:stf)::uuid, 'requester_email', null)::text,
  'B1: the type, body, link and metadata of the notice are as they were');
update public.order_requests set status = 'approved' where id = :oSelf;
select is(
  (select string_agg(coalesce(nm.name, n.user_id::text) || '|' || n.title || '|' || n.body, ' ## ')
     from public.notifications n left join pg_temp.names nm on nm.id = n.user_id
    where n.type = 'order_request.approved' and n.metadata->>'order_request_id' = (:oSelf)::text),
  'stf|Your order request was approved|Stock has been reserved.',
  'B2: the requester''s own notice on approval is as it was');

-- ══ P. No push ═════════════════════════════════════════════════════════════
select is(
  (select count(*)::int from public.push_tokens t where t.user_id in (select id from pg_temp.names))
  || '/' || ((select count(*) from net.http_request_queue) - (select n from push_before))::int,
  '0/0',
  'P1: none of these people has a device registered, and the push trigger queued no request');

-- ══ S. Shape ═══════════════════════════════════════════════════════════════
select is(
  (select pg_get_function_result(p.oid) || '/' || p.prosecdef::text || '/' || p.provolatile::text || '/'
          || coalesce(p.proconfig::text, 'null') || '/' || pg_get_userbyid(p.proowner)
          || '/' || has_function_privilege('anon', p.oid, 'execute')::text
          || '/' || has_function_privilege('authenticated', p.oid, 'execute')::text
          || '/' || has_function_privilege('service_role', p.oid, 'execute')::text
          || '/' || (p.proacl is not null and not exists (select 1 from unnest(p.proacl) a where a::text like '=%'))::text
     from pg_proc p where p.oid = to_regprocedure('public._notify_order_request_changes()')),
  'trigger/true/v/{search_path=public}/postgres/false/false/true/true',
  'S1: the function returns trigger, is SECURITY DEFINER with search_path public, is owned by postgres, and only the service role (and the owner) may run it: no PUBLIC entry, nothing for anon or authenticated');
select is(
  (select string_agg(t.tgname || '|' || t.tgenabled::text || '|' || pg_get_triggerdef(t.oid), ' ## ' order by t.tgname)
     from pg_trigger t
    where not t.tgisinternal and t.tgfoid = to_regprocedure('public._notify_order_request_changes()')),
  'trg_order_requests_notify|O|CREATE TRIGGER trg_order_requests_notify AFTER INSERT OR UPDATE ON public.order_requests '
  'FOR EACH ROW WHEN ((new.replacement_for_return_id IS NULL)) EXECUTE FUNCTION _notify_order_request_changes()',
  'S2: one trigger calls it, on order_requests after insert or update, for orders that are not replacements, and it is on');
select is(
  (select md5(p.prosrc) || '|' || md5(replace(p.prosrc, $a$
                    then ' from ' || new.requester_name
                    -- B20: an order a member places for themselves carries no
                    -- requester_name; name them from their profile. No profile
                    -- name: the title stays as it was. Never an email address.
                    else coalesce(' from ' || (select nullif(btrim(up.full_name), '')
                                                 from public.user_profiles up
                                                where up.id = new.requester_user_id), '')
               end;$a$, $b$
                    then ' from ' || new.requester_name else '' end;$b$))
     from pg_proc p where p.oid = to_regprocedure('public._notify_order_request_changes()')),
  'fe44a1d2e2fde8372276eed01e4fd606|28ebc201defa5d57d8ea10ee34c4521e',
  'S3: the body is 0527''s, and with the one title expression put back it is 0508''s body exactly (28ebc201): the audience, the preference check and every other notice are untouched');

select * from finish();
rollback;
