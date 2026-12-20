-- supabase/tests/0632_every_record_keeps_a_warehouse.test.sql
-- pgTAP proof for migration 0632: every inventory record keeps a warehouse.
--   * inventory_items.warehouse_id is NOT NULL;
--   * the reference inventory_items_warehouse_id_fkey to warehouses is ON DELETE NO ACTION (it was SET NULL), same
--     name, validated, simple match, not deferrable; the second reference (inventory_items_warehouse_charter_fk) is
--     as it was (RESTRICT);
--   * a record with no warehouse is refused to every persona, an update that clears the warehouse is refused to the
--     service role too, a warehouse that still holds a record cannot be deleted and the record keeps it, an empty
--     warehouse can still be deleted, and one statement that removes an organization removes its records and
--     warehouses together.
-- No policy, function or grant is read here: those are unchanged by the migration and pinned by their own files.
--
-- Personas (organization A): own owner, adm admin, mgr manager, stf staff assigned to whA, vwr viewer assigned to
-- whA. The service role is its own caller. Warehouses of A: whA (holds the fixture record), whE (empty).
--
-- A. The catalog says what the migration did.
-- B. A record with no warehouse is refused: insert, for every persona (the viewer is refused by the row security rule
--    that is read first), and an update that clears it for the service role (the API roles are refused by the guard).
-- C. Warehouse deletes: refused while a record is held, allowed when empty.
-- D. An organization delete removes its records and warehouses in one statement.
-- E. Nothing the refused writes left changed.
--
-- Roles: fixtures as the test superuser. Each attempt runs inside a subtransaction that is always undone.
-- begin/rollback: nothing leaks. Namespace 06320000; undo code XX632.

begin;

select plan(19);

-- The session rule is taken out of this transaction (the test acts as signed-in personas without a second step).
do $s632$ declare t text; n name; begin
foreach t in array array['public.inventory_items'] loop
  for n in select polname from pg_policy
            where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')
              and polrelid = t::regclass
  loop execute format('drop policy %I on %s', n, t); end loop;
end loop;
end $s632$;

\set orgA '\'06320000-0000-0000-0000-00000000000a\''
\set orgC '\'06320000-0000-0000-0000-00000000000c\''
\set own  '\'06320000-0000-0000-0000-0000000000a1\''
\set adm  '\'06320000-0000-0000-0000-0000000000a2\''
\set mgr  '\'06320000-0000-0000-0000-0000000000a3\''
\set stf  '\'06320000-0000-0000-0000-0000000000a5\''
\set vwr  '\'06320000-0000-0000-0000-0000000000a6\''
\set whA  '\'06320000-0000-0000-0000-0000000000d1\''
\set whE  '\'06320000-0000-0000-0000-0000000000d2\''
\set whC  '\'06320000-0000-0000-0000-0000000000d3\''
\set itA  '\'06320000-0000-0000-0000-000000000101\''
\set itC  '\'06320000-0000-0000-0000-000000000102\''
\set itC2 '\'06320000-0000-0000-0000-000000000103\''
\set chC  '\'06320000-0000-0000-0000-000000000501\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 'i632-own@i632.test', '{}'::jsonb),
  (:adm, 'i632-adm@i632.test', '{}'::jsonb),
  (:mgr, 'i632-mgr@i632.test', '{}'::jsonb),
  (:stf, 'i632-stf@i632.test', '{}'::jsonb),
  (:vwr, 'i632-vwr@i632.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'I632 Org A', 'i632-org-a'),
  (:orgC, 'I632 Org C', 'i632-org-c');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:orgA, :own, 'owner',   now(), false),
  (:orgA, :adm, 'admin',   now(), false),
  (:orgA, :mgr, 'manager', now(), false),
  (:orgA, :stf, 'staff',   now(), false),
  (:orgA, :vwr, 'viewer',  now(), false);
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'I632 Main',  'WH-I632A', 'active'),
  (:whE, :orgA, 'I632 Spare', 'WH-I632E', 'active'),
  (:whC, :orgC, 'I632 Third', 'WH-I632C', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stf, :whA, true),
  (:orgA, :vwr, :whA, true);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, item_type) values
  (:itA, :orgA, :whA, 'I632-A', 'Folding table', 0, 'active', 'asset');
-- organization C: a charter on its warehouse, one record with the charter, one without, a receipt-free shape that the
-- organization delete has to take apart in one statement
insert into public.charters (id, organization_id, name, code) values
  (:chC, :orgC, 'I632 Charter', 'CH-I632');
insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values
  (:orgC, :whC, :chC);
insert into public.inventory_items (id, organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type) values
  (:itC,  :orgC, :whC, :chC, 'I632-C',  'Stack chair', 0, 'active', 'asset'),
  (:itC2, :orgC, :whC, null, 'I632-C2', 'Floor lamp',  0, 'active', 'asset');

-- ══ Helpers ══════════════════════════════════════════════════════════════
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
-- One statement as p_as (with p_sub's claims), ALWAYS undone: 'ok:<rows>[:<p_check>]' (p_check as the superuser inside
-- the undone subtransaction), else '<sqlstate>:<hint or ->:<message>'.
create function pg_temp.attempt(p_as text, p_sub uuid, p_sql text, p_check text default null)
returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_n bigint; v_seen text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_n = row_count;
    perform set_config('role', 'none', true);
    if p_check is not null then
      execute p_check into v_seen;
    end if;
    raise exception using errcode = 'XX632', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  perform set_config('role', 'none', true);
  if v_state = 'XX632' then
    return 'ok:' || v_n::text || coalesce(':' || v_seen, '');
  end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;

create temp table persona (who text primary key, id uuid);
insert into persona (who, id) values ('own', :own), ('adm', :adm), ('mgr', :mgr), ('stf', :stf), ('vwr', :vwr);

create function pg_temp.each(p_who text[], p_sql text)
returns text language plpgsql as $$
declare v text := ''; w text;
begin
  foreach w in array p_who loop
    v := v || case when v = '' then '' else ', ' end || w || '='
           || pg_temp.attempt('authenticated', (select p.id from persona p where p.who = w), format(p_sql, w));
  end loop;
  return v;
end $$;

-- ══ A. The catalog ════════════════════════════════════════════════════════
select is(
  (select a.attnotnull from pg_attribute a
    where a.attrelid = 'public.inventory_items'::regclass and a.attname = 'warehouse_id'),
  true,
  'A1: inventory_items.warehouse_id is NOT NULL');
select is(
  (select string_agg(c.conname || ':' || c.confdeltype::text || c.confupdtype::text || c.confmatchtype::text
                     || ':' || c.condeferrable::text || ':' || c.condeferred::text || ':' || c.convalidated::text
                     || ':' || c.confrelid::regclass::text, ',' order by c.conname)
     from pg_constraint c
    where c.conrelid = 'public.inventory_items'::regclass and c.contype = 'f'
      and c.conkey = array[(select attnum from pg_attribute where attrelid = 'public.inventory_items'::regclass and attname = 'warehouse_id')]),
  'inventory_items_warehouse_id_fkey:aas:false:false:true:warehouses',
  'A2: the one reference from warehouse_id to warehouses is inventory_items_warehouse_id_fkey, NO ACTION on delete and update, simple match, not deferrable, validated');
select is(
  (select c.conname || ':' || c.confdeltype::text || c.confupdtype::text || c.confmatchtype::text || ':' || c.convalidated::text
          || ':' || c.confrelid::regclass::text || ':' || array_length(c.conkey, 1)::text
     from pg_constraint c
    where c.conrelid = 'public.inventory_items'::regclass and c.conname = 'inventory_items_warehouse_charter_fk'),
  'inventory_items_warehouse_charter_fk:rcs:true:warehouse_charters:2',
  'A3: the second reference (warehouse, charter) is as it was: RESTRICT on delete, CASCADE on update, simple match, validated');
select is(
  (select count(*)::int from pg_constraint c
    where c.conrelid = 'public.inventory_items'::regclass and c.conname like '%0632%'),
  0,
  'A4: the migration left no temporary constraint behind');
select is(
  (select count(*)::int from public.inventory_items where warehouse_id is null),
  0,
  'A5: no record has an empty warehouse');

-- ══ B. A record with no warehouse is refused ═══════════════════════════════
select is(
  pg_temp.each(array['own', 'adm', 'mgr', 'stf', 'vwr'],
    $q$insert into public.inventory_items (organization_id, warehouse_id, sku, name, quantity_on_hand, status, item_type)
       values ('06320000-0000-0000-0000-00000000000a', null, 'I632-N-%1$s', 'Banquet table', 0, 'active', 'asset')$q$),
  'own=23502:-:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint, '
  || 'adm=23502:-:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint, '
  || 'mgr=23502:-:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint, '
  || 'stf=23502:-:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint, '
  || 'vwr=42501:-:new row violates row-level security policy for table "inventory_items"',
  'B1: an insert with no warehouse is refused for the owner, admin, manager and staff by the column; the viewer is refused by the row security rule that is read first');
select is(
  pg_temp.attempt('service_role', null,
    $q$insert into public.inventory_items (organization_id, warehouse_id, sku, name, quantity_on_hand, status, item_type)
       values ('06320000-0000-0000-0000-00000000000a', null, 'I632-N-SR', 'Banquet table', 0, 'active', 'asset')$q$),
  '23502:-:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'B2: an insert with no warehouse by the service role is refused by the column');
select is(
  pg_temp.attempt('postgres', null,
    $q$insert into public.inventory_items (organization_id, sku, name, quantity_on_hand, status, item_type)
       values ('06320000-0000-0000-0000-00000000000a', 'I632-N-DF', 'Banquet table', 0, 'active', 'asset')$q$),
  '23502:-:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'B3: an insert that names no warehouse column at all (the table owner) is refused by the column');
select is(
  pg_temp.attempt('service_role', null,
    format('update public.inventory_items set warehouse_id = null where id = %L', :itA)),
  '23502:-:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'B4: an update that clears the warehouse by the service role is refused by the column');
select is(
  pg_temp.each(array['own', 'adm', 'mgr'],
    format('update public.inventory_items set warehouse_id = null where id = %L', :itA)),
  'own=23514:-:Item must remain assigned to a warehouse., adm=23514:-:Item must remain assigned to a warehouse., '
  || 'mgr=23514:-:Item must remain assigned to a warehouse.',
  'B5: an update that clears the warehouse by the owner, admin and manager is refused by the guard, in its own words, as before');
select is(
  pg_temp.attempt('service_role', null,
    format('update public.inventory_items set warehouse_id = %L where id = %L', :whE, :itA),
    format('select warehouse_id::text from public.inventory_items where id = %L', :itA)),
  'ok:1:06320000-0000-0000-0000-0000000000d2',
  'B6: an update that moves a record to another warehouse of the organization still works for the service role');

-- ══ C. Warehouse deletes ══════════════════════════════════════════════════
select is(
  pg_temp.attempt('service_role', null,
    format('delete from public.warehouses where id = %L', :whA)),
  '23503:-:update or delete on table "warehouses" violates foreign key constraint "inventory_items_warehouse_id_fkey" on table "inventory_items"',
  'C1: deleting a warehouse that still holds a record is refused (23503) for the service role');
select is(
  (select warehouse_id::text from public.inventory_items where id = :itA),
  '06320000-0000-0000-0000-0000000000d1',
  'C2: after that refusal the record keeps its warehouse');
select is(
  pg_temp.attempt('service_role', null,
    format('delete from public.warehouses where id = %L', :whE)),
  'ok:1',
  'C3: deleting an empty warehouse still works for the service role');
select is(
  pg_temp.attempt('service_role', null,
    format('delete from public.warehouses where id = %L', :whC)),
  '23503:-:update or delete on table "warehouses" violates foreign key constraint "inventory_items_warehouse_id_fkey" on table "inventory_items"',
  'C4: a warehouse whose records carry a charter and a warehouse with records of no charter are both held by the same rule');
select is(
  pg_temp.each(array['own', 'adm', 'mgr'], format('delete from public.warehouses where id = %L', :whE)),
  'own=42501:-:permission denied for table warehouses, adm=42501:-:permission denied for table warehouses, '
  || 'mgr=42501:-:permission denied for table warehouses',
  'C5: the API roles still hold no delete on warehouses (0364)');

-- ══ D. An organization delete removes records and warehouses in one statement ═
select is(
  pg_temp.attempt('service_role', null,
    format('delete from public.organizations where id = %L', :orgC),
    format($c$select (select count(*) from public.inventory_items where organization_id = %L)::text
                    || '/' || (select count(*) from public.warehouses where organization_id = %L)::text
                    || '/' || (select count(*) from public.warehouse_charters where organization_id = %L)::text$c$,
           :orgC, :orgC, :orgC)),
  'ok:1:0/0/0',
  'D1: deleting an organization with records (one with a charter, one without), its warehouse and charter removes them all in the one statement');

-- ══ E. Nothing the refused writes left changed ═════════════════════════════
select is(
  (select count(*)::int from public.inventory_items where sku like 'I632-N-%'),
  0,
  'E1: no record of the refused inserts exists');
select is(
  (select count(*)::int from public.inventory_items where organization_id = :orgA)
  || '/' || (select count(*)::int from public.warehouses where organization_id = :orgA),
  '1/2',
  'E2: organization A still has its one record and its two warehouses');

select * from finish();
rollback;
