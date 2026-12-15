-- 0630_stock_operations_quick_adjust_once.sql
--
-- A quick stock adjustment that carries an operation id is applied once, however
-- many times it is sent (F11-4). A table that remembers which operation ids a
-- member has applied, a new function that runs the existing adjustment and
-- records the id in the same transaction, a status read, and a bounded
-- retention. EXPAND ONLY: a table (its primary key's index is the only index), three policies (the session rule among them), six functions, their
-- grants and comments. No existing function, policy, trigger, grant or row
-- changes; public.adjust_stock and ledger.adjust_stock are called, never
-- restated, so no existing pin moves.
--
-- ── WHAT IT ADDS ───────────────────────────────────────────────────────────
--   1. stock_operations: one private record per (organization, member,
--      operation type, operation id): the request's hash, the item and the
--      time it was applied. Rows never change. A member reads only their own
--      rows; an insert is accepted only while the transaction-bound flag
--      stockpilot.stock_operation holds THIS transaction's id (the 0359
--      carrier pattern, as 0391 does for order_submissions), raised only
--      inline, around the one insert, inside adjust_stock_once. No stock
--      number is stored: a replay is answered with the time only.
--   2. adjust_stock_once(...): SECURITY INVOKER. Reads the item under the
--      caller's own row security (the organization comes from the item), takes
--      the operation's advisory lock, looks the id up, and either answers the
--      replay (no write) or runs public.adjust_stock unchanged and records the
--      id in the same transaction. The caller is always auth.uid().
--   3. stock_operation_status(org, type, id): a read of the caller's own row.
--   4. _stock_operation_floors() and purge_stock_operations(): the retention,
--      400 days, service_role only, 0553's shape. THIS FILE DELETES NOTHING:
--      the function is run by the web app's daily job behind a flag that is
--      off until the release kit has read the counts.
--
-- ── THE STEPS OF adjust_stock_once ─────────────────────────────────────────
--   1. Signed in (42501 unauthenticated). The id, item, quantity and movement
--      type are present (22023). The item is read under the caller's row
--      security: a miss is item_not_found (P0002), the same answer for an item
--      of another organization.
--   2. The request hash, in SQL only: 'v1:' and the md5 of a scope tag and the
--      canonical jsonb text of item, quantity at numeric(14,4), movement type,
--      reason words and notes (null and empty read the same). Location, draw
--      mode and the caller's other screen state are NOT in it.
--   3. The operation's lock: pg_advisory_xact_lock on (organization, caller,
--      type, id), held to commit. Past lock_timeout (5 s): 55P03, nothing
--      written, send again with the same id.
--   4. Lookup of the caller's row (a new statement: it sees what an earlier
--      holder committed). The same hash: answer {replay: true, applied_at}
--      and write nothing. Another hash: P0001 idempotency_conflict, hint
--      idempotency_conflict, NO detail.
--   5. public.adjust_stock(...) unchanged: the stock:adjust gate for an API
--      role, the ledger flag, the warehouse, location and draw rules all run
--      as today. Whatever it refuses is raised as it is, and the transaction
--      leaves no row, so a refusal never poisons the id.
--   6. Record the id (flag raised inline, one insert, flag restored) and
--      answer {replay: false, applied_at, item: <the row adjust_stock returned>}.
-- The movement and the record commit together or not at all.
--
-- LOCK ORDER: the operation's advisory lock, then the item row lock inside
-- ledger.adjust_stock (FOR UPDATE), then the holdings' row locks. Two
-- different ids on one item queue on the item row, never in a cycle. No
-- function here raises 40001 or 40P01 (PostgREST retries those forever; 0367).
--
-- ── THE FLOOR ─────────────────────────────────────────────────────────────
-- A record is the memory of one request: while it is there a replay is
-- answered from it. A phone's queued row has no age limit (apps/mobile
-- queue.ts), so, as 0553 reasons for every retry key, the floor is 400 days.
-- The server takes no operation time from the client and answers no "too old":
-- a request whose record was purged is a first request again (the phone parks
-- a keyed row older than 365 days by its own clock instead of sending it).
--
-- ── GRANTS (decided here) ─────────────────────────────────────────────────
-- Table: everything revoked from public, anon, authenticated and service_role;
-- SELECT and INSERT to authenticated (the policies narrow both); SELECT to
-- service_role only, for support reads of item_id (it bypasses row security,
-- so it must never write). The purge function is SECURITY DEFINER and owned by
-- postgres, so it needs no table privilege for anyone: nobody holds DELETE.
-- Functions: everything revoked; EXECUTE to authenticated on adjust_stock_once
-- and stock_operation_status, to service_role on purge_stock_operations,
-- to nobody on the floors function. Nothing to anon.
--
-- ── WHAT A DEPLOYER MUST NOT DO ───────────────────────────────────────────
-- Do not ship the web before this file is live (a keyed request on a database
-- without the function is refused before any write, never written unkeyed).
-- Do not set STOCK_OPERATION_RETENTION_FLAG to "on" before the release kit has
-- read the counts. Do not call purge_stock_operations() by hand against
-- production outside the release kit. Do not shorten the floor without
-- reading what a replay does once its record is gone.
--
-- ── LOCK FOOTPRINT OF THIS FILE ────────────────────────────────────────────
-- The push runs this file as one transaction. The table's foreign key adds an
-- RI trigger to organizations (SHARE ROW EXCLUSIVE, to commit). On this
-- platform CREATE POLICY and COMMENT ON POLICY run by postgres also take
-- ACCESS EXCLUSIVE, to commit, on every table supautils.policy_grants lists
-- for the role (auth, storage and realtime tables; 0391's header has the
-- evidence). So one prelude takes every table lock the file needs at once, all
-- NOWAIT, in a bounded retry (a busy table fails the attempt, its
-- subtransaction releases what it took, and the next attempt starts after 50
-- to 150 ms holding no table lock; the 40th busy attempt raises 55P03 and
-- nothing is applied). No later statement takes a new lock on an existing
-- table. Creating the plpgsql functions reads no table
-- (scripts/db-concurrency/0630_migration_lock_footprint.sh proves it).
-- stock_movements, inventory_items and every stock function are not locked.
-- lock_timeout 900ms (below deadlock_timeout) bounds any other wait.
--
-- ERRORS: 42501, 22023, P0002, P0001 (idempotency_conflict, and whatever
-- adjust_stock raises), 55P03 (the operation's lock), 55000 (preflight and
-- post-check, nothing applied).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Catalog reads only; no table is read, so no table lock is taken.
do $pre630$
declare
  v_bad text := '';
  v_got text;
begin
  -- The functions this file calls are the ones it was written against.
  select p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':'
         || pg_get_userbyid(p.proowner) || ':' || pg_get_function_result(p.oid) || ':' || md5(p.prosrc)
    into v_got
    from pg_proc p
   where p.oid = to_regprocedure('public.adjust_stock(uuid, numeric, text, uuid, text, text, text)');
  if v_got is distinct from
       'false:search_path=public:postgres:inventory_items:329b71a0add8df3e1a13bdd609e7e652' then
    v_bad := v_bad || format(' public.adjust_stock drifted (%s);', coalesce(v_got, 'missing'));
  end if;
  if to_regprocedure('public.is_org_member(uuid)') is null then
    v_bad := v_bad || ' public.is_org_member(uuid) is missing;';
  end if;
  if to_regprocedure('gate.session_meets_mfa()') is null then
    v_bad := v_bad || ' gate.session_meets_mfa() is missing;';
  end if;
  if to_regclass('public.organizations') is null or to_regclass('public.inventory_items') is null then
    v_bad := v_bad || ' public.organizations or public.inventory_items is missing;';
  end if;

  -- Nothing of this file exists yet (a second run).
  if to_regclass('public.stock_operations') is not null then
    v_bad := v_bad || ' public.stock_operations already exists;';
  end if;
  if to_regprocedure('public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text)') is not null then
    v_bad := v_bad || ' public.adjust_stock_once already exists;';
  end if;
  if to_regprocedure('public.stock_operation_status(uuid, text, uuid)') is not null then
    v_bad := v_bad || ' public.stock_operation_status already exists;';
  end if;
  if to_regprocedure('public._stock_operation_floors()') is not null then
    v_bad := v_bad || ' public._stock_operation_floors() already exists;';
  end if;
  if to_regprocedure('public.purge_stock_operations()') is not null then
    v_bad := v_bad || ' public.purge_stock_operations() already exists;';
  end if;
  if to_regprocedure('public._stock_operation_request_hash(uuid, numeric, text, text, text)') is not null then
    v_bad := v_bad || ' public._stock_operation_request_hash already exists;';
  end if;
  if to_regprocedure('public.stock_operation_replay_check(uuid, uuid, uuid, numeric, text, text, text)') is not null then
    v_bad := v_bad || ' public.stock_operation_replay_check already exists;';
  end if;

  if v_bad <> '' then
    raise exception 'f11_4_preflight:%', v_bad
      using errcode = '55000', hint = 'f11_4_preflight';
  end if;
end
$pre630$;

-- ═══ 1. The lock prelude (see LOCK FOOTPRINT) ═════════════════════════════
-- Inside DO because the CLI batch is not a transaction block; the locks last
-- until the batch commits. Only tables that exist, as supautils does.
do $lock630$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organizations in share row exclusive mode nowait;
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
end $lock630$;

-- ═══ 2. stock_operations ══════════════════════════════════════════════════
-- user_id and item_id have NO foreign key: account deletion hard-deletes the
-- auth user and an item purge must not cascade here, and a foreign key would
-- lock inventory_items; the record keeps ids and a hash only, like
-- order_submissions. The organization cascades.
create table public.stock_operations (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id         uuid not null,
  operation_type  text not null check (operation_type in ('quick_adjust')),
  operation_id    uuid not null,
  request_hash    text not null check (request_hash ~ '^v1:[0-9a-f]{32}$'),
  item_id         uuid not null,
  applied_at      timestamptz not null default clock_timestamp(),
  primary key (organization_id, user_id, operation_type, operation_id)
);

alter table public.stock_operations enable row level security;
-- Supabase's default privileges grant every new public table to anon,
-- authenticated and service_role: take them back (see GRANTS).
revoke all on table public.stock_operations from public, anon, authenticated, service_role;
grant select, insert on table public.stock_operations to authenticated;
grant select on table public.stock_operations to service_role;

create policy stock_operations_select on public.stock_operations
  for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_org_member(organization_id)));

create policy stock_operations_insert on public.stock_operations
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.is_org_member(organization_id))
    and coalesce(current_setting('stockpilot.stock_operation', true), '') = pg_current_xact_id()::text
  );

-- The session rule every table a signed-in request can reach carries (0571):
-- one RESTRICTIVE rule, for all commands, that only narrows the rules above.
create policy aal2_gate on public.stock_operations
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

comment on table public.stock_operations is
  'One private record per applied stock operation (0630): (organization, member, operation type, operation id) -> the request hash, the item and the time it was applied, written in the transaction that moves the stock. Rows never change (no UPDATE or DELETE policy; nobody holds DELETE, the purge is a definer function). Each member reads only their own rows. INSERT only while stockpilot.stock_operation holds this transaction''s id, raised inline by adjust_stock_once alone. No stock number is stored. No foreign key on user_id or item_id, so account deletion and an item purge are never blocked; the organization cascades. Rows older than 400 days are removed by purge_stock_operations().';
comment on column public.stock_operations.operation_type is
  'What kind of operation (0630): quick_adjust. A new kind is added to the check on purpose, with its floor in _stock_operation_floors().';
comment on column public.stock_operations.request_hash is
  '''v1:'' and the md5 of ''quick_adjust:v1|'' and the canonical jsonb text of the request (0630): item, quantity at numeric(14,4), movement type, reason words, notes. Computed in SQL only. Location and draw mode are not in it.';
comment on column public.stock_operations.item_id is
  'The item the operation changed (0630). No foreign key. For support reads by service_role only; no function answers it to a member.';
comment on column public.stock_operations.applied_at is
  'When the operation was applied (0630): clock_timestamp() of the insert, the server''s clock. The retention reads it.';
comment on policy stock_operations_select on public.stock_operations is
  'Own rows of a current member (0630): user_id is the caller and the caller is a member of the organization. A removed member and a member of another organization read nothing.';
comment on policy stock_operations_insert on public.stock_operations is
  'Flag-gated (0630, the 0359 carrier pattern): only adjust_stock_once raises stockpilot.stock_operation, inline around its one insert. A value left in a pooled session never matches a later transaction''s id; set_config is not reachable through PostgREST.';

-- ═══ 3a. The request hash: the ONE implementation ════════════════════════
-- Called by adjust_stock_once and by stock_operation_replay_check, which are
-- SECURITY INVOKER and run as the caller, so the caller must be able to execute
-- this (EXECUTE to authenticated only). It reads nothing: a pure function of
-- its five arguments that answers a digest string and nothing else. It is
-- listed wherever the exposed functions are listed.
create function public._stock_operation_request_hash(
  p_item_id         uuid,
  p_quantity_change numeric,
  p_movement_type   text,
  p_reason          text,
  p_notes           text
)
returns text
language plpgsql
immutable
security invoker
set search_path = ''
as $$
begin
  -- numeric(14,4) holds less than 10^10; a larger value is refused plainly, not
  -- with a raw overflow (the route's own bound is 1,000,000).
  if p_quantity_change is null or abs(p_quantity_change) >= 10000000000 then
    raise exception 'invalid_request' using errcode = '22023', hint = 'invalid_request';
  end if;
  return 'v1:' || pg_catalog.md5('quick_adjust:v1|' || pg_catalog.jsonb_build_object(
    'item', p_item_id,
    'quantity', (p_quantity_change::pg_catalog.numeric(14, 4))::pg_catalog.text,
    'type', p_movement_type,
    'reason', coalesce(p_reason, ''),
    'notes', coalesce(p_notes, ''))::pg_catalog.text);
end;
$$;

revoke all on function public._stock_operation_request_hash(uuid, numeric, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public._stock_operation_request_hash(uuid, numeric, text, text, text)
  to authenticated;

comment on function public._stock_operation_request_hash(uuid, numeric, text, text, text) is
  'The request hash of a quick adjust operation (0630): ''v1:'' and the md5 of ''quick_adjust:v1|'' and the canonical jsonb text of (item, quantity at numeric(14,4), movement type, reason words, notes); null reason and notes read as empty. A pure function of its arguments (reads no table), answering a digest only; 22023 for a quantity of 10^10 or more. The one implementation: adjust_stock_once and stock_operation_replay_check both call it. SECURITY INVOKER, immutable, EXECUTE to authenticated only (its callers run as the caller).';

-- ═══ 3. adjust_stock_once ═════════════════════════════════════════════════
create function public.adjust_stock_once(
  p_operation_id    uuid,
  p_item_id         uuid,
  p_quantity_change numeric,
  p_movement_type   text,
  p_location_id     uuid DEFAULT NULL,
  p_reason          text DEFAULT NULL,
  p_notes           text DEFAULT NULL,
  p_mode            text DEFAULT 'placed'
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_uid   uuid := auth.uid();
  v_org   uuid;
  v_hash  text;
  v_prev  public.stock_operations%rowtype;
  v_item  public.inventory_items;
  v_flag  text;
  v_at    timestamptz;
begin
  -- ── 1. Identity and shape ────────────────────────────────────────────────
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  end if;
  if p_operation_id is null or p_item_id is null or p_quantity_change is null or p_movement_type is null then
    raise exception 'invalid_request' using errcode = '22023', hint = 'invalid_request';
  end if;
  -- The item under the caller's own row security: an item the caller cannot
  -- read is not found, the same answer as a missing id. The organization is
  -- the item's.
  select i.organization_id into v_org from public.inventory_items i where i.id = p_item_id;
  if not found then
    raise exception 'item_not_found' using errcode = 'P0002';
  end if;

  -- ── 2. The request hash (the one implementation) ─────────────────────────
  v_hash := public._stock_operation_request_hash(
    p_item_id, p_quantity_change, p_movement_type, p_reason, p_notes);

  -- ── 3. The operation's lock, held to commit ──────────────────────────────
  perform pg_advisory_xact_lock(hashtextextended(
    'stock_operation:' || v_org::text || ':' || v_uid::text || ':quick_adjust:' || p_operation_id::text, 0));

  -- ── 4. Lookup (a new statement: it sees what an earlier holder committed) ─
  select s.* into v_prev
    from public.stock_operations s
   where s.organization_id = v_org and s.user_id = v_uid
     and s.operation_type = 'quick_adjust' and s.operation_id = p_operation_id;
  if found then
    if v_prev.request_hash is distinct from v_hash then
      raise exception 'idempotency_conflict' using errcode = 'P0001', hint = 'idempotency_conflict';
    end if;
    return jsonb_build_object('replay', true, 'applied_at', v_prev.applied_at);
  end if;

  -- ── 5. The adjustment, unchanged ─────────────────────────────────────────
  v_item := public.adjust_stock(
    p_item_id, p_quantity_change, p_movement_type, p_location_id, p_reason, p_notes, p_mode);

  -- ── 6. Record the operation (the flag raised inline, restored at once) ───
  v_flag := current_setting('stockpilot.stock_operation', true);
  perform set_config('stockpilot.stock_operation', pg_current_xact_id()::text, true);
  insert into public.stock_operations
    (organization_id, user_id, operation_type, operation_id, request_hash, item_id)
  values (v_org, v_uid, 'quick_adjust', p_operation_id, v_hash, p_item_id)
  returning applied_at into v_at;
  perform set_config('stockpilot.stock_operation', coalesce(v_flag, ''), true);

  return jsonb_build_object('replay', false, 'applied_at', v_at, 'item', to_jsonb(v_item));
end;
$$;

revoke all on function public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text)
  to authenticated;

comment on function public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text) is
  'A quick stock adjustment applied once per operation id (0630). SECURITY INVOKER; the caller is auth.uid(), never an argument; the organization is the item''s, read under the caller''s row security. Under the operation''s advisory lock (55P03 past lock_timeout 5s: send again with the same id): the same id and request answers {replay: true, applied_at} and writes nothing; the same id with another request raises P0001 idempotency_conflict with no detail; a new id runs public.adjust_stock unchanged (every one of its gates and refusals) and records the id in the same transaction, answering {replay: false, applied_at, item}. A refused or failed adjustment leaves no record. 42501 unauthenticated; 22023 invalid_request; P0002 item_not_found. Never 40001/40P01. EXECUTE to authenticated only.';

-- ═══ 4. stock_operation_status ════════════════════════════════════════════
create function public.stock_operation_status(p_organization_id uuid, p_operation_type text, p_operation_id uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_at  timestamptz;
begin
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  end if;
  -- The caller's own row, under row security: another member's id, another
  -- organization's, a removed member's and an id never used all read the same.
  select s.applied_at into v_at
    from public.stock_operations s
   where s.organization_id = p_organization_id and s.user_id = v_uid
     and s.operation_type = p_operation_type and s.operation_id = p_operation_id;
  if not found then
    return jsonb_build_object('outcome', 'none');
  end if;
  return jsonb_build_object('outcome', 'applied', 'applied_at', v_at);
end;
$$;

revoke all on function public.stock_operation_status(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.stock_operation_status(uuid, text, uuid) to authenticated;

comment on function public.stock_operation_status(uuid, text, uuid) is
  'The caller''s own operation (0630): {outcome: none} or {outcome: applied, applied_at}, nothing else (no item, no quantity). Read under row security, so a foreign id, another organization''s, a removed member''s and an id never used all answer none. Takes no lock: none means only that nothing has committed under the id yet. 42501 unauthenticated. STABLE INVOKER, EXECUTE to authenticated only, never 40001/40P01.';

-- ═══ 4a. stock_operation_replay_check ════════════════════════════════════
-- The adjust route's early lookup: the caller's own record of the id, compared
-- with the request. It reads NO item (a member who lost sight of the item still
-- gets the answer), takes no lock, writes nothing.
create function public.stock_operation_replay_check(
  p_organization_id uuid,
  p_operation_id    uuid,
  p_item_id         uuid,
  p_quantity_change numeric,
  p_movement_type   text,
  p_reason          text,
  p_notes           text
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_hash text;
  v_prev public.stock_operations%rowtype;
begin
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  end if;
  if p_organization_id is null or p_operation_id is null or p_item_id is null
     or p_quantity_change is null or p_movement_type is null then
    raise exception 'invalid_request' using errcode = '22023', hint = 'invalid_request';
  end if;
  v_hash := public._stock_operation_request_hash(
    p_item_id, p_quantity_change, p_movement_type, p_reason, p_notes);
  select s.* into v_prev
    from public.stock_operations s
   where s.organization_id = p_organization_id and s.user_id = v_uid
     and s.operation_type = 'quick_adjust' and s.operation_id = p_operation_id;
  if not found then
    return jsonb_build_object('outcome', 'none');
  end if;
  if v_prev.request_hash is distinct from v_hash then
    raise exception 'idempotency_conflict' using errcode = 'P0001', hint = 'idempotency_conflict';
  end if;
  return jsonb_build_object('outcome', 'applied', 'applied_at', v_prev.applied_at);
end;
$$;

revoke all on function public.stock_operation_replay_check(uuid, uuid, uuid, numeric, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.stock_operation_replay_check(uuid, uuid, uuid, numeric, text, text, text)
  to authenticated;

comment on function public.stock_operation_replay_check(uuid, uuid, uuid, numeric, text, text, text) is
  'The caller''s own quick adjust record compared with a request (0630): {outcome: none}; {outcome: applied, applied_at} when the stored request hash equals the request''s; P0001 idempotency_conflict (hint idempotency_conflict, no detail) when it differs. Reads no item, so a member who lost sight of the item still gets the answer. Read under row security (own rows of a current member), takes no lock, writes nothing; none means only that nothing has committed under the id yet. 42501 unauthenticated; 22023 invalid_request. STABLE INVOKER, EXECUTE to authenticated only.';

-- ═══ 5. The retention (the scheduled call, service_role) ══════════════════
create function public._stock_operation_floors()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{"batch": 5000, "days": {"quick_adjust": 400}}'::jsonb
$$;

revoke all on function public._stock_operation_floors() from public, anon, authenticated, service_role;

comment on function public._stock_operation_floors() is
  'Private (0630). The stock operation retention''s numbers, written here and nowhere else: batch 5000 (rows a call) and the age floor in days of each operation type: quick_adjust 400. A type not listed is never removed. No API role may execute it.';

create function public.purge_stock_operations()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_floors  jsonb := public._stock_operation_floors();
  v_deleted integer;
  v_by      jsonb;
begin
  -- The grant is the gate: service_role only (the second lock, as 0553).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'stock_operations_not_allowed' using errcode = '42501', hint = 'stock_operations_not_allowed';
  end if;

  with floors as (
    select f.key as operation_type, f.value::integer as days
      from pg_catalog.jsonb_each_text(v_floors -> 'days') f
  ),
  doomed as (
    select s.organization_id, s.user_id, s.operation_type, s.operation_id
      from public.stock_operations s
      join floors f on f.operation_type = s.operation_type
     where s.applied_at < pg_catalog.now() - pg_catalog.make_interval(days => f.days)
     order by s.applied_at, s.organization_id, s.user_id, s.operation_type, s.operation_id
     limit (v_floors ->> 'batch')::integer
       for update of s skip locked
  ),
  gone as (
    delete from public.stock_operations s using doomed d
     where s.organization_id = d.organization_id and s.user_id = d.user_id
       and s.operation_type = d.operation_type and s.operation_id = d.operation_id
    returning s.operation_type
  ),
  per as (
    select g.operation_type, pg_catalog.count(*) as n from gone g group by g.operation_type
  )
  select coalesce(pg_catalog.sum(p.n), 0)::integer,
         coalesce(pg_catalog.jsonb_object_agg(p.operation_type, p.n), '{}'::jsonb)
    into v_deleted, v_by
    from per p;

  return pg_catalog.jsonb_build_object('deleted', v_deleted, 'by_type', v_by);
end;
$$;

revoke all on function public.purge_stock_operations() from public, anon, authenticated, service_role;
grant execute on function public.purge_stock_operations() to service_role;

comment on function public.purge_stock_operations() is
  'Deletes stock operation records of the types listed in _stock_operation_floors() whose applied_at is older than the type''s floor in days (quick_adjust 400), oldest first, at most 5,000 a call, skipping a row another transaction holds (0630). Returns {deleted, by_type}; the scheduled job (stock-operation-retention) calls it until that is under 5,000. A type not listed is never removed. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ═══ 6. Post-condition (catalogs only) ══════════════════════════════════════
do $post630$
declare
  v_bad text := '';
  r     record;
  v_got text;
begin
  -- The table.
  select c.relkind::text as kind, pg_get_userbyid(c.relowner) as owner,
         c.relrowsecurity as rls, c.relforcerowsecurity as forced
    into r
    from pg_class c where c.oid = to_regclass('public.stock_operations');
  if not found then
    v_bad := v_bad || ' public.stock_operations is missing;';
  else
    if r.kind <> 'r' or r.owner <> 'postgres' or not r.rls or r.forced then
      v_bad := v_bad || format(' stock_operations is not as described (kind %s, owner %s, row security %s, forced %s);',
                               r.kind, r.owner, r.rls::text, r.forced::text);
    end if;
    select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text,
                      ',' order by a.attnum)
      into v_got
      from pg_attribute a
     where a.attrelid = 'public.stock_operations'::regclass and a.attnum > 0 and not a.attisdropped;
    if v_got is distinct from
         'organization_id:uuid:true,user_id:uuid:true,operation_type:text:true,operation_id:uuid:true,'
         'request_hash:text:true,item_id:uuid:true,applied_at:timestamp with time zone:true' then
      v_bad := v_bad || format(' stock_operations columns differ (%s);', coalesce(v_got, 'none'));
    end if;
    -- Exactly one foreign key (the organization, cascading), one primary key,
    -- the two checks, no trigger.
    select string_agg(k.contype::text || ':' || pg_get_constraintdef(k.oid), ' | ' order by k.contype, k.conname)
      into v_got
      from pg_constraint k where k.conrelid = 'public.stock_operations'::regclass;
    if v_got is distinct from
         'c:CHECK ((operation_type = ''quick_adjust''::text)) | c:CHECK ((request_hash ~ ''^v1:[0-9a-f]{32}$''::text)) | f:FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE | p:PRIMARY KEY (organization_id, user_id, operation_type, operation_id)' then
      v_bad := v_bad || format(' stock_operations constraints differ (%s);', coalesce(v_got, 'none'));
    end if;
    if exists (select 1 from pg_trigger t where t.tgrelid = 'public.stock_operations'::regclass and not t.tgisinternal) then
      v_bad := v_bad || ' stock_operations has a trigger;';
    end if;
    -- Exactly the two policies, for authenticated, select and insert (and the session rule aal2_gate, compared below).
    select string_agg(pol.polname || ':' || pol.polcmd::text || ':' || pol.polpermissive::text || ':'
                      || (select string_agg(pg_get_userbyid(x), ',') from unnest(pol.polroles) x),
                      ',' order by pol.polname)
      into v_got
      from pg_policy pol where pol.polrelid = 'public.stock_operations'::regclass;
    if v_got is distinct from
         'aal2_gate:*:false:authenticated,stock_operations_insert:a:true:authenticated,stock_operations_select:r:true:authenticated' then
      v_bad := v_bad || format(' stock_operations policies differ (%s);', coalesce(v_got, 'none'));
    else
    -- The session rule, its expressions as created (the proof in production,
    -- where no test runs), and the other two rules' expressions.
    select string_agg(pol.polname || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-') || '|'
                      || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_got
      from pg_policy pol where pol.polrelid = 'public.stock_operations'::regclass;
    if v_got is distinct from
         'aal2_gate|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)' || E'\n'
         || 'stock_operations_insert|-|((user_id = ( SELECT auth.uid() AS uid)) AND ( SELECT is_org_member(stock_operations.organization_id) AS is_org_member) AND (COALESCE(current_setting(''stockpilot.stock_operation''::text, true), ''''::text) = (pg_current_xact_id())::text))' || E'\n'
         || 'stock_operations_select|((user_id = ( SELECT auth.uid() AS uid)) AND ( SELECT is_org_member(stock_operations.organization_id) AS is_org_member))|-' then
      v_bad := v_bad || format(' stock_operations rule expressions differ (%s);', coalesce(v_got, 'none'));
    end if;
    end if;
    -- The grants: nothing by PUBLIC or to anon; authenticated SELECT and INSERT;
    -- service_role SELECT; nobody grantable.
    for r in
      select g.rolname,
             coalesce((select string_agg(x.privilege_type || case when x.is_grantable then '*' else '' end,
                                         ',' order by x.privilege_type)
                         from pg_class c, aclexplode(c.relacl) x
                        where c.oid = 'public.stock_operations'::regclass
                          and x.grantee = case when g.rolname = 'PUBLIC' then 0::oid
                                               else (select o.oid from pg_roles o where o.rolname = g.rolname) end), '') as got,
             g.want
        from (values
          ('anon',          ''),
          ('authenticated', 'INSERT,SELECT'),
          ('service_role',  'SELECT'),
          ('PUBLIC',        '')
        ) g(rolname, want)
    loop
      if r.got <> r.want then
        v_bad := v_bad || format(' stock_operations grants of %s are %s;', r.rolname, r.got);
      end if;
    end loop;
  end if;

  -- The functions.
  for r in
    select v.sig, v.want_secdef, v.want_cfg, v.want_acl, v.want_vol, p.oid as poid,
           p.prosecdef, coalesce(array_to_string(p.proconfig, ';'), '') as cfg,
           coalesce(p.proacl::text, '') as acl, p.provolatile::text as vol,
           pg_get_userbyid(p.proowner) as owner,
           pg_catalog.obj_description(p.oid, 'pg_proc') as cmt,
           (p.proacl is null or exists (select 1 from aclexplode(p.proacl) x
                           where x.grantee = 0 or pg_has_role('anon', x.grantee, 'member'))) as anon_x
      from (values
        ('public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text)', false,
         'search_path=public, pg_temp;lock_timeout=5s', '{postgres=X/postgres,authenticated=X/postgres}', 'v'),
        ('public._stock_operation_request_hash(uuid, numeric, text, text, text)', false,
         'search_path=""', '{postgres=X/postgres,authenticated=X/postgres}', 'i'),
        ('public.stock_operation_replay_check(uuid, uuid, uuid, numeric, text, text, text)', false,
         'search_path=public, pg_temp', '{postgres=X/postgres,authenticated=X/postgres}', 's'),
        ('public.stock_operation_status(uuid, text, uuid)', false,
         'search_path=public, pg_temp', '{postgres=X/postgres,authenticated=X/postgres}', 's'),
        ('public._stock_operation_floors()', false,
         'search_path=""', '{postgres=X/postgres}', 'i'),
        ('public.purge_stock_operations()', true,
         'search_path="";lock_timeout=2s', '{postgres=X/postgres,service_role=X/postgres}', 'v')
      ) v(sig, want_secdef, want_cfg, want_acl, want_vol)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s is missing;', r.sig);
    elsif r.prosecdef <> r.want_secdef or r.cfg <> r.want_cfg or r.acl <> r.want_acl
          or r.vol <> r.want_vol or r.owner <> 'postgres' or r.cmt is null or r.anon_x then
      v_bad := v_bad || format(' %s is not as described (definer %s, config %s, acl %s, volatility %s, owner %s, comment %s, anon %s);',
                               r.sig, r.prosecdef::text, r.cfg, r.acl, r.vol, r.owner,
                               (r.cmt is not null)::text, r.anon_x::text);
    end if;
  end loop;

  -- The numbers are the ones this file's header says.
  if public._stock_operation_floors() is distinct from
       '{"batch": 5000, "days": {"quick_adjust": 400}}'::jsonb then
    v_bad := v_bad || ' the floors are not the ones written;';
  end if;

  -- What this file calls is as it was.
  select p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':'
         || pg_get_userbyid(p.proowner) || ':' || pg_get_function_result(p.oid) || ':' || md5(p.prosrc)
    into v_got
    from pg_proc p
   where p.oid = to_regprocedure('public.adjust_stock(uuid, numeric, text, uuid, text, text, text)');
  if v_got is distinct from
       'false:search_path=public:postgres:inventory_items:329b71a0add8df3e1a13bdd609e7e652' then
    v_bad := v_bad || format(' public.adjust_stock changed (%s);', coalesce(v_got, 'missing'));
  end if;

  if v_bad <> '' then
    raise exception 'f11_4_postcheck:%', v_bad
      using errcode = '55000', hint = 'f11_4_postcheck';
  end if;
end
$post630$;

reset lock_timeout;
