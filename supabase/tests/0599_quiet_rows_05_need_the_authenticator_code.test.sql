-- supabase/tests/0599_quiet_rows_05_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0599: one RESTRICTIVE rule named aal2_gate, for all
-- commands, to authenticated, on each of these 12 tables: bundle_components, bundle_distributions, delivery_locations, integration_deliveries, item_import_batches, item_tags, order_request_attachments, po_attachments, procedure_comments, public_link_catalog_entries, size_scales, user_category_assignments.
--   USING and WITH CHECK  (select gate.session_meets_mfa())
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads no row, writes no
-- row and has its insert refused. A session at the second level, an account
-- with no verified factor (or only an unverified one) and the service role are
-- as they were. The rules the tables already have are not touched.
--
-- NUMBER: no check reads 0599. The recorded statements are found by the
-- migration's name (quiet_rows_05_need_the_authenticator_code) and its blocks by their dollar tags, so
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
-- a0599000. begin/rollback: nothing leaks.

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
  if pg_temp.at0639('delivery_locations', 'delivery_locations_select', '385b015105cf5ae55b679438564a8332') then alter policy delivery_locations_select on public.delivery_locations using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = delivery_locations.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('procedure_comments', 'procedure_comments_delete_own', 'dbd3f6992edcbedb7dc9ecb3e121e92d') then alter policy procedure_comments_delete_own on public.procedure_comments using ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT public.has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))); end if;
  if pg_temp.at0639('procedure_comments', 'procedure_comments_insert', '329a0339b73072e3fd5ed21f3ca2dc91') then alter policy procedure_comments_insert on public.procedure_comments with check ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND (author_id = auth.uid()) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1 FROM public.procedures p WHERE ((p.id = procedure_comments.procedure_id) AND (p.organization_id = procedure_comments.organization_id)))))); end if;
  if pg_temp.at0639('procedure_comments', 'procedure_comments_update_own', '222251e34ffa8a69b4f69da80f2ec512') then alter policy procedure_comments_update_own on public.procedure_comments using ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT public.has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))) with check ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT public.has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))); end if;
  if pg_temp.at0639('purchase_orders', 'purchase_orders_insert', '632d5f9047977fc2c7ec926e848293d1') then alter policy purchase_orders_insert on public.purchase_orders with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('purchase_orders', 'purchase_orders_update', '70db9f804592dd9925f99de496f0fa6c') then alter policy purchase_orders_update on public.purchase_orders using (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))) with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('user_category_assignments', 'user_category_assignments_select', '6be3d7c082461758e54747d0794dd850') then alter policy user_category_assignments_select on public.user_category_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_category_assignments.organization_id, 'manager'::text) AS has_org_role))); end if;
end $$;
select plan(61);
-- Re-pinned by fix/attachment-rows-are-inserted-by-the-server-only: the two member insert rules and the INSERT and UPDATE privileges the migration 0629 removes are put back first (rolled back with the file), as this file proves the rules and privileges as they stood before it.
create policy "po_attachments manage insert" on public.po_attachments for insert to authenticated
  with check (
    ( ( select public.has_org_role(po_attachments.organization_id, 'manager') )
      or ( select public.has_permission(po_attachments.organization_id, 'purchase_orders:manage') ) )
    and exists (
      select 1 from public.purchase_orders p
       where p.id = po_attachments.purchase_order_id
         and p.organization_id = po_attachments.organization_id
    )
  );
comment on policy "po_attachments manage insert" on public.po_attachments is
  'A manager or purchase_orders:manage, and the purchase order readable by the caller, which also keeps it in the row''s organization (0491).';
create policy "order_request_attachments manager insert" on public.order_request_attachments for insert to authenticated
  with check (
    organization_id in (select public.rls_orgs_with_permission('orders:approve'))
    and organization_id in (select public.rls_orgs_with_module('orders'))
    and exists (
      select 1 from public.order_requests o
      where o.id = order_request_attachments.order_request_id
        and o.organization_id = order_request_attachments.organization_id
        and o.status in (
          'staged_for_pickup', 'staged_for_delivery',
          'in_transit', 'signature_requested', 'completed'
        )
        and public.user_can_access_warehouse((select auth.uid()), o.warehouse_id, 'write')
    )
    and split_part(storage_path, '/', 1) = organization_id::text
    and storage_path = organization_id::text || '/' || order_request_id::text || '/'
                       || split_part(storage_path, '/', 3)
    and split_part(storage_path, '/', 3) ~ '^[A-Za-z0-9_-]{1,120}(\.[A-Za-z0-9]{1,10}){1,3}$'
    and exists (
      select 1 from storage.objects so
       where so.bucket_id = 'order-attachments'
         and so.name = order_request_attachments.storage_path
         and public.order_attachment_object_readable(so.name, coalesce(so.owner_id, so.owner::text))
    )
    and (uploaded_by is null or uploaded_by = (select auth.uid()))
  );
comment on policy "order_request_attachments manager insert" on public.order_request_attachments is
  'S11-F: a member who holds orders:approve, with the Orders module on, adds an attachment to an order of the '
  'organization in a delivery or completed status whose warehouse they may write in; its path is exactly '
  '{organization}/{order}/{file} with the web''s file-name rule, the stored file is in the bucket and readable to the '
  'caller under order_attachment_object_readable, and uploaded_by is the caller or empty. The name is historical.';
revoke all on table public.po_attachments from anon, authenticated, service_role;
grant select, insert, update, delete on table public.po_attachments to anon;
grant select, insert, update, delete on table public.po_attachments to authenticated;
grant select, insert, update, delete, truncate, references, trigger, maintain on table public.po_attachments to service_role;
revoke all on table public.order_request_attachments from authenticated, service_role;
grant select, insert, delete on table public.order_request_attachments to authenticated;
grant select, insert, update, delete, truncate, references, trigger, maintain on table public.order_request_attachments to service_role;

\set en '\'a0599000-0000-4000-8000-0000000000a1\''
\set nf '\'a0599000-0000-4000-8000-0000000000a2\''
\set uv '\'a0599000-0000-4000-8000-0000000000a3\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6g.invalid', '{}'::jsonb
  from unnest(array[:en, :nf, :uv]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0599000-0000-4000-8000-000000000f01', :en, 'f en', 'totp', 'verified',   now(), now()),
  ('a0599000-0000-4000-8000-000000000f03', :uv, 'f uv', 'totp', 'unverified', now(), now());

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
  foreach t in array array['bundle_components', 'bundle_distributions', 'delivery_locations', 'integration_deliveries', 'item_import_batches', 'item_tags', 'order_request_attachments', 'po_attachments', 'procedure_comments', 'public_link_catalog_entries', 'size_scales', 'user_category_assignments'] loop
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'aal2_gate') then
      execute format('drop policy aal2_gate on public.%I', t);
    end if;
  end loop;
end $$;

-- The tables whose rules do not match the pins ('post': the pins with aal2_gate,
-- 'pre': the pins before it), after p_prep, ALWAYS undone; '' when none.
create function pg_temp.pins(p_which text, p_prep text default null) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform set_config('search_path', 'public, extensions', true);
    select coalesce(string_agg(w.tbl, ', ' order by w.tbl), '') into v
      from (values
    ('bundle_components', 'a940d4b7b2910cbf6adcf993c6fa050a'),
    ('bundle_distributions', 'b01f2ac926938009193a273276eceff3'),
    ('delivery_locations', 'f75f967d291d0c9d9e56458edb8b6117'),
    ('integration_deliveries', '9937f071ac26fa55af0315bcaaa7e336'),
    ('item_import_batches', 'e546a2331938ef88919c9cc9aa363b7f'),
    ('item_tags', 'be0eae7334e43016eab2c9a50557485a'),
    ('order_request_attachments', '797f319c79f826d1fccfd479e9182b5f'),
    ('po_attachments', '461b960ed697a97157389d1f3d39d98b'),
    ('procedure_comments', '33e7b2fab2f1d15a599891afb9ea3436'),
    ('public_link_catalog_entries', '49845cc76ce333f3d971b7132f88dae9'),
    ('size_scales', '7781d65e2f6e6552b1d56b80e00ba5dd'),
    ('user_category_assignments', 'cb0b488bf9b324f2ec0f4fa0c75e54d7')) as w(tbl, want_pre)
      join (values
    ('bundle_components', '5e88b7abeba2a26c4cce24ba02487f43'),
    ('bundle_distributions', 'cce8dc731cde9f60c14a2e6bc1a1dafd'),
    ('delivery_locations', '7462890570c8cdcb194cd3e8823da5e1'),
    ('integration_deliveries', 'c6f60374dfa7575a085670286f4d327f'),
    ('item_import_batches', '455a372a30888cd2a9833d447c041770'),
    ('item_tags', '471edf99c1cf8e3110e8862583152998'),
    ('order_request_attachments', '28ffaab13ccc7a9860c89bcadec85668'),
    ('po_attachments', '122dcb3d8f4202ba871cab3017da6d70'),
    ('procedure_comments', 'f7c3e01e53cb20f67ce55962a95f59f2'),
    ('public_link_catalog_entries', 'bbb12eb3600bf5482bc35bed3a60b1ae'),
    ('size_scales', '90255a00b5e89aeeb9c019215f5bb21d'),
    ('user_category_assignments', 'e57b23e2c89dff2cbbe85b7a0e4cccb1')) as q(tbl, want_post) on q.tbl = w.tbl
     where case when p_which = 'pre' then w.want_pre else q.want_post end is distinct from (
            select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
              from pg_policy pol
             where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG05', message = 'undo';
  exception when sqlstate 'XXG05' then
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
   where m.name like '%quiet_rows_05_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_05_need_the_authenticator_code' and position(p_tag in st) > 0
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
    execute v_text;
    raise exception using errcode = 'XXG05', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXG05' then return 'ok'; end if;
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
    raise exception using errcode = 'XXG05', message = 'undo';
  exception when sqlstate 'XXG05' then
    null;
  end;
  return v;
end $$;

select is((select string_agg(c.relname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|' || (select string_agg(x::regrole::text, ',' order by x::regrole::text) from unnest(pol.polroles) x)
                         || '|' || pg_get_expr(pol.polqual, pol.polrelid) || '|' || pg_get_expr(pol.polwithcheck, pol.polrelid), E'\n' order by c.relname)
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
           where pol.polname = 'aal2_gate' and pol.polrelid = any (array['public.bundle_components'::regclass, 'public.bundle_distributions'::regclass, 'public.delivery_locations'::regclass, 'public.integration_deliveries'::regclass, 'public.item_import_batches'::regclass, 'public.item_tags'::regclass, 'public.order_request_attachments'::regclass, 'public.po_attachments'::regclass, 'public.procedure_comments'::regclass, 'public.public_link_catalog_entries'::regclass, 'public.size_scales'::regclass, 'public.user_category_assignments'::regclass])),
          $r$bundle_components|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
bundle_distributions|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
delivery_locations|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
integration_deliveries|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
item_import_batches|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
item_tags|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
order_request_attachments|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
po_attachments|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
procedure_comments|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
public_link_catalog_entries|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
size_scales|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
user_category_assignments|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)$r$,
  'S1: aal2_gate is on exactly the 12 table(s) of this file, one RESTRICTIVE rule each, for all commands, to authenticated only, the expression one call of the helper in a sub-select in both clauses');

select is(pg_temp.pins('post'), '', 'S2: the rules of each table are the ones it had and aal2_gate (md5 of the catalog deparse, each rule''s roles sorted by name)');

select is((select count(*) from pg_policy where polname like 'aal2\_gate%' and polrelid = any (array['public.bundle_components'::regclass, 'public.bundle_distributions'::regclass, 'public.delivery_locations'::regclass, 'public.integration_deliveries'::regclass, 'public.item_import_batches'::regclass, 'public.item_tags'::regclass, 'public.order_request_attachments'::regclass, 'public.po_attachments'::regclass, 'public.procedure_comments'::regclass, 'public.public_link_catalog_entries'::regclass, 'public.size_scales'::regclass, 'public.user_category_assignments'::regclass])), 12::bigint,
  'S3: no rule of another name of the family is on these tables');

select is((select string_agg(c.relname, ',' order by c.relname) from pg_class c where c.oid = any (array['public.bundle_components'::regclass, 'public.bundle_distributions'::regclass, 'public.delivery_locations'::regclass, 'public.integration_deliveries'::regclass, 'public.item_import_batches'::regclass, 'public.item_tags'::regclass, 'public.order_request_attachments'::regclass, 'public.po_attachments'::regclass, 'public.procedure_comments'::regclass, 'public.public_link_catalog_entries'::regclass, 'public.size_scales'::regclass, 'public.user_category_assignments'::regclass]) and (not c.relrowsecurity or c.relforcerowsecurity)), null,
  'S4: row level security is on and not forced on every table');

select is((select md5(coalesce(string_agg(c.relname || ':' || coalesce(c.relacl::text, '-') || ':' || coalesce((select string_agg(a.attname || '=' || a.attacl::text, ',' order by a.attname) from pg_attribute a where a.attrelid = c.oid and a.attacl is not null), '-'), E'\n' order by c.relname), ''))
            from pg_class c where c.oid = any (array['public.bundle_components'::regclass, 'public.bundle_distributions'::regclass, 'public.delivery_locations'::regclass, 'public.integration_deliveries'::regclass, 'public.item_import_batches'::regclass, 'public.item_tags'::regclass, 'public.order_request_attachments'::regclass, 'public.po_attachments'::regclass, 'public.procedure_comments'::regclass, 'public.public_link_catalog_entries'::regclass, 'public.size_scales'::regclass, 'public.user_category_assignments'::regclass])), '31651f65b5355504f3fa5a76926adbf6',
  'S5: the grants of these tables are as before (table and column privileges, md5)');

select is((select has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage')), true,
  'S6: authenticated may call the helper and use schema gate');

select is(pg_temp.probe('public.bundle_components', $q$insert into public.bundle_components (bundle_id, item_id, quantity) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.bundle_components set bundle_id = bundle_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-bundle_components: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.bundle_components', $q$insert into public.bundle_components (bundle_id, item_id, quantity) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.bundle_components set bundle_id = bundle_id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-bundle_components: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.bundle_distributions', $q$insert into public.bundle_distributions (organization_id, bundle_id, warehouse_id, quantity) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.bundle_distributions set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-bundle_distributions: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.bundle_distributions', $q$insert into public.bundle_distributions (organization_id, bundle_id, warehouse_id, quantity) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.bundle_distributions set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-bundle_distributions: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.delivery_locations', $q$insert into public.delivery_locations (organization_id, order_request_id, lat, lng) values (gen_random_uuid(), gen_random_uuid(), 1, 1)$q$, $q$update public.delivery_locations set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-delivery_locations: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.delivery_locations', $q$insert into public.delivery_locations (organization_id, order_request_id, lat, lng) values (gen_random_uuid(), gen_random_uuid(), 1, 1)$q$, $q$update public.delivery_locations set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-delivery_locations: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.integration_deliveries', $q$insert into public.integration_deliveries (organization_id, endpoint_id, event_type, payload) values (gen_random_uuid(), gen_random_uuid(), 'x', '{}')$q$, $q$update public.integration_deliveries set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-integration_deliveries: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.integration_deliveries', $q$insert into public.integration_deliveries (organization_id, endpoint_id, event_type, payload) values (gen_random_uuid(), gen_random_uuid(), 'x', '{}')$q$, $q$update public.integration_deliveries set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-integration_deliveries: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.item_import_batches', $q$insert into public.item_import_batches (organization_id, sha256) values (gen_random_uuid(), 'x')$q$, $q$update public.item_import_batches set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-item_import_batches: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.item_import_batches', $q$insert into public.item_import_batches (organization_id, sha256) values (gen_random_uuid(), 'x')$q$, $q$update public.item_import_batches set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-item_import_batches: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.item_tags', $q$insert into public.item_tags (item_id, tag_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.item_tags set item_id = item_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-item_tags: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.item_tags', $q$insert into public.item_tags (item_id, tag_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.item_tags set item_id = item_id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-item_tags: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.order_request_attachments', $q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.order_request_attachments set id = id$q$, 'off'), 'E1=1/1/P/1 E0=1/1/P/1 E2=1/1/P/1 NF=1/1/P/1 UV=1/1/P/1 SV=1/1/1/1 ',
  'K-order_request_attachments: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.order_request_attachments', $q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.order_request_attachments set id = id$q$, 'on'), 'E1=0/E/P/0 E0=0/E/P/0 E2=1/1/P/1 NF=1/1/P/1 UV=1/1/P/1 SV=1/1/1/1 ',
  'R-order_request_attachments: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.po_attachments', $q$insert into public.po_attachments (organization_id, purchase_order_id, storage_path) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.po_attachments set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-po_attachments: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.po_attachments', $q$insert into public.po_attachments (organization_id, purchase_order_id, storage_path) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.po_attachments set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-po_attachments: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.procedure_comments', $q$insert into public.procedure_comments (procedure_id, organization_id, body) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.procedure_comments set body = body$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-procedure_comments: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.procedure_comments', $q$insert into public.procedure_comments (procedure_id, organization_id, body) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.procedure_comments set body = body$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-procedure_comments: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.public_link_catalog_entries', $q$insert into public.public_link_catalog_entries (link_id, item_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.public_link_catalog_entries set link_id = link_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-public_link_catalog_entries: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.public_link_catalog_entries', $q$insert into public.public_link_catalog_entries (link_id, item_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.public_link_catalog_entries set link_id = link_id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-public_link_catalog_entries: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.size_scales', $q$insert into public.size_scales (key, name, kind) values ('x', 'x', 'x')$q$, $q$update public.size_scales set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-size_scales: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.size_scales', $q$insert into public.size_scales (key, name, kind) values ('x', 'x', 'x')$q$, $q$update public.size_scales set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-size_scales: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.user_category_assignments', $q$insert into public.user_category_assignments (organization_id, user_id, category_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.user_category_assignments set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-user_category_assignments: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.user_category_assignments', $q$insert into public.user_category_assignments (organization_id, user_id, category_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.user_category_assignments set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-user_category_assignments: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.mig_count('$pre_aal2_gate_g05_a$') || '/' || pg_temp.mig_count('$pre_aal2_gate_g05_b$') || '/' || pg_temp.mig_count('$lock_aal2_gate_g05$') || '/' || pg_temp.mig_count('$post_aal2_gate_g05_a$') || '/' || pg_temp.mig_count('$post_aal2_gate_g05_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', null) ~ '^55000:aal2_gate_g05_preflight:.*exist already on', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint aal2_gate_g05_preflight)');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_aal2_gate_g05_b$', null), 'ok/ok',
  'A2: on the tables as they were before the migration (aal2_gate removed) the preflight passes');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.bundle_components for select to authenticated using (true)') ~ '^55000:aal2_gate_g05_preflight:.* rules drifted on: bundle_components;',
          true,
  'A3: a rule of any other name on a table makes the preflight stop (the table is named)');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off(); drop policy "user_category_assignments_select" on public.user_category_assignments') ~ '^55000:aal2_gate_g05_preflight:.* rules drifted on: user_category_assignments;',
          true,
  'A4: a missing existing rule makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off(); alter policy "bundle_components_select" on public.bundle_components to service_role') ~ '^55000:aal2_gate_g05_preflight:.* rules drifted on: bundle_components;',
          true,
  'A5: a changed existing rule (its roles) makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off(); alter table public.bundle_components force row level security') ~ '^55000:aal2_gate_g05_preflight:.*missing or drifted.*: bundle_components;',
          true,
  'A6: forced row level security makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off(); alter table public.user_category_assignments disable row level security') ~ '^55000:aal2_gate_g05_preflight:.*missing or drifted.*: user_category_assignments;',
          true,
  'A7: row level security off makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g05_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop (read from the ACL)');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:aal2_gate_g05_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:aal2_gate_g05_preflight:.*drifted \(md5',
          true,
  'A10: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', 'select pg_temp.gate_off()', 'if not r.definer or r.owner <> ''postgres'' or r.cfg <> ''search_path=""'' then', 'if true then') ~ '^55000:aal2_gate_g05_preflight:.*posture drifted',
          true,
  'A11: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');

select is(pg_temp.try_block('$pre_aal2_gate_g05_a$', null, 'like ''aal2\_gate%''', 'like ''zz\_none%''') ~ '^55000:aal2_gate_g05_preflight:.*rules drifted on',
          true,
  'A12: with the check for a second run taken out, the pinned rule lists still stop a second run (a second line of defence)');

select is(pg_temp.locks_after(pg_temp.mig('$lock_aal2_gate_g05$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.bundle_components', 'public.bundle_distributions', 'public.delivery_locations', 'public.integration_deliveries', 'public.item_import_batches', 'public.item_tags', 'public.order_request_attachments', 'public.po_attachments', 'public.procedure_comments', 'public.public_link_catalog_entries', 'public.size_scales', 'public.user_category_assignments']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A13: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');

select is(pg_temp.try_block('$post_aal2_gate_g05_a$', null) || '/' || pg_temp.try_block('$post_aal2_gate_g05_b$', null), 'ok/ok',
  'A15: the post-check passes on the state the migration leaves');

select is(pg_temp.try_block('$post_aal2_gate_g05_a$', 'select pg_temp.gate_off()') ~ '^55000:aal2_gate_g05_postcheck:.*rules drifted on: bundle_components, bundle_distributions, delivery_locations, integration_deliveries, item_import_batches, item_tags, order_request_attachments, po_attachments, procedure_comments, public_link_catalog_entries, size_scales, user_category_assignments;',
          true,
  'A16: the post-check stops on the tables without the new rules (all named)');

select is(pg_temp.try_block('$post_aal2_gate_g05_a$', 'drop policy aal2_gate on public.bundle_components') ~ '^55000:aal2_gate_g05_postcheck:.*rules drifted on: bundle_components;'
          and pg_temp.try_block('$post_aal2_gate_g05_a$', 'drop policy aal2_gate on public.user_category_assignments') ~ '^55000:aal2_gate_g05_postcheck:.*rules drifted on: user_category_assignments;',
          true,
  'A17: the post-check stops when the rule is missing on the first or on the last table');

select is(pg_temp.try_block('$post_aal2_gate_g05_a$', 'alter policy aal2_gate on public.bundle_components using (true)') ~ '^55000:aal2_gate_g05_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g05_a$', 'alter policy aal2_gate on public.user_category_assignments with check (true)') ~ '^55000:aal2_gate_g05_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g05_a$', 'alter policy aal2_gate on public.bundle_components to public') ~ '^55000:aal2_gate_g05_postcheck:.*drifted',
          true,
  'A18: the post-check stops when the rule''s clause or role is changed');

select is(pg_temp.try_block('$post_aal2_gate_g05_a$', 'create policy zz_probe on public.user_category_assignments as restrictive for select to authenticated using (true)') ~ '^55000:aal2_gate_g05_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g05_a$', 'alter policy "bundle_components_select" on public.bundle_components to service_role') ~ '^55000:aal2_gate_g05_postcheck:.*drifted',
          true,
  'A19: the post-check stops on an extra rule and on a changed old rule');

select is(pg_temp.try_block('$post_aal2_gate_g05_a$', 'alter table public.bundle_components disable row level security') ~ '^55000:aal2_gate_g05_postcheck:.*row level security drifted on: bundle_components'
          and pg_temp.try_block('$post_aal2_gate_g05_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g05_postcheck:.*not callable',
          true,
  'A20: the post-check stops when row level security is off and when the helper is not callable by authenticated');

select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%quiet_rows_05_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A21: the last recorded statement resets lock_timeout');

select is(pg_temp.try_block('$pre_aal2_gate_g05_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g05_preflight:.*answered blind'
          and pg_temp.try_block('$pre_aal2_gate_g05_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:aal2_gate_g05_preflight:.*answered catalog'
          and pg_temp.try_block('$pre_aal2_gate_g05_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g05_preflight:.*'
          and pg_temp.try_block('$pre_aal2_gate_g05_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A22: the readiness check stops the preflight (55000, hint aal2_gate_g05_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok');

select is(pg_temp.try_block('$post_aal2_gate_g05_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g05_postcheck:.*answered blind'
          and pg_temp.try_block('$post_aal2_gate_g05_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g05_postcheck:.*'
          and pg_temp.try_block('$post_aal2_gate_g05_b$', null) = 'ok',
          true,
  'A23: the post-check stops on the same states and passes when the state is ok');

select is(pg_temp.probe('public.bundle_components', $q$insert into public.bundle_components (bundle_id, item_id, quantity) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.bundle_components set bundle_id = bundle_id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-first: with the expression widened to true in both clauses on bundle_components, the enrolled account at aal1 is no longer refused (so the assertion R-bundle_components is what refuses it)');

select is(pg_temp.probe('public.bundle_components', $q$insert into public.bundle_components (bundle_id, item_id, quantity) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.bundle_components set bundle_id = bundle_id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-first: with the rule permissive instead of restrictive on bundle_components, the enrolled account at aal1 is no longer refused (so the assertion R-bundle_components is what refuses it)');

select is(pg_temp.probe('public.bundle_components', $q$insert into public.bundle_components (bundle_id, item_id, quantity) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.bundle_components set bundle_id = bundle_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-first: with the rule missing on bundle_components, the enrolled account at aal1 is no longer refused (so the assertion R-bundle_components is what refuses it)');

select is(pg_temp.probe('public.user_category_assignments', $q$insert into public.user_category_assignments (organization_id, user_id, category_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.user_category_assignments set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-last: with the expression widened to true in both clauses on user_category_assignments, the enrolled account at aal1 is no longer refused (so the assertion R-user_category_assignments is what refuses it)');

select is(pg_temp.probe('public.user_category_assignments', $q$insert into public.user_category_assignments (organization_id, user_id, category_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.user_category_assignments set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-last: with the rule permissive instead of restrictive on user_category_assignments, the enrolled account at aal1 is no longer refused (so the assertion R-user_category_assignments is what refuses it)');

select is(pg_temp.probe('public.user_category_assignments', $q$insert into public.user_category_assignments (organization_id, user_id, category_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.user_category_assignments set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-last: with the rule missing on user_category_assignments, the enrolled account at aal1 is no longer refused (so the assertion R-user_category_assignments is what refuses it)');

select is(pg_temp.pins('post'), '', 'Z1: after every undone attempt the rules of the tables are still the pinned ones');

select is(pg_temp.pins('pre', 'select pg_temp.gate_off()'), '', 'Z2: with aal2_gate removed (undone) the rules are exactly the ones the preflight pins');

select * from finish();
rollback;
