-- pgTAP: the customer pricing mode save, as the web sends it.
--
-- CustomersService.setPricingMode (apps/web/src/server/services/customers.ts)
-- stores the mode in the settings of the organization's b2b_portal row in
-- organization_modules. No migration belongs to this file: it holds the
-- statement the service sends against the table as it is.
--
-- The save is an UPDATE of the settings of the row that is on, like every
-- other module settings save. It used to be an insert-or-update naming only
-- (organization_id, module_id, settings). `tier` must be filled on every
-- inserted row and has no default (0144), and the row proposed for insertion
-- is checked before the existing one is looked for, so that statement was
-- refused whether or not the row existed. Both shapes are held here: the one
-- sent now succeeds and changes the settings alone; the old one is refused.
--
-- The update never adds a row and never switches the module on: with the row
-- off, or absent, it changes no row (the service reads that as "the portal is
-- turned off" and reports nothing saved).
begin;
select plan(15);

\set orgOn   '\'d7a00000-0000-0000-0000-0000000000a1\''
\set orgOff  '\'d7b00000-0000-0000-0000-0000000000b1\''
\set orgNone '\'d7c00000-0000-0000-0000-0000000000c1\''
\set admOn   '\'d7aa0000-0000-0000-0000-0000000000a2\''
\set admOff  '\'d7ab0000-0000-0000-0000-0000000000b2\''
\set admNone '\'d7ac0000-0000-0000-0000-0000000000c2\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:admOn,   'on@pricing-mode.test',   '{}'::jsonb),
  (:admOff,  'off@pricing-mode.test',  '{}'::jsonb),
  (:admNone, 'none@pricing-mode.test', '{}'::jsonb);

-- orgOn: the ordinary paying organization (plan 'business' with a made-up
-- subscription id). orgOff: Business through a set tier. orgNone: Business,
-- every module included, and no b2b_portal row at all.
insert into public.organizations (id, name, slug, plan, stripe_subscription_id, access_tier, all_modules_comp) values
  (:orgOn,   'Pricing On Org',   'pricing-mode-on-org',   'business', 'sub_made_up_pricing_mode', null,       false),
  (:orgOff,  'Pricing Off Org',  'pricing-mode-off-org',  'free',     null,                       'business', false),
  (:orgNone, 'Pricing None Org', 'pricing-mode-none-org', 'free',     null,                       'business', true);

insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgOn,   :admOn,   'admin', now()),
  (:orgOff,  :admOff,  'admin', now()),
  (:orgNone, :admNone, 'admin', now());

-- Known rows, written as the table's owner: on with two settings stored, off
-- with one, and none.
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:orgOn,  'b2b_portal', true,  'optional', '{"pricingMode":"no_charge","someOtherFlag":true}'::jsonb),
  (:orgOff, 'b2b_portal', false, 'optional', '{"pricingMode":"no_charge"}'::jsonb)
on conflict (organization_id, module_id) do update
  set enabled = excluded.enabled, tier = excluded.tier, settings = excluded.settings;
delete from public.organization_modules where organization_id = :orgNone and module_id = 'b2b_portal';

select is(public.org_effective_tier(:orgOn), 'business',
  'fixture: the paying organization is on the Business plan');

-- ── Business, the portal on ─────────────────────────────────────────────────
set local "request.jwt.claim.sub" to 'd7aa0000-0000-0000-0000-0000000000a2';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';

-- The statement the save used to send, on a row that exists.
select throws_ok(
  $$ insert into public.organization_modules (organization_id, module_id, settings)
       values ('d7a00000-0000-0000-0000-0000000000a1', 'b2b_portal', '{"pricingMode":"priced"}'::jsonb)
     on conflict (organization_id, module_id) do update set settings = excluded.settings $$,
  '23502',
  null,
  'the old insert-or-update, which leaves tier out, is refused (23502) though the row exists'
);
select is(
  (select settings from public.organization_modules
    where organization_id = 'd7a00000-0000-0000-0000-0000000000a1' and module_id = 'b2b_portal'),
  '{"pricingMode":"no_charge","someOtherFlag":true}'::jsonb,
  'and it saved nothing'
);

-- The statement the save sends now.
select lives_ok(
  $$ update public.organization_modules
        set settings = '{"pricingMode":"priced","someOtherFlag":true}'::jsonb
      where organization_id = 'd7a00000-0000-0000-0000-0000000000a1'
        and module_id = 'b2b_portal'
        and enabled = true
      returning module_id $$,
  'an admin on Business with the portal on: the update of the settings succeeds'
);
select is(
  (select settings from public.organization_modules
    where organization_id = 'd7a00000-0000-0000-0000-0000000000a1' and module_id = 'b2b_portal'),
  '{"pricingMode":"priced","someOtherFlag":true}'::jsonb,
  'the settings hold the new mode and keep the other setting'
);
select is(
  (select enabled from public.organization_modules
    where organization_id = 'd7a00000-0000-0000-0000-0000000000a1' and module_id = 'b2b_portal'),
  true,
  'enabled is unchanged'
);
select is(
  (select tier from public.organization_modules
    where organization_id = 'd7a00000-0000-0000-0000-0000000000a1' and module_id = 'b2b_portal'),
  'optional',
  'tier is unchanged'
);
-- Saving again reports the one row it changed (the service reads this to know
-- the save landed).
with saved as (
  update public.organization_modules
  set settings = '{"pricingMode":"no_charge","someOtherFlag":true}'::jsonb
where organization_id = 'd7a00000-0000-0000-0000-0000000000a1'
  and module_id = 'b2b_portal'
  and enabled = true
returning module_id)
select is(
  (select count(*)::int from saved),
  1,
  'the update returns the one row it changed'
);
reset role;

-- ── Business, the portal row off ────────────────────────────────────────────
set local "request.jwt.claim.sub" to 'd7ab0000-0000-0000-0000-0000000000b2';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
with saved as (
  update public.organization_modules
  set settings = '{"pricingMode":"priced"}'::jsonb
where organization_id = 'd7b00000-0000-0000-0000-0000000000b1'
  and module_id = 'b2b_portal'
  and enabled = true
returning module_id)
select is(
  (select count(*)::int from saved),
  0,
  'the portal row off: the update changes no row'
);
select is(
  (select enabled from public.organization_modules
    where organization_id = 'd7b00000-0000-0000-0000-0000000000b1' and module_id = 'b2b_portal'),
  false,
  'the row is still off'
);
select is(
  (select settings from public.organization_modules
    where organization_id = 'd7b00000-0000-0000-0000-0000000000b1' and module_id = 'b2b_portal'),
  '{"pricingMode":"no_charge"}'::jsonb,
  'and its settings are as they were'
);
reset role;

-- ── Business, every module included, no portal row ──────────────────────────
set local "request.jwt.claim.sub" to 'd7ac0000-0000-0000-0000-0000000000c2';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select throws_ok(
  $$ insert into public.organization_modules (organization_id, module_id, settings)
       values ('d7c00000-0000-0000-0000-0000000000c1', 'b2b_portal', '{"pricingMode":"priced"}'::jsonb)
     on conflict (organization_id, module_id) do update set settings = excluded.settings $$,
  '23502',
  null,
  'no row: the old insert-or-update is refused the same way (23502)'
);
with saved as (
  update public.organization_modules
  set settings = '{"pricingMode":"priced"}'::jsonb
where organization_id = 'd7c00000-0000-0000-0000-0000000000c1'
  and module_id = 'b2b_portal'
  and enabled = true
returning module_id)
select is(
  (select count(*)::int from saved),
  0,
  'no row: the update changes no row'
);
reset role;
select is(
  (select count(*)::int from public.organization_modules
    where organization_id = :orgNone and module_id = 'b2b_portal'),
  0,
  'and adds none: the portal is not switched on by a pricing save'
);
select is(
  public.module_enabled(:orgOff, 'b2b_portal'),
  false,
  'the organization whose row is off still has the portal off'
);

select * from finish();
rollback;
