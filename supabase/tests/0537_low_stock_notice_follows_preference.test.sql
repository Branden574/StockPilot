-- supabase/tests/0537_low_stock_notice_follows_preference.test.sql
-- pgTAP proof for migration 0537 (docket N96).
--
-- The Low / out of stock switch in Settings > Notifications (push_low_stock)
-- was read by nothing. Since 0537 _notify_low_stock skips a recipient who
-- turned it off; everyone else is told exactly as before. The push to the phone
-- follows the notice row, so no row means no push.
--
--   D1  No preferences row at all: told (the default stays on).
--   D2  A preferences row with every switch at its default: told.
--   O1  A preferences row with Low / out of stock off: told nothing about a
--       low-stock crossing.
--   O2  The same member, told nothing about an out-of-stock notice either.
--   X1  Other switches off (PO status, New order requests) with Low / out of
--       stock left on: still told (the other preferences do not decide this).
--   X2  Turning Low / out of stock off changes no other preference column.
--   R1  Staff and viewers were never recipients, switch on or off.
--   R2  A member who turns the switch off, then on again, is told again.
--   N1  Titles, bodies, links and metadata of the notices that are sent are
--       the ones 0520 wrote.
--   S1  The function keeps its shape (returns trigger, SECURITY DEFINER,
--       search_path public, owner postgres, EXECUTE for the owner and the
--       service role only).
--   S2  The body is 0520's body plus the preference check, nothing else
--       (md5 of the body; md5 of the body without the check).
--
-- Made-up data only. Namespace 05370000. begin/rollback: nothing leaks.

begin;

select plan(13);

\set org   '\'05370000-0000-0000-0000-00000000000a\''
\set own   '\'05370000-0000-0000-0000-0000000000a0\''
\set adm   '\'05370000-0000-0000-0000-0000000000a1\''
\set mgr   '\'05370000-0000-0000-0000-0000000000a2\''
\set mgr2  '\'05370000-0000-0000-0000-0000000000a3\''
\set stf   '\'05370000-0000-0000-0000-0000000000a4\''
\set vwr   '\'05370000-0000-0000-0000-0000000000a5\''
\set wh    '\'05370000-0000-0000-0000-0000000000d1\''
\set itLow '\'05370000-0000-0000-0000-0000000000e1\''
\set itOut '\'05370000-0000-0000-0000-0000000000e2\''
\set itPlain '\'05370000-0000-0000-0000-0000000000e3\''

insert into auth.users (id, email, raw_user_meta_data)
  values (:own,  'owner-0537@test.local',    '{}'::jsonb),
         (:adm,  'admin-0537@test.local',    '{}'::jsonb),
         (:mgr,  'manager-0537@test.local',  '{}'::jsonb),
         (:mgr2, 'manager2-0537@test.local', '{}'::jsonb),
         (:stf,  'staff-0537@test.local',    '{}'::jsonb),
         (:vwr,  'viewer-0537@test.local',   '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug)
  values (:org, 'Low Stock Pref Org 0537', 'low-stock-pref-0537')
  on conflict (id) do nothing;
insert into public.organization_members (organization_id, user_id, role, accepted_at)
  values (:org, :own,  'owner',   now()),
         (:org, :adm,  'admin',   now()),
         (:org, :mgr,  'manager', now()),
         (:org, :mgr2, 'manager', now()),
         (:org, :stf,  'staff',   now()),
         (:org, :vwr,  'viewer',  now())
  on conflict do nothing;
insert into public.warehouses (id, organization_id, name, code, status)
  values (:wh, :org, 'Low Stock Pref WH 0537', 'WH-LS37', 'active')
  on conflict (id) do nothing;
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, reorder_point, status, tracking_type, is_bundle)
  values
    (:itLow, :org, :wh, 'LOW-0537', 'Trail Cones 0537',  10, 5, 'active', 'none', false),
    (:itOut, :org, :wh, 'OUT-0537', 'Relay Batons 0537', 10, 5, 'active', 'none', false),
    (:itPlain, :org, :wh, 'PLAIN-0537', 'Whistles 0537', 2, 0, 'active', 'none', false)
  on conflict (id) do nothing;

-- Preferences: owner has no row; admin has a row at the defaults; manager
-- turned Low / out of stock off; manager 2 turned two other switches off;
-- staff has the switch on (and was never a recipient).
delete from public.notification_preferences where user_id in (:own, :adm, :mgr, :mgr2, :stf, :vwr);
insert into public.notification_preferences (user_id) values (:adm);
insert into public.notification_preferences (user_id, push_low_stock) values (:mgr, false);
insert into public.notification_preferences (user_id, push_po_status, push_order_request_created)
  values (:mgr2, false, false);
insert into public.notification_preferences (user_id, push_low_stock) values (:stf, true);

-- Who was told about an item, by notice type, as sorted role names.
create function pg_temp.told(p_item uuid, p_type text)
returns text language sql as $$
  select coalesce(
    (select string_agg(om.role::text || '/' || right(n.user_id::text, 2), ',' order by om.role::text, n.user_id::text)
       from public.notifications n
       join public.organization_members om
         on om.organization_id = n.organization_id and om.user_id = n.user_id
      where n.metadata->>'item_id' = p_item::text and n.type = p_type),
    'nobody');
$$;

-- Crossing below the reorder point.
update public.inventory_items set quantity_on_hand = 4 where id = :itLow;

select is(pg_temp.told(:itLow, 'inventory.low_stock') ~ 'owner/a0', true,
  'D1: an owner with no preferences row is told');
select is(pg_temp.told(:itLow, 'inventory.low_stock') ~ 'admin/a1', true,
  'D2: an admin whose preferences are all at their defaults is told');
select is(pg_temp.told(:itLow, 'inventory.low_stock'),
  'admin/a1,manager/a3,owner/a0',
  'O1: the manager who turned Low / out of stock off is not told about the crossing; the others are');
select is(pg_temp.told(:itLow, 'inventory.low_stock') ~ 'manager/a3', true,
  'X1: a manager who turned PO status and New order requests off is still told (other switches do not decide this)');

-- Straight to zero, from above the reorder point.
update public.inventory_items set quantity_on_hand = 0 where id = :itOut;
select is(pg_temp.told(:itOut, 'inventory.out_of_stock'),
  'admin/a1,manager/a3,owner/a0',
  'O2: the same manager is not told that an item is out of stock either');

-- The second out-of-stock path (arm 2 of the function): an item with no
-- reorder point going from above zero to zero.
update public.inventory_items set quantity_on_hand = 0 where id = :itPlain;
select is(pg_temp.told(:itPlain, 'inventory.out_of_stock'),
  'admin/a1,manager/a3,owner/a0',
  'O3: out of stock on an item with no reorder point (the second path): the manager with the switch off is still not told');

select is(
  (select push_low_stock::text || '|' || push_po_status::text || '|' || push_order_request_created::text
          || '|' || push_cycle_count::text || '|' || push_item_auto_archived::text
     from public.notification_preferences where user_id = :mgr),
  'false|true|true|true|true',
  'X2: the switch being off leaves every other preference of that member as it was');

select is(
  (select count(*)::int from public.notifications n
    where n.organization_id = :org and n.user_id in (:stf, :vwr)),
  0,
  'R1: staff and viewers were told nothing, switch on or off');

-- Turn it back on: told again about the next crossing.
update public.notification_preferences set push_low_stock = true where user_id = :mgr;
update public.inventory_items set quantity_on_hand = 10 where id = :itLow;
update public.inventory_items set quantity_on_hand = 4 where id = :itLow;
select is(
  (select count(*)::int from public.notifications n
    where n.user_id = :mgr and n.type = 'inventory.low_stock' and n.metadata->>'item_id' = :itLow::text),
  1,
  'R2: after the switch is turned on again the manager is told about the next crossing');

select is(
  (select n.title || ' / ' || n.body || ' / ' || n.link || ' / ' || (n.metadata - 'item_id')::text
     from public.notifications n
    where n.user_id = :own and n.type = 'inventory.low_stock' and n.metadata->>'item_id' = :itLow::text
    order by n.created_at limit 1),
  'Trail Cones 0537 is below reorder point / On hand 4.0000 / reorder at 5.0000. / '
  || '/dashboard/inventory?stock=low&type=all / {"sku": "LOW-0537", "reorder_point": 5.0000, "quantity_on_hand": 4.0000}',
  'N1: the notice that is sent reads as it did before');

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
  (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public._notify_low_stock()')),
  'dfe3c08bcf96da89cbb97dadcdc98198',
  'S2a: the body is the one 0537 states');

-- Without the check (and its comment), and with whitespace collapsed (the
-- block sits two spaces deeper than 0520's insert), the body is 0520's.
select is(
  (select md5(regexp_replace(
            replace(replace(p.prosrc,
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
  'fd66c5eb6823b8a1d6fac5c1860efb1b',
  'S2b: without the preference check the body is 0520''s body (whitespace aside)');

select * from finish();
rollback;
