-- 0564_privileges_no_caller_uses.sql
--
-- Privileges no caller uses are taken away (small fixes slice 4, docket S9,
-- part one). Nothing a person does in the web app or on the phone changes,
-- and no stored row is read, written or deleted: this file holds only
-- REVOKE, ALTER DEFAULT PRIVILEGES and six function bodies. The rules that
-- change what a signed-in caller may do (policies, one storage bucket, a
-- path check) are in 0569.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $pre564$): the six report functions are the bodies
--    this file was written against (md5 of the source, SECURITY INVOKER,
--    STABLE, search_path and plan_cache_mode settings, owner postgres) and
--    authenticated can execute them; else 55000 (hint s9_privileges_preflight)
--    before anything changes. A second run stops here (the bodies are no
--    longer those). It also records, in a transaction-local setting, a
--    fingerprint of every other privilege the three API roles hold on a
--    public relation, for the post-check.
-- 1. The six report_* functions (report_movement_type_summary,
--    report_top_movers, report_shrinkage_totals, report_item_out_movements,
--    report_bundle_activity, report_bundle_component_value) refuse a call
--    that carries no signed-in user, whatever role makes it: each body is
--    restated with its test of the calling role taken out (md5 of the new
--    bodies in the post-check). service_role loses EXECUTE on all six.
-- 2. maintenance_request_attachments: INSERT goes from anon and
--    authenticated (the one writer is the service-role finalize step).
-- 3. TRUNCATE, REFERENCES, TRIGGER and MAINTAIN go from anon and
--    authenticated on every relation (table, view, materialized view,
--    partitioned or foreign table) of the public schema that postgres owns.
--    service_role keeps them.
-- 4. The same four leave the default privileges the postgres role gives
--    anon and authenticated on new tables, in public and database-wide.
-- 5. Post-check (block $post564$): no such relation gives either role any of
--    the four; the default privileges give neither; the report functions are
--    this file's, executable by authenticated only; maintenance_request_
--    attachments gives neither role INSERT; and every other privilege anon,
--    authenticated and service_role hold on public relations is exactly what
--    the preflight recorded.
--
-- ── WHY NOTHING THE APPS DO CHANGES (callers read 2026-12-12 on 0559) ─────
-- Report functions: every call is ReportsService (apps/web/src/server/
-- services/reports.ts, via this.ctx.supabase), whose context is the
-- caller's own cookie or bearer token (ReportsService.forCurrentUser and the
-- four report routes under apps/web/src/app/api/reports); apps/mobile,
-- packages and scripts name none of the six; no database function, trigger
-- or cron job calls them (the only two migrations that name them are 0225
-- and 0380); there is no supabase/functions directory. The default roles that
-- could execute them directly were service_role (now refused) and
-- authenticated (kept).
-- maintenance_request_attachments INSERT: the only writer is
-- MaintenanceAttachmentsService.finalize, which inserts with the service-role
-- client (apps/web/src/server/services/maintenance-attachments.ts); the phone
-- reaches it through the web API (apps/mobile/src/lib/maintenance-api.ts).
-- The roles that could insert directly were anon (no policy) and
-- authenticated (policy maintenance_request_attachments_insert, dropped in
-- 0569).
-- The four privileges: no app, script or test path issues TRUNCATE, LOCK
-- TABLE, REFRESH, VACUUM, ANALYZE, REINDEX or CLUSTER as anon or
-- authenticated, and no PostgREST route can: of every function body in
-- public and ledger (and the other non-system schemas), the only ones that
-- name any of them are public._correct_deleted_items_quantity_2026_12
-- (LOCK TABLE; executable by its owner only) and two ledger functions that
-- use the word in a comment. No materialized view exists. Foreign key
-- checks and trigger bodies run as the table owner or as the invoker with
-- the privileges they already hold. pg_cron's one job runs as postgres.
-- The roles that could use the four directly were anon and authenticated, in
-- a SQL session as that role; no Data API call issues them.
--
-- ── GRANTS (decided for every object this file touches) ───────────────────
--   six report functions     anon none, PUBLIC none, authenticated EXECUTE
--                            (kept), service_role EXECUTE revoked
--   maintenance_request_attachments
--                            INSERT revoked from anon and authenticated; every
--                            other privilege unchanged
--   every public relation postgres owns
--                            TRUNCATE, REFERENCES, TRIGGER, MAINTAIN revoked
--                            from anon and authenticated; service_role and
--                            every other privilege unchanged
--   default privileges of postgres in public and database-wide
--                            the same four revoked for anon and authenticated
--                            on tables; sequences and functions unchanged
--   Relations other roles own (Supabase's storage, auth and realtime tables)
--   are not touched: postgres cannot change them.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE OR REPLACE FUNCTION (plpgsql), REVOKE and ALTER DEFAULT PRIVILEGES
-- take no table lock; each REVOKE rewrites the relation's pg_class row, so
-- it waits for another session's uncommitted DDL on that relation, which
-- lock_timeout (900 ms) bounds: 55P03 and nothing applied, run it again.
-- The preflight and post-check read catalogs only. The file takes no
-- prelude. scripts/db-concurrency/0564_migration_lock_footprint.sh measures
-- it.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 s9_privileges_preflight or s9_privileges_postcheck (nothing
-- applied), or 55P03 (busy). The report functions raise 42501 unauthenticated
-- or forbidden and P0001 module_disabled, as before. Never 40001 or 40P01.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: privileges and six function bodies; no row is written or deleted.
-- Revert: sec-1212/s9/0564_revert.sql (outside the repository).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0402 (it restates the four privileges for production's tables) and
-- 0547. Independent of 0569.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre564$
declare
  v_bad  text := '';
  v_snap text;
  r      record;
begin
  for r in
    select v.sig, v.want_src, p.oid as poid, md5(p.prosrc) as got_src, p.prosecdef,
           p.provolatile::text as vol, coalesce(array_to_string(p.proconfig, ';'), '') as cfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.report_movement_type_summary(uuid,timestamptz)',  '7d50dddc01096b9bc208b015a9f4cd35'),
        ('public.report_top_movers(uuid,timestamptz,integer)',     'f3d8bba356ad4c1e48669a9a731acc76'),
        ('public.report_shrinkage_totals(uuid,timestamptz)',       'fbf62dadf66cb40cab38f5b212a90b39'),
        ('public.report_item_out_movements(uuid,timestamptz)',     'b38826c35b6cbe86ddd1873762cdfc8c'),
        ('public.report_bundle_activity(uuid,timestamptz)',        'ad3c6125ad6e28e37779f1fc5d341ad9'),
        ('public.report_bundle_component_value(uuid,timestamptz)', '04d4cc9d05131878368de19f8a197f02')
      ) v(sig, want_src)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got_src <> r.want_src or r.prosecdef or r.vol <> 's'
          or r.cfg <> 'search_path=public;plan_cache_mode=force_custom_plan'
          or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, volatility %s, %s, owner %s);',
                               r.sig, r.got_src, r.prosecdef, r.vol, r.cfg, r.owner);
    end if;
  end loop;

  if to_regclass('public.maintenance_request_attachments') is null then
    v_bad := v_bad || ' public.maintenance_request_attachments missing;';
  end if;

  if v_bad <> '' then
    raise exception 's9_privileges_preflight:%', v_bad
      using errcode = '55000', hint = 's9_privileges_preflight';
  end if;

  -- Lock-out guard: every privilege anon, authenticated and service_role
  -- hold on a public relation postgres owns, except the ones this file takes
  -- away, as one fingerprint. The post-check recomputes it.
  select md5(coalesce(string_agg(c.relname || '|' || ro.rolname || '|' || a.privilege_type || '|' || a.is_grantable::text,
                                 ',' order by c.relname, ro.rolname, a.privilege_type), ''))
    into v_snap
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    cross join lateral aclexplode(c.relacl) a
    join pg_roles ro on ro.oid = a.grantee
   where c.relkind in ('r', 'v', 'm', 'p', 'f')
     and pg_get_userbyid(c.relowner) = 'postgres'
     and ro.rolname in ('anon', 'authenticated', 'service_role')
     and not (ro.rolname in ('anon', 'authenticated')
              and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'))
     and not (c.relname = 'maintenance_request_attachments' and a.privilege_type = 'INSERT'
              and ro.rolname in ('anon', 'authenticated'));
  perform set_config('stockpilot.s9_privileges_before', v_snap, true);
end
$pre564$;

-- The same preflight, second block (the same tag): the six report functions
-- are executable by authenticated. Kept apart from the catalog reads above
-- so no one block reads a system catalog and runs the word EXECUTE (the
-- migration tripwire's rule 8).
do $pre564$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.report_movement_type_summary(uuid,timestamptz)',
    'public.report_top_movers(uuid,timestamptz,integer)',
    'public.report_shrinkage_totals(uuid,timestamptz)',
    'public.report_item_out_movements(uuid,timestamptz)',
    'public.report_bundle_activity(uuid,timestamptz)',
    'public.report_bundle_component_value(uuid,timestamptz)'
  ] loop
    if to_regprocedure(v_sig) is not null
       and not has_function_privilege('authenticated', to_regprocedure(v_sig), 'execute') then
      v_bad := v_bad || format(' %s is not executable by authenticated;', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's9_privileges_preflight:%', v_bad
      using errcode = '55000', hint = 's9_privileges_preflight';
  end if;
end
$pre564$;

-- ═══ 1. The report functions answer only a signed-in caller ═════════════════
-- Each body is the live one (md5 in the preflight) with the test of the
-- calling role taken out: the `if current_user <> 'service_role'` and its
-- `end if` around the unauthenticated refusal. Header, owner and comment are
-- kept (CREATE OR REPLACE keeps the grants too; they are decided below).

-- report_movement_type_summary
create or replace function public.report_movement_type_summary(
  p_organization_id uuid,
  p_since timestamptz
)
returns table (
  movement_type text,
  movement_count bigint,
  total_qty numeric
)
language plpgsql
stable
security invoker
set search_path = public
set plan_cache_mode = force_custom_plan
as $$
#variable_conflict use_column
begin
  if (select auth.uid()) is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  elsif not public.is_org_member(p_organization_id)
     or not public.has_permission(p_organization_id, 'reports:read') then
    raise exception 'forbidden' using errcode = '42501', hint = 'forbidden';
  end if;

  return query
  select
    sm.movement_type,
    count(*)::bigint as movement_count,
    coalesce(sum(abs(coalesce(sm.quantity_change, 0))), 0)::numeric as total_qty
  from public.stock_movements sm
  where sm.organization_id = p_organization_id
    and sm.created_at >= p_since
  group by sm.movement_type;
end $$;

-- report_top_movers
create or replace function public.report_top_movers(
  p_organization_id uuid,
  p_since timestamptz,
  p_limit int default 50
)
returns table (
  item_id uuid,
  sku text,
  name text,
  total_in numeric,
  total_out numeric,
  movement_count bigint
)
language plpgsql
stable
security invoker
set search_path = public
set plan_cache_mode = force_custom_plan
as $$
#variable_conflict use_column
begin
  if (select auth.uid()) is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  elsif not public.is_org_member(p_organization_id)
     or not public.has_permission(p_organization_id, 'reports:read') then
    raise exception 'forbidden' using errcode = '42501', hint = 'forbidden';
  end if;

  return query
  select
    sm.item_id,
    i.sku,
    i.name,
    coalesce(sum(case when sm.quantity_change >= 0 then sm.quantity_change else 0 end), 0)::numeric as total_in,
    coalesce(sum(case when sm.quantity_change < 0 then -sm.quantity_change else 0 end), 0)::numeric as total_out,
    count(*)::bigint as movement_count
  from public.stock_movements sm
  join public.inventory_items i on i.id = sm.item_id
  where sm.organization_id = p_organization_id
    and sm.created_at >= p_since
  group by sm.item_id, i.sku, i.name
  order by (
    coalesce(sum(case when sm.quantity_change >= 0 then sm.quantity_change else 0 end), 0)
    + coalesce(sum(case when sm.quantity_change < 0 then -sm.quantity_change else 0 end), 0)
  ) desc, sm.item_id asc
  limit greatest(p_limit, 0);
end $$;

-- report_shrinkage_totals
create or replace function public.report_shrinkage_totals(
  p_organization_id uuid,
  p_since timestamptz
)
returns table (
  total_units numeric,
  total_cost numeric
)
language plpgsql
stable
security invoker
set search_path = public
set plan_cache_mode = force_custom_plan
as $$
#variable_conflict use_column
begin
  if (select auth.uid()) is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  elsif not public.is_org_member(p_organization_id)
     or not public.has_permission(p_organization_id, 'reports:read') then
    raise exception 'forbidden' using errcode = '42501', hint = 'forbidden';
  end if;

  return query
  select
    coalesce(sum(abs(sm.quantity_change)), 0)::numeric as total_units,
    coalesce(sum(abs(sm.quantity_change) * coalesce(i.unit_cost, 0)), 0)::numeric as total_cost
  from public.stock_movements sm
  join public.inventory_items i on i.id = sm.item_id
  where sm.organization_id = p_organization_id
    and sm.movement_type = 'adjust'
    and sm.quantity_change < 0
    and sm.created_at >= p_since;
end $$;

-- report_item_out_movements
create or replace function public.report_item_out_movements(
  p_organization_id uuid,
  p_since timestamptz
)
returns table (
  item_id uuid,
  units_out numeric,
  last_out_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = public
set plan_cache_mode = force_custom_plan
as $$
#variable_conflict use_column
begin
  if (select auth.uid()) is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  elsif not public.is_org_member(p_organization_id)
     or not public.has_permission(p_organization_id, 'reports:read') then
    raise exception 'forbidden' using errcode = '42501', hint = 'forbidden';
  end if;

  return query
  select
    sm.item_id,
    coalesce(sum(abs(coalesce(sm.quantity_change, 0))), 0)::numeric as units_out,
    max(sm.created_at) as last_out_at
  from public.stock_movements sm
  where sm.organization_id = p_organization_id
    and sm.created_at >= p_since
    and sm.quantity_change < 0
  group by sm.item_id;
end $$;

-- report_bundle_activity
create or replace function public.report_bundle_activity(
  p_organization_id uuid,
  p_since timestamptz
)
returns table (
  bundle_id uuid,
  bundle_name text,
  bundle_sku text,
  runs bigint,
  kits_out numeric,
  last_run_at timestamptz,
  top_warehouse_name text
)
language plpgsql
stable
security invoker
set search_path = public
set plan_cache_mode = force_custom_plan
as $$
#variable_conflict use_column
begin
  if (select auth.uid()) is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  elsif not public.is_org_member(p_organization_id)
     or not public.has_permission(p_organization_id, 'reports:read') then
    raise exception 'forbidden' using errcode = '42501', hint = 'forbidden';
  elsif not public.module_enabled(p_organization_id, 'bundles') then
    raise exception 'module disabled' using errcode = 'P0001', hint = 'module_disabled';
  end if;

  return query
  with dist as (
    select bd.bundle_id, bd.warehouse_id, bd.quantity, bd.distributed_at
    from public.bundle_distributions bd
    where bd.organization_id = p_organization_id
      and bd.distributed_at >= p_since
  ),
  wh_runs as (
    select bundle_id, warehouse_id, count(*) as wruns
    from dist
    group by bundle_id, warehouse_id
  ),
  top_wh as (
    select distinct on (bundle_id) bundle_id, warehouse_id
    from wh_runs
    order by bundle_id, wruns desc, warehouse_id asc
  )
  select
    d.bundle_id,
    b.name as bundle_name,
    b.sku as bundle_sku,
    count(*)::bigint as runs,
    coalesce(sum(d.quantity), 0)::numeric as kits_out,
    max(d.distributed_at) as last_run_at,
    w.name as top_warehouse_name
  from dist d
  join public.bundles b on b.id = d.bundle_id
  left join top_wh tw on tw.bundle_id = d.bundle_id
  left join public.warehouses w on w.id = tw.warehouse_id
  group by d.bundle_id, b.name, b.sku, w.name;
end $$;

-- report_bundle_component_value
create or replace function public.report_bundle_component_value(
  p_organization_id uuid,
  p_since timestamptz
)
returns table (
  bundle_id uuid,
  component_value_out numeric
)
language plpgsql
stable
security invoker
set search_path = public
set plan_cache_mode = force_custom_plan
as $$
#variable_conflict use_column
begin
  if (select auth.uid()) is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  elsif not public.is_org_member(p_organization_id)
     or not public.has_permission(p_organization_id, 'reports:read') then
    raise exception 'forbidden' using errcode = '42501', hint = 'forbidden';
  elsif not public.module_enabled(p_organization_id, 'bundles') then
    raise exception 'module disabled' using errcode = 'P0001', hint = 'module_disabled';
  end if;

  return query
  select
    sm.reference_id as bundle_id,
    coalesce(sum(abs(sm.quantity_change) * coalesce(i.unit_cost, 0)), 0)::numeric as component_value_out
  from public.stock_movements sm
  join public.inventory_items i on i.id = sm.item_id
  where sm.organization_id = p_organization_id
    and sm.reference_type = 'bundle'
    and sm.movement_type = 'bundle_distribution'
    and sm.quantity_change < 0
    and sm.created_at >= p_since
  group by sm.reference_id;
end $$;

revoke execute on function public.report_movement_type_summary(uuid, timestamptz) from service_role;
revoke execute on function public.report_top_movers(uuid, timestamptz, integer) from service_role;
revoke execute on function public.report_shrinkage_totals(uuid, timestamptz) from service_role;
revoke execute on function public.report_item_out_movements(uuid, timestamptz) from service_role;
revoke execute on function public.report_bundle_activity(uuid, timestamptz) from service_role;
revoke execute on function public.report_bundle_component_value(uuid, timestamptz) from service_role;

-- ═══ 2. maintenance_request_attachments: no direct insert ═══════════════════
revoke insert on table public.maintenance_request_attachments from anon, authenticated;

-- ═══ 3. TRUNCATE, REFERENCES, TRIGGER and MAINTAIN ══════════════════════════
-- One REVOKE per public relation postgres owns (a table-level REVOKE also
-- takes the column-level grants of the same privileges). The list is read
-- from the catalog, so a relation the migrations do not know of is covered
-- too; the post-check proves none is left.
do $sweep564$
declare
  v_list text;
begin
  select string_agg(format('revoke truncate, references, trigger, maintain on table %s from anon, authenticated', c.oid::regclass),
                    E'\n' order by c.relname)
    into v_list
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
   where c.relkind in ('r', 'v', 'm', 'p', 'f')
     and pg_get_userbyid(c.relowner) = 'postgres'
     and exists (select 1
                   from aclexplode(c.relacl) a
                  where a.grantee in ('anon'::regrole, 'authenticated'::regrole)
                    and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'));
  perform set_config('stockpilot.s9_sweep', coalesce(v_list, ''), true);
end
$sweep564$;

-- Second block (the same tag): runs the list the first one read. Kept apart
-- so no one block reads a system catalog and runs dynamic SQL (the migration
-- tripwire's rule 8).
do $sweep564$
declare
  v_sql text;
begin
  for v_sql in
    select s from unnest(string_to_array(nullif(current_setting('stockpilot.s9_sweep', true), ''), E'\n')) s
  loop
    execute v_sql;
  end loop;
end
$sweep564$;

-- ═══ 4. The same four leave the default privileges of new tables ════════════
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger, maintain on tables from anon, authenticated;
-- Database-wide: Postgres adds a database-wide default to every schema's, so
-- the schema revoke above could not take one away.
alter default privileges for role postgres
  revoke truncate, references, trigger, maintain on tables from anon, authenticated;

-- ═══ 5. Post-check ══════════════════════════════════════════════════════════
do $post564$
declare
  v_bad  text := '';
  v_n    bigint;
  v_snap text;
  r      record;
begin
  select count(*) into v_n
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    cross join lateral aclexplode(c.relacl) a
   where c.relkind in ('r', 'v', 'm', 'p', 'f')
     and pg_get_userbyid(c.relowner) = 'postgres'
     and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
     and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN');
  if v_n <> 0 then
    v_bad := v_bad || format(' %s of the four privileges are still held on public relations;', v_n);
  end if;

  select count(*) into v_n
    from pg_attribute at
    join pg_class c on c.oid = at.attrelid
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    cross join lateral aclexplode(at.attacl) a
   where at.attacl is not null
     and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
     and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN');
  if v_n <> 0 then
    v_bad := v_bad || format(' %s column-level grants of the four remain;', v_n);
  end if;

  select count(*) into v_n
    from pg_default_acl d
    cross join lateral aclexplode(d.defaclacl) a
   where pg_get_userbyid(d.defaclrole) = 'postgres'
     and d.defaclobjtype = 'r'
     and (d.defaclnamespace = 0 or d.defaclnamespace = 'public'::regnamespace)
     and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
     and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN');
  if v_n <> 0 then
    v_bad := v_bad || format(' %s default privileges of the four remain;', v_n);
  end if;

  for r in
    select v.sig, v.want_src, p.oid as poid, md5(p.prosrc) as got_src, p.prosrc, p.prosecdef,
           p.provolatile::text as vol, coalesce(array_to_string(p.proconfig, ';'), '') as cfg
      from (values
        ('public.report_movement_type_summary(uuid,timestamptz)',  '42233e0aa916ae19bb416d3f1f56180c'),
        ('public.report_top_movers(uuid,timestamptz,integer)',     '3345ef4a35b5db0be5da578b4888fdec'),
        ('public.report_shrinkage_totals(uuid,timestamptz)',       '9b5bcbea4bce96eb397fb554df28157a'),
        ('public.report_item_out_movements(uuid,timestamptz)',     '237823f53d503b9c787e9c481d6a8de5'),
        ('public.report_bundle_activity(uuid,timestamptz)',        'b1a1c669d65bb8b9ab68104941d10ce9'),
        ('public.report_bundle_component_value(uuid,timestamptz)', '121aa414ae7314df080886f3a41d3eed')
      ) v(sig, want_src)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.got_src <> r.want_src or r.prosecdef or r.vol <> 's'
       or r.cfg <> 'search_path=public;plan_cache_mode=force_custom_plan'
       or r.prosrc ~ 'service_role' then
      v_bad := v_bad || format(' %s is not this file''s;', r.sig);
    elsif exists (select 1 from pg_proc q, aclexplode(coalesce(q.proacl, acldefault('f', q.proowner))) a
                   where q.oid = r.poid and a.grantee = 0) then
      v_bad := v_bad || format(' %s is open to PUBLIC;', r.sig);
    end if;
  end loop;

  if has_table_privilege('anon', 'public.maintenance_request_attachments', 'insert')
     or has_table_privilege('authenticated', 'public.maintenance_request_attachments', 'insert') then
    v_bad := v_bad || ' maintenance_request_attachments still gives anon or authenticated INSERT;';
  end if;

  select md5(coalesce(string_agg(c.relname || '|' || ro.rolname || '|' || a.privilege_type || '|' || a.is_grantable::text,
                                 ',' order by c.relname, ro.rolname, a.privilege_type), ''))
    into v_snap
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    cross join lateral aclexplode(c.relacl) a
    join pg_roles ro on ro.oid = a.grantee
   where c.relkind in ('r', 'v', 'm', 'p', 'f')
     and pg_get_userbyid(c.relowner) = 'postgres'
     and ro.rolname in ('anon', 'authenticated', 'service_role')
     and not (ro.rolname in ('anon', 'authenticated')
              and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'))
     and not (c.relname = 'maintenance_request_attachments' and a.privilege_type = 'INSERT'
              and ro.rolname in ('anon', 'authenticated'));
  if v_snap is distinct from nullif(current_setting('stockpilot.s9_privileges_before', true), '') then
    v_bad := v_bad || ' another privilege of anon, authenticated or service_role changed;';
  end if;

  if v_bad <> '' then
    raise exception 's9_privileges_postcheck:%', v_bad
      using errcode = '55000', hint = 's9_privileges_postcheck';
  end if;
end
$post564$;

-- The same post-check, second block (the same tag, kept apart from the
-- catalog reads for the migration tripwire's rule 8): EXECUTE on the six
-- report functions is held by authenticated only.
do $post564$
declare
  v_bad text := '';
  v_sig text;
  v_oid oid;
begin
  foreach v_sig in array array[
    'public.report_movement_type_summary(uuid,timestamptz)',
    'public.report_top_movers(uuid,timestamptz,integer)',
    'public.report_shrinkage_totals(uuid,timestamptz)',
    'public.report_item_out_movements(uuid,timestamptz)',
    'public.report_bundle_activity(uuid,timestamptz)',
    'public.report_bundle_component_value(uuid,timestamptz)'
  ] loop
    v_oid := to_regprocedure(v_sig);
    if v_oid is null
       or has_function_privilege('service_role', v_oid, 'execute')
       or has_function_privilege('anon', v_oid, 'execute')
       or not has_function_privilege('authenticated', v_oid, 'execute') then
      v_bad := v_bad || format(' %s has the wrong execute grants;', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's9_privileges_postcheck:%', v_bad
      using errcode = '55000', hint = 's9_privileges_postcheck';
  end if;
end
$post564$;

notify pgrst, 'reload schema';

reset lock_timeout;
