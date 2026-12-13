-- supabase/tests/0578_three_actions_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0578: approve_po_import_commit, create_rental and
-- set_user_category_access refuse a session that has not met its account's
-- sign-in factors. Each function starts with
--     if not gate.session_meets_mfa() then
--       raise exception 'Enter your authenticator code to continue.'
--         using errcode = '42501', hint = 'aal2_required';
--     end if;
-- and is otherwise the body the previous migration left (0493, 0524, 0503).
-- Signature, language, SECURITY DEFINER, search_path, owner, comment and
-- grants are unchanged.
--
-- NUMBER: no check reads 0578. The preflight and the post-check are found by
-- their tags ($code_pre$, $code_post$) in the statements the CLI recorded for
-- the migration's name (three_actions_need_the_authenticator_code).
--
-- Run against the state without the migration (head 0572) the behaviour and
-- structure checks fail and the replays report no recorded statement.
--
-- Personas (organization A; every one of the three owners passes every inner
-- check of the three functions):
--   enr     owner with a verified factor        (refused at aal1)
--   nof     owner with no factor                (passes at aal1)
--   unv     owner whose only factor is unverified (passes at aal1)
--   out     not a member of A, with a verified factor
--   vwr     a viewer of A (the category-access target)
-- and the service role, anon, and an authenticated token with no account.
--
-- R.  Behaviour, one call per check, ALWAYS undone (pg_temp.call): the
--     answer is 'ok' (the work was done: the purchase order, the rental, the
--     grant), or ERR:<sqlstate>:<hint>:<message>.
--       R1  enrolled, aal1: refused 42501 aal2_required with the sentence
--       R2  enrolled, no aal claim: the same
--       R3  enrolled, aal2: ok
--       R4  no factor, aal1: ok
--       R5  only an unverified factor, aal1: ok
--       R6  the service role: 42501 'forbidden', no hint (as before)
--       R7  anon (no EXECUTE) and an authenticated token with no account
--       R8  an enrolled outsider at aal1: the code refusal comes first, ahead
--           of the function's own membership answer
-- M.  Mutation: with the added block taken out of each live function
--     (undone), the enrolled aal1 account is no longer refused, so R1 comes
--     from that block.
-- H.  Structure: the three new bodies (md5), each equal to its old body
--     (md5) once the block is taken out, the block first, posture, ACL and
--     comment unchanged, the helper unchanged, one overload each.
-- A.  The migration's own preflight and post-check replayed from the recorded
--     statements: recorded once each; the preflight stops on the migrated
--     state naming each function, passes on the state before, stops for a
--     drifted helper and for another overload; the post-check passes on the
--     migrated state and stops for a body that differs by more than the
--     block, a block that is not first and a widened ACL; the last recorded
--     statement resets lock_timeout.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every call runs through pg_temp.call,
-- which sets the role and the claims with set_config inside a subtransaction
-- and ALWAYS undoes it. Synthetic ids and example.test addresses only.
-- Namespace 05780000. begin/rollback: nothing leaks.

begin;
select plan(41);

\set orgA   '\'05780000-0000-4000-8000-0000000000a0\''
\set enr    '\'05780000-0000-4000-8000-000000000901\''
\set nof    '\'05780000-0000-4000-8000-000000000902\''
\set unv    '\'05780000-0000-4000-8000-000000000903\''
\set out    '\'05780000-0000-4000-8000-000000000904\''
\set vwr    '\'05780000-0000-4000-8000-000000000905\''
\set whA    '\'05780000-0000-4000-8000-0000000001a1\''
\set locA   '\'05780000-0000-4000-8000-0000000002a1\''
\set itPo   '\'05780000-0000-4000-8000-0000000003a1\''
\set itRent '\'05780000-0000-4000-8000-0000000003a2\''
\set supA   '\'05780000-0000-4000-8000-0000000006a1\''
\set impA   '\'05780000-0000-4000-8000-0000000007a1\''
\set impLn  '\'05780000-0000-4000-8000-0000000007b1\''
\set cat1   '\'05780000-0000-4000-8000-0000000008c1\''

-- ── Fixtures (superuser) ────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:enr, 'code-enr@example.test', '{}'::jsonb),
  (:nof, 'code-nof@example.test', '{}'::jsonb),
  (:unv, 'code-unv@example.test', '{}'::jsonb),
  (:out, 'code-out@example.test', '{}'::jsonb),
  (:vwr, 'code-vwr@example.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, phone) values
  ('05780000-0000-4000-8000-000000000a01', :enr, 'code enr',  'totp', 'verified',   now(), now(), null),
  ('05780000-0000-4000-8000-000000000a02', :unv, 'code unv',  'totp', 'unverified', now(), now(), null),
  ('05780000-0000-4000-8000-000000000a03', :out, 'code out',  'totp', 'verified',   now(), now(), null);
insert into public.organizations (id, name, slug) values (:orgA, 'Code Probe A', 'code-probe-a');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :enr, 'owner', now()), (:orgA, :nof, 'owner', now()), (:orgA, :unv, 'owner', now()),
  (:orgA, :vwr, 'viewer', now());
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:orgA, 'purchase_orders', true, 'optional', '{}'::jsonb), (:orgA, 'po_imports', true, 'optional', '{}'::jsonb),
  (:orgA, 'rentals', true, 'optional', '{}'::jsonb)
on conflict (organization_id, module_id) do update set enabled = excluded.enabled, settings = excluded.settings;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'Code Probe WH', 'CODEWH', 'active');
insert into public.locations (id, organization_id, warehouse_id, name, type, kind) values
  (:locA, :orgA, :whA, 'Code Probe Bin', 'bin', null);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:itPo, :orgA, :whA, 'CODE-PO-1', 'Code probe item', 0, 'active', 'none');
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, is_rental, status, item_type) values
  (:itRent, :orgA, :whA, 'CODE-RENT-1', 'Code probe rental', 5, true, 'active', 'asset');
insert into public.suppliers (id, organization_id, name) values (:supA, :orgA, 'Code Probe Supplier');
insert into public.po_imports (id, organization_id, uploaded_by, source_type, file_name, file_mime_type,
                               file_size, storage_path, sha256, status) values
  (:impA, :orgA, :nof, 'pdf', 'import-code.pdf', 'application/pdf', 1, 'org/import-code.pdf', 'sha-0578-a', 'parsed');
insert into public.po_import_lines (id, po_import_id, line_number, line_type, qty_ordered_original, unit_cost, line_total, description) values
  (:impLn, :impA, 1, 'inventory', 2, 5, 10, 'Widget');
insert into public.categories (id, organization_id, name) values (:cat1, :orgA, 'Code Probe Category');

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One call of p_fn (approve | rental | setcat) as p_as, signed in as p_sub
-- (null: no account) with an aal claim (null: none), ALWAYS undone. 'ok' when
-- the work was done (read as the superuser), else ERR:<sqlstate>:<hint>:<message>.
create function pg_temp.call(p_fn text, p_as text, p_sub uuid, p_aal text)
returns text language plpgsql as $f$
declare
  v_claims jsonb := jsonb_build_object('role', p_as);
  v_po uuid; v_res text; v_state text; v_hint text; v_msg text;
begin
  if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
  if p_aal is not null then v_claims := v_claims || jsonb_build_object('aal', p_aal); end if;
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    if p_fn = 'approve' then
      v_po := public.approve_po_import_commit(
        '05780000-0000-4000-8000-0000000007a1', 'PO-0578-IMPORT', '05780000-0000-4000-8000-0000000006a1',
        '05780000-0000-4000-8000-0000000002a1', null, null, null,
        jsonb_build_array(jsonb_build_object('line_id', '05780000-0000-4000-8000-0000000007b1',
                                             'item_id', '05780000-0000-4000-8000-0000000003a1',
                                             'line_type', 'inventory')));
    elsif p_fn = 'rental' then
      perform public.create_rental('05780000-0000-4000-8000-0000000001a1', null, 'Code Probe Borrower', null,
        now() + interval '1 day', null,
        jsonb_build_array(jsonb_build_object('item_id', '05780000-0000-4000-8000-0000000003a2', 'quantity', 1)));
    else
      perform public.set_user_category_access('05780000-0000-4000-8000-0000000000a0',
        '05780000-0000-4000-8000-000000000905', p_sub, array['05780000-0000-4000-8000-0000000008c1']::uuid[]);
    end if;
    perform set_config('role', 'none', true);
    v_res := case p_fn
      when 'approve' then case when exists (select 1 from public.po_imports i
                                              where i.id = '05780000-0000-4000-8000-0000000007a1'
                                                and i.status = 'approved' and i.approved_po_id = v_po) then 'ok' else 'not done' end
      when 'rental'  then case when (select count(*) from public.rentals r
                                      where r.organization_id = '05780000-0000-4000-8000-0000000000a0') = 1 then 'ok' else 'not done' end
      else                case when (select count(*) from public.user_category_assignments g
                                      where g.organization_id = '05780000-0000-4000-8000-0000000000a0'
                                        and g.user_id = '05780000-0000-4000-8000-000000000905') = 1 then 'ok' else 'not done' end
    end;
    raise exception using errcode = 'XX578', message = v_res;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    if v_state = 'XX578' then return v_msg; end if;
    return 'ERR:' || v_state || ':' || coalesce(v_hint, '') || ':' || v_msg;
  end;
end $f$;

-- The same call for the three functions, joined by ' | '.
create function pg_temp.call3(p_as text, p_sub uuid, p_aal text) returns text language sql as $f$
  select pg_temp.call('approve', p_as, p_sub, p_aal) || ' | ' || pg_temp.call('rental', p_as, p_sub, p_aal)
         || ' | ' || pg_temp.call('setcat', p_as, p_sub, p_aal)
$f$;

-- The same three calls, each answer without its message text: ERR:<sqlstate>:<hint>.
create function pg_temp.code1(p text) returns text language sql immutable as $f$
  select case when p like 'ERR:%' then split_part(p, ':', 1) || ':' || split_part(p, ':', 2) || ':' || split_part(p, ':', 3) else p end
$f$;
create function pg_temp.codes3(p_as text, p_sub uuid, p_aal text) returns text language sql as $f$
  select pg_temp.code1(pg_temp.call('approve', p_as, p_sub, p_aal)) || ' | ' || pg_temp.code1(pg_temp.call('rental', p_as, p_sub, p_aal))
         || ' | ' || pg_temp.code1(pg_temp.call('setcat', p_as, p_sub, p_aal))
$f$;

\set refusal 'ERR:42501:aal2_required:Enter your authenticator code to continue.'

-- ── Baseline: nothing there before ─────────────────────────────────────────
select is(
  (select count(*) from public.purchase_orders where organization_id = :orgA)::text || '/'
  || (select count(*) from public.rentals where organization_id = :orgA)::text || '/'
  || (select count(*) from public.user_category_assignments where organization_id = :orgA)::text,
  '0/0/0',
  'F1: organization A holds no purchase order, rental or category grant before the calls');

-- ══ R. Behaviour ═══════════════════════════════════════════════════════════
select is(pg_temp.call('approve', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1a: approve_po_import_commit: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call('rental', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1b: create_rental: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call('setcat', 'authenticated', :enr, 'aal1'), :'refusal',
  'R1c: set_user_category_access: an enrolled account at aal1 is refused 42501 aal2_required with the sentence');
select is(pg_temp.call3('authenticated', :enr, null),
  :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal',
  'R2: an enrolled account whose token has no aal claim counts as aal1: refused by all three');
select is(pg_temp.call3('authenticated', :enr, 'aal2'), 'ok | ok | ok',
  'R3: the same account at aal2 does the work in all three');
select is(pg_temp.call3('authenticated', :nof, 'aal1'), 'ok | ok | ok',
  'R4: an owner with no factor at aal1 does the work in all three');
select is(pg_temp.call3('authenticated', :unv, 'aal1'), 'ok | ok | ok',
  'R5: an owner whose only factor is unverified, at aal1, does the work in all three');
select is(pg_temp.codes3('service_role', null, null),
  'ERR:42501: | ERR:42501: | ERR:42501:',
  'R6a: the service role (no account) reaches each function''s own first check: 42501 with no hint');
select is(pg_temp.call3('service_role', null, null),
  'ERR:42501::forbidden | ERR:42501::forbidden | ERR:42501::forbidden',
  'R6b: and its message is the function''s own: forbidden');
select is(pg_temp.codes3('anon', null, null),
  'ERR:42501: | ERR:42501: | ERR:42501:',
  'R7a: anon holds no EXECUTE: 42501 with no hint, as before');
select is(pg_temp.call3('authenticated', null, 'aal1'),
  'ERR:42501::forbidden | ERR:42501::forbidden | ERR:42501::forbidden',
  'R7b: an authenticated token that carries no account reaches each function''s own check: forbidden, no hint');
select is(pg_temp.call3('authenticated', :out, 'aal1'),
  :'refusal' || ' | ' || :'refusal' || ' | ' || :'refusal',
  'R8: an enrolled account that is not a member, at aal1: the code refusal comes first in all three');
select is(pg_temp.call3('authenticated', :out, 'aal2'),
  'ERR:P0002::po_import_not_found | ERR:P0002::warehouse_not_found | ERR:42501::forbidden',
  'R9: the same outsider at aal2 gets each function''s own answer, so the check adds nothing after the code');
select is(
  (select count(*) from public.purchase_orders where organization_id = :orgA)::text || '/'
  || (select count(*) from public.rentals where organization_id = :orgA)::text || '/'
  || (select count(*) from public.user_category_assignments where organization_id = :orgA)::text,
  '0/0/0',
  'R10: every call above was undone: no purchase order, rental or grant is left');

-- ══ M. Mutation ════════════════════════════════════════════════════════════
-- The live function with the block taken out (re-created, ALWAYS undone), and
-- one enrolled aal1 call of it: the answer.
create function pg_temp.without_block(p_fn text, p_sig text) returns text language plpgsql as $f$
declare v text; v_def text := pg_get_functiondef(to_regprocedure(p_sig));
        v_block text := E'  if not gate.session_meets_mfa() then\n    raise exception ''Enter your authenticator code to continue.''\n      using errcode = ''42501'', hint = ''aal2_required'';\n  end if;\n';
begin
  if position(v_block in v_def) = 0 then return 'block not found'; end if;
  begin
    execute replace(v_def, v_block, '');
    v := pg_temp.call(p_fn, 'authenticated', '05780000-0000-4000-8000-000000000901', 'aal1');
    raise exception using errcode = 'XX9A7', message = 'undo';
  exception
    when sqlstate 'XX9A7' then null;
    when others then return 'ERR:' || sqlstate;
  end;
  return v;
end $f$;

select is(pg_temp.without_block('approve', 'public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)'), 'ok',
  'M1a: with the block taken out of approve_po_import_commit (undone) the enrolled aal1 call goes through: R1a comes from the block');
select is(pg_temp.without_block('rental', 'public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)'), 'ok',
  'M1b: with the block taken out of create_rental (undone) the enrolled aal1 call goes through: R1b comes from the block');
select is(pg_temp.without_block('setcat', 'public.set_user_category_access(uuid,uuid,uuid,uuid[])'), 'ok',
  'M1c: with the block taken out of set_user_category_access (undone) the enrolled aal1 call goes through: R1c comes from the block');

-- ══ H. Structure ═══════════════════════════════════════════════════════════
create temp table code_fn (k text primary key, sig regprocedure not null, old_md5 text not null, new_md5 text not null, comment_md5 text not null);
insert into code_fn (k, sig, old_md5, new_md5, comment_md5) values
  ('approve', 'public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)'::regprocedure,
   'ff4fb7b4dfd3600f9a1d2df91dedf261', '89fbcaac9bd0ab0ca76839f7ef9445c7', 'dbd5b36ed480c658d8b6e4e7a73c940c'),
  ('rental',  'public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)'::regprocedure,
   'd4f0e577a5b0f7782420fba040060a71', '00eaea4030f56c28935f8d5a179d8b05', '39816eacbbd8b1d4d981d912280adffc'),
  ('setcat',  'public.set_user_category_access(uuid,uuid,uuid,uuid[])'::regprocedure,
   '72a6e6c232ae4e0ef823b5c61fac1d0c', '3251daa1f543ab81d60dd840b75cfeff', '9ad168021a5d5dac531a2120f5f6429e');
create function pg_temp.block() returns text language sql immutable as $f$
  select E'  if not gate.session_meets_mfa() then\n    raise exception ''Enter your authenticator code to continue.''\n      using errcode = ''42501'', hint = ''aal2_required'';\n  end if;\n'
$f$;

select is(
  (select string_agg(f.k || '=' || md5(p.prosrc), ', ' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig),
  'approve=89fbcaac9bd0ab0ca76839f7ef9445c7, rental=00eaea4030f56c28935f8d5a179d8b05, setcat=3251daa1f543ab81d60dd840b75cfeff',
  'H1: the three new bodies (md5)');
select is(
  (select string_agg(f.k || '=' || (length(p.prosrc) - length(replace(p.prosrc, pg_temp.block(), '')) = length(pg_temp.block()))::text
                     || '/' || (md5(replace(p.prosrc, pg_temp.block(), '')) = f.old_md5)::text, ', ' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig),
  'approve=true/true, rental=true/true, setcat=true/true',
  'H2: each body holds the block exactly once and is its old body exactly (0493, 0524, 0503, md5) once the block is taken out');
select is(
  (select string_agg(f.k || '=' || (substr(p.prosrc, position(E'\nbegin\n' in p.prosrc) + 7, length(pg_temp.block())) = pg_temp.block())::text
                     || '/' || (length(p.prosrc) - length(replace(p.prosrc, E'\nbegin\n', ''))) / 7, ', ' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig),
  'approve=true/1, rental=true/1, setcat=true/1',
  'H3: the block is the first statement, straight after the one begin of each body');
select is(
  (select string_agg(f.k || '=' || p.prokind::text || '|' || l.lanname || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|'
                     || p.proisstrict::text || '|' || p.proleakproof::text || '|' || p.proparallel::text || '|'
                     || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || pg_get_userbyid(p.proowner) || '|'
                     || p.pronargs::text || '|' || p.prorettype::regtype::text, E'\n' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig join pg_language l on l.oid = p.prolang),
  'approve=f|plpgsql|true|v|false|false|u|search_path=public|postgres|8|uuid' || E'\n'
  || 'rental=f|plpgsql|true|v|false|false|u|search_path=public|postgres|7|uuid' || E'\n'
  || 'setcat=f|plpgsql|true|v|false|false|u|search_path=public|postgres|4|void',
  'H4: plain function, PL/pgSQL, SECURITY DEFINER, volatile, not strict, not leakproof, parallel unsafe, search_path public, owned by postgres, same arguments and return type');
select is(
  (select string_agg(f.k || '=' || coalesce(p.proacl::text, ''), E'\n' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig),
  'approve={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' || E'\n'
  || 'rental={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' || E'\n'
  || 'setcat={postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
  'H5: the exact ACLs: EXECUTE for authenticated and service_role only, nothing for PUBLIC or anon');
select is(
  (select string_agg(f.k || '=' || has_function_privilege('anon', f.sig, 'EXECUTE')::text
                     || ',' || has_function_privilege('authenticated', f.sig, 'EXECUTE')::text
                     || ',' || has_function_privilege('service_role', f.sig, 'EXECUTE')::text, ' ' order by f.k) from code_fn f),
  'approve=false,true,true rental=false,true,true setcat=false,true,true',
  'H6: what each API role may execute, by privilege check (direct or through PUBLIC)');
select is(
  (select string_agg(f.k || '=' || (md5(obj_description(f.sig, 'pg_proc')) = f.comment_md5)::text, ', ' order by f.k) from code_fn f),
  'approve=true, rental=true, setcat=true',
  'H7: each comment is the one it had (md5)');
select is(
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('approve_po_import_commit', 'create_rental', 'set_user_category_access'))::text,
  '3',
  'H8: one overload of each of the three functions');
select is(
  (select md5(p.prosrc) || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|'
          || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '')
     from pg_proc p where p.oid = to_regprocedure('gate.session_meets_mfa()')),
  '85bf4ab1b6a710b1bb8a5595bb0ffff7|true|search_path=""|postgres|{postgres=X/postgres,authenticated=X/postgres}',
  'H9: the helper the block calls is the 0571 body with EXECUTE for authenticated only');
select is(
  (select string_agg(f.k || '=' || (select count(*) from regexp_matches(p.prosrc, 'gate\.session_meets_mfa', 'g'))::text, ', ' order by f.k)
     from code_fn f join pg_proc p on p.oid = f.sig),
  'approve=1, rental=1, setcat=1',
  'H10: each body calls the helper exactly once, by its schema-qualified name');

-- ══ A. The preflight and the post-check, replayed ══════════════════════════
create function pg_temp.mig(p_tag text) returns text language sql stable as $f$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'three_actions_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$f$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $f$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'three_actions_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$f$;

-- The recorded block p_tag run again after p_prep, ALWAYS undone: 'ok', or
-- '<sqlstate>:<hint>:<message>'. 'missing' when the CLI recorded none.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $f$
declare v_state text; v_msg text; v_hint text; v_sql text := pg_temp.mig(p_tag);
begin
  if v_sql = '' then return 'missing'; end if;
  begin
    if p_prep is not null then execute p_prep; end if;
    execute v_sql;
    raise exception using errcode = 'XX9A7', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX9A7' then return 'ok'; end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
end $f$;

-- A statement that puts the three functions back to the state before the
-- migration (the block taken out of each live definition), for use as p_prep.
create function pg_temp.before_state() returns text language plpgsql as $f$
declare r record; v text := '';
begin
  for r in select pg_get_functiondef(f.sig) as def from code_fn f loop
    v := v || replace(r.def, pg_temp.block(), '') || ';' || E'\n';
  end loop;
  return v;
end $f$;

select is(pg_temp.mig_count('$code_pre$') || '/' || pg_temp.mig_count('$code_post$'), '1/1',
  'A1: the CLI recorded the migration''s preflight once and its post-check once (this section runs those texts)');
select is(
  left(pg_temp.try_block('$code_pre$', null), 64)
  || '|' || (select count(*) from regexp_matches(pg_temp.try_block('$code_pre$', null), ' drifted \(', 'g'))::text
  || '|' || (select string_agg(m[1], ',' order by m[1]) from regexp_matches(pg_temp.try_block('$code_pre$', null), ' (public\.[a-z_]+)\(', 'g') m),
  '55000:authenticator_code_preflight:authenticator_code_preflight:|3|public.approve_po_import_commit,public.create_rental,public.set_user_category_access',
  'A2: run again after the migration, the preflight stops (55000) before changing anything and names each of the three functions as drifted');
select is(pg_temp.try_block('$code_pre$', pg_temp.before_state()), 'ok',
  'A3: on the state before the migration (the block taken out of each function) the preflight passes');
select is(pg_temp.try_block('$code_pre$', pg_temp.before_state()
    || replace(pg_get_functiondef(to_regprocedure('gate.session_meets_mfa()')), '= ''aal2''', '= ''aal3''')),
  '55000:authenticator_code_preflight:authenticator_code_preflight: gate.session_meets_mfa() is not the 0571 helper;',
  'A4: on that state, with the helper changed (undone), the preflight stops (55000) naming the helper');
select is(pg_temp.try_block('$code_pre$', pg_temp.before_state()
    || 'create function public.create_rental(uuid) returns void language sql as ''select 1'''),
  '55000:authenticator_code_preflight:authenticator_code_preflight: one of the three functions has another overload;',
  'A5: on that state, with another overload of create_rental (undone), the preflight stops (55000) naming it');
select ok(pg_temp.try_block('$code_pre$', pg_temp.before_state()
    || 'revoke execute on function public.set_user_category_access(uuid, uuid, uuid, uuid[]) from service_role')
  ~ '^55000:authenticator_code_preflight:authenticator_code_preflight: public\.set_user_category_access\(uuid,uuid,uuid,uuid\[\]\) drifted \(72a6e6c232ae4e0ef823b5c61fac1d0c\|true\|v\|search_path=public\|plpgsql\|postgres\|\{postgres=X/postgres,authenticated=X/postgres\}\|9ad168021a5d5dac531a2120f5f6429e\);$',
  'A6: on that state, with service_role''s EXECUTE taken from set_user_category_access (undone), the preflight stops (55000) naming that function as drifted and showing the ACL it found');
select is(pg_temp.try_block('$code_post$', null), 'ok',
  'A7: on the migrated state the post-check passes');
select is(pg_temp.try_block('$code_post$', pg_temp.before_state()),
  '55000:authenticator_code_postcheck:authenticator_code_postcheck:'
  || ' public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb) is not the intended function ('
  || 'ff4fb7b4dfd3600f9a1d2df91dedf261'
  || '|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|dbd5b36ed480c658d8b6e4e7a73c940c);'
  || ' public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb) does not start with the check;'
  || ' public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb) differs from its old body by more than the check;'
  || ' public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb) is not the intended function ('
  || 'd4f0e577a5b0f7782420fba040060a71'
  || '|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|39816eacbbd8b1d4d981d912280adffc);'
  || ' public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb) does not start with the check;'
  || ' public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb) differs from its old body by more than the check;'
  || ' public.set_user_category_access(uuid,uuid,uuid,uuid[]) is not the intended function ('
  || '72a6e6c232ae4e0ef823b5c61fac1d0c'
  || '|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|9ad168021a5d5dac531a2120f5f6429e);'
  || ' public.set_user_category_access(uuid,uuid,uuid,uuid[]) does not start with the check;'
  || ' public.set_user_category_access(uuid,uuid,uuid,uuid[]) differs from its old body by more than the check;',
  'A8: on the state before the migration (the old bodies) the post-check stops (55000) and names each function: not the pinned new body, no check first, not the old body plus the check');
select ok(
  pg_temp.try_block('$code_post$',
    replace(pg_get_functiondef('public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)'::regprocedure),
            pg_temp.block(), pg_temp.block() || E'  null;\n'))
  ~ '^55000:authenticator_code_postcheck:authenticator_code_postcheck: public\.create_rental\(uuid,uuid,text,text,timestamptz,text,jsonb\) is not the intended function \(.*differs from its old body by more than the check;$',
  'A9: with one extra statement after the block in create_rental (undone), the post-check stops (55000) naming that function: not the pinned body, not the old body plus the check');
select ok(
  pg_temp.try_block('$code_post$',
    replace(pg_get_functiondef('public.set_user_category_access(uuid,uuid,uuid,uuid[])'::regprocedure),
            pg_temp.block(), 'select 1;' || E'\n' || pg_temp.block()))
  ~ 'public\.set_user_category_access\(uuid,uuid,uuid,uuid\[\]\) does not start with the check;',
  'A10: with another statement ahead of the block in set_user_category_access (undone), the post-check stops (55000): the block is not first');
select ok(
  pg_temp.try_block('$code_post$', 'grant execute on function public.create_rental(uuid, uuid, text, text, timestamptz, text, jsonb) to anon')
  ~ '^55000:authenticator_code_postcheck:authenticator_code_postcheck: public\.create_rental\(uuid,uuid,text,text,timestamptz,text,jsonb\) is not the intended function \(',
  'A11: with EXECUTE granted to anon on create_rental (undone), the post-check stops (55000) naming that function');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'three_actions_need_the_authenticator_code'),
  'reset lock_timeout',
  'A12: the migration''s last statement resets lock_timeout, so its 900 ms bound does not carry to a later file');

select is(
  (select string_agg(f.k || '=' || md5(p.prosrc), ', ' order by f.k) from code_fn f join pg_proc p on p.oid = f.sig)
  || '|' || (select count(*) from public.purchase_orders where organization_id = :orgA)::text
  || '|' || (select count(*) from public.rentals where organization_id = :orgA)::text
  || '|' || (select count(*) from public.user_category_assignments where organization_id = :orgA)::text
  || '|' || (select md5(prosrc) from pg_proc where oid = to_regprocedure('gate.session_meets_mfa()')),
  'approve=89fbcaac9bd0ab0ca76839f7ef9445c7, rental=00eaea4030f56c28935f8d5a179d8b05, setcat=3251daa1f543ab81d60dd840b75cfeff|0|0|0|85bf4ab1b6a710b1bb8a5595bb0ffff7',
  'Z1: every undone attempt changed nothing: the three bodies, the helper, and no purchase order, rental or grant left');

select * from finish();
rollback;
