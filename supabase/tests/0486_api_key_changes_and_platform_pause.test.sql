-- supabase/tests/0486_api_key_changes_and_platform_pause.test.sql
-- Proves migration 0486: who may change a stored API key, and how; and the
-- platform's pause of one key.
--
-- WHAT IS PINNED
--   1. The three pause columns (nullable, no default), their check, the
--      trigger trg_zzz_api_keys_change_rules (BEFORE INSERT OR UPDATE OR
--      DELETE for each row, enabled, after 0463's guard) and its function
--      (SECURITY INVOKER, search_path, owner, body md5, EXECUTE for nobody),
--      and the three platform functions (plpgsql, SECURITY DEFINER, not
--      STRICT, VOLATILE, search_path, lock_timeout, timezone, owned by the
--      table's owner, EXECUTE for service_role only, the second lock, INV-25
--      silent and loud). No other function writes the table.
--   2. The privileges on the table and each column, for anon, authenticated
--      and service_role, and that no other role holds any.
--   3. For each role, what the database does: signed out (anon); an admin of
--      the key's organization (the app's own create and revoke work, and
--      nothing else of a key can be written, a key cannot be deleted, a
--      revoked key stays revoked, a paused key stays paused, an upsert is
--      held the same way); a plain member and an admin of another
--      organization (row security: nothing); the same admin if the
--      privileges ever slipped (the trigger alone still holds every rule);
--      a role that is neither an API role nor the owner (the member rules);
--      the service role (the public API's read and last-used stamp, the
--      service role's revoke and expiry writes, and what it may not do); the
--      table's owner (foreign key actions: an organization's removal and an
--      account's removal).
--   4. The pause, the release and the timed release: every answer and every
--      refusal, what they write and what they leave alone, and the batch.
--
-- Every account, organization, key and hash is made up. Times are compared
-- in UTC. Statements made as a role run through pg_temp.attempt (always
-- undone) unless a test says the change is kept. Wrapped in begin/rollback:
-- nothing leaks. Run via `supabase test db` after `supabase db reset`.
begin;

select plan(67);

set local timezone = 'UTC';

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- Every grant on a function other than its owner's, as role:privilege.
create function pg_temp.grants_of(p regprocedure) returns text[] language sql as $$
  select coalesce(array_agg(case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end
                            || ':' || x.privilege_type
                            order by case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end, x.privilege_type),
                  '{}'::text[])
    from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
   where pr.oid = p and x.grantee <> pr.proowner;
$$;
-- The request's claims and role, as PostgREST sets them.
create function pg_temp.claim(p_as text, p_sub uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
  perform set_config('request.jwt.claim.role', p_as, true);
  perform set_config('request.jwt.claims',
    case when p_sub is null then json_build_object('role', p_as)::text
         else json_build_object('sub', p_sub, 'role', p_as)::text end, true);
  perform set_config('role', p_as, true);
end $$;
-- Back to the test's own role, with no claims.
create function pg_temp.unclaim() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'none', true);
end $$;
-- One statement as p_as with p_sub's claims, ALWAYS undone: 'ok:<rows>' and,
-- with p_check, ':' and what p_check reads afterwards (as the test's own
-- role, inside the undone subtransaction); else '<sqlstate>:<message>'.
create function pg_temp.attempt(p_as text, p_sub uuid, p_sql text, p_check text default null)
returns text language plpgsql as $$
declare v_state text; v_msg text; v_n bigint; v_seen text;
begin
  begin
    perform pg_temp.claim(p_as, p_sub);
    execute p_sql;
    get diagnostics v_n = row_count;
    perform set_config('role', 'none', true);
    if p_check is not null then
      execute p_check into v_seen;
    end if;
    raise exception using errcode = 'XX486', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX486' then
    return 'ok:' || v_n::text || coalesce(':' || v_seen, '');
  end if;
  return v_state || ':' || v_msg;
end $$;
-- The same statement for each listed persona, each undone.
create function pg_temp.each(p_as text, p_subs uuid[], p_sql text) returns text[] language plpgsql as $$
declare v text[] := '{}'; s uuid;
begin
  foreach s in array p_subs loop
    v := v || pg_temp.attempt(p_as, s, p_sql);
  end loop;
  return v;
end $$;
-- The SQLSTATE and message of a statement run as the current role, or its
-- answer as text (kept when it runs).
create function pg_temp.answer(p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v text;
begin
  execute p_sql into v;
  return coalesce(v, 'null');
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  return v_state || '|' || v_msg;
end $$;
grant execute on function pg_temp.answer(text) to anon, authenticated, service_role;
-- This file's three platform functions.
create function pg_temp.is_ours(p oid) returns boolean language sql stable as $$
  select exists (select 1 from pg_proc x
                  where x.oid = p and x.pronamespace = 'public'::regnamespace
                    and x.proname in ('admin_pause_api_key', 'admin_release_api_key', 'admin_release_due_api_key_pauses'));
$$;
-- security_invariants INV-25 over this file's functions: its conditions, its
-- strip pass and its gate words, word for word. The names it would report.
create function pg_temp.inv25_names() returns text language sql as $$
  select coalesce(string_agg(p.proname, ', ' order by p.proname collate "C"), '')
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and p.prorettype <> 'trigger'::regtype
     and has_function_privilege('authenticated', p.oid, 'execute')
     and regexp_replace(p.prosrc, $re$/\*(?:[^*]|\*+[^*/])*\*+/|--[^\n\r]*|(')(?:[^']|'')*(')|("(?:[^"]|"")*")$re$, ' \1\2\3 ', 'g')
         !~* $re$\m(auth\.uid|has_org_role|has_permission|is_org_member)\M$re$
     and pg_temp.is_ours(p.oid);
$$;
-- A key's state as text: revoked, expiry, last use, pause start, end, admin
-- (each '-' when empty), by the fixture key's last digits.
create function pg_temp.key_state(p_id uuid) returns text language sql stable as $$
  select coalesce(k.revoked_at::text, '-') || '|' || coalesce(k.expires_at::text, '-') || '|'
         || coalesce(k.last_used_at::text, '-') || '|' || coalesce(k.platform_paused_at::text, '-') || '|'
         || coalesce(k.platform_paused_until::text, '-') || '|' || coalesce(right(k.platform_paused_by::text, 2), '-')
    from public.api_keys k where k.id = p_id;
$$;
-- An answer of the platform functions without its times that move with the
-- clock (paused_at, released_at, swept_at are compared on their own).
create function pg_temp.facts(p jsonb) returns text language sql immutable as $$
  select (p - 'paused_at' - 'released_at' - 'swept_at')::text;
$$;
-- The timed release's answer, one line a key: its last digit, prefix,
-- organization's letter and admin's last two digits, and its start and end
-- as offsets from now (an answer's times are compared as times: Postgres
-- prints no trailing zeros).
create function pg_temp.swept(p jsonb) returns text[] language sql stable as $$
  select coalesce(array_agg(right(e ->> 'key_id', 1) || '|' || (e ->> 'key_prefix') || '|' || right(e ->> 'organization_id', 1)
                            || '|' || right(e ->> 'paused_by', 2) || '|' || ((e ->> 'paused_at')::timestamptz - now())::text
                            || '|' || ((e ->> 'paused_until')::timestamptz - now())::text order by o), '{}'::text[])
    from jsonb_array_elements(p -> 'released') with ordinality x(e, o);
$$;
grant execute on function pg_temp.facts(jsonb), pg_temp.swept(jsonb), pg_temp.key_state(uuid) to anon, authenticated, service_role;
-- The answers kept by the platform functions' calls, by name.
create temp table answers (n text primary key, a jsonb);
grant select, insert on table answers to service_role;

-- ── Fixtures ────────────────────────────────────────────────────────────────
-- Accounts: own (owner of A), adm (admin of A), mem (staff of A), adb (admin
-- of B), plat (a platform admin, in no organization).
\set orgA '\'b0486000-0000-4000-8000-00000000000a\''
\set orgB '\'b0486000-0000-4000-8000-00000000000b\''
\set own  '\'b0486000-0000-4000-8000-0000000000a1\''
\set adm  '\'b0486000-0000-4000-8000-0000000000a2\''
\set mem  '\'b0486000-0000-4000-8000-0000000000a3\''
\set adb  '\'b0486000-0000-4000-8000-0000000000b2\''
\set plat '\'b0486000-0000-4000-8000-0000000000d1\''
-- Keys: k1 live (A); k2 revoked (A); k3 paused by the platform (A); k4 with
-- an expiry already passed (A); k5
-- live (B); k6 paused and then revoked (A); k7 live (A).
\set k1 '\'c0486000-0000-4000-8000-000000000001\''
\set k2 '\'c0486000-0000-4000-8000-000000000002\''
\set k3 '\'c0486000-0000-4000-8000-000000000003\''
\set k4 '\'c0486000-0000-4000-8000-000000000004\''
\set k5 '\'c0486000-0000-4000-8000-000000000005\''
\set k6 '\'c0486000-0000-4000-8000-000000000006\''
\set k7 '\'c0486000-0000-4000-8000-000000000007\''
\set kx '\'c0486000-0000-4000-8000-0000000000ff\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own,  'own@b486.test',  '{}'::jsonb),
  (:adm,  'adm@b486.test',  '{}'::jsonb),
  (:mem,  'mem@b486.test',  '{}'::jsonb),
  (:adb,  'adb@b486.test',  '{}'::jsonb),
  (:plat, 'plat@b486.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'B486 Keys Org A', 'b486-keys-org-a'),
  (:orgB, 'B486 Keys Org B', 'b486-keys-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:orgA, :own, 'owner', now(), true),
  (:orgA, :adm, 'admin', now(), true),
  (:orgA, :mem, 'staff', now(), true),
  (:orgB, :adb, 'admin', now(), true);
insert into public.api_keys (id, organization_id, name, key_hash, key_prefix, scopes, created_by, created_at,
                             expires_at, revoked_at) values
  (:k1, :orgA, 'B486 one',   md5('b486 k1') || md5('b486 h1'), 'sk_live_b4860001', '{inventory:read}', :adm, '2026-01-01 00:00+00', null, null),
  (:k2, :orgA, 'B486 two',   md5('b486 k2') || md5('b486 h2'), 'sk_live_b4860002', '{inventory:read}', :adm, '2026-01-01 00:00+00', null, '2026-01-02 00:00+00'),
  (:k3, :orgA, 'B486 three', md5('b486 k3') || md5('b486 h3'), 'sk_live_b4860003', '{orders:read}',    :adm, '2026-01-01 00:00+00', '2099-01-01 00:00+00', null),
  (:k4, :orgA, 'B486 four',  md5('b486 k4') || md5('b486 h4'), 'sk_live_b4860004', '{inventory:read}', :adm, '2026-01-01 00:00+00', '2026-01-03 00:00+00', null),
  (:k5, :orgB, 'B486 five',  md5('b486 k5') || md5('b486 h5'), 'sk_live_b4860005', '{inventory:read}', :adb, '2026-01-01 00:00+00', null, null),
  (:k6, :orgA, 'B486 six',   md5('b486 k6') || md5('b486 h6'), 'sk_live_b4860006', '{inventory:read}', :adm, '2026-01-01 00:00+00', null, null),
  (:k7, :orgA, 'B486 seven', md5('b486 k7') || md5('b486 h7'), 'sk_live_b4860007', '{inventory:read}', :own, '2026-01-01 00:00+00', null, null);
-- k3 and k6 paused by the platform function (kept); then k6 revoked.
select public.admin_pause_api_key(:orgA, :k3, :plat);
select public.admin_pause_api_key(:orgA, :k6, :plat);
update public.api_keys set revoked_at = '2026-01-04 00:00+00' where id = :k6;

-- ── 1. The columns, the check, the trigger and the functions ───────────────
select is(
  (select array_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || (not a.attnotnull)::text
                    || ' ' || a.atthasdef::text order by a.attnum)
     from pg_attribute a
    where a.attrelid = 'public.api_keys'::regclass and a.attnum > 0 and not a.attisdropped
      and a.attname like 'platform\_paused\_%'),
  array['platform_paused_at timestamp with time zone true false',
        'platform_paused_until timestamp with time zone true false',
        'platform_paused_by uuid true false'],
  '0486/1: the three pause columns, nullable and with no default');
select is(
  (select pg_get_constraintdef(k.oid) || ' | validated ' || k.convalidated::text
     from pg_constraint k where k.conrelid = 'public.api_keys'::regclass and k.conname = 'api_keys_platform_pause_check'),
  'CHECK ((((platform_paused_at IS NULL) AND (platform_paused_until IS NULL) AND (platform_paused_by IS NULL)) OR '
  || '((platform_paused_at IS NOT NULL) AND (platform_paused_by IS NOT NULL) AND ((platform_paused_until IS NULL) OR '
  || '(platform_paused_until > platform_paused_at))))) | validated true',
  '0486/2: a pause is all three columns or none, with its admin, and an end (if any) after its start; the check is validated');
select is(
  array[pg_temp.attempt('postgres', null, $$update public.api_keys set platform_paused_by = null where id = 'c0486000-0000-4000-8000-000000000003'$$),
        pg_temp.attempt('postgres', null, $$update public.api_keys set platform_paused_until = platform_paused_at where id = 'c0486000-0000-4000-8000-000000000003'$$),
        pg_temp.attempt('postgres', null, $$update public.api_keys set platform_paused_until = now() + interval '1 hour' where id = 'c0486000-0000-4000-8000-000000000001'$$)],
  array['23514:new row for relation "api_keys" violates check constraint "api_keys_platform_pause_check"',
        '23514:new row for relation "api_keys" violates check constraint "api_keys_platform_pause_check"',
        '23514:new row for relation "api_keys" violates check constraint "api_keys_platform_pause_check"'],
  '0486/3: even the table''s owner cannot write half a pause (no admin, an end at its start, an end without a start)');
select is(
  (select array_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text || ':' || (t.tgqual is null)::text
                    order by t.tgname collate "C")
     from pg_trigger t where t.tgrelid = 'public.api_keys'::regclass and not t.tgisinternal),
  array['trg_zz_api_keys_organization_fixed:19:O:false', 'trg_zzz_api_keys_change_rules:31:O:true'],
  '0486/4: the table''s triggers are 0463''s guard and this one, BEFORE INSERT OR UPDATE OR DELETE for each row, enabled, with no WHEN clause, and it fires last (name order)');
select is(
  (select pg_get_triggerdef(t.oid) from pg_trigger t
    where t.tgrelid = 'public.api_keys'::regclass and t.tgname = 'trg_zzz_api_keys_change_rules'),
  'CREATE TRIGGER trg_zzz_api_keys_change_rules BEFORE INSERT OR DELETE OR UPDATE ON public.api_keys FOR EACH ROW EXECUTE FUNCTION tg_api_keys_change_rules()',
  '0486/5: the trigger is bound to tg_api_keys_change_rules()');
select is(
  (select l.lanname || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':' || array_to_string(p.proconfig, ',')
          || ':' || pg_get_userbyid(p.proowner) || ':' || md5(p.prosrc)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = 'public.tg_api_keys_change_rules()'::regprocedure),
  'plpgsql:false:v:search_path=pg_catalog, pg_temp:postgres:' || 'fde617cf1c66bb2a' || '2d513eda43706246',
  '0486/6: the rules'' function is SECURITY INVOKER (a DEFINER trigger would see its owner and never enforce), with its search_path, owned by postgres, and its body is the one reviewed (md5)');
select is(pg_temp.grants_of('public.tg_api_keys_change_rules()'), '{}'::text[],
  '0486/7: no role but its owner may execute the rules'' function (a trigger fires without it)');
select is(
  (select array_agg(p.proname || '(' || pg_get_function_arguments(p.oid) || ') ' || pg_get_function_result(p.oid)
                    || ':' || l.lanname || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':'
                    || p.proisstrict::text || ':' || array_to_string(p.proconfig, ',')
                    order by p.proname collate "C")
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('admin_pause_api_key', 'admin_release_api_key', 'admin_release_due_api_key_pauses')),
  array['admin_pause_api_key(p_org uuid, p_key uuid, p_by uuid, p_until timestamp with time zone DEFAULT NULL::timestamp with time zone) jsonb:plpgsql:true:v:false:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'admin_release_api_key(p_org uuid, p_key uuid) jsonb:plpgsql:true:v:false:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'admin_release_due_api_key_pauses() jsonb:plpgsql:true:v:false:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC'],
  '0486/8: exactly the three platform functions, with the designed arguments; plpgsql, SECURITY DEFINER, VOLATILE, not STRICT, search_path pg_catalog, pg_temp, a lock wait of at most 2 s, times in UTC');
select is(
  (select array_agg(distinct pg_get_userbyid(p.proowner)::text) from pg_proc p where pg_temp.is_ours(p.oid)),
  (select array[pg_get_userbyid(c.relowner)::text] from pg_class c where c.oid = 'public.api_keys'::regclass),
  '0486/9: all three are owned by the table''s owner, so their writes are the owner''s');
select is(
  array[pg_temp.grants_of('public.admin_pause_api_key(uuid, uuid, uuid, timestamptz)')::text,
        pg_temp.grants_of('public.admin_release_api_key(uuid, uuid)')::text,
        pg_temp.grants_of('public.admin_release_due_api_key_pauses()')::text],
  array['{service_role:EXECUTE}', '{service_role:EXECUTE}', '{service_role:EXECUTE}'],
  '0486/10: the only grant on each is EXECUTE to service_role: nothing for PUBLIC, anon or authenticated');
select is(
  (select count(*)::int from pg_proc p
    where pg_temp.is_ours(p.oid) and p.prosrc ~* '(auth\.uid|auth\.jwt|has_org_role|has_permission|is_org_member)'),
  0,
  '0486/11: no body names a membership helper or the signed-in account (so INV-25 would see a leaked grant)');
select is(pg_temp.inv25_names(), '',
  '0486/12: as granted, INV-25 has nothing to say about them');
select is(
  (select array_agg(n.nspname || '.' || p.proname order by p.proname collate "C")
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and p.prosrc ~* '(update|insert\s+into|delete\s+from|merge\s+into)\s+(only\s+)?("?public"?\s*\.\s*)?"?api_keys"?\M'),
  array['public.admin_pause_api_key', 'public.admin_release_api_key', 'public.admin_release_due_api_key_pauses'],
  '0486/13: no function but the three writes the table (plain, quoted or MERGE), so no other code runs as its owner on it');
select is(
  (select array_agg(n.nspname || '.' || p.proname order by n.nspname collate "C", p.proname collate "C")
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prosecdef and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
      and n.nspname not in ('pg_catalog', 'information_schema', 'pg_temp')
      and p.prosrc ~* '\mexecute\M\s+(?!function|procedure)'
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
  null::text[],
  '0486/13b: no SECURITY DEFINER function that runs dynamic SQL is executable by anon or authenticated');

-- ── 2. The privileges ─────────────────────────────────────────────────────────
select is(
  (select array_agg(case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end || ':' || x.privilege_type
                    order by case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end, x.privilege_type)
     from pg_class c, aclexplode(c.relacl) x
    where c.oid = 'public.api_keys'::regclass and x.grantee <> c.relowner),
  array['service_role:DELETE', 'service_role:INSERT', 'service_role:SELECT', 'service_role:UPDATE'],
  '0486/14: on the table, service_role holds SELECT, INSERT, UPDATE and DELETE; authenticated nothing on the table itself (its reads are column grants since 0487); anon and PUBLIC nothing; no TRUNCATE, REFERENCES, TRIGGER or MAINTAIN for any of them');
select is(
  (select array_agg(a.attname || ':' || x.grantee::regrole::text || ':' || x.privilege_type
                    order by a.attnum, x.grantee::regrole::text, x.privilege_type)
     from pg_attribute a, aclexplode(a.attacl) x
    where a.attrelid = 'public.api_keys'::regclass and a.attnum > 0 and a.attacl is not null),
  array['id:authenticated:SELECT', 'organization_id:authenticated:INSERT', 'organization_id:authenticated:SELECT',
        'name:authenticated:INSERT', 'name:authenticated:SELECT', 'key_hash:authenticated:INSERT',
        'key_prefix:authenticated:INSERT', 'key_prefix:authenticated:SELECT', 'scopes:authenticated:INSERT',
        'scopes:authenticated:SELECT', 'created_by:authenticated:INSERT', 'created_by:authenticated:SELECT',
        'created_at:authenticated:SELECT', 'last_used_at:authenticated:SELECT', 'expires_at:authenticated:SELECT',
        'revoked_at:authenticated:SELECT', 'revoked_at:authenticated:UPDATE', 'platform_paused_at:authenticated:SELECT',
        'platform_paused_until:authenticated:SELECT'],
  '0486/15: on the columns, authenticated may insert the six a new key is made with and update revoked_at only (and, since 0487, read the twelve columns other than key_hash and platform_paused_by)');
select is(
  (select array_agg(r.rolname || ':' || c.col || ':'
                    || has_column_privilege(r.rolname, 'public.api_keys', c.col, 'select')::text || ','
                    || has_column_privilege(r.rolname, 'public.api_keys', c.col, 'insert')::text || ','
                    || has_column_privilege(r.rolname, 'public.api_keys', c.col, 'update')::text
                    order by r.rolname, c.col)
     from (values ('anon'), ('authenticated'), ('service_role')) r(rolname),
          (values ('platform_paused_at'), ('platform_paused_by'), ('platform_paused_until'), ('expires_at'), ('last_used_at')) c(col)),
  array['anon:expires_at:false,false,false', 'anon:last_used_at:false,false,false', 'anon:platform_paused_at:false,false,false',
        'anon:platform_paused_by:false,false,false', 'anon:platform_paused_until:false,false,false',
        'authenticated:expires_at:true,false,false', 'authenticated:last_used_at:true,false,false',
        'authenticated:platform_paused_at:true,false,false', 'authenticated:platform_paused_by:false,false,false',
        'authenticated:platform_paused_until:true,false,false',
        'service_role:expires_at:true,true,true', 'service_role:last_used_at:true,true,true',
        'service_role:platform_paused_at:true,true,true', 'service_role:platform_paused_by:true,true,true',
        'service_role:platform_paused_until:true,true,true'],
  '0486/16: the pause''s start and end, the expiry and the last use: read by authenticated (who paused, not since 0487), written by neither member role; the service role holds them (the rules hold its writes of the pause)');
select is(
  (select array_agg(distinct x.grantee::regrole::text order by x.grantee::regrole::text)
     from pg_class c, aclexplode(c.relacl) x where c.oid = 'public.api_keys'::regclass),
  array['postgres', 'service_role'],
  '0486/17: no role but the owner and service_role holds a privilege on the table itself (authenticated''s are on columns since 0487: 0486/15)');

-- ── 3. Signed out ─────────────────────────────────────────────────────────────
select is(
  array[pg_temp.attempt('anon', null, 'select 1 from public.api_keys'),
        pg_temp.attempt('anon', null, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values ('b0486000-0000-4000-8000-00000000000a', 'B486 anon', md5('b486 anon'), 'sk_live_b486anon')$$),
        pg_temp.attempt('anon', null, $$update public.api_keys set revoked_at = null where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('anon', null, $$delete from public.api_keys where id = 'c0486000-0000-4000-8000-000000000001'$$)],
  array['42501:permission denied for table api_keys', '42501:permission denied for table api_keys',
        '42501:permission denied for table api_keys', '42501:permission denied for table api_keys'],
  '0486/18: signed out, a key can be neither read, made, changed nor deleted');

-- ── 4. An admin of the key's organization: what the app does ────────────────
select is(
  pg_temp.each('authenticated', array[:adm, :own]::uuid[],
    $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, scopes, created_by)
      values ('b0486000-0000-4000-8000-00000000000a', 'B486 made', md5('b486 made') || md5('b486 made h'), 'sk_live_b486made',
              '{inventory:read}', auth.uid()) returning id$$),
  array['ok:1', 'ok:1'],
  '0486/19: an admin and an owner make a key as the app does (six columns, returning its id)');
select is(
  pg_temp.attempt('authenticated', :adm,
    $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, scopes, created_by)
      values ('b0486000-0000-4000-8000-00000000000a', 'B486 made', md5('b486 made') || md5('b486 made h'), 'sk_live_b486made',
              '{inventory:read}', 'b0486000-0000-4000-8000-0000000000a1')$$,
    $$select right(created_by::text, 2) || '|' || (created_at = now())::text || '|' || coalesce(last_used_at::text, '-') || '|'
             || coalesce(expires_at::text, '-') || '|' || coalesce(revoked_at::text, '-') || '|' || coalesce(platform_paused_at::text, '-')
        from public.api_keys where name = 'B486 made'$$),
  'ok:1:a2|true|-|-|-|-',
  '0486/20: the new key names its maker as the signed-in admin, whoever the insert named, is made now, and starts unused, with no expiry, not revoked, not paused');
select is(
  array[pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (id, organization_id, name, key_hash, key_prefix) values ('c0486000-0000-4000-8000-0000000000aa', 'b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 x1'), 'sk_live_b486x')$$),
        pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, created_at) values ('b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 x2'), 'sk_live_b486x', '2020-01-01')$$),
        pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, last_used_at) values ('b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 x3'), 'sk_live_b486x', now())$$),
        pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, expires_at) values ('b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 x4'), 'sk_live_b486x', now())$$),
        pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, revoked_at) values ('b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 x5'), 'sk_live_b486x', now())$$),
        pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, platform_paused_at, platform_paused_by) values ('b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 x6'), 'sk_live_b486x', now(), 'b0486000-0000-4000-8000-0000000000a2')$$)],
  array_fill('42501:permission denied for table api_keys'::text, array[6]),
  '0486/21: a new key that names its id, its creation time, a last use, an expiry, a revocation or a pause is refused');
select is(
  pg_temp.attempt('authenticated', :adm,
    $$update public.api_keys set revoked_at = now()
       where organization_id = 'b0486000-0000-4000-8000-00000000000a' and id = 'c0486000-0000-4000-8000-000000000001'
         and revoked_at is null returning name$$,
    $$select pg_temp.key_state('c0486000-0000-4000-8000-000000000001')$$),
  'ok:1:' || now()::text || '|-|-|-|-|-',
  '0486/22: an admin revokes a key as the app does (where it is not revoked yet, returning its name)');
select is(
  array[pg_temp.attempt('authenticated', :adm, $$update public.api_keys set revoked_at = now() where id = 'c0486000-0000-4000-8000-000000000003'$$,
                        $$select pg_temp.key_state('c0486000-0000-4000-8000-000000000003')$$),
        pg_temp.attempt('authenticated', :own, $$update public.api_keys set revoked_at = now() where id = 'c0486000-0000-4000-8000-000000000004'$$)],
  array['ok:1:' || now()::text || '|2099-01-01 00:00:00+00|-|' || now()::text || '|-|d1', 'ok:1'],
  '0486/23: a paused key, and a key past its expiry, can still be revoked; the pause stays on the revoked key');
select is(
  array[pg_temp.attempt('authenticated', :adm, $$update public.api_keys set revoked_at = null where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set revoked_at = now() where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('authenticated', :own, $$update public.api_keys set revoked_at = null where id = 'c0486000-0000-4000-8000-000000000006'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set revoked_at = revoked_at where id = 'c0486000-0000-4000-8000-000000000002'$$)],
  array['42501:A revoked API key stays revoked.', '42501:A revoked API key stays revoked.',
        '42501:A revoked API key stays revoked.', 'ok:1'],
  '0486/24: a revoked key stays revoked: an admin or an owner can neither clear its revocation nor move it (writing the same time back changes nothing)');
select is(
  (select array_agg(pg_temp.attempt('authenticated', :adm,
                      format('update public.api_keys set %s where id = %L', s, 'c0486000-0000-4000-8000-000000000003'))
                    order by o)
     from unnest(array['name = ''B486 renamed''', 'scopes = ''{inventory:write}''', 'key_hash = md5(''b486 other'')',
                       'key_prefix = ''sk_live_b486zzzz''', 'expires_at = null', 'last_used_at = now()',
                       'created_by = ''b0486000-0000-4000-8000-0000000000a1''', 'created_at = now()',
                       'organization_id = organization_id', 'id = id', 'platform_paused_at = null',
                       'platform_paused_until = now()', 'platform_paused_by = null']) with ordinality u(s, o)),
  array_fill('42501:permission denied for table api_keys'::text, array[13]),
  '0486/25: an admin can change nothing else of a key: not its name, scopes, hash, prefix, expiry, last use, creator, creation time, organization or id, and not the platform''s pause');
select is(
  array[pg_temp.attempt('authenticated', :adm, $$update public.api_keys set expires_at = null where id = 'c0486000-0000-4000-8000-000000000004'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set expires_at = now() + interval '1 year' where id = 'c0486000-0000-4000-8000-000000000004'$$)],
  array['42501:permission denied for table api_keys', '42501:permission denied for table api_keys'],
  '0486/26: an admin cannot change a key''s expiry');
select is(
  pg_temp.each('authenticated', array[:adm, :own]::uuid[],
    $$delete from public.api_keys where id in ('c0486000-0000-4000-8000-000000000001', 'c0486000-0000-4000-8000-000000000002', 'c0486000-0000-4000-8000-000000000003')$$),
  array['42501:permission denied for table api_keys', '42501:permission denied for table api_keys'],
  '0486/27: an admin or an owner cannot delete a key, live, revoked or paused');
select is(
  array[pg_temp.attempt('authenticated', :adm,
          $$insert into public.api_keys (organization_id, name, key_hash, key_prefix)
            values ('b0486000-0000-4000-8000-00000000000a', 'B486 two', md5('b486 k2') || md5('b486 h2'), 'sk_live_b4860002')
            on conflict (key_hash) do update set revoked_at = null$$),
        pg_temp.attempt('authenticated', :adm,
          $$insert into public.api_keys (organization_id, name, key_hash, key_prefix)
            values ('b0486000-0000-4000-8000-00000000000a', 'B486 three', md5('b486 k3') || md5('b486 h3'), 'sk_live_b4860003')
            on conflict (key_hash) do update set name = excluded.name$$),
        pg_temp.attempt('authenticated', :adm,
          $$insert into public.api_keys (organization_id, name, key_hash, key_prefix)
            values ('b0486000-0000-4000-8000-00000000000a', 'B486 two', md5('b486 k2') || md5('b486 h2'), 'sk_live_b4860002')
            on conflict (key_hash) do nothing$$, $$select pg_temp.key_state('c0486000-0000-4000-8000-000000000002')$$)],
  array_fill('42501:permission denied for table api_keys'::text, array[3]),
  '0486/28: an upsert onto an existing key is refused: its conflict target, key_hash, is not readable by members since 0487 (with the table-level SELECT given back, 0486''s rules still hold it: 0487/21)');
select is(
  array[pg_temp.attempt('authenticated', :adm, $$select 1 from public.api_keys$$),
        pg_temp.attempt('authenticated', :adm, $$select 1 from public.api_keys where platform_paused_at is not null$$)],
  array['ok:6', 'ok:2'],
  '0486/29: an admin still reads every key of its organization, and when the platform paused one (who paused it is not readable since 0487)');

-- ── 5. A plain member, and an admin of another organization ──────────────────
select is(
  array[pg_temp.attempt('authenticated', :mem, 'select 1 from public.api_keys'),
        pg_temp.attempt('authenticated', :mem, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values ('b0486000-0000-4000-8000-00000000000a', 'B486 m', md5('b486 m'), 'sk_live_b486m')$$),
        pg_temp.attempt('authenticated', :mem, $$update public.api_keys set revoked_at = now() where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('authenticated', :mem, $$update public.api_keys set revoked_at = null where id = 'c0486000-0000-4000-8000-000000000002'$$)],
  array['ok:0', '42501:new row violates row-level security policy for table "api_keys"', 'ok:0', 'ok:0'],
  '0486/30: a plain member of the organization reads no key, makes none, and revokes none (row security)');
select is(
  array[pg_temp.attempt('authenticated', :adb, $$select 1 from public.api_keys where organization_id = 'b0486000-0000-4000-8000-00000000000a'$$),
        pg_temp.attempt('authenticated', :adb, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values ('b0486000-0000-4000-8000-00000000000a', 'B486 b', md5('b486 b'), 'sk_live_b486b')$$),
        pg_temp.attempt('authenticated', :adb, $$update public.api_keys set revoked_at = now() where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('authenticated', :adb, $$update public.api_keys set revoked_at = null where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('authenticated', :adb, $$update public.api_keys set revoked_at = now() where id = 'c0486000-0000-4000-8000-000000000005'$$)],
  array['ok:0', '42501:new row violates row-level security policy for table "api_keys"', 'ok:0', 'ok:0', 'ok:1'],
  '0486/31: an admin of another organization reads, makes and revokes none of this organization''s keys, and revokes its own');

-- ── 6. If the privileges ever slipped, the rules alone still hold ────────────
savepoint slipped_privileges;
grant all on table public.api_keys to authenticated;
select is(
  array[pg_temp.attempt('authenticated', :adm, $$update public.api_keys set revoked_at = null where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set expires_at = null where id = 'c0486000-0000-4000-8000-000000000004'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set name = 'B486 renamed', scopes = '{inventory:write}' where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set last_used_at = now() where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set key_hash = md5('b486 swap') where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set created_by = 'b0486000-0000-4000-8000-0000000000a1' where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set platform_paused_at = null, platform_paused_until = null, platform_paused_by = null where id = 'c0486000-0000-4000-8000-000000000003'$$),
        pg_temp.attempt('authenticated', :adm, $$update public.api_keys set organization_id = 'b0486000-0000-4000-8000-00000000000b' where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('authenticated', :adm, $$delete from public.api_keys where id = 'c0486000-0000-4000-8000-000000000001'$$)],
  array['42501:A revoked API key stays revoked.',
        '42501:An organization may only revoke its API keys.',
        '42501:An organization may only revoke its API keys.',
        '42501:An organization may only revoke its API keys.',
        '42501:An API key''s id, hash, prefix, creator and creation time never change.',
        '42501:An API key''s id, hash, prefix, creator and creation time never change.',
        '42501:A platform pause of an API key is set and cleared by the platform only.',
        '42501:A stored API key cannot be moved to another organization.',
        '42501:An API key is revoked, not deleted.'],
  '0486/32: with every privilege granted, the rules alone hold: an admin cannot clear a revocation, change an expiry, rename, rescope, stamp a use, change a hash or the creator, change the platform''s pause, move a key or delete one');
select is(
  array[pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, expires_at) values ('b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 y1'), 'sk_live_b486y', now())$$),
        pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, last_used_at) values ('b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 y2'), 'sk_live_b486y', now())$$),
        pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, revoked_at) values ('b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 y3'), 'sk_live_b486y', now())$$),
        pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, platform_paused_at, platform_paused_by) values ('b0486000-0000-4000-8000-00000000000a', 'B486 x', md5('b486 y4'), 'sk_live_b486y', now(), 'b0486000-0000-4000-8000-0000000000a2')$$),
        pg_temp.attempt('authenticated', :adm, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, created_by, created_at) values ('b0486000-0000-4000-8000-00000000000a', 'B486 y5', md5('b486 y5'), 'sk_live_b486y', 'b0486000-0000-4000-8000-0000000000a1', '2020-01-01')$$,
                        $$select right(created_by::text, 2) || '|' || (created_at = now())::text from public.api_keys where name = 'B486 y5'$$)],
  array['42501:A new API key starts unused, with no expiry, and not revoked.',
        '42501:A new API key starts unused, with no expiry, and not revoked.',
        '42501:A new API key starts unused, with no expiry, and not revoked.',
        '42501:A platform pause of an API key is set and cleared by the platform only.',
        'ok:1:a2|true'],
  '0486/33: and a new key still starts unused, with no expiry, not revoked and not paused, made by the signed-in admin, now');
rollback to savepoint slipped_privileges;
select is(
  array[has_table_privilege('authenticated', 'public.api_keys', 'update'), has_table_privilege('authenticated', 'public.api_keys', 'delete')],
  array[false, false],
  '0486/34: the savepoint took the privileges back');

-- A role that is neither an API role nor the table's owner is held to the
-- member rules (no such role holds a privilege today: 0486/17).
savepoint other_role;
create role b486_other nologin;
grant b486_other to current_user;
grant usage on schema public to b486_other;
grant insert on table public.api_keys to b486_other;
select is(
  pg_temp.attempt('b486_other', null, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, expires_at) values ('b0486000-0000-4000-8000-00000000000a', 'B486 o', md5('b486 o1'), 'sk_live_b486o', now())$$),
  '42501:A new API key starts unused, with no expiry, and not revoked.',
  '0486/35: a role that is neither an API role nor the owner is held to the member rules (the server rules would let an expiry through)');
rollback to savepoint other_role;

-- ── 7. The service role ───────────────────────────────────────────────────────
select is(
  array[pg_temp.attempt('service_role', null,
          format($$select id, organization_id, scopes, revoked_at, expires_at from public.api_keys where key_hash = %L$$,
                 md5('b486 k1') || md5('b486 h1'))),
        pg_temp.attempt('service_role', null, $$update public.api_keys set last_used_at = now() where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('service_role', null, $$update public.api_keys set last_used_at = now() where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('service_role', null, $$update public.api_keys set last_used_at = now() where id = 'c0486000-0000-4000-8000-000000000003'$$),
        pg_temp.attempt('service_role', null, $$update public.api_keys set last_used_at = now() where id = 'c0486000-0000-4000-8000-000000000006'$$)],
  array['ok:1', 'ok:1', 'ok:1', 'ok:1', 'ok:1'],
  '0486/36: the public API''s read of a key by its hash, and its last-used stamp on a live, a revoked, a paused and a paused-and-revoked key, work as before');
select is(
  array[pg_temp.attempt('service_role', null,
          $$update public.api_keys set revoked_at = now() where organization_id = 'b0486000-0000-4000-8000-00000000000a'
               and id = 'c0486000-0000-4000-8000-000000000001' and revoked_at is null$$),
        pg_temp.attempt('service_role', null,
          $$update public.api_keys set expires_at = now() where organization_id = 'b0486000-0000-4000-8000-00000000000a'
               and id = 'c0486000-0000-4000-8000-000000000001' and revoked_at is null and expires_at is null$$),
        pg_temp.attempt('service_role', null,
          $$update public.api_keys set expires_at = null where organization_id = 'b0486000-0000-4000-8000-00000000000a'
               and id = 'c0486000-0000-4000-8000-000000000004' and revoked_at is null and expires_at = '2026-01-03 00:00+00'$$),
        pg_temp.attempt('service_role', null, $$update public.api_keys set name = 'B486 renamed', scopes = '{orders:read}' where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('service_role', null, $$update public.api_keys set organization_id = 'b0486000-0000-4000-8000-00000000000b' where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('service_role', null, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values ('b0486000-0000-4000-8000-00000000000a', 'B486 s', md5('b486 s'), 'sk_live_b486s')$$)],
  array['ok:1', 'ok:1', 'ok:1', 'ok:1', 'ok:1', 'ok:1'],
  '0486/37: the service role still revokes a key, sets and puts back its expiry, renames and rescopes it, moves it (0463 holds the member roles only), and makes one');
select is(
  array[pg_temp.attempt('service_role', null, $$update public.api_keys set revoked_at = null where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('service_role', null, $$update public.api_keys set revoked_at = now() where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('service_role', null, $$update public.api_keys set revoked_at = null where id = 'c0486000-0000-4000-8000-000000000006'$$)],
  array['42501:A revoked API key stays revoked.', '42501:A revoked API key stays revoked.', '42501:A revoked API key stays revoked.'],
  '0486/38: for the service role too, a revoked key stays revoked');
select is(
  (select array_agg(pg_temp.attempt('service_role', null,
                      format('update public.api_keys set %s where id = %L', s, 'c0486000-0000-4000-8000-000000000001'))
                    order by o)
     from unnest(array['id = ''c0486000-0000-4000-8000-0000000000ee''', 'key_hash = md5(''b486 other'')',
                       'key_prefix = ''sk_live_b486zzzz''', 'created_at = now()', 'created_by = null']) with ordinality u(s, o)),
  array_fill('42501:An API key''s id, hash, prefix, creator and creation time never change.'::text, array[5]),
  '0486/39: for the service role too, a key''s id, hash, prefix, creation time and creator never change');
select is(
  array[pg_temp.attempt('service_role', null, $$update public.api_keys set platform_paused_at = now(), platform_paused_by = 'b0486000-0000-4000-8000-0000000000d1' where id = 'c0486000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('service_role', null, $$update public.api_keys set platform_paused_at = null, platform_paused_until = null, platform_paused_by = null where id = 'c0486000-0000-4000-8000-000000000003'$$),
        pg_temp.attempt('service_role', null, $$update public.api_keys set platform_paused_until = now() + interval '1 hour' where id = 'c0486000-0000-4000-8000-000000000003'$$),
        pg_temp.attempt('service_role', null, $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, platform_paused_at, platform_paused_by) values ('b0486000-0000-4000-8000-00000000000a', 'B486 s', md5('b486 s2'), 'sk_live_b486s', now(), 'b0486000-0000-4000-8000-0000000000d1')$$)],
  array['42501:A platform pause of an API key is set and cleared by the platform only.',
        '42501:A platform pause of an API key is set and cleared by the platform only.',
        '42501:A platform pause of an API key is set and cleared by the platform only.',
        '42501:A platform pause of an API key is set and cleared by the platform only.'],
  '0486/40: the service role writes no pause directly: neither placing, lifting nor moving one, nor making a key paused; only the platform''s functions do');
select is(
  array[pg_temp.attempt('service_role', null, $$delete from public.api_keys where id = 'c0486000-0000-4000-8000-000000000007'$$),
        pg_temp.attempt('service_role', null, $$delete from public.api_keys where id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('service_role', null, $$delete from public.api_keys where id = 'c0486000-0000-4000-8000-000000000003'$$),
        pg_temp.attempt('service_role', null, 'truncate public.api_keys')],
  array['ok:1', '42501:A revoked or paused API key is kept.', '42501:A revoked or paused API key is kept.',
        '42501:permission denied for table api_keys'],
  '0486/41: the service role may delete a live key, but not a revoked or a paused one, and cannot empty the table');

-- ── 8. The table's owner: foreign key actions ────────────────────────────────
select is(
  array[pg_temp.attempt('service_role', null, $$delete from public.organizations where id = 'b0486000-0000-4000-8000-00000000000a'$$,
                        $$select count(*)::text from public.api_keys where organization_id = 'b0486000-0000-4000-8000-00000000000a'$$),
        pg_temp.attempt('service_role', null, $$delete from public.user_profiles where id = 'b0486000-0000-4000-8000-0000000000a2'$$,
                        $$select count(*) filter (where created_by is null)::text || '/' || count(*)::text from public.api_keys where organization_id = 'b0486000-0000-4000-8000-00000000000a'$$)],
  array['ok:1:0', 'ok:1:5/6'],
  '0486/42: an organization''s removal takes its keys with it, revoked and paused ones too, and an account''s removal empties the creator of its keys: foreign key actions run as the table''s owner');
select is(
  pg_temp.attempt('postgres', null, $$update public.api_keys set revoked_at = null where id = 'c0486000-0000-4000-8000-000000000002'$$),
  'ok:1',
  '0486/43: the table''s owner is not held (a migration, or SQL by hand)');

-- ── 9. The platform's functions: who may call them ──────────────────────────
select pg_temp.claim('authenticated', :adm);
select is(
  array[pg_temp.answer(format($$select public.admin_pause_api_key(%L, %L, %L)::text$$, 'b0486000-0000-4000-8000-00000000000a', 'c0486000-0000-4000-8000-000000000001', 'b0486000-0000-4000-8000-0000000000a2')),
        pg_temp.answer(format($$select public.admin_release_api_key(%L, %L)::text$$, 'b0486000-0000-4000-8000-00000000000a', 'c0486000-0000-4000-8000-000000000003')),
        pg_temp.answer($$select public.admin_release_due_api_key_pauses()::text$$)],
  array['42501|permission denied for function admin_pause_api_key',
        '42501|permission denied for function admin_release_api_key',
        '42501|permission denied for function admin_release_due_api_key_pauses'],
  '0486/44: a signed-in admin can call none of the three');
reset role;
select pg_temp.unclaim();
select pg_temp.claim('anon', null);
select is(
  array[pg_temp.answer(format($$select public.admin_pause_api_key(%L, %L, %L)::text$$, 'b0486000-0000-4000-8000-00000000000a', 'c0486000-0000-4000-8000-000000000001', 'b0486000-0000-4000-8000-0000000000a2')),
        pg_temp.answer(format($$select public.admin_release_api_key(%L, %L)::text$$, 'b0486000-0000-4000-8000-00000000000a', 'c0486000-0000-4000-8000-000000000003')),
        pg_temp.answer($$select public.admin_release_due_api_key_pauses()::text$$)],
  array['42501|permission denied for function admin_pause_api_key',
        '42501|permission denied for function admin_release_api_key',
        '42501|permission denied for function admin_release_due_api_key_pauses'],
  '0486/45: a signed-out caller can call none of the three');
reset role;
select pg_temp.unclaim();

savepoint slipped_grant;
grant execute on function public.admin_pause_api_key(uuid, uuid, uuid, timestamptz) to authenticated, anon;
grant execute on function public.admin_release_api_key(uuid, uuid) to authenticated, anon;
grant execute on function public.admin_release_due_api_key_pauses() to authenticated, anon;
select is(pg_temp.inv25_names(), 'admin_pause_api_key, admin_release_api_key, admin_release_due_api_key_pauses',
  '0486/46: with EXECUTE granted to authenticated, INV-25 names all three');
select pg_temp.claim('authenticated', :adm);
select is(
  array[pg_temp.answer(format($$select public.admin_pause_api_key(%L, %L, %L)::text$$, 'b0486000-0000-4000-8000-00000000000a', 'c0486000-0000-4000-8000-000000000001', 'b0486000-0000-4000-8000-0000000000a2')),
        pg_temp.answer(format($$select public.admin_release_api_key(%L, %L)::text$$, 'b0486000-0000-4000-8000-00000000000a', 'c0486000-0000-4000-8000-000000000003')),
        pg_temp.answer($$select public.admin_release_due_api_key_pauses()::text$$)],
  array['42501|admin_pause_api_key_not_allowed', '42501|admin_release_api_key_not_allowed',
        '42501|admin_release_due_api_key_pauses_not_allowed'],
  '0486/47: and even then the second lock refuses a signed-in admin');
reset role;
select pg_temp.unclaim();
select pg_temp.claim('anon', null);
select is(
  array[pg_temp.answer(format($$select public.admin_pause_api_key(%L, %L, %L)::text$$, 'b0486000-0000-4000-8000-00000000000a', 'c0486000-0000-4000-8000-000000000001', 'b0486000-0000-4000-8000-0000000000a2')),
        pg_temp.answer(format($$select public.admin_release_api_key(%L, %L)::text$$, 'b0486000-0000-4000-8000-00000000000a', 'c0486000-0000-4000-8000-000000000003')),
        pg_temp.answer($$select public.admin_release_due_api_key_pauses()::text$$)],
  array['42501|admin_pause_api_key_not_allowed', '42501|admin_release_api_key_not_allowed',
        '42501|admin_release_due_api_key_pauses_not_allowed'],
  '0486/48: and a signed-out caller');
reset role;
select pg_temp.unclaim();
select is(
  array[pg_temp.key_state(:k1), pg_temp.key_state(:k3)],
  array['-|-|-|-|-|-', '-|2099-01-01 00:00:00+00|-|' || now()::text || '|-|d1'],
  '0486/49: no refused call paused or released anything');
rollback to savepoint slipped_grant;
select is(
  array[has_function_privilege('authenticated', 'public.admin_pause_api_key(uuid, uuid, uuid, timestamptz)', 'execute'),
        has_function_privilege('anon', 'public.admin_release_api_key(uuid, uuid)', 'execute'),
        has_function_privilege('authenticated', 'public.admin_release_due_api_key_pauses()', 'execute')],
  array[false, false, false],
  '0486/50: the savepoint took the grants back');

-- ── 10. The pause ─────────────────────────────────────────────────────────────
select pg_temp.claim('service_role', null);
insert into answers values ('pause k1', public.admin_pause_api_key(:orgA, :k1, :plat));
select is(
  array[pg_temp.facts((select a from answers where n = 'pause k1')),
        ((select a ->> 'paused_at' from answers where n = 'pause k1')::timestamptz = now())::text,
        pg_temp.key_state(:k1)],
  array['{"key_id": "c0486000-0000-4000-8000-000000000001", "paused": true, "refused": null, "paused_by": "b0486000-0000-4000-8000-0000000000d1", "expires_at": null, "key_prefix": "sk_live_b4860001", "revoked_at": null, "paused_until": null, "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        'true',
        '-|-|-|' || now()::text || '|-|d1'],
  '0486/51: called as service_role, a live key is paused until released, by the admin named, now; the answer says so, with the key''s prefix; its expiry and everything else stay as they were');
select is(
  pg_temp.facts(public.admin_pause_api_key(:orgA, :k1, :adm, now() + interval '1 hour')),
  '{"key_id": "c0486000-0000-4000-8000-000000000001", "paused": false, "refused": "already_paused", "paused_by": "b0486000-0000-4000-8000-0000000000d1", "expires_at": null, "key_prefix": "sk_live_b4860001", "revoked_at": null, "paused_until": null, "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
  '0486/52: a paused key is not paused again: already_paused, with the pause in force (its admin and its end), and nothing changes');
select is(
  array[pg_temp.facts(public.admin_pause_api_key(:orgB, :k7, :plat)),
        pg_temp.facts(public.admin_pause_api_key(:orgA, :kx, :plat)),
        pg_temp.facts(public.admin_pause_api_key(:orgA, :k2, :plat)),
        pg_temp.facts(public.admin_pause_api_key(null, :k7, :plat)),
        pg_temp.facts(public.admin_pause_api_key(:orgA, null, :plat)),
        pg_temp.facts(public.admin_pause_api_key(:orgA, :k7, null)),
        pg_temp.facts(public.admin_pause_api_key(:orgA, :k7, :plat, now())),
        pg_temp.facts(public.admin_pause_api_key(:orgA, :k7, :plat, now() - interval '1 minute'))],
  array['{"key_id": "c0486000-0000-4000-8000-000000000007", "paused": false, "refused": "key_not_found", "organization_id": "b0486000-0000-4000-8000-00000000000b"}',
        '{"key_id": "c0486000-0000-4000-8000-0000000000ff", "paused": false, "refused": "key_not_found", "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        '{"key_id": "c0486000-0000-4000-8000-000000000002", "paused": false, "refused": "key_revoked", "paused_by": null, "expires_at": null, "key_prefix": "sk_live_b4860002", "revoked_at": "2026-01-02T00:00:00+00:00", "paused_until": null, "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        '{"key_id": "c0486000-0000-4000-8000-000000000007", "paused": false, "refused": "invalid", "organization_id": null}',
        '{"key_id": null, "paused": false, "refused": "invalid", "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        '{"key_id": "c0486000-0000-4000-8000-000000000007", "paused": false, "refused": "invalid", "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        '{"key_id": "c0486000-0000-4000-8000-000000000007", "paused": false, "refused": "invalid", "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        '{"key_id": "c0486000-0000-4000-8000-000000000007", "paused": false, "refused": "invalid", "organization_id": "b0486000-0000-4000-8000-00000000000a"}'],
  '0486/53: refused: a key of another organization, an unknown key, a revoked key, a missing organization, key or admin, and an end that is not after now');
select is(
  array[pg_temp.key_state(:k7), pg_temp.key_state(:k2), pg_temp.key_state(:k5)],
  array['-|-|-|-|-|-', '2026-01-02 00:00:00+00|-|-|-|-|-', '-|-|-|-|-|-'],
  '0486/54: no refused pause changed a key');
insert into answers values ('pause k7', public.admin_pause_api_key(:orgA, :k7, :plat, '2099-06-01 12:00+00'));
select is(
  array[pg_temp.facts((select a from answers where n = 'pause k7')), pg_temp.key_state(:k7)],
  array['{"key_id": "c0486000-0000-4000-8000-000000000007", "paused": true, "refused": null, "paused_by": "b0486000-0000-4000-8000-0000000000d1", "expires_at": null, "key_prefix": "sk_live_b4860007", "revoked_at": null, "paused_until": "2099-06-01T12:00:00+00:00", "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        '-|-|-|' || now()::text || '|2099-06-01 12:00:00+00|d1'],
  '0486/55: a timed pause keeps its end');
reset role;
select pg_temp.unclaim();
select is(
  pg_temp.attempt('authenticated', :adm,
    $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, scopes, created_by)
      values ('b0486000-0000-4000-8000-00000000000a', 'B486 after', md5('b486 after') || md5('b486 after h'), 'sk_live_b486aftr',
              '{inventory:read}', auth.uid())$$,
    $$select pg_temp.key_state(id) from public.api_keys where name = 'B486 after'$$),
  'ok:1:-|-|-|-|-|-',
  '0486/56: a key made while others are paused is not paused');

-- ── 11. The release ───────────────────────────────────────────────────────────
select pg_temp.claim('service_role', null);
insert into answers values ('release k1', public.admin_release_api_key(:orgA, :k1));
select is(
  array[pg_temp.facts((select a from answers where n = 'release k1')),
        ((select a ->> 'released_at' from answers where n = 'release k1')::timestamptz = now())::text,
        ((select a ->> 'paused_at' from answers where n = 'release k1')::timestamptz = now())::text,
        pg_temp.key_state(:k1)],
  array['{"key_id": "c0486000-0000-4000-8000-000000000001", "refused": null, "released": true, "paused_by": "b0486000-0000-4000-8000-0000000000d1", "expires_at": null, "key_prefix": "sk_live_b4860001", "revoked_at": null, "paused_until": null, "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        'true', 'true',
        '-|-|-|-|-|-'],
  '0486/57: called as service_role, a paused key is released: the answer carries the pause it ended, and the key is as it was before the pause');
select is(
  array[pg_temp.facts(public.admin_release_api_key(:orgA, :k1)),
        pg_temp.facts(public.admin_release_api_key(:orgB, :k3)),
        pg_temp.facts(public.admin_release_api_key(:orgA, :kx)),
        pg_temp.facts(public.admin_release_api_key(null, :k3)),
        pg_temp.facts(public.admin_release_api_key(:orgA, null))],
  array['{"key_id": "c0486000-0000-4000-8000-000000000001", "refused": "not_paused", "released": false, "paused_by": null, "expires_at": null, "key_prefix": "sk_live_b4860001", "revoked_at": null, "paused_until": null, "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        '{"key_id": "c0486000-0000-4000-8000-000000000003", "refused": "key_not_found", "released": false, "organization_id": "b0486000-0000-4000-8000-00000000000b"}',
        '{"key_id": "c0486000-0000-4000-8000-0000000000ff", "refused": "key_not_found", "released": false, "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        '{"key_id": "c0486000-0000-4000-8000-000000000003", "refused": "invalid", "released": false, "organization_id": null}',
        '{"key_id": null, "refused": "invalid", "released": false, "organization_id": "b0486000-0000-4000-8000-00000000000a"}'],
  '0486/58: refused: a key that is not paused, a key of another organization, an unknown key, a missing organization or key');
select is(
  array[pg_temp.facts(public.admin_release_api_key(:orgA, :k6)), pg_temp.key_state(:k6), pg_temp.key_state(:k3)],
  array['{"key_id": "c0486000-0000-4000-8000-000000000006", "refused": "key_revoked", "released": false, "paused_by": "b0486000-0000-4000-8000-0000000000d1", "expires_at": null, "key_prefix": "sk_live_b4860006", "revoked_at": "2026-01-04T00:00:00+00:00", "paused_until": null, "organization_id": "b0486000-0000-4000-8000-00000000000a"}',
        '2026-01-04 00:00:00+00|-|-|' || now()::text || '|-|d1',
        '-|2099-01-01 00:00:00+00|-|' || now()::text || '|-|d1'],
  '0486/59: a revoked key''s pause is not released (it stays as its record), and no refused release changed a key');

-- ── 12. The timed release ─────────────────────────────────────────────────────
reset role;
select pg_temp.unclaim();
-- Set by the owner (as a restore would): k1 and k4 due (k4 first), k6 due but
-- revoked, k3 paused until released, k7 due in 2099.
update public.api_keys set platform_paused_at = now() - interval '3 hours', platform_paused_until = now() - interval '1 hour',
                           platform_paused_by = :own where id = :k1;
update public.api_keys set platform_paused_at = now() - interval '3 hours', platform_paused_until = now() - interval '2 hours',
                           platform_paused_by = :plat where id = :k4;
update public.api_keys set platform_paused_at = now() - interval '1 hour', platform_paused_until = now() - interval '30 minutes'
 where id = :k6;
select pg_temp.claim('service_role', null);
insert into answers values ('sweep 1', public.admin_release_due_api_key_pauses());
select is(
  array[(select (a ->> 'count') || '|' || (a ->> 'more') || '|' || ((a ->> 'swept_at')::timestamptz = now())::text
           from answers where n = 'sweep 1')]
  || pg_temp.swept((select a from answers where n = 'sweep 1')),
  array['2|false|true',
        '4|sk_live_b4860004|a|d1|-03:00:00|-02:00:00',
        '1|sk_live_b4860001|a|a1|-03:00:00|-01:00:00'],
  '0486/60: the timed release releases the due pauses of keys not revoked, oldest end first, each with its admin (the actor of its record), and says there is no more');
select is(
  array[pg_temp.key_state(:k1), pg_temp.key_state(:k4), pg_temp.key_state(:k6), pg_temp.key_state(:k3), pg_temp.key_state(:k7)],
  array['-|-|-|-|-|-', '-|2026-01-03 00:00:00+00|-|-|-|-',
        '2026-01-04 00:00:00+00|-|-|' || (now() - interval '1 hour')::text || '|' || (now() - interval '30 minutes')::text || '|d1',
        '-|2099-01-01 00:00:00+00|-|' || now()::text || '|-|d1',
        '-|-|-|' || now()::text || '|2099-06-01 12:00:00+00|d1'],
  '0486/61: the released keys are as they were before their pause (an expiry already passed stays passed); a revoked key, a pause until released and a pause not due yet are untouched');
select is(
  (public.admin_release_due_api_key_pauses() - 'swept_at')::text,
  '{"more": false, "count": 0, "released": []}',
  '0486/62: called again, it has nothing to release');
reset role;
select pg_temp.unclaim();
insert into public.api_keys (organization_id, name, key_hash, key_prefix, platform_paused_at, platform_paused_until, platform_paused_by)
select :orgB, 'B486 batch ' || n, md5('b486 batch ' || n) || md5('b486 batch h ' || n), 'sk_live_b486btch',
       now() - interval '2 hours', now() - interval '1 hour' + n * interval '1 millisecond', :plat
  from generate_series(1, 201) n;
select pg_temp.claim('service_role', null);
insert into answers values ('batch 1', public.admin_release_due_api_key_pauses());
insert into answers values ('batch 2', public.admin_release_due_api_key_pauses());
select is(
  array[(select (a ->> 'count') || '|' || (a ->> 'more') || '|' || jsonb_array_length(a -> 'released') || '|'
                || ((a -> 'released' -> 0 ->> 'paused_until')::timestamptz - now())::text || '|'
                || ((a -> 'released' -> 199 ->> 'paused_until')::timestamptz - now())::text from answers where n = 'batch 1'),
        (select (a ->> 'count') || '|' || (a ->> 'more') || '|' || ((a -> 'released' -> 0 ->> 'paused_until')::timestamptz - now())::text
           from answers where n = 'batch 2'),
        (select count(*)::text from public.api_keys where name like 'B486 batch %' and platform_paused_at is not null)],
  array['200|true|200|-00:59:59.999|-00:59:59.8',
        '1|false|-00:59:59.799',
        '0'],
  '0486/63: at most 200 a call, oldest end first; a full batch says more, and the next call releases the rest');
reset role;
select pg_temp.unclaim();

-- ── 13. Today's web, after the change ────────────────────────────────────────
select is(
  array[pg_temp.attempt('authenticated', :adm,
          $$select id, name, key_prefix, scopes, created_at, last_used_at, revoked_at from public.api_keys
             where organization_id = 'b0486000-0000-4000-8000-00000000000a' order by created_at desc$$),
        pg_temp.attempt('authenticated', :adm,
          $$select id, revoked_at from public.api_keys
             where organization_id = 'b0486000-0000-4000-8000-00000000000a' and id = 'c0486000-0000-4000-8000-000000000002'$$),
        pg_temp.attempt('service_role', null,
          $$select id, key_prefix, expires_at, revoked_at from public.api_keys
             where organization_id = 'b0486000-0000-4000-8000-00000000000a' and id = 'c0486000-0000-4000-8000-000000000003'$$)],
  array['ok:6', 'ok:1', 'ok:1'],
  '0486/64: the keys panel''s list, the revoke''s second read and the console''s key read work as before');

-- ── 14. Nothing else moved ───────────────────────────────────────────────────
select is(
  (select string_agg(right(k.id::text, 1) || ':' || k.organization_id::text || ':' || k.key_hash || ':' || k.key_prefix || ':'
                     || coalesce(k.created_by::text, '-') || ':' || k.created_at::text || ':' || k.name || ':' || k.scopes::text,
                     ' # ' order by k.id)
     from public.api_keys k where k.id::text like 'c0486000-%'),
  (select string_agg(right(v.id::text, 1) || ':' || v.org::text || ':' || v.h || ':' || v.p || ':' || v.cb::text || ':'
                     || '2026-01-01 00:00:00+00' || ':' || v.nm || ':' || v.sc, ' # ' order by v.id)
     from (values (:k1::uuid, :orgA::uuid, md5('b486 k1') || md5('b486 h1'), 'sk_live_b4860001', :adm::uuid, 'B486 one',   '{inventory:read}'),
                  (:k2::uuid, :orgA::uuid, md5('b486 k2') || md5('b486 h2'), 'sk_live_b4860002', :adm::uuid, 'B486 two',   '{inventory:read}'),
                  (:k3::uuid, :orgA::uuid, md5('b486 k3') || md5('b486 h3'), 'sk_live_b4860003', :adm::uuid, 'B486 three', '{orders:read}'),
                  (:k4::uuid, :orgA::uuid, md5('b486 k4') || md5('b486 h4'), 'sk_live_b4860004', :adm::uuid, 'B486 four',  '{inventory:read}'),
                  (:k5::uuid, :orgB::uuid, md5('b486 k5') || md5('b486 h5'), 'sk_live_b4860005', :adb::uuid, 'B486 five',  '{inventory:read}'),
                  (:k6::uuid, :orgA::uuid, md5('b486 k6') || md5('b486 h6'), 'sk_live_b4860006', :adm::uuid, 'B486 six',   '{inventory:read}'),
                  (:k7::uuid, :orgA::uuid, md5('b486 k7') || md5('b486 h7'), 'sk_live_b4860007', :own::uuid, 'B486 seven', '{inventory:read}'))
          v(id, org, h, p, cb, nm, sc)),
  '0486/65: every fixture key keeps its organization, hash, prefix, creator, creation time, name and scopes through every refused and undone write');
select is(
  array[pg_temp.key_state(:k2), pg_temp.key_state(:k5)],
  array['2026-01-02 00:00:00+00|-|-|-|-|-', '-|-|-|-|-|-'],
  '0486/66: the revoked key is still revoked and the other organization''s key untouched');

select * from finish();
rollback;
