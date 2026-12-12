-- supabase/tests/0552_return_links_expire_after_90_days.test.sql
-- Proves migration 0552 (a return link expires 90 days after it was issued).
--
-- A requester's return code opens its order while it is live: issued on or
-- after 2026-09-21 00:00 UTC and either less than 90 days ago or with a return
-- on the order open (requested, approved, received). A code with no stamp is
-- judged by its order's completed_at, else its row's created_at. A code that
-- is not live opens nothing; the mint replaces it; a new-link request issues
-- the new code once.
--
-- PART C  (C1-C3)    The column, the table's posture, the functions' posture.
-- PART L  (L1-L12)   The lookup against dates that hold on any day the suite
--                    runs: a code live today, one with a return open, the
--                    cutoff beating an open return, unknown and null.
-- PART H  (H1-H9)    The rule itself with a fixed clock (the helper's last
--                    argument): 89 days 23 hours, exactly 90 days, each return
--                    status, the cutoff, the stamp against the order's date.
-- PART E  (E1-E10)   The mint: stamps what it mints, keeps a live code,
--                    replaces a code that is not live, moves the legacy code,
--                    fills a row that has only a signature token.
-- PART F  (F1-F6)    The reader for links handed out: never mints, rotates
--                    only a code that is not live.
-- PART R  (R1-R8)    The new-link request: names the order for any code,
--                    replaces a code that is not live once, answers a live
--                    code unchanged, one answer for unknown.
-- PART G  (G1-G3)    Grants: service_role only; the helper nobody.
-- PART K  (K1-K3)    Kept working: rows are not rewritten by a read; the live
--                    codes still open their orders; nothing is backfilled.
-- PART P  (P0-P10)   The migration's own preflight and post-check, replayed
--                    from the statements the CLI recorded.
--
-- Fixtures as the test superuser; calls as service_role, authenticated and anon
-- through pg_temp.call_as. Namespace 05520000. Run via `supabase test db`
-- after `supabase db reset`.

begin;
select plan(69);

\set orgA   '\'05520000-0000-4000-8000-00000000000a\''
\set own    '\'05520000-0000-4000-8000-0000000000a0\''
\set req    '\'05520000-0000-4000-8000-0000000000a2\''
\set whA    '\'05520000-0000-4000-8000-0000000000d1\''

\set oIn    '\'05520000-0000-4000-8000-000000000101\''
\set oOld   '\'05520000-0000-4000-8000-000000000104\''
\set oRq    '\'05520000-0000-4000-8000-000000000105\''
\set oAp    '\'05520000-0000-4000-8000-000000000106\''
\set oRc    '\'05520000-0000-4000-8000-000000000107\''
\set oCl    '\'05520000-0000-4000-8000-000000000108\''
\set oDn    '\'05520000-0000-4000-8000-000000000109\''
\set oCa    '\'05520000-0000-4000-8000-00000000010a\''
\set oStNew '\'05520000-0000-4000-8000-00000000010b\''
\set oStOld '\'05520000-0000-4000-8000-00000000010c\''
\set oNoDt  '\'05520000-0000-4000-8000-00000000010d\''
\set oCutO  '\'05520000-0000-4000-8000-00000000010e\''
\set oCutI  '\'05520000-0000-4000-8000-00000000010f\''
\set oNoRow '\'05520000-0000-4000-8000-000000000110\''
\set oSig   '\'05520000-0000-4000-8000-000000000111\''
\set oLeg   '\'05520000-0000-4000-8000-000000000112\''
\set oRenO  '\'05520000-0000-4000-8000-000000000113\''
\set oRenL  '\'05520000-0000-4000-8000-000000000114\''
\set oFrO   '\'05520000-0000-4000-8000-000000000115\''
\set oMint  '\'05520000-0000-4000-8000-000000000116\''
\set oSig2  '\'05520000-0000-4000-8000-000000000117\''

\set cIn    '\'05520000-0000-4000-8000-0000000002a1\''
\set cOld   '\'05520000-0000-4000-8000-0000000002a4\''
\set cRq    '\'05520000-0000-4000-8000-0000000002a5\''
\set cAp    '\'05520000-0000-4000-8000-0000000002a6\''
\set cRc    '\'05520000-0000-4000-8000-0000000002a7\''
\set cCl    '\'05520000-0000-4000-8000-0000000002a8\''
\set cDn    '\'05520000-0000-4000-8000-0000000002a9\''
\set cCa    '\'05520000-0000-4000-8000-0000000002aa\''
\set cStNew '\'05520000-0000-4000-8000-0000000002ab\''
\set cStOld '\'05520000-0000-4000-8000-0000000002ac\''
\set cNoDt  '\'05520000-0000-4000-8000-0000000002ad\''
\set cCutO  '\'05520000-0000-4000-8000-0000000002ae\''
\set cCutI  '\'05520000-0000-4000-8000-0000000002af\''
\set cRenO  '\'05520000-0000-4000-8000-0000000002b3\''
\set cRenL  '\'05520000-0000-4000-8000-0000000002b4\''
\set cFrO   '\'05520000-0000-4000-8000-0000000002b5\''
\set cLeg   '\'05520000-0000-4000-8000-0000000002b2\''
\set cNone  '\'05520000-0000-4000-8000-0000000002ff\''

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, '0552-own@test.local', '{}'::jsonb),
  (:req, '0552-req@test.local', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values (:orgA, '0552 Links A', '0552-links-a');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner', now()), (:orgA, :req, 'staff', now());
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, '0552 Main', 'WH-0552A', 'active');

-- Orders, completed at the dates the cases need (the superuser writes them).
-- Dates that must hold on any day the suite runs sit before 2026-09-21 (never
-- live) or within a month of now (live until the 90 days pass); the boundary
-- cases use the rule's own clock argument (PART H).
insert into public.order_requests
  (id, organization_id, warehouse_id, status, source, requester_user_id, fulfillment_type,
   approved_by, approved_at, signed_at, completed_at, return_token) values
  (:oIn,    :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now() - interval '30 days', null),
  (:oOld,   :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oRq,    :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oAp,    :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oRc,    :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oCl,    :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oDn,    :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oCa,    :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oStNew, :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oStOld, :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now(), null),
  (:oNoDt,  :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), null, null),
  (:oCutO,  :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now(), null),
  (:oCutI,  :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now(), null),
  (:oNoRow, :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now(), null),
  (:oSig,   :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now(), null),
  (:oSig2,  :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now(), null),
  (:oLeg,   :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now(), :cLeg),
  (:oRenO,  :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oRenL,  :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now() - interval '10 days', null),
  (:oFrO,   :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), timestamptz '2026-06-01 00:00:00+00', null),
  (:oMint,  :orgA, :whA, 'completed', 'internal', :req, 'pickup', :own, now(), now(), now(), null);

-- Codes with no stamp (a code issued before 0552), then the stamped ones.
insert into public.order_request_secrets (order_request_id, organization_id, return_token) values
  (:oIn, :orgA, :cIn), (:oOld, :orgA, :cOld), (:oCl, :orgA, :cCl), (:oDn, :orgA, :cDn),
  (:oCa, :orgA, :cCa), (:oRenO, :orgA, :cRenO), (:oRenL, :orgA, :cRenL), (:oFrO, :orgA, :cFrO);
insert into public.order_request_secrets (order_request_id, organization_id, return_token, return_token_issued_at) values
  (:oRq,    :orgA, :cRq,    timestamptz '2026-09-21 00:00:00+00'),
  (:oAp,    :orgA, :cAp,    timestamptz '2026-09-21 00:00:00+00'),
  (:oRc,    :orgA, :cRc,    timestamptz '2026-09-21 00:00:00+00'),
  (:oStNew, :orgA, :cStNew, now() - interval '1 day'),
  (:oStOld, :orgA, :cStOld, now() - interval '100 days'),
  (:oCutO,  :orgA, :cCutO,  timestamptz '2026-09-20 23:59:59+00'),
  (:oCutI,  :orgA, :cCutI,  timestamptz '2026-09-21 00:00:00+00');
-- No completion date: the row's own date decides.
insert into public.order_request_secrets (order_request_id, organization_id, return_token, created_at) values
  (:oNoDt, :orgA, :cNoDt, now() - interval '100 days');
-- Rows that hold only a signature token.
insert into public.order_request_secrets (order_request_id, organization_id, signature_token) values
  (:oSig, :orgA, repeat('e', 64)), (:oSig2, :orgA, repeat('f', 64));

-- Returns on the old orders.
insert into public.returns (id, organization_id, order_request_id, status) values
  ('05520000-0000-4000-8000-000000000501', :orgA, :oRq, 'requested'),
  ('05520000-0000-4000-8000-000000000502', :orgA, :oAp, 'approved'),
  ('05520000-0000-4000-8000-000000000503', :orgA, :oRc, 'received'),
  ('05520000-0000-4000-8000-000000000504', :orgA, :oCl, 'closed'),
  ('05520000-0000-4000-8000-000000000505', :orgA, :oDn, 'denied'),
  ('05520000-0000-4000-8000-000000000506', :orgA, :oCa, 'cancelled'),
  ('05520000-0000-4000-8000-000000000507', :orgA, :oCutO, 'requested'),
  ('05520000-0000-4000-8000-000000000508', :orgA, :oCutI, 'requested'),
  ('05520000-0000-4000-8000-000000000509', :orgA, :oFrO, 'closed');

-- ══ Helpers ═══════════════════════════════════════════════════════════════
create function pg_temp.hint(p_hint text) returns text language sql immutable as $$
  select case when p_hint is null or p_hint = ''
                or p_hint like 'Grant the required privileges to the current role with:%'
              then '-' else p_hint end
$$;
-- A call as p_as (kept): the answer as text ('null' for NULL), or '<sqlstate>:<hint or ->:<message>'.
create function pg_temp.call_as(p_as text, p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_as, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
  exception when others then
    perform set_config('role', 'none', true);
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
    return v_state || ':' || pg_temp.hint(v_hint) || ':' || v_msg;
  end;
  return coalesce(v, 'null');
end $$;
create function pg_temp.svc(p_sql text) returns text language sql as $$
  select pg_temp.call_as('service_role', null, p_sql)
$$;
-- What the lookup answers for a code.
create function pg_temp.look(p_code uuid) returns text language sql as $$
  select pg_temp.svc(format('select public.order_id_for_return_token(%L)::text', p_code))
$$;
create function pg_temp.stamp(p_order uuid) returns timestamptz language sql as $$
  select s.return_token_issued_at from public.order_request_secrets s where s.order_request_id = p_order
$$;
create function pg_temp.code(p_order uuid) returns text language sql as $$
  select coalesce(s.return_token::text, 'null') from public.order_request_secrets s where s.order_request_id = p_order
$$;
-- The statements the CLI recorded for a migration version that contain p_tag.
create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_version text, p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;
-- A recorded block run again after p_prep, ALWAYS undone: 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0552', p_tag);
    raise exception using errcode = 'XX552', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX552' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;
-- The database as it was before 0552: the old two function bodies back, the
-- new functions and the column gone.
create function pg_temp.pre_state() returns text language sql as $outer$
  select $x$
    drop function public.order_return_token_fresh(uuid);
    drop function public.order_id_for_any_return_token(uuid);
    drop function public.order_return_link_renew(uuid);
    create or replace function public.order_return_token_ensure(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_org    uuid;
  v_legacy uuid;
  v_tok    uuid;
begin
  select o.organization_id, o.return_token into v_org, v_legacy
    from public.order_requests o
   where o.id = p_order_id;
  if v_org is null then
    return null;
  end if;

  -- Never rotates: an existing side token wins; else the token already in
  -- the order column (it may be in someone's inbox) moves over unchanged;
  -- else a new one. Two concurrent calls: the second waits on the first's
  -- row, then takes the ON CONFLICT branch and returns the same token.
  insert into public.order_request_secrets (order_request_id, organization_id, return_token)
  values (p_order_id, v_org, coalesce(v_legacy, gen_random_uuid()))
  on conflict (order_request_id) do update
    set return_token = coalesce(public.order_request_secrets.return_token, excluded.return_token),
        updated_at   = now()
  returning return_token into v_tok;

  return v_tok;
end;
$$;
    create or replace function public.order_id_for_return_token(p_token uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_order uuid;
begin
  if p_token is null then
    return null;
  end if;
  select s.order_request_id into v_order
    from public.order_request_secrets s
   where s.return_token = p_token;
  return v_order;
end;
$$;
    drop function public._return_link_live(uuid, timestamptz, timestamptz, timestamptz);
    alter table public.order_request_secrets drop column return_token_issued_at
  $x$
$outer$;

-- ══ C. Posture ════════════════════════════════════════════════════════════
select is(
  (select a.atttypid::regtype::text || ',' || a.attnotnull::text || ',' || a.atthasdef::text
     from pg_attribute a
    where a.attrelid = 'public.order_request_secrets'::regclass and a.attname = 'return_token_issued_at'),
  'timestamp with time zone,false,false',
  'C1 the column is nullable timestamptz with no default'
);
select is(
  (select c.relrowsecurity::text || ',' || (select count(*) from pg_policy p where p.polrelid = c.oid)::text
          || ',' || has_table_privilege('service_role', c.oid, 'select, insert, update, delete')::text
          || ',' || has_table_privilege('anon', c.oid, 'select')::text
          || ',' || has_table_privilege('authenticated', c.oid, 'select')::text
     from pg_class c where c.oid = 'public.order_request_secrets'::regclass),
  'true,0,true,false,false',
  'C2 the table keeps RLS on, no policy, the four privileges for service_role and none for anon or authenticated'
);
select is(
  (select string_agg(p.proname || '|' || p.prosecdef::text || '|' || pg_get_userbyid(p.proowner) || '|'
                     || coalesce(array_to_string(p.proconfig, ';'), ''), E'\n' order by p.proname)
     from pg_proc p
    where p.oid in ('public._return_link_live(uuid,timestamptz,timestamptz,timestamptz)'::regprocedure,
                    'public.order_return_token_ensure(uuid)'::regprocedure,
                    'public.order_return_token_fresh(uuid)'::regprocedure,
                    'public.order_id_for_return_token(uuid)'::regprocedure,
                    'public.order_id_for_any_return_token(uuid)'::regprocedure,
                    'public.order_return_link_renew(uuid)'::regprocedure)),
  '_return_link_live|true|postgres|search_path=public, pg_temp' || E'\n'
  || 'order_id_for_any_return_token|true|postgres|search_path=public, pg_temp' || E'\n'
  || 'order_id_for_return_token|true|postgres|search_path=public, pg_temp' || E'\n'
  || 'order_return_link_renew|true|postgres|search_path=public, pg_temp;lock_timeout=5s' || E'\n'
  || 'order_return_token_ensure|true|postgres|search_path=public, pg_temp;lock_timeout=5s' || E'\n'
  || 'order_return_token_fresh|true|postgres|search_path=public, pg_temp;lock_timeout=5s',
  'C3 six functions, all SECURITY DEFINER, owned by postgres, search_path pinned (lock_timeout on the three that write)'
);

-- ══ L. The lookup (dates that hold on any day) ════════════════════════════
select is(pg_temp.look(:cIn), :oIn::text, 'L1 a code with no stamp whose order was completed 30 days ago opens its order');
select is(pg_temp.look(:cStNew), :oStNew::text, 'L2 a stamp of yesterday beats an order completed long ago');
select is(pg_temp.look(:cOld), 'null', 'L3 a code with no stamp whose order was completed before 2026-09-21 opens nothing');
select is(pg_temp.look(:cRq), :oRq::text, 'L4 issued 2026-09-21 with a requested return open: opens');
select is(pg_temp.look(:cAp), :oAp::text, 'L5 issued 2026-09-21 with an approved return open: opens');
select is(pg_temp.look(:cRc), :oRc::text, 'L6 issued 2026-09-21 with a received return open: opens');
select is(
  pg_temp.look(:cCl) || ',' || pg_temp.look(:cDn) || ',' || pg_temp.look(:cCa),
  'null,null,null',
  'L7 issued before 2026-09-21 with its only return closed, denied or cancelled: opens nothing'
);
select is(pg_temp.look(:cStOld), 'null', 'L8 a stamp of 100 days ago beats an order completed today');
select is(pg_temp.look(:cNoDt), 'null', 'L9 no stamp and no completion date: the row''s own date (100 days ago) decides');
select is(pg_temp.look(:cCutO), 'null', 'L10 issued 2026-09-20 23:59:59 UTC: opens nothing even with a return open');
select is(pg_temp.look(:cCutI), :oCutI::text, 'L11 issued 2026-09-21 00:00:00 UTC with a return open: opens');
select is(
  pg_temp.look(:cNone) || ',' || pg_temp.svc('select public.order_id_for_return_token(null)::text') || ',' || pg_temp.look(:cLeg),
  'null,null,null',
  'L12 an unknown code, a null code, and a code held only in the order column open nothing'
);

-- ══ H. The rule with a fixed clock ════════════════════════════════════════
-- Called as the superuser (owner of the helper): the fourth argument is the
-- clock, so the 90 days are tested on the day, whatever day the suite runs.
create function pg_temp.live(p_order uuid, p_issued text, p_created text, p_now text) returns text language sql as $$
  select public._return_link_live(p_order, p_issued::timestamptz, p_created::timestamptz, p_now::timestamptz)::text
$$;
select is(
  pg_temp.live(:oIn, '2026-12-01 01:00:00+00', null, '2027-03-01 00:00:00+00'),
  'true',
  'H1 89 days 23 hours after the issue, no return open: live'
);
select is(
  pg_temp.live(:oIn, '2026-12-01 00:00:01+00', null, '2027-03-01 00:00:00+00') || ','
  || pg_temp.live(:oIn, '2026-12-01 00:00:00+00', null, '2027-03-01 00:00:00+00') || ','
  || pg_temp.live(:oIn, '2026-11-30 23:59:59+00', null, '2027-03-01 00:00:00+00'),
  'true,false,false',
  'H2 one second short of 90 days: live; exactly 90 days: not live; one second past: not live'
);
select is(
  pg_temp.live(:oRq, '2026-09-21 00:00:00+00', null, '2027-03-01 00:00:00+00') || ','
  || pg_temp.live(:oAp, '2026-09-21 00:00:00+00', null, '2027-03-01 00:00:00+00') || ','
  || pg_temp.live(:oRc, '2026-09-21 00:00:00+00', null, '2027-03-01 00:00:00+00'),
  'true,true,true',
  'H3 160 days after the issue with a requested, an approved or a received return open: live'
);
select is(
  pg_temp.live(:oCl, '2026-09-21 00:00:00+00', null, '2027-03-01 00:00:00+00') || ','
  || pg_temp.live(:oDn, '2026-09-21 00:00:00+00', null, '2027-03-01 00:00:00+00') || ','
  || pg_temp.live(:oCa, '2026-09-21 00:00:00+00', null, '2027-03-01 00:00:00+00') || ','
  || pg_temp.live(:oIn, '2026-09-21 00:00:00+00', null, '2027-03-01 00:00:00+00'),
  'false,false,false,false',
  'H4 160 days after the issue with its only return closed, denied or cancelled, or with none: not live'
);
select is(
  pg_temp.live(:oRq, '2026-09-20 23:59:59+00', null, '2026-10-01 00:00:00+00') || ','
  || pg_temp.live(:oIn, '2026-09-20 23:59:59+00', null, '2026-10-01 00:00:00+00') || ','
  || pg_temp.live(:oIn, '2026-09-21 00:00:00+00', null, '2026-10-01 00:00:00+00'),
  'false,false,true',
  'H5 issued one second before 2026-09-21: not live even with a return open (and with none); at 2026-09-21 00:00:00: live'
);
select is(
  pg_temp.live(:oIn, null, null, ((select completed_at from public.order_requests where id = :oIn) + interval '89 days 23 hours')::text) || ','
  || pg_temp.live(:oIn, null, null, ((select completed_at from public.order_requests where id = :oIn) + interval '90 days')::text),
  'true,false',
  'H6 no stamp: the order''s completion time is the issue time'
);
select is(
  pg_temp.live(:oNoDt, null, '2026-10-01 00:00:00+00', '2026-12-29 23:59:59+00') || ','
  || pg_temp.live(:oNoDt, null, '2026-10-01 00:00:00+00', '2026-12-30 00:00:00+00'),
  'true,false',
  'H7 no stamp and no completion time: the row''s creation time is the issue time'
);
select is(
  pg_temp.live(:oStNew, '2027-02-28 00:00:00+00', null, '2027-03-01 00:00:00+00') || ','
  || pg_temp.live(:oIn, '2026-11-21 00:00:00+00', null, '2027-03-01 00:00:00+00'),
  'true,false',
  'H8 the stamp beats the order''s completion time (an old order with a new stamp: live; a new order with an old stamp: not)'
);
select is(
  pg_temp.live('05520000-0000-4000-8000-0000000000ee', '2027-02-28 00:00:00+00', '2027-02-28 00:00:00+00', '2027-03-01 00:00:00+00'),
  'false',
  'H9 an order that does not exist: not live'
);
-- ══ E. The mint ═══════════════════════════════════════════════════════════
create temp table e_mint as
select pg_temp.svc(format('select public.order_return_token_ensure(%L)::text', :oMint)) as tok;
select is(
  (select (tok ~ '^[0-9a-f-]{36}$')::text from e_mint) || ',' || (pg_temp.code(:oMint) = (select tok from e_mint))::text
  || ',' || (pg_temp.stamp(:oMint) >= now() - interval '1 minute' and pg_temp.stamp(:oMint) <= now())::text,
  'true,true,true',
  'E1 an order with no code gets one, stored, stamped now'
);
select is(
  pg_temp.svc(format('select public.order_return_token_ensure(%L)::text', :oMint)) = (select tok from e_mint),
  true,
  'E2 asking again returns the same live code'
);
select is(
  pg_temp.svc(format('select public.order_return_token_ensure(%L)::text', :oIn)),
  :cIn::text,
  'E3 a live code with no stamp is returned unchanged'
);
select is(pg_temp.stamp(:oIn)::text, null, 'E3b and it is not stamped by being asked for');
create temp table e_old as
select pg_temp.svc(format('select public.order_return_token_ensure(%L)::text', :oOld)) as tok;
select is(
  (select (tok <> :cOld::text)::text from e_old) || ',' || (pg_temp.code(:oOld) = (select tok from e_old))::text
  || ',' || (pg_temp.stamp(:oOld) >= now() - interval '1 minute')::text
  || ',' || pg_temp.look(:cOld) || ',' || (pg_temp.look((select tok::uuid from e_old)) = :oOld::text)::text,
  'true,true,true,null,true',
  'E4 a code that is not live is replaced by a new one, stamped now; the old one opens nothing, the new one opens the order'
);
select is(
  pg_temp.svc(format('select public.order_return_token_ensure(%L)::text', :oRq)),
  :cRq::text,
  'E5 a code issued 2026-09-21 with a return open is kept'
);
select is(
  pg_temp.svc(format('select public.order_return_token_ensure(%L)::text', :oLeg)),
  :cLeg::text,
  'E6 the code held in the order column moves to the side table unchanged, stamped'
);
select is(
  (pg_temp.code(:oLeg) = :cLeg::text)::text || ',' || (pg_temp.stamp(:oLeg) is not null)::text,
  'true,true',
  'E6b and the side row holds it'
);
create temp table e_sig as
select pg_temp.svc(format('select public.order_return_token_ensure(%L)::text', :oSig)) as tok;
select is(
  (select (tok ~ '^[0-9a-f-]{36}$')::text from e_sig) || ',' || (pg_temp.code(:oSig) = (select tok from e_sig))::text
  || ',' || (select (s.signature_token = repeat('e', 64))::text from public.order_request_secrets s where s.order_request_id = :oSig),
  'true,true,true',
  'E7 a row that holds only a signature token gets a return code and keeps its signature token'
);
select is(
  pg_temp.svc($q$select coalesce(public.order_return_token_ensure('05520000-0000-4000-8000-0000000000ee')::text, 'null')$q$),
  'null',
  'E8 an unknown order answers null'
);
select is(
  (select count(*) from public.order_request_secrets where order_request_id = '05520000-0000-4000-8000-0000000000ee')::text,
  '0',
  'E9 and writes no row'
);

create temp table e_cl as
select pg_temp.svc(format('select public.order_return_token_ensure(%L)::text', :oCl)) as tok;
select is(
  (select (tok <> :cCl::text)::text from e_cl) || ',' || pg_temp.look(:cCl) || ',' || (pg_temp.look((select tok::uuid from e_cl)) = :oCl::text)::text,
  'true,null,true',
  'E10 a code that is not live with its only return closed is replaced; the old one opens nothing, the new one opens the order'
);

-- ══ F. The reader for links handed out ════════════════════════════════════
select is(
  pg_temp.svc(format('select coalesce(public.order_return_token_fresh(%L)::text, %L)', :oNoRow, 'null'))
  || ',' || (select count(*) from public.order_request_secrets where order_request_id = :oNoRow)::text,
  'null,0',
  'F1 an order with no row: null, and no row is written'
);
select is(
  pg_temp.svc(format('select coalesce(public.order_return_token_fresh(%L)::text, %L)', '05520000-0000-4000-8000-000000000117', 'null')),
  'null',
  'F2 an unknown order: null'
);
select is(
  pg_temp.svc(format('select public.order_return_token_fresh(%L)::text', :oRenL)),
  :cRenL::text,
  'F3 a live code is returned unchanged'
);
create temp table f_old as
select pg_temp.svc(format('select public.order_return_token_fresh(%L)::text', :oFrO)) as tok;
select is(
  (select (tok <> :cFrO::text)::text from f_old) || ',' || pg_temp.look(:cFrO)
  || ',' || (pg_temp.look((select tok::uuid from f_old)) = :oFrO::text)::text,
  'true,null,true',
  'F4 a code that is not live (its only return closed) is replaced; the old one opens nothing, the new one opens the order'
);
select is(
  pg_temp.svc(format('select coalesce(public.order_return_token_fresh(%L)::text, %L)', :oSig2, 'null'))
  || ',' || (select coalesce(s.return_token::text, 'none') from public.order_request_secrets s where s.order_request_id = :oSig2),
  'null,none',
  'F5 a row that holds only a signature token: null, and no code is written'
);
select is(
  pg_temp.svc(format('select coalesce(public.order_return_token_fresh(%L)::text, %L)', :oStNew, 'null')),
  :cStNew::text,
  'F6 a stamped live code is returned unchanged'
);

-- ══ R. The new-link request ═══════════════════════════════════════════════
select is(
  pg_temp.svc(format('select public.order_id_for_any_return_token(%L)::text', :cRenO)),
  :oRenO::text,
  'R1 the order of a code that is not live is named'
);
select is(
  pg_temp.svc(format('select public.order_id_for_any_return_token(%L)::text', :cRenL)),
  :oRenL::text,
  'R2 the order of a live code is named'
);
select is(
  pg_temp.svc(format('select public.order_id_for_any_return_token(%L)::text', :cNone))
  || ',' || pg_temp.svc('select public.order_id_for_any_return_token(null)::text'),
  'null,null',
  'R3 an unknown code and a null code name nothing'
);
create temp table r_new as
select pg_temp.svc(format('select public.order_return_link_renew(%L)::text', :cRenO)) as tok;
select is(
  (select (tok <> :cRenO::text)::text from r_new) || ',' || (pg_temp.code(:oRenO) = (select tok from r_new))::text
  || ',' || (pg_temp.stamp(:oRenO) >= now() - interval '1 minute')::text,
  'true,true,true',
  'R4 a code that is not live is replaced by a new one, stamped now'
);
select is(
  pg_temp.look(:cRenO) || ',' || (pg_temp.look((select tok::uuid from r_new)) = :oRenO::text)::text,
  'null,true',
  'R5 the old code opens nothing; the new one opens the order'
);
select is(
  pg_temp.svc(format('select coalesce(public.order_return_link_renew(%L)::text, %L)', :cRenO, 'null')),
  'null',
  'R6 the old code asks once: asking again with it answers null'
);
select is(
  pg_temp.svc(format('select public.order_return_link_renew(%L)::text', :cRenL)) || ',' || pg_temp.code(:oRenL),
  :cRenL::text || ',' || :cRenL::text,
  'R7 a live code is answered unchanged and not replaced'
);
select is(
  pg_temp.svc(format('select coalesce(public.order_return_link_renew(%L)::text, %L)', :cNone, 'null'))
  || ',' || pg_temp.svc('select coalesce(public.order_return_link_renew(null)::text, ''null'')'),
  'null,null',
  'R8 an unknown code and a null code: null, nothing written'
);

-- ══ G. Grants ═════════════════════════════════════════════════════════════
select is(
  (select string_agg(f || ':' || has_function_privilege('service_role', f, 'execute')::text
                       || has_function_privilege('authenticated', f, 'execute')::text
                       || has_function_privilege('anon', f, 'execute')::text
                       || (exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                    where p.oid = f::regprocedure and a.grantee = 0))::text,
                     ',' order by f)
     from unnest(array['public.order_return_token_ensure(uuid)', 'public.order_return_token_fresh(uuid)',
                       'public.order_id_for_return_token(uuid)', 'public.order_id_for_any_return_token(uuid)',
                       'public.order_return_link_renew(uuid)', 'public._return_link_live(uuid,timestamptz,timestamptz,timestamptz)']) f),
  'public._return_link_live(uuid,timestamptz,timestamptz,timestamptz):falsefalsefalsefalse,'
  || 'public.order_id_for_any_return_token(uuid):truefalsefalsefalse,'
  || 'public.order_id_for_return_token(uuid):truefalsefalsefalse,'
  || 'public.order_return_link_renew(uuid):truefalsefalsefalse,'
  || 'public.order_return_token_ensure(uuid):truefalsefalsefalse,'
  || 'public.order_return_token_fresh(uuid):truefalsefalsefalse',
  'G1 service_role runs the five; nobody runs the helper; authenticated, anon and PUBLIC run none'
);
select is(
  pg_temp.call_as('authenticated', :req::uuid, format('select public.order_id_for_return_token(%L)::text', :cIn))
  || ' / ' || pg_temp.call_as('anon', null, format('select public.order_return_link_renew(%L)::text', :cRenL))
  || ' / ' || pg_temp.call_as('authenticated', :req::uuid, format('select public.order_return_token_fresh(%L)::text', :oRenL))
  || ' / ' || pg_temp.call_as('anon', null, format('select public.order_id_for_any_return_token(%L)::text', :cIn))
  || ' / ' || pg_temp.call_as('authenticated', :req::uuid, format('select public.order_return_token_ensure(%L)::text', :oRenL)),
  '42501:-:permission denied for function order_id_for_return_token / 42501:-:permission denied for function order_return_link_renew / '
  || '42501:-:permission denied for function order_return_token_fresh / 42501:-:permission denied for function order_id_for_any_return_token / '
  || '42501:-:permission denied for function order_return_token_ensure',
  'G2 a member and anon are refused by every function'
);
select is(
  pg_temp.call_as('service_role', null, format('select public._return_link_live(%L, now(), now(), now())::text', :oIn)),
  '42501:-:permission denied for function _return_link_live',
  'G3 even service_role cannot run the helper'
);

-- ══ K. Kept working ═══════════════════════════════════════════════════════
select is(
  (select count(*) from public.order_request_secrets s
    where s.order_request_id in (:oIn, :oStNew, :oRq, :oRenL) and s.updated_at <> s.created_at)::text,
  '0',
  'K1 reading or asking for a live code (lookup, any-lookup, fresh, renew) writes nothing to its row'
);
select is(
  (select count(*) from public.order_request_secrets s
    where s.order_request_id in (:oIn, :oDn, :oCa, :oRenL) and s.return_token_issued_at is not null)::text,
  '0',
  'K2 codes issued before the change keep a null stamp (nothing is backfilled)'
);
select is(
  pg_temp.look(:cIn) || ',' || pg_temp.look(:cStNew),
  :oIn::text || ',' || :oStNew::text,
  'K3 the live codes still open their orders'
);

-- ══ P. The migration's own blocks, replayed ═══════════════════════════════
select is(
  pg_temp.mig_count('0552', '$pre552$')::text || '/' || pg_temp.mig_count('0552', '$lock552$')::text || '/' || pg_temp.mig_count('0552', '$post552$')::text,
  '1/1/1',
  'P0 the CLI recorded the preflight, the lock prelude and the post-check once each'
);
select is(
  pg_temp.try_block('$pre552$', null),
  '55000:s24_preflight:order_request_secrets.columns drifted, order_request_secrets.return_token_issued_at exists, public._return_link_live(uuid,timestamptz,timestamptz,timestamptz) exists, public.order_id_for_any_return_token(uuid) exists, public.order_id_for_return_token(uuid) drifted, public.order_return_link_renew(uuid) exists, public.order_return_token_ensure(uuid) drifted, public.order_return_token_fresh(uuid) exists',
  'P1 a second run refuses (preflight)'
);
select is(pg_temp.try_block('$pre552$', pg_temp.pre_state()), 'ok', 'P2 the preflight passes on the state before 0552');
select is(
  pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;create or replace function public.order_id_for_return_token(p_token uuid) returns uuid language sql stable security definer set search_path = public, pg_temp as $f$ select null::uuid $f$$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;alter function public.order_return_token_ensure(uuid) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;alter function public.order_return_token_ensure(uuid) set lock_timeout = '9s'$x$),
  '55000:s24_preflight:public.order_id_for_return_token(uuid) drifted / 55000:s24_preflight:public.order_return_token_ensure(uuid) drifted / 55000:s24_preflight:public.order_return_token_ensure(uuid) drifted',
  'P3 a changed body, security mode or setting of either function is named and refused'
);
select is(
  pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;grant execute on function public.order_id_for_return_token(uuid) to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;grant execute on function public.order_return_token_ensure(uuid) to public$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;revoke execute on function public.order_id_for_return_token(uuid) from service_role$x$),
  '55000:s24_preflight:public.order_id_for_return_token(uuid).privileges drifted / 55000:s24_preflight:public.order_return_token_ensure(uuid).privileges drifted / 55000:s24_preflight:public.order_id_for_return_token(uuid).privileges drifted',
  'P4 an execute grant to authenticated or PUBLIC, or one service_role lost, is refused'
);
select is(
  pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;create policy p_probe on public.order_request_secrets for select to authenticated using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;alter table public.order_request_secrets disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;create trigger t_probe before update on public.order_request_secrets for each row execute function public.tg_ledger_only_guard()$x$),
  '55000:s24_preflight:order_request_secrets.rls drifted / 55000:s24_preflight:order_request_secrets.rls drifted / 55000:s24_preflight:order_request_secrets.triggers drifted',
  'P5 a policy, RLS off or a trigger on the table is refused'
);
select is(
  pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;grant select on public.order_request_secrets to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;revoke update on public.order_request_secrets from service_role$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;grant insert on public.order_request_secrets to anon$x$),
  '55000:s24_preflight:order_request_secrets.privileges drifted / 55000:s24_preflight:order_request_secrets.privileges drifted / 55000:s24_preflight:order_request_secrets.privileges drifted',
  'P6 a table privilege for authenticated or anon, or one service_role lost, is refused'
);
select is(
  pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;alter table public.order_request_secrets add column extra text$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;alter table public.order_request_secrets drop column updated_at$x$)
  || ' / ' || pg_temp.try_block('$pre552$', pg_temp.pre_state() || $x$;create function public.order_return_link_renew(uuid) returns uuid language sql as 'select null::uuid'$x$),
  '55000:s24_preflight:order_request_secrets.columns drifted / 55000:s24_preflight:order_request_secrets.columns drifted / 55000:s24_preflight:public.order_return_link_renew(uuid) exists',
  'P7 an extra or missing column, or a new name already taken, is refused'
);
select is(pg_temp.try_block('$post552$', null), 'ok', 'P8 the post-check passes on the state after 0552');
select is(
  pg_temp.try_block('$post552$', $x$grant execute on function public._return_link_live(uuid, timestamptz, timestamptz, timestamptz) to authenticated$x$)
  || ' / ' || pg_temp.try_block('$post552$', $x$revoke execute on function public.order_return_link_renew(uuid) from service_role$x$)
  || ' / ' || pg_temp.try_block('$post552$', $x$alter function public.order_id_for_return_token(uuid) set lock_timeout = '1s'$x$)
  || ' / ' || pg_temp.try_block('$post552$', $x$alter function public.order_return_token_fresh(uuid) security invoker$x$)
  || ' / ' || pg_temp.try_block('$post552$', $x$grant execute on function public.order_id_for_any_return_token(uuid) to public$x$),
  '55000:s24_postcheck:public._return_link_live(uuid,timestamptz,timestamptz,timestamptz).privileges drifted / 55000:s24_postcheck:public.order_return_link_renew(uuid).privileges drifted / '
  || '55000:s24_postcheck:public.order_id_for_return_token(uuid) drifted / 55000:s24_postcheck:public.order_return_token_fresh(uuid) drifted / '
  || '55000:s24_postcheck:public.order_id_for_any_return_token(uuid).privileges drifted',
  'P9 the post-check names a grant or a setting that drifted'
);
select is(
  pg_temp.try_block('$post552$', $x$alter table public.order_request_secrets drop column return_token_issued_at$x$),
  '55000:s24_postcheck:order_request_secrets.return_token_issued_at drifted',
  'P10 the post-check names the missing column'
);

select is(
  pg_temp.try_block('$post552$', $x$create or replace function public._return_link_live(p_order_id uuid, p_issued_at timestamptz, p_created_at timestamptz, p_now timestamptz) returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $f$ begin return true; end $f$$x$),
  '55000:s24_postcheck:public._return_link_live(uuid,timestamptz,timestamptz,timestamptz) drifted',
  'P11 the post-check names a changed function body'
);
select is(
  (position('lock table only public.order_request_secrets in access exclusive mode nowait' in pg_temp.mig('0552', '$lock552$')) > 0)::text
  || '/' || (position('lock_not_available' in pg_temp.mig('0552', '$lock552$')) > 0)::text,
  'true/true',
  'P12 the recorded lock prelude takes the table lock with NOWAIT and retries on lock_not_available'
);

select * from finish();
rollback;
