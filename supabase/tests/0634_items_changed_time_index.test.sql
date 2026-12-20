-- supabase/tests/0634_items_changed_time_index.test.sql
-- pgTAP proof for migration 0634 (inventory_items_org_changed_idx).
--
-- The read it serves: the removal read of a changes-only phone sync
-- (apps/web/src/app/api/v1/mobile/snapshot/route.ts): the ids of items of one
-- organization, not kits, changed at or after the phone's cursor, INCLUDING
-- removed and archived rows. PostgREST issues it as
--   select id from public.inventory_items
--    where organization_id = $1 and is_bundle = $2 and updated_at >= $3
--    order by id limit $4 offset $5
-- Every other changed-time index on the table is limited to rows that are not
-- removed, so before 0634 the statement read the whole table.
--
-- What is asserted: (1) the index exists, is valid and has exactly the
-- expected definition: columns (organization_id, updated_at), in that order,
-- and NO predicate (a predicate on is_bundle would not be usable by a cached
-- generic plan, where the kit flag is a parameter; section 3 pins that);
-- (2) the older indexes that serve other reads are still there;
-- (3) the planner names the new index for the real statement, as the signed-in
-- role with row-level security in force, as a one-off plan and as a generic
-- plan. The plan assertions run with enable_seqscan off so that they do not
-- depend on table size or on the cost settings of the machine: they prove the
-- index CAN serve the statement and is what the planner picks over the other
-- indexes, not that a scan is slower on a test-sized table.
--
-- Made-up data only. Run via `supabase test db` after `supabase db reset`;
-- begin/rollback so nothing leaks.

begin;

select plan(14);

-- ══ 1. The index ═════════════════════════════════════════════════════════
select is(
  (select pg_get_indexdef(i.indexrelid)
     from pg_index i join pg_class c on c.oid = i.indexrelid
    where c.relname = 'inventory_items_org_changed_idx'
      and i.indrelid = 'public.inventory_items'::regclass),
  'CREATE INDEX inventory_items_org_changed_idx ON public.inventory_items USING btree (organization_id, updated_at)',
  '1: the index is on (organization_id, updated_at), in that order, btree, with no predicate');

select ok(
  coalesce((select i.indisvalid and i.indisready and i.indpred is null and not i.indisunique
     from pg_index i join pg_class c on c.oid = i.indexrelid
    where c.relname = 'inventory_items_org_changed_idx'), false),
  '2: the index is valid, ready, not unique and not partial');

select ok(
  coalesce((select obj_description(to_regclass('public.inventory_items_org_changed_idx'), 'pg_class') is not null), false),
  '3: the index carries a comment saying what it is for');

-- ══ 2. The older indexes are still there ═════════════════════════════════
select is(
  (select pg_get_indexdef('public.inventory_items_org_updated_idx'::regclass)),
  'CREATE INDEX inventory_items_org_updated_idx ON public.inventory_items USING btree (organization_id, updated_at DESC) WHERE ((deleted_at IS NULL) AND (status = ''active''::text))',
  '4: inventory_items_org_updated_idx is unchanged');
select is(
  (select pg_get_indexdef('public.inventory_items_org_type_updated_idx'::regclass)),
  'CREATE INDEX inventory_items_org_type_updated_idx ON public.inventory_items USING btree (organization_id, item_type, updated_at DESC) WHERE (deleted_at IS NULL)',
  '5: inventory_items_org_type_updated_idx is unchanged');
select is(
  (select pg_get_indexdef('public.inventory_items_org_type_status_updated_idx'::regclass)),
  'CREATE INDEX inventory_items_org_type_status_updated_idx ON public.inventory_items USING btree (organization_id, item_type, status, updated_at DESC) WHERE (deleted_at IS NULL)',
  '6: inventory_items_org_type_status_updated_idx is unchanged');
select is(
  (select pg_get_indexdef('public.inventory_items_is_bundle_idx'::regclass)),
  'CREATE INDEX inventory_items_is_bundle_idx ON public.inventory_items USING btree (organization_id) WHERE is_bundle',
  '7: inventory_items_is_bundle_idx is unchanged');
select is(
  (select pg_get_indexdef('public.inventory_items_pkey'::regclass)),
  'CREATE UNIQUE INDEX inventory_items_pkey ON public.inventory_items USING btree (id)',
  '8: the primary key index is unchanged');

-- ══ 3. The planner uses it for the real statement ════════════════════════
-- Fixtures (bulk, so triggers are off for the insert): 60 organizations of
-- 400 items each; one in 50 archived, one in 40 removed, one in 200 a kit;
-- items 0 to 3 of every 100 changed in the last two hours (among them
-- archived, removed and kit rows), the rest between 1 and 365 days ago.
set local session_replication_role = replica;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('0634a000-0000-0000-0000-0000000000a1', 'idx-owner@test.local', '{}'::jsonb, 'authenticated', 'authenticated')
  on conflict (id) do nothing;
insert into public.user_profiles (id, email, full_name, default_organization_id) values
  ('0634a000-0000-0000-0000-0000000000a1', 'idx-owner@test.local', 'Index Owner', '0634a000-0000-0000-0000-00000000000a')
  on conflict (id) do nothing;
-- Organization 'a' is the one read; 59 others fill the table, because a
-- cached generic plan weighs the primary key scan against the index by how
-- much of the table one organization is (a few large organizations make that
-- scan look cheap, which is not how the table is shaped).
insert into public.organizations (id, name, slug, plan, currency, mfa_policy)
select ('0634a000-0000-0000-0000-' || lpad(to_hex(g + 9), 12, '0'))::uuid, 'Index Org ' || g, 'index-org-0634-' || g, 'pro', 'USD', 'optional'
  from generate_series(1, 60) g;
insert into public.warehouses (id, organization_id, name, code)
select ('0634b000-0000-0000-0000-' || lpad(to_hex(g + 9), 12, '0'))::uuid,
       ('0634a000-0000-0000-0000-' || lpad(to_hex(g + 9), 12, '0'))::uuid, 'Main', 'W' || g
  from generate_series(1, 60) g;
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  ('0634a000-0000-0000-0000-00000000000a', '0634a000-0000-0000-0000-0000000000a1', 'owner', now());
insert into public.inventory_items
  (organization_id, sku, name, quantity_on_hand, reorder_point, status, created_at, updated_at,
   deleted_at, warehouse_id, item_type, is_bundle, archived_at)
select o.id, 'SKU-0634-' || g, 'Made-up item ' || g, 1, 0,
       case when g % 50 = 1 then 'archived' else 'active' end,
       u.upd - interval '30 days', u.upd,
       case when g % 40 = 2 then u.upd end,
       (select w.id from public.warehouses w where w.organization_id = o.id),
       'product', (g % 200 = 3),
       case when g % 50 = 1 then u.upd end
  from public.organizations o
  cross join generate_series(1, 400) g
  cross join lateral (select case when g % 100 in (0, 1, 2, 3) then now() - random() * interval '2 hours'
                                  else now() - (random() * 364 + 1) * interval '1 day' end as upd) u
 where o.slug like 'index-org-0634-%';
reset session_replication_role;
analyze public.inventory_items;

-- The statement exactly as the route's read renders it, with the three
-- bound values as parameters.
prepare removal_read(uuid, boolean, timestamptz, int, int) as
  select id from public.inventory_items
   where organization_id = $1 and is_bundle = $2 and updated_at >= $3
   order by id asc limit $4 offset $5;

set local enable_seqscan = off;

create function pg_temp.plan_text(p_sql text) returns text language plpgsql as $$
declare v json;
begin
  execute 'explain (format json) ' || p_sql into v;
  return v::text;
end $$;

-- superuser plan, one-off (custom) plan
select ok(
  position('"Index Name": "inventory_items_org_changed_idx"' in pg_temp.plan_text($q$ execute removal_read('0634a000-0000-0000-0000-00000000000a', false, now() - interval '3 hours', 1000, 0) $q$)) > 0,
  '9: the removal read is planned on the new index (custom plan)');

set local plan_cache_mode = force_generic_plan;
select ok(
  position('"Index Name": "inventory_items_org_changed_idx"' in pg_temp.plan_text($q$ execute removal_read('0634a000-0000-0000-0000-00000000000a', false, now() - interval '3 hours', 1000, 0) $q$)) > 0,
  '10: and when the kit flag is a parameter of a cached generic plan');
reset plan_cache_mode;

-- the signed-in role, row-level security in force
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"0634a000-0000-0000-0000-0000000000a1","role":"authenticated","aud":"authenticated","aal":"aal1"}', true);
select set_config('request.jwt.claim.sub', '0634a000-0000-0000-0000-0000000000a1', true);

select ok(
  position('"Index Name": "inventory_items_org_changed_idx"' in pg_temp.plan_text($q$ execute removal_read('0634a000-0000-0000-0000-00000000000a', false, now() - interval '3 hours', 1000, 0) $q$)) > 0,
  '11: as the signed-in role with row-level security in force (custom plan)');

set local plan_cache_mode = force_generic_plan;
select ok(
  position('"Index Name": "inventory_items_org_changed_idx"' in pg_temp.plan_text($q$ execute removal_read('0634a000-0000-0000-0000-00000000000a', false, now() - interval '3 hours', 1000, 0) $q$)) > 0,
  '12: as the signed-in role (generic plan)');
reset plan_cache_mode;

-- The fixture holds what the read is about: changed rows that are removed or
-- archived (the read must return them), and changed kits (it must not).
select ok(
  (select count(*) > 0 from public.inventory_items
    where organization_id = '0634a000-0000-0000-0000-00000000000a'
      and is_bundle = false and updated_at >= now() - interval '3 hours'
      and (deleted_at is not null or status = 'archived')),
  '13: the fixture has changed removed or archived rows inside the cursor window');

select ok(
  (select count(*) > 0 from public.inventory_items
    where organization_id = '0634a000-0000-0000-0000-00000000000a'
      and is_bundle and updated_at >= now() - interval '3 hours'),
  '14: and changed kits, which the read leaves out');

select * from finish();
rollback;
