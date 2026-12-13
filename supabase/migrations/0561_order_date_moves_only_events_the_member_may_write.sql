-- 0561_order_date_moves_only_events_the_member_may_write.sql
--
-- Row rules follow the app's checks: changing an order's needed-by date moves
-- the order's Schedule event only when the member may write the warehouse the
-- event belongs to. Only the body of public.revise_order_needed_by is replaced
-- (create or replace: the grants, the owner, the settings and the comment of the
-- function stay as they are). No row of any table changes, and no table,
-- column, trigger or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- The function already asks, in this order: a signed-in caller; a member of the
-- order's organization; the Orders module; the approve permission (0348); write
-- access to the ORDER'S warehouse; an open order; the arguments; the version the
-- caller saw. After this file it also reads the warehouse of the order's event
-- with the event row (the second row lock, as before) and moves the event only
-- when the event has no warehouse (it belongs to the whole organization) or the
-- member may write that warehouse (user_can_access_warehouse, write). The order's
-- own date changes in every case, as before; an event the member may not write
-- is left as it is and the answer says eventUpdated false. The event's start,
-- end, description and reminder marks are written only on the moving branch.
-- Manager rank and above write every warehouse of the organization, so they
-- move every event as before. The function returns the same keys as before.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight (55000, hint s10b_preflight, nothing applied): refuse unless
--      the function is the body this file was written against (md5 of prosrc),
--      SECURITY DEFINER, owned by postgres, search_path public, pg_temp,
--      lock_timeout 5s, executable by authenticated and by no other app role,
--      and the helpers it calls are the bodies it was written against.
--      A second run stops here.
--   1. The function, restated whole.
--   2. Post-check (55000, hint s10b_postcheck): the function has the new body,
--      with the added lines taken out it is the old body again, and its owner,
--      settings, privileges and comment are as they were.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- create or replace function takes a short lock on the function's catalog row
-- only. The file locks no table: nothing waits on it, and it waits on nothing
-- but a caller that is running the function this instant, for at most the
-- lock_timeout below. No prelude is needed.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s10b_preflight or s10b_postcheck: drift, or a second run; nothing
-- applied. 55P03: the 900 ms cap; nothing applied, run it again. Never 40001 or
-- 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number. Of those, none may change the body of
-- revise_order_needed_by or of the helpers named in the preflight; the
-- preflight refuses if one did.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre561$
declare
  v_bad   text := '';
  v_acl   text;
  r       record;
begin
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner, v.cfg
      from (values
        ('public.revise_order_needed_by(uuid,timestamptz,timestamptz,text,text)',
         'dd11c6a10d4ec6fe3543e86680130347', array['search_path=public, pg_temp', 'lock_timeout=5s']),
        ('public.user_can_access_warehouse(uuid,uuid,text)',
         '6b0d95acda0562cdf5d87ab8c1afad44', array['search_path=public']),
        ('public.user_can_access_inventory(uuid,uuid,uuid,text)',
         'b265555a641983bf4a708eb7c4c0a75f', null::text[]),
        ('public.module_enabled(uuid,text)',
         'df3260cbcd15f986798e5377d1e95dce', null::text[]),
        ('public.has_permission(uuid,text)',
         'cc0accdad7e2fdf4f88aa82aa887e85f', null::text[]),
        ('public.is_org_member(uuid)',
         '76492a6556e9f6a7c33d942aa9726f9f', null::text[])
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
          or (r.cfg is not null and r.proconfig is distinct from r.cfg) then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.proconfig);
    end if;
  end loop;

  select string_agg(a.grantee::regrole::text, ',' order by a.grantee::regrole::text)
    into v_acl
    from pg_proc p, aclexplode(p.proacl) a
   where p.oid = to_regprocedure('public.revise_order_needed_by(uuid,timestamptz,timestamptz,text,text)');
  if v_acl is distinct from 'authenticated,postgres' then
    v_bad := v_bad || format(' privileges are %s;', v_acl);
  end if;

  if v_bad <> '' then
    raise exception 'revise_order_needed_by preflight failed:%', v_bad
      using errcode = '55000', hint = 's10b_preflight';
  end if;
end
$pre561$;

-- ═══ 1. The function ════════════════════════════════════════════════════════
-- Restated from 0390_approval_follows_permission.sql:1484; md5(prosrc)
-- dd11c6a10d4ec6fe3543e86680130347 -> 9bb5fd5a0ac5a4f72a23a3a72a84ce27.
create or replace function public.revise_order_needed_by(
  p_id                 uuid,
  p_needed_by          timestamptz,
  p_expected_needed_by timestamptz,
  p_reason             text,
  p_event_details      text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_uid           uuid := auth.uid();
  v_org           uuid;
  v_org2          uuid;
  v_wh            uuid;
  v_status        text;
  v_current       timestamptz;
  v_reason        text;
  v_details       text;
  v_event_id      uuid;
  v_event_status  text;
  v_event_details text;
  v_event_wh      uuid;
  v_event_updated boolean := false;
  v_at            integer;
  v_old_sentence  text;
begin
  -- Gate 1: a signed-in caller.
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  -- Gate 2: the order exists and the caller is an accepted, enabled member of
  -- its org. One answer for both. Read WITHOUT a lock: a caller who may not
  -- revise must not queue on (or hold) the order row.
  select o.organization_id into v_org
    from public.order_requests o
   where o.id = p_id;
  if v_org is null or not public.is_org_member(v_org) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;

  -- Gate 3: the Orders module.
  if not public.module_enabled(v_org, 'orders') then
    raise exception 'module_disabled' using errcode = 'P0001', hint = 'module_disabled';
  end if;

  -- Gate 4: the approve gate (0348): whoever may approve may change the date.
  if not (public.has_permission(v_org, 'orders:approve')) then
    raise exception 'forbidden' using errcode = '42501', hint = 'orders_approve';
  end if;

  -- LOCK 1 of 2: the order row.
  select o.organization_id, o.warehouse_id, o.status, o.needed_by
    into v_org2, v_wh, v_status, v_current
    from public.order_requests o
   where o.id = p_id
     for update;
  if v_org2 is null or v_org2 is distinct from v_org then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;

  -- Gate 5: write access to the order's warehouse.
  if not public.user_can_access_inventory(v_uid, v_wh, null, 'write') then
    raise exception 'forbidden' using errcode = '42501', hint = 'warehouse_write';
  end if;

  -- Closed orders keep their date.
  if v_status in ('pending_confirmation', 'completed', 'denied', 'cancelled') then
    raise exception 'order_closed'
      using errcode = 'P0001', hint = 'order_closed', detail = v_status;
  end if;

  -- The arguments.
  if p_needed_by is null then
    raise exception 'needed_by_required' using errcode = '22023', hint = 'needed_by_required';
  end if;
  if p_needed_by <= now() then
    raise exception 'needed_by_in_past' using errcode = '22023', hint = 'needed_by_in_past';
  end if;
  if not isfinite(p_needed_by) or p_needed_by > now() + interval '5 years' then
    raise exception 'needed_by_out_of_range' using errcode = '22023', hint = 'needed_by_out_of_range';
  end if;
  v_reason := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
  if char_length(v_reason) < 1 or char_length(v_reason) > 500 then
    raise exception 'reason_required' using errcode = '22023', hint = 'reason_required';
  end if;
  -- Only core's own date sentence is taken (DESCRIPTION, in the header).
  v_details := btrim(regexp_replace(coalesce(p_event_details, ''), '[[:cntrl:]]', '', 'g'));
  if v_details !~ '^Auto-created from order (SO-[0-9]{6,}|[0-9A-F]{8})\. Needed by [^.]{1,64}\.$' then
    v_details := null;
  end if;

  -- Stale version: the caller must have seen the value it is replacing.
  if v_current is distinct from p_expected_needed_by then
    raise exception 'needed_by_changed'
      using errcode = 'P0001', hint = 'needed_by_changed',
            detail = coalesce(to_jsonb(v_current) #>> '{}', '');
  end if;

  -- LOCK 2 of 2: the order's event (at most one), when it has one.
  select e.id, e.status, e.details, e.warehouse_id
    into v_event_id, v_event_status, v_event_details, v_event_wh
    from public.schedule_events e
   where e.order_request_id = p_id
     and e.organization_id = v_org
     for update;

  -- An equal value writes nothing.
  if p_needed_by = v_current then
    return jsonb_build_object('changed', false, 'previous', v_current, 'neededBy', v_current,
                              'eventId', v_event_id, 'eventUpdated', false,
                              'eventStatus', v_event_status, 'status', v_status);
  end if;

  update public.order_requests
     set needed_by = p_needed_by
   where id = p_id;

  -- The event moves only when the caller may write the event's own warehouse
  -- (an event with no warehouse belongs to the whole organization). Otherwise
  -- the order's date still changes and the event is left as it is.
  if v_event_id is not null and v_event_status in ('scheduled', 'in_progress')
     and (v_event_wh is null or public.user_can_access_warehouse(v_uid, v_event_wh, 'write')) then
    -- The description: the date sentence is replaced where it sits, and
    -- everything a person wrote around it stays; one rewritten by hand (no
    -- such sentence) is kept whole; an empty one gets the sentence.
    if v_details is not null then
      if v_event_details is null or btrim(v_event_details) = '' then
        v_event_details := v_details;
      else
        v_at := regexp_instr(v_event_details, 'Auto-created from order [^.\n]*\. Needed by [^.\n]*\.');
        if v_at > 0 then
          v_old_sentence := regexp_substr(v_event_details, 'Auto-created from order [^.\n]*\. Needed by [^.\n]*\.');
          v_event_details := left(v_event_details, v_at - 1) || v_details
                             || substr(v_event_details, v_at + char_length(v_old_sentence));
        end if;
      end if;
    end if;
    update public.schedule_events e
       set starts_at       = p_needed_by,
           ends_at         = case when e.ends_at is null then null
                                  else p_needed_by + (e.ends_at - e.starts_at) end,
           details         = v_event_details,
           reminded_24h_at = null,
           reminded_1h_at  = null,
           updated_by      = v_uid
     where e.id = v_event_id;
    v_event_updated := true;
  end if;

  return jsonb_build_object('changed', true, 'previous', v_current, 'neededBy', p_needed_by,
                            'eventId', v_event_id, 'eventUpdated', v_event_updated,
                            'eventStatus', v_event_status, 'status', v_status);
end;
$$;

-- ═══ 2. Post-check ══════════════════════════════════════════════════════════
do $post561$
declare
  v_bad   text := '';
  v_src   text;
  v_back  text;
  v_acl   text;
  v_cfg   text[];
  v_def   boolean;
  v_owner text;
  v_cmt   text;
begin
  select p.prosrc, p.proconfig, p.prosecdef, pg_get_userbyid(p.proowner)
    into v_src, v_cfg, v_def, v_owner
    from pg_proc p
   where p.oid = to_regprocedure('public.revise_order_needed_by(uuid,timestamptz,timestamptz,text,text)');
  if md5(v_src) <> '9bb5fd5a0ac5a4f72a23a3a72a84ce27' then
    v_bad := v_bad || format(' body is %s;', md5(v_src));
  end if;
  -- Taking the three additions out gives the old body again.
  v_back := replace(v_src, $r$  v_event_wh      uuid;
$r$, '');
  v_back := replace(v_back, $r$e.details, e.warehouse_id
    into v_event_id, v_event_status, v_event_details, v_event_wh
$r$, $r$e.details
    into v_event_id, v_event_status, v_event_details
$r$);
  v_back := replace(v_back, $r$  -- The event moves only when the caller may write the event's own warehouse
  -- (an event with no warehouse belongs to the whole organization). Otherwise
  -- the order's date still changes and the event is left as it is.
  if v_event_id is not null and v_event_status in ('scheduled', 'in_progress')
     and (v_event_wh is null or public.user_can_access_warehouse(v_uid, v_event_wh, 'write')) then
$r$, $r$  if v_event_id is not null and v_event_status in ('scheduled', 'in_progress') then
$r$);
  if md5(v_back) <> 'dd11c6a10d4ec6fe3543e86680130347' then
    v_bad := v_bad || format(' without the additions the body is %s;', md5(v_back));
  end if;
  if not v_def or v_owner <> 'postgres'
     or v_cfg is distinct from array['search_path=public, pg_temp', 'lock_timeout=5s'] then
    v_bad := v_bad || format(' owner %s, definer %s, config %s;', v_owner, v_def, v_cfg);
  end if;
  select string_agg(a.grantee::regrole::text, ',' order by a.grantee::regrole::text)
    into v_acl
    from pg_proc p, aclexplode(p.proacl) a
   where p.oid = to_regprocedure('public.revise_order_needed_by(uuid,timestamptz,timestamptz,text,text)');
  if v_acl is distinct from 'authenticated,postgres' then
    v_bad := v_bad || format(' privileges are %s;', v_acl);
  end if;
  select obj_description(to_regprocedure('public.revise_order_needed_by(uuid,timestamptz,timestamptz,text,text)'), 'pg_proc')
    into v_cmt;
  if v_cmt is null or md5(v_cmt) <> '0c35fe79ba17f853a3e607efc3fbb82a' then
    v_bad := v_bad || ' comment changed;';
  end if;
  if v_bad <> '' then
    raise exception 'revise_order_needed_by post-check failed:%', v_bad
      using errcode = '55000', hint = 's10b_postcheck';
  end if;
end
$post561$;
