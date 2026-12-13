-- supabase/tests/0506_retry_keys_read_by_managers.test.sql
-- pgTAP proof for 0506 (docket S104): an organization's retry-key rows
-- (idempotency_keys) are read through the Data API by its managers, admins
-- and owner only; staff and viewers read none, a member of another
-- organization reads none, and nobody signed out reads any. The four
-- functions that read the table as the caller (two in public, two in ledger)
-- already require a manager, and the definer functions read it as their
-- owner, so no app flow changes. R1 holds 0506's preflight to every schema
-- such a reader lives in.
-- Made-up data only; namespace 50600000; begin/rollback.

begin;

select plan(11);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.idempotency_keys'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA '\'50600000-0000-0000-0000-00000000000a\''
\set orgB '\'50600000-0000-0000-0000-00000000000b\''
\set own  '\'50600000-0000-0000-0000-0000000000a1\''
\set mgr  '\'50600000-0000-0000-0000-0000000000a2\''
\set stf  '\'50600000-0000-0000-0000-0000000000a3\''
\set vwr  '\'50600000-0000-0000-0000-0000000000a4\''
\set mgB  '\'50600000-0000-0000-0000-0000000000a5\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 's104-own@s104.test', '{}'::jsonb),
  (:mgr, 's104-mgr@s104.test', '{}'::jsonb),
  (:stf, 's104-stf@s104.test', '{}'::jsonb),
  (:vwr, 's104-vwr@s104.test', '{}'::jsonb),
  (:mgB, 's104-mgb@s104.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'S104 Org A', 's104-org-a'),
  (:orgB, 'S104 Org B', 's104-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner',   now()),
  (:orgA, :mgr, 'manager', now()),
  (:orgA, :stf, 'staff',   now()),
  (:orgA, :vwr, 'viewer',  now()),
  (:orgB, :mgB, 'manager', now());
insert into public.idempotency_keys (organization_id, scope, key, request_hash, status) values
  (:orgA, 's104.test', 'k1', 'h1', 'completed'),
  (:orgA, 's104.test', 'k2', 'h2', 'in_progress'),
  (:orgB, 's104.test', 'k3', 'h3', 'completed');

-- The rows of orgA and orgB p_uid reads (role p_role), as 'A/B'.
create function pg_temp.reads(p_uid uuid, p_role text default 'authenticated') returns text language plpgsql as $$
declare v_out text;
begin
  begin
    perform set_config('request.jwt.claims',
                       case when p_uid is null then json_build_object('role', p_role)::text
                            else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
    perform set_config('role', p_role, true);
    select (select count(*) from public.idempotency_keys where organization_id = '50600000-0000-0000-0000-00000000000a')::text
           || '/' ||
           (select count(*) from public.idempotency_keys where organization_id = '50600000-0000-0000-0000-00000000000b')::text
      into v_out;
    raise exception using errcode = 'XX104', message = v_out;
  exception
    when sqlstate 'XX104' then null;
    when others then v_out := sqlstate || '|' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v_out;
end $$;

select is(pg_temp.reads(:stf), '0/0', 'K1: staff read none of their organization''s retry keys');
select is(pg_temp.reads(:vwr), '0/0', 'K2: viewers read none');
select is(pg_temp.reads(:own), '2/0', 'K3: control: the owner reads their organization''s, not another''s');
select is(pg_temp.reads(:mgr), '2/0', 'K4: control: a manager reads their organization''s');
select is(pg_temp.reads(:mgB), '0/1', 'K5: control: a manager of another organization reads only theirs');
select is(pg_temp.reads(null, 'anon'), '42501|permission denied for table idempotency_keys',
          'K6: control: signed out, the table is not readable at all');

select is(
  (select polname || '|' || polcmd::text || '|' || polroles::regrole[]::text || '|' || pg_get_expr(polqual, polrelid)
     from pg_policy where polrelid = 'public.idempotency_keys'::regclass and polname = 'idempotency_keys_select'),
  'idempotency_keys_select|r|{authenticated}|( SELECT has_org_role(idempotency_keys.organization_id, ''manager''::text) AS has_org_role)',
  'S1: the read rule: signed-in managers and above of the row''s organization');
select is(
  (select string_agg(polname, ',' order by polname) from pg_policy where polrelid = 'public.idempotency_keys'::regclass),
  'idempotency_keys_select,idempotency_keys_write',
  'S2: control: the table keeps its two rules');
select is(
  (select array_agg(a::text order by a::text) from pg_class c, unnest(c.relacl) a where c.oid = 'public.idempotency_keys'::regclass)::text,
  '{authenticated=arw/postgres,postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres}',
  'S3: control: table privileges unchanged');

-- K7: the form ledger.post_receipt_v2 reads keys in (FOR UPDATE) also needs
-- the write rule (managers), so a staff member's locking read finds none.
create function pg_temp.locking_reads(p_uid uuid) returns text language plpgsql as $$
declare v_out text;
begin
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    select count(*)::text into v_out
      from (select 1 from public.idempotency_keys
             where organization_id = '50600000-0000-0000-0000-00000000000a' for update) x;
    raise exception using errcode = 'XX104', message = v_out;
  exception
    when sqlstate 'XX104' then null;
    when others then v_out := sqlstate || '|' || sqlerrm;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v_out;
end $$;
select is(pg_temp.locking_reads(:stf) || '/' || pg_temp.locking_reads(:mgr), '0/2',
          'K7: a locking read (the receipt function''s form) finds no key for staff, all of them for a manager');

-- R1: every function outside the system schemas whose body names the table
-- and runs as the caller is one of the four 0506's preflight pins (public and
-- ledger; same bodies). A caller-run reader in another schema, or a changed
-- body, fails here.
select is(
  (select string_agg(n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')|' || md5(p.prosrc),
                     E'\n' order by n.nspname, p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
      and p.prosrc ~* 'idempotency_keys' and not p.prosecdef
      and p.proname not in ('tg_idempotency_keys_guard')),
  -- Re-pinned by 0525 (was 52aa3248): the kit body gained the staff hand-out
  -- path. Its own key statements still run for managers and above only; below
  -- manager it reads and writes the key through the ledger.kit_hand_out_key*
  -- helpers (SECURITY DEFINER, so not on this list), and the table's two rules
  -- are untouched (0525 K3).
  'ledger.distribute_bundle(p_bundle_id uuid, p_quantity numeric, p_warehouse_id uuid, p_allow_shortage boolean, p_schedule_event_id uuid, p_notes text, p_idempotency_key text)|d4886f04884f1c51e5979987bc381226' || E'\n' ||
  'ledger.post_receipt_v2(p_purchase_order_id uuid, p_warehouse_id uuid, p_lines jsonb, p_idempotency_key text, p_request_hash text, p_notes text)|43d8753704c547012befef950747b965' || E'\n' ||
  'public.draft_order_shortfall_pos(p_order_id uuid, p_lines jsonb, p_idempotency_key text)|7434557682c40aa984ef27d90fa77e22' || E'\n' ||
  -- Added by 0536: the filtered count start reads its own key row as the
  -- caller, after the start floors (a manager, who reads key rows, 0506).
  'public.start_filtered_cycle_count(p_org uuid, p_warehouse_id uuid, p_types text, p_below numeric, p_notes text, p_idempotency_key text)|1ec98e360a33ec3796091c2e0ed0f208' || E'\n' ||
  'public.start_targeted_recount(p_org uuid, p_occurrence_ids uuid[], p_item_ids uuid[], p_notes text, p_idempotency_key text)|5096548529d92d7a7e8aec2b4791e305',
  'R1: the caller-run readers of the table are the four 0506 pins (two in public, two in ledger) and the 0536 filtered count start');

select * from finish();
rollback;
