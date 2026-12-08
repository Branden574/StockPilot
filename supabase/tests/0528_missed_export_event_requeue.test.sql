-- supabase/tests/0528_missed_export_event_requeue.test.sql
-- An export event the web app could not record is noted by the member whose
-- action it was, and recorded later by the service role, once, for up to 24
-- hours (0528, docket B85).
--
-- S.  Shape: the table is the service role's to read and nobody's to write
--     (S1, S2); who executes the three functions (S3); the three bodies are
--     this file's (S4); no trigger on any table names the noted rows or
--     either function, so nothing is noted or recorded by a write to a
--     purchase order, a receipt, a return or an order (S5).
-- N.  Noting. The member whose action it was notes a purchase order they
--     ordered (N1, N2), once (N3). Refused with 42501: a caller who is not
--     signed in, the service role (N4); another member of the same
--     organization who holds the permission but did not order it (N5); a
--     member of another organization (N6), and a member of two
--     organizations for a record of the one their request does not run in
--     (N6b); the member who ordered it but no
--     longer holds purchase_orders:manage (N7); a member without write
--     access to the destination's warehouse (N8); a topic the function does
--     not know and a record that does not exist (N9). Not accepted, nothing
--     written: ordered 24 hours and a minute ago, a draft, a cancelled
--     order, and an order that reached expected_inbound without ever being
--     ordered (N10). A receipt, a staff return and a closed return are noted
--     by their member (N11); a requester's return is not accepted and a
--     return somebody else closed is refused (N12). A member cannot read or
--     write the table (N13).
-- Q.  Recording. Refused with 42501 for a signed-in member, the anon key and
--     a session with no claim (Q1). The service role records a noted event
--     once, with the app's key, topic, aggregate type and the payload given
--     (Q2, Q3); a second call does nothing (Q4). Noted 23 hours 59 minutes
--     ago: recorded; 24 hours 1 minute ago: marked expired, nothing
--     recorded (Q5). Cancelled since it was noted: nothing recorded (Q6). An
--     event whose key is there already (the app's own write succeeded later)
--     is not recorded twice (Q7). No payload object: nothing done, still
--     pending (Q8). An unknown row: not_found (Q9). A receipt and a closed
--     return are recorded with their aggregate types (Q10). A reversed
--     receipt is not recorded (Q11). The rows of a deleted organization go
--     with it (Q12).
--
-- Every call as an API role runs inside a subtransaction (the role and the
-- claims are set with set_config there); kept calls reset them before
-- returning. begin/rollback: nothing leaks. Made-up data only.
-- Namespace 05280000.

begin;

select plan(38);

\set orgA '\'05280000-0000-0000-0000-00000000000a\''
\set orgB '\'05280000-0000-0000-0000-00000000000b\''
\set orgC '\'05280000-0000-0000-0000-00000000000c\''

-- Personas: 01 owner of A, 02 manager of A (the actor), 03 manager of A (not
-- the actor), 04 manager of B, 05 staff of A granted purchase_orders:manage
-- and assigned to warehouse 1 only, 06 manager of A whose
-- purchase_orders:manage was taken away.
\set p01 '\'05280000-0000-0000-0000-000000000101\''
\set p02 '\'05280000-0000-0000-0000-000000000102\''
\set p03 '\'05280000-0000-0000-0000-000000000103\''
\set p04 '\'05280000-0000-0000-0000-000000000104\''
\set p05 '\'05280000-0000-0000-0000-000000000105\''
\set p06 '\'05280000-0000-0000-0000-000000000106\''

\set wh1 '\'05280000-0000-0000-0000-0000000000f1\''
\set wh2 '\'05280000-0000-0000-0000-0000000000f2\''
\set loc1 '\'05280000-0000-0000-0000-0000000000e1\''
\set loc2 '\'05280000-0000-0000-0000-0000000000e2\''

-- Purchase orders of A, by what the test does with them.
\set poNow   '\'05280000-0000-0000-0000-000000000201\''
\set poOld   '\'05280000-0000-0000-0000-000000000202\''
\set poDraft '\'05280000-0000-0000-0000-000000000203\''
\set poCanc  '\'05280000-0000-0000-0000-000000000204\''
\set poImp   '\'05280000-0000-0000-0000-000000000205\''
\set poNoPerm '\'05280000-0000-0000-0000-000000000206\''
\set poWh1   '\'05280000-0000-0000-0000-000000000207\''
\set poWh2   '\'05280000-0000-0000-0000-000000000208\''
\set po2359  '\'05280000-0000-0000-0000-000000000209\''
\set po2401  '\'05280000-0000-0000-0000-00000000020a\''
\set poLater '\'05280000-0000-0000-0000-00000000020b\''
\set poThere '\'05280000-0000-0000-0000-00000000020c\''
\set poNoPay '\'05280000-0000-0000-0000-00000000020d\''
\set poB     '\'05280000-0000-0000-0000-00000000020e\''
\set poC     '\'05280000-0000-0000-0000-00000000020f\''

\set rc1 '\'05280000-0000-0000-0000-000000000301\''
\set rc2 '\'05280000-0000-0000-0000-000000000302\''
\set ord1 '\'05280000-0000-0000-0000-000000000401\''
\set rtNew '\'05280000-0000-0000-0000-000000000501\''
\set rtClosed '\'05280000-0000-0000-0000-000000000502\''
\set rtReq '\'05280000-0000-0000-0000-000000000503\''
\set rtOther '\'05280000-0000-0000-0000-000000000504\''

insert into auth.users (id, email, raw_user_meta_data)
  select ('05280000-0000-0000-0000-0000000001' || lpad(g::text, 2, '0'))::uuid,
         'person' || g || '@b85.example.com', '{}'::jsonb
    from generate_series(1, 6) g;
insert into public.organizations (id, name, slug) values
  (:orgA, 'B85 Org A', 'b85-org-a'),
  (:orgB, 'B85 Org B', 'b85-org-b'),
  (:orgC, 'B85 Org C', 'b85-org-c');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :p01, 'owner',   now()),
  (:orgA, :p02, 'manager', now()),
  (:orgA, :p03, 'manager', now()),
  (:orgB, :p04, 'manager', now()),
  (:orgA, :p05, 'staff',   now()),
  (:orgA, :p06, 'manager', now()),
  (:orgC, :p01, 'owner',   now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:wh1, :orgA, 'B85 One', 'B85-WH1', 'active'),
  (:wh2, :orgA, 'B85 Two', 'B85-WH2', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :p05, :wh1, true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :p05, 'purchase_orders:manage', true),
  (:orgA, :p05, 'purchase_orders:read', true),
  (:orgA, :p06, 'purchase_orders:manage', false);
insert into public.locations (id, organization_id, warehouse_id, name, type, kind) values
  (:loc1, :orgA, :wh1, 'B85 Bin 1', 'bin', null),
  (:loc2, :orgA, :wh2, 'B85 Bin 2', 'bin', null);

insert into public.purchase_orders
  (id, organization_id, po_number, status, ordered_at, updated_by, destination_location_id) values
  (:poNow,    :orgA, 'B85-PO-01', 'ordered',          now(),                                   :p02, null),
  (:poOld,    :orgA, 'B85-PO-02', 'ordered',          now() - interval '24 hours 1 minute',    :p02, null),
  (:poDraft,  :orgA, 'B85-PO-03', 'draft',            null,                                    :p02, null),
  (:poCanc,   :orgA, 'B85-PO-04', 'cancelled',        now(),                                   :p02, null),
  (:poImp,    :orgA, 'B85-PO-05', 'expected_inbound', null,                                    :p02, null),
  (:poNoPerm, :orgA, 'B85-PO-06', 'ordered',          now(),                                   :p06, null),
  (:poWh1,    :orgA, 'B85-PO-07', 'ordered',          now(),                                   :p05, :loc1),
  (:poWh2,    :orgA, 'B85-PO-08', 'ordered',          now(),                                   :p05, :loc2),
  (:po2359,   :orgA, 'B85-PO-09', 'ordered',          now(),                                   :p02, null),
  (:po2401,   :orgA, 'B85-PO-10', 'ordered',          now(),                                   :p02, null),
  (:poLater,  :orgA, 'B85-PO-11', 'partially_received', now(),                                 :p02, null),
  (:poThere,  :orgA, 'B85-PO-12', 'ordered',          now(),                                   :p02, null),
  (:poNoPay,  :orgA, 'B85-PO-13', 'received',         now(),                                   :p02, null),
  (:poB,      :orgB, 'B85-PO-14', 'ordered',          now(),                                   :p04, null),
  (:poC,      :orgC, 'B85-PO-15', 'ordered',          now(),                                   :p01, null);

insert into public.receipts
  (id, organization_id, purchase_order_id, warehouse_id, receipt_number, status, received_by, immutable_hash) values
  (:rc1, :orgA, :poNow, :wh1, 'B85-R-1', 'posted', :p02, 'b85-hash-1'),
  (:rc2, :orgA, :poNow, :wh1, 'B85-R-2', 'posted', :p02, 'b85-hash-2');

insert into public.order_requests
  (id, organization_id, warehouse_id, status, source, requester_user_id, fulfillment_type) values
  (:ord1, :orgA, :wh1, 'completed', 'internal', :p02, 'pickup');
insert into public.returns
  (id, organization_id, order_request_id, status, source, requested_by, closed_by, closed_at) values
  (:rtNew,    :orgA, :ord1, 'requested', 'internal',  :p02, null, null),
  (:rtClosed, :orgA, :ord1, 'closed',    'internal',  :p03, :p02, now()),
  (:rtReq,    :orgA, :ord1, 'requested', 'requester', :p02, null, null),
  (:rtOther,  :orgA, :ord1, 'closed',    'internal',  :p03, :p03, now());

-- == Helpers ===============================================================
-- p_sql (one value) run as p_role with p_sub as the signed-in subject (null:
-- none, as PostgREST sends the service role's or the anon key), or as the
-- superuser with no claim at all when p_role is null. Returns the value
-- ('null' for none) or 'ERR:<SQLSTATE>'. Undone unless p_keep; when kept,
-- the role and the claims are reset before returning.
create function pg_temp.call(p_role text, p_sub uuid, p_sql text, p_keep boolean default false)
returns text language plpgsql as $$
declare v text; v_state text; v_out text;
begin
  begin
    perform set_config('request.jwt.claims',
                       case when p_role is null then ''
                            when p_sub is null then json_build_object('role', p_role)::text
                            else json_build_object('sub', p_sub, 'role', p_role)::text end,
                       true);
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', coalesce(p_role, ''), true);
    if p_role is not null then
      perform set_config('role', p_role, true);
    end if;
    begin
      execute p_sql into v;
      v_out := coalesce(v, 'null');
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
      v_out := 'ERR:' || v_state;
    end;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
    if not p_keep then
      raise exception using errcode = 'XX528', message = 'undo';
    end if;
  exception when sqlstate 'XX528' then
    null;
  end;
  return v_out;
end $$;

-- As the web helper calls it: the organization the request runs in (A unless
-- p_org names another), the topic and the record's id.
create function pg_temp.note_q(p_topic text, p_id uuid, p_org uuid default '05280000-0000-0000-0000-00000000000a')
returns text language sql immutable as $$
  select format('select public.note_missed_export_event(p_org_id => %L, p_topic => %L, p_aggregate_id => %L)',
                p_org, p_topic, p_id)
$$;
-- The member notes (kept), as the web helper calls it.
create function pg_temp.note(p_sub uuid, p_topic text, p_id uuid, p_org uuid default '05280000-0000-0000-0000-00000000000a')
returns text language sql as $$
  select pg_temp.call('authenticated', p_sub, pg_temp.note_q(p_topic, p_id, p_org), true)
$$;
-- The noted row's id for an event (null when there is none).
create function pg_temp.mid(p_topic text, p_id uuid) returns uuid language sql as $$
  select m.id from public.missed_export_events m where m.topic = p_topic and m.aggregate_id = p_id
$$;
create function pg_temp.queue_q(p_mid uuid, p_payload jsonb) returns text language sql immutable as $$
  select format('select public.queue_missed_export_event(p_id => %L, p_payload => %s)', p_mid,
                coalesce(quote_literal(p_payload) || '::jsonb', 'null::jsonb'))
$$;
-- The service role settles a noted event (kept), as the cron calls it.
create function pg_temp.queue(p_topic text, p_id uuid, p_payload jsonb) returns text language sql as $$
  select pg_temp.call('service_role', null, pg_temp.queue_q(pg_temp.mid(p_topic, p_id), p_payload), true)
$$;
-- The export queue's rows for an event: 'count|topic|aggregate_type|key|payload' of the first.
create function pg_temp.events(p_topic text, p_id uuid) returns text language sql as $$
  select count(*) || coalesce('|' || min(e.topic) || '|' || min(e.aggregate_type) || '|' || min(e.dedupe_key)
                              || '|' || min(e.payload::text), '')
    from public.outbox_events e
   where e.aggregate_id = p_id and e.topic = p_topic
$$;
create function pg_temp.state(p_topic text, p_id uuid) returns text language sql as $$
  select coalesce((select m.status || '|' || (m.settled_at is not null)::text
                     from public.missed_export_events m
                    where m.topic = p_topic and m.aggregate_id = p_id), 'none')
$$;

-- == S. Shape ==============================================================
select is(
  (select c.relrowsecurity::text || '|' || (select count(*) from pg_policy p where p.polrelid = c.oid)
          || '|' || (select count(*) from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal)
     from pg_class c where c.oid = to_regclass('public.missed_export_events')),
  'true|0|0',
  'S1: missed_export_events has row security on, no policy and no trigger');

select is(
  (select string_agg(g.r || ':' || coalesce((select string_agg(x.p, ',' order by x.n)
                                               from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
                                                                 'REFERENCES', 'TRIGGER']) with ordinality x(p, n)
                                              where has_table_privilege(g.r, 'public.missed_export_events', x.p)), '-'),
                     ' ' order by g.r)
     from unnest(array['anon', 'authenticated', 'service_role']) g(r)),
  'anon:- authenticated:- service_role:SELECT',
  'S2: anon and authenticated hold nothing on the table; the service role holds SELECT alone');

select is(
  (select string_agg(f.sig || '=' || coalesce((select string_agg(g.r, ',' order by g.r)
                                                 from unnest(array['anon', 'authenticated', 'service_role']) g(r)
                                                where has_function_privilege(g.r, f.sig, 'execute')), '-'),
                     ' ' order by f.sig)
     from unnest(array['public._missed_export_event_publishable(uuid,text,uuid)',
                       'public.note_missed_export_event(uuid,text,uuid)',
                       'public.queue_missed_export_event(uuid,jsonb)']) f(sig)),
  'public._missed_export_event_publishable(uuid,text,uuid)=- '
  'public.note_missed_export_event(uuid,text,uuid)=authenticated '
  'public.queue_missed_export_event(uuid,jsonb)=service_role',
  'S3: only a signed-in member notes, only the service role records, and no API role executes the state rule');

select is(
  (select string_agg(p.proname || ':' || md5(p.prosrc) || ':' || p.prosecdef::text, ' ' order by p.proname)
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('_missed_export_event_publishable', 'note_missed_export_event', 'queue_missed_export_event')),
  '_missed_export_event_publishable:b7ac4b1a142eba1e290b7352c3874f39:false '
  'note_missed_export_event:c9c7eeb35e75f3f71341ecf34a6fe6c2:true '
  'queue_missed_export_event:e5f4e6c85a114bc62ec4122deb4ad15a:true',
  'S4: the three function bodies are 0528''s');

select is(
  (select count(*)::int
     from pg_trigger t
     join pg_proc p on p.oid = t.tgfoid
    where not t.tgisinternal
      and p.prosrc ~* 'missed_export_event'),
  0,
  'S5: no trigger on any table names the noted rows or either function: nothing is noted or recorded by a write to a record');

-- == N. Noting =============================================================
select is(pg_temp.note(:p02, 'purchase_order.ordered', :poNow), 'noted',
  'N1: the member who ordered a purchase order notes its missed event');
select is(
  (select m.organization_id::text || '|' || m.status || '|' || (m.missed_at = po.ordered_at)::text || '|' || m.noted_by::text
          || '|' || (m.settled_at is null)::text
     from public.missed_export_events m join public.purchase_orders po on po.id = m.aggregate_id
    where m.id = pg_temp.mid('purchase_order.ordered', :poNow)),
  '05280000-0000-0000-0000-00000000000a|pending|true|05280000-0000-0000-0000-000000000102|true',
  'N2: the row is pending, in the record''s organization, dated when the order was ordered, and names the member');
select is(pg_temp.note(:p02, 'purchase_order.ordered', :poNow) || '|'
          || (select count(*) from public.missed_export_events m where m.aggregate_id = :poNow),
  'already_noted|1',
  'N3: noting it again adds nothing');

select is(pg_temp.call('anon', null, pg_temp.note_q('purchase_order.ordered', :po2359)) || ' '
          || pg_temp.call('service_role', null, pg_temp.note_q('purchase_order.ordered', :po2359)) || ' '
          || pg_temp.call(null, null, pg_temp.note_q('purchase_order.ordered', :po2359)),
  'ERR:42501 ERR:42501 ERR:42501',
  'N4: the anon key, the service role and a session with no claim cannot note an event');
select is(pg_temp.call('authenticated', :p03, pg_temp.note_q('purchase_order.ordered', :po2359)) || ' '
          || pg_temp.call('authenticated', :p01, pg_temp.note_q('purchase_order.ordered', :po2359)),
  'ERR:42501 ERR:42501',
  'N5: a manager and the owner of the same organization who did not order it are refused');
select is(pg_temp.call('authenticated', :p04, pg_temp.note_q('purchase_order.ordered', :po2359)) || ' '
          || pg_temp.call('authenticated', :p04, pg_temp.note_q('purchase_order.ordered', :po2359, :orgB)) || ' '
          || pg_temp.call('authenticated', :p02, pg_temp.note_q('purchase_order.ordered', :poB)) || ' '
          || pg_temp.call('authenticated', :p02, pg_temp.note_q('purchase_order.ordered', :poB, :orgB)) || ' '
          || pg_temp.call('authenticated', :p04, pg_temp.note_q('purchase_order.ordered', :poB, :orgB)),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 noted',
  'N6: a member of another organization is refused, whichever organization the call names; that organization''s own member notes its own');
select is(pg_temp.call('authenticated', :p01, pg_temp.note_q('purchase_order.ordered', :poC)) || ' '
          || pg_temp.call('authenticated', :p01, pg_temp.note_q('purchase_order.ordered', :poC, null)),
  'ERR:42501 ERR:42501',
  'N6b: a member of two organizations cannot note a record of one from a request that runs in the other, or with no organization');
select is(pg_temp.call('authenticated', :p06, pg_temp.note_q('purchase_order.ordered', :poNoPerm)),
  'ERR:42501',
  'N7: the member who ordered it but no longer holds purchase_orders:manage is refused');
select is(pg_temp.call('authenticated', :p05, pg_temp.note_q('purchase_order.ordered', :poWh1)) || ' '
          || pg_temp.call('authenticated', :p05, pg_temp.note_q('purchase_order.ordered', :poWh2)),
  'noted ERR:42501',
  'N8: below manager, the destination must be in a warehouse the member may change');
select is(pg_temp.call('authenticated', :p02, pg_temp.note_q('order.problem', :poNow)) || ' '
          || pg_temp.call('authenticated', :p02, pg_temp.note_q('public_request.created', :poNow)) || ' '
          || pg_temp.call('authenticated', :p02, pg_temp.note_q('purchase_order.ordered', '05280000-0000-0000-0000-000000000999')) || ' '
          || pg_temp.call('authenticated', :p02, pg_temp.note_q('receipt.posted', :poNow)) || ' '
          || pg_temp.call('authenticated', :p02, 'select public.note_missed_export_event(''05280000-0000-0000-0000-00000000000a'', null, null)'),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'N9: a topic it does not know, a record that does not exist, a record of another kind and nulls are refused');
select is(pg_temp.note(:p02, 'purchase_order.ordered', :poOld) || ' '
          || pg_temp.note(:p02, 'purchase_order.ordered', :poDraft) || ' '
          || pg_temp.note(:p02, 'purchase_order.ordered', :poCanc) || ' '
          || pg_temp.note(:p02, 'purchase_order.ordered', :poImp) || ' '
          || (select count(*) from public.missed_export_events m
               where m.aggregate_id in (:poOld, :poDraft, :poCanc, :poImp)),
  'not_accepted not_accepted not_accepted not_accepted 0',
  'N10: ordered 24 hours and a minute ago, a draft, a cancelled order and an order never ordered are not accepted, and nothing is written');
select is(pg_temp.note(:p02, 'receipt.posted', :rc1) || ' '
          || pg_temp.note(:p02, 'receipt.posted', :rc2) || ' '
          || pg_temp.note(:p02, 'return.created', :rtNew) || ' '
          || pg_temp.note(:p02, 'return.closed', :rtClosed),
  'noted noted noted noted',
  'N11: a receipt, a staff return and a closed return are noted by the member who received, created or closed them');
select is(pg_temp.note(:p02, 'return.created', :rtReq) || ' '
          || pg_temp.call('authenticated', :p02, pg_temp.note_q('return.closed', :rtOther)) || ' '
          || pg_temp.call('authenticated', :p02, pg_temp.note_q('return.closed', :rtNew)) || ' '
          || pg_temp.call('authenticated', :p05, pg_temp.note_q('receipt.posted', :rc1)),
  'not_accepted ERR:42501 ERR:42501 ERR:42501',
  'N12: a requester''s return is not accepted; a return somebody else closed, one not closed, and somebody else''s receipt are refused');
select is(pg_temp.call('authenticated', :p01, 'select count(*) from public.missed_export_events') || ' '
          || pg_temp.call('authenticated', :p01, format(
               'insert into public.missed_export_events (organization_id, topic, aggregate_id, missed_at) values (%L, %L, %L, now()) returning id',
               :orgA, 'purchase_order.ordered', :po2359)) || ' '
          || pg_temp.call('authenticated', :p01, 'update public.missed_export_events set status = ''pending'' returning id') || ' '
          || pg_temp.call('anon', null, 'select count(*) from public.missed_export_events') || ' '
          || pg_temp.call('service_role', null, format(
               'insert into public.missed_export_events (organization_id, topic, aggregate_id, missed_at) values (%L, %L, %L, now()) returning id',
               :orgA, 'purchase_order.ordered', :po2359)),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'N13: an owner cannot read, insert or update the table, the anon key cannot read it, and the service role cannot write it directly');

-- == Q. Recording ==========================================================
select is(pg_temp.call('authenticated', :p01, pg_temp.queue_q(pg_temp.mid('purchase_order.ordered', :poNow), '{"poId": "x"}')) || ' '
          || pg_temp.call('anon', null, pg_temp.queue_q(pg_temp.mid('purchase_order.ordered', :poNow), '{"poId": "x"}')) || ' '
          || pg_temp.call(null, null, pg_temp.queue_q(pg_temp.mid('purchase_order.ordered', :poNow), '{"poId": "x"}')) || ' '
          || pg_temp.state('purchase_order.ordered', :poNow) || ' ' || pg_temp.events('purchase_order.ordered', :poNow),
  'ERR:42501 ERR:42501 ERR:42501 pending|false 0',
  'Q1: an owner, the anon key and a session with no claim cannot record a noted event; it stays pending');

select is(pg_temp.queue('purchase_order.ordered', :poNow, '{"poId": "05280000-0000-0000-0000-000000000201"}'),
  'queued',
  'Q2: the service role records a noted event');
select is(pg_temp.events('purchase_order.ordered', :poNow) || ' ' || pg_temp.state('purchase_order.ordered', :poNow),
  '1|purchase_order.ordered|purchase_order|purchase_order.ordered:05280000-0000-0000-0000-000000000201'
  '|{"poId": "05280000-0000-0000-0000-000000000201"} queued|true',
  'Q3: one event, with the app''s topic, aggregate type, key and the payload given; the row is settled');
select is(pg_temp.queue('purchase_order.ordered', :poNow, '{"poId": "again"}') || ' '
          || pg_temp.events('purchase_order.ordered', :poNow),
  'settled 1|purchase_order.ordered|purchase_order|purchase_order.ordered:05280000-0000-0000-0000-000000000201'
  '|{"poId": "05280000-0000-0000-0000-000000000201"}',
  'Q4: a second call does nothing: still one event, the first payload');

-- 23 h 59 min and 24 h 1 min: both noted now, then their time moved.
select pg_temp.note(:p02, 'purchase_order.ordered', :po2359), pg_temp.note(:p02, 'purchase_order.ordered', :po2401) \gset n_
update public.missed_export_events set missed_at = now() - interval '23 hours 59 minutes' where aggregate_id = :po2359;
update public.missed_export_events set missed_at = now() - interval '24 hours 1 minute' where aggregate_id = :po2401;
select is(pg_temp.queue('purchase_order.ordered', :po2359, '{"poId": "a"}') || ' '
          || (pg_temp.events('purchase_order.ordered', :po2359) ~ '^1\|')::text || ' '
          || pg_temp.queue('purchase_order.ordered', :po2401, '{"poId": "b"}') || ' '
          || pg_temp.events('purchase_order.ordered', :po2401) || ' '
          || pg_temp.state('purchase_order.ordered', :po2401) || ' '
          || pg_temp.queue('purchase_order.ordered', :po2401, '{"poId": "b"}'),
  'queued true expired 0 expired|true settled',
  'Q5: missed 23 hours 59 minutes ago is recorded; 24 hours 1 minute ago is marked expired, never recorded, and stays so');

-- Cancelled after it was noted.
select pg_temp.note(:p02, 'purchase_order.ordered', :poLater) as later \gset n_
update public.purchase_orders set status = 'cancelled' where id = :poLater;
select is(:'n_later' || ' ' || pg_temp.queue('purchase_order.ordered', :poLater, '{"poId": "c"}') || ' '
          || pg_temp.events('purchase_order.ordered', :poLater) || ' '
          || pg_temp.state('purchase_order.ordered', :poLater),
  'noted not_publishable 0 not_publishable|true',
  'Q6: an order cancelled after its event was noted is not recorded');

-- The app's own write succeeded after the event was noted.
select pg_temp.note(:p02, 'purchase_order.ordered', :poThere) as there \gset n_
select pg_temp.call('service_role', null, format(
  'select public.publish_outbox(%L, %L, %L, %L, %L::jsonb, %L)::text', :orgA, 'purchase_order.ordered', 'purchase_order',
  :poThere, '{"poId": "first"}', 'purchase_order.ordered:05280000-0000-0000-0000-00000000020c'), true) is not null as published \gset n_
select is(pg_temp.queue('purchase_order.ordered', :poThere, '{"poId": "second"}') || ' '
          || pg_temp.events('purchase_order.ordered', :poThere) || ' '
          || pg_temp.state('purchase_order.ordered', :poThere),
  'already_recorded 1|purchase_order.ordered|purchase_order|purchase_order.ordered:05280000-0000-0000-0000-00000000020c'
  '|{"poId": "first"} already_recorded|true',
  'Q7: an event the app recorded itself in the meantime is not recorded twice: one event, the app''s payload');

select pg_temp.note(:p02, 'purchase_order.ordered', :poNoPay) as nopay \gset n_
select is(pg_temp.queue('purchase_order.ordered', :poNoPay, null) || ' '
          || pg_temp.queue('purchase_order.ordered', :poNoPay, '[1]') || ' '
          || pg_temp.queue('purchase_order.ordered', :poNoPay, '"text"') || ' '
          || pg_temp.state('purchase_order.ordered', :poNoPay) || ' '
          || pg_temp.events('purchase_order.ordered', :poNoPay),
  'payload_required payload_required payload_required pending|false 0',
  'Q8: without a payload object nothing is recorded and the row stays pending');
select is(pg_temp.queue('purchase_order.ordered', :poNoPay, '{"poId": "d"}') || ' '
          || pg_temp.call('service_role', null, pg_temp.queue_q('05280000-0000-0000-0000-000000000998', '{"a": 1}')) || ' '
          || pg_temp.call('service_role', null, 'select public.queue_missed_export_event(null, ''{"a": 1}''::jsonb)'),
  'queued not_found not_found',
  'Q9: a received order''s event is still recorded; an unknown row is not_found');

select is(pg_temp.queue('receipt.posted', :rc1, '{"receiptNumber": "B85-R-1"}') || ' '
          || split_part(pg_temp.events('receipt.posted', :rc1), '|', 3) || ' '
          || pg_temp.queue('return.created', :rtNew, '{"returnNumber": null}') || ' '
          || split_part(pg_temp.events('return.created', :rtNew), '|', 3) || ' '
          || pg_temp.queue('return.closed', :rtClosed, '{"lineCount": 0}') || ' '
          || split_part(pg_temp.events('return.closed', :rtClosed), '|', 4),
  'queued receipt queued return queued return.closed:05280000-0000-0000-0000-000000000502',
  'Q10: a receipt and the two return events are recorded with their aggregate types and keys');

update public.receipts set status = 'reversed' where id = :rc2;
select is(pg_temp.queue('receipt.posted', :rc2, '{"receiptNumber": "B85-R-2"}') || ' '
          || pg_temp.events('receipt.posted', :rc2),
  'not_publishable 0',
  'Q11: a receipt reversed after its event was noted is not recorded');

select is(pg_temp.note(:p01, 'purchase_order.ordered', :poC, :orgC), 'noted',
  'Q12a: the owner of a third organization notes its own event');
delete from public.purchase_orders where organization_id = :orgC;
delete from public.organization_members where organization_id = :orgC;
delete from public.organizations where id = :orgC;
select is((select count(*)::int from public.missed_export_events m where m.organization_id = :orgC), 0,
  'Q12b: the noted rows of a deleted organization go with it');

-- The state rule, asked directly (as the owner of the functions).
select is(
  (select string_agg(public._missed_export_event_publishable(x.org, x.topic, x.id)::text, ' ' order by x.n)
     from (values
       (1, :orgA::uuid, 'purchase_order.ordered', :poNow::uuid),
       (2, :orgB::uuid, 'purchase_order.ordered', :poNow::uuid),
       (3, :orgA::uuid, 'purchase_order.ordered', :poImp::uuid),
       (4, :orgA::uuid, 'receipt.posted', :rc1::uuid),
       (5, :orgA::uuid, 'receipt.posted', :rc2::uuid),
       (6, :orgA::uuid, 'return.created', :rtReq::uuid),
       (7, :orgA::uuid, 'return.closed', :rtNew::uuid),
       (8, :orgA::uuid, 'order.problem', :ord1::uuid),
       (9, :orgA::uuid, 'public_request.created', :ord1::uuid)) x(n, org, topic, id)),
  'true false false true false false false false false',
  'R1: the state rule: the record''s own organization only, never an order that was not ordered, a reversed receipt, a requester''s return, an open return or another topic');

-- Every settled row carries its time; every pending one none (the table's own check).
select is(
  (select count(*)::int from public.missed_export_events m where (m.status = 'pending') <> (m.settled_at is null)),
  0,
  'R2: a row is settled exactly when it is not pending');
select throws_ok(
  format($q$insert into public.missed_export_events (organization_id, topic, aggregate_id, missed_at) values (%L, 'order.problem', %L, now())$q$,
         :orgA, :ord1),
  '23514', null,
  'R3: the table itself refuses a topic the functions do not know');
select throws_ok(
  format($q$insert into public.missed_export_events (organization_id, topic, aggregate_id, missed_at) values (%L, 'purchase_order.ordered', %L, now())$q$,
         :orgA, :poNow),
  '23505', null,
  'R4: the table itself holds one row per event');

-- Nothing in the queue that the test did not put there by a recorded event.
select is(
  (select count(*)::int from public.outbox_events e where e.organization_id in (:orgA, :orgB)),
  7,
  'R5: the queue holds exactly the seven events recorded above (six from noted rows, one the app''s own)');
select is(
  (select string_agg(m.status || ':' || m.n, ' ' order by m.status)
     from (select status, count(*) as n from public.missed_export_events
            where organization_id in (:orgA, :orgB) group by status) m),
  'already_recorded:1 expired:1 not_publishable:2 queued:6',
  'R6: every noted row was settled, each in exactly one state');

select * from finish();
rollback;
