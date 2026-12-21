-- supabase/tests/0598_quiet_rows_04_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0598: one RESTRICTIVE rule named aal2_gate, for all
-- commands, to authenticated, on each of these 12 tables: bins, custom_field_definitions, customer_users, exception_evidence, idempotency_keys, item_display_group_members, procedure_categories, procedure_videos, receipt_lines, size_count_sessions, size_count_training_samples, size_scale_values.
--   USING and WITH CHECK  (select gate.session_meets_mfa())
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads no row, writes no
-- row and has its insert refused. A session at the second level, an account
-- with no verified factor (or only an unverified one) and the service role are
-- as they were. The rules the tables already have are not touched.
--
-- NUMBER: no check reads 0598. The recorded statements are found by the
-- migration's name (quiet_rows_04_need_the_authenticator_code) and its blocks by their dollar tags, so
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
-- a0598000. begin/rollback: nothing leaks.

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
  if pg_temp.at0639('bins', 'bins_delete', '6fe4e713003fb75f66409edb6ac7a4d2') then alter policy bins_delete on public.bins using (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))); end if;
  if pg_temp.at0639('bins', 'bins_insert', 'f0438b82d6859d3a5cb9349987ed00a4') then alter policy bins_insert on public.bins with check (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))); end if;
  if pg_temp.at0639('bins', 'bins_select', '775278cdde7684aa32149aad70440e80') then alter policy bins_select on public.bins using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = bins.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('bins', 'bins_update', 'fc49829687bd0f188e8fbc1094a2dfcb') then alter policy bins_update on public.bins using (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))) with check (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))); end if;
  if pg_temp.at0639('receipt_lines', 'receipt_lines_delete', '55d3cf431197ec8ab08ca7d6ebe94f92') then alter policy receipt_lines_delete on public.receipt_lines using ((EXISTS ( SELECT 1 FROM public.receipts r WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipt_lines', 'receipt_lines_insert', '29e152e112d1aa2f37ab06809580b2ed') then alter policy receipt_lines_insert on public.receipt_lines with check ((EXISTS ( SELECT 1 FROM public.receipts r WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipt_lines', 'receipt_lines_update', 'ffece65d8701ee46332221f9cb8d20aa') then alter policy receipt_lines_update on public.receipt_lines using ((EXISTS ( SELECT 1 FROM public.receipts r WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))) with check ((EXISTS ( SELECT 1 FROM public.receipts r WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
end $$;
select plan(61);

\set en '\'a0598000-0000-4000-8000-0000000000a1\''
\set nf '\'a0598000-0000-4000-8000-0000000000a2\''
\set uv '\'a0598000-0000-4000-8000-0000000000a3\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6g.invalid', '{}'::jsonb
  from unnest(array[:en, :nf, :uv]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0598000-0000-4000-8000-000000000f01', :en, 'f en', 'totp', 'verified',   now(), now()),
  ('a0598000-0000-4000-8000-000000000f03', :uv, 'f uv', 'totp', 'unverified', now(), now());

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
  foreach t in array array['bins', 'custom_field_definitions', 'customer_users', 'exception_evidence', 'idempotency_keys', 'item_display_group_members', 'procedure_categories', 'procedure_videos', 'receipt_lines', 'size_count_sessions', 'size_count_training_samples', 'size_scale_values'] loop
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'aal2_gate') then
      execute format('drop policy aal2_gate on public.%I', t);
    end if;
  end loop;
end $$;

-- Re-pinned by 0623: the two video rules are put back to their text before 0623 inside the undone blocks that read the pins.
create function pg_temp.s138_back() returns void language plpgsql as $$
begin
  alter policy procedure_videos_insert on public.procedure_videos with check (procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage')) and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures')) and exists (select 1 from public.procedures p where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id));
  alter policy procedure_videos_update on public.procedure_videos using (procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage')) and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))) with check (procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage')) and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures')) and exists (select 1 from public.procedures p where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id));
end $$;

-- The tables whose rules do not match the pins ('post': the pins with aal2_gate,
-- 'pre': the pins before it), after p_prep, ALWAYS undone; '' when none.
create function pg_temp.pins(p_which text, p_prep text default null) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform pg_temp.s138_back();
    perform set_config('search_path', 'public, extensions', true);
    select coalesce(string_agg(w.tbl, ', ' order by w.tbl), '') into v
      from (values
    ('bins', 'c6ba6c1395ed2715f5951fe10bae2f72'),
    ('custom_field_definitions', '2f46b34d956902f410047fbadd10d680'),
    ('customer_users', '7d5df7f9708a5e6ac3b1b2a1e7543ef6'),
    ('exception_evidence', '317dda7ccfe4b4115566ac75e302ff52'),
    ('idempotency_keys', '416342c53956c8f8c94487e676373806'),
    ('item_display_group_members', '901a1ad68a50526977e22428988782b2'),
    ('procedure_categories', 'b46691fd8bb73fe0047a136d22834dd0'),
    ('procedure_videos', '263eb3a49a0734f32bb61023ac4edecd'),
    ('receipt_lines', '765e6abf0ecc6ff681ceaab1b03fa596'),
    ('size_count_sessions', '4a988bdc7821bd6020aba1e476bc2519'),
    ('size_count_training_samples', 'b9f78aaf748042309ffe67590f2544f1'),
    ('size_scale_values', '843593ea8bf70c6729c4b394637e49aa')) as w(tbl, want_pre)
      join (values
    ('bins', '9698b753a86130fc31d60fd867506e15'),
    ('custom_field_definitions', 'c76f52971265ce6cf423c8a74e7b0f79'),
    ('customer_users', '8d88be606e674d818c5dfd63a1519336'),
    ('exception_evidence', 'ddd126902e28253941b6eb22fb55db86'),
    ('idempotency_keys', '1f1222f1a1a8597b946a5a24c64efeff'),
    ('item_display_group_members', 'a45156c57b73d3e53074407ac61b13b3'),
    ('procedure_categories', '26f473272a8f1afae3ee0499cf13d348'),
    ('procedure_videos', '3190506b4f8a15ccd04b8b56bf76cfe8'),
    ('receipt_lines', '18028cde7d1f5948a09030998935cc11'),
    ('size_count_sessions', 'aa1d9d11aa05f94c7e77385f320258ea'),
    ('size_count_training_samples', '2120c135e28108936bf2f69202c926bd'),
    ('size_scale_values', '2d42ec555a30789d9799600e4f5ef236')) as q(tbl, want_post) on q.tbl = w.tbl
     where case when p_which = 'pre' then w.want_pre else q.want_post end is distinct from (
            select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
              from pg_policy pol
             where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG04', message = 'undo';
  exception when sqlstate 'XXG04' then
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
   where m.name like '%quiet_rows_04_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_04_need_the_authenticator_code' and position(p_tag in st) > 0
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
    perform pg_temp.s138_back();
    execute v_text;
    raise exception using errcode = 'XXG04', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXG04' then return 'ok'; end if;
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
    raise exception using errcode = 'XXG04', message = 'undo';
  exception when sqlstate 'XXG04' then
    null;
  end;
  return v;
end $$;

select is((select string_agg(c.relname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|' || (select string_agg(x::regrole::text, ',' order by x::regrole::text) from unnest(pol.polroles) x)
                         || '|' || pg_get_expr(pol.polqual, pol.polrelid) || '|' || pg_get_expr(pol.polwithcheck, pol.polrelid), E'\n' order by c.relname)
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
           where pol.polname = 'aal2_gate' and pol.polrelid = any (array['public.bins'::regclass, 'public.custom_field_definitions'::regclass, 'public.customer_users'::regclass, 'public.exception_evidence'::regclass, 'public.idempotency_keys'::regclass, 'public.item_display_group_members'::regclass, 'public.procedure_categories'::regclass, 'public.procedure_videos'::regclass, 'public.receipt_lines'::regclass, 'public.size_count_sessions'::regclass, 'public.size_count_training_samples'::regclass, 'public.size_scale_values'::regclass])),
          $r$bins|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
custom_field_definitions|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
customer_users|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
exception_evidence|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
idempotency_keys|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
item_display_group_members|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
procedure_categories|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
procedure_videos|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
receipt_lines|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
size_count_sessions|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
size_count_training_samples|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
size_scale_values|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)$r$,
  'S1: aal2_gate is on exactly the 12 table(s) of this file, one RESTRICTIVE rule each, for all commands, to authenticated only, the expression one call of the helper in a sub-select in both clauses');

select is(pg_temp.pins('post'), '', 'S2: the rules of each table are the ones it had and aal2_gate (md5 of the catalog deparse, each rule''s roles sorted by name)');

select is((select count(*) from pg_policy where polname like 'aal2\_gate%' and polrelid = any (array['public.bins'::regclass, 'public.custom_field_definitions'::regclass, 'public.customer_users'::regclass, 'public.exception_evidence'::regclass, 'public.idempotency_keys'::regclass, 'public.item_display_group_members'::regclass, 'public.procedure_categories'::regclass, 'public.procedure_videos'::regclass, 'public.receipt_lines'::regclass, 'public.size_count_sessions'::regclass, 'public.size_count_training_samples'::regclass, 'public.size_scale_values'::regclass])), 12::bigint,
  'S3: no rule of another name of the family is on these tables');

select is((select string_agg(c.relname, ',' order by c.relname) from pg_class c where c.oid = any (array['public.bins'::regclass, 'public.custom_field_definitions'::regclass, 'public.customer_users'::regclass, 'public.exception_evidence'::regclass, 'public.idempotency_keys'::regclass, 'public.item_display_group_members'::regclass, 'public.procedure_categories'::regclass, 'public.procedure_videos'::regclass, 'public.receipt_lines'::regclass, 'public.size_count_sessions'::regclass, 'public.size_count_training_samples'::regclass, 'public.size_scale_values'::regclass]) and (not c.relrowsecurity or c.relforcerowsecurity)), null,
  'S4: row level security is on and not forced on every table');

select is((select md5(coalesce(string_agg(c.relname || ':' || coalesce(c.relacl::text, '-') || ':' || coalesce((select string_agg(a.attname || '=' || a.attacl::text, ',' order by a.attname) from pg_attribute a where a.attrelid = c.oid and a.attacl is not null), '-'), E'\n' order by c.relname), ''))
            from pg_class c where c.oid = any (array['public.bins'::regclass, 'public.custom_field_definitions'::regclass, 'public.customer_users'::regclass, 'public.exception_evidence'::regclass, 'public.idempotency_keys'::regclass, 'public.item_display_group_members'::regclass, 'public.procedure_categories'::regclass, 'public.procedure_videos'::regclass, 'public.receipt_lines'::regclass, 'public.size_count_sessions'::regclass, 'public.size_count_training_samples'::regclass, 'public.size_scale_values'::regclass])), '4ffa217c570cd703a7c1ed145f1d02b2',
  'S5: the grants of these tables are as before (table and column privileges, md5)');

select is((select has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage')), true,
  'S6: authenticated may call the helper and use schema gate');

select is(pg_temp.probe('public.bins', $q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.bins set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-bins: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.bins', $q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.bins set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-bins: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.custom_field_definitions', $q$insert into public.custom_field_definitions (organization_id, field_key, label, field_type) values (gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.custom_field_definitions set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-custom_field_definitions: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.custom_field_definitions', $q$insert into public.custom_field_definitions (organization_id, field_key, label, field_type) values (gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.custom_field_definitions set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-custom_field_definitions: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.customer_users', $q$insert into public.customer_users (customer_id, user_id, email) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.customer_users set customer_id = customer_id$q$, 'off'), 'E1=1/P/P/1 E0=1/P/P/1 E2=1/P/P/1 NF=1/P/P/1 UV=1/P/P/1 SV=1/1/1/1 ',
  'K-customer_users: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.customer_users', $q$insert into public.customer_users (customer_id, user_id, email) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.customer_users set customer_id = customer_id$q$, 'on'), 'E1=0/P/P/0 E0=0/P/P/0 E2=1/P/P/1 NF=1/P/P/1 UV=1/P/P/1 SV=1/1/1/1 ',
  'R-customer_users: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.exception_evidence', $q$insert into public.exception_evidence (organization_id, occurrence_id, storage_path, content_type, byte_size) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 1)$q$, $q$update public.exception_evidence set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/P/P ',
  'K-exception_evidence: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.exception_evidence', $q$insert into public.exception_evidence (organization_id, occurrence_id, storage_path, content_type, byte_size) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 1)$q$, $q$update public.exception_evidence set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/P/P ',
  'R-exception_evidence: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.idempotency_keys', $q$insert into public.idempotency_keys (organization_id, scope, key, request_hash) values (gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.idempotency_keys set id = id$q$, 'off'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'K-idempotency_keys: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.idempotency_keys', $q$insert into public.idempotency_keys (organization_id, scope, key, request_hash) values (gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.idempotency_keys set id = id$q$, 'on'), 'E1=0/E/0/P E0=0/E/0/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'R-idempotency_keys: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.item_display_group_members', $q$insert into public.item_display_group_members (item_id, organization_id, group_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.item_display_group_members set item_id = item_id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/P/P/P ',
  'K-item_display_group_members: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.item_display_group_members', $q$insert into public.item_display_group_members (item_id, organization_id, group_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.item_display_group_members set item_id = item_id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/P/P/P ',
  'R-item_display_group_members: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.procedure_categories', $q$insert into public.procedure_categories (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.procedure_categories set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-procedure_categories: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.procedure_categories', $q$insert into public.procedure_categories (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.procedure_categories set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-procedure_categories: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.procedure_videos', $q$insert into public.procedure_videos (procedure_id, organization_id, storage_path) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.procedure_videos set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-procedure_videos: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.procedure_videos', $q$insert into public.procedure_videos (procedure_id, organization_id, storage_path) values (gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.procedure_videos set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-procedure_videos: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.receipt_lines', $q$insert into public.receipt_lines (receipt_id, purchase_order_line_id, item_id, qty_received_base, qty_accepted_base) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 1)$q$, $q$update public.receipt_lines set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-receipt_lines: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.receipt_lines', $q$insert into public.receipt_lines (receipt_id, purchase_order_line_id, item_id, qty_received_base, qty_accepted_base) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 1)$q$, $q$update public.receipt_lines set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-receipt_lines: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.size_count_sessions', $q$insert into public.size_count_sessions (organization_id) values (gen_random_uuid())$q$, $q$update public.size_count_sessions set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-size_count_sessions: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.size_count_sessions', $q$insert into public.size_count_sessions (organization_id) values (gen_random_uuid())$q$, $q$update public.size_count_sessions set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-size_count_sessions: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.size_count_training_samples', $q$insert into public.size_count_training_samples (organization_id, image_storage_path, size_label) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.size_count_training_samples set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-size_count_training_samples: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.size_count_training_samples', $q$insert into public.size_count_training_samples (organization_id, image_storage_path, size_label) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.size_count_training_samples set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-size_count_training_samples: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.size_scale_values', $q$insert into public.size_scale_values (size_scale_id, value, normalized, sort_order) values (gen_random_uuid(), 'x', 'x', 1)$q$, $q$update public.size_scale_values set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-size_scale_values: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.size_scale_values', $q$insert into public.size_scale_values (size_scale_id, value, normalized, sort_order) values (gen_random_uuid(), 'x', 'x', 1)$q$, $q$update public.size_scale_values set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-size_scale_values: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.mig_count('$pre_aal2_gate_g04_a$') || '/' || pg_temp.mig_count('$pre_aal2_gate_g04_b$') || '/' || pg_temp.mig_count('$lock_aal2_gate_g04$') || '/' || pg_temp.mig_count('$post_aal2_gate_g04_a$') || '/' || pg_temp.mig_count('$post_aal2_gate_g04_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', null) ~ '^55000:aal2_gate_g04_preflight:.*exist already on', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint aal2_gate_g04_preflight)');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_aal2_gate_g04_b$', null), 'ok/ok',
  'A2: on the tables as they were before the migration (aal2_gate removed) the preflight passes');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.bins for select to authenticated using (true)') ~ '^55000:aal2_gate_g04_preflight:.* rules drifted on: bins;',
          true,
  'A3: a rule of any other name on a table makes the preflight stop (the table is named)');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off(); drop policy "size_scale_values_select" on public.size_scale_values') ~ '^55000:aal2_gate_g04_preflight:.* rules drifted on: size_scale_values;',
          true,
  'A4: a missing existing rule makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off(); alter policy "bins_delete" on public.bins to service_role') ~ '^55000:aal2_gate_g04_preflight:.* rules drifted on: bins;',
          true,
  'A5: a changed existing rule (its roles) makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off(); alter table public.bins force row level security') ~ '^55000:aal2_gate_g04_preflight:.*missing or drifted.*: bins;',
          true,
  'A6: forced row level security makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off(); alter table public.size_scale_values disable row level security') ~ '^55000:aal2_gate_g04_preflight:.*missing or drifted.*: size_scale_values;',
          true,
  'A7: row level security off makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g04_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop (read from the ACL)');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:aal2_gate_g04_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:aal2_gate_g04_preflight:.*drifted \(md5',
          true,
  'A10: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', 'select pg_temp.gate_off()', 'if not r.definer or r.owner <> ''postgres'' or r.cfg <> ''search_path=""'' then', 'if true then') ~ '^55000:aal2_gate_g04_preflight:.*posture drifted',
          true,
  'A11: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');

select is(pg_temp.try_block('$pre_aal2_gate_g04_a$', null, 'like ''aal2\_gate%''', 'like ''zz\_none%''') ~ '^55000:aal2_gate_g04_preflight:.*rules drifted on',
          true,
  'A12: with the check for a second run taken out, the pinned rule lists still stop a second run (a second line of defence)');

select is(pg_temp.locks_after(pg_temp.mig('$lock_aal2_gate_g04$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.bins', 'public.custom_field_definitions', 'public.customer_users', 'public.exception_evidence', 'public.idempotency_keys', 'public.item_display_group_members', 'public.procedure_categories', 'public.procedure_videos', 'public.receipt_lines', 'public.size_count_sessions', 'public.size_count_training_samples', 'public.size_scale_values']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A13: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');

select is(pg_temp.try_block('$post_aal2_gate_g04_a$', null) || '/' || pg_temp.try_block('$post_aal2_gate_g04_b$', null), 'ok/ok',
  'A15: the post-check passes on the state the migration leaves');

select is(pg_temp.try_block('$post_aal2_gate_g04_a$', 'select pg_temp.gate_off()') ~ '^55000:aal2_gate_g04_postcheck:.*rules drifted on: bins, custom_field_definitions, customer_users, exception_evidence, idempotency_keys, item_display_group_members, procedure_categories, procedure_videos, receipt_lines, size_count_sessions, size_count_training_samples, size_scale_values;',
          true,
  'A16: the post-check stops on the tables without the new rules (all named)');

select is(pg_temp.try_block('$post_aal2_gate_g04_a$', 'drop policy aal2_gate on public.bins') ~ '^55000:aal2_gate_g04_postcheck:.*rules drifted on: bins;'
          and pg_temp.try_block('$post_aal2_gate_g04_a$', 'drop policy aal2_gate on public.size_scale_values') ~ '^55000:aal2_gate_g04_postcheck:.*rules drifted on: size_scale_values;',
          true,
  'A17: the post-check stops when the rule is missing on the first or on the last table');

select is(pg_temp.try_block('$post_aal2_gate_g04_a$', 'alter policy aal2_gate on public.bins using (true)') ~ '^55000:aal2_gate_g04_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g04_a$', 'alter policy aal2_gate on public.size_scale_values with check (true)') ~ '^55000:aal2_gate_g04_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g04_a$', 'alter policy aal2_gate on public.bins to public') ~ '^55000:aal2_gate_g04_postcheck:.*drifted',
          true,
  'A18: the post-check stops when the rule''s clause or role is changed');

select is(pg_temp.try_block('$post_aal2_gate_g04_a$', 'create policy zz_probe on public.size_scale_values as restrictive for select to authenticated using (true)') ~ '^55000:aal2_gate_g04_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g04_a$', 'alter policy "bins_delete" on public.bins to service_role') ~ '^55000:aal2_gate_g04_postcheck:.*drifted',
          true,
  'A19: the post-check stops on an extra rule and on a changed old rule');

select is(pg_temp.try_block('$post_aal2_gate_g04_a$', 'alter table public.bins disable row level security') ~ '^55000:aal2_gate_g04_postcheck:.*row level security drifted on: bins'
          and pg_temp.try_block('$post_aal2_gate_g04_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g04_postcheck:.*not callable',
          true,
  'A20: the post-check stops when row level security is off and when the helper is not callable by authenticated');

select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%quiet_rows_04_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A21: the last recorded statement resets lock_timeout');

select is(pg_temp.try_block('$pre_aal2_gate_g04_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g04_preflight:.*answered blind'
          and pg_temp.try_block('$pre_aal2_gate_g04_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:aal2_gate_g04_preflight:.*answered catalog'
          and pg_temp.try_block('$pre_aal2_gate_g04_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g04_preflight:.*'
          and pg_temp.try_block('$pre_aal2_gate_g04_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A22: the readiness check stops the preflight (55000, hint aal2_gate_g04_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok');

select is(pg_temp.try_block('$post_aal2_gate_g04_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g04_postcheck:.*answered blind'
          and pg_temp.try_block('$post_aal2_gate_g04_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g04_postcheck:.*'
          and pg_temp.try_block('$post_aal2_gate_g04_b$', null) = 'ok',
          true,
  'A23: the post-check stops on the same states and passes when the state is ok');

select is(pg_temp.probe('public.bins', $q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.bins set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-first: with the expression widened to true in both clauses on bins, the enrolled account at aal1 is no longer refused (so the assertion R-bins is what refuses it)');

select is(pg_temp.probe('public.bins', $q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.bins set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-first: with the rule permissive instead of restrictive on bins, the enrolled account at aal1 is no longer refused (so the assertion R-bins is what refuses it)');

select is(pg_temp.probe('public.bins', $q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.bins set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-first: with the rule missing on bins, the enrolled account at aal1 is no longer refused (so the assertion R-bins is what refuses it)');

select is(pg_temp.probe('public.size_scale_values', $q$insert into public.size_scale_values (size_scale_id, value, normalized, sort_order) values (gen_random_uuid(), 'x', 'x', 1)$q$, $q$update public.size_scale_values set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-last: with the expression widened to true in both clauses on size_scale_values, the enrolled account at aal1 is no longer refused (so the assertion R-size_scale_values is what refuses it)');

select is(pg_temp.probe('public.size_scale_values', $q$insert into public.size_scale_values (size_scale_id, value, normalized, sort_order) values (gen_random_uuid(), 'x', 'x', 1)$q$, $q$update public.size_scale_values set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-last: with the rule permissive instead of restrictive on size_scale_values, the enrolled account at aal1 is no longer refused (so the assertion R-size_scale_values is what refuses it)');

select is(pg_temp.probe('public.size_scale_values', $q$insert into public.size_scale_values (size_scale_id, value, normalized, sort_order) values (gen_random_uuid(), 'x', 'x', 1)$q$, $q$update public.size_scale_values set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-last: with the rule missing on size_scale_values, the enrolled account at aal1 is no longer refused (so the assertion R-size_scale_values is what refuses it)');

select is(pg_temp.pins('post'), '', 'Z1: after every undone attempt the rules of the tables are still the pinned ones');

select is(pg_temp.pins('pre', 'select pg_temp.gate_off()'), '', 'Z2: with aal2_gate removed (undone) the rules are exactly the ones the preflight pins');

select * from finish();
rollback;
