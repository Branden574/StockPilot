-- 0620_organization_platform_notes_readable_by_the_platform_only.sql
--
-- Read rule: three columns of public.organizations are read through the
-- service role only. The signed-in role (authenticated) loses its table-wide
-- SELECT on the table and holds SELECT on the other 31 columns by name. No row,
-- no policy, no trigger, no function and no other privilege changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Not readable by authenticated (every member of an organization, whatever the
-- role) any more:
--   billing_notes, custom_price_cents, custom_price_interval.
-- These belong to the platform console, which reads and writes them through the
-- service role (server/services/platform/orgs.ts getOrgBillingState and
-- server/services/platform/billing.ts setBilling, both createAdminClient());
-- no member path of the web app or the phone app names one of them, and none
-- selects every column of the table.
-- Readable by authenticated as before (named in the grant below): id, name,
-- slug, logo_url, industry, size, timezone, currency, plan, stripe_customer_id,
-- stripe_subscription_id, trial_ends_at, created_at, updated_at, terminology,
-- mfa_policy, public_request_token_rotated_at, public_request_blurb, po_terms,
-- domain_pack, nav_overrides, dashboard_layout, order_status_config,
-- access_tier, billing_arrangement, trial_started_at, trial_tier,
-- all_modules_comp, public_request_token_hash, email_routing,
-- order_catalog_last_hide_at (31). The request-context function, the dashboard
-- organization read and the API context read name only these.
-- A read that asks for every column of the table (select *) is refused for
-- authenticated (42501) from here on; so is a select that names one of the
-- three. Writes are as they were: INSERT, UPDATE and DELETE privileges are not
-- touched, and the billing write guard (0218) still refuses a member's write to
-- the platform columns.
-- anon and service_role are not touched: this file does not grant, revoke or
-- restate a privilege of either (the post-check reads both).
--
-- ── WHY COLUMN PRIVILEGES ─────────────────────────────────────────────────
-- A row rule decides which rows a role sees, never which columns of them
-- (the shape 0311 used for user_profiles). A column revoke alone changes
-- nothing while a table-wide SELECT exists, so the table-wide grant is
-- revoked and the allowed columns are granted by name.
--
-- ── A NEW COLUMN ──────────────────────────────────────────────────────────
-- A column added to organizations later is not readable by authenticated until
-- the migration that adds it grants it. That fails closed, on purpose. The
-- preflight below pins the column list, so a column added before this file
-- stops it, and the pgTAP file for this migration pins the column grants.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight (catalog reads only): refuse (55000, hint s147_preflight,
--      nothing applied) unless the table holds exactly the 34 columns this
--      file names, authenticated holds SELECT, INSERT, UPDATE and DELETE on the
--      whole table and no column privilege of its own, anon and service_role
--      hold SELECT on every column and INSERT, UPDATE and DELETE on the table,
--      and row level security is on and not forced. A second run stops here.
--   1. The lock prelude (LOCKS below).
--   2. REVOKE SELECT on the table from authenticated; GRANT SELECT on the
--      31 columns to authenticated; comments on the three columns.
--   3. Post-check (55000, hint s147_postcheck): authenticated reads the 31
--      and none of the three, holds no table-wide SELECT and still holds
--      INSERT, UPDATE and DELETE; anon and service_role are as in the
--      preflight; the three comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- GRANT and REVOKE on a table take ACCESS EXCLUSIVE on it, held to the commit.
-- This table is read on every request, so a waiting statement queues every
-- reader behind it. The prelude takes the one lock NOWAIT, retrying up to 40
-- times with a 50 to 150 ms pause that holds nothing; no later statement takes
-- a new table lock, so the file never waits while holding one and cannot
-- deadlock. The work itself is a few catalog rows. lock_timeout 900ms bounds
-- anything unforeseen. Policy statements are not used, so no supautils
-- policy_grants table is locked. The preflight and the post-check read
-- catalogs only. The file holds no trigger statement.
-- scripts/db-concurrency/0620_migration_lock_footprint.sh measures this.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s147_preflight or s147_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number. A migration that adds a column to organizations
-- before this file must be named in the preflight list and the grant below.
-- A queued clean-up of table privileges other than SELECT, INSERT, UPDATE and
-- DELETE touches nothing this file reads.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre620$
declare
  v_bad   text := '';
  v_cols  text;
  v_n     integer;
  v_r     record;
  v_a     text;
  c_cols  constant text :=
    'access_tier,all_modules_comp,billing_arrangement,billing_notes,created_at,currency,custom_price_cents,custom_price_interval,'
    'dashboard_layout,domain_pack,email_routing,id,industry,logo_url,mfa_policy,name,nav_overrides,order_catalog_last_hide_at,'
    'order_status_config,plan,po_terms,public_request_blurb,public_request_token_hash,public_request_token_rotated_at,size,slug,'
    'stripe_customer_id,stripe_subscription_id,terminology,timezone,trial_ends_at,trial_started_at,trial_tier,updated_at';
begin
  -- The column list of the table, exactly (names, not order).
  select string_agg(a.attname::text, ',' order by a.attname::text collate "C")
    into v_cols
    from pg_attribute a
   where a.attrelid = to_regclass('public.organizations') and a.attnum > 0 and not a.attisdropped;
  if v_cols is distinct from c_cols then
    v_bad := v_bad || format(' public.organizations(columns) drifted (found md5 %s);', coalesce(md5(v_cols), 'none'));
  end if;

  -- Row level security is on and not forced.
  for v_r in
    select c.relrowsecurity, c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.organizations')
  loop
    if v_r.relrowsecurity is distinct from true or v_r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || ' public.organizations(rls) drifted;';
    end if;
  end loop;

  -- authenticated: the whole-table grant is there (a second run stops here),
  -- and no column privilege of its own on any column.
  for v_a in select unnest(array['select', 'insert', 'update', 'delete'])
  loop
    if not has_table_privilege('authenticated', 'public.organizations', v_a) then
      v_bad := v_bad || format(' authenticated(%s) drifted;', v_a);
    end if;
  end loop;
  select count(*) into v_n
    from pg_attribute a
   where a.attrelid = to_regclass('public.organizations') and a.attnum > 0 and not a.attisdropped
     and a.attacl is not null;
  if v_n <> 0 then
    v_bad := v_bad || format(' column privileges drifted (%s columns hold their own);', v_n);
  end if;

  -- anon and service_role: SELECT on every column, INSERT, UPDATE and DELETE
  -- on the table. This file changes none of it.
  for v_r in select unnest(array['anon', 'service_role']) as role
  loop
    for v_a in select unnest(array['select', 'insert', 'update', 'delete'])
    loop
      if not has_table_privilege(v_r.role, 'public.organizations', v_a) then
        v_bad := v_bad || format(' %s(%s) drifted;', v_r.role, v_a);
      end if;
    end loop;
  end loop;

  if v_bad <> '' then
    raise exception 's147_preflight:%', v_bad using errcode = '55000', hint = 's147_preflight';
  end if;
end
$pre620$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the lock lasts until the batch commits.
do $lock620$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organizations in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock620$;

-- ═══ 2. The statements ══════════════════════════════════════════════════════
revoke select on public.organizations from authenticated;
grant select (
  id,
  name,
  slug,
  logo_url,
  industry,
  size,
  timezone,
  currency,
  plan,
  stripe_customer_id,
  stripe_subscription_id,
  trial_ends_at,
  created_at,
  updated_at,
  terminology,
  mfa_policy,
  public_request_token_rotated_at,
  public_request_blurb,
  po_terms,
  domain_pack,
  nav_overrides,
  dashboard_layout,
  order_status_config,
  access_tier,
  billing_arrangement,
  trial_started_at,
  trial_tier,
  all_modules_comp,
  public_request_token_hash,
  email_routing,
  order_catalog_last_hide_at
) on public.organizations to authenticated;

comment on column public.organizations.billing_notes is
  '0620: read through the service role only (the platform console); authenticated holds no SELECT on this column. A new column of this table needs its grant decided in its own migration.';
comment on column public.organizations.custom_price_cents is
  '0620: read through the service role only (the platform console); authenticated holds no SELECT on this column. A new column of this table needs its grant decided in its own migration.';
comment on column public.organizations.custom_price_interval is
  '0620: read through the service role only (the platform console); authenticated holds no SELECT on this column. A new column of this table needs its grant decided in its own migration.';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post620$
declare
  v_bad text := '';
  v_n   integer;
  v_r   record;
  v_a   text;
begin
  -- authenticated reads the 31 and none of the three.
  select count(*) into v_n
    from pg_attribute a
   where a.attrelid = to_regclass('public.organizations') and a.attnum > 0 and not a.attisdropped
     and a.attname::text not in ('billing_notes', 'custom_price_cents', 'custom_price_interval')
     and has_column_privilege('authenticated', 'public.organizations', a.attname, 'select');
  if v_n <> 31 then
    v_bad := v_bad || format(' authenticated(readable columns %s of 31) drifted;', v_n);
  end if;
  select count(*) into v_n
    from pg_attribute a
   where a.attrelid = to_regclass('public.organizations') and a.attnum > 0 and not a.attisdropped
     and a.attname::text in ('billing_notes', 'custom_price_cents', 'custom_price_interval')
     and has_column_privilege('authenticated', 'public.organizations', a.attname, 'select');
  if v_n <> 0 then
    v_bad := v_bad || format(' authenticated(readable platform columns %s of 0) drifted;', v_n);
  end if;
  if has_table_privilege('authenticated', 'public.organizations', 'select') then
    v_bad := v_bad || ' authenticated(whole-table select) drifted;';
  end if;
  for v_a in select unnest(array['insert', 'update', 'delete'])
  loop
    if not has_table_privilege('authenticated', 'public.organizations', v_a) then
      v_bad := v_bad || format(' authenticated(%s) drifted;', v_a);
    end if;
  end loop;

  -- anon and service_role are as before: every column readable, the three
  -- write privileges on the table.
  for v_r in select unnest(array['anon', 'service_role']) as role
  loop
    select count(*) into v_n
      from pg_attribute a
     where a.attrelid = to_regclass('public.organizations') and a.attnum > 0 and not a.attisdropped
       and has_column_privilege(v_r.role, 'public.organizations', a.attname, 'select');
    if v_n <> 34 then
      v_bad := v_bad || format(' %s(readable columns %s of 34) drifted;', v_r.role, v_n);
    end if;
    for v_a in select unnest(array['select', 'insert', 'update', 'delete'])
    loop
      if not has_table_privilege(v_r.role, 'public.organizations', v_a) then
        v_bad := v_bad || format(' %s(%s) drifted;', v_r.role, v_a);
      end if;
    end loop;
  end loop;

  -- The three comments exist.
  select count(*) into v_n
    from pg_description d
   where d.objoid = to_regclass('public.organizations') and d.classoid = 'pg_class'::regclass
     and d.objsubid in (select a.attnum from pg_attribute a
                         where a.attrelid = to_regclass('public.organizations')
                           and a.attname::text in ('billing_notes', 'custom_price_cents', 'custom_price_interval'))
     and d.description like '0620:%';
  if v_n <> 3 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  if v_bad <> '' then
    raise exception 's147_postcheck:%', v_bad using errcode = '55000', hint = 's147_postcheck';
  end if;
end
$post620$;

reset lock_timeout;
