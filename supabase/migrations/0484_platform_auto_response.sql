-- 0484_platform_auto_response.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- Automatic response for the platform console, the foundation (security
-- tools part 5, stage 5, release S5-R1), the database half. NOTHING HERE
-- ACTS. It adds the record of every decision, the undo, the caps, the "all
-- automatic response off" switch, the mode of each of the eight kinds of
-- action (off, record_only or on; every kind starts off), the locks that keep
-- a kind from being set on and all-off from being released by anything but
-- the console's setter, the database half of the platform admin's
-- exemption, and the admin's networks. No function here ends a session,
-- slows a request, asks for a code or holds anything: each kind's
-- enforcement comes with a later release and its own migration, and reads
-- platform_auto_response_in_force, which answers false for every target
-- until a kind is on. The advisory lock key below (4840001) carries this
-- file's number.
--
-- WHAT IT ADDS (tier A: seven new tables with their keys, checks and
-- indexes, one foreign key between two of them, rows in two of them, seven
-- trigger functions and their triggers on the new tables, two private
-- helpers, ten functions and their grants. No existing table, column,
-- function, policy, trigger or grant changes, no row is written to a table
-- that exists, and no lock is taken on a table that exists.)
--   The eight kinds (the design's 4.3, as the integrator accepted it), each
--   with the action it records, its target and its longest life (a maximum
--   the console may shorten and only a migration may raise):
--     end_unexplained_session    end_session        a session        none: a single act
--     slow_public_source         slow_public_source a source on one public form family   15 minutes
--     prove_again_new_place      prove_again        a session        24 hours
--     prove_again_export_burst   prove_again        an account       1 hour
--     keep_restore_point         keep_restore_point an organization's restore point      30 days
--     pause_auto_delete          pause_auto_delete  an organization  7 days
--     hold_invites_after_not_me  hold_invites       an account's invites                 7 days
--     require_code_after_not_me  require_code_7d    an account       7 days
--   Restrictions are every kind but the two preservations, keep_restore_point
--   and pause_auto_delete.
--   1. public.platform_auto_response_state: exactly one row, made here. all_off
--      (false: the switch is not pressed) with who changed it last, when and
--      by which way (the console or the database directly), the caps that
--      are not a kind's own, and the sweep's heartbeat.
--   2. public.platform_auto_response_kinds: one row per kind, made here, all
--      off. Its mode, when and by whom the mode last changed, for a kind that
--      is on the change id, the server's signature and the review reference,
--      since when it has been record_only, whether a cap tripped it and
--      which, and its own caps (per_hour, per_target_day, life_seconds).
--   3. public.platform_auto_responses: one row per decision, whether it
--      acted, would have acted or was skipped. Insert-only: never changed
--      but for its source hash, cleared 24 hours after it ends; deleted only
--      400 days after it was decided. Every text column has a fixed format,
--      so no row can hold an email, an address, a path or typed words.
--   4. public.platform_auto_response_followups: what happened to a decision
--      later (applied, apply_failed, undone, lapsed, hash_cleared). Insert-only;
--      each step but apply_failed at most once per decision.
--   5. public.platform_auto_response_overflow: past a kind's flood ceiling in
--      a clock hour, a decision that did not act is a count here instead of a
--      row; its cap slot is still counted.
--   6. public.platform_auto_response_changes: who changed a mode, a cap,
--      all-off or a trip (a resume), from what to what, when, and the step-up
--      time it was given. A press of all-off and a lowering of a mode to off
--      made directly in the database are rows too (via database). Never
--      changed or deleted.
--   7. public.platform_admin_networks: the platform admin's daily source
--      hashes, noted by the console and the web sign-in, at most one row per
--      hash and day, kept 2 days.
--   8. The functions, each SECURITY DEFINER with an empty search_path:
--      - platform_auto_response_decide(ask, admin_emails, web): the one door
--        a decision goes through. Under this file's advisory lock: re-reads
--        the state and the kind, re-runs the admin checks, skips a
--        duplicate, counts the caps, writes the row (or, past the flood
--        ceiling, the count), and answers. It answers acted only when the
--        web said armed and the signature checked, the kind is on, all-off
--        is not pressed, the kind is not tripped, every cap has room and
--        the admin checks are clear. A kind that is off writes nothing. It
--        writes the record and a kind's trip, never all_off or a mode.
--      - platform_auto_response_followup(response, step, detail): applied or
--        apply_failed, after the enforcement ran.
--      - platform_auto_response_undo(actor, response, step_up_at): one row, or
--        (response null) every action in force.
--      - platform_auto_response_in_force(kind, target): the read every
--        enforcement makes at the moment of use. STABLE.
--      - platform_auto_response_kinds_read(): the state and the kinds, for
--        the decision module. STABLE.
--      - platform_auto_response_set(...): the console's setter: all_off, a
--        kind's mode, a resume, a cap.
--      - platform_auto_response_list(...): the console's read. STABLE.
--      - platform_auto_response_sweep(): lapsed follow-ups, source hashes
--        cleared, old network rows removed, the heartbeat.
--      - platform_auto_response_purge(): decisions older than 400 days.
--      - platform_admin_network_note(source_hash): notes the admin's network.
--
-- WHO CAN READ AND WRITE
--   - RLS is on with NO policy on the seven tables, and anon, authenticated
--     and service_role hold no privilege on any of them: the functions are
--     the only way in (service_role bypasses row security, so the missing
--     grant is what keeps it out). No policy is created, so this file takes
--     none of the locks a CREATE POLICY takes (0418's note).
--   - service_role may EXECUTE the ten functions and nothing else; the
--     private helpers and the trigger functions are granted to no one. The
--     grant is the gate (0477 to 0480): no body names auth.uid,
--     has_org_role, has_permission or is_org_member, so if EXECUTE ever
--     reached authenticated, security_invariants INV-25 would name the
--     function. A second lock that names no gate: each body first reads the
--     role setting (0413's form) and refuses with 42501
--     (platform_auto_response_not_allowed) when it is authenticated or anon.
--   Explicit for all three API roles and PUBLIC (apps/web/src/test/
--   migration-grants.ts), the same with and without Supabase's default
--   grants.
--
-- THE LOCKS ON A MODE AND ON ALL-OFF (design 2.4 and 2.6)
--   - A kind is set on only by platform_auto_response_set, which refuses
--     with a fixed word unless the console passed a fresh step-up (15
--     minutes), all-off is not pressed, the kind is not tripped, it has been
--     record_only for 7 days, a review reference, no other kind went on in
--     the last 72 hours, and a well-formed server signature with the change
--     id and time it signs. The database stores the signature and does not
--     check it; the web checks it at every decision and treats an on that
--     does not verify as record_only.
--   - A trigger on the kinds refuses a mode of on, and any change to a
--     kind's signature, review, record-only time, caps or trip, unless the
--     write is the setter's own statement under its transaction flag
--     (stockpilot.auto_response_set). Directly, a kind may only be lowered
--     to off, and only a trip may be added.
--   - A trigger on the state row refuses all_off going from true to false
--     unless the write is the setter's own statement under the same flag.
--     Directly, all-off may only be pressed (the change row says so).
--   - A row of a kind that is on must, by its own checks, carry a signature,
--     a change id, a review reference and 7 days of record-only.
--   - The limit of all of it: the tables' owner (the role migrations run
--     as) can switch a trigger off. That is why the web checks the
--     signature at every decision.
--
-- ERRORS (SQLSTATE, then the hint; the message is the same word)
--   42501 platform_auto_response_not_allowed (a caller signed in or signed
--         out, if EXECUTE ever reached it).
--   55P03 a lock waited 2 s (the writers' own lock_timeout).
--   55000 auto_response_on_refused, auto_response_rearm_refused,
--         auto_response_resume_refused, auto_response_kind_changed_wrongly,
--         auto_response_state_changed_wrongly, auto_response_kept,
--         auto_response_record_append_only,
--         auto_response_overflow_changed_wrongly,
--         auto_response_truncate_refused (the triggers: only a direct write
--         by the tables' owner can reach them).
--   Every other refusal is a fixed word in the answer, never raised. No
--   function here raises 40001 or 40P01 (PostgREST retries those forever;
--   0367).
--
-- LOCKS: none on any table that exists. The one foreign key joins two of
-- this file's own tables, so creating it locks only them; the triggers are
-- on this file's tables only; the rows go into new tables; every function
-- body is plpgsql, which Postgres does not resolve when it is created, so
-- creating them reads and locks no table the bodies name; no policy is
-- created. The preflight reads the catalogs only. lock_timeout 900ms bounds
-- anything unforeseen; it is not reset at the end of the file, so the push's
-- own last write, made in the same transaction, has the same limit.
-- ROLLBACK: the block at the end of the file; it refuses while any action is
-- in force.
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '900ms';

-- ── Preflight ────────────────────────────────────────────────────────────────
-- Reads the catalogs only. Refuses to run (55000, hint
-- platform_auto_response_preflight, nothing applied) when a name this file
-- creates is taken (the file already ran, or was half applied by hand); when
-- another function already names the advisory lock key; when a column the
-- bodies read is missing or of another type; and when this role, the
-- functions' owner, could not read those tables or would see none of their
-- rows through row security.
do $preflight$
declare
  v_bad text := '';
  r record;
begin
  if exists (select 1 from pg_catalog.pg_class c
              where c.relnamespace = 'public'::regnamespace
                and (c.relname like 'platform\_auto\_response%' or c.relname like 'platform\_admin\_networks%'))
     or exists (select 1 from pg_catalog.pg_type t
                 where t.typnamespace = 'public'::regnamespace
                   and (t.typname like 'platform\_auto\_response%' or t.typname like '\_platform\_auto\_response%'
                        or t.typname like 'platform\_admin\_networks%' or t.typname like '\_platform\_admin\_networks%')) then
    v_bad := v_bad || ' a table, index or type name this file creates is taken (or this file already ran);';
  end if;

  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and (p.proname like 'platform\_auto\_response%' or p.proname like '\_platform\_auto\_response%'
                     or p.proname = 'platform_admin_network_note')) then
    v_bad := v_bad || ' a function name this file creates is taken (or this file already ran);';
  end if;

  if exists (select 1 from pg_catalog.pg_proc p where p.prosrc like '%4840001%') then
    v_bad := v_bad || ' another function already names the advisory lock key 4840001;';
  end if;

  -- The columns the functions read, of the types they read them as.
  for r in
    select v.tbl, v.col, v.typ
      from (values
        ('auth.users', 'id', 'uuid'), ('auth.users', 'email', 'character varying'),
        ('auth.users', 'deleted_at', 'timestamp with time zone'),
        ('auth.sessions', 'id', 'uuid'), ('auth.sessions', 'user_id', 'uuid'),
        ('public.organizations', 'id', 'uuid'), ('public.organizations', 'name', 'text')
      ) v(tbl, col, typ)
     where not exists (select 1 from pg_catalog.pg_attribute a
                        where a.attrelid = pg_catalog.to_regclass(v.tbl) and a.attname = v.col
                          and a.attnum > 0 and not a.attisdropped
                          and pg_catalog.format_type(a.atttypid, null) = v.typ)
  loop
    v_bad := v_bad || pg_catalog.format(' %s.%s (%s) is missing or of another type;', r.tbl, r.col, r.typ);
  end loop;

  if pg_catalog.to_regclass('auth.users') is not null and pg_catalog.to_regclass('auth.sessions') is not null
     and pg_catalog.to_regclass('public.organizations') is not null then
    if not pg_catalog.has_table_privilege('auth.users', 'select')
       or not pg_catalog.has_table_privilege('auth.sessions', 'select')
       or not pg_catalog.has_table_privilege('public.organizations', 'select') then
      v_bad := v_bad || ' this role may not read auth.users, auth.sessions or public.organizations;';
    end if;
    -- Row security: the table's owner reads every row unless it is forced
    -- on the owner too; any other role needs to be exempt from it.
    if not (select r2.rolsuper or r2.rolbypassrls from pg_catalog.pg_roles r2 where r2.rolname = current_user)
       and exists (select 1 from pg_catalog.pg_class c
                    where c.oid in ('auth.users'::regclass, 'auth.sessions'::regclass, 'public.organizations'::regclass)
                      and c.relrowsecurity
                      and (c.relforcerowsecurity
                           or c.relowner <> (select r2.oid from pg_catalog.pg_roles r2 where r2.rolname = current_user))) then
      v_bad := v_bad || ' row security would hide auth.users, auth.sessions or public.organizations from this role;';
    end if;
  end if;

  if v_bad <> '' then
    raise exception 'platform_auto_response_preflight:%', v_bad
      using errcode = '55000', hint = 'platform_auto_response_preflight';
  end if;
end
$preflight$;

-- ── 1. The state: one row ────────────────────────────────────────────────────
create table public.platform_auto_response_state (
  id             boolean     primary key default true,
  -- The console's "Turn all automatic response off". Pressed: nothing acts,
  -- and no restriction already in force is honoured (a preservation is: the
  -- integrator's decision on the design's 7.1 Q2).
  all_off        boolean     not null default false,
  -- Its last change: when, by whom (the console's actor; none when it was
  -- pressed directly in the database) and which way.
  all_off_at     timestamptz,
  all_off_by     uuid,
  all_off_via    text,
  -- The caps that are not one kind's own (design 2.1 and 2.3): decisions on
  -- one account in 24 hours, of any kind; all kinds in an hour; actions on
  -- people in an hour; actions on people in one organization in 24 hours;
  -- rows one kind writes in a clock hour before the rest are counted only.
  caps           jsonb       not null default '{
    "account_per_day": 2,
    "global_per_hour": 100,
    "org_people_per_day": 10,
    "people_per_hour": 20,
    "record_rows_per_kind_hour": 500
  }'::jsonb,
  -- The sweep's heartbeat: when it last ran, and what it did (counts only).
  last_sweep_at  timestamptz,
  last_sweep     jsonb,
  constraint platform_auto_response_state_one_row check (id),
  constraint platform_auto_response_state_all_off_change check (
    (all_off_at is null) = (all_off_via is null)
    and (all_off_via is null or all_off_via in ('console', 'database'))
    and (all_off_by is null or all_off_via = 'console')
    and (all_off_via is distinct from 'console' or all_off_by is not null)),
  -- Exactly the five names, each a whole number from 0 to 1,000,000 (the
  -- setter holds each to its own narrower range).
  constraint platform_auto_response_state_caps check (
    pg_catalog.jsonb_typeof(caps) = 'object'
    and caps ?& array['account_per_day', 'global_per_hour', 'org_people_per_day', 'people_per_hour',
                      'record_rows_per_kind_hour']
    and (caps - array['account_per_day', 'global_per_hour', 'org_people_per_day', 'people_per_hour',
                      'record_rows_per_kind_hour']) = '{}'::jsonb
    and not pg_catalog.jsonb_path_exists(caps, 'strict $.* ? (@.type() != "number" || @ < 0 || @ > 1000000 || @.floor() != @)')),
  constraint platform_auto_response_state_sweep check (
    (last_sweep_at is null) = (last_sweep is null)
    and (last_sweep is null
         or (pg_catalog.jsonb_typeof(last_sweep) = 'object'
             and last_sweep ?& array['lapsed', 'hashes_cleared', 'networks_purged']
             and (last_sweep - array['lapsed', 'hashes_cleared', 'networks_purged']) = '{}'::jsonb
             and not pg_catalog.jsonb_path_exists(last_sweep,
                       'strict $.* ? (@.type() != "number" || @ < 0 || @ > 1000000 || @.floor() != @)'))))
);

comment on table public.platform_auto_response_state is
  'Automatic response''s one row (0484): all_off (the console''s "Turn all automatic response off"; false at first) with its last change (all_off_at, all_off_by, all_off_via: console or database), the caps that are not one kind''s own (account_per_day 2, global_per_hour 100, org_people_per_day 10, people_per_hour 20, record_rows_per_kind_hour 500) and the sweep''s heartbeat (last_sweep_at, last_sweep counts). A trigger refuses all_off going from true to false, and any change of the caps, except as the setter''s own statement; it refuses an insert or a delete. No API role reads or writes it directly: platform_auto_response_set, _sweep, _kinds_read and _list are the way in.';

-- RLS on and no policy, and no table privilege for any API role. Supabase's
-- default privileges have given anon, authenticated and service_role every
-- privilege on a new public table; the change Supabase set for 2026-10-30
-- (0402's note) takes SELECT, INSERT, UPDATE and DELETE out of them.
-- Everything is revoked from all of them here and nothing is granted back,
-- so each table ends the same under either set of defaults.
alter table public.platform_auto_response_state enable row level security;
revoke all on table public.platform_auto_response_state from public, anon, authenticated, service_role;

-- ── 2. The kinds ─────────────────────────────────────────────────────────────
create table public.platform_auto_response_kinds (
  kind               text        primary key,
  mode               text        not null default 'off',
  -- The last change of the mode: when (for an on, the time the server
  -- signed), by whom (none when it was lowered directly in the database).
  mode_changed_at    timestamptz,
  mode_changed_by    uuid,
  -- An on only: the change it was set by, the server's signature over
  -- auto-response/mode/v1|kind|on|changed_at|actor|change_id (64 hex
  -- digits; the web checks it, the database stores it) and the reference of
  -- the attacker-minded review it was set under.
  mode_change_id     uuid,
  mode_signature     text,
  review_ref         text,
  -- Since when the kind has been record_only (kept while it is on, so the 7
  -- days stay visible); none while it is off.
  record_only_since  timestamptz,
  -- A trip: when, and which cap. Cleared only by a resume.
  tripped_at         timestamptz,
  tripped_cap        text,
  -- The kind's own caps: acted (or would-have-acted) decisions in an hour,
  -- on one target in 24 hours, and the life given to an action, in seconds.
  caps               jsonb       not null,
  constraint platform_auto_response_kinds_kind check (
    kind in ('end_unexplained_session', 'slow_public_source', 'prove_again_new_place', 'prove_again_export_burst',
             'keep_restore_point', 'pause_auto_delete', 'hold_invites_after_not_me', 'require_code_after_not_me')),
  constraint platform_auto_response_kinds_mode check (mode in ('off', 'record_only', 'on')),
  constraint platform_auto_response_kinds_record_only_since check ((mode = 'off') = (record_only_since is null)),
  -- An on carries its signature, change id, review reference, actor and
  -- time, and was record_only for at least 7 days before the time signed;
  -- anything else carries none of the three.
  constraint platform_auto_response_kinds_on check (
    case when mode = 'on'
         then mode_signature ~ '^[0-9a-f]{64}$' and mode_change_id is not null and review_ref is not null
              and mode_changed_at is not null and mode_changed_by is not null
              and extract(epoch from mode_changed_at) - extract(epoch from record_only_since) >= 604800
         else mode_signature is null and mode_change_id is null and review_ref is null end),
  constraint platform_auto_response_kinds_review_ref check (
    review_ref is null or review_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'),
  constraint platform_auto_response_kinds_changed check (mode_changed_by is null or mode_changed_at is not null),
  constraint platform_auto_response_kinds_tripped check (
    (tripped_at is null) = (tripped_cap is null)
    and (tripped_cap is null or tripped_cap in ('cap_kind_hour', 'cap_global'))),
  -- Exactly the three names, whole numbers; the life never past the kind's
  -- longest (the decide function's constant, and the record's check).
  constraint platform_auto_response_kinds_caps check (
    pg_catalog.jsonb_typeof(caps) = 'object'
    and caps ?& array['life_seconds', 'per_hour', 'per_target_day']
    and (caps - array['life_seconds', 'per_hour', 'per_target_day']) = '{}'::jsonb
    and not pg_catalog.jsonb_path_exists(caps, 'strict $.* ? (@.type() != "number" || @ < 0 || @ > 10000000 || @.floor() != @)')
    and caps -> 'life_seconds' <= case kind when 'end_unexplained_session' then '0'::jsonb
                                            when 'slow_public_source' then '900'::jsonb
                                            when 'prove_again_new_place' then '86400'::jsonb
                                            when 'prove_again_export_burst' then '3600'::jsonb
                                            when 'keep_restore_point' then '2592000'::jsonb
                                            else '604800'::jsonb end)
);

comment on table public.platform_auto_response_kinds is
  'The eight kinds of automatic action (0484), one row each, made by the migration with mode off: mode (off, record_only, on), mode_changed_at and mode_changed_by, for an on the change id, the server''s signature and the review reference, record_only_since, tripped_at and tripped_cap, and caps (per_hour, per_target_day, life_seconds). A trigger refuses a mode of on and any change but lowering the mode to off or adding a trip, except as the setter''s own statement; it refuses an insert or a delete. No API role reads or writes it directly: platform_auto_response_set, _decide (a trip only), _kinds_read and _list are the way in.';

alter table public.platform_auto_response_kinds enable row level security;
revoke all on table public.platform_auto_response_kinds from public, anon, authenticated, service_role;

-- ── 3. The record ────────────────────────────────────────────────────────────
create table public.platform_auto_responses (
  id                  uuid        primary key default gen_random_uuid(),
  decided_at          timestamptz not null default now(),
  -- automatic (this file's door); one_tap (the console's tools, a later
  -- release) carries its actor.
  origin              text        not null default 'automatic',
  kind                text        not null,
  -- What fired it (a security event reason, an audit word or a detector
  -- word) and where its evidence is (a row id, or reason|minute).
  signal_reason       text        not null,
  signal_ref          text        not null,
  -- The target: ids only, as the kind needs; a source as its daily hash and
  -- the form family.
  target_kind         text        not null,
  target_user_id      uuid,
  target_session_id   uuid,
  target_org_id       uuid,
  target_object_id    uuid,
  target_source_hash  text,
  family              text,
  action              text        not null,
  -- Numbers and fixed words only.
  params              jsonb       not null default '{}'::jsonb,
  outcome             text        not null,
  why_not             text,
  -- The decision used a slot of the caps: it acted, or would have acted but
  -- for the mode, the host setting, the signature or all-off (a shadow
  -- slot: would-have rows count against the same caps).
  took_slot           boolean     not null,
  -- The kind's mode the database saw, and whether the web said armed.
  mode_at_decision    text        not null,
  armed_at_decision   boolean     not null,
  -- When it lapses; on a decision that did not act, when it would have.
  expires_at          timestamptz not null,
  actor_user_id       uuid,
  constraint platform_auto_responses_origin check (
    origin in ('automatic', 'one_tap') and (origin = 'one_tap') = (actor_user_id is not null)),
  constraint platform_auto_responses_kind check (
    kind in ('end_unexplained_session', 'slow_public_source', 'prove_again_new_place', 'prove_again_export_burst',
             'keep_restore_point', 'pause_auto_delete', 'hold_invites_after_not_me', 'require_code_after_not_me')),
  constraint platform_auto_responses_signal_reason check (signal_reason ~ '^[a-z][a-z0-9_.]{0,63}$'),
  constraint platform_auto_responses_signal_ref check (
    signal_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or signal_ref ~ '^[a-z][a-z0-9_.]{0,63}[|][0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-5][0-9]Z$'),
  constraint platform_auto_responses_target_kind check (
    target_kind in ('session', 'account', 'source', 'organization', 'restore_point', 'invite_set', 'api_key', 'public_form')),
  constraint platform_auto_responses_source_hash check (
    target_source_hash is null or target_source_hash ~ '^[0-9a-f]{32}$'),
  constraint platform_auto_responses_family check (
    family is null
    or family in ('public_order', 'public_return', 'public_catalog', 'share_link', 'unsubscribe', 'support',
                  'password_reset', 'public_api', 'webhook', 'isbn_lookup', 'sign_in_alert')),
  constraint platform_auto_responses_action check (
    action in ('end_session', 'slow_public_source', 'prove_again', 'keep_restore_point', 'pause_auto_delete',
               'hold_invites', 'require_code_7d')),
  -- Each kind's action, target and target columns. A source's hash may be
  -- empty (the sweep clears it 24 hours after the decision ends).
  constraint platform_auto_responses_target check (
    case kind
      when 'end_unexplained_session'
        then target_kind = 'session' and action = 'end_session'
             and target_user_id is not null and target_session_id is not null
             and target_object_id is null and target_source_hash is null and family is null
      when 'slow_public_source'
        then target_kind = 'source' and action = 'slow_public_source'
             and family in ('public_order', 'public_return', 'public_catalog', 'share_link', 'unsubscribe', 'support',
                            'password_reset', 'isbn_lookup', 'sign_in_alert')
             and signal_reason = family || '_paused'
             and target_user_id is null and target_session_id is null and target_org_id is null and target_object_id is null
      when 'prove_again_new_place'
        then target_kind = 'session' and action = 'prove_again'
             and target_user_id is not null and target_session_id is not null
             and target_object_id is null and target_source_hash is null and family is null
      when 'prove_again_export_burst'
        then target_kind = 'account' and action = 'prove_again' and target_user_id is not null
             and target_session_id is null and target_object_id is null and target_source_hash is null and family is null
      when 'keep_restore_point'
        then target_kind = 'restore_point' and action = 'keep_restore_point'
             and target_org_id is not null and target_object_id is not null
             and target_user_id is null and target_session_id is null and target_source_hash is null and family is null
      when 'pause_auto_delete'
        then target_kind = 'organization' and action = 'pause_auto_delete' and target_org_id is not null
             and target_user_id is null and target_session_id is null and target_object_id is null
             and target_source_hash is null and family is null
      when 'hold_invites_after_not_me'
        then target_kind = 'invite_set' and action = 'hold_invites' and target_user_id is not null
             and target_session_id is null and target_object_id is null and target_source_hash is null and family is null
      when 'require_code_after_not_me'
        then target_kind = 'account' and action = 'require_code_7d' and target_user_id is not null
             and target_session_id is null and target_object_id is null and target_source_hash is null and family is null
      else false end),
  -- An object of at most 1,000 bytes whose keys are words and whose values
  -- are whole numbers, words of at most 32 characters or booleans.
  constraint platform_auto_responses_params check (
    pg_catalog.jsonb_typeof(params) = 'object' and pg_catalog.octet_length(params::text) <= 1000
    and not pg_catalog.jsonb_path_exists(params, 'strict $.keyvalue() ? (!(@.key like_regex "^[a-z][a-z0-9_]{0,31}$"))')
    and not pg_catalog.jsonb_path_exists(params, 'strict $.* ? (@.type() != "number" && @.type() != "string" && @.type() != "boolean")')
    and not pg_catalog.jsonb_path_exists(params, 'strict $.* ? (@.type() == "string" && !(@ like_regex "^[a-z][a-z0-9_]{0,31}$"))')
    and not pg_catalog.jsonb_path_exists(params, 'strict $.* ? (@.type() == "number" && (@ < 0 || @ > 1000000000 || @.floor() != @))')),
  -- acted has no why_not; would_have and skipped each have their own words.
  constraint platform_auto_responses_outcome check (
    case outcome
      when 'acted' then why_not is null
      when 'would_have' then why_not in ('record_only', 'all_off', 'not_armed', 'signature_invalid', 'kind_tripped',
                                         'cap_kind_hour', 'cap_global')
      when 'skipped' then why_not in ('admin_target', 'cannot_tell', 'duplicate', 'cap_target', 'cap_org',
                                      'no_second_factor', 'not_eligible')
      else false end),
  constraint platform_auto_responses_took_slot check (
    took_slot = (outcome = 'acted' or coalesce(why_not in ('record_only', 'all_off', 'not_armed', 'signature_invalid'), false))),
  -- What each answer says of the switches: an action was taken with the
  -- kind on and the host armed; record_only only in that mode; not_armed
  -- and signature_invalid only with the kind on, not_armed only unarmed.
  constraint platform_auto_responses_mode check (
    mode_at_decision in ('record_only', 'on')
    and (outcome <> 'acted' or (mode_at_decision = 'on' and armed_at_decision))
    and (why_not is distinct from 'record_only' or mode_at_decision = 'record_only')
    and (why_not is distinct from 'not_armed' or (mode_at_decision = 'on' and not armed_at_decision))
    and (why_not is distinct from 'signature_invalid' or mode_at_decision = 'on')),
  -- The longest life of each kind, in seconds (the decide function's
  -- constant); the end of a single act is its decision.
  constraint platform_auto_responses_life check (
    expires_at >= decided_at
    and extract(epoch from expires_at) - extract(epoch from decided_at)
        <= case kind when 'end_unexplained_session' then 0
                     when 'slow_public_source' then 900
                     when 'prove_again_new_place' then 86400
                     when 'prove_again_export_burst' then 3600
                     when 'keep_restore_point' then 2592000
                     when 'pause_auto_delete' then 604800
                     when 'hold_invites_after_not_me' then 604800
                     when 'require_code_after_not_me' then 604800
                     else -1 end)
);

-- The caps and the flood ceiling count by kind and time; the console lists
-- newest first and the purge takes the oldest; the per-target caps, the
-- duplicates and the in-force read look a target up; the sweep finds the
-- hashes to clear and the actions that lapsed.
create index platform_auto_responses_kind_decided_idx
  on public.platform_auto_responses (kind, decided_at);
create index platform_auto_responses_decided_idx
  on public.platform_auto_responses (decided_at);
create index platform_auto_responses_user_idx
  on public.platform_auto_responses (target_user_id, decided_at) where target_user_id is not null;
create index platform_auto_responses_session_idx
  on public.platform_auto_responses (target_session_id) where target_session_id is not null;
create index platform_auto_responses_org_idx
  on public.platform_auto_responses (target_org_id, decided_at) where target_org_id is not null;
create index platform_auto_responses_source_idx
  on public.platform_auto_responses (target_source_hash) where target_source_hash is not null;
create index platform_auto_responses_hash_expiry_idx
  on public.platform_auto_responses (expires_at) where target_source_hash is not null;
create index platform_auto_responses_acted_idx
  on public.platform_auto_responses (expires_at) where outcome = 'acted';

comment on table public.platform_auto_responses is
  'Automatic response''s record (0484): one row per decision, acted, would_have or skipped (a kind that is off writes none), with why_not, the kind, the signal (signal_reason, signal_ref: a row id or reason|minute), the target (ids only; a source as its daily hash and form family), the action and params (numbers and fixed words), took_slot (it used a slot of the caps), the mode the database saw, whether the web said armed, and expires_at (also on a decision that did not act: when it would have lapsed). Every text column has a fixed format: never an email, an address, a path or typed words. Insert-only: a trigger refuses every change but clearing target_source_hash 24 hours after expires_at, and every delete of a row decided less than 400 days ago; TRUNCATE is refused. No API role reads or writes it directly.';
comment on column public.platform_auto_responses.target_source_hash is
  'The security events record''s daily source hash (32 hex digits; 0472): never an address. Cleared by platform_auto_response_sweep() 24 hours after expires_at.';

alter table public.platform_auto_responses enable row level security;
revoke all on table public.platform_auto_responses from public, anon, authenticated, service_role;

-- ── 4. The follow-ups ────────────────────────────────────────────────────────
create table public.platform_auto_response_followups (
  id             uuid        primary key default gen_random_uuid(),
  response_id    uuid        not null references public.platform_auto_responses (id) on delete cascade,
  at             timestamptz not null default now(),
  step           text        not null,
  -- Who undid it (an undo only; none for one made directly in the database).
  actor_user_id  uuid,
  -- Fixed words, numbers and booleans only.
  detail         jsonb       not null default '{}'::jsonb,
  constraint platform_auto_response_followups_step check (
    step in ('applied', 'apply_failed', 'undone', 'lapsed', 'hash_cleared')),
  constraint platform_auto_response_followups_actor check (actor_user_id is null or step = 'undone'),
  constraint platform_auto_response_followups_detail check (
    pg_catalog.jsonb_typeof(detail) = 'object' and pg_catalog.octet_length(detail::text) <= 500
    and not pg_catalog.jsonb_path_exists(detail, 'strict $.keyvalue() ? (!(@.key like_regex "^[a-z][a-z0-9_]{0,31}$"))')
    and not pg_catalog.jsonb_path_exists(detail, 'strict $.* ? (@.type() != "number" && @.type() != "string" && @.type() != "boolean")')
    and not pg_catalog.jsonb_path_exists(detail, 'strict $.* ? (@.type() == "string" && !(@ like_regex "^[a-z][a-z0-9_]{0,31}$"))')
    and not pg_catalog.jsonb_path_exists(detail, 'strict $.* ? (@.type() == "number" && (@ < 0 || @ > 1000000000 || @.floor() != @))'))
);

-- Each step but apply_failed at most once for a decision (so applied and
-- undone are each unique, design 2.1); the cascade and the reads by decision.
create unique index platform_auto_response_followups_once
  on public.platform_auto_response_followups (response_id, step) where step <> 'apply_failed';
create index platform_auto_response_followups_response_idx
  on public.platform_auto_response_followups (response_id);

comment on table public.platform_auto_response_followups is
  'What happened to an automatic response decision later (0484): applied or apply_failed (the web, after the enforcement), undone (by the console''s undo, with its actor), lapsed (the sweep, for an action that reached its expiry not undone) or hash_cleared (the sweep). Each step but apply_failed at most once per decision. Insert-only: a trigger refuses every change, and a delete unless its decision is gone (the purge''s cascade); TRUNCATE is refused. No API role reads or writes it directly.';

alter table public.platform_auto_response_followups enable row level security;
revoke all on table public.platform_auto_response_followups from public, anon, authenticated, service_role;

-- ── 5. The overflow ──────────────────────────────────────────────────────────
create table public.platform_auto_response_overflow (
  kind            text        not null,
  -- A clock hour (UTC).
  hour            timestamptz not null,
  decisions       integer     not null,
  -- Of them, the ones that took a slot of the caps (still counted).
  slots           integer     not null default 0,
  -- Of them, how many for each why_not.
  why_not_counts  jsonb       not null default '{}'::jsonb,
  constraint platform_auto_response_overflow_pkey primary key (kind, hour),
  constraint platform_auto_response_overflow_kind check (
    kind in ('end_unexplained_session', 'slow_public_source', 'prove_again_new_place', 'prove_again_export_burst',
             'keep_restore_point', 'pause_auto_delete', 'hold_invites_after_not_me', 'require_code_after_not_me')),
  constraint platform_auto_response_overflow_hour check (extract(epoch from hour) % 3600 = 0),
  constraint platform_auto_response_overflow_counts check (
    decisions between 1 and 1000000000 and slots between 0 and decisions),
  constraint platform_auto_response_overflow_why_not check (
    pg_catalog.jsonb_typeof(why_not_counts) = 'object'
    and (why_not_counts - array['record_only', 'all_off', 'not_armed', 'signature_invalid', 'kind_tripped',
                                'cap_kind_hour', 'cap_global', 'admin_target', 'cannot_tell', 'duplicate',
                                'cap_target', 'cap_org', 'no_second_factor', 'not_eligible']) = '{}'::jsonb
    and not pg_catalog.jsonb_path_exists(why_not_counts, 'strict $.* ? (@.type() != "number" || @ < 0 || @.floor() != @)'))
);

comment on table public.platform_auto_response_overflow is
  'Automatic response''s flood ceiling (0484): past record_rows_per_kind_hour rows of one kind in a clock hour, a decision that did not act is counted here (decisions, slots: the ones that took a slot of the caps, which the caps still count; why_not_counts) instead of written as a row. An acted decision is always a row. A trigger refuses a count going down and a delete of an hour less than 400 days old; TRUNCATE is refused. No API role reads or writes it directly.';

alter table public.platform_auto_response_overflow enable row level security;
revoke all on table public.platform_auto_response_overflow from public, anon, authenticated, service_role;

-- ── 6. The changes ───────────────────────────────────────────────────────────
create table public.platform_auto_response_changes (
  id              uuid        primary key default gen_random_uuid(),
  changed_at      timestamptz not null default now(),
  -- console: the setter, with its actor (a plain uuid as the server passes
  -- it, no foreign key); database: a direct press of all-off or lowering of
  -- a mode to off, written by the trigger that let it through.
  via             text        not null,
  actor_user_id   uuid,
  name            text        not null,
  kind            text,
  old_value       jsonb,
  new_value       jsonb,
  -- The step-up time the console passed, where the change needed one.
  step_up_at      timestamptz,
  -- An on only: the review reference and the signature it was set with.
  review_ref      text,
  mode_signature  text,
  constraint platform_auto_response_changes_via check (
    via in ('console', 'database') and (via = 'console') = (actor_user_id is not null)
    and (via = 'console'
         or (name = 'all_off' and new_value = 'true'::jsonb)
         or (name = 'mode' and new_value = '"off"'::jsonb))),
  constraint platform_auto_response_changes_name check (
    name in ('all_off', 'mode', 'resume', 'per_hour', 'per_target_day', 'life_seconds', 'global_per_hour',
             'people_per_hour', 'account_per_day', 'org_people_per_day', 'record_rows_per_kind_hour')),
  constraint platform_auto_response_changes_kind check (
    case when name in ('mode', 'resume', 'per_hour', 'per_target_day', 'life_seconds')
         then kind in ('end_unexplained_session', 'slow_public_source', 'prove_again_new_place',
                       'prove_again_export_burst', 'keep_restore_point', 'pause_auto_delete',
                       'hold_invites_after_not_me', 'require_code_after_not_me')
         else kind is null end),
  -- all_off from one boolean to the other; a mode from one word to
  -- another; a resume from the trip's time to none; a cap from one whole
  -- number to another.
  constraint platform_auto_response_changes_values check (
    old_value is distinct from new_value
    and case when name = 'all_off'
             then pg_catalog.jsonb_typeof(old_value) = 'boolean' and pg_catalog.jsonb_typeof(new_value) = 'boolean'
             when name = 'mode'
             then old_value in ('"off"'::jsonb, '"record_only"'::jsonb, '"on"'::jsonb)
                  and new_value in ('"off"'::jsonb, '"record_only"'::jsonb, '"on"'::jsonb)
             when name = 'resume'
             then pg_catalog.jsonb_typeof(old_value) = 'string' and new_value is null
             else pg_catalog.jsonb_typeof(old_value) = 'number' and pg_catalog.jsonb_typeof(new_value) = 'number' end),
  constraint platform_auto_response_changes_on check (
    case when name = 'mode' and new_value = '"on"'::jsonb
         then via = 'console' and review_ref ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'
              and mode_signature ~ '^[0-9a-f]{64}$'
         else review_ref is null and mode_signature is null end),
  -- The unsafe directions carry the step-up time they were given: a
  -- release of all-off, an on, a resume, a cap raised.
  constraint platform_auto_response_changes_step_up check (
    step_up_at is not null
    or not ((name = 'all_off' and new_value = 'false'::jsonb)
            or (name = 'mode' and new_value = '"on"'::jsonb)
            or name = 'resume'
            or (name not in ('all_off', 'mode', 'resume') and new_value > old_value)))
);

create index platform_auto_response_changes_changed_at_idx
  on public.platform_auto_response_changes (changed_at);

comment on table public.platform_auto_response_changes is
  'Who changed automatic response''s all_off, a kind''s mode, a resume of a tripped kind or a cap, from what to what, and when (0484). via console: written by platform_auto_response_set in the same transaction as the change and before it, with actor_user_id as the server passes it (no foreign key) and the step-up time where the change needed one (a release of all-off, an on, a resume, a cap raised); an on also keeps its review reference and signature. via database: a press of all-off, or a mode lowered to off, made directly in the database, written by the trigger that let it through. Never changed or deleted (a trigger; TRUNCATE refused). No API role reads or writes it directly.';

alter table public.platform_auto_response_changes enable row level security;
revoke all on table public.platform_auto_response_changes from public, anon, authenticated, service_role;

-- ── 7. The admin's networks ──────────────────────────────────────────────────
create table public.platform_admin_networks (
  -- The security events record's daily source hash of a request the
  -- platform admin made (0472's clientSourceHash): never an address.
  source_hash    text        not null,
  -- The UTC day the hash belongs to.
  day            date        not null,
  first_seen_at  timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  constraint platform_admin_networks_pkey primary key (source_hash, day),
  constraint platform_admin_networks_source_hash check (source_hash ~ '^[0-9a-f]{32}$'),
  constraint platform_admin_networks_seen check (last_seen_at >= first_seen_at)
);

create index platform_admin_networks_day_idx on public.platform_admin_networks (day);

comment on table public.platform_admin_networks is
  'The platform admin''s daily source hashes (0484): one row per hash and UTC day, noted by platform_admin_network_note() from the console and the web sign-in. platform_auto_response_decide() never acts on a source whose hash is here. Rows of days more than 2 days back are removed by platform_auto_response_sweep(). No API role reads or writes it directly.';

alter table public.platform_admin_networks enable row level security;
revoke all on table public.platform_admin_networks from public, anon, authenticated, service_role;

-- ── The rows: the state and the eight kinds, all off ─────────────────────────
-- all_off not pressed, the default caps, no sweep yet. Every kind off
-- (writes nothing), with its default caps (design 2.3) and its longest life.
insert into public.platform_auto_response_state (id) values (true);
insert into public.platform_auto_response_kinds (kind, caps) values
  ('end_unexplained_session',   '{"per_hour": 3,   "per_target_day": 1, "life_seconds": 0}'::jsonb),
  ('slow_public_source',        '{"per_hour": 100, "per_target_day": 3, "life_seconds": 900}'::jsonb),
  ('prove_again_new_place',     '{"per_hour": 50,  "per_target_day": 3, "life_seconds": 86400}'::jsonb),
  ('prove_again_export_burst',  '{"per_hour": 10,  "per_target_day": 2, "life_seconds": 3600}'::jsonb),
  ('keep_restore_point',        '{"per_hour": 3,   "per_target_day": 1, "life_seconds": 2592000}'::jsonb),
  ('pause_auto_delete',         '{"per_hour": 3,   "per_target_day": 1, "life_seconds": 604800}'::jsonb),
  ('hold_invites_after_not_me', '{"per_hour": 10,  "per_target_day": 1, "life_seconds": 604800}'::jsonb),
  ('require_code_after_not_me', '{"per_hour": 10,  "per_target_day": 1, "life_seconds": 604800}'::jsonb);

-- ── Private helpers ──────────────────────────────────────────────────────────
-- Was this write made by the setter's own statement? The guard of the state
-- or of the kinds passes the context it read (GET DIAGNOSTICS PG_CONTEXT),
-- its own name and the setter's statement for its table, word for word. True
-- only when the setter's transaction flag (stockpilot.auto_response_set,
-- this transaction's id) is up and the write is that statement, run by
-- platform_auto_response_set itself.
create function public._platform_auto_response_by_setter(p_context text, p_guard text, p_statement text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_setter text := pg_catalog.to_regprocedure(
    'public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamp with time zone, text, text, uuid, timestamp with time zone)')::text;
  v_nl     integer;
  v_own    text;
  v_rest   text;
  v_head   text;
begin
  if coalesce(pg_catalog.current_setting('stockpilot.auto_response_set', true), '')
     is distinct from pg_catalog.pg_current_xact_id()::text then
    return false;
  end if;
  if v_setter is null or p_context is null or p_guard is null or p_statement is null then
    return false;
  end if;
  v_nl := pg_catalog.strpos(p_context, E'\n');
  if v_nl = 0 then
    return false;
  end if;
  -- The guard's own line, then the statement, then the setter's line.
  v_own := 'PL/pgSQL function ' || p_guard || ' line ';
  if pg_catalog.left(p_context, pg_catalog.length(v_own)) is distinct from v_own
     or pg_catalog.substr(pg_catalog.left(p_context, v_nl - 1), pg_catalog.length(v_own) + 1) !~ '^[0-9]+ at GET DIAGNOSTICS$' then
    return false;
  end if;
  v_rest := pg_catalog.substr(p_context, v_nl + 1);
  v_head := 'SQL statement "' || p_statement || '"' || E'\n' || 'PL/pgSQL function ' || v_setter || ' line ';
  if pg_catalog.left(v_rest, pg_catalog.length(v_head)) is distinct from v_head then
    return false;
  end if;
  return pg_catalog.substr(v_rest, pg_catalog.length(v_head) + 1) ~ '^[0-9]+ at SQL statement(\n|$)';
end;
$$;

revoke all on function public._platform_auto_response_by_setter(text, text, text) from public, anon, authenticated, service_role;

comment on function public._platform_auto_response_by_setter(text, text, text) is
  'Private (0484). True when a write to the automatic response state or kinds is platform_auto_response_set''s own statement under its transaction flag (stockpilot.auto_response_set). Called by the two guards with the context they read. SECURITY INVOKER. No API role may execute it.';

-- Is this decision in force now? It acted, it is not undone, it has not
-- expired, its kind is on (with a signature of its shape) and, for a
-- restriction, all-off is not pressed and it was decided under the kind's
-- current on. A preservation (keep_restore_point, pause_auto_delete) stays
-- in force while all-off is pressed (the integrator's decision on 7.1 Q2).
-- A single act (end_unexplained_session) is never in force.
create function public._platform_auto_response_live(p_id uuid)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
begin
  return coalesce((
    select r.outcome = 'acted'
           and r.expires_at > pg_catalog.now()
           and not exists (select 1 from public.platform_auto_response_followups f
                            where f.response_id = r.id and f.step = 'undone')
           and k.mode = 'on'
           and coalesce(k.mode_signature, '') ~ '^[0-9a-f]{64}$'
           and (r.kind in ('keep_restore_point', 'pause_auto_delete')
                or (not s.all_off and r.decided_at >= k.mode_changed_at))
      from public.platform_auto_responses r
      join public.platform_auto_response_kinds k on k.kind = r.kind
      join public.platform_auto_response_state s on s.id
     where r.id = p_id), false);
end;
$$;

revoke all on function public._platform_auto_response_live(uuid) from public, anon, authenticated, service_role;

comment on function public._platform_auto_response_live(uuid) is
  'Private (0484). The in-force rule of one automatic response decision: acted, not undone, not expired, its kind on with a signature of its shape, and for a restriction all_off not pressed and decided at or after the kind''s mode_changed_at; a preservation (keep_restore_point, pause_auto_delete) ignores all_off. False for a missing row. Read by platform_auto_response_in_force, _undo and _list. SECURITY INVOKER. No API role may execute it.';

-- ── The guards (triggers on the new tables only) ─────────────────────────────
-- SECURITY INVOKER: no API role can write these tables, so they run for the
-- functions below (as their owner) and for a direct write by the owner.

-- The state row: never inserted again, never deleted. As the setter's own
-- statement it may change. Otherwise all-off may be pressed (the trigger
-- records the press as a change made in the database) and the sweep's
-- heartbeat may change; all-off may not be released and the caps may not
-- change.
create function public._platform_auto_response_state_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ctx text;
begin
  if tg_op <> 'UPDATE' then
    raise exception 'auto_response_kept'
      using errcode = '55000', hint = 'auto_response_kept',
            detail = 'The automatic response state is one row, made by its migration; it is never inserted again or deleted.';
  end if;
  get diagnostics v_ctx = pg_context;
  if public._platform_auto_response_by_setter(v_ctx, 'public._platform_auto_response_state_guard()',
       'update public.platform_auto_response_state as s set all_off = v_s.all_off, all_off_at = v_s.all_off_at, all_off_by = v_s.all_off_by, all_off_via = v_s.all_off_via, caps = v_s.caps where s.id = v_s.id') then
    return new;
  end if;

  if old.all_off and not new.all_off then
    raise exception 'auto_response_rearm_refused'
      using errcode = '55000', hint = 'auto_response_rearm_refused',
            detail = 'All automatic response is turned back on only from the platform console, with a fresh code.';
  end if;
  if new.id is distinct from old.id or new.caps is distinct from old.caps then
    raise exception 'auto_response_state_changed_wrongly'
      using errcode = '55000', hint = 'auto_response_state_changed_wrongly',
            detail = 'The caps change only from the platform console.';
  end if;
  if new.all_off and not old.all_off then
    new.all_off_at  := pg_catalog.now();
    new.all_off_by  := null;
    new.all_off_via := 'database';
    insert into public.platform_auto_response_changes (via, name, old_value, new_value)
    values ('database', 'all_off', 'false'::jsonb, 'true'::jsonb);
    return new;
  end if;
  if (new.all_off_at, new.all_off_by, new.all_off_via) is distinct from (old.all_off_at, old.all_off_by, old.all_off_via) then
    raise exception 'auto_response_state_changed_wrongly'
      using errcode = '55000', hint = 'auto_response_state_changed_wrongly';
  end if;
  return new;
end;
$$;

-- A kind: never inserted again, never deleted. As the setter's own statement
-- it may change. Otherwise a trip may be added (the decide function's,
-- the safe direction) and the mode may be lowered to off (the trigger clears
-- what belongs to the mode and records the change as made in the
-- database); nothing else changes, a trip is never cleared and the mode is
-- never raised.
create function public._platform_auto_response_kinds_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ctx text;
begin
  if tg_op <> 'UPDATE' then
    raise exception 'auto_response_kept'
      using errcode = '55000', hint = 'auto_response_kept',
            detail = 'The eight kinds are made by their migration; a kind is never inserted or deleted.';
  end if;
  get diagnostics v_ctx = pg_context;
  if public._platform_auto_response_by_setter(v_ctx, 'public._platform_auto_response_kinds_guard()',
       'update public.platform_auto_response_kinds as k set mode = v_k.mode, mode_changed_at = v_k.mode_changed_at, mode_changed_by = v_k.mode_changed_by, mode_change_id = v_k.mode_change_id, mode_signature = v_k.mode_signature, review_ref = v_k.review_ref, record_only_since = v_k.record_only_since, tripped_at = v_k.tripped_at, tripped_cap = v_k.tripped_cap, caps = v_k.caps where k.kind = v_k.kind') then
    return new;
  end if;

  if new.mode = 'on'
     and (old.mode <> 'on'
          or (new.mode_changed_at, new.mode_changed_by, new.mode_change_id, new.mode_signature, new.review_ref,
              new.record_only_since)
             is distinct from (old.mode_changed_at, old.mode_changed_by, old.mode_change_id, old.mode_signature,
                               old.review_ref, old.record_only_since)) then
    raise exception 'auto_response_on_refused'
      using errcode = '55000', hint = 'auto_response_on_refused',
            detail = 'A kind is set on only from the platform console, with a fresh code, a review and a signature.';
  end if;
  if old.tripped_at is not null
     and (new.tripped_at, new.tripped_cap) is distinct from (old.tripped_at, old.tripped_cap) then
    raise exception 'auto_response_resume_refused'
      using errcode = '55000', hint = 'auto_response_resume_refused',
            detail = 'A tripped kind is resumed only from the platform console, with a fresh code.';
  end if;
  if new.kind is distinct from old.kind or new.caps is distinct from old.caps
     or (new.mode is distinct from old.mode and new.mode <> 'off') then
    raise exception 'auto_response_kind_changed_wrongly'
      using errcode = '55000', hint = 'auto_response_kind_changed_wrongly',
            detail = 'Directly, a kind may only be turned off; everything else changes from the platform console.';
  end if;
  if new.mode is distinct from old.mode then
    new.mode_changed_at   := pg_catalog.now();
    new.mode_changed_by   := null;
    new.mode_change_id    := null;
    new.mode_signature    := null;
    new.review_ref        := null;
    new.record_only_since := null;
    insert into public.platform_auto_response_changes (via, name, kind, old_value, new_value)
    values ('database', 'mode', old.kind, pg_catalog.to_jsonb(old.mode), '"off"'::jsonb);
    return new;
  end if;
  if (new.mode_changed_at, new.mode_changed_by, new.mode_change_id, new.mode_signature, new.review_ref,
      new.record_only_since)
     is distinct from (old.mode_changed_at, old.mode_changed_by, old.mode_change_id, old.mode_signature,
                       old.review_ref, old.record_only_since) then
    raise exception 'auto_response_kind_changed_wrongly'
      using errcode = '55000', hint = 'auto_response_kind_changed_wrongly',
            detail = 'Directly, a kind may only be turned off; everything else changes from the platform console.';
  end if;
  return new;
end;
$$;

-- A decision: never changed but for its source hash, cleared 24 hours after
-- it ends; never deleted until 400 days after it was decided.
create function public._platform_auto_responses_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.decided_at < pg_catalog.now() - interval '400 days' then
      return old;
    end if;
    raise exception 'auto_response_record_append_only'
      using errcode = '55000', hint = 'auto_response_record_append_only',
            detail = 'A decision is kept 400 days; only the purge removes it after that.';
  end if;
  if old.target_source_hash is not null and new.target_source_hash is null
     and old.expires_at <= pg_catalog.now() - interval '24 hours'
     and (pg_catalog.to_jsonb(new) - 'target_source_hash') = (pg_catalog.to_jsonb(old) - 'target_source_hash') then
    return new;
  end if;
  raise exception 'auto_response_record_append_only'
    using errcode = '55000', hint = 'auto_response_record_append_only',
          detail = 'A decision is never changed; what happens to it later is a follow-up row. Only its source hash is cleared, 24 hours after it ends.';
end;
$$;

-- A follow-up: never changed; deleted only with its decision.
create function public._platform_auto_response_followups_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.platform_auto_responses r where r.id = old.response_id) then
    return old;
  end if;
  raise exception 'auto_response_record_append_only'
    using errcode = '55000', hint = 'auto_response_record_append_only',
          detail = 'A follow-up is never changed; it goes only with its decision.';
end;
$$;

-- A change row: never changed, never deleted.
create function public._platform_auto_response_changes_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'auto_response_record_append_only'
    using errcode = '55000', hint = 'auto_response_record_append_only',
          detail = 'The change history of automatic response is never changed or deleted.';
end;
$$;

-- An overflow count: its kind and hour never change and no count goes down;
-- deleted only 400 days after its hour.
create function public._platform_auto_response_overflow_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.hour < pg_catalog.now() - interval '400 days' then
      return old;
    end if;
  elsif new.kind = old.kind and new.hour = old.hour and new.decisions >= old.decisions and new.slots >= old.slots
        and not exists (select 1 from pg_catalog.jsonb_each(old.why_not_counts) e
                         where coalesce(new.why_not_counts -> e.key, '0'::jsonb) < e.value) then
    return new;
  end if;
  raise exception 'auto_response_overflow_changed_wrongly'
    using errcode = '55000', hint = 'auto_response_overflow_changed_wrongly',
          detail = 'An overflow count only goes up; it is removed only 400 days after its hour.';
end;
$$;

create function public._platform_auto_response_refuse_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'auto_response_truncate_refused'
    using errcode = '55000', hint = 'auto_response_truncate_refused',
          detail = 'Automatic response''s state, kinds, record, follow-ups, overflow and changes are never truncated.';
end;
$$;

revoke all on function public._platform_auto_response_state_guard() from public, anon, authenticated, service_role;
revoke all on function public._platform_auto_response_kinds_guard() from public, anon, authenticated, service_role;
revoke all on function public._platform_auto_responses_guard() from public, anon, authenticated, service_role;
revoke all on function public._platform_auto_response_followups_guard() from public, anon, authenticated, service_role;
revoke all on function public._platform_auto_response_changes_guard() from public, anon, authenticated, service_role;
revoke all on function public._platform_auto_response_overflow_guard() from public, anon, authenticated, service_role;
revoke all on function public._platform_auto_response_refuse_truncate() from public, anon, authenticated, service_role;

create trigger platform_auto_response_state_guard
  before insert or update or delete on public.platform_auto_response_state
  for each row execute function public._platform_auto_response_state_guard();
create trigger platform_auto_response_state_no_truncate
  before truncate on public.platform_auto_response_state
  for each statement execute function public._platform_auto_response_refuse_truncate();

create trigger platform_auto_response_kinds_guard
  before insert or update or delete on public.platform_auto_response_kinds
  for each row execute function public._platform_auto_response_kinds_guard();
create trigger platform_auto_response_kinds_no_truncate
  before truncate on public.platform_auto_response_kinds
  for each statement execute function public._platform_auto_response_refuse_truncate();

create trigger platform_auto_responses_guard
  before update or delete on public.platform_auto_responses
  for each row execute function public._platform_auto_responses_guard();
create trigger platform_auto_responses_no_truncate
  before truncate on public.platform_auto_responses
  for each statement execute function public._platform_auto_response_refuse_truncate();

create trigger platform_auto_response_followups_guard
  before update or delete on public.platform_auto_response_followups
  for each row execute function public._platform_auto_response_followups_guard();
create trigger platform_auto_response_followups_no_truncate
  before truncate on public.platform_auto_response_followups
  for each statement execute function public._platform_auto_response_refuse_truncate();

create trigger platform_auto_response_changes_guard
  before update or delete on public.platform_auto_response_changes
  for each row execute function public._platform_auto_response_changes_guard();
create trigger platform_auto_response_changes_no_truncate
  before truncate on public.platform_auto_response_changes
  for each statement execute function public._platform_auto_response_refuse_truncate();

create trigger platform_auto_response_overflow_guard
  before update or delete on public.platform_auto_response_overflow
  for each row execute function public._platform_auto_response_overflow_guard();
create trigger platform_auto_response_overflow_no_truncate
  before truncate on public.platform_auto_response_overflow
  for each statement execute function public._platform_auto_response_refuse_truncate();

comment on function public._platform_auto_response_state_guard() is
  'platform_auto_response_state_guard (0484): the one row is never inserted again or deleted (55000 auto_response_kept); except as platform_auto_response_set''s own statement, all_off never goes from true to false (55000 auto_response_rearm_refused) and the caps never change (55000 auto_response_state_changed_wrongly); a direct press of all_off is taken and recorded as a change via database.';
comment on function public._platform_auto_response_kinds_guard() is
  'platform_auto_response_kinds_guard (0484): a kind is never inserted or deleted (55000 auto_response_kept); except as platform_auto_response_set''s own statement, a mode of on is refused (55000 auto_response_on_refused), a trip is never cleared or changed (55000 auto_response_resume_refused), and nothing changes but a trip added or the mode lowered to off (55000 auto_response_kind_changed_wrongly), which clears the on''s signature, change id and review and the record-only time and is recorded as a change via database.';
comment on function public._platform_auto_responses_guard() is
  'platform_auto_responses_guard (0484): a decision is never changed but for target_source_hash cleared 24 hours after expires_at, and never deleted until 400 days after decided_at (55000 auto_response_record_append_only).';
comment on function public._platform_auto_response_followups_guard() is
  'platform_auto_response_followups_guard (0484): a follow-up is never changed, and deleted only with its decision (55000 auto_response_record_append_only).';
comment on function public._platform_auto_response_changes_guard() is
  'platform_auto_response_changes_guard (0484): a change row is never changed or deleted (55000 auto_response_record_append_only).';
comment on function public._platform_auto_response_overflow_guard() is
  'platform_auto_response_overflow_guard (0484): an overflow count keeps its kind and hour and never goes down, and is deleted only 400 days after its hour (55000 auto_response_overflow_changed_wrongly).';
comment on function public._platform_auto_response_refuse_truncate() is
  'Refuses TRUNCATE of automatic response''s state, kinds, record, follow-ups, overflow and changes (0484): 55000 auto_response_truncate_refused.';

-- ── 8. The decision ──────────────────────────────────────────────────────────
-- The ask (p_ask, an object): kind; signal_reason; signal_ref; the target
-- fields the kind takes (target_user_id, target_session_id, target_org_id,
-- target_object_id; for a source target_source_hash and family); params;
-- life_seconds. The web's view (p_web, an object): armed, signature_ok and
-- admin_clear (booleans, each required); skip (no_second_factor or
-- not_eligible, when the web found the target not eligible); admin_networks
-- (the admin's devices' addresses hashed under the target hash's day key,
-- at most 50). p_admin_emails: the platform admin allowlist as the web read
-- it.
create function public.platform_auto_response_decide(
  p_ask          jsonb,
  p_admin_emails text[],
  p_web          jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  -- THE EIGHT KINDS: the action each records, the target it takes and its
  -- longest life in seconds (a maximum the console can shorten, never
  -- raise). Written here and nowhere else in a function; the record's
  -- checks hold the same facts, and this file's test holds them equal.
  c_kinds constant jsonb := '{
    "end_unexplained_session":   {"action": "end_session",        "target": "session",       "max_life": 0},
    "slow_public_source":        {"action": "slow_public_source", "target": "source",        "max_life": 900},
    "prove_again_new_place":     {"action": "prove_again",        "target": "session",       "max_life": 86400},
    "prove_again_export_burst":  {"action": "prove_again",        "target": "account",       "max_life": 3600},
    "keep_restore_point":        {"action": "keep_restore_point", "target": "restore_point", "max_life": 2592000},
    "pause_auto_delete":         {"action": "pause_auto_delete",  "target": "organization",  "max_life": 604800},
    "hold_invites_after_not_me": {"action": "hold_invites",       "target": "invite_set",    "max_life": 604800},
    "require_code_after_not_me": {"action": "require_code_7d",    "target": "account",       "max_life": 604800}
  }';
  -- The kinds that act on a person (the global people cap), and those that
  -- count toward one organization's people cap.
  c_people_kinds constant text[] := array['end_unexplained_session', 'prove_again_new_place', 'prove_again_export_burst',
                                          'hold_invites_after_not_me', 'require_code_after_not_me'];
  c_org_kinds    constant text[] := array['prove_again_new_place', 'prove_again_export_burst',
                                          'hold_invites_after_not_me', 'require_code_after_not_me'];
  -- The public form families a source may be slowed on: the eleven of the
  -- security events record but the public API and webhooks (design 4.2).
  c_families     constant text[] := array['public_order', 'public_return', 'public_catalog', 'share_link', 'unsubscribe',
                                          'support', 'password_reset', 'isbn_lookup', 'sign_in_alert'];
  c_ask_keys     constant text[] := array['kind', 'signal_reason', 'signal_ref', 'target_user_id', 'target_session_id',
                                          'target_org_id', 'target_object_id', 'target_source_hash', 'family', 'params',
                                          'life_seconds'];
  c_web_keys     constant text[] := array['armed', 'signature_ok', 'admin_clear', 'skip', 'admin_networks'];
  -- The most allowlist addresses read, and admin network hashes taken.
  c_max_emails   constant integer  := 20;
  c_max_networks constant integer  := 50;
  c_hour         constant interval := '1 hour';
  c_day          constant interval := '24 hours';
  c_uuid         constant text     := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_now      timestamptz := pg_catalog.now();
  v_answer   jsonb := pg_catalog.jsonb_build_object('refused', null, 'response_id', null, 'outcome', null, 'why_not', null,
                                                    'expires_at', null, 'took_slot', false, 'tripped', null,
                                                    'written', false, 'overflow', false, 'mode', null);
  v_kind     text;
  v_k        jsonb;
  v_target   text;
  v_reason   text;
  v_ref      text;
  v_ref_at   timestamptz;
  v_m        text[];
  v_f        text;
  v_v        jsonb;
  v_user     uuid;
  v_session  uuid;
  v_org      uuid;
  v_object   uuid;
  v_hash     text;
  v_family   text;
  v_params   jsonb;
  v_life     bigint;
  v_armed    boolean;
  v_sig_ok   boolean;
  v_clear    boolean;
  v_skip     text;
  v_backstop text[] := '{}'::text[];
  v_state    public.platform_auto_response_state;
  v_kr       public.platform_auto_response_kinds;
  v_expires  timestamptz;
  v_emails   text[];
  v_admin    text;
  v_found    uuid;
  v_email    text;
  v_outcome  text;
  v_why      text;
  v_gate     text;
  v_trip     text;
  v_slot     boolean := false;
  v_count    bigint;
  v_hour     timestamptz;
  v_id       uuid;
begin
  -- The grant is the gate: service_role only. A second lock that names no
  -- gate: the role setting names the caller inside this body too (0413).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  -- ── The ask. Every field is tested before it is used; none makes this
  -- raise. A refusal names the field's kind, never its value, and writes
  -- nothing.
  if p_ask is null or pg_catalog.jsonb_typeof(p_ask) is distinct from 'object'
     or exists (select 1 from pg_catalog.jsonb_object_keys(p_ask) k where k <> all (c_ask_keys)) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_an_ask');
  end if;
  if pg_catalog.jsonb_typeof(p_ask -> 'kind') is distinct from 'string' or not (c_kinds ? (p_ask ->> 'kind')) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_kind');
  end if;
  v_kind   := p_ask ->> 'kind';
  v_k      := c_kinds -> v_kind;
  v_target := v_k ->> 'target';

  -- The signal: a word, and a row id or reason|minute (a whole UTC minute,
  -- read back and written again, never ahead of now; its reason the
  -- signal's).
  if pg_catalog.jsonb_typeof(p_ask -> 'signal_reason') is distinct from 'string'
     or pg_catalog.jsonb_typeof(p_ask -> 'signal_ref') is distinct from 'string' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_signal');
  end if;
  v_reason := p_ask ->> 'signal_reason';
  v_ref    := p_ask ->> 'signal_ref';
  if v_reason !~ '^[a-z][a-z0-9_.]{0,63}$' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_signal');
  end if;
  if v_ref !~ c_uuid then
    v_m := pg_catalog.regexp_match(v_ref, '^([a-z][a-z0-9_.]{0,63})[|]([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-5][0-9])Z$');
    if v_m is null or v_m[1] <> v_reason then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_signal');
    end if;
    begin
      v_ref_at := (v_m[2] || ' ' || v_m[3] || ':00+00')::timestamptz;
    exception when others then
      v_ref_at := null;
    end;
    if v_ref_at is null or pg_catalog.to_char(v_ref_at, 'YYYY-MM-DD HH24:MI') <> v_m[2] || ' ' || v_m[3]
       or v_ref_at > v_now + interval '1 minute' then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_signal');
    end if;
  end if;

  -- The target: each id absent, null or a uuid; the hash 32 hex digits; the
  -- family one the kind may slow; then exactly the fields the kind takes.
  foreach v_f in array array['target_user_id', 'target_session_id', 'target_org_id', 'target_object_id'] loop
    v_v := p_ask -> v_f;
    if v_v is not null and pg_catalog.jsonb_typeof(v_v) <> 'null'
       and (pg_catalog.jsonb_typeof(v_v) <> 'string' or pg_catalog.lower(v_v #>> '{}') !~ c_uuid) then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_target');
    end if;
  end loop;
  v_user    := pg_catalog.lower(p_ask ->> 'target_user_id')::uuid;
  v_session := pg_catalog.lower(p_ask ->> 'target_session_id')::uuid;
  v_org     := pg_catalog.lower(p_ask ->> 'target_org_id')::uuid;
  v_object  := pg_catalog.lower(p_ask ->> 'target_object_id')::uuid;
  v_v := p_ask -> 'target_source_hash';
  if v_v is not null and pg_catalog.jsonb_typeof(v_v) <> 'null' then
    if pg_catalog.jsonb_typeof(v_v) <> 'string' or (v_v #>> '{}') !~ '^[0-9a-f]{32}$' then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_target');
    end if;
    v_hash := v_v #>> '{}';
  end if;
  v_v := p_ask -> 'family';
  if v_v is not null and pg_catalog.jsonb_typeof(v_v) <> 'null' then
    if pg_catalog.jsonb_typeof(v_v) <> 'string' or (v_v #>> '{}') <> all (c_families) then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_target');
    end if;
    v_family := v_v #>> '{}';
  end if;
  if not (case v_target
            when 'session' then v_user is not null and v_session is not null
                                and v_object is null and v_hash is null and v_family is null
            when 'account' then v_user is not null and v_session is null
                                and v_object is null and v_hash is null and v_family is null
            when 'invite_set' then v_user is not null and v_session is null
                                   and v_object is null and v_hash is null and v_family is null
            when 'source' then v_hash is not null and v_family is not null and v_user is null and v_session is null
                               and v_org is null and v_object is null
            when 'organization' then v_org is not null and v_user is null and v_session is null
                                     and v_object is null and v_hash is null and v_family is null
            when 'restore_point' then v_org is not null and v_object is not null and v_user is null and v_session is null
                                      and v_hash is null and v_family is null
            else false end) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_target');
  end if;
  -- A source is slowed on its family's own refusals, dated to the minute
  -- (the hash belongs to that minute's UTC day).
  if v_target = 'source' and (v_reason <> v_family || '_paused' or v_ref_at is null) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_signal');
  end if;

  -- The params: numbers and fixed words only (the record's own check), and
  -- for a source the step of its chain: 1, 2 or 3, of 5, 10 or 15 minutes.
  v_params := coalesce(p_ask -> 'params', '{}'::jsonb);
  if pg_catalog.jsonb_typeof(v_params) = 'null' then
    v_params := '{}'::jsonb;
  end if;
  if pg_catalog.jsonb_typeof(v_params) <> 'object' or pg_catalog.octet_length(v_params::text) > 1000
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(v_params)) > 8
     or exists (select 1 from pg_catalog.jsonb_each(v_params) e
                 where e.key !~ '^[a-z][a-z0-9_]{0,31}$'
                    or not ((pg_catalog.jsonb_typeof(e.value) = 'number' and (e.value #>> '{}') ~ '^[0-9]{1,9}$')
                            or (pg_catalog.jsonb_typeof(e.value) = 'string' and (e.value #>> '{}') ~ '^[a-z][a-z0-9_]{0,31}$')
                            or pg_catalog.jsonb_typeof(e.value) = 'boolean')) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_params');
  end if;
  if v_kind = 'slow_public_source'
     and not ((select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(v_params)) = 2
              and pg_catalog.jsonb_typeof(v_params -> 'step') = 'number'
              and pg_catalog.jsonb_typeof(v_params -> 'minutes') = 'number'
              and (v_params ->> 'minutes') is not distinct from
                  case v_params ->> 'step' when '1' then '5' when '2' then '10' when '3' then '15' end) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_params');
  end if;

  -- The life asked for: whole seconds, never past the kind's longest; a
  -- source's the minutes of its step.
  if pg_catalog.jsonb_typeof(p_ask -> 'life_seconds') is distinct from 'number'
     or (p_ask ->> 'life_seconds') !~ '^[0-9]{1,8}$' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_life');
  end if;
  v_life := (p_ask ->> 'life_seconds')::bigint;
  if v_life > (v_k ->> 'max_life')::bigint then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_life');
  end if;
  if v_kind = 'slow_public_source' then
    if v_life <> (v_params ->> 'minutes')::bigint * 60 then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_life');
    end if;
  end if;

  -- The web's view.
  if p_web is null or pg_catalog.jsonb_typeof(p_web) is distinct from 'object'
     or exists (select 1 from pg_catalog.jsonb_object_keys(p_web) k where k <> all (c_web_keys))
     or pg_catalog.jsonb_typeof(p_web -> 'armed') is distinct from 'boolean'
     or pg_catalog.jsonb_typeof(p_web -> 'signature_ok') is distinct from 'boolean'
     or pg_catalog.jsonb_typeof(p_web -> 'admin_clear') is distinct from 'boolean' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_web');
  end if;
  v_armed  := (p_web ->> 'armed')::boolean;
  v_sig_ok := (p_web ->> 'signature_ok')::boolean;
  v_clear  := (p_web ->> 'admin_clear')::boolean;
  v_v := p_web -> 'skip';
  if v_v is not null and pg_catalog.jsonb_typeof(v_v) <> 'null' then
    if pg_catalog.jsonb_typeof(v_v) <> 'string' or (v_v #>> '{}') not in ('no_second_factor', 'not_eligible') then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_web');
    end if;
    v_skip := v_v #>> '{}';
  end if;
  v_v := p_web -> 'admin_networks';
  if v_v is not null and pg_catalog.jsonb_typeof(v_v) <> 'null' then
    if pg_catalog.jsonb_typeof(v_v) <> 'array' or pg_catalog.jsonb_array_length(v_v) > c_max_networks
       or exists (select 1 from pg_catalog.jsonb_array_elements(v_v) a(x)
                   where pg_catalog.jsonb_typeof(a.x) <> 'string' or (a.x #>> '{}') !~ '^[0-9a-f]{32}$') then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_web');
    end if;
    select coalesce(pg_catalog.array_agg(a.x #>> '{}'), '{}'::text[]) into v_backstop
      from pg_catalog.jsonb_array_elements(v_v) a(x);
  end if;

  -- ── One decision at a time (the follow-up, the undo, the setter, the
  -- sweep and the purge take the same lock), so a duplicate, every cap and
  -- the flood ceiling are counted exactly and two decisions never both take
  -- the last slot. Its own key. A call that waits 2 s for its turn ends with
  -- 55P03 (the function's lock_timeout).
  perform pg_catalog.pg_advisory_xact_lock(4840001);

  select s.* into v_state from public.platform_auto_response_state s where s.id;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_state');
  end if;
  select k.* into v_kr from public.platform_auto_response_kinds k where k.kind = v_kind;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_kind');
  end if;
  v_answer := v_answer || pg_catalog.jsonb_build_object('mode', v_kr.mode);
  -- A kind that is off writes nothing.
  if v_kr.mode is distinct from 'record_only' and v_kr.mode is distinct from 'on' then
    return v_answer || pg_catalog.jsonb_build_object('outcome', 'skipped', 'why_not', 'kind_off');
  end if;

  -- When it would lapse: the life asked for or the kind's own, the shorter;
  -- for a source never past the end of its hash's UTC day.
  v_expires := v_now + pg_catalog.make_interval(secs => least(v_life, (v_kr.caps ->> 'life_seconds')::bigint));
  if v_target = 'source' then
    v_expires := least(v_expires, pg_catalog.date_trunc('day', v_ref_at) + interval '1 day');
  end if;

  -- ── The platform admin's exemption, the database's half (design 2.5).
  -- The allowlist must be one to 20 addresses, each of an address's shape;
  -- a session must still exist and be the account the web named; the
  -- account's sign-in email (any account: confirmed or not, disabled or
  -- not) must not be on the list; a source's hash must not be one of the
  -- admin's networks, and for its day the networks must be known (a noted
  -- row of that day, or the web's own list). Any read that fails, and any
  -- list that is empty or cannot be read, is cannot_tell.
  v_admin := 'clear';
  begin
    if p_admin_emails is null or pg_catalog.cardinality(p_admin_emails) < 1
       or pg_catalog.cardinality(p_admin_emails) > c_max_emails then
      v_admin := 'cannot_tell';
    else
      select pg_catalog.array_agg(pg_catalog.lower(pg_catalog.btrim(e.x))) into v_emails
        from pg_catalog.unnest(p_admin_emails) e(x);
      if exists (select 1 from pg_catalog.unnest(v_emails) e(x)
                  where e.x is null or pg_catalog.char_length(e.x) not between 3 and 320
                     or e.x !~ '^[^@[:space:]]+@[^@[:space:]]+$') then
        v_admin := 'cannot_tell';
      end if;
    end if;
    if v_admin = 'clear' and v_target = 'session' then
      select s.user_id into v_found from auth.sessions s where s.id = v_session;
      if not found or v_found is distinct from v_user then
        v_admin := 'cannot_tell';
      end if;
    end if;
    if v_admin = 'clear' and v_target in ('session', 'account', 'invite_set') then
      select u.email into v_email from auth.users u where u.id = v_user;
      if not found then
        v_admin := 'cannot_tell';
      elsif v_email is not null and pg_catalog.lower(pg_catalog.btrim(v_email)) = any (v_emails) then
        v_admin := 'admin_target';
      end if;
    end if;
    if v_admin = 'clear' and v_target = 'source' then
      if v_hash = any (v_backstop)
         or exists (select 1 from public.platform_admin_networks n where n.source_hash = v_hash) then
        v_admin := 'admin_target';
      elsif pg_catalog.cardinality(v_backstop) = 0
            and not exists (select 1 from public.platform_admin_networks n
                             where n.day = (v_ref_at at time zone 'UTC')::date) then
        v_admin := 'cannot_tell';
      end if;
    end if;
  exception when others then
    v_admin := 'cannot_tell';
  end;

  -- ── What the decision is. Skipped: the admin, cannot tell, a target the
  -- web found not eligible, a source whose day has ended, a duplicate, a
  -- target or organization past its cap. Would have: a tripped kind, a cap
  -- of the kind or of all kinds full (with the kind on and nothing else in
  -- the way, that trips it, or all kinds), all-off pressed, record only,
  -- not armed, the signature. Acted: none of these.
  if v_admin <> 'clear' then
    v_outcome := 'skipped';
    v_why := v_admin;
  elsif not v_clear then
    v_outcome := 'skipped';
    v_why := 'cannot_tell';
  elsif v_skip is not null then
    v_outcome := 'skipped';
    v_why := v_skip;
  elsif v_expires <= v_now and v_target = 'source' then
    v_outcome := 'skipped';
    v_why := 'not_eligible';
  end if;
  if v_expires < v_now then
    v_expires := v_now;
  end if;

  -- The same kind and target already in force (or, in record only, would
  -- have been).
  if v_outcome is null
     and exists (select 1 from public.platform_auto_responses r
                  where r.kind = v_kind and r.took_slot and r.expires_at > v_now
                    and case v_target
                          when 'session' then r.target_session_id = v_session
                          when 'source' then r.family = v_family and r.target_source_hash = v_hash
                          when 'organization' then r.target_org_id = v_org
                          when 'restore_point' then r.target_org_id = v_org and r.target_object_id = v_object
                          else r.target_user_id = v_user end
                    and not exists (select 1 from public.platform_auto_response_followups f
                                     where f.response_id = r.id and f.step = 'undone')) then
    v_outcome := 'skipped';
    v_why := 'duplicate';
  end if;

  if v_outcome is null and v_kr.tripped_at is not null then
    v_outcome := 'would_have';
    v_why := 'kind_tripped';
  end if;

  -- Per target, 24 hours: this kind on the same target (an account for a
  -- session, an account or its invites; an organization; a source on a
  -- family), and any kind on one account.
  if v_outcome is null then
    select pg_catalog.count(*) into v_count
      from public.platform_auto_responses r
     where r.kind = v_kind and r.took_slot and r.decided_at > v_now - c_day
       and case v_target
             when 'source' then r.family = v_family and r.target_source_hash = v_hash
             when 'organization' then r.target_org_id = v_org
             when 'restore_point' then r.target_org_id = v_org
             else r.target_user_id = v_user end;
    if v_count >= (v_kr.caps ->> 'per_target_day')::bigint then
      v_outcome := 'skipped';
      v_why := 'cap_target';
    elsif v_user is not null
          and (select pg_catalog.count(*) from public.platform_auto_responses r
                where r.took_slot and r.decided_at > v_now - c_day and r.target_user_id = v_user)
              >= (v_state.caps ->> 'account_per_day')::bigint then
      v_outcome := 'skipped';
      v_why := 'cap_target';
    end if;
  end if;

  -- One organization's actions on people, 24 hours.
  if v_outcome is null and v_kind = any (c_org_kinds) and v_org is not null
     and (select pg_catalog.count(*) from public.platform_auto_responses r
           where r.took_slot and r.decided_at > v_now - c_day and r.target_org_id = v_org
             and r.kind = any (c_org_kinds))
         >= (v_state.caps ->> 'org_people_per_day')::bigint then
    v_outcome := 'skipped';
    v_why := 'cap_org';
  end if;

  if v_outcome is null then
    -- What would keep it from acting, the caps aside.
    v_gate := case when v_state.all_off then 'all_off'
                   when v_kr.mode = 'record_only' then 'record_only'
                   when not v_armed then 'not_armed'
                   when not v_sig_ok or coalesce(v_kr.mode_signature, '') !~ '^[0-9a-f]{64}$' then 'signature_invalid'
              end;
    v_hour := pg_catalog.date_trunc('hour', v_now);
    -- The kind's hour: the slots of its rows in the last hour and of its
    -- overflow counts of this clock hour and the one before.
    select (select pg_catalog.count(*) from public.platform_auto_responses r
             where r.kind = v_kind and r.took_slot and r.decided_at > v_now - c_hour)
           + coalesce((select pg_catalog.sum(o.slots) from public.platform_auto_response_overflow o
                        where o.kind = v_kind and o.hour >= v_hour - c_hour), 0)
      into v_count;
    if v_count >= (v_kr.caps ->> 'per_hour')::bigint then
      v_outcome := 'would_have';
      v_why := 'cap_kind_hour';
      if v_gate is null then
        v_trip := 'kind';
      end if;
    else
      -- All kinds' hour, and the hour's actions on people.
      select (select pg_catalog.count(*) from public.platform_auto_responses r
               where r.took_slot and r.decided_at > v_now - c_hour)
             + coalesce((select pg_catalog.sum(o.slots) from public.platform_auto_response_overflow o
                          where o.hour >= v_hour - c_hour), 0)
        into v_count;
      if v_count >= (v_state.caps ->> 'global_per_hour')::bigint
         or (v_kind = any (c_people_kinds)
             and (select pg_catalog.count(*) from public.platform_auto_responses r
                   where r.took_slot and r.decided_at > v_now - c_hour and r.kind = any (c_people_kinds))
                 + coalesce((select pg_catalog.sum(o.slots) from public.platform_auto_response_overflow o
                              where o.hour >= v_hour - c_hour and o.kind = any (c_people_kinds)), 0)
                 >= (v_state.caps ->> 'people_per_hour')::bigint) then
        v_outcome := 'would_have';
        v_why := 'cap_global';
        if v_gate is null then
          v_trip := 'all';
        end if;
      elsif v_gate is not null then
        v_outcome := 'would_have';
        v_why := v_gate;
        v_slot := true;
      else
        v_outcome := 'acted';
        v_why := null;
        v_slot := true;
      end if;
    end if;
  end if;

  -- A cap that would have been passed with the kind acting trips it (or,
  -- for all kinds' caps, every kind): every later decision is would_have
  -- (kind_tripped) until the console's resume. This writes the trip only:
  -- never a mode, never all_off.
  if v_trip is not null then
    update public.platform_auto_response_kinds as k set tripped_at = v_now, tripped_cap = case when v_trip = 'kind' then 'cap_kind_hour' else 'cap_global' end where k.tripped_at is null and (v_trip = 'all' or k.kind = v_kind);
  end if;

  -- The flood ceiling: past the kind's rows of this clock hour, a decision
  -- that did not act is a count (its slot still counted); one that acted is
  -- always a row.
  if v_outcome <> 'acted' then
    select pg_catalog.count(*) into v_count
      from public.platform_auto_responses r
     where r.kind = v_kind and r.decided_at >= pg_catalog.date_trunc('hour', v_now);
    if v_count >= (v_state.caps ->> 'record_rows_per_kind_hour')::bigint then
      insert into public.platform_auto_response_overflow as o (kind, hour, decisions, slots, why_not_counts)
      values (v_kind, pg_catalog.date_trunc('hour', v_now), 1, case when v_slot then 1 else 0 end,
              pg_catalog.jsonb_build_object(v_why, 1))
      on conflict (kind, hour) do update
         set decisions = o.decisions + 1,
             slots = o.slots + excluded.slots,
             why_not_counts = o.why_not_counts
                              || pg_catalog.jsonb_build_object(v_why, coalesce((o.why_not_counts ->> v_why)::bigint, 0) + 1);
      return v_answer || pg_catalog.jsonb_build_object('outcome', v_outcome, 'why_not', v_why, 'expires_at', v_expires,
                                                       'took_slot', v_slot, 'tripped', v_trip, 'overflow', true);
    end if;
  end if;

  insert into public.platform_auto_responses
    (decided_at, origin, kind, signal_reason, signal_ref, target_kind, target_user_id, target_session_id,
     target_org_id, target_object_id, target_source_hash, family, action, params, outcome, why_not, took_slot,
     mode_at_decision, armed_at_decision, expires_at)
  values
    (v_now, 'automatic', v_kind, v_reason, v_ref, v_target, v_user, v_session, v_org, v_object, v_hash, v_family,
     v_k ->> 'action', v_params, v_outcome, v_why, v_slot, v_kr.mode, v_armed, v_expires)
  returning id into v_id;

  return v_answer || pg_catalog.jsonb_build_object('response_id', v_id, 'outcome', v_outcome, 'why_not', v_why,
                                                   'expires_at', v_expires, 'took_slot', v_slot, 'tripped', v_trip,
                                                   'written', true);
end;
$$;

-- Supabase's default privileges grant EXECUTE on a new public function to
-- anon, authenticated and service_role, and Postgres grants it to PUBLIC.
revoke all on function public.platform_auto_response_decide(jsonb, text[], jsonb) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_decide(jsonb, text[], jsonb) to service_role;

comment on function public.platform_auto_response_decide(jsonb, text[], jsonb) is
  'The one door an automatic response decision goes through (0484). p_ask {kind, signal_reason, signal_ref, the kind''s target fields (target_user_id, target_session_id, target_org_id, target_object_id; a source''s target_source_hash and family), params, life_seconds}; p_admin_emails, the platform admin allowlist; p_web {armed, signature_ok, admin_clear, skip?, admin_networks?}. Under its own advisory lock (4840001; a wait of 2 s ends with 55P03): a kind that is off writes nothing (skipped, kind_off); otherwise the admin checks (any read that fails and any empty list: skipped, cannot_tell), a duplicate, the caps (per target, per organization, the kind''s hour, all kinds'' hour and people''s hour; would-have rows count too), then the row, or past the flood ceiling the count. Answers {refused, response_id, outcome, why_not, expires_at, took_slot, tripped, written, overflow, mode}; refused (nothing written): not_an_ask, not_a_kind, not_a_signal, not_a_target, not_params, not_a_life, not_web, no_state, no_kind. outcome acted only when the web said armed and signature_ok, the kind is on with a signature of its shape, all_off is not pressed, the kind is not tripped, every cap has room and the admin checks are clear. It writes the record, an overflow count and a kind''s trip, never all_off or a mode. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 9. A follow-up of an action ──────────────────────────────────────────────
create function public.platform_auto_response_followup(
  p_response_id uuid,
  p_step        text,
  p_detail      jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  v_answer jsonb := pg_catalog.jsonb_build_object('recorded', false, 'refused', null, 'step', null);
  v_detail jsonb;
  v_row    public.platform_auto_responses;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  if p_response_id is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_response');
  end if;
  if p_step is null or p_step not in ('applied', 'apply_failed') then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_step');
  end if;
  v_answer := v_answer || pg_catalog.jsonb_build_object('step', p_step);
  -- The detail: fixed words, whole numbers and booleans, as the table holds them.
  v_detail := coalesce(p_detail, '{}'::jsonb);
  if pg_catalog.jsonb_typeof(v_detail) <> 'object' or pg_catalog.octet_length(v_detail::text) > 500
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(v_detail)) > 8
     or exists (select 1 from pg_catalog.jsonb_each(v_detail) e
                 where e.key !~ '^[a-z][a-z0-9_]{0,31}$'
                    or not ((pg_catalog.jsonb_typeof(e.value) = 'number' and (e.value #>> '{}') ~ '^[0-9]{1,9}$')
                            or (pg_catalog.jsonb_typeof(e.value) = 'string' and (e.value #>> '{}') ~ '^[a-z][a-z0-9_]{0,31}$')
                            or pg_catalog.jsonb_typeof(e.value) = 'boolean')) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_detail');
  end if;

  -- The decisions' lock.
  perform pg_catalog.pg_advisory_xact_lock(4840001);

  select r.* into v_row from public.platform_auto_responses r where r.id = p_response_id;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_response');
  end if;
  if v_row.outcome <> 'acted' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_acted');
  end if;
  if exists (select 1 from public.platform_auto_response_followups f
              where f.response_id = v_row.id and f.step = 'applied') then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'already_applied');
  end if;

  insert into public.platform_auto_response_followups (response_id, at, step, detail)
  values (v_row.id, pg_catalog.now(), p_step, v_detail);

  return v_answer || pg_catalog.jsonb_build_object('recorded', true);
end;
$$;

revoke all on function public.platform_auto_response_followup(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_followup(uuid, text, jsonb) to service_role;

comment on function public.platform_auto_response_followup(uuid, text, jsonb) is
  'Records what the enforcement of an acted automatic response decision did (0484): p_step applied (at most once) or apply_failed, p_detail an object of at most 8 fixed words, whole numbers and booleans. Under the decisions'' advisory lock (4840001; a wait of 2 s ends with 55P03). Answers {recorded, refused, step}; refused not_a_response, not_a_step, not_detail, not_acted or already_applied. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 10. The undo ─────────────────────────────────────────────────────────────
create function public.platform_auto_response_undo(
  p_actor_user_id uuid,
  p_response_id   uuid,
  p_step_up_at    timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  -- The preservations: releasing one lets a deletion go ahead, so it needs a
  -- fresh code (the integrator's decision on 7.1 Q4); lifting a restriction
  -- does not. "Undo everything in force" always needs one.
  c_preserve      constant text[]   := array['keep_restore_point', 'pause_auto_delete'];
  c_step_up_age   constant interval := '15 minutes';
  c_clock_skew    constant interval := '1 minute';
  c_most          constant integer  := 5000;
  v_now    timestamptz := pg_catalog.now();
  v_answer jsonb := pg_catalog.jsonb_build_object('undone', 0, 'refused', null, 'response_id', null, 'kind', null,
                                                  'preservation', null, 'was_in_force', null);
  v_fresh  boolean;
  v_row    public.platform_auto_responses;
  v_live   boolean;
  v_n      integer;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  if p_actor_user_id is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_actor');
  end if;
  if not exists (select 1 from auth.users u where u.id = p_actor_user_id and u.deleted_at is null) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'unknown_actor');
  end if;
  -- A step-up no older than 15 minutes (a minute's clock difference taken).
  v_fresh := p_step_up_at is not null and p_step_up_at > v_now - c_step_up_age and p_step_up_at <= v_now + c_clock_skew;

  -- The decisions' lock.
  perform pg_catalog.pg_advisory_xact_lock(4840001);

  if p_response_id is null then
    -- Everything in force: every acted decision not undone and not expired,
    -- whatever its kind's mode or all-off (both would let it come back).
    if not v_fresh then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'step_up_stale');
    end if;
    insert into public.platform_auto_response_followups (response_id, at, step, actor_user_id, detail)
    select r.id, v_now, 'undone', p_actor_user_id, '{"all": true}'::jsonb
      from public.platform_auto_responses r
     where r.outcome = 'acted' and r.expires_at > v_now
       and not exists (select 1 from public.platform_auto_response_followups f
                        where f.response_id = r.id and f.step = 'undone')
     order by r.decided_at
     limit c_most;
    get diagnostics v_n = row_count;
    return v_answer || pg_catalog.jsonb_build_object('undone', v_n);
  end if;

  select r.* into v_row from public.platform_auto_responses r where r.id = p_response_id;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_response');
  end if;
  v_answer := v_answer || pg_catalog.jsonb_build_object('response_id', v_row.id, 'kind', v_row.kind,
                                                        'preservation', v_row.kind = any (c_preserve));
  if v_row.outcome <> 'acted' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_acted');
  end if;
  if exists (select 1 from public.platform_auto_response_followups f
              where f.response_id = v_row.id and f.step = 'undone') then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'already_undone');
  end if;
  if v_row.kind = any (c_preserve) and not v_fresh then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'step_up_stale');
  end if;

  v_live := public._platform_auto_response_live(v_row.id);
  insert into public.platform_auto_response_followups (response_id, at, step, actor_user_id, detail)
  values (v_row.id, v_now, 'undone', p_actor_user_id, pg_catalog.jsonb_build_object('was_in_force', v_live));

  return v_answer || pg_catalog.jsonb_build_object('undone', 1, 'was_in_force', v_live);
end;
$$;

revoke all on function public.platform_auto_response_undo(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_undo(uuid, uuid, timestamptz) to service_role;

comment on function public.platform_auto_response_undo(uuid, uuid, timestamptz) is
  'Undoes an acted automatic response decision for the platform console (0484): writes its undone follow-up with the actor, so every in-force read is false from the next use. A restriction needs no step-up; a preservation (keep_restore_point, pause_auto_delete) needs p_step_up_at no older than 15 minutes. p_response_id null: every acted decision not undone and not expired (at most 5,000), always with a fresh step-up. Under the decisions'' advisory lock (4840001; a wait of 2 s ends with 55P03). Answers {undone (a count), refused, response_id, kind, preservation, was_in_force}; refused no_actor, unknown_actor, step_up_stale, not_a_response, not_acted or already_undone. An undo of end_unexplained_session restores nothing (the session stays ended); it marks the decision a false positive. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 11. The in-force read ────────────────────────────────────────────────────
-- p_target, by kind: slow_public_source {family, source_hash};
-- prove_again_new_place and end_unexplained_session {session_id};
-- prove_again_export_burst, hold_invites_after_not_me and
-- require_code_after_not_me {user_id}; keep_restore_point {organization_id}
-- or {organization_id, object_id}; pause_auto_delete {organization_id}.
create function public.platform_auto_response_in_force(p_kind text, p_target jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  c_preserve constant text[]  := array['keep_restore_point', 'pause_auto_delete'];
  c_kinds    constant text[]  := array['end_unexplained_session', 'slow_public_source', 'prove_again_new_place',
                                       'prove_again_export_burst', 'keep_restore_point', 'pause_auto_delete',
                                       'hold_invites_after_not_me', 'require_code_after_not_me'];
  c_rows     constant integer := 50;
  c_uuid     constant text    := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_now      timestamptz := pg_catalog.now();
  v_answer   jsonb := pg_catalog.jsonb_build_object('refused', null, 'in_force', false, 'why_not', null, 'kind', null,
                                                    'preservation', null, 'rows', pg_catalog.jsonb_build_array(),
                                                    'kind_mode_change_id', null);
  v_keys     text[];
  v_want     text[];
  v_user     uuid;
  v_session  uuid;
  v_org      uuid;
  v_object   uuid;
  v_hash     text;
  v_family   text;
  v_state    public.platform_auto_response_state;
  v_kr       public.platform_auto_response_kinds;
  v_rows     jsonb;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  if p_kind is null or p_kind <> all (c_kinds) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_kind');
  end if;
  v_answer := v_answer || pg_catalog.jsonb_build_object('kind', p_kind, 'preservation', p_kind = any (c_preserve));

  -- The target: exactly the keys the kind takes, each of its shape.
  if p_target is null or pg_catalog.jsonb_typeof(p_target) is distinct from 'object' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_target');
  end if;
  select coalesce(pg_catalog.array_agg(k order by k), '{}'::text[]) into v_keys
    from pg_catalog.jsonb_object_keys(p_target) k;
  if exists (select 1 from pg_catalog.jsonb_each(p_target) e
              where e.key in ('user_id', 'session_id', 'organization_id', 'object_id')
                and (pg_catalog.jsonb_typeof(e.value) <> 'string' or pg_catalog.lower(e.value #>> '{}') !~ c_uuid))
     or (p_target ? 'source_hash'
         and (pg_catalog.jsonb_typeof(p_target -> 'source_hash') <> 'string'
              or (p_target ->> 'source_hash') !~ '^[0-9a-f]{32}$'))
     or (p_target ? 'family'
         and (pg_catalog.jsonb_typeof(p_target -> 'family') <> 'string'
              or (p_target ->> 'family') !~ '^[a-z][a-z_]{0,31}$')) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_target');
  end if;
  v_want := case p_kind
              when 'slow_public_source' then array['family', 'source_hash']
              when 'prove_again_new_place' then array['session_id']
              when 'end_unexplained_session' then array['session_id']
              when 'keep_restore_point' then case when p_target ? 'object_id' then array['object_id', 'organization_id']
                                                  else array['organization_id'] end
              when 'pause_auto_delete' then array['organization_id']
              else array['user_id'] end;
  if v_keys is distinct from v_want then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_target');
  end if;
  v_user    := pg_catalog.lower(p_target ->> 'user_id')::uuid;
  v_session := pg_catalog.lower(p_target ->> 'session_id')::uuid;
  v_org     := pg_catalog.lower(p_target ->> 'organization_id')::uuid;
  v_object  := pg_catalog.lower(p_target ->> 'object_id')::uuid;
  v_hash    := p_target ->> 'source_hash';
  v_family  := p_target ->> 'family';

  -- A single act is never in force.
  if p_kind = 'end_unexplained_session' then
    return v_answer || pg_catalog.jsonb_build_object('why_not', 'single_act');
  end if;

  select s.* into v_state from public.platform_auto_response_state s where s.id;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('why_not', 'no_state');
  end if;
  select k.* into v_kr from public.platform_auto_response_kinds k where k.kind = p_kind;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('why_not', 'no_kind');
  end if;
  if v_kr.mode is distinct from 'on' or coalesce(v_kr.mode_signature, '') !~ '^[0-9a-f]{64}$' then
    return v_answer || pg_catalog.jsonb_build_object('why_not', 'kind_not_on');
  end if;
  v_answer := v_answer || pg_catalog.jsonb_build_object('kind_mode_change_id', v_kr.mode_change_id);
  if v_state.all_off and p_kind <> all (c_preserve) then
    return v_answer || pg_catalog.jsonb_build_object('why_not', 'all_off');
  end if;

  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'response_id', x.id, 'decided_at', x.decided_at, 'expires_at', x.expires_at,
           'object_id', x.target_object_id, 'params', x.params)
           order by x.decided_at desc, x.id)
    into v_rows
    from (select r.id, r.decided_at, r.expires_at, r.target_object_id, r.params
            from public.platform_auto_responses r
           where r.kind = p_kind and r.outcome = 'acted' and r.expires_at > v_now
             and case p_kind
                   when 'slow_public_source' then r.family = v_family and r.target_source_hash = v_hash
                   when 'prove_again_new_place' then r.target_session_id = v_session
                   when 'keep_restore_point' then r.target_org_id = v_org and (v_object is null or r.target_object_id = v_object)
                   when 'pause_auto_delete' then r.target_org_id = v_org
                   else r.target_user_id = v_user end
             and public._platform_auto_response_live(r.id)
           order by r.decided_at desc, r.id
           limit c_rows) x;

  if v_rows is null then
    return v_answer || pg_catalog.jsonb_build_object('why_not', 'none');
  end if;
  return v_answer || pg_catalog.jsonb_build_object('in_force', true, 'rows', v_rows);
end;
$$;

revoke all on function public.platform_auto_response_in_force(text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_in_force(text, jsonb) to service_role;

comment on function public.platform_auto_response_in_force(text, jsonb) is
  'The read every enforcement of automatic response makes at the moment of use (0484). p_kind and p_target (slow_public_source {family, source_hash}; prove_again_new_place and end_unexplained_session {session_id}; prove_again_export_burst, hold_invites_after_not_me and require_code_after_not_me {user_id}; keep_restore_point {organization_id} or {organization_id, object_id}; pause_auto_delete {organization_id}). In force: acted, not undone, not expired, the kind on with a signature of its shape, and for a restriction all_off not pressed and decided under the kind''s current on; a preservation (keep_restore_point, pause_auto_delete) stays in force while all_off is pressed; a single act never is. The host setting is the web''s to check, and the web checks the kind''s signature: kind_mode_change_id names the on it must have verified. Answers {refused, in_force, why_not (single_act, no_state, no_kind, kind_not_on, all_off, none), kind, preservation, rows [{response_id, decided_at, expires_at, object_id, params}] (at most 50, newest first), kind_mode_change_id}; refused not_a_kind or not_a_target. False for every target until a kind is on. Read-only; takes no lock. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 12. The kinds, for the decision module ───────────────────────────────────
create function public.platform_auto_response_kinds_read()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  c_kinds constant text[] := array['end_unexplained_session', 'slow_public_source', 'prove_again_new_place',
                                   'prove_again_export_burst', 'keep_restore_point', 'pause_auto_delete',
                                   'hold_invites_after_not_me', 'require_code_after_not_me'];
  v_now   timestamptz := pg_catalog.now();
  v_state public.platform_auto_response_state;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  select s.* into v_state from public.platform_auto_response_state s where s.id;
  if not found then
    return pg_catalog.jsonb_build_object('refused', 'no_state', 'generated_at', v_now);
  end if;

  return pg_catalog.jsonb_build_object(
    'refused', null,
    'generated_at', v_now,
    'state', pg_catalog.jsonb_build_object(
      'all_off', v_state.all_off, 'all_off_at', v_state.all_off_at, 'all_off_via', v_state.all_off_via,
      'caps', v_state.caps, 'last_sweep_at', v_state.last_sweep_at),
    'kinds',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'kind', k.kind,
                         'mode', k.mode,
                         'mode_changed_at', k.mode_changed_at,
                         'mode_changed_by', k.mode_changed_by,
                         'mode_change_id', k.mode_change_id,
                         'mode_signature', k.mode_signature,
                         -- What the signature of an on covers, word for word.
                         'signed_payload',
                           case when k.mode = 'on'
                                then 'auto-response/mode/v1|' || k.kind || '|on|'
                                     || pg_catalog.to_char(k.mode_changed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                                     || '|' || k.mode_changed_by::text || '|' || k.mode_change_id::text end,
                         'review_ref', k.review_ref,
                         'record_only_since', k.record_only_since,
                         'tripped_at', k.tripped_at,
                         'tripped_cap', k.tripped_cap,
                         'caps', k.caps)
                       order by pg_catalog.array_position(c_kinds, k.kind))
                  from public.platform_auto_response_kinds k), pg_catalog.jsonb_build_array()));
end;
$$;

revoke all on function public.platform_auto_response_kinds_read() from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_kinds_read() to service_role;

comment on function public.platform_auto_response_kinds_read() is
  'The state and the eight kinds of automatic response, for the decision module (0484): {refused (null, or no_state), generated_at, state {all_off, all_off_at, all_off_via, caps, last_sweep_at}, kinds [{kind, mode, mode_changed_at, mode_changed_by, mode_change_id, mode_signature, signed_payload, review_ref, record_only_since, tripped_at, tripped_cap, caps}]} in the design''s order. signed_payload, for a kind that is on, is the text its signature covers: auto-response/mode/v1|kind|on|changed_at (UTC, milliseconds, YYYY-MM-DDTHH:MM:SS.mmmZ)|actor|change_id. The database stores the signature and does not check it; the web does, at every decision. Read-only; takes no lock. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 13. The setter ───────────────────────────────────────────────────────────
-- p_name: all_off (p_kind null; p_value true presses it, false releases it);
-- mode (p_kind; p_value off, record_only or on); resume (p_kind; p_value
-- null); a kind's cap (p_kind: per_hour, per_target_day, life_seconds); a
-- cap of all kinds (p_kind null: global_per_hour, people_per_hour,
-- account_per_day, org_people_per_day, record_rows_per_kind_hour).
-- p_expected, when given, must equal the value now. p_step_up_at: when the
-- server read the console session's last code (its verified amr).
-- p_review_ref, p_signature, p_change_id and p_changed_at: an on only.
create function public.platform_auto_response_set(
  p_actor_user_id uuid,
  p_name          text,
  p_kind          text,
  p_value         jsonb,
  p_expected      jsonb       default null,
  p_step_up_at    timestamptz default null,
  p_review_ref    text        default null,
  p_signature     text        default null,
  p_change_id     uuid        default null,
  p_changed_at    timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  -- THE RANGES OF THE CAPS, [least, most]. Written here and nowhere else.
  -- A kind's life never passes its longest (the decide function's constant).
  c_kind_ranges constant jsonb := '{
    "end_unexplained_session":   {"per_hour": [0, 10],  "per_target_day": [0, 3], "life_seconds": [0, 0]},
    "slow_public_source":        {"per_hour": [0, 500], "per_target_day": [0, 3], "life_seconds": [60, 900]},
    "prove_again_new_place":     {"per_hour": [0, 200], "per_target_day": [0, 5], "life_seconds": [600, 86400]},
    "prove_again_export_burst":  {"per_hour": [0, 50],  "per_target_day": [0, 5], "life_seconds": [300, 3600]},
    "keep_restore_point":        {"per_hour": [0, 10],  "per_target_day": [0, 2], "life_seconds": [86400, 2592000]},
    "pause_auto_delete":         {"per_hour": [0, 10],  "per_target_day": [0, 2], "life_seconds": [86400, 604800]},
    "hold_invites_after_not_me": {"per_hour": [0, 50],  "per_target_day": [0, 2], "life_seconds": [3600, 604800]},
    "require_code_after_not_me": {"per_hour": [0, 50],  "per_target_day": [0, 2], "life_seconds": [3600, 604800]}
  }';
  c_state_ranges constant jsonb := '{
    "account_per_day": [0, 5],
    "global_per_hour": [0, 500],
    "org_people_per_day": [0, 50],
    "people_per_hour": [0, 100],
    "record_rows_per_kind_hour": [10, 5000]
  }';
  c_kind_names     constant text[]   := array['mode', 'resume', 'per_hour', 'per_target_day', 'life_seconds'];
  -- A kind goes on only after 7 days of record only, and 72 hours after any
  -- other kind went on (the integrator's decision on 7.1 Q3).
  c_record_only    constant interval := '7 days';
  c_one_at_a_time  constant interval := '72 hours';
  -- A step-up no older than 15 minutes, a minute's clock difference taken;
  -- the time an on is signed at within a minute before now and 5 seconds
  -- after.
  c_step_up_age    constant interval := '15 minutes';
  c_clock_skew     constant interval := '1 minute';
  c_signed_back    constant interval := '1 minute';
  c_signed_ahead   constant interval := '5 seconds';
  v_now     timestamptz := pg_catalog.now();
  v_answer  jsonb := pg_catalog.jsonb_build_object('changed', false, 'refused', null, 'name', null, 'kind', null,
                                                   'old_value', null, 'new_value', null, 'changed_at', null,
                                                   'change_id', null);
  v_on      boolean := false;
  v_fresh   boolean;
  v_range   jsonb;
  v_n       bigint;
  v_state   public.platform_auto_response_state;
  v_s       public.platform_auto_response_state;
  v_kr      public.platform_auto_response_kinds;
  v_k       public.platform_auto_response_kinds;
  v_old     jsonb;
  v_new     jsonb;
  v_change  uuid;
  v_needs   boolean := false;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  -- ── The arguments. Each is tested before it is used; none makes this raise.
  if p_actor_user_id is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_actor');
  end if;
  if p_name is null or not (p_name = 'all_off' or p_name = any (c_kind_names) or c_state_ranges ? p_name) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_name');
  end if;
  v_answer := v_answer || pg_catalog.jsonb_build_object('name', p_name);
  if p_name = any (c_kind_names) then
    if p_kind is null or not (c_kind_ranges ? p_kind) then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_kind');
    end if;
    v_answer := v_answer || pg_catalog.jsonb_build_object('kind', p_kind);
  elsif p_kind is not null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_kind');
  end if;

  if p_name = 'all_off' then
    if pg_catalog.jsonb_typeof(p_value) is distinct from 'boolean' then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_value');
    end if;
  elsif p_name = 'mode' then
    if pg_catalog.jsonb_typeof(p_value) is distinct from 'string'
       or (p_value #>> '{}') not in ('off', 'record_only', 'on') then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_value');
    end if;
    v_on := (p_value #>> '{}') = 'on';
  elsif p_name = 'resume' then
    if p_value is not null and pg_catalog.jsonb_typeof(p_value) <> 'null' then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_value');
    end if;
  else
    if pg_catalog.jsonb_typeof(p_value) is distinct from 'number' or (p_value #>> '{}') !~ '^[0-9]{1,8}$' then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_value');
    end if;
    v_n := (p_value #>> '{}')::bigint;
    v_range := case when p_name = any (c_kind_names) then c_kind_ranges -> p_kind -> p_name else c_state_ranges -> p_name end;
    if v_n < (v_range ->> 0)::bigint or v_n > (v_range ->> 1)::bigint then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'out_of_range');
    end if;
  end if;

  -- The actor: an account that exists and is not deleted.
  if not exists (select 1 from auth.users u where u.id = p_actor_user_id and u.deleted_at is null) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'unknown_actor');
  end if;
  v_fresh := p_step_up_at is not null and p_step_up_at > v_now - c_step_up_age and p_step_up_at <= v_now + c_clock_skew;

  -- The decisions' lock: a change and a decision never cross.
  perform pg_catalog.pg_advisory_xact_lock(4840001);

  select s.* into v_state from public.platform_auto_response_state s where s.id for update;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_state');
  end if;
  if p_kind is not null then
    select k.* into v_kr from public.platform_auto_response_kinds k where k.kind = p_kind for update;
    if not found then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'no_kind');
    end if;
  end if;

  -- The value now, and the new one.
  v_old := case when p_name = 'all_off' then pg_catalog.to_jsonb(v_state.all_off)
                when p_name = 'mode' then pg_catalog.to_jsonb(v_kr.mode)
                when p_name = 'resume' then pg_catalog.to_jsonb(v_kr.tripped_at)
                when p_name = any (c_kind_names) then v_kr.caps -> p_name
                else v_state.caps -> p_name end;
  v_new := case when p_name = 'resume' then null else p_value end;

  -- Compare-and-set: when the console says what it saw, it must still be so.
  if p_expected is not null and p_expected is distinct from coalesce(v_old, 'null'::jsonb) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'changed_by_someone_else', 'old_value', v_old);
  end if;
  if p_name = 'resume' then
    if v_kr.tripped_at is null then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_tripped', 'old_value', v_old);
    end if;
  elsif v_new = v_old then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'unchanged', 'old_value', v_old);
  end if;

  -- The unsafe directions need a fresh step-up: releasing all-off, a resume,
  -- raising a cap, and an on.
  v_needs := (p_name = 'all_off' and p_value = 'false'::jsonb) or p_name = 'resume' or v_on;
  if v_n is not null then
    if v_n > (v_old #>> '{}')::bigint then
      v_needs := true;
    end if;
  end if;
  if v_needs and not v_fresh then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'step_up_stale', 'old_value', v_old);
  end if;

  -- An on (design 2.6): all-off not pressed, the kind not tripped, record
  -- only for 7 days, a review, one kind at a time, the server's signature
  -- with the change id and time it signs.
  if v_on then
    if v_state.all_off then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'all_off', 'old_value', v_old);
    end if;
    if v_kr.tripped_at is not null then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'tripped', 'old_value', v_old);
    end if;
    if v_kr.mode is distinct from 'record_only' or v_kr.record_only_since > v_now - c_record_only then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'record_only_too_short', 'old_value', v_old);
    end if;
    if p_review_ref is null or p_review_ref !~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$' then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'no_review', 'old_value', v_old);
    end if;
    if exists (select 1 from public.platform_auto_response_changes c
                where c.name = 'mode' and c.new_value = '"on"'::jsonb and c.kind <> p_kind
                  and c.changed_at > v_now - c_one_at_a_time) then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'one_at_a_time', 'old_value', v_old);
    end if;
    if p_signature is null or p_signature = '' then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'no_signature', 'old_value', v_old);
    end if;
    if p_signature !~ '^[0-9a-f]{64}$' then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_signature', 'old_value', v_old);
    end if;
    if p_change_id is null or p_changed_at is null
       or p_changed_at <> pg_catalog.date_trunc('milliseconds', p_changed_at)
       or p_changed_at < v_now - c_signed_back or p_changed_at > v_now + c_signed_ahead
       or exists (select 1 from public.platform_auto_response_changes c where c.id = p_change_id) then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_change', 'old_value', v_old);
    end if;
    if extract(epoch from p_changed_at) - extract(epoch from v_kr.record_only_since) < 604800 then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'record_only_too_short', 'old_value', v_old);
    end if;
  end if;

  -- The change row first, then the change, in the same transaction.
  v_change := case when v_on then p_change_id else pg_catalog.gen_random_uuid() end;
  insert into public.platform_auto_response_changes
    (id, changed_at, via, actor_user_id, name, kind, old_value, new_value, step_up_at, review_ref, mode_signature)
  values
    (v_change, v_now, 'console', p_actor_user_id, p_name, p_kind, v_old, v_new,
     case when v_needs then p_step_up_at end,
     case when v_on then p_review_ref end, case when v_on then p_signature end);

  if p_kind is not null then
    v_k := v_kr;
    if p_name = 'mode' then
      v_k.mode              := p_value #>> '{}';
      v_k.mode_changed_at   := case when v_on then p_changed_at else v_now end;
      v_k.mode_changed_by   := p_actor_user_id;
      v_k.mode_change_id    := case when v_on then p_change_id end;
      v_k.mode_signature    := case when v_on then p_signature end;
      v_k.review_ref        := case when v_on then p_review_ref end;
      -- Off: none. Record only: from now (also from on: the 7 days start
      -- again). On: kept.
      v_k.record_only_since := case v_k.mode when 'off' then null when 'record_only' then v_now
                                             else v_kr.record_only_since end;
    elsif p_name = 'resume' then
      v_k.tripped_at  := null;
      v_k.tripped_cap := null;
    else
      v_k.caps := v_kr.caps || pg_catalog.jsonb_build_object(p_name, v_n);
    end if;
    -- The setter's flag, for this statement only.
    perform pg_catalog.set_config('stockpilot.auto_response_set', pg_catalog.pg_current_xact_id()::text, true);
    update public.platform_auto_response_kinds as k set mode = v_k.mode, mode_changed_at = v_k.mode_changed_at, mode_changed_by = v_k.mode_changed_by, mode_change_id = v_k.mode_change_id, mode_signature = v_k.mode_signature, review_ref = v_k.review_ref, record_only_since = v_k.record_only_since, tripped_at = v_k.tripped_at, tripped_cap = v_k.tripped_cap, caps = v_k.caps where k.kind = v_k.kind;
    perform pg_catalog.set_config('stockpilot.auto_response_set', '', true);
  else
    v_s := v_state;
    if p_name = 'all_off' then
      v_s.all_off     := (p_value #>> '{}')::boolean;
      v_s.all_off_at  := v_now;
      v_s.all_off_by  := p_actor_user_id;
      v_s.all_off_via := 'console';
    else
      v_s.caps := v_state.caps || pg_catalog.jsonb_build_object(p_name, v_n);
    end if;
    -- The setter's flag, for this statement only.
    perform pg_catalog.set_config('stockpilot.auto_response_set', pg_catalog.pg_current_xact_id()::text, true);
    update public.platform_auto_response_state as s set all_off = v_s.all_off, all_off_at = v_s.all_off_at, all_off_by = v_s.all_off_by, all_off_via = v_s.all_off_via, caps = v_s.caps where s.id = v_s.id;
    perform pg_catalog.set_config('stockpilot.auto_response_set', '', true);
  end if;

  return pg_catalog.jsonb_build_object('changed', true, 'refused', null, 'name', p_name, 'kind', p_kind,
                                       'old_value', v_old, 'new_value', v_new, 'changed_at', v_now,
                                       'change_id', v_change);
end;
$$;

revoke all on function public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz) to service_role;

comment on function public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz) is
  'Changes one automatic response setting for the platform console and writes its change row first, in the same transaction, under the decisions'' advisory lock (4840001; a wait of 2 s ends with 55P03). p_name all_off (p_kind null, p_value a boolean), mode (p_value off, record_only or on), resume (p_value null), a kind''s cap (per_hour, per_target_day, life_seconds) or a cap of all kinds (global_per_hour, people_per_hour, account_per_day, org_people_per_day, record_rows_per_kind_hour), each a whole number in its range. Releasing all_off, a resume, raising a cap and an on need p_step_up_at no older than 15 minutes; pressing all_off, lowering a mode or a cap need none. An on also needs: all_off not pressed, the kind not tripped, record_only for 7 days, p_review_ref (3 to 64 letters, digits, dots, dashes, underscores), no other kind on in the last 72 hours, p_signature (64 hex digits; stored, not checked), p_change_id (new) and p_changed_at (whole milliseconds, within a minute before now): the signature covers auto-response/mode/v1|kind|on|changed_at|actor|change_id. p_expected, when given, must equal the value now. Answers {changed, refused, name, kind, old_value, new_value, changed_at, change_id}; refused no_actor, not_a_name, not_a_kind, not_a_value, out_of_range, unknown_actor, no_state, no_kind, changed_by_someone_else, unchanged, not_tripped, step_up_stale, all_off, tripped, record_only_too_short, no_review, one_at_a_time, no_signature, not_a_signature or not_a_change. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 14. The console's read ───────────────────────────────────────────────────
create function public.platform_auto_response_list(
  p_limit   integer default null,
  p_kind    text    default null,
  p_outcome text    default null,
  p_changes integer default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '5s'
set timezone = 'UTC'
as $$
declare
  -- Decisions and changes listed: this many when none is asked for, never
  -- more than the most; the evidence of the last 7 days.
  c_default  constant integer  := 50;
  c_most     constant integer  := 200;
  c_evidence constant interval := '7 days';
  c_kinds    constant text[]   := array['end_unexplained_session', 'slow_public_source', 'prove_again_new_place',
                                        'prove_again_export_burst', 'keep_restore_point', 'pause_auto_delete',
                                        'hold_invites_after_not_me', 'require_code_after_not_me'];
  v_now     timestamptz := pg_catalog.now();
  v_limit   integer;
  v_changes integer;
  v_state   public.platform_auto_response_state;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  if p_kind is not null and p_kind <> all (c_kinds) then
    return pg_catalog.jsonb_build_object('refused', 'not_a_kind', 'generated_at', v_now);
  end if;
  if p_outcome is not null and p_outcome not in ('acted', 'would_have', 'skipped') then
    return pg_catalog.jsonb_build_object('refused', 'not_an_outcome', 'generated_at', v_now);
  end if;
  select s.* into v_state from public.platform_auto_response_state s where s.id;
  if not found then
    return pg_catalog.jsonb_build_object('refused', 'no_state', 'generated_at', v_now);
  end if;
  v_limit   := least(greatest(coalesce(p_limit, c_default), 1), c_most);
  v_changes := least(greatest(coalesce(p_changes, c_default), 1), c_most);

  return pg_catalog.jsonb_build_object(
    'refused', null,
    'generated_at', v_now,
    'state', pg_catalog.jsonb_build_object(
      'all_off', v_state.all_off, 'all_off_at', v_state.all_off_at, 'all_off_by', v_state.all_off_by,
      'all_off_via', v_state.all_off_via, 'caps', v_state.caps,
      'last_sweep_at', v_state.last_sweep_at, 'last_sweep', v_state.last_sweep),
    'kinds',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'kind', k.kind, 'mode', k.mode, 'mode_changed_at', k.mode_changed_at,
                         'mode_changed_by', k.mode_changed_by, 'review_ref', k.review_ref,
                         'record_only_since', k.record_only_since,
                         'record_only_days', case when k.record_only_since is not null
                                                  then pg_catalog.floor(extract(epoch from v_now - k.record_only_since) / 86400)::integer end,
                         'tripped_at', k.tripped_at, 'tripped_cap', k.tripped_cap, 'caps', k.caps,
                         'in_force', (select pg_catalog.count(*) from public.platform_auto_responses r
                                       where r.kind = k.kind and r.outcome = 'acted' and r.expires_at > v_now
                                         and public._platform_auto_response_live(r.id)))
                       order by pg_catalog.array_position(c_kinds, k.kind))
                  from public.platform_auto_response_kinds k), pg_catalog.jsonb_build_array()),
    -- The 7 days of evidence per kind (design 6): rows by outcome and
    -- why_not, distinct targets and people, the busiest hour, the first
    -- would-have cap, the overflow.
    'evidence',
      (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'kind', kk.kind,
                'rows', e.n_rows, 'acted', e.n_acted, 'would_have', e.n_would, 'skipped', e.n_skipped,
                'by_why_not', coalesce((select pg_catalog.jsonb_object_agg(w.why_not, w.n)
                                          from (select r.why_not, pg_catalog.count(*) as n
                                                  from public.platform_auto_responses r
                                                 where r.kind = kk.kind and r.decided_at > v_now - c_evidence
                                                   and r.why_not is not null
                                                 group by r.why_not) w), '{}'::jsonb),
                'targets', e.n_targets, 'people', e.n_people,
                'busiest_hour', (select pg_catalog.jsonb_build_object('hour', b.h, 'rows', b.n)
                                   from (select pg_catalog.date_trunc('hour', r.decided_at) as h, pg_catalog.count(*) as n
                                           from public.platform_auto_responses r
                                          where r.kind = kk.kind and r.decided_at > v_now - c_evidence
                                          group by 1 order by 2 desc, 1 desc limit 1) b),
                'first_cap_at', e.first_cap_at,
                'overflow_decisions', coalesce((select pg_catalog.sum(o.decisions)
                                                  from public.platform_auto_response_overflow o
                                                 where o.kind = kk.kind and o.hour > v_now - c_evidence), 0))
              order by kk.n)
         from pg_catalog.unnest(c_kinds) with ordinality as kk(kind, n)
         cross join lateral (
           select pg_catalog.count(*) as n_rows,
                  pg_catalog.count(*) filter (where r.outcome = 'acted') as n_acted,
                  pg_catalog.count(*) filter (where r.outcome = 'would_have') as n_would,
                  pg_catalog.count(*) filter (where r.outcome = 'skipped') as n_skipped,
                  pg_catalog.count(distinct coalesce(r.target_session_id::text, r.target_user_id::text,
                                                     r.family || ':' || coalesce(r.target_source_hash, r.id::text),
                                                     r.target_org_id::text || coalesce(':' || r.target_object_id::text, ''))) as n_targets,
                  pg_catalog.count(distinct r.target_user_id) as n_people,
                  pg_catalog.min(r.decided_at) filter (where r.why_not in ('cap_kind_hour', 'cap_global')) as first_cap_at
             from public.platform_auto_responses r
            where r.kind = kk.kind and r.decided_at > v_now - c_evidence) e),
    'responses',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'id', x.id, 'decided_at', x.decided_at, 'origin', x.origin, 'kind', x.kind,
                         'signal_reason', x.signal_reason, 'signal_ref', x.signal_ref, 'target_kind', x.target_kind,
                         'target_user_id', x.target_user_id, 'target_session_id', x.target_session_id,
                         'target_org_id', x.target_org_id, 'organization_name', pg_catalog.left(o.name, 200),
                         'target_object_id', x.target_object_id,
                         -- A source as the first 6 characters of its hash while it is kept.
                         'source', pg_catalog.left(x.target_source_hash, 6),
                         'family', x.family, 'action', x.action, 'params', x.params, 'outcome', x.outcome,
                         'why_not', x.why_not, 'took_slot', x.took_slot, 'mode_at_decision', x.mode_at_decision,
                         'armed_at_decision', x.armed_at_decision, 'expires_at', x.expires_at,
                         'actor_user_id', x.actor_user_id,
                         'in_force', public._platform_auto_response_live(x.id),
                         'applied_at', (select pg_catalog.min(f.at) from public.platform_auto_response_followups f
                                         where f.response_id = x.id and f.step = 'applied'),
                         'apply_failures', (select pg_catalog.count(*) from public.platform_auto_response_followups f
                                             where f.response_id = x.id and f.step = 'apply_failed'),
                         'undone_at', (select pg_catalog.min(f.at) from public.platform_auto_response_followups f
                                        where f.response_id = x.id and f.step = 'undone'),
                         'undone_by', (select f.actor_user_id from public.platform_auto_response_followups f
                                        where f.response_id = x.id and f.step = 'undone'),
                         'lapsed_at', (select pg_catalog.min(f.at) from public.platform_auto_response_followups f
                                        where f.response_id = x.id and f.step = 'lapsed'),
                         'hash_cleared_at', (select pg_catalog.min(f.at) from public.platform_auto_response_followups f
                                              where f.response_id = x.id and f.step = 'hash_cleared'))
                       order by x.decided_at desc, x.id)
                  from (select r.* from public.platform_auto_responses r
                         where (p_kind is null or r.kind = p_kind) and (p_outcome is null or r.outcome = p_outcome)
                         order by r.decided_at desc, r.id
                         limit v_limit) x
                  left join public.organizations o on o.id = x.target_org_id), pg_catalog.jsonb_build_array()),
    'responses_truncated',
      (select pg_catalog.count(*) > v_limit
         from (select 1 from public.platform_auto_responses r
                where (p_kind is null or r.kind = p_kind) and (p_outcome is null or r.outcome = p_outcome)
                limit v_limit + 1) q),
    'changes',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'id', c.id, 'changed_at', c.changed_at, 'via', c.via, 'actor_user_id', c.actor_user_id,
                         'name', c.name, 'kind', c.kind, 'old_value', c.old_value, 'new_value', c.new_value,
                         'step_up_at', c.step_up_at, 'review_ref', c.review_ref)
                       order by c.changed_at desc, c.id)
                  from (select ch.* from public.platform_auto_response_changes ch
                         order by ch.changed_at desc, ch.id
                         limit v_changes) c), pg_catalog.jsonb_build_array()),
    'changes_truncated',
      (select pg_catalog.count(*) > v_changes
         from (select 1 from public.platform_auto_response_changes ch limit v_changes + 1) q),
    -- The latest change of every setting (a name, and its kind), however
    -- old: who made each value in force never falls out of the read.
    'latest_changes',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'id', c.id, 'changed_at', c.changed_at, 'via', c.via, 'actor_user_id', c.actor_user_id,
                         'name', c.name, 'kind', c.kind, 'old_value', c.old_value, 'new_value', c.new_value,
                         'step_up_at', c.step_up_at, 'review_ref', c.review_ref)
                       order by c.name, c.kind nulls first)
                  from (select distinct on (ch.name, ch.kind) ch.*
                          from public.platform_auto_response_changes ch
                         order by ch.name, ch.kind, ch.changed_at desc, ch.id desc) c), pg_catalog.jsonb_build_array()));
end;
$$;

revoke all on function public.platform_auto_response_list(integer, text, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_list(integer, text, text, integer) to service_role;

comment on function public.platform_auto_response_list(integer, text, text, integer) is
  'For the platform console (0484). Keys: refused (null, or not_a_kind, not_an_outcome, no_state), generated_at; state (all_off, all_off_at, all_off_by, all_off_via, caps, last_sweep_at, last_sweep); kinds (each with mode, mode_changed_at, mode_changed_by, review_ref, record_only_since, record_only_days, tripped_at, tripped_cap, caps and in_force, a count; never the signature); evidence (each kind''s last 7 days: rows, acted, would_have, skipped, by_why_not, targets, people, busiest_hour {hour, rows}, first_cap_at, overflow_decisions); responses, the newest p_limit (default 50, 1 to 200), of p_kind and p_outcome when given, each with its columns but the source hash (source: its first 6 characters while kept), organization_name (its first 200 characters), in_force, applied_at, apply_failures, undone_at, undone_by, lapsed_at, hash_cleared_at; responses_truncated; changes, the newest p_changes (default 50, 1 to 200); changes_truncated; latest_changes, the latest change of each name and kind however old. Read-only; takes no lock. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 15. The sweep ────────────────────────────────────────────────────────────
create function public.platform_auto_response_sweep()
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  -- At most this many of each a call; a source hash kept 24 hours after its
  -- decision ends; the admin's networks kept 2 days back.
  c_most          constant integer  := 5000;
  c_hash_kept     constant interval := '24 hours';
  c_network_days  constant integer  := 2;
  v_now      timestamptz := pg_catalog.now();
  v_lapsed   integer;
  v_hashes   integer;
  v_networks integer;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  -- The decisions' lock.
  perform pg_catalog.pg_advisory_xact_lock(4840001);

  -- An action that reached its expiry and was not undone lapsed (for the
  -- console's list only: the in-force read already reads the time). A single
  -- act has no life to lapse.
  insert into public.platform_auto_response_followups (response_id, at, step)
  select r.id, v_now, 'lapsed'
    from public.platform_auto_responses r
   where r.outcome = 'acted' and r.expires_at <= v_now and r.expires_at > r.decided_at
     and not exists (select 1 from public.platform_auto_response_followups f
                      where f.response_id = r.id and f.step in ('undone', 'lapsed'))
   order by r.expires_at
   limit c_most;
  get diagnostics v_lapsed = row_count;

  -- A source hash is cleared 24 hours after its decision ends (as 0472
  -- clears its own), with a follow-up that says so.
  with cleared as (
    update public.platform_auto_responses r
       set target_source_hash = null
     where r.id in (select x.id from public.platform_auto_responses x
                     where x.target_source_hash is not null and x.expires_at <= v_now - c_hash_kept
                     order by x.expires_at
                     limit c_most)
    returning r.id
  )
  insert into public.platform_auto_response_followups (response_id, at, step)
  select c.id, v_now, 'hash_cleared' from cleared c;
  get diagnostics v_hashes = row_count;

  delete from public.platform_admin_networks n
   where n.day < (v_now at time zone 'UTC')::date - c_network_days;
  get diagnostics v_networks = row_count;

  -- The heartbeat.
  update public.platform_auto_response_state s
     set last_sweep_at = v_now,
         last_sweep = pg_catalog.jsonb_build_object('lapsed', v_lapsed, 'hashes_cleared', v_hashes,
                                                    'networks_purged', v_networks)
   where s.id;

  return pg_catalog.jsonb_build_object('lapsed', v_lapsed, 'hashes_cleared', v_hashes, 'networks_purged', v_networks,
                                       'more', v_lapsed = c_most or v_hashes = c_most, 'swept_at', v_now);
end;
$$;

revoke all on function public.platform_auto_response_sweep() from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_sweep() to service_role;

comment on function public.platform_auto_response_sweep() is
  'Automatic response''s sweep, every 10 minutes from the auto-response job (0484): writes a lapsed follow-up for each acted decision that reached its expiry not undone (a single act has none), clears target_source_hash 24 hours after expires_at with a hash_cleared follow-up (at most 5,000 of each a call), removes the admin''s network rows of days more than 2 days back, and writes the heartbeat on the state row (last_sweep_at, last_sweep). Under the decisions'' advisory lock (4840001; a wait of 2 s ends with 55P03). Nothing stays in force when it stops: the in-force read reads the time. Returns {lapsed, hashes_cleared, networks_purged, more, swept_at}; the job calls it again while more is true. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 16. Retention ────────────────────────────────────────────────────────────
create function public.platform_auto_response_purge()
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  c_kept   constant interval := '400 days';
  c_most   constant integer  := 5000;
  v_now      timestamptz := pg_catalog.now();
  v_deleted  integer;
  v_overflow integer;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  -- The decisions' lock.
  perform pg_catalog.pg_advisory_xact_lock(4840001);

  -- A decision goes 400 days after it was decided, with its follow-ups (the
  -- key's cascade); oldest first, at most 5,000. The change rows are kept.
  with doomed as (
    select r.id from public.platform_auto_responses r
     where r.decided_at < v_now - c_kept
     order by r.decided_at
     limit c_most
  )
  delete from public.platform_auto_responses r using doomed d where r.id = d.id;
  get diagnostics v_deleted = row_count;

  with doomed as (
    select o.kind, o.hour from public.platform_auto_response_overflow o
     where o.hour < v_now - c_kept
     order by o.hour
     limit c_most
  )
  delete from public.platform_auto_response_overflow o using doomed d where o.kind = d.kind and o.hour = d.hour;
  get diagnostics v_overflow = row_count;

  return pg_catalog.jsonb_build_object('deleted', v_deleted, 'overflow_deleted', v_overflow);
end;
$$;

revoke all on function public.platform_auto_response_purge() from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_purge() to service_role;

comment on function public.platform_auto_response_purge() is
  'Deletes automatic response decisions decided more than 400 days ago with their follow-ups, and overflow counts of hours more than 400 days ago, oldest first, at most 5,000 of each a call, under the decisions'' advisory lock (4840001; a wait of 2 s ends with 55P03). The change rows are kept. Returns {deleted, overflow_deleted}; the retention job calls it until both are under 5,000. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 17. The admin's networks ─────────────────────────────────────────────────
create function public.platform_admin_network_note(p_source_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  v_now   timestamptz := pg_catalog.now();
  v_day   date := (pg_catalog.now() at time zone 'UTC')::date;
  v_first boolean;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  if p_source_hash is null or p_source_hash !~ '^[0-9a-f]{32}$' then
    return pg_catalog.jsonb_build_object('noted', false, 'refused', 'not_a_hash', 'day', null, 'first', null);
  end if;

  -- One row per hash and day: a later note moves its last time. This file's
  -- lock is not taken: a note never waits on a decision (best effort; a
  -- decision reads the rows committed before it). first says whether the
  -- row was new (best effort too: two notes at once may both say so).
  v_first := not exists (select 1 from public.platform_admin_networks n
                          where n.source_hash = p_source_hash and n.day = v_day);
  insert into public.platform_admin_networks as n (source_hash, day, first_seen_at, last_seen_at)
  values (p_source_hash, v_day, v_now, v_now)
  on conflict (source_hash, day) do update
     set last_seen_at = greatest(n.last_seen_at, excluded.last_seen_at);

  return pg_catalog.jsonb_build_object('noted', true, 'refused', null, 'day', v_day, 'first', v_first);
end;
$$;

revoke all on function public.platform_admin_network_note(text) from public, anon, authenticated, service_role;
grant execute on function public.platform_admin_network_note(text) to service_role;

comment on function public.platform_admin_network_note(text) is
  'Notes a daily source hash (32 hex digits, 0472''s clientSourceHash) of a request the platform admin made (0484): from (platform)/layout.tsx after requirePlatformAdmin, at most once in 15 minutes per source, and from the web sign-in after an allowlisted account signs in. One row per hash and UTC day; a later note moves last_seen_at. platform_auto_response_decide() never acts on a source whose hash is noted. Takes no advisory lock. Returns {noted, refused (null or not_a_hash), day, first}. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── ROLLBACK ─────────────────────────────────────────────────────────────────
-- THIS BLOCK DELETES AUTOMATIC RESPONSE'S WHOLE RECORD: EVERY DECISION, ITS
-- FOLLOW-UPS, THE OVERFLOW COUNTS AND THE CHANGE HISTORY. IT REFUSES TO RUN
-- WHILE ANY ACTION IS IN FORCE (an acted decision not undone and not yet
-- expired: 55000, hint platform_auto_response_rollback_refused): undo them
-- first (the console's "Undo everything in force"), then run it again. It
-- also refuses while the record holds any decision, unless a person sets
-- platform_auto_response.rollback_drops_record to the words 'yes, drop the
-- automatic response record' in the same transaction, right after begin
-- (no kit, script or migration sets it).
-- Nothing depends on these objects but the app code that follows this
-- migration, which treats a missing function as "could not check" and does
-- nothing. The tables have no foreign key to or from a table that exists,
-- so the drops take ACCESS EXCLUSIVE on this file's tables only. Run it as
-- one transaction with a short lock_timeout; if it gives up (55P03) nothing
-- is dropped, and it can be run again as it is. It removes the migration
-- history row of 0484 too, or the next push would take the file as applied.
--   begin;
--   set local lock_timeout = '900ms';
--   do $refuse$
--   declare
--     v_in_force boolean := false;
--     v_rows     boolean := false;
--   begin
--     if pg_catalog.to_regclass('public.platform_auto_responses') is not null then
--       execute 'select exists (select 1 from public.platform_auto_responses r where r.outcome = ''acted'' and r.expires_at > pg_catalog.now() and not exists (select 1 from public.platform_auto_response_followups f where f.response_id = r.id and f.step = ''undone''))' into v_in_force;
--       execute 'select exists (select 1 from public.platform_auto_responses)' into v_rows;
--     end if;
--     if v_in_force then
--       raise exception 'platform_auto_response_rollback_refused: an action is in force; undo it first'
--         using errcode = '55000', hint = 'platform_auto_response_rollback_refused';
--     end if;
--     if v_rows and coalesce(pg_catalog.current_setting('platform_auto_response.rollback_drops_record', true), '')
--                   <> 'yes, drop the automatic response record' then
--       raise exception 'platform_auto_response_rollback_refused: the record holds decisions and this block would delete them'
--         using errcode = '55000', hint = 'platform_auto_response_rollback_refused';
--     end if;
--   end
--   $refuse$;
--   drop function if exists public.platform_admin_network_note(text);
--   drop function if exists public.platform_auto_response_purge();
--   drop function if exists public.platform_auto_response_sweep();
--   drop function if exists public.platform_auto_response_list(integer, text, text, integer);
--   drop function if exists public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz);
--   drop function if exists public.platform_auto_response_kinds_read();
--   drop function if exists public.platform_auto_response_in_force(text, jsonb);
--   drop function if exists public.platform_auto_response_undo(uuid, uuid, timestamptz);
--   drop function if exists public.platform_auto_response_followup(uuid, text, jsonb);
--   drop function if exists public.platform_auto_response_decide(jsonb, text[], jsonb);
--   drop table if exists public.platform_admin_networks;
--   drop table if exists public.platform_auto_response_changes;
--   drop table if exists public.platform_auto_response_overflow;
--   drop table if exists public.platform_auto_response_followups;
--   drop table if exists public.platform_auto_responses;
--   drop table if exists public.platform_auto_response_kinds;
--   drop table if exists public.platform_auto_response_state;
--   drop function if exists public._platform_auto_response_refuse_truncate();
--   drop function if exists public._platform_auto_response_overflow_guard();
--   drop function if exists public._platform_auto_response_changes_guard();
--   drop function if exists public._platform_auto_response_followups_guard();
--   drop function if exists public._platform_auto_responses_guard();
--   drop function if exists public._platform_auto_response_kinds_guard();
--   drop function if exists public._platform_auto_response_state_guard();
--   drop function if exists public._platform_auto_response_live(uuid);
--   drop function if exists public._platform_auto_response_by_setter(text, text, text);
--   delete from supabase_migrations.schema_migrations where version = '0484';
--   commit;
