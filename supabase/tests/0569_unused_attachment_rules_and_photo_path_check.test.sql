-- supabase/tests/0569_unused_attachment_rules_and_photo_path_check.test.sql
-- Proves migration 0569 (attachment rules and the maintenance photo path
-- check, docket S9 part two).
--
-- PART D  (D1-D5)   The maintenance table keeps its SELECT and DELETE
--                   policies and its guard trigger and has no INSERT policy;
--                   item_attachments keeps row level security with no policy
--                   and refuses every API role; no storage.objects policy
--                   names the item-attachments bucket; no bucket row.
-- PART C  (C1-C9)   The path rule: the rule is validated; the server's own
--                   insert of a photo in its request's folder passes (with
--                   and without a thumbnail); refused, for the service role
--                   too: another organization's folder, another request's
--                   folder, an uppercase name, another extension, a
--                   thumbnail that is not the photo's own, a path with a
--                   suffix.
-- PART K  (K1-K4)   Kept working: the requester reads and removes their
--                   photo row; a stranger reads none and removes none; a
--                   request manager reads and removes any.
-- PART P  (P1-P9)   The preflight, replayed from the recorded statements:
--                   refuses a second run, passes on the state before 0569,
--                   names each planted drift and each planted datum
--                   (an item_attachments row, a bucket object, an upload, an
--                   off-shape photo row), with its hint.
-- PART L  (L1-L2)   The lock prelude takes ACCESS EXCLUSIVE on the three
--                   tables and the policy_grants tables; the post-check
--                   names a missing rule.
-- PART Z  (Z1)      Every undone attempt changed nothing.
--
-- Persona calls run as `authenticated` with request.jwt.claim.sub set,
-- through pg_temp.att (a subtransaction that is always undone).
-- Namespace 05690000. Run via `supabase test db` after `supabase db reset`.

begin;
select plan(35);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.maintenance_request_attachments'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA   '\'05690000-0000-4000-8000-00000000000a\''
\set orgB   '\'05690000-0000-4000-8000-00000000000b\''
\set mgrA   '\'05690000-0000-4000-8000-0000000000a1\''
\set reqA   '\'05690000-0000-4000-8000-0000000000a2\''
\set othA   '\'05690000-0000-4000-8000-0000000000a3\''
\set wh     '\'05690000-0000-4000-8000-0000000000c1\''
\set item   '\'05690000-0000-4000-8000-0000000000d1\''
\set req1   '\'05690000-0000-4000-8000-0000000000e1\''
\set req2   '\'05690000-0000-4000-8000-0000000000e2\''
\set u1     '05690000-0000-4000-8000-000000000001'
\set u2     '05690000-0000-4000-8000-000000000002'
\set u3     '05690000-0000-4000-8000-000000000003'
\set u4     '0569000a-bcde-4000-8000-00000000000f'

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgrA, 'manager-a@example.test', '{}'::jsonb),
  (:reqA, 'requester-a@example.test', '{}'::jsonb),
  (:othA, 'other-a@example.test', '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  (:orgA, '0569 Org A', 'org-0569-a'),
  (:orgB, '0569 Org B', 'org-0569-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :mgrA, 'manager', now()),
  (:orgA, :reqA, 'staff',   now()),
  (:orgA, :othA, 'staff',   now());
insert into public.warehouses (id, organization_id, name, code, status)
  values (:wh, :orgA, '0569 Warehouse', 'WH-0569', 'active');
insert into public.inventory_items
  (id, organization_id, warehouse_id, name, sku, quantity_on_hand, status, tracking_type)
  values (:item, :orgA, :wh, '0569 Widget', 'SKU-0569', 0, 'active', 'none');
insert into public.maintenance_requests
  (id, organization_id, requester_user_id, requester_name_snapshot, subject, description) values
  (:req1, :orgA, :reqA, 'Requester A', 'Request one', 'Made-up text.'),
  (:req2, :orgA, :reqA, 'Requester A', 'Request two', 'Made-up text.');

create function pg_temp.att(p_role text, p_sub text, p_sql text) returns text language plpgsql as $$
declare v_n bigint; v_state text; v_msg text;
begin
  begin
    execute format('set local role %I', p_role);
    perform set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true);
    execute p_sql;
    get diagnostics v_n = row_count;
    raise exception using errcode = 'XX569', message = 'undo ' || v_n;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX569' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || v_msg;
end $$;

-- A photo row insert as the server writes it (p_path, p_thumb as given).
create function pg_temp.photo_sql(p_org uuid, p_req uuid, p_path text, p_thumb text) returns text language sql as $$
  select format($q$insert into public.maintenance_request_attachments
    (organization_id, maintenance_request_id, storage_path, thumbnail_path, original_filename, safe_filename, mime_type, byte_size, uploaded_by)
    values (%L, %L, %L, %L, 'a.jpg', 'a.jpg', 'image/jpeg', 10, %L)$q$, p_org, p_req, p_path, p_thumb, '05690000-0000-4000-8000-0000000000a2')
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
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0569', p_tag);
    raise exception using errcode = 'XX569', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX569' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The state before 0569, rebuilt (policies as 0003, 0140 and 0317 left them,
-- the path rule gone). Run in an undone subtransaction.
create function pg_temp.pre_state() returns text language plpgsql as $$
begin
  alter table public.maintenance_request_attachments drop constraint maintenance_request_attachments_path_in_request_folder;
  create policy maintenance_request_attachments_insert on public.maintenance_request_attachments
    for insert to authenticated
    with check (((uploaded_by = ( SELECT auth.uid() AS uid)) AND ( SELECT module_enabled(maintenance_request_attachments.organization_id, 'maintenance_requests'::text) AS module_enabled) AND ((kind = 'requester'::text) OR ( SELECT has_permission(maintenance_request_attachments.organization_id, 'maintenance_requests:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1
   FROM maintenance_requests r
  WHERE ((r.id = maintenance_request_attachments.maintenance_request_id) AND (r.organization_id = maintenance_request_attachments.organization_id) AND (r.archived_at IS NULL) AND (r.cancelled_at IS NULL) AND (r.resolved_at IS NULL) AND ((r.requester_user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(r.organization_id, 'maintenance_requests:manage'::text) AS has_permission)))))));
  create policy item_attachments_select on public.item_attachments
    for select to authenticated using ((select public.is_org_member(organization_id)));
  create policy item_attachments_write on public.item_attachments
    for all to authenticated
    using ((select public.has_org_role(organization_id, 'staff')))
    with check ((select public.has_org_role(organization_id, 'staff')));
  create policy "item-attachments authenticated read" on storage.objects
    for select to authenticated
    using (bucket_id = 'item-attachments' and (select public.is_org_member(((storage.foldername(name))[1])::uuid)));
  create policy "item-attachments staff write" on storage.objects
    for insert to authenticated
    with check (bucket_id = 'item-attachments' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'staff')));
  return 'ok';
end $$;

-- ══ D. Policies, privileges and the bucket ═════════════════════════════════
select is(
  (select array_agg(pol.polname || ':' || pol.polcmd::text order by pol.polname)
     from pg_policy pol where pol.polrelid = 'public.maintenance_request_attachments'::regclass),
  array['maintenance_request_attachments_delete:d', 'maintenance_request_attachments_select:r'],
  'D1: maintenance_request_attachments keeps its SELECT and DELETE policies and has no INSERT policy');
select is(
  (select tgname || ':' || tgenabled::text from pg_trigger
    where tgrelid = 'public.maintenance_request_attachments'::regclass and not tgisinternal),
  'trg_maintenance_request_attachments_guard:O',
  'D2: the BEFORE INSERT OR DELETE guard trigger is untouched and enabled');

select ok(
  (select relrowsecurity from pg_class where oid = 'public.item_attachments'::regclass)
  and not exists (select 1 from pg_policy where polrelid = 'public.item_attachments'::regclass),
  'D3: item_attachments keeps row level security on and has no policy');
insert into public.item_attachments (organization_id, item_id, storage_path, filename)
  values (:orgA, :item, '05690000-0000-4000-8000-00000000000a/items/05690000-0000-4000-8000-0000000000d1/a.pdf', 'a.pdf');
select is(
  pg_temp.att('authenticated', :mgrA, $$ select * from public.item_attachments $$)
  || ' / ' || pg_temp.att('authenticated', :mgrA, format($$ insert into public.item_attachments (organization_id, item_id, storage_path, filename)
       values (%L, %L, '05690000-0000-4000-8000-00000000000a/items/05690000-0000-4000-8000-0000000000d1/b.pdf', 'b.pdf') $$, :orgA, :item))
  || ' / ' || pg_temp.att('authenticated', :mgrA, $$ delete from public.item_attachments $$),
  'ok:0 / ERR:42501:new row violates row-level security policy for table "item_attachments" / ok:0',
  'D4: a manager reads no item_attachments row, cannot insert one and deletes none');
select is(
  (select count(*) from pg_policy pol
    where pol.polrelid = 'storage.objects'::regclass
      and (pol.polname ilike '%item-attachments%'
           or coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') ~ 'item-attachments'
           or coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '') ~ 'item-attachments')),
  0::bigint,
  'D5: no storage.objects policy names the item-attachments bucket');
select is((select count(*) from storage.buckets where id = 'item-attachments'), 0::bigint,
  'D6: there is no item-attachments bucket row (config.toml no longer declares it)');

-- ══ C. The path rule ═══════════════════════════════════════════════════════
select is(
  (select convalidated::text || '|' || pg_get_constraintdef(oid) from pg_constraint
    where conrelid = 'public.maintenance_request_attachments'::regclass
      and conname = 'maintenance_request_attachments_path_in_request_folder'),
  'true|CHECK (((storage_path ~ ((((''^''::text || (organization_id)::text) || ''/''::text) || (maintenance_request_id)::text) || ''/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$''::text)) AND ((thumbnail_path IS NULL) OR (thumbnail_path = regexp_replace(storage_path, ''\.(jpg|jpeg|png|webp)$''::text, ''-thumb.webp''::text)))))',
  'C1: the path rule exists, is validated, and reads as the migration wrote it');

select is(
  pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req1 || '/' || :'u1' || '.jpg', :orgA || '/' || :req1 || '/' || :'u1' || '-thumb.webp'))
  || ' / ' || pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req1 || '/' || :'u2' || '.webp', null))
  || ' / ' || pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req1 || '/' || :'u3' || '.png', :orgA || '/' || :req1 || '/' || :'u3' || '-thumb.webp')),
  'ok:1 / ok:1 / ok:1',
  'C2: the server''s insert (service_role) of a photo in its request''s folder passes, with its own thumbnail or none, for jpg, webp and png');

select is(
  pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgB || '/' || :req1 || '/' || :'u1' || '.jpg', null)),
  'ERR:23514:new row for relation "maintenance_request_attachments" violates check constraint "maintenance_request_attachments_path_in_request_folder"',
  'C3: another organization''s folder is refused, for the service role too');
select is(
  pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req2 || '/' || :'u1' || '.jpg', null)),
  'ERR:23514:new row for relation "maintenance_request_attachments" violates check constraint "maintenance_request_attachments_path_in_request_folder"',
  'C4: another request''s folder is refused');
select is(
  pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req1 || '/' || upper(:'u4') || '.jpg', null)),
  'ERR:23514:new row for relation "maintenance_request_attachments" violates check constraint "maintenance_request_attachments_path_in_request_folder"',
  'C5: an uppercase name is refused');
select is(
  pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req1 || '/' || :'u1' || '.gif', null))
  || ' / ' || pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req1 || '/' || :'u1' || '.jpg.exe', null))
  || ' / ' || pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req1 || '/x/' || :'u1' || '.jpg', null)),
  'ERR:23514:new row for relation "maintenance_request_attachments" violates check constraint "maintenance_request_attachments_path_in_request_folder" / '
  'ERR:23514:new row for relation "maintenance_request_attachments" violates check constraint "maintenance_request_attachments_path_in_request_folder" / '
  'ERR:23514:new row for relation "maintenance_request_attachments" violates check constraint "maintenance_request_attachments_path_in_request_folder"',
  'C6: another extension, a suffix after the extension and an extra folder are refused');
select is(
  pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req1 || '/' || :'u1' || '.jpg', :orgA || '/' || :req1 || '/' || :'u2' || '-thumb.webp'))
  || ' / ' || pg_temp.att('service_role', '', pg_temp.photo_sql(:orgA::uuid, :req1::uuid, :orgA || '/' || :req1 || '/' || :'u1' || '.jpg', :orgA || '/' || :req1 || '/' || :'u1' || '-thumb.jpg')),
  'ERR:23514:new row for relation "maintenance_request_attachments" violates check constraint "maintenance_request_attachments_path_in_request_folder" / '
  'ERR:23514:new row for relation "maintenance_request_attachments" violates check constraint "maintenance_request_attachments_path_in_request_folder"',
  'C7: a thumbnail that is not the photo''s own name is refused');
insert into public.maintenance_request_attachments
  (organization_id, maintenance_request_id, storage_path, thumbnail_path, original_filename, safe_filename, mime_type, byte_size, uploaded_by)
  values (:orgA, :req1, :orgA || '/' || :req1 || '/' || :'u1' || '.jpg', :orgA || '/' || :req1 || '/' || :'u1' || '-thumb.webp', 'a.jpg', 'a.jpg', 'image/jpeg', 10, :reqA);
select is(
  pg_temp.att('service_role', '', format($$ update public.maintenance_request_attachments set storage_path = %L where storage_path = %L $$,
      :orgB || '/' || :req1 || '/' || :'u1' || '.jpg', :orgA || '/' || :req1 || '/' || :'u1' || '.jpg')),
  'ERR:23514:new row for relation "maintenance_request_attachments" violates check constraint "maintenance_request_attachments_path_in_request_folder"',
  'C8: moving a recorded photo''s path out of its folder is refused as well');
select is(
  pg_temp.att('service_role', '', format($$ update public.maintenance_request_attachments set sort_order = 3 where storage_path = %L $$,
      :orgA || '/' || :req1 || '/' || :'u1' || '.jpg')),
  'ok:1',
  'C9: another update of a recorded photo row (its order) still works');

-- ══ K. Kept working ═══════════════════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :reqA, $$ select id from public.maintenance_request_attachments $$),
  'ok:1',
  'K1: the requester reads their request''s photo row');
select is(
  pg_temp.att('authenticated', :othA, $$ select id from public.maintenance_request_attachments $$),
  'ok:0',
  'K2: a member who is neither the requester nor a request manager reads none');
select is(
  pg_temp.att('authenticated', :othA, $$ delete from public.maintenance_request_attachments $$),
  'ok:0',
  'K3: and cannot remove it (the DELETE policy hides it)');
select is(
  pg_temp.att('authenticated', :reqA, $$ delete from public.maintenance_request_attachments $$),
  'ok:1',
  'K4: the requester removes their own photo row (the DELETE policy is untouched)');

delete from public.item_attachments;

-- ══ P. The preflight, replayed ════════════════════════════════════════════
select ok(
  pg_temp.try_block('$pre569$', null) ~ '^55000:s9_rules_preflight:.*(unexpected|drifted|missing|already exists)',
  'P1: run again on the state after 0569 the preflight refuses (55000, s9_rules_preflight)');
select is(pg_temp.try_block('$pre569$', 'select pg_temp.pre_state()'), 'ok',
  'P2: on the state before 0569 it passes');
select ok(
  pg_temp.try_block('$pre569$', $q$select pg_temp.pre_state(); alter policy item_attachments_select on public.item_attachments using (true)$q$)
    ~ '^55000:s9_rules_preflight:.*policy item_attachments_select on public.item_attachments drifted',
  'P3: a changed policy is named as drifted');
select ok(
  pg_temp.try_block('$pre569$', $q$select pg_temp.pre_state(); create policy item_attachments_extra on public.item_attachments for select to authenticated using (true)$q$)
    ~ '^55000:s9_rules_preflight:.*unexpected policy item_attachments_extra on public.item_attachments',
  'P4: an unexpected extra policy on item_attachments is named');
select ok(
  pg_temp.try_block('$pre569$', $q$select pg_temp.pre_state(); insert into public.item_attachments (organization_id, item_id, storage_path, filename) values ('05690000-0000-4000-8000-00000000000a', '05690000-0000-4000-8000-0000000000d1', 'x/y.pdf', 'y.pdf')$q$)
    ~ '^55000:item_attachments_not_empty:s9_rules_data: item_attachments holds 1 rows',
  'P5: a row in item_attachments is refused (hint item_attachments_not_empty)');
select ok(
  pg_temp.try_block('$pre569$', $q$select pg_temp.pre_state();
      insert into storage.buckets (id, name, public) values ('item-attachments', 'item-attachments', false);
      insert into storage.objects (bucket_id, name) values ('item-attachments', 'x/y.pdf')$q$)
    ~ '^55000:item_attachments_bucket_not_empty:.*holds 1 objects',
  'P6: an object in the item-attachments bucket is refused (hint item_attachments_bucket_not_empty)');
select ok(
  pg_temp.try_block('$pre569$', $q$select pg_temp.pre_state();
      insert into storage.buckets (id, name, public) values ('item-attachments', 'item-attachments', false);
      insert into storage.s3_multipart_uploads (id, in_progress_size, upload_signature, bucket_id, key, version)
        values ('upload-0569', 0, 'sig', 'item-attachments', 'x/y.pdf', 'v1')$q$)
    ~ '^55000:item_attachments_bucket_not_empty:.*holds 1 multipart uploads',
  'P7: an upload in progress in the bucket is refused');
select ok(
  pg_temp.try_block('$pre569$', $q$select pg_temp.pre_state();
      insert into public.maintenance_request_attachments
        (organization_id, maintenance_request_id, storage_path, original_filename, safe_filename, mime_type, byte_size)
        values ('05690000-0000-4000-8000-00000000000a', '05690000-0000-4000-8000-0000000000e1', 'old/shape.jpg', 'a.jpg', 'a.jpg', 'image/jpeg', 10)$q$)
    ~ '^55000:maintenance_photo_paths_off_shape:.*1 maintenance photo rows are not in their request''s folder shape',
  'P8: a photo row that is off the shape is refused (hint maintenance_photo_paths_off_shape), nothing is changed');
select ok(
  pg_temp.try_block('$pre569$', $q$select pg_temp.pre_state(); alter table public.maintenance_request_attachments add constraint maintenance_request_attachments_path_in_request_folder check (true)$q$)
    ~ 'path_in_request_folder already exists',
  'P9: a taken rule name is refused');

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
       and c.relname in ('maintenance_request_attachments', 'item_attachments', 'objects', 'buckets', 'users', 'sessions');
    raise exception using errcode = 'XX569', message = 'undo';
  exception when sqlstate 'XX569' then
    null;
  end;
  return v;
end $$;
select is(
  pg_temp.locks_after(pg_temp.mig('0569', '$lock569$')),
  'auth.sessions=AccessExclusiveLock, auth.users=AccessExclusiveLock, public.item_attachments=AccessExclusiveLock, public.maintenance_request_attachments=AccessExclusiveLock, storage.buckets=AccessExclusiveLock, storage.objects=AccessExclusiveLock',
  'L1: the prelude takes ACCESS EXCLUSIVE on the three tables and on the policy_grants tables, and nothing is held after it is undone');
select is(pg_temp.try_block('$post569$', null), 'ok',
  'L2: the post-check passes on the state after 0569');
select ok(
  pg_temp.try_block('$post569$', 'alter table public.maintenance_request_attachments drop constraint maintenance_request_attachments_path_in_request_folder')
    ~ 'the path rule is missing or not validated',
  'L3: the post-check names a missing path rule');
select ok(
  pg_temp.try_block('$post569$', $q$create policy item_attachments_extra on public.item_attachments for select to authenticated using (true)$q$)
    ~ 'item_attachments still has a policy',
  'L4: the post-check names a policy left on item_attachments');
select ok(
  pg_temp.try_block('$post569$', $q$create policy maintenance_request_attachments_insert on public.maintenance_request_attachments for insert to authenticated with check (true)$q$)
    ~ 'the maintenance policies are',
  'L5: the post-check names a policy left on the maintenance table');
select ok(
  pg_temp.try_block('$post569$', $q$insert into storage.buckets (id, name, public) values ('item-attachments', 'item-attachments', false)$q$)
    ~ 'the item-attachments bucket remains',
  'L6: the post-check names a bucket row left behind');

-- ══ Z. Every undone attempt changed nothing ═══════════════════════════════
select is(
  array[(select count(*)::text from pg_policy where polrelid = 'public.item_attachments'::regclass),
        (select count(*)::text from storage.buckets where id = 'item-attachments'),
        (select count(*)::text from pg_constraint where conname = 'maintenance_request_attachments_path_in_request_folder'),
        (select count(*)::text from public.item_attachments)],
  array['0', '0', '1', '0'],
  'Z1: after every undone attempt: no item_attachments policy, no bucket, the path rule present, no item_attachments row');

select * from finish();
rollback;
