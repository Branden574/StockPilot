-- supabase/tests/0619_portal_rows_reference_own_organization.test.sql
-- Proves migration 0619 (customer-portal rows name rows of their own
-- organization).
--
-- A price list item names an item, a catalog entry names an item, and a
-- customer names a price list. The new row of every insert and update names a
-- row of the organization of the row it belongs to (the price list of the
-- item, the customer of the entry, the customer itself). Reads, every grant
-- and every trigger are unchanged; the rule of customer_users is unchanged.
--
-- PART K  (K1-K8)    Kept working: every default role that writes today
--                    (owner, admin, manager, a member granted customers:manage
--                    for the person, a live Act-as seat), a manager of two
--                    organizations naming rows of each in its own place, and
--                    the service role, over all nine write shapes.
-- PART R  (R1-R6)    Refused as before: viewer, staff without the permission,
--                    a manager of another organization, a non-member, anon, an
--                    expired Act-as seat.
-- PART C  (C1-C4)    Names of another organization (item, price list,
--                    customer) are refused for a manager of one organization
--                    and for a manager of both; own names land.
-- PART L  (L1-L4)    Rows that already name another organization: still
--                    readable and removable, a change to them is judged by the
--                    new terms, and the way out (clearing the price list) lands.
-- PART S  (S1-S3)    Reads are unchanged.
-- PART U  (U1-U3)    customer_users: no insert or update privilege, delete by
--                    the same people as before, rule text unchanged.
-- PART T  (T1-T6)    The rules as the catalog deparses them, rule names,
--                    helpers, triggers, grants, comments.
-- PART P  (P0-P9)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X11)   Mutation controls: each term and clause is the one that
--                    refuses (every mutant is built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace a1500000. Run via `supabase test db` after `supabase db reset`.

-- Re-pinned by 0622: the replays drop 0622's trigger first (undone), and T6 lists it.
begin;
select plan(59);

\set orgA  '\'a1500000-0000-4000-8000-00000000000a\''
\set orgB  '\'a1500000-0000-4000-8000-00000000000b\''
\set u_own '\'a1500000-0000-4000-8000-0000000000a1\''
\set u_adm '\'a1500000-0000-4000-8000-0000000000a2\''
\set u_mgr '\'a1500000-0000-4000-8000-0000000000a3\''
\set u_stg '\'a1500000-0000-4000-8000-0000000000a4\''
\set u_st  '\'a1500000-0000-4000-8000-0000000000a5\''
\set u_vw  '\'a1500000-0000-4000-8000-0000000000a6\''
\set u_liv '\'a1500000-0000-4000-8000-0000000000a7\''
\set u_exp '\'a1500000-0000-4000-8000-0000000000a8\''
\set u_mab '\'a1500000-0000-4000-8000-0000000000a9\''
\set u_mb  '\'a1500000-0000-4000-8000-0000000000b1\''
\set u_non '\'a1500000-0000-4000-8000-0000000000e1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s150.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_adm, :u_mgr, :u_stg, :u_st, :u_vw, :u_liv, :u_exp, :u_mab, :u_mb, :u_non]::uuid[])
       with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S150 Org A', 's150-org-a'), (:orgB, 'S150 Org B', 's150-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()), (:orgA, :u_adm, 'admin', now()), (:orgA, :u_mgr, 'manager', now()),
  (:orgA, :u_stg, 'staff', now()), (:orgA, :u_st, 'staff', now()), (:orgA, :u_vw, 'viewer', now()),
  (:orgA, :u_mab, 'manager', now()), (:orgB, :u_mab, 'manager', now()),
  (:orgB, :u_mb, 'manager', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_stg, 'customers:manage', true);

-- Per organization: a warehouse, three items, two price lists, two customers,
-- two prices on the first list and two catalog entries on the first customer.
create temp table fx (org uuid, wh uuid, i1 uuid, i2 uuid, i3 uuid, pl1 uuid, pl2 uuid, c1 uuid, c2 uuid);
insert into fx
select o.org, md5('s150-wh-' || o.org)::uuid, md5('s150-i1-' || o.org)::uuid, md5('s150-i2-' || o.org)::uuid,
       md5('s150-i3-' || o.org)::uuid, md5('s150-pl1-' || o.org)::uuid, md5('s150-pl2-' || o.org)::uuid,
       md5('s150-c1-' || o.org)::uuid, md5('s150-c2-' || o.org)::uuid
  from (values (:orgA::uuid), (:orgB::uuid)) o(org);
insert into public.warehouses (id, organization_id, name, code)
select wh, org, 'S150 Depot ' || right(org::text, 1), 'S150' || right(org::text, 1) from fx;
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type)
select i1, org, wh, 'S150-1' || right(org::text, 1), 'S150 One ' || right(org::text, 1), 0, 'active', 'none' from fx
union all select i2, org, wh, 'S150-2' || right(org::text, 1), 'S150 Two ' || right(org::text, 1), 0, 'active', 'none' from fx
union all select i3, org, wh, 'S150-3' || right(org::text, 1), 'S150 Three ' || right(org::text, 1), 0, 'active', 'none' from fx;
insert into public.price_lists (id, organization_id, name)
select pl1, org, 'S150 list one ' || right(org::text, 1) from fx
union all select pl2, org, 'S150 list two ' || right(org::text, 1) from fx;
insert into public.customers (id, organization_id, name, price_list_id)
select c1, org, 'S150 Customer one ' || right(org::text, 1), pl1 from fx
union all select c2, org, 'S150 Customer two ' || right(org::text, 1), null from fx;
insert into public.price_list_items (price_list_id, item_id, unit_price)
select pl1, i1, 5 from fx union all select pl1, i2, 6 from fx;
insert into public.customer_catalog (customer_id, item_id)
select c1, i1 from fx union all select c1, i2 from fx;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<rows>'
-- or 'ERR:<sqlstate>:<message>'.
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XS150', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS150' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, E for a refusal by the rule or
-- the privilege (42501), or ERR:<sqlstate> for anything else.
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;

-- The nine write shapes of the Data API against one organization's own rows
-- (fx), as p_as with p_sub's claims, joined with '/':
--   customer insert (naming its price list), update (another own list), update
--   (notes only); price insert, update, delete; catalog insert, update (the
--   item), delete.
create function pg_temp.shapes(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.customers (organization_id, name, price_list_id) values (%L, 'S150 New', %L)$q$, f.org, f.pl1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.customers set price_list_id = %L where id = %L$q$, f.pl2, f.c1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.customers set notes = 'n' where id = %L$q$, f.c2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.price_list_items (price_list_id, item_id, unit_price) values (%L, %L, 7)$q$, f.pl1, f.i3))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.price_list_items set unit_price = 9 where price_list_id = %L and item_id = %L$q$, f.pl1, f.i1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.price_list_items where price_list_id = %L and item_id = %L$q$, f.pl1, f.i2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.customer_catalog (customer_id, item_id) values (%L, %L)$q$, f.c1, f.i3))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.customer_catalog set item_id = %L where customer_id = %L and item_id = %L$q$, f.i3, f.c1, f.i1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.customer_catalog where customer_id = %L and item_id = %L$q$, f.c1, f.i2));
end $$;

-- The nine shapes that name a row of ANOTHER organization (p_other) from rows
-- of p_org: price insert and update (the item, then the price list), catalog
-- insert and update (the item, then the customer), customer insert and two
-- updates (its price list).
create function pg_temp.cross_shapes(p_as text, p_sub uuid, p_org uuid, p_other uuid) returns text language plpgsql as $$
declare f fx%rowtype; o fx%rowtype;
begin
  select * into f from fx where org = p_org;
  select * into o from fx where org = p_other;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.price_list_items (price_list_id, item_id, unit_price) values (%L, %L, 7)$q$, f.pl1, o.i3))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.price_list_items set item_id = %L where price_list_id = %L and item_id = %L$q$, o.i3, f.pl1, f.i1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.price_list_items set price_list_id = %L where price_list_id = %L and item_id = %L$q$, o.pl1, f.pl1, f.i2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.customer_catalog (customer_id, item_id) values (%L, %L)$q$, f.c1, o.i3))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.customer_catalog set item_id = %L where customer_id = %L and item_id = %L$q$, o.i3, f.c1, f.i1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.customer_catalog set customer_id = %L where customer_id = %L and item_id = %L$q$, o.c1, f.c1, f.i2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.customers (organization_id, name, price_list_id) values (%L, 'S150 New', %L)$q$, f.org, o.pl1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.customers set price_list_id = %L where id = %L$q$, o.pl1, f.c2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.customers set price_list_id = %L where id = %L$q$, o.pl1, f.c1));
end $$;

-- One attempt after p_prep, ALWAYS undone, in short form.
create function pg_temp.sh_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XS150', message = 'undo';
  exception when sqlstate 'XS150' then
    null;
  end;
  return v;
end $$;

-- The same for a function that returns a text (the shapes), after p_prep.
create function pg_temp.txt_after(p_prep text, p_call text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    execute p_call into v;
    raise exception using errcode = 'XS150', message = 'undo';
  exception when sqlstate 'XS150' then
    null;
  end;
  return v;
end $$;

-- A select that returns one text value, as p_as with p_sub's claims.
create function pg_temp.val(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS150', message = 'undo';
  exception when sqlstate 'XS150' then
    null;
  end;
  return v;
end $$;

-- The write rules of one table as the catalog deparses them (search_path
-- pinned in an undone block, so the text does not depend on the session).
create function pg_temp.pols(p_tbl text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass(p_tbl) and pol.polname like '%\_write';
    raise exception using errcode = 'XS150', message = 'undo';
  exception when sqlstate 'XS150' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'portal_rows_reference_own_organization' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'portal_rows_reference_own_organization' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    execute 'drop trigger if exists trg_zz_price_lists_organization_fixed on public.price_lists';
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XS150', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS150' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then
      execute p_sql;
    end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XS150', message = 'undo';
  exception when sqlstate 'XS150' then
    null;
  end;
  return v;
end $$;

-- The three rules as they stood before the migration, restated in an undone
-- block (so it also runs on the state after), and the comments taken off.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
alter policy customers_write on public.customers
  using ((select public.has_org_role(customers.organization_id, 'manager'))
         or (select public.has_permission(customers.organization_id, 'customers:manage')))
  with check ((select public.has_org_role(customers.organization_id, 'manager'))
         or (select public.has_permission(customers.organization_id, 'customers:manage')));
alter policy price_list_items_write on public.price_list_items
  using (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id
    and ((select public.has_org_role(pl.organization_id, 'manager'))
         or (select public.has_permission(pl.organization_id, 'customers:manage')))))
  with check (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id
    and ((select public.has_org_role(pl.organization_id, 'manager'))
         or (select public.has_permission(pl.organization_id, 'customers:manage')))));
alter policy customer_catalog_write on public.customer_catalog
  using (exists (select 1 from public.customers cu where cu.id = customer_catalog.customer_id
    and ((select public.has_org_role(cu.organization_id, 'manager'))
         or (select public.has_permission(cu.organization_id, 'customers:manage')))))
  with check (exists (select 1 from public.customers cu where cu.id = customer_catalog.customer_id
    and ((select public.has_org_role(cu.organization_id, 'manager'))
         or (select public.has_permission(cu.organization_id, 'customers:manage')))));
comment on policy customers_write on public.customers is null;
comment on policy price_list_items_write on public.price_list_items is null;
comment on policy customer_catalog_write on public.customer_catalog is null
$p$
$f$;

-- ═══ PART K: kept working ══════════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_own, :orgA), '1/1/1/1/1/1/1/1/1',
  'K1: the owner writes customers, prices and catalog entries naming its own organization''s rows');
select is(pg_temp.shapes('authenticated', :u_adm, :orgA), '1/1/1/1/1/1/1/1/1',
  'K2: an admin does the same');
select is(pg_temp.shapes('authenticated', :u_mgr, :orgA), '1/1/1/1/1/1/1/1/1',
  'K3: a manager does the same');
select is(pg_temp.shapes('authenticated', :u_stg, :orgA), '1/1/1/1/1/1/1/1/1',
  'K4: staff granted customers:manage for the person do the same');
select is(pg_temp.shapes('authenticated', :u_liv, :orgA), '1/1/1/1/1/1/1/1/1',
  'K5: a live Act-as seat does the same');
select is(pg_temp.shapes('authenticated', :u_mab, :orgA) || ' ' || pg_temp.shapes('authenticated', :u_mab, :orgB),
  '1/1/1/1/1/1/1/1/1 1/1/1/1/1/1/1/1/1',
  'K6: a manager of two organizations writes the rows of each, naming that organization''s own rows');
select is(pg_temp.shapes('service_role', null, :orgA), '1/1/1/1/1/1/1/1/1',
  'K7: the service role (the invite and the portal''s own writes) is not row-secured');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$insert into public.customers (organization_id, name) values (%L, 'S150 No list')$q$, :orgA))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.customers set price_list_id = null where id = %L$q$, md5('s150-c1-' || :orgA::text)::uuid)),
  '1/1',
  'K8: a customer with no price list, and a price list taken off a customer, are written');

-- ═══ PART R: refused as before ═════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_vw, :orgA), 'E/0/0/E/0/0/E/0/0',
  'R1: a viewer reads but writes nothing');
select is(pg_temp.shapes('authenticated', :u_st, :orgA), 'E/0/0/E/0/0/E/0/0',
  'R2: staff without customers:manage write nothing');
select is(pg_temp.shapes('authenticated', :u_mb, :orgA), 'E/0/0/E/0/0/E/0/0',
  'R3: a manager of another organization writes nothing here');
select is(pg_temp.shapes('authenticated', :u_non, :orgA), 'E/0/0/E/0/0/E/0/0',
  'R4: a non-member writes nothing');
select is(pg_temp.shapes('anon', null, :orgA), 'E/0/0/E/E/0/E/E/0',
  'R5: anon is refused by privilege or rule (an update that carries the item term stops on anon''s missing EXECUTE of the helper instead of matching no row; nothing anon could do changes)');
select is(pg_temp.shapes('authenticated', :u_exp, :orgA), 'E/0/0/E/0/0/E/0/0',
  'R6: an expired Act-as seat writes nothing');

-- ═══ PART C: names of another organization ═════════════════════════════════
select is(pg_temp.cross_shapes('authenticated', :u_mgr, :orgA, :orgB), 'E/E/E/E/E/E/E/E/E',
  'C1: a manager of one organization cannot name another organization''s item, price list or customer in any of the nine shapes');
select is(pg_temp.cross_shapes('authenticated', :u_mab, :orgA, :orgB) || ' ' || pg_temp.cross_shapes('authenticated', :u_mab, :orgB, :orgA),
  'E/E/E/E/E/E/E/E/E E/E/E/E/E/E/E/E/E',
  'C2: a manager of BOTH organizations is refused the same nine shapes in either direction (holding the right in both is not enough)');
select is(pg_temp.cross_shapes('authenticated', :u_stg, :orgA, :orgB) || ' ' || pg_temp.cross_shapes('authenticated', :u_own, :orgA, :orgB),
  'E/E/E/E/E/E/E/E/E E/E/E/E/E/E/E/E/E',
  'C3: the same holds for a member granted customers:manage and for the owner');
select is(pg_temp.cross_shapes('service_role', null, :orgA, :orgB), '1/1/1/1/1/1/1/1/1',
  'C4: the service role is not row-secured (the control that the shapes are valid statements)');

-- ═══ PART L: rows that already name another organization ═══════════════════
-- Planted as the test superuser (the rule judges the Data API's writes, not
-- these rows): a price of an item of B on a list of A, a catalog entry of an
-- item of B for a customer of A, and a customer of A on a list of B.
create temp table legacy as
select md5('s150-c2-' || :orgA::text)::uuid as cust, md5('s150-pl1-' || :orgA::text)::uuid as pl_a,
       md5('s150-pl1-' || :orgB::text)::uuid as pl_b, md5('s150-i3-' || :orgB::text)::uuid as item_b,
       md5('s150-c1-' || :orgA::text)::uuid as cust1;
insert into public.price_list_items (price_list_id, item_id, unit_price)
select pl_a, item_b, 3 from legacy;
insert into public.customer_catalog (customer_id, item_id)
select cust1, item_b from legacy;
update public.customers c set price_list_id = l.pl_b from legacy l where c.id = l.cust;
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$update public.price_list_items set unit_price = 4 where price_list_id = %L and item_id = %L$q$, (select pl_a from legacy), (select item_b from legacy)))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.customer_catalog set created_at = now() where customer_id = %L and item_id = %L$q$, (select cust1 from legacy), (select item_b from legacy)))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.customers set notes = 'x' where id = %L$q$, (select cust from legacy))),
  'E/E/E',
  'L1: a change to a row that already names another organization is judged by the new terms (refused)');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$delete from public.price_list_items where price_list_id = %L and item_id = %L$q$, (select pl_a from legacy), (select item_b from legacy)))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$delete from public.customer_catalog where customer_id = %L and item_id = %L$q$, (select cust1 from legacy), (select item_b from legacy)))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$delete from public.customers where id = %L$q$, (select cust from legacy))),
  '1/1/1',
  'L2: the people who could remove such a row still can (USING is as it was)');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$update public.customers set price_list_id = null where id = %L$q$, (select cust from legacy))),
  '1',
  'L3: the way out of a customer on another organization''s list, clearing the list, lands');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$update public.customers set price_list_id = %L where id = %L$q$, md5('s150-pl2-' || :orgA::text)::uuid, (select cust from legacy))),
  '1',
  'L4: so does moving it to a list of its own organization');

-- ═══ PART S: reads are unchanged ═══════════════════════════════════════════
select is(
  pg_temp.val('authenticated', :u_vw, $$select (select count(*) from public.customers)::text || '/' || (select count(*) from public.price_lists)::text
    || '/' || (select count(*) from public.price_list_items)::text || '/' || (select count(*) from public.customer_catalog)::text$$),
  '2/2/3/3',
  'S1: a viewer reads every row of the organization (including the rows that name another organization)');
select is(
  pg_temp.val('authenticated', :u_mb, $$select (select count(*) from public.customers)::text || '/' || (select count(*) from public.price_lists)::text
    || '/' || (select count(*) from public.price_list_items)::text || '/' || (select count(*) from public.customer_catalog)::text$$),
  '2/2/2/2',
  'S2: a member of the other organization reads only its own rows');
select is(
  pg_temp.val('authenticated', :u_non, $$select (select count(*) from public.customers)::text || '/' || (select count(*) from public.price_list_items)::text$$),
  '0/0',
  'S3: a non-member reads nothing');

-- The planted rows are taken out again (the migration's preflight counts them).
delete from public.price_list_items where (price_list_id, item_id) in (select pl_a, item_b from legacy);
delete from public.customer_catalog where (customer_id, item_id) in (select cust1, item_b from legacy);
update public.customers set price_list_id = null where id in (select cust from legacy);

-- ═══ PART U: customer_users ════════════════════════════════════════════════
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$insert into public.customer_users (customer_id, user_id, email) values (%L, %L, 'a@s150.invalid')$q$, md5('s150-c1-' || :orgA::text)::uuid, :u_non))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.customer_users set email = 'b@s150.invalid' where customer_id = %L$q$, md5('s150-c1-' || :orgA::text)::uuid)),
  'E/E',
  'U1: a member holds no insert and no update on customer_users (0568), so no write of that table reaches a rule');
select is(
  (select count(*)::int from pg_policy where polrelid = 'public.customer_users'::regclass and polname = 'customer_users_write'),
  1,
  'U2: customer_users_write is the one rule of the table for writes (its text is pinned in T1 and in the migration)');
insert into public.customer_users (customer_id, user_id, email, accepted_at)
values (md5('s150-c1-' || :orgA::text)::uuid, :u_non, 'c@s150.invalid', now());
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$delete from public.customer_users where customer_id = %L$q$, md5('s150-c1-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_mb, format($q$delete from public.customer_users where customer_id = %L$q$, md5('s150-c1-' || :orgA::text)::uuid)),
  '1/0',
  'U3: removing a portal user still works for a manager of the organization and for nobody else');

-- ═══ PART T: the rules as deparsed ═════════════════════════════════════════
select is(pg_temp.pols('public.customers'),
$q$customers_write|*|true|public|(( SELECT has_org_role(customers.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(customers.organization_id, 'customers:manage'::text) AS has_permission))|((( SELECT has_org_role(customers.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(customers.organization_id, 'customers:manage'::text) AS has_permission)) AND ((price_list_id IS NULL) OR (EXISTS ( SELECT 1
   FROM price_lists pl
  WHERE ((pl.id = customers.price_list_id) AND (pl.organization_id = customers.organization_id))))))$q$,
  'T1: customers_write as the catalog deparses it: USING as it was, WITH CHECK adds the price list of the customer''s own organization');
select is(pg_temp.pols('public.price_list_items'),
$q$price_list_items_write|*|true|public|(EXISTS ( SELECT 1
   FROM price_lists pl
  WHERE ((pl.id = price_list_items.price_list_id) AND (( SELECT has_org_role(pl.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(pl.organization_id, 'customers:manage'::text) AS has_permission)))))|(EXISTS ( SELECT 1
   FROM price_lists pl
  WHERE ((pl.id = price_list_items.price_list_id) AND (( SELECT has_org_role(pl.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(pl.organization_id, 'customers:manage'::text) AS has_permission)) AND ( SELECT item_in_org(price_list_items.item_id, pl.organization_id) AS item_in_org))))$q$,
  'T2: price_list_items_write as deparsed: USING as it was, WITH CHECK adds item_in_org against the organization of the price list');
select is(pg_temp.pols('public.customer_catalog'),
$q$customer_catalog_write|*|true|public|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_catalog.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_catalog.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)) AND ( SELECT item_in_org(customer_catalog.item_id, cu.organization_id) AS item_in_org))))$q$,
  'T3: customer_catalog_write as deparsed: USING as it was, WITH CHECK adds item_in_org against the organization of the customer');
select is(pg_temp.pols('public.customer_users'),
$q$customer_users_write|*|true|public|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_users.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))|(EXISTS ( SELECT 1
   FROM customers cu
  WHERE ((cu.id = customer_users.customer_id) AND (( SELECT has_org_role(cu.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(cu.organization_id, 'customers:manage'::text) AS has_permission)))))$q$,
  'T4: customer_users_write is the rule of 0250, unchanged');
select is(
  (select string_agg(c.relname || '=' || p.names, ' ' order by c.relname collate "C")
     from (select polrelid, string_agg(polname || ':' || polcmd::text || ':' || polpermissive::text, ',' order by polname collate "C") as names
             from pg_policy where polname not like 'aal2\_gate%' group by polrelid) p
     join pg_class c on c.oid = p.polrelid
    where p.polrelid in ('public.customers'::regclass, 'public.price_lists'::regclass, 'public.price_list_items'::regclass,
                         'public.customer_users'::regclass, 'public.customer_catalog'::regclass)),
  'customer_catalog=customer_catalog_select:r:true,customer_catalog_write:*:true '
  'customer_users=customer_users_select:r:true,customer_users_write:*:true '
  'customers=customers_select:r:true,customers_write:*:true '
  'price_list_items=price_list_items_select:r:true,price_list_items_write:*:true '
  'price_lists=price_lists_select:r:true,price_lists_write:*:true',
  'T5: each of the five tables holds exactly its read rule and its write rule (besides the session rule); no rule was added or removed');
select is(
  (select string_agg(x.k || '=' || x.v, ' ' order by x.k collate "C") from (
     select 'comments' as k, (select count(*)::text from pg_policy where obj_description(oid, 'pg_policy') like 'S150:%') as v
     union all select 'grants', (select string_agg(r2.role || '.' || c.t || '='
         || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
         || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
         || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
         || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end, ' ' order by c.t collate "C", r2.role collate "C")
         from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
              (values ('customers'), ('price_lists'), ('price_list_items'), ('customer_users'), ('customer_catalog')) c(t))
     union all select 'item_in_org', md5(prosrc) || ':' || prosecdef::text || ':' || proconfig::text from pg_proc where oid = 'public.item_in_org(uuid,uuid)'::regprocedure
     union all select 'triggers', (select string_agg(c.relname || ':' || t.tgname || ':' || t.tgenabled::text, ',' order by c.relname collate "C", t.tgname collate "C")
         from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where not t.tgisinternal and t.tgrelid in ('public.customers'::regclass, 'public.price_lists'::regclass,
              'public.price_list_items'::regclass, 'public.customer_users'::regclass, 'public.customer_catalog'::regclass))
   ) x),
  'comments=3 grants=anon.customer_catalog=tttt authenticated.customer_catalog=tttt service_role.customer_catalog=tttt '
  'anon.customer_users=tfft authenticated.customer_users=tfft service_role.customer_users=tttt '
  'anon.customers=tttt authenticated.customers=tttt service_role.customers=tttt '
  'anon.price_list_items=tttt authenticated.price_list_items=tttt service_role.price_list_items=tttt '
  'anon.price_lists=tttt authenticated.price_lists=tttt service_role.price_lists=tttt '
  'item_in_org=28a1ed8cd1c2adec840215fd94ed5db1:true:{search_path=public} '
  'triggers=customer_users:trg_customer_users_server_stamps:O,customers:trg_customers_updated_at:O,customers:trg_zz_customers_organization_fixed:O,customers:trg_zz_record_customer_changed:O,price_lists:trg_price_lists_updated_at:O,price_lists:trg_zz_price_lists_organization_fixed:O',
  'T6: three comments, every grant, the item helper and every trigger of the five tables are as before');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_s150$')::text || '/' || pg_temp.mig_count('$lock_s150$')::text || '/' || pg_temp.mig_count('$post_s150$')::text,
  '2/1/1',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_s150$', null),
  '55000:s150_preflight:customer_catalog(policies) drifted, customers(policies) drifted, price_list_items(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the rules are no longer the ones it restates');
select is(
  pg_temp.try_block('$pre_s150$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;
alter policy price_lists_select on public.price_lists using (true);
create policy zz_probe on public.price_lists for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;
drop policy customer_catalog_select on public.customer_catalog$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;
alter policy customer_users_write on public.customer_users using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;
alter policy price_list_items_write on public.price_list_items using (true) with check (true)$x$),
  '55000:s150_preflight:price_lists(policies) drifted, price_lists(rule_names) drifted / '
  '55000:s150_preflight:customer_catalog(rule_names) drifted / '
  '55000:s150_preflight:customer_users(policies) drifted / '
  '55000:s150_preflight:price_list_items(policies) drifted',
  'P3: an extra rule, a missing rule, a changed read rule of price lists (the customers rule goes through it) or a changed write expression on a table stops the preflight and names the table');
select is(
  pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;
create or replace function public.item_in_org(p_item_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;alter function public.has_org_role(uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;alter function public.is_org_member(uuid) set search_path = ''$x$),
  '55000:s150_preflight:public.item_in_org(uuid,uuid) drifted / '
  '55000:s150_preflight:public.has_permission(uuid,text) drifted / '
  '55000:s150_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:s150_preflight:public.is_org_member(uuid) drifted',
  'P4: a changed body, security mode or search_path on a helper the rules call stops the preflight');
select is(
  pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'manager' and permission = 'customers:manage'$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'customers:manage'$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('staff', 'customers:manage')$x$),
  '55000:s150_preflight:role_default_permissions drifted / 55000:s150_preflight:role_default_permissions drifted / '
  '55000:s150_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless admin and manager hold customers:manage by default and no other role does (the guard against leaving a default role without it)');
select is(
  pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;alter table public.customers force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;alter table public.price_list_items disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;alter table public.inventory_items disable row level security$x$),
  '55000:s150_preflight:public.customers(rls) drifted / 55000:s150_preflight:public.price_list_items(rls) drifted / '
  '55000:s150_preflight:public.inventory_items(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.price_list_items for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;alter table public.customers disable trigger trg_customers_updated_at$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;revoke delete on public.customer_catalog from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;grant insert on public.customer_users to authenticated$x$),
  '55000:s150_preflight:triggers drifted / 55000:s150_preflight:triggers drifted / 55000:s150_preflight:privileges drifted / '
  '55000:s150_preflight:privileges drifted',
  'P7: an extra or a disabled trigger, and privileges other than the ones this migration expects, stop the preflight');
select is(
  pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;revoke execute on function public.item_in_org(uuid, uuid) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;revoke execute on function public.has_org_role(uuid, text) from public, authenticated$x$),
  '55000:s150_preflight:public.item_in_org(uuid,uuid) drifted / 55000:s150_preflight:public.has_org_role(uuid,text) drifted',
  'P8: a helper that the signed-in role may not execute stops the preflight (the rules run as the writer)');
select is(
  pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || format($x$;insert into public.price_list_items (price_list_id, item_id, unit_price) values (%L, %L, 1)$x$,
      md5('s150-pl2-' || :orgA::text)::uuid, md5('s150-i3-' || :orgB::text)::uuid))
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || format($x$;insert into public.customer_catalog (customer_id, item_id) values (%L, %L)$x$,
      md5('s150-c2-' || :orgA::text)::uuid, md5('s150-i3-' || :orgB::text)::uuid))
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || format($x$;update public.customers set price_list_id = %L where id = %L$x$,
      md5('s150-pl2-' || :orgB::text)::uuid, md5('s150-c2-' || :orgA::text)::uuid))
  || ' / ' || pg_temp.try_block('$pre_s150$', pg_temp.pre_state() || $x$;comment on table public.customers is 'unrelated change'$x$),
  '55000:s150_preflight:existing_rows exists / 55000:s150_preflight:existing_rows exists / 55000:s150_preflight:existing_rows exists / ok',
  'P9: a price, a catalog entry or a customer that already names another organization''s row stops the preflight (nothing is changed for it); a change the rules do not depend on does not');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public', 'auth', 'storage', 'realtime']) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock_s150$'), array['public', 'auth', 'storage', 'realtime']),
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'public.customers' union select 'public.price_list_items'
             union select 'public.customer_catalog') l)),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the three tables and every existing table supautils.policy_grants lists for the role, and nothing before it');
select is(
  pg_temp.try_block('$post_s150$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_s150$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_s150$', $$revoke delete on public.customer_catalog from authenticated$$)
  || ' / ' || pg_temp.try_block('$post_s150$', $$comment on policy customers_write on public.customers is null$$)
  || ' / ' || pg_temp.try_block('$post_s150$', $y$create or replace function public.item_in_org(p_item_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post_s150$', $$alter table public.customers disable trigger trg_customers_updated_at$$)
  || ' / ' || pg_temp.try_block('$post_s150$', $$alter policy customer_users_write on public.customer_users using (true)$$),
  '55000:s150_postcheck:comments drifted, customer_catalog(policies) drifted, customers(policies) drifted, price_list_items(policies) drifted / '
  '55000:s150_postcheck:privileges drifted / '
  '55000:s150_postcheck:comments drifted / '
  '55000:s150_postcheck:public.item_in_org(uuid,uuid) drifted / '
  '55000:s150_postcheck:triggers drifted / '
  '55000:s150_postcheck:customer_users(policies) drifted',
  'A3: the post-check stops the file when a rule, a comment, a helper, a trigger or a privilege is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
select is(
  pg_temp.txt_after($x$
alter policy price_list_items_write on public.price_list_items
  with check (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id
    and ((select public.has_org_role(pl.organization_id, 'manager'))
         or (select public.has_permission(pl.organization_id, 'customers:manage')))))$x$,
    format($c$select pg_temp.cross_shapes('authenticated', %L, %L, %L)$c$, :u_mgr, :orgA, :orgB)),
  '1/1/E/E/E/E/E/E/E',
  'X1: a mutant price rule without the item term accepts another organization''s item on insert and update (C1 proves the term; the other shapes still refuse)');
select is(
  pg_temp.txt_after($x$
alter policy customer_catalog_write on public.customer_catalog
  with check (exists (select 1 from public.customers cu where cu.id = customer_catalog.customer_id
    and ((select public.has_org_role(cu.organization_id, 'manager'))
         or (select public.has_permission(cu.organization_id, 'customers:manage')))))$x$,
    format($c$select pg_temp.cross_shapes('authenticated', %L, %L, %L)$c$, :u_mab, :orgA, :orgB)),
  'E/E/E/1/1/1/E/E/E',
  'X2: a mutant catalog rule without the item term accepts another organization''s item on insert and update, and a re-pointed customer');
select is(
  pg_temp.txt_after($x$
alter policy customers_write on public.customers
  with check ((select public.has_org_role(customers.organization_id, 'manager'))
         or (select public.has_permission(customers.organization_id, 'customers:manage')))$x$,
    format($c$select pg_temp.cross_shapes('authenticated', %L, %L, %L)$c$, :u_mab, :orgA, :orgB)),
  'E/E/E/E/E/E/1/1/1',
  'X3: a mutant customers rule without the price list term accepts another organization''s price list on insert and update, even from a manager of both');
select is(
  pg_temp.txt_after($x$
alter policy customers_write on public.customers
  with check (((select public.has_org_role(customers.organization_id, 'manager'))
         or (select public.has_permission(customers.organization_id, 'customers:manage')))
    and (customers.price_list_id is null or exists (select 1 from public.price_lists pl where pl.id = customers.price_list_id)))$x$,
    format($c$select pg_temp.cross_shapes('authenticated', %L, %L, %L)$c$, :u_mab, :orgA, :orgB)),
  'E/E/E/E/E/E/1/1/1',
  'X4: a mutant price list term that asks only that the list exists (not that it is the customer''s organization''s) accepts a list of another organization from a manager of both');
select is(
  pg_temp.txt_after($x$
alter policy price_list_items_write on public.price_list_items
  with check (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id
    and ((select public.has_org_role(pl.organization_id, 'manager'))
         or (select public.has_permission(pl.organization_id, 'customers:manage')))
    and (select public.item_in_org(price_list_items.item_id, (select p2.organization_id from public.price_lists p2 where p2.id = price_list_items.price_list_id limit 1)) )))$x$,
    format($c$select pg_temp.cross_shapes('authenticated', %L, %L, %L)$c$, :u_mgr, :orgA, :orgB)),
  'E/E/E/E/E/E/E/E/E',
  'X5: a mutant that spells the same item term another way still refuses (control: the terms are judged by outcome, not by text)');
select is(
  pg_temp.txt_after($x$
alter policy price_list_items_write on public.price_list_items
  with check (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id
    and (select public.item_in_org(price_list_items.item_id, pl.organization_id))))$x$,
    format($c$select pg_temp.shapes('authenticated', %L, %L)$c$, :u_st, :orgA)),
  'E/0/0/1/0/0/E/0/0',
  'X6: a mutant price rule without the manager or permission term lets staff without customers:manage insert a price (R2 proves the term)');
select is(
  pg_temp.txt_after($x$
alter policy price_list_items_write on public.price_list_items
  using (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id
    and ((select public.has_org_role(pl.organization_id, 'manager'))
         or (select public.has_permission(pl.organization_id, 'customers:manage')))
    and (select public.item_in_org(price_list_items.item_id, pl.organization_id))))$x$,
    format($c$select pg_temp.sh('authenticated', %L, %L)$c$, :u_mgr,
      format($q$delete from public.price_list_items where price_list_id = %L$q$, md5('s150-pl1-' || :orgA::text)::uuid))),
  '2',
  'X7: control for the shapes: a delete of the list''s own prices lands (two rows) before any legacy row exists');
select is(
  pg_temp.txt_after(format($x$
insert into public.price_list_items (price_list_id, item_id, unit_price) values (%L, %L, 3);
alter policy price_list_items_write on public.price_list_items
  using (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id
    and ((select public.has_org_role(pl.organization_id, 'manager'))
         or (select public.has_permission(pl.organization_id, 'customers:manage')))
    and (select public.item_in_org(price_list_items.item_id, pl.organization_id))))$x$,
      md5('s150-pl2-' || :orgA::text)::uuid, md5('s150-i3-' || :orgB::text)::uuid),
    format($c$select pg_temp.sh('authenticated', %L, %L)$c$, :u_mgr,
      format($q$delete from public.price_list_items where price_list_id = %L$q$, md5('s150-pl2-' || :orgA::text)::uuid))),
  '0',
  'X8: a mutant that puts the item term in USING as well can no longer remove a row that names another organization (L2 proves USING is kept)');
select is(
  pg_temp.txt_after(format($x$
update public.customers set price_list_id = %L where id = %L;
alter policy customers_write on public.customers
  using (((select public.has_org_role(customers.organization_id, 'manager'))
         or (select public.has_permission(customers.organization_id, 'customers:manage')))
    and (customers.price_list_id is null or exists (select 1 from public.price_lists pl
          where pl.id = customers.price_list_id and pl.organization_id = customers.organization_id)))$x$,
      md5('s150-pl1-' || :orgB::text)::uuid, md5('s150-c2-' || :orgA::text)::uuid),
    format($c$select pg_temp.sh('authenticated', %L, %L)$c$, :u_mgr, format($q$delete from public.customers where id = %L$q$, md5('s150-c2-' || :orgA::text)::uuid))),
  '0',
  'X9: a mutant that puts the price list term in USING makes a customer on another organization''s list unremovable (L2 proves USING is kept)');
select is(
  pg_temp.txt_after($x$
alter policy customer_catalog_write on public.customer_catalog
  with check (exists (select 1 from public.customers cu where cu.id = customer_catalog.customer_id
    and ((select public.has_org_role(cu.organization_id, 'manager'))
         or (select public.has_permission(cu.organization_id, 'customers:manage')))
    and (select public.item_in_org(customer_catalog.item_id, customer_catalog.item_id))))$x$,
    format($c$select pg_temp.cross_shapes('authenticated', %L, %L, %L)$c$, :u_mgr, :orgA, :orgB)),
  'E/E/E/E/E/E/E/E/E',
  'X10: a mutant that compares the item with itself still has no effect on the other shapes (control for the mutants being undone)');
select is(
  pg_temp.txt_after($x$
alter policy customer_catalog_write on public.customer_catalog
  with check (exists (select 1 from public.customers cu where cu.id = customer_catalog.customer_id
    and (select public.item_in_org(customer_catalog.item_id, cu.organization_id))))$x$,
    format($c$select pg_temp.shapes('authenticated', %L, %L)$c$, :u_vw, :orgA)),
  'E/0/0/E/0/0/1/0/0',
  'X11: a mutant catalog rule without the manager or permission term lets a viewer add a catalog entry (R1 proves the term)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.customers where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.price_list_items where price_list_id in (select pl1 from fx union select pl2 from fx))
  || '/' || (select count(*)::text from public.customer_catalog where customer_id in (select c1 from fx union select c2 from fx)),
  '4/4/4',
  'Z1: the undone attempts changed no row (the rows left are the fixture''s)');

select * from finish();
rollback;
