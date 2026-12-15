-- supabase/tests/0630_stock_operations_quick_adjust_once.test.sql
--
-- Proves migration 0630: a quick stock adjustment that carries an operation id
-- is applied once (public.adjust_stock_once), recorded in
-- public.stock_operations in the same transaction, read back through
-- public.stock_operation_status, and removed after 400 days by
-- public.purge_stock_operations().
--
--   P  posture: the table (row security, grants, the two policies, keys,
--      checks, no trigger), the four functions (mode, volatility, search_path,
--      owner, ACL, comment), the EXECUTE matrix, the numbers, the exact key
--      set of every answer.
--   K  kept working: a call with no id (public.adjust_stock, seven named
--      arguments, as an installed phone sends it) writes no record; a first
--      call moves the stock once and records once; the same id and request
--      again changes nothing and answers only {replay, applied_at}; the hash
--      reads 1 and 1.0000, null and empty, the same; location and draw mode
--      are not in it; the flag is put back.
--   C  conflicts: the same id with another quantity, type, reason, notes or
--      item is refused P0001 idempotency_conflict with no detail, and no
--      movement is added.
--   I  isolation: another member of the organization and a member of another
--      organization write their own record under the same id; each reads
--      none for the other's id; a member removed from the organization gets
--      none and no item; a member whose role fell below staff still learns an
--      earlier send applied (status and replay) and is refused a new id.
--   R  refusals leave no record and the id stays usable: not enough stock,
--      a viewer, signed out, no id, an item the caller cannot read; anon has
--      no EXECUTE.
--   D  the table: a direct insert (no flag, 'on', another transaction's id),
--      update and delete by an API role are refused; service_role reads and
--      cannot write; a member reads only their own rows.
--   S  status: none, applied, the exact key set, signed out.
--   U  purge: service_role only (and the function's own check when a grant is
--      put back), the floor (399 days stay, 401 go), 5,000 a call oldest
--      first, a replay after the purge is a first request again.
--   F  the migration's preflight and post-check, replayed from the statements
--      the CLI recorded.
--   Z  frozen: public.adjust_stock and ledger.adjust_stock are as they were
--      (md5), the installed phone's call still works.
--
-- Fixtures as the test superuser (RLS bypassed). begin/rollback: nothing
-- leaks. Namespace 06300000. Made-up data only.

begin;

select plan(51);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.inventory_items',
  'public.stock_operations'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA   '\'06300000-0000-0000-0000-00000000000a\''
\set orgB   '\'06300000-0000-0000-0000-00000000000b\''
\set own    '\'06300000-0000-0000-0000-0000000000a0\''
\set mgr    '\'06300000-0000-0000-0000-0000000000a1\''
\set stf    '\'06300000-0000-0000-0000-0000000000a2\''
\set stf2   '\'06300000-0000-0000-0000-0000000000a3\''
\set vwr    '\'06300000-0000-0000-0000-0000000000a4\''
\set rem    '\'06300000-0000-0000-0000-0000000000a5\''
\set stfB   '\'06300000-0000-0000-0000-0000000000b1\''
\set nobody '\'06300000-0000-0000-0000-0000000000c1\''
\set whA    '\'06300000-0000-0000-0000-0000000000d1\''
\set whB    '\'06300000-0000-0000-0000-0000000000d2\''
\set iA     '\'06300000-0000-0000-0000-000000000f01\''
\set iA2    '\'06300000-0000-0000-0000-000000000f02\''
\set iB     '\'06300000-0000-0000-0000-000000000f03\''
\set op1    '\'06301111-0000-4000-8000-000000000001\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own,    '0630-own@test.local',    '{}'::jsonb),
  (:mgr,    '0630-mgr@test.local',    '{}'::jsonb),
  (:stf,    '0630-stf@test.local',    '{}'::jsonb),
  (:stf2,   '0630-stf2@test.local',   '{}'::jsonb),
  (:vwr,    '0630-vwr@test.local',    '{}'::jsonb),
  (:rem,    '0630-rem@test.local',    '{}'::jsonb),
  (:stfB,   '0630-stfb@test.local',   '{}'::jsonb),
  (:nobody, '0630-nobody@test.local', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, '0630 Operations A', '0630-operations-a'),
  (:orgB, '0630 Operations B', '0630-operations-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own,  'owner',   now()),
  (:orgA, :mgr,  'manager', now()),
  (:orgA, :stf,  'staff',   now()),
  (:orgA, :stf2, 'staff',   now()),
  (:orgA, :vwr,  'viewer',  now()),
  (:orgA, :rem,  'staff',   now()),
  (:orgB, :stfB, 'staff',   now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, '0630 Main A', 'WH-0630A', 'active'),
  (:whB, :orgB, '0630 Main B', 'WH-0630B', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stf,  :whA, true),
  (:orgA, :stf2, :whA, true),
  (:orgA, :rem,  :whA, true),
  (:orgA, :vwr,  :whA, true),
  (:orgB, :stfB, :whB, true);
insert into public.inventory_items (id, organization_id, warehouse_id, name, sku, quantity_on_hand, status) values
  (:iA,  :orgA, :whA, 'Operation part A',   'SKU-0630-A',  100, 'active'),
  (:iA2, :orgA, :whA, 'Operation part A2',  'SKU-0630-A2', 100, 'active'),
  (:iB,  :orgB, :whB, 'Operation part B',   'SKU-0630-B',  100, 'active');

-- ══ Helpers ═══════════════════════════════════════════════════════════════
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = '' or p_hint like 'Grant the required privileges to the current role with:%' then '-' else p_hint end $$;
-- A statement as a role, ALWAYS undone: 'ok:<rows>[:<check>]' or '<sqlstate>:<hint>:<message>'.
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
-- A call that stays: its text, or 'ERR <sqlstate>:<hint>:<message>' when it raises (its own effects are undone then).
create function pg_temp.keep(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_state text; v_hint text; v_msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
    v := 'ERR ' || v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  return v;
end $$;
-- The DETAIL a raised call carries ('<no detail>' when none; its effects are undone).
create function pg_temp.detail(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_det text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    v_det := '<no error>';
  exception when others then
    get stacked diagnostics v_det = pg_exception_detail;
    v_det := coalesce(nullif(v_det, ''), '<no detail>');
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  return v_det;
end $$;
-- The keyed call: id, item, quantity, type, location, reason, notes, mode.
create function pg_temp.once(p_id text, p_item text, p_qty numeric, p_type text default 'add',
                             p_reason text default 'Count', p_notes text default null,
                             p_loc text default null, p_mode text default 'placed') returns text language sql immutable as $$
  select format($q$select public.adjust_stock_once(%L::uuid, %L::uuid, %s::numeric, %L, %L::uuid, %L, %L, %L)::text$q$,
                p_id, p_item, p_qty, p_type, p_loc, p_reason, p_notes, p_mode) $$;
create function pg_temp.status(p_org text, p_id text) returns text language sql immutable as $$
  select format($q$select public.stock_operation_status(%L::uuid, 'quick_adjust', %L::uuid)::text$q$, p_org, p_id) $$;
create function pg_temp.onhand(p_item uuid) returns numeric language sql as $$ select quantity_on_hand from public.inventory_items where id = p_item $$;
create function pg_temp.moves(p_item uuid) returns bigint language sql as $$ select count(*) from public.stock_movements where item_id = p_item $$;
create function pg_temp.ops(p_org uuid) returns bigint language sql as $$ select count(*) from public.stock_operations where organization_id = p_org $$;
create function pg_temp.keys(p text) returns text language sql immutable as $$
  select (select string_agg(k, ',' order by k) from jsonb_object_keys(p::jsonb) k) $$;
-- The statements the CLI recorded for a migration version that contain p_tag.
create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0 $$;
create function pg_temp.mig_count(p_version text, p_tag text) returns bigint language sql stable as $$
  select count(*) from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0 $$;
-- A block of recorded statements run after p_prep, ALWAYS undone: 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    execute pg_temp.mig('0630', p_tag);
    raise exception using errcode = 'XX630', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX630' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;
-- The state before 0630 (undone by the caller's subtransaction).
create function pg_temp.pre_state() returns text language sql as $$
  select 'drop function public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text);
          drop function public.stock_operation_status(uuid, text, uuid);
          drop function public.purge_stock_operations();
          drop function public._stock_operation_floors();
          drop table public.stock_operations' $$;
create function pg_temp.purge() returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('role', 'service_role', true);
  select public.purge_stock_operations()::text into v;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.role', '', true);
  return v;
end $$;

-- ══ P. Posture ═════════════════════════════════════════════════════════════
select is(
  (select c.relrowsecurity::text || '/' || c.relforcerowsecurity::text || '/' || pg_get_userbyid(c.relowner) || '/' || c.relkind::text
     from pg_class c where c.oid = 'public.stock_operations'::regclass)
  || ' / ' || (select string_agg(r.rolname || '=' || coalesce((select string_agg(x.privilege_type, ',' order by x.privilege_type)
                                                               from aclexplode((select c.relacl from pg_class c where c.oid = 'public.stock_operations'::regclass)) x
                                                              where x.grantee = r.oid), '-'), ' ' order by r.rolname)
                 from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role'))
  || ' / public=' || exists (select 1 from aclexplode((select c.relacl from pg_class c where c.oid = 'public.stock_operations'::regclass)) a where a.grantee = 0)::text,
  'true/false/postgres/r / anon=- authenticated=INSERT,SELECT service_role=SELECT / public=false',
  'P1: stock_operations has row security (not forced), is owned by postgres, and grants authenticated SELECT and INSERT, service_role SELECT, anon and PUBLIC nothing: nobody may update or delete');
select is(
  (select string_agg(p.polname || ':' || p.polcmd::text || ':' || (select string_agg(pg_get_userbyid(x), ',') from unnest(p.polroles) x)
                     || ':' || regexp_replace(coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''), '\s+', ' ', 'g'),
                     E'\n' order by p.polname)
     from pg_policy p where p.polrelid = 'public.stock_operations'::regclass),
  $p$stock_operations_insert:a:authenticated:|((user_id = ( SELECT auth.uid() AS uid)) AND ( SELECT is_org_member(stock_operations.organization_id) AS is_org_member) AND (COALESCE(current_setting('stockpilot.stock_operation'::text, true), ''::text) = (pg_current_xact_id())::text))$p$
  || E'\n' ||
  $p$stock_operations_select:r:authenticated:((user_id = ( SELECT auth.uid() AS uid)) AND ( SELECT is_org_member(stock_operations.organization_id) AS is_org_member))|$p$,
  'P2: exactly two policies: own rows of a current member to read; the same plus this transaction''s flag to insert; none to update or delete');
select is(
  (select string_agg(k.contype::text || ':' || pg_get_constraintdef(k.oid), ' | ' order by k.contype, k.conname)
     from pg_constraint k where k.conrelid = 'public.stock_operations'::regclass)
  || ' / triggers=' || (select count(*) from pg_trigger t where t.tgrelid = 'public.stock_operations'::regclass and not t.tgisinternal)
  || ' / fk-into=' || (select count(*) from pg_constraint k where k.confrelid = 'public.stock_operations'::regclass),
  'c:CHECK ((operation_type = ''quick_adjust''::text)) | c:CHECK ((request_hash ~ ''^v1:[0-9a-f]{32}$''::text)) | f:FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE | p:PRIMARY KEY (organization_id, user_id, operation_type, operation_id) / triggers=0 / fk-into=0',
  'P3: the primary key is (organization, member, type, id); one foreign key (the organization, cascading; none on the member or the item); the type and hash checks; no trigger; nothing points into it');
select is(
  (select string_agg(p.oid::regprocedure::text || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '')
                     || '|' || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '') || '|' || (obj_description(p.oid, 'pg_proc') is not null)::text,
                     E'\n' order by p.proname)
     from pg_proc p where p.proname in ('adjust_stock_once', 'stock_operation_status', 'purge_stock_operations', '_stock_operation_floors')
      and p.pronamespace = 'public'::regnamespace),
  E'_stock_operation_floors()|false|i|search_path=""|postgres|{postgres=X/postgres}|true\n'
  || E'adjust_stock_once(uuid,uuid,numeric,text,uuid,text,text,text)|false|v|search_path=public, pg_temp;lock_timeout=5s|postgres|{postgres=X/postgres,authenticated=X/postgres}|true\n'
  || E'purge_stock_operations()|true|v|search_path="";lock_timeout=2s|postgres|{postgres=X/postgres,service_role=X/postgres}|true\n'
  || E'stock_operation_status(uuid,text,uuid)|false|s|search_path=public, pg_temp|postgres|{postgres=X/postgres,authenticated=X/postgres}|true',
  'P4: the four functions: the once-function and the status are SECURITY INVOKER (the status STABLE), the purge SECURITY DEFINER with an empty search_path and a 2 s lock timeout, the floors helper private; owner postgres; each commented');
select is(
  (select string_agg(r.rolname || '=' || has_function_privilege(r.oid, 'public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text)', 'execute')::text
                     || '/' || has_function_privilege(r.oid, 'public.stock_operation_status(uuid, text, uuid)', 'execute')::text
                     || '/' || has_function_privilege(r.oid, 'public.purge_stock_operations()', 'execute')::text
                     || '/' || has_function_privilege(r.oid, 'public._stock_operation_floors()', 'execute')::text, ' ' order by r.rolname)
     from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role'))
  || ' / public=' || (select count(*) from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       where a.grantee = 0 and p.oid in ('public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text)'::regprocedure,
                             'public.stock_operation_status(uuid, text, uuid)'::regprocedure, 'public.purge_stock_operations()'::regprocedure,
                             'public._stock_operation_floors()'::regprocedure)),
  'anon=false/false/false/false authenticated=true/true/false/false service_role=false/false/true/false / public=0',
  'P5: EXECUTE: authenticated holds the once-function and the status only; service_role the purge only; anon, PUBLIC and the floors helper nobody');
select is(
  public._stock_operation_floors(),
  '{"batch": 5000, "days": {"quick_adjust": 400}}'::jsonb,
  'P6: the numbers: batch 5000, quick_adjust 400 days, no other type');

-- ══ K. Kept working ════════════════════════════════════════════════════════
-- No id: today's call, as an installed phone sends it (seven named arguments).
select pg_temp.attempt('authenticated', :stf,
  $$select public.adjust_stock(p_item_id => '06300000-0000-0000-0000-000000000f01', p_quantity_change => 1, p_movement_type => 'add', p_location_id => null, p_reason => 'x', p_notes => null, p_mode => 'placed')$$,
  null, $$select pg_temp.ops('06300000-0000-0000-0000-00000000000a')$$) as "k1" \gset
select is(:'k1'::text, 'ok:1:0', 'K1: public.adjust_stock with its seven named arguments still works for staff and writes no operation record');

select pg_temp.onhand(:iA) as "q0" \gset
select pg_temp.moves(:iA) as "m0" \gset
select pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA, 5)) as "k2" \gset
select is(
  (:'k2'::jsonb ->> 'replay') || '|' || trim_scale((:'k2'::jsonb -> 'item' ->> 'quantity_on_hand')::numeric - :q0::numeric)::text
  || '|' || trim_scale(pg_temp.onhand(:iA) - :q0::numeric)::text || '|' || (pg_temp.moves(:iA) - :m0::bigint)::text || '|' || pg_temp.ops(:orgA)::text
  || '|' || (select string_agg(user_id::text || ':' || operation_type || ':' || item_id::text || ':' || (request_hash ~ '^v1:[0-9a-f]{32}$')::text, ',')
               from public.stock_operations where organization_id = :orgA)
  || '|' || (select user_id = :stf::uuid from public.stock_movements where item_id = :iA order by created_at desc limit 1)::text,
  'false|5|5|1|1|' || :stf || ':quick_adjust:' || :iA || ':true|true',
  'K2: a first call moves the stock once (answer, item and history agree: +5, one movement for the caller) and records one operation (the caller, the item, a v1 hash)');
select is(pg_temp.keys(:'k2'), 'applied_at,item,replay', 'K3: a first answer is exactly {replay, applied_at, item}');
select is(coalesce(current_setting('stockpilot.stock_operation', true), ''), '', 'K4: the carrier flag is put back after the call');

select pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA, 5)) as "k5" \gset
select is(
  (:'k5'::jsonb ->> 'replay') || '|' || pg_temp.keys(:'k5') || '|' || trim_scale(pg_temp.onhand(:iA) - :q0::numeric)::text
  || '|' || (pg_temp.moves(:iA) - :m0::bigint)::text || '|' || pg_temp.ops(:orgA)::text
  || '|' || ((:'k5'::jsonb ->> 'applied_at')::timestamptz = (:'k2'::jsonb ->> 'applied_at')::timestamptz)::text,
  'true|applied_at,replay|5|1|1|true',
  'K5: the same id and request again changes nothing (one movement, +5, one record) and answers exactly {replay, applied_at} with the first time: no stock number, no item');
select is(
  (:'k5' !~* 'quantity|item|on_hand'),
  true,
  'K6: the replay answer carries no quantity, item or stock text');

select is(
  pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA, 5.0000, 'add', 'Count', ''))::jsonb ->> 'replay',
  'true',
  'K7: the hash reads 5 and 5.0000, and a null and an empty note, as the same request');
select is(
  pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA, 5, 'add', 'Count', null, null, 'any'))::jsonb ->> 'replay',
  'true',
  'K8: the draw mode is not in the hash (a retry with another mode is a replay)');
select is(
  pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA, 5, 'add', 'Count', null, '06300000-0000-0000-0000-0000000000ee'))::jsonb ->> 'replay',
  'true',
  'K9: the location is not in the hash (a retry after a put-away is a replay, and the location is not even looked at)');

-- ══ C. Conflicts ═══════════════════════════════════════════════════════════
select is(
  pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA, 6))
  || E'\n' || pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA, 5, 'adjust'))
  || E'\n' || pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA, 5, 'add', 'Other words'))
  || E'\n' || pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA, 5, 'add', 'Count', 'a note'))
  || E'\n' || pg_temp.keep('authenticated', :stf, pg_temp.once(:op1, :iA2, 5)),
  E'ERR P0001:idempotency_conflict:idempotency_conflict\nERR P0001:idempotency_conflict:idempotency_conflict\nERR P0001:idempotency_conflict:idempotency_conflict\nERR P0001:idempotency_conflict:idempotency_conflict\nERR P0001:idempotency_conflict:idempotency_conflict',
  'C1: the same id with another quantity, type, reason, notes or item is refused P0001 idempotency_conflict (the message and hint only)');
select is(
  pg_temp.detail('authenticated', :stf, pg_temp.once(:op1, :iA, 6)),
  '<no detail>',
  'C2: the conflict carries no detail (it names no order, item, quantity or time)');
select is(
  trim_scale(pg_temp.onhand(:iA) - :q0::numeric)::text || '|' || (pg_temp.moves(:iA) - :m0::bigint)::text || '|' || trim_scale(pg_temp.onhand(:iA2))::text,
  '5|1|100',
  'C3: the refused conflicts changed no stock and added no movement (the other item is untouched)');

-- ══ I. Isolation ═══════════════════════════════════════════════════════════
-- another member of the same organization, the same id: their own record.
select pg_temp.keep('authenticated', :stf2, pg_temp.once(:op1, :iA, 5)) as "i1" \gset
select is(
  (:'i1'::jsonb ->> 'replay') || '|' || pg_temp.ops(:orgA)::text || '|' || trim_scale(pg_temp.onhand(:iA) - :q0::numeric)::text,
  'false|2|10',
  'I1: another member of the organization sending the same id writes their own record (not a replay, not a conflict): two records, +10');
select is(
  pg_temp.keep('authenticated', :mgr, pg_temp.status(:orgA, :op1)) || ' / ' || pg_temp.keep('authenticated', :stf, pg_temp.status(:orgA, :op1))::jsonb::text,
  '{"outcome": "none"} / ' || (select jsonb_build_object('outcome', 'applied', 'applied_at', applied_at)::text from public.stock_operations where user_id = :stf::uuid),
  'I2: a member who never sent the id reads none (the same words as for an id never used); the sender reads applied with the time');

select pg_temp.keep('authenticated', :stfB, pg_temp.once(:op1, :iB, 3)) as "i3" \gset
select is(
  (:'i3'::jsonb ->> 'replay') || '|' || pg_temp.ops(:orgB)::text || '|' || pg_temp.keep('authenticated', :stfB, pg_temp.status(:orgA, :op1))
  || '|' || pg_temp.keep('authenticated', :stf, pg_temp.status(:orgB, :op1)),
  'false|1|{"outcome": "none"}|{"outcome": "none"}',
  'I3: a member of another organization sending the same id writes their own record, and neither reads the other organization''s id');
select is(
  pg_temp.keep('authenticated', :stfB, pg_temp.once(:op1, :iA, 1)),
  'ERR P0002:-:item_not_found',
  'I4: a member of another organization cannot adjust an item of this one (not found, the same answer as a missing item)');

-- a member removed from the organization after the first send.
select pg_temp.keep('authenticated', :rem, pg_temp.once('06301111-0000-4000-8000-0000000000a5', :iA, 1)) as "i5" \gset
delete from public.organization_members where organization_id = :orgA and user_id = :rem;
select is(
  (:'i5'::jsonb ->> 'replay') || '|' || pg_temp.keep('authenticated', :rem, pg_temp.status(:orgA, '06301111-0000-4000-8000-0000000000a5'))
  || '|' || pg_temp.keep('authenticated', :rem, pg_temp.once('06301111-0000-4000-8000-0000000000a5', :iA, 1))
  || '|' || (select count(*) from public.stock_operations where user_id = :rem::uuid),
  'false|{"outcome": "none"}|ERR P0002:-:item_not_found|1',
  'I5: a member removed from the organization gets none and no item (the record stays, unread by them: row security)');

-- a member whose role fell below staff after the first send.
select pg_temp.keep('authenticated', :stf2, pg_temp.once('06301111-0000-4000-8000-0000000000a6', :iA, 1)) as "i6" \gset
update public.organization_members set role = 'viewer' where organization_id = :orgA and user_id = :stf2;
select is(
  (:'i6'::jsonb ->> 'replay')
  || '|' || (pg_temp.keep('authenticated', :stf2, pg_temp.status(:orgA, '06301111-0000-4000-8000-0000000000a6'))::jsonb ->> 'outcome')
  || '|' || (pg_temp.keep('authenticated', :stf2, pg_temp.once('06301111-0000-4000-8000-0000000000a6', :iA, 1))::jsonb ->> 'replay')
  || '|' || pg_temp.keep('authenticated', :stf2, pg_temp.once('06301111-0000-4000-8000-0000000000a7', :iA, 1)),
  'false|applied|true|ERR 42501:permission:forbidden',
  'I6: a member whose role fell below staff still learns the earlier send applied (status and replay, no permission gate in front of them) and is refused a new id (42501 forbidden)');

-- ══ R. Refusals leave no record ════════════════════════════════════════════
select pg_temp.ops(:orgA) as "o0" \gset
select pg_temp.onhand(:iA2) as "r0" \gset
select is(
  pg_temp.keep('authenticated', :stf, pg_temp.once('06301111-0000-4000-8000-0000000000b1', :iA2, -1000, 'remove'))
  || ' / ' || (pg_temp.ops(:orgA) - :o0::bigint)::text,
  'ERR P0001:-:insufficient_stock / 0',
  'R1: not enough stock is refused (P0001 insufficient_stock) and leaves no record');
select is(
  (pg_temp.keep('authenticated', :stf, pg_temp.once('06301111-0000-4000-8000-0000000000b1', :iA2, -1, 'remove'))::jsonb ->> 'replay')
  || '|' || trim_scale(pg_temp.onhand(:iA2) - :r0::numeric)::text || '|' || (pg_temp.ops(:orgA) - :o0::bigint)::text,
  'false|-1|1',
  'R2: the id of a refused call is still usable: the same id with a valid request applies');
select is(
  pg_temp.keep('authenticated', :vwr, pg_temp.once('06301111-0000-4000-8000-0000000000b2', :iA2, 1))
  || ' / ' || pg_temp.keep('authenticated', :nobody, pg_temp.once('06301111-0000-4000-8000-0000000000b2', :iA2, 1))
  || ' / ' || (pg_temp.ops(:orgA) - :o0::bigint - 1)::text,
  'ERR 42501:permission:forbidden / ERR P0002:-:item_not_found / 0',
  'R3: a viewer is refused (42501 forbidden), a signed-in person in no organization finds no item, neither leaves a record');
select is(
  pg_temp.keep('authenticated', null, pg_temp.once('06301111-0000-4000-8000-0000000000b3', :iA2, 1))
  || ' / ' || pg_temp.keep('authenticated', :stf, format($q$select public.adjust_stock_once(null, %L::uuid, 1, 'add')::text$q$, :iA2))
  || ' / ' || pg_temp.keep('authenticated', :stf, format($q$select public.adjust_stock_once(%L::uuid, null, 1, 'add')::text$q$, '06301111-0000-4000-8000-0000000000b3'))
  || ' / ' || pg_temp.keep('authenticated', :stf, format($q$select public.adjust_stock_once(%L::uuid, %L::uuid, null, 'add')::text$q$, '06301111-0000-4000-8000-0000000000b3', :iA2)),
  'ERR 42501:unauthenticated:unauthenticated / ERR 22023:invalid_request:invalid_request / ERR 22023:invalid_request:invalid_request / ERR 22023:invalid_request:invalid_request',
  'R4: signed out is 42501 unauthenticated; a missing id, item or quantity is 22023 invalid_request');
select is(
  pg_temp.attempt('anon', null, pg_temp.once('06301111-0000-4000-8000-0000000000b4', :iA2, 1))
  || ' / ' || pg_temp.attempt('anon', null, pg_temp.status(:orgA, :op1))
  || ' / ' || pg_temp.attempt('service_role', null, pg_temp.once('06301111-0000-4000-8000-0000000000b4', :iA2, 1)),
  '42501:-:permission denied for function adjust_stock_once / 42501:-:permission denied for function stock_operation_status / 42501:-:permission denied for function adjust_stock_once',
  'R5: anon (both functions) and service_role (the once-function) hold no EXECUTE');
select is(
  pg_temp.keep('authenticated', :stf, pg_temp.once('06301111-0000-4000-8000-0000000000b5', :iA2, 1, 'add', 'Count', null, '06300000-0000-0000-0000-0000000000ee')),
  'ERR 42501:-:location_org_mismatch',
  'R6: a location of nobody''s is refused by adjust_stock as it always was (nothing of the id is kept)');

-- ══ D. The table ═══════════════════════════════════════════════════════════
select is(
  pg_temp.attempt('authenticated', :stf, format($q$insert into public.stock_operations (organization_id, user_id, operation_type, operation_id, request_hash, item_id) values (%L, %L, 'quick_adjust', gen_random_uuid(), 'v1:' || md5('x'), %L)$q$, :orgA, :stf, :iA))
  || E'\n' || pg_temp.attempt('authenticated', :stf, format($q$insert into public.stock_operations (organization_id, user_id, operation_type, operation_id, request_hash, item_id) values (%L, %L, 'quick_adjust', gen_random_uuid(), 'v1:' || md5('x'), %L)$q$, :orgA, :stf, :iA), $$select set_config('stockpilot.stock_operation', 'on', true)$$)
  || E'\n' || pg_temp.attempt('authenticated', :stf, format($q$insert into public.stock_operations (organization_id, user_id, operation_type, operation_id, request_hash, item_id) values (%L, %L, 'quick_adjust', gen_random_uuid(), 'v1:' || md5('x'), %L)$q$, :orgA, :stf, :iA), $$select set_config('stockpilot.stock_operation', (pg_current_xact_id()::text::bigint + 1)::text, true)$$)
  || E'\n' || pg_temp.attempt('authenticated', :stf, format($q$insert into public.stock_operations (organization_id, user_id, operation_type, operation_id, request_hash, item_id) values (%L, %L, 'quick_adjust', gen_random_uuid(), 'v1:' || md5('x'), %L)$q$, :orgA, :mgr, :iA), $$select set_config('stockpilot.stock_operation', pg_current_xact_id()::text, true)$$)
  || E'\n' || pg_temp.attempt('authenticated', :stf, format($q$insert into public.stock_operations (organization_id, user_id, operation_type, operation_id, request_hash, item_id) values (%L, %L, 'quick_adjust', gen_random_uuid(), 'v1:' || md5('x'), %L)$q$, :orgA, :stf, :iA), $$select set_config('stockpilot.stock_operation', pg_current_xact_id()::text, true)$$),
  E'42501:-:new row violates row-level security policy for table "stock_operations"\n'
  || E'42501:-:new row violates row-level security policy for table "stock_operations"\n'
  || E'42501:-:new row violates row-level security policy for table "stock_operations"\n'
  || E'42501:-:new row violates row-level security policy for table "stock_operations"\n'
  'ok:1',
  'D1: a direct insert is refused without the flag, with ''on'', with another transaction''s id, and for another member even with the flag; it is accepted only for oneself with this transaction''s id (what adjust_stock_once does inline)');
select is(
  pg_temp.attempt('authenticated', :stf, 'update public.stock_operations set request_hash = request_hash')
  || ' / ' || pg_temp.attempt('authenticated', :stf, 'delete from public.stock_operations')
  || ' / ' || pg_temp.attempt('authenticated', :stf, 'truncate public.stock_operations')
  || ' / ' || pg_temp.attempt('service_role', null, 'insert into public.stock_operations (organization_id, user_id, operation_type, operation_id, request_hash, item_id) select organization_id, user_id, operation_type, gen_random_uuid(), request_hash, item_id from public.stock_operations limit 1')
  || ' / ' || pg_temp.attempt('service_role', null, 'update public.stock_operations set request_hash = request_hash')
  || ' / ' || pg_temp.attempt('service_role', null, 'delete from public.stock_operations')
  || ' / ' || pg_temp.attempt('anon', null, 'select count(*) from public.stock_operations'),
  '42501:-:permission denied for table stock_operations / 42501:-:permission denied for table stock_operations / 42501:-:permission denied for table stock_operations / '
  '42501:-:permission denied for table stock_operations / 42501:-:permission denied for table stock_operations / 42501:-:permission denied for table stock_operations / '
  '42501:-:permission denied for table stock_operations',
  'D2: update, delete and truncate by an API role, every write by service_role, and anon''s read are refused by the grant');
select is(
  pg_temp.attempt('service_role', null, 'select count(*) from public.stock_operations', null, 'select 1') like 'ok:1%',
  true,
  'D3: service_role can read the table (support), nothing else');
select is(
  (select count(*) from public.stock_operations where user_id = :stf::uuid)::text
  || ' / ' || pg_temp.keep('authenticated', :stf, 'select count(*)::text from public.stock_operations')
  || ' / ' || pg_temp.keep('authenticated', :mgr, 'select count(*)::text from public.stock_operations')
  || ' / ' || pg_temp.keep('authenticated', :own, 'select count(*)::text from public.stock_operations')
  || ' / ' || pg_temp.keep('authenticated', :stfB, 'select count(*)::text from public.stock_operations'),
  '2 / 2 / 0 / 0 / 1',
  'D4: a member reads only their own rows: the sender sees their two, the manager and the owner of the same organization see none, a member of the other organization sees their one');

-- ══ S. Status ══════════════════════════════════════════════════════════════
select is(
  pg_temp.keys(pg_temp.keep('authenticated', :stf, pg_temp.status(:orgA, :op1)))
  || ' / ' || pg_temp.keys(pg_temp.keep('authenticated', :stf, pg_temp.status(:orgA, '06301111-0000-4000-8000-0000000000ff')))
  || ' / ' || pg_temp.keep('authenticated', :stf, format($q$select public.stock_operation_status(%L::uuid, 'other', %L::uuid)::text$q$, :orgA, :op1))
  || ' / ' || pg_temp.keep('authenticated', null, pg_temp.status(:orgA, :op1))
  || ' / ' || pg_temp.keep('authenticated', :stf, format($q$select public.stock_operation_status(null, 'quick_adjust', null)::text$q$)),
  'applied_at,outcome / outcome / {"outcome": "none"} / ERR 42501:unauthenticated:unauthenticated / {"outcome": "none"}',
  'S1: the status answers exactly {outcome, applied_at} or {outcome: none}; another type, null arguments and a foreign organization read none; signed out is 42501');

-- ══ U. The retention ═══════════════════════════════════════════════════════
select is(
  pg_temp.attempt('authenticated', :mgr, 'select public.purge_stock_operations()')
  || E'\n' || pg_temp.attempt('anon', null, 'select public.purge_stock_operations()')
  || E'\n' || pg_temp.attempt('service_role', null, 'select public._stock_operation_floors()'),
  E'42501:-:permission denied for function purge_stock_operations\n42501:-:permission denied for function purge_stock_operations\n42501:-:permission denied for function _stock_operation_floors',
  'U1: authenticated and anon are refused by the grant, and the private helper is closed even to service_role');
select is(
  pg_temp.attempt('authenticated', :mgr, 'select public.purge_stock_operations()', 'grant execute on function public.purge_stock_operations() to authenticated')
  || E'\n' || pg_temp.attempt('anon', null, 'select public.purge_stock_operations()', 'grant execute on function public.purge_stock_operations() to anon'),
  E'42501:stock_operations_not_allowed:stock_operations_not_allowed\n42501:stock_operations_not_allowed:stock_operations_not_allowed',
  'U2: with the grant put back by mistake the function still refuses authenticated and anon (42501): the second lock');
select is(
  pg_temp.attempt('service_role', null, 'select public.purge_stock_operations()') || ' ' || pg_temp.attempt('postgres', null, 'select public.purge_stock_operations()'),
  'ok:1 ok:1',
  'U3: service_role (the scheduled call) and the owner can run it (nobody holds DELETE: the definer deletes)');

delete from public.stock_operations;
insert into public.stock_operations (organization_id, user_id, operation_type, operation_id, request_hash, item_id, applied_at) values
  (:orgA, :stf, 'quick_adjust', '06302222-0000-4000-8000-000000000001', 'v1:' || md5('a'), :iA, now() - interval '399 days 23 hours'),
  (:orgA, :stf, 'quick_adjust', '06302222-0000-4000-8000-000000000002', 'v1:' || md5('b'), :iA, now() - interval '400 days 1 hour'),
  (:orgB, :stfB, 'quick_adjust', '06302222-0000-4000-8000-000000000003', 'v1:' || md5('c'), :iB, now() - interval '401 days'),
  (:orgB, :stfB, 'quick_adjust', '06302222-0000-4000-8000-000000000004', 'v1:' || md5('d'), :iB, now() - interval '1 day');
select pg_temp.purge() as "u4" \gset
select is(
  :'u4'::text || '|' || (select string_agg(right(operation_id::text, 1), ',' order by operation_id) from public.stock_operations),
  '{"by_type": {"quick_adjust": 2}, "deleted": 2}|1,4',
  'U4: one hour inside the 400-day floor stays, past it goes (any organization), counted by type');
select is(pg_temp.purge(), '{"by_type": {}, "deleted": 0}', 'U5: a call with nothing to remove answers deleted 0 and an empty by_type');

delete from public.stock_operations;
insert into public.stock_operations (organization_id, user_id, operation_type, operation_id, request_hash, item_id, applied_at)
select :orgA, :stf, 'quick_adjust', gen_random_uuid(), 'v1:' || md5(i::text), :iA, now() - interval '500 days' - i * interval '1 minute'
  from generate_series(1, 5012) i;
select pg_temp.purge() as "u6a" \gset
select count(*) as "u6left" from public.stock_operations \gset
select pg_temp.purge() as "u6b" \gset
select is(
  :'u6a'::text || '|' || :'u6left' || '|' || :'u6b'::text || '|' || pg_temp.purge(),
  '{"by_type": {"quick_adjust": 5000}, "deleted": 5000}|12|{"by_type": {"quick_adjust": 12}, "deleted": 12}|{"by_type": {}, "deleted": 0}',
  'U6: 5,012 rows past the floor: a call removes 5,000, the next the last 12, the one after nothing');

-- once the record is gone the id is a first request again.
select pg_temp.onhand(:iA) as "q6" \gset
select pg_temp.keep('authenticated', :stf, pg_temp.once('06302222-0000-4000-8000-0000000000aa', :iA, 2)) as "u7a" \gset
delete from public.stock_operations where operation_id = '06302222-0000-4000-8000-0000000000aa';
select pg_temp.keep('authenticated', :stf, pg_temp.once('06302222-0000-4000-8000-0000000000aa', :iA, 2)) as "u7b" \gset
select is(
  (:'u7a'::jsonb ->> 'replay') || '|' || (:'u7b'::jsonb ->> 'replay') || '|' || trim_scale(pg_temp.onhand(:iA) - :q6::numeric)::text,
  'false|false|4',
  'U7: after the record is purged the same id is a first request again (the documented end of the memory: why the floor is 400 days)');

-- ══ F. The migration''s preflight and post-check, replayed ═════════════════
select is(
  pg_temp.mig_count('0630', '$pre630$')::text || '/' || pg_temp.mig_count('0630', '$lock630$')::text || '/' || pg_temp.mig_count('0630', '$post630$')::text,
  '1/1/1',
  'F0: the CLI recorded the preflight, the lock prelude and the post-check exactly once each (this file runs that text)');
select is(
  pg_temp.try_block('$pre630$', null),
  '55000:f11_4_preflight:f11_4_preflight: public.stock_operations already exists; public.adjust_stock_once already exists; public.stock_operation_status already exists; public._stock_operation_floors() already exists; public.purge_stock_operations() already exists;',
  'F1: run again after 0630, the preflight stops (55000, f11_4_preflight): everything exists');
select is(
  pg_temp.try_block('$pre630$', pg_temp.pre_state()) || ' / ' || pg_temp.try_block('$lock630$', null),
  'ok / ok',
  'F2: on the state before 0630 the preflight passes, and the lock prelude runs');
select is(
  pg_temp.try_block('$pre630$', pg_temp.pre_state() || $x$; create or replace function public.adjust_stock(p_item_id uuid, p_quantity_change numeric, p_movement_type text, p_location_id uuid DEFAULT NULL::uuid, p_reason text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_mode text DEFAULT 'placed'::text) returns inventory_items language plpgsql set search_path to 'public' as $f$ begin return null; end $f$$x$)
  || ' / ' || pg_temp.try_block('$pre630$', pg_temp.pre_state() || $x$; alter function public.adjust_stock(uuid, numeric, text, uuid, text, text, text) security definer$x$)
  || ' / ' || pg_temp.try_block('$pre630$', pg_temp.pre_state() || $x$; alter function public.adjust_stock(uuid, numeric, text, uuid, text, text, text) set search_path to 'public', 'pg_temp'$x$),
  '55000:f11_4_preflight:f11_4_preflight: public.adjust_stock drifted (false:search_path=public:postgres:inventory_items:' || md5($b$ begin return null; end $b$) || '); / '
  '55000:f11_4_preflight:f11_4_preflight: public.adjust_stock drifted (true:search_path=public:postgres:inventory_items:329b71a0add8df3e1a13bdd609e7e652); / '
  '55000:f11_4_preflight:f11_4_preflight: public.adjust_stock drifted (false:search_path=public, pg_temp:postgres:inventory_items:329b71a0add8df3e1a13bdd609e7e652);',
  'F3: a restated adjust_stock (another body, SECURITY DEFINER, another search_path) is refused by the preflight: a later change fails loudly');
select is(
  pg_temp.try_block('$post630$', null)
  || ' / ' || pg_temp.try_block('$post630$', $x$grant update on public.stock_operations to authenticated$x$)
  || ' / ' || pg_temp.try_block('$post630$', $x$grant delete on public.stock_operations to service_role$x$)
  || ' / ' || pg_temp.try_block('$post630$', $x$grant select on public.stock_operations to anon$x$)
  || ' / ' || pg_temp.try_block('$post630$', $x$alter table public.stock_operations disable row level security$x$)
  || ' / ' || pg_temp.try_block('$post630$', $x$drop policy stock_operations_select on public.stock_operations$x$)
  || ' / ' || pg_temp.try_block('$post630$', $x$revoke execute on function public.purge_stock_operations() from service_role$x$)
  || ' / ' || pg_temp.try_block('$post630$', $x$grant execute on function public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text) to anon$x$)
  || ' / ' || pg_temp.try_block('$post630$', $x$alter function public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text) security definer$x$)
  || ' / ' || pg_temp.try_block('$post630$', $x$create or replace function public._stock_operation_floors() returns jsonb language sql immutable set search_path = '' as $f$ select '{"batch": 5000, "days": {"quick_adjust": 30}}'::jsonb $f$$x$)
  || ' / ' || pg_temp.try_block('$post630$', $x$create trigger zz_probe before insert on public.stock_operations for each row execute function public.tg_set_updated_at()$x$),
  'ok / '
  '55000:f11_4_postcheck:f11_4_postcheck: stock_operations grants of authenticated are INSERT,SELECT,UPDATE; / '
  '55000:f11_4_postcheck:f11_4_postcheck: stock_operations grants of service_role are DELETE,SELECT; / '
  '55000:f11_4_postcheck:f11_4_postcheck: stock_operations grants of anon are SELECT; / '
  '55000:f11_4_postcheck:f11_4_postcheck: stock_operations is not as described (kind r, owner postgres, row security false, forced false); / '
  '55000:f11_4_postcheck:f11_4_postcheck: stock_operations policies differ (stock_operations_insert:a:true:authenticated); / '
  '55000:f11_4_postcheck:f11_4_postcheck: public.purge_stock_operations() is not as described (definer true, config search_path="";lock_timeout=2s, acl {postgres=X/postgres}, volatility v, owner postgres, comment true, anon false); / '
  '55000:f11_4_postcheck:f11_4_postcheck: public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text) is not as described (definer false, config search_path=public, pg_temp;lock_timeout=5s, acl {postgres=X/postgres,authenticated=X/postgres,anon=X/postgres}, volatility v, owner postgres, comment true, anon true); / '
  '55000:f11_4_postcheck:f11_4_postcheck: public.adjust_stock_once(uuid, uuid, numeric, text, uuid, text, text, text) is not as described (definer true, config search_path=public, pg_temp;lock_timeout=5s, acl {postgres=X/postgres,authenticated=X/postgres}, volatility v, owner postgres, comment true, anon false); / '
  '55000:f11_4_postcheck:f11_4_postcheck: the floors are not the ones written; / '
  '55000:f11_4_postcheck:f11_4_postcheck: stock_operations has a trigger;',
  'F4: the post-check passes on the finished state and refuses: an UPDATE grant, a DELETE grant to service_role, an anon grant, row security off, a missing policy, the purge''s grant gone, an anon EXECUTE, a definer once-function, other floors, a trigger');

-- ══ Z. Frozen ══════════════════════════════════════════════════════════════
select is(
  (select md5(prosrc) from pg_proc where oid = 'public.adjust_stock(uuid, numeric, text, uuid, text, text, text)'::regprocedure)
  || '|' || (select md5(prosrc) from pg_proc where oid = 'ledger.adjust_stock(uuid, numeric, text, uuid, text, text, text)'::regprocedure),
  '329b71a0add8df3e1a13bdd609e7e652|e78aa783a243eebbda087eb2cbbb9647',
  'Z1: public.adjust_stock and ledger.adjust_stock are as 0395 and 0373 left them (this migration calls them, never restates them)');
select is(
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'adjust_stock'),
  1::bigint,
  'Z2: public.adjust_stock has no overload (a second signature would make the installed phone''s named call ambiguous)');
select is(
  (select string_agg(p.oid::regprocedure::text, ',' order by p.oid::regprocedure::text)
     from pg_proc p
    where p.prosrc like '%stockpilot.stock_operation%' and p.pronamespace = 'public'::regnamespace),
  'adjust_stock_once(uuid,uuid,numeric,text,uuid,text,text,text)',
  'Z3: exactly one function raises the carrier flag stockpilot.stock_operation, inline around its one insert');
select is(
  (select count(*) from pg_proc p where p.proname in ('adjust_stock_once', 'stock_operation_status', 'purge_stock_operations')
     and (p.prosrc ~* '40001|40P01|serialization_failure|deadlock_detected')),
  0::bigint,
  'Z4: no new function raises 40001 or 40P01 (PostgREST retries those forever)');

select * from finish();
rollback;
