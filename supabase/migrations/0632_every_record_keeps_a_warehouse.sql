-- 0632_every_record_keeps_a_warehouse.sql
-- Every inventory record keeps a warehouse, and a warehouse that still holds records cannot be deleted.
--
-- THE RULE
--   1. public.inventory_items.warehouse_id is NOT NULL.
--   2. The reference public.inventory_items_warehouse_id_fkey (inventory_items.warehouse_id to public.warehouses.id)
--      changes from ON DELETE SET NULL to ON DELETE NO ACTION. Name, column, match type (simple), update action
--      (no action), deferrability (not deferrable) and validation are kept. NO ACTION, not RESTRICT: it is checked
--      at the end of the statement, so ONE statement that removes an organization's records and warehouses together
--      (the organization delete) passes whatever order the cascade takes, while a delete of a warehouse that still
--      holds a record is refused (23503) and the record keeps its warehouse.
--   The second reference of the table, public.inventory_items_warehouse_charter_fk (warehouse_id, charter_id to
--   public.warehouse_charters, ON DELETE RESTRICT, ON UPDATE CASCADE), is not touched; the preflight and the
--   post-check both assert it as the migrations left it.
--
-- NO policy text, function body, trigger or grant is changed. The "warehouse is null" arms of the insert and update
-- rules (0559), of the guard trigger (0538) and of open_item_stock (0518) stay byte for byte as they are and can no
-- longer be reached.
-- WHAT CHANGES FOR A WRITER AT THE DATA LAYER
--   (a) No writer, the table owner and the service role included, can make a record with no warehouse or clear a
--       record's warehouse.
--   (b) A member whose role holds no write access to any warehouse (a viewer) and who was granted items:create by a
--       per-member override held exactly one insert at the data layer, the one with no warehouse. That member now
--       holds none.
--   (c) A warehouse that still holds a record cannot be deleted by any role.
-- Every create path of the app passes a warehouse it checked first, so no screen changes.
--
-- LOCKS AND WHY THE SHAPE IS PLAIN
--   * set lock_timeout = 900ms (below deadlock_timeout, 1 s): a wait for a lock fails the file whole, never a
--     deadlock.
--   * The lock prelude takes ACCESS EXCLUSIVE on inventory_items and on warehouses (changing a reference takes the
--     strongest lock on both tables it joins) with NOWAIT, retried (the 0589 pattern): the file never queues behind
--     a long reader, because a queued ACCESS EXCLUSIVE request would hold up every later reader of the table, and
--     taking the strongest mode at once avoids a lock upgrade half way. The locks last to the end of the migration's
--     one transaction (measured at about 20 ms on 50,000 records).
--   * NOT NULL is a plain SET NOT NULL, as every earlier one in this chain is (0358 and others). The "add a check not
--     valid, validate, set not null, drop the check" shape keeps a long scan out of the ACCESS EXCLUSIVE window only
--     when the steps commit apart. They cannot here: one migration file is one transaction, and the first step's
--     ACCESS EXCLUSIVE lock is held to the end of it. The shape would add two constraint changes and not shorten
--     the hold. The one scan SET NOT NULL does (and the one the new reference does) is a read of one table.
--   * The new reference is added under a temporary name, the old one dropped, the new one renamed, all in this
--     transaction: the table is never without the reference.
--   * No table rewrite: SET NOT NULL and the reference change only scan.
--
-- PREFLIGHT (catalog and count reads only; nothing is applied if it refuses, errcode 55000, hint s159_preflight)
-- POST-CHECK (hint s159_postcheck): the file is rolled back whole if the result is not as described.

set lock_timeout = '900ms';

-- === 0. Preflight ===========================================================
do $pre632$
declare
  v_bad   text := '';
  v_att   smallint;
  v_wh    smallint;
  v_nulls bigint;
  v_n     integer;
  r       record;
begin
  if to_regclass('public.inventory_items') is null then
    v_bad := v_bad || ' public.inventory_items is missing;';
  end if;
  if to_regclass('public.warehouses') is null then
    v_bad := v_bad || ' public.warehouses is missing;';
  end if;
  if to_regclass('public.warehouse_charters') is null then
    v_bad := v_bad || ' public.warehouse_charters is missing;';
  end if;
  if v_bad <> '' then
    raise exception 's159_preflight:%', v_bad using errcode = '55000', hint = 's159_preflight';
  end if;

  select a.attnum into v_att from pg_attribute a
   where a.attrelid = 'public.inventory_items'::regclass and a.attname = 'warehouse_id' and not a.attisdropped;
  select a.attnum into v_wh from pg_attribute a
   where a.attrelid = 'public.warehouses'::regclass and a.attname = 'id' and not a.attisdropped;
  if v_att is null then
    v_bad := v_bad || ' inventory_items.warehouse_id is missing;';
  end if;
  if v_wh is null then
    v_bad := v_bad || ' warehouses.id is missing;';
  end if;
  if v_bad <> '' then
    raise exception 's159_preflight:%', v_bad using errcode = '55000', hint = 's159_preflight';
  end if;

  -- the count of every row, soft-deleted ones included (the owner role reads past row security: the table does
  -- not force it, asserted next)
  if exists (select 1 from pg_class where oid = 'public.inventory_items'::regclass and relforcerowsecurity) then
    v_bad := v_bad || ' row security is forced on inventory_items (the count below could not be trusted);';
  end if;
  select count(*) into v_nulls from public.inventory_items where warehouse_id is null;
  if v_nulls > 0 then
    v_bad := v_bad || format(' %s record(s) of inventory_items have no warehouse (soft-deleted ones included);', v_nulls);
  end if;

  if exists (select 1 from pg_attribute a where a.attrelid = 'public.inventory_items'::regclass
                and a.attnum = v_att and a.attnotnull) then
    v_bad := v_bad || ' inventory_items.warehouse_id is already NOT NULL;';
  end if;

  -- the reference from inventory_items.warehouse_id to warehouses: exactly one, as 0007 made it
  select count(*) into v_n from pg_constraint c
   where c.conrelid = 'public.inventory_items'::regclass and c.contype = 'f' and c.conkey = array[v_att];
  if v_n <> 1 then
    v_bad := v_bad || format(' %s single-column references on inventory_items.warehouse_id (expected exactly 1);', v_n);
  end if;
  select c.* into r from pg_constraint c
   where c.conrelid = 'public.inventory_items'::regclass and c.contype = 'f' and c.conkey = array[v_att];
  if found and (r.conname <> 'inventory_items_warehouse_id_fkey'
                or r.confrelid <> 'public.warehouses'::regclass
                or r.confkey <> array[v_wh]
                or r.confdeltype <> 'n'
                or r.confupdtype <> 'a'
                or r.confmatchtype <> 's'
                or r.condeferrable or r.condeferred
                or not r.convalidated) then
    v_bad := v_bad || format(' the reference on inventory_items.warehouse_id is not as the migrations left it (name %s, delete %s, update %s, match %s, deferrable %s, validated %s);',
                             r.conname, r.confdeltype, r.confupdtype, r.confmatchtype,
                             r.condeferrable::text, r.convalidated::text);
  end if;

  -- the second reference, which this file must not touch
  select c.* into r from pg_constraint c
   where c.conrelid = 'public.inventory_items'::regclass and c.conname = 'inventory_items_warehouse_charter_fk';
  if not found or r.contype <> 'f' or r.confrelid <> 'public.warehouse_charters'::regclass
     or r.confdeltype <> 'r' or r.confupdtype <> 'c' or r.confmatchtype <> 's'
     or array_length(r.conkey, 1) <> 2 or not r.convalidated then
    v_bad := v_bad || ' inventory_items_warehouse_charter_fk is missing or not as the migrations left it;';
  end if;

  -- the names this file uses for its own steps are free
  if exists (select 1 from pg_constraint c where c.conrelid = 'public.inventory_items'::regclass
               and c.conname = 'inventory_items_warehouse_id_fkey_0632') then
    v_bad := v_bad || ' the temporary reference name inventory_items_warehouse_id_fkey_0632 is taken;';
  end if;

  if v_bad <> '' then
    raise exception 's159_preflight:%', v_bad using errcode = '55000', hint = 's159_preflight';
  end if;
end
$pre632$;

-- === 1. Lock prelude ========================================================
-- Inside DO because the CLI batch is not a transaction block (a top-level LOCK TABLE refuses there); the locks last
-- until the batch commits.
do $lock632$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.inventory_items in access exclusive mode nowait;
      lock table only public.warehouses in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end
$lock632$;

-- === 2. The reference: SET NULL becomes NO ACTION, never absent ==============
alter table public.inventory_items
  add constraint inventory_items_warehouse_id_fkey_0632
  foreign key (warehouse_id) references public.warehouses (id)
  on delete no action;

alter table public.inventory_items
  drop constraint inventory_items_warehouse_id_fkey;

alter table public.inventory_items
  rename constraint inventory_items_warehouse_id_fkey_0632 to inventory_items_warehouse_id_fkey;

-- === 3. The column ==========================================================
alter table public.inventory_items
  alter column warehouse_id set not null;

-- === Post-check ============================================================
do $post632$
declare
  v_bad text := '';
  v_att smallint;
  v_wh  smallint;
  v_n   integer;
  r     record;
begin
  select a.attnum into v_att from pg_attribute a
   where a.attrelid = 'public.inventory_items'::regclass and a.attname = 'warehouse_id' and not a.attisdropped;
  select a.attnum into v_wh from pg_attribute a
   where a.attrelid = 'public.warehouses'::regclass and a.attname = 'id' and not a.attisdropped;

  if not exists (select 1 from pg_attribute a where a.attrelid = 'public.inventory_items'::regclass
                   and a.attnum = v_att and a.attnotnull) then
    v_bad := v_bad || ' inventory_items.warehouse_id is not NOT NULL;';
  end if;

  select count(*) into v_n from pg_constraint c
   where c.conrelid = 'public.inventory_items'::regclass and c.contype = 'f' and c.conkey = array[v_att];
  if v_n <> 1 then
    v_bad := v_bad || format(' %s single-column references on inventory_items.warehouse_id (expected 1);', v_n);
  end if;
  select c.* into r from pg_constraint c
   where c.conrelid = 'public.inventory_items'::regclass and c.contype = 'f' and c.conkey = array[v_att];
  if not found or r.conname <> 'inventory_items_warehouse_id_fkey'
     or r.confrelid <> 'public.warehouses'::regclass or r.confkey <> array[v_wh]
     or r.confdeltype <> 'a' or r.confupdtype <> 'a' or r.confmatchtype <> 's'
     or r.condeferrable or r.condeferred or not r.convalidated then
    v_bad := v_bad || ' the reference on inventory_items.warehouse_id is not (inventory_items_warehouse_id_fkey, no action, validated, simple, not deferrable);';
  end if;

  if exists (select 1 from pg_constraint c where c.conrelid = 'public.inventory_items'::regclass
               and c.conname = 'inventory_items_warehouse_id_fkey_0632') then
    v_bad := v_bad || ' the temporary reference is still there;';
  end if;

  if exists (select 1 from public.inventory_items where warehouse_id is null) then
    v_bad := v_bad || ' a record has no warehouse;';
  end if;

  select c.* into r from pg_constraint c
   where c.conrelid = 'public.inventory_items'::regclass and c.conname = 'inventory_items_warehouse_charter_fk';
  if not found or r.contype <> 'f' or r.confrelid <> 'public.warehouse_charters'::regclass
     or r.confdeltype <> 'r' or r.confupdtype <> 'c' or r.confmatchtype <> 's'
     or array_length(r.conkey, 1) <> 2 or not r.convalidated then
    v_bad := v_bad || ' inventory_items_warehouse_charter_fk changed;';
  end if;

  if v_bad <> '' then
    raise exception 's159_postcheck:%', v_bad using errcode = '55000', hint = 's159_postcheck';
  end if;
end
$post632$;

reset lock_timeout;
