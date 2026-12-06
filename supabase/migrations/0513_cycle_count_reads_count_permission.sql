-- Cycle count rows are read by members who hold a count permission, and the
-- Exception Center reads its recount facts through one function (docket S93).
--
-- ── THE RULE ───────────────────────────────────────────────────────────────
-- "Counts" = rls_orgs_with_permission('cycle_counts:read') or
-- rls_orgs_with_permission('stock:adjust'): the organizations where the
-- caller holds either count permission (has_permission: owner always, else
-- the member's override, else the role's override, else the role default;
-- an accepted, unexpired seat on an account that is not disabled). Both are
-- sets the planner hashes once per statement (0279), never a call per row.
--   count  0512's rule AND its organization is in "counts"
--   line   0512's rule AND its count's organization is in "counts"
-- Role defaults: owner, admin, manager and staff hold both; a viewer holds
-- neither until granted one (an auditor gets cycle_counts:read). The web's
-- count pages, the count PDF and the phone sync ask the same pair
-- (apps/web/src/server/services/cycle-counts.ts listPage, the count page,
-- api/v1/mobile/snapshot).
--
-- cycle_count_line_progress (SECURITY DEFINER) restates the line rule, so it
-- gains the same term (its parity with the table read is tested for every
-- persona). cycle_counts_page, cycle_count_summary, cycle_count_lines_page
-- and cycle_count_line_rechecks are SECURITY INVOKER and follow the rules.
-- item_verification_summaries (the item page's Physical count card, read by
-- anyone who may read the item) gives every caller what it gave: the card is
-- a designed feature for every item reader (section 5 restates it only to
-- stop asking rls_cc_unheaded_count_ids).
--
-- exception_recount_facts(p_org uuid, p_exception_ids uuid[]) is new,
-- gated as item_verification_summaries is (a signed-in, accepted, enabled
-- member of p_org; only p_org's rows): for each exception of p_org the
-- caller may see (_exc_occurrence_visible, the rule
-- exception_occurrences_select states as sets, 0370), the counts it names
-- (its open recount, the counts its timeline names, the count that confirmed
-- it) with their number, status and completed time; for its open recount and
-- its closed recounts, the line of the exception's own item (counted, on
-- record, whether it re-checks the item, 0372); for an open recount, the
-- lines counted of the lines the caller's warehouses hold (what the progress
-- shows today). Never another item's line, never another count. At most 500
-- ids (22023 too_many_exceptions); no signed-in user, or not a member of
-- p_org: no rows. Its gate states _exc_occurrence_visible term by term in a
-- form computed once per call (the manager role asked once, the item and
-- holding terms as the set helpers), and an open recount's progress is
-- computed once per count however many exceptions name it: 500 exceptions
-- on one 20,000-line count answer in one pass over that count's lines.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: the policy texts on both tables, the bodies this file
--      builds on or restates (0498's three assignment functions included),
--      their owners and security modes are the ones it was proven against (as
--      0512 left them); the two new names are free.
--   1. One lock prelude.
--   2. exception_recount_facts created: STABLE SECURITY DEFINER, search_path
--      '', owner postgres, EXECUTE revoked from PUBLIC and anon, granted to
--      authenticated and service_role.
--   3. cycle_count_line_progress restated (same signature, result, STABLE,
--      SECURITY DEFINER, search_path public, owner and grants).
--   4. cycle_counts_select and cycle_count_lines_select recreated: 0512's
--      bodies with the permission term added.
--   5. The functions that hand back a count's id or row follow the count read
--      rule (cycle_counts_select): _cc_caller_reads_count is new (that rule for
--      one count; STABLE SECURITY DEFINER, search_path public, owner postgres,
--      no EXECUTE for PUBLIC, anon, authenticated or service_role);
--      rls_cc_unheaded_count_ids gains the count permission term, so it names
--      only counts the caller reads; item_verification_summaries asks the
--      line in hand instead of that helper (the same answer for every caller,
--      viewers included); assign_cycle_count and force_reassign_cycle_count
--      answer P0002 cycle_count_not_found, after every check they had and
--      before the update, to a caller who does not read the count;
--      release_cycle_count's release stands and its row goes back only to a
--      caller who reads the count after it (otherwise null). The three are
--      0498's bodies with lines tagged '-- S101' added.
--   6. The catalog comments that described the old rules are rewritten:
--      item_verification_summaries (the card asks no count permission, by
--      design), cycle_counts_page, cycle_count_summary, cycle_count_lines_page,
--      rls_all_warehouses_org_ids and release_cycle_count (its null row).
--   7. notify pgrst, 'reload schema' (PostgREST learns the new function at
--      commit).
-- Applied as one transaction (the CLI runs each migration file as one). No
-- row is written, changed or removed; no table, column, view or sequence is
-- created, dropped or changed. Tier A.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- DROP POLICY and CREATE POLICY take ACCESS EXCLUSIVE on their table and,
-- through supautils, on every table supautils.policy_grants lists for this
-- role. The SQL functions, the line rule and the assignment functions' row
-- type read cycle_counts, cycle_count_lines and inventory_items when created
-- (ACCESS SHARE). One
-- prelude takes all of them at once, NOWAIT, retrying up to 40 times 50-150
-- ms apart holding nothing between attempts (0390, 0420, 0512); after it no
-- statement takes a new table lock. From the prelude to commit
-- (milliseconds), count reads and writes, sign-ins, token refreshes and
-- storage reads wait. lock_timeout 900ms bounds anything unforeseen
-- (scripts/db-concurrency/0513_migration_lock_footprint.sh).
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint cc_perm_preflight (drift or a second run:
-- nothing applied) or 55P03 (busy after 40 attempts: nothing applied, run it
-- again). Never 40001 or 40P01. Reads answer fewer rows and never raise.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration: recreate cycle_counts_select and
-- cycle_count_lines_select from 0512_cycle_count_warehouse_scope.sql,
-- restate cycle_count_line_progress, rls_cc_unheaded_count_ids and
-- item_verification_summaries from the same file and the three assignment
-- functions from 0498_cycle_count_assignment_member_lookup.sql, put back the
-- comments of cycle_counts_page and rls_all_warehouses_org_ids (0512) and of
-- cycle_count_summary and cycle_count_lines_page (0226), and drop
-- _cc_caller_reads_count and exception_recount_facts (the web reads the
-- recount facts directly when the function is missing). The migration stays recorded as applied, and the
-- digest pin test (digest_reader_policies) then fails until the digest's
-- copy of the rules is reverted with it.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_s93$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.want, v.want_alt, v.definer, p.oid as poid, md5(p.prosrc) as got, p.prosecdef,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.cycle_count_line_progress(uuid,uuid[])',            '351b3ca33d573ff628430a8cd180be16',      null::text, true),
        ('public.rls_orgs_with_permission(text)',                    'c346a5c3447b75be554030c0e505a497',      null, true),
        ('public.has_permission(uuid,text)',                         'cc0accdad7e2fdf4f88aa82aa887e85f',       null, true),
        ('public.rls_member_org_ids()',                              '68860888450deeef2bbf628712c5b971', null, true),
        ('public.rls_manager_org_ids()',                             '7414b7d514144687e01ec6b41cb407dd', null, true),
        ('public.rls_all_warehouses_org_ids()',                      'e8bc60dd3c17cb4b039fdd6f280b9447',         null, true),
        ('public.rls_cc_unheaded_count_ids()',                       '56b7a792996568124e836d63c5b0d0a0',      null, true),
        -- 0310's body, or docket S47's (the same body with one expiry term).
        ('public.my_warehouse_ids()',                                '7129bb768bce52a1ec1271be95afdffc',
                                                                     'eacc28d3bd2d1ebd09242f61b8a094ad', true),
        ('public._exc_occurrence_visible(uuid,uuid,uuid)',           '62662f8300373203ad06b7a64d147c0c',        null, true),
        -- its item term, stated inline by exception_recount_facts
        ('public.caller_can_read_item(uuid)',                        '80523d2cc0fafe7fc6b3599903d7f014',       null, true),
        ('public.cycle_count_line_rechecks(public.cycle_count_lines)', 'd9b450a79b8b516c891fa79db1a021e7',    null, false),
        ('public.rls_inv_read_full_warehouse_ids()',                 '740c1d4753a3a67b8f8cae850c4c6a0e',       null, true),
        ('public.rls_inv_read_assigned_warehouse_ids()',             'b4f82ab8aa1d63be4da042966c205014',   null, true),
        ('public.rls_inv_read_warehouse_charter_ids()',              '673be48e784a59e56785391b9ec1fd5f',    null, true),
        ('public.rls_cat_unrestricted_org_ids()',                    '21ed57ccaa86b958fccbb08a621baf97',        null, true),
        ('public.rls_cat_allowed_category_ids()',                    'c907f373f976df4586d340e9dbac6308',    null, true),
        -- restated in section 5 (S101): 0512's body, and 0498's three bodies
        ('public.item_verification_summaries(uuid,uuid[])',          'b9a012cc1c4eb5e2667fff8f40922c0b',    null, true),
        ('public.assign_cycle_count(uuid,uuid)',                     'eef39c210b77433fb1630dd5a8ee7674',    null, true),
        ('public.force_reassign_cycle_count(uuid,uuid,text)',        '05bab946f50f1e7e90dbcd023cc3b6a2',    null, true),
        ('public.release_cycle_count(uuid,text)',                    'bbbb2ddd68a6076be0dbd754d7ad38b8',    null, true)
      ) v(sig, want, want_alt, definer)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif (r.got <> r.want and r.got is distinct from r.want_alt) or r.owner <> 'postgres'
          or r.prosecdef <> r.definer then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s);', r.sig, r.got, r.prosecdef, r.owner);
    end if;
  end loop;

  -- Policy texts print with the session's search_path; compare them under a
  -- fixed one, inside a block whose effects are undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select coalesce(v.tbl, g.tbl) as tbl, coalesce(v.pol, g.pol) as pol, v.want, g.got
        from (values
          ('public.cycle_counts',          'cycle_counts_select',           '926f1c972a2d8b733f61c47182028480'),
          ('public.cycle_counts',          'cycle_counts_insert',           'a06c0c759a2235e7aafe46d5e0be4f57'),
          ('public.cycle_counts',          'cycle_counts_update',           '4680800e8ae02cb9310346b37e9c1ef3'),
          ('public.cycle_count_lines',     'cycle_count_lines_select',      'bf814de36bcaf045b7136f4925e85a72'),
          ('public.cycle_count_lines',     'cycle_count_lines_insert',      'a8e50cfddc3f3bf6008b3c283f80d680'),
          ('public.cycle_count_lines',     'cycle_count_lines_update',      'f14d02d1d22e696b247141921025fe84'),
          ('public.cycle_count_lines',     'cycle_count_lines_delete',      'e16b06816c71f498a1657a2987c916c1'),
          -- restated inside the two functions below
          ('public.inventory_items',       'inventory_items_select',        '50f899e6c521707f652fa4c90c2886e1'),
          -- the rule _exc_occurrence_visible states row by row
          ('public.exception_occurrences', 'exception_occurrences_select',  '13762dab256fc22d5ec985d3eaab36f0')
        ) v(tbl, pol, want)
        full join (
          select n.nspname || '.' || c.relname as tbl, pol.polname as pol,
                 md5(pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                     || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                           from unnest(pol.polroles) x)
                     || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '')
                     || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')) as got
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
            join pg_namespace n on n.oid = c.relnamespace
           where c.oid in ('public.cycle_counts'::regclass, 'public.cycle_count_lines'::regclass)
              or (c.oid = 'public.inventory_items'::regclass and pol.polname = 'inventory_items_select')
              or (c.oid = 'public.exception_occurrences'::regclass and pol.polname = 'exception_occurrences_select')
        ) g on g.tbl = v.tbl and g.pol = v.pol
    loop
      if r.want is null then
        v_bad := v_bad || format(' unexpected policy %s on %s;', r.pol, r.tbl);
      elsif r.got is distinct from r.want then
        v_bad := v_bad || format(' policy %s on %s drifted (%s);', r.pol, r.tbl, coalesce(r.got, 'missing'));
      end if;
    end loop;
    raise exception using errcode = 'XXS93', message = 'undo';
  exception when sqlstate 'XXS93' then
    null;
  end;

  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
               and p.proname = 'exception_recount_facts') then
    v_bad := v_bad || ' exception_recount_facts already exists;';
  end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
               and p.proname = '_cc_caller_reads_count') then
    v_bad := v_bad || ' _cc_caller_reads_count already exists;';
  end if;

  if v_bad <> '' then
    raise exception 'cc_perm_preflight:%', v_bad using errcode = '55000', hint = 'cc_perm_preflight';
  end if;
end
$pre_s93$;

-- ═══ 1. The lock prelude ═══════════════════════════════════════════════════
do $lock_s93$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.cycle_counts, public.cycle_count_lines in access exclusive mode nowait;
      lock table only public.inventory_items in access share mode nowait;
      if v_grants is not null then
        for v_name in
          select jsonb_array_elements_text(coalesce(v_grants::jsonb -> current_user::text, '[]'::jsonb))
        loop
          v_rel := to_regclass(v_name);
          if v_rel is not null then
            execute format('lock table only %s in access exclusive mode nowait', v_rel);
          end if;
        end loop;
      end if;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_s93$;

-- ═══ 2. exception_recount_facts ════════════════════════════════════════════
create function public.exception_recount_facts(p_org uuid, p_exception_ids uuid[])
returns table (
  exception_id      uuid,
  cycle_count_id    uuid,
  is_active_recount boolean,
  is_closed_recount boolean,
  count_number      bigint,
  status            text,
  completed_at      timestamptz,
  line_total        bigint,
  line_counted      bigint,
  line_found        boolean,
  counted_quantity  numeric,
  expected_quantity numeric,
  rechecks          boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_manager boolean;
begin
  -- Gate 1: a signed-in caller, arguments present, at most 500 ids.
  if auth.uid() is null or p_org is null or p_exception_ids is null then
    return;
  end if;
  if cardinality(p_exception_ids) > 500 then
    raise exception 'too_many_exceptions' using errcode = '22023', hint = 'too_many_exceptions';
  end if;
  -- Gate 2: an accepted, enabled member of the organization asked about.
  if not public.is_org_member(p_org) then
    return;
  end if;
  -- The same for every exception of p_org: asked once.
  v_manager := public.has_org_role(p_org, 'manager');

  return query
  with occ as materialized (
    -- Gate 3, per exception: of p_org, and the caller may see it:
    -- _exc_occurrence_visible(o.organization_id, o.item_id, o.location_id)
    -- (0370), term by term, each in a form computed once per call:
    --   is_org_member(p_org)            Gate 2 (o.organization_id = p_org)
    --   caller_can_read_item(o.item_id)  its body (0361): a signed-in caller
    --                                    (Gate 1) and the item under the five
    --                                    set helpers
    --   has_org_role(p_org, 'manager')   v_manager
    --   the holding's location           its body
    select o.id, o.organization_id, o.item_id, o.recount_cycle_count_id, o.confirmed_cycle_count_id
      from public.exception_occurrences o
     where o.id = any (p_exception_ids)
       and o.organization_id = p_org
       and exists (
         select 1
           from public.inventory_items it
          where it.id = o.item_id
            and (it.warehouse_id in (select public.rls_inv_read_full_warehouse_ids())
                 or (it.charter_id is null
                     and it.warehouse_id in (select public.rls_inv_read_assigned_warehouse_ids()))
                 or (it.warehouse_id, it.charter_id) in
                    (select r.warehouse_id, r.charter_id from public.rls_inv_read_warehouse_charter_ids() r))
            and (it.organization_id in (select public.rls_cat_unrestricted_org_ids())
                 or (it.organization_id, it.category_id) in
                    (select c.organization_id, c.category_id from public.rls_cat_allowed_category_ids() c))
       )
       and (o.location_id is null
            or v_manager
            or exists (
                 select 1
                   from public.locations l
                  where l.id = o.location_id
                    and (l.warehouse_id is null
                         or l.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw))))
  ),
  named as (
    -- The counts the exception names: its open recount, the count that
    -- confirmed it, and every count its timeline names.
    select n.exception_id, n.cycle_count_id, bool_or(n.active) as active, bool_or(n.closed) as closed
      from (
        select x.id as exception_id, x.recount_cycle_count_id as cycle_count_id, true as active, false as closed
          from occ x
         where x.recount_cycle_count_id is not null
        union all
        select x.id, x.confirmed_cycle_count_id, false, false
          from occ x
         where x.confirmed_cycle_count_id is not null
        union all
        select x.id, e.cycle_count_id, false, e.kind = 'recount_closed'
          from occ x
          join public.exception_occurrence_events e
            on e.occurrence_id = x.id
           and e.organization_id = x.organization_id
         where e.cycle_count_id is not null
      ) n
     group by n.exception_id, n.cycle_count_id
  ),
  prog as (
    -- An open recount's progress, once per count however many exceptions
    -- name it: the lines the caller's warehouses hold whose item they may
    -- read (a manager: every line), as 0452's line rule reads them; 0 of 0
    -- when none.
    select pc.id as cycle_count_id,
           count(pl.id)::bigint as line_total,
           count(pl.id) filter (where pl.counted_quantity is not null)::bigint as line_counted
      from (select distinct d.cycle_count_id from named d where d.active or d.closed) dc
      join public.cycle_counts pc
        on pc.id = dc.cycle_count_id
       and pc.organization_id = p_org
       and pc.status::text = 'in_progress'
      left join public.cycle_count_lines pl
        on pl.cycle_count_id = pc.id
       and (
         pc.organization_id in (select public.rls_manager_org_ids())
         or (
           pl.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
           and exists (
             select 1 from public.inventory_items i
              where i.id = pl.item_id
                and (
                  i.warehouse_id in (select public.rls_inv_read_full_warehouse_ids())
                  or (i.charter_id is null
                      and i.warehouse_id in (select public.rls_inv_read_assigned_warehouse_ids()))
                  or (i.warehouse_id, i.charter_id) in (select * from public.rls_inv_read_warehouse_charter_ids())
                )
                and (
                  i.organization_id in (select public.rls_cat_unrestricted_org_ids())
                  or (i.organization_id, i.category_id) in (select * from public.rls_cat_allowed_category_ids())
                )
           )
         )
       )
     group by pc.id
  )
  select nm.exception_id,
         c.id,
         nm.active,
         nm.closed,
         c.count_number::bigint,
         c.status::text,
         c.completed_at,
         pr.line_total,
         pr.line_counted,
         case when wl.with_line then l.id is not null end,
         case when wl.with_line then l.counted_quantity::numeric end,
         case when wl.with_line then l.expected_quantity::numeric end,
         case when wl.with_line and l.id is not null then public.cycle_count_line_rechecks(l) end
    from named nm
    join occ x on x.id = nm.exception_id
    join public.cycle_counts c
      on c.id = nm.cycle_count_id
     and c.organization_id = x.organization_id
    -- The item's line, for a recount that is open or posted (what the
    -- outcome words read).
    cross join lateral (
      select (nm.active or nm.closed) and c.status::text in ('in_progress', 'completed') as with_line
    ) wl
    left join public.cycle_count_lines l
      on wl.with_line
     and l.cycle_count_id = c.id
     and l.item_id = x.item_id
    -- An open recount's progress (prog, once per count).
    left join prog pr
      on pr.cycle_count_id = c.id
     and (nm.active or nm.closed)
     and c.status::text = 'in_progress'
   order by nm.exception_id, c.id;
end;
$$;

alter function public.exception_recount_facts(uuid, uuid[]) owner to postgres;
revoke all on function public.exception_recount_facts(uuid, uuid[]) from public, anon;
grant execute on function public.exception_recount_facts(uuid, uuid[]) to authenticated, service_role;

comment on function public.exception_recount_facts(uuid, uuid[]) is
  'S93. The recount facts the Exception Center shows, for up to 500 exceptions of p_org the caller may see '
  '(is_org_member(p_org), then _exc_occurrence_visible, 0370, stated as sets): per count the exception names (its open recount, the counts its timeline '
  'names, the count that confirmed it) the number, status and completed time; for its open and closed recounts, '
  'the line of the exception''s own item (counted, on record, cycle_count_line_rechecks); for an open recount, the '
  'lines counted of the lines in the caller''s warehouses (every line for a manager), once per count. Never another item''s line, '
  'never another count. No signed-in user: no rows; over 500 ids: 22023 too_many_exceptions. STABLE SECURITY '
  'DEFINER, search_path empty; EXECUTE to authenticated and service_role.';

-- ═══ 3. Line progress (0358, 0512) counts lines only for count readers ═══
create or replace function public.cycle_count_line_progress(
  p_organization_id uuid,
  p_count_ids       uuid[]
)
returns table (cycle_count_id uuid, line_total bigint, line_counted bigint)
language sql
stable
security definer
set search_path = public
as $$
  select
    l.cycle_count_id,
    count(*)::bigint as line_total,
    count(*) filter (where l.counted_quantity is not null)::bigint as line_counted
  from public.cycle_counts c
  join public.cycle_count_lines l on l.cycle_count_id = c.id
  where public.is_org_member(p_organization_id)
    and cardinality(p_count_ids) <= 100
    and c.organization_id = p_organization_id
    and c.id = any(p_count_ids)
    -- S93: only for a caller who holds a count permission there.
    and (
      p_organization_id in (select public.rls_orgs_with_permission('cycle_counts:read'))
      or p_organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    )
    -- S48: only the lines the caller may read. Restates
    -- cycle_count_lines_select (a manager reads every line; anyone else a
    -- line in one of their warehouses whose item inventory_items_select lets
    -- them read) and the non-manager arms of cycle_counts_select.
    and (
      p_organization_id in (select public.rls_manager_org_ids())
      or (
        l.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
        and (
          p_organization_id in (select public.rls_all_warehouses_org_ids())
          or c.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
          or (c.warehouse_id is null
              and (c.assigned_to = auth.uid()
                   or c.id in (select public.rls_cc_unheaded_count_ids())))
        )
        and exists (
          select 1 from public.inventory_items i
           where i.id = l.item_id
             and (
               i.warehouse_id in (select public.rls_inv_read_full_warehouse_ids())
               or (i.charter_id is null
                   and i.warehouse_id in (select public.rls_inv_read_assigned_warehouse_ids()))
               or (i.warehouse_id, i.charter_id) in (select * from public.rls_inv_read_warehouse_charter_ids())
             )
             and (
               i.organization_id in (select public.rls_cat_unrestricted_org_ids())
               or (i.organization_id, i.category_id) in (select * from public.rls_cat_allowed_category_ids())
             )
        )
      )
    )
  group by l.cycle_count_id
$$;

comment on function public.cycle_count_line_progress(uuid, uuid[]) is
  'Line totals and counted lines for up to 100 cycle counts of one org, for the history list. SECURITY DEFINER only '
  'to skip per-line RLS; gated in the body on is_org_member(p_organization_id), restricted to that org''s counts, '
  'since S93 answered only to a caller holding cycle_counts:read or stock:adjust there, and since S48 counting only '
  'the lines the caller may read: it restates cycle_count_lines_select, the non-manager arms of cycle_counts_select '
  'and inventory_items_select (0229). The parity is tested; change it with any of those policies. authenticated may '
  'execute.';

-- ═══ 4. The two read rules ════════════════════════════════════════════════
-- 0512's bodies, each with the count permission term.
drop policy if exists cycle_counts_select on public.cycle_counts;
create policy cycle_counts_select on public.cycle_counts
  for select to authenticated
  using (
    cycle_counts.organization_id in (select public.rls_member_org_ids())
    and (
      cycle_counts.organization_id in (select public.rls_orgs_with_permission('cycle_counts:read'))
      or cycle_counts.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    )
    and (
      cycle_counts.organization_id in (select public.rls_all_warehouses_org_ids())
      or cycle_counts.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
      or (cycle_counts.warehouse_id is null
          and (cycle_counts.assigned_to = (select auth.uid())
               or cycle_counts.id in (select public.rls_cc_unheaded_count_ids())))
    )
  );

-- The count is read under cycle_counts_select (nested RLS), and the item
-- under inventory_items_select, as stock_movements_select reads it (0321).
drop policy if exists cycle_count_lines_select on public.cycle_count_lines;
create policy cycle_count_lines_select on public.cycle_count_lines
  for select to authenticated
  using (
    exists (
      select 1 from public.cycle_counts cc
       where cc.id = cycle_count_lines.cycle_count_id
         and (
           cc.organization_id in (select public.rls_orgs_with_permission('cycle_counts:read'))
           or cc.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
         )
         and (
           cc.organization_id in (select public.rls_manager_org_ids())
           or (
             cycle_count_lines.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
             and exists (
               select 1 from public.inventory_items i
                where i.id = cycle_count_lines.item_id
             )
           )
         )
    )
  );

-- ═══ 5. Count ids and rows handed back by functions (S101) ═══════════════════
-- One rule, the count read rule above, for every function that hands back a
-- count's id or row: _cc_caller_reads_count states cycle_counts_select for
-- one count (parity tested for every persona); it has no EXECUTE for an API
-- role, so it is no oracle.
create function public._cc_caller_reads_count(
  p_org          uuid,
  p_warehouse_id uuid,
  p_assigned_to  uuid,
  p_count_id     uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    auth.uid() is not null
    and p_org in (select public.rls_member_org_ids())
    and (
      p_org in (select public.rls_orgs_with_permission('cycle_counts:read'))
      or p_org in (select public.rls_orgs_with_permission('stock:adjust'))
    )
    and (
      p_org in (select public.rls_all_warehouses_org_ids())
      or p_warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
      or (p_warehouse_id is null
          and (p_assigned_to = auth.uid()
               or p_count_id in (select public.rls_cc_unheaded_count_ids())))
    ),
    false);
$$;

alter function public._cc_caller_reads_count(uuid, uuid, uuid, uuid) owner to postgres;
revoke all on function public._cc_caller_reads_count(uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

comment on function public._cc_caller_reads_count(uuid, uuid, uuid, uuid) is
  'S101. True when the caller reads the cycle count (organization, header warehouse, assignee, id) under '
  'cycle_counts_select: a member holding cycle_counts:read or stock:adjust there, and every warehouse, the '
  'header warehouse among theirs, or no header warehouse and assigned to them or with a line in one of their '
  'warehouses. Never null. For assign_cycle_count, force_reassign_cycle_count and release_cycle_count only; '
  'no EXECUTE for an API role.';

-- The ids of counts with no header warehouse that have a line in one of the
-- caller's warehouses, now only in organizations where the caller holds a
-- count permission: every id it names is a count the caller reads.
create or replace function public.rls_cc_unheaded_count_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select c.id
  from public.cycle_counts c
  where auth.uid() is not null
    and c.organization_id in (select public.rls_member_org_ids())
    and (
      c.organization_id in (select public.rls_orgs_with_permission('cycle_counts:read'))
      or c.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    )
    and c.warehouse_id is null
    and exists (
      select 1 from public.cycle_count_lines l
       where l.cycle_count_id = c.id
         and l.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
    );
$$;

comment on function public.rls_cc_unheaded_count_ids() is
  'S48, S101. Ids of the caller''s organizations'' cycle counts with no header warehouse that have a line in one '
  'of the caller''s warehouses (my_warehouse_ids), in organizations where the caller holds cycle_counts:read or '
  'stock:adjust: only counts the caller reads. For cycle_counts_select, cycle_count_line_progress and '
  '_cc_caller_reads_count; a set, hashed once per statement. SECURITY DEFINER so the count rule can ask about '
  'lines without recursing into the line rule.';

-- The item page's Physical count card (0512's body) no longer asks
-- rls_cc_unheaded_count_ids: it asks the same thing of the line in hand, so a
-- viewer's card is what it was (the card is for every item reader).
create or replace function public.item_verification_summaries(
  p_org      uuid,
  p_item_ids uuid[]
)
returns table (
  item_id                   uuid,
  item_status               text,
  item_is_rental            boolean,
  item_is_bundle            boolean,
  item_deleted              boolean,
  item_countable            boolean,
  quantity_on_hand          numeric,
  cycle_count_id            uuid,
  count_number              bigint,
  scope                     text,
  completed_at              timestamptz,
  completed_by              uuid,
  counted_by                uuid,
  counted_at                timestamptz,
  captured_at               timestamptz,
  baseline_at               timestamptz,
  expected_quantity         numeric,
  expected_at_start         numeric,
  counted_quantity          numeric,
  counted_location_id       uuid,
  counted_location_name     text,
  counted_location_kind     text,
  counted_location_type     text,
  counted_location_archived boolean,
  ai_assisted               boolean,
  movements_since           integer,
  outside_ledger_since      integer,
  open_count_id             uuid,
  open_count_number         bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  -- Gate 1: a signed-in caller, arguments present.
  if auth.uid() is null or p_org is null or p_item_ids is null then
    return;
  end if;
  if cardinality(p_item_ids) > 500 then
    raise exception 'too_many_items' using errcode = '22023', hint = 'too_many_items';
  end if;
  -- Gate 2: an accepted, enabled member of the org asked about.
  if not public.is_org_member(p_org) then
    return;
  end if;

  return query
  with readable as (
    -- Gate 3, per item: in p_org and readable by the caller (warehouse,
    -- charter and category scope: the inventory_items_select predicate).
    select i.id,
           i.status,
           i.is_rental,
           i.is_bundle,
           i.deleted_at,
           i.quantity_on_hand
      from public.inventory_items i
     where i.id = any (p_item_ids)
       and i.organization_id = p_org
       and public.caller_can_read_item(i.id)
  ),
  latest as materialized (
    select l.*
      from public._latest_count_lines(p_org, array(select r.id from readable r)) l
  )
  select r.id,
         r.status,
         r.is_rental,
         r.is_bundle,
         r.deleted_at is not null,
         -- start_cycle_count's own predicate (0369, D8).
         (r.deleted_at is null and r.status = 'active' and not r.is_rental and not r.is_bundle),
         r.quantity_on_hand,
         lc.cycle_count_id,
         lc.count_number,
         lc.scope,
         lc.completed_at,
         lc.completed_by,
         lc.counted_by,
         lc.counted_at,
         lc.captured_at,
         lc.baseline_at,
         lc.expected_quantity,
         lc.expected_at_start,
         lc.counted_quantity,
         lc.counted_location_id,
         lc.counted_location_name,
         loc.kind,
         loc.type,
         case when lc.counted_location_id is null or loc.id is null then null
              else loc.deleted_at is not null end,
         lc.ai_assisted,
         mv.movements,
         mv.outside,
         oc.id,
         oc.count_number
    from readable r
    -- S48: the last count only when its line is one the caller may read. A
    -- count with no warehouse is one of mine when it has a line in one of my
    -- warehouses: this line, which the same term already asks (S101).
    left join latest lc
      on lc.item_id = r.id
     and exists (
       select 1
         from public.cycle_count_lines cl
         join public.cycle_counts cc on cc.id = cl.cycle_count_id
        where cl.cycle_count_id = lc.cycle_count_id
          and cl.item_id = lc.item_id
          and cc.organization_id in (select public.rls_member_org_ids())
          and (cc.organization_id in (select public.rls_manager_org_ids())
               or (cl.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
                   and (cc.organization_id in (select public.rls_all_warehouses_org_ids())
                        or cc.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
                        or (cc.warehouse_id is null
                            and (cc.assigned_to = (select auth.uid())
                                 or cl.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw))))))
     )
    left join public.locations loc
      on loc.id = lc.counted_location_id
     and loc.organization_id = p_org
    -- Movements after the moment the count is true for. Null (not 0) when the
    -- item was never counted, or its line has no moment at all: "unknown" is
    -- never shown as "none".
    left join lateral (
      select count(*) filter (
               where m.via_ledger
                 -- the count's own correction is not a movement "since" it;
                 -- IS DISTINCT FROM so a row with no reference is counted
                 and (m.reference_type is distinct from 'cycle_count'
                      or m.reference_id is distinct from lc.cycle_count_id))::integer as movements,
             count(*) filter (where not m.via_ledger)::integer as outside
        from public.stock_movements m
       where m.item_id = r.id
         and m.organization_id = p_org
         and m.created_at > coalesce(lc.baseline_at, lc.counted_at)
    ) mv
      on lc.cycle_count_id is not null
     and coalesce(lc.baseline_at, lc.counted_at) is not null
    -- The newest in-progress count holding the item, among the lines the
    -- caller may read (S48).
    left join lateral (
      select c.id, c.count_number
        from public.cycle_count_lines l
        join public.cycle_counts c
          on c.id = l.cycle_count_id
       where l.item_id = r.id
         and c.organization_id = p_org
         and c.status = 'in_progress'
         and c.organization_id in (select public.rls_member_org_ids())
         and (c.organization_id in (select public.rls_manager_org_ids())
              or (l.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
                  and (c.organization_id in (select public.rls_all_warehouses_org_ids())
                       or c.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw)
                       or (c.warehouse_id is null
                           and (c.assigned_to = (select auth.uid())
                                or l.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw))))))
       order by c.started_at desc, c.id desc
       limit 1
    ) oc on true
   order by r.id;
end;
$$;

-- assign_cycle_count, force_reassign_cycle_count (0498): refused as
-- cycle_count_not_found, after every check they had and before the update,
-- for a caller who does not read the count. release_cycle_count (0498): the
-- release stands; no row back to a caller who does not read the count after
-- it. Each is the 0498 body with lines tagged '-- S101' added; taking them
-- out gives the 0498 body exactly. Owner, grants and comments are kept.
create or replace function public.assign_cycle_count(p_count_id uuid, p_user_id uuid)
 returns cycle_counts
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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

create or replace function public.force_reassign_cycle_count(p_count_id uuid, p_user_id uuid, p_reason text)
 returns cycle_counts
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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

create or replace function public.release_cycle_count(p_count_id uuid, p_reason text)
 returns cycle_counts
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_count public.cycle_counts%rowtype;
  v_user  uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'release_reason_required' using errcode = 'P0001';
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
  if v_count.status <> 'in_progress' then
    raise exception 'invalid_status_transition' using errcode = 'P0001',
      detail = v_count.status;
  end if;
  -- S42: a count nobody is assigned to is nobody's own. The check below
  -- compares assigned_to with the caller, which is NULL for such a count,
  -- and an IF treats NULL as false, so that check refused no one: any
  -- signed-in caller, of any organization, who knew the count's id could
  -- release it and read the whole row back past row level security. Only a
  -- manager of the count's organization releases an unassigned count, the
  -- rule release_picking has for an order with no picker. Decided on the
  -- row locked above, so someone whose count a manager released a moment
  -- earlier is refused too.
  if v_count.assigned_to is null
     and not public.has_org_role(v_count.organization_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- S42: the assignee's release is for someone who may still count in the
  -- count's organization: has_permission 'stock:adjust', which the app asks
  -- before every release (CycleCountsService.release) and the line update
  -- policy asks before every count. It is false without an accepted
  -- membership that has not expired, of an account that is not disabled,
  -- and when stock:adjust is revoked or never held (a viewer). Without it,
  -- a member removed from the organization (removal keeps the account and
  -- the assignment), a disabled account (its access token outlives the
  -- disable), an expired "act as" seat, a viewer and a member whose
  -- stock:adjust was revoked could each release a count still assigned to
  -- them by calling this function. A manager without stock:adjust still
  -- releases as a manager (below).
  if v_count.assigned_to = v_user
     and not public.has_permission(v_count.organization_id, 'stock:adjust')
     and not public.has_org_role(v_count.organization_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Self-release (I am the assignee) OR a manager+ releasing anyone's.
  if not (
    v_count.assigned_to = v_user
    or public.has_org_role(v_count.organization_id, 'manager')
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Counted lines are preserved (owner decision) — only the assignment clears.
  update public.cycle_counts
    set assigned_to           = null,
        assignment_claimed_at = null,
        assignment_claimed_by = null,
        assignment_version    = assignment_version + 1
    where id = p_count_id;

  select * into v_count from public.cycle_counts where id = p_count_id;
  -- The release stands; the row goes back only to a caller who reads the              -- S101
  -- count after it under cycle_counts_select.                                         -- S101
  if not public._cc_caller_reads_count(v_count.organization_id, v_count.warehouse_id,  -- S101
                                       v_count.assigned_to, v_count.id) then           -- S101
    return null;                                                                       -- S101
  end if;                                                                              -- S101
  return v_count;
end;
$function$;

-- ═══ 6. Catalog comments that 0512 or older left describing the old rules ═══
-- Text only: no body, grant or rule changes here.
comment on function public.item_verification_summaries(uuid, uuid[]) is
  'F1-3 (0374), S48: per requested item the caller can read in p_org (is_org_member, caller_can_read_item, same '
  'org), the item''s countability facts and on-hand, its latest physical count (_latest_count_lines: count, people, '
  'moments, on-record and counted quantity, counted location with kind, type and archived state, AI assisted) when '
  'that count''s line is in the caller''s warehouses (cycle_count_lines_select''s count and warehouse arms, stated '
  'inline), movements_since (via_ledger rows after coalesce(baseline_at, counted_at), excluding the count''s own '
  'cycle_count movement), outside_ledger_since (via_ledger = false rows in the same window) and the newest '
  'in-progress count holding the item among the same lines. It does not ask the count permission the table rules '
  'ask since S93 (cycle_counts:read or stock:adjust): the item page''s Physical count card is for every item reader, '
  'viewers included, by design. Never-counted items, and items whose count lines are outside the caller''s '
  'warehouses, get a row with null count fields; unreadable or foreign items get none. At most 500 ids (22023 '
  'too_many_items). SECURITY DEFINER, gated in its body; counts only, never movement rows. EXECUTE to authenticated.';

comment on function public.cycle_counts_page(uuid, bigint, text, text, uuid, uuid, boolean, timestamptz, uuid[], integer, integer) is
  'One page of an org''s cycle-count history, newest first (started_at desc, id desc): exact count_number lookup or '
  'literal notes/warehouse-name search, status/warehouse/assignee/started-from filters, optional warehouse-scope '
  'narrowing, total_count and effective_page (clamped) from the same filtered set, and per-count line progress for '
  'the returned page only. SECURITY INVOKER: cycle_counts_select answers only in an organization where the caller '
  'holds cycle_counts:read or stock:adjust (S93), and there only the counts of the caller''s warehouses (S48: every '
  'count for owner, admin, manager or an all-warehouses member; a count with no header warehouse when assigned to '
  'the caller or touching one of their warehouses). p_scope_warehouse_ids only narrows that further (null: no '
  'narrowing; empty: only the caller''s own null-warehouse assignments). authenticated may execute; anon/public '
  'revoked.';

comment on function public.cycle_count_summary(uuid) is
  'Whole-count roll-up for the server-paginated detail page: total / counted / variance_count / net_delta (sum of '
  'counted minus expected over counted lines). SECURITY INVOKER: cycle_count_lines_select applies (the count''s '
  'organization, the caller''s warehouses and the item read rules since S48, a count permission since S93), so it '
  'totals only the lines the caller reads. authenticated may execute; anon/public revoked.';

comment on function public.cycle_count_lines_page(uuid, text, text, text, integer, integer) is
  'One server-paginated + searched + filtered page of a cycle count''s lines, joined to inventory_items and ordered '
  'like the on-screen list; full_count is the filtered total for the page controls. p_search matches LITERALLY (\, '
  '%, _ escaped before the ILIKE pattern, 0227 parity). SECURITY INVOKER: cycle_count_lines_select (the count''s '
  'organization, the caller''s warehouses and the item read rules since S48, a count permission since S93) and '
  'inventory_items_select apply. authenticated may execute; anon/public revoked.';

comment on function public.rls_all_warehouses_org_ids() is
  'S48. The organizations where the caller''s cycle-count reads are not narrowed to warehouses: owner, admin or '
  'manager, or the 0280 all_warehouses flag (the web''s hasAllAccess); accepted, not an expired Act-as seat, account '
  'not disabled. The count rules ask a count permission besides (S93). A set for RLS (col IN (SELECT ...), hashed '
  'once per statement).';

comment on function public.release_cycle_count(uuid, text) is
  'Releases a cycle count''s assignment: counted lines stay; assigned_to, assignment_claimed_at and '
  'assignment_claimed_by clear and assignment_version goes up. Needs a non-blank reason and a count in progress. A '
  'manager of the count''s organization releases any count, assigned or not (has_org_role manager: its owners, '
  'admins and managers). Anyone else releases only a count assigned to them, and only while they may count in the '
  'count''s organization (has_permission stock:adjust: an accepted, unexpired membership of an account that is not '
  'disabled, holding it). Refusals, in this order: 42501 unauthenticated; P0001 release_reason_required; P0002 '
  'cycle_count_not_found, for an id that does not exist and for a count in an organization the caller is not an '
  'active member of (is_org_member), with nothing locked; P0001 invalid_status_transition (DETAIL the status); 42501 '
  'forbidden. Returns the released row, or null to a caller who does not read the count under cycle_counts_select '
  '(S101; the release stands). The service writes the audit row with the reason.';

-- Make exception_recount_facts visible to PostgREST at commit.
notify pgrst, 'reload schema';

reset lock_timeout;
