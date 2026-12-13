-- 0569_unused_attachment_rules_and_photo_path_check.sql
--
-- Rules for the attachment tables (small fixes slice 4, docket S9, part two;
-- the privileges are in 0564). Two attachment surfaces lose the rules that
-- nothing in the apps uses, and the maintenance photo row learns the path
-- shape the web code already writes. Nothing a person does in the web app or
-- on the phone changes. No stored row is changed; the one storage row deleted
-- is an empty, unused bucket, and the file refuses to run if it holds
-- anything.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $pre569$): refuse (55000, nothing applied) unless every
--    object this file drops is exactly what it was written against (md5 of
--    command, roles and deparsed expressions of the seven policies, and the
--    maintenance table's SELECT and DELETE policies), the path rule's name is
--    free, and the data it assumes is there: item_attachments holds no row,
--    the item-attachments bucket (when it exists) holds no object and no
--    multipart upload, and every maintenance_request_attachments row has the
--    path shape below. Hints: s9_rules_preflight, item_attachments_not_empty,
--    item_attachments_bucket_not_empty, maintenance_photo_paths_off_shape. A
--    second run stops here (the policies are gone).
-- 1. Lock prelude (see LOCKS).
-- 2. maintenance_request_attachments_insert is dropped: the table is written
--    only by the service-role finalize step, and INSERT is revoked from anon
--    and authenticated in 0564. The SELECT and DELETE policies and the
--    BEFORE INSERT OR DELETE guard trigger are not touched.
-- 3. item_attachments_select and item_attachments_write are dropped. The
--    table keeps row level security on with no policy, so no API role reads
--    or writes it. Nothing in apps/, packages/, scripts/ or the database
--    functions names the table.
-- 4. The item-attachments bucket row is deleted (counted again under the
--    prelude's lock on storage.objects; never deletes an object).
-- 5. maintenance_request_attachments_path_in_request_folder (CHECK): the
--    stored photo path is {organization_id}/{maintenance_request_id}/{uuid}.
--    {jpg|jpeg|png|webp} of the row's own organization and request, and the
--    thumbnail path is null or the photo's own {uuid}-thumb.webp. This is the
--    shape the web code writes and reads
--    (apps/web/src/lib/maintenance-photo-paths.ts, validateFinalizePath in
--    maintenance-attachments.ts); the table's earlier path checks (0323,
--    0324) bound characters and length only.
-- 6. Post-check (block $post569$): the item_attachments policies are gone and
--    its row level security is on, the maintenance table's policies are its
--    SELECT and DELETE ones, the path rule exists and is validated, and no
--    item-attachments bucket row remains.
-- 7. The two item-attachments policies on storage.objects are dropped, as
--    the file's last statements (storage policy order guard, since 0375);
--    neither has IF EXISTS, so a missing one stops the file.
--
-- ── WHY NOTHING THE APPS DO CHANGES (callers read 2026-12-12 on 0559) ─────
-- maintenance_request_attachments_insert: a direct insert as authenticated is
-- the only thing it allowed; every insert in apps/web, apps/mobile, packages
-- and scripts is MaintenanceAttachmentsService.finalize with the service-role
-- client (a role that skips row level security), after its own checks: the
-- caller's module, the kind, the request open and the caller its requester or
-- a manager, the byte check and the path shape. The phone calls the web API
-- (apps/mobile/src/lib/maintenance-api.ts). The default role that could use
-- the policy directly was authenticated (anon has no policy).
-- item_attachments and the item-attachments bucket: no file in apps/,
-- packages/ or scripts/ names either, no database function reads or writes
-- the table, the table holds no row and the bucket no object (0325 recorded
-- it as orphaned; the preflight and the recount under lock re-prove it at
-- push). The default roles that could use the policies directly were
-- authenticated (both policies) and anon (none).
-- The path rule: the one writer builds the path as {organization}/{request}/
-- {uuid}.{ext} and the thumbnail as {uuid}-thumb.webp beside it; the mint
-- (createUploadUrl) and finalize (validateFinalizePath, deriveThumbPath) agree
-- with the CHECK to the character, and the readers refuse any other shape
-- already. A row the rule would refuse is a row the readers already skip; the
-- preflight refuses the whole file if one exists, so no row is ever changed.
-- The roles the rule binds are every role that writes the table, the service
-- role included (a CHECK binds the owner and the service role too).
--
-- ── GRANTS (decided for every object this file touches) ───────────────────
-- None change. public.item_attachments and public.maintenance_request_
-- attachments keep the table privileges 0564 leaves them; storage.buckets and
-- storage.objects are Supabase's and keep theirs. No function is created.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- Every policy statement takes ACCESS EXCLUSIVE on its table and, through
-- supautils, on every table supautils.policy_grants lists for this role
-- (auth, realtime and storage tables, storage.buckets and storage.objects
-- among them); ADD CONSTRAINT takes ACCESS EXCLUSIVE on the maintenance table
-- and scans it once. The bucket delete takes ROW EXCLUSIVE on storage.buckets
-- and its foreign-key check reads storage.objects and the upload tables.
-- The prelude (1) takes all of those at once, NOWAIT, retrying up to 40
-- times with a 50 to 150 ms pause that holds nothing (the 0514 pattern), and
-- after it no statement takes a new table lock: the file never waits while
-- holding one. Sign-ins, token refreshes, storage requests and photo-row
-- writes wait for the milliseconds the locks are held. lock_timeout 900 ms
-- (below deadlock_timeout) bounds anything unforeseen: 55P03 and nothing
-- applied, run it again. Push off-peak. Measured by
-- scripts/db-concurrency/0569_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 with a hint above (nothing applied) or 55P03 (busy after 40
-- attempts). Never 40001 or 40P01 (PostgREST retries those forever, 0367).
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier B: one empty bucket row is deleted (only if the recount under lock
-- finds no object and no upload) and a CHECK is added that the preflight has
-- proved every existing row meets. No other row is read for change or written.
-- Revert: sec-1212/s9/0569_revert.sql (outside the repository; it re-creates
-- the bucket row only when asked, see its header).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- Independent of 0564. supabase/config.toml no longer declares the
-- item-attachments bucket, so local and CI stacks stop re-creating it.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre569$
declare
  v_n bigint := 0;
begin
  -- The multipart uploads in the item-attachments bucket, counted here and
  -- read by the block below (same tag): a block that reads a system catalog
  -- does not run dynamic SQL (the migration tripwire's rule 8). A stack
  -- without the upload table has none.
  -- In a block that is always undone, so the read lock on the upload table
  -- is let go before the prelude below waits for any lock.
  begin
    if to_regclass('storage.s3_multipart_uploads') is not null then
      execute 'select count(*) from storage.s3_multipart_uploads where bucket_id = $1'
        into v_n using 'item-attachments';
    end if;
    raise exception using errcode = 'XX569', message = 'undo';
  exception when sqlstate 'XX569' then
    null;
  end;
  perform set_config('stockpilot.s9_uploads', v_n::text, true);
end
$pre569$;

do $pre569$
declare
  v_bad  text := '';
  v_data text := '';
  v_hint text := '';
  v_n    bigint;
  r      record;
begin
  -- Policies, deparsed in a block that is always undone (deparsing a policy
  -- that reads another table takes ACCESS SHARE on it until the transaction
  -- ends), with search_path pinned inside it so the text does not depend on
  -- the session's. Variables keep their values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select coalesce(v.tbl, g.tbl) as tbl, coalesce(v.pol, g.pol) as pol, v.want, g.got
        from (values
          ('public.item_attachments', 'item_attachments_select', 'e23f20304c80151dea9cb85103a6db0b'),
          ('public.item_attachments', 'item_attachments_write',  '7754050e3e966cc6b4abe64102972878'),
          ('public.maintenance_request_attachments', 'maintenance_request_attachments_delete', '6e383450d002e37135f244d78ded7541'),
          ('public.maintenance_request_attachments', 'maintenance_request_attachments_insert', 'a916a3f7c10dc0492498410ffe1e8e73'),
          ('public.maintenance_request_attachments', 'maintenance_request_attachments_select', '134aff974013e863cd0f54480724d3e3'),
          ('storage.objects', 'item-attachments authenticated read', '51c1865f428bc9d5945971a794b21ca8'),
          ('storage.objects', 'item-attachments staff write',        '41986b84c66a582dd7b2827093223a93')
        ) v(tbl, pol, want)
        full join (
          select n.nspname || '.' || c.relname as tbl, pol.polname as pol,
                 md5(pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                     || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                           from unnest(pol.polroles) x)
                     || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '')
                     || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')) as got
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
            join pg_namespace n on n.oid = c.relnamespace
           where c.oid in ('public.item_attachments'::regclass,
                           'public.maintenance_request_attachments'::regclass)
              or (c.oid = 'storage.objects'::regclass and pol.polname like 'item-attachments%')
        ) g on g.tbl = v.tbl and g.pol = v.pol
    loop
      if r.want is null then
        v_bad := v_bad || format(' unexpected policy %s on %s;', r.pol, r.tbl);
      elsif r.got is distinct from r.want then
        v_bad := v_bad || format(' policy %s on %s drifted (%s);', r.pol, r.tbl, coalesce(r.got, 'missing'));
      end if;
    end loop;

    -- The data this file assumes.
    select count(*) into v_n from public.item_attachments;
    if v_n <> 0 then
      v_data := v_data || format(' item_attachments holds %s rows;', v_n);
      v_hint := 'item_attachments_not_empty';
    end if;
    select count(*) into v_n from storage.objects where bucket_id = 'item-attachments';
    if v_n <> 0 then
      v_data := v_data || format(' the item-attachments bucket holds %s objects;', v_n);
      v_hint := 'item_attachments_bucket_not_empty';
    end if;
    v_n := coalesce(nullif(current_setting('stockpilot.s9_uploads', true), ''), '0')::bigint;
    if v_n <> 0 then
      v_data := v_data || format(' the item-attachments bucket holds %s multipart uploads;', v_n);
      v_hint := 'item_attachments_bucket_not_empty';
    end if;
    select count(*) into v_n
      from public.maintenance_request_attachments m
     where not (m.storage_path ~ ('^' || m.organization_id::text || '/' || m.maintenance_request_id::text
                                  || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$')
                and (m.thumbnail_path is null
                     or m.thumbnail_path = regexp_replace(m.storage_path, '\.(jpg|jpeg|png|webp)$', '-thumb.webp')));
    if v_n <> 0 then
      v_data := v_data || format(' %s maintenance photo rows are not in their request''s folder shape;', v_n);
      v_hint := 'maintenance_photo_paths_off_shape';
    end if;
    raise exception using errcode = 'XX569', message = 'undo';
  exception when sqlstate 'XX569' then
    null;
  end;

  if exists (select 1 from pg_constraint
              where conrelid = 'public.maintenance_request_attachments'::regclass
                and conname = 'maintenance_request_attachments_path_in_request_folder') then
    v_bad := v_bad || ' maintenance_request_attachments_path_in_request_folder already exists;';
  end if;

  if v_bad <> '' then
    raise exception 's9_rules_preflight:%', v_bad
      using errcode = '55000', hint = 's9_rules_preflight';
  end if;
  if v_data <> '' then
    raise exception 's9_rules_data:%', v_data
      using errcode = '55000', hint = v_hint;
  end if;
end
$pre569$;

-- ═══ 1. Lock prelude (see LOCKS) ════════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * maintenance_request_attachments, item_attachments and storage.objects:
--     ACCESS EXCLUSIVE (their rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement). storage.buckets is one of
--     them, which covers the bucket delete.
do $lock569$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.maintenance_request_attachments, public.item_attachments, storage.objects
        in access exclusive mode nowait;
      if v_grants is not null then
        for v_name in
          select jsonb_array_elements_text(coalesce(v_grants::jsonb -> current_user::text, '[]'::jsonb))
        loop
          v_rel := to_regclass(v_name);
          if v_rel is not null then
            execute format('lock table only %s in access exclusive mode nowait', v_rel);
          end if;
        end loop;
      end if;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock569$;

-- ═══ 2. maintenance_request_attachments: written only by the server ═════════
drop policy maintenance_request_attachments_insert on public.maintenance_request_attachments;

-- ═══ 3. item_attachments: no reader, no writer ══════════════════════════════
-- (Its two storage policies go in 6, last.)
drop policy item_attachments_select on public.item_attachments;
drop policy item_attachments_write on public.item_attachments;

-- ═══ 4. The empty item-attachments bucket ═══════════════════════════════════
-- Counted again under the prelude's ACCESS EXCLUSIVE on storage.objects, so
-- nothing can be uploaded between the count and the delete; the foreign keys
-- from storage.objects and the upload tables (NO ACTION) would refuse a
-- non-empty bucket as well. Never deletes an object. A stack that does not
-- have the bucket (the CLI creates config buckets after the migrations) has
-- nothing to delete. Storage's protect_delete trigger refuses a direct DELETE
-- unless storage.allow_delete_query is true: on for this one statement only.
do $bucket569$
declare
  v_objects bigint := 0;
  v_uploads bigint := 0;
begin
  if not exists (select 1 from storage.buckets where id = 'item-attachments') then
    return;
  end if;
  select count(*) into v_objects from storage.objects where bucket_id = 'item-attachments';
  if to_regclass('storage.s3_multipart_uploads') is not null then
    execute 'select count(*) from storage.s3_multipart_uploads where bucket_id = $1'
      into v_uploads using 'item-attachments';
  end if;
  if v_objects + v_uploads <> 0 then
    raise exception 's9_rules_data: the item-attachments bucket holds % objects and % multipart uploads',
      v_objects, v_uploads
      using errcode = '55000', hint = 'item_attachments_bucket_not_empty';
  end if;
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.buckets where id = 'item-attachments';
  perform set_config('storage.allow_delete_query', 'false', true);
end
$bucket569$;

-- ═══ 5. A maintenance photo row names its own request's folder ══════════════
alter table public.maintenance_request_attachments
  add constraint maintenance_request_attachments_path_in_request_folder
  check (
    storage_path ~ ('^' || organization_id::text || '/' || maintenance_request_id::text
                    || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$')
    and (thumbnail_path is null
         or thumbnail_path = regexp_replace(storage_path, '\.(jpg|jpeg|png|webp)$', '-thumb.webp'))
  );

comment on constraint maintenance_request_attachments_path_in_request_folder
  on public.maintenance_request_attachments is
  'The photo path is {organization_id}/{maintenance_request_id}/{uuid}.{jpg|jpeg|png|webp} of the row''s own organization and request, and the thumbnail path is null or that photo''s {uuid}-thumb.webp (0569). The shape the web code writes and reads (lib/maintenance-photo-paths.ts).';

-- ═══ 6. Post-check ══════════════════════════════════════════════════════════
-- Before the storage policy statements: nothing but policy statements may
-- follow those (storage policy order guard). The two drops below have no IF
-- EXISTS, so a missing policy stops the file.
do $post569$
declare
  v_bad text := '';
  v_n   bigint;
  v_val boolean;
  v_pols text;
begin
  select count(*) into v_n from pg_policy
   where polrelid = 'public.item_attachments'::regclass;
  if v_n <> 0 then
    v_bad := v_bad || ' item_attachments still has a policy;';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.item_attachments'::regclass) then
    v_bad := v_bad || ' item_attachments lost row level security;';
  end if;
  select count(*) into v_n from storage.buckets where id = 'item-attachments';
  if v_n <> 0 then
    v_bad := v_bad || ' the item-attachments bucket remains;';
  end if;
  select string_agg(polname || ':' || polcmd::text, ',' order by polname) into v_pols
    from pg_policy where polrelid = 'public.maintenance_request_attachments'::regclass;
  if coalesce(v_pols, '') <> 'maintenance_request_attachments_delete:d,maintenance_request_attachments_select:r' then
    v_bad := v_bad || format(' the maintenance policies are %s;', coalesce(v_pols, 'none'));
  end if;
  select convalidated into v_val from pg_constraint
   where conrelid = 'public.maintenance_request_attachments'::regclass
     and conname = 'maintenance_request_attachments_path_in_request_folder';
  if v_val is distinct from true then
    v_bad := v_bad || ' the path rule is missing or not validated;';
  end if;

  if v_bad <> '' then
    raise exception 's9_rules_postcheck:%', v_bad
      using errcode = '55000', hint = 's9_rules_postcheck';
  end if;
end
$post569$;


-- ═══ 7. The item-attachments storage policies, last ═════════════════════════
-- storage.objects policy statements come last in a migration, followed only
-- by more of them, bucket rows, their comments and the reset
-- (apps/web/src/server/services/storage-policy-order.guard.test.ts, since
-- 0375). The prelude already holds every lock, so the order changes no lock
-- and no wait.
drop policy "item-attachments authenticated read" on storage.objects;
drop policy "item-attachments staff write" on storage.objects;

reset lock_timeout;
