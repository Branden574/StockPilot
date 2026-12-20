-- supabase/tests/0635_orders_are_created_through_the_placing_function.test.sql
-- pgTAP proof for the migration that makes order entry go through the
-- placing function and keeps rentals and kits off the public link.
--
-- The rules:
--   E1  An order header inserted by authenticated or anon exists only if the
--       transaction's own id was written to stockpilot.order_create (only
--       place_order_request does that, around its create call); anything else
--       is P0001, hint order_entry. The service role, the owner and definer
--       functions pass.
--   E2  An order line inserted by those roles exists only if stockpilot.
--       order_create (placing) or stockpilot.add_lines (add-lines) holds the
--       transaction's own id; anything else is P0001, hint order_lines_entry.
--   E3  A flag value of another transaction opens no gate; the flag is clear
--       after the placing function and the add-lines function return; the
--       add-lines flag does not open the header gate.
--   E4  public_link_eligible_items never lists a rental item or a kit, by an
--       entry or through the public pool; ordinary items still come back; it
--       is still callable by the service role only.
--
-- Sections: G (the objects, their text and rights), H (headers), L (lines),
-- P (the other placing functions), Q (the eligible set).
--
-- Personas (real `authenticated` calls with request.jwt.claim.sub):
--   mgr  manager of orgA     stf  staff assigned to whA (places orders)
--   own  owner of orgA

begin;
select plan(53);

\set orgA  '\'06350000-0000-4000-8000-00000000000a\''
\set orgP  '\'06350000-0000-4000-8000-00000000000b\''
\set own   '\'06350000-0000-4000-8000-0000000000a0\''
\set mgr   '\'06350000-0000-4000-8000-0000000000a1\''
\set stf   '\'06350000-0000-4000-8000-0000000000a2\''
\set cu    '\'06350000-0000-4000-8000-0000000000a3\''
\set whA   '\'06350000-0000-4000-8000-0000000000d1\''
\set whP   '\'06350000-0000-4000-8000-0000000000d2\''
\set custA '\'06350000-0000-4000-8000-0000000000c1\''
\set iOk   '\'06350000-0000-4000-8000-000000000f01\''
\set iOk2  '\'06350000-0000-4000-8000-000000000f02\''
\set iRent '\'06350000-0000-4000-8000-000000000f03\''
\set iKit  '\'06350000-0000-4000-8000-000000000f04\''
\set iPool '\'06350000-0000-4000-8000-000000000f05\''
\set iPoolR '\'06350000-0000-4000-8000-000000000f06\''
\set iPoolK '\'06350000-0000-4000-8000-000000000f07\''
\set iEntR '\'06350000-0000-4000-8000-000000000f08\''
\set iEntK '\'06350000-0000-4000-8000-000000000f09\''
\set iEnt  '\'06350000-0000-4000-8000-000000000f0a\''
\set iP1   '\'06350000-0000-4000-8000-000000000f0b\''
\set oSeed '\'06350000-0000-4000-8000-0000000000e1\''
\set lnk   '\'06350000-0000-4000-8000-0000000000b1\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, '0635-own@test.local', '{}'::jsonb),
  (:mgr, '0635-mgr@test.local', '{}'::jsonb),
  (:stf, '0635-stf@test.local', '{}'::jsonb),
  (:cu,  '0635-cu@test.local',  '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, '0635 Orders A', '0635-orders-a'),
  (:orgP, '0635 Portal P', '0635-portal-p');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner',   now()),
  (:orgA, :mgr, 'manager', now()),
  (:orgA, :stf, 'staff',   now()),
  (:orgP, :own, 'owner',   now());
insert into public.warehouses (id, organization_id, name, code, status, is_public_orderable) values
  (:whA, :orgA, '0635 Main',   'WH-0635A', 'active', true),
  (:whP, :orgP, '0635 Portal', 'WH-0635P', 'active', false);
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id, is_primary) values
  (:orgA, :stf, :whA, null, true);
insert into public.categories (id, organization_id, name, public_visibility) values
  ('06350000-0000-4000-8000-0000000000c8', :orgA, '0635 Public', 'public');
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, category_id, public_visibility,
   is_rental, is_bundle, awaiting_first_receipt, item_type, deleted_at) values
  (:iOk,    :orgA, :whA, 'X0635-OK',    'Fine item',        10, 'active', null, 'internal_only', false, false, false, 'product', null),
  (:iOk2,   :orgA, :whA, 'X0635-OK2',   'Fine item two',    10, 'active', null, 'internal_only', false, false, false, 'product', null),
  (:iRent,  :orgA, :whA, 'X0635-RNT',   'Rental item',      10, 'active', null, 'internal_only', true,  false, false, 'product', null),
  (:iKit,   :orgA, :whA, 'X0635-KIT',   'Kit stock',        10, 'active', null, 'internal_only', false, true,  false, 'product', null),
  (:iPool,  :orgA, :whA, 'X0635-POOL',  'Pool item',        10, 'active', '06350000-0000-4000-8000-0000000000c8', 'public', false, false, false, 'product', null),
  (:iPoolR, :orgA, :whA, 'X0635-POOLR', 'Pool rental',      10, 'active', '06350000-0000-4000-8000-0000000000c8', 'public', true,  false, false, 'product', null),
  (:iPoolK, :orgA, :whA, 'X0635-POOLK', 'Pool kit',         10, 'active', '06350000-0000-4000-8000-0000000000c8', 'public', false, true,  false, 'product', null),
  (:iEnt,   :orgA, :whA, 'X0635-ENT',   'Entry item',       10, 'active', null, 'internal_only', false, false, false, 'product', null),
  (:iEntR,  :orgA, :whA, 'X0635-ENTR',  'Entry rental',     10, 'active', null, 'internal_only', true,  false, false, 'product', null),
  (:iEntK,  :orgA, :whA, 'X0635-ENTK',  'Entry kit',        10, 'active', null, 'internal_only', false, true,  false, 'product', null),
  (:iP1,    :orgP, :whP, 'X0635-P1',    'Portal item',      10, 'active', null, 'internal_only', false, false, false, 'product', null);
-- One public link on whA (pool on, products and books on): three entries.
insert into public.public_request_links (id, organization_id, token_hash, name, active, include_public_pool,
                                         books_enabled, items_enabled, default_max_qty, created_by)
values (:lnk, :orgA, md5('0635-link-a') || md5('0635-link-b'), '0635 Link', true, true, true, true, 5, :mgr);
insert into public.public_link_catalog_entries (link_id, item_id) values (:lnk, :iEnt), (:lnk, :iEntR), (:lnk, :iEntK);
-- An order made by the owner role (a fixture), its requester the staff member.
insert into public.order_requests (id, organization_id, warehouse_id, status, source, requester_user_id, fulfillment_type)
values (:oSeed, :orgA, :whA, 'pending_approval', 'internal', :stf, 'pickup');
insert into public.order_request_lines (order_request_id, item_id, quantity_requested) values (:oSeed, :iOk, 1);
insert into public.customers (id, organization_id, name) values (:custA, :orgP, '0635 School');

-- One call as a role and a user: the result as text, or
-- ERR:<sqlstate>:<hint>:<detail> (a failed call's subtransaction is rolled
-- back with everything it wrote and every flag it raised).
create function pg_temp.run(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_hint text; v_detail text; v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_detail = pg_exception_detail;
    return 'ERR:' || v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_detail, '');
  end;
  return coalesce(v, 'null');
end $$;
-- A raw header insert (the shape a member's own order has), optionally with a
-- flag value written first in the same statement.
create function pg_temp.raw_header(p_as text, p_sub uuid, p_flag text default null, p_flag_name text default 'stockpilot.order_create')
returns text language sql as $$
  select pg_temp.run(p_as, p_sub, format($f$
    with f as (select case when %L::text is null then null else set_config(%L, %L, true) end)
    insert into public.order_requests (organization_id, warehouse_id, requester_user_id, source, status, fulfillment_type, notes)
    select '06350000-0000-4000-8000-00000000000a'::uuid, '06350000-0000-4000-8000-0000000000d1'::uuid,
           coalesce(%L::uuid, '06350000-0000-4000-8000-0000000000a2'::uuid), 'internal', 'pending_approval', 'pickup', 'raw header'
      from f returning notes $f$, p_flag, p_flag_name, p_flag, p_sub))
$$;
-- A raw line insert on the seed order.
create function pg_temp.raw_line(p_as text, p_sub uuid, p_flag text default null, p_flag_name text default 'stockpilot.order_create')
returns text language sql as $$
  select pg_temp.run(p_as, p_sub, format($f$
    with f as (select case when %L::text is null then null else set_config(%L, %L, true) end)
    insert into public.order_request_lines (order_request_id, item_id, quantity_requested)
    select '06350000-0000-4000-8000-0000000000e1'::uuid, '06350000-0000-4000-8000-000000000f02'::uuid, 1
      from f returning quantity_requested::text $f$, p_flag, p_flag_name, p_flag))
$$;
create function pg_temp.req(p_placer uuid, p_wh uuid, p_lines jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'organization_id', '06350000-0000-4000-8000-00000000000a', 'placer_user_id', p_placer,
    'surface', 'web', 'warehouse_id', p_wh, 'fulfillment_type', 'pickup', 'delivery_charter_id', null,
    'on_behalf_name', null, 'on_behalf_email', null, 'notes', '0635 placed', 'needed_by', null, 'lines', p_lines)
$$;
create function pg_temp.k(p_n integer) returns text language sql as $$
  select '06359000-0000-4000-8000-' || lpad(to_hex(p_n), 12, '0')
$$;
-- One key of an answer as text (a failed call's ERR text passes through).
create function pg_temp.jget(p text, k text) returns text language sql as $$
  select case when p like 'ERR:%' then p else p::jsonb ->> k end
$$;
create function pg_temp.q(p_sql text) returns text language plpgsql as $$
declare v text; begin execute p_sql into v; return v; end $$;
create temp table ans (tag text primary key, r text);

-- Guard the fixtures: a silently missing row would let an assertion pass for
-- the wrong reason.
do $$ begin
  if (select count(*) from public.order_requests where id = '06350000-0000-4000-8000-0000000000e1') <> 1
     or (select count(*) from public.inventory_items where organization_id = '06350000-0000-4000-8000-00000000000a') <> 10 then
    raise exception '0635 fixtures missing';
  end if;
end $$;

-- ═══ G. The objects, their text and their rights ══════════════════════════
select is(
  (select string_agg(p.proname || '=' || (select l.lanname from pg_language l where l.oid = p.prolang) || '/' || p.prosecdef || '/' || coalesce(p.proconfig::text, '')
                     || '/' || pg_get_userbyid(p.proowner)
                     || '/' || has_function_privilege('authenticated', p.oid, 'EXECUTE')
                     || '/' || has_function_privilege('service_role', p.oid, 'EXECUTE')
                     || '/' || has_function_privilege('anon', p.oid, 'EXECUTE'), E'\n' order by p.proname)
     from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('tg_order_requests_entry_gate', 'tg_order_request_lines_entry_gate')),
  'tg_order_request_lines_entry_gate=plpgsql/false/{"search_path=public, pg_temp"}/postgres/false/false/false' || E'\n'
  || 'tg_order_requests_entry_gate=plpgsql/false/{"search_path=public, pg_temp"}/postgres/false/false/false',
  'G1: the two gate functions are plpgsql, SECURITY INVOKER, owned by postgres, with a fixed search path, and no API role may execute them');

select is(
  (select string_agg(c.relname || '|' || t.tgname || '|' || t.tgenabled::text || '|'
                     || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '), E'\n' order by c.relname, t.tgname)
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where t.tgname in ('trg_aa_order_requests_entry_gate', 'trg_aa_order_request_lines_entry_gate') and not t.tgisinternal),
  'order_request_lines|trg_aa_order_request_lines_entry_gate|O|CREATE TRIGGER trg_aa_order_request_lines_entry_gate BEFORE INSERT ON public.order_request_lines FOR EACH ROW EXECUTE FUNCTION tg_order_request_lines_entry_gate()' || E'\n'
  || 'order_requests|trg_aa_order_requests_entry_gate|O|CREATE TRIGGER trg_aa_order_requests_entry_gate BEFORE INSERT ON public.order_requests FOR EACH ROW EXECUTE FUNCTION tg_order_requests_entry_gate()',
  'G2: each gate is one enabled BEFORE INSERT FOR EACH ROW trigger on its own table, and nothing else');

select is(
  (select string_agg(c.relname || ':' || x.names, E'\n' order by c.relname)
     from (select t.tgrelid, string_agg(t.tgname, ',' order by t.tgname collate "C") as names
             from pg_trigger t
            where t.tgrelid in ('public.order_requests'::regclass, 'public.order_request_lines'::regclass)
              and not t.tgisinternal and (t.tgtype & 2) = 2 and (t.tgtype & 4) = 4
            group by t.tgrelid) x
     join pg_class c on c.oid = x.tgrelid),
  'order_request_lines:trg_aa_order_request_lines_entry_gate,trg_zz_order_request_lines_guard,trg_zz_order_request_lines_replacement_guard,trg_zz_order_request_lines_zz_order_visibility' || E'\n'
  || 'order_requests:trg_aa_order_requests_entry_gate,trg_assign_order_request_number,trg_zz_order_requests_insert_guard,trg_zz_order_requests_replacement_link_ins',
  'G3: each gate fires first among its table''s BEFORE INSERT triggers (name order), before the order-number lock and every guard');

select is(
  (select md5(string_agg(t.tgname || '|' || t.tgenabled::text || '|' || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '),
                         E'\n' order by t.tgname collate "C"))
     from pg_trigger t where t.tgrelid = 'public.order_requests'::regclass and not t.tgisinternal
      -- Re-pinned by db/order-rental-line-refusals: the census of the other triggers leaves out the approval rule for rental lines too.
      and t.tgname <> 'trg_aa_order_requests_entry_gate' and t.tgname <> 'trg_order_requests_zzz_rental_line_refusal')
  || '|' ||
  (select md5(string_agg(t.tgname || '|' || t.tgenabled::text || '|' || regexp_replace(pg_get_triggerdef(t.oid), 'FUNCTION (public\.)?', 'FUNCTION '),
                         E'\n' order by t.tgname collate "C"))
     from pg_trigger t where t.tgrelid = 'public.order_request_lines'::regclass and not t.tgisinternal
      and t.tgname <> 'trg_aa_order_request_lines_entry_gate'),
  '4737b59c28806a3a1a845267a87f9444|37fa047a40b2d723671f40c4c1090513',
  'G4: every other trigger of the two tables is the one it was (names, events, timing, conditions, functions)');

select is(
  (select md5(regexp_replace(p.prosrc, '[^\n]*-- order_create flag\n', '', 'g'))
          || '|' || ((length(p.prosrc) - length(replace(p.prosrc, '-- order_create flag', ''))) / length('-- order_create flag'))
          || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '')
          || '|' || has_function_privilege('authenticated', p.oid, 'EXECUTE')
          || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')
          || '|' || has_function_privilege('service_role', p.oid, 'EXECUTE')
          || '|' || pg_get_userbyid(p.proowner)
     from pg_proc p where p.oid = 'public.place_order_request(jsonb, text)'::regprocedure),
  'a4cf1de70cf0bf8000fb0dff585a7a98|2|false|{"search_path=public, pg_temp",lock_timeout=5s}|true|false|false|postgres',
  'G5: place_order_request is its old body byte for byte plus exactly two tagged lines (stripped, the old md5), still INVOKER with the same settings, EXECUTE to authenticated only');

select is(
  (select position('perform set_config(''stockpilot.order_create'', pg_current_xact_id()::text, true); -- order_create flag' in p.prosrc) > 0
          and position('perform set_config(''stockpilot.order_create'', '''', true); -- order_create flag' in p.prosrc)
              > position('perform set_config(''stockpilot.order_create'', pg_current_xact_id()::text, true); -- order_create flag' in p.prosrc)
          and position('v_row := public.create_order_request(' in p.prosrc)
              > position('perform set_config(''stockpilot.order_create'', pg_current_xact_id()::text, true); -- order_create flag' in p.prosrc)
          and position('end checks;' in p.prosrc)
              > position('perform set_config(''stockpilot.order_create'', '''', true); -- order_create flag' in p.prosrc)
     from pg_proc p where p.oid = 'public.place_order_request(jsonb, text)'::regprocedure),
  true,
  'G6: the flag is raised with the transaction''s own id before the create call and cleared after it, inside the checks block');

select is(
  (select md5(p.prosrc) || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '')
          || '|' || has_function_privilege('authenticated', p.oid, 'EXECUTE')
          || '|' || has_function_privilege('service_role', p.oid, 'EXECUTE')
          || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')
     from pg_proc p where p.oid = 'public.create_order_request(jsonb, jsonb)'::regprocedure),
  '4d65cef6c569a8c2c699fd9d5c8b77d5|false|{search_path=public}|true|true|false',
  'G7: create_order_request is byte for byte what it was and keeps EXECUTE for authenticated and service_role (anon none)');

select is(
  (select coalesce(string_agg(p.proname, ',' order by p.proname collate "C"), 'none')
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosrc like '%set\_config(''stockpilot.order\_create''%')
  || '|' ||
  (select coalesce(string_agg(p.proname, ',' order by p.proname collate "C"), 'none')
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosrc like '%set\_config(''stockpilot.add\_lines''%')
  || '|' ||
  (select string_agg(n.nspname || '.' || p.proname, ',' order by n.nspname collate "C", p.proname collate "C")
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_temp%'
      and p.prosrc ~* 'insert[[:space:]]+into[[:space:]]+(public[.])?(order_requests|order_request_lines)\y'),
  'place_order_request|add_order_request_lines|public._return_replacement_issue,public.add_order_request_lines,public.create_order_request,public.insert_order_request_with_lines',
  'G8: flag census: only the placing function raises order_create, only the add-lines function raises add_lines; the writers of the two tables are the four known functions');

select is(
  (select md5(string_agg(a.attname, ',' order by a.attname)) from pg_attribute a
    where a.attrelid = 'public.order_requests'::regclass and a.attnum > 0 and not a.attisdropped
      and has_column_privilege('authenticated', a.attrelid, a.attnum, 'insert'))
  || '|' ||
  (select md5(string_agg(a.attname, ',' order by a.attname)) from pg_attribute a
    where a.attrelid = 'public.order_request_lines'::regclass and a.attnum > 0 and not a.attisdropped
      and has_column_privilege('authenticated', a.attrelid, a.attnum, 'insert'))
  || '|' || has_table_privilege('anon', 'public.order_requests', 'insert')
  || '|' || has_table_privilege('anon', 'public.order_request_lines', 'insert')
  || '|' || has_table_privilege('service_role', 'public.order_requests', 'insert')
  || '|' || has_table_privilege('service_role', 'public.order_request_lines', 'insert'),
  '8c993f4f0fb7514a013c6c0fe40c11ec|05d93532fe4de2ed5efaf78f41cfe7e0|false|false|true|true',
  'G9: the table rights are unchanged (the columns authenticated may insert, nothing for anon, INSERT for service_role)');

set local search_path = public, extensions;
select is(
  (select string_agg(pol.polrelid::regclass::text || ':' || md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
            || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                  from unnest(pol.polroles) x)
            || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-') || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-')),
          ',' order by pol.polname)
     from pg_policy pol where pol.polname in ('order_requests_insert', 'order_request_lines_insert')),
  'order_request_lines:97dbb3db04cc882488fe0a09a822559d,order_requests:de3ed539b4472100cc42a6c40f271fa5',
  'G10: the two insert rules are the text they were (no policy is altered; the migration pins the same text in its preflight)');
reset search_path;

select is(
  (select p.prosrc ~ 'and not coalesce\(i\.is_rental, false\)' and p.prosrc ~ 'and not coalesce\(i\.is_bundle, false\)'
          and p.prolang = (select oid from pg_language where lanname = 'sql') and p.prosecdef and p.provolatile = 's'
          and coalesce(p.proconfig::text, '') = '{search_path=public}'
          and has_function_privilege('service_role', p.oid, 'EXECUTE')
          and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
          and not has_function_privilege('anon', p.oid, 'EXECUTE')
     from pg_proc p where p.oid = 'public.public_link_eligible_items(uuid, uuid)'::regprocedure),
  true,
  'G11: public_link_eligible_items carries the rental and kit terms and is still SQL, STABLE, SECURITY DEFINER, search_path public, EXECUTE for service_role only');

-- ═══ H. Order headers ═════════════════════════════════════════════════════
select is(pg_temp.raw_header('authenticated', :stf),
  'ERR:P0001:order_entry:',
  'H1: a member''s raw header insert (a valid own order) is refused with the hint order_entry');
select is(pg_temp.raw_header('authenticated', :mgr),
  'ERR:P0001:order_entry:',
  'H2: a manager''s raw header insert is refused the same way');
select is(
  pg_temp.run('authenticated', :stf, format('select (public.create_order_request(%L::jsonb, %L::jsonb)).id::text',
    jsonb_build_object('organization_id', :orgA, 'warehouse_id', :whA, 'requester_user_id', :stf, 'fulfillment_type', 'pickup'),
    jsonb_build_array(jsonb_build_object('item_id', :iOk, 'quantity', 1)))),
  'ERR:P0001:order_entry:',
  'H3: calling create_order_request directly as a member is refused (it passes only when the placing function called it)');
select is(pg_temp.raw_header('authenticated', :stf, '1'),
  'ERR:P0001:order_entry:',
  'H4: a flag value that is not this transaction''s id opens no gate');
select is(pg_temp.raw_header('authenticated', :stf, (pg_current_xact_id()::text::bigint + 1)::text),
  'ERR:P0001:order_entry:',
  'H5: neither does the next transaction''s id (the value must be exactly this transaction''s)');
select is(pg_temp.raw_header('authenticated', :stf, pg_current_xact_id()::text, 'stockpilot.add_lines'),
  'ERR:P0001:order_entry:',
  'H6: the add-lines flag, even holding this transaction''s id, does not open the header gate');
insert into ans values ('H7', pg_temp.run('authenticated', :stf, format('select public.place_order_request(%L::jsonb, %L)::text',
  pg_temp.req(:stf, :whA, jsonb_build_array(jsonb_build_object('item_id', :iOk, 'quantity', 2))), pg_temp.k(1))));
select is((select pg_temp.jget(r, 'outcome') from ans where tag = 'H7'), 'placed',
  'H7: the placing function still places the order for a member');
select is(
  (select o.requester_user_id::text || '|' || o.status || '|' || o.source || '|' || (select count(*) from public.order_request_lines l where l.order_request_id = o.id)
     || '|' || (select l.quantity_requested::text from public.order_request_lines l where l.order_request_id = o.id)
     from public.order_requests o where o.notes = '0635 placed'),
  :stf || '|pending_approval|internal|1|2.0000',
  'H8: the placed order is the member''s own, pending approval, with its line');
select is(coalesce(current_setting('stockpilot.order_create', true), ''), '',
  'H9: the flag is clear after the placing function returned (the value is empty)');
select is(pg_temp.raw_header('authenticated', :stf),
  'ERR:P0001:order_entry:',
  'H10: a raw header insert later in the same transaction as a placed order is still refused (the flag does not stay raised)');
select is(pg_temp.jget(pg_temp.run('authenticated', :stf, format('select public.place_order_request(%L::jsonb, %L)::text',
  pg_temp.req(:stf, :whA, jsonb_build_array(jsonb_build_object('item_id', :iOk, 'quantity', 2))), pg_temp.k(1))), 'replay'),
  'true',
  'H11: the same key replays the answer and writes nothing new');
select is(pg_temp.raw_header('service_role', null),
  'raw header',
  'H12: the service role''s insert is not held by the gate');
select is(pg_temp.raw_header('postgres', null),
  'raw header',
  'H13: nor is the owner''s');
grant select, insert on public.order_requests to anon;
select is(pg_temp.raw_header('anon', null),
  'ERR:P0001:order_entry:',
  'H14: the signed-out role is refused by the gate itself (given the table right in this test, to prove the gate and not the right refuses)');
revoke select, insert on public.order_requests from anon;
select is(left(pg_temp.raw_header('anon', null), 9),
  'ERR:42501',
  'H15: and without that right the signed-out role is refused by the right');
select is(pg_temp.raw_header('authenticated', :stf, pg_current_xact_id()::text),
  'raw header',
  'H16: with the flag holding this transaction''s id the gate opens (only the placing function raises it)');
do $$ begin perform set_config('stockpilot.order_create', '', true); perform set_config('stockpilot.add_lines', '', true); end $$;

-- ═══ L. Order lines ═══════════════════════════════════════════════════════
select is(pg_temp.raw_line('authenticated', :stf),
  'ERR:P0001:order_lines_entry:',
  'L1: a requester''s raw line insert on an order is refused with the hint order_lines_entry');
select is(pg_temp.raw_line('authenticated', :mgr),
  'ERR:P0001:order_lines_entry:',
  'L2: a manager''s raw line insert is refused the same way');
select is(pg_temp.raw_line('authenticated', :stf, '1'),
  'ERR:P0001:order_lines_entry:',
  'L3: an order_create value that is not this transaction''s id opens no line gate');
select is(pg_temp.raw_line('authenticated', :stf, '1', 'stockpilot.add_lines'),
  'ERR:P0001:order_lines_entry:',
  'L4: nor does an add_lines value that is not this transaction''s id');
select is(pg_temp.raw_line('authenticated', :stf, pg_current_xact_id()::text, 'stockpilot.order_create'),
  '1.0000',
  'L5: the placing flag with this transaction''s id opens the line gate');
do $$ begin perform set_config('stockpilot.order_create', '', true); perform set_config('stockpilot.add_lines', '', true); end $$;
select is(pg_temp.raw_line('authenticated', :stf, pg_current_xact_id()::text, 'stockpilot.add_lines'),
  '1.0000',
  'L6: the add-lines flag with this transaction''s id opens the line gate');
do $$ begin perform set_config('stockpilot.order_create', '', true); perform set_config('stockpilot.add_lines', '', true); end $$;
select is(pg_temp.raw_line('service_role', null),
  '1.0000',
  'L7: the service role''s line insert is not held by the gate');
select is(pg_temp.raw_line('postgres', null),
  '1.0000',
  'L8: nor is the owner''s');
grant select, insert on public.order_request_lines to anon;
select is(pg_temp.raw_line('anon', null),
  'ERR:P0001:order_lines_entry:',
  'L8b: the signed-out role is refused by the line gate itself (given the table right in this test)');
revoke select, insert on public.order_request_lines from anon;
insert into ans values ('L9', pg_temp.run('authenticated', :stf, format('select public.add_order_request_lines(%L, %L::jsonb)::text',
  :oSeed, jsonb_build_array(jsonb_build_object('itemId', :iEnt, 'quantity', 3)))));
select is((select pg_temp.jget(r, 'added') from ans where tag = 'L9'), '["' || :iEnt || '"]',
  'L9: the add-lines function still adds a line to the member''s own order');
select is(coalesce(current_setting('stockpilot.add_lines', true), ''), '',
  'L10: the add-lines flag is clear after the function returned');
select is(pg_temp.raw_line('authenticated', :stf),
  'ERR:P0001:order_lines_entry:',
  'L11: a raw line insert later in the same transaction is refused again');
select is(
  (select count(*)::text from public.order_request_lines l join public.order_requests o on o.id = l.order_request_id where o.notes = '0635 placed'),
  '1',
  'L12: the placed order''s line was created by the placing function (one line)');

-- ═══ P. The other placing paths ═══════════════════════════════════════════
select is(
  pg_temp.jget(pg_temp.run('service_role', null, format('select public.insert_order_request_with_lines(%L::jsonb, %L::jsonb)::text',
    jsonb_build_object('organization_id', :orgA, 'warehouse_id', :whA, 'status', 'pending_approval', 'source', 'portal',
                       'requester_user_id', :stf, 'requester_name', 'P1 Customer', 'fulfillment_type', 'pickup', 'notes', 'P1 portal'),
    jsonb_build_array(jsonb_build_object('item_id', :iOk, 'quantity_requested', 1, 'unit_cost_at_request', 2)))), 'id') not like 'ERR:%',
  true,
  'P1: the portal''s one write (header and lines as the service role) still creates its order');
select is(
  pg_temp.run('service_role', null, format('select public.insert_order_request_with_lines(%L::jsonb, %L::jsonb, %L)::text',
    jsonb_build_object('organization_id', :orgA, 'warehouse_id', :whA, 'status', 'pending_confirmation', 'source', 'public_link',
                       'requester_email', 'p2-visitor@example.org', 'requester_name', 'P2 Visitor', 'fulfillment_type', 'pickup',
                       'notes', 'P2 link', 'confirmation_token_hash', md5('p2-a') || md5('p2-b'),
                       'confirmation_token_expires_at', now() + interval '1 day'),
    jsonb_build_array(jsonb_build_object('item_id', :iOk, 'quantity_requested', 1, 'unit_cost_at_request', 2)),
    md5('p2-c') || md5('p2-d'))) like 'ERR:%',
  false,
  'P2: the public link''s one write still creates its order');
select is(
  (select count(*)::text from public.order_requests o where o.notes in ('P1 portal', 'P2 link'))
  || '|' || (select count(*)::text from public.order_request_lines l join public.order_requests o on o.id = l.order_request_id where o.notes in ('P1 portal', 'P2 link')),
  '2|2',
  'P3: both orders and their lines exist');
select is(
  pg_temp.jget(pg_temp.run('service_role', null, format('select public.place_portal_order_request(%L::jsonb, %L::jsonb, %L)::text',
    jsonb_build_object('organization_id', :orgP, 'warehouse_id', :whP, 'status', 'pending_approval', 'source', 'portal',
                       'customer_id', :custA, 'requester_user_id', :cu, 'requester_email', 'buyer@example.org',
                       'requester_name', 'School office', 'notes', 'P4 portal key', 'fulfillment_type', 'pickup'),
    jsonb_build_array(jsonb_build_object('item_id', :iP1, 'quantity_requested', 1, 'unit_cost_at_request', 2, 'unit_price_at_request', null)),
    pg_temp.k(40))), 'outcome'),
  'placed',
  'P4: the portal''s placing function (service role) still places its order');
select is(
  pg_temp.run('authenticated', :stf, format('select public.place_portal_order_request(%L::jsonb, %L::jsonb, %L)::text', '{}', '[]', pg_temp.k(41))),
  'ERR:42501::',
  'P5: a signed-in member still cannot call the portal''s placing function (EXECUTE for the service role only)');

-- ═══ Q. The public link's eligible set ════════════════════════════════════
select is(
  (select string_agg(i.sku, ',' order by i.sku)
     from public.public_link_eligible_items(:lnk, :whA) e join public.inventory_items i on i.id = e.item_id),
  'X0635-ENT,X0635-POOL',
  'Q1: the eligible set holds the ordinary entry item and the ordinary pool item, and no rental item or kit, whether it came by an entry or through the public pool');
select is(
  (select count(*)::text from public.public_link_eligible_items(:lnk, :whA) e
    where e.item_id in (:iRent, :iKit, :iPoolR, :iPoolK, :iEntR, :iEntK)),
  '0',
  'Q2: none of the six rental and kit items (entries and pool) is in the eligible set');
select is(
  (select string_agg(e.max_qty::text, ',' order by e.item_id) from public.public_link_eligible_items(:lnk, :whA) e),
  '5,5',
  'Q3: the ordinary items keep the link''s default quantity');
select is(
  pg_temp.run('authenticated', :stf, format('select count(*)::text from public.public_link_eligible_items(%L, %L)', :lnk, :whA))
  || ' ' || pg_temp.run('anon', null, format('select count(*)::text from public.public_link_eligible_items(%L, %L)', :lnk, :whA))
  || ' ' || pg_temp.run('service_role', null, format('select count(*)::text from public.public_link_eligible_items(%L, %L)', :lnk, :whA)),
  'ERR:42501:: ERR:42501:: 2',
  'Q4: only the service role may call it');
update public.inventory_items set is_rental = false where id = :iEntR;
select is(
  (select count(*)::text from public.public_link_eligible_items(:lnk, :whA) e where e.item_id = :iEntR),
  '1',
  'Q5: the rental term is the one that leaves a rental item out (it returns once it is not a rental)');
update public.inventory_items set is_bundle = false where id = :iEntK;
select is(
  (select count(*)::text from public.public_link_eligible_items(:lnk, :whA) e where e.item_id = :iEntK),
  '1',
  'Q6: the kit term is the one that leaves a kit out (it returns once it is not a kit)');

-- ═══ R. What the other fixtures rely on ═══════════════════════════════════
select is(
  (select count(*)::text from public.order_requests where organization_id = :orgA),
  '7',
  'R1: the orders in orgA are the seed, the placed order, the two service-role orders and the three raw headers that were allowed (H12, H13, H16)');
select is(
  (select string_agg(n.c, ',' order by n.c) from (select count(*)::text as c from public.order_requests where notes = 'raw header') n),
  '3',
  'R2: the service role''s, the owner''s and the flagged member''s raw headers exist (three), none of the refused ones');

select * from finish();
rollback;
