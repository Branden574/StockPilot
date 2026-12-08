-- Handing out the last pre-assembled kit no longer sends an out-of-stock
-- notice for the kit's own stock item (docket B101).
--
-- ── WHAT A PERSON SAW ──────────────────────────────────────────────────────
-- A bundle that is assembled ahead of time keeps its finished kits on an
-- item of its own: assemble_bundle creates it (is_bundle true, named after
-- the bundle), adds to it on every assembly, and distribute_bundle takes
-- from it before it draws components. When a hand-out took the last finished
-- kit, that item went from 1 to 0, and the stock notice trigger treated it as
-- any item: every owner, admin and manager of the organization got
-- "<bundle name> is out of stock / Quantity dropped to 0. Consider
-- restocking." in the app, and a push on each of their phones. Nobody
-- restocks that item: it is refilled by assembling kits, and a bundle that
-- cannot be built already has its own notice (_notify_bundle_shortage).
--
-- ── WHAT THIS DOES ─────────────────────────────────────────────────────────
-- public._notify_low_stock() (the function behind
-- trg_inventory_items_low_stock, last written by 0091) returns at once for a
-- kit item. No notification row is written for it, so no push is sent for it
-- either (pushes follow notification rows). Both of the
-- function's notices are covered: "is out of stock" and "is below reorder
-- point" (a bundle's own item is created with reorder point 0, so the second
-- could only follow someone editing that item's reorder point).
-- The rest of the body is 0091's byte for byte: every other item is told
-- about exactly as before, to the same people, with the same title, body,
-- link and metadata. The components a kit is built from are ordinary items
-- and keep their notices.
-- A kit item is the one a bundle points at: its is_bundle is true (0040, the
-- column the counts, the order catalog, purchase orders and the item search
-- use) and a row of bundles names it in phantom_item_id (set only by
-- assembling kits, 0404). The flag alone is not enough: an item with
-- is_bundle true that no bundle points at is told about like any other
-- item. Never recognised by its SKU text.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: the function is the one this file was proven against
--      (0091's body, SECURITY DEFINER, search_path public, owner postgres,
--      run by the owner and service_role only), the trigger on
--      inventory_items still calls it and is on, is_bundle is the NOT
--      NULL boolean it has been since 0040, and bundles.phantom_item_id is a
--      uuid.
--   1. The function restated with the one added block. Same name, no
--      arguments, returns trigger, plpgsql, SECURITY DEFINER, search_path
--      public. CREATE OR REPLACE keeps the owner and the EXECUTE list; the
--      list is stated again all the same (nothing for PUBLIC, anon or
--      authenticated; service_role keeps it). A comment is added.
--   2. Post-check: the new body, and the same security mode, search_path,
--      owner and EXECUTE list as before.
-- Applied as one transaction (the CLI runs each migration file as one). No
-- row is written, changed or removed: notices already sent stay as they are.
-- No table, column, policy, trigger, view or sequence is created, dropped or
-- changed; the trigger itself is not touched.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- CREATE OR REPLACE FUNCTION, REVOKE, GRANT and COMMENT on a function write
-- the catalogs only, and the two checks read only the catalogs. The file
-- takes no lock on any table outside the catalogs, so it has no lock
-- prelude: it never queues behind (or in front of) a reader or writer of
-- items, stock, bundles or notifications. A stock write in flight finishes
-- with the body it started with; the next one runs the new body.
-- scripts/db-concurrency/0520_migration_lock_footprint.sh proves both on the
-- local stack. lock_timeout 900ms bounds anything unforeseen.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint b101_preflight (drift or a second run: nothing
-- applied) or 55000 hint b101_postcheck (nothing applied). Never 40001 or
-- 40P01. The function raises nothing new.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Database only. No web or phone build reads or calls this function, so
-- nothing else ships with it and the order does not matter.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration that restates 0091's body (this file's body without
-- the marked block) and drops the comment. The migration stays recorded as
-- applied.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_b101$
declare
  v_bad text := '';
  r     record;
begin
  select p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
         pg_get_userbyid(p.proowner) as owner,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
    into r
    from (select 1) one
    left join pg_proc p on p.oid = to_regprocedure('public._notify_low_stock()');
  if r.poid is null then
    v_bad := v_bad || ' public._notify_low_stock() missing;';
  else
    if r.got <> '0cbdea25e2210e1202876f038156dba7' or r.owner <> 'postgres' or not r.prosecdef
       or r.proconfig is distinct from array['search_path=public'] then
      v_bad := v_bad || format(' public._notify_low_stock() drifted (md5 %s, definer %s, owner %s, settings %s);',
                               r.got, r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'));
    end if;
    if r.roles is distinct from 'postgres,service_role' then
      v_bad := v_bad || format(' public._notify_low_stock() may be run by %s, not by the expected roles;',
                               coalesce(r.roles, 'nobody'));
    end if;
  end if;

  -- The trigger that runs it: on inventory_items, calling this function, on.
  if not exists (
       select 1 from pg_trigger t
        where t.tgrelid = 'public.inventory_items'::regclass
          and t.tgname = 'trg_inventory_items_low_stock'
          and not t.tgisinternal
          and t.tgfoid = to_regprocedure('public._notify_low_stock()')
          and t.tgenabled = 'O') then
    v_bad := v_bad || ' trg_inventory_items_low_stock is missing, calls another function or is not in its normal (O) state;';
  end if;

  -- The columns the added block reads.
  if not exists (
       select 1 from pg_attribute a
        where a.attrelid = 'public.bundles'::regclass
          and a.attname = 'phantom_item_id' and not a.attisdropped
          and a.atttypid = 'uuid'::regtype) then
    v_bad := v_bad || ' bundles.phantom_item_id is not a uuid;';
  end if;
  if not exists (
       select 1 from pg_attribute a
        where a.attrelid = 'public.inventory_items'::regclass
          and a.attname = 'is_bundle' and not a.attisdropped
          and a.atttypid = 'boolean'::regtype and a.attnotnull) then
    v_bad := v_bad || ' inventory_items.is_bundle is not a NOT NULL boolean;';
  end if;

  if v_bad <> '' then
    raise exception 'b101_preflight:%', v_bad using errcode = '55000', hint = 'b101_preflight';
  end if;
end
$pre_b101$;

-- ═══ 1. The stock notice function ══════════════════════════════════════════
-- _notify_low_stock: restated from 0091_low_stock_out_of_stock_crossing.sql
-- with the first block added; md5(prosrc)
-- 0cbdea25e2210e1202876f038156dba7 -> 04ec21b785abd151ce61c3985e6418d3.
create or replace function public._notify_low_stock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  rec record;
  link_url text;
  notif_title text;
  notif_body text;
  notif_type text;
  fire boolean := false;
begin
  -- A kit item is the one a bundle points at (bundles.phantom_item_id: the row
  -- its pre-assembled kits are counted on); the is_bundle flag alone is not
  -- enough. It is not stock anyone reorders: no notice when it runs low or out.
  if coalesce(new.is_bundle, false) then
    if exists (select 1 from public.bundles b where b.phantom_item_id = new.id) then
      return new;
    end if;
  end if;

  -- Arm 1: low-stock crossing.
  --   reorder_point is set (> 0)
  --   AND previously at or above reorder
  --   AND now below reorder
  if new.reorder_point is not null
     and new.reorder_point > 0
     and old.quantity_on_hand >= new.reorder_point
     and new.quantity_on_hand <  new.reorder_point then
    fire := true;
    if new.quantity_on_hand <= 0 then
      notif_type  := 'inventory.out_of_stock';
      link_url    := '/dashboard/inventory?stock=out&type=all';
      notif_title := new.name || ' is out of stock';
      notif_body  := 'Quantity dropped to 0. Consider restocking.';
    else
      notif_type  := 'inventory.low_stock';
      link_url    := '/dashboard/inventory?stock=low&type=all';
      notif_title := new.name || ' is below reorder point';
      notif_body  := 'On hand ' || new.quantity_on_hand::text ||
                     ' / reorder at ' || new.reorder_point::text || '.';
    end if;
  -- Arm 2: out-of-stock crossing while already below reorder (or with
  -- no reorder_point set). Fires when on-hand transitions strictly
  -- positive -> zero or negative.
  elsif old.quantity_on_hand > 0
     and new.quantity_on_hand <= 0 then
    fire := true;
    notif_type  := 'inventory.out_of_stock';
    link_url    := '/dashboard/inventory?stock=out&type=all';
    notif_title := new.name || ' is out of stock';
    notif_body  := 'Quantity dropped to 0. Consider restocking.';
  end if;

  if not fire then
    return new;
  end if;

  for rec in select user_id from public._notify_recipients(new.organization_id) loop
    insert into public.notifications (
      organization_id, user_id, type, title, body, link, metadata
    ) values (
      new.organization_id,
      rec.user_id,
      notif_type,
      notif_title,
      notif_body,
      link_url,
      jsonb_build_object(
        'item_id', new.id,
        'sku', new.sku,
        'quantity_on_hand', new.quantity_on_hand,
        'reorder_point', new.reorder_point
      )
    );
  end loop;
  return new;
end;
$$;

-- CREATE OR REPLACE keeps the EXECUTE list; stated again.
revoke all on function public._notify_low_stock() from public, anon, authenticated;
grant execute on function public._notify_low_stock() to service_role;

comment on function public._notify_low_stock() is
  'Trigger function of trg_inventory_items_low_stock (inventory_items, after an update of quantity_on_hand or '
  'reorder_point). Writes one notification for each of the organization''s owners, admins and managers '
  '(_notify_recipients) when an item crosses below its reorder point (inventory.low_stock, or '
  'inventory.out_of_stock when it lands on zero) or goes from above zero to zero (inventory.out_of_stock); only '
  'the crossing is told, not later changes below it. Since 0520 (docket B101) a kit item is left out: an item '
  'with is_bundle true that a bundle points at (bundles.phantom_item_id, the row its pre-assembled kits are '
  'counted on), so handing out the last kit tells nobody that item is out of stock. The flag alone is not '
  'enough. SECURITY DEFINER, search_path public, EXECUTE to service_role only (0329).';

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $post_b101$
declare
  v_bad text := '';
  r     record;
begin
  select md5(p.prosrc) as got, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
    into r
    from pg_proc p where p.oid = to_regprocedure('public._notify_low_stock()');
  if r.got is distinct from '04ec21b785abd151ce61c3985e6418d3' then
    v_bad := v_bad || format(' the body is not the one this file states (md5 %s);', coalesce(r.got, 'none'));
  end if;
  if r.owner is distinct from 'postgres' or r.prosecdef is not true
     or r.proconfig is distinct from array['search_path=public'] then
    v_bad := v_bad || format(' definer %s, owner %s, settings %s;', r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'));
  end if;
  if r.roles is distinct from 'postgres,service_role' then
    v_bad := v_bad || format(' may be run by %s, expected postgres,service_role;', coalesce(r.roles, 'nobody'));
  end if;
  if v_bad <> '' then
    raise exception 'b101_postcheck:%', v_bad using errcode = '55000', hint = 'b101_postcheck';
  end if;
end
$post_b101$;

reset lock_timeout;
