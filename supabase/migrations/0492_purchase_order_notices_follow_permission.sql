-- 0492_purchase_order_notices_follow_permission.sql
--
-- PURCHASE ORDER NOTICES FOLLOW THE PERMISSIONS AND THE PURCHASE ORDER'S
-- WAREHOUSE. The two database notices about a purchase order ("PO ... is now
-- ...", written when its status changes, and "Items received against PO
-- ...", written when a receipt is posted) go to the organization's owners,
-- admins and managers who hold both purchase_orders:manage and
-- purchase_orders:read now, overrides applied, plus the purchase order's
-- creator while they are a current member; and only to those of them who
-- may read that purchase order. The roles are the ones these notices have
-- always gone to (0422's _notify_recipients), so with the default
-- permissions every owner, admin and manager is told as before. Nobody who
-- was not told before is told now.
--
-- ── WHAT IT DOES ───────────────────────────────────────────────────────────
--   1. public._notify_po_audience(org): the accepted owners, admins and
--      managers of org who hold purchase_orders:manage and
--      purchase_orders:read, both resolved by 0422's
--      _notify_recipients_with_permission (has_permission's precedence: the
--      owner always; anyone else by their user override, then their role's
--      override, then their role's default). Never an Act-as
--      seat, an invite not yet accepted or a disabled account.
--   2. public._notify_po_readable_by(purchase order, member): purchase_orders_
--      select's three rules resolved for that member, in the notice form: a
--      current member (never an Act-as seat) who holds purchase_orders:read
--      (the same resolver), and, below manager, the purchase order has no
--      destination, or its place is in no warehouse, or in one the member may
--      read (user_can_access_warehouse 'read': staff and viewers assigned to
--      it). False for a null member or a missing purchase order.
--      Both are plpgsql, STABLE, SECURITY DEFINER, with EXECUTE to
--      service_role only (the 0318 idiom): each is a roster or access oracle
--      for any id. Their only callers are the two notice triggers, which are
--      SECURITY DEFINER and reach them as their owner.
--   3. _notify_po_status and _notify_receipt_posted (0422's bodies): the
--      owners, admins and managers of _notify_recipients are replaced by
--      _notify_po_audience (the same three roles, narrowed by the two
--      permissions), and every recipient, the creator included, must pass
--      _notify_po_readable_by. Every title, body, type, link, metadata
--      and the push_po_status gate are byte for byte as they were (pgTAP C3
--      puts the old lines back and gets 0422's md5).
--   _notify_recipients itself is unchanged: the stock, bundle and order
--   notices keep the owners, admins and managers.
--
-- ── WHO SEES A DIFFERENCE ──────────────────────────────────────────────────
-- Fewer people get these two notices (in-app rows and phone pushes), never
-- more, and only people whose permissions or warehouses were changed from
-- the defaults: an owner's never changes (the owner holds everything); an
-- admin or manager whose purchase_orders:manage or :read was taken away by
-- an override no longer gets them; a creator whose purchase_orders:read was
-- taken away, or whose purchase order goes to a warehouse they are not
-- assigned to (purchase_orders_select already hides that purchase order
-- from them), no longer gets them. Every owner, admin and manager with the
-- default permissions, and every creator who may read their purchase
-- order, is told as before.
--
-- ── PARITY ─────────────────────────────────────────────────────────────────
-- The permission pair is the web's PURCHASE_ORDER_NOTICE_AUDIENCE
-- (notice-audience.ts: purchase_orders:manage and purchase_orders:read).
-- The roles differ on purpose: the web's three purchase order notices
-- (a purchase order was edited, the auto-reorder run, the recurring
-- purchase order run) have gone to owners and admins only, and these two database notices have gone to
-- owners, admins and managers; each keeps its own roles, so nobody is added
-- or dropped by the role. The permission precedence is 0422's resolver,
-- whose own pgTAP (T2) keeps it equal to has_permission.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- Functions and comments only, all plpgsql (names resolve when they run), so
-- no table lock is taken: CREATE OR REPLACE FUNCTION and COMMENT hold a lock
-- on the function only. A trigger already running finishes on the body it
-- started with; a row written while the file runs is told by the old body
-- until the file commits.
--
-- ── GRANTS ─────────────────────────────────────────────────────────────────
-- No table, view or sequence is created. Each new function's EXECUTE is
-- revoked from public, anon, authenticated and service_role and granted to
-- service_role only. CREATE OR REPLACE keeps the owner and grants of the two
-- restated trigger functions (no API-role EXECUTE since 0329 and 0396).
--
-- ── DATA SAFETY ────────────────────────────────────────────────────────────
-- No row is written, changed or removed. The preflight stops the file before
-- any change unless every body it restates or relies on is the one it was
-- written against.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- None new at run time. The preflight raises 55000 with hint
-- po_notices_preflight. Never 40001 or 40P01.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
-- The two bodies restated here (0422), and the four this file's new code
-- calls, must be the ones it was written against (main at 0490; the release
-- kit reads production's md5s again before the push). The new names must be
-- free. Anything else is drift: stop before changing anything.
do $pre0492$
declare
  v_bad text := '';
  r record;
begin
  for r in
    select v.sig, v.want, p.oid as poid,
           md5(p.prosrc) || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') as got,
           pg_get_userbyid(p.proowner) as own
      from (values
        ('public._notify_po_status()',                       'fd39932ad6c3c21b3e4e8d19a219845c|true|search_path=public'),
        ('public._notify_receipt_posted()',                  'bddb6f437039c85464cf9de3f96cb86a|true|search_path=public'),
        ('public._notify_recipients_with_permission(uuid,text)', '7c871c5b1248d894cd89280e416c5493|true|search_path=public'),
        ('public._notify_is_current_member(uuid,uuid)',      '9b13426ef2beeb9511c8c0fe6f325741|true|search_path=public'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '76b4170f3d393e8a1f293ca3d4895955|true|search_path=public'),
        ('public.has_permission(uuid,text)',                 'cc0accdad7e2fdf4f88aa82aa887e85f|true|search_path=public')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or r.own <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (%s, owner %s);', r.sig, r.got, r.own);
    end if;
  end loop;

  if to_regprocedure('public._notify_po_audience(uuid)') is not null
     or to_regprocedure('public._notify_po_readable_by(uuid,uuid)') is not null then
    v_bad := v_bad || ' a function this file adds already exists;';
  end if;

  if v_bad <> '' then
    raise exception 'po_notices_preflight: %', v_bad
      using errcode = '55000', hint = 'po_notices_preflight';
  end if;
end
$pre0492$;

-- ═══ 1. Who is told about purchase orders ══════════════════════════════════
-- The roles these notices have always gone to (owner, admin, manager),
-- holding purchase_orders:manage and purchase_orders:read now (the web's
-- PURCHASE_ORDER_NOTICE_AUDIENCE permission pair). Owners, admins and
-- managers read every purchase order of the organization once they hold
-- read (purchase_orders_select), so no per-order term is needed here; the
-- triggers ask _notify_po_readable_by of everyone anyway.
create function public._notify_po_audience(p_org uuid)
returns table(user_id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return query
    select m.user_id
      from public._notify_recipients_with_permission(p_org, 'purchase_orders:manage') m
      join public._notify_recipients_with_permission(p_org, 'purchase_orders:read') r
        on r.user_id = m.user_id
      join public.organization_members om
        on om.organization_id = p_org and om.user_id = m.user_id
     where om.role in ('owner', 'admin', 'manager');
end;
$$;

revoke all on function public._notify_po_audience(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public._notify_po_audience(uuid) to service_role;

comment on function public._notify_po_audience(uuid) is
  'Who is told about purchase orders (0492): the accepted owners, admins and managers of the organization who hold purchase_orders:manage and purchase_orders:read, both by _notify_recipients_with_permission (has_permission''s precedence; never an Act-as seat, an invite or a disabled account). The permission pair is the web''s PURCHASE_ORDER_NOTICE_AUDIENCE (notice-audience.ts); the roles are the ones 0422 told. SECURITY DEFINER, EXECUTE to service_role only; its callers are the purchase order notice triggers.';

-- ═══ 2. May this member read this purchase order ══════════════════════════
-- purchase_orders_select's three rules for a member other than the caller,
-- in the notice form (a current member, never an Act-as seat).
create function public._notify_po_readable_by(p_po_id uuid, p_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org  uuid;
  v_dest uuid;
  v_role text;
  v_wh   uuid;
begin
  if p_user_id is null then
    return false;
  end if;
  select p.organization_id, p.destination_location_id
    into v_org, v_dest
    from public.purchase_orders p
   where p.id = p_po_id;
  if not found then
    return false;
  end if;

  -- 1 and 2: a current member holding purchase_orders:read.
  if not exists (select 1
                   from public._notify_recipients_with_permission(v_org, 'purchase_orders:read') r
                  where r.user_id = p_user_id) then
    return false;
  end if;

  -- 3: the warehouse rule. Managers and above read every purchase order;
  -- below them, one with no destination, one to a place in no warehouse, or
  -- one to a place in a warehouse they may read.
  select m.role into v_role
    from public.organization_members m
   where m.organization_id = v_org and m.user_id = p_user_id;
  if v_role in ('owner', 'admin', 'manager') or v_dest is null then
    return true;
  end if;
  select l.warehouse_id into v_wh from public.locations l where l.id = v_dest;
  if not found then
    return false;
  end if;
  return v_wh is null or public.user_can_access_warehouse(p_user_id, v_wh, 'read');
end;
$$;

revoke all on function public._notify_po_readable_by(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public._notify_po_readable_by(uuid, uuid) to service_role;

comment on function public._notify_po_readable_by(uuid, uuid) is
  'May this member read this purchase order (0492): purchase_orders_select''s three rules resolved for p_user_id in the notice form: a current member (never an Act-as seat, an invite or a disabled account) holding purchase_orders:read (_notify_recipients_with_permission), and below manager no destination, a place in no warehouse, or a warehouse the member may read (user_can_access_warehouse read). False for a null member or a missing purchase order. SECURITY DEFINER, EXECUTE to service_role only; its callers are the purchase order notice triggers.';

-- ═══ 3. The two notices ════════════════════════════════════════════════════
-- Two changed places in each, marked 0492; everything else is 0422's body
-- byte for byte (pgTAP C3 puts the old lines back and gets 0422's md5).
-- _notify_po_status: restated from 0422; md5(prosrc) fd39932ad6c3c21b3e4e8d19a219845c.
create or replace function public._notify_po_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid;
  link_url text;
  notif_title text;
  notif_body text;
begin
  if old.status is null or new.status is null then
    return new;
  end if;
  if old.status = new.status then
    return new;
  end if;

  link_url := '/dashboard/purchase-orders/' || new.id::text;
  notif_title := 'PO ' || coalesce(new.po_number, new.id::text) ||
                 ' is now ' || new.status;
  notif_body := 'Status changed from ' || old.status || ' to ' || new.status || '.';

  for uid in
    select distinct u
    from (
      select new.created_by as u
       -- The creator only while still a member of the organization:
       -- removing someone, or their leaving, deletes only the membership row.
       where public._notify_is_current_member(new.organization_id, new.created_by)
      union
      -- 0492: the owners, admins and managers who hold Manage and View purchase orders.
      select user_id from public._notify_po_audience(new.organization_id)
    ) s
    where u is not null
      -- 0492: only people who may read this purchase order.
      and public._notify_po_readable_by(new.id, u)
  loop
    -- Honor the per-user push_po_status opt-out. Treat a missing prefs
    -- row as opt-in for backwards-compat with existing accounts that
    -- haven't touched the (currently unsurfaced) settings UI.
    if exists (
      select 1 from public.notification_preferences
      where user_id = uid and push_po_status = true
    ) or not exists (
      select 1 from public.notification_preferences where user_id = uid
    ) then
      insert into public.notifications (
        organization_id, user_id, type, title, body, link, metadata
      ) values (
        new.organization_id,
        uid,
        'purchase_order.status_changed',
        notif_title,
        notif_body,
        link_url,
        jsonb_build_object(
          'po_id', new.id,
          'po_number', new.po_number,
          'from_status', old.status,
          'to_status', new.status
        )
      );
    end if;
  end loop;
  return new;
end;
$$;


comment on function public._notify_po_status() is
  'Purchase order status changed (0422, 0492): the owners, admins and managers who hold Manage and View purchase orders (_notify_po_audience), and the purchase order''s creator while they are still a member (_notify_is_current_member), once each, each only if they may read the purchase order (_notify_po_readable_by), under each one''s push_po_status (no preferences row: on, 0092).';

-- _notify_receipt_posted: restated from 0422; md5(prosrc) bddb6f437039c85464cf9de3f96cb86a.
create or replace function public._notify_receipt_posted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid;
  v_po record;
  link_url text;
  notif_title text;
  notif_body text;
begin
  -- Only act when the receipt becomes 'posted'. On INSERT that means the
  -- new row is posted; on UPDATE that means it crossed into posted.
  if new.status is distinct from 'posted' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status is not distinct from 'posted' then
    return new;
  end if;

  select id, po_number, created_by, organization_id
    into v_po
    from public.purchase_orders
    where id = new.purchase_order_id;

  if v_po.id is null then
    return new;
  end if;

  link_url := '/dashboard/purchase-orders/' || v_po.id::text;
  notif_title := 'Items received against PO ' ||
                 coalesce(v_po.po_number, v_po.id::text);
  notif_body := 'A receipt was posted against this purchase order.';

  for uid in
    select distinct u
    from (
      select v_po.created_by as u
       -- The creator only while still a member of the organization.
       where public._notify_is_current_member(new.organization_id, v_po.created_by)
      union
      -- 0492: the owners, admins and managers who hold Manage and View purchase orders.
      select user_id from public._notify_po_audience(new.organization_id)
    ) s
    where u is not null
      -- 0492: only people who may read this purchase order.
      and public._notify_po_readable_by(v_po.id, u)
  loop
    -- Honor push_po_status opt-out; missing prefs row => opt-in (legacy).
    if exists (
      select 1 from public.notification_preferences
      where user_id = uid and push_po_status = true
    ) or not exists (
      select 1 from public.notification_preferences where user_id = uid
    ) then
      insert into public.notifications (
        organization_id, user_id, type, title, body, link, metadata
      ) values (
        new.organization_id,
        uid,
        'po.received',
        notif_title,
        notif_body,
        link_url,
        jsonb_build_object(
          'po_id', v_po.id,
          'po_number', v_po.po_number,
          'receipt_id', new.id,
          'receipt_number', new.receipt_number
        )
      );
    end if;
  end loop;

  return new;
end;
$$;


comment on function public._notify_receipt_posted() is
  'Items received against a purchase order (0157, 0422, 0492): emits a po.received notification when a receipt becomes posted, to the owners, admins and managers who hold Manage and View purchase orders (_notify_po_audience) and to the purchase order''s creator while they are still a member (_notify_is_current_member), each only if they may read the purchase order (_notify_po_readable_by), under push_po_status (default on). Receiving does not change purchase_orders.status on partial receipts, so _notify_po_status cannot cover it.';

reset lock_timeout;
