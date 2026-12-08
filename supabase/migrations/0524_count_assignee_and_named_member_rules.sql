-- A cycle count is assigned only to someone who can count all of it, and a
-- maintenance request's local owner or a rental's member borrower is never a
-- disabled account (docket B93, B112).
--
-- ── THE PROBLEM ────────────────────────────────────────────────────────────
-- Counts. assign_cycle_count and force_reassign_cycle_count asked one thing
-- of the person assigned: an accepted membership of the count's
-- organization. Recording a line asks much more (the line update rule,
-- 0368 and 0512): staff or above, on an account that is not disabled and a
-- seat that has not ended; stock:adjust; write access to the line's
-- warehouse, or a manager when the line has none. The app also refuses the
-- whole count to someone who cannot write every warehouse its lines are in.
-- So a count could be assigned to a viewer, a disabled account, a support
-- "act as" seat, a member without stock:adjust, or staff who do not work in
-- one of the count's warehouses. That person is notified and can record
-- nothing; every other non-manager reads "This cycle count is assigned to
-- another employee"; the count waits until a manager notices.
--
-- Maintenance and rentals. 0509 gave the local owner check of the
-- maintenance guard and the member borrower check of create_rental the seat
-- end term. Both still took a disabled account as an active member: the
-- request or the rental then names someone who cannot sign in, and their
-- notice or emails go to that account.
--
-- ── THE RULE (counts) ──────────────────────────────────────────────────────
-- A person can be assigned a count when, in the count's organization, all
-- of these hold; the answer is the FIRST that does not, in this order:
--   not_member           an accepted membership
--   act_as               that is not a support "act as" seat
--                        (impersonation_expires_at set), ended or not: a
--                        seat ends within 45 minutes and is then deleted
--   disabled             on an account that is not disabled
--   view_only            staff or above
--   no_stock_adjust      holding stock:adjust (has_permission's precedence:
--                        owner, else the member's override, else the role's
--                        override, else the role default)
--   needs_manager        a manager or above when any line has no warehouse
--   no_warehouse_access  with write access to the count's header warehouse
--                        and to every warehouse its lines are in
--                        (_subject_can_access_warehouse 'write', 0508: the
--                        text user_can_access_warehouse answers the caller
--                        with)
-- This is the line update rule asked of every line, so a person the rule
-- accepts can record every line of the count (pgTAP L1 compares the two for
-- every persona and count shape). It only ever refuses: every check the two
-- functions made of the caller and of the count stays, in the same order,
-- and comes first.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight (block $cae_pre$): the four bodies restated below, and the
--      three this file copies or calls (has_permission,
--      _subject_can_access_warehouse, _cc_caller_reads_count), are the ones
--      it was written against (md5(prosrc), SECURITY mode, volatility,
--      search_path, owner, EXECUTE list, comment); the count status guard
--      and the maintenance guard triggers are in place; every new name is
--      free. Else 55000 (hint cae_pre) before anything changes. A second run
--      stops here too. Then one lock prelude (block $cae_lock$).
--   1. Four helpers no API role may execute (owner postgres, SECURITY
--      DEFINER, search_path public, EXECUTE revoked from PUBLIC, anon,
--      authenticated and service_role):
--        _member_has_permission(org, user, permission)
--            has_permission's body with auth.uid() replaced by the named
--            member, nothing else (pgTAP H1 pins the equality, so the two
--            cannot drift apart unnoticed);
--        _cycle_count_assignee_block(org, user, warehouse ids, unwarehoused)
--            the rule: NULL, or the first reason;
--        _cycle_count_scope(count)
--            the count's organization, its header warehouse with every
--            line's warehouse, and whether any line has none;
--        _assert_cycle_count_assignee(count, user)
--            raises P0001 invalid_assignee with the reason as HINT.
--   2. assign_cycle_count and force_reassign_cycle_count: 0513's bodies with
--      one block of lines tagged '-- B93' added, after every check they had
--      and immediately before the update. Taking the tagged lines out gives
--      0513's body exactly (pgTAP R1).
--        assign_cycle_count          a6465a1011c8a7daaae47668adad14e4 -> 436cd7bd4cec2b36f7a6b03a052fc1d7
--        force_reassign_cycle_count  056c537203447f4cbc4fde19761f08e1 -> eca59e710f9c66088a2a71d30b2c9153
--   3. Two reads for a manager of the organization (SECURITY DEFINER,
--      STABLE, search_path public; EXECUTE for authenticated and
--      service_role, never PUBLIC or anon):
--        cycle_count_assignee_block(org, user, count, warehouse ids, unwarehoused)
--            the rule's answer for one member, for a count that exists, for
--            a count about to be started in the named warehouses, or both;
--        cycle_count_assignee_options(org, count, warehouse ids, unwarehoused)
--            every accepted member who is not an "act as" seat, with NULL or
--            the reason.
--      Both ask has_org_role(org, 'manager') of the caller (the floor
--      assign_cycle_count asks), answer P0002 cycle_count_not_found for a
--      count of another organization or one the caller does not read
--      (_cc_caller_reads_count, the rule 0513 gave the assignment
--      functions), and 22023 invalid_warehouse for a warehouse that is not
--      the organization's. No web or phone build calls them yet: they are
--      what the assignee lists will read.
--   4. tg_cycle_counts_assignee_guard and trg_zz_cycle_counts_zz_assignee_guard
--      (BEFORE INSERT OR UPDATE OF assigned_to, each row): a write of
--      cycle_counts.assigned_to through the Data API follows the same rule
--      as the two functions. SECURITY INVOKER; only authenticated and anon
--      are policed, as the count status guard does (SECURITY DEFINER bodies,
--      service_role and postgres pass). A NULL assignee and an unchanged one
--      always pass, so Unassigned, Release and a member's removal are
--      untouched. Its name sorts after trg_zz_cycle_counts_status_guard, so
--      a closed count still answers "already completed" first.
--   5. tg_maintenance_requests_guard and create_rental: 0509's bodies with
--      two lines tagged '-- B112' added to the member lookup, the
--      "not disabled" term of the delivery driver check (0390), has_org_role
--      and has_permission. Taking them out gives 0509's body exactly (pgTAP
--      R2).
--        tg_maintenance_requests_guard  970dbf00d72b73216000a3af1616bf24 -> 95331be6fc9263f01409a23caf1dcdf7
--        create_rental                  64a66c444cd529bc5229f74eab4d7bc6 -> d4f0e577a5b0f7782420fba040060a71
--   6. Comments on the new functions; notify pgrst, 'reload schema'.
--   7. Post-check (block $cae_post$): every body, header, EXECUTE list and
--      comment is this file's and the trigger is in place; else 55000 (hint
--      cae_post) and nothing stays.
-- For the four restated functions the signature, result, volatility,
-- SECURITY mode, SET clause, owner, EXECUTE list and comment are unchanged
-- (CREATE OR REPLACE keeps the owner, the grants and the comment; the
-- headers restate the live attributes; the post-check reads them back).
--
-- ── WHO CHANGES ────────────────────────────────────────────────────────────
-- A manager assigning or reassigning a count to a viewer, a disabled
-- account, an "act as" seat, a member without stock:adjust, staff below
-- manager on a count with a line that has no warehouse, or staff without
-- write access to one of the count's warehouses: refused with P0001
-- invalid_assignee, the code and message the web and the phone already turn
-- into their one sentence for a refused assignee. Everyone the rule accepts
-- is assigned exactly as before. A maintenance manager naming a disabled
-- account as local owner: the guard's existing 42501 "That user is not an
-- active member of this organization." A rental naming a disabled account
-- as member borrower: the existing 22023 borrower_not_member. A borrower
-- who is not a member (no member id) is untouched, and so are viewers as
-- local owner or borrower. No new wording.
--
-- No row changes. A count already assigned to someone the rule refuses
-- stays assigned to them (a manager can Release or Reassign it, as today); a
-- request or rental that already names a disabled account keeps it.
--
-- ── OLD AND NEW APP BUILDS ─────────────────────────────────────────────────
-- Every web and phone build in use calls the two assignment functions with
-- the same arguments and reads invalid_assignee already. Their lists still
-- offer every accepted member; choosing someone the rule refuses now answers
-- with that sentence instead of assigning. Start a count and Recount with
-- such an assignee keep the count and leave it unassigned, as they already
-- do for any refused assignee. Nothing calls the two new reads yet, so the
-- app works the same before and after this file apart from those refusals.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on public.cycle_counts: reads go
-- on; writes of count headers (start, assign, release, post) wait. Count
-- LINE writes take only a row lock on the header and do not wait. The one
-- SQL-language body (_member_has_permission) is parsed when created: ACCESS
-- SHARE on organization_members, user_profiles, user_permission_overrides,
-- role_permission_overrides and role_default_permissions, which conflicts
-- only with ACCESS EXCLUSIVE. One prelude takes all of them at once, NOWAIT,
-- retrying up to 40 times 50-150 ms apart and holding nothing between
-- attempts; after it no statement takes a new table lock. From the prelude
-- to commit (milliseconds) count header writes wait. Replacing the
-- maintenance guard takes no lock on maintenance_requests (its trigger is
-- not touched). A call already running finishes on the body it started
-- with. lock_timeout 900ms bounds anything unforeseen
-- (scripts/db-concurrency/0524_migration_lock_footprint.sh).
--
-- ── DATA SAFETY ────────────────────────────────────────────────────────────
-- Tier A: functions and one trigger. No row is written, changed or removed;
-- no table, column, view, sequence, policy or table grant is created,
-- dropped or changed. The CLI applies the file as one transaction.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 (hint cae_pre: drift or a second run, nothing
-- applied; hint cae_post) or 55P03 (busy after 40 attempts: nothing applied,
-- run it again). Never 40001 or 40P01. The functions raise no new code or message: P0001
-- invalid_assignee (now also with a HINT naming the reason), and the two
-- member refusals above.
--
-- ── ROLLBACK ───────────────────────────────────────────────────────────────
-- The owner's call only. A forward migration: drop the trigger and its
-- function, restate the two assignment functions from
-- 0513_cycle_count_reads_count_permission.sql and the guard and
-- create_rental from 0509_act_as_expiry_in_member_checks.sql (each is this
-- file's body without its tagged lines), then drop the two reads and the
-- four helpers.

set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $cae_pre$
declare
  v_bad text := '';
  r record;
begin
  for r in
    select v.sig, v.want_src, v.want_secdef, v.want_vol, v.want_acl, v.want_cmt, p.oid as poid,
           md5(p.prosrc) as got_src, p.prosecdef as got_secdef, p.provolatile::text as got_vol,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner,
           p.proisstrict as got_strict, p.proleakproof as got_leak, p.proparallel::text as got_par,
           (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as got_acl,
           coalesce(md5(obj_description(p.oid, 'pg_proc')), '-') as got_cmt
      from (values
        -- restated
        ('public.assign_cycle_count(uuid,uuid)',
         'a6465a1011c8a7daaae47668adad14e4', true,  'v', '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}', '-'),
        ('public.force_reassign_cycle_count(uuid,uuid,text)',
         '056c537203447f4cbc4fde19761f08e1', true,  'v', '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}', '-'),
        ('public.tg_maintenance_requests_guard()',
         '970dbf00d72b73216000a3af1616bf24', false, 'v', '{postgres=X/postgres,service_role=X/postgres}', 'acf996a01784eff52b7e957a19f51f26'),
        ('public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)',
         '64a66c444cd529bc5229f74eab4d7bc6', true,  'v', '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}', '39816eacbbd8b1d4d981d912280adffc'),
        -- copied (has_permission) or called
        ('public.has_permission(uuid,text)',
         'cc0accdad7e2fdf4f88aa82aa887e85f', true,  's', null, null),
        ('public._subject_can_access_warehouse(uuid,uuid,text)',
         'c3e618bb3c05d227e1f61686e5a1848f', true,  's', null, null),
        ('public._cc_caller_reads_count(uuid,uuid,uuid,uuid)',
         null,                               true,  's', null, null)
      ) v(sig, want_src, want_secdef, want_vol, want_acl, want_cmt)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif (r.want_src is not null and r.got_src <> r.want_src)
          or r.got_secdef <> r.want_secdef or r.got_vol <> r.want_vol
          or r.got_cfg <> 'search_path=public' or r.got_owner <> 'postgres'
          or r.got_strict or r.got_leak or r.got_par <> 'u'
          or (r.want_acl is not null and r.got_acl is distinct from r.want_acl)
          or (r.want_cmt is not null and r.got_cmt <> r.want_cmt) then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, volatility %s, %s, owner %s, strict %s, leakproof %s, parallel %s, grants %s, comment %s);',
                               r.sig, r.got_src, r.got_secdef, r.got_vol, r.got_cfg, r.got_owner,
                               r.got_strict, r.got_leak, r.got_par, r.got_acl, r.got_cmt);
    end if;
  end loop;
  -- Every new name is free (any argument list).
  select v_bad || coalesce(string_agg(format(' %s already exists;', p.oid::regprocedure), ''), '')
    into v_bad
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('_member_has_permission', '_cycle_count_assignee_block', '_cycle_count_scope',
                       '_assert_cycle_count_assignee', 'cycle_count_assignee_block',
                       'cycle_count_assignee_options', 'tg_cycle_counts_assignee_guard');
  if exists (select 1 from pg_trigger t
              where t.tgrelid = 'public.cycle_counts'::regclass
                and t.tgname = 'trg_zz_cycle_counts_zz_assignee_guard') then
    v_bad := v_bad || ' trg_zz_cycle_counts_zz_assignee_guard already exists;';
  end if;
  -- The triggers this file relies on.
  if (select count(*) from pg_trigger t
       where t.tgrelid = 'public.cycle_counts'::regclass
         and t.tgname = 'trg_zz_cycle_counts_status_guard'
         and t.tgfoid = to_regprocedure('public.tg_cycle_counts_status_guard()')
         and t.tgenabled = 'O') <> 1 then
    v_bad := v_bad || ' trg_zz_cycle_counts_status_guard is missing, disabled or calls another function;';
  end if;
  if (select count(*) from pg_trigger t
       where t.tgrelid = 'public.maintenance_requests'::regclass
         and t.tgname = 'trg_aa_maintenance_requests_guard'
         and t.tgfoid = to_regprocedure('public.tg_maintenance_requests_guard()')
         and t.tgenabled = 'O') <> 1 then
    v_bad := v_bad || ' trg_aa_maintenance_requests_guard is missing, disabled or calls another function;';
  end if;
  -- The columns the rule reads.
  if (select count(*) from pg_attribute a
       where not a.attisdropped
         and (a.attrelid, a.attname::text, format_type(a.atttypid, a.atttypmod)) in (
               ('public.organization_members'::regclass, 'impersonation_expires_at', 'timestamp with time zone'),
               ('public.organization_members'::regclass, 'accepted_at',              'timestamp with time zone'),
               ('public.organization_members'::regclass, 'role',                     'text'),
               ('public.user_profiles'::regclass,        'disabled_at',              'timestamp with time zone'),
               ('public.cycle_counts'::regclass,         'assigned_to',              'uuid'),
               ('public.cycle_counts'::regclass,         'warehouse_id',             'uuid'),
               ('public.cycle_count_lines'::regclass,    'warehouse_id',             'uuid'))) <> 7 then
    v_bad := v_bad || ' a column the rule reads is missing or has another type;';
  end if;
  if v_bad <> '' then
    raise exception 'cae_pre:%', v_bad
      using errcode = '55000', hint = 'cae_pre';
  end if;
end
$cae_pre$;


-- ═══ 0b. One lock prelude ══════════════════════════════════════════════════
-- Every table lock the rest of the file needs, taken at once and NOWAIT, so
-- the file never waits while holding one or with writers queued behind it
-- (0390, 0420, 0512, 0513). A busy table fails the attempt; its
-- subtransaction releases what it took and the prelude tries again after a
-- pause, up to 40 times.
do $cae_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.cycle_counts in share row exclusive mode nowait;
      lock table only public.organization_members, public.user_profiles, public.user_permission_overrides,
                      public.role_permission_overrides, public.role_default_permissions
        in access share mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $cae_lock$;


-- ═══ 1. The helpers (no API role may execute them) ════════════════════════
-- 1a. has_permission's answer for a NAMED member: has_permission's body
-- (0310) with auth.uid() replaced by p_user_id, nothing else.
create function public._member_has_permission(org_id uuid, p_user_id uuid, perm text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  with usr as (
    select m.role
    from public.organization_members m
    where m.organization_id = org_id
      and m.user_id = p_user_id
      and m.accepted_at is not null
      and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())
      and not exists (
        select 1 from public.user_profiles up
        where up.id = m.user_id and up.disabled_at is not null
      )
    limit 1
  )
  select case
    when not exists (select 1 from usr) then false
    when (select role from usr) = 'owner' then true
    else coalesce(
      ( select upo.granted
          from public.user_permission_overrides upo
         where upo.organization_id = org_id
           and upo.user_id = p_user_id
           and upo.permission = perm ),
      ( select rpo.granted
          from public.role_permission_overrides rpo
         where rpo.organization_id = org_id
           and rpo.role = (select role from usr)
           and rpo.permission = perm ),
      ( select true
          from public.role_default_permissions rdp
         where rdp.role = (select role from usr)
           and rdp.permission = perm ),
      false
    )
  end
$$;

revoke all on function public._member_has_permission(uuid, uuid, text) from public, anon, authenticated, service_role;

-- 1b. The rule: NULL when this member can count lines in these warehouses,
-- otherwise the first reason (the order is in this file's header).
create function public._cycle_count_assignee_block(
  p_org uuid, p_user_id uuid, p_warehouse_ids uuid[], p_unwarehoused boolean)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text;
  v_seat timestamptz;
begin
  select m.role, m.impersonation_expires_at into v_role, v_seat
    from public.organization_members m
   where m.organization_id = p_org
     and m.user_id = p_user_id
     and m.accepted_at is not null
   limit 1;
  if not found then
    return 'not_member';
  end if;
  if v_seat is not null then
    return 'act_as';
  end if;
  if exists (select 1 from public.user_profiles up
              where up.id = p_user_id and up.disabled_at is not null) then
    return 'disabled';
  end if;
  if v_role is null or v_role not in ('owner', 'admin', 'manager', 'staff') then
    return 'view_only';
  end if;
  if not public._member_has_permission(p_org, p_user_id, 'stock:adjust') then
    return 'no_stock_adjust';
  end if;
  if coalesce(p_unwarehoused, false) and v_role not in ('owner', 'admin', 'manager') then
    return 'needs_manager';
  end if;
  if exists (select 1 from unnest(coalesce(p_warehouse_ids, '{}'::uuid[])) w(id)
              where w.id is null
                 or not public._subject_can_access_warehouse(p_user_id, w.id, 'write')) then
    return 'no_warehouse_access';
  end if;
  return null;
end;
$$;

revoke all on function public._cycle_count_assignee_block(uuid, uuid, uuid[], boolean) from public, anon, authenticated, service_role;

-- 1c. A count's scope: its organization, its header warehouse with every
-- line's warehouse, and whether any line has none. One range of
-- cycle_count_lines_warehouse_idx (cycle_count_id, warehouse_id).
create function public._cycle_count_scope(
  p_count_id uuid,
  out o_organization_id uuid,
  out o_warehouse_ids uuid[],
  out o_unwarehoused boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  select c.organization_id,
         array(select x.w
                 from (select l.warehouse_id as w
                         from public.cycle_count_lines l
                        where l.cycle_count_id = c.id and l.warehouse_id is not null
                       union
                       select c.warehouse_id where c.warehouse_id is not null) x
                order by x.w),
         exists (select 1 from public.cycle_count_lines l
                  where l.cycle_count_id = c.id and l.warehouse_id is null)
    into o_organization_id, o_warehouse_ids, o_unwarehoused
    from public.cycle_counts c
   where c.id = p_count_id;
end;
$$;

revoke all on function public._cycle_count_scope(uuid) from public, anon, authenticated, service_role;

-- 1d. The raising form the two assignment functions call.
create function public._assert_cycle_count_assignee(p_count_id uuid, p_user_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_scope record;
  v_block text;
begin
  select * into v_scope from public._cycle_count_scope(p_count_id);
  if v_scope.o_organization_id is null then
    raise exception 'cycle_count_not_found' using errcode = 'P0002';
  end if;
  v_block := public._cycle_count_assignee_block(
    v_scope.o_organization_id, p_user_id, v_scope.o_warehouse_ids, v_scope.o_unwarehoused);
  if v_block is not null then
    raise exception 'invalid_assignee' using errcode = 'P0001', hint = v_block;
  end if;
end;
$$;

revoke all on function public._assert_cycle_count_assignee(uuid, uuid) from public, anon, authenticated, service_role;


-- ═══ 2. The two assignment functions ══════════════════════════════════════
-- Restated from 0513_cycle_count_reads_count_permission.sql with the lines
-- tagged '-- B93' added; md5(prosrc)
-- a6465a1011c8a7daaae47668adad14e4 -> 436cd7bd4cec2b36f7a6b03a052fc1d7.
CREATE OR REPLACE FUNCTION public.assign_cycle_count(p_count_id uuid, p_user_id uuid)
 RETURNS cycle_counts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_count public.cycle_counts%rowtype;
  v_user  uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  -- S87: the count is looked up first in the organizations the caller is an
  -- active member of (is_org_member: an accepted membership, not an expired
  -- "act as" seat, of an account that is not disabled). A count outside
  -- them gets the answer an id that does not exist gets, with nothing
  -- locked; the status and permission checks below come after this one.
  if not exists (
    select 1
      from public.cycle_counts c
     where c.id = p_count_id
       and public.is_org_member(c.organization_id)
  ) then
    raise exception 'cycle_count_not_found' using errcode = 'P0002';
  end if;
  -- Row lock: concurrent assigns serialize; the loser reads the updated row.
  select * into v_count from public.cycle_counts where id = p_count_id for update;
  if not found then
    raise exception 'cycle_count_not_found' using errcode = 'P0002';
  end if;
  if not public.has_org_role(v_count.organization_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Warehouse write when the header carries one (null = org-wide/selection,
  -- gated per-line by the service layer).
  if v_count.warehouse_id is not null
     and not public.user_can_access_inventory(v_user, v_count.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_count.status <> 'in_progress' then
    raise exception 'invalid_status_transition' using errcode = 'P0001',
      detail = v_count.status;
  end if;
  -- Target must be an accepted member of the same org.
  if not exists (
    select 1 from public.organization_members
    where organization_id = v_count.organization_id
      and user_id = p_user_id
      and accepted_at is not null
  ) then
    raise exception 'invalid_assignee' using errcode = 'P0001';
  end if;

  -- The count must be one the caller reads under cycle_counts_select;                 -- S101
  -- otherwise the answer an id that does not exist gets, before anything              -- S101
  -- is written.                                                                       -- S101
  if not public._cc_caller_reads_count(v_count.organization_id, v_count.warehouse_id,  -- S101
                                       v_count.assigned_to, v_count.id) then           -- S101
    raise exception 'cycle_count_not_found' using errcode = 'P0002';                   -- S101
  end if;                                                                              -- S101
  -- The person assigned must be able to count every line of this count:              -- B93
  -- staff or above (not a disabled account, not an "act as" seat) holding            -- B93
  -- stock:adjust, with write access to every warehouse its lines are in (a           -- B93
  -- line with no warehouse needs a manager), as the line update rule asks            -- B93
  -- of whoever records. Otherwise invalid_assignee, the reason as HINT.              -- B93
  perform public._assert_cycle_count_assignee(v_count.id, p_user_id);                 -- B93
  update public.cycle_counts
    set assigned_to           = p_user_id,
        assignment_claimed_at = now(),
        assignment_claimed_by = v_user,
        assignment_version    = assignment_version + 1
    where id = p_count_id;

  select * into v_count from public.cycle_counts where id = p_count_id;
  return v_count;
end;
$function$;

-- md5(prosrc) 056c537203447f4cbc4fde19761f08e1 -> eca59e710f9c66088a2a71d30b2c9153.
CREATE OR REPLACE FUNCTION public.force_reassign_cycle_count(p_count_id uuid, p_user_id uuid, p_reason text)
 RETURNS cycle_counts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_count public.cycle_counts%rowtype;
  v_user  uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'reassign_reason_required' using errcode = 'P0001';
  end if;

  -- S87: the count is looked up first in the organizations the caller is an
  -- active member of (is_org_member: an accepted membership, not an expired
  -- "act as" seat, of an account that is not disabled). A count outside
  -- them gets the answer an id that does not exist gets, with nothing
  -- locked; the status and permission checks below come after this one.
  if not exists (
    select 1
      from public.cycle_counts c
     where c.id = p_count_id
       and public.is_org_member(c.organization_id)
  ) then
    raise exception 'cycle_count_not_found' using errcode = 'P0002';
  end if;
  select * into v_count from public.cycle_counts where id = p_count_id for update;
  if not found then
    raise exception 'cycle_count_not_found' using errcode = 'P0002';
  end if;
  if not public.has_org_role(v_count.organization_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_count.warehouse_id is not null
     and not public.user_can_access_inventory(v_user, v_count.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_count.status <> 'in_progress' then
    raise exception 'invalid_status_transition' using errcode = 'P0001',
      detail = v_count.status;
  end if;
  if not exists (
    select 1 from public.organization_members
    where organization_id = v_count.organization_id
      and user_id = p_user_id
      and accepted_at is not null
  ) then
    raise exception 'invalid_assignee' using errcode = 'P0001';
  end if;

  -- The count must be one the caller reads under cycle_counts_select;                 -- S101
  -- otherwise the answer an id that does not exist gets, before anything              -- S101
  -- is written.                                                                       -- S101
  if not public._cc_caller_reads_count(v_count.organization_id, v_count.warehouse_id,  -- S101
                                       v_count.assigned_to, v_count.id) then           -- S101
    raise exception 'cycle_count_not_found' using errcode = 'P0002';                   -- S101
  end if;                                                                              -- S101
  -- The person assigned must be able to count every line of this count:              -- B93
  -- staff or above (not a disabled account, not an "act as" seat) holding            -- B93
  -- stock:adjust, with write access to every warehouse its lines are in (a           -- B93
  -- line with no warehouse needs a manager), as the line update rule asks            -- B93
  -- of whoever records. Otherwise invalid_assignee, the reason as HINT.              -- B93
  perform public._assert_cycle_count_assignee(v_count.id, p_user_id);                 -- B93
  update public.cycle_counts
    set assigned_to           = p_user_id,
        assignment_claimed_at = now(),
        assignment_claimed_by = v_user,
        assignment_version    = assignment_version + 1
    where id = p_count_id;

  select * into v_count from public.cycle_counts where id = p_count_id;
  return v_count;
end;
$function$;


-- ═══ 3. What the assignee lists and the start check will read ═════════════
-- The caller is a manager of p_organization_id (the floor
-- assign_cycle_count asks). Scope: a count that exists (p_count_id: its
-- header and every line's warehouse), a count about to start
-- (p_warehouse_ids and p_unwarehoused), or both.
create function public.cycle_count_assignee_block(
  p_organization_id uuid,
  p_user_id uuid,
  p_count_id uuid default null,
  p_warehouse_ids uuid[] default null,
  p_unwarehoused boolean default false)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_count public.cycle_counts%rowtype;
  v_scope record;
  v_whs   uuid[]  := coalesce(p_warehouse_ids, '{}'::uuid[]);
  v_null  boolean := coalesce(p_unwarehoused, false);
begin
  if auth.uid() is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if p_organization_id is null or not public.has_org_role(p_organization_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if exists (select 1 from unnest(v_whs) w(id)
              where w.id is null or not public.warehouse_in_org(w.id, p_organization_id)) then
    raise exception 'invalid_warehouse' using errcode = '22023';
  end if;
  if p_count_id is not null then
    select * into v_count from public.cycle_counts c
     where c.id = p_count_id and c.organization_id = p_organization_id;
    if not found
       or not public._cc_caller_reads_count(v_count.organization_id, v_count.warehouse_id,
                                            v_count.assigned_to, v_count.id) then
      raise exception 'cycle_count_not_found' using errcode = 'P0002';
    end if;
    select * into v_scope from public._cycle_count_scope(p_count_id);
    v_whs  := v_whs || v_scope.o_warehouse_ids;
    v_null := v_null or v_scope.o_unwarehoused;
  end if;
  return public._cycle_count_assignee_block(p_organization_id, p_user_id, v_whs, v_null);
end;
$$;

revoke all on function public.cycle_count_assignee_block(uuid, uuid, uuid, uuid[], boolean) from public, anon;
grant execute on function public.cycle_count_assignee_block(uuid, uuid, uuid, uuid[], boolean) to authenticated, service_role;

create function public.cycle_count_assignee_options(
  p_organization_id uuid,
  p_count_id uuid default null,
  p_warehouse_ids uuid[] default null,
  p_unwarehoused boolean default false)
returns table (user_id uuid, full_name text, email text, role text, blocked text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_count public.cycle_counts%rowtype;
  v_scope record;
  v_whs   uuid[]  := coalesce(p_warehouse_ids, '{}'::uuid[]);
  v_null  boolean := coalesce(p_unwarehoused, false);
begin
  if auth.uid() is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if p_organization_id is null or not public.has_org_role(p_organization_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if exists (select 1 from unnest(v_whs) w(id)
              where w.id is null or not public.warehouse_in_org(w.id, p_organization_id)) then
    raise exception 'invalid_warehouse' using errcode = '22023';
  end if;
  if p_count_id is not null then
    select * into v_count from public.cycle_counts c
     where c.id = p_count_id and c.organization_id = p_organization_id;
    if not found
       or not public._cc_caller_reads_count(v_count.organization_id, v_count.warehouse_id,
                                            v_count.assigned_to, v_count.id) then
      raise exception 'cycle_count_not_found' using errcode = 'P0002';
    end if;
    select * into v_scope from public._cycle_count_scope(p_count_id);
    v_whs  := v_whs || v_scope.o_warehouse_ids;
    v_null := v_null or v_scope.o_unwarehoused;
  end if;
  -- Every accepted member who is a person on the team (an "act as" seat is a
  -- support session's temporary owner row), with the reason or NULL.
  return query
    select m.user_id, up.full_name::text, up.email::text, m.role::text,
           public._cycle_count_assignee_block(p_organization_id, m.user_id, v_whs, v_null)
      from public.organization_members m
      join public.user_profiles up on up.id = m.user_id
     where m.organization_id = p_organization_id
       and m.accepted_at is not null
       and m.impersonation_expires_at is null;
end;
$$;

revoke all on function public.cycle_count_assignee_options(uuid, uuid, uuid[], boolean) from public, anon;
grant execute on function public.cycle_count_assignee_options(uuid, uuid, uuid[], boolean) to authenticated, service_role;


-- ═══ 4. A Data API write of assigned_to follows the same rule ═════════════
-- The count update rule lets a manager change any column of an open count,
-- and the two functions are not the only way to set this one. Only the API
-- roles are policed, as tg_cycle_counts_status_guard does (0368): SECURITY
-- DEFINER bodies (the two functions, which check for themselves, and a
-- member's removal), service_role and postgres pass. A NULL assignee and an
-- unchanged one always pass.
create function public.tg_cycle_counts_assignee_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_block text;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if new.assigned_to is null
     or (tg_op = 'UPDATE' and new.assigned_to is not distinct from old.assigned_to) then
    return new;
  end if;
  v_block := public.cycle_count_assignee_block(
    new.organization_id,
    new.assigned_to,
    case when tg_op = 'UPDATE' then new.id end,
    array_remove(array[new.warehouse_id], null),
    false);
  if v_block is not null then
    raise exception 'invalid_assignee' using errcode = 'P0001', hint = v_block;
  end if;
  return new;
end;
$$;

revoke all on function public.tg_cycle_counts_assignee_guard() from public, anon, authenticated;
grant execute on function public.tg_cycle_counts_assignee_guard() to service_role;

create trigger trg_zz_cycle_counts_zz_assignee_guard
  before insert or update of assigned_to on public.cycle_counts
  for each row execute function public.tg_cycle_counts_assignee_guard();


-- ═══ 5. The local owner and the member borrower ═══════════════════════════
-- Restated from 0509_act_as_expiry_in_member_checks.sql with the lines
-- tagged '-- B112' added; md5(prosrc)
-- 970dbf00d72b73216000a3af1616bf24 -> 95331be6fc9263f01409a23caf1dcdf7.
CREATE OR REPLACE FUNCTION public.tg_maintenance_requests_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_uid      uuid := auth.uid();
  v_manage   boolean;
  v_name     text;
  v_email    text;
  v_resolving  boolean;
  v_cancelling boolean;
  v_archiving  boolean;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.request_number is not null then
      raise exception 'Request numbers are assigned by the database.'
        using errcode = '42501';
    end if;
    if new.status is distinct from 'saved'
       or new.resolved_at is not null or new.resolved_by is not null
       or new.resolved_by_name_snapshot is not null or new.resolution_note is not null
       or new.cancelled_at is not null or new.archived_at is not null
       or new.local_owner_user_id is not null
       or new.outlook_draft_opened_at is not null
       or coalesce(new.outlook_draft_open_count, 0) <> 0
       or new.resolution_email_sent_at is not null or new.draft_reminder_sent_at is not null then
      raise exception 'A new maintenance request starts open and unassigned.'
        using errcode = '42501';
    end if;
    select c.full_name, c.email into v_name, v_email from public.caller_profile_name_email() c;
    new.requester_name_snapshot := coalesce(v_name, v_email, 'Unknown requester');
    new.requester_email_snapshot := v_email;
    -- When it was submitted is the database's to say (the MR-YYYY handle, the
    -- email's "Submitted" line and list order all read it).
    new.created_at := now();
    new.updated_at := now();
    if not (public.charter_in_org(new.charter_id, new.organization_id)
            and public.warehouse_in_org(new.warehouse_id, new.organization_id)
            and public.item_in_org(new.related_item_id, new.organization_id)
            and public.location_in_org(new.related_location_id, new.organization_id)
            and public.order_request_in_org(new.related_order_request_id, new.organization_id)
            and public.rental_in_org(new.related_rental_id, new.organization_id)) then
      raise exception 'A linked record is not part of this organization.'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE ------------------------------------------------------------------
  if new.organization_id is distinct from old.organization_id
     or new.request_number is distinct from old.request_number
     or new.requester_user_id is distinct from old.requester_user_id
     or new.created_at is distinct from old.created_at
     or new.requester_name_snapshot is distinct from old.requester_name_snapshot
     or new.requester_email_snapshot is distinct from old.requester_email_snapshot
     or new.resolution_email_sent_at is distinct from old.resolution_email_sent_at
     or new.draft_reminder_sent_at is distinct from old.draft_reminder_sent_at then
    raise exception 'That part of a maintenance request cannot be changed.'
      using errcode = '42501';
  end if;

  -- Only references this update CHANGES are checked, so a row that predates
  -- the guard can still be resolved, cancelled or archived as it stands.
  if (new.charter_id is distinct from old.charter_id
        and not public.charter_in_org(new.charter_id, new.organization_id))
     or (new.warehouse_id is distinct from old.warehouse_id
        and not public.warehouse_in_org(new.warehouse_id, new.organization_id))
     or (new.related_item_id is distinct from old.related_item_id
        and not public.item_in_org(new.related_item_id, new.organization_id))
     or (new.related_location_id is distinct from old.related_location_id
        and not public.location_in_org(new.related_location_id, new.organization_id))
     or (new.related_order_request_id is distinct from old.related_order_request_id
        and not public.order_request_in_org(new.related_order_request_id, new.organization_id))
     or (new.related_rental_id is distinct from old.related_rental_id
        and not public.rental_in_org(new.related_rental_id, new.organization_id)) then
    raise exception 'A linked record is not part of this organization.'
      using errcode = '42501';
  end if;

  v_manage := public.has_permission(new.organization_id, 'maintenance_requests:manage');

  -- Closed-state stamps are history: set once, never cleared or rewritten.
  if (old.resolved_at is not null
      and (new.resolved_at, new.resolved_by, new.resolved_by_name_snapshot, new.resolution_note)
          is distinct from (old.resolved_at, old.resolved_by, old.resolved_by_name_snapshot, old.resolution_note))
     or (old.cancelled_at is not null and new.cancelled_at is distinct from old.cancelled_at)
     or (old.archived_at is not null and new.archived_at is distinct from old.archived_at) then
    raise exception 'A resolved, cancelled or archived request keeps that record.'
      using errcode = '42501';
  end if;

  v_resolving  := old.resolved_at is null and new.resolved_at is not null;
  v_cancelling := old.cancelled_at is null and new.cancelled_at is not null;
  v_archiving  := old.archived_at is null and new.archived_at is not null;

  if not v_resolving and old.resolved_at is null
     and (new.resolved_by, new.resolved_by_name_snapshot, new.resolution_note)
         is distinct from (old.resolved_by, old.resolved_by_name_snapshot, old.resolution_note) then
    raise exception 'Resolution details are recorded by resolving the request.'
      using errcode = '42501';
  end if;

  if v_resolving then
    if not v_manage then
      raise exception 'Only a maintenance manager can resolve a request.'
        using errcode = '42501';
    end if;
    if old.cancelled_at is not null or old.archived_at is not null or v_cancelling or v_archiving then
      raise exception 'Only an open request can be resolved.'
        using errcode = '42501';
    end if;
    select c.full_name, c.email into v_name, v_email from public.caller_profile_name_email() c;
    new.resolved_at := now();
    new.resolved_by := v_uid;
    new.resolved_by_name_snapshot := left(coalesce(v_name, v_email, 'Unknown'), 200);
  end if;

  if v_cancelling then
    if not (v_manage or coalesce(old.requester_user_id = v_uid, false)) then  -- S47
      raise exception 'Only the requester or a maintenance manager can cancel a request.'
        using errcode = '42501';
    end if;
    if old.resolved_at is not null or old.archived_at is not null or v_resolving or v_archiving then
      raise exception 'Only an open request can be cancelled.'
        using errcode = '42501';
    end if;
    new.cancelled_at := now();
  end if;

  if v_archiving then
    if not v_manage then
      raise exception 'Only a maintenance manager can archive a request.'
        using errcode = '42501';
    end if;
    new.archived_at := now();
  end if;

  if new.local_owner_user_id is distinct from old.local_owner_user_id then
    if not v_manage then
      raise exception 'Only a maintenance manager can assign a local owner.'
        using errcode = '42501';
    end if;
    if new.local_owner_user_id is not null and not exists (
         select 1 from public.organization_members m
          where m.organization_id = new.organization_id
            and m.user_id = new.local_owner_user_id
            and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())  -- seat-expiry
            and not exists (select 1 from public.user_profiles up                                   -- B112
                             where up.id = m.user_id and up.disabled_at is not null)                -- B112
            and m.accepted_at is not null) then
      raise exception 'That user is not an active member of this organization.'
        using errcode = '42501';
    end if;
  end if;

  if new.outlook_draft_opened_at is distinct from old.outlook_draft_opened_at
     and old.outlook_draft_opened_at is not null then
    raise exception 'The first draft-open time is kept.'
      using errcode = '42501';
  end if;
  if new.outlook_draft_open_count is distinct from old.outlook_draft_open_count
     and new.outlook_draft_open_count is distinct from coalesce(old.outlook_draft_open_count, 0) + 1 then
    raise exception 'Draft opens are counted one at a time.'
      using errcode = '42501';
  end if;

  -- Status follows the stamps.
  if new.status is distinct from old.status then
    if not (
         (new.status = 'resolved'     and v_resolving)
      or (new.status = 'cancelled'    and v_cancelling)
      or (new.status = 'archived'     and v_archiving)
      or (new.status = 'draft_opened' and old.status = 'saved')
    ) then
      raise exception 'That status change is not allowed.'
        using errcode = '42501';
    end if;
  elsif v_resolving or v_cancelling or v_archiving then
    raise exception 'That status change is not allowed.'
      using errcode = '42501';
  end if;
  if not (v_manage or coalesce(old.requester_user_id = v_uid, false)) then  -- S47
    raise exception 'Only the requester or a maintenance manager can change a request.'  -- S47
      using errcode = '42501';  -- S47
  end if;  -- S47

  return new;
end;
$function$;

-- md5(prosrc) 64a66c444cd529bc5229f74eab4d7bc6 -> d4f0e577a5b0f7782420fba040060a71.
CREATE OR REPLACE FUNCTION public.create_rental(p_warehouse_id uuid, p_borrower_user_id uuid, p_borrower_name text, p_borrower_email text, p_expected_return_at timestamp with time zone, p_notes text, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid       uuid := auth.uid();
  v_org       uuid;
  v_rental    uuid;
  v_item      record;
  v_reserved  numeric;
  v_available numeric;
begin
  if v_uid is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select w.organization_id into v_org from public.warehouses w where w.id = p_warehouse_id;
  if v_org is null or not public.is_org_member(v_org) then
    raise exception 'warehouse_not_found' using errcode = 'P0002';
  end if;
  if not public.module_enabled(v_org, 'rentals')
     or not public.has_permission(v_org, 'rentals:create')
     or not public.user_can_access_warehouse(v_uid, p_warehouse_id, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_borrower_name is null or btrim(p_borrower_name) = '' then
    raise exception 'borrower_required' using errcode = '22023';
  end if;
  if p_borrower_user_id is not null and not exists (
       select 1 from public.organization_members m
        where m.organization_id = v_org and m.user_id = p_borrower_user_id
          and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())  -- seat-expiry
          and not exists (select 1 from public.user_profiles up                                     -- B112
                           where up.id = m.user_id and up.disabled_at is not null)                  -- B112
          and m.accepted_at is not null) then
    raise exception 'borrower_not_member' using errcode = '22023';
  end if;
  if p_expected_return_at is null or p_expected_return_at < now() - interval '1 hour' then
    raise exception 'Expected return date must be in the future.'
      using errcode = '22023', hint = 'rental_invalid';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'lines_required' using errcode = '22023';
  end if;
  if exists (
       select 1 from jsonb_array_elements(p_lines) e
        where nullif(e.value ->> 'item_id', '') is null
           or jsonb_typeof(e.value -> 'quantity') <> 'number'
           or (e.value ->> 'quantity')::numeric <= 0
           or (e.value ->> 'quantity')::numeric > 10000) then
    raise exception 'lines_invalid' using errcode = '22023';
  end if;

  -- An item outside the caller's read scope is "not found", exactly as the
  -- old user-client read reported it, before its name or stock is read.
  if exists (
       select 1 from jsonb_array_elements(p_lines) e
        where not exists (select 1 from public.inventory_items it
                           where it.id = (e.value ->> 'item_id')::uuid
                             and it.organization_id = v_org
                             and it.deleted_at is null)
           or not public.caller_can_read_item((e.value ->> 'item_id')::uuid)) then
    raise exception 'One or more items were not found.'
      using errcode = 'P0002', hint = 'rental_invalid';
  end if;

  -- Lock the requested items in a fixed order, then check each one. Two
  -- checkouts of the same item now queue here instead of both passing.
  for v_item in
    select it.id, it.name, it.is_rental, it.warehouse_id, it.quantity_on_hand, req.requested
      from (select (e.value ->> 'item_id')::uuid as item_id,
                   sum((e.value ->> 'quantity')::numeric) as requested
              from jsonb_array_elements(p_lines) e
             group by 1) req
      join public.inventory_items it
        on it.id = req.item_id and it.organization_id = v_org
     order by it.id
       for update of it
  loop
    if not v_item.is_rental then
      raise exception 'One or more items are not rental items.'
        using errcode = '22023', hint = 'rental_invalid';
    end if;
    if v_item.warehouse_id is distinct from p_warehouse_id then
      raise exception 'All items must be in the rental warehouse.'
        using errcode = '22023', hint = 'rental_invalid';
    end if;
    v_reserved := coalesce((
      select sum(r.quantity) from public.stock_reservations r
       where r.item_id = v_item.id and r.organization_id = v_org and r.released_at is null), 0);
    v_available := greatest(0, coalesce(v_item.quantity_on_hand, 0) - v_reserved);
    if v_item.requested > v_available then
      raise exception '%: only % available to rent (% on hand, % already reserved) — % requested.',
        coalesce(v_item.name, 'Item'),
        trim_scale(v_available),
        trim_scale(coalesce(v_item.quantity_on_hand, 0)),
        trim_scale(v_reserved),
        trim_scale(v_item.requested)
        using errcode = '22023', hint = 'rental_invalid';
    end if;
  end loop;

  insert into public.rentals (
    organization_id, warehouse_id, borrower_user_id, borrower_name, borrower_email,
    expected_return_at, notes, created_by, status)
  values (
    v_org, p_warehouse_id, p_borrower_user_id, btrim(p_borrower_name), p_borrower_email,
    p_expected_return_at, p_notes, v_uid, 'out')
  returning id into v_rental;

  insert into public.rental_lines (rental_id, item_id, quantity, notes)
  select v_rental, (e.value ->> 'item_id')::uuid, (e.value ->> 'quantity')::numeric,
         nullif(e.value ->> 'notes', '')
    from jsonb_array_elements(p_lines) with ordinality e(value, ord)
   order by e.ord;

  insert into public.stock_reservations (organization_id, item_id, warehouse_id, quantity, rental_id)
  select v_org, (e.value ->> 'item_id')::uuid, p_warehouse_id, (e.value ->> 'quantity')::numeric, v_rental
    from jsonb_array_elements(p_lines) with ordinality e(value, ord)
   order by e.ord;

  return v_rental;
end;
$function$;


-- ═══ 6. Comments, and PostgREST learns the two reads at commit ════════════
comment on function public._member_has_permission(uuid, uuid, text) is
  'has_permission''s answer for a named member of org_id: has_permission''s body (0310) with auth.uid() '
  'replaced by p_user_id and nothing else (pgTAP pins the equality). No API role may execute it; called by '
  '_cycle_count_assignee_block.';
comment on function public._cycle_count_assignee_block(uuid, uuid, uuid[], boolean) is
  'Why a member cannot be assigned a cycle count whose lines are in the given warehouses (NULL when they can), '
  'the first of: not_member (no accepted membership of the organization), act_as (a support "act as" seat, ended '
  'or not), disabled (user_profiles.disabled_at), view_only (below staff), no_stock_adjust (stock:adjust by '
  'has_permission''s precedence), needs_manager (a line with no warehouse and the member is below manager), '
  'no_warehouse_access (a warehouse they cannot write, _subject_can_access_warehouse). It is the count line '
  'update rule asked of every line. No API role may execute it.';
comment on function public._cycle_count_scope(uuid) is
  'A cycle count''s organization, its header warehouse with every line''s warehouse (sorted, distinct), and '
  'whether any line has no warehouse. NULLs for an id that does not exist. No API role may execute it.';
comment on function public._assert_cycle_count_assignee(uuid, uuid) is
  'Raises P0001 invalid_assignee with _cycle_count_assignee_block''s reason as HINT when the member cannot count '
  'every line of the count; P0002 cycle_count_not_found for an id that does not exist. Called by '
  'assign_cycle_count and force_reassign_cycle_count. No API role may execute it.';
comment on function public.cycle_count_assignee_block(uuid, uuid, uuid, uuid[], boolean) is
  'For a manager of p_organization_id (42501 forbidden otherwise): NULL when p_user_id can be assigned the count '
  '(p_count_id: its header and every line''s warehouse; and or instead p_warehouse_ids and p_unwarehoused, for a '
  'count about to start), else the reason, as _cycle_count_assignee_block gives it. P0002 cycle_count_not_found '
  'for a count of another organization or one the caller does not read; 22023 invalid_warehouse for a warehouse '
  'that is not the organization''s. SECURITY DEFINER, gated in its body. EXECUTE to authenticated.';
comment on function public.cycle_count_assignee_options(uuid, uuid, uuid[], boolean) is
  'For a manager of p_organization_id (42501 forbidden otherwise): every accepted member who is not an "act as" '
  'seat, with user id, name, email, role and blocked: NULL when they can be assigned the count (scope as '
  'cycle_count_assignee_block), else the reason. Unordered: page it with an ORDER BY. P0002 and 22023 as '
  'cycle_count_assignee_block. SECURITY DEFINER, gated in its body. EXECUTE to authenticated.';
comment on function public.tg_cycle_counts_assignee_guard() is
  'BEFORE INSERT OR UPDATE OF assigned_to on cycle_counts: a write of the assignee by an API role follows '
  'cycle_count_assignee_block (P0001 invalid_assignee, the reason as HINT). NULL and an unchanged assignee pass; '
  'SECURITY DEFINER bodies, service_role and postgres are not policed. SECURITY INVOKER.';

notify pgrst, 'reload schema';


-- ═══ 7. Post-check ═════════════════════════════════════════════════════════
do $cae_post$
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
   where p.oid in (to_regprocedure('public.assign_cycle_count(uuid,uuid)'),
                   to_regprocedure('public.force_reassign_cycle_count(uuid,uuid,text)'),
                   to_regprocedure('public.tg_maintenance_requests_guard()'),
                   to_regprocedure('public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)'),
                   to_regprocedure('public._member_has_permission(uuid,uuid,text)'),
                   to_regprocedure('public._cycle_count_assignee_block(uuid,uuid,uuid[],boolean)'),
                   to_regprocedure('public._cycle_count_scope(uuid)'),
                   to_regprocedure('public._assert_cycle_count_assignee(uuid,uuid)'),
                   to_regprocedure('public.cycle_count_assignee_block(uuid,uuid,uuid,uuid[],boolean)'),
                   to_regprocedure('public.cycle_count_assignee_options(uuid,uuid,uuid[],boolean)'),
                   to_regprocedure('public.tg_cycle_counts_assignee_guard()'));
  if md5(coalesce(v_txt, '')) is distinct from '810610b38dc827cc9a09f2343333e7ab' then
    raise exception 'cae_post: the functions are not this file''s (%)', coalesce(v_txt, 'none')
      using errcode = '55000', hint = 'cae_post';
  end if;
  if (select count(*) from pg_trigger t
       where t.tgrelid = 'public.cycle_counts'::regclass
         and t.tgname = 'trg_zz_cycle_counts_zz_assignee_guard'
         and t.tgfoid = to_regprocedure('public.tg_cycle_counts_assignee_guard()')
         and t.tgenabled = 'O'
         -- each row, BEFORE, INSERT or UPDATE, of the one column
         and t.tgtype = 23
         and t.tgattr::text = (select a.attnum::text from pg_attribute a
                                where a.attrelid = t.tgrelid and a.attname = 'assigned_to')) <> 1 then
    raise exception 'cae_post: trg_zz_cycle_counts_zz_assignee_guard is not this file''s'
      using errcode = '55000', hint = 'cae_post';
  end if;
end
$cae_post$;
