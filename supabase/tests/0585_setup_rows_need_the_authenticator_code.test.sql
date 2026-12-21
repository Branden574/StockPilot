-- supabase/tests/0585_setup_rows_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0585: four RESTRICTIVE rules, all FOR
-- authenticated, on each of public.user_onboarding, public.user_appearance and
-- public.push_tokens (the own-row column of all three is user_id).
--   aal2_gate_select  USING  gate.session_meets_mfa() OR user_id = the caller's id
--   aal2_gate_insert  WITH CHECK  gate.session_meets_mfa()
--   aal2_gate_update  USING and WITH CHECK  gate.session_meets_mfa()
--   aal2_gate_delete  USING  gate.session_meets_mfa()
--                     on push_tokens only: ... OR user_id = the caller's id
-- A session that still owes its authenticator code (an account with a
-- verified factor, at the first level or with no level claim) reads its own
-- rows of the three tables, writes none, and removes its own push token rows.
-- A session at the second level, an account with no verified factor (or only
-- an unverified one), anon and the service role are as they were. The seven
-- rules already on the three tables are not touched.
--
-- NUMBER: no check reads 0585. The recorded statements are found by the
-- migration's name (setup_rows_need_the_authenticator_code) and its blocks by
-- their dollar tags, so the file can move to another number.
--
-- Run against the schema without the migration (base 9b2eee2b3, head 0572,
-- scratch stack, 2026-12-13) it fails (the red output is in the build notes).
--
-- S.  The rules: exactly nineteen on the three tables (the old seven and the
--     new twelve), names, commands, restrictive or not, roles, the sets
--     pinned by md5, row level security, the privileges, the helper's grants.
-- C.  The cells. Sessions: the enrolled account at aal1, with no level claim
--     and at aal2; an account with no factor; an account with only an
--     unverified factor; a second enrolled account at aal1; anon; the service
--     role. For each table, one string: the rows of its own and the rows it
--     sees, then an update of its own row, an update of another account's
--     row, a delete of its own row, a delete of another account's row, an
--     insert of its own row. Each string is compared with the same cells with
--     the twelve new rules removed (undone); the sessions that are not owing a
--     code must be identical, the sessions that owe a code are pinned
--     literally.
-- D.  The push token delete the apps send, as the phone sends it (a delete by
--     token with a returning read), and the rules around it.
-- H.  Helpers: the definer functions that name these tables, and the one
--     invoker function that writes one of them.
-- G.  The sweep: for every table in public that a role may read, the number of
--     rows each session sees, with and without the new rules: identical for
--     every session in every table.
-- P.  The paths of a session that owes its code, as the app sends them.
-- A.  The migration's own preflight, lock prelude and post-check, replayed
--     from the recorded statements.
-- M.  Mutation controls in undone blocks.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every statement as an API role runs
-- through a function that sets the role and the claims inside a subtransaction
-- that is always undone. Synthetic ids and example addresses only. Namespace
-- a0585000. begin/rollback: nothing leaks.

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
  if pg_temp.at0639('push_tokens', 'push_tokens_self', 'a100217ac3a8d3b7a6076e34239d0012') then alter policy push_tokens_self on public.push_tokens using ((user_id = auth.uid())) with check ((user_id = auth.uid())); end if;
  if pg_temp.at0639('user_onboarding', 'user_onboarding_insert', '97d47398516afb0cd27d0800af0d0a3e') then alter policy user_onboarding_insert on public.user_onboarding with check ((user_id = auth.uid())); end if;
  if pg_temp.at0639('user_onboarding', 'user_onboarding_select', '1caab7729f194c8d4a025df49dce2a86') then alter policy user_onboarding_select on public.user_onboarding using ((user_id = auth.uid())); end if;
  if pg_temp.at0639('user_onboarding', 'user_onboarding_update', 'a100217ac3a8d3b7a6076e34239d0012') then alter policy user_onboarding_update on public.user_onboarding using ((user_id = auth.uid())) with check ((user_id = auth.uid())); end if;
end $$;
select plan(102);
-- Re-pinned by 0596: the control also drops the rule 0596 puts on user_release_state, which record_release_state writes.

\set ea  '\'a0585000-0000-4000-8000-0000000000a2\''
\set nf  '\'a0585000-0000-4000-8000-0000000000a3\''
\set uv  '\'a0585000-0000-4000-8000-0000000000a4\''
\set st  '\'a0585000-0000-4000-8000-0000000000a5\''
\set sp  '\'a0585000-0000-4000-8000-0000000000a7\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6d5.invalid', '{}'::jsonb
  from unnest(array[:ea, :nf, :uv, :st, :sp]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0585000-0000-4000-8000-000000000f02', :ea, 'f ea', 'totp', 'verified',   now(), now()),
  ('a0585000-0000-4000-8000-000000000f05', :st, 'f st', 'totp', 'verified',   now(), now()),
  ('a0585000-0000-4000-8000-000000000f04', :uv, 'f uv', 'totp', 'unverified', now(), now());
insert into public.user_onboarding (user_id) values (:ea), (:st), (:nf), (:uv);
insert into public.user_appearance (user_id, theme) values (:ea, 'dark'), (:st, 'light'), (:nf, 'light'), (:uv, 'dark');
insert into public.push_tokens (user_id, token, platform) values
  (:ea, 'tok-ea-1', 'ios'), (:ea, 'tok-ea-2', 'ios'), (:st, 'tok-st', 'ios'), (:nf, 'tok-nf', 'ios'), (:uv, 'tok-uv', 'ios');

-- The sessions: label, role, user, aal claim (null: no claim), another account
-- that has rows, the user an insert is for, the order.
create temp table ses (label text primary key, rl text, sub uuid, aal text, oth uuid, ins uuid, ord int);
insert into ses values
  ('E1',   'authenticated', :ea, 'aal1', :st, :ea, 1),
  ('E0',   'authenticated', :ea, null,   :st, :ea, 2),
  ('E2',   'authenticated', :ea, 'aal2', :st, :ea, 3),
  ('NF',   'authenticated', :nf, 'aal1', :ea, :nf, 4),
  ('UV',   'authenticated', :uv, 'aal1', :ea, :uv, 5),
  ('ST',   'authenticated', :st, 'aal1', :ea, :st, 6),
  ('ANON', 'anon',          null, null,  :ea, :sp, 7),
  ('SVC',  'service_role',  null, null,  :ea, :sp, 8);
grant select on ses to public;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The twelve new rules removed (for the control runs; only ever inside an undone block).
create function pg_temp.gate_off() returns void language plpgsql as $$
declare t text; n text;
begin
  foreach t in array array['user_onboarding', 'user_appearance', 'push_tokens'] loop
    foreach n in array array['aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete'] loop
      if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = n) then
        execute format('drop policy %I on public.%I', n, t);
      end if;
    end loop;
  end loop;
end $$;

-- One statement as p_as signed in as p_sub with p_aal (null: no aal claim),
-- after p_prep (as the test superuser) and, when p_gate is false, with the
-- twelve new rules removed. Always undone. mode 'q': the first column of the
-- first row as text; mode 'w': 'ok:<rows>'. A refusal: 'E' (42501), any other
-- error 'ERR:<sqlstate>'.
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
    raise exception using errcode = 'XX585', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if v_state <> 'XX585' then v := case when v_state = '42501' then 'E' else 'ERR:' || v_state end; end if;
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

-- The reads of one session on one table: 'own/all'.
create function pg_temp.reads(p_label text, p_table text, p_gate boolean default true) returns text language plpgsql as $$
declare s ses%rowtype;
begin
  select * into s from ses where label = p_label;
  return regexp_replace(pg_temp.run(s.rl, s.sub, s.aal, format($q$select count(*) from public.%I where user_id = %L$q$, p_table, coalesce(s.sub::text, '00000000-0000-4000-8000-000000000000')), 'q', p_gate), '^E:.*', 'E')
    || '/' || regexp_replace(pg_temp.run(s.rl, s.sub, s.aal, format($q$select count(*) from public.%I$q$, p_table), 'q', p_gate), '^E:.*', 'E');
end $$;

-- The writes of one session on one table:
-- 'update own / update other / delete own / delete other / insert own'.
create function pg_temp.writes(p_label text, p_table text, p_gate boolean default true) returns text language plpgsql as $$
declare s ses%rowtype; v_set text; v_ins text; v_prep text;
begin
  select * into s from ses where label = p_label;
  v_set := case p_table when 'user_onboarding' then 'onboarding_version = 2'
                        when 'user_appearance' then 'theme = ''dark'', style = ''classic'''
                        else 'platform = ''android''' end;
  v_ins := case p_table when 'user_onboarding' then format('insert into public.user_onboarding (user_id) values (%L)', s.ins)
                        when 'user_appearance' then format('insert into public.user_appearance (user_id, theme) values (%L, ''dark'')', s.ins)
                        else format('insert into public.push_tokens (user_id, token, platform) values (%L, ''tok-new'', ''ios'')', s.ins) end;
  v_prep := case p_table when 'push_tokens' then null else format('delete from public.%I where user_id = %L', p_table, s.ins) end;
  return pg_temp.w(s.rl, s.sub, s.aal, format('update public.%I set %s where user_id = %L', p_table, v_set, coalesce(s.sub, s.ins)), p_gate)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, format('update public.%I set %s where user_id = %L', p_table, v_set, s.oth), p_gate)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, format('delete from public.%I where user_id = %L', p_table, coalesce(s.sub, s.ins)), p_gate)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, format('delete from public.%I where user_id = %L', p_table, s.oth), p_gate)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, v_ins, p_gate, v_prep);
end $$;

-- All three tables of one session in one string (for the controls).
create function pg_temp.cell(p_label text, p_gate boolean default true) returns text language sql as $$
  select string_agg(pg_temp.reads(p_label, t, p_gate) || '|' || pg_temp.writes(p_label, t, p_gate), ' ; ' order by t)
    from unnest(array['push_tokens', 'user_appearance', 'user_onboarding']) t
$$;

-- The rules of the three tables as the catalog deparses them (search_path
-- pinned in an undone block, so the text does not depend on the session).
create function pg_temp.pols(p_where text default 'true') returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    execute format($f$select string_agg(c.relname || '.' || pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                      E'\n' order by c.relname collate "C", pol.polname collate "C")
      from pg_policy pol join pg_class c on c.oid = pol.polrelid
     where pol.polrelid in ('public.push_tokens'::regclass, 'public.user_appearance'::regclass, 'public.user_onboarding'::regclass) and %s$f$, p_where) into v;
    raise exception using errcode = 'XX585', message = 'undo';
  exception when sqlstate 'XX585' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration, containing p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%setup_rows_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%setup_rows_need_the_authenticator_code' and position(p_tag in st) > 0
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
    raise exception using errcode = 'XX585', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX585' then return 'ok'; end if;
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
    raise exception using errcode = 'XX585', message = 'undo';
  exception when sqlstate 'XX585' then
    null;
  end;
  return v;
end $$;

-- The number of rows each session sees in every table of public that its role
-- may read, 'table=count' for the non-empty ones, with or without the new rules.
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
    raise exception using errcode = 'XX585', message = 'undo';
  exception when sqlstate 'XX585' then
    null;
  end;
  return v;
end $$;

-- ── PART S: the rules ───────────────────────────────────────────────────────
select policies_are('public', 'user_onboarding',
  array['aal2_gate_delete', 'aal2_gate_insert', 'aal2_gate_select', 'aal2_gate_update',
        'user_onboarding_insert', 'user_onboarding_select', 'user_onboarding_update'],
  'S1a: user_onboarding carries the three rules it had and the four new ones, and no other');
select policies_are('public', 'user_appearance',
  array['aal2_gate_delete', 'aal2_gate_insert', 'aal2_gate_select', 'aal2_gate_update',
        'user_appearance_insert', 'user_appearance_select', 'user_appearance_update'],
  'S1b: user_appearance carries the three rules it had and the four new ones, and no other');
select policies_are('public', 'push_tokens',
  array['aal2_gate_delete', 'aal2_gate_insert', 'aal2_gate_select', 'aal2_gate_update', 'push_tokens_self'],
  'S1c: push_tokens carries the one rule it had and the four new ones, and no other');
select is(pg_temp.pols($$pol.polname like 'aal2\_gate%'$$),
          E'push_tokens.aal2_gate_delete|d|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-\n'
          || E'push_tokens.aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\n'
          || E'push_tokens.aal2_gate_select|r|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-\n'
          || E'push_tokens.aal2_gate_update|w|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\n'
          || E'user_appearance.aal2_gate_delete|d|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|-\n'
          || E'user_appearance.aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\n'
          || E'user_appearance.aal2_gate_select|r|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-\n'
          || E'user_appearance.aal2_gate_update|w|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\n'
          || E'user_onboarding.aal2_gate_delete|d|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|-\n'
          || E'user_onboarding.aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\n'
          || E'user_onboarding.aal2_gate_select|r|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-\n'
          || E'user_onboarding.aal2_gate_update|w|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)',
  'S2: the twelve new rules, as the catalog deparses them: restrictive, authenticated, one command each; every select rule adds the own-row term (user_id), the push_tokens delete rule adds it too, no other write rule does');
select is(md5(pg_temp.pols($$pol.polname not like 'aal2\_gate%'$$)), 'ee0a95f69ba6dd801bf1bbd526140f46',
  'S3: the seven rules the three tables already had are the pinned ones (names, commands, roles, both clauses)');
select is(md5(pg_temp.pols()), 'fb091d1c5252ee438684185b3f3404db',
  'S4: the whole rule set of the three tables is the pinned one');
select is((select count(*) from pg_policy pol
            where pol.polrelid in ('public.push_tokens'::regclass, 'public.user_appearance'::regclass, 'public.user_onboarding'::regclass)
              and not pol.polpermissive),
          12::bigint,
  'S5: the three tables carry exactly twelve restrictive rules, all of the new family');
select is((select count(*) from pg_class where oid in ('public.push_tokens'::regclass, 'public.user_appearance'::regclass, 'public.user_onboarding'::regclass)
              and relrowsecurity and not relforcerowsecurity),
          3::bigint,
  'S6a: row level security is on and not forced on all three tables');
select is(has_table_privilege('authenticated', 'public.user_onboarding', 'select') and has_table_privilege('authenticated', 'public.user_onboarding', 'insert')
          and has_table_privilege('authenticated', 'public.user_onboarding', 'update') and has_table_privilege('authenticated', 'public.user_onboarding', 'delete')
          and has_table_privilege('authenticated', 'public.push_tokens', 'select') and has_table_privilege('authenticated', 'public.push_tokens', 'insert')
          and has_table_privilege('authenticated', 'public.push_tokens', 'update') and has_table_privilege('authenticated', 'public.push_tokens', 'delete')
          and has_table_privilege('authenticated', 'public.user_appearance', 'select') and has_table_privilege('authenticated', 'public.user_appearance', 'insert')
          and has_table_privilege('authenticated', 'public.user_appearance', 'update') and not has_table_privilege('authenticated', 'public.user_appearance', 'delete'),
          true,
  'S6b: authenticated holds the four verbs on user_onboarding and push_tokens and SELECT, INSERT, UPDATE (no DELETE) on user_appearance');
select is(has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute')
          and has_schema_privilege('authenticated', 'gate', 'usage')
          and not has_function_privilege('anon', 'gate.session_meets_mfa()', 'execute'),
          true,
  'S7: the helper the rules call is executable by authenticated (and not by anon), and the schema is usable');
select is((select count(*) from supabase_migrations.schema_migrations where name like '%setup_rows_need_the_authenticator_code'), 1::bigint,
  'S8: the CLI recorded the migration once');
select is((select count(*) from pg_description d join pg_policy pol on pol.oid = d.objoid and d.classoid = 'pg_policy'::regclass
            where pol.polrelid in ('public.push_tokens'::regclass, 'public.user_appearance'::regclass, 'public.user_onboarding'::regclass)
              and pol.polname like 'aal2\_gate%'),
          0::bigint,
  'S9: the new rules carry no comment');
select is((select string_agg(distinct n.nspname || '.' || p.proname, ',' order by n.nspname || '.' || p.proname)
             from pg_policy pol
             join pg_depend d on d.classid = 'pg_policy'::regclass and d.objid = pol.oid and d.refclassid = 'pg_proc'::regclass
             join pg_proc p on p.oid = d.refobjid join pg_namespace n on n.oid = p.pronamespace
            where pol.polrelid in ('public.push_tokens'::regclass, 'public.user_appearance'::regclass, 'public.user_onboarding'::regclass)
              and pol.polname like 'aal2\_gate%'),
          'auth.uid,gate.session_meets_mfa',
  'S10: the new rules call the helper and auth.uid and nothing else');

select is((select count(*) from pg_policy pol
            where pol.polrelid in ('public.user_onboarding'::regclass, 'public.user_appearance'::regclass) and pol.polcmd in ('d', '*') and pol.polpermissive),
          0::bigint,
  'S11: neither user_onboarding nor user_appearance has a rule that lets any role delete a row (the apps never delete them; the new delete rules there are a second line)');

-- ── PART C: the cells ───────────────────────────────────────────────────────
-- Control: the sessions as they were (the twelve new rules removed).
select is(pg_temp.cell('E1', false),
          '2/2|2/0/2/0/1 ; 1/1|1/0/E/E/1 ; 1/1|1/0/0/0/1',
  'C0 (control, rules removed): the enrolled account at aal1 reads and writes its own rows on every table (user_appearance: no DELETE privilege), and no one else''s');
-- push_tokens: two own tokens; appearance and onboarding: one own row. The old rules
-- already show an account only its own rows. user_onboarding has no DELETE rule at
-- all (a delete matches no row for any role), user_appearance has no DELETE privilege.
select is(pg_temp.cell('E1'),
          '2/2|0/0/2/0/E ; 1/1|0/0/E/E/E ; 1/1|0/0/0/0/E',
  'C1: the enrolled account at aal1 reads its own rows on all three tables, updates nothing, inserts nothing, deletes nothing but its own push token rows');
select is(pg_temp.cell('E0'), pg_temp.cell('E1'),
  'C2: the same account with no level claim at all gets the same cells');
select is(pg_temp.cell('E2'), pg_temp.cell('E2', false),
  'C3: at aal2 every cell equals the cell without the new rules');
select is(pg_temp.cell('E2'),
          '2/2|2/0/2/0/1 ; 1/1|1/0/E/E/1 ; 1/1|1/0/0/0/1',
  'C4: at aal2 the same account writes its own rows as before (user_appearance: no DELETE privilege)');
select is(pg_temp.cell('NF'), pg_temp.cell('NF', false),
  'C5: an account with no factor: every cell equals the cell without the new rules');
select is(pg_temp.cell('NF'),
          '1/1|1/0/1/0/1 ; 1/1|1/0/E/E/1 ; 1/1|1/0/0/0/1',
  'C6: that account reads and writes its own rows');
select is(pg_temp.cell('UV'), pg_temp.cell('UV', false),
  'C7: an account with only an unverified factor: every cell equals the cell without the new rules');
select is(pg_temp.cell('UV'),
          '1/1|1/0/1/0/1 ; 1/1|1/0/E/E/1 ; 1/1|1/0/0/0/1',
  'C8: that account reads and writes its own rows (the unverified factor owes no code)');
select is(pg_temp.cell('ST'),
          '1/1|0/0/1/0/E ; 1/1|0/0/E/E/E ; 1/1|0/0/0/0/E',
  'C9: a second enrolled account at aal1 gets the same cells as the first');
select is(pg_temp.cell('ANON'), pg_temp.cell('ANON', false),
  'C10: anon: every cell equals the cell without the new rules');
select is(pg_temp.cell('ANON'),
          '0/0|0/0/0/0/E ; E/E|E/E/E/E/E ; 0/0|0/0/0/0/E',
  'C11: anon reads and writes nothing (user_appearance: no privilege at all)');
select is(pg_temp.cell('SVC'), pg_temp.cell('SVC', false),
  'C12: the service role: every cell equals the cell without the new rules');
select is(pg_temp.cell('SVC'),
          '0/5|0/2/0/2/1 ; 0/4|0/1/0/1/1 ; 0/4|0/1/0/1/1',
  'C13: the service role reads every row (it carries no user, so its own rows are none), writes every row it is pointed at, and inserts');
select is((select string_agg(label, ',' order by ord) from ses s where pg_temp.cell(s.label) = pg_temp.cell(s.label, false)),
          'E2,NF,UV,ANON,SVC',
  'C14: the sessions whose every cell is the same with and without the new rules are exactly the second level, no factor, unverified factor, anon and the service role');
select is((select string_agg(label, ',' order by ord) from ses s
            where pg_temp.writes(s.label, 'user_onboarding') <> pg_temp.writes(s.label, 'user_onboarding', false)
              and pg_temp.writes(s.label, 'user_appearance') <> pg_temp.writes(s.label, 'user_appearance', false)
              and pg_temp.writes(s.label, 'push_tokens') <> pg_temp.writes(s.label, 'push_tokens', false)),
          'E1,E0,ST',
  'C15: the sessions whose writes change on every table are exactly the enrolled accounts at the first level or with no level');
select is((select string_agg(label, ',' order by ord) from ses s
            where pg_temp.reads(s.label, 'user_onboarding') <> pg_temp.reads(s.label, 'user_onboarding', false)
               or pg_temp.reads(s.label, 'user_appearance') <> pg_temp.reads(s.label, 'user_appearance', false)
               or pg_temp.reads(s.label, 'push_tokens') <> pg_temp.reads(s.label, 'push_tokens', false)),
          null,
  'C16: no session reads a different set of rows on any of the three tables with and without the new rules (the select term keeps exactly the own rows the old rules showed)');

-- ── PART D: the push token delete the apps send ─────────────────────────────
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$with d as (delete from public.push_tokens where token = 'tok-ea-1' returning id) select count(*) from d$q$), '1',
  'D1: the phone''s delete by token with a returning read removes the enrolled account''s own row at aal1');
select is(pg_temp.run('authenticated', :ea, null, $q$with d as (delete from public.push_tokens where token = 'tok-ea-1' returning id) select count(*) from d$q$), '1',
  'D2: the same with no level claim');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$with d as (delete from public.push_tokens where token = 'tok-st' returning id) select count(*) from d$q$), '0',
  'D3: the same delete of another account''s token removes nothing');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$with d as (delete from public.push_tokens returning id) select count(*) from d$q$), '2',
  'D4: a delete with no condition removes only the caller''s own two rows');
select is(pg_temp.w('authenticated', :ea, 'aal1', $q$update public.push_tokens set last_used_at = now() where token = 'tok-ea-1'$q$), '0',
  'D5: an update of the caller''s own token row at aal1 changes nothing');
select is(pg_temp.w('authenticated', :ea, 'aal1', $q$insert into public.push_tokens (user_id, token, platform) values ('a0585000-0000-4000-8000-0000000000a2', 'tok-x', 'ios') on conflict (token) do update set last_used_at = now()$q$), 'E',
  'D6: an insert (or upsert) of a token row at aal1 is refused');
select is(pg_temp.w('authenticated', :ea, 'aal2', $q$insert into public.push_tokens (user_id, token, platform) values ('a0585000-0000-4000-8000-0000000000a2', 'tok-x', 'ios') on conflict (token) do update set last_used_at = now()$q$), '1',
  'D7: the same upsert at aal2 works');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$select public.register_push_token('tok-registered-by-the-definer-function', 'ios', null)::text$q$), '',
  'D8: the rules are not asked inside a SECURITY DEFINER function owned by the tables'' owner');
select is(pg_temp.run('authenticated', :ea, 'aal2', $q$select public.register_push_token('tok-registered-by-the-definer-function', 'ios', null)::text$q$), '',
  'D9: and it answers at aal2');

-- ── PART H: the helpers and the functions that name these tables ────────────
select is((select string_agg(n.nspname || '.' || p.proname || ':' || p.prosecdef::text || ':' || pg_get_userbyid(p.proowner), ',' order by p.proname)
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'ledger') and p.prosrc ~* 'user_onboarding|user_appearance|push_tokens'),
          'public._dispatch_push_for_notification:true:postgres,public.record_release_state:false:postgres,public.register_push_token:true:postgres',
  'H1: the functions that name these tables are two SECURITY DEFINER functions owned by postgres and record_release_state (SECURITY INVOKER)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'ledger') and p.prosecdef and p.prosrc ~* 'user_onboarding|user_appearance|push_tokens'
              and pg_get_userbyid(p.proowner) <> 'postgres'),
          0::bigint,
  'H2: every SECURITY DEFINER function that names these tables is owned by postgres');
select is((select bool_and(relowner = (select oid from pg_roles where rolname = 'postgres') and not relforcerowsecurity)
             from pg_class where oid in ('public.push_tokens'::regclass, 'public.user_appearance'::regclass, 'public.user_onboarding'::regclass)),
          true,
  'H3: the tables are owned by postgres and row level security is not forced, so their owner''s functions read and write every row');
select is((select count(*) from pg_policy pol
            where (coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')) ~* 'user_onboarding|user_appearance|push_tokens'),
          0::bigint,
  'H4: no rule of any table reads these tables, so no other table''s rows depend on the new rules');
select is((select count(*) from pg_trigger t join pg_proc p on p.oid = t.tgfoid
            where not t.tgisinternal and not p.prosecdef and p.prosrc ~* 'user_onboarding|user_appearance|push_tokens'),
          0::bigint,
  'H5: no SECURITY INVOKER trigger function names these tables');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$select public.record_release_state('s6d5-probe', 1, 'read')::text$q$) ~ '^E', true,
  'H6: record_release_state (SECURITY INVOKER; the web calls it only after the code page) writes user_onboarding as the caller, and is refused at aal1 for want of the write');
select is(pg_temp.run('authenticated', :ea, 'aal2', $q$select coalesce(public.record_release_state('s6d5-probe', 1, 'read')::text, 'void')$q$), '',
  'H7: and it works at aal2');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$select coalesce(public.record_release_state('s6d5-probe', 1, 'read')::text, 'void')$q$, 'q', false, 'drop policy aal2_gate on public.user_release_state'), '',
  'H8 (control): it works at aal1 with the new rules removed');

-- ── PART G: the sweep ───────────────────────────────────────────────────────
create temp table sw (label text, gate_on text, gate_off text);
insert into sw select s.label, pg_temp.sweep(s.label), pg_temp.sweep(s.label, false) from ses s;
select is((select string_agg(label, ',' order by label) from sw where gate_on = gate_off), 'ANON,E0,E1,E2,NF,ST,SVC,UV',
  'G1: for every session every table in public answers with the same rows with and without the new rules');
select is((select (length(gate_off) - length(replace(gate_off, ',', '')))::int from sw where label = 'E2') >= 4, true,
  'G2 (vacuity): the second-level sweep finds at least four tables with rows (the three and the profiles), so the sweep is not judging empty tables');
select is((select split_part(split_part(gate_on, 'push_tokens=', 2), ',', 1) || '/' || split_part(split_part(gate_on, 'user_onboarding=', 2), ',', 1)
                  || '/' || split_part(split_part(gate_on, 'user_appearance=', 2), ',', 1) from sw where label = 'E1'),
          '2/1/1',
  'G3: the enrolled account at the first level sees two token rows, one onboarding row and one appearance row');

-- ── PART P: the paths of a session that owes its code ───────────────────────
create function pg_temp.path(p_sql text, p_gate boolean default true, p_label text default 'E1') returns text language plpgsql as $$
declare s ses%rowtype;
begin
  select * into s from ses where label = p_label;
  return pg_temp.run(s.rl, s.sub, s.aal, replace(p_sql, '#SUB#', s.sub::text), 'q', p_gate);
end $$;

select is(pg_temp.path($$select md5(public.get_request_context()::text)$$), pg_temp.path($$select md5(public.get_request_context()::text)$$, false),
  'P1: the request context is the same answer with and without the new rules');
select is(pg_temp.path($$select coalesce(completed_tours::text, 'null') || '/' || coalesce(dismissed_tours::text, 'null') from public.user_onboarding where user_id = '#SUB#'$$), '{}/{}',
  'P2: the phone''s one read of its own onboarding row at the code screen finds the row');
select is(pg_temp.path($$select coalesce(style, 'null') || '/' || coalesce(theme, 'null') from public.user_appearance where user_id = '#SUB#'$$), 'null/dark',
  'P3: the own-row read of the appearance (an empty answer would read as "no saved look") finds the row');
select is(pg_temp.path($$select (select count(*) from public.list_my_sessions())::text$$), pg_temp.path($$select (select count(*) from public.list_my_sessions())::text$$, false),
  'P4: list_my_sessions answers the same');
select is(pg_temp.path($$select public.consume_mfa_recovery_code('x')::text$$), pg_temp.path($$select public.consume_mfa_recovery_code('x')::text$$, false),
  'P5: the recovery-code function (the web''s fallback path) answers the same');
select is(pg_temp.w('authenticated', :ea, 'aal1', $q$update public.user_appearance set theme = 'light' where user_id = 'a0585000-0000-4000-8000-0000000000a2'$q$)
          || '/' || pg_temp.w('authenticated', :ea, 'aal2', $q$update public.user_appearance set theme = 'light' where user_id = 'a0585000-0000-4000-8000-0000000000a2'$q$),
          '0/1',
  'P6: the appearance choice of a phone that still owes its code is not saved (zero rows), and is saved once the code is entered');
select is(pg_temp.w('authenticated', :ea, 'aal1', $q$update public.user_onboarding set completed_tours = '{"t":1}' where user_id = 'a0585000-0000-4000-8000-0000000000a2'$q$)
          || '/' || pg_temp.w('authenticated', :ea, 'aal2', $q$update public.user_onboarding set completed_tours = '{"t":1}' where user_id = 'a0585000-0000-4000-8000-0000000000a2'$q$),
          '0/1',
  'P7: a tour outcome is not saved while the code is owed, and is saved after it');

-- ── PART A: the preflight, lock prelude and post-check, replayed ────────────
select is(pg_temp.mig_count('$pre_setup_gate$') || '/' || pg_temp.mig_count('$lock_setup_gate$') || '/' || pg_temp.mig_count('$post_setup_gate$'),
          '1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');
select is(pg_temp.try_block('$pre_setup_gate$', null) ~ '^55000:setup_rows_gate_preflight:.*12 aal2_gate rule\(s\) already', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint setup_rows_gate_preflight)');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off()'), 'ok',
  'A2: on the tables as they were before the migration (the twelve rules removed) the preflight passes');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); create policy zz_probe on public.push_tokens for select to authenticated using (true)') ~ '^55000:setup_rows_gate_preflight:.*drifted',
          true,
  'A3: a rule of any other name on a table makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); drop policy user_onboarding_select on public.user_onboarding') ~ '^55000:setup_rows_gate_preflight:.*drifted',
          true,
  'A4: a missing existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); alter policy push_tokens_self on public.push_tokens using (true)') ~ '^55000:setup_rows_gate_preflight:.*drifted',
          true,
  'A5: a changed existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); alter table public.user_appearance force row level security') ~ '^55000:setup_rows_gate_preflight:.*drifted',
          true,
  'A6: forced row level security makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); alter table public.user_onboarding disable row level security') ~ '^55000:setup_rows_gate_preflight:.*drifted',
          true,
  'A7: row level security off makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:setup_rows_gate_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:setup_rows_gate_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); grant delete on public.user_appearance to authenticated') ~ '^55000:setup_rows_gate_preflight:.*user_appearance drifted',
          true,
  'A10: a DELETE privilege on user_appearance for authenticated makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); revoke delete on public.push_tokens from authenticated') ~ '^55000:setup_rows_gate_preflight:.*push_tokens drifted',
          true,
  'A11: a missing DELETE privilege on push_tokens makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); revoke insert on public.user_onboarding from authenticated') ~ '^55000:setup_rows_gate_preflight:.*user_onboarding drifted',
          true,
  'A12: a missing INSERT privilege on user_onboarding makes the preflight stop');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:setup_rows_gate_preflight:.*drifted \(md5',
          true,
  'A13: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off()', 'r.owner <> ''postgres'' or r.cfg <> ''search_path=""''', 'true') ~ '^55000:setup_rows_gate_preflight:.*posture drifted',
          true,
  'A14: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');
select is(pg_temp.try_block('$pre_setup_gate$', null, 'v_n <> 0', 'false') ~ '^55000:setup_rows_gate_preflight:.*drifted',
          true,
  'A15: with the check for a second run taken out, the pinned rule list still stops a second run (a second line of defence)');
select is(pg_temp.locks_after(pg_temp.mig('$lock_setup_gate$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select 'public.push_tokens' as x union select 'public.user_appearance' union select 'public.user_onboarding'
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A16: the lock prelude takes ACCESS EXCLUSIVE on the three tables and on every table supautils.policy_grants lists for the role, and on no other table');
select is(pg_temp.try_block('$post_setup_gate$', null), 'ok',
  'A17: the post-check passes on the state the migration leaves');
select is(pg_temp.try_block('$post_setup_gate$', 'select pg_temp.gate_off()') ~ '^55000:setup_rows_gate_postcheck:.*drifted',
          true,
  'A18: the post-check stops on the tables without the new rules');
select is(pg_temp.try_block('$post_setup_gate$', 'drop policy aal2_gate_delete on public.push_tokens') ~ '^55000:setup_rows_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_setup_gate$', 'drop policy aal2_gate_select on public.user_appearance') ~ '^55000:setup_rows_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_setup_gate$', 'drop policy aal2_gate_insert on public.user_onboarding') ~ '^55000:setup_rows_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_setup_gate$', 'drop policy aal2_gate_update on public.push_tokens') ~ '^55000:setup_rows_gate_postcheck:.*drifted',
          true,
  'A19: the post-check stops when any one of the new rules is missing');
select is(pg_temp.try_block('$post_setup_gate$', 'alter policy aal2_gate_select on public.user_onboarding using (true)') ~ '^55000:setup_rows_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_setup_gate$', 'alter policy aal2_gate_update on public.user_appearance with check (true)') ~ '^55000:setup_rows_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_setup_gate$', 'alter policy aal2_gate_delete on public.user_onboarding to public') ~ '^55000:setup_rows_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_setup_gate$', 'alter policy aal2_gate_insert on public.push_tokens with check ((select auth.uid()) is not null)') ~ '^55000:setup_rows_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_setup_gate$', 'alter policy aal2_gate_delete on public.push_tokens using ((select gate.session_meets_mfa()))') ~ '^55000:setup_rows_gate_postcheck:.*drifted',
          true,
  'A20: the post-check stops when a new rule''s clause or role is changed (the push_tokens delete rule without its own-row term too)');
select is(pg_temp.try_block('$post_setup_gate$', 'create policy zz_probe on public.user_appearance as restrictive for select to authenticated using (true)') ~ '^55000:setup_rows_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_setup_gate$', 'alter policy user_appearance_update on public.user_appearance using (true)') ~ '^55000:setup_rows_gate_postcheck:.*drifted',
          true,
  'A21: the post-check stops on an extra rule and on a changed old rule');
select is(pg_temp.try_block('$post_setup_gate$', 'grant delete on public.user_appearance to authenticated') ~ '^55000:setup_rows_gate_postcheck:.*privileges drifted'
          and pg_temp.try_block('$post_setup_gate$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:setup_rows_gate_postcheck:.*helper grants drifted',
          true,
  'A22: the post-check stops on a DELETE privilege on user_appearance and on a helper authenticated may not execute');
select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%setup_rows_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A23: the last recorded statement resets lock_timeout');
select is(pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); ' || 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:setup_rows_gate_preflight:.*factor_read_state\(\) answers blind, not ok'
          and pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); ' || 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:setup_rows_gate_preflight:.*answers catalog, not ok'
          and pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); drop function gate.factor_read_state()') ~ '^55000:setup_rows_gate_preflight:.*factor_read_state\(\) missing'
          and pg_temp.try_block('$pre_setup_gate$', 'select pg_temp.gate_off(); ' || 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A24: the preflight stops (55000, hint setup_rows_gate_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok (the function is replaced inside the undone block)');
select is(pg_temp.try_block('$post_setup_gate$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:setup_rows_gate_postcheck:.*answers blind, not ok'
          and pg_temp.try_block('$post_setup_gate$', 'drop function gate.factor_read_state()') ~ '^55000:setup_rows_gate_postcheck:.*factor_read_state\(\) missing'
          and pg_temp.try_block('$post_setup_gate$', null) = 'ok',
          true,
  'A25: the post-check stops on the same states and passes when the state is ok');

-- ── PART M: mutation controls (undone) ──────────────────────────────────────
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$select count(*) from public.user_onboarding$q$, 'q', true,
                      $m$alter policy aal2_gate_select on public.user_onboarding using ((select gate.session_meets_mfa()))$m$),
          '0',
  'M1: with the own-row term taken out of the onboarding select rule, the enrolled account at aal1 reads no row (the term is what keeps its own row)');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$select count(*) from public.user_appearance$q$, 'q', true,
                      $m$alter policy aal2_gate_select on public.user_appearance using ((select gate.session_meets_mfa()))$m$),
          '0',
  'M2: the same for the appearance select rule');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$with d as (delete from public.push_tokens where token = 'tok-ea-1' returning id) select count(*) from d$q$, 'q', true,
                      $m$alter policy aal2_gate_select on public.push_tokens using ((select gate.session_meets_mfa()))$m$),
          '0',
  'M3: with the own-row term taken out of the push_tokens select rule, the phone''s delete by token finds nothing (the delete needs the own-row read)');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$with d as (delete from public.push_tokens where token = 'tok-ea-1' returning id) select count(*) from d$q$, 'q', true,
                      $m$alter policy aal2_gate_delete on public.push_tokens using ((select gate.session_meets_mfa()))$m$),
          '0',
  'M4: with the own-row term taken out of the push_tokens delete rule, the phone''s delete removes nothing');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$with d as (delete from public.push_tokens where token = 'tok-st' returning id) select count(*) from d$q$, 'q', true,
                      $m$alter policy aal2_gate_delete on public.push_tokens using (true)$m$),
          '0',
  'M5: with the push_tokens delete rule open to everyone, another account''s token is still safe (the old rule refuses it), so the strictness of the delete rule is judged by the next controls');
select is(pg_temp.w('authenticated', :ea, 'aal1', $q$delete from public.user_onboarding where user_id = 'a0585000-0000-4000-8000-0000000000a2'$q$, true,
                    $m$drop policy aal2_gate_delete on public.user_onboarding$m$),
          '0',
  'M6: with the onboarding delete rule missing, a delete at aal1 still removes nothing (the table has no old delete rule: the new one is a second line, never the only one)');
select is(pg_temp.w('authenticated', :ea, 'aal1', $q$update public.push_tokens set platform = 'android' where token = 'tok-ea-1'$q$, true,
                    $m$alter policy aal2_gate_update on public.push_tokens using ((select gate.session_meets_mfa()) or push_tokens.user_id = (select auth.uid())) with check ((select gate.session_meets_mfa()) or push_tokens.user_id = (select auth.uid()))$m$),
          '1',
  'M7: with the own-row term added to the push_tokens update rule, the account at aal1 updates its own token row (so the write rule must stay strict)');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$insert into public.push_tokens (user_id, token, platform) values ('a0585000-0000-4000-8000-0000000000a2', 'tok-new', 'ios')$q$, 'w', true,
                      $m$alter policy aal2_gate_insert on public.push_tokens with check ((select gate.session_meets_mfa()) or push_tokens.user_id = (select auth.uid()))$m$),
          'ok:1',
  'M8: with the own-row term added to the push_tokens insert rule, the account at aal1 inserts its own token row (so the write rule must stay strict)');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$select count(*) from public.user_onboarding$q$, 'q', true,
                      $m$drop policy aal2_gate_select on public.user_onboarding$m$),
          '1',
  'M9 (control): with a select rule missing the account at aal1 reads its own row, as the old rule shows it (the select rules change no read; their term is what keeps it when the helper answers false)');
select is(pg_temp.w('authenticated', :ea, 'aal1', $q$update public.user_onboarding set onboarding_version = 2 where user_id = 'a0585000-0000-4000-8000-0000000000a2'$q$, true,
                    $m$drop policy aal2_gate_update on public.user_onboarding; create policy aal2_gate_update on public.user_onboarding for update to authenticated using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()))$m$),
          '1',
  'M10: with the update rule permissive instead of restrictive, the account at aal1 updates its own row (restrictive is what combines it with the old rule by AND)');
select is(pg_temp.w('authenticated', :ea, 'aal1', $q$update public.user_appearance set theme = 'light' where user_id = 'a0585000-0000-4000-8000-0000000000a2'$q$, true,
                    $m$drop policy aal2_gate_update on public.user_appearance$m$),
          '1',
  'M11: with the appearance update rule missing, the account at aal1 saves its appearance');
select is(pg_temp.w('authenticated', :ea, 'aal1', $q$update public.user_onboarding set onboarding_version = 2 where user_id = 'a0585000-0000-4000-8000-0000000000a2'$q$, true,
                    $m$drop policy aal2_gate_update on public.user_onboarding$m$),
          '1',
  'M12: with the onboarding update rule missing, the account at aal1 saves its onboarding row');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$insert into public.user_onboarding (user_id) values ('a0585000-0000-4000-8000-0000000000a2')$q$, 'w', true,
                      'delete from public.user_onboarding where user_id = ''a0585000-0000-4000-8000-0000000000a2''; drop policy aal2_gate_insert on public.user_onboarding') ~ 'aal2_gate_insert', false,
  'M13: with the onboarding insert rule missing, the account at aal1 is no longer refused by it');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$insert into public.user_onboarding (user_id) values ('a0585000-0000-4000-8000-0000000000a2')$q$, 'w', true,
                      'delete from public.user_onboarding where user_id = ''a0585000-0000-4000-8000-0000000000a2''') ~ 'aal2_gate_insert', true,
  'M14: with the rules in place the same insert is refused by aal2_gate_insert');
select is(pg_temp.run('authenticated', :ea, 'aal2', $q$select count(*) from public.push_tokens$q$, 'q', true,
                      $m$alter policy aal2_gate_select on public.push_tokens using ((select gate.session_meets_mfa()) and push_tokens.user_id = (select auth.uid()))$m$),
          '2',
  'M15: with the own-row term joined by AND, the session at aal2 still reads its own two rows (the old rule limits it to them in any case)');
select is(pg_temp.run('authenticated', :ea, 'aal1', $q$select count(*) from public.push_tokens$q$, 'q', true,
                      $m$alter policy aal2_gate_select on public.push_tokens using ((select gate.session_meets_mfa()) or push_tokens.token is not null)$m$),
          '2',
  'M16: with a term that is true for any row in place of the own-row term, the old rule still limits the account to its own rows');

-- ── PART Z: nothing changed ─────────────────────────────────────────────────
select is(md5(pg_temp.pols()), 'fb091d1c5252ee438684185b3f3404db',
  'Z1: after every undone attempt the rule set is still the pinned one');
select is((select count(*) from public.user_onboarding) || '/' || (select count(*) from public.user_appearance) || '/' || (select count(*) from public.push_tokens),
          '4/4/5',
  'Z2: after every undone attempt the fixture rows are all there');

select * from finish();
rollback;
