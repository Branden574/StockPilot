-- 0570_private_realtime_channels.sql
--
-- The two per-person Realtime channels are private. A member receives the
-- broadcast messages of the topics named after their own user id, and nobody
-- else reads them. Two row level security rules are created on
-- realtime.messages, the table Realtime asks when a client joins a private
-- channel. No row of any table changes, and no table, column, function,
-- trigger or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   session_channel_read_own  FOR SELECT TO authenticated
--     a broadcast message is readable on the topic user:<own user id>:sessions
--   perms_channel_read_own    FOR SELECT TO authenticated
--     a broadcast message is readable on the topic user:<own user id>:perms
--
-- Both ask only the message's extension (broadcast), the topic of the
-- channel being joined (realtime.topic()) and the caller's own user id
-- (auth.uid()). They call nothing in public: a disabled account, or one whose
-- second step is pending, still receives the messages addressed to it. The
-- topic is compared as one text value, so another user's topic, a topic with
-- a suffix, a differently cased id, the other rule's topic, and a caller with
-- no user id all read nothing.
--
-- No INSERT, UPDATE or DELETE rule is created for any role: a signed-in
-- client cannot send on these channels, and only the server (the service
-- role, which does not read these rules) does.
--
-- ── WHAT A DEPLOYER MUST NOT DO AFTERWARDS ────────────────────────────────
-- Never drop either rule, and never create another rule on realtime.messages
-- without reading the two here, while a released client joins these channels
-- privately. The prepared revert (outside this folder, in the release kit)
-- drops the two rules and is for use before any client joins privately. Do
-- not grant or revoke anything on realtime.messages: this file makes no
-- grant and the platform owns the table.
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed.
--
-- ── STATEMENTS, IN ORDER ──────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint private_channels_preflight): realtime.messages
--      is a table with row level security on; realtime.topic() exists; no
--      rule exists on realtime.messages or on any partition of it (today the
--      set is empty, so a second run stops here, and so does a rule made by
--      anything else); supautils.policy_grants lists realtime.messages for
--      the running role; authenticated holds SELECT on it.
--   2. The lock prelude (LOCKS below).
--   3. The two rules.
--   4. Post-check (55000, hint private_channels_postcheck): the rules of the
--      table are exactly these two, as the catalog deparses them, and row
--      level security and the privileges are as before.
--   5. reset lock_timeout.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE POLICY takes ACCESS EXCLUSIVE on realtime.messages, and under
-- supautils the running role also takes ACCESS EXCLUSIVE on every table
-- supautils.policy_grants lists for it (auth, storage and realtime tables:
-- auth.users and auth.sessions among them). The preflight reads catalogs
-- only, in a block it always undoes. A file that took one of those tables and
-- then waited for another would make every reader of the first queue behind
-- it for the whole wait, so the prelude takes every lock first, NOWAIT, up to
-- 40 tries 50 to 150 ms apart, each try in a subtransaction that is undone
-- when a table is busy, so nothing is held between tries. After the 40th
-- busy try the 55P03 is raised as it is and nothing is applied. No statement
-- after the prelude takes a new table lock. Proof:
-- scripts/db-concurrency/0570_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint private_channels_preflight: drift, or a second run; nothing
--   applied.
-- 55000 hint private_channels_postcheck: the file did not leave the intended
--   state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_private_channels$
declare
  v_bad    text := '';
  v_grants jsonb;
  v_n      integer;
begin
  -- The table: present, a table (plain or partitioned), row level security on.
  if to_regclass('realtime.messages') is null then
    v_bad := v_bad || ' realtime.messages missing;';
  elsif not exists (select 1 from pg_class c
                     where c.oid = to_regclass('realtime.messages')
                       and c.relkind in ('r', 'p') and c.relrowsecurity) then
    v_bad := v_bad || ' realtime.messages(rls) drifted;';
  end if;

  -- The function the rules read.
  if to_regprocedure('realtime.topic()') is null then
    v_bad := v_bad || ' realtime.topic() missing;';
  end if;

  -- No rule exists on the table or on any partition of it.
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('realtime.messages')
      or pol.polrelid in (select i.inhrelid from pg_inherits i
                           where i.inhparent = to_regclass('realtime.messages'));
  if v_n <> 0 then
    v_bad := v_bad || format(' realtime.messages has %s rule(s) already;', v_n);
  end if;

  -- The running role may create a rule on the table (supautils).
  v_grants := coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb);
  if not (v_grants ? 'realtime.messages') then
    v_bad := v_bad || ' supautils.policy_grants does not list realtime.messages for the running role;';
  end if;

  -- The platform grant the rules depend on.
  if to_regclass('realtime.messages') is not null
     and not has_table_privilege('authenticated', 'realtime.messages', 'select') then
    v_bad := v_bad || ' authenticated holds no SELECT on realtime.messages;';
  end if;

  if v_bad <> '' then
    raise exception 'private_channels_preflight:%', v_bad using errcode = '55000', hint = 'private_channels_preflight';
  end if;
end
$pre_private_channels$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * realtime.messages, the parent only: ACCESS EXCLUSIVE (the rules);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_private_channels$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only realtime.messages
        in access exclusive mode nowait;
      if v_grants is not null then
        for v_name in
          select jsonb_array_elements_text(coalesce(v_grants::jsonb -> current_user::text, '[]'::jsonb))
        loop
          v_rel := to_regclass(v_name);
          if v_rel is not null then
            execute format('lock table only %s in access exclusive mode nowait', v_rel);
          end if;
        end loop;
      end if;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_private_channels$;

-- ═══ 2. The two rules ═══════════════════════════════════════════════════════
create policy session_channel_read_own on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) = 'user:' || (select auth.uid())::text || ':sessions'
  );

create policy perms_channel_read_own on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) = 'user:' || (select auth.uid())::text || ':perms'
  );

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_private_channels$
declare
  v_bad   text := '';
  v_found text;
  v_want  constant text :=
    'perms_channel_read_own|r|true|authenticated'
    '|((extension = ''broadcast''::text) AND (( SELECT realtime.topic() AS topic) = ((''user:''::text || (( SELECT auth.uid() AS uid))::text) || '':perms''::text)))|-'
    || E'\n' ||
    'session_channel_read_own|r|true|authenticated'
    '|((extension = ''broadcast''::text) AND (( SELECT realtime.topic() AS topic) = ((''user:''::text || (( SELECT auth.uid() AS uid))::text) || '':sessions''::text)))|-';
begin
  -- The rules of the table (and of its partitions), deparsed in a block that
  -- is always undone, with search_path pinned inside it, so the text does not
  -- depend on the session's search_path. The variable keeps its value when
  -- the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('realtime.messages')
        or pol.polrelid in (select i.inhrelid from pg_inherits i
                             where i.inhparent = to_regclass('realtime.messages'));
    raise exception using errcode = 'XX570', message = 'undo';
  exception when sqlstate 'XX570' then
    null;
  end;
  if v_found is distinct from v_want then
    v_bad := v_bad || format(' realtime.messages(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;

  -- Row level security and the platform grant, as before.
  if not exists (select 1 from pg_class c
                  where c.oid = to_regclass('realtime.messages') and c.relrowsecurity) then
    v_bad := v_bad || ' realtime.messages(rls) drifted;';
  end if;
  if not has_table_privilege('authenticated', 'realtime.messages', 'select') then
    v_bad := v_bad || ' privileges drifted;';
  end if;

  if v_bad <> '' then
    raise exception 'private_channels_postcheck:%', v_bad using errcode = '55000', hint = 'private_channels_postcheck';
  end if;
end
$post_private_channels$;

reset lock_timeout;
