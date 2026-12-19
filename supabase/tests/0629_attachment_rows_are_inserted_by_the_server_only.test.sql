-- supabase/tests/0629_attachment_rows_are_inserted_by_the_server_only.test.sql
-- Proves migration 0629 (the rows of public.po_attachments and
-- public.order_request_attachments are inserted by the server only).
--
-- The member insert rule of each table and the INSERT privilege of the
-- signed-in role are removed. The server writes the rows with the service
-- role (PoAttachmentsService.add, OrderAttachmentsService.add). Reading and
-- deleting with the member's own client, the session rule, the privileges of
-- the service role and every row are as before.
--
-- PART K  (K1-K7)   Kept working: reads and deletes of the people who do them
--                   today (manager, owner, staff with the order override in
--                   their warehouse, staff with the purchase order override),
--                   a delete refused where it was refused, the service role
--                   inserting and reading, and the whole server flow (a row
--                   the service role writes is read and deleted by the member).
-- PART R  (R1-R7)   Refused: a direct insert by a manager, the owner and staff
--                   holding the override (42501, permission denied for the
--                   table), with a well-formed row; an upsert; anon on po_attachments; an update by a member.
-- PART T  (T1-T3)   The rules and the privileges as the catalog shows them.
-- PART P  (P0-P7)   The migration's own preflight, replayed from the
--                   statements the CLI recorded.
-- PART A  (A1-A3)   The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X9)   Mutation controls (every mutant is built in an undone
--                   block): each of the two layers refuses on its own, both
--                   together let the row in, and each kept behaviour is the
--                   one that notices its own removal.
-- PART Z  (Z1)      Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace 62900000. Run via `supabase test db` after `supabase db reset`.

begin;
-- The storage service refuses a direct delete unless this is set; not used here.
select plan(38);

\set orgA  '\'62900000-0000-4000-8000-00000000000a\''
\set orgB  '\'62900000-0000-4000-8000-00000000000b\''
\set u_own '\'62900000-0000-4000-8000-0000000000a1\''
\set u_mgr '\'62900000-0000-4000-8000-0000000000a2\''
\set u_sto '\'62900000-0000-4000-8000-0000000000a3\''
\set u_stp '\'62900000-0000-4000-8000-0000000000a4\''
\set u_stn '\'62900000-0000-4000-8000-0000000000a5\''
\set u_viw '\'62900000-0000-4000-8000-0000000000a6\''
\set u_mgb '\'62900000-0000-4000-8000-0000000000b1\''
\set wh    '\'62900000-0000-4000-8000-0000000000c1\''
\set po    '\'62900000-0000-4000-8000-0000000000d1\''
\set ord   '\'62900000-0000-4000-8000-0000000000d2\''
\set poB   '\'62900000-0000-4000-8000-0000000000e1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s155r2.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_mgr, :u_sto, :u_stp, :u_stn, :u_viw, :u_mgb]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S155r2 Org A', 's155r2-org-a'), (:orgB, 'S155r2 Org B', 's155r2-org-b');
update public.organizations set mfa_policy = 'optional' where id in (:orgA, :orgB);
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()), (:orgA, :u_mgr, 'manager', now()), (:orgA, :u_sto, 'staff', now()),
  (:orgA, :u_stp, 'staff', now()), (:orgA, :u_stn, 'staff', now()), (:orgA, :u_viw, 'viewer', now()),
  (:orgB, :u_mgb, 'manager', now());
insert into public.organization_modules (organization_id, module_id, tier, enabled)
select o, 'orders', 'core', true from unnest(array[:orgA, :orgB]::uuid[]) o
on conflict (organization_id, module_id) do update set enabled = true;
-- Staff hold neither permission by default: one has the order override, one the
-- purchase order override, one neither.
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_sto, 'orders:approve', true),
  (:orgA, :u_stp, 'purchase_orders:manage', true),
  (:orgA, :u_stp, 'purchase_orders:read', true);
insert into public.warehouses (id, organization_id, name, code) values (:wh, :orgA, 'S155r2 Depot', 'S155RA');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id) values
  (:orgA, :u_sto, :wh), (:orgA, :u_stp, :wh), (:orgA, :u_stn, :wh);
insert into public.purchase_orders (id, organization_id, po_number) values (:po, :orgA, 'PO-S155R2-A'), (:poB, :orgB, 'PO-S155R2-B');
insert into public.order_requests (id, organization_id, warehouse_id, source, status, requester_user_id, fulfillment_type)
  values (:ord, :orgA, :wh, 'internal', 'completed', :u_mgr, 'pickup');
-- Stored files: one with a row, one without (the file a direct insert would name).
insert into storage.objects (bucket_id, name, owner, owner_id) values
  ('order-attachments', '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d2/a1.jpg', null, null),
  ('order-attachments', '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d2/n1.jpg', null, null);
insert into public.po_attachments (id, organization_id, purchase_order_id, storage_path, file_name, uploaded_by) values
  (md5('s155r2-po-1')::uuid, :orgA, :po, '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d1/a1.pdf', 'slip.pdf', :u_mgr);
insert into public.order_request_attachments (id, organization_id, order_request_id, storage_path, kind, uploaded_by) values
  (md5('s155r2-or-1')::uuid, :orgA, :ord, '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d2/a1.jpg', 'dropoff_photo', :u_mgr);

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<rows>'
-- or 'ERR:<sqlstate>:<message>'.
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XS155', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS155' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows touched, E for a refusal (42501).
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;

-- A select that returns one text value, as p_as with p_sub's claims, always
-- undone: the value, or ERR:<sqlstate> when it raised.
create function pg_temp.cnt(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_state text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS155', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state <> 'XS155' then v := 'ERR:' || v_state; end if;
  end;
  return v;
end $$;

-- A direct insert of a well-formed row (own organization, a parent of that
-- organization, a stored file, the caller as uploader): the short result.
create function pg_temp.ins_po(p_as text, p_sub uuid) returns text language sql as $$
  select pg_temp.sh(p_as, p_sub, format($q$insert into public.po_attachments
      (organization_id, purchase_order_id, storage_path, file_name, uploaded_by)
    values (%L, %L, %L, 'new.pdf', %L)$q$, '62900000-0000-4000-8000-00000000000a', '62900000-0000-4000-8000-0000000000d1',
      '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d1/n1.pdf', p_sub))
$$;
create function pg_temp.ins_or(p_as text, p_sub uuid) returns text language sql as $$
  select pg_temp.sh(p_as, p_sub, format($q$insert into public.order_request_attachments
      (organization_id, order_request_id, storage_path, kind, uploaded_by)
    values (%L, %L, %L, 'dropoff_photo', %L)$q$, '62900000-0000-4000-8000-00000000000a', '62900000-0000-4000-8000-0000000000d2',
      '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d2/n1.jpg', p_sub))
$$;
create function pg_temp.del_po(p_as text, p_sub uuid) returns text language sql as $$
  select pg_temp.sh(p_as, p_sub, format($q$delete from public.po_attachments where id = %L returning id$q$, md5('s155r2-po-1')::uuid))
$$;
create function pg_temp.del_or(p_as text, p_sub uuid) returns text language sql as $$
  select pg_temp.sh(p_as, p_sub, format($q$delete from public.order_request_attachments where id = %L returning id$q$, md5('s155r2-or-1')::uuid))
$$;
create function pg_temp.rd_po(p_as text, p_sub uuid) returns text language sql as $$
  select pg_temp.cnt(p_as, p_sub, 'select count(*)::text from public.po_attachments')
$$;
create function pg_temp.rd_or(p_as text, p_sub uuid) returns text language sql as $$
  select pg_temp.cnt(p_as, p_sub, 'select count(*)::text from public.order_request_attachments')
$$;

-- One attempt after p_prep, ALWAYS undone, as the text of a result function.
create function pg_temp.txt_after(p_prep text, p_call text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    execute p_call into v;
    raise exception using errcode = 'XS155', message = 'undo';
  exception when sqlstate 'XS155' then
    null;
  end;
  return v;
end $$;

-- The rules of the table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session).
create function pg_temp.pols(p_tbl text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass(p_tbl);
    raise exception using errcode = 'XS155', message = 'undo';
  exception when sqlstate 'XS155' then
    null;
  end;
  return v;
end $$;

-- The privileges of the three API roles, select-insert-update-delete as t/f.
create function pg_temp.privs(p_tbl text) returns text language sql as $$
  select string_agg(r || '=' || case when has_table_privilege(r, p_tbl, 'select') then 't' else 'f' end
                            || case when has_table_privilege(r, p_tbl, 'insert') then 't' else 'f' end
                            || case when has_table_privilege(r, p_tbl, 'update') then 't' else 'f' end
                            || case when has_table_privilege(r, p_tbl, 'delete') then 't' else 'f' end,
                    ' ' order by r)
    from unnest(array['anon', 'authenticated', 'service_role']) r
$$;

-- The statements the CLI recorded for the migration (by name, so a renumbering
-- does not touch this file) that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'attachment_rows_are_inserted_by_the_server_only' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'attachment_rows_are_inserted_by_the_server_only' and position(p_tag in st) > 0
$$;

-- The two member insert rules and the privileges as they stood before the
-- migration, restated in an undone block (so it also runs on the state after).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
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
grant select, insert, update, delete on table public.po_attachments to anon;
grant insert, update on table public.po_attachments to authenticated;
grant insert on table public.order_request_attachments to authenticated
$p$
$f$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XS155', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS155' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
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
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XS155', message = 'undo';
  exception when sqlstate 'XS155' then
    null;
  end;
  return v;
end $$;

-- ═══ PART K: kept working ══════════════════════════════════════════════════
select is(
  pg_temp.rd_po('authenticated', :u_mgr) || '/' || pg_temp.rd_po('authenticated', :u_own) || '/' || pg_temp.rd_po('authenticated', :u_stp)
  || '/' || pg_temp.rd_or('authenticated', :u_mgr) || '/' || pg_temp.rd_or('authenticated', :u_own) || '/' || pg_temp.rd_or('authenticated', :u_sto),
  '1/1/1/1/1/1',
  'K1: a manager, the owner and staff holding the override read the rows of both tables with their own client (the services'' list, the zip and the phone lists)');
select is(
  pg_temp.rd_po('authenticated', :u_mgb) || '/' || pg_temp.rd_or('authenticated', :u_mgb),
  '0/0',
  'K2: a manager of another organization reads none of them');
select is(
  pg_temp.del_po('authenticated', :u_mgr) || '/' || pg_temp.del_po('authenticated', :u_own) || '/' || pg_temp.del_po('authenticated', :u_stp)
  || '/' || pg_temp.del_or('authenticated', :u_mgr) || '/' || pg_temp.del_or('authenticated', :u_own) || '/' || pg_temp.del_or('authenticated', :u_sto),
  '1/1/1/1/1/1',
  'K3: a manager, the owner and staff holding the override delete a row with their own client and read it back (the services'' remove)');
select is(
  pg_temp.del_po('authenticated', :u_viw) || '/' || pg_temp.del_po('authenticated', :u_stn) || '/' || pg_temp.del_po('authenticated', :u_mgb)
  || '/' || pg_temp.del_or('authenticated', :u_viw) || '/' || pg_temp.del_or('authenticated', :u_stn) || '/' || pg_temp.del_or('authenticated', :u_mgb),
  '0/0/0/0/0/0',
  'K4: a viewer, staff without the override and a manager of another organization delete nothing (as before)');
select is(
  pg_temp.sh('service_role', null, format($q$insert into public.po_attachments (organization_id, purchase_order_id, storage_path, file_name, content_type, uploaded_by)
      values (%L, %L, %L, 'srv.pdf', 'application/pdf', %L) returning id$q$, :orgA, :po,
      '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d1/s1.pdf', :u_mgr))
  || '/' || pg_temp.sh('service_role', null, format($q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, uploaded_by)
      values (%L, %L, %L, 'dropoff_photo', %L) returning id$q$, :orgA, :ord,
      '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d2/n1.jpg', :u_sto)),
  '1/1',
  'K5: the service role inserts a row into each table and gets its id back (the server''s own write, with the select the client asks for)');
select is(
  pg_temp.rd_po('service_role', null) || '/' || pg_temp.rd_or('service_role', null),
  '1/1',
  'K6: the service role reads both tables');
select is(
  (with s as (select pg_temp.txt_after(
        format($q$set local role service_role; insert into public.order_request_attachments (id, organization_id, order_request_id, storage_path, kind, uploaded_by)
          values (%L, %L, %L, %L, 'dropoff_photo', %L); reset role$q$, md5('s155r2-flow')::uuid, :orgA, :ord,
          '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d2/n1.jpg', :u_sto),
        format($q$select pg_temp.cnt('authenticated', %L, 'select count(*)::text from public.order_request_attachments where id = ''%s''')
              || '/' || pg_temp.sh('authenticated', %L, 'delete from public.order_request_attachments where id = ''%s'' returning id')$q$,
              :u_sto, md5('s155r2-flow')::uuid, :u_sto, md5('s155r2-flow')::uuid)) as x)
   select x from s),
  '1/1',
  'K7: the whole server flow: a row the service role writes is read, and then deleted, by the staff member who holds the order override, with their own client');

-- ═══ PART R: refused ═══════════════════════════════════════════════════════
select is(
  pg_temp.ins_po('authenticated', :u_mgr) || '/' || pg_temp.ins_po('authenticated', :u_own) || '/' || pg_temp.ins_po('authenticated', :u_stp),
  'E/E/E',
  'R1: a direct insert into po_attachments by a manager, the owner and staff holding purchase_orders:manage is refused (42501)');
select is(
  pg_temp.ins_or('authenticated', :u_mgr) || '/' || pg_temp.ins_or('authenticated', :u_own) || '/' || pg_temp.ins_or('authenticated', :u_sto),
  'E/E/E',
  'R2: a direct insert into order_request_attachments by a manager, the owner and staff holding the order override in the order''s warehouse is refused (42501)');
select is(
  pg_temp.att('authenticated', :u_mgr, format($q$insert into public.po_attachments (organization_id, purchase_order_id, storage_path)
      values (%L, %L, %L)$q$, :orgA, :po, '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d1/n1.pdf'))
  || ' / ' || pg_temp.att('authenticated', :u_mgr, format($q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path)
      values (%L, %L, %L)$q$, :orgA, :ord, '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d2/n1.jpg')),
  'ERR:42501:permission denied for table po_attachments / ERR:42501:permission denied for table order_request_attachments',
  'R3: the refusal is the privilege (permission denied for the table), the answer the Data API gives as 403');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$insert into public.po_attachments (id, organization_id, purchase_order_id, storage_path)
      values (%L, %L, %L, %L) on conflict (id) do update set file_name = 'x'$q$, md5('s155r2-po-1')::uuid, :orgA, :po,
      '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d1/n1.pdf'))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$insert into public.order_request_attachments (id, organization_id, order_request_id, storage_path)
      values (%L, %L, %L, %L) on conflict (id) do nothing$q$, md5('s155r2-or-1')::uuid, :orgA, :ord,
      '62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d2/n1.jpg')),
  'E/E',
  'R4: an upsert (insert with a conflict clause) is refused as well');
select is(
  pg_temp.sh('anon', null, 'select id from public.po_attachments')
  || '/' || pg_temp.sh('anon', null, format($q$insert into public.po_attachments (organization_id, purchase_order_id, storage_path) values (%L, %L, 'x/y/z.pdf')$q$, :orgA, :po))
  || '/' || pg_temp.sh('anon', null, 'update public.po_attachments set file_name = ''x''')
  || '/' || pg_temp.sh('anon', null, 'delete from public.po_attachments'),
  'E/E/E/E',
  'R5: the anon role may not read, insert, update or delete po_attachments (no code path uses it)');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$update public.po_attachments set file_name = 'x' where id = %L$q$, md5('s155r2-po-1')::uuid))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.order_request_attachments set file_name = 'x' where id = %L$q$, md5('s155r2-or-1')::uuid))
  || '/' || pg_temp.sh('authenticated', :u_own, format($q$update public.po_attachments set file_name = 'x' where id = %L$q$, md5('s155r2-po-1')::uuid)),
  'E/E/E',
  'R6: a member may not update a row of either table (no code updates them)');
select is(
  pg_temp.ins_po('authenticated', :u_stn) || '/' || pg_temp.ins_po('authenticated', :u_viw) || '/' || pg_temp.ins_po('authenticated', :u_mgb)
  || '/' || pg_temp.ins_or('authenticated', :u_stn) || '/' || pg_temp.ins_or('authenticated', :u_viw) || '/' || pg_temp.ins_or('authenticated', :u_mgb),
  'E/E/E/E/E/E',
  'R7: staff without the override, a viewer and a manager of another organization are refused as before');

-- ═══ PART T: the rules and privileges as the catalog shows them ════════════
select is(pg_temp.pols('public.po_attachments'),
$q$aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
po_attachments manage delete|d|true|authenticated|((( SELECT has_org_role(po_attachments.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(po_attachments.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1
   FROM purchase_orders p
  WHERE ((p.id = po_attachments.purchase_order_id) AND (p.organization_id = po_attachments.organization_id)))))|-
po_attachments read|r|true|authenticated|(EXISTS ( SELECT 1
   FROM purchase_orders p
  WHERE ((p.id = po_attachments.purchase_order_id) AND (p.organization_id = po_attachments.organization_id))))|-$q$,
  'T1: po_attachments holds the session rule, the read rule and the delete rule, word for word, and no insert rule');
select is(
  (select count(*)::text || ':' || coalesce(string_agg(pol.polname || '=' || pol.polcmd::text || pol.polpermissive::text, ',' order by pol.polname collate "C"), '')
     from pg_policy pol where pol.polrelid = 'public.order_request_attachments'::regclass),
  '3:aal2_gate=*false,order_request_attachments manager delete=dtrue,order_request_attachments read=rtrue',
  'T2: order_request_attachments holds the session rule, the delete rule and the read rule, and no insert rule');
select is(
  pg_temp.privs('public.po_attachments') || ' | ' || pg_temp.privs('public.order_request_attachments')
  || ' | ' || (select count(*)::text from pg_trigger t where not t.tgisinternal
                  and t.tgrelid in ('public.po_attachments'::regclass, 'public.order_request_attachments'::regclass))
  || ' | ' || (select string_agg(c.relname || ':' || c.relrowsecurity::text || c.relforcerowsecurity::text, ',' order by c.relname)
                 from pg_class c where c.oid in ('public.po_attachments'::regclass, 'public.order_request_attachments'::regclass)),
  'anon=ffff authenticated=tfft service_role=tttt | anon=ffff authenticated=tfft service_role=tttt | 0 | order_request_attachments:truefalse,po_attachments:truefalse',
  'T3: select-insert-update-delete are none for anon, select and delete for authenticated, all for the service role, on both tables; no trigger of their own; row level security on and not forced');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_attachment_rows$')::text || '/' || pg_temp.mig_count('$lock_attachment_rows$')::text || '/' || pg_temp.mig_count('$post_attachment_rows$')::text,
  '1/1/1',
  'P0: the CLI recorded the migration''s preflight, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_attachment_rows$', null),
  '55000:attachment_rows_preflight:policies drifted, privileges drifted, public.order_request_attachments(policies) drifted, public.po_attachments(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): both insert rules are gone and the privileges are not the ones it restates');
select is(
  pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules and privileges before the migration the preflight passes (the md5 pins are the text the migrations left)');
select is(
  pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
alter policy "po_attachments manage insert" on public.po_attachments with check (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
alter policy "order_request_attachments manager insert" on public.order_request_attachments with check (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
alter policy "po_attachments read" on public.po_attachments using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
alter policy "order_request_attachments manager delete" on public.order_request_attachments using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
drop policy aal2_gate on public.po_attachments$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.order_request_attachments for insert to authenticated with check (true)$x$),
  '55000:attachment_rows_preflight:public.po_attachments(policies) drifted / '
  '55000:attachment_rows_preflight:public.order_request_attachments(policies) drifted / '
  '55000:attachment_rows_preflight:public.po_attachments(policies) drifted / '
  '55000:attachment_rows_preflight:public.order_request_attachments(policies) drifted / '
  '55000:attachment_rows_preflight:policies drifted, public.po_attachments(policies) drifted / '
  '55000:attachment_rows_preflight:policies drifted',
  'P3: a changed insert rule, a changed read or delete rule, a missing session rule or an extra rule stops the preflight and names the table');
select is(
  pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;revoke update on public.po_attachments from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;revoke select on public.po_attachments from anon$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;grant update on public.order_request_attachments to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;grant select on public.order_request_attachments to anon$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;grant select on public.po_attachments to public$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;grant update (file_name) on public.order_request_attachments to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;revoke delete on public.po_attachments from service_role$x$),
  '55000:attachment_rows_preflight:privileges drifted / 55000:attachment_rows_preflight:privileges drifted / '
  '55000:attachment_rows_preflight:privileges drifted / 55000:attachment_rows_preflight:privileges drifted / '
  '55000:attachment_rows_preflight:privileges(public) drifted / '
  '55000:attachment_rows_preflight:privileges(columns) drifted / 55000:attachment_rows_preflight:privileges drifted',
  'P4: privileges other than the ones the migration expects (a grant or a missing grant, PUBLIC, a column grant, the service role) stop the preflight');
select is(
  pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;revoke insert on public.po_attachments from service_role$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;revoke select on public.order_request_attachments from service_role$x$)
 ,
  '55000:attachment_rows_preflight:privileges drifted, public.po_attachments(writer) drifted / '
  '55000:attachment_rows_preflight:privileges drifted, public.order_request_attachments(writer) drifted',
  'P5: the preflight stops unless the service role may insert and read both tables (the server''s writer does not depend on anything removed)');
select is(
  pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
create function public.zz_probe_writer() returns void language plpgsql as $f$ begin insert into public.po_attachments (organization_id) values (null); end $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
create function public.zz_probe_writer2() returns void language sql as $f$ update public.order_request_attachments set file_name = null $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
create function public.zz_probe_reader() returns bigint language sql as $f$ select count(*) from public.order_request_attachments $f$$x$),
  '55000:attachment_rows_preflight:functions(writers) drifted / 55000:attachment_rows_preflight:functions(writers) drifted / ok',
  'P6: a function whose body inserts into, or updates, either table stops the preflight; one that only reads does not');
select is(
  pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;alter table public.po_attachments force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;alter table public.order_request_attachments disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;
create trigger zz_probe before insert on public.po_attachments for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre_attachment_rows$', pg_temp.pre_state() || $x$;drop table public.po_attachments cascade$x$),
  '55000:attachment_rows_preflight:public.po_attachments drifted / 55000:attachment_rows_preflight:public.order_request_attachments drifted / '
  '55000:attachment_rows_preflight:triggers drifted / '
  '55000:attachment_rows_preflight:policies drifted, privileges drifted, public.po_attachments missing, '
  'public.po_attachments(policies) drifted, public.po_attachments(policies) drifted, '
  'public.po_attachments(policies) drifted, public.po_attachments(policies) drifted',
  'P7: forced or disabled row level security, a trigger of the table''s own and a missing table stop the preflight');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public', 'auth', 'storage', 'realtime']) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock_attachment_rows$'), array['public', 'auth', 'storage', 'realtime']),
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'public.po_attachments' union select 'public.order_request_attachments') l)),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the two tables and every existing table supautils.policy_grants lists for the role, and nothing before it');
select is(
  pg_temp.try_block('$post_attachment_rows$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_attachment_rows$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_attachment_rows$', $$grant insert on public.order_request_attachments to authenticated$$)
  || ' / ' || pg_temp.try_block('$post_attachment_rows$', $$grant select on public.po_attachments to anon$$)
  || ' / ' || pg_temp.try_block('$post_attachment_rows$', $$grant update on public.po_attachments to authenticated$$)
  || ' / ' || pg_temp.try_block('$post_attachment_rows$', $$revoke delete on public.po_attachments from authenticated$$)
  || ' / ' || pg_temp.try_block('$post_attachment_rows$', $$grant insert (file_name) on public.po_attachments to authenticated$$)
  || ' / ' || pg_temp.try_block('$post_attachment_rows$', $$create policy zz_probe on public.po_attachments for all to authenticated using (true)$$)
  || ' / ' || pg_temp.try_block('$post_attachment_rows$', $$drop policy "po_attachments read" on public.po_attachments$$)
  || ' / ' || pg_temp.try_block('$post_attachment_rows$', $$alter policy "order_request_attachments manager delete" on public.order_request_attachments using (true)$$)
  || ' / ' || pg_temp.try_block('$post_attachment_rows$', $$alter table public.order_request_attachments disable row level security$$),
  '55000:attachment_rows_postcheck:policies drifted, privileges drifted, privileges(any_column) drifted, public.order_request_attachments(insert) drifted, public.po_attachments(insert) drifted / '
  '55000:attachment_rows_postcheck:privileges drifted, privileges(any_column) drifted / '
  '55000:attachment_rows_postcheck:privileges drifted / '
  '55000:attachment_rows_postcheck:privileges drifted, privileges(any_column) drifted / '
  '55000:attachment_rows_postcheck:privileges drifted / '
  '55000:attachment_rows_postcheck:privileges(any_column) drifted, privileges(columns) drifted / '
  '55000:attachment_rows_postcheck:policies drifted, public.po_attachments(insert) drifted / '
  '55000:attachment_rows_postcheck:policies drifted / '
  '55000:attachment_rows_postcheck:policies drifted / '
  '55000:attachment_rows_postcheck:public.order_request_attachments(rls) drifted',
  'A3: the post-check stops the file when an insert rule or a privilege is back, a rule is changed or missing, a column grant allows an insert, or row level security is off');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
select is(
  pg_temp.txt_after($x$
create policy zz_open on public.po_attachments for insert to authenticated with check (true);
create policy zz_open on public.order_request_attachments for insert to authenticated with check (true)$x$,
    format($c$select pg_temp.ins_po('authenticated', %L) || '/' || pg_temp.ins_or('authenticated', %L)$c$, :u_mgr, :u_mgr)),
  'E/E',
  'X1: with an insert rule back and the privilege still revoked, the insert is refused: the privilege refuses on its own');
select is(
  pg_temp.txt_after($x$
grant insert on public.po_attachments to authenticated;
grant insert on public.order_request_attachments to authenticated$x$,
    format($c$select pg_temp.ins_po('authenticated', %L) || '/' || pg_temp.ins_or('authenticated', %L)$c$, :u_mgr, :u_mgr)),
  'E/E',
  'X2: with the privilege back and no insert rule, the insert is refused: row level security refuses on its own');
select is(
  pg_temp.txt_after(pg_temp.pre_state(),
    format($c$select pg_temp.ins_po('authenticated', %L) || '/' || pg_temp.ins_or('authenticated', %L)$c$, :u_mgr, :u_sto)),
  '1/1',
  'X3: with both back (the state before the migration) the same two inserts are accepted (the control that shows R1 and R2 can fail)');
select is(
  pg_temp.txt_after($x$grant update on public.po_attachments to authenticated$x$,
    format($c$select pg_temp.sh('authenticated', %L, 'update public.po_attachments set file_name = ''x''')$c$, :u_mgr)),
  '0',
  'X4: with the update privilege back, the same update is no longer refused for the privilege (it touches no row: R6 notices the privilege)');
select is(
  pg_temp.txt_after($x$grant select on public.po_attachments to anon$x$,
    $c$select pg_temp.sh('anon', null, 'select id from public.po_attachments')$c$),
  '0',
  'X5: with the select privilege back, anon is no longer refused (R5 notices the privilege)');
select is(
  pg_temp.txt_after($x$drop policy "po_attachments manage delete" on public.po_attachments$x$,
    format($c$select pg_temp.del_po('authenticated', %L)$c$, :u_mgr)),
  '0',
  'X6: without the delete rule a manager deletes nothing (K3 notices)');
select is(
  pg_temp.txt_after($x$revoke delete on public.order_request_attachments from authenticated$x$,
    format($c$select pg_temp.del_or('authenticated', %L)$c$, :u_mgr)),
  'E',
  'X7: without the delete privilege a manager''s delete is refused (K3 notices)');
select is(
  pg_temp.txt_after($x$revoke select on public.po_attachments from authenticated$x$,
    format($c$select pg_temp.rd_po('authenticated', %L)$c$, :u_mgr)),
  'ERR:42501',
  'X8: without the select privilege the list read is refused (K1 notices)');
select is(
  pg_temp.txt_after($x$revoke insert on public.po_attachments from service_role$x$,
    $c$select pg_temp.sh('service_role', null, 'insert into public.po_attachments (organization_id, purchase_order_id, storage_path) values (''62900000-0000-4000-8000-00000000000a'', ''62900000-0000-4000-8000-0000000000d1'', ''62900000-0000-4000-8000-00000000000a/62900000-0000-4000-8000-0000000000d1/s9.pdf'')')$c$),
  'E',
  'X9: without the service role''s insert privilege the server''s own write is refused (K5 notices)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.po_attachments where organization_id = :orgA)
  || '/' || (select count(*)::text from public.order_request_attachments where organization_id = :orgA),
  '1/1',
  'Z1: the undone attempts changed no row (the rows left are the fixture''s two)');

select * from finish();
rollback;
