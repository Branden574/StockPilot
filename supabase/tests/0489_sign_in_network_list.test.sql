-- supabase/tests/0489_sign_in_network_list.test.sql
-- Proves migration 0489: the stored copy of the anonymizing-network exit list, the alert's mark, the
-- map's folded list one longer, and the two alert reads one column longer.
--
-- WHAT IS WORTH PINNING
--   1. sign_in_network_list: exactly the designed columns and checks, one row only; RLS on, no policy;
--      PUBLIC, anon and authenticated hold nothing, service_role SELECT, INSERT and UPDATE only (no
--      DELETE); a member and a signed-out caller reach no row; the service role writes and replaces the
--      one row.
--   2. sign_in_alerts.anonymizing_network: boolean, not null, default false; an insert that does not name
--      it (the old web) stores false; the table's checks are unchanged (the mark never makes an alert on
--      its own); the table's privileges are 0474's.
--   3. The two reads: the same arguments, grants and gates; one more column, last; the member and an
--      admin read the mark; a caller that names 0474's columns only (the old web) still works, and the
--      organization's read with one argument still takes its default.
--   4. _security_map_units: the folded list holds sign_in_tor_exit, and two rows of it in one minute in
--      two organizations are one unit.
--   5. The organization's security event reads return no row of a reason read on the platform console
--      only, and count none in the totals, called directly by an owner and by an admin; same signatures,
--      grants and gates; every body this file writes or replaces has the md5 the migration pins.
--
-- Every organization, account and address is made up (documentation ranges). Wrapped in
-- begin/rollback: nothing leaks. Run via `supabase test db` after `supabase db reset`.

begin;

select plan(42);

set local timezone = 'UTC';

\set orgA '\'a0489000-0000-4000-8000-0000000000a1\''
\set orgB '\'a0489000-0000-4000-8000-0000000000b1\''
\set own '\'a0489000-0000-4000-8000-0000000000d1\''
\set mem '\'a0489000-0000-4000-8000-0000000000d2\''
\set adm '\'a0489000-0000-4000-8000-0000000000d3\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 'net-owner@test.local',  '{"full_name": "Net Owner"}'::jsonb),
  (:mem, 'net-member@test.local', '{"full_name": "Net Member"}'::jsonb),
  (:adm, 'net-admin@test.local',  '{"full_name": "Net Admin"}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug, mfa_policy) values
  (:orgA, 'Net Test Org A', 'a0489000-org-a', 'optional'),
  (:orgB, 'Net Test Org B', 'a0489000-org-b', 'optional');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner', now()),
  (:orgA, :mem, 'staff', now()),
  (:orgA, :adm, 'admin', now()),
  (:orgB, :mem, 'staff', now());

-- A list's text of n documentation addresses.
create function pg_temp.addrs(n integer) returns text language sql immutable as $$
  select string_agg(p || '.' || i, E'\n' order by p, i)
    from (select p, i from unnest(array['192.0.2', '198.51.100', '203.0.113']) p, generate_series(0, 255) i) x
   where (array_position(array['192.0.2', '198.51.100', '203.0.113'], p) - 1) * 256 + i < n;
$$;

-- Tries a statement and undoes it: 'ok', or its SQLSTATE.
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin
  begin
    execute p_sql;
    raise exception using errcode = 'P0099';
  exception
    when sqlstate 'P0099' then return 'ok';
    when others then return sqlstate;
  end;
end;
$$;

-- ── 1. The stored copy ──────────────────────────────────────────────────────
select is(
  (select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then '!' else '' end,
                     ', ' order by a.attnum)
     from pg_attribute a where a.attrelid = 'public.sign_in_network_list'::regclass and a.attnum > 0 and not a.attisdropped),
  'id boolean!, addresses text!, entries integer!, fetched_at timestamp with time zone!, updated_at timestamp with time zone!',
  '0489/1: sign_in_network_list holds exactly the key, the addresses, the count, when fetched and when written, all required');
select is(
  (select array[c.relrowsecurity::text, c.relforcerowsecurity::text, coalesce(c.relacl::text, 'default'),
                (select count(*)::text from pg_policy p where p.polrelid = c.oid)]
     from pg_class c where c.oid = 'public.sign_in_network_list'::regclass),
  array['true', 'false', '{postgres=arwdDxtm/postgres,service_role=arw/postgres}', '0'],
  '0489/2: row security on, no policy; only service_role holds SELECT, INSERT and UPDATE');
select table_privs_are('public', 'sign_in_network_list', 'anon', array[]::text[],
  '0489/3: anon has no privilege on sign_in_network_list');
select table_privs_are('public', 'sign_in_network_list', 'authenticated', array[]::text[],
  '0489/4: authenticated has no privilege on sign_in_network_list');
select table_privs_are('public', 'sign_in_network_list', 'service_role', array['INSERT', 'SELECT', 'UPDATE'],
  '0489/5: service_role holds SELECT, INSERT and UPDATE on sign_in_network_list, and no DELETE');

select is(
  array[pg_temp.try($$ insert into public.sign_in_network_list (id, addresses, entries, fetched_at)
                       values (false, 'x', 300, now()) $$),
        pg_temp.try($$ insert into public.sign_in_network_list (addresses, entries, fetched_at)
                       values ('x', 199, now()) $$),
        pg_temp.try($$ insert into public.sign_in_network_list (addresses, entries, fetched_at)
                       values ('x', 20001, now()) $$),
        pg_temp.try($$ insert into public.sign_in_network_list (addresses, entries, fetched_at)
                       values (repeat('1', 1000001), 300, now()) $$),
        pg_temp.try($$ insert into public.sign_in_network_list (addresses, entries, fetched_at)
                       values (repeat('1', 1000000), 20000, now()) $$),
        pg_temp.try($$ insert into public.sign_in_network_list (addresses, entries)
                       values ('x', 300) $$)],
  array['23514', '23514', '23514', '23514', 'ok', '23502'],
  '0489/6: the checks: the key is true only; 200 to 20,000 entries; at most 1,000,000 bytes; when fetched is required');

set local role service_role;
select lives_ok(
  format($$ insert into public.sign_in_network_list (id, addresses, entries, fetched_at)
            values (true, %L, 300, now() - interval '1 hour')
            on conflict (id) do update set addresses = excluded.addresses, entries = excluded.entries,
                                           fetched_at = excluded.fetched_at, updated_at = now() $$,
         pg_temp.addrs(300)),
  '0489/7: the service role writes the one row (the cron''s upsert)');
select lives_ok(
  format($$ insert into public.sign_in_network_list (id, addresses, entries, fetched_at)
            values (true, %L, 250, now())
            on conflict (id) do update set addresses = excluded.addresses, entries = excluded.entries,
                                           fetched_at = excluded.fetched_at, updated_at = now() $$,
         pg_temp.addrs(250)),
  '0489/8: the service role replaces the one row');
select is(
  (select array[count(*)::int, max(entries), max(length(addresses) - length(replace(addresses, E'\n', '')) + 1)]
     from public.sign_in_network_list),
  array[1, 250, 250],
  '0489/9: there is still one row, the newest copy');
select throws_ok(
  $$ insert into public.sign_in_network_list (id, addresses, entries, fetched_at) values (true, 'x', 300, now()) $$,
  '23505', null,
  '0489/10: a second row cannot be added');
select throws_ok(
  $$ delete from public.sign_in_network_list $$,
  '42501', 'permission denied for table sign_in_network_list',
  '0489/11: the service role cannot delete the row');
reset role;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :mem, 'role', 'authenticated')::text, true);
select throws_ok($$ select addresses from public.sign_in_network_list $$, '42501', null,
  '0489/12: a signed-in member cannot read the stored copy');
select throws_ok($$ update public.sign_in_network_list set entries = 300 $$, '42501', null,
  '0489/13: a signed-in member cannot change the stored copy');
reset role;
set local role anon;
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
select throws_ok($$ select addresses from public.sign_in_network_list $$, '42501', null,
  '0489/14: a signed-out caller cannot read the stored copy');
reset role;

-- ── 2. The alert's mark ─────────────────────────────────────────────────────
select is(
  (select array[format_type(a.atttypid, a.atttypmod), a.attnotnull::text, pg_get_expr(d.adbin, d.adrelid)]
     from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attrelid = 'public.sign_in_alerts'::regclass and a.attname = 'anonymizing_network'),
  array['boolean', 'true', 'false'],
  '0489/15: sign_in_alerts.anonymizing_network is boolean, not null, default false');
select is(
  (select coalesce(c.relacl::text, 'default') from pg_class c where c.oid = 'public.sign_in_alerts'::regclass),
  '{postgres=arwdDxtm/postgres,service_role=arwd/postgres}',
  '0489/16: sign_in_alerts privileges are 0474''s: the service role only');
select is(
  (select count(*)::int from pg_constraint k where k.conrelid = 'public.sign_in_alerts'::regclass and k.contype = 'c'),
  10,
  '0489/17: sign_in_alerts keeps 0474''s ten checks and gains none');

set local role service_role;
-- The old web's insert: it does not name the mark.
insert into public.sign_in_alerts (id, user_id, new_device, new_country, client, device_label, device_family, created_at)
values ('a0489000-0000-4000-8000-000000000101', :mem, true, false, 'web', 'Chrome on macOS', 'Chrome on macOS',
        now() - interval '2 hours');
-- The new web's insert of a marked alert.
insert into public.sign_in_alerts (id, user_id, new_device, new_country, client, device_label, device_family, country,
                                   created_at, anonymizing_network)
values ('a0489000-0000-4000-8000-000000000102', :mem, false, true, 'phone', 'StockPilot app on iPhone',
        'StockPilot app on iPhone', 'NL', now() - interval '1 hour', true);
select is(
  (select array_agg(anonymizing_network::text order by created_at) from public.sign_in_alerts where user_id = :mem),
  array['false', 'true'],
  '0489/18: an insert that does not name the mark stores false; the server can store true');
select throws_ok(
  $$ insert into public.sign_in_alerts (user_id, new_device, new_country, client, device_label, device_family,
                                        anonymizing_network)
     values ('a0489000-0000-4000-8000-0000000000d2', false, false, 'web', 'Chrome on macOS', 'Chrome on macOS', true) $$,
  '23514', null,
  '0489/19: the mark never makes an alert on its own: neither new device nor new country is still refused');
reset role;

-- ── 3. The two reads ────────────────────────────────────────────────────────
select is(
  (select array[array_to_string(p.proargnames, ','), coalesce(p.proacl::text, 'default'), p.prosecdef::text]
     from pg_proc p where p.oid = 'public.my_sign_in_alerts()'::regprocedure),
  array['id,session_id,new_device,new_country,client,device_label,country,city,status,created_at,anonymizing_network',
        '{postgres=X/postgres,authenticated=X/postgres}', 'true'],
  '0489/20: the member''s read: 0474''s columns, then the mark; EXECUTE for authenticated only; SECURITY DEFINER');
select is(
  (select array[array_to_string(p.proargnames, ','), coalesce(p.proacl::text, 'default'), p.prosecdef::text,
                pg_get_function_arguments(p.oid)]
     from pg_proc p where p.oid = 'public.sign_in_alerts_for_organization(uuid, integer)'::regprocedure),
  array['p_organization_id,p_limit,id,user_id,full_name,email,new_device,new_country,client,device_family,country,city,status,resolved_at,created_at,anonymizing_network',
        '{postgres=X/postgres,authenticated=X/postgres}', 'true', 'p_organization_id uuid, p_limit integer DEFAULT 100'],
  '0489/21: the organization''s read: the same arguments and default, 0474''s columns, then the mark; EXECUTE for authenticated only');
select ok(
  (select p.prosrc ~ 'auth\.uid\(\)' and p.prosrc ~ 'auth\.mfa_factors'
     from pg_proc p where p.oid = 'public.my_sign_in_alerts()'::regprocedure)
  and (select p.prosrc ~ 'public\.has_org_role\(p_organization_id, ''admin''\)'
              and p.prosrc ~ 'perform public\.security_events_reader_check\(p_organization_id\)'
              and p.prosrc !~ 'device_label' and p.prosrc !~ 'session_id'
         from pg_proc p where p.oid = 'public.sign_in_alerts_for_organization(uuid, integer)'::regprocedure),
  '0489/22: both gates are still in the bodies, and the organization''s read still returns no device label or session');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :mem, 'role', 'authenticated')::text, true);
select results_eq(
  $$ select id, anonymizing_network from public.my_sign_in_alerts() $$,
  $$ values ('a0489000-0000-4000-8000-000000000102'::uuid, true), ('a0489000-0000-4000-8000-000000000101'::uuid, false) $$,
  '0489/23: the member reads the mark on their own alerts');
select results_eq(
  $$ select id, session_id, new_device, new_country, client, device_label, country, city, status
       from public.my_sign_in_alerts() $$,
  $$ values ('a0489000-0000-4000-8000-000000000102'::uuid, null::uuid, false, true, 'phone'::text,
             'StockPilot app on iPhone'::text, 'NL'::text, null::text, 'open'::text),
            ('a0489000-0000-4000-8000-000000000101'::uuid, null::uuid, true, false, 'web'::text,
             'Chrome on macOS'::text, null::text, null::text, 'open'::text) $$,
  '0489/24: a caller that names 0474''s columns only (the old web) reads as before');
select throws_ok(
  format($$ select * from public.sign_in_alerts_for_organization(%L, 10) $$, :orgA),
  '42501', 'sign_in_alerts_not_allowed',
  '0489/25: a staff member still cannot read the organization''s list');

select set_config('request.jwt.claims', json_build_object('sub', :own, 'role', 'authenticated')::text, true);
select results_eq(
  format($$ select id, anonymizing_network from public.sign_in_alerts_for_organization(%L, 10) $$, :orgA),
  $$ values ('a0489000-0000-4000-8000-000000000102'::uuid, true), ('a0489000-0000-4000-8000-000000000101'::uuid, false) $$,
  '0489/26: an owner reads the mark on their members'' alerts');
select results_eq(
  format($$ select id, user_id, full_name, email, new_device, new_country, client, device_family, country, city,
                   status, resolved_at
              from public.sign_in_alerts_for_organization(%L) $$, :orgA),
  $$ values ('a0489000-0000-4000-8000-000000000102'::uuid, 'a0489000-0000-4000-8000-0000000000d2'::uuid,
             'Net Member'::text, 'net-member@test.local'::text, false, true, 'phone'::text,
             'StockPilot app on iPhone'::text, 'NL'::text, null::text, 'open'::text, null::timestamptz),
            ('a0489000-0000-4000-8000-000000000101'::uuid, 'a0489000-0000-4000-8000-0000000000d2'::uuid,
             'Net Member'::text, 'net-member@test.local'::text, true, false, 'web'::text,
             'Chrome on macOS'::text, null::text, null::text, 'open'::text, null::timestamptz) $$,
  '0489/27: with one argument (the default limit) and 0474''s columns only (the old web), the read is as before');
reset role;

set local role anon;
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
select throws_ok($$ select * from public.my_sign_in_alerts() $$, '42501',
  'permission denied for function my_sign_in_alerts',
  '0489/28: a signed-out caller still cannot call the member''s read');
reset role;
set local role service_role;
select throws_ok(
  format($$ select * from public.sign_in_alerts_for_organization(%L, 10) $$, :orgA), '42501',
  'permission denied for function sign_in_alerts_for_organization',
  '0489/29: the service role still cannot call the organization''s read');
reset role;

-- ── 4. The map's units ──────────────────────────────────────────────────────
select ok(
  (select p.prosrc ~ $re$c_folded_reasons\s+constant text\[\] := array\['sign_in_new_country', 'sign_in_not_me', 'sign_in_alerts_held', 'sign_in_tor_exit'\];$re$
     from pg_proc p where p.oid = 'public._security_map_units(timestamptz, timestamptz, boolean)'::regprocedure),
  '0489/30: the folded list is 0478''s three and sign_in_tor_exit, in that order');
select is(
  (select array[coalesce(p.proacl::text, 'default'), p.prosecdef::text, p.provolatile::text,
                pg_get_function_result(p.oid)]
     from pg_proc p where p.oid = 'public._security_map_units(timestamptz, timestamptz, boolean)'::regprocedure),
  array['{postgres=X/postgres}', 'false', 's',
        'TABLE(minute timestamp with time zone, category text, outcome text, reason text, source text, country text, city text, organization_id uuid, organizations integer, events integer, at_least boolean, kind text, late boolean)'],
  '0489/31: the units function keeps 0478''s grants (none), security, volatility and result');

insert into public.security_events (minute, category, outcome, reason, source, organization_id, country, city,
                                    event_count, dedupe_key)
select date_trunc('minute', now()) - interval '5 minutes', 'phishing', 'allowed', 'sign_in_tor_exit', 'web', o, 'NL',
       null, 1, md5(gen_random_uuid()::text)
  from unnest(array[:orgA, :orgB]::uuid[]) o;
select is(
  (select array_agg(array[u.organizations::text, u.events::text, u.at_least::text, coalesce(u.organization_id::text, '-')])
     from public._security_map_units(date_trunc('minute', now()) - interval '10 minutes', now() + interval '1 minute', false) u
    where u.reason = 'sign_in_tor_exit'),
  array[array['2', '1', 'true', '-']],
  '0489/32: one such sign-in recorded in two organizations is one unit of one event, at least, naming no organization');
select is(
  (select count(*)::int
     from public._security_map_units(date_trunc('minute', now()) - interval '10 minutes', now() + interval '1 minute', true) u
    where u.reason = 'sign_in_tor_exit'),
  0,
  '0489/33: it is allowed, so a read of the flagged units only leaves it out');
set local role authenticated;
select throws_ok(
  $$ select * from public._security_map_units(now() - interval '1 hour', now(), false) $$,
  '42501', null,
  '0489/34: a signed-in member still cannot call the units function');
reset role;

-- ── 5. The organization's security event reads ─────────────────────────────
-- orgA now holds a sign_in_tor_exit row (above); add an upload_not_fully_checked row and an ordinary one.
insert into public.security_events (minute, category, outcome, reason, source, organization_id, country, city,
                                    event_count, dedupe_key)
values (date_trunc('minute', now()) - interval '4 minutes', 'malware', 'allowed', 'upload_not_fully_checked', 'web',
        :orgA, null, null, 2, md5(gen_random_uuid()::text)),
       (date_trunc('minute', now()) - interval '3 minutes', 'password_guessing', 'blocked', 'wrong_password', 'web',
        :orgA, 'NL', null, 3, md5(gen_random_uuid()::text));
select is(
  (select count(*)::int from public.security_events
    where organization_id = :orgA and reason in ('sign_in_tor_exit', 'upload_not_fully_checked', 'wrong_password')),
  3,
  '0489/35: the record holds one row of each of the three reasons for the organization');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :own, 'role', 'authenticated')::text, true);
select results_eq(
  format($$ select reason from public.security_events_for_organization(%L, 500) $$, :orgA),
  $$ values ('wrong_password'::text) $$,
  '0489/36: an owner''s direct call returns the organization''s events without the console-only reasons');
select results_eq(
  format($$ select reason, events from public.security_event_totals_for_organization(%L) $$, :orgA),
  $$ values ('wrong_password'::text, 3::bigint) $$,
  '0489/37: an owner''s direct call of the totals counts no console-only reason');
select set_config('request.jwt.claims', json_build_object('sub', :adm, 'role', 'authenticated')::text, true);
select results_eq(
  format($$ select reason from public.security_events_for_organization(%L) $$, :orgA),
  $$ values ('wrong_password'::text) $$,
  '0489/38: an admin''s direct call returns no console-only reason either');
select results_eq(
  format($$ select coalesce(sum(events), 0)::bigint from public.security_event_totals_for_organization(%L, now() - interval '1 day', null) $$, :orgA),
  $$ values (3::bigint) $$,
  '0489/39: an admin''s totals add up to the ordinary events only');
select set_config('request.jwt.claims', json_build_object('sub', :mem, 'role', 'authenticated')::text, true);
select throws_ok(
  format($$ select * from public.security_events_for_organization(%L) $$, :orgA),
  '42501', 'security_events_not_allowed',
  '0489/40: a staff member still cannot read the organization''s events');
reset role;

select is(
  (select string_agg(p.proname || '(' || pg_get_function_arguments(p.oid) || '):' || coalesce(p.proacl::text, 'default')
                     || ':' || p.prosecdef::text, ' | ' order by p.proname)
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('security_events_for_organization', 'security_event_totals_for_organization')),
  'security_event_totals_for_organization(p_organization_id uuid, p_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_to timestamp with time zone DEFAULT NULL::timestamp with time zone):{postgres=X/postgres,authenticated=X/postgres}:true'
  || ' | security_events_for_organization(p_organization_id uuid, p_limit integer DEFAULT 100):{postgres=X/postgres,authenticated=X/postgres}:true',
  '0489/41: both organization reads keep 0472''s arguments, defaults, grants and SECURITY DEFINER');
select is(
  (select string_agg(p.proname || ':' || md5(p.prosrc), ' | ' order by p.proname)
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('security_events_for_organization', 'security_event_totals_for_organization',
                        'my_sign_in_alerts', 'sign_in_alerts_for_organization', '_security_map_units')),
  '_security_map_units:8a8c768270243a768fb5ea4e2c8e6e67 | my_sign_in_alerts:b965a364fea246a98cf64706268c72b2'
  || ' | security_event_totals_for_organization:064cf917e3e609a7db4b6e49849e3135'
  || ' | security_events_for_organization:4a6c4ca39e97b1add4228d320982781a'
  || ' | sign_in_alerts_for_organization:253d64fdaf16416d0333404db14f42ea',
  '0489/42: every body this file writes has the md5 its post-condition pins');

select * from finish();
rollback;
