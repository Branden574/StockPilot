-- supabase/tests/0508_subject_gates_answer_for_the_caller.test.sql
-- (nothing in this file reads the migration's number)
-- Re-pinned by 0527 (B20): R4's md5(prosrc) pin of _notify_order_request_changes 28ebc201->fe44a1d2 moved.
-- That body's New order request title, on insert, names a member who placed the order for themselves from
-- their profile; who is told is unchanged (0527's test S3 proves the title expression is the only change).
-- The helper s53_strip puts that expression back before it strips, so R3 and Q2 still rebuild 0507's body.
-- pgTAP proof for the S53 migration (docket item S53): the two subject
-- access gates, public.user_can_access_warehouse and
-- public.user_can_access_inventory, answer only for the caller, an admin of
-- the warehouse's organization, or the service role; anyone else named gets
-- false. The three functions that ask about another member
-- (assign_picking's picker check, the New order request audience and the
-- purchase order notice reader) ask the same rule through two definer-only
-- twins, public._subject_can_access_warehouse and
-- public._subject_can_access_inventory, which no API role may execute.
-- Written to fail against 0507 in S1-S8, P1, R1, R2, R4, R5, Q1-Q4 and
-- X1-X5 (22 of 34; Q4 came with review round 1 and failed against the first
-- 0508 file too); every C and F line passes there too (the behaviour that
-- must not change), and so does R3 (a strip that finds nothing to strip).
--
-- Personas (organization A unless named):
--   own   the owner
--   adm   an admin
--   mgr   a manager
--   apr   staff granted orders:approve (a user override), assigned to W
--   stf   staff assigned to W (every charter)
--   col   staff assigned to W for charter C1 only (the colleague asked about)
--   vwr   a viewer assigned to W
--   admB  an admin of organization B
--
-- S.  Asking about someone else: staff, a manager, a viewer, an admin of
--     another organization and a session with no sign-in get false.
-- C.  Controls: a member asking about themselves, an admin and the owner of
--     the warehouse's organization, and the service role get the real
--     answer; anon still cannot call the gates; the rentals rule (which asks
--     about the caller) still shows each member their rows.
-- F.  The three internal callers still work: an approver below admin
--     assigns a picker who can write the warehouse (a viewer is still
--     refused), a staff member's order reaches the four approvers, and the
--     purchase order notice reader answers for a colleague.
-- P.  Posture: the twins are SECURITY DEFINER, STABLE, search_path=public,
--     owner postgres, EXECUTE for no API role; the gates keep theirs.
-- R.  One change per body: each gate carries three lines tagged "-- S53" and
--     without them equals its twin and the 0505 body; each caller carries
--     its tagged lines and, pointed back at the public gate, equals its 0507
--     body; the new md5 values and comments.
-- Q.  The migration's preflight, replayed from the statements the CLI
--     recorded: it refuses a second run, passes on the 0507 state, and names
--     a planted caller that asks about someone else (Q3), also through a
--     variable reassigned with =, looped over or declared again (Q4).
-- X.  Mutations (inside undone attempts): each gate without its S53 lines
--     answers for the colleague again; each caller pointed back at the
--     public gate loses its answer (invalid_picker, no notice, false).
--
-- Roles: fixtures as the test superuser; every probe runs through
-- pg_temp.value, which sets claims and role inside a subtransaction that is
-- always undone. begin/rollback: nothing leaks. Namespace 50800000; undo
-- code XXS53.

begin;

select plan(34);

\set org   '\'50800000-0000-0000-0000-00000000000a\''
\set orgB  '\'50800000-0000-0000-0000-00000000000b\''
\set own   '\'50800000-0000-0000-0000-0000000000a1\''
\set adm   '\'50800000-0000-0000-0000-0000000000a2\''
\set mgr   '\'50800000-0000-0000-0000-0000000000a3\''
\set apr   '\'50800000-0000-0000-0000-0000000000a4\''
\set stf   '\'50800000-0000-0000-0000-0000000000a5\''
\set col   '\'50800000-0000-0000-0000-0000000000a6\''
\set vwr   '\'50800000-0000-0000-0000-0000000000a7\''
\set admB  '\'50800000-0000-0000-0000-0000000000a8\''
\set wh    '\'50800000-0000-0000-0000-0000000000d1\''
\set rack  '\'50800000-0000-0000-0000-0000000000d2\''
\set whB   '\'50800000-0000-0000-0000-0000000000d3\''
\set c1    '\'50800000-0000-0000-0000-0000000000c1\''
\set c2    '\'50800000-0000-0000-0000-0000000000c2\''
\set ord   '\'50800000-0000-0000-0000-000000000101\''
\set ordN  '\'50800000-0000-0000-0000-000000000102\''
\set po    '\'50800000-0000-0000-0000-000000000201\''
\set rent  '\'50800000-0000-0000-0000-000000000301\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own,  's53-own@s53.test',  '{}'::jsonb),
  (:adm,  's53-adm@s53.test',  '{}'::jsonb),
  (:mgr,  's53-mgr@s53.test',  '{}'::jsonb),
  (:apr,  's53-apr@s53.test',  '{}'::jsonb),
  (:stf,  's53-stf@s53.test',  '{}'::jsonb),
  (:col,  's53-col@s53.test',  '{}'::jsonb),
  (:vwr,  's53-vwr@s53.test',  '{}'::jsonb),
  (:admB, 's53-admb@s53.test', '{}'::jsonb)
  on conflict (id) do nothing;

insert into public.organizations (id, name, slug, timezone, currency, plan) values
  (:org,  'S53 Org A', 's53-org-a', 'UTC', 'USD', 'pro'),
  (:orgB, 'S53 Org B', 's53-org-b', 'UTC', 'USD', 'pro');
insert into public.warehouses (id, organization_id, name, code, status) values
  (:wh,  :org,  'S53 Main', 'WH-S53',  'active'),
  (:whB, :orgB, 'S53 B',    'WH-S53B', 'active');
insert into public.locations (id, organization_id, warehouse_id, name, type, kind)
values (:rack, :org, :wh, 'S53-R1', 'shelf', 'rack');
insert into public.charters (id, organization_id, name) values
  (:c1, :org, 'S53 Charter One'),
  (:c2, :org, 'S53 Charter Two');
insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values
  (:org, :wh, :c1),
  (:org, :wh, :c2);

insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org,  :own,  'owner',   now()),
  (:org,  :adm,  'admin',   now()),
  (:org,  :mgr,  'manager', now()),
  (:org,  :apr,  'staff',   now()),
  (:org,  :stf,  'staff',   now()),
  (:org,  :col,  'staff',   now()),
  (:org,  :vwr,  'viewer',  now()),
  (:orgB, :admB, 'admin',   now());
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id) values
  (:org, :apr, :wh, null),
  (:org, :stf, :wh, null),
  (:org, :col, :wh, :c1),
  (:org, :vwr, :wh, null);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
values (:org, :apr, 'orders:approve', true);

-- An order in picking (F1, F2, X3), a rental (C6) and a purchase order to
-- the rack that col created (F4, X5).
insert into public.order_requests
  (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type)
values (:ord, :org, :wh, 'pick_slip_generated', :stf, 'internal', 'pickup');
insert into public.rentals (id, organization_id, warehouse_id, borrower_name, expected_return_at, status)
values (:rent, :org, :wh, 'Borrower S53', now() + interval '7 days', 'out');
insert into public.purchase_orders (id, organization_id, po_number, status, destination_location_id, created_by)
values (:po, :org, 'PO-S53-1', 'draft', :rack, :col);

-- ══ Helpers ═══════════════════════════════════════════════════════════════
-- pg_temp.hint drops supautils' generic "Grant the required privileges ..."
-- hint on privilege errors, which depends on the image (0387's helper).
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
-- p_sql's one text value, as p_as (the superuser when null) with p_sub's
-- claims (none when null), after p_prep (as the superuser, with the claims
-- already set, so a trigger it fires sees them), inside a subtransaction
-- that is ALWAYS undone: the value ('null' for none), else
-- '<sqlstate>:<hint or ->:<message>'.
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
    raise exception using errcode = 'XXS53', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXS53' then
    return coalesce(v, 'null');
  end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;
-- p_src (a body or a whole definition) with its S53 text taken out: in a
-- caller each tagged line asks the public gate again and loses its tag;
-- then every line still tagged (the gates' three) is cut.
-- Since 0527 (B20) the order notice also carries one later change, its New
-- order request title expression; it is put back first, so the 0507 state
-- this file rebuilds is still 0507's (R3 and Q2 are unchanged).
create function pg_temp.s53_strip(p_src text) returns text language sql immutable as $$
  select regexp_replace(
           regexp_replace(replace(p_src, $b20new$
                    then ' from ' || new.requester_name
                    -- B20: an order a member places for themselves carries no
                    -- requester_name; name them from their profile. No profile
                    -- name: the title stays as it was. Never an email address.
                    else coalesce(' from ' || (select nullif(btrim(up.full_name), '')
                                                 from public.user_profiles up
                                                where up.id = new.requester_user_id), '')
               end;$b20new$, $b20old$
                    then ' from ' || new.requester_name else '' end;$b20old$),
                          E'public\\._subject_can_access_(warehouse|inventory)\\(([^\n]*?)  -- S53\n',
                          E'public.user_can_access_\\1(\\2\n', 'g'),
           E'\n[^\n]*-- S53[^\n]*', '', 'g')
$$;
-- The pre-S53 function: the live definition of p_sig through s53_strip,
-- then re-created (only ever inside an undone subtransaction). Refuses
-- unless the definition carries p_n S53 lines and the strip cut them all,
-- so a mutation never passes by cutting nothing.
create function pg_temp.unpatch(p_sig text, p_n int) returns void language plpgsql as $$
declare
  v_def text := pg_get_functiondef(to_regprocedure(p_sig));
  v_new text;
begin
  if (select count(*) from regexp_matches(v_def, '-- S53', 'g')) <> p_n then
    raise exception 'unpatch: % does not carry its % S53 lines', p_sig, p_n;
  end if;
  v_new := pg_temp.s53_strip(v_def);
  if (select count(*) from regexp_matches(v_new, '-- S53', 'g')) <> 0 then
    raise exception 'unpatch: % kept S53 lines', p_sig;
  end if;
  execute v_new;
end $$;
-- The five functions S53 restates, with their tagged line counts.
create temp table s53_fn (k text primary key, sig text not null, n int not null);
insert into s53_fn (k, sig, n) values
  ('warehouse',  'public.user_can_access_warehouse(uuid,uuid,text)',      3),
  ('inventory',  'public.user_can_access_inventory(uuid,uuid,uuid,text)', 3),
  ('picking',    'public.assign_picking(uuid,uuid)',                      1),
  ('order_note', 'public._notify_order_request_changes()',                2),
  ('po_reader',  'public._notify_po_readable_by(uuid,uuid)',              1);
-- p_keys' pre-S53 functions, as one statement list for p_prep.
create function pg_temp.pre(p_keys text[]) returns text language sql stable as $$
  select string_agg(format('select pg_temp.unpatch(%L, %s)', f.sig, f.n), E';\n' order by k.o)
    from unnest(p_keys) with ordinality k(key, o)
    join s53_fn f on f.k = k.key
$$;
-- The migration's preflight as the CLI recorded it (found by its dollar tag,
-- so the file's number is never read), run after p_prep inside a
-- subtransaction that is ALWAYS undone: 'ok', or '<sqlstate>:<hint>:' and
-- its message.
create function pg_temp.try_pre(p_prep text) returns text language plpgsql as $$
declare v_stmt text; v_state text; v_msg text; v_hint text;
begin
  select string_agg(st, E';\n') into v_stmt
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where position('$s53_pre$' in st) > 0;
  if v_stmt is null then
    return 'the S53 preflight is not recorded';
  end if;
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute v_stmt;
    raise exception using errcode = 'XXS53', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXS53' then
    return 'ok';
  end if;
  return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
end $$;
-- The 0507 state: the five bodies without their S53 text, the twins gone.
create function pg_temp.state_0507() returns text language sql stable as $$
  select pg_temp.pre(array['warehouse', 'inventory', 'picking', 'order_note', 'po_reader'])
         || E';\ndrop function public._subject_can_access_warehouse(uuid, uuid, text)'
         || E';\ndrop function public._subject_can_access_inventory(uuid, uuid, uuid, text)'
$$;
-- The New order request notices a new order of p_id reaches, as
-- '<count>:<recipients in persona order>'.
create function pg_temp.order_note(p_id uuid) returns text language sql stable as $$
  select count(*)::text || ':' || coalesce(string_agg(
           case n.user_id
             when '50800000-0000-0000-0000-0000000000a1' then 'own'
             when '50800000-0000-0000-0000-0000000000a2' then 'adm'
             when '50800000-0000-0000-0000-0000000000a3' then 'mgr'
             when '50800000-0000-0000-0000-0000000000a4' then 'apr'
             else 'other' end, ',' order by n.user_id), '')
    from public.notifications n
   where n.type = 'order_request.created' and n.metadata ->> 'order_request_id' = p_id::text
$$;
-- A new order by stf in W, placed with stf's claims (the trigger reads them).
create function pg_temp.place() returns text language sql immutable as $$
  select $q$insert into public.order_requests
              (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type)
            values ('50800000-0000-0000-0000-000000000102', '50800000-0000-0000-0000-00000000000a',
                    '50800000-0000-0000-0000-0000000000d1', 'pending_approval',
                    '50800000-0000-0000-0000-0000000000a5', 'internal', 'pickup')$q$
$$;

-- ══ S. Asking about someone else ══════════════════════════════════════════
select is(pg_temp.value('authenticated', :stf, format('select public.user_can_access_warehouse(%L, %L, %L)::text', :col, :wh, 'read')),
  'false', 'S1: staff asking whether a colleague may read the warehouse gets false');
select is(pg_temp.value('authenticated', :stf, format('select public.user_can_access_warehouse(%L, %L, %L)::text', :col, :wh, 'write')),
  'false', 'S2: staff asking whether a colleague may write in the warehouse gets false');
select is(pg_temp.value('authenticated', :stf, format('select public.user_can_access_inventory(%L, %L, %L, %L)::text', :col, :wh, :c1, 'read')),
  'false', 'S3: staff asking about a colleague''s charter gets false (the charter limit is not revealed)');
select is(pg_temp.value('authenticated', :mgr, format('select public.user_can_access_inventory(%L, %L, %L, %L)::text', :col, :wh, :c1, 'write')),
  'false', 'S4: a manager asking about a colleague''s charter gets false');
select is(pg_temp.value('authenticated', :mgr, format('select public.user_can_access_warehouse(%L, %L, %L)::text', :vwr, :wh, 'read')),
  'false', 'S5: a manager asking about a viewer''s assignment gets false');
select is(pg_temp.value('authenticated', :vwr, format('select public.user_can_access_warehouse(%L, %L, %L)::text', :stf, :wh, 'read')),
  'false', 'S6: a viewer asking about a colleague gets false');
select is(pg_temp.value('authenticated', :admB, format('select public.user_can_access_warehouse(%L, %L, %L)::text', :col, :wh, 'read')),
  'false', 'S7: an admin of another organization asking about a member gets false');
select is(pg_temp.value(null, null, format('select public.user_can_access_warehouse(%L, %L, %L)::text || %L || public.user_can_access_inventory(%L, %L, null, %L)::text',
                                           :col, :wh, 'read', '/', :col, :wh, 'read')),
  'false/false', 'S8: a session with no sign-in (operator SQL) gets false; internal code asks the twins');

-- ══ C. Controls ═══════════════════════════════════════════════════════════
select is(pg_temp.value('authenticated', :col, format(
  'select concat_ws(%L, public.user_can_access_warehouse(%L, %L, %L)::text, public.user_can_access_warehouse(%L, %L, %L)::text,
                       public.user_can_access_inventory(%L, %L, %L, %L)::text, public.user_can_access_inventory(%L, %L, %L, %L)::text)',
  '/', :col, :wh, 'read', :col, :wh, 'write', :col, :wh, :c1, 'read', :col, :wh, :c2, 'read')),
  'true/true/true/false', 'C1: a member asking about themselves gets the real answer (warehouse read and write, charter one yes, charter two no)');
select is(pg_temp.value('authenticated', :adm, format(
  'select concat_ws(%L, public.user_can_access_warehouse(%L, %L, %L)::text, public.user_can_access_inventory(%L, %L, %L, %L)::text,
                       public.user_can_access_inventory(%L, %L, %L, %L)::text, public.user_can_access_warehouse(%L, %L, %L)::text)',
  '/', :col, :wh, 'write', :col, :wh, :c1, 'write', :col, :wh, :c2, 'read', :vwr, :wh, 'write')),
  'true/true/false/false', 'C2: an admin of the warehouse''s organization gets a member''s real answers (admins read every assignment)');
select is(pg_temp.value('authenticated', :own, format('select public.user_can_access_inventory(%L, %L, %L, %L)::text', :col, :wh, :c2, 'read')),
  'false', 'C3: the owner gets the real answer too (charter two: no)');
select is(pg_temp.value('authenticated', :own, format('select public.user_can_access_inventory(%L, %L, %L, %L)::text', :col, :wh, :c1, 'read')),
  'true', 'C3b: the owner gets the real answer too (charter one: yes)');
select is(pg_temp.value('service_role', null, format('select public.user_can_access_warehouse(%L, %L, %L)::text || %L || public.user_can_access_inventory(%L, %L, %L, %L)::text',
                                                     :col, :wh, 'read', '/', :col, :wh, :c2, 'read')),
  'true/false', 'C4: the service role gets the real answers');
select is(pg_temp.value('anon', null, format('select public.user_can_access_warehouse(%L, %L, %L)::text', :col, :wh, 'read')),
  '42501:-:permission denied for function user_can_access_warehouse', 'C5: anon still cannot call the gates');
select is(pg_temp.value('authenticated', :stf, format('select count(*)::text from public.rentals where id = %L', :rent))
          || '/' || pg_temp.value('authenticated', :vwr, format('select count(*)::text from public.rentals where id = %L', :rent))
          || '/' || pg_temp.value('authenticated', :admB, format('select count(*)::text from public.rentals where id = %L', :rent)),
  '1/1/0', 'C6: the rentals rule asks about the caller: assigned staff and the viewer read the rental, an outsider does not');

-- ══ F. The internal callers ═══════════════════════════════════════════════
select is(pg_temp.value('authenticated', :apr, format('select (public.assign_picking(%L, %L)).assigned_picker_id::text', :ord, :col)),
  '50800000-0000-0000-0000-0000000000a6', 'F1: an approver below admin assigns a picker who can write the warehouse');
select is(pg_temp.value('authenticated', :apr, format('select (public.assign_picking(%L, %L)).assigned_picker_id::text', :ord, :vwr)),
  'P0001:-:invalid_picker', 'F2: a viewer is still refused as a picker');
select is(pg_temp.value(null, :stf, format('select pg_temp.order_note(%L)', :ordN), pg_temp.place()),
  '4:own,adm,mgr,apr', 'F3: a staff member''s new order reaches every approver who can write the warehouse');
select is(pg_temp.value(null, :mgr, format('select public._notify_po_readable_by(%L, %L)::text', :po, :col)),
  'true', 'F4: the purchase order notice reader answers for a colleague whatever the caller''s role');

-- ══ P. Posture ════════════════════════════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || '=' || p.prosecdef::text || '/' || p.provolatile::text || '/'
                     || coalesce(array_to_string(p.proconfig, ';'), '') || '/' || pg_get_userbyid(p.proowner) || '/'
                     || p.proisstrict::text || '/' || p.proleakproof::text || '/' || p.proparallel::text || '/'
                     || format_type(p.prorettype, null) || '/'
                     || coalesce((select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text, '-'),
                     ', ' order by p.oid::regprocedure::text)
     from pg_proc p
    where p.oid in (to_regprocedure('public._subject_can_access_warehouse(uuid,uuid,text)'),
                    to_regprocedure('public._subject_can_access_inventory(uuid,uuid,uuid,text)'),
                    to_regprocedure('public.user_can_access_warehouse(uuid,uuid,text)'),
                    to_regprocedure('public.user_can_access_inventory(uuid,uuid,uuid,text)'))),
  '_subject_can_access_inventory(uuid,uuid,uuid,text)=true/s/search_path=public/postgres/false/false/u/boolean/{postgres=X/postgres}, '
  '_subject_can_access_warehouse(uuid,uuid,text)=true/s/search_path=public/postgres/false/false/u/boolean/{postgres=X/postgres}, '
  'user_can_access_inventory(uuid,uuid,uuid,text)=true/s/search_path=public/postgres/false/false/u/boolean/{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}, '
  'user_can_access_warehouse(uuid,uuid,text)=true/s/search_path=public/postgres/false/false/u/boolean/{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}',
  'P1: the twins are SECURITY DEFINER, STABLE, search_path=public, owned by postgres and executable by no API role; the gates keep their posture and grants');

-- ══ R. One change per body ════════════════════════════════════════════════
select is(
  (select string_agg(f.k || '=' || (select count(*) from regexp_matches(p.prosrc, '-- S53', 'g'))::text, ', ' order by f.k)
     from s53_fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  'inventory=3, order_note=2, picking=1, po_reader=1, warehouse=3',
  'R1: each restated body carries its S53 lines (gates three, the order notice two, the others one)');
select is(
  (select string_agg(k || '=' || md5(pg_temp.s53_strip(p.prosrc)) || '/'
                     || coalesce((select md5(t.prosrc) from pg_proc t where t.oid = to_regprocedure(twin)), 'none'),
                     ', ' order by k)
     from (values ('warehouse', 'public.user_can_access_warehouse(uuid,uuid,text)', 'public._subject_can_access_warehouse(uuid,uuid,text)'),
                  ('inventory', 'public.user_can_access_inventory(uuid,uuid,uuid,text)', 'public._subject_can_access_inventory(uuid,uuid,uuid,text)')) v(k, sig, twin)
     join pg_proc p on p.oid = to_regprocedure(v.sig)),
  'inventory=f80f6ad98ba24e160661117f2c146091/f80f6ad98ba24e160661117f2c146091, '
  'warehouse=c3e618bb3c05d227e1f61686e5a1848f/c3e618bb3c05d227e1f61686e5a1848f',
  'R2: each gate without its S53 lines is its 0505 body, and its twin is that body exactly (one rule, two doors)');
select is(
  (select string_agg(f.k || '=' || md5(pg_temp.s53_strip(p.prosrc)), ', ' order by f.k)
     from s53_fn f join pg_proc p on p.oid = to_regprocedure(f.sig)
    where f.k in ('picking', 'order_note', 'po_reader')),
  'order_note=ca103ffa6669cdb7b885099c9a794fb5, picking=d7dd701430f6e6835d9fbe73cff5df45, po_reader=d3c06c1a371ffb4a25fcca6069a92a1d',
  'R3: each caller pointed back at the public gate is its 0507 body exactly');
select is(
  (select string_agg(f.k || '=' || md5(p.prosrc), ', ' order by f.k)
     from s53_fn f join pg_proc p on p.oid = to_regprocedure(f.sig)),
  'inventory=b265555a641983bf4a708eb7c4c0a75f, order_note=fe44a1d2e2fde8372276eed01e4fd606, picking=5ed9b12743ea8c600d57d7dec692766d, po_reader=3bba33e7684ec641bfd39114094d04e6, warehouse=6b0d95acda0562cdf5d87ab8c1afad44',
  'R4: the new bodies (md5)');
select is(
  (select string_agg(p.proname || '=' || coalesce(md5(obj_description(p.oid, 'pg_proc')), '-'), ', ' order by p.proname)
     from pg_proc p
    where p.oid in (to_regprocedure('public._subject_can_access_warehouse(uuid,uuid,text)'),
                    to_regprocedure('public._subject_can_access_inventory(uuid,uuid,uuid,text)'),
                    to_regprocedure('public.user_can_access_warehouse(uuid,uuid,text)'),
                    to_regprocedure('public.user_can_access_inventory(uuid,uuid,uuid,text)'))),
  '_subject_can_access_inventory=8d8bfae346f6e1383822ba3b484d29d1, _subject_can_access_warehouse=ba7cc8eea631a5ed81637799b28c24ec, user_can_access_inventory=7c34ee9a657292fe68346e24462af102, user_can_access_warehouse=61496716f5871caa7a76372cde322caf',
  'R5: the comments on the gates and the twins (md5)');

-- ══ Q. The preflight ══════════════════════════════════════════════════════
select ok(pg_temp.try_pre(null) like '55000:s53_pre:%_subject_can_access_warehouse(uuid,uuid,text) exists%',
  'Q1: the preflight refuses a second run (55000, hint s53_pre)');
select is(pg_temp.try_pre(pg_temp.state_0507()), 'ok',
  'Q2: the preflight passes on the 0507 state');
select ok(pg_temp.try_pre(pg_temp.state_0507() || E';\n'
            || $q$create function public.zz_s53_probe(p uuid) returns boolean language sql stable security definer set search_path = public
                  as $f$ select public.user_can_access_warehouse(p, null, 'read') $f$$q$)
          like '55000:s53_pre:%zz_s53_probe(uuid): p%',
  'Q3: the preflight names a planted function that asks a public gate about someone else');
select ok(pg_temp.try_pre(pg_temp.state_0507() || E';\n'
            || $q$create function public.zz_s53_eq(p uuid) returns boolean language plpgsql stable set search_path = public
                  as $f$ declare v_e uuid := auth.uid(); begin v_e = p; return public.user_can_access_warehouse(v_e, null, 'read'); end $f$;
                  create function public.zz_s53_foreach(p uuid[]) returns boolean language plpgsql stable set search_path = public
                  as $f$ declare v_f uuid := auth.uid(); begin foreach v_f in array p loop return public.user_can_access_warehouse(v_f, null, 'read'); end loop; return false; end $f$;
                  create function public.zz_s53_nested(p uuid) returns boolean language plpgsql stable set search_path = public
                  as $f$ declare v_n uuid := auth.uid(); begin declare v_n uuid := p; begin return public.user_can_access_warehouse(v_n, null, 'read'); end; end $f$$q$)
          ~ '^55000:s53_pre:.*zz_s53_eq\(uuid\): v_e.*zz_s53_foreach\(uuid\[\]\): v_f.*zz_s53_nested\(uuid\): v_n',
  'Q4: the preflight also names a variable reassigned with =, looped over with FOREACH, or declared again in a nested block');

-- ══ X. Mutations ══════════════════════════════════════════════════════════
select is(pg_temp.value('authenticated', :stf, format('select public.user_can_access_warehouse(%L, %L, %L)::text', :col, :wh, 'read'),
                        pg_temp.pre(array['warehouse'])),
  'true', 'X1: the warehouse gate without its S53 lines answers staff about a colleague again');
select is(pg_temp.value('authenticated', :stf, format('select public.user_can_access_inventory(%L, %L, %L, %L)::text', :col, :wh, :c1, 'read'),
                        pg_temp.pre(array['inventory'])),
  'true', 'X2: the inventory gate without its S53 lines answers staff about a colleague''s charter again');
select is(pg_temp.value('authenticated', :apr, format('select (public.assign_picking(%L, %L)).assigned_picker_id::text', :ord, :col),
                        pg_temp.pre(array['picking'])),
  'P0001:-:invalid_picker', 'X3: assign_picking asking the public gate about its picker would refuse every approver below admin');
select is(pg_temp.value(null, :stf, format('select pg_temp.order_note(%L)', :ordN),
                        pg_temp.pre(array['order_note']) || E';\n' || pg_temp.place()),
  '0:', 'X4: the order notice asking the public gate would reach no approver for a staff member''s order');
select is(pg_temp.value(null, :mgr, format('select public._notify_po_readable_by(%L, %L)::text', :po, :col),
                        pg_temp.pre(array['po_reader'])),
  'false', 'X5: the purchase order notice reader asking the public gate would answer false for a colleague');

select * from finish();
rollback;
