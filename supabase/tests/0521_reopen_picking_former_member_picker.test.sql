-- supabase/tests/0521_reopen_picking_former_member_picker.test.sql
-- pgTAP proof for migration 0521: reopening picking leaves the order with no
-- picker when the person who picked it is no longer a member of the order's
-- organization, and keeps the picker otherwise.
--
-- F.  The fixture: organization A with a manager, four staff pickers (one
--     stays, one is removed, one never picked anything, one holds no
--     assignment to the warehouse but may approve orders), a person invited
--     and not yet accepted, and two support seats (one expired, one not);
--     organization B with its own owner. Picked and packed orders in A, each
--     naming one of those people as its picker.
-- K.  A picker who is still an accepted member keeps the reopened order, and
--     no release is recorded (the behaviour before this migration).
-- G.  A picker who was removed: the reopened order has no picker and no
--     claim, from picked and from packed; one history row says so; another
--     picker of the warehouse can then claim it.
-- S.  A support seat that has expired counts as gone; one that has not is
--     kept; an invitation not yet accepted counts as gone.
-- N.  An order with no picker is reopened as before and records no release.
-- D.  A caller who may not reopen is refused exactly as before, and the
--     order is left as it was.
-- Q.  A removed picker and real stock in one call: the picker picks four
--     units and completes (on-hand drops, the hold is released), is removed,
--     and a manager reopens. The units are back once, on one movement linked
--     to the order, the hold is restored, the picked quantity is kept, and
--     the order has no picker and one release row.
-- P.  The function: same arguments, result, security mode, search_path,
--     owner and EXECUTE list; taking this migration's block out of the body
--     gives the body it replaced exactly; the comment states the rule.
--
-- Roles: fixtures as the test superuser. Calls run through pg_temp.run_as,
-- which switches to the API role with a JWT subject and switches back.
-- Wrapped in begin/rollback: nothing is left behind. Namespace d0521000.
begin;
select plan(39);

\set orgA   '\'d0521000-0000-0000-0000-00000000000a\''
\set orgB   '\'d0521000-0000-0000-0000-00000000000b\''
\set mgr    '\'d0521000-0000-0000-0000-0000000000a1\''
\set stay   '\'d0521000-0000-0000-0000-0000000000a2\''
\set gone   '\'d0521000-0000-0000-0000-0000000000a3\''
\set other  '\'d0521000-0000-0000-0000-0000000000a4\''
\set appr   '\'d0521000-0000-0000-0000-0000000000a5\''
\set pend   '\'d0521000-0000-0000-0000-0000000000a6\''
\set seatX  '\'d0521000-0000-0000-0000-0000000000a7\''
\set seatL  '\'d0521000-0000-0000-0000-0000000000a8\''
\set ownB   '\'d0521000-0000-0000-0000-0000000000b1\''
\set wh     '\'d0521000-0000-0000-0000-0000000000d1\''
\set item   '\'d0521000-0000-0000-0000-0000000000e1\''
\set oStay  '\'d0521000-0000-0000-0000-000000000101\''
\set oGone  '\'d0521000-0000-0000-0000-000000000102\''
\set oPack  '\'d0521000-0000-0000-0000-000000000103\''
\set oSeatX '\'d0521000-0000-0000-0000-000000000104\''
\set oSeatL '\'d0521000-0000-0000-0000-000000000105\''
\set oPend  '\'d0521000-0000-0000-0000-000000000106\''
\set oNone  '\'d0521000-0000-0000-0000-000000000107\''
\set oDeny  '\'d0521000-0000-0000-0000-000000000108\''
\set oStock '\'d0521000-0000-0000-0000-000000000109\''
\set lStock '\'d0521000-0000-0000-0000-000000000209\''
\set rStock '\'d0521000-0000-0000-0000-000000000309\''
\set item2  '\'d0521000-0000-0000-0000-0000000000e2\''
\set rack   '\'d0521000-0000-0000-0000-0000000000d2\''

-- ══ Fixture ════════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr,   'r0521-mgr@r0521.test',   '{}'::jsonb),
  (:stay,  'r0521-stay@r0521.test',  '{}'::jsonb),
  (:gone,  'r0521-gone@r0521.test',  '{}'::jsonb),
  (:other, 'r0521-other@r0521.test', '{}'::jsonb),
  (:appr,  'r0521-appr@r0521.test',  '{}'::jsonb),
  (:pend,  'r0521-pend@r0521.test',  '{}'::jsonb),
  (:seatX, 'r0521-seatx@r0521.test', '{}'::jsonb),
  (:seatL, 'r0521-seatl@r0521.test', '{}'::jsonb),
  (:ownB,  'r0521-ownb@r0521.test',  '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'R0521 A', 'r0521-a'), (:orgB, 'R0521 B', 'r0521-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :mgr,   'manager', now(), null),
  (:orgA, :stay,  'staff',   now(), null),
  (:orgA, :gone,  'staff',   now(), null),
  (:orgA, :other, 'staff',   now(), null),
  (:orgA, :appr,  'staff',   now(), null),
  -- invited, not accepted
  (:orgA, :pend,  'staff',   null,  null),
  -- two support seats: one past its end and not yet swept, one still open
  (:orgA, :seatX, 'owner',   now(), now() - interval '5 minutes'),
  (:orgA, :seatL, 'owner',   now(), now() + interval '45 minutes'),
  (:orgB, :ownB,  'owner',   now(), null);
-- A staff member who may approve orders but holds no assignment to the
-- order's warehouse.
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :appr, 'orders:approve', true);
insert into public.warehouses (id, organization_id, name, code, status) values
  (:wh, :orgA, 'R0521 WH', 'WH-R0521', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stay, :wh, true), (:orgA, :gone, :wh, true), (:orgA, :other, :wh, true);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:item, :orgA, :wh, 'R0521-I', 'R0521 item', 10, 'active', 'none');

-- Picked and packed orders (INSERT bypasses the UPDATE-only transition
-- trigger). No line of these holds picked units, so no stock moves; section
-- Q's order, added below, is the one that moves stock.
insert into public.order_requests
  (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type,
   assigned_picker_id, picking_claimed_by, picking_claimed_at,
   picking_completed_at, picking_completed_by,
   packing_slip_generated_at, packing_slip_generated_by,
   signature_token, signature_token_expires_at)
  values
    (:oStay,  :orgA, :wh, 'picking_complete',       :mgr, 'internal', 'pickup',
     :stay,  :stay,  now() - interval '2 hours', now() - interval '1 hour', :stay,  null, null, null, null),
    (:oGone,  :orgA, :wh, 'picking_complete',       :mgr, 'internal', 'pickup',
     :gone,  :gone,  now() - interval '2 hours', now() - interval '1 hour', :gone,  null, null, null, null),
    (:oPack,  :orgA, :wh, 'packing_slip_generated', :mgr, 'internal', 'pickup',
     :gone,  :gone,  now() - interval '2 hours', now() - interval '1 hour', :gone,  now(), :mgr,
     'r0521-token-pack', now() + interval '1 day'),
    (:oSeatX, :orgA, :wh, 'picking_complete',       :mgr, 'internal', 'pickup',
     :seatX, :seatX, now() - interval '2 hours', now() - interval '1 hour', :seatX, null, null, null, null),
    (:oSeatL, :orgA, :wh, 'picking_complete',       :mgr, 'internal', 'pickup',
     :seatL, :seatL, now() - interval '2 hours', now() - interval '1 hour', :seatL, null, null, null, null),
    (:oPend,  :orgA, :wh, 'picking_complete',       :mgr, 'internal', 'pickup',
     :pend,  :mgr,   now() - interval '2 hours', now() - interval '1 hour', :mgr,   null, null, null, null),
    (:oNone,  :orgA, :wh, 'picking_complete',       :mgr, 'internal', 'pickup',
     null,   null,   null,                       now() - interval '1 hour', :mgr,   null, null, null, null),
    (:oDeny,  :orgA, :wh, 'picking_complete',       :mgr, 'internal', 'pickup',
     :gone,  :gone,  now() - interval '2 hours', now() - interval '1 hour', :gone,  null, null, null, null);
insert into public.order_request_lines (order_request_id, item_id, quantity_requested, quantity_fulfilled, quantity_picked)
  select o.id, :item, 1, 0, null from public.order_requests o where o.organization_id = :orgA;

-- Section Q's order: a second item, ten units placed in a rack (the Unplaced
-- level seeded with the item is replaced, as 0289 does, so the levels sum to
-- on-hand), a pick slip assigned to the picker who will be removed, one line
-- of four and a hold of four. It gets no line from the insert above.
insert into public.locations (id, organization_id, warehouse_id, name, type, kind) values
  (:rack, :orgA, :wh, 'R0521-R1', 'shelf', 'rack');
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:item2, :orgA, :wh, 'R0521-S', 'R0521 stock item', 10, 'active', 'none');
delete from public.item_stock_levels where item_id = :item2;
insert into public.item_stock_levels (organization_id, item_id, location_id, quantity) values
  (:orgA, :item2, :rack, 10);
insert into public.order_requests
  (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type,
   assigned_picker_id, picking_claimed_by, picking_claimed_at)
  values
    (:oStock, :orgA, :wh, 'pick_slip_generated', :mgr, 'internal', 'pickup', :gone, :gone, now() - interval '2 hours');
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested, quantity_fulfilled, quantity_picked) values
  (:lStock, :oStock, :item2, 4, 0, null);
insert into public.stock_reservations (id, organization_id, item_id, warehouse_id, order_request_id, quantity, released_at) values
  (:rStock, :orgA, :item2, :wh, :oStock, 4, null);

-- A call as an API role with a JWT subject: 'ok', or the refusal as
-- sqlstate|hint|message. The role is switched back either way.
create function pg_temp.run_as(p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('role', 'authenticated', true);
    execute p_sql;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
    return 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
    return v_state || '|' || coalesce(v_hint, '') || '|' || v_msg;
  end;
end $$;
create function pg_temp.reopen(p_sub uuid, p_order uuid, p_reason text default 'Miscount on line 1')
returns text language sql as $$
  select pg_temp.run_as(p_sub, format('select public.reopen_picking(%L::uuid, %L)', p_order, p_reason));
$$;
-- The picker, both claim stamps and the status of an order, in one line.
create function pg_temp.pick_state(p_order uuid)
returns text language sql as $$
  select coalesce(o.assigned_picker_id::text, 'none') || '|' || coalesce(o.picking_claimed_by::text, 'none') || '|'
         || (o.picking_claimed_at is not null)::text || '|' || o.status
    from public.order_requests o where o.id = p_order;
$$;
-- The release rows written for an order.
create function pg_temp.releases(p_order uuid)
returns bigint language sql as $$
  select count(*) from public.audit_logs a
   where a.event = 'order.picking_released' and a.metadata->>'entity_id' = p_order::text;
$$;

-- The stock, the hold, the line and the movements of section Q's order.
create function pg_temp.stock_state()
returns text language sql as $$
  select (select i.quantity_on_hand::int::text from public.inventory_items i
           where i.id = 'd0521000-0000-0000-0000-0000000000e2')
         || '|' || (select coalesce(sum(s.quantity), 0)::int::text
                      from public.item_stock_levels s join public.locations l on l.id = s.location_id
                     where s.item_id = 'd0521000-0000-0000-0000-0000000000e2' and l.kind is distinct from 'staging')
         || '|' || (select (r.released_at is null)::text || ':' || r.quantity::int::text from public.stock_reservations r
                     where r.id = 'd0521000-0000-0000-0000-000000000309')
         || '|' || (select coalesce(l.quantity_picked, 0)::int::text from public.order_request_lines l
                     where l.id = 'd0521000-0000-0000-0000-000000000209');
$$;

-- ══ Q (first half). The picker picks four units and completes ══════════════
-- Before the removal below, while the picker is still a member.
select is(
  pg_temp.run_as(:gone, format('select public.partial_pick_line(%L::uuid, 4)', 'd0521000-0000-0000-0000-000000000209'))
  || '|' || pg_temp.run_as(:gone, format('select public.complete_picking(%L::uuid)', 'd0521000-0000-0000-0000-000000000109')),
  'ok|ok',
  'Q1: the picker picks four units of a line and marks picking complete');
select is(
  pg_temp.stock_state() || ' ' || pg_temp.pick_state(:oStock),
  '6|6|false:4|4 d0521000-0000-0000-0000-0000000000a3|d0521000-0000-0000-0000-0000000000a3|true|picking_complete',
  'Q2: on-hand dropped from 10 to 6, the hold of 4 is released, and the picked order names the picker');

-- The picker is removed from organization A after completing the picks.
delete from public.organization_members where organization_id = :orgA and user_id = :gone;

-- ══ F. The starting point ══════════════════════════════════════════════════
select is(
  pg_temp.pick_state(:oGone),
  'd0521000-0000-0000-0000-0000000000a3|d0521000-0000-0000-0000-0000000000a3|true|picking_complete',
  'F1: after the picker is removed, a picked order still names them (removal releases only picks not yet completed)');
select is(
  (select count(*) from public.organization_members m where m.organization_id = :orgA and m.user_id = :gone),
  0::bigint,
  'F2: the removed picker has no membership row in the order''s organization');

-- ══ K. A picker who is still a member keeps the order ══════════════════════
select is(pg_temp.reopen(:mgr, :oStay), 'ok', 'K1: a manager reopens a picked order whose picker is still a member');
select is(
  pg_temp.pick_state(:oStay),
  'd0521000-0000-0000-0000-0000000000a2|d0521000-0000-0000-0000-0000000000a2|true|picking_in_progress',
  'K2: the order is back in picking and its picker and claim are kept');
select is(pg_temp.releases(:oStay), 0::bigint, 'K3: no release is recorded for a kept picker');

-- ══ G. A picker who was removed ════════════════════════════════════════════
select is(pg_temp.reopen(:mgr, :oGone), 'ok', 'G1: a manager reopens a picked order whose picker was removed');
select is(
  pg_temp.pick_state(:oGone),
  'none|none|false|picking_in_progress',
  'G2: the order is back in picking with no picker and no claim');
select is(
  (select string_agg(
            coalesce(a.user_id::text, 'none') || '|' || a.organization_id::text || '|'
            || (a.metadata->>'entity_type') || '|' || (a.metadata->>'cause') || '|'
            || jsonb_typeof(a.metadata->'reason') || '|' || (a.metadata->>'released_user_id') || '|'
            || (a.metadata->'before'->>'assigned_picker_id') || '|'
            || jsonb_typeof(a.metadata->'after'->'assigned_picker_id') || '|'
            || (a.metadata->>'warehouse_id') || '|' || (a.metadata->>'acting_as_platform'), E'\n')
     from public.audit_logs a
    where a.event = 'order.picking_released' and a.metadata->>'entity_id' = 'd0521000-0000-0000-0000-000000000102'),
  'd0521000-0000-0000-0000-0000000000a1|d0521000-0000-0000-0000-00000000000a|order_request|picker_not_member|null|'
  || 'd0521000-0000-0000-0000-0000000000a3|d0521000-0000-0000-0000-0000000000a3|null|'
  || 'd0521000-0000-0000-0000-0000000000d1|false',
  'G3: exactly one release row: by the caller, in the order''s organization, cause picker_not_member, no reason, naming the former picker');
select is(
  pg_temp.run_as(:other, format('select public.claim_picking(%L::uuid)', 'd0521000-0000-0000-0000-000000000102')),
  'ok',
  'G4: another picker of the warehouse claims the reopened order');
select is(
  (select assigned_picker_id from public.order_requests where id = :oGone),
  :other,
  'G5: the order is theirs');

select is(pg_temp.reopen(:mgr, :oPack), 'ok', 'G6: a manager reopens a packed order whose picker was removed');
select is(
  pg_temp.pick_state(:oPack),
  'none|none|false|picking_in_progress',
  'G7: the packed order is back in picking with no picker and no claim');
select is(
  (select (o.signature_token is null and o.packing_slip_generated_at is null)::text
     from public.order_requests o where o.id = :oPack),
  'true',
  'G8: its packing slip and signature link are cleared, as before');
select is(pg_temp.releases(:oPack), 1::bigint, 'G9: one release row for the packed order');

-- ══ S. Support seats and an invitation not yet accepted ════════════════════
select is(pg_temp.reopen(:mgr, :oSeatX), 'ok', 'S1: reopening an order picked from a support seat that has expired');
select is(pg_temp.pick_state(:oSeatX), 'none|none|false|picking_in_progress', 'S2: an expired support seat counts as gone: no picker');
select is(pg_temp.reopen(:mgr, :oSeatL), 'ok', 'S3: reopening an order picked from a support seat still open');
select is(
  pg_temp.pick_state(:oSeatL),
  'd0521000-0000-0000-0000-0000000000a8|d0521000-0000-0000-0000-0000000000a8|true|picking_in_progress',
  'S4: an open support seat keeps the order');
select is(pg_temp.reopen(:seatL, :oPend), 'ok', 'S5: reopening, from a support seat, an order whose picker has an invitation not yet accepted');
select is(
  pg_temp.pick_state(:oPend) || ' '
  || (select string_agg(a.metadata->>'acting_as_platform', ',') from public.audit_logs a
       where a.event = 'order.picking_released' and a.metadata->>'entity_id' = 'd0521000-0000-0000-0000-000000000106'),
  'none|none|false|picking_in_progress true',
  'S6: an invitation not yet accepted counts as gone, and a release made from a support seat is marked acting_as_platform');

-- ══ N. No picker at all ════════════════════════════════════════════════════
select is(pg_temp.reopen(:mgr, :oNone), 'ok', 'N1: a manager reopens an order that has no picker');
select is(
  pg_temp.pick_state(:oNone) || ' ' || pg_temp.releases(:oNone)::text,
  'none|none|false|picking_in_progress 0',
  'N2: it is back in picking with no picker, as before, and records no release');

-- ══ D. A caller who may not reopen is refused as before ════════════════════
select is(
  pg_temp.reopen(:other, :oDeny),
  '42501||forbidden',
  'D1: a staff picker without the approve permission is refused: 42501 forbidden');
select is(
  pg_temp.reopen(:appr, :oDeny),
  '42501|warehouse_write|forbidden',
  'D2: an approver with no write access to the order''s warehouse is refused: 42501 forbidden, hint warehouse_write');
select is(
  pg_temp.reopen(:ownB, :oDeny),
  'P0002||order_request_not_found',
  'D3: a member of another organization is answered as for an order that does not exist');
select is(
  pg_temp.reopen(:gone, :oDeny),
  'P0002||order_request_not_found',
  'D4: the removed picker is answered the same way');
select is(
  pg_temp.reopen(:mgr, :oDeny, '   '),
  'P0001||reopen_reason_required',
  'D5: a manager with a blank reason is refused');
select is(
  pg_temp.pick_state(:oDeny) || ' ' || pg_temp.releases(:oDeny)::text,
  'd0521000-0000-0000-0000-0000000000a3|d0521000-0000-0000-0000-0000000000a3|true|picking_complete 0',
  'D6: every refusal leaves the order as it was and records no release');

-- ══ Q (second half). A removed picker and real stock in one call ═══════════
select is(
  pg_temp.pick_state(:oStock) || ' ' || pg_temp.reopen(:mgr, :oStock),
  'd0521000-0000-0000-0000-0000000000a3|d0521000-0000-0000-0000-0000000000a3|true|picking_complete ok',
  'Q3: the picked order still names the removed picker, and a manager reopens it');
select is(
  pg_temp.stock_state(),
  '10|10|true:4|4',
  'Q4: the four units are back (on-hand 10, none in Staging), the hold is active again and the picked quantity is kept for the recount');
select is(
  (select count(*)::text || '|' || coalesce(sum(m.quantity_change), 0)::int::text || '|'
          || count(*) filter (where m.reference_type = 'order_request'
                                and m.reference_id = 'd0521000-0000-0000-0000-000000000109'
                                and m.user_id = 'd0521000-0000-0000-0000-0000000000a1')::text
     from public.stock_movements m
    where m.item_id = :item2 and m.reason like 'Reopen picking (order_request %'),
  '1|4|1',
  'Q5: one reopen movement of +4, by the caller, linked to the order');
select is(
  pg_temp.pick_state(:oStock) || ' ' || pg_temp.releases(:oStock)::text,
  'none|none|false|picking_in_progress 1',
  'Q6: the order is back in picking with no picker and no claim, and one release row is recorded');
select is(
  pg_temp.reopen(:mgr, :oStock) || ' ' || pg_temp.stock_state() || ' ' || pg_temp.releases(:oStock)::text
  || ' ' || (select count(*)::text from public.stock_movements m
              where m.item_id = :item2 and m.reason like 'Reopen picking (order_request %'),
  'P0001||invalid_status_transition 10|10|true:4|4 1 1',
  'Q7: a second reopen is refused and nothing moves again: the units came back once');

-- ══ P. The function ════════════════════════════════════════════════════════
select is(
  (select pg_get_function_identity_arguments(p.oid) || '|' || pg_get_function_result(p.oid) || '|' || l.lanname || '|'
          || p.provolatile::text || '|' || p.prosecdef::text || '|' || pg_get_userbyid(p.proowner) || '|'
          || coalesce(array_to_string(p.proconfig, ';'), '') || '|'
          || (select string_agg(g.v, ',' order by g.v)
                from (select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
                             || ':' || a.privilege_type as v
                        from aclexplode(p.proacl) a) g)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('public.reopen_picking(uuid,text)')),
  'p_id uuid, p_reason text|order_requests|plpgsql|v|true|postgres|search_path=public, extensions|'
  || 'authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE',
  'P1: same arguments and result, volatile, SECURITY DEFINER, owned by postgres, search_path public, extensions, EXECUTE to authenticated and service_role only');
select is(
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'reopen_picking'),
  1::bigint,
  'P2: there is one reopen_picking');
select is(
  (select md5(regexp_replace(p.prosrc, '  -- 0521 begin.*  -- 0521 end\n\n', ''))
          || '|' || (md5(p.prosrc) <> '83afabedd62b92a87569d1fd31dbdeb6')::text
          || '|' || ((length(p.prosrc) - length(replace(p.prosrc, '-- 0521 begin', ''))) / length('-- 0521 begin'))::text
     from pg_proc p where p.oid = to_regprocedure('public.reopen_picking(uuid,text)')),
  '83afabedd62b92a87569d1fd31dbdeb6|true|1',
  'P3: the body holds this migration''s block once, and taking it out gives the body it replaced exactly (every check on the caller is unchanged)');
select ok(
  (select d like '%keeps the picker only while that person is still an accepted member of the order''s organization%'
          and d like '%its movements carry reference_type order_request and the order id%'
          and d like '%only with write access to the order''s warehouse%'
          and d not like '%preserves quantity_picked + assigned_picker_id%'
     from obj_description(to_regprocedure('public.reopen_picking(uuid,text)'), 'pg_proc') d),
  'P4: the comment states the picker rule and keeps what it said about movements and warehouse access');

select * from finish();
rollback;
