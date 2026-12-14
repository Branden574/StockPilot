-- 0619_portal_rows_reference_own_organization.sql
--
-- The write rules of the customer-portal tables ask that each row they name
-- belongs to the organization of the row. Three row level security rules are
-- restated (ALTER POLICY, whole, in USING and in WITH CHECK): customers_write,
-- price_list_items_write and customer_catalog_write. No row of any table
-- changes, and no table, column, trigger, function, grant or privilege is
-- created, changed or dropped.
--
-- ── THE RULE ──────────────────────────────────────────────────────────────
-- A row written to these tables names other rows by id. The new row of every
-- insert and update must name rows of the organization the row belongs to:
--   customers          price_list_id (when set) is a price list of the
--                      customer's own organization;
--   price_list_items   item_id is an item of the organization of the price
--                      list the row sits in (item_in_org, the helper of 0261
--                      that 0201 to 0206 and 0567 use);
--   customer_catalog   item_id is an item of the organization of the customer
--                      the row sits in (item_in_org).
-- The terms are in WITH CHECK only. USING is restated word for word, so a row
-- that already names another organization can still be seen and removed by
-- the people who could remove it before; a change to it is judged by the new
-- terms.
--
-- customer_users is deliberately not changed. Its only reference to a row of
-- the organization is the customer the row sits in, which its rule already
-- reads through the customer; its other columns name accounts, which belong to
-- no organization; and 0568 left the member-facing roles no INSERT and no
-- UPDATE privilege on it, so no write that a rule of this file could judge
-- reaches it. This file pins the rule as it is (preflight and post-check).
--
-- The price list term of customers is written inline as an EXISTS on
-- public.price_lists and not as a helper: no helper for a price list exists,
-- and none is created here. The EXISTS reads price_lists under the writer's own
-- rules (price_lists_select: a member of the organization), and the writer
-- already holds the manager role or customers:manage in that organization.
-- Because the term depends on that read rule, the preflight and the post-check
-- pin price_lists_select too.
--
-- Callers checked (every writer of the four tables): apps/web
-- CustomersService create and update (the price list is read in the active
-- organization first, assertPriceListInOrg), setPrice and addCatalogItem (both
-- parents read in the active organization first), removePrice, removeCatalogItem
-- and removeUser (deletes), setStatus (status only), inviteUser (service role),
-- the portal's acceptance stamp (service role); apps/mobile only reads; no
-- database function writes any of the four tables (the order and return
-- functions of 0396 and 0413 only read customers and customer_catalog); the
-- organization-fixed trigger of 0463 keeps customers.organization_id as it was.
-- Every one writes references of the row's own organization, so no write the
-- apps make is refused.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s150_preflight, nothing
--      applied) unless the helpers the rules call are the bodies this file
--      was written against (md5 of prosrc), SECURITY DEFINER, owned by
--      postgres, with the search_path set; row level security is on and not
--      forced on the five tables and on inventory_items; each of the five
--      tables holds exactly the rules this file restates or keeps (the write
--      rule in full text, the others by name); the triggers and the privileges
--      of the five tables are as expected; admin and manager are exactly the
--      roles that hold customers:manage by default (so the change cannot leave
--      a default role without it); and no existing price list item, catalog
--      entry or customer names a row of another organization (a count above
--      zero stops the file for a decision; rows are never changed by it).
--      A second run stops here, because the rules are no longer the ones it
--      restates.
--   1. The lock prelude (LOCKS below).
--   2. The three statements, then their comments.
--   3. Post-check (55000, hint s150_postcheck): the five tables hold exactly
--      the new rules, the helpers, triggers and privileges are unchanged, and
--      the three comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- ALTER POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on public.customers,
-- public.price_list_items and public.customer_catalog and, through supautils
-- (image 17.6.1.166), ACCESS EXCLUSIVE on every existing table
-- supautils.policy_grants lists for this role (auth, storage and realtime
-- tables, auth.users and auth.sessions among them), as 0514 and later files
-- measured. The new customers rule reads public.price_lists, which the parser
-- opens ACCESS SHARE until the commit; the preflight deparses the rules inside
-- a block that is always undone, whose first statement takes ACCESS SHARE
-- NOWAIT on the tables it opens, so it ends holding no table lock. The prelude
-- takes all the locks at once, NOWAIT, retrying up to 40 times with a 50 to
-- 150 ms pause that holds nothing, and no later statement takes a new table
-- lock: the file never waits while holding one, so it cannot deadlock. From the
-- prelude to the commit (ms), reads of the locked tables, sign-ins, token
-- refreshes and storage and realtime requests wait for the hold. lock_timeout
-- 900ms bounds anything unforeseen. scripts/db-concurrency/
-- 0619_migration_lock_footprint.sh measures all of this. The file holds no
-- trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s150_preflight or s150_postcheck: drift, a second run, or a row
-- the new rules would not accept; nothing applied. 55P03: busy after 40
-- attempts, or the 900 ms cap; nothing applied, run it again. Never 40001 or
-- 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against the stack at 0616). The number
-- appears in no function body or pinned text: the test finds the recorded
-- statements by the migration's name.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s150$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_names    jsonb := '{}'::jsonb;
  v_defaults text;
  v_trig     text;
  v_priv     text;
  v_cross    text;
  r          record;
  -- The write rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_customers_old constant text := $q$customers_write|*|true|public|(( SELECT has_org_role(customers.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(customers.organization_id, 'customers:manage'::text) AS has_permission))|(( SELECT has_org_role(customers.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(customers.organization_id, 'customers:manage'::text) AS has_permission))$q$;
  v_items_old constant text := $q$price_list_items_write|*|true|public|(EXISTS ( SELECT 1
   FROM price_lists pl
  WHERE ((pl.id = price_list_items.price_list_id) AND (( SELECT has_org_role(pl.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(pl.organization_id, 'customers:manage'::text) AS has_permission)))))|(EXISTS ( SELECT 1
   FROM price_lists pl
  WHERE ((pl.id = price_list_items.price_list_id) AND (( SELECT has_org_role(pl.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(pl.organization_id, 'customers:manage'::text) AS has_permission)))))$q$;
  v_catalog_old constant text := $q$customer_catalog_write|*|true|public|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_catalog.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_catalog.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))$q$;
  v_pl_sel constant text := $q$price_lists_select|r|true|public|( SELECT is_org_member(price_lists.organization_id) AS is_org_member)|-$q$;
  v_users_old constant text := $q$customer_users_write|*|true|public|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_users.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_users.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))$q$;
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the five tables, as the catalog reports them.
  v_priv_want constant text :=
    'anon.customer_catalog=tttt authenticated.customer_catalog=tttt service_role.customer_catalog=tttt '
    'anon.customer_users=tfft authenticated.customer_users=tfft service_role.customer_users=tttt '
    'anon.customers=tttt authenticated.customers=tttt service_role.customers=tttt '
    'anon.price_list_items=tttt authenticated.price_list_items=tttt service_role.price_list_items=tttt '
    'anon.price_lists=tttt authenticated.price_lists=tttt service_role.price_lists=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against,
  -- definer, owned by postgres, the search_path they were written with. That
  -- authenticated may call them is checked in the next block, which reads no
  -- catalog table.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',   '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)', 'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',       '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.item_in_org(uuid,uuid)',    '28a1ed8cd1c2adec840215fd94ed5db1', '{search_path=public}')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
          or r.gotcfg is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.gotcfg);
    end if;
  end loop;

  -- Row level security is on and not forced on the five tables, and on the
  -- table the item helper reads.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.customers'), ('public.price_lists'), ('public.price_list_items'),
                   ('public.customer_users'), ('public.customer_catalog'), ('public.inventory_items')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The write rules, deparsed in a block that is always undone, with
  -- search_path pinned inside it, so the text does not depend on the session's
  -- search_path and nothing the block locks outlives it. The same block lists
  -- the rule names of each table, reads the roles that hold customers:manage
  -- by default, and counts the rows that name another organization. Variables
  -- keep their values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    -- Deparsing a rule opens its table (ACCESS SHARE until this block is
    -- undone). Take the tables NOWAIT first, so that a table held ACCESS
    -- EXCLUSIVE by someone else fails this block at once (55P03, nothing
    -- applied) and the file never waits here holding a lock on another one.
    lock table only public.customers, public.price_lists, public.price_list_items,
                    public.customer_users, public.customer_catalog, public.inventory_items
      in access share mode nowait;
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                        E'\n' order by pol.polname collate "C") as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.customers'), to_regclass('public.price_lists'),
                              to_regclass('public.price_list_items'), to_regclass('public.customer_catalog'),
                              to_regclass('public.customer_users'))
         and ((pol.polname like '%\_write' and pol.polrelid <> to_regclass('public.price_lists'))
              or pol.polname = 'price_lists_select')
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || ':' || pol.polcmd::text || ':' || pol.polpermissive::text,
                        ',' order by pol.polname collate "C") as nm
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.customers'), to_regclass('public.price_lists'),
                              to_regclass('public.price_list_items'), to_regclass('public.customer_users'),
                              to_regclass('public.customer_catalog'))
         and pol.polname not like 'aal2\_gate%'
       group by c.relname
    loop
      v_names := v_names || jsonb_build_object(r.tbl, r.nm);
    end loop;
    select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
      into v_defaults
      from (select permission, string_agg(role, ',' order by role collate "C") as roles
              from public.role_default_permissions
             where permission = 'customers:manage'
             group by permission) d;
    select (select count(*) from public.price_list_items pli
              join public.price_lists pl on pl.id = pli.price_list_id
              join public.inventory_items it on it.id = pli.item_id
             where it.organization_id <> pl.organization_id)::text
           || '/' ||
           (select count(*) from public.customer_catalog cc
              join public.customers cu on cu.id = cc.customer_id
              join public.inventory_items it on it.id = cc.item_id
             where it.organization_id <> cu.organization_id)::text
           || '/' ||
           (select count(*) from public.customers cu
              join public.price_lists pl on pl.id = cu.price_list_id
             where pl.organization_id <> cu.organization_id)::text
      into v_cross;
    raise exception using errcode = 'XS150', message = 'undo';
  exception when sqlstate 'XS150' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('customers', v_customers_old), ('price_list_items', v_items_old),
                   ('customer_catalog', v_catalog_old), ('customer_users', v_users_old),
                   ('price_lists', v_pl_sel)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;
  -- The rules of each table by name, command and kind, the session rule
  -- (aal2_gate) left out: the read rule and the write rule (every table of the
  -- five holds exactly these two besides it), so an extra or a missing rule
  -- stops the file.
  for r in
    select v.tbl, v.want
      from (values
        ('customers',        'customers_select:r:true,customers_write:*:true'),
        ('price_lists',      'price_lists_select:r:true,price_lists_write:*:true'),
        ('price_list_items', 'price_list_items_select:r:true,price_list_items_write:*:true'),
        ('customer_users',   'customer_users_select:r:true,customer_users_write:*:true'),
        ('customer_catalog', 'customer_catalog_select:r:true,customer_catalog_write:*:true')
      ) v(tbl, want)
  loop
    if (v_names ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(rule_names) drifted (found %s);', r.tbl, coalesce(v_names ->> r.tbl, 'none'));
    end if;
  end loop;

  -- The lock-out guard: admin and manager hold customers:manage by default,
  -- and the owner has no default row of its own (it holds every permission by
  -- role). The rules ask this permission, so a different set would change who
  -- keeps it.
  if v_defaults is distinct from 'customers:manage=admin,manager' then
    v_bad := v_bad || format(' role_default_permissions drifted (customers:manage defaults %s);',
                             coalesce(v_defaults, 'none'));
  end if;

  -- The rows that already name another organization: none expected. This file
  -- changes no row; a count above zero is a decision for a person.
  if v_cross is distinct from '0/0/0' then
    v_bad := v_bad || format(' existing_rows exists (price_list_items, customer_catalog, customers: %s);', v_cross);
  end if;

  -- The triggers of the five tables.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.customers', 'trg_customers_updated_at:O,trg_zz_customers_organization_fixed:O,trg_zz_record_customer_changed:O'),
        ('public.price_lists', 'trg_price_lists_updated_at:O'),
        ('public.price_list_items', null),
        ('public.customer_users', 'trg_customer_users_server_stamps:O'),
        ('public.customer_catalog', null)
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_trig := coalesce(v_trig, '') || format(' %s: %s;', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
  end if;

  -- The privileges (this file changes none).
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('customers'), ('price_lists'), ('price_list_items'), ('customer_users'), ('customer_catalog')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's150_preflight:%', v_bad using errcode = '55000', hint = 's150_preflight';
  end if;
end
$pre_s150$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre_s150$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.has_permission(uuid,text)',
    'public.is_org_member(uuid)',
    'public.item_in_org(uuid,uuid)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's150_preflight:%', v_bad using errcode = '55000', hint = 's150_preflight';
  end if;
end
$pre_s150$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.price_lists: ACCESS SHARE (the parser opens it for the new
--     customers rule);
--   * public.customers, public.price_list_items and public.customer_catalog:
--     ACCESS EXCLUSIVE (their rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s150$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.price_lists in access share mode nowait;
      lock table only public.customers, public.price_list_items, public.customer_catalog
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
end $lock_s150$;

-- ═══ 2a. customers ══════════════════════════════════════════════════════════
-- USING is the rule as it was. WITH CHECK is the rule as it was and, in
-- addition, the price list the customer names (when it names one) is a price
-- list of the customer's own organization.
alter policy customers_write on public.customers
  using (
    ( select public.has_org_role(customers.organization_id, 'manager') )
    or ( select public.has_permission(customers.organization_id, 'customers:manage') )
  )
  with check (
    (
      ( select public.has_org_role(customers.organization_id, 'manager') )
      or ( select public.has_permission(customers.organization_id, 'customers:manage') )
    )
    and (
      customers.price_list_id is null
      or exists (
        select 1 from public.price_lists pl
        where pl.id = customers.price_list_id
          and pl.organization_id = customers.organization_id
      )
    )
  );

-- ═══ 2b. price_list_items ═══════════════════════════════════════════════════
-- The item the row names is an item of the organization of its price list.
alter policy price_list_items_write on public.price_list_items
  using (exists (
    select 1 from public.price_lists pl
    where pl.id = price_list_items.price_list_id
      and (
        ( select public.has_org_role(pl.organization_id, 'manager') )
        or ( select public.has_permission(pl.organization_id, 'customers:manage') )
      )
  ))
  with check (exists (
    select 1 from public.price_lists pl
    where pl.id = price_list_items.price_list_id
      and (
        ( select public.has_org_role(pl.organization_id, 'manager') )
        or ( select public.has_permission(pl.organization_id, 'customers:manage') )
      )
      and ( select public.item_in_org(price_list_items.item_id, pl.organization_id) )
  ));

-- ═══ 2c. customer_catalog ═══════════════════════════════════════════════════
-- The item the row names is an item of the organization of its customer.
alter policy customer_catalog_write on public.customer_catalog
  using (exists (
    select 1 from public.customers cu
    where cu.id = customer_catalog.customer_id
      and (
        ( select public.has_org_role(cu.organization_id, 'manager') )
        or ( select public.has_permission(cu.organization_id, 'customers:manage') )
      )
  ))
  with check (exists (
    select 1 from public.customers cu
    where cu.id = customer_catalog.customer_id
      and (
        ( select public.has_org_role(cu.organization_id, 'manager') )
        or ( select public.has_permission(cu.organization_id, 'customers:manage') )
      )
      and ( select public.item_in_org(customer_catalog.item_id, cu.organization_id) )
  ));

-- ═══ 2d. Comments ═══════════════════════════════════════════════════════════
comment on policy customers_write on public.customers is
  'S150: a manager, or a member who holds customers:manage, writes customers of their organization; the price list a customer names is a price list of that organization.';
comment on policy price_list_items_write on public.price_list_items is
  'S150: a manager, or a member who holds customers:manage, writes the prices of a price list of their organization; the item a price names is an item of that organization.';
comment on policy customer_catalog_write on public.customer_catalog is
  'S150: a manager, or a member who holds customers:manage, writes the catalog entries of a customer of their organization; the item an entry names is an item of that organization.';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_s150$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_names    jsonb := '{}'::jsonb;
  v_trig     text;
  v_priv     text;
  r          record;
  v_customers_new constant text := $q$customers_write|*|true|public|(( SELECT has_org_role(customers.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(customers.organization_id, 'customers:manage'::text) AS has_permission))|((( SELECT has_org_role(customers.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(customers.organization_id, 'customers:manage'::text) AS has_permission)) AND ((price_list_id IS NULL) OR (EXISTS ( SELECT 1
   FROM price_lists pl
  WHERE ((pl.id = customers.price_list_id) AND (pl.organization_id = customers.organization_id))))))$q$;
  v_items_new constant text := $q$price_list_items_write|*|true|public|(EXISTS ( SELECT 1
   FROM price_lists pl
  WHERE ((pl.id = price_list_items.price_list_id) AND (( SELECT has_org_role(pl.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(pl.organization_id, 'customers:manage'::text) AS has_permission)))))|(EXISTS ( SELECT 1
   FROM price_lists pl
  WHERE ((pl.id = price_list_items.price_list_id) AND (( SELECT has_org_role(pl.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(pl.organization_id, 'customers:manage'::text) AS has_permission)) AND ( SELECT item_in_org(price_list_items.item_id, pl.organization_id) AS item_in_org))))$q$;
  v_catalog_new constant text := $q$customer_catalog_write|*|true|public|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_catalog.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_catalog.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)) AND ( SELECT item_in_org(customer_catalog.item_id, cu.organization_id) AS item_in_org))))$q$;
  v_pl_sel constant text := $q$price_lists_select|r|true|public|( SELECT is_org_member(price_lists.organization_id) AS is_org_member)|-$q$;
  v_users_old constant text := $q$customer_users_write|*|true|public|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_users.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_users.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))$q$;
  v_priv_want constant text :=
    'anon.customer_catalog=tttt authenticated.customer_catalog=tttt service_role.customer_catalog=tttt '
    'anon.customer_users=tfft authenticated.customer_users=tfft service_role.customer_users=tttt '
    'anon.customers=tttt authenticated.customers=tttt service_role.customers=tttt '
    'anon.price_list_items=tttt authenticated.price_list_items=tttt service_role.price_list_items=tttt '
    'anon.price_lists=tttt authenticated.price_lists=tttt service_role.price_lists=tttt';
begin
  -- The write rules: the new text only (customer_users unchanged).
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                        E'\n' order by pol.polname collate "C") as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.customers'), to_regclass('public.price_lists'),
                              to_regclass('public.price_list_items'), to_regclass('public.customer_catalog'),
                              to_regclass('public.customer_users'))
         and ((pol.polname like '%\_write' and pol.polrelid <> to_regclass('public.price_lists'))
              or pol.polname = 'price_lists_select')
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || ':' || pol.polcmd::text || ':' || pol.polpermissive::text,
                        ',' order by pol.polname collate "C") as nm
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.customers'), to_regclass('public.price_lists'),
                              to_regclass('public.price_list_items'), to_regclass('public.customer_users'),
                              to_regclass('public.customer_catalog'))
         and pol.polname not like 'aal2\_gate%'
       group by c.relname
    loop
      v_names := v_names || jsonb_build_object(r.tbl, r.nm);
    end loop;
    raise exception using errcode = 'XS150', message = 'undo';
  exception when sqlstate 'XS150' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('customers', v_customers_new), ('price_list_items', v_items_new),
                   ('customer_catalog', v_catalog_new), ('customer_users', v_users_old),
                   ('price_lists', v_pl_sel)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;
  for r in
    select v.tbl, v.want
      from (values
        ('customers',        'customers_select:r:true,customers_write:*:true'),
        ('price_lists',      'price_lists_select:r:true,price_lists_write:*:true'),
        ('price_list_items', 'price_list_items_select:r:true,price_list_items_write:*:true'),
        ('customer_users',   'customer_users_select:r:true,customer_users_write:*:true'),
        ('customer_catalog', 'customer_catalog_select:r:true,customer_catalog_write:*:true')
      ) v(tbl, want)
  loop
    if (v_names ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(rule_names) drifted (found %s);', r.tbl, coalesce(v_names ->> r.tbl, 'none'));
    end if;
  end loop;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid in (to_regclass('public.customers'), to_regclass('public.price_list_items'),
                              to_regclass('public.customer_catalog'))
         and obj_description(pol.oid, 'pg_policy') like 'S150:%') <> 3 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers, unchanged.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',   '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)', 'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',       '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.item_in_org(uuid,uuid)',    '28a1ed8cd1c2adec840215fd94ed5db1', '{search_path=public}')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
       or r.gotcfg is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- Row level security as before.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.customers'), ('public.price_lists'), ('public.price_list_items'),
                   ('public.customer_users'), ('public.customer_catalog'), ('public.inventory_items')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The triggers, as before.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.customers', 'trg_customers_updated_at:O,trg_zz_customers_organization_fixed:O,trg_zz_record_customer_changed:O'),
        ('public.price_lists', 'trg_price_lists_updated_at:O'),
        ('public.price_list_items', null),
        ('public.customer_users', 'trg_customer_users_server_stamps:O'),
        ('public.customer_catalog', null)
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_trig := coalesce(v_trig, '') || format(' %s: %s;', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
  end if;

  -- The privileges, as before.
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('customers'), ('price_lists'), ('price_list_items'), ('customer_users'), ('customer_catalog')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's150_postcheck:%', v_bad using errcode = '55000', hint = 's150_postcheck';
  end if;
end
$post_s150$;

reset lock_timeout;
