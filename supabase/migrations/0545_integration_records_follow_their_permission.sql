-- 0545_integration_records_follow_their_permission.sql
--
-- The integration records follow the permission the app asks. Six row level
-- security rules are dropped, five are created, and one trigger function with
-- its trigger is created. No row of any table changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- I is: organization_id in (select rls_orgs_with_permission('integrations:manage')).
-- S is: organization_id in (select rls_orgs_with_permission('shipping:manage')).
-- Whoever holds a key is read from has_permission's rules: the owner, a
-- member's own grant or deny, the role's grant or deny, then the role default.
-- No role floor stands in front of it.
--
--   org_connections_insert           FOR INSERT TO authenticated
--     WITH CHECK                     an easypost row: S; a row of any other
--                                    provider: I
--   org_connections_update           FOR UPDATE TO authenticated
--     USING and WITH CHECK           the same term
--   (no DELETE rule on org_connections: nobody signed in deletes a connection)
--   connection_sync_log_replay       FOR UPDATE TO authenticated
--     USING                          a failed export ('error' or 'dead') of
--                                    an organization where the member holds
--                                    I or S
--     WITH CHECK                     status 'pending', I or S, the connection
--                                    is the entry's organization's
--                                    (connection_in_org) and so is the queued
--                                    event (outbox_event_in_org): 0465's two
--                                    terms, restated
--   integration_endpoints_manage     FOR ALL TO authenticated
--     USING and WITH CHECK           I
--   integration_deliveries_select    FOR SELECT TO authenticated
--     USING                          I
--   connection_mappings and carrier_shipments keep only their member read
--   rules: the service role writes both tables.
--
-- The four member read rules (org_connections_select, connection_mappings_select,
-- connection_sync_log_select, carrier_shipments_select) are unchanged.
--
-- tg_org_connection_identity_fixed: BEFORE UPDATE FOR EACH ROW on
-- public.org_connections, bound WHEN (new.id is distinct from old.id or
-- new.provider_id is distinct from old.provider_id), so an ordinary update
-- never enters it. For authenticated and anon it raises 42501 "A connection
-- keeps its id and its provider."; every other role (service_role, SECURITY
-- DEFINER bodies owned by postgres, foreign key actions) returns the row as
-- it is. SECURITY INVOKER on purpose (a DEFINER trigger sees postgres and
-- never enforces); the role is read from current_user. The organization of a
-- connection is fixed by 0463 and its secret_id by 0465.
--
--   0. Preflight: refuse (55000, hint s27b_preflight, nothing applied) unless
--      the policies of the six tables are exactly the ones this file expects
--      (the four member read rules, the six rules it replaces with 0465's
--      text for connection_mappings_write and connection_sync_log_admin_replay),
--      has_permission, rls_orgs_with_permission, connection_in_org,
--      outbox_event_in_org and tg_org_connection_secret_set are the bodies
--      the rules expect (definer or invoker, owner, search_path, and
--      EXECUTE for authenticated where a rule calls them), the admin role
--      holds both keys by default, org_connections carries exactly its six
--      triggers, the privileges of the six tables are as they are, and the
--      new names do not exist yet.
--   1. The lock prelude (LOCKS below).
--   2. The six rules are dropped and the five created in this one
--      transaction (never ALTER: pattern 24), every conjunct restated and
--      every column of the rule's own table qualified (pattern 25).
--   3. tg_org_connection_identity_fixed and its trigger (CREATE OR REPLACE
--      TRIGGER), EXECUTE decided here.
--   4. Comments.
--   5. Post-check: the rules, comments, function posture, trigger, helpers,
--      triggers of org_connections and privileges, as written here.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- No table privilege is granted or revoked: the API roles keep the table
-- level privileges they hold, and the row rules are the boundary. The
-- trigger function is executable by no role (a trigger fires without it).
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY and CREATE POLICY take ACCESS EXCLUSIVE on the six tables and,
-- through supautils, on every existing table supautils.policy_grants lists
-- for this role (auth, storage and realtime tables; 0390, 0395, 0420, 0421,
-- 0423, 0462, 0465). CREATE OR REPLACE TRIGGER takes SHARE ROW EXCLUSIVE on
-- public.org_connections (already held). CREATE OR REPLACE FUNCTION, REVOKE
-- and COMMENT ON FUNCTION take no table lock. The preflight reads catalogs
-- and deparses the rules in a block that is always undone, so it ends
-- holding no table lock. The prelude takes all of those tables at once,
-- NOWAIT, retrying up to 40 times with a 50 to 150 ms pause that holds
-- nothing, and no later statement takes a new table lock: the file never
-- waits while holding one, so it cannot deadlock. lock_timeout 900ms bounds
-- anything unforeseen. scripts/db-concurrency/0545_migration_lock_footprint.sh
-- measures all of this.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s27b_preflight or s27b_postcheck: drift, or a second run;
-- nothing applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing
-- applied, run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0465, which it restates two rules of, and after every lower number.
-- It shares no rule, function or trigger with another queued file.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre545$
declare
  v_bad     text := '';
  v_found   jsonb := '{}'::jsonb;
  v_adm     integer;
  v_priv    text;
  r         record;
  -- The rules this file expects to find, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_oc_old constant text :=
    E'org_connections_select|r|true|authenticated|( SELECT is_org_member(org_connections.organization_id) AS is_org_member)|-\norg_connections_write|*|true|authenticated|( SELECT has_org_role(org_connections.organization_id, ''admin''::text) AS has_org_role)|( SELECT has_org_role(org_connections.organization_id, ''admin''::text) AS has_org_role)';
  v_cm_old constant text :=
    E'connection_mappings_select|r|true|authenticated|( SELECT is_org_member(connection_mappings.organization_id) AS is_org_member)|-\nconnection_mappings_write|*|true|authenticated|( SELECT has_org_role(connection_mappings.organization_id, ''manager''::text) AS has_org_role)|(( SELECT has_org_role(connection_mappings.organization_id, ''manager''::text) AS has_org_role) AND ( SELECT connection_in_org(connection_mappings.connection_id, connection_mappings.organization_id) AS connection_in_org))';
  v_sl_old constant text :=
    E'connection_sync_log_admin_replay|w|true|authenticated|( SELECT has_org_role(connection_sync_log.organization_id, ''admin''::text) AS has_org_role)|(( SELECT has_org_role(connection_sync_log.organization_id, ''admin''::text) AS has_org_role) AND (status = ''pending''::text) AND ( SELECT connection_in_org(connection_sync_log.connection_id, connection_sync_log.organization_id) AS connection_in_org) AND ( SELECT outbox_event_in_org(connection_sync_log.outbox_event_id, connection_sync_log.organization_id) AS outbox_event_in_org))\nconnection_sync_log_select|r|true|authenticated|( SELECT is_org_member(connection_sync_log.organization_id) AS is_org_member)|-';
  v_ie_old constant text :=
    E'integration_endpoints_admin_all|*|true|authenticated|has_org_role(organization_id, ''admin''::text)|has_org_role(organization_id, ''admin''::text)';
  v_id_old constant text :=
    E'integration_deliveries_admin_read|r|true|authenticated|has_org_role(organization_id, ''admin''::text)|-';
  v_cs_old constant text :=
    E'carrier_shipments_select|r|true|authenticated|( SELECT is_org_member(carrier_shipments.organization_id) AS is_org_member)|-\ncarrier_shipments_write|*|true|authenticated|( SELECT has_org_role(carrier_shipments.organization_id, ''manager''::text) AS has_org_role)|( SELECT has_org_role(carrier_shipments.organization_id, ''manager''::text) AS has_org_role)';
  v_priv_want constant text := 'anon.carrier_shipments=tttt authenticated.carrier_shipments=tttt service_role.carrier_shipments=tttt anon.connection_mappings=tttt authenticated.connection_mappings=tttt service_role.connection_mappings=tttt anon.connection_sync_log=tttt authenticated.connection_sync_log=tttt service_role.connection_sync_log=tttt anon.integration_deliveries=tttt authenticated.integration_deliveries=tttt service_role.integration_deliveries=tttt anon.integration_endpoints=tttt authenticated.integration_endpoints=tttt service_role.integration_endpoints=tttt anon.org_connections=tttt authenticated.org_connections=tttt service_role.org_connections=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against.
  for r in
    select v.sig, v.want, v.definer, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_permission(uuid,text)',            'cc0accdad7e2fdf4f88aa82aa887e85f', true,  array['search_path=public']),
        ('public.rls_orgs_with_permission(text)',       'c346a5c3447b75be554030c0e505a497', true,  array['search_path=""']),
        ('public.connection_in_org(uuid,uuid)',         '6de7a0eb1d52ef748362d1342b974cfc', true,  array['search_path=public']),
        ('public.outbox_event_in_org(uuid,uuid)',       '209e415ef3a2fde8bfc5aff89fb8b49c', true,  array['search_path=public']),
        ('public.tg_org_connection_secret_set()',       '6a7866aa1b9f1b3b69142c80ed52d1e2', false, array['search_path=public'])
      ) v(sig, want, definer, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or r.prosecdef is distinct from r.definer or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s);', r.sig, r.got, r.prosecdef, r.owner);
    end if;
  end loop;
  -- The new function and trigger do not exist yet (a second run refuses here).
  if to_regprocedure('public.tg_org_connection_identity_fixed()') is not null then
    v_bad := v_bad || ' tg_org_connection_identity_fixed exists already;';
  end if;

  -- Row level security is on and not forced on the six tables; provider_id
  -- and status are NOT NULL (the rules compare them without a null branch).
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.org_connections'), ('public.connection_mappings'), ('public.connection_sync_log'),
                   ('public.integration_endpoints'), ('public.integration_deliveries'), ('public.carrier_shipments')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;
  if (select count(*) from pg_attribute a
       where (a.attrelid = to_regclass('public.org_connections') and a.attname = 'provider_id' and a.attnotnull)
          or (a.attrelid = to_regclass('public.connection_sync_log') and a.attname = 'status' and a.attnotnull)) <> 2 then
    v_bad := v_bad || ' provider_id or status is nullable;';
  end if;

  -- The rules of the six tables, deparsed in a block that is always undone,
  -- with search_path pinned inside it, so the text does not depend on the
  -- session's search_path and nothing the block locks outlives it. The same
  -- block counts the admin rows of role_default_permissions. Variables keep
  -- their values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname) as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.org_connections'), to_regclass('public.connection_mappings'),
                              to_regclass('public.connection_sync_log'), to_regclass('public.integration_endpoints'),
                              to_regclass('public.integration_deliveries'), to_regclass('public.carrier_shipments'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select count(*) into v_adm
      from public.role_default_permissions d
     where d.role = 'admin' and d.permission in ('integrations:manage', 'shipping:manage');
    raise exception using errcode = 'XX545', message = 'undo';
  exception when sqlstate 'XX545' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('org_connections', v_oc_old), ('connection_mappings', v_cm_old),
                   ('connection_sync_log', v_sl_old), ('integration_endpoints', v_ie_old),
                   ('integration_deliveries', v_id_old), ('carrier_shipments', v_cs_old)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' public.%s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The lock-out guard: the admin role holds both keys by default (the owner
  -- holds every key by role).
  if v_adm is distinct from 2 then
    v_bad := v_bad || format(' role_default_permissions drifted (admin rows of the two keys: %s);', v_adm);
  end if;

  -- The triggers of org_connections.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_priv
    from pg_trigger t
   where t.tgrelid = to_regclass('public.org_connections') and not t.tgisinternal;
  if v_priv is distinct from 'org_connections_set_updated_at:O,trg_zz_org_connections_organization_fixed:O,trg_zz_org_connections_secret_insert:O,trg_zz_org_connections_secret_update:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O' then
    v_bad := v_bad || format(' triggers drifted (org_connections: %s);', coalesce(v_priv, 'none'));
  end if;

  -- The privileges (this file changes none).
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t, r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('org_connections'), ('connection_mappings'), ('connection_sync_log'),
                 ('integration_endpoints'), ('integration_deliveries'), ('carrier_shipments')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's27b_preflight:%', v_bad using errcode = '55000', hint = 's27b_preflight';
  end if;
end
$pre545$;

-- The preflight's second part: authenticated may call each helper a rule
-- names (the rules run as the writer). The block above has found every one.
do $pre545$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_permission(uuid,text)',
    'public.rls_orgs_with_permission(text)',
    'public.connection_in_org(uuid,uuid)',
    'public.outbox_event_in_org(uuid,uuid)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's27b_preflight:%', v_bad using errcode = '55000', hint = 's27b_preflight';
  end if;
end
$pre545$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the six tables: ACCESS EXCLUSIVE (their rule statements, and the
--     trigger statement on org_connections);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock545$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.org_connections, public.connection_mappings, public.connection_sync_log,
                       public.integration_endpoints, public.integration_deliveries, public.carrier_shipments
        in access exclusive mode nowait;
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
end $lock545$;

-- ═══ 2a. org_connections ════════════════════════════════════════════════════
drop policy if exists org_connections_write on public.org_connections;

create policy org_connections_insert on public.org_connections
  for insert to authenticated
  with check (
    ( org_connections.provider_id = 'easypost'
      and org_connections.organization_id in ( select public.rls_orgs_with_permission('shipping:manage') ) )
    or ( org_connections.provider_id <> 'easypost'
         and org_connections.organization_id in ( select public.rls_orgs_with_permission('integrations:manage') ) )
  );

create policy org_connections_update on public.org_connections
  for update to authenticated
  using (
    ( org_connections.provider_id = 'easypost'
      and org_connections.organization_id in ( select public.rls_orgs_with_permission('shipping:manage') ) )
    or ( org_connections.provider_id <> 'easypost'
         and org_connections.organization_id in ( select public.rls_orgs_with_permission('integrations:manage') ) )
  )
  with check (
    ( org_connections.provider_id = 'easypost'
      and org_connections.organization_id in ( select public.rls_orgs_with_permission('shipping:manage') ) )
    or ( org_connections.provider_id <> 'easypost'
         and org_connections.organization_id in ( select public.rls_orgs_with_permission('integrations:manage') ) )
  );

-- ═══ 2b. connection_mappings and carrier_shipments ══════════════════════════
drop policy if exists connection_mappings_write on public.connection_mappings;
drop policy if exists carrier_shipments_write on public.carrier_shipments;

-- ═══ 2c. connection_sync_log ════════════════════════════════════════════════
drop policy if exists connection_sync_log_admin_replay on public.connection_sync_log;

create policy connection_sync_log_replay on public.connection_sync_log
  for update to authenticated
  using (
    -- Which rows may be re-queued: a failed export of an organization where
    -- the member holds either key.
    connection_sync_log.status in ('error', 'dead')
    and ( connection_sync_log.organization_id in ( select public.rls_orgs_with_permission('integrations:manage') )
          or connection_sync_log.organization_id in ( select public.rls_orgs_with_permission('shipping:manage') ) )
  )
  with check (
    -- CONJUNCT 1 of 4: the row is re-queued, nothing else.
    connection_sync_log.status = 'pending'

    -- CONJUNCT 2 of 4: the member holds either key in the entry's organization.
    and ( connection_sync_log.organization_id in ( select public.rls_orgs_with_permission('integrations:manage') )
          or connection_sync_log.organization_id in ( select public.rls_orgs_with_permission('shipping:manage') ) )

    -- CONJUNCTS 3 and 4 of 4 — RESTATED from 0465: the connection and the
    -- queued event are the entry's organization's, for every rank.
    and ( select public.connection_in_org(connection_sync_log.connection_id, connection_sync_log.organization_id) )
    and ( select public.outbox_event_in_org(connection_sync_log.outbox_event_id, connection_sync_log.organization_id) )
  );

-- ═══ 2d. integration_endpoints and integration_deliveries ═══════════════════
drop policy if exists integration_endpoints_admin_all on public.integration_endpoints;

create policy integration_endpoints_manage on public.integration_endpoints
  for all to authenticated
  using (
    integration_endpoints.organization_id in ( select public.rls_orgs_with_permission('integrations:manage') )
  )
  with check (
    integration_endpoints.organization_id in ( select public.rls_orgs_with_permission('integrations:manage') )
  );

drop policy if exists integration_deliveries_admin_read on public.integration_deliveries;

create policy integration_deliveries_select on public.integration_deliveries
  for select to authenticated
  using (
    integration_deliveries.organization_id in ( select public.rls_orgs_with_permission('integrations:manage') )
  );

-- ═══ 3. tg_org_connection_identity_fixed and its trigger ════════════════════
-- tg_organization_id_fixed's form (0462). SECURITY INVOKER: current_user is
-- the caller. The search_path is empty: the body names no relation.
create or replace function public.tg_org_connection_identity_fixed()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    raise exception 'A connection keeps its id and its provider.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

-- No role needs EXECUTE: a trigger function fires without it.
revoke all on function public.tg_org_connection_identity_fixed() from public, anon, authenticated, service_role;

-- Named so it sorts after org_connections_set_updated_at and with 0463's and
-- 0465's trg_zz_* triggers, before 0393's zzz_deleted_users_*.
create or replace trigger trg_zz_org_connections_identity_fixed
  before update on public.org_connections
  for each row
  when (new.id is distinct from old.id or new.provider_id is distinct from old.provider_id)
  execute function public.tg_org_connection_identity_fixed();

-- ═══ 4. Comments ════════════════════════════════════════════════════════════
comment on policy org_connections_insert on public.org_connections is
  '0545: a member who holds shipping:manage inserts the easypost connection row, and one who holds integrations:manage the row of any other provider (has_permission, no role floor).';
comment on policy org_connections_update on public.org_connections is
  '0545: the same term for the row before and after the update. No DELETE rule: nobody signed in deletes a connection row.';
comment on policy connection_sync_log_replay on public.connection_sync_log is
  '0545: a member who holds integrations:manage or shipping:manage sets a failed (error or dead) sync log entry back to pending; WITH CHECK also keeps 0465''s connection_in_org and outbox_event_in_org terms.';
comment on policy integration_endpoints_manage on public.integration_endpoints is
  '0545: a member who holds integrations:manage reads and writes the organization''s webhook endpoints.';
comment on policy integration_deliveries_select on public.integration_deliveries is
  '0545: a member who holds integrations:manage reads the organization''s webhook deliveries.';
comment on function public.tg_org_connection_identity_fixed() is
  '0545: for authenticated and anon, refuses an update that changes a connection''s id or provider_id (42501). Every other role passes.';
comment on trigger trg_zz_org_connections_identity_fixed on public.org_connections is
  '0545: tg_org_connection_identity_fixed, bound when id or provider_id changes.';

-- ═══ 5. Post-check ══════════════════════════════════════════════════════════
do $post545$
declare
  v_bad     text := '';
  v_found   jsonb := '{}'::jsonb;
  v_priv    text;
  r         record;
  v_oc_new constant text :=
    E'org_connections_insert|a|true|authenticated|-|(((provider_id = ''easypost''::text) AND (organization_id IN ( SELECT rls_orgs_with_permission(''shipping:manage''::text) AS rls_orgs_with_permission))) OR ((provider_id <> ''easypost''::text) AND (organization_id IN ( SELECT rls_orgs_with_permission(''integrations:manage''::text) AS rls_orgs_with_permission))))\norg_connections_select|r|true|authenticated|( SELECT is_org_member(org_connections.organization_id) AS is_org_member)|-\norg_connections_update|w|true|authenticated|(((provider_id = ''easypost''::text) AND (organization_id IN ( SELECT rls_orgs_with_permission(''shipping:manage''::text) AS rls_orgs_with_permission))) OR ((provider_id <> ''easypost''::text) AND (organization_id IN ( SELECT rls_orgs_with_permission(''integrations:manage''::text) AS rls_orgs_with_permission))))|(((provider_id = ''easypost''::text) AND (organization_id IN ( SELECT rls_orgs_with_permission(''shipping:manage''::text) AS rls_orgs_with_permission))) OR ((provider_id <> ''easypost''::text) AND (organization_id IN ( SELECT rls_orgs_with_permission(''integrations:manage''::text) AS rls_orgs_with_permission))))';
  v_cm_new constant text :=
    E'connection_mappings_select|r|true|authenticated|( SELECT is_org_member(connection_mappings.organization_id) AS is_org_member)|-';
  v_sl_new constant text :=
    E'connection_sync_log_replay|w|true|authenticated|((status = ANY (ARRAY[''error''::text, ''dead''::text])) AND ((organization_id IN ( SELECT rls_orgs_with_permission(''integrations:manage''::text) AS rls_orgs_with_permission)) OR (organization_id IN ( SELECT rls_orgs_with_permission(''shipping:manage''::text) AS rls_orgs_with_permission))))|((status = ''pending''::text) AND ((organization_id IN ( SELECT rls_orgs_with_permission(''integrations:manage''::text) AS rls_orgs_with_permission)) OR (organization_id IN ( SELECT rls_orgs_with_permission(''shipping:manage''::text) AS rls_orgs_with_permission))) AND ( SELECT connection_in_org(connection_sync_log.connection_id, connection_sync_log.organization_id) AS connection_in_org) AND ( SELECT outbox_event_in_org(connection_sync_log.outbox_event_id, connection_sync_log.organization_id) AS outbox_event_in_org))\nconnection_sync_log_select|r|true|authenticated|( SELECT is_org_member(connection_sync_log.organization_id) AS is_org_member)|-';
  v_ie_new constant text :=
    E'integration_endpoints_manage|*|true|authenticated|(organization_id IN ( SELECT rls_orgs_with_permission(''integrations:manage''::text) AS rls_orgs_with_permission))|(organization_id IN ( SELECT rls_orgs_with_permission(''integrations:manage''::text) AS rls_orgs_with_permission))';
  v_id_new constant text :=
    E'integration_deliveries_select|r|true|authenticated|(organization_id IN ( SELECT rls_orgs_with_permission(''integrations:manage''::text) AS rls_orgs_with_permission))|-';
  v_cs_new constant text :=
    E'carrier_shipments_select|r|true|authenticated|( SELECT is_org_member(carrier_shipments.organization_id) AS is_org_member)|-';
  v_priv_want constant text := 'anon.carrier_shipments=tttt authenticated.carrier_shipments=tttt service_role.carrier_shipments=tttt anon.connection_mappings=tttt authenticated.connection_mappings=tttt service_role.connection_mappings=tttt anon.connection_sync_log=tttt authenticated.connection_sync_log=tttt service_role.connection_sync_log=tttt anon.integration_deliveries=tttt authenticated.integration_deliveries=tttt service_role.integration_deliveries=tttt anon.integration_endpoints=tttt authenticated.integration_endpoints=tttt service_role.integration_endpoints=tttt anon.org_connections=tttt authenticated.org_connections=tttt service_role.org_connections=tttt';
begin
  -- The rules: the new text on the six tables.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname) as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.org_connections'), to_regclass('public.connection_mappings'),
                              to_regclass('public.connection_sync_log'), to_regclass('public.integration_endpoints'),
                              to_regclass('public.integration_deliveries'), to_regclass('public.carrier_shipments'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    raise exception using errcode = 'XX545', message = 'undo';
  exception when sqlstate 'XX545' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('org_connections', v_oc_new), ('connection_mappings', v_cm_new),
                   ('connection_sync_log', v_sl_new), ('integration_endpoints', v_ie_new),
                   ('integration_deliveries', v_id_new), ('carrier_shipments', v_cs_new)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' public.%s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polname in ('org_connections_insert', 'org_connections_update', 'connection_sync_log_replay',
                             'integration_endpoints_manage', 'integration_deliveries_select')
         and obj_description(pol.oid, 'pg_policy') like '0545:%') <> 5 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The function: invoker, plpgsql, empty search_path, owner postgres, no
  -- EXECUTE for any API role or public.
  if not exists (
       select 1 from pg_proc p
        where p.oid = to_regprocedure('public.tg_org_connection_identity_fixed()')
          and not p.prosecdef and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
          and p.proconfig = array['search_path=""']
          and pg_get_userbyid(p.proowner) = 'postgres'
          and obj_description(p.oid, 'pg_proc') like '0545:%') then
    v_bad := v_bad || ' tg_org_connection_identity_fixed drifted;';
  end if;

  -- The helpers, unchanged.
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got
      from (values
        ('public.has_permission(uuid,text)',            'cc0accdad7e2fdf4f88aa82aa887e85f'),
        ('public.rls_orgs_with_permission(text)',       'c346a5c3447b75be554030c0e505a497'),
        ('public.connection_in_org(uuid,uuid)',         '6de7a0eb1d52ef748362d1342b974cfc'),
        ('public.outbox_event_in_org(uuid,uuid)',       '209e415ef3a2fde8bfc5aff89fb8b49c'),
        ('public.tg_org_connection_secret_set()',       '6a7866aa1b9f1b3b69142c80ed52d1e2')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.got <> r.want then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- Row level security is enabled and not forced on the six tables.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.org_connections'), ('public.connection_mappings'), ('public.connection_sync_log'),
                   ('public.integration_endpoints'), ('public.integration_deliveries'), ('public.carrier_shipments')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The triggers of org_connections: the six that must be present and the new one, each
  -- enabled, and the new one BEFORE UPDATE FOR EACH ROW.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_priv
    from pg_trigger t
   where t.tgrelid = to_regclass('public.org_connections') and not t.tgisinternal;
  if v_priv is distinct from 'org_connections_set_updated_at:O,trg_zz_org_connections_identity_fixed:O,trg_zz_org_connections_organization_fixed:O,trg_zz_org_connections_secret_insert:O,trg_zz_org_connections_secret_update:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'
     or (select count(*) from pg_trigger t
          where t.tgrelid = to_regclass('public.org_connections')
            and t.tgname = 'trg_zz_org_connections_identity_fixed'
            and t.tgfoid = to_regprocedure('public.tg_org_connection_identity_fixed()')
            and (t.tgtype & 1) = 1 and (t.tgtype & 2) = 2 and (t.tgtype & 16) = 16 and (t.tgtype & (4 | 8 | 32)) = 0
            and t.tgqual is not null
            and obj_description(t.oid, 'pg_trigger') like '0545:%') <> 1 then
    v_bad := v_bad || format(' triggers drifted (org_connections: %s);', coalesce(v_priv, 'none'));
  end if;

  -- The privileges, unchanged.
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t, r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('org_connections'), ('connection_mappings'), ('connection_sync_log'),
                 ('integration_endpoints'), ('integration_deliveries'), ('carrier_shipments')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's27b_postcheck:%', v_bad using errcode = '55000', hint = 's27b_postcheck';
  end if;
end
$post545$;

-- The function's EXECUTE grants, in a block of their own: no API role may run
-- the trigger function; the three helpers stay callable by authenticated.
do $post545b$
begin
  if has_function_privilege('anon', 'public.tg_org_connection_identity_fixed()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_org_connection_identity_fixed()', 'execute')
     or has_function_privilege('service_role', 'public.tg_org_connection_identity_fixed()', 'execute')
     or not has_function_privilege('authenticated', 'public.rls_orgs_with_permission(text)', 'execute')
     or not has_function_privilege('authenticated', 'public.connection_in_org(uuid,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.outbox_event_in_org(uuid,uuid)', 'execute') then
    raise exception 's27b_postcheck: function EXECUTE grants drifted;'
      using errcode = '55000', hint = 's27b_postcheck';
  end if;
end
$post545b$;

reset lock_timeout;
