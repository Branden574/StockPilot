-- supabase/tests/0383_revise_order_needed_by.test.sql
-- Re-pinned by 0521: the md5(prosrc) pin of reopen_picking 83afabed->a5db242d moved.
-- That body gained one block, after the update that rewinds the order, that leaves the order with no
-- picker when the picker is no longer a member of its organization (0521's test P3 proves it is the only change).
-- Re-pinned by 0499 (S88): the md5(prosrc) pins of approve_order_request 0fb614dd->96e1b3ba, approve_partial 897c5329->155e9e79, cancel_order_request dfbd31ed->bf4aefee, close_partial 44852737->f0097da4, complete_picking 9d9eb27f->5fa9ac1d, confirm_physical_signature c0d1c11d->2954db8b, partial_pick_line b52a9877->9e5f2eb1, reopen_picking b62fbb68->83afabed, resume_fulfillment ce593a92->2358dd33 moved.
-- Each of those bodies gained one block, before its row lock, that looks the order
-- up in the caller's organizations first (0499's test R1 proves it is the only change).
-- pgTAP proof for migration 0383 (F2-4: revise_order_needed_by).
--
-- G. Grants and gates: SECURITY DEFINER, VOLATILE, search_path and
--    lock_timeout pinned, EXECUTE to authenticated only (not anon,
--    service_role or PUBLIC), gated in its own body, refusing only with
--    42501, P0001, P0002 or 22023, never 40001/40P01, and writing only the
--    order's needed-by and its event. Signed out: 42501. A non-member,
--    another org's manager, a random or null id and a disabled member: the
--    SAME P0002. Orders module off: P0001 module_disabled. A viewer and staff
--    without orders:approve: 42501 (hint orders_approve). An orders:approve
--    override without write access to the order's warehouse (staff assigned
--    to another warehouse; a viewer): 42501 (hint warehouse_write). Staff WITH
--    an orders:approve override in the order's warehouse SUCCEED (pattern #4:
--    schedule_events_update alone would refuse them the event), as do a
--    manager, a manager whose orders:approve was revoked, a manager whose
--    only assignment row is another warehouse (the database, like the app,
--    gives managers every warehouse: there is no warehouse-scoped manager),
--    an admin and the owner. No refusal writes anything.
-- S. Status: pending_confirmation, completed, denied and cancelled give P0001
--    order_closed with the status as its detail, and write nothing; every
--    open status is answered.
-- A. Arguments: a needed-by now or in the past (22023 needed_by_in_past), a
--    null one (22023 needed_by_required), infinity or later than five years
--    from now (22023 needed_by_out_of_range; just inside five years is
--    accepted), a reason empty, blank or over 500
--    characters (22023 reason_required; 500 is accepted); the stale version
--    (P0001 needed_by_changed, detail = the current value as ISO 8601, '' for
--    none), in both directions (expected null when set, expected a value
--    when none).
-- E. The event: starts_at, details and ends_at (shifted, keeping the
--    duration) move, BOTH reminder stamps are cleared (mutation: keep
--    reminded_24h_at), updated_by is the caller, its status stays; an
--    in-progress event moves too; a completed or cancelled event is untouched;
--    an order without an event changes only the order (no event is created
--    here); an equal value writes nothing (no new row version of the order or
--    the event); the answer is exactly {changed, previous, neededBy, eventId,
--    eventUpdated, eventStatus, status}; the order's status never changes and
--    no notification row is written. THE DESCRIPTION: only core's own
--    sentence is taken ("Auto-created from order SO-…. Needed by …."; control
--    characters stripped first), and only that sentence in the event's
--    description is replaced: a line someone added on the Schedule page is
--    kept (mutation: overwrite the whole description), the sentence is
--    swapped where it sits (the old numeric format included), a description
--    rewritten by hand with no such sentence is kept whole, an empty one gets
--    the sentence, and a description that is not core's sentence (any other
--    text) is ignored; a null one keeps the event's.
-- Z. The frozen objects: md5, SECURITY DEFINER, search_path and owner of the
--    functions F2-4 promises not to touch, fingerprints of ledger.*, the 0380
--    report functions, the 0381 photo functions and policies, the 0382 book
--    functions, the
--    order_requests and schedule_events policies, and the column grants the
--    Schedule page's re-arm (ScheduleService.update) relies on.
--
-- Roles: fixtures as the test superuser (RLS bypassed, the API-role guards
-- exempt); the function runs as `authenticated` with request.jwt.claim.sub.
-- begin/rollback: nothing leaks. Namespace 03830000. The two-session race
-- (exactly one of two revisions with the same expected value wins) is
-- scripts/db-concurrency/0383_needed_by_race.sh.

begin;
-- Re-pinned by stack/0639: the pins follow the wrapped text of the rules (a sub-select around auth.uid() and current_setting()).

select plan(46);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.item_images',
  'public.order_requests',
  'public.schedule_events'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA    '\'03830000-0000-0000-0000-00000000000a\''
\set orgB    '\'03830000-0000-0000-0000-00000000000b\''
\set own     '\'03830000-0000-0000-0000-0000000000a0\''
\set mgr     '\'03830000-0000-0000-0000-0000000000a1\''
\set mgrNo   '\'03830000-0000-0000-0000-0000000000a2\''
\set stf     '\'03830000-0000-0000-0000-0000000000a3\''
\set stfAp   '\'03830000-0000-0000-0000-0000000000a4\''
\set stfApX  '\'03830000-0000-0000-0000-0000000000a5\''
\set vwr     '\'03830000-0000-0000-0000-0000000000a6\''
\set vwrAp   '\'03830000-0000-0000-0000-0000000000a7\''
\set dis     '\'03830000-0000-0000-0000-0000000000a8\''
\set adm     '\'03830000-0000-0000-0000-0000000000a9\''
\set mgrX    '\'03830000-0000-0000-0000-0000000000aa\''
\set mgrB    '\'03830000-0000-0000-0000-0000000000b1\''
\set nobody  '\'03830000-0000-0000-0000-0000000000c1\''
\set whA     '\'03830000-0000-0000-0000-0000000000d1\''
\set whA2    '\'03830000-0000-0000-0000-0000000000d2\''
\set whB     '\'03830000-0000-0000-0000-0000000000d3\''
\set ordAppr '\'03830000-0000-0000-0000-000000000101\''
\set ordPend '\'03830000-0000-0000-0000-000000000102\''
\set ordPip  '\'03830000-0000-0000-0000-000000000103\''
\set ordDone '\'03830000-0000-0000-0000-000000000104\''
\set ordCanc '\'03830000-0000-0000-0000-000000000105\''
\set ordNoEv '\'03830000-0000-0000-0000-000000000106\''
\set ordNull '\'03830000-0000-0000-0000-000000000107\''
\set ordGate '\'03830000-0000-0000-0000-000000000108\''
\set ordEq   '\'03830000-0000-0000-0000-000000000109\''
\set ordArg  '\'03830000-0000-0000-0000-00000000010a\''
\set ordTxt  '\'03830000-0000-0000-0000-00000000010b\''
\set ordB    '\'03830000-0000-0000-0000-000000000141\''
\set evAppr  '\'03830000-0000-0000-0000-000000000201\''
\set evPip   '\'03830000-0000-0000-0000-000000000203\''
\set evDone  '\'03830000-0000-0000-0000-000000000204\''
\set evCanc  '\'03830000-0000-0000-0000-000000000205\''
\set evGate  '\'03830000-0000-0000-0000-000000000208\''
\set evEq    '\'03830000-0000-0000-0000-000000000209\''
\set evTxt   '\'03830000-0000-0000-0000-00000000020b\''
\set sent    '\'Auto-created from order SO-000383. Needed by Oct 9, 2026, 2:00 PM.\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own,    '0383-own@test.local',    '{}'::jsonb),
  (:adm,    '0383-adm@test.local',    '{}'::jsonb),
  (:mgr,    '0383-mgr@test.local',    '{}'::jsonb),
  (:mgrNo,  '0383-mgrno@test.local',  '{}'::jsonb),
  (:mgrX,   '0383-mgrx@test.local',   '{}'::jsonb),
  (:stf,    '0383-stf@test.local',    '{}'::jsonb),
  (:stfAp,  '0383-stfap@test.local',  '{}'::jsonb),
  (:stfApX, '0383-stfapx@test.local', '{}'::jsonb),
  (:vwr,    '0383-vwr@test.local',    '{}'::jsonb),
  (:vwrAp,  '0383-vwrap@test.local',  '{}'::jsonb),
  (:dis,    '0383-dis@test.local',    '{}'::jsonb),
  (:mgrB,   '0383-mgrb@test.local',   '{}'::jsonb),
  (:nobody, '0383-nobody@test.local', '{}'::jsonb)
  on conflict (id) do nothing;
-- An org insert enables the default modules (orders among them).
insert into public.organizations (id, name, slug) values
  (:orgA, '0383 Needed-by A', '0383-needed-by-a'),
  (:orgB, '0383 Needed-by B', '0383-needed-by-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own,    'owner',   now()),
  (:orgA, :adm,    'admin',   now()),
  (:orgA, :mgr,    'manager', now()),
  (:orgA, :mgrNo,  'manager', now()),
  (:orgA, :mgrX,   'manager', now()),
  (:orgA, :stf,    'staff',   now()),
  (:orgA, :stfAp,  'staff',   now()),
  (:orgA, :stfApX, 'staff',   now()),
  (:orgA, :vwr,    'viewer',  now()),
  (:orgA, :vwrAp,  'viewer',  now()),
  (:orgA, :dis,    'staff',   now()),
  (:orgB, :mgrB,   'manager', now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA,  :orgA, '0383 Main',  'WH-0383A',  'active'),
  (:whA2, :orgA, '0383 Annex', 'WH-0383A2', 'active'),
  (:whB,  :orgB, '0383 Other', 'WH-0383B',  'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stf,    :whA,  true),
  (:orgA, :stfAp,  :whA,  true),
  (:orgA, :stfApX, :whA2, true),
  (:orgA, :vwr,    :whA,  true),
  (:orgA, :vwrAp,  :whA,  true),
  (:orgA, :dis,    :whA,  true),
  -- A manager whose only assignment row is the annex (G13).
  (:orgA, :mgrX,   :whA2, true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :stfAp,  'orders:approve', true),
  (:orgA, :stfApX, 'orders:approve', true),
  (:orgA, :vwrAp,  'orders:approve', true),
  (:orgA, :dis,    'orders:approve', true),
  -- A manager whose orders:approve was revoked: before 0390 the has_org_role
  -- term let them change the date; since 0390 they are refused (G12).
  (:orgA, :mgrNo,  'orders:approve', false);

-- Orders. Every open one has a needed-by 3 days out, except ordNull (none).
insert into public.order_requests
  (id, organization_id, warehouse_id, status, source, requester_user_id, fulfillment_type, needed_by) values
  (:ordAppr, :orgA, :whA, 'approved',            'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordPend, :orgA, :whA, 'pending_approval',    'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordPip,  :orgA, :whA, 'picking_in_progress', 'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordDone, :orgA, :whA, 'approved',            'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordCanc, :orgA, :whA, 'backordered',         'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordNoEv, :orgA, :whA, 'approved',            'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordNull, :orgA, :whA, 'pending_approval',    'internal', :stf,  'pickup',   null),
  (:ordGate, :orgA, :whA, 'approved',            'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordEq,   :orgA, :whA, 'staged_for_pickup',   'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordArg,  :orgA, :whA, 'approved',            'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordTxt,  :orgA, :whA, 'approved',            'internal', :stf,  'pickup',   date_trunc('minute', now()) + interval '3 days'),
  (:ordB,    :orgB, :whB, 'approved',            'internal', :mgrB, 'pickup',   date_trunc('minute', now()) + interval '3 days');
-- One order per closed status (S1) and per remaining open status (S4).
create temp table st_order (status text primary key, id uuid not null, closed boolean not null);
insert into st_order (status, id, closed) values
  ('pending_confirmation',   '03830000-0000-0000-0000-000000000111', true),
  ('completed',              '03830000-0000-0000-0000-000000000112', true),
  ('denied',                 '03830000-0000-0000-0000-000000000113', true),
  ('cancelled',              '03830000-0000-0000-0000-000000000114', true),
  ('pick_slip_generated',    '03830000-0000-0000-0000-000000000121', false),
  ('picking_complete',       '03830000-0000-0000-0000-000000000122', false),
  ('packing_slip_generated', '03830000-0000-0000-0000-000000000123', false),
  ('staged_for_delivery',    '03830000-0000-0000-0000-000000000124', false),
  ('in_transit',             '03830000-0000-0000-0000-000000000125', false);
insert into public.order_requests
  (id, organization_id, warehouse_id, status, source, requester_user_id, fulfillment_type, needed_by)
select s.id, :orgA, :whA, s.status, 'internal', :stf, 'pickup', date_trunc('minute', now()) + interval '3 days'
  from st_order s;

-- Events: ordAppr's is scheduled, was reminded a day ahead AND an hour ahead
-- (both stamps set), lasts an hour, and carries the old description.
insert into public.schedule_events
  (id, organization_id, title, starts_at, ends_at, warehouse_id, details, status, order_request_id,
   created_by, updated_by, reminded_24h_at, reminded_1h_at) values
  (:evAppr, :orgA, 'SO appr pickup', date_trunc('minute', now()) + interval '3 days',
   date_trunc('minute', now()) + interval '3 days 1 hour', :whA,
   'Auto-created from order SO-APPR. Needed by the old date.', 'scheduled', :ordAppr, :mgr, :mgr,
   now() - interval '2 hours', now() - interval '1 hour'),
  (:evPip,  :orgA, 'SO pip pickup',  date_trunc('minute', now()) + interval '3 days', null, :whA,
   'old pip', 'in_progress', :ordPip, :mgr, :mgr, now() - interval '2 hours', null),
  (:evDone, :orgA, 'SO done pickup', date_trunc('minute', now()) + interval '3 days', null, :whA,
   'old done', 'completed', :ordDone, :mgr, :mgr, now() - interval '2 hours', null),
  (:evCanc, :orgA, 'SO canc pickup', date_trunc('minute', now()) + interval '3 days', null, :whA,
   'old canc', 'cancelled', :ordCanc, :mgr, :mgr, now() - interval '2 hours', null),
  (:evGate, :orgA, 'SO gate pickup', date_trunc('minute', now()) + interval '3 days', null, :whA,
   'old gate', 'scheduled', :ordGate, :mgr, :mgr, now() - interval '2 hours', null),
  (:evEq,   :orgA, 'SO eq pickup',   date_trunc('minute', now()) + interval '3 days', null, :whA,
   'old eq', 'scheduled', :ordEq, :mgr, :mgr, now() - interval '2 hours', now() - interval '1 hour'),
  (:evTxt,  :orgA, 'SO txt pickup',  date_trunc('minute', now()) + interval '3 days', null, :whA,
   'Auto-created from order SO-000383. Needed by Oct 3, 2026, 2:00 PM.', 'scheduled', :ordTxt, :mgr, :mgr, null, null);

-- The disabled member, disabled the way the service does it.
set local role to 'service_role';
update public.user_profiles set disabled_at = now(), disabled_reason = 'policy_violation' where id = :dis;
reset role;

create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_state text; v_hint text; v_msg text;
begin
  execute p_sql;
  return 'no error';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
  return v_state || ':' || coalesce(v_hint, '') || ':' || v_msg;
end $$;
create function pg_temp.err_detail(p_sql text) returns text language plpgsql as $$
declare v_detail text;
begin
  execute p_sql;
  return 'no error';
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  return v_detail;
end $$;
-- A revision call as SQL text: the order, the new value, the expected value
-- (each an SQL expression), the reason and the description.
create function pg_temp.rev(p_order uuid, p_new text, p_expected text, p_reason text default 'Moved by the school',
                            p_details text default 'Auto-created from order SO-000383. Needed by the new date.')
returns text language sql as $$
  select format('select public.revise_order_needed_by(%L, %s, %s, %L, %L)',
                p_order, p_new, p_expected, p_reason, p_details)
$$;
-- The needed-by the fixture orders have now, as an SQL expression. Read as
-- the test superuser (SECURITY DEFINER) whoever calls it, so a caller the
-- order is hidden from still sends a well-formed call.
create function pg_temp.cur(p_order uuid) returns text language sql security definer as $$
  select coalesce(quote_literal(o.needed_by::text) || '::timestamptz', 'null::timestamptz')
    from public.order_requests o where o.id = p_order
$$;
-- Every fixture order's needed-by, status and row version, and every
-- fixture event's writable fields and row version, as a fingerprint.
create function pg_temp.state() returns text language sql as $$
  select coalesce((select string_agg(o.id::text || '/' || coalesce(o.needed_by::text, '-') || '/' || o.status || '/' || o.ctid::text,
                                     ',' order by o.id)
                     from public.order_requests o where o.organization_id in ('03830000-0000-0000-0000-00000000000a', '03830000-0000-0000-0000-00000000000b')), '')
      || ' | ' ||
         coalesce((select string_agg(e.id::text || '/' || e.starts_at::text || '/' || coalesce(e.ends_at::text, '-') || '/'
                                     || coalesce(e.details, '-') || '/' || e.status || '/'
                                     || coalesce(e.reminded_24h_at::text, '-') || '/' || coalesce(e.reminded_1h_at::text, '-')
                                     || '/' || e.ctid::text, ',' order by e.id)
                     from public.schedule_events e where e.organization_id in ('03830000-0000-0000-0000-00000000000a', '03830000-0000-0000-0000-00000000000b')), '')
$$;
create function pg_temp.notes() returns int language sql as $$
  select count(*)::int from public.notifications
   where organization_id in ('03830000-0000-0000-0000-00000000000a', '03830000-0000-0000-0000-00000000000b')
$$;

create temp table fx (who text not null, r text);
create temp table ans (who text primary key, r jsonb);
grant all on fx, ans to authenticated;
grant select on st_order to authenticated;

-- Guard the fixtures: a silently missing row would let an assertion pass for
-- the wrong reason.
do $$ begin
  if (select count(*) from public.schedule_events where organization_id = '03830000-0000-0000-0000-00000000000a') <> 7 then
    raise exception 'fixture: events';
  end if;
  if (select count(*) from st_order s join public.order_requests o on o.id = s.id and o.status = s.status) <> 9 then
    raise exception 'fixture: status orders';
  end if;
end $$;

select pg_temp.notes() as "notes0" \gset

-- ═══ G. Structure, grants and gates ═══════════════════════════════════════
select ok(
  (select p.prosecdef and p.provolatile = 'v'
          and p.proconfig @> array['search_path=public, pg_temp', 'lock_timeout=5s']
     from pg_proc p where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure)
  and has_function_privilege('authenticated', 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)', 'EXECUTE')
  and not exists (select 1 from pg_proc p, unnest(p.proacl) a
                   where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure
                     and a::text like '=%'),
  'G1: revise_order_needed_by is SECURITY DEFINER, VOLATILE, search_path public, pg_temp and lock_timeout 5s pinned; EXECUTE to authenticated only (not anon, service_role or PUBLIC)');
select ok(
  (select p.prosrc ~ 'auth\.uid\(\)' and p.prosrc ~ 'is_org_member\(v_org\)'
          and p.prosrc ~ $re$module_enabled\(v_org, 'orders'\)$re$
          -- Changed on purpose by 0390 (was: the body names has_org_role(v_org,
          -- 'manager'), the 0348 manager-or-approve gate): the role term is
          -- gone and orders:approve alone decides (0390 R6/R10, C9/C10).
          and p.prosrc !~ $re$has_org_role\(v_org, 'manager'\)$re$
          and p.prosrc ~ $re$has_permission\(v_org, 'orders:approve'\)$re$
          and p.prosrc ~ $re$user_can_access_inventory\(v_uid, v_wh, null, 'write'\)$re$
          and p.prosrc ~ 'where o\.id = p_id\s+for update;'
          and p.prosrc !~ '40001|40P01'
     from pg_proc p where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure),
  'G2: its gates are in its own body (signed in, member, the orders module, the approve gate (orders:approve alone since 0390), warehouse write), it locks the order FOR UPDATE, and it never raises 40001/40P01');
select is(
  (select array_agg(distinct m[1] order by m[1])
     from pg_proc p, regexp_matches(p.prosrc, $re$errcode\s*=\s*'([^']+)'$re$, 'g') m
    where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure),
  array['22023', '42501', 'P0001', 'P0002'],
  'G3: it refuses only with 22023, 42501, P0001 or P0002');
select ok(
  (select (select count(*) from regexp_matches(p.prosrc, '\mupdate\s+public\.order_requests\s+set\s+needed_by\s*=\s*p_needed_by\s+where\s+id\s*=\s*p_id;', 'gi')) = 1
          and (select count(*) from regexp_matches(p.prosrc, '\mupdate\s+public\.schedule_events\M', 'gi')) = 1
          -- Two UPDATEs in all, counted with the security invariant suite's own
          -- UPDATE form (the UPDATE arm of _sec_inv_writer_re in
          -- security_invariants.test.sql): ONLY, unqualified or quoted, a table
          -- in any schema. A guard test keeps this copy equal. The line after
          -- it is the count this pin held before: two UPDATEs that name
          -- public, whatever follows the table (the suite's form reads an
          -- UPDATE as far as its SET).
          and (select count(*) from regexp_matches(p.prosrc, $w$\mupdate\s+(only\s*\(?\s*)?(("([^"]|"")+"|[a-z_][a-z0-9_$]*)\s*\.\s*)*("([^"]|"")+"|[a-z_][a-z0-9_$]*)(\s*\))?(\s*\*)?(\s+(as\s+)?("([^"]|"")+"|[a-z_][a-z0-9_$]*))?\s+set\M$w$, 'gi')) = 2
          and (select count(*) from regexp_matches(p.prosrc, '\mupdate\s+public\.', 'gi')) = 2
          and p.prosrc !~* '\m(insert\s+into|delete\s+from|truncate|merge\s+into)\M'
          and p.prosrc !~* '\mstatus\s*='
          and p.prosrc !~* 'notifications|audit_logs|outbox'
     from pg_proc p where p.oid = 'public.revise_order_needed_by(uuid, timestamptz, timestamptz, text, text)'::regprocedure),
  'G4: it writes the order''s needed-by and its event and nothing else: no INSERT (it never creates an event), no DELETE, no status, no notification, audit or outbox row');

select pg_temp.state() as "state0" \gset

set local "request.jwt.claim.role" to 'authenticated';
set local "request.jwt.claim.sub" to '';
set local role to 'authenticated';
select is(
  pg_temp.err(pg_temp.rev(:ordAppr, $$now() + interval '5 days'$$, pg_temp.cur(:ordAppr))),
  '42501::unauthenticated',
  'G5: no signed-in caller: 42501 unauthenticated');
reset role;

set local role to 'authenticated';
set local "request.jwt.claim.sub" to :nobody;
insert into fx select 'nobody', pg_temp.err(pg_temp.rev(:ordAppr, $$now() + interval '5 days'$$, pg_temp.cur(:ordAppr)));
set local "request.jwt.claim.sub" to :mgrB;
insert into fx select 'mgrB', pg_temp.err(pg_temp.rev(:ordAppr, $$now() + interval '5 days'$$, pg_temp.cur(:ordAppr)));
set local "request.jwt.claim.sub" to :mgr;
insert into fx select 'random', pg_temp.err(pg_temp.rev(gen_random_uuid(), $$now() + interval '5 days'$$, 'null'));
insert into fx select 'null', pg_temp.err($$select public.revise_order_needed_by(null, now() + interval '5 days', null, 'r', null)$$);
set local "request.jwt.claim.sub" to :dis;
insert into fx select 'disabled', pg_temp.err(pg_temp.rev(:ordAppr, $$now() + interval '5 days'$$, pg_temp.cur(:ordAppr)));
reset role;
select is(
  (select array_agg(distinct r) from fx where who in ('nobody', 'mgrB', 'random', 'null', 'disabled')),
  array['P0002::order_request_not_found'],
  'G6: a non-member, another org''s manager, a random id, a null id and a disabled member (with an orders:approve override) all get the SAME P0002 order_request_not_found');
delete from fx;

update public.organization_modules set enabled = false where organization_id = :orgA and module_id = 'orders';
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
select is(
  pg_temp.err(pg_temp.rev(:ordAppr, $$now() + interval '5 days'$$, pg_temp.cur(:ordAppr))),
  'P0001:module_disabled:module_disabled',
  'G7: the orders module off: P0001 module_disabled');
reset role;
update public.organization_modules set enabled = true where organization_id = :orgA and module_id = 'orders';

set local role to 'authenticated';
set local "request.jwt.claim.sub" to :vwr;
insert into fx select 'vwr', pg_temp.err(pg_temp.rev(:ordAppr, $$now() + interval '5 days'$$, pg_temp.cur(:ordAppr)));
set local "request.jwt.claim.sub" to :stf;
insert into fx select 'stf (the requester)', pg_temp.err(pg_temp.rev(:ordAppr, $$now() + interval '5 days'$$, pg_temp.cur(:ordAppr)));
set local "request.jwt.claim.sub" to :stfApX;
insert into fx select 'stfApX', pg_temp.err(pg_temp.rev(:ordAppr, $$now() + interval '5 days'$$, pg_temp.cur(:ordAppr)));
set local "request.jwt.claim.sub" to :vwrAp;
insert into fx select 'vwrAp', pg_temp.err(pg_temp.rev(:ordAppr, $$now() + interval '5 days'$$, pg_temp.cur(:ordAppr)));
reset role;
select is(
  (select string_agg(who || '=' || r, ', ' order by who) from fx where who in ('vwr', 'stf (the requester)')),
  'stf (the requester)=42501:orders_approve:forbidden, vwr=42501:orders_approve:forbidden',
  'G8: a viewer and the order''s own requester (staff without orders:approve) get 42501 forbidden (hint orders_approve)');
select is(
  (select string_agg(who || '=' || r, ', ' order by who) from fx where who in ('stfApX', 'vwrAp')),
  'stfApX=42501:warehouse_write:forbidden, vwrAp=42501:warehouse_write:forbidden',
  'G9: an orders:approve override without write access to the order''s warehouse (staff assigned to another warehouse; a viewer, who never writes) gets 42501 forbidden (hint warehouse_write)');
delete from fx;
select is(pg_temp.state(), :'state0',
  'G10: no refusal wrote anything (every order''s needed-by and row version, every event unchanged)');

-- Success: staff with an orders:approve override in the order's warehouse.
-- schedule_events_update (creator or manager) would refuse them the event;
-- the function moves it (pattern #4).
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :stfAp;
insert into ans select 'stfAp', public.revise_order_needed_by(
  :ordGate, date_trunc('minute', now()) + interval '4 days',
  (select needed_by from public.order_requests where id = :ordGate), 'Gate proof', 'gate details');
reset role;
select is(
  (select jsonb_build_object('changed', r->'changed', 'eventUpdated', r->'eventUpdated',
                             'starts', (select e.starts_at = date_trunc('minute', now()) + interval '4 days' and e.updated_by = :stfAp
                                          from public.schedule_events e where e.id = :evGate))
     from ans where who = 'stfAp'),
  jsonb_build_object('changed', true, 'eventUpdated', true, 'starts', true),
  'G11: staff WITH an orders:approve override in the order''s warehouse change the date and the event moves (updated_by = them)');

set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into fx select 'mgr', pg_temp.err(pg_temp.rev(:ordGate, $$date_trunc('minute', now()) + interval '5 days'$$, pg_temp.cur(:ordGate)));
set local "request.jwt.claim.sub" to :mgrNo;
insert into fx select 'mgrNo', pg_temp.err(pg_temp.rev(:ordGate, $$date_trunc('minute', now()) + interval '6 days'$$, pg_temp.cur(:ordGate)));
set local "request.jwt.claim.sub" to :mgrX;
insert into fx select 'mgrX', pg_temp.err(pg_temp.rev(:ordGate, $$date_trunc('minute', now()) + interval '7 days'$$, pg_temp.cur(:ordGate)));
set local "request.jwt.claim.sub" to :adm;
insert into fx select 'adm', pg_temp.err(pg_temp.rev(:ordGate, $$date_trunc('minute', now()) + interval '8 days'$$, pg_temp.cur(:ordGate)));
set local "request.jwt.claim.sub" to :own;
insert into fx select 'own', pg_temp.err(pg_temp.rev(:ordGate, $$date_trunc('minute', now()) + interval '9 days'$$, pg_temp.cur(:ordGate)));
reset role;
select is(
  (select string_agg(who || '=' || r, ', ' order by who) from fx),
  -- Changed on purpose by 0390 (was mgrNo=no error): the revoked manager is
  -- refused now that has_permission alone decides.
  'adm=no error, mgr=no error, mgrNo=42501:orders_approve:forbidden, mgrX=no error, own=no error',
  'G12: a manager, a manager whose only assignment row is another warehouse (managers write every warehouse), an admin and the owner are answered; a manager whose orders:approve was revoked is refused (42501, hint orders_approve: 0390 removed the 0348 has_org_role term)');
select is(
  (select needed_by from public.order_requests where id = :ordGate),
  date_trunc('minute', now()) + interval '9 days',
  'G13: and each of them that was answered moved the date in turn (the last one stands)');
delete from fx;

-- ═══ S. Status ═══════════════════════════════════════════════════════════
select pg_temp.state() as "state1" \gset
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into fx select s.status, pg_temp.err(pg_temp.rev(s.id, $$now() + interval '5 days'$$, pg_temp.cur(s.id)))
  from st_order s where s.closed;
insert into fx select 'detail:' || s.status, pg_temp.err_detail(pg_temp.rev(s.id, $$now() + interval '5 days'$$, pg_temp.cur(s.id)))
  from st_order s where s.closed;
reset role;
select is(
  (select string_agg(who, ', ' order by who) from fx
    where who not like 'detail:%' and r = 'P0001:order_closed:order_closed'),
  'cancelled, completed, denied, pending_confirmation',
  'S1: a closed order (completed, denied, cancelled, and a public request not yet confirmed) gives P0001 order_closed');
select is(
  (select count(*)::int from fx f join st_order s on f.who = 'detail:' || s.status where f.r = s.status),
  4,
  'S2: its detail names the status');
select is(pg_temp.state(), :'state1',
  'S3: and nothing was written');
delete from fx;

set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into fx select s.status, pg_temp.err(pg_temp.rev(s.id, $$now() + interval '5 days'$$, pg_temp.cur(s.id)))
  from st_order s where not s.closed;
reset role;
select is(
  (select string_agg(who || '=' || r, ', ' order by who) from fx),
  'in_transit=no error, packing_slip_generated=no error, pick_slip_generated=no error, picking_complete=no error, staged_for_delivery=no error',
  'S4: every open status is answered (pending, approved, picking, staged, backordered: E1-E5; the rest here)');
delete from fx;

-- ═══ A. Arguments ═══════════════════════════════════════════════════════
select pg_temp.state() as "state2" \gset
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into fx select 'past', pg_temp.err(pg_temp.rev(:ordArg, $$now() - interval '1 minute'$$, pg_temp.cur(:ordArg)));
insert into fx select 'now', pg_temp.err(pg_temp.rev(:ordArg, 'now()', pg_temp.cur(:ordArg)));
insert into fx select 'null', pg_temp.err(pg_temp.rev(:ordArg, 'null', pg_temp.cur(:ordArg)));
insert into fx select 'empty reason', pg_temp.err(pg_temp.rev(:ordArg, $$now() + interval '5 days'$$, pg_temp.cur(:ordArg), ''));
insert into fx select 'blank reason', pg_temp.err(pg_temp.rev(:ordArg, $$now() + interval '5 days'$$, pg_temp.cur(:ordArg), E'  \t\n '));
insert into fx select 'null reason', pg_temp.err(format('select public.revise_order_needed_by(%L, now() + interval ''5 days'', %s, null, null)', :ordArg, pg_temp.cur(:ordArg)));
insert into fx select 'long reason', pg_temp.err(pg_temp.rev(:ordArg, $$now() + interval '5 days'$$, pg_temp.cur(:ordArg), repeat('x', 501)));
reset role;
select is(
  (select string_agg(who || '=' || r, ', ' order by who) from fx),
  'blank reason=22023:reason_required:reason_required, empty reason=22023:reason_required:reason_required, '
  'long reason=22023:reason_required:reason_required, now=22023:needed_by_in_past:needed_by_in_past, '
  'null=22023:needed_by_required:needed_by_required, null reason=22023:reason_required:reason_required, '
  'past=22023:needed_by_in_past:needed_by_in_past',
  'A1: a needed-by now or in the past (needed_by_in_past), a null one (needed_by_required: clearing is not supported), and a reason empty, blank, null or over 500 characters (reason_required) are refused with 22023');
select is(pg_temp.state(), :'state2',
  'A2: and nothing was written');
delete from fx;

-- The stale version, both directions.
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into fx select 'expected null, value set',
  pg_temp.err(pg_temp.rev(:ordArg, $$now() + interval '5 days'$$, 'null'));
insert into fx select 'detail expected null',
  pg_temp.err_detail(pg_temp.rev(:ordArg, $$now() + interval '5 days'$$, 'null'));
insert into fx select 'expected old, value set',
  pg_temp.err(pg_temp.rev(:ordArg, $$now() + interval '5 days'$$, $$now() + interval '1 day'$$));
insert into fx select 'expected a value, none set',
  pg_temp.err(pg_temp.rev(:ordNull, $$now() + interval '5 days'$$, $$now() + interval '3 days'$$));
insert into fx select 'detail none set',
  pg_temp.err_detail(pg_temp.rev(:ordNull, $$now() + interval '5 days'$$, $$now() + interval '3 days'$$));
reset role;
select is(
  (select string_agg(who || '=' || r, ', ' order by who) from fx where who not like 'detail%'),
  'expected a value, none set=P0001:needed_by_changed:needed_by_changed, '
  'expected null, value set=P0001:needed_by_changed:needed_by_changed, '
  'expected old, value set=P0001:needed_by_changed:needed_by_changed',
  'A3: a revision made against a value that is no longer the order''s is refused: P0001 needed_by_changed (expected none when one is set, an old value, a value when none is set)');
select is(
  (select jsonb_build_object(
     'set', (select (r::timestamptz = (select needed_by from public.order_requests where id = :ordArg))::text || ',' || (r ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}')::text from fx where who = 'detail expected null'),
     'none', (select r from fx where who = 'detail none set'))),
  jsonb_build_object('set', 'true,true', 'none', ''),
  'A4: its detail is the current value, ISO 8601 (so a screen can load it and say so), or empty when the order has none');
select is(pg_temp.state(), :'state2',
  'A5: and nothing was written');
delete from fx;

-- A 500-character reason is accepted (the bound is inclusive).
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into fx select '500', pg_temp.err(pg_temp.rev(:ordArg, $$now() + interval '5 days'$$, pg_temp.cur(:ordArg), '  ' || repeat('y', 500) || '  '));
reset role;
select is((select r from fx where who = '500'), 'no error',
  'A6: a reason of exactly 500 characters after trimming is accepted');
delete from fx;

-- A needed-by no screen can show: infinity, or years away. JavaScript's Date
-- cannot hold year 290000, and the reminder cron's date arithmetic would
-- carry either onto the event.
select pg_temp.state() as "state4" \gset
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into fx select 'infinity', pg_temp.err(pg_temp.rev(:ordArg, $$'infinity'::timestamptz$$, pg_temp.cur(:ordArg)));
insert into fx select 'year 290000', pg_temp.err(pg_temp.rev(:ordArg, $$'290000-01-01 00:00+00'::timestamptz$$, pg_temp.cur(:ordArg)));
insert into fx select 'five years and a minute', pg_temp.err(pg_temp.rev(:ordArg, $$now() + interval '5 years 1 minute'$$, pg_temp.cur(:ordArg)));
reset role;
select is(
  (select string_agg(who || '=' || r, ', ' order by who) from fx),
  'five years and a minute=22023:needed_by_out_of_range:needed_by_out_of_range, '
  'infinity=22023:needed_by_out_of_range:needed_by_out_of_range, '
  'year 290000=22023:needed_by_out_of_range:needed_by_out_of_range',
  'A7: infinity, a year no screen can show and anything later than five years from now are refused: 22023 needed_by_out_of_range');
select is(pg_temp.state(), :'state4',
  'A8: and nothing was written (the order and its event keep their dates)');
delete from fx;
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into fx select 'just inside', pg_temp.err(pg_temp.rev(:ordArg, $$now() + interval '5 years' - interval '1 minute'$$, pg_temp.cur(:ordArg)));
reset role;
select is((select r from fx where who = 'just inside'), 'no error',
  'A9: a needed-by a minute inside five years from now is accepted');
delete from fx;

-- ═══ E. The event ═════════════════════════════════════════════════════════
create temp table before_appr as
  select e.starts_at, e.ends_at, e.status, e.title, e.created_by, e.order_request_id, e.warehouse_id
    from public.schedule_events e where e.id = :evAppr;
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into ans select 'appr', public.revise_order_needed_by(
  :ordAppr, date_trunc('minute', now()) + interval '5 days',
  (select needed_by from public.order_requests where id = :ordAppr), '  The school moved the day  ',
  E'  Auto-created from order SO-000383. Needed by Oct 9, 2026,\t 2:00 PM.\u0007\n');
reset role;
select is(
  (select r from ans where who = 'appr'),
  jsonb_build_object('changed', true,
                     'previous', to_jsonb(date_trunc('minute', now()) + interval '3 days'),
                     'neededBy', to_jsonb(date_trunc('minute', now()) + interval '5 days'),
                     'eventId', :evAppr::text, 'eventUpdated', true, 'eventStatus', 'scheduled',
                     'status', 'approved'),
  'E1: the answer is exactly {changed, previous, neededBy, eventId, eventUpdated, eventStatus, status}');
select is(
  (select jsonb_build_object(
     'order', (select o.needed_by = date_trunc('minute', now()) + interval '5 days' and o.status = 'approved'
                 from public.order_requests o where o.id = :ordAppr),
     'starts', e.starts_at = date_trunc('minute', now()) + interval '5 days',
     'ends', e.ends_at = date_trunc('minute', now()) + interval '5 days 1 hour',
     'details', e.details,
     'status', e.status,
     'updatedBy', e.updated_by = :mgr,
     'unchanged', (e.title, e.created_by, e.order_request_id, e.warehouse_id)
                  = (select b.title, b.created_by, b.order_request_id, b.warehouse_id from before_appr b))
     from public.schedule_events e where e.id = :evAppr),
  jsonb_build_object('order', true, 'starts', true, 'ends', true,
                     'details', :sent::text,
                     'status', 'scheduled', 'updatedBy', true, 'unchanged', true),
  'E2: the order and its scheduled event move together: starts_at = the new needed-by, ends_at keeps its hour, the description''s sentence is the one given (control characters stripped), still scheduled, updated_by = the caller; title, creator, link and warehouse unchanged; the order''s status unchanged');
select is(
  (select e.reminded_24h_at from public.schedule_events e where e.id = :evAppr),
  null::timestamptz,
  'E3: the day-ahead stamp is cleared, so the cron reminds the new time a day ahead (mutation: keep reminded_24h_at)');
select is(
  (select e.reminded_1h_at from public.schedule_events e where e.id = :evAppr),
  null::timestamptz,
  'E4: and the one-hour stamp is cleared too');

set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into ans select 'pip', public.revise_order_needed_by(
  :ordPip, date_trunc('minute', now()) + interval '5 days',
  (select needed_by from public.order_requests where id = :ordPip), 'Picking runs late', null);
reset role;
select is(
  (select jsonb_build_object('updated', (select r->'eventUpdated' from ans where who = 'pip'),
                             'eventStatus', (select r->'eventStatus' from ans where who = 'pip'),
                             'starts', e.starts_at = date_trunc('minute', now()) + interval '5 days',
                             'details', e.details, 'status', e.status,
                             'stamps', coalesce(e.reminded_24h_at::text, '-') || coalesce(e.reminded_1h_at::text, '-'))
     from public.schedule_events e where e.id = :evPip),
  jsonb_build_object('updated', true, 'eventStatus', 'in_progress', 'starts', true, 'details', 'old pip',
                     'status', 'in_progress', 'stamps', '--'),
  'E5: an in-progress event moves too, stamps cleared, and the answer names its status; a null description keeps the event''s own');

create temp table before_closed as
  select e.id, e.starts_at, e.details, e.reminded_24h_at, e.ctid as row_ctid from public.schedule_events e where e.id in (:evDone, :evCanc);
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into ans select 'done', public.revise_order_needed_by(
  :ordDone, date_trunc('minute', now()) + interval '5 days',
  (select needed_by from public.order_requests where id = :ordDone), 'r', 'new done');
insert into ans select 'canc', public.revise_order_needed_by(
  :ordCanc, date_trunc('minute', now()) + interval '5 days',
  (select needed_by from public.order_requests where id = :ordCanc), 'r', 'new canc');
reset role;
select is(
  (select jsonb_build_object(
     'answers', (select jsonb_agg(jsonb_build_object('changed', r->'changed', 'eventId', r->'eventId', 'eventUpdated', r->'eventUpdated',
                                                     'eventStatus', r->'eventStatus') order by who)
                   from ans where who in ('canc', 'done')),
     'orders', (select bool_and(o.needed_by = date_trunc('minute', now()) + interval '5 days')
                  from public.order_requests o where o.id in (:ordDone, :ordCanc)),
     'events', (select bool_and((e.starts_at, e.details, e.reminded_24h_at, e.ctid) = (b.starts_at, b.details, b.reminded_24h_at, b.row_ctid))
                  from public.schedule_events e join before_closed b on b.id = e.id))),
  jsonb_build_object(
    'answers', jsonb_build_array(
      jsonb_build_object('changed', true, 'eventId', :evCanc::text, 'eventUpdated', false, 'eventStatus', 'cancelled'),
      jsonb_build_object('changed', true, 'eventId', :evDone::text, 'eventUpdated', false, 'eventStatus', 'completed')),
    'orders', true, 'events', true),
  'E6: a completed or cancelled event is untouched (not even a new row version), and the order still moves');

select count(*)::int as "events_before" from public.schedule_events where organization_id = :orgA \gset
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into ans select 'pend', public.revise_order_needed_by(
  :ordPend, date_trunc('minute', now()) + interval '5 days',
  (select needed_by from public.order_requests where id = :ordPend), 'r', 'details');
insert into ans select 'noev', public.revise_order_needed_by(
  :ordNoEv, date_trunc('minute', now()) + interval '5 days',
  (select needed_by from public.order_requests where id = :ordNoEv), 'r', 'details');
insert into ans select 'null', public.revise_order_needed_by(
  :ordNull, date_trunc('minute', now()) + interval '5 days', null, 'First date', 'details');
reset role;
select is(
  (select jsonb_build_object(
     'answers', (select jsonb_agg(jsonb_build_object('changed', r->'changed', 'previous', r->'previous', 'eventId', r->'eventId',
                                                     'eventUpdated', r->'eventUpdated', 'eventStatus', r->'eventStatus',
                                                     'status', r->'status') order by who)
                   from ans where who in ('noev', 'null', 'pend')),
     'orders', (select bool_and(o.needed_by = date_trunc('minute', now()) + interval '5 days')
                  from public.order_requests o where o.id in (:ordPend, :ordNoEv, :ordNull)),
     'events', (select count(*)::int from public.schedule_events where organization_id = :orgA))),
  jsonb_build_object(
    'answers', jsonb_build_array(
      jsonb_build_object('changed', true, 'previous', to_jsonb(date_trunc('minute', now()) + interval '3 days'),
                         'eventId', null, 'eventUpdated', false, 'eventStatus', null, 'status', 'approved'),
      jsonb_build_object('changed', true, 'previous', null, 'eventId', null, 'eventUpdated', false, 'eventStatus', null,
                         'status', 'pending_approval'),
      jsonb_build_object('changed', true, 'previous', to_jsonb(date_trunc('minute', now()) + interval '3 days'),
                         'eventId', null, 'eventUpdated', false, 'eventStatus', null, 'status', 'pending_approval')),
    'orders', true, 'events', :events_before),
  'E7: an order without an event (pending, an approved one whose event is missing, and a first date on an order that had none) changes only the order: no event is created here (the service creates a missing one through autoScheduleFromOrder), and the status tells it whether to');

select pg_temp.state() as "state3" \gset
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into ans select 'eq', public.revise_order_needed_by(
  :ordEq, (select needed_by from public.order_requests where id = :ordEq),
  (select needed_by from public.order_requests where id = :ordEq), 'Same again', 'changed details');
reset role;
select is(
  (select r from ans where who = 'eq'),
  jsonb_build_object('changed', false,
                     'previous', to_jsonb(date_trunc('minute', now()) + interval '3 days'),
                     'neededBy', to_jsonb(date_trunc('minute', now()) + interval '3 days'),
                     'eventId', :evEq::text, 'eventUpdated', false, 'eventStatus', 'scheduled',
                     'status', 'staged_for_pickup'),
  'E8: an equal value answers {changed: false}');
select is(pg_temp.state(), :'state3',
  'E9: and writes nothing: no new row version of the order or the event, its stamps and description kept');

-- THE DESCRIPTION. Only core's sentence in it is replaced; everything else
-- a person wrote on the Schedule page stays. Each case sets evTxt's
-- description as the test superuser, then revises ordTxt a day further.
create function pg_temp.txt(p_details text, p_days int, p_given text default :sent) returns text language plpgsql as $$
declare v text;
begin
  update public.schedule_events set details = p_details where id = '03830000-0000-0000-0000-00000000020b';
  set local role to 'authenticated';
  perform set_config('request.jwt.claim.sub', '03830000-0000-0000-0000-0000000000a1', true);
  perform public.revise_order_needed_by(
    '03830000-0000-0000-0000-00000000010b', date_trunc('minute', now()) + make_interval(days => p_days),
    (select needed_by from public.order_requests where id = '03830000-0000-0000-0000-00000000010b'),
    'Description case', p_given);
  reset role;
  select coalesce(e.details, '<null>') || ' @' || (e.starts_at = date_trunc('minute', now()) + make_interval(days => p_days))::text
    into v from public.schedule_events e where e.id = '03830000-0000-0000-0000-00000000020b';
  return v;
end $$;
select is(
  pg_temp.txt(E'Auto-created from order SO-000383. Needed by Oct 3, 2026, 2:00 PM.\nGate code 4411; call Maria on arrival.', 4),
  :sent || E'\nGate code 4411; call Maria on arrival. @true',
  'E10: a line someone added on the Schedule page is kept: only the sentence changes (mutation: overwrite the whole description)');
select is(
  pg_temp.txt('Deliver to the gym. Auto-created from order SO-000383. Needed by 9/11/2026, 2:00:00 AM. Bring the cart.', 5),
  'Deliver to the gym. ' || :sent || ' Bring the cart. @true',
  'E14: the sentence is swapped where it sits, the old numeric format (before SP-043) included');
select is(
  pg_temp.txt('Call Maria first; the side door is locked.', 6),
  'Call Maria first; the side door is locked. @true',
  'E15: a description rewritten by hand, with no sentence of core''s in it, is kept whole (the event still moves)');
select is(
  (select string_agg(r, ' | ' order by k) from (
     select 1 as k, pg_temp.txt('Auto-created from order SO-000383. Needed by Oct 3, 2026, 2:00 PM.', 7,
                                'Refunds: call 555-0100 today. Auto-created from order SO-000383. Needed by x.') as r
     union all
     select 2, pg_temp.txt('Auto-created from order SO-000383. Needed by Oct 3, 2026, 2:00 PM.', 8, repeat('d', 1500))
     union all
     select 3, pg_temp.txt('Auto-created from order SO-000383. Needed by Oct 3, 2026, 2:00 PM.', 9,
                           'Auto-created from order SO-TEST. Needed by Oct 9, 2026, 2:00 PM.')) t),
  'Auto-created from order SO-000383. Needed by Oct 3, 2026, 2:00 PM. @true | '
  'Auto-created from order SO-000383. Needed by Oct 3, 2026, 2:00 PM. @true | '
  'Auto-created from order SO-000383. Needed by Oct 3, 2026, 2:00 PM. @true',
  'E16: a description that is not core''s sentence (other text, 1500 characters, a malformed order number) is ignored: the event keeps its own and still moves');
select is(
  (select string_agg(r, ' | ' order by k) from (
     select 1 as k, pg_temp.txt(null, 10) as r
     union all
     select 2, pg_temp.txt('   ', 11)) t),
  :sent || ' @true | ' || :sent || ' @true',
  'E17: an empty description gets the sentence');

-- An event with an end: the move keeps its duration (the end-after-start
-- CHECK would refuse a start past the old end).
update public.schedule_events set ends_at = starts_at + interval '90 minutes' where id = :evEq;
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgr;
insert into fx select 'later than end', pg_temp.err(pg_temp.rev(:ordEq, $$date_trunc('minute', now()) + interval '20 days'$$, pg_temp.cur(:ordEq)));
reset role;
select is(
  (select jsonb_build_object('r', (select r from fx where who = 'later than end'),
                             'ends', e.ends_at - e.starts_at,
                             'starts', e.starts_at = date_trunc('minute', now()) + interval '20 days')
     from public.schedule_events e where e.id = :evEq),
  jsonb_build_object('r', 'no error', 'ends', '01:30:00'::interval, 'starts', true),
  'E11: moving an event past its old end keeps its 90 minutes (no end-after-start violation)');
delete from fx;

select is(pg_temp.notes(), :notes0,
  'E12: no revision wrote a notification (the order''s status never changed, and nothing else notifies)');

-- Another org's order is revised by its own manager only.
set local role to 'authenticated';
set local "request.jwt.claim.sub" to :mgrB;
insert into fx select 'mgrB on B', pg_temp.err(pg_temp.rev(:ordB, $$now() + interval '5 days'$$, pg_temp.cur(:ordB)));
set local "request.jwt.claim.sub" to :mgr;
insert into fx select 'mgrA on B', pg_temp.err(pg_temp.rev(:ordB, $$now() + interval '6 days'$$, pg_temp.cur(:ordB)));
reset role;
select is(
  (select string_agg(who || '=' || r, ', ' order by who) from fx),
  'mgrA on B=P0002::order_request_not_found, mgrB on B=no error',
  'E13: org B''s manager revises org B''s order; org A''s manager gets P0002 for it');
delete from fx;

-- ═══ Z. The frozen objects ═══════════════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || '|' || md5(p.prosrc) || '|' || p.prosecdef || '|'
                     || coalesce(p.proconfig::text, '') || '|' || pg_get_userbyid(p.proowner), E'\n'
                     order by p.oid::regprocedure::text)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname, p.proname) in (
      ('public', 'approve_order_request'), ('public', 'approve_partial'), ('public', 'resume_fulfillment'),
      ('public', 'close_partial'), ('public', 'complete_picking'), ('public', 'partial_pick_line'),
      ('public', 'reopen_picking'), ('public', 'cancel_order_request'), ('public', 'hold_order_stock'),
      ('public', 'order_readiness_facts'), ('public', 'confirm_order_signature'),
      ('public', 'confirm_physical_signature'), ('public', 'create_order_request'),
      ('public', 'save_purchase_order_draft'), ('public', 'next_po_number'), ('public', 'post_receipt_v2'),
      ('public', 'tg_order_requests_insert_guard'), ('public', 'tg_order_request_lines_guard'),
      ('public', 'caller_can_read_item'))),
  -- Re-pinned by 0390 (was 96e5f7c8b4cdd6b7e4ffcc994c9ed642): the manager-by-role term removed from the
  -- gate and nothing else (0390 R-section proves it); posture unchanged.
  -- Re-pinned by 0416 (was 7883f466ae2642cbb4664ebc473e571b): slice E refuses an approver
  -- who may not write to the order's warehouse before the body changes anything (0416 R1:
  -- removing that block gives this body exactly); for everyone else the body is unchanged.
  -- Re-pinned by 0613: the md5(prosrc) pins of approve_order_request 96e1b3ba->44afdfe7, approve_partial 155e9e79->e83771e7, complete_picking 5fa9ac1d->3f70b04d moved; 0613 adds the session check first to each body and nothing else (its test H2 proves it).
  E'approve_order_request(uuid)|44afdfe7c3952a7eea4a9bf39a90a203|true|{search_path=public}|postgres\n'
  -- Re-pinned by 0390 (was 64bb847ffc8681adeed4b881c1b6a4ab): the manager-by-role term removed from the
  -- gate and nothing else (0390 R-section proves it); posture unchanged.
  -- Re-pinned by 0416 (was 40ca0878733b08a649773fe9b7efd4e0): slice E refuses an approver
  -- who may not write to the order's warehouse before the body changes anything (0416 R2:
  -- removing that block gives this body exactly); for everyone else the body is unchanged.
  'approve_partial(uuid)|e83771e70fc3a8448f3f7a541c60eb83|true|{search_path=public}|postgres\n'
  'caller_can_read_item(uuid)|80523d2cc0fafe7fc6b3599903d7f014|true|{search_path=public}|postgres\n'
  -- Re-pinned by 0390 (was 7a2302dec888970054738b0dad420fd3): the manager-by-role term removed from the
  -- gate and nothing else (0390 R-section proves it); posture unchanged.
  -- Re-pinned by 0395 (was 47cabcd1fe4f52fb7b2b6b6b64b68da1): the requester may cancel only at
  -- pending approval, and the restock movements carry the order (0395 R1:
  -- removing both gives 0390's body exactly); nothing proven here reads either.
  -- Re-pinned by 0416 (was 535fc49935f15adc8d7dfa78836a06af): slice E refuses an approver's
  -- cancel outside the order's warehouses, counts an order with no requester account as
  -- nobody's own, and gives the requester's cancel only to someone who may still place
  -- orders in the organization (0416 R6: removing the three gives this body exactly); the
  -- cancel and its restocks are unchanged.
  'cancel_order_request(uuid,text)|bf4aefeecb77b031edfda0414a507be8|true|{"search_path=public, extensions"}|postgres\n'
  -- Re-pinned by 0390 (was 2d873a049a5584df7d3a168fb2b45e34): the manager-by-role term removed from the
  -- gate and nothing else (0390 R-section proves it); posture unchanged.
  -- Re-pinned by 0416 (was a519c3e58fb577c3ff1b30fb3a6cc0ad): slice E refuses an approver
  -- who may not write to the order's warehouse before the body changes anything (0416 R3:
  -- removing that block gives this body exactly); for everyone else the body is unchanged.
  'close_partial(uuid)|f0097da454213eaad6e384b3b0e59e4a|true|{search_path=public}|postgres\n'
  -- Re-pinned by 0496 (was b8f1ef1fb01efa5c04c916c178129541, 0365's body): lines
  -- tagged -- pick-local raise stockpilot.pick_local around each line's draw, so
  -- a pick takes only live places in the order's warehouse or at organization
  -- level, and a one-click batch stops at what live places there hold, the
  -- rest backordered (0496 P2: removing them gives the 0365 body exactly);
  -- gates, entered batches, stamps, hold release and status unchanged.
  -- Re-pinned by 0497 (was 52486d2d1661a8667ab3153c8b4e914a, 0496's body): lines
  -- tagged -- same-item lock the order's items in id order just before the line loop
  -- (which no longer locks) and re-read on hand for each one-click line, so a second
  -- line of one item sees what the first took and no line is skipped (0497 P1: removing
  -- them and putting the loop's for update of ii back gives 0496's body exactly); for
  -- an order whose items are each on one line the pick is unchanged (0497 S5).
  -- Re-pinned by 0617: the md5(prosrc) pins of complete_picking 3f70b04d->f00b10fe and partial_pick_line 9e5f2eb1->dcf9652b moved; 0617 adds the items:update check after the warehouse check to each body and nothing else (its test H2 proves it).
  'complete_picking(uuid)|f00b10fee7f753db314532f880175ff7|true|{"search_path=public, extensions"}|postgres\n'
  'confirm_order_signature(uuid,text,text,text,text)|8afdbb68f11dd4e8dcff3283b42f3b13|true|{search_path=public}|postgres\n'
  -- Re-pinned by 0395 (was f7a14a46d2c70f635c3da844c786ce67): the driver branch also
  -- requires a member with Orders on (0395 R3); the hand-over accounting is unchanged.
  'confirm_physical_signature(uuid,text)|2954db8b4084e9700afa224bfda85612|true|{search_path=public}|postgres\n'
  'create_order_request(jsonb,jsonb)|4d65cef6c569a8c2c699fd9d5c8b77d5|false|{search_path=public}|postgres\n'
  -- Re-pinned by 0390 (was c38fe9b12af77fdaa2d372f4fd324a43): the manager-by-role term removed from the
  -- gate and nothing else (0390 R-section proves it); posture unchanged.
  'hold_order_stock(uuid)|3b0691d604823164daaa7f248616f00f|true|{"search_path=public, pg_temp",lock_timeout=5s}|postgres\n'
  -- Re-pinned by 0491 (was b6bebc9ae8b1ec3a9ba6d89b73e39d91, SQL, SECURITY
  -- INVOKER): plpgsql SECURITY DEFINER with a manager or
  -- purchase_orders:manage gate, so the count is every purchase order of the
  -- organization; the number it gives a manager is unchanged (0491 N1). With
  -- no user, only the service role and a call with no request claims pass
  -- the gate (0491 N3-N5).
  -- The needed-by revision reads no PO number. Computed on the local stack
  -- after 0491.
  'next_po_number(uuid)|ac32e00ece826f72f7046fca0bcc2a9b|true|{search_path=public}|postgres\n'
  -- Re-pinned by 0390 (was 5ac332d439117e498096fc9b1098cf04): the manager-by-role term removed from the
  -- gate and nothing else (0390 R-section proves it); posture unchanged.
  -- Re-pinned by 0496 (was 2f3fb057bacda8143377ecd9c2c5e6e2, 0390's body): a place
  -- that is archived (deleted_at set) no longer counts as here or elsewhere, so
  -- readiness counts exactly the places a pick draws (0496 P3: taking that one
  -- line out gives 0390's body); gate, columns and posture unchanged.
  'order_readiness_facts(uuid)|3939dd4a28f21d25850dd700b6d029ca|true|{"search_path=public, pg_temp"}|postgres\n'
  'partial_pick_line(uuid,numeric)|dcf9652b8a1032b6e2e6954fe2ec5e9d|true|{search_path=public}|postgres\n'
  -- Re-pinned by 0395 (was efc01e2e0ea98531c92c7db27f17695c): the wrapper refuses a direct
  -- call without stock:adjust before raising the flag (0395 R9); its body and
  -- what a posted receipt writes are unchanged.
  'post_receipt_v2(uuid,uuid,jsonb,text,text,text)|15f5db367d297a58acc1065bae4ffe69|false|{search_path=public}|postgres\n'
  -- Re-pinned by 0390 (was a7fabd5fb3d07467135006b56581e46c): the manager-by-role term removed from the
  -- gate and nothing else (0390 R-section proves it); posture unchanged.
  -- Re-pinned by 0395 (was 293ce0e76d195bb13105cfd1c067de82): its movements carry the order
  -- (0395 R2); the draw reversal and the holds it restores are unchanged.
  -- Re-pinned by 0416 (was 14e49293fa670dc2e05a1c1b6930bce5): slice E refuses an approver
  -- who may not write to the order's warehouse before the body changes anything (0416 R5:
  -- removing that block gives this body exactly); for everyone else the body is unchanged.
  'reopen_picking(uuid,text)|a5db242dbec47f6e74404fbc9bae3fb6|true|{"search_path=public, extensions"}|postgres\n'
  -- Re-pinned by 0390 (was e0f2ae5d7d3564cdad3b36ba4cf5aa8c): the manager-by-role term removed from the
  -- gate and nothing else (0390 R-section proves it); posture unchanged.
  -- Re-pinned by 0416 (was 2e2d5aab1db5392250879bfa9ff4bccd): slice E refuses an approver
  -- who may not write to the order's warehouse before the body changes anything (0416 R4:
  -- removing that block gives this body exactly); for everyone else the body is unchanged.
  'resume_fulfillment(uuid)|2358dd33a5230f3719bb9d72c52f01fb|true|{search_path=public}|postgres\n'
  'save_purchase_order_draft(uuid,uuid,text,uuid,uuid,uuid,timestamp with time zone,text,jsonb,uuid[],uuid,boolean)|2b6eefbefb914cc71ecde820f215b477|false|{"search_path=public, pg_temp"}|postgres\n'
  'tg_order_request_lines_guard()|d899924c0f8fc1dfae4e8be7bd4c5cad|false|{search_path=public}|postgres\n'
  -- Re-pinned by 0392 (was 1b109d535811e9a21c43d01dcc344892, 0365's body): the
  -- insert guard also refuses an admin-client (service_role) insert carrying
  -- a return token, a track token or a signature image (0392 suite G23);
  -- unchanged for the API roles.
  'tg_order_requests_insert_guard()|caf69f8a23d03b9bfa6ea87a9cf94077|false|{search_path=public}|postgres',
  'Z1: the frozen functions (fulfilment, holds, readiness facts, PO, guards, read helper) are the text, SECURITY DEFINER, search_path and owner F2-4 was proven against');
-- Re-pinned by 0564: the six report bodies no longer carry the role test.
select is(
  (select string_agg(k || '|' || v, E'\n' order by k) from (
    select 'ledger.*' as k, md5(string_agg(p.oid::regprocedure::text || '|' || md5(p.prosrc) || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, ''), E'\n' order by p.oid::regprocedure::text)) || '|' || count(*) as v
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'ledger'
    union all
    select '0380 report functions', md5(string_agg(p.oid::regprocedure::text || '|' || md5(p.prosrc) || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '') || '|' || coalesce(p.proacl::text, ''), E'\n' order by p.oid::regprocedure::text)) || '|' || count(*)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('report_bundle_activity', 'report_bundle_component_value', 'report_item_out_movements', 'report_movement_type_summary', 'report_shrinkage_totals', 'report_top_movers')
    union all
    select '0381 photo functions', md5(string_agg(p.oid::regprocedure::text || '|' || md5(p.prosrc) || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '') || '|' || coalesce(p.proacl::text, ''), E'\n' order by p.oid::regprocedure::text)) || '|' || count(*)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('item_image_item_writable', 'item_image_path_item_id', 'item_image_path_org_id', 'item_image_row_path_ok', 'rls_item_image_shared_paths')
    union all
    select '0381 photo policies', md5(string_agg(c.relname || '|' || pol.polname || '|' || pol.polcmd::text || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '') || '|' || pol.polroles::text, E'\n' order by c.relname, pol.polname)) || '|' || count(*)
      from pg_policy pol join pg_class c on c.oid = pol.polrelid
     where (c.relname = 'item_images') or (c.relname = 'objects' and pol.polname like 'item-images %')
    union all
    select '0382 book functions', md5(string_agg(p.oid::regprocedure::text || '|' || md5(p.prosrc) || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '') || '|' || coalesce(p.proacl::text, ''), E'\n' order by p.oid::regprocedure::text)) || '|' || count(*)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('book_order_report_charters', 'book_order_report_lines', 'book_order_report_range', 'book_order_totals', 'book_order_totals_options', 'book_order_totals_orders')
    union all
    select 'order_requests + schedule_events policies', md5(string_agg(c.relname || '|' || pol.polname || '|' || pol.polcmd::text || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '') || '|' || pol.polroles::text, E'\n' order by c.relname, pol.polname)) || '|' || count(*)
      from pg_policy pol join pg_class c on c.oid = pol.polrelid
     where c.relnamespace = 'public'::regnamespace and c.relname in ('order_requests', 'schedule_events')
  ) g),
  E'0380 report functions|0769b2794fa982df036c92971016b3cc|6\n'
  '0381 photo functions|cf3324efe7b21cab2352568f0b600675|5\n'
  '0381 photo policies|7e259c299ec06a104c10121f80c143e7|8\n'
  '0382 book functions|860fa55515d74980ce1c1d0a4a6f3e18|6\n'
  -- Re-pinned by 0394 (returns RX-1; was 8b442829be30fd47ab5cfef87da6a962|14):
  -- process_return_disposition restated (header, owner and ACL unchanged; 0394
  -- A20 proves the edit) and four SECURITY INVOKER return helpers with no API
  -- EXECUTE added. revise_order_needed_by calls none of them. Same computation
  -- as 0385 Z2's re-pin (re-derived 2026-10-05 after the desk-check fixes
  -- changed return_line_sources and return_restock_original, and again at the
  -- test stage after return_line_sources' NULL-safe placement test; the same
  -- query reproduces 8b442829|14 and the earlier 817dc7bd|18 and b19b3b42|18;
  -- the local stack gives the same value). Re-derived after the review fixes
  -- (restated body 69e46c81; return_line_sources and return_line_restock_legs):
  -- production (head 0393, own rows 8b442829|14) with the five RX-1 rows
  -- substituted gives 1c283e93|18, equal to the local stack (2026-10-05).
  -- Re-pinned by 0415 (kit checks, written as 0404; was 1c283e932202295a91e5c118f0873689|18):
  -- ledger.assemble_bundle and ledger.distribute_bundle gained their tagged
  -- organization, required-component and kit item lines (header, owner and
  -- ACL unchanged; 50660ce2 before the review's kit item checks).
  -- revise_order_needed_by calls neither. 0415's pgTAP R3 takes those two
  -- bodies back to their pre-0415 text and gets 1c283e93|18 exactly, so
  -- nothing else in ledger moved.
  -- Re-pinned by 0464 (retry keys; was cfc031524c8052a69fceab91be550768|18):
  -- ledger.post_receipt_v2 and ledger.distribute_bundle gained their tagged retry
  -- key lines (header, owner and ACL unchanged); revise_order_needed_by calls
  -- neither. 0464's pgTAP P8 takes both back to their pre-0464 text and gets
  -- cfc03152|18 exactly.
  -- Re-pinned by 0466 (retry keys; was ee07dd0a0c69b01b77f39c5791aea9e4|18):
  -- ledger.post_receipt_v2 and ledger.distribute_bundle gained their tagged
  -- lines refusing a key already on a receipt or distribution (header, owner
  -- and ACL unchanged); revise_order_needed_by calls neither. 0466's pgTAP P2
  -- takes both back to their pre-0466 text and gets ee07dd0a|18 exactly.
  -- Re-pinned by 0491 (was 7e62f415c0fee59d829acffae47f602c|18):
  -- ledger.reverse_receipt restated with three marked additions (it locks the
  -- purchase order as the caller first, po_not_found, and a PO line update
  -- that matches no row raises po_line_not_found); header, owner and ACL
  -- unchanged. 0491's pgTAP C9 takes the additions out and gets the old md5,
  -- and C10 shows ledger.* is 7e62f415|18 again with that body, so nothing
  -- else in ledger moved. Computed on the local stack.
  -- revise_order_needed_by reverses no receipt.
  -- Re-pinned again by 0495 (pick rack choice; on top of 0491):
  -- ledger.apply_level_delta_for gained its lines tagged -- pick-rack (header,
  -- owner and ACL unchanged; 0495 P1 takes them out and gets the 0373 body, and
  -- 0491 C10 shows ledger.* is 7e62f415|18 with both originals swapped back;
  -- was 2d64b8267a3413f4f839cb8df6946a3d|18 after 0491). Computed on the local
  -- stack with 0491-0493 and 0495 applied.
  -- Re-pinned again by 0496 (a pick draws only its order's warehouse; on top of
  -- 0495): ledger.apply_level_delta_for gained its lines tagged -- pick-local
  -- (header, owner and ACL unchanged; 0496 P1 takes them out and gets 0495's
  -- body, and 0491 C10, which swaps the engine back to 9c3301fe, still gets
  -- 7e62f415|18; was 3c22fa51e8e2e502c9f6db1c5b45d47d|18 after 0495). Computed
  -- on the local stack with 0491-0493, 0495 and 0496 applied.
  -- Re-pinned by 0505 (was de59c8e1a6e3c0835c8623e9854d341b|18): ledger._seal's
  -- warehouse arm gained the act-as expiry term (docket S47); header, owner and
  -- ACL unchanged.
  -- Re-pinned by 0525 (was efb6e2af44be53607676d4baed0126a3|18): ledger.distribute_bundle
  -- gained its lines tagged -- 0525 (header, owner and ACL unchanged) and the
  -- four ledger.kit_* helpers of the staff hand-out path were added (18 to 22).
  -- 0525's S6 swaps the body back, leaves the helpers out and gets
  -- efb6e2af|18 again.
  'ledger.*|cac9b19f7efd3ba2fbd32b49e5c2cb78|22\n'
  -- Re-pinned by 0384 (was c388801c0cca0196bed7d51dc7df2096): the
  -- schedule_events insert and update WITH CHECK gained
  -- order_request_in_org(order_request_id, organization_id); every earlier
  -- term is kept (0384's pgTAP G8 pins the exact text). F2-4's function
  -- never changes the link, so what it was proven against still holds.
  -- Re-pinned by 0390 (was a85d7406f48ad916cb5fcdb2193fa201|8): order_requests_update
  -- (USING and WITH CHECK) and order_requests_insert lost the has_org_role
  -- manager term; every other term and both schedule_events policies are
  -- unchanged. Computed from production's policy text minus that term with
  -- the local authenticated role's OID (16444, the OID that reproduces the
  -- old pin from the same text); verify on the stack.
  -- Re-pinned by 0395 (was bff8a9854b1856ae3fefe1a3dcf702a8|8): order_requests_update
  -- (USING and WITH CHECK) also requires write access to the order's warehouse
  -- (user_can_access_warehouse 'write'); every other term and policy is unchanged. Computed
  -- from production's policy text plus that term (the deparsed shape the 0395
  -- suite H1 predicts) with the local authenticated role's OID (16444, the OID
  -- that reproduces the old pin from production's text); verify on the stack.
  -- Re-pinned by 0423 (was 87377ff4c4e4c700e7598e50fadb59c6|8): schedule_events_insert also
  -- asks warehouse_in_org(warehouse_id, organization_id) (0423 E-section); every other term
  -- and policy is unchanged, and nothing proven here reads it.
  -- Re-pinned by 0547 (docket S3): schedule_events insert, update and delete also ask schedule:manage and the Schedule module, and insert and update the kit's organization.
  -- Re-pinned by 0576: schedule_events update and delete ask the warehouse write term in place of the creator-or-manager term.
  'order_requests + schedule_events policies|83ec4db74582a3babcd10c4dc193455c|8',
  'Z2: ledger.*, the 0380 report functions, the 0381 photo functions and policies, the 0382 book functions, and the order_requests and schedule_events policies are the ones F2-4 was proven against (schedule_events as 0384 left them)');
select ok(
  (select bool_and(has_column_privilege('authenticated', 'public.schedule_events', c, 'UPDATE'))
     from unnest(array['starts_at', 'reminded_24h_at', 'reminded_1h_at', 'updated_by']) c),
  'Z3: authenticated may UPDATE schedule_events.starts_at and both reminder stamps: ScheduleService.update clears the stamps through the user client when it moves a start (the Schedule page re-arm, D23), so a revoke here would silently undo it');

select * from finish();
rollback;
