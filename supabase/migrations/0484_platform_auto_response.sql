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
-- until a kind is on. The advisory lock keys below (4840001, the
-- decisions'; 4840002, the sweep's and the purge's) carry this file's number.
--
-- WHAT IT ADDS (tier A: seven new tables with their keys, checks and
-- indexes, one foreign key between two of them, rows in two of them, seven
-- trigger functions and their triggers on the new tables, three private
-- helpers, ten functions and their grants. No existing table, column,
-- function, policy, trigger or grant changes, no row is written to a table
-- that exists, and no lock is taken on a table that exists.)
--   The eight kinds (the design's 4.3, as the integrator accepted it), each
--   with the action it records, its target, its longest life (a maximum the
--   console may shorten and only a migration may raise) and its pool:
--     end_unexplained_session    end_session        a session        none: a single act   people
--     slow_public_source         slow_public_source a source on one public form family   15 minutes  sources
--     prove_again_new_place      prove_again        a session        24 hours             people
--     prove_again_export_burst   prove_again        an account       1 hour               people
--     keep_restore_point         keep_restore_point an organization's restore point      30 days     preservations
--     pause_auto_delete          pause_auto_delete  an organization  7 days               preservations
--     hold_invites_after_not_me  hold_invites       an account's invites                 7 days      own report
--     require_code_after_not_me  require_code_7d    an account       7 days               own report
--   Restrictions are every kind but the two preservations, keep_restore_point
--   and pause_auto_delete.
--   1. public.platform_auto_response_state: exactly one row, made here. all_off
--      (false: the switch is not pressed) with who changed it last, when and
--      by which way (the console or the database directly), when it was last
--      released, the caps of the pools, and the sweep's heartbeat.
--   2. public.platform_auto_response_kinds: one row per kind, made here, all
--      off. Its mode, when and by whom the mode last changed, for a kind that
--      is on the change id, the server's signature, the database's epoch it
--      was signed under and the review reference, since when it has been
--      record_only, whether a cap tripped it and which, when it last met
--      its runaway bound (runaway_at: the kinds that are never tripped),
--      and its own caps (per_hour, per_target_day, life_seconds,
--      rows_per_hour).
--   3. public.platform_auto_responses: one row per decision, whether it
--      acted, would have acted or was skipped. Insert-only: never changed
--      but for its source hash, cleared 24 hours after it ends; an action is
--      kept 400 days, any other decision 90. Every text column is a fixed
--      word, a uuid or a hash, so no row can hold an email, an address, a
--      name, a path or typed words.
--   4. public.platform_auto_response_followups: what happened to a decision
--      later (applied, apply_failed, undone, lapsed, hash_cleared). Insert-only;
--      each step but apply_failed at most once per decision.
--   5. public.platform_auto_response_overflow: past a kind's flood ceiling in
--      a clock hour, a decision that did not act is a count here instead of a
--      row (its shadow slot still counted in the shadow tally).
--   6. public.platform_auto_response_changes: who changed a mode, a cap,
--      all-off or a trip (a resume), from what to what, when, and the step-up
--      time it was given. A press of all-off and a lowering of a mode to off
--      made directly in the database are rows too (via database). Never
--      changed or deleted.
--   7. public.platform_admin_networks: the platform admin's daily source
--      hashes, noted by the console, at most one row per hash and day, kept
--      2 days.
--   8. The functions, each SECURITY DEFINER with search_path pg_catalog,
--      pg_temp:
--      - platform_auto_response_decide(ask, admin_emails, web): the one door
--        a decision goes through. A kind that is off answers at once and
--        writes nothing. Otherwise, under this file's advisory lock: re-reads
--        the state and the kind, re-runs the admin checks (and, for the two
--        "not me" kinds, that the organization named is one the account
--        belongs to), skips a
--        duplicate, counts the caps, writes the row (or, past the flood
--        ceiling, the count), and answers. It answers acted only when the
--        web said armed and the signature checked, the kind is on under the
--        database's current epoch, all-off is not pressed, the kind is not
--        tripped, every cap has room and the admin checks are clear. It
--        writes the record, a trip and a kind's runaway_at, never all_off or
--        a mode.
--      - platform_auto_response_followup(response, step, detail): applied or
--        apply_failed, after the enforcement ran.
--      - platform_auto_response_undo(actor, response, step_up_at): one row, or
--        (response null) every action in force. Never waits on a decision;
--        it shares the decision row's lock with a follow-up, so an undo and
--        an applied never both land in the wrong order.
--      - platform_auto_response_in_force(kind, target, admin_emails): the read
--        every enforcement makes at the moment of use. STABLE.
--      - platform_auto_response_kinds_read(): the state, the kinds and the
--        database's epoch, for the decision module. STABLE.
--      - platform_auto_response_set(...): the console's setter: all_off, a
--        kind's mode, a resume, a cap. Pressing all-off and lowering never
--        wait on a decision.
--      - platform_auto_response_list(...): the console's read. STABLE.
--      - platform_auto_response_sweep(): lapsed follow-ups, source hashes
--        cleared, old network rows removed, the heartbeat.
--      - platform_auto_response_purge(): actions older than 400 days, other
--        decisions and overflow counts older than 90.
--      - platform_admin_network_note(source_hash): notes the admin's network.
--
-- THE POOLS (the integrator's decisions on the review's M5, on round 2's
-- R2-M1, R2-M2 and R2-S1, and on round 3's R3-D1)
--   - sources (slow_public_source) and people (end_unexplained_session,
--     prove_again_new_place, prove_again_export_burst): each kind has its
--     own hour cap and the pool an hour cap (source_per_hour,
--     people_per_hour). A full cap of a kind that would have acted trips
--     that kind; a full pool cap trips the kinds of that pool that are on.
--   - own report (hold_invites_after_not_me, require_code_after_not_me: they
--     follow a member's own "this was not me"): no pool, never tripped. Each
--     kind's hour is counted per organization of the reporting account (no
--     organization is a bucket of its own): when it is full only that one
--     decision does not act (cap_kind_hour). The organization is the one the
--     web names only when the account currently belongs to it (an accepted
--     membership that is not an act-as seat); otherwise the decision is
--     skipped (org_mismatch), so the caller never picks the bucket. Across
--     organizations each kind has a runaway flag (200 actions an hour: it
--     still acts, and sets runaway_at for the console to alert on) and a
--     hard ceiling (1,000 an hour: past it no decision of the kind acts that
--     hour, cap_runaway, no trip; it acts again by itself as the hour
--     passes) (round 3's R3-D1 and its hardening).
--   - preservations (keep_restore_point, pause_auto_delete): never tripped.
--     Each kind's hour is counted per organization (a full one only stops
--     that decision); across organizations each kind has a high runaway
--     bound (preserve_runaway_per_hour): past it no new preservation of the
--     kind acts that hour (cap_runaway) and runaway_at is set. Nothing done
--     in one organization uses up another's, and nothing touches a
--     preservation already in force.
--   - There is no cap across pools; a trip never reaches another pool, a
--     kind that is off or record_only, an own-report kind or a preservation.
--   - The live caps count acted decisions only. A decision that would not
--     act anyway (record_only, all-off, not armed, the signature) is judged
--     against the shadow tally instead (acted and would-have decisions
--     together): it shows when the kind would have tripped and never blocks,
--     dedupes or trips anything real.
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
--     minutes), all-off is not pressed, it has been record_only for 7 days,
--     a review reference, no other kind went on in the last 72 hours, the
--     database can read its epoch, and a well-formed server signature with
--     the change id and time it signs. The database stores the signature
--     and does not check it; the web checks it at every decision and every
--     in-force read of a restriction, and treats an on that does not verify
--     as record_only.
--   - A trigger on the kinds refuses a mode of on, and any change to a
--     kind's signature, epoch, review, record-only time, caps or trip,
--     unless the write is the setter's own statement under its transaction
--     flag (stockpilot.auto_response_set). Directly, a kind may only be
--     lowered to off (which also clears its trip), a trip may only be
--     added to a kind that is on, and runaway_at may only move forward, to
--     no later than now.
--   - Lowering a preservation (its mode or a cap, or the preservations'
--     runaway bound) is the data-loss direction: the setter asks a fresh
--     step-up for it, as for raising any other kind (round 2's R2-S2).
--   - A trigger on the state row refuses all_off going from true to false
--     unless the write is the setter's own statement under the same flag.
--     Directly, all-off may only be pressed (the change row says so).
--   - A row of a kind that is on must, by its own checks, carry a signature,
--     an epoch, a change id, a review reference and 7 days of record-only.
--   - The limit of all of it: the tables' owner (the role migrations run
--     as) can switch a trigger off. That is why the web checks the
--     signature at every decision and every read.
--
-- ERRORS (SQLSTATE, then the hint; the message is the same word)
--   42501 platform_auto_response_not_allowed (a caller signed in or signed
--         out, if EXECUTE ever reached it).
--   55P03 a lock waited 2 s (each function's own lock_timeout): the
--         decisions' advisory lock, or a table or row lock.
--   55000 auto_response_on_refused, auto_response_rearm_refused,
--         auto_response_resume_refused, auto_response_kind_changed_wrongly,
--         auto_response_state_changed_wrongly, auto_response_kept,
--         auto_response_record_append_only,
--         auto_response_overflow_changed_wrongly,
--         auto_response_truncate_refused (the triggers: only a direct write
--         by the tables' owner can reach them).
--   Every other refusal is a fixed word in the answer, never raised. No
--   function here raises 40001 or 40P01 (PostgREST retries those forever;
--   0367). No function bounds its own running time (a SET statement_timeout
--   on a function does not bound the call it is in): the web's own client
--   timeout is the bound, and its fail-safe answer is "nothing acts".
--
-- WHAT NEVER WAITS ON A DECISION (the integrator's decision on the review's
-- M2): pressing all-off, lowering a mode or a cap, undoing, a decision of a
-- kind that is off, the reads, the sweep, the purge and the network note
-- take no advisory lock of the decisions. The sweep and the purge take their
-- own try-lock (4840002) and work in batches of 500; a second run at the
-- same time answers busy. An undo and a follow-up of the same decision take
-- that one row's lock (FOR SHARE and FOR NO KEY UPDATE, which conflict), so
-- an applied is never recorded after an undo it did not see (round 2's
-- R2-S3); only this file's own functions ever lock a decision row.
--
-- LOCKS: none on any table that exists. The one foreign key joins two of
-- this file's own tables, so creating it locks only them; the triggers are
-- on this file's tables only; the rows go into new tables; every function
-- body is plpgsql, which Postgres does not resolve when it is created, so
-- creating them reads and locks no table the bodies name; no policy is
-- created (decide's read of public.organization_members, like its reads of
-- auth.users and auth.sessions, happens only when it runs). The preflight
-- reads the catalogs only. lock_timeout 900ms bounds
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
-- another function already names one of its advisory lock keys; when a column the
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

  if exists (select 1 from pg_catalog.pg_proc p where p.prosrc like '%4840001%' or p.prosrc like '%4840002%') then
    v_bad := v_bad || ' another function already names the advisory lock key 4840001 or 4840002;';
  end if;

  -- The columns the functions read, of the types they read them as.
  for r in
    select v.tbl, v.col, v.typ
      from (values
        ('auth.users', 'id', 'uuid'), ('auth.users', 'email', 'character varying'),
        ('auth.users', 'deleted_at', 'timestamp with time zone'),
        ('auth.sessions', 'id', 'uuid'), ('auth.sessions', 'user_id', 'uuid'),
        ('public.organizations', 'id', 'uuid'), ('public.organizations', 'name', 'text'),
        ('public.organization_members', 'organization_id', 'uuid'),
        ('public.organization_members', 'user_id', 'uuid'),
        ('public.organization_members', 'accepted_at', 'timestamp with time zone'),
        ('public.organization_members', 'impersonation_expires_at', 'timestamp with time zone')
      ) v(tbl, col, typ)
     where not exists (select 1 from pg_catalog.pg_attribute a
                        where a.attrelid = pg_catalog.to_regclass(v.tbl) and a.attname = v.col
                          and a.attnum > 0 and not a.attisdropped
                          and pg_catalog.format_type(a.atttypid, null) = v.typ)
  loop
    v_bad := v_bad || pg_catalog.format(' %s.%s (%s) is missing or of another type;', r.tbl, r.col, r.typ);
  end loop;

  if pg_catalog.to_regclass('auth.users') is not null and pg_catalog.to_regclass('auth.sessions') is not null
     and pg_catalog.to_regclass('public.organizations') is not null
     and pg_catalog.to_regclass('public.organization_members') is not null then
    if not pg_catalog.has_table_privilege('auth.users', 'select')
       or not pg_catalog.has_table_privilege('auth.sessions', 'select')
       or not pg_catalog.has_table_privilege('public.organizations', 'select')
       or not pg_catalog.has_table_privilege('public.organization_members', 'select') then
      v_bad := v_bad || ' this role may not read auth.users, auth.sessions, public.organizations or public.organization_members;';
    end if;
    -- Row security: the table's owner reads every row unless it is forced
    -- on the owner too; any other role needs to be exempt from it.
    if not (select r2.rolsuper or r2.rolbypassrls from pg_catalog.pg_roles r2 where r2.rolname = current_user)
       and exists (select 1 from pg_catalog.pg_class c
                    where c.oid in ('auth.users'::regclass, 'auth.sessions'::regclass, 'public.organizations'::regclass,
                                    'public.organization_members'::regclass)
                      and c.relrowsecurity
                      and (c.relforcerowsecurity
                           or c.relowner <> (select r2.oid from pg_catalog.pg_roles r2 where r2.rolname = current_user))) then
      v_bad := v_bad || ' row security would hide auth.users, auth.sessions, public.organizations or public.organization_members from this role;';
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
  all_off              boolean     not null default false,
  -- Its last change: when, by whom (the console's actor; none when it was
  -- pressed directly in the database) and which way.
  all_off_at           timestamptz,
  all_off_by           uuid,
  all_off_via          text,
  -- Its last release (the setter only). A restriction decided before it is
  -- never in force again: releasing all-off revives nothing (the
  -- integrator's decision on the review's M1).
  all_off_released_at  timestamptz,
  -- The pools' caps (design 2.3, as the integrator decided on the review's
  -- M5 and M6 and on round 2's R2-M2): source slow-downs acted in an hour;
  -- actions on people acted in an hour; actions on people of one
  -- organization (prove_again_new_place and prove_again_export_burst) in 24
  -- hours; and the runaway bound of each preservation kind, its actions in
  -- an hour across all organizations.
  caps                 jsonb       not null default '{
    "org_people_per_day": 10,
    "people_per_hour": 20,
    "preserve_runaway_per_hour": 100,
    "source_per_hour": 250
  }'::jsonb,
  -- The sweep's heartbeat: when it last ran, and what it did (counts only).
  last_sweep_at        timestamptz,
  last_sweep           jsonb,
  constraint platform_auto_response_state_one_row check (id),
  constraint platform_auto_response_state_all_off_change check (
    (all_off_at is null) = (all_off_via is null)
    and (all_off_via is null or all_off_via in ('console', 'database'))
    and (all_off_by is null or all_off_via = 'console')
    and (all_off_via is distinct from 'console' or all_off_by is not null)),
  -- Exactly the four names, each a whole number from 0 to 1,000,000 (the
  -- setter holds each to its own narrower range).
  constraint platform_auto_response_state_caps check (
    pg_catalog.jsonb_typeof(caps) = 'object'
    and caps ?& array['org_people_per_day', 'people_per_hour', 'preserve_runaway_per_hour', 'source_per_hour']
    and (caps - array['org_people_per_day', 'people_per_hour', 'preserve_runaway_per_hour', 'source_per_hour']) = '{}'::jsonb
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
  'Automatic response''s one row (0484): all_off (the console''s "Turn all automatic response off"; false at first) with its last change (all_off_at, all_off_by, all_off_via: console or database), all_off_released_at (its last release: a restriction decided before it is never in force again), the pools'' caps (source_per_hour 250, people_per_hour 20, org_people_per_day 10, preserve_runaway_per_hour 100: each preservation kind''s actions in an hour across all organizations) and the sweep''s heartbeat (last_sweep_at, last_sweep counts). A trigger refuses all_off going from true to false, and any change of the caps or of all_off_released_at, except as the setter''s own statement; it refuses an insert or a delete. No API role reads or writes it directly: platform_auto_response_set, _sweep, _kinds_read and _list are the way in.';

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
  -- auto-response/mode/v2|kind|on|changed_at|actor|change_id|epoch (64 hex
  -- digits; the web checks it, the database stores it), the database's
  -- epoch when it was set (system identifier:timeline, which a restore
  -- cannot bring back: the web signs and checks the current one) and the
  -- reference of the attacker-minded review it was set under.
  mode_change_id     uuid,
  mode_signature     text,
  mode_epoch         text,
  review_ref         text,
  -- Since when the kind has been record_only (kept while it is on, so the 7
  -- days stay visible); none while it is off.
  record_only_since  timestamptz,
  -- A trip: when, and which cap (the kind's hour or its pool's hour).
  -- Cleared by a resume, or by lowering the kind; only a kind that is on,
  -- of the sources or the people, is ever tripped.
  tripped_at         timestamptz,
  tripped_cap        text,
  -- The kinds that are never tripped (the two own-report kinds and the two
  -- preservations): the last time a decision of the kind met its runaway
  -- bound or flag (an own-report kind's flag at 200 an hour acts; a
  -- runaway bound does not: cap_runaway), to within 5 minutes. A flag for
  -- the console to alert on;
  -- it changes nothing else, only moves forward and never past now.
  runaway_at         timestamptz,
  -- The kind's own caps: acted decisions in an hour, on one target in 24
  -- hours, the life given to an action in seconds, and the rows of
  -- decisions that did not act it writes in a clock hour before the rest
  -- are counted only (the flood ceiling).
  caps               jsonb       not null,
  constraint platform_auto_response_kinds_kind check (
    kind in ('end_unexplained_session', 'slow_public_source', 'prove_again_new_place', 'prove_again_export_burst',
             'keep_restore_point', 'pause_auto_delete', 'hold_invites_after_not_me', 'require_code_after_not_me')),
  constraint platform_auto_response_kinds_mode check (mode in ('off', 'record_only', 'on')),
  constraint platform_auto_response_kinds_record_only_since check ((mode = 'off') = (record_only_since is null)),
  -- An on carries its signature, epoch, change id, review reference, actor
  -- and time, and was record_only for at least 7 days before the time
  -- signed; anything else carries none of the four.
  constraint platform_auto_response_kinds_on check (
    case when mode = 'on'
         then mode_signature ~ '^[0-9a-f]{64}$' and mode_epoch ~ '^[0-9]{1,20}:[0-9]{1,10}$'
              and mode_change_id is not null and review_ref is not null
              and mode_changed_at is not null and mode_changed_by is not null
              and extract(epoch from mode_changed_at) - extract(epoch from record_only_since) >= 604800
         else mode_signature is null and mode_epoch is null and mode_change_id is null and review_ref is null end),
  -- A review is named REVIEW-<four digits>, with an optional sequence: never
  -- a name, an address or a host.
  constraint platform_auto_response_kinds_review_ref check (
    review_ref is null or review_ref ~ '^REVIEW-[0-9]{4}(-[0-9]{1,3})?$'),
  constraint platform_auto_response_kinds_changed check (mode_changed_by is null or mode_changed_at is not null),
  -- Only a kind that is on, of the sources or the people, is tripped: never
  -- an own-report kind or a preservation, which have a runaway flag instead.
  constraint platform_auto_response_kinds_tripped check (
    (tripped_at is null) = (tripped_cap is null)
    and (tripped_cap is null or tripped_cap in ('cap_kind_hour', 'cap_pool'))
    and (tripped_at is null
         or (mode = 'on' and kind in ('end_unexplained_session', 'slow_public_source', 'prove_again_new_place',
                                       'prove_again_export_burst')))),
  constraint platform_auto_response_kinds_runaway check (
    runaway_at is null
    or kind in ('keep_restore_point', 'pause_auto_delete', 'hold_invites_after_not_me', 'require_code_after_not_me')),
  -- Exactly the four names, whole numbers; the life never past the kind's
  -- longest (the decide function's constant, and the record's check).
  constraint platform_auto_response_kinds_caps check (
    pg_catalog.jsonb_typeof(caps) = 'object'
    and caps ?& array['life_seconds', 'per_hour', 'per_target_day', 'rows_per_hour']
    and (caps - array['life_seconds', 'per_hour', 'per_target_day', 'rows_per_hour']) = '{}'::jsonb
    and not pg_catalog.jsonb_path_exists(caps, 'strict $.* ? (@.type() != "number" || @ < 0 || @ > 10000000 || @.floor() != @)')
    and caps -> 'life_seconds' <= case kind when 'end_unexplained_session' then '0'::jsonb
                                            when 'slow_public_source' then '900'::jsonb
                                            when 'prove_again_new_place' then '86400'::jsonb
                                            when 'prove_again_export_burst' then '3600'::jsonb
                                            when 'keep_restore_point' then '2592000'::jsonb
                                            else '604800'::jsonb end)
);

comment on table public.platform_auto_response_kinds is
  'The eight kinds of automatic action (0484), one row each, made by the migration with mode off: mode (off, record_only, on), mode_changed_at and mode_changed_by, for an on the change id, the server''s signature, the database epoch it was set under and the review reference, record_only_since, tripped_at and tripped_cap (only a kind that is on, of the sources or the people), runaway_at (the own-report kinds and the preservations, which are never tripped: when a decision last met the kind''s runaway bound, a flag for the console), and caps (per_hour, per_target_day, life_seconds, rows_per_hour). A trigger refuses a mode of on and any change but lowering the mode to off (which clears the trip), adding a trip or moving runaway_at forward to no later than now, except as the setter''s own statement; it refuses an insert or a delete. No API role reads or writes it directly: platform_auto_response_set, _decide (a trip and runaway_at only), _kinds_read and _list are the way in.';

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
  -- What fired it (one of the fixed words of its kind: a security event
  -- reason, an audit word or a detector word) and where its evidence is (a
  -- row id, or reason|minute).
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
  -- A source's step only ({step, minutes}); every other kind none.
  params              jsonb       not null default '{}'::jsonb,
  outcome             text        not null,
  why_not             text,
  -- The decision used a slot of the shadow tally: it acted, or would have
  -- acted but for the mode, the host setting, the signature or all-off. The
  -- live caps count acted decisions only; the shadow tally (acted and
  -- would-have together) only judges decisions that would not act anyway.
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
  -- The fixed words each kind is fired by (the decide function's constant).
  constraint platform_auto_responses_signal_reason check (
    case kind
      when 'end_unexplained_session' then signal_reason = 'passkey_unexplained_sign_in'
      when 'slow_public_source' then signal_reason in ('public_order_paused', 'public_return_paused', 'public_catalog_paused',
                                                       'share_link_paused', 'unsubscribe_paused', 'support_paused',
                                                       'isbn_lookup_paused')
      when 'prove_again_new_place' then signal_reason in ('sign_in_new_device', 'sign_in_new_country')
      when 'prove_again_export_burst' then signal_reason = 'security.export_rate_limited'
      when 'keep_restore_point' then signal_reason = 'mass_mutation'
      when 'pause_auto_delete' then signal_reason = 'mass_mutation'
      when 'hold_invites_after_not_me' then signal_reason = 'sign_in_not_me'
      when 'require_code_after_not_me' then signal_reason = 'sign_in_not_me'
      else false end),
  -- A row id, or the signal's own reason and a whole UTC minute.
  constraint platform_auto_responses_signal_ref check (
    signal_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or (pg_catalog.split_part(signal_ref, '|', 1) = signal_reason
        and signal_ref ~ '^[a-z][a-z0-9_.]{0,63}[|][0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-5][0-9]Z$')),
  constraint platform_auto_responses_target_kind check (
    target_kind in ('session', 'account', 'source', 'organization', 'restore_point', 'invite_set', 'api_key', 'public_form')),
  constraint platform_auto_responses_source_hash check (
    target_source_hash is null or target_source_hash ~ '^[0-9a-f]{32}$'),
  -- The public form families a source may be slowed on. Never
  -- password_reset or sign_in_alert: the platform admin's own way back in
  -- (the integrator's decision on the review's S4).
  constraint platform_auto_responses_family check (
    family is null
    or family in ('public_order', 'public_return', 'public_catalog', 'share_link', 'unsubscribe', 'support',
                  'isbn_lookup')),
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
             and family is not null and signal_reason = family || '_paused'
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
  -- A source's step of its chain, exactly {step, minutes} (1 and 5, 2 and
  -- 10, or 3 and 15); every other kind none: no word or number of the
  -- caller's choosing is ever stored.
  constraint platform_auto_responses_params check (
    case kind
      when 'slow_public_source'
        then params in ('{"step": 1, "minutes": 5}'::jsonb, '{"step": 2, "minutes": 10}'::jsonb,
                        '{"step": 3, "minutes": 15}'::jsonb)
      else params = '{}'::jsonb end),
  -- acted has no why_not; would_have and skipped each have their own words.
  -- The shadow_ words are a full cap of the shadow tally (would have
  -- tripped, or met a runaway bound, here); the others are the live caps.
  constraint platform_auto_responses_outcome check (
    case outcome
      when 'acted' then why_not is null
      when 'would_have' then why_not in ('record_only', 'all_off', 'not_armed', 'signature_invalid', 'kind_tripped',
                                         'cap_kind_hour', 'cap_pool', 'cap_runaway', 'shadow_cap_kind_hour',
                                         'shadow_cap_pool', 'shadow_cap_runaway')
      when 'skipped' then why_not in ('admin_target', 'cannot_tell', 'duplicate', 'cap_target', 'cap_org',
                                      'no_second_factor', 'not_eligible', 'org_mismatch')
      else false end),
  constraint platform_auto_responses_took_slot check (
    took_slot = (outcome = 'acted' or coalesce(why_not in ('record_only', 'all_off', 'not_armed', 'signature_invalid'), false))),
  -- What each answer says of the switches: an action was taken with the
  -- kind on and the host armed; record_only only in that mode; not_armed
  -- and signature_invalid only with the kind on, not_armed only unarmed; a
  -- trip and the live caps only with the kind on. And of the pools: a trip
  -- and a pool cap only for the sources and the people; a runaway bound
  -- only for the preservations and the own-report kinds. An organization the
  -- account does not belong to only for an own-report kind that names one
  -- (decide reads the membership; a check cannot).
  constraint platform_auto_responses_mode check (
    mode_at_decision in ('record_only', 'on')
    and (outcome <> 'acted' or (mode_at_decision = 'on' and armed_at_decision))
    and (why_not is distinct from 'record_only' or mode_at_decision = 'record_only')
    and (why_not is distinct from 'not_armed' or (mode_at_decision = 'on' and not armed_at_decision))
    and (why_not is distinct from 'signature_invalid' or mode_at_decision = 'on')
    and (coalesce(why_not not in ('kind_tripped', 'cap_kind_hour', 'cap_pool', 'cap_runaway'), true)
         or mode_at_decision = 'on')
    and (coalesce(why_not not in ('kind_tripped', 'cap_pool', 'shadow_cap_pool'), true)
         or kind in ('end_unexplained_session', 'slow_public_source', 'prove_again_new_place', 'prove_again_export_burst'))
    and (coalesce(why_not not in ('cap_runaway', 'shadow_cap_runaway'), true)
         or kind in ('keep_restore_point', 'pause_auto_delete', 'hold_invites_after_not_me', 'require_code_after_not_me'))
    and (why_not is distinct from 'org_mismatch'
         or (kind in ('hold_invites_after_not_me', 'require_code_after_not_me') and target_org_id is not null))),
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
  'Automatic response''s record (0484): one row per decision, acted, would_have or skipped (a kind that is off writes none), with why_not, the kind, the signal (signal_reason, one of the kind''s fixed words; signal_ref: a row id or reason|minute), the target (ids only; a source as its daily hash and form family), the action and params (a source''s step only), took_slot (a slot of the shadow tally: acted, or would have acted but for the mode, the host setting, the signature or all-off), the mode the database saw, whether the web said armed, and expires_at (also on a decision that did not act: when it would have lapsed). Every text column is a fixed word, a uuid or a hash: never an email, an address, a name, a path or typed words. Insert-only: a trigger refuses every change but clearing target_source_hash 24 hours after expires_at, and every delete of an action decided less than 400 days ago or of any other decision less than 90 days ago; TRUNCATE is refused. No API role reads or writes it directly.';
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
  -- Counts, booleans and a few fixed words only.
  detail         jsonb       not null default '{}'::jsonb,
  constraint platform_auto_response_followups_step check (
    step in ('applied', 'apply_failed', 'undone', 'lapsed', 'hash_cleared')),
  constraint platform_auto_response_followups_actor check (actor_user_id is null or step = 'undone'),
  -- An object of at most 300 bytes; keys letters and underscores; values
  -- booleans, whole numbers up to 100,000 (no address or phone number fits)
  -- or one of the fixed failure words.
  constraint platform_auto_response_followups_detail check (
    pg_catalog.jsonb_typeof(detail) = 'object' and pg_catalog.octet_length(detail::text) <= 300
    and not pg_catalog.jsonb_path_exists(detail, 'strict $.keyvalue() ? (!(@.key like_regex "^[a-z][a-z_]{0,31}$"))')
    and not pg_catalog.jsonb_path_exists(detail, 'strict $.* ? (@.type() != "number" && @.type() != "string" && @.type() != "boolean")')
    and not pg_catalog.jsonb_path_exists(detail,
              'strict $.* ? (@.type() == "string" && !(@ == "timeout" || @ == "not_found" || @ == "gone" || @ == "refused" || @ == "unavailable" || @ == "conflict" || @ == "error"))')
    and not pg_catalog.jsonb_path_exists(detail, 'strict $.* ? (@.type() == "number" && (@ < 0 || @ > 100000 || @.floor() != @))'))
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
                                'cap_kind_hour', 'cap_pool', 'cap_runaway', 'shadow_cap_kind_hour',
                                'shadow_cap_pool', 'shadow_cap_runaway',
                                'admin_target', 'cannot_tell', 'duplicate', 'cap_target', 'cap_org',
                                'no_second_factor', 'not_eligible', 'org_mismatch']) = '{}'::jsonb
    and not pg_catalog.jsonb_path_exists(why_not_counts, 'strict $.* ? (@.type() != "number" || @ < 0 || @.floor() != @)'))
);

comment on table public.platform_auto_response_overflow is
  'Automatic response''s flood ceiling (0484): past the kind''s rows_per_hour rows in a clock hour, a decision that did not act is counted here (decisions, slots: the ones that took a slot of the shadow tally, which the shadow tally still counts; why_not_counts) instead of written as a row. An acted decision is always a row. A trigger refuses a count going down and a delete of an hour less than 90 days old; TRUNCATE is refused. No API role reads or writes it directly.';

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
    name in ('all_off', 'mode', 'resume', 'per_hour', 'per_target_day', 'life_seconds', 'rows_per_hour',
             'source_per_hour', 'people_per_hour', 'org_people_per_day', 'preserve_runaway_per_hour')),
  constraint platform_auto_response_changes_kind check (
    case when name in ('mode', 'resume', 'per_hour', 'per_target_day', 'life_seconds', 'rows_per_hour')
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
         then via = 'console' and review_ref ~ '^REVIEW-[0-9]{4}(-[0-9]{1,3})?$'
              and mode_signature ~ '^[0-9a-f]{64}$'
         else review_ref is null and mode_signature is null end),
  -- The unsafe directions carry the step-up time they were given: a
  -- release of all-off, an on, a resume, a cap raised; and from the console,
  -- a preservation lowered (its mode or a cap, or the preservations'
  -- runaway bound: the data-loss direction for them).
  constraint platform_auto_response_changes_step_up check (
    step_up_at is not null
    or not ((name = 'all_off' and new_value = 'false'::jsonb)
            or (name = 'mode' and new_value = '"on"'::jsonb)
            or name = 'resume'
            or (name not in ('all_off', 'mode', 'resume') and new_value > old_value)
            or (via = 'console'
                and (kind in ('keep_restore_point', 'pause_auto_delete') or name = 'preserve_runaway_per_hour')
                and ((name = 'mode' and (old_value = '"on"'::jsonb or new_value = '"off"'::jsonb))
                     or (name not in ('all_off', 'mode', 'resume') and new_value < old_value)))))
);

create index platform_auto_response_changes_changed_at_idx
  on public.platform_auto_response_changes (changed_at);

comment on table public.platform_auto_response_changes is
  'Who changed automatic response''s all_off, a kind''s mode, a resume of a tripped kind or a cap, from what to what, and when (0484). via console: written by platform_auto_response_set in the same transaction as the change and before it, with actor_user_id as the server passes it (no foreign key) and the step-up time where the change needed one (a release of all-off, an on, a resume, a cap raised, a preservation lowered); an on also keeps its review reference and signature. via database: a press of all-off, or a mode lowered to off, made directly in the database, written by the trigger that let it through. Never changed or deleted (a trigger; TRUNCATE refused). No API role reads or writes it directly.';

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
  'The platform admin''s daily source hashes (0484): one row per hash and UTC day, noted by platform_admin_network_note() from the console after the full platform-admin check. platform_auto_response_decide() never acts on a source whose hash is here, and platform_auto_response_in_force() reads no slow-down of it as in force. Rows of days more than 2 days back are removed by platform_auto_response_sweep(). No API role reads or writes it directly.';

alter table public.platform_admin_networks enable row level security;
revoke all on table public.platform_admin_networks from public, anon, authenticated, service_role;

-- ── The rows: the state and the eight kinds, all off ─────────────────────────
-- all_off not pressed, the default caps, no sweep yet. Every kind off
-- (writes nothing), with its default caps (design 2.3), its longest life and
-- its flood ceiling (the source kind's lower: the review's S7).
-- prove_again_new_place's hour is the people pool's (round 2's R2-S5), so
-- a flood of it meets its own hour first; an own-report kind's hour counts
-- one organization of the reporting account (round 3's R3-D1), and so does
-- a preservation's (R2-M2).
insert into public.platform_auto_response_state (id) values (true);
insert into public.platform_auto_response_kinds (kind, caps) values
  ('end_unexplained_session',   '{"per_hour": 3,   "per_target_day": 1, "life_seconds": 0,       "rows_per_hour": 200}'::jsonb),
  ('slow_public_source',        '{"per_hour": 100, "per_target_day": 3, "life_seconds": 900,     "rows_per_hour": 60}'::jsonb),
  ('prove_again_new_place',     '{"per_hour": 20,  "per_target_day": 3, "life_seconds": 86400,   "rows_per_hour": 200}'::jsonb),
  ('prove_again_export_burst',  '{"per_hour": 10,  "per_target_day": 2, "life_seconds": 3600,    "rows_per_hour": 200}'::jsonb),
  ('keep_restore_point',        '{"per_hour": 3,   "per_target_day": 1, "life_seconds": 2592000, "rows_per_hour": 200}'::jsonb),
  ('pause_auto_delete',         '{"per_hour": 3,   "per_target_day": 1, "life_seconds": 604800,  "rows_per_hour": 200}'::jsonb),
  ('hold_invites_after_not_me', '{"per_hour": 50,  "per_target_day": 1, "life_seconds": 604800,  "rows_per_hour": 200}'::jsonb),
  ('require_code_after_not_me', '{"per_hour": 50,  "per_target_day": 1, "life_seconds": 604800,  "rows_per_hour": 200}'::jsonb);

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
set search_path = pg_catalog, pg_temp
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

-- Is this decision in force now? It acted, it is not undone and it has not
-- expired; and
--   - a preservation (keep_restore_point, pause_auto_delete): nothing else.
--     It stays in force until it expires or is undone with a fresh code,
--     whatever happens to its kind's mode, a trip, all-off, the admin list,
--     the host setting or the signature (the integrator's decision on the
--     review's M4).
--   - a restriction: its kind is on (with a signature of its shape, set
--     under the database's current epoch: a restore ends it), all-off is
--     not pressed, it was decided under the kind's current on, and after
--     the last release of all-off (a release revives nothing: M1).
-- A single act (end_unexplained_session) is never in force.
create function public._platform_auto_response_live(p_id uuid)
returns boolean
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
begin
  return coalesce((
    select r.outcome = 'acted'
           and r.expires_at > pg_catalog.now()
           and not exists (select 1 from public.platform_auto_response_followups f
                            where f.response_id = r.id and f.step = 'undone')
           and (r.kind in ('keep_restore_point', 'pause_auto_delete')
                or (k.mode = 'on'
                    and coalesce(k.mode_signature, '') ~ '^[0-9a-f]{64}$'
                    and k.mode_epoch = public._platform_auto_response_cluster_epoch()
                    and not s.all_off
                    and r.decided_at >= k.mode_changed_at
                    and r.decided_at > coalesce(s.all_off_released_at, '-infinity'::timestamptz)))
      from public.platform_auto_responses r
      join public.platform_auto_response_kinds k on k.kind = r.kind
      join public.platform_auto_response_state s on s.id
     where r.id = p_id), false);
end;
$$;

revoke all on function public._platform_auto_response_live(uuid) from public, anon, authenticated, service_role;

comment on function public._platform_auto_response_live(uuid) is
  'Private (0484). The in-force rule of one automatic response decision: acted, not undone, not expired; a preservation (keep_restore_point, pause_auto_delete) nothing more, whatever its kind''s mode, all_off or the signature; a restriction also its kind on with a signature of its shape and the database''s current epoch, all_off not pressed, and decided at or after the kind''s mode_changed_at and after the state''s all_off_released_at. False for a missing row. Read by platform_auto_response_decide, _in_force, _undo and _list. SECURITY INVOKER. No API role may execute it.';

-- The database's epoch: its system identifier and its current timeline, as
-- digits:digits. A restore into another cluster changes the first and a
-- point-in-time recovery the second, so a signature over it does not
-- survive a restore (the review's S6). Null when it cannot be read (on a
-- standby, or without the right to read it): then no kind can be set on and
-- no on verifies.
create function public._platform_auto_response_cluster_epoch()
returns text
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  v_system   text;
  v_timeline bigint;
begin
  begin
    select c.system_identifier::text into v_system from pg_catalog.pg_control_system() c;
    v_timeline := ('x' || pg_catalog.substr(pg_catalog.pg_walfile_name(pg_catalog.pg_current_wal_lsn()), 1, 8))::bit(32)::bigint;
  exception when others then
    return null;
  end;
  if v_system is null or v_system !~ '^[0-9]{1,20}$' or v_timeline is null then
    return null;
  end if;
  return v_system || ':' || v_timeline::text;
end;
$$;

revoke all on function public._platform_auto_response_cluster_epoch() from public, anon, authenticated, service_role;

comment on function public._platform_auto_response_cluster_epoch() is
  'Private (0484). The database''s epoch, system_identifier:timeline (digits), which a restore into another cluster or a point-in-time recovery changes; null when it cannot be read. Read by platform_auto_response_set (stored with an on) and _kinds_read (the epoch the web signs and checks). SECURITY INVOKER. No API role may execute it.';

-- ── The guards (triggers on the new tables only) ─────────────────────────────
-- SECURITY INVOKER: no API role can write these tables, so they run for the
-- functions below (as their owner) and for a direct write by the owner.

-- The state row: never inserted again, never deleted. As the setter's own
-- statement it may change. Otherwise all-off may be pressed (the trigger
-- records the press as a change made in the database) and the sweep's
-- heartbeat may change; all-off may not be released, and the caps and the
-- time of the last release may not change.
create function public._platform_auto_response_state_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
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
       'update public.platform_auto_response_state as s set all_off = v_s.all_off, all_off_at = v_s.all_off_at, all_off_by = v_s.all_off_by, all_off_via = v_s.all_off_via, all_off_released_at = v_s.all_off_released_at, caps = v_s.caps where s.id = v_s.id') then
    return new;
  end if;

  if old.all_off and not new.all_off then
    raise exception 'auto_response_rearm_refused'
      using errcode = '55000', hint = 'auto_response_rearm_refused',
            detail = 'All automatic response is turned back on only from the platform console, with a fresh code.';
  end if;
  if new.id is distinct from old.id or new.caps is distinct from old.caps
     or new.all_off_released_at is distinct from old.all_off_released_at then
    raise exception 'auto_response_state_changed_wrongly'
      using errcode = '55000', hint = 'auto_response_state_changed_wrongly',
            detail = 'The caps, and the time all-off was released, change only from the platform console.';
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
-- the safe direction; the table's check holds it to a kind that is on),
-- runaway_at may move forward to no later than now (the decide function's
-- flag, round 3's R3-S1) and the mode
-- may be lowered to off (the trigger clears what belongs to the mode, the
-- trip with it, and records the change as made in the database); nothing
-- else changes, a trip is never cleared but by that lowering, runaway_at
-- never goes back, and the mode is never raised.
create function public._platform_auto_response_kinds_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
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
       'update public.platform_auto_response_kinds as k set mode = v_k.mode, mode_changed_at = v_k.mode_changed_at, mode_changed_by = v_k.mode_changed_by, mode_change_id = v_k.mode_change_id, mode_signature = v_k.mode_signature, mode_epoch = v_k.mode_epoch, review_ref = v_k.review_ref, record_only_since = v_k.record_only_since, tripped_at = v_k.tripped_at, tripped_cap = v_k.tripped_cap, caps = v_k.caps where k.kind = v_k.kind') then
    return new;
  end if;

  if new.mode = 'on'
     and (old.mode <> 'on'
          or (new.mode_changed_at, new.mode_changed_by, new.mode_change_id, new.mode_signature, new.mode_epoch,
              new.review_ref, new.record_only_since)
             is distinct from (old.mode_changed_at, old.mode_changed_by, old.mode_change_id, old.mode_signature,
                               old.mode_epoch, old.review_ref, old.record_only_since)) then
    raise exception 'auto_response_on_refused'
      using errcode = '55000', hint = 'auto_response_on_refused',
            detail = 'A kind is set on only from the platform console, with a fresh code, a review and a signature.';
  end if;
  if old.tripped_at is not null
     and (new.tripped_at, new.tripped_cap) is distinct from (old.tripped_at, old.tripped_cap)
     and not (new.mode = 'off' and old.mode <> 'off') then
    raise exception 'auto_response_resume_refused'
      using errcode = '55000', hint = 'auto_response_resume_refused',
            detail = 'A tripped kind is resumed only from the platform console, with a fresh code (or turned off).';
  end if;
  if new.kind is distinct from old.kind or new.caps is distinct from old.caps
     or (new.mode is distinct from old.mode and new.mode <> 'off')
     or (new.runaway_at is distinct from old.runaway_at
         and (new.runaway_at is null or new.runaway_at < coalesce(old.runaway_at, '-infinity'::timestamptz)
              or new.runaway_at > pg_catalog.now())) then
    raise exception 'auto_response_kind_changed_wrongly'
      using errcode = '55000', hint = 'auto_response_kind_changed_wrongly',
            detail = 'Directly, a kind may only be turned off; everything else changes from the platform console.';
  end if;
  if new.mode is distinct from old.mode then
    new.mode_changed_at   := pg_catalog.now();
    new.mode_changed_by   := null;
    new.mode_change_id    := null;
    new.mode_signature    := null;
    new.mode_epoch        := null;
    new.review_ref        := null;
    new.record_only_since := null;
    new.tripped_at        := null;
    new.tripped_cap       := null;
    insert into public.platform_auto_response_changes (via, name, kind, old_value, new_value)
    values ('database', 'mode', old.kind, pg_catalog.to_jsonb(old.mode), '"off"'::jsonb);
    return new;
  end if;
  if (new.mode_changed_at, new.mode_changed_by, new.mode_change_id, new.mode_signature, new.mode_epoch,
      new.review_ref, new.record_only_since)
     is distinct from (old.mode_changed_at, old.mode_changed_by, old.mode_change_id, old.mode_signature,
                       old.mode_epoch, old.review_ref, old.record_only_since) then
    raise exception 'auto_response_kind_changed_wrongly'
      using errcode = '55000', hint = 'auto_response_kind_changed_wrongly',
            detail = 'Directly, a kind may only be turned off; everything else changes from the platform console.';
  end if;
  return new;
end;
$$;

-- A decision: never changed but for its source hash, cleared 24 hours after
-- it ends; an action never deleted until 400 days after it was decided, any
-- other decision until 90 days after (the integrator's decision on the
-- review's S7).
create function public._platform_auto_responses_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if old.decided_at < pg_catalog.now() - interval '400 days'
       or (old.outcome <> 'acted' and old.decided_at < pg_catalog.now() - interval '90 days') then
      return old;
    end if;
    raise exception 'auto_response_record_append_only'
      using errcode = '55000', hint = 'auto_response_record_append_only',
            detail = 'An action is kept 400 days and any other decision 90; only the purge removes them after that.';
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
set search_path = pg_catalog, pg_temp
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
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'auto_response_record_append_only'
    using errcode = '55000', hint = 'auto_response_record_append_only',
          detail = 'The change history of automatic response is never changed or deleted.';
end;
$$;

-- An overflow count: its kind and hour never change and no count goes down;
-- deleted only 90 days after its hour (it counts decisions that did not act).
create function public._platform_auto_response_overflow_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if old.hour < pg_catalog.now() - interval '90 days' then
      return old;
    end if;
  elsif new.kind = old.kind and new.hour = old.hour and new.decisions >= old.decisions and new.slots >= old.slots
        and not exists (select 1 from pg_catalog.jsonb_each(old.why_not_counts) e
                         where coalesce(new.why_not_counts -> e.key, '0'::jsonb) < e.value) then
    return new;
  end if;
  raise exception 'auto_response_overflow_changed_wrongly'
    using errcode = '55000', hint = 'auto_response_overflow_changed_wrongly',
          detail = 'An overflow count only goes up; it is removed only 90 days after its hour.';
end;
$$;

create function public._platform_auto_response_refuse_truncate()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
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
  'platform_auto_response_state_guard (0484): the one row is never inserted again or deleted (55000 auto_response_kept); except as platform_auto_response_set''s own statement, all_off never goes from true to false (55000 auto_response_rearm_refused) and the caps and all_off_released_at never change (55000 auto_response_state_changed_wrongly); a direct press of all_off is taken and recorded as a change via database.';
comment on function public._platform_auto_response_kinds_guard() is
  'platform_auto_response_kinds_guard (0484): a kind is never inserted or deleted (55000 auto_response_kept); except as platform_auto_response_set''s own statement, a mode of on is refused (55000 auto_response_on_refused), a trip is never cleared or changed but by lowering the mode to off (55000 auto_response_resume_refused), and nothing changes but a trip added, runaway_at moved forward (never past now) or the mode lowered to off (55000 auto_response_kind_changed_wrongly), which clears the on''s signature, epoch, change id and review, the record-only time and the trip, and is recorded as a change via database.';
comment on function public._platform_auto_responses_guard() is
  'platform_auto_responses_guard (0484): a decision is never changed but for target_source_hash cleared 24 hours after expires_at, and never deleted until 400 days after decided_at for an action or 90 days for any other decision (55000 auto_response_record_append_only).';
comment on function public._platform_auto_response_followups_guard() is
  'platform_auto_response_followups_guard (0484): a follow-up is never changed, and deleted only with its decision (55000 auto_response_record_append_only).';
comment on function public._platform_auto_response_changes_guard() is
  'platform_auto_response_changes_guard (0484): a change row is never changed or deleted (55000 auto_response_record_append_only).';
comment on function public._platform_auto_response_overflow_guard() is
  'platform_auto_response_overflow_guard (0484): an overflow count keeps its kind and hour and never goes down, and is deleted only 90 days after its hour (55000 auto_response_overflow_changed_wrongly).';
comment on function public._platform_auto_response_refuse_truncate() is
  'Refuses TRUNCATE of automatic response''s state, kinds, record, follow-ups, overflow and changes (0484): 55000 auto_response_truncate_refused.';

-- ── 8. The decision ──────────────────────────────────────────────────────────
-- The ask (p_ask, an object): kind; signal_reason (one of the kind's fixed
-- words); signal_ref; the target fields the kind takes (target_user_id,
-- target_session_id, target_org_id, target_object_id; for a source
-- target_source_hash and family); params (a source's step only);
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
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  -- THE EIGHT KINDS: the action each records, the target it takes, its
  -- longest life in seconds (a maximum the console can shorten, never
  -- raise), its pool and the fixed words that fire it. Written here and
  -- nowhere else in a function; the record's checks hold the same facts, and
  -- this file's test holds them equal.
  c_kinds constant jsonb := '{
    "end_unexplained_session":   {"action": "end_session",        "target": "session",       "max_life": 0,       "pool": "people",   "reasons": ["passkey_unexplained_sign_in"]},
    "slow_public_source":        {"action": "slow_public_source", "target": "source",        "max_life": 900,     "pool": "source",   "reasons": ["public_order_paused", "public_return_paused", "public_catalog_paused", "share_link_paused", "unsubscribe_paused", "support_paused", "isbn_lookup_paused"]},
    "prove_again_new_place":     {"action": "prove_again",        "target": "session",       "max_life": 86400,   "pool": "people",   "reasons": ["sign_in_new_device", "sign_in_new_country"]},
    "prove_again_export_burst":  {"action": "prove_again",        "target": "account",       "max_life": 3600,    "pool": "people",   "reasons": ["security.export_rate_limited"]},
    "keep_restore_point":        {"action": "keep_restore_point", "target": "restore_point", "max_life": 2592000, "pool": "preserve", "reasons": ["mass_mutation"]},
    "pause_auto_delete":         {"action": "pause_auto_delete",  "target": "organization",  "max_life": 604800,  "pool": "preserve", "reasons": ["mass_mutation"]},
    "hold_invites_after_not_me": {"action": "hold_invites",       "target": "invite_set",    "max_life": 604800,  "pool": "own",      "reasons": ["sign_in_not_me"]},
    "require_code_after_not_me": {"action": "require_code_7d",    "target": "account",       "max_life": 604800,  "pool": "own",      "reasons": ["sign_in_not_me"]}
  }';
  -- The kinds of each pool with a pool cap, and the kinds one organization's
  -- people cap counts: prove_again_new_place and prove_again_export_burst
  -- only. The two kinds that follow the member's own "this was not me"
  -- (hold_invites_after_not_me, require_code_after_not_me: the own pool) are
  -- in no pool: no other kind's count is ever held against them, and
  -- nothing trips them (the integrator's decisions on the review's M6 and
  -- round 2's R2-M1).
  c_source_kinds constant text[] := array['slow_public_source'];
  c_people_kinds constant text[] := array['end_unexplained_session', 'prove_again_new_place', 'prove_again_export_burst'];
  c_org_kinds    constant text[] := array['prove_again_new_place', 'prove_again_export_burst'];
  -- The public form families a source may be slowed on: the security events
  -- record's bot families but the public API, webhooks, password reset and
  -- the sign-in alert (the platform admin's own way back in: the
  -- integrator's decision on the review's S4).
  c_families     constant text[] := array['public_order', 'public_return', 'public_catalog', 'share_link', 'unsubscribe',
                                          'support', 'isbn_lookup'];
  c_ask_keys     constant text[] := array['kind', 'signal_reason', 'signal_ref', 'target_user_id', 'target_session_id',
                                          'target_org_id', 'target_object_id', 'target_source_hash', 'family', 'params',
                                          'life_seconds'];
  c_web_keys     constant text[] := array['armed', 'signature_ok', 'admin_clear', 'skip', 'admin_networks'];
  -- The most allowlist addresses read, and admin network hashes taken.
  c_max_emails   constant integer  := 20;
  c_max_networks constant integer  := 50;
  c_hour         constant interval := '1 hour';
  c_day          constant interval := '24 hours';
  -- How fresh a kind's runaway_at is kept (one write at most in this time).
  c_runaway_note constant interval := '5 minutes';
  -- An own-report kind's runaway flag: from this many of its actions in an
  -- hour across every organization its runaway_at is set. It refuses
  -- nothing: accounts elsewhere never stop a member's own report (round
  -- 3's R3-D1).
  c_own_flag     constant bigint   := 200;
  -- And its hard ceiling: from this many in an hour across every
  -- organization no decision of the kind acts (cap_runaway) until the hour
  -- has passed. With 50 an hour per organization and one a day per account
  -- it takes twenty organizations at full tilt at once: a runaway fault,
  -- not a crowd of outsiders.
  c_own_ceiling  constant bigint   := 1000;
  c_uuid         constant text     := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_now      timestamptz := pg_catalog.now();
  v_answer   jsonb := pg_catalog.jsonb_build_object('refused', null, 'response_id', null, 'outcome', null, 'why_not', null,
                                                    'expires_at', null, 'took_slot', false, 'tripped', null,
                                                    'written', false, 'overflow', false, 'mode', null, 'shadow', null,
                                                    'runaway', false);
  v_kind     text;
  v_k        jsonb;
  v_target   text;
  v_pool     text;
  v_preserve boolean;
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
  v_mode     text;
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
  v_real     boolean;
  v_trip     text;
  v_runaway  boolean := false;
  v_slot     boolean := false;
  v_count    bigint;
  v_hour     timestamptz;
  v_since    timestamptz;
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
  v_kind     := p_ask ->> 'kind';
  v_k        := c_kinds -> v_kind;
  v_target   := v_k ->> 'target';
  v_pool     := v_k ->> 'pool';
  v_preserve := v_pool = 'preserve';

  -- The signal: one of the kind's fixed words, and a row id or
  -- reason|minute (a whole UTC minute, read back and written again, never
  -- ahead of now; its reason the signal's).
  if pg_catalog.jsonb_typeof(p_ask -> 'signal_reason') is distinct from 'string'
     or pg_catalog.jsonb_typeof(p_ask -> 'signal_ref') is distinct from 'string' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_signal');
  end if;
  v_reason := p_ask ->> 'signal_reason';
  v_ref    := p_ask ->> 'signal_ref';
  if not ((v_k -> 'reasons') ? v_reason) then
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

  -- The params: a source's step of its chain, {step 1, 2 or 3; minutes 5,
  -- 10 or 15}; every other kind none (no word or number of the caller's
  -- choosing is stored).
  v_params := coalesce(p_ask -> 'params', '{}'::jsonb);
  if pg_catalog.jsonb_typeof(v_params) = 'null' then
    v_params := '{}'::jsonb;
  end if;
  if pg_catalog.jsonb_typeof(v_params) <> 'object' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_params');
  end if;
  if v_kind = 'slow_public_source' then
    if v_params not in ('{"step": 1, "minutes": 5}'::jsonb, '{"step": 2, "minutes": 10}'::jsonb,
                        '{"step": 3, "minutes": 15}'::jsonb) then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_params');
    end if;
  elsif v_params <> '{}'::jsonb then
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

  -- A kind that is off answers at once, takes no lock and writes nothing:
  -- a flood of signals for a kind that is off never queues behind the
  -- decisions (the integrator's decision on the review's M2).
  select k.mode into v_mode from public.platform_auto_response_kinds k where k.kind = v_kind;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_kind');
  end if;
  if v_mode is distinct from 'record_only' and v_mode is distinct from 'on' then
    return v_answer || pg_catalog.jsonb_build_object('mode', v_mode, 'outcome', 'skipped', 'why_not', 'kind_off');
  end if;

  -- ── One decision at a time (only the decisions and the setter's unsafe
  -- directions take this lock), so a duplicate, every cap and the flood
  -- ceiling are counted exactly and two decisions never both take the last
  -- slot. Its own key. A call that waits 2 s for its turn ends with 55P03
  -- (the function's lock_timeout).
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
  -- Read again under the lock: lowered to off in the meantime, still nothing.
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
  -- A preservation targets an organization and only preserves: it does not
  -- depend on the exemption (the integrator's decision on the review's M4).
  -- For every other kind the allowlist must be one to 20 addresses, each of
  -- an address's shape; a session must still exist and be the account the
  -- web named; the account's sign-in email (any account: confirmed or not,
  -- disabled or not) must not be on the list; a source's hash must not be
  -- one of the admin's networks, and for its day the networks must be known
  -- (a noted row of that day, or the web's own list). Any read that fails,
  -- and any list that is empty or cannot be read, is cannot_tell.
  v_admin := 'clear';
  if not v_preserve then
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
      -- A "not me" kind's hour is counted by its organization, so the
      -- organization the web names must be one the account belongs to now
      -- (an accepted membership that is not an act-as seat), or none; any
      -- other is skipped (org_mismatch) and counted nowhere. A plain read,
      -- made only for these kinds with an organization named: no row lock,
      -- and only a table lock no API role can take makes it wait (2 s, then
      -- cannot_tell below).
      if v_admin = 'clear' and v_pool = 'own' and v_org is not null then
        if not exists (select 1 from public.organization_members m
                        where m.organization_id = v_org and m.user_id = v_user
                          and m.accepted_at is not null and m.impersonation_expires_at is null) then
          v_admin := 'org_mismatch';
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
  end if;

  -- ── What the decision is. Skipped: the admin, cannot tell (the web's half
  -- of the exemption too, but for a preservation), a target the web found
  -- not eligible, a source whose day has ended, a duplicate, a target or
  -- organization past its cap. Would have: a tripped kind, a cap of the
  -- kind or of its pool full (with the kind acting, for the sources and the
  -- people that trips it, or the pool's kinds that are on), a runaway
  -- bound met (a preservation kind's or an own-report kind's ceiling: this
  -- decision only), an own-report kind's organization not the account's,
  -- all-off pressed, record only, not armed, the signature. Acted: none of
  -- these.
  if v_admin <> 'clear' then
    v_outcome := 'skipped';
    v_why := v_admin;
  elsif not v_clear and not v_preserve then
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

  -- What would keep it from acting, the caps aside. With none the decision
  -- is real: it dedupes against actions in force and is counted against the
  -- live caps (acted decisions only), and a full cap trips. With one it is a
  -- shadow: it is counted against the shadow tally (acted and would-have
  -- decisions together) and never trips, dedupes or blocks anything real
  -- (the integrator's decision on the review's M3).
  v_gate := case when v_state.all_off then 'all_off'
                 when v_kr.mode = 'record_only' then 'record_only'
                 when not v_armed then 'not_armed'
                 when not v_sig_ok or coalesce(v_kr.mode_signature, '') !~ '^[0-9a-f]{64}$'
                      or v_kr.mode_epoch is distinct from public._platform_auto_response_cluster_epoch() then 'signature_invalid'
            end;
  v_real := v_gate is null;
  v_answer := v_answer || pg_catalog.jsonb_build_object('shadow', not v_real);
  -- The per-target and organization caps count from the last release of
  -- all-off: what it ended is not held against a new decision.
  v_since := greatest(v_now - c_day, coalesce(v_state.all_off_released_at, '-infinity'::timestamptz));

  -- The same kind and target already in force (a shadow: already in the
  -- shadow tally and not lapsed).
  if v_outcome is null
     and exists (select 1 from public.platform_auto_responses r
                  where r.kind = v_kind and r.expires_at > v_now
                    and case v_target
                          when 'session' then r.target_session_id = v_session
                          when 'source' then r.family = v_family and r.target_source_hash = v_hash
                          when 'organization' then r.target_org_id = v_org
                          when 'restore_point' then r.target_org_id = v_org and r.target_object_id = v_object
                          else r.target_user_id = v_user end
                    and case when v_real then r.outcome = 'acted' and public._platform_auto_response_live(r.id)
                             else r.took_slot and r.decided_at > coalesce(v_state.all_off_released_at, '-infinity'::timestamptz)
                                  and not exists (select 1 from public.platform_auto_response_followups f
                                                   where f.response_id = r.id and f.step = 'undone') end) then
    v_outcome := 'skipped';
    v_why := 'duplicate';
  end if;

  if v_outcome is null and v_kr.tripped_at is not null then
    v_outcome := 'would_have';
    v_why := 'kind_tripped';
  end if;

  -- Per target, 24 hours: this kind on the same target (an account for a
  -- session, an account or its invites; an organization; a source on a
  -- family). Per kind only: no other kind's count is held against it.
  if v_outcome is null then
    select pg_catalog.count(*) into v_count
      from public.platform_auto_responses r
     where r.kind = v_kind and r.decided_at > v_since
       and case when v_real then r.outcome = 'acted' else r.took_slot end
       and case v_target
             when 'source' then r.family = v_family and r.target_source_hash = v_hash
             when 'organization' then r.target_org_id = v_org
             when 'restore_point' then r.target_org_id = v_org
             else r.target_user_id = v_user end;
    if v_count >= (v_kr.caps ->> 'per_target_day')::bigint then
      v_outcome := 'skipped';
      v_why := 'cap_target';
    end if;
  end if;

  -- One organization's prove-again actions on people, 24 hours.
  if v_outcome is null and v_kind = any (c_org_kinds) and v_org is not null
     and (select pg_catalog.count(*) from public.platform_auto_responses r
           where r.decided_at > v_since and r.target_org_id = v_org and r.kind = any (c_org_kinds)
             and case when v_real then r.outcome = 'acted' else r.took_slot end)
         >= (v_state.caps ->> 'org_people_per_day')::bigint then
    v_outcome := 'skipped';
    v_why := 'cap_org';
  end if;

  if v_outcome is null then
    v_hour := pg_catalog.date_trunc('hour', v_now);
    -- The kind's hour; a preservation's and an own-report kind's in this
    -- organization only (no organization is a bucket of its own), so
    -- nothing done in another organization uses it up (the integrator's
    -- decisions on round 2's R2-M2 and round 3's R3-D1). Live: its actions
    -- in the last hour. Shadow: its slots in the last hour and, but for
    -- those two (the counts are not kept by organization), in its overflow
    -- counts of this clock hour and the one before.
    if v_real then
      select pg_catalog.count(*) into v_count
        from public.platform_auto_responses r
       where r.kind = v_kind and r.outcome = 'acted' and r.decided_at > v_now - c_hour
         and (v_pool not in ('preserve', 'own') or r.target_org_id is not distinct from v_org);
    else
      select (select pg_catalog.count(*) from public.platform_auto_responses r
               where r.kind = v_kind and r.took_slot and r.decided_at > v_now - c_hour
                 and (v_pool not in ('preserve', 'own') or r.target_org_id is not distinct from v_org))
             + case when v_pool in ('preserve', 'own') then 0
                    else coalesce((select pg_catalog.sum(o.slots) from public.platform_auto_response_overflow o
                                    where o.kind = v_kind and o.hour >= v_hour - c_hour), 0) end
        into v_count;
    end if;
    if v_count >= (v_kr.caps ->> 'per_hour')::bigint then
      v_outcome := 'would_have';
      if v_real then
        v_why := 'cap_kind_hour';
        -- An own-report kind or a preservation is never tripped: its
        -- organization's full hour only stops this one.
        if v_pool in ('source', 'people') then
          v_trip := 'kind';
        end if;
      else
        v_why := 'shadow_cap_kind_hour';
      end if;
    elsif v_pool in ('source', 'people') then
      -- The pool's hour: the sources' or the people's.
      if v_real then
        select pg_catalog.count(*) into v_count
          from public.platform_auto_responses r
         where r.outcome = 'acted' and r.decided_at > v_now - c_hour
           and r.kind = any (case when v_pool = 'source' then c_source_kinds else c_people_kinds end);
      else
        select (select pg_catalog.count(*) from public.platform_auto_responses r
                 where r.took_slot and r.decided_at > v_now - c_hour
                   and r.kind = any (case when v_pool = 'source' then c_source_kinds else c_people_kinds end))
               + coalesce((select pg_catalog.sum(o.slots) from public.platform_auto_response_overflow o
                            where o.hour >= v_hour - c_hour
                              and o.kind = any (case when v_pool = 'source' then c_source_kinds else c_people_kinds end)), 0)
          into v_count;
      end if;
      if v_count >= (v_state.caps ->> case when v_pool = 'source' then 'source_per_hour' else 'people_per_hour' end)::bigint then
        v_outcome := 'would_have';
        if v_real then
          v_why := 'cap_pool';
          v_trip := 'pool';
        else
          v_why := 'shadow_cap_pool';
        end if;
      end if;
    else
      -- A preservation kind's runaway bound, or an own-report kind's hard
      -- ceiling: its actions in every organization in the last hour
      -- (shadow: its slots and overflow counts). Past it no new decision of
      -- the kind acts this hour and runaway_at tells the console; nothing in
      -- force is touched, nothing trips. An own-report kind's flag (200)
      -- marks a decision that still acts.
      if v_real then
        select pg_catalog.count(*) into v_count
          from public.platform_auto_responses r
         where r.kind = v_kind and r.outcome = 'acted' and r.decided_at > v_now - c_hour;
      else
        select (select pg_catalog.count(*) from public.platform_auto_responses r
                 where r.kind = v_kind and r.took_slot and r.decided_at > v_now - c_hour)
               + coalesce((select pg_catalog.sum(o.slots) from public.platform_auto_response_overflow o
                            where o.kind = v_kind and o.hour >= v_hour - c_hour), 0)
          into v_count;
      end if;
      if v_count >= (case when v_preserve then (v_state.caps ->> 'preserve_runaway_per_hour')::bigint
                          else c_own_ceiling end) then
        v_outcome := 'would_have';
        v_why := case when v_real then 'cap_runaway' else 'shadow_cap_runaway' end;
        v_runaway := v_real;
      elsif v_real and not v_preserve and v_count >= c_own_flag then
        v_runaway := true;
      end if;
    end if;
    if v_outcome is null then
      if v_real then
        v_outcome := 'acted';
        v_why := null;
      else
        v_outcome := 'would_have';
        v_why := v_gate;
      end if;
      v_slot := true;
    end if;
  end if;

  -- A live cap that would have been passed trips the kind (a pool's: the
  -- pool's kinds that are on): every later decision of it is would_have
  -- (kind_tripped) until the console's resume. Only a kind that is on, of
  -- the sources or the people. This writes the trip only: never a mode,
  -- never all_off.
  if v_trip is not null then
    update public.platform_auto_response_kinds as k set tripped_at = v_now, tripped_cap = case when v_trip = 'kind' then 'cap_kind_hour' else 'cap_pool' end where k.tripped_at is null and k.mode = 'on' and (k.kind = v_kind or (v_trip = 'pool' and k.kind = any (case when v_pool = 'source' then c_source_kinds else c_people_kinds end)));
  end if;
  -- A runaway bound or flag met by a real decision (at a bound it did not
  -- act; at an own-report kind's flag it did): the kind's flag for the
  -- console (at most one write in 5 minutes). It writes
  -- runaway_at only: never a trip, a mode or all_off.
  if v_runaway then
    update public.platform_auto_response_kinds as k set runaway_at = v_now where k.kind = v_kind and (k.runaway_at is null or k.runaway_at < v_now - c_runaway_note);
  end if;

  -- The flood ceiling: past the kind's rows_per_hour rows of this clock
  -- hour, a decision that did not act is a count (its shadow slot still
  -- counted); one that acted is always a row.
  if v_outcome <> 'acted' then
    select pg_catalog.count(*) into v_count
      from public.platform_auto_responses r
     where r.kind = v_kind and r.decided_at >= pg_catalog.date_trunc('hour', v_now);
    if v_count >= (v_kr.caps ->> 'rows_per_hour')::bigint then
      insert into public.platform_auto_response_overflow as o (kind, hour, decisions, slots, why_not_counts)
      values (v_kind, pg_catalog.date_trunc('hour', v_now), 1, case when v_slot then 1 else 0 end,
              pg_catalog.jsonb_build_object(v_why, 1))
      on conflict (kind, hour) do update
         set decisions = o.decisions + 1,
             slots = o.slots + excluded.slots,
             why_not_counts = o.why_not_counts
                              || pg_catalog.jsonb_build_object(v_why, coalesce((o.why_not_counts ->> v_why)::bigint, 0) + 1);
      return v_answer || pg_catalog.jsonb_build_object('outcome', v_outcome, 'why_not', v_why, 'expires_at', v_expires,
                                                       'took_slot', v_slot, 'tripped', v_trip, 'runaway', v_runaway,
                                                       'overflow', true);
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
                                                   'runaway', v_runaway, 'written', true);
end;
$$;

-- Supabase's default privileges grant EXECUTE on a new public function to
-- anon, authenticated and service_role, and Postgres grants it to PUBLIC.
revoke all on function public.platform_auto_response_decide(jsonb, text[], jsonb) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_decide(jsonb, text[], jsonb) to service_role;

comment on function public.platform_auto_response_decide(jsonb, text[], jsonb) is
  'The one door an automatic response decision goes through (0484). p_ask {kind, signal_reason (one of the kind''s fixed words), signal_ref, the kind''s target fields (target_user_id, target_session_id, target_org_id, target_object_id; a source''s target_source_hash and family), params (a source''s {step, minutes}; any other kind {}), life_seconds}; p_admin_emails, the platform admin allowlist; p_web {armed, signature_ok, admin_clear, skip?, admin_networks?}. A kind that is off answers at once (skipped, kind_off), takes no lock and writes nothing. Otherwise under its own advisory lock (4840001; a wait of 2 s ends with 55P03): the admin checks for every kind but a preservation (the web''s admin_clear false, any read that fails and any empty list: skipped, cannot_tell), for the two own-report kinds that the organization named is null or one the target account belongs to now (an accepted membership that is not an act-as seat; else skipped, org_mismatch), a duplicate, the caps (per target and kind, per organization for the two prove-again kinds, the kind''s hour (a preservation''s and an own-report kind''s in its organization only), the pool''s hour for the sources and the people, and the runaway bound of a preservation kind, or the hard ceiling of an own-report kind (1,000 an hour), across organizations), then the row, or past the kind''s flood ceiling the count. A decision that would act is judged against actions only (in force for the duplicate, acted for the caps); a full cap of a source or people kind trips it (a pool''s: the pool''s kinds that are on), while the two own-report kinds and the preservations are never tripped: a full organization hour only stops that decision (cap_kind_hour), a preservation kind''s runaway bound or an own-report kind''s ceiling across organizations stops new ones for the hour (cap_runaway), and an own-report kind''s flag (200 actions an hour across organizations) stops nothing; a bound or the flag met sets the kind''s runaway_at. One that would not act anyway (record_only, all_off, not_armed, signature_invalid) is judged against the shadow tally (acted and would-have together: shadow_cap_kind_hour, shadow_cap_pool, shadow_cap_runaway) and never trips or flags anything. Answers {refused, response_id, outcome, why_not, expires_at, took_slot, tripped (kind or pool), runaway (this decision met a runaway bound), written, overflow, mode, shadow}; refused (nothing written): not_an_ask, not_a_kind, not_a_signal, not_a_target, not_params, not_a_life, not_web, no_state, no_kind. outcome acted only when the web said armed and signature_ok, the kind is on with a signature of its shape set under the database''s current epoch, all_off is not pressed, the kind is not tripped, every cap has room and the admin checks are clear. It writes the record, an overflow count, a trip and a kind''s runaway_at, never all_off or a mode. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 9. A follow-up of an action ──────────────────────────────────────────────
-- Takes no lock of the decisions: it locks the one decision's row (FOR NO
-- KEY UPDATE: no trigger fires for it), so its follow-ups are counted one
-- at a time and the once-per-step index holds applied to one. An undo
-- locks the same row FOR SHARE, which conflicts: an undo committed while
-- this waited is seen by the next statement, so applied is refused after
-- it (round 2's R2-S3).
create function public.platform_auto_response_followup(
  p_response_id uuid,
  p_step        text,
  p_detail      jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  -- The most apply_failed follow-ups one decision keeps (the review's S3);
  -- how long after its decision a single act may still be applied.
  c_most_failures constant integer  := 10;
  c_single_act    constant interval := '1 hour';
  c_words         constant text[]   := array['timeout', 'not_found', 'gone', 'refused', 'unavailable', 'conflict', 'error'];
  v_now    timestamptz := pg_catalog.now();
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
  -- The detail: counts, booleans and the fixed failure words, as the table
  -- holds them.
  v_detail := coalesce(p_detail, '{}'::jsonb);
  if pg_catalog.jsonb_typeof(v_detail) <> 'object' or pg_catalog.octet_length(v_detail::text) > 300
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(v_detail)) > 8
     or exists (select 1 from pg_catalog.jsonb_each(v_detail) e
                 where e.key !~ '^[a-z][a-z_]{0,31}$'
                    or not ((pg_catalog.jsonb_typeof(e.value) = 'number' and (e.value #>> '{}') ~ '^[0-9]{1,6}$'
                             and (e.value #>> '{}')::integer <= 100000)
                            or (pg_catalog.jsonb_typeof(e.value) = 'string' and (e.value #>> '{}') = any (c_words))
                            or pg_catalog.jsonb_typeof(e.value) = 'boolean')) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_detail');
  end if;

  select r.* into v_row from public.platform_auto_responses r where r.id = p_response_id for no key update;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_response');
  end if;
  if v_row.outcome <> 'acted' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_acted');
  end if;
  if p_step = 'applied' then
    -- An action undone or ended is never applied afterwards (the review's
    -- S12); a single act within an hour of its decision.
    if exists (select 1 from public.platform_auto_response_followups f
                where f.response_id = v_row.id and f.step = 'undone') then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'already_undone');
    end if;
    if (v_row.expires_at > v_row.decided_at and v_row.expires_at <= v_now)
       or (v_row.expires_at = v_row.decided_at and v_row.decided_at <= v_now - c_single_act) then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'expired');
    end if;
    if exists (select 1 from public.platform_auto_response_followups f
                where f.response_id = v_row.id and f.step = 'applied') then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'already_applied');
    end if;
  else
    if exists (select 1 from public.platform_auto_response_followups f
                where f.response_id = v_row.id and f.step = 'applied') then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'already_applied');
    end if;
    if (select pg_catalog.count(*) from public.platform_auto_response_followups f
         where f.response_id = v_row.id and f.step = 'apply_failed') >= c_most_failures then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'too_many_failures');
    end if;
  end if;

  insert into public.platform_auto_response_followups (response_id, at, step, detail)
  values (v_row.id, v_now, p_step, v_detail);

  return v_answer || pg_catalog.jsonb_build_object('recorded', true);
end;
$$;

revoke all on function public.platform_auto_response_followup(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_followup(uuid, text, jsonb) to service_role;

comment on function public.platform_auto_response_followup(uuid, text, jsonb) is
  'Records what the enforcement of an acted automatic response decision did (0484): p_step applied (at most once; refused for a decision undone or expired, and for a single act more than an hour after its decision) or apply_failed (at most 10 a decision, never after applied), p_detail an object of at most 8 keys of letters and underscores with booleans, whole numbers up to 100,000 or the words timeout, not_found, gone, refused, unavailable, conflict, error. Takes no lock of the decisions; it locks the decision''s row (a wait of 2 s ends with 55P03). Answers {recorded, refused, step}; refused not_a_response, not_a_step, not_detail, not_acted, already_undone, expired, already_applied or too_many_failures. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 10. The undo ─────────────────────────────────────────────────────────────
-- Never waits on a decision (the integrator's decision on the review's M2):
-- it takes no lock of the decisions. An undone follow-up only reduces what
-- is in force; the once-per-step index makes a second undo of the same
-- decision a no-op (on conflict do nothing). It locks the decision's row
-- FOR SHARE, which a follow-up's FOR NO KEY UPDATE waits for and the other
-- way round, so an applied is never recorded after an undo it did not see
-- (round 2's R2-S3). Only this file's functions lock these rows (a
-- follow-up, the sweep clearing a hash, the purge), each for one short
-- call; nothing an outsider sends can hold one.
create function public.platform_auto_response_undo(
  p_actor_user_id uuid,
  p_response_id   uuid,
  p_step_up_at    timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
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
     limit c_most
       for share of r
    on conflict (response_id, step) where step <> 'apply_failed' do nothing;
    get diagnostics v_n = row_count;
    return v_answer || pg_catalog.jsonb_build_object('undone', v_n);
  end if;

  select r.* into v_row from public.platform_auto_responses r where r.id = p_response_id for share;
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
  values (v_row.id, v_now, 'undone', p_actor_user_id, pg_catalog.jsonb_build_object('was_in_force', v_live))
  on conflict (response_id, step) where step <> 'apply_failed' do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'already_undone');
  end if;

  return v_answer || pg_catalog.jsonb_build_object('undone', 1, 'was_in_force', v_live);
end;
$$;

revoke all on function public.platform_auto_response_undo(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_undo(uuid, uuid, timestamptz) to service_role;

comment on function public.platform_auto_response_undo(uuid, uuid, timestamptz) is
  'Undoes an acted automatic response decision for the platform console (0484): writes its undone follow-up with the actor, so every in-force read is false from the next use. A restriction needs no step-up; a preservation (keep_restore_point, pause_auto_delete) needs p_step_up_at no older than 15 minutes. p_response_id null: every acted decision not undone and not expired (at most 5,000), always with a fresh step-up. Takes no lock of the decisions and never waits on one; it locks the decision row FOR SHARE (a concurrent follow-up waits for it, and it for the follow-up, at most 2 s: 55P03), so an applied is never recorded after an undo it did not see. Answers {undone (a count), refused, response_id, kind, preservation, was_in_force}; refused no_actor, unknown_actor, step_up_stale, not_a_response, not_acted or already_undone. An undo of end_unexplained_session restores nothing (the session stays ended); it marks the decision a false positive. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 11. The in-force read ────────────────────────────────────────────────────
-- p_target, by kind: slow_public_source {family, source_hash};
-- prove_again_new_place and end_unexplained_session {session_id};
-- prove_again_export_burst, hold_invites_after_not_me and
-- require_code_after_not_me {user_id}; keep_restore_point {organization_id}
-- or {organization_id, object_id}; pause_auto_delete {organization_id}.
-- p_admin_emails: the platform admin allowlist as the web read it, at every
-- read (the integrator's decision on the review's S5). A restriction is
-- never in force on the admin, nor when the read cannot tell; a
-- preservation does not depend on it.
create function public.platform_auto_response_in_force(p_kind text, p_target jsonb, p_admin_emails text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  c_preserve   constant text[]  := array['keep_restore_point', 'pause_auto_delete'];
  c_kinds      constant text[]  := array['end_unexplained_session', 'slow_public_source', 'prove_again_new_place',
                                         'prove_again_export_burst', 'keep_restore_point', 'pause_auto_delete',
                                         'hold_invites_after_not_me', 'require_code_after_not_me'];
  c_rows       constant integer := 50;
  c_max_emails constant integer := 20;
  c_uuid       constant text    := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_now      timestamptz := pg_catalog.now();
  v_answer   jsonb := pg_catalog.jsonb_build_object('refused', null, 'in_force', false, 'why_not', null, 'kind', null,
                                                    'preservation', null, 'rows', pg_catalog.jsonb_build_array(),
                                                    'kind_mode_change_id', null, 'kind_mode_signature', null,
                                                    'kind_signed_payload', null);
  v_preserve boolean;
  v_epoch    text;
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
  v_emails   text[];
  v_ids      uuid[];
  v_admin    text;
  v_rows     jsonb;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  if p_kind is null or p_kind <> all (c_kinds) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_kind');
  end if;
  v_preserve := p_kind = any (c_preserve);
  v_answer := v_answer || pg_catalog.jsonb_build_object('kind', p_kind, 'preservation', v_preserve);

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
  -- A restriction: its kind on, all-off not pressed, and a readable
  -- allowlist (the admin is checked on the rows below). A preservation:
  -- none of it.
  if not v_preserve then
    if v_kr.mode is distinct from 'on' or coalesce(v_kr.mode_signature, '') !~ '^[0-9a-f]{64}$' then
      return v_answer || pg_catalog.jsonb_build_object('why_not', 'kind_not_on');
    end if;
    -- An on set under another epoch (a restore, a failover) is not on.
    v_epoch := public._platform_auto_response_cluster_epoch();
    if v_epoch is null or v_kr.mode_epoch is distinct from v_epoch then
      return v_answer || pg_catalog.jsonb_build_object('why_not', 'epoch_changed');
    end if;
    -- What the web checks at this read: the on's signature over this text.
    v_answer := v_answer || pg_catalog.jsonb_build_object(
      'kind_mode_change_id', v_kr.mode_change_id,
      'kind_mode_signature', v_kr.mode_signature,
      'kind_signed_payload', 'auto-response/mode/v2|' || v_kr.kind || '|on|'
                             || pg_catalog.to_char(v_kr.mode_changed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                             || '|' || v_kr.mode_changed_by::text || '|' || v_kr.mode_change_id::text || '|' || v_epoch);
    if v_state.all_off then
      return v_answer || pg_catalog.jsonb_build_object('why_not', 'all_off');
    end if;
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
    exception when others then
      v_admin := 'cannot_tell';
    end;
    if v_admin is not null then
      return v_answer || pg_catalog.jsonb_build_object('why_not', v_admin);
    end if;
  end if;

  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'response_id', x.id, 'decided_at', x.decided_at, 'expires_at', x.expires_at,
           'object_id', x.target_object_id, 'params', x.params)
           order by x.decided_at desc, x.id),
         pg_catalog.array_agg(distinct x.target_user_id) filter (where x.target_user_id is not null)
    into v_rows, v_ids
    from (select r.id, r.decided_at, r.expires_at, r.target_object_id, r.params, r.target_user_id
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

  -- A restriction on the admin is never in force: an account on the list
  -- (any of the rows' accounts), a source the admin was noted on (any day).
  -- An account that cannot be read, or a read that fails: cannot_tell.
  if not v_preserve then
    begin
      if p_kind = 'slow_public_source' then
        if exists (select 1 from public.platform_admin_networks n where n.source_hash = v_hash) then
          v_admin := 'admin_target';
        end if;
      else
        if exists (select 1 from pg_catalog.unnest(v_ids) i(id)
                    where not exists (select 1 from auth.users u where u.id = i.id)) then
          v_admin := 'cannot_tell';
        elsif exists (select 1 from auth.users u
                       where u.id = any (v_ids) and u.email is not null
                         and pg_catalog.lower(pg_catalog.btrim(u.email)) = any (v_emails)) then
          v_admin := 'admin_target';
        end if;
      end if;
    exception when others then
      v_admin := 'cannot_tell';
    end;
    if v_admin is not null then
      return v_answer || pg_catalog.jsonb_build_object('why_not', v_admin);
    end if;
  end if;

  return v_answer || pg_catalog.jsonb_build_object('in_force', true, 'rows', v_rows);
end;
$$;

revoke all on function public.platform_auto_response_in_force(text, jsonb, text[]) from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_in_force(text, jsonb, text[]) to service_role;

comment on function public.platform_auto_response_in_force(text, jsonb, text[]) is
  'The read every enforcement of automatic response makes at the moment of use (0484). p_kind and p_target (slow_public_source {family, source_hash}; prove_again_new_place and end_unexplained_session {session_id}; prove_again_export_burst, hold_invites_after_not_me and require_code_after_not_me {user_id}; keep_restore_point {organization_id} or {organization_id, object_id}; pause_auto_delete {organization_id}); p_admin_emails, the platform admin allowlist, passed at every read. A preservation (keep_restore_point, pause_auto_delete) is in force while acted, not undone and not expired, whatever its kind''s mode, all_off, the list or the signature: the web must not check the host setting or the signature for it (kind_mode_change_id is null). A restriction also needs its kind on with a signature of its shape, the on set under the database''s current epoch, all_off not pressed, to have been decided under the kind''s current on and after the last release of all_off, a readable list, and a target that is not the admin (an account on the list; a source the admin was noted on): the web checks the host setting and kind_mode_signature over kind_signed_payload at every read, and takes it as not in force unless both pass. A single act never is. Answers {refused, in_force, why_not (single_act, no_state, no_kind, kind_not_on, epoch_changed, all_off, cannot_tell, admin_target, none), kind, preservation, rows [{response_id, decided_at, expires_at, object_id, params}] (at most 50, newest first), kind_mode_change_id, kind_mode_signature, kind_signed_payload (auto-response/mode/v2|kind|on|changed_at|actor|change_id|epoch; null for a preservation)}; refused not_a_kind or not_a_target. Read-only; takes no advisory lock; a wait for a table lock ends after 2 s (55P03); the call has no time bound of its own (the web''s client timeout is the bound, and its answer then is not in force for a restriction, in force for a preservation already known). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 12. The kinds, for the decision module ───────────────────────────────────
create function public.platform_auto_response_kinds_read()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  c_kinds constant text[] := array['end_unexplained_session', 'slow_public_source', 'prove_again_new_place',
                                   'prove_again_export_burst', 'keep_restore_point', 'pause_auto_delete',
                                   'hold_invites_after_not_me', 'require_code_after_not_me'];
  v_now   timestamptz := pg_catalog.now();
  v_state public.platform_auto_response_state;
  v_epoch text;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  -- The database's epoch now: what an on is signed over and checked against.
  v_epoch := public._platform_auto_response_cluster_epoch();
  select s.* into v_state from public.platform_auto_response_state s where s.id;
  if not found then
    return pg_catalog.jsonb_build_object('refused', 'no_state', 'generated_at', v_now, 'cluster_epoch', v_epoch);
  end if;

  return pg_catalog.jsonb_build_object(
    'refused', null,
    'generated_at', v_now,
    'cluster_epoch', v_epoch,
    'state', pg_catalog.jsonb_build_object(
      'all_off', v_state.all_off, 'all_off_at', v_state.all_off_at, 'all_off_via', v_state.all_off_via,
      'all_off_released_at', v_state.all_off_released_at, 'caps', v_state.caps,
      'last_sweep_at', v_state.last_sweep_at),
    'kinds',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'kind', k.kind,
                         'mode', k.mode,
                         'mode_changed_at', k.mode_changed_at,
                         'mode_changed_by', k.mode_changed_by,
                         'mode_change_id', k.mode_change_id,
                         'mode_signature', k.mode_signature,
                         'mode_epoch', k.mode_epoch,
                         -- What the signature of an on covers, word for word,
                         -- with the epoch now (none when it cannot be read).
                         'signed_payload',
                           case when k.mode = 'on' and v_epoch is not null
                                then 'auto-response/mode/v2|' || k.kind || '|on|'
                                     || pg_catalog.to_char(k.mode_changed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                                     || '|' || k.mode_changed_by::text || '|' || k.mode_change_id::text
                                     || '|' || v_epoch end,
                         'review_ref', k.review_ref,
                         'record_only_since', k.record_only_since,
                         'tripped_at', k.tripped_at,
                         'tripped_cap', k.tripped_cap,
                         'runaway_at', k.runaway_at,
                         'caps', k.caps)
                       order by pg_catalog.array_position(c_kinds, k.kind))
                  from public.platform_auto_response_kinds k), pg_catalog.jsonb_build_array()));
end;
$$;

revoke all on function public.platform_auto_response_kinds_read() from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_kinds_read() to service_role;

comment on function public.platform_auto_response_kinds_read() is
  'The state and the eight kinds of automatic response, for the decision module (0484): {refused (null, or no_state), generated_at, cluster_epoch, state {all_off, all_off_at, all_off_via, all_off_released_at, caps, last_sweep_at}, kinds [{kind, mode, mode_changed_at, mode_changed_by, mode_change_id, mode_signature, mode_epoch, signed_payload, review_ref, record_only_since, tripped_at, tripped_cap, runaway_at, caps}]} in the design''s order. runaway_at: when a decision of the kind (an own-report kind or a preservation) last met its runaway bound, kept to within 5 minutes; the web alerts while it is less than an hour old. cluster_epoch is the database''s epoch now (system_identifier:timeline, which a restore or a point-in-time recovery changes; null when it cannot be read). signed_payload, for a kind that is on, is the text its signature covers: auto-response/mode/v2|kind|on|changed_at (UTC, milliseconds, YYYY-MM-DDTHH:MM:SS.mmmZ)|actor|change_id|cluster_epoch; null when the epoch cannot be read. The web signs a new on over the same text with cluster_epoch read here. The database stores the signature and does not check it; the web does, at every decision and every in-force read. Read-only; takes no advisory lock; a wait for a table lock ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 13. The setter ───────────────────────────────────────────────────────────
-- p_name: all_off (p_kind null; p_value true presses it, false releases it);
-- mode (p_kind; p_value off, record_only or on); resume (p_kind; p_value
-- null); a kind's cap (p_kind: per_hour, per_target_day, life_seconds,
-- rows_per_hour); a pool's cap (p_kind null: source_per_hour,
-- people_per_hour, org_people_per_day).
-- p_expected, when given, must equal the value now. p_step_up_at: when the
-- server read the console session's last code (its verified amr).
-- p_review_ref, p_signature, p_change_id and p_changed_at: an on only.
-- The safe directions (pressing all-off, lowering a mode, lowering a cap)
-- never wait on a decision: they take no advisory lock, only their row's
-- (the integrator's decision on the review's M2). The other directions
-- wait for the decisions' lock, so they never cross a decision. Lowering a
-- preservation is lock-free too, but needs a fresh step-up (R2-S2).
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
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  -- THE RANGES OF THE CAPS, [least, most]. Written here and nowhere else.
  -- A kind's life never passes its longest (the decide function's constant).
  c_kind_ranges constant jsonb := '{
    "end_unexplained_session":   {"per_hour": [0, 10],  "per_target_day": [0, 3], "life_seconds": [0, 0],           "rows_per_hour": [10, 1000]},
    "slow_public_source":        {"per_hour": [0, 200], "per_target_day": [0, 3], "life_seconds": [60, 900],        "rows_per_hour": [10, 1000]},
    "prove_again_new_place":     {"per_hour": [0, 200], "per_target_day": [0, 5], "life_seconds": [600, 86400],     "rows_per_hour": [10, 1000]},
    "prove_again_export_burst":  {"per_hour": [0, 50],  "per_target_day": [0, 5], "life_seconds": [300, 3600],      "rows_per_hour": [10, 1000]},
    "keep_restore_point":        {"per_hour": [0, 10],  "per_target_day": [0, 2], "life_seconds": [86400, 2592000], "rows_per_hour": [10, 1000]},
    "pause_auto_delete":         {"per_hour": [0, 10],  "per_target_day": [0, 2], "life_seconds": [86400, 604800],  "rows_per_hour": [10, 1000]},
    "hold_invites_after_not_me": {"per_hour": [0, 100], "per_target_day": [0, 2], "life_seconds": [3600, 604800],   "rows_per_hour": [10, 1000]},
    "require_code_after_not_me": {"per_hour": [0, 100], "per_target_day": [0, 2], "life_seconds": [3600, 604800],   "rows_per_hour": [10, 1000]}
  }';
  -- The pools' caps. The source pool's hour never comes below
  -- slow_public_source's most (200): its one kind meets its own cap first.
  -- A preservation kind's runaway bound across organizations never comes
  -- below 50 (round 2's R2-M2: a high bound, not a budget).
  c_state_ranges constant jsonb := '{
    "org_people_per_day": [0, 50],
    "people_per_hour": [0, 100],
    "preserve_runaway_per_hour": [50, 200],
    "source_per_hour": [250, 1000]
  }';
  -- The preservations: lowering one (its mode or a cap) is the data-loss
  -- direction, so it needs a fresh step-up like a raise, still without the
  -- decisions' lock (round 2's R2-S2).
  c_preserve       constant text[]   := array['keep_restore_point', 'pause_auto_delete'];
  c_kind_names     constant text[]   := array['mode', 'resume', 'per_hour', 'per_target_day', 'life_seconds',
                                              'rows_per_hour'];
  c_rank           constant jsonb    := '{"off": 0, "record_only": 1, "on": 2}';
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
  v_safe    boolean;
  v_range   jsonb;
  v_n       bigint;
  v_state   public.platform_auto_response_state;
  v_s       public.platform_auto_response_state;
  v_kr      public.platform_auto_response_kinds;
  v_k       public.platform_auto_response_kinds;
  v_old     jsonb;
  v_new     jsonb;
  v_change  uuid;
  v_epoch   text;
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

  -- Which way it goes, from the value now (read without a lock): pressing
  -- all-off, lowering a mode and lowering a cap are safe.
  select s.* into v_state from public.platform_auto_response_state s where s.id;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_state');
  end if;
  if p_kind is not null then
    select k.* into v_kr from public.platform_auto_response_kinds k where k.kind = p_kind;
    if not found then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'no_kind');
    end if;
  end if;
  v_old := case when p_name = 'all_off' then pg_catalog.to_jsonb(v_state.all_off)
                when p_name = 'mode' then pg_catalog.to_jsonb(v_kr.mode)
                when p_name = 'resume' then pg_catalog.to_jsonb(v_kr.tripped_at)
                when p_name = any (c_kind_names) then v_kr.caps -> p_name
                else v_state.caps -> p_name end;
  v_safe := case when p_name = 'all_off' then p_value = 'true'::jsonb
                 when p_name = 'mode' then (c_rank ->> (p_value #>> '{}'))::integer < (c_rank ->> v_kr.mode)::integer
                 when p_name = 'resume' then false
                 else v_n < (v_old #>> '{}')::bigint end;

  -- The other directions wait for the decisions' lock: a release, a raise,
  -- a resume and an on never cross a decision.
  if not coalesce(v_safe, false) then
    perform pg_catalog.pg_advisory_xact_lock(4840001);
  end if;

  -- The rows again, under their row lock.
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
  -- Taken as safe without the lock, and no longer safe now: someone else
  -- changed it in between.
  if v_safe and not coalesce(case when p_name = 'all_off' then p_value = 'true'::jsonb
                                  when p_name = 'mode' then (c_rank ->> (p_value #>> '{}'))::integer
                                                            < (c_rank ->> v_kr.mode)::integer
                                  else v_n < (v_old #>> '{}')::bigint end, false) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'changed_by_someone_else', 'old_value', v_old);
  end if;

  -- The unsafe directions need a fresh step-up: releasing all-off, a resume,
  -- raising a cap, and an on; and lowering a preservation (its mode or a
  -- cap, or their runaway bound), which still takes no lock of the
  -- decisions.
  v_needs := (p_name = 'all_off' and p_value = 'false'::jsonb) or p_name = 'resume' or v_on
             or (v_safe and (p_kind = any (c_preserve) or p_name = 'preserve_runaway_per_hour'));
  if v_n is not null then
    if v_n > (v_old #>> '{}')::bigint then
      v_needs := true;
    end if;
  end if;
  if v_needs and not v_fresh then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'step_up_stale', 'old_value', v_old);
  end if;

  -- An on (design 2.6): all-off not pressed, record only for 7 days, a
  -- review, one kind at a time, the server's signature with the change id
  -- and time it signs, and the database's epoch to keep with it. (A kind in
  -- record_only is never tripped.)
  if v_on then
    if v_state.all_off then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'all_off', 'old_value', v_old);
    end if;
    if v_kr.mode is distinct from 'record_only' or v_kr.record_only_since > v_now - c_record_only then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'record_only_too_short', 'old_value', v_old);
    end if;
    if p_review_ref is null or p_review_ref !~ '^REVIEW-[0-9]{4}(-[0-9]{1,3})?$' then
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
    v_epoch := public._platform_auto_response_cluster_epoch();
    if v_epoch is null then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'no_epoch', 'old_value', v_old);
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
      v_k.mode_epoch        := case when v_on then v_epoch end;
      v_k.review_ref        := case when v_on then p_review_ref end;
      -- Off: none. Record only: from now (also from on: the 7 days start
      -- again). On: kept.
      v_k.record_only_since := case v_k.mode when 'off' then null when 'record_only' then v_now
                                             else v_kr.record_only_since end;
      -- A mode change ends a trip (only a kind that is on is tripped, and an
      -- on comes only from record_only).
      v_k.tripped_at        := null;
      v_k.tripped_cap       := null;
    elsif p_name = 'resume' then
      v_k.tripped_at  := null;
      v_k.tripped_cap := null;
    else
      v_k.caps := v_kr.caps || pg_catalog.jsonb_build_object(p_name, v_n);
    end if;
    -- The setter's flag, for this statement only.
    perform pg_catalog.set_config('stockpilot.auto_response_set', pg_catalog.pg_current_xact_id()::text, true);
    update public.platform_auto_response_kinds as k set mode = v_k.mode, mode_changed_at = v_k.mode_changed_at, mode_changed_by = v_k.mode_changed_by, mode_change_id = v_k.mode_change_id, mode_signature = v_k.mode_signature, mode_epoch = v_k.mode_epoch, review_ref = v_k.review_ref, record_only_since = v_k.record_only_since, tripped_at = v_k.tripped_at, tripped_cap = v_k.tripped_cap, caps = v_k.caps where k.kind = v_k.kind;
    perform pg_catalog.set_config('stockpilot.auto_response_set', '', true);
  else
    v_s := v_state;
    if p_name = 'all_off' then
      v_s.all_off     := (p_value #>> '{}')::boolean;
      v_s.all_off_at  := v_now;
      v_s.all_off_by  := p_actor_user_id;
      v_s.all_off_via := 'console';
      -- A release: every restriction decided before it stays ended.
      if not v_s.all_off then
        v_s.all_off_released_at := v_now;
      end if;
    else
      v_s.caps := v_state.caps || pg_catalog.jsonb_build_object(p_name, v_n);
    end if;
    -- The setter's flag, for this statement only.
    perform pg_catalog.set_config('stockpilot.auto_response_set', pg_catalog.pg_current_xact_id()::text, true);
    update public.platform_auto_response_state as s set all_off = v_s.all_off, all_off_at = v_s.all_off_at, all_off_by = v_s.all_off_by, all_off_via = v_s.all_off_via, all_off_released_at = v_s.all_off_released_at, caps = v_s.caps where s.id = v_s.id;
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
  'Changes one automatic response setting for the platform console and writes its change row first, in the same transaction (0484). p_name all_off (p_kind null, p_value a boolean), mode (p_value off, record_only or on), resume (p_value null), a kind''s cap (per_hour, per_target_day, life_seconds, rows_per_hour) or a pool''s cap (source_per_hour, people_per_hour, org_people_per_day, preserve_runaway_per_hour), each a whole number in its range. Pressing all_off, lowering a mode and lowering a cap take no advisory lock and never wait on a decision (only on their own row, at most 2 s: 55P03), and need no step-up but for a preservation (keep_restore_point, pause_auto_delete: its mode or a cap lowered, or preserve_runaway_per_hour lowered needs p_step_up_at no older than 15 minutes); when the value moved the other way in between it answers changed_by_someone_else. Everything else waits for the decisions'' advisory lock (4840001; a wait of 2 s ends with 55P03); releasing all_off (which also sets all_off_released_at: no restriction decided before it is in force again), a resume, raising a cap and an on need p_step_up_at no older than 15 minutes. A mode change clears the kind''s trip. An on also needs: all_off not pressed, record_only for 7 days, p_review_ref (REVIEW-nnnn, or REVIEW-nnnn-n to -nnn), no other kind on in the last 72 hours, p_signature (64 hex digits; stored, not checked), p_change_id (new), p_changed_at (whole milliseconds, within a minute before now) and a readable database epoch, which it keeps (mode_epoch): the signature covers auto-response/mode/v2|kind|on|changed_at|actor|change_id|epoch, the epoch as platform_auto_response_kinds_read gives it. p_expected, when given, must equal the value now. Answers {changed, refused, name, kind, old_value, new_value, changed_at, change_id}; refused no_actor, not_a_name, not_a_kind, not_a_value, out_of_range, unknown_actor, no_state, no_kind, changed_by_someone_else, unchanged, not_tripped, step_up_stale, all_off, record_only_too_short, no_review, one_at_a_time, no_signature, not_a_signature, not_a_change or no_epoch. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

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
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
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
    'cluster_epoch', public._platform_auto_response_cluster_epoch(),
    'state', pg_catalog.jsonb_build_object(
      'all_off', v_state.all_off, 'all_off_at', v_state.all_off_at, 'all_off_by', v_state.all_off_by,
      'all_off_via', v_state.all_off_via, 'all_off_released_at', v_state.all_off_released_at, 'caps', v_state.caps,
      'last_sweep_at', v_state.last_sweep_at, 'last_sweep', v_state.last_sweep),
    'kinds',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'kind', k.kind, 'mode', k.mode, 'mode_changed_at', k.mode_changed_at,
                         'mode_changed_by', k.mode_changed_by, 'mode_epoch', k.mode_epoch, 'review_ref', k.review_ref,
                         'record_only_since', k.record_only_since,
                         'record_only_days', case when k.record_only_since is not null
                                                  then pg_catalog.floor(extract(epoch from v_now - k.record_only_since) / 86400)::integer end,
                         'tripped_at', k.tripped_at, 'tripped_cap', k.tripped_cap, 'runaway_at', k.runaway_at,
                         'caps', k.caps,
                         'in_force', (select pg_catalog.count(*) from public.platform_auto_responses r
                                       where r.kind = k.kind and r.outcome = 'acted' and r.expires_at > v_now
                                         and public._platform_auto_response_live(r.id)))
                       order by pg_catalog.array_position(c_kinds, k.kind))
                  from public.platform_auto_response_kinds k), pg_catalog.jsonb_build_array()),
    -- The 7 days of evidence per kind (design 6): rows by outcome and
    -- why_not, distinct targets and people, the busiest hour, the first real
    -- cap met and the first time the shadow tally was full, the overflow.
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
                'would_have_tripped_at', e.would_have_tripped_at,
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
                  pg_catalog.min(r.decided_at) filter (where r.why_not in ('cap_kind_hour', 'cap_pool', 'cap_runaway'))
                    as first_cap_at,
                  pg_catalog.min(r.decided_at) filter (where r.why_not in ('shadow_cap_kind_hour', 'shadow_cap_pool',
                                                                          'shadow_cap_runaway'))
                    as would_have_tripped_at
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
  'For the platform console (0484). Keys: refused (null, or not_a_kind, not_an_outcome, no_state), generated_at, cluster_epoch; state (all_off, all_off_at, all_off_by, all_off_via, all_off_released_at, caps, last_sweep_at, last_sweep); kinds (each with mode, mode_changed_at, mode_changed_by, mode_epoch, review_ref, record_only_since, record_only_days, tripped_at, tripped_cap, runaway_at (the runaway flag of an own-report kind or a preservation), caps and in_force, a count; never the signature); evidence (each kind''s last 7 days: rows, acted, would_have, skipped, by_why_not, targets, people, busiest_hour {hour, rows}, first_cap_at (the first decision a real cap or runaway bound stopped), would_have_tripped_at (the first time the shadow tally was full: record-only''s "would have tripped at"), overflow_decisions); responses, the newest p_limit (default 50, 1 to 200), of p_kind and p_outcome when given, each with its columns but the source hash (source: its first 6 characters while kept), organization_name (its first 200 characters), in_force, applied_at, apply_failures, undone_at, undone_by, lapsed_at, hash_cleared_at; responses_truncated; changes, the newest p_changes (default 50, 1 to 200); changes_truncated; latest_changes, the latest change of each name and kind however old. Read-only; takes no advisory lock; a wait for a table lock ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 15. The sweep ────────────────────────────────────────────────────────────
create function public.platform_auto_response_sweep()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  -- At most this many of each a call (the job calls again while more is
  -- true); a source hash kept 24 hours after its decision ends; the admin's
  -- networks kept 2 days back.
  c_batch         constant integer  := 500;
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

  -- Its own lock, tried and never waited for: one sweep or purge at a time.
  -- Never the decisions' lock (the integrator's decision on the review's
  -- M2): a decision, a press and an undo never wait on a sweep.
  if not pg_catalog.pg_try_advisory_xact_lock(4840002) then
    return pg_catalog.jsonb_build_object('lapsed', 0, 'hashes_cleared', 0, 'networks_purged', 0, 'more', false,
                                         'swept_at', null, 'busy', true);
  end if;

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
   limit c_batch
  on conflict (response_id, step) where step <> 'apply_failed' do nothing;
  get diagnostics v_lapsed = row_count;

  -- A source hash is cleared 24 hours after its decision ends (as 0472
  -- clears its own), with a follow-up that says so.
  with cleared as (
    update public.platform_auto_responses r
       set target_source_hash = null
     where r.id in (select x.id from public.platform_auto_responses x
                     where x.target_source_hash is not null and x.expires_at <= v_now - c_hash_kept
                     order by x.expires_at
                     limit c_batch)
    returning r.id
  )
  insert into public.platform_auto_response_followups (response_id, at, step)
  select c.id, v_now, 'hash_cleared' from cleared c;
  get diagnostics v_hashes = row_count;

  delete from public.platform_admin_networks n
   where (n.source_hash, n.day) in (select x.source_hash, x.day from public.platform_admin_networks x
                                     where x.day < (v_now at time zone 'UTC')::date - c_network_days
                                     order by x.day
                                     limit c_batch);
  get diagnostics v_networks = row_count;

  -- The heartbeat, last: the state row is held only to the commit.
  update public.platform_auto_response_state s
     set last_sweep_at = v_now,
         last_sweep = pg_catalog.jsonb_build_object('lapsed', v_lapsed, 'hashes_cleared', v_hashes,
                                                    'networks_purged', v_networks)
   where s.id;

  return pg_catalog.jsonb_build_object('lapsed', v_lapsed, 'hashes_cleared', v_hashes, 'networks_purged', v_networks,
                                       'more', v_lapsed = c_batch or v_hashes = c_batch or v_networks = c_batch,
                                       'swept_at', v_now, 'busy', false);
end;
$$;

revoke all on function public.platform_auto_response_sweep() from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_sweep() to service_role;

comment on function public.platform_auto_response_sweep() is
  'Automatic response''s sweep, every 10 minutes from the auto-response job (0484): writes a lapsed follow-up for each acted decision that reached its expiry not undone (a single act has none), clears target_source_hash 24 hours after expires_at with a hash_cleared follow-up, removes the admin''s network rows of days more than 2 days back (at most 500 of each a call), and writes the heartbeat on the state row (last_sweep_at, last_sweep). Never takes the decisions'' lock: it tries its own (4840002, shared with the purge) and, when another sweep or purge holds it, answers busy at once and does nothing. A wait for a row or table lock ends after 2 s (55P03). Nothing stays in force when it stops: the in-force read reads the time. Returns {lapsed, hashes_cleared, networks_purged, more, swept_at, busy}; the job calls it again while more is true. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 16. Retention ────────────────────────────────────────────────────────────
create function public.platform_auto_response_purge()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '2s'
as $$
declare
  -- An action is kept 400 days; a decision that did not act, and an
  -- overflow count (which counts only those), 90 days (the integrator's
  -- decision on the review's S7). At most this many of each a call.
  c_acted_kept constant interval := '400 days';
  c_other_kept constant interval := '90 days';
  c_batch      constant integer  := 500;
  v_now      timestamptz := pg_catalog.now();
  v_deleted  integer;
  v_overflow integer;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_auto_response_not_allowed' using errcode = '42501';
  end if;

  -- Its own lock, tried and never waited for (shared with the sweep); never
  -- the decisions' lock.
  if not pg_catalog.pg_try_advisory_xact_lock(4840002) then
    return pg_catalog.jsonb_build_object('deleted', 0, 'overflow_deleted', 0, 'more', false, 'busy', true);
  end if;

  -- Oldest first, with their follow-ups (the key's cascade). The change rows
  -- are kept.
  with doomed as (
    select r.id from public.platform_auto_responses r
     where r.decided_at < v_now - c_acted_kept
        or (r.outcome <> 'acted' and r.decided_at < v_now - c_other_kept)
     order by r.decided_at
     limit c_batch
  )
  delete from public.platform_auto_responses r using doomed d where r.id = d.id;
  get diagnostics v_deleted = row_count;

  with doomed as (
    select o.kind, o.hour from public.platform_auto_response_overflow o
     where o.hour < v_now - c_other_kept
     order by o.hour
     limit c_batch
  )
  delete from public.platform_auto_response_overflow o using doomed d where o.kind = d.kind and o.hour = d.hour;
  get diagnostics v_overflow = row_count;

  return pg_catalog.jsonb_build_object('deleted', v_deleted, 'overflow_deleted', v_overflow,
                                       'more', v_deleted = c_batch or v_overflow = c_batch, 'busy', false);
end;
$$;

revoke all on function public.platform_auto_response_purge() from public, anon, authenticated, service_role;
grant execute on function public.platform_auto_response_purge() to service_role;

comment on function public.platform_auto_response_purge() is
  'Deletes automatic response actions decided more than 400 days ago and every other decision decided more than 90 days ago, with their follow-ups, and overflow counts of hours more than 90 days ago, oldest first, at most 500 of each a call. The change rows are kept. Never takes the decisions'' lock: it tries its own (4840002, shared with the sweep) and, when another sweep or purge holds it, answers busy at once and does nothing; a wait for a row or table lock ends after 2 s (55P03). Returns {deleted, overflow_deleted, more, busy}; the retention job calls it again while more is true. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 17. The admin's networks ─────────────────────────────────────────────────
create function public.platform_admin_network_note(p_source_hash text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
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
  'Notes a daily source hash (32 hex digits, 0472''s clientSourceHash) of a request the platform admin made (0484): only from the platform console after its full platform-admin check has passed (the allowlist and a verified code, aal2), at most once in 15 minutes per source; never after a sign-in with a password alone. One row per hash and UTC day; a later note moves last_seen_at. platform_auto_response_decide() never acts on a source whose hash is noted, and platform_auto_response_in_force() reads no slow-down of it as in force. Takes no advisory lock. Returns {noted, refused (null or not_a_hash), day, first}. Never raises for an argument. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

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
--   drop function if exists public.platform_auto_response_in_force(text, jsonb, text[]);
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
--   drop function if exists public._platform_auto_response_cluster_epoch();
--   drop function if exists public._platform_auto_response_live(uuid);
--   drop function if exists public._platform_auto_response_by_setter(text, text, text);
--   delete from supabase_migrations.schema_migrations where version = '0484';
--   commit;
