-- supabase/tests/0596_quiet_rows_02_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0596: one RESTRICTIVE rule named aal2_gate, for all
-- commands, to authenticated, on each of these 12 tables: ai_chat_messages, connection_mappings, exception_occurrence_events, item_price_observations, maintenance_request_notes, order_submissions, purchase_order_charges, receipt_line_lots, rental_lines, return_decisions, role_default_permissions, user_release_state.
--   USING and WITH CHECK  (select gate.session_meets_mfa())
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads no row, writes no
-- row and has its insert refused. A session at the second level, an account
-- with no verified factor (or only an unverified one) and the service role are
-- as they were. The rules the tables already have are not touched.
--
-- NUMBER: no check reads 0596. The recorded statements are found by the
-- migration's name (quiet_rows_02_need_the_authenticator_code) and its blocks by their dollar tags, so
-- the file can move to another number.
--
-- Run against the schema without the migration it fails (the red output is in
-- the build notes).
--
-- S.  The rules: where they are, what they say (the catalog's text), the pins
--     of each table's rules, row level security, the grants, the helper's grants.
-- K/R. Per table, 6 sessions x 4 commands, as one string each: the enrolled
--     account at aal1, with no level claim, at aal2; an account with no factor;
--     an account with an unverified factor; the service role. One row of the
--     table is made as the test role inside an undone block (its own triggers
--     disabled there and its CHECK and FOREIGN KEY constraints dropped), a permissive rule that accepts every
--     row for authenticated is added there (so only aal2_gate decides), and
--     each statement runs as the session. K is the control without aal2_gate,
--     R the same with it. Letters: a number is the rows seen or written; E is
--     a refusal by aal2_gate; P is a privilege the role does not hold.
-- A.  The migration's own preflight, lock prelude and post-check, replayed from
--     the recorded statements.
-- M.  Mutation controls in undone blocks.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every statement as an API role runs
-- through a function that sets the role and the claims inside a subtransaction
-- that is always undone. Synthetic ids and example addresses only. Namespace
-- a0596000. begin/rollback: nothing leaks.

begin;
-- Re-pinned by stack/0639: the pins follow the wrapped text of the rules; the replay of an earlier file's own checks (undone blocks only) runs on the rules as that file left them.
create function pg_temp.at0639(p_tbl text, p_pol text, p_md5 text) returns boolean language plpgsql as $$
declare v_sp text := current_setting('search_path'); v boolean;
begin
  perform set_config('search_path', '', true);
  select md5(coalesce(pg_get_expr(polqual, polrelid), '-') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')) = p_md5 into v
    from pg_policy where polrelid = ('public.' || quote_ident(p_tbl))::regclass and polname = p_pol;
  perform set_config('search_path', v_sp, true);
  return coalesce(v, false);
end $$;
create function pg_temp.back0639() returns void language plpgsql as $$
begin
  if pg_temp.at0639('ai_chat_messages', 'ai_chat_messages_delete', '68ce2c066d4b40e779347753521961b1') then alter policy ai_chat_messages_delete on public.ai_chat_messages using ((EXISTS ( SELECT 1 FROM public.ai_chat_sessions s WHERE ((s.id = ai_chat_messages.session_id) AND (s.user_id = auth.uid()) AND ( SELECT public.is_org_member(s.organization_id) AS is_org_member))))); end if;
  if pg_temp.at0639('ai_chat_messages', 'ai_chat_messages_insert', '26eb121fc20c0eb6fd1f4c8e4de429a8') then alter policy ai_chat_messages_insert on public.ai_chat_messages with check ((EXISTS ( SELECT 1 FROM public.ai_chat_sessions s WHERE ((s.id = ai_chat_messages.session_id) AND (s.user_id = auth.uid()) AND ( SELECT public.is_org_member(s.organization_id) AS is_org_member))))); end if;
  if pg_temp.at0639('ai_chat_messages', 'ai_chat_messages_select', '68ce2c066d4b40e779347753521961b1') then alter policy ai_chat_messages_select on public.ai_chat_messages using ((EXISTS ( SELECT 1 FROM public.ai_chat_sessions s WHERE ((s.id = ai_chat_messages.session_id) AND (s.user_id = auth.uid()) AND ( SELECT public.is_org_member(s.organization_id) AS is_org_member))))); end if;
  if pg_temp.at0639('item_price_observations', 'item_price_observations_select', '57303991e5fece7c0de6cec9fd93a624') then alter policy item_price_observations_select on public.item_price_observations using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = item_price_observations.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('order_submissions', 'order_submissions_insert', '1bf880d80ba7e28773a4c3e0c1763a3c') then alter policy order_submissions_insert on public.order_submissions with check (((user_id = ( SELECT auth.uid() AS uid)) AND ( SELECT public.is_org_member(order_submissions.organization_id) AS is_org_member) AND (COALESCE(current_setting('stockpilot.order_submit'::text, true), ''::text) = (pg_current_xact_id())::text))); end if;
  if pg_temp.at0639('receipt_line_lots', 'receipt_line_lots_delete', 'd90a247cab1fc94f5182ea49fd5d590f') then alter policy receipt_line_lots_delete on public.receipt_line_lots using ((EXISTS ( SELECT 1 FROM (public.receipt_lines rl JOIN public.receipts r ON ((r.id = rl.receipt_id))) WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipt_line_lots', 'receipt_line_lots_insert', 'd90bcfa40b6b332fb35c48ab9a65972d') then alter policy receipt_line_lots_insert on public.receipt_line_lots with check ((EXISTS ( SELECT 1 FROM (public.receipt_lines rl JOIN public.receipts r ON ((r.id = rl.receipt_id))) WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipt_line_lots', 'receipt_line_lots_update', 'f39a8c4ec938e81a29d6ceb0ac295ff3') then alter policy receipt_line_lots_update on public.receipt_line_lots using ((EXISTS ( SELECT 1 FROM (public.receipt_lines rl JOIN public.receipts r ON ((r.id = rl.receipt_id))) WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))) with check ((EXISTS ( SELECT 1 FROM (public.receipt_lines rl JOIN public.receipts r ON ((r.id = rl.receipt_id))) WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('rental_lines', 'rental_lines_select', '48ca8d58093be40e1296df453de11621') then alter policy rental_lines_select on public.rental_lines using ((EXISTS ( SELECT 1 FROM public.rentals r WHERE ((r.id = rental_lines.rental_id) AND public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'read'::text))))); end if;
end $$;
select plan(61);

\set en '\'a0596000-0000-4000-8000-0000000000a1\''
\set nf '\'a0596000-0000-4000-8000-0000000000a2\''
\set uv '\'a0596000-0000-4000-8000-0000000000a3\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6g.invalid', '{}'::jsonb
  from unnest(array[:en, :nf, :uv]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0596000-0000-4000-8000-000000000f01', :en, 'f en', 'totp', 'verified',   now(), now()),
  ('a0596000-0000-4000-8000-000000000f03', :uv, 'f uv', 'totp', 'unverified', now(), now());

-- The sessions: label, role, user, aal claim (null: no claim), order.
create temp table ses (label text primary key, rl text, sub uuid, aal text, ord int);
insert into ses values
  ('E1', 'authenticated', :en, 'aal1', 1),
  ('E0', 'authenticated', :en, null,   2),
  ('E2', 'authenticated', :en, 'aal2', 3),
  ('NF', 'authenticated', :nf, 'aal1', 4),
  ('UV', 'authenticated', :uv, 'aal1', 5),
  ('SV', 'service_role',  null, null,  6);
grant select on ses to public;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The rules of this file removed (for the control runs; only ever inside an undone block).
create function pg_temp.gate_off() returns void language plpgsql as $$
declare t text;
begin
  foreach t in array array['ai_chat_messages', 'connection_mappings', 'exception_occurrence_events', 'item_price_observations', 'maintenance_request_notes', 'order_submissions', 'purchase_order_charges', 'receipt_line_lots', 'rental_lines', 'return_decisions', 'role_default_permissions', 'user_release_state'] loop
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'aal2_gate') then
      execute format('drop policy aal2_gate on public.%I', t);
    end if;
  end loop;
end $$;

-- The tables whose rules do not match the pins ('post': the pins with aal2_gate,
-- 'pre': the pins before it), after p_prep, ALWAYS undone; '' when none.
create function pg_temp.pins(p_which text, p_prep text default null) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform set_config('search_path', 'public, extensions', true);
    select coalesce(string_agg(w.tbl, ', ' order by w.tbl), '') into v
      from (values
    ('ai_chat_messages', '2f70ac013b84145651f9f277fab84f7a'),
    ('connection_mappings', '83d227952a225af675aa5c03ebc4e70d'),
    ('exception_occurrence_events', 'b722c5b125ab1eb751624148a6d7a7c1'),
    ('item_price_observations', '86609b2e0f2a0574297488509b0b4b12'),
    ('maintenance_request_notes', '14df7c434e98f22032d10730d04d3465'),
    ('order_submissions', 'bb75fdfe9365058dbbbac815aedd6777'),
    ('purchase_order_charges', '5e8869da1e0839c9346c61aba2ea8f65'),
    ('receipt_line_lots', '245bac5f54f25ec3100e54f5f0946581'),
    ('rental_lines', 'f8f8c0de6bcbf93b2854b0bb1e05bcd0'),
    ('return_decisions', '580c864ac8e252a7fb784eede909cc1a'),
    ('role_default_permissions', '542359eab5ed15f6bcf01a4b2f6ce1f6'),
    ('user_release_state', 'e0044662f2b6e981518ff0298203926d')) as w(tbl, want_pre)
      join (values
    ('ai_chat_messages', 'c0f970a26870d4480ce859c54ee7e89a'),
    ('connection_mappings', '7ab6dec6f64739c1afd4ccdc04643c43'),
    ('exception_occurrence_events', 'a702491ffd3178aa189a53e0bbaeb23a'),
    ('item_price_observations', 'ecb942a5de0242c5e02264e1473f1893'),
    ('maintenance_request_notes', '3c761bd404dfc305c83bcec407dcebfb'),
    ('order_submissions', '2b6aa07984d7990a91c5cfa461ad4feb'),
    ('purchase_order_charges', '659c5d2dc1a3c9901b2e3555181928c7'),
    ('receipt_line_lots', 'b11ca18356a9095fd7b378cc34645962'),
    ('rental_lines', 'ed7aa4ab577752aeb0b3b6f3272c907d'),
    ('return_decisions', 'eca7b50682f861e1e7d916c9610f2626'),
    ('role_default_permissions', '8971391c4566feccece2811bf0596722'),
    ('user_release_state', 'eb58c96324afa53515d440e67028f9db')) as q(tbl, want_post) on q.tbl = w.tbl
     where case when p_which = 'pre' then w.want_pre else q.want_post end is distinct from (
            select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
              from pg_policy pol
             where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG02', message = 'undo';
  exception when sqlstate 'XXG02' then
    null;
  end;
  return v;
end $$;

-- One table, six sessions, four commands, as one string. p_mode: 'on' as the
-- migration leaves it, 'off' without aal2_gate, 'open' with its expression
-- widened to true, 'perm' with it permissive. Always undone.
create function pg_temp.probe(p_tbl text, p_ins text, p_upd text, p_mode text default 'on') returns text language plpgsql as $$
declare v text := ''; s record; c name; stmt text; res text; v_state text; v_msg text; v_claims jsonb; v_rows bigint; v_n text; k int;
begin
  begin
    execute format('alter table %s disable trigger user', p_tbl);
    for c in select conname from pg_constraint where conrelid = p_tbl::regclass and contype in ('c', 'f') loop
      execute format('alter table %s drop constraint %I', p_tbl, c);
    end loop;
    execute format('delete from %s', p_tbl);
    execute format('create policy zz_open on %s for all to authenticated using (true) with check (true)', p_tbl);
    if p_mode = 'off' then
      execute format('drop policy if exists aal2_gate on %s', p_tbl);
    elsif p_mode = 'open' then
      if exists (select 1 from pg_policy where polrelid = p_tbl::regclass and polname = 'aal2_gate') then
        execute format('alter policy aal2_gate on %s using (true) with check (true)', p_tbl);
      end if;
    elsif p_mode = 'perm' then
      execute format('drop policy if exists aal2_gate on %s', p_tbl);
      execute format('create policy aal2_gate on %s for all to authenticated using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()))', p_tbl);
    end if;
    for s in select * from ses order by ord loop
      v := v || s.label || '=';
      for k in 1..4 loop
        res := null;
        stmt := case k when 1 then format('select count(*) from %s', p_tbl) when 2 then p_ins when 3 then p_upd else format('delete from %s', p_tbl) end;
        begin
          if k <> 2 then execute p_ins; end if;
          v_claims := jsonb_build_object('role', s.rl);
          if s.sub is not null then v_claims := v_claims || jsonb_build_object('sub', s.sub); end if;
          if s.aal is not null then v_claims := v_claims || jsonb_build_object('aal', s.aal); end if;
          perform set_config('request.jwt.claim.sub', coalesce(s.sub::text, ''), true);
          perform set_config('request.jwt.claims', v_claims::text, true);
          perform set_config('role', s.rl, true);
          if k = 1 then
            execute stmt into v_n; res := v_n;
          else
            execute stmt; get diagnostics v_rows = row_count; res := v_rows::text;
          end if;
          raise exception using errcode = 'XXPRB', message = 'undo';
        exception when others then
          get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
          if v_state <> 'XXPRB' then
            res := case when v_state = '42501' and v_msg like '%aal2\_gate%' then 'E' when v_state = '42501' then 'P' else 'ERR:' || v_state end;
          end if;
        end;
        v := v || res || case k when 4 then ' ' else '/' end;
      end loop;
    end loop;
    raise exception using errcode = 'XXPRB', message = 'undo';
  exception when sqlstate 'XXPRB' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration and that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_02_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_02_need_the_authenticator_code' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<message>'. p_from/p_to replace text in the block first.
create function pg_temp.try_block(p_tag text, p_prep text, p_from text default null, p_to text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_text text := pg_temp.mig(p_tag);
begin
  if p_from is not null then
    if position(p_from in v_text) = 0 then return 'NOT FOUND: ' || p_from; end if;
    v_text := replace(v_text, p_from, p_to);
  end if;
  begin
    perform pg_temp.back0639();
    if p_prep is not null then execute p_prep; end if;
    execute v_text;
    raise exception using errcode = 'XXG02', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXG02' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then execute p_sql; end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XXG02', message = 'undo';
  exception when sqlstate 'XXG02' then
    null;
  end;
  return v;
end $$;

select is((select string_agg(c.relname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|' || (select string_agg(x::regrole::text, ',' order by x::regrole::text) from unnest(pol.polroles) x)
                         || '|' || pg_get_expr(pol.polqual, pol.polrelid) || '|' || pg_get_expr(pol.polwithcheck, pol.polrelid), E'\n' order by c.relname)
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
           where pol.polname = 'aal2_gate' and pol.polrelid = any (array['public.ai_chat_messages'::regclass, 'public.connection_mappings'::regclass, 'public.exception_occurrence_events'::regclass, 'public.item_price_observations'::regclass, 'public.maintenance_request_notes'::regclass, 'public.order_submissions'::regclass, 'public.purchase_order_charges'::regclass, 'public.receipt_line_lots'::regclass, 'public.rental_lines'::regclass, 'public.return_decisions'::regclass, 'public.role_default_permissions'::regclass, 'public.user_release_state'::regclass])),
          $r$ai_chat_messages|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
connection_mappings|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
exception_occurrence_events|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
item_price_observations|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
maintenance_request_notes|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
order_submissions|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
purchase_order_charges|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
receipt_line_lots|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
rental_lines|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
return_decisions|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
role_default_permissions|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
user_release_state|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)$r$,
  'S1: aal2_gate is on exactly the 12 table(s) of this file, one RESTRICTIVE rule each, for all commands, to authenticated only, the expression one call of the helper in a sub-select in both clauses');

select is(pg_temp.pins('post'), '', 'S2: the rules of each table are the ones it had and aal2_gate (md5 of the catalog deparse, each rule''s roles sorted by name)');

select is((select count(*) from pg_policy where polname like 'aal2\_gate%' and polrelid = any (array['public.ai_chat_messages'::regclass, 'public.connection_mappings'::regclass, 'public.exception_occurrence_events'::regclass, 'public.item_price_observations'::regclass, 'public.maintenance_request_notes'::regclass, 'public.order_submissions'::regclass, 'public.purchase_order_charges'::regclass, 'public.receipt_line_lots'::regclass, 'public.rental_lines'::regclass, 'public.return_decisions'::regclass, 'public.role_default_permissions'::regclass, 'public.user_release_state'::regclass])), 12::bigint,
  'S3: no rule of another name of the family is on these tables');

select is((select string_agg(c.relname, ',' order by c.relname) from pg_class c where c.oid = any (array['public.ai_chat_messages'::regclass, 'public.connection_mappings'::regclass, 'public.exception_occurrence_events'::regclass, 'public.item_price_observations'::regclass, 'public.maintenance_request_notes'::regclass, 'public.order_submissions'::regclass, 'public.purchase_order_charges'::regclass, 'public.receipt_line_lots'::regclass, 'public.rental_lines'::regclass, 'public.return_decisions'::regclass, 'public.role_default_permissions'::regclass, 'public.user_release_state'::regclass]) and (not c.relrowsecurity or c.relforcerowsecurity)), null,
  'S4: row level security is on and not forced on every table');

select is((select md5(coalesce(string_agg(c.relname || ':' || coalesce(c.relacl::text, '-') || ':' || coalesce((select string_agg(a.attname || '=' || a.attacl::text, ',' order by a.attname) from pg_attribute a where a.attrelid = c.oid and a.attacl is not null), '-'), E'\n' order by c.relname), ''))
            from pg_class c where c.oid = any (array['public.ai_chat_messages'::regclass, 'public.connection_mappings'::regclass, 'public.exception_occurrence_events'::regclass, 'public.item_price_observations'::regclass, 'public.maintenance_request_notes'::regclass, 'public.order_submissions'::regclass, 'public.purchase_order_charges'::regclass, 'public.receipt_line_lots'::regclass, 'public.rental_lines'::regclass, 'public.return_decisions'::regclass, 'public.role_default_permissions'::regclass, 'public.user_release_state'::regclass])), '2f5cd7372c04f9ad2ead9ae859c9899a',
  'S5: the grants of these tables are as before (table and column privileges, md5)');

select is((select has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage')), true,
  'S6: authenticated may call the helper and use schema gate');

select is(pg_temp.probe('public.ai_chat_messages', $q$insert into public.ai_chat_messages (session_id, role, content) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.ai_chat_messages set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-ai_chat_messages: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.ai_chat_messages', $q$insert into public.ai_chat_messages (session_id, role, content) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.ai_chat_messages set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-ai_chat_messages: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.connection_mappings', $q$insert into public.connection_mappings (connection_id, organization_id, entity_type, external_id) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.connection_mappings set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-connection_mappings: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.connection_mappings', $q$insert into public.connection_mappings (connection_id, organization_id, entity_type, external_id) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.connection_mappings set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-connection_mappings: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.exception_occurrence_events', $q$insert into public.exception_occurrence_events (organization_id, occurrence_id, kind) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.exception_occurrence_events set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/P/P ',
  'K-exception_occurrence_events: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.exception_occurrence_events', $q$insert into public.exception_occurrence_events (organization_id, occurrence_id, kind) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.exception_occurrence_events set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/P/P ',
  'R-exception_occurrence_events: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.item_price_observations', $q$insert into public.item_price_observations (organization_id, item_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.item_price_observations set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-item_price_observations: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.item_price_observations', $q$insert into public.item_price_observations (organization_id, item_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.item_price_observations set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-item_price_observations: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.maintenance_request_notes', $q$insert into public.maintenance_request_notes (organization_id, maintenance_request_id, body) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.maintenance_request_notes set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-maintenance_request_notes: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.maintenance_request_notes', $q$insert into public.maintenance_request_notes (organization_id, maintenance_request_id, body) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.maintenance_request_notes set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-maintenance_request_notes: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.order_submissions', $q$insert into public.order_submissions (organization_id, user_id, key, outcome, surface) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.order_submissions set organization_id = organization_id$q$, 'off'), 'E1=1/1/P/P E0=1/1/P/P E2=1/1/P/P NF=1/1/P/P UV=1/1/P/P SV=1/P/P/P ',
  'K-order_submissions: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.order_submissions', $q$insert into public.order_submissions (organization_id, user_id, key, outcome, surface) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.order_submissions set organization_id = organization_id$q$, 'on'), 'E1=0/E/P/P E0=0/E/P/P E2=1/1/P/P NF=1/1/P/P UV=1/1/P/P SV=1/P/P/P ',
  'R-order_submissions: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.purchase_order_charges', $q$insert into public.purchase_order_charges (organization_id, purchase_order_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.purchase_order_charges set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-purchase_order_charges: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.purchase_order_charges', $q$insert into public.purchase_order_charges (organization_id, purchase_order_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.purchase_order_charges set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-purchase_order_charges: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.receipt_line_lots', $q$insert into public.receipt_line_lots (receipt_line_id, lot_number, qty_base) values (gen_random_uuid(), 'x', 1)$q$, $q$update public.receipt_line_lots set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-receipt_line_lots: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.receipt_line_lots', $q$insert into public.receipt_line_lots (receipt_line_id, lot_number, qty_base) values (gen_random_uuid(), 'x', 1)$q$, $q$update public.receipt_line_lots set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-receipt_line_lots: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.rental_lines', $q$insert into public.rental_lines (rental_id, item_id, quantity) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.rental_lines set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-rental_lines: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.rental_lines', $q$insert into public.rental_lines (rental_id, item_id, quantity) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.rental_lines set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-rental_lines: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.return_decisions', $q$insert into public.return_decisions (organization_id, return_id, kind, channel, actor_kind) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.return_decisions set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-return_decisions: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.return_decisions', $q$insert into public.return_decisions (organization_id, return_id, kind, channel, actor_kind) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.return_decisions set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-return_decisions: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.role_default_permissions', $q$insert into public.role_default_permissions (role, permission) values ('x', 'x')$q$, $q$update public.role_default_permissions set role = role$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-role_default_permissions: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.role_default_permissions', $q$insert into public.role_default_permissions (role, permission) values ('x', 'x')$q$, $q$update public.role_default_permissions set role = role$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-role_default_permissions: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.user_release_state', $q$insert into public.user_release_state (user_id, release_id) values (gen_random_uuid(), 'x')$q$, $q$update public.user_release_state set user_id = user_id$q$, 'off'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'K-user_release_state: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.user_release_state', $q$insert into public.user_release_state (user_id, release_id) values (gen_random_uuid(), 'x')$q$, $q$update public.user_release_state set user_id = user_id$q$, 'on'), 'E1=0/E/0/P E0=0/E/0/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'R-user_release_state: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.mig_count('$pre_aal2_gate_g02_a$') || '/' || pg_temp.mig_count('$pre_aal2_gate_g02_b$') || '/' || pg_temp.mig_count('$lock_aal2_gate_g02$') || '/' || pg_temp.mig_count('$post_aal2_gate_g02_a$') || '/' || pg_temp.mig_count('$post_aal2_gate_g02_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', null) ~ '^55000:aal2_gate_g02_preflight:.*exist already on', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint aal2_gate_g02_preflight)');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_aal2_gate_g02_b$', null), 'ok/ok',
  'A2: on the tables as they were before the migration (aal2_gate removed) the preflight passes');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.ai_chat_messages for select to authenticated using (true)') ~ '^55000:aal2_gate_g02_preflight:.* rules drifted on: ai_chat_messages;',
          true,
  'A3: a rule of any other name on a table makes the preflight stop (the table is named)');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off(); drop policy "user_release_state_insert" on public.user_release_state') ~ '^55000:aal2_gate_g02_preflight:.* rules drifted on: user_release_state;',
          true,
  'A4: a missing existing rule makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off(); alter policy "ai_chat_messages_delete" on public.ai_chat_messages to service_role') ~ '^55000:aal2_gate_g02_preflight:.* rules drifted on: ai_chat_messages;',
          true,
  'A5: a changed existing rule (its roles) makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off(); alter table public.ai_chat_messages force row level security') ~ '^55000:aal2_gate_g02_preflight:.*missing or drifted.*: ai_chat_messages;',
          true,
  'A6: forced row level security makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off(); alter table public.user_release_state disable row level security') ~ '^55000:aal2_gate_g02_preflight:.*missing or drifted.*: user_release_state;',
          true,
  'A7: row level security off makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g02_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop (read from the ACL)');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:aal2_gate_g02_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:aal2_gate_g02_preflight:.*drifted \(md5',
          true,
  'A10: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', 'select pg_temp.gate_off()', 'if not r.definer or r.owner <> ''postgres'' or r.cfg <> ''search_path=""'' then', 'if true then') ~ '^55000:aal2_gate_g02_preflight:.*posture drifted',
          true,
  'A11: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');

select is(pg_temp.try_block('$pre_aal2_gate_g02_a$', null, 'like ''aal2\_gate%''', 'like ''zz\_none%''') ~ '^55000:aal2_gate_g02_preflight:.*rules drifted on',
          true,
  'A12: with the check for a second run taken out, the pinned rule lists still stop a second run (a second line of defence)');

select is(pg_temp.locks_after(pg_temp.mig('$lock_aal2_gate_g02$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.ai_chat_messages', 'public.connection_mappings', 'public.exception_occurrence_events', 'public.item_price_observations', 'public.maintenance_request_notes', 'public.order_submissions', 'public.purchase_order_charges', 'public.receipt_line_lots', 'public.rental_lines', 'public.return_decisions', 'public.role_default_permissions', 'public.user_release_state']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A13: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');

select is(pg_temp.try_block('$post_aal2_gate_g02_a$', null) || '/' || pg_temp.try_block('$post_aal2_gate_g02_b$', null), 'ok/ok',
  'A15: the post-check passes on the state the migration leaves');

select is(pg_temp.try_block('$post_aal2_gate_g02_a$', 'select pg_temp.gate_off()') ~ '^55000:aal2_gate_g02_postcheck:.*rules drifted on: ai_chat_messages, connection_mappings, exception_occurrence_events, item_price_observations, maintenance_request_notes, order_submissions, purchase_order_charges, receipt_line_lots, rental_lines, return_decisions, role_default_permissions, user_release_state;',
          true,
  'A16: the post-check stops on the tables without the new rules (all named)');

select is(pg_temp.try_block('$post_aal2_gate_g02_a$', 'drop policy aal2_gate on public.ai_chat_messages') ~ '^55000:aal2_gate_g02_postcheck:.*rules drifted on: ai_chat_messages;'
          and pg_temp.try_block('$post_aal2_gate_g02_a$', 'drop policy aal2_gate on public.user_release_state') ~ '^55000:aal2_gate_g02_postcheck:.*rules drifted on: user_release_state;',
          true,
  'A17: the post-check stops when the rule is missing on the first or on the last table');

select is(pg_temp.try_block('$post_aal2_gate_g02_a$', 'alter policy aal2_gate on public.ai_chat_messages using (true)') ~ '^55000:aal2_gate_g02_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g02_a$', 'alter policy aal2_gate on public.user_release_state with check (true)') ~ '^55000:aal2_gate_g02_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g02_a$', 'alter policy aal2_gate on public.ai_chat_messages to public') ~ '^55000:aal2_gate_g02_postcheck:.*drifted',
          true,
  'A18: the post-check stops when the rule''s clause or role is changed');

select is(pg_temp.try_block('$post_aal2_gate_g02_a$', 'create policy zz_probe on public.user_release_state as restrictive for select to authenticated using (true)') ~ '^55000:aal2_gate_g02_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g02_a$', 'alter policy "ai_chat_messages_delete" on public.ai_chat_messages to service_role') ~ '^55000:aal2_gate_g02_postcheck:.*drifted',
          true,
  'A19: the post-check stops on an extra rule and on a changed old rule');

select is(pg_temp.try_block('$post_aal2_gate_g02_a$', 'alter table public.ai_chat_messages disable row level security') ~ '^55000:aal2_gate_g02_postcheck:.*row level security drifted on: ai_chat_messages'
          and pg_temp.try_block('$post_aal2_gate_g02_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g02_postcheck:.*not callable',
          true,
  'A20: the post-check stops when row level security is off and when the helper is not callable by authenticated');

select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%quiet_rows_02_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A21: the last recorded statement resets lock_timeout');

select is(pg_temp.try_block('$pre_aal2_gate_g02_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g02_preflight:.*answered blind'
          and pg_temp.try_block('$pre_aal2_gate_g02_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:aal2_gate_g02_preflight:.*answered catalog'
          and pg_temp.try_block('$pre_aal2_gate_g02_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g02_preflight:.*'
          and pg_temp.try_block('$pre_aal2_gate_g02_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A22: the readiness check stops the preflight (55000, hint aal2_gate_g02_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok');

select is(pg_temp.try_block('$post_aal2_gate_g02_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g02_postcheck:.*answered blind'
          and pg_temp.try_block('$post_aal2_gate_g02_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g02_postcheck:.*'
          and pg_temp.try_block('$post_aal2_gate_g02_b$', null) = 'ok',
          true,
  'A23: the post-check stops on the same states and passes when the state is ok');

select is(pg_temp.probe('public.ai_chat_messages', $q$insert into public.ai_chat_messages (session_id, role, content) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.ai_chat_messages set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-first: with the expression widened to true in both clauses on ai_chat_messages, the enrolled account at aal1 is no longer refused (so the assertion R-ai_chat_messages is what refuses it)');

select is(pg_temp.probe('public.ai_chat_messages', $q$insert into public.ai_chat_messages (session_id, role, content) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.ai_chat_messages set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-first: with the rule permissive instead of restrictive on ai_chat_messages, the enrolled account at aal1 is no longer refused (so the assertion R-ai_chat_messages is what refuses it)');

select is(pg_temp.probe('public.ai_chat_messages', $q$insert into public.ai_chat_messages (session_id, role, content) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.ai_chat_messages set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-first: with the rule missing on ai_chat_messages, the enrolled account at aal1 is no longer refused (so the assertion R-ai_chat_messages is what refuses it)');

select is(pg_temp.probe('public.user_release_state', $q$insert into public.user_release_state (user_id, release_id) values (gen_random_uuid(), 'x')$q$, $q$update public.user_release_state set user_id = user_id$q$, 'open'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'M-open-last: with the expression widened to true in both clauses on user_release_state, the enrolled account at aal1 is no longer refused (so the assertion R-user_release_state is what refuses it)');

select is(pg_temp.probe('public.user_release_state', $q$insert into public.user_release_state (user_id, release_id) values (gen_random_uuid(), 'x')$q$, $q$update public.user_release_state set user_id = user_id$q$, 'perm'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'M-perm-last: with the rule permissive instead of restrictive on user_release_state, the enrolled account at aal1 is no longer refused (so the assertion R-user_release_state is what refuses it)');

select is(pg_temp.probe('public.user_release_state', $q$insert into public.user_release_state (user_id, release_id) values (gen_random_uuid(), 'x')$q$, $q$update public.user_release_state set user_id = user_id$q$, 'off'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'M-off-last: with the rule missing on user_release_state, the enrolled account at aal1 is no longer refused (so the assertion R-user_release_state is what refuses it)');

select is(pg_temp.pins('post'), '', 'Z1: after every undone attempt the rules of the tables are still the pinned ones');

select is(pg_temp.pins('pre', 'select pg_temp.gate_off()'), '', 'Z2: with aal2_gate removed (undone) the rules are exactly the ones the preflight pins');

select * from finish();
rollback;
