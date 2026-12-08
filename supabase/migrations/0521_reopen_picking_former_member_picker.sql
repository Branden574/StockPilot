-- Reopening picking leaves the order with no picker when the person who
-- picked it is no longer a member of the order's organization.
--
-- ── THE PROBLEM ────────────────────────────────────────────────────────────
-- reopen_picking rewinds a picked or packed order to picking_in_progress and
-- keeps its picker, so the person who picked it can correct the count. It
-- never asked whether that person is still in the organization. Removing a
-- member (0515) releases the picks they have not completed yet (pick slip
-- generated, picking in progress); a pick they already completed keeps their
-- name, which is right while the order moves on. Reopening such an order
-- handed it back to someone who can no longer open it:
--   * the web reads "Being picked by someone", the phone "Being picked by
--     another picker";
--   * Claim picking is refused to everyone (already_claimed), and a staff
--     picker's pick and Mark picking complete are refused
--     (not_assigned_picker);
--   * the order waits until a manager releases it or an approver assigns a
--     picker, and nothing says that is needed.
--
-- ── THE RULE ───────────────────────────────────────────────────────────────
-- At the end of a reopen, the picker is kept only while a membership row
-- for that person exists in the order's organization with accepted_at set
-- and no support seat end in the past (impersonation_expires_at null or
-- later than now: an ended seat counts as gone, as the member checks treat
-- it). Otherwise assigned_picker_id, picking_claimed_at and
-- picking_claimed_by are cleared, and one audit row is written in the
-- order's organization:
--   event order.picking_released, user_id the caller (auth.uid()),
--   metadata entity_type order_request, entity_id, warehouse_id, before and
--   after assigned_picker_id, reason null (the order page prints a string
--   reason as "Reason: ...", and reason is for words a person typed), cause
--   picker_not_member, released_user_id, acting_as_platform (the caller's
--   own row in that organization is a support seat), the keys 0515's release
--   rows carry.
-- The order then reads "Unassigned" on the web and the phone and offers
-- Claim picking to a picker of its warehouse. A picker who is still a
-- member keeps the order, as before. An order that had no picker is
-- unchanged. A disabled account, or a member who no longer works in the
-- order's warehouse, is still a member and keeps the order: this file does
-- not change that.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: reopen_picking(uuid, text) is the one this file was
--      written against (0499's body by md5(prosrc), arguments, result,
--      language, SECURITY DEFINER, volatility, search_path, owner and the
--      roles that may run it), or the file stops with 55000 (hint
--      reopen_0521_pre) before changing anything. A second run is a
--      difference: the body is this file's then.
--   1. The body is restated from 0499_order_functions_member_lookup.sql with
--      ONE block added, between the lines "-- 0521 begin" and "-- 0521 end",
--      after the update that rewinds the order and before the row is read
--      back. Taking the block out gives 0499's body exactly (pgTAP P3).
--      Every check on the caller (signed in, a reason, the lookup in the
--      caller's organizations, orders:approve, write access to the order's
--      warehouse), the signed and status refusals, the stock reversal and
--      the reservations are 0499's text, unchanged and in the same order.
--      md5(prosrc) 83afabedd62b92a87569d1fd31dbdeb6 -> a5db242dbec47f6e74404fbc9bae3fb6.
--      Signature, result, volatility, SECURITY DEFINER, search_path and
--      owner are unchanged (CREATE OR REPLACE keeps the owner and the ACL).
--   2. Grants, restated as they are today (the preflight checks that):
--      EXECUTE revoked from PUBLIC and anon, granted to authenticated and
--      service_role.
--   3. The comment says the picker rule.
--   4. Post-check: the body's md5 is the one above and the posture and the
--      roles that may run it are unchanged, or the file stops with 55000
--      (hint reopen_0521_post).
-- Applied as one transaction (the CLI runs each migration file as one). No
-- row is written, changed or removed by the push; no table, column, policy,
-- trigger, view or sequence is created, dropped or changed. Rows change only
-- later, when someone reopens such an order. Orders already picked by a
-- person removed earlier need no bulk change: the rule applies when they
-- are reopened. Tier A. Revert: rollout kit revert/0521 (restores 0499's
-- body and the comment 0416 set; no row to put back).
--
-- ── A NARROW RACE THAT REMAINS ─────────────────────────────────────────────
-- The membership is read without a lock. A removal that has not committed
-- when a reopen of that person's order reads it leaves the picker on the
-- reopened order, as before this file; a manager can still release it. A
-- row lock on the membership here would be taken in the opposite order from
-- a removal (membership, then orders) and could deadlock. A reopen and a
-- removal in two sessions, each way round and overlapping:
-- scripts/db-concurrency/0521_reopen_vs_removal_race.sh.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- The preflight and post-check read catalogs only. CREATE OR REPLACE,
-- REVOKE, GRANT and COMMENT write the function's catalog row; compiling a
-- body that declares a %rowtype takes an AccessShareLock on order_requests
-- and releases it once the body is compiled. The file waits only for other
-- DDL on the same function or an ACCESS EXCLUSIVE lock on that table, and
-- nothing waits for the file, so there is no lock prelude; a call already
-- running finishes on the body it started with. lock_timeout 900ms ends the
-- file with 55P03 and nothing applied if such a lock is held or queued
-- (scripts/db-concurrency/0521_migration_lock_footprint.sh).
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint reopen_0521_pre (drift or a second run: nothing
-- applied), 55000 hint reopen_0521_post, or 55P03 (busy: nothing applied).
-- The function raises what it raised before and nothing new. Never 40001 or
-- 40P01 (PostgREST retries those forever).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $reopen_0521_pre$
declare
  v_n   integer;
  v_got text;
begin
  select count(*) into v_n
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname = 'reopen_picking';
  select md5(p.prosrc) || '|' || pg_get_function_identity_arguments(p.oid) || '|' || pg_get_function_result(p.oid)
         || '|' || l.lanname || '|' || p.prokind::text || '|' || p.prosecdef::text || '|' || p.provolatile::text
         || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || pg_get_userbyid(p.proowner) || '|'
         || (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                               order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
               from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a)
    into v_got
    from pg_proc p
    join pg_language l on l.oid = p.prolang
   where p.oid = to_regprocedure('public.reopen_picking(uuid,text)');
  if v_n <> 1
     or v_got is distinct from
        '83afabedd62b92a87569d1fd31dbdeb6|p_id uuid, p_reason text|order_requests|plpgsql|f|true|v|'
        || 'search_path=public, extensions|postgres|authenticated,postgres,service_role' then
    raise exception 'reopen_0521_pre: % function(s) named public.reopen_picking; found %', v_n, coalesce(v_got, 'none')
      using errcode = '55000', hint = 'reopen_0521_pre';
  end if;
end
$reopen_0521_pre$;

-- ═══ 1. reopen_picking ═════════════════════════════════════════════════════
-- Restated from 0499_order_functions_member_lookup.sql; the one addition is
-- the block between "-- 0521 begin" and "-- 0521 end".
-- md5(prosrc) 83afabedd62b92a87569d1fd31dbdeb6 -> a5db242dbec47f6e74404fbc9bae3fb6.
CREATE OR REPLACE FUNCTION public.reopen_picking(p_id uuid, p_reason text)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_req  public.order_requests%rowtype;
  v_user uuid := auth.uid();
  v_line record;
  v_loc  uuid;
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'reopen_reason_required' using errcode = 'P0001';
  end if;

  -- S88: the order is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads orders). An
  -- order outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_requests o
     where o.id = p_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  -- *** 0348 grant-aware approval gate — see the migration header. ***
  -- has_org_role is a pure ROLE-RANK lookup; it never reads
  -- user_permission_overrides / role_permission_overrides. has_permission is
  -- the only helper that does, so an admin who grants 'orders:approve' to
  -- staff in the matrix reaches this body. The has_org_role term is RETAINED
  -- so a manager with an explicit granted=false override keeps today's
  -- behaviour and no existing role test changes.
  if not (public.has_permission(v_req.organization_id, 'orders:approve')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Slice E: an approver acts on an order only in a warehouse they may
  -- write to: user_can_access_warehouse 'write', the rule the order update
  -- policy applies (0395) and the app asks first. It gives an owner, admin
  -- or manager of the order's organization every warehouse, staff only an
  -- assigned one, and a viewer none. Decided on the row locked above.
  if not public.user_can_access_warehouse(v_user, v_req.warehouse_id, 'write') then
    raise exception 'forbidden'
      using errcode = '42501',
            hint    = 'warehouse_write',
            detail  = 'This order is in a warehouse you don''t work in, so you can''t change it. Ask a manager.';
  end if;
  -- signed_at is the ONLY correct is-signed predicate (physical signatures
  -- leave signature_data_url NULL). Defence in depth: these statuses are
  -- pre-signature already, but never let a signed order rewind.
  if v_req.signed_at is not null then
    raise exception 'already_signed' using errcode = 'P0001';
  end if;
  if v_req.status not in ('picking_complete', 'packing_slip_generated') then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;

  -- Reverse complete_picking's per-line stock draw. quantity_picked holds the
  -- exact drawn amount (complete_picking sets quantity_picked = v_batch after
  -- adjust_stock(-v_batch)). This writes a visible +movement, the inverse of
  -- the "Order pick" movement.
  --
  -- The units land in the item's Unplaced bucket, NOT the null-location default
  -- (see note (a) at the top): Staging is invisible to the 'placed' draw-down
  -- complete_picking uses, so a Staging reversal makes the order unfinishable.
  for v_line in
    select l.id                as line_id,
           l.item_id           as item_id,
           coalesce(l.quantity_picked, 0) as picked,
           ii.organization_id  as item_org,
           ii.warehouse_id     as item_warehouse
    from public.order_request_lines l
    join public.inventory_items ii on ii.id = l.item_id
    where l.order_request_id = p_id
    order by l.item_id
  loop
    if v_line.picked > 0 then
      v_loc := null;
      if v_line.item_warehouse is not null then
        perform public.ensure_warehouse_placement_locations(v_line.item_warehouse);
        select id into v_loc from public.locations
          where warehouse_id = v_line.item_warehouse
            and kind = 'unplaced'
            and deleted_at is null
          limit 1;
      end if;
      if v_loc is null then
        perform public.ensure_org_placement_locations(v_line.item_org);
        select id into v_loc from public.locations
          where organization_id = v_line.item_org
            and warehouse_id is null
            and kind = 'unplaced'
            and deleted_at is null
          limit 1;
      end if;

      -- Both lookups failed to resolve an Unplaced bucket: refuse instead of
      -- falling through to adjust_stock's null-location default, which would
      -- silently land the reversal in Staging (see note (a) at the top) — the
      -- exact unfinishable-order failure mode this migration exists to prevent.
      if v_loc is null then
        raise exception 'unplaced_location_not_found'
          using errcode = 'P0002', detail = v_line.item_id::text;
      end if;

      perform public.adjust_stock(
        v_line.item_id,
        v_line.picked,
        'transfer',
        v_loc,
        'Reopen picking (order_request ' || p_id::text || ')',
        null
      );
    end if;
  end loop;

  -- S2 (L115): link the movements this call just wrote back to the order,
  -- as cancel_order_request and complete_picking link theirs: this
  -- organization, this transaction's time, a 'transfer' by this caller with
  -- no reference yet, and the reason that names this order. An order leaves
  -- picking_complete once per transaction, so nothing else matches.
  update public.stock_movements
     set reference_type = 'order_request',
         reference_id   = p_id
   where organization_id = v_req.organization_id
     and created_at      = now()
     and movement_type   = 'transfer'
     and user_id         = v_user
     and reference_type is null
     and reason          = 'Reopen picking (order_request ' || p_id::text || ')';

  -- Restore the reservations complete_picking released for THIS picking cycle.
  -- Scoped by picking_completed_at (see note (b) at the top) so a previously
  -- superseded generation of holds — left behind by a backorder resume — is not
  -- resurrected on top of the current one.
  update public.stock_reservations
    set released_at = null
    where order_request_id = p_id
      and released_at is not null
      and (v_req.picking_completed_at is null
           or released_at >= v_req.picking_completed_at);

  -- Rewind to picking_in_progress; preserve quantity_picked + assigned_picker_id;
  -- clear the packing-slip / signature-token cycle (voids the packing slip when
  -- reopening from packing_slip_generated; no-op columns are already NULL when
  -- reopening from picking_complete).
  update public.order_requests
    set status                     = 'picking_in_progress',
        picking_completed_at       = null,
        picking_completed_by       = null,
        packing_slip_generated_at  = null,
        packing_slip_generated_by  = null,
        signature_token            = null,
        signature_token_expires_at = null
    where id = p_id;

  -- 0521 begin
  -- The picker keeps a reopened order only while still an accepted member
  -- of the order's organization (a support seat past its end counts as
  -- gone). Otherwise the order goes back to picking with no picker and no
  -- claim, so a picker of its warehouse can claim it, and one
  -- order.picking_released row records it: the caller as the actor, reason
  -- null (reason is for words a person typed), cause picker_not_member.
  -- Nothing here reads the caller's rights: those are all decided above.
  if v_req.assigned_picker_id is not null
     and not exists (
       select 1
         from public.organization_members m
        where m.organization_id = v_req.organization_id
          and m.user_id = v_req.assigned_picker_id
          and m.accepted_at is not null
          and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())
     ) then
    update public.order_requests
       set assigned_picker_id = null,
           picking_claimed_at = null,
           picking_claimed_by = null
     where id = p_id;
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    values (v_req.organization_id, v_user, 'order.picking_released',
            jsonb_build_object('entity_type', 'order_request', 'entity_id', p_id,
                               'warehouse_id', v_req.warehouse_id,
                               'before', jsonb_build_object('assigned_picker_id', v_req.assigned_picker_id),
                               'after', jsonb_build_object('assigned_picker_id', null),
                               'reason', null, 'cause', 'picker_not_member',
                               'released_user_id', v_req.assigned_picker_id,
                               'acting_as_platform', exists (
                                 select 1
                                   from public.organization_members m
                                  where m.organization_id = v_req.organization_id
                                    and m.user_id = v_user
                                    and m.impersonation_expires_at is not null)));
  end if;
  -- 0521 end

  select * into v_req from public.order_requests where id = p_id;
  return v_req;
end;
$function$;

-- ═══ 2. Grants, as they are today ══════════════════════════════════════════
revoke execute on function public.reopen_picking(uuid, text) from public, anon;
grant  execute on function public.reopen_picking(uuid, text) to authenticated, service_role;

-- ═══ 3. The comment ════════════════════════════════════════════════════════
comment on function public.reopen_picking(uuid, text) is
  'Manager override: rewind a picked/packed (pre-signature) order to picking_in_progress to fix a miscount. Reverses complete_picking''s stock draw (adjust_stock +quantity_picked into the item''s Unplaced bucket, so the units stay drawable by the re-pick), restores the reservations released by this picking cycle, preserves quantity_picked, clears packing-slip/token fields. Since 0521 it keeps the picker only while that person is still an accepted member of the order''s organization (a support seat past its end counts as gone); otherwise the order returns with no picker and no claim, and an order.picking_released audit row is written (cause picker_not_member, reason null). Refuses when signed_at is set. Reason required. Since 0395 its movements carry reference_type order_request and the order id. Since slice E (0405): only with write access to the order''s warehouse (user_can_access_warehouse write), else 42501 forbidden, hint warehouse_write.';

-- ═══ 4. Post-check ═════════════════════════════════════════════════════════
do $reopen_0521_post$
declare
  v_n   integer;
  v_got text;
begin
  select count(*) into v_n
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname = 'reopen_picking';
  select md5(p.prosrc) || '|' || pg_get_function_identity_arguments(p.oid) || '|' || pg_get_function_result(p.oid)
         || '|' || l.lanname || '|' || p.prokind::text || '|' || p.prosecdef::text || '|' || p.provolatile::text
         || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || pg_get_userbyid(p.proowner) || '|'
         || (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                               order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
               from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a)
    into v_got
    from pg_proc p
    join pg_language l on l.oid = p.prolang
   where p.oid = to_regprocedure('public.reopen_picking(uuid,text)');
  if v_n <> 1
     or v_got is distinct from
        'a5db242dbec47f6e74404fbc9bae3fb6|p_id uuid, p_reason text|order_requests|plpgsql|f|true|v|'
        || 'search_path=public, extensions|postgres|authenticated,postgres,service_role' then
    raise exception 'reopen_0521_post: % function(s) named public.reopen_picking; found %', v_n, coalesce(v_got, 'none')
      using errcode = '55000', hint = 'reopen_0521_post';
  end if;
end
$reopen_0521_post$;

reset lock_timeout;
