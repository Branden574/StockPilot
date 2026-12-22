-- supabase/tests/0600_quiet_rows_06_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0600: one RESTRICTIVE rule named aal2_gate, for all
-- commands, to authenticated, on each of these 12 tables: customers, maintenance_request_share_links, procedures, receipts, recurring_po_templates, restore_points, return_lines, serial_registry, tags, uom_conversions, user_login_devices, vendor_item_mappings.
--   USING and WITH CHECK  (select gate.session_meets_mfa())
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads no row, writes no
-- row and has its insert refused. A session at the second level, an account
-- with no verified factor (or only an unverified one) and the service role are
-- as they were. The rules the tables already have are not touched.
--
-- NUMBER: no check reads 0600. The recorded statements are found by the
-- migration's name (quiet_rows_06_need_the_authenticator_code) and its blocks by their dollar tags, so
-- the file can move to another number.
--
-- Run against the schema without the migration it fails (the red output is in
-- the build notes).
--
-- S.  The rules: where they are, what they say (the catalog's text), the pins
--     of each table's rules, row level security, the grants, the helper's grants.
-- K/R. Per table, 6 sessions x 4 commands, as one string each: the enrolled
--     account at aal1, with no level claim, at aal2; an account with no factor;
--     an account with an unverified factor; the service role. One row of the
--     table is made as the test role inside an undone block (its own triggers
--     disabled there and its CHECK and FOREIGN KEY constraints dropped), a permissive rule that accepts every
--     row for authenticated is added there (so only aal2_gate decides), and
--     each statement runs as the session. K is the control without aal2_gate,
--     R the same with it. Letters: a number is the rows seen or written; E is
--     a refusal by aal2_gate; P is a privilege the role does not hold.
-- A.  The migration's own preflight, lock prelude and post-check, replayed from
--     the recorded statements.
-- M.  Mutation controls in undone blocks.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every statement as an API role runs
-- through a function that sets the role and the claims inside a subtransaction
-- that is always undone. Synthetic ids and example addresses only. Namespace
-- a0600000. begin/rollback: nothing leaks.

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
  if pg_temp.at0639('receipts', 'receipts_delete', '4b4a9112165f898813ed2747d891b5e7') then alter policy receipts_delete on public.receipts using ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('receipts', 'receipts_insert', '7b16f2c3d670fee2adfee9bbd4cc251d') then alter policy receipts_insert on public.receipts with check ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('receipts', 'receipts_update', '92364678e3a44f11aae45b483acbc04f') then alter policy receipts_update on public.receipts using ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))) with check ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('recurring_po_templates', 'recurring_po_templates_delete', 'b2f53a83bf9c8a1ede037467b5af68b2') then alter policy recurring_po_templates_delete on public.recurring_po_templates using (((( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND (( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = recurring_po_templates.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('recurring_po_templates', 'recurring_po_templates_insert', '5643de78ddb50552d1f8f61c35d01eee') then alter policy recurring_po_templates_insert on public.recurring_po_templates with check (((( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(recurring_po_templates.destination_location_id, recurring_po_templates.organization_id) AS location_in_org) AND ( SELECT public.supplier_in_org(recurring_po_templates.supplier_id, recurring_po_templates.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = recurring_po_templates.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('recurring_po_templates', 'recurring_po_templates_update', '6bdda037be66091aea1b09156a53f561') then alter policy recurring_po_templates_update on public.recurring_po_templates using (((( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND (( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = recurring_po_templates.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))) with check (((( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(recurring_po_templates.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(recurring_po_templates.destination_location_id, recurring_po_templates.organization_id) AS location_in_org) AND ( SELECT public.supplier_in_org(recurring_po_templates.supplier_id, recurring_po_templates.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(recurring_po_templates.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = recurring_po_templates.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('serial_registry', 'serial_registry_delete', 'c713db25a4f240db851b69e3b17bbc11') then alter policy serial_registry_delete on public.serial_registry using ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))); end if;
  if pg_temp.at0639('serial_registry', 'serial_registry_insert', '1c4a1119f7d4fd7f4654977867cde59c') then alter policy serial_registry_insert on public.serial_registry with check ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))); end if;
  if pg_temp.at0639('serial_registry', 'serial_registry_update', '8abbd36877e1fe464f2440568f974f9c') then alter policy serial_registry_update on public.serial_registry using ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))) with check ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))); end if;
  if pg_temp.at0639('uom_conversions', 'uom_conversions_select', 'acac63fe0518391722ab2e6ca7360a8c') then alter policy uom_conversions_select on public.uom_conversions using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = uom_conversions.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('user_login_devices', 'user_login_devices_select_self', '1caab7729f194c8d4a025df49dce2a86') then alter policy user_login_devices_select_self on public.user_login_devices using ((user_id = auth.uid())); end if;
  if pg_temp.at0639('vendor_item_mappings', 'vim_select', 'bb8717f5163315886e31edf7b2ca01e1') then alter policy vim_select on public.vendor_item_mappings using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = vendor_item_mappings.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
end $$;
select plan(61);

\set en '\'a0600000-0000-4000-8000-0000000000a1\''
\set nf '\'a0600000-0000-4000-8000-0000000000a2\''
\set uv '\'a0600000-0000-4000-8000-0000000000a3\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6g.invalid', '{}'::jsonb
  from unnest(array[:en, :nf, :uv]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0600000-0000-4000-8000-000000000f01', :en, 'f en', 'totp', 'verified',   now(), now()),
  ('a0600000-0000-4000-8000-000000000f03', :uv, 'f uv', 'totp', 'unverified', now(), now());

-- The sessions: label, role, user, aal claim (null: no claim), order.
create temp table ses (label text primary key, rl text, sub uuid, aal text, ord int);
insert into ses values
  ('E1', 'authenticated', :en, 'aal1', 1),
  ('E0', 'authenticated', :en, null,   2),
  ('E2', 'authenticated', :en, 'aal2', 3),
  ('NF', 'authenticated', :nf, 'aal1', 4),
  ('UV', 'authenticated', :uv, 'aal1', 5),
  ('SV', 'service_role',  null, null,  6);
grant select on ses to public;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The rules of this file removed (for the control runs; only ever inside an undone block).
create function pg_temp.gate_off() returns void language plpgsql as $$
declare t text;
begin
  foreach t in array array['customers', 'maintenance_request_share_links', 'procedures', 'receipts', 'recurring_po_templates', 'restore_points', 'return_lines', 'serial_registry', 'tags', 'uom_conversions', 'user_login_devices', 'vendor_item_mappings'] loop
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'aal2_gate') then
      execute format('drop policy aal2_gate on public.%I', t);
    end if;
  end loop;
end $$;

-- Re-pinned by 0619: the three portal write rules are put back to their text before 0619 inside the undone blocks that read the pins.
create function pg_temp.s150_back() returns void language plpgsql as $$
begin
  alter policy customers_write on public.customers using ((select public.has_org_role(customers.organization_id, 'manager')) or (select public.has_permission(customers.organization_id, 'customers:manage'))) with check ((select public.has_org_role(customers.organization_id, 'manager')) or (select public.has_permission(customers.organization_id, 'customers:manage')));
  alter policy price_list_items_write on public.price_list_items using (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id and ((select public.has_org_role(pl.organization_id, 'manager')) or (select public.has_permission(pl.organization_id, 'customers:manage'))))) with check (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id and ((select public.has_org_role(pl.organization_id, 'manager')) or (select public.has_permission(pl.organization_id, 'customers:manage')))));
  alter policy customer_catalog_write on public.customer_catalog using (exists (select 1 from public.customers cu where cu.id = customer_catalog.customer_id and ((select public.has_org_role(cu.organization_id, 'manager')) or (select public.has_permission(cu.organization_id, 'customers:manage'))))) with check (exists (select 1 from public.customers cu where cu.id = customer_catalog.customer_id and ((select public.has_org_role(cu.organization_id, 'manager')) or (select public.has_permission(cu.organization_id, 'customers:manage')))));
end $$;

-- The tables whose rules do not match the pins ('post': the pins with aal2_gate,
-- 'pre': the pins before it), after p_prep, ALWAYS undone; '' when none.
create function pg_temp.pins(p_which text, p_prep text default null) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform pg_temp.s150_back();
    perform set_config('search_path', 'public, extensions', true);
    select coalesce(string_agg(w.tbl, ', ' order by w.tbl), '') into v
      from (values
    ('customers', 'f98479c2401195715c5aa5c0544f0de0'),
    ('maintenance_request_share_links', '5a33424c2d12011ef6f865443abdc718'),
    ('procedures', 'eeb8f2d0488ebc4bbbbc715ffeba113c'),
    ('receipts', 'ffeb37d41be1f6127424d4eaa6031a5e'),
    ('recurring_po_templates', '50d4f74d45b80f18fcc502011459b118'),
    ('restore_points', 'ffd2eda2499eea962924f5a17e0c1b2e'),
    ('return_lines', '3cf9d4183c4279ab0da1b9223149b371'),
    ('serial_registry', '10dd2e84199c95efdc444362ffb3921d'),
    ('tags', '2ceda60303a453803506548a98d0bfb7'),
    ('uom_conversions', 'b7d20b8e0fb383aefad50aa6aaf4deea'),
    ('user_login_devices', '018a7217eaae75191a0b6ec3a1d80bf2'),
    ('vendor_item_mappings', '8175ea90ec4995085049e1a6a7213ed4')) as w(tbl, want_pre)
      join (values
    ('customers', '01123bb666489f57509da4ea05178d66'),
    ('maintenance_request_share_links', '51d3249ca0564515313eae8d96064d51'),
    ('procedures', '0d6a361d2528bbb34ce4955ac9794cb7'),
    ('receipts', 'ec7098305938f72af2472c4367b3b244'),
    ('recurring_po_templates', '26b787bd76ee5bad68e100ec68a299d6'),
    ('restore_points', 'd5f3a236e590139c459254a755254db5'),
    ('return_lines', '554e71f8b1ebda41324cab00dadc8a42'),
    ('serial_registry', '25a640b7a428ea35d0e736f731167490'),
    ('tags', '8f1dba4c7cb114793bd9cc468941e4c2'),
    ('uom_conversions', '72c31871b5a30a1db45bc8debc9e972f'),
    ('user_login_devices', '7b29989151111d210f774b2819b311f0'),
    ('vendor_item_mappings', 'dd0b445ae3fa3796f2bee874d430c3bc')) as q(tbl, want_post) on q.tbl = w.tbl
     where case when p_which = 'pre' then w.want_pre else q.want_post end is distinct from (
            select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
              from pg_policy pol
             where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG06', message = 'undo';
  exception when sqlstate 'XXG06' then
    null;
  end;
  return v;
end $$;

-- One table, six sessions, four commands, as one string. p_mode: 'on' as the
-- migration leaves it, 'off' without aal2_gate, 'open' with its expression
-- widened to true, 'perm' with it permissive. Always undone.
create function pg_temp.probe(p_tbl text, p_ins text, p_upd text, p_mode text default 'on') returns text language plpgsql as $$
declare v text := ''; s record; c name; stmt text; res text; v_state text; v_msg text; v_claims jsonb; v_rows bigint; v_n text; k int;
begin
  begin
    execute format('alter table %s disable trigger user', p_tbl);
    for c in select conname from pg_constraint where conrelid = p_tbl::regclass and contype in ('c', 'f') loop
      execute format('alter table %s drop constraint %I', p_tbl, c);
    end loop;
    execute format('delete from %s', p_tbl);
    execute format('create policy zz_open on %s for all to authenticated using (true) with check (true)', p_tbl);
    if p_mode = 'off' then
      execute format('drop policy if exists aal2_gate on %s', p_tbl);
    elsif p_mode = 'open' then
      if exists (select 1 from pg_policy where polrelid = p_tbl::regclass and polname = 'aal2_gate') then
        execute format('alter policy aal2_gate on %s using (true) with check (true)', p_tbl);
      end if;
    elsif p_mode = 'perm' then
      execute format('drop policy if exists aal2_gate on %s', p_tbl);
      execute format('create policy aal2_gate on %s for all to authenticated using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()))', p_tbl);
    end if;
    for s in select * from ses order by ord loop
      v := v || s.label || '=';
      for k in 1..4 loop
        res := null;
        stmt := case k when 1 then format('select count(*) from %s', p_tbl) when 2 then p_ins when 3 then p_upd else format('delete from %s', p_tbl) end;
        begin
          if k <> 2 then execute p_ins; end if;
          v_claims := jsonb_build_object('role', s.rl);
          if s.sub is not null then v_claims := v_claims || jsonb_build_object('sub', s.sub); end if;
          if s.aal is not null then v_claims := v_claims || jsonb_build_object('aal', s.aal); end if;
          perform set_config('request.jwt.claim.sub', coalesce(s.sub::text, ''), true);
          perform set_config('request.jwt.claims', v_claims::text, true);
          perform set_config('role', s.rl, true);
          if k = 1 then
            execute stmt into v_n; res := v_n;
          else
            execute stmt; get diagnostics v_rows = row_count; res := v_rows::text;
          end if;
          raise exception using errcode = 'XXPRB', message = 'undo';
        exception when others then
          get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
          if v_state <> 'XXPRB' then
            res := case when v_state = '42501' and v_msg like '%aal2\_gate%' then 'E' when v_state = '42501' then 'P' else 'ERR:' || v_state end;
          end if;
        end;
        v := v || res || case k when 4 then ' ' else '/' end;
      end loop;
    end loop;
    raise exception using errcode = 'XXPRB', message = 'undo';
  exception when sqlstate 'XXPRB' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration and that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_06_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_06_need_the_authenticator_code' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<message>'. p_from/p_to replace text in the block first.
create function pg_temp.try_block(p_tag text, p_prep text, p_from text default null, p_to text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_text text := pg_temp.mig(p_tag);
begin
  if p_from is not null then
    if position(p_from in v_text) = 0 then return 'NOT FOUND: ' || p_from; end if;
    v_text := replace(v_text, p_from, p_to);
  end if;
  begin
    perform pg_temp.back0639();
    if p_prep is not null then execute p_prep; end if;
    perform pg_temp.s150_back();
    execute v_text;
    raise exception using errcode = 'XXG06', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXG06' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then execute p_sql; end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XXG06', message = 'undo';
  exception when sqlstate 'XXG06' then
    null;
  end;
  return v;
end $$;

select is((select string_agg(c.relname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|' || (select string_agg(x::regrole::text, ',' order by x::regrole::text) from unnest(pol.polroles) x)
                         || '|' || pg_get_expr(pol.polqual, pol.polrelid) || '|' || pg_get_expr(pol.polwithcheck, pol.polrelid), E'\n' order by c.relname)
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
           where pol.polname = 'aal2_gate' and pol.polrelid = any (array['public.customers'::regclass, 'public.maintenance_request_share_links'::regclass, 'public.procedures'::regclass, 'public.receipts'::regclass, 'public.recurring_po_templates'::regclass, 'public.restore_points'::regclass, 'public.return_lines'::regclass, 'public.serial_registry'::regclass, 'public.tags'::regclass, 'public.uom_conversions'::regclass, 'public.user_login_devices'::regclass, 'public.vendor_item_mappings'::regclass])),
          $r$customers|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
maintenance_request_share_links|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
procedures|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
receipts|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
recurring_po_templates|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
restore_points|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
return_lines|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
serial_registry|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
tags|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
uom_conversions|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
user_login_devices|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
vendor_item_mappings|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)$r$,
  'S1: aal2_gate is on exactly the 12 table(s) of this file, one RESTRICTIVE rule each, for all commands, to authenticated only, the expression one call of the helper in a sub-select in both clauses');

select is(pg_temp.pins('post'), '', 'S2: the rules of each table are the ones it had and aal2_gate (md5 of the catalog deparse, each rule''s roles sorted by name)');

select is((select count(*) from pg_policy where polname like 'aal2\_gate%' and polrelid = any (array['public.customers'::regclass, 'public.maintenance_request_share_links'::regclass, 'public.procedures'::regclass, 'public.receipts'::regclass, 'public.recurring_po_templates'::regclass, 'public.restore_points'::regclass, 'public.return_lines'::regclass, 'public.serial_registry'::regclass, 'public.tags'::regclass, 'public.uom_conversions'::regclass, 'public.user_login_devices'::regclass, 'public.vendor_item_mappings'::regclass])), 12::bigint,
  'S3: no rule of another name of the family is on these tables');

select is((select string_agg(c.relname, ',' order by c.relname) from pg_class c where c.oid = any (array['public.customers'::regclass, 'public.maintenance_request_share_links'::regclass, 'public.procedures'::regclass, 'public.receipts'::regclass, 'public.recurring_po_templates'::regclass, 'public.restore_points'::regclass, 'public.return_lines'::regclass, 'public.serial_registry'::regclass, 'public.tags'::regclass, 'public.uom_conversions'::regclass, 'public.user_login_devices'::regclass, 'public.vendor_item_mappings'::regclass]) and (not c.relrowsecurity or c.relforcerowsecurity)), null,
  'S4: row level security is on and not forced on every table');

select is((select md5(coalesce(string_agg(c.relname || ':' || coalesce(c.relacl::text, '-') || ':' || coalesce((select string_agg(a.attname || '=' || a.attacl::text, ',' order by a.attname) from pg_attribute a where a.attrelid = c.oid and a.attacl is not null), '-'), E'\n' order by c.relname), ''))
            from pg_class c where c.oid = any (array['public.customers'::regclass, 'public.maintenance_request_share_links'::regclass, 'public.procedures'::regclass, 'public.receipts'::regclass, 'public.recurring_po_templates'::regclass, 'public.restore_points'::regclass, 'public.return_lines'::regclass, 'public.serial_registry'::regclass, 'public.tags'::regclass, 'public.uom_conversions'::regclass, 'public.user_login_devices'::regclass, 'public.vendor_item_mappings'::regclass])), '59030e0af42f6db888dd6ed15a59cd64',
  'S5: the grants of these tables are as before (table and column privileges, md5)');

select is((select has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage')), true,
  'S6: authenticated may call the helper and use schema gate');

select is(pg_temp.probe('public.customers', $q$insert into public.customers (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.customers set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-customers: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.customers', $q$insert into public.customers (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.customers set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-customers: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.maintenance_request_share_links', $q$insert into public.maintenance_request_share_links (organization_id, maintenance_request_id, expires_at, token_hash) values (gen_random_uuid(), gen_random_uuid(), now(), 'x')$q$, $q$update public.maintenance_request_share_links set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-maintenance_request_share_links: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.maintenance_request_share_links', $q$insert into public.maintenance_request_share_links (organization_id, maintenance_request_id, expires_at, token_hash) values (gen_random_uuid(), gen_random_uuid(), now(), 'x')$q$, $q$update public.maintenance_request_share_links set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-maintenance_request_share_links: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.procedures', $q$insert into public.procedures (organization_id, title) values (gen_random_uuid(), 'x')$q$, $q$update public.procedures set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-procedures: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.procedures', $q$insert into public.procedures (organization_id, title) values (gen_random_uuid(), 'x')$q$, $q$update public.procedures set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-procedures: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.receipts', $q$insert into public.receipts (organization_id, purchase_order_id, warehouse_id, receipt_number, immutable_hash) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.receipts set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-receipts: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.receipts', $q$insert into public.receipts (organization_id, purchase_order_id, warehouse_id, receipt_number, immutable_hash) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.receipts set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-receipts: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.recurring_po_templates', $q$insert into public.recurring_po_templates (organization_id, name, cadence, next_run_at) values (gen_random_uuid(), 'x', 'x', now())$q$, $q$update public.recurring_po_templates set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-recurring_po_templates: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.recurring_po_templates', $q$insert into public.recurring_po_templates (organization_id, name, cadence, next_run_at) values (gen_random_uuid(), 'x', 'x', now())$q$, $q$update public.recurring_po_templates set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-recurring_po_templates: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.restore_points', $q$insert into public.restore_points (organization_id, kind, snapshot) values (gen_random_uuid(), 'x', '{}')$q$, $q$update public.restore_points set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-restore_points: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.restore_points', $q$insert into public.restore_points (organization_id, kind, snapshot) values (gen_random_uuid(), 'x', '{}')$q$, $q$update public.restore_points set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-restore_points: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.return_lines', $q$insert into public.return_lines (return_id, organization_id, order_request_line_id, item_id, quantity, disposition) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 'x')$q$, $q$update public.return_lines set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-return_lines: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.return_lines', $q$insert into public.return_lines (return_id, organization_id, order_request_line_id, item_id, quantity, disposition) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 'x')$q$, $q$update public.return_lines set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-return_lines: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.serial_registry', $q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id) values (gen_random_uuid(), gen_random_uuid(), 'x', gen_random_uuid())$q$, $q$update public.serial_registry set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-serial_registry: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.serial_registry', $q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id) values (gen_random_uuid(), gen_random_uuid(), 'x', gen_random_uuid())$q$, $q$update public.serial_registry set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-serial_registry: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.tags', $q$insert into public.tags (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.tags set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-tags: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.tags', $q$insert into public.tags (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.tags set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-tags: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.uom_conversions', $q$insert into public.uom_conversions (organization_id, item_id, from_uom, to_uom, numerator) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 1)$q$, $q$update public.uom_conversions set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-uom_conversions: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.uom_conversions', $q$insert into public.uom_conversions (organization_id, item_id, from_uom, to_uom, numerator) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 1)$q$, $q$update public.uom_conversions set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-uom_conversions: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.user_login_devices', $q$insert into public.user_login_devices (user_id, device_hash) values (gen_random_uuid(), 'x')$q$, $q$update public.user_login_devices set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-user_login_devices: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.user_login_devices', $q$insert into public.user_login_devices (user_id, device_hash) values (gen_random_uuid(), 'x')$q$, $q$update public.user_login_devices set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-user_login_devices: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.vendor_item_mappings', $q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.vendor_item_mappings set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-vendor_item_mappings: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.vendor_item_mappings', $q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.vendor_item_mappings set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-vendor_item_mappings: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.mig_count('$pre_aal2_gate_g06_a$') || '/' || pg_temp.mig_count('$pre_aal2_gate_g06_b$') || '/' || pg_temp.mig_count('$lock_aal2_gate_g06$') || '/' || pg_temp.mig_count('$post_aal2_gate_g06_a$') || '/' || pg_temp.mig_count('$post_aal2_gate_g06_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', null) ~ '^55000:aal2_gate_g06_preflight:.*exist already on', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint aal2_gate_g06_preflight)');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_aal2_gate_g06_b$', null), 'ok/ok',
  'A2: on the tables as they were before the migration (aal2_gate removed) the preflight passes');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.customers for select to authenticated using (true)') ~ '^55000:aal2_gate_g06_preflight:.* rules drifted on: customers;',
          true,
  'A3: a rule of any other name on a table makes the preflight stop (the table is named)');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off(); drop policy "vendor_item_mappings_delete" on public.vendor_item_mappings') ~ '^55000:aal2_gate_g06_preflight:.* rules drifted on: vendor_item_mappings;',
          true,
  'A4: a missing existing rule makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off(); alter policy "customers_select" on public.customers to service_role') ~ '^55000:aal2_gate_g06_preflight:.* rules drifted on: customers;',
          true,
  'A5: a changed existing rule (its roles) makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off(); alter table public.customers force row level security') ~ '^55000:aal2_gate_g06_preflight:.*missing or drifted.*: customers;',
          true,
  'A6: forced row level security makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off(); alter table public.vendor_item_mappings disable row level security') ~ '^55000:aal2_gate_g06_preflight:.*missing or drifted.*: vendor_item_mappings;',
          true,
  'A7: row level security off makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g06_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop (read from the ACL)');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:aal2_gate_g06_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:aal2_gate_g06_preflight:.*drifted \(md5',
          true,
  'A10: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', 'select pg_temp.gate_off()', 'if not r.definer or r.owner <> ''postgres'' or r.cfg <> ''search_path=""'' then', 'if true then') ~ '^55000:aal2_gate_g06_preflight:.*posture drifted',
          true,
  'A11: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');

select is(pg_temp.try_block('$pre_aal2_gate_g06_a$', null, 'like ''aal2\_gate%''', 'like ''zz\_none%''') ~ '^55000:aal2_gate_g06_preflight:.*rules drifted on',
          true,
  'A12: with the check for a second run taken out, the pinned rule lists still stop a second run (a second line of defence)');

select is(pg_temp.locks_after(pg_temp.mig('$lock_aal2_gate_g06$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.customers', 'public.maintenance_request_share_links', 'public.procedures', 'public.receipts', 'public.recurring_po_templates', 'public.restore_points', 'public.return_lines', 'public.serial_registry', 'public.tags', 'public.uom_conversions', 'public.user_login_devices', 'public.vendor_item_mappings']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A13: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');

select is(pg_temp.try_block('$post_aal2_gate_g06_a$', null) || '/' || pg_temp.try_block('$post_aal2_gate_g06_b$', null), 'ok/ok',
  'A15: the post-check passes on the state the migration leaves');

select is(pg_temp.try_block('$post_aal2_gate_g06_a$', 'select pg_temp.gate_off()') ~ '^55000:aal2_gate_g06_postcheck:.*rules drifted on: customers, maintenance_request_share_links, procedures, receipts, recurring_po_templates, restore_points, return_lines, serial_registry, tags, uom_conversions, user_login_devices, vendor_item_mappings;',
          true,
  'A16: the post-check stops on the tables without the new rules (all named)');

select is(pg_temp.try_block('$post_aal2_gate_g06_a$', 'drop policy aal2_gate on public.customers') ~ '^55000:aal2_gate_g06_postcheck:.*rules drifted on: customers;'
          and pg_temp.try_block('$post_aal2_gate_g06_a$', 'drop policy aal2_gate on public.vendor_item_mappings') ~ '^55000:aal2_gate_g06_postcheck:.*rules drifted on: vendor_item_mappings;',
          true,
  'A17: the post-check stops when the rule is missing on the first or on the last table');

select is(pg_temp.try_block('$post_aal2_gate_g06_a$', 'alter policy aal2_gate on public.customers using (true)') ~ '^55000:aal2_gate_g06_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g06_a$', 'alter policy aal2_gate on public.vendor_item_mappings with check (true)') ~ '^55000:aal2_gate_g06_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g06_a$', 'alter policy aal2_gate on public.customers to public') ~ '^55000:aal2_gate_g06_postcheck:.*drifted',
          true,
  'A18: the post-check stops when the rule''s clause or role is changed');

select is(pg_temp.try_block('$post_aal2_gate_g06_a$', 'create policy zz_probe on public.vendor_item_mappings as restrictive for select to authenticated using (true)') ~ '^55000:aal2_gate_g06_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g06_a$', 'alter policy "customers_select" on public.customers to service_role') ~ '^55000:aal2_gate_g06_postcheck:.*drifted',
          true,
  'A19: the post-check stops on an extra rule and on a changed old rule');

select is(pg_temp.try_block('$post_aal2_gate_g06_a$', 'alter table public.customers disable row level security') ~ '^55000:aal2_gate_g06_postcheck:.*row level security drifted on: customers'
          and pg_temp.try_block('$post_aal2_gate_g06_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g06_postcheck:.*not callable',
          true,
  'A20: the post-check stops when row level security is off and when the helper is not callable by authenticated');

select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%quiet_rows_06_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A21: the last recorded statement resets lock_timeout');

select is(pg_temp.try_block('$pre_aal2_gate_g06_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g06_preflight:.*answered blind'
          and pg_temp.try_block('$pre_aal2_gate_g06_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:aal2_gate_g06_preflight:.*answered catalog'
          and pg_temp.try_block('$pre_aal2_gate_g06_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g06_preflight:.*'
          and pg_temp.try_block('$pre_aal2_gate_g06_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A22: the readiness check stops the preflight (55000, hint aal2_gate_g06_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok');

select is(pg_temp.try_block('$post_aal2_gate_g06_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g06_postcheck:.*answered blind'
          and pg_temp.try_block('$post_aal2_gate_g06_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g06_postcheck:.*'
          and pg_temp.try_block('$post_aal2_gate_g06_b$', null) = 'ok',
          true,
  'A23: the post-check stops on the same states and passes when the state is ok');

select is(pg_temp.probe('public.customers', $q$insert into public.customers (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.customers set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-first: with the expression widened to true in both clauses on customers, the enrolled account at aal1 is no longer refused (so the assertion R-customers is what refuses it)');

select is(pg_temp.probe('public.customers', $q$insert into public.customers (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.customers set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-first: with the rule permissive instead of restrictive on customers, the enrolled account at aal1 is no longer refused (so the assertion R-customers is what refuses it)');

select is(pg_temp.probe('public.customers', $q$insert into public.customers (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.customers set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-first: with the rule missing on customers, the enrolled account at aal1 is no longer refused (so the assertion R-customers is what refuses it)');

select is(pg_temp.probe('public.vendor_item_mappings', $q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.vendor_item_mappings set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-last: with the expression widened to true in both clauses on vendor_item_mappings, the enrolled account at aal1 is no longer refused (so the assertion R-vendor_item_mappings is what refuses it)');

select is(pg_temp.probe('public.vendor_item_mappings', $q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.vendor_item_mappings set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-last: with the rule permissive instead of restrictive on vendor_item_mappings, the enrolled account at aal1 is no longer refused (so the assertion R-vendor_item_mappings is what refuses it)');

select is(pg_temp.probe('public.vendor_item_mappings', $q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.vendor_item_mappings set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-last: with the rule missing on vendor_item_mappings, the enrolled account at aal1 is no longer refused (so the assertion R-vendor_item_mappings is what refuses it)');

select is(pg_temp.pins('post'), '', 'Z1: after every undone attempt the rules of the tables are still the pinned ones');

select is(pg_temp.pins('pre', 'select pg_temp.gate_off()'), '', 'Z2: with aal2_gate removed (undone) the rules are exactly the ones the preflight pins');

select * from finish();
rollback;
