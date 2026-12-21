-- supabase/tests/0621_two_unused_warehouse_tables_closed_to_member_roles.test.sql
-- Proves migration 0621 (grants only: public.inventory_stock and
-- public.putaway_moves give the API roles no privilege).
--
-- PART D  (D1-D6)   Catalog: neither API role holds any table or column
--                   privilege on either table; the server's role keeps its
--                   four; the row rules and row level security are as they
--                   were (pinned by md5); the one function that touches the
--                   tables is executable by the server's role only; the
--                   neighbouring tables keep their API-role reads; nothing
--                   else depends on the two tables.
-- PART R  (R1-R9)   Refused: every default role and a signed-out caller,
--                   select, insert, update and delete, on each table, as a
--                   table read and as a column read; the put-away function.
-- PART K  (K1-K7)   Kept working: the server's role reads and writes both
--                   tables and runs the put-away function end to end; every
--                   default role still answers the reads behind the stock,
--                   transfer and put-away screens; the transfer, low-stock
--                   and location census functions answer for members; a
--                   foreign key into a bin is still enforced for a member.
-- PART P  (P1-P12)  The preflight, replayed from the recorded statements.
-- PART L  (L1-L8)   The post-check, replayed; the revoke statements take no
--                   table lock and remove every privilege.
-- PART Z  (Z1)      Every undone attempt changed nothing.
--
-- Persona calls run as the named role with request.jwt.claim.sub set,
-- through pg_temp.att (a subtransaction that is always undone).
-- Namespace 06210000. Run via `supabase test db` after `supabase db reset`.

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
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(43);

\set orgA   '\'06210000-0000-4000-8000-00000000000a\''
\set orgB   '\'06210000-0000-4000-8000-00000000000b\''
\set ownA   '\'06210000-0000-4000-8000-0000000000a1\''
\set admA   '\'06210000-0000-4000-8000-0000000000a2\''
\set mgrA   '\'06210000-0000-4000-8000-0000000000a3\''
\set stfA   '\'06210000-0000-4000-8000-0000000000a4\''
\set vwrA   '\'06210000-0000-4000-8000-0000000000a5\''
\set stfB   '\'06210000-0000-4000-8000-0000000000b1\''
\set wh     '\'06210000-0000-4000-8000-0000000000c1\''
\set bin1   '\'06210000-0000-4000-8000-0000000000c2\''
\set bin2   '\'06210000-0000-4000-8000-0000000000c3\''
\set loc1   '\'06210000-0000-4000-8000-0000000000c4\''
\set loc2   '\'06210000-0000-4000-8000-0000000000c5\''
\set item   '\'06210000-0000-4000-8000-0000000000d1\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:ownA, 'owner-a@example.test', '{}'::jsonb),
  (:admA, 'admin-a@example.test', '{}'::jsonb),
  (:mgrA, 'manager-a@example.test', '{}'::jsonb),
  (:stfA, 'staff-a@example.test', '{}'::jsonb),
  (:vwrA, 'viewer-a@example.test', '{}'::jsonb),
  (:stfB, 'staff-b@example.test', '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  (:orgA, '0621 Org A', 'org-0621-a'),
  (:orgB, '0621 Org B', 'org-0621-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :ownA, 'owner',   now()),
  (:orgA, :admA, 'admin',   now()),
  (:orgA, :mgrA, 'manager', now()),
  (:orgA, :stfA, 'staff',   now()),
  (:orgA, :vwrA, 'viewer',  now()),
  (:orgB, :stfB, 'staff',   now());
insert into public.warehouses (id, organization_id, name, code, status)
  values (:wh, :orgA, '0621 Warehouse', 'WH-0621', 'active');
insert into public.bins (id, organization_id, warehouse_id, code, name, bin_type) values
  (:bin1, :orgA, :wh, 'B1-0621', 'Bin one', 'storage'),
  (:bin2, :orgA, :wh, 'B2-0621', 'Bin two', 'storage');
insert into public.locations (id, organization_id, warehouse_id, name, type) values
  (:loc1, :orgA, :wh, 'L-from-0621', 'bin'),
  (:loc2, :orgA, :wh, 'L-to-0621', 'bin');
insert into public.inventory_items
  (id, organization_id, warehouse_id, name, sku, quantity_on_hand, status, tracking_type)
  values (:item, :orgA, :wh, '0621 Widget', 'SKU-0621', 10, 'active', 'none');
delete from public.item_stock_levels where item_id = :item;
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity)
  values (:orgA, :item, :loc1, 10);

-- One row of each table for orgA (planted as the owner).
insert into public.inventory_stock (organization_id, warehouse_id, bin_id, item_id, qty_on_hand)
  values (:orgA, :wh, :bin1, :item, 10);
insert into public.putaway_moves (organization_id, warehouse_id, item_id, from_bin_id, to_bin_id, qty_base, movement_type, performed_by)
  values (:orgA, :wh, :item, :bin1, :bin2, 1, 'putaway', :mgrA);

create function pg_temp.att(p_role text, p_sub text, p_sql text) returns text language plpgsql as $$
declare v_n bigint; v_state text; v_msg text;
begin
  begin
    execute format('set local role %I', p_role);
    perform set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true);
    execute p_sql;
    get diagnostics v_n = row_count;
    raise exception using errcode = 'XX621', message = 'undo ' || v_n;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX621' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || v_msg;
end $$;

-- As p_role, run p_sql; then as the owner run p_report and return its text.
-- Always undone.
create function pg_temp.flow(p_role text, p_sub text, p_sql text, p_report text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rep text;
begin
  begin
    execute format('set local role %I', p_role);
    perform set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true);
    execute p_sql;
    reset role;
    execute p_report into v_rep;
    raise exception using errcode = 'XX621', message = 'undo|' || coalesce(v_rep, '-');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX621' then
    return 'ok|' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || v_msg;
end $$;

create function pg_temp.tables() returns text[] language sql as $$
  select array['inventory_stock', 'putaway_moves']
$$;
create function pg_temp.ins_sql(p_t text) returns text language sql as $$
  select case p_t
    when 'inventory_stock' then format($q$insert into public.inventory_stock (organization_id, warehouse_id, bin_id, item_id, qty_on_hand) values (%L, %L, %L, %L, 2)$q$, '06210000-0000-4000-8000-00000000000a', '06210000-0000-4000-8000-0000000000c1', '06210000-0000-4000-8000-0000000000c3', '06210000-0000-4000-8000-0000000000d1')
    when 'putaway_moves' then format($q$insert into public.putaway_moves (organization_id, warehouse_id, item_id, from_bin_id, to_bin_id, qty_base, movement_type, performed_by) values (%L, %L, %L, %L, %L, 2, 'putaway', %L)$q$, '06210000-0000-4000-8000-00000000000a', '06210000-0000-4000-8000-0000000000c1', '06210000-0000-4000-8000-0000000000d1', '06210000-0000-4000-8000-0000000000c2', '06210000-0000-4000-8000-0000000000c3', '06210000-0000-4000-8000-0000000000a3')
  end
$$;
create function pg_temp.upd_sql(p_t text) returns text language sql as $$
  select case p_t
    when 'inventory_stock' then $q$update public.inventory_stock set qty_on_hand = 9$q$
    when 'putaway_moves' then $q$update public.putaway_moves set notes = 'x'$q$
  end
$$;
-- One command on both tables as p_role, joined.
create function pg_temp.all_tables(p_role text, p_sub text, p_cmd text) returns text language plpgsql as $$
declare t text; v text := '';
begin
  foreach t in array pg_temp.tables() loop
    v := v || t || '=' || pg_temp.att(p_role, p_sub,
      case p_cmd when 'insert' then pg_temp.ins_sql(t) when 'update' then pg_temp.upd_sql(t)
                 when 'delete' then 'delete from public.' || t
                 when 'columns' then 'select id, organization_id from public.' || t
                 when 'count' then 'select count(*) from public.' || t
                 else 'select * from public.' || t end) || E'\n';
  end loop;
  return v;
end $$;
-- The refusal text both tables give.
create function pg_temp.refused() returns text language sql as $$
  select string_agg(t || '=ERR:42501:permission denied for table ' || t || E'\n', '' order by n)
    from unnest(pg_temp.tables()) with ordinality a(t, n)
$$;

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
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0621', p_tag);
    raise exception using errcode = 'XX621', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX621' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The state before 0621, rebuilt (the two read privileges back). Run in an
-- undone subtransaction.
create function pg_temp.pre_state() returns text language plpgsql as $$
begin
  grant select on table public.inventory_stock, public.putaway_moves to anon, authenticated;
  return 'ok';
end $$;

-- ══ D. Catalog ═════════════════════════════════════════════════════════════
select is(
  (select count(*) from unnest(pg_temp.tables()) t(t), unnest(array['anon', 'authenticated']) r(r),
          unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(p)
    where has_table_privilege(r.r, format('public.%I', t.t), p.p)
       or (p.p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES') and has_any_column_privilege(r.r, format('public.%I', t.t), p.p))),
  0::bigint,
  'D1: neither anon nor authenticated holds any table or column privilege on either table');
select is(
  (select count(*) from unnest(pg_temp.tables()) t(t), unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p(p)
    where has_table_privilege('service_role', format('public.%I', t.t), p.p)),
  8::bigint,
  'D2: the server''s role keeps SELECT, INSERT, UPDATE and DELETE on each table');
select is(
  (select string_agg(c.relname || ':' || c.relrowsecurity::text || ':' ||
            (select string_agg(p.polname || '/' || p.polcmd::text || '/' || md5(
                p.polcmd::text || '|' || p.polpermissive::text || '|'
                || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(p.polroles) x)
                || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')), ',' order by p.polname)
               from pg_policy p where p.polrelid = c.oid), E'\n' order by c.relname)
     from pg_class c where c.oid = any (array['public.inventory_stock'::regclass, 'public.putaway_moves'::regclass])),
  E'inventory_stock:true:aal2_gate/*/aac62cbea110bf305e8d5f4d5cd2816f,inventory_stock_select/r/382927750212a0257f024004355ec166\n'
  || E'putaway_moves:true:aal2_gate/*/aac62cbea110bf305e8d5f4d5cd2816f,putaway_moves_select/r/d58a151b23781f0a52a385d91cf61df3',
  'D3: both tables keep row level security and exactly the rules they had (SELECT rule and aal2_gate, pinned by md5)');
select is(
  (select string_agg(r.r || '=' || has_function_privilege(r.r, 'public.putaway_transfer(uuid, uuid, uuid, uuid, numeric, text, text)', 'EXECUTE')::text, ',' order by r.r)
     from unnest(array['anon', 'authenticated', 'service_role']) r(r))
  || '|' || (select p.prosecdef::text from pg_proc p where p.oid = 'public.putaway_transfer(uuid, uuid, uuid, uuid, numeric, text, text)'::regprocedure),
  'anon=false,authenticated=false,service_role=true|false',
  'D4: the put-away function (caller rights) is executable by the server''s role only');
select is(
  (select count(*) from unnest(array['stock_reservations', 'bundle_distributions', 'bins', 'locations', 'item_stock_levels',
                                     'inventory_items', 'stock_movements', 'warehouses']) t(t)
    where has_table_privilege('authenticated', format('public.%I', t.t), 'SELECT')),
  8::bigint,
  'D5: the neighbouring tables (reservations, bundle runs, bins, locations, stock levels, items, movements, warehouses) keep their reads for authenticated');
select is(
  (select count(*) from pg_constraint where contype = 'f' and confrelid = any (array['public.inventory_stock'::regclass, 'public.putaway_moves'::regclass]))
  || '|' || (select count(*) from pg_depend d join pg_rewrite w on w.oid = d.objid
              where d.classid = 'pg_rewrite'::regclass and d.refobjid = any (array['public.inventory_stock'::regclass, 'public.putaway_moves'::regclass])
                and w.ev_class <> all (array['public.inventory_stock'::regclass, 'public.putaway_moves'::regclass]))
  || '|' || (select count(*) from pg_depend d join pg_policy p on p.oid = d.objid
              where d.classid = 'pg_policy'::regclass and d.refobjid = any (array['public.inventory_stock'::regclass, 'public.putaway_moves'::regclass])
                and p.polrelid <> all (array['public.inventory_stock'::regclass, 'public.putaway_moves'::regclass]))
  || '|' || (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%' and p.prokind in ('f', 'p') and not p.prosecdef
                and p.prosrc ~* '\m(inventory_stock|putaway_moves)\M' and p.proname <> 'putaway_transfer'),
  '0|0|0|0',
  'D6: no foreign key, view, rule of another table or caller-rights function other than the put-away function depends on either table');

-- ══ R. Refused ═════════════════════════════════════════════════════════════
select is(
  pg_temp.all_tables('authenticated', :ownA, 'select') || pg_temp.all_tables('authenticated', :admA, 'select')
  || pg_temp.all_tables('authenticated', :mgrA, 'select') || pg_temp.all_tables('authenticated', :stfA, 'select')
  || pg_temp.all_tables('authenticated', :vwrA, 'select'),
  pg_temp.refused() || pg_temp.refused() || pg_temp.refused() || pg_temp.refused() || pg_temp.refused(),
  'R1: an owner, an admin, a manager, a staff member and a viewer cannot read either table');
select is(
  pg_temp.all_tables('authenticated', :mgrA, 'columns') || pg_temp.all_tables('authenticated', :vwrA, 'count'),
  pg_temp.refused() || pg_temp.refused(),
  'R2: a column read and a count are refused too');
select is(
  pg_temp.all_tables('authenticated', :ownA, 'insert') || pg_temp.all_tables('authenticated', :mgrA, 'insert'),
  pg_temp.refused() || pg_temp.refused(),
  'R3: an owner and a manager cannot insert into either table');
select is(
  pg_temp.all_tables('authenticated', :stfA, 'update') || pg_temp.all_tables('authenticated', :admA, 'update'),
  pg_temp.refused() || pg_temp.refused(),
  'R4: a staff member and an admin cannot update either table');
select is(
  pg_temp.all_tables('authenticated', :stfA, 'delete') || pg_temp.all_tables('authenticated', :mgrA, 'delete'),
  pg_temp.refused() || pg_temp.refused(),
  'R5: a staff member and a manager cannot delete from either table');
select is(
  pg_temp.all_tables('anon', '', 'select') || pg_temp.all_tables('anon', '', 'insert')
  || pg_temp.all_tables('anon', '', 'update') || pg_temp.all_tables('anon', '', 'delete'),
  pg_temp.refused() || pg_temp.refused() || pg_temp.refused() || pg_temp.refused(),
  'R6: a signed-out caller cannot read or write either table');
select is(
  pg_temp.all_tables('authenticated', :stfB, 'select'),
  pg_temp.refused(),
  'R7: a member of another organization cannot read either table');
select is(
  pg_temp.att('authenticated', :mgrA, format($$ select public.putaway_transfer(%L, %L, %L, %L, 1) $$,
    '06210000-0000-4000-8000-0000000000c1', '06210000-0000-4000-8000-0000000000d1',
    '06210000-0000-4000-8000-0000000000c2', '06210000-0000-4000-8000-0000000000c3')),
  'ERR:42501:permission denied for function putaway_transfer',
  'R8: a manager cannot run the put-away function');
select is(
  pg_temp.att('authenticated', :stfA, format($$ select public.putaway_transfer(%L, %L, %L, %L, 1) $$,
    '06210000-0000-4000-8000-0000000000c1', '06210000-0000-4000-8000-0000000000d1',
    '06210000-0000-4000-8000-0000000000c2', '06210000-0000-4000-8000-0000000000c3')),
  'ERR:42501:permission denied for function putaway_transfer',
  'R9: a staff member cannot run the put-away function');

-- ══ K. Kept working ═══════════════════════════════════════════════════════
select is(
  pg_temp.all_tables('service_role', '', 'select') ||
  pg_temp.all_tables('service_role', '', 'insert') ||
  pg_temp.all_tables('service_role', '', 'update') ||
  pg_temp.all_tables('service_role', '', 'delete'),
  E'inventory_stock=ok:1\nputaway_moves=ok:1\n'
  || E'inventory_stock=ok:1\nputaway_moves=ok:1\n'
  || E'inventory_stock=ok:1\nputaway_moves=ok:1\n'
  || E'inventory_stock=ok:1\nputaway_moves=ok:1\n',
  'K1: the server''s role reads, inserts, updates and deletes each table');
select is(
  pg_temp.flow('service_role', :mgrA,
    format($$ select public.putaway_transfer(%L, %L, %L, %L, 4, 'putaway', 'pgtap') $$,
      '06210000-0000-4000-8000-0000000000c1', '06210000-0000-4000-8000-0000000000d1',
      '06210000-0000-4000-8000-0000000000c2', '06210000-0000-4000-8000-0000000000c3'),
    $$ select (select string_agg(b.code || '=' || s.qty_on_hand, ',' order by b.code) from public.inventory_stock s join public.bins b on b.id = s.bin_id)
           || '|' || (select count(*) from public.putaway_moves) $$),
  'ok|B1-0621=6.0000,B2-0621=4.0000|2',
  'K2: the put-away function, run as the server''s role for a manager, moves stock between bins and logs the move end to end');
select is(
  (select count(*) filter (where res like 'ok:%')
     from (select pg_temp.att('authenticated', u.u, format('select count(*) from public.%I', t.t)) as res
             from unnest(array['06210000-0000-4000-8000-0000000000a1', '06210000-0000-4000-8000-0000000000a2', '06210000-0000-4000-8000-0000000000a3',
                               '06210000-0000-4000-8000-0000000000a4', '06210000-0000-4000-8000-0000000000a5']) u(u),
                  unnest(array['bins', 'locations', 'item_stock_levels', 'inventory_items', 'stock_movements',
                               'stock_reservations', 'bundle_distributions', 'warehouses']) t(t)) q),
  40::bigint,
  'K3: every default role (owner, admin, manager, staff, viewer) still answers the reads behind the stock, transfer and put-away screens (bins, locations, stock levels, items, movements, reservations, bundle runs, warehouses)');
select is(
  pg_temp.flow('authenticated', :mgrA,
    format($$ select public.transfer_stock(%L, %L, %L, 4, 'pgtap') $$,
      '06210000-0000-4000-8000-0000000000d1', '06210000-0000-4000-8000-0000000000c4', '06210000-0000-4000-8000-0000000000c5'),
    $$ select string_agg(l.name || '=' || s.quantity, ',' order by l.name) from public.item_stock_levels s join public.locations l on l.id = s.location_id where s.item_id = '06210000-0000-4000-8000-0000000000d1' $$),
  'ok|L-from-0621=6.0000,L-to-0621=4.0000',
  'K4: a manager''s transfer between locations (transfer_stock) works end to end');
select is(
  pg_temp.att('authenticated', :stfA, 'select count(*) from public.low_stock_items(''06210000-0000-4000-8000-00000000000a'', 10)')
  || ',' || pg_temp.att('authenticated', :stfA, 'select public.low_stock_count(''06210000-0000-4000-8000-00000000000a'')')
  || ',' || pg_temp.att('authenticated', :mgrA, 'select public.location_stock_census(''06210000-0000-4000-8000-0000000000c4'')'),
  'ok:1,ok:1,ok:1',
  'K5: the low-stock list, the low-stock count and the location census answer for members');
select is(
  pg_temp.att('authenticated', :mgrA, format($$ delete from public.bins where id = %L $$, '06210000-0000-4000-8000-0000000000c2')),
  'ERR:23503:update or delete on table "bins" violates foreign key constraint "inventory_stock_bin_id_fkey" on table "inventory_stock"',
  'K6: a member''s delete of a bin that still has rows in these tables is refused by the foreign key, not by a missing privilege (the check runs as the table owner)');
select is(
  pg_temp.flow('authenticated', :mgrA,
    format($$ insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (%L, %L, 'B3-0621', 'Bin three', 'storage') $$,
      '06210000-0000-4000-8000-00000000000a', '06210000-0000-4000-8000-0000000000c1'),
    $$ select count(*) from public.bins where organization_id = '06210000-0000-4000-8000-00000000000a' $$),
  'ok|3',
  'K7: a manager''s insert into bins (a parent of both tables) still works');

-- ══ P. The preflight, replayed ════════════════════════════════════════════
select ok(
  pg_temp.try_block('$pre621$', null) ~ '^55000:two_tables_closed_preflight:.*anon no longer holds SELECT on inventory_stock.*authenticated no longer holds SELECT on putaway_moves',
  'P1: run again on the state after 0621 the preflight refuses (55000, two_tables_closed_preflight)');
select is(pg_temp.try_block('$pre621$', 'select pg_temp.pre_state()'), 'ok',
  'P2: on the state before 0621 it passes');
select ok(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); alter policy inventory_stock_select on public.inventory_stock using (true)$q$)
    ~ '^55000:two_tables_closed_preflight:.*rule inventory_stock_select on public.inventory_stock drifted',
  'P3: a changed rule is named as drifted');
select ok(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); create policy putaway_moves_extra on public.putaway_moves for select to authenticated using (true)$q$)
    ~ '^55000:two_tables_closed_preflight:.*unexpected rule putaway_moves_extra on public.putaway_moves',
  'P4: an unexpected extra rule on a table is named');
select ok(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); create function public.zz_probe_621() returns bigint language sql stable as 'select count(*) from public.putaway_moves'$q$)
    ~ '^55000:two_tables_closed_preflight:.*caller-rights function public.zz_probe_621 names a table',
  'P5: a caller-rights function that names a table is named');
select is(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); create function public.zz_probe_621() returns bigint language sql stable security definer set search_path = public as 'select count(*) from public.putaway_moves'$q$),
  'ok',
  'P6: a security definer function that names a table does not stop it');
select ok(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); create view public.zz_probe_621 as select id from public.inventory_stock$q$)
    ~ '^55000:two_tables_closed_preflight:.*a view or rewrite rule depends on (public\.)?inventory_stock',
  'P7: a view over a table is named');
select ok(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); create policy zz_probe_621 on public.bins for select to authenticated using (exists (select 1 from public.inventory_stock s where s.bin_id = bins.id))$q$)
    ~ '^55000:two_tables_closed_preflight:.*a rule of another table depends on (public\.)?inventory_stock',
  'P8: a rule of another table that reads a table is named');
select ok(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); create table public.zz_probe_621 (p uuid references public.putaway_moves (id))$q$)
    ~ '^55000:two_tables_closed_preflight:.*a foreign key of (public\.)?zz_probe_621 points at (public\.)?putaway_moves',
  'P9: a foreign key that points at a table is named');
select ok(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); grant execute on function public.putaway_transfer(uuid, uuid, uuid, uuid, numeric, text, text) to authenticated$q$)
    ~ '^55000:two_tables_closed_preflight:.*an API role can run putaway_transfer',
  'P10: an API role that can run the put-away function is named');
select ok(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); revoke insert on table public.putaway_moves from service_role$q$)
    ~ '^55000:two_tables_closed_lockout_guard:.*service_role lacks INSERT on putaway_moves',
  'P11: the lock-out guard names a server role that lacks a privilege');
select ok(
  pg_temp.try_block('$pre621$', $q$select pg_temp.pre_state(); revoke select on table public.inventory_stock from service_role$q$)
    ~ '^55000:two_tables_closed_lockout_guard:.*service_role lacks SELECT on inventory_stock',
  'P12: the lock-out guard names a server role that would be left without SELECT');

-- ══ L. The post-check, replayed ═══════════════════════════════════════════
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_sql;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p') and n.nspname = 'public'
       and l.mode in ('AccessExclusiveLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'ShareLock')
       and c.relname in ('inventory_stock', 'putaway_moves');
    raise exception using errcode = 'XX621', message = 'undo';
  exception when sqlstate 'XX621' then
    null;
  end;
  return v;
end $$;
select is(pg_temp.try_block('$post621$', null), 'ok',
  'L1: the post-check passes on the state after 0621');
select ok(
  pg_temp.try_block('$post621$', $q$grant truncate on table public.putaway_moves to authenticated$q$)
    ~ 'an API role still holds a privilege on putaway_moves',
  'L2: the post-check names a table privilege left on a table');
select ok(
  pg_temp.try_block('$post621$', $q$grant select (id) on table public.inventory_stock to anon$q$)
    ~ 'an API role still holds a privilege on inventory_stock',
  'L3: the post-check names a column privilege left on a table');
select ok(
  pg_temp.try_block('$post621$', $q$create policy inventory_stock_extra on public.inventory_stock for select to authenticated using (true)$q$)
    ~ 'the rules of inventory_stock are',
  'L4: the post-check names a changed rule list');
select ok(
  pg_temp.try_block('$post621$', $q$alter table public.putaway_moves disable row level security$q$)
    ~ 'putaway_moves lost row level security',
  'L5: the post-check names lost row level security');
select ok(
  pg_temp.try_block('$post621$', $q$revoke update on table public.putaway_moves from service_role$q$)
    ~ 'service_role lost a privilege on putaway_moves',
  'L6: the post-check names a privilege the server''s role lost');
select is(
  pg_temp.locks_after(pg_temp.mig('0621', 'revoke all on table')),
  'none',
  'L7: the two revoke statements, run on the state before them, take no lock on either table');

create function pg_temp.revoke_flow() returns text language plpgsql as $$
declare v text;
begin
  begin
    perform pg_temp.back0639();
    grant all on table public.inventory_stock, public.putaway_moves to anon, authenticated;
    execute pg_temp.mig('0621', 'revoke all on table');
    select count(*)::text into v from unnest(array['inventory_stock', 'putaway_moves']) t(t),
           unnest(array['anon', 'authenticated']) r(r), unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(p)
     where has_table_privilege(r.r, format('public.%I', t.t), p.p);
    raise exception using errcode = 'XX621', message = 'undo';
  exception when sqlstate 'XX621' then
    null;
  end;
  return v;
end $$;
select is(pg_temp.revoke_flow(), '0',
  'L8: the revoke statements, run on a state where both API roles hold every privilege, leave them none');

-- ══ Z. Every undone attempt changed nothing ═══════════════════════════════
select is(
  (select count(*) from pg_policy where polrelid = any (array['public.inventory_stock'::regclass, 'public.putaway_moves'::regclass]))
  || '|' || (select count(*) from unnest(pg_temp.tables()) t(t), unnest(array['anon', 'authenticated']) r(r)
              where has_any_column_privilege(r.r, format('public.%I', t.t), 'SELECT, INSERT, UPDATE, REFERENCES'))
  || '|' || (select count(*) from pg_proc where proname = 'zz_probe_621'),
  '4|0|0',
  'Z1: after every undone attempt: four rules, no API-role privilege, no probe object');

select * from finish();
rollback;
