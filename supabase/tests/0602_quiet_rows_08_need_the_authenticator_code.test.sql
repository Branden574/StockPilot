-- supabase/tests/0602_quiet_rows_08_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0602: one RESTRICTIVE rule named aal2_gate, for all
-- commands, to authenticated, on each of these 9 tables: audit_logs, carrier_shipments, maintenance_requests, org_connections, public_request_links, returns, schedule_events, suppliers, warehouse_charters.
--   USING and WITH CHECK  (select gate.session_meets_mfa())
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads no row, writes no
-- row and has its insert refused. A session at the second level, an account
-- with no verified factor (or only an unverified one) and the service role are
-- as they were. The rules the tables already have are not touched.
--
-- NUMBER: no check reads 0602. The recorded statements are found by the
-- migration's name (quiet_rows_08_need_the_authenticator_code) and its blocks by their dollar tags, so
-- the file can move to another number.
--
-- Run against the schema without the migration it fails (the red output is in
-- the build notes).
--
-- S.  The rules: where they are, what they say (the catalog's text), the pins
--     of each table's rules, row level security, the grants, the helper's grants.
-- K/R. Per table, 6 sessions x 4 commands, as one string each: the enrolled
--     account at aal1, with no level claim, at aal2; an account with no factor;
--     an account with an unverified factor; the service role. One row of the
--     table is made as the test role inside an undone block (its own triggers
--     disabled there and its CHECK and FOREIGN KEY constraints dropped), a permissive rule that accepts every
--     row for authenticated is added there (so only aal2_gate decides), and
--     each statement runs as the session. K is the control without aal2_gate,
--     R the same with it. Letters: a number is the rows seen or written; E is
--     a refusal by aal2_gate; P is a privilege the role does not hold.
-- A.  The migration's own preflight, lock prelude and post-check, replayed from
--     the recorded statements.
-- M.  Mutation controls in undone blocks.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every statement as an API role runs
-- through a function that sets the role and the claims inside a subtransaction
-- that is always undone. Synthetic ids and example addresses only. Namespace
-- a0602000. begin/rollback: nothing leaks.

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
  if pg_temp.at0639('schedule_events', 'schedule_events_delete', 'cf17479c563e26052bdd17e0b33d0e4c') then alter policy schedule_events_delete on public.schedule_events using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('schedule_events', 'schedule_events_insert', 'a48b1b9ebaf4158b9d7bd43c0da4f3a1') then alter policy schedule_events_insert on public.schedule_events with check ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND (created_by = auth.uid()) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled))); end if;
  if pg_temp.at0639('schedule_events', 'schedule_events_select', '6aaa4f342bc40860e365813e84682a39') then alter policy schedule_events_select on public.schedule_events using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'read'::text)))); end if;
  if pg_temp.at0639('schedule_events', 'schedule_events_update', 'e1267d962b001068caad2a07238c47f7') then alter policy schedule_events_update on public.schedule_events using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))) with check ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT public.bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('warehouse_charters', 'wc_select', '288612b71183755605108bbb0e7cf2c2') then alter policy wc_select on public.warehouse_charters using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
end $$;
select plan(55);

\set en '\'a0602000-0000-4000-8000-0000000000a1\''
\set nf '\'a0602000-0000-4000-8000-0000000000a2\''
\set uv '\'a0602000-0000-4000-8000-0000000000a3\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6g.invalid', '{}'::jsonb
  from unnest(array[:en, :nf, :uv]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0602000-0000-4000-8000-000000000f01', :en, 'f en', 'totp', 'verified',   now(), now()),
  ('a0602000-0000-4000-8000-000000000f03', :uv, 'f uv', 'totp', 'unverified', now(), now());

-- The sessions: label, role, user, aal claim (null: no claim), order.
create temp table ses (label text primary key, rl text, sub uuid, aal text, ord int);
insert into ses values
  ('E1', 'authenticated', :en, 'aal1', 1),
  ('E0', 'authenticated', :en, null,   2),
  ('E2', 'authenticated', :en, 'aal2', 3),
  ('NF', 'authenticated', :nf, 'aal1', 4),
  ('UV', 'authenticated', :uv, 'aal1', 5),
  ('SV', 'service_role',  null, null,  6);
grant select on ses to public;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The rules of this file removed (for the control runs; only ever inside an undone block).
create function pg_temp.gate_off() returns void language plpgsql as $$
declare t text;
begin
  foreach t in array array['audit_logs', 'carrier_shipments', 'maintenance_requests', 'org_connections', 'public_request_links', 'returns', 'schedule_events', 'suppliers', 'warehouse_charters'] loop
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'aal2_gate') then
      execute format('drop policy aal2_gate on public.%I', t);
    end if;
  end loop;
end $$;

-- The tables whose rules do not match the pins ('post': the pins with aal2_gate,
-- 'pre': the pins before it), after p_prep, ALWAYS undone; '' when none.
create function pg_temp.pins(p_which text, p_prep text default null) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform set_config('search_path', 'public, extensions', true);
    select coalesce(string_agg(w.tbl, ', ' order by w.tbl), '') into v
      from (values
    ('audit_logs', '7c14f85300397b96975b5fb82c2d41d8'),
    ('carrier_shipments', '117face632cacbfae8a0f2b8457647ba'),
    ('maintenance_requests', 'ec05a66ad3648b9ed1e8578bed39c709'),
    ('org_connections', '52d158d612ef9a7e92eded0953becbb2'),
    ('public_request_links', '59add143ed5c4d8467823ba2afd42493'),
    ('returns', '9cbb2c59555563c351128295b116ccad'),
    ('schedule_events', '15605317fc915fd2ccc0162c0ecdb026'),
    ('suppliers', '74cf1b4aaef011d4dfca16e25af72e14'),
    ('warehouse_charters', '91f278243ea802dd688cac3c24d54471')) as w(tbl, want_pre)
      join (values
    ('audit_logs', '7700dcf658c2c632123fb3b359de2519'),
    ('carrier_shipments', 'ea8db98524c0472b0b045d0ff9483296'),
    ('maintenance_requests', '9e13d4d09f63529508a3c59b3b55cb85'),
    ('org_connections', 'add1b918ec8838e5109286de71999df9'),
    ('public_request_links', 'fbdaccc0f576bd7473e29e3e76295761'),
    ('returns', '506a3845fa3a9fd7a86dfea796ad76b7'),
    ('schedule_events', '3d01ad2a02f9c31ee7d24ba42cf866cd'),
    ('suppliers', '783689b5586abd59ca8ba5472acfc167'),
    ('warehouse_charters', '10e9e387f5419edb273267c6bd4c803f')) as q(tbl, want_post) on q.tbl = w.tbl
     where case when p_which = 'pre' then w.want_pre else q.want_post end is distinct from (
            select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
              from pg_policy pol
             where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG08', message = 'undo';
  exception when sqlstate 'XXG08' then
    null;
  end;
  return v;
end $$;

-- One table, six sessions, four commands, as one string. p_mode: 'on' as the
-- migration leaves it, 'off' without aal2_gate, 'open' with its expression
-- widened to true, 'perm' with it permissive. Always undone.
create function pg_temp.probe(p_tbl text, p_ins text, p_upd text, p_mode text default 'on') returns text language plpgsql as $$
declare v text := ''; s record; c name; stmt text; res text; v_state text; v_msg text; v_claims jsonb; v_rows bigint; v_n text; k int;
begin
  begin
    execute format('alter table %s disable trigger user', p_tbl);
    for c in select conname from pg_constraint where conrelid = p_tbl::regclass and contype in ('c', 'f') loop
      execute format('alter table %s drop constraint %I', p_tbl, c);
    end loop;
    execute format('delete from %s', p_tbl);
    execute format('create policy zz_open on %s for all to authenticated using (true) with check (true)', p_tbl);
    if p_mode = 'off' then
      execute format('drop policy if exists aal2_gate on %s', p_tbl);
    elsif p_mode = 'open' then
      if exists (select 1 from pg_policy where polrelid = p_tbl::regclass and polname = 'aal2_gate') then
        execute format('alter policy aal2_gate on %s using (true) with check (true)', p_tbl);
      end if;
    elsif p_mode = 'perm' then
      execute format('drop policy if exists aal2_gate on %s', p_tbl);
      execute format('create policy aal2_gate on %s for all to authenticated using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()))', p_tbl);
    end if;
    for s in select * from ses order by ord loop
      v := v || s.label || '=';
      for k in 1..4 loop
        res := null;
        stmt := case k when 1 then format('select count(*) from %s', p_tbl) when 2 then p_ins when 3 then p_upd else format('delete from %s', p_tbl) end;
        begin
          if k <> 2 then execute p_ins; end if;
          v_claims := jsonb_build_object('role', s.rl);
          if s.sub is not null then v_claims := v_claims || jsonb_build_object('sub', s.sub); end if;
          if s.aal is not null then v_claims := v_claims || jsonb_build_object('aal', s.aal); end if;
          perform set_config('request.jwt.claim.sub', coalesce(s.sub::text, ''), true);
          perform set_config('request.jwt.claims', v_claims::text, true);
          perform set_config('role', s.rl, true);
          if k = 1 then
            execute stmt into v_n; res := v_n;
          else
            execute stmt; get diagnostics v_rows = row_count; res := v_rows::text;
          end if;
          raise exception using errcode = 'XXPRB', message = 'undo';
        exception when others then
          get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
          if v_state <> 'XXPRB' then
            res := case when v_state = '42501' and v_msg like '%aal2\_gate%' then 'E' when v_state = '42501' then 'P' else 'ERR:' || v_state end;
          end if;
        end;
        v := v || res || case k when 4 then ' ' else '/' end;
      end loop;
    end loop;
    raise exception using errcode = 'XXPRB', message = 'undo';
  exception when sqlstate 'XXPRB' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration and that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_08_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_08_need_the_authenticator_code' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<message>'. p_from/p_to replace text in the block first.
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
    raise exception using errcode = 'XXG08', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXG08' then return 'ok'; end if;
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
    raise exception using errcode = 'XXG08', message = 'undo';
  exception when sqlstate 'XXG08' then
    null;
  end;
  return v;
end $$;

select is((select string_agg(c.relname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|' || (select string_agg(x::regrole::text, ',' order by x::regrole::text) from unnest(pol.polroles) x)
                         || '|' || pg_get_expr(pol.polqual, pol.polrelid) || '|' || pg_get_expr(pol.polwithcheck, pol.polrelid), E'\n' order by c.relname)
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
           where pol.polname = 'aal2_gate' and pol.polrelid = any (array['public.audit_logs'::regclass, 'public.carrier_shipments'::regclass, 'public.maintenance_requests'::regclass, 'public.org_connections'::regclass, 'public.public_request_links'::regclass, 'public.returns'::regclass, 'public.schedule_events'::regclass, 'public.suppliers'::regclass, 'public.warehouse_charters'::regclass])),
          $r$audit_logs|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
carrier_shipments|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
maintenance_requests|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
org_connections|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
public_request_links|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
returns|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
schedule_events|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
suppliers|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
warehouse_charters|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)$r$,
  'S1: aal2_gate is on exactly the 9 table(s) of this file, one RESTRICTIVE rule each, for all commands, to authenticated only, the expression one call of the helper in a sub-select in both clauses');

select is(pg_temp.pins('post'), '', 'S2: the rules of each table are the ones it had and aal2_gate (md5 of the catalog deparse, each rule''s roles sorted by name)');

select is((select count(*) from pg_policy where polname like 'aal2\_gate%' and polrelid = any (array['public.audit_logs'::regclass, 'public.carrier_shipments'::regclass, 'public.maintenance_requests'::regclass, 'public.org_connections'::regclass, 'public.public_request_links'::regclass, 'public.returns'::regclass, 'public.schedule_events'::regclass, 'public.suppliers'::regclass, 'public.warehouse_charters'::regclass])), 9::bigint,
  'S3: no rule of another name of the family is on these tables');

select is((select string_agg(c.relname, ',' order by c.relname) from pg_class c where c.oid = any (array['public.audit_logs'::regclass, 'public.carrier_shipments'::regclass, 'public.maintenance_requests'::regclass, 'public.org_connections'::regclass, 'public.public_request_links'::regclass, 'public.returns'::regclass, 'public.schedule_events'::regclass, 'public.suppliers'::regclass, 'public.warehouse_charters'::regclass]) and (not c.relrowsecurity or c.relforcerowsecurity)), null,
  'S4: row level security is on and not forced on every table');

select is((select md5(coalesce(string_agg(c.relname || ':' || coalesce(c.relacl::text, '-') || ':' || coalesce((select string_agg(a.attname || '=' || a.attacl::text, ',' order by a.attname) from pg_attribute a where a.attrelid = c.oid and a.attacl is not null), '-'), E'\n' order by c.relname), ''))
            from pg_class c where c.oid = any (array['public.audit_logs'::regclass, 'public.carrier_shipments'::regclass, 'public.maintenance_requests'::regclass, 'public.org_connections'::regclass, 'public.public_request_links'::regclass, 'public.returns'::regclass, 'public.schedule_events'::regclass, 'public.suppliers'::regclass, 'public.warehouse_charters'::regclass])), '2a29e946b1d2150ccc959adb519d457f',
  'S5: the grants of these tables are as before (table and column privileges, md5)');

select is((select has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage')), true,
  'S6: authenticated may call the helper and use schema gate');

select is(pg_temp.probe('public.audit_logs', $q$insert into public.audit_logs (event) values ('x')$q$, $q$update public.audit_logs set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-audit_logs: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.audit_logs', $q$insert into public.audit_logs (event) values ('x')$q$, $q$update public.audit_logs set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-audit_logs: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.carrier_shipments', $q$insert into public.carrier_shipments (organization_id, order_request_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.carrier_shipments set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-carrier_shipments: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.carrier_shipments', $q$insert into public.carrier_shipments (organization_id, order_request_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.carrier_shipments set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-carrier_shipments: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.maintenance_requests', $q$insert into public.maintenance_requests (organization_id, request_number, requester_name_snapshot, subject, description) values (gen_random_uuid(), 1, 'x', 'x', 'x')$q$, $q$update public.maintenance_requests set id = id$q$, 'off'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'K-maintenance_requests: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.maintenance_requests', $q$insert into public.maintenance_requests (organization_id, request_number, requester_name_snapshot, subject, description) values (gen_random_uuid(), 1, 'x', 'x', 'x')$q$, $q$update public.maintenance_requests set id = id$q$, 'on'), 'E1=0/E/0/P E0=0/E/0/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'R-maintenance_requests: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.org_connections', $q$insert into public.org_connections (organization_id, provider_id) values (gen_random_uuid(), 'x')$q$, $q$update public.org_connections set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-org_connections: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.org_connections', $q$insert into public.org_connections (organization_id, provider_id) values (gen_random_uuid(), 'x')$q$, $q$update public.org_connections set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-org_connections: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.public_request_links', $q$insert into public.public_request_links (organization_id, name, token_hash) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.public_request_links set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-public_request_links: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.public_request_links', $q$insert into public.public_request_links (organization_id, name, token_hash) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.public_request_links set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-public_request_links: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.returns', $q$insert into public.returns (organization_id, order_request_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.returns set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-returns: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.returns', $q$insert into public.returns (organization_id, order_request_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.returns set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-returns: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.schedule_events', $q$insert into public.schedule_events (organization_id, title, starts_at) values (gen_random_uuid(), 'x', now())$q$, $q$update public.schedule_events set organization_id = organization_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-schedule_events: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.schedule_events', $q$insert into public.schedule_events (organization_id, title, starts_at) values (gen_random_uuid(), 'x', now())$q$, $q$update public.schedule_events set organization_id = organization_id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-schedule_events: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.suppliers', $q$insert into public.suppliers (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.suppliers set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-suppliers: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.suppliers', $q$insert into public.suppliers (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.suppliers set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-suppliers: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.warehouse_charters', $q$insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.warehouse_charters set organization_id = organization_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-warehouse_charters: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.warehouse_charters', $q$insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.warehouse_charters set organization_id = organization_id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-warehouse_charters: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.mig_count('$pre_aal2_gate_g08_a$') || '/' || pg_temp.mig_count('$pre_aal2_gate_g08_b$') || '/' || pg_temp.mig_count('$lock_aal2_gate_g08$') || '/' || pg_temp.mig_count('$post_aal2_gate_g08_a$') || '/' || pg_temp.mig_count('$post_aal2_gate_g08_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', null) ~ '^55000:aal2_gate_g08_preflight:.*exist already on', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint aal2_gate_g08_preflight)');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_aal2_gate_g08_b$', null), 'ok/ok',
  'A2: on the tables as they were before the migration (aal2_gate removed) the preflight passes');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.audit_logs for select to authenticated using (true)') ~ '^55000:aal2_gate_g08_preflight:.* rules drifted on: audit_logs;',
          true,
  'A3: a rule of any other name on a table makes the preflight stop (the table is named)');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off(); drop policy "wc_admin_write" on public.warehouse_charters') ~ '^55000:aal2_gate_g08_preflight:.* rules drifted on: warehouse_charters;',
          true,
  'A4: a missing existing rule makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off(); alter policy "audit_logs_select" on public.audit_logs to service_role') ~ '^55000:aal2_gate_g08_preflight:.* rules drifted on: audit_logs;',
          true,
  'A5: a changed existing rule (its roles) makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off(); alter table public.audit_logs force row level security') ~ '^55000:aal2_gate_g08_preflight:.*missing or drifted.*: audit_logs;',
          true,
  'A6: forced row level security makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off(); alter table public.warehouse_charters disable row level security') ~ '^55000:aal2_gate_g08_preflight:.*missing or drifted.*: warehouse_charters;',
          true,
  'A7: row level security off makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g08_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop (read from the ACL)');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:aal2_gate_g08_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:aal2_gate_g08_preflight:.*drifted \(md5',
          true,
  'A10: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', 'select pg_temp.gate_off()', 'if not r.definer or r.owner <> ''postgres'' or r.cfg <> ''search_path=""'' then', 'if true then') ~ '^55000:aal2_gate_g08_preflight:.*posture drifted',
          true,
  'A11: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');

select is(pg_temp.try_block('$pre_aal2_gate_g08_a$', null, 'like ''aal2\_gate%''', 'like ''zz\_none%''') ~ '^55000:aal2_gate_g08_preflight:.*rules drifted on',
          true,
  'A12: with the check for a second run taken out, the pinned rule lists still stop a second run (a second line of defence)');

select is(pg_temp.locks_after(pg_temp.mig('$lock_aal2_gate_g08$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.audit_logs', 'public.carrier_shipments', 'public.maintenance_requests', 'public.org_connections', 'public.public_request_links', 'public.returns', 'public.schedule_events', 'public.suppliers', 'public.warehouse_charters']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A13: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');

select is(pg_temp.try_block('$post_aal2_gate_g08_a$', null) || '/' || pg_temp.try_block('$post_aal2_gate_g08_b$', null), 'ok/ok',
  'A15: the post-check passes on the state the migration leaves');

select is(pg_temp.try_block('$post_aal2_gate_g08_a$', 'select pg_temp.gate_off()') ~ '^55000:aal2_gate_g08_postcheck:.*rules drifted on: audit_logs, carrier_shipments, maintenance_requests, org_connections, public_request_links, returns, schedule_events, suppliers, warehouse_charters;',
          true,
  'A16: the post-check stops on the tables without the new rules (all named)');

select is(pg_temp.try_block('$post_aal2_gate_g08_a$', 'drop policy aal2_gate on public.audit_logs') ~ '^55000:aal2_gate_g08_postcheck:.*rules drifted on: audit_logs;'
          and pg_temp.try_block('$post_aal2_gate_g08_a$', 'drop policy aal2_gate on public.warehouse_charters') ~ '^55000:aal2_gate_g08_postcheck:.*rules drifted on: warehouse_charters;',
          true,
  'A17: the post-check stops when the rule is missing on the first or on the last table');

select is(pg_temp.try_block('$post_aal2_gate_g08_a$', 'alter policy aal2_gate on public.audit_logs using (true)') ~ '^55000:aal2_gate_g08_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g08_a$', 'alter policy aal2_gate on public.warehouse_charters with check (true)') ~ '^55000:aal2_gate_g08_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g08_a$', 'alter policy aal2_gate on public.audit_logs to public') ~ '^55000:aal2_gate_g08_postcheck:.*drifted',
          true,
  'A18: the post-check stops when the rule''s clause or role is changed');

select is(pg_temp.try_block('$post_aal2_gate_g08_a$', 'create policy zz_probe on public.warehouse_charters as restrictive for select to authenticated using (true)') ~ '^55000:aal2_gate_g08_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g08_a$', 'alter policy "audit_logs_select" on public.audit_logs to service_role') ~ '^55000:aal2_gate_g08_postcheck:.*drifted',
          true,
  'A19: the post-check stops on an extra rule and on a changed old rule');

select is(pg_temp.try_block('$post_aal2_gate_g08_a$', 'alter table public.audit_logs disable row level security') ~ '^55000:aal2_gate_g08_postcheck:.*row level security drifted on: audit_logs'
          and pg_temp.try_block('$post_aal2_gate_g08_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g08_postcheck:.*not callable',
          true,
  'A20: the post-check stops when row level security is off and when the helper is not callable by authenticated');

select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%quiet_rows_08_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A21: the last recorded statement resets lock_timeout');

select is(pg_temp.try_block('$pre_aal2_gate_g08_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g08_preflight:.*answered blind'
          and pg_temp.try_block('$pre_aal2_gate_g08_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:aal2_gate_g08_preflight:.*answered catalog'
          and pg_temp.try_block('$pre_aal2_gate_g08_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g08_preflight:.*'
          and pg_temp.try_block('$pre_aal2_gate_g08_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A22: the readiness check stops the preflight (55000, hint aal2_gate_g08_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok');

select is(pg_temp.try_block('$post_aal2_gate_g08_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g08_postcheck:.*answered blind'
          and pg_temp.try_block('$post_aal2_gate_g08_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g08_postcheck:.*'
          and pg_temp.try_block('$post_aal2_gate_g08_b$', null) = 'ok',
          true,
  'A23: the post-check stops on the same states and passes when the state is ok');

select is(pg_temp.probe('public.audit_logs', $q$insert into public.audit_logs (event) values ('x')$q$, $q$update public.audit_logs set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-first: with the expression widened to true in both clauses on audit_logs, the enrolled account at aal1 is no longer refused (so the assertion R-audit_logs is what refuses it)');

select is(pg_temp.probe('public.audit_logs', $q$insert into public.audit_logs (event) values ('x')$q$, $q$update public.audit_logs set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-first: with the rule permissive instead of restrictive on audit_logs, the enrolled account at aal1 is no longer refused (so the assertion R-audit_logs is what refuses it)');

select is(pg_temp.probe('public.audit_logs', $q$insert into public.audit_logs (event) values ('x')$q$, $q$update public.audit_logs set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-first: with the rule missing on audit_logs, the enrolled account at aal1 is no longer refused (so the assertion R-audit_logs is what refuses it)');

select is(pg_temp.probe('public.warehouse_charters', $q$insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.warehouse_charters set organization_id = organization_id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-last: with the expression widened to true in both clauses on warehouse_charters, the enrolled account at aal1 is no longer refused (so the assertion R-warehouse_charters is what refuses it)');

select is(pg_temp.probe('public.warehouse_charters', $q$insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.warehouse_charters set organization_id = organization_id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-last: with the rule permissive instead of restrictive on warehouse_charters, the enrolled account at aal1 is no longer refused (so the assertion R-warehouse_charters is what refuses it)');

select is(pg_temp.probe('public.warehouse_charters', $q$insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.warehouse_charters set organization_id = organization_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-last: with the rule missing on warehouse_charters, the enrolled account at aal1 is no longer refused (so the assertion R-warehouse_charters is what refuses it)');

select is(pg_temp.pins('post'), '', 'Z1: after every undone attempt the rules of the tables are still the pinned ones');

select is(pg_temp.pins('pre', 'select pg_temp.gate_off()'), '', 'Z2: with aal2_gate removed (undone) the rules are exactly the ones the preflight pins');

select * from finish();
rollback;
