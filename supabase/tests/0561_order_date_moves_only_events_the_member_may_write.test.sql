-- supabase/tests/0561_order_date_moves_only_events_the_member_may_write.test.sql
-- pgTAP proof for migration 0561: revise_order_needed_by moves the order's Schedule
-- event only when the event has no warehouse or the caller may write the event's
-- own warehouse; the order's date changes in every case.
--
-- G. The function's header, privileges and the recorded steps (preflight, post-check).
-- R. The rule: staff with the approve permission who work in the order's warehouse move
--    an event of that warehouse and one with no warehouse; an event of another warehouse
--    is left as it is and the order still moves; a closed event is left; staff of both
--    warehouses, a manager, an admin and the owner move every event; the refusals of the
--    gates before the event (another warehouse's order) are as they were.
-- K. What did not change: the answer's keys, the version check, the reminder marks, a
--    description rewritten by hand, the other callers of the function.
-- M. Mutants (each undone): the old body moves the event of another warehouse; a body
--    without the empty-warehouse term leaves an event with no warehouse alone for staff.
-- P. The preflight and the post-check replayed.
--
-- Roles: fixtures as the test superuser; the function runs as authenticated with
-- request.jwt.claim.sub. begin/rollback: nothing leaks. Namespace 05610000.

begin;

select plan(24);

\set orgA  '\'05610000-0000-4000-8000-00000000000a\''
\set orgB  '\'05610000-0000-4000-8000-00000000000b\''
\set own   '\'05610000-0000-4000-8000-0000000000a0\''
\set adm   '\'05610000-0000-4000-8000-0000000000a1\''
\set mgr   '\'05610000-0000-4000-8000-0000000000a2\''
\set sa    '\'05610000-0000-4000-8000-0000000000a3\''
\set sb    '\'05610000-0000-4000-8000-0000000000a4\''
\set sab   '\'05610000-0000-4000-8000-0000000000a5\''
\set va    '\'05610000-0000-4000-8000-0000000000a6\''
\set whA   '\'05610000-0000-4000-8000-0000000000d1\''
\set whB   '\'05610000-0000-4000-8000-0000000000d2\''
\set oAA   '\'05610000-0000-4000-8000-000000000101\''
\set oAB   '\'05610000-0000-4000-8000-000000000102\''
\set oAN   '\'05610000-0000-4000-8000-000000000103\''
\set oAC   '\'05610000-0000-4000-8000-000000000104\''
\set oBB   '\'05610000-0000-4000-8000-000000000105\''
\set oAH   '\'05610000-0000-4000-8000-000000000106\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own, '0561-own@test.local', '{}'::jsonb), (:adm, '0561-adm@test.local', '{}'::jsonb),
  (:mgr, '0561-mgr@test.local', '{}'::jsonb), (:sa, '0561-sa@test.local', '{}'::jsonb),
  (:sb, '0561-sb@test.local', '{}'::jsonb), (:sab, '0561-sab@test.local', '{}'::jsonb),
  (:va, '0561-va@test.local', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, '0561 Needed-by A', '0561-needed-by-a'), (:orgB, '0561 Needed-by B', '0561-needed-by-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner', now()), (:orgA, :adm, 'admin', now()), (:orgA, :mgr, 'manager', now()),
  (:orgA, :sa, 'staff', now()), (:orgA, :sb, 'staff', now()), (:orgA, :sab, 'staff', now()),
  (:orgA, :va, 'viewer', now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, '0561 Main', 'WH-0561A', 'active'), (:whB, :orgA, '0561 Annex', 'WH-0561B', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :sa, :whA, true), (:orgA, :sb, :whB, true),
  (:orgA, :sab, :whA, true), (:orgA, :sab, :whB, false), (:orgA, :va, :whA, true);
-- Staff with the approve permission (the gate before the warehouse gate).
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :sa, 'orders:approve', true), (:orgA, :sb, 'orders:approve', true),
  (:orgA, :sab, 'orders:approve', true), (:orgA, :va, 'orders:approve', true);

insert into public.order_requests
  (id, organization_id, warehouse_id, status, source, requester_user_id, fulfillment_type, needed_by) values
  (:oAA, :orgA, :whA, 'approved', 'internal', :sa, 'pickup', date_trunc('minute', now()) + interval '3 days'),
  (:oAB, :orgA, :whA, 'approved', 'internal', :sa, 'pickup', date_trunc('minute', now()) + interval '3 days'),
  (:oAN, :orgA, :whA, 'approved', 'internal', :sa, 'pickup', date_trunc('minute', now()) + interval '3 days'),
  (:oAC, :orgA, :whA, 'approved', 'internal', :sa, 'pickup', date_trunc('minute', now()) + interval '3 days'),
  (:oBB, :orgA, :whB, 'approved', 'internal', :sb, 'pickup', date_trunc('minute', now()) + interval '3 days'),
  (:oAH, :orgA, :whA, 'approved', 'internal', :sa, 'pickup', date_trunc('minute', now()) + interval '3 days');
-- oAA: event in warehouse A. oAB: event in warehouse B. oAN: event with no warehouse.
-- oAC: completed event in warehouse B. oBB: event in warehouse B. oAH: event in B whose
-- description a person rewrote.
insert into public.schedule_events
  (id, organization_id, title, starts_at, ends_at, warehouse_id, details, status, order_request_id,
   created_by, updated_by, reminded_24h_at, reminded_1h_at) values
  ('05610000-0000-4000-8000-000000000201', :orgA, 'SO AA', date_trunc('minute', now()) + interval '3 days',
   date_trunc('minute', now()) + interval '3 days 1 hour', :whA, 'Auto-created from order SO-056101. Needed by the old date.', 'scheduled', :oAA, :mgr, :mgr, now() - interval '2 hours', now() - interval '1 hour'),
  ('05610000-0000-4000-8000-000000000202', :orgA, 'SO AB', date_trunc('minute', now()) + interval '3 days',
   date_trunc('minute', now()) + interval '3 days 1 hour', :whB, 'Auto-created from order SO-056102. Needed by the old date.', 'scheduled', :oAB, :mgr, :mgr, now() - interval '2 hours', now() - interval '1 hour'),
  ('05610000-0000-4000-8000-000000000203', :orgA, 'SO AN', date_trunc('minute', now()) + interval '3 days',
   null, null, 'Auto-created from order SO-056103. Needed by the old date.', 'scheduled', :oAN, :mgr, :mgr, now() - interval '2 hours', null),
  ('05610000-0000-4000-8000-000000000204', :orgA, 'SO AC', date_trunc('minute', now()) + interval '3 days',
   null, :whB, 'old', 'completed', :oAC, :mgr, :mgr, now() - interval '2 hours', null),
  ('05610000-0000-4000-8000-000000000205', :orgA, 'SO BB', date_trunc('minute', now()) + interval '3 days',
   null, :whB, 'Auto-created from order SO-056105. Needed by the old date.', 'in_progress', :oBB, :mgr, :mgr, now() - interval '2 hours', null),
  ('05610000-0000-4000-8000-000000000206', :orgA, 'SO AH', date_trunc('minute', now()) + interval '3 days',
   null, :whB, 'A person wrote this by hand.', 'scheduled', :oAH, :mgr, :mgr, now() - interval '2 hours', now() - interval '1 hour');

-- One call as a member, always undone. Returns the answer's two flags and what
-- the order and its event look like afterwards, or '<sqlstate>:<hint>'.
create function pg_temp.go(p_sub uuid, p_order uuid, p_prep text default null) returns text language plpgsql as $$
declare
  v_cur timestamptz; v_new timestamptz; v_ans jsonb; v_ev public.schedule_events; v_ord public.order_requests;
  v_out text; v_state text; v_hint text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    select o.needed_by into v_cur from public.order_requests o where o.id = p_order;
    v_new := date_trunc('minute', now()) + interval '10 days';
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      v_ans := public.revise_order_needed_by(p_order, v_new, v_cur, 'Moved by the school',
                 'Auto-created from order SO-056100. Needed by the new date.');
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
      reset role;
      v_out := v_state || ':' || coalesce(nullif(v_hint, ''), '-');
    end;
    reset role;
    if v_out is null then
      select * into v_ord from public.order_requests where id = p_order;
      select * into v_ev from public.schedule_events where order_request_id = p_order;
      v_out := 'eventUpdated=' || (v_ans ->> 'eventUpdated')
        || ' order=' || (v_ord.needed_by = v_new)::text
        || ' event=' || (v_ev.starts_at = v_new)::text
        || ' reminded=' || (v_ev.reminded_24h_at is null)::text
        || ' details=' || (v_ev.details like '%the new date%')::text
        || ' by=' || (v_ev.updated_by = p_sub)::text;
    end if;
    raise exception using errcode = 'XX561', message = 'undo';
  exception when sqlstate 'XX561' then
    null;
  end;
  return v_out;
end $$;

-- The old body, rebuilt from the recorded one by taking the three additions out.
create function pg_temp.old_body() returns text language sql stable as $f$
  select replace(replace(replace(p.prosrc,
    E'  v_event_wh      uuid;\n', ''),
    E'e.details, e.warehouse_id\n    into v_event_id, v_event_status, v_event_details, v_event_wh\n',
    E'e.details\n    into v_event_id, v_event_status, v_event_details\n'),
    $r$  -- The event moves only when the caller may write the event's own warehouse
  -- (an event with no warehouse belongs to the whole organization). Otherwise
  -- the order's date still changes and the event is left as it is.
  if v_event_id is not null and v_event_status in ('scheduled', 'in_progress')
     and (v_event_wh is null or public.user_can_access_warehouse(v_uid, v_event_wh, 'write')) then
$r$, E'  if v_event_id is not null and v_event_status in (''scheduled'', ''in_progress'') then\n')
  from pg_proc p where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure
$f$;
-- A statement that puts a body back (old, or a mutant of the new one).
create function pg_temp.put_body(p_body text) returns text language sql as $f$
  select 'create or replace function public.revise_order_needed_by(p_id uuid, p_needed_by timestamptz, p_expected_needed_by timestamptz, p_reason text, p_event_details text) '
      || 'returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp set lock_timeout = ''5s'' as $b$' || p_body || '$b$'
$f$;
create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    execute pg_temp.mig('0561', p_tag);
    raise exception using errcode = 'XX561', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX561' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing)', 'g') m), v_msg);
end $$;

-- ═══ G ═════════════════════════════════════════════════════════════════════
select is(
  (select md5(p.prosrc) || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':' || p.proconfig::text || ':' || pg_get_userbyid(p.proowner)
     from pg_proc p where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure),
  '9bb5fd5a0ac5a4f72a23a3a72a84ce27:true:v:{"search_path=public, pg_temp",lock_timeout=5s}:postgres',
  'G1: the function is SECURITY DEFINER and VOLATILE, owned by postgres, search_path public, pg_temp and lock_timeout 5s, with the new body');
select is(
  md5(pg_temp.old_body()),
  'dd11c6a10d4ec6fe3543e86680130347',
  'G2: with its three additions taken out the body is the one 0390 made (md5 dd11c6a1...), so nothing else in it changed');
select is(
  (select string_agg(a.grantee::regrole::text, ',' order by a.grantee::regrole::text)
     from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure),
  'authenticated,postgres',
  'G3: execute is granted to authenticated and the owner only (not anon, service_role or PUBLIC)');

-- ═══ R ═════════════════════════════════════════════════════════════════════
select is(
  pg_temp.go(:sa, :oAA),
  'eventUpdated=true order=true event=true reminded=true details=true by=true',
  'R1: staff who work in warehouse A, with the approve permission, move the order and its event in warehouse A (start, reminder mark, description and updated_by)');
select is(
  pg_temp.go(:sa, :oAB),
  'eventUpdated=false order=true event=false reminded=false details=false by=false',
  'R2: the same staff change the order whose event is in warehouse B: the order moves, the event is left whole (start, reminder mark, description, updated_by)');
select is(
  pg_temp.go(:sa, :oAN),
  'eventUpdated=true order=true event=true reminded=true details=true by=true',
  'R3: an event with no warehouse belongs to the whole organization: the same staff move it');
select is(
  pg_temp.go(:sa, :oAC),
  'eventUpdated=false order=true event=false reminded=false details=false by=false',
  'R4: a completed event is left whole, in warehouse B or any other');
select is(
  pg_temp.go(:sab, :oAB) || ' / ' || pg_temp.go(:sab, :oAA),
  'eventUpdated=true order=true event=true reminded=true details=true by=true / eventUpdated=true order=true event=true reminded=true details=true by=true',
  'R5: staff who work in both warehouses move the event of either');
select is(
  pg_temp.go(:mgr, :oAB) || ' / ' || pg_temp.go(:adm, :oAB) || ' / ' || pg_temp.go(:own, :oAB),
  'eventUpdated=true order=true event=true reminded=true details=true by=true / eventUpdated=true order=true event=true reminded=true details=true by=true / eventUpdated=true order=true event=true reminded=true details=true by=true',
  'R6: a manager, an admin and the owner (every warehouse of the organization) move the event in warehouse B');
select is(
  pg_temp.go(:sb, :oBB) || ' / ' || pg_temp.go(:sb, :oAB),
  'eventUpdated=true order=true event=true reminded=true details=true by=true / 42501:warehouse_write',
  'R7: staff who work in warehouse B move the event of an order of warehouse B; an order of warehouse A is still refused at the gate before the event (42501, warehouse_write)');
select is(
  pg_temp.go(:va, :oAA) || ' / ' || pg_temp.go(:sa, :oBB),
  '42501:warehouse_write / 42501:warehouse_write',
  'R8: a viewer with the approve permission and staff of another warehouse are refused at the warehouse gate, as before');
select is(
  pg_temp.go(:sa, :oAH),
  'eventUpdated=false order=true event=false reminded=false details=false by=false',
  'R9: an event of another warehouse whose description a person rewrote is left whole as well');

-- ═══ K ═════════════════════════════════════════════════════════════════════
select is(
  pg_temp.go(:mgr, :oAH),
  'eventUpdated=true order=true event=true reminded=true details=false by=true',
  'K1: a manager moves the event whose description a person rewrote and keeps that description (only the date sentence is ever replaced)');
select is(
  (select count(*)::int from regexp_matches(
     (select p.prosrc from pg_proc p where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure),
     $re$'eventId', v_event_id, 'eventUpdated', (false|v_event_updated),\s+'eventStatus', v_event_status, 'status', v_status\)$re$, 'g')),
  2,
  'K2: the answer is still built from the same keys in both return statements (changed, previous, neededBy, eventId, eventUpdated, eventStatus, status)');
select is(
  (select count(*)::int from regexp_matches(
     (select p.prosrc from pg_proc p where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure),
     '\mupdate\s+public\.schedule_events\M', 'gi')),
  1,
  'K3: the function still writes the Schedule table in one place (the moving branch)');

-- ═══ M: mutants, each undone ═══════════════════════════════════════════════
select is(
  pg_temp.go(:sa, :oAB, pg_temp.put_body(pg_temp.old_body())),
  'eventUpdated=true order=true event=true reminded=true details=true by=true',
  'M1: with the old body the same staff move the event in warehouse B (the test sees the rule)');
select is(
  pg_temp.go(:sa, :oAN, pg_temp.put_body(replace((select p.prosrc from pg_proc p where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure),
    '(v_event_wh is null or public.user_can_access_warehouse', '(public.user_can_access_warehouse'))),
  'eventUpdated=false order=true event=false reminded=false details=false by=false',
  'M2: without the term for an event with no warehouse, staff would leave it whole (the test sees that term)');
select is(
  pg_temp.go(:sa, :oAB, pg_temp.put_body(replace((select p.prosrc from pg_proc p where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure),
    'user_can_access_warehouse(v_uid, v_event_wh, ''write'')', 'user_can_access_warehouse(v_uid, v_event_wh, ''read'')'))),
  'eventUpdated=false order=true event=false reminded=false details=false by=false',
  'M3: asking for read instead of write access still leaves the event of warehouse B whole for staff of warehouse A (the read rule and the write rule agree for staff)');

-- ═══ P: the recorded steps replayed ════════════════════════════════════════
select is(
  (select count(*)::text from supabase_migrations.schema_migrations m, unnest(m.statements) st
    where m.version = '0561' and position('$pre561$' in st) > 0) || '/'
  || (select count(*)::text from supabase_migrations.schema_migrations m, unnest(m.statements) st
    where m.version = '0561' and position('$post561$' in st) > 0),
  '1/1',
  'P1: the file records one preflight block and one post-check block');
select is(
  pg_temp.try_block('$pre561$', pg_temp.put_body(pg_temp.old_body())),
  'ok',
  'P2: the preflight accepts the old body (the state this file was written against)');
select is(
  pg_temp.try_block('$pre561$', null),
  '55000:s10b_preflight:public.revise_order_needed_by(uuid,timestamptz,timestamptz,text,text) drifted',
  'P3: the preflight stops a second run (the new body is not the old one), applying nothing');
select is(
  pg_temp.try_block('$pre561$', pg_temp.put_body(pg_temp.old_body()) || ';alter function public.module_enabled(uuid, text) security invoker'),
  '55000:s10b_preflight:public.module_enabled(uuid,text) drifted',
  'P4: a helper the function calls that is no longer definer stops the preflight');
select is(
  pg_temp.try_block('$pre561$', pg_temp.put_body(pg_temp.old_body()) || ';revoke execute on function public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text) from authenticated'),
  '55000:s10b_preflight:revise_order_needed_by preflight failed: privileges are postgres;',
  'P5: a function that authenticated may no longer execute stops the preflight');
select is(
  pg_temp.try_block('$post561$', pg_temp.put_body(pg_temp.old_body())),
  '55000:s10b_postcheck:revise_order_needed_by post-check failed: body is dd11c6a10d4ec6fe3543e86680130347;',
  'P6: the post-check stops a body that is not the new one');

select * from finish();
rollback;
