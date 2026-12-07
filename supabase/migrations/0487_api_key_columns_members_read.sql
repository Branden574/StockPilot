-- 0487_api_key_columns_members_read.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- What a member's token reads of a stored API key: twelve named columns.
--
--   - authenticated reads these columns of public.api_keys, and only these:
--       id, organization_id, name, key_prefix, scopes, created_by,
--       created_at, last_used_at, expires_at, revoked_at,
--       platform_paused_at, platform_paused_until.
--     The organization's own key list can show that the platform paused a
--     key, from when and until when ("Paused by StockPilot"); it does not
--     show who.
--   - key_hash and platform_paused_by are read by the server's client
--     (service_role) and the table's owner only.
--   - The row policy api_keys_admin_all (0170) is unchanged: an admin of the
--     key's organization, and no one else, reads or writes a key's row.
--
-- WHAT IT CHANGES (privileges only)
--   1. authenticated's SELECT on the whole table is replaced by SELECT on the
--      twelve columns above. Its INSERT on the six columns a new key is made
--      with and its UPDATE on revoked_at (0486) are unchanged.
--   2. Nothing else: anon holds nothing (as since 0486); service_role keeps
--      SELECT, INSERT, UPDATE and DELETE; the owner is the owner. No stored
--      row, column, constraint, index, function, trigger, policy or comment
--      changes.
--
-- PRIVILEGES (public.api_keys, after this file)
--   anon           nothing.
--   authenticated  SELECT (the twelve columns); INSERT (organization_id,
--                  name, key_hash, key_prefix, scopes, created_by); UPDATE
--                  (revoked_at). Nothing on the table itself.
--   service_role   SELECT, INSERT, UPDATE, DELETE (unchanged).
--   The ACL texts the post-condition holds:
--     table    {postgres=arwdDxtm/postgres,service_role=arwd/postgres}
--     columns  id {authenticated=r/postgres}
--              organization_id, name, key_prefix, scopes, created_by
--                {authenticated=ar/postgres}
--              key_hash {authenticated=a/postgres}
--              created_at, last_used_at, expires_at, platform_paused_at,
--              platform_paused_until {authenticated=r/postgres}
--              revoked_at {authenticated=rw/postgres}
--              platform_paused_by: none.
--
-- WHAT A MEMBER'S STATEMENT NEEDS NOW (Postgres checks column privileges
-- per statement)
--   - A read, a filter, an order, a RETURNING list or an ON CONFLICT target
--     may name any of the twelve columns. One that names key_hash or
--     platform_paused_by, or the whole row (select *, returning *, a row
--     value), is refused with 42501 "permission denied for table api_keys".
--     So is an upsert whose conflict target is key_hash.
--   - select 1 and count(*) name no column and need one readable column. An
--     INSERT with no RETURNING reads nothing. An UPDATE reads the columns its
--     WHERE and SET name.
--   - Through the Data API: a list or read with select= naming those
--     columns, an insert with select=id (or Prefer: return=minimal), and an
--     update with select=name work. A request with select=* or none on a
--     read, or Prefer: return=representation without select= on a write,
--     names the whole row and is refused.
--
-- THE APP'S READS OF api_keys (at this commit; each names its columns)
--   With a member's token (web, ApiKeysService, the admin's own session):
--     - list: id, name, key_prefix, scopes, created_at, last_used_at,
--       revoked_at, where organization_id, ordered by created_at;
--     - create: INSERT of the six columns, returning id;
--     - revoke: UPDATE of revoked_at where organization_id, id and
--       revoked_at, returning name; then, when nothing changed, a read of
--       id and revoked_at where organization_id and id.
--   All within the twelve. With the service role (withApiKey's read by
--   key_hash and its last-used stamp, the platform console's key views and
--   tools, account removal's count): unchanged. The phone app, the customer
--   portal, the crons and the edge functions read no key. No view, rule,
--   policy of another table or SECURITY INVOKER function reads the table
--   (the preflight checks this; the functions that name it are 0486's
--   three, SECURITY DEFINER, owned by the table's owner).
--
-- KEEPING IT SO
--   supabase/tests/0487_api_key_columns_members_read.test.sql pins the table
--   and column ACLs and what each role can read. A live database can be read
--   with:
--     select has_table_privilege('authenticated', 'public.api_keys', 'select'),
--            has_column_privilege('authenticated', 'public.api_keys', 'key_hash', 'select'),
--            has_column_privilege('authenticated', 'public.api_keys', 'platform_paused_by', 'select'),
--            has_column_privilege('authenticated', 'public.api_keys', 'platform_paused_until', 'select'),
--            has_any_column_privilege('anon', 'public.api_keys', 'select'),
--            has_column_privilege('service_role', 'public.api_keys', 'key_hash', 'select');
--   (false, false, false, true, false, true).
--
-- LOCKS (measured on the scratch database, inside BEGIN ... ROLLBACK)
--   No lock on public.api_keys or on any other table. The preflight and the
--   post-condition read catalogs only and never open the table. The REVOKE
--   and the GRANT rewrite the table's row in pg_class and its columns' rows
--   in pg_attribute, and the column GRANT takes ACCESS SHARE on the
--   authenticated role's row until commit (it conflicts only with ALTER or
--   DROP of that role). So no lock prelude: nothing waits for this file and
--   it waits for nothing on the table, not even a session holding ACCESS
--   EXCLUSIVE on it (measured: the whole file in about 10 ms while another
--   session held that lock). A statement already running keeps the
--   privileges it was checked with; every statement that starts after the
--   commit is checked against the new ones (cached plans too: Postgres
--   checks privileges when a plan is executed). No policy statement and no
--   DROP TRIGGER runs, so nothing in auth, storage or realtime is locked.
--   lock_timeout 900ms bounds anything unforeseen.
--
-- ERRORS
--   55000 hint api_key_columns_preflight: the table, its columns, its
--   privileges, its policy, its triggers, or what reads it are not what this
--   file was written against (a second run stops here, at the table ACL);
--   nothing applied. 55000 hint api_key_columns_postcondition: the end state
--   is not the one described here; nothing applied.
--
-- ORDER: after 0170 (the table), 0402 (its explicit grants) and 0486 (its
-- privileges, pause columns and rules). It reads nothing of 0472 to 0485.
--
-- ROLLBACK: not kept in this file.
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '900ms';

-- ═══ 0. Preflight (catalogs only) ═══════════════════════════════════════════
do $pre_api_key_columns$
declare
  v_bad text := '';
  v_tbl oid := pg_catalog.to_regclass('public.api_keys');
  r     record;
begin
  if v_tbl is null then
    raise exception 'api_key_columns_preflight: public.api_keys missing'
      using errcode = '55000', hint = 'api_key_columns_preflight';
  end if;

  -- The table, its owner and row security.
  select c.relkind::text as kind, pg_catalog.pg_get_userbyid(c.relowner) as owner,
         c.relrowsecurity as rls, c.relforcerowsecurity as forced
    into r
    from pg_catalog.pg_class c where c.oid = v_tbl;
  if r.kind <> 'r' or r.owner <> 'postgres' or current_user <> 'postgres' or not r.rls or r.forced then
    v_bad := v_bad || pg_catalog.format(' public.api_keys is not as expected (kind %s, owner %s, this role %s, row security %s, forced %s);',
                                        r.kind, r.owner, current_user, r.rls, r.forced);
  end if;

  -- Exactly 0170's eleven columns and 0486's three, of their types: the
  -- twelve granted below are all of them but key_hash and platform_paused_by.
  select pg_catalog.string_agg(a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod), ', ' order by a.attnum)
    into r
    from pg_catalog.pg_attribute a
   where a.attrelid = v_tbl and a.attnum > 0 and not a.attisdropped;
  if r.string_agg is distinct from
     ('id uuid, organization_id uuid, name text, key_hash text, key_prefix text, scopes text[], created_by uuid, '
      || 'created_at timestamp with time zone, last_used_at timestamp with time zone, '
      || 'expires_at timestamp with time zone, revoked_at timestamp with time zone, '
      || 'platform_paused_at timestamp with time zone, platform_paused_until timestamp with time zone, platform_paused_by uuid') then
    v_bad := v_bad || pg_catalog.format(' public.api_keys columns are not 0170''s and 0486''s (%s);', r.string_agg);
  end if;

  -- The privileges exactly as 0486 left them, every grant made by postgres:
  -- the table's ACL text, and the column ACLs (INSERT on six columns, UPDATE
  -- on revoked_at; no column-level SELECT yet: a second run stops here).
  select coalesce(c.relacl::text, 'default') as acl into r from pg_catalog.pg_class c where c.oid = v_tbl;
  if r.acl is distinct from '{postgres=arwdDxtm/postgres,service_role=arwd/postgres,authenticated=r/postgres}' then
    v_bad := v_bad || pg_catalog.format(' public.api_keys table privileges are not 0486''s (%s);', r.acl);
  end if;
  select coalesce(pg_catalog.string_agg(a.attname || '=' || a.attacl::text, ' ' order by a.attnum), 'none') as acls
    into r
    from pg_catalog.pg_attribute a
   where a.attrelid = v_tbl and a.attnum > 0 and not a.attisdropped and a.attacl is not null;
  if r.acls is distinct from
     ('organization_id={authenticated=a/postgres} name={authenticated=a/postgres} key_hash={authenticated=a/postgres} '
      || 'key_prefix={authenticated=a/postgres} scopes={authenticated=a/postgres} created_by={authenticated=a/postgres} '
      || 'revoked_at={authenticated=w/postgres}') then
    v_bad := v_bad || pg_catalog.format(' public.api_keys column privileges are not 0486''s (%s);', r.acls);
  end if;

  -- The one row policy, 0170's (unchanged here). Read by name, command and
  -- roles only: printing its expressions would open the table.
  select pg_catalog.string_agg(p.polname || ':' || p.polcmd::text || ':' || p.polpermissive::text || ':'
                               || pg_catalog.array_to_string(p.polroles::regrole[], ','), ', ' order by p.polname)
    into r
    from pg_catalog.pg_policy p
   where p.polrelid = v_tbl;
  if r.string_agg is distinct from 'api_keys_admin_all:*:true:authenticated' then
    v_bad := v_bad || pg_catalog.format(' public.api_keys policies are not 0170''s one (%s);', r.string_agg);
  end if;

  -- The two triggers: 0463's guard and 0486's rules (unchanged here).
  select pg_catalog.string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ', ' order by t.tgname)
    into r
    from pg_catalog.pg_trigger t
   where t.tgrelid = v_tbl and not t.tgisinternal;
  if r.string_agg is distinct from 'trg_zz_api_keys_organization_fixed:19:O, trg_zzz_api_keys_change_rules:31:O' then
    v_bad := v_bad || pg_catalog.format(' public.api_keys triggers are not 0463''s and 0486''s (%s);', r.string_agg);
  end if;

  -- What reads the table besides the app: no view or rule, no function by
  -- dependency, no policy of another table, and no function by name but
  -- 0486's three, each SECURITY DEFINER and owned by the table's owner (so
  -- they read as the owner, not as the caller).
  if exists (select 1 from pg_catalog.pg_depend d
              where d.refclassid = 'pg_catalog.pg_class'::regclass and d.refobjid = v_tbl
                and (d.classid in ('pg_catalog.pg_rewrite'::regclass, 'pg_catalog.pg_proc'::regclass)
                     or (d.classid = 'pg_catalog.pg_policy'::regclass
                         and not exists (select 1 from pg_catalog.pg_policy p where p.oid = d.objid and p.polrelid = v_tbl))))
     or exists (select 1 from pg_catalog.pg_depend d
                 where d.refclassid = 'pg_catalog.pg_type'::regclass
                   and d.refobjid = (select c.reltype from pg_catalog.pg_class c where c.oid = v_tbl)
                   and d.classid <> 'pg_catalog.pg_type'::regclass) then
    v_bad := v_bad || ' a view, rule, function or another table''s policy depends on public.api_keys;';
  end if;
  select pg_catalog.string_agg(n.nspname || '.' || p.proname || ':' || p.prosecdef::text || ':'
                               || pg_catalog.pg_get_userbyid(p.proowner), ', ' order by n.nspname, p.proname) as fns
    into r
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prosrc ~* '\mapi_keys\M';
  if r.fns is distinct from
     ('public.admin_pause_api_key:true:postgres, public.admin_release_api_key:true:postgres, '
      || 'public.admin_release_due_api_key_pauses:true:postgres') then
    v_bad := v_bad || pg_catalog.format(' the functions that name api_keys are not 0486''s three (%s);', r.fns);
  end if;

  if v_bad <> '' then
    raise exception 'api_key_columns_preflight:%', v_bad
      using errcode = '55000', hint = 'api_key_columns_preflight';
  end if;
end
$pre_api_key_columns$;

-- ═══ 1. The privileges ═════════════════════════════════════════════════════
-- The table-level SELECT goes first (a table-level REVOKE also takes the
-- same privilege from every column), then the twelve columns are granted.
revoke select on table public.api_keys from authenticated;
grant select (id, organization_id, name, key_prefix, scopes, created_by, created_at, last_used_at, expires_at,
              revoked_at, platform_paused_at, platform_paused_until)
  on table public.api_keys to authenticated;

-- ═══ 2. Post-condition ═════════════════════════════════════════════════════
do $post_api_key_columns$
declare
  v_tbl oid := 'public.api_keys'::regclass;
  v_bad text := '';
  r     record;
begin
  -- The exact ACL texts.
  select coalesce(c.relacl::text, 'default') as acl into r from pg_catalog.pg_class c where c.oid = v_tbl;
  if r.acl is distinct from '{postgres=arwdDxtm/postgres,service_role=arwd/postgres}' then
    v_bad := v_bad || pg_catalog.format(' public.api_keys table privileges are not as described (%s);', r.acl);
  end if;
  select coalesce(pg_catalog.string_agg(a.attname || '=' || a.attacl::text, ' ' order by a.attnum), 'none') as acls
    into r
    from pg_catalog.pg_attribute a
   where a.attrelid = v_tbl and a.attnum > 0 and not a.attisdropped and a.attacl is not null;
  if r.acls is distinct from
     ('id={authenticated=r/postgres} organization_id={authenticated=ar/postgres} name={authenticated=ar/postgres} '
      || 'key_hash={authenticated=a/postgres} key_prefix={authenticated=ar/postgres} scopes={authenticated=ar/postgres} '
      || 'created_by={authenticated=ar/postgres} created_at={authenticated=r/postgres} last_used_at={authenticated=r/postgres} '
      || 'expires_at={authenticated=r/postgres} revoked_at={authenticated=rw/postgres} '
      || 'platform_paused_at={authenticated=r/postgres} platform_paused_until={authenticated=r/postgres}') then
    v_bad := v_bad || pg_catalog.format(' public.api_keys column privileges are not as described (%s);', r.acls);
  end if;

  -- authenticated: no table-level privilege; SELECT on exactly the twelve,
  -- INSERT on exactly the six, UPDATE on revoked_at only.
  if pg_catalog.has_table_privilege('authenticated', v_tbl, 'select')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'update')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'delete')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'truncate') then
    v_bad := v_bad || ' authenticated holds a table-level privilege on public.api_keys;';
  end if;
  select pg_catalog.string_agg(a.attname, ',' order by a.attnum) filter (
           where pg_catalog.has_column_privilege('authenticated', v_tbl, a.attnum, 'select')) as sel,
         pg_catalog.string_agg(a.attname, ',' order by a.attnum) filter (
           where pg_catalog.has_column_privilege('authenticated', v_tbl, a.attnum, 'insert')) as ins,
         pg_catalog.string_agg(a.attname, ',' order by a.attnum) filter (
           where pg_catalog.has_column_privilege('authenticated', v_tbl, a.attnum, 'update')) as upd
    into r
    from pg_catalog.pg_attribute a
   where a.attrelid = v_tbl and a.attnum > 0 and not a.attisdropped;
  if r.sel is distinct from 'id,organization_id,name,key_prefix,scopes,created_by,created_at,last_used_at,expires_at,'
                            || 'revoked_at,platform_paused_at,platform_paused_until'
     or r.ins is distinct from 'organization_id,name,key_hash,key_prefix,scopes,created_by'
     or r.upd is distinct from 'revoked_at' then
    v_bad := v_bad || pg_catalog.format(' authenticated''s column privileges are not as described (select %s, insert %s, update %s);',
                                        r.sel, r.ins, r.upd);
  end if;

  -- anon and PUBLIC hold nothing, on the table or on any column.
  if pg_catalog.has_table_privilege('anon', v_tbl, 'select') or pg_catalog.has_table_privilege('anon', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('anon', v_tbl, 'update') or pg_catalog.has_table_privilege('anon', v_tbl, 'delete')
     or pg_catalog.has_any_column_privilege('anon', v_tbl, 'select') or pg_catalog.has_any_column_privilege('anon', v_tbl, 'insert')
     or pg_catalog.has_any_column_privilege('anon', v_tbl, 'update')
     or pg_catalog.has_any_column_privilege('public', v_tbl, 'select') or pg_catalog.has_any_column_privilege('public', v_tbl, 'insert')
     or pg_catalog.has_any_column_privilege('public', v_tbl, 'update') then
    v_bad := v_bad || ' anon or PUBLIC holds a privilege on public.api_keys;';
  end if;

  -- service_role: unchanged, and it reads every column.
  if not pg_catalog.has_table_privilege('service_role', v_tbl, 'select')
     or not pg_catalog.has_table_privilege('service_role', v_tbl, 'insert')
     or not pg_catalog.has_table_privilege('service_role', v_tbl, 'update')
     or not pg_catalog.has_table_privilege('service_role', v_tbl, 'delete')
     or pg_catalog.has_table_privilege('service_role', v_tbl, 'truncate')
     or pg_catalog.has_table_privilege('service_role', v_tbl, 'references')
     or pg_catalog.has_table_privilege('service_role', v_tbl, 'trigger')
     or pg_catalog.has_table_privilege('service_role', v_tbl, 'maintain') then
    v_bad := v_bad || ' service_role''s privileges on public.api_keys are not SELECT, INSERT, UPDATE and DELETE;';
  end if;

  if v_bad <> '' then
    raise exception 'api_key_columns_postcondition:%', v_bad
      using errcode = '55000', hint = 'api_key_columns_postcondition';
  end if;
end
$post_api_key_columns$;
