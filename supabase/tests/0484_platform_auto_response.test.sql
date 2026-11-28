-- supabase/tests/0484_platform_auto_response.test.sql
-- Proves migration 0484: automatic response for the platform console, the
-- foundation (security tools part 5, stage 5, release S5-R1). Nothing acts.
--   public.platform_auto_response_state       the one row: all_off, the caps, the sweep
--   public.platform_auto_response_kinds       the eight kinds, all off
--   public.platform_auto_responses            the record of every decision
--   public.platform_auto_response_followups   what happened to a decision later
--   public.platform_auto_response_overflow    the flood ceiling's counts
--   public.platform_auto_response_changes     the change history
--   public.platform_admin_networks            the admin's daily source hashes
--   ten functions for service_role, three private helpers, seven trigger functions
--
-- WHAT IS PINNED (the brief's points by number, and the fix round after
-- the attacker-minded review: M1 to M6, S1 to S12)
--   1. The decision answers acted only when every condition holds: on a
--      fresh database every kind is skipped (kind_off) and nothing is
--      written; with one kind on, taking away any one condition takes the
--      action away (also an on set under another database epoch). Its
--      definition writes neither all_off nor any mode.
--   2. A kind goes on, and all-off is released, only through the setter:
--      direct writes by the tables' owner are refused, also with the
--      setter's flag raised by hand; every refusal word of an on; the
--      signature is stored and its shape checked, never its value; the
--      on keeps the database's epoch, and the signed text carries it.
--   3. The caps (M3, M5, M6): the kind's hour trips the kind, a pool's hour
--      the pool's kinds that are on, until a resume; a kind off or in
--      record only, a preservation and another pool never trip; the live
--      caps count actions only and the shadow tally judges the decisions
--      that would not act anyway; the per-target cap is per kind; raising
--      a cap needs a fresh step-up and stays in its range.
--   4. The admin's exemption, the database's half: an allowlisted
--      account, another account's session, a noted network, an empty or
--      broken list, a target that cannot be read: never acted. A
--      preservation does not depend on it (M4).
--   5. The record: its checks refuse an email, an address, a name, a path,
--      a long number or typed words in every text column (S9); the flood
--      ceiling; follow-ups once per step, apply_failed at most 10 (S3),
--      applied never after an undo or the end (S12); the source hash
--      cleared 24 hours after the decision ends; the purge (actions 400
--      days, the rest 90: S7).
--   6. The in-force read (M1, M4, S5, S6): a restriction is false when
--      undone, expired, its kind not on, all-off pressed, decided before
--      the last release of all-off, set under another epoch, on the admin,
--      or when the admin list cannot be read; a preservation stays in
--      force until it expires or is undone with a fresh code, whatever
--      happens to its kind, all-off or the list.
--   7. Privileges for anon, authenticated, service_role and PUBLIC.
--   8. Tier A: nothing outside the file depends on its objects; the
--      rollback refuses while an action is in force.
--   (9. Two sessions, M2 and M5 among them:
--       scripts/db-concurrency/0484_platform_auto_response_race.sh.)
--   The reviewer's probes P1 to P5 and P11, with the fixed behaviour, are
--   section 12.
--
-- now() is fixed for the whole transaction and the functions use it. A time
-- that must pass is made by moving a row's own time back as the tables'
-- owner (pg_temp.owner_do, which the guards would otherwise refuse). Every
-- account, organization, session, hash and address is made up. Wrapped in
-- begin/rollback: nothing leaks. Run via `supabase test db` after
-- `supabase db reset`.

begin;

select plan(154);

-- Every time below is compared as text; the functions write UTC whatever
-- the session says, and so does this file.
set local timezone = 'UTC';

-- First, before any helper names the tables.
select has_table('public', 'platform_auto_response_state', '0484/1: the state table exists');
select has_table('public', 'platform_auto_response_kinds', '0484/2: the kinds table exists');
select has_table('public', 'platform_auto_responses', '0484/3: the record exists');
select has_table('public', 'platform_auto_response_followups', '0484/4: the follow-ups table exists');
select has_table('public', 'platform_auto_response_overflow', '0484/5: the overflow table exists');
select has_table('public', 'platform_auto_response_changes', '0484/6: the changes table exists');
select has_table('public', 'platform_admin_networks', '0484/7: the admin networks table exists');

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- This file's ten functions, and its private helpers and trigger functions.
create function pg_temp.is_ours(p oid) returns boolean language sql stable as $$
  select exists (select 1 from pg_proc x
                  where x.oid = p and x.pronamespace = 'public'::regnamespace
                    and (x.proname like 'platform\_auto\_response\_%' or x.proname = 'platform_admin_network_note'));
$$;
create function pg_temp.is_private(p oid) returns boolean language sql stable as $$
  select exists (select 1 from pg_proc x
                  where x.oid = p and x.pronamespace = 'public'::regnamespace
                    and x.proname like '\_platform\_auto\_response%');
$$;
-- Every grant on a function other than its owner's, as role:privilege.
create function pg_temp.grants_of(p regprocedure) returns text[] language sql as $$
  select coalesce(array_agg(case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end
                            || ':' || x.privilege_type order by 1), '{}'::text[])
    from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
   where pr.oid = p and x.grantee <> pr.proowner;
$$;
-- Every grant on a table other than its owner's.
create function pg_temp.table_grants(p regclass) returns text[] language sql as $$
  select coalesce(array_agg(case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end
                            || ':' || x.privilege_type order by 1), '{}'::text[])
    from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
   where c.oid = p and x.grantee <> c.relowner;
$$;
-- The SQLSTATE and message of a refused statement, or 'no error' (a
-- statement that runs is kept).
create function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
declare
  v_state text;
  v_msg   text;
begin
  execute p_sql;
  return 'no error';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  return v_state || '|' || v_msg;
end;
$$;
grant execute on function pg_temp.refusal(text) to anon, authenticated, service_role;
-- Runs a statement and undoes it: 'ok', or the SQLSTATE it raised.
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin
  begin
    execute p_sql;
    raise exception 'pg_temp.try: undone';
  exception when others then
    if sqlerrm = 'pg_temp.try: undone' then
      return 'ok';
    end if;
    return sqlstate;
  end;
end;
$$;
-- Runs a query (in a statement of its own, so it sees every write made
-- before it in the same test) and returns its one value as text.
create function pg_temp.q(p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  execute p_sql into v;
  return v;
end;
$$;
-- security_invariants INV-25 over this file's functions: its conditions, its
-- strip pass and its gate words, word for word. The names it would report.
create function pg_temp.inv25_names() returns text language sql as $$
  select coalesce(string_agg(p.proname, ', ' order by p.proname collate "C"), '')
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and p.prorettype <> 'trigger'::regtype
     and has_function_privilege('authenticated', p.oid, 'execute')
     and regexp_replace(p.prosrc, $re$/\*(?:[^*]|\*+[^*/])*\*+/|--[^\n\r]*|(')(?:[^']|'')*(')|("(?:[^"]|"")*")$re$, ' \1\2\3 ', 'g')
         !~* $re$\m(auth\.uid|has_org_role|has_permission|is_org_member)\M$re$
     and pg_temp.is_ours(p.oid);
$$;
-- The keys of an object (none for anything else: never an error).
create function pg_temp.keys_of(p jsonb) returns text[] language sql as $$
  select coalesce(array_agg(k order by k collate "C"), '{}'::text[])
    from jsonb_object_keys(case when jsonb_typeof(p) = 'object' then p else '{}'::jsonb end) k;
$$;
-- A jsonb constant of a body.
create function pg_temp.const_json(p_fn regprocedure, p_name text) returns jsonb language sql as $$
  select (regexp_match(p.prosrc, '\m' || p_name || '\s+constant\s+jsonb\s+:=\s+''([^'']*)'''))[1]::jsonb
    from pg_proc p where p.oid = p_fn;
$$;
-- This transaction's advisory locks on this file's keys: the decisions'
-- (4840001) and, when held, the sweep's and the purge's (4840002).
create function pg_temp.locks() returns text language sql as $$
  select 'auto:' || count(*) filter (where l.objid = 4840001)
         || case when count(*) filter (where l.objid = 4840002) > 0
                 then ',try:' || count(*) filter (where l.objid = 4840002) else '' end
    from pg_locks l
   where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.classid = 0 and l.objid in (4840001, 4840002)
     and l.objsubid = 1;
$$;
-- Each call in its own savepoint; the locks this transaction holds after it.
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  begin
    execute p_sql;
    v := pg_temp.locks();
    raise exception 'pg_temp.locks_after: undone';
  exception when others then
    if sqlerrm <> 'pg_temp.locks_after: undone' then
      return 'raised:' || sqlstate;
    end if;
  end;
  return v;
end;
$$;
create function pg_temp.columns_of(p regclass) returns text[] language sql as $$
  select array_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text
                   || ':' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-') order by a.attnum)
    from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = p and a.attnum > 0 and not a.attisdropped;
$$;

-- Made-up ids: accounts u(n), sessions s(n) (each of its own account),
-- organizations o(n), restore points x(n), signal rows e(n), source hashes h(n).
create function pg_temp.u(p_n integer) returns uuid language sql immutable as $$
  select ('b0484000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
$$;
create function pg_temp.s(p_n integer) returns uuid language sql immutable as $$
  select ('c0484000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
$$;
create function pg_temp.o(p_n integer) returns uuid language sql immutable as $$
  select ('a0484000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
$$;
create function pg_temp.x(p_n integer) returns uuid language sql immutable as $$
  select ('d0484000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
$$;
create function pg_temp.e(p_n integer) returns uuid language sql immutable as $$
  select ('e0484000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
$$;
create function pg_temp.h(p_n integer) returns text language sql immutable as $$
  select md5('0484 source ' || p_n);
$$;
-- The eight kinds in the design's order.
create function pg_temp.kinds() returns text[] language sql immutable as $$
  select array['end_unexplained_session', 'slow_public_source', 'prove_again_new_place', 'prove_again_export_burst',
               'keep_restore_point', 'pause_auto_delete', 'hold_invites_after_not_me', 'require_code_after_not_me'];
$$;
-- The life an ask names (the source's of its first step).
create function pg_temp.life(p_kind text) returns integer language sql immutable as $$
  select case p_kind when 'end_unexplained_session' then 0 when 'slow_public_source' then 300
                     when 'prove_again_new_place' then 86400 when 'prove_again_export_burst' then 3600
                     when 'keep_restore_point' then 2592000 else 604800 end;
$$;
create function pg_temp.tk(p_kind text) returns text language sql immutable as $$
  select case p_kind when 'end_unexplained_session' then 'session' when 'slow_public_source' then 'source'
                     when 'prove_again_new_place' then 'session' when 'prove_again_export_burst' then 'account'
                     when 'keep_restore_point' then 'restore_point' when 'pause_auto_delete' then 'organization'
                     when 'hold_invites_after_not_me' then 'invite_set' else 'account' end;
$$;
create function pg_temp.act(p_kind text) returns text language sql immutable as $$
  select case p_kind when 'end_unexplained_session' then 'end_session' when 'slow_public_source' then 'slow_public_source'
                     when 'prove_again_new_place' then 'prove_again' when 'prove_again_export_burst' then 'prove_again'
                     when 'keep_restore_point' then 'keep_restore_point' when 'pause_auto_delete' then 'pause_auto_delete'
                     when 'hold_invites_after_not_me' then 'hold_invites' else 'require_code_7d' end;
$$;
-- The fixed word that fires each kind (the first, where it has more).
create function pg_temp.reason(p_kind text) returns text language sql immutable as $$
  select case p_kind when 'end_unexplained_session' then 'passkey_unexplained_sign_in'
                     when 'slow_public_source' then 'public_order_paused'
                     when 'prove_again_new_place' then 'sign_in_new_device'
                     when 'prove_again_export_burst' then 'security.export_rate_limited'
                     when 'keep_restore_point' then 'mass_mutation' when 'pause_auto_delete' then 'mass_mutation'
                     else 'sign_in_not_me' end;
$$;
-- A refusal dated to the minute, as reason|YYYY-MM-DDTHH:MMZ (UTC).
create function pg_temp.mref(p_reason text, p_at timestamptz default now()) returns text language sql stable as $$
  select p_reason || '|' || to_char(date_trunc('minute', p_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"');
$$;
-- An ask of a kind on target n (a source of public_order at step 1);
-- p_org adds an organization to a person's target.
create function pg_temp.ask(p_kind text, p_n integer, p_org uuid default null) returns jsonb language sql stable as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'kind', p_kind,
    'signal_reason', pg_temp.reason(p_kind),
    'signal_ref', case when p_kind = 'slow_public_source' then pg_temp.mref('public_order_paused') else pg_temp.e(p_n)::text end,
    'target_user_id', case when p_kind in ('end_unexplained_session', 'prove_again_new_place', 'prove_again_export_burst',
                                           'hold_invites_after_not_me', 'require_code_after_not_me') then pg_temp.u(p_n) end,
    'target_session_id', case when p_kind in ('end_unexplained_session', 'prove_again_new_place') then pg_temp.s(p_n) end,
    'target_org_id', case when p_kind in ('keep_restore_point', 'pause_auto_delete') then pg_temp.o(p_n) else p_org end,
    'target_object_id', case when p_kind = 'keep_restore_point' then pg_temp.x(p_n) end,
    'target_source_hash', case when p_kind = 'slow_public_source' then pg_temp.h(p_n) end,
    'family', case when p_kind = 'slow_public_source' then 'public_order' end,
    'params', case when p_kind = 'slow_public_source' then '{"step": 1, "minutes": 5}'::jsonb else '{}'::jsonb end,
    'life_seconds', pg_temp.life(p_kind)));
$$;
-- The in-force target of a kind on target n.
create function pg_temp.tgt(p_kind text, p_n integer) returns jsonb language sql immutable as $$
  select case p_kind
           when 'slow_public_source' then jsonb_build_object('family', 'public_order', 'source_hash', pg_temp.h(p_n))
           when 'end_unexplained_session' then jsonb_build_object('session_id', pg_temp.s(p_n))
           when 'prove_again_new_place' then jsonb_build_object('session_id', pg_temp.s(p_n))
           when 'keep_restore_point' then jsonb_build_object('organization_id', pg_temp.o(p_n))
           when 'pause_auto_delete' then jsonb_build_object('organization_id', pg_temp.o(p_n))
           else jsonb_build_object('user_id', pg_temp.u(p_n)) end;
$$;
-- The web's view when everything checks.
create function pg_temp.web() returns jsonb language sql immutable as $$
  select '{"armed": true, "signature_ok": true, "admin_clear": true}'::jsonb;
$$;

-- The ten functions, called as service_role; an error comes back as {raised}.
create function pg_temp.dec(p_ask jsonb, p_web jsonb default '{"armed": true, "signature_ok": true, "admin_clear": true}',
                            p_emails text[] default array['admin@example.test'])
returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    set local role service_role;
    v := public.platform_auto_response_decide(p_ask, p_emails, p_web);
    reset role;
  exception when others then
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return v;
end;
$$;
create function pg_temp.fup(p_id uuid, p_step text, p_detail jsonb default null) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    set local role service_role;
    v := public.platform_auto_response_followup(p_id, p_step, p_detail);
    reset role;
  exception when others then
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return v;
end;
$$;
create function pg_temp.undo(p_actor uuid, p_id uuid, p_step_up timestamptz default null) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    set local role service_role;
    v := public.platform_auto_response_undo(p_actor, p_id, p_step_up);
    reset role;
  exception when others then
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return v;
end;
$$;
create function pg_temp.inf(p_kind text, p_target jsonb, p_emails text[] default array['admin@example.test'])
returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    set local role service_role;
    v := public.platform_auto_response_in_force(p_kind, p_target, p_emails);
    reset role;
  exception when others then
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return v;
end;
$$;
create function pg_temp.kread() returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    set local role service_role;
    v := public.platform_auto_response_kinds_read();
    reset role;
  exception when others then
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return v;
end;
$$;
create function pg_temp.setv(p_actor uuid, p_name text, p_kind text, p_value jsonb, p_expected jsonb default null,
                             p_step_up timestamptz default null, p_review text default null, p_sig text default null,
                             p_change uuid default null, p_changed_at timestamptz default null)
returns jsonb language plpgsql as $$
declare
  v     jsonb;
  v_ctx text;
begin
  begin
    set local role service_role;
    v := public.platform_auto_response_set(p_actor, p_name, p_kind, p_value, p_expected, p_step_up, p_review, p_sig,
                                           p_change, p_changed_at);
    reset role;
  exception when others then
    get stacked diagnostics v_ctx = pg_exception_context;
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm, 'context', v_ctx);
  end;
  return v;
end;
$$;
create function pg_temp.lst(p_limit integer default null, p_kind text default null, p_outcome text default null,
                            p_changes integer default null)
returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    set local role service_role;
    v := public.platform_auto_response_list(p_limit, p_kind, p_outcome, p_changes);
    reset role;
  exception when others then
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return v;
end;
$$;
create function pg_temp.sweep() returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    set local role service_role;
    v := public.platform_auto_response_sweep();
    reset role;
  exception when others then
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return v;
end;
$$;
create function pg_temp.purge() returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    set local role service_role;
    v := public.platform_auto_response_purge();
    reset role;
  exception when others then
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return v;
end;
$$;
create function pg_temp.note(p_hash text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    set local role service_role;
    v := public.platform_admin_network_note(p_hash);
    reset role;
  exception when others then
    v := jsonb_build_object('raised', sqlstate, 'message', sqlerrm);
  end;
  return v;
end;
$$;

-- A decision as outcome/why_not (or refused:word, raised:SQLSTATE).
create function pg_temp.oc(v jsonb) returns text language sql immutable as $$
  select coalesce('refused:' || (v ->> 'refused'), 'raised:' || (v ->> 'raised') || ' ' || (v ->> 'message'),
                  (v ->> 'outcome') || '/' || coalesce(v ->> 'why_not', '-'));
$$;
-- Any other answer as refused:word, raised:..., changed, recorded, undone:n or noted.
create function pg_temp.oc2(v jsonb) returns text language sql immutable as $$
  select coalesce('refused:' || (v ->> 'refused'), 'raised:' || (v ->> 'raised') || ' ' || (v ->> 'message'),
                  case when v ->> 'changed' = 'true' then 'changed'
                       when v ->> 'recorded' = 'true' then 'recorded'
                       when v ? 'undone' then 'undone:' || (v ->> 'undone')
                       when v ->> 'noted' = 'true' then 'noted'
                       else v::text end);
$$;
-- An in-force answer as true:<rows>, false/<why_not> (or refused:word).
create function pg_temp.oi(v jsonb) returns text language sql immutable as $$
  select coalesce('refused:' || (v ->> 'refused'), 'raised:' || (v ->> 'raised') || ' ' || (v ->> 'message'),
                  case when v ->> 'in_force' = 'true' then 'true:' || jsonb_array_length(v -> 'rows')
                       else 'false/' || coalesce(v ->> 'why_not', '-') end);
$$;

-- As the tables' owner, with the six row guards set aside for one batch:
-- a row's own time moved back, a fresh start.
create function pg_temp.owner_do(p_sql text) returns void language plpgsql as $$
begin
  alter table public.platform_auto_response_state disable trigger platform_auto_response_state_guard;
  alter table public.platform_auto_response_kinds disable trigger platform_auto_response_kinds_guard;
  alter table public.platform_auto_responses disable trigger platform_auto_responses_guard;
  alter table public.platform_auto_response_followups disable trigger platform_auto_response_followups_guard;
  alter table public.platform_auto_response_changes disable trigger platform_auto_response_changes_guard;
  alter table public.platform_auto_response_overflow disable trigger platform_auto_response_overflow_guard;
  execute p_sql;
  alter table public.platform_auto_response_state enable trigger platform_auto_response_state_guard;
  alter table public.platform_auto_response_kinds enable trigger platform_auto_response_kinds_guard;
  alter table public.platform_auto_responses enable trigger platform_auto_responses_guard;
  alter table public.platform_auto_response_followups enable trigger platform_auto_response_followups_guard;
  alter table public.platform_auto_response_changes enable trigger platform_auto_response_changes_guard;
  alter table public.platform_auto_response_overflow enable trigger platform_auto_response_overflow_guard;
end;
$$;
-- The rows as the migration made them, to start again from.
create temporary table seed_state as select * from public.platform_auto_response_state;
create temporary table seed_kinds as select * from public.platform_auto_response_kinds;
create function pg_temp.fresh() returns void language plpgsql as $$
begin
  perform pg_temp.owner_do($q$
    delete from public.platform_auto_response_followups;
    delete from public.platform_auto_responses;
    delete from public.platform_auto_response_overflow;
    delete from public.platform_auto_response_changes;
    delete from public.platform_admin_networks;
    delete from public.platform_auto_response_kinds;
    insert into public.platform_auto_response_kinds select * from seed_kinds;
    delete from public.platform_auto_response_state;
    insert into public.platform_auto_response_state select * from seed_state;
  $q$);
end;
$$;
create function pg_temp.age_row(p_id uuid, p_by interval) returns text language plpgsql as $$
begin
  perform pg_temp.owner_do(format(
    'update public.platform_auto_responses set decided_at = decided_at - %L::interval, expires_at = expires_at - %L::interval where id = %L',
    p_by, p_by, p_id));
  return 'aged';
end;
$$;
create function pg_temp.age_kind(p_kind text, p_by interval) returns text language plpgsql as $$
begin
  perform pg_temp.owner_do(format(
    'update public.platform_auto_response_kinds set mode_changed_at = mode_changed_at - %L::interval, record_only_since = record_only_since - %L::interval where kind = %L',
    p_by, p_by, p_kind));
  return 'aged';
end;
$$;
create function pg_temp.set_kind_caps(p_kind text, p_caps jsonb) returns void language plpgsql as $$
begin
  perform pg_temp.owner_do(format(
    'update public.platform_auto_response_kinds set caps = caps || %L::jsonb where kind = %L', p_caps, p_kind));
end;
$$;
-- The last release of all-off moved back (time passing after it in one
-- transaction, where now() stands still).
create function pg_temp.age_release(p_by interval) returns text language plpgsql as $$
begin
  perform pg_temp.owner_do(format(
    'update public.platform_auto_response_state set all_off_released_at = all_off_released_at - %L::interval', p_by));
  return 'aged';
end;
$$;
-- The epoch an on was set under, changed (as a restore into another
-- cluster would leave it).
create function pg_temp.restored(p_kind text) returns text language plpgsql as $$
begin
  perform pg_temp.owner_do(format(
    'update public.platform_auto_response_kinds set mode_epoch = ''1:1'' where kind = %L', p_kind));
  return 'restored';
end;
$$;
-- A kind record only for 8 days (through the setter, then its time moved back).
create function pg_temp.ready(p_kind text) returns text language plpgsql as $$
declare
  v jsonb;
begin
  if (select k.mode from public.platform_auto_response_kinds k where k.kind = p_kind) = 'off' then
    v := pg_temp.setv(pg_temp.u(1), 'mode', p_kind, '"record_only"');
    if v ->> 'changed' is distinct from 'true' then
      return 'record_only refused: ' || v::text;
    end if;
  end if;
  perform pg_temp.owner_do(format(
    'update public.platform_auto_response_kinds set record_only_since = now() - interval ''8 days'' where kind = %L', p_kind));
  return 'ready';
end;
$$;
-- The setter's on, with everything it asks for unless a test says otherwise.
create function pg_temp.set_on(p_kind text, p_step_up timestamptz default now(), p_review text default 'REVIEW-0484',
                               p_sig text default repeat('a', 64), p_change uuid default gen_random_uuid(),
                               p_changed_at timestamptz default date_trunc('milliseconds', now()),
                               p_expected jsonb default null)
returns jsonb language sql as $$
  select pg_temp.setv(pg_temp.u(1), 'mode', p_kind, '"on"', p_expected, p_step_up, p_review, p_sig, p_change, p_changed_at);
$$;
-- A kind on: record only for 8 days, then on; its on moved 73 hours back so
-- the next kind may go on too (one at a time, 72 hours).
create function pg_temp.turn_on(p_kind text) returns text language plpgsql as $$
declare
  v jsonb;
  r text;
begin
  r := pg_temp.ready(p_kind);
  if r <> 'ready' then
    return r;
  end if;
  v := pg_temp.set_on(p_kind);
  if v ->> 'changed' is distinct from 'true' then
    return 'on refused: ' || v::text;
  end if;
  perform pg_temp.owner_do($q$update public.platform_auto_response_changes set changed_at = changed_at - interval '73 hours' where name = 'mode' and new_value = '"on"'::jsonb$q$);
  return 'on';
end;
$$;
-- A decision row written directly as the owner (the record's checks only):
-- an acted decision of the kind on target n unless p says otherwise.
create function pg_temp.raw(p_kind text, p_n integer, p jsonb default '{}') returns uuid language plpgsql as $$
declare
  v_ask  jsonb := pg_temp.ask(p_kind, p_n);
  v_life integer := coalesce((p ->> 'life')::integer, pg_temp.life(p_kind));
  v_at   timestamptz := coalesce((p ->> 'decided_at')::timestamptz, now());
  v_id   uuid;
begin
  insert into public.platform_auto_responses
    (decided_at, origin, kind, signal_reason, signal_ref, target_kind, target_user_id, target_session_id, target_org_id,
     target_object_id, target_source_hash, family, action, params, outcome, why_not, took_slot, mode_at_decision,
     armed_at_decision, expires_at)
  values
    (v_at, coalesce(p ->> 'origin', 'automatic'), p_kind,
     coalesce(p ->> 'signal_reason', v_ask ->> 'signal_reason'), coalesce(p ->> 'signal_ref', v_ask ->> 'signal_ref'),
     coalesce(p ->> 'target_kind', pg_temp.tk(p_kind)),
     (v_ask ->> 'target_user_id')::uuid, (v_ask ->> 'target_session_id')::uuid,
     coalesce((p ->> 'target_org_id')::uuid, (v_ask ->> 'target_org_id')::uuid),
     (v_ask ->> 'target_object_id')::uuid,
     case when p ? 'target_source_hash' then p ->> 'target_source_hash' else v_ask ->> 'target_source_hash' end,
     coalesce(p ->> 'family', v_ask ->> 'family'), coalesce(p ->> 'action', pg_temp.act(p_kind)),
     coalesce(p -> 'params', v_ask -> 'params'), coalesce(p ->> 'outcome', 'acted'), p ->> 'why_not',
     coalesce((p ->> 'took_slot')::boolean, coalesce(p ->> 'outcome', 'acted') = 'acted'),
     coalesce(p ->> 'mode', 'on'), coalesce((p ->> 'armed')::boolean, true), v_at + make_interval(secs => v_life))
  returning id into v_id;
  return v_id;
end;
$$;
-- Undoes every acted decision of an account not undone yet.
create function pg_temp.undo_of(p_user uuid) returns text language plpgsql as $$
declare
  r record;
  v jsonb;
  n integer := 0;
begin
  for r in select x.id from public.platform_auto_responses x
            where x.target_user_id = p_user and x.outcome = 'acted'
              and not exists (select 1 from public.platform_auto_response_followups f
                               where f.response_id = x.id and f.step = 'undone') loop
    v := pg_temp.undo(pg_temp.u(1), r.id, now());
    n := n + coalesce((v ->> 'undone')::integer, 0);
  end loop;
  return 'undone:' || n;
end;
$$;
-- A decision whose read of the admin networks fails: the table is moved
-- aside for that one call (the read then names a table that is not there),
-- then put back.
create function pg_temp.blind(p_ask jsonb) returns text language plpgsql as $$
declare
  v jsonb;
begin
  alter table public.platform_admin_networks rename to platform_admin_networks_aside;
  v := pg_temp.dec(p_ask);
  alter table public.platform_admin_networks_aside rename to platform_admin_networks;
  return pg_temp.oc(v);
end;
$$;

-- The functions, the calls each refuses for a caller that may not call it.
create temporary table ours (n integer, sig text, call text);
insert into ours values
  (1, 'public.platform_auto_response_decide(jsonb, text[], jsonb)', 'select public.platform_auto_response_decide(null, null, null)'),
  (2, 'public.platform_auto_response_followup(uuid, text, jsonb)', 'select public.platform_auto_response_followup(null, null)'),
  (3, 'public.platform_auto_response_undo(uuid, uuid, timestamptz)', 'select public.platform_auto_response_undo(null, null)'),
  (4, 'public.platform_auto_response_in_force(text, jsonb, text[])', 'select public.platform_auto_response_in_force(null, null, null)'),
  (5, 'public.platform_auto_response_kinds_read()', 'select public.platform_auto_response_kinds_read()'),
  (6, 'public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz)', 'select public.platform_auto_response_set(null, null, null, null)'),
  (7, 'public.platform_auto_response_list(integer, text, text, integer)', 'select public.platform_auto_response_list()'),
  (8, 'public.platform_auto_response_sweep()', 'select public.platform_auto_response_sweep()'),
  (9, 'public.platform_auto_response_purge()', 'select public.platform_auto_response_purge()'),
  (10, 'public.platform_admin_network_note(text)', 'select public.platform_admin_network_note(null)');
create temporary table tabs (n integer, rel regclass);
insert into tabs values
  (1, 'public.platform_auto_response_state'), (2, 'public.platform_auto_response_kinds'), (3, 'public.platform_auto_responses'),
  (4, 'public.platform_auto_response_followups'), (5, 'public.platform_auto_response_overflow'),
  (6, 'public.platform_auto_response_changes'), (7, 'public.platform_admin_networks');
create temporary table rid (n integer primary key, id uuid);
grant select on pg_temp.ours, pg_temp.tabs to anon, authenticated, service_role;

-- Made-up accounts and their sessions: u(1) the platform admin, u(2) an
-- address stored with capitals, u(90) deleted; u(999) and s(999) do not exist.
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.u(g),
       case g when 1 then 'admin@example.test' when 2 then 'Second.Admin@Example.Test' else 'person' || g || '@example.test' end,
       '{}'::jsonb
  from generate_series(1, 130) g;
insert into auth.sessions (id, user_id, created_at, updated_at)
select pg_temp.s(g), pg_temp.u(g), now(), now() from generate_series(1, 130) g;
update auth.users set deleted_at = now() where id = pg_temp.u(90);
-- Made-up organizations and the memberships a "not me" decision that names
-- an organization is checked against: an accepted membership counts; u(81)
-- has an invitation not accepted and u(82) an act-as seat, neither counts.
insert into public.organizations (id, name, slug, mfa_policy)
select pg_temp.o(g), 'Auto response org ' || g, 'a0484000-org-' || g, 'optional'
  from unnest(array[5, 6, 8, 9, 59, 60]) g;
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at)
select pg_temp.o(m.org), pg_temp.u(m.usr), case when m.how = 'act_as' then 'owner' else 'staff' end,
       case when m.how = 'invited' then null else now() - interval '10 days' end,
       case when m.how = 'act_as' then now() + interval '1 hour' end
  from (values (5, 55, 'member'), (5, 70, 'member'), (6, 71, 'member'), (5, 73, 'member'), (5, 74, 'member'),
               (5, 75, 'member'), (59, 59, 'member'), (60, 60, 'member'), (60, 61, 'member'), (8, 80, 'member'),
               (8, 81, 'invited'), (8, 82, 'act_as'), (8, 83, 'member'), (8, 86, 'member')) m(org, usr, how);

-- ── 1. Shape ────────────────────────────────────────────────────────────────
select is(
  (select array_agg(regexp_replace(x, ':''\{.*$', ':<caps>')) from unnest(pg_temp.columns_of('public.platform_auto_response_state')) x),
  array['id:boolean:true:true', 'all_off:boolean:true:false', 'all_off_at:timestamp with time zone:false:-',
        'all_off_by:uuid:false:-', 'all_off_via:text:false:-', 'all_off_released_at:timestamp with time zone:false:-',
        'caps:jsonb:true:<caps>',
        'last_sweep_at:timestamp with time zone:false:-', 'last_sweep:jsonb:false:-'],
  '0484/8: the state table has exactly its designed columns (all_off false by default; the time of its last release)');
select is(
  pg_temp.columns_of('public.platform_auto_response_kinds'),
  array['kind:text:true:-', 'mode:text:true:''off''::text', 'mode_changed_at:timestamp with time zone:false:-',
        'mode_changed_by:uuid:false:-', 'mode_change_id:uuid:false:-', 'mode_signature:text:false:-',
        'mode_epoch:text:false:-', 'review_ref:text:false:-', 'record_only_since:timestamp with time zone:false:-',
        'tripped_at:timestamp with time zone:false:-', 'tripped_cap:text:false:-',
        'runaway_at:timestamp with time zone:false:-', 'caps:jsonb:true:-'],
  '0484/9: the kinds table has exactly its designed columns (mode off by default; the epoch an on was set under; the runaway flag)');
select is(
  pg_temp.columns_of('public.platform_auto_responses'),
  array['id:uuid:true:gen_random_uuid()', 'decided_at:timestamp with time zone:true:now()',
        'origin:text:true:''automatic''::text', 'kind:text:true:-', 'signal_reason:text:true:-', 'signal_ref:text:true:-',
        'target_kind:text:true:-', 'target_user_id:uuid:false:-', 'target_session_id:uuid:false:-',
        'target_org_id:uuid:false:-', 'target_object_id:uuid:false:-', 'target_source_hash:text:false:-',
        'family:text:false:-', 'action:text:true:-', 'params:jsonb:true:''{}''::jsonb', 'outcome:text:true:-',
        'why_not:text:false:-', 'took_slot:boolean:true:-', 'mode_at_decision:text:true:-',
        'armed_at_decision:boolean:true:-', 'expires_at:timestamp with time zone:true:-', 'actor_user_id:uuid:false:-'],
  '0484/10: the record has exactly its designed columns: ids, fixed words and a daily hash, no column for an address, an email or a path');
select is(
  pg_temp.columns_of('public.platform_auto_response_followups'),
  array['id:uuid:true:gen_random_uuid()', 'response_id:uuid:true:-', 'at:timestamp with time zone:true:now()',
        'step:text:true:-', 'actor_user_id:uuid:false:-', 'detail:jsonb:true:''{}''::jsonb'],
  '0484/11: the follow-ups table has exactly its designed columns');
select is(
  pg_temp.columns_of('public.platform_auto_response_overflow'),
  array['kind:text:true:-', 'hour:timestamp with time zone:true:-', 'decisions:integer:true:-',
        'slots:integer:true:0', 'why_not_counts:jsonb:true:''{}''::jsonb'],
  '0484/12: the overflow table has exactly its designed columns');
select is(
  pg_temp.columns_of('public.platform_auto_response_changes'),
  array['id:uuid:true:gen_random_uuid()', 'changed_at:timestamp with time zone:true:now()', 'via:text:true:-',
        'actor_user_id:uuid:false:-', 'name:text:true:-', 'kind:text:false:-', 'old_value:jsonb:false:-',
        'new_value:jsonb:false:-', 'step_up_at:timestamp with time zone:false:-', 'review_ref:text:false:-',
        'mode_signature:text:false:-'],
  '0484/13: the changes table has exactly its designed columns (the actor a plain uuid)');
select is(
  pg_temp.columns_of('public.platform_admin_networks'),
  array['source_hash:text:true:-', 'day:date:true:-', 'first_seen_at:timestamp with time zone:true:now()',
        'last_seen_at:timestamp with time zone:true:now()'],
  '0484/14: the admin networks table has exactly its designed columns (a hash, never an address)');
select is(
  (select array_agg(c.relname || ':' || c.relrowsecurity::text || ':' || c.relforcerowsecurity::text || ':'
                    || (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
                    order by t.n)
     from tabs t join pg_class c on c.oid = t.rel),
  array['platform_auto_response_state:true:false:0', 'platform_auto_response_kinds:true:false:0',
        'platform_auto_responses:true:false:0', 'platform_auto_response_followups:true:false:0',
        'platform_auto_response_overflow:true:false:0', 'platform_auto_response_changes:true:false:0',
        'platform_admin_networks:true:false:0'],
  '0484/15: row security is on for all seven (not forced on the owner) and none has a policy');
select is(
  (select array_agg(c.relname || '.' || k.conname order by t.n, k.conname collate "C")
     from tabs t join pg_class c on c.oid = t.rel join pg_constraint k on k.conrelid = t.rel
    where k.contype in ('c', 'u', 'f')),
  array['platform_auto_response_state.platform_auto_response_state_all_off_change',
        'platform_auto_response_state.platform_auto_response_state_caps',
        'platform_auto_response_state.platform_auto_response_state_one_row',
        'platform_auto_response_state.platform_auto_response_state_sweep',
        'platform_auto_response_kinds.platform_auto_response_kinds_caps',
        'platform_auto_response_kinds.platform_auto_response_kinds_changed',
        'platform_auto_response_kinds.platform_auto_response_kinds_kind',
        'platform_auto_response_kinds.platform_auto_response_kinds_mode',
        'platform_auto_response_kinds.platform_auto_response_kinds_on',
        'platform_auto_response_kinds.platform_auto_response_kinds_record_only_since',
        'platform_auto_response_kinds.platform_auto_response_kinds_review_ref',
        'platform_auto_response_kinds.platform_auto_response_kinds_runaway',
        'platform_auto_response_kinds.platform_auto_response_kinds_tripped',
        'platform_auto_responses.platform_auto_responses_action',
        'platform_auto_responses.platform_auto_responses_family',
        'platform_auto_responses.platform_auto_responses_kind',
        'platform_auto_responses.platform_auto_responses_life',
        'platform_auto_responses.platform_auto_responses_mode',
        'platform_auto_responses.platform_auto_responses_origin',
        'platform_auto_responses.platform_auto_responses_outcome',
        'platform_auto_responses.platform_auto_responses_params',
        'platform_auto_responses.platform_auto_responses_signal_reason',
        'platform_auto_responses.platform_auto_responses_signal_ref',
        'platform_auto_responses.platform_auto_responses_source_hash',
        'platform_auto_responses.platform_auto_responses_target',
        'platform_auto_responses.platform_auto_responses_target_kind',
        'platform_auto_responses.platform_auto_responses_took_slot',
        'platform_auto_response_followups.platform_auto_response_followups_actor',
        'platform_auto_response_followups.platform_auto_response_followups_detail',
        'platform_auto_response_followups.platform_auto_response_followups_response_id_fkey',
        'platform_auto_response_followups.platform_auto_response_followups_step',
        'platform_auto_response_overflow.platform_auto_response_overflow_counts',
        'platform_auto_response_overflow.platform_auto_response_overflow_hour',
        'platform_auto_response_overflow.platform_auto_response_overflow_kind',
        'platform_auto_response_overflow.platform_auto_response_overflow_why_not',
        'platform_auto_response_changes.platform_auto_response_changes_kind',
        'platform_auto_response_changes.platform_auto_response_changes_name',
        'platform_auto_response_changes.platform_auto_response_changes_on',
        'platform_auto_response_changes.platform_auto_response_changes_step_up',
        'platform_auto_response_changes.platform_auto_response_changes_values',
        'platform_auto_response_changes.platform_auto_response_changes_via',
        'platform_admin_networks.platform_admin_networks_seen',
        'platform_admin_networks.platform_admin_networks_source_hash'],
  '0484/16: the CHECK, UNIQUE and FOREIGN KEY constraints are there by name');
select is(
  (select array_agg(pg_get_indexdef(i.indexrelid) order by pg_get_indexdef(i.indexrelid) collate "C")
     from pg_index i where i.indrelid in (select t.rel from tabs t)),
  array['CREATE INDEX platform_admin_networks_day_idx ON public.platform_admin_networks USING btree (day)',
        'CREATE INDEX platform_auto_response_changes_changed_at_idx ON public.platform_auto_response_changes USING btree (changed_at)',
        'CREATE INDEX platform_auto_response_followups_response_idx ON public.platform_auto_response_followups USING btree (response_id)',
        'CREATE INDEX platform_auto_responses_acted_idx ON public.platform_auto_responses USING btree (expires_at) WHERE (outcome = ''acted''::text)',
        'CREATE INDEX platform_auto_responses_decided_idx ON public.platform_auto_responses USING btree (decided_at)',
        'CREATE INDEX platform_auto_responses_hash_expiry_idx ON public.platform_auto_responses USING btree (expires_at) WHERE (target_source_hash IS NOT NULL)',
        'CREATE INDEX platform_auto_responses_kind_decided_idx ON public.platform_auto_responses USING btree (kind, decided_at)',
        'CREATE INDEX platform_auto_responses_org_idx ON public.platform_auto_responses USING btree (target_org_id, decided_at) WHERE (target_org_id IS NOT NULL)',
        'CREATE INDEX platform_auto_responses_session_idx ON public.platform_auto_responses USING btree (target_session_id) WHERE (target_session_id IS NOT NULL)',
        'CREATE INDEX platform_auto_responses_source_idx ON public.platform_auto_responses USING btree (target_source_hash) WHERE (target_source_hash IS NOT NULL)',
        'CREATE INDEX platform_auto_responses_user_idx ON public.platform_auto_responses USING btree (target_user_id, decided_at) WHERE (target_user_id IS NOT NULL)',
        'CREATE UNIQUE INDEX platform_admin_networks_pkey ON public.platform_admin_networks USING btree (source_hash, day)',
        'CREATE UNIQUE INDEX platform_auto_response_changes_pkey ON public.platform_auto_response_changes USING btree (id)',
        'CREATE UNIQUE INDEX platform_auto_response_followups_once ON public.platform_auto_response_followups USING btree (response_id, step) WHERE (step <> ''apply_failed''::text)',
        'CREATE UNIQUE INDEX platform_auto_response_followups_pkey ON public.platform_auto_response_followups USING btree (id)',
        'CREATE UNIQUE INDEX platform_auto_response_kinds_pkey ON public.platform_auto_response_kinds USING btree (kind)',
        'CREATE UNIQUE INDEX platform_auto_response_overflow_pkey ON public.platform_auto_response_overflow USING btree (kind, hour)',
        'CREATE UNIQUE INDEX platform_auto_response_state_pkey ON public.platform_auto_response_state USING btree (id)',
        'CREATE UNIQUE INDEX platform_auto_responses_pkey ON public.platform_auto_responses USING btree (id)'],
  '0484/17: the indexes and no more: the keys, the follow-ups once per step, the caps'' and the sweep''s lookups');
select is(
  array[(select string_agg(c.conrelid::regclass::text || '->' || c.confrelid::regclass::text || ':' || c.confdeltype::text, ',')
           from pg_constraint c
          where c.contype = 'f' and (c.conrelid in (select t.rel from tabs t) or c.confrelid in (select t.rel from tabs t))),
        (select string_agg(r.relname || '.' || g.tgname, ',' order by r.relname collate "C", g.tgname collate "C")
           from pg_trigger g join pg_class r on r.oid = g.tgrelid
          where not g.tgisinternal and g.tgrelid in (select t.rel from tabs t)),
        (select count(*)::text from pg_trigger g
          where g.tgfoid in (select p.oid from pg_proc p where pg_temp.is_private(p.oid))
            and g.tgrelid not in (select t.rel from tabs t))],
  array['platform_auto_response_followups->platform_auto_responses:c',
        'platform_auto_response_changes.platform_auto_response_changes_guard,platform_auto_response_changes.platform_auto_response_changes_no_truncate,'
        || 'platform_auto_response_followups.platform_auto_response_followups_guard,platform_auto_response_followups.platform_auto_response_followups_no_truncate,'
        || 'platform_auto_response_kinds.platform_auto_response_kinds_guard,platform_auto_response_kinds.platform_auto_response_kinds_no_truncate,'
        || 'platform_auto_response_overflow.platform_auto_response_overflow_guard,platform_auto_response_overflow.platform_auto_response_overflow_no_truncate,'
        || 'platform_auto_response_state.platform_auto_response_state_guard,platform_auto_response_state.platform_auto_response_state_no_truncate,'
        || 'platform_auto_responses.platform_auto_responses_guard,platform_auto_responses.platform_auto_responses_no_truncate',
        '0'],
  '0484/18: one foreign key, between two of the new tables (follow-ups to the record, deleted with it); no key to or from a table that exists; the guards are on the new tables only');
select is(
  (select to_jsonb(s) from public.platform_auto_response_state s),
  '{"id": true, "all_off": false, "all_off_at": null, "all_off_by": null, "all_off_via": null,
    "all_off_released_at": null,
    "caps": {"org_people_per_day": 10, "people_per_hour": 20, "preserve_runaway_per_hour": 100, "source_per_hour": 250},
    "last_sweep_at": null, "last_sweep": null}'::jsonb,
  '0484/19: the migration made the one state row: all-off not pressed and never released, the pools'' default caps and the preservations'' runaway bound (no cap across pools), no sweep yet');
select is(
  (select jsonb_agg(jsonb_strip_nulls(to_jsonb(k)) order by array_position(pg_temp.kinds(), k.kind))
     from public.platform_auto_response_kinds k),
  '[{"kind": "end_unexplained_session",   "mode": "off", "caps": {"per_hour": 3,   "per_target_day": 1, "life_seconds": 0,       "rows_per_hour": 200}},
    {"kind": "slow_public_source",        "mode": "off", "caps": {"per_hour": 100, "per_target_day": 3, "life_seconds": 900,     "rows_per_hour": 60}},
    {"kind": "prove_again_new_place",     "mode": "off", "caps": {"per_hour": 20,  "per_target_day": 3, "life_seconds": 86400,   "rows_per_hour": 200}},
    {"kind": "prove_again_export_burst",  "mode": "off", "caps": {"per_hour": 10,  "per_target_day": 2, "life_seconds": 3600,    "rows_per_hour": 200}},
    {"kind": "keep_restore_point",        "mode": "off", "caps": {"per_hour": 3,   "per_target_day": 1, "life_seconds": 2592000, "rows_per_hour": 200}},
    {"kind": "pause_auto_delete",         "mode": "off", "caps": {"per_hour": 3,   "per_target_day": 1, "life_seconds": 604800,  "rows_per_hour": 200}},
    {"kind": "hold_invites_after_not_me", "mode": "off", "caps": {"per_hour": 50,  "per_target_day": 1, "life_seconds": 604800,  "rows_per_hour": 200}},
    {"kind": "require_code_after_not_me", "mode": "off", "caps": {"per_hour": 50,  "per_target_day": 1, "life_seconds": 604800,  "rows_per_hour": 200}}]'::jsonb,
  '0484/20: the eight kinds, each off with nothing else set (no signature, epoch, review, trip or runaway flag), its default caps, longest life and flood ceiling (the source kind''s 60 rows an hour, the others'' 200: S7; the new-place hour the people pool''s: R2-S5; an own-report kind''s hour one organization''s, 50: R3-D1)');

-- ── 2. Privileges (point 7) ─────────────────────────────────────────────────
select table_privs_are('public', c.relname, r.role, array[]::text[],
                       format('0484/21: %s has no privilege on %s', r.role, c.relname))
  from tabs t join pg_class c on c.oid = t.rel
 cross join unnest(array['anon', 'authenticated', 'service_role']) with ordinality as r(role, n)
 order by t.n, r.n;
select is(
  (select array_agg(array_to_string(pg_temp.table_grants(t.rel), ' ') order by t.n) from tabs t)
  || array[(select count(*)::text from pg_attribute
             where attrelid in (select t.rel from tabs t) and attnum > 0 and attacl is not null)],
  array['', '', '', '', '', '', '', '0'],
  '0484/22: no table has a grant beside its owner''s (none to PUBLIC or any API role), and no column has one of its own');
select is(
  (select array_agg(array_to_string(pg_temp.grants_of(o.sig::regprocedure), ' ') order by o.n) from ours o),
  array_fill('service_role:EXECUTE'::text, array[10]),
  '0484/23: each of the ten functions has exactly one grant: EXECUTE to service_role (nothing to PUBLIC)');
select is(
  (select array_agg(has_function_privilege(r.role, o.sig::regprocedure, 'execute') order by o.n, r.n)
     from ours o, unnest(array['anon', 'authenticated', 'service_role']) with ordinality as r(role, n)),
  (select array_agg(g % 3 = 0 order by g) from generate_series(1, 30) g),
  '0484/24: anon and authenticated may execute none of the ten; service_role all ten');
select is(
  (select array_agg(p.proname || ':' || array_to_string(pg_temp.grants_of(p.oid::regprocedure), ' ') || ':'
                    || has_function_privilege('service_role', p.oid, 'execute')::text || ':'
                    || has_function_privilege('authenticated', p.oid, 'execute')::text || ':'
                    || has_function_privilege('anon', p.oid, 'execute')::text
                    order by p.proname collate "C")
     from pg_proc p where pg_temp.is_private(p.oid)),
  array['_platform_auto_response_by_setter::false:false:false', '_platform_auto_response_changes_guard::false:false:false',
        '_platform_auto_response_cluster_epoch::false:false:false', '_platform_auto_response_followups_guard::false:false:false', '_platform_auto_response_kinds_guard::false:false:false',
        '_platform_auto_response_live::false:false:false', '_platform_auto_response_overflow_guard::false:false:false',
        '_platform_auto_response_refuse_truncate::false:false:false', '_platform_auto_response_state_guard::false:false:false',
        '_platform_auto_responses_guard::false:false:false'],
  '0484/25: the three helpers and the seven trigger functions are granted to no one, not even service_role');
select is(
  (select array_agg(p.proname || '(' || pg_get_function_arguments(p.oid) || ') ' || pg_get_function_result(p.oid)
                    order by p.proname collate "C")
     from pg_proc p where pg_temp.is_ours(p.oid)),
  array['platform_admin_network_note(p_source_hash text) jsonb',
        'platform_auto_response_decide(p_ask jsonb, p_admin_emails text[], p_web jsonb) jsonb',
        'platform_auto_response_followup(p_response_id uuid, p_step text, p_detail jsonb DEFAULT NULL::jsonb) jsonb',
        'platform_auto_response_in_force(p_kind text, p_target jsonb, p_admin_emails text[]) jsonb',
        'platform_auto_response_kinds_read() jsonb',
        'platform_auto_response_list(p_limit integer DEFAULT NULL::integer, p_kind text DEFAULT NULL::text, p_outcome text DEFAULT NULL::text, p_changes integer DEFAULT NULL::integer) jsonb',
        'platform_auto_response_purge() jsonb',
        'platform_auto_response_set(p_actor_user_id uuid, p_name text, p_kind text, p_value jsonb, p_expected jsonb DEFAULT NULL::jsonb, p_step_up_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_review_ref text DEFAULT NULL::text, p_signature text DEFAULT NULL::text, p_change_id uuid DEFAULT NULL::uuid, p_changed_at timestamp with time zone DEFAULT NULL::timestamp with time zone) jsonb',
        'platform_auto_response_sweep() jsonb',
        'platform_auto_response_undo(p_actor_user_id uuid, p_response_id uuid, p_step_up_at timestamp with time zone DEFAULT NULL::timestamp with time zone) jsonb'],
  '0484/26: exactly the ten functions, with the designed arguments and results');
select is(
  (select array_agg(p.proname || ':' || l.lanname || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':'
                    || array_to_string(p.proconfig, ',') order by p.proname collate "C")
     from pg_proc p join pg_language l on l.oid = p.prolang where pg_temp.is_ours(p.oid)),
  array['platform_admin_network_note:plpgsql:true:v:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'platform_auto_response_decide:plpgsql:true:v:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'platform_auto_response_followup:plpgsql:true:v:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'platform_auto_response_in_force:plpgsql:true:s:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'platform_auto_response_kinds_read:plpgsql:true:s:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'platform_auto_response_list:plpgsql:true:s:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'platform_auto_response_purge:plpgsql:true:v:search_path=pg_catalog, pg_temp,lock_timeout=2s',
        'platform_auto_response_set:plpgsql:true:v:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'platform_auto_response_sweep:plpgsql:true:v:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC',
        'platform_auto_response_undo:plpgsql:true:v:search_path=pg_catalog, pg_temp,lock_timeout=2s,TimeZone=UTC'],
  '0484/27: all ten plpgsql SECURITY DEFINER with search_path pg_catalog, pg_temp (S11); the three reads STABLE; every one gives up a lock wait after 2 s (a lock_timeout, never a statement_timeout, which would not bound the call: S1)');
select is(
  (select array_agg(p.proname || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':'
                    || array_to_string(p.proconfig, ',') order by p.proname collate "C")
     from pg_proc p where pg_temp.is_private(p.oid)),
  array['_platform_auto_response_by_setter:false:v:search_path=pg_catalog, pg_temp',
        '_platform_auto_response_changes_guard:false:v:search_path=pg_catalog, pg_temp',
        '_platform_auto_response_cluster_epoch:false:v:search_path=pg_catalog, pg_temp',
        '_platform_auto_response_followups_guard:false:v:search_path=pg_catalog, pg_temp',
        '_platform_auto_response_kinds_guard:false:v:search_path=pg_catalog, pg_temp',
        '_platform_auto_response_live:false:s:search_path=pg_catalog, pg_temp',
        '_platform_auto_response_overflow_guard:false:v:search_path=pg_catalog, pg_temp',
        '_platform_auto_response_refuse_truncate:false:v:search_path=pg_catalog, pg_temp',
        '_platform_auto_response_state_guard:false:v:search_path=pg_catalog, pg_temp',
        '_platform_auto_responses_guard:false:v:search_path=pg_catalog, pg_temp'],
  '0484/28: the helpers and the trigger functions run with the caller''s rights (SECURITY INVOKER) and search_path pg_catalog, pg_temp');
select is(
  (select count(*)::int from pg_proc p
    where (pg_temp.is_ours(p.oid) or pg_temp.is_private(p.oid))
      and p.prosrc ~* '(auth\.uid|auth\.jwt|has_org_role|has_permission|is_org_member)'),
  0,
  '0484/29: no body names an organization-membership helper or the signed-in account, not even in a comment or a string');
select is(pg_temp.inv25_names(), '',
  '0484/30: as granted, INV-25 has nothing to say about these functions (authenticated cannot execute them)');

set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', 'b0484000-0000-4000-8000-000000000003', 'role', 'authenticated', 'aal', 'aal2')::text, true);
select is(
  (select array_agg(pg_temp.refusal(o.call) order by o.n) from ours o)
  || (select array_agg(pg_temp.refusal('select count(*) from public.' || c.relname) order by t.n) from tabs t join pg_class c on c.oid = t.rel)
  || array[pg_temp.refusal('update public.platform_auto_response_kinds set mode = ''on''')],
  (select array_agg('42501|permission denied for function ' || regexp_replace(o.sig, '^public\.|\(.*$', '', 'g') order by o.n) from ours o)
  || (select array_agg('42501|permission denied for table ' || c.relname order by t.n) from tabs t join pg_class c on c.oid = t.rel)
  || array['42501|permission denied for table platform_auto_response_kinds'],
  '0484/31: a signed-in member, even one holding the second step, can call none of the ten and can neither read nor change any table');
reset role;
set local role anon;
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
select is(
  (select array_agg(pg_temp.refusal(o.call) order by o.n) from ours o)
  || array[pg_temp.refusal('select count(*) from public.platform_auto_responses')],
  (select array_agg('42501|permission denied for function ' || regexp_replace(o.sig, '^public\.|\(.*$', '', 'g') order by o.n) from ours o)
  || array['42501|permission denied for table platform_auto_responses'],
  '0484/32: a signed-out caller can call none of the ten and cannot read the record');
reset role;
select set_config('request.jwt.claims', '', true);

-- If a grant to the member roles ever slipped in: INV-25 names every
-- function, and the second lock in each body still refuses the call before
-- anything is read or written. Undone by the savepoint.
savepoint slipped_grant;
do $$ declare r record; begin
  for r in select sig from pg_temp.ours loop
    execute format('grant execute on function %s to authenticated, anon', r.sig);
  end loop;
end $$;
select is(pg_temp.inv25_names(),
  'platform_admin_network_note, platform_auto_response_decide, platform_auto_response_followup, platform_auto_response_in_force, platform_auto_response_kinds_read, platform_auto_response_list, platform_auto_response_purge, platform_auto_response_set, platform_auto_response_sweep, platform_auto_response_undo',
  '0484/33: with EXECUTE granted to authenticated, INV-25 names all ten');
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', 'b0484000-0000-4000-8000-000000000003', 'role', 'authenticated', 'aal', 'aal2')::text, true);
select is(
  (select array_agg(pg_temp.refusal(o.call) order by o.n) from ours o)
  || array[pg_temp.refusal($$ select public.platform_auto_response_decide('[]', null, null) $$)],
  array_fill('42501|platform_auto_response_not_allowed'::text, array[11]),
  '0484/34: and even then the second lock refuses a signed-in member on all ten (also for an ask a function would refuse)');
reset role;
set local role anon;
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
select is(
  (select array_agg(pg_temp.refusal(o.call) order by o.n) from ours o),
  array_fill('42501|platform_auto_response_not_allowed'::text, array[10]),
  '0484/35: the second lock refuses a signed-out caller on all ten as well');
reset role;
select set_config('request.jwt.claims', '', true);
rollback to savepoint slipped_grant;
select is(
  (select count(*)::int from ours o
    where has_function_privilege('authenticated', o.sig::regprocedure, 'execute')
       or has_function_privilege('anon', o.sig::regprocedure, 'execute')),
  0,
  '0484/36: the savepoint took the grants back');

set local role service_role;
select is(
  (select array_agg(pg_temp.refusal('select count(*) from public.' || c.relname) order by t.n) from tabs t join pg_class c on c.oid = t.rel)
  || array[pg_temp.refusal('update public.platform_auto_response_state set all_off = false'),
           pg_temp.refusal('update public.platform_auto_response_kinds set mode = ''on'''),
           pg_temp.refusal($$ insert into public.platform_auto_response_changes (via, name, old_value, new_value) values ('database', 'all_off', 'false', 'true') $$),
           pg_temp.refusal('delete from public.platform_auto_responses'),
           pg_temp.refusal($$ insert into public.platform_admin_networks (source_hash, day) values (md5('x'), current_date) $$)],
  (select array_agg('42501|permission denied for table ' || c.relname order by t.n) from tabs t join pg_class c on c.oid = t.rel)
  || array['42501|permission denied for table platform_auto_response_state',
           '42501|permission denied for table platform_auto_response_kinds',
           '42501|permission denied for table platform_auto_response_changes',
           '42501|permission denied for table platform_auto_responses',
           '42501|permission denied for table platform_admin_networks'],
  '0484/37: service_role can neither read nor write any of the seven tables directly: the ten functions are the only way in');
reset role;

-- ── 3. The locks ────────────────────────────────────────────────────────────
select is(
  (select array_agg(p.proname || ':' || regexp_count(p.prosrc, 'pg_advisory_xact_lock\(4840001\)')
                    || ':' || regexp_count(p.prosrc, 'pg_try_advisory_xact_lock\(4840002\)') order by p.proname collate "C")
     from pg_proc p where pg_temp.is_ours(p.oid) or pg_temp.is_private(p.oid)),
  array['_platform_auto_response_by_setter:0:0', '_platform_auto_response_changes_guard:0:0',
        '_platform_auto_response_cluster_epoch:0:0', '_platform_auto_response_followups_guard:0:0',
        '_platform_auto_response_kinds_guard:0:0', '_platform_auto_response_live:0:0',
        '_platform_auto_response_overflow_guard:0:0', '_platform_auto_response_refuse_truncate:0:0',
        '_platform_auto_response_state_guard:0:0', '_platform_auto_responses_guard:0:0', 'platform_admin_network_note:0:0',
        'platform_auto_response_decide:1:0', 'platform_auto_response_followup:0:0', 'platform_auto_response_in_force:0:0',
        'platform_auto_response_kinds_read:0:0', 'platform_auto_response_list:0:0', 'platform_auto_response_purge:0:1',
        'platform_auto_response_set:1:0', 'platform_auto_response_sweep:0:1', 'platform_auto_response_undo:0:0'],
  '0484/38: only the decision and the setter name the decisions'' lock (4840001), once each; the sweep and the purge only try their own (4840002); the follow-up, the undo, the reads, the network note and the helpers take neither (M2)');
select is(
  (select array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text collate "C")
     from pg_proc p where p.prosrc ~ '484000[12]' and p.pronamespace::regnamespace::text not like 'pg\_temp%'),
  array['platform_auto_response_decide(jsonb,text[],jsonb)', 'platform_auto_response_purge()',
        'platform_auto_response_set(uuid,text,text,jsonb,jsonb,timestamp with time zone,text,text,uuid,timestamp with time zone)',
        'platform_auto_response_sweep()'],
  '0484/39: no other function in the database names this file''s lock keys');
select is(
  (select array_agg(p.proname || ':' || (p.prosrc ~* '\m(insert|update|delete|merge|truncate)\M')::text order by p.proname collate "C")
     from pg_proc p where pg_temp.is_ours(p.oid) and p.provolatile = 's'),
  array['platform_auto_response_in_force:false', 'platform_auto_response_kinds_read:false', 'platform_auto_response_list:false'],
  '0484/40: the three reads hold no write statement (none of the five write verbs appears as a word)');
-- Before the decisions' lock the decision reads only its kind's mode (a
-- kind that is off answers there), and the setter only the state and the
-- kind (which way the change goes); the record, the overflow and the
-- networks are read under it, so a duplicate, every cap and the flood
-- ceiling are counted in the same transaction as the row (two decisions
-- would otherwise both see the last free slot).
select is(
  (select array_agg(p.proname || ':'
                    || coalesce((select string_agg(distinct m[2], ',' order by m[2])
                                   from regexp_matches(left(p.prosrc, strpos(p.prosrc, 'pg_catalog.pg_advisory_xact_lock(4840001)')),
                                                       '\m(from|update|into|join)\s+public\.(platform_auto_respons\w*|platform_admin_network\w*)', 'g') m), '-')
                    || ':' || (strpos(p.prosrc, 'pg_catalog.pg_advisory_xact_lock(4840001)') > 0)::text
                    order by p.proname collate "C")
     from pg_proc p where pg_temp.is_ours(p.oid) and p.proname in ('platform_auto_response_decide', 'platform_auto_response_set')),
  array['platform_auto_response_decide:platform_auto_response_kinds:true',
        'platform_auto_response_set:platform_auto_response_kinds,platform_auto_response_state:true'],
  '0484/41: before the decisions'' lock the decision reads only its kind and the setter only the state and the kind; everything a cap counts is read under it');
select is(
  array[pg_temp.locks(),
        pg_temp.locks_after($$ select pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3)) $$),
        pg_temp.locks_after($$ select pg_temp.owner_do($q$update public.platform_auto_response_kinds set mode = 'record_only', record_only_since = now() where kind = 'prove_again_export_burst'$q$), pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3)) $$),
        pg_temp.locks_after($$ select pg_temp.dec('[]') $$),
        pg_temp.locks_after($$ select pg_temp.fup(gen_random_uuid(), 'applied') $$),
        pg_temp.locks_after($$ select pg_temp.undo(pg_temp.u(1), gen_random_uuid()) $$),
        pg_temp.locks_after($$ select pg_temp.undo(pg_temp.u(1), null, now()) $$),
        pg_temp.locks_after($$ select pg_temp.setv(pg_temp.u(1), 'all_off', null, 'true') $$),
        pg_temp.locks_after($$ select pg_temp.setv(pg_temp.u(1), 'per_hour', 'prove_again_export_burst', '5') $$),
        pg_temp.locks_after($$ select pg_temp.owner_do($q$update public.platform_auto_response_kinds set mode = 'record_only', record_only_since = now() where kind = 'prove_again_export_burst'$q$), pg_temp.setv(pg_temp.u(1), 'mode', 'prove_again_export_burst', '"off"') $$),
        pg_temp.locks_after($$ select pg_temp.setv(pg_temp.u(1), 'per_hour', 'prove_again_export_burst', '20', null, now()) $$),
        pg_temp.locks_after($$ select pg_temp.setv(pg_temp.u(1), 'mode', 'prove_again_export_burst', '"record_only"') $$),
        pg_temp.locks_after($$ select pg_temp.setv(pg_temp.u(1), 'all_off', null, 'false', null, now()) $$),
        pg_temp.locks_after($$ select pg_temp.setv(pg_temp.u(999), 'all_off', null, 'true') $$),
        pg_temp.locks_after($$ select pg_temp.sweep() $$),
        pg_temp.locks_after($$ select pg_temp.purge() $$),
        pg_temp.locks_after($$ select pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 3)), pg_temp.kread(), pg_temp.lst() $$),
        pg_temp.locks_after($$ select pg_temp.note(pg_temp.h(3)) $$)],
  array['auto:0', 'auto:0', 'auto:1', 'auto:0', 'auto:0', 'auto:0', 'auto:0', 'auto:0', 'auto:0', 'auto:0', 'auto:1', 'auto:1',
        'auto:1', 'auto:0', 'auto:0,try:1', 'auto:0,try:1', 'auto:0', 'auto:0'],
  '0484/42: held to the end of their transaction: a decision of a kind that is not off and the setter''s other directions (a raise, a release) take the decisions'' lock; a decision of a kind that is off, a follow-up, an undo (one or all), pressing all-off, lowering a cap or a mode, a refusal before the lock, the reads and the network note take none; the sweep and the purge only their own (M2)');
select is(
  pg_temp.const_json('public.platform_auto_response_decide(jsonb, text[], jsonb)', 'c_kinds'),
  '{"end_unexplained_session":   {"action": "end_session",        "target": "session",       "max_life": 0,       "pool": "people",   "reasons": ["passkey_unexplained_sign_in"]},
    "slow_public_source":        {"action": "slow_public_source", "target": "source",        "max_life": 900,     "pool": "source",   "reasons": ["public_order_paused", "public_return_paused", "public_catalog_paused", "share_link_paused", "unsubscribe_paused", "support_paused", "isbn_lookup_paused"]},
    "prove_again_new_place":     {"action": "prove_again",        "target": "session",       "max_life": 86400,   "pool": "people",   "reasons": ["sign_in_new_device", "sign_in_new_country"]},
    "prove_again_export_burst":  {"action": "prove_again",        "target": "account",       "max_life": 3600,    "pool": "people",   "reasons": ["security.export_rate_limited"]},
    "keep_restore_point":        {"action": "keep_restore_point", "target": "restore_point", "max_life": 2592000, "pool": "preserve", "reasons": ["mass_mutation"]},
    "pause_auto_delete":         {"action": "pause_auto_delete",  "target": "organization",  "max_life": 604800,  "pool": "preserve", "reasons": ["mass_mutation"]},
    "hold_invites_after_not_me": {"action": "hold_invites",       "target": "invite_set",    "max_life": 604800,  "pool": "own",      "reasons": ["sign_in_not_me"]},
    "require_code_after_not_me": {"action": "require_code_7d",    "target": "account",       "max_life": 604800,  "pool": "own",      "reasons": ["sign_in_not_me"]}}'::jsonb,
  '0484/43: the eight kinds as the design gives them after the integrator''s decisions: each kind''s action, target, longest life, pool (M5; the two "not me" kinds in no pool: R2-M1) and the fixed words that fire it (S9; no password reset or sign-in alert among a source''s: S4)');
select is(
  array[pg_temp.const_json('public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz)', 'c_kind_ranges'),
        pg_temp.const_json('public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz)', 'c_state_ranges')],
  array['{"end_unexplained_session":   {"per_hour": [0, 10],  "per_target_day": [0, 3], "life_seconds": [0, 0],           "rows_per_hour": [10, 1000]},
          "slow_public_source":        {"per_hour": [0, 200], "per_target_day": [0, 3], "life_seconds": [60, 900],        "rows_per_hour": [10, 1000]},
          "prove_again_new_place":     {"per_hour": [0, 200], "per_target_day": [0, 5], "life_seconds": [600, 86400],     "rows_per_hour": [10, 1000]},
          "prove_again_export_burst":  {"per_hour": [0, 50],  "per_target_day": [0, 5], "life_seconds": [300, 3600],      "rows_per_hour": [10, 1000]},
          "keep_restore_point":        {"per_hour": [0, 10],  "per_target_day": [0, 2], "life_seconds": [86400, 2592000], "rows_per_hour": [10, 1000]},
          "pause_auto_delete":         {"per_hour": [0, 10],  "per_target_day": [0, 2], "life_seconds": [86400, 604800],  "rows_per_hour": [10, 1000]},
          "hold_invites_after_not_me": {"per_hour": [0, 100], "per_target_day": [0, 2], "life_seconds": [3600, 604800],   "rows_per_hour": [10, 1000]},
          "require_code_after_not_me": {"per_hour": [0, 100], "per_target_day": [0, 2], "life_seconds": [3600, 604800],   "rows_per_hour": [10, 1000]}}'::jsonb,
        '{"org_people_per_day": [0, 50], "people_per_hour": [0, 100], "preserve_runaway_per_hour": [50, 200], "source_per_hour": [250, 1000]}'::jsonb],
  '0484/44: the written ranges of every cap: the setter keeps each change inside them; a kind''s flood ceiling at most 1,000 rows an hour (S7); the source pool''s hour never below slow_public_source''s most, 200 (M5); a preservation kind''s runaway bound across organizations 50 to 200 (R2-M2)');
with c as (
  select pg_temp.const_json('public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz)', 'c_kind_ranges') as kr,
         pg_temp.const_json('public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz)', 'c_state_ranges') as sr,
         pg_temp.const_json('public.platform_auto_response_decide(jsonb, text[], jsonb)', 'c_kinds') as ks)
select is(
  (select coalesce(array_agg(k.kind || '.' || n.name order by k.kind, n.name), '{}'::text[])
     from c, public.platform_auto_response_kinds k, unnest(array['per_hour', 'per_target_day', 'life_seconds', 'rows_per_hour']) n(name)
    where not ((k.caps ->> n.name)::int between (c.kr -> k.kind -> n.name ->> 0)::int and (c.kr -> k.kind -> n.name ->> 1)::int)
       or (c.kr -> k.kind -> 'life_seconds' ->> 1)::int <> (c.ks -> k.kind ->> 'max_life')::int)
  || (select coalesce(array_agg('state.' || e.key order by e.key), '{}'::text[])
        from c, public.platform_auto_response_state s, jsonb_each(s.caps) e
       where not ((e.value)::text::int between (c.sr -> e.key ->> 0)::int and (c.sr -> e.key ->> 1)::int)),
  '{}'::text[],
  '0484/45: every default cap is inside its range, and each kind''s longest life in the setter''s range is its longest life in the decision')
from c;

-- The setter's own write reaches the guards as its own statement: one
-- setting changed and undone, and if it was refused the context it was
-- refused in, as a diagnostic line.
create function pg_temp.probe() returns text language plpgsql as $$
declare
  v jsonb;
begin
  begin
    v := pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '99');
    raise exception 'pg_temp.probe: undone';
  exception when others then
    if sqlerrm <> 'pg_temp.probe: undone' then
      return 'probe raised ' || sqlstate;
    end if;
  end;
  return case when v ->> 'changed' = 'true' then 'the setter''s write passes its guard'
              else 'the setter''s write was refused: ' || v::text end;
end;
$$;
select diag(pg_temp.probe());

-- ── 4. Nothing acts unless every condition holds (point 1) ──────────────────
with d as (select pg_get_functiondef('public.platform_auto_response_decide(jsonb, text[], jsonb)'::regprocedure) as def)
select is(
  (select array_agg(regexp_replace(m[1], '\s+', ' ', 'g') order by n)
     from regexp_matches(d.def, '\m(insert\s+into\s+\S+|update\s+\S+|delete\s+from\s+\S+|merge\s+into\s+\S+|truncate\s+\S+)', 'gi')
          with ordinality as t(m, n)),
  array['update public.platform_auto_response_kinds', 'update public.platform_auto_response_kinds',
        'insert into public.platform_auto_response_overflow', 'update set', 'insert into public.platform_auto_responses'],
  '0484/46: the decision''s definition writes exactly five things: a kind''s trip, a kind''s runaway flag, an overflow count (insert or add to it) and the record')
from d;
with d as (select pg_get_functiondef('public.platform_auto_response_decide(jsonb, text[], jsonb)'::regprocedure) as def)
select is(
  array[(select string_agg(m[1], ' | ' order by n)
           from regexp_matches(d.def, 'update public\.platform_auto_response_kinds as k set (.+?) where ', 'g') with ordinality as t(m, n)),
        (d.def ~* 'set_config')::text,
        (d.def ~* '\m(update|into)\s+public\.platform_auto_response_(state|changes)')::text,
        (d.def ~ '\mall_off\s*:?=')::text,
        (select string_agg(m[1], ',') from regexp_matches(d.def, '\m((public|auth)\.\w+)\(', 'g') m)],
  array['tripped_at = v_now, tripped_cap = case when v_trip = ''kind'' then ''cap_kind_hour'' else ''cap_pool'' end | runaway_at = v_now',
        'false', 'false', 'false',
        'public.platform_auto_response_decide,public._platform_auto_response_cluster_epoch,public._platform_auto_response_live'],
  '0484/47: its two writes of a kind set the trip or the runaway flag and nothing else (never a mode); it never writes all_off, the state or a change row, never raises a flag, and the only functions it calls are this file''s two read-only helpers')
from d;
select is(
  (select array_agg(pg_temp.oc(pg_temp.dec(pg_temp.ask(k.kind, 3))) || ':' || (pg_temp.dec(pg_temp.ask(k.kind, 3)) ->> 'written')
                    order by k.n)
     from unnest(pg_temp.kinds()) with ordinality k(kind, n))
  || array[array_to_string(pg_temp.keys_of(pg_temp.dec(pg_temp.ask('slow_public_source', 3))), ','),
           pg_temp.q('select count(*) from public.platform_auto_responses'),
           pg_temp.q('select count(*) from public.platform_auto_response_overflow'),
           pg_temp.q('select count(*) from public.platform_auto_response_kinds where tripped_at is not null')],
  array_fill('skipped/kind_off:false'::text, array[8])
  || array['expires_at,mode,outcome,overflow,refused,response_id,runaway,shadow,took_slot,tripped,why_not,written', '0', '0', '0'],
  '0484/48: on a fresh database every kind is off: the best ask of each (armed, the signature checked, the admin clear) is skipped (kind_off) and nothing is written');
select is(
  (select jsonb_build_object(
            'refused', r -> 'refused', 'all_off', r #> '{state,all_off}',
            'kinds', (select jsonb_agg(x ->> 'kind') from jsonb_array_elements(r -> 'kinds') x),
            'modes', (select jsonb_agg(x ->> 'mode') from jsonb_array_elements(r -> 'kinds') x),
            'payloads', (select jsonb_agg(x -> 'signed_payload') from jsonb_array_elements(r -> 'kinds') x),
            'epoch', (r ->> 'cluster_epoch') ~ '^[0-9]{1,20}:[0-9]{1,10}$'
                     and r ->> 'cluster_epoch' = public._platform_auto_response_cluster_epoch())
     from (select pg_temp.kread() as r) q),
  jsonb_build_object('refused', null, 'all_off', false, 'kinds', to_jsonb(pg_temp.kinds()),
                     'modes', to_jsonb(array_fill('off'::text, array[8])), 'payloads', '[null, null, null, null, null, null, null, null]'::jsonb,
                     'epoch', true),
  '0484/49: the decision module reads the eight kinds in the design''s order, all off, none with a signed payload, and the database''s epoch now (system identifier:timeline)');
select count(*) as acted_rows_written_directly from (select pg_temp.raw(k, 50) from unnest(pg_temp.kinds()) k) x;
select is(
  (select array_agg(pg_temp.oi(pg_temp.inf(k.kind, pg_temp.tgt(k.kind, 50))) order by k.n)
     from unnest(pg_temp.kinds()) with ordinality k(kind, n)),
  array['false/single_act', 'false/kind_not_on', 'false/kind_not_on', 'false/kind_not_on', 'true:1', 'true:1',
        'false/kind_not_on', 'false/kind_not_on'],
  '0484/50: with an acted row on the target in the record (written directly), the in-force read is false for every restriction until its kind is on; a preservation acted is in force whatever its kind''s mode (M4: only a decision of a kind that is on ever writes one)');

-- One kind on, every condition held, then each one taken away in turn.
create function pg_temp.vary(p_case text) returns text language plpgsql as $$
declare
  v_kind   text := 'prove_again_export_burst';
  v_ask    jsonb := pg_temp.ask('prove_again_export_burst', 20, case when p_case = 'org_full' then pg_temp.o(20) end);
  v_web    jsonb := pg_temp.web();
  v_emails text[] := array['admin@example.test'];
  v_set    jsonb;
  v_on     text;
  v        jsonb;
begin
  perform pg_temp.fresh();
  v_on := pg_temp.turn_on(v_kind);
  if v_on <> 'on' then
    return v_on;
  end if;
  case p_case
    when 'all' then null;
    when 'not_armed' then v_web := v_web || '{"armed": false}';
    when 'signature_not_ok' then v_web := v_web || '{"signature_ok": false}';
    when 'epoch' then perform pg_temp.restored(v_kind);
    when 'admin_not_clear' then v_web := v_web || '{"admin_clear": false}';
    when 'all_off' then v_set := pg_temp.setv(pg_temp.u(1), 'all_off', null, 'true');
    when 'tripped' then
      update public.platform_auto_response_kinds set tripped_at = now(), tripped_cap = 'cap_kind_hour' where kind = v_kind;
    when 'record_only' then v_set := pg_temp.setv(pg_temp.u(1), 'mode', v_kind, '"record_only"');
    when 'off' then v_set := pg_temp.setv(pg_temp.u(1), 'mode', v_kind, '"off"');
    when 'kind_hour_full' then v_set := pg_temp.setv(pg_temp.u(1), 'per_hour', v_kind, '0');
    when 'pool_full' then v_set := pg_temp.setv(pg_temp.u(1), 'people_per_hour', null, '0');
    when 'target_full' then v_set := pg_temp.setv(pg_temp.u(1), 'per_target_day', v_kind, '0');
    when 'org_full' then v_set := pg_temp.setv(pg_temp.u(1), 'org_people_per_day', null, '0');
    when 'admin_target' then v_ask := pg_temp.ask(v_kind, 1);
    when 'no_list' then v_emails := '{}'::text[];
    when 'no_second_factor' then v_web := v_web || '{"skip": "no_second_factor"}';
    when 'not_eligible' then v_web := v_web || '{"skip": "not_eligible"}';
    when 'duplicate' then v := pg_temp.dec(v_ask);
    when 'unknown_account' then v_ask := pg_temp.ask(v_kind, 999);
  end case;
  if v_set is not null and v_set ->> 'changed' is distinct from 'true' then
    return 'setting refused: ' || v_set::text;
  end if;
  v := pg_temp.dec(v_ask, v_web, v_emails);
  return pg_temp.oc(v) || '|acted:' || (select count(*) from public.platform_auto_responses r where r.outcome = 'acted');
end;
$$;
select is(
  (select array_agg(c.c || '=' || pg_temp.vary(c.c) order by c.n)
     from unnest(array['all', 'not_armed', 'signature_not_ok', 'epoch', 'admin_not_clear', 'all_off', 'tripped', 'record_only',
                       'off', 'kind_hour_full', 'pool_full', 'target_full', 'org_full',
                       'admin_target', 'no_list', 'no_second_factor', 'not_eligible', 'duplicate', 'unknown_account'])
          with ordinality as c(c, n)),
  array['all=acted/-|acted:1', 'not_armed=would_have/not_armed|acted:0',
        'signature_not_ok=would_have/signature_invalid|acted:0', 'epoch=would_have/signature_invalid|acted:0',
        'admin_not_clear=skipped/cannot_tell|acted:0',
        'all_off=would_have/all_off|acted:0', 'tripped=would_have/kind_tripped|acted:0',
        'record_only=would_have/record_only|acted:0', 'off=skipped/kind_off|acted:0',
        'kind_hour_full=would_have/cap_kind_hour|acted:0', 'pool_full=would_have/cap_pool|acted:0',
        'target_full=skipped/cap_target|acted:0', 'org_full=skipped/cap_org|acted:0',
        'admin_target=skipped/admin_target|acted:0', 'no_list=skipped/cannot_tell|acted:0',
        'no_second_factor=skipped/no_second_factor|acted:0', 'not_eligible=skipped/not_eligible|acted:0',
        'duplicate=skipped/duplicate|acted:1', 'unknown_account=skipped/cannot_tell|acted:0'],
  '0484/51: with the kind on and every condition held the decision acts; take away any one (armed, the signature, the on''s epoch (a restore: S6), the admin clear, all-off, the trip, the mode, each cap, the admin target, the list, the web''s skip, a duplicate, a known account) and it does not');

-- ── 5. The locks on a mode and on all-off (point 2) ─────────────────────────
select pg_temp.fresh();
select is(
  array[pg_temp.refusal($$ update public.platform_auto_response_kinds set mode = 'on', mode_changed_at = now(), mode_changed_by = 'b0484000-0000-4000-8000-000000000001', mode_change_id = gen_random_uuid(), mode_signature = repeat('a', 64), review_ref = 'review-0484', record_only_since = now() - interval '8 days' where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ update public.platform_auto_response_kinds set mode = 'record_only', record_only_since = now() where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ update public.platform_auto_response_kinds set caps = caps || '{"per_hour": 5}' where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ update public.platform_auto_response_kinds set review_ref = 'review-0484' where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ insert into public.platform_auto_response_kinds (kind, caps) values ('slow_public_source', '{"per_hour": 1, "per_target_day": 1, "life_seconds": 60}') $$),
        pg_temp.refusal($$ delete from public.platform_auto_response_kinds where kind = 'slow_public_source' $$),
        pg_temp.refusal($$ update public.platform_auto_response_state set caps = caps || '{"people_per_hour": 100}' $$),
        pg_temp.refusal($$ update public.platform_auto_response_state set all_off_released_at = now() $$),
        pg_temp.refusal($$ update public.platform_auto_response_kinds set mode_epoch = '1:1' where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ insert into public.platform_auto_response_state (id) values (true) $$),
        pg_temp.refusal($$ delete from public.platform_auto_response_state $$),
        pg_temp.refusal($$ truncate public.platform_auto_response_state $$),
        pg_temp.refusal($$ truncate public.platform_auto_response_kinds $$),
        pg_temp.refusal($$ truncate public.platform_auto_responses, public.platform_auto_response_followups $$),
        pg_temp.refusal($$ truncate public.platform_auto_response_followups $$),
        pg_temp.refusal($$ truncate public.platform_auto_response_changes $$),
        pg_temp.refusal($$ truncate public.platform_auto_response_overflow $$)],
  array['55000|auto_response_on_refused', '55000|auto_response_kind_changed_wrongly',
        '55000|auto_response_kind_changed_wrongly', '55000|auto_response_kind_changed_wrongly',
        '55000|auto_response_kept', '55000|auto_response_kept', '55000|auto_response_state_changed_wrongly',
        '55000|auto_response_state_changed_wrongly', '55000|auto_response_kind_changed_wrongly',
        '55000|auto_response_kept', '55000|auto_response_kept', '55000|auto_response_truncate_refused',
        '55000|auto_response_truncate_refused', '55000|auto_response_truncate_refused',
        '55000|auto_response_truncate_refused', '55000|auto_response_truncate_refused',
        '55000|auto_response_truncate_refused'],
  '0484/52: written directly by the tables'' owner, a kind cannot be set on (even with everything an on carries), raised to record only, or have its caps, review or epoch changed; a kind or the state cannot be added or removed; the pools'' caps and the time of the last release cannot change; none of the six is truncated');
select is(
  array[pg_temp.refusal($$ select set_config('stockpilot.auto_response_set', pg_current_xact_id()::text, true); update public.platform_auto_response_kinds set mode = 'on', mode_changed_at = now(), mode_changed_by = 'b0484000-0000-4000-8000-000000000001', mode_change_id = gen_random_uuid(), mode_signature = repeat('a', 64), review_ref = 'review-0484', record_only_since = now() - interval '8 days' where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ select set_config('stockpilot.auto_response_set', pg_current_xact_id()::text, true); update public.platform_auto_response_kinds set mode = 'record_only', record_only_since = now() where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ select set_config('stockpilot.auto_response_set', pg_current_xact_id()::text, true); update public.platform_auto_response_state set caps = caps || '{"people_per_hour": 100}' $$)],
  array['55000|auto_response_on_refused', '55000|auto_response_kind_changed_wrongly', '55000|auto_response_state_changed_wrongly'],
  '0484/53: the setter''s flag raised by hand lets nothing through: only the setter''s own statement, run by the setter, may raise a mode');
update public.platform_auto_response_state set all_off = true;
select is(
  (select jsonb_build_object('all_off', s.all_off, 'via', s.all_off_via, 'by', s.all_off_by, 'at_now', s.all_off_at = now())
     from public.platform_auto_response_state s)
  || (select jsonb_build_object('changes', jsonb_agg(jsonb_build_object('via', c.via, 'actor', c.actor_user_id, 'name', c.name,
                                                                        'old', c.old_value, 'new', c.new_value,
                                                                        'at_now', c.changed_at = now())))
        from public.platform_auto_response_changes c),
  '{"all_off": true, "via": "database", "by": null, "at_now": true,
    "changes": [{"via": "database", "actor": null, "name": "all_off", "old": false, "new": true, "at_now": true}]}'::jsonb,
  '0484/54: all-off can be pressed directly in the database (the safe direction), and the press is recorded as a change made there');
select is(
  array[pg_temp.refusal('update public.platform_auto_response_state set all_off = false'),
        pg_temp.refusal($$ select set_config('stockpilot.auto_response_set', pg_current_xact_id()::text, true); update public.platform_auto_response_state set all_off = false, all_off_at = now(), all_off_by = 'b0484000-0000-4000-8000-000000000001', all_off_via = 'console' $$),
        pg_temp.refusal($$ update public.platform_auto_response_state set all_off_via = 'console', all_off_by = 'b0484000-0000-4000-8000-000000000001' $$),
        pg_temp.refusal($$ update public.platform_auto_response_changes set new_value = 'false' $$),
        pg_temp.refusal($$ delete from public.platform_auto_response_changes $$),
        pg_temp.try($$ update public.platform_auto_response_state set last_sweep_at = now(), last_sweep = '{"lapsed": 0, "hashes_cleared": 0, "networks_purged": 0}' $$)],
  array['55000|auto_response_rearm_refused', '55000|auto_response_rearm_refused',
        '55000|auto_response_state_changed_wrongly', '55000|auto_response_record_append_only',
        '55000|auto_response_record_append_only', 'ok'],
  '0484/55: once pressed, all-off is not released directly, not even with the flag raised by hand; its record is not rewritten; the change history is never changed or deleted; the sweep''s heartbeat columns stay free');
select is(
  array[pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'false')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'false', null, now() - interval '16 minutes')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'false', null, now())),
        pg_temp.q($$ select s.all_off || ':' || s.all_off_via || ':' || (s.all_off_by = 'b0484000-0000-4000-8000-000000000001') from public.platform_auto_response_state s $$),
        pg_temp.q($$ select c.name || ':' || c.old_value || ':' || c.new_value || ':' || (c.step_up_at = now()) from public.platform_auto_response_changes c where c.via = 'console' $$),
        pg_temp.q($$ select (s.all_off_released_at = now())::text from public.platform_auto_response_state s $$)],
  array['refused:step_up_stale', 'refused:step_up_stale', 'changed', 'false:console:true', 'all_off:true:false:true', 'true'],
  '0484/56: the setter releases all-off only with a step-up no older than 15 minutes; its change row keeps the step-up time, and the state the time of the release (M1)');

select pg_temp.turn_on('prove_again_export_burst');
select is(
  array[pg_temp.refusal($$ update public.platform_auto_response_kinds set mode = 'off' where kind = 'prove_again_export_burst' $$),
        pg_temp.q($$ select k.mode || ':' || (k.mode_changed_at = now()) || ':' || coalesce(k.mode_changed_by::text, '-') || ':' || coalesce(k.mode_signature, '-') || ':' || coalesce(k.mode_epoch, '-') || ':' || coalesce(k.mode_change_id::text, '-') || ':' || coalesce(k.review_ref, '-') || ':' || coalesce(k.record_only_since::text, '-') from public.platform_auto_response_kinds k where k.kind = 'prove_again_export_burst' $$),
        pg_temp.q($$ select c.via || ':' || c.old_value || ':' || c.new_value || ':' || coalesce(c.actor_user_id::text, '-') from public.platform_auto_response_changes c where c.via = 'database' and c.name = 'mode' $$)],
  array['no error', 'off:true:-:-:-:-:-:-', 'database:"on":"off":-'],
  '0484/57: a kind can be lowered to off directly (the safe direction): what belonged to the on goes with it, and the change is recorded as made in the database');
select is(
  array[pg_temp.refusal($$ update public.platform_auto_response_kinds set tripped_at = now(), tripped_cap = 'cap_kind_hour' where kind = 'prove_again_export_burst' $$),
        pg_temp.turn_on('prove_again_export_burst'),
        pg_temp.refusal($$ update public.platform_auto_response_kinds set tripped_at = now(), tripped_cap = 'cap_kind_hour' where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ update public.platform_auto_response_kinds set tripped_at = null, tripped_cap = null where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ update public.platform_auto_response_kinds set tripped_cap = 'cap_pool' where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ select set_config('stockpilot.auto_response_set', pg_current_xact_id()::text, true); update public.platform_auto_response_kinds set tripped_at = null, tripped_cap = null where kind = 'prove_again_export_burst' $$),
        pg_temp.refusal($$ update public.platform_auto_response_kinds set tripped_at = now(), tripped_cap = 'cap_kind_hour' where kind = 'keep_restore_point' $$),
        pg_temp.refusal($$ update public.platform_auto_response_kinds set mode = 'off' where kind = 'prove_again_export_burst' $$),
        pg_temp.q($$ select k.mode || ':' || coalesce(k.tripped_cap, '-') from public.platform_auto_response_kinds k where k.kind = 'prove_again_export_burst' $$)],
  array['23514|new row for relation "platform_auto_response_kinds" violates check constraint "platform_auto_response_kinds_tripped"',
        'on', 'no error', '55000|auto_response_resume_refused', '55000|auto_response_resume_refused',
        '55000|auto_response_resume_refused',
        '23514|new row for relation "platform_auto_response_kinds" violates check constraint "platform_auto_response_kinds_tripped"',
        'no error', 'off:-'],
  '0484/58: a trip may be added directly, to a kind that is on and not a preservation only; it is never cleared or changed but by the setter''s resume, or by lowering the kind to off, which ends it');

select pg_temp.fresh();
select pg_temp.ready('prove_again_export_burst');
select pg_temp.setv(pg_temp.u(1), 'mode', 'require_code_after_not_me', '"record_only"') ->> 'changed';
select is(
  array[pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', null)),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now() - interval '16 minutes')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now() + interval '2 minutes')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), null)),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'a review')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'review-0484')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484-1234')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484 person@example.test')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', null)),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', '')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', 'abc')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', repeat('A', 64))),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', repeat('a', 63))),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', repeat('a', 64), null)),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', repeat('a', 64),
                                   (select c.id from public.platform_auto_response_changes c order by c.changed_at limit 1))),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', repeat('a', 64), gen_random_uuid(), null)),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', repeat('a', 64), gen_random_uuid(),
                                   date_trunc('milliseconds', now()) - interval '1 microsecond')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', repeat('a', 64), gen_random_uuid(),
                                   date_trunc('milliseconds', now()) - interval '2 minutes')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', repeat('a', 64), gen_random_uuid(),
                                   date_trunc('milliseconds', now()) + interval '10 seconds')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484', repeat('a', 64), gen_random_uuid(),
                                   date_trunc('milliseconds', now()), '"off"')),
        pg_temp.oc2(pg_temp.set_on('require_code_after_not_me')),
        pg_temp.oc2(pg_temp.set_on('hold_invites_after_not_me')),
        pg_temp.q($$ select string_agg(k.kind || ':' || k.mode, ',' order by k.kind collate "C") from public.platform_auto_response_kinds k where k.mode <> 'off' $$)],
  array['refused:step_up_stale', 'refused:step_up_stale', 'refused:step_up_stale', 'refused:no_review', 'refused:no_review',
        'refused:no_review', 'refused:no_review', 'refused:no_review', 'refused:no_signature', 'refused:no_signature', 'refused:not_a_signature', 'refused:not_a_signature',
        'refused:not_a_signature', 'refused:not_a_change', 'refused:not_a_change', 'refused:not_a_change',
        'refused:not_a_change', 'refused:not_a_change', 'refused:not_a_change', 'refused:changed_by_someone_else',
        'refused:record_only_too_short', 'refused:record_only_too_short',
        'prove_again_export_burst:record_only,require_code_after_not_me:record_only'],
  '0484/59: the setter refuses an on with a fixed word: a step-up missing, stale or ahead of the clock (step_up_stale); no review, or one not of the form REVIEW-nnnn (S9); a signature empty or not 64 lowercase hex digits; a change id missing or used before, a signed time missing, not whole milliseconds, a minute old or ahead of the clock (not_a_change); a stale view (changed_by_someone_else); record only for less than 7 days, or never (record_only_too_short); nothing changes');
select is(
  array[pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'true')),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'false', null, now())),
        pg_temp.q($$ select k.mode from public.platform_auto_response_kinds k where k.kind = 'prove_again_export_burst' $$)],
  array['changed', 'refused:all_off', 'changed', 'record_only'],
  '0484/60: and while all-off is pressed (all_off); a kind in record only is never tripped (the table''s check), so an on never meets a trip');
select is(
  pg_temp.oc2(pg_temp.set_on('prove_again_export_burst', now(), 'REVIEW-0484-1',
                             '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
                             'f0484000-0000-4000-8000-000000000001', date_trunc('milliseconds', now()) - interval '30 seconds')),
  'changed',
  '0484/61: with everything it asks for, the setter sets the kind on');
select is(
  (select jsonb_build_object('mode', k.mode, 'sig', k.mode_signature, 'change', k.mode_change_id,
                             'at', k.mode_changed_at = date_trunc('milliseconds', now()) - interval '30 seconds',
                             'by', k.mode_changed_by = pg_temp.u(1), 'review', k.review_ref,
                             'since_kept', k.record_only_since = now() - interval '8 days',
                             'epoch', k.mode_epoch = public._platform_auto_response_cluster_epoch())
     from public.platform_auto_response_kinds k where k.kind = 'prove_again_export_burst')
  || (select jsonb_build_object('change_row', jsonb_build_object('via', c.via, 'name', c.name, 'old', c.old_value, 'new', c.new_value,
                                                                 'review', c.review_ref, 'sig', c.mode_signature,
                                                                 'step_up', c.step_up_at = now(), 'at', c.changed_at = now()))
        from public.platform_auto_response_changes c where c.id = 'f0484000-0000-4000-8000-000000000001'),
  '{"mode": "on", "sig": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "change": "f0484000-0000-4000-8000-000000000001", "at": true, "by": true, "review": "REVIEW-0484-1", "since_kept": true,
    "epoch": true,
    "change_row": {"via": "console", "name": "mode", "old": "record_only", "new": "on", "review": "REVIEW-0484-1",
                   "sig": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "step_up": true, "at": true}}'::jsonb,
  '0484/62: the on is stored as given: the signature is kept, its shape checked and its value not (the web checks it), with the change id, the signed time and the database''s epoch now (S6); the change row, made by the same call, keeps the review, the signature and the step-up time');
select is(
  (select x ->> 'signed_payload' from jsonb_array_elements(pg_temp.kread() -> 'kinds') x where x ->> 'kind' = 'prove_again_export_burst'),
  'auto-response/mode/v2|prove_again_export_burst|on|'
  || to_char((date_trunc('milliseconds', now()) - interval '30 seconds') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  || '|b0484000-0000-4000-8000-000000000001|f0484000-0000-4000-8000-000000000001|'
  || public._platform_auto_response_cluster_epoch(),
  '0484/63: the decision module reads the text the signature covers, word for word: auto-response/mode/v2|kind|on|changed_at|actor|change_id|epoch, the epoch the database''s now, which a restore cannot bring back (S6)');
select is(
  array[coalesce(current_setting('stockpilot.auto_response_set', true), ''),
        array_to_string(pg_temp.keys_of(pg_temp.setv(pg_temp.u(1), 'per_hour', 'prove_again_export_burst', '9')), ',')],
  array['', 'change_id,changed,changed_at,kind,name,new_value,old_value,refused'],
  '0484/64: after the setter returns its flag is down; its answer has the designed keys');
select pg_temp.ready('require_code_after_not_me');
select is(
  array[pg_temp.oc2(pg_temp.set_on('require_code_after_not_me')),
        pg_temp.refusal($$ select pg_temp.owner_do('update public.platform_auto_response_changes set changed_at = changed_at - interval ''73 hours'' where name = ''mode'' and new_value = ''"on"''') $$),
        pg_temp.oc2(pg_temp.set_on('require_code_after_not_me'))],
  array['refused:one_at_a_time', 'no error', 'changed'],
  '0484/65: one kind at a time: another kind goes on only 72 hours after the last went on');
select is(
  array[pg_temp.oc2(pg_temp.setv(null, 'all_off', null, 'true')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(999), 'all_off', null, 'true')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(90), 'all_off', null, 'true')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'everything', null, 'true')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'not_a_kind', '"off"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', null, '"off"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', 'slow_public_source', 'true')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'slow_public_source', '"ON"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, '"true"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '1.5')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '"3"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '-1')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'resume', 'slow_public_source', 'true')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'global_per_hour', null, '100')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'account_per_day', null, '1')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'rows_per_hour', null, '100')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'source_per_hour', 'slow_public_source', '300')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '201', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'life_seconds', 'slow_public_source', '901', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'life_seconds', 'slow_public_source', '59')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'life_seconds', 'end_unexplained_session', '1', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'people_per_hour', null, '101', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'source_per_hour', null, '249')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'source_per_hour', null, '1001', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'rows_per_hour', 'slow_public_source', '9')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'rows_per_hour', 'slow_public_source', '1001', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'false')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'resume', 'slow_public_source', null, null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '101')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'people_per_hour', null, '21', null, now() - interval '16 minutes')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '101', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '50')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '50')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'slow_public_source', '49', '100'))],
  array['refused:no_actor', 'refused:unknown_actor', 'refused:unknown_actor', 'refused:not_a_name', 'refused:not_a_kind',
        'refused:not_a_kind', 'refused:not_a_kind', 'refused:not_a_value', 'refused:not_a_value', 'refused:not_a_value',
        'refused:not_a_value', 'refused:not_a_value', 'refused:not_a_value',
        'refused:not_a_name', 'refused:not_a_name', 'refused:not_a_kind', 'refused:not_a_kind',
        'refused:out_of_range', 'refused:out_of_range', 'refused:out_of_range', 'refused:out_of_range',
        'refused:out_of_range', 'refused:out_of_range', 'refused:out_of_range', 'refused:out_of_range',
        'refused:out_of_range', 'refused:unchanged',
        'refused:not_tripped', 'refused:step_up_stale', 'refused:step_up_stale', 'changed', 'changed', 'refused:unchanged',
        'refused:changed_by_someone_else'],
  '0484/66: every other refusal of the setter is a fixed word, never raised: no actor, an unknown or deleted actor, a name (the old global and account caps are none: M5, M6), a kind or a value that is not one, a cap outside its written range (a source''s hour past 200, the source pool below 250, a flood ceiling below 10 or past 1,000), no change, a resume of a kind not tripped, a cap raised without a fresh step-up (lowering needs none), a stale view');

-- ── 6. The caps (point 3; M3, M5, M6) ───────────────────────────────────────
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.setv(pg_temp.u(1), 'per_hour', 'prove_again_export_burst', '2') ->> 'changed';
select is(
  (select array_agg(pg_temp.oc(d) || ':' || coalesce(d ->> 'tripped', '-') || ':' || (d ->> 'took_slot') order by g)
     from generate_series(21, 25) g, lateral (select pg_temp.dec(pg_temp.ask('prove_again_export_burst', g)) as d) x),
  array['acted/-:-:true', 'acted/-:-:true', 'would_have/cap_kind_hour:kind:false', 'would_have/kind_tripped:-:false',
        'would_have/kind_tripped:-:false'],
  '0484/67: the kind''s hour cap: two act, the third finds the hour full and trips the kind, and every later decision would have acted but the kind is tripped');
select is(
  (select array_agg(k.kind || ':' || coalesce(k.tripped_cap, '-') || ':' || coalesce((k.tripped_at = now())::text, '-')
                    order by array_position(pg_temp.kinds(), k.kind))
     from public.platform_auto_response_kinds k),
  array['end_unexplained_session:-:-', 'slow_public_source:-:-', 'prove_again_new_place:-:-',
        'prove_again_export_burst:cap_kind_hour:true', 'keep_restore_point:-:-', 'pause_auto_delete:-:-',
        'hold_invites_after_not_me:-:-', 'require_code_after_not_me:-:-'],
  '0484/68: the trip is on that kind only, with when and which cap');
select is(
  array[pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'resume', 'prove_again_export_burst', null)),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'resume', 'prove_again_export_burst', null, null, now())),
        pg_temp.q($$ select coalesce(tripped_at::text, 'none') from public.platform_auto_response_kinds where kind = 'prove_again_export_burst' $$),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 26))),
        pg_temp.q($$ select tripped_cap from public.platform_auto_response_kinds where kind = 'prove_again_export_burst' $$)],
  array['refused:step_up_stale', 'changed', 'none', 'would_have/cap_kind_hour', 'cap_kind_hour'],
  '0484/69: a trip stays until the console''s resume with a fresh step-up; with the hour still full the next decision trips the kind again');
select pg_temp.fresh();
select pg_temp.ready('prove_again_export_burst');
select pg_temp.setv(pg_temp.u(1), 'per_hour', 'prove_again_export_burst', '2') ->> 'changed';
select is(
  (select array_agg(pg_temp.oc(d) || ':' || coalesce(d ->> 'tripped', '-') || ':' || (d ->> 'took_slot') order by g)
     from generate_series(21, 23) g, lateral (select pg_temp.dec(pg_temp.ask('prove_again_export_burst', g)) as d) x)
  || array[pg_temp.q('select count(*) from public.platform_auto_response_kinds where tripped_at is not null')],
  array['would_have/record_only:-:true', 'would_have/record_only:-:true', 'would_have/shadow_cap_kind_hour:-:false', '0'],
  '0484/70: in record only the would-have rows fill the shadow tally: the third finds it full (shadow_cap_kind_hour: where record only would have tripped) and nothing trips (M3)');
select pg_temp.fresh();
select pg_temp.note(pg_temp.h(99)) ->> 'noted';
select pg_temp.turn_on('slow_public_source');
select pg_temp.turn_on('keep_restore_point');
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('require_code_after_not_me');
select pg_temp.ready('prove_again_new_place');
select pg_temp.setv(pg_temp.u(1), 'people_per_hour', null, '3') ->> 'changed';
select is(
  (select array_agg(pg_temp.oc(d) || ':' || coalesce(d ->> 'tripped', '-') order by g)
     from generate_series(21, 25) g, lateral (select pg_temp.dec(pg_temp.ask('prove_again_export_burst', g)) as d) x)
  || array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 26))),
           pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 29))),
           pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 27))),
           pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 28))),
           pg_temp.q($$ select string_agg(k.kind || ':' || k.tripped_cap, ',' order by k.kind) from public.platform_auto_response_kinds k where k.tripped_at is not null $$)],
  array['acted/-:-', 'acted/-:-', 'acted/-:-', 'would_have/cap_pool:pool', 'would_have/kind_tripped:-',
        'would_have/shadow_cap_pool', 'acted/-', 'acted/-', 'acted/-', 'prove_again_export_burst:cap_pool'],
  '0484/71: the people''s hour: past it the people kinds that are on trip (pool); a people kind in record only records that it would have (shadow_cap_pool) and is not tripped; a "not me" kind (in no pool: R2-M1), a preservation and a source are not touched and act (M5)');
select pg_temp.fresh();
select pg_temp.ready('prove_again_new_place');
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.setv(pg_temp.u(1), 'people_per_hour', null, '2') ->> 'changed';
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 30))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 31))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 32))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 33))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 34))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 35))),
        pg_temp.q($$ select string_agg(k.kind || ':' || k.tripped_cap, ',' order by k.kind) from public.platform_auto_response_kinds k where k.tripped_at is not null $$)],
  array['would_have/record_only', 'would_have/record_only', 'acted/-', 'acted/-', 'would_have/shadow_cap_pool',
        'would_have/cap_pool', 'prove_again_export_burst:cap_pool'],
  '0484/72: would-have rows never count against a live cap: two of a kind in record only leave the people''s hour (2) to the kind that acts; the shadow tally counts both kinds and shows where record only would have tripped (M3)');
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 36), pg_temp.web() || '{"armed": false}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 36), pg_temp.web() || '{"armed": false}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 36))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 36))),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 36)))],
  array['would_have/not_armed', 'skipped/duplicate', 'acted/-', 'skipped/duplicate', 'true:1'],
  '0484/73: a real action dedupes only against actions in force: a would-have row on the target (the host not armed) does not stop it; decisions that would not act dedupe among themselves (M3)');
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 40))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 40))),
        pg_temp.undo_of(pg_temp.u(40)),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 40))),
        pg_temp.undo_of(pg_temp.u(40)),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 40))),
        pg_temp.q('select count(*) from public.platform_auto_response_kinds where tripped_at is not null')],
  array['acted/-', 'skipped/duplicate', 'undone:1', 'acted/-', 'undone:1', 'skipped/cap_target', '0'],
  '0484/74: the target cap: the same kind on the same account at most per_target_day times in 24 hours, undone actions counted; past it the decision is skipped and nothing trips');
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('hold_invites_after_not_me');
select pg_temp.turn_on('require_code_after_not_me');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 41)) ->> 'response_id')::uuid);
select pg_temp.age_row((select id from rid where n = 1), '2 hours');
insert into rid values (2, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 41)) ->> 'response_id')::uuid);
select is(
  array[pg_temp.q($$ select string_agg(r.outcome, ',' order by x.n) from rid x join public.platform_auto_responses r on r.id = x.id $$),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 41))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('hold_invites_after_not_me', 41))),
        pg_temp.age_row((select id from rid where n = 2), '2 hours'),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 41))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 41)))],
  array['acted,acted', 'acted/-', 'acted/-', 'aged', 'skipped/cap_target', 'skipped/duplicate'],
  '0484/75: the per-target cap is per kind: two export prompts on an account use up that kind only, and the account''s own "not me" code requirement and invite hold still act (M6)');
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('require_code_after_not_me');
select pg_temp.setv(pg_temp.u(1), 'org_people_per_day', null, '2') ->> 'changed';
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 50, pg_temp.o(5)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 51, pg_temp.o(5)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 52, pg_temp.o(5)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 53, pg_temp.o(6)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 54))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 55, pg_temp.o(5)))),
        pg_temp.q('select count(*) from public.platform_auto_response_kinds where tripped_at is not null')],
  array['acted/-', 'acted/-', 'skipped/cap_org', 'acted/-', 'acted/-', 'acted/-', '0'],
  '0484/76: one organization''s prove-again actions: past org_people_per_day the decision is skipped (cap_org) and nothing trips; the "not me" kinds are not counted or held by it (M6)');
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.setv(pg_temp.u(1), 'per_hour', 'prove_again_export_burst', '3') ->> 'changed';
insert into public.platform_auto_response_overflow (kind, hour, decisions, slots, why_not_counts)
values ('prove_again_export_burst', date_trunc('hour', now()) - interval '1 hour', 4, 3, '{"record_only": 3, "not_eligible": 1}');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 60))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 61), pg_temp.web() || '{"armed": false}'))],
  array['acted/-', 'would_have/shadow_cap_kind_hour'],
  '0484/77: the slots counted past the flood ceiling are shadow slots: a real decision does not count them, a decision that would not act does (M3)');

-- ── 7. The admin's exemption, the database's half (point 4) ─────────────────
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('prove_again_new_place');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 1))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 1), pg_temp.web(), array['  ADMIN@Example.TEST  '])),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 2), pg_temp.web(), array['admin@example.test', 'second.admin@example.test'])),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 999))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 70), pg_temp.web(), '{}'::text[])),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 70), pg_temp.web(), null)),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 70), pg_temp.web(), array_fill('someone@example.test'::text, array[21]))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 70), pg_temp.web(), array['admin@example.test', null])),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 70), pg_temp.web(), array['admin@example.test', 'not an address'])),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 70), pg_temp.web(), array['admin@example.test', ''])),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 70)))],
  array['skipped/admin_target', 'skipped/admin_target', 'skipped/admin_target', 'skipped/cannot_tell',
        'skipped/cannot_tell', 'skipped/cannot_tell', 'skipped/cannot_tell', 'skipped/cannot_tell', 'skipped/cannot_tell',
        'skipped/cannot_tell', 'acted/-'],
  '0484/78: an account whose sign-in email is on the allowlist is never acted on (spaces and capitals on either side folded); an account that cannot be read, and a list that is empty, missing, longer than 20 or holds anything that is not an address, is cannot_tell');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 1))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 71) || jsonb_build_object('target_session_id', pg_temp.s(72)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 71) || jsonb_build_object('target_session_id', pg_temp.s(999)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 71) || jsonb_build_object('target_session_id', pg_temp.s(1)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 71)))],
  array['skipped/admin_target', 'skipped/cannot_tell', 'skipped/cannot_tell', 'skipped/cannot_tell', 'acted/-'],
  '0484/79: a session target: the admin''s own session is admin_target; a session that does not exist, or belongs to another account than the one named, is cannot_tell');
select pg_temp.turn_on('slow_public_source');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 50))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 51), pg_temp.web() || jsonb_build_object('admin_networks', jsonb_build_array(pg_temp.h(52))))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 52), pg_temp.web() || jsonb_build_object('admin_networks', jsonb_build_array(pg_temp.h(52))))),
        pg_temp.note(pg_temp.h(53)) ->> 'noted',
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 53))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 54))),
        pg_temp.q($$ insert into public.platform_admin_networks (source_hash, day) values (md5('0484 source 55'), current_date - 5) returning 'noted before' $$),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 55)))],
  array['skipped/cannot_tell', 'acted/-', 'skipped/admin_target', 'true', 'skipped/admin_target', 'acted/-', 'noted before',
        'skipped/admin_target'],
  '0484/80: a source: with no network of the admin known for its day (none noted, none passed) it is cannot_tell; a hash the web passes or one noted on any day is admin_target; otherwise it acts');
select is(
  array[pg_temp.blind(pg_temp.ask('slow_public_source', 56)),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 57)))],
  array['skipped/cannot_tell', 'acted/-'],
  '0484/81: a read that fails (the admin networks unreadable) is cannot_tell, never acted; readable again, the next source acts');
select pg_temp.turn_on('pause_auto_delete');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('pause_auto_delete', 58), pg_temp.web() || '{"admin_clear": false}', '{}'::text[])),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('pause_auto_delete', 59), pg_temp.web(), null)),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('pause_auto_delete', 60), pg_temp.web() || '{"armed": false}', null))],
  array['acted/-', 'acted/-', 'would_have/not_armed'],
  '0484/82: a preservation targets an organization and only preserves: it does not depend on the admin exemption (an empty or missing list, the web''s admin_clear false), only on everything else an action needs (M4)');

-- ── 8. The record (point 5) ─────────────────────────────────────────────────
select pg_temp.fresh();
select is(
  array[pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80) $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"signal_reason": "person@example.test"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"signal_ref": "person@example.test"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"signal_ref": "/var/data/file"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"origin": "person@example.test"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"target_kind": "person@example.test"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"action": "person@example.test"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"outcome": "skipped", "why_not": "person@example.test"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"mode": "person@example.test"}') $$),
        pg_temp.try($$ select pg_temp.raw('slow_public_source', 80, '{"target_source_hash": "203.0.113.7"}') $$),
        pg_temp.try($$ select pg_temp.raw('slow_public_source', 80, '{"family": "person@example.test"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"params": {"note": "person@example.test"}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"params": {"path": "/home/someone"}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"params": {"note": "two words"}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"params": {"Note": "word"}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"params": {"n": {"a": 1}}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"params": {"n": [1]}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"params": {"n": 1.5}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"params": {"n": -1}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"params": {"n": 7, "w": "word", "b": true}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"outcome": "acted", "why_not": "duplicate"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"outcome": "skipped", "why_not": "duplicate", "took_slot": true}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"mode": "record_only"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"armed": false}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"outcome": "would_have", "why_not": "record_only", "took_slot": true}') $$),
        pg_temp.try($$ select pg_temp.raw('slow_public_source', 80, '{"signal_reason": "public_return_paused", "signal_ref": "public_return_paused|2026-01-01T00:00Z"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"signal_reason": "sign_in_not_me"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"signal_ref": "sign_in_not_me|2026-01-01T00:00Z"}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"signal_ref": "4155550100"}') $$),
        pg_temp.try($$ select pg_temp.raw('slow_public_source', 80, '{"family": "password_reset", "signal_reason": "password_reset_paused", "signal_ref": "password_reset_paused|2026-01-01T00:00Z"}') $$),
        pg_temp.try($$ select pg_temp.raw('slow_public_source', 80, '{"family": "sign_in_alert", "signal_reason": "sign_in_alert_paused", "signal_ref": "sign_in_alert_paused|2026-01-01T00:00Z"}') $$),
        pg_temp.try($$ select pg_temp.raw('slow_public_source', 80, '{"params": {"step": 2, "minutes": 10}}') $$),
        pg_temp.try($$ select pg_temp.raw('slow_public_source', 80, '{"params": {"step": 1, "minutes": 10}}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"signal_ref": "security.export_rate_limited|2026-01-01T00:00Z"}') $$),
        pg_temp.try($$ select pg_temp.raw('pause_auto_delete', 80, '{"outcome": "would_have", "why_not": "shadow_cap_pool", "took_slot": false}') $$),
        pg_temp.try($$ select pg_temp.raw('prove_again_export_burst', 80, '{"outcome": "would_have", "why_not": "cap_pool", "took_slot": false, "mode": "record_only"}') $$)],
  array['ok'] || array_fill('23514'::text, array[30]) || array['ok', '23514', 'ok', '23514', '23514'],
  '0484/83: the record''s own checks (S9): no text column takes an email, an address, a path, a long number or typed words (each a fixed word, a row id or reason|minute of its own reason, or a 32-digit hash); a kind takes only its own signal words; params are a source''s step of its chain and nothing else; no source is slowed on password reset or the sign-in alert (S4); an outcome agrees with its why_not, its slot and the mode it was decided in; no pool cap on a preservation');
select pg_temp.raw('prove_again_export_burst', 81) is not null as a_decision_to_follow_up;
select is(
  array[pg_temp.try($$ insert into public.platform_auto_response_changes (via, actor_user_id, name, old_value, new_value) values ('console', 'b0484000-0000-4000-8000-000000000001', 'person@example.test', '1', '2') $$),
        pg_temp.try($$ insert into public.platform_auto_response_changes (via, actor_user_id, name, kind, old_value, new_value, step_up_at, review_ref, mode_signature) values ('console', 'b0484000-0000-4000-8000-000000000001', 'mode', 'prove_again_export_burst', '"record_only"', '"on"', now(), 'person@example.test', repeat('a', 64)) $$),
        pg_temp.try($$ insert into public.platform_auto_response_changes (via, actor_user_id, name, kind, old_value, new_value, review_ref, mode_signature) values ('console', 'b0484000-0000-4000-8000-000000000001', 'mode', 'prove_again_export_burst', '"record_only"', '"on"', 'REVIEW-0484', repeat('a', 64)) $$),
        pg_temp.try($$ insert into public.platform_auto_response_changes (via, name, old_value, new_value) values ('database', 'all_off', 'true', 'false') $$),
        pg_temp.try($$ insert into public.platform_auto_response_changes (via, name, old_value, new_value) values ('database', 'all_off', 'false', 'true') $$),
        pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step, detail) select id, 'applied', '{"note": "person@example.test"}' from public.platform_auto_responses limit 1 $$),
        pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step, detail) select id, 'applied', '{"path": "/home/someone"}' from public.platform_auto_responses limit 1 $$),
        pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step, actor_user_id) select id, 'applied', 'b0484000-0000-4000-8000-000000000001' from public.platform_auto_responses limit 1 $$),
        pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step) select id, 'person@example.test' from public.platform_auto_responses limit 1 $$),
        pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step, detail) select id, 'applied', '{"took_ms": 12, "reason": "timeout", "retried": true}' from public.platform_auto_responses limit 1 $$),
        pg_temp.try($$ insert into public.platform_auto_response_overflow (kind, hour, decisions) values ('prove_again_export_burst', date_trunc('hour', now()) + interval '1 minute', 1) $$),
        pg_temp.try($$ insert into public.platform_auto_response_overflow (kind, hour, decisions, why_not_counts) values ('prove_again_export_burst', date_trunc('hour', now()), 1, '{"person@example.test": 1}') $$),
        pg_temp.try($$ insert into public.platform_admin_networks (source_hash, day) values ('203.0.113.7', current_date) $$),
        pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step, detail) select id, 'apply_failed', '{"code": 4155550100}' from public.platform_auto_responses limit 1 $$),
        pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step, detail) select id, 'apply_failed', '{"name": "Jordan"}' from public.platform_auto_responses limit 1 $$),
        pg_temp.try($$ insert into public.platform_auto_response_changes (via, actor_user_id, name, kind, old_value, new_value, step_up_at, review_ref, mode_signature) values ('console', 'b0484000-0000-4000-8000-000000000001', 'mode', 'prove_again_export_burst', '"record_only"', '"on"', now(), 'review-0484', repeat('a', 64)) $$),
        pg_temp.try($$ insert into public.platform_auto_response_changes (via, actor_user_id, name, kind, old_value, new_value, step_up_at, review_ref, mode_signature) values ('console', 'b0484000-0000-4000-8000-000000000001', 'mode', 'prove_again_export_burst', '"record_only"', '"on"', now(), 'REVIEW-0484-1', repeat('a', 64)) $$)],
  array['23514', '23514', '23514', '23514', 'ok', '23514', '23514', '23514', '23514', 'ok', '23514', '23514', '23514',
        '23514', '23514', '23514', 'ok'],
  '0484/84: the other tables'' checks (S9): a change''s name and review are fixed forms (REVIEW-nnnn), an on without its step-up time is refused, the database may only press all-off; a follow-up''s step and detail are fixed words and numbers up to 100,000 (no phone number, no name), its actor an undo''s only; an overflow hour is a clock hour with known words; a network is a hash, never an address');
with c as (select pg_temp.const_json('public.platform_auto_response_decide(jsonb, text[], jsonb)', 'c_kinds') as ks)
select is(
  (select array_agg(pg_temp.try(format('select pg_temp.raw(%L, 82, %L)', k.kind, jsonb_build_object('life', (c.ks -> k.kind ->> 'max_life')::int)))
                    || '/' || pg_temp.try(format('select pg_temp.raw(%L, 82, %L)', k.kind, jsonb_build_object('life', (c.ks -> k.kind ->> 'max_life')::int + 1)))
                    || '/' || pg_temp.try(format('select pg_temp.set_kind_caps(%L, %L)', k.kind, jsonb_build_object('life_seconds', (c.ks -> k.kind ->> 'max_life')::int)))
                    || '/' || pg_temp.try(format('select pg_temp.set_kind_caps(%L, %L)', k.kind, jsonb_build_object('life_seconds', (c.ks -> k.kind ->> 'max_life')::int + 1)))
                    order by k.n)
     from c, unnest(pg_temp.kinds()) with ordinality k(kind, n)),
  array_fill('ok/23514/ok/23514'::text, array[8]),
  '0484/85: no decision of a kind lives past the kind''s longest life, and no kind''s caps can name a longer one: the checks hold the decision''s own constant')
from (select 1) one;
select pg_temp.fresh();
select pg_temp.ready('prove_again_export_burst');
select pg_temp.setv(pg_temp.u(1), 'rows_per_hour', 'prove_again_export_burst', '10') ->> 'changed';
select is(
  (select array_agg((d ->> 'written') || ':' || (d ->> 'overflow') || ':' || pg_temp.oc(d) order by g)
     from generate_series(101, 112) g,
          lateral (select pg_temp.dec(pg_temp.ask('prove_again_export_burst', g), pg_temp.web() || '{"skip": "not_eligible"}') as d) x),
  array_fill('true:false:skipped/not_eligible'::text, array[10]) || array_fill('false:true:skipped/not_eligible'::text, array[2]),
  '0484/86: the flood ceiling: past the kind''s rows_per_hour rows in a clock hour a decision that did not act is counted, not written');
select is(
  array[(select pg_temp.oc(d) || ':' || (d ->> 'written') from (select pg_temp.dec(pg_temp.ask('prove_again_export_burst', 113)) as d) x),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst')),
        (select pg_temp.oc(d) || ':' || (d ->> 'written') from (select pg_temp.dec(pg_temp.ask('prove_again_export_burst', 114)) as d) x),
        pg_temp.q('select count(*) from public.platform_auto_responses'),
        pg_temp.q('select decisions || '':'' || slots || '':'' || why_not_counts::text from public.platform_auto_response_overflow')],
  array['would_have/record_only:false', 'changed', 'acted/-:true', '11',
        '3:1:{"record_only": 1, "not_eligible": 2}'],
  '0484/87: past the ceiling a would-have decision is counted with its slot; one that acted is always a row');
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
truncate rid;
insert into rid values (81, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 81)) ->> 'response_id')::uuid);
insert into rid values (82, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 82)) ->> 'response_id')::uuid);
insert into rid values (83, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 81)) ->> 'response_id')::uuid);
select is(
  array[pg_temp.oc2(pg_temp.fup((select id from rid where n = 81), 'applied')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 81), 'applied')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 81), 'apply_failed')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 82), 'apply_failed', '{"reason": "timeout", "attempt": 1}')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 82), 'apply_failed', '{"reason": "timeout", "attempt": 2}')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 82), 'applied')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 82), 'undone')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 82), 'applied', '{"note": "person@example.test"}')),
        pg_temp.oc2(pg_temp.fup(gen_random_uuid(), 'applied')),
        pg_temp.oc2(pg_temp.fup(null, 'applied')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 83), 'applied')),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 81))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 81)))],
  array['recorded', 'refused:already_applied', 'refused:already_applied', 'recorded', 'recorded', 'recorded',
        'refused:not_a_step', 'refused:not_detail', 'refused:not_a_response', 'refused:not_a_response', 'refused:not_acted',
        'undone:1', 'refused:already_undone'],
  '0484/88: the follow-ups: applied once, apply_failed as often as it fails, undone once; every refusal a fixed word');
select is(
  array[pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step) select id, 'applied' from rid where n = 81 $$),
        pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step, actor_user_id) select id, 'undone', 'b0484000-0000-4000-8000-000000000001' from rid where n = 81 $$),
        pg_temp.try($$ insert into public.platform_auto_response_followups (response_id, step) select id, 'apply_failed' from rid where n = 81 $$)],
  array['23505', '23505', 'ok'],
  '0484/89: and the table holds it too: a second applied or undone of one decision is refused whoever writes it');
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('end_unexplained_session');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 120)) ->> 'response_id')::uuid);
insert into rid values (2, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 121)) ->> 'response_id')::uuid);
insert into rid values (3, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 122)) ->> 'response_id')::uuid);
insert into rid values (4, (pg_temp.dec(pg_temp.ask('end_unexplained_session', 123)) ->> 'response_id')::uuid);
insert into rid values (5, (pg_temp.dec(pg_temp.ask('end_unexplained_session', 124)) ->> 'response_id')::uuid);
select is(
  array[(select count(*)::text from generate_series(1, 200) g
          where pg_temp.oc2(pg_temp.fup((select id from rid where n = 1), 'apply_failed', '{"reason": "timeout"}')) = 'recorded'),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 1), 'apply_failed')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 1), 'applied')),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 2))),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 2), 'applied')),
        pg_temp.age_row((select id from rid where n = 3), '2 hours'),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 3), 'applied')),
        pg_temp.age_row((select id from rid where n = 4), '2 hours'),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 4), 'applied')),
        pg_temp.oc2(pg_temp.fup((select id from rid where n = 5), 'applied'))],
  array['10', 'refused:too_many_failures', 'recorded', 'undone:1', 'refused:already_undone', 'aged', 'refused:expired',
        'aged', 'refused:expired', 'recorded'],
  '0484/90: a decision keeps at most 10 apply_failed follow-ups (of 200 tries: S3); applied is refused for a decision undone or expired, and for a single act more than an hour after its decision (S12)');
select pg_temp.fresh();
select pg_temp.note(pg_temp.h(99)) ->> 'noted';
select pg_temp.turn_on('slow_public_source');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('slow_public_source', 1)) ->> 'response_id')::uuid);
insert into rid values (2, (pg_temp.dec(pg_temp.ask('slow_public_source', 2)) ->> 'response_id')::uuid);
select pg_temp.age_row((select id from rid where n = 1), '2 days');
select pg_temp.age_row((select id from rid where n = 2), '1 day');
insert into public.platform_admin_networks (source_hash, day) values (pg_temp.h(60), current_date - 3), (pg_temp.h(61), current_date - 2);
select is(
  array[(pg_temp.sweep() - 'swept_at')::text, (pg_temp.sweep() - 'swept_at')::text],
  array['{"busy": false, "more": false, "lapsed": 2, "hashes_cleared": 1, "networks_purged": 1}',
        '{"busy": false, "more": false, "lapsed": 0, "hashes_cleared": 0, "networks_purged": 0}'],
  '0484/91: the sweep: both expired actions lapse, the hash of the one that ended more than 24 hours ago is cleared, the admin''s networks of more than 2 days back go; run again it finds nothing');
select is(
  array[(select (r.target_source_hash is null)::text from public.platform_auto_responses r where r.id = (select id from rid where n = 1)),
        (select (r.target_source_hash = pg_temp.h(2))::text from public.platform_auto_responses r where r.id = (select id from rid where n = 2)),
        (select string_agg(f.step, ',' order by f.step) from public.platform_auto_response_followups f where f.response_id = (select id from rid where n = 1)),
        (select string_agg(f.step, ',' order by f.step) from public.platform_auto_response_followups f where f.response_id = (select id from rid where n = 2)),
        (select string_agg(n.day::text, ',' order by n.day) from public.platform_admin_networks n),
        (select (s.last_sweep_at = now())::text || ' ' || s.last_sweep::text from public.platform_auto_response_state s)],
  array['true', 'true', 'hash_cleared,lapsed', 'lapsed', (current_date - 2)::text || ',' || current_date::text,
        'true {"lapsed": 0, "hashes_cleared": 0, "networks_purged": 0}'],
  '0484/92: the source hash is cleared 24 hours after the decision ends (with a follow-up saying so) and kept until then; the heartbeat is on the state row');
insert into public.platform_auto_response_overflow (kind, hour, decisions, slots) values ('prove_again_export_burst', date_trunc('hour', now()), 5, 1);
select is(
  array[pg_temp.refusal($$ update public.platform_auto_responses set params = '{"step": 2, "minutes": 10}' where id = (select id from rid where n = 2) $$),
        pg_temp.refusal($$ update public.platform_auto_responses set target_source_hash = null where id = (select id from rid where n = 2) $$),
        pg_temp.refusal($$ update public.platform_auto_responses set signal_reason = 'public_order_paused_again' where id = (select id from rid where n = 1) $$),
        pg_temp.refusal($$ delete from public.platform_auto_responses where id = (select id from rid where n = 1) $$),
        pg_temp.refusal($$ update public.platform_auto_response_followups set step = 'applied' where response_id = (select id from rid where n = 1) and step = 'lapsed' $$),
        pg_temp.refusal($$ delete from public.platform_auto_response_followups where response_id = (select id from rid where n = 1) $$),
        pg_temp.refusal($$ update public.platform_auto_response_changes set actor_user_id = null $$),
        pg_temp.refusal($$ delete from public.platform_auto_response_changes $$),
        pg_temp.refusal($$ update public.platform_auto_response_overflow set decisions = decisions - 1 $$),
        pg_temp.refusal($$ update public.platform_auto_response_overflow set hour = hour - interval '1 hour' $$),
        pg_temp.refusal($$ delete from public.platform_auto_response_overflow $$),
        pg_temp.refusal($$ update public.platform_auto_response_overflow set decisions = decisions + 1 $$)],
  array['55000|auto_response_record_append_only', '55000|auto_response_record_append_only',
        '55000|auto_response_record_append_only', '55000|auto_response_record_append_only',
        '55000|auto_response_record_append_only', '55000|auto_response_record_append_only',
        '55000|auto_response_record_append_only', '55000|auto_response_record_append_only',
        '55000|auto_response_overflow_changed_wrongly', '55000|auto_response_overflow_changed_wrongly',
        '55000|auto_response_overflow_changed_wrongly', 'no error'],
  '0484/93: written directly by the tables'' owner, a decision is never changed (its hash not cleared early) or deleted early, a follow-up never changed or deleted while its decision is kept, a change row never touched, an overflow count only goes up');
select pg_temp.age_row((select id from rid where n = 1), '401 days');
insert into public.platform_auto_response_overflow (kind, hour, decisions) values ('slow_public_source', date_trunc('hour', now()) - interval '401 days', 1);
select is(
  array[(pg_temp.purge())::text,
        pg_temp.q($$ select count(*) from public.platform_auto_responses where id = (select id from rid where n = 1) $$),
        pg_temp.q($$ select count(*) from public.platform_auto_response_followups where response_id = (select id from rid where n = 1) $$),
        pg_temp.q($$ select count(*) from public.platform_auto_responses where id = (select id from rid where n = 2) $$),
        pg_temp.q($$ select (count(*) > 0)::text from public.platform_auto_response_changes $$),
        pg_temp.q($$ select count(*) from public.platform_auto_response_overflow $$)],
  array['{"busy": false, "more": false, "deleted": 1, "overflow_deleted": 1}', '0', '0', '1', 'true', '1'],
  '0484/94: the purge removes an action 400 days old with its follow-ups, and an old overflow hour; the rest, and every change row, stay');
select pg_temp.fresh();
truncate rid;
insert into rid values (1, pg_temp.raw('prove_again_export_burst', 90, jsonb_build_object('decided_at', now() - interval '91 days')));
insert into rid values (2, pg_temp.raw('prove_again_export_burst', 91, jsonb_build_object('decided_at', now() - interval '91 days', 'outcome', 'would_have', 'why_not', 'record_only', 'took_slot', true, 'mode', 'record_only')));
insert into rid values (3, pg_temp.raw('prove_again_export_burst', 92, jsonb_build_object('decided_at', now() - interval '89 days', 'outcome', 'skipped', 'why_not', 'cap_target')));
insert into rid values (4, pg_temp.raw('prove_again_export_burst', 93, jsonb_build_object('decided_at', now() - interval '401 days')));
insert into public.platform_auto_response_overflow (kind, hour, decisions) values ('prove_again_export_burst', date_trunc('hour', now()) - interval '91 days', 1),
                                                                                   ('prove_again_export_burst', date_trunc('hour', now()) - interval '89 days', 1);
select is(
  array[pg_temp.refusal($$ delete from public.platform_auto_responses where id = (select id from rid where n = 1) $$),
        pg_temp.try($$ delete from public.platform_auto_responses where id = (select id from rid where n = 2) $$),
        pg_temp.refusal($$ delete from public.platform_auto_responses where id = (select id from rid where n = 3) $$),
        pg_temp.refusal($$ delete from public.platform_auto_response_overflow where hour > now() - interval '90 days' $$),
        (pg_temp.purge())::text,
        pg_temp.q($$ select string_agg(x.n::text, ',' order by x.n) from rid x join public.platform_auto_responses r on r.id = x.id $$),
        pg_temp.q($$ select count(*) from public.platform_auto_response_overflow $$)],
  array['55000|auto_response_record_append_only', 'ok', '55000|auto_response_record_append_only',
        '55000|auto_response_overflow_changed_wrongly',
        '{"busy": false, "more": false, "deleted": 2, "overflow_deleted": 1}', '1,3', '1'],
  '0484/95: an action is kept 400 days; a decision that did not act, and an overflow count, 90 (S7): the guard and the purge hold the same two numbers');

-- ── 9. The in-force read (point 6; M1, M4, S5, S6) ──────────────────────────
select pg_temp.fresh();
select pg_temp.note(pg_temp.h(99)) ->> 'noted';
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('slow_public_source');
select pg_temp.turn_on('pause_auto_delete');
select pg_temp.turn_on('keep_restore_point');
-- Each on an hour old: only all-off and its release decide below.
select pg_temp.age_kind(k, '1 hour') from unnest(array['prove_again_export_burst', 'slow_public_source', 'pause_auto_delete', 'keep_restore_point']) k;
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 87)) ->> 'response_id')::uuid);
insert into rid values (2, (pg_temp.dec(pg_temp.ask('slow_public_source', 87)) ->> 'response_id')::uuid);
insert into rid values (3, (pg_temp.dec(pg_temp.ask('pause_auto_delete', 87)) ->> 'response_id')::uuid);
insert into rid values (4, (pg_temp.dec(pg_temp.ask('keep_restore_point', 87)) ->> 'response_id')::uuid);
select is(
  array[pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 87))),
        pg_temp.oi(pg_temp.inf('slow_public_source', pg_temp.tgt('slow_public_source', 87))),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 87))),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 87))),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 87) || jsonb_build_object('object_id', pg_temp.x(87)))),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 87) || jsonb_build_object('object_id', pg_temp.x(88)))),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 88))),
        pg_temp.oi(pg_temp.inf('hold_invites_after_not_me', pg_temp.tgt('hold_invites_after_not_me', 87)))],
  array['true:1', 'true:1', 'true:1', 'true:1', 'true:1', 'false/none', 'false/none', 'false/kind_not_on'],
  '0484/96: with the kind on, an acted decision is in force on its target (a restore point by its organization, or by its organization and object) and on no other');
select is(
  (select jsonb_build_object('keys', array_to_string(pg_temp.keys_of(i), ','),
                             'row_keys', array_to_string(pg_temp.keys_of(i -> 'rows' -> 0), ','),
                             'the_row', (i #>> '{rows,0,response_id}')::uuid = (select id from rid where n = 1),
                             'preservation', i -> 'preservation',
                             'change_named', (i ->> 'kind_mode_change_id') is not null,
                             'signature', i ->> 'kind_mode_signature' = repeat('a', 64),
                             'payload', i ->> 'kind_signed_payload'
                                        = (select x ->> 'signed_payload' from jsonb_array_elements(pg_temp.kread() -> 'kinds') x
                                            where x ->> 'kind' = 'prove_again_export_burst'),
                             'preservation_payload', pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 87)) -> 'kind_signed_payload')
     from (select pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 87)) as i) q),
  '{"keys": "in_force,kind,kind_mode_change_id,kind_mode_signature,kind_signed_payload,preservation,refused,rows,why_not",
    "row_keys": "decided_at,expires_at,object_id,params,response_id", "the_row": true, "preservation": false,
    "change_named": true, "signature": true, "payload": true, "preservation_payload": null}'::jsonb,
  '0484/97: the answer names the decision, says whether the kind is a preservation, and for a restriction gives the on''s signature and the text it covers, which the web checks at this read (the same text the decision module reads); a preservation has none to check');
select pg_temp.setv(pg_temp.u(1), 'all_off', null, 'true') ->> 'changed';
select is(
  array[pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 87))),
        pg_temp.oi(pg_temp.inf('slow_public_source', pg_temp.tgt('slow_public_source', 87))),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 87))),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 87)))],
  array['false/all_off', 'false/all_off', 'true:1', 'true:1'],
  '0484/98: all-off pressed: no restriction is in force; the two preservations stay in force (the integrator''s decision on Q2)');
select pg_temp.setv(pg_temp.u(1), 'all_off', null, 'false', null, now()) ->> 'changed';
-- Time passes after the release (now() stands still in one transaction):
-- the release a second back, the four decisions two.
select pg_temp.age_release('1 second');
select pg_temp.age_row(r.id, '2 seconds') from rid r;
select is(
  array[pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 87))),
        pg_temp.oi(pg_temp.inf('slow_public_source', pg_temp.tgt('slow_public_source', 87))),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 87))),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 87))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 87))),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 87)))],
  array['false/none', 'false/none', 'true:1', 'true:1', 'acted/-', 'true:1'],
  '0484/99: releasing all-off revives nothing: a restriction decided before the release is never in force again and is not a duplicate (the next decision acts and is in force); the preservations stayed in force throughout (M1)');
insert into rid values (5, (select r.id from public.platform_auto_responses r where r.kind = 'prove_again_export_burst' and r.decided_at = now()));
select is(
  array[pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 5))),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 87))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'pause_auto_delete', '"record_only"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'pause_auto_delete', '"record_only"', null, now())),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 87))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'keep_restore_point', '"off"', null, now())),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 87))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'true')),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 87), null)),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 87), '{}'::text[])),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 3))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 3), now())),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 87))),
        pg_temp.age_row((select id from rid where n = 4), '31 days'),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 87)))],
  array['undone:1', 'false/none', 'refused:step_up_stale', 'changed', 'true:1', 'changed', 'true:1', 'changed', 'true:1',
        'true:1', 'refused:step_up_stale', 'undone:1', 'false/none', 'aged', 'false/none'],
  '0484/100: undone, a restriction is not in force; a preservation stays in force when its kind is lowered (with the fresh code that needs: R2-S2) or turned off, all-off is pressed or the list is missing, until it is undone with a fresh code or expires; lowering a kind neither releases nor revives it (M4)');
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 89)) ->> 'response_id')::uuid);
select is(
  array[pg_temp.age_kind('prove_again_export_burst', '10 minutes'),
        pg_temp.age_row((select id from rid where n = 1), '5 minutes'),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 89))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'prove_again_export_burst', '"record_only"')),
        pg_temp.ready('prove_again_export_burst'),
        pg_temp.oc2(pg_temp.set_on('prove_again_export_burst')),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 89)))],
  array['aged', 'aged', 'true:1', 'changed', 'ready', 'changed', 'false/none'],
  '0484/101: a restriction decided under an earlier on does not come back when the kind is set on again');
select is(
  array[pg_temp.oi(pg_temp.inf('not_a_kind', '{}')),
        pg_temp.oi(pg_temp.inf(null, '{}')),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', null)),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', '[]')),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', '{}')),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', jsonb_build_object('session_id', pg_temp.s(87)))),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', '{"user_id": "not-a-uuid"}')),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 87) || '{"extra": 1}')),
        pg_temp.oi(pg_temp.inf('slow_public_source', '{"family": "public_order", "source_hash": "ABC"}')),
        pg_temp.oi(pg_temp.inf('slow_public_source', jsonb_build_object('source_hash', pg_temp.h(1)))),
        pg_temp.oi(pg_temp.inf('end_unexplained_session', pg_temp.tgt('end_unexplained_session', 87)))],
  array['refused:not_a_kind', 'refused:not_a_kind', 'refused:not_a_target', 'refused:not_a_target', 'refused:not_a_target',
        'refused:not_a_target', 'refused:not_a_target', 'refused:not_a_target', 'refused:not_a_target',
        'refused:not_a_target', 'false/single_act'],
  '0484/102: the read refuses a kind or a target that is not one; a single act (ending a session) is never in force');
select pg_temp.fresh();
select pg_temp.note(pg_temp.h(99)) ->> 'noted';
select pg_temp.note(pg_temp.h(97)) ->> 'noted';
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('slow_public_source');
select pg_temp.turn_on('pause_auto_delete');
-- Actions written directly (the decision would never take them): on the
-- admin's account, on an account that does not exist, on a source the
-- admin was noted on; and two ordinary ones.
select count(*) as acted_rows_written_directly
  from (select pg_temp.raw('prove_again_export_burst', 1) union all select pg_temp.raw('prove_again_export_burst', 999)
        union all select pg_temp.raw('prove_again_export_burst', 96) union all select pg_temp.raw('slow_public_source', 97)
        union all select pg_temp.raw('pause_auto_delete', 96)) x;
select is(
  array[pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 1))),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 1), array['  ADMIN@Example.TEST '])),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 1), array['someone@example.test'])),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 999))),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 96))),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 96), '{}'::text[])),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 96), null)),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 96), array['admin@example.test', 'not an address'])),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 96), array_fill('a@example.test'::text, array[21]))),
        pg_temp.oi(pg_temp.inf('slow_public_source', pg_temp.tgt('slow_public_source', 97))),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 96), null))],
  array['false/admin_target', 'false/admin_target', 'true:1', 'false/cannot_tell', 'true:1', 'false/cannot_tell',
        'false/cannot_tell', 'false/cannot_tell', 'false/cannot_tell', 'false/admin_target', 'true:1'],
  '0484/103: the in-force read takes the admin list at every read: a restriction on an account on the list (spaces and capitals folded), or on a source the admin was noted on, is not in force; an account that cannot be read, or a list that is empty, missing, too long or holds a non-address, is cannot_tell; a preservation does not read it (S5)');
select is(
  array[pg_temp.restored('prove_again_export_burst'),
        pg_temp.oi(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 96))),
        coalesce(pg_temp.inf('prove_again_export_burst', pg_temp.tgt('prove_again_export_burst', 96)) ->> 'kind_signed_payload', 'none'),
        pg_temp.lst() #>> '{kinds,3,in_force}',
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 95))),
        pg_temp.oi(pg_temp.inf('slow_public_source', pg_temp.tgt('slow_public_source', 99))),
        pg_temp.restored('pause_auto_delete'),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 96)))],
  array['restored', 'false/epoch_changed', 'none', '0', 'would_have/signature_invalid', 'false/none', 'restored', 'true:1'],
  '0484/104: an on kept under another database epoch (a restore into another cluster, a point-in-time recovery) is not on: its restrictions are not in force and its decisions do not act, until it is set on again; a preservation stays in force (S6)');


-- ── 10. The undo, the decision''s refusals, the console''s read, the network note
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('pause_auto_delete');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 94)) ->> 'response_id')::uuid);
insert into rid values (2, (pg_temp.dec(pg_temp.ask('pause_auto_delete', 94)) ->> 'response_id')::uuid);
insert into rid values (3, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 94)) ->> 'response_id')::uuid);
select is(
  array[pg_temp.oc2(pg_temp.undo(null, (select id from rid where n = 1))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(999), (select id from rid where n = 1))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(90), (select id from rid where n = 1))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), gen_random_uuid())),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 3))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 2))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 2), now() - interval '16 minutes')),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 1))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 1))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 2), now())),
        pg_temp.q($$ select string_agg(f.step || ':' || (f.actor_user_id = 'b0484000-0000-4000-8000-000000000001') || ':' || f.detail::text, ',' order by r.n) from rid r join public.platform_auto_response_followups f on f.response_id = r.id $$)],
  array['refused:no_actor', 'refused:unknown_actor', 'refused:unknown_actor', 'refused:not_a_response', 'refused:not_acted',
        'refused:step_up_stale', 'refused:step_up_stale', 'undone:1', 'refused:already_undone', 'undone:1',
        'undone:true:{"was_in_force": true},undone:true:{"was_in_force": true}'],
  '0484/105: the undo: a restriction needs no code, a preservation a fresh step-up; each refusal a fixed word; the follow-up keeps who undid it and whether it was in force');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 95)) ->> 'response_id')::uuid);
insert into rid values (2, (pg_temp.dec(pg_temp.ask('pause_auto_delete', 95)) ->> 'response_id')::uuid);
select is(
  array[pg_temp.oc2(pg_temp.undo(pg_temp.u(1), null)),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), null, now())),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), null, now())),
        pg_temp.q($$ select count(*) from public.platform_auto_response_followups where step = 'undone' and detail = '{"all": true}' $$)],
  array['refused:step_up_stale', 'undone:2', 'undone:0', '2'],
  '0484/106: undo everything in force needs a fresh step-up and undoes each action once');
select pg_temp.fresh();
select is(
  array[pg_temp.oc(pg_temp.dec(null)),
        pg_temp.oc(pg_temp.dec('[]')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"note": "x"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"kind": "everything"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"signal_reason": "Free Text"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"signal_reason": "sign_in_not_me"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"signal_ref": "person@example.test"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || jsonb_build_object('signal_ref', pg_temp.mref('other_reason')))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || jsonb_build_object('signal_ref', pg_temp.mref('security.export_rate_limited', now() + interval '1 hour')))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"signal_ref": "security.export_rate_limited|2026-13-01T00:00Z"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"signal_ref": "security.export_rate_limited|2026-02-30T00:00Z"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 3) - 'target_session_id')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || jsonb_build_object('target_session_id', pg_temp.s(3)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"target_user_id": "not-a-uuid"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"target_user_id": 7}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) - 'family')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || '{"family": "public_api"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || '{"family": "password_reset"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || jsonb_build_object('target_source_hash', upper(pg_temp.h(3))))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 3) - 'target_object_id')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || jsonb_build_object('signal_reason', 'public_return_paused', 'signal_ref', pg_temp.mref('public_return_paused')))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || jsonb_build_object('signal_ref', pg_temp.e(3)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || jsonb_build_object('family', 'password_reset', 'signal_reason', 'password_reset_paused', 'signal_ref', pg_temp.mref('password_reset_paused')))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"params": {"n": {"a": 1}}}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"params": {"note": "person@example.test"}}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"params": {"a": 1, "b": 1, "c": 1, "d": 1, "e": 1, "f": 1, "g": 1, "h": 1, "i": 1}}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || '{"params": {"step": 2, "minutes": 5}}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || '{"params": {"step": 4, "minutes": 20}}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"life_seconds": 3601}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"life_seconds": -1}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3) || '{"life_seconds": "3600"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || '{"life_seconds": 600}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('end_unexplained_session', 3) || '{"life_seconds": 1}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3), '{"signature_ok": true, "admin_clear": true}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3), pg_temp.web() || '{"armed": "yes"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3), pg_temp.web() || '{"extra": true}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3), pg_temp.web() || '{"skip": "free text"}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3), pg_temp.web() || jsonb_build_object('admin_networks', (select jsonb_agg(pg_temp.h(g)) from generate_series(1, 51) g)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 3), pg_temp.web() || '{"admin_networks": ["203.0.113.7"]}')),
        pg_temp.q('select count(*) from public.platform_auto_responses')],
  array['refused:not_an_ask', 'refused:not_an_ask', 'refused:not_an_ask', 'refused:not_a_kind',
        'refused:not_a_signal', 'refused:not_a_signal', 'refused:not_a_signal', 'refused:not_a_signal',
        'refused:not_a_signal', 'refused:not_a_signal', 'refused:not_a_signal',
        'refused:not_a_target', 'refused:not_a_target', 'refused:not_a_target', 'refused:not_a_target',
        'refused:not_a_target', 'refused:not_a_target', 'refused:not_a_target', 'refused:not_a_target', 'refused:not_a_target',
        'refused:not_a_signal', 'refused:not_a_signal', 'refused:not_a_signal',
        'refused:not_params', 'refused:not_params', 'refused:not_params', 'refused:not_params', 'refused:not_params',
        'refused:not_a_life', 'refused:not_a_life', 'refused:not_a_life', 'refused:not_a_life', 'refused:not_a_life',
        'refused:not_web', 'refused:not_web', 'refused:not_web', 'refused:not_web', 'refused:not_web', 'refused:not_web',
        '0'],
  '0484/107: the decision refuses with a fixed word, never raised and writing nothing, an ask, a kind, a signal (another kind''s word, a minute ahead of the clock or not a date), a target (a source on password reset: S4), params, a life or a web view that is not one');
select pg_temp.turn_on('slow_public_source');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 3) || jsonb_build_object('signal_ref', pg_temp.mref('public_order_paused', date_trunc('day', now()) - interval '1 minute')),
                               pg_temp.web() || jsonb_build_object('admin_networks', jsonb_build_array(pg_temp.h(99))))),
        pg_temp.q($$ select (expires_at = decided_at)::text from public.platform_auto_responses where target_source_hash = md5('0484 source 3') $$),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 4), pg_temp.web() || jsonb_build_object('admin_networks', jsonb_build_array(pg_temp.h(99))))),
        pg_temp.q($$ select (expires_at = least(now() + interval '300 seconds', date_trunc('day', now()) + interval '1 day'))::text from public.platform_auto_responses where target_source_hash = md5('0484 source 4') $$)],
  array['skipped/not_eligible', 'true', 'acted/-', 'true'],
  '0484/108: a source is never slowed past the end of its hash''s UTC day: a refusal of a day that has ended is not_eligible');
select pg_temp.fresh();
select pg_temp.note(pg_temp.h(99)) ->> 'noted';
select pg_temp.turn_on('slow_public_source');
select pg_temp.dec(pg_temp.ask('slow_public_source', 100)) ->> 'outcome';
select pg_temp.dec(pg_temp.ask('slow_public_source', 101), pg_temp.web() || '{"armed": false}') ->> 'outcome';
select is(
  (select jsonb_build_object(
            'keys', array_to_string(pg_temp.keys_of(l), ','),
            'sources', (select jsonb_agg(x ->> 'source' order by x ->> 'source') from jsonb_array_elements(l -> 'responses') x),
            'any_hash', (select bool_or(x ? 'target_source_hash') from jsonb_array_elements(l -> 'responses') x),
            'kind_keys', array_to_string(pg_temp.keys_of(l -> 'kinds' -> 1), ','),
            'source_in_force', l #> '{kinds,1,in_force}',
            'source_evidence', (l -> 'evidence' -> 1) - 'busiest_hour' - 'first_cap_at',
            'epoch', l ->> 'cluster_epoch' = public._platform_auto_response_cluster_epoch(),
            'latest', (select jsonb_agg(x ->> 'name') from jsonb_array_elements(l -> 'latest_changes') x),
            'change_keys', array_to_string(pg_temp.keys_of(l -> 'changes' -> 0), ','))
     from (select pg_temp.lst() as l) q),
  jsonb_build_object(
    'keys', 'changes,changes_truncated,cluster_epoch,evidence,generated_at,kinds,latest_changes,refused,responses,responses_truncated,state',
    'sources', (select jsonb_agg(left(pg_temp.h(g), 6) order by left(pg_temp.h(g), 6)) from generate_series(100, 101) g),
    'any_hash', false,
    'kind_keys', 'caps,in_force,kind,mode,mode_changed_at,mode_changed_by,mode_epoch,record_only_days,record_only_since,review_ref,runaway_at,tripped_at,tripped_cap',
    'source_in_force', 1,
    'source_evidence', '{"kind": "slow_public_source", "rows": 2, "acted": 1, "would_have": 1, "skipped": 0,
                         "by_why_not": {"not_armed": 1}, "targets": 2, "people": 0, "overflow_decisions": 0,
                         "would_have_tripped_at": null}'::jsonb,
    'epoch', true,
    'latest', '["mode"]'::jsonb,
    'change_keys', 'actor_user_id,changed_at,id,kind,name,new_value,old_value,review_ref,step_up_at,via'),
  '0484/109: the console''s read: a source as the first 6 characters of its hash, never the hash; a kind''s mode without its signature; the evidence of 7 days; the latest change of each setting');
select is(
  array[pg_temp.lst(null, 'everything') ->> 'refused',
        pg_temp.lst(null, null, 'maybe') ->> 'refused',
        jsonb_array_length(pg_temp.lst(0) -> 'responses')::text,
        pg_temp.lst(1) ->> 'responses_truncated',
        jsonb_array_length(pg_temp.lst(500) -> 'responses')::text,
        jsonb_array_length(pg_temp.lst(null, 'slow_public_source', 'acted') -> 'responses')::text,
        jsonb_array_length(pg_temp.lst(null, 'prove_again_export_burst') -> 'responses')::text,
        jsonb_array_length(pg_temp.lst(null, null, null, 1) -> 'changes')::text,
        pg_temp.lst(null, null, null, 1) ->> 'changes_truncated'],
  array['not_a_kind', 'not_an_outcome', '1', 'true', '2', '1', '0', '1', 'true'],
  '0484/110: the read refuses a kind or an outcome that is not one, keeps its limits between 1 and 200 and says when it cut the list');
select is(
  array[pg_temp.oc2(pg_temp.note('203.0.113.7')),
        pg_temp.oc2(pg_temp.note(null)),
        pg_temp.oc2(pg_temp.note(upper(pg_temp.h(111)))),
        pg_temp.note(pg_temp.h(111)) ->> 'first',
        pg_temp.note(pg_temp.h(111)) ->> 'first',
        pg_temp.note(pg_temp.h(111)) ->> 'day',
        pg_temp.q($$ select count(*) from public.platform_admin_networks where source_hash = md5('0484 source 111') $$)],
  array['refused:not_a_hash', 'refused:not_a_hash', 'refused:not_a_hash', 'true', 'false', current_date::text, '1'],
  '0484/111: the network note takes a daily hash only, never an address, and keeps one row per hash and UTC day');

-- ── 11. Tier A and the rollback (point 8) ───────────────────────────────────
select is(
  (select coalesce(array_agg(pg_describe_object(d.classid, d.objid, d.objsubid)), '{}'::text[])
     from pg_depend d
    where ((d.refclassid = 'pg_class'::regclass and d.refobjid in (select t.rel from tabs t))
        or (d.refclassid = 'pg_proc'::regclass and (pg_temp.is_ours(d.refobjid) or pg_temp.is_private(d.refobjid))))
      and not (d.classid = 'pg_class'::regclass
               and (d.objid in (select t.rel from tabs t)
                    or exists (select 1 from pg_index i where i.indexrelid = d.objid and i.indrelid in (select t.rel from tabs t))
                    or exists (select 1 from pg_class c where c.oid = d.objid and c.relnamespace = 'pg_toast'::regnamespace)))
      and not (d.classid = 'pg_constraint'::regclass
               and exists (select 1 from pg_constraint c where c.oid = d.objid and c.conrelid in (select t.rel from tabs t)))
      and not (d.classid = 'pg_trigger'::regclass
               and exists (select 1 from pg_trigger g where g.oid = d.objid and g.tgrelid in (select t.rel from tabs t)))
      and not (d.classid = 'pg_attrdef'::regclass
               and exists (select 1 from pg_attrdef a where a.oid = d.objid and a.adrelid in (select t.rel from tabs t)))
      and not (d.classid = 'pg_type'::regclass
               and exists (select 1 from pg_type y where y.oid = d.objid and y.typrelid in (select t.rel from tabs t)))),
  '{}'::text[],
  '0484/112: nothing outside this file depends on its tables or functions (no view, policy, key, trigger or function of another table names them): the file changes nothing that exists');

-- The rollback block's refusal, word for word as the migration's comment
-- gives it, and its drops (run in a savepoint here and undone).
create function pg_temp.rollback_refusal() returns void language plpgsql as $f$
declare
  v_in_force boolean := false;
  v_rows     boolean := false;
begin
  if pg_catalog.to_regclass('public.platform_auto_responses') is not null then
    execute 'select exists (select 1 from public.platform_auto_responses r where r.outcome = ''acted'' and r.expires_at > pg_catalog.now() and not exists (select 1 from public.platform_auto_response_followups f where f.response_id = r.id and f.step = ''undone''))' into v_in_force;
    execute 'select exists (select 1 from public.platform_auto_responses)' into v_rows;
  end if;
  if v_in_force then
    raise exception 'platform_auto_response_rollback_refused: an action is in force; undo it first'
      using errcode = '55000', hint = 'platform_auto_response_rollback_refused';
  end if;
  if v_rows and coalesce(pg_catalog.current_setting('platform_auto_response.rollback_drops_record', true), '')
                <> 'yes, drop the automatic response record' then
    raise exception 'platform_auto_response_rollback_refused: the record holds decisions and this block would delete them'
      using errcode = '55000', hint = 'platform_auto_response_rollback_refused';
  end if;
end;
$f$;
create function pg_temp.rollback_drops() returns void language plpgsql as $f$
begin
  drop function if exists public.platform_admin_network_note(text);
  drop function if exists public.platform_auto_response_purge();
  drop function if exists public.platform_auto_response_sweep();
  drop function if exists public.platform_auto_response_list(integer, text, text, integer);
  drop function if exists public.platform_auto_response_set(uuid, text, text, jsonb, jsonb, timestamptz, text, text, uuid, timestamptz);
  drop function if exists public.platform_auto_response_kinds_read();
  drop function if exists public.platform_auto_response_in_force(text, jsonb, text[]);
  drop function if exists public.platform_auto_response_undo(uuid, uuid, timestamptz);
  drop function if exists public.platform_auto_response_followup(uuid, text, jsonb);
  drop function if exists public.platform_auto_response_decide(jsonb, text[], jsonb);
  drop table if exists public.platform_admin_networks;
  drop table if exists public.platform_auto_response_changes;
  drop table if exists public.platform_auto_response_overflow;
  drop table if exists public.platform_auto_response_followups;
  drop table if exists public.platform_auto_responses;
  drop table if exists public.platform_auto_response_kinds;
  drop table if exists public.platform_auto_response_state;
  drop function if exists public._platform_auto_response_refuse_truncate();
  drop function if exists public._platform_auto_response_overflow_guard();
  drop function if exists public._platform_auto_response_changes_guard();
  drop function if exists public._platform_auto_response_followups_guard();
  drop function if exists public._platform_auto_responses_guard();
  drop function if exists public._platform_auto_response_kinds_guard();
  drop function if exists public._platform_auto_response_state_guard();
  drop function if exists public._platform_auto_response_cluster_epoch();
  drop function if exists public._platform_auto_response_live(uuid);
  drop function if exists public._platform_auto_response_by_setter(text, text, text);
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
              and (p.proname like 'platform\_auto\_response%' or p.proname like '\_platform\_auto\_response%'
                   or p.proname = 'platform_admin_network_note'))
     or exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace
                 and (c.relname like 'platform\_auto\_response%' or c.relname like 'platform\_admin\_networks%')) then
    raise exception 'pg_temp.rollback_drops: something was left';
  end if;
end;
$f$;
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 113)) ->> 'response_id')::uuid);
select is(
  array[pg_temp.refusal('select pg_temp.rollback_refusal()'),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 1))),
        pg_temp.refusal('select pg_temp.rollback_refusal()'),
        pg_temp.try($$ select set_config('platform_auto_response.rollback_drops_record', 'yes, drop the automatic response record', true); select pg_temp.rollback_refusal(); select pg_temp.rollback_drops() $$)],
  array['55000|platform_auto_response_rollback_refused: an action is in force; undo it first', 'undone:1',
        '55000|platform_auto_response_rollback_refused: the record holds decisions and this block would delete them', 'ok'],
  '0484/113: the rollback refuses while an action is in force (undo it first), then while the record holds decisions unless a person says to drop it; then it drops every object of this file and nothing else');
select is(
  array[to_regclass('public.platform_auto_responses') is not null,
        to_regprocedure('public.platform_auto_response_decide(jsonb, text[], jsonb)') is not null,
        coalesce(current_setting('platform_auto_response.rollback_drops_record', true), '') = ''],
  array[true, true, true],
  '0484/114: (that rollback was undone: every object is back, and the setting is gone)');

-- ── 12. The attacker-minded review's probes, as fixed ──────────────────────
-- REVIEW-0484 ran these against the first version and each showed a must-fix
-- finding; here each shows the fixed behaviour.
-- P1 (M1): a restriction decided before all-off was pressed is not in force
-- again when it is released.
select pg_temp.fresh();
select pg_temp.turn_on('require_code_after_not_me');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('require_code_after_not_me', 10)) ->> 'response_id')::uuid);
select pg_temp.age_kind('require_code_after_not_me', '2 hours');
select pg_temp.age_row((select id from rid where n = 1), '1 hour');
select is(
  array[pg_temp.oi(pg_temp.inf('require_code_after_not_me', pg_temp.tgt('require_code_after_not_me', 10))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'true')),
        pg_temp.oi(pg_temp.inf('require_code_after_not_me', pg_temp.tgt('require_code_after_not_me', 10))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'false', null, now())),
        pg_temp.oi(pg_temp.inf('require_code_after_not_me', pg_temp.tgt('require_code_after_not_me', 10))),
        pg_temp.age_release('1 minute'),
        pg_temp.oi(pg_temp.inf('require_code_after_not_me', pg_temp.tgt('require_code_after_not_me', 10)))],
  array['true:1', 'changed', 'false/all_off', 'changed', 'false/none', 'aged', 'false/none'],
  '0484/115: probe P1: a restriction in force, all-off pressed and released: it is not in force again, then or later (M1)');
-- P2 (M4): a preservation is not released by lowering its kind, and an
-- undo of it needs a fresh code.
select pg_temp.fresh();
select pg_temp.turn_on('pause_auto_delete');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('pause_auto_delete', 20)) ->> 'response_id')::uuid);
select is(
  array[pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 1), null)),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'pause_auto_delete', '"record_only"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'pause_auto_delete', '"record_only"', null, now())),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 20))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'pause_auto_delete', '"off"', null, now())),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 20))),
        pg_temp.age_row((select id from rid where n = 1), '1 hour'),
        pg_temp.ready('pause_auto_delete'),
        pg_temp.oc2(pg_temp.set_on('pause_auto_delete')),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 20))),
        pg_temp.oc2(pg_temp.undo(pg_temp.u(1), (select id from rid where n = 1), now())),
        pg_temp.oi(pg_temp.inf('pause_auto_delete', pg_temp.tgt('pause_auto_delete', 20)))],
  array['refused:step_up_stale', 'refused:step_up_stale', 'changed', 'true:1', 'changed', 'true:1', 'aged', 'ready',
        'changed', 'true:1', 'undone:1', 'false/none'],
  '0484/116: probe P2: lowering a preservation''s kind (to record only, to off; each with the fresh code it needs: R2-S2) releases nothing and setting it on again revives nothing: it stays in force until it is undone with a fresh code (M4)');
-- P3 (M3): would-have rows (record only, all-off) never block the real
-- action later.
select pg_temp.fresh();
select pg_temp.ready('require_code_after_not_me');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('require_code_after_not_me', 30)) ->> 'response_id')::uuid);
select pg_temp.age_row((select id from rid where n = 1), '25 hours');
select is(
  array[pg_temp.q($$ select r.outcome || '/' || r.why_not from public.platform_auto_responses r where r.id = (select id from rid where n = 1) $$),
        pg_temp.oc2(pg_temp.set_on('require_code_after_not_me')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 30))),
        pg_temp.oi(pg_temp.inf('require_code_after_not_me', pg_temp.tgt('require_code_after_not_me', 30))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'true')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 31))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'all_off', null, 'false', null, now())),
        pg_temp.age_release('1 second'),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 31))),
        pg_temp.oi(pg_temp.inf('require_code_after_not_me', pg_temp.tgt('require_code_after_not_me', 31)))],
  array['would_have/record_only', 'changed', 'acted/-', 'true:1', 'changed', 'would_have/all_off', 'changed', 'aged',
        'acted/-', 'true:1'],
  '0484/117: probe P3: a would-have row of record only, or of all-off, is evidence only: the real action on the same account acts and is in force (M3)');
-- P4 (M5): no outsider's volume and no record-only shadow trips another
-- pool, and nothing trips a preservation.
select pg_temp.fresh();
select pg_temp.turn_on('slow_public_source');
select pg_temp.turn_on('keep_restore_point');
select count(pg_temp.raw('slow_public_source', g)) as source_actions_this_hour from generate_series(1001, 1100) g;
select count(pg_temp.raw('pause_auto_delete', 900)) as one_other_decision;
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('slow_public_source', 5000),
                               pg_temp.web() || '{"admin_networks": ["00000000000000000000000000000000"]}')),
        pg_temp.q($$ select string_agg(k.kind || ':' || k.tripped_cap, ',' order by k.kind) from public.platform_auto_response_kinds k where k.tripped_at is not null $$),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 60)))],
  array['would_have/cap_kind_hour', 'slow_public_source:cap_kind_hour', 'acted/-'],
  '0484/118: probe P4a: a hundred source slow-downs in an hour trip the source kind only; a preservation still acts (M5)');
select pg_temp.fresh();
select pg_temp.ready('slow_public_source');
select pg_temp.turn_on('require_code_after_not_me');
select count(pg_temp.raw('slow_public_source', g, '{"outcome": "would_have", "why_not": "record_only", "took_slot": true, "mode": "record_only"}'))
       as source_would_haves_this_hour
  from generate_series(2001, 2100) g;
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 70))),
        pg_temp.q('select count(*) from public.platform_auto_response_kinds where tripped_at is not null')],
  array['acted/-', '0'],
  '0484/119: probe P4b: a hundred would-have source rows of record only fill no live cap and trip nothing: the "not me" code requirement acts (M3, M5)');
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_new_place');
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('require_code_after_not_me');
select pg_temp.turn_on('hold_invites_after_not_me');
select pg_temp.turn_on('pause_auto_delete');
select count(pg_temp.raw('prove_again_new_place', g)) as new_place_actions_this_hour from generate_series(101, 110) g;
select count(pg_temp.raw('prove_again_export_burst', g)) as export_actions_this_hour from generate_series(111, 120) g;
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 121))),
        pg_temp.q($$ select string_agg(k.kind || ':' || k.tripped_cap, ',' order by k.kind) from public.platform_auto_response_kinds k where k.tripped_at is not null $$),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 122))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('hold_invites_after_not_me', 123))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('pause_auto_delete', 61)))],
  array['would_have/cap_pool', 'prove_again_export_burst:cap_pool,prove_again_new_place:cap_pool', 'acted/-', 'acted/-',
        'acted/-'],
  '0484/120: probe P4c: twenty actions on people in an hour (ten of each prove-again kind) trip only the people kinds that are on; the two "not me" kinds (in no pool: R2-M1) and a preservation still act (M5)');
-- P5 (M6): two export prompts do not use up the account's own "not me"
-- protection.
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.turn_on('require_code_after_not_me');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('prove_again_export_burst', 40)) ->> 'response_id')::uuid);
select pg_temp.age_row((select id from rid where n = 1), '2 hours');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_export_burst', 40))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 40)))],
  array['acted/-', 'acted/-'],
  '0484/121: probe P5: after two export prompts on an account, the account''s own "not me" code requirement still acts (M6)');
-- P11 (S3): apply_failed is bounded per decision (also the follow-up test in section 8).
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_export_burst');
select pg_temp.dec(pg_temp.ask('prove_again_export_burst', 50)) ->> 'outcome';
select is(
  (select count(*)::int from generate_series(1, 200) g
    where pg_temp.oc2(pg_temp.fup((select r.id from public.platform_auto_responses r where r.target_user_id = pg_temp.u(50)), 'apply_failed')) = 'recorded'),
  10,
  '0484/122: probe P11: of 200 apply_failed follow-ups of one decision, 10 are kept (S3)');

-- ── Round 2 of the review (R2-M1, R2-M2, R2-S1 to R2-S3; the probes R2-C1
-- and R2-C3 as the reviewer wrote them, R2-C2 as the fix answers it).
-- R2-C1 (R2-M1, R2-S5): an outsider's flood of "prove again" on accounts he
-- holds never reaches the member's own "not me" kinds.
select pg_temp.fresh();
select pg_temp.turn_on('prove_again_new_place');
select pg_temp.turn_on('require_code_after_not_me');
select pg_temp.turn_on('hold_invites_after_not_me');
select count(pg_temp.raw('prove_again_new_place', g)) as outsider_new_place_actions_this_hour from generate_series(101, 120) g;
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 70))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('prove_again_new_place', 121))),
        pg_temp.q($$ select string_agg(k.kind || ':' || k.tripped_cap, ',' order by k.kind) from public.platform_auto_response_kinds k where k.tripped_at is not null $$),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('hold_invites_after_not_me', 71))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 72)))],
  array['acted/-', 'would_have/cap_kind_hour', 'prove_again_new_place:cap_kind_hour', 'acted/-', 'acted/-'],
  '0484/123: probe R2-C1: twenty "prove again" actions on outsider accounts in an hour neither refuse nor trip the account holder''s own "not me" kinds; the flood trips prove_again_new_place alone, by its own hour (R2-M1, R2-S5)');
-- R2-C2 (R2-S1), as round 3's R3-D1 settles it: a "not me" kind's hour is
-- one organization's (no organization is a bucket of its own); a full one
-- stops that one decision; the kind stays on and untripped.
select pg_temp.fresh();
select pg_temp.turn_on('require_code_after_not_me');
select pg_temp.turn_on('hold_invites_after_not_me');
select pg_temp.set_kind_caps('require_code_after_not_me', '{"per_hour": 10}');
truncate rid;
insert into rid select g, pg_temp.raw('require_code_after_not_me', g, jsonb_build_object('target_org_id', pg_temp.o(5)))
  from generate_series(101, 110) g;
insert into rid select g, pg_temp.raw('require_code_after_not_me', g) from generate_series(111, 119) g;
select is(
  array[(select pg_temp.oc(d) || ':' || (d ->> 'runaway') || ':' || coalesce(d ->> 'tripped', '-')
           from (select pg_temp.dec(pg_temp.ask('require_code_after_not_me', 70, pg_temp.o(5))) as d) x),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 71, pg_temp.o(6)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 72))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 76))),
        coalesce(pg_temp.q('select string_agg(kind, '','') from public.platform_auto_response_kinds where tripped_at is not null or runaway_at is not null'), 'none'),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 73, pg_temp.o(5)), pg_temp.web() || '{"armed": false}')),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('hold_invites_after_not_me', 74, pg_temp.o(5)))),
        pg_temp.q($$ select count(pg_temp.age_row(r.id, '1 hour'))::text from rid r $$),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 75, pg_temp.o(5))))],
  array['would_have/cap_kind_hour:false:-', 'acted/-', 'acted/-', 'would_have/cap_kind_hour', 'none',
        'would_have/shadow_cap_kind_hour', 'acted/-', '19', 'acted/-'],
  '0484/124: a "not me" kind''s hour is one organization''s: a full one stops only that organization''s next decision (cap_kind_hour), another organization''s acts, an account with no organization is counted in a bucket of its own (never with all), nothing trips or flags; a shadow meets it as shadow_cap_kind_hour; the other "not me" kind acts, and so does this one once the hour has passed (R2-S1, R3-D1)');
-- R2-C3 (R2-M2): restore points kept for outsider organizations never use
-- up the victim organization's.
select pg_temp.fresh();
select pg_temp.turn_on('keep_restore_point');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 1))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 2))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 3))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 60))),
        coalesce(pg_temp.q('select string_agg(kind, '','') from public.platform_auto_response_kinds where tripped_at is not null'), 'none'),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 60)))],
  array['acted/-', 'acted/-', 'acted/-', 'acted/-', 'none', 'true:1'],
  '0484/125: probe R2-C3, fixed: three mass mutations in outsider organizations in an hour, then the victim organization''s still gets its restore point, in force; nothing trips (R2-M2)');
-- R2-M2's runaway bound: a preservation kind's actions in every
-- organization in an hour.
select pg_temp.fresh();
select pg_temp.turn_on('keep_restore_point');
select pg_temp.turn_on('pause_auto_delete');
truncate rid;
insert into rid values (1, (pg_temp.dec(pg_temp.ask('keep_restore_point', 60)) ->> 'response_id')::uuid);
select count(pg_temp.raw('keep_restore_point', g)) as restore_points_kept_elsewhere_this_hour from generate_series(1001, 1099) g;
select is(
  array[(select pg_temp.oc(d) || ':' || (d ->> 'runaway') || ':' || coalesce(d ->> 'tripped', '-')
           from (select pg_temp.dec(pg_temp.ask('keep_restore_point', 61)) as d) x),
        coalesce(pg_temp.q('select string_agg(kind, '','') from public.platform_auto_response_kinds where tripped_at is not null'), 'none'),
        pg_temp.q($$ select string_agg(k.kind || ':' || k.mode || ':' || (k.runaway_at = now())::text, ',' order by k.kind) from public.platform_auto_response_kinds k where k.runaway_at is not null $$),
        pg_temp.oi(pg_temp.inf('keep_restore_point', pg_temp.tgt('keep_restore_point', 60))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('pause_auto_delete', 61))),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'preserve_runaway_per_hour', null, '150', null, now())),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 62)))],
  array['would_have/cap_runaway:true:-', 'none', 'keep_restore_point:on:true', 'true:1', 'acted/-', 'changed', 'acted/-'],
  '0484/126: past a preservation kind''s runaway bound (100 an hour across organizations) no new preservation of it acts (cap_runaway) and runaway_at tells the console; nothing trips, the one in force stays in force, the other preservation kind acts, and a coded raise of the bound lets the next one act (R2-M2)');
select pg_temp.fresh();
select pg_temp.turn_on('keep_restore_point');
select pg_temp.set_kind_caps('keep_restore_point', '{"per_hour": 1, "per_target_day": 2}');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 70))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 70) || jsonb_build_object('target_object_id', pg_temp.x(71)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('keep_restore_point', 71))),
        coalesce(pg_temp.q('select string_agg(kind, '','') from public.platform_auto_response_kinds where tripped_at is not null or runaway_at is not null'), 'none')],
  array['acted/-', 'would_have/cap_kind_hour', 'acted/-', 'none'],
  '0484/127: a preservation''s hour is counted per organization: a full one stops the next of that organization only (cap_kind_hour), another organization''s acts, and nothing trips or flags (R2-M2)');
-- R2-S2: lowering a preservation is the data-loss direction.
select pg_temp.fresh();
select pg_temp.turn_on('keep_restore_point');
select pg_temp.turn_on('prove_again_new_place');
select is(
  array[pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'keep_restore_point', '2')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'keep_restore_point', '2', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_target_day', 'pause_auto_delete', '0')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'life_seconds', 'pause_auto_delete', '86400', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'preserve_runaway_per_hour', null, '50')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'preserve_runaway_per_hour', null, '50', null, now())),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'preserve_runaway_per_hour', null, '60')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'keep_restore_point', '"record_only"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'pause_auto_delete', '"record_only"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'pause_auto_delete', '"off"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'mode', 'prove_again_new_place', '"record_only"')),
        pg_temp.oc2(pg_temp.setv(pg_temp.u(1), 'per_hour', 'hold_invites_after_not_me', '5')),
        pg_temp.q($$ select string_agg(c.name || ':' || (c.step_up_at is not null)::text, ',' order by c.name) from public.platform_auto_response_changes c where c.kind = 'pause_auto_delete' or c.name = 'preserve_runaway_per_hour' $$),
        split_part(pg_temp.refusal($$ insert into public.platform_auto_response_changes (via, actor_user_id, name, kind, old_value, new_value) values ('console', pg_temp.u(1), 'per_hour', 'keep_restore_point', '2', '1') $$), '|', 1)],
  array['refused:step_up_stale', 'changed', 'refused:step_up_stale', 'changed', 'refused:step_up_stale', 'changed',
        'refused:step_up_stale', 'refused:step_up_stale', 'changed', 'refused:step_up_stale', 'changed', 'changed',
        'life_seconds:true,mode:false,preserve_runaway_per_hour:true', '23514'],
  '0484/128: lowering a preservation (its mode or a cap) or the preservations'' runaway bound needs a fresh step-up, still without the decisions'' lock; raising a preservation to record only and lowering any other kind stay one tap; the change row keeps the step-up and its own check holds it (R2-S2)');
-- R2-S3: an undo and an applied of one decision take its row's lock in
-- conflicting modes (the race script runs both orders).
select is(
  array[(regexp_match(pg_get_functiondef('public.platform_auto_response_undo(uuid, uuid, timestamptz)'::regprocedure),
                      'where r\.id = p_response_id (for \w+);'))[1],
        (pg_get_functiondef('public.platform_auto_response_undo(uuid, uuid, timestamptz)'::regprocedure) ~ 'limit c_most\s+for share of r\s')::text,
        (regexp_match(pg_get_functiondef('public.platform_auto_response_followup(uuid, text, jsonb)'::regprocedure),
                      'where r\.id = p_response_id (for no key update);'))[1]],
  array['for share', 'true', 'for no key update'],
  '0484/129: an undo locks the decision row FOR SHARE (one, or each of all), a follow-up FOR NO KEY UPDATE: they conflict, so an applied is never recorded after an undo it did not see (R2-S3)');
-- The runaway flag: only forward, only on a kind that is never tripped; a
-- trip never on one. pg_temp.why: 'no error', the check constraint a
-- statement broke, or SQLSTATE|word.
create function pg_temp.why(p_sql text) returns text language plpgsql as $$
declare
  r text := pg_temp.refusal(p_sql);
begin
  return coalesce(substring(r from 'constraint "(\w+)"'), r);
end;
$$;
select pg_temp.fresh();
select pg_temp.turn_on('require_code_after_not_me');
select is(
  array[pg_temp.why($$ update public.platform_auto_response_kinds set runaway_at = now() where kind = 'require_code_after_not_me' $$),
        pg_temp.why($$ update public.platform_auto_response_kinds set runaway_at = now() + interval '1 second' where kind = 'require_code_after_not_me' $$),
        pg_temp.why($$ update public.platform_auto_response_kinds set runaway_at = now() - interval '1 hour' where kind = 'require_code_after_not_me' $$),
        pg_temp.why($$ update public.platform_auto_response_kinds set runaway_at = null where kind = 'require_code_after_not_me' $$),
        pg_temp.why($$ update public.platform_auto_response_kinds set runaway_at = now() where kind = 'slow_public_source' $$),
        pg_temp.why($$ update public.platform_auto_response_kinds set tripped_at = now(), tripped_cap = 'cap_kind_hour' where kind = 'require_code_after_not_me' $$),
        pg_temp.why($$ select pg_temp.raw('require_code_after_not_me', 5, '{"outcome": "would_have", "why_not": "cap_pool", "took_slot": false}') $$),
        pg_temp.why($$ select pg_temp.raw('keep_restore_point', 5, '{"outcome": "would_have", "why_not": "kind_tripped", "took_slot": false}') $$),
        pg_temp.why($$ select pg_temp.raw('prove_again_new_place', 5, '{"outcome": "would_have", "why_not": "cap_runaway", "took_slot": false}') $$),
        pg_temp.why($$ select pg_temp.raw('require_code_after_not_me', 6, '{"outcome": "would_have", "why_not": "cap_runaway", "took_slot": false}') $$),
        pg_temp.why($$ select pg_temp.raw('require_code_after_not_me', 7, '{"outcome": "would_have", "why_not": "cap_kind_hour", "took_slot": false}') $$),
        pg_temp.why($$ select pg_temp.raw('require_code_after_not_me', 8, '{"outcome": "skipped", "why_not": "org_mismatch", "took_slot": false}') $$),
        pg_temp.why(format($$ select pg_temp.raw('require_code_after_not_me', 9, '{"outcome": "skipped", "why_not": "org_mismatch", "took_slot": false, "target_org_id": "%s"}') $$, pg_temp.o(9))),
        pg_temp.why(format($$ select pg_temp.raw('prove_again_export_burst', 10, '{"outcome": "skipped", "why_not": "org_mismatch", "took_slot": false, "target_org_id": "%s"}') $$, pg_temp.o(9)))],
  array['no error', '55000|auto_response_kind_changed_wrongly', '55000|auto_response_kind_changed_wrongly',
        '55000|auto_response_kind_changed_wrongly',
        'platform_auto_response_kinds_runaway', 'platform_auto_response_kinds_tripped', 'platform_auto_responses_mode',
        'platform_auto_responses_mode', 'platform_auto_responses_mode', 'no error', 'no error',
        'platform_auto_responses_mode', 'no error', 'platform_auto_responses_mode'],
  '0484/130: directly, runaway_at only moves forward, never past now (R3-S1), and only on a kind that is never tripped; a "not me" kind is never tripped; the record''s check keeps each pool''s words (no pool cap for a "not me" kind, no trip for a preservation, no runaway bound for a people kind; a "not me" kind''s hour one organization''s, its ceiling cap_runaway: R3-D1; org_mismatch only for a "not me" kind that names an organization)');
-- R3-D1, the reviewer's case: two hundred "not me" actions on accounts of
-- other organizations in an hour, then a member of another organization
-- still gets the code requirement and the invite hold. Two hundred an hour
-- across organizations only flags (runaway_at, the answer's runaway); one
-- fewer does not.
select pg_temp.fresh();
select pg_temp.turn_on('require_code_after_not_me');
select pg_temp.turn_on('hold_invites_after_not_me');
select count(pg_temp.raw('require_code_after_not_me', g, jsonb_build_object('target_org_id', pg_temp.o(1 + g % 5))))
  as outsider_code_requirements_this_hour from generate_series(1001, 1199) g;
select count(pg_temp.raw('hold_invites_after_not_me', g, jsonb_build_object('target_org_id', pg_temp.o(1 + g % 5))))
  as outsider_invite_holds_this_hour from generate_series(1201, 1400) g;
select is(
  array[(select pg_temp.oc(d) || ':' || (d ->> 'runaway') from (select pg_temp.dec(pg_temp.ask('require_code_after_not_me', 59, pg_temp.o(59))) as d) x),
        coalesce(pg_temp.q('select string_agg(kind, '','') from public.platform_auto_response_kinds where runaway_at is not null'), 'none'),
        (select pg_temp.oc(d) || ':' || (d ->> 'runaway') || ':' || coalesce(d ->> 'tripped', '-')
           from (select pg_temp.dec(pg_temp.ask('require_code_after_not_me', 60, pg_temp.o(60))) as d) x),
        (select pg_temp.oc(d) || ':' || (d ->> 'runaway') || ':' || coalesce(d ->> 'tripped', '-')
           from (select pg_temp.dec(pg_temp.ask('hold_invites_after_not_me', 60, pg_temp.o(60))) as d) x),
        pg_temp.oi(pg_temp.inf('require_code_after_not_me', pg_temp.tgt('require_code_after_not_me', 60))),
        pg_temp.oi(pg_temp.inf('hold_invites_after_not_me', pg_temp.tgt('hold_invites_after_not_me', 60))),
        coalesce(pg_temp.q('select string_agg(kind, '','') from public.platform_auto_response_kinds where tripped_at is not null'), 'none'),
        pg_temp.q($$ select string_agg(k.kind || ':' || k.mode || ':' || (k.runaway_at = now())::text, ',' order by k.kind) from public.platform_auto_response_kinds k where k.runaway_at is not null $$),
        ((pg_temp.kread() #>> '{kinds,7,runaway_at}')::timestamptz = now())::text,
        ((pg_temp.lst() #>> '{kinds,6,runaway_at}')::timestamptz = now())::text],
  array['acted/-:false', 'none', 'acted/-:true:-', 'acted/-:true:-', 'true:1', 'true:1', 'none',
        'hold_invites_after_not_me:on:true,require_code_after_not_me:on:true', 'true', 'true'],
  '0484/131: the reviewer''s case (R3-D1): two hundred "not me" actions on accounts of other organizations in an hour, then a member of another organization still gets the code requirement and the invite hold, in force; two hundred an hour across organizations only flags (the answer''s runaway, runaway_at in the row, kinds_read and list) and one fewer does not; nothing trips');
-- The organization a "not me" decision names is checked: the caller never
-- chooses the bucket its hour is counted in.
select pg_temp.fresh();
select pg_temp.turn_on('require_code_after_not_me');
select pg_temp.turn_on('hold_invites_after_not_me');
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 80, pg_temp.o(8)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 81, pg_temp.o(8)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 82, pg_temp.o(8)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('hold_invites_after_not_me', 83, pg_temp.o(9)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('hold_invites_after_not_me', 83, pg_temp.o(8)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 84))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 85, pg_temp.o(8)), pg_temp.web() || '{"armed": false}')),
        pg_temp.q($$ select count(*) || ':' || bool_and(not r.took_slot)::text from public.platform_auto_responses r where r.why_not = 'org_mismatch' $$)],
  array['acted/-', 'skipped/org_mismatch', 'skipped/org_mismatch', 'skipped/org_mismatch', 'acted/-', 'acted/-',
        'skipped/org_mismatch', '4:true'],
  '0484/132: a "not me" decision that names an organization acts only when the account belongs to it now (an accepted membership, not an invitation or an act-as seat); naming another organization''s id is skipped (org_mismatch), takes no slot and is counted nowhere (the same account then acts in its own); no organization acts; a shadow is checked the same way');
-- A failed read of the memberships: skipped, cannot_tell, never acted; a
-- decision that names no organization does not read them.
select pg_temp.fresh();
select pg_temp.turn_on('require_code_after_not_me');
alter table public.organization_members rename to organization_members_0484_away;
select is(
  array[pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 86, pg_temp.o(8)))),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 87)))],
  array['skipped/cannot_tell', 'acted/-'],
  '0484/133: when the memberships cannot be read, a "not me" decision that names an organization is skipped (cannot_tell), never acted; one that names none does not read them and acts');
alter table public.organization_members_0484_away rename to organization_members;
-- The hard ceiling: a thousand of a "not me" kind in an hour across
-- organizations stops the next for the hour (cap_runaway) and flags it,
-- trips nothing, leaves the other kind alone; a shadow meets it as
-- shadow_cap_runaway; once the hour has passed the kind acts again.
select pg_temp.fresh();
select pg_temp.turn_on('require_code_after_not_me');
select pg_temp.turn_on('hold_invites_after_not_me');
select count(pg_temp.raw('require_code_after_not_me', g, jsonb_build_object('target_org_id', pg_temp.o(1 + g % 25))))
  as outsider_code_requirements_this_hour from generate_series(2001, 3000) g;
select is(
  array[(select pg_temp.oc(d) || ':' || (d ->> 'runaway') || ':' || coalesce(d ->> 'tripped', '-')
           from (select pg_temp.dec(pg_temp.ask('require_code_after_not_me', 60, pg_temp.o(60))) as d) x),
        pg_temp.q($$ select string_agg(k.kind || ':' || k.mode || ':' || (k.runaway_at = now())::text, ',' order by k.kind) from public.platform_auto_response_kinds k where k.runaway_at is not null $$),
        coalesce(pg_temp.q('select string_agg(kind, '','') from public.platform_auto_response_kinds where tripped_at is not null'), 'none'),
        (select pg_temp.oc(d) || ':' || (d ->> 'runaway')
           from (select pg_temp.dec(pg_temp.ask('hold_invites_after_not_me', 60, pg_temp.o(60))) as d) x),
        pg_temp.oc(pg_temp.dec(pg_temp.ask('require_code_after_not_me', 61, pg_temp.o(60)), pg_temp.web() || '{"armed": false}')),
        (select 'aged ' || count(*) from (select pg_temp.owner_do($$ update public.platform_auto_responses set decided_at = decided_at - interval '1 hour', expires_at = expires_at - interval '1 hour' where kind = 'require_code_after_not_me' $$)) x),
        (select pg_temp.oc(d) || ':' || (d ->> 'runaway')
           from (select pg_temp.dec(pg_temp.ask('require_code_after_not_me', 60, pg_temp.o(60))) as d) x)],
  array['would_have/cap_runaway:true:-', 'require_code_after_not_me:on:true', 'none', 'acted/-:false',
        'would_have/shadow_cap_runaway', 'aged 1', 'acted/-:false'],
  '0484/134: a "not me" kind''s hard ceiling (1,000 an hour across organizations) stops the next decision for the hour (cap_runaway) and flags the kind; nothing trips, the other "not me" kind acts, a shadow meets it as shadow_cap_runaway, and once the hour has passed the kind acts again by itself (R3-D1 hardening)');

select * from finish();
rollback;
