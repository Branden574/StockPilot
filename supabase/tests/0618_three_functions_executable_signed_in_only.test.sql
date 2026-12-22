-- supabase/tests/0618_three_functions_executable_signed_in_only.test.sql
-- Proves migration 0618: three helper functions are executable by signed-in
-- roles only.
--
-- get_dashboard_summary(uuid), default_bin_for(uuid, text) and
-- format_cycle_count_number(bigint) lose EXECUTE for PUBLIC and anon;
-- authenticated and service_role keep it; the owner is untouched. The
-- constants function the permission-table guard trigger calls as the writing
-- role is not touched: its grants are pinned as they were.
--
-- PART G  Grants and function shape, from the catalog.
-- PART F  A signed-out call to each of the three is refused (42501).
-- PART K  Kept working: the summary, the default bin and the reference as a
--         signed-in member and as service_role; the assignment notification
--         end to end; the fourth function and the guard trigger as before.
-- PART P  The migration's own preflight, replayed from the statements the CLI
--         recorded: refuses a second run, passes on the state before 0618,
--         names each planted drift.
-- PART A  The post-check, replayed the same way; the lock footprint.
-- PART Z  Every undone attempt changed nothing.
--
-- Namespace 06180000. Run via `supabase test db` after `supabase db reset`.

begin;
select plan(36);

\set orgA '\'06180000-0000-4000-8000-00000000000a\''
\set u_mgr '\'06180000-0000-4000-8000-0000000000a1\''
\set u_out '\'06180000-0000-4000-8000-0000000000a2\''
\set whA '\'06180000-0000-4000-8000-0000000000c1\''
\set binA '\'06180000-0000-4000-8000-0000000000d1\''
\set cc1 '\'06180000-0000-4000-8000-0000000000e1\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:u_mgr, 'mgr-0618@test.local', '{}'::jsonb),
  (:u_out, 'out-0618@test.local', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values (:orgA, 'Grants 0618 A', 'grants-0618-a')
  on conflict (id) do nothing;
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_mgr, 'manager', now())
  on conflict do nothing;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'Grants One', 'G1-0618', 'active')
  on conflict (id) do nothing;
insert into public.bins (id, organization_id, warehouse_id, code, name, bin_type, is_default)
  values (:binA, :orgA, :whA, 'G1-0618-BIN', 'Grants Bin', 'storage', true);
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, unit_cost, reorder_point, status, item_type)
values
  ('06180000-0000-4000-8000-0000000000f1', :orgA, :whA, 'G0618-1', 'Item one', 0, 5, 0, 'active', 'product');

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<first value>'
-- or 'ERR:<sqlstate>'.
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_val text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v_val;
    raise exception using errcode = 'XX618', message = 'undo:' || coalesce(v_val, '<null>');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX618' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state;
end $$;

-- The statements the CLI recorded for a migration version that contain p_tag.
create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_version text, p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0618', p_tag);
    raise exception using errcode = 'XX618', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX618' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|lost|already)', 'g') m), v_msg);
end $$;

-- The strong table locks this backend holds after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_sql;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XX618', message = 'undo';
  exception when sqlstate 'XX618' then
    null;
  end;
  return v;
end $$;

-- The EXECUTE holders of a function, as text.
create function pg_temp.holders(p_sig text) returns text language sql stable as $$
  select string_agg(distinct case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end,
                    ',' order by case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end)
    from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where p.oid = to_regprocedure(p_sig) and a.privilege_type = 'EXECUTE'
$$;

-- The state before 0618, rebuilt in an undone subtransaction.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
grant execute on function public.get_dashboard_summary(uuid) to public, anon, authenticated, service_role;
grant execute on function public.default_bin_for(uuid, text) to public, anon, authenticated, service_role;
grant execute on function public.format_cycle_count_number(bigint) to public, anon, authenticated, service_role
$p$
$f$;

create temp table _pm_before as
  select pg_temp.holders('public._platform_managed_permissions()') as holders;
grant select on _pm_before to public;

-- ═══ PART G: grants and shape, from the catalog ═════════════════════════════
select is(pg_temp.holders('public.get_dashboard_summary(uuid)'), 'authenticated,postgres,service_role',
  'G1: get_dashboard_summary is executable by the owner, authenticated and service_role only');
select is(pg_temp.holders('public.default_bin_for(uuid,text)'), 'authenticated,postgres,service_role',
  'G2: default_bin_for is executable by the owner, authenticated and service_role only');
select is(pg_temp.holders('public.format_cycle_count_number(bigint)'), 'authenticated,postgres,service_role',
  'G3: format_cycle_count_number is executable by the owner, authenticated and service_role only');
select is(
  (select string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'execute')::text, ',' order by p.proname)
     from pg_proc p
    where p.oid in ('public.get_dashboard_summary(uuid)'::regprocedure, 'public.default_bin_for(uuid,text)'::regprocedure,
                    'public.format_cycle_count_number(bigint)'::regprocedure)),
  'default_bin_for:false,format_cycle_count_number:false,get_dashboard_summary:false',
  'G4: anon cannot execute any of the three');
select is(
  (select string_agg(p.proname || ':' || md5(p.prosrc) || ':' || p.prosecdef::text || ':' || coalesce(p.proconfig::text, '') || ':' || pg_get_userbyid(p.proowner), '|' order by p.proname)
     from pg_proc p
    where p.oid in ('public.get_dashboard_summary(uuid)'::regprocedure, 'public.default_bin_for(uuid,text)'::regprocedure,
                    'public.format_cycle_count_number(bigint)'::regprocedure)),
  'default_bin_for:8d1654cf6c6739a6c6e156c15772da72:false:{search_path=public}:postgres|'
  || 'format_cycle_count_number:fe9a89dbbca4e2e73175e322303bff64:false:{search_path=public}:postgres|'
  || 'get_dashboard_summary:8e948f3252f088bc9847c0d022e8f359:false:{search_path=public}:postgres',
  'G5: the bodies, security mode (invoker), search_path and owner are exactly the ones before 0618');
select is(pg_temp.holders('public._platform_managed_permissions()'), 'anon,authenticated,postgres,service_role',
  'G6: the constants function keeps its grants (owner, anon, authenticated, service_role; not PUBLIC)');
select is((select holders from _pm_before), pg_temp.holders('public._platform_managed_permissions()'),
  'G7: its grants are the same after the file as before it (read at the start of this test)');
select is(
  (select count(*) from supabase_migrations.schema_migrations m, unnest(m.statements) st
    where m.version = '0618' and st ilike '%_platform_managed_permissions%'),
  0::bigint,
  'G8: no statement the file recorded names the constants function');

-- ═══ PART F: a signed-out call is refused ═══════════════════════════════════
select is(
  pg_temp.att('anon', null, format('select count(*)::text from public.get_dashboard_summary(%L)', :orgA)),
  'ERR:42501', 'F1: anon calling get_dashboard_summary is refused (42501)');
select is(
  pg_temp.att('anon', null, format('select public.default_bin_for(%L, ''storage'')::text', :whA)),
  'ERR:42501', 'F2: anon calling default_bin_for is refused (42501)');
select is(
  pg_temp.att('anon', null, 'select public.format_cycle_count_number(7)'),
  'ERR:42501', 'F3: anon calling format_cycle_count_number is refused (42501)');

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :u_mgr::uuid, format('select item_count || ''/'' || out_of_stock_count from public.get_dashboard_summary(%L)', :orgA)),
  'ok:1/1', 'K1: a member reads the summary of their organization (1 item, 1 out of stock)');
select is(
  pg_temp.att('authenticated', :u_out::uuid, format('select item_count::text from public.get_dashboard_summary(%L)', :orgA)),
  'ok:0', 'K2: a signed-in non-member still gets the empty summary (the table rules decide, as before)');
select is(
  pg_temp.att('service_role', null, format('select item_count::text from public.get_dashboard_summary(%L)', :orgA)),
  'ok:1', 'K3: service_role reads the summary');
select is(
  pg_temp.att('authenticated', :u_mgr::uuid, format('select public.default_bin_for(%L, ''storage'')::text', :whA)),
  'ok:06180000-0000-4000-8000-0000000000d1', 'K4: a member gets the warehouse default bin');
select is(
  pg_temp.att('service_role', null, format('select public.default_bin_for(%L, ''storage'')::text', :whA)),
  'ok:06180000-0000-4000-8000-0000000000d1', 'K5: service_role gets the warehouse default bin');
select is(
  pg_temp.att('authenticated', :u_mgr::uuid, 'select public.format_cycle_count_number(42)'),
  'ok:CC-000042', 'K6: a member formats a count reference');
select is(
  pg_temp.att('service_role', null, 'select public.format_cycle_count_number(1000000)'),
  'ok:CC-1000000', 'K7: service_role formats a seven-digit reference whole');

-- The real flow: a manager assigns a cycle count; the definer trigger function
-- builds the notification title with the reference.
insert into public.cycle_counts (id, organization_id, warehouse_id, status, count_number)
  values (:cc1, :orgA, :whA, 'in_progress', 1);
set local "request.jwt.claim.sub" to '06180000-0000-4000-8000-0000000000a1';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
update public.cycle_counts set assigned_to = '06180000-0000-4000-8000-0000000000a1', notes = 'Aisle 4' where id = :cc1;
reset role;
select is(
  (select title from public.notifications where metadata->>'cycle_count_id' = '06180000-0000-4000-8000-0000000000e1'
    order by created_at desc limit 1),
  'Cycle count assigned to you: CC-000001 · Aisle 4',
  'K8: a manager assigning a count, as a signed-in member, still produces the notification naming the reference');

select is(
  pg_temp.att('anon', null,
    $$insert into public.role_default_permissions (role, permission) values ('staff', 'orders:manage_catalog_visibility') returning 'x'$$),
  'ERR:42501',
  'K9: a signed-out write of a platform-managed key into a permission table is still refused (the guard still runs the constants function)');
select is(
  pg_temp.att('anon', null, 'select (public._platform_managed_permissions())[1]'),
  'ok:orders:manage_catalog_visibility',
  'K10: anon still executes the constants function (untouched by this file)');

-- ═══ PART P: the migration's preflight, replayed ════════════════════════════
select is(
  pg_temp.mig_count('0618', '$pre618$')::text || '/' || pg_temp.mig_count('0618', '$post618$')::text,
  '1/1',
  'P0: the CLI recorded 0618''s preflight and post-check exactly once each (this file runs that text)');
select is(
  pg_temp.try_block('$pre618$', null),
  '55000:s145_preflight:refused: already',
  'P1: run again after 0618, the preflight stops before changing anything (55000)');
select is(
  pg_temp.try_block('$pre618$', pg_temp.pre_state()),
  'ok',
  'P2: on the state before 0618 (EXECUTE back for PUBLIC and anon) the preflight passes');
select is(
  pg_temp.try_block('$pre618$', pg_temp.pre_state() || $x$;
create or replace function public.format_cycle_count_number(p_number bigint) returns text language sql immutable strict set search_path = public as $f$ select 'x'::text $f$$x$),
  '55000:s145_preflight:public.format_cycle_count_number(bigint) drifted',
  'P3: a changed body is refused (md5 pin)');
select is(
  pg_temp.try_block('$pre618$', pg_temp.pre_state() || $x$;alter function public.get_dashboard_summary(uuid) security definer$x$)
  || ' / ' || pg_temp.try_block('$pre618$', pg_temp.pre_state() || $x$;alter function public.default_bin_for(uuid, text) set search_path = public, pg_temp$x$),
  '55000:s145_preflight:public.get_dashboard_summary(uuid) drifted / 55000:s145_preflight:public.default_bin_for(uuid,text) drifted',
  'P4: a changed security mode or search_path is refused');
select is(
  pg_temp.try_block('$pre618$', pg_temp.pre_state() || $x$;drop function public.default_bin_for(uuid, text)$x$)
  || ' / ' || pg_temp.try_block('$pre618$', pg_temp.pre_state() || $x$;alter function public.get_dashboard_summary(uuid) rename to get_dashboard_summary_x$x$),
  '55000:s145_preflight:public.default_bin_for(uuid,text) missing / 55000:s145_preflight:public.get_dashboard_summary(uuid) missing',
  'P5: a missing function (or a changed identity) is refused');
select is(
  pg_temp.try_block('$pre618$', pg_temp.pre_state() || $x$;grant execute on function public.format_cycle_count_number(bigint) to supabase_auth_admin$x$),
  '55000:s145_preflight:grantees drifted',
  'P6: a grantee the file does not know is refused');
select is(
  pg_temp.try_block('$pre618$', pg_temp.pre_state() || $x$;revoke execute on function public.default_bin_for(uuid, text) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre618$', pg_temp.pre_state() || $x$;revoke execute on function public.get_dashboard_summary(uuid) from public, service_role$x$),
  '55000:s145_preflight:service_role lost / 55000:s145_preflight:service_role lost',
  'P7: authenticated or service_role already without EXECUTE is refused');
select is(
  pg_temp.try_block('$pre618$', pg_temp.pre_state() || ';revoke execute on function public.get_dashboard_summary(uuid) from public, anon;'
    || 'revoke execute on function public.default_bin_for(uuid, text) from public, anon;'
    || 'revoke execute on function public.format_cycle_count_number(bigint) from public'),
  'ok',
  'P8: one function still open to anon is enough for the preflight to pass (a partial state can be finished)');

-- ═══ PART A: the post-check and the footprint ═══════════════════════════════
select is(
  pg_temp.try_block('$post618$', pg_temp.pre_state()),
  '55000:s145_postcheck:public.default_bin_for(uuid,text) drifted, public.format_cycle_count_number(bigint) drifted, public.get_dashboard_summary(uuid) drifted',
  'A1: the post-check refuses when PUBLIC and anon still hold EXECUTE');
select is(
  pg_temp.try_block('$post618$', 'revoke execute on function public.default_bin_for(uuid, text) from service_role'),
  '55000:s145_postcheck:public.default_bin_for(uuid,text) drifted',
  'A2: the post-check refuses when service_role lost EXECUTE');
select is(
  pg_temp.try_block('$post618$', 'revoke execute on function public.get_dashboard_summary(uuid) from authenticated'),
  '55000:s145_postcheck:public.get_dashboard_summary(uuid) drifted',
  'A3: the post-check refuses when authenticated lost EXECUTE');
select is(pg_temp.try_block('$post618$', null), 'ok', 'A4: on the state after 0618 the post-check passes');
select is(
  pg_temp.locks_after(pg_temp.pre_state() || E';\n' || pg_temp.mig('0618', 'revoke execute') || E';\n' || pg_temp.mig('0618', 'grant execute')),
  'none',
  'A5: the grants the file runs take no strong table lock (public, auth, storage, realtime)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(pg_temp.holders('public.get_dashboard_summary(uuid)') || '|' || pg_temp.holders('public.default_bin_for(uuid,text)')
          || '|' || pg_temp.holders('public.format_cycle_count_number(bigint)'),
  'authenticated,postgres,service_role|authenticated,postgres,service_role|authenticated,postgres,service_role',
  'Z1: every undone attempt left the grants as 0618 set them');

select * from finish();
rollback;
