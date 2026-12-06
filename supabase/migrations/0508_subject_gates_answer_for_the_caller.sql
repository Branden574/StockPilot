-- 0508_subject_gates_answer_for_the_caller.sql
--
-- The two subject access gates answer only for the caller, an admin of the
-- warehouse's organization, or the service role (docket item S53). The code
-- that asks them about another member asks two definer-only twins instead.
-- No row of any table changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $s53_pre$): the five bodies restated below and
--    has_org_role (which the new check calls) are the ones this file was
--    written against (md5(prosrc), SECURITY DEFINER, volatility,
--    search_path, result, owner, STRICT, LEAKPROOF, PARALLEL and the EXECUTE
--    list); auth.uid() and auth.role() exist; the twins' names are free; and
--    the census of calls that pass the public gates someone other than the
--    caller (the INV-43 rule, read from every first-party sql and plpgsql
--    body in every schema but the system ones, and from every policy; a
--    variable counts as the caller only if the body declares it once as
--    `<name> uuid := auth.uid()` and never assigns it again, by :=, by a
--    `<name> = ...` statement, by INTO or by a FOR or FOREACH loop) is
--    exactly the three callers of section 3. Else 55000 (hint s53_pre)
--    before anything changes. A second run stops here too.
-- 1. Two new functions, public._subject_can_access_warehouse(uuid, uuid,
--    text) and public._subject_can_access_inventory(uuid, uuid, uuid, text):
--    the S47 bodies of the two gates verbatim (0505), SECURITY DEFINER,
--    STABLE, search_path public. EXECUTE is revoked from PUBLIC, anon,
--    authenticated and service_role: only their owner (and so only other
--    definer code) may call them; PostgREST answers 42501 to any API role.
-- 2. public.user_can_access_warehouse and public.user_can_access_inventory
--    (0505) are restated with three lines tagged '-- S53' in their wh CTE:
--      and (p_user_id = auth.uid()
--           or auth.role() = 'service_role'
--           or public.has_org_role(organization_id, 'admin'))
--    so the warehouse row is found only when the subject is the caller, the
--    caller is an admin (or the owner) of the warehouse's organization, or
--    the request carries the service role. Otherwise wh is empty and the
--    answer is false (the result type and every other answer are
--    unchanged). Taking the tagged lines out gives the 0505 body exactly,
--    which is the twin's body (pgTAP 0508 R2).
--      user_can_access_warehouse: md5(prosrc) c3e618bb3c05d227e1f61686e5a1848f
--                                 -> 6b0d95acda0562cdf5d87ab8c1afad44
--      user_can_access_inventory: md5(prosrc) f80f6ad98ba24e160661117f2c146091
--                                 -> b265555a641983bf4a708eb7c4c0a75f
-- 3. The three functions that ask about another member call the twins, one
--    line each tagged '-- S53' (the order notice two); pointed back at the
--    public gate each is its 0507 body exactly (pgTAP 0508 R3):
--      assign_picking (its check that the target picker can write the
--      order's warehouse):          d7dd701430f6e6835d9fbe73cff5df45
--                                -> 5ed9b12743ea8c600d57d7dec692766d
--      _notify_order_request_changes (the New order request audience: each
--      approver who can write the order's warehouse):
--                                   ca103ffa6669cdb7b885099c9a794fb5
--                                -> 28ebc201defa5d57d8ea10ee34c4521e
--      _notify_po_readable_by (the purchase order notice reader: may this
--      member read this purchase order):
--                                   d3c06c1a371ffb4a25fcca6069a92a1d
--                                -> 3bba33e7684ec641bfd39114094d04e6
--    Every other caller (the 21 policies on 12 tables that pass auth.uid(),
--    and every other function body, which passes auth.uid() or a variable
--    set from it once) is untouched; it gets the same answer as before.
-- 4. Comments on the two gates (what they answer since S53, and that code
--    asking about another member, or operator SQL with no sign-in, uses the
--    twin) and on the twins.
-- 5. Post-check (block $s53_post$): the seven functions' bodies, headers,
--    EXECUTE lists and comments are this file's, and the census is empty;
--    else 55000 (hint s53_post).
-- Signature, result, volatility, SECURITY mode, SET clause, owner and
-- EXECUTE are unchanged for the five restated functions (CREATE OR REPLACE
-- keeps the owner and the grants; the headers restate the live attributes).
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- The twins: REVOKE ALL FROM PUBLIC, anon, authenticated, service_role (the
-- owner postgres keeps EXECUTE). Nothing else changes: the gates keep
-- EXECUTE for authenticated and service_role (policies evaluate them as the
-- user; the INVOKER functions add_order_request_lines,
-- draft_order_shortfall_pos, item_image_item_writable,
-- tg_po_destination_write_guard, tg_returns_api_guard and
-- tg_return_lines_api_guard call them as the user).
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- A signed-in member below admin who calls either gate through the Data API
-- about anyone but themselves now gets false; so does an admin of another
-- organization. Every answer about oneself is unchanged, so every policy
-- and every function that passes the caller answers as before, and picker
-- assignment, the New order request notice and the purchase order notices
-- reach the same people (pgTAP 0508 F1-F4). No web or phone code calls the
-- gates by RPC (the perf-lab verifier calls one with the service role, which
-- keeps the real answer). Operator SQL run with no sign-in (the SQL editor,
-- psql as postgres) now gets false when it asks about a member: it should
-- call the twin. No new wording.
--
-- ── COST ──────────────────────────────────────────────────────────────────
-- The guard is not inlined (a SECURITY DEFINER function never is), so every
-- gate call evaluates auth.uid() once more; the self arm comes first and
-- ends the check for every policy call. The S53 plan measured about +3 us
-- per call on that path; the release notes carry this batch's measurement.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- The preflight and the post-check read the catalogs, and their census reads
-- pg_policies, whose expression text takes AccessShareLock on every table
-- that has a policy, for the census only: it runs in a block that is always
-- undone, which releases those locks when it ends. The four
-- SQL-language bodies (the two gates and their twins) are parsed when
-- created, which takes
-- AccessShareLock on public.warehouses, organization_members, user_profiles
-- and user_warehouse_assignments until commit. AccessShareLock conflicts
-- only with ACCESS EXCLUSIVE: no read, write, row lock or autovacuum waits
-- for it. The three plpgsql bodies are checked for syntax only and lock no
-- table (assign_picking's %rowtype takes AccessShareLock on order_requests
-- for the check). Each COMMENT holds a ShareUpdateExclusiveLock on its
-- function to commit, and the REVOKEs hold AccessShareLock on the roles they
-- name, so only DDL on those functions or roles would wait. A call already
-- running finishes on the body it started with. Only an ACCESS EXCLUSIVE on
-- one of those tables, or on any table with a policy (the census), held or
-- queued, makes the file wait; lock_timeout 900ms then ends it with 55P03 and
-- nothing applied, and the push can simply be run again (proven with
-- public.suppliers held). No table lock is taken up front (no trigger or
-- policy DDL).
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: two functions created, five restated, four comments. No row is
-- written; no table, view, sequence, trigger or policy is created, dropped
-- or changed. The CLI applies the file as one transaction.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- The push raises 55000 (hint s53_pre: drift or a second run, nothing
-- applied; hint s53_post) or 55P03 (busy: nothing applied). The gates raise
-- nothing new (a refused subject is false). Never 40001 or 40P01.
--
-- ── ROLLBACK ──────────────────────────────────────────────────────────────
-- The owner's call only: rollout kit revert/0508 restores the five 0507
-- bodies and the two 0505 comments and drops the twins.


set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
-- The five bodies this file restates and the helper the guard calls are the
-- ones it was written against (body, header, EXECUTE list), auth.uid() and
-- auth.role() are there, the twins' names are free, and exactly three
-- functions ask a public gate about someone else. Anything else is drift, or
-- a second run: 55000 (hint s53_pre) before anything changes.
do $s53_pre$
declare
  v_bad text := '';
  v_txt text;
  r record;
begin
  for r in
    select v.sig, v.want_src, v.want_secdef, v.want_vol, v.want_cfg, v.want_acl, p.oid as poid,
           md5(p.prosrc) as got_src, p.prosecdef as got_secdef, p.provolatile::text as got_vol,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           (p.prorettype = to_regtype(v.want_ret) and not p.proretset) as got_ret_ok,
           format_type(p.prorettype, null) as got_ret,
           pg_get_userbyid(p.proowner) as got_owner,
           p.proisstrict as got_strict, p.proleakproof as got_leak, p.proparallel::text as got_par,
           (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as got_acl
      from (values
        ('public.user_can_access_warehouse(uuid,uuid,text)',            'c3e618bb3c05d227e1f61686e5a1848f', true,  's', 'search_path=public', 'boolean',                 '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'),
        ('public.user_can_access_inventory(uuid,uuid,uuid,text)',       'f80f6ad98ba24e160661117f2c146091', true,  's', 'search_path=public', 'boolean',                 '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'),
        ('public.assign_picking(uuid,uuid)',                            'd7dd701430f6e6835d9fbe73cff5df45', true,  'v', 'search_path=public', 'public.order_requests',   '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'),
        ('public._notify_order_request_changes()',                      'ca103ffa6669cdb7b885099c9a794fb5', true,  'v', 'search_path=public', 'trigger',                 '{postgres=X/postgres,service_role=X/postgres}'),
        ('public._notify_po_readable_by(uuid,uuid)',                    'd3c06c1a371ffb4a25fcca6069a92a1d', true,  's', 'search_path=public', 'boolean',                 '{postgres=X/postgres,service_role=X/postgres}'),
        ('public.has_org_role(uuid,text)',                              '10422b29a6e15acd003d4f11ed28e90c', true,  's', 'search_path=public', 'boolean',                 '{=X/postgres,anon=X/postgres,authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}')
      ) v(sig, want_src, want_secdef, want_vol, want_cfg, want_ret, want_acl)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got_src <> r.want_src or r.got_secdef <> r.want_secdef or r.got_vol <> r.want_vol
          or r.got_cfg <> r.want_cfg or not r.got_ret_ok or r.got_owner <> 'postgres'
          or r.got_strict or r.got_leak or r.got_par <> 'u' or r.got_acl is distinct from r.want_acl then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, volatility %s, %s, returns %s, owner %s, strict %s, leakproof %s, parallel %s, grants %s);',
                               r.sig, r.got_src, r.got_secdef, r.got_vol, r.got_cfg, r.got_ret, r.got_owner,
                               r.got_strict, r.got_leak, r.got_par, r.got_acl);
    end if;
  end loop;
  -- auth.uid() and auth.role() must be there (the guard reads them), and the
  -- twins' names must be free.
  if to_regprocedure('auth.uid()') is null or to_regprocedure('auth.role()') is null
     or (select prorettype from pg_proc where oid = to_regprocedure('auth.uid()')) <> 'uuid'::regtype
     or (select prorettype from pg_proc where oid = to_regprocedure('auth.role()')) <> 'text'::regtype then
    v_bad := v_bad || ' auth.uid() or auth.role() is missing or returns another type;';
  end if;
  if to_regprocedure('public._subject_can_access_warehouse(uuid,uuid,text)') is not null then
    v_bad := v_bad || ' public._subject_can_access_warehouse(uuid,uuid,text) exists;';
  end if;
  if to_regprocedure('public._subject_can_access_inventory(uuid,uuid,uuid,text)') is not null then
    v_bad := v_bad || ' public._subject_can_access_inventory(uuid,uuid,uuid,text) exists;';
  end if;
  -- The callers that ask a public gate about someone else (the INV-43 rule).
  begin
    perform set_config('search_path', 'public, extensions', true);
    with src as (
      select p.oid::regprocedure::text as fn,
             regexp_replace(p.prosrc, $re$/\*(?:[^*]|\*+[^*/])*\*+/|--[^\n\r]*|(')(?:[^']|'')*(')|("(?:[^"]|"")*")$re$, ' \1\2\3 ', 'g') as sk
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname not in ('pg_catalog', 'information_schema')
         and p.prolang in (select l.oid from pg_language l where l.lanname in ('sql', 'plpgsql'))
         and not exists (select 1 from pg_depend d
                          where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
       union all
      select 'policy ' || pl.tablename || '.' || pl.policyname,
             coalesce(pl.qual, '') || ' ' || coalesce(pl.with_check, '')
        from pg_policies pl
    ),
    calls as (
      select s.fn, s.sk, btrim(m[2]) as arg
        from src s, regexp_matches(s.sk, '\muser_can_access_(warehouse|inventory)\s*\(\s*([^,]*?)\s*,', 'g') m
    )
    select string_agg(distinct c.fn || ': ' || c.arg, ', ')
      into v_txt
      from calls c
     where c.arg !~* '^\(?\s*(select\s+)?auth\.uid\(\)(\s+as\s+uid)?\s*\)?$'
       and not (c.arg ~ '^[a-z_][a-z0-9_]*$'
                and c.sk ~* ('\m' || c.arg || '\s+uuid\s*:=\s*auth\.uid\(\)\s*;')
                and c.sk !~* ('\m' || c.arg || '\s*:=')
                and c.sk !~* ('\minto\s+(strict\s+)?([a-z0-9_.]+\s*,\s*)*' || c.arg || '\M')
                and c.sk !~* ('\mfor(each)?\s+([a-z0-9_.]+\s*,\s*)*' || c.arg || '\M')
                and c.sk !~* ('(;|\mbegin|\mthen|\melse|\mloop|>>)\s*' || c.arg || '\s*=[^=>]')
                and (select count(*) from regexp_matches(c.sk,
                       '\m' || c.arg || '\s+(constant\s+)?(?!(is|and|or|not|in|then|into|from|as|loop|else|end)\M)'
                       || '[a-z_][a-z0-9_.]*(\s*%\s*(row)?type)?(\s+not\s+null)?\s*(;|:=|=[^=]|\mdefault\M)', 'gi')) = 1);
    raise exception using errcode = 'XXS53', message = 'undo';
  exception when sqlstate 'XXS53' then
    null;
  end;
  if v_txt is distinct from '_notify_order_request_changes(): r.user_id, _notify_po_readable_by(uuid,uuid): p_user_id, assign_picking(uuid,uuid): p_user_id' then
    v_bad := v_bad || format(' the callers that ask a public gate about someone else differ (%s);', coalesce(v_txt, 'none'));
  end if;
  if v_bad <> '' then
    raise exception 's53_pre:%', v_bad
      using errcode = '55000', hint = 's53_pre';
  end if;
end
$s53_pre$;


-- ═══ 1. The twins (definer-only) ══════════════════════════════════════════
-- The S47 bodies verbatim (0505), so the rule is one text in two doors
-- (pgTAP 0508 R2). No API role may execute them.
create function public._subject_can_access_warehouse(
  p_user_id uuid,
  p_warehouse_id uuid,
  p_op text default 'read'
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  with wh as (
    select organization_id from public.warehouses where id = p_warehouse_id
  ),
  member as (
    select m.role
    from public.organization_members m, wh
    where m.user_id = p_user_id
      and m.organization_id = wh.organization_id
      and m.accepted_at is not null
      and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())  -- S47
      and not exists (
        select 1 from public.user_profiles up
        where up.id = p_user_id and up.disabled_at is not null
      )
    limit 1
  )
  select case
    -- super admin + manager: full access
    when (select role from member) in ('owner', 'admin', 'manager') then true
    -- staff/viewer: must be assigned, and viewer can only read
    when (select role from member) = 'staff' and exists (
      select 1 from public.user_warehouse_assignments
      where user_id = p_user_id and warehouse_id = p_warehouse_id
    ) then true
    when (select role from member) = 'viewer' and p_op = 'read' and exists (
      select 1 from public.user_warehouse_assignments
      where user_id = p_user_id and warehouse_id = p_warehouse_id
    ) then true
    else false
  end;
$$;

revoke all on function public._subject_can_access_warehouse(uuid, uuid, text) from public, anon, authenticated, service_role;

create function public._subject_can_access_inventory(
  p_user_id      uuid,
  p_warehouse_id uuid,
  p_charter_id   uuid,
  p_op           text default 'read'
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  with wh as (
    select organization_id from public.warehouses where id = p_warehouse_id
  ),
  member as (
    select m.role
    from public.organization_members m
    join wh on wh.organization_id = m.organization_id
    where m.user_id = p_user_id
      and m.accepted_at is not null
      and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())  -- S47
      and not exists (
        select 1 from public.user_profiles up
        where up.id = p_user_id and up.disabled_at is not null
      )
  )
  select
    -- Manager+ has full access
    exists (select 1 from member where role in ('owner', 'admin', 'manager'))
    or exists (
      select 1
      from public.user_warehouse_assignments uwa
      join member on true
      where uwa.user_id = p_user_id
        and uwa.warehouse_id = p_warehouse_id
        and (
              uwa.charter_id is null
           or p_charter_id is null
           or uwa.charter_id = p_charter_id
        )
        and (p_op = 'read' or member.role <> 'viewer')
    );
$$;

revoke all on function public._subject_can_access_inventory(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

-- ═══ 2. The public gates answer for the caller ═══════════════════════════
-- 2a. user_can_access_warehouse: restated from 0505_act_as_expiry_in_access_gates.sql;
-- md5(prosrc) c3e618bb3c05d227e1f61686e5a1848f -> 6b0d95acda0562cdf5d87ab8c1afad44.
create or replace function public.user_can_access_warehouse(
  p_user_id uuid,
  p_warehouse_id uuid,
  p_op text default 'read'
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  with wh as (
    select organization_id from public.warehouses where id = p_warehouse_id
       and (p_user_id = auth.uid()  -- S53
            or auth.role() = 'service_role'  -- S53
            or public.has_org_role(organization_id, 'admin'))  -- S53
  ),
  member as (
    select m.role
    from public.organization_members m, wh
    where m.user_id = p_user_id
      and m.organization_id = wh.organization_id
      and m.accepted_at is not null
      and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())  -- S47
      and not exists (
        select 1 from public.user_profiles up
        where up.id = p_user_id and up.disabled_at is not null
      )
    limit 1
  )
  select case
    -- super admin + manager: full access
    when (select role from member) in ('owner', 'admin', 'manager') then true
    -- staff/viewer: must be assigned, and viewer can only read
    when (select role from member) = 'staff' and exists (
      select 1 from public.user_warehouse_assignments
      where user_id = p_user_id and warehouse_id = p_warehouse_id
    ) then true
    when (select role from member) = 'viewer' and p_op = 'read' and exists (
      select 1 from public.user_warehouse_assignments
      where user_id = p_user_id and warehouse_id = p_warehouse_id
    ) then true
    else false
  end;
$$;

-- 2b. user_can_access_inventory: restated from 0505_act_as_expiry_in_access_gates.sql;
-- md5(prosrc) f80f6ad98ba24e160661117f2c146091 -> b265555a641983bf4a708eb7c4c0a75f.
create or replace function public.user_can_access_inventory(
  p_user_id      uuid,
  p_warehouse_id uuid,
  p_charter_id   uuid,
  p_op           text default 'read'
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  with wh as (
    select organization_id from public.warehouses where id = p_warehouse_id
       and (p_user_id = auth.uid()  -- S53
            or auth.role() = 'service_role'  -- S53
            or public.has_org_role(organization_id, 'admin'))  -- S53
  ),
  member as (
    select m.role
    from public.organization_members m
    join wh on wh.organization_id = m.organization_id
    where m.user_id = p_user_id
      and m.accepted_at is not null
      and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())  -- S47
      and not exists (
        select 1 from public.user_profiles up
        where up.id = p_user_id and up.disabled_at is not null
      )
  )
  select
    -- Manager+ has full access
    exists (select 1 from member where role in ('owner', 'admin', 'manager'))
    or exists (
      select 1
      from public.user_warehouse_assignments uwa
      join member on true
      where uwa.user_id = p_user_id
        and uwa.warehouse_id = p_warehouse_id
        and (
              uwa.charter_id is null
           or p_charter_id is null
           or uwa.charter_id = p_charter_id
        )
        and (p_op = 'read' or member.role <> 'viewer')
    );
$$;

-- ═══ 3. The callers that ask about another member use the twins ═════════
-- 3a. assign_picking: restated from 0499_order_functions_member_lookup.sql;
-- md5(prosrc) d7dd701430f6e6835d9fbe73cff5df45 -> 5ed9b12743ea8c600d57d7dec692766d.
-- Its check of the target picker asks the inventory twin.
create or replace function public.assign_picking(p_order_id uuid, p_user_id uuid)
returns public.order_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req  public.order_requests%rowtype;
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  -- S88: the order is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads orders). An
  -- order outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_requests o
     where o.id = p_order_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_order_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  -- Only a manager+ — or a member explicitly granted 'orders:approve'
  -- (0348) — with warehouse write may assign/reassign a picker.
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
  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_req.status not in ('pick_slip_generated', 'picking_in_progress') then
    raise exception 'invalid_status_transition' using errcode = 'P0001', detail = v_req.status;
  end if;
  -- The target must be an accepted member of the same org…
  if not exists (
    select 1 from public.organization_members
    where organization_id = v_req.organization_id
      and user_id = p_user_id
      and accepted_at is not null
  ) then
    raise exception 'invalid_picker' using errcode = 'P0001';
  end if;
  -- …AND must have write access to the order's warehouse, so we never lock an
  -- order to a picker the pick RPCs would then reject (bricking it for everyone).
  if not public._subject_can_access_inventory(p_user_id, v_req.warehouse_id, null, 'write') then  -- S53
    raise exception 'invalid_picker' using errcode = 'P0001';
  end if;

  update public.order_requests
    set assigned_picker_id = p_user_id,
        picking_claimed_at = now(),
        picking_claimed_by = v_user
    where id = p_order_id;

  select * into v_req from public.order_requests where id = p_order_id;
  return v_req;
end;
$$;

-- 3b. _notify_order_request_changes: restated from 0422_notice_audience_follows_permission.sql;
-- md5(prosrc) ca103ffa6669cdb7b885099c9a794fb5 -> 28ebc201defa5d57d8ea10ee34c4521e.
-- The New order request audience asks the warehouse twin about each approver.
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

-- 3c. _notify_po_readable_by: restated from 0492_purchase_order_notices_follow_permission.sql;
-- md5(prosrc) d3c06c1a371ffb4a25fcca6069a92a1d -> 3bba33e7684ec641bfd39114094d04e6.
-- The purchase order notice reader asks the warehouse twin about each member.
create or replace function public._notify_po_readable_by(p_po_id uuid, p_user_id uuid)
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
  return v_wh is null or public._subject_can_access_warehouse(p_user_id, v_wh, 'read');  -- S53
end;
$$;

-- ═══ 4. Comments ══════════════════════════════════════════════════════════
comment on function public.user_can_access_warehouse(uuid, uuid, text) is
  'SUBJECT-scoped warehouse access gate (0007), disabled-subject-aware since '
  '0310 and expired-Act-as-seat-aware since S47 (0505). Since S53 (0508) it '
  'answers only for the caller (p_user_id = auth.uid()), an admin of the '
  'warehouse''s organization or the service role; any other subject gets false. '
  'Policies and code that ask about the caller use it. Code that asks about '
  'another member calls public._subject_can_access_warehouse, its definer-only '
  'twin with the same rule (pgTAP 0508 R2), and so should operator SQL with no '
  'sign-in, which gets false here for anyone. EXECUTE revoked from public/anon '
  'by 0312. ledger._seal restates the rule for a draw''s warehouse arm (0373, '
  'with the S47 term): change both together (pgTAP 0373 S1, S3).';

comment on function public.user_can_access_inventory(uuid, uuid, uuid, text) is
  'SUBJECT-scoped inventory access gate (0008), disabled-subject-aware since '
  '0310 and expired-Act-as-seat-aware since S47 (0505). Since S53 (0508) it '
  'answers only for the caller (p_user_id = auth.uid()), an admin of the '
  'warehouse''s organization or the service role; any other subject gets false. '
  'Its callers (the picking, order, returns and cycle count functions, the '
  'returns API guard triggers and the returns policies) ask about the caller. '
  'Code that asks about another member calls '
  'public._subject_can_access_inventory, its definer-only twin with the same '
  'rule (pgTAP 0508 R2), and so should operator SQL with no sign-in. EXECUTE '
  'revoked from public/anon by 0312.';

comment on function public._subject_can_access_warehouse(uuid, uuid, text) is
  'Definer-only twin of public.user_can_access_warehouse (S53, 0508): the same '
  'rule, answered about any subject, for code that asks about another member '
  '(the New order request audience in _notify_order_request_changes and the '
  'purchase order notice reader _notify_po_readable_by). No API role may '
  'execute it. Change it with the public gate: the gate without its S53 lines '
  'is this body (pgTAP 0508 R2).';

comment on function public._subject_can_access_inventory(uuid, uuid, uuid, text) is
  'Definer-only twin of public.user_can_access_inventory (S53, 0508): the same '
  'rule, answered about any subject, for code that asks about another member '
  '(assign_picking''s check of its picker). No API role may execute it. Change '
  'it with the public gate: the gate without its S53 lines is this body (pgTAP '
  '0508 R2).';

-- ═══ 5. Post-check ═════════════════════════════════════════════════════════
-- Every body, header and EXECUTE list is this file's, the comments are, and
-- no function asks a public gate about someone else any more; else 55000
-- (hint s53_post) and nothing stays.
do $s53_post$
declare
  v_txt text;
begin
  select string_agg(p.oid::regprocedure::text || '|' || md5(p.prosrc) || '|' || p.prosecdef::text || '|'
                    || p.provolatile::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|'
                    || pg_get_userbyid(p.proowner) || '|'
                    || coalesce((select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text, '-') || '|'
                    || coalesce(md5(obj_description(p.oid, 'pg_proc')), '-'),
                    E'\n' order by p.oid::regprocedure::text)
    into v_txt
    from pg_proc p
   where p.oid in (to_regprocedure('public.user_can_access_warehouse(uuid,uuid,text)'),
                   to_regprocedure('public.user_can_access_inventory(uuid,uuid,uuid,text)'),
                   to_regprocedure('public._subject_can_access_warehouse(uuid,uuid,text)'),
                   to_regprocedure('public._subject_can_access_inventory(uuid,uuid,uuid,text)'),
                   to_regprocedure('public.assign_picking(uuid,uuid)'),
                   to_regprocedure('public._notify_order_request_changes()'),
                   to_regprocedure('public._notify_po_readable_by(uuid,uuid)'));
  if md5(coalesce(v_txt, '')) is distinct from 'ad7326e195e6bddd7e0cbc024f18e5d8' then
    raise exception 's53_post: the functions are not this file''s (%)', coalesce(v_txt, 'none')
      using errcode = '55000', hint = 's53_post';
  end if;
  begin
    perform set_config('search_path', 'public, extensions', true);
    with src as (
      select p.oid::regprocedure::text as fn,
             regexp_replace(p.prosrc, $re$/\*(?:[^*]|\*+[^*/])*\*+/|--[^\n\r]*|(')(?:[^']|'')*(')|("(?:[^"]|"")*")$re$, ' \1\2\3 ', 'g') as sk
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname not in ('pg_catalog', 'information_schema')
         and p.prolang in (select l.oid from pg_language l where l.lanname in ('sql', 'plpgsql'))
         and not exists (select 1 from pg_depend d
                          where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
       union all
      select 'policy ' || pl.tablename || '.' || pl.policyname,
             coalesce(pl.qual, '') || ' ' || coalesce(pl.with_check, '')
        from pg_policies pl
    ),
    calls as (
      select s.fn, s.sk, btrim(m[2]) as arg
        from src s, regexp_matches(s.sk, '\muser_can_access_(warehouse|inventory)\s*\(\s*([^,]*?)\s*,', 'g') m
    )
    select string_agg(distinct c.fn || ': ' || c.arg, ', ')
      into v_txt
      from calls c
     where c.arg !~* '^\(?\s*(select\s+)?auth\.uid\(\)(\s+as\s+uid)?\s*\)?$'
       and not (c.arg ~ '^[a-z_][a-z0-9_]*$'
                and c.sk ~* ('\m' || c.arg || '\s+uuid\s*:=\s*auth\.uid\(\)\s*;')
                and c.sk !~* ('\m' || c.arg || '\s*:=')
                and c.sk !~* ('\minto\s+(strict\s+)?([a-z0-9_.]+\s*,\s*)*' || c.arg || '\M')
                and c.sk !~* ('\mfor(each)?\s+([a-z0-9_.]+\s*,\s*)*' || c.arg || '\M')
                and c.sk !~* ('(;|\mbegin|\mthen|\melse|\mloop|>>)\s*' || c.arg || '\s*=[^=>]')
                and (select count(*) from regexp_matches(c.sk,
                       '\m' || c.arg || '\s+(constant\s+)?(?!(is|and|or|not|in|then|into|from|as|loop|else|end)\M)'
                       || '[a-z_][a-z0-9_.]*(\s*%\s*(row)?type)?(\s+not\s+null)?\s*(;|:=|=[^=]|\mdefault\M)', 'gi')) = 1);
    raise exception using errcode = 'XXS5P', message = 'undo';
  exception when sqlstate 'XXS5P' then
    null;
  end;
  if v_txt is not null then
    raise exception 's53_post: a function still asks a public gate about someone else (%)', v_txt
      using errcode = '55000', hint = 's53_post';
  end if;
end
$s53_post$;
