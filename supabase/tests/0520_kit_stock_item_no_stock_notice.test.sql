-- supabase/tests/0520_kit_stock_item_no_stock_notice.test.sql
-- Re-pinned by n96-low-stock-pref (0537): the md5(prosrc) pin of _notify_low_stock 04ec21b7->dfe3c08b moved (S3, the stripped-body part too); the added preference check is stripped before the 0091 comparison.
-- pgTAP proof for migration 0520 (docket B101).
--
-- A bundle that is assembled ahead of time keeps its finished kits on an item
-- of its own (is_bundle). Handing out the last finished kit took that item
-- from 1 to 0, and every owner, admin and manager was told "<bundle name> is
-- out of stock", in the app and by push. Since 0520 the stock notice trigger
-- leaves a kit item out; every other item is told about exactly as before.
-- A kit item is the one a bundle points at (bundles.phantom_item_id); the
-- is_bundle flag alone is not enough.
--
--   P1-P7  Ordinary items, pinned as they were before 0520 (these pass on
--          0091's function too): no notice above the reorder point; one
--          "is below reorder point" for each owner, admin and manager on the
--          crossing, with its exact title, body, link and metadata; nothing
--          more for later changes below it; one "is out of stock" each on
--          reaching zero; a drop from above the reorder point straight to
--          zero is told once, as out of stock; an item with no reorder point
--          is told when it reaches zero.
--   K1-K3  A kit item (is_bundle, and a bundle points at it): reaching zero,
--          crossing below a reorder point someone gave it, and reaching zero
--          from there write no row.
--   K4-K9  The real path: assembling the one kit the components allow tells
--          the owners, admins and managers that the used-up component is out
--          of stock (an ordinary item, as before) and nothing about the kit's
--          own item; handing that kit out takes the kit's item from 1 to 0
--          and writes no row for it.
--   F1     An item with is_bundle true that no bundle points at is told about
--          like any other item when it reaches zero.
--   Z1     Staff and viewers were told nothing, by any step.
--   Z2     Eighteen notices in all: six (P2, P4, P6, P7, K5, F1), three
--          people each; none for a kit item.
--   S1-S3  The function keeps its shape (returns trigger, SECURITY DEFINER,
--          search_path public, owner postgres, run by the owner and the
--          service role only); the trigger is the one it was and is on; the
--          body is 0091's text with the one added block and nothing else.
--
-- On the function as 0091 left it, K1, K2, K3, K9, Z2 and S3 fail and every
-- other line passes; with a skip on the flag alone, F1, Z2 and S3 fail (both
-- run on a local scratch stack).
--
-- Made-up data only. Namespace 05200000. begin/rollback: nothing leaks.

begin;

select plan(22);

\set org      '\'05200000-0000-0000-0000-00000000000a\''
\set own      '\'05200000-0000-0000-0000-0000000000a0\''
\set adm      '\'05200000-0000-0000-0000-0000000000a1\''
\set mgr      '\'05200000-0000-0000-0000-0000000000a2\''
\set stf      '\'05200000-0000-0000-0000-0000000000a3\''
\set vwr      '\'05200000-0000-0000-0000-0000000000a4\''
\set wh       '\'05200000-0000-0000-0000-0000000000d1\''
\set rack     '\'05200000-0000-0000-0000-0000000000c1\''
\set itLow    '\'05200000-0000-0000-0000-0000000000e1\''
\set itDirect '\'05200000-0000-0000-0000-0000000000e2\''
\set itPlain  '\'05200000-0000-0000-0000-0000000000e3\''
\set kitZero  '\'05200000-0000-0000-0000-0000000000e4\''
\set kitLow   '\'05200000-0000-0000-0000-0000000000e5\''
\set flagged  '\'05200000-0000-0000-0000-0000000000e8\''
\set bnZero   '\'05200000-0000-0000-0000-0000000000f2\''
\set bnLow    '\'05200000-0000-0000-0000-0000000000f3\''
\set compA    '\'05200000-0000-0000-0000-0000000000e6\''
\set compB    '\'05200000-0000-0000-0000-0000000000e7\''
\set bundle   '\'05200000-0000-0000-0000-0000000000f1\''

-- ── Fixtures ───────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
  values (:own, 'owner-0520@test.local',   '{}'::jsonb),
         (:adm, 'admin-0520@test.local',   '{}'::jsonb),
         (:mgr, 'manager-0520@test.local', '{}'::jsonb),
         (:stf, 'staff-0520@test.local',   '{}'::jsonb),
         (:vwr, 'viewer-0520@test.local',  '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug)
  values (:org, 'Kit Notice Org 0520', 'kit-notice-0520')
  on conflict (id) do nothing;
insert into public.organization_members (organization_id, user_id, role, accepted_at)
  values (:org, :own, 'owner',   now()),
         (:org, :adm, 'admin',   now()),
         (:org, :mgr, 'manager', now()),
         (:org, :stf, 'staff',   now()),
         (:org, :vwr, 'viewer',  now())
  on conflict do nothing;
insert into public.warehouses (id, organization_id, name, code, status)
  values (:wh, :org, 'Kit Notice WH 0520', 'WH-KN20', 'active')
  on conflict (id) do nothing;
insert into public.locations (id, organization_id, warehouse_id, name, type, kind)
  values (:rack, :org, :wh, 'Rack K-01 0520', 'bin', 'rack')
  on conflict (id) do nothing;

-- Ordinary items, two kit items (their bundles follow), two components, and
-- one item that carries the flag with no bundle pointing at it.
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, reorder_point, status, tracking_type, is_bundle)
  values
    (:itLow,    :org, :wh, 'LOW-0520',    'Trail Cones 0520',   10, 5, 'active', 'none', false),
    (:itDirect, :org, :wh, 'DIRECT-0520', 'Relay Batons 0520',  10, 5, 'active', 'none', false),
    (:itPlain,  :org, :wh, 'PLAIN-0520',  'Whistles 0520',       2, 0, 'active', 'none', false),
    (:kitZero,  :org, :wh, 'KITZ-0520',   'Picnic Kit 0520',     1, 0, 'active', 'none', true),
    (:kitLow,   :org, :wh, 'KITL-0520',   'Camp Kit 0520',      10, 5, 'active', 'none', true),
    (:compA,    :org, :wh, 'COMP-A-0520', 'Water Bottle 0520',   2, 0, 'active', 'none', false),
    (:compB,    :org, :wh, 'COMP-B-0520', 'Snack Pack 0520',     5, 0, 'active', 'none', false),
    (:flagged,  :org, :wh, 'FLAG-0520',   'Lanyards 0520',       1, 0, 'active', 'none', true)
  on conflict (id) do nothing;

-- The two kit items are their bundles' own: each bundle points at its item,
-- as it does after its first assembly (written here as the test's owner role;
-- K4 to K9 go through assemble_bundle itself).
insert into public.bundles (id, organization_id, name, sku, is_active, preassembly_enabled, phantom_item_id)
  values (:bnZero, :org, 'Picnic Kit 0520', 'BNDL-PK20', true, true, :kitZero),
         (:bnLow,  :org, 'Camp Kit 0520',   'BNDL-CK20', true, true, :kitLow)
  on conflict (id) do nothing;

-- The components sit on the rack, where assembly draws them from.
delete from public.item_stock_levels where item_id in (:compA, :compB);
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity)
  values (:org, :compA, :rack, 2), (:org, :compB, :rack, 5)
  on conflict (item_id, location_id) do nothing;

-- 1 kit = 2 x Water Bottle + 1 x Snack Pack: the stock allows exactly one.
insert into public.bundles (id, organization_id, name, sku, is_active, preassembly_enabled)
  values (:bundle, :org, 'Field Day Kit 0520', 'BNDL-FD20', true, true)
  on conflict (id) do nothing;
insert into public.bundle_components (bundle_id, item_id, quantity, is_optional)
  values (:bundle, :compA, 2, false), (:bundle, :compB, 1, false)
  on conflict do nothing;

-- Who was told what about an item, for one notice type: how many rows, the
-- roles they went to, and the one title / body / link / metadata they share
-- (the item id left out of the metadata to keep the line short).
create function pg_temp.told(p_item uuid, p_type text)
returns text language sql as $$
  select coalesce(
    (select count(*)::text || ' to ' || string_agg(om.role::text, ',' order by om.role::text) || ': '
            || string_agg(distinct n.title || ' / ' || n.body || ' / ' || n.link || ' / '
                                   || (n.metadata - 'item_id')::text, ' ## ')
       from public.notifications n
       join public.organization_members om
         on om.organization_id = n.organization_id and om.user_id = n.user_id
      where n.metadata->>'item_id' = p_item::text
        and n.type = p_type),
    'nobody');
$$;

-- Every notice row about an item, counted by type.
create function pg_temp.rows_about(p_item uuid)
returns text language sql as $$
  select coalesce(
    (select string_agg(t.type || '=' || t.n, ',' order by t.type)
       from (select n.type, count(*) as n
               from public.notifications n
              where n.metadata->>'item_id' = p_item::text
              group by n.type) t),
    'none');
$$;

-- ── P. Ordinary items: as before ───────────────────────────────────────────
update public.inventory_items set quantity_on_hand = 6 where id = :itLow;
select is(pg_temp.rows_about(:itLow), 'none',
  'P1: an item still above its reorder point: nobody is told');

update public.inventory_items set quantity_on_hand = 4 where id = :itLow;
select is(pg_temp.told(:itLow, 'inventory.low_stock'),
  '3 to admin,manager,owner: Trail Cones 0520 is below reorder point / On hand 4.0000 / reorder at 5.0000. / '
  || '/dashboard/inventory?stock=low&type=all / {"sku": "LOW-0520", "reorder_point": 5.0000, "quantity_on_hand": 4.0000}',
  'P2: an item crossing below its reorder point: each owner, admin and manager gets one "is below reorder point"');

update public.inventory_items set quantity_on_hand = 3 where id = :itLow;
select is(pg_temp.rows_about(:itLow), 'inventory.low_stock=3',
  'P3: a further drop below the reorder point: nothing more is sent');

update public.inventory_items set quantity_on_hand = 0 where id = :itLow;
select is(pg_temp.told(:itLow, 'inventory.out_of_stock'),
  '3 to admin,manager,owner: Trail Cones 0520 is out of stock / Quantity dropped to 0. Consider restocking. / '
  || '/dashboard/inventory?stock=out&type=all / {"sku": "LOW-0520", "reorder_point": 5.0000, "quantity_on_hand": 0.0000}',
  'P4: the same item reaching zero: each owner, admin and manager gets one "is out of stock"');

update public.inventory_items set quantity_on_hand = 0 where id = :itLow;
select is(pg_temp.rows_about(:itLow), 'inventory.low_stock=3,inventory.out_of_stock=3',
  'P5: an item saved again at zero: nothing more is sent');

update public.inventory_items set quantity_on_hand = 0 where id = :itDirect;
select is(pg_temp.told(:itDirect, 'inventory.out_of_stock') || ' | ' || pg_temp.rows_about(:itDirect),
  '3 to admin,manager,owner: Relay Batons 0520 is out of stock / Quantity dropped to 0. Consider restocking. / '
  || '/dashboard/inventory?stock=out&type=all / {"sku": "DIRECT-0520", "reorder_point": 5.0000, "quantity_on_hand": 0.0000}'
  || ' | inventory.out_of_stock=3',
  'P6: an item dropping from above its reorder point straight to zero: told once, as out of stock');

update public.inventory_items set quantity_on_hand = 0 where id = :itPlain;
select is(pg_temp.told(:itPlain, 'inventory.out_of_stock') || ' | ' || pg_temp.rows_about(:itPlain),
  '3 to admin,manager,owner: Whistles 0520 is out of stock / Quantity dropped to 0. Consider restocking. / '
  || '/dashboard/inventory?stock=out&type=all / {"sku": "PLAIN-0520", "reorder_point": 0.0000, "quantity_on_hand": 0.0000}'
  || ' | inventory.out_of_stock=3',
  'P7: an item with no reorder point reaching zero: each owner, admin and manager gets one "is out of stock"');

-- ── K. A kit item: nobody is told ──────────────────────────────────────────
update public.inventory_items set quantity_on_hand = 0 where id = :kitZero;
select is(pg_temp.rows_about(:kitZero), 'none',
  'K1: a kit item going from 1 to 0: no notice');

update public.inventory_items set quantity_on_hand = 4 where id = :kitLow;
select is(pg_temp.rows_about(:kitLow), 'none',
  'K2: a kit item crossing below a reorder point it was given: no notice');

update public.inventory_items set quantity_on_hand = 0 where id = :kitLow;
select is(pg_temp.rows_about(:kitLow), 'none',
  'K3: that item reaching zero: no notice');

-- The real path, as a manager: assemble the one kit, then hand it out.
set local "request.jwt.claim.sub" to '05200000-0000-0000-0000-0000000000a2';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select lives_ok(
  format($$select public.assemble_bundle(%L::uuid, 1, %L::uuid, 'one kit 0520')$$, :bundle, :wh),
  'K4: a manager assembles one Field Day Kit');
reset role;

select is(pg_temp.told(:compA, 'inventory.out_of_stock') || ' | ' || pg_temp.rows_about(:compA),
  '3 to admin,manager,owner: Water Bottle 0520 is out of stock / Quantity dropped to 0. Consider restocking. / '
  || '/dashboard/inventory?stock=out&type=all / {"sku": "COMP-A-0520", "reorder_point": 0.0000, "quantity_on_hand": 0.0000}'
  || ' | inventory.out_of_stock=3',
  'K5: the component the kit used up is an ordinary item: its "is out of stock" is sent as before');

select is(
  (select i.is_bundle::text || '|' || i.quantity_on_hand::text || '|' || pg_temp.rows_about(i.id)
     from public.bundles b join public.inventory_items i on i.id = b.phantom_item_id
    where b.id = :bundle),
  'true|1.0000|none',
  'K6: the kit now sits on the bundle''s own item (1 on hand), and nobody was told anything about that item');

set local "request.jwt.claim.sub" to '05200000-0000-0000-0000-0000000000a2';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select lives_ok(
  format($$select public.distribute_bundle(%L::uuid, 1, %L::uuid, false, null, 'last kit 0520')$$, :bundle, :wh),
  'K7: the manager hands out that one kit');
reset role;

select is(
  (select i.quantity_on_hand::text || '|' || (select c.quantity_on_hand::text from public.inventory_items c where c.id = :compB)
     from public.bundles b join public.inventory_items i on i.id = b.phantom_item_id
    where b.id = :bundle),
  '0.0000|4.0000',
  'K8: the hand-out took the finished kit (the bundle''s own item is at 0) and drew no component again');

select is(
  (select pg_temp.rows_about(b.phantom_item_id) from public.bundles b where b.id = :bundle),
  'none',
  'K9: handing out the last pre-assembled kit sends no "is out of stock" for the bundle''s own item');

-- ── F. The flag alone is not enough ────────────────────────────────────────
update public.inventory_items set quantity_on_hand = 0 where id = :flagged;
select is(pg_temp.told(:flagged, 'inventory.out_of_stock') || ' | ' || pg_temp.rows_about(:flagged),
  '3 to admin,manager,owner: Lanyards 0520 is out of stock / Quantity dropped to 0. Consider restocking. / '
  || '/dashboard/inventory?stock=out&type=all / {"sku": "FLAG-0520", "reorder_point": 0.0000, "quantity_on_hand": 0.0000}'
  || ' | inventory.out_of_stock=3',
  'F1: an item with is_bundle true that no bundle points at, reaching zero: its "is out of stock" is sent like any other item''s');

-- ── Z. Nobody else ─────────────────────────────────────────────────────────
select is(
  (select count(*)::int from public.notifications n
    where n.organization_id = :org and n.user_id in (:stf, :vwr)),
  0,
  'Z1: staff and viewers were told nothing by any of these steps');

select is(
  (select count(*)::int from public.notifications n where n.organization_id = :org),
  18,
  'Z2: eighteen notices in all: three people, six notices, none for a kit item');

-- ── S. The function and its trigger ────────────────────────────────────────
select is(
  (select p.prorettype::regtype::text || '|' || p.prosecdef::text || '|' || p.proconfig::text || '|'
          || pg_get_userbyid(p.proowner) || '|'
          || (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                                order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
                from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a)
     from pg_proc p where p.oid = to_regprocedure('public._notify_low_stock()')),
  'trigger|true|{search_path=public}|postgres|postgres,service_role',
  'S1: _notify_low_stock returns trigger, is SECURITY DEFINER with search_path public, owned by postgres, run by the owner and the service role only');

select is(
  (select md5(pg_get_triggerdef(t.oid)) || '|' || t.tgenabled::text || '|' || t.tgfoid::regprocedure::text
     from pg_trigger t
    where t.tgrelid = 'public.inventory_items'::regclass and t.tgname = 'trg_inventory_items_low_stock'),
  'f14efb7ef2b1fe92012db595bfe0fd2e|O|_notify_low_stock()',
  'S2: trg_inventory_items_low_stock is the trigger it was (after an update of quantity_on_hand or reorder_point), on, calling this function');

select is(
  (select md5(p.prosrc) || '|'
          || md5(regexp_replace(
               replace(replace(replace(p.prosrc,
                 E'  -- A kit item is the one a bundle points at (bundles.phantom_item_id: the row\n'
                 || E'  -- its pre-assembled kits are counted on); the is_bundle flag alone is not\n'
                 || E'  -- enough. It is not stock anyone reorders: no notice when it runs low or out.\n'
                 || E'  if coalesce(new.is_bundle, false) then\n'
                 || E'    if exists (select 1 from public.bundles b where b.phantom_item_id = new.id) then\n'
                 || E'      return new;\n'
                 || E'    end if;\n'
                 || E'  end if;\n'
                 || E'\n', ''),
                 E'    -- Per-user opt-out (0265 pattern) for the low / out of stock notice: a\n'
                 || E'    -- member who turned Low / out of stock off is skipped. A member with no\n'
                 || E'    -- preferences row, or with the switch on, is told as before. The push to\n'
                 || E'    -- the phone is sent for every row written, so no row is no push.\n'
                 || E'    if exists (\n'
                 || E'      select 1 from public.notification_preferences\n'
                 || E'      where user_id = rec.user_id and push_low_stock = true\n'
                 || E'    ) or not exists (\n'
                 || E'      select 1 from public.notification_preferences where user_id = rec.user_id\n'
                 || E'    ) then\n', ''),
                 E'    end if;\n  end loop;', E'  end loop;'),
               '\s+', ' ', 'g'))
     from pg_proc p where p.oid = to_regprocedure('public._notify_low_stock()')),
  'dfe3c08bcf96da89cbb97dadcdc98198|5dae9c194a411aa7ad93385cd853c20c',
  'S3: the body is the one 0537 states, and without 0520''s kit block and 0537''s preference check it is 0091''s body (whitespace aside)');

select * from finish();
rollback;
