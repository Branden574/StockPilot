-- supabase/tests/0492_purchase_order_notices_follow_permission.test.sql
-- pgTAP proof for migration 0492: the purchase order status and receipt
-- notices go to the owners, admins and managers who hold
-- purchase_orders:manage and purchase_orders:read, and to the purchase
-- order's creator while a current member who may read it; nobody who may not
-- read the purchase order is told, and everyone 0422 told who keeps the
-- default permissions is still told, a creator who may not read their
-- purchase order aside.
--
-- Personas, organization A (warehouses A1 and A2; a place in no warehouse):
--   own        owner                    adm       admin
--   admNoRd    admin, purchase_orders:read revoked
--   admNoMan   admin, purchase_orders:manage revoked
--   admMute    admin with push_po_status off
--   mgr        manager                  mgrNoMan  manager, purchase_orders:manage revoked
--   stfA1      staff in A1                stfNoRd   staff in A1, read revoked
--   stfNone    staff in no warehouse      vwrA1     viewer in A1
--   dis        admin whose account is disabled
--   seat       a live support Act-as seat (an owner row with an expiry ahead)
-- Organization B: ownB owner; admB admin under an organization revoke of
-- purchase_orders:manage for admins; admBGr admin granted it back for
-- themselves.
-- Purchase orders of A: pA1 (to A1, by stfA1), pA2 (to A2, by stfA1), pNoRd
-- (to A1, by stfNoRd), pVw (to A1, by vwrA1), pMgr (to A2, by mgr), pND (no
-- destination, by stfNone), pOL (to the place in no warehouse, by stfNone);
-- pB (in B, by ownB).
--
-- C1. Posture of the two new functions; the two triggers keep theirs.
-- P1. _notify_po_audience equals, for every persona, role owner, admin or
--     manager AND has_permission(manage) AND has_permission(read) run as
--     that persona.
-- P2. _notify_po_readable_by equals purchase_orders_select run as that
--     persona, for every persona and purchase order (the seat aside); the
--     seat, a null member and a missing purchase order are false.
-- S.  Status changes: who is told for each purchase order.
-- R.  Posted receipts: who is told.
-- B.  Before and after: everyone 0422's rule told (the creator while a
--     member, and every owner, admin and manager) who keeps the default
--     permissions and has push_po_status on is told by 0492, except a
--     creator who may not read their purchase order.
-- C3. Restatement: each restated body with 0492's lines put back is 0422's.
--
-- Statement discipline: every write a check depends on runs in its own
-- statement before the check. begin/rollback: nothing leaks.
-- Namespace 04920000.

begin;

select plan(15);

\set orgA     '\'04920000-0000-0000-0000-0000000000a0\''
\set orgB     '\'04920000-0000-0000-0000-0000000000b0\''
\set whA1     '\'04920000-0000-0000-0000-0000000001a1\''
\set whA2     '\'04920000-0000-0000-0000-0000000001a2\''
\set locA1    '\'04920000-0000-0000-0000-0000000002a1\''
\set locA2    '\'04920000-0000-0000-0000-0000000002a2\''
\set locOrg   '\'04920000-0000-0000-0000-0000000002a9\''
\set own      '\'04920000-0000-0000-0001-000000000001\''
\set adm      '\'04920000-0000-0000-0001-000000000002\''
\set admNoRd  '\'04920000-0000-0000-0001-000000000003\''
\set admNoMan '\'04920000-0000-0000-0001-000000000004\''
\set admMute  '\'04920000-0000-0000-0001-000000000005\''
\set mgr      '\'04920000-0000-0000-0001-000000000006\''
\set stfA1    '\'04920000-0000-0000-0001-000000000007\''
\set stfNoRd  '\'04920000-0000-0000-0001-000000000008\''
\set stfNone  '\'04920000-0000-0000-0001-000000000009\''
\set vwrA1    '\'04920000-0000-0000-0001-00000000000a\''
\set dis      '\'04920000-0000-0000-0001-00000000000b\''
\set seat     '\'04920000-0000-0000-0001-00000000000c\''
\set ownB     '\'04920000-0000-0000-0001-00000000000d\''
\set admB     '\'04920000-0000-0000-0001-00000000000e\''
\set admBGr   '\'04920000-0000-0000-0001-00000000000f\''
\set mgrNoMan '\'04920000-0000-0000-0001-000000000010\''
\set pA1      '\'04920000-0000-0000-0004-000000000001\''
\set pA2      '\'04920000-0000-0000-0004-000000000002\''
\set pNoRd    '\'04920000-0000-0000-0004-000000000003\''
\set pVw      '\'04920000-0000-0000-0004-000000000004\''
\set pMgr     '\'04920000-0000-0000-0004-000000000005\''
\set pND      '\'04920000-0000-0000-0004-000000000006\''
\set pOL      '\'04920000-0000-0000-0004-000000000007\''
\set pB       '\'04920000-0000-0000-0004-000000000008\''
\set rA1      '\'04920000-0000-0000-0005-000000000001\''
\set rA2      '\'04920000-0000-0000-0005-000000000002\''

-- ══ Fixtures (superuser) ═════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own,      'own.po-notice@example.test',      '{}'::jsonb),
  (:adm,      'adm.po-notice@example.test',      '{}'::jsonb),
  (:admNoRd,  'admnord.po-notice@example.test',  '{}'::jsonb),
  (:admNoMan, 'admnoman.po-notice@example.test', '{}'::jsonb),
  (:admMute,  'admmute.po-notice@example.test',  '{}'::jsonb),
  (:mgr,      'mgr.po-notice@example.test',      '{}'::jsonb),
  (:stfA1,    'stfa1.po-notice@example.test',    '{}'::jsonb),
  (:stfNoRd,  'stfnord.po-notice@example.test',  '{}'::jsonb),
  (:stfNone,  'stfnone.po-notice@example.test',  '{}'::jsonb),
  (:vwrA1,    'vwra1.po-notice@example.test',    '{}'::jsonb),
  (:dis,      'dis.po-notice@example.test',      '{}'::jsonb),
  (:seat,     'seat.po-notice@example.test',     '{}'::jsonb),
  (:ownB,     'ownb.po-notice@example.test',     '{}'::jsonb),
  (:admB,     'admb.po-notice@example.test',     '{}'::jsonb),
  (:admBGr,   'admbgr.po-notice@example.test',   '{}'::jsonb),
  (:mgrNoMan, 'mgrnoman.po-notice@example.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'PO Notice Probe A', 'po-notice-probe-a'),
  (:orgB, 'PO Notice Probe B', 'po-notice-probe-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :own,      'owner',   now(), null),
  (:orgA, :adm,      'admin',   now(), null),
  (:orgA, :admNoRd,  'admin',   now(), null),
  (:orgA, :admNoMan, 'admin',   now(), null),
  (:orgA, :admMute,  'admin',   now(), null),
  (:orgA, :mgr,      'manager', now(), null),
  (:orgA, :mgrNoMan, 'manager', now(), null),
  (:orgA, :stfA1,    'staff',   now(), null),
  (:orgA, :stfNoRd,  'staff',   now(), null),
  (:orgA, :stfNone,  'staff',   now(), null),
  (:orgA, :vwrA1,    'viewer',  now(), null),
  (:orgA, :dis,      'admin',   now(), null),
  (:orgA, :seat,     'owner',   now(), now() + interval '30 minutes'),
  (:orgB, :ownB,     'owner',   now(), null),
  (:orgB, :admB,     'admin',   now(), null),
  (:orgB, :admBGr,   'admin',   now(), null);
update public.user_profiles set disabled_at = now() where id = :dis;
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:orgA, 'receiving', true, 'optional', '{}'::jsonb), (:orgA, 'purchase_orders', true, 'optional', '{}'::jsonb)
on conflict (organization_id, module_id) do update set enabled = excluded.enabled;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA1, :orgA, 'PO Notice A1', 'PONA1', 'active'),
  (:whA2, :orgA, 'PO Notice A2', 'PONA2', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stfA1, :whA1, true), (:orgA, :stfNoRd, :whA1, true), (:orgA, :vwrA1, :whA1, true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :admNoRd,  'purchase_orders:read',   false),
  (:orgA, :admNoMan, 'purchase_orders:manage', false),
  (:orgA, :stfNoRd,  'purchase_orders:read',   false),
  (:orgA, :mgrNoMan, 'purchase_orders:manage', false),
  (:orgB, :admBGr,   'purchase_orders:manage', true);
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgB, 'admin', 'purchase_orders:manage', false);
insert into public.notification_preferences (user_id, push_po_status) values (:admMute, false)
  on conflict (user_id) do update set push_po_status = false;
insert into public.locations (id, organization_id, warehouse_id, name, type, kind) values
  (:locA1,  :orgA, :whA1, 'PO Notice Bin A1', 'bin', null),
  (:locA2,  :orgA, :whA2, 'PO Notice Bin A2', 'bin', null),
  (:locOrg, :orgA, null,  'PO Notice Org Site', 'warehouse', null);
insert into public.purchase_orders (id, organization_id, po_number, status, destination_location_id, created_by) values
  (:pA1,   :orgA, 'PO-NOTICE-1', 'draft', :locA1,  :stfA1),
  (:pA2,   :orgA, 'PO-NOTICE-2', 'draft', :locA2,  :stfA1),
  (:pNoRd, :orgA, 'PO-NOTICE-3', 'draft', :locA1,  :stfNoRd),
  (:pVw,   :orgA, 'PO-NOTICE-4', 'draft', :locA1,  :vwrA1),
  (:pMgr,  :orgA, 'PO-NOTICE-5', 'draft', :locA2,  :mgr),
  (:pND,   :orgA, 'PO-NOTICE-6', 'draft', null,    :stfNone),
  (:pOL,   :orgA, 'PO-NOTICE-7', 'draft', :locOrg, :stfNone),
  (:pB,    :orgB, 'PO-NOTICE-B', 'draft', null,    :ownB);

create temp table names (id uuid primary key, name text not null, org uuid not null, role text not null, seat boolean not null default false);
insert into names (id, name, org, role, seat) values
  (:own, 'own', :orgA, 'owner', false), (:adm, 'adm', :orgA, 'admin', false),
  (:admNoRd, 'admNoRd', :orgA, 'admin', false), (:admNoMan, 'admNoMan', :orgA, 'admin', false),
  (:admMute, 'admMute', :orgA, 'admin', false), (:mgr, 'mgr', :orgA, 'manager', false),
  (:mgrNoMan, 'mgrNoMan', :orgA, 'manager', false),
  (:stfA1, 'stfA1', :orgA, 'staff', false), (:stfNoRd, 'stfNoRd', :orgA, 'staff', false),
  (:stfNone, 'stfNone', :orgA, 'staff', false), (:vwrA1, 'vwrA1', :orgA, 'viewer', false),
  (:dis, 'dis', :orgA, 'admin', false), (:seat, 'seat', :orgA, 'owner', true),
  (:ownB, 'ownB', :orgB, 'owner', false), (:admB, 'admB', :orgB, 'admin', false),
  (:admBGr, 'admBGr', :orgB, 'admin', false);
create temp table pos (id uuid primary key, label text not null);
insert into pos (id, label) values
  (:pA1, 'pA1'), (:pA2, 'pA2'), (:pNoRd, 'pNoRd'), (:pVw, 'pVw'), (:pMgr, 'pMgr'), (:pND, 'pND'), (:pOL, 'pOL'), (:pB, 'pB');

-- has_permission as the persona (auth.uid() = p_sub), as 0422's suite asks it.
create function pg_temp.hp(p_sub uuid, p_org uuid, p_perm text) returns boolean language plpgsql as $$
declare v boolean;
begin
  perform set_config('request.jwt.claim.sub', p_sub::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated')::text, true);
  v := public.has_permission(p_org, p_perm);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- Can the persona read the purchase order through the Data API
-- (purchase_orders_select run as that persona); ALWAYS undone.
create function pg_temp.sees(p_sub uuid, p_po uuid) returns boolean language plpgsql as $$
declare v boolean; st text; msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('role', 'authenticated', true);
    select exists (select 1 from public.purchase_orders where id = p_po) into v;
    raise exception using errcode = 'XX499', message = v::text;
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st = 'XX499' then return msg::boolean; end if;
    raise;
  end;
end $$;
-- Who received a notification of this type about this purchase order (names).
create function pg_temp.who(p_type text, p_po uuid) returns text language sql as $$
  select coalesce(string_agg(coalesce(nm.name, n.user_id::text), ',' order by coalesce(nm.name, n.user_id::text) collate "C"), '')
    from public.notifications n
    left join pg_temp.names nm on nm.id = n.user_id
   where n.type = p_type and n.metadata->>'po_id' = p_po::text
$$;

-- ══ C1. Posture ═════════════════════════════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || '=' || p.prosecdef::text || '/' || p.provolatile::text || '/'
                     || coalesce(p.proconfig::text, 'null') || '/' || pg_get_userbyid(p.proowner)
                     || '/' || has_function_privilege('anon', p.oid, 'execute')::text
                     || '/' || has_function_privilege('authenticated', p.oid, 'execute')::text
                     || '/' || has_function_privilege('service_role', p.oid, 'execute')::text
                     || '/' || (p.proacl is not null and not exists (select 1 from unnest(p.proacl) a where a::text like '=%'))::text
                     || '/' || (obj_description(p.oid, 'pg_proc') ~ '0492')::text,
                     ' ' order by p.oid::regprocedure::text collate "C")
     from pg_proc p
    where p.oid in (to_regprocedure('public._notify_po_audience(uuid)'), to_regprocedure('public._notify_po_readable_by(uuid,uuid)'))),
  '_notify_po_audience(uuid)=true/s/{search_path=public}/postgres/false/false/true/true/true '
  || '_notify_po_readable_by(uuid,uuid)=true/s/{search_path=public}/postgres/false/false/true/true/true',
  'C1a: the two new functions are STABLE SECURITY DEFINER with search_path pinned, owned by postgres, EXECUTE to service_role only (no PUBLIC entry), and their comments name 0492');
select is(
  (select string_agg(p.proname || '=' || p.prosecdef::text || '/' || coalesce(p.proconfig::text, 'null')
                     || '/' || has_function_privilege('anon', p.oid, 'execute')::text
                     || '/' || has_function_privilege('authenticated', p.oid, 'execute')::text
                     || '/' || (obj_description(p.oid, 'pg_proc') ~ '0492')::text,
                     ' ' order by p.proname collate "C")
     from pg_proc p
    where p.oid in ('public._notify_po_status()'::regprocedure, 'public._notify_receipt_posted()'::regprocedure)),
  '_notify_po_status=true/{search_path=public}/false/false/true _notify_receipt_posted=true/{search_path=public}/false/false/true',
  'C1b: the two notice triggers stay SECURITY DEFINER with search_path pinned and no anon or authenticated EXECUTE, and their comments name 0492');

-- ══ P1. The audience, as has_permission answers ════════════════════════════
select is(
  (select coalesce(string_agg(n.name, ',' order by n.name collate "C"), '')
     from pg_temp.names n
     join public._notify_po_audience(n.org) a on a.user_id = n.id),
  'adm,admBGr,admMute,mgr,own,ownB',
  'P1a: _notify_po_audience answers the owners, admins and managers who hold Manage and View purchase orders: not an admin or manager without either (by their own override, or by the organization''s role override), not staff or a viewer, not a disabled admin or an Act-as seat; an admin granted manage back by their own override is in');
select is(
  (select coalesce(string_agg(n.name, ',' order by n.name collate "C"), '')
     from pg_temp.names n
    where not n.seat and n.id <> '04920000-0000-0000-0001-00000000000b'::uuid
      and n.role in ('owner', 'admin', 'manager')
      and pg_temp.hp(n.id, n.org, 'purchase_orders:manage')
      and pg_temp.hp(n.id, n.org, 'purchase_orders:read')),
  'adm,admBGr,admMute,mgr,own,ownB',
  'P1b: the same set by the rule (roles owner, admin and manager; both permissions) run through has_permission as each persona, the disabled account and the seat aside');

-- ══ P2. Readable-by equals purchase_orders_select as that persona ═══════════
select is(
  (select coalesce(string_agg(n.name || ':' || p.label, ',' order by n.name collate "C", p.label collate "C"), '')
     from pg_temp.names n cross join pg_temp.pos p
    where not n.seat
      and public._notify_po_readable_by(p.id, n.id) is distinct from pg_temp.sees(n.id, p.id)),
  '',
  'P2a: for every persona (the seat aside) and every purchase order, _notify_po_readable_by answers what purchase_orders_select answers that persona through the Data API');
select is(
  (select string_agg(p.label, ',' order by p.label collate "C")
     from pg_temp.pos p where public._notify_po_readable_by(p.id, '04920000-0000-0000-0001-000000000007'::uuid)),
  'pA1,pND,pNoRd,pOL,pVw',
  'P2b: staff in A1 may read the purchase orders going to A1 (whoever drafted them) and those with no warehouse, never A2''s or another organization''s (the P2a set is not empty by accident)');
select is(
  public._notify_po_readable_by(:pA1, :seat)::text || ' ' || pg_temp.sees(:seat, :pA1)::text || ' '
  || public._notify_po_readable_by(:pA1, null)::text || ' '
  || public._notify_po_readable_by('04920000-0000-0000-0004-0000000000ff', :own)::text,
  'false true false false',
  'P2c: a live Act-as seat reads the purchase order through the Data API but is never told; a null member and a missing purchase order are false');

-- ══ S. Status changes ═══════════════════════════════════════════════════════
update public.purchase_orders set status = 'ordered'
 where id in (:pA1, :pA2, :pNoRd, :pVw, :pMgr, :pND, :pOL, :pB);
select is(pg_temp.who('purchase_order.status_changed', :pA1) || ' | ' || pg_temp.who('purchase_order.status_changed', :pA2),
  'adm,mgr,own,stfA1 | adm,mgr,own',
  'S1: A1''s purchase order tells the owner, the admin and the manager with both permissions and its creator in A1; A2''s tells the same three but not its creator, who may not read it. Never an admin or manager without either permission, an admin with push_po_status off, a disabled admin or an Act-as seat');
select is(pg_temp.who('purchase_order.status_changed', :pNoRd) || ' | ' || pg_temp.who('purchase_order.status_changed', :pVw) || ' | '
          || pg_temp.who('purchase_order.status_changed', :pMgr),
  'adm,mgr,own | adm,mgr,own,vwrA1 | adm,mgr,own',
  'S2: a creator whose View purchase orders was taken away is not told; a viewer who reads A1 is told about the one they created; a manager who created one is told once');
select is(pg_temp.who('purchase_order.status_changed', :pND) || ' | ' || pg_temp.who('purchase_order.status_changed', :pOL) || ' | '
          || pg_temp.who('purchase_order.status_changed', :pB),
  'adm,mgr,own,stfNone | adm,mgr,own,stfNone | admBGr,ownB',
  'S3: staff in no warehouse are told about their purchase orders with no destination or to a place in no warehouse; in organization B the owner and the admin granted manage back, not the admin under the role revoke');

-- ══ R. Posted receipts ══════════════════════════════════════════════════════
insert into public.receipts (id, organization_id, purchase_order_id, warehouse_id, receipt_number, status, received_by, immutable_hash) values
  (:rA1, :orgA, :pA1, :whA1, 'PO-NOTICE-R1', 'posted', :mgr, 'hash-po-notice-1'),
  (:rA2, :orgA, :pA2, :whA2, 'PO-NOTICE-R2', 'posted', :mgr, 'hash-po-notice-2');
select is(pg_temp.who('po.received', :pA1) || ' | ' || pg_temp.who('po.received', :pA2),
  'adm,mgr,own,stfA1 | adm,mgr,own',
  'R1: a posted receipt tells the same people as a status change: on A1''s purchase order its creator in A1 too, on A2''s not its creator');
select is(
  (select count(*)::int from public.notifications n
    where n.user_id in ('04920000-0000-0000-0001-000000000003'::uuid, '04920000-0000-0000-0001-000000000004'::uuid,
                        '04920000-0000-0000-0001-000000000005'::uuid, '04920000-0000-0000-0001-00000000000b'::uuid,
                        '04920000-0000-0000-0001-00000000000c'::uuid, '04920000-0000-0000-0001-000000000008'::uuid,
                        '04920000-0000-0000-0001-00000000000e'::uuid, '04920000-0000-0000-0001-000000000010'::uuid)
      and n.type in ('purchase_order.status_changed', 'po.received')),
  0,
  'R2: across every status change and receipt above, the admins without either permission or with push_po_status off, the manager without manage, the disabled admin, the Act-as seat, the creator without read and the admin under the role revoke got nothing');

-- ══ B. Before and after ═════════════════════════════════════════════════════
-- 0422's rule, still callable: the creator while a current member, and
-- _notify_recipients (every accepted owner, admin and manager, never a
-- disabled account or an Act-as seat). Kept to the people with the default
-- permissions (no override of their own or of their role) and
-- push_po_status on; listed: everyone it told about a status change whom
-- 0492 did not tell.
select is(
  (select coalesce(string_agg(nm.name || ':' || p.label, ',' order by nm.name collate "C", p.label collate "C"), '')
     from pg_temp.pos p
     join public.purchase_orders po on po.id = p.id
     cross join lateral (
       select po.created_by as u
        where public._notify_is_current_member(po.organization_id, po.created_by)
       union
       select r.user_id from public._notify_recipients(po.organization_id) r
     ) old
     join pg_temp.names nm on nm.id = old.u
    where not exists (select 1 from public.user_permission_overrides o
                       where o.organization_id = po.organization_id and o.user_id = old.u)
      and not exists (select 1 from public.role_permission_overrides r
                       where r.organization_id = po.organization_id and r.role = nm.role)
      and not exists (select 1 from public.notification_preferences np
                       where np.user_id = old.u and np.push_po_status = false)
      and not exists (select 1 from public.notifications n
                       where n.user_id = old.u and n.type = 'purchase_order.status_changed'
                         and n.metadata->>'po_id' = p.id::text)),
  'stfA1:pA2',
  'B1: everyone 0422''s rule told about a status change who has the default permissions and push_po_status on is still told, every owner, admin and manager included; the one exception is the staff creator of the purchase order to A2, a warehouse they are not assigned to, which purchase_orders_select does not show them');

-- ══ C3. Restatement ═════════════════════════════════════════════════════════
-- 0492's two changes in each body put back to 0422's lines give 0422's md5.
select is(
  (select md5(replace(replace(p.prosrc,
     $n$      -- 0492: the owners, admins and managers who hold Manage and View purchase orders.
      select user_id from public._notify_po_audience(new.organization_id)$n$,
     $o$      select user_id from public._notify_recipients(new.organization_id)$o$),
     $n$
      -- 0492: only people who may read this purchase order.
      and public._notify_po_readable_by(new.id, u)$n$, ''))
     from pg_proc p where p.oid = 'public._notify_po_status()'::regprocedure),
  'fd39932ad6c3c21b3e4e8d19a219845c',
  'C3a: _notify_po_status is 0422''s body (fd39932a) with exactly the audience line and the readable-by term changed');
select is(
  (select md5(replace(replace(p.prosrc,
     $n$      -- 0492: the owners, admins and managers who hold Manage and View purchase orders.
      select user_id from public._notify_po_audience(new.organization_id)$n$,
     $o$      select user_id from public._notify_recipients(new.organization_id)$o$),
     $n$
      -- 0492: only people who may read this purchase order.
      and public._notify_po_readable_by(v_po.id, u)$n$, ''))
     from pg_proc p where p.oid = 'public._notify_receipt_posted()'::regprocedure),
  'bddb6f437039c85464cf9de3f96cb86a',
  'C3b: _notify_receipt_posted is 0422''s body (bddb6f43) with exactly the audience line and the readable-by term changed');

select * from finish();
rollback;
