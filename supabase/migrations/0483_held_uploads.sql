-- 0483_held_uploads.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- Held files (security tools part 6, stage 6b), the database half. Until now a
-- STORED upload that the app's own file checks refuse (the stored-object
-- finalizes of server/security/upload-checks.ts) is deleted. From the web half
-- that follows this migration on, it is held instead: the server moves the
-- object into a private bucket only the server can read, records it here, and
-- the platform console lists it for the platform owner, who can Release it
-- (the server checks it again and puts it back) or Remove it. A held file is
-- removed after 30 days by the retention job. The console never previews or
-- downloads a held file. Nothing reads or writes these objects until the web
-- half ships. This file's number is in its name, its test's name and labels,
-- the advisory lock keys below (4830001, 4830002) and the manifest entry in
-- scripts/security-test.sh.
--
-- WHAT IT ADDS (tier A: three new tables with their keys, checks and indexes,
-- three trigger functions and their triggers on the new tables, seven private
-- helpers, eleven functions for service_role and their grants, and ONE ROW in the
-- existing table storage.buckets: the private bucket 'held-uploads'. No
-- existing table, column, function, policy, trigger or grant changes, and no
-- existing row changes. Two existing tables gain the internal triggers of the
-- foreign keys that point at them, as 0481 and 0482 did: public.organizations
-- (deleting an organization empties the organization of its held files and of
-- their put-back place, and deletes its refusal counts) and public.user_profiles
-- (deleting an account empties the person columns that name it).)
--   1. The bucket 'held-uploads': private (public false), objects of at most
--      25 MiB (the largest object held), declared type application/octet-stream
--      only (so a held object is never stored as a type a browser renders), and
--      NO storage policy: anon and authenticated reach none of its objects; the
--      server (service_role, which bypasses row security) is the only reader
--      and writer. The preflight refuses to run when a storage policy that
--      exists is not limited to one named bucket, so no existing policy can
--      reach this one.
--   2. public.held_uploads: one row per held object. The organization; the
--      upload path (surface: one of the twelve stored surfaces of 6a's
--      UploadSurface); the kind of file found from its bytes; its size; the
--      verdict (6a's reason codes); who uploaded it; when it was held; an
--      object reference (object_ref: SHA-256 of "<bucket>/<key>", computed by
--      the server: the same object is held once, and the reference cannot be
--      read back as a name); the original bucket; the original key ONLY in a
--      strict form that cannot carry a file name or typed text (SURFACES
--      below), else none and the file can only be removed; the state (held,
--      released, removed,
--      expired); who closed it (released or removed) and when, and why it
--      expired; and a claim (CLAIMS below). The held object's key in the
--      bucket is the row's id as text: the server makes it, never the
--      uploader. NEVER a byte of the file and never a file name.
--   3. public.held_upload_events: the history, APPEND ONLY. One row for every
--      hold, release, removal and expiry, and for every release or removal a
--      person started and gave up (abandoned, with why): who (a person's id,
--      or none for the server's own steps), when, what. A guard trigger
--      refuses every change and delete but an account deletion's SET NULL of
--      the person, and TRUNCATE (the 0481 and 0482 form), whoever writes while
--      the guards are on. It is a guard, not a guarantee: the tables' owner
--      (or a role that may ALTER them) can switch a trigger off.
--   4. public.held_upload_refusals: how many holds were refused, by
--      organization, day (UTC) and reason (uploader_cap, organization_cap,
--      global_cap, too_large, held_other). One row per organization, day and
--      reason, so a flood of refused uploads adds no rows. Kept 90 days.
--   5. The functions, all SECURITY DEFINER, empty search_path, EXECUTE to
--      service_role only (CONTRACT in the notes says who calls which):
--        held_upload_record          the finalize records a hold (a retry of
--                                    the same hold answers its row; another
--                                    file at a held path is refused), or is
--                                    told why not;
--        held_upload_list            the console's list, newest first, a page
--                                    at a time, with an exact cursor;
--        held_upload_counts          the console's summary;
--        held_upload_history         one held file's history;
--        held_upload_claim           a release or removal starts: the row is
--                                    claimed, and the server is told where
--                                    the object is (and, for a release, where
--                                    it goes back to);
--        held_upload_mark_released   the release is done;
--        held_upload_mark_removed    the removal is done;
--        held_upload_abandon         a release or removal is given up (the
--                                    check refused it again, the object is
--                                    missing, storage failed, or cancelled);
--        held_upload_purge_claim     the retention job's first step: due
--                                    rows, claimed, in bounded batches;
--        held_upload_purge_confirm   its second step: the rows whose objects
--                                    the job saw gone become expired;
--        held_upload_unheld          the job's sweep: which of the bucket's
--                                    keys no held row leads to (orphans to
--                                    delete).
--
-- SURFACES (6a's UploadSurface; only the twelve whose refused object is
-- STORED can be held: a cover the server fetched, a PO scan, a cycle-count
-- scan, a size-count scan or training sample, identify-from-photo, an ISBN file
-- and an order signature are refused before anything is stored, and are not
-- surfaces here). The original key is kept only when it matches its surface's
-- strict form: every folder a lowercase uuid (the first the row's own
-- organization) or a fixed word, the name a lowercase uuid (a PO import may
-- also be named by its 64-hex SHA-256) and the extension from a fixed list.
-- The web clients build several of these names themselves, with an extension
-- taken from the file's own name, and the phone uses a 12-character name of
-- its own choosing, so a key outside the strict form can carry what an
-- uploader typed or named: it is never stored, and the row can only be
-- removed. (A client that means to can still choose the hex digits of the
-- uuid-shaped segments, about 48 bytes of hex: never a file name or text.)
-- Three surfaces never keep a key: an avatar and a logo (the person saves the
-- picture again; nothing would name a put-back object, and both buckets are
-- public) and a support screenshot (the ticket was not sent).
--   item_photo          item-images          {org}/items/{uuid}/{uuid}.(png|jpg|jpeg|webp|avif|heic|heif)
--   item_photo_thumb    item-images          {org}/items/{uuid}/{uuid}-thumb.(webp|jpg|png)
--   maintenance_photo   maintenance-photos   {org}/{uuid}/{uuid}.(jpg|jpeg|png|webp)
--   exception_evidence  exception-evidence   {org}/{uuid}/{uuid}.(jpg|jpeg|png|webp)
--   procedure_video     procedure-videos     {org}/{uuid}/{uuid}.(mp4|mov|webm|m4v)
--   procedure_poster    procedure-videos     {org}/{uuid}/{uuid}.poster.jpg
--   po_import_file      po-imports           {org}/po-imports/({uuid}|{sha256}).(pdf|csv|jpg|jpeg|png|webp|heic)
--   po_attachment       po-attachments       {org}/{uuid}/{uuid}.(pdf|png|jpg|jpeg|webp|heic|heif)
--   order_attachment    order-attachments    {org}/{uuid}/{uuid}[.(pdf|png|jpg|jpeg|webp|heic|heif)]
--   avatar              user-avatars         never kept: remove only
--   org_logo            org-logos            never kept: remove only
--   support_screenshot  support-attachments  never kept: remove only
--
-- CAPS (_held_upload_limits(), written there and nowhere else; the size CHECK
-- of held_uploads and the bucket's own limit repeat the 25 MiB, and the test
-- holds the three equal). Counted over the rows in state held, under one
-- advisory lock (4830001), so they are exact:
--   an object of at most 25 MiB (a larger one is not held: too_large);
--   one uploading account: 20 held files and 100 MiB, across all organizations;
--   one organization: 100 held files and 500 MiB;
--   everything: 2,000 held files and 5 GiB.
-- When a cap is reached the record answers held false with the cap's name
-- (uploader_cap, organization_cap, global_cap, too_large), adds one to the
-- day's refusal count, and writes nothing else: the caller deletes the object
-- as 6a does. ONE HOLD PER PATH: object_ref names the path, not the bytes. A
-- second call for a path already held answers that row (already_held) only
-- when it is the same hold (size, kind, verdict, surface, organization and
-- uploader all equal), which adds nothing; any other file there is refused
-- (held_other, counted like a cap) and the caller deletes it as 6a does; the
-- held copy is never overwritten (the web half writes it with upsert false).
-- The too-large check comes before that answer and the caps after it, so no
-- path to "already held" skips either, and the counted bytes stay exact. A
-- held file keeps its place until it is closed (30 days, or a Release or
-- Remove), so uploading bad files in a loop fills at most the caller's 20
-- places, and then every further refusal is deleted as before.
-- WORST CASE for an outsider with one member account: 20 held files and
-- 100 MiB, kept at most 30 days; on a day when nobody closes any, 20 rows here,
-- 20 history rows, and at most five refusal rows for each organization the
-- account uploads in (one per reason and day). Organizations are made only by
-- platform admins, so one account cannot multiply the organization cap. The
-- whole platform holds at most 2,000 files and 5 GiB, whatever happens; past
-- that every refused file is deleted as 6a deletes it.
--
-- CLAIMS. Every step that touches a held object first claims its row (a claim
-- id, the action and when), and closes it only with that claim id after the
-- storage work: release (check again, put back, close, then delete the held
-- copy, so a release that lost its claim has deleted nothing it did not put
-- back), remove (delete the held copy, then close) and the retention job's
-- purge (delete the held copies, then close). A claim lasts 15 minutes; a
-- live claim answers busy to every other claim, and one that has lasted
-- longer can be taken over (the late holder's close answers claim_lost). So
-- a release and a removal never cross, the purge never deletes a file being
-- released, and a crash at any point leaves the row held with its object
-- still tracked: a held object has its row from before it is written (the
-- record comes first) until it is closed. An object left without a held row
-- (a copy that landed after its row closed, or a released file's held copy
-- whose delete failed) is an orphan: the retention job lists the bucket and
-- deletes the keys held_upload_unheld names (the ROLLBACK's refusal relies on
-- that sweep to empty the bucket).
--
-- DELETIONS.
--   An organization deleted: organization_id is a key with ON DELETE SET NULL,
--   and the trigger then also empties the original key (the place to put it
--   back went with the organization). The rows and their history stay, so
--   every held object stays tracked; the retention job takes them at its next
--   run (expired, why organization_deleted) instead of after 30 days. Its
--   refusal counts are deleted with it. A row cannot delete a storage object:
--   the web half's purge removes the objects.
--   An account deleted: uploaded_by, closed_by and the history's person are
--   keys with ON DELETE SET NULL. As with most SET NULL person keys in public
--   (0482's note) and unlike 0393's narrow scope, no deleted_users marker:
--   each column is empty only after its account's deletion (the triggers
--   allow nothing else). A held avatar or support screenshot is the person's
--   own: the retention job takes it at its next run (why account_deleted).
--   A held file of any other surface belongs to the organization and keeps
--   its 30 days.
--
-- WHO CAN READ AND WRITE
--   - RLS is on with NO policy on the three tables, and anon, authenticated and
--     service_role hold no privilege on any of them: the eleven functions are the
--     only way in (service_role bypasses row security, so the missing grant is
--     what keeps it out). No policy is created anywhere, so this file takes
--     none of the locks a CREATE POLICY takes (0418's note).
--   - service_role may EXECUTE the eleven functions and nothing else. The grant
--     is the gate (0477 to 0480): no body names auth.uid, has_org_role,
--     has_permission or is_org_member, so if EXECUTE ever reached
--     authenticated, security_invariants INV-25 would name the function. A
--     second lock that names no gate: each body first reads the role setting
--     (0413's form) and refuses with 42501 (held_uploads_not_allowed) when it
--     is authenticated or anon.
--   - The platform console calls them through the server's admin client
--     behind requirePlatformAdmin, as it calls 0480's alert functions; the
--     acting platform admin's user id is passed in and must be a live
--     account.
--   Explicit for anon, authenticated, service_role and PUBLIC on every object
--   (apps/web/src/test/migration-grants.ts), the same with and without
--   Supabase's default grants.
--
-- ERRORS. Every function answers a fixed word (refused) for an argument or a
-- state it will not take; none raises for one. Raised: 42501
-- held_uploads_not_allowed (the second lock); 55P03 (a lock wait past the
-- function's own 2 s; the hold waits so for the organization's and the
-- account's rows, which it locks KEY SHARE before its cap lock, so neither
-- can be deleted under it and no 23503 follows); 55000
-- held_upload_changed_wrongly, held_upload_kept,
-- held_upload_event_append_only, held_upload_truncate_refused (the triggers:
-- only a direct write by the tables' owner reaches them); 23514 (a CHECK: the
-- same). No function raises 40001 or 40P01 (PostgREST retries those forever;
-- 0367).
--
-- LOCKS: see the prelude below. ROLLBACK: the block at the end of the file;
-- it refuses while any file is held or any object is in the bucket.
-- ─────────────────────────────────────────────────────────────────────────────

-- The foreign keys take SHARE ROW EXCLUSIVE on public.organizations and on
-- public.user_profiles, held to commit, and the bucket's row takes ROW
-- EXCLUSIVE on storage.buckets. The prelude takes the three at once, NOWAIT,
-- in a bounded retry (0400's pattern, as 0482), so the file never waits for
-- one while it holds another: a busy table fails the attempt at once, the
-- subtransaction gives back what it took, and the next attempt starts 50 to
-- 150 ms later holding nothing; after 40 busy attempts the file raises 55P03
-- and applies nothing. Every write of an organization or a profile (sign-up,
-- profile edits, workspace switching, an account disabled or deleted) waits
-- while the file holds them, until the commit (milliseconds). Reads of both
-- tables do not wait, and nothing the storage API does takes a lock that ROW
-- EXCLUSIVE stops (creating, emptying or deleting a bucket waits; uploads and
-- reads do not). No policy is created, so supautils takes nothing on the
-- auth, storage and realtime tables; the function bodies are plpgsql or SQL
-- that Postgres does not run when it creates them (the CHECK helpers read no
-- table). The preflight reads the catalogs and storage.buckets (ACCESS SHARE).
-- lock_timeout 900ms bounds anything unforeseen in this file. It is a session
-- setting (the CLI batch is not a transaction block, so SET LOCAL would not
-- hold), and the file's last statement resets it, so it does not carry into
-- a later file of the same push.
set lock_timeout = '900ms';

-- ── Preflight ────────────────────────────────────────────────────────────────
-- Reads the catalogs and storage.buckets only. Refuses to run (55000, hint
-- held_uploads_preflight, nothing applied) when a name this file creates is
-- taken (the file already ran, or was half applied by hand): a relation or
-- type named held_upload*, a function named held_upload* or _held_upload*,
-- the bucket 'held-uploads'; when another function names an advisory lock key
-- of this file; when a storage policy names the bucket, or a permissive
-- storage.objects policy is not limited to one named bucket (its USING and
-- WITH CHECK each "(bucket_id = '<one bucket>')" alone or as the first term
-- of an AND), or storage.buckets has any policy, or row security is off on
-- either; or when a column the functions read is missing.
do $held_uploads_preflight$
declare
  v_bad text := '';
  r record;
  c_scoped constant text := '^\(bucket_id = ''[a-z0-9_-]+''::text\)$|^\(\(bucket_id = ''[a-z0-9_-]+''::text\) AND ';
begin
  if exists (select 1 from pg_catalog.pg_class c
              where c.relnamespace = 'public'::regnamespace and c.relname like 'held\_upload%')
     or exists (select 1 from pg_catalog.pg_type t
                 where t.typnamespace = 'public'::regnamespace
                   and (t.typname like 'held\_upload%' or t.typname like '\_held\_upload%')) then
    v_bad := v_bad || ' a table, index or type name this file creates is taken (or this file already ran);';
  end if;

  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and (p.proname like 'held\_upload%' or p.proname like '\_held\_upload%')) then
    v_bad := v_bad || ' a function name this file creates is taken (or this file already ran);';
  end if;

  if exists (select 1 from pg_catalog.pg_proc p where p.prosrc like '%4830001%') then
    v_bad := v_bad || ' another function already names the advisory lock key 4830001;';
  end if;
  if exists (select 1 from pg_catalog.pg_proc p where p.prosrc like '%4830002%') then
    v_bad := v_bad || ' another function already names the advisory lock key 4830002;';
  end if;

  if pg_catalog.to_regclass('storage.buckets') is null or pg_catalog.to_regclass('storage.objects') is null then
    v_bad := v_bad || ' storage.buckets or storage.objects is missing;';
  else
    if exists (select 1 from storage.buckets b where b.id = 'held-uploads' or b.name = 'held-uploads') then
      v_bad := v_bad || ' the bucket held-uploads already exists;';
    end if;
    if exists (select 1 from pg_catalog.pg_class c
                where c.oid in ('storage.buckets'::regclass, 'storage.objects'::regclass) and not c.relrowsecurity) then
      v_bad := v_bad || ' row security is off on storage.buckets or storage.objects;';
    end if;
    for r in
      select p.tablename, p.policyname, p.permissive, p.cmd, p.qual, p.with_check
        from pg_catalog.pg_policies p
       where p.schemaname = 'storage' and p.tablename in ('buckets', 'objects')
       order by p.tablename, p.policyname
    loop
      if r.tablename = 'buckets' then
        v_bad := v_bad || pg_catalog.format(' storage.buckets has the policy %I (none is expected);', r.policyname);
      elsif pg_catalog.strpos(coalesce(r.qual, '') || coalesce(r.with_check, ''), 'held-uploads') > 0 then
        v_bad := v_bad || pg_catalog.format(' the storage.objects policy %I names held-uploads;', r.policyname);
      elsif r.permissive = 'PERMISSIVE'
            and (coalesce(r.qual, r.with_check) is null
                 or (r.cmd = 'INSERT' and r.with_check is null)
                 or (r.qual is not null and r.qual !~ c_scoped)
                 or (r.with_check is not null and r.with_check !~ c_scoped)) then
        v_bad := v_bad || pg_catalog.format(' the storage.objects policy %I is not limited to one named bucket;', r.policyname);
      end if;
    end loop;
    if not pg_catalog.has_table_privilege('storage.buckets', 'insert') then
      v_bad := v_bad || ' this role may not insert into storage.buckets;';
    end if;
  end if;

  -- The columns the functions read and write elsewhere.
  for r in
    select v.tbl, v.col
      from (values
        ('public.organizations', 'id'), ('public.organizations', 'name'),
        ('public.user_profiles', 'id'), ('public.user_profiles', 'deleted_at'),
        ('storage.buckets', 'id'), ('storage.buckets', 'name'), ('storage.buckets', 'public'),
        ('storage.buckets', 'allowed_mime_types'), ('storage.buckets', 'file_size_limit'),
        ('storage.objects', 'bucket_id'), ('storage.objects', 'name')
      ) v(tbl, col)
     where not exists (select 1 from pg_catalog.pg_attribute a
                        where a.attrelid = pg_catalog.to_regclass(v.tbl) and a.attname = v.col
                          and a.attnum > 0 and not a.attisdropped)
  loop
    v_bad := v_bad || pg_catalog.format(' %s.%s missing;', r.tbl, r.col);
  end loop;

  if v_bad <> '' then
    raise exception 'held_uploads_preflight:%', v_bad
      using errcode = '55000', hint = 'held_uploads_preflight';
  end if;
end
$held_uploads_preflight$;

-- ── The lock prelude (see LOCKS above) ───────────────────────────────────────
-- Inside DO because the CLI batch is not a transaction block (a top-level LOCK
-- TABLE refuses there, as 0373 found); the locks last until the batch commits.
do $held_uploads_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organizations, public.user_profiles in share row exclusive mode nowait;
      lock table only storage.buckets in row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_catalog.pg_sleep(0.05 + pg_catalog.random() * 0.1);
  end loop;
end
$held_uploads_lock$;

-- ── The limits, the surfaces and the history's words (private) ───────────────
-- THE LIMITS. Written here and nowhere else (the size CHECK below and the
-- bucket's file_size_limit repeat max_object_bytes; the test holds them
-- equal). To change one, a later migration replaces this function.
create function public._held_upload_limits()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{
    "max_object_bytes": 26214400,
    "uploader_rows": 20,
    "uploader_bytes": 104857600,
    "organization_rows": 100,
    "organization_bytes": 524288000,
    "global_rows": 2000,
    "global_bytes": 5368709120,
    "keep_days": 30,
    "claim_minutes": 15,
    "refusal_days": 90
  }'::jsonb
$$;

-- The bucket of each stored surface, or null for anything else. NEVER CHANGE
-- IN PLACE once a row is stored: the CHECK runs again at every update.
create function public._held_upload_bucket_of(p_surface text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_surface
           when 'item_photo'         then 'item-images'
           when 'item_photo_thumb'   then 'item-images'
           when 'avatar'             then 'user-avatars'
           when 'org_logo'           then 'org-logos'
           when 'support_screenshot' then 'support-attachments'
           when 'maintenance_photo'  then 'maintenance-photos'
           when 'exception_evidence' then 'exception-evidence'
           when 'procedure_video'    then 'procedure-videos'
           when 'procedure_poster'   then 'procedure-videos'
           when 'po_import_file'     then 'po-imports'
           when 'po_attachment'      then 'po-attachments'
           when 'order_attachment'   then 'order-attachments'
         end
$$;

-- Is this the strict form of an original key of the surface (SURFACES in the
-- header): lowercase uuids and fixed words, an extension from a fixed list,
-- never a file name or text an uploader typed (a client can still choose the
-- hex digits of its uuid-shaped segments). False for anything else, and
-- always for avatar, org_logo and support_screenshot. The caller also holds
-- the first folder to the row's organization. NEVER CHANGE IN PLACE once a row
-- is stored: the CHECK runs again at every update.
create function public._held_upload_key_ok(p_surface text, p_key text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  u constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
begin
  if p_surface is null or p_key is null or pg_catalog.length(p_key) > 200 then
    return false;
  end if;
  return coalesce(case p_surface
    when 'item_photo'         then p_key ~ ('^' || u || '/items/' || u || '/' || u || '\.(png|jpg|jpeg|webp|avif|heic|heif)$')
    when 'item_photo_thumb'   then p_key ~ ('^' || u || '/items/' || u || '/' || u || '-thumb\.(webp|jpg|png)$')
    when 'maintenance_photo'  then p_key ~ ('^' || u || '/' || u || '/' || u || '\.(jpg|jpeg|png|webp)$')
    when 'exception_evidence' then p_key ~ ('^' || u || '/' || u || '/' || u || '\.(jpg|jpeg|png|webp)$')
    when 'procedure_video'    then p_key ~ ('^' || u || '/' || u || '/' || u || '\.(mp4|mov|webm|m4v)$')
    when 'procedure_poster'   then p_key ~ ('^' || u || '/' || u || '/' || u || '\.poster\.jpg$')
    when 'po_import_file'     then p_key ~ ('^' || u || '/po-imports/(' || u || '|[0-9a-f]{64})\.(pdf|csv|jpg|jpeg|png|webp|heic)$')
    when 'po_attachment'      then p_key ~ ('^' || u || '/' || u || '/' || u || '\.(pdf|png|jpg|jpeg|webp|heic|heif)$')
    when 'order_attachment'   then p_key ~ ('^' || u || '/' || u || '/' || u || '(\.(pdf|png|jpg|jpeg|webp|heic|heif))?$')
  end, false);
end;
$$;

-- Why the retention job should take a held file now, or null: the
-- organization was deleted; the uploader's account was deleted and the file
-- was their own (an avatar or a support screenshot); it was held 30 days ago
-- or more. Used by the purge, the list and the summary alike.
create function public._held_upload_purge_why(p_held_at timestamptz, p_organization_id uuid, p_uploaded_by uuid,
                                              p_surface text, p_now timestamptz)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
           when p_organization_id is null then 'organization_deleted'
           when p_uploaded_by is null and p_surface in ('avatar', 'support_screenshot') then 'account_deleted'
           when p_held_at <= p_now - pg_catalog.make_interval(days => (public._held_upload_limits() ->> 'keep_days')::integer)
             then 'retention'
         end
$$;

-- What a history row's detail holds, by its event: exactly these keys, and
-- nothing else. NEVER CHANGE IN PLACE once a row is stored.
--   held, released, removed  {}
--   expired                  {why: retention | organization_deleted | account_deleted}
--   abandoned                {action: release | remove,
--                             why: check_refused (a release only) | object_missing | storage_error | cancelled}
create function public._held_upload_event_detail_ok(p_event text, p_detail jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(case
    when p_detail is null or pg_catalog.jsonb_typeof(p_detail) <> 'object' then false
    when p_event in ('held', 'released', 'removed') then p_detail = '{}'::jsonb
    when p_event = 'expired' then
      (p_detail - 'why') = '{}'::jsonb
      and pg_catalog.jsonb_typeof(p_detail -> 'why') = 'string'
      and (p_detail ->> 'why') in ('retention', 'organization_deleted', 'account_deleted')
    when p_event = 'abandoned' then
      (p_detail - array['action', 'why']) = '{}'::jsonb
      and pg_catalog.jsonb_typeof(p_detail -> 'action') = 'string'
      and pg_catalog.jsonb_typeof(p_detail -> 'why') = 'string'
      and (p_detail ->> 'action') in ('release', 'remove')
      and ((p_detail ->> 'why') in ('object_missing', 'storage_error', 'cancelled')
           or ((p_detail ->> 'why') = 'check_refused' and (p_detail ->> 'action') = 'release'))
    else false
  end, false)
$$;

revoke all on function public._held_upload_limits() from public, anon, authenticated, service_role;
revoke all on function public._held_upload_bucket_of(text) from public, anon, authenticated, service_role;
revoke all on function public._held_upload_key_ok(text, text) from public, anon, authenticated, service_role;
revoke all on function public._held_upload_purge_why(timestamptz, uuid, uuid, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public._held_upload_event_detail_ok(text, jsonb) from public, anon, authenticated, service_role;

comment on function public._held_upload_limits() is
  'Private (0483). The held files'' limits, written here and nowhere else: max_object_bytes 26214400 (25 MiB; larger objects are not held), uploader_rows 20 and uploader_bytes 104857600 (100 MiB) for one uploading account, organization_rows 100 and organization_bytes 524288000 (500 MiB), global_rows 2000 and global_bytes 5368709120 (5 GiB), all counted over rows in state held; keep_days 30 (then the retention job takes a held file); claim_minutes 15 (a claim''s lease); refusal_days 90 (refusal counts kept). No API role may execute it.';
comment on function public._held_upload_bucket_of(text) is
  'Private (0483). The storage bucket of each of the twelve stored upload surfaces, or null. Used by the CHECK of held_uploads; never change it in place. No API role may execute it.';
comment on function public._held_upload_key_ok(text, text) is
  'Private (0483). True when the key is its surface''s strict form: lowercase uuids and fixed words, an extension from a fixed list (see the migration''s SURFACES), so it cannot carry a file name or text an uploader typed (only hex digits a client chose in its uuid-shaped segments). Always false for avatar, org_logo and support_screenshot. Used by the CHECK of held_uploads; never change it in place. No API role may execute it.';
comment on function public._held_upload_purge_why(timestamptz, uuid, uuid, text, timestamptz) is
  'Private (0483). Why the retention job takes a held file now: organization_deleted, account_deleted (an avatar or support screenshot whose uploader''s account was deleted), retention (held keep_days ago or more), or null. No API role may execute it.';
comment on function public._held_upload_event_detail_ok(text, jsonb) is
  'Private (0483). Is this the detail of a held file''s history row of this event: held, released and removed {}; expired {why}; abandoned {action, why}, check_refused only for a release. Used by the CHECK of held_upload_events; never change it in place. No API role may execute it.';

-- ── 1. The held files ────────────────────────────────────────────────────────
create table public.held_uploads (
  id                uuid        primary key default gen_random_uuid(),
  -- Empty only after the organization's deletion (the trigger: never at insert).
  organization_id   uuid        references public.organizations(id) on delete set null,
  surface           text        not null,
  kind              text        not null,
  size_bytes        bigint      not null,
  reason            text        not null,
  -- Empty only after the account's deletion (the trigger: never at insert).
  uploaded_by       uuid        references public.user_profiles(id) on delete set null,
  held_at           timestamptz not null default now(),
  -- SHA-256 (hex) of "<original bucket>/<original key>", computed by the server.
  object_ref        text        not null,
  original_bucket   text        not null,
  -- Only in the surface's strict form (SURFACES); otherwise null: remove only.
  original_key      text,
  state             text        not null default 'held',
  closed_at         timestamptz,
  closed_by         uuid        references public.user_profiles(id) on delete set null,
  expired_why       text,
  claim_id          uuid,
  claim_action      text,
  claimed_at        timestamptz,
  constraint held_uploads_surface
    check (surface in ('item_photo', 'item_photo_thumb', 'avatar', 'org_logo', 'support_screenshot',
                       'maintenance_photo', 'exception_evidence', 'procedure_video', 'procedure_poster',
                       'po_import_file', 'po_attachment', 'order_attachment')),
  constraint held_uploads_kind
    check (kind in ('png', 'jpeg', 'webp', 'avif', 'heic', 'pdf', 'mp4', 'quicktime', 'webm', 'docx', 'xlsx',
                    'text', 'unknown')),
  -- 25 MiB: _held_upload_limits() max_object_bytes and the bucket's own limit.
  constraint held_uploads_size
    check (size_bytes between 1 and 26214400),
  constraint held_uploads_reason
    check (reason in ('upload_wrong_type', 'upload_active_content', 'upload_hidden_file', 'upload_could_not_check')),
  constraint held_uploads_object_ref
    check (object_ref ~ '^[0-9a-f]{64}$'),
  constraint held_uploads_original_bucket
    check (original_bucket = public._held_upload_bucket_of(surface)),
  -- The strict form, in the row's own organization, and the reference is of
  -- this very bucket and key.
  constraint held_uploads_original_key
    check (original_key is null
           or (public._held_upload_key_ok(surface, original_key)
               and pg_catalog.split_part(original_key, '/', 1) = organization_id::text
               and object_ref = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                                  original_bucket || '/' || original_key, 'UTF8')), 'hex'))),
  -- The storage path floor (0323, INV-15) as well, belt and braces.
  constraint held_uploads_original_key_floor
    check (original_key is null
           or (pg_catalog.strpos(original_key, '..') = 0 and pg_catalog.strpos(original_key, '%') = 0
               and pg_catalog.strpos(original_key, '\') = 0 and original_key !~ '^/')),
  constraint held_uploads_state
    check (state in ('held', 'released', 'removed', 'expired')),
  -- Closed exactly when not held; an expiry is the server's (no person) and
  -- says why; a release or a removal names its person when made (emptied
  -- only by an account deletion, which the trigger alone lets through).
  constraint held_uploads_closed
    check ((state = 'held') = (closed_at is null)
           and (closed_at is null or closed_at >= held_at)
           and (state <> 'expired' or closed_by is null)
           and (state = 'expired') = (expired_why is not null)
           and (expired_why is null or expired_why in ('retention', 'organization_deleted', 'account_deleted'))),
  -- A claim is whole (id, action, time) and only on a held file.
  constraint held_uploads_claim
    check ((claim_id is null) = (claim_action is null)
           and (claim_id is null) = (claimed_at is null)
           and (claim_action is null or claim_action in ('release', 'remove', 'purge'))
           and (claim_id is null or state = 'held'))
);

-- The same object is held once (a closed row does not count: an object put
-- back and refused again is held again).
create unique index held_uploads_one_held_object
  on public.held_uploads (object_ref)
  where state = 'held';
-- The console's list of every row, newest first.
create index held_uploads_held_at_idx
  on public.held_uploads (held_at desc, id desc);
-- The held rows: the console's default list, the caps, the purge.
create index held_uploads_held_idx
  on public.held_uploads (held_at desc, id desc)
  where state = 'held';
-- The organization's cap; the organization deletion's SET NULL.
create index held_uploads_organization_idx
  on public.held_uploads (organization_id)
  where organization_id is not null;
-- The uploader's cap; the account deletion's SET NULL.
create index held_uploads_uploaded_by_idx
  on public.held_uploads (uploaded_by)
  where uploaded_by is not null;
-- The account deletion's SET NULL.
create index held_uploads_closed_by_idx
  on public.held_uploads (closed_by)
  where closed_by is not null;
-- The summary's closes of the last 30 days (closed rows are kept).
create index held_uploads_closed_at_idx
  on public.held_uploads (closed_at)
  where state <> 'held';

comment on table public.held_uploads is
  'Held files (0483, security tools part 6 stage 6b): one row per stored upload that the app''s own file checks refused and the server moved into the private bucket held-uploads, at the key id::text. The organization (empty only after its deletion), the surface (6a''s UploadSurface, stored surfaces only), the kind from the bytes, the size, the verdict (6a''s reason code), the uploader (empty only after the account''s deletion), when held, object_ref (SHA-256 of bucket/key, computed by the server: one held row per object), the original bucket, the original key only in its surface''s strict form (else null: remove only), the state (held, released, removed, expired), who closed it and when, why it expired, and a claim (id, action, time; 15 minutes) that every release, removal and purge takes first. Never a byte of the file, never a file name. RLS on, no policy, no privilege to any API role: the held_upload_* functions (service_role) are the only way in. A guard trigger refuses a delete and TRUNCATE is refused, whoever writes while the guards are on (a guard, not a guarantee: the owner can switch a trigger off).';
comment on column public.held_uploads.object_ref is
  'SHA-256 (64 lower-case hex digits) of the UTF-8 bytes of "<original bucket>/<original key>", computed by the server from the stored object''s bucket and key. Identifies the object (one held row per object) and cannot be read back as a name. Held to original_bucket and original_key when the key is kept.';
comment on column public.held_uploads.original_key is
  'Where the object goes back to on a release: kept only in its surface''s strict form (lowercase uuids, fixed words, an extension from a fixed list; the first folder the row''s organization). Null when the key was not in that form, for avatar, org_logo and support_screenshot, and after the organization''s deletion: then the file can only be removed.';

-- ── 2. The history (append only) ─────────────────────────────────────────────
create table public.held_upload_events (
  id              uuid        primary key default gen_random_uuid(),
  held_upload_id  uuid        not null references public.held_uploads(id),
  event           text        not null,
  -- The person who released, removed or gave up (emptied only by an account
  -- deletion); none for the server's own steps (held, expired).
  actor_user_id   uuid        references public.user_profiles(id) on delete set null,
  happened_at     timestamptz not null default now(),
  detail          jsonb       not null default '{}'::jsonb,
  constraint held_upload_events_event
    check (event in ('held', 'released', 'removed', 'expired', 'abandoned')),
  constraint held_upload_events_actor
    check (actor_user_id is null or event in ('released', 'removed', 'abandoned')),
  constraint held_upload_events_detail
    check (public._held_upload_event_detail_ok(event, detail))
);

-- One held file's history, newest first.
create index held_upload_events_held_upload_idx
  on public.held_upload_events (held_upload_id, happened_at desc, id desc);
-- The account deletion's SET NULL.
create index held_upload_events_actor_idx
  on public.held_upload_events (actor_user_id)
  where actor_user_id is not null;

comment on table public.held_upload_events is
  'The history of the held files (0483), append only: held (the server), released, removed, abandoned (a release or removal a person started and gave up: {action, why}) and expired (the retention job: {why}). Who (actor_user_id: the platform admin who acted, emptied only by an account deletion; none for the server''s own steps), when, what. Written by the held_upload_* functions in the same transaction as the change. A guard trigger refuses every update but an account deletion''s SET NULL and every delete, and TRUNCATE is refused, whoever writes while the guards are on (a guard, not a guarantee: the owner can switch a trigger off). RLS on, no policy, no privilege to any API role: read through held_upload_history.';

-- ── 3. The refusal counts ────────────────────────────────────────────────────
create table public.held_upload_refusals (
  organization_id  uuid        not null references public.organizations(id) on delete cascade,
  day              date        not null,
  reason           text        not null,
  refused          bigint      not null,
  last_refused_at  timestamptz not null,
  constraint held_upload_refusals_pkey primary key (organization_id, day, reason),
  constraint held_upload_refusals_reason
    check (reason in ('uploader_cap', 'organization_cap', 'global_cap', 'too_large', 'held_other')),
  constraint held_upload_refusals_refused
    check (refused >= 1)
);

-- The summary's days and the retention.
create index held_upload_refusals_day_idx
  on public.held_upload_refusals (day);

comment on table public.held_upload_refusals is
  'How many holds of refused files were refused (0483), one row per organization, UTC day and reason (uploader_cap, organization_cap, global_cap, too_large, held_other: another file at a path already held): the caller deleted those files as 6a does. A flood adds one to a count, never a row. Written by held_upload_record; kept 90 days (held_upload_purge_claim deletes older rows); goes with its organization. RLS on, no policy, no privilege to any API role.';

-- ── Row security and privileges ──────────────────────────────────────────────
-- RLS on and no policy, and no table privilege for any API role. Supabase's
-- default privileges have given anon, authenticated and service_role every
-- privilege on a new public table; the change Supabase set for 2026-10-30
-- (0402's note) takes SELECT, INSERT, UPDATE and DELETE out of them.
-- Everything is revoked from all of them here and nothing is granted back, so
-- each table ends the same under either set of defaults.
alter table public.held_uploads enable row level security;
alter table public.held_upload_events enable row level security;
alter table public.held_upload_refusals enable row level security;

revoke all on table public.held_uploads from public, anon, authenticated, service_role;
revoke all on table public.held_upload_events from public, anon, authenticated, service_role;
revoke all on table public.held_upload_refusals from public, anon, authenticated, service_role;

-- ── The guards (triggers on the new tables only) ─────────────────────────────
-- SECURITY INVOKER: no API role can write these tables, so they run for the
-- functions below (as their owner), for a foreign key action (as the table's
-- owner) and for a direct write by the owner. Each refuses what must never
-- happen, whoever writes.

-- A held file: recorded held, with its organization and uploader, unclaimed;
-- a delete is refused. An update may only: empty the organization after its
-- deletion (and then the original key too: the put-back place went with it);
-- empty the uploader or the closer after the account's deletion; take, take
-- over or drop a claim of a held file; close a held file (released or removed
-- by a person, expired by the server, the claim dropped). Nothing else changes.
create function public._held_uploads_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  c_claim constant text[] := array['claim_id', 'claim_action', 'claimed_at'];
  c_close constant text[] := array['state', 'closed_at', 'closed_by', 'expired_why', 'claim_id', 'claim_action', 'claimed_at'];
begin
  if tg_op = 'INSERT' then
    if new.state <> 'held' or new.organization_id is null or new.uploaded_by is null
       or new.closed_at is not null or new.closed_by is not null or new.expired_why is not null
       or new.claim_id is not null then
      raise exception 'held_upload_changed_wrongly'
        using errcode = '55000', hint = 'held_upload_changed_wrongly',
              detail = 'A held file is recorded in state held, with its organization and its uploader, unclaimed.';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    raise exception 'held_upload_kept'
      using errcode = '55000', hint = 'held_upload_kept',
            detail = 'A held file''s record is never deleted: it is closed (released, removed or expired).';
  end if;

  if old.organization_id is not null and new.organization_id is null
     and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    new.original_key := null;
    if (pg_catalog.to_jsonb(new) - array['organization_id', 'original_key'])
       = (pg_catalog.to_jsonb(old) - array['organization_id', 'original_key']) then
      return new;
    end if;
  elsif old.uploaded_by is not null and new.uploaded_by is null
        and not exists (select 1 from public.user_profiles up where up.id = old.uploaded_by)
        and (pg_catalog.to_jsonb(new) - 'uploaded_by') = (pg_catalog.to_jsonb(old) - 'uploaded_by') then
    return new;
  elsif old.closed_by is not null and new.closed_by is null
        and not exists (select 1 from public.user_profiles up where up.id = old.closed_by)
        and (pg_catalog.to_jsonb(new) - 'closed_by') = (pg_catalog.to_jsonb(old) - 'closed_by') then
    return new;
  elsif old.state = 'held' and new.state = 'held'
        and (pg_catalog.to_jsonb(new) - c_claim) = (pg_catalog.to_jsonb(old) - c_claim) then
    return new;
  elsif old.state = 'held' and new.state in ('released', 'removed', 'expired')
        and new.claim_id is null and new.closed_at is not null
        and (new.state = 'expired') = (new.closed_by is null)
        and (pg_catalog.to_jsonb(new) - c_close) = (pg_catalog.to_jsonb(old) - c_close) then
    return new;
  end if;
  raise exception 'held_upload_changed_wrongly'
    using errcode = '55000', hint = 'held_upload_changed_wrongly',
          detail = 'A held file only gains or loses a claim, is closed once, or loses an organization or a person that was deleted.';
end;
$$;

-- A history row: inserted with a person exactly for a release, a removal or
-- a step given up; never changed but for an account deletion's SET NULL of
-- that person; a delete is refused.
create function public._held_upload_events_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if (new.event in ('released', 'removed', 'abandoned')) <> (new.actor_user_id is not null) then
      raise exception 'held_upload_event_append_only'
        using errcode = '55000', hint = 'held_upload_event_append_only',
              detail = 'A release, a removal or a step given up names its person; the server''s own steps name none.';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE'
     and old.actor_user_id is not null and new.actor_user_id is null
     and not exists (select 1 from public.user_profiles up where up.id = old.actor_user_id)
     and (pg_catalog.to_jsonb(new) - 'actor_user_id') = (pg_catalog.to_jsonb(old) - 'actor_user_id') then
    return new;
  end if;
  raise exception 'held_upload_event_append_only'
    using errcode = '55000', hint = 'held_upload_event_append_only',
          detail = 'The history of a held file is never changed or deleted.';
end;
$$;

create function public._held_upload_refuse_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'held_upload_truncate_refused'
    using errcode = '55000', hint = 'held_upload_truncate_refused',
          detail = 'The held files and their history are never truncated: each row tracks an object in storage.';
end;
$$;

revoke all on function public._held_uploads_guard() from public, anon, authenticated, service_role;
revoke all on function public._held_upload_events_guard() from public, anon, authenticated, service_role;
revoke all on function public._held_upload_refuse_truncate() from public, anon, authenticated, service_role;

create trigger held_uploads_guard
  before insert or update or delete on public.held_uploads
  for each row execute function public._held_uploads_guard();
create trigger held_uploads_no_truncate
  before truncate on public.held_uploads
  for each statement execute function public._held_upload_refuse_truncate();

create trigger held_upload_events_guard
  before insert or update or delete on public.held_upload_events
  for each row execute function public._held_upload_events_guard();
create trigger held_upload_events_no_truncate
  before truncate on public.held_upload_events
  for each statement execute function public._held_upload_refuse_truncate();

comment on function public._held_uploads_guard() is
  'held_uploads_guard (0483): a held file is inserted held, with its organization and uploader, unclaimed; a delete is refused (55000 held_upload_kept). An update may only empty the organization after its deletion (emptying original_key with it), empty uploaded_by or closed_by after the account''s deletion, take, take over or drop a claim of a held file, or close a held file once (released or removed with a person, expired without one, the claim dropped); anything else raises 55000 held_upload_changed_wrongly. No API role may execute it.';
comment on function public._held_upload_events_guard() is
  'held_upload_events_guard (0483): a history row names a person exactly for released, removed and abandoned; any change but an account deletion emptying actor_user_id, and any delete, is refused (55000 held_upload_event_append_only). No API role may execute it.';
comment on function public._held_upload_refuse_truncate() is
  'Refuses TRUNCATE of held_uploads and held_upload_events (0483): 55000 held_upload_truncate_refused. No API role may execute it.';

-- One held file as the console reads it (private: the list's rows).
create function public._held_upload_view(p_row public.held_uploads, p_now timestamptz)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'id', p_row.id,
    'organization_id', p_row.organization_id,
    'organization_name', (select pg_catalog.left(o.name, 200) from public.organizations o where o.id = p_row.organization_id),
    'organization_deleted', p_row.organization_id is null,
    'surface', p_row.surface,
    'kind', p_row.kind,
    'size_bytes', p_row.size_bytes,
    'reason', p_row.reason,
    'uploaded_by', p_row.uploaded_by,
    'uploader_deleted', p_row.uploaded_by is null,
    'held_at', p_row.held_at,
    'expires_at', p_row.held_at + pg_catalog.make_interval(days => (public._held_upload_limits() ->> 'keep_days')::integer),
    'state', p_row.state,
    'closed_at', p_row.closed_at,
    'closed_by', p_row.closed_by,
    'closer_deleted', p_row.state in ('released', 'removed') and p_row.closed_by is null,
    'expired_why', p_row.expired_why,
    'original_bucket', p_row.original_bucket,
    'releasable', p_row.state = 'held' and p_row.original_key is not null and p_row.organization_id is not null,
    'busy', p_row.claim_id is not null
            and p_row.claimed_at > p_now - pg_catalog.make_interval(mins => (public._held_upload_limits() ->> 'claim_minutes')::integer),
    'busy_action', case when p_row.claim_id is not null
                             and p_row.claimed_at > p_now - pg_catalog.make_interval(mins => (public._held_upload_limits() ->> 'claim_minutes')::integer)
                        then p_row.claim_action end,
    'purge_due', case when p_row.state = 'held'
                      then public._held_upload_purge_why(p_row.held_at, p_row.organization_id, p_row.uploaded_by,
                                                         p_row.surface, p_now) end)
$$;

revoke all on function public._held_upload_view(public.held_uploads, timestamptz) from public, anon, authenticated, service_role;

comment on function public._held_upload_view(public.held_uploads, timestamptz) is
  'Private (0483). One held file as the console reads it: never original_key, object_ref or a claim id. No API role may execute it.';

-- ── 4. The hold (the finalize, service_role) ─────────────────────────────────
-- Called by the server when a STORED upload is refused with a verdict (one of
-- 6a's four reason codes), BEFORE it moves the object: on held true it
-- deletes the original and writes the bytes to held-uploads at held_key
-- (declared application/octet-stream, never overwriting: upsert false); on
-- held false, or any error raised, it deletes the original as 6a does.
-- The order of the checks is the point:
--   1. the arguments (a fixed word each; nothing written);
--   2. the organization's and the account's rows, locked KEY SHARE: neither
--      can be deleted under this hold, so the insert below never waits for
--      one and never fails 23503, and a deletion in progress makes this hold
--      wait here (2 s at most), before the cap lock, not while holding it, so
--      one slow hold cannot stall every other;
--   3. too large (counted), before any other answer;
--   4. under the advisory lock 4830001 (one hold at a time, so all that
--      follows is exact): a path already held is answered by its row only for
--      the same hold (size, kind, verdict, surface, organization and uploader
--      all equal: a retried or doubled finalize, which adds nothing); any
--      other file there is refused held_other (counted); then the caps.
create function public.held_upload_record(
  p_organization_id uuid,
  p_surface         text,
  p_kind            text,
  p_size_bytes      bigint,
  p_reason          text,
  p_uploaded_by     uuid,
  p_object_ref      text,
  p_original_key    text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  v_limits   jsonb := public._held_upload_limits();
  v_now      timestamptz := pg_catalog.now();
  v_bucket   text;
  v_row      public.held_uploads;
  v_refused  text;
  v_answer   jsonb := pg_catalog.jsonb_build_object(
                        'held', false, 'already_held', false, 'refused', null, 'id', null,
                        'held_bucket', 'held-uploads', 'held_key', null, 'original_bucket', null,
                        'releasable', false, 'held_at', null);
  v_up_rows  bigint;
  v_up_bytes numeric;
  v_org_rows bigint;
  v_org_bytes numeric;
  v_all_rows bigint;
  v_all_bytes numeric;
begin
  -- The grant is the gate: service_role only. This second lock names no
  -- gate: the role setting names the caller inside this body too (0413).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;

  -- The arguments, each a fixed word when refused; nothing is written.
  if p_organization_id is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_organization');
  end if;
  v_bucket := public._held_upload_bucket_of(p_surface);
  if v_bucket is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_surface');
  end if;
  if p_kind is null or p_kind not in ('png', 'jpeg', 'webp', 'avif', 'heic', 'pdf', 'mp4', 'quicktime', 'webm',
                                      'docx', 'xlsx', 'text', 'unknown') then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_kind');
  end if;
  if p_reason is null or p_reason not in ('upload_wrong_type', 'upload_active_content', 'upload_hidden_file',
                                          'upload_could_not_check') then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_reason');
  end if;
  if p_size_bytes is null or p_size_bytes < 1 then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_size');
  end if;
  if p_object_ref is null or p_object_ref !~ '^[0-9a-f]{64}$' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_an_object_ref');
  end if;
  if p_uploaded_by is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_uploader');
  end if;
  if p_original_key is not null then
    if not public._held_upload_key_ok(p_surface, p_original_key)
       or pg_catalog.split_part(p_original_key, '/', 1) <> p_organization_id::text then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_key');
    end if;
    if p_object_ref <> pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_bucket || '/' || p_original_key, 'UTF8')), 'hex') then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_an_object_ref');
    end if;
  end if;
  -- 2. The organization and the account, locked before the cap lock.
  perform 1 from public.organizations o where o.id = p_organization_id for key share;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'unknown_organization');
  end if;
  perform 1 from public.user_profiles up where up.id = p_uploaded_by for key share;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'unknown_uploader');
  end if;

  -- 3. Too large, before any other answer.
  if p_size_bytes > (v_limits ->> 'max_object_bytes')::bigint then
    v_refused := 'too_large';
  else
    -- 4. One record at a time from here: what follows is exact.
    perform pg_catalog.pg_advisory_xact_lock(4830001);

    -- One hold per path: the same hold again is answered by its row (it adds
    -- nothing); another file at a held path is refused, and its copy is
    -- never written over the held one.
    select h.* into v_row from public.held_uploads h where h.object_ref = p_object_ref and h.state = 'held';
    if found then
      if v_row.size_bytes = p_size_bytes and v_row.kind = p_kind and v_row.reason = p_reason
         and v_row.surface = p_surface
         and v_row.organization_id is not distinct from p_organization_id
         and v_row.uploaded_by is not distinct from p_uploaded_by then
        return pg_catalog.jsonb_build_object(
          'held', true, 'already_held', true, 'refused', null, 'id', v_row.id, 'held_bucket', 'held-uploads',
          'held_key', v_row.id::text, 'original_bucket', v_row.original_bucket,
          'releasable', v_row.original_key is not null and v_row.organization_id is not null, 'held_at', v_row.held_at);
      end if;
      v_refused := 'held_other';
    end if;
  end if;

  if v_refused is null then
    select pg_catalog.count(*) filter (where h.uploaded_by = p_uploaded_by),
           coalesce(pg_catalog.sum(h.size_bytes) filter (where h.uploaded_by = p_uploaded_by), 0),
           pg_catalog.count(*) filter (where h.organization_id = p_organization_id),
           coalesce(pg_catalog.sum(h.size_bytes) filter (where h.organization_id = p_organization_id), 0),
           pg_catalog.count(*),
           coalesce(pg_catalog.sum(h.size_bytes), 0)
      into v_up_rows, v_up_bytes, v_org_rows, v_org_bytes, v_all_rows, v_all_bytes
      from public.held_uploads h
     where h.state = 'held';

    if v_up_rows + 1 > (v_limits ->> 'uploader_rows')::bigint
       or v_up_bytes + p_size_bytes > (v_limits ->> 'uploader_bytes')::numeric then
      v_refused := 'uploader_cap';
    elsif v_org_rows + 1 > (v_limits ->> 'organization_rows')::bigint
          or v_org_bytes + p_size_bytes > (v_limits ->> 'organization_bytes')::numeric then
      v_refused := 'organization_cap';
    elsif v_all_rows + 1 > (v_limits ->> 'global_rows')::bigint
          or v_all_bytes + p_size_bytes > (v_limits ->> 'global_bytes')::numeric then
      v_refused := 'global_cap';
    end if;
  end if;

  if v_refused is not null then
    -- One more refusal today: a count, never a row per refusal.
    insert into public.held_upload_refusals as f (organization_id, day, reason, refused, last_refused_at)
    values (p_organization_id, (v_now at time zone 'UTC')::date, v_refused, 1, v_now)
    on conflict (organization_id, day, reason) do update
      set refused = f.refused + 1, last_refused_at = excluded.last_refused_at;
    return v_answer || pg_catalog.jsonb_build_object('refused', v_refused);
  end if;

  insert into public.held_uploads as h
    (organization_id, surface, kind, size_bytes, reason, uploaded_by, held_at, object_ref, original_bucket, original_key)
  values
    (p_organization_id, p_surface, p_kind, p_size_bytes, p_reason, p_uploaded_by, v_now, p_object_ref, v_bucket, p_original_key)
  returning h.* into v_row;

  insert into public.held_upload_events (held_upload_id, event, actor_user_id, happened_at, detail)
  values (v_row.id, 'held', null, v_now, '{}'::jsonb);

  return pg_catalog.jsonb_build_object(
    'held', true, 'already_held', false, 'refused', null, 'id', v_row.id, 'held_bucket', 'held-uploads',
    'held_key', v_row.id::text, 'original_bucket', v_row.original_bucket,
    'releasable', v_row.original_key is not null, 'held_at', v_row.held_at);
end;
$$;

revoke all on function public.held_upload_record(uuid, text, text, bigint, text, uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_record(uuid, text, text, bigint, text, uuid, text, text) to service_role;

comment on function public.held_upload_record(uuid, text, text, bigint, text, uuid, text, text) is
  'For an upload finalize (0483): records that a refused STORED object is held, before the server moves it. Arguments: the organization, the surface (one of the twelve stored surfaces), the kind from the bytes (png, jpeg, webp, avif, heic, pdf, mp4, quicktime, webm, docx, xlsx, text, unknown), the size in bytes, the verdict (upload_wrong_type, upload_active_content, upload_hidden_file, upload_could_not_check), the uploader, object_ref (SHA-256 hex of "<bucket>/<key>") and the original key only when it is its surface''s strict form. Answers {held, already_held, refused, id, held_bucket, held_key, original_bucket, releasable, held_at}: held true with held_key (delete the original, then write the bytes there, declared application/octet-stream, never overwriting: upsert false); already_held true only for the same hold again (same path, size, kind, verdict, surface, organization and uploader: a retry; it adds nothing, and an existing copy means done); held false with refused: no_organization, not_a_surface, not_a_kind, not_a_reason, not_a_size, not_an_object_ref, no_uploader, not_a_key, unknown_organization, unknown_uploader (nothing written), or too_large (over 25 MiB, checked before any other answer), held_other (another file at a path already held), uploader_cap (20 files or 100 MiB of one account), organization_cap (100 files or 500 MiB), global_cap (2,000 files or 5 GiB): counted in held_upload_refusals; delete the object as before. Any error raised means not held too: delete as before. The organization''s and the account''s rows are locked KEY SHARE first (a wait of 2 s ends with 55P03), then the same-path rule and the caps are decided under advisory lock 4830001. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 5. The console's reads (service_role) ────────────────────────────────────
-- The list: newest first (held_at, then id), a page of p_limit (default 50, 1
-- to 200). The next page is asked with next_cursor exactly as given: the time
-- to the microsecond and the id, so no row is skipped or repeated however many
-- share a millisecond.
create function public.held_upload_list(
  p_state  text    default 'held',
  p_limit  integer default null,
  p_cursor text    default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  c_default constant integer := 50;
  c_most    constant integer := 200;
  v_now      timestamptz := pg_catalog.now();
  v_state    text := coalesce(p_state, 'held');
  v_limit    integer := least(greatest(coalesce(p_limit, c_default), 1), c_most);
  v_m        text[];
  v_after_at timestamptz;
  v_after_id uuid;
  v_items    jsonb;
  v_last_at  timestamptz;
  v_last_id  uuid;
  v_more     boolean;
  v_answer   jsonb;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;

  v_answer := pg_catalog.jsonb_build_object('refused', null, 'generated_at', v_now, 'state', v_state,
                                            'items', pg_catalog.jsonb_build_array(), 'next_cursor', null);
  if v_state not in ('held', 'released', 'removed', 'expired', 'all') then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_state');
  end if;
  if p_cursor is not null then
    v_m := pg_catalog.regexp_match(p_cursor,
      '^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
    if v_m is null then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_cursor');
    end if;
    begin
      v_after_at := v_m[1]::timestamptz;
      v_after_id := v_m[2]::uuid;
    exception when others then
      return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_cursor');
    end;
  end if;

  -- One row more than the page says whether there is a next page; the
  -- page's last row is the cursor.
  select coalesce(pg_catalog.jsonb_agg(public._held_upload_view(q.h, v_now) order by q.n)
                    filter (where q.n <= v_limit), pg_catalog.jsonb_build_array()),
         pg_catalog.count(*) > v_limit,
         (pg_catalog.array_agg((q.h).held_at) filter (where q.n = v_limit))[1],
         (pg_catalog.array_agg((q.h).id) filter (where q.n = v_limit))[1]
    into v_items, v_more, v_last_at, v_last_id
    from (select h, pg_catalog.row_number() over (order by h.held_at desc, h.id desc) as n
            from public.held_uploads h
           where (v_state = 'all' or h.state = v_state)
             and (v_after_at is null or (h.held_at, h.id) < (v_after_at, v_after_id))
           order by h.held_at desc, h.id desc
           limit v_limit + 1) q;

  return v_answer || pg_catalog.jsonb_build_object(
    'items', v_items,
    'next_cursor', case when v_more
                        then pg_catalog.to_char(v_last_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                             || '|' || v_last_id::text end);
end;
$$;

revoke all on function public.held_upload_list(text, integer, text) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_list(text, integer, text) to service_role;

comment on function public.held_upload_list(text, integer, text) is
  'For the platform console''s held files page (0483): the held files of p_state (held by default; released, removed, expired, or all), newest first by held_at then id, at most p_limit (default 50, 1 to 200). Answers {refused, generated_at, state, items, next_cursor}: each item {id, organization_id, organization_name (first 200 characters; null once deleted), organization_deleted, surface, kind, size_bytes, reason, uploaded_by, uploader_deleted, held_at, expires_at (held_at + 30 days), state, closed_at, closed_by, closer_deleted, expired_why, original_bucket, releasable, busy, busy_action, purge_due (organization_deleted, account_deleted, retention, or null)}; never the original key, the object reference or a claim id. next_cursor (null on the last page) is passed back as p_cursor exactly as given: "<held_at to the microsecond, UTC>|<id>". refused not_a_state or not_a_cursor. Read-only. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- The summary: the held files now (rows, bytes, by surface and reason, the
-- oldest, how many may be released, are due to the purge, are busy, expire
-- within 7 days), the closes of the last 30 days, the refused holds today and
-- in the last 7 days by reason, the limits, and whether a limit is reached.
create function public.held_upload_counts()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_limits jsonb := public._held_upload_limits();
  v_now    timestamptz := pg_catalog.now();
  v_today  date := (pg_catalog.now() at time zone 'UTC')::date;
  v_lease  interval := pg_catalog.make_interval(mins => (public._held_upload_limits() ->> 'claim_minutes')::integer);
  v_keep   interval := pg_catalog.make_interval(days => (public._held_upload_limits() ->> 'keep_days')::integer);
  v_held   jsonb;
  v_rows   bigint;
  v_bytes  numeric;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;

  select pg_catalog.count(*), coalesce(pg_catalog.sum(h.size_bytes), 0)
    into v_rows, v_bytes
    from public.held_uploads h where h.state = 'held';

  select pg_catalog.jsonb_build_object(
           'rows', v_rows,
           'bytes', v_bytes,
           'oldest_held_at', pg_catalog.min(h.held_at),
           'organizations', pg_catalog.count(distinct h.organization_id),
           'releasable', pg_catalog.count(*) filter (where h.original_key is not null and h.organization_id is not null),
           'purge_due', pg_catalog.count(*) filter (where public._held_upload_purge_why(h.held_at, h.organization_id,
                                                                                     h.uploaded_by, h.surface, v_now) is not null),
           'busy', pg_catalog.count(*) filter (where h.claim_id is not null and h.claimed_at > v_now - v_lease),
           'expiring_within_7_days', pg_catalog.count(*) filter (where h.held_at <= v_now - v_keep + interval '7 days'),
           'by_surface', coalesce((select pg_catalog.jsonb_object_agg(s.surface, s.n)
                                     from (select x.surface, pg_catalog.count(*) as n from public.held_uploads x
                                            where x.state = 'held' group by x.surface) s), '{}'::jsonb),
           'by_reason', coalesce((select pg_catalog.jsonb_object_agg(s.reason, s.n)
                                    from (select x.reason, pg_catalog.count(*) as n from public.held_uploads x
                                           where x.state = 'held' group by x.reason) s), '{}'::jsonb))
    into v_held
    from public.held_uploads h where h.state = 'held';

  return pg_catalog.jsonb_build_object(
    'generated_at', v_now,
    'held', v_held,
    'closed_last_30_days', (select pg_catalog.jsonb_build_object(
                                     'released', pg_catalog.count(*) filter (where h.state = 'released'),
                                     'removed', pg_catalog.count(*) filter (where h.state = 'removed'),
                                     'expired', pg_catalog.count(*) filter (where h.state = 'expired'))
                              from public.held_uploads h
                             where h.state <> 'held' and h.closed_at > v_now - interval '30 days'),
    'refused_today', (select pg_catalog.jsonb_build_object(
                               'uploader_cap', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'uploader_cap'), 0),
                               'organization_cap', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'organization_cap'), 0),
                               'global_cap', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'global_cap'), 0),
                               'too_large', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'too_large'), 0),
                               'held_other', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'held_other'), 0))
                        from public.held_upload_refusals f where f.day = v_today),
    'refused_last_7_days', (select pg_catalog.jsonb_build_object(
                                     'uploader_cap', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'uploader_cap'), 0),
                                     'organization_cap', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'organization_cap'), 0),
                                     'global_cap', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'global_cap'), 0),
                                     'too_large', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'too_large'), 0),
                                     'held_other', coalesce(pg_catalog.sum(f.refused) filter (where f.reason = 'held_other'), 0))
                              from public.held_upload_refusals f where f.day > v_today - 7),
    'limits', v_limits,
    'at_limit', pg_catalog.jsonb_build_object(
                  'global', v_rows >= (v_limits ->> 'global_rows')::bigint
                            or v_bytes >= (v_limits ->> 'global_bytes')::numeric,
                  'organizations', (select pg_catalog.count(*) from (
                                       select 1 from public.held_uploads h
                                        where h.state = 'held' and h.organization_id is not null
                                        group by h.organization_id
                                       having pg_catalog.count(*) >= (v_limits ->> 'organization_rows')::bigint
                                           or pg_catalog.sum(h.size_bytes) >= (v_limits ->> 'organization_bytes')::numeric) o),
                  'uploaders', (select pg_catalog.count(*) from (
                                   select 1 from public.held_uploads h
                                    where h.state = 'held' and h.uploaded_by is not null
                                    group by h.uploaded_by
                                   having pg_catalog.count(*) >= (v_limits ->> 'uploader_rows')::bigint
                                       or pg_catalog.sum(h.size_bytes) >= (v_limits ->> 'uploader_bytes')::numeric) u)));
end;
$$;

revoke all on function public.held_upload_counts() from public, anon, authenticated, service_role;
grant execute on function public.held_upload_counts() to service_role;

comment on function public.held_upload_counts() is
  'For the platform console''s summary of held files (0483). Answers {generated_at, held {rows, bytes, oldest_held_at, organizations, releasable, purge_due, busy, expiring_within_7_days, by_surface, by_reason}, closed_last_30_days {released, removed, expired}, refused_today and refused_last_7_days {uploader_cap, organization_cap, global_cap, too_large, held_other} (UTC days), limits (_held_upload_limits()), at_limit {global (boolean), organizations, uploaders (how many are at their limit)}}. Read-only. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- One held file's history, newest first (at most 200 rows).
create function public.held_upload_history(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c_most constant integer := 200;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;

  if p_id is null or not exists (select 1 from public.held_uploads h where h.id = p_id) then
    return pg_catalog.jsonb_build_object('refused', 'not_found', 'id', p_id, 'events', pg_catalog.jsonb_build_array(),
                                         'truncated', false);
  end if;
  return pg_catalog.jsonb_build_object(
    'refused', null,
    'id', p_id,
    'events', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                                 'event', e.event, 'actor_user_id', e.actor_user_id,
                                 'actor_deleted', e.actor_user_id is null and e.event in ('released', 'removed', 'abandoned'),
                                 'happened_at', e.happened_at, 'detail', e.detail)
                               order by e.happened_at desc, e.id desc)
                          from (select * from public.held_upload_events x where x.held_upload_id = p_id
                                 order by x.happened_at desc, x.id desc limit c_most) e), pg_catalog.jsonb_build_array()),
    'truncated', (select pg_catalog.count(*) > c_most
                    from (select 1 from public.held_upload_events x where x.held_upload_id = p_id limit c_most + 1) q));
end;
$$;

revoke all on function public.held_upload_history(uuid) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_history(uuid) to service_role;

comment on function public.held_upload_history(uuid) is
  'For the platform console (0483): the history of one held file, newest first, at most 200 rows: {refused (null, or not_found), id, events [{event (held, released, removed, abandoned, expired), actor_user_id, actor_deleted, happened_at, detail}], truncated}. Read-only. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 6. Release and Remove (the console, service_role) ────────────────────────
-- The acting platform admin: an account that exists and is not deleted.
-- Each call locks the held file's row (a wait of 2 s ends with 55P03).

-- Starts a release or a removal: claims the row for 15 minutes and says where
-- the object is (and, for a release, where it goes back to). A release:
-- download the held object, check it again, write it to original_bucket at
-- original_key, delete the held copy, then mark released; a removal: delete
-- the held copy, then mark removed. Either can be given up (abandon).
create function public.held_upload_claim(p_id uuid, p_action text, p_actor_user_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_lease  interval := pg_catalog.make_interval(mins => (public._held_upload_limits() ->> 'claim_minutes')::integer);
  v_now    timestamptz := pg_catalog.now();
  v_row    public.held_uploads;
  v_claim  uuid;
  v_answer jsonb := pg_catalog.jsonb_build_object(
                      'claimed', false, 'refused', null, 'id', p_id, 'action', p_action, 'claim_id', null,
                      'claim_expires_at', null, 'state', null, 'busy_action', null, 'held_bucket', 'held-uploads',
                      'held_key', null, 'original_bucket', null, 'original_key', null, 'surface', null, 'kind', null,
                      'size_bytes', null, 'organization_id', null);
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;

  if p_actor_user_id is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_actor');
  end if;
  if p_action is null or p_action not in ('release', 'remove') then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_an_action');
  end if;
  if not exists (select 1 from public.user_profiles up where up.id = p_actor_user_id and up.deleted_at is null) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'unknown_actor');
  end if;

  select h.* into v_row from public.held_uploads h where h.id = p_id for update;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_found');
  end if;
  v_answer := v_answer || pg_catalog.jsonb_build_object('state', v_row.state, 'surface', v_row.surface,
                                                        'kind', v_row.kind, 'size_bytes', v_row.size_bytes,
                                                        'organization_id', v_row.organization_id);
  if v_row.state <> 'held' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_held');
  end if;
  if v_row.claim_id is not null and v_row.claimed_at > v_now - v_lease then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'busy', 'busy_action', v_row.claim_action,
                                                     'claim_expires_at', v_row.claimed_at + v_lease);
  end if;
  if p_action = 'release' and (v_row.original_key is null or v_row.organization_id is null) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_releasable');
  end if;

  v_claim := pg_catalog.gen_random_uuid();
  update public.held_uploads h
     set claim_id = v_claim, claim_action = p_action, claimed_at = v_now
   where h.id = p_id;

  return v_answer || pg_catalog.jsonb_build_object(
    'claimed', true, 'claim_id', v_claim, 'claim_expires_at', v_now + v_lease, 'held_key', v_row.id::text,
    'original_bucket', case when p_action = 'release' then v_row.original_bucket end,
    'original_key', case when p_action = 'release' then v_row.original_key end);
end;
$$;

revoke all on function public.held_upload_claim(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_claim(uuid, text, uuid) to service_role;

comment on function public.held_upload_claim(uuid, text, uuid) is
  'For the platform console (0483): starts a release (p_action release) or a removal (remove) of a held file for the acting platform admin, by claiming its row for 15 minutes. Answers {claimed, refused, id, action, claim_id, claim_expires_at, state, busy_action, held_bucket, held_key, original_bucket and original_key (a release only), surface, kind, size_bytes, organization_id}; refused no_actor, not_an_action, unknown_actor (no live account), not_found, not_held (state given), busy (a live claim: busy_action, claim_expires_at), not_releasable (no kept key, or the organization was deleted). A claim older than 15 minutes is taken over. Close it with held_upload_mark_released, held_upload_mark_removed or held_upload_abandon and the claim_id. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- Closes a held file with its claim: released (after the object is back at
-- its original key; the held copy is deleted after this answers, and one
-- whose delete fails is the sweep's) or removed (after the held copy is
-- deleted). One body for both, private; the two names below are what the
-- console calls.
create function public._held_upload_close(p_id uuid, p_claim_id uuid, p_actor_user_id uuid, p_action text)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_now    timestamptz := pg_catalog.now();
  v_row    public.held_uploads;
  v_state  text := case p_action when 'release' then 'released' when 'remove' then 'removed' end;
  v_answer jsonb := pg_catalog.jsonb_build_object('closed', false, 'refused', null, 'id', p_id, 'state', null,
                                                  'closed_at', null);
begin
  if p_actor_user_id is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_actor');
  end if;
  if p_claim_id is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'claim_lost');
  end if;
  if not exists (select 1 from public.user_profiles up where up.id = p_actor_user_id and up.deleted_at is null) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'unknown_actor');
  end if;

  select h.* into v_row from public.held_uploads h where h.id = p_id for update;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_found');
  end if;
  v_answer := v_answer || pg_catalog.jsonb_build_object('state', v_row.state, 'closed_at', v_row.closed_at);
  if v_row.state <> 'held' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_held');
  end if;
  if v_row.claim_id is distinct from p_claim_id then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'claim_lost');
  end if;
  if v_row.claim_action is distinct from p_action then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'wrong_claim');
  end if;
  if p_action = 'release' and (v_row.original_key is null or v_row.organization_id is null) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_releasable');
  end if;

  update public.held_uploads h
     set state = v_state, closed_at = v_now, closed_by = p_actor_user_id,
         claim_id = null, claim_action = null, claimed_at = null
   where h.id = p_id;
  insert into public.held_upload_events (held_upload_id, event, actor_user_id, happened_at, detail)
  values (p_id, v_state, p_actor_user_id, v_now, '{}'::jsonb);

  return pg_catalog.jsonb_build_object('closed', true, 'refused', null, 'id', p_id, 'state', v_state,
                                       'closed_at', v_now);
end;
$$;

revoke all on function public._held_upload_close(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;

comment on function public._held_upload_close(uuid, uuid, uuid, text) is
  'Private (0483): the one body of held_upload_mark_released and held_upload_mark_removed (SECURITY INVOKER: its callers run as their owner). No API role may execute it.';

create function public.held_upload_mark_released(p_id uuid, p_claim_id uuid, p_actor_user_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;
  return public._held_upload_close(p_id, p_claim_id, p_actor_user_id, 'release');
end;
$$;

revoke all on function public.held_upload_mark_released(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_mark_released(uuid, uuid, uuid) to service_role;

comment on function public.held_upload_mark_released(uuid, uuid, uuid) is
  'For the platform console (0483): a release is done (the object is back at its original key; delete the held copy once this answers closed, and the retention job''s sweep takes a copy whose delete failed): the held file becomes released, closed_by the acting admin, with a history row. Needs the release claim''s id. Answers {closed, refused, id, state, closed_at}; refused no_actor, unknown_actor, not_found, not_held (the state given: released means an earlier call did it), claim_lost (no claim, or another took it over), wrong_claim (a removal or purge claim), not_releasable (the organization was deleted since the claim). On claim_lost or not_releasable take back what this release put back and keep the held copy. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

create function public.held_upload_mark_removed(p_id uuid, p_claim_id uuid, p_actor_user_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;
  return public._held_upload_close(p_id, p_claim_id, p_actor_user_id, 'remove');
end;
$$;

revoke all on function public.held_upload_mark_removed(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_mark_removed(uuid, uuid, uuid) to service_role;

comment on function public.held_upload_mark_removed(uuid, uuid, uuid) is
  'For the platform console (0483): a removal is done (the held copy is deleted, or storage says it is not there): the held file becomes removed, closed_by the acting admin, with a history row. Needs the removal claim''s id. Answers {closed, refused, id, state, closed_at}; refused no_actor, unknown_actor, not_found, not_held (the state given), claim_lost, wrong_claim. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- Gives up a release or a removal: the claim is dropped, the file stays held,
-- and the history says who gave up what and why: check_refused (a release:
-- the check refused it again), object_missing, storage_error, cancelled.
create function public.held_upload_abandon(p_id uuid, p_claim_id uuid, p_actor_user_id uuid, p_why text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_now    timestamptz := pg_catalog.now();
  v_row    public.held_uploads;
  v_answer jsonb := pg_catalog.jsonb_build_object('abandoned', false, 'refused', null, 'id', p_id, 'state', null);
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;

  if p_actor_user_id is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'no_actor');
  end if;
  if p_why is null or p_why not in ('check_refused', 'object_missing', 'storage_error', 'cancelled') then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_a_why');
  end if;
  if p_claim_id is null then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'claim_lost');
  end if;
  if not exists (select 1 from public.user_profiles up where up.id = p_actor_user_id and up.deleted_at is null) then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'unknown_actor');
  end if;

  select h.* into v_row from public.held_uploads h where h.id = p_id for update;
  if not found then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_found');
  end if;
  v_answer := v_answer || pg_catalog.jsonb_build_object('state', v_row.state);
  if v_row.state <> 'held' then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'not_held');
  end if;
  if v_row.claim_id is distinct from p_claim_id then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'claim_lost');
  end if;
  if v_row.claim_action not in ('release', 'remove') or (p_why = 'check_refused' and v_row.claim_action <> 'release') then
    return v_answer || pg_catalog.jsonb_build_object('refused', 'wrong_claim');
  end if;

  update public.held_uploads h
     set claim_id = null, claim_action = null, claimed_at = null
   where h.id = p_id;
  insert into public.held_upload_events (held_upload_id, event, actor_user_id, happened_at, detail)
  values (p_id, 'abandoned', p_actor_user_id, v_now,
          pg_catalog.jsonb_build_object('action', v_row.claim_action, 'why', p_why));

  return pg_catalog.jsonb_build_object('abandoned', true, 'refused', null, 'id', p_id, 'state', 'held');
end;
$$;

revoke all on function public.held_upload_abandon(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_abandon(uuid, uuid, uuid, text) to service_role;

comment on function public.held_upload_abandon(uuid, uuid, uuid, text) is
  'For the platform console (0483): gives up a release or a removal. p_why: check_refused (a release whose check refused the file again), object_missing, storage_error or cancelled. The claim is dropped, the file stays held, and a history row (abandoned {action, why}) names the acting admin. Answers {abandoned, refused, id, state}; refused no_actor, not_a_why, claim_lost, unknown_actor, not_found, not_held, wrong_claim (a purge claim, or check_refused on a removal). A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 7. Retention (the job, service_role) ─────────────────────────────────────
-- Two steps, so a crash never loses track of an object. First the claim: the
-- held files due (held 30 days ago or more, or due at once after their
-- organization's deletion, or after the account's deletion for an avatar or a
-- support screenshot), oldest first, at most p_limit (1 to 500, default 100),
-- not claimed by anyone in the last 15 minutes, each claimed for the purge
-- with ONE claim id for the batch; rows another session holds locked are
-- skipped. The try-only advisory lock 4830002 answers busy to a claim made
-- while another claim's transaction is still open (milliseconds); two runs
-- that overlap for longer are kept apart by the claims themselves, since each
-- skips the rows another has claimed. more is true when the batch was full
-- (there may be more to claim now), false when it was not. It also deletes
-- refusal counts older than 90 days. Then the job deletes each held copy and
-- confirms the ones storage says are gone (held_upload_purge_confirm); a row
-- never confirmed stays held, and its claim lapses after 15 minutes, so the
-- next run takes it again.
create function public.held_upload_purge_claim(p_limit integer default 100)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  v_limits   jsonb := public._held_upload_limits();
  v_lease    interval := pg_catalog.make_interval(mins => (public._held_upload_limits() ->> 'claim_minutes')::integer);
  v_now      timestamptz := pg_catalog.now();
  v_limit    integer := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_claim    uuid := pg_catalog.gen_random_uuid();
  v_claimed  jsonb;
  v_counts   integer;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;
  if not pg_catalog.pg_try_advisory_xact_lock(4830002) then
    return pg_catalog.jsonb_build_object('busy', true, 'claim_id', null, 'claimed', pg_catalog.jsonb_build_array(),
                                         'more', false, 'claimed_at', v_now, 'refusal_rows_deleted', 0);
  end if;

  delete from public.held_upload_refusals f
   where f.day < (v_now at time zone 'UTC')::date - (v_limits ->> 'refusal_days')::integer;
  get diagnostics v_counts = row_count;

  with picked as (
    select h.id, h.held_at,
           public._held_upload_purge_why(h.held_at, h.organization_id, h.uploaded_by, h.surface, v_now) as why
      from public.held_uploads h
     where h.state = 'held'
       and (h.claim_id is null or h.claimed_at <= v_now - v_lease)
       and public._held_upload_purge_why(h.held_at, h.organization_id, h.uploaded_by, h.surface, v_now) is not null
     order by h.held_at, h.id
     limit v_limit
       for update of h skip locked
  ),
  stamped as (
    update public.held_uploads h
       set claim_id = v_claim, claim_action = 'purge', claimed_at = v_now
      from picked p
     where h.id = p.id
    returning h.id
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', p.id, 'held_key', p.id::text, 'why', p.why)
                                       order by p.held_at, p.id), pg_catalog.jsonb_build_array())
    into v_claimed
    from picked p
    join stamped s on s.id = p.id;

  return pg_catalog.jsonb_build_object(
    'busy', false,
    'claim_id', case when pg_catalog.jsonb_array_length(v_claimed) > 0 then v_claim end,
    'claimed', v_claimed,
    'more', pg_catalog.jsonb_array_length(v_claimed) = v_limit,
    'claimed_at', v_now,
    'refusal_rows_deleted', v_counts);
end;
$$;

revoke all on function public.held_upload_purge_claim(integer) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_purge_claim(integer) to service_role;

comment on function public.held_upload_purge_claim(integer) is
  'For the retention job (0483), step one of two: claims the held files due (held 30 days ago or more; at once after the organization''s deletion, or after the account''s deletion for an avatar or a support screenshot), oldest first, at most p_limit (1 to 500, default 100), skipping a live claim of anyone else (15 minutes) and rows locked by another session, with one claim id for the batch; deletes refusal counts older than 90 days. Answers {busy, claim_id (null when nothing was claimed), claimed [{id, held_key, why}], more (the batch was full: call again), claimed_at, refusal_rows_deleted}; busy true (nothing claimed) when another claim''s transaction holds the try-only advisory lock 4830002 (two overlapping runs are otherwise kept apart by the claims). Then delete each held copy from held-uploads and confirm with held_upload_purge_confirm(claim_id, the ids storage says are gone); an unconfirmed row stays held and is claimed again after 15 minutes. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- Step two: the rows of this batch whose objects the job saw gone become
-- expired (with why), each with a history row. Ids not in the batch, or
-- whose claim was taken over, are left as they are.
create function public.held_upload_purge_confirm(p_claim_id uuid, p_ids uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  c_most constant integer := 500;
  v_now  timestamptz := pg_catalog.now();
  v_n    integer;
  v_asked integer;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;

  if p_claim_id is null then
    return pg_catalog.jsonb_build_object('expired', 0, 'refused', 'no_claim', 'not_expired', 0);
  end if;
  v_asked := coalesce((select pg_catalog.count(distinct i) from pg_catalog.unnest(p_ids) i where i is not null), 0);
  if v_asked > c_most then
    return pg_catalog.jsonb_build_object('expired', 0, 'refused', 'too_many_ids', 'not_expired', v_asked);
  end if;
  if v_asked = 0 then
    return pg_catalog.jsonb_build_object('expired', 0, 'refused', null, 'not_expired', 0);
  end if;

  with done as (
    update public.held_uploads h
       set state = 'expired', closed_at = v_now, closed_by = null,
           expired_why = public._held_upload_purge_why(h.held_at, h.organization_id, h.uploaded_by, h.surface, v_now),
           claim_id = null, claim_action = null, claimed_at = null
     where h.id = any (p_ids)
       and h.state = 'held'
       and h.claim_id = p_claim_id
       and h.claim_action = 'purge'
       and public._held_upload_purge_why(h.held_at, h.organization_id, h.uploaded_by, h.surface, v_now) is not null
    returning h.id, h.expired_why
  ),
  written as (
    insert into public.held_upload_events (held_upload_id, event, actor_user_id, happened_at, detail)
    select d.id, 'expired', null, v_now, pg_catalog.jsonb_build_object('why', d.expired_why) from done d
    returning 1
  )
  select pg_catalog.count(*)::integer into v_n from written;

  return pg_catalog.jsonb_build_object('expired', v_n, 'refused', null, 'not_expired', v_asked - v_n);
end;
$$;

revoke all on function public.held_upload_purge_confirm(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_purge_confirm(uuid, uuid[]) to service_role;

comment on function public.held_upload_purge_confirm(uuid, uuid[]) is
  'For the retention job (0483), step two of two: the held files of the purge claim p_claim_id among p_ids (at most 500 distinct ids) whose held copies storage confirmed gone become expired (expired_why: retention, organization_deleted or account_deleted), each with a history row. An id not in the batch, closed, or whose claim was taken over is left as it is. Never confirm an id whose delete failed or did not answer. Answers {expired, refused (null, no_claim, too_many_ids), not_expired}. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- The sweep: of the keys the job found in the bucket (at most 1000, one
-- storage list page), the ones no held row leads to. A held object's key is
-- its row's id, and the row is recorded before the object is written, so
-- every object that should stay has a held row; a key with none is an
-- orphan: a copy that landed after its row closed (a removal, or a purge
-- after an organization's or an account's deletion, between the record and
-- the write), a released file's held copy (a release closes its row, then
-- deletes the copy, and that delete can fail), or anything a bug wrote. The
-- job deletes those. No age guard is needed: a key names a row id, and a
-- closed row never becomes held again. A key that is not a lower-case uuid
-- is never a held row's key. Reads only; nothing is written. The ROLLBACK's
-- refusal (objects in the bucket) relies on this sweep to empty the bucket.
create function public.held_upload_unheld(p_keys text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c_most constant integer := 1000;
  v_asked integer;
  v_unheld jsonb;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'held_uploads_not_allowed' using errcode = '42501', hint = 'held_uploads_not_allowed';
  end if;

  if coalesce(pg_catalog.cardinality(p_keys), 0) > c_most then
    return pg_catalog.jsonb_build_object('refused', 'too_many_keys', 'checked', 0,
                                         'unheld', pg_catalog.jsonb_build_array());
  end if;
  select pg_catalog.count(*)::integer,
         coalesce(pg_catalog.jsonb_agg(k.key order by k.key collate "C")
                    filter (where not exists (
                      select 1 from public.held_uploads h
                       where h.state = 'held'
                         and h.id = case when k.key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                         then k.key::uuid end)),
                  pg_catalog.jsonb_build_array())
    into v_asked, v_unheld
    from (select distinct x as key from pg_catalog.unnest(p_keys) x where x is not null) k;

  return pg_catalog.jsonb_build_object('refused', null, 'checked', v_asked, 'unheld', v_unheld);
end;
$$;

revoke all on function public.held_upload_unheld(text[]) from public, anon, authenticated, service_role;
grant execute on function public.held_upload_unheld(text[]) to service_role;

comment on function public.held_upload_unheld(text[]) is
  'For the retention job''s sweep (0483): of p_keys (object keys found in the bucket held-uploads, at most 1000), the ones no row in state held leads to: orphans to delete (a copy that landed after its row closed, a held copy whose delete failed after a release, anything a bug wrote). A key that is not a lower-case uuid is never a held row''s key. Answers {refused (null, too_many_keys), checked (distinct keys), unheld [keys]}. Reads only. The ROLLBACK''s refusal relies on this sweep to empty the bucket. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ── 8. The bucket (one row in storage.buckets) ───────────────────────────────
-- Private, 25 MiB per object, declared type application/octet-stream only. No
-- storage policy is created: anon and authenticated reach none of its objects
-- (the preflight checked that no existing policy can); service_role bypasses
-- row security and is the only reader and writer. No ON CONFLICT: the
-- preflight refused a bucket of this name, and a second one must fail loudly.
insert into storage.buckets (id, name, public, allowed_mime_types, file_size_limit)
values ('held-uploads', 'held-uploads', false, array['application/octet-stream'], 26214400);

-- The session's lock_timeout back to the default, so it does not carry into a
-- later file of the same push.
reset lock_timeout;

-- ── ROLLBACK ─────────────────────────────────────────────────────────────────
-- Nothing depends on these objects but the web half that follows this
-- migration. Leave them in place. Dropping them while a file is held would
-- leave objects in the bucket that nothing tracks, so the block below refuses
-- (55000, hint held_uploads_rollback_refused) while any row is in state held
-- or any object is in the bucket; there is no way past it. First let the
-- console remove every held file (or the retention job expire them), let the
-- job's sweep (held_upload_unheld) delete any orphan left in the bucket, then
-- check the bucket is empty. Each drop table that names public.organizations
-- or public.user_profiles also removes its foreign key's triggers there, which
-- takes ACCESS EXCLUSIVE on that table until commit: every signed-in request
-- waits behind it. Run it in a quiet minute, as one transaction with a short
-- lock_timeout; if it gives up (55P03) nothing is dropped, and it can be run
-- again as it is. The closed rows and their history go with the tables. The
-- bucket's row is deleted last (storage.protect_delete refuses a direct
-- delete unless storage.allow_delete_query is 'true' for the transaction).
-- Then delete the migration history row of 0483 too, or the next push takes
-- the file as applied.
--   begin;
--   set local lock_timeout = '900ms';
--   do $refuse$
--   declare
--     v_held boolean := false;
--     v_objects boolean := false;
--   begin
--     if pg_catalog.to_regclass('public.held_uploads') is not null then
--       execute 'select exists (select 1 from public.held_uploads where state = ''held'')' into v_held;
--     end if;
--     select exists (select 1 from storage.objects o where o.bucket_id = 'held-uploads') into v_objects;
--     if v_held or v_objects then
--       raise exception 'held_uploads_rollback_refused: files are held or objects are in the bucket held-uploads'
--         using errcode = '55000', hint = 'held_uploads_rollback_refused';
--     end if;
--   end
--   $refuse$;
--   drop function if exists public.held_upload_unheld(text[]);
--   drop function if exists public.held_upload_purge_confirm(uuid, uuid[]);
--   drop function if exists public.held_upload_purge_claim(integer);
--   drop function if exists public.held_upload_abandon(uuid, uuid, uuid, text);
--   drop function if exists public.held_upload_mark_removed(uuid, uuid, uuid);
--   drop function if exists public.held_upload_mark_released(uuid, uuid, uuid);
--   drop function if exists public._held_upload_close(uuid, uuid, uuid, text);
--   drop function if exists public.held_upload_claim(uuid, text, uuid);
--   drop function if exists public.held_upload_history(uuid);
--   drop function if exists public.held_upload_counts();
--   drop function if exists public.held_upload_list(text, integer, text);
--   drop function if exists public.held_upload_record(uuid, text, text, bigint, text, uuid, text, text);
--   drop function if exists public._held_upload_view(public.held_uploads, timestamptz);
--   drop table if exists public.held_upload_refusals;
--   drop table if exists public.held_upload_events;
--   drop table if exists public.held_uploads;
--   drop function if exists public._held_upload_refuse_truncate();
--   drop function if exists public._held_upload_events_guard();
--   drop function if exists public._held_uploads_guard();
--   drop function if exists public._held_upload_event_detail_ok(text, jsonb);
--   drop function if exists public._held_upload_purge_why(timestamptz, uuid, uuid, text, timestamptz);
--   drop function if exists public._held_upload_key_ok(text, text);
--   drop function if exists public._held_upload_bucket_of(text);
--   drop function if exists public._held_upload_limits();
--   set local storage.allow_delete_query = 'true';
--   delete from storage.buckets where id = 'held-uploads';
--   commit;
