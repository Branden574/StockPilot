-- supabase/tests/0487_api_key_columns_members_read.test.sql
-- Proves migration 0487: a member's token reads twelve named columns of a
-- stored API key.
--
-- WHAT IS PINNED
--   1. The table's ACL text and every column's ACL text, and for each role
--      what it may read, insert and update, column by column: authenticated
--      reads the twelve columns and nothing on the table itself; anon and
--      PUBLIC hold nothing; service_role reads every column. The row policy
--      and the triggers are 0170's, 0463's and 0486's. No view, rule,
--      function or other table's policy reads the table, and the functions
--      that name it are 0486's three (SECURITY DEFINER, owned by the owner).
--   2. An admin of the key's organization: the app's list, create (returning
--      id, or nothing) and revoke (returning name, then the second read)
--      work, and the pause's start and end are readable; a statement that
--      names key_hash or platform_paused_by, or the whole row, in a read, a
--      filter, an order, a RETURNING list or a conflict target, is refused.
--   3. A plain member and an admin of another organization read no more
--      than before (row security: no key of this organization). Signed out,
--      nothing. The service role reads every column, as the public API's key
--      check and the console do.
--   4. With the table-level SELECT given back (the privileges before this
--      file), an upsert onto an existing key is still held by 0486's rules.
--
-- Every account, organization, key and hash is made up. Times are compared
-- in UTC. Statements made as a role run through pg_temp.attempt (always
-- undone). Wrapped in begin/rollback: nothing is kept. Run via `supabase
-- test db` after `supabase db reset`.
begin;

select plan(25);

set local timezone = 'UTC';

-- ── Helpers ─────────────────────────────────────────────────────────────────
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
    raise exception using errcode = 'XX487', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX487' then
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
-- Each statement of a list as one persona, each undone.
create function pg_temp.all_of(p_as text, p_sub uuid, p_sqls text[]) returns text[] language plpgsql as $$
declare v text[] := '{}'; s text;
begin
  foreach s in array p_sqls loop
    v := v || pg_temp.attempt(p_as, p_sub, s);
  end loop;
  return v;
end $$;
-- A query's one text answer as p_as with p_sub's claims (read as that role),
-- or '<sqlstate>:<message>'.
create function pg_temp.read_as(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v text;
begin
  begin
    perform pg_temp.claim(p_as, p_sub);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XX487', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX487' then
    return coalesce(v, 'null');
  end if;
  return v_state || ':' || v_msg;
end $$;
-- A role's SELECT, INSERT and UPDATE on each column, as one line a column.
create function pg_temp.column_rights(p_role text) returns text[] language sql stable as $$
  select array_agg(a.attname || ':' || has_column_privilege(p_role, a.attrelid, a.attnum, 'select')::text || ','
                   || has_column_privilege(p_role, a.attrelid, a.attnum, 'insert')::text || ','
                   || has_column_privilege(p_role, a.attrelid, a.attnum, 'update')::text order by a.attnum)
    from pg_attribute a
   where a.attrelid = 'public.api_keys'::regclass and a.attnum > 0 and not a.attisdropped;
$$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
-- Accounts: own (owner of A), adm (admin of A), mem (staff of A), adb (admin
-- of B), plat (a platform admin, in no organization).
\set orgA '\'b0487000-0000-4000-8000-00000000000a\''
\set orgB '\'b0487000-0000-4000-8000-00000000000b\''
\set own  '\'b0487000-0000-4000-8000-0000000000a1\''
\set adm  '\'b0487000-0000-4000-8000-0000000000a2\''
\set mem  '\'b0487000-0000-4000-8000-0000000000a3\''
\set adb  '\'b0487000-0000-4000-8000-0000000000b2\''
\set plat '\'b0487000-0000-4000-8000-0000000000d1\''
-- Keys: k1 live (A); k2 revoked (A); k3 paused by the platform until a time
-- (A); k4 live (B).
\set k1 '\'c0487000-0000-4000-8000-000000000001\''
\set k2 '\'c0487000-0000-4000-8000-000000000002\''
\set k3 '\'c0487000-0000-4000-8000-000000000003\''
\set k4 '\'c0487000-0000-4000-8000-000000000004\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own,  'own@b487.test',  '{}'::jsonb),
  (:adm,  'adm@b487.test',  '{}'::jsonb),
  (:mem,  'mem@b487.test',  '{}'::jsonb),
  (:adb,  'adb@b487.test',  '{}'::jsonb),
  (:plat, 'plat@b487.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'B487 Keys Org A', 'b487-keys-org-a'),
  (:orgB, 'B487 Keys Org B', 'b487-keys-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:orgA, :own, 'owner', now(), true),
  (:orgA, :adm, 'admin', now(), true),
  (:orgA, :mem, 'staff', now(), true),
  (:orgB, :adb, 'admin', now(), true);
insert into public.api_keys (id, organization_id, name, key_hash, key_prefix, scopes, created_by, created_at,
                             expires_at, revoked_at) values
  (:k1, :orgA, 'B487 one',   md5('b487 k1') || md5('b487 h1'), 'sk_live_b4870001', '{inventory:read}', :adm, '2026-01-01 00:00+00', null, null),
  (:k2, :orgA, 'B487 two',   md5('b487 k2') || md5('b487 h2'), 'sk_live_b4870002', '{inventory:read}', :adm, '2026-01-02 00:00+00', null, '2026-01-03 00:00+00'),
  (:k3, :orgA, 'B487 three', md5('b487 k3') || md5('b487 h3'), 'sk_live_b4870003', '{orders:read}',    :own, '2026-01-04 00:00+00', '2099-01-01 00:00+00', null),
  (:k4, :orgB, 'B487 four',  md5('b487 k4') || md5('b487 h4'), 'sk_live_b4870004', '{inventory:read}', :adb, '2026-01-05 00:00+00', null, null);
-- k3 paused by the platform's function until a time (kept).
select public.admin_pause_api_key(:orgA, :k3, :plat, '2099-06-01 12:00+00');

-- ── 1. The privileges, exactly ──────────────────────────────────────────────
select is(
  (select relacl::text from pg_class where oid = 'public.api_keys'::regclass),
  '{postgres=arwdDxtm/postgres,service_role=arwd/postgres}',
  '0487/1: on the table itself, only the owner and service_role (SELECT, INSERT, UPDATE, DELETE) hold a privilege');
select is(
  (select array_agg(a.attname || '=' || a.attacl::text order by a.attnum)
     from pg_attribute a
    where a.attrelid = 'public.api_keys'::regclass and a.attnum > 0 and not a.attisdropped and a.attacl is not null),
  array['id={authenticated=r/postgres}', 'organization_id={authenticated=ar/postgres}', 'name={authenticated=ar/postgres}',
        'key_hash={authenticated=a/postgres}', 'key_prefix={authenticated=ar/postgres}', 'scopes={authenticated=ar/postgres}',
        'created_by={authenticated=ar/postgres}', 'created_at={authenticated=r/postgres}', 'last_used_at={authenticated=r/postgres}',
        'expires_at={authenticated=r/postgres}', 'revoked_at={authenticated=rw/postgres}',
        'platform_paused_at={authenticated=r/postgres}', 'platform_paused_until={authenticated=r/postgres}'],
  '0487/2: on the columns, authenticated reads twelve (not key_hash, not platform_paused_by), inserts the six a new key is made with, and updates revoked_at');
select is(
  pg_temp.column_rights('authenticated'),
  array['id:true,false,false', 'organization_id:true,true,false', 'name:true,true,false', 'key_hash:false,true,false',
        'key_prefix:true,true,false', 'scopes:true,true,false', 'created_by:true,true,false', 'created_at:true,false,false',
        'last_used_at:true,false,false', 'expires_at:true,false,false', 'revoked_at:true,false,true',
        'platform_paused_at:true,false,false', 'platform_paused_until:true,false,false', 'platform_paused_by:false,false,false'],
  '0487/3: what authenticated may read, insert and update, column by column');
select is(
  array[has_table_privilege('authenticated', 'public.api_keys', 'select'), has_table_privilege('authenticated', 'public.api_keys', 'insert'),
        has_table_privilege('authenticated', 'public.api_keys', 'update'), has_table_privilege('authenticated', 'public.api_keys', 'delete'),
        has_any_column_privilege('authenticated', 'public.api_keys', 'select')],
  array[false, false, false, false, true],
  '0487/4: authenticated holds nothing on the table itself; its reads are the column grants');
select is(
  array[pg_temp.column_rights('anon')::text, pg_temp.column_rights('public')::text,
        has_any_column_privilege('anon', 'public.api_keys', 'select')::text, has_any_column_privilege('public', 'public.api_keys', 'select')::text],
  array[(select array_agg(a.attname || ':false,false,false' order by a.attnum) from pg_attribute a
          where a.attrelid = 'public.api_keys'::regclass and a.attnum > 0 and not a.attisdropped)::text,
        (select array_agg(a.attname || ':false,false,false' order by a.attnum) from pg_attribute a
          where a.attrelid = 'public.api_keys'::regclass and a.attnum > 0 and not a.attisdropped)::text,
        'false', 'false'],
  '0487/5: anon and PUBLIC hold nothing on any column');
select is(
  pg_temp.column_rights('service_role'),
  (select array_agg(a.attname || ':true,true,true' order by a.attnum) from pg_attribute a
    where a.attrelid = 'public.api_keys'::regclass and a.attnum > 0 and not a.attisdropped),
  '0487/6: service_role reads and writes every column, key_hash and platform_paused_by included (0486''s rules hold its writes)');
select is(
  array[has_table_privilege('authenticated', 'public.api_keys', 'select'),
        has_column_privilege('authenticated', 'public.api_keys', 'key_hash', 'select'),
        has_column_privilege('authenticated', 'public.api_keys', 'platform_paused_by', 'select'),
        has_column_privilege('authenticated', 'public.api_keys', 'platform_paused_until', 'select'),
        has_any_column_privilege('anon', 'public.api_keys', 'select'),
        has_column_privilege('service_role', 'public.api_keys', 'key_hash', 'select')],
  array[false, false, false, true, false, true],
  '0487/7: the migration header''s live read gives false, false, false, true, false, true');

-- ── 2. Nothing else moved, and nothing else reads the table ─────────────────
select is(
  (select string_agg(p.polname || ':' || p.polcmd::text || ':' || p.polpermissive::text || ':'
                     || array_to_string(p.polroles::regrole[], ',') || ':' || pg_get_expr(p.polqual, p.polrelid) || ':'
                     || pg_get_expr(p.polwithcheck, p.polrelid), ', ' order by p.polname)
     from pg_policy p where p.polrelid = 'public.api_keys'::regclass)
  || ' # ' ||
  (select string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ', ' order by t.tgname collate "C")
     from pg_trigger t where t.tgrelid = 'public.api_keys'::regclass and not t.tgisinternal),
  -- Re-pinned by feat/remaining-tables-need-the-authenticator-code: the session rule (aal2_gate) is now listed before the row policy.
  'aal2_gate:*:false:authenticated:( SELECT gate.session_meets_mfa() AS session_meets_mfa):( SELECT gate.session_meets_mfa() AS session_meets_mfa), '
  || 'api_keys_admin_all:*:true:authenticated:has_org_role(organization_id, ''admin''::text):has_org_role(organization_id, ''admin''::text)'
  || ' # trg_zz_api_keys_organization_fixed:19:O, trg_zzz_api_keys_change_rules:31:O',
  '0487/8: the row policy (an admin of the key''s organization) and the two triggers are unchanged');
select is(
  (select count(*)::int from pg_depend d
    where (d.refclassid = 'pg_class'::regclass and d.refobjid = 'public.api_keys'::regclass
           and (d.classid in ('pg_rewrite'::regclass, 'pg_proc'::regclass)
                or (d.classid = 'pg_policy'::regclass
                    and not exists (select 1 from pg_policy p where p.oid = d.objid and p.polrelid = 'public.api_keys'::regclass))))
       or (d.refclassid = 'pg_type'::regclass
           and d.refobjid = (select c.reltype from pg_class c where c.oid = 'public.api_keys'::regclass)
           and d.classid <> 'pg_type'::regclass)),
  0,
  '0487/9: no view, rule, function or other table''s policy depends on the table or its row type');
select is(
  (select array_agg(n.nspname || '.' || p.proname || ':' || p.prosecdef::text || ':' || pg_get_userbyid(p.proowner)
                    order by n.nspname, p.proname collate "C")
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_temp\_%'
      and p.prosrc ~* '\mapi_keys\M'),
  array['public.admin_pause_api_key:true:postgres', 'public.admin_release_api_key:true:postgres',
        'public.admin_release_due_api_key_pauses:true:postgres'],
  '0487/10: the only functions that name the table are 0486''s three (this file''s own helpers aside), SECURITY DEFINER and owned by the table''s owner, so no function reads it as its caller');

-- ── 3. An admin of the key's organization: what the app does ────────────────
select is(
  array[pg_temp.attempt('authenticated', :adm,
          $$select id, name, key_prefix, scopes, created_at, last_used_at, revoked_at from public.api_keys
             where organization_id = 'b0487000-0000-4000-8000-00000000000a' order by created_at desc$$),
        pg_temp.attempt('authenticated', :adm,
          $$select id, organization_id, name, key_prefix, scopes, created_by, created_at, last_used_at, expires_at, revoked_at,
                   platform_paused_at, platform_paused_until from public.api_keys
             where organization_id = 'b0487000-0000-4000-8000-00000000000a' order by created_at desc, id$$),
        pg_temp.attempt('authenticated', :own, $$select count(*) from public.api_keys$$),
        pg_temp.attempt('authenticated', :adm, $$select 1 from public.api_keys where platform_paused_at is not null$$)],
  array['ok:3', 'ok:3', 'ok:1', 'ok:1'],
  '0487/11: an admin or an owner lists the organization''s keys as the app does, reads all twelve columns, counts them, and filters on the pause');
select is(
  pg_temp.read_as('authenticated', :adm,
    $$select string_agg(right(id::text, 1) || '|' || key_prefix || '|' || coalesce(revoked_at::text, '-') || '|'
                        || coalesce((platform_paused_at = now())::text, '-') || '|' || coalesce(platform_paused_until::text, '-'),
                        ' # ' order by id)
        from public.api_keys where organization_id = 'b0487000-0000-4000-8000-00000000000a'$$),
  '1|sk_live_b4870001|-|-|- # 2|sk_live_b4870002|2026-01-03 00:00:00+00|-|- # 3|sk_live_b4870003|-|true|2099-06-01 12:00:00+00',
  '0487/12: the organization''s admin reads when the platform paused a key and until when');
select is(
  array[pg_temp.each('authenticated', array[:adm, :own]::uuid[],
          $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, scopes, created_by)
            values ('b0487000-0000-4000-8000-00000000000a', 'B487 made', md5('b487 made') || md5('b487 made h'), 'sk_live_b487made',
                    '{inventory:read}', auth.uid()) returning id$$)::text,
        pg_temp.attempt('authenticated', :adm,
          $$insert into public.api_keys (organization_id, name, key_hash, key_prefix, scopes, created_by)
            values ('b0487000-0000-4000-8000-00000000000a', 'B487 made', md5('b487 made') || md5('b487 made h'), 'sk_live_b487made',
                    '{inventory:read}', auth.uid())$$,
          $$select right(created_by::text, 2) || '|' || (created_at = now())::text from public.api_keys where name = 'B487 made'$$)],
  array['{ok:1,ok:1}', 'ok:1:a2|true'],
  '0487/13: an admin and an owner make a key as the app does (six columns, returning its id), or with nothing returned; the maker is stamped as before');
select is(
  array[pg_temp.attempt('authenticated', :adm,
          $$update public.api_keys set revoked_at = now()
             where organization_id = 'b0487000-0000-4000-8000-00000000000a' and id = 'c0487000-0000-4000-8000-000000000001'
               and revoked_at is null returning name$$,
          $$select coalesce((revoked_at = now())::text, '-') from public.api_keys where id = 'c0487000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('authenticated', :adm,
          $$update public.api_keys set revoked_at = now()
             where organization_id = 'b0487000-0000-4000-8000-00000000000a' and id = 'c0487000-0000-4000-8000-000000000003'
               and revoked_at is null returning name$$),
        pg_temp.attempt('authenticated', :adm,
          $$select id, revoked_at from public.api_keys
             where organization_id = 'b0487000-0000-4000-8000-00000000000a' and id = 'c0487000-0000-4000-8000-000000000002'$$)],
  array['ok:1:true', 'ok:1', 'ok:1'],
  '0487/14: an admin revokes a key as the app does (returning its name), a paused key too, and the revoke''s second read of id and revoked_at works');
select is(
  pg_temp.all_of('authenticated', :adm, array[
    $$select * from public.api_keys$$,
    $$select key_hash from public.api_keys$$,
    $$select platform_paused_by from public.api_keys$$,
    $$select id from public.api_keys where key_hash = md5('b487 k1') || md5('b487 h1')$$,
    $$select id from public.api_keys where platform_paused_by is not null$$,
    $$select id from public.api_keys order by key_hash$$,
    $$select k from public.api_keys k$$,
    $$select to_jsonb(k) from public.api_keys k$$,
    $$select count(key_hash) from public.api_keys$$]),
  array_fill('42501:permission denied for table api_keys'::text, array[9]),
  '0487/15: an admin cannot read a key''s hash or who paused it, nor the whole row: a select of them, a filter or an order on them, and a row value are refused');
select is(
  pg_temp.all_of('authenticated', :adm, array[
    $$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values ('b0487000-0000-4000-8000-00000000000a', 'B487 x', md5('b487 x1'), 'sk_live_b487x') returning *$$,
    $$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values ('b0487000-0000-4000-8000-00000000000a', 'B487 x', md5('b487 x2'), 'sk_live_b487x') returning key_hash$$,
    $$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values ('b0487000-0000-4000-8000-00000000000a', 'B487 x', md5('b487 x3'), 'sk_live_b487x') returning platform_paused_by$$,
    $$update public.api_keys set revoked_at = now() where id = 'c0487000-0000-4000-8000-000000000001' returning *$$,
    $$update public.api_keys set revoked_at = now() where id = 'c0487000-0000-4000-8000-000000000001' returning key_hash$$,
    $$update public.api_keys set revoked_at = now() where id = 'c0487000-0000-4000-8000-000000000003' returning platform_paused_by$$,
    $$update public.api_keys set revoked_at = now() where key_hash = md5('b487 k1') || md5('b487 h1')$$,
    $$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values ('b0487000-0000-4000-8000-00000000000a', 'B487 x', md5('b487 k1') || md5('b487 h1'), 'sk_live_b487x') on conflict (key_hash) do nothing$$]),
  array_fill('42501:permission denied for table api_keys'::text, array[8]),
  '0487/16: an insert or a revoke that returns the whole row, the hash or who paused it, a revoke chosen by hash, and an upsert keyed on the hash are refused');

-- ── 4. A plain member, an admin of another organization, signed out ─────────
select is(
  array[pg_temp.attempt('authenticated', :mem, 'select 1 from public.api_keys'),
        pg_temp.attempt('authenticated', :mem,
          $$select id, organization_id, name, key_prefix, scopes, created_by, created_at, last_used_at, expires_at, revoked_at,
                   platform_paused_at, platform_paused_until from public.api_keys$$),
        pg_temp.attempt('authenticated', :mem, 'select key_hash from public.api_keys')],
  array['ok:0', 'ok:0', '42501:permission denied for table api_keys'],
  '0487/17: a plain member of the organization still reads no key (row security), and a read of the hash is refused before row security is asked');
select is(
  array[pg_temp.attempt('authenticated', :adb, $$select id from public.api_keys where organization_id = 'b0487000-0000-4000-8000-00000000000a'$$),
        pg_temp.attempt('authenticated', :adb, $$select platform_paused_at, platform_paused_until from public.api_keys where id = 'c0487000-0000-4000-8000-000000000003'$$),
        pg_temp.read_as('authenticated', :adb, $$select string_agg(key_prefix, ',') from public.api_keys$$),
        pg_temp.attempt('authenticated', :adb, 'select key_hash from public.api_keys')],
  array['ok:0', 'ok:0', 'sk_live_b4870004', '42501:permission denied for table api_keys'],
  '0487/18: an admin of another organization reads none of this organization''s keys or pauses, reads its own key''s twelve columns, and not its hash');
select is(
  array[pg_temp.attempt('anon', null, 'select 1 from public.api_keys'),
        pg_temp.attempt('anon', null, 'select id from public.api_keys'),
        pg_temp.attempt('anon', null, 'select count(*) from public.api_keys'),
        pg_temp.attempt('anon', null, 'select platform_paused_at from public.api_keys')],
  array_fill('42501:permission denied for table api_keys'::text, array[4]),
  '0487/19: signed out, nothing of a key can be read');

-- ── 5. The service role ───────────────────────────────────────────────────────
select is(
  array[pg_temp.attempt('service_role', null,
          format($$select id, organization_id, scopes, revoked_at, expires_at, platform_paused_at from public.api_keys where key_hash = %L$$,
                 md5('b487 k1') || md5('b487 h1'))),
        pg_temp.attempt('service_role', null, $$update public.api_keys set last_used_at = now() where id = 'c0487000-0000-4000-8000-000000000001'$$),
        pg_temp.attempt('service_role', null, $$select * from public.api_keys where organization_id = 'b0487000-0000-4000-8000-00000000000a'$$),
        pg_temp.read_as('service_role', null,
          $$select right(platform_paused_by::text, 2) || '|' || (key_hash = md5('b487 k3') || md5('b487 h3'))::text
              from public.api_keys where id = 'c0487000-0000-4000-8000-000000000003'$$)],
  array['ok:1', 'ok:1', 'ok:3', 'd1|true'],
  '0487/20: the service role keeps the public API''s read by hash and its last-used stamp, and reads every column, the hash and who paused a key included');

-- ── 6. With the table-level SELECT given back, 0486's rules still hold ──────
-- An upsert's conflict target on key_hash now needs a read of key_hash, so a
-- member's upsert is refused by the privilege check first (0487/16). Under
-- the privileges before this file, it reaches 0486's rules, which hold it.
savepoint table_select_back;
grant select on table public.api_keys to authenticated;
select is(
  array[pg_temp.attempt('authenticated', :adm,
          $$insert into public.api_keys (organization_id, name, key_hash, key_prefix)
            values ('b0487000-0000-4000-8000-00000000000a', 'B487 two', md5('b487 k2') || md5('b487 h2'), 'sk_live_b4870002')
            on conflict (key_hash) do update set revoked_at = null$$),
        pg_temp.attempt('authenticated', :adm,
          $$insert into public.api_keys (organization_id, name, key_hash, key_prefix)
            values ('b0487000-0000-4000-8000-00000000000a', 'B487 one', md5('b487 k1') || md5('b487 h1'), 'sk_live_b4870001')
            on conflict (key_hash) do update set name = excluded.name$$),
        pg_temp.attempt('authenticated', :adm,
          $$insert into public.api_keys (organization_id, name, key_hash, key_prefix)
            values ('b0487000-0000-4000-8000-00000000000a', 'B487 two', md5('b487 k2') || md5('b487 h2'), 'sk_live_b4870002')
            on conflict (key_hash) do nothing$$,
          $$select coalesce(revoked_at::text, '-') from public.api_keys where id = 'c0487000-0000-4000-8000-000000000002'$$)],
  array['42501:A revoked API key stays revoked.', '42501:permission denied for table api_keys', 'ok:0:2026-01-03 00:00:00+00'],
  '0487/21: with the table-level SELECT given back, an upsert onto an existing key is still held: no revocation cleared, nothing but revoked_at written, nothing changed when it does nothing');
rollback to savepoint table_select_back;
select is(
  (select relacl::text from pg_class where oid = 'public.api_keys'::regclass),
  '{postgres=arwdDxtm/postgres,service_role=arwd/postgres}',
  '0487/22: the savepoint took the table-level SELECT back');

-- ── 7. Nothing moved ──────────────────────────────────────────────────────────
select is(
  (select string_agg(right(k.id::text, 1) || ':' || right(k.organization_id::text, 1) || ':' || k.key_hash || ':' || k.key_prefix || ':'
                     || right(k.created_by::text, 2) || ':' || k.created_at::text || ':' || k.name || ':' || k.scopes::text || ':'
                     || coalesce(k.expires_at::text, '-') || ':' || coalesce(k.revoked_at::text, '-') || ':' || coalesce(k.last_used_at::text, '-'),
                     ' # ' order by k.id)
     from public.api_keys k where k.id::text like 'c0487000-%'),
  '1:a:' || md5('b487 k1') || md5('b487 h1') || ':sk_live_b4870001:a2:2026-01-01 00:00:00+00:B487 one:{inventory:read}:-:-:-'
  || ' # 2:a:' || md5('b487 k2') || md5('b487 h2') || ':sk_live_b4870002:a2:2026-01-02 00:00:00+00:B487 two:{inventory:read}:-:2026-01-03 00:00:00+00:-'
  || ' # 3:a:' || md5('b487 k3') || md5('b487 h3') || ':sk_live_b4870003:a1:2026-01-04 00:00:00+00:B487 three:{orders:read}:2099-01-01 00:00:00+00:-:-'
  || ' # 4:b:' || md5('b487 k4') || md5('b487 h4') || ':sk_live_b4870004:b2:2026-01-05 00:00:00+00:B487 four:{inventory:read}:-:-:-',
  '0487/23: every fixture key is as it was made, through every refused and undone statement');
select is(
  (select string_agg(right(k.id::text, 1) || ':' || coalesce((k.platform_paused_at = now())::text, '-') || ':'
                     || coalesce(k.platform_paused_until::text, '-') || ':' || coalesce(right(k.platform_paused_by::text, 2), '-'),
                     ' # ' order by k.id)
     from public.api_keys k where k.id::text like 'c0487000-%'),
  '1:-:-:- # 2:-:-:- # 3:true:2099-06-01 12:00:00+00:d1 # 4:-:-:-',
  '0487/24: the platform''s pause is as it was placed');
select is(
  (select count(*)::int from public.api_keys k where k.name like 'B487 %' and k.id::text not like 'c0487000-%'),
  0,
  '0487/25: no key was made by any attempt (each was undone or refused)');

select * from finish();
rollback;
