-- 0526: apply_industry_pack applies an industry template in one transaction
-- (docket B9).
--
-- Made-up organizations and people only. Three organizations: A (business
-- plan), B (another organization, for the "not yours" refusals) and C (free
-- plan, for a module the plan does not include).
--
-- Before 0526 every line that names the function fails (it does not exist);
-- the fixture lines F1 to F3 pass either way.
begin;
select plan(51);

\set org_a   '''b9526000-0000-0000-0000-00000000000a'''
\set org_b   '''b9526000-0000-0000-0000-00000000000b'''
\set org_c   '''b9526000-0000-0000-0000-00000000000c'''
\set owner_a '''b9526000-0000-0000-0000-0000000000a1'''
\set admin_a '''b9526000-0000-0000-0000-0000000000a2'''
\set mgr_a   '''b9526000-0000-0000-0000-0000000000a3'''
\set staff_a '''b9526000-0000-0000-0000-0000000000a4'''
\set admin_b '''b9526000-0000-0000-0000-0000000000b1'''
\set admin_c '''b9526000-0000-0000-0000-0000000000c1'''

insert into auth.users (id, email) values
  (:owner_a, 'owner-a-0526@test.local'), (:admin_a, 'admin-a-0526@test.local'),
  (:mgr_a,   'mgr-a-0526@test.local'),   (:staff_a, 'staff-a-0526@test.local'),
  (:admin_b, 'admin-b-0526@test.local'), (:admin_c, 'admin-c-0526@test.local');
insert into public.organizations (id, name, slug, plan) values
  (:org_a, 'Template Org A', 'template-org-a-0526', 'business'),
  (:org_b, 'Template Org B', 'template-org-b-0526', 'business'),
  (:org_c, 'Template Org C', 'template-org-c-0526', 'free');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org_a, :owner_a, 'owner',   now()),
  (:org_a, :admin_a, 'admin',   now()),
  (:org_a, :mgr_a,   'manager', now()),
  (:org_a, :staff_a, 'staff',   now()),
  (:org_b, :admin_b, 'admin',   now()),
  (:org_c, :admin_c, 'admin',   now());

-- Organization A: one label it changed itself, one still the default, one
-- empty. A module that is already on, with a stamp of its own (suppliers),
-- and a module outside every list below that is on and must stay on
-- (rentals).
update public.organizations
   set terminology = jsonb_build_object(
         'charter_singular', 'Campus', 'charter_plural', 'Charters',
         'warehouse_singular', '', 'warehouse_plural', 'Warehouses')
 where id = :org_a;
update public.organization_modules
   set enabled = true, enabled_at = '2020-02-02 00:00:00+00', enabled_by = :owner_a
 where organization_id = :org_a and module_id = 'suppliers';

create temporary table _b9_state on commit drop as
  select organization_id, module_id, enabled, tier, enabled_at, enabled_by
    from public.organization_modules
   where organization_id in (:org_a, :org_b, :org_c);
grant select on _b9_state to authenticated;

create function pg_temp.b9_modules_changed() returns integer language sql as $$
  select count(*)::int
    from _b9_state s
    join public.organization_modules m using (organization_id, module_id)
   where (m.enabled, m.tier, m.enabled_at, m.enabled_by)
         is distinct from (s.enabled, s.tier, s.enabled_at, s.enabled_by)
$$;

-- ── F. The fixture the file stands on ──────────────────────────────────────
select is(
  (select count(*)::int from public.organization_modules
    where organization_id in (:org_a, :org_c)
      and module_id in ('planning', 'live_tracking', 'lot_serial') and not enabled),
  6,
  'F1: planning, live_tracking and lot_serial start OFF in organizations A and C');
select is(
  (select array_agg(domain_pack order by id) from public.organizations where id in (:org_a, :org_b, :org_c)),
  array['charter_school', 'charter_school', 'charter_school'],
  'F2: the three organizations start on the default template');
select ok(
  public.org_can_enable_module(:org_a, 'lot_serial') and not public.org_can_enable_module(:org_c, 'lot_serial'),
  'F3: lot_serial is within organization A''s plan and outside organization C''s');

-- ── C. The function, as the catalog sees it ────────────────────────────────
select has_function('public', 'apply_industry_pack', array['uuid', 'text', 'jsonb', 'jsonb'],
  'C1: public.apply_industry_pack(uuid, text, jsonb, jsonb) exists');
select is(
  (select p.prosecdef from pg_proc p
    where p.oid = to_regprocedure('public.apply_industry_pack(uuid, text, jsonb, jsonb)')),
  false,
  'C2: SECURITY INVOKER: it writes as the caller, under the caller''s row level security');
select ok(
  (select exists (select 1 from unnest(p.proconfig) c where c = 'search_path=public, pg_temp')
     from pg_proc p where p.oid = to_regprocedure('public.apply_industry_pack(uuid, text, jsonb, jsonb)')),
  'C3: search_path is pinned, pg_temp last');
select is(
  (select string_agg(r, ',' order by r) from unnest(array['anon', 'authenticated', 'service_role']) r
    where has_function_privilege(r, to_regprocedure('public.apply_industry_pack(uuid, text, jsonb, jsonb)'), 'execute')),
  'authenticated',
  'C4: EXECUTE is for authenticated only: not anon, not service_role');
select is(
  (select count(*)::int from aclexplode((select p.proacl from pg_proc p
     where p.oid = to_regprocedure('public.apply_industry_pack(uuid, text, jsonb, jsonb)'))) a where a.grantee = 0),
  0,
  'C5: nothing for PUBLIC');
select ok(
  (select p.prosrc ~* 'for\s+no\s+key\s+update' and p.prosrc !~* 'for\s+update'
     from pg_proc p where p.oid = to_regprocedure('public.apply_industry_pack(uuid, text, jsonb, jsonb)')),
  'C6: the organization''s row is taken FOR NO KEY UPDATE, the lock of a plain UPDATE, and nowhere FOR UPDATE');

-- ── R. Who is refused ──────────────────────────────────────────────────────
set local "request.jwt.claim.role" to 'authenticated';

-- No signed-in person at all.
set local "request.jwt.claim.sub" to '';
set local role to 'authenticated';
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning","tier":"optional"}]'::jsonb, '{}'::jsonb)
$$, '42501', 'Only owners and admins can apply an industry template.',
  'R1: a call with no signed-in person is refused');

set local role to postgres;
set local "request.jwt.claim.sub" to 'b9526000-0000-0000-0000-0000000000a4';
set local role to 'authenticated';
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning","tier":"optional"}]'::jsonb, '{}'::jsonb)
$$, '42501', 'Only owners and admins can apply an industry template.',
  'R2: staff of the organization are refused');

set local role to postgres;
set local "request.jwt.claim.sub" to 'b9526000-0000-0000-0000-0000000000a3';
set local role to 'authenticated';
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning","tier":"optional"}]'::jsonb, '{}'::jsonb)
$$, '42501', 'Only owners and admins can apply an industry template.',
  'R3: a manager of the organization is refused');

-- An admin, of another organization.
set local role to postgres;
set local "request.jwt.claim.sub" to 'b9526000-0000-0000-0000-0000000000b1';
set local role to 'authenticated';
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning","tier":"optional"}]'::jsonb, '{}'::jsonb)
$$, '42501', 'Only owners and admins can apply an industry template.',
  'R4: an admin of ANOTHER organization is refused for this organization''s id');
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-0000000dead0', 'distribution',
    '[{"module_id":"planning","tier":"optional"}]'::jsonb, '{}'::jsonb)
$$, '42501', 'Only owners and admins can apply an industry template.',
  'R5: an organization that does not exist gets the same answer as one that is not yours');
select throws_ok($$
  select public.apply_industry_pack(null, 'distribution', '[]'::jsonb, '{}'::jsonb)
$$, '42501', 'Only owners and admins can apply an industry template.',
  'R6: no organization id is refused the same way');

set local role to postgres;
select is(pg_temp.b9_modules_changed(), 0, 'R7: none of the refused calls changed a module row');
select is(
  (select array_agg(domain_pack order by id) from public.organizations where id in (:org_a, :org_b, :org_c)),
  array['charter_school', 'charter_school', 'charter_school'],
  'R8: none of the refused calls changed a template');

-- ── S. Arguments that are not the shape described ──────────────────────────
set local "request.jwt.claim.sub" to 'b9526000-0000-0000-0000-0000000000a2';
set local role to 'authenticated';
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '{"module_id":"planning","tier":"optional"}'::jsonb, '{}'::jsonb)
$$, '22023', 'Invalid industry pack contents.', 'S1: a module list that is not a list is refused');
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning","tier":"optional"}]'::jsonb, '[]'::jsonb)
$$, '22023', 'Invalid industry pack contents.', 'S2: labels that are not a map are refused');
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning","tier":"core"}]'::jsonb, '{}'::jsonb)
$$, '22023', 'Invalid industry pack contents.', 'S3: a core tier is refused: core modules have no switch');
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning","tier":"optional"},{"module_id":"planning","tier":"premium"}]'::jsonb, '{}'::jsonb)
$$, '22023', 'Invalid industry pack contents.', 'S4: the same module listed twice is refused');
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning"}, "live_tracking"]'::jsonb, '{}'::jsonb)
$$, '22023', 'Invalid industry pack contents.', 'S5: an entry without a tier, or that is not an object, is refused');
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', null,
    '[{"module_id":"planning","tier":"optional"}]'::jsonb, '{}'::jsonb)
$$, '22023', 'Invalid industry pack contents.', 'S6: no template name is refused');
select throws_ok(format($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning","tier":"optional"}]'::jsonb, jsonb_build_object('warehouse_plural', %L))
$$, repeat('x', 41)), '22023', 'Invalid industry pack contents.',
  'S7: a label longer than 40 characters is refused, for a key the organization would not even take it for');

-- ── A. All or nothing ──────────────────────────────────────────────────────
-- A1/A2: the write of the organization's row is made to fail AFTER the
-- modules were switched on. The forcing trigger reads the module row it finds
-- at that moment and says so in its message, which proves the failure came
-- part-way and not before the first write.
set local role to postgres;
create function pg_temp.b9_force_failure() returns trigger language plpgsql as $$
begin
  raise exception 'forced failure; planning on at this point: %',
    (select m.enabled from public.organization_modules m
      where m.organization_id = new.id and m.module_id = 'planning')
    using errcode = 'P0001';
end $$;
grant execute on function pg_temp.b9_force_failure() to authenticated;
create trigger b9_force_failure before update on public.organizations
  for each row when (new.id = 'b9526000-0000-0000-0000-00000000000a'::uuid)
  execute function pg_temp.b9_force_failure();

set local role to 'authenticated';
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"planning","tier":"optional"},{"module_id":"lot_serial","tier":"premium"}]'::jsonb,
    '{"charter_plural":"Accounts"}'::jsonb)
$$, 'P0001', 'forced failure; planning on at this point: t',
  'A1: the second write fails after the modules were switched on');
set local role to postgres;
select is(pg_temp.b9_modules_changed(), 0,
  'A2: and the modules are back as they were: nothing of the call is kept');
select is(
  (select jsonb_build_array(domain_pack, terminology) from public.organizations where id = :org_a),
  jsonb_build_array('charter_school', jsonb_build_object(
    'charter_singular', 'Campus', 'charter_plural', 'Charters',
    'warehouse_singular', '', 'warehouse_plural', 'Warehouses')),
  'A3: and the template and the labels are as they were');
drop trigger b9_force_failure on public.organizations;

-- A4/A5: a template name the column does not allow fails at the same place,
-- by the column's own CHECK.
set local role to 'authenticated';
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'not_a_template',
    '[{"module_id":"planning","tier":"optional"}]'::jsonb, '{}'::jsonb)
$$, '23514', null,
  'A4: a template name the column does not allow is refused by the column''s CHECK');
set local role to postgres;
select is(pg_temp.b9_modules_changed(), 0, 'A5: and the module it listed is still off');

-- A6/A7: a module the plan does not include. Organization C is on the free
-- plan: planning is within it, lot_serial is not. The policy refuses the row,
-- and planning is not switched on either.
set local "request.jwt.claim.sub" to 'b9526000-0000-0000-0000-0000000000c1';
set local role to 'authenticated';
select throws_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000c', 'agriculture_food',
    '[{"module_id":"planning","tier":"optional"},{"module_id":"lot_serial","tier":"premium"}]'::jsonb,
    '{"charter_singular":"Grower"}'::jsonb)
$$, '42501', null,
  'A6: a module outside the organization''s plan is refused by the same policy as a direct write');
set local role to postgres;
select is(pg_temp.b9_modules_changed(), 0,
  'A7: and the module that WAS within the plan is not switched on either');
select is(
  (select jsonb_build_array(domain_pack, terminology->>'charter_singular') from public.organizations where id = :org_c),
  jsonb_build_array('charter_school', 'Charter'),
  'A8: and organization C keeps its template and labels');

-- ── P. A full apply ────────────────────────────────────────────────────────
-- suppliers is listed and already on; rentals is on and not listed.
set local "request.jwt.claim.sub" to 'b9526000-0000-0000-0000-0000000000a2';
set local role to 'authenticated';
create temporary table _b9_answer on commit drop as
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"suppliers","tier":"optional"},{"module_id":"planning","tier":"optional"},{"module_id":"lot_serial","tier":"premium"}]'::jsonb,
    '{"charter_singular":"Account","charter_plural":"Accounts","warehouse_singular":"Depot","warehouse_plural":"","not_a_label":"x"}'::jsonb) as a;
set local role to postgres;

select is((select a->'after'->'modulesEnabled' from _b9_answer), '["lot_serial", "planning"]'::jsonb,
  'P1: the answer names the two modules this call switched on, and not the one that was on already');
select is(
  (select array_agg(module_id order by module_id) from public.organization_modules
    where organization_id = :org_a and module_id in ('planning', 'lot_serial') and enabled
      and enabled_by = :admin_a and enabled_at = now()),
  array['lot_serial', 'planning'],
  'P2: both are on, stamped with the caller and the time of the call');
select is(
  (select jsonb_build_array(enabled, enabled_at, enabled_by) from public.organization_modules
    where organization_id = :org_a and module_id = 'suppliers'),
  jsonb_build_array(true, '2020-02-02 00:00:00+00'::timestamptz, :owner_a::uuid),
  'P3: a listed module that was already on keeps who switched it on and when');
select is(
  (select count(*)::int from _b9_state s
     join public.organization_modules m using (organization_id, module_id)
    where s.organization_id = :org_a and s.module_id not in ('planning', 'lot_serial')
      and (m.enabled, m.tier, m.enabled_at, m.enabled_by) is distinct from (s.enabled, s.tier, s.enabled_at, s.enabled_by)),
  0,
  'P4: every other module row is untouched: nothing outside the list is switched off or on');
select is((select domain_pack from public.organizations where id = :org_a), 'distribution',
  'P5: the organization carries the template');
select is(
  (select terminology from public.organizations where id = :org_a),
  jsonb_build_object('charter_singular', 'Campus', 'charter_plural', 'Accounts',
                     'warehouse_singular', 'Depot', 'warehouse_plural', 'Warehouses'),
  'P6: the label the organization changed is kept, the default one and the empty one are filled, an empty offer and an unknown key change nothing');
select is(
  (select jsonb_build_array(a->'before'->>'domainPack', a->'after'->>'domainPack',
                            a->'before'->'terminology'->>'charter_plural', a->'after'->'terminology'->>'charter_plural')
     from _b9_answer),
  '["charter_school", "distribution", "Charters", "Accounts"]'::jsonb,
  'P7: the answer carries the template and labels before and after');
select ok(
  (select (a->'before'->'enabled') @> '["suppliers", "rentals"]'::jsonb
      and not (a->'before'->'enabled') @> '["planning"]'::jsonb
      and (a->'after'->'enabled') @> '["suppliers", "rentals", "planning", "lot_serial"]'::jsonb
     from _b9_answer),
  'P8: the answer lists the modules that were on before and the ones on after');
select is(
  (select array_agg(domain_pack order by id) from public.organizations where id in (:org_b, :org_c)),
  array['charter_school', 'charter_school'],
  'P9: the other organizations are untouched');

-- ── I. A second apply of the same template ─────────────────────────────────
-- now() is the same for the whole transaction, so the stamps of the first
-- apply are moved to a time and a person of their own first: a second stamp
-- would show.
update public.organization_modules
   set enabled_at = '2021-03-03 00:00:00+00', enabled_by = :owner_a
 where organization_id = :org_a and module_id in ('planning', 'lot_serial');
create temporary table _b9_state2 on commit drop as
  select module_id, enabled, tier, enabled_at, enabled_by, settings
    from public.organization_modules where organization_id = :org_a;
grant select on _b9_state2 to authenticated;

set local role to 'authenticated';
create temporary table _b9_answer2 on commit drop as
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'distribution',
    '[{"module_id":"suppliers","tier":"optional"},{"module_id":"planning","tier":"optional"},{"module_id":"lot_serial","tier":"premium"}]'::jsonb,
    '{"charter_singular":"Account","charter_plural":"Accounts","warehouse_singular":"Depot","warehouse_plural":"","not_a_label":"x"}'::jsonb) as a;
set local role to postgres;

select is((select a->'after'->'modulesEnabled' from _b9_answer2), '[]'::jsonb,
  'I1: the second apply switches nothing on');
select is(
  (select count(*)::int from _b9_state2 s
     join public.organization_modules m on m.organization_id = :org_a and m.module_id = s.module_id
    where (m.enabled, m.tier, m.enabled_at, m.enabled_by, m.settings)
          is distinct from (s.enabled, s.tier, s.enabled_at, s.enabled_by, s.settings)),
  0,
  'I2: and changes no module row: every stamp is kept');
select is(
  (select jsonb_build_array(domain_pack, terminology) from public.organizations where id = :org_a),
  jsonb_build_array('distribution', jsonb_build_object(
    'charter_singular', 'Campus', 'charter_plural', 'Accounts',
    'warehouse_singular', 'Depot', 'warehouse_plural', 'Warehouses')),
  'I3: the template and the labels are the same as after the first apply');
select is((select (a->'before') - 'enabled'::text from _b9_answer2),
  (select ((a->'after') - 'enabled'::text) - 'modulesEnabled'::text from _b9_answer2),
  'I4: its answer says the template and the labels did not change');
select is((select a->'before'->'enabled' from _b9_answer2), (select a->'after'->'enabled' from _b9_answer2),
  'I5: and that the same modules are on');

-- ── O. The owner, and a different template afterwards ──────────────────────
set local "request.jwt.claim.sub" to 'b9526000-0000-0000-0000-0000000000a1';
set local role to 'authenticated';
select lives_ok($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000a', 'light_3pl',
    '[{"module_id":"live_tracking","tier":"optional"}]'::jsonb,
    '{"charter_singular":"Client","charter_plural":"Clients"}'::jsonb)
$$, 'O1: the owner may apply a template too');
set local role to postgres;
select is(
  (select jsonb_build_array(o.domain_pack, o.terminology->>'charter_singular', o.terminology->>'charter_plural',
            (select bool_and(m.enabled) from public.organization_modules m
              where m.organization_id = o.id and m.module_id in ('planning', 'lot_serial', 'live_tracking', 'rentals')))
     from public.organizations o where o.id = :org_a),
  jsonb_build_array('light_3pl', 'Campus', 'Accounts', true),
  'O2: a different template adds its module, switches none off, and leaves the labels the organization now has (they are no longer the defaults)');

-- A label of exactly 40 characters is taken; a long value under a key that is
-- not a label is not read at all. Organization B is still on the defaults.
set local role to postgres;
set local "request.jwt.claim.sub" to 'b9526000-0000-0000-0000-0000000000b1';
set local role to 'authenticated';
select lives_ok(format($$
  select public.apply_industry_pack('b9526000-0000-0000-0000-00000000000b', 'distribution', '[]'::jsonb,
    jsonb_build_object('warehouse_singular', %L, 'not_a_label', %L))
$$, repeat('d', 40), repeat('x', 500)), 'L1: a label of exactly 40 characters is accepted');
set local role to postgres;
select is(
  (select jsonb_build_array(domain_pack, length(terminology->>'warehouse_singular'), terminology ? 'not_a_label')
     from public.organizations where id = :org_b),
  jsonb_build_array('distribution', 40, false),
  'L2: and stored whole, and the key that is not a label is not stored');
set local "request.jwt.claim.sub" to 'b9526000-0000-0000-0000-0000000000a1';

-- The billing column guard still sees the caller: the function did not make
-- the caller anything more than they are.
set local role to 'authenticated';
select throws_ok($$
  update public.organizations set plan = 'enterprise' where id = 'b9526000-0000-0000-0000-00000000000a'
$$, '42501', null,
  'O3: the signed-in owner still cannot change a billing column');

select * from finish();
rollback;
