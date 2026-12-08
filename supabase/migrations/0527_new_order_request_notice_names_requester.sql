-- The New order request notice names the member who placed the order for
-- themselves (docket B20, part 11.8).
--
-- ── WHAT A PERSON SAW ──────────────────────────────────────────────────────
-- When someone places an order, everyone who approves orders for its
-- warehouse gets a notice in the app and a push on their phone. For an order
-- placed for someone else, a request-link order or a portal order, the title
-- reads "New order request from <name>": the name typed on the order
-- (order_requests.requester_name). An order a member places for themselves
-- carries no typed name (place_order_request writes requester_name only for
-- an order placed for someone else), so its notice read only "New order
-- request", and an approver had to open the order to see whose it was.
--
-- ── WHAT THIS DOES ─────────────────────────────────────────────────────────
-- public._notify_order_request_changes() (the function behind
-- trg_order_requests_notify, last written by 0508) builds the title of the
-- notice it writes on INSERT like this: the typed name when there is one, as
-- before; otherwise the name on the requester's profile
-- (user_profiles.full_name, trimmed) when the order has a requester and that
-- profile has a name; otherwise "New order request", as before. Never an
-- email address.
--
-- WHO IS TOLD DOES NOT CHANGE. The same people get the notice as before this
-- file: every member who holds orders:approve (overrides apply; never a
-- support Act-as seat, an invitation not yet accepted or a disabled account)
-- and may write in the order's warehouse, unless they turned New order
-- requests off. That includes an approver who placed the order themselves
-- (decided: no change). The two audience queries, the preference check, the
-- body text, the link, the metadata and every other notice the function
-- writes are 0508's byte for byte; so is the title on the other path (a
-- request-link order confirmed by its requester, which always carries the
-- name typed on the form).
--
-- The name is read once, when the order is inserted. Notices already sent
-- keep their wording; a later change of the profile name changes no notice.
-- The people who get the notice can already open the order, whose page shows
-- the same profile name.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: the function is the one this file was proven against
--      (0508's body, SECURITY DEFINER, search_path public, owner postgres,
--      run by the owner and service_role only, 0422's comment), the trigger
--      on order_requests still calls it for orders that are not replacements
--      and is on, and the three columns the title reads have their types.
--   1. The function restated with the one changed expression. Same name, no
--      arguments, returns trigger, plpgsql, SECURITY DEFINER, search_path
--      public. CREATE OR REPLACE keeps the owner and the EXECUTE list; the
--      list is stated again all the same (nothing for PUBLIC, anon or
--      authenticated; service_role keeps it). The comment is brought up to
--      date.
--   2. Post-check: the new body, and the same security mode, search_path,
--      owner and EXECUTE list as before.
-- Applied as one transaction (the CLI runs each migration file as one). No
-- row is written, changed or removed. No table, column, policy, trigger, view
-- or sequence is created, dropped or changed; the trigger itself is not
-- touched.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- CREATE OR REPLACE FUNCTION, REVOKE, GRANT and COMMENT on a function write
-- the catalogs only, and the two checks read only the catalogs. The file
-- takes no lock on any table outside the catalogs, so it has no lock
-- prelude: it never queues behind (or in front of) a reader or writer of
-- orders, profiles or notifications. An order write in flight finishes with
-- the body it started with; the next one runs the new body.
-- scripts/db-concurrency/0527_migration_lock_footprint.sh proves both on the
-- local stack. lock_timeout 900ms bounds anything unforeseen.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint b20_preflight (drift or a second run: nothing
-- applied) or 55000 hint b20_postcheck (nothing applied). Never 40001 or
-- 40P01. The function raises nothing new.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Database only. The web and the phone show a notice's title as stored and
-- match on its type, never on its title, so nothing else ships with this and
-- the order does not matter.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration that restates 0508's body (this file's body with the
-- title expression as it was) and 0422's comment. The migration stays
-- recorded as applied.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_b20$
declare
  v_bad text := '';
  r     record;
begin
  select p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig, p.provolatile::text as vol,
         pg_get_userbyid(p.proowner) as owner,
         p.prorettype::regtype::text as ret,
         md5(coalesce(obj_description(p.oid, 'pg_proc'), '')) as cmt,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
    into r
    from (select 1) one
    left join pg_proc p on p.oid = to_regprocedure('public._notify_order_request_changes()');
  if r.poid is null then
    v_bad := v_bad || ' public._notify_order_request_changes() missing;';
  else
    if r.got <> '28ebc201defa5d57d8ea10ee34c4521e' or r.owner <> 'postgres' or not r.prosecdef
       or r.proconfig is distinct from array['search_path=public']
       or r.vol <> 'v' or r.ret <> 'trigger' then
      v_bad := v_bad || format(' public._notify_order_request_changes() drifted (md5 %s, definer %s, owner %s, settings %s, volatility %s, returns %s);',
                               r.got, r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'), r.vol, r.ret);
    end if;
    if r.roles is distinct from 'postgres,service_role' then
      v_bad := v_bad || format(' public._notify_order_request_changes() may be run by %s, not by the expected roles;',
                               coalesce(r.roles, 'nobody'));
    end if;
    if r.cmt <> '97aa46395732809708ccb76814e6d393' then
      v_bad := v_bad || format(' the comment on public._notify_order_request_changes() is not 0422''s (md5 %s);', r.cmt);
    end if;
  end if;

  -- The trigger that runs it: on order_requests, for each row after insert or
  -- update (tgtype 21), only when replacement_for_return_id is null (the
  -- stored WHEN expression: one IS NULL test of that column), calling this
  -- function, on. Read from pg_trigger itself: pg_get_triggerdef would take a
  -- lock on order_requests.
  if not exists (
       select 1 from pg_trigger t
        where t.tgrelid = 'public.order_requests'::regclass
          and t.tgname = 'trg_order_requests_notify'
          and not t.tgisinternal
          and t.tgfoid = to_regprocedure('public._notify_order_request_changes()')
          and t.tgenabled = 'O'
          and t.tgtype = 21
          and t.tgqual::text like '{NULLTEST :arg {VAR :varno 2 :varattno '
                                  || (select a.attnum::text from pg_attribute a
                                       where a.attrelid = 'public.order_requests'::regclass
                                         and a.attname = 'replacement_for_return_id' and not a.attisdropped)
                                  || ' :%} :nulltesttype 0 :%') then
    v_bad := v_bad || ' trg_order_requests_notify is missing, changed, calls another function or is not in its normal (O) state;';
  end if;
  if (select count(*) from pg_trigger t
       where not t.tgisinternal
         and t.tgfoid = to_regprocedure('public._notify_order_request_changes()')) <> 1 then
    v_bad := v_bad || ' another trigger calls public._notify_order_request_changes();';
  end if;

  -- The columns the title reads.
  if (select count(*)
        from (values ('public.order_requests'::regclass, 'requester_name',    'text'::regtype),
                     ('public.order_requests'::regclass, 'requester_user_id', 'uuid'::regtype),
                     ('public.user_profiles'::regclass,  'full_name',         'text'::regtype),
                     ('public.user_profiles'::regclass,  'id',                'uuid'::regtype)) w(rel, col, typ)
        join pg_attribute a on a.attrelid = w.rel and a.attname = w.col
                           and not a.attisdropped and a.atttypid = w.typ) <> 4 then
    v_bad := v_bad || ' order_requests.requester_name/requester_user_id or user_profiles.id/full_name is missing or has another type;';
  end if;

  if v_bad <> '' then
    raise exception 'b20_preflight:%', v_bad using errcode = '55000', hint = 'b20_preflight';
  end if;
end
$pre_b20$;

-- ═══ 1. The order notice function ══════════════════════════════════════════
-- _notify_order_request_changes: restated from
-- 0508_subject_gates_answer_for_the_caller.sql with the INSERT title's
-- expression changed (marked B20); md5(prosrc)
-- 28ebc201defa5d57d8ea10ee34c4521e -> fe44a1d2e2fde8372276eed01e4fd606.
create or replace function public._notify_order_request_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_link text;
  v_title text;
  v_body text;
  v_recipient uuid;
  v_recipients_loop record;
  v_metadata jsonb;
  v_pref_ok boolean;
begin
  v_link := '/dashboard/orders/' || new.id::text;
  v_metadata := jsonb_build_object(
    'order_request_id', new.id,
    'warehouse_id', new.warehouse_id,
    'source', new.source,
    'requester_user_id', new.requester_user_id,
    'requester_email', new.requester_email
  );

  if (tg_op = 'INSERT') then
    if new.status = 'pending_confirmation' then
      return new;
    end if;
    v_title := 'New order request' ||
               case when new.requester_name is not null
                    then ' from ' || new.requester_name
                    -- B20: an order a member places for themselves carries no
                    -- requester_name; name them from their profile. No profile
                    -- name: the title stays as it was. Never an email address.
                    else coalesce(' from ' || (select nullif(btrim(up.full_name), '')
                                                 from public.user_profiles up
                                                where up.id = new.requester_user_id), '')
               end;
    v_body := 'A request is waiting for approval.';
    for v_recipients_loop in
      select r.user_id
        from public._notify_recipients_with_permission(new.organization_id, 'orders:approve') r
       where public._subject_can_access_warehouse(r.user_id, new.warehouse_id, 'write')  -- S53
    loop
      -- Per-user opt-out (0092 pattern) for the "New order request" ping.
      if exists (
        select 1 from public.notification_preferences
        where user_id = v_recipients_loop.user_id and push_order_request_created = true
      ) or not exists (
        select 1 from public.notification_preferences where user_id = v_recipients_loop.user_id
      ) then
        insert into public.notifications (
          organization_id, user_id, type, title, body, link, metadata
        ) values (
          new.organization_id, v_recipients_loop.user_id,
          'order_request.created', v_title, v_body, v_link, v_metadata
        );
      end if;
    end loop;
    return new;
  end if;

  if (tg_op = 'UPDATE') then
    if old.status is not distinct from new.status then
      return new;
    end if;

    if old.status = 'pending_confirmation' and new.status = 'pending_approval' then
      v_title := 'New order request' ||
                 case when new.requester_name is not null
                      then ' from ' || new.requester_name else '' end;
      v_body := 'A request is waiting for approval.';
      for v_recipients_loop in
        select r.user_id
          from public._notify_recipients_with_permission(new.organization_id, 'orders:approve') r
         where public._subject_can_access_warehouse(r.user_id, new.warehouse_id, 'write')  -- S53
      loop
        -- Per-user opt-out (0092 pattern) for the "New order request" ping.
        if exists (
          select 1 from public.notification_preferences
          where user_id = v_recipients_loop.user_id and push_order_request_created = true
        ) or not exists (
          select 1 from public.notification_preferences where user_id = v_recipients_loop.user_id
        ) then
          insert into public.notifications (
            organization_id, user_id, type, title, body, link, metadata
          ) values (
            new.organization_id, v_recipients_loop.user_id,
            'order_request.created', v_title, v_body, v_link, v_metadata
          );
        end if;
      end loop;
      return new;
    end if;

    -- Internal-only operational statuses do NOT trigger a requester ping.
    if new.status in (
      'pick_slip_generated',
      'picking_in_progress',
      'picking_complete',
      'packing_slip_generated'
    ) then
      return new;
    end if;

    if new.status = 'cancelled'
       and old.status in ('approved','packing_slip_generated','staged_for_pickup','staged_for_delivery','in_transit')
       and new.cancelled_by is not null
       and not public.has_org_role(new.organization_id, 'manager')
    then
      v_title := 'Order request cancelled after approval';
      v_body := 'Stop preparing this order if you started.';
      for v_recipients_loop in
        select user_id from public._notify_recipients(new.organization_id)
      loop
        insert into public.notifications (
          organization_id, user_id, type, title, body, link, metadata
        ) values (
          new.organization_id, v_recipients_loop.user_id,
          'order_request.cancelled_after_approval',
          v_title, v_body, v_link, v_metadata
        );
      end loop;
      return new;
    end if;

    v_recipient := new.requester_user_id;
    if v_recipient is null
       -- The requester only while still a member of the organization:
       -- removing someone keeps requester_user_id, and a portal buyer
       -- never was a member.
       or not public._notify_is_current_member(new.organization_id, v_recipient) then
      return new;
    end if;

    -- Default-on pref gate (0092 pattern) for the requester's own status pings.
    case new.status
      when 'approved' then
        v_title := 'Your order request was approved';
        v_body := 'Stock has been reserved.';
        -- S2 (L86): approve_partial holds only what is free, which may be
        -- nothing. Say so when any item is held for less than the order
        -- still owes for it, and say nothing is reserved yet when no hold
        -- is. The requester's word is "reserved", as above.
        if exists (
          select 1
            from public.order_request_lines l
           where l.order_request_id = new.id
           group by l.item_id
          having sum(greatest(coalesce(l.quantity_requested, 0) - coalesce(l.quantity_fulfilled, 0), 0))
                 > coalesce((select sum(r.quantity)
                               from public.stock_reservations r
                              where r.order_request_id = new.id
                                and r.item_id = l.item_id
                                and r.released_at is null), 0)
        ) then
          if exists (select 1
                       from public.stock_reservations r
                      where r.order_request_id = new.id
                        and r.released_at is null
                        and r.quantity > 0) then
            v_body := 'Part of your order is reserved; the rest is waiting for stock.';
          else
            v_body := 'Nothing is reserved yet; your order is waiting for stock.';
          end if;
        end if;
      when 'denied' then
        v_title := 'Your order request was denied';
        v_body := coalesce(new.denied_reason, 'See the order page for details.');
      when 'completed' then
        v_title := 'Your order was completed';
        v_body := 'Pickup or delivery is finalized.';
      when 'cancelled' then
        v_title := 'Your order was cancelled';
        v_body := coalesce(new.denied_reason, 'See the order page for details.');
      when 'staged_for_pickup' then
        select coalesce(np.email_order_status_changed, true)
          into v_pref_ok
          from public.notification_preferences np
          where np.user_id = v_recipient;
        if not coalesce(v_pref_ok, true) then
          return new;
        end if;
        v_title := 'Your order is ready';
        v_body := 'Ready for pickup.';
      when 'staged_for_delivery' then
        select coalesce(np.email_order_status_changed, true)
          into v_pref_ok
          from public.notification_preferences np
          where np.user_id = v_recipient;
        if not coalesce(v_pref_ok, true) then
          return new;
        end if;
        v_title := 'Your order is ready';
        v_body := 'Ready for delivery.';
      when 'in_transit' then
        select coalesce(np.email_order_in_transit, true)
          into v_pref_ok
          from public.notification_preferences np
          where np.user_id = v_recipient;
        if not coalesce(v_pref_ok, true) then
          return new;
        end if;
        v_title := 'Your order is on the way';
        v_body := 'It''s out for delivery.';
      else
        return new;
    end case;

    insert into public.notifications (
      organization_id, user_id, type, title, body, link, metadata
    ) values (
      new.organization_id, v_recipient,
      'order_request.' || new.status,
      v_title, v_body, v_link, v_metadata
    );
  end if;
  return new;
end;
$$;

-- CREATE OR REPLACE keeps the EXECUTE list; stated again.
revoke all on function public._notify_order_request_changes() from public, anon, authenticated;
grant execute on function public._notify_order_request_changes() to service_role;

comment on function public._notify_order_request_changes() is
  'The order notifications (0422). New order request, on insert in any status but pending_confirmation and on the '
  'move from pending_confirmation to pending_approval: everyone who holds orders:approve '
  '(_notify_recipients_with_permission: overrides apply, never an Act-as seat, an invite or a disabled account) and '
  'may write in the order''s warehouse (_subject_can_access_warehouse write since 0508, the rule of '
  'user_can_access_warehouse: owners, admins and managers in every warehouse, staff in their assigned ones, never '
  'a viewer), unless they turned New order requests off; an approver who placed the order is told too. Its title '
  'ends with " from " and the name typed on the order (requester_name); since 0527 (docket B20), on insert, an '
  'order with no typed name (one a member places for themselves) is named from the requester''s profile '
  '(user_profiles.full_name, trimmed), and stays "New order request" when that is empty; never an email address. '
  'Cancelled after approval, when an approver below manager rank cancels an approved order: the owners, admins '
  'and managers (_notify_recipients). Every other status change: the requester, under their own preferences, only '
  'while they are still a member (_notify_is_current_member). Replacement orders have their own trigger '
  '(_notify_replacement_order_changes, 0396). SECURITY DEFINER, search_path public, EXECUTE to service_role only '
  '(0329).';

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $post_b20$
declare
  v_bad text := '';
  r     record;
begin
  select md5(p.prosrc) as got, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner,
         p.provolatile::text as vol, p.prorettype::regtype::text as ret,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
    into r
    from pg_proc p where p.oid = to_regprocedure('public._notify_order_request_changes()');
  if r.got is distinct from 'fe44a1d2e2fde8372276eed01e4fd606' then
    v_bad := v_bad || format(' the body is not the one this file states (md5 %s);', coalesce(r.got, 'none'));
  end if;
  if r.owner is distinct from 'postgres' or r.prosecdef is not true
     or r.proconfig is distinct from array['search_path=public']
     or r.vol is distinct from 'v' or r.ret is distinct from 'trigger' then
    v_bad := v_bad || format(' definer %s, owner %s, settings %s, volatility %s, returns %s;',
                             r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'), r.vol, r.ret);
  end if;
  if r.roles is distinct from 'postgres,service_role' then
    v_bad := v_bad || format(' may be run by %s, expected postgres,service_role;', coalesce(r.roles, 'nobody'));
  end if;
  if not exists (
       select 1 from pg_trigger t
        where t.tgrelid = 'public.order_requests'::regclass
          and t.tgname = 'trg_order_requests_notify'
          and t.tgfoid = to_regprocedure('public._notify_order_request_changes()')
          and t.tgenabled = 'O') then
    v_bad := v_bad || ' trg_order_requests_notify no longer calls the function;';
  end if;
  if v_bad <> '' then
    raise exception 'b20_postcheck:%', v_bad using errcode = '55000', hint = 'b20_postcheck';
  end if;
end
$post_b20$;

reset lock_timeout;
