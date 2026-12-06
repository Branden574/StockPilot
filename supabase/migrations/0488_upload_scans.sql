-- 0488_upload_scans.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- The record of upload scans (security tools part 6, stage 6e-2, record only).
-- After the app's own checks pass a stored upload, the server asks the
-- known-malware scanner about it from after() and records the answer here,
-- one row per stored object: the upload surface (where in the app the
-- upload was made), the size, the verdict, its reason, the signature's name,
-- the engine's version and the virus library's date, and the organization
-- when there is one. The platform
-- console reads counts through one summary function. Nothing is blocked,
-- held or deleted because of a row, the organization sees nothing, and no
-- member, admin or owner of any organization can read the table through any
-- path. Nothing writes or reads it until the web release that follows.
--
-- WHAT IT ADDS (tier A: one new table with its checks and one index, one
-- private helper and three functions for service_role, with their grants. No
-- existing table, column, function, policy, trigger, grant or row changes.
-- The one existing object touched is public.organizations, which gains the
-- foreign key's internal triggers: deleting an organization empties
-- organization_id on its scan rows.)
--   1. public.upload_scans. One row per stored upload sent to the scanner,
--      or not sent and why. Columns:
--        id, recorded_at (when the row was written; always now());
--        organization_id: the organization of the caller's server-built
--          context, or none; empty after the organization's deletion;
--        surface: the upload surface, where in the app the upload was
--          made, a short lower-case word (the app's UploadSurface, e.g.
--          item_photo, po_import_file);
--        size_bytes: the stored object's size, 0 to 1 TiB;
--        verdict: clean, found, unscannable or not_scanned;
--        reason: unscannable, the scanner's reason; not_scanned, why; none
--          for clean and found;
--        signature: the matched signature's name, only with found, in the
--          engine's own character set (e.g. Win.Test.EICAR_HDB-1);
--        engine: the engine's name and version, e.g. ClamAV 1.4.6;
--        library_date: the virus library's date.
--      No column for a file name, a path, a link or content: no free-text
--      column and no jsonb, and every text column has a closed pattern
--      (CHECKS below) that admits no slash, space or percent sign, so no path
--      and no link. The signature and reason columns accept only short words
--      in a fixed character set (which could still spell a name-like or hex
--      string), and only the server writes them, from the scanner's own
--      answer: the signature's name comes from the engine's library, never
--      from the uploader.
--   2. public.record_upload_scan(p_surface text, p_size_bytes bigint,
--      p_verdict text, p_reason text, p_signature text, p_engine text,
--      p_library_date text, p_organization_id uuid default null) returns
--      boolean: the way the app writes a row (THE RECORD below).
--   3. public.upload_scan_summary(p_days integer) returns jsonb, STABLE: the
--      console's card (THE SUMMARY below).
--   4. public.purge_upload_scans() returns jsonb: rows recorded more than 90
--      days ago (the security events' own retention, 0472) go, at most 5,000
--      a call, oldest first; the existing scheduled retention job
--      (security-events-retention) calls it until a call removes fewer than
--      5,000, as it calls purge_security_event_samples (0479). No new cron
--      entry.
--   5. public._upload_scan_limits(), private: the numbers, written once.
--
-- CHECKS (a row that cannot be true cannot be stored):
--   surface ~ '^[a-z][a-z_]{0,31}$'; size_bytes between 0 and 1099511627776;
--   verdict in (clean, found, unscannable, not_scanned);
--   reason ~ '^[a-z][a-z0-9_]{0,47}$', and none exactly when the verdict is
--     clean or found (unscannable and not_scanned always say why);
--   signature ~ '^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$', and present exactly
--     when the verdict is found;
--   engine ~ '^ClamAV [0-9]{1,4}(\.[0-9]{1,6}){1,3}([.-][0-9A-Za-z]{1,16})?$'
--     (the app's own reader of the scanner's answer, word for word);
--   library_date between 2020-01-01 and 2100-01-01 (UTC).
--
-- THE RECORD (record_upload_scan; it follows record_security_events, 0472:
-- a required field that breaks its rule refuses the row cleanly, an optional
-- one is left empty, and no input makes it raise):
--   - Required, else the answer is false and nothing is written: the
--     surface and the size, each by the table's rule.
--   - The verdict with its reason and signature is stored as sent only when
--     they fit together by the table's rules (clean: no reason, no
--     signature; found: a signature, no reason; unscannable and not_scanned:
--     a reason, no signature). Anything else, an unknown verdict included,
--     is stored as not_scanned with the fixed reason record_invalid and no
--     signature: never clean by default, and the console shows the word.
--   - Optional, left empty when it breaks its rule: the engine; the library
--     date (exactly YYYY-MM-DDTHH:MM:SSZ, a real date, from 2020-01-01 to two
--     days after now); the organization (an organization that exists and is
--     not being deleted at that moment: read FOR KEY SHARE SKIP LOCKED, as
--     record_security_events reads it, so the insert never waits and never
--     fails its foreign key). Leaving p_organization_id out stores none.
--   - recorded_at is always now(); the caller cannot set it.
--   - A day's rows are bounded so a bug cannot fill the table: per UTC day
--     at most 2,000 not_scanned rows and at most 1,000 rows with a scanner
--     verdict (clean, found, unscannable; five times the app's ceiling of
--     200 scans a day), so a flood of one kind never crowds out the other.
--     Past a bound the answer is false and nothing is written. The count
--     takes no lock: calls that commit at the same moment can each pass it,
--     so a day can end a few rows over (never more than the calls in flight).
--   - true when the row was written.
--
-- THE SUMMARY (upload_scan_summary): p_days clamped to 1..31 (null is 1),
-- the rows recorded in the last p_days days (recorded_at >= now() minus
-- p_days days). Answers
--   {days, since,
--    verdicts: {clean, found, unscannable, not_scanned},     exact counts
--    rows: [{verdict, reason, count}],     by verdict and reason (reason null
--                                          for clean and found), verdicts in
--                                          that order, most first, at most 200
--    newest_library_date,                  the newest library date, or null
--    newest_engine,                        the engine of the newest row that
--                                          names one, or null
--    organizations_at_ceiling,             distinct organizations with a
--                                          not_scanned / organization_ceiling
--                                          row (a row with no organization is
--                                          in rows but counted here as none)
--    record_cap_days}                      UTC days touching the window on
--                                          which a daily bound of THE RECORD
--                                          was reached.
--   Never an organization's id or name, and never a row.
--
-- WHO CAN READ AND WRITE
--   - RLS is on with NO policy, and PUBLIC, anon, authenticated and
--     service_role hold NO privilege on the table: the three functions are
--     the only way in (service_role bypasses row security, so the missing
--     grant is what keeps it out). No member, admin or owner of an
--     organization reads a row through any path. No policy is created, so
--     this file takes none of the locks a CREATE POLICY takes (0418's note).
--   - service_role may EXECUTE the three functions; nobody may execute the
--     helper. The grant is the gate: no body names auth.uid, has_org_role,
--     has_permission or is_org_member, so if EXECUTE ever reached
--     authenticated, security_invariants INV-25 would name the function. A
--     second lock that names no gate: each body first reads the role
--     setting (0413's form) and refuses with 42501 (upload_scans_not_allowed)
--     when it is authenticated or anon.
--   Explicit for PUBLIC, anon, authenticated and service_role on every
--   object (apps/web/src/test/migration-grants.ts), the same with and
--   without Supabase's default grants. The ACL texts the post-condition
--   holds:
--     table upload_scans                {postgres=arwdDxtm/postgres}
--     record_upload_scan, upload_scan_summary, purge_upload_scans
--                                       {postgres=X/postgres,service_role=X/postgres}
--     _upload_scan_limits               {postgres=X/postgres}
--
-- DELETIONS. An organization deleted: organization_id is a key with ON
-- DELETE SET NULL, as 0483's held files keep their rows. The scan rows stay
-- (the platform's record of what the scanner said, kept the same 90 days
-- whatever happens to an organization) and name no organization from then
-- on. No column names a person, so an account's deletion changes nothing
-- here.
--
-- LOCKS. The foreign key takes SHARE ROW EXCLUSIVE on public.organizations,
-- held to commit. The prelude takes it at once, NOWAIT, in a bounded retry
-- (0400's pattern, as 0483), so the file never queues for it: a busy table
-- fails the attempt at once, and the next attempt starts 50 to 150 ms later
-- holding nothing; after 40 busy attempts the file raises 55P03 and applies
-- nothing. While it is held (milliseconds, to commit) every write of an
-- organization waits; reads do not. Besides that lock, CREATE TABLE takes
-- ACCESS SHARE on organizations (it conflicts with neither reads nor
-- writes), and a function's creation and its grants take ACCESS SHARE on the
-- rows of the roles they name (it conflicts only with ALTER or DROP of a
-- role). Nothing else that exists is locked: the functions' bodies are not
-- run when they are created, and the comments name only new objects. The
-- preflight and the post-condition read catalogs only.
-- lock_timeout 900ms bounds anything unforeseen. It is a session setting
-- (the CLI batch is not a transaction block, so SET LOCAL would not hold),
-- and the file's last statement resets it, so it does not carry into a later
-- file of the same push.
--
-- ERRORS. 55000 hint upload_scans_preflight: a name this file creates is
-- taken (a second run stops here), or what it relies on is not there;
-- nothing applied. 55P03: public.organizations was busy for every attempt;
-- nothing applied. 55000 hint upload_scans_postcondition: the end state is
-- not the one described here; nothing applied. At run time: 42501
-- upload_scans_not_allowed (the second lock); 55P03 (a lock wait past a
-- function's own 2 s). No function raises for an argument, and none raises
-- 40001 or 40P01 (PostgREST retries those forever; 0367).
--
-- ORDER: after 0487. It reads nothing of 0472 to 0487 and relies only on
-- public.organizations (0001).
--
-- ROLLBACK: not kept in this file.
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '900ms';

-- ═══ 0. Preflight (catalogs only) ═══════════════════════════════════════════
do $upload_scans_preflight$
declare
  v_bad text := '';
  v_org oid := pg_catalog.to_regclass('public.organizations');
  r     record;
begin
  -- The names this file creates are free (a second run stops here).
  if exists (select 1 from pg_catalog.pg_class c
              where c.relnamespace = 'public'::regnamespace and c.relname like 'upload\_scan%')
     or exists (select 1 from pg_catalog.pg_type t
                 where t.typnamespace = 'public'::regnamespace
                   and (t.typname like 'upload\_scan%' or t.typname like '\_upload\_scan%')) then
    v_bad := v_bad || ' a table, index or type name this file creates is taken (or this file already ran);';
  end if;
  if exists (select 1 from pg_catalog.pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and (p.proname like 'upload\_scan%' or p.proname like '\_upload\_scan%'
                     or p.proname in ('record_upload_scan', 'purge_upload_scans'))) then
    v_bad := v_bad || ' a function name this file creates is taken (or this file already ran);';
  end if;

  -- This role owns what it creates, as every function here relies on.
  if current_user <> 'postgres' then
    v_bad := v_bad || pg_catalog.format(' this file runs as %s, not postgres;', current_user);
  end if;

  -- The organizations the key points at: a table owned by postgres with a
  -- uuid primary key on id, and row security not forced, so the record's
  -- read of an organization (as the owner) sees every row.
  if v_org is null then
    v_bad := v_bad || ' public.organizations missing;';
  else
    select c.relkind::text as kind, pg_catalog.pg_get_userbyid(c.relowner) as owner, c.relforcerowsecurity as forced
      into r
      from pg_catalog.pg_class c where c.oid = v_org;
    if r.kind <> 'r' or r.owner <> 'postgres' or r.forced then
      v_bad := v_bad || pg_catalog.format(' public.organizations is not as expected (kind %s, owner %s, forced row security %s);',
                                          r.kind, r.owner, r.forced::text);
    end if;
    if not exists (select 1
                     from pg_catalog.pg_constraint k
                     join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
                    where k.conrelid = v_org and k.contype = 'p' and pg_catalog.cardinality(k.conkey) = 1
                      and a.attname = 'id' and a.atttypid = 'uuid'::regtype) then
      v_bad := v_bad || ' public.organizations has no uuid primary key on id;';
    end if;
  end if;

  -- The roles named in the grants, and what the bodies call.
  if (select pg_catalog.count(*) from pg_catalog.pg_roles ro
       where ro.rolname in ('anon', 'authenticated', 'service_role')) <> 3 then
    v_bad := v_bad || ' a role anon, authenticated or service_role is missing;';
  end if;
  if pg_catalog.to_regprocedure('pg_catalog.pg_input_is_valid(text, text)') is null
     or pg_catalog.to_regprocedure('pg_catalog.date_trunc(text, timestamptz, text)') is null
     or pg_catalog.to_regprocedure('pg_catalog.gen_random_uuid()') is null then
    v_bad := v_bad || ' pg_input_is_valid(text, text), date_trunc(text, timestamptz, text) or gen_random_uuid() missing;';
  end if;

  if v_bad <> '' then
    raise exception 'upload_scans_preflight:%', v_bad
      using errcode = '55000', hint = 'upload_scans_preflight';
  end if;
end
$upload_scans_preflight$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level LOCK
-- TABLE refuses there, as 0373 found); the lock lasts until the batch commits.
do $upload_scans_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organizations in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_catalog.pg_sleep(0.05 + pg_catalog.random() * 0.1);
  end loop;
end
$upload_scans_lock$;

-- ═══ 2. The numbers (private) ═══════════════════════════════════════════════
-- Written here and nowhere else (the size CHECK below repeats
-- max_size_bytes; the test holds them equal). To change one, a later
-- migration replaces this function.
create function public._upload_scan_limits()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{
    "max_size_bytes": 1099511627776,
    "not_scanned_per_day": 2000,
    "scanned_per_day": 1000,
    "keep_days": 90,
    "purge_batch": 5000,
    "summary_max_days": 31,
    "summary_max_rows": 200
  }'::jsonb
$$;

revoke all on function public._upload_scan_limits() from public, anon, authenticated, service_role;

comment on function public._upload_scan_limits() is
  'Private (0488). The upload scan record''s numbers, written here and nowhere else: max_size_bytes 1099511627776 (1 TiB; the size CHECK repeats it), not_scanned_per_day 2000 and scanned_per_day 1000 (rows a UTC day, by kind), keep_days 90 (the security events'' retention), purge_batch 5000, summary_max_days 31, summary_max_rows 200. No API role may execute it.';

-- ═══ 3. The table ═══════════════════════════════════════════════════════════
create table public.upload_scans (
  id               uuid        primary key default gen_random_uuid(),
  recorded_at      timestamptz not null default now(),
  -- Empty when the upload had no organization, and after its deletion.
  organization_id  uuid        references public.organizations(id) on delete set null,
  surface          text        not null,
  size_bytes       bigint      not null,
  verdict          text        not null,
  reason           text,
  signature        text,
  engine           text,
  library_date     timestamptz,
  constraint upload_scans_surface
    check (surface ~ '^[a-z][a-z_]{0,31}$'),
  -- 1 TiB: _upload_scan_limits() max_size_bytes.
  constraint upload_scans_size
    check (size_bytes between 0 and 1099511627776),
  constraint upload_scans_verdict
    check (verdict in ('clean', 'found', 'unscannable', 'not_scanned')),
  constraint upload_scans_reason
    check (reason is null or reason ~ '^[a-z][a-z0-9_]{0,47}$'),
  -- clean and found carry no reason; unscannable and not_scanned always say why.
  constraint upload_scans_reason_by_verdict
    check ((verdict in ('clean', 'found')) = (reason is null)),
  constraint upload_scans_signature
    check (signature is null or signature ~ '^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$'),
  -- found always names its signature, and nothing else names one.
  constraint upload_scans_signature_by_verdict
    check ((verdict = 'found') = (signature is not null)),
  constraint upload_scans_engine
    check (engine is null or engine ~ '^ClamAV [0-9]{1,4}(\.[0-9]{1,6}){1,3}([.-][0-9A-Za-z]{1,16})?$'),
  constraint upload_scans_library_date
    check (library_date is null
           or library_date between '2020-01-01 00:00:00+00'::timestamptz and '2100-01-01 00:00:00+00'::timestamptz)
);

-- The summary's window, the record's daily bounds and the purge, all by time.
create index upload_scans_recorded_at_idx
  on public.upload_scans (recorded_at);

comment on table public.upload_scans is
  'The record of upload scans (0488, security tools part 6 stage 6e-2, record only): one row per stored upload the app sent to the known-malware scanner, or did not send and why. When recorded, the organization (empty when there was none and after its deletion), the upload surface (where in the app the upload was made), the size, the verdict (clean, found, unscannable, not_scanned), its reason, the signature''s name (found only), the engine''s version and the virus library''s date. No column for a file name, a path, a link or content; the signature and reason accept only short words in a fixed character set and are written only by the server, from the scanner''s own answer. RLS on, no policy, no privilege to any API role: record_upload_scan, upload_scan_summary and purge_upload_scans (service_role) are the only way in; no member, admin or owner of an organization reads it. Rows recorded more than 90 days ago are removed by purge_upload_scans.';
comment on column public.upload_scans.organization_id is
  'The organization of the caller''s server-built context when the upload was checked, or none; emptied by the organization''s deletion (ON DELETE SET NULL). Returned by no function.';
comment on column public.upload_scans.surface is
  'The upload surface: where in the app the upload was made, a short lower-case word (the app''s UploadSurface, e.g. item_photo, po_import_file). Never a file name or a path.';
comment on column public.upload_scans.reason is
  'Why: for unscannable the scanner''s reason, for not_scanned why the file was not scanned (e.g. organization_ceiling, global_ceiling, too_large, no_answer, record_invalid); none for clean and found. A short lower-case code.';
comment on column public.upload_scans.signature is
  'The name of the signature the engine matched (e.g. Win.Test.EICAR_HDB-1), only with found. It comes from the engine''s library, never from the uploader.';

-- RLS on and no policy, and no table privilege for any API role. Supabase's
-- default privileges have given anon, authenticated and service_role every
-- privilege on a new public table; the change Supabase set for 2026-10-30
-- (0402's note) takes SELECT, INSERT, UPDATE and DELETE out of them.
-- Everything is revoked from all of them here and nothing is granted back, so
-- the table ends the same under either set of defaults.
alter table public.upload_scans enable row level security;

revoke all on table public.upload_scans from public, anon, authenticated, service_role;

-- ═══ 4. The record (the app's write, service_role) ══════════════════════════
create function public.record_upload_scan(
  p_surface         text,
  p_size_bytes      bigint,
  p_verdict         text,
  p_reason          text,
  p_signature       text,
  p_engine          text,
  p_library_date    text,
  p_organization_id uuid default null
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  v_limits  jsonb := public._upload_scan_limits();
  v_now     timestamptz := pg_catalog.now();
  v_verdict text := p_verdict;
  v_reason  text := p_reason;
  v_sig     text := p_signature;
  v_engine  text;
  v_library timestamptz;
  v_org     uuid;
  v_rows    bigint;
begin
  -- The grant is the gate: service_role only. This second lock names no
  -- gate: the role setting names the caller inside this body too (0413).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'upload_scans_not_allowed' using errcode = '42501', hint = 'upload_scans_not_allowed';
  end if;

  -- Required: the surface and the size, each by the table's rule. Refused
  -- cleanly; nothing is written.
  if p_surface is null or p_surface !~ '^[a-z][a-z_]{0,31}$'
     or p_size_bytes is null or p_size_bytes < 0 or p_size_bytes > (v_limits ->> 'max_size_bytes')::bigint then
    return false;
  end if;

  -- The verdict, its reason and its signature, as sent only when they fit
  -- together by the table's rules; anything else is not_scanned with the
  -- fixed reason record_invalid (never clean by default).
  if not coalesce(case v_verdict
                    when 'clean'       then v_reason is null and v_sig is null
                    when 'found'       then v_reason is null and v_sig ~ '^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$'
                    when 'unscannable' then v_reason ~ '^[a-z][a-z0-9_]{0,47}$' and v_sig is null
                    when 'not_scanned' then v_reason ~ '^[a-z][a-z0-9_]{0,47}$' and v_sig is null
                  end, false) then
    v_verdict := 'not_scanned';
    v_reason  := 'record_invalid';
    v_sig     := null;
  end if;

  -- Optional, left empty when it breaks its rule.
  if p_engine ~ '^ClamAV [0-9]{1,4}(\.[0-9]{1,6}){1,3}([.-][0-9A-Za-z]{1,16})?$' then
    v_engine := p_engine;
  end if;
  -- The library date: exactly the scanner's form, a real date (the cast is
  -- inside the IF, after pg_input_is_valid, so no input makes it raise),
  -- from 2020-01-01 to two days after now.
  if p_library_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
     and pg_catalog.pg_input_is_valid(p_library_date, 'timestamptz') then
    v_library := p_library_date::timestamptz;
    if v_library < '2020-01-01 00:00:00+00'::timestamptz or v_library > v_now + interval '2 days' then
      v_library := null;
    end if;
  end if;
  -- The organization, when it exists. FOR KEY SHARE is the lock the insert's
  -- own foreign key check takes a moment later: taken here, the organization
  -- cannot be deleted between this read and the insert. SKIP LOCKED: an
  -- organization being deleted (or having its id changed) right now is
  -- stored as none, and this call never waits on that transaction.
  if p_organization_id is not null then
    select o.id into v_org
      from public.organizations o
     where o.id = p_organization_id
       for key share skip locked;
  end if;

  -- The day's bound for this kind of row (no lock: see the header).
  select pg_catalog.count(*) into v_rows
    from public.upload_scans s
   where s.recorded_at >= pg_catalog.date_trunc('day', v_now, 'UTC')
     and (s.verdict = 'not_scanned') = (v_verdict = 'not_scanned');
  if v_rows >= (v_limits ->> case when v_verdict = 'not_scanned' then 'not_scanned_per_day'
                                  else 'scanned_per_day' end)::bigint then
    return false;
  end if;

  insert into public.upload_scans
    (organization_id, surface, size_bytes, verdict, reason, signature, engine, library_date)
  values
    (v_org, p_surface, p_size_bytes, v_verdict, v_reason, v_sig, v_engine, v_library);
  return true;
end;
$$;

-- Supabase's default privileges grant EXECUTE on a new public function to
-- anon, authenticated and service_role, and Postgres grants it to PUBLIC.
revoke all on function public.record_upload_scan(text, bigint, text, text, text, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.record_upload_scan(text, bigint, text, text, text, text, text, uuid) to service_role;

comment on function public.record_upload_scan(text, bigint, text, text, text, text, text, uuid) is
  'Records one upload scan (0488). Required: p_surface (^[a-z][a-z_]{0,31}$) and p_size_bytes (0 to 1 TiB); else false and nothing written. The verdict (clean, found, unscannable, not_scanned) with p_reason and p_signature is stored as sent only when they fit together (clean: neither; found: a signature name, no reason; unscannable and not_scanned: a reason, no signature); anything else is stored as not_scanned / record_invalid. p_engine (ClamAV x.y.z), p_library_date (YYYY-MM-DDTHH:MM:SSZ, a real date from 2020 to two days ahead) and p_organization_id (an organization that exists and is not being deleted) are left empty when they break their rule. Per UTC day at most 2,000 not_scanned rows and 1,000 other rows, then false. Never raises for an argument. Returns true when the row was written. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ═══ 5. The summary (the console's card, service_role) ══════════════════════
create function public.upload_scan_summary(p_days integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '2s'
set timezone = 'UTC'
as $$
declare
  v_limits jsonb := public._upload_scan_limits();
  v_days   integer;
  v_since  timestamptz;
  v_answer jsonb;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'upload_scans_not_allowed' using errcode = '42501', hint = 'upload_scans_not_allowed';
  end if;

  v_days  := least(greatest(coalesce(p_days, 1), 1), (v_limits ->> 'summary_max_days')::integer);
  v_since := pg_catalog.now() - pg_catalog.make_interval(days => v_days);

  with w as (
    select s.recorded_at, s.organization_id, s.verdict, s.reason, s.engine, s.library_date
      from public.upload_scans s
     where s.recorded_at >= v_since
  ),
  grouped as (
    select w.verdict, w.reason, pg_catalog.count(*) as n
      from w
     group by w.verdict, w.reason
  ),
  days as (
    select pg_catalog.count(*) filter (where s.verdict = 'not_scanned') as not_scanned,
           pg_catalog.count(*) filter (where s.verdict <> 'not_scanned') as scanned
      from public.upload_scans s
     where s.recorded_at >= pg_catalog.date_trunc('day', v_since, 'UTC')
     group by pg_catalog.date_trunc('day', s.recorded_at, 'UTC')
  )
  select pg_catalog.jsonb_build_object(
           'days', v_days,
           'since', v_since,
           'verdicts', pg_catalog.jsonb_build_object(
             'clean',       (select pg_catalog.count(*) from w where w.verdict = 'clean'),
             'found',       (select pg_catalog.count(*) from w where w.verdict = 'found'),
             'unscannable', (select pg_catalog.count(*) from w where w.verdict = 'unscannable'),
             'not_scanned', (select pg_catalog.count(*) from w where w.verdict = 'not_scanned')),
           'rows', coalesce((
             select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('verdict', g.verdict, 'reason', g.reason,
                                                                       'count', g.n)
                                         order by g.o, g.n desc, g.reason)
               from (select grouped.verdict, grouped.reason, grouped.n,
                            pg_catalog.array_position(array['clean', 'found', 'unscannable', 'not_scanned'],
                                                      grouped.verdict) as o
                       from grouped
                      order by o, n desc, reason
                      limit (v_limits ->> 'summary_max_rows')::integer) g), pg_catalog.jsonb_build_array()),
           'newest_library_date', (select pg_catalog.max(w.library_date) from w),
           'newest_engine', (select w.engine from w where w.engine is not null
                              order by w.recorded_at desc, w.engine desc limit 1),
           'organizations_at_ceiling', (select pg_catalog.count(distinct w.organization_id) from w
                                         where w.verdict = 'not_scanned' and w.reason = 'organization_ceiling'),
           'record_cap_days', (select pg_catalog.count(*) from days
                                where days.not_scanned >= (v_limits ->> 'not_scanned_per_day')::bigint
                                   or days.scanned >= (v_limits ->> 'scanned_per_day')::bigint))
    into v_answer;
  return v_answer;
end;
$$;

revoke all on function public.upload_scan_summary(integer) from public, anon, authenticated, service_role;
grant execute on function public.upload_scan_summary(integer) to service_role;

comment on function public.upload_scan_summary(integer) is
  'The platform console''s upload scan card (0488). Over the rows recorded in the last p_days days (clamped to 1..31; null is 1): {days, since, verdicts {clean, found, unscannable, not_scanned} (exact counts), rows [{verdict, reason, count}] (by verdict and reason, reason null for clean and found; at most 200, most first within each verdict), newest_library_date, newest_engine (of the newest row that names one), organizations_at_ceiling (distinct organizations with a not_scanned / organization_ceiling row), record_cap_days (UTC days touching the window on which a daily bound of the record was reached)}. Never an organization''s id or name, never a row. Reads only. service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ═══ 6. Retention (the existing scheduled job, service_role) ════════════════
create function public.purge_upload_scans()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  v_limits  jsonb := public._upload_scan_limits();
  v_deleted integer;
begin
  -- The grant is the gate: service_role only (the second lock, as above).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'upload_scans_not_allowed' using errcode = '42501', hint = 'upload_scans_not_allowed';
  end if;

  with doomed as (
    select s.id
      from public.upload_scans s
     where s.recorded_at < pg_catalog.now() - pg_catalog.make_interval(days => (v_limits ->> 'keep_days')::integer)
     order by s.recorded_at
     limit (v_limits ->> 'purge_batch')::integer
  )
  delete from public.upload_scans s using doomed d where s.id = d.id;
  get diagnostics v_deleted = row_count;

  return pg_catalog.jsonb_build_object('deleted', v_deleted);
end;
$$;

revoke all on function public.purge_upload_scans() from public, anon, authenticated, service_role;
grant execute on function public.purge_upload_scans() to service_role;

comment on function public.purge_upload_scans() is
  'Deletes upload_scans rows recorded more than 90 days ago (the security events'' retention), oldest first, at most 5,000 a call (0488). Returns {deleted}; the scheduled retention job (security-events-retention) calls it until that is under 5,000. A lock wait ends after 2 s (55P03). service_role only: the grant is the whole control; called as authenticated or anon it raises 42501.';

-- ═══ 7. Post-condition (catalogs only) ══════════════════════════════════════
do $upload_scans_postcondition$
declare
  v_tbl oid := 'public.upload_scans'::regclass;
  v_bad text := '';
  r     record;
begin
  -- The table: owner, kind, row security on and not forced, no policy, no
  -- trigger of its own.
  select c.relkind::text as kind, pg_catalog.pg_get_userbyid(c.relowner) as owner,
         c.relrowsecurity as rls, c.relforcerowsecurity as forced
    into r
    from pg_catalog.pg_class c where c.oid = v_tbl;
  if r.kind <> 'r' or r.owner <> 'postgres' or not r.rls or r.forced then
    v_bad := v_bad || pg_catalog.format(' public.upload_scans is not as described (kind %s, owner %s, row security %s, forced %s);',
                                        r.kind, r.owner, r.rls::text, r.forced::text);
  end if;
  if exists (select 1 from pg_catalog.pg_policy p where p.polrelid = v_tbl) then
    v_bad := v_bad || ' public.upload_scans has a policy;';
  end if;
  if exists (select 1 from pg_catalog.pg_trigger t where t.tgrelid = v_tbl and not t.tgisinternal) then
    v_bad := v_bad || ' public.upload_scans has a trigger;';
  end if;

  -- The columns, exactly: no free text, no jsonb.
  select pg_catalog.string_agg(a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod)
                               || case when a.attnotnull then ' not null' else '' end, ', ' order by a.attnum) as cols
    into r
    from pg_catalog.pg_attribute a
   where a.attrelid = v_tbl and a.attnum > 0 and not a.attisdropped;
  if r.cols is distinct from
     ('id uuid not null, recorded_at timestamp with time zone not null, organization_id uuid, surface text not null, '
      || 'size_bytes bigint not null, verdict text not null, reason text, signature text, engine text, '
      || 'library_date timestamp with time zone') then
    v_bad := v_bad || pg_catalog.format(' public.upload_scans columns are not as described (%s);', r.cols);
  end if;

  -- The constraints, validated, and the key: ON DELETE SET NULL to
  -- organizations(id).
  select pg_catalog.string_agg(k.conname || ':' || k.contype::text || ':' || k.convalidated::text, ', ' order by k.conname) as cons
    into r
    from pg_catalog.pg_constraint k
   where k.conrelid = v_tbl;
  if r.cons is distinct from
     ('upload_scans_engine:c:true, upload_scans_library_date:c:true, upload_scans_organization_id_fkey:f:true, '
      || 'upload_scans_pkey:p:true, upload_scans_reason:c:true, upload_scans_reason_by_verdict:c:true, '
      || 'upload_scans_signature:c:true, upload_scans_signature_by_verdict:c:true, upload_scans_size:c:true, '
      || 'upload_scans_surface:c:true, upload_scans_verdict:c:true') then
    v_bad := v_bad || pg_catalog.format(' public.upload_scans constraints are not as described (%s);', r.cons);
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint k
                  where k.conrelid = v_tbl and k.conname = 'upload_scans_organization_id_fkey'
                    and k.confrelid = 'public.organizations'::regclass and k.confdeltype = 'n'
                    and k.confupdtype = 'a') then
    v_bad := v_bad || ' upload_scans_organization_id_fkey is not ON DELETE SET NULL to public.organizations;';
  end if;

  -- The indexes: the key's and the one by time.
  select pg_catalog.string_agg(pg_catalog.pg_get_indexdef(i.indexrelid), '; ' order by c.relname) as idx
    into r
    from pg_catalog.pg_index i
    join pg_catalog.pg_class c on c.oid = i.indexrelid
   where i.indrelid = v_tbl;
  if r.idx is distinct from
     ('CREATE UNIQUE INDEX upload_scans_pkey ON public.upload_scans USING btree (id); '
      || 'CREATE INDEX upload_scans_recorded_at_idx ON public.upload_scans USING btree (recorded_at)') then
    v_bad := v_bad || pg_catalog.format(' public.upload_scans indexes are not as described (%s);', r.idx);
  end if;

  -- The privileges, exactly: only the owner holds any on the table, and no
  -- column carries one.
  select coalesce(c.relacl::text, 'default') as acl into r from pg_catalog.pg_class c where c.oid = v_tbl;
  if r.acl is distinct from '{postgres=arwdDxtm/postgres}' then
    v_bad := v_bad || pg_catalog.format(' public.upload_scans table privileges are not as described (%s);', r.acl);
  end if;
  if exists (select 1 from pg_catalog.pg_attribute a
              where a.attrelid = v_tbl and a.attnum > 0 and a.attacl is not null) then
    v_bad := v_bad || ' public.upload_scans has a column-level privilege;';
  end if;

  -- The functions: exactly these four named upload_scan* in public, each
  -- owned by postgres with its settings, volatility and ACL.
  select pg_catalog.string_agg(p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')'
                               || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':'
                               || pg_catalog.pg_get_userbyid(p.proowner) || ':'
                               || coalesce(pg_catalog.array_to_string(p.proconfig, ','), '-') || ':'
                               || coalesce(p.proacl::text, 'default'), ' | ' order by p.proname) as fns
    into r
    from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and (p.proname like 'upload\_scan%' or p.proname like '\_upload\_scan%'
          or p.proname in ('record_upload_scan', 'purge_upload_scans'));
  if r.fns is distinct from
     ('_upload_scan_limits():false:i:postgres:search_path="":{postgres=X/postgres}'
      || ' | purge_upload_scans():true:v:postgres:search_path="",lock_timeout=2s:{postgres=X/postgres,service_role=X/postgres}'
      || ' | record_upload_scan(p_surface text, p_size_bytes bigint, p_verdict text, p_reason text, p_signature text, '
      || 'p_engine text, p_library_date text, p_organization_id uuid):true:v:postgres:search_path="",lock_timeout=2s,TimeZone=UTC:'
      || '{postgres=X/postgres,service_role=X/postgres}'
      || ' | upload_scan_summary(p_days integer):true:s:postgres:search_path="",lock_timeout=2s,TimeZone=UTC:'
      || '{postgres=X/postgres,service_role=X/postgres}') then
    v_bad := v_bad || pg_catalog.format(' the upload scan functions are not as described (%s);', r.fns);
  end if;

  -- Who may do what, as Postgres answers it.
  if pg_catalog.has_table_privilege('anon', v_tbl, 'select') or pg_catalog.has_table_privilege('anon', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('anon', v_tbl, 'update') or pg_catalog.has_table_privilege('anon', v_tbl, 'delete')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'select') or pg_catalog.has_table_privilege('authenticated', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'update') or pg_catalog.has_table_privilege('authenticated', v_tbl, 'delete')
     or pg_catalog.has_table_privilege('service_role', v_tbl, 'select') or pg_catalog.has_table_privilege('service_role', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('service_role', v_tbl, 'update') or pg_catalog.has_table_privilege('service_role', v_tbl, 'delete')
     or pg_catalog.has_table_privilege('public', v_tbl, 'select') or pg_catalog.has_table_privilege('public', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('public', v_tbl, 'update') or pg_catalog.has_table_privilege('public', v_tbl, 'delete')
     or pg_catalog.has_any_column_privilege('anon', v_tbl, 'select')
     or pg_catalog.has_any_column_privilege('authenticated', v_tbl, 'select')
     or pg_catalog.has_any_column_privilege('service_role', v_tbl, 'select') then
    v_bad := v_bad || ' an API role or PUBLIC holds a privilege on public.upload_scans;';
  end if;

  if v_bad <> '' then
    raise exception 'upload_scans_postcondition:%', v_bad
      using errcode = '55000', hint = 'upload_scans_postcondition';
  end if;
end
$upload_scans_postcondition$;

-- Who may call the functions (no catalog read here).
do $upload_scans_postcondition_calls$
declare
  v_bad text := '';
  v_fn  regprocedure;
begin
  foreach v_fn in array array[
    'public.record_upload_scan(text, bigint, text, text, text, text, text, uuid)'::regprocedure,
    'public.upload_scan_summary(integer)'::regprocedure,
    'public.purge_upload_scans()'::regprocedure]
  loop
    if not pg_catalog.has_function_privilege('service_role', v_fn, 'execute')
       or pg_catalog.has_function_privilege('authenticated', v_fn, 'execute')
       or pg_catalog.has_function_privilege('anon', v_fn, 'execute')
       or pg_catalog.has_function_privilege('public', v_fn, 'execute') then
      v_bad := v_bad || pg_catalog.format(' %s is not service_role only;', v_fn);
    end if;
  end loop;
  v_fn := 'public._upload_scan_limits()'::regprocedure;
  if pg_catalog.has_function_privilege('service_role', v_fn, 'execute')
     or pg_catalog.has_function_privilege('authenticated', v_fn, 'execute')
     or pg_catalog.has_function_privilege('anon', v_fn, 'execute')
     or pg_catalog.has_function_privilege('public', v_fn, 'execute') then
    v_bad := v_bad || ' _upload_scan_limits() is executable by an API role;';
  end if;

  if v_bad <> '' then
    raise exception 'upload_scans_postcondition:%', v_bad
      using errcode = '55000', hint = 'upload_scans_postcondition';
  end if;
end
$upload_scans_postcondition_calls$;

-- The session's lock_timeout back to the default, so it does not carry into a
-- later file of the same push.
reset lock_timeout;
