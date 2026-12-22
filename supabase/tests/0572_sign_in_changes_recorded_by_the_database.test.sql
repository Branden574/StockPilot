-- supabase/tests/0572_sign_in_changes_recorded_by_the_database.test.sql
-- pgTAP proof for the migration that records, in audit_logs and in the
-- transaction of the change, every change of an account's stored password
-- value and every verified authenticator added to or removed from an account,
-- whichever client made it (docket S92). Every line states what the database
-- does with the migration applied. Made-up data only; namespace 92000000;
-- begin/rollback.
--
-- P.  Password: one row per change of the stored value; none for another
--     column, an unchanged value or a new account; the row holds no part of
--     either value; its organization follows the account's audit rule.
-- F.  Authenticators: a factor that becomes verified, a factor inserted
--     verified, a verified factor deleted or leaving verified, one row each;
--     a factor that was never verified writes nothing; no secret in a row; a
--     factor removed with its account writes nothing.
-- X.  The auth server's write is never failed by the recorder: a failing
--     audit write or a failing helper leaves the change in place, for each
--     recorder.
-- W.  The web's own rows: stored as sent, the fold trigger untouched.
-- G.  Posture: functions, grants, triggers, comments.
-- Q.  The migration's preflight, post-check and lock prelude, replayed.
-- M.  Mutation controls: each guard cut inside an undone block lets through
--     what it guards.

begin;

select plan(63);
-- Re-pinned by db/factor-confirm-follows-permission: the state before the migration also lacks the new gate trigger, and a factor moved to verified needs a permission row first.
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.audit_logs'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA '\'92000000-0000-0000-0000-00000000000a\''
\set orgB '\'92000000-0000-0000-0000-00000000000b\''
\set u1 '\'92000000-0000-0000-0000-0000000000a1\''
\set u2 '\'92000000-0000-0000-0000-0000000000a2\''
\set u3 '\'92000000-0000-0000-0000-0000000000a3\''
\set u4 '\'92000000-0000-0000-0000-0000000000a4\''
\set u5 '\'92000000-0000-0000-0000-0000000000a5\''
\set u6 '\'92000000-0000-0000-0000-0000000000a6\''

-- ══ Fixtures (by the superuser) ═══════════════════════════════════════════
insert into public.organizations (id, name, slug) values
  (:orgA, 'S92 Org A', 's92-org-a'),
  (:orgB, 'S92 Org B', 's92-org-b');
insert into auth.users (id, email, raw_user_meta_data, encrypted_password) values
  (:u1, 's92-u1@s92.test', '{}'::jsonb, 'S92-old-value-one'),
  (:u2, 's92-u2@s92.test', '{}'::jsonb, 'S92-old-value-two'),
  (:u3, 's92-u3@s92.test', '{}'::jsonb, 'S92-old-value-three'),
  (:u4, 's92-u4@s92.test', '{}'::jsonb, 'S92-old-value-four'),
  (:u5, 's92-u5@s92.test', '{}'::jsonb, 'S92-old-value-five'),
  (:u6, 's92-u6@s92.test', '{}'::jsonb, 'S92-old-value-six');
insert into public.organization_members (id, organization_id, user_id, role, accepted_at, created_at) values
  ('92000000-0000-0000-0000-000000000101', :orgA, :u1, 'staff', now(), now() - interval '2 days'),
  ('92000000-0000-0000-0000-000000000102', :orgB, :u1, 'staff', now(), now() - interval '1 day'),
  ('92000000-0000-0000-0000-000000000103', :orgA, :u2, 'staff', now(), now()),
  ('92000000-0000-0000-0000-000000000105', :orgA, :u5, 'staff', now(), now()),
  ('92000000-0000-0000-0000-000000000106', :orgA, :u6, 'staff', now(), now());
insert into public.organization_members (id, organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  ('92000000-0000-0000-0000-000000000104', :orgA, :u4, 'staff', now(), now() + interval '1 day');
update public.user_profiles set default_organization_id = :orgB where id = :u1;

-- ══ Helpers ═══════════════════════════════════════════════════════════════
-- The database's rows for these accounts, one line each:
-- '<user>|<organization>|<event>|<entity>|<made_as>|<factor type>'.
create function pg_temp.rows(p_like text, p_user uuid default null) returns text language sql stable as $$
  select coalesce(string_agg(x, E'\n' order by x collate "C"), 'none') from (
    select coalesce(a.user_id::text, '-') || '|' || coalesce(a.organization_id::text, '-') || '|' || a.event
           || '|' || coalesce(a.metadata ->> 'entity_id', '-') || '|' || coalesce(a.metadata ->> 'made_as', '-')
           || '|' || coalesce(a.metadata ->> 'factor_type', '-')
      from public.audit_logs a
     where a.metadata ->> 'source' = 'database' and a.event like p_like
       and (a.metadata ->> 'entity_id') like '92000000-%'
       and (p_user is null or a.metadata ->> 'entity_id' = p_user::text)) t(x)
$$;
create function pg_temp.n(p_like text, p_user uuid default null) returns bigint language sql stable as $$
  select count(*) from public.audit_logs a
   where a.metadata ->> 'source' = 'database' and a.event like p_like
     and (a.metadata ->> 'entity_id') like '92000000-%'
     and (p_user is null or a.metadata ->> 'entity_id' = p_user::text)
$$;
-- ALWAYS undone: run p_prep then p_sql as the test's own role, then the probe;
-- the probe's text, or '<sqlstate>|<message>'.
create function pg_temp.run(p_sql text, p_probe text, p_prep text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_probe text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    execute p_sql;
    execute p_probe into v_probe;
    raise exception using errcode = 'XXS92', message = coalesce(v_probe, 'null');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XXS92' then return v_msg; end if;
  return v_state || '|' || v_msg;
end $$;

-- The statements the CLI recorded for the migration, by its name.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'sign_in_changes_recorded_by_the_database' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'sign_in_changes_recorded_by_the_database' and position(p_tag in st) > 0
$$;
-- A recorded block (optionally text-replaced) run again after p_prep, ALWAYS
-- undone: 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text, p_from text default null, p_to text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_sql text;
begin
  v_sql := pg_temp.mig(p_tag);
  if p_from is not null then v_sql := replace(v_sql, p_from, p_to); end if;
  begin
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then execute p_prep; end if;
    execute v_sql;
    raise exception using errcode = 'XXS92', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXS92' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;
-- The state before the migration, as SQL for p_prep: the four recording
-- triggers and the two functions gone (a test may drop; the migration never
-- does).
create function pg_temp.pre_state() returns text language sql as $$
  select 'drop trigger trg_zz_record_password_change on auth.users;'
      || 'drop trigger trg_zz_record_factor_added on auth.mfa_factors;'
      || 'drop trigger trg_zz_record_factor_verified on auth.mfa_factors;'
      || 'drop trigger trg_zz_record_factor_removed on auth.mfa_factors;'
      || 'drop trigger trg_aa_factor_confirm_permission on auth.mfa_factors;'
      || 'drop function public.tg_record_password_change(); drop function public.tg_record_factor_change();'
$$;
create function pg_temp.others() returns text language sql stable as $$
  select coalesce(string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' ' order by c.relname, t.tgname), '')
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.oid in ('auth.users'::regclass, 'auth.mfa_factors'::regclass) and not t.tgisinternal
     and t.tgname not in ('trg_zz_record_password_change', 'trg_zz_record_factor_added',
                          'trg_zz_record_factor_verified', 'trg_zz_record_factor_removed', 'trg_aa_factor_confirm_permission')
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
    raise exception using errcode = 'XXS92', message = 'undo';
  exception when sqlstate 'XXS92' then
    null;
  end;
  return v;
end $$;

select is(pg_temp.n('auth\_%'), 0::bigint, 'P0: the fixture (accounts with a stored password value, memberships) leaves no row of these recorders');

-- ══ P. Password ═══════════════════════════════════════════════════════════
update auth.users set encrypted_password = 'S92-new-value-two' where id = :u2;
select is(
  pg_temp.rows('auth\_user.%', :u2),
  '92000000-0000-0000-0000-0000000000a2|92000000-0000-0000-0000-00000000000a|auth_user.password.changed|92000000-0000-0000-0000-0000000000a2|direct|-',
  'P1: a changed stored password leaves one row: the account, its organization, the event, the account as entity, made_as direct (not the auth server)');
select is(
  (select count(*)::int from public.audit_logs a
    where a.event = 'auth_user.password.changed' and a.metadata ->> 'entity_id' = :u2
      and a.metadata ->> 'source' = 'database' and a.metadata ->> 'target_user_id' = :u2
      and (a.metadata -> 'before') = 'null'::jsonb and (a.metadata -> 'after') = 'null'::jsonb
      and (a.metadata -> 'reason') = 'null'::jsonb and (a.metadata -> 'aal') = 'null'::jsonb
      and a.created_at = transaction_timestamp()),
  1,
  'P2: the row''s keys: source database, target_user_id, before, after, reason and aal null, time = the transaction''s time');
select is(
  (select count(*)::int from public.audit_logs a
    where a.event like 'auth\_%' and (a.metadata::text like '%S92-%' or coalesce(a.user_agent, '') <> '' or a.ip is not null)),
  0,
  'P3: no row holds any part of the old or the new value, an address or a browser');
update auth.users set encrypted_password = 'S92-new-value-two' where id = :u2;
update auth.users set raw_user_meta_data = '{"a":1}'::jsonb, email = 's92-u2b@s92.test', last_sign_in_at = now() where id = :u2;
update auth.users set encrypted_password = encrypted_password where id = :u2;
select is(pg_temp.n('auth\_user.%', :u2), 1::bigint,
  'P4: saving the same value, or changing other columns, writes nothing more');
update auth.users set encrypted_password = 'S92-new-value-two-b', email = 's92-u2c@s92.test' where id = :u2;
select is(pg_temp.n('auth\_user.%', :u2), 2::bigint, 'P5: a second change of the value is a second row');
select is(pg_temp.n('auth\_user.%', :u6), 0::bigint, 'P6: an account whose value did not change has no row');
insert into auth.users (id, email, raw_user_meta_data, encrypted_password) values
  ('92000000-0000-0000-0000-0000000000a9', 's92-u9@s92.test', '{}'::jsonb, 'S92-old-value-nine');
select is(pg_temp.n('auth\_user.%', '92000000-0000-0000-0000-0000000000a9'), 0::bigint, 'P7: a new account with a password is not a change: no row');
update auth.users set encrypted_password = 'S92-new-value-one' where id = :u1;
update auth.users set encrypted_password = 'S92-new-value-three' where id = :u3;
update auth.users set encrypted_password = 'S92-new-value-four' where id = :u4;
select is(pg_temp.rows('auth\_user.%', :u1),
  '92000000-0000-0000-0000-0000000000a1|92000000-0000-0000-0000-00000000000b|auth_user.password.changed|92000000-0000-0000-0000-0000000000a1|direct|-',
  'P8: the organization is the account''s default organization when it is a membership');
select is(pg_temp.rows('auth\_user.%', :u3),
  '92000000-0000-0000-0000-0000000000a3|-|auth_user.password.changed|92000000-0000-0000-0000-0000000000a3|direct|-',
  'P9: an account with no membership has a row with no organization');
select is(pg_temp.rows('auth\_user.%', :u4),
  '92000000-0000-0000-0000-0000000000a4|-|auth_user.password.changed|92000000-0000-0000-0000-0000000000a4|direct|-',
  'P10: an Act-as seat''s organization is never used');
update public.user_profiles set default_organization_id = null where id = :u1;
update auth.users set encrypted_password = 'S92-new-value-one-b' where id = :u1;
select is(
  (select count(*)::int from public.audit_logs a where a.event = 'auth_user.password.changed' and a.metadata ->> 'entity_id' = :u1
     and a.organization_id = '92000000-0000-0000-0000-00000000000a'),
  1,
  'P11: with no default organization the row is under the oldest accepted membership (organization A)');

-- ══ F. Authenticators ═════════════════════════════════════════════════════
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values
  ('92000000-0000-0000-0000-0000000000f1', :u5, 's92 one', 'totp', 'unverified', 'S92-secret-one', now(), now());
select is(pg_temp.n('auth\_factor.%', :u5), 0::bigint, 'F1: a factor inserted unverified (a started set-up) writes nothing');
update auth.mfa_factors set friendly_name = 's92 one b', updated_at = now() where id = '92000000-0000-0000-0000-0000000000f1';
select is(pg_temp.n('auth\_factor.%', :u5), 0::bigint, 'F2: another column of an unverified factor writes nothing');
insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('92000000-0000-0000-0000-0000000000f1', :u5, now() + interval '1 minute');
update auth.mfa_factors set status = 'verified' where id = '92000000-0000-0000-0000-0000000000f1';
select is(pg_temp.rows('auth\_factor.%', :u5),
  '92000000-0000-0000-0000-0000000000a5|92000000-0000-0000-0000-00000000000a|auth_factor.enrolled|92000000-0000-0000-0000-0000000000a5|direct|totp',
  'F3: a factor that becomes verified leaves one row: the account, its organization, the event, the type');
select is(
  (select count(*)::int from public.audit_logs a where a.event = 'auth_factor.enrolled' and a.metadata ->> 'entity_id' = :u5
     and a.metadata ->> 'factor_id' = '92000000-0000-0000-0000-0000000000f1' and a.metadata ->> 'source' = 'database'
     and a.metadata ->> 'target_user_id' = :u5 and (a.metadata -> 'before') = 'null'::jsonb and (a.metadata -> 'after') = 'null'::jsonb
     and a.created_at = transaction_timestamp()),
  1,
  'F4: the row names the factor, source database, before and after null, the transaction''s time');
update auth.mfa_factors set friendly_name = 's92 one c', updated_at = now() where id = '92000000-0000-0000-0000-0000000000f1';
update auth.mfa_factors set status = 'verified' where id = '92000000-0000-0000-0000-0000000000f1';
select is(pg_temp.n('auth\_factor.%', :u5), 1::bigint, 'F5: a verified factor saved again, or set to verified again, writes nothing more');
select is(
  (select count(*)::int from public.audit_logs a where a.event like 'auth\_factor.%' and (a.metadata::text like '%S92-secret%' or a.metadata ? 'secret'
          or a.metadata::text like '%s92 one%')),
  0,
  'F6: no factor row holds the factor''s secret, its name or any credential');
delete from auth.mfa_factors where id = '92000000-0000-0000-0000-0000000000f1';
select is(pg_temp.rows('auth\_factor.unenrolled', :u5),
  '92000000-0000-0000-0000-0000000000a5|92000000-0000-0000-0000-00000000000a|auth_factor.unenrolled|92000000-0000-0000-0000-0000000000a5|direct|totp',
  'F7: a verified factor that is deleted leaves one row');
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values
  ('92000000-0000-0000-0000-0000000000f2', :u5, 's92 two', 'totp', 'unverified', 'S92-secret-two', now(), now());
delete from auth.mfa_factors where id = '92000000-0000-0000-0000-0000000000f2';
select is(pg_temp.n('auth\_factor.unenrolled', :u5), 1::bigint, 'F8: an unverified factor that is deleted writes nothing');
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values
  ('92000000-0000-0000-0000-0000000000f3', :u5, 's92 three', 'totp', 'verified', 'S92-secret-three', now(), now());
select is(pg_temp.n('auth\_factor.enrolled', :u5), 2::bigint, 'F9: a factor inserted already verified leaves an enrolled row');
update auth.mfa_factors set status = 'unverified' where id = '92000000-0000-0000-0000-0000000000f3';
select is(pg_temp.n('auth\_factor.unenrolled', :u5), 2::bigint, 'F10: a verified factor whose status leaves verified leaves an unenrolled row');
select is(pg_temp.n('auth\_user.%', :u5), 0::bigint, 'F11: factor changes write no password row');
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values
  ('92000000-0000-0000-0000-0000000000f4', :u6, 's92 four', 'totp', 'verified', 'S92-secret-four', now(), now());
select is(pg_temp.n('auth\_factor.enrolled', :u6), 1::bigint, 'F12: the account of a factor is the one it belongs to (a second account has its own row)');
delete from public.audit_logs where event like 'auth\_factor.%' and metadata ->> 'entity_id' = :u6;
delete from auth.users where id = :u6;
select is(pg_temp.n('auth\_factor.%', :u6), 0::bigint, 'F13: a verified factor removed with its account writes nothing, and the removal is not blocked');
select is((select count(*)::int from auth.mfa_factors where user_id = :u6), 0, 'F14: the account''s factor went with it');

-- ══ X. The auth server's write is never failed ════════════════════════════
select is(
  pg_temp.run($q$update auth.users set encrypted_password = 'S92-x-1' where id = '92000000-0000-0000-0000-0000000000a2'$q$,
    $p$select (select encrypted_password from auth.users where id = '92000000-0000-0000-0000-0000000000a2') || ':' || pg_temp.n('auth\_user.%', '92000000-0000-0000-0000-0000000000a2')::text$p$,
    $q$alter table public.audit_logs add constraint s92_x check (event not like 'auth\_%') not valid$q$),
  'S92-x-1:2',
  'X1: with the audit write failing (a check on audit_logs), a password change still lands and no new row is written');
select is(
  pg_temp.run($q$insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values ('92000000-0000-0000-0000-0000000000f5', '92000000-0000-0000-0000-0000000000a2', 's92 five', 'totp', 'unverified', 'S92-secret-five', now(), now());
                 insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('92000000-0000-0000-0000-0000000000f5', '92000000-0000-0000-0000-0000000000a2', now() + interval '1 minute');
                 update auth.mfa_factors set status = 'verified' where id = '92000000-0000-0000-0000-0000000000f5'$q$,
    $p$select (select status::text from auth.mfa_factors where id = '92000000-0000-0000-0000-0000000000f5') || ':' || pg_temp.n('auth\_factor.%', '92000000-0000-0000-0000-0000000000a2')::text$p$,
    $q$alter table public.audit_logs add constraint s92_x check (event not like 'auth\_%') not valid$q$),
  'verified:0',
  'X2: with the audit write failing, a factor becoming verified still lands and no row is written');
select is(
  pg_temp.run($q$delete from auth.mfa_factors where id = '92000000-0000-0000-0000-0000000000f3'$q$,
    $p$select (select count(*)::text from auth.mfa_factors where id = '92000000-0000-0000-0000-0000000000f3')$p$,
    $q$insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('92000000-0000-0000-0000-0000000000f3', '92000000-0000-0000-0000-0000000000a5', now() + interval '1 minute');
       update auth.mfa_factors set status = 'verified' where id = '92000000-0000-0000-0000-0000000000f3';
       alter table public.audit_logs add constraint s92_x check (event not like 'auth\_%') not valid$q$),
  '0',
  'X3: with the audit write failing, deleting a verified factor still works');
select is(
  pg_temp.run($q$update auth.users set encrypted_password = 'S92-x-2' where id = '92000000-0000-0000-0000-0000000000a2'$q$,
    $p$select (select encrypted_password from auth.users where id = '92000000-0000-0000-0000-0000000000a2')$p$,
    $q$create or replace function public._account_audit_organization(p_user uuid) returns uuid language plpgsql security definer set search_path = '' as $f$ begin raise exception 'broken' using errcode = 'XX000'; end $f$$q$),
  'S92-x-2',
  'X4: with the organization helper failing, a password change still lands');
select is(
  pg_temp.run($q$update auth.mfa_factors set status = 'verified' where id = '92000000-0000-0000-0000-0000000000f3'$q$,
    $p$select (select status::text from auth.mfa_factors where id = '92000000-0000-0000-0000-0000000000f3')$p$,
    $q$insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('92000000-0000-0000-0000-0000000000f3', '92000000-0000-0000-0000-0000000000a5', now() + interval '1 minute');
       update auth.mfa_factors set status = 'unverified' where id = '92000000-0000-0000-0000-0000000000f3';
       create or replace function public._account_audit_organization(p_user uuid) returns uuid language plpgsql security definer set search_path = '' as $f$ begin raise exception 'broken' using errcode = 'XX000'; end $f$$q$),
  'verified',
  'X5: with the organization helper failing, a factor becoming verified still lands');
select is(
  (select count(*)::int from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in ('tg_record_password_change', 'tg_record_factor_change')
      and p.prosrc like '%exception when others then%raise log ''account_audit_recorder_lost event=% sqlstate=%''%'),
  2,
  'X6: both recorders catch every error and log one line with the marker account_audit_recorder_lost, the event and the sqlstate');
select is(
  (select count(*)::int from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in ('tg_record_password_change', 'tg_record_factor_change')
      and p.prosrc ~* '(encrypted_password|secret|web_authn|friendly_name|phone|email)'),
  0,
  'X7: neither recorder names the password column, a secret, a credential, a factor name, a phone or an address');

-- ══ W. The web's own rows ═════════════════════════════════════════════════
select is(
  (select substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) [A-Z]+ FUNCTION')
     from pg_trigger t where t.tgrelid = 'public.audit_logs'::regclass and t.tgname = 'zz_fold_app_copy'),
  '(new.event = ANY (ARRAY[''user.role.changed''::text, ''organization.mfa_policy.changed''::text, ''user.driver.marked''::text, ''user.driver.unmarked''::text]))',
  'W1: the fold trigger of audit_logs is as before: the web''s password and authenticator rows are not folded');
select is(
  (select count(*)::int from public.audit_logs where event in ('auth_user.password.changed', 'auth_factor.enrolled', 'auth_factor.unenrolled')
     and event in ('user.password.changed', 'user.password.reset_completed', 'mfa.enrolled', 'mfa.unenrolled')),
  0,
  'W2: the database''s event names are not the web''s');
select is(
  pg_temp.run($q$set local role service_role;
     insert into public.audit_logs (organization_id, user_id, event, metadata) values ('92000000-0000-0000-0000-00000000000a', '92000000-0000-0000-0000-0000000000a2', 'user.password.changed', jsonb_build_object('entity_type', 'user', 'entity_id', '92000000-0000-0000-0000-0000000000a2'));
     insert into public.audit_logs (organization_id, user_id, event, metadata) values ('92000000-0000-0000-0000-00000000000a', '92000000-0000-0000-0000-0000000000a2', 'mfa.enrolled', jsonb_build_object('entity_type', 'user', 'entity_id', '92000000-0000-0000-0000-0000000000a2', 'factorId', 'x'));
     reset role$q$,
    $p$select count(*)::text from public.audit_logs where event in ('user.password.changed', 'mfa.enrolled') and metadata ->> 'entity_id' = '92000000-0000-0000-0000-0000000000a2'$p$),
  '2',
  'W3: the web''s own rows for the same changes are stored as sent, beside the database''s');

-- ══ G. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(p.proname || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':'
                     || pg_get_userbyid(p.proowner) || ':' || coalesce(array_to_string(p.proacl, ','), ''), ' | ' order by p.proname)
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('tg_record_password_change', 'tg_record_factor_change')),
  'tg_record_factor_change:true:search_path="":postgres:postgres=X/postgres | tg_record_password_change:true:search_path="":postgres:postgres=X/postgres',
  'G1: both recorders are SECURITY DEFINER with an empty search_path, owned by postgres, EXECUTE held by the owner only');
select is(
  (select count(*)::int from pg_proc p, unnest(array['public', 'anon', 'authenticated', 'service_role']) r(name)
    where p.pronamespace = 'public'::regnamespace and p.proname in ('tg_record_password_change', 'tg_record_factor_change')
      and case when r.name = 'public' then exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')
               else has_function_privilege(r.name, p.oid, 'execute') end),
  0,
  'G2: PUBLIC, anon, authenticated and service_role cannot execute either recorder');
select is(
  (select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' ' order by c.relname, t.tgname)
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname in ('trg_zz_record_password_change', 'trg_zz_record_factor_added', 'trg_zz_record_factor_verified', 'trg_zz_record_factor_removed') and not t.tgisinternal),
  'mfa_factors:trg_zz_record_factor_added:5:O mfa_factors:trg_zz_record_factor_removed:9:O mfa_factors:trg_zz_record_factor_verified:17:O users:trg_zz_record_password_change:17:O',
  'G3: the four triggers are AFTER, per row, enabled, on the two auth tables');
select is(
  pg_temp.others(),
  'users:on_auth_user_before_delete:11:O users:on_auth_user_created:5:O users:on_auth_user_email_updated:17:O',
  'G4: the three triggers auth.users already had are still there and enabled, and auth.mfa_factors has none but this file''s');
select is(
  (select count(*)::int from pg_proc p where p.proname in ('tg_record_password_change', 'tg_record_factor_change') and p.pronamespace = 'public'::regnamespace
     and obj_description(p.oid, 'pg_proc') like '%account_audit_recorder_lost%'),
  2,
  'G5: both recorders carry a comment that names the marker of a lost row');
select is(
  (select md5(p.prosrc) from pg_proc p where p.oid = 'public._account_audit_organization(uuid)'::regprocedure),
  '604b5976ebdcd54bc20a1a9fa42f0145',
  'G6: the audit organization helper is as 0550 made it (not restated here)');
select is(
  (select md5(p.prosrc) from pg_proc p where p.oid = 'public.tg_audit_logs_fold_app_copy()'::regprocedure),
  '40649a4104e742a7279becac17be93e0',
  'G7: the fold function is as 0467 made it (not restated here)');

select is(
  (select count(*)::int from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in ('tg_record_password_change', 'tg_record_factor_change')
      and p.prosrc like '%case when session_user = ''supabase_auth_admin'' then ''auth_server'' else ''direct'' end%'),
  2,
  'G8: both recorders name the auth server by the role it connects as (session_user), so made_as is auth_server for its writes and direct for any other (the database session of a test cannot take that role; the real auth server is driven in the build notes)');

-- ══ Q. The recorded migration: preflight, post-check, lock prelude ═══════
select is(
  pg_temp.mig_count('$s92_pre$')::text || '/' || pg_temp.mig_count('$s92_lock$')::text || '/' || pg_temp.mig_count('$s92_post$')::text,
  '1/1/1',
  'Q1: the recorded migration holds one preflight, one lock prelude and one post-check');
select is(left(pg_temp.try_block('$s92_pre$', null), 20), '55000:s92_preflight:', 'Q2: a second run of the preflight stops (55000, hint s92_preflight)');
select is(pg_temp.try_block('$s92_pre$', pg_temp.pre_state()), 'ok', 'Q3: on the state before the migration the preflight passes');
select is(
  left(pg_temp.try_block('$s92_pre$', pg_temp.pre_state(), $$has_table_privilege(current_user, 'auth.mfa_factors', 'TRIGGER')$$, $$has_table_privilege('anon', 'auth.mfa_factors', 'TRIGGER')$$), 20) || ' / '
  || left(pg_temp.try_block('$s92_pre$', pg_temp.pre_state(), $$has_table_privilege(current_user, 'auth.users', 'TRIGGER')$$, $$has_table_privilege('anon', 'auth.users', 'TRIGGER')$$), 20),
  '55000:s92_preflight: / 55000:s92_preflight:',
  'Q4: a role without TRIGGER on auth.mfa_factors, or on auth.users, stops the preflight');
select is(
  left(pg_temp.try_block('$s92_pre$', pg_temp.pre_state() || 'create function pg_temp.s92_x() returns trigger language plpgsql as $f$ begin return null; end $f$; create trigger s92_extra after insert on auth.mfa_factors for each row execute function pg_temp.s92_x()'), 20),
  '55000:s92_preflight:',
  'Q5: a trigger the census does not know on auth.mfa_factors stops the preflight');
select is(
  left(pg_temp.try_block('$s92_pre$', pg_temp.pre_state(), 'users:on_auth_user_created:5:O', 'users:on_auth_user_created:5:D'), 20),
  '55000:s92_preflight:',
  'Q6: a census that lists a trigger in another state than the live one stops the preflight');
select is(
  left(pg_temp.try_block('$s92_pre$', pg_temp.pre_state(), $$('auth.mfa_factors', 'factor_type')$$, $$('auth.mfa_factors', 'factor_type_x')$$), 20),
  '55000:s92_preflight:',
  'Q7: a missing column stops the preflight');
select is(
  left(pg_temp.try_block('$s92_pre$', pg_temp.pre_state() || $q$create or replace function public._account_audit_organization(p_user uuid) returns uuid language sql stable security definer set search_path = '' as $f$ select null::uuid $f$$q$), 20),
  '55000:s92_preflight:',
  'Q8: a helper that is not 0550''s stops the preflight');
select is(
  left(pg_temp.try_block('$s92_pre$', pg_temp.pre_state() || 'alter table public.audit_logs force row level security'), 20) || ' / '
  || left(pg_temp.try_block('$s92_pre$', pg_temp.pre_state() || 'create policy s92_ins on public.audit_logs for insert with check (true)'), 20),
  '55000:s92_preflight: / 55000:s92_preflight:',
  'Q9: an audit_logs that is forced or has an insert rule stops the preflight');
select is(
  pg_temp.try_block('$s92_post$', $q$select set_config('s92.census', 'mfa_factors:trg_aa_factor_confirm_permission:19:O ' || pg_temp.others(), true)$q$),
  'ok',
  'Q10: the post-check passes on the migrated state, given the census the preflight saw');
select is(
  left(pg_temp.try_block('$s92_post$', $q$select set_config('s92.census', 'x', true)$q$), 20) || ' / '
  || left(pg_temp.try_block('$s92_post$', $q$select set_config('s92.census', 'mfa_factors:trg_aa_factor_confirm_permission:19:O ' || pg_temp.others(), true)$q$, 'users:trg_zz_record_password_change:17:O', 'users:trg_zz_record_password_change:17:D'), 20) || ' / '
  || left(pg_temp.try_block('$s92_post$', $q$select set_config('s92.census', 'mfa_factors:trg_aa_factor_confirm_permission:19:O ' || pg_temp.others(), true); alter function public.tg_record_factor_change() set search_path = public$q$), 20) || ' / '
  || left(pg_temp.try_block('$s92_post$', $q$select set_config('s92.census', 'mfa_factors:trg_aa_factor_confirm_permission:19:O ' || pg_temp.others(), true); grant execute on function public.tg_record_password_change() to authenticated$q$), 20) || ' / '
  || left(pg_temp.try_block('$s92_post$', $q$select set_config('s92.census', 'mfa_factors:trg_aa_factor_confirm_permission:19:O ' || pg_temp.others(), true); create or replace trigger trg_zz_record_factor_removed after delete on auth.mfa_factors for each row execute function public.tg_record_factor_change()$q$), 20),
  '55000:s92_postcheck: / 55000:s92_postcheck: / 55000:s92_postcheck: / 55000:s92_postcheck: / 55000:s92_postcheck:',
  'Q11: a changed census, a recording trigger in another state, a changed function setting, an executable recorder and a trigger without its condition each stop the post-check');
select is(
  pg_temp.locks_after(pg_temp.mig('$s92_lock$')),
  'auth.mfa_factors=ShareRowExclusiveLock, auth.users=ShareRowExclusiveLock',
  'Q12: the lock prelude takes the two auth tables SHARE ROW EXCLUSIVE and no other table lock of that strength');

-- ══ M. Mutation controls ══════════════════════════════════════════════════
select is(
  pg_temp.run($q$update auth.users set email = 's92-u2m@s92.test' where id = '92000000-0000-0000-0000-0000000000a2'$q$,
    $p$select pg_temp.n('auth\_user.%', '92000000-0000-0000-0000-0000000000a2')::text$p$,
    $q$create or replace trigger trg_zz_record_password_change after update on auth.users for each row execute function public.tg_record_password_change()$q$),
  '3',
  'M1: with the column list and the condition cut from the password trigger, a change of another column writes a row (P4 shows none with them)');
select is(
  pg_temp.run($q$select 1$q$ || '',
    $p$select (select count(*)::text from public.audit_logs where event = 'auth_user.password.changed' and metadata ->> 'entity_id' = '92000000-0000-0000-0000-0000000000a2')$p$,
    $q$update auth.users set encrypted_password = 'S92-new-value-two-b' where id = '92000000-0000-0000-0000-0000000000a2'$q$),
  '2',
  'M2: with the condition in place, setting the value it already has writes nothing (the two earlier rows stay two)');
select is(
  pg_temp.run($q$update auth.users set encrypted_password = 'S92-m-3' where id = '92000000-0000-0000-0000-0000000000a2'$q$,
    $p$select encrypted_password from auth.users where id = '92000000-0000-0000-0000-0000000000a2'$p$,
    $q$do $d$ begin execute replace(pg_get_functiondef('public.tg_record_password_change()'::regprocedure), 'when others then', 'when no_data_found then'); end $d$;
       alter table public.audit_logs add constraint s92_x check (event not like 'auth\_%') not valid$q$),
  '23514|new row for relation "audit_logs" violates check constraint "s92_x"',
  'M3: with the catch cut from the password recorder, a failing audit write refuses the password change (X1 shows it landing with the catch)');
select is(
  pg_temp.run($q$update auth.mfa_factors set status = 'verified' where id = '92000000-0000-0000-0000-0000000000f5'$q$,
    $p$select status::text from auth.mfa_factors where id = '92000000-0000-0000-0000-0000000000f5'$p$,
    $q$insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values ('92000000-0000-0000-0000-0000000000f5', '92000000-0000-0000-0000-0000000000a2', 's92 five', 'totp', 'unverified', 'S92-secret-five', now(), now());
       insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('92000000-0000-0000-0000-0000000000f5', '92000000-0000-0000-0000-0000000000a2', now() + interval '1 minute');
       do $d$ begin execute replace(pg_get_functiondef('public.tg_record_factor_change()'::regprocedure), 'when others then', 'when no_data_found then'); end $d$;
       alter table public.audit_logs add constraint s92_x check (event not like 'auth\_%') not valid$q$),
  '23514|new row for relation "audit_logs" violates check constraint "s92_x"',
  'M4: with the catch cut from the factor recorder, a failing audit write refuses the factor change (X2 shows it landing with the catch)');
select is(
  pg_temp.run($q$insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values ('92000000-0000-0000-0000-0000000000f6', '92000000-0000-0000-0000-0000000000a2', 's92 six', 'totp', 'unverified', 'S92-secret-six', now(), now());
                 delete from auth.mfa_factors where id = '92000000-0000-0000-0000-0000000000f6'$q$,
    $p$select pg_temp.n('auth\_factor.unenrolled', '92000000-0000-0000-0000-0000000000a2')::text$p$,
    $q$create or replace trigger trg_zz_record_factor_removed after delete on auth.mfa_factors for each row execute function public.tg_record_factor_change()$q$),
  '1',
  'M5: with the verified condition cut from the removal trigger, an unverified factor''s deletion writes a row (F8 shows none with it)');
select is(
  pg_temp.run($q$insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values ('92000000-0000-0000-0000-0000000000f7', '92000000-0000-0000-0000-0000000000a2', 's92 seven', 'totp', 'unverified', 'S92-secret-seven', now(), now())$q$,
    $p$select pg_temp.n('auth\_factor.enrolled', '92000000-0000-0000-0000-0000000000a2')::text$p$,
    $q$create or replace trigger trg_zz_record_factor_added after insert on auth.mfa_factors for each row execute function public.tg_record_factor_change()$q$),
  '1',
  'M6: with the verified condition cut from the insert trigger, a factor inserted unverified writes an enrolled row (F1 shows none with it)');
select is(
  pg_temp.run($q$delete from auth.users where id = '92000000-0000-0000-0000-0000000000a5'$q$,
    $p$select pg_temp.n('auth\_factor.unenrolled', '92000000-0000-0000-0000-0000000000a5')::text$p$,
    $q$insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values ('92000000-0000-0000-0000-0000000000f8', '92000000-0000-0000-0000-0000000000a5', 's92 eight', 'totp', 'verified', 'S92-secret-eight', now(), now());
       do $d$ begin execute replace(pg_get_functiondef('public.tg_record_factor_change()'::regprocedure), 'if not exists (select 1 from auth.users u where u.id = v_user)', 'if false'); end $d$$q$),
  '3',
  'M7: with the account check cut from the factor recorder, a factor removed with its account is still recorded (the two earlier removals plus one; F13 shows none with the check)');

select * from finish();
rollback;
