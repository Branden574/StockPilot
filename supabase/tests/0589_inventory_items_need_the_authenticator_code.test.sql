-- supabase/tests/0589_inventory_items_need_the_authenticator_code.test.sql
-- pgTAP proof for the migration that creates the RESTRICTIVE rule aal2_gate
-- (FOR ALL, TO authenticated, USING and WITH CHECK gate.session_meets_mfa(),
-- strict, no exception) on public.inventory_items.
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads and writes none of
-- the rows. A session at the second level, an account with no verified factor
-- (or only an unverified one), anon and the service role are as they were. The
-- rules already on the tables are not touched.
--
-- NUMBER: no check reads a migration number. The recorded statements are found
-- by the migration's name (inventory_items_need_the_authenticator_code) and its blocks by their
-- dollar tags, so the file can move to another number.
--
-- S.  The rules: the new rule's exact text on each table, the old rules pinned
--     by md5 (unchanged), row level security, the helper's grants, one record.
-- C.  The cells with the rules the tables really carry. Sessions: the enrolled
--     owner at the first level, with no level claim and at the second level; an
--     owner with no factor; an owner with only an unverified factor; an
--     enrolled staff member; an enrolled owner of another organization; anon;
--     the service role. For each: rows read in the own organization, a no-op
--     update, a delete and an insert, as one string. Compared with the same
--     cells with the new rule removed (undone): identical for every session
--     that is not owing a code; pinned literally for the ones that are.
-- P.  The probe: with a permissive rule that accepts everything added (undone),
--     the four commands for every session, so the new rule's own content is
--     judged on each command alone: sessions owing a code are refused on
--     reading and on each write, every other session is not.
-- D.  Dependents: an invoker function or view or other table's rule that reads
--     the table as the caller follows the rule; a definer function does not;
--     a service role write fires the table's triggers as before.
-- G.  The sweep: the rows each session sees in every table of public, with and
--     without the new rules: identical for every session that is not owing a
--     code; for the sessions that owe one, only the tables that name these
--     tables differ.
-- A.  The migration's own preflight, lock prelude and post-check, replayed
--     from the recorded statements.
-- M.  Mutation controls in undone blocks.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser (triggers and foreign keys silenced
-- while they are inserted). Every statement as an API role runs through a
-- function that sets the role and the claims inside a subtransaction that is
-- always undone. Synthetic ids and example addresses only. begin/rollback:
-- nothing leaks.

begin;
-- Re-pinned by stack/0639: the pins follow the wrapped text of the rules; the replay of an earlier file's own checks (undone blocks only) runs on the rules as that file left them.
create function pg_temp.at0639(p_tbl text, p_pol text, p_md5 text) returns boolean language plpgsql as $$
declare v_sp text := current_setting('search_path'); v boolean;
begin
  perform set_config('search_path', '', true);
  select md5(coalesce(pg_get_expr(polqual, polrelid), '-') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')) = p_md5 into v
    from pg_policy where polrelid = ('public.' || quote_ident(p_tbl))::regclass and polname = p_pol;
  perform set_config('search_path', v_sp, true);
  return coalesce(v, false);
end $$;
create function pg_temp.back0639() returns void language plpgsql as $$
begin
  if pg_temp.at0639('inventory_items', 'inventory_items_insert', '66c938d8b1327fd690c8ef1e9743c3da') then alter policy inventory_items_insert on public.inventory_items with check (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:create'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT public.category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_inventory(auth.uid(), warehouse_id, charter_id, 'write'::text)))); end if;
  if pg_temp.at0639('inventory_items', 'inventory_items_update', '0b3072fcf81e4f2f08914e471669b959') then alter policy inventory_items_update on public.inventory_items using (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))) with check (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT public.category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_inventory(auth.uid(), warehouse_id, charter_id, 'write'::text)))); end if;
  if pg_temp.at0639('organization_members', 'organization_members_delete', 'cf184702c2bb3899bd2f1654aee9b710') then alter policy organization_members_delete on public.organization_members using (((user_id = auth.uid()) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(95);

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6f.invalid', '{}'::jsonb
  from unnest(array['a06f0000-0000-4000-8000-0000000000a2', 'a06f0000-0000-4000-8000-0000000000a3', 'a06f0000-0000-4000-8000-0000000000a4', 'a06f0000-0000-4000-8000-0000000000a5', 'a06f0000-0000-4000-8000-0000000000b2']::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a06f0000-0000-4000-8000-000000000f02', 'a06f0000-0000-4000-8000-0000000000a2', 'f ea', 'totp', 'verified',   now(), now()),
  ('a06f0000-0000-4000-8000-000000000f05', 'a06f0000-0000-4000-8000-0000000000a5', 'f st', 'totp', 'verified',   now(), now()),
  ('a06f0000-0000-4000-8000-000000000f12', 'a06f0000-0000-4000-8000-0000000000b2', 'f bx', 'totp', 'verified',   now(), now()),
  ('a06f0000-0000-4000-8000-000000000f04', 'a06f0000-0000-4000-8000-0000000000a4', 'f uv', 'totp', 'unverified', now(), now());
insert into public.organizations (id, name, slug, plan, access_tier, all_modules_comp) values
  ('a06f0000-0000-4000-8000-00000000000a', 'S6f Org A', 's6f-org-a', 'free', null, true), ('a06f0000-0000-4000-8000-00000000000b', 'S6f Org B', 's6f-org-b', 'free', null, true);
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  ('a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-0000000000a2', 'owner', now()), ('a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-0000000000a3', 'owner', now()), ('a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-0000000000a4', 'owner', now()),
  ('a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-0000000000a5', 'admin', now()), ('a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000b2', 'owner', now());
insert into public.warehouses (id, organization_id, name, code) values
  ('a06f0000-0000-4000-8000-0000000000c1', 'a06f0000-0000-4000-8000-00000000000a', 'wh a', 'WA1'), ('a06f0000-0000-4000-8000-0000000000c2', 'a06f0000-0000-4000-8000-00000000000b', 'wh b', 'WB1');
set local session_replication_role = replica;
insert into public.inventory_items (id, organization_id, sku, name, warehouse_id, quantity_on_hand, unit_cost) values
  ('a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-00000000000a', 'sku-fx-a', 'fixture item a', 'a06f0000-0000-4000-8000-0000000000c1', 5, 2), ('a06f0000-0000-4000-8000-0000000000d2', 'a06f0000-0000-4000-8000-00000000000b', 'sku-fx-b', 'fixture item b', 'a06f0000-0000-4000-8000-0000000000c2', 3, 2)
  on conflict (id) do nothing;

reset session_replication_role;


-- The sessions: label, role, user, aal claim (null: no claim), own organization,
-- the other organization, a warehouse and an item of the own organization.
create temp table ses (label text primary key, rl text, sub uuid, aal text, org uuid, other uuid, wh uuid, item uuid, usr uuid, ord int);
insert into ses values
  ('E1',   'authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal1', 'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000c1', 'a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-0000000000a2', 1),
  ('E0',   'authenticated', 'a06f0000-0000-4000-8000-0000000000a2', null,   'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000c1', 'a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-0000000000a2', 2),
  ('E2',   'authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal2', 'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000c1', 'a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-0000000000a2', 3),
  ('NF',   'authenticated', 'a06f0000-0000-4000-8000-0000000000a3', 'aal1', 'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000c1', 'a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-0000000000a3', 4),
  ('UV',   'authenticated', 'a06f0000-0000-4000-8000-0000000000a4', 'aal1', 'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000c1', 'a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-0000000000a4', 5),
  ('AD',   'authenticated', 'a06f0000-0000-4000-8000-0000000000a5', 'aal1', 'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000c1', 'a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-0000000000a5', 6),
  ('BX',   'authenticated', 'a06f0000-0000-4000-8000-0000000000b2', 'aal1', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-0000000000c2', 'a06f0000-0000-4000-8000-0000000000d2', 'a06f0000-0000-4000-8000-0000000000b2', 7),
  ('ANON', 'anon',          null, null,  'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000c1', 'a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-0000000000a2', 8),
  ('SVC',  'service_role',  null, null,  'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000c1', 'a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-0000000000a2', 9);
grant select on ses to public;

-- The statements of each table of this file, with #ORG# #OTHER# #WH# #ITEM# #USER# standing for the session's values.
create temp table spec (t text primary key, sel text, upd text, del text, ins text);

insert into spec values
  ('inventory_items', 'select count(*) from public.inventory_items where organization_id = ''#ORG#''', 'update public.inventory_items set name = name where organization_id = ''#ORG#''', 'delete from public.inventory_items where organization_id = ''#ORG#''', 'insert into public.inventory_items (organization_id, sku, name, warehouse_id) values (''#ORG#'', ''sku-'' || gen_random_uuid(), ''new item'', ''#WH#'')');
grant select on spec to public;


-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The new rule removed on the tables of this file (for the control runs; only ever inside an undone block).
create function pg_temp.gate_off() returns void language plpgsql as $$
declare t text;
begin
  foreach t in array array['inventory_items'] loop
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'aal2_gate') then
      execute format('drop policy aal2_gate on public.%I', t);
    end if;
  end loop;
end $$;

-- One statement as p_as signed in as p_sub with p_aal (null: no aal claim),
-- after p_prep (as the test superuser) and, when p_gate is false, with the new
-- rule removed. Always undone. mode 'q': the first column of the first row as
-- text; mode 'w': 'ok:<rows>'. A refusal: 'E' (42501), any other error 'ERR:<sqlstate>'.
create function pg_temp.run(p_as text, p_sub uuid, p_aal text, p_sql text, p_mode text default 'q',
                            p_gate boolean default true, p_prep text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v text; v_rows bigint; v_claims jsonb;
begin
  begin
    if not p_gate then perform pg_temp.gate_off(); end if;
    if p_prep is not null then execute p_prep; end if;
    v_claims := jsonb_build_object('role', p_as);
    if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
    if p_aal is not null then v_claims := v_claims || jsonb_build_object('aal', p_aal); end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    if p_mode = 'q' then
      execute p_sql into v;
      v := coalesce(v, 'null');
    else
      execute p_sql;
      get diagnostics v_rows = row_count;
      v := 'ok:' || v_rows;
    end if;
    raise exception using errcode = 'XXS6F', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if v_state <> 'XXS6F' then v := case when v_state = '42501' then 'E' else 'ERR:' || v_state end; end if;
    if v_state = '42501' then v := 'E:' || v_msg; end if;
  end;
  return v;
end $$;

-- A refusal in short form: E for a refusal, otherwise the rows written.
create function pg_temp.w(p_as text, p_sub uuid, p_aal text, p_sql text, p_gate boolean default true, p_prep text default null)
returns text language plpgsql as $$
declare v text := pg_temp.run(p_as, p_sub, p_aal, p_sql, 'w', p_gate, p_prep);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'E:%' then return 'E'; end if;
  return v;
end $$;

-- A statement of the spec with the session's values put in.
create function pg_temp.stmt(p_label text, p_sql text) returns text language sql stable as $$
  select replace(replace(replace(replace(replace(p_sql, '#ORG#', s.org::text), '#OTHER#', s.other::text), '#WH#', s.wh::text), '#ITEM#', s.item::text), '#USER#', s.usr::text)
    from ses s where s.label = p_label
$$;

-- The open probe: a permissive rule that accepts everything on the table, the
-- privileges, and the triggers and foreign keys silenced. Run as the test superuser.
create function pg_temp.probe(p_t text) returns text language sql immutable as $$
  select format('create policy zz_open on public.%I as permissive for all to authenticated using (true) with check (true); grant select, insert, update, delete on public.%I to authenticated; set local session_replication_role = replica', p_t, p_t)
$$;

-- The cells of one session on one table: 'rows read/update/delete/insert'.
-- p_probe: with the open permissive rule added. p_extra: a statement run after it (a mutation).
create function pg_temp.cells(p_label text, p_t text, p_gate boolean default true, p_probe boolean default false, p_extra text default null)
returns text language plpgsql as $$
declare s ses%rowtype; sp spec%rowtype; v_prep text;
begin
  select * into s from ses where label = p_label;
  select * into sp from spec where t = p_t;
  v_prep := case when p_probe then pg_temp.probe(p_t) else null end;
  if p_extra is not null then v_prep := coalesce(v_prep || '; ', '') || p_extra; end if;
  return regexp_replace(pg_temp.run(s.rl, s.sub, s.aal, pg_temp.stmt(p_label, sp.sel), 'q', p_gate, v_prep), '^E:.*$', 'E')
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, pg_temp.stmt(p_label, sp.upd), p_gate, v_prep)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, pg_temp.stmt(p_label, sp.del), p_gate, v_prep)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, pg_temp.stmt(p_label, sp.ins), p_gate, v_prep);
end $$;

-- The rules of a table as the catalog deparses them (search_path pinned in an
-- undone block, so the text does not depend on the session).
create function pg_temp.pols(p_t text, p_where text default 'true') returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    execute format($f$select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      from pg_policy pol
     where pol.polrelid = ('public.' || %L)::regclass and %s$f$, p_t, p_where) into v;
    raise exception using errcode = 'XXS6F', message = 'undo';
  exception when sqlstate 'XXS6F' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration whose name contains p_name
-- and that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%inventory_items_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%inventory_items_need_the_authenticator_code' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text, p_from text default null, p_to text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_text text := pg_temp.mig(p_tag);
begin
  if p_from is not null then
    if position(p_from in v_text) = 0 then return 'NOT FOUND: ' || p_from; end if;
    v_text := replace(v_text, p_from, p_to);
  end if;
  begin
    perform pg_temp.back0639();
    if p_prep is not null then execute p_prep; end if;
    execute v_text;
    raise exception using errcode = 'XXS6F', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXS6F' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then execute p_sql; end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XXS6F', message = 'undo';
  exception when sqlstate 'XXS6F' then
    null;
  end;
  return v;
end $$;

-- The rows each session sees in every table of public that authenticated (or
-- anon) may read, 'table=count' for the non-empty ones, with or without the new rule.
create function pg_temp.sweep(p_label text, p_gate boolean default true) returns text language plpgsql as $$
declare s ses%rowtype; v text := ''; t text; n bigint; v_claims jsonb;
begin
  select * into s from ses where label = p_label;
  begin
    if not p_gate then perform pg_temp.gate_off(); end if;
    v_claims := jsonb_build_object('role', s.rl);
    if s.sub is not null then v_claims := v_claims || jsonb_build_object('sub', s.sub); end if;
    if s.aal is not null then v_claims := v_claims || jsonb_build_object('aal', s.aal); end if;
    perform set_config('request.jwt.claim.sub', coalesce(s.sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', s.rl, true);
    for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relispartition = false
                and has_any_column_privilege(s.rl, c.oid, 'select') order by c.relname
    loop
      begin
        execute format('select count(*) from public.%I', t) into n;
        if n > 0 then v := v || t || '=' || n || ','; end if;
      exception when others then
        v := v || t || '=ERR' || sqlstate || ',';
      end;
    end loop;
    raise exception using errcode = 'XXS6F', message = 'undo';
  exception when sqlstate 'XXS6F' then
    null;
  end;
  return v;
end $$;
-- The tables whose counts differ between two sweeps, comma separated.
create function pg_temp.diff(p_a text, p_b text) returns text language sql immutable as $$
  select coalesce(string_agg(coalesce(a.k, b.k), ',' order by coalesce(a.k, b.k)), '')
    from (select split_part(x, '=', 1) k, x from unnest(string_to_array(p_a, ',')) x where x <> '') a
    full join (select split_part(x, '=', 1) k, x from unnest(string_to_array(p_b, ',')) x where x <> '') b on a.k = b.k
   where a.x is distinct from b.x
$$;


-- ── PART S: the rules ───────────────────────────────────────────────────────

select is(pg_temp.pols('inventory_items', $$pol.polname = 'aal2_gate'$$), 'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)',
  'S1 inventory_items: the new rule is one RESTRICTIVE rule for all commands, to authenticated, with the helper''s call (in a sub-select) in both clauses');
select is(md5(pg_temp.pols('inventory_items', $$pol.polname <> 'aal2_gate'$$)), 'cbc6dee2dad06b5995291df88792f0c5',
  'S2 inventory_items: the rules the table carried before (every other rule) are unchanged (pinned by md5)');
select is(md5(pg_temp.pols('inventory_items')), '5acd3aecff5592f07c4ef3e7524fd2a2',
  'S3 inventory_items: the whole rule set is the pinned one');
select is((select count(*) from pg_policy pol where pol.polrelid = ('public.' || 'inventory_items')::regclass and not pol.polpermissive), 1::bigint,
  'S4 inventory_items: exactly one restrictive rule on the table');
select is((select relrowsecurity and not relforcerowsecurity from pg_class where oid = ('public.' || 'inventory_items')::regclass), true,
  'S5 inventory_items: row level security is on and not forced');
select is(has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute')
          and has_schema_privilege('authenticated', 'gate', 'usage')
          and not has_function_privilege('anon', 'gate.session_meets_mfa()', 'execute'), true,
  'S6: authenticated may call the helper and use its schema; anon may not call it (the rule is for authenticated only)');
select is((select count(*) from supabase_migrations.schema_migrations where name like '%inventory_items_need_the_authenticator_code'), 1::bigint,
  'S7: the migration is recorded once');
select is((select count(*) from pg_description d join pg_policy pol on pol.oid = d.objoid and d.classoid = 'pg_policy'::regclass
                where pol.polname = 'aal2_gate' and pol.polrelid = any (array[('public.inventory_items')::regclass]::regclass[])), 0::bigint,
  'S8: the rule carries no comment (nothing in it names a number)');

-- ── PART C: the cells with the rules the tables carry ───────────────────────

select is(pg_temp.cells('E1', 'inventory_items'), '0/0/E/E',
  'C inventory_items E1: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.inventory_items.E1]');
select is(pg_temp.cells('E0', 'inventory_items'), '0/0/E/E',
  'C inventory_items E0: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.inventory_items.E0]');
select is(pg_temp.cells('AD', 'inventory_items'), '0/0/E/E',
  'C inventory_items AD: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.inventory_items.AD]');
select is(pg_temp.cells('BX', 'inventory_items'), '0/0/E/E',
  'C inventory_items BX: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.inventory_items.BX]');
select is(pg_temp.cells('E2', 'inventory_items'), pg_temp.cells('E2', 'inventory_items', false),
  'C inventory_items E2: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('NF', 'inventory_items'), pg_temp.cells('NF', 'inventory_items', false),
  'C inventory_items NF: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('UV', 'inventory_items'), pg_temp.cells('UV', 'inventory_items', false),
  'C inventory_items UV: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('ANON', 'inventory_items'), pg_temp.cells('ANON', 'inventory_items', false),
  'C inventory_items ANON: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('SVC', 'inventory_items'), pg_temp.cells('SVC', 'inventory_items', false),
  'C inventory_items SVC: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('E2', 'inventory_items', false), '1/1/E/1',
  'C inventory_items E2: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.inventory_items.E2]');
select is(pg_temp.cells('NF', 'inventory_items', false), '1/1/E/1',
  'C inventory_items NF: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.inventory_items.NF]');
select is(pg_temp.cells('UV', 'inventory_items', false), '1/1/E/1',
  'C inventory_items UV: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.inventory_items.UV]');
select is(pg_temp.cells('ANON', 'inventory_items', false), '0/E/E/E',
  'C inventory_items ANON: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.inventory_items.ANON]');
select is(pg_temp.cells('SVC', 'inventory_items', false), '1/1/1/1',
  'C inventory_items SVC: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.inventory_items.SVC]');
select isnt(pg_temp.cells('E1', 'inventory_items'), pg_temp.cells('E1', 'inventory_items', false),
  'C inventory_items E1: control, the rule changes what this session gets from the table');
select isnt(pg_temp.cells('E0', 'inventory_items'), pg_temp.cells('E0', 'inventory_items', false),
  'C inventory_items E0: control, the rule changes what this session gets from the table');
select isnt(pg_temp.cells('AD', 'inventory_items'), pg_temp.cells('AD', 'inventory_items', false),
  'C inventory_items AD: control, the rule changes what this session gets from the table');

-- ── PART P: the probe, each command judged alone ───────────────────────────

select is(pg_temp.cells('E1', 'inventory_items', true, true), '0/0/0/E',
  'P inventory_items E1: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('E0', 'inventory_items', true, true), '0/0/0/E',
  'P inventory_items E0: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('AD', 'inventory_items', true, true), '0/0/0/E',
  'P inventory_items AD: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('BX', 'inventory_items', true, true), '0/0/0/E',
  'P inventory_items BX: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('E2', 'inventory_items', true, true), '1/1/1/1',
  'P inventory_items E2: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('NF', 'inventory_items', true, true), '1/1/1/1',
  'P inventory_items NF: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('UV', 'inventory_items', true, true), '1/1/1/1',
  'P inventory_items UV: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('ANON', 'inventory_items', true, true), pg_temp.cells('ANON', 'inventory_items', false, true),
  'P inventory_items ANON: anon is not asked by the rule (the same with and without it, with the open rule beside it)');
select is(pg_temp.cells('SVC', 'inventory_items', true, true), '1/1/1/1',
  'P inventory_items SVC: the service role passes (it is not asked)');

-- ── PART D: dependents ──────────────────────────────────────────────────────

select is(pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select public.inventory_value(''#ORG#'')::text')),
  pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select public.inventory_value(''#ORG#'')::text'), 'q', false),
  'D inventory_items, invoker function inventory_value: the answer for E2 is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select public.inventory_value(''#ORG#'')::text')),
  pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select public.inventory_value(''#ORG#'')::text'), 'q', false),
  'D inventory_items, invoker function inventory_value: the answer for NF is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select public.inventory_value(''#ORG#'')::text')),
  pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select public.inventory_value(''#ORG#'')::text'), 'q', false),
  'D inventory_items, invoker function inventory_value: the answer for UV is the same with and without the new rule (not owing a code)');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal1', pg_temp.stmt('E1', 'select public.inventory_value(''#ORG#'')::text')), '0',
  'D inventory_items, invoker function inventory_value: for the session owing its code the answer is the pinned one (it follows the rule when the function or view uses the caller''s rights, and does not when it is a definer function) [D.inventory_items.0.E1]');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal2', pg_temp.stmt('E2', 'select public.inventory_value(''#ORG#'')::text')), '10.00000000',
  'D inventory_items, invoker function inventory_value: control, the answer at the second level, pinned (it is not empty) [D.inventory_items.0.E2]');
select is(pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select public.item_in_org(''#ITEM#'', ''#ORG#'')::text')),
  pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select public.item_in_org(''#ITEM#'', ''#ORG#'')::text'), 'q', false),
  'D inventory_items, definer function item_in_org: the answer for E2 is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select public.item_in_org(''#ITEM#'', ''#ORG#'')::text')),
  pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select public.item_in_org(''#ITEM#'', ''#ORG#'')::text'), 'q', false),
  'D inventory_items, definer function item_in_org: the answer for NF is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select public.item_in_org(''#ITEM#'', ''#ORG#'')::text')),
  pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select public.item_in_org(''#ITEM#'', ''#ORG#'')::text'), 'q', false),
  'D inventory_items, definer function item_in_org: the answer for UV is the same with and without the new rule (not owing a code)');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal1', pg_temp.stmt('E1', 'select public.item_in_org(''#ITEM#'', ''#ORG#'')::text')), 'true',
  'D inventory_items, definer function item_in_org: for the session owing its code the answer is the pinned one (it follows the rule when the function or view uses the caller''s rights, and does not when it is a definer function) [D.inventory_items.1.E1]');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal2', pg_temp.stmt('E2', 'select public.item_in_org(''#ITEM#'', ''#ORG#'')::text')), 'true',
  'D inventory_items, definer function item_in_org: control, the answer at the second level, pinned (it is not empty) [D.inventory_items.1.E2]');
select is(pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select count(*)::text from public.vw_inventory_valuation_by_warehouse where organization_id = ''#ORG#''')),
  pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select count(*)::text from public.vw_inventory_valuation_by_warehouse where organization_id = ''#ORG#'''), 'q', false),
  'D inventory_items, view with the callers rights: the answer for E2 is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select count(*)::text from public.vw_inventory_valuation_by_warehouse where organization_id = ''#ORG#''')),
  pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select count(*)::text from public.vw_inventory_valuation_by_warehouse where organization_id = ''#ORG#'''), 'q', false),
  'D inventory_items, view with the callers rights: the answer for NF is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select count(*)::text from public.vw_inventory_valuation_by_warehouse where organization_id = ''#ORG#''')),
  pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select count(*)::text from public.vw_inventory_valuation_by_warehouse where organization_id = ''#ORG#'''), 'q', false),
  'D inventory_items, view with the callers rights: the answer for UV is the same with and without the new rule (not owing a code)');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal1', pg_temp.stmt('E1', 'select count(*)::text from public.vw_inventory_valuation_by_warehouse where organization_id = ''#ORG#''')), '0',
  'D inventory_items, view with the callers rights: for the session owing its code the answer is the pinned one (it follows the rule when the function or view uses the caller''s rights, and does not when it is a definer function) [D.inventory_items.2.E1]');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal2', pg_temp.stmt('E2', 'select count(*)::text from public.vw_inventory_valuation_by_warehouse where organization_id = ''#ORG#''')), '1',
  'D inventory_items, view with the callers rights: control, the answer at the second level, pinned (it is not empty) [D.inventory_items.2.E2]');
select is(pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'update public.inventory_items set status = ''archived'' where id = ''a06f0000-0000-4000-8000-0000000000d1'''), 'w') || '|' || pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'select (archived_at is not null)::text from public.inventory_items where id = ''a06f0000-0000-4000-8000-0000000000d1'''), 'q', true, pg_temp.stmt('SVC', 'update public.inventory_items set status = ''archived'' where id = ''a06f0000-0000-4000-8000-0000000000d1''')),
  pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'update public.inventory_items set status = ''archived'' where id = ''a06f0000-0000-4000-8000-0000000000d1'''), 'w', false) || '|' || pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'select (archived_at is not null)::text from public.inventory_items where id = ''a06f0000-0000-4000-8000-0000000000d1'''), 'q', false, pg_temp.stmt('SVC', 'update public.inventory_items set status = ''archived'' where id = ''a06f0000-0000-4000-8000-0000000000d1''')),
  'D inventory_items: trigger fired by a service role write still works for the service role (same result with and without the rule)');
select is(pg_temp.run('postgres', null, null, 'select ''ran''::text from (select public.refresh_org_daily_stats(null, 3)) x limit 1', 'q'), 'ran',
  'D cron: the scheduled job (refresh_org_daily_stats, run as the database owner with no account) still runs');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal1', $q$select public.get_request_context() ->> 'user_id'$q$), 'a06f0000-0000-4000-8000-0000000000a2'::text,
  'D context: get_request_context (invoker, allowed to the session owing its code) still answers the account''s own id');

-- ── PART G: the sweep ───────────────────────────────────────────────────────

create temp table sw as select s.label, pg_temp.sweep(s.label, true) as gate_on, pg_temp.sweep(s.label, false) as gate_off from ses s;

select is((select string_agg(label, ',' order by label) from sw where gate_on = gate_off and label in ('E2', 'NF', 'UV', 'ANON', 'SVC')), 'ANON,E2,NF,SVC,UV',
  'G1: for the sessions that are not owing a code, the rows seen in every table of public are the same with and without the new rule');
select is((select pg_temp.diff(gate_on, gate_off) from sw where label = 'E1'), 'inventory_items',
  'G2: for the session owing its code the tables whose row counts change are the ones of this file and the tables whose rules read them (pinned) [G.E1.inventory_items]');
select is((select pg_temp.diff(gate_on, gate_off) from sw where label = 'AD'), 'inventory_items',
  'G3: the same for the enrolled admin (pinned) [G.AD.inventory_items]');
select is((select (length(gate_off) - length(replace(gate_off, ',', '')))::int from sw where label = 'E2') >= 6, true,
  'G4: control, the sweep sees at least six non-empty tables at the second level');
select is((select gate_on from sw where label = 'E1') = (select gate_on from sw where label = 'E0'), true,
  'G5: no level claim and the first level are the same session for the rule');

-- ── PART A: the preflight, lock prelude and post-check, replayed ────────────

select is(pg_temp.mig_count('$pre_inventory_items_gate_a$') || '/' || pg_temp.mig_count('$pre_inventory_items_gate_b$') || '/' || pg_temp.mig_count('$lock_inventory_items_gate$') || '/' || pg_temp.mig_count('$post_inventory_items_gate_a$') || '/' || pg_temp.mig_count('$post_inventory_items_gate_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the two preflight blocks, the lock prelude and the two post-check blocks once each (this file runs that text)');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', null) ~ '^55000:inventory_items_gate_preflight:.*session or restrictive rule', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint inventory_items_gate_preflight)');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_inventory_items_gate_b$', 'select pg_temp.gate_off()'), 'ok/ok',
  'A2: on the tables as they were before the migration (the new rule removed) both preflight blocks pass');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.inventory_items for select to authenticated using (true)') ~ '^55000:inventory_items_gate_preflight:.*public.inventory_items[(]policies[)] drifted', true,
  'A3 inventory_items: a rule of any other name on the table makes the preflight stop');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); drop policy inventory_items_delete on public.inventory_items') ~ '^55000:inventory_items_gate_preflight:.*public.inventory_items[(]policies[)] drifted', true,
  'A4 inventory_items: a missing existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); alter policy inventory_items_delete on public.inventory_items using (true)') ~ '^55000:inventory_items_gate_preflight:.*public.inventory_items[(]policies[)] drifted', true,
  'A5 inventory_items: a changed existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); alter table public.inventory_items force row level security') ~ '^55000:inventory_items_gate_preflight:.*drifted', true,
  'A6 inventory_items: forced row level security makes the preflight stop');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); alter table public.inventory_items disable row level security') ~ '^55000:inventory_items_gate_preflight:.*drifted', true,
  'A7 inventory_items: row level security off makes the preflight stop');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.inventory_items as restrictive for select to authenticated using (true)') ~ '^55000:inventory_items_gate_preflight:.*session or restrictive rule', true,
  'A8 inventory_items: another restrictive rule makes the preflight stop');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); create policy aal2_gate_old on public.inventory_items for select to authenticated using (true)') ~ '^55000:inventory_items_gate_preflight:.*session or restrictive rule', true,
  'A24 inventory_items: a permissive rule whose name starts with aal2_gate makes the preflight stop (any rule of that name is refused, not only a restrictive one)');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:inventory_items_gate_preflight:.*cannot call', true,
  'A9: a helper that authenticated may not execute makes the preflight stop (the helper''s ACL is read)');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:inventory_items_gate_preflight:.*USAGE on schema gate', true,
  'A10: no USAGE on schema gate for authenticated makes the preflight stop');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:inventory_items_gate_preflight:.*session_meets_mfa[(][)] drifted [(]md5', true,
  'A11: a helper whose body is not the one made for it makes the preflight stop (its pin, run with another value)');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off()', '452c02e2416cd29e', '00000000000000aa') ~ '^55000:inventory_items_gate_preflight:.*factor_read_state[(][)] drifted [(]md5', true,
  'A12: a readiness function whose body is not the pinned one makes the preflight stop');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', 'select pg_temp.gate_off(); alter function gate.session_meets_mfa() set search_path = public') ~ '^55000:inventory_items_gate_preflight:.*session_meets_mfa[(][)] drifted', true,
  'A13: a helper whose search_path is not the pinned one makes the preflight stop (its posture is read)');
select is(pg_temp.try_block('$pre_inventory_items_gate_a$', null, 'if v_n <> 0 then', 'if false then') ~ '^55000:inventory_items_gate_preflight:.*drifted', true,
  'A13b: with the check for a second run taken out, the pinned rule list still stops a second run (a second line of defence)');
select is(pg_temp.try_block('$pre_inventory_items_gate_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:inventory_items_gate_preflight:.*answered blind' and pg_temp.try_block('$pre_inventory_items_gate_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:inventory_items_gate_preflight:.*answered catalog' and pg_temp.try_block('$pre_inventory_items_gate_b$', 'select pg_temp.gate_off(); drop function gate.factor_read_state()') ~ '^55000:inventory_items_gate_preflight:.*answered error' and pg_temp.try_block('$pre_inventory_items_gate_b$', 'select pg_temp.gate_off()') = 'ok', true,
  'A14: the readiness block stops (55000, hint inventory_items_gate_preflight, the state named) when gate.factor_read_state() answers blind or catalog or cannot be called, and passes when it answers ok');
select is(pg_temp.locks_after(pg_temp.mig('$lock_inventory_items_gate$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.inventory_items']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A15: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');
select is(pg_temp.try_block('$post_inventory_items_gate_a$', null), 'ok',
  'A16: the post-check passes on the state the migration leaves');
select is(pg_temp.try_block('$post_inventory_items_gate_a$', 'select pg_temp.gate_off()') ~ '^55000:inventory_items_gate_postcheck:.*drifted', true,
  'A17: the post-check stops on the tables without the new rule');
select is(pg_temp.try_block('$post_inventory_items_gate_a$', 'drop policy aal2_gate on public.inventory_items') ~ '^55000:inventory_items_gate_postcheck:.*public.inventory_items[(]policies[)] drifted', true,
  'A18 inventory_items: the post-check stops when the new rule is missing on this table');
select is(pg_temp.try_block('$post_inventory_items_gate_a$', 'alter policy aal2_gate on public.inventory_items using (true)') ~ '^55000:inventory_items_gate_postcheck:.*drifted' and pg_temp.try_block('$post_inventory_items_gate_a$', 'alter policy aal2_gate on public.inventory_items with check (true)') ~ '^55000:inventory_items_gate_postcheck:.*drifted' and pg_temp.try_block('$post_inventory_items_gate_a$', 'alter policy aal2_gate on public.inventory_items to public') ~ '^55000:inventory_items_gate_postcheck:.*drifted', true,
  'A19 inventory_items: the post-check stops when the new rule''s clause or role is changed');
select is(pg_temp.try_block('$post_inventory_items_gate_a$', 'create policy zz_probe on public.inventory_items as restrictive for select to authenticated using (true)') ~ '^55000:inventory_items_gate_postcheck:.*drifted' and pg_temp.try_block('$post_inventory_items_gate_a$', 'alter policy inventory_items_delete on public.inventory_items using (true)') ~ '^55000:inventory_items_gate_postcheck:.*drifted', true,
  'A20 inventory_items: the post-check stops on an extra rule and on a changed old rule');
select is(pg_temp.try_block('$post_inventory_items_gate_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:inventory_items_gate_postcheck:.*helper grants drifted', true,
  'A21: the post-check stops on a helper that authenticated may not execute');
select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%inventory_items_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%', true,
  'A22: the last recorded statement resets lock_timeout');
select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%inventory_items_need_the_authenticator_code' order by n limit 1) ~ 'set lock_timeout = ''900ms''', true,
  'A23: the first recorded statement sets lock_timeout to 900 ms (the policy statement waits for a lock for under a second, never for the session default)');
select is(pg_temp.try_block('$post_inventory_items_gate_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:inventory_items_gate_postcheck:.*answered blind' and pg_temp.try_block('$post_inventory_items_gate_b$', 'drop function gate.factor_read_state()') ~ '^55000:inventory_items_gate_postcheck:.*answered error' and pg_temp.try_block('$post_inventory_items_gate_b$', null) = 'ok', true,
  'A23: the post-check readiness block stops on the same states and passes when the state is ok');

-- ── PART M: mutation controls (undone) ──────────────────────────────────────

select is(pg_temp.cells('E1', 'inventory_items', true, true, 'drop policy aal2_gate on public.inventory_items; create policy aal2_gate on public.inventory_items for all to authenticated using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()))'), '1/1/1/1',
  'M1 with the rule permissive instead of restrictive, the enrolled session at the first level reads, updates, deletes and inserts (restrictive is what combines it with the old rules by AND)');
select is(pg_temp.cells('E1', 'inventory_items', true, true, 'drop policy aal2_gate on public.inventory_items'), '1/1/1/1',
  'M2 with the rule missing, the enrolled session at the first level is not refused on any command');
select is(pg_temp.cells('E1', 'inventory_items', true, true, 'alter policy aal2_gate on public.inventory_items using (true)'), '1/E/1/E',
  'M3 with USING true (the check kept), the enrolled session at the first level reads and deletes, and is still refused on insert and on update (an update must also pass the check)');
select is(pg_temp.cells('E1', 'inventory_items', true, true, 'alter policy aal2_gate on public.inventory_items with check (true)'), '0/0/0/1',
  'M4 with WITH CHECK true (USING kept), the enrolled session at the first level is not refused on insert');
select is(pg_temp.cells('E1', 'inventory_items', true, true, 'drop policy aal2_gate on public.inventory_items; create policy aal2_gate on public.inventory_items as restrictive for select to authenticated using ((select gate.session_meets_mfa()))'), '0/0/0/1',
  'M5 with the rule for select only, the enrolled session at the first level is refused on reading and not on writing');
select is(pg_temp.cells('E1', 'inventory_items', true, true, 'drop policy aal2_gate on public.inventory_items; create policy aal2_gate on public.inventory_items as restrictive for insert to authenticated with check ((select gate.session_meets_mfa()))'), '1/1/1/E',
  'M6 with the rule for insert only, the enrolled session at the first level reads, updates and deletes');
select is(pg_temp.cells('E1', 'inventory_items', true, true, 'alter policy aal2_gate on public.inventory_items using ((select gate.session_meets_mfa()) or true)'), '1/E/1/E',
  'M7 with a term that is always true added to the USING clause, the enrolled session at the first level reads and deletes again (the rule must stay strict in both clauses)');
select is(pg_temp.cells('E2', 'inventory_items', true, true, 'alter policy aal2_gate on public.inventory_items using (not (select gate.session_meets_mfa())) with check (not (select gate.session_meets_mfa()))'), '0/0/0/E',
  'M8 with the helper negated, the session at the second level is the one refused (so the pass is the helpers answer, not an accident)');
select is(pg_temp.cells('E1', 'inventory_items', true, true, 'alter policy aal2_gate on public.inventory_items to anon'), '1/1/1/1',
  'M9 with the rule limited to anon, the enrolled session at the first level is not refused (the rule is for authenticated)');

-- ── PART Z: nothing changed ─────────────────────────────────────────────────

select is(md5(pg_temp.pols('inventory_items')), '5acd3aecff5592f07c4ef3e7524fd2a2',
  'Z1 inventory_items: after every undone attempt the rule set is still the pinned one');
select is(((select count(*) from public.inventory_items where organization_id in ('a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b'))), 2::bigint,
  'Z2: after every undone attempt the fixture rows are all there');

select * from finish();
rollback;
