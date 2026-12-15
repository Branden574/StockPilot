-- 0638_factor_confirm_follows_permission.sql
--
-- THE RULE
--   A factor becomes verified only when the server has written a permission
--   naming that factor and its account in the last few minutes (a row of
--   public.factor_confirm_permissions, made by 0637). The permission is used
--   once: the change that spends it deletes it, in the same statement that
--   checks it. Without such a row the change to verified is refused (42501,
--   hint factor_confirm_permission) and nothing about the factor changes.
--   Whoever writes the change is held to it: the auth server, the table's
--   owner, an administrator, the service role.
--
-- ── WHAT CHANGES ──────────────────────────────────────────────────────────
--   * One new trigger function, public.tg_factor_confirm_permission().
--     SECURITY DEFINER (owner postgres), search_path empty, every name
--     schema-qualified, EXECUTE revoked from PUBLIC, anon, authenticated and
--     service_role (it runs only as a trigger). Definer on purpose: it reads
--     and deletes rows of a table no API role may read. It deletes the
--     permission row of the factor (new.id), for the factor's account
--     (new.user_id), that has not ended (expires_at > now()); if no row was
--     deleted it raises the refusal. It catches nothing: it is meant to
--     refuse, and a failure of its own (a missing table) refuses too.
--   * One new trigger on auth.mfa_factors, trg_aa_factor_confirm_permission:
--     BEFORE UPDATE OF status, FOR EACH ROW, WHEN (the status changes and
--     the new status is verified). BEFORE and named aa, so it runs ahead of
--     any later BEFORE trigger. Enrolment (an insert, always unverified), any
--     other column, a change to unverified, and a delete are not gated.
--   * A comment on the function (only the table's owner may comment on a
--     trigger of an Auth table).
--   No table, column, index, policy or grant changes. No row is written or
--   read-and-rewritten: tier A. The two AFTER recorders of 0572 are not
--   touched; a confirm that passes still writes its one audit row.
--
-- ── WHAT THE FILE ASKS FIRST (preflight) ──────────────────────────────────
-- 55000, hint factor_confirm_preflight, nothing applied, every fault listed:
--   * this role is postgres and holds TRIGGER on auth.mfa_factors;
--   * the non-internal triggers of auth.users and auth.mfa_factors are
--     exactly the census pinned below, in one of two states: state A (before
--     this file) or state B (this file already applied; then the trigger is
--     this file's, with its real condition or an inert `false` condition: the
--     revert state);
--   * the four recording triggers and two recorders of 0572 are as 0572 left
--     them (bodies by md5, definer, search_path, owner, rights, conditions);
--   * the permission table of 0637 is as 0637 made it (owner, columns,
--     constraints, row level security on and not forced, no policy, rights:
--     service_role SELECT, INSERT and DELETE and nothing for anyone else) and holds
--     fewer than 10000 rows (something writing at volume stops the file);
--   * auth.mfa_factors has id and user_id (uuid) and a status whose type has
--     the label verified;
--   * the new function is absent or identical.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on its table: a writer of
-- auth.mfa_factors (the auth server enrolling, challenging or verifying a
-- factor) waits for the hold, milliseconds; readers do not. One Auth table
-- only. CREATE FUNCTION, REVOKE and COMMENT take no table lock. So the
-- prelude takes auth.mfa_factors NOWAIT, retrying up to 40 times with a 50 to
-- 150 ms pause that holds nothing, and no later statement takes a new table
-- lock. lock_timeout 900ms ends the file with 55P03 and nothing applied; run
-- it again.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight.
--   2. The function, its revoke and its comment.
--   3. The NOWAIT lock prelude.
--   4. The trigger (CREATE OR REPLACE TRIGGER, never DROP).
--   5. Post-check (55000, hint factor_confirm_postcheck): the function and
--      its rights, the trigger's type, state, function and condition, the
--      four triggers and two recorders of 0572 unchanged, every other trigger
--      of the two tables as the census.
--   6. reset lock_timeout.
--
-- ── THE CENSUS (the one place to re-pin) ──────────────────────────────────
-- Marked CENSUS-BEGIN / CENSUS-END below. A migration that adds, renames or
-- removes a trigger on one of the two tables changes those lines and nothing
-- else in this file.
--
-- ── RUNNING IT TWICE ──────────────────────────────────────────────────────
-- Safe: the preflight accepts the existing identical function and trigger,
-- the function is replaced with the same text, the trigger with the same
-- definition, and the post-check passes. Nothing changes. After the revert
-- below, running it again re-arms the gate.
--
-- ── REVERT ────────────────────────────────────────────────────────────────
-- A prepared script, not a migration, under the same lock prelude:
--   create or replace trigger trg_aa_factor_confirm_permission
--     before update of status on auth.mfa_factors for each row
--     when (false) execute function public.tg_factor_confirm_permission();
-- This role cannot drop or disable a trigger of a table it does not own, so
-- the trigger stays, inert, in every census. It leaves the function, the
-- 0637 table and its rows. Re-arming is this file (or the same statement with
-- the real condition).

set lock_timeout = '900ms';

-- ═══ 1. Preflight ══════════════════════════════════════════════════════════
do $f_pre$
declare
  v_bad     text := '';
  v_census  text;
  v_want    text;
  v_have    boolean;
  v_txt     text;
  v_rows    bigint;
  v_status  oid;
  v_tbl     oid := to_regclass('public.factor_confirm_permissions');
  r         record;
begin
  if current_user::text <> 'postgres' then
    v_bad := v_bad || format(' this role is %s, not postgres;', current_user);
  end if;
  if not has_table_privilege(current_user, 'auth.mfa_factors', 'TRIGGER') then
    v_bad := v_bad || ' this role has no TRIGGER privilege on auth.mfa_factors;';
  end if;

  -- CENSUS-BEGIN: the non-internal triggers of the two auth tables as
  -- table:name:tgtype:enabled. State A, before this file: the three triggers
  -- auth.users already had and the four recording triggers of 0572. State B:
  -- the same plus this file's trigger (BEFORE UPDATE row: tgtype 19).
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname)
    into v_census
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.oid in (to_regclass('auth.users'), to_regclass('auth.mfa_factors'))
     and not t.tgisinternal;
  v_have := exists (select 1 from pg_trigger t
                     where t.tgrelid = to_regclass('auth.mfa_factors') and t.tgname = 'trg_aa_factor_confirm_permission'
                       and not t.tgisinternal);
  v_want := 'mfa_factors:trg_zz_record_factor_added:5:O mfa_factors:trg_zz_record_factor_removed:9:O mfa_factors:trg_zz_record_factor_verified:17:O users:on_auth_user_before_delete:11:O users:on_auth_user_created:5:O users:on_auth_user_email_updated:17:O users:trg_zz_record_password_change:17:O';
  if v_have then
    v_want := 'mfa_factors:trg_aa_factor_confirm_permission:19:O mfa_factors:trg_zz_record_factor_added:5:O mfa_factors:trg_zz_record_factor_removed:9:O mfa_factors:trg_zz_record_factor_verified:17:O users:on_auth_user_before_delete:11:O users:on_auth_user_created:5:O users:on_auth_user_email_updated:17:O users:trg_zz_record_password_change:17:O';
  end if;
  if v_census is distinct from v_want then
    v_bad := v_bad || format(' the triggers of the two auth tables are not the expected ones (%s);', coalesce(v_census, 'none'));
  end if;
  -- CENSUS-END

  -- State B: the trigger is the one of this file, with its real condition or the inert one.
  if v_have then
    select t.tgtype::text || ':' || (t.tgfoid = to_regprocedure('public.tg_factor_confirm_permission()'))::text || ':'
           || substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) EXECUTE FUNCTION')
      into v_txt
      from pg_trigger t
     where t.tgrelid = to_regclass('auth.mfa_factors') and t.tgname = 'trg_aa_factor_confirm_permission' and not t.tgisinternal;
    if v_txt not in (
         '19:true:(((old.status)::text IS DISTINCT FROM (new.status)::text) AND ((new.status)::text = ''verified''::text))',
         '19:true:false') then
      v_bad := v_bad || ' trg_aa_factor_confirm_permission is not the one of this file;';
    end if;
  end if;

  -- The recorders and triggers of 0572 are as it left them.
  for r in
    select v.fn, v.want, md5(p.prosrc) as got_src, p.prosecdef as got_secdef,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner, coalesce(array_to_string(p.proacl, ','), '') as got_acl
      from (values
        ('tg_record_password_change', '2af83c859781b33ef6ff2c3263c13a79'),
        ('tg_record_factor_change',   'a5ebe8834e71ff0a839cd8ad5dd1892b')
      ) v(fn, want)
      left join pg_proc p on p.oid = to_regprocedure('public.' || v.fn || '()')
  loop
    if r.got_src is distinct from r.want or r.got_secdef is not true or r.got_cfg <> 'search_path=""'
       or r.got_owner is distinct from 'postgres' or r.got_acl <> 'postgres=X/postgres' then
      v_bad := v_bad || format(' %s is not the one 0572 made;', r.fn);
    end if;
  end loop;
  select string_agg(c.relname || ':' || t.tgname || ':' || (select p.proname from pg_proc p where p.oid = t.tgfoid) || ':'
                    || substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) [A-Z]+ FUNCTION'), ' | '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.oid in (to_regclass('auth.users'), to_regclass('auth.mfa_factors')) and not t.tgisinternal
     and t.tgname in ('trg_zz_record_password_change', 'trg_zz_record_factor_added',
                      'trg_zz_record_factor_verified', 'trg_zz_record_factor_removed');
  if v_txt is distinct from 'mfa_factors:trg_zz_record_factor_added:tg_record_factor_change:((new.status)::text = ''verified''::text)'
                         || ' | mfa_factors:trg_zz_record_factor_removed:tg_record_factor_change:((old.status)::text = ''verified''::text)'
                         || ' | mfa_factors:trg_zz_record_factor_verified:tg_record_factor_change:(((old.status)::text IS DISTINCT FROM (new.status)::text) AND (((new.status)::text = ''verified''::text) OR ((old.status)::text = ''verified''::text)))'
                         || ' | users:trg_zz_record_password_change:tg_record_password_change:((old.encrypted_password)::text IS DISTINCT FROM (new.encrypted_password)::text)' then
    v_bad := v_bad || ' the four recording triggers of 0572 are not as it made them;';
  end if;

  -- The permission table of 0637, as it made it.
  if v_tbl is null then
    v_bad := v_bad || ' public.factor_confirm_permissions is missing;';
  else
    select pg_get_userbyid(c.relowner)::text || ':' || c.relkind::text || ':' || c.relrowsecurity::text || ':' || c.relforcerowsecurity::text
      into v_txt from pg_class c where c.oid = v_tbl;
    if v_txt is distinct from 'postgres:r:true:false' then
      v_bad := v_bad || format(' public.factor_confirm_permissions: owner, kind or row level security is not as expected (%s);', v_txt);
    end if;
    select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull::text, ', ' order by a.attnum)
      into v_txt from pg_attribute a where a.attrelid = v_tbl and a.attnum > 0 and not a.attisdropped;
    if v_txt is distinct from 'factor_id uuid true, user_id uuid true, created_at timestamp with time zone true, expires_at timestamp with time zone true' then
      v_bad := v_bad || format(' public.factor_confirm_permissions: the columns are not as expected (%s);', v_txt);
    end if;
    select string_agg(k.conname || ':' || k.contype::text || ':' || k.convalidated::text || ':' || pg_get_constraintdef(k.oid), ' | ' order by k.conname)
      into v_txt from pg_constraint k where k.conrelid = v_tbl;
    if v_txt is distinct from 'factor_confirm_permissions_lifetime:c:true:CHECK (((expires_at > created_at) AND (expires_at <= (created_at + ''00:05:00''::interval)))) | factor_confirm_permissions_pkey:p:true:PRIMARY KEY (factor_id)' then
      v_bad := v_bad || ' public.factor_confirm_permissions: the constraints are not as expected;';
    end if;
    if exists (select 1 from pg_policy p where p.polrelid = v_tbl) then
      v_bad := v_bad || ' public.factor_confirm_permissions has a policy;';
    end if;
    select coalesce(string_agg(g.who || ':' || g.privilege_type, ' ' order by g.who, g.privilege_type), '')
      into v_txt
      from (select case when x.grantee = 0 then 'public' else pg_get_userbyid(x.grantee)::text end as who, x.privilege_type
              from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
             where c.oid = v_tbl and x.grantee <> c.relowner) g;
    if v_txt is distinct from 'service_role:DELETE service_role:INSERT service_role:SELECT' then
      v_bad := v_bad || format(' public.factor_confirm_permissions: the rights are not as expected (%s);', v_txt);
    end if;
    if exists (select 1 from pg_attribute a where a.attrelid = v_tbl and a.attnum > 0 and a.attacl is not null) then
      v_bad := v_bad || ' public.factor_confirm_permissions: a column carries a right of its own;';
    end if;
    -- Live rows are expected (the server writes them before this file); a
    -- table this large means something is writing at volume.
    select count(*) into v_rows from (select 1 from public.factor_confirm_permissions limit 10001) s;
    if v_rows > 10000 then
      v_bad := v_bad || ' public.factor_confirm_permissions holds more than 10000 rows;';
    end if;
  end if;

  -- The columns this file reads.
  select a.atttypid into v_status from pg_attribute a
   where a.attrelid = to_regclass('auth.mfa_factors') and a.attname = 'status' and a.attnum > 0 and not a.attisdropped;
  if v_status is null then
    v_bad := v_bad || ' auth.mfa_factors.status is missing;';
  elsif not exists (select 1 from pg_enum e where e.enumtypid = v_status and e.enumlabel = 'verified') then
    v_bad := v_bad || ' auth.mfa_factors.status has no label verified;';
  end if;
  for r in
    select v.col from (values ('id'), ('user_id')) v(col)
     where not exists (select 1 from pg_attribute a
                        where a.attrelid = to_regclass('auth.mfa_factors') and a.attname = v.col
                          and a.atttypid = 'uuid'::regtype and a.attnum > 0 and not a.attisdropped)
  loop
    v_bad := v_bad || format(' auth.mfa_factors.%s (uuid) is missing;', r.col);
  end loop;

  -- The new function: absent, or identical (a second run).
  for r in
    select md5(p.prosrc) as got_src, p.prosecdef as got_secdef,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner, coalesce(array_to_string(p.proacl, ','), '') as got_acl
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = 'tg_factor_confirm_permission'
  loop
    if r.got_src <> '7f0e6d1ef534058a166b3141a284cd17' or r.got_secdef is not true or r.got_cfg <> 'search_path=""'
       or r.got_owner <> 'postgres' or r.got_acl <> 'postgres=X/postgres' then
      v_bad := v_bad || ' a function public.tg_factor_confirm_permission exists and is not this file''s;';
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'factor_confirm_preflight:%', v_bad using errcode = '55000', hint = 'factor_confirm_preflight';
  end if;
end
$f_pre$;

-- ═══ 2. The function ═══════════════════════════════════════════════════════
create or replace function public.tg_factor_confirm_permission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  -- The delete is the check and the one use in one statement: a second
  -- confirm waits on the row and finds it gone.
  delete from public.factor_confirm_permissions p
   where p.factor_id = new.id and p.user_id = new.user_id and p.expires_at > now();
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'confirming a sign-in method needs the app''s permission'
      using errcode = '42501', hint = 'factor_confirm_permission';
  end if;
  return new;
end;
$$;

revoke all on function public.tg_factor_confirm_permission() from public, anon, authenticated, service_role;

comment on function public.tg_factor_confirm_permission() is
  'BEFORE UPDATE OF status row trigger on auth.mfa_factors: a factor becomes verified only when a permission row '
  '(public.factor_confirm_permissions) names that factor and its account and has not ended; the row is deleted in the '
  'same statement that checks it (one use). Otherwise refuses with 42501, hint factor_confirm_permission. Catches '
  'nothing. SECURITY DEFINER (the permission table is readable by its owner only); runs only as a trigger.';

-- ═══ 3. Lock prelude (see LOCKS above) ═════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there); the lock lasts until the batch commits.
do $f_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only auth.mfa_factors in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $f_lock$;

-- ═══ 4. The trigger ════════════════════════════════════════════════════════
create or replace trigger trg_aa_factor_confirm_permission
  before update of status on auth.mfa_factors
  for each row
  when (old.status::text is distinct from new.status::text and new.status::text = 'verified')
  execute function public.tg_factor_confirm_permission();

-- No comment on a trigger of the auth tables: only their owner may set one.

-- ═══ 5. Post-check ═════════════════════════════════════════════════════════
do $f_post$
declare
  v_bad text := '';
  v_txt text;
  r     record;
begin
  -- The new function, as written.
  select md5(p.prosrc) || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':'
         || pg_get_userbyid(p.proowner) || ':' || coalesce(array_to_string(p.proacl, ','), '')
    into v_txt
    from pg_proc p where p.oid = to_regprocedure('public.tg_factor_confirm_permission()');
  if v_txt is distinct from '7f0e6d1ef534058a166b3141a284cd17:true:search_path="":postgres:postgres=X/postgres' then
    v_bad := v_bad || format(' tg_factor_confirm_permission is not this file''s (%s);', coalesce(v_txt, 'missing'));
  end if;

  -- The new trigger, by name, table, type, state, function and condition.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text || ':'
                    || (select p.proname from pg_proc p where p.oid = t.tgfoid) || ':'
                    || (pg_get_triggerdef(t.oid) like '%BEFORE UPDATE OF status ON auth.mfa_factors FOR EACH ROW WHEN %')::text || ':'
                    || substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) [A-Z]+ FUNCTION'), ' | '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.oid = to_regclass('auth.mfa_factors') and not t.tgisinternal
     and t.tgname = 'trg_aa_factor_confirm_permission';
  if v_txt is distinct from 'mfa_factors:trg_aa_factor_confirm_permission:19:O:tg_factor_confirm_permission:true:(((old.status)::text IS DISTINCT FROM (new.status)::text) AND ((new.status)::text = ''verified''::text))' then
    v_bad := v_bad || format(' the trigger is not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  -- The recorders and triggers of 0572, unchanged.
  for r in
    select v.fn, v.want, md5(p.prosrc) as got_src, p.prosecdef as got_secdef,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner, coalesce(array_to_string(p.proacl, ','), '') as got_acl
      from (values
        ('tg_record_password_change', '2af83c859781b33ef6ff2c3263c13a79'),
        ('tg_record_factor_change',   'a5ebe8834e71ff0a839cd8ad5dd1892b')
      ) v(fn, want)
      left join pg_proc p on p.oid = to_regprocedure('public.' || v.fn || '()')
  loop
    if r.got_src is distinct from r.want or r.got_secdef is not true or r.got_cfg <> 'search_path=""'
       or r.got_owner is distinct from 'postgres' or r.got_acl <> 'postgres=X/postgres' then
      v_bad := v_bad || format(' %s is not the one 0572 made;', r.fn);
    end if;
  end loop;
  select string_agg(c.relname || ':' || t.tgname || ':' || (select p.proname from pg_proc p where p.oid = t.tgfoid) || ':'
                    || substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) [A-Z]+ FUNCTION'), ' | '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.oid in (to_regclass('auth.users'), to_regclass('auth.mfa_factors')) and not t.tgisinternal
     and t.tgname in ('trg_zz_record_password_change', 'trg_zz_record_factor_added',
                      'trg_zz_record_factor_verified', 'trg_zz_record_factor_removed');
  if v_txt is distinct from 'mfa_factors:trg_zz_record_factor_added:tg_record_factor_change:((new.status)::text = ''verified''::text)'
                         || ' | mfa_factors:trg_zz_record_factor_removed:tg_record_factor_change:((old.status)::text = ''verified''::text)'
                         || ' | mfa_factors:trg_zz_record_factor_verified:tg_record_factor_change:(((old.status)::text IS DISTINCT FROM (new.status)::text) AND (((new.status)::text = ''verified''::text) OR ((old.status)::text = ''verified''::text)))'
                         || ' | users:trg_zz_record_password_change:tg_record_password_change:((old.encrypted_password)::text IS DISTINCT FROM (new.encrypted_password)::text)' then
    v_bad := v_bad || ' the four recording triggers of 0572 are not as it made them;';
  end if;

  -- Every other trigger of the two tables is the census (CENSUS-BEGIN above).
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.oid in (to_regclass('auth.users'), to_regclass('auth.mfa_factors')) and not t.tgisinternal;
  if v_txt is distinct from 'mfa_factors:trg_aa_factor_confirm_permission:19:O mfa_factors:trg_zz_record_factor_added:5:O mfa_factors:trg_zz_record_factor_removed:9:O mfa_factors:trg_zz_record_factor_verified:17:O users:on_auth_user_before_delete:11:O users:on_auth_user_created:5:O users:on_auth_user_email_updated:17:O users:trg_zz_record_password_change:17:O' then
    v_bad := v_bad || format(' the triggers of the two auth tables are not the expected ones (%s);', coalesce(v_txt, 'none'));
  end if;

  if v_bad <> '' then
    raise exception 'factor_confirm_postcheck:%', v_bad using errcode = '55000', hint = 'factor_confirm_postcheck';
  end if;
end
$f_post$;

reset lock_timeout;
