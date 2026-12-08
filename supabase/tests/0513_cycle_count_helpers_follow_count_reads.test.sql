-- supabase/tests/0513_cycle_count_helpers_follow_count_reads.test.sql
-- pgTAP proof for migration 0513, second file: the functions that hand back
-- cycle count ids or rows answer only what the count read rule
-- (cycle_counts_select) lets the caller read.
--
-- U. rls_cc_unheaded_count_ids() names only counts the caller reads: a
--    viewer of North with no count permission gets no id; a counter and an
--    auditor (cycle_counts:read) of North get the count with no warehouse
--    that has a North line, and read it.
-- A. assign_cycle_count and force_reassign_cycle_count: a manager who holds
--    neither count permission (cycle_counts:read, stock:adjust) gets
--    P0002 cycle_count_not_found and changes nothing; a manager who holds
--    them assigns and reassigns as before and gets the row.
-- R. release_cycle_count: the release goes through as before; the row comes
--    back only to a caller who reads the count after it (a counter's own
--    release: the row; a manager who holds neither count permission, and an
--    assignee whose count is in a warehouse she does not read: no row).
-- K. The item page's Physical count card (item_verification_summaries) still
--    gives a viewer of North the count with no warehouse for her North item.
-- P. _cc_caller_reads_count (the rule the three functions ask) equals
--    cycle_counts_select for every persona on every count of the fixture;
--    posture: SECURITY DEFINER, STABLE, search_path public, no EXECUTE for
--    an API role.
--
-- Fixtures as the test superuser; reads as `authenticated` with
-- request.jwt.claim.sub. begin/rollback: nothing leaks. Namespace c5931000.
begin;
select plan(30);

\set org     c5931000-0000-4000-8000-00000000000a
\set mgr     c5931000-0000-4000-8000-0000000000a2
\set mgrOff  c5931000-0000-4000-8000-0000000000a3
\set stN     c5931000-0000-4000-8000-0000000000a4
\set stS     c5931000-0000-4000-8000-0000000000a5
\set vwN     c5931000-0000-4000-8000-0000000000a7
\set audN    c5931000-0000-4000-8000-0000000000a9
\set whN     c5931000-0000-4000-8000-0000000000c1
\set whS     c5931000-0000-4000-8000-0000000000c2
\set iN1     c5931000-0000-4000-8000-0000000000d1
\set iN3     c5931000-0000-4000-8000-0000000000d3
\set cN      c5931000-0000-4000-8000-0000000000e1
\set cU      c5931000-0000-4000-8000-0000000000e4
\set cA      c5931000-0000-4000-8000-0000000000e5
\set cR      c5931000-0000-4000-8000-0000000000e6
\set cM      c5931000-0000-4000-8000-0000000000e7

-- A value, or 'ERROR <sqlstate> <message>'.
create function pg_temp.q(p_sql text) returns text language plpgsql as $$
declare r text;
begin
  execute p_sql into r;
  return r;
exception when others then
  return 'ERROR ' || sqlstate || ' ' || sqlerrm;
end $$;

create function pg_temp.lbl(p uuid) returns text language sql immutable as $$
  select case right(p::text, 2)
    when 'e1' then 'n' when 'e4' then 'u' when 'e5' then 'a' when 'e6' then 'r' when 'e7' then 'm'
    else right(p::text, 4) end $$;

-- The counts of the fixture the caller reads (cycle_counts_select).
create function pg_temp.counts_seen() returns text language sql as $$
  select coalesce(string_agg(pg_temp.lbl(id), ' ' order by pg_temp.lbl(id) collate "C"), '(none)')
    from public.cycle_counts where id::text like 'c5931000-%' $$;

-- What the unheaded-count helper names, of the fixture.
create function pg_temp.unheaded() returns text language plpgsql as $$
declare r text;
begin
  execute $q$select coalesce(string_agg(pg_temp.lbl(u), ' ' order by pg_temp.lbl(u) collate "C"), '(none)')
              from public.rls_cc_unheaded_count_ids() u where u::text like 'c5931000-%'$q$ into r;
  return r;
exception when others then
  return 'ERROR ' || sqlstate;
end $$;

-- What _cc_caller_reads_count says of each fixture count (called as the test
-- superuser with the persona's claims: the function has no EXECUTE for API roles).
create function pg_temp.rule_says() returns text language plpgsql as $$
declare r text;
begin
  execute $q$select coalesce(string_agg(pg_temp.lbl(c.id), ' ' order by pg_temp.lbl(c.id) collate "C"), '(none)')
              from public.cycle_counts c
             where c.id::text like 'c5931000-%'
               and public._cc_caller_reads_count(c.organization_id, c.warehouse_id, c.assigned_to, c.id)$q$ into r;
  return r;
exception when others then
  return 'ERROR ' || sqlstate;
end $$;

-- ══ Fixture (as the test superuser) ═════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data)
select u::uuid, 'u' || right(u, 2) || '-s101@test.local', '{}'
  from unnest(array[:'mgr', :'mgrOff', :'stN', :'stS', :'vwN', :'audN']) u
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values (:'org', 'Helper Org', 'helper-org-c5931') on conflict (id) do nothing;
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:'org', :'mgr', 'manager', now(), false),
  (:'org', :'mgrOff', 'manager', now(), false),
  (:'org', :'stN', 'staff', now(), false),
  (:'org', :'stS', 'staff', now(), false),
  (:'org', :'vwN', 'viewer', now(), false),
  (:'org', :'audN', 'viewer', now(), false)
  on conflict do nothing;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:'org', :'mgrOff', 'cycle_counts:read', false), (:'org', :'mgrOff', 'stock:adjust', false),
  (:'org', :'audN',   'cycle_counts:read', true);
insert into public.warehouses (id, organization_id, name, code, status) values
  (:'whN', :'org', 'Helper North', 'HLPN', 'active'), (:'whS', :'org', 'Helper South', 'HLPS', 'active')
  on conflict (id) do nothing;
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id) values
  (:'org', :'stN', :'whN'), (:'org', :'stS', :'whS'), (:'org', :'vwN', :'whN'), (:'org', :'audN', :'whN')
  on conflict do nothing;
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:'iN1', :'org', :'whN', 'HLP-N1', 'Helper north one', 5, 'active', 'none'),
  (:'iN3', :'org', :'whN', 'HLP-N3', 'Helper north three', 5, 'active', 'none')
  on conflict (id) do nothing;
insert into public.cycle_counts (id, organization_id, warehouse_id, scope, status, started_by, assigned_to, started_at) values
  (:'cN', :'org', :'whN', 'warehouse', 'in_progress', :'mgr', null,   now() - interval '1 hour'),
  (:'cU', :'org', null,   'selection', 'in_progress', :'mgr', null,   now() - interval '50 minutes'),
  (:'cA', :'org', :'whN', 'warehouse', 'in_progress', :'mgr', :'stS', now() - interval '40 minutes'),
  (:'cR', :'org', :'whN', 'warehouse', 'in_progress', :'mgr', :'stN', now() - interval '30 minutes'),
  (:'cM', :'org', :'whN', 'warehouse', 'in_progress', :'mgr', :'stN', now() - interval '20 minutes');
set local session_replication_role = replica;
insert into public.cycle_count_lines (cycle_count_id, item_id, warehouse_id, expected_quantity, counted_quantity, counted_by, counted_at) values
  (:'cN', :'iN1', :'whN', 5, null, null, null),
  (:'cU', :'iN3', :'whN', 5, 6, :'stN', now() - interval '45 minutes'),
  (:'cA', :'iN1', :'whN', 5, null, null, null),
  (:'cR', :'iN1', :'whN', 5, null, null, null),
  (:'cM', :'iN1', :'whN', 5, null, null, null);
set local session_replication_role = origin;

-- ══ P. the rule the functions ask equals the read rule, per persona ════════
-- (before any assignment changes; as the superuser for the rule, as
-- authenticated for the read)
set local "request.jwt.claim.role" to 'authenticated';
set local "request.jwt.claim.sub" to :'mgr';
select is(pg_temp.rule_says(), 'a m n r u', 'P1 manager: the rule says every count');
set local role authenticated;
select is(pg_temp.counts_seen(), 'a m n r u', 'P1b manager: reads every count');
reset role;
set local "request.jwt.claim.sub" to :'mgrOff';
select is(pg_temp.rule_says(), '(none)', 'P2 manager with neither count permission: the rule says none');
set local role authenticated;
select is(pg_temp.counts_seen(), '(none)', 'P2b and she reads none');
reset role;
set local "request.jwt.claim.sub" to :'stN';
select is(pg_temp.rule_says(), 'a m n r u', 'P3 counter of North: the rule says the North counts and the one with a North line');
set local role authenticated;
select is(pg_temp.counts_seen(), 'a m n r u', 'P3b and she reads them');
reset role;
set local "request.jwt.claim.sub" to :'stS';
select is(pg_temp.rule_says(), '(none)', 'P4 staff of South: the rule says none (her assigned count is in North)');
set local role authenticated;
select is(pg_temp.counts_seen(), '(none)', 'P4b and she reads none');
reset role;
set local "request.jwt.claim.sub" to :'vwN';
select is(pg_temp.rule_says(), '(none)', 'P5 viewer of North with no count permission: the rule says none');
set local role authenticated;
select is(pg_temp.counts_seen(), '(none)', 'P5b and she reads none');
reset role;
set local "request.jwt.claim.sub" to :'audN';
select is(pg_temp.rule_says(), 'a m n r u', 'P6 auditor of North (cycle_counts:read): the rule says the North counts and the one with a North line');
set local role authenticated;
select is(pg_temp.counts_seen(), 'a m n r u', 'P6b and she reads them');
reset role;

select is(
  (select p.prosecdef::text || ' ' || p.provolatile::text || ' ' || coalesce(array_to_string(p.proconfig, ';'), '')
     from pg_proc p where p.oid = to_regprocedure('public._cc_caller_reads_count(uuid, uuid, uuid, uuid)')),
  'true s search_path=public',
  'P7 _cc_caller_reads_count: SECURITY DEFINER, STABLE, search_path public');
select is(
  (select case when f is null then 'missing'
               else coalesce((select string_agg(r, ',' order by r)
                                from unnest(array['anon', 'authenticated', 'service_role']) r
                               where has_function_privilege(r, f, 'execute')), '(none)') end
     from (select to_regprocedure('public._cc_caller_reads_count(uuid, uuid, uuid, uuid)')::oid as f) x),
  '(none)',
  'P8 _cc_caller_reads_count: no API role may execute it');

-- ══ U. the unheaded-count helper ═════════════════════════════════════════
set local role authenticated;
set local "request.jwt.claim.sub" to :'vwN';
select is(pg_temp.unheaded(), '(none)', 'U1 viewer of North with no count permission: the helper names no count');
set local "request.jwt.claim.sub" to :'stN';
select is(pg_temp.unheaded(), 'u', 'U2 counter of North: the helper names the count with a North line');
set local "request.jwt.claim.sub" to :'audN';
select is(pg_temp.unheaded(), 'u', 'U3 auditor of North: the same');
set local "request.jwt.claim.sub" to :'mgrOff';
select is(pg_temp.unheaded(), '(none)', 'U4 manager with neither count permission: none');

-- ══ K. the Physical count card for a viewer ══════════════════════════════
set local "request.jwt.claim.sub" to :'vwN';
select is(
  (select coalesce(pg_temp.lbl(s.cycle_count_id), '-') || ' ' || coalesce(pg_temp.lbl(s.open_count_id), '-')
     from public.item_verification_summaries(:'org', array[:'iN3']::uuid[]) s),
  '- u',
  'K1 viewer of North: the card of her North item still names the open count with no warehouse');

-- ══ A. assign and force reassign ════════════════════════════════════════
set local "request.jwt.claim.sub" to :'mgrOff';
select is(pg_temp.q(format($$select (public.assign_cycle_count(%L, %L)).id::text$$, :'cN', :'stN')),
  'ERROR P0002 cycle_count_not_found',
  'A1 manager with neither count permission: assign answers cycle_count_not_found');
select is(pg_temp.q(format($$select (public.force_reassign_cycle_count(%L, %L, 'cover')).id::text$$, :'cR', :'stS')),
  'ERROR P0002 cycle_count_not_found',
  'A2 and force reassign answers cycle_count_not_found');
set local "request.jwt.claim.sub" to :'mgr';
select is(pg_temp.q(format($$select (public.assign_cycle_count(%L, %L)).assigned_to::text$$, :'cN', :'stN')),
  :'stN',
  'A3 manager: assigns and gets the row back');
-- Since 0524 the person a count is reassigned to must be able to count it;
-- this North count went to staff of South before, and goes to the manager now.
select is(pg_temp.q(format($$select (public.force_reassign_cycle_count(%L, %L, 'cover')).assigned_to::text$$, :'cM', :'mgr')),
  :'mgr',
  'A4 manager: force reassigns and gets the row back');
reset role;
select is(
  (select coalesce(assigned_to::text, 'nobody') from public.cycle_counts where id = :'cR'),
  :'stN',
  'A5 the refused reassign changed nothing');
select is(
  (select assigned_to::text from public.cycle_counts where id = :'cN'),
  :'stN',
  'A6 the manager''s assign took effect');

-- ══ R. release ═══════════════════════════════════════════════════════════
set local role authenticated;
set local "request.jwt.claim.sub" to :'stN';
select is(pg_temp.q(format($$select coalesce((public.release_cycle_count(%L, 'done')).id::text, 'no row')$$, :'cR')),
  :'cR',
  'R1 counter: her own release gives the row back');
set local "request.jwt.claim.sub" to :'stS';
select is(pg_temp.q(format($$select coalesce((public.release_cycle_count(%L, 'off shift')).id::text, 'no row')$$, :'cA')),
  'no row',
  'R2 the assignee of a count in a warehouse she does not read: released, no row back');
set local "request.jwt.claim.sub" to :'mgrOff';
select is(pg_temp.q(format($$select coalesce((public.release_cycle_count(%L, 'cover')).id::text, 'no row')$$, :'cM')),
  'no row',
  'R3 manager with neither count permission: released, no row back');
reset role;
select is(
  (select string_agg(pg_temp.lbl(id) || ':' || coalesce(assigned_to::text, 'nobody'), ' ' order by pg_temp.lbl(id) collate "C")
     from public.cycle_counts where id in (:'cA', :'cM', :'cR')),
  'a:nobody m:nobody r:nobody',
  'R4 all three releases took effect');
set local role authenticated;
set local "request.jwt.claim.sub" to :'stS';
select is(pg_temp.q(format($$select coalesce((public.release_cycle_count(%L, 'again')).id::text, 'no row')$$, :'cA')),
  'ERROR 42501 forbidden',
  'R5 a second release by her is refused as before (the count is nobody''s now)');
reset role;

select * from finish();
rollback;
