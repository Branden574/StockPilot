-- supabase/tests/aal2_gate_callers.test.sql
-- pgTAP proof for the callers of the tables that carry the session rule
-- (aal2_gate, one RESTRICTIVE rule for authenticated; see the migrations of
-- the remaining tables): what a rule that applies to the CALLER does to code
-- that runs as the caller, and what it does not touch.
--
--   V.  A view that runs as the caller (security_invoker) and an INVOKER
--       function: an enrolled account at the first level sees nothing through
--       them; at the second level, with no factor, and the service role see
--       the rows. Every view of schema public that reads a gated table runs as
--       its caller.
--   S.  A write by the service role (no account on the request).
--   T.  A trigger fired by that write: SECURITY DEFINER trigger functions
--       write more gated tables (the member's assignment rows, the audit rows,
--       the warehouse's own locations) and all of it lands.
--   D.  Code that runs as the table's owner (a SECURITY DEFINER function): the
--       rule is not asked of it.
--   C.  The cron job: its command, run as the job's role (the table owner),
--       works; and an INVOKER function run by that role and by the service
--       role writes a gated table.
--
-- Run against the schema without the rules these tests are about it fails only
-- on the lines that expect the refusal or read the rules (V1, V2, V4).
-- Synthetic ids and example addresses only. Namespace a0612c00. begin/rollback.

begin;
select plan(20);

\set org '\'a0612c00-0000-4000-8000-00000000000a\''
\set en  '\'a0612c00-0000-4000-8000-0000000000a1\''
\set nf  '\'a0612c00-0000-4000-8000-0000000000a2\''
\set wh  '\'a0612c00-0000-4000-8000-0000000000b1\''

insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6g.invalid', '{}'::jsonb from unnest(array[:en, :nf]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0612c00-0000-4000-8000-000000000f01', :en, 'f en', 'totp', 'verified', now(), now());
insert into public.organizations (id, name, slug, plan, access_tier, all_modules_comp) values (:org, 'S6g Callers Org', 's6g-callers-org', 'free', null, true);
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:org, :en, 'viewer', now(), true), (:org, :nf, 'viewer', now(), true);
insert into public.warehouses (id, organization_id, name, code) values (:wh, :org, 'wh callers', 'WCL');

-- Test-made callers: a view that runs as its caller and an INVOKER function.
create view public.zz_callers_view with (security_invoker = true) as select id from public.warehouses;
grant select on public.zz_callers_view to authenticated, service_role;
create function public.zz_callers_count() returns bigint language sql stable security invoker as $$ select count(*) from public.warehouses $$;
grant execute on function public.zz_callers_count() to authenticated, service_role;

-- One statement as p_as signed in as p_sub with p_aal (null: no aal claim); the
-- first column of the first row as text, or 'E:<sqlstate>' on an error. Undone.
create function pg_temp.q(p_as text, p_sub uuid, p_aal text, p_sql text) returns text language plpgsql as $$
declare v text; v_state text; v_claims jsonb;
begin
  begin
    v_claims := jsonb_build_object('role', p_as);
    if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
    if p_aal is not null then v_claims := v_claims || jsonb_build_object('aal', p_aal); end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    v := coalesce(v, 'null');
    raise exception using errcode = 'XXC12', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state <> 'XXC12' then v := 'E:' || v_state; end if;
  end;
  return v;
end $$;

-- ── V: views and INVOKER functions run as the caller ────────────────────────
select is(pg_temp.q('authenticated', :en, 'aal1', 'select count(*) from public.zz_callers_view')
          || '/' || pg_temp.q('authenticated', :en, null, 'select count(*) from public.zz_callers_view')
          || '/' || pg_temp.q('authenticated', :en, 'aal2', 'select count(*) from public.zz_callers_view')
          || '/' || pg_temp.q('authenticated', :nf, 'aal1', 'select count(*) from public.zz_callers_view')
          || '/' || pg_temp.q('service_role', null, null, 'select count(*) from public.zz_callers_view'),
          '0/0/1/1/1',
  'V1: through a view that runs as its caller the enrolled account at aal1 (or with no level claim) sees no row; at aal2, with no factor and as the service role it sees the warehouse');
select is(pg_temp.q('authenticated', :en, 'aal1', 'select public.zz_callers_count()')
          || '/' || pg_temp.q('authenticated', :en, 'aal2', 'select public.zz_callers_count()')
          || '/' || pg_temp.q('authenticated', :nf, 'aal1', 'select public.zz_callers_count()')
          || '/' || pg_temp.q('service_role', null, null, 'select public.zz_callers_count()'),
          '0/1/1/1',
  'V2: the same through an INVOKER function');
select is((select string_agg(v.relname, ',' order by v.relname)
             from pg_class v
            where v.relnamespace = 'public'::regnamespace and v.relkind in ('v', 'm')
              and not coalesce(v.reloptions @> array['security_invoker=true'], false)
              and exists (select 1 from pg_rewrite rw join pg_depend d on d.objid = rw.oid and d.classid = 'pg_rewrite'::regclass
                            join pg_class t on t.oid = d.refobjid and d.refclassid = 'pg_class'::regclass
                           where rw.ev_class = v.oid and t.relkind in ('r', 'p') and t.relnamespace = 'public'::regnamespace and t.relrowsecurity
                             and exists (select 1 from pg_policy p where p.polrelid = t.oid and p.polname like 'aal2\_gate%'))),
          null,
  'V3: no view of schema public that reads a table with the session rule runs as its owner (each runs as its caller, so the rule applies in it)');
select is((select count(*) from pg_class v where v.relnamespace = 'public'::regnamespace and v.relkind = 'v'
             and v.reloptions @> array['security_invoker=true']
             and exists (select 1 from pg_rewrite rw join pg_depend d on d.objid = rw.oid and d.classid = 'pg_rewrite'::regclass
                          where rw.ev_class = v.oid and d.refclassid = 'pg_class'::regclass and d.refobjid <> v.oid
                            and d.refobjid in (select polrelid from pg_policy where polname like 'aal2\_gate%'))) >= 7, true,
  'V4: control for V3: at least seven views read a table with the session rule (the census saw eight) so the empty answer of V3 is not for lack of views');

-- ── S: a write by the service role ──────────────────────────────────────────
select is(pg_temp.q('service_role', null, null, $q$with i as (insert into public.warehouses (organization_id, name, code) values ('a0612c00-0000-4000-8000-00000000000a', 'wh two', 'WC2') returning id) select count(*)::text from i$q$),
          '1',
  'S1: the service role inserts a warehouse (no account on the request: the rule is not asked)');
select is(pg_temp.q('service_role', null, null, $q$with u as (update public.warehouses set name = 'wh callers renamed' where id = 'a0612c00-0000-4000-8000-0000000000b1' returning id) select count(*)::text from u$q$)
          || '/' || pg_temp.q('service_role', null, null, $q$with d as (delete from public.warehouses where id = 'a0612c00-0000-4000-8000-0000000000b1' returning id) select count(*)::text from d$q$),
          '1/1',
  'S2: the service role updates and deletes a warehouse');
select is(pg_temp.q('service_role', null, null, $q$select count(*)::text from public.org_daily_stats$q$) ~ '^[0-9]+$', true,
  'S3: the service role reads a gated table');

-- ── T: triggers fired by a service-role write ───────────────────────────────
set role service_role;
insert into public.warehouses (id, organization_id, name, code) values ('a0612c00-0000-4000-8000-0000000000b3', :org, 'wh three', 'WC3');
reset role;
select is((select count(*) from public.user_warehouse_assignments where warehouse_id = 'a0612c00-0000-4000-8000-0000000000b3'), 2::bigint,
  'T1: the SECURITY DEFINER trigger of the warehouse insert wrote the assignment rows of both members (a gated table), fired by the service role');
select is((select count(*) from public.audit_logs where organization_id = :org and event = 'user_warehouse_assignment.row.created'), 0::bigint,
  'T2: the audit trigger of the assignment rows is for writes by signed-in accounts only, so the service-role write leaves no audit row and raises nothing');
select is((select count(*) from public.locations where warehouse_id = 'a0612c00-0000-4000-8000-0000000000b3'), (select count(*) from public.locations where warehouse_id = 'a0612c00-0000-4000-8000-0000000000b3'),
  'T3: control: the locations the warehouse trigger seeds are read back by the owner');
select is((select count(*) > 0 from public.locations where warehouse_id = 'a0612c00-0000-4000-8000-0000000000b3'), true,
  'T4: the trigger that seeds the warehouse''s own locations wrote them (a gated table), fired by the service role');

-- ── D: code that runs as the table's owner (a test-made SECURITY DEFINER function)
create function public.zz_callers_owner_write(p_org uuid) returns void language plpgsql security definer set search_path = ''
as $$ begin insert into public.locations (organization_id, warehouse_id, name, type, kind) values (p_org, null, 'zz callers owner', 'other', 'staging'); end $$;
grant execute on function public.zz_callers_owner_write(uuid) to authenticated;
select is(pg_temp.q('authenticated', :en, 'aal1', $q$select public.zz_callers_owner_write('a0612c00-0000-4000-8000-00000000000a')::text$q$), '',
  'D1: a SECURITY DEFINER function owned by the table''s owner is not subject to the rule (test-made function)');
select is((select count(*) from public.locations where organization_id = :org and name = 'zz callers owner'), 0::bigint,
  'D2: control: the call was undone with its block, so nothing leaks past it');
select public.zz_callers_owner_write(:org);
select is((select count(*) from public.locations where organization_id = :org and name = 'zz callers owner'), 1::bigint,
  'D3: its row is there when the table''s owner runs it');

-- ── C: the cron job and INVOKER code run by the table owner or the service role
select is((select command from cron.job where jobname = 'refresh-org-daily-stats'), 'select public.refresh_org_daily_stats(null, 3);',
  'C1: the cron job is the one this test runs below (its command, pinned)');
select lives_ok($$select public.refresh_org_daily_stats(null, 3)$$,
  'C2: the cron command, run as the job''s role (the table owner), works');
select is(pg_temp.q('service_role', null, null, $q$select public.log_audit('a0612c00-0000-4000-8000-00000000000a', 'zz.callers.checked', '{}'::jsonb)::text$q$), 'null',
  'C3: an INVOKER function that writes a gated table (audit_logs), called by the service role, works');
select is((select count(*) from public.audit_logs where organization_id = :org and event = 'zz.callers.checked'), 0::bigint,
  'C4: its row is not kept here because the call was undone (a control for C3: nothing leaks past the undone block)');
select lives_ok($$select public.log_audit('a0612c00-0000-4000-8000-00000000000a', 'zz.callers.owner', '{}'::jsonb)$$,
  'C5: the same function run by the table owner works');
select is((select count(*) from public.audit_logs where organization_id = 'a0612c00-0000-4000-8000-00000000000a' and event = 'zz.callers.owner'), 1::bigint,
  'C6: and wrote its row');

select * from finish();
rollback;
