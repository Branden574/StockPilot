-- supabase/tests/0553_retry_key_retention.test.sql
--
-- Proves migration 0553: retry key rows (public.idempotency_keys) older than
-- their scope's floor are removed by public.purge_retry_keys(), and nothing
-- else is.
--
--   P  posture: the two functions (mode, search_path, owner, ACL, comment),
--      the numbers, the table's triggers, grants and rules unchanged, the
--      guard's body.
--   F  the migration's preflight and post-check, replayed from the statements
--      the CLI recorded: a second run is refused, drift is refused, the state
--      before the file passes.
--   G  the gate: service_role only; authenticated and anon are refused by the
--      grant, and by the function's own check when the grant is put back.
--   B  floors: for each scope a row just inside its floor stays and one just
--      outside goes; a scope that is not listed stays whatever its age; a row
--      goes only when BOTH timestamps are older; the status does not matter;
--      other tables are untouched.
--   L  the batch: 5,000 a call, oldest first, a call with nothing to do.
--   R  what a replay does: for each kind of request, the replay of a key
--      younger than its floor is answered with the stored answer; once the key
--      row is gone (aged past the floor and purged) the replay is refused or
--      absorbed by the function's own guard (receipt, kit hand-out, recount
--      while its count is open, approval) or is a first request again
--      (shortfall drafts, returns, filtered counts); the replacement change is
--      proved in the build notes (its fixture is 0396's).
--
-- Every check that changes a stored row runs inside an undone subtransaction
-- or is stated in the order it is read. Namespace 0553. Made-up data only.
-- Wrapped in begin/rollback.

begin;
select plan(31);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.idempotency_keys'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set org   '\'05530000-0000-0000-0000-00000000000a\''
\set orgX  '\'05530000-0000-0000-0000-00000000000b\''
\set own   '\'05530000-0000-0000-0000-0000000000a0\''
\set mgr   '\'05530000-0000-0000-0000-0000000000a2\''
\set mgr2  '\'05530000-0000-0000-0000-0000000000a3\''
\set stf   '\'05530000-0000-0000-0000-0000000000a4\''
\set whA   '\'05530000-0000-0000-0000-0000000000c1\''
\set sup   '\'05530000-0000-0000-0000-0000000000c2\''
\set itR   '\'05530000-0000-0000-0000-0000000000d1\''
\set itC1  '\'05530000-0000-0000-0000-0000000000d2\''
\set itC2  '\'05530000-0000-0000-0000-0000000000d3\''
\set iRc1  '\'05530000-0000-0000-0000-0000000000d4\''
\set iRc2  '\'05530000-0000-0000-0000-0000000000d5\''
\set iSh   '\'05530000-0000-0000-0000-0000000000d6\''
\set iFc   '\'05530000-0000-0000-0000-0000000000d7\''
\set iRt   '\'05530000-0000-0000-0000-0000000000d8\''
\set po1   '\'05530000-0000-0000-0000-0000000000e1\''
\set l1    '\'05530000-0000-0000-0000-0000000000e2\''
\set bn    '\'05530000-0000-0000-0000-0000000000f1\''
\set ordS  '\'05530000-0000-0000-0000-0000000000f2\''
\set ordR  '\'05530000-0000-0000-0000-0000000000f3\''
\set lnR   '\'05530000-0000-0000-0000-0000000000f4\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own,  '0553-own@test.local',  '{}'::jsonb),
  (:mgr,  '0553-mgr@test.local',  '{}'::jsonb),
  (:mgr2, '0553-mgr2@test.local', '{}'::jsonb),
  (:stf,  '0553-stf@test.local',  '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:org,  '0553 Retry Keys',   '0553-retry-keys'),
  (:orgX, '0553 Retry Keys X', '0553-retry-keys-x');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org,  :own,  'owner',   now()),
  (:org,  :mgr,  'manager', now()),
  (:org,  :mgr2, 'manager', now()),
  (:org,  :stf,  'staff',   now()),
  (:orgX, :own,  'owner',   now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :org, '0553 Main', 'WH-0553A', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:org, :stf, :whA, true);
insert into public.organization_modules (organization_id, module_id, tier, enabled) values
  (:org, 'bundles', 'optional', true),
  (:org, 'cycle_counts', 'optional', true),
  (:org, 'returns', 'optional', true)
  on conflict (organization_id, module_id) do update set enabled = true;
insert into public.suppliers (id, organization_id, name) values (:sup, :org, '0553 Supplier');
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type, is_bundle, supplier_id, unit_cost) values
  (:itR,  :org, :whA, '0553-R',  'Received part 0553',  0,   'active', 'none', false, null, 1),
  (:itC1, :org, :whA, '0553-C1', 'Kit part one 0553',   100, 'active', 'none', false, null, 1),
  (:itC2, :org, :whA, '0553-C2', 'Kit part two 0553',   100, 'active', 'none', false, null, 1),
  (:iRc1, :org, :whA, '0553-Q1', 'Counted part one',    5,   'active', 'none', false, null, 1),
  (:iRc2, :org, :whA, '0553-Q2', 'Counted part two',    5,   'active', 'none', false, null, 1),
  (:iSh,  :org, :whA, '0553-S',  'Short part 0553',     0,   'active', 'none', false, :sup, 2),
  (:iFc,  :org, :whA, '0553-F',  'Filtered part 0553',  3,   'active', 'none', false, null, 1),
  (:iRt,  :org, :whA, '0553-T',  'Returned part 0553',  5,   'active', 'none', false, null, 7);
insert into public.purchase_orders (id, organization_id, po_number, status) values (:po1, :org, 'PO-0553-1', 'ordered');
insert into public.purchase_order_items
  (id, organization_id, purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost) values
  (:l1, :org, :po1, :itR, 100, 0, 1);
insert into public.bundles (id, organization_id, name, sku, is_active, preassembly_enabled) values
  (:bn, :org, '0553 Kit', 'KIT-0553', true, false);
insert into public.bundle_components (bundle_id, item_id, quantity, is_optional) values (:bn, :itC1, 1, false), (:bn, :itC2, 2, false);
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, fulfillment_type) values
  (:ordS, :org, :whA, 'pending_approval', 'internal', :stf, 'pickup');
insert into public.order_request_lines (order_request_id, item_id, quantity_requested, created_at) values
  (:ordS, :iSh, 6, '2026-09-01 10:00:00+00');
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, requester_name, fulfillment_type) values
  (:ordR, :org, :whA, 'completed', 'internal', :mgr, 'Mgr Person', 'pickup');
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled) values (:lnR, :ordR, :iRt, 5, 5);

create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = '' or p_hint like 'Grant the required privileges to the current role with:%' then '-' else p_hint end $$;
create function pg_temp.attempt(p_as text, p_sub uuid, p_sql text, p_prep text default null, p_check text default null)
returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_n bigint; v_seen text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_n = row_count;
    perform set_config('role', 'none', true);
    if p_check is not null then execute p_check into v_seen; end if;
    raise exception using errcode = 'XX404', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  if v_state = 'XX404' then return 'ok:' || v_n::text || coalesce(':' || v_seen, ''); end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;
-- A call that stays: value or '<sqlstate>:<hint>' when it raises (the call's own effects are undone then).
create function pg_temp.keep(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_state text; v_hint text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    v := 'ERR ' || v_state || ':' || pg_temp.hint(v_hint);
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  return v;
end $$;
-- Backdate a key row (both timestamps) as the owner: insert has no updated_at trigger, so delete and re-insert.
create function pg_temp.age(p_scope text, p_key_like text, p_age interval) returns integer language plpgsql as $$
declare n integer;
begin
  with d as (delete from public.idempotency_keys where scope = p_scope and key like p_key_like returning *)
  insert into public.idempotency_keys (id, organization_id, scope, key, request_hash, response_hash, status, resource_type, resource_id, created_at, updated_at, response)
  select id, organization_id, scope, key, request_hash, response_hash, status, resource_type, resource_id, now() - p_age, now() - p_age, response from d;
  get diagnostics n = row_count;
  return n;
end $$;
create function pg_temp.purge() returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('role', 'service_role', true);
  select public.purge_retry_keys()::text into v;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.role', '', true);
  return v;
end $$;
create function pg_temp.keys(p_scope text) returns bigint language sql as $$ select count(*) from public.idempotency_keys where scope = p_scope $$;

-- ══ More helpers ═══════════════════════════════════════════════════════════
-- The statements the CLI recorded for a migration version that contain p_tag.
create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0 $$;
create function pg_temp.mig_count(p_version text, p_tag text) returns bigint language sql stable as $$
  select count(*) from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0 $$;
-- A block of recorded statements run after p_prep, ALWAYS undone: 'ok', or '<sqlstate>:<hint>:<message tail>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    execute pg_temp.mig('0553', p_tag);
    raise exception using errcode = 'XX553', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX553' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;
-- The state before 0553: both functions gone (undone by the caller's subtransaction).
create function pg_temp.pre_state() returns text language sql as $$
  select 'drop function public.purge_retry_keys(); drop function public._retry_key_floors()' $$;
-- A key row planted as the owner, with both timestamps.
create function pg_temp.plant(p_org uuid, p_scope text, p_key text, p_age interval, p_updated_age interval default null,
                              p_status text default 'completed') returns void language sql as $$
  insert into public.idempotency_keys (organization_id, scope, key, request_hash, status, created_at, updated_at)
  values (p_org, p_scope, p_key, 'h', p_status, now() - p_age, now() - coalesce(p_updated_age, p_age)) $$;
create function pg_temp.has(p_key text) returns boolean language sql as $$
  select exists (select 1 from public.idempotency_keys where key = p_key) $$;
create function pg_temp.rcpt(p_qty numeric, p_key text, p_hash text) returns text language sql immutable as $$
  select format($q$select (public.post_receipt_v2(%L, %L, jsonb_build_array(jsonb_build_object('po_line_id', %L, 'qty_received', %s, 'qty_accepted', %s, 'qty_rejected', 0, 'unit_cost', 1)), %L, %L, null)).id::text$q$,
   '05530000-0000-0000-0000-0000000000e1','05530000-0000-0000-0000-0000000000c1','05530000-0000-0000-0000-0000000000e2', p_qty,p_qty,p_key,p_hash) $$;
create function pg_temp.kit(p_key text) returns text language sql immutable as $$
  select format($q$select public.distribute_bundle(%L, 1, %L, false, null, null, %L)::text$q$,'05530000-0000-0000-0000-0000000000f1','05530000-0000-0000-0000-0000000000c1',p_key) $$;
create function pg_temp.rc(p_items uuid[], p_key text) returns text language sql immutable as $$
  select format($q$select public.start_targeted_recount(%L, null, %L::uuid[], null, %L)::text$q$,'05530000-0000-0000-0000-00000000000a',p_items,p_key) $$;
create function pg_temp.sh(p_key text) returns text language sql immutable as $$
  select format($q$select public.draft_order_shortfall_pos(%L, jsonb_build_array(jsonb_build_object('item_id', %L, 'quantity', 2)), %L)::text$q$,'05530000-0000-0000-0000-0000000000f2','05530000-0000-0000-0000-0000000000d6',p_key) $$;
create function pg_temp.fc(p_key text) returns text language sql immutable as $$
  select format($q$select public.start_filtered_cycle_count(%L::uuid, %L::uuid, 'items', 10::numeric, null, %L)::text$q$,'05530000-0000-0000-0000-00000000000a','05530000-0000-0000-0000-0000000000c1',p_key) $$;
create function pg_temp.rbody(p_qty numeric) returns jsonb language sql immutable as $$
  select jsonb_build_object('reasonCode', 'other','lines', jsonb_build_array(jsonb_build_object('orderRequestLineId', '05530000-0000-0000-0000-0000000000f4','quantity', p_qty, 'disposition', 'restock'))) $$;
create function pg_temp.rdec(p_rma uuid) returns jsonb language sql as $$
  select jsonb_build_object('lines', (select jsonb_agg(jsonb_build_object('returnLineId', rl.id, 'disposition', 'restock','restock', jsonb_build_object('target', 'staging'))) from public.return_lines rl where rl.return_id = p_rma)) $$;
create function pg_temp.cnt(p_t text) returns bigint language plpgsql as $$
declare n bigint;
begin execute format('select count(*) from public.%I where organization_id = %L', p_t, '05530000-0000-0000-0000-00000000000a') into n; return n; end $$;
-- The answer's name and the part of it a replay changes: 'replay' flag or an error.
create function pg_temp.flag(p text) returns text language sql immutable as $$
  select case when p like 'ERR %' then p else coalesce((p::jsonb)->>'replay', 'none') end $$;
create temp table ans (k text primary key, v text);

-- ══ P. Posture ═════════════════════════════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '')
                     || '|' || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '') || '|' || (obj_description(p.oid, 'pg_proc') is not null)::text,
                     E'\n' order by p.proname)
     from pg_proc p where p.proname in ('purge_retry_keys', '_retry_key_floors') and p.pronamespace = 'public'::regnamespace),
  E'_retry_key_floors()|false|i|search_path=""|postgres|{postgres=X/postgres}|true\n'
  'purge_retry_keys()|true|v|search_path="";lock_timeout=2s|postgres|{postgres=X/postgres,service_role=X/postgres}|true',
  'P1: the floors helper is private (owner only), the purge is SECURITY DEFINER with an empty search_path and a 2 s lock timeout, executable by service_role alone; both are commented');
select is(
  public._retry_key_floors(),
  '{"batch": 5000, "days": {"weekly_digest": 60, "receipt": 400, "bundle_distribution": 400, "targeted_recount": 400,
    "order_shortfall_po": 400, "return_create": 400, "return_approval": 400, "return_replacement_change": 400,
    "filtered_cycle_count": 400}}'::jsonb,
  'P2: the numbers: batch 5000, weekly_digest 60 days, the eight replay-memory scopes 400 days, no other scope');
select is(
  (select string_agg(r.rolname || '=' || has_function_privilege(r.oid, 'public.purge_retry_keys()', 'execute')::text
                     || '/' || has_function_privilege(r.oid, 'public._retry_key_floors()', 'execute')::text, ' ' order by r.rolname)
     from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role'))
  || ' / public=' || exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = 'public.purge_retry_keys()'::regprocedure),
                                                                acldefault('f', 10))) a where a.grantee = 0)::text,
  'anon=false/false authenticated=false/false service_role=true/false / public=false',
  'P3: EXECUTE: service_role holds the purge and nothing else; anon, authenticated and PUBLIC hold neither function');
select is(
  (select string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text || ':' || t.tgfoid::regproc::text, ', ' order by t.tgname)
     from pg_trigger t where t.tgrelid = 'public.idempotency_keys'::regclass and not t.tgisinternal),
  'idempotency_keys_updated_at:19:O:tg_set_updated_at, trg_zz_idempotency_keys_guard:31:O:tg_idempotency_keys_guard',
  'P4: idempotency_keys keeps its updated_at trigger and the guard, enabled (0466 P6)');
select is(
  (select string_agg(r.rolname || '=' || coalesce((select string_agg(x.privilege_type, ',' order by x.privilege_type)
                                                     from aclexplode((select c.relacl from pg_class c where c.oid = 'public.idempotency_keys'::regclass)) x
                                                    where x.grantee = r.oid), '-'), ' ' order by r.rolname)
     from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role'))
  || ' / ' || (select string_agg(p.polname || ':' || md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')), ' ' order by p.polname)
                 from pg_policy p where p.polrelid = 'public.idempotency_keys'::regclass),
  'anon=- authenticated=INSERT,SELECT,UPDATE service_role=DELETE,INSERT,MAINTAIN,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE / idempotency_keys_select:c5ff715c8a328c17c7ec09d12d315576 idempotency_keys_write:c5ff715c8a328c17c7ec09d12d315576',
  'P5: the table''s grants (no API role may delete) and its two rules are as 0464 and 0506 left them (0466 P7)');
select is(
  (select md5(p.prosrc) || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '')
     from pg_proc p where p.oid = 'public.tg_idempotency_keys_guard()'::regprocedure),
  'aa690eaabf889ba2e39962da1bcb2a59:false:search_path=public',
  'P6: the guard function the purge passes (as the table owner) is 0466''s body');

-- ══ F. The migration''s preflight and post-check, replayed ═════════════════
select is(
  pg_temp.mig_count('0553', '$pre553$')::text || '/' || pg_temp.mig_count('0553', '$post553$')::text,
  '1/1',
  'F0: the CLI recorded the preflight and the post-check exactly once each (this file runs that text)');
select is(
  pg_temp.try_block('$pre553$', null),
  '55000:s105_preflight:s105_preflight: public._retry_key_floors() already exists; public.purge_retry_keys() already exists;',
  'F1: run again after 0553, the preflight stops (55000, s105_preflight): both functions exist');
select is(
  pg_temp.try_block('$pre553$', pg_temp.pre_state()),
  'ok',
  'F2: on the state before 0553 (both functions gone) the preflight passes');
select is(
  pg_temp.try_block('$pre553$', pg_temp.pre_state() || $x$; alter table public.idempotency_keys disable trigger trg_zz_idempotency_keys_guard$x$)
  || ' / ' || pg_temp.try_block('$pre553$', pg_temp.pre_state() || $x$; drop trigger idempotency_keys_updated_at on public.idempotency_keys$x$)
  || ' / ' || pg_temp.try_block('$pre553$', pg_temp.pre_state() || $x$; create trigger zz_probe before insert on public.idempotency_keys for each row execute function public.tg_set_updated_at()$x$),
  '55000:s105_preflight:s105_preflight: idempotency_keys triggers are idempotency_keys_updated_at:O,trg_zz_idempotency_keys_guard:D; / '
  '55000:s105_preflight:s105_preflight: idempotency_keys triggers are trg_zz_idempotency_keys_guard:O; / '
  '55000:s105_preflight:s105_preflight: idempotency_keys triggers are idempotency_keys_updated_at:O,trg_zz_idempotency_keys_guard:O,zz_probe:O;',
  'F3: a disabled, missing or extra trigger on the table is refused');
select is(
  pg_temp.try_block('$pre553$', pg_temp.pre_state() || $x$; create or replace function public.tg_idempotency_keys_guard() returns trigger language plpgsql security invoker set search_path = public as $f$ begin return coalesce(new, old); end $f$$x$)
  || ' / ' || pg_temp.try_block('$pre553$', pg_temp.pre_state() || $x$; create table public.zz_probe_fk (k uuid references public.idempotency_keys(id))$x$)
  || ' / ' || pg_temp.try_block('$pre553$', pg_temp.pre_state() || $x$; grant delete on public.idempotency_keys to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre553$', pg_temp.pre_state() || $x$; alter table public.idempotency_keys add column zz_probe text$x$)
  || ' / ' || pg_temp.try_block('$pre553$', pg_temp.pre_state() || $x$; alter table public.idempotency_keys force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre553$', pg_temp.pre_state() || $x$; grant select on public.idempotency_keys to public$x$),
  '55000:s105_preflight:s105_preflight: the guard drifted (false:search_path=public:postgres:' || md5($b$ begin return coalesce(new, old); end $b$) || '); / '
  '55000:s105_preflight:s105_preflight: foreign keys point at idempotency_keys (public.zz_probe_fk.zz_probe_fk_k_fkey); / '
  '55000:s105_preflight:s105_preflight: idempotency_keys grants of authenticated drifted (DELETE,INSERT,SELECT,UPDATE); / '
  '55000:s105_preflight:s105_preflight: idempotency_keys columns differ (id:uuid:true,organization_id:uuid:true,scope:text:true,key:text:true,request_hash:text:true,response_hash:text:false,status:text:true,resource_type:text:false,resource_id:uuid:false,created_at:timestamp with time zone:true,updated_at:timestamp with time zone:true,response:jsonb:false,zz_probe:text:false); / '
  '55000:s105_preflight:s105_preflight: public.idempotency_keys is not as described (kind r, owner postgres, row security true, forced true); / '
  '55000:s105_preflight:s105_preflight: idempotency_keys grants of PUBLIC drifted (SELECT);',
  'F4: a restated guard, a foreign key into the table, a DELETE grant, another column, forced row security and a PUBLIC grant are each refused by the preflight');
select is(
  pg_temp.try_block('$post553$', null)
  || ' / ' || pg_temp.try_block('$post553$', $x$revoke execute on function public.purge_retry_keys() from service_role$x$)
  || ' / ' || pg_temp.try_block('$post553$', $x$grant execute on function public.purge_retry_keys() to authenticated$x$)
  || ' / ' || pg_temp.try_block('$post553$', $x$alter function public.purge_retry_keys() security invoker$x$)
  || ' / ' || pg_temp.try_block('$post553$', $x$alter function public.purge_retry_keys() set lock_timeout = '10s'$x$)
  || ' / ' || pg_temp.try_block('$post553$', $x$create or replace function public._retry_key_floors() returns jsonb language sql immutable set search_path = '' as $f$ select '{"batch": 5000, "days": {"receipt": 30}}'::jsonb $f$$x$)
  || ' / ' || pg_temp.try_block('$post553$', $x$grant delete on public.idempotency_keys to authenticated$x$),
  'ok / '
  '55000:s105_postcheck:s105_postcheck: public.purge_retry_keys() is not as described (definer true, config search_path="";lock_timeout=2s, acl {postgres=X/postgres}, volatility v, owner postgres, comment true, anon false, authenticated false); / '
  '55000:s105_postcheck:s105_postcheck: public.purge_retry_keys() is not as described (definer true, config search_path="";lock_timeout=2s, acl {postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}, volatility v, owner postgres, comment true, anon false, authenticated true); / '
  '55000:s105_postcheck:s105_postcheck: public.purge_retry_keys() is not as described (definer false, config search_path="";lock_timeout=2s, acl {postgres=X/postgres,service_role=X/postgres}, volatility v, owner postgres, comment true, anon false, authenticated false); / '
  '55000:s105_postcheck:s105_postcheck: public.purge_retry_keys() is not as described (definer true, config search_path="";lock_timeout=10s, acl {postgres=X/postgres,service_role=X/postgres}, volatility v, owner postgres, comment true, anon false, authenticated false); / '
  '55000:s105_postcheck:s105_postcheck: the floors are not the ones written; / '
  '55000:s105_postcheck:s105_postcheck: an API role can delete from idempotency_keys;',
  'F5: the post-check passes on the finished state and refuses: the service role''s grant gone, an API grant, an invoker purge, another lock timeout, other floors, a DELETE grant');

-- ══ G. The gate ════════════════════════════════════════════════════════════
select is(
  pg_temp.attempt('authenticated', :mgr, 'select public.purge_retry_keys()')
  || E'\n' || pg_temp.attempt('anon', null, 'select public.purge_retry_keys()')
  || E'\n' || pg_temp.attempt('service_role', null, 'select public._retry_key_floors()'),
  E'42501:-:permission denied for function purge_retry_keys\n'
  || E'42501:-:permission denied for function purge_retry_keys\n'
  || '42501:-:permission denied for function _retry_key_floors',
  'G1: authenticated and anon are refused by the grant, and the private helper is closed even to service_role');
select is(
  pg_temp.attempt('authenticated', :mgr, 'select public.purge_retry_keys()', 'grant execute on function public.purge_retry_keys() to authenticated')
  || E'\n' || pg_temp.attempt('anon', null, 'select public.purge_retry_keys()', 'grant execute on function public.purge_retry_keys() to anon'),
  E'42501:retry_keys_not_allowed:retry_keys_not_allowed\n42501:retry_keys_not_allowed:retry_keys_not_allowed',
  'G2: with the grant put back by mistake, the function still refuses authenticated and anon (42501 retry_keys_not_allowed): the second lock');
select is(
  pg_temp.attempt('service_role', null, 'select public.purge_retry_keys()')
  || ' ' || pg_temp.attempt('postgres', null, 'select public.purge_retry_keys()'),
  'ok:1 ok:1',
  'G3: service_role (the scheduled call) and the owner can run it; the table''s guard does not stop the definer''s delete');

-- ══ B. Floors ══════════════════════════════════════════════════════════════
create temp table floors (scope text primary key, days int);
insert into floors values ('weekly_digest', 60), ('receipt', 400), ('bundle_distribution', 400), ('targeted_recount', 400),
  ('order_shortfall_po', 400), ('return_create', 400), ('return_approval', 400), ('return_replacement_change', 400),
  ('filtered_cycle_count', 400);
select pg_temp.plant(:org, f.scope, 'b-in-' || f.scope, f.days * interval '1 day' - interval '1 hour'),
       pg_temp.plant(:org, f.scope, 'b-out-' || f.scope, f.days * interval '1 day' + interval '1 hour'),
       pg_temp.plant(:orgX, f.scope, 'b-outX-' || f.scope, f.days * interval '1 day' + interval '1 hour')
  from floors f;
-- Not listed, or listed under another spelling: never removed, whatever the age.
select pg_temp.plant(:org, s, 'b-unlisted-' || s, interval '5000 days')
  from unnest(array['other_scope', 'selection', '', 'WEEKLY_DIGEST', 'receipt ', 'return_change']) s;
-- The newer timestamp counts: either one inside the floor keeps the row.
select pg_temp.plant(:org, 'receipt', 'b-newupd', interval '1000 days', interval '10 days');
select pg_temp.plant(:org, 'receipt', 'b-newcre', interval '10 days', interval '1000 days');
-- The status does not matter.
select pg_temp.plant(:org, 'receipt', 'b-st-' || s, interval '500 days', null, s) from unnest(array['in_progress', 'failed', 'completed']) s;
select count(*) as "rcBefore" from public.receipts \gset
select count(*) as "ccBefore" from public.cycle_counts \gset
select count(*) as "bdBefore" from public.bundle_distributions \gset
select count(*) as "poBefore" from public.purchase_orders \gset
select pg_temp.purge() as "purgeB" \gset
select is(
  (:'purgeB'::jsonb),
  '{"deleted": 21, "by_scope": {"weekly_digest": 2, "receipt": 5, "bundle_distribution": 2, "targeted_recount": 2,
    "order_shortfall_po": 2, "return_create": 2, "return_approval": 2, "return_replacement_change": 2,
    "filtered_cycle_count": 2}}'::jsonb,
  'B1: one call removes the 9 rows just outside their floors in organization A, the 9 in organization B (the floor does not depend on the organization) and the 3 status rows (in_progress, failed, completed), counted by scope, and no more');
select is(
  (select string_agg(f.scope || '=' || pg_temp.has('b-in-' || f.scope)::text || '/' || pg_temp.has('b-out-' || f.scope)::text
                     || '/' || pg_temp.has('b-outX-' || f.scope)::text, ' ' order by f.scope) from floors f),
  'bundle_distribution=true/false/false filtered_cycle_count=true/false/false order_shortfall_po=true/false/false receipt=true/false/false return_approval=true/false/false return_create=true/false/false return_replacement_change=true/false/false targeted_recount=true/false/false weekly_digest=true/false/false',
  'B2: for each of the nine scopes the row one hour inside its floor stays and the one an hour outside goes (weekly_digest 60 days, the rest 400)');
select is(
  (select count(*) from public.idempotency_keys where key like 'b-unlisted-%')::text
  || '|' || pg_temp.has('b-newupd')::text || '|' || pg_temp.has('b-newcre')::text
  || '|' || (select count(*) from public.idempotency_keys where key like 'b-st-%'),
  '6|true|true|0',
  'B3: a scope that is not listed (or is spelled differently) stays at any age; a row stays when either timestamp is inside the floor; the status does not matter');
select is(
  (select count(*) from public.receipts)::text || '|' || (select count(*) from public.cycle_counts)::text || '|'
  || (select count(*) from public.bundle_distributions)::text || '|' || (select count(*) from public.purchase_orders)::text,
  :'rcBefore' || '|' || :'ccBefore' || '|' || :'bdBefore' || '|' || :'poBefore',
  'B4: no other table changes (receipts, cycle counts, kit distributions, purchase orders)');
select is(pg_temp.purge(), '{"deleted": 0, "by_scope": {}}', 'B5: a call with nothing left to remove answers deleted 0 and an empty by_scope');
delete from public.idempotency_keys where key like 'b-%';

-- ══ L. The batch ═══════════════════════════════════════════════════════════
insert into public.idempotency_keys (organization_id, scope, key, request_hash, status, created_at, updated_at)
select :org, 'weekly_digest', 'l-' || lpad(i::text, 5, '0'), 'h', 'completed',
       now() - interval '100 days' - i * interval '1 minute', now() - interval '100 days' - i * interval '1 minute'
  from generate_series(1, 5012) i;
select pg_temp.purge() as "purgeL1" \gset
select is(
  (:'purgeL1'::jsonb)::text || '|' || (select count(*) from public.idempotency_keys where key like 'l-%')
  || '|' || (select string_agg(key, ',' order by key) from public.idempotency_keys where key like 'l-%'),
  '{"deleted": 5000, "by_scope": {"weekly_digest": 5000}}|12|l-00001,l-00002,l-00003,l-00004,l-00005,l-00006,l-00007,l-00008,l-00009,l-00010,l-00011,l-00012',
  'L1: 5,012 rows past the floor: a call removes 5,000 and leaves 12, and the 12 left are the 12 NEWEST (oldest first: l-00001 is the newest, l-05012 the oldest)');
select pg_temp.purge() as "purgeL2" \gset
select (select count(*) from public.idempotency_keys where key like 'l-%') as "leftL" \gset
select is(
  (:'purgeL2'::jsonb)::text || '|' || :'leftL' || '|' || pg_temp.purge(),
  '{"deleted": 12, "by_scope": {"weekly_digest": 12}}|0|{"deleted": 0, "by_scope": {}}',
  'L2: the next call removes the last 12 (fewer than 5,000: the job stops), the one after removes nothing');

-- ══ R. What a replay does ══════════════════════════════════════════════════
-- Each kind: the first call, a replay with the key row 399 days old (inside
-- the floor, a purge between), then the key row 401 days old and purged, and
-- the replay again. Errors are undone by the call that raised them.
-- Receipts.
insert into ans select 'rc1', pg_temp.keep('authenticated', :mgr, pg_temp.rcpt(2, 'rk-1', 'h-1'));
select pg_temp.age('receipt', 'rk-1', interval '399 days');
select pg_temp.purge() as "pR1" \gset
insert into ans select 'rc2', pg_temp.keep('authenticated', :mgr, pg_temp.rcpt(2, 'rk-1', 'h-1'));
select pg_temp.age('receipt', 'rk-1', interval '401 days');
select pg_temp.purge() as "pR2" \gset
insert into ans select 'rc3', pg_temp.keep('authenticated', :mgr, pg_temp.rcpt(2, 'rk-1', 'h-1'));
select is(
  ((select v from ans where k = 'rc2') = (select v from ans where k = 'rc1'))::text || '|' || ((:'pR1'::jsonb)->>'deleted')
  || '|' || ((:'pR2'::jsonb)->'by_scope'->>'receipt') || '|' || (select v from ans where k = 'rc3') || '|' || pg_temp.cnt('receipts'),
  'true|0|1|ERR 55000:-|1',
  'R1 receipt: a replay with the key row inside its floor is answered with the same receipt; with the key row gone it is refused 55000 idempotency_conflict (the receipt carries its key itself), and one receipt remains');
-- Kit hand-outs.
insert into ans select 'kt1', pg_temp.keep('authenticated', :mgr, pg_temp.kit('kk-1'));
select pg_temp.age('bundle_distribution', 'kk-1', interval '399 days');
select pg_temp.purge() as "pK1" \gset
insert into ans select 'kt2', pg_temp.keep('authenticated', :mgr, pg_temp.kit('kk-1'));
select pg_temp.age('bundle_distribution', 'kk-1', interval '401 days');
select pg_temp.purge() as "pK2" \gset
insert into ans select 'kt3', pg_temp.keep('authenticated', :mgr, pg_temp.kit('kk-1'));
select is(
  ((select v from ans where k = 'kt2') = (select v from ans where k = 'kt1'))::text || '|' || ((:'pK1'::jsonb)->>'deleted')
  || '|' || ((:'pK2'::jsonb)->'by_scope'->>'bundle_distribution') || '|' || (select v from ans where k = 'kt3')
  || '|' || (select count(*) from public.bundle_distributions where bundle_id = :bn),
  'true|0|1|ERR 55000:-|1',
  'R2 kit hand-out: the replay inside the floor is answered with the same distribution; with the key row gone it is refused 55000 idempotency_conflict (the distribution carries its key), and one distribution remains');
-- Recounts.
insert into ans select 'rn1', pg_temp.keep('authenticated', :mgr, pg_temp.rc(array[:iRc1]::uuid[], 'rn-1'));
select pg_temp.age('targeted_recount', 'rn-1', interval '399 days');
select pg_temp.purge() as "pN1" \gset
insert into ans select 'rn2', pg_temp.keep('authenticated', :mgr, pg_temp.rc(array[:iRc1]::uuid[], 'rn-1'));
select pg_temp.age('targeted_recount', 'rn-1', interval '401 days');
select pg_temp.purge() as "pN2" \gset
insert into ans select 'rn3', pg_temp.keep('authenticated', :mgr, pg_temp.rc(array[:iRc1]::uuid[], 'rn-1'));
select is(
  ((select v::jsonb->>'replay' from ans where k = 'rn2'))
  || '|' || ((select v::jsonb->>'cycleCountId' from ans where k = 'rn2') = (select v::jsonb->>'cycleCountId' from ans where k = 'rn1'))::text
  || '|' || ((:'pN1'::jsonb)->>'deleted') || '|' || ((:'pN2'::jsonb)->'by_scope'->>'targeted_recount')
  || '|' || (select (v::jsonb->>'created') || ':' || (v::jsonb->>'lineCount') || ':' || (v::jsonb->>'replay') from ans where k = 'rn3')
  || '|' || pg_temp.cnt('cycle_counts'),
  'true|true|0|1|false:0:false|1',
  'R3 recount: a replay inside the floor is answered with the same count; with the key row gone it is a first request again, but the item is already in an open count, so it makes no second count (the open-count rule, not the key; once that count is closed a replay would count again)');
-- Shortfall drafts.
insert into ans select 'sh1', pg_temp.keep('authenticated', :mgr, pg_temp.sh('sh-1'));
select pg_temp.age('order_shortfall_po', 'sh-1', interval '399 days');
select pg_temp.purge() as "pS1" \gset
insert into ans select 'sh2', pg_temp.keep('authenticated', :mgr, pg_temp.sh('sh-1'));
select pg_temp.age('order_shortfall_po', 'sh-1', interval '401 days');
select pg_temp.purge() as "pS2" \gset
insert into ans select 'sh3', pg_temp.keep('authenticated', :mgr, pg_temp.sh('sh-1'));
select is(
  pg_temp.flag((select v from ans where k = 'sh2')) || '|' || pg_temp.flag((select v from ans where k = 'sh3'))
  || '|' || ((select v::jsonb->'created'->0->>'purchaseOrderId' from ans where k = 'sh2') = (select v::jsonb->'created'->0->>'purchaseOrderId' from ans where k = 'sh1'))::text
  || '|' || ((select v::jsonb->'created'->0->>'purchaseOrderId' from ans where k = 'sh3') = (select v::jsonb->'created'->0->>'purchaseOrderId' from ans where k = 'sh1'))::text
  || '|' || (select count(*) from public.purchase_orders where organization_id = :org and po_number like 'PO-%' and created_by = :mgr),
  'true|false|true|false|2',
  'R4 shortfall draft: a replay inside the floor answers the same draft; with the key row gone it is a first request again and makes a SECOND draft purchase order (no guard of its own)');
-- Filtered counts.
insert into ans select 'fc1', pg_temp.keep('authenticated', :mgr, pg_temp.fc('fc-1'));
select pg_temp.age('filtered_cycle_count', 'fc-1', interval '399 days');
select pg_temp.purge() as "pF1" \gset
insert into ans select 'fc2', pg_temp.keep('authenticated', :mgr, pg_temp.fc('fc-1'));
select pg_temp.age('filtered_cycle_count', 'fc-1', interval '401 days');
select pg_temp.purge() as "pF2" \gset
select pg_temp.cnt('cycle_counts') as "ccF" \gset
insert into ans select 'fc3', pg_temp.keep('authenticated', :mgr, pg_temp.fc('fc-1'));
select is(
  pg_temp.flag((select v from ans where k = 'fc2')) || '|' || pg_temp.flag((select v from ans where k = 'fc3'))
  || '|' || ((select (v::jsonb->>'cycleCountId') from ans where k = 'fc2') = (select (v::jsonb->>'cycleCountId') from ans where k = 'fc1'))::text
  || '|' || (pg_temp.cnt('cycle_counts') - :'ccF'),
  'true|false|true|1',
  'R5 filtered count: a replay inside the floor answers the same count; with the key row gone it is a first request again and starts a SECOND count (no guard of its own)');
-- Returns: staff create, requester create, approval.
insert into ans select 'rt1', pg_temp.keep('authenticated', :mgr, format($q$select public.create_return_request(%L, %L::jsonb, '05530000-0000-4000-8000-000000000a01')::text$q$, :ordR, pg_temp.rbody(1)));
select pg_temp.age('return_create', '%', interval '399 days');
select pg_temp.purge() as "pT1" \gset
insert into ans select 'rt2', pg_temp.keep('authenticated', :mgr, format($q$select public.create_return_request(%L, %L::jsonb, '05530000-0000-4000-8000-000000000a01')::text$q$, :ordR, pg_temp.rbody(1)));
select pg_temp.age('return_create', '%', interval '401 days');
select pg_temp.purge() as "pT2" \gset
insert into ans select 'rt3', pg_temp.keep('authenticated', :mgr, format($q$select public.create_return_request(%L, %L::jsonb, '05530000-0000-4000-8000-000000000a01')::text$q$, :ordR, pg_temp.rbody(1)));
select is(
  pg_temp.flag((select v from ans where k = 'rt2')) || '|' || pg_temp.flag((select v from ans where k = 'rt3'))
  || '|' || ((select v::jsonb->>'returnId' from ans where k = 'rt2') = (select v::jsonb->>'returnId' from ans where k = 'rt1'))::text
  || '|' || ((select v::jsonb->>'returnId' from ans where k = 'rt3') = (select v::jsonb->>'returnId' from ans where k = 'rt1'))::text
  || '|' || pg_temp.cnt('returns'),
  'true|false|true|false|2',
  'R6 staff return: a replay inside the floor answers the same RMA; with the key row gone it is a first request again and opens a SECOND RMA (no guard of its own)');
insert into ans select 'rq1', pg_temp.keep('service_role', null, format($q$select public.create_requester_return_request(%L, %L::jsonb, '05530000-0000-4000-8000-000000000a02', '{"channel":"token"}'::jsonb)::text$q$, :ordR, pg_temp.rbody(1)));
select pg_temp.age('return_create', '%', interval '399 days');
select pg_temp.purge() as "pQ1" \gset
insert into ans select 'rq2', pg_temp.keep('service_role', null, format($q$select public.create_requester_return_request(%L, %L::jsonb, '05530000-0000-4000-8000-000000000a02', '{"channel":"token"}'::jsonb)::text$q$, :ordR, pg_temp.rbody(1)));
select pg_temp.age('return_create', '%', interval '401 days');
select pg_temp.purge() as "pQ2" \gset
select pg_temp.cnt('returns') as "retQ" \gset
insert into ans select 'rq3', pg_temp.keep('service_role', null, format($q$select public.create_requester_return_request(%L, %L::jsonb, '05530000-0000-4000-8000-000000000a02', '{"channel":"token"}'::jsonb)::text$q$, :ordR, pg_temp.rbody(1)));
select is(
  pg_temp.flag((select v from ans where k = 'rq2')) || '|' || pg_temp.flag((select v from ans where k = 'rq3'))
  || '|' || (pg_temp.cnt('returns') - :'retQ'),
  'true|false|1',
  'R7 requester return: a replay inside the floor answers the same RMA; with the key row gone it opens another RMA (no guard of its own)');
select (pg_temp.keep('authenticated', :mgr, format($q$select public.create_return_request(%L, %L::jsonb, '05530000-0000-4000-8000-000000000a03')::text$q$, :ordR, pg_temp.rbody(1)))::jsonb)->>'returnId' as "rid" \gset
insert into ans select 'ap1', pg_temp.keep('authenticated', :mgr, format('select public.approve_return(%L, 0, %L::jsonb, false)::text', :'rid', pg_temp.rdec(:'rid'::uuid)));
select pg_temp.age('return_approval', '%', interval '399 days');
select pg_temp.purge() as "pA1" \gset
insert into ans select 'ap2', pg_temp.keep('authenticated', :mgr, format('select public.approve_return(%L, 0, %L::jsonb, false)::text', :'rid', pg_temp.rdec(:'rid'::uuid)));
select pg_temp.age('return_approval', '%', interval '401 days');
select pg_temp.purge() as "pA2" \gset
insert into ans select 'ap3', pg_temp.keep('authenticated', :mgr, format('select public.approve_return(%L, 0, %L::jsonb, false)::text', :'rid', pg_temp.rdec(:'rid'::uuid)));
select is(
  pg_temp.flag((select v from ans where k = 'ap2')) || '|' || (select v from ans where k = 'ap3')
  || '|' || (select count(*) from public.return_decisions where return_id = :'rid'::uuid and kind = 'approved'),
  'true|ERR P0001:invalid_status_transition|1',
  'R8 approval: a replay inside the floor answers the same approval; with the key row gone it is refused P0001 invalid_status_transition (the RMA is no longer requested), and one approval is recorded');
-- The replacement change (return_replacement_change) needs 0396''s exchange fixture: proved in the build notes (replay refused P0001 return_changed, no second replacement order).

-- ══ D. Docs ════════════════════════════════════════════════════════════════
select ok(
  (select obj_description('public.purge_retry_keys()'::regprocedure, 'pg_proc') ~ 'service_role only'
      and obj_description('public.purge_retry_keys()'::regprocedure, 'pg_proc') ~ 'A scope not listed is never removed'),
  'D1: the function''s comment names its gate and the unlisted-scope rule');

select * from finish();
rollback;
