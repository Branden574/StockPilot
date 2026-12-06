-- 0486_api_key_changes_and_platform_pause.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- Who may change a stored API key, and how; and a pause of one key that only
-- the platform places and lifts.
--
--   - An organization's admin creates keys and revokes them. Nothing else of a
--     key is written with a person's token, and a key is never deleted with
--     one.
--   - A revoked key stays revoked, whoever writes.
--   - A key's id, hash, prefix, creator and creation time never change after
--     it is made, whoever writes (the table's owner aside).
--   - The platform can pause one key, until released or until a given time,
--     and release it. The pause lives in three columns of the key's own row
--     that only the platform's functions below write. A paused key keeps its
--     expiry: nothing has to be put back when the pause ends.
--
-- WHAT IT ADDS AND CHANGES (tier B: it decides which writes are allowed. No
-- stored row changes; no existing function, policy or trigger changes.)
--   1. Three columns on public.api_keys, nullable, with no default (a catalog
--      change only; every existing row reads null):
--        platform_paused_at     when the platform paused the key (null: not
--                               paused);
--        platform_paused_until  when the pause ends by itself (null: until
--                               released);
--        platform_paused_by     the platform admin's account id.
--      A check, api_keys_platform_pause_check, keeps them together: all
--      three null, or a pause with its time and its admin, and an end (if
--      any) after its start.
--   2. public.tg_api_keys_change_rules(), SECURITY INVOKER, and the trigger
--      trg_zzz_api_keys_change_rules, BEFORE INSERT OR UPDATE OR DELETE FOR
--      EACH ROW on public.api_keys (WHO IS JUDGED, THE RULES below).
--   3. The privileges on public.api_keys (PRIVILEGES below): anon holds
--      nothing; authenticated holds SELECT, INSERT on the six columns a new
--      key is made with, and UPDATE on revoked_at only; service_role keeps
--      SELECT, INSERT, UPDATE and DELETE and no longer holds TRUNCATE,
--      REFERENCES, TRIGGER or MAINTAIN.
--   4. Three functions for the platform console, SECURITY DEFINER,
--      EXECUTE for service_role only:
--        public.admin_pause_api_key(p_org, p_key, p_by, p_until)
--        public.admin_release_api_key(p_org, p_key)
--        public.admin_release_due_api_key_pauses()
--      (THE PAUSE below).
--   5. Comments on the table, the columns, the check, the trigger and the
--      functions.
--   6. A post-condition that refuses to commit unless the privileges, the
--      trigger and the functions are as described here.
--
-- WHO IS JUDGED (current_user, the role the statement runs as)
--   - authenticated and anon (a person's token, or the public key): the
--     member rules.
--   - service_role (the server's client): the server rules.
--   - the table's owner, or a role that is a member of it: not held. That is
--     this file and later migrations, the three functions below (SECURITY
--     DEFINER: inside them current_user is their owner, while the role
--     setting still reads service_role), and foreign key actions (Postgres
--     runs ON DELETE CASCADE and SET NULL as the owner of the table changed:
--     an organization's removal takes its keys with it, and an account's
--     removal empties created_by).
--   - any other role: the member rules (no other role holds a privilege on
--     the table; the test pins that).
--   Not the role setting and not auth.role(): both still say service_role
--   inside a SECURITY DEFINER function, so either would hold the functions
--   below to the server rules and refuse their writes.
--
-- THE RULES
--   Every judged role:
--     - a key inserted with a pause, or a pause written to a key, is refused:
--       only the functions below write the three pause columns;
--     - an update that clears or moves revoked_at once it is set is refused;
--     - an update that changes id, key_hash, key_prefix, created_at or
--       created_by is refused.
--   The member rules, besides:
--     - an update may change revoked_at from empty to a time (a revoke), and
--       nothing else of the row (judged on the whole row, so a column added
--       later is covered too);
--     - an insert sets created_by to the signed-in account and created_at to
--       now(), and is refused if it names a last use, an expiry or a
--       revocation: a new key starts unused, with no expiry, not revoked;
--     - a delete is refused: a key is revoked, not deleted.
--   The server rules, besides:
--     - a delete of a revoked or paused key is refused (it goes with its
--       organization, by the foreign key, and in no other way);
--     - last_used_at, expires_at, revoked_at (empty to a time), name, scopes
--       and organization_id may be written, as today (0463 holds
--       organization_id for the member roles only).
--   Refusals are 42501 with a plain sentence. Never 40001 or 40P01
--   (PostgREST retries those, 0367).
--   The trigger is named to fire after every other BEFORE trigger on the
--   table (trg_zz_api_keys_organization_fixed, 0463), so it judges the row as
--   it will be written. With both layers in place a member's write of a
--   column it holds no privilege on is refused by the privilege check first
--   ("permission denied for table api_keys"); the trigger is the layer that
--   still stands if a privilege is ever granted, and the only layer that
--   holds the service role.
--
-- PRIVILEGES (public.api_keys, after this file)
--   anon           nothing (it has no row policy; nothing in the app reads or
--                  writes keys signed out).
--   authenticated  SELECT; INSERT (organization_id, name, key_hash,
--                  key_prefix, scopes, created_by); UPDATE (revoked_at).
--                  The row policy api_keys_admin_all (0170) is unchanged: an
--                  admin of the key's organization only. No policy statement
--                  runs here (on this platform a policy statement made by a
--                  migration locks about 23 auth, storage and realtime tables,
--                  0473's note).
--   service_role   SELECT, INSERT, UPDATE, DELETE (unchanged); TRUNCATE,
--                  REFERENCES, TRIGGER and MAINTAIN revoked (TRUNCATE skips
--                  row triggers; nothing in the app needs any of the four).
--   The new columns carry these too: authenticated may read them and may
--   not write them; anon nothing; service_role all four, the trigger
--   refusing its direct writes of them.
--
-- THE APP'S WRITES OF api_keys, AND WHAT STILL WORKS (at this commit)
--   - ApiKeysService.create (web, the admin's own token): INSERT of
--     organization_id, name, key_hash, key_prefix, scopes and created_by (the
--     admin's own account), returning id. Unchanged.
--   - ApiKeysService.revoke (web, the admin's own token): UPDATE of revoked_at
--     where it is empty, returning name; then, when nothing changed, a read
--     of id and revoked_at. Unchanged.
--   - withApiKey (web, service role): a read by key_hash, then an UPDATE of
--     last_used_at after each accepted request. Unchanged; it reads none of
--     the new columns.
--   - Organization removal (service role): DELETE of the organization; its
--     keys go by the foreign key, as the table's owner. Unchanged.
--   - Account removal: created_by emptied by the foreign key, as the table's
--     owner. Unchanged.
--   - The phone app, the customer portal, the crons and the SQL functions
--     write no key. No function before this file names api_keys in a write.
--   - The platform console's key tools (service role) write revoked_at (empty
--     to a time) and expires_at: both still allowed.
--
-- THE PAUSE
--   admin_pause_api_key(p_org uuid, p_key uuid, p_by uuid, p_until
--   timestamptz default null) returns jsonb. One statement pauses the key
--   when it is of that organization, not revoked and not paused, setting
--   platform_paused_at = now(), platform_paused_until = p_until and
--   platform_paused_by = p_by. Answer: {paused, refused, key_id,
--   organization_id, key_prefix, paused_at, paused_until, paused_by,
--   expires_at, revoked_at}. refused is null when paused, else one of
--   invalid (a null id or admin, or an end not after now), key_not_found
--   (no such key in that organization), key_revoked, already_paused (with
--   the pause in force), changed (the key changed between the two reads; try
--   again). expires_at and every other column are left as they are.
--   admin_release_api_key(p_org uuid, p_key uuid) returns jsonb. Locks the
--   key of that organization (a wait ends after 2 s, 55P03) and, when it is
--   paused and not revoked, empties the three columns. Answer: {released,
--   refused, key_id, organization_id, key_prefix, paused_at, paused_until,
--   paused_by, released_at, expires_at, revoked_at}; refused is one of
--   invalid, key_not_found, key_revoked (a revoked key's pause stays, as its
--   record), not_paused.
--   admin_release_due_api_key_pauses() returns jsonb. Releases, at most 200
--   a call, the pauses whose end has come (platform_paused_until <= now()) on
--   keys not revoked, skipping a key another call holds. Answer: {released:
--   [{key_id, organization_id, key_prefix, paused_at, paused_until,
--   paused_by}, ...], count, more, swept_at}; more is true when the batch
--   was full (call again).
--   All three: plpgsql, SECURITY DEFINER owned by the role that owns the
--   table, search_path pg_catalog, pg_temp with every name qualified,
--   lock_timeout 2s, timezone UTC (the times in the answers are in UTC), not
--   STRICT (the null checks are in the bodies). EXECUTE: service_role only;
--   PUBLIC, anon and authenticated hold nothing, and a second lock in each
--   body refuses a caller whose role setting is authenticated or anon (42501,
--   <name>_not_allowed). No body names a membership helper or the signed-in
--   account, so security_invariants INV-25 would name each if EXECUTE ever
--   reached authenticated. The audit record of a press is the web's
--   (platform_admin_audit); the answers carry what it needs.
--   Nothing reads the pause columns before the web release that follows;
--   until then no key is paused by them.
--
-- KEEPING IT SO
--   supabase/tests/0486_api_key_changes_and_platform_pause.test.sql pins the
--   privileges, the trigger and its body, the functions and every rule above
--   for each role. A live database can be read with:
--     select has_table_privilege('anon', 'public.api_keys', 'select'),
--            has_table_privilege('authenticated', 'public.api_keys', 'update'),
--            has_any_column_privilege('anon', 'public.api_keys', 'insert'),
--            has_column_privilege('authenticated', 'public.api_keys', 'revoked_at', 'update'),
--            has_column_privilege('authenticated', 'public.api_keys', 'expires_at', 'update'),
--            has_table_privilege('service_role', 'public.api_keys', 'truncate');
--   (false, false, false, true, false, false).
--
-- LOCKS (measured on the scratch database, inside BEGIN ... ROLLBACK)
--   One table, public.api_keys. The preflight reads catalogs only and takes
--   no lock on the table. The four functions are created before any table
--   lock (catalog rows, and ACCESS SHARE on the four roles named in their
--   grants). Then one prelude takes ACCESS EXCLUSIVE on public.api_keys
--   NOWAIT, up to 40 attempts 50 to 150 ms apart holding nothing between
--   (the 0463 and 0485 pattern), and everything after it runs under that
--   lock until the push commits: ADD COLUMN (ACCESS EXCLUSIVE; no rewrite)
--   with the check (one scan of the table to validate it: a small table),
--   CREATE TRIGGER (SHARE ROW EXCLUSIVE), the COMMENTs on the table and
--   columns (SHARE UPDATE EXCLUSIVE), the REVOKE and GRANT statements (no
--   table lock; a column grant takes ACCESS SHARE on the role granted), the
--   post-condition (catalog reads) and the push's own history row.
--   While it is held (milliseconds), every read and write of api_keys waits:
--   the public API's key check and its last-used stamp, the keys panel, key
--   creation and revocation. Nothing else waits. While the prelude retries it
--   holds nothing, so nothing queues behind it. After 40 busy attempts (about
--   4 to 5 s), 55P03 and nothing applied: run it again. No policy statement
--   and no DROP TRIGGER runs, so nothing in auth, storage or realtime is
--   locked.
--
-- ERRORS
--   55000 hint api_key_rules_preflight: the table, its columns, owner, row
--   security, triggers, policy or column privileges are not what this file
--   was written against, or a name it creates is taken (a second run stops
--   here); nothing applied. 55000 hint api_key_rules_postcondition: the end
--   state is not the one described here; nothing applied. 55P03: the table
--   was busy for every attempt; nothing applied.
--
-- ORDER: after 0170 (the table), 0402 (its explicit grants) and 0463 (its
-- organization guard). It reads nothing of 0472 to 0485.
--
-- ROLLBACK: not kept in this file. A web release that reads the pause
-- columns must be rolled back before any of this is.
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '900ms';

-- ═══ 0. Preflight (catalogs only) ═══════════════════════════════════════════
do $pre_api_key_rules$
declare
  v_bad text := '';
  v_tbl oid := pg_catalog.to_regclass('public.api_keys');
  r     record;
begin
  if v_tbl is null then
    raise exception 'api_key_rules_preflight: public.api_keys missing'
      using errcode = '55000', hint = 'api_key_rules_preflight';
  end if;

  -- The table, its owner and row security. The functions below are owned by
  -- this role and must be the table's owner path, reading every row.
  select c.relkind::text as kind, pg_catalog.pg_get_userbyid(c.relowner) as owner,
         c.relrowsecurity as rls, c.relforcerowsecurity as forced
    into r
    from pg_catalog.pg_class c where c.oid = v_tbl;
  if r.kind <> 'r' or r.owner <> 'postgres' or current_user <> 'postgres' or not r.rls or r.forced then
    v_bad := v_bad || pg_catalog.format(' public.api_keys is not as expected (kind %s, owner %s, this role %s, row security %s, forced %s);',
                                        r.kind, r.owner, current_user, r.rls, r.forced);
  end if;

  -- Exactly 0170's eleven columns, of their types (none of the three new
  -- ones yet: a second run stops here).
  select pg_catalog.string_agg(a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod), ', ' order by a.attnum)
    into r
    from pg_catalog.pg_attribute a
   where a.attrelid = v_tbl and a.attnum > 0 and not a.attisdropped;
  if r.string_agg is distinct from
     ('id uuid, organization_id uuid, name text, key_hash text, key_prefix text, scopes text[], created_by uuid, '
      || 'created_at timestamp with time zone, last_used_at timestamp with time zone, '
      || 'expires_at timestamp with time zone, revoked_at timestamp with time zone') then
    v_bad := v_bad || pg_catalog.format(' public.api_keys columns are not 0170''s (%s);', r.string_agg);
  end if;

  -- No column-level privilege yet, so the statements below leave exactly
  -- the privileges described above.
  if exists (select 1 from pg_catalog.pg_attribute a
              where a.attrelid = v_tbl and a.attnum > 0 and a.attacl is not null) then
    v_bad := v_bad || ' public.api_keys has a column-level privilege;';
  end if;

  -- The app's own paths need these.
  if not pg_catalog.has_table_privilege('service_role', v_tbl, 'select')
     or not pg_catalog.has_table_privilege('service_role', v_tbl, 'update') then
    v_bad := v_bad || ' service_role holds no SELECT or no UPDATE on public.api_keys;';
  end if;

  -- The one other trigger: 0463's organization guard, BEFORE UPDATE for each
  -- row. This file's trigger must fire after it, and nothing else may change
  -- the row it judges.
  select pg_catalog.string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ', ' order by t.tgname)
    into r
    from pg_catalog.pg_trigger t
   where t.tgrelid = v_tbl and not t.tgisinternal;
  if r.string_agg is distinct from 'trg_zz_api_keys_organization_fixed:19:O' then
    v_bad := v_bad || pg_catalog.format(' public.api_keys triggers are not 0463''s one (%s);', r.string_agg);
  end if;

  -- The one row policy: 0170's api_keys_admin_all, for all commands, to
  -- authenticated.
  select pg_catalog.string_agg(p.polname || ':' || p.polcmd::text || ':' || p.polpermissive::text || ':'
                               || pg_catalog.array_to_string(p.polroles::regrole[], ','), ', ' order by p.polname)
    into r
    from pg_catalog.pg_policy p
   where p.polrelid = v_tbl;
  if r.string_agg is distinct from 'api_keys_admin_all:*:true:authenticated' then
    v_bad := v_bad || pg_catalog.format(' public.api_keys policies are not 0170''s one (%s);', r.string_agg);
  end if;

  -- The names this file creates are free.
  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('tg_api_keys_change_rules', 'admin_pause_api_key', 'admin_release_api_key',
                                  'admin_release_due_api_key_pauses')) then
    v_bad := v_bad || ' a function name this file creates is taken (or this file already ran);';
  end if;
  if exists (select 1 from pg_catalog.pg_constraint k
              where k.conrelid = v_tbl and k.conname = 'api_keys_platform_pause_check') then
    v_bad := v_bad || ' api_keys_platform_pause_check exists (or this file already ran);';
  end if;

  -- The member rules stamp the signed-in account.
  if pg_catalog.to_regprocedure('auth.uid()') is null then
    v_bad := v_bad || ' auth.uid() missing;';
  end if;

  if v_bad <> '' then
    raise exception 'api_key_rules_preflight:%', v_bad
      using errcode = '55000', hint = 'api_key_rules_preflight';
  end if;
end
$pre_api_key_rules$;

-- ═══ 1. The rules (trigger function; no table lock) ═════════════════════════
create function public.tg_api_keys_change_rules()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  v_member boolean;
begin
  -- Who writes: current_user is the role the statement runs as (inside
  -- SECURITY DEFINER code, and in a foreign key action, the owner).
  if current_user = 'service_role' then
    v_member := false;
  elsif current_user in ('authenticated', 'anon') then
    v_member := true;
  elsif exists (select 1 from pg_catalog.pg_class c
                 where c.oid = tg_relid and pg_catalog.pg_has_role(c.relowner, 'MEMBER')) then
    -- The table's owner: not held.
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  else
    v_member := true;
  end if;

  if tg_op = 'INSERT' then
    if new.platform_paused_at is not null or new.platform_paused_until is not null
       or new.platform_paused_by is not null then
      raise exception 'A platform pause of an API key is set and cleared by the platform only.'
        using errcode = '42501';
    end if;
    if v_member then
      if new.last_used_at is not null or new.expires_at is not null or new.revoked_at is not null then
        raise exception 'A new API key starts unused, with no expiry, and not revoked.'
          using errcode = '42501';
      end if;
      -- Set by the server: who made the key, and when.
      new.created_by := auth.uid();
      new.created_at := pg_catalog.now();
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if v_member then
      raise exception 'An API key is revoked, not deleted.'
        using errcode = '42501';
    end if;
    if old.revoked_at is not null or old.platform_paused_at is not null then
      raise exception 'A revoked or paused API key is kept.'
        using errcode = '42501';
    end if;
    return old;
  end if;

  -- An update.
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'A revoked API key stays revoked.'
      using errcode = '42501';
  end if;
  if new.id is distinct from old.id
     or new.key_hash is distinct from old.key_hash
     or new.key_prefix is distinct from old.key_prefix
     or new.created_at is distinct from old.created_at
     or new.created_by is distinct from old.created_by then
    raise exception 'An API key''s id, hash, prefix, creator and creation time never change.'
      using errcode = '42501';
  end if;
  if new.platform_paused_at is distinct from old.platform_paused_at
     or new.platform_paused_until is distinct from old.platform_paused_until
     or new.platform_paused_by is distinct from old.platform_paused_by then
    raise exception 'A platform pause of an API key is set and cleared by the platform only.'
      using errcode = '42501';
  end if;
  -- A member may revoke, and change nothing else (the whole row but
  -- revoked_at is compared, so a column added later is held too).
  if v_member
     and (pg_catalog.to_jsonb(new) - 'revoked_at') is distinct from (pg_catalog.to_jsonb(old) - 'revoked_at') then
    raise exception 'An organization may only revoke its API keys.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

-- No role needs EXECUTE: a trigger function fires without it, and no API
-- role may call it.
revoke all on function public.tg_api_keys_change_rules() from public, anon, authenticated, service_role;

-- ═══ 2. The platform's pause (functions; no table lock) ═════════════════════
-- One key, paused: of that organization, not revoked, not paused already.
create function public.admin_pause_api_key(p_org uuid, p_key uuid, p_by uuid, p_until timestamptz default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_key record;
begin
  -- The grant is the gate: service_role only. The second lock, for a grant
  -- that slipped: a signed-in or signed-out caller pauses nothing.
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'admin_pause_api_key_not_allowed' using errcode = '42501';
  end if;

  if p_org is null or p_key is null or p_by is null or (p_until is not null and p_until <= v_now) then
    return pg_catalog.jsonb_build_object('paused', false, 'refused', 'invalid',
                                         'key_id', p_key, 'organization_id', p_org);
  end if;

  -- The check and the pause are one statement.
  update public.api_keys k
     set platform_paused_at = v_now,
         platform_paused_until = p_until,
         platform_paused_by = p_by
   where k.id = p_key
     and k.organization_id = p_org
     and k.revoked_at is null
     and k.platform_paused_at is null
  returning k.id, k.organization_id, k.key_prefix, k.expires_at, k.revoked_at,
            k.platform_paused_at, k.platform_paused_until, k.platform_paused_by
    into v_key;

  if found then
    return pg_catalog.jsonb_build_object(
      'paused', true, 'refused', null,
      'key_id', v_key.id, 'organization_id', v_key.organization_id, 'key_prefix', v_key.key_prefix,
      'paused_at', v_key.platform_paused_at, 'paused_until', v_key.platform_paused_until,
      'paused_by', v_key.platform_paused_by, 'expires_at', v_key.expires_at, 'revoked_at', v_key.revoked_at);
  end if;

  -- Nothing changed: the key as it is now says why.
  select k.id, k.organization_id, k.key_prefix, k.expires_at, k.revoked_at,
         k.platform_paused_at, k.platform_paused_until, k.platform_paused_by
    into v_key
    from public.api_keys k
   where k.id = p_key
     and k.organization_id = p_org;
  if not found then
    return pg_catalog.jsonb_build_object('paused', false, 'refused', 'key_not_found',
                                         'key_id', p_key, 'organization_id', p_org);
  end if;
  return pg_catalog.jsonb_build_object(
    'paused', false,
    'refused', case when v_key.revoked_at is not null then 'key_revoked'
                    when v_key.platform_paused_at is not null then 'already_paused'
                    else 'changed' end,
    'key_id', v_key.id, 'organization_id', v_key.organization_id, 'key_prefix', v_key.key_prefix,
    'paused_at', v_key.platform_paused_at, 'paused_until', v_key.platform_paused_until,
    'paused_by', v_key.platform_paused_by, 'expires_at', v_key.expires_at, 'revoked_at', v_key.revoked_at);
end;
$$;

revoke all on function public.admin_pause_api_key(uuid, uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.admin_pause_api_key(uuid, uuid, uuid, timestamptz) to service_role;

-- One key, released: of that organization, paused, not revoked.
create function public.admin_release_api_key(p_org uuid, p_key uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_key record;
begin
  -- The grant is the gate: service_role only. The second lock, for a grant
  -- that slipped: a signed-in or signed-out caller releases nothing.
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'admin_release_api_key_not_allowed' using errcode = '42501';
  end if;

  if p_org is null or p_key is null then
    return pg_catalog.jsonb_build_object('released', false, 'refused', 'invalid',
                                         'key_id', p_key, 'organization_id', p_org);
  end if;

  -- The key, locked: a second release, or the timed release, waits here and
  -- then finds it no longer paused.
  select k.id, k.organization_id, k.key_prefix, k.expires_at, k.revoked_at,
         k.platform_paused_at, k.platform_paused_until, k.platform_paused_by
    into v_key
    from public.api_keys k
   where k.id = p_key
     and k.organization_id = p_org
     for update;
  if not found then
    return pg_catalog.jsonb_build_object('released', false, 'refused', 'key_not_found',
                                         'key_id', p_key, 'organization_id', p_org);
  end if;
  if v_key.revoked_at is not null or v_key.platform_paused_at is null then
    return pg_catalog.jsonb_build_object(
      'released', false,
      'refused', case when v_key.revoked_at is not null then 'key_revoked' else 'not_paused' end,
      'key_id', v_key.id, 'organization_id', v_key.organization_id, 'key_prefix', v_key.key_prefix,
      'paused_at', v_key.platform_paused_at, 'paused_until', v_key.platform_paused_until,
      'paused_by', v_key.platform_paused_by, 'expires_at', v_key.expires_at, 'revoked_at', v_key.revoked_at);
  end if;

  update public.api_keys k
     set platform_paused_at = null,
         platform_paused_until = null,
         platform_paused_by = null
   where k.id = v_key.id;

  return pg_catalog.jsonb_build_object(
    'released', true, 'refused', null,
    'key_id', v_key.id, 'organization_id', v_key.organization_id, 'key_prefix', v_key.key_prefix,
    'paused_at', v_key.platform_paused_at, 'paused_until', v_key.platform_paused_until,
    'paused_by', v_key.platform_paused_by, 'released_at', v_now,
    'expires_at', v_key.expires_at, 'revoked_at', v_key.revoked_at);
end;
$$;

revoke all on function public.admin_release_api_key(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_release_api_key(uuid, uuid) to service_role;

-- The pauses whose end has come, released, at most 200 a call.
create function public.admin_release_due_api_key_pauses()
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  c_batch constant integer := 200;
  v_now   timestamptz := pg_catalog.now();
  v_list  jsonb;
  v_n     integer;
begin
  -- The grant is the gate: service_role only. The second lock, for a grant
  -- that slipped: a signed-in or signed-out caller releases nothing.
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'admin_release_due_api_key_pauses_not_allowed' using errcode = '42501';
  end if;

  -- The due pauses, oldest end first, locked; a key another call holds is
  -- skipped (that call releases it, or the next sweep does).
  with due as (
    select k.id, k.organization_id, k.key_prefix,
           k.platform_paused_at, k.platform_paused_until, k.platform_paused_by
      from public.api_keys k
     where k.platform_paused_at is not null
       and k.platform_paused_until is not null
       and k.platform_paused_until <= v_now
       and k.revoked_at is null
     order by k.platform_paused_until, k.id
     limit c_batch
       for update of k skip locked
  ), cleared as (
    update public.api_keys k
       set platform_paused_at = null,
           platform_paused_until = null,
           platform_paused_by = null
      from due d
     where k.id = d.id
    returning k.id
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'key_id', d.id, 'organization_id', d.organization_id, 'key_prefix', d.key_prefix,
           'paused_at', d.platform_paused_at, 'paused_until', d.platform_paused_until,
           'paused_by', d.platform_paused_by)
           order by d.platform_paused_until, d.id), '[]'::jsonb),
         pg_catalog.count(*)::integer
    into v_list, v_n
    from due d
    join cleared c on c.id = d.id;

  return pg_catalog.jsonb_build_object('released', v_list, 'count', v_n, 'more', v_n >= c_batch,
                                       'swept_at', v_now);
end;
$$;

revoke all on function public.admin_release_due_api_key_pauses() from public, anon, authenticated, service_role;
grant execute on function public.admin_release_due_api_key_pauses() to service_role;

comment on function public.tg_api_keys_change_rules() is
  'BEFORE INSERT OR UPDATE OR DELETE row trigger on api_keys (0486), judged by current_user. Every API role: the platform pause columns are written only by the platform''s functions; a revoked key stays revoked; id, key_hash, key_prefix, created_at and created_by never change. authenticated and anon (and any role other than service_role and the table''s owner): an update may only revoke (revoked_at from empty to a time) and change nothing else; an insert gets created_by = the signed-in account and created_at = now() and may not name a last use, an expiry or a revocation; a delete is refused. service_role: a revoked or paused key is not deleted. The table''s owner (migrations, SECURITY DEFINER code, foreign key actions) is not held. Refusals are 42501. SECURITY INVOKER on purpose (a DEFINER trigger sees its owner and never enforces).';

comment on function public.admin_pause_api_key(uuid, uuid, uuid, timestamptz) is
  'Pauses one API key for the platform console (0486): when the key p_key is of the organization p_org, not revoked and not paused, sets platform_paused_at = now(), platform_paused_until = p_until (null: until released) and platform_paused_by = p_by, in one statement. Returns jsonb {paused, refused, key_id, organization_id, key_prefix, paused_at, paused_until, paused_by, expires_at, revoked_at}; refused is invalid, key_not_found, key_revoked, already_paused or changed. Leaves expires_at and every other column as they are. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

comment on function public.admin_release_api_key(uuid, uuid) is
  'Releases one paused API key for the platform console (0486): locks the key p_key of the organization p_org and, when it is paused and not revoked, empties platform_paused_at, platform_paused_until and platform_paused_by. Returns jsonb {released, refused, key_id, organization_id, key_prefix, paused_at, paused_until, paused_by, released_at, expires_at, revoked_at}; refused is invalid, key_not_found, key_revoked (a revoked key keeps its pause as its record) or not_paused. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

comment on function public.admin_release_due_api_key_pauses() is
  'Releases the API key pauses whose end has come (platform_paused_until <= now(), key not revoked), at most 200 a call, oldest end first, skipping a key another call holds (0486). Returns jsonb {released: [{key_id, organization_id, key_prefix, paused_at, paused_until, paused_by}], count, more, swept_at}; more is true when the batch was full. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ═══ 3. The lock prelude ═══════════════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, as 0373 found); the lock lasts until the batch
-- commits. A busy table fails the attempt at once; the rollback of the
-- attempt releases what it took, and the next one starts after 50 to 150 ms
-- holding no table lock. After the 40th busy attempt the 55P03 is raised as
-- it is and nothing is applied.
do $lock_api_key_rules$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.api_keys in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_api_key_rules$;

-- ═══ 4. The pause columns ══════════════════════════════════════════════════
alter table public.api_keys
  add column platform_paused_at    timestamptz,
  add column platform_paused_until timestamptz,
  add column platform_paused_by    uuid,
  add constraint api_keys_platform_pause_check check (
    (platform_paused_at is null and platform_paused_until is null and platform_paused_by is null)
    or (platform_paused_at is not null and platform_paused_by is not null
        and (platform_paused_until is null or platform_paused_until > platform_paused_at))
  );

-- ═══ 5. The trigger ════════════════════════════════════════════════════════
-- trg_zzz_ fires after 0463's trg_zz_api_keys_organization_fixed (BEFORE
-- row triggers fire in name order), so it judges the row as it will be
-- written.
create trigger trg_zzz_api_keys_change_rules
  before insert or update or delete on public.api_keys
  for each row
  execute function public.tg_api_keys_change_rules();

-- ═══ 6. The privileges ═════════════════════════════════════════════════════
revoke all on table public.api_keys from anon, authenticated;
grant select on table public.api_keys to authenticated;
grant insert (organization_id, name, key_hash, key_prefix, scopes, created_by) on table public.api_keys to authenticated;
grant update (revoked_at) on table public.api_keys to authenticated;
revoke truncate, references, trigger, maintain on table public.api_keys from service_role;

-- ═══ 7. Comments ═══════════════════════════════════════════════════════════
comment on table public.api_keys is
  'Public API keys (0170): only the SHA-256 hash of a key is stored. An admin of the key''s organization creates keys and revokes them; nothing else of a key is written with a person''s token, and a key is not deleted with one (0486: the privileges and trg_zzz_api_keys_change_rules). A revoked key stays revoked; id, key_hash, key_prefix, created_at and created_by are never changed by an API role (an account''s removal empties created_by, as the table''s owner). The platform pause columns are written only by admin_pause_api_key, admin_release_api_key and admin_release_due_api_key_pauses.';

comment on column public.api_keys.platform_paused_at is
  'When the platform paused this key (0486); null: not paused. Written only by the platform''s pause functions.';
comment on column public.api_keys.platform_paused_until is
  'When the platform''s pause ends by itself (0486); null: until released. Written only by the platform''s pause functions.';
comment on column public.api_keys.platform_paused_by is
  'The platform admin''s account id that paused this key (0486). Written only by the platform''s pause functions.';

comment on constraint api_keys_platform_pause_check on public.api_keys is
  'A platform pause is all three columns or none: its start, its admin, and an end (if any) after its start (0486).';

comment on trigger trg_zzz_api_keys_change_rules on public.api_keys is
  'Who may change an API key, and how (0486): tg_api_keys_change_rules. Fires after trg_zz_api_keys_organization_fixed (name order).';

-- ═══ 8. Post-condition ═════════════════════════════════════════════════════
do $post_api_key_rules$
declare
  v_tbl oid := 'public.api_keys'::regclass;
  v_bad text := '';
  r     record;
begin
  -- anon holds nothing, on the table or on any column.
  if pg_catalog.has_table_privilege('anon', v_tbl, 'select') or pg_catalog.has_table_privilege('anon', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('anon', v_tbl, 'update') or pg_catalog.has_table_privilege('anon', v_tbl, 'delete')
     or pg_catalog.has_any_column_privilege('anon', v_tbl, 'select') or pg_catalog.has_any_column_privilege('anon', v_tbl, 'insert')
     or pg_catalog.has_any_column_privilege('anon', v_tbl, 'update') then
    v_bad := v_bad || ' anon holds a privilege on public.api_keys;';
  end if;

  -- authenticated: SELECT on the table; INSERT on exactly six columns;
  -- UPDATE on revoked_at only; no DELETE.
  if not pg_catalog.has_table_privilege('authenticated', v_tbl, 'select')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'update')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'delete')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'truncate') then
    v_bad := v_bad || ' authenticated''s table privileges on public.api_keys are not SELECT alone;';
  end if;
  select pg_catalog.string_agg(a.attname, ',' order by a.attnum) filter (
           where pg_catalog.has_column_privilege('authenticated', v_tbl, a.attnum, 'insert')) as ins,
         pg_catalog.string_agg(a.attname, ',' order by a.attnum) filter (
           where pg_catalog.has_column_privilege('authenticated', v_tbl, a.attnum, 'update')) as upd
    into r
    from pg_catalog.pg_attribute a
   where a.attrelid = v_tbl and a.attnum > 0 and not a.attisdropped;
  if r.ins is distinct from 'organization_id,name,key_hash,key_prefix,scopes,created_by'
     or r.upd is distinct from 'revoked_at' then
    v_bad := v_bad || pg_catalog.format(' authenticated''s column privileges are not as described (insert %s, update %s);', r.ins, r.upd);
  end if;

  -- service_role: the four it uses, and not the four it does not.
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

  -- The trigger: bound once, BEFORE INSERT OR UPDATE OR DELETE for each row
  -- (tgtype 31), enabled, no WHEN clause, on this function; the function
  -- SECURITY INVOKER with its search_path, owned by postgres.
  if not exists (
    select 1
      from pg_catalog.pg_trigger t
      join pg_catalog.pg_proc p on p.oid = t.tgfoid
     where t.tgrelid = v_tbl and not t.tgisinternal
       and t.tgname = 'trg_zzz_api_keys_change_rules'
       and t.tgtype = 31 and t.tgenabled = 'O' and t.tgqual is null
       and p.oid = pg_catalog.to_regprocedure('public.tg_api_keys_change_rules()')
       and not p.prosecdef
       and pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
       and pg_catalog.array_to_string(p.proconfig, ',') = 'search_path=pg_catalog, pg_temp'
  ) then
    v_bad := v_bad || ' trg_zzz_api_keys_change_rules is not bound as described, or its function is not as created;';
  end if;

  -- The constraint is there and validated.
  if not exists (select 1 from pg_catalog.pg_constraint k
                  where k.conrelid = v_tbl and k.conname = 'api_keys_platform_pause_check'
                    and k.contype = 'c' and k.convalidated) then
    v_bad := v_bad || ' api_keys_platform_pause_check is missing or not validated;';
  end if;

  if v_bad <> '' then
    raise exception 'api_key_rules_postcondition:%', v_bad
      using errcode = '55000', hint = 'api_key_rules_postcondition';
  end if;
end
$post_api_key_rules$;

-- Who may call the functions (no catalog read here).
do $post_api_key_functions$
declare
  v_bad text := '';
  v_fn  regprocedure;
begin
  foreach v_fn in array array[
    'public.admin_pause_api_key(uuid, uuid, uuid, timestamptz)'::regprocedure,
    'public.admin_release_api_key(uuid, uuid)'::regprocedure,
    'public.admin_release_due_api_key_pauses()'::regprocedure]
  loop
    if not pg_catalog.has_function_privilege('service_role', v_fn, 'execute')
       or pg_catalog.has_function_privilege('authenticated', v_fn, 'execute')
       or pg_catalog.has_function_privilege('anon', v_fn, 'execute')
       or pg_catalog.has_function_privilege('public', v_fn, 'execute') then
      v_bad := v_bad || pg_catalog.format(' %s is not service_role only;', v_fn);
    end if;
  end loop;
  v_fn := 'public.tg_api_keys_change_rules()'::regprocedure;
  if pg_catalog.has_function_privilege('service_role', v_fn, 'execute')
     or pg_catalog.has_function_privilege('authenticated', v_fn, 'execute')
     or pg_catalog.has_function_privilege('anon', v_fn, 'execute')
     or pg_catalog.has_function_privilege('public', v_fn, 'execute') then
    v_bad := v_bad || ' tg_api_keys_change_rules() is executable by an API role;';
  end if;

  if v_bad <> '' then
    raise exception 'api_key_rules_postcondition:%', v_bad
      using errcode = '55000', hint = 'api_key_rules_postcondition';
  end if;
end
$post_api_key_functions$;
