-- 0572_sign_in_changes_recorded_by_the_database.sql
--
-- A change of an account's password, and a verified authenticator added to or
-- removed from an account, leaves one audit row written by the database, in
-- the transaction of the change, whichever client made it (docket S92).
-- Triggers and functions only: no stored row of any table changes, by this
-- file or by the functions it creates (the recorders only insert audit rows),
-- and no rule, grant or existing trigger changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (the first block): this role holds TRIGGER on auth.users and
--    on auth.mfa_factors, the columns the recorders read exist, the helper
--    public._account_audit_organization(uuid) is as 0550 made it, audit_logs
--    is owned by this role with row level security on (not forced) and no
--    rule other than SELECT, the new names are free, and the two auth tables
--    carry exactly the triggers pinned in THE CENSUS below. Else 55000 (hint
--    s92_preflight), nothing applied. A second run stops here too.
-- 1. Two recorders, each run only as a trigger:
--      public.tg_record_password_change()   per row, update of
--                                           auth.users.encrypted_password
--      public.tg_record_factor_change()     per row, insert / update /
--                                           delete of auth.mfa_factors
--    Events written (the database's own names; the web's own rows for the
--    same changes keep their names, see 3):
--      auth_user.password.changed   the stored password value of an account
--                                   changed (a change, a reset, a set made
--                                   by an administrator, the platform's
--                                   console)
--      auth_factor.enrolled         a factor became verified (an insert
--                                   already verified, or its status moved to
--                                   verified)
--      auth_factor.unenrolled       a verified factor was removed (its row
--                                   deleted, or its status left verified)
--    One audit row per change. The row is the same shape the earlier
--    database recorders write (0467, 0562):
--      organization_id   public._account_audit_organization(account): the
--                        account's default organization when it is an
--                        accepted membership, else its oldest accepted
--                        membership, else null (an Act-as seat never counts)
--      user_id           the account (its profile), null when it has none
--      created_at        the transaction time of the change
--      metadata          entity_type 'user', entity_id and target_user_id
--                        (the account), warehouse_id null, before null,
--                        after null, reason null, source 'database',
--                        made_as ('auth_server' when the auth server made
--                        the write, else 'direct'), aal null; a factor row
--                        adds factor_id and factor_type.
--    No secret: the password value is read by the trigger's condition only
--    and no part of it, of a factor's secret or of its credential is ever
--    copied. Only a verified factor is recorded: a factor that was never
--    verified (a started set-up) writes nothing, whether it is later deleted
--    or not. A factor removed because its account was removed writes
--    nothing (the account is gone). SECURITY DEFINER, owned by the role
--    running this file, search_path empty, every name schema-qualified:
--    audit_logs takes inserts from its owner only. EXECUTE is revoked from
--    PUBLIC, anon, authenticated and service_role: they run only as
--    triggers.
-- 2. Four triggers, all CREATE OR REPLACE TRIGGER, AFTER, FOR EACH ROW,
--    named trg_zz_record_*: on auth.users (when encrypted_password changes),
--    on auth.mfa_factors (insert of a verified factor; update that moves the
--    status to or from verified; delete of a verified factor).
-- 3. The web's own rows ('user.password.changed', 'user.password.reset_completed',
--    'mfa.enrolled', 'mfa.unenrolled') are not changed and not folded: they
--    keep their names, their fields and the readers that count them, and
--    carry detail the database does not have (which flow, what was revoked).
--    The database rows carry their own event names and metadata.source
--    'database'; a change made through the web leaves both rows, a change
--    made any other way leaves the database's. The fold of 0467 / 0562 is
--    not touched.
-- 4. THE RECORDERS NEVER FAIL THE AUTH SERVER'S WRITE. Each recorder's body
--    runs inside one exception block: any error raised while finding the
--    organization or writing the audit row is caught, the audit row of that
--    change is not written, and the loss is made visible by one server log
--    line (severity LOG, always written) that starts with the fixed marker
--      account_audit_recorder_lost
--    followed by event=<event name> and sqlstate=<code>. The line names no
--    account, no value and no message text. A monitor reads the database's
--    log stream (the Postgres log of the project) for that marker; one line
--    is one change that has no database row. Errors the server cancels on
--    its own (statement time out, cancel request) are not caught: they
--    cancel the whole statement as for any other trigger.
-- 5. Post-check (the last block): all of it is this file's, or 55000.
--
-- ── THE CENSUS (the one place to re-pin) ───────────────────────────────────
-- The preflight's list of the triggers the two auth tables carry before this
-- file, marked CENSUS-BEGIN / CENSUS-END below. A migration that adds,
-- renames or removes a trigger on one of the two tables changes that list
-- and nothing else in this file. The post-check compares the tables' other
-- triggers with what the preflight saw, so it needs no list of its own.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- The two recorders: REVOKE ALL FROM PUBLIC, anon, authenticated,
-- service_role (owner only). No grant on any table changes.
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- Nobody is refused anything. The auth server's writes are not refused or
-- delayed by a failing recorder (see 4).
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on its table: writers of
-- auth.users and auth.mfa_factors wait for the hold (milliseconds), readers
-- do not. CREATE FUNCTION, REVOKE and COMMENT take no table lock. So the
-- prelude takes the two tables NOWAIT, retrying up to 40 times with a 50 to
-- 150 ms pause that holds nothing, and no later statement takes a new table
-- lock. lock_timeout 900ms ends the file with 55P03 and nothing applied; run
-- it again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: two functions and four triggers created. No row written by the
-- file. Revert: a prepared script that makes every new trigger's WHEN false
-- (a trigger is never dropped) and leaves the audit rows already written.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $s92_pre$
declare
  v_bad    text := '';
  v_census text;
  r        record;
begin
  -- This role may create triggers on the two auth tables.
  if not has_table_privilege(current_user, 'auth.users', 'TRIGGER') then
    v_bad := v_bad || ' this role has no TRIGGER privilege on auth.users;';
  end if;
  if not has_table_privilege(current_user, 'auth.mfa_factors', 'TRIGGER') then
    v_bad := v_bad || ' this role has no TRIGGER privilege on auth.mfa_factors;';
  end if;

  -- The new names are free (a second run is refused here).
  for r in
    select p.oid::regprocedure::text as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('tg_record_password_change', 'tg_record_factor_change')
  loop
    v_bad := v_bad || format(' function %s exists already;', r.sig);
  end loop;
  for r in
    select c.relname, t.tgname
      from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where t.tgname in ('trg_zz_record_password_change', 'trg_zz_record_factor_added',
                        'trg_zz_record_factor_verified', 'trg_zz_record_factor_removed')
       and not t.tgisinternal
  loop
    v_bad := v_bad || format(' trigger %s on %s exists already;', r.tgname, r.relname);
  end loop;

  -- CENSUS-BEGIN: the non-internal triggers of the two auth tables, as
  -- table:name:tgtype:enabled, before this file.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname)
    into v_census
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.oid in (to_regclass('auth.users'), to_regclass('auth.mfa_factors'))
     and not t.tgisinternal;
  if v_census is distinct from 'users:on_auth_user_before_delete:11:O users:on_auth_user_created:5:O users:on_auth_user_email_updated:17:O' then
    v_bad := v_bad || format(' the triggers of the two auth tables are not the expected ones (%s);', coalesce(v_census, 'none'));
  end if;
  -- CENSUS-END
  perform set_config('s92.census', coalesce(v_census, ''), true);

  -- The columns the recorders and their conditions read.
  for r in
    select v.tbl, v.col
      from (values
        ('auth.users', 'id'), ('auth.users', 'encrypted_password'),
        ('auth.mfa_factors', 'id'), ('auth.mfa_factors', 'user_id'),
        ('auth.mfa_factors', 'status'), ('auth.mfa_factors', 'factor_type'),
        ('public.audit_logs', 'organization_id'), ('public.audit_logs', 'user_id'),
        ('public.audit_logs', 'event'), ('public.audit_logs', 'metadata'),
        ('public.user_profiles', 'id')
      ) v(tbl, col)
     where not exists (select 1 from pg_attribute a
                        where a.attrelid = to_regclass(v.tbl) and a.attname = v.col
                          and a.attnum > 0 and not a.attisdropped)
  loop
    v_bad := v_bad || format(' column %s.%s is missing;', r.tbl, r.col);
  end loop;

  -- The helper is as 0550 made it.
  if not exists (select 1 from pg_proc p
                  where p.oid = to_regprocedure('public._account_audit_organization(uuid)')
                    and md5(p.prosrc) = '604b5976ebdcd54bc20a1a9fa42f0145'
                    and p.prosecdef
                    and p.proconfig = array['search_path=""']
                    and pg_get_userbyid(p.proowner) = 'postgres') then
    v_bad := v_bad || ' public._account_audit_organization(uuid) is not the one 0550 made;';
  end if;

  -- audit_logs takes inserts from its owner, which is this role.
  select c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner)::text as owner
    into r
    from pg_class c
   where c.oid = to_regclass('public.audit_logs');
  if not found then
    v_bad := v_bad || ' public.audit_logs is missing;';
  elsif r.owner <> 'postgres' or r.owner <> current_user::text or not r.relrowsecurity or r.relforcerowsecurity then
    v_bad := v_bad || format(' public.audit_logs is not as expected (owner %s, this role %s, row level security %s, forced %s);',
                             r.owner, current_user::text, r.relrowsecurity, r.relforcerowsecurity);
  end if;
  if (select count(*) from pg_policy pol
       where pol.polrelid = to_regclass('public.audit_logs') and pol.polcmd <> 'r') <> 0 then
    v_bad := v_bad || ' public.audit_logs has a rule other than SELECT;';
  end if;

  if v_bad <> '' then
    raise exception 's92_preflight:%', v_bad using errcode = '55000', hint = 's92_preflight';
  end if;
end
$s92_pre$;

-- ═══ Lock prelude (see LOCKS above) ════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there); the locks last until the batch commits.
do $s92_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only auth.users, auth.mfa_factors in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $s92_lock$;

-- ═══ 1. The recorders ══════════════════════════════════════════════════════
create function public.tg_record_password_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Everything sits in one exception block: the auth server's own write is
  -- never failed by this recorder. A loss is one log line, see the file head.
  begin
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    values (
      public._account_audit_organization(new.id),
      (select p.id from public.user_profiles p where p.id = new.id),
      'auth_user.password.changed',
      jsonb_build_object(
        'entity_type',    'user',
        'entity_id',      new.id,
        'warehouse_id',   null,
        'before',         null,
        'after',          null,
        'reason',         null,
        'source',         'database',
        'made_as',        case when session_user = 'supabase_auth_admin' then 'auth_server' else 'direct' end,
        'aal',            null,
        'target_user_id', new.id
      )
    );
  exception when others then
    raise log 'account_audit_recorder_lost event=% sqlstate=%', 'auth_user.password.changed', sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.tg_record_password_change() from public, anon, authenticated, service_role;

create function public.tg_record_factor_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event   text;
  v_user    uuid;
  v_factor  uuid;
  v_type    text;
begin
  begin
    -- Which change this is, from the row the trigger's condition passed.
    if tg_op = 'INSERT' then
      v_event := 'auth_factor.enrolled';
      v_user := new.user_id; v_factor := new.id; v_type := new.factor_type::text;
    elsif tg_op = 'UPDATE' then
      v_event := case when new.status::text = 'verified' then 'auth_factor.enrolled' else 'auth_factor.unenrolled' end;
      v_user := new.user_id; v_factor := new.id; v_type := new.factor_type::text;
    else
      v_event := 'auth_factor.unenrolled';
      v_user := old.user_id; v_factor := old.id; v_type := old.factor_type::text;
      -- A factor removed with its account: the account is gone, nothing to say.
      if not exists (select 1 from auth.users u where u.id = v_user) then
        return null;
      end if;
    end if;

    insert into public.audit_logs (organization_id, user_id, event, metadata)
    values (
      public._account_audit_organization(v_user),
      (select p.id from public.user_profiles p where p.id = v_user),
      v_event,
      jsonb_build_object(
        'entity_type',    'user',
        'entity_id',      v_user,
        'warehouse_id',   null,
        'before',         null,
        'after',          null,
        'reason',         null,
        'source',         'database',
        'made_as',        case when session_user = 'supabase_auth_admin' then 'auth_server' else 'direct' end,
        'aal',            null,
        'target_user_id', v_user,
        'factor_id',      v_factor,
        'factor_type',    v_type
      )
    );
  exception when others then
    raise log 'account_audit_recorder_lost event=% sqlstate=%', coalesce(v_event, 'auth_factor'), sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.tg_record_factor_change() from public, anon, authenticated, service_role;

-- ═══ 2. The triggers ═══════════════════════════════════════════════════════
create or replace trigger trg_zz_record_password_change
  after update of encrypted_password on auth.users
  for each row
  when (old.encrypted_password is distinct from new.encrypted_password)
  execute function public.tg_record_password_change();

create or replace trigger trg_zz_record_factor_added
  after insert on auth.mfa_factors
  for each row
  when (new.status::text = 'verified')
  execute function public.tg_record_factor_change();

create or replace trigger trg_zz_record_factor_verified
  after update of status on auth.mfa_factors
  for each row
  when (old.status::text is distinct from new.status::text
        and (new.status::text = 'verified' or old.status::text = 'verified'))
  execute function public.tg_record_factor_change();

create or replace trigger trg_zz_record_factor_removed
  after delete on auth.mfa_factors
  for each row
  when (old.status::text = 'verified')
  execute function public.tg_record_factor_change();

-- ═══ 3. Comments ═══════════════════════════════════════════════════════════
comment on function public.tg_record_password_change() is
  'AFTER UPDATE row trigger on auth.users: when the stored password value changes, writes one audit row '
  '(auth_user.password.changed) in the same transaction: the account, its audit organization, source database, '
  'made_as; never the value or any part of it. Never fails the write that fired it: an error is caught and logged '
  'with the marker account_audit_recorder_lost. SECURITY DEFINER (audit_logs takes inserts from its owner only); '
  'runs only as a trigger.';

comment on function public.tg_record_factor_change() is
  'AFTER row trigger on auth.mfa_factors: writes one audit row when a factor becomes verified (auth_factor.enrolled) '
  'and one when a verified factor is removed or leaves verified (auth_factor.unenrolled), in the same transaction: '
  'the account, its audit organization, factor id and type, source database, made_as; no secret. A factor removed '
  'with its account writes nothing. Never fails the write that fired it: an error is caught and logged with the '
  'marker account_audit_recorder_lost. SECURITY DEFINER; runs only as a trigger.';

-- No comment on a trigger of the auth tables: only their owner may set one.

-- ═══ 4. Post-check ═════════════════════════════════════════════════════════
do $s92_post$
declare
  v_bad   text := '';
  v_txt   text;
  r       record;
begin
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
      v_bad := v_bad || format(' %s is not this file''s (md5 %s, definer %s, %s, owner %s, grants %s);',
                               r.fn, r.got_src, r.got_secdef, r.got_cfg, r.got_owner, r.got_acl);
    end if;
  end loop;

  -- The helper is as the preflight saw it.
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public._account_audit_organization(uuid)'))
       is distinct from '604b5976ebdcd54bc20a1a9fa42f0145' then
    v_bad := v_bad || ' the audit organization helper changed;';
  end if;

  -- The four new triggers, by name, table, type, state and condition.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text || ':'
                    || (select p.proname from pg_proc p where p.oid = t.tgfoid) || ':'
                    || substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) [A-Z]+ FUNCTION'), ' | '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.oid in (to_regclass('auth.users'), to_regclass('auth.mfa_factors')) and not t.tgisinternal
     and t.tgname in ('trg_zz_record_password_change', 'trg_zz_record_factor_added',
                      'trg_zz_record_factor_verified', 'trg_zz_record_factor_removed');
  if v_txt is distinct from 'mfa_factors:trg_zz_record_factor_added:5:O:tg_record_factor_change:((new.status)::text = ''verified''::text)'
                         || ' | mfa_factors:trg_zz_record_factor_removed:9:O:tg_record_factor_change:((old.status)::text = ''verified''::text)'
                         || ' | mfa_factors:trg_zz_record_factor_verified:17:O:tg_record_factor_change:(((old.status)::text IS DISTINCT FROM (new.status)::text) AND (((new.status)::text = ''verified''::text) OR ((old.status)::text = ''verified''::text)))'
                         || ' | users:trg_zz_record_password_change:17:O:tg_record_password_change:((old.encrypted_password)::text IS DISTINCT FROM (new.encrypted_password)::text)' then
    v_bad := v_bad || format(' the triggers are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  -- Every other trigger of the two tables is as the preflight saw it.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.oid in (to_regclass('auth.users'), to_regclass('auth.mfa_factors')) and not t.tgisinternal
     and t.tgname not in ('trg_zz_record_password_change', 'trg_zz_record_factor_added',
                          'trg_zz_record_factor_verified', 'trg_zz_record_factor_removed');
  if coalesce(v_txt, '') is distinct from coalesce(current_setting('s92.census', true), '') then
    v_bad := v_bad || ' the other triggers of the two auth tables changed;';
  end if;

  if v_bad <> '' then
    raise exception 's92_postcheck:%', v_bad using errcode = '55000', hint = 's92_postcheck';
  end if;
end
$s92_post$;

reset lock_timeout;
