-- supabase/tests/0594_reservations_and_overrides_need_the_authenticator_code.test.sql
-- pgTAP proof for the migration that creates the RESTRICTIVE rule aal2_gate
-- (FOR ALL, TO authenticated, USING and WITH CHECK gate.session_meets_mfa(),
-- strict, no exception) on public.stock_reservations, public.role_permission_overrides, public.user_permission_overrides.
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads and writes none of
-- the rows. A session at the second level, an account with no verified factor
-- (or only an unverified one), anon and the service role are as they were. The
-- rules already on the tables are not touched.
--
-- NUMBER: no check reads a migration number. The recorded statements are found
-- by the migration's name (reservations_and_overrides_need_the_authenticator_code) and its blocks by their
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
select plan(181);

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
insert into public.stock_reservations (id, organization_id, item_id, warehouse_id, quantity) values ('a06f0000-0000-4000-8000-000000000141', 'a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-0000000000d1', 'a06f0000-0000-4000-8000-0000000000c1', 1), ('a06f0000-0000-4000-8000-000000000142', 'a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000d2', 'a06f0000-0000-4000-8000-0000000000c2', 1);
insert into public.role_permission_overrides (organization_id, role, permission, granted) values ('a06f0000-0000-4000-8000-00000000000a', 'owner', 'items:update', false), ('a06f0000-0000-4000-8000-00000000000b', 'owner', 'items:update', false);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values ('a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-0000000000a2', 'items:update', false), ('a06f0000-0000-4000-8000-00000000000b', 'a06f0000-0000-4000-8000-0000000000b2', 'items:update', false);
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
  ('stock_reservations', 'select count(*) from public.stock_reservations where organization_id = ''#ORG#''', 'update public.stock_reservations set quantity = quantity where organization_id = ''#ORG#''', 'delete from public.stock_reservations where organization_id = ''#ORG#''', 'insert into public.stock_reservations (organization_id, item_id, warehouse_id, quantity) values (''#ORG#'', ''#ITEM#'', ''#WH#'', 1)'),
  ('role_permission_overrides', 'select count(*) from public.role_permission_overrides where organization_id = ''#ORG#''', 'update public.role_permission_overrides set granted = granted where organization_id = ''#ORG#''', 'delete from public.role_permission_overrides where organization_id = ''#ORG#''', 'insert into public.role_permission_overrides (organization_id, role, permission, granted) values (''#ORG#'', ''viewer'', ''items:delete'', false)'),
  ('user_permission_overrides', 'select count(*) from public.user_permission_overrides where organization_id = ''#ORG#''', 'update public.user_permission_overrides set granted = granted where organization_id = ''#ORG#''', 'delete from public.user_permission_overrides where organization_id = ''#ORG#''', 'insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values (''#ORG#'', ''#USER#'', ''items:delete'', false)');
grant select on spec to public;


-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The new rule removed on the tables of this file (for the control runs; only ever inside an undone block).
create function pg_temp.gate_off() returns void language plpgsql as $$
declare t text;
begin
  foreach t in array array['stock_reservations', 'role_permission_overrides', 'user_permission_overrides'] loop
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
   where m.name like '%reservations_and_overrides_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%reservations_and_overrides_need_the_authenticator_code' and position(p_tag in st) > 0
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

select is(pg_temp.pols('stock_reservations', $$pol.polname = 'aal2_gate'$$), 'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)',
  'S1 stock_reservations: the new rule is one RESTRICTIVE rule for all commands, to authenticated, with the helper''s call (in a sub-select) in both clauses');
select is(md5(pg_temp.pols('stock_reservations', $$pol.polname <> 'aal2_gate'$$)), '3f0911e0879883d22fe5b6fee946893b',
  'S2 stock_reservations: the rules the table carried before (every other rule) are unchanged (pinned by md5)');
select is(md5(pg_temp.pols('stock_reservations')), 'c9ad32a4086001f87e10bd69ffcf5c59',
  'S3 stock_reservations: the whole rule set is the pinned one');
select is((select count(*) from pg_policy pol where pol.polrelid = ('public.' || 'stock_reservations')::regclass and not pol.polpermissive), 1::bigint,
  'S4 stock_reservations: exactly one restrictive rule on the table');
select is((select relrowsecurity and not relforcerowsecurity from pg_class where oid = ('public.' || 'stock_reservations')::regclass), true,
  'S5 stock_reservations: row level security is on and not forced');
select is(pg_temp.pols('role_permission_overrides', $$pol.polname = 'aal2_gate'$$), 'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)',
  'S1 role_permission_overrides: the new rule is one RESTRICTIVE rule for all commands, to authenticated, with the helper''s call (in a sub-select) in both clauses');
select is(md5(pg_temp.pols('role_permission_overrides', $$pol.polname <> 'aal2_gate'$$)), '54e50184f0eb2a8df19e30353f7ecb2d',
  'S2 role_permission_overrides: the rules the table carried before (every other rule) are unchanged (pinned by md5)');
select is(md5(pg_temp.pols('role_permission_overrides')), '8d4422e35b9903b5257a3ea218feeba8',
  'S3 role_permission_overrides: the whole rule set is the pinned one');
select is((select count(*) from pg_policy pol where pol.polrelid = ('public.' || 'role_permission_overrides')::regclass and not pol.polpermissive), 1::bigint,
  'S4 role_permission_overrides: exactly one restrictive rule on the table');
select is((select relrowsecurity and not relforcerowsecurity from pg_class where oid = ('public.' || 'role_permission_overrides')::regclass), true,
  'S5 role_permission_overrides: row level security is on and not forced');
select is(pg_temp.pols('user_permission_overrides', $$pol.polname = 'aal2_gate'$$), 'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)',
  'S1 user_permission_overrides: the new rule is one RESTRICTIVE rule for all commands, to authenticated, with the helper''s call (in a sub-select) in both clauses');
select is(md5(pg_temp.pols('user_permission_overrides', $$pol.polname <> 'aal2_gate'$$)), '1f00c7846209e6585adfacc6e33617b2',
  'S2 user_permission_overrides: the rules the table carried before (every other rule) are unchanged (pinned by md5)');
select is(md5(pg_temp.pols('user_permission_overrides')), 'e961210807328c3a549332ebde7634e2',
  'S3 user_permission_overrides: the whole rule set is the pinned one');
select is((select count(*) from pg_policy pol where pol.polrelid = ('public.' || 'user_permission_overrides')::regclass and not pol.polpermissive), 1::bigint,
  'S4 user_permission_overrides: exactly one restrictive rule on the table');
select is((select relrowsecurity and not relforcerowsecurity from pg_class where oid = ('public.' || 'user_permission_overrides')::regclass), true,
  'S5 user_permission_overrides: row level security is on and not forced');
select is(has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute')
          and has_schema_privilege('authenticated', 'gate', 'usage')
          and not has_function_privilege('anon', 'gate.session_meets_mfa()', 'execute'), true,
  'S6: authenticated may call the helper and use its schema; anon may not call it (the rule is for authenticated only)');
select is((select count(*) from supabase_migrations.schema_migrations where name like '%reservations_and_overrides_need_the_authenticator_code'), 1::bigint,
  'S7: the migration is recorded once');
select is((select count(*) from pg_description d join pg_policy pol on pol.oid = d.objoid and d.classoid = 'pg_policy'::regclass
                where pol.polname = 'aal2_gate' and pol.polrelid = any (array[('public.stock_reservations')::regclass, ('public.role_permission_overrides')::regclass, ('public.user_permission_overrides')::regclass]::regclass[])), 0::bigint,
  'S8: the rule carries no comment (nothing in it names a number)');

-- ── PART C: the cells with the rules the tables carry ───────────────────────

select is(pg_temp.cells('E1', 'stock_reservations'), '0/E/E/E',
  'C stock_reservations E1: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.stock_reservations.E1]');
select is(pg_temp.cells('E0', 'stock_reservations'), '0/E/E/E',
  'C stock_reservations E0: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.stock_reservations.E0]');
select is(pg_temp.cells('AD', 'stock_reservations'), '0/E/E/E',
  'C stock_reservations AD: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.stock_reservations.AD]');
select is(pg_temp.cells('BX', 'stock_reservations'), '0/E/E/E',
  'C stock_reservations BX: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.stock_reservations.BX]');
select is(pg_temp.cells('E2', 'stock_reservations'), pg_temp.cells('E2', 'stock_reservations', false),
  'C stock_reservations E2: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('NF', 'stock_reservations'), pg_temp.cells('NF', 'stock_reservations', false),
  'C stock_reservations NF: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('UV', 'stock_reservations'), pg_temp.cells('UV', 'stock_reservations', false),
  'C stock_reservations UV: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('ANON', 'stock_reservations'), pg_temp.cells('ANON', 'stock_reservations', false),
  'C stock_reservations ANON: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('SVC', 'stock_reservations'), pg_temp.cells('SVC', 'stock_reservations', false),
  'C stock_reservations SVC: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('E2', 'stock_reservations', false), '1/E/E/E',
  'C stock_reservations E2: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.stock_reservations.E2]');
select is(pg_temp.cells('NF', 'stock_reservations', false), '1/E/E/E',
  'C stock_reservations NF: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.stock_reservations.NF]');
select is(pg_temp.cells('UV', 'stock_reservations', false), '1/E/E/E',
  'C stock_reservations UV: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.stock_reservations.UV]');
select is(pg_temp.cells('ANON', 'stock_reservations', false), '0/E/E/E',
  'C stock_reservations ANON: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.stock_reservations.ANON]');
select is(pg_temp.cells('SVC', 'stock_reservations', false), '1/1/1/1',
  'C stock_reservations SVC: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.stock_reservations.SVC]');
select isnt(pg_temp.cells('E1', 'stock_reservations'), pg_temp.cells('E1', 'stock_reservations', false),
  'C stock_reservations E1: control, the rule changes what this session gets from the table');
select isnt(pg_temp.cells('E0', 'stock_reservations'), pg_temp.cells('E0', 'stock_reservations', false),
  'C stock_reservations E0: control, the rule changes what this session gets from the table');
select isnt(pg_temp.cells('AD', 'stock_reservations'), pg_temp.cells('AD', 'stock_reservations', false),
  'C stock_reservations AD: control, the rule changes what this session gets from the table');
select is(pg_temp.cells('E1', 'role_permission_overrides'), '0/0/0/E',
  'C role_permission_overrides E1: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.role_permission_overrides.E1]');
select is(pg_temp.cells('E0', 'role_permission_overrides'), '0/0/0/E',
  'C role_permission_overrides E0: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.role_permission_overrides.E0]');
select is(pg_temp.cells('AD', 'role_permission_overrides'), '0/0/0/E',
  'C role_permission_overrides AD: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.role_permission_overrides.AD]');
select is(pg_temp.cells('BX', 'role_permission_overrides'), '0/0/0/E',
  'C role_permission_overrides BX: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.role_permission_overrides.BX]');
select is(pg_temp.cells('E2', 'role_permission_overrides'), pg_temp.cells('E2', 'role_permission_overrides', false),
  'C role_permission_overrides E2: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('NF', 'role_permission_overrides'), pg_temp.cells('NF', 'role_permission_overrides', false),
  'C role_permission_overrides NF: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('UV', 'role_permission_overrides'), pg_temp.cells('UV', 'role_permission_overrides', false),
  'C role_permission_overrides UV: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('ANON', 'role_permission_overrides'), pg_temp.cells('ANON', 'role_permission_overrides', false),
  'C role_permission_overrides ANON: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('SVC', 'role_permission_overrides'), pg_temp.cells('SVC', 'role_permission_overrides', false),
  'C role_permission_overrides SVC: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('E2', 'role_permission_overrides', false), '1/1/1/1',
  'C role_permission_overrides E2: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.role_permission_overrides.E2]');
select is(pg_temp.cells('NF', 'role_permission_overrides', false), '1/1/1/1',
  'C role_permission_overrides NF: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.role_permission_overrides.NF]');
select is(pg_temp.cells('UV', 'role_permission_overrides', false), '1/1/1/1',
  'C role_permission_overrides UV: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.role_permission_overrides.UV]');
select is(pg_temp.cells('ANON', 'role_permission_overrides', false), '0/0/0/E',
  'C role_permission_overrides ANON: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.role_permission_overrides.ANON]');
select is(pg_temp.cells('SVC', 'role_permission_overrides', false), '1/1/1/1',
  'C role_permission_overrides SVC: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.role_permission_overrides.SVC]');
select isnt(pg_temp.cells('E1', 'role_permission_overrides'), pg_temp.cells('E1', 'role_permission_overrides', false),
  'C role_permission_overrides E1: control, the rule changes what this session gets from the table');
select isnt(pg_temp.cells('E0', 'role_permission_overrides'), pg_temp.cells('E0', 'role_permission_overrides', false),
  'C role_permission_overrides E0: control, the rule changes what this session gets from the table');
select isnt(pg_temp.cells('AD', 'role_permission_overrides'), pg_temp.cells('AD', 'role_permission_overrides', false),
  'C role_permission_overrides AD: control, the rule changes what this session gets from the table');
select is(pg_temp.cells('E1', 'user_permission_overrides'), '0/0/0/E',
  'C user_permission_overrides E1: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.user_permission_overrides.E1]');
select is(pg_temp.cells('E0', 'user_permission_overrides'), '0/0/0/E',
  'C user_permission_overrides E0: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.user_permission_overrides.E0]');
select is(pg_temp.cells('AD', 'user_permission_overrides'), '0/0/0/E',
  'C user_permission_overrides AD: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.user_permission_overrides.AD]');
select is(pg_temp.cells('BX', 'user_permission_overrides'), '0/0/0/E',
  'C user_permission_overrides BX: a session owing its code reads no row and its writes touch none (pinned); the same cells without the rule are in the next checks [C.user_permission_overrides.BX]');
select is(pg_temp.cells('E2', 'user_permission_overrides'), pg_temp.cells('E2', 'user_permission_overrides', false),
  'C user_permission_overrides E2: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('NF', 'user_permission_overrides'), pg_temp.cells('NF', 'user_permission_overrides', false),
  'C user_permission_overrides NF: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('UV', 'user_permission_overrides'), pg_temp.cells('UV', 'user_permission_overrides', false),
  'C user_permission_overrides UV: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('ANON', 'user_permission_overrides'), pg_temp.cells('ANON', 'user_permission_overrides', false),
  'C user_permission_overrides ANON: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('SVC', 'user_permission_overrides'), pg_temp.cells('SVC', 'user_permission_overrides', false),
  'C user_permission_overrides SVC: identical with and without the new rule (this session is not owing a code)');
select is(pg_temp.cells('E2', 'user_permission_overrides', false), '1/1/1/1',
  'C user_permission_overrides E2: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.user_permission_overrides.E2]');
select is(pg_temp.cells('NF', 'user_permission_overrides', false), '1/1/1/1',
  'C user_permission_overrides NF: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.user_permission_overrides.NF]');
select is(pg_temp.cells('UV', 'user_permission_overrides', false), '1/1/1/1',
  'C user_permission_overrides UV: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.user_permission_overrides.UV]');
select is(pg_temp.cells('ANON', 'user_permission_overrides', false), '0/0/0/E',
  'C user_permission_overrides ANON: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.user_permission_overrides.ANON]');
select is(pg_temp.cells('SVC', 'user_permission_overrides', false), '1/1/1/1',
  'C user_permission_overrides SVC: control, the cells without the rule, pinned (they are not empty for the sessions that can use the table) [C.user_permission_overrides.SVC]');
select isnt(pg_temp.cells('E1', 'user_permission_overrides'), pg_temp.cells('E1', 'user_permission_overrides', false),
  'C user_permission_overrides E1: control, the rule changes what this session gets from the table');
select isnt(pg_temp.cells('E0', 'user_permission_overrides'), pg_temp.cells('E0', 'user_permission_overrides', false),
  'C user_permission_overrides E0: control, the rule changes what this session gets from the table');
select isnt(pg_temp.cells('AD', 'user_permission_overrides'), pg_temp.cells('AD', 'user_permission_overrides', false),
  'C user_permission_overrides AD: control, the rule changes what this session gets from the table');

-- ── PART P: the probe, each command judged alone ───────────────────────────

select is(pg_temp.cells('E1', 'stock_reservations', true, true), '0/0/0/E',
  'P stock_reservations E1: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('E0', 'stock_reservations', true, true), '0/0/0/E',
  'P stock_reservations E0: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('AD', 'stock_reservations', true, true), '0/0/0/E',
  'P stock_reservations AD: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('BX', 'stock_reservations', true, true), '0/0/0/E',
  'P stock_reservations BX: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('E2', 'stock_reservations', true, true), '1/1/1/1',
  'P stock_reservations E2: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('NF', 'stock_reservations', true, true), '1/1/1/1',
  'P stock_reservations NF: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('UV', 'stock_reservations', true, true), '1/1/1/1',
  'P stock_reservations UV: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('ANON', 'stock_reservations', true, true), pg_temp.cells('ANON', 'stock_reservations', false, true),
  'P stock_reservations ANON: anon is not asked by the rule (the same with and without it, with the open rule beside it)');
select is(pg_temp.cells('SVC', 'stock_reservations', true, true), '1/1/1/1',
  'P stock_reservations SVC: the service role passes (it is not asked)');
select is(pg_temp.cells('E1', 'role_permission_overrides', true, true), '0/0/0/E',
  'P role_permission_overrides E1: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('E0', 'role_permission_overrides', true, true), '0/0/0/E',
  'P role_permission_overrides E0: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('AD', 'role_permission_overrides', true, true), '0/0/0/E',
  'P role_permission_overrides AD: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('BX', 'role_permission_overrides', true, true), '0/0/0/E',
  'P role_permission_overrides BX: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('E2', 'role_permission_overrides', true, true), '1/1/1/1',
  'P role_permission_overrides E2: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('NF', 'role_permission_overrides', true, true), '1/1/1/1',
  'P role_permission_overrides NF: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('UV', 'role_permission_overrides', true, true), '1/1/1/1',
  'P role_permission_overrides UV: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('ANON', 'role_permission_overrides', true, true), pg_temp.cells('ANON', 'role_permission_overrides', false, true),
  'P role_permission_overrides ANON: anon is not asked by the rule (the same with and without it, with the open rule beside it)');
select is(pg_temp.cells('SVC', 'role_permission_overrides', true, true), '1/1/1/1',
  'P role_permission_overrides SVC: the service role passes (it is not asked)');
select is(pg_temp.cells('E1', 'user_permission_overrides', true, true), '0/0/0/E',
  'P user_permission_overrides E1: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('E0', 'user_permission_overrides', true, true), '0/0/0/E',
  'P user_permission_overrides E0: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('AD', 'user_permission_overrides', true, true), '0/0/0/E',
  'P user_permission_overrides AD: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('BX', 'user_permission_overrides', true, true), '0/0/0/E',
  'P user_permission_overrides BX: with a rule that accepts everything beside it, the session owing its code still reads no row and is refused on update, delete and insert (the new rule on each command)');
select is(pg_temp.cells('E2', 'user_permission_overrides', true, true), '1/1/1/1',
  'P user_permission_overrides E2: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('NF', 'user_permission_overrides', true, true), '1/1/1/1',
  'P user_permission_overrides NF: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('UV', 'user_permission_overrides', true, true), '1/1/1/1',
  'P user_permission_overrides UV: the same probe, a session that is not owing a code reads, updates, deletes and inserts');
select is(pg_temp.cells('ANON', 'user_permission_overrides', true, true), pg_temp.cells('ANON', 'user_permission_overrides', false, true),
  'P user_permission_overrides ANON: anon is not asked by the rule (the same with and without it, with the open rule beside it)');
select is(pg_temp.cells('SVC', 'user_permission_overrides', true, true), '1/1/1/1',
  'P user_permission_overrides SVC: the service role passes (it is not asked)');

-- ── PART D: dependents ──────────────────────────────────────────────────────

select is(pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select coalesce(sum(quantity), 0)::text from public.stock_reservations where item_id = ''#ITEM#'' and released_at is null')),
  pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select coalesce(sum(quantity), 0)::text from public.stock_reservations where item_id = ''#ITEM#'' and released_at is null'), 'q', false),
  'D stock_reservations, read of the rows as the order catalog sends it: the answer for E2 is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select coalesce(sum(quantity), 0)::text from public.stock_reservations where item_id = ''#ITEM#'' and released_at is null')),
  pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select coalesce(sum(quantity), 0)::text from public.stock_reservations where item_id = ''#ITEM#'' and released_at is null'), 'q', false),
  'D stock_reservations, read of the rows as the order catalog sends it: the answer for NF is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select coalesce(sum(quantity), 0)::text from public.stock_reservations where item_id = ''#ITEM#'' and released_at is null')),
  pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select coalesce(sum(quantity), 0)::text from public.stock_reservations where item_id = ''#ITEM#'' and released_at is null'), 'q', false),
  'D stock_reservations, read of the rows as the order catalog sends it: the answer for UV is the same with and without the new rule (not owing a code)');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal1', pg_temp.stmt('E1', 'select coalesce(sum(quantity), 0)::text from public.stock_reservations where item_id = ''#ITEM#'' and released_at is null')), '0',
  'D stock_reservations, read of the rows as the order catalog sends it: for the session owing its code the answer is the pinned one (it follows the rule when the function or view uses the caller''s rights, and does not when it is a definer function) [D.stock_reservations.0.E1]');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal2', pg_temp.stmt('E2', 'select coalesce(sum(quantity), 0)::text from public.stock_reservations where item_id = ''#ITEM#'' and released_at is null')), '1.0000',
  'D stock_reservations, read of the rows as the order catalog sends it: control, the answer at the second level, pinned (it is not empty) [D.stock_reservations.0.E2]');
select is(pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'update public.stock_reservations set released_reason = ''x'' where id = ''a06f0000-0000-4000-8000-000000000141'''), 'w') || '|' || pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'select released_reason from public.stock_reservations where id = ''a06f0000-0000-4000-8000-000000000141'''), 'q', true, pg_temp.stmt('SVC', 'update public.stock_reservations set released_reason = ''x'' where id = ''a06f0000-0000-4000-8000-000000000141''')),
  pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'update public.stock_reservations set released_reason = ''x'' where id = ''a06f0000-0000-4000-8000-000000000141'''), 'w', false) || '|' || pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'select released_reason from public.stock_reservations where id = ''a06f0000-0000-4000-8000-000000000141'''), 'q', false, pg_temp.stmt('SVC', 'update public.stock_reservations set released_reason = ''x'' where id = ''a06f0000-0000-4000-8000-000000000141''')),
  'D stock_reservations: write by a service role still works for the service role (same result with and without the rule)');
select is(pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,role_overrides}'') o), ''none'')')),
  pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,role_overrides}'') o), ''none'')'), 'q', false),
  'D role_permission_overrides, invoker function get_request_context (the role overrides it returns): the answer for E2 is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,role_overrides}'') o), ''none'')')),
  pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,role_overrides}'') o), ''none'')'), 'q', false),
  'D role_permission_overrides, invoker function get_request_context (the role overrides it returns): the answer for NF is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,role_overrides}'') o), ''none'')')),
  pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,role_overrides}'') o), ''none'')'), 'q', false),
  'D role_permission_overrides, invoker function get_request_context (the role overrides it returns): the answer for UV is the same with and without the new rule (not owing a code)');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal1', pg_temp.stmt('E1', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,role_overrides}'') o), ''none'')')), 'none',
  'D role_permission_overrides, invoker function get_request_context (the role overrides it returns): for the session owing its code the answer is the pinned one (it follows the rule when the function or view uses the caller''s rights, and does not when it is a definer function) [D.role_permission_overrides.0.E1]');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal2', pg_temp.stmt('E2', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,role_overrides}'') o), ''none'')')), 'items:update:false',
  'D role_permission_overrides, invoker function get_request_context (the role overrides it returns): control, the answer at the second level, pinned (it is not empty) [D.role_permission_overrides.0.E2]');
select is(pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'update public.role_permission_overrides set granted = false where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and role = ''owner'''), 'w') || '|' || pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'select granted::text from public.role_permission_overrides where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and role = ''owner'''), 'q', true, pg_temp.stmt('SVC', 'update public.role_permission_overrides set granted = false where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and role = ''owner''')),
  pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'update public.role_permission_overrides set granted = false where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and role = ''owner'''), 'w', false) || '|' || pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'select granted::text from public.role_permission_overrides where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and role = ''owner'''), 'q', false, pg_temp.stmt('SVC', 'update public.role_permission_overrides set granted = false where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and role = ''owner''')),
  'D role_permission_overrides: trigger fired by a service role write still works for the service role (same result with and without the rule)');
select is(pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,user_overrides}'') o), ''none'')')),
  pg_temp.run((select rl from ses where label = 'E2'), (select sub from ses where label = 'E2'), (select aal from ses where label = 'E2'), pg_temp.stmt('E2', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,user_overrides}'') o), ''none'')'), 'q', false),
  'D user_permission_overrides, invoker function get_request_context (the user overrides it returns): the answer for E2 is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,user_overrides}'') o), ''none'')')),
  pg_temp.run((select rl from ses where label = 'NF'), (select sub from ses where label = 'NF'), (select aal from ses where label = 'NF'), pg_temp.stmt('NF', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,user_overrides}'') o), ''none'')'), 'q', false),
  'D user_permission_overrides, invoker function get_request_context (the user overrides it returns): the answer for NF is the same with and without the new rule (not owing a code)');
select is(pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,user_overrides}'') o), ''none'')')),
  pg_temp.run((select rl from ses where label = 'UV'), (select sub from ses where label = 'UV'), (select aal from ses where label = 'UV'), pg_temp.stmt('UV', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,user_overrides}'') o), ''none'')'), 'q', false),
  'D user_permission_overrides, invoker function get_request_context (the user overrides it returns): the answer for UV is the same with and without the new rule (not owing a code)');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal1', pg_temp.stmt('E1', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,user_overrides}'') o), ''none'')')), 'none',
  'D user_permission_overrides, invoker function get_request_context (the user overrides it returns): for the session owing its code the answer is the pinned one (it follows the rule when the function or view uses the caller''s rights, and does not when it is a definer function) [D.user_permission_overrides.0.E1]');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal2', pg_temp.stmt('E2', 'select coalesce((select string_agg(o ->> ''permission'' || '':'' || (o ->> ''granted''), '','') from jsonb_array_elements(public.get_request_context() #> ''{memberships,0,user_overrides}'') o), ''none'')')), 'items:update:false',
  'D user_permission_overrides, invoker function get_request_context (the user overrides it returns): control, the answer at the second level, pinned (it is not empty) [D.user_permission_overrides.0.E2]');
select is(pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'update public.user_permission_overrides set granted = false where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and permission = ''items:update'''), 'w') || '|' || pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'select granted::text from public.user_permission_overrides where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and permission = ''items:update'''), 'q', true, pg_temp.stmt('SVC', 'update public.user_permission_overrides set granted = false where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and permission = ''items:update''')),
  pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'update public.user_permission_overrides set granted = false where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and permission = ''items:update'''), 'w', false) || '|' || pg_temp.run('service_role', null, null, pg_temp.stmt('SVC', 'select granted::text from public.user_permission_overrides where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and permission = ''items:update'''), 'q', false, pg_temp.stmt('SVC', 'update public.user_permission_overrides set granted = false where organization_id = ''a06f0000-0000-4000-8000-00000000000a'' and permission = ''items:update''')),
  'D user_permission_overrides: trigger fired by a service role write still works for the service role (same result with and without the rule)');
select is(pg_temp.run('postgres', null, null, 'select ''ran''::text from (select public.refresh_org_daily_stats(null, 3)) x limit 1', 'q'), 'ran',
  'D cron: the scheduled job (refresh_org_daily_stats, run as the database owner with no account) still runs');
select is(pg_temp.run('authenticated', 'a06f0000-0000-4000-8000-0000000000a2', 'aal1', $q$select public.get_request_context() ->> 'user_id'$q$), 'a06f0000-0000-4000-8000-0000000000a2'::text,
  'D context: get_request_context (invoker, allowed to the session owing its code) still answers the account''s own id');

-- ── PART G: the sweep ───────────────────────────────────────────────────────

create temp table sw as select s.label, pg_temp.sweep(s.label, true) as gate_on, pg_temp.sweep(s.label, false) as gate_off from ses s;

select is((select string_agg(label, ',' order by label) from sw where gate_on = gate_off and label in ('E2', 'NF', 'UV', 'ANON', 'SVC')), 'ANON,E2,NF,SVC,UV',
  'G1: for the sessions that are not owing a code, the rows seen in every table of public are the same with and without the new rule');
select is((select pg_temp.diff(gate_on, gate_off) from sw where label = 'E1'), 'role_permission_overrides,stock_reservations,user_permission_overrides',
  'G2: for the session owing its code the tables whose row counts change are the ones of this file and the tables whose rules read them (pinned) [G.E1.stock_reservations]');
select is((select pg_temp.diff(gate_on, gate_off) from sw where label = 'AD'), 'role_permission_overrides,stock_reservations,user_permission_overrides',
  'G3: the same for the enrolled admin (pinned) [G.AD.stock_reservations]');
select is((select (length(gate_off) - length(replace(gate_off, ',', '')))::int from sw where label = 'E2') >= 6, true,
  'G4: control, the sweep sees at least six non-empty tables at the second level');
select is((select gate_on from sw where label = 'E1') = (select gate_on from sw where label = 'E0'), true,
  'G5: no level claim and the first level are the same session for the rule');

-- ── PART A: the preflight, lock prelude and post-check, replayed ────────────

select is(pg_temp.mig_count('$pre_reservations_overrides_gate_a$') || '/' || pg_temp.mig_count('$pre_reservations_overrides_gate_b$') || '/' || pg_temp.mig_count('$lock_reservations_overrides_gate$') || '/' || pg_temp.mig_count('$post_reservations_overrides_gate_a$') || '/' || pg_temp.mig_count('$post_reservations_overrides_gate_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the two preflight blocks, the lock prelude and the two post-check blocks once each (this file runs that text)');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', null) ~ '^55000:reservations_overrides_gate_preflight:.*session or restrictive rule', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint reservations_overrides_gate_preflight)');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_reservations_overrides_gate_b$', 'select pg_temp.gate_off()'), 'ok/ok',
  'A2: on the tables as they were before the migration (the new rule removed) both preflight blocks pass');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.stock_reservations for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*public.stock_reservations[(]policies[)] drifted', true,
  'A3 stock_reservations: a rule of any other name on the table makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); drop policy stock_reservations_no_delete on public.stock_reservations') ~ '^55000:reservations_overrides_gate_preflight:.*public.stock_reservations[(]policies[)] drifted', true,
  'A4 stock_reservations: a missing existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter policy stock_reservations_no_delete on public.stock_reservations using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*public.stock_reservations[(]policies[)] drifted', true,
  'A5 stock_reservations: a changed existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter table public.stock_reservations force row level security') ~ '^55000:reservations_overrides_gate_preflight:.*drifted', true,
  'A6 stock_reservations: forced row level security makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter table public.stock_reservations disable row level security') ~ '^55000:reservations_overrides_gate_preflight:.*drifted', true,
  'A7 stock_reservations: row level security off makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.stock_reservations as restrictive for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*session or restrictive rule', true,
  'A8 stock_reservations: another restrictive rule makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); create policy aal2_gate_old on public.stock_reservations for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*session or restrictive rule', true,
  'A24 stock_reservations: a permissive rule whose name starts with aal2_gate makes the preflight stop (any rule of that name is refused, not only a restrictive one)');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.role_permission_overrides for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*public.role_permission_overrides[(]policies[)] drifted', true,
  'A3 role_permission_overrides: a rule of any other name on the table makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); drop policy role_permission_overrides_delete on public.role_permission_overrides') ~ '^55000:reservations_overrides_gate_preflight:.*public.role_permission_overrides[(]policies[)] drifted', true,
  'A4 role_permission_overrides: a missing existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter policy role_permission_overrides_delete on public.role_permission_overrides using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*public.role_permission_overrides[(]policies[)] drifted', true,
  'A5 role_permission_overrides: a changed existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter table public.role_permission_overrides force row level security') ~ '^55000:reservations_overrides_gate_preflight:.*drifted', true,
  'A6 role_permission_overrides: forced row level security makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter table public.role_permission_overrides disable row level security') ~ '^55000:reservations_overrides_gate_preflight:.*drifted', true,
  'A7 role_permission_overrides: row level security off makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.role_permission_overrides as restrictive for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*session or restrictive rule', true,
  'A8 role_permission_overrides: another restrictive rule makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); create policy aal2_gate_old on public.role_permission_overrides for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*session or restrictive rule', true,
  'A24 role_permission_overrides: a permissive rule whose name starts with aal2_gate makes the preflight stop (any rule of that name is refused, not only a restrictive one)');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.user_permission_overrides for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*public.user_permission_overrides[(]policies[)] drifted', true,
  'A3 user_permission_overrides: a rule of any other name on the table makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); drop policy user_permission_overrides_delete on public.user_permission_overrides') ~ '^55000:reservations_overrides_gate_preflight:.*public.user_permission_overrides[(]policies[)] drifted', true,
  'A4 user_permission_overrides: a missing existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter policy user_permission_overrides_delete on public.user_permission_overrides using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*public.user_permission_overrides[(]policies[)] drifted', true,
  'A5 user_permission_overrides: a changed existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter table public.user_permission_overrides force row level security') ~ '^55000:reservations_overrides_gate_preflight:.*drifted', true,
  'A6 user_permission_overrides: forced row level security makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter table public.user_permission_overrides disable row level security') ~ '^55000:reservations_overrides_gate_preflight:.*drifted', true,
  'A7 user_permission_overrides: row level security off makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.user_permission_overrides as restrictive for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*session or restrictive rule', true,
  'A8 user_permission_overrides: another restrictive rule makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); create policy aal2_gate_old on public.user_permission_overrides for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_preflight:.*session or restrictive rule', true,
  'A24 user_permission_overrides: a permissive rule whose name starts with aal2_gate makes the preflight stop (any rule of that name is refused, not only a restrictive one)');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:reservations_overrides_gate_preflight:.*cannot call', true,
  'A9: a helper that authenticated may not execute makes the preflight stop (the helper''s ACL is read)');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:reservations_overrides_gate_preflight:.*USAGE on schema gate', true,
  'A10: no USAGE on schema gate for authenticated makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:reservations_overrides_gate_preflight:.*session_meets_mfa[(][)] drifted [(]md5', true,
  'A11: a helper whose body is not the one made for it makes the preflight stop (its pin, run with another value)');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off()', '452c02e2416cd29e', '00000000000000aa') ~ '^55000:reservations_overrides_gate_preflight:.*factor_read_state[(][)] drifted [(]md5', true,
  'A12: a readiness function whose body is not the pinned one makes the preflight stop');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', 'select pg_temp.gate_off(); alter function gate.session_meets_mfa() set search_path = public') ~ '^55000:reservations_overrides_gate_preflight:.*session_meets_mfa[(][)] drifted', true,
  'A13: a helper whose search_path is not the pinned one makes the preflight stop (its posture is read)');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_a$', null, 'if v_n <> 0 then', 'if false then') ~ '^55000:reservations_overrides_gate_preflight:.*drifted', true,
  'A13b: with the check for a second run taken out, the pinned rule list still stops a second run (a second line of defence)');
select is(pg_temp.try_block('$pre_reservations_overrides_gate_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:reservations_overrides_gate_preflight:.*answered blind' and pg_temp.try_block('$pre_reservations_overrides_gate_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:reservations_overrides_gate_preflight:.*answered catalog' and pg_temp.try_block('$pre_reservations_overrides_gate_b$', 'select pg_temp.gate_off(); drop function gate.factor_read_state()') ~ '^55000:reservations_overrides_gate_preflight:.*answered error' and pg_temp.try_block('$pre_reservations_overrides_gate_b$', 'select pg_temp.gate_off()') = 'ok', true,
  'A14: the readiness block stops (55000, hint reservations_overrides_gate_preflight, the state named) when gate.factor_read_state() answers blind or catalog or cannot be called, and passes when it answers ok');
select is(pg_temp.locks_after(pg_temp.mig('$lock_reservations_overrides_gate$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.stock_reservations', 'public.role_permission_overrides', 'public.user_permission_overrides']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A15: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', null), 'ok',
  'A16: the post-check passes on the state the migration leaves');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'select pg_temp.gate_off()') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted', true,
  'A17: the post-check stops on the tables without the new rule');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'drop policy aal2_gate on public.stock_reservations') ~ '^55000:reservations_overrides_gate_postcheck:.*public.stock_reservations[(]policies[)] drifted', true,
  'A18 stock_reservations: the post-check stops when the new rule is missing on this table');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy aal2_gate on public.stock_reservations using (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted' and pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy aal2_gate on public.stock_reservations with check (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted' and pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy aal2_gate on public.stock_reservations to public') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted', true,
  'A19 stock_reservations: the post-check stops when the new rule''s clause or role is changed');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'create policy zz_probe on public.stock_reservations as restrictive for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted' and pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy stock_reservations_no_delete on public.stock_reservations using (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted', true,
  'A20 stock_reservations: the post-check stops on an extra rule and on a changed old rule');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'drop policy aal2_gate on public.role_permission_overrides') ~ '^55000:reservations_overrides_gate_postcheck:.*public.role_permission_overrides[(]policies[)] drifted', true,
  'A18 role_permission_overrides: the post-check stops when the new rule is missing on this table');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy aal2_gate on public.role_permission_overrides using (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted' and pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy aal2_gate on public.role_permission_overrides with check (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted' and pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy aal2_gate on public.role_permission_overrides to public') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted', true,
  'A19 role_permission_overrides: the post-check stops when the new rule''s clause or role is changed');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'create policy zz_probe on public.role_permission_overrides as restrictive for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted' and pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy role_permission_overrides_delete on public.role_permission_overrides using (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted', true,
  'A20 role_permission_overrides: the post-check stops on an extra rule and on a changed old rule');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'drop policy aal2_gate on public.user_permission_overrides') ~ '^55000:reservations_overrides_gate_postcheck:.*public.user_permission_overrides[(]policies[)] drifted', true,
  'A18 user_permission_overrides: the post-check stops when the new rule is missing on this table');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy aal2_gate on public.user_permission_overrides using (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted' and pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy aal2_gate on public.user_permission_overrides with check (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted' and pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy aal2_gate on public.user_permission_overrides to public') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted', true,
  'A19 user_permission_overrides: the post-check stops when the new rule''s clause or role is changed');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'create policy zz_probe on public.user_permission_overrides as restrictive for select to authenticated using (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted' and pg_temp.try_block('$post_reservations_overrides_gate_a$', 'alter policy user_permission_overrides_delete on public.user_permission_overrides using (true)') ~ '^55000:reservations_overrides_gate_postcheck:.*drifted', true,
  'A20 user_permission_overrides: the post-check stops on an extra rule and on a changed old rule');
select is(pg_temp.try_block('$post_reservations_overrides_gate_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:reservations_overrides_gate_postcheck:.*helper grants drifted', true,
  'A21: the post-check stops on a helper that authenticated may not execute');
select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%reservations_and_overrides_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%', true,
  'A22: the last recorded statement resets lock_timeout');
select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%reservations_and_overrides_need_the_authenticator_code' order by n limit 1) ~ 'set lock_timeout = ''900ms''', true,
  'A23: the first recorded statement sets lock_timeout to 900 ms (the policy statement waits for a lock for under a second, never for the session default)');
select is(pg_temp.try_block('$post_reservations_overrides_gate_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:reservations_overrides_gate_postcheck:.*answered blind' and pg_temp.try_block('$post_reservations_overrides_gate_b$', 'drop function gate.factor_read_state()') ~ '^55000:reservations_overrides_gate_postcheck:.*answered error' and pg_temp.try_block('$post_reservations_overrides_gate_b$', null) = 'ok', true,
  'A23: the post-check readiness block stops on the same states and passes when the state is ok');

-- ── PART M: mutation controls (undone) ──────────────────────────────────────

select is(pg_temp.cells('E1', 'stock_reservations', true, true, 'drop policy aal2_gate on public.stock_reservations; create policy aal2_gate on public.stock_reservations for all to authenticated using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()))'), '1/1/1/1',
  'M1 with the rule permissive instead of restrictive, the enrolled session at the first level reads, updates, deletes and inserts (restrictive is what combines it with the old rules by AND)');
select is(pg_temp.cells('E1', 'stock_reservations', true, true, 'drop policy aal2_gate on public.stock_reservations'), '1/1/1/1',
  'M2 with the rule missing, the enrolled session at the first level is not refused on any command');
select is(pg_temp.cells('E1', 'stock_reservations', true, true, 'alter policy aal2_gate on public.stock_reservations using (true)'), '1/E/1/E',
  'M3 with USING true (the check kept), the enrolled session at the first level reads and deletes, and is still refused on insert and on update (an update must also pass the check)');
select is(pg_temp.cells('E1', 'stock_reservations', true, true, 'alter policy aal2_gate on public.stock_reservations with check (true)'), '0/0/0/1',
  'M4 with WITH CHECK true (USING kept), the enrolled session at the first level is not refused on insert');
select is(pg_temp.cells('E1', 'stock_reservations', true, true, 'drop policy aal2_gate on public.stock_reservations; create policy aal2_gate on public.stock_reservations as restrictive for select to authenticated using ((select gate.session_meets_mfa()))'), '0/0/0/1',
  'M5 with the rule for select only, the enrolled session at the first level is refused on reading and not on writing');
select is(pg_temp.cells('E1', 'stock_reservations', true, true, 'drop policy aal2_gate on public.stock_reservations; create policy aal2_gate on public.stock_reservations as restrictive for insert to authenticated with check ((select gate.session_meets_mfa()))'), '1/1/1/E',
  'M6 with the rule for insert only, the enrolled session at the first level reads, updates and deletes');
select is(pg_temp.cells('E1', 'stock_reservations', true, true, 'alter policy aal2_gate on public.stock_reservations using ((select gate.session_meets_mfa()) or true)'), '1/E/1/E',
  'M7 with a term that is always true added to the USING clause, the enrolled session at the first level reads and deletes again (the rule must stay strict in both clauses)');
select is(pg_temp.cells('E2', 'stock_reservations', true, true, 'alter policy aal2_gate on public.stock_reservations using (not (select gate.session_meets_mfa())) with check (not (select gate.session_meets_mfa()))'), '0/0/0/E',
  'M8 with the helper negated, the session at the second level is the one refused (so the pass is the helpers answer, not an accident)');
select is(pg_temp.cells('E1', 'stock_reservations', true, true, 'alter policy aal2_gate on public.stock_reservations to anon'), '1/1/1/1',
  'M9 with the rule limited to anon, the enrolled session at the first level is not refused (the rule is for authenticated)');

-- ── PART Z: nothing changed ─────────────────────────────────────────────────

select is(md5(pg_temp.pols('stock_reservations')), 'c9ad32a4086001f87e10bd69ffcf5c59',
  'Z1 stock_reservations: after every undone attempt the rule set is still the pinned one');
select is(md5(pg_temp.pols('role_permission_overrides')), '8d4422e35b9903b5257a3ea218feeba8',
  'Z1 role_permission_overrides: after every undone attempt the rule set is still the pinned one');
select is(md5(pg_temp.pols('user_permission_overrides')), 'e961210807328c3a549332ebde7634e2',
  'Z1 user_permission_overrides: after every undone attempt the rule set is still the pinned one');
select is(((select count(*) from public.stock_reservations where organization_id in ('a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b')) + (select count(*) from public.role_permission_overrides where organization_id in ('a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b')) + (select count(*) from public.user_permission_overrides where organization_id in ('a06f0000-0000-4000-8000-00000000000a', 'a06f0000-0000-4000-8000-00000000000b'))), 6::bigint,
  'Z2: after every undone attempt the fixture rows are all there');

select * from finish();
rollback;
