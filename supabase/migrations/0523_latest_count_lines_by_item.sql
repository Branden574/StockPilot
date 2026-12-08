-- The "last physical count" read finds an item's count lines by the item,
-- not by reading every completed count of the organization (docket B25).
--
-- ── WHAT WAS SLOW ──────────────────────────────────────────────────────────
-- public._latest_count_lines(org, item ids, as of) (0372) answers "what is the
-- latest completed count of each of these items". Three things ask it:
--   * item_verification_summaries (0374, body now 0513's): the item card's
--     Last physical count, the location page and both phone verification
--     routes, up to 500 items a call;
--   * exception_confirm_count (0386): Confirm this count, one item;
--   * the exception evaluator (apps/web services/exceptions.ts), with no item
--     list: every counted item of the organization.
-- It was one SQL statement whose item filter read
--   (p_item_ids is null or l.item_id = any (p_item_ids)).
-- A SECURITY DEFINER function is never folded into its caller, and its one
-- statement is planned without knowing whether the list is null, so that
-- "or" could not become an index condition. Every call walked every
-- completed count of the organization and each of their lines, and only then
-- kept the asked items: a one-item read cost the organization's whole count
-- history, and grew with it. cycle_count_lines_item_idx, which 0372 created
-- for this read, was never used by it.
--
-- ── WHAT THIS DOES ─────────────────────────────────────────────────────────
-- The function is restated in PL/pgSQL with the same statement written twice,
-- one for each case, so each is planned on its own:
--   * no item list (the evaluator): 0372's statement without the item filter.
--     It still reads every counted line of the organization, as it must.
--   * an item list: the lines are found by item (cycle_count_lines_item_idx),
--     then each line's count is checked (this organization, completed, the
--     as-of bound). No line of any other item is read. The planner may still
--     read the organization's count headers and items in one pass when that
--     is cheaper than looking each one up; those are one row a count and one
--     row an item, not one row a line.
-- The rows are the same in both cases as before: the same columns in the same
-- order with the same types, the same latest line chosen per item
-- (coalesce(baseline_at, counted_at) desc, completed_at desc, id desc), the
-- same organization boundary on every join. An empty list and a list holding
-- only nulls still return nothing.
--
-- ── WHY plan_cache_mode ────────────────────────────────────────────────────
-- PL/pgSQL keeps a statement's plan for the session and, after five calls on
-- a pooled connection, may settle on one generic plan made without the
-- arguments. A generic plan is priced for an average organization and a list
-- of ten items, and for the item-list statement it goes back to walking the
-- organization's counts and their lines (measured: 8,208 pages for one item
-- against 198, 38,148 for 500 items against 11,040, in an organization with
-- 100,000 counted lines). The function sets plan_cache_mode =
-- force_custom_plan, as 0379 does: every call is planned against its real
-- organization and list, which is also what the SQL function it replaces
-- paid on every call. It is a USERSET parameter, so the DEFINER body may set
-- it for its own calls.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: the function is the one this file was proven against
--      (0372's body, language sql, STABLE, SECURITY DEFINER, search_path
--      public, owner postgres, run by the owner and service_role only, the
--      same arguments and result columns), the item index is there and
--      usable, and the columns the statement returns have the types the
--      result declares (PL/pgSQL does not convert a returned column).
--   1. The function restated. Same name, arguments, defaults and result
--      columns; still STABLE, SECURITY DEFINER, search_path public, and now
--      plan_cache_mode force_custom_plan beside it. CREATE OR
--      REPLACE keeps the owner and the EXECUTE list; the list is stated again
--      all the same (nothing for PUBLIC, anon or authenticated; service_role
--      keeps it). The comment is restated with one sentence added.
--   2. Post-check: the new body, the two settings, and the same security
--      mode, owner, EXECUTE list, arguments and result columns as before.
-- Applied as one transaction (the CLI runs each migration file as one). No
-- row is written, changed or removed. No table, column, index, policy,
-- trigger, view or sequence is created, dropped or changed. No other function
-- is touched: the three callers keep their bodies.
--
-- ── WHO CAN READ WHAT ──────────────────────────────────────────────────────
-- Unchanged. The function still reads past row security on purpose and is
-- still run by service_role only; no signed-in person can call it. What a
-- person sees still goes through item_verification_summaries and
-- exception_confirm_count, whose own checks (membership, the item's
-- warehouse, the count permission of 0512 and 0513) are not touched.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- CREATE OR REPLACE FUNCTION, REVOKE, GRANT and COMMENT on a function write
-- the catalogs only, and the two checks read only the catalogs. The file
-- takes no lock on any table outside the catalogs, so it has no lock
-- prelude: it never queues behind (or in front of) a reader or writer of
-- counts, count lines, items or locations. A read in flight finishes with the
-- body it started with; the next one runs the new body.
-- scripts/db-concurrency/0523_migration_lock_footprint.sh proves both on a
-- local stack. lock_timeout 900ms bounds anything unforeseen.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint b25_preflight (drift or a second run: nothing
-- applied) or 55000 hint b25_postcheck (nothing applied). Never 40001 or
-- 40P01. The function raises nothing.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Database only. The name, arguments and result are unchanged, so every web
-- and phone build works the same before and after it, in either order.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration that restates 0372's function (language sql, the one
-- statement, search_path public as its only setting, which drops
-- plan_cache_mode), its REVOKE, GRANT and comment. The migration stays
-- recorded as applied. Unlike this file it is not catalog-only for locks:
-- creating a language sql function checks its statement, which takes ACCESS
-- SHARE on cycle_counts, cycle_count_lines, inventory_items and locations
-- until its transaction ends.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_b25$
declare
  v_bad text := '';
  r     record;
begin
  select p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig, p.provolatile,
         (select l.lanname from pg_language l where l.oid = p.prolang) as lang,
         pg_get_userbyid(p.proowner) as owner,
         pg_get_function_arguments(p.oid) as args,
         md5(pg_get_function_result(p.oid)) as result_md5,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
    into r
    from (select 1) one
    left join pg_proc p on p.oid = to_regprocedure('public._latest_count_lines(uuid,uuid[],timestamptz)');
  if r.poid is null then
    v_bad := v_bad || ' public._latest_count_lines(uuid,uuid[],timestamptz) missing;';
  else
    if r.got <> 'fbf8501a3022fe84a9209c3ddfe1dd09' or r.lang <> 'sql' or r.provolatile <> 's'
       or r.owner <> 'postgres' or not r.prosecdef
       or r.proconfig is distinct from array['search_path=public'] then
      v_bad := v_bad || format(' _latest_count_lines drifted (md5 %s, language %s, volatility %s, definer %s, owner %s, settings %s);',
                               r.got, r.lang, r.provolatile, r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'));
    end if;
    if r.roles is distinct from 'postgres,service_role' then
      v_bad := v_bad || format(' _latest_count_lines may be run by %s, not by the expected roles;',
                               coalesce(r.roles, 'nobody'));
    end if;
    if r.args is distinct from 'p_org uuid, p_item_ids uuid[] DEFAULT NULL::uuid[], p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone'
       or r.result_md5 is distinct from '3f0ef74b80c5d3963c3daa00c477c783' then
      v_bad := v_bad || format(' _latest_count_lines has other arguments or result columns (%s; result md5 %s);',
                               r.args, r.result_md5);
    end if;
  end if;

  -- The index the item form reads through: on (item_id) alone, whole, usable.
  if not exists (
       select 1 from pg_index x
        where x.indexrelid = to_regclass('public.cycle_count_lines_item_idx')
          and x.indrelid = 'public.cycle_count_lines'::regclass
          and x.indisvalid and x.indisready and x.indislive
          and x.indpred is null and x.indexprs is null
          and x.indnkeyatts = 1
          and x.indkey[0] = (select a.attnum from pg_attribute a
                              where a.attrelid = 'public.cycle_count_lines'::regclass
                                and a.attname = 'item_id' and not a.attisdropped)) then
    v_bad := v_bad || ' cycle_count_lines_item_idx is missing, not usable, or not on (item_id) alone;';
  end if;

  -- The returned columns: PL/pgSQL hands a column back as it is, so each must
  -- already be of the type the result declares (a numeric of any precision
  -- is a numeric).
  for r in
    select v.tbl, v.col, v.want,
           (select a.atttypid::regtype::text from pg_attribute a
             where a.attrelid = to_regclass('public.' || v.tbl)
               and a.attname = v.col and not a.attisdropped) as got
      from (values
        ('cycle_counts', 'id', 'uuid'), ('cycle_counts', 'organization_id', 'uuid'),
        ('cycle_counts', 'count_number', 'bigint'), ('cycle_counts', 'scope', 'text'),
        ('cycle_counts', 'status', 'text'),
        ('cycle_counts', 'completed_at', 'timestamp with time zone'), ('cycle_counts', 'completed_by', 'uuid'),
        ('cycle_count_lines', 'cycle_count_id', 'uuid'), ('cycle_count_lines', 'item_id', 'uuid'),
        ('cycle_count_lines', 'counted_by', 'uuid'),
        ('cycle_count_lines', 'counted_at', 'timestamp with time zone'),
        ('cycle_count_lines', 'captured_at', 'timestamp with time zone'),
        ('cycle_count_lines', 'baseline_at', 'timestamp with time zone'),
        ('cycle_count_lines', 'expected_quantity', 'numeric'),
        ('cycle_count_lines', 'expected_at_start', 'numeric'),
        ('cycle_count_lines', 'counted_quantity', 'numeric'),
        ('cycle_count_lines', 'counted_location_id', 'uuid'), ('cycle_count_lines', 'ai_scan_id', 'uuid'),
        ('cycle_count_lines', 'warehouse_id', 'uuid'),
        ('locations', 'id', 'uuid'), ('locations', 'organization_id', 'uuid'), ('locations', 'name', 'text'),
        ('inventory_items', 'id', 'uuid'), ('inventory_items', 'organization_id', 'uuid'),
        ('inventory_items', 'name', 'text'), ('inventory_items', 'sku', 'text'),
        ('inventory_items', 'warehouse_id', 'uuid'),
        ('inventory_items', 'deleted_at', 'timestamp with time zone'), ('inventory_items', 'status', 'text'),
        ('inventory_items', 'is_rental', 'boolean'), ('inventory_items', 'is_bundle', 'boolean')
      ) v(tbl, col, want)
  loop
    if r.got is distinct from r.want then
      v_bad := v_bad || format(' %s.%s is %s, not %s;', r.tbl, r.col, coalesce(r.got, 'missing'), r.want);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'b25_preflight:%', v_bad using errcode = '55000', hint = 'b25_preflight';
  end if;
end
$pre_b25$;

-- ═══ 1. The latest-count read ══════════════════════════════════════════════
-- _latest_count_lines: restated from 0372_exception_recount.sql as PL/pgSQL
-- with its statement once per case; md5(prosrc)
-- fbf8501a3022fe84a9209c3ddfe1dd09 -> bdb1f8cd788658e1175d9f198b7d2f3e.
--
-- The two statements are 0372's, column for column. They differ in two places
-- only: the item form starts from the lines and names the organization on the
-- count's join, and it has the item filter where the other has none.
--
-- Everything 0372 said of it still holds: the latest line per item among
-- COMPLETED counts where the item was counted (cancelled and in-progress
-- counts and uncounted lines are ignored); ordered by the moment the line's
-- book quantity is true for, then the post; item_countable returned, not
-- filtered; p_as_of leaves out counts completed after it. SECURITY DEFINER
-- with no API grant but service_role: it reads past RLS on purpose (the
-- system evaluator must see every count of the org), so it must never be
-- callable by a signed-in user. The org filter is the tenant boundary; every
-- join is pinned to the count's org.
create or replace function public._latest_count_lines(
  p_org      uuid,
  p_item_ids uuid[]      default null,
  p_as_of    timestamptz default null
)
returns table (
  item_id               uuid,
  cycle_count_id        uuid,
  count_number          bigint,
  scope                 text,
  completed_at          timestamptz,
  completed_by          uuid,
  counted_by            uuid,
  counted_at            timestamptz,
  captured_at           timestamptz,
  baseline_at           timestamptz,
  expected_quantity     numeric,
  expected_at_start     numeric,
  counted_quantity      numeric,
  counted_location_id   uuid,
  counted_location_name text,
  ai_assisted           boolean,
  line_warehouse_id     uuid,
  item_name             text,
  item_sku              text,
  item_warehouse_id     uuid,
  item_countable        boolean
)
language plpgsql
stable
security definer
set search_path = public
set plan_cache_mode = force_custom_plan
as $$
#variable_conflict use_column
begin
  if p_item_ids is null then
    -- Every item the organization has counted (the evaluator): 0372's
    -- statement without the item filter.
    return query
    select distinct on (l.item_id)
           l.item_id,
           c.id,
           c.count_number,
           c.scope,
           c.completed_at,
           c.completed_by,
           l.counted_by,
           l.counted_at,
           l.captured_at,
           l.baseline_at,
           l.expected_quantity,
           l.expected_at_start,
           l.counted_quantity,
           l.counted_location_id,
           loc.name,
           l.ai_scan_id is not null,
           l.warehouse_id,
           i.name,
           i.sku,
           i.warehouse_id,
           (i.deleted_at is null and i.status = 'active' and not i.is_rental and not i.is_bundle)
      from public.cycle_counts c
      join public.cycle_count_lines l
        on l.cycle_count_id = c.id
      join public.inventory_items i
        on i.id = l.item_id
       and i.organization_id = c.organization_id
      left join public.locations loc
        on loc.id = l.counted_location_id
       and loc.organization_id = c.organization_id
     where c.organization_id = p_org
       and c.status = 'completed'
       and (p_as_of is null or c.completed_at <= p_as_of)
       and l.counted_quantity is not null
     order by l.item_id,
              coalesce(l.baseline_at, l.counted_at) desc nulls last,
              c.completed_at desc nulls last,
              c.id desc;
  else
    -- The asked items only, found by item (cycle_count_lines_item_idx): no
    -- line of any other item is read.
    return query
    select distinct on (l.item_id)
           l.item_id,
           c.id,
           c.count_number,
           c.scope,
           c.completed_at,
           c.completed_by,
           l.counted_by,
           l.counted_at,
           l.captured_at,
           l.baseline_at,
           l.expected_quantity,
           l.expected_at_start,
           l.counted_quantity,
           l.counted_location_id,
           loc.name,
           l.ai_scan_id is not null,
           l.warehouse_id,
           i.name,
           i.sku,
           i.warehouse_id,
           (i.deleted_at is null and i.status = 'active' and not i.is_rental and not i.is_bundle)
      from public.cycle_count_lines l
      join public.cycle_counts c
        on c.id = l.cycle_count_id
       and c.organization_id = p_org
      join public.inventory_items i
        on i.id = l.item_id
       and i.organization_id = c.organization_id
      left join public.locations loc
        on loc.id = l.counted_location_id
       and loc.organization_id = c.organization_id
     where l.item_id = any (p_item_ids)
       and c.status = 'completed'
       and (p_as_of is null or c.completed_at <= p_as_of)
       and l.counted_quantity is not null
     order by l.item_id,
              coalesce(l.baseline_at, l.counted_at) desc nulls last,
              c.completed_at desc nulls last,
              c.id desc;
  end if;
end;
$$;

-- CREATE OR REPLACE keeps the EXECUTE list; stated again.
revoke all on function public._latest_count_lines(uuid, uuid[], timestamptz) from public, anon, authenticated;
grant execute on function public._latest_count_lines(uuid, uuid[], timestamptz) to service_role;

comment on function public._latest_count_lines(uuid, uuid[], timestamptz) is
  'The latest completed, counted cycle-count line per item of an org (0372), '
  'ordered by coalesce(baseline_at, counted_at) desc, completed_at desc. '
  'Optional item filter; optional as-of bound (counts completed at or before '
  'it). variance = counted_quantity - expected_quantity (what the post '
  'applied). item_countable = start_cycle_count''s predicate. '
  'SECURITY DEFINER, EXECUTE to service_role only. Since 0523 (docket B25) a '
  'call with an item list finds the lines by item (cycle_count_lines_item_idx) '
  'and returns the same rows as the org-wide read restricted to those items; '
  'plan_cache_mode force_custom_plan, so every call is planned for its own '
  'organization and list. PL/pgSQL returns each column as it is: a column '
  'whose type changes needs this function restated.';

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $post_b25$
declare
  v_bad text := '';
  r     record;
begin
  select md5(p.prosrc) as got, p.prosecdef, p.proconfig, p.provolatile,
         (select l.lanname from pg_language l where l.oid = p.prolang) as lang,
         pg_get_userbyid(p.proowner) as owner,
         pg_get_function_arguments(p.oid) as args,
         md5(pg_get_function_result(p.oid)) as result_md5,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
    into r
    from pg_proc p where p.oid = to_regprocedure('public._latest_count_lines(uuid,uuid[],timestamptz)');
  if r.got is distinct from 'bdb1f8cd788658e1175d9f198b7d2f3e' then
    v_bad := v_bad || format(' the body is not the one this file states (md5 %s);', coalesce(r.got, 'none'));
  end if;
  if r.lang is distinct from 'plpgsql' or r.provolatile is distinct from 's'
     or r.owner is distinct from 'postgres' or r.prosecdef is not true
     or r.proconfig is distinct from array['search_path=public', 'plan_cache_mode=force_custom_plan'] then
    v_bad := v_bad || format(' language %s, volatility %s, definer %s, owner %s, settings %s;',
                             r.lang, r.provolatile, r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'));
  end if;
  if r.roles is distinct from 'postgres,service_role' then
    v_bad := v_bad || format(' may be run by %s, expected postgres,service_role;', coalesce(r.roles, 'nobody'));
  end if;
  if r.args is distinct from 'p_org uuid, p_item_ids uuid[] DEFAULT NULL::uuid[], p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone'
     or r.result_md5 is distinct from '3f0ef74b80c5d3963c3daa00c477c783' then
    v_bad := v_bad || format(' arguments or result columns changed (%s; result md5 %s);', r.args, r.result_md5);
  end if;
  if v_bad <> '' then
    raise exception 'b25_postcheck:%', v_bad using errcode = '55000', hint = 'b25_postcheck';
  end if;
end
$post_b25$;

reset lock_timeout;
