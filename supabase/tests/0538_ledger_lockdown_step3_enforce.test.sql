-- supabase/tests/0538_ledger_lockdown_step3_enforce.test.sql
-- Proves migration 0538 (stock-ledger lockdown, step 3: enforce).
--
-- The stock movement ledger is written only by the ledger functions. A
-- signed-in user, or anon, that writes the table outside a ledger function is
-- refused by a row guard; anon loses its write privileges and a signed-in user
-- loses UPDATE and DELETE (it keeps INSERT: five SECURITY INVOKER ledger
-- functions insert as the caller). A new item is created with nothing on
-- hand: its stock is recorded through the opening-stock function.
--
-- PART G  (G1-G5)    Privileges on stock_movements, from the catalog.
-- PART T  (T1-T4)    The trigger census and the restated item guard's header.
-- PART F  (F1-F10)   A write outside a ledger function is refused (the guard,
--                    then the privilege); the item insert rule; the owner and
--                    service_role are not held.
-- PART K  (K1-K9)    Kept working: adjust, transfer, opening stock, the note
--                    edit, a stocked insert inside the ledger flag with the
--                    0321 policy still applying, service_role, the owner,
--                    and an account deletion's foreign key action.
-- PART L  (L12)      A new item's movements sum to its on-hand (create then
--                    open, and Duplicate).
-- PART P  (P1-P9)    The migration's own preflight, replayed from the
--                    statements the CLI recorded: refuses a second run, passes
--                    on the state before 0538, and names each planted drift.
-- PART A  (A1-A4)    The lock prelude and the post-check, replayed the same way.
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser (the guards key on current_user, so
-- owner writes are not held). Every attempt as an API role runs through
-- pg_temp.att, which switches role and claims inside a subtransaction that
-- is always undone, so pgTAP's own statements never run as an API role.
-- p_ledger = true raises the ledger flag for that attempt only: the recipe at
-- 0364's test (set_config('stockpilot.ledger', pg_current_xact_id()::text, true)).
-- Namespace 05380000. Run via `supabase test db` after `supabase db reset`.

begin;
select plan(45);

\set orgA    '\'05380000-0000-4000-8000-00000000000a\''
\set orgB    '\'05380000-0000-4000-8000-00000000000b\''
\set u_stf   '\'05380000-0000-4000-8000-0000000000a1\''
\set u_mgr   '\'05380000-0000-4000-8000-0000000000a2\''
\set u_vwr   '\'05380000-0000-4000-8000-0000000000a3\''
\set u_del   '\'05380000-0000-4000-8000-0000000000a4\''
\set u_mgrB  '\'05380000-0000-4000-8000-0000000000b1\''
\set whA1    '\'05380000-0000-4000-8000-0000000000c1\''
\set whA2    '\'05380000-0000-4000-8000-0000000000c2\''
\set whB     '\'05380000-0000-4000-8000-0000000000c3\''
\set rack1   '\'05380000-0000-4000-8000-0000000000d1\''
\set rack2   '\'05380000-0000-4000-8000-0000000000d2\''
\set itS     '\'05380000-0000-4000-8000-0000000000e1\''
\set itA2    '\'05380000-0000-4000-8000-0000000000e2\''
\set itB     '\'05380000-0000-4000-8000-0000000000e3\''
\set itN7    '\'05380000-0000-4000-8000-0000000000e4\''
\set itN0    '\'05380000-0000-4000-8000-0000000000e5\''
\set itSvc   '\'05380000-0000-4000-8000-0000000000e6\''
\set itFlag  '\'05380000-0000-4000-8000-0000000000e7\''
\set itOpen  '\'05380000-0000-4000-8000-0000000000e8\''
\set itOrig  '\'05380000-0000-4000-8000-0000000000e9\''
\set mvNote  '\'05380000-0000-4000-8000-0000000000f1\''
\set mvDel   '\'05380000-0000-4000-8000-0000000000f2\''

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<rows>'
-- or 'ERR:<sqlstate>:<message>:<hint>:<detail>'.
create function pg_temp.att(p_as text, p_sub uuid, p_sql text, p_ledger boolean default false) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_detail text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    if p_ledger then
      perform set_config('stockpilot.ledger', pg_current_xact_id()::text, true);
    end if;
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XX538', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text,
                            v_hint = pg_exception_hint, v_detail = pg_exception_detail;
  end;
  if v_state = 'XX538' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  -- The privilege error's own hint ('Grant the required privileges ...') is the server's, not the rule's.
  if v_hint like 'Grant the required privileges%' then
    v_hint := '';
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '') || ':' || coalesce(v_hint, '') || ':' || coalesce(v_detail, '');
end $$;

-- A movement row for p_org and p_item, as the Data API would send it.
create function pg_temp.mv_sql(p_org uuid, p_item uuid, p_user uuid default null) returns text language sql as $$
  select format($q$insert into public.stock_movements
           (organization_id, item_id, movement_type, quantity_change, previous_quantity, new_quantity, user_id, created_at)
           values (%L, %L, 'receive_po', 500, 0, 500, %L, '2026-01-01')$q$, p_org, p_item, p_user)
$$;

-- An item insert as the Data API would send it.
create function pg_temp.item_sql(p_id uuid, p_org uuid, p_wh uuid, p_sku text, p_qty numeric) returns text language sql as $$
  select format($q$insert into public.inventory_items
           (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, item_type)
           values (%L, %L, %L, %L, 'Item 0538', %L, 'active', 'product')$q$, p_id, p_org, p_wh, p_sku, p_qty)
$$;

-- An item's on-hand | sum of its movements.
create function pg_temp.st(p_item uuid) returns text language sql as $$
  select coalesce((select quantity_on_hand::text from public.inventory_items where id = p_item), 'gone')
    || '|' || coalesce((select sum(quantity_change)::text from public.stock_movements where item_id = p_item), '0')
$$;

-- The statements the CLI recorded for a migration version that contain p_tag.
create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_version text, p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>' (each "<subject> <verb>" the message reports, sorted).
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0538', p_tag);
    raise exception using errcode = 'XX538', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX538' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected|executable|absent|disabled)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on stock_movements and on the auth,
-- storage and realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then
      execute p_sql;
    end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XX538', message = 'undo';
  exception when sqlstate 'XX538' then
    null;
  end;
  return v;
end $$;

-- The state before 0538, rebuilt in an undone subtransaction: the guard
-- trigger gone, the four privileges back, tg_inventory_items_guard as 0423
-- left it (the body below is that text; P2 pins its md5).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop trigger if exists trg_zz_stock_movements_guard on public.stock_movements;
grant insert, update, delete on table public.stock_movements to anon;
grant update, delete on table public.stock_movements to authenticated;
create or replace function public.tg_inventory_items_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $g$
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
$g$
$p$
$f$;

-- ── Fixtures (as postgres: RLS bypassed, guards exempt) ─────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:u_stf,  'stf-0538@test.local',  '{}'::jsonb),
  (:u_mgr,  'mgr-0538@test.local',  '{}'::jsonb),
  (:u_vwr,  'vwr-0538@test.local',  '{}'::jsonb),
  (:u_del,  'del-0538@test.local',  '{}'::jsonb),
  (:u_mgrB, 'mgrb-0538@test.local', '{}'::jsonb)
on conflict (id) do nothing;

insert into public.organizations (id, name, slug) values
  (:orgA, 'Enforce Org A 0538', 'enforce-org-a-0538'),
  (:orgB, 'Enforce Org B 0538', 'enforce-org-b-0538');

insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_stf,  'staff',   now()),
  (:orgA, :u_mgr,  'manager', now()),
  (:orgA, :u_vwr,  'viewer',  now()),
  (:orgA, :u_del,  'staff',   now()),
  (:orgB, :u_mgrB, 'manager', now());

insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA1, :orgA, 'Enforce WH A1 0538', 'E0538A1', 'active'),
  (:whA2, :orgA, 'Enforce WH A2 0538', 'E0538A2', 'active'),
  (:whB,  :orgB, 'Enforce WH B 0538',  'E0538B',  'active');

insert into public.locations (id, organization_id, warehouse_id, name, type, kind) values
  (:rack1, :orgA, :whA1, 'Rack 1 0538', 'bin', 'rack'),
  (:rack2, :orgA, :whA1, 'Rack 2 0538', 'bin', 'rack');

-- The staff member works in warehouse A1 only.
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :u_stf, :whA1, true),
  (:orgA, :u_del, :whA1, true);

-- itS: 20 on Rack 1 in A1. itA2: in A2 (not the staff member's warehouse).
-- itB: another organization's. All created at 0 and stocked as the owner.
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, unit_cost, status, item_type) values
  (:itS,  :orgA, :whA1, 'E0538-S',  'Stocked 0538',  0, 2, 'active', 'product'),
  (:itA2, :orgA, :whA2, 'E0538-A2', 'Other wh 0538', 0, 2, 'active', 'product'),
  (:itB,  :orgB, :whB,  'E0538-B',  'Other org 0538', 0, 2, 'active', 'product');
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity) values
  (:orgA, :itS, :rack1, 20);
update public.inventory_items set quantity_on_hand = 20 where id = :itS;

-- A movement with a note (for the note edit) and one naming a user whose account is deleted later.
insert into public.stock_movements
  (id, organization_id, item_id, movement_type, quantity_change, previous_quantity, new_quantity, user_id, notes) values
  (:mvNote, :orgA, :itS, 'adjust', 0, 20, 20, :u_stf, 'before'),
  (:mvDel,  :orgA, :itS, 'adjust', 0, 20, 20, :u_del, null);

-- An original for Duplicate: a manager's item with 6 on hand at its site.
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, item_type, created_by) values
  (:itOrig, :orgA, :whA1, 'E0538-ORIG', 'Original 0538', 0, 'active', 'product', :u_mgr);

-- ═══ PART G: privileges, from the catalog ═══════════════════════════════════
select is(
  (select string_agg(p, ',' order by p) from unnest(array['INSERT', 'UPDATE', 'DELETE']) p
    where has_table_privilege('anon', 'public.stock_movements', p)),
  null,
  'G1: anon holds no INSERT, UPDATE or DELETE on stock_movements');
select is(
  (select string_agg(p, ',' order by p) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
    where has_table_privilege('authenticated', 'public.stock_movements', p)),
  'INSERT,SELECT',
  'G2: authenticated holds SELECT and INSERT (the invoker ledger functions insert as the caller) and no UPDATE or DELETE');
select is(
  (select string_agg(p, ',' order by p) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
    where has_table_privilege('service_role', 'public.stock_movements', p)),
  'DELETE,INSERT,SELECT,UPDATE',
  'G3: service_role keeps SELECT, INSERT, UPDATE and DELETE (seeds, tests and the server''s own client)');
select is(
  (select string_agg(r || ':' || p, ',' order by r, p)
     from unnest(array['anon', 'authenticated']) r, unnest(array['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p
    where has_table_privilege(r, 'public.stock_movements', p)),
  'anon:MAINTAIN,anon:REFERENCES,anon:TRIGGER,anon:TRUNCATE,authenticated:MAINTAIN,authenticated:REFERENCES,authenticated:TRIGGER,authenticated:TRUNCATE',
  'G4: TRUNCATE, REFERENCES, TRIGGER and MAINTAIN are left as they were for anon and authenticated (another item''s to change)');
select ok(
  has_table_privilege('anon', 'public.stock_movements', 'SELECT')
  and has_table_privilege('service_role', 'public.stock_movements', 'TRUNCATE'),
  'G5: anon keeps SELECT (row security still decides what it sees) and service_role keeps every privilege it had');

-- ═══ PART T: triggers and the item guard ════════════════════════════════════
select is(
  (select string_agg(t.tgname || '>' || t.tgfoid::regproc::text || ':' || t.tgenabled::text, ', ' order by t.tgname collate "C")
     from pg_trigger t where t.tgrelid = 'public.stock_movements'::regclass and not t.tgisinternal),
  'trg_zz_stock_movements_guard>tg_ledger_only_guard:O, trg_zz_stock_movements_via_ledger>tg_stock_movements_via_ledger:O, '
  'zzz_deleted_users_ins>tg_mark_deleted_users:O, zzz_deleted_users_upd>tg_mark_deleted_users:O',
  'T1: stock_movements has the ledger-only guard, then the stamp, then the deleted-users pair, all enabled (firing order is the name order)');
select is(
  (select pg_get_triggerdef(t.oid) from pg_trigger t
    where t.tgrelid = 'public.stock_movements'::regclass and t.tgname = 'trg_zz_stock_movements_guard'),
  'CREATE TRIGGER trg_zz_stock_movements_guard BEFORE INSERT OR DELETE OR UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION tg_ledger_only_guard()',
  'T2: the guard fires before every insert, update and delete, for each row, with no WHEN clause');
select is(
  (select prosecdef::text || '|' || array_to_string(proconfig, ',') || '|' || pg_get_userbyid(proowner)
     from pg_proc where oid = 'public.tg_inventory_items_guard()'::regprocedure),
  'false|search_path=public|postgres',
  'T3: tg_inventory_items_guard stays SECURITY INVOKER with search_path public, owned by postgres');
select is(
  (select md5(prosrc) from pg_proc where oid = 'public.tg_inventory_items_guard()'::regprocedure),
  '0d9fb0f64e8e1c44dfd60eefbf8bdae3',
  'T4: tg_inventory_items_guard is the body 0538 restated (0423''s text and the one opening-stock rule)');

-- ═══ PART F: a write outside a ledger function is refused ═══════════════════
select is(
  pg_temp.att('authenticated', :u_stf, pg_temp.mv_sql(:orgA::uuid, :itA2::uuid)),
  'ERR:42501:ledger_only:Post or reverse a receipt, adjust, transfer or count instead of writing the table.:stock_movements rows change only through the stock ledger RPCs.',
  'F1: staff of organization A, assigned to warehouse A1 only, cannot write a movement for an item in A2 outside a ledger function');
select is(
  pg_temp.att('authenticated', :u_stf, pg_temp.mv_sql(:orgA::uuid, :itB::uuid)),
  'ERR:42501:ledger_only:Post or reverse a receipt, adjust, transfer or count instead of writing the table.:stock_movements rows change only through the stock ledger RPCs.',
  'F2: the same naming another organization''s item');
select is(
  pg_temp.att('authenticated', :u_stf, pg_temp.mv_sql(:orgA::uuid, :itS::uuid)),
  'ERR:42501:ledger_only:Post or reverse a receipt, adjust, transfer or count instead of writing the table.:stock_movements rows change only through the stock ledger RPCs.',
  'F2b: ... and an own-warehouse item is refused the same way: the rule is the table''s, not the item''s');
select is(
  pg_temp.att('authenticated', :u_stf, pg_temp.item_sql(:itN7::uuid, :orgA::uuid, :whA1::uuid, 'E0538-N7', 7)),
  'ERR:42501:A new item starts with no stock: record its opening stock through the stock ledger.:opening_stock:',
  'F3: a staff insert of an item with 7 on hand is refused, with the hint opening_stock');
select is(
  pg_temp.att('authenticated', :u_stf, pg_temp.item_sql(:itN0::uuid, :orgA::uuid, :whA1::uuid, 'E0538-N0', 0)),
  'ok:1',
  'F3b: the same insert at 0 on hand passes');
select is(
  pg_temp.att('service_role', null, pg_temp.item_sql(:itSvc::uuid, :orgA::uuid, :whA1::uuid, 'E0538-SVC', 7)),
  'ok:1',
  'F3c: service_role may still insert a stocked item (seeds and the server''s own client are not held)');
select is(
  pg_temp.att('authenticated', :u_stf, pg_temp.item_sql(:itFlag::uuid, :orgA::uuid, :whA1::uuid, 'E0538-FLAG', 7), true),
  'ok:1',
  'F3d: inside a ledger function (the flag of this transaction) a stocked item insert passes (a kit''s own item is created that way)');
select is(
  pg_temp.att('authenticated', :u_mgr, $$update public.stock_movements set notes = 'x'$$)
  || ' / ' || pg_temp.att('authenticated', :u_mgr, $$delete from public.stock_movements$$),
  'ERR:42501:permission denied for table stock_movements:: / ERR:42501:permission denied for table stock_movements::',
  'F4: an UPDATE or a DELETE as a signed-in user is refused by privilege, even for a manager (it reached 0 rows before)');
select is(
  pg_temp.att('anon', null, pg_temp.mv_sql(:orgA::uuid, :itS::uuid))
  || ' / ' || pg_temp.att('anon', null, $$update public.stock_movements set notes = 'x'$$)
  || ' / ' || pg_temp.att('anon', null, $$delete from public.stock_movements$$),
  'ERR:42501:permission denied for table stock_movements:: / ERR:42501:permission denied for table stock_movements:: / ERR:42501:permission denied for table stock_movements::',
  'F4b: anon is refused an INSERT, an UPDATE and a DELETE by privilege');
-- F5: the guard keys on current_user: the owner (setup rows, repairs, the
-- definer functions) is not held.
insert into public.stock_movements
  (id, organization_id, item_id, movement_type, quantity_change, previous_quantity, new_quantity)
values ('05380000-0000-4000-8000-0000000000f3', :orgA, :itS, 'adjust', 0, 20, 20);
update public.stock_movements set notes = 'owner edit' where id in (:mvNote, '05380000-0000-4000-8000-0000000000f3');
select is(
  (select count(*)::text from public.stock_movements where notes = 'owner edit'),
  '2',
  'F5: the owner still inserts and updates movement rows (the guard holds the API roles only)');

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :u_stf,
    format($$select public.adjust_stock(p_item_id => %L, p_quantity_change => 2, p_movement_type => 'add', p_location_id => %L, p_reason => 'K1', p_notes => null)$$, :itS, :rack1)),
  'ok:1',
  'K1: adjust_stock through the public wrapper, as signed-in staff, still writes its movement');
select is(
  pg_temp.att('authenticated', :u_stf,
    format($$select public.transfer_stock(%L, %L, %L, 3, 'K2')$$, :itS, :rack1, :rack2)),
  'ok:1',
  'K2: transfer_stock through the public wrapper still writes its movements');
-- K3 and L12: create at 0 then open, as the web does; the movements sum to the on-hand.
create function pg_temp.k3() returns text language plpgsql as $$
declare v_res text;
begin
  perform set_config('request.jwt.claim.sub', '05380000-0000-4000-8000-0000000000a1', true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', '05380000-0000-4000-8000-0000000000a1', 'role', 'authenticated', 'aal', 'aal1')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, item_type)
    values ('05380000-0000-4000-8000-0000000000e8', '05380000-0000-4000-8000-00000000000a',
            '05380000-0000-4000-8000-0000000000c1', 'E0538-OPEN', 'Opened 0538', 0, 'active', 'product');
  perform * from public.open_item_stock('05380000-0000-4000-8000-00000000000a',
    '[{"itemId": "05380000-0000-4000-8000-0000000000e8", "quantity": 5}]'::jsonb);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return 'done';
end $$;
select is(pg_temp.k3(), 'done', 'K3: a signed-in member creates an item at 0 and opens its stock through open_item_stock');
select is(pg_temp.st(:itOpen::uuid), '5.0000|5.0000',
  'L12a: the opened item''s movements sum to its on-hand (the web create path)');
select is(
  pg_temp.att('authenticated', :u_mgr, format($$select public.edit_movement_note(%L, 'after')$$, :mvNote)),
  'ok:1',
  'K4: edit_movement_note (SECURITY DEFINER) still edits a note for a manager');
select is(
  pg_temp.att('service_role', null, pg_temp.mv_sql(:orgA::uuid, :itS::uuid)),
  'ok:1',
  'K5: service_role still writes a movement row (not held)');
select is(
  pg_temp.att('authenticated', :u_stf, pg_temp.mv_sql(:orgA::uuid, :itS::uuid, :u_stf::uuid), true)
  || ' / ' || pg_temp.att('authenticated', :u_stf, pg_temp.mv_sql(:orgA::uuid, :itS::uuid, :u_mgr::uuid), true)
  || ' / ' || pg_temp.att('authenticated', :u_vwr, pg_temp.mv_sql(:orgA::uuid, :itS::uuid, :u_vwr::uuid), true),
  'ok:1 / ERR:42501:new row violates row-level security policy for table "stock_movements":: / '
  'ERR:42501:new row violates row-level security policy for table "stock_movements"::',
  'K6: inside the ledger flag the 0321 policy still applies: it passes for staff naming themselves, and refuses another user''s id and a viewer');
-- K7: an account deletion's foreign key action (user_id set null) runs as the table owner.
delete from auth.users where id = :u_del;
select is(
  (select (user_id is null)::text from public.stock_movements where id = :mvDel),
  'true',
  'K7: deleting a user''s account still clears user_id on their movements (a foreign key action is not an API-role write)');
select is(
  (select count(*)::text from public.stock_movements where id = :mvDel),
  '1',
  'K8: ... and the movement row itself stays');
-- K9: Duplicate with a quantity (manager), then L12b.
create function pg_temp.k9() returns uuid language plpgsql as $$
declare v_new uuid;
begin
  perform set_config('request.jwt.claim.sub', '05380000-0000-4000-8000-0000000000a2', true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', '05380000-0000-4000-8000-0000000000a2', 'role', 'authenticated', 'aal', 'aal1')::text, true);
  perform set_config('role', 'authenticated', true);
  v_new := public.duplicate_inventory_item('05380000-0000-4000-8000-0000000000e9',
    '{"sku": "E0538-COPY", "quantity": 4, "bin_location": "Copy 0538"}'::jsonb);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v_new;
end $$;
select is(pg_temp.st(pg_temp.k9()), '4.0000|4.0000',
  'K9 and L12b: Duplicate with a quantity still opens the copy''s stock, and its movements sum to its on-hand');

-- ═══ PART P: the migration''s preflight, replayed ═══════════════════════════
select is(
  pg_temp.mig_count('0538', '$pre538$')::text || '/' || pg_temp.mig_count('0538', '$lock538$')::text || '/' || pg_temp.mig_count('0538', '$post538$')::text,
  '1/1/1',
  'P0: the CLI recorded 0538''s preflight, lock prelude and post-check exactly once each (this file runs that text)');
select is(
  pg_temp.try_block('$pre538$', null),
  '55000:s8b_preflight:public.tg_inventory_items_guard() drifted, stock_movements.privileges drifted, trg_zz_stock_movements_guard exists',
  'P1: run again after 0538, the preflight stops before changing anything (55000): the restated item guard, the privileges and the guard trigger');
create function pg_temp.pre_md5() returns text language plpgsql as $$
declare v text;
begin
  begin
    execute pg_temp.pre_state();
    select md5(prosrc) into v from pg_proc where oid = 'public.tg_inventory_items_guard()'::regprocedure;
    raise exception using errcode = 'XX538', message = 'undo';
  exception when sqlstate 'XX538' then
    null;
  end;
  return v;
end $$;
select is(
  pg_temp.pre_md5(),
  '4737d3598864d9a7aad542ad19a9632e',
  'P2a: the item guard the state before 0538 is rebuilt with is 0423''s body (md5 4737d359...), the one the preflight pins');
select is(
  pg_temp.try_block('$pre538$', pg_temp.pre_state()),
  'ok',
  'P2: on the state before 0538 (guard trigger gone, four privileges back, 0423''s item guard) the preflight passes');
select is(
  pg_temp.try_block('$pre538$',
    pg_temp.pre_state() || $x$;
create function public.zz_probe_writer() returns void language sql security invoker as $f$
  insert into public.stock_movements (organization_id, item_id, movement_type, quantity_change, previous_quantity, new_quantity)
  select organization_id, id, 'adjust', 0, 0, 0 from public.inventory_items limit 1
$f$$x$)
  || ' / ' || pg_temp.try_block('$pre538$',
    pg_temp.pre_state() || $x$;
create schema zz_probe_schema;
create function zz_probe_schema.zz_probe_writer() returns void language plpgsql security definer as $f$
begin
  update public.stock_movements set notes = notes;
end $f$$x$)
  || ' / ' || pg_temp.try_block('$pre538$',
    pg_temp.pre_state() || $x$;
create function public.zz_probe_writer2() returns void language plpgsql security definer as $f$
begin
  delete from only "public"."stock_movements" where false;
end $f$$x$),
  '55000:s8b_preflight:public.zz_probe_writer unexpected / '
  '55000:s8b_preflight:zz_probe_schema.zz_probe_writer unexpected / '
  '55000:s8b_preflight:public.zz_probe_writer2 unexpected',
  'P3: a function that writes stock_movements and is not one of the known writers stops the preflight and is named (invoker, definer in another schema, a quoted delete form)');
select is(
  pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;grant execute on function public._dedup_rack_locations() to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;grant execute on function public._correct_deleted_items_quantity_2026_12(text, text, integer, timestamp with time zone, timestamp with time zone, boolean) to service_role$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;grant execute on function public._dedup_rack_locations() to public$x$),
  '55000:s8b_preflight:public._dedup_rack_locations executable / '
  '55000:s8b_preflight:public._correct_deleted_items_quantity_2026_12 executable / '
  '55000:s8b_preflight:public._dedup_rack_locations executable',
  'P4: an invoker writer outside the ledger schema that an API role (or PUBLIC) can execute stops the preflight');
select is(
  pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;drop function public.edit_movement_note(uuid, text)$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;drop function public._dedup_rack_locations()$x$),
  '55000:s8b_preflight:public.edit_movement_note absent / ok',
  'P5: a known writer that is gone stops the preflight (the world changed); the two postgres-only helpers may be gone');
select is(
  pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;create or replace function public.tg_ledger_only_guard() returns trigger language plpgsql security invoker set search_path = public as $f$ begin return coalesce(new, old); end $f$$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;alter function public.tg_stock_movements_via_ledger() security definer$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;alter function public.open_item_stock(uuid, jsonb) set search_path = public, pg_temp$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;alter function public.tg_inventory_items_guard() set search_path = public, pg_temp$x$),
  '55000:s8b_preflight:public.tg_ledger_only_guard() drifted / '
  '55000:s8b_preflight:public.tg_stock_movements_via_ledger() drifted / '
  '55000:s8b_preflight:public.open_item_stock(uuid,jsonb) drifted / '
  '55000:s8b_preflight:public.tg_inventory_items_guard() drifted',
  'P6: a changed body, a changed security mode or a changed search_path on any of the four pinned functions stops the preflight');
select is(
  pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.stock_movements for each row execute function public.tg_ledger_only_guard()$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;alter table public.stock_movements disable trigger trg_zz_stock_movements_via_ledger$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;drop trigger zzz_deleted_users_ins on public.stock_movements$x$),
  '55000:s8b_preflight:triggers drifted / 55000:s8b_preflight:triggers drifted / 55000:s8b_preflight:triggers drifted',
  'P7: an extra, a disabled or a missing trigger on stock_movements stops the preflight');
select is(
  pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;revoke insert on public.stock_movements from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;revoke update on public.stock_movements from anon$x$)
  || ' / ' || pg_temp.try_block('$pre538$', pg_temp.pre_state() || $x$;revoke select on public.stock_movements from authenticated$x$),
  '55000:s8b_preflight:stock_movements.privileges drifted / 55000:s8b_preflight:stock_movements.privileges drifted / 55000:s8b_preflight:stock_movements.privileges drifted',
  'P8: privileges other than the ones 0538 expects (authenticated SELECT and INSERT, anon INSERT, UPDATE and DELETE) stop the preflight');
select is(
  (select count(*)::text from pg_proc p
    where p.pronamespace in ('public'::regnamespace, 'ledger'::regnamespace) and p.proname like 'zz\_probe%'),
  '0',
  'P9: every planted probe was undone');

-- ═══ PART A: the lock prelude and the post-check ════════════════════════════
select is(
  pg_temp.locks_after(null) || ' / ' || pg_temp.locks_after(pg_temp.mig('0538', '$lock538$')),
  'none / public.stock_movements=ShareRowExclusiveLock',
  'A1: the lock prelude takes SHARE ROW EXCLUSIVE on stock_movements and no other table lock (nothing in auth, storage or realtime)');
select is(
  pg_temp.locks_after(
    pg_temp.mig('0538', '$lock538$') || E';\n' ||
    $$create or replace trigger trg_zz_stock_movements_guard before insert or update or delete on public.stock_movements
      for each row execute function public.tg_ledger_only_guard()$$),
  'public.stock_movements=ShareRowExclusiveLock',
  'A2: after the prelude, CREATE OR REPLACE TRIGGER takes no further table lock');
select is(
  pg_temp.try_block('$post538$', null),
  'ok',
  'A3: the post-check passes on the state 0538 leaves');
select is(
  pg_temp.try_block('$post538$', $$grant update on public.stock_movements to authenticated$$)
  || ' / ' || pg_temp.try_block('$post538$', $$grant delete on public.stock_movements to anon$$)
  || ' / ' || pg_temp.try_block('$post538$', $$alter table public.stock_movements disable trigger trg_zz_stock_movements_guard$$)
  || ' / ' || pg_temp.try_block('$post538$', $$revoke insert on public.stock_movements from authenticated$$)
  || ' / ' || pg_temp.try_block('$post538$', $$revoke update on public.stock_movements from service_role$$)
  || ' / ' || pg_temp.try_block('$post538$', $$alter trigger trg_zz_stock_movements_guard on public.stock_movements rename to trg_zz_stock_movements_guard2$$),
  '55000:s8b_postcheck:stock_movements.privileges drifted / 55000:s8b_postcheck:stock_movements.privileges drifted / '
  '55000:s8b_postcheck:triggers drifted / 55000:s8b_postcheck:stock_movements.privileges drifted / '
  '55000:s8b_postcheck:stock_movements.privileges drifted / 55000:s8b_postcheck:triggers drifted',
  'A4: the post-check stops the file when a privilege or a trigger is not as 0538 intends (a kept grant, a disabled or renamed guard, a lost INSERT, a lost service_role right)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.inventory_items where id in (:itN7, :itN0, :itSvc, :itFlag)),
  '0',
  'Z1: the undone attempts left no item row behind');

select * from finish();
rollback;
