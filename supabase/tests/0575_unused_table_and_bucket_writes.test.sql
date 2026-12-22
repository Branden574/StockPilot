-- supabase/tests/0575_unused_table_and_bucket_writes.test.sql
-- Proves migration 0575 (write rules complete, slice G: tables and a bucket
-- that no app writes as a member).
--
-- PART D  (D1-D6)   Catalog: the five tables keep exactly their SELECT
--                   policy and row level security; no API role holds INSERT,
--                   UPDATE or DELETE on them and both keep SELECT; the
--                   server's role keeps all four; the size-count-training
--                   bucket keeps only its read rule; the tables and the
--                   bucket this file leaves alone (shipments, shipment_lines,
--                   outbox_events, cycle-count-scans) are unchanged.
-- PART R  (R1-R7)   Refused: every API role, insert, update and delete, on
--                   each of the five tables; a staff member's upload to the
--                   bucket; a manager's delete of a stored training photo.
-- PART K  (K1-K6)   Kept working: members read their organization's rows of
--                   each table through its SELECT rule and a member of
--                   another organization reads none; the server's role
--                   inserts, updates and deletes each table; the server
--                   stores a training photo (the real flow) and a member of
--                   the organization reads it, another organization's member
--                   does not.
-- PART P  (P1-P8)   The preflight, replayed from the recorded statements:
--                   refuses a second run, passes on the state before 0575,
--                   names a drifted rule, an unexpected rule, a rule on the
--                   bucket under another name, an API role that lost a
--                   privilege already, and the lock-out guard names a role
--                   that would be left without one it needs.
-- PART L  (L1-L6)   The lock prelude takes ACCESS EXCLUSIVE on the tables
--                   and the policy_grants tables; the post-check passes and
--                   names a policy, a privilege and a lost privilege.
-- PART Z  (Z1)      Every undone attempt changed nothing.
--
-- Persona calls run as the named role with request.jwt.claim.sub set,
-- through pg_temp.att (a subtransaction that is always undone).
-- Namespace 05750000. Run via `supabase test db` after `supabase db reset`.

begin;
-- Re-pinned by stack/0639: the pins follow the wrapped text of the rules; the replay of an earlier file's own checks (undone blocks only) runs on the rules as that file left them.
create function pg_temp.at0639(p_tbl text, p_pol text, p_md5 text) returns boolean language plpgsql as $$
declare v_sp text := current_setting('search_path'); v boolean;
begin
  perform set_config('search_path', '', true);
  select md5(coalesce(pg_get_expr(polqual, polrelid), '-') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')) = p_md5 into v
    from pg_policy where polrelid = ('public.' || quote_ident(p_tbl))::regclass and polname = p_pol;
  perform set_config('search_path', v_sp, true);
  return coalesce(v, false);
end $$;
create function pg_temp.back0639() returns void language plpgsql as $$
begin
  if pg_temp.at0639('bins', 'bins_delete', '6fe4e713003fb75f66409edb6ac7a4d2') then alter policy bins_delete on public.bins using (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))); end if;
  if pg_temp.at0639('bins', 'bins_insert', 'f0438b82d6859d3a5cb9349987ed00a4') then alter policy bins_insert on public.bins with check (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))); end if;
  if pg_temp.at0639('bins', 'bins_select', '775278cdde7684aa32149aad70440e80') then alter policy bins_select on public.bins using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = bins.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('bins', 'bins_update', 'fc49829687bd0f188e8fbc1094a2dfcb') then alter policy bins_update on public.bins using (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))) with check (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))); end if;
  if pg_temp.at0639('inventory_items', 'inventory_items_insert', '66c938d8b1327fd690c8ef1e9743c3da') then alter policy inventory_items_insert on public.inventory_items with check (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:create'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT public.category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_inventory(auth.uid(), warehouse_id, charter_id, 'write'::text)))); end if;
  if pg_temp.at0639('inventory_items', 'inventory_items_update', '0b3072fcf81e4f2f08914e471669b959') then alter policy inventory_items_update on public.inventory_items using (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))) with check (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT public.category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_inventory(auth.uid(), warehouse_id, charter_id, 'write'::text)))); end if;
  if pg_temp.at0639('inventory_stock', 'inventory_stock_select', 'f762c9b61b30661cb4dad6d25babb1c3') then alter policy inventory_stock_select on public.inventory_stock using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = inventory_stock.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('organization_members', 'organization_members_delete', 'cf184702c2bb3899bd2f1654aee9b710') then alter policy organization_members_delete on public.organization_members using (((user_id = auth.uid()) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))); end if;
  if pg_temp.at0639('putaway_moves', 'putaway_moves_select', '003fef6411308cb35e981d1a21d93cb6') then alter policy putaway_moves_select on public.putaway_moves using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = putaway_moves.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('tolerance_profiles', 'tolerance_profiles_select', 'd2107d7589f14ba8a8e6ace5768662c8') then alter policy tolerance_profiles_select on public.tolerance_profiles using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = tolerance_profiles.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(34);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
-- Re-pinned by 0621: the read privilege of inventory_stock and putaway_moves is given back inside each undone block, and the two tables answer a member's read with a refusal.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.import_jobs',
  'public.inventory_stock',
  'public.putaway_moves',
  'public.size_count_adjustments',
  'public.tolerance_profiles'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA   '\'05750000-0000-4000-8000-00000000000a\''
\set orgB   '\'05750000-0000-4000-8000-00000000000b\''
\set mgrA   '\'05750000-0000-4000-8000-0000000000a1\''
\set stfA   '\'05750000-0000-4000-8000-0000000000a2\''
\set stfB   '\'05750000-0000-4000-8000-0000000000b1\''
\set wh     '\'05750000-0000-4000-8000-0000000000c1\''
\set bin1   '\'05750000-0000-4000-8000-0000000000c2\''
\set bin2   '\'05750000-0000-4000-8000-0000000000c3\''
\set item   '\'05750000-0000-4000-8000-0000000000d1\''
\set sess   '\'05750000-0000-4000-8000-0000000000e1\''
\set photoA 'size-count-training'
\set obj1   '05750000-0000-4000-8000-00000000000a/05750000-0000-4000-8000-0000000000f1.jpg'
\set obj2   '05750000-0000-4000-8000-00000000000a/05750000-0000-4000-8000-0000000000f2.jpg'

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgrA, 'manager-a@example.test', '{}'::jsonb),
  (:stfA, 'staff-a@example.test', '{}'::jsonb),
  (:stfB, 'staff-b@example.test', '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  (:orgA, '0575 Org A', 'org-0575-a'),
  (:orgB, '0575 Org B', 'org-0575-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :mgrA, 'manager', now()),
  (:orgA, :stfA, 'staff',   now()),
  (:orgB, :stfB, 'staff',   now());
insert into public.warehouses (id, organization_id, name, code, status)
  values (:wh, :orgA, '0575 Warehouse', 'WH-0575', 'active');
insert into public.bins (id, organization_id, warehouse_id, code, name, bin_type) values
  (:bin1, :orgA, :wh, 'B1-0575', 'Bin one', 'storage'),
  (:bin2, :orgA, :wh, 'B2-0575', 'Bin two', 'storage');
insert into public.inventory_items
  (id, organization_id, warehouse_id, name, sku, quantity_on_hand, status, tracking_type)
  values (:item, :orgA, :wh, '0575 Widget', 'SKU-0575', 0, 'active', 'none');
insert into public.size_count_sessions (id, organization_id, started_by) values (:sess, :orgA, :mgrA);

-- One row of each table for orgA (planted as the owner).
insert into public.import_jobs (organization_id, user_id, entity, storage_path)
  values (:orgA, :mgrA, 'items', 'a/b.csv');
insert into public.inventory_stock (organization_id, warehouse_id, bin_id, item_id, qty_on_hand)
  values (:orgA, :wh, :bin1, :item, 1);
insert into public.putaway_moves (organization_id, warehouse_id, item_id, from_bin_id, to_bin_id, qty_base, movement_type, performed_by)
  values (:orgA, :wh, :item, :bin1, :bin2, 1, 'putaway', :mgrA);
insert into public.size_count_adjustments (session_id, organization_id, size, previous_quantity, new_quantity, delta)
  values (:sess, :orgA, 'M', 1, 2, 1);
insert into public.tolerance_profiles (organization_id, over_receipt_pct) values (:orgA, 5);
insert into storage.objects (bucket_id, name) values (:'photoA', :'obj1');

create function pg_temp.att(p_role text, p_sub text, p_sql text) returns text language plpgsql as $$
declare v_n bigint; v_state text; v_msg text;
begin
  begin
    execute format('set local role %I', p_role);
    perform set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true);
    execute p_sql;
    get diagnostics v_n = row_count;
    raise exception using errcode = 'XX575', message = 'undo ' || v_n;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX575' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || v_msg;
end $$;

-- The five writes (insert, update, delete) as SQL texts, per table.
create function pg_temp.ins_sql(p_t text) returns text language sql as $$
  select case p_t
    when 'import_jobs' then format($q$insert into public.import_jobs (organization_id, user_id, entity, storage_path) values (%L, %L, 'items', 'c/d.csv')$q$, '05750000-0000-4000-8000-00000000000a', '05750000-0000-4000-8000-0000000000a1')
    when 'inventory_stock' then format($q$insert into public.inventory_stock (organization_id, warehouse_id, bin_id, item_id, qty_on_hand) values (%L, %L, %L, %L, 2)$q$, '05750000-0000-4000-8000-00000000000a', '05750000-0000-4000-8000-0000000000c1', '05750000-0000-4000-8000-0000000000c3', '05750000-0000-4000-8000-0000000000d1')
    when 'putaway_moves' then format($q$insert into public.putaway_moves (organization_id, warehouse_id, item_id, from_bin_id, to_bin_id, qty_base, movement_type, performed_by) values (%L, %L, %L, %L, %L, 2, 'putaway', %L)$q$, '05750000-0000-4000-8000-00000000000a', '05750000-0000-4000-8000-0000000000c1', '05750000-0000-4000-8000-0000000000d1', '05750000-0000-4000-8000-0000000000c2', '05750000-0000-4000-8000-0000000000c3', '05750000-0000-4000-8000-0000000000a1')
    when 'size_count_adjustments' then format($q$insert into public.size_count_adjustments (session_id, organization_id, size, previous_quantity, new_quantity, delta) values (%L, %L, 'L', 1, 2, 1)$q$, '05750000-0000-4000-8000-0000000000e1', '05750000-0000-4000-8000-00000000000a')
    when 'tolerance_profiles' then format($q$insert into public.tolerance_profiles (organization_id, over_receipt_pct) values (%L, 7)$q$, '05750000-0000-4000-8000-00000000000a')
  end
$$;
create function pg_temp.upd_sql(p_t text) returns text language sql as $$
  select case p_t
    when 'import_jobs' then $q$update public.import_jobs set rows_total = 9$q$
    when 'inventory_stock' then $q$update public.inventory_stock set qty_on_hand = 9$q$
    when 'putaway_moves' then $q$update public.putaway_moves set notes = 'x'$q$
    when 'size_count_adjustments' then $q$update public.size_count_adjustments set reason = 'x'$q$
    when 'tolerance_profiles' then $q$update public.tolerance_profiles set over_receipt_pct = 9$q$
  end
$$;
create function pg_temp.tables() returns text[] language sql as $$
  select array['import_jobs', 'inventory_stock', 'putaway_moves', 'size_count_adjustments', 'tolerance_profiles']
$$;
-- The result of one command on every table, as role p_role, joined.
create function pg_temp.all_tables(p_role text, p_sub text, p_cmd text) returns text language plpgsql as $$
declare t text; v text := '';
begin
  foreach t in array pg_temp.tables() loop
    v := v || t || '=' || pg_temp.att(p_role, p_sub,
      case p_cmd when 'insert' then pg_temp.ins_sql(t) when 'update' then pg_temp.upd_sql(t)
                 when 'delete' then 'delete from public.' || t
                 else 'select * from public.' || t end) || E'\n';
  end loop;
  return v;
end $$;

create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    perform pg_temp.s6p_gate_off();
    grant select on table public.inventory_stock, public.putaway_moves to anon, authenticated;
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0575', p_tag);
    raise exception using errcode = 'XX575', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX575' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The state before 0575, rebuilt (the seven rules as they were, the three
-- write privileges back). Run in an undone subtransaction.
create function pg_temp.pre_state() returns text language plpgsql as $$
begin
  create policy "size-count-training manager delete" on storage.objects as permissive for delete to authenticated
    using (((bucket_id = 'size-count-training'::text) AND has_org_role(((storage.foldername(name))[1])::uuid, 'manager'::text)));
  create policy "size-count-training org write" on storage.objects as permissive for insert to authenticated
    with check (((bucket_id = 'size-count-training'::text) AND has_org_role(((storage.foldername(name))[1])::uuid, 'staff'::text)));
  create policy import_jobs_write on public.import_jobs as permissive for all to authenticated
    using (( SELECT has_org_role(import_jobs.organization_id, 'manager'::text) AS has_org_role))
    with check (( SELECT has_org_role(import_jobs.organization_id, 'manager'::text) AS has_org_role));
  create policy inventory_stock_write on public.inventory_stock as permissive for all to authenticated
    using (( SELECT has_org_role(inventory_stock.organization_id, 'staff'::text) AS has_org_role))
    with check ((( SELECT has_org_role(inventory_stock.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT warehouse_in_org(inventory_stock.warehouse_id, inventory_stock.organization_id) AS warehouse_in_org) AND ( SELECT bin_in_org(inventory_stock.bin_id, inventory_stock.organization_id) AS bin_in_org) AND ( SELECT item_in_org(inventory_stock.item_id, inventory_stock.organization_id) AS item_in_org)));
  create policy putaway_moves_write on public.putaway_moves as permissive for all to authenticated
    using (( SELECT has_org_role(putaway_moves.organization_id, 'staff'::text) AS has_org_role))
    with check ((( SELECT has_org_role(putaway_moves.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT warehouse_in_org(putaway_moves.warehouse_id, putaway_moves.organization_id) AS warehouse_in_org) AND ( SELECT bin_in_org(putaway_moves.from_bin_id, putaway_moves.organization_id) AS bin_in_org) AND ( SELECT bin_in_org(putaway_moves.to_bin_id, putaway_moves.organization_id) AS bin_in_org) AND ( SELECT item_in_org(putaway_moves.item_id, putaway_moves.organization_id) AS item_in_org)));
  create policy size_count_adjustments_insert on public.size_count_adjustments as permissive for insert to authenticated
    with check ((( SELECT has_org_role(size_count_adjustments.organization_id, 'staff'::text) AS has_org_role) AND ((operator_id IS NULL) OR (operator_id = ( SELECT auth.uid() AS uid))) AND (EXISTS ( SELECT 1
     FROM size_count_sessions s
    WHERE ((s.id = size_count_adjustments.session_id) AND (s.organization_id = size_count_adjustments.organization_id))))));
  create policy tolerance_profiles_write on public.tolerance_profiles as permissive for all to authenticated
    using (( SELECT has_org_role(tolerance_profiles.organization_id, 'manager'::text) AS has_org_role));
  grant insert, update, delete on table public.import_jobs, public.inventory_stock, public.putaway_moves,
    public.size_count_adjustments, public.tolerance_profiles to anon, authenticated;
  return 'ok';
end $$;

-- ══ D. Catalog ═════════════════════════════════════════════════════════════
select is(
  (select string_agg(c.relname || ':' || coalesce((select string_agg(p.polname || '/' || p.polcmd::text, ',' order by p.polname)
                                                    from pg_policy p where p.polrelid = c.oid and p.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')), '-')
                     || ':' || c.relrowsecurity::text, E'\n' order by c.relname)
     from pg_class c where c.oid = any (array['public.import_jobs'::regclass, 'public.inventory_stock'::regclass,
       'public.putaway_moves'::regclass, 'public.size_count_adjustments'::regclass, 'public.tolerance_profiles'::regclass])),
  E'import_jobs:import_jobs_select/r:true\ninventory_stock:inventory_stock_select/r:true\nputaway_moves:putaway_moves_select/r:true\nsize_count_adjustments:size_count_adjustments_select/r:true\ntolerance_profiles:tolerance_profiles_select/r:true',
  'D1: each of the five tables keeps row level security and exactly its SELECT policy');
select is(
  (select count(*) from unnest(pg_temp.tables()) t(t), unnest(array['anon', 'authenticated']) r(r), unnest(array['INSERT', 'UPDATE', 'DELETE']) p(p)
    where has_table_privilege(r.r, format('public.%I', t.t), p.p)),
  0::bigint,
  'D2: neither anon nor authenticated holds INSERT, UPDATE or DELETE on any of the five tables');
select is(
  (select count(*) from unnest(pg_temp.tables()) t(t), unnest(array['anon', 'authenticated']) r(r)
    where has_table_privilege(r.r, format('public.%I', t.t), 'SELECT'))
  || '|' ||
  (select count(*) from unnest(pg_temp.tables()) t(t), unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p(p)
    where has_table_privilege('service_role', format('public.%I', t.t), p.p)),
  '6|20',
  'D3: both API roles keep SELECT (on the three tables 0621 leaves it on) and the server''s role keeps all four privileges on each of the five tables');
select is(
  (select array_agg(pol.polname || ':' || pol.polcmd::text order by pol.polname)
     from pg_policy pol where pol.polrelid = 'storage.objects'::regclass and pol.polname like 'size-count-training%'),
  array['size-count-training org read:r'],
  'D4: the size-count-training bucket keeps only its read rule');
select is(
  (select array_agg(pol.polname || ':' || pol.polcmd::text order by pol.polname)
     from pg_policy pol where pol.polrelid = 'storage.objects'::regclass and pol.polname like 'cycle-count-scans%'),
  array['cycle-count-scans org read:r'],
  'D5: the cycle-count-scans bucket has only its read rule');
select is(
  (select count(*) from unnest(array['shipments', 'shipment_lines', 'outbox_events']) t(t), unnest(array['anon', 'authenticated']) r(r), unnest(array['INSERT', 'UPDATE', 'DELETE']) p(p)
    where has_table_privilege(r.r, format('public.%I', t.t), p.p)),
  0::bigint,
  'D6: shipments, shipment_lines and outbox_events give the API roles no write privilege');

-- ══ R. Refused ═════════════════════════════════════════════════════════════
select is(
  pg_temp.all_tables('authenticated', :mgrA, 'insert'),
  E'import_jobs=ERR:42501:permission denied for table import_jobs\ninventory_stock=ERR:42501:permission denied for table inventory_stock\nputaway_moves=ERR:42501:permission denied for table putaway_moves\nsize_count_adjustments=ERR:42501:permission denied for table size_count_adjustments\ntolerance_profiles=ERR:42501:permission denied for table tolerance_profiles\n',
  'R1: a manager cannot insert into any of the five tables');
select is(
  pg_temp.all_tables('authenticated', :mgrA, 'update'),
  E'import_jobs=ERR:42501:permission denied for table import_jobs\ninventory_stock=ERR:42501:permission denied for table inventory_stock\nputaway_moves=ERR:42501:permission denied for table putaway_moves\nsize_count_adjustments=ERR:42501:permission denied for table size_count_adjustments\ntolerance_profiles=ERR:42501:permission denied for table tolerance_profiles\n',
  'R2: a manager cannot update any of the five tables');
select is(
  pg_temp.all_tables('authenticated', :stfA, 'delete'),
  E'import_jobs=ERR:42501:permission denied for table import_jobs\ninventory_stock=ERR:42501:permission denied for table inventory_stock\nputaway_moves=ERR:42501:permission denied for table putaway_moves\nsize_count_adjustments=ERR:42501:permission denied for table size_count_adjustments\ntolerance_profiles=ERR:42501:permission denied for table tolerance_profiles\n',
  'R3: a staff member cannot delete from any of the five tables');
select is(
  pg_temp.all_tables('anon', '', 'insert') || pg_temp.all_tables('anon', '', 'update') || pg_temp.all_tables('anon', '', 'delete'),
  (select string_agg(t || '=ERR:42501:permission denied for table ' || t || E'\n', '' order by n)
     from unnest(pg_temp.tables()) with ordinality a(t, n))
  || (select string_agg(t || '=ERR:42501:permission denied for table ' || t || E'\n', '' order by n)
     from unnest(pg_temp.tables()) with ordinality a(t, n))
  || (select string_agg(t || '=ERR:42501:permission denied for table ' || t || E'\n', '' order by n)
     from unnest(pg_temp.tables()) with ordinality a(t, n)),
  'R4: a signed-out caller cannot write any of the five tables');
select is(
  pg_temp.att('authenticated', :stfA, format($$ insert into storage.objects (bucket_id, name) values ('size-count-training', %L) $$, :'obj2')),
  'ERR:42501:new row violates row-level security policy for table "objects"',
  'R5: a staff member cannot store a file in the size-count-training bucket');
select is(
  pg_temp.att('authenticated', :mgrA, format($$ select set_config('storage.allow_delete_query', 'true', true); delete from storage.objects where bucket_id = 'size-count-training' and name = %L $$, :'obj1')),
  'ok:0',
  'R6: a manager''s delete of a stored training photo (the direct-delete switch on) removes nothing');
select is(
  (select count(*) from storage.objects where bucket_id = 'size-count-training' and name = :'obj1'),
  1::bigint,
  'R7: the stored training photo is still there');

-- ══ K. Kept working ═══════════════════════════════════════════════════════
select is(
  pg_temp.all_tables('authenticated', :mgrA, 'select'),
  E'import_jobs=ok:1\ninventory_stock=ERR:42501:permission denied for table inventory_stock\nputaway_moves=ERR:42501:permission denied for table putaway_moves\nsize_count_adjustments=ok:1\ntolerance_profiles=ok:1\n',
  'K1: a manager reads their organization''s row of each of the five tables');
select is(
  pg_temp.all_tables('authenticated', :stfB, 'select'),
  E'import_jobs=ok:0\ninventory_stock=ERR:42501:permission denied for table inventory_stock\nputaway_moves=ERR:42501:permission denied for table putaway_moves\nsize_count_adjustments=ok:0\ntolerance_profiles=ok:0\n',
  'K2: a member of another organization reads none');
select is(
  pg_temp.all_tables('service_role', '', 'insert') ||
  pg_temp.all_tables('service_role', '', 'update') ||
  pg_temp.all_tables('service_role', '', 'delete'),
  E'import_jobs=ok:1\ninventory_stock=ok:1\nputaway_moves=ok:1\nsize_count_adjustments=ok:1\ntolerance_profiles=ok:1\n'
  || E'import_jobs=ok:1\ninventory_stock=ok:1\nputaway_moves=ok:1\nsize_count_adjustments=ok:1\ntolerance_profiles=ok:1\n'
  || E'import_jobs=ok:1\ninventory_stock=ok:1\nputaway_moves=ok:1\nsize_count_adjustments=ok:1\ntolerance_profiles=ok:1\n',
  'K3: the server''s role inserts, updates and deletes each of the five tables');
select is(
  pg_temp.att('service_role', '', format($$ insert into storage.objects (bucket_id, name) values ('size-count-training', %L) $$, :'obj2')),
  'ok:1',
  'K4: the server stores a training photo (the web service''s own upload)');
select is(
  pg_temp.att('authenticated', :stfA, format($$ select id from storage.objects where bucket_id = 'size-count-training' and name = %L $$, :'obj1')),
  'ok:1',
  'K5: a member of the organization reads a stored training photo (the read rule)');
select is(
  pg_temp.att('authenticated', :stfB, format($$ select id from storage.objects where bucket_id = 'size-count-training' and name = %L $$, :'obj1')),
  'ok:0',
  'K6: a member of another organization reads none');

-- ══ P. The preflight, replayed ════════════════════════════════════════════
select ok(
  pg_temp.try_block('$pre575$', null) ~ '^55000:unused_writes_preflight:.*(unexpected|drifted|missing|no longer holds)',
  'P1: run again on the state after 0575 the preflight refuses (55000, unused_writes_preflight)');
select is(pg_temp.try_block('$pre575$', 'select pg_temp.pre_state()'), 'ok',
  'P2: on the state before 0575 it passes');
select ok(
  pg_temp.try_block('$pre575$', $q$select pg_temp.pre_state(); alter policy tolerance_profiles_write on public.tolerance_profiles using (true)$q$)
    ~ '^55000:unused_writes_preflight:.*policy tolerance_profiles_write on public.tolerance_profiles drifted',
  'P3: a changed rule is named as drifted');
select ok(
  pg_temp.try_block('$pre575$', $q$select pg_temp.pre_state(); create policy import_jobs_extra on public.import_jobs for update to authenticated using (true)$q$)
    ~ '^55000:unused_writes_preflight:.*unexpected policy import_jobs_extra on public.import_jobs',
  'P4: an unexpected extra rule on a table is named');
select ok(
  pg_temp.try_block('$pre575$', $q$select pg_temp.pre_state(); create policy "training photos by another name" on storage.objects for insert to authenticated with check (bucket_id = 'size-count-training')$q$)
    ~ '^55000:unused_writes_preflight:.*unexpected rule training photos by another name names the size-count-training bucket',
  'P5: a write rule on the bucket under another name is named');
select ok(
  pg_temp.try_block('$pre575$', $q$select pg_temp.pre_state(); revoke delete on table public.putaway_moves from authenticated$q$)
    ~ '^55000:unused_writes_preflight:.*authenticated no longer holds DELETE on putaway_moves',
  'P6: an API role that already lost a write privilege is named');
select ok(
  pg_temp.try_block('$pre575$', $q$select pg_temp.pre_state(); revoke select on table public.import_jobs from authenticated$q$)
    ~ '^55000:unused_writes_lockout_guard:.*authenticated lacks SELECT on import_jobs',
  'P7: the lock-out guard names a role that would be left without SELECT');
select ok(
  pg_temp.try_block('$pre575$', $q$select pg_temp.pre_state(); revoke insert on table public.tolerance_profiles from service_role$q$)
    ~ '^55000:unused_writes_lockout_guard:.*service_role lacks INSERT on tolerance_profiles',
  'P8: the lock-out guard names a server role that lacks a privilege');

-- ══ L. The prelude and the post-check, replayed ═══════════════════════════
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_sql;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p') and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode = 'AccessExclusiveLock'
       and c.relname in ('import_jobs', 'inventory_stock', 'putaway_moves', 'size_count_adjustments',
                         'tolerance_profiles', 'objects', 'buckets', 'users', 'sessions');
    raise exception using errcode = 'XX575', message = 'undo';
  exception when sqlstate 'XX575' then
    null;
  end;
  return v;
end $$;
select is(
  pg_temp.locks_after(pg_temp.mig('0575', '$lock575$')),
  'auth.sessions=AccessExclusiveLock, auth.users=AccessExclusiveLock, public.import_jobs=AccessExclusiveLock, public.inventory_stock=AccessExclusiveLock, public.putaway_moves=AccessExclusiveLock, public.size_count_adjustments=AccessExclusiveLock, public.tolerance_profiles=AccessExclusiveLock, storage.buckets=AccessExclusiveLock, storage.objects=AccessExclusiveLock',
  'L1: the prelude takes ACCESS EXCLUSIVE on the five tables, storage.objects and the policy_grants tables, and nothing is held after it is undone');
select is(pg_temp.try_block('$post575$', null), 'ok',
  'L2: the post-check passes on the state after 0575');
select ok(
  pg_temp.try_block('$post575$', $q$create policy tolerance_profiles_extra on public.tolerance_profiles for insert to authenticated with check (true)$q$)
    ~ 'the policies of tolerance_profiles are',
  'L3: the post-check names a write rule left on a table');
select ok(
  pg_temp.try_block('$post575$', $q$grant update on table public.size_count_adjustments to authenticated$q$)
    ~ 'an API role still holds a write privilege on size_count_adjustments',
  'L4: the post-check names a write privilege left on a table');
select ok(
  pg_temp.try_block('$post575$', $q$revoke select on table public.inventory_stock from anon$q$)
    ~ 'inventory_stock lost a privilege it keeps',
  'L5: the post-check names a privilege that was lost');
select ok(
  pg_temp.try_block('$post575$', $q$alter table public.putaway_moves disable row level security$q$)
    ~ 'putaway_moves lost row level security',
  'L6: the post-check names lost row level security');

-- ══ Z. Every undone attempt changed nothing ═══════════════════════════════
select is(
  (select count(*) from pg_policy where polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = any (array['public.import_jobs'::regclass, 'public.inventory_stock'::regclass,
       'public.putaway_moves'::regclass, 'public.size_count_adjustments'::regclass, 'public.tolerance_profiles'::regclass]))
  || '|' || (select count(*) from pg_policy where polrelid = 'storage.objects'::regclass and polname like 'size-count-training%')
  || '|' || (select count(*) from unnest(pg_temp.tables()) t(t) where has_table_privilege('authenticated', format('public.%I', t.t), 'INSERT')),
  '5|1|0',
  'Z1: after every undone attempt: five SELECT policies, one bucket rule, no API write privilege');

select * from finish();
rollback;
