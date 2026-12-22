-- supabase/tests/0631_inventory_list_page_modes.test.sql
-- pgTAP proof for migration 0631 (F11-6 step a): the two modes of public.inventory_list_page, the switch at the
-- ceiling of 10,000 rows of the filtered set (one row either side), the cursor contract in both modes, the bound
-- on a unit-mode cursor (15,000), forged and cross-member cursors, grants, SECURITY INVOKER, search_path, and that
-- the filter text is the same in every statement of the function (the migration pastes one block eleven times),
-- the migration's preflight and post-check (replayed from the statements the CLI recorded), and what a viewer whose
-- category grants the caller did not pass is shown.
-- Fixtures as the test superuser with triggers off for the bulk insert (made-up names); calls as an API role.
-- begin/rollback. Not a snapshot: a row edited between two pages can move across the cursor.

begin;

select plan(66);

\set orgM '\'06311000-0000-0000-0000-00000000000a\''
\set orgN '\'06311000-0000-0000-0000-00000000000b\''
\set whM1 '\'06311000-0000-0000-0000-0000000000a1\''
\set whM2 '\'06311000-0000-0000-0000-0000000000a2\''
\set whN1 '\'06311000-0000-0000-0000-0000000000b1\''
\set mgr  '\'06311000-0000-0000-0000-000000000101\''
\set stf  '\'06311000-0000-0000-0000-000000000102\''
\set out  '\'06311000-0000-0000-0000-000000000103\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr, 'mgr@t6311.test', '{}'::jsonb), (:stf, 'stf@t6311.test', '{}'::jsonb), (:out, 'out@t6311.test', '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  (:orgM, 'T6311 Org M', 't6311-org-m'), (:orgN, 'T6311 Org N', 't6311-org-n');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:orgM, :mgr, 'manager', now(), true), (:orgM, :stf, 'staff', now(), false), (:orgN, :out, 'manager', now(), true);
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whM1, :orgM, 'T6311 One', 'WH-T6311-1', 'active'), (:whM2, :orgM, 'T6311 Two', 'WH-T6311-2', 'active'),
  (:whN1, :orgN, 'T6311 N', 'WH-T6311-N', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary)
  values (:orgM, :stf, :whM1, true);

-- ---------------------------------------------------------------------------------------------------------
-- Static facts: grants, invoker, search_path, one filter text everywhere
-- ---------------------------------------------------------------------------------------------------------
select ok(not (select prosecdef from pg_proc where oid = 'public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)'::regprocedure),
          'S1 inventory_list_page is SECURITY INVOKER');
select ok(not (select prosecdef from pg_proc where oid = 'public.inventory_size_run_key(text)'::regprocedure),
          'S2 inventory_size_run_key is SECURITY INVOKER');
select ok((select proconfig from pg_proc where oid = 'public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)'::regprocedure) @> array['search_path=""'],
          'S3 inventory_list_page has search_path set to the empty string');
select ok(has_function_privilege('authenticated', 'public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)', 'execute'),
          'S4 authenticated may execute inventory_list_page');
select ok(not has_function_privilege('anon', 'public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)', 'execute'),
          'S5 anon may not execute inventory_list_page');
select ok(not has_function_privilege('service_role', 'public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)', 'execute'),
          'S6 service_role holds no execute grant on inventory_list_page');
select is((select count(*)::int from pg_proc p, aclexplode(p.proacl) a
            where p.oid = 'public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)'::regprocedure and a.grantee = 0),
          0, 'S7 PUBLIC holds no execute grant on inventory_list_page');
select ok(has_function_privilege('authenticated', 'public.inventory_size_run_key(text)', 'execute')
          and not has_function_privilege('anon', 'public.inventory_size_run_key(text)', 'execute'),
          'S8 inventory_size_run_key: authenticated only');
-- the filter block is pasted into every statement that reads the filtered set: all copies equal
create temp table fblocks on commit drop as
  select m[1] as block
    from pg_proc p,
         regexp_matches(p.prosrc, '-- FILTER-BEGIN(.*?)-- FILTER-END', 'g') as m
   where p.oid = 'public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer)'::regprocedure;
select is((select count(*)::int from fblocks), 11, 'S9 the filter block appears 11 times (bounded count, unit set, plain total, 8 plain pages)');
select is((select count(distinct md5(block))::int from fblocks), 1, 'S10 every copy of the filter block is the same text');

-- ---------------------------------------------------------------------------------------------------------
-- The caller: an API role, ALWAYS undone, errors reported with state, message and hint.
-- ---------------------------------------------------------------------------------------------------------
create function pg_temp.call_as(p_uid uuid, p_org uuid, p_view text, p_filters jsonb, p_sort text, p_cursor text,
                                p_units int, p_rows int) returns jsonb language plpgsql as $$
declare v jsonb; v_state text; v_msg text; v_hint text;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', p_uid::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('role', 'authenticated', true);
    execute 'select public.inventory_list_page($1, $2, $3, $4, $5, $6, $7)'
      into v using p_org, p_view, p_filters, p_sort, p_cursor, p_units, p_rows;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XX631', message = v::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX631' then return v_msg::jsonb; end if;
  return jsonb_build_object('error', v_state, 'message', v_msg, 'hint', v_hint);
end $$;

-- a quick first page, as the manager of org M
create function pg_temp.pm(p_sort text default 'updated_desc', p_cursor text default null, p_filters jsonb default '{}'::jsonb,
                           p_units int default 50, p_rows int default 300, p_uid uuid default '06311000-0000-0000-0000-000000000101')
  returns jsonb language sql as $$ select pg_temp.call_as(p_uid, '06311000-0000-0000-0000-00000000000a', 'items', p_filters, p_sort, p_cursor, p_units, p_rows) $$;


-- ---------------------------------------------------------------------------------------------------------
-- The migration's own preflight and post-check, replayed from the statements the CLI recorded for 0631
-- ---------------------------------------------------------------------------------------------------------
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = '0631' and position(p_tag in st) > 0 $$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*) from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = '0631' and position(p_tag in st) > 0 $$;
-- A block of recorded statements run after p_prep, ALWAYS undone: 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XX631', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX631' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;
-- Every recorded statement, in order, as the CLI runs the file: the state it stops in and the definitions after.
create function pg_temp.fingerprint() returns text language sql stable as $$
  select coalesce(string_agg(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, ''), '|' order by p.proname), '')
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('inventory_list_page', 'inventory_size_run_key') $$;
create function pg_temp.run_file_again() returns text language plpgsql as $$
declare v_state text; v_hint text; v_st text; v_done int := 0;
begin
  begin
    for v_st in select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality t(st, n)
                 where m.version = '0631' order by n
    loop
      execute v_st;
      v_done := v_done + 1;
    end loop;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
  end;
  return coalesce(v_state, 'no error') || ':' || coalesce(v_hint, '-') || ':after ' || v_done || ' statements';
end $$;

-- bulk rows: made-up names; ties on quantity (n % 100) and on updated_at (n % 997 seconds) on purpose
create function pg_temp.add_items(p_from int, p_to int) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, item_type, bin_location,
                                      quantity_on_hand, updated_at, created_at)
    select ('06311000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '06311000-0000-0000-0000-00000000000a',
           case when n % 2 = 0 then '06311000-0000-0000-0000-0000000000a1'::uuid else '06311000-0000-0000-0000-0000000000a2'::uuid end,
           'M-' || lpad(n::text, 6, '0'), 'Item ' || lpad(((n * 7919) % 100003)::text, 6, '0'), 'product', 'bin' || n,
           n % 100, timestamptz '2026-01-01 00:00:00+00' + ((n % 997) || ' seconds')::interval, now()
      from generate_series(p_from, p_to) n;
  set local session_replication_role = origin;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- The switch: 9,999 rows (units), 10,000 (units, the ceiling), 10,001 (plain). A family of three rows with one SKU.
-- ---------------------------------------------------------------------------------------------------------
select pg_temp.add_items(1, 9996);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, item_type, bin_location, quantity_on_hand, updated_at)
  values ('06311000-0000-4000-9000-000000000001', :orgM, :whM1, 'T6311-FAM', 'Family one', 'product', 'fam1', 1, timestamptz '2027-01-01'),
         ('06311000-0000-4000-9000-000000000002', :orgM, :whM1, 'T6311-FAM', 'Family two', 'product', 'fam2', 1, timestamptz '2027-01-01'),
         ('06311000-0000-4000-9000-000000000003', :orgM, :whM1, 'T6311-FAM', 'Family three', 'product', 'fam3', 1, timestamptz '2027-01-01');

create temp table r9999 on commit drop as select pg_temp.pm() as j;
select is((select j ->> 'mode' from r9999), 'units', 'M1 9,999 rows: the first page is in unit mode');
select is((select (j ->> 'total')::int from r9999), 9999, 'M2 9,999 rows: the total is exact');
select is((select j ->> 'ceiling' from r9999), '10000', 'M3 the answer states the ceiling');
select is((select count(*)::int from r9999, jsonb_array_elements(j -> 'rows') r where r ->> 'unit' = 'sku:T6311-FAM'), 3,
          'M4 unit mode keeps the three-row SKU family whole on the first page');

select pg_temp.add_items(9997, 9997);
create temp table r10000 on commit drop as select pg_temp.pm() as j;
select is((select j ->> 'mode' from r10000), 'units', 'M5 exactly 10,000 rows (the ceiling): unit mode');
select is((select (j ->> 'total')::int from r10000), 10000, 'M6 10,000 rows: the total is exact');
-- keep a unit-mode cursor made at the ceiling
create temp table cur_u on commit drop as select j ->> 'next' as c from r10000;
select ok((select c from cur_u) is not null, 'M7 the unit-mode first page at the ceiling has a next cursor');

select pg_temp.add_items(9998, 9998);
create temp table r10001 on commit drop as select pg_temp.pm() as j;
select is((select j ->> 'mode' from r10001), 'plain', 'M8 10,001 rows (one over the ceiling): plain mode');
select is((select (j ->> 'total')::int from r10001), 10001, 'M9 10,001 rows: the total is exact');
select is((select count(*)::int from r10001, jsonb_array_elements(j -> 'rows') r where r ->> 'unit' is not null), 0,
          'M10 plain mode: every row is its own unit (unit null)');
create temp table cur_p on commit drop as select j ->> 'next' as c from r10001;

-- ---------------------------------------------------------------------------------------------------------
-- Plain mode: every id exactly once, in (sort column, id ascending) order, for all eight sorts (page of 500 rows)
-- ---------------------------------------------------------------------------------------------------------
create function pg_temp.plain_walk(p_sort text, p_page int) returns text[] language plpgsql as $$
declare v_cur text; v jsonb; v_ids text[] := '{}'; v_pages int := 0;
begin
  loop
    v := pg_temp.pm(p_sort, v_cur, '{}'::jsonb, p_page, p_page);
    if v ? 'error' then return array['ERROR ' || v::text]; end if;
    if v ->> 'mode' <> 'plain' then return array['MODE ' || (v ->> 'mode')]; end if;
    if (v ->> 'total')::int <> 10001 then return array['TOTAL ' || (v ->> 'total')]; end if;
    v_ids := v_ids || array(select r ->> 'id' from jsonb_array_elements(v -> 'rows') r);
    v_cur := v ->> 'next'; v_pages := v_pages + 1;
    exit when v_cur is null or v_pages > 100;
  end loop;
  return v_ids;
end $$;

create function pg_temp.expected(p_sort text) returns text[] language sql as $$
  select array_agg(id::text order by
           case p_sort when 'name_asc' then name end asc, case p_sort when 'name_desc' then name end desc,
           case p_sort when 'sku_asc' then sku end asc, case p_sort when 'sku_desc' then sku end desc,
           case p_sort when 'updated_asc' then updated_at end asc, case p_sort when 'updated_desc' then updated_at end desc,
           case p_sort when 'qty_asc' then quantity_on_hand end asc, case p_sort when 'qty_desc' then quantity_on_hand end desc, id asc)
    from public.inventory_items where organization_id = '06311000-0000-0000-0000-00000000000a' $$;

select is(pg_temp.plain_walk('updated_desc', 500), pg_temp.expected('updated_desc'), 'W1 plain walk updated_desc: every id once, in order');
select is(pg_temp.plain_walk('updated_asc', 500), pg_temp.expected('updated_asc'), 'W2 plain walk updated_asc');
select is(pg_temp.plain_walk('name_asc', 500), pg_temp.expected('name_asc'), 'W3 plain walk name_asc');
select is(pg_temp.plain_walk('name_desc', 500), pg_temp.expected('name_desc'), 'W4 plain walk name_desc');
select is(pg_temp.plain_walk('sku_asc', 500), pg_temp.expected('sku_asc'), 'W5 plain walk sku_asc');
select is(pg_temp.plain_walk('sku_desc', 500), pg_temp.expected('sku_desc'), 'W6 plain walk sku_desc');
select is(pg_temp.plain_walk('qty_desc', 500), pg_temp.expected('qty_desc'), 'W7 plain walk qty_desc (ties on quantity, id ascending)');
select is(pg_temp.plain_walk('qty_asc', 500), pg_temp.expected('qty_asc'), 'W8 plain walk qty_asc (ties on quantity, id ascending)');
select is((select count(distinct x)::int from unnest(pg_temp.plain_walk('updated_desc', 101)) x), 10001, 'W9 plain walk with pages of 101 rows: 10,001 distinct ids');

-- a filter in plain mode: the total and the rows follow the filter
select is((pg_temp.pm('name_asc', null, '{"search":"Item 0001"}'::jsonb) ->> 'total')::int,
          (select count(*)::int from public.inventory_items where organization_id = :orgM and name ilike '%Item 0001%'),
          'F1 plain mode with a search filter: the total equals the count of the filter');
select is(pg_temp.pm('name_asc', null, '{"search":"Item 0001"}'::jsonb) ->> 'mode', 'units',
          'F2 a filter that brings the set under the ceiling answers in unit mode');

-- ---------------------------------------------------------------------------------------------------------
-- Cursors: forged, wrong sort, other mode
-- ---------------------------------------------------------------------------------------------------------
create function pg_temp.b64(p jsonb) returns text language sql as
  $$ select translate(rtrim(encode(convert_to(p::text, 'UTF8'), 'base64'), '='), '+/' || E'\n', '-_') $$;

select is(pg_temp.pm('updated_desc', 'not-a-cursor!') ->> 'error', '22023', 'C1 text that is no cursor is refused (22023)');
select is(pg_temp.pm('updated_desc', pg_temp.b64('{"v":2,"md":"p","s":"updated_desc","k":["2026-01-01 00:00:00+00","06311000-0000-4000-8000-000000000001"]}')) ->> 'error', '22023', 'C2 a cursor of another version is refused');
select is(pg_temp.pm('updated_desc', pg_temp.b64('{"v":1,"s":"updated_desc","k":["2026-01-01 00:00:00+00","06311000-0000-4000-8000-000000000001"]}')) ->> 'error', '22023', 'C3 a cursor without a mode is refused');
select is(pg_temp.pm('updated_desc', pg_temp.b64('{"v":1,"md":"x","s":"updated_desc","k":["2026-01-01 00:00:00+00","06311000-0000-4000-8000-000000000001"]}')) ->> 'error', '22023', 'C4 a cursor with an unknown mode is refused');
select is(pg_temp.pm('updated_desc', pg_temp.b64('{"v":1,"md":"p","s":"updated_desc","k":["2026-01-01 00:00:00+00","06311000-0000-4000-8000-000000000001"],"m":"06311000-0000-4000-8000-000000000002"}')) ->> 'error', '22023', 'C5 a plain cursor that carries a member position is refused');
select is(pg_temp.pm('name_asc', (select c from cur_p)) ->> 'error', '22023', 'C6 a cursor made for another sort is refused');
select is(pg_temp.pm('updated_desc', pg_temp.b64('{"v":1,"md":"p","s":"updated_desc","k":["not a time","06311000-0000-4000-8000-000000000001"]}')) ->> 'error', '22023', 'C7 a cursor whose value does not fit the sort is refused');
select is(pg_temp.pm('updated_desc', pg_temp.b64('{"v":1,"md":"p","s":"updated_desc","k":["2026-01-01 00:00:00+00","nope"]}')) ->> 'error', '22023', 'C8 a cursor whose id is not an id is refused');
select is(pg_temp.pm('updated_desc', pg_temp.b64('{"v":1,"md":"p","s":"updated_desc","k":["2026-01-01 00:00:00+00","06311000-0000-4000-8000-000000000001"],"extra":1}')) ->> 'error', '22023', 'C9 a cursor with an extra key is refused');
select is(pg_temp.pm('updated_desc', pg_temp.b64('{"v":1,"md":"u","s":"updated_desc","k":["2026-01-01 00:00:00+00","06311000-0000-4000-8000-000000000001"]}')) ->> 'mode', 'units',
          'C10 a unit-mode cursor on a list at 10,001 rows (under the bound) continues in unit mode');
select is(pg_temp.pm('updated_desc', (select c from cur_p)) ->> 'mode', 'plain', 'C11 a plain cursor continues in plain mode');
-- a plain cursor sent to a small list: still plain, nothing wrong
select is(pg_temp.pm('updated_desc', (select c from cur_p), '{"search":"Item 0001"}'::jsonb) ->> 'mode', 'plain',
          'C12 a plain cursor on a filter that left a small set stays in plain mode (one mode per walk)');

-- ---------------------------------------------------------------------------------------------------------
-- The bound: a unit-mode cursor on a set that has grown to 15,000 rows is accepted, at 15,001 it is refused
-- ---------------------------------------------------------------------------------------------------------
select pg_temp.add_items(9999, 14997);   -- rows now 14,997 + 3 family rows = 15,000
select is(pg_temp.pm('updated_desc', (select c from cur_u)) ->> 'mode', 'units', 'B1 a unit-mode cursor at exactly the bound (15,000 rows) is accepted');
select pg_temp.add_items(14998, 14998);  -- 15,001
create temp table bound_r on commit drop as select pg_temp.pm('updated_desc', (select c from cur_u)) as j;
select is((select j ->> 'error' from bound_r), '22023', 'B2 a unit-mode cursor at 15,001 rows is refused with 22023');
select is((select j ->> 'hint' from bound_r), 'start_again', 'B3 the refusal carries the hint start_again');
select is(pg_temp.pm('updated_desc', (select c from cur_p)) ->> 'mode', 'plain', 'B4 a plain cursor at 15,001 rows is accepted (plain mode has no bound)');
select is(pg_temp.pm('updated_desc') ->> 'mode', 'plain', 'B5 a first page at 15,001 rows starts in plain mode');

-- ---------------------------------------------------------------------------------------------------------
-- Another member's cursor, and another organization
-- ---------------------------------------------------------------------------------------------------------
-- the manager's plain cursor given to the staff member (warehouse one only): the staff member gets only their rows
create temp table staff_r on commit drop as
  select pg_temp.pm('updated_desc', (select c from cur_p), '{}'::jsonb, 500, 500, '06311000-0000-0000-0000-000000000102') as j;
select is((select j ->> 'mode' from staff_r), 'plain', 'X1 the manager''s plain cursor, used by a staff member, answers in plain mode');
select is((select count(*)::int from staff_r, jsonb_array_elements(j -> 'rows') r
            join public.inventory_items i on i.id = (r ->> 'id')::uuid where i.warehouse_id <> :whM1), 0,
          'X2 ...and holds only rows of the staff member''s own warehouse');
select is((select (j ->> 'total')::int from staff_r), (select count(*)::int from public.inventory_items where organization_id = :orgM and warehouse_id = :whM1),
          'X3 ...and the total counts only what the staff member may read');
select is((pg_temp.call_as(:out, :orgM, 'items', '{}'::jsonb, 'updated_desc', (select c from cur_p), 50, 300) ->> 'total')::int, 0,
          'X4 a member of another organization, given the cursor, gets total 0');
select is(jsonb_array_length(pg_temp.call_as(:out, :orgM, 'items', '{}'::jsonb, 'updated_desc', (select c from cur_p), 50, 300) -> 'rows'), 0,
          'X5 ...and no rows');
select is(jsonb_array_length(pg_temp.call_as(:out, :orgM, 'items', '{}'::jsonb, 'updated_desc', null, 50, 300) -> 'rows'), 0,
          'X6 a first page for a member of another organization: no rows');
select is(pg_temp.call_as(:mgr, :orgM, 'items', '{"unknown":1}'::jsonb, 'updated_desc', null, 50, 300) ->> 'error', '22023', 'X7 an unknown filter key is refused');
select is(pg_temp.call_as(:mgr, :orgM, 'items', '{}'::jsonb, 'created_desc', null, 50, 300) ->> 'error', '22023', 'X8 a sort that is not offered is refused');


-- ---------------------------------------------------------------------------------------------------------
-- A viewer whose category grants the caller did not pass: row security alone decides
-- (policy inventory_items_select: the warehouse rule AND (organization unrestricted OR (organization, category)
-- in rls_cat_allowed_category_ids, the member's own user_category_assignments); migrations 0229, 0559, 0589).
-- The function takes no grants of its own: category_grants is only a filter the web passes to narrow.
-- ---------------------------------------------------------------------------------------------------------
\set vwr '\'06311000-0000-0000-0000-000000000104\''
\set catG '\'06311000-0000-0000-0000-0000000000c1\''
\set catH '\'06311000-0000-0000-0000-0000000000c2\''
insert into auth.users (id, email, raw_user_meta_data) values (:vwr, 'vwr@t6311.test', '{}'::jsonb);
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values (:orgM, :vwr, 'viewer', now(), false);
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values (:orgM, :vwr, :whM1, true);
insert into public.categories (id, organization_id, name) values (:catG, :orgM, 'T6311 Cat G'), (:catH, :orgM, 'T6311 Cat H');
insert into public.user_category_assignments (organization_id, user_id, category_id) values (:orgM, :vwr, :catG);
set local session_replication_role = replica;
update public.inventory_items set category_id = :catG
 where id in (select id from public.inventory_items where organization_id = :orgM and warehouse_id = :whM1 order by id limit 40);
update public.inventory_items set category_id = :catH
 where id in (select id from public.inventory_items where organization_id = :orgM and warehouse_id = :whM1 and category_id is null order by id limit 25);
set local session_replication_role = origin;
create temp table vwr_r on commit drop as select pg_temp.pm('updated_desc', null, '{}'::jsonb, 500, 500, :vwr) as j;
select is((select (j ->> 'total')::int from vwr_r),
          (select count(*)::int from public.inventory_items where organization_id = :orgM and category_id = :catG),
          'V1 a viewer limited to one category, calling with NO category_grants key, gets a total that counts only that category');
select is((select count(*)::int from vwr_r, jsonb_array_elements(j -> 'rows') r
            join public.inventory_items i on i.id = (r ->> 'id')::uuid where i.category_id is distinct from :catG) + (40 - jsonb_array_length((select j -> 'rows' from vwr_r))), 0,
          'V2 ...and the page is not empty and every row of it is in the granted category (rows with no category or another category are never shown)');
select is((pg_temp.pm('updated_desc', null, jsonb_build_object('category_grants', jsonb_build_array(:catH)), 500, 500, :vwr) ->> 'total')::int, 0,
          'V3 the same viewer passing a category it was not granted gets 0: the filter narrows, it can never widen what row security allows');

-- ---------------------------------------------------------------------------------------------------------
-- F. The migration's preflight and post-check, replayed
-- ---------------------------------------------------------------------------------------------------------
select is(pg_temp.mig_count('$pre631$')::text || '/' || pg_temp.mig_count('$post631$')::text, '1/1',
          'F0 the CLI recorded the preflight and the post-check exactly once each (this file runs that text)');
select is(pg_temp.try_block('$pre631$', null),
          '55000:f11_6_preflight:f11_6_preflight: public.inventory_list_page already exists; public.inventory_size_run_key already exists;',
          'F1 run again after 0631, the preflight stops (55000, f11_6_preflight): both functions exist');
create temp table fp0 on commit drop as select pg_temp.fingerprint() as f;
create temp table again on commit drop as select pg_temp.run_file_again() as r;
select is((select r from again), '55000:f11_6_preflight:after 1 statements',
          'F2 the whole file run a second time stops at the preflight, after the one statement before it (the lock timeout): no create ran');
select is(pg_temp.fingerprint(), (select f from fp0), 'F3 ...and the two functions, their config and their grants are exactly as they were');
select is(pg_temp.try_block('$pre631$', 'drop function public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer); drop function public.inventory_size_run_key(text)')
          || ' / ' || pg_temp.try_block('$pre631$', 'alter function public.is_low_stock(public.inventory_items) rename to is_low_stock_gone')
          || ' / ' || pg_temp.try_block('$pre631$', 'alter table public.item_display_group_members rename to item_display_group_members_gone'),
          'ok / 55000:f11_6_preflight:f11_6_preflight: public.inventory_list_page already exists; public.inventory_size_run_key already exists; public.is_low_stock(public.inventory_items) is missing; / '
          '55000:f11_6_preflight:f11_6_preflight: public.inventory_list_page already exists; public.inventory_size_run_key already exists; public.item_display_group_members is missing;',
          'F4 on the state before 0631 the preflight passes; a missing is_low_stock or item_display_group_members is named and refused');
select is(pg_temp.try_block('$post631$', null), 'ok', 'F5 the post-check passes on the state 0631 made');
select is((select count(*)::int from unnest(array[
    pg_temp.try_block('$post631$', 'alter function public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer) security definer'),
    pg_temp.try_block('$post631$', 'alter function public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer) set search_path to public'),
    pg_temp.try_block('$post631$', 'grant execute on function public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer) to anon'),
    pg_temp.try_block('$post631$', 'grant execute on function public.inventory_size_run_key(text) to service_role'),
    pg_temp.try_block('$post631$', 'alter function public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer) volatile'),
    pg_temp.try_block('$post631$', 'alter function public.inventory_list_page(uuid, text, jsonb, text, text, integer, integer) reset plan_cache_mode'),
    pg_temp.try_block('$post631$', 'grant execute on function public.inventory_size_run_key(text) to public')
  ]) r where r like '55000:f11_6_postcheck:%'), 7,
  'F6 the post-check refuses each of: SECURITY DEFINER, another search_path, a grant to anon, a grant to service_role, another volatility, no plan_cache_mode, a grant to PUBLIC');

select * from finish();
rollback;
