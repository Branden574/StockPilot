-- supabase/tests/0564_privileges_no_caller_uses.test.sql
-- Proves migration 0564 (privileges no caller uses, docket S9 part one).
--
-- PART R  (R1-R6)   The six report functions: service_role holds EXECUTE on
--                   none, authenticated on all, anon and PUBLIC on none; the
--                   bodies are the pinned ones and name no role; a call with
--                   no user is refused 42501 for every role (service_role
--                   included, with EXECUTE granted back inside the test);
--                   a manager's answer and a non-member's refusal are kept.
-- PART G  (G1-G3)   maintenance_request_attachments: INSERT goes from anon
--                   and authenticated, every other privilege stays, a user's
--                   insert is refused by privilege, the server's insert works.
-- PART T  (T1-T6)   TRUNCATE, REFERENCES, TRIGGER and MAINTAIN: no relation
--                   gives either role any of them (a planted grant is seen),
--                   the postgres role's defaults give neither (in public and
--                   database-wide), a new table or view gets none, and
--                   service_role keeps all four where it held them.
-- PART K  (K1-K5)   Kept working for each default role: a manager's receipt
--                   is posted and replayed through its retry key, staff read
--                   their items, a viewer reads nothing it could not, anon
--                   keeps what it held, service_role writes and truncates.
-- PART P  (P1-P6)   The preflight, replayed from the statements the CLI
--                   recorded: refuses a second run, passes on the state
--                   before 0564, names each planted drift.
-- PART A  (A1-A4)   The post-check, replayed the same way: passes, and names
--                   a planted change of another privilege (lock-out guard),
--                   a restored privilege and a restored default.
-- PART Z  (Z1)      Every undone attempt changed nothing.
--
-- Persona calls run as `authenticated` with request.jwt.claim.sub set, through
-- pg_temp.att, which works inside a subtransaction that is always undone.
-- Namespace 05640000. Run via `supabase test db` after `supabase db reset`.

begin;
select plan(34);

\set orgA   '\'05640000-0000-4000-8000-00000000000a\''
\set orgB   '\'05640000-0000-4000-8000-00000000000b\''
\set mgrA   '\'05640000-0000-4000-8000-0000000000a1\''
\set stfA   '\'05640000-0000-4000-8000-0000000000a2\''
\set vwrA   '\'05640000-0000-4000-8000-0000000000a3\''
\set mgrB   '\'05640000-0000-4000-8000-0000000000b1\''
\set wh     '\'05640000-0000-4000-8000-0000000000c1\''
\set item   '\'05640000-0000-4000-8000-0000000000d1\''
\set po     '\'05640000-0000-4000-8000-0000000000e1\''
\set poline '\'05640000-0000-4000-8000-0000000000f1\''
\set req    '\'05640000-0000-4000-8000-0000000000a9\''

-- ── Fixtures (test superuser: RLS does not apply) ──────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:mgrA, 'manager-a@example.test', '{}'::jsonb),
  (:stfA, 'staff-a@example.test',   '{}'::jsonb),
  (:vwrA, 'viewer-a@example.test',  '{}'::jsonb),
  (:mgrB, 'manager-b@example.test', '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  (:orgA, '0564 Org A', 'org-0564-a'),
  (:orgB, '0564 Org B', 'org-0564-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :mgrA, 'manager', now()),
  (:orgA, :stfA, 'staff',   now()),
  (:orgA, :vwrA, 'viewer',  now()),
  (:orgB, :mgrB, 'manager', now());
insert into public.warehouses (id, organization_id, name, code, status)
  values (:wh, :orgA, '0564 Warehouse', 'WH-0564', 'active');
insert into public.inventory_items
  (id, organization_id, warehouse_id, name, sku, quantity_on_hand, status, tracking_type)
  values (:item, :orgA, :wh, '0564 Widget', 'SKU-0564', 0, 'active', 'none');
insert into public.purchase_orders (id, organization_id, po_number, status)
  values (:po, :orgA, 'PO-0564', 'ordered');
insert into public.purchase_order_items
  (id, organization_id, purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost)
  values (:poline, :orgA, :po, :item, 10, 0, 5);
insert into public.maintenance_requests
  (id, organization_id, requester_user_id, requester_name_snapshot, subject, description)
  values (:req, :orgA, :stfA, 'Staff A', 'Fixture request', 'Made-up text.');

create temp table t564 (k text primary key, v text);
grant all on t564 to authenticated, service_role;

create temp table fns (fn text primary key, sig regprocedure not null);
insert into fns values
  ('report_movement_type_summary',  'public.report_movement_type_summary(uuid, timestamptz)'),
  ('report_top_movers',             'public.report_top_movers(uuid, timestamptz, integer)'),
  ('report_shrinkage_totals',       'public.report_shrinkage_totals(uuid, timestamptz)'),
  ('report_item_out_movements',     'public.report_item_out_movements(uuid, timestamptz)'),
  ('report_bundle_activity',        'public.report_bundle_activity(uuid, timestamptz)'),
  ('report_bundle_component_value', 'public.report_bundle_component_value(uuid, timestamptz)');

-- The statements the CLI recorded for a migration version that contain p_tag.
create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;

-- One statement as an API role, inside a subtransaction that is always
-- undone: 'ok:<rows>' or 'ERR:<sqlstate>:<message>'.
create function pg_temp.att(p_role text, p_sub text, p_sql text) returns text language plpgsql as $$
declare v_n bigint; v_state text; v_msg text;
begin
  begin
    execute format('set local role %I', p_role);
    perform set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true);
    execute p_sql;
    get diagnostics v_n = row_count;
    raise exception using errcode = 'XX564', message = 'undo ' || v_n;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX564' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || v_msg;
end $$;

-- A recorded block run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0564', p_tag);
    raise exception using errcode = 'XX564', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX564' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The state before 0564 as far as the preflight reads it: the six bodies
-- with their test of the calling role put back (rebuilt from the live text),
-- and service_role's EXECUTE back.
create function pg_temp.pre_state() returns text language plpgsql as $$
declare r record; v_def text;
begin
  for r in select f.sig from fns f loop
    v_def := replace(pg_get_functiondef(r.sig),
      E'if (select auth.uid()) is null then\n    raise exception ''unauthenticated'' using errcode = ''42501'', hint = ''unauthenticated'';\n  elsif',
      E'if (select auth.uid()) is null then\n    if current_user <> ''service_role'' then\n      raise exception ''unauthenticated'' using errcode = ''42501'', hint = ''unauthenticated'';\n    end if;\n  elsif');
    execute v_def;
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
  return 'ok';
end $$;

-- ══ R. The report functions ════════════════════════════════════════════════
select is(
  (select count(*) from fns f where has_function_privilege('service_role', f.sig, 'execute')),
  0::bigint,
  'R1: service_role cannot execute any of the six report functions');

select is(
  (select count(*) from fns f
    where has_function_privilege('authenticated', f.sig, 'execute')
      and not has_function_privilege('anon', f.sig, 'execute')
      and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       where p.oid = f.sig and a.grantee = 0)),
  6::bigint,
  'R2: authenticated can execute all six; anon and PUBLIC none');

select is(
  (select string_agg(f.fn || '|' || md5(p.prosrc), E'\n' order by f.fn)
     from fns f join pg_proc p on p.oid = f.sig
    where p.prosrc !~ 'service_role' and not p.prosecdef
      and p.prosrc ~ $re$if \(select auth\.uid\(\)\) is null then\s+raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';\s+elsif$re$),
  E'report_bundle_activity|b1a1c669d65bb8b9ab68104941d10ce9\n'
  'report_bundle_component_value|121aa414ae7314df080886f3a41d3eed\n'
  'report_item_out_movements|237823f53d503b9c787e9c481d6a8de5\n'
  'report_movement_type_summary|42233e0aa916ae19bb416d3f1f56180c\n'
  'report_shrinkage_totals|9b5bcbea4bce96eb397fb554df28157a\n'
  'report_top_movers|3345ef4a35b5db0be5da578b4888fdec',
  'R3: no body names a role, each refuses a call with no user first, and each is the pinned body (SECURITY INVOKER)');

-- EXECUTE back for this test only (undone): the body itself refuses.
grant execute on function public.report_top_movers(uuid, timestamptz, integer) to service_role;
select is(
  pg_temp.att('service_role', '', $$ select * from public.report_top_movers('05640000-0000-4000-8000-00000000000a'::uuid, now() - interval '30 days', 5) $$),
  'ERR:42501:unauthenticated',
  'R4: service_role with no user is refused 42501 unauthenticated by the body itself');
revoke execute on function public.report_top_movers(uuid, timestamptz, integer) from service_role;

insert into public.stock_movements
  (organization_id, item_id, movement_type, quantity_change, previous_quantity, new_quantity)
  values (:orgA, :item, 'adjust', -2, 5, 3);
select is(
  pg_temp.att('authenticated', :mgrA, $$ select * from public.report_top_movers('05640000-0000-4000-8000-00000000000a'::uuid, now() - interval '30 days', 5) $$),
  'ok:1',
  'R5: a manager of the organization still gets the answer (one mover) through the caller''s own client');
select is(
  pg_temp.att('authenticated', :mgrB, $$ select * from public.report_top_movers('05640000-0000-4000-8000-00000000000a'::uuid, now() - interval '30 days', 5) $$)
  || ' / ' ||
  pg_temp.att('authenticated', '', $$ select * from public.report_top_movers('05640000-0000-4000-8000-00000000000a'::uuid, now() - interval '30 days', 5) $$),
  'ERR:42501:forbidden / ERR:42501:unauthenticated',
  'R6: another organization''s manager is refused forbidden, a signed-in role with no user unauthenticated');

-- ══ G. maintenance_request_attachments ═════════════════════════════════════
select is(
  (select array_agg(r || ':' || p order by r, p)
     from unnest(array['anon', 'authenticated', 'service_role']) r,
          unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
    where has_table_privilege(r, 'public.maintenance_request_attachments', p)),
  array['anon:DELETE', 'anon:SELECT', 'anon:UPDATE',
        'authenticated:DELETE', 'authenticated:SELECT', 'authenticated:UPDATE',
        'service_role:DELETE', 'service_role:INSERT', 'service_role:SELECT', 'service_role:UPDATE'],
  'G1: only service_role inserts into maintenance_request_attachments; SELECT, UPDATE and DELETE are as they were (their policies decide)');

select is(
  pg_temp.att('authenticated', :stfA, format($$ insert into public.maintenance_request_attachments
      (organization_id, maintenance_request_id, storage_path, original_filename, safe_filename, mime_type, byte_size, uploaded_by)
      values (%L, %L, 'x/y/z.jpg', 'a.jpg', 'a.jpg', 'image/jpeg', 10, %L) $$, :orgA, :req, :stfA)),
  'ERR:42501:permission denied for table maintenance_request_attachments',
  'G2: the requester''s own insert is refused by privilege, before any policy');

select is(
  pg_temp.att('service_role', '', format($$ insert into public.maintenance_request_attachments
      (organization_id, maintenance_request_id, storage_path, original_filename, safe_filename, mime_type, byte_size, uploaded_by)
      values (%L, %L, %L, 'a.jpg', 'a.jpg', 'image/jpeg', 10, %L) $$,
      :orgA, :req, :orgA || '/' || :req || '/05640000-0000-4000-8000-000000000001.jpg', :stfA)),
  'ok:1',
  'G3: the server''s own insert (service_role, as the finalize step does) still works');

-- ══ T. TRUNCATE, REFERENCES, TRIGGER and MAINTAIN ═════════════════════════
create function pg_temp.four_held() returns bigint language sql as $$
  select count(*)
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
     and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')
$$;
select is(pg_temp.four_held(), 0::bigint,
  'T1: no relation in public gives anon or authenticated TRUNCATE, REFERENCES, TRIGGER or MAINTAIN');

-- Mutation control: a planted grant is seen by the same query.
grant truncate on table public.organizations to authenticated;
select is(pg_temp.four_held(), 1::bigint, 'T1b control: a planted TRUNCATE grant to authenticated is counted');
revoke truncate on table public.organizations from authenticated;

select is(
  (select array_agg(case when d.defaclnamespace = 0 then '(database-wide)' else d.defaclnamespace::regnamespace::text end || ':'
                    || a.grantee::regrole::text || ':' || a.privilege_type order by 1)
     from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
    where d.defaclrole = 'postgres'::regrole
      and (d.defaclnamespace = 'public'::regnamespace or d.defaclnamespace = 0)
      and d.defaclobjtype = 'r'
      and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
      and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')),
  null::text[],
  'T2: the postgres role''s default table privileges, in public and database-wide, give anon and authenticated none of the four');

create table public.t564_probe (id int primary key);
create view public.t564_probe_view as select id from public.t564_probe;
select is(
  (select array_agg(t || ':' || r || ':' || p order by t, r, p)
     from unnest(array['public.t564_probe', 'public.t564_probe_view']) t,
          unnest(array['anon', 'authenticated']) r,
          unnest(array['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p
    where has_table_privilege(r, t, p)),
  null::text[],
  'T3: a table or view created now gives anon and authenticated none of the four');
select ok(
  (select bool_and(has_table_privilege('service_role', t, p))
     from unnest(array['public.inventory_items', 'public.organizations', 'public.organization_members']) t,
          unnest(array['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN', 'SELECT', 'INSERT', 'UPDATE', 'DELETE']) p),
  'T4: service_role keeps all eight privileges on the tables it held them on');
drop view public.t564_probe_view;
drop table public.t564_probe;

select is(
  (select array_agg(r || ':' || p order by r, p)
     from unnest(array['anon', 'authenticated']) r,
          unnest(array['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p
    where has_table_privilege(r, 'public.stock_movements', p)
       or has_table_privilege(r, 'public.shipments', p)
       or has_table_privilege(r, 'public.idempotency_keys', p)),
  null::text[],
  'T5: the tables the earlier slices left the four on (stock movements, shipments, retry keys) hold none');

select is(
  pg_temp.att('authenticated', :mgrA, $$ truncate public.inventory_items $$)
  || ' / ' || pg_temp.att('anon', '', $$ truncate public.inventory_items $$)
  || ' / ' || pg_temp.att('authenticated', :mgrA, $$ create trigger t564_x before insert on public.inventory_items for each row execute function public.tg_inventory_items_guard() $$),
  'ERR:42501:permission denied for table inventory_items / ERR:42501:permission denied for table inventory_items / ERR:42501:permission denied for table inventory_items',
  'T6: TRUNCATE is refused by privilege for both roles, and so is CREATE TRIGGER for a manager (no TRIGGER privilege)');

-- ══ K. Kept working, per default role ═════════════════════════════════════
set local role authenticated;
select set_config('request.jwt.claim.sub', :mgrA, true);
do $$
declare v_id uuid;
begin
  for i in 1..2 loop
    select r.id into v_id
      from public.post_receipt_v2(
        '05640000-0000-4000-8000-0000000000e1'::uuid,
        '05640000-0000-4000-8000-0000000000c1'::uuid,
        jsonb_build_array(jsonb_build_object(
          'po_line_id', '05640000-0000-4000-8000-0000000000f1',
          'qty_received', 2, 'qty_accepted', 2, 'qty_rejected', 0, 'unit_cost', 5)),
        'receipt-0564', 'hash-0564', null) r;
    insert into t564 values ('receipt-' || i, v_id::text);
  end loop;
end $$;
reset role;

select is(
  (select v from t564 where k = 'receipt-2'),
  (select v from t564 where k = 'receipt-1'),
  'K1: a manager''s receipt is posted, and the same call again answers the first receipt through its retry key');
select is(
  (select array[(select count(*) from public.receipts where purchase_order_id = :po)::numeric,
                (select quantity_on_hand from public.inventory_items where id = :item),
                (select count(*) from public.idempotency_keys
                  where organization_id = :orgA and scope = 'receipt' and key = 'receipt-0564'
                    and status = 'completed')::numeric]),
  array[1, 2, 1]::numeric[],
  'K2: one receipt, stock on record up once, the key recorded as completed');

select is(
  pg_temp.att('authenticated', :stfA, $$ select id from public.organizations $$)
  || ' / ' || pg_temp.att('authenticated', :vwrA, $$ select id from public.organizations $$)
  || ' / ' || pg_temp.att('authenticated', :mgrA, $$ update public.inventory_items set name = name $$),
  'ok:1 / ok:1 / ok:1',
  'K3: staff and a viewer still read their organization and a manager still updates an item');
select ok(
  has_table_privilege('anon', 'public.maintenance_request_attachments', 'SELECT')
  and has_table_privilege('authenticated', 'public.maintenance_request_attachments', 'DELETE')
  and has_table_privilege('authenticated', 'public.inventory_items', 'UPDATE')
  and has_table_privilege('authenticated', 'public.inventory_items', 'SELECT'),
  'K4: the privileges the apps use are still there (anon SELECT where it had it, authenticated SELECT and UPDATE on items, DELETE on photo rows)');
select is(
  pg_temp.att('service_role', '', $$ update public.inventory_items set name = name $$),
  'ok:1',
  'K5: service_role still writes the tables it wrote');

-- ══ P. The preflight, replayed from the recorded statements ════════════════
select ok(
  pg_temp.try_block('$pre564$', null) like '55000:s9_privileges_preflight:%',
  'P1: run again on the state after 0564 the preflight refuses (55000, s9_privileges_preflight): a second run changes nothing');
select is(pg_temp.try_block('$pre564$', 'select pg_temp.pre_state()'), 'ok',
  'P2: on the state before 0564 (bodies with their role test, service_role EXECUTE back) the preflight passes');
select ok(
  pg_temp.try_block('$pre564$', $q$select pg_temp.pre_state();
      create or replace function public.report_top_movers(p_organization_id uuid, p_since timestamptz, p_limit int default 50)
      returns table (item_id uuid, sku text, name text, total_in numeric, total_out numeric, movement_count bigint)
      language plpgsql stable security invoker set search_path = public set plan_cache_mode = force_custom_plan
      as $f$ begin return; end $f$$q$) ~ '^55000:s9_privileges_preflight:.*report_top_movers.* drifted',
  'P3: a changed report body is named as drifted');
select ok(
  pg_temp.try_block('$pre564$', $q$select pg_temp.pre_state();
      revoke execute on function public.report_bundle_activity(uuid, timestamptz) from authenticated$q$)
    ~ 'report_bundle_activity.* is not executable by authenticated',
  'P4: a report function authenticated cannot execute is named (the lock-out guard)');
select ok(
  pg_temp.try_block('$pre564$', $q$select pg_temp.pre_state();
      alter table public.maintenance_request_attachments rename to maintenance_request_attachments_x$q$)
    ~ 'public.maintenance_request_attachments missing',
  'P5: a missing maintenance table is named');
select ok(
  pg_temp.try_block('$pre564$', $q$select pg_temp.pre_state();
      alter function public.report_top_movers(uuid, timestamptz, integer) security definer$q$)
    ~ 'report_top_movers.* drifted',
  'P6: a report function turned SECURITY DEFINER is named as drifted');

-- ══ A. The post-check, replayed ═══════════════════════════════════════════
create function pg_temp.fp() returns text language sql as $$
  select md5(coalesce(string_agg(c.relname || '|' || ro.rolname || '|' || a.privilege_type || '|' || a.is_grantable::text,
                                 ',' order by c.relname, ro.rolname, a.privilege_type), ''))
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    cross join lateral aclexplode(c.relacl) a
    join pg_roles ro on ro.oid = a.grantee
   where c.relkind in ('r', 'v', 'm', 'p', 'f')
     and pg_get_userbyid(c.relowner) = 'postgres'
     and ro.rolname in ('anon', 'authenticated', 'service_role')
     and not (ro.rolname in ('anon', 'authenticated')
              and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'))
     and not (c.relname = 'maintenance_request_attachments' and a.privilege_type = 'INSERT'
              and ro.rolname in ('anon', 'authenticated'))
$$;
create function pg_temp.set_fp() returns text language sql as $$
  select set_config('stockpilot.s9_privileges_before', pg_temp.fp(), true)
$$;
select is(pg_temp.try_block('$post564$', 'select pg_temp.set_fp()'), 'ok',
  'A1: the post-check passes on the state after 0564 when the recorded fingerprint is the current one');
select ok(
  pg_temp.try_block('$post564$', $q$select pg_temp.set_fp(); revoke select on public.inventory_items from authenticated$q$)
    ~ 'another privilege of anon, authenticated or service_role changed',
  'A2: the lock-out guard: a privilege taken away beyond the file''s own is seen');
select ok(
  pg_temp.try_block('$post564$', $q$select pg_temp.set_fp(); grant truncate on public.organizations to authenticated$q$)
    ~ 'of the four privileges are still held',
  'A3: one of the four left on a public relation is seen');
select ok(
  pg_temp.try_block('$post564$', $q$select pg_temp.set_fp();
      alter default privileges for role postgres in schema public grant maintain on tables to anon$q$)
    ~ 'default privileges of the four remain',
  'A4: one of the four left in the default privileges is seen');
select ok(
  pg_temp.try_block('$post564$', $q$select pg_temp.set_fp(); grant execute on function public.report_top_movers(uuid, timestamptz, integer) to service_role$q$)
    ~ 'report_top_movers.* has the wrong execute grants',
  'A5: service_role''s EXECUTE put back is seen');
select ok(
  pg_temp.try_block('$post564$', $q$select pg_temp.set_fp(); grant insert on public.maintenance_request_attachments to authenticated$q$)
    ~ 'still gives anon or authenticated INSERT',
  'A6: INSERT put back on the maintenance table is seen');

-- ══ Z. Every undone attempt changed nothing ═══════════════════════════════
select is(
  array[pg_temp.four_held()::text,
        (select count(*)::text from fns f where has_function_privilege('service_role', f.sig, 'execute')),
        coalesce(nullif(current_setting('stockpilot.s9_privileges_before', true), ''), 'unset'),
        has_table_privilege('authenticated', 'public.maintenance_request_attachments', 'insert')::text],
  array['0', '0', 'unset', 'false'],
  'Z1: after every undone attempt: none of the four held, no service_role EXECUTE, no fingerprint left behind, no INSERT');

select * from finish();
rollback;
