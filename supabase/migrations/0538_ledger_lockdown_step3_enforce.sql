-- 0538_ledger_lockdown_step3_enforce.sql
--
-- The stock movement ledger is written only by the ledger functions (docket
-- S8, step b). Until now a signed-in user could write public.stock_movements
-- with a plain table write, and anon held every write privilege on it; and a
-- new inventory item could be inserted already carrying a quantity, with no
-- movement behind it. This file makes the rule hold in the database:
--
--   * a row guard (tg_ledger_only_guard, the 0359 guard other ledger tables
--     already use) on stock_movements: a write by anon or a signed-in user
--     outside a ledger function is refused (42501, ledger_only);
--   * the write privileges nobody uses are taken away: anon loses INSERT,
--     UPDATE and DELETE; authenticated loses UPDATE and DELETE. authenticated
--     keeps SELECT and INSERT, because five SECURITY INVOKER ledger functions
--     (adjust_stock, transfer_stock, post_cycle_count, assemble_bundle,
--     distribute_bundle) insert as the caller, behind the guard. service_role
--     and the owner are not held. TRUNCATE, REFERENCES, TRIGGER and MAINTAIN
--     are left as they are (the privilege clean-up, S9, owns them);
--   * tg_inventory_items_guard (0423's body) gains one rule in its INSERT
--     branch: an item inserted by anon or a signed-in user, outside a ledger
--     function, with a quantity above or below 0 is refused (42501, hint
--     opening_stock). Opening stock is recorded by open_item_stock (0518).
--
-- WHAT A DEPLOYER MUST NOT DO AFTERWARDS. Never deploy a web build older than
-- S8a (adcb80ed, 2026-12-08) after this file: its creates insert stock
-- directly and are refused. Never roll the web back past S8a. A phone binary
-- older than 1.2.0 that adds an item with stock is refused as well. Do not
-- re-grant the privileges taken away here, and do not drop or disable
-- trg_zz_stock_movements_guard; the prepared revert (outside this folder, in
-- the release kit) neutralises the guard with WHEN (false) and re-grants
-- exactly what this file revoked.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   0. Preflight: refuse (55000, hint s8b_preflight, nothing applied) unless
--      the four functions this file depends on are the pinned bodies (md5,
--      security mode, search_path, owner): tg_inventory_items_guard (0423's),
--      tg_ledger_only_guard (0359's), tg_stock_movements_via_ledger (0373's)
--      and open_item_stock (0518's); the functions whose text writes
--      stock_movements are exactly the 15 known ones (any function of any
--      schema except another session's temporary one, read from the catalog), and each invoker writer outside the
--      ledger schema is runnable by no API role; the triggers on the table
--      are exactly the stamp and 0393's pair, all enabled, and the guard is
--      not there yet; authenticated holds SELECT and INSERT, anon holds
--      INSERT, UPDATE and DELETE.
--   1. Lock prelude: SHARE ROW EXCLUSIVE on stock_movements, NOWAIT, up to 40
--      tries (see LOCKS).
--   2. tg_inventory_items_guard restated from 0423 with the one new rule.
--   3. CREATE OR REPLACE TRIGGER trg_zz_stock_movements_guard (BEFORE INSERT
--      OR UPDATE OR DELETE, FOR EACH ROW). The name sorts before the stamp
--      (trg_zz_stock_movements_via_ledger), so the refusal comes first.
--   4. The four revokes, by table name.
--   5. Post-check (55000, hint s8b_postcheck), comments, a PostgREST schema
--      reload (grants changed on an exposed table), lock_timeout reset.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE OR REPLACE FUNCTION and REVOKE take no table lock; creating a
-- trigger takes SHARE ROW EXCLUSIVE on stock_movements (movement writes wait
-- the milliseconds it is held; readers do not). The prelude takes that lock
-- first, NOWAIT, 40 tries 50 to 150 ms apart, so the file never queues behind
-- a long writer; after the 40th busy try it raises 55P03 and nothing is
-- applied. lock_timeout 900ms bounds anything unforeseen. The trigger is
-- never dropped and re-created: under supautils a DROP TRIGGER locks the
-- auth, storage and realtime tables (0373). Proof:
-- scripts/db-concurrency/0538_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s8b_preflight: drift, a second run, or a writer this file does
--   not know; nothing applied.
-- 55000 hint s8b_postcheck: the file did not leave the intended state; nothing
--   applied.
-- 55P03: the table stayed busy (or the 900 ms cap); run it again.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0359 (the guard), 0373 (the stamp), 0393 (the deleted-users pair),
-- 0423 (the item guard it restates), 0518 (open_item_stock) and 0525.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre538$
declare
  v_bad     text := '';
  v_known   text[] := array[
                      'ledger.adjust_stock',
                      'ledger.assemble_bundle',
                      'ledger.distribute_bundle',
                      'ledger.post_cycle_count',
                      'ledger.process_return_disposition',
                      'ledger.return_restock_original',
                      'ledger.transfer_stock',
                      'public._correct_deleted_items_quantity_2026_12',
                      'public._dedup_rack_locations',
                      'public.cancel_order_request',
                      'public.complete_picking',
                      'public.complete_picking_with_racks',
                      'public.edit_movement_note',
                      'public.open_item_stock',
                      'public.reopen_picking'];
  v_helpers text[] := array['public._dedup_rack_locations', 'public._correct_deleted_items_quantity_2026_12'];
  v_found   text[] := array[]::text[];
  v_trig    text;
  r         record;
begin
  -- The four pinned functions.
  for r in
    select v.sig, v.want_md5, v.want_definer, p.oid as poid, md5(p.prosrc) as got,
           p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.tg_inventory_items_guard()',     '4737d3598864d9a7aad542ad19a9632e', false),
        ('public.tg_ledger_only_guard()',         '17b5b1303f86319f8500b1e9b5cec211', false),
        ('public.tg_stock_movements_via_ledger()', 'edfa9194350b1fd43d5d52afef9eaeb1', false),
        ('public.open_item_stock(uuid,jsonb)',    '27373c58672be40a69bc6ab76a7cc690', true)
      ) v(sig, want_md5, want_definer)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want_md5
          or r.prosecdef <> r.want_definer
          or r.proconfig is distinct from array['search_path=public']
          or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, config %s, owner %s);',
                               r.sig, r.got, r.prosecdef, r.proconfig, r.owner);
    end if;
  end loop;

  -- Every function of any schema whose text writes stock_movements (0369's
  -- census form), against the 15 known writers. An invoker writer outside
  -- the ledger schema must be one of the two postgres-only helpers, and
  -- neither an API role nor PUBLIC may run it.
  for r in
    select n.nspname || '.' || p.proname as fname, p.prosecdef,
           exists (select 1
                     from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                    where a.grantee = 0
                       or a.grantee in (select o.oid from pg_roles o
                                         where o.rolname in ('anon', 'authenticated', 'service_role'))) as api_runs
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
       and n.nspname not like 'pg\_temp\_%'
       and p.prokind = 'f'
       and p.prosrc ~* $re$(insert\s+into|merge\s+into(\s+only)?|update(\s+only)?|delete\s+from(\s+only)?)\s+("?public"?\s*\.\s*)?"?stock_movements\M$re$
     order by 1
  loop
    v_found := v_found || r.fname;
    if r.fname <> all (v_known) then
      v_bad := v_bad || format(' %s unexpected;', r.fname);
    elsif not r.prosecdef and r.fname not like 'ledger.%' then
      if r.fname <> all (v_helpers) then
        v_bad := v_bad || format(' %s unexpected;', r.fname);
      elsif r.api_runs then
        v_bad := v_bad || format(' %s executable;', r.fname);
      end if;
    end if;
  end loop;
  -- A known writer that is gone means the world changed (the two helpers may
  -- be dropped by a later clean-up).
  for r in select k as fname from unnest(v_known) k order by k collate "C"
  loop
    if r.fname <> all (v_found) and r.fname <> all (v_helpers) then
      v_bad := v_bad || format(' %s absent;', r.fname);
    end if;
  end loop;

  -- The triggers on the table: the stamp and 0393's pair, enabled; the guard
  -- not there yet.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
   where t.tgrelid = 'public.stock_movements'::regclass
     and not t.tgisinternal
     and t.tgname <> 'trg_zz_stock_movements_guard';
  if v_trig is distinct from 'trg_zz_stock_movements_via_ledger:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O' then
    v_bad := v_bad || format(' triggers drifted (found %s);', coalesce(v_trig, 'none'));
  end if;
  if exists (select 1 from pg_trigger t
              where t.tgrelid = 'public.stock_movements'::regclass
                and t.tgname = 'trg_zz_stock_movements_guard') then
    v_bad := v_bad || ' trg_zz_stock_movements_guard exists;';
  end if;

  -- The privileges this file expects to find.
  if not (has_table_privilege('authenticated', 'public.stock_movements', 'select')
          and has_table_privilege('authenticated', 'public.stock_movements', 'insert')
          and has_table_privilege('anon', 'public.stock_movements', 'insert')
          and has_table_privilege('anon', 'public.stock_movements', 'update')
          and has_table_privilege('anon', 'public.stock_movements', 'delete')) then
    v_bad := v_bad || ' stock_movements.privileges drifted (authenticated needs SELECT and INSERT, anon INSERT, UPDATE and DELETE);';
  end if;

  if v_bad <> '' then
    raise exception 'S8b preflight refused:%', v_bad
      using errcode = '55000', hint = 's8b_preflight';
  end if;
end;
$pre538$;

-- ═══ 1. Lock prelude (see LOCKS) ═══════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the lock lasts until the batch commits.
do $lock538$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.stock_movements in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock538$;

-- ═══ 2. tg_inventory_items_guard: a new item starts with nothing on hand ═══
-- 0423's body, with one rule added to the INSERT branch.
create or replace function public.tg_inventory_items_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_cost_changed      boolean := new.unit_cost is distinct from old.unit_cost;
  v_charter_changed   boolean := new.charter_id is distinct from old.charter_id;
  v_warehouse_changed boolean := new.warehouse_id is distinct from old.warehouse_id;
begin
  -- See tg_ledger_only_guard for why only the API roles are checked.
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  -- Who created an item and when are the database's to record. The
  -- failed-create rollback (compensate_opening_stock) trusts both.
  if tg_op = 'INSERT' then
    -- 0538: a new item starts with nothing on hand. Its stock is recorded
    -- by the stock ledger's opening function (open_item_stock, 0518), which
    -- writes the quantity, the holding and the opening movement together;
    -- an insert that already carries a quantity has no movement behind it.
    -- Inside a ledger function (a kit's own item, the opening function) the
    -- flag is up and the rule does not apply; service_role and the owner
    -- never get this far (the return above).
    if not ledger.active() and coalesce(new.quantity_on_hand, 0) <> 0 then
      raise exception 'A new item starts with no stock: record its opening stock through the stock ledger.'
        using errcode = '42501', hint = 'opening_stock';
    end if;
    new.created_by := auth.uid();
    new.created_at := now();
    -- An item's warehouse belongs to the item's organization (a NULL
    -- warehouse passes, as before). Asked of a member of that organization
    -- only: anyone else is answered by the INSERT rule.
    if public.is_org_member(new.organization_id)
       and not public.warehouse_in_org(new.warehouse_id, new.organization_id) then
      raise exception 'That warehouse is not part of this organization.'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.organization_id is distinct from old.organization_id then
    raise exception 'An item cannot be moved to another organization.'
      using errcode = '42501';
  end if;
  if new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'An item''s creator and creation time cannot be changed.'
      using errcode = '42501';
  end if;

  -- On-hand moves only with its movement (0364).
  if new.quantity_on_hand is distinct from old.quantity_on_hand and not ledger.active() then
    raise exception 'On-hand changes only through a stock movement: adjust, transfer, receive or count.'
      using errcode = '42501';
  end if;

  if not (v_cost_changed or v_charter_changed or v_warehouse_changed) then
    return new;
  end if;

  if not public.has_permission(new.organization_id, 'items:update') then
    if not (v_charter_changed
            and not v_cost_changed
            and not v_warehouse_changed
            and old.quantity_on_hand = 0
            and public.has_permission(new.organization_id, 'purchase_orders:manage')) then
      raise exception 'You do not have permission to change this item''s cost, charter or warehouse.'
        using errcode = '42501';
    end if;
  end if;

  if v_cost_changed and new.unit_cost < 0 then
    raise exception 'Unit cost must be 0 or more.'
      using errcode = '23514';
  end if;

  if v_warehouse_changed then
    if new.warehouse_id is null then
      raise exception 'Item must remain assigned to a warehouse.'
        using errcode = '23514';
    end if;
    if not public.warehouse_in_org(new.warehouse_id, new.organization_id) then
      raise exception 'That warehouse is not part of this organization.'
        using errcode = '42501';
    end if;
    if public.caller_is_warehouse_scoped(new.organization_id) then
      raise exception 'Warehouse-scoped users cannot move items to another warehouse.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

comment on function public.tg_inventory_items_guard() is
  'BEFORE INSERT OR UPDATE guard on inventory_items (0359, 0364, 0423, 0538): for an API role an insert records its creator and creation time, names a warehouse of its own organization, and (0538) carries no quantity outside a ledger function (hint opening_stock: record the opening stock through open_item_stock); an update never moves an item to another organization or changes its creator, moves on-hand only inside a ledger function, and changes cost, charter or warehouse only with the permission. SECURITY INVOKER on purpose (a DEFINER trigger sees postgres and never enforces).';

-- ═══ 3. The guard on the ledger table ══════════════════════════════════════
-- CREATE OR REPLACE TRIGGER, never DROP TRIGGER (see LOCKS).
create or replace trigger trg_zz_stock_movements_guard
  before insert or update or delete on public.stock_movements
  for each row execute function public.tg_ledger_only_guard();

comment on trigger trg_zz_stock_movements_guard on public.stock_movements is
  'Ledger-only guard (0538): a write by anon or a signed-in user outside a ledger function is refused (42501 ledger_only). The owner, service_role and foreign key actions are not API roles and pass. Fires before trg_zz_stock_movements_via_ledger (name order).';

-- ═══ 4. Privileges nobody uses ═════════════════════════════════════════════
-- By table name. authenticated keeps SELECT and INSERT (five invoker ledger
-- functions insert as the caller); service_role is unchanged; TRUNCATE,
-- REFERENCES, TRIGGER and MAINTAIN are another item's.
revoke insert, update, delete on table public.stock_movements from anon;
revoke update, delete on table public.stock_movements from authenticated;

-- ═══ 5. Post-check ═════════════════════════════════════════════════════════
do $post538$
declare
  v_bad  text := '';
  v_trig text;
  v_p    text;
begin
  if has_table_privilege('anon', 'public.stock_movements', 'insert')
     or has_table_privilege('anon', 'public.stock_movements', 'update')
     or has_table_privilege('anon', 'public.stock_movements', 'delete')
     or not has_table_privilege('authenticated', 'public.stock_movements', 'select')
     or not has_table_privilege('authenticated', 'public.stock_movements', 'insert')
     or has_table_privilege('authenticated', 'public.stock_movements', 'update')
     or has_table_privilege('authenticated', 'public.stock_movements', 'delete') then
    v_bad := v_bad || ' stock_movements.privileges drifted (anon and authenticated);';
  end if;
  for v_p in select unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger', 'maintain'])
  loop
    if not has_table_privilege('service_role', 'public.stock_movements', v_p) then
      v_bad := v_bad || format(' stock_movements.privileges drifted (service_role lost %s);', v_p);
    end if;
  end loop;

  select string_agg(t.tgname || ':' || t.tgenabled::text || ':' || n.nspname || '.' || p.proname, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
    join pg_proc p on p.oid = t.tgfoid
    join pg_namespace n on n.oid = p.pronamespace
   where t.tgrelid = 'public.stock_movements'::regclass and not t.tgisinternal;
  if v_trig is distinct from 'trg_zz_stock_movements_guard:O:public.tg_ledger_only_guard,'
                          || 'trg_zz_stock_movements_via_ledger:O:public.tg_stock_movements_via_ledger,'
                          || 'zzz_deleted_users_ins:O:public.tg_mark_deleted_users,'
                          || 'zzz_deleted_users_upd:O:public.tg_mark_deleted_users' then
    v_bad := v_bad || format(' triggers drifted (found %s);', coalesce(v_trig, 'none'));
  end if;

  if not exists (select 1 from pg_proc p
                  where p.oid = to_regprocedure('public.tg_inventory_items_guard()')
                    and md5(p.prosrc) = '0d9fb0f64e8e1c44dfd60eefbf8bdae3'
                    and not p.prosecdef
                    and p.proconfig = array['search_path=public']) then
    v_bad := v_bad || ' public.tg_inventory_items_guard() drifted;';
  end if;

  if v_bad <> '' then
    raise exception 'S8b post-check refused:%', v_bad
      using errcode = '55000', hint = 's8b_postcheck';
  end if;
end;
$post538$;

notify pgrst, 'reload schema';

reset lock_timeout;
