-- supabase/tests/0638_factor_confirm_follows_permission.test.sql
-- pgTAP proof for the migration that lets a factor become verified only when
-- the server has written a permission naming that factor and its account in
-- the last few minutes, and that spends the permission once. Every line
-- states what the database does with the migration applied. Made-up data
-- only; namespace 63800000; begin/rollback. The updates run as the test's own
-- role (the migration role; it cannot take the auth server's role, which owns
-- the table); the real auth server is driven over HTTP in the build notes.
--
-- G.  The gate: a permission for that factor and account, live: the factor
--     becomes verified, the permission is gone, one audit row is written;
--     none, or one for another factor, another account, or an ended one:
--     refused, nothing changes; two factors of one account and one
--     permission; a second confirm; what is not gated.
-- P.  Posture: the trigger, the function, its rights, its comment.
-- Q.  The migration's preflight, post-check and lock prelude, replayed, and
--     the whole file run again.
-- R.  The revert statement and the re-arm.
-- M.  Mutation controls: each condition of the gate, and its WHEN condition,
--     cut inside an undone block lets through what it guards.

begin;

select plan(48);

-- ══ Helpers ═══════════════════════════════════════════════════════════════
-- Run p_prep, p_sql, then the probe, ALWAYS undone, as the test's own role:
-- the probe's text, or '<sqlstate>:<hint>:<message>' when a statement failed.
create function pg_temp.res(p_sql text, p_probe text, p_prep text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_probe text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    execute p_sql;
    execute p_probe into v_probe;
    raise exception using errcode = 'XXF68', message = coalesce(v_probe, 'null');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXF68' then return v_msg; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;
-- The audit rows of the 0572 recorder for one account.
create function pg_temp.n(p_like text, p_user uuid) returns bigint language sql stable as $$
  select count(*) from public.audit_logs a
   where a.metadata ->> 'source' = 'database' and a.event like p_like and a.metadata ->> 'entity_id' = p_user::text
$$;
create function pg_temp.status_of(p_factor uuid) returns text language sql stable as $$
  select coalesce((select f.status::text from auth.mfa_factors f where f.id = p_factor), 'gone')
$$;
create function pg_temp.perms(p_factor uuid) returns bigint language sql stable as $$
  select count(*) from public.factor_confirm_permissions p where p.factor_id = p_factor
$$;

-- The statements the CLI recorded for the migration, by its name.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'factor_confirm_follows_permission' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'factor_confirm_follows_permission' and position(p_tag in st) > 0
$$;
-- The whole recorded file, in order.
create function pg_temp.mig_all() returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n' order by ord), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality t(st, ord)
   where m.name = 'factor_confirm_follows_permission'
$$;
-- A recorded block (p_tag null: the whole file), optionally text-replaced, run
-- after p_prep, ALWAYS undone: 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text, p_from text default null, p_to text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_sql text;
begin
  v_sql := case when p_tag is null then pg_temp.mig_all() else pg_temp.mig(p_tag) end;
  if p_from is not null then v_sql := replace(v_sql, p_from, p_to); end if;
  begin
    if p_prep is not null then execute p_prep; end if;
    execute v_sql;
    raise exception using errcode = 'XXF68', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXF68' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;
-- The first two fields of a try_block answer: '<sqlstate>:<hint>'.
create function pg_temp.tag(p_res text) returns text language sql immutable as $$
  select case when p_res = 'ok' then 'ok' else split_part(p_res, ':', 1) || ':' || split_part(p_res, ':', 2) end
$$;
-- The state before the migration, as SQL for p_prep (a test may drop; the
-- migration never does).
create function pg_temp.pre_state() returns text language sql as $$
  select 'drop trigger trg_aa_factor_confirm_permission on auth.mfa_factors;'
      || 'drop function public.tg_factor_confirm_permission();'
$$;
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_sql;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted and c.relkind in ('r', 'p')
       and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XXF68', message = 'undo';
  exception when sqlstate 'XXF68' then
    null;
  end;
  return v;
end $$;

\set u1 '\'63800000-0000-0000-0000-0000000000a1\''
\set u2 '\'63800000-0000-0000-0000-0000000000a2\''
\set u3 '\'63800000-0000-0000-0000-0000000000a3\''
\set u4 '\'63800000-0000-0000-0000-0000000000a4\''
\set u5 '\'63800000-0000-0000-0000-0000000000a5\''
\set f1 '\'63800000-0000-0000-0000-0000000000f1\''
\set f2 '\'63800000-0000-0000-0000-0000000000f2\''
\set f3 '\'63800000-0000-0000-0000-0000000000f3\''
\set f4 '\'63800000-0000-0000-0000-0000000000f4\''
\set f5 '\'63800000-0000-0000-0000-0000000000f5\''
\set f6 '\'63800000-0000-0000-0000-0000000000f6\''

-- ══ Fixtures (by the test's role) ═════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data, encrypted_password) values
  (:u1, 's138-u1@s138.test', '{}'::jsonb, 'S138-value-one'),
  (:u2, 's138-u2@s138.test', '{}'::jsonb, 'S138-value-two'),
  (:u3, 's138-u3@s138.test', '{}'::jsonb, 'S138-value-three'),
  (:u4, 's138-u4@s138.test', '{}'::jsonb, 'S138-value-four'),
  (:u5, 's138-u5@s138.test', '{}'::jsonb, 'S138-value-five');
-- Enrolment is not gated: every factor starts unverified, one starts verified.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values
  (:f1, :u1, 's138 one',   'totp', 'unverified', 'S138-secret-one',   now(), now()),
  (:f2, :u1, 's138 two',   'totp', 'unverified', 'S138-secret-two',   now(), now()),
  (:f3, :u2, 's138 three', 'totp', 'unverified', 'S138-secret-three', now(), now()),
  (:f4, :u3, 's138 four',  'totp', 'unverified', 'S138-secret-four',  now(), now()),
  (:f5, :u4, 's138 five',  'totp', 'verified',   'S138-secret-five',  now(), now()),
  (:f6, :u5, 's138 six',   'totp', 'unverified', 'S138-secret-six',   now(), now());
-- The permissions: a live one for factor 1 of account 1; a live one that names
-- factor 4 and the wrong account (account 1; factor 4 is account 3's); an
-- ended one for factor 3 of account 2.
insert into public.factor_confirm_permissions (factor_id, user_id, created_at, expires_at) values
  (:f1, :u1, now(), now() + interval '90 seconds'),
  (:f4, :u1, now(), now() + interval '90 seconds'),
  (:f3, :u2, now() - interval '10 minutes', now() - interval '6 minutes');

-- ══ G. The gate ═══════════════════════════════════════════════════════════
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified', updated_at = now(), last_challenged_at = now() where id = '63800000-0000-0000-0000-0000000000f1'$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f1') || '|' || pg_temp.perms('63800000-0000-0000-0000-0000000000f1')::text
           || '|' || pg_temp.n('auth\_factor.enrolled', '63800000-0000-0000-0000-0000000000a1')::text$p$),
  'verified|0|1',
  'G1: a factor with a live permission naming it and its account becomes verified (with other columns changed in the same statement, as the auth server writes it), the permission is spent, and one enrolled audit row is written');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f1'$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f1') || '|' || pg_temp.perms('63800000-0000-0000-0000-0000000000f1')::text
           || '|' || pg_temp.n('auth\_factor.enrolled', '63800000-0000-0000-0000-0000000000a1')::text$p$),
  'verified|0|1',
  'G2: the same in a statement that changes only the status');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified', updated_at = now(), last_challenged_at = now() where id = '63800000-0000-0000-0000-0000000000f6'$q$, $p$select 'passed'$p$),
  '42501:factor_confirm_permission:confirming a sign-in method needs the app''s permission',
  'G3: with no permission, the same statement is refused: 42501, hint factor_confirm_permission, no detail of any account');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f6'$q$, $p$select 'passed'$p$),
  '42501:factor_confirm_permission:confirming a sign-in method needs the app''s permission',
  'G4: with no permission, a statement that changes only the status is refused the same way');
select is(
  pg_temp.status_of('63800000-0000-0000-0000-0000000000f6') || '|' || pg_temp.n('auth\_factor.%', '63800000-0000-0000-0000-0000000000a5')::text,
  'unverified|0',
  'G5: a refused confirm leaves the factor unverified and writes no audit row');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f2'$q$, $p$select 'passed'$p$),
  '42501:factor_confirm_permission:confirming a sign-in method needs the app''s permission',
  'G6: a permission for another factor of the same account does not confirm this one');
select is(
  pg_temp.perms('63800000-0000-0000-0000-0000000000f1')::text || '|' || pg_temp.status_of('63800000-0000-0000-0000-0000000000f2'),
  '1|unverified',
  'G7: the refusal leaves that other factor''s permission in place');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f4'$q$, $p$select 'passed'$p$),
  '42501:factor_confirm_permission:confirming a sign-in method needs the app''s permission',
  'G8: a permission that names the factor but another account does not confirm it');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f3'$q$, $p$select 'passed'$p$),
  '42501:factor_confirm_permission:confirming a sign-in method needs the app''s permission',
  'G9: an ended permission does not confirm the factor');
select is(
  pg_temp.perms('63800000-0000-0000-0000-0000000000f3')::text || '|' || pg_temp.perms('63800000-0000-0000-0000-0000000000f4')::text,
  '1|1',
  'G10: the gate never trusts an ended row and does not clean it: both rows are still there');
select is(
  pg_temp.res($q$do $d$ begin
        update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f1';
        begin
          update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f2';
        exception when sqlstate '42501' then null;
        end;
      end $d$$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f1') || '|' || pg_temp.status_of('63800000-0000-0000-0000-0000000000f2')$p$),
  'verified|unverified',
  'G11: two factors of one account and one permission: only the factor it names is confirmed, the account''s other factor is refused');
select is(
  pg_temp.res($q$do $d$ declare v text; begin
        update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f1';
        update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f1';
        update auth.mfa_factors set status = 'unverified' where id = '63800000-0000-0000-0000-0000000000f1';
        begin
          update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f1';
          v := 'passed';
        exception when sqlstate '42501' then v := 'refused';
        end;
        perform set_config('f68.again', v, true);
      end $d$$q$,
    $p$select current_setting('f68.again') || '|' || pg_temp.status_of('63800000-0000-0000-0000-0000000000f1') || '|' || pg_temp.perms('63800000-0000-0000-0000-0000000000f1')::text$p$),
  'refused|unverified|0',
  'G12: a permission is used once: a confirm that changes nothing (verified to verified) spends none, and a confirm after the status was set back needs a new one');
select is(
  pg_temp.res($q$do $d$ begin
        insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values
          ('63800000-0000-0000-0000-0000000000f7', '63800000-0000-0000-0000-0000000000a4', 's138 seven', 'totp', 'unverified', 'S138-secret-seven', now(), now()),
          ('63800000-0000-0000-0000-0000000000f8', '63800000-0000-0000-0000-0000000000a4', 's138 eight', 'totp', 'verified',   'S138-secret-eight', now(), now());
        update auth.mfa_factors set last_challenged_at = now(), friendly_name = 's138 seven b', updated_at = now()
         where id = '63800000-0000-0000-0000-0000000000f7';
        update auth.mfa_factors set friendly_name = 's138 five b', updated_at = now() where id = '63800000-0000-0000-0000-0000000000f5';
        update auth.mfa_factors set status = 'unverified' where id = '63800000-0000-0000-0000-0000000000f5';
        delete from auth.mfa_factors where id = '63800000-0000-0000-0000-0000000000f8';
        delete from auth.mfa_factors where id = '63800000-0000-0000-0000-0000000000f7';
      end $d$$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f5') || '|' || pg_temp.status_of('63800000-0000-0000-0000-0000000000f7') || '|' || pg_temp.status_of('63800000-0000-0000-0000-0000000000f8')
           || '|' || pg_temp.n('auth\_factor.unenrolled', '63800000-0000-0000-0000-0000000000a4')::text$p$),
  'unverified|gone|gone|2',
  'G13: not gated: an unverified or a verified factor inserted, another column changed, the status set to unverified, a verified or an unverified factor deleted; the removals still write their rows');
select is(
  pg_temp.res($q$delete from auth.mfa_factors where id = '63800000-0000-0000-0000-0000000000f5'$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f5') || '|' || pg_temp.n('auth\_factor.unenrolled', '63800000-0000-0000-0000-0000000000a4')::text$p$),
  'gone|1',
  'G14: an administrator''s removal of a verified factor needs no permission and still writes its row');

-- ══ P. Posture ════════════════════════════════════════════════════════════
select is(
  (select c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text || ':' || p.proname || ':'
          || substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) [A-Z]+ FUNCTION')
     from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
    where t.tgname = 'trg_aa_factor_confirm_permission' and not t.tgisinternal),
  'mfa_factors:trg_aa_factor_confirm_permission:19:O:tg_factor_confirm_permission:(((old.status)::text IS DISTINCT FROM (new.status)::text) AND ((new.status)::text = ''verified''::text))',
  'P1: one trigger on auth.mfa_factors, tgtype 19 (BEFORE, UPDATE, per row), enabled, calling the gate, firing only when the status changes to verified');
select is(
  (select pg_get_triggerdef(t.oid) like '%BEFORE UPDATE OF status ON auth.mfa_factors FOR EACH ROW WHEN %'
     from pg_trigger t where t.tgname = 'trg_aa_factor_confirm_permission' and not t.tgisinternal)::text
  || '|' || (select count(*)::text from pg_trigger t where t.tgrelid = 'auth.mfa_factors'::regclass and not t.tgisinternal and (t.tgtype & 2) = 2),
  'true|1',
  'P2: it is a BEFORE UPDATE OF status trigger, and the only BEFORE trigger on auth.mfa_factors (so it runs ahead of any other)');
select is(
  (select p.proname || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':'
          || pg_get_userbyid(p.proowner) || ':' || coalesce(array_to_string(p.proacl, ','), '') || ':' || p.prorettype::regtype::text || ':' || l.lanname
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.pronamespace = 'public'::regnamespace and p.proname = 'tg_factor_confirm_permission'),
  'tg_factor_confirm_permission:true:search_path="":postgres:postgres=X/postgres:trigger:plpgsql',
  'P3: the gate is a SECURITY DEFINER trigger function with an empty search_path, owned by postgres, EXECUTE held by the owner only');
select is(
  (select count(*)::int from pg_proc p, unnest(array['public', 'anon', 'authenticated', 'service_role', 'supabase_auth_admin']) r(name)
    where p.pronamespace = 'public'::regnamespace and p.proname = 'tg_factor_confirm_permission'
      and case when r.name = 'public' then exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')
               else has_function_privilege(r.name, p.oid, 'execute') end),
  0,
  'P4: PUBLIC, anon, authenticated, service_role and the auth server''s own role cannot execute the gate (it runs only as a trigger)');
select is(
  (select count(*)::int from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname = 'tg_factor_confirm_permission'
      and obj_description(p.oid, 'pg_proc') like '%permission%' and length(obj_description(p.oid, 'pg_proc')) > 40),
  1,
  'P5: the function carries a comment that says what it refuses');
select is(
  (select p.prosrc ~ 'errcode = ''42501'''  and p.prosrc ~ 'hint = ''factor_confirm_permission'''
          and p.prosrc !~ 'exception when'
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'tg_factor_confirm_permission')::text,
  'true',
  'P6: the gate refuses with 42501 and the hint, and catches nothing (it is meant to refuse)');
select is(
  (select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' ' order by c.relname, t.tgname)
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where c.oid in ('auth.users'::regclass, 'auth.mfa_factors'::regclass) and not t.tgisinternal),
  'mfa_factors:trg_aa_factor_confirm_permission:19:O mfa_factors:trg_zz_record_factor_added:5:O mfa_factors:trg_zz_record_factor_removed:9:O mfa_factors:trg_zz_record_factor_verified:17:O users:on_auth_user_before_delete:11:O users:on_auth_user_created:5:O users:on_auth_user_email_updated:17:O users:trg_zz_record_password_change:17:O',
  'P7: the two auth tables carry the three triggers auth.users already had, the four recorders, and this one, all enabled');

-- ══ Q. The recorded migration: preflight, post-check, lock prelude ═══════
select is(
  pg_temp.mig_count('$f_pre$')::text || '/' || pg_temp.mig_count('$f_lock$')::text || '/' || pg_temp.mig_count('$f_post$')::text
  || '/' || pg_temp.mig_count('set lock_timeout = ''900ms''')::text || '/' || (select count(*)::text from supabase_migrations.schema_migrations m, unnest(m.statements) st where m.name = 'factor_confirm_follows_permission' and st ~ E'(^|\\n)reset lock_timeout\\s*$'),
  '1/1/1/1/1',
  'Q1: the recorded migration holds one preflight, one lock prelude, one post-check, and sets and resets lock_timeout (900ms)');
select is(pg_temp.try_block('$f_pre$', null), 'ok', 'Q2: a second run of the preflight passes (the file already applied)');
select is(pg_temp.try_block('$f_pre$', pg_temp.pre_state()), 'ok', 'Q3: on the state before the migration the preflight passes');
select is(
  pg_temp.try_block('$f_pre$', $q$create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (false) execute function public.tg_factor_confirm_permission()$q$),
  'ok',
  'Q4: after the revert statement (the trigger made inert) the preflight passes, so the file re-arms it');
select is(
  pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state() || 'create function pg_temp.f68_x() returns trigger language plpgsql as $f$ begin return null; end $f$; create trigger f68_extra after insert on auth.mfa_factors for each row execute function pg_temp.f68_x()'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', 'create function pg_temp.f68_x() returns trigger language plpgsql as $f$ begin return null; end $f$; create trigger f68_extra after insert on auth.users for each row execute function pg_temp.f68_x()'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state(), 'users:on_auth_user_created:5:O', 'users:on_auth_user_created:5:D')),
  '55000:factor_confirm_preflight / 55000:factor_confirm_preflight / 55000:factor_confirm_preflight',
  'Q5: a trigger the census does not know on either auth table, or a census in another state than the live one, stops the preflight (55000, hint factor_confirm_preflight)');
select is(
  pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state() || 'drop table public.factor_confirm_permissions'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state() || 'create policy f68_p on public.factor_confirm_permissions for select using (true)'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state() || 'grant select on public.factor_confirm_permissions to authenticated'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state() || 'alter table public.factor_confirm_permissions disable row level security'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state() || 'alter table public.factor_confirm_permissions drop constraint factor_confirm_permissions_lifetime')),
  '55000:factor_confirm_preflight / 55000:factor_confirm_preflight / 55000:factor_confirm_preflight / 55000:factor_confirm_preflight / 55000:factor_confirm_preflight',
  'Q6: a missing permission table, one with a policy, a grant to authenticated, row level security off or no lifetime constraint each stop the preflight');
select is(
  pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state() || $q$create or replace function public.tg_record_factor_change() returns trigger language plpgsql security definer set search_path = '' as $f$ begin return null; end $f$$q$))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state() || 'alter function public.tg_record_password_change() set search_path = public'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state() || 'create or replace trigger trg_zz_record_factor_removed after delete on auth.mfa_factors for each row execute function public.tg_record_factor_change()')),
  '55000:factor_confirm_preflight / 55000:factor_confirm_preflight / 55000:factor_confirm_preflight',
  'Q7: a changed recorder body, a changed recorder setting, or a recording trigger without its condition each stop the preflight');
select is(
  pg_temp.tag(pg_temp.try_block('$f_pre$', pg_temp.pre_state(), $$has_table_privilege(current_user, 'auth.mfa_factors', 'TRIGGER')$$, $$has_table_privilege('anon', 'auth.mfa_factors', 'TRIGGER')$$))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', $q$create or replace function public.tg_factor_confirm_permission() returns trigger language plpgsql security definer set search_path = '' as $f$ begin return new; end $f$$q$))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_pre$', null, $$'verified'$$, $$'verified_x'$$)),
  '55000:factor_confirm_preflight / 55000:factor_confirm_preflight / 55000:factor_confirm_preflight',
  'Q8: a role without TRIGGER on auth.mfa_factors, a function of the new name whose body is not the gate, and a status type without the label verified each stop the preflight');
select is(
  pg_temp.tag(pg_temp.try_block('$f_pre$', null, $$e.enumlabel = 'verified'$$, $$e.enumlabel = 'verified_x'$$)),
  '55000:factor_confirm_preflight',
  'Q8b: a status type without the label verified stops the preflight (the one clause, cut out alone)');
select is(
  pg_temp.tag(pg_temp.try_block('$f_pre$', $q$insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63800000-0000-0000-0000-0000000000e9', '63800000-0000-0000-0000-0000000000a1', now() + interval '1 minute')$q$, 'v_rows > 10000', 'v_rows > 0')),
  '55000:factor_confirm_preflight',
  'Q8c: a permission table holding more rows than the limit stops the preflight (the limit lowered to 0 with one row in it)');
select is(pg_temp.try_block('$f_post$', null), 'ok', 'Q9: the post-check passes on the migrated state');
select is(
  pg_temp.tag(pg_temp.try_block('$f_post$', 'create function pg_temp.f68_x() returns trigger language plpgsql as $f$ begin return null; end $f$; create trigger f68_extra after insert on auth.mfa_factors for each row execute function pg_temp.f68_x()'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_post$', 'alter function public.tg_factor_confirm_permission() set search_path = public'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_post$', 'grant execute on function public.tg_factor_confirm_permission() to authenticated'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_post$', 'create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row execute function public.tg_factor_confirm_permission()'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_post$', 'create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (false) execute function public.tg_factor_confirm_permission()'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_post$', 'create or replace trigger trg_aa_factor_confirm_permission before update on auth.mfa_factors for each row when (old.status::text is distinct from new.status::text and new.status::text = ''verified'') execute function public.tg_factor_confirm_permission()'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_post$', $q$create or replace function public.tg_factor_confirm_permission() returns trigger language plpgsql security definer set search_path = '' as $f$ begin return new; end $f$$q$)),
  '55000:factor_confirm_postcheck / 55000:factor_confirm_postcheck / 55000:factor_confirm_postcheck / 55000:factor_confirm_postcheck / 55000:factor_confirm_postcheck / 55000:factor_confirm_postcheck / 55000:factor_confirm_postcheck',
  'Q10: a changed census, a changed function setting, an executable function, a trigger without its condition or made inert, a trigger without its column list, and a function that is not the gate each stop the post-check (55000, hint factor_confirm_postcheck)');
select is(
  pg_temp.tag(pg_temp.try_block('$f_post$', 'alter function public.tg_record_factor_change() set search_path = public'))
  || ' / ' || pg_temp.tag(pg_temp.try_block('$f_post$', 'create or replace trigger trg_zz_record_factor_verified after update of status on auth.mfa_factors for each row execute function public.tg_record_factor_change()')),
  '55000:factor_confirm_postcheck / 55000:factor_confirm_postcheck',
  'Q11: a changed recorder setting or a recording trigger without its condition stop the post-check');
select is(pg_temp.try_block(null, null), 'ok', 'Q12: the whole file run a second time stops nowhere');
select is(pg_temp.try_block(null, pg_temp.pre_state()), 'ok', 'Q13: the whole file on the state before it applies and passes its post-check');
select is(
  pg_temp.try_block(null, $q$create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (false) execute function public.tg_factor_confirm_permission()$q$),
  'ok',
  'Q14: the whole file on an inert trigger re-arms it and passes its post-check');
select is(
  pg_temp.locks_after(pg_temp.mig('$f_lock$')),
  'auth.mfa_factors=ShareRowExclusiveLock',
  'Q15: the lock prelude takes auth.mfa_factors SHARE ROW EXCLUSIVE and no other table lock of that strength');

-- ══ R. The revert statement and the re-arm ═══════════════════════════════
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f4'$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f4') || '|' || pg_temp.perms('63800000-0000-0000-0000-0000000000f4')::text$p$,
    $q$create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (false) execute function public.tg_factor_confirm_permission()$q$),
  'verified|1',
  'R1: after the revert statement (WHEN false) a confirm with no permission passes, and takes no permission with it');
select is(
  pg_temp.res($q$select 1$q$,
    $p$select string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' ') from pg_trigger t where t.tgname = 'trg_aa_factor_confirm_permission' and not t.tgisinternal$p$,
    $q$create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (false) execute function public.tg_factor_confirm_permission()$q$),
  'trg_aa_factor_confirm_permission:19:O',
  'R2: the reverted trigger stays in the census (same name, type and state); a trigger is never dropped');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f4'$q$, $p$select 'passed'$p$,
    $q$create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (false) execute function public.tg_factor_confirm_permission();
       create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (old.status::text is distinct from new.status::text and new.status::text = 'verified') execute function public.tg_factor_confirm_permission()$q$),
  '42501:factor_confirm_permission:confirming a sign-in method needs the app''s permission',
  'R4: re-armed with the real condition (the one the migration states), the same confirm is refused again');
select is(
  pg_temp.try_block('$f_post$', 'create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (false) execute function public.tg_factor_confirm_permission();'
      || ' create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (old.status::text is distinct from new.status::text and new.status::text = ''verified'') execute function public.tg_factor_confirm_permission()'),
  'ok',
  'R5: the trigger written the way the migration writes it, after a revert, passes the post-check');

-- ══ M. Mutation controls ══════════════════════════════════════════════════
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f3'$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f3')$p$,
    $q$do $d$ begin execute replace(pg_get_functiondef('public.tg_factor_confirm_permission()'::regprocedure), 'and p.expires_at > now()', ''); end $d$$q$),
  'verified',
  'M1: with the end-time condition cut from the gate, an ended permission confirms the factor (G9 shows it refused with the condition)');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f4'$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f4')$p$,
    $q$do $d$ begin execute replace(pg_get_functiondef('public.tg_factor_confirm_permission()'::regprocedure), 'and p.user_id = new.user_id', ''); end $d$$q$),
  'verified',
  'M2: with the account condition cut from the gate, a permission that names another account confirms the factor (G8 shows it refused with the condition)');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f2'$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f2')$p$,
    $q$do $d$ begin execute replace(pg_get_functiondef('public.tg_factor_confirm_permission()'::regprocedure), 'p.factor_id = new.id', 'p.user_id = new.user_id'); end $d$$q$),
  'verified',
  'M3: with the permission keyed to the account instead of the factor, another factor of the account confirms with it (G6 shows it refused with the factor condition)');
select is(
  pg_temp.res($q$update auth.mfa_factors set friendly_name = 's138 other', updated_at = now() where id = '63800000-0000-0000-0000-0000000000f6'$q$,
    $p$select 'passed'$p$,
    $q$create or replace trigger trg_aa_factor_confirm_permission before update on auth.mfa_factors for each row execute function public.tg_factor_confirm_permission()$q$),
  '42501:factor_confirm_permission:confirming a sign-in method needs the app''s permission',
  'M4: with the column list and the condition cut from the trigger, a change of the name is refused too (G13 shows none refused with them)');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'unverified' where id = '63800000-0000-0000-0000-0000000000f5'$q$,
    $p$select 'passed'$p$,
    $q$create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (old.status::text is distinct from new.status::text) execute function public.tg_factor_confirm_permission()$q$),
  '42501:factor_confirm_permission:confirming a sign-in method needs the app''s permission',
  'M5: with the verified condition cut from the trigger, setting a factor back to unverified is refused too (G13 shows it passes with the condition)');
select is(
  pg_temp.res($q$update auth.mfa_factors set status = 'verified' where id = '63800000-0000-0000-0000-0000000000f6'$q$,
    $p$select pg_temp.status_of('63800000-0000-0000-0000-0000000000f6')$p$,
    $q$do $d$ begin execute replace(pg_get_functiondef('public.tg_factor_confirm_permission()'::regprocedure), 'if v_n = 0 then', 'if false then'); end $d$$q$),
  'verified',
  'M6: with the refusal cut from the gate (it only deletes), an unpermitted confirm passes (G4 shows it refused)');

select * from finish();
rollback;
