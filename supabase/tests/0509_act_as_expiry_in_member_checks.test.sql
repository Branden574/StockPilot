-- supabase/tests/0509_act_as_expiry_in_member_checks.test.sql
-- (nothing in this file reads the migration's number)
-- pgTAP proof for migration 0509: three membership lookups that still took
-- an expired "act as" seat as a member get the expiry term the access gates
-- carry since S47 (0505), the same line copied exactly:
--   (m.impersonation_expires_at is null or m.impersonation_expires_at > now())
--   - the maintenance guard's local owner check (a maintenance request's
--     local owner must be an active member);
--   - create_rental's borrower check (a borrower who is a member must be an
--     active member);
--   - caller_is_warehouse_scoped's all-warehouses lookup (an expired seat
--     with all_warehouses set is scoped, as one without it already was).
-- Written to fail against 0508 in E1-E3, R1, R2, Q1-Q3 and X1-X3; every C
-- and P line passes there too.
--
-- An act-as seat is a platform admin's temporary owner membership: an
-- organization_members row whose impersonation_expires_at is 45 minutes
-- after it started. Until the sweep deletes an expired row, it is still an
-- accepted membership.
--
-- Personas (organization A):
--   own   the owner
--   mgr   a manager (holds maintenance_requests:manage and rentals:create)
--   stf   staff
--   alw   staff with all_warehouses
--   exp   an owner act-as seat that expired 1 minute ago (all_warehouses set)
--   liv   an owner act-as seat with 40 minutes left (all_warehouses set)
--
-- E.  The expired seat is refused as a local owner (42501, the guard's
--     existing words) and as a member borrower (22023 borrower_not_member),
--     and caller_is_warehouse_scoped answers it true (scoped).
-- C.  Controls: a live seat and staff are still accepted as local owner and
--     borrower, a borrower who is not a member still is, and
--     caller_is_warehouse_scoped answers the live seat, the manager and the
--     all-warehouses staff member false and plain staff true.
-- R.  One line per body, tagged '-- seat-expiry', carrying the term exactly;
--     taking it out gives the 0508 body exactly; the new md5 values.
-- P.  Posture: SECURITY mode, volatility, SET clause, owner and EXECUTE
--     unchanged.
-- Q.  The preflight, replayed from the statements the CLI recorded: it
--     refuses a second run and passes on the 0508 state.
-- X.  Mutations: each body without its line lets the expired seat through
--     again.
--
-- Roles: fixtures as the test superuser; every probe runs through
-- pg_temp.value, which sets claims and role inside a subtransaction that is
-- always undone. begin/rollback: nothing leaks. Namespace 50900000; undo
-- code XXSXP.

begin;

select plan(19);

\set org   '\'50900000-0000-0000-0000-00000000000a\''
\set own   '\'50900000-0000-0000-0000-0000000000a1\''
\set mgr   '\'50900000-0000-0000-0000-0000000000a2\''
\set stf   '\'50900000-0000-0000-0000-0000000000a3\''
\set alw   '\'50900000-0000-0000-0000-0000000000a4\''
\set exp   '\'50900000-0000-0000-0000-0000000000a5\''
\set liv   '\'50900000-0000-0000-0000-0000000000a6\''
\set wh    '\'50900000-0000-0000-0000-0000000000d1\''
\set item  '\'50900000-0000-0000-0000-0000000000b1\''
\set mr    '\'50900000-0000-0000-0000-000000000401\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 'sxp-own@sxp.test', '{}'::jsonb),
  (:mgr, 'sxp-mgr@sxp.test', '{}'::jsonb),
  (:stf, 'sxp-stf@sxp.test', '{}'::jsonb),
  (:alw, 'sxp-alw@sxp.test', '{}'::jsonb),
  (:exp, 'sxp-exp@sxp.test', '{}'::jsonb),
  (:liv, 'sxp-liv@sxp.test', '{}'::jsonb)
  on conflict (id) do nothing;

insert into public.organizations (id, name, slug, timezone, currency, plan)
values (:org, 'Seat Expiry Org', 'sxp-org-a', 'UTC', 'USD', 'pro');
insert into public.warehouses (id, organization_id, name, code, status)
values (:wh, :org, 'Seat Expiry Main', 'WH-SXP', 'active');

insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at, all_warehouses) values
  (:org, :own, 'owner',   now(),                         null,                          false),
  (:org, :mgr, 'manager', now(),                         null,                          false),
  (:org, :stf, 'staff',   now(),                         null,                          false),
  (:org, :alw, 'staff',   now(),                         null,                          true),
  (:org, :exp, 'owner',   now() - interval '50 minutes', now() - interval '1 minute',   true),
  (:org, :liv, 'owner',   now() - interval '5 minutes',  now() + interval '40 minutes', true);
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id)
values (:org, :stf, :wh, null);

insert into public.organization_modules (organization_id, module_id, enabled, tier) values
  (:org, 'maintenance_requests', true, 'optional'),
  (:org, 'rentals',              true, 'optional')
on conflict (organization_id, module_id) do update set enabled = true;

insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type, is_rental)
values (:item, :org, :wh, 'SXP-R', 'Rental item', 5, 'active', 'none', true);

insert into public.maintenance_requests
  (id, organization_id, requester_user_id, requester_name_snapshot, subject, description, priority, status)
values (:mr, :org, :stf, 'Staff requester', 'Window is cracked', 'Front office', 'normal', 'saved');

-- ══ Helpers ═══════════════════════════════════════════════════════════════
-- pg_temp.hint drops supautils' generic "Grant the required privileges ..."
-- hint on privilege errors, which depends on the image (0387's helper).
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
-- p_sql's one text value, as p_as with p_sub's claims, after p_prep (as the
-- superuser), inside a subtransaction that is ALWAYS undone: the value
-- ('null' for none), else '<sqlstate>:<hint or ->:<message>'.
create function pg_temp.value(p_as text, p_sub uuid, p_sql text, p_prep text default null)
returns text language plpgsql as $$
declare v text; v_state text; v_msg text; v_hint text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', coalesce(p_as, ''), true);
    if p_prep is not null then
      execute p_prep;
    end if;
    if p_as is not null then
      perform set_config('role', p_as, true);
    end if;
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XXSXP', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXSXP' then
    return coalesce(v, 'null');
  end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;
-- The three functions this migration restates, with the 0508 body md5s.
create temp table sxp_fn (k text primary key, sig text not null, old_md5 text not null);
insert into sxp_fn (k, sig, old_md5) values
  ('guard',  'public.tg_maintenance_requests_guard()',                                         '276cf27bfc1f122b7604a17b4555b357'),
  ('rental', 'public.create_rental(uuid,uuid,text,text,timestamp with time zone,text,jsonb)', '3afdf8a0120297a8cad8a8588c5efdc1'),
  ('scoped', 'public.caller_is_warehouse_scoped(uuid)',                                        '408da1354814d5dedbdab81e410775d0');
-- p_src without its tagged line.
-- Re-pinned by 0524: the guard and create_rental also carry two whole lines
-- tagged -- B112 each (the same lookups refuse a disabled account, 0524 R1),
-- cut here first so the seat-expiry line is measured against the 0508 body
-- as before.
-- Re-pinned by 0578: sxp_strip also cuts the check 0578 adds first to create_rental, and R2 pins its new md5 00eaea4030f56c28935f8d5a179d8b05.
create function pg_temp.sxp_strip(p_src text) returns text language sql immutable as $$
  select replace(regexp_replace(regexp_replace(p_src, E'\n[^\n]*-- B112(?=\n)', '', 'g'),
                                E'\n[^\n]*-- seat-expiry[^\n]*', '', 'g'),
                 E'  if not gate.session_meets_mfa() then\n    raise exception ''Enter your authenticator code to continue.''\n      using errcode = ''42501'', hint = ''aal2_required'';\n  end if;\n', '')
$$;
-- The 0508 function: the live definition of p_k's function without its
-- tagged line, re-created (only ever inside an undone subtransaction).
-- Refuses unless the definition carries exactly one tagged line.
create function pg_temp.unpatch(p_k text) returns void language plpgsql as $$
declare
  v_def text := pg_get_functiondef(to_regprocedure((select sig from sxp_fn where k = p_k)));
begin
  if (select count(*) from regexp_matches(v_def, '-- seat-expiry', 'g')) <> 1 then
    raise exception 'unpatch: % does not carry its seat-expiry line', p_k;
  end if;
  execute pg_temp.sxp_strip(v_def);
end $$;
create function pg_temp.pre(p_keys text[]) returns text language sql immutable as $$
  select string_agg(format('select pg_temp.unpatch(%L)', k), E';\n') from unnest(p_keys) k
$$;
-- The migration's preflight as the CLI recorded it (found by its dollar tag),
-- run after p_prep inside a subtransaction that is ALWAYS undone: 'ok', or
-- '<sqlstate>:<hint>:' and its message.
create function pg_temp.try_pre(p_prep text) returns text language plpgsql as $$
declare v_stmt text; v_state text; v_msg text; v_hint text;
begin
  select string_agg(st, E';\n') into v_stmt
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where position('$sxp_pre$' in st) > 0;
  if v_stmt is null then
    return 'the seat-expiry preflight is not recorded';
  end if;
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute v_stmt;
    raise exception using errcode = 'XXSXP', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXSXP' then
    return 'ok';
  end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;
-- As the manager: set the request's local owner to p_who; the owner read back.
create function pg_temp.set_owner(p_who uuid) returns text language sql immutable as $$
  select format('with u as (update public.maintenance_requests set local_owner_user_id = %L
                             where id = %L returning local_owner_user_id)
                 select local_owner_user_id::text from u', p_who, '50900000-0000-0000-0000-000000000401')
$$;
-- As the manager: a rental of one unit to borrower p_who ('null' for one
-- who is not a member); 'created' when it returns an id.
create function pg_temp.rent(p_who uuid) returns text language sql immutable as $$
  select format('select case when public.create_rental(%L, %L, %L, null, now() + interval ''3 days'', null,
                                                       %L::jsonb) is not null then ''created'' end',
                '50900000-0000-0000-0000-0000000000d1', p_who, 'Borrower',
                '[{"item_id": "50900000-0000-0000-0000-0000000000b1", "quantity": 1}]')
$$;

-- ══ E. The expired seat ═══════════════════════════════════════════════════
select is(pg_temp.value('authenticated', :mgr, pg_temp.set_owner(:exp)),
  '42501:-:That user is not an active member of this organization.',
  'E1: an expired act-as seat is refused as a maintenance request''s local owner');
select is(pg_temp.value('authenticated', :mgr, pg_temp.rent(:exp)),
  '22023:-:borrower_not_member',
  'E2: an expired act-as seat is refused as a member borrower');
select is(pg_temp.value('authenticated', :exp, format('select public.caller_is_warehouse_scoped(%L)::text', :org)),
  'true',
  'E3: caller_is_warehouse_scoped answers an expired act-as seat true (scoped) even with all_warehouses set');

-- ══ C. Controls ═══════════════════════════════════════════════════════════
select is(pg_temp.value('authenticated', :mgr, pg_temp.set_owner(:liv)) || '/'
          || pg_temp.value('authenticated', :mgr, pg_temp.set_owner(:stf)),
  '50900000-0000-0000-0000-0000000000a6/50900000-0000-0000-0000-0000000000a3',
  'C1: a live act-as seat and a staff member are still accepted as local owner');
select is(pg_temp.value('authenticated', :mgr, pg_temp.rent(:liv)) || '/'
          || pg_temp.value('authenticated', :mgr, pg_temp.rent(:stf)) || '/'
          || pg_temp.value('authenticated', :mgr, pg_temp.rent(null)),
  'created/created/created',
  'C2: a live act-as seat, a staff member and a borrower who is not a member are still accepted');
select is(
  (select string_agg(w.who || '=' || pg_temp.value('authenticated', w.id,
                                                    format('select public.caller_is_warehouse_scoped(%L)::text', :org)),
                     ' ' order by w.who)
     from (values ('alw', :alw::uuid), ('liv', :liv::uuid), ('mgr', :mgr::uuid), ('own', :own::uuid), ('stf', :stf::uuid)) w(who, id)),
  'alw=false liv=false mgr=false own=false stf=true',
  'C3: caller_is_warehouse_scoped is unchanged for a live seat, the owner, a manager, all-warehouses staff (false) and plain staff (true)');

-- ══ R. One line per body ══════════════════════════════════════════════════
select is(
  (select string_agg(f.k || '=' || (select count(*) from regexp_matches(p.prosrc, '-- seat-expiry', 'g'))::text
                     || '/' || (select count(*) from regexp_matches(p.prosrc,
                                  E'\n *and \\(m\\.impersonation_expires_at is null or m\\.impersonation_expires_at > now\\(\\)\\)  -- seat-expiry\n', 'g'))::text
                     || '/' || (md5(pg_temp.sxp_strip(p.prosrc)) = f.old_md5)::text, ', ' order by f.k)
     from sxp_fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  'guard=1/1/true, rental=1/1/true, scoped=1/1/true',
  'R1: each body carries one line tagged -- seat-expiry holding 0505''s expiry term exactly, and without it is its 0508 body exactly');
select is(
  (select string_agg(f.k || '=' || md5(p.prosrc), ', ' order by f.k)
     from sxp_fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  -- Re-pinned by 0524 (guard was 970dbf00d72b73216000a3af1616bf24, rental
  -- 64a66c444cd529bc5229f74eab4d7bc6): two lines tagged -- B112 each; without
  -- them each is this migration's body exactly (0524 R1).
  'guard=95331be6fc9263f01409a23caf1dcdf7, rental=00eaea4030f56c28935f8d5a179d8b05, scoped=b816ef6f82911837f747b948b8e02ce3',
  'R2: the new bodies (md5)');

-- ══ P. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(f.k || '=' || p.prosecdef::text || '/' || p.provolatile::text || '/'
                     || coalesce(array_to_string(p.proconfig, ';'), '') || '/' || pg_get_userbyid(p.proowner) || '/'
                     || coalesce((select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text, '-'),
                     ', ' order by f.k)
     from sxp_fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  'guard=false/v/search_path=public/postgres/{postgres=X/postgres,service_role=X/postgres}, '
  'rental=true/v/search_path=public/postgres/{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}, '
  'scoped=true/s/search_path=public/postgres/{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}',
  'P1: SECURITY mode, volatility, search_path, owner and EXECUTE are unchanged');
select is(
  (select pg_get_triggerdef(t.oid) from pg_trigger t
    where t.tgrelid = 'public.maintenance_requests'::regclass and t.tgfoid = 'public.tg_maintenance_requests_guard()'::regprocedure),
  'CREATE TRIGGER trg_aa_maintenance_requests_guard BEFORE INSERT OR UPDATE ON public.maintenance_requests FOR EACH ROW EXECUTE FUNCTION tg_maintenance_requests_guard()',
  'P2: the guard''s trigger is untouched');

-- ══ Q. The preflight ══════════════════════════════════════════════════════
select ok(pg_temp.try_pre(null) like '55000:sxp_pre:%drifted%',
  'Q1: the preflight refuses a second run (55000, hint sxp_pre)');
select is(pg_temp.try_pre(pg_temp.pre(array['guard', 'rental', 'scoped'])), 'ok',
  'Q2: the preflight passes on the 0508 state');
select ok((select v like '55000:sxp_pre:%create_rental%drifted%'
                and v not like '%caller_is_warehouse_scoped%' and v not like '%tg_maintenance_requests_guard%'
             from pg_temp.try_pre(pg_temp.pre(array['guard', 'scoped'])) v),
  'Q3: the preflight names a body that drifted, and only that one');

-- ══ X. Mutations ══════════════════════════════════════════════════════════
select is(pg_temp.value('authenticated', :mgr, pg_temp.set_owner(:exp), pg_temp.pre(array['guard'])),
  '50900000-0000-0000-0000-0000000000a5',
  'X1: the guard without its line takes the expired seat as local owner again');
select is(pg_temp.value('authenticated', :mgr, pg_temp.rent(:exp), pg_temp.pre(array['rental'])),
  'created',
  'X2: create_rental without its line takes the expired seat as borrower again');
select is(pg_temp.value('authenticated', :exp, format('select public.caller_is_warehouse_scoped(%L)::text', :org),
                        pg_temp.pre(array['scoped'])),
  'false',
  'X3: caller_is_warehouse_scoped without its line answers the expired seat false (not scoped) again');

-- ══ The answers nothing else changes ═════════════════════════════════════
select is((select coalesce(local_owner_user_id::text, 'none') from public.maintenance_requests where id = :mr)
          || '/' || (select count(*) from public.rentals where organization_id = :org)::text,
  'none/0', 'C4: every probe above was undone: no local owner set, no rental written');
select is(pg_temp.value('authenticated', :mgr, pg_temp.set_owner(null)),
  'null', 'C5: clearing the local owner still works');
select is(pg_temp.value('authenticated', :stf, pg_temp.rent(:stf)),
  'created', 'C6: a staff member assigned to the warehouse still rents to themselves');

select * from finish();
rollback;
