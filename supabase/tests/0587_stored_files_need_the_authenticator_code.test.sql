-- supabase/tests/0587_stored_files_need_the_authenticator_code.test.sql
-- Proves migration 0587: one RESTRICTIVE rule, aal2_gate, FOR ALL TO
-- authenticated, on storage.objects.
--
-- A request on the table is accepted by the rule only when its session has met
-- its account's sign-in factors (gate.session_meets_mfa()); there is no
-- exception. The table's existing rules, grants, triggers, buckets and rows are
-- as before. The two public buckets are read at their public address, which
-- runs no row level security (the lab HTTP probe of the build notes proves it;
-- here the buckets' public flags are pinned).
--
-- NUMBER: no check reads 0587. The statements of the migration are found by
-- its name (stored_files_need_the_authenticator_code) and its blocks by their
-- tags, so the file can move to another number unchanged.
--
-- PART T  The catalog: the rules exactly, row level security, owner, grants,
--         triggers, the buckets' public flags, the helper's grants.
-- PART M  The matrix: kinds of session (enrolled at the first level, enrolled
--         with no level claim, enrolled at the second level, only an
--         unverified factor, no factor, anon) and the service role, for
--         select, insert, update and delete on a planted bucket (an accepting
--         rule is planted for the transaction), so the restrictive rule is the
--         only thing that decides.
-- PART K  Kept working: the table's real rules (a member's own avatar folder)
--         at the second level, with no factor and with an unverified factor;
--         refused for an enrolled account at the first level.
-- PART P  The preflight, replayed from the recorded statements.
-- PART A  The post-check and the closing statements, replayed.
-- PART Z  Every undone attempt changed nothing.
--
-- Fixtures as the test superuser. Every call as an API role runs through
-- pg_temp.run, which sets the role and the claims inside a subtransaction that
-- is always undone. Synthetic ids and example.test addresses only. Namespace
-- c0587000. begin/rollback.

begin;
select plan(96);

\set enr  '\'c0587000-0000-4000-8000-0000000000a1\''
\set nof  '\'c0587000-0000-4000-8000-0000000000a4\''
\set unv  '\'c0587000-0000-4000-8000-0000000000a7\''

insert into auth.users (id, email) values
  (:enr, 'enrolled-0587@example.test'),
  (:nof, 'nofactor-0587@example.test'),
  (:unv, 'unverified-0587@example.test');
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('c0587000-0000-4000-8000-000000000101', :enr, 'f enr', 'totp', 'verified',   now(), now()),
  ('c0587000-0000-4000-8000-000000000107', :unv, 'f unv', 'totp', 'unverified', now(), now());

-- A bucket of the test only, an accepting rule for authenticated on it (so the
-- restrictive rule alone decides), and objects.
insert into storage.buckets (id, name, public) values ('c0587-bucket', 'c0587-bucket', false);
create policy zz_c0587_plant on storage.objects for all to authenticated
  using (bucket_id = 'c0587-bucket') with check (bucket_id = 'c0587-bucket');
insert into storage.objects (bucket_id, name) values
  ('c0587-bucket', 'c0587/one.txt'),
  ('c0587-bucket', 'c0587/two.txt'),
  ('user-avatars', 'c0587000-0000-4000-8000-0000000000a1/me.png'),
  ('user-avatars', 'c0587000-0000-4000-8000-0000000000a4/me.png'),
  ('user-avatars', 'c0587000-0000-4000-8000-0000000000a7/me.png');

create function pg_temp.run(p_as text, p_sub uuid, p_aal text, p_sql text) returns text language plpgsql as $$
declare v_state text; v_rows bigint; v_claims jsonb;
begin
  begin
    v_claims := jsonb_build_object('role', p_as);
    if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
    if p_aal is not null then v_claims := v_claims || jsonb_build_object('aal', p_aal); end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    raise exception using errcode = 'XX587', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    if v_state = 'XX587' then
      return 'ok:' || (select regexp_replace(sqlerrm, '^undo:', ''));
    end if;
    return 'ERR:' || v_state;
  end;
end $$;

create function pg_temp.rules(p_all boolean) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v from pg_policy pol
     where pol.polrelid = 'storage.objects'::regclass
       and pol.polname <> 'zz_c0587_plant'
       and (p_all or pol.polname <> 'aal2_gate');
    raise exception using errcode = 'XX587', message = 'undo';
  exception when sqlstate 'XX587' then null;
  end;
  return v;
end $$;

-- T. The catalog
select is((select count(*)::int from pg_policy where polrelid = 'storage.objects'::regclass and polname <> 'zz_c0587_plant'), 34,
  'T1: the table has 34 rules: its 33 and the one of this file');
select is((select string_agg(polname || ':' || polcmd::text, ',' order by polname) from pg_policy where polrelid = 'storage.objects'::regclass and not polpermissive),
  'aal2_gate:*', 'T2: the one is the table''s only restrictive rule, and it is for all commands');
select is((select count(*)::int from pg_policy where polrelid = 'storage.objects'::regclass and polname <> 'zz_c0587_plant' and polroles <> array['authenticated'::regrole::oid]), 0,
  'T3: every rule is for authenticated alone');
select is((select count(*)::int from pg_policy where polrelid = 'storage.objects'::regclass and polname <> 'zz_c0587_plant' and polpermissive), 33,
  'T4: 33 permissive rules, the ones the table had');
select is((select string_agg(polname || '|' || polcmd::text || '|' || polpermissive::text || '|' || (select string_agg(x::regrole::text, ',') from unnest(polroles) x)
                              || '|' || pg_get_expr(polqual, polrelid) || '|' || pg_get_expr(polwithcheck, polrelid), E'\n')
             from pg_policy where polrelid = 'storage.objects'::regclass and polname = 'aal2_gate'),
  'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)',
  'T5: the rule as the catalog deparses it (no own-row term: it is strict)');
select ok((select relrowsecurity and not relforcerowsecurity and pg_get_userbyid(relowner) = 'supabase_storage_admin' from pg_class where oid = 'storage.objects'::regclass),
  'T6: row level security on, not forced, owned by supabase_storage_admin');
select is((select string_agg(id, ',' order by id) from storage.buckets where public and id not like 'c0587%'), 'org-logos,user-avatars',
  'T7: the public buckets are org-logos and user-avatars, no other');
select is((select string_agg(tgname, ',' order by tgname) from pg_trigger where tgrelid = 'storage.objects'::regclass and not tgisinternal),
  'protect_objects_delete,update_objects_updated_at', 'T8: the triggers of the table are as before');
select ok(has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage'),
  'T9: authenticated may call the helper the rule calls');
select ok(not has_function_privilege('anon', 'gate.session_meets_mfa()', 'execute'), 'T10: anon may not (it has no rule here)');
select is((select count(*)::int from pg_policy where polrelid = 'storage.objects'::regclass and polname <> 'zz_c0587_plant' and 'anon'::regrole::oid = any(polroles)), 0,
  'T11: no rule of the table is for anon (public reads never ran a rule)');

-- M. The matrix on the planted bucket (select, insert, update, delete)
select is(pg_temp.run('authenticated', :enr, 'aal1', $q$select 1 from storage.objects where bucket_id = 'c0587-bucket'$q$), 'ok:0', 'M1: enrolled at the first level, select');
select is(pg_temp.run('authenticated', :enr, 'aal1', $q$insert into storage.objects (bucket_id, name) values ('c0587-bucket', 'c0587/new.txt')$q$), 'ERR:42501', 'M2: enrolled at the first level, insert');
select is(pg_temp.run('authenticated', :enr, 'aal1', $q$update storage.objects set name = name where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:0', 'M3: enrolled at the first level, update');
select is(pg_temp.run('authenticated', :enr, 'aal1', $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:0', 'M4: enrolled at the first level, delete');
select is(pg_temp.run('authenticated', :enr, null, $q$select 1 from storage.objects where bucket_id = 'c0587-bucket'$q$), 'ok:0', 'M5: enrolled, no level claim, select');
select is(pg_temp.run('authenticated', :enr, null, $q$insert into storage.objects (bucket_id, name) values ('c0587-bucket', 'c0587/new.txt')$q$), 'ERR:42501', 'M6: enrolled, no level claim, insert');
select is(pg_temp.run('authenticated', :enr, null, $q$update storage.objects set name = name where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:0', 'M7: enrolled, no level claim, update');
select is(pg_temp.run('authenticated', :enr, null, $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:0', 'M8: enrolled, no level claim, delete');
select is(pg_temp.run('authenticated', :enr, 'aal2', $q$select 1 from storage.objects where bucket_id = 'c0587-bucket'$q$), 'ok:2', 'M9: enrolled at the second level, select');
select is(pg_temp.run('authenticated', :enr, 'aal2', $q$insert into storage.objects (bucket_id, name) values ('c0587-bucket', 'c0587/new.txt')$q$), 'ok:1', 'M10: enrolled at the second level, insert');
select is(pg_temp.run('authenticated', :enr, 'aal2', $q$update storage.objects set name = name where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:1', 'M11: enrolled at the second level, update');
select is(pg_temp.run('authenticated', :enr, 'aal2', $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:1', 'M12: enrolled at the second level, delete');
select is(pg_temp.run('authenticated', :unv, 'aal1', $q$select 1 from storage.objects where bucket_id = 'c0587-bucket'$q$), 'ok:2', 'M13: only an unverified factor, first level, select');
select is(pg_temp.run('authenticated', :unv, 'aal1', $q$insert into storage.objects (bucket_id, name) values ('c0587-bucket', 'c0587/new.txt')$q$), 'ok:1', 'M14: only an unverified factor, first level, insert');
select is(pg_temp.run('authenticated', :unv, 'aal1', $q$update storage.objects set name = name where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:1', 'M15: only an unverified factor, first level, update');
select is(pg_temp.run('authenticated', :unv, 'aal1', $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:1', 'M16: only an unverified factor, first level, delete');
select is(pg_temp.run('authenticated', :nof, 'aal1', $q$select 1 from storage.objects where bucket_id = 'c0587-bucket'$q$), 'ok:2', 'M17: no factor, first level, select');
select is(pg_temp.run('authenticated', :nof, 'aal1', $q$insert into storage.objects (bucket_id, name) values ('c0587-bucket', 'c0587/new.txt')$q$), 'ok:1', 'M18: no factor, first level, insert');
select is(pg_temp.run('authenticated', :nof, 'aal1', $q$update storage.objects set name = name where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:1', 'M19: no factor, first level, update');
select is(pg_temp.run('authenticated', :nof, 'aal1', $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:1', 'M20: no factor, first level, delete');
select is(pg_temp.run('anon', null, null, $q$select 1 from storage.objects where bucket_id = 'c0587-bucket'$q$), 'ok:0', 'M21: anon, select (the planted rule is for authenticated alone)');
select is(pg_temp.run('anon', null, null, $q$insert into storage.objects (bucket_id, name) values ('c0587-bucket', 'c0587/new.txt')$q$), 'ERR:42501', 'M22: anon, insert (the planted rule is for authenticated alone)');
select is(pg_temp.run('anon', null, null, $q$update storage.objects set name = name where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:0', 'M23: anon, update (the planted rule is for authenticated alone)');
select is(pg_temp.run('anon', null, null, $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:0', 'M24: anon, delete (the planted rule is for authenticated alone)');
select is(pg_temp.run('service_role', null, null, $q$select 1 from storage.objects where bucket_id = 'c0587-bucket'$q$), 'ok:2', 'M25: the service role, select (row level security does not apply)');
select is(pg_temp.run('service_role', null, null, $q$insert into storage.objects (bucket_id, name) values ('c0587-bucket', 'c0587/new.txt')$q$), 'ok:1', 'M26: the service role, insert (row level security does not apply)');
select is(pg_temp.run('service_role', null, null, $q$update storage.objects set name = name where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:1', 'M27: the service role, update (row level security does not apply)');
select is(pg_temp.run('service_role', null, null, $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt'$q$), 'ok:1', 'M28: the service role, delete (row level security does not apply)');

-- Control: a statement as a session, with the rule taken out for the call only (undone).
create function pg_temp.without_gate(p_sub uuid, p_aal text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    drop policy aal2_gate on storage.objects;
    v := pg_temp.run('authenticated', p_sub, p_aal, p_sql);
    raise exception using errcode = 'XX587', message = 'undo';
  exception when sqlstate 'XX587' or undefined_object then null;
  end;
  return v;
end $$;
select is(pg_temp.without_gate(:enr, 'aal1', $q$ select 1 from storage.objects where bucket_id = 'c0587-bucket' $q$), 'ok:2',
  'MC1: control: with the rule gone, the enrolled account at the first level is accepted by the planted rule alone (so the refusals above are the rule)');
select is(pg_temp.without_gate(:enr, 'aal1', $q$ insert into storage.objects (bucket_id, name) values ('c0587-bucket', 'c0587/new.txt') $q$), 'ok:1',
  'MC2: control: and its insert lands');
select is(pg_temp.without_gate(:enr, 'aal1', $q$ update storage.objects set name = name where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt' $q$), 'ok:1',
  'MC3: control: and its update lands');
select is(pg_temp.without_gate(:enr, 'aal1', $q$ select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'c0587-bucket' and name = 'c0587/one.txt' $q$), 'ok:1',
  'MC4: control: and its delete lands');

-- K. The table's real rules (a member's own avatar folder)
select is(pg_temp.run('authenticated', :enr, 'aal1', $q$select 1 from storage.objects where bucket_id = 'user-avatars' and name like 'c0587000-0000-4000-8000-0000000000a1/%'$q$), 'ok:0', 'K1: own avatar folder, enrolled, first level, select');select is(pg_temp.run('authenticated', :enr, 'aal1', $q$insert into storage.objects (bucket_id, name) values ('user-avatars', 'c0587000-0000-4000-8000-0000000000a1/new.png')$q$), 'ERR:42501', 'K2: own avatar folder, enrolled, first level, insert');select is(pg_temp.run('authenticated', :enr, 'aal1', $q$update storage.objects set name = name where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a1/me.png'$q$), 'ok:0', 'K3: own avatar folder, enrolled, first level, update');select is(pg_temp.run('authenticated', :enr, 'aal1', $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a1/me.png'$q$), 'ok:0', 'K4: own avatar folder, enrolled, first level, delete');select is(pg_temp.run('authenticated', :enr, null, $q$select 1 from storage.objects where bucket_id = 'user-avatars' and name like 'c0587000-0000-4000-8000-0000000000a1/%'$q$), 'ok:0', 'K5: own avatar folder, enrolled, no level claim, select');select is(pg_temp.run('authenticated', :enr, null, $q$insert into storage.objects (bucket_id, name) values ('user-avatars', 'c0587000-0000-4000-8000-0000000000a1/new.png')$q$), 'ERR:42501', 'K6: own avatar folder, enrolled, no level claim, insert');select is(pg_temp.run('authenticated', :enr, null, $q$update storage.objects set name = name where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a1/me.png'$q$), 'ok:0', 'K7: own avatar folder, enrolled, no level claim, update');select is(pg_temp.run('authenticated', :enr, null, $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a1/me.png'$q$), 'ok:0', 'K8: own avatar folder, enrolled, no level claim, delete');select is(pg_temp.run('authenticated', :enr, 'aal2', $q$select 1 from storage.objects where bucket_id = 'user-avatars' and name like 'c0587000-0000-4000-8000-0000000000a1/%'$q$), 'ok:1', 'K9: own avatar folder, enrolled, second level, select');select is(pg_temp.run('authenticated', :enr, 'aal2', $q$insert into storage.objects (bucket_id, name) values ('user-avatars', 'c0587000-0000-4000-8000-0000000000a1/new.png')$q$), 'ok:1', 'K10: own avatar folder, enrolled, second level, insert');select is(pg_temp.run('authenticated', :enr, 'aal2', $q$update storage.objects set name = name where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a1/me.png'$q$), 'ok:1', 'K11: own avatar folder, enrolled, second level, update');select is(pg_temp.run('authenticated', :enr, 'aal2', $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a1/me.png'$q$), 'ok:1', 'K12: own avatar folder, enrolled, second level, delete');select is(pg_temp.run('authenticated', :unv, 'aal1', $q$select 1 from storage.objects where bucket_id = 'user-avatars' and name like 'c0587000-0000-4000-8000-0000000000a7/%'$q$), 'ok:1', 'K13: own avatar folder, only an unverified factor, select');select is(pg_temp.run('authenticated', :unv, 'aal1', $q$insert into storage.objects (bucket_id, name) values ('user-avatars', 'c0587000-0000-4000-8000-0000000000a7/new.png')$q$), 'ok:1', 'K14: own avatar folder, only an unverified factor, insert');select is(pg_temp.run('authenticated', :unv, 'aal1', $q$update storage.objects set name = name where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a7/me.png'$q$), 'ok:1', 'K15: own avatar folder, only an unverified factor, update');select is(pg_temp.run('authenticated', :unv, 'aal1', $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a7/me.png'$q$), 'ok:1', 'K16: own avatar folder, only an unverified factor, delete');select is(pg_temp.run('authenticated', :nof, 'aal1', $q$select 1 from storage.objects where bucket_id = 'user-avatars' and name like 'c0587000-0000-4000-8000-0000000000a4/%'$q$), 'ok:1', 'K17: own avatar folder, no factor, select');select is(pg_temp.run('authenticated', :nof, 'aal1', $q$insert into storage.objects (bucket_id, name) values ('user-avatars', 'c0587000-0000-4000-8000-0000000000a4/new.png')$q$), 'ok:1', 'K18: own avatar folder, no factor, insert');select is(pg_temp.run('authenticated', :nof, 'aal1', $q$update storage.objects set name = name where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a4/me.png'$q$), 'ok:1', 'K19: own avatar folder, no factor, update');select is(pg_temp.run('authenticated', :nof, 'aal1', $q$select set_config('storage.allow_delete_query','true',true); delete from storage.objects where bucket_id = 'user-avatars' and name = 'c0587000-0000-4000-8000-0000000000a4/me.png'$q$), 'ok:1', 'K20: own avatar folder, no factor, delete');select is(pg_temp.run('authenticated', :nof, 'aal1', $q$ select 1 from storage.objects where bucket_id = 'user-avatars' and name like 'c0587000-0000-4000-8000-0000000000a1/%' $q$), 'ok:0',
  'K21: another account''s avatar folder is not listed to a session that passes the rule (the table''s own rule)');
select is(pg_temp.without_gate(:enr, 'aal1', $q$ select 1 from storage.objects where bucket_id = 'user-avatars' and name like 'c0587000-0000-4000-8000-0000000000a1/%' $q$), 'ok:1',
  'K22: control: with the rule gone the enrolled account at the first level lists its own avatar folder (so K1 is the rule)');
select is(pg_temp.without_gate(:enr, 'aal1', $q$ insert into storage.objects (bucket_id, name) values ('user-avatars', 'c0587000-0000-4000-8000-0000000000a1/new.png') $q$), 'ok:1',
  'K23: control: and its upload lands');

-- P. The preflight, replayed from the recorded statements
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'stored_files_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'stored_files_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_blk text := pg_temp.mig(p_tag);
begin
  if v_blk = '' then return 'missing'; end if;
  begin
    if p_prep is not null then execute p_prep; end if;
    execute v_blk;
    raise exception using errcode = 'XX587', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX587' then return 'ok'; end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
end $$;
-- The post-check: the four function statements the CLI recorded, then the call.
create function pg_temp.try_post(p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; r record; v_n int := 0;
begin
  begin
    perform set_config('sp.stored_files_gate_before', pg_temp.rest_md5(), true);
    if p_prep is not null then execute p_prep; end if;
    for r in select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, ord)
              where m.name = 'stored_files_need_the_authenticator_code'
                and regexp_replace(st, '^(\s*--[^\n]*\n)+', '') ~* '^\s*create function pg_temp\.post_stored_files_gate'
              order by ord loop
      execute r.st; v_n := v_n + 1;
    end loop;
    if v_n <> 4 then return 'functions:' || v_n; end if;
    perform pg_temp.post_stored_files_gate();
    raise exception using errcode = 'XX587', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX587' then return 'ok'; end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
end $$;
-- md5 of every rule but the new one, as the preflight reads them (the planted rule included: it is in the table now).
create function pg_temp.rest_md5() returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v from pg_policy pol where pol.polrelid = 'storage.objects'::regclass and pol.polname <> 'aal2_gate';
    raise exception using errcode = 'XX587', message = 'undo';
  exception when sqlstate 'XX587' then null;
  end;
  return md5(v);
end $$;
create function pg_temp.before_state() returns void language plpgsql as $$
begin
  drop policy aal2_gate on storage.objects;
end $$;
create function pg_temp.state() returns text language sql stable as $$
  select md5(pg_temp.rules(true)
    || (select string_agg(p.oid::regprocedure::text || ':' || md5(p.prosrc) || ':' || coalesce(p.proacl::text, '-') || ':' || coalesce(p.proconfig::text, '-'), '|' order by p.oid::regprocedure::text)
          from pg_proc p where p.oid in ('gate.session_meets_mfa()'::regprocedure, 'gate.factor_read_state()'::regprocedure))
    || (select relrowsecurity::text || relforcerowsecurity::text from pg_class where oid = 'storage.objects'::regclass)
    || (select string_agg(a::text, ',' order by a::text) from (select aclexplode(relacl) a from pg_class where oid = 'storage.objects'::regclass) x))
$$;
create temp table _snap on commit drop as select pg_temp.state() v;

select is(pg_temp.mig_count('$pre_stored_files_gate_'), 3::bigint, 'P1: the CLI recorded the preflight in its three blocks, once each (this section runs that text)');
select is(pg_temp.mig_count('$lock_stored_files_gate$'), 1::bigint, 'P2: and the lock prelude exactly once');
select alike(pg_temp.try_block('$pre_stored_files_gate_', null),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: storage.objects has 1 session rule(s) already;',
  'P3: run again after the migration, the preflight stops before changing anything (55000): a second run is refused');
select is(pg_temp.try_block('$pre_stored_files_gate_', 'set local client_min_messages = warning; select pg_temp.before_state()'), 'ok',
  'P4: on the state before the migration it passes');
select alike(pg_temp.try_block('$pre_stored_files_gate_a$', 'set local client_min_messages = warning; select pg_temp.before_state(); create policy zz_anon on storage.objects for select to anon using (true)'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: storage.objects(policies) drifted (1 rule(s) not for authenticated alone);',
  'P5: before the migration, with a rule for anon on the table: it stops');
select alike(pg_temp.try_block('$pre_stored_files_gate_a$', 'set local client_min_messages = warning; select pg_temp.before_state(); create policy zz_pub on storage.objects for select to public using (true)'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: storage.objects(policies) drifted (1 rule(s) not for authenticated alone);',
  'P6: before the migration, with a rule for public on the table: it stops');
select alike(pg_temp.try_block('$pre_stored_files_gate_a$', 'set local client_min_messages = warning; select pg_temp.before_state(); create policy zz_r on storage.objects as restrictive for select to authenticated using (true)'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: storage.objects has 1 session rule(s) already;',
  'P7: before the migration, with another restrictive rule: it stops');
select is(pg_temp.try_block('$pre_stored_files_gate_a$', 'set local client_min_messages = warning; select pg_temp.before_state(); set local storage.allow_delete_query = ''true''; delete from storage.objects where bucket_id = ''user-avatars''; delete from storage.buckets where id = ''user-avatars'''),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: bucket user-avatars missing;',
  'P8: the bucket the post-check is called from missing: it stops');
select alike(pg_temp.try_block('$pre_stored_files_gate_a$', 'set local client_min_messages = warning; select pg_temp.before_state(); '
    || 'create or replace function gate.session_meets_mfa() returns boolean language sql stable security definer set search_path = $q$$q$ as $f$ select true $f$'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: gate.session_meets_mfa() drifted (md5 ' || md5(' select true ') || ', definer t, volatility s, owner postgres, config search_path="");',
  'P9: the helper as another body: it stops naming the md5');
select is(pg_temp.try_block('$pre_stored_files_gate_a$', 'set local client_min_messages = warning; select pg_temp.before_state(); drop function gate.factor_read_state()'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: gate.factor_read_state() missing;',
  'P10: the readiness check missing: it stops');
select is(pg_temp.try_block('$pre_stored_files_gate_b$', 'set local client_min_messages = warning; select pg_temp.before_state(); revoke execute on function gate.session_meets_mfa() from authenticated'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: authenticated may not execute gate.session_meets_mfa();',
  'P11: authenticated unable to call the helper (the rule would refuse everyone): it stops');
select is(pg_temp.try_block('$pre_stored_files_gate_b$', 'set local client_min_messages = warning; select pg_temp.before_state(); revoke usage on schema gate from authenticated'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: authenticated holds no USAGE on schema gate;',
  'P12: without USAGE on schema gate: it stops');
select is(pg_temp.try_block('$pre_stored_files_gate_c$', null), 'ok', 'P13: the readiness check passes while the helper answers ok');
select alike(pg_temp.try_block('$pre_stored_files_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language sql as $f$ select ''blind''::text $f$'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: gate.factor_read_state() answered blind%',
  'P14: a helper that answers blind: it stops, naming the state');
select alike(pg_temp.try_block('$pre_stored_files_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language plpgsql as $f$ begin raise exception ''boom''; end $f$'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: gate.factor_read_state() answered error P0001%',
  'P15: a helper that fails: it stops, naming the error');
select alike(pg_temp.try_block('$pre_stored_files_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language sql as $f$ select null::text $f$'),
  '55000:stored_files_gate_preflight:stored_files_gate_preflight: gate.factor_read_state() answered null%',
  'P16: a helper that answers nothing: it stops');

-- A. The post-check and the closing statements
select is(pg_temp.try_post(null), 'ok', 'A1: the post-check (its four recorded function statements, then the call) passes on the migrated state');
select alike(pg_temp.try_post('alter policy aal2_gate on storage.objects using (true)'),
  '55000:stored_files_gate_postcheck:stored_files_gate_postcheck: storage.objects(aal2_gate) drifted (found md5 %);',
  'A2: with the rule widened, the post-check stops');
select alike(pg_temp.try_post('drop policy aal2_gate on storage.objects'),
  '55000:stored_files_gate_postcheck:stored_files_gate_postcheck: storage.objects(aal2_gate) drifted (found md5 none);',
  'A3: with the rule missing, the post-check stops');
select alike(pg_temp.try_post('alter policy aal2_gate on storage.objects with check (true)'),
  '55000:stored_files_gate_postcheck:stored_files_gate_postcheck: storage.objects(aal2_gate) drifted (found md5 %);',
  'A4: with the check clause widened, the post-check stops');
select alike(pg_temp.try_post('alter policy aal2_gate on storage.objects to authenticated, anon'),
  '55000:stored_files_gate_postcheck:stored_files_gate_postcheck: storage.objects(aal2_gate) drifted (found md5 %);',
  'A5: with the rule for another role as well, the post-check stops');
select alike(pg_temp.try_post('create policy zz_extra on storage.objects for update to authenticated using (true)'),
  '55000:stored_files_gate_postcheck:stored_files_gate_postcheck: storage.objects(policies) drifted (found md5 %);',
  'A6: with another rule on the table, the post-check stops');
select is(pg_temp.try_post('revoke execute on function gate.session_meets_mfa() from authenticated'),
  '55000:stored_files_gate_postcheck:stored_files_gate_postcheck: the helper is not callable by authenticated;',
  'A7: with the helper not callable, the post-check stops');
select alike(pg_temp.try_post('set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language sql as $f$ select ''blind''::text $f$'),
  '55000:stored_files_gate_postcheck:stored_files_gate_postcheck: gate.factor_read_state() answered blind%',
  'A8: a helper that answers blind: it stops, naming the state');
select alike(pg_temp.try_post('set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language plpgsql as $f$ begin raise exception ''boom''; end $f$'),
  '55000:stored_files_gate_postcheck:stored_files_gate_postcheck: gate.factor_read_state() answered error P0001%',
  'A9: a helper that fails: it stops, naming the error');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'stored_files_need_the_authenticator_code'),
  'reset lock_timeout', 'A10: the last statement resets lock_timeout, so its 900 ms bound does not carry to a later file');
select is(
  (select count(*)::int from supabase_migrations.schema_migrations m, unnest(m.statements) st
    where m.name = 'stored_files_need_the_authenticator_code'
      and regexp_replace(st, '^(\s*--[^\n]*\n)+', '') ~* '^\s*create policy'),
  1, 'A11: the file creates exactly one rule');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1) - 1], '^(\s*--[^\n]*\n)+', ''), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'stored_files_need_the_authenticator_code'),
  'update storage.buckets set public = public where id = ''user-avatars'' and pg_temp.post_stored_files_gate()',
  'A12: the statement before the last is the no-op bucket update that calls the post-check');
select is(
  (select count(*)::int from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, ord)
    where m.name = 'stored_files_need_the_authenticator_code'
      and ord > (select min(o2) from (select ord o2, st s2 from unnest(m.statements) with ordinality u2(st, ord)
                                       where regexp_replace(st, '^(\s*--[^\n]*\n)+', '') ~* '^\s*create policy') z)
      and not (lower(btrim(regexp_replace(st, '^(\s*--[^\n]*\n)+', ''))) like 'update storage.buckets %' or lower(btrim(regexp_replace(st, '^(\s*--[^\n]*\n)+', ''), E' \n\t;')) = 'reset lock_timeout')),
  0, 'A13: after the rule, the file holds nothing but the bucket update and the reset (the storage-policy-order guard)');

select is(pg_temp.state(), (select v from _snap),
  'Z1: every undone attempt changed nothing (the rules, the functions, the table''s privileges and row level security)');

select * from finish();
rollback;
