-- 0544_customer_users_server_stamps.sql
--
-- A portal user's invitation and acceptance times, and the customer and the
-- account a customer_users row joins, are recorded by the server (docket
-- S64). One function, one trigger, two comments. No row, table, view, rule
-- (policy) or table privilege is created or changed.
--
-- A customer_users row maps one account (user_id) to one B2B customer
-- (customer_id) of one organization. Two of its columns are times the portal
-- relies on: invited_at (when the organization invited the account) and
-- accepted_at (when the account first opened the portal for that customer;
-- resolvePortalContext in apps/web/src/server/services/portal.ts stamps it
-- with the service-role client).
--
-- ── THE RULE ──────────────────────────────────────────────────────────────
-- A BEFORE INSERT OR UPDATE row trigger (trg_customer_users_server_stamps)
-- holds, for every writer that is not the service role or a direct database
-- connection (current_user other than service_role, postgres or
-- supabase_admin; the list is an allowlist, so any other role is held):
--   INSERT  accepted_at is null and invited_at is the database's now(),
--           whatever the statement named;
--   UPDATE  accepted_at, invited_at, user_id and customer_id keep their
--           values; a statement that would change any of them is refused
--           (42501, hint customer_users_server_managed) and writes nothing.
--           A statement that names a column with the value it already holds
--           is not a change.
-- DELETE is not touched. email and invited_by are not held. Who may write a
-- row at all stays the table's rules (customer_users_write: a manager, or a
-- member holding customers:manage, of the customer's organization); the
-- table privileges are another item's (the privilege clean-up).
-- current_user is the writer because the function is SECURITY INVOKER
-- (0218 and 0309 decided and measured: PostgREST sets it per request to the
-- token's role; migrations, pgTAP and operator SQL connect as postgres or
-- supabase_admin).
--
-- Writers kept working (every writer in the app and the database): the invite
-- (CustomersService.inviteUser, a member's own client, upsert of
-- customer_id, user_id, email, invited_by on conflict (customer_id, user_id):
-- the insert half takes the database's times, the update half repeats the
-- two key columns and names neither time); removeUser (delete); the portal's
-- acceptance stamp (service role, filtered on accepted_at is null); account
-- deletion (the user_id key's ON DELETE CASCADE, a delete) and the
-- invited_by key's ON DELETE SET NULL (runs as the table owner, and invited_by
-- is not held). No database function writes the table; the phone only reads
-- a count.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   0. Preflight (55000, hint s64_preflight, nothing applied) unless: the
--      table is an ordinary table with RLS on and the six columns this file
--      reads (names, types, nullability, the invited_at default); its two
--      rules are the ones it was written against (deparsed text, in a block
--      that is always undone, search_path pinned inside it); it carries no
--      trigger; and the function name is free (a second run stops here).
--   1. Lock prelude (LOCKS).
--   2. The function (EXECUTE revoked from PUBLIC and every API role; a
--      trigger runs it regardless).
--   3. CREATE OR REPLACE TRIGGER; comments.
--   4. Post-check (55000, hint s64_postcheck, nothing applied): the function's
--      body, security mode, owner, search_path and EXECUTE facts; exactly
--      one trigger on the table, the pinned one, enabled, BEFORE INSERT OR
--      UPDATE FOR EACH ROW, running the function; the two rules unchanged.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE OR REPLACE FUNCTION, REVOKE and COMMENT take no table lock; creating
-- the trigger takes SHARE ROW EXCLUSIVE on public.customer_users until the
-- file commits (milliseconds): reads go on, a write to the table waits. No
-- rule statement runs, so supautils takes no lock on auth, storage or
-- realtime tables; the trigger is never dropped. The preflight reads one more
-- table, public.customers, ACCESS SHARE, to deparse the two rules (in a block
-- that is always undone, so no lock outlives it): if customers is held ACCESS
-- EXCLUSIVE the file ends at the 900 ms cap with 55P03, applying nothing. The prelude takes the one
-- lock first, NOWAIT, 40 tries 50 to 150 ms apart with nothing held between
-- tries, so the file never queues behind a long writer; after the 40th busy
-- try it raises 55P03 and nothing is applied. lock_timeout 900ms bounds
-- anything unforeseen. Proof: the lock footprint script in
-- scripts/db-concurrency (the file named for this one).
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s64_preflight: drift, or a second run; nothing applied.
-- 55000 hint s64_postcheck: the file did not leave the intended state;
--   nothing applied.
-- 55P03: the table stayed busy (or the 900 ms cap); run it again.
-- The rule's own refusal is 42501, never 40001 or 40P01 (PostgREST retries
-- those forever).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre544$
declare
  v_bad text := '';
  v_cols text;
  v_pol text;
  v_kind "char";
  v_rls boolean;
begin
  select c.relkind, c.relrowsecurity into v_kind, v_rls
    from pg_class c where c.oid = to_regclass('public.customer_users');
  if v_kind is distinct from 'r' or v_rls is distinct from true then
    v_bad := v_bad || ' customer_users.table drifted (not an ordinary table with row security on);';
  end if;

  select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text
                    || ':' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-'),
                    ',' order by a.attnum)
    into v_cols
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = to_regclass('public.customer_users') and a.attnum > 0 and not a.attisdropped;
  if v_cols is distinct from 'customer_id:uuid:true:-,user_id:uuid:true:-,email:text:true:-,invited_by:uuid:false:-,'
                          || 'invited_at:timestamp with time zone:true:now(),accepted_at:timestamp with time zone:false:-' then
    v_bad := v_bad || format(' customer_users.columns drifted (found %s);', coalesce(v_cols, 'none'));
  end if;

  -- The table's rules, deparsed in a block that is always undone with
  -- search_path pinned inside it, so the text does not depend on the
  -- session's search_path. Variables keep their values when it is undone.
  v_pol := null;
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_pol
      from pg_policy pol
     where pol.polrelid = to_regclass('public.customer_users');
    raise exception using errcode = 'XX511', message = 'undo';
  exception when sqlstate 'XX511' then
    null;
  end;
  if v_pol is distinct from
       'customer_users_select|r|true|public|(EXISTS ( SELECT 1' || E'\n' ||
       '   FROM customers cu' || E'\n' ||
       '  WHERE ((cu.id = customer_users.customer_id) AND ( SELECT is_org_member(cu.organization_id) AS is_org_member))))|-'
       || E'\n' ||
       'customer_users_write|*|true|public|(EXISTS ( SELECT 1' || E'\n' ||
       '   FROM customers cu' || E'\n' ||
       '  WHERE ((cu.id = customer_users.customer_id) AND (( SELECT has_org_role(cu.organization_id, ''manager''::text) AS has_org_role)'
       ' OR ( SELECT has_permission(cu.organization_id, ''customers:manage''::text) AS has_permission)))))|(EXISTS ( SELECT 1' || E'\n' ||
       '   FROM customers cu' || E'\n' ||
       '  WHERE ((cu.id = customer_users.customer_id) AND (( SELECT has_org_role(cu.organization_id, ''manager''::text) AS has_org_role)'
       ' OR ( SELECT has_permission(cu.organization_id, ''customers:manage''::text) AS has_permission)))))' then
    v_bad := v_bad || format(' customer_users.rules drifted (not the ones this file was written against: %s);', coalesce(v_pol, 'none'));
  end if;

  -- No trigger on the table yet (the census), and the name is free.
  if exists (select 1 from pg_trigger t
              where t.tgrelid = to_regclass('public.customer_users') and not t.tgisinternal) then
    v_bad := v_bad || format(' customer_users.triggers exists (%s);',
                             (select string_agg(t.tgname, ',' order by t.tgname collate "C") from pg_trigger t
                               where t.tgrelid = to_regclass('public.customer_users') and not t.tgisinternal));
  end if;
  if to_regprocedure('public.tg_customer_users_server_stamps()') is not null
     or exists (select 1 from pg_proc p
                 where p.pronamespace = 'public'::regnamespace and p.proname = 'tg_customer_users_server_stamps') then
    v_bad := v_bad || ' public.tg_customer_users_server_stamps exists;';
  end if;

  if v_bad <> '' then
    raise exception 's64_preflight:%', v_bad using errcode = '55000', hint = 's64_preflight';
  end if;
end
$pre544$;

-- ═══ 1. Lock prelude (see LOCKS) ═══════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the lock lasts until the batch commits.
do $lock544$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.customer_users in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock544$;

-- ═══ 2. The function ═══════════════════════════════════════════════════════
create or replace function public.tg_customer_users_server_stamps()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  -- The service-role client and direct connections write what they name.
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- A new mapping is invited now and not yet accepted.
    new.accepted_at := null;
    new.invited_at := now();
    return new;
  end if;

  if new.accepted_at is distinct from old.accepted_at
     or new.invited_at is distinct from old.invited_at
     or new.user_id is distinct from old.user_id
     or new.customer_id is distinct from old.customer_id then
    raise exception 'A portal user''s invitation and acceptance are recorded by StockPilot.'
      using errcode = '42501', hint = 'customer_users_server_managed';
  end if;
  return new;
end;
$$;

-- EXECUTE decided here: none of PUBLIC, anon, authenticated, service_role (a
-- trigger runs its function without the writer holding EXECUTE).
revoke all on function public.tg_customer_users_server_stamps() from public, anon, authenticated, service_role;

-- ═══ 3. The trigger ════════════════════════════════════════════════════════
-- CREATE OR REPLACE TRIGGER, never DROP TRIGGER (see LOCKS).
create or replace trigger trg_customer_users_server_stamps
  before insert or update on public.customer_users
  for each row execute function public.tg_customer_users_server_stamps();

comment on function public.tg_customer_users_server_stamps() is
  'BEFORE INSERT OR UPDATE on customer_users. For any writer that is not service_role, postgres or '
  'supabase_admin (current_user; SECURITY INVOKER): INSERT sets accepted_at to null and invited_at to now(); '
  'UPDATE refuses a change of accepted_at, invited_at, user_id or customer_id with 42501, hint '
  'customer_users_server_managed. email and invited_by are not held. The portal stamps accepted_at with the '
  'service-role client.';

comment on trigger trg_customer_users_server_stamps on public.customer_users is
  'Server-recorded stamps: a mapping''s invitation time, acceptance time, account and customer are set by the '
  'server (service_role, postgres, supabase_admin write what they name). Never drop or disable; the prepared '
  'revert neutralises it with WHEN (false).';

-- ═══ 4. Post-check ═════════════════════════════════════════════════════════
do $post544$
declare
  v_bad  text := '';
  v_trig text;
begin
  if not exists (select 1 from pg_proc p
                  where p.oid = to_regprocedure('public.tg_customer_users_server_stamps()')
                    and md5(p.prosrc) = '2c8cfbd9248d5a811f681f9b6726f7ad'
                    and not p.prosecdef
                    and p.proconfig = array['search_path=public, pg_temp']
                    and pg_get_userbyid(p.proowner) = 'postgres'
                    and p.prorettype = 'pg_catalog.trigger'::regtype
                    and not exists (select 1
                                      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                     where a.grantee = 0
                                        or a.grantee in (select o.oid from pg_roles o
                                                          where o.rolname in ('anon', 'authenticated', 'service_role')))) then
    v_bad := v_bad || ' public.tg_customer_users_server_stamps() drifted;';
  end if;

  select string_agg(t.tgname || ':' || t.tgenabled::text || ':' || t.tgtype::text || ':' || (t.tgqual is null)::text
                    || ':' || coalesce(nullif(t.tgattr::text, ''), '-') || ':' || n.nspname || '.' || p.proname,
                    ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    join pg_namespace n on n.oid = p.pronamespace
   where t.tgrelid = 'public.customer_users'::regclass and not t.tgisinternal;
  if v_trig is distinct from 'trg_customer_users_server_stamps:O:23:true:-:public.tg_customer_users_server_stamps' then
    v_bad := v_bad || format(' triggers drifted (found %s);', coalesce(v_trig, 'none'));
  end if;

  if (select count(*) from pg_policy where polrelid = 'public.customer_users'::regclass) <> 2 then
    v_bad := v_bad || ' customer_users.rules drifted;';
  end if;

  if v_bad <> '' then
    raise exception 's64_postcheck:%', v_bad using errcode = '55000', hint = 's64_postcheck';
  end if;
end;
$post544$;

reset lock_timeout;
