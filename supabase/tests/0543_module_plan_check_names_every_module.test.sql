-- supabase/tests/0543_module_plan_check_names_every_module.test.sql
--
-- The module plan check (org_can_enable_module, asked by the two write
-- policies on organization_modules, 0219) and the plan-tier helper behind it
-- (org_effective_tier) obey three rules:
--   1. every module with a minimum plan in the registry is named at that
--      plan's rank (Business: lot_serial, reports_advanced, ai_shelf_scan,
--      instant_size_count, sports, b2b_portal; Enterprise: api_access), and a
--      module with none is allowed on every plan;
--   2. the answer is given only to a member of the organization asked about
--      and to a context with no end user;
--   3. only the owner and service_role may run org_effective_tier.
--
-- PART A  (A1-A5)    the answer per plan and module, run as the owner (no end user)
-- PART B  (B1-B9)    who is answered: members, strangers, pending, disabled, act-as, service role
-- PART C  (C1-C6)    through the two policies, every plan x every module x the three
--                    statements the web and the Data API send (insert, update, upsert)
-- PART D  (D1-D8)    a row that is already on below its plan; who may write
-- PART E  (E1-E6)    who may run org_effective_tier
-- PART G  (G1-G9)    the catalog: bodies, posture, lists of roles, policies
-- PART P  (P0-P12)   the migration's preflight, replayed from the text the CLI recorded
-- PART Q  (Q1-Q7)    its post-check, replayed the same way, and the whole file on the earlier state
--
-- Made-up organizations and people. Namespace 65000000. begin/rollback:
-- nothing is left behind.
begin;
select plan(61);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.organization_modules'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set o_free  '''65000000-0000-0000-0000-0000000000f0'''
\set o_pro   '''65000000-0000-0000-0000-0000000000f1'''
\set o_biz   '''65000000-0000-0000-0000-0000000000f2'''
\set o_ent   '''65000000-0000-0000-0000-0000000000f3'''
\set o_comp  '''65000000-0000-0000-0000-0000000000f4'''
\set o_trial '''65000000-0000-0000-0000-0000000000f5'''
\set o_ended '''65000000-0000-0000-0000-0000000000f6'''
\set o_had   '''65000000-0000-0000-0000-0000000000f7'''
\set a_free  '''65000000-0000-0000-0000-0000000000a0'''
\set a_pro   '''65000000-0000-0000-0000-0000000000a1'''
\set a_biz   '''65000000-0000-0000-0000-0000000000a2'''
\set a_ent   '''65000000-0000-0000-0000-0000000000a3'''
\set a_comp  '''65000000-0000-0000-0000-0000000000a4'''
\set a_trial '''65000000-0000-0000-0000-0000000000a5'''
\set a_ended '''65000000-0000-0000-0000-0000000000a6'''
\set a_had   '''65000000-0000-0000-0000-0000000000a7'''
\set m_biz   '''65000000-0000-0000-0000-0000000000b2'''
\set v_biz   '''65000000-0000-0000-0000-0000000000b3'''
\set stranger '''65000000-0000-0000-0000-0000000000c0'''
\set pending '''65000000-0000-0000-0000-0000000000c1'''
\set disabled '''65000000-0000-0000-0000-0000000000c2'''
\set actas   '''65000000-0000-0000-0000-0000000000c3'''
\set actas_x '''65000000-0000-0000-0000-0000000000c4'''

insert into auth.users (id, email, raw_user_meta_data) values
  (:a_free,  'admin-free@s65.test',  '{}'::jsonb),
  (:a_pro,   'admin-pro@s65.test',   '{}'::jsonb),
  (:a_biz,   'admin-biz@s65.test',   '{}'::jsonb),
  (:a_ent,   'admin-ent@s65.test',   '{}'::jsonb),
  (:a_comp,  'admin-comp@s65.test',  '{}'::jsonb),
  (:a_trial, 'admin-trial@s65.test', '{}'::jsonb),
  (:a_ended, 'admin-ended@s65.test', '{}'::jsonb),
  (:a_had,   'admin-had@s65.test',   '{}'::jsonb),
  (:m_biz,   'manager-biz@s65.test', '{}'::jsonb),
  (:v_biz,   'viewer-biz@s65.test',  '{}'::jsonb),
  (:stranger, 'stranger@s65.test',   '{}'::jsonb),
  (:pending, 'pending@s65.test',     '{}'::jsonb),
  (:disabled, 'disabled@s65.test',   '{}'::jsonb),
  (:actas,   'actas@s65.test',       '{}'::jsonb),
  (:actas_x, 'actas-expired@s65.test', '{}'::jsonb);

insert into public.organizations
  (id, name, slug, plan, access_tier, all_modules_comp, trial_tier, trial_ends_at) values
  (:o_free,  'S65 Free',        's65-free',  'free', null,         false, null,       null),
  (:o_pro,   'S65 Pro',         's65-pro',   'free', 'pro',        false, null,       null),
  (:o_biz,   'S65 Business',    's65-biz',   'free', 'business',   false, null,       null),
  (:o_ent,   'S65 Enterprise',  's65-ent',   'free', 'enterprise', false, null,       null),
  (:o_comp,  'S65 Included',    's65-comp',  'free', null,         true,  null,       null),
  (:o_trial, 'S65 Trial',       's65-trial', 'free', null,         false, 'business', now() + interval '7 days'),
  (:o_ended, 'S65 Trial ended', 's65-ended', 'free', null,         false, 'business', now() - interval '7 days'),
  (:o_had,   'S65 Had it on',   's65-had',   'free', null,         false, null,       null);

insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:o_free,  :a_free,  'admin',   now(), null),
  (:o_pro,   :a_pro,   'admin',   now(), null),
  (:o_biz,   :a_biz,   'admin',   now(), null),
  (:o_ent,   :a_ent,   'admin',   now(), null),
  (:o_comp,  :a_comp,  'admin',   now(), null),
  (:o_trial, :a_trial, 'admin',   now(), null),
  (:o_ended, :a_ended, 'admin',   now(), null),
  (:o_had,   :a_had,   'admin',   now(), null),
  (:o_biz,   :m_biz,   'manager', now(), null),
  (:o_biz,   :v_biz,   'viewer',  now(), null),
  (:o_biz,   :pending, 'admin',   null,  null),
  (:o_biz,   :disabled, 'admin',  now(), null),
  (:o_biz,   :actas,   'admin',   now(), now() + interval '1 hour'),
  (:o_biz,   :actas_x, 'admin',   now(), now() - interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :disabled;

-- Known rows, written as the owner (no policy applies): the modules the
-- policy matrix tries are removed so each statement starts from no row, and
-- the organization that already has two modules on below their plan keeps
-- them, with a stored setting.
delete from public.organization_modules
 where organization_id in (:o_free, :o_pro, :o_biz, :o_ent, :o_comp, :o_trial, :o_ended, :o_had)
   and module_id in ('lot_serial', 'reports_advanced', 'ai_shelf_scan', 'instant_size_count', 'sports',
                     'b2b_portal', 'api_access', 'orders', 'returns', 'integrations', 'planning');
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:o_had, 'instant_size_count', true, 'premium', '{"keep":"me"}'::jsonb),
  (:o_had, 'lot_serial',         true, 'premium', '{}'::jsonb);

-- ── The expected answer, from a rank table written out here ─────────────────
create temp table s65_mods (module_id text primary key, rk int not null);
insert into s65_mods values
  ('lot_serial', 2), ('reports_advanced', 2), ('ai_shelf_scan', 2), ('instant_size_count', 2),
  ('sports', 2), ('b2b_portal', 2), ('api_access', 3),
  ('orders', 0), ('returns', 0), ('integrations', 0), ('planning', 0);
create temp table s65_orgs (label text primary key, id uuid not null, admin uuid not null, rk int not null);
insert into s65_orgs values
  ('free',       :o_free,  :a_free,  0), ('pro',        :o_pro,   :a_pro,   1),
  ('business',   :o_biz,   :a_biz,   2), ('enterprise', :o_ent,   :a_ent,   3),
  ('included',   :o_comp,  :a_comp,  99), ('trial',     :o_trial, :a_trial, 2),
  ('ended',      :o_ended, :a_ended, 0), ('had',        :o_had,   :a_had,   0);
grant select on s65_mods, s65_orgs to authenticated, service_role;

create temp table s65_answers on commit drop as
  select o.label, m.module_id, public.org_can_enable_module(o.id, m.module_id) as answer,
         (o.rk >= m.rk) as expected
    from s65_orgs o cross join s65_mods m;
grant select on s65_answers to authenticated;

-- ── PART A: the answer per plan and module (no end user) ────────────────────
select is(
  (select count(*)::int from s65_answers where answer is distinct from expected), 0,
  'A1: for every plan shape and every module the answer is true exactly when the plan reaches the module''s rank (' || (select count(*) from s65_answers) || ' answers)');
select is(
  (select string_agg(label, ',' order by label) from s65_answers where module_id = 'instant_size_count' and answer),
  'business,enterprise,included,trial',
  'A2: instant_size_count is allowed on business, enterprise, a running trial and an included organization, and nowhere else');
select is(
  (select string_agg(m[1] || ':' || m[2], ',' order by m[1])
     from pg_proc p, regexp_matches(p.prosrc, 'when ''([a-z_0-9]+)'' then ([0-9])', 'g') m
    where p.oid = 'public.org_can_enable_module(uuid, text)'::regprocedure
      and m[1] not in ('pro', 'business', 'enterprise')),
  'ai_shelf_scan:2,api_access:3,b2b_portal:2,instant_size_count:2,lot_serial:2,reports_advanced:2,sports:2',
  'A3: the check names exactly the seven modules with a minimum plan, at their ranks');
select is(public.org_can_enable_module('65000000-0000-0000-0000-00000000dead'::uuid, 'instant_size_count'), false,
  'A4: an organization that does not exist cannot turn a module with a plan on');
select is(
  (select count(*)::int from s65_answers where module_id in ('orders', 'returns', 'integrations', 'planning') and not answer),
  0,
  'A5: a module with no minimum plan is allowed on every plan');

-- ── PART B: who is answered ─────────────────────────────────────────────────
-- 'orders' has no minimum plan, so a false here is the member rule alone.
set local "request.jwt.claim.role" to 'authenticated';
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000a2';
set local role to 'authenticated';
select is(public.org_can_enable_module('65000000-0000-0000-0000-0000000000f2'::uuid, 'instant_size_count'), true,
  'B1: an admin of a business organization is answered for it');
select is(public.org_can_enable_module('65000000-0000-0000-0000-0000000000f0'::uuid, 'orders'), false,
  'B2: the same admin gets false for another organization, whatever the module');
reset role;
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000c0';
set local role to 'authenticated';
select is(
  (select string_agg(public.org_can_enable_module(o.id, 'orders')::text, ',' order by o.label) from s65_orgs o),
  'false,false,false,false,false,false,false,false',
  'B3: a signed-in person who belongs to no organization gets false for every organization, also for a module with no plan');
reset role;
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000b3';
set local role to 'authenticated';
select is(public.org_can_enable_module('65000000-0000-0000-0000-0000000000f2'::uuid, 'sports'), true,
  'B4: a viewer is a member and is answered (the policies add the admin role themselves)');
reset role;
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000c1';
set local role to 'authenticated';
select is(public.org_can_enable_module('65000000-0000-0000-0000-0000000000f2'::uuid, 'orders'), false,
  'B5: an invitation that is not accepted is not a member');
reset role;
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000c2';
set local role to 'authenticated';
select is(public.org_can_enable_module('65000000-0000-0000-0000-0000000000f2'::uuid, 'orders'), false,
  'B6: a disabled account is not a member');
reset role;
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000c3';
set local role to 'authenticated';
select is(public.org_can_enable_module('65000000-0000-0000-0000-0000000000f2'::uuid, 'orders'), true,
  'B7: a live act-as grant is a member for the hour it lasts');
reset role;
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000c4';
set local role to 'authenticated';
select is(public.org_can_enable_module('65000000-0000-0000-0000-0000000000f2'::uuid, 'orders'), false,
  'B8: an act-as grant that has expired is not');
reset role;
set local "request.jwt.claim.sub" to '';
set local role to 'service_role';
select is(
  (select string_agg(public.org_can_enable_module(o.id, 'instant_size_count')::text, ',' order by o.label) from s65_orgs o),
  'true,false,true,false,false,true,false,true',
  'B9: the service role (no end user) is answered for every organization by plan alone (business, ended, enterprise, free, had, included, pro, trial)');
reset role;

-- ── PART C: through the policies ────────────────────────────────────────────
-- Each organization's admin tries, for every module, the three statements
-- the web switch and the Data API send: an insert of a row that is on, an
-- update of an existing row to on, and the upsert the Modules page sends.
-- Every attempt is undone. The function reads each outcome as that admin
-- (role and claims set inside it) and returns the attempts that differ from
-- the rank table.
create function pg_temp.policy_matrix(p_manager boolean) returns text language plpgsql as $$
declare
  o record; m record; v_path text; v_out text; v_n bigint; v_exp text; v_mis text := ''; v_cnt int := 0;
begin
  for o in select label, id, case when p_manager then '65000000-0000-0000-0000-0000000000b2'::uuid else admin end as admin, rk from s65_orgs
            where label <> 'had' and (not p_manager or label = 'business') loop
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('request.jwt.claim.sub', o.admin::text, true);
    execute 'set local role authenticated';
    for m in select module_id, rk from s65_mods loop
      foreach v_path in array array['insert', 'update', 'upsert'] loop
        v_out := 'noop';
        begin
          if v_path = 'insert' then
            insert into public.organization_modules (organization_id, module_id, enabled, tier)
            values (o.id, m.module_id, true, 'optional');
          elsif v_path = 'update' then
            insert into public.organization_modules (organization_id, module_id, enabled, tier)
            values (o.id, m.module_id, false, 'optional');
            update public.organization_modules set enabled = true
             where organization_id = o.id and module_id = m.module_id;
          else
            insert into public.organization_modules (organization_id, module_id, enabled, tier)
            values (o.id, m.module_id, true, 'optional')
            on conflict (organization_id, module_id) do update set enabled = excluded.enabled, tier = excluded.tier;
          end if;
          select count(*) into v_n from public.organization_modules
           where organization_id = o.id and module_id = m.module_id and enabled;
          v_out := case when v_n = 1 then 'allowed' else 'noop' end;
          raise exception using errcode = 'XX650', message = 'undo';
        exception
          when sqlstate '42501' then v_out := 'refused';
          when sqlstate 'XX650' then null;
        end;
        v_exp := case when p_manager then 'refused' when o.rk >= m.rk then 'allowed' else 'refused' end;
        v_cnt := v_cnt + 1;
        if v_out is distinct from v_exp then
          v_mis := v_mis || format(' %s/%s/%s=%s(want %s)', o.label, m.module_id, v_path, v_out, v_exp);
        end if;
      end loop;
    end loop;
  end loop;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return v_cnt || ':' || v_mis;
end $$;

select is(pg_temp.policy_matrix(false), '231:',
  'C1: every admin of every plan shape but the one that already has rows, for every module and each of the three statements (231 attempts), is allowed exactly when the plan reaches the module''s rank and is refused with 42501 otherwise');
select is(pg_temp.policy_matrix(true), '33:',
  'C2: a manager of a business organization is refused for every module and statement, as only an admin may write (33 attempts)');

set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000a0';
set local role to 'authenticated';
select throws_ok(
  $$ insert into public.organization_modules (organization_id, module_id, enabled, tier)
     values ('65000000-0000-0000-0000-0000000000f0', 'instant_size_count', true, 'premium') $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'C3: a free admin cannot insert the Instant size count row switched on');
select throws_ok(
  $$ insert into public.organization_modules (organization_id, module_id, tier)
     values ('65000000-0000-0000-0000-0000000000f0', 'instant_size_count', 'premium')
     on conflict (organization_id, module_id) do update set tier = excluded.tier $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'C4: nor a first write that leaves enabled out, whose new row is on by the column default');
select lives_ok(
  $$ insert into public.organization_modules (organization_id, module_id, enabled, tier)
     values ('65000000-0000-0000-0000-0000000000f0', 'instant_size_count', false, 'premium') $$,
  'C5: a free admin can write the row switched off');
reset role;
select is(
  (select enabled::text from public.organization_modules
    where organization_id = :o_free and module_id = 'instant_size_count'),
  'false',
  'C6: and that is the row that exists');

-- ── PART D: a row that is already on below its plan ─────────────────────────
select is(
  (select enabled::text || '|' || (settings ->> 'keep') from public.organization_modules
    where organization_id = :o_had and module_id = 'instant_size_count'),
  'true|me',
  'D1: the row that is on below its plan is as it was left, with its setting');
select is(public.module_enabled(:o_had, 'instant_size_count'), true,
  'D2: module_enabled still answers on for it');
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000a7';
set local role to 'authenticated';
select is(
  (select enabled from public.organization_modules
    where organization_id = '65000000-0000-0000-0000-0000000000f7' and module_id = 'instant_size_count'),
  true,
  'D3: its admin reads it as on');
select throws_ok(
  $$ update public.organization_modules set settings = '{"keep":"changed"}'::jsonb
      where organization_id = '65000000-0000-0000-0000-0000000000f7' and module_id = 'instant_size_count' $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'D4: a change that leaves it on below the plan is refused, as for every module with a plan (lot_serial answers the same)');
select lives_ok(
  $$ update public.organization_modules set enabled = false
      where organization_id = '65000000-0000-0000-0000-0000000000f7' and module_id = 'instant_size_count' $$,
  'D5: its admin can switch it off');
select throws_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = '65000000-0000-0000-0000-0000000000f7' and module_id = 'instant_size_count' $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'D6: and cannot switch it on again below the plan');
reset role;
select is(
  (select enabled::text || '|' || (settings ->> 'keep') from public.organization_modules
    where organization_id = :o_had and module_id = 'instant_size_count'),
  'false|me',
  'D7: the row is off with its setting intact');
update public.organization_modules set enabled = true where organization_id = :o_had and module_id = 'instant_size_count';
select is(
  (select count(*)::int from public.organization_modules where organization_id = :o_had and enabled
      and module_id in ('instant_size_count', 'lot_serial')),
  2,
  'D8: as the owner, both below-plan rows go back on: nothing in the migration or the policies removed them');

-- ── PART E: who may run org_effective_tier ──────────────────────────────────
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000a2';
set local role to 'authenticated';
select throws_ok(
  $$ select public.org_effective_tier('65000000-0000-0000-0000-0000000000f2'::uuid) $$,
  '42501', 'permission denied for function org_effective_tier',
  'E1: a signed-in member cannot run it, for their own organization or any other');
reset role;
set local role to 'anon';
select throws_ok(
  $$ select public.org_effective_tier('65000000-0000-0000-0000-0000000000f2'::uuid) $$,
  '42501', 'permission denied for function org_effective_tier',
  'E2: an anonymous caller cannot');
reset role;
set local role to 'service_role';
select is(public.org_effective_tier('65000000-0000-0000-0000-0000000000f2'::uuid), 'business',
  'E3: the service role can');
reset role;
select is(public.org_effective_tier('65000000-0000-0000-0000-0000000000f2'::uuid), 'business',
  'E4: the owner can');
select is(
  (select string_agg(r, ',' order by r) from (
     select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end as r
       from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where p.oid = 'public.org_effective_tier(uuid)'::regprocedure) x),
  'postgres,service_role',
  'E5: its list of roles is the owner and service_role (no PUBLIC, anon or authenticated)');
set local "request.jwt.claim.sub" to '65000000-0000-0000-0000-0000000000a2';
set local role to 'authenticated';
select lives_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = '65000000-0000-0000-0000-0000000000f2' and module_id = 'lot_serial' $$,
  'E6: the policies still run the check, which runs the helper as its owner, for a member who cannot run the helper');
reset role;

-- ── PART G: the catalog ─────────────────────────────────────────────────────
select is(
  (select md5(p.prosrc) from pg_proc p where p.oid = 'public.org_can_enable_module(uuid, text)'::regprocedure),
  '2f5ff46e9079e8b2e41e05d4d6484b66',
  'G1: the check''s body is the one the migration states');
select ok(
  (select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=public']
          and pg_get_userbyid(p.proowner) = 'postgres' and l.lanname = 'sql'
          and p.prorettype = 'boolean'::regtype
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = 'public.org_can_enable_module(uuid, text)'::regprocedure),
  'G2: SECURITY DEFINER, STABLE, sql, search_path public, owned by postgres, returns boolean');
select is(
  (select string_agg(r, ',' order by r) from (
     select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end as r
       from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where p.oid = 'public.org_can_enable_module(uuid, text)'::regprocedure) x),
  'authenticated,postgres,service_role',
  'G3: the check''s list of roles is authenticated (the policies run it as the member), service_role and the owner');
select is(
  (select md5(p.prosrc) || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|' || array_to_string(p.proconfig, ',')
     from pg_proc p where p.oid = 'public.org_effective_tier(uuid)'::regprocedure),
  'd9e48207b1805f0b05646d56de6ae546|true|s|search_path=public',
  'G4: the plan-tier helper''s body and posture are unchanged');
select is(
  (select md5(p.prosrc) from pg_proc p where p.oid = 'public.is_org_member(uuid)'::regprocedure),
  '76492a6556e9f6a7c33d942aa9726f9f',
  'G5: the membership test the check calls is the body the migration was proven against');
select ok(
  (select obj_description('public.org_can_enable_module(uuid, text)'::regprocedure, 'pg_proc')
          like 'May this organization turn this module on? Answered only to a member%instant_size_count%b2b_portal at Business; api_access at Enterprise.%'),
  'G6: the comment on the check states the member rule and names the modules');
select is(
  (select string_agg(pol.polname || ':' || md5(coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || '|' ||
                                             coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')),
                     ',' order by pol.polname)
     from pg_policy pol where pol.polrelid = 'public.organization_modules'::regclass),
  (select string_agg(pol.polname || ':' || md5(coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || '|' ||
                                             coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')),
                     ',' order by pol.polname)
     from pg_policy pol
    where pol.polrelid = 'public.organization_modules'::regclass
      and pol.polname in ('org_modules_admin_delete', 'org_modules_admin_insert',
                          'org_modules_admin_update', 'org_modules_read')),
  'G7: organization_modules has its four policies and no other');
select is(
  (select count(*)::int from pg_policy where polrelid = 'public.organization_modules'::regclass), 4,
  'G8: organization_modules has exactly four policies');
select is(
  (select string_agg(p.proname, ',' order by p.proname) from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and (p.prosrc ilike '%org_effective_tier%' or p.prosrc ilike '%org_can_enable_module%')),
  'org_can_enable_module',
  'G9: the check is the only function that names the plan-tier helper, and no function calls the check (the two policies ask it)');

-- ── The text the CLI recorded for this migration, run again ─────────────────
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = '0543' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = '0543' and position(p_tag in st) > 0
$$;

-- A block run again after p_prep, ALWAYS undone: 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XX543', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX543' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The state the migration starts from, rebuilt in an undone subtransaction:
-- the check's earlier body (the text below; P2a pins its md5) and the helper
-- run by authenticated.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
create or replace function public.org_can_enable_module(org_id uuid, p_module text)
returns boolean
language sql
stable
security definer
set search_path = public
as $b$
  select
    coalesce((select all_modules_comp from public.organizations where id = org_id), false)
    or (
      case public.org_effective_tier(org_id)
        when 'pro' then 1 when 'business' then 2 when 'enterprise' then 3 else 0
      end
    ) >= (
      case p_module
        when 'lot_serial' then 2
        when 'reports_advanced' then 2
        when 'ai_shelf_scan' then 2
        when 'sports' then 2
        when 'b2b_portal' then 2
        when 'api_access' then 3
        else 0
      end
    );
$b$;
grant execute on function public.org_effective_tier(uuid) to authenticated
$p$
$f$;

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_s65$')::text || '/' || pg_temp.mig_count('$post_s65$')::text,
  '1/1',
  'P0: the CLI recorded the preflight and the post-check exactly once each (this file runs that text)');
select ok(
  pg_temp.try_block('$pre_s65$', null) like '55000:s65_preflight:%org_can_enable_module(uuid,text) drifted%'
  and pg_temp.try_block('$pre_s65$', null) like '%org_effective_tier(uuid) may be run by postgres,service_role%',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the check''s body and the helper''s list of roles');
create function pg_temp.pre_md5() returns text language plpgsql as $$
declare v text;
begin
  begin
    execute pg_temp.pre_state();
    select md5(prosrc) into v from pg_proc where oid = 'public.org_can_enable_module(uuid,text)'::regprocedure;
    raise exception using errcode = 'XX543', message = 'undo';
  exception when sqlstate 'XX543' then
    null;
  end;
  return v;
end $$;
select is(pg_temp.pre_md5(), '9894689a4db8b2d29c5465bcf53b8a76',
  'P2a: the earlier check the starting state is rebuilt with has md5 9894689a..., the one the preflight pins');
select is(pg_temp.try_block('$pre_s65$', pg_temp.pre_state()), 'ok',
  'P2: on the starting state the preflight passes');
select ok(
  pg_temp.try_block('$pre_s65$', pg_temp.pre_state() || $x$;
create or replace function public.org_can_enable_module(org_id uuid, p_module text) returns boolean language sql stable security definer set search_path = public as $b$ select true $b$$x$) like '55000:s65_preflight:%org_can_enable_module(uuid,text) drifted%',
  'P3: a different body for the check is refused');
select is(
  (select string_agg((pg_temp.try_block('$pre_s65$', pg_temp.pre_state() || ';' || x) like '55000:s65_preflight:%org_can_enable_module(uuid,text) drifted%')::text, ',' order by n)
     from (values
       (1, 'alter function public.org_can_enable_module(uuid, text) security invoker'),
       (2, 'alter function public.org_can_enable_module(uuid, text) set search_path = public, pg_temp'),
       (3, 'alter function public.org_can_enable_module(uuid, text) volatile'),
       (4, 'alter function public.org_can_enable_module(uuid, text) reset search_path')) v(n, x)),
  'true,true,true,true',
  'P4: security invoker, another search_path, volatile, or no search_path on the check are each refused');
select is(
  (select string_agg((pg_temp.try_block('$pre_s65$', pg_temp.pre_state() || ';' || x) like '55000:s65_preflight:%org_can_enable_module(uuid,text) may be run by%')::text, ',' order by n)
     from (values
       (1, 'grant execute on function public.org_can_enable_module(uuid, text) to anon'),
       (2, 'grant execute on function public.org_can_enable_module(uuid, text) to public'),
       (3, 'revoke execute on function public.org_can_enable_module(uuid, text) from authenticated'),
       (4, 'revoke execute on function public.org_can_enable_module(uuid, text) from service_role')) v(n, x)),
  'true,true,true,true',
  'P5: a list of roles other than authenticated, service_role and the owner on the check is refused');
select is(
  (select string_agg((pg_temp.try_block('$pre_s65$', pg_temp.pre_state() || ';' || x) like '55000:s65_preflight:%org_effective_tier(uuid) %')::text, ',' order by n)
     from (values
       (1, 'create or replace function public.org_effective_tier(org_id uuid) returns text language plpgsql stable security definer set search_path = public as $b$ begin return ''free''; end $b$'),
       (2, 'alter function public.org_effective_tier(uuid) security invoker'),
       (3, 'alter function public.org_effective_tier(uuid) set search_path = public, pg_temp'),
       (4, 'grant execute on function public.org_effective_tier(uuid) to anon'),
       (5, 'revoke execute on function public.org_effective_tier(uuid) from authenticated'),
       (6, 'revoke execute on function public.org_effective_tier(uuid) from service_role')) v(n, x)),
  'true,true,true,true,true,true',
  'P6: a different body, posture or list of roles for the plan-tier helper is refused');
select is(
  (select string_agg((pg_temp.try_block('$pre_s65$', pg_temp.pre_state() || ';' || x) like '55000:s65_preflight:%is_org_member(uuid) drifted%')::text, ',' order by n)
     from (values
       (1, 'create or replace function public.is_org_member(org_id uuid) returns boolean language sql stable security definer set search_path = public as $b$ select true $b$'),
       (2, 'alter function public.is_org_member(uuid) security invoker')) v(n, x)),
  'true,true',
  'P7: a different body or posture for the membership test is refused');
select is(
  (select string_agg((pg_temp.try_block('$pre_s65$', pg_temp.pre_state() || ';' || x) like '55000:s65_preflight:%organization_modules%')::text, ',' order by n)
     from (values
       (1, 'drop policy org_modules_admin_insert on public.organization_modules'),
       (2, 'drop policy org_modules_admin_update on public.organization_modules'),
       (3, 'alter table public.organization_modules disable row level security'),
       (4, 'alter policy org_modules_admin_insert on public.organization_modules with check (true)'),
       (5, 'alter policy org_modules_admin_update on public.organization_modules to public')) v(n, x)),
  'true,true,true,true,true',
  'P8: a missing write policy, row security off, or a policy that no longer asks the check about a row that is on is refused');
select is(
  pg_temp.try_block('$pre_s65$', pg_temp.pre_state() || $x$;
drop function public.org_effective_tier(uuid) cascade$x$) like '55000:s65_preflight:%',
  true,
  'P9: a missing helper is refused (and its dependents, with it)');

-- ═══ PART Q: the post-check and the whole file, replayed ═══════════════════
select is(pg_temp.try_block('$post_s65$', null), 'ok',
  'Q1: on the state the migration leaves, the post-check passes');
select is(
  (select string_agg((pg_temp.try_block('$post_s65$', x) like '55000:s65_postcheck:%')::text, ',' order by n)
     from (values
       (1, 'create or replace function public.org_can_enable_module(org_id uuid, p_module text) returns boolean language sql stable security definer set search_path = public as $b$ select true $b$'),
       (2, 'alter function public.org_can_enable_module(uuid, text) security invoker'),
       (3, 'alter function public.org_can_enable_module(uuid, text) set search_path = public, pg_temp'),
       (4, 'grant execute on function public.org_can_enable_module(uuid, text) to anon'),
       (5, 'revoke execute on function public.org_can_enable_module(uuid, text) from authenticated')) v(n, x)),
  'true,true,true,true,true',
  'Q2: a different body, posture or list of roles for the check fails the post-check');
select is(
  (select string_agg((pg_temp.try_block('$post_s65$', x) like '55000:s65_postcheck:%')::text, ',' order by n)
     from (values
       (1, 'grant execute on function public.org_effective_tier(uuid) to authenticated'),
       (2, 'grant execute on function public.org_effective_tier(uuid) to anon'),
       (3, 'grant execute on function public.org_effective_tier(uuid) to public'),
       (4, 'revoke execute on function public.org_effective_tier(uuid) from service_role'),
       (5, 'alter function public.org_effective_tier(uuid) security invoker'),
       (6, 'create or replace function public.org_effective_tier(org_id uuid) returns text language plpgsql stable security definer set search_path = public as $b$ begin return ''free''; end $b$')) v(n, x)),
  'true,true,true,true,true,true',
  'Q3: authenticated, anon or PUBLIC able to run the helper, service_role unable to, or a different helper body or posture fails the post-check');
select is(
  pg_temp.try_block('', pg_temp.pre_state()), 'ok',
  'Q4: the whole recorded file, run on the starting state, completes (preflight, restatement, grants, post-check)');
create function pg_temp.whole_file_end_state() returns text language plpgsql as $$
declare v text;
begin
  begin
    execute pg_temp.pre_state();
    execute pg_temp.mig('');
    select md5(p.prosrc) || '|' || coalesce(p.proacl::text, 'null') || '|' ||
           (select coalesce(t.proacl::text, 'null') from pg_proc t where t.oid = 'public.org_effective_tier(uuid)'::regprocedure)
      into v from pg_proc p where p.oid = 'public.org_can_enable_module(uuid,text)'::regprocedure;
    raise exception using errcode = 'XX543', message = 'undo';
  exception when sqlstate 'XX543' then
    null;
  end;
  return v;
end $$;
select is(
  pg_temp.whole_file_end_state(),
  '2f5ff46e9079e8b2e41e05d4d6484b66|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|{postgres=X/postgres,service_role=X/postgres}',
  'Q5: and leaves the stated body, the check''s list of roles and the helper''s list of roles');
select is(
  (select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('org_can_enable_module', 'org_effective_tier')),
  2,
  'Q6: each function exists once (no overload added)');
select is(
  (select count(*)::int from supabase_migrations.schema_migrations m, unnest(m.statements) st
    where m.version = '0543' and st ~* '\mdrop\M\s+(trigger|policy|table)'),
  0,
  'Q7: the file drops no trigger, policy or table');
select * from finish();
rollback;
