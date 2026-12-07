-- 0489_sign_in_network_list.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- A sign-in from an address on the published list of anonymizing-network
-- exits, stages 1 and 2 together (record only). Three parts:
--   - a stored copy of the list, one row, so only the daily cron reads the
--     list's source and every server instance reads this copy;
--   - the attack map's count of the new security event reason
--     (sign_in_tor_exit), which is written once in each organization of one
--     account, like the three reasons the map already folds;
--   - a mark on a sign-in alert, so the member and the organization's owners
--     and admins see that the alert's sign-in came from an anonymizing
--     network. The mark decorates an alert written anyway (a new device or a
--     new country); it never makes an alert on its own.
-- Nothing reads or writes the new table or column until the web release
-- that follows; that release also runs before this file is applied (below).
-- This file's number is in its name, its test's name and labels, and the
-- manifest entry in scripts/security-test.sh.
--
-- WHAT IT ADDS AND CHANGES (tier B: one new table, one new column with a
-- constant default, three functions replaced with the same signature, two
-- read functions dropped and created again with one more column. No stored
-- row changes; no policy, trigger or index is added or changed.)
--   1. public.sign_in_network_list. One row (id is true, and only true): the
--      list's addresses as text, one per line (at most 1,000,000 bytes), how
--      many there are (200 to 20,000, the web's own parse limits), when the
--      cron fetched them, and when the row was written. Row security on, NO
--      policy. PUBLIC, anon and authenticated hold nothing; service_role
--      holds SELECT, INSERT and UPDATE (the cron's upsert and every
--      instance's read, both with the service-role client). No DELETE.
--   2. public.sign_in_alerts.anonymizing_network boolean NOT NULL DEFAULT
--      false. Written only by the app's existing service-role insert
--      (lib/auth/login-device.ts insertAlertRow), which sets it to true only
--      when the sign-in's address is on the stored list. The table's checks
--      are unchanged: an alert still needs new_device or new_country. A
--      constant default adds the column without rewriting the table.
--   3. public._security_map_units(timestamptz, timestamptz, boolean),
--      replaced with 0478's body word for word except one list:
--      c_folded_reasons gains 'sign_in_tor_exit', so one such sign-in in an
--      account of several organizations is one unit on the map, not one per
--      organization. Same signature, result, settings, owner and (empty)
--      grants: CREATE OR REPLACE keeps the ACL. The console's copy of the
--      list (packages/core security-map.ts SECURITY_MAP_FOLDED_REASONS) and
--      the pins of 0478's test change with it.
--   4. public.my_sign_in_alerts() and
--      public.sign_in_alerts_for_organization(uuid, integer): the same
--      arguments, gate, rows and order as 0474, and one more column at the
--      END of each result, anonymizing_network. A function's result columns
--      cannot be changed in place, so each is dropped and created again in
--      this file, with 0474's grants and comments (each extended by one
--      sentence). The bodies are 0474's word for word but for the one column
--      read and returned.
--   5. public.security_events_for_organization(uuid, integer) and
--      public.security_event_totals_for_organization(uuid, timestamptz,
--      timestamptz), replaced with 0472's bodies word for word and one more
--      condition each: they return the organization's security events other
--      than the reasons read on the platform console only
--      (upload_not_fully_checked, sign_in_tor_exit; packages/core
--      SECURITY_EVENT_CONSOLE_ONLY_REASONS, which a web test holds equal to
--      the list here). Same signatures, results, settings, owner and grants;
--      each comment gains one sentence.
--
-- PREVIOUS BODIES: the preflight holds md5(prosrc) of every function this
-- file replaces or drops to the newest earlier definition (0472, 0474, 0478),
-- as 0482 does, so a body changed by another file is never replaced unseen.
--
-- WHO CAN READ AND WRITE
--   - sign_in_network_list: no API role but service_role reaches it, and
--     service_role only reads, inserts and updates. Nothing a member does
--     reaches it.
--   - sign_in_alerts.anonymizing_network: the table's privileges are
--     unchanged (0474: RLS on, no policy, service_role only), so only the
--     server writes it. A member reads it on their own alerts through
--     my_sign_in_alerts(), and an organization's owners and admins on their
--     members' alerts through sign_in_alerts_for_organization, behind the
--     same gates as every other column those functions return.
--   - The two read functions keep 0474's grants exactly: EXECUTE for
--     authenticated only, revoked from PUBLIC, anon and service_role by name.
--     Their gates are in their bodies (security_invariants INV-25 reads them
--     there), unchanged.
--   - _security_map_units: no role holds EXECUTE (unchanged).
--   Explicit for all three API roles (apps/web/src/test/migration-grants.ts).
--   The ACL texts the post-condition holds:
--     table sign_in_network_list   {postgres=arwdDxtm/postgres,service_role=arw/postgres}
--     my_sign_in_alerts, sign_in_alerts_for_organization
--                                  {postgres=X/postgres,authenticated=X/postgres}
--     _security_map_units          {postgres=X/postgres}
--
-- BOTH ORDERS OF RELEASE
--   - This file first, the web after: the old web inserts alerts without the
--     new column (it defaults to false), calls the two read functions with
--     the same arguments and ignores the extra column, and never names the
--     new table. The map counts sign_in_tor_exit as folded from this moment,
--     whichever web is live.
--   - The web first, this file after: the new web treats a missing table as
--     "no stored copy" (every sign-in unknown; the cron answers no_store),
--     writes an alert without the mark when the column is missing (it tries
--     once with it, and once more without it on the missing-column answer),
--     and reads the mark as false when the read functions do not return it.
--
-- LOCKS
--   - The new column takes ACCESS EXCLUSIVE on public.sign_in_alerts until
--     commit (no rewrite: the default is a constant). The prelude takes that
--     lock at once, NOWAIT, in a bounded retry (0400's pattern, as 0488), so
--     the file never queues for it: a busy table fails the attempt at once,
--     and the next attempt starts 50 to 150 ms later holding nothing; after
--     40 busy attempts the file raises 55P03 and applies nothing. While it is
--     held (milliseconds, to commit) the alert insert of a sign-in that is
--     new, a "This was me" or "This was not me", the two read functions and
--     the alert purge wait; the sign-in itself does not (the alert is
--     written after the response).
--   - The new table has no foreign key and locks nothing that exists.
--   - Dropping and creating the read functions and replacing the map's
--     function lock only those functions; plpgsql bodies are not resolved
--     when created, so no table they name is locked. The grants take ACCESS
--     SHARE on the rows of the roles they name.
--   - lock_timeout 900ms bounds anything unforeseen. It is a session setting
--     (the CLI batch is not a transaction block, so SET LOCAL would not
--     hold), and the file's last statement resets it.
--
-- ERRORS. 55000 hint sign_in_network_list_preflight: a name this file
-- creates is taken (a second run stops here), or what it changes is not as
-- 0474 and 0478 left it; nothing applied. 55P03: public.sign_in_alerts was
-- busy for every attempt; nothing applied. 55000 hint
-- sign_in_network_list_postcondition: the end state is not the one described
-- here; nothing applied.
--
-- ORDER: after 0474 (sign_in_alerts and its reads), 0478 (the map's units)
-- and 0480 (which calls the units; its preflight reads the same signature
-- and result, both unchanged).
--
-- ROLLBACK: kept with the rollout kit, not in this file (it drops the table
-- and the column and puts back 0474's read functions and 0478's units body).
-- ─────────────────────────────────────────────────────────────────────────────

set lock_timeout = '900ms';

-- ═══ 0. Preflight (catalogs only) ═══════════════════════════════════════════
do $sign_in_network_list_preflight$
declare
  v_bad    text := '';
  v_alerts oid := pg_catalog.to_regclass('public.sign_in_alerts');
  r        record;
begin
  -- The names this file creates are free (a second run stops here).
  if exists (select 1 from pg_catalog.pg_class c
              where c.relnamespace = 'public'::regnamespace and c.relname like 'sign\_in\_network\_list%')
     or exists (select 1 from pg_catalog.pg_type t
                 where t.typnamespace = 'public'::regnamespace and t.typname like 'sign\_in\_network\_list%') then
    v_bad := v_bad || ' a table, index or type name this file creates is taken (or this file already ran);';
  end if;

  if current_user <> 'postgres' then
    v_bad := v_bad || pg_catalog.format(' this file runs as %s, not postgres;', current_user);
  end if;

  -- sign_in_alerts as 0474 left it: owned by postgres, row security on and
  -- not forced, no policy, and no column named as the new one.
  if v_alerts is null then
    v_bad := v_bad || ' public.sign_in_alerts missing;';
  else
    select c.relkind::text as kind, pg_catalog.pg_get_userbyid(c.relowner) as owner,
           c.relrowsecurity as rls, c.relforcerowsecurity as forced
      into r
      from pg_catalog.pg_class c where c.oid = v_alerts;
    if r.kind <> 'r' or r.owner <> 'postgres' or not r.rls or r.forced then
      v_bad := v_bad || pg_catalog.format(' public.sign_in_alerts is not as expected (kind %s, owner %s, row security %s, forced %s);',
                                          r.kind, r.owner, r.rls, r.forced);
    end if;
    if exists (select 1 from pg_catalog.pg_policy p where p.polrelid = v_alerts) then
      v_bad := v_bad || ' public.sign_in_alerts has a policy;';
    end if;
    if exists (select 1 from pg_catalog.pg_attribute a
                where a.attrelid = v_alerts and a.attname = 'anonymizing_network') then
      v_bad := v_bad || ' public.sign_in_alerts already has anonymizing_network (or this file already ran);';
    end if;
  end if;

  -- The two read functions as 0474 made them: same arguments and result
  -- columns, SECURITY DEFINER, owned by postgres.
  if pg_catalog.to_regprocedure('public.my_sign_in_alerts()') is null
     or pg_catalog.to_regprocedure('public.sign_in_alerts_for_organization(uuid, integer)') is null then
    v_bad := v_bad || ' a read function of 0474 is missing;';
  else
    select pg_catalog.string_agg(p.proname || ':' || p.prosecdef::text || ':' || pg_catalog.pg_get_userbyid(p.proowner)
                                 || ':' || pg_catalog.array_to_string(p.proargnames, ','), ' | ' order by p.proname) as fns
      into r
      from pg_catalog.pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('my_sign_in_alerts', 'sign_in_alerts_for_organization');
    if r.fns is distinct from
       ('my_sign_in_alerts:true:postgres:id,session_id,new_device,new_country,client,device_label,country,city,status,created_at'
        || ' | sign_in_alerts_for_organization:true:postgres:p_organization_id,p_limit,id,user_id,full_name,email,new_device,'
        || 'new_country,client,device_family,country,city,status,resolved_at,created_at') then
      v_bad := v_bad || pg_catalog.format(' the read functions are not 0474''s (%s);', r.fns);
    end if;
  end if;

  -- The map's units as 0478 left them: the signature and result 0480 reads,
  -- and the folded list this file extends.
  if pg_catalog.to_regprocedure('public._security_map_units(timestamptz, timestamptz, boolean)') is null then
    v_bad := v_bad || ' 0478''s _security_map_units is missing;';
  elsif (select p.prosrc !~ $re$c_folded_reasons\s+constant text\[\] := array\['sign_in_new_country', 'sign_in_not_me', 'sign_in_alerts_held'\];$re$
           from pg_catalog.pg_proc p
          where p.oid = 'public._security_map_units(timestamptz, timestamptz, boolean)'::regprocedure) then
    v_bad := v_bad || ' _security_map_units does not hold 0478''s folded list;';
  end if;

  -- Every function this file replaces or drops, by md5(prosrc) of its newest
  -- earlier body (0482's form): SECURITY DEFINER or not, owned by postgres.
  for r in
    select v.sig, v.want_src, v.want_secdef, p.oid as poid, pg_catalog.md5(p.prosrc) as got_src,
           p.prosecdef as got_secdef, pg_catalog.pg_get_userbyid(p.proowner) as got_owner
      from (values
        ('public.security_events_for_organization(uuid,integer)',                              '4a2a5fe6b5e245331d37f8d4ea06a495', true),
        ('public.security_event_totals_for_organization(uuid,timestamptz,timestamptz)',        'f304e1037ee85310d45a93fff782f05f', true),
        ('public.my_sign_in_alerts()',                                                         'c9da17e9fca08715ad3d69c6a1e410ff', true),
        ('public.sign_in_alerts_for_organization(uuid,integer)',                               'd22a0eb5422a79b72f7892121bd91bfc', true),
        ('public._security_map_units(timestamptz,timestamptz,boolean)',                        '996acb1615a9c90f519cf9995ae88894', false)
      ) v(sig, want_src, want_secdef)
      left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || pg_catalog.format(' %s missing;', r.sig);
    elsif r.got_src <> r.want_src or r.got_secdef <> r.want_secdef or r.got_owner <> 'postgres' then
      v_bad := v_bad || pg_catalog.format(' %s drifted (md5 %s, definer %s, owner %s);',
                                          r.sig, r.got_src, r.got_secdef, r.got_owner);
    end if;
  end loop;

  if (select pg_catalog.count(*) from pg_catalog.pg_roles ro
       where ro.rolname in ('anon', 'authenticated', 'service_role')) <> 3 then
    v_bad := v_bad || ' a role anon, authenticated or service_role is missing;';
  end if;

  if v_bad <> '' then
    raise exception 'sign_in_network_list_preflight:%', v_bad
      using errcode = '55000', hint = 'sign_in_network_list_preflight';
  end if;
end
$sign_in_network_list_preflight$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level LOCK
-- TABLE refuses there, as 0373 found); the lock lasts until the batch commits.
do $sign_in_network_list_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.sign_in_alerts in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_catalog.pg_sleep(0.05 + pg_catalog.random() * 0.1);
  end loop;
end
$sign_in_network_list_lock$;

-- ═══ 2. The stored copy of the list ═════════════════════════════════════════
create table public.sign_in_network_list (
  -- One row: the key is true and nothing else.
  id          boolean     primary key default true,
  addresses   text        not null,
  entries     integer     not null,
  fetched_at  timestamptz not null,
  updated_at  timestamptz not null default now(),
  constraint sign_in_network_list_one_row
    check (id),
  constraint sign_in_network_list_addresses_size
    check (pg_catalog.octet_length(addresses) <= 1000000),
  -- The web's own parse limits (EXIT_LIST_MIN_ENTRIES, EXIT_LIST_MAX_ENTRIES).
  constraint sign_in_network_list_entries
    check (entries between 200 and 20000)
);

comment on table public.sign_in_network_list is
  'One row: the latest copy of a published list of network exit addresses (one per line), how many it holds, when the daily cron fetched it and when the row was written. The cron writes it with the service-role client after checking the list; server instances read it with the service-role client and check it again. No API role but service_role reaches it.';

-- RLS on and no policy: no API role but service_role (which bypasses row
-- security) reads a row. No policy is created, so this file takes none of
-- the locks a CREATE POLICY takes (0418's note).
alter table public.sign_in_network_list enable row level security;

-- Explicit for every API role (0402's rule), the same with and without
-- Supabase's default grants: everything revoked, then service_role gets the
-- three it uses back by name. No DELETE: the row is replaced, never removed.
revoke all on table public.sign_in_network_list from public, anon, authenticated, service_role;
grant select, insert, update on table public.sign_in_network_list to service_role;

-- ═══ 3. The alert's mark ════════════════════════════════════════════════════
alter table public.sign_in_alerts
  add column anonymizing_network boolean not null default false;

comment on column public.sign_in_alerts.anonymizing_network is
  'True when the sign-in''s address was on the stored list of anonymizing-network exits (public.sign_in_network_list) when the alert was written. Set only by the app''s service-role insert; it marks an alert written for a new device or a new country and never makes one. Returned by my_sign_in_alerts() and sign_in_alerts_for_organization.';

-- ═══ 4. The map's units: 0478's body, one list longer ═══════════════════════
create or replace function public._security_map_units(p_from timestamptz, p_to timestamptz, p_flagged_only boolean)
returns table (
  minute           timestamptz,
  category         text,
  outcome          text,
  reason           text,
  source           text,
  country          text,
  city             text,
  organization_id  uuid,
  organizations    integer,
  events           integer,
  at_least         boolean,
  kind             text,
  late             boolean
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- THE FOUR LISTS. Written here and nowhere else in the database; the
  -- console's code keeps a copy of each, and this file's test holds the
  -- lists below to the letter.
  -- Reasons recorded once in each organization of one account
  -- (apps/web/src/server/security/sign-in-alert-events.ts): one unit
  -- whatever the organizations, counted as a floor (below).
  c_folded_reasons  constant text[] := array['sign_in_new_country', 'sign_in_not_me', 'sign_in_alerts_held', 'sign_in_tor_exit'];
  -- Reasons whose number is, or in some hours is, a count of other rows of
  -- the record (apps/web/src/server/security/auth-logs.ts: "TOTALS THAT ARE
  -- NOT WHOLE"; and the two counts of our server's form, from which the
  -- rows past a cap are never taken off): kept out of every total and
  -- listed apart.
  c_tally_reasons   constant text[] := array['too_many_forms_to_count', 'unrecorded_server_form_password', 'unrecorded_server_form_code'];
  -- Reasons of the rows that stand for events past a cap (0472's minute
  -- caps; the recorder's buffer; the hourly reader's remainder): counted,
  -- with no place.
  c_flood_reasons   constant text[] := array['over_minute_cap', 'over_buffer_cap', 'auth_log_over_cap'];
  -- Sources whose rows can be added up to hours after their minute (the
  -- hourly reader of the sign-in service's log).
  c_late_sources    constant text[] := array['phone', 'api'];
  -- The most rows one sign-in writes of a folded reason: one in each of at
  -- most 5 organizations (MAX_ORGANIZATIONS in sign-in-alert-events.ts),
  -- each adding 1 to its row's count (recordSecurityEvent in events.ts). So
  -- rows whose counts add up to S stand for at least S / 5 sign-ins.
  c_rows_per_sign_in constant numeric := 5;
begin
  -- No role holds EXECUTE on this function. It carries the lock of the
  -- public read as well, which names no gate (0413).
  if coalesce(pg_catalog.current_setting('role', true), 'none') in ('authenticated', 'anon') then
    raise exception 'platform_security_map_not_allowed' using errcode = '42501';
  end if;

  -- A row is in the window when its minute starts at or after p_from and
  -- before p_to. The rows of every other reason, each as it is; then the
  -- rows of the first list, taken together by minute and place.
  return query
    select s.minute, s.category, s.outcome, s.reason, s.source,
           case when s.reason = any (c_flood_reasons) then null else s.country end,
           case when s.reason = any (c_flood_reasons) then null else s.city end,
           s.organization_id,
           case when s.organization_id is null then 0 else 1 end,
           s.event_count,
           false,
           case when s.reason = any (c_tally_reasons) then 'tally'
                when s.reason = any (c_flood_reasons) then 'flood'
                else 'event' end,
           (s.source = any (c_late_sources))
      from public.security_events s
     where s.minute >= p_from
       and s.minute < p_to
       and s.reason <> all (c_folded_reasons)
       and (s.outcome = 'flagged' or not p_flagged_only)
    union all
    select f.minute, f.category, f.outcome, f.reason, f.source, f.country, f.city,
           -- The one organization its rows name, or none when they name
           -- several (the record keeps one row for each organization).
           case when pg_catalog.count(f.organization_id) = 1
                then pg_catalog.min(f.organization_id::text)::uuid end,
           pg_catalog.count(f.organization_id)::integer,
           -- A floor: the largest count among the rows, or a fifth of their
           -- sum rounded up when that is more (never their sum). Held to
           -- the writer's own ceiling on a count (0472).
           least(greatest(pg_catalog.max(f.event_count)::numeric,
                          pg_catalog.ceil(pg_catalog.sum(f.event_count) / c_rows_per_sign_in)),
                 2000000000)::integer,
           -- Two rows or more can be more sign-ins than the floor says.
           pg_catalog.count(*) > 1,
           'event',
           (f.source = any (c_late_sources))
      from public.security_events f
     where f.minute >= p_from
       and f.minute < p_to
       and f.reason = any (c_folded_reasons)
       and (f.outcome = 'flagged' or not p_flagged_only)
     group by f.minute, f.category, f.outcome, f.reason, f.source, f.country, f.city;
end;
$$;

comment on function public._security_map_units(timestamptz, timestamptz, boolean) is
  'Private. The counting rules of the platform console''s attack map, written once. One row per unit of the window (security_events rows whose minute starts at or after p_from and before p_to; only the flagged ones when p_flagged_only). A unit is a row as it is, with events its count; except that the rows of a reason recorded once in each organization of one account (sign_in_new_country, sign_in_not_me, sign_in_alerts_held, sign_in_tor_exit) that share minute, category, outcome, source, country and city are one unit whatever the organizations, counted as a floor: the largest count among those rows, or a fifth of their sum rounded up when that is more (one sign-in writes at most 5 such rows); at_least is true when such a unit is made of two rows or more, organizations says how many organizations its rows name, and organization_id is set when that is one. kind is tally for a reason whose number can be a count of other rows (too_many_forms_to_count, unrecorded_server_form_password, unrecorded_server_form_code), flood for a row that stands for events past a cap (over_minute_cap, over_buffer_cap, auth_log_over_cap; never a country or city), else event. late is true when the source is phone or api. SECURITY INVOKER; called only by platform_security_map, as its owner. No API role may call it; called as authenticated or anon it raises 42501.';

-- ═══ 5. The two reads, one column longer ════════════════════════════════════
drop function public.my_sign_in_alerts();

create function public.my_sign_in_alerts()
returns table (
  id                   uuid,
  session_id           uuid,
  new_device           boolean,
  new_country          boolean,
  client               text,
  device_label         text,
  country              text,
  city                 text,
  status               text,
  created_at           timestamptz,
  anonymizing_network  boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  -- The gate, in this body (security_invariants INV-25 reads it here): the
  -- signed-in account, and only its own rows.
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'sign_in_alerts_not_allowed' using errcode = '42501';
  end if;
  -- A disabled account is closed (0310): the same mark has_org_role reads.
  -- Before the authenticator gate, so a disabled caller learns nothing from
  -- its hint.
  if exists (select 1 from public.user_profiles up
              where up.id = v_uid and up.disabled_at is not null) then
    raise exception 'sign_in_alerts_not_allowed' using errcode = '42501';
  end if;
  -- The part of the app's authenticator rule that needs no organization, for
  -- a call made straight to the API: an account with a verified
  -- authenticator reads only from a session that holds the second step. No
  -- organization's policy is read: this read is about no organization.
  if exists (select 1 from auth.mfa_factors f
              where f.user_id = v_uid and f.status = 'verified')
     and coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2' then
    raise exception 'aal2_required' using errcode = '42501', hint = 'aal2_required';
  end if;

  return query
    select a.id, a.session_id, a.new_device, a.new_country, a.client,
           a.device_label, a.country, a.city, a.status, a.created_at,
           a.anonymizing_network
      from public.sign_in_alerts a
     where a.user_id = v_uid
       and a.created_at >= pg_catalog.now() - interval '30 days'
     order by a.created_at desc, a.id
     limit 50;
end;
$$;

-- Supabase's default privileges grant EXECUTE on a new public function to
-- anon, authenticated and service_role, and Postgres grants it to PUBLIC.
revoke all on function public.my_sign_in_alerts() from public, anon, authenticated, service_role;
grant execute on function public.my_sign_in_alerts() to authenticated;

comment on function public.my_sign_in_alerts() is
  'The signed-in member''s own sign-in alerts of the last 30 days, newest first, at most 50, with the device as the member sees it: 42501 when nobody is signed in or the account is disabled, and 42501 aal2_required when the account has a verified authenticator and the session does not hold the second step (no organization''s policy is read). The last column says whether the sign-in came from an address on the stored list of anonymizing-network exits (0489).';

drop function public.sign_in_alerts_for_organization(uuid, integer);

create function public.sign_in_alerts_for_organization(
  p_organization_id uuid,
  p_limit integer default 100
)
returns table (
  id                   uuid,
  user_id              uuid,
  full_name            text,
  email                text,
  new_device           boolean,
  new_country          boolean,
  client               text,
  device_family        text,
  country              text,
  city                 text,
  status               text,
  resolved_at          timestamptz,
  created_at           timestamptz,
  anonymizing_network  boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  -- The role gate, in this body (security_invariants INV-25 reads it here);
  -- the check below repeats it and adds the authenticator rule.
  if p_organization_id is null
     or not coalesce(public.has_org_role(p_organization_id, 'admin'), false) then
    raise exception 'sign_in_alerts_not_allowed' using errcode = '42501';
  end if;
  perform public.security_events_reader_check(p_organization_id);

  return query
    select a.id, a.user_id, p.full_name, p.email::text, a.new_device, a.new_country,
           a.client, a.device_family, a.country, a.city, a.status, a.resolved_at,
           a.created_at, a.anonymizing_network
      from public.organization_members m
      join public.sign_in_alerts a on a.user_id = m.user_id
      join public.user_profiles p on p.id = a.user_id
     where m.organization_id = p_organization_id
       and m.accepted_at is not null
       and m.impersonation_expires_at is null
       and a.created_at >= pg_catalog.now() - interval '90 days'
     order by a.created_at desc, a.id
     limit least(greatest(coalesce(p_limit, 100), 1), 500);
end;
$$;

revoke all on function public.sign_in_alerts_for_organization(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.sign_in_alerts_for_organization(uuid, integer) to authenticated;

comment on function public.sign_in_alerts_for_organization(uuid, integer) is
  'The sign-in alerts of the last 90 days of an organization''s accepted members (not act-as seats), newest first, 1 to 500 (default 100), with each member''s name and email and the device as the organization sees it (device_family); for its admins and owners only, with the second step held where it is owed: 42501 for anyone else. A member of several organizations is listed in each. Never returns a session id, the device row or the full device label. Its work grows with the members times their alerts of 90 days, not with the limit: every such row is read and the newest are kept. The last column says whether the sign-in came from an address on the stored list of anonymizing-network exits (0489).';

-- ═══ 6. The organization's security event reads: 0472's bodies, one condition
-- more. The reasons excluded are written in these two bodies and nowhere else
-- in the database; apps/web/src/server/security/console-only-reasons.test.ts
-- holds them equal to packages/core SECURITY_EVENT_CONSOLE_ONLY_REASONS. ═══════
create or replace function public.security_events_for_organization(
  p_organization_id uuid,
  p_limit integer default 100
)
returns table (
  id            uuid,
  minute        timestamptz,
  category      text,
  outcome       text,
  reason        text,
  source        text,
  country       text,
  city          text,
  event_count   integer,
  last_seen_at  timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  -- The role gate, in this body (security_invariants INV-25 reads it here);
  -- the check below repeats it and adds the authenticator rule.
  if p_organization_id is null
     or not coalesce(public.has_org_role(p_organization_id, 'admin'), false) then
    raise exception 'security_events_not_allowed' using errcode = '42501';
  end if;
  perform public.security_events_reader_check(p_organization_id);

  return query
    select s.id, s.minute, s.category, s.outcome, s.reason, s.source,
           s.country, s.city, s.event_count, s.last_seen_at
      from public.security_events s
     where s.organization_id = p_organization_id
       -- The reasons read on the platform console only (0489).
       and s.reason <> all (array['upload_not_fully_checked', 'sign_in_tor_exit'])
     order by s.minute desc, s.last_seen_at desc, s.id
     limit least(greatest(coalesce(p_limit, 100), 1), 500);
end;
$$;

comment on function public.security_events_for_organization(uuid, integer) is
  'The newest security_events rows of one organization (1 to 500, default 100), for its admins and owners only, with the second step held where it is owed: 42501 for anyone else. Never returns source_hash or the row key. Returns no row of a reason read on the platform console only (upload_not_fully_checked, sign_in_tor_exit; 0489).';

create or replace function public.security_event_totals_for_organization(
  p_organization_id uuid,
  p_from timestamptz default null,
  p_to   timestamptz default null
)
returns table (
  category  text,
  outcome   text,
  reason    text,
  source    text,
  country   text,
  events    bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_to   timestamptz;
  v_from timestamptz;
begin
  -- The role gate, in this body (INV-25); the check below repeats it and
  -- adds the authenticator rule.
  if p_organization_id is null
     or not coalesce(public.has_org_role(p_organization_id, 'admin'), false) then
    raise exception 'security_events_not_allowed' using errcode = '42501';
  end if;
  perform public.security_events_reader_check(p_organization_id);

  -- From p_from (default: 7 days before the end) up to, not including, p_to
  -- (default: now); never more than the 90 days rows are kept.
  v_to   := least(coalesce(p_to, pg_catalog.now()), pg_catalog.now() + interval '1 minute');
  v_from := greatest(coalesce(p_from, v_to - interval '7 days'), v_to - interval '90 days');

  return query
    select s.category, s.outcome, s.reason, s.source, s.country,
           sum(s.event_count)::bigint as events
      from public.security_events s
     where s.organization_id = p_organization_id
       -- The reasons read on the platform console only (0489).
       and s.reason <> all (array['upload_not_fully_checked', 'sign_in_tor_exit'])
       and s.minute >= v_from
       and s.minute < v_to
     group by s.category, s.outcome, s.reason, s.source, s.country
     order by 6 desc, 1, 2, 3, 4, 5
     limit 5000;
end;
$$;

comment on function public.security_event_totals_for_organization(uuid, timestamptz, timestamptz) is
  'Event counts of one organization by category, outcome, reason, source and country, from p_from (default 7 days before the end) up to p_to (default now), at most 90 days, for its admins and owners only, with the second step held where it is owed: 42501 for anyone else. Counts no row of a reason read on the platform console only (upload_not_fully_checked, sign_in_tor_exit; 0489).';

-- ═══ 7. Post-condition (catalogs only) ══════════════════════════════════════
do $sign_in_network_list_postcondition$
declare
  v_tbl    oid := 'public.sign_in_network_list'::regclass;
  v_alerts oid := 'public.sign_in_alerts'::regclass;
  v_bad    text := '';
  r        record;
begin
  -- The table: its columns, owner, row security, no policy, exact ACL, no
  -- column privilege.
  select pg_catalog.string_agg(a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod)
                               || case when a.attnotnull then ' not null' else '' end, ', ' order by a.attnum) as cols
    into r
    from pg_catalog.pg_attribute a
   where a.attrelid = v_tbl and a.attnum > 0 and not a.attisdropped;
  if r.cols is distinct from
     'id boolean not null, addresses text not null, entries integer not null, fetched_at timestamp with time zone not null, updated_at timestamp with time zone not null' then
    v_bad := v_bad || pg_catalog.format(' public.sign_in_network_list columns are not as described (%s);', r.cols);
  end if;
  select pg_catalog.pg_get_userbyid(c.relowner) as owner, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
         coalesce(c.relacl::text, 'default') as acl
    into r
    from pg_catalog.pg_class c where c.oid = v_tbl;
  if r.owner <> 'postgres' or not r.rls or r.forced then
    v_bad := v_bad || ' public.sign_in_network_list is not owned by postgres with row security on and not forced;';
  end if;
  if r.acl is distinct from '{postgres=arwdDxtm/postgres,service_role=arw/postgres}' then
    v_bad := v_bad || pg_catalog.format(' public.sign_in_network_list privileges are not as described (%s);', r.acl);
  end if;
  if exists (select 1 from pg_catalog.pg_policy p where p.polrelid in (v_tbl, v_alerts)) then
    v_bad := v_bad || ' a policy exists on public.sign_in_network_list or public.sign_in_alerts;';
  end if;
  if exists (select 1 from pg_catalog.pg_attribute a
              where a.attrelid = v_tbl and a.attnum > 0 and a.attacl is not null) then
    v_bad := v_bad || ' public.sign_in_network_list has a column-level privilege;';
  end if;
  select pg_catalog.string_agg(pg_catalog.pg_get_constraintdef(k.oid), '; ' order by k.conname) as cons
    into r
    from pg_catalog.pg_constraint k where k.conrelid = v_tbl;
  if r.cons is distinct from
     'CHECK ((octet_length(addresses) <= 1000000)); CHECK (((entries >= 200) AND (entries <= 20000))); CHECK (id); PRIMARY KEY (id)' then
    v_bad := v_bad || pg_catalog.format(' public.sign_in_network_list constraints are not as described (%s);', r.cons);
  end if;

  -- The alert's mark: boolean, not null, default false; the table's checks
  -- unchanged (ten, 0474's).
  select pg_catalog.format_type(a.atttypid, a.atttypmod) as typ, a.attnotnull as nn,
         pg_catalog.pg_get_expr(d.adbin, d.adrelid) as def
    into r
    from pg_catalog.pg_attribute a
    left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = v_alerts and a.attname = 'anonymizing_network' and not a.attisdropped;
  if r.typ is distinct from 'boolean' or r.nn is distinct from true or r.def is distinct from 'false' then
    v_bad := v_bad || pg_catalog.format(' sign_in_alerts.anonymizing_network is not boolean not null default false (%s, %s, %s);',
                                        r.typ, r.nn, r.def);
  end if;
  if (select pg_catalog.count(*) from pg_catalog.pg_constraint k where k.conrelid = v_alerts and k.contype = 'c') <> 10 then
    v_bad := v_bad || ' public.sign_in_alerts does not have 0474''s ten checks;';
  end if;
  if coalesce((select c.relacl::text from pg_catalog.pg_class c where c.oid = v_alerts), 'default')
       is distinct from '{postgres=arwdDxtm/postgres,service_role=arwd/postgres}' then
    v_bad := v_bad || ' public.sign_in_alerts privileges are not 0474''s;';
  end if;

  -- The functions: owners, security, settings and exact ACLs; the result
  -- columns of the two reads; the folded list of the units.
  select pg_catalog.string_agg(p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')'
                               || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':'
                               || pg_catalog.pg_get_userbyid(p.proowner) || ':'
                               || coalesce(pg_catalog.array_to_string(p.proconfig, ','), '-') || ':'
                               || coalesce(p.proacl::text, 'default'), ' | ' order by p.proname) as fns
    into r
    from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('my_sign_in_alerts', 'sign_in_alerts_for_organization', '_security_map_units',
                       'security_events_for_organization', 'security_event_totals_for_organization');
  if r.fns is distinct from
     ('_security_map_units(p_from timestamp with time zone, p_to timestamp with time zone, p_flagged_only boolean):false:s:postgres:search_path="":{postgres=X/postgres}'
      || ' | my_sign_in_alerts():true:s:postgres:search_path="":{postgres=X/postgres,authenticated=X/postgres}'
      || ' | security_event_totals_for_organization(p_organization_id uuid, p_from timestamp with time zone, p_to timestamp with time zone):true:s:postgres:search_path="":{postgres=X/postgres,authenticated=X/postgres}'
      || ' | security_events_for_organization(p_organization_id uuid, p_limit integer):true:s:postgres:search_path="":{postgres=X/postgres,authenticated=X/postgres}'
      || ' | sign_in_alerts_for_organization(p_organization_id uuid, p_limit integer):true:s:postgres:search_path="":{postgres=X/postgres,authenticated=X/postgres}') then
    v_bad := v_bad || pg_catalog.format(' the functions are not as described (%s);', r.fns);
  end if;
  -- Every body this file writes, by md5(prosrc).
  for r in
    select v.sig, v.want_src, pg_catalog.md5(p.prosrc) as got_src
      from (values
        ('public.security_events_for_organization(uuid,integer)',                       '4a6c4ca39e97b1add4228d320982781a'),
        ('public.security_event_totals_for_organization(uuid,timestamptz,timestamptz)', '064cf917e3e609a7db4b6e49849e3135'),
        ('public.my_sign_in_alerts()',                                                  'b965a364fea246a98cf64706268c72b2'),
        ('public.sign_in_alerts_for_organization(uuid,integer)',                        '253d64fdaf16416d0333404db14f42ea'),
        ('public._security_map_units(timestamptz,timestamptz,boolean)',                 '8a8c768270243a768fb5ea4e2c8e6e67')
      ) v(sig, want_src)
      left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(v.sig)
  loop
    if r.got_src is distinct from r.want_src then
      v_bad := v_bad || pg_catalog.format(' %s body is not this file''s (md5 %s);', r.sig, r.got_src);
    end if;
  end loop;

  select pg_catalog.string_agg(p.proname || ':' || pg_catalog.array_to_string(p.proargnames, ','), ' | ' order by p.proname) as args
    into r
    from pg_catalog.pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('my_sign_in_alerts', 'sign_in_alerts_for_organization');
  if r.args is distinct from
     ('my_sign_in_alerts:id,session_id,new_device,new_country,client,device_label,country,city,status,created_at,anonymizing_network'
      || ' | sign_in_alerts_for_organization:p_organization_id,p_limit,id,user_id,full_name,email,new_device,new_country,'
      || 'client,device_family,country,city,status,resolved_at,created_at,anonymizing_network') then
    v_bad := v_bad || pg_catalog.format(' the read functions'' columns are not as described (%s);', r.args);
  end if;
  if (select p.prosrc !~ $re$c_folded_reasons\s+constant text\[\] := array\['sign_in_new_country', 'sign_in_not_me', 'sign_in_alerts_held', 'sign_in_tor_exit'\];$re$
        from pg_catalog.pg_proc p
       where p.oid = 'public._security_map_units(timestamptz, timestamptz, boolean)'::regprocedure) then
    v_bad := v_bad || ' _security_map_units does not hold the folded list described;';
  end if;

  -- Who may do what, as Postgres answers it.
  if pg_catalog.has_table_privilege('anon', v_tbl, 'select') or pg_catalog.has_table_privilege('anon', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('anon', v_tbl, 'update') or pg_catalog.has_table_privilege('anon', v_tbl, 'delete')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'select') or pg_catalog.has_table_privilege('authenticated', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('authenticated', v_tbl, 'update') or pg_catalog.has_table_privilege('authenticated', v_tbl, 'delete')
     or pg_catalog.has_table_privilege('public', v_tbl, 'select') or pg_catalog.has_table_privilege('public', v_tbl, 'insert')
     or pg_catalog.has_table_privilege('public', v_tbl, 'update') or pg_catalog.has_table_privilege('public', v_tbl, 'delete')
     or not pg_catalog.has_table_privilege('service_role', v_tbl, 'select')
     or not pg_catalog.has_table_privilege('service_role', v_tbl, 'insert')
     or not pg_catalog.has_table_privilege('service_role', v_tbl, 'update')
     or pg_catalog.has_table_privilege('service_role', v_tbl, 'delete')
     or pg_catalog.has_table_privilege('service_role', v_tbl, 'truncate') then
    v_bad := v_bad || ' the privileges on public.sign_in_network_list are not service_role SELECT, INSERT and UPDATE only;';
  end if;

  if v_bad <> '' then
    raise exception 'sign_in_network_list_postcondition:%', v_bad
      using errcode = '55000', hint = 'sign_in_network_list_postcondition';
  end if;
end
$sign_in_network_list_postcondition$;

-- The session's lock_timeout back to the default, so it does not carry into a
-- later file of the same push.
reset lock_timeout;
