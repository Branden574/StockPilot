-- supabase/tests/0529_customer_portal_minimum_plan.test.sql
--
-- 0529 (docket B126): the customer portal module (b2b_portal) is switched on
-- only on the plan it works on, Business and above, in the database as on
-- the web switch. The check is org_can_enable_module, asked by the two write
-- policies on organization_modules (0219) for a row that is on.
--
-- Lines marked (new) fail before 0529; the rest hold before and after and pin
-- what must not move: the other modules with a plan, the modules without
-- one, switching off, who may write, the function's posture, and a row that
-- was already on below the plan.
--
-- Made-up organizations and people. Namespace b1260000. begin/rollback:
-- nothing is left behind.
begin;
select plan(58);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.organization_modules'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set o_free  '''b1260000-0000-0000-0000-0000000000f0'''
\set o_pro   '''b1260000-0000-0000-0000-0000000000f1'''
\set o_biz   '''b1260000-0000-0000-0000-0000000000f2'''
\set o_ent   '''b1260000-0000-0000-0000-0000000000f3'''
\set o_comp  '''b1260000-0000-0000-0000-0000000000f4'''
\set o_trial '''b1260000-0000-0000-0000-0000000000f5'''
\set o_ended '''b1260000-0000-0000-0000-0000000000f6'''
\set o_had   '''b1260000-0000-0000-0000-0000000000f7'''
\set a_free  '''b1260000-0000-0000-0000-0000000000a0'''
\set a_pro   '''b1260000-0000-0000-0000-0000000000a1'''
\set a_biz   '''b1260000-0000-0000-0000-0000000000a2'''
\set a_ent   '''b1260000-0000-0000-0000-0000000000a3'''
\set a_comp  '''b1260000-0000-0000-0000-0000000000a4'''
\set a_trial '''b1260000-0000-0000-0000-0000000000a5'''
\set a_ended '''b1260000-0000-0000-0000-0000000000a6'''
\set a_had   '''b1260000-0000-0000-0000-0000000000a7'''
\set m_biz   '''b1260000-0000-0000-0000-0000000000b2'''

insert into auth.users (id, email, raw_user_meta_data) values
  (:a_free,  'admin-free@b126.test',  '{}'::jsonb),
  (:a_pro,   'admin-pro@b126.test',   '{}'::jsonb),
  (:a_biz,   'admin-biz@b126.test',   '{}'::jsonb),
  (:a_ent,   'admin-ent@b126.test',   '{}'::jsonb),
  (:a_comp,  'admin-comp@b126.test',  '{}'::jsonb),
  (:a_trial, 'admin-trial@b126.test', '{}'::jsonb),
  (:a_ended, 'admin-ended@b126.test', '{}'::jsonb),
  (:a_had,   'admin-had@b126.test',   '{}'::jsonb),
  (:m_biz,   'manager-biz@b126.test', '{}'::jsonb);

insert into public.organizations
  (id, name, slug, plan, access_tier, all_modules_comp, trial_tier, trial_ends_at) values
  (:o_free,  'B126 Free',        'b126-free',  'free', null,         false, null,       null),
  (:o_pro,   'B126 Pro',         'b126-pro',   'free', 'pro',        false, null,       null),
  (:o_biz,   'B126 Business',    'b126-biz',   'free', 'business',   false, null,       null),
  (:o_ent,   'B126 Enterprise',  'b126-ent',   'free', 'enterprise', false, null,       null),
  (:o_comp,  'B126 Included',    'b126-comp',  'free', null,         true,  null,       null),
  (:o_trial, 'B126 Trial',       'b126-trial', 'free', null,         false, 'business', now() + interval '7 days'),
  (:o_ended, 'B126 Trial ended', 'b126-ended', 'free', null,         false, 'business', now() - interval '7 days'),
  (:o_had,   'B126 Had it on',   'b126-had',   'free', null,         false, null,       null);

insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:o_free,  :a_free,  'admin',   now()),
  (:o_pro,   :a_pro,   'admin',   now()),
  (:o_biz,   :a_biz,   'admin',   now()),
  (:o_ent,   :a_ent,   'admin',   now()),
  (:o_comp,  :a_comp,  'admin',   now()),
  (:o_trial, :a_trial, 'admin',   now()),
  (:o_ended, :a_ended, 'admin',   now()),
  (:o_had,   :a_had,   'admin',   now()),
  (:o_biz,   :m_biz,   'manager', now());

-- Known rows, written as the owner (no policy applies): the portal off where
-- a switch is tried, and already ON with a stored setting for the
-- organization that had it on before the rule. o_free starts with no portal
-- row at all (the state of an organization that never touched the switch).
delete from public.organization_modules
 where module_id = 'b2b_portal'
   and organization_id in (:o_free, :o_pro, :o_biz, :o_ent, :o_comp, :o_trial, :o_ended, :o_had);
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:o_pro,   'b2b_portal', false, 'optional', '{}'::jsonb),
  (:o_biz,   'b2b_portal', false, 'optional', '{}'::jsonb),
  (:o_ent,   'b2b_portal', false, 'optional', '{}'::jsonb),
  (:o_comp,  'b2b_portal', false, 'optional', '{}'::jsonb),
  (:o_trial, 'b2b_portal', false, 'optional', '{}'::jsonb),
  (:o_ended, 'b2b_portal', false, 'optional', '{}'::jsonb),
  (:o_had,   'b2b_portal', true,  'optional', '{"pricingMode":"no_charge"}'::jsonb);
insert into public.organization_modules (organization_id, module_id, enabled, tier) values
  (:o_free, 'lot_serial',   false, 'premium'),
  (:o_free, 'integrations', false, 'optional'),
  (:o_free, 'orders',       false, 'optional'),
  (:o_biz,  'lot_serial',   false, 'premium'),
  (:o_biz,  'api_access',   false, 'premium')
on conflict (organization_id, module_id) do update set enabled = false, tier = excluded.tier;

create temp table b126_answers on commit drop as
  select o.label, m.module_id, public.org_can_enable_module(o.id, m.module_id) as answer
    from (values
            ('free', :o_free::uuid), ('pro', :o_pro::uuid), ('business', :o_biz::uuid),
            ('enterprise', :o_ent::uuid), ('included', :o_comp::uuid), ('trial', :o_trial::uuid),
            ('ended', :o_ended::uuid), ('had', :o_had::uuid)) as o(label, id)
   cross join (values
            ('b2b_portal'), ('lot_serial'), ('reports_advanced'), ('ai_shelf_scan'), ('sports'),
            ('api_access'), ('orders'), ('returns'), ('integrations'), ('planning')) as m(module_id);
grant select on b126_answers to authenticated;

-- ── A. The function's answer for the portal, per plan ───────────────────────
select is((select answer from b126_answers where label = 'free' and module_id = 'b2b_portal'), false,
  'A1 (new): free cannot turn the customer portal on');
select is((select answer from b126_answers where label = 'pro' and module_id = 'b2b_portal'), false,
  'A2 (new): pro cannot turn the customer portal on');
select is((select answer from b126_answers where label = 'ended' and module_id = 'b2b_portal'), false,
  'A3 (new): a business trial that has ended cannot turn it on');
select is((select answer from b126_answers where label = 'had' and module_id = 'b2b_portal'), false,
  'A4 (new): a free organization that already has it on gets the same answer as any free organization');
select is((select answer from b126_answers where label = 'business' and module_id = 'b2b_portal'), true,
  'A5: business can turn it on');
select is((select answer from b126_answers where label = 'enterprise' and module_id = 'b2b_portal'), true,
  'A6: enterprise can turn it on');
select is((select answer from b126_answers where label = 'included' and module_id = 'b2b_portal'), true,
  'A7: an organization with every module included can turn it on');
select is((select answer from b126_answers where label = 'trial' and module_id = 'b2b_portal'), true,
  'A8: a running business trial can turn it on');
select is(public.org_can_enable_module('b1260000-0000-0000-0000-00000000dead'::uuid, 'b2b_portal'), false,
  'A9 (new): an organization that does not exist cannot turn it on');

-- ── B. Every other module answers as before ─────────────────────────────────
select is(
  (select string_agg(label || ':' || module_id, ',' order by label, module_id)
     from b126_answers
    where module_id in ('lot_serial', 'reports_advanced', 'ai_shelf_scan', 'sports') and answer),
  (select string_agg(l || ':' || m, ',' order by l, m)
     from unnest(array['business', 'enterprise', 'included', 'trial']) l
    cross join unnest(array['lot_serial', 'reports_advanced', 'ai_shelf_scan', 'sports']) m),
  'B1: lot_serial, reports_advanced, ai_shelf_scan and sports are allowed on business, enterprise, the trial and the included organization, and nowhere else');
select is(
  (select string_agg(label, ',' order by label) from b126_answers where module_id = 'api_access' and answer),
  'enterprise,included',
  'B2: api_access is allowed on enterprise and for the included organization only');
select is(
  (select count(*)::int from b126_answers
    where module_id in ('orders', 'returns', 'integrations', 'planning') and not answer),
  0,
  'B3: a module with no minimum plan is allowed on every plan');

-- ── C. Below the plan, through the policies ─────────────────────────────────
set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a0';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select throws_ok(
  $$ insert into public.organization_modules (organization_id, module_id, enabled, tier)
     values ('b1260000-0000-0000-0000-0000000000f0', 'b2b_portal', true, 'optional') $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'C1 (new): a free admin cannot insert the portal row switched on');
select throws_ok(
  $$ insert into public.organization_modules (organization_id, module_id, enabled, tier)
     values ('b1260000-0000-0000-0000-0000000000f0', 'b2b_portal', true, 'optional')
     on conflict (organization_id, module_id) do update set enabled = excluded.enabled $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'C2 (new): nor through the upsert the web switch sends');
select throws_ok(
  $$ insert into public.organization_modules (organization_id, module_id, tier, settings)
     values ('b1260000-0000-0000-0000-0000000000f0', 'b2b_portal', 'optional', '{"pricingMode":"priced"}'::jsonb)
     on conflict (organization_id, module_id) do update set settings = excluded.settings $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'C3 (new): nor by a first write that leaves enabled out, whose new row would be on by the column default');
select is(
  (select count(*)::int from public.organization_modules
    where organization_id = 'b1260000-0000-0000-0000-0000000000f0' and module_id = 'b2b_portal'),
  0,
  'C4 (new): no portal row was written for the free organization');
select throws_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f0' and module_id = 'lot_serial' $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'C5: the refusal is the one lot_serial has given below its plan since 0219');
select lives_ok(
  $$ insert into public.organization_modules (organization_id, module_id, enabled, tier)
     values ('b1260000-0000-0000-0000-0000000000f0', 'b2b_portal', false, 'optional') $$,
  'C6: a free admin can write the portal row switched off');
select lives_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f0' and module_id in ('integrations', 'orders') $$,
  'C7: a free admin still turns on modules that have no minimum plan (Orders, which the portal needs, among them)');
select is(
  (select string_agg(module_id || ':' || enabled::text, ',' order by module_id)
     from public.organization_modules
    where organization_id = 'b1260000-0000-0000-0000-0000000000f0'
      and module_id in ('b2b_portal', 'integrations', 'orders', 'lot_serial')),
  'b2b_portal:false,integrations:true,lot_serial:false,orders:true',
  'C8: after all of that the free organization has Orders and Integrations on, the portal and lot_serial off');
reset role;

set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a1';
set local role to 'authenticated';
select throws_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f1' and module_id = 'b2b_portal' $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'C9 (new): a pro admin cannot switch the portal on');
reset role;

set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a6';
set local role to 'authenticated';
select throws_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f6' and module_id = 'b2b_portal' $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'C10 (new): nor an admin whose business trial has ended');
reset role;
select is(
  (select count(*)::int from public.organization_modules
    where organization_id in (:o_pro, :o_ended) and module_id = 'b2b_portal' and enabled),
  0,
  'C11 (new): both rows are still off');

-- ── D. At the plan, through the policies ────────────────────────────────────
set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a2';
set local role to 'authenticated';
select lives_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f2' and module_id = 'b2b_portal' $$,
  'D1: a business admin switches the portal on');
select lives_ok(
  $$ update public.organization_modules set settings = '{"pricingMode":"priced"}'::jsonb
      where organization_id = 'b1260000-0000-0000-0000-0000000000f2' and module_id = 'b2b_portal' $$,
  'D2: and changes a setting on it');
select lives_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f2' and module_id = 'lot_serial' $$,
  'D3: lot_serial switches on at business as before');
select throws_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f2' and module_id = 'api_access' $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'D4: api_access is still refused at business');
reset role;
select is(
  (select enabled::text || '|' || (settings ->> 'pricingMode') from public.organization_modules
    where organization_id = :o_biz and module_id = 'b2b_portal'),
  'true|priced',
  'D5: the business row is on with the saved setting');

set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a3';
set local role to 'authenticated';
select lives_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f3' and module_id = 'b2b_portal' $$,
  'D6: an enterprise admin switches the portal on');
reset role;
set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a4';
set local role to 'authenticated';
select lives_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f4' and module_id = 'b2b_portal' $$,
  'D7: the admin of an organization with every module included switches it on');
reset role;
set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a5';
set local role to 'authenticated';
select lives_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f5' and module_id = 'b2b_portal' $$,
  'D8: an admin on a running business trial switches it on');
reset role;
select is(
  (select count(*)::int from public.organization_modules
    where organization_id in (:o_biz, :o_ent, :o_comp, :o_trial) and module_id = 'b2b_portal' and enabled),
  4,
  'D9: all four rows are on');

-- ── E. Who may write is unchanged ───────────────────────────────────────────
-- An update that matches no row the caller may change says nothing: the
-- rows are read afterwards, as the owner.
set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000b2';
set local role to 'authenticated';
select lives_ok(
  $$ update public.organization_modules set enabled = false
      where organization_id = 'b1260000-0000-0000-0000-0000000000f2' and module_id = 'b2b_portal' $$,
  'E1: a manager''s switch-off of the portal is not an error');
reset role;
set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a2';
set local role to 'authenticated';
select lives_ok(
  $$ update public.organization_modules set enabled = false
      where organization_id = 'b1260000-0000-0000-0000-0000000000f3' and module_id = 'b2b_portal' $$,
  'E2: nor is an admin''s switch-off of another organization''s portal');
reset role;
select is(
  (select count(*)::int from public.organization_modules
    where organization_id in (:o_biz, :o_ent) and module_id = 'b2b_portal' and enabled),
  2,
  'E3: and neither changed a row: only an admin of the organization writes its module rows');

-- ── F. A row that was already on below the plan ─────────────────────────────
select is(
  (select enabled::text || '|' || (settings ->> 'pricingMode') from public.organization_modules
    where organization_id = :o_had and module_id = 'b2b_portal'),
  'true|no_charge',
  'F1: the row that was on below the plan is still on, with its setting');
select is(public.module_enabled(:o_had, 'b2b_portal'), true,
  'F2: module_enabled still answers on for it');

set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a7';
set local role to 'authenticated';
select is(
  (select enabled from public.organization_modules
    where organization_id = 'b1260000-0000-0000-0000-0000000000f7' and module_id = 'b2b_portal'),
  true,
  'F3: its admin reads it as on');
select throws_ok(
  $$ update public.organization_modules set settings = '{"pricingMode":"priced"}'::jsonb
      where organization_id = 'b1260000-0000-0000-0000-0000000000f7' and module_id = 'b2b_portal' $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'F4 (new): a change that leaves it on below the plan is refused, as for every module with a plan');
reset role;
select is(
  (select enabled::text || '|' || (settings ->> 'pricingMode') from public.organization_modules
    where organization_id = :o_had and module_id = 'b2b_portal'),
  'true|no_charge',
  'F5: the refused change left the row exactly as it was');

set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a7';
set local role to 'authenticated';
select lives_ok(
  $$ update public.organization_modules set enabled = false
      where organization_id = 'b1260000-0000-0000-0000-0000000000f7' and module_id = 'b2b_portal' $$,
  'F6: its admin can switch it off');
select throws_ok(
  $$ update public.organization_modules set enabled = true
      where organization_id = 'b1260000-0000-0000-0000-0000000000f7' and module_id = 'b2b_portal' $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'F7 (new): and cannot switch it on again below the plan');
select lives_ok(
  $$ update public.organization_modules set settings = '{"pricingMode":"priced"}'::jsonb
      where organization_id = 'b1260000-0000-0000-0000-0000000000f7' and module_id = 'b2b_portal' $$,
  'F8: a change to the row while it is off is accepted');
reset role;

-- ── H. The plan shapes real organizations have, and the two statements the
-- web sends to a row that is already on ───────────────────────────────────
-- Made-up organizations written as the owner. The plan comes from the plan
-- column with a subscription id (the ordinary paying organization), from
-- the plan column alone, from a set tier over a subscription, and from a
-- running trial under a subscription (the subscription wins, as on the web).
insert into public.organizations
  (id, name, slug, plan, access_tier, stripe_subscription_id, all_modules_comp, trial_tier, trial_ends_at) values
  ('b1260000-0000-0000-0000-0000000000e1', 'B126 Pays Business',  'b126-paybiz',  'business', null,   'sub_b126_madeup_1', false, null,       null),
  ('b1260000-0000-0000-0000-0000000000e2', 'B126 Pays Pro',       'b126-paypro',  'pro',      null,   'sub_b126_madeup_2', false, null,       null),
  ('b1260000-0000-0000-0000-0000000000e3', 'B126 Base Business',  'b126-basebiz', 'business', null,   null,                false, null,       null),
  ('b1260000-0000-0000-0000-0000000000e4', 'B126 Set Free',       'b126-setfree', 'business', 'free', 'sub_b126_madeup_4', false, null,       null),
  ('b1260000-0000-0000-0000-0000000000e5', 'B126 Sub Free Trial', 'b126-subfree', 'free',     null,   'sub_b126_madeup_5', false, 'business', now() + interval '7 days');
-- Re-pinned by fix/module-plan-check-names-every-module: G1 pins the body of that branch; H1-H5 run with no end user.
set local "request.jwt.claim.sub" to '';
select is(public.org_can_enable_module('b1260000-0000-0000-0000-0000000000e1'::uuid, 'b2b_portal'), true,
  'H1: plan business with a subscription can turn the portal on');
select is(public.org_can_enable_module('b1260000-0000-0000-0000-0000000000e2'::uuid, 'b2b_portal'), false,
  'H2: plan pro with a subscription cannot');
select is(public.org_can_enable_module('b1260000-0000-0000-0000-0000000000e3'::uuid, 'b2b_portal'), true,
  'H3: plan business with no subscription can');
select is(public.org_can_enable_module('b1260000-0000-0000-0000-0000000000e4'::uuid, 'b2b_portal'), false,
  'H4: a set tier of free over a business subscription cannot');
select is(public.org_can_enable_module('b1260000-0000-0000-0000-0000000000e5'::uuid, 'b2b_portal'), false,
  'H5: a subscription on free under a running business trial cannot (the subscription wins)');

-- The row that was already on, below the plan: put it back on as the owner,
-- then send each statement as its admin.
update public.organization_modules set enabled = true, settings = '{"pricingMode":"no_charge"}'::jsonb
 where organization_id = :o_had and module_id = 'b2b_portal';
set local "request.jwt.claim.sub" to 'b1260000-0000-0000-0000-0000000000a7';
set local role to 'authenticated';
select throws_ok(
  $$ insert into public.organization_modules (organization_id, module_id, tier, settings)
     values ('b1260000-0000-0000-0000-0000000000f7', 'b2b_portal', 'optional', '{"pricingMode":"priced"}'::jsonb)
     on conflict (organization_id, module_id) do update set settings = excluded.settings $$,
  '42501', 'new row violates row-level security policy for table "organization_modules"',
  'H6 (new): the pricing save''s upsert to the row that is already on is refused below the plan');
select lives_ok(
  $$ insert into public.organization_modules (organization_id, module_id, enabled, tier)
     values ('b1260000-0000-0000-0000-0000000000f7', 'b2b_portal', false, 'optional')
     on conflict (organization_id, module_id) do update set enabled = excluded.enabled, tier = excluded.tier $$,
  'H7: the switch-off the Modules page sends (an upsert) is accepted below the plan');
reset role;
select is(
  (select enabled::text || '|' || (settings ->> 'pricingMode') from public.organization_modules
    where organization_id = :o_had and module_id = 'b2b_portal'),
  'false|no_charge',
  'H8: the row is off and its setting is intact');
select is(
  (select count(*)::int from public.organization_modules
    where organization_id = :o_had and module_id = 'b2b_portal'),
  1,
  'H9: still one row for it');

-- ── G. The function, as the catalog sees it ─────────────────────────────────
select is(
  (select md5(p.prosrc) from pg_proc p
    where p.oid = 'public.org_can_enable_module(uuid, text)'::regprocedure),
  '2f5ff46e9079e8b2e41e05d4d6484b66',
  'G1: the body is the one the latest restatement of the check states');
select ok(
  (select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=public']
          and pg_get_userbyid(p.proowner) = 'postgres'
     from pg_proc p where p.oid = 'public.org_can_enable_module(uuid, text)'::regprocedure),
  'G2: still SECURITY DEFINER, STABLE, search_path public, owned by postgres');
select ok(
  not has_function_privilege('anon', 'public.org_can_enable_module(uuid, text)', 'execute')
  and not exists (
        select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         where p.oid = 'public.org_can_enable_module(uuid, text)'::regprocedure and a.grantee = 0),
  'G3: anon and PUBLIC hold no EXECUTE');
select ok(
  has_function_privilege('authenticated', 'public.org_can_enable_module(uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.org_can_enable_module(uuid, text)', 'execute'),
  'G4: authenticated (the policies run it as the member) and service_role keep EXECUTE');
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
  'G5: organization_modules has its four policies and no other');
select is(
  (select count(*)::int from pg_policy where polrelid = 'public.organization_modules'::regclass),
  4,
  'G6: organization_modules has exactly four policies');
select * from finish();
rollback;
