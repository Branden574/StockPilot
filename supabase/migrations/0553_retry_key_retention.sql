-- 0553_retry_key_retention.sql
--
-- Retry key rows (public.idempotency_keys) are removed once they are older
-- than any request that could still carry their key (docket S105). Nothing
-- removed them before: the table grew by a row for every keyed request and
-- one for every member's weekly digest.
--
-- THIS FILE DELETES NOTHING. It adds the function that does, and the function
-- is run by the web app's daily cron (app/api/cron/purge-ai-chat-history calls
-- server/services/retry-key-retention.ts after its own work), never by this
-- file, and only while RETRY_KEY_RETENTION_FLAG is "on" (unset, it is off).
-- Rows that are older than their floor when this file is applied stay until
-- that call first runs. The call is bounded
-- (at most 5,000 rows a call, 20 calls and 20 s a run) and can be switched off
-- without a migration (see SWITCHING IT OFF).
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   0. Preflight: refuse (55000, hint s105_preflight, nothing applied) unless
--      the table is as 0013, 0372 and 0464 left it (owner, kind, row security,
--      columns, no foreign key into it, the two triggers enabled, the guard's
--      body, the grants), and neither new function exists yet (a second run).
--      Catalog reads only; no table is read or locked.
--   1. public._retry_key_floors(): private, the numbers written once: the
--      batch and each scope's age floor in days.
--   2. public.purge_retry_keys(): SECURITY DEFINER, search_path '', lock
--      timeout 2 s. Deletes the rows of the listed scopes whose newer
--      timestamp (created_at or updated_at) is older than that scope's floor,
--      oldest first, at most the batch a call, skipping a row another
--      transaction holds. Answers {"deleted": n, "by_scope": {scope: n}}.
--      service_role only: the grant is the whole control; called as
--      authenticated or anon it raises 42501.
--   3. Revokes and grants, comments, post-check (55000, hint s105_postcheck).
--
-- ── THE FLOORS ────────────────────────────────────────────────────────────
-- A key row is the memory of one request: while it is there a replay of the
-- request is answered with the stored answer. Once it is gone a replay is a
-- first request again. So the floor of a scope must be longer than any replay
-- of its requests can arrive.
--
--   weekly_digest (60 days). The cron reads only the current week's key
--     ("<user>:<week>"), and the week of a rerun is the week it runs in: no
--     replay of a digest claim is ever older than the week it names.
--   every other listed scope (400 days): receipt, bundle_distribution,
--     targeted_recount, order_shortfall_po, return_create, return_approval,
--     return_replacement_change, filtered_cycle_count. How long a phone can
--     hold a keyed request cannot be bounded from the code: a queued row
--     (pending_actions) has no age limit and is sent whenever its account next
--     signs in (apps/mobile/src/lib/queue.ts, sync.ts); the other keys live
--     in a screen or the app's memory. 400 days is the longest floor the
--     docket names (the platform's security alerts keep the same); it is more
--     than 50 times the longest a screen key can live and, for the kinds with
--     a durable queue (receipts, kit hand-outs), a replay after the floor is
--     refused by the function itself (55000 idempotency_conflict) rather than
--     done twice. The kinds without such a guard keep their keys in a screen
--     or in the app's memory, which ends with the screen or the process.
--   A scope that is not listed is never removed, by design: a new scope is
--   added here, on purpose, with a floor, in its own migration.
--
-- ── SWITCHING IT OFF ──────────────────────────────────────────────────────
-- None of these needs a migration. (1) Set RETRY_KEY_RETENTION_FLAG to
-- anything but "on", or remove it: a run then never calls the database. (2)
-- `revoke execute on function public.purge_retry_keys() from service_role`
-- (a run then stops on its first call, reported). Rows already removed do
-- not come back; only the data dump taken before the first run restores
-- them.
--
-- ── WHAT A DEPLOYER MUST NOT DO ───────────────────────────────────────────
-- Do not shorten a floor, and do not list another scope, without reading what
-- a replay of that scope's requests does once its key is gone. Do not call the
-- function by hand against production outside the release kit (counts first,
-- a data dump under six hours old). Do not set RETRY_KEY_RETENTION_FLAG to "on"
-- before the release kit has read the counts.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE FUNCTION, REVOKE, GRANT and COMMENT take no table lock, and the file
-- reads no table, so there is no lock prelude (proof:
-- scripts/db-concurrency/0553_migration_lock_footprint.sh). Each later call
-- of the function deletes under ROW EXCLUSIVE, which only index builds and
-- schema changes conflict with, and waits at most 2 s for a row lock.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s105_preflight: drift, or a second run; nothing applied.
-- 55000 hint s105_postcheck: the file did not leave the intended state; nothing
--   applied.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0013, 0372 (response column), 0464, 0466 (the guard) and 0506.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Catalog reads only; no table is read, so no table lock is taken.
do $pre553$
declare
  v_bad text := '';
  v_got text;
  r     record;
begin
  -- The table.
  select c.relkind::text as kind, pg_get_userbyid(c.relowner) as owner,
         c.relrowsecurity as rls, c.relforcerowsecurity as forced
    into r
    from pg_class c where c.oid = to_regclass('public.idempotency_keys');
  if not found then
    v_bad := v_bad || ' public.idempotency_keys is missing;';
  else
    if r.kind <> 'r' or r.owner <> 'postgres' or not r.rls or r.forced then
      v_bad := v_bad || format(' public.idempotency_keys is not as described (kind %s, owner %s, row security %s, forced %s);',
                               r.kind, r.owner, r.rls::text, r.forced::text);
    end if;

    select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text,
                      ',' order by a.attnum)
      into v_got
      from pg_attribute a
     where a.attrelid = 'public.idempotency_keys'::regclass and a.attnum > 0 and not a.attisdropped;
    if v_got is distinct from
         'id:uuid:true,organization_id:uuid:true,scope:text:true,key:text:true,request_hash:text:true,'
         'response_hash:text:false,status:text:true,resource_type:text:false,resource_id:uuid:false,'
         'created_at:timestamp with time zone:true,updated_at:timestamp with time zone:true,response:jsonb:false' then
      v_bad := v_bad || format(' idempotency_keys columns differ (%s);', coalesce(v_got, 'none'));
    end if;

    -- No foreign key points at the table (a delete would meet it), and its
    -- own is the organization's, which cascades into it.
    select string_agg((select n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
                        where c.oid = k.conrelid) || '.' || k.conname, ',' order by k.conname)
      into v_got
      from pg_constraint k where k.contype = 'f' and k.confrelid = 'public.idempotency_keys'::regclass;
    if v_got is not null then
      v_bad := v_bad || format(' foreign keys point at idempotency_keys (%s);', v_got);
    end if;

    -- The two triggers, enabled, and the guard's body.
    select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname)
      into v_got
      from pg_trigger t where t.tgrelid = 'public.idempotency_keys'::regclass and not t.tgisinternal;
    if v_got is distinct from 'idempotency_keys_updated_at:O,trg_zz_idempotency_keys_guard:O' then
      v_bad := v_bad || format(' idempotency_keys triggers are %s;', coalesce(v_got, 'none'));
    end if;

    -- The grants (0464): no API role may delete, and nobody holds anything by PUBLIC.
    for r in
      select g.rolname,
             coalesce((select string_agg(x.privilege_type || case when x.is_grantable then '*' else '' end,
                                         ',' order by x.privilege_type)
                         from pg_class c, aclexplode(c.relacl) x
                        where c.oid = 'public.idempotency_keys'::regclass
                          and x.grantee = case when g.rolname = 'PUBLIC' then 0::oid
                                               else (select o.oid from pg_roles o where o.rolname = g.rolname) end), '') as got,
             g.want
        from (values
          ('anon',          ''),
          ('authenticated', 'INSERT,SELECT,UPDATE'),
          ('service_role',  'DELETE,INSERT,MAINTAIN,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE'),
          ('PUBLIC',        '')
        ) g(rolname, want)
    loop
      if r.got <> r.want then
        v_bad := v_bad || format(' idempotency_keys grants of %s drifted (%s);', r.rolname, r.got);
      end if;
    end loop;
  end if;

  -- The guard (0466): its body is the one this file's function passes by being
  -- the table owner's (the guard acts only for current_user authenticated or
  -- anon).
  select p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':'
         || pg_get_userbyid(p.proowner) || ':' || md5(p.prosrc)
    into v_got
    from pg_proc p where p.oid = to_regprocedure('public.tg_idempotency_keys_guard()');
  if v_got is distinct from 'false:search_path=public:postgres:aa690eaabf889ba2e39962da1bcb2a59' then
    v_bad := v_bad || format(' the guard drifted (%s);', coalesce(v_got, 'missing'));
  end if;

  -- Neither new function exists (a second run).
  if to_regprocedure('public._retry_key_floors()') is not null then
    v_bad := v_bad || ' public._retry_key_floors() already exists;';
  end if;
  if to_regprocedure('public.purge_retry_keys()') is not null then
    v_bad := v_bad || ' public.purge_retry_keys() already exists;';
  end if;

  if v_bad <> '' then
    raise exception 's105_preflight:%', v_bad
      using errcode = '55000', hint = 's105_preflight';
  end if;
end
$pre553$;

-- ═══ 1. The numbers, written once ═══════════════════════════════════════════
create function public._retry_key_floors()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{
    "batch": 5000,
    "days": {
      "weekly_digest": 60,
      "receipt": 400,
      "bundle_distribution": 400,
      "targeted_recount": 400,
      "order_shortfall_po": 400,
      "return_create": 400,
      "return_approval": 400,
      "return_replacement_change": 400,
      "filtered_cycle_count": 400
    }
  }'::jsonb
$$;

revoke all on function public._retry_key_floors() from public, anon, authenticated, service_role;

comment on function public._retry_key_floors() is
  'Private (0553). The retry key retention''s numbers, written here and nowhere else: batch 5000 (rows a call) and the age floor in days of each scope: weekly_digest 60; receipt, bundle_distribution, targeted_recount, order_shortfall_po, return_create, return_approval, return_replacement_change and filtered_cycle_count 400. A scope not listed is never removed. No API role may execute it.';

-- ═══ 2. The retention (the scheduled call, service_role) ════════════════════
create function public.purge_retry_keys()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_floors  jsonb := public._retry_key_floors();
  v_deleted integer;
  v_by      jsonb;
begin
  -- The grant is the gate: service_role only (the second lock, as 0488's
  -- purge). A definer function owned by postgres passes the table's guard
  -- (0466), which acts only for current_user authenticated or anon.
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'retry_keys_not_allowed' using errcode = '42501', hint = 'retry_keys_not_allowed';
  end if;

  with floors as (
    select f.key as scope, f.value::integer as days
      from pg_catalog.jsonb_each_text(v_floors -> 'days') f
  ),
  doomed as (
    select k.id
      from public.idempotency_keys k
      join floors f on f.scope = k.scope
     where greatest(k.created_at, k.updated_at)
             < pg_catalog.now() - pg_catalog.make_interval(days => f.days)
     order by greatest(k.created_at, k.updated_at), k.id
     limit (v_floors ->> 'batch')::integer
       for update of k skip locked
  ),
  gone as (
    delete from public.idempotency_keys k using doomed d where k.id = d.id
    returning k.scope
  ),
  per as (
    select g.scope, pg_catalog.count(*) as n from gone g group by g.scope
  )
  select coalesce(pg_catalog.sum(p.n), 0)::integer,
         coalesce(pg_catalog.jsonb_object_agg(p.scope, p.n), '{}'::jsonb)
    into v_deleted, v_by
    from per p;

  return pg_catalog.jsonb_build_object('deleted', v_deleted, 'by_scope', v_by);
end;
$$;

revoke all on function public.purge_retry_keys() from public, anon, authenticated, service_role;
grant execute on function public.purge_retry_keys() to service_role;

comment on function public.purge_retry_keys() is
  'Deletes retry key rows (idempotency_keys) of the scopes listed in _retry_key_floors() whose later timestamp (created_at or updated_at) is older than the scope''s floor in days (weekly_digest 60; receipt, bundle_distribution, targeted_recount, order_shortfall_po, return_create, return_approval, return_replacement_change and filtered_cycle_count 400), oldest first, at most 5,000 a call, skipping a row another transaction holds (0553). Returns {deleted, by_scope}; the scheduled job (retry-key-retention) calls it until that is under 5,000. A scope not listed is never removed. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ═══ 3. Post-condition (catalogs only) ══════════════════════════════════════
do $post553$
declare
  v_bad text := '';
  r     record;
  v_got text;
begin
  for r in
    select v.sig, v.want_secdef, v.want_cfg, v.want_acl, v.want_vol, p.oid as poid,
           p.prosecdef, coalesce(array_to_string(p.proconfig, ';'), '') as cfg,
           coalesce(p.proacl::text, '') as acl, p.provolatile::text as vol,
           pg_get_userbyid(p.proowner) as owner,
           pg_catalog.obj_description(p.oid, 'pg_proc') as cmt,
           (p.proacl is null or exists (select 1 from aclexplode(p.proacl) x
                           where x.grantee = 0 or pg_has_role('anon', x.grantee, 'member'))) as anon_x,
           (p.proacl is null or exists (select 1 from aclexplode(p.proacl) x
                           where x.grantee = 0 or pg_has_role('authenticated', x.grantee, 'member'))) as auth_x
      from (values
        ('public._retry_key_floors()', false, 'search_path=""', '{postgres=X/postgres}', 'i'),
        ('public.purge_retry_keys()',  true,  'search_path="";lock_timeout=2s',
         '{postgres=X/postgres,service_role=X/postgres}', 'v')
      ) v(sig, want_secdef, want_cfg, want_acl, want_vol)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s is missing;', r.sig);
    elsif r.prosecdef <> r.want_secdef or r.cfg <> r.want_cfg or r.acl <> r.want_acl
          or r.vol <> r.want_vol or r.owner <> 'postgres' or r.cmt is null or r.anon_x or r.auth_x then
      v_bad := v_bad || format(' %s is not as described (definer %s, config %s, acl %s, volatility %s, owner %s, comment %s, anon %s, authenticated %s);',
                               r.sig, r.prosecdef::text, r.cfg, r.acl, r.vol, r.owner,
                               (r.cmt is not null)::text, r.anon_x::text, r.auth_x::text);
    end if;
  end loop;

  -- The numbers are the ones this file's header says.
  if public._retry_key_floors() is distinct from
       '{"batch": 5000, "days": {"weekly_digest": 60, "receipt": 400, "bundle_distribution": 400,
          "targeted_recount": 400, "order_shortfall_po": 400, "return_create": 400,
          "return_approval": 400, "return_replacement_change": 400, "filtered_cycle_count": 400}}'::jsonb then
    v_bad := v_bad || ' the floors are not the ones written;';
  end if;

  -- The table is as it was.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname)
    into v_got
    from pg_trigger t where t.tgrelid = 'public.idempotency_keys'::regclass and not t.tgisinternal;
  if v_got is distinct from 'idempotency_keys_updated_at:O,trg_zz_idempotency_keys_guard:O' then
    v_bad := v_bad || format(' idempotency_keys triggers are %s;', coalesce(v_got, 'none'));
  end if;
  if has_table_privilege('anon', 'public.idempotency_keys', 'delete')
     or has_table_privilege('authenticated', 'public.idempotency_keys', 'delete') then
    v_bad := v_bad || ' an API role can delete from idempotency_keys;';
  end if;

  if v_bad <> '' then
    raise exception 's105_postcheck:%', v_bad
      using errcode = '55000', hint = 's105_postcheck';
  end if;
end
$post553$;

reset lock_timeout;
