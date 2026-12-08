-- supabase/tests/0525_kit_hand_out_by_staff.test.sql
-- pgTAP proof for migration 0525 (docket B160, step 2): a staff member who
-- holds bundles:distribute and is assigned to the warehouse hands out kits;
-- nobody else gains anything; stock is drawn once.
--
-- Personas (organization A, plus organization B for the foreign checks):
--   own      owner
--   adm      admin
--   mgr      manager, no override
--   mgrD     manager, bundles:distribute revoked (schedule:manage kept)
--   stf      staff, default set (holds bundles:distribute), assigned to whA
--   stfS     staff, default set plus schedule:manage, assigned to whA
--   stfD     staff, bundles:distribute revoked, schedule:manage granted, whA
--   stfOut   staff, default set, assigned to whA2 only
--   stfNone  staff, default set, assigned to no warehouse
--   stfTwo   staff, default set, assigned to whA and whA2
--   stfPend  staff, default set, whA, invitation not accepted
--   stfOff   staff, default set, whA, account disabled
--   vwr      viewer, default set, whA
--   vwrG     viewer, bundles:distribute granted by an override, whA
--   stfExp   staff, default set, whA, on an act-as seat that has run out
--   dual     staff of organization A (default set, whA) and manager of
--            organization B
--   cust     signed in, a member of no organization (what a portal customer
--            is to these checks)
--   stfB     staff of organization B only
--
-- F.  The fixture is what the matrices assume.
-- S.  Shape: the body is 0525's, removing its lines tagged '-- 0525' gives
--     the 0466 body exactly, its security mode, settings, owner, EXECUTE
--     list, arguments and result are unchanged, the wrapper is untouched, the
--     four helpers are SECURITY DEFINER, search_path public, run by
--     authenticated only, and the ledger.* fingerprint other suites pin moves
--     by these alone.
-- A.  Staff hand out kits: from components, from pre-assembled kits, with a
--     shortage; every movement and the distribution carry the staff member;
--     the persona matrix; the refusals managers also get; an event that
--     carries another kit, answered as for a manager.
-- W.  The Schedule's completion arm: still open to a manager without
--     bundles:distribute, still closed to a staff member without it.
-- O.  One hand-out per event in every order: kit page then completion,
--     completion then kit page, two completions, by staff and managers
--     mixed. On-hand moves once.
-- K.  Retry keys below manager: a resend answers the first hand-out and draws
--     nothing; other details conflict; the key row is written although staff
--     cannot read the table.
-- H.  The helpers answer only inside a ledger call and only for staff or
--     above holding bundles:distribute; the "done" helper marks only a key
--     in progress for the caller's own hand-out; anon cannot reach them.
-- C.  A required component the caller can read but not write: refused, where
--     the body without that check sends the kit out without it.
-- Z.  Every undone attempt changed nothing.
--
-- Run against the schema without 0525 (head 0517, scratch stack, 2026-12-08)
-- it failed 24 of the 32 lines it then had: S1, S4 and S5 (the text and the
-- helpers), every staff hand-out and its refusals by name (A1 to A7), W3, O1
-- to O4, K1 to K4, H1 to H3, and C1 and C2. What passes there too is meant
-- to: F1, S2, S3, S6, W1, W2, H4 and Z1 are the answers and the shape 0525
-- keeps. A8 was added afterwards and has not been run there; it expects a
-- staff hand-out, which that schema refuses.
--
-- Roles: fixtures as the test superuser. Every attempt is undone; an API
-- role is entered with set_config inside a subtransaction (the 0387 helpers,
-- as 0415 uses them), so pgTAP's own statements never run as an API role.
-- begin/rollback: nothing leaks. Namespace 05250000. Made-up data only.

begin;

select plan(33);

\set orgA    '\'05250000-0000-0000-0000-00000000000a\''
\set orgB    '\'05250000-0000-0000-0000-00000000000b\''
\set mgr     '\'05250000-0000-0000-0000-0000000000a1\''
\set mgrD    '\'05250000-0000-0000-0000-0000000000a2\''
\set stf     '\'05250000-0000-0000-0000-0000000000a3\''
\set stfS    '\'05250000-0000-0000-0000-0000000000a4\''
\set stfD    '\'05250000-0000-0000-0000-0000000000a5\''
\set stfOut  '\'05250000-0000-0000-0000-0000000000a6\''
\set stfNone '\'05250000-0000-0000-0000-0000000000a7\''
\set stfTwo  '\'05250000-0000-0000-0000-0000000000a8\''
\set stfPend '\'05250000-0000-0000-0000-0000000000a9\''
\set stfOff  '\'05250000-0000-0000-0000-0000000000aa\''
\set vwr     '\'05250000-0000-0000-0000-0000000000ab\''
\set vwrG    '\'05250000-0000-0000-0000-0000000000ac\''
\set stfB    '\'05250000-0000-0000-0000-0000000000b1\''
\set mgrB    '\'05250000-0000-0000-0000-0000000000b2\''
\set own     '\'05250000-0000-0000-0000-0000000000ad\''
\set adm     '\'05250000-0000-0000-0000-0000000000ae\''
\set stfExp  '\'05250000-0000-0000-0000-0000000000af\''
\set dual    '\'05250000-0000-0000-0000-0000000000b3\''
\set cust    '\'05250000-0000-0000-0000-0000000000c1\''
\set whA     '\'05250000-0000-0000-0000-0000000000d1\''
\set whA2    '\'05250000-0000-0000-0000-0000000000d2\''
\set whB     '\'05250000-0000-0000-0000-0000000000d3\''
\set itA1    '\'05250000-0000-0000-0000-0000000000e1\''
\set itA2    '\'05250000-0000-0000-0000-0000000000e2\''
\set itO     '\'05250000-0000-0000-0000-0000000000e3\''
\set itPh    '\'05250000-0000-0000-0000-0000000000e4\''
\set itFar   '\'05250000-0000-0000-0000-0000000000e5\''
\set bnOk    '\'05250000-0000-0000-0000-0000000000f1\''
\set bnPh    '\'05250000-0000-0000-0000-0000000000f2\''
\set bnFar   '\'05250000-0000-0000-0000-0000000000f3\''
\set bnArch  '\'05250000-0000-0000-0000-0000000000f4\''
\set evDone  '\'05250000-0000-0000-0000-000000000101\''
\set evB     '\'05250000-0000-0000-0000-000000000102\''
\set evPh    '\'05250000-0000-0000-0000-000000000103\''
\set dFix    '\'05250000-0000-0000-0000-000000000201\''
\set none    '\'05250000-0000-0000-0000-0000000009ff\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr,     '0525-mgr@test.local',     '{}'::jsonb),
  (:mgrD,    '0525-mgrd@test.local',    '{}'::jsonb),
  (:stf,     '0525-stf@test.local',     '{}'::jsonb),
  (:stfS,    '0525-stfs@test.local',    '{}'::jsonb),
  (:stfD,    '0525-stfd@test.local',    '{}'::jsonb),
  (:stfOut,  '0525-stfout@test.local',  '{}'::jsonb),
  (:stfNone, '0525-stfnone@test.local', '{}'::jsonb),
  (:stfTwo,  '0525-stftwo@test.local',  '{}'::jsonb),
  (:stfPend, '0525-stfpend@test.local', '{}'::jsonb),
  (:stfOff,  '0525-stfoff@test.local',  '{}'::jsonb),
  (:vwr,     '0525-vwr@test.local',     '{}'::jsonb),
  (:vwrG,    '0525-vwrg@test.local',    '{}'::jsonb),
  (:stfB,    '0525-stfb@test.local',    '{}'::jsonb),
  (:mgrB,    '0525-mgrb@test.local',    '{}'::jsonb),
  (:own,     '0525-own@test.local',     '{}'::jsonb),
  (:adm,     '0525-adm@test.local',     '{}'::jsonb),
  (:stfExp,  '0525-stfexp@test.local',  '{}'::jsonb),
  (:dual,    '0525-dual@test.local',    '{}'::jsonb),
  (:cust,    '0525-cust@test.local',    '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, '0525 Kits A', '0525-kits-a'),
  (:orgB, '0525 Kits B', '0525-kits-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :mgr,     'manager', now()),
  (:orgA, :mgrD,    'manager', now()),
  (:orgA, :stf,     'staff',   now()),
  (:orgA, :stfS,    'staff',   now()),
  (:orgA, :stfD,    'staff',   now()),
  (:orgA, :stfOut,  'staff',   now()),
  (:orgA, :stfNone, 'staff',   now()),
  (:orgA, :stfTwo,  'staff',   now()),
  (:orgA, :stfPend, 'staff',   null),
  (:orgA, :stfOff,  'staff',   now()),
  (:orgA, :vwr,     'viewer',  now()),
  (:orgA, :vwrG,    'viewer',  now()),
  (:orgB, :stfB,    'staff',   now()),
  (:orgB, :mgrB,    'manager', now()),
  (:orgA, :own,     'owner',   now()),
  (:orgA, :adm,     'admin',   now()),
  (:orgA, :stfExp,  'staff',   now()),
  (:orgA, :dual,    'staff',   now()),
  (:orgB, :dual,    'manager', now());
update public.organization_members set impersonation_expires_at = now() - interval '1 minute'
 where organization_id = :orgA and user_id = :stfExp;
update public.user_profiles set disabled_at = now() where id = :stfOff;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA,  :orgA, '0525 Main',  'WH-0525A',  'active'),
  (:whA2, :orgA, '0525 Annex', 'WH-0525A2', 'active'),
  (:whB,  :orgB, '0525 Bee',   'WH-0525B',  'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stf,     :whA,  true),
  (:orgA, :stfS,    :whA,  true),
  (:orgA, :stfD,    :whA,  true),
  (:orgA, :stfOut,  :whA2, true),
  (:orgA, :stfTwo,  :whA,  true),
  (:orgA, :stfTwo,  :whA2, false),
  (:orgA, :stfPend, :whA,  true),
  (:orgA, :stfOff,  :whA,  true),
  (:orgA, :vwr,     :whA,  true),
  (:orgA, :vwrG,    :whA,  true),
  (:orgB, :stfB,    :whB,  true),
  (:orgA, :stfExp,  :whA,  true),
  (:orgA, :dual,    :whA,  true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :mgrD, 'bundles:distribute', false),
  (:orgA, :stfS, 'schedule:manage',    true),
  (:orgA, :stfD, 'bundles:distribute', false),
  (:orgA, :stfD, 'schedule:manage',    true),
  (:orgA, :vwrG, 'bundles:distribute', true);
insert into public.organization_modules (organization_id, module_id, tier, enabled) values
  (:orgA, 'bundles',  'optional', true),
  (:orgA, 'schedule', 'optional', true)
  on conflict (organization_id, module_id) do update set enabled = true;

-- Opening stock lands in each warehouse's Unplaced bucket. itPh is bnPh's kit
-- item holding 3 pre-assembled kits. itFar is kept in the Annex.
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type, is_bundle) values
  (:itA1,  :orgA, :whA,  '0525-A1',          'Kit part one 0525',      100, 'active', 'none', false),
  (:itA2,  :orgA, :whA,  '0525-A2',          'Kit part two 0525',      100, 'active', 'none', false),
  (:itO,   :orgA, :whA,  '0525-O',           'Optional part 0525',      10, 'active', 'none', false),
  (:itPh,  :orgA, :whA,  '__BUNDLE__0525ph', 'Pre-assembled kit 0525',   3, 'active', 'none', true),
  (:itFar, :orgA, :whA2, '0525-FAR',         'Annex part 0525',         50, 'active', 'none', false);

-- bnOk: 1 x A1 + 2 x A2, and 1 x O optional. bnPh: 1 x A1, 3 kits
-- pre-assembled. bnFar: 1 x A1 + 1 x the Annex part, both required. bnArch:
-- archived.
insert into public.bundles (id, organization_id, name, sku, is_active, preassembly_enabled, phantom_item_id, archived_at) values
  (:bnOk,   :orgA, 'Kit 0525',               'KIT-0525-OK', true, true, null,  null),
  (:bnPh,   :orgA, 'Pre-assembled kit 0525', 'KIT-0525-PH', true, true, :itPh, null),
  (:bnFar,  :orgA, 'Two-building kit 0525',  'KIT-0525-FR', true, true, null,  null),
  (:bnArch, :orgA, 'Archived kit 0525',      'KIT-0525-AR', true, true, null,  now());
insert into public.bundle_components (bundle_id, item_id, quantity, is_optional) values
  (:bnOk,   :itA1,  1, false),
  (:bnOk,   :itA2,  2, false),
  (:bnOk,   :itO,   1, true),
  (:bnPh,   :itA1,  1, false),
  (:bnFar,  :itA1,  1, false),
  (:bnFar,  :itFar, 1, false),
  (:bnArch, :itA1,  1, false);

-- evDone: a completed event handing out 1 x bnOk from whA (what the Schedule
-- saves before it calls distribute_bundle). evB: organization B's event.
-- evPh: a completed event of organization A that carries the other kit, bnPh.
insert into public.schedule_events
  (id, organization_id, title, starts_at, warehouse_id, status, bundle_id, bundle_quantity, bundle_warehouse_id, created_by, updated_by) values
  (:evDone, :orgA, 'Kit day 0525',   now() - interval '1 hour', :whA, 'completed', :bnOk, 1,    :whA, :mgr,  :mgr),
  (:evB,    :orgB, 'Org B day 0525', now() - interval '1 hour', :whB, 'completed', null,  null, null, :mgrB, :mgrB),
  (:evPh,   :orgA, 'Other kit day 0525', now() - interval '1 hour', :whA, 'completed', :bnPh, 1,  :whA, :mgr,  :mgr);
-- A manager's earlier hand-out, with a retry key (H3 points a key at it).
insert into public.bundle_distributions (id, organization_id, bundle_id, warehouse_id, quantity, notes, distributed_by, idempotency_key)
values (:dFix, :orgA, :bnOk, :whA, 1, '0525 fixture', :mgr, 'key-0525-fixture');

-- ══ Helpers ═══════════════════════════════════════════════════════════════
-- pg_temp.hint drops supautils' generic "Grant the required privileges ..."
-- hint on privilege errors, which depends on the image.
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
create temp table persona (who text primary key, id uuid);
insert into persona (who, id) values
  ('mgr', :mgr), ('mgrD', :mgrD), ('stf', :stf), ('stfS', :stfS), ('stfD', :stfD), ('stfOut', :stfOut),
  ('stfNone', :stfNone), ('stfTwo', :stfTwo), ('stfPend', :stfPend), ('stfOff', :stfOff), ('vwr', :vwr),
  ('vwrG', :vwrG), ('stfB', :stfB), ('mgrB', :mgrB), ('own', :own), ('adm', :adm), ('stfExp', :stfExp),
  ('dual', :dual), ('cust', :cust);

-- Statements in order, each as the signed-in persona named beside it (or as
-- anon for the name 'anon'), then ALWAYS undone together. A statement that
-- fails is undone alone and the next one still runs. Answers
-- 'who=ok:<rows>, who=<sqlstate>:<hint or ->:<message>, ... => <p_check>'
-- (p_prep before the statements and p_check after them, as the superuser).
create function pg_temp.seq(p_who text[], p_sql text[], p_check text default null, p_prep text default null)
returns text language plpgsql as $$
declare
  v text := ''; v_seen text; v_out text; i int; v_sub text; v_role text; v_n bigint;
  v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    for i in 1 .. array_length(p_sql, 1) loop
      v_role := case when p_who[i] = 'anon' then 'anon' else 'authenticated' end;
      v_sub := coalesce((select p.id::text from persona p where p.who = p_who[i]), '');
      begin
        perform set_config('request.jwt.claim.sub', v_sub, true);
        perform set_config('request.jwt.claim.role', v_role, true);
        perform set_config('role', v_role, true);
        execute p_sql[i];
        get diagnostics v_n = row_count;
        perform set_config('role', 'none', true);
        v := v || case when v = '' then '' else ', ' end || p_who[i] || '=ok:' || v_n::text;
      exception when others then
        get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
        v := v || case when v = '' then '' else ', ' end || p_who[i] || '=' || v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
      end;
    end loop;
    if p_check is not null then
      execute p_check into v_seen;
    end if;
    raise exception using errcode = 'XX525', message = v || coalesce(' => ' || v_seen, '');
  exception when sqlstate 'XX525' then
    get stacked diagnostics v_out = message_text;
  end;
  return v_out;
end $$;
-- The same statement for each named persona, each call undone on its own.
create function pg_temp.each(p_who text[], p_sql text, p_check text default null, p_prep text default null)
returns text language plpgsql as $$
declare v text := ''; w text;
begin
  foreach w in array p_who loop
    v := v || case when v = '' then '' else ', ' end || pg_temp.seq(array[w], array[p_sql], p_check, p_prep);
  end loop;
  return v;
end $$;
create function pg_temp.perm(p_who text, p_perm text) returns text language plpgsql as $$
declare v boolean;
begin
  perform set_config('request.jwt.claim.sub', (select p.id::text from persona p where p.who = p_who), true);
  v := public.has_permission('05250000-0000-0000-0000-00000000000a', p_perm);
  perform set_config('request.jwt.claim.sub', '', true);
  return p_who || ':' || p_perm || '=' || v::text;
end $$;

-- On-hand of the five items (A1|A2|O|Ph|Far), then whether each item's
-- holdings add up to its on-hand, then the hand-outs written since the
-- fixture as '<quantity>x<who>[@event][!short]', then the movements written
-- since the fixture as '<type>:<change>:<who>:<through the ledger>'.
create function pg_temp.stock() returns text language sql stable as $$
  select (select string_agg(i.quantity_on_hand::int::text, '|' order by i.sku collate "C")
            from public.inventory_items i where i.organization_id = '05250000-0000-0000-0000-00000000000a' and not i.is_bundle)
      || '|kits ' || (select i.quantity_on_hand::int::text from public.inventory_items i where i.id = '05250000-0000-0000-0000-0000000000e4')
      || ' holdings ' || (select bool_and(i.quantity_on_hand = coalesce((select sum(l.quantity) from public.item_stock_levels l where l.item_id = i.id), 0))::text
                            from public.inventory_items i where i.organization_id = '05250000-0000-0000-0000-00000000000a')
      || ' out ' || coalesce((select string_agg(d.quantity::int::text || 'x' || coalesce(p.who, '?')
                                                || case when d.schedule_event_id is not null then '@event' else '' end
                                                || case when d.shortage_recorded then '!short' else '' end, ',' order by d.distributed_at, d.id)
                                from public.bundle_distributions d left join persona p on p.id = d.distributed_by
                               where d.organization_id = '05250000-0000-0000-0000-00000000000a'
                                 and d.id <> '05250000-0000-0000-0000-000000000201'), 'none')
      || ' moved ' || coalesce((select string_agg(x.t, ',' order by x.t collate "C")
                                  from (select m.movement_type || ':' || m.quantity_change::int::text || ':' || coalesce(p.who, '?') || ':' || m.via_ledger::text as t
                                          from public.stock_movements m left join persona p on p.id = m.user_id
                                         where m.organization_id = '05250000-0000-0000-0000-00000000000a'
                                           and m.reference_type = 'bundle') x), 'none')
$$;

-- Everything below must leave this unchanged (Z1).
create function pg_temp.state() returns text language sql stable as $$
  select pg_temp.stock()
      || '|' || (select count(*) from public.stock_movements m where m.organization_id = '05250000-0000-0000-0000-00000000000a')
      || '|' || (select count(*) from public.bundle_distributions d where d.organization_id = '05250000-0000-0000-0000-00000000000a')
      || '|' || (select count(*) from public.idempotency_keys k where k.organization_id = '05250000-0000-0000-0000-00000000000a')
      || '|' || (select count(*) from public.notifications n where n.organization_id = '05250000-0000-0000-0000-00000000000a')
      || '|' || (select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text))
                   from pg_proc p where p.pronamespace = 'ledger'::regnamespace)
      || '|' || (select md5(string_agg(pol.polname || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), ''), '' order by pol.polname))
                   from pg_policy pol where pol.polrelid = 'public.inventory_items'::regclass)
$$;
create temp table snap as select pg_temp.state() as v;

-- ══ F. The fixture ════════════════════════════════════════════════════════
select is(
  pg_temp.perm('mgr', 'bundles:distribute') || ' ' || pg_temp.perm('mgrD', 'bundles:distribute') || ' '
  || pg_temp.perm('mgrD', 'schedule:manage') || ' ' || pg_temp.perm('stf', 'bundles:distribute') || ' '
  || pg_temp.perm('stf', 'schedule:manage') || ' ' || pg_temp.perm('stfS', 'schedule:manage') || ' '
  || pg_temp.perm('stfD', 'bundles:distribute') || ' ' || pg_temp.perm('stfD', 'schedule:manage') || ' '
  || pg_temp.perm('stfPend', 'bundles:distribute') || ' ' || pg_temp.perm('stfOff', 'bundles:distribute') || ' '
  || pg_temp.perm('vwr', 'bundles:distribute') || ' ' || pg_temp.perm('vwrG', 'bundles:distribute') || ' '
  || pg_temp.perm('stfB', 'bundles:distribute') || ' / ' || pg_temp.stock(),
  'mgr:bundles:distribute=true mgrD:bundles:distribute=false mgrD:schedule:manage=true stf:bundles:distribute=true '
  'stf:schedule:manage=false stfS:schedule:manage=true stfD:bundles:distribute=false stfD:schedule:manage=true '
  'stfPend:bundles:distribute=false stfOff:bundles:distribute=false vwr:bundles:distribute=false vwrG:bundles:distribute=true '
  'stfB:bundles:distribute=false / 100|100|50|10|kits 3 holdings true out none moved none',
  'F1: staff hold bundles:distribute by default and not schedule:manage; the overrides, the pending invitation and the disabled account read as planted; stock is 100, 100, 50 (Annex), 10 and 3 kits, every holding adding up');

-- ══ S. Shape ══════════════════════════════════════════════════════════════
select is(
  (select md5(p.prosrc) || '|' || md5(regexp_replace(p.prosrc, E'\n[^\n]*-- 0525[^\n]*', '', 'g'))
          || '|' || (select count(*) from regexp_matches(p.prosrc, E'\n[^\n]*-- 0525[^\n]*', 'g'))::text
     from pg_proc p where p.oid = to_regprocedure('ledger.distribute_bundle(uuid,numeric,uuid,boolean,uuid,text,text)')),
  'd4886f04884f1c51e5979987bc381226|52aa32489d62af5c89355b67f6493ea3|33',
  'S1: the hand-out body is 0525''s, and removing its 33 lines tagged -- 0525 gives the 0466 body exactly (52aa3248): the added lines are the only change');
select is(
  (select p.prosecdef::text || '|' || array_to_string(p.proconfig, ';') || '|' || pg_get_userbyid(p.proowner) || '|' || p.provolatile::text || '|'
          || (select string_agg(x.who, ',' order by x.who collate "C")
                from (select distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end as who
                        from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.privilege_type = 'EXECUTE') x)
          || '|' || pg_get_function_arguments(p.oid) || ' -> ' || pg_get_function_result(p.oid)
     from pg_proc p where p.oid = to_regprocedure('ledger.distribute_bundle(uuid,numeric,uuid,boolean,uuid,text,text)')),
  'false|search_path=public|postgres|v|authenticated,postgres,service_role|p_bundle_id uuid, p_quantity numeric, p_warehouse_id uuid, p_allow_shortage boolean, '
  'p_schedule_event_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text -> uuid',
  'S2: the body is still SECURITY INVOKER, search_path public, owned by postgres, run by authenticated and service_role, with the same arguments, defaults and result');
select is(
  (select md5(p.prosrc) || '|' || p.prosecdef::text
     from pg_proc p where p.oid = to_regprocedure('public.distribute_bundle(uuid,numeric,uuid,boolean,uuid,text,text)')),
  '4b731f8a78341906009971d042f5ed56|false',
  'S3: the public wrapper and its permission gate are 0415''s, untouched');
select is(
  (select string_agg(p.proname || '=' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '-') || '|' || pg_get_userbyid(p.proowner) || '|'
                     || (select string_agg(x.who, ',' order by x.who collate "C")
                           from (select distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end as who
                                   from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.privilege_type = 'EXECUTE') x)
                     || '|' || pg_get_function_identity_arguments(p.oid) || ' -> ' || pg_get_function_result(p.oid), E'\n' order by p.proname)
     from pg_proc p
    where p.pronamespace = 'ledger'::regnamespace and p.proname like 'kit\_%'),
  E'kit_for_staff_hand_out=true|search_path=public|postgres|authenticated,postgres|p_bundle_id uuid -> SETOF bundles\n'
  'kit_hand_out_key=true|search_path=public|postgres|authenticated,postgres|p_org uuid, p_key text -> SETOF idempotency_keys\n'
  'kit_hand_out_key_begin=true|search_path=public|postgres|authenticated,postgres|p_org uuid, p_key text, p_request_hash text -> void\n'
  'kit_hand_out_key_done=true|search_path=public|postgres|authenticated,postgres|p_org uuid, p_key text, p_distribution_id uuid -> void',
  'S4: the four helpers, and no other ledger.kit_ function: SECURITY DEFINER, search_path public, owned by postgres, EXECUTE for authenticated alone (not PUBLIC, anon or service_role)');
select is(
  (select string_agg(p.proname || '=' || (p.prosrc ~ 'ledger\.active\(\)' and p.prosrc ~ 'has_org_role\([a-z_.]+, ''staff''\)'
                                          and p.prosrc ~ 'has_permission\([a-z_.]+, ''bundles:distribute''\)')::text
                     || ':' || (p.prosrc ~* '40001|40P01')::text, ', ' order by p.proname)
     from pg_proc p
    where p.pronamespace = 'ledger'::regnamespace and (p.proname like 'kit\_%' or p.proname = 'distribute_bundle')),
  'distribute_bundle=false:false, kit_for_staff_hand_out=true:false, kit_hand_out_key=true:false, kit_hand_out_key_begin=true:false, kit_hand_out_key_done=true:false',
  'S5: each helper asks, in its own body, for a ledger call, the staff role and bundles:distribute; none of the five names 40001 or 40P01');
select is(
  (select md5(string_agg(p.oid::regprocedure::text || '|'
                         || case when p.oid = 'ledger.distribute_bundle(uuid,numeric,uuid,boolean,uuid,text,text)'::regprocedure
                                 then md5(regexp_replace(p.prosrc, E'\n[^\n]*-- 0525[^\n]*', '', 'g'))
                                 else md5(p.prosrc) end
                         || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_userbyid(p.proowner)
                         || '|' || coalesce(p.proacl::text, ''), E'\n' order by p.oid::regprocedure::text)) || '|' || count(*)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'ledger' and p.proname not like 'kit\_%'),
  'efb6e2af44be53607676d4baed0126a3|18',
  'S6: the ledger.* fingerprint other suites pin (0383 Z2, 0385 Z2), taken with the hand-out body minus its -- 0525 lines and without the four helpers, is main''s at 0517 (efb6e2af|18): the re-pins elsewhere move by this file''s changes alone');

-- ══ A. Staff hand out kits ════════════════════════════════════════════════
select is(
  pg_temp.seq(array['stf'], array[format('select public.distribute_bundle(%L, 2, %L, false)', :bnOk, :whA)], 'select pg_temp.stock()'),
  'stf=ok:1 => 98|96|50|8|kits 3 holdings true out 2xstf moved bundle_distribution:-2:stf:true,bundle_distribution:-2:stf:true,bundle_distribution:-4:stf:true',
  'A1: a staff member holding bundles:distribute, assigned to the warehouse, hands out 2 kits from components: each part drawn once (2, 4 and 2 optional), holdings in step, the hand-out and all three movements in the staff member''s name, written through the ledger');
select is(
  pg_temp.seq(array['stf'], array[format('select public.distribute_bundle(%L, 2, %L, false)', :bnPh, :whA)], 'select pg_temp.stock()'),
  'stf=ok:1 => 100|100|50|10|kits 1 holdings true out 2xstf moved bundle_distribution:-2:stf:true',
  'A2: the same staff member hands out 2 pre-assembled kits: the kit item goes 3 to 1, no component moves');
select is(
  pg_temp.seq(array['stf', 'stf'],
              array[format('select public.distribute_bundle(%L, 60, %L, false)', :bnOk, :whA),
                    format('select public.distribute_bundle(%L, 60, %L, true)', :bnOk, :whA)],
              format('select pg_temp.stock() || '' told '' || (select count(*) from public.notifications n where n.organization_id = %L and n.type = ''bundle.distributed_shortage'')', :orgA)),
  'stf=P0001:-:insufficient_stock, stf=ok:1 => 40|0|50|0|kits 3 holdings true out 60xstf!short '
  'moved bundle_distribution:-100:stf:true,bundle_distribution:-10:stf:true,bundle_distribution:-60:stf:true,bundle_shortage:0:stf:true told 4',
  'A3: short of a required part, the staff hand-out is refused and draws nothing unless a shortage is allowed; allowed, it draws what is there, records the shortage and tells the owner, the admin and the two managers, as a manager''s does');
select is(
  pg_temp.each(array['own', 'adm', 'mgr', 'mgrD', 'stf', 'stfS', 'dual', 'stfD', 'stfOut', 'stfNone', 'stfTwo', 'stfPend', 'stfOff',
                     'stfExp', 'vwr', 'vwrG', 'stfB', 'cust'],
               format('select public.distribute_bundle(%L, 1, %L, false)', :bnOk, :whA)),
  'own=ok:1, adm=ok:1, mgr=ok:1, mgrD=42501:permission:forbidden, stf=ok:1, stfS=ok:1, dual=ok:1, stfD=42501:permission:forbidden, '
  'stfOut=P0002:-:warehouse_not_found, stfNone=P0002:-:warehouse_not_found, stfTwo=ok:1, stfPend=P0002:-:bundle_not_found, '
  'stfOff=P0002:-:bundle_not_found, stfExp=P0002:-:bundle_not_found, vwr=42501:permission:forbidden, vwrG=P0002:-:bundle_not_found, '
  'stfB=P0002:-:bundle_not_found, cust=P0002:-:bundle_not_found',
  'A4: who hands out a kit from the Main warehouse: an owner, an admin, managers, and staff who hold bundles:distribute and are assigned there (also one who is a manager of another organization). Without the permission: refused (manager or staff). Assigned elsewhere or nowhere: refused. Not yet accepted, disabled, on an act-as seat that has run out, a viewer (even one granted the permission), another organization''s staff and an account with no membership: refused');
select is(
  pg_temp.each(array['stfOut', 'stfTwo', 'mgr'], format('select public.distribute_bundle(%L, 1, %L, true)', :bnOk, :whA2), 'select pg_temp.stock()'),
  'stfOut=P0001:-:component_not_visible => 100|100|50|10|kits 3 holdings true out none moved none, '
  'stfTwo=ok:1 => 100|100|50|10|kits 3 holdings true out 1xstfTwo!short moved none, '
  'mgr=ok:1 => 100|100|50|10|kits 3 holdings true out 1xmgr!short moved none',
  'A5: from the Annex, where none of the kit''s parts are kept: a staff member who cannot see the parts is refused (0365''s answer), and one assigned to both buildings gets what a manager gets, a hand-out with the shortage recorded and nothing drawn from the Main warehouse (0365 writes no shortage line on a part kept elsewhere)');
select is(
  pg_temp.each(array['stf', 'mgr'], format('select public.distribute_bundle(%L, 1, %L, false)', :bnArch, :whA)),
  'stf=P0001:-:bundle_not_active, mgr=P0001:-:bundle_not_active',
  'A6: an archived kit is refused for staff as for a manager');
select is(
  pg_temp.seq(array['stf', 'stf', 'stf', 'stf'],
              array[format('select public.distribute_bundle(%L, 1, %L, false, %L)', :bnOk, :whA, :evB),
                    format('select public.distribute_bundle(%L, 1, %L, false)', :bnOk, :whB),
                    format('select public.distribute_bundle(%L, 0, %L, false)', :bnOk, :whA),
                    format('select public.distribute_bundle(%L, 1, %L, false)', :none, :whA)],
              'select pg_temp.stock()'),
  'stf=P0002:-:schedule_event_not_found, stf=P0002:-:warehouse_not_found, stf=22023:-:quantity_must_be_positive, stf=P0002:-:bundle_not_found '
  '=> 100|100|50|10|kits 3 holdings true out none moved none',
  'A7: another organization''s event, another organization''s warehouse, a quantity of zero and a kit that does not exist are refused for staff with the body''s own answers, and nothing moves');

select is(
  pg_temp.each(array['stf', 'mgr'], format('select public.distribute_bundle(%L, 1, %L, false, %L)', :bnOk, :whA, :evPh), 'select pg_temp.stock()'),
  'stf=ok:1 => 99|98|50|9|kits 3 holdings true out 1xstf@event moved bundle_distribution:-1:stf:true,bundle_distribution:-1:stf:true,bundle_distribution:-2:stf:true, '
  'mgr=ok:1 => 99|98|50|9|kits 3 holdings true out 1xmgr@event moved bundle_distribution:-1:mgr:true,bundle_distribution:-1:mgr:true,bundle_distribution:-2:mgr:true',
  'A8: a hand-out that names an event carrying another kit is answered for staff as it is for a manager: the body asks that the event is the organization''s own (0404), and 0525 leaves those lines as they were');

-- ══ W. The Schedule's completion arm ══════════════════════════════════════
select is(
  pg_temp.seq(array['stfD'],
              array[format($q$select public.distribute_bundle(%L, 1, %L, true, %L, 'Auto-distributed on event completion')$q$, :bnOk, :whA, :evDone)],
              'select pg_temp.stock()'),
  'stfD=P0002:-:bundle_not_found => 100|100|50|10|kits 3 holdings true out none moved none',
  'W1: a staff member without bundles:distribute who holds schedule:manage is let through the wrapper''s completion arm and still refused by the body, as before 0525: nothing is handed out');
select is(
  pg_temp.seq(array['mgrD'],
              array[format($q$select public.distribute_bundle(%L, 1, %L, true, %L, 'Auto-distributed on event completion')$q$, :bnOk, :whA, :evDone)],
              'select pg_temp.stock()'),
  'mgrD=ok:1 => 99|98|50|9|kits 3 holdings true out 1xmgrD@event moved bundle_distribution:-1:mgrD:true,bundle_distribution:-1:mgrD:true,bundle_distribution:-2:mgrD:true',
  'W2: the Schedule''s completion still hands out the event''s kit for a manager without bundles:distribute (0415 K2), once, in that manager''s name');
select is(
  pg_temp.each(array['stf', 'stfS'],
               format($q$select public.distribute_bundle(%L, 1, %L, true, %L, 'Auto-distributed on event completion')$q$, :bnOk, :whA, :evDone),
               'select pg_temp.stock()'),
  'stf=ok:1 => 99|98|50|9|kits 3 holdings true out 1xstf@event moved bundle_distribution:-1:stf:true,bundle_distribution:-1:stf:true,bundle_distribution:-2:stf:true, '
  'stfS=ok:1 => 99|98|50|9|kits 3 holdings true out 1xstfS@event moved bundle_distribution:-1:stfS:true,bundle_distribution:-1:stfS:true,bundle_distribution:-2:stfS:true',
  'W3: a staff member who holds bundles:distribute hands out a completed event''s kit, with or without schedule:manage: one hand-out naming the event, each part drawn once');

-- ══ O. One hand-out per event, in every order ═════════════════════════════
select is(
  pg_temp.seq(array['stf', 'mgr'],
              array[format('select public.distribute_bundle(%L, 1, %L, false, %L)', :bnOk, :whA, :evDone),
                    format($q$select public.distribute_bundle(%L, 1, %L, true, %L, 'Auto-distributed on event completion')$q$, :bnOk, :whA, :evDone)],
              'select pg_temp.stock()'),
  'stf=ok:1, mgr=23505:-:duplicate key value violates unique constraint "bundle_distributions_event_uniq" '
  '=> 99|98|50|9|kits 3 holdings true out 1xstf@event moved bundle_distribution:-1:stf:true,bundle_distribution:-1:stf:true,bundle_distribution:-2:stf:true',
  'O1: kit page first (staff, naming the event), then the event''s completion (a manager): the second is the duplicate the Schedule reads as already handed out, and stock is drawn once');
select is(
  pg_temp.seq(array['mgr', 'stf'],
              array[format($q$select public.distribute_bundle(%L, 1, %L, true, %L, 'Auto-distributed on event completion')$q$, :bnOk, :whA, :evDone),
                    format('select public.distribute_bundle(%L, 1, %L, false, %L)', :bnOk, :whA, :evDone)],
              'select pg_temp.stock()'),
  'mgr=ok:1, stf=23505:-:duplicate key value violates unique constraint "bundle_distributions_event_uniq" '
  '=> 99|98|50|9|kits 3 holdings true out 1xmgr@event moved bundle_distribution:-1:mgr:true,bundle_distribution:-1:mgr:true,bundle_distribution:-2:mgr:true',
  'O2: the event''s completion first (a manager), then the kit page (staff, naming the event): the second is refused as a duplicate and its own draw is undone with it; stock is drawn once');
select is(
  pg_temp.seq(array['stfS', 'stf', 'mgrD'],
              array[format($q$select public.distribute_bundle(%L, 1, %L, true, %L, 'Auto-distributed on event completion')$q$, :bnOk, :whA, :evDone),
                    format($q$select public.distribute_bundle(%L, 1, %L, true, %L, 'Auto-distributed on event completion')$q$, :bnOk, :whA, :evDone),
                    format($q$select public.distribute_bundle(%L, 1, %L, true, %L, 'Auto-distributed on event completion')$q$, :bnOk, :whA, :evDone)],
              'select pg_temp.stock()'),
  'stfS=ok:1, stf=23505:-:duplicate key value violates unique constraint "bundle_distributions_event_uniq", '
  'mgrD=23505:-:duplicate key value violates unique constraint "bundle_distributions_event_uniq" '
  '=> 99|98|50|9|kits 3 holdings true out 1xstfS@event moved bundle_distribution:-1:stfS:true,bundle_distribution:-1:stfS:true,bundle_distribution:-2:stfS:true',
  'O3: three completions of the same event one after another (staff, staff, a manager through the completion arm): one hand-out, the other two duplicates, stock drawn once');
select is(
  pg_temp.seq(array['stf', 'stf'],
              array[format('select public.distribute_bundle(%L, 3, %L, false, %L)', :bnPh, :whA, :evDone),
                    format('select public.distribute_bundle(%L, 1, %L, false, %L)', :bnPh, :whA, :evDone)],
              'select pg_temp.stock()'),
  'stf=ok:1, stf=23505:-:duplicate key value violates unique constraint "bundle_distributions_event_uniq" '
  '=> 100|100|50|10|kits 0 holdings true out 3xstf@event moved bundle_distribution:-3:stf:true',
  'O4: the same for pre-assembled kits: the second hand-out naming the event is refused, and the part it had already drawn to build a fourth kit is put back with it');

-- ══ K. Retry keys below manager ═══════════════════════════════════════════
select is(
  pg_temp.seq(array['stf', 'stf', 'stf'],
              array[format($q$select public.distribute_bundle(%L, 1, %L, false, null, 'first send', 'key-0525-a')$q$, :bnOk, :whA),
                    format($q$select public.distribute_bundle(%L, 1, %L, false, null, 'first send', 'key-0525-a')$q$, :bnOk, :whA),
                    format($q$select public.distribute_bundle(%L, 1, %L, false, null, 'resend', 'key-0525-a')$q$, :bnOk, :whA)],
              format($q$select pg_temp.stock() || ' key ' || (select k.status || ':' || (k.resource_id = (select d.id from public.bundle_distributions d
                                                                                                         where d.idempotency_key = 'key-0525-a'))::text || ':' || k.resource_type
                                                               from public.idempotency_keys k
                                                              where k.organization_id = %L and k.scope = 'bundle_distribution' and k.key = 'key-0525-a')$q$, :orgA)),
  'stf=ok:1, stf=ok:1, stf=ok:1 => 99|98|50|9|kits 3 holdings true out 1xstf moved bundle_distribution:-1:stf:true,bundle_distribution:-1:stf:true,bundle_distribution:-2:stf:true '
  'key completed:true:bundle_distribution',
  'K1: a staff hand-out sent three times with one retry key is one hand-out and one draw; the key row is completed and names that hand-out');
select is(
  pg_temp.seq(array['stf', 'stf', 'stf', 'mgr', 'stfS'],
              array[format($q$select public.distribute_bundle(%L, 1, %L, false, null, null, 'key-0525-b')$q$, :bnOk, :whA),
                    format($q$select public.distribute_bundle(%L, 2, %L, false, null, null, 'key-0525-b')$q$, :bnOk, :whA),
                    format($q$select public.distribute_bundle(%L, 1, %L, false, null, null, 'key-0525-fixture')$q$, :bnOk, :whA),
                    format($q$select public.distribute_bundle(%L, 1, %L, false, null, null, 'key-0525-b')$q$, :bnOk, :whA),
                    format($q$select public.distribute_bundle(%L, 1, %L, false, null, null, 'key-0525-b')$q$, :bnOk, :whA)],
              'select pg_temp.stock()'),
  'stf=ok:1, stf=55000:-:idempotency_conflict, stf=55000:-:idempotency_conflict, mgr=55000:-:idempotency_conflict, stfS=55000:-:idempotency_conflict '
  '=> 99|98|50|9|kits 3 holdings true out 1xstf moved bundle_distribution:-1:stf:true,bundle_distribution:-1:stf:true,bundle_distribution:-2:stf:true',
  'K2: the same key with another quantity, a key an earlier hand-out of this kit already carries (0466), and a manager or another staff member resending a staff member''s key (0464) all conflict; none draws anything');
select is(
  pg_temp.seq(array['stf', 'stf', 'stf'],
              array[format($q$select public.distribute_bundle(%L, 1, %L, false, null, null, 'key-0525-c')$q$, :bnOk, :whA),
                    $q$select 1 from public.idempotency_keys$q$,
                    format($q$insert into public.idempotency_keys (organization_id, scope, key, request_hash) values (%L, 'bundle_distribution', 'key-0525-raw', 'x')$q$, :orgA)],
              format($q$select (select count(*) from public.idempotency_keys k where k.organization_id = %L)::text$q$, :orgA)),
  'stf=ok:1, stf=ok:0, stf=42501:idempotency_key_through_rpc:idempotency_key_through_rpc => 1',
  'K3: the retry-key table is as closed as before: the staff member whose hand-out wrote a key reads no key row (0506) and writes none directly (the 0464 guard)');
select is(
  pg_temp.seq(array['mgr', 'mgr', 'stf'],
              array[format($q$select public.distribute_bundle(%L, 1, %L, false, null, null, 'key-0525-d')$q$, :bnOk, :whA),
                    format($q$select public.distribute_bundle(%L, 1, %L, false, null, null, 'key-0525-d')$q$, :bnOk, :whA),
                    format($q$select public.distribute_bundle(%L, 1, %L, false, null, null, 'key-0525-d')$q$, :bnOk, :whA)],
              'select pg_temp.stock()'),
  'mgr=ok:1, mgr=ok:1, stf=55000:-:idempotency_conflict '
  '=> 99|98|50|9|kits 3 holdings true out 1xmgr moved bundle_distribution:-1:mgr:true,bundle_distribution:-1:mgr:true,bundle_distribution:-2:mgr:true',
  'K4: a manager''s keyed hand-out and its resend are as before, and a staff member resending the manager''s key gets the conflict, not the manager''s hand-out, and draws nothing');

-- ══ H. The helpers ════════════════════════════════════════════════════════
select is(
  pg_temp.seq(array['stf', 'stf', 'stf', 'stf', 'mgr'],
              array[format('select * from ledger.kit_for_staff_hand_out(%L)', :bnOk),
                    format($q$select * from ledger.kit_hand_out_key(%L, 'key-0525-fixture')$q$, :orgA),
                    format($q$select ledger.kit_hand_out_key_begin(%L, 'key-0525-h', 'x')$q$, :orgA),
                    format($q$select ledger.kit_hand_out_key_done(%L, 'key-0525-h', %L)$q$, :orgA, :dFix),
                    format('select * from ledger.kit_for_staff_hand_out(%L)', :bnOk)],
              format($q$select (select count(*) from public.idempotency_keys k where k.organization_id = %L)::text$q$, :orgA)),
  'stf=ok:0, stf=42501:-:forbidden, stf=42501:-:forbidden, stf=42501:-:forbidden, mgr=ok:0 => 0',
  'H1: outside a ledger call the helpers give nothing: no kit row, and the three key helpers refuse (42501), for the staff member they serve inside a hand-out and for a manager alike');
create temp table h2who as
select array['stf', 'stfTwo', 'dual', 'own', 'adm', 'mgr', 'stfD', 'stfPend', 'stfOff', 'stfExp', 'vwr', 'vwrG', 'stfB', 'cust'] as w;
select is(
  pg_temp.each((select w from h2who),
               format($q$select set_config('stockpilot.ledger', pg_current_xact_id()::text, true);
                         select * from ledger.kit_for_staff_hand_out(%L)$q$, :bnOk))
  || ' / ' ||
  pg_temp.each((select w from h2who),
               format($q$select set_config('stockpilot.ledger', pg_current_xact_id()::text, true);
                         select * from ledger.kit_hand_out_key(%L, 'key-0525-h2')$q$, :orgA),
               null,
               format($q$insert into public.idempotency_keys (organization_id, scope, key, request_hash, status, resource_type)
                         values (%L, 'bundle_distribution', 'key-0525-h2', 'x', 'in_progress', 'bundle_distribution')$q$, :orgA))
  || ' / ' ||
  pg_temp.each((select w from h2who),
               format($q$select set_config('stockpilot.ledger', pg_current_xact_id()::text, true);
                         select ledger.kit_hand_out_key_begin(%L, 'key-0525-h2', 'x')$q$, :orgA))
  || ' / ' ||
  pg_temp.each((select w from h2who),
               format($q$select set_config('stockpilot.ledger', pg_current_xact_id()::text, true);
                         select ledger.kit_hand_out_key_done(%L, 'key-0525-h2', %L)$q$, :orgA, :dFix),
               null,
               format($q$insert into public.idempotency_keys (organization_id, scope, key, request_hash, status, resource_type)
                         values (%L, 'bundle_distribution', 'key-0525-h2', 'x', 'in_progress', 'bundle_distribution')$q$, :orgA)),
  'stf=ok:1, stfTwo=ok:1, dual=ok:1, own=ok:0, adm=ok:0, mgr=ok:0, stfD=ok:0, stfPend=ok:0, stfOff=ok:0, stfExp=ok:0, '
  'vwr=ok:0, vwrG=ok:0, stfB=ok:0, cust=ok:0 / '
  'stf=ok:1, stfTwo=ok:1, dual=ok:1, own=ok:1, adm=ok:1, mgr=ok:1, '
  'stfD=42501:-:forbidden, stfPend=42501:-:forbidden, stfOff=42501:-:forbidden, stfExp=42501:-:forbidden, '
  'vwr=42501:-:forbidden, vwrG=42501:-:forbidden, stfB=42501:-:forbidden, cust=42501:-:forbidden / '
  'stf=ok:1, stfTwo=ok:1, dual=ok:1, own=ok:1, adm=ok:1, mgr=ok:1, '
  'stfD=42501:-:forbidden, stfPend=42501:-:forbidden, stfOff=42501:-:forbidden, stfExp=42501:-:forbidden, '
  'vwr=42501:-:forbidden, vwrG=42501:-:forbidden, stfB=42501:-:forbidden, cust=42501:-:forbidden / '
  'stf=ok:1, stfTwo=ok:1, dual=ok:1, own=ok:1, adm=ok:1, mgr=ok:1, '
  'stfD=42501:-:forbidden, stfPend=42501:-:forbidden, stfOff=42501:-:forbidden, stfExp=42501:-:forbidden, '
  'vwr=42501:-:forbidden, vwrG=42501:-:forbidden, stfB=42501:-:forbidden, cust=42501:-:forbidden',
  'H2: with the ledger flag raised by hand (what only a wrapper does), the helpers still answer only staff or above who hold bundles:distribute in that organization: no kit row, no key read and no key write (started or completed) for a staff member without it, a pending or disabled one, one whose act-as seat has run out, a viewer with or without the permission, another organization''s staff, or an account with no membership; and no kit row for a manager, admin or owner, whom the body''s own read serves');
select is(
  pg_temp.seq(array['stf', 'stf', 'stf'],
              array[$q$select set_config('stockpilot.ledger', pg_current_xact_id()::text, true)$q$,
                    format($q$select ledger.kit_hand_out_key_begin(%L, 'key-0525-fixture', 'x')$q$, :orgA),
                    format($q$select ledger.kit_hand_out_key_done(%L, 'key-0525-fixture', %L)$q$, :orgA, :dFix)],
              format($q$select (select k.status || ':' || coalesce(k.resource_id::text, 'no hand-out') from public.idempotency_keys k
                                 where k.organization_id = %L and k.key = 'key-0525-fixture')$q$, :orgA)),
  'stf=ok:1, stf=ok:1, stf=ok:1 => in_progress:no hand-out',
  'H3: the "done" helper marks a key only for a hand-out the caller wrote with that key: pointed at a manager''s hand-out carrying the same key, it changes nothing');
select is(
  pg_temp.seq(array['anon', 'anon'],
              array[format('select * from ledger.kit_for_staff_hand_out(%L)', :bnOk),
                    format('select public.distribute_bundle(%L, 1, %L, false)', :bnOk, :whA)]),
  'anon=42501:-:permission denied for schema ledger, anon=42501:-:permission denied for function distribute_bundle',
  'H4: a signed-out caller reaches neither the helpers nor the hand-out');

-- ══ C. A required component the caller can read but not write ═════════════
-- Today a staff member can write every item they can read, so the case is
-- planted: for these two attempts only, the item write rule also refuses the
-- Annex part below manager (inside the undone subtransaction). stfTwo reads
-- both buildings.
create temp table plant (k text primary key, stmt text not null);
insert into plant (k, stmt)
select 'annex_read_only',
       format('alter policy inventory_items_update on public.inventory_items using ((%s) and (id <> %L or public.has_org_role(organization_id, ''manager'')))',
              pg_get_expr(pol.polqual, pol.polrelid), '05250000-0000-0000-0000-0000000000e5')
  from pg_policy pol
 where pol.polrelid = 'public.inventory_items'::regclass and pol.polname = 'inventory_items_update';
-- The 0525 body with its component check switched off, and nothing else.
insert into plant (k, stmt)
select 'no_component_check',
       replace(pg_get_functiondef(p.oid), 'if v_staff and v_required < (select count(*)', 'if false and v_required < (select count(*)')
  from pg_proc p where p.oid = to_regprocedure('ledger.distribute_bundle(uuid,numeric,uuid,boolean,uuid,text,text)');
select is(
  pg_temp.each(array['stfTwo', 'mgr'], format('select public.distribute_bundle(%L, 1, %L, true)', :bnFar, :whA), 'select pg_temp.stock()',
               (select stmt from plant where k = 'annex_read_only')),
  'stfTwo=P0001:-:component_not_visible => 100|100|50|10|kits 3 holdings true out none moved none, '
  'mgr=ok:1 => 99|100|50|10|kits 3 holdings true out 1xmgr!short moved bundle_distribution:-1:mgr:true',
  'C1: a staff member who can read a required part but not write it is refused and nothing moves, where a manager gets the hand-out with the shortage recorded');
select is(
  pg_temp.each(array['stfTwo'], format('select public.distribute_bundle(%L, 1, %L, true)', :bnFar, :whA), 'select pg_temp.stock()',
               (select string_agg(stmt, '; ' order by k) from plant)),
  'stfTwo=ok:1 => 99|100|50|10|kits 3 holdings true out 1xstfTwo moved bundle_distribution:-1:stfTwo:true',
  'C2: with that one check switched off, the same call sends the kit out without the part and with no shortage on record: the check is what stops it');

-- ══ Z. Every undone attempt changed nothing ═══════════════════════════════
select is(pg_temp.state(), (select v from snap),
  'Z1: the undone attempts left every item, holding, movement, hand-out, retry key and notification, the ledger functions and the item rules as they were');

select * from finish();
rollback;
