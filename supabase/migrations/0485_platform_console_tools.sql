-- 0485_platform_console_tools.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- The database half of the platform console's next tools (security tools part
-- 5, stage 5, releases S5-R2a and S5-R2b, design 3.1 and 3.2), and the
-- platform audit words those tools and the later ones (S5-R2c, T13) will
-- record, so that no second change of the audit check is needed for them. No
-- tool uses any of it yet: the web half of each tool comes with its own
-- release.
--
-- WHAT IT ADDS
--   1. public.admin_list_user_sessions(p_user_id uuid): one account's Auth
--      sessions, for the console's read-only view of a member (T1). Today
--      nothing can list another account's sessions: list_my_sessions() (0213,
--      0214) answers only the signed-in account's own. The same eight columns,
--      of the same types, as list_my_sessions() gives a member about their
--      own sessions: id (the session's id, which the console needs to end one
--      with admin_revoke_session), user_agent, ip (the address as text, no
--      prefix length), created_at, refreshed_at, aal (the sign-in level, as
--      text), not_after, custom_name (the member's own name for the device,
--      from public.user_session_names). Nothing else of the session row, and
--      nothing of auth.refresh_tokens: no token, no token hash, no key.
--      Newest activity first (the last refresh, else the sign-in: what the
--      Active sessions page shows as "last active"), then the session id; at
--      most 50 rows. The order differs from list_my_sessions() on purpose: a
--      session never refreshed ranks by its sign-in time, so a new session
--      is never pushed below the cap. A null or unknown account: no rows.
--      STABLE.
--   2. public.admin_revoke_session(p_session_id uuid, p_user_id uuid)
--      returns uuid: ends ONE Auth session, for the console's "end this
--      session" (T2). Modelled on admin_revoke_user_sessions() (0308), which
--      ends every session of one account: it deletes the auth.sessions row
--      whose id is p_session_id ONLY when it belongs to p_user_id, and
--      returns that account; null when nothing was deleted (no such
--      session, already ended, a session of another account, or a null in
--      either argument). The check and the delete are one statement. No
--      other session of that account or of any other account is touched.
--      What the delete takes with it is Auth's own schema, not this
--      function: the foreign keys that point at auth.sessions(id) are all ON
--      DELETE CASCADE (read on the local stack; the three 0475 names, the
--      first of them the one 0308 relies on; the preflight below checks
--      the refresh tokens' one): the session's auth.refresh_tokens rows (so
--      it can never be refreshed again: its next refresh fails), its
--      auth.mfa_amr_claims rows and its public.user_session_names row.
--      Exactly what 0308's delete does for every session of an account. An
--      access token already issued for the session stays valid until it
--      expires (Auth's own server answers session_not_found for it from now
--      on, but a check of the token alone cannot know): the web tells the
--      account's devices through its own broadcast (broadcastEndedSessions),
--      as for 0308. Rows elsewhere that name the session's id without a
--      foreign key (sign_in_alerts.session_id, passkey_challenges.session_id,
--      platform_auto_responses.target_session_id) are not touched.
--   Both functions: SECURITY DEFINER (owned by the role migrations run as,
--   as 0308's), search_path pg_catalog, pg_temp with every name qualified,
--   plpgsql (so creating them reads and locks no table), lock_timeout 2s (a
--   wait ends with 55P03 and nothing is read or deleted), not STRICT (the
--   null checks are in the bodies, after the second lock). EXECUTE:
--   service_role only; PUBLIC, anon and authenticated hold nothing. A second
--   lock in each body refuses a caller whose role setting is authenticated
--   or anon (42501, admin_list_user_sessions_not_allowed and
--   admin_revoke_session_not_allowed), so a grant that slipped would still
--   read and end nothing (the 0477 to 0484 form). No body names a membership
--   helper or the signed-in account, so security_invariants INV-25 would name
--   either if EXECUTE ever reached authenticated.
--   3. public.platform_admin_audit's action check (the platform console's
--      fixed list of audit words) is dropped and added again, by 0476's
--      pattern, with every word it accepted (the fourteen 0476 left, pinned
--      by the preflight) plus twenty-two:
--        S5-R2b (design 3.2, T2 to T6):
--          user_sessions_ended          T2: one session, or all of an account's, ended
--          user_password_reset_forced   T3: signed out everywhere, old password stopped
--          api_key_paused               T4: one API key paused
--          api_key_released             T4's undo (and the sweep's timed release)
--          api_key_revoked_by_platform  T5: one API key revoked
--          org_mfa_required             T6: an organization's authenticator rule raised
--          org_mfa_requirement_restored T6's undo: the policy before it put back (the
--                                       design names no word for it)
--        S5-R2c (design 3.2, T7 to T12):
--          org_form_closed              T7: a public order or return form closed
--          org_form_reopened            T7's undo
--          user_sign_in_method_removed  T8: an authenticator, passkey or recovery codes removed
--          org_webhooks_paused          T9: an organization's webhooks paused
--          org_webhooks_released        T9's undo
--          org_signed_out               T10: everyone in an organization signed out
--          org_locked_down              T11: the lockdown (each part records its own word too)
--          org_lockdown_released        T11's undo, "Release lockdown" (the design names
--                                       no word for it; each part's undo records its own)
--          member_notified              T12: the note to a member, sent
--        After S5-R3b (design 3.2, T13):
--          limiter_family_tightened     T13: one endpoint family's limit halved for an hour
--          limiter_family_restored      T13's undo, the lift (the design names no word
--                                       for it)
--        The held files' console presses (part 6b, migration 0483; written
--        today only to the held file's own history, held_upload_events):
--          held_file_released           Release
--          held_file_removed            Remove
--        Automatic response's console presses (0484; written today only to
--        its own record, the change rows and the undone follow-ups):
--          automatic_response_changed   a press of the setter: all-off pressed or
--                                       released, a kind's mode, a cap, a resume
--                                       (detail says which, from and to)
--          automatic_response_undone    an undo: one decision, or everything in force
--        (spelled out in full: a short spelling would name automatic
--        response's own prefix, which the auto-response guard reads as this
--        file touching its objects; it touches none of them)
--      Every existing row passes the new check (it is a superset). No row,
--      grant, policy, table, column or trigger changes.
--
-- LOCKS: the functions are created first and take no table lock (plpgsql;
-- catalog rows only). Then one NOWAIT prelude takes public.platform_admin_audit
-- ACCESS EXCLUSIVE (40 attempts, 50 to 150 ms apart, holding nothing between;
-- 55P03 after about 4 to 5 s behind an open reader or writer, nothing applied,
-- then run again), and the check is dropped and added under it. The add
-- validates every row under that lock: one sequential scan of
-- platform_admin_audit (a small table: one row per console action). The lock
-- is held from the prelude until the push commits: the swap, that scan, and
-- the push's own history row. Beyond it only the preflight's ACCESS SHARE on
-- the catalogs, and the new constraint's own object lock; no other table,
-- nothing in auth.
--
-- ROLLBACK (run in a quiet minute; the check's part only while no row carries
-- any of the twenty-two words, or after deleting those rows, which the
-- append-only trail should not lose):
--   begin;
--   set local lock_timeout = '900ms';
--   drop function if exists public.admin_revoke_session(uuid, uuid);
--   drop function if exists public.admin_list_user_sessions(uuid);
--   lock table only public.platform_admin_audit in access exclusive mode nowait;
--   alter table public.platform_admin_audit drop constraint platform_admin_audit_action_check;
--   alter table public.platform_admin_audit add constraint platform_admin_audit_action_check
--     check (action in ('viewed_org', 'acted_as_start', 'acted_as_end', 'billing_changed',
--       'password_reset_sent', 'org_provisioned', 'ticket_updated', 'deletion_passphrase_set',
--       'org_deleted', 'user_disabled', 'user_reenabled', 'permission_exception_changed',
--       'passkeys_switched', 'org_passkeys_switched'));
--   delete from supabase_migrations.schema_migrations where version = '0485';
--   commit;
-- No web build before the tools' releases calls either function or writes
-- any of the twenty-two words, so a rollback needs no app rollback.
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '900ms';

-- ═══ 0. Preflight (catalogs only) ═══════════════════════════════════════════
-- Refuses to run (55000, hint platform_console_tools_preflight, nothing
-- applied) when the audit check is not the one 0476 left (by its definition's
-- md5, as 0475's test pinned it), when a function name this file creates is
-- taken, when a column the bodies read is missing or of another type, when
-- this role (the functions' owner) could not read auth.sessions and
-- public.user_session_names, could not delete an auth.sessions row, or would
-- see none of their rows through row security, or when a session's refresh
-- tokens would not go with it.
do $preflight$
declare
  v_bad text := '';
  r record;
begin
  if pg_catalog.to_regclass('public.platform_admin_audit') is null then
    v_bad := v_bad || ' public.platform_admin_audit is missing;';
  elsif (select pg_catalog.md5(pg_catalog.pg_get_constraintdef(c.oid)) from pg_catalog.pg_constraint c
          where c.conrelid = 'public.platform_admin_audit'::regclass
            and c.conname = 'platform_admin_audit_action_check')
        is distinct from 'fa0b463c82f5c1cc9ffbd450615dc877' then
    v_bad := v_bad || ' platform_admin_audit_action_check drifted (or this file already ran);';
  end if;

  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('admin_revoke_session', 'admin_list_user_sessions')) then
    v_bad := v_bad || ' a function named public.admin_revoke_session or public.admin_list_user_sessions exists (or this file already ran);';
  end if;

  -- The columns the bodies read, of the types they read them as.
  for r in
    select v.tbl, v.col, v.typ
      from (values
        ('auth.sessions', 'id', 'uuid'), ('auth.sessions', 'user_id', 'uuid'),
        ('auth.sessions', 'user_agent', 'text'), ('auth.sessions', 'ip', 'inet'),
        ('auth.sessions', 'created_at', 'timestamp with time zone'),
        ('auth.sessions', 'refreshed_at', 'timestamp without time zone'),
        ('auth.sessions', 'aal', 'auth.aal_level'),
        ('auth.sessions', 'not_after', 'timestamp with time zone'),
        ('public.user_session_names', 'session_id', 'uuid'),
        ('public.user_session_names', 'user_id', 'uuid'),
        ('public.user_session_names', 'name', 'text')
      ) v(tbl, col, typ)
     where not exists (select 1 from pg_catalog.pg_attribute a
                        where a.attrelid = pg_catalog.to_regclass(v.tbl) and a.attname = v.col
                          and a.attnum > 0 and not a.attisdropped
                          and pg_catalog.format_type(a.atttypid, null) = v.typ)
  loop
    v_bad := v_bad || pg_catalog.format(' %s.%s (%s) is missing or of another type;', r.tbl, r.col, r.typ);
  end loop;

  if pg_catalog.to_regclass('auth.sessions') is not null and pg_catalog.to_regclass('auth.refresh_tokens') is not null
     and pg_catalog.to_regclass('public.user_session_names') is not null then
    if not pg_catalog.has_table_privilege('auth.sessions', 'select')
       or not pg_catalog.has_table_privilege('public.user_session_names', 'select') then
      v_bad := v_bad || ' this role may not read auth.sessions or public.user_session_names;';
    end if;
    if not pg_catalog.has_table_privilege('auth.sessions', 'delete') then
      v_bad := v_bad || ' this role may not delete an auth.sessions row;';
    end if;
    -- Row security: the table's owner reads every row unless it is forced on
    -- the owner too; any other role needs to be exempt from it.
    if not (select r2.rolsuper or r2.rolbypassrls from pg_catalog.pg_roles r2 where r2.rolname = current_user)
       and exists (select 1 from pg_catalog.pg_class c
                    where c.oid in ('auth.sessions'::regclass, 'public.user_session_names'::regclass)
                      and c.relrowsecurity
                      and (c.relforcerowsecurity
                           or c.relowner <> (select r2.oid from pg_catalog.pg_roles r2 where r2.rolname = current_user))) then
      v_bad := v_bad || ' row security would hide auth.sessions or public.user_session_names from this role;';
    end if;
    -- A session's refresh tokens go with it (Auth's own foreign key), so an
    -- ended session can never be refreshed again.
    if not exists (select 1 from pg_catalog.pg_constraint k
                    where k.conrelid = 'auth.refresh_tokens'::regclass and k.contype = 'f'
                      and k.confrelid = 'auth.sessions'::regclass and k.confdeltype = 'c'
                      and k.convalidated) then
      v_bad := v_bad || ' auth.refresh_tokens rows would not go with their session;';
    end if;
  else
    v_bad := v_bad || ' auth.sessions, auth.refresh_tokens or public.user_session_names is missing;';
  end if;

  if v_bad <> '' then
    raise exception 'platform_console_tools_preflight:%', v_bad
      using errcode = '55000', hint = 'platform_console_tools_preflight';
  end if;
end
$preflight$;

-- ═══ 1. One account's sessions ═════════════════════════════════════════════
-- The columns of list_my_sessions() (0214), for any account, for the platform
-- console. Read only.
create function public.admin_list_user_sessions(p_user_id uuid)
returns table (
  id uuid,
  user_agent text,
  ip text,
  created_at timestamptz,
  refreshed_at timestamptz,
  aal text,
  not_after timestamptz,
  custom_name text
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
as $$
begin
  -- The grant is the gate: service_role only. The second lock, for a grant
  -- that slipped: a signed-in or signed-out caller reads nothing.
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'admin_list_user_sessions_not_allowed' using errcode = '42501';
  end if;

  if p_user_id is null then
    return;
  end if;

  -- refreshed_at is stored without a zone, in UTC (Auth's clock).
  return query
    select s.id,
           s.user_agent,
           pg_catalog.host(s.ip),
           s.created_at,
           s.refreshed_at at time zone 'UTC',
           s.aal::text,
           s.not_after,
           n.name
      from auth.sessions s
      left join public.user_session_names n
        on n.session_id = s.id and n.user_id = s.user_id
     where s.user_id = p_user_id
     order by coalesce(s.refreshed_at at time zone 'UTC', s.created_at) desc nulls last, s.id
     limit 50;
end;
$$;

revoke all on function public.admin_list_user_sessions(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_list_user_sessions(uuid) to service_role;

comment on function public.admin_list_user_sessions(uuid) is
  'One account''s Auth sessions for the platform console (0485): the columns list_my_sessions() gives a member about their own sessions (id, user_agent, ip as text, created_at, refreshed_at, aal as text, not_after, custom_name), never a token, a token hash or a key. Newest activity first (refreshed_at, else created_at), then the session id; at most 50 rows. A null or unknown account: no rows. Read only; a lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ═══ 2. End one session of one account ═════════════════════════════════════
-- Ends ONE Auth session, for the platform console. Modelled on
-- admin_revoke_user_sessions() (0308): owned by the migration role, SECURITY
-- DEFINER, a delete from auth.sessions. Narrower: one row, by its id, and
-- only when it belongs to the account named. The check, the delete and the
-- answer are one statement, so the session deleted is the one checked. Two
-- calls for one session at once: one ends it and returns the account, the
-- other finds it gone and returns null.
create function public.admin_revoke_session(p_session_id uuid, p_user_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
as $$
declare
  v_user_id uuid;
begin
  -- The grant is the gate: service_role only. The second lock, for a grant
  -- that slipped: a signed-in or signed-out caller ends nothing.
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'admin_revoke_session_not_allowed' using errcode = '42501';
  end if;

  -- Both are required: a null in either ends nothing.
  if p_session_id is null or p_user_id is null then
    return null;
  end if;

  delete from auth.sessions s
   where s.id = p_session_id
     and s.user_id = p_user_id
  returning s.user_id into v_user_id;

  return v_user_id;
end;
$$;

revoke all on function public.admin_revoke_session(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_revoke_session(uuid, uuid) to service_role;

comment on function public.admin_revoke_session(uuid, uuid) is
  'Ends one Auth session of one account for the platform console (0485): deletes the auth.sessions row whose id is p_session_id only when its account is p_user_id, and returns that account; null when nothing was deleted (no such session, already ended, a session of another account, or a null in either argument). The check and the delete are one statement. No other session is touched. The delete cascades, by Auth''s own foreign keys, to the session''s refresh tokens (it can never be refreshed again), its auth.mfa_amr_claims rows and its user_session_names row, as admin_revoke_user_sessions() (0308) does for every session of an account. An access token already issued lasts until it expires; devices learn through the app''s broadcast. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ═══ 3. The lock prelude ═══════════════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, as 0373 found); the lock lasts until the batch
-- commits. Taken after everything else this file makes, so it is held for
-- the swap below and the push's own last write only.
do $lock_words$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.platform_admin_audit in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_words$;

-- ═══ 4. The vocabulary ═════════════════════════════════════════════════════
-- The re-add MUST restate every accepted value (0308's warning).
alter table public.platform_admin_audit
  drop constraint platform_admin_audit_action_check;
alter table public.platform_admin_audit
  add constraint platform_admin_audit_action_check
  check (action in (
    'viewed_org', 'acted_as_start', 'acted_as_end',
    'billing_changed', 'password_reset_sent',
    'org_provisioned', 'ticket_updated',
    'deletion_passphrase_set', 'org_deleted',
    'user_disabled', 'user_reenabled',
    'permission_exception_changed',
    'passkeys_switched', 'org_passkeys_switched',
    -- S5-R2b
    'user_sessions_ended', 'user_password_reset_forced',
    'api_key_paused', 'api_key_released', 'api_key_revoked_by_platform',
    'org_mfa_required', 'org_mfa_requirement_restored',
    -- S5-R2c
    'org_form_closed', 'org_form_reopened',
    'user_sign_in_method_removed',
    'org_webhooks_paused', 'org_webhooks_released',
    'org_signed_out',
    'org_locked_down', 'org_lockdown_released',
    'member_notified',
    -- T13, after S5-R3b
    'limiter_family_tightened', 'limiter_family_restored',
    -- the held files' presses (0483)
    'held_file_released', 'held_file_removed',
    -- automatic response's presses (0484)
    'automatic_response_changed', 'automatic_response_undone'
  ));
