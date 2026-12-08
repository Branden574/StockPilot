-- supabase/tests/0523_latest_count_lines_by_item.test.sql
-- pgTAP proof for migration 0523 (docket B25).
--
-- _latest_count_lines(org, item ids, as of) answers "the latest completed
-- count of each of these items". Its one SQL statement filtered the items
-- with (p_item_ids is null or l.item_id = any (p_item_ids)), which cannot be
-- an index condition, so a one-item read walked every counted line of the
-- organization. Since 0523 it is PL/pgSQL with the statement once per case,
-- and a call with an item list finds the lines by item.
--
--   A1-A5  The function keeps its shape (STABLE, SECURITY DEFINER,
--          search_path public, with plan_cache_mode force_custom_plan beside
--          it, owner postgres, the same arguments and result
--          columns, run by the owner and the service role only, no 40001 or
--          40P01), is PL/pgSQL, has the item filter once and no "is null or"
--          form, and its body is the one 0523 states.
--   B1-B8  The same rows: for a list of one item, every item, a duplicated
--          id, another organization's item, an empty list and a list of
--          nulls, with and without an as-of moment, a call with the list
--          returns exactly what the organization-wide call returns for those
--          items, every column.
--   C1-C7  The rows themselves, pinned: the latest OBSERVATION wins over the
--          latest post; a cancelled and an in-progress count and an uncounted
--          line are ignored; a line with no baseline moment ranks by its
--          counted moment; the as-of bound leaves out a later count; an
--          archived item, a rental and a kit are returned as not countable; a
--          deleted location keeps its name and another organization's
--          location has none.
--   T1-T3  Tenancy: one organization asking about another's item gets
--          nothing, both ways; the organization-wide read holds only its own
--          items.
--   D0-D2  The read cost, measured first: a one-item call reaches the item's
--          four lines through cycle_count_lines_item_idx and none through the
--          counts, and reads a handful of lines in all (0372's form read 411
--          of the organization's 413 counted lines for the same call).
--   R1-R8  Who can read what, unchanged: anon and a signed-in member cannot
--          call the function; the service role can; and through
--          item_verification_summaries (the only door a member has) an
--          owner, staff of the North warehouse, staff of the South warehouse,
--          a viewer of North and another organization's manager each see the
--          last counts they saw before.
--
-- On the function as 0372 left it, A1, A4, A5, D1 and D2 fail and every
-- other line passes (run on a local scratch stack).
--
-- Fixtures as the test superuser, line triggers off (session_replication_role
-- replica) for the odd shapes. Made-up data only. Namespace 05230000.
-- begin/rollback: nothing leaks.

begin;

select plan(34);

\set orgA   '\'05230000-0000-0000-0000-00000000000a\''
\set orgB   '\'05230000-0000-0000-0000-00000000000b\''
\set own    '\'05230000-0000-0000-0000-0000000000a0\''
\set stN    '\'05230000-0000-0000-0000-0000000000a1\''
\set stS    '\'05230000-0000-0000-0000-0000000000a2\''
\set vwN    '\'05230000-0000-0000-0000-0000000000a3\''
\set mgrB   '\'05230000-0000-0000-0000-0000000000a4\''
\set whN    '\'05230000-0000-0000-0000-0000000000b1\''
\set whS    '\'05230000-0000-0000-0000-0000000000b2\''
\set whX    '\'05230000-0000-0000-0000-0000000000b3\''
\set locN   '\'05230000-0000-0000-0000-0000000000c1\''
\set locGone '\'05230000-0000-0000-0000-0000000000c2\''
\set locX   '\'05230000-0000-0000-0000-0000000000c3\''
-- items
\set iTwo   '\'05230000-0000-0000-0000-0000000000d1\''
\set iUnc   '\'05230000-0000-0000-0000-0000000000d2\''
\set iNoBase '\'05230000-0000-0000-0000-0000000000d3\''
\set iArch  '\'05230000-0000-0000-0000-0000000000d4\''
\set iRent  '\'05230000-0000-0000-0000-0000000000d5\''
\set iKit   '\'05230000-0000-0000-0000-0000000000d6\''
\set iGone  '\'05230000-0000-0000-0000-0000000000d7\''
\set iFar   '\'05230000-0000-0000-0000-0000000000d8\''
\set iSouth '\'05230000-0000-0000-0000-0000000000d9\''
\set iX     '\'05230000-0000-0000-0000-0000000000da\''
-- counts
\set cOld   '\'05230000-0000-0000-0000-0000000000e1\''
\set cLate  '\'05230000-0000-0000-0000-0000000000e2\''
\set cCanc  '\'05230000-0000-0000-0000-0000000000e3\''
\set cOpen  '\'05230000-0000-0000-0000-0000000000e4\''
\set cS     '\'05230000-0000-0000-0000-0000000000e5\''
\set cFill  '\'05230000-0000-0000-0000-0000000000e6\''
\set cX     '\'05230000-0000-0000-0000-0000000000e7\''

create function pg_temp.lbl(p uuid) returns text language sql immutable as $$
  select case right(p::text, 2)
    when 'd1' then 'iTwo' when 'd2' then 'iUnc' when 'd3' then 'iNoBase' when 'd4' then 'iArch'
    when 'd5' then 'iRent' when 'd6' then 'iKit' when 'd7' then 'iGone' when 'd8' then 'iFar'
    when 'd9' then 'iSouth' when 'da' then 'iX'
    when 'e1' then 'cOld' when 'e2' then 'cLate' when 'e3' then 'cCanc' when 'e4' then 'cOpen'
    when 'e5' then 'cS' when 'e6' then 'cFill' when 'e7' then 'cX'
    else right(p::text, 4) end $$;

-- ── Fixtures ───────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
  values (:own,  'owner-0523@test.local',        '{}'::jsonb),
         (:stN,  'staff-north-0523@test.local',  '{}'::jsonb),
         (:stS,  'staff-south-0523@test.local',  '{}'::jsonb),
         (:vwN,  'viewer-north-0523@test.local', '{}'::jsonb),
         (:mgrB, 'manager-other-0523@test.local', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug)
  values (:orgA, 'Latest Count Org 0523', 'latest-count-0523'),
         (:orgB, 'Other Org 0523',        'other-org-0523');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses)
  values (:orgA, :own,  'owner',   now(), false),
         (:orgA, :stN,  'staff',   now(), false),
         (:orgA, :stS,  'staff',   now(), false),
         (:orgA, :vwN,  'viewer',  now(), false),
         (:orgB, :mgrB, 'manager', now(), false);
insert into public.warehouses (id, organization_id, name, code, status)
  values (:whN, :orgA, 'North 0523', 'WH-0523N', 'active'),
         (:whS, :orgA, 'South 0523', 'WH-0523S', 'active'),
         (:whX, :orgB, 'Other 0523', 'WH-0523X', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id)
  values (:orgA, :stN, :whN, null), (:orgA, :stS, :whS, null), (:orgA, :vwN, :whN, null)
  on conflict do nothing;
insert into public.locations (id, organization_id, warehouse_id, name, type, kind)
  values (:locN,    :orgA, :whN, 'N-1',     'shelf', 'rack'),
         (:locGone, :orgA, :whN, 'N-gone',  'shelf', 'rack'),
         (:locX,    :orgB, :whX, 'X-1',     'shelf', 'rack');

insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, is_rental, is_bundle)
  values (:iTwo,    :orgA, :whN, 'T0523-TWO',  'Counted twice',        10, 'active',   false, false),
         (:iUnc,    :orgA, :whN, 'T0523-UNC',  'Never counted',         5, 'active',   false, false),
         (:iNoBase, :orgA, :whN, 'T0523-NOB',  'No baseline moment',    5, 'active',   false, false),
         (:iArch,   :orgA, :whN, 'T0523-ARC',  'Archived since',        5, 'active',   false, false),
         (:iRent,   :orgA, :whN, 'T0523-REN',  'Rental',                1, 'active',   true,  false),
         (:iKit,    :orgA, :whN, 'T0523-KIT',  'Kit',                   1, 'active',   false, true),
         (:iGone,   :orgA, :whN, 'T0523-GON',  'Counted at a deleted location', 5, 'active', false, false),
         (:iFar,    :orgA, :whN, 'T0523-FAR',  'Line names a foreign location', 5, 'active', false, false),
         (:iSouth,  :orgA, :whS, 'T0523-SOU',  'South item',            5, 'active',   false, false),
         (:iX,      :orgB, :whX, 'T0523-X',    'Other org item',        5, 'active',   false, false);
-- 400 more counted items in North, so the organization has many counted
-- lines that a one-item read must not touch.
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, is_rental, is_bundle)
select ('05230000-0000-0000-0001-' || lpad(g::text, 12, '0'))::uuid, :orgA, :whN,
       'T0523-F' || g, 'Filler ' || g, 3, 'active', false, false
  from generate_series(1, 400) g;

insert into public.cycle_counts
  (id, organization_id, warehouse_id, status, scope, started_by, started_at, completed_at, completed_by, canceled_at, canceled_by)
  values
  -- iTwo: cOld posted 3 h ago (observed 4 h ago); cLate posted 1 h ago but
  -- observed 5 h ago (a phone that counted offline and synced late).
  (:cOld,  :orgA, :whN, 'completed',   'selection', :own,  now() - interval '5 hours', now() - interval '3 hours', :own, null, null),
  (:cLate, :orgA, :whN, 'completed',   'selection', :own,  now() - interval '6 hours', now() - interval '1 hour',  :own, null, null),
  (:cCanc, :orgA, :whN, 'canceled',    'selection', :own,  now() - interval '30 minutes', null, null, now() - interval '20 minutes', :own),
  (:cOpen, :orgA, :whN, 'in_progress', 'selection', :own,  now() - interval '15 minutes', null, null, null, null),
  (:cS,    :orgA, :whS, 'completed',   'warehouse', :own,  now() - interval '3 hours', now() - interval '2 hours', :own, null, null),
  (:cFill, :orgA, :whN, 'completed',   'warehouse', :own,  now() - interval '9 hours', now() - interval '8 hours', :own, null, null),
  (:cX,    :orgB, :whX, 'completed',   'warehouse', :mgrB, now() - interval '3 hours', now() - interval '2 hours', :mgrB, null, null);

set local session_replication_role = replica;
insert into public.cycle_count_lines
  (cycle_count_id, item_id, warehouse_id, expected_quantity, expected_at_start, counted_quantity,
   counted_by, counted_at, baseline_at, counted_location_id)
  values
  (:cOld,  :iTwo,    :whN, 10, 10, 12,   :own, now() - interval '4 hours',     now() - interval '4 hours',     :locN),
  (:cLate, :iTwo,    :whN, 10, 10, 9,    :own, now() - interval '5 hours',     now() - interval '5 hours',     null),
  (:cCanc, :iTwo,    :whN, 10, 10, 99,   :own, now() - interval '25 minutes',  now() - interval '25 minutes',  null),
  (:cOpen, :iTwo,    :whN, 10, 10, 98,   :own, now() - interval '10 minutes',  now() - interval '10 minutes',  null),
  (:cOld,  :iUnc,    :whN, 5,  5,  null, null, null, null, null),
  -- iNoBase: no baseline moment on either line; cLate's was counted later.
  (:cOld,  :iNoBase, :whN, 5,  5,  5,    :own, now() - interval '4 hours',     null, null),
  (:cLate, :iNoBase, :whN, 5,  5,  6,    :own, now() - interval '90 minutes',  null, null),
  (:cOld,  :iArch,   :whN, 5,  5,  5,    :own, now() - interval '4 hours',     now() - interval '4 hours',     null),
  (:cOld,  :iRent,   :whN, 1,  1,  1,    :own, now() - interval '4 hours',     now() - interval '4 hours',     null),
  (:cOld,  :iKit,    :whN, 1,  1,  1,    :own, now() - interval '4 hours',     now() - interval '4 hours',     null),
  (:cOld,  :iGone,   :whN, 5,  5,  5,    :own, now() - interval '4 hours',     now() - interval '4 hours',     :locGone),
  (:cOld,  :iFar,    :whN, 5,  5,  5,    :own, now() - interval '4 hours',     now() - interval '4 hours',     :locX),
  (:cS,    :iSouth,  :whS, 5,  5,  4,    :stS, now() - interval '150 minutes', now() - interval '150 minutes', null),
  (:cX,    :iX,      :whX, 5,  5,  5,    :mgrB, now() - interval '150 minutes', now() - interval '150 minutes', :locX);
insert into public.cycle_count_lines
  (cycle_count_id, item_id, warehouse_id, expected_quantity, expected_at_start, counted_quantity,
   counted_by, counted_at, baseline_at)
select :cFill, ('05230000-0000-0000-0001-' || lpad(g::text, 12, '0'))::uuid, :whN, 3, 3, 3,
       :own, now() - interval '8 hours 30 minutes', now() - interval '8 hours 30 minutes'
  from generate_series(1, 400) g;
-- After the counts: the item is archived, the location deleted.
update public.inventory_items set status = 'archived' where id = :iArch;
update public.locations set deleted_at = now() where id = :locGone;
set local session_replication_role = origin;

do $$
begin
  if (select count(*) from public.inventory_items where id::text like '05230000-%') <> 410
     or (select count(*) from public.cycle_counts where id::text like '05230000-%') <> 7
     or (select count(*) from public.cycle_count_lines l
          where l.cycle_count_id::text like '05230000-%' and l.counted_quantity is not null) <> 413
     or (select status from public.inventory_items where id = '05230000-0000-0000-0000-0000000000d4') <> 'archived'
     or (select deleted_at is null from public.locations where id = '05230000-0000-0000-0000-0000000000c2')
  then raise exception '0523 test fixtures incomplete'; end if;
end $$;

-- ── Helpers ────────────────────────────────────────────────────────────────
-- The named items of organization A (the fillers left out).
create temporary table t0523_named on commit drop as
  select id from public.inventory_items
   where organization_id = '05230000-0000-0000-0000-00000000000a' and id::text like '05230000-0000-0000-0000-%';
grant select on t0523_named to authenticated, service_role;

-- A call's rows, every column, as one text ordered by item.
create function pg_temp.rows_by_list(p_org uuid, p_ids uuid[], p_as_of timestamptz) returns text
language sql as $$
  select coalesce(string_agg(to_jsonb(l)::text, E'\n' order by l.item_id), '(none)')
    from public._latest_count_lines(p_org, p_ids, p_as_of) l
$$;
-- The organization-wide call's rows, kept for the asked items only.
create function pg_temp.rows_from_all(p_org uuid, p_ids uuid[], p_as_of timestamptz) returns text
language sql as $$
  select coalesce(string_agg(to_jsonb(l)::text, E'\n' order by l.item_id), '(none)')
    from public._latest_count_lines(p_org, null, p_as_of) l
   where l.item_id = any (p_ids)
$$;
create function pg_temp.same(p_org uuid, p_ids uuid[]) returns text
language sql as $$
  select case when pg_temp.rows_by_list(p_org, p_ids, null) = pg_temp.rows_from_all(p_org, p_ids, null)
              then 'same' else 'DIFFERENT' end
      || ', as of: '
      || case when pg_temp.rows_by_list(p_org, p_ids, now() - interval '150 minutes')
                 = pg_temp.rows_from_all(p_org, p_ids, now() - interval '150 minutes')
              then 'same' else 'DIFFERENT' end
$$;
-- item:count pairs of a call.
create function pg_temp.pairs(p_org uuid, p_ids uuid[], p_as_of timestamptz) returns text
language sql as $$
  select coalesce(string_agg(pg_temp.lbl(l.item_id) || ':' || pg_temp.lbl(l.cycle_count_id), ' '
                             order by pg_temp.lbl(l.item_id) collate "C"), '(none)')
    from public._latest_count_lines(p_org, p_ids, p_as_of) l
$$;
-- What a member's item card answers for the named items: item:last count.
create function pg_temp.card(p_org uuid) returns text language plpgsql as $$
begin
  return (select coalesce(string_agg(pg_temp.lbl(v.item_id) || ':' || coalesce(pg_temp.lbl(v.cycle_count_id), '-'), ' '
                                     order by pg_temp.lbl(v.item_id) collate "C"), '(none)')
            from public.item_verification_summaries(p_org, (select array_agg(id) from t0523_named)) v);
end $$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_state text;
begin
  execute p_sql;
  return 'no error';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate;
  return v_state;
end $$;

-- ═══ D. The read cost ══════════════════════════════════════════════════════
-- First, before any other call in this session, so the statement is planned
-- here. With fresh statistics and sequential scans priced out, the statement
-- shows what it can reach by index. In 0372's form the item filter was no
-- index condition, so the read touched every counted line of the
-- organization whatever the list held.
analyze public.cycle_counts;
analyze public.cycle_count_lines;
analyze public.inventory_items;
set local enable_seqscan = off;
set local enable_bitmapscan = off;
-- Lines read, by the way they were reached: through each index of
-- cycle_count_lines, and by a sequential pass. The planner looks at a few
-- index entries of its own while it plans (two to six here), so the bound
-- below is twenty, far under the organization's 413 counted lines.
create function pg_temp.line_reads(p_index text) returns bigint language sql as $$
  select case when p_index is not null
              then pg_stat_get_xact_tuples_fetched(('public.' || p_index)::regclass)
              else (select coalesce(sum(pg_stat_get_xact_tuples_fetched(x.indexrelid)), 0)::bigint
                      from pg_index x where x.indrelid = 'public.cycle_count_lines'::regclass)
                   + pg_stat_get_xact_tuples_fetched('public.cycle_count_lines'::regclass)
                   + pg_stat_get_xact_tuples_returned('public.cycle_count_lines'::regclass)
         end
$$;
create temporary table t0523_stats on commit drop as
  select pg_temp.line_reads('cycle_count_lines_item_idx') as by_item,
         pg_temp.line_reads('cycle_count_lines_cc_idx')   as by_count,
         pg_temp.line_reads(null)                          as every_way;
select is(pg_temp.pairs(:orgA, array[:iTwo]::uuid[], null), 'iTwo:cOld',
  'D0: the measured call: one item, its latest count');
select is(
  (select (pg_temp.line_reads('cycle_count_lines_item_idx') - s.by_item >= 4)::text
          || ',' || (pg_temp.line_reads('cycle_count_lines_cc_idx') - s.by_count)::text
     from t0523_stats s),
  'true,0',
  'D1: a one-item call reaches the item''s four lines through cycle_count_lines_item_idx and no line through the counts (cycle_count_lines_cc_idx)');
select cmp_ok(
  (select pg_temp.line_reads(null) - s.every_way from t0523_stats s),
  '<=', 20::bigint,
  'D2: and reads the item''s lines only (at most 20 with the planner''s own looks), not the organization''s 413 counted lines');
reset enable_seqscan;
reset enable_bitmapscan;

-- ═══ A. Shape ══════════════════════════════════════════════════════════════
select is(
  (select l.lanname || ',' || p.provolatile::text || ',' || p.prosecdef::text || ',' || p.proconfig::text || ','
          || pg_get_userbyid(p.proowner)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = 'public._latest_count_lines(uuid, uuid[], timestamptz)'::regprocedure),
  'plpgsql,s,true,{search_path=public,plan_cache_mode=force_custom_plan},postgres',
  'A1: _latest_count_lines is PL/pgSQL, STABLE, SECURITY DEFINER, search_path public, plan_cache_mode force_custom_plan (every call planned for its own organization and list), owned by postgres');
select is(
  (select pg_get_function_arguments(p.oid) || ' / ' || md5(pg_get_function_result(p.oid))
     from pg_proc p where p.oid = 'public._latest_count_lines(uuid, uuid[], timestamptz)'::regprocedure),
  'p_org uuid, p_item_ids uuid[] DEFAULT NULL::uuid[], p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone / 3f0ef74b80c5d3963c3daa00c477c783',
  'A2: the arguments, their defaults and the result columns are 0372''s');
select is(
  (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                     order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
     from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid = 'public._latest_count_lines(uuid, uuid[], timestamptz)'::regprocedure),
  'postgres,service_role',
  'A3: only the owner and the service role may run it (not PUBLIC, anon or authenticated)');
select is(
  (select md5(p.prosrc) from pg_proc p
    where p.oid = 'public._latest_count_lines(uuid, uuid[], timestamptz)'::regprocedure),
  'bdb1f8cd788658e1175d9f198b7d2f3e',
  'A4: the body is the one 0523 states (md5)');
select is(
  (select (select count(*) from regexp_matches(p.prosrc, 'l\.item_id = any \(p_item_ids\)', 'g'))::text
          || ',' || (p.prosrc ~* 'p_item_ids\s+is\s+null\s+or')::text
          || ',' || (p.prosrc ~* '40001|40P01|serialization_failure|deadlock_detected')::text
          || ',' || (select count(*) from regexp_matches(p.prosrc, 'c\.organization_id = p_org', 'g'))::text
     from pg_proc p where p.oid = 'public._latest_count_lines(uuid, uuid[], timestamptz)'::regprocedure),
  '1,false,false,2',
  'A5: the item filter is stated once, never as "is null or"; both statements name the organization; no 40001 or 40P01');

-- ═══ B. The same rows as the organization-wide read ════════════════════════
select is(pg_temp.same(:orgA, array[:iTwo]::uuid[]), 'same, as of: same',
  'B1: one item');
select is(pg_temp.same(:orgA, (select array_agg(id) from public.inventory_items where organization_id = :orgA)),
  'same, as of: same', 'B2: every item of the organization (410)');
select is(pg_temp.same(:orgA, array[:iTwo, :iTwo, :iSouth, :iTwo]::uuid[]), 'same, as of: same',
  'B3: a list with a repeated id');
select is(pg_temp.same(:orgA, array[:iX]::uuid[]), 'same, as of: same',
  'B4: another organization''s item');
select is(pg_temp.rows_by_list(:orgA, array[]::uuid[], null), '(none)',
  'B5: an empty list returns nothing (not every item)');
select is(pg_temp.rows_by_list(:orgA, array[null]::uuid[], null), '(none)',
  'B6: a list of nulls returns nothing');
select is(pg_temp.same(:orgA, array[null, :iNoBase, :iUnc]::uuid[]), 'same, as of: same',
  'B7: a null beside real ids');
select is(
  (select count(*)::int from public._latest_count_lines(:orgA, (select array_agg(id) from public.inventory_items where organization_id = :orgA))),
  408,
  'B8: 408 rows for the 410 items: each counted item once, the uncounted item and the other organization''s left out');

-- ═══ C. The rows themselves ════════════════════════════════════════════════
select is(pg_temp.pairs(:orgA, (select array_agg(id) from t0523_named), null),
  'iArch:cOld iFar:cOld iGone:cOld iKit:cOld iNoBase:cLate iRent:cOld iSouth:cS iTwo:cOld',
  'C1: the latest observation wins over the latest post (iTwo: cOld, not cLate); cancelled and in-progress counts and the uncounted line are ignored; with no baseline moment the counted moment ranks (iNoBase: cLate)');
select is(pg_temp.pairs(:orgA, (select array_agg(id) from t0523_named), now() - interval '150 minutes'),
  'iArch:cOld iFar:cOld iGone:cOld iKit:cOld iNoBase:cOld iRent:cOld iTwo:cOld',
  'C2: as of 150 minutes ago, counts completed later are left out (iNoBase falls back to cOld; the South count is not there yet)');
select is(pg_temp.pairs(:orgA, array[:iTwo]::uuid[], now() - interval '4 hours'), '(none)',
  'C3: as of a moment before any of the item''s counts were completed, nothing');
select is(
  (select l.counted_quantity::text || '|' || l.expected_quantity::text || '|' || l.count_number::text
          || '|' || l.scope || '|' || l.counted_location_name || '|' || l.item_sku || '|' || l.item_name
          || '|' || l.item_countable::text || '|' || l.ai_assisted::text
          || '|' || (l.line_warehouse_id = :whN)::text || '|' || (l.item_warehouse_id = :whN)::text
          || '|' || (l.completed_by = :own)::text || '|' || (l.counted_by = :own)::text
     from public._latest_count_lines(:orgA, array[:iTwo]::uuid[]) l),
  (select '12.0000|10.0000|' || c.count_number::text || '|selection|N-1|T0523-TWO|Counted twice|true|false|true|true|true|true'
     from public.cycle_counts c where c.id = :cOld),
  'C4: the row carries the count, the line and the item as 0372 returned them');
select is(
  (select string_agg(pg_temp.lbl(l.item_id) || '=' || l.item_countable::text, ' ' order by pg_temp.lbl(l.item_id) collate "C")
     from public._latest_count_lines(:orgA, array[:iArch, :iRent, :iKit, :iTwo]::uuid[]) l),
  'iArch=false iKit=false iRent=false iTwo=true',
  'C5: an archived item, a rental and a kit are returned, marked not countable');
select is(
  (select string_agg(pg_temp.lbl(l.item_id) || '=' || coalesce(l.counted_location_name, '(no name)')
                     || '/' || (l.counted_location_id is not null)::text, ' '
                     order by pg_temp.lbl(l.item_id) collate "C")
     from public._latest_count_lines(:orgA, array[:iGone, :iFar]::uuid[]) l),
  'iFar=(no name)/true iGone=N-gone/true',
  'C6: a deleted location keeps its name; a line naming another organization''s location gets no name');
select is(pg_temp.pairs(:orgA, array[:iTwo, :iSouth]::uuid[], null), 'iSouth:cS iTwo:cOld',
  'C7: two items of two warehouses in one call');

-- ═══ T. Tenancy ════════════════════════════════════════════════════════════
select is(pg_temp.pairs(:orgA, array[:iX]::uuid[], null), '(none)',
  'T1: organization A asking about organization B''s item gets nothing');
select is(pg_temp.pairs(:orgB, array[:iTwo, :iSouth]::uuid[], null), '(none)',
  'T2: organization B asking about organization A''s items gets nothing');
select is(pg_temp.pairs(:orgB, array[:iX, :iTwo]::uuid[], null) || ' / ' || pg_temp.pairs(:orgB, null, null),
  'iX:cX / iX:cX',
  'T3: organization B reads its own item only, with a list and without');

-- ═══ R. Who can read what ══════════════════════════════════════════════════
set local role anon;
select is(pg_temp.err($q$select count(*) from public._latest_count_lines('05230000-0000-0000-0000-00000000000a'::uuid, null)$q$),
  '42501', 'R1: anon cannot call it');
reset role;
set local role authenticated;
set local "request.jwt.claim.role" to 'authenticated';
set local "request.jwt.claim.sub" to '05230000-0000-0000-0000-0000000000a0';
select is(pg_temp.err($q$select count(*) from public._latest_count_lines('05230000-0000-0000-0000-00000000000a'::uuid, array['05230000-0000-0000-0000-0000000000d1']::uuid[])$q$),
  '42501', 'R2: a signed-in owner cannot call it');

-- Through the item card (item_verification_summaries), the one door a member has.
select is(pg_temp.card(:orgA),
  'iArch:cOld iFar:cOld iGone:cOld iKit:cOld iNoBase:cLate iRent:cOld iSouth:cS iTwo:cOld iUnc:-',
  'R3 owner: the last count of every named item, as before');
set local "request.jwt.claim.sub" to '05230000-0000-0000-0000-0000000000a1';
select is(pg_temp.card(:orgA),
  'iArch:cOld iFar:cOld iGone:cOld iKit:cOld iNoBase:cLate iRent:cOld iTwo:cOld iUnc:-',
  'R4 staff of North: North''s items and their counts; the South item is not there');
set local "request.jwt.claim.sub" to '05230000-0000-0000-0000-0000000000a2';
select is(pg_temp.card(:orgA),
  'iSouth:cS',
  'R5 staff of South: the South item and its count; no North item');
set local "request.jwt.claim.sub" to '05230000-0000-0000-0000-0000000000a3';
select is(pg_temp.card(:orgA),
  'iArch:cOld iFar:cOld iGone:cOld iKit:cOld iNoBase:cLate iRent:cOld iTwo:cOld iUnc:-',
  'R6 viewer of North: the card of North''s items (the card is for every item reader, 0513); the South item is not there');
set local "request.jwt.claim.sub" to '05230000-0000-0000-0000-0000000000a4';
select is(pg_temp.card(:orgA) || ' / ' || pg_temp.card(:orgB),
  '(none) / (none)',
  'R7 another organization''s manager: nothing of organization A, asked as A or as her own organization');
reset role;
set local role service_role;
select is(
  (select count(*)::int from public._latest_count_lines('05230000-0000-0000-0000-00000000000a'::uuid, array['05230000-0000-0000-0000-0000000000d1', '05230000-0000-0000-0000-0000000000d9']::uuid[])),
  2, 'R8: the service role can call it');
reset role;

select * from finish();
rollback;
