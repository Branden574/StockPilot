-- supabase/tests/0536_filtered_cycle_counts.test.sql
--
-- Proves migration 0536: a cycle count started from a filter (a warehouse,
-- items and/or books, and "fewer than N on hand").
--
--   S   objects and posture: three new functions and two guard functions,
--       SECURITY INVOKER, search_path ''; EXECUTE for authenticated and
--       service_role only; the guard functions executable by no API role;
--       the column, its shape check and the three guard triggers.
--   P   the shared predicate (what is left out and why) and the argument
--       check, written once and copied byte for byte into both functions.
--   F   the owner's brief, record for record (section 4 of the brief).
--   V   the preview: its totals equal what a start saves, and its paging.
--   I   retry keys (the 0466 pattern): replay, conflict, a refused start
--       leaves no key, no key means a new count, the threshold normalised,
--       and a stored answer naming another count.
--   Z   nothing matched: refused, nothing kept.
--   G   who may preview and start, the modules, the warehouse, the
--       threshold, the notes and the key.
--   C   what the database keeps fixed on a filtered count: the criteria,
--       its warehouse and scope, and its lines; the shape of the criteria.
--   H   totals a reader sees are the reader's own (a charter-scoped staff
--       member and a category-limited viewer read 6 of 7 lines).
--   R   membership is frozen at start; recording keeps working; recounts
--       and the other two kinds of start are unchanged.
--   A   the assignee pre-check is called by argument name, as the service
--       calls it.
--   L   more than 1,000 matches.
--
-- Every refusal and every check that changes a stored row runs inside an
-- undone subtransaction (pg_temp.try), so one check never sees another's
-- change; pg_temp.keep keeps what it does. Namespace f1453600. Made-up data
-- only. Wrapped in begin/rollback.

begin;
select plan(132);
-- Re-pinned by fix/every-record-keeps-a-warehouse: the two warehouse deletes (C1b) removed a warehouse that still held records, which set their warehouse to null; that is refused now, so each attempt first moves the warehouse's records (charter cleared) to the organization's other warehouse inside the undone attempt, and still pins that the count header's warehouse goes to null.

\set orgA  '\'f1453600-0000-4000-8000-00000000000a\''
\set orgA2 '\'f1453600-0000-4000-8000-00000000000b\''
\set orgB  '\'f1453600-0000-4000-8000-00000000000c\''
\set mgr   '\'f1453600-0000-4000-8000-0000000000a1\''
\set stf   '\'f1453600-0000-4000-8000-0000000000a2\''
\set stfC  '\'f1453600-0000-4000-8000-0000000000a3\''
\set viewC '\'f1453600-0000-4000-8000-0000000000a4\''
\set vw    '\'f1453600-0000-4000-8000-0000000000a5\''
\set adm   '\'f1453600-0000-4000-8000-0000000000a6\''
\set mgrB  '\'f1453600-0000-4000-8000-0000000000a7\''
\set admA  '\'f1453600-0000-4000-8000-0000000000a8\''
\set w1    '\'f1453600-0000-4000-8000-0000000000c1\''
\set w2    '\'f1453600-0000-4000-8000-0000000000c2\''
\set w3    '\'f1453600-0000-4000-8000-0000000000c3\''
\set wA2   '\'f1453600-0000-4000-8000-0000000000c4\''
\set wB    '\'f1453600-0000-4000-8000-0000000000c5\''
\set chX   '\'f1453600-0000-4000-8000-0000000000e1\''
\set chY   '\'f1453600-0000-4000-8000-0000000000e2\''
\set cat1  '\'f1453600-0000-4000-8000-0000000000e3\''
\set cat2  '\'f1453600-0000-4000-8000-0000000000e4\''
\set locA  '\'f1453600-0000-4000-8000-0000000000e5\''
\set locB  '\'f1453600-0000-4000-8000-0000000000e6\''
\set b1    '\'f1453600-0000-4000-8000-0000000000d1\''
\set b2    '\'f1453600-0000-4000-8000-0000000000d2\''
\set p1    '\'f1453600-0000-4000-8000-0000000000d3\''
\set p2    '\'f1453600-0000-4000-8000-0000000000d4\''
\set p3    '\'f1453600-0000-4000-8000-0000000000d5\''
\set b3    '\'f1453600-0000-4000-8000-0000000000d6\''
\set x1    '\'f1453600-0000-4000-8000-0000000000f1\''
\set x2    '\'f1453600-0000-4000-8000-0000000000f2\''
\set x3    '\'f1453600-0000-4000-8000-0000000000f3\''
\set x4    '\'f1453600-0000-4000-8000-0000000000f4\''
\set x5    '\'f1453600-0000-4000-8000-0000000000f5\''
\set x6    '\'f1453600-0000-4000-8000-0000000000f6\''
\set x7    '\'f1453600-0000-4000-8000-0000000000f7\''
\set x8    '\'f1453600-0000-4000-8000-0000000000f8\''
\set bB    '\'f1453600-0000-4000-8000-0000000000f9\''
\set iA2   '\'f1453600-0000-4000-8000-0000000000fa\''

-- ══ Fixtures (as the test superuser) ═══════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr,   'f14-mgr@test.local',   '{}'::jsonb),
  (:stf,   'f14-stf@test.local',   '{}'::jsonb),
  (:stfC,  'f14-stfc@test.local',  '{}'::jsonb),
  (:viewC, 'f14-viewc@test.local', '{}'::jsonb),
  (:vw,    'f14-view@test.local',  '{}'::jsonb),
  (:adm,   'f14-adm@test.local',   '{}'::jsonb),
  (:mgrB,  'f14-mgrb@test.local',  '{}'::jsonb),
  (:admA,  'f14-adma@test.local',  '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA,  'F14 Org A',  'f14-org-a'),
  (:orgA2, 'F14 Org A2', 'f14-org-a2'),
  (:orgB,  'F14 Org B',  'f14-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:orgA,  :mgr,   'manager', now(), false),
  (:orgA,  :stf,   'staff',   now(), false),
  (:orgA,  :stfC,  'staff',   now(), false),
  (:orgA,  :viewC, 'viewer',  now(), false),
  (:orgA,  :vw,    'viewer',  now(), false),
  (:orgA,  :admA,  'admin',   now(), false),
  (:orgA2, :adm,   'admin',   now(), false),
  (:orgB,  :mgrB,  'manager', now(), false);
insert into public.organization_modules (organization_id, module_id, tier, enabled) values
  (:orgA,  'cycle_counts', 'optional', true), (:orgA,  'books', 'optional', true),
  (:orgA2, 'cycle_counts', 'optional', true), (:orgA2, 'books', 'optional', false),
  (:orgB,  'cycle_counts', 'optional', true), (:orgB,  'books', 'optional', true)
  on conflict (organization_id, module_id) do update set enabled = excluded.enabled;
update public.organizations set all_modules_comp = false where id in (:orgA, :orgA2, :orgB);
insert into public.warehouses (id, organization_id, name, code, status) values
  (:w1,  :orgA,  'F14 Warehouse A',   'F14-Warehouse A',  'active'),
  (:w2,  :orgA,  'F14 Warehouse C',   'F14-Warehouse C',  'active'),
  (:w3,  :orgA,  'F14 DC-BIG', 'F14-BIG',  'active'),
  (:wA2, :orgA2, 'F14 A2 Main', 'F14-A2',  'active'),
  (:wB,  :orgB,  'F14 B Main',  'F14-B',   'active');
insert into public.charters (id, organization_id, name, code) values
  (:chX, :orgA, 'F14 Charter X', 'F14X'), (:chY, :orgA, 'F14 Charter Y', 'F14Y');
insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values
  (:orgA, :w1, :chX), (:orgA, :w1, :chY);
insert into public.categories (id, organization_id, name) values
  (:cat1, :orgA, 'F14 Office'), (:cat2, :orgA, 'F14 Lab Safety');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id) values
  (:orgA, :stf,   :w1, null),
  (:orgA, :stfC,  :w1, :chX),
  (:orgA, :viewC, :w1, null),
  (:orgA, :vw,    :w1, null);
insert into public.user_category_assignments (organization_id, user_id, category_id) values
  (:orgA, :viewC, :cat1);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :viewC, 'cycle_counts:read', true),
  (:orgA, :stfC,  'stock:adjust',      true);
insert into public.locations (id, organization_id, warehouse_id, name, kind) values
  (:locA, :orgA, :w1, 'A-01', 'rack'), (:locB, :orgA, :w1, 'A-02', 'rack');

insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, item_type, quantity_on_hand, status, tracking_type,
   category_id, charter_id, awaiting_first_receipt, is_rental, is_bundle) values
  (:b1, :orgA, :w1, 'F14-B1', 'Algebra Workbook',     'book',       4,   'active', 'none', :cat1, :chX, false, false, false),
  (:b2, :orgA, :w1, 'F14-B2', 'Biology Textbook',     'book',       10,  'active', 'none', :cat1, null, false, false, false),
  (:p1, :orgA, :w1, 'F14-P1', 'Safety Vest, Medium',  'product',    9,   'active', 'none', :cat1, null, false, false, false),
  (:p2, :orgA, :w1, 'F14-P2', 'Clipboard',            'product',    0,   'active', 'none', :cat1, null, false, false, false),
  (:p3, :orgA, :w1, 'F14-P3', 'Packing Tape',         'product',    12,  'active', 'none', :cat1, null, false, false, false),
  (:b3, :orgA, :w2, 'F14-B3', 'Chemistry Lab Manual', 'book',       2,   'active', 'none', :cat1, null, false, false, false),
  (:x1, :orgA, :w1, 'F14-X1', 'Expected Planner',     'product',    0,   'active', 'none', :cat1, null, true,  false, false),
  (:x2, :orgA, :w1, 'F14-X2', 'Loaner Projector',     'product',    1,   'active', 'none', :cat1, null, false, true,  false),
  (:x3, :orgA, :w1, 'F14-X3', 'Starter Kit',          'product',    1,   'active', 'none', :cat1, null, false, false, true),
  (:x4, :orgA, :w1, 'F14-X4', 'Old Stapler',          'product',    1,   'archived', 'none', :cat1, null, false, false, false),
  (:x5, :orgA, :w1, 'F14-X5', 'Gone Marker',          'product',    0,   'active', 'none', :cat1, null, false, false, false),
  (:x6, :orgA, :w1, 'F14-X6', 'Half Roll Twine',      'consumable', 9.5, 'active', 'none', :cat1, null, false, false, false),
  (:x7, :orgA, :w1, 'F14-X7', 'Lab Goggles',          'product',    3,   'active', 'none', :cat2, :chY, false, false, false),
  (:x8, :orgA, :w1, 'F14-X8', 'Spent Toner',          'product',    0,   'archived', 'none', :cat1, null, false, false, false),
  (:bB, :orgB, :wB, 'F14-BB', 'Org B Book',           'book',       1,   'active', 'none', null, null, false, false, false),
  (:iA2,:orgA2,:wA2,'F14-A2', 'A2 Hammer',            'product',    1,   'active', 'none', null, null, false, false, false);
update public.inventory_items set deleted_at = now() where id = :x5;
update public.inventory_items set auto_archived = true where id = :x8;
-- The vest's 9 units sit in two racks, 5 + 4; its label is the first rack.
delete from public.item_stock_levels where item_id = :p1;
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity) values
  (:orgA, :p1, :locA, 5), (:orgA, :p1, :locB, 4);
update public.inventory_items set primary_location_id = :locA where id = :p1;
-- 1,250 matches in DC-BIG (L), 1 to 9 on hand each.
insert into public.inventory_items
  (organization_id, warehouse_id, sku, name, item_type, quantity_on_hand, status, tracking_type)
select :orgA, :w3, 'F14-W' || lpad(g::text, 4, '0'), 'F14 Widget ' || lpad(g::text, 4, '0'),
       case when g % 5 = 0 then 'book' else 'product' end, 1 + (g % 9), 'active', 'none'
  from generate_series(1, 1250) g;

-- ══ Helpers ════════════════════════════════════════════════════════════════
create function pg_temp.lbl(p uuid) returns text language sql immutable as $$
  select case p::text
    when 'f1453600-0000-4000-8000-0000000000d1' then 'b1'
    when 'f1453600-0000-4000-8000-0000000000d2' then 'b2'
    when 'f1453600-0000-4000-8000-0000000000d3' then 'p1'
    when 'f1453600-0000-4000-8000-0000000000d4' then 'p2'
    when 'f1453600-0000-4000-8000-0000000000d5' then 'p3'
    when 'f1453600-0000-4000-8000-0000000000d6' then 'b3'
    when 'f1453600-0000-4000-8000-0000000000f1' then 'x1'
    when 'f1453600-0000-4000-8000-0000000000f2' then 'x2'
    when 'f1453600-0000-4000-8000-0000000000f3' then 'x3'
    when 'f1453600-0000-4000-8000-0000000000f4' then 'x4'
    when 'f1453600-0000-4000-8000-0000000000f5' then 'x5'
    when 'f1453600-0000-4000-8000-0000000000f6' then 'x6'
    when 'f1453600-0000-4000-8000-0000000000f7' then 'x7'
    when 'f1453600-0000-4000-8000-0000000000f8' then 'x8'
    when 'f1453600-0000-4000-8000-0000000000f9' then 'bB'
    else 'other' end $$;
-- Drops supautils' generic privilege hint, which depends on the image.
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end $$;
-- One statement as p_as (null: the superuser) with p_sub's claims, ALWAYS
-- undone. p_prep and p_check run as the superuser inside the undone block.
-- Answers the check's value if given, else the statement's value; on error
-- '<sqlstate>:<hint>'.
create function pg_temp.try(p_sub uuid, p_sql text, p_prep text default null, p_check text default null,
                            p_as text default 'authenticated')
returns text language plpgsql as $$
declare v_state text; v_hint text; v text; v_seen text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', coalesce(p_as, ''), true);
    if p_as is not null then perform set_config('role', p_as, true); end if;
    execute p_sql into v;
    perform set_config('role', 'none', true);
    if p_check is not null then execute p_check into v_seen; v := v_seen; end if;
    raise exception using errcode = 'XXF14', message = coalesce(v, 'null');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v = message_text, v_hint = pg_exception_hint;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  if v_state = 'XXF14' then return v; end if;
  return v_state || ':' || pg_temp.hint(v_hint);
end $$;
-- A call that stays: p_sql (one value) as an authenticated p_sub.
create function pg_temp.keep(p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claim.sub', p_sub::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('role', 'authenticated', true);
  execute p_sql into v;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  return v;
end $$;
-- The SQL of a start in org A (W1 unless given).
create function pg_temp.st(p_types text, p_below text, p_key text default null,
                           p_wh uuid default 'f1453600-0000-4000-8000-0000000000c1',
                           p_org uuid default 'f1453600-0000-4000-8000-00000000000a',
                           p_notes text default null)
returns text language sql immutable as $$
  select format('select public.start_filtered_cycle_count(%L::uuid, %L::uuid, %L, %s, %L, %L)::text',
                p_org, p_wh, p_types, coalesce(p_below, 'null') || '::numeric', p_notes, p_key) $$;
create function pg_temp.pv(p_types text, p_below text, p_offset int default 0, p_limit int default 25,
                           p_wh uuid default 'f1453600-0000-4000-8000-0000000000c1',
                           p_org uuid default 'f1453600-0000-4000-8000-00000000000a')
returns text language sql immutable as $$
  select format('select public.cycle_count_filter_preview(%L::uuid, %L::uuid, %L, %s, %s, %s)::text',
                p_org, p_wh, p_types, coalesce(p_below, 'null') || '::numeric', p_offset, p_limit) $$;
-- The newest count of org A: its lines as label=expected, in label order.
create function pg_temp.newest() returns uuid language sql as $$
  select c.id from public.cycle_counts c
   where c.organization_id = 'f1453600-0000-4000-8000-00000000000a'
   order by c.count_number desc limit 1 $$;
create function pg_temp.lines_of(p_cc uuid) returns text language sql as $$
  select coalesce(string_agg(pg_temp.lbl(l.item_id) || '=' || trim_scale(l.expected_quantity)::text,
                             ',' order by pg_temp.lbl(l.item_id) collate "C"), '(none)')
    from public.cycle_count_lines l where l.cycle_count_id = p_cc $$;
-- x6 and x7 are not in the brief's table: the F block takes them out.
create function pg_temp.brief_only() returns text language sql immutable as $$
  select $q$delete from public.item_stock_levels
             where item_id in ('f1453600-0000-4000-8000-0000000000f6', 'f1453600-0000-4000-8000-0000000000f7');
           update public.inventory_items set quantity_on_hand = 0, deleted_at = now()
             where id in ('f1453600-0000-4000-8000-0000000000f6', 'f1453600-0000-4000-8000-0000000000f7')$q$ $$;

-- ══ S. Objects and posture ═════════════════════════════════════════════════
select is((select string_agg(p.oid::regprocedure::text || ' ' || p.prosecdef::text || ' '
                             || array_to_string(p.proconfig, ';'), E'\n' order by p.proname)
             from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('cycle_count_filter_items', 'cycle_count_filter_preview',
                                'start_filtered_cycle_count', 'tg_cycle_counts_filter_guard',
                                'tg_cycle_count_lines_filter_guard')),
  'cycle_count_filter_items(uuid,uuid,text,numeric) false search_path=""' || E'\n' ||
  'cycle_count_filter_preview(uuid,uuid,text,numeric,integer,integer) false search_path=""' || E'\n' ||
  'start_filtered_cycle_count(uuid,uuid,text,numeric,text,text) false search_path="";lock_timeout=5s' || E'\n' ||
  'tg_cycle_count_lines_filter_guard() false search_path=""' || E'\n' ||
  'tg_cycle_counts_filter_guard() false search_path=""',
  'S1 five functions, SECURITY INVOKER, search_path pinned empty (the start also lock_timeout 5s)');
select is((select string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'execute')::text || ','
                             || has_function_privilege('authenticated', p.oid, 'execute')::text || ','
                             || has_function_privilege('service_role', p.oid, 'execute')::text || ','
                             || has_function_privilege('public', p.oid, 'execute')::text, ' ' order by p.proname)
             from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('cycle_count_filter_items', 'cycle_count_filter_preview',
                                'start_filtered_cycle_count', 'tg_cycle_counts_filter_guard',
                                'tg_cycle_count_lines_filter_guard')),
  'cycle_count_filter_items:false,true,true,false cycle_count_filter_preview:false,true,true,false '
  || 'start_filtered_cycle_count:false,true,true,false tg_cycle_count_lines_filter_guard:false,false,false,false '
  || 'tg_cycle_counts_filter_guard:false,false,false,false',
  'S2 EXECUTE: authenticated and service_role on the three functions; no API role on the guards');
select is((select format_type(a.atttypid, a.atttypmod) || ' ' || (not a.attnotnull)::text
             from pg_attribute a where a.attrelid = 'public.cycle_counts'::regclass and a.attname = 'filter_criteria'),
  'jsonb true', 'S3 cycle_counts.filter_criteria is a nullable jsonb');
select ok(has_column_privilege('authenticated', 'public.cycle_counts', 'filter_criteria', 'SELECT'),
  'S4 authenticated reads the column (table-level privilege)');
select is((select convalidated::text from pg_constraint
            where conrelid = 'public.cycle_counts'::regclass and conname = 'cycle_counts_filter_criteria_shape'),
  'true', 'S5 the shape check exists and is validated');
select is((select string_agg(t.tgname || ':' || t.tgfoid::regproc::text || ':' || t.tgtype::text, ' ' order by t.tgname)
             from pg_trigger t
            where t.tgrelid in ('public.cycle_counts'::regclass, 'public.cycle_count_lines'::regclass)
              and t.tgname like '%filter%'),
  'trg_zz_cycle_count_lines_filter_del:tg_cycle_count_lines_filter_guard:8 '
  || 'trg_zz_cycle_count_lines_filter_ins:tg_cycle_count_lines_filter_guard:4 '
  || 'trg_zz_cycle_counts_zz_filter_guard:tg_cycle_counts_filter_guard:23',
  'S6 the header guard (BEFORE INSERT OR UPDATE, row) and the two statement-level line guards');
select is((select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t
            where t.tgrelid = 'public.cycle_counts'::regclass and t.tgname like 'trg_zz_%'
              and t.tgname > 'trg_zz_cycle_counts_status_guard'),
  'trg_zz_cycle_counts_zz_assignee_guard,trg_zz_cycle_counts_zz_filter_guard',
  'S7 the header guard fires after the status guard (a closed count keeps its one answer)');

-- ══ P. The predicate and the argument check ════════════════════════════════
select is(pg_temp.try(:mgr, $$select string_agg(pg_temp.lbl(item_id), ',' order by pg_temp.lbl(item_id) collate "C")
    from public.cycle_count_filter_items('f1453600-0000-4000-8000-00000000000a', 'f1453600-0000-4000-8000-0000000000c1', 'both', null)$$),
  'b1,b2,p1,p2,p3,x6,x7',
  'P1 predicate: Expected, rental, kit, archived, deleted, auto-archived and other-warehouse records are left out');
select is(pg_temp.try(:mgr, $$select string_agg(pg_temp.lbl(item_id) || ':' || item_type, ',' order by pg_temp.lbl(item_id) collate "C")
    from public.cycle_count_filter_items('f1453600-0000-4000-8000-00000000000a', 'f1453600-0000-4000-8000-0000000000c1', 'items', null)$$),
  'p1:product,p2:product,p3:product,x6:consumable,x7:product',
  'P1b items are every type that is not a book (D-4)');
select is((select count(distinct md5(substring(p.prosrc from '-- >>> 0536 argument check(.*)-- <<< 0536 argument check')))::text
                  || '/' || count(*)::text
             from pg_proc p
            where p.oid in ('public.cycle_count_filter_preview(uuid,uuid,text,numeric,integer,integer)'::regprocedure,
                            'public.start_filtered_cycle_count(uuid,uuid,text,numeric,text,text)'::regprocedure)
              and p.prosrc ~ '-- >>> 0536 argument check'),
  '1/2', 'P2 the argument check of preview and start is the same text');

-- ══ F. The brief, as the manager ═══════════════════════════════════════════
select is(pg_temp.try(:mgr, pg_temp.st('both', '10'), pg_temp.brief_only(), 'select pg_temp.lines_of(pg_temp.newest())'),
  'b1=4,p1=9,p2=0', 'F1 items and books under 10: three lines, the vest once (two racks), expected 9 and 0');
select is(pg_temp.try(:mgr, pg_temp.st('books', '10'), pg_temp.brief_only(), 'select pg_temp.lines_of(pg_temp.newest())'),
  'b1=4', 'F2 books only under 10: the workbook');
select is(pg_temp.try(:mgr, pg_temp.st('items', '10'), pg_temp.brief_only(), 'select pg_temp.lines_of(pg_temp.newest())'),
  'p1=9,p2=0', 'F3 items only under 10: the vest and the clipboard');
select is(pg_temp.try(:mgr, pg_temp.st('books', null), pg_temp.brief_only(), 'select pg_temp.lines_of(pg_temp.newest())'),
  'b1=4,b2=10', 'F4 books only, any quantity: both books');
select is(pg_temp.try(:mgr, pg_temp.st('both', '5'), pg_temp.brief_only(), 'select pg_temp.lines_of(pg_temp.newest())'),
  'b1=4,p2=0', 'F5 both under 5: the workbook and the clipboard');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10'),
            pg_temp.brief_only() || $$; delete from public.item_stock_levels where item_id = 'f1453600-0000-4000-8000-0000000000d6'; update public.inventory_items set quantity_on_hand = 0, deleted_at = now() where id = 'f1453600-0000-4000-8000-0000000000d6'$$,
            'select pg_temp.lines_of(pg_temp.newest())'),
  'b1=4,p1=9,p2=0', 'F6 the book at 2 in Warehouse C changes nothing in Warehouse A (with or without it)');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10'), pg_temp.brief_only(),
            $$select (select c.warehouse_id::text || ' ' || c.scope from public.cycle_counts c where c.id = pg_temp.newest())$$),
  'f1453600-0000-4000-8000-0000000000c1 selection', 'F6b a filtered count is a selection headed by its warehouse (D-2)');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10'), null, 'select pg_temp.lines_of(pg_temp.newest())'),
  'b1=4,p1=9,p2=0,x6=9.5,x7=3', 'F7 under 10: 9.5 is in, exactly 10 (the textbook) is out');
select is(pg_temp.try(:mgr, pg_temp.st('both', '9.5'), null, 'select pg_temp.lines_of(pg_temp.newest())'),
  'b1=4,p1=9,p2=0,x7=3', 'F7b under 9.5: the 9.5 is out');
select is(pg_temp.try(:mgr, pg_temp.st('both', '1'), null, 'select pg_temp.lines_of(pg_temp.newest())'),
  'p2=0', 'F8 under 1: the received clipboard at 0 is in; the Expected planner and the auto-archived toner are out');

-- ══ V. Preview ═════════════════════════════════════════════════════════════
create function pg_temp.v1(p_types text, p_below text) returns text language sql as $$
  select pg_temp.try('f1453600-0000-4000-8000-0000000000a1',
           format($q$select (select (p->>'total') || '/' || (p->>'books') || '/' || (p->>'items')
                               from (select (%s)::jsonb p) a)
                         || ' ' ||
                         (select (s->>'lineCount') || '/' || (s->>'books') || '/' || (s->>'items')
                               from (select (%s)::jsonb s) b)$q$,
                  substr(pg_temp.pv(p_types, p_below), 8), substr(pg_temp.st(p_types, p_below), 8)),
           pg_temp.brief_only()) $$;
select is(pg_temp.v1('both', '10'),  '3/1/2 3/1/2', 'V1 preview totals = saved totals: both under 10');
select is(pg_temp.v1('books', '10'), '1/1/0 1/1/0', 'V1 books under 10');
select is(pg_temp.v1('items', '10'), '2/0/2 2/0/2', 'V1 items under 10');
select is(pg_temp.v1('books', null), '2/2/0 2/2/0', 'V1 books, any quantity');
select is(pg_temp.v1('both', '5'),   '2/1/1 2/1/1', 'V1 both under 5');
create function pg_temp.page(p_offset int, p_limit int) returns text language sql as $$
  select pg_temp.try('f1453600-0000-4000-8000-0000000000a1',
           format($q$select string_agg(pg_temp.lbl((r->>'id')::uuid), ',' order by o)
                       from jsonb_array_elements((%s)::jsonb -> 'rows') with ordinality x(r, o)$q$,
                  substr(pg_temp.pv('both', '10', p_offset, p_limit), 8)),
           pg_temp.brief_only()) $$;
select is(pg_temp.page(0, 2), 'b1,p2', 'V2 page 1 of 2 rows, by name then id: workbook, clipboard');
select is(pg_temp.page(2, 2), 'p1', 'V2 page 2: the vest, no repeat and no gap');
select is(pg_temp.try(:mgr, format($q$select ((%s)::jsonb - 'rows')::text$q$, substr(pg_temp.pv('both', '10', 0, 2), 8)), pg_temp.brief_only()),
  '{"books": 1, "items": 2, "total": 3, "offset": 0, "pageSize": 2, "maxOffset": 100000}',
  'V2b the answer carries the totals, the offset, the page size and the paging stop');
select is(pg_temp.try(:mgr, format($q$select ((%s)::jsonb -> 'rows' -> 2)::text$q$, substr(pg_temp.pv('both', '10'), 8)), pg_temp.brief_only()),
  '{"id": "f1453600-0000-4000-8000-0000000000d3", "sku": "F14-P1", "name": "Safety Vest, Medium", "itemType": "product", "location": "A-01", "quantityOnHand": 9}',
  'V2c a row: id, name, SKU, type, on hand and its simple location label');
select is(pg_temp.try(:mgr, pg_temp.pv('both', '10', 0, 0)),      '22023:invalid_argument', 'V2d page size 0 is refused');
select is(pg_temp.try(:mgr, pg_temp.pv('both', '10', 0, 51)),     '22023:invalid_argument', 'V2d page size 51 is refused');
select is(pg_temp.try(:mgr, pg_temp.pv('both', '10', -1, 25)),    '22023:invalid_argument', 'V2d offset -1 is refused');
select is(pg_temp.try(:mgr, pg_temp.pv('both', '10', 100001, 25)), '22023:invalid_argument', 'V2d offset 100001 is refused');
select is(pg_temp.try(:mgr, format($q$select jsonb_array_length((%s)::jsonb -> 'rows')::text$q$, substr(pg_temp.pv('both', '10', 100000, 25), 8))),
  '0', 'V2e offset 100000 (the stop) answers an empty page');

-- ══ Z. Nothing matched ═════════════════════════════════════════════════════
select is(pg_temp.try(:mgr, pg_temp.st('books', '1')), 'P0001:cycle_count_no_items', 'Z1 books under 1 in Warehouse A: nothing matched, refused');
select is(pg_temp.try(:mgr, format($q$select count(*)::text from public.cycle_counts where organization_id = %L$q$, 'f1453600-0000-4000-8000-00000000000a')),
  '0', 'Z1b no count of org A was left behind');
select is(pg_temp.try(:mgr, format($q$select ((%s)::jsonb - 'rows')::text$q$, substr(pg_temp.pv('books', '1'), 8))),
  '{"books": 0, "items": 0, "total": 0, "offset": 0, "pageSize": 25, "maxOffset": 100000}',
  'Z2 the preview of the same filters says zero (a genuine empty set, not an error)');

-- ══ G. Who, which modules, which warehouse, which values ═══════════════════
select is(pg_temp.try(null, pg_temp.pv('both', '10')),               '42501:not_authenticated', 'G0 no signed-in user: preview refused');
select is(pg_temp.try(:stf, pg_temp.pv('both', '10')),               '42501:forbidden', 'G1 staff: preview refused');
select is(pg_temp.try(:stf, pg_temp.st('both', '10')),               '42501:forbidden', 'G1 staff: start refused');
select is(pg_temp.try(:vw,  pg_temp.pv('both', '10')),               '42501:forbidden', 'G1 viewer: preview refused');
select is(pg_temp.try(:vw,  pg_temp.st('both', '10')),               '42501:forbidden', 'G1 viewer: start refused');
select is(pg_temp.try(:mgrB, pg_temp.st('both', '10')),              '42501:forbidden', 'G1 a manager of org B: start in org A refused');
select is(pg_temp.try(:mgrB, pg_temp.pv('both', '10')),              '42501:forbidden', 'G1 a manager of org B: preview of org A refused');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10', null, 'f1453600-0000-4000-8000-0000000000c5')),
  '22023:invalid_warehouse', 'G1 org A''s manager naming org B''s warehouse: invalid_warehouse');
select is(pg_temp.try(:mgr, pg_temp.pv('both', '10', 0, 25, 'f1453600-0000-4000-8000-0000000000c5')),
  '22023:invalid_warehouse', 'G1 the same for the preview');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10', null, 'f1453600-0000-4000-8000-0000000000c9')),
  '22023:invalid_warehouse', 'G1 a warehouse that does not exist: the same answer');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10'), null, null, 'anon'), '42501:-', 'G1 anon holds no EXECUTE on the start');
select is(pg_temp.try(:mgr, pg_temp.pv('both', '10'), null, null, 'anon'), '42501:-', 'G1 anon holds no EXECUTE on the preview');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10'),
            $$insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
              values ('f1453600-0000-4000-8000-00000000000a', 'f1453600-0000-4000-8000-0000000000a1', 'cycle_counts:assign', false)$$),
  '42501:forbidden', 'G1 a manager without cycle_counts:assign: refused');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10'),
            $$update public.organization_modules set enabled = false
               where organization_id = 'f1453600-0000-4000-8000-00000000000a' and module_id = 'cycle_counts'$$),
  '42501:module_disabled', 'G1b cycle counts turned off: refused');
select is(pg_temp.try(:adm, pg_temp.st('books', '10', null, 'f1453600-0000-4000-8000-0000000000c4', 'f1453600-0000-4000-8000-00000000000b')),
  '22023:books_module_off', 'G2 books turned off: books only refused');
select is(pg_temp.try(:adm, pg_temp.pv('both', '10', 0, 25, 'f1453600-0000-4000-8000-0000000000c4', 'f1453600-0000-4000-8000-00000000000b')),
  '22023:books_module_off', 'G2 books turned off: items and books refused');
select is(pg_temp.try(:adm, pg_temp.st('items', '10', null, 'f1453600-0000-4000-8000-0000000000c4', 'f1453600-0000-4000-8000-00000000000b'),
            null, $$select (select count(*)::text from public.cycle_count_lines l where l.cycle_count_id =
                     (select c.id from public.cycle_counts c where c.organization_id = 'f1453600-0000-4000-8000-00000000000b'))$$),
  '1', 'G2 books turned off: items only works');
select is(pg_temp.try(:mgr, pg_temp.st('both', '0')),          '22023:filter_threshold_invalid', 'G3 threshold 0 refused');
select is(pg_temp.try(:mgr, pg_temp.st('both', '-1')),         '22023:filter_threshold_invalid', 'G3 threshold -1 refused');
select is(pg_temp.try(:mgr, pg_temp.st('both', '1000000001')), '22023:filter_threshold_invalid', 'G3 threshold above a billion refused');
select is(pg_temp.try(:mgr, pg_temp.st('both', '9.12345')),    '22023:filter_threshold_invalid', 'G3 five decimal places refused');
select is(pg_temp.try(:mgr, pg_temp.pv('both', '0')),          '22023:filter_threshold_invalid', 'G3 the preview refuses the same');
select is(pg_temp.try(:mgr, pg_temp.st('both', '1000000'), null, $$select (select count(*)::text from public.cycle_count_lines where cycle_count_id = pg_temp.newest())$$),
  '7', 'G3 a million is accepted (every countable Warehouse A record)');
select is(pg_temp.try(:mgr, pg_temp.st('frogs', '10')),        '22023:invalid_argument', 'G4 an unknown type is refused');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10', null, null)), '22023:invalid_argument', 'G4 no warehouse is refused');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10', null, 'f1453600-0000-4000-8000-0000000000c1', 'f1453600-0000-4000-8000-00000000000a', repeat('n', 2001))),
  '22023:notes_too_long', 'G4 notes over 2,000 characters are refused');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10', repeat('k', 201))), '22023:idempotency_key_too_long', 'G4 a key over 200 characters is refused');

-- ══ I. Retry keys ══════════════════════════════════════════════════════════
create temporary table f14_keep (name text primary key, v jsonb);
grant all on f14_keep to authenticated;
insert into f14_keep values ('i1a', pg_temp.keep(:mgr, pg_temp.st('both', '10', 'f14-key-1'))::jsonb);
insert into f14_keep values ('i1b', pg_temp.keep(:mgr, pg_temp.st('both', '10', 'f14-key-1'))::jsonb);
select is((select (v->>'created') || '/' || (v->>'replay') || '/' || (v->>'lineCount') || '/' || (v->>'books') || '/' || (v->>'items')
             from f14_keep where name = 'i1a'),
  'true/false/5/1/4', 'I1 first start: created, five lines (b1, p1, p2, x6, x7), 1 book and 4 items');
select is((select (b.v->>'created') || '/' || (b.v->>'replay') || '/'
                  || ((b.v->>'cycleCountId') = (a.v->>'cycleCountId'))::text || '/'
                  || ((b.v->>'countNumber') = (a.v->>'countNumber'))::text || '/' || (b.v->>'lineCount')
             from f14_keep a, f14_keep b where a.name = 'i1a' and b.name = 'i1b'),
  'false/true/true/true/5', 'I1 the same key again: a replay of the same count and number');
select is((select count(*)::text from public.cycle_counts where organization_id = :orgA and filter_criteria is not null),
  '1', 'I1 one header for the two calls');
select is((select coalesce(current_setting('stockpilot.cc_criteria_write', true), '') || '|'
                  || coalesce(current_setting('stockpilot.idempotency_write', true), '')),
  '|', 'I1 both flags are put back after the call');
select is((select status || '/' || resource_type || '/' || (resource_id::text = (select v->>'cycleCountId' from f14_keep where name = 'i1a'))::text
             from public.idempotency_keys where organization_id = :orgA and scope = 'filtered_cycle_count' and key = 'f14-key-1'),
  'completed/cycle_count/true', 'I1 the key row is completed and names the count');
select is(pg_temp.try(:mgr, pg_temp.st('books', '10', 'f14-key-1')), 'P0001:idempotency_conflict', 'I2 the same key with other filters: conflict');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10', 'f14-key-1', 'f1453600-0000-4000-8000-0000000000c1', 'f1453600-0000-4000-8000-00000000000a', 'other notes')),
  'P0001:idempotency_conflict', 'I2 the same key with other notes: conflict');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10', 'f14-key-1'),
            $$update public.idempotency_keys set response = jsonb_set(response, '{cycleCountId}', '"f1453600-0000-4000-8000-0000000000ff"')
               where scope = 'filtered_cycle_count' and key = 'f14-key-1'$$),
  'P0001:idempotency_conflict', 'I2b a stored answer naming another count than the key row: conflict (0466 rule)');
select is(pg_temp.try(:mgr, pg_temp.st('books', '1', 'f14-key-3')), 'P0001:cycle_count_no_items', 'I3 a keyed start that matched nothing is refused');
select is((select count(*)::text from public.idempotency_keys where key = 'f14-key-3'), '0', 'I3 and left no key row');
select is(pg_temp.try(:mgr, pg_temp.st('books', '1', 'f14-key-3'),
            $$update public.inventory_items set quantity_on_hand = 0 where id = 'f1453600-0000-4000-8000-0000000000d1'$$,
            'select pg_temp.lines_of(pg_temp.newest())'),
  'b1=0', 'I3 the same key goes through once stock matches');
select is(pg_temp.try(:mgr, format('select ((%s)::jsonb->>%L) <> ((%s)::jsonb->>%L)',
                                   substr(pg_temp.st('both', '10'), 8), 'cycleCountId', substr(pg_temp.st('both', '10'), 8), 'cycleCountId')),
  'true', 'I4 no key: two starts make two counts');
insert into f14_keep values ('i5a', pg_temp.keep(:mgr, pg_temp.st('both', '10', 'f14-key-5'))::jsonb);
insert into f14_keep values ('i5b', pg_temp.keep(:mgr, pg_temp.st('both', '10.0000', 'f14-key-5'))::jsonb);
select is((select (b.v->>'replay') || '/' || ((b.v->>'cycleCountId') = (a.v->>'cycleCountId'))::text
             from f14_keep a, f14_keep b where a.name = 'i5a' and b.name = 'i5b'),
  'true/true', 'I5 10 and 10.0000 are the same request: a replay, not a conflict');
select is((select (filter_criteria->'below')::text from public.cycle_counts where id = (select (v->>'cycleCountId')::uuid from f14_keep where name = 'i5a')),
  '10', 'I5 the stored threshold is normalised');

-- ══ C. What stays fixed ════════════════════════════════════════════════════
\set cF '(select (v->>\'cycleCountId\')::uuid from f14_keep where name = \'i1a\')'
select is((select string_agg(k, ',' order by k) from jsonb_object_keys((select filter_criteria from public.cycle_counts where id = :cF)) k),
  'below,kind,types,v,warehouseId,warehouseName', 'C3 the stored criteria hold exactly six keys and no totals');
select is((select filter_criteria::text from public.cycle_counts where id = :cF),
  '{"v": 1, "kind": "filter", "below": 10, "types": "both", "warehouseId": "f1453600-0000-4000-8000-0000000000c1", "warehouseName": "F14 Warehouse A"}',
  'C3 their values');
select is((select scope || '/' || status || '/' || started_by::text from public.cycle_counts where id = :cF),
  'selection/in_progress/f1453600-0000-4000-8000-0000000000a1', 'C3 the header: a selection, open, started by the caller');
insert into f14_keep values ('whole', jsonb_build_object('id',
  pg_temp.keep(:mgr, $$select cycle_count_id::text from public.start_cycle_count('f1453600-0000-4000-8000-00000000000a', 'warehouse',
                  'f1453600-0000-4000-8000-0000000000c2', 'f1453600-0000-4000-8000-0000000000c2', null, null)$$)));
insert into f14_keep values ('sel', jsonb_build_object('id',
  pg_temp.keep(:mgr, $$select cycle_count_id::text from public.start_cycle_count('f1453600-0000-4000-8000-00000000000a', 'selection',
                  'f1453600-0000-4000-8000-0000000000c1', null, array['f1453600-0000-4000-8000-0000000000d1']::uuid[], null)$$)));
\set cW '(select (v->>\'id\')::uuid from f14_keep where name = \'whole\')'
\set cS '(select (v->>\'id\')::uuid from f14_keep where name = \'sel\')'
select is(pg_temp.try(:mgr, format($q$update public.cycle_counts set filter_criteria = '{"v":1,"kind":"filter","types":"books"}' where id = %L returning 1$q$, :cF)),
  '42501:cycle_count_filter_frozen', 'C1 a manager cannot change the criteria');
select is(pg_temp.try(:mgr, format($q$update public.cycle_counts set filter_criteria = '{"v":1,"kind":"filter","types":"books"}' where id = %L returning 1$q$, :cS)),
  '42501:cycle_count_filter_frozen', 'C1 nor add criteria to a hand-picked count');
select is(pg_temp.try(:mgr, $$insert into public.cycle_counts (organization_id, warehouse_id, scope, status, started_by, filter_criteria)
    values ('f1453600-0000-4000-8000-00000000000a', 'f1453600-0000-4000-8000-0000000000c1', 'selection', 'in_progress',
            'f1453600-0000-4000-8000-0000000000a1', '{"v":1,"kind":"filter","types":"books"}') returning 1$$),
  '42501:cycle_count_criteria_through_rpc', 'C1 nor insert a header with criteria');
select is(pg_temp.try(:mgr, $$select line_count::text from public.start_cycle_count('f1453600-0000-4000-8000-00000000000a', 'warehouse',
                  'f1453600-0000-4000-8000-0000000000c1', 'f1453600-0000-4000-8000-0000000000c1', null, null)$$),
  '8', 'C1 a header without criteria (a whole-warehouse start) still works');
select is(pg_temp.try(null, format($q$update public.cycle_counts set filter_criteria = filter_criteria || '{"types":"books"}' where id = %L returning 1$q$, :cF), null, null, null),
  '1', 'C1 the table owner is not held');
select is(pg_temp.try(:mgr, format($q$update public.cycle_counts set warehouse_id = 'f1453600-0000-4000-8000-0000000000c2' where id = %L returning 1$q$, :cF)),
  '42501:cycle_count_filter_frozen', 'C1b a filtered count keeps its warehouse');
select is(pg_temp.try(:mgr, format($q$update public.cycle_counts set scope = 'warehouse' where id = %L returning 1$q$, :cF)),
  '42501:cycle_count_filter_frozen', 'C1b and its scope');
select is(pg_temp.try(:mgr, format($q$update public.cycle_counts set warehouse_id = 'f1453600-0000-4000-8000-0000000000c1' where id = %L returning 1$q$, :cW)),
  '1', 'C1b a whole-warehouse count''s warehouse can still be changed (unchanged)');
select is(pg_temp.try(:mgr, format($q$update public.cycle_counts set notes = 'shelf A first' where id = %L returning 1$q$, :cF)),
  '1', 'C1b the notes of a filtered count stay editable');
select is(pg_temp.try(null, $$with d as (delete from public.warehouses where id = 'f1453600-0000-4000-8000-0000000000c1' returning 1) select count(*)::text from d$$, $m$update public.inventory_items set warehouse_id = 'f1453600-0000-4000-8000-0000000000c2', charter_id = null where warehouse_id = 'f1453600-0000-4000-8000-0000000000c1'$m$,
            format($q$select coalesce(warehouse_id::text, 'null') || '/' || (filter_criteria->>'warehouseName') from public.cycle_counts where id = %L$q$, :cF), null),
  'null/F14 Warehouse A', 'C1b deleting the warehouse (table owner) sets the header warehouse to null and keeps the criteria');
select is(pg_temp.try(:admA, $$with d as (delete from public.warehouses where id = 'f1453600-0000-4000-8000-0000000000c1' returning 1) select count(*)::text from d$$,
            $m$grant delete on public.warehouses to authenticated; update public.inventory_items set warehouse_id = 'f1453600-0000-4000-8000-0000000000c2', charter_id = null where warehouse_id = 'f1453600-0000-4000-8000-0000000000c1'$m$,
            format($q$select coalesce(warehouse_id::text, 'null') from public.cycle_counts where id = %L$q$, :cF)),
  'null', 'C1b an admin''s delete through the API role (a grant made only here): the SET NULL runs as the owner and gets through');
select is(pg_temp.try(:mgr, format($q$insert into public.cycle_count_lines (cycle_count_id, item_id, warehouse_id, expected_quantity)
                                     values (%L, 'f1453600-0000-4000-8000-0000000000d5', 'f1453600-0000-4000-8000-0000000000c1', 12) returning 1$q$, :cF)),
  '42501:cycle_count_filter_frozen', 'C1c a manager cannot add a line to a filtered count');
select is(pg_temp.try(:mgr, format($q$with d as (delete from public.cycle_count_lines where cycle_count_id = %L and item_id = 'f1453600-0000-4000-8000-0000000000d4' returning 1) select count(*)::text from d$q$, :cF)),
  '42501:cycle_count_filter_frozen', 'C1c nor delete one');
select is(pg_temp.try(:mgr, format($q$insert into public.cycle_count_lines (cycle_count_id, item_id, warehouse_id, expected_quantity)
                                     values (%L, 'f1453600-0000-4000-8000-0000000000d5', 'f1453600-0000-4000-8000-0000000000c1', 12) returning 1$q$, :cS)),
  '1', 'C1c a hand-picked count still takes a new line (unchanged)');
select is(pg_temp.try(:mgr, format($q$with d as (delete from public.cycle_count_lines where cycle_count_id = %L returning 1) select count(*)::text from d$q$, :cS)),
  '1', 'C1c and still gives one up (unchanged)');
select is(pg_temp.try(:mgr, $$select (public.start_targeted_recount('f1453600-0000-4000-8000-00000000000a', null,
                                array['f1453600-0000-4000-8000-0000000000d5']::uuid[], null, null)->>'lineCount')$$),
  '1', 'C1c the exception recount still starts its count');
select is(pg_temp.try(null, format($q$with d as (delete from public.cycle_counts where id = %L returning 1) select count(*)::text from d$q$, :cF), null,
            format($q$select count(*)::text from public.cycle_count_lines where cycle_count_id = %L$q$, :cF), null),
  '0', 'C1c deleting a filtered count removes its lines (the cascade is not held)');
select is(pg_temp.try(null, format($q$update public.cycle_counts set scope = 'warehouse', filter_criteria = '{"v":1,"kind":"filter","types":"both"}' where id = %L$q$, :cW), null, null, null),
  '23514:-', 'C2 criteria on a whole-warehouse count break the shape check');
select is(pg_temp.try(null, format($q$update public.cycle_counts set filter_criteria = jsonb_build_object('v',1,'kind','filter','types','both','pad',repeat('x', 2100)) where id = %L$q$, :cF), null, null, null),
  '23514:-', 'C2 criteria over 2,048 bytes break the shape check');
select is(pg_temp.try(null, format($q$update public.cycle_counts set filter_criteria = '{"v":1,"kind":"filter","types":"all"}' where id = %L$q$, :cF), null, null, null),
  '23514:-', 'C2 an unknown types value breaks the shape check');

-- Review gaps (REVIEW-1016): the floors' third leg and a stranger whatever the modules.
select is(pg_temp.try(:mgrB, pg_temp.st('both', '10'),
            $$update public.organization_modules set enabled = false
               where organization_id = 'f1453600-0000-4000-8000-00000000000a' and module_id = 'cycle_counts'$$),
  '42501:forbidden', 'G5 a stranger with counts turned off in org A: forbidden (nothing about the modules)');
select is(pg_temp.try(:mgrB, pg_temp.st('books', '10'),
            $$update public.organization_modules set enabled = false
               where organization_id = 'f1453600-0000-4000-8000-00000000000a' and module_id = 'books'$$),
  '42501:forbidden', 'G5 a stranger with books turned off in org A: forbidden');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10'),
            $$insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
              values ('f1453600-0000-4000-8000-00000000000a', 'f1453600-0000-4000-8000-0000000000a1', 'stock:adjust', false)$$),
  '42501:forbidden', 'G5 a manager without stock:adjust: refused');
select is(pg_temp.try(:mgr, pg_temp.pv('both', '10'),
            $$insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
              values ('f1453600-0000-4000-8000-00000000000a', 'f1453600-0000-4000-8000-0000000000a1', 'stock:adjust', false)$$),
  '42501:forbidden', 'G5 the same for the preview');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10', 'f14-key-ip'),
            $$insert into public.idempotency_keys (organization_id, scope, key, request_hash, status, resource_type)
              values ('f1453600-0000-4000-8000-00000000000a', 'filtered_cycle_count', 'f14-key-ip', 'h', 'in_progress', 'cycle_count')$$),
  'P0001:idempotency_conflict', 'I6 a key row left in progress: conflict');
select is(pg_temp.try(:mgr, format($q$update public.cycle_counts set filter_criteria = null where id = %L returning 1$q$, :cF)),
  '42501:cycle_count_filter_frozen', 'C1d clearing the criteria is refused');
select is(pg_temp.try(:mgr, format($q$update public.cycle_counts set filter_criteria = null where id = %L returning 1$q$, :cF),
            $$select set_config('stockpilot.cc_criteria_write', pg_current_xact_id()::text, true)$$),
  '42501:cycle_count_filter_frozen', 'C1d clearing the criteria is refused even with the flag raised (an update never passes)');
create function pg_temp.hdr_ins() returns text language sql immutable as $$
  select $q$insert into public.cycle_counts (organization_id, warehouse_id, scope, status, started_by, filter_criteria)
    values ('f1453600-0000-4000-8000-00000000000a', 'f1453600-0000-4000-8000-0000000000c1', 'selection', 'in_progress',
            'f1453600-0000-4000-8000-0000000000a1', '{"v":1,"kind":"filter","types":"books"}') returning 1$q$ $$;
create function pg_temp.line_ins(p_cc uuid) returns text language sql immutable as $$
  select format($q$insert into public.cycle_count_lines (cycle_count_id, item_id, warehouse_id, expected_quantity)
                   values (%L, 'f1453600-0000-4000-8000-0000000000d5', 'f1453600-0000-4000-8000-0000000000c1', 12) returning 1$q$, p_cc) $$;
select is(pg_temp.try(:mgr, pg_temp.hdr_ins(), $$select set_config('stockpilot.cc_criteria_write', '1', true)$$)
          || ' ' || pg_temp.try(:mgr, pg_temp.hdr_ins(), $$select set_config('stockpilot.cc_criteria_write', 'yes', true)$$),
  '42501:cycle_count_criteria_through_rpc 42501:cycle_count_criteria_through_rpc',
  'C1e a stale transaction id or a word in the flag: the header insert is refused');
select is(pg_temp.try(:mgr, pg_temp.line_ins(:cF), $$select set_config('stockpilot.cc_criteria_write', '1', true)$$)
          || ' ' || pg_temp.try(:mgr, pg_temp.line_ins(:cF), $$select set_config('stockpilot.cc_criteria_write', 'yes', true)$$),
  '42501:cycle_count_filter_frozen 42501:cycle_count_filter_frozen',
  'C1e the same for the line insert');
select is(pg_temp.try(:mgr, format($q$with i as (insert into public.cycle_count_lines (cycle_count_id, item_id, warehouse_id, expected_quantity)
                                     values (%L, 'f1453600-0000-4000-8000-0000000000d5', 'f1453600-0000-4000-8000-0000000000c1', 12),
                                            (%L, 'f1453600-0000-4000-8000-0000000000d5', 'f1453600-0000-4000-8000-0000000000c1', 12) returning 1)
                                     select count(*)::text from i$q$, :cS, :cF)),
  '42501:cycle_count_filter_frozen', 'C1e one insert mixing a hand-picked count and a filtered count is refused');
-- R2 of REVIEW-1016: a permanent item delete. The line guard is a statement
-- trigger, which fires as the outer statement's user even inside a cascade.
select ok(not has_table_privilege('authenticated', 'public.inventory_items', 'DELETE'),
  'C1f no API role may delete an item permanently (0359); granting it is a reviewed change (see C1f below)');
select is(pg_temp.try(null, $$with d as (delete from public.inventory_items where id = 'f1453600-0000-4000-8000-0000000000d4' returning 1) select count(*)::text from d$$,
            null, format($q$select count(*)::text from public.cycle_count_lines where cycle_count_id = %L$q$, :cF), 'service_role'),
  '4', 'C1f a service-role delete of an item on a filtered count removes its line (5 lines become 4)');
select is(pg_temp.try(:admA, $$with d as (delete from public.inventory_items where id = 'f1453600-0000-4000-8000-0000000000d4' returning 1) select count(*)::text from d$$,
            'grant delete on public.inventory_items to authenticated'),
  '42501:cycle_count_filter_frozen', 'C1f the same delete by an API-role admin (a grant made only here) is refused by the line guard');
select is(pg_temp.try(:admA, $$with d as (delete from public.inventory_items where id = 'f1453600-0000-4000-8000-0000000000d4' returning 1) select count(*)::text from d$$,
            'grant delete on public.inventory_items to authenticated; alter table public.cycle_count_lines disable trigger trg_zz_cycle_count_lines_filter_del'),
  '1', 'C1f (control: with the line guard switched off, the same delete goes through, so the guard is what refuses it)');

-- ══ H. Each reader's own totals ════════════════════════════════════════════
insert into f14_keep values ('h1', pg_temp.keep(:mgr, pg_temp.st('both', null))::jsonb);
\set cH '(select (v->>\'cycleCountId\')::uuid from f14_keep where name = \'h1\')'
select is((select (v->>'lineCount') from f14_keep where name = 'h1'), '7', 'H1 both, any quantity: 7 lines (b1, b2, p1, p2, p3, x6, x7)');
create function pg_temp.reads(p_sub uuid, p_cc uuid) returns text language sql as $$
  select pg_temp.try(p_sub, format($q$select
      (select count(*)::text from public.cycle_count_lines where cycle_count_id = %1$L) || '/' ||
      (select coalesce(min(full_count), 0)::text from public.cycle_count_lines_page(%1$L)) || '/' ||
      (select coalesce(sum(line_total), 0)::text from public.cycle_count_line_progress('f1453600-0000-4000-8000-00000000000a', array[%1$L]::uuid[])) || '/' ||
      (select total::text from public.cycle_count_summary(%1$L)) || '/' ||
      (select coalesce(string_agg(pg_temp.lbl(item_id), ',' order by pg_temp.lbl(item_id) collate "C") filter (where pg_temp.lbl(item_id) = 'x7'), '-')
         from public.cycle_count_lines where cycle_count_id = %1$L)$q$, p_cc)) $$;
select is(pg_temp.reads(:mgr, :cH),   '7/7/7/7/x7', 'H1 the manager reads 7 everywhere');
select is(pg_temp.reads(:stf, :cH),   '7/7/7/7/x7', 'H1 unrestricted staff read 7 everywhere');
select is(pg_temp.reads(:stfC, :cH),  '6/6/6/6/-', 'H1 charter-X staff read 6 everywhere (not the charter-Y goggles)');
select is(pg_temp.reads(:viewC, :cH), '6/6/6/6/-', 'H1 the viewer limited to category C1 reads exactly 6 everywhere');
select is(pg_temp.try(:stfC, format($q$select (filter_criteria - 'v' - 'kind' - 'types' - 'warehouseId' - 'warehouseName' - 'below')::text from public.cycle_counts where id = %L$q$, :cH)),
  '{}', 'H1 the header the charter staff member reads holds no total');
select is(pg_temp.try(:stfC, format($q$with u as (update public.cycle_count_lines set counted_quantity = 3, counted_by = 'f1453600-0000-4000-8000-0000000000a3', counted_at = now()
                                    where cycle_count_id = %L and item_id = 'f1453600-0000-4000-8000-0000000000f7' returning 1) select count(*)::text from u$q$, :cH), null,
            format($q$select (select count(*)::text from public.cycle_count_lines where cycle_count_id = %L and item_id = 'f1453600-0000-4000-8000-0000000000f7' and counted_quantity is null)$q$, :cH)),
  '1', 'H1 the charter staff member''s write to the hidden line changes no row and raises nothing (it stays blank)');
select is(pg_temp.try(:stfC, format($q$with u as (update public.cycle_count_lines set counted_quantity = 3, counted_by = 'f1453600-0000-4000-8000-0000000000a3', counted_at = now()
                                    where cycle_count_id = %L and item_id = 'f1453600-0000-4000-8000-0000000000f7' returning 1) select count(*)::text from u$q$, :cH)),
  '0', 'H1 (the same write, its row count: 0)');

-- ══ R. Frozen membership, recording, the assignee pre-check ════════════════
update public.inventory_items set quantity_on_hand = 14 where id = :b1;
select is(pg_temp.lines_of((select (v->>'cycleCountId')::uuid from f14_keep where name = 'i1a')),
  'b1=4,p1=9,p2=0,x6=9.5,x7=3', 'R1 after 10 more workbooks arrive, the started count still holds the workbook');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10'), null, 'select pg_temp.lines_of(pg_temp.newest())'),
  'p1=9,p2=0,x6=9.5,x7=3', 'R1 a new under-10 count leaves the workbook out');
select is(pg_temp.keep(:mgr, format($q$select (public.assign_cycle_count(%L, 'f1453600-0000-4000-8000-0000000000a2')).assigned_to::text$q$,
                                   (select v->>'cycleCountId' from f14_keep where name = 'i1a'))),
  'f1453600-0000-4000-8000-0000000000a2', 'R2 the filtered count is assigned to staff');
select is(pg_temp.try(:stf, format($q$with u as (update public.cycle_count_lines set counted_quantity = 0, counted_by = 'f1453600-0000-4000-8000-0000000000a2', counted_at = now()
                                    where cycle_count_id = %L and item_id = 'f1453600-0000-4000-8000-0000000000d4' returning 1) select count(*)::text from u$q$,
                                   (select v->>'cycleCountId' from f14_keep where name = 'i1a')), null,
            format($q$select string_agg(pg_temp.lbl(item_id) || '=' || coalesce(trim_scale(counted_quantity)::text, 'blank'), ',' order by pg_temp.lbl(item_id) collate "C")
                       from public.cycle_count_lines where cycle_count_id = %L and item_id in ('f1453600-0000-4000-8000-0000000000d1', 'f1453600-0000-4000-8000-0000000000d4')$q$,
                   (select v->>'cycleCountId' from f14_keep where name = 'i1a'))),
  'b1=blank,p2=0', 'R2 the assignee records a physical zero; an untouched line stays blank');
select is(pg_temp.try(:mgr, $$select coalesce(public.cycle_count_assignee_block(p_organization_id => 'f1453600-0000-4000-8000-00000000000a',
            p_user_id => 'f1453600-0000-4000-8000-0000000000a5', p_count_id => null,
            p_warehouse_ids => array['f1453600-0000-4000-8000-0000000000c1']::uuid[], p_unwarehoused => false), 'null')$$),
  'view_only', 'A1 the pre-check by argument name: a viewer cannot be the counter');
select is(pg_temp.try(:mgr, $$select coalesce(public.cycle_count_assignee_block(p_organization_id => 'f1453600-0000-4000-8000-00000000000a',
            p_user_id => 'f1453600-0000-4000-8000-0000000000a2', p_count_id => null,
            p_warehouse_ids => array['f1453600-0000-4000-8000-0000000000c1']::uuid[], p_unwarehoused => false), 'null')$$),
  'null', 'A1 the staff member of Warehouse A can');

-- ══ L. More than 1,000 matches ═════════════════════════════════════════════
select is(pg_temp.try(:mgr, format($q$select ((%s)::jsonb - 'rows')::text$q$, substr(pg_temp.pv('both', '10', 0, 25, 'f1453600-0000-4000-8000-0000000000c3'), 8))),
  '{"books": 250, "items": 1000, "total": 1250, "offset": 0, "pageSize": 25, "maxOffset": 100000}',
  'L1 the preview of 1,250 matches counts them all');
select is(pg_temp.try(:mgr, pg_temp.st('both', '10', null, 'f1453600-0000-4000-8000-0000000000c3'), null,
            $$select (select count(*)::text || '/' || count(distinct item_id)::text from public.cycle_count_lines where cycle_count_id = pg_temp.newest())$$),
  '1250/1250', 'L1 the start saves all 1,250 lines, each once');
select is(pg_temp.try(:mgr, format($q$select (%s)::jsonb->>'lineCount'$q$, substr(pg_temp.st('both', '5', null, 'f1453600-0000-4000-8000-0000000000c3'), 8))),
  '555', 'L2 under 5 in DC-BIG: the records at 1 to 4 (555 of 1,250)');

select * from finish();
rollback;
