-- supabase/tests/0595_quiet_rows_01_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0595: one RESTRICTIVE rule named aal2_gate, for all
-- commands, to authenticated, on each of these 12 tables: activity_logs, approvals, import_job_errors, import_jobs, inventory_stock, item_display_groups, org_daily_movement_stats, org_daily_stats, outbox_events, putaway_moves, size_count_adjustments, tolerance_profiles.
--   USING and WITH CHECK  (select gate.session_meets_mfa())
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads no row, writes no
-- row and has its insert refused. A session at the second level, an account
-- with no verified factor (or only an unverified one) and the service role are
-- as they were. The rules the tables already have are not touched.
--
-- NUMBER: no check reads 0595. The recorded statements are found by the
-- migration's name (quiet_rows_01_need_the_authenticator_code) and its blocks by their dollar tags, so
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
-- a0595000. begin/rollback: nothing leaks.

-- Re-pinned by 0621: the grants pin and the probes of inventory_stock and putaway_moves read the state in which the API roles hold no privilege on them.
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
  if pg_temp.at0639('approvals', 'approvals_select', '3c2fb59265fb99c8c93832225039b18a') then alter policy approvals_select on public.approvals using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = approvals.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('inventory_stock', 'inventory_stock_select', 'f762c9b61b30661cb4dad6d25babb1c3') then alter policy inventory_stock_select on public.inventory_stock using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = inventory_stock.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('putaway_moves', 'putaway_moves_select', '003fef6411308cb35e981d1a21d93cb6') then alter policy putaway_moves_select on public.putaway_moves using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = putaway_moves.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('tolerance_profiles', 'tolerance_profiles_select', 'd2107d7589f14ba8a8e6ace5768662c8') then alter policy tolerance_profiles_select on public.tolerance_profiles using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = tolerance_profiles.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
end $$;
select plan(61);

\set en '\'a0595000-0000-4000-8000-0000000000a1\''
\set nf '\'a0595000-0000-4000-8000-0000000000a2\''
\set uv '\'a0595000-0000-4000-8000-0000000000a3\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6g.invalid', '{}'::jsonb
  from unnest(array[:en, :nf, :uv]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0595000-0000-4000-8000-000000000f01', :en, 'f en', 'totp', 'verified',   now(), now()),
  ('a0595000-0000-4000-8000-000000000f03', :uv, 'f uv', 'totp', 'unverified', now(), now());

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
  foreach t in array array['activity_logs', 'approvals', 'import_job_errors', 'import_jobs', 'inventory_stock', 'item_display_groups', 'org_daily_movement_stats', 'org_daily_stats', 'outbox_events', 'putaway_moves', 'size_count_adjustments', 'tolerance_profiles'] loop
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
    ('activity_logs', 'd129efd0c964c747ccd85139d509c312'),
    ('approvals', '839aa15893784379b5cd3c7d802ee0b3'),
    ('import_job_errors', '8d8fd54da142ad2a7996b4cf817ab0df'),
    ('import_jobs', '9ab7b9e4817d0867aa502e0b4bb0e566'),
    ('inventory_stock', '61aba3d5880bad8a897a1707579291a4'),
    ('item_display_groups', '68de207ef9f53b4fa71da71b951d3cd8'),
    ('org_daily_movement_stats', '073af6f38aacc2fd21874ceb6aee6867'),
    ('org_daily_stats', '66627b2923494fb265e8e33839d70143'),
    ('outbox_events', '43f827aa2a97b91b273aab4d34cbdc6f'),
    ('putaway_moves', '5761f130ab35458fb83a0da0694ddd9f'),
    ('size_count_adjustments', 'acedc23c960e948d455e918f29a64110'),
    ('tolerance_profiles', '933b26eaab5ec1ec92b64f198f673821')) as w(tbl, want_pre)
      join (values
    ('activity_logs', '46100761ac3d3b31cf623e9666624760'),
    ('approvals', '8dd41b80c17f9ad82ed2eb4b1b3d32fa'),
    ('import_job_errors', '7314a7c272c235eca059ba407cf8bdc5'),
    ('import_jobs', '79fb7464e90a61c19c5a3de39161bcc8'),
    ('inventory_stock', '22faac637b347378c00ef782cc9bec28'),
    ('item_display_groups', 'bd8335c40bc0e8d3333e8c94c94a1a70'),
    ('org_daily_movement_stats', 'a91c5adac3ab4cabed2fc5b3bdc2a9f0'),
    ('org_daily_stats', 'f29df354e215e9a7a3df92bb930f3abd'),
    ('outbox_events', 'ab8b57ee79c45af464353fb56539822a'),
    ('putaway_moves', 'c12399d8939454c870393da589c4cf87'),
    ('size_count_adjustments', 'f15b2c463a74d8d9535b844496209fd8'),
    ('tolerance_profiles', '03860d2e0763974c0afb721e19d5f3c6')) as q(tbl, want_post) on q.tbl = w.tbl
     where case when p_which = 'pre' then w.want_pre else q.want_post end is distinct from (
            select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
              from pg_policy pol
             where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG01', message = 'undo';
  exception when sqlstate 'XXG01' then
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
   where m.name like '%quiet_rows_01_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_01_need_the_authenticator_code' and position(p_tag in st) > 0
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
    raise exception using errcode = 'XXG01', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXG01' then return 'ok'; end if;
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
    raise exception using errcode = 'XXG01', message = 'undo';
  exception when sqlstate 'XXG01' then
    null;
  end;
  return v;
end $$;

select is((select string_agg(c.relname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|' || (select string_agg(x::regrole::text, ',' order by x::regrole::text) from unnest(pol.polroles) x)
                         || '|' || pg_get_expr(pol.polqual, pol.polrelid) || '|' || pg_get_expr(pol.polwithcheck, pol.polrelid), E'\n' order by c.relname)
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
           where pol.polname = 'aal2_gate' and pol.polrelid = any (array['public.activity_logs'::regclass, 'public.approvals'::regclass, 'public.import_job_errors'::regclass, 'public.import_jobs'::regclass, 'public.inventory_stock'::regclass, 'public.item_display_groups'::regclass, 'public.org_daily_movement_stats'::regclass, 'public.org_daily_stats'::regclass, 'public.outbox_events'::regclass, 'public.putaway_moves'::regclass, 'public.size_count_adjustments'::regclass, 'public.tolerance_profiles'::regclass])),
          $r$activity_logs|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
approvals|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
import_job_errors|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
import_jobs|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
inventory_stock|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
item_display_groups|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
org_daily_movement_stats|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
org_daily_stats|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
outbox_events|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
putaway_moves|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
size_count_adjustments|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
tolerance_profiles|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)$r$,
  'S1: aal2_gate is on exactly the 12 table(s) of this file, one RESTRICTIVE rule each, for all commands, to authenticated only, the expression one call of the helper in a sub-select in both clauses');

select is(pg_temp.pins('post'), '', 'S2: the rules of each table are the ones it had and aal2_gate (md5 of the catalog deparse, each rule''s roles sorted by name)');

select is((select count(*) from pg_policy where polname like 'aal2\_gate%' and polrelid = any (array['public.activity_logs'::regclass, 'public.approvals'::regclass, 'public.import_job_errors'::regclass, 'public.import_jobs'::regclass, 'public.inventory_stock'::regclass, 'public.item_display_groups'::regclass, 'public.org_daily_movement_stats'::regclass, 'public.org_daily_stats'::regclass, 'public.outbox_events'::regclass, 'public.putaway_moves'::regclass, 'public.size_count_adjustments'::regclass, 'public.tolerance_profiles'::regclass])), 12::bigint,
  'S3: no rule of another name of the family is on these tables');

select is((select string_agg(c.relname, ',' order by c.relname) from pg_class c where c.oid = any (array['public.activity_logs'::regclass, 'public.approvals'::regclass, 'public.import_job_errors'::regclass, 'public.import_jobs'::regclass, 'public.inventory_stock'::regclass, 'public.item_display_groups'::regclass, 'public.org_daily_movement_stats'::regclass, 'public.org_daily_stats'::regclass, 'public.outbox_events'::regclass, 'public.putaway_moves'::regclass, 'public.size_count_adjustments'::regclass, 'public.tolerance_profiles'::regclass]) and (not c.relrowsecurity or c.relforcerowsecurity)), null,
  'S4: row level security is on and not forced on every table');

select is((select md5(coalesce(string_agg(c.relname || ':' || coalesce(c.relacl::text, '-') || ':' || coalesce((select string_agg(a.attname || '=' || a.attacl::text, ',' order by a.attname) from pg_attribute a where a.attrelid = c.oid and a.attacl is not null), '-'), E'\n' order by c.relname), ''))
            from pg_class c where c.oid = any (array['public.activity_logs'::regclass, 'public.approvals'::regclass, 'public.import_job_errors'::regclass, 'public.import_jobs'::regclass, 'public.inventory_stock'::regclass, 'public.item_display_groups'::regclass, 'public.org_daily_movement_stats'::regclass, 'public.org_daily_stats'::regclass, 'public.outbox_events'::regclass, 'public.putaway_moves'::regclass, 'public.size_count_adjustments'::regclass, 'public.tolerance_profiles'::regclass])), '3a5e928571b1da927020557a4179ac9c',
  'S5: the grants of these tables are as before (table and column privileges, md5)');

select is((select has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage')), true,
  'S6: authenticated may call the helper and use schema gate');

select is(pg_temp.probe('public.activity_logs', $q$insert into public.activity_logs (organization_id, entity_type, action) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.activity_logs set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-activity_logs: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.activity_logs', $q$insert into public.activity_logs (organization_id, entity_type, action) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.activity_logs set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-activity_logs: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.approvals', $q$insert into public.approvals (organization_id, type, related_type, payload) values (gen_random_uuid(), 'x', 'x', '{}')$q$, $q$update public.approvals set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-approvals: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.approvals', $q$insert into public.approvals (organization_id, type, related_type, payload) values (gen_random_uuid(), 'x', 'x', '{}')$q$, $q$update public.approvals set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-approvals: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.import_job_errors', $q$insert into public.import_job_errors (import_job_id) values (gen_random_uuid())$q$, $q$update public.import_job_errors set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-import_job_errors: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.import_job_errors', $q$insert into public.import_job_errors (import_job_id) values (gen_random_uuid())$q$, $q$update public.import_job_errors set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-import_job_errors: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.import_jobs', $q$insert into public.import_jobs (organization_id, user_id, entity, storage_path) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.import_jobs set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-import_jobs: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.import_jobs', $q$insert into public.import_jobs (organization_id, user_id, entity, storage_path) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.import_jobs set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-import_jobs: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.inventory_stock', $q$insert into public.inventory_stock (organization_id, warehouse_id, bin_id, item_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.inventory_stock set id = id$q$, 'off'), 'E1=P/P/P/P E0=P/P/P/P E2=P/P/P/P NF=P/P/P/P UV=P/P/P/P SV=1/1/1/1 ',
  'K-inventory_stock: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.inventory_stock', $q$insert into public.inventory_stock (organization_id, warehouse_id, bin_id, item_id) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid())$q$, $q$update public.inventory_stock set id = id$q$, 'on'), 'E1=P/P/P/P E0=P/P/P/P E2=P/P/P/P NF=P/P/P/P UV=P/P/P/P SV=1/1/1/1 ',
  'R-inventory_stock: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.item_display_groups', $q$insert into public.item_display_groups (organization_id, item_type, name) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.item_display_groups set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/P/P/P ',
  'K-item_display_groups: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.item_display_groups', $q$insert into public.item_display_groups (organization_id, item_type, name) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.item_display_groups set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/P/P/P ',
  'R-item_display_groups: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.org_daily_movement_stats', $q$insert into public.org_daily_movement_stats (organization_id, day, movement_type) values (gen_random_uuid(), current_date, 'x')$q$, $q$update public.org_daily_movement_stats set organization_id = organization_id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-org_daily_movement_stats: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.org_daily_movement_stats', $q$insert into public.org_daily_movement_stats (organization_id, day, movement_type) values (gen_random_uuid(), current_date, 'x')$q$, $q$update public.org_daily_movement_stats set organization_id = organization_id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-org_daily_movement_stats: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.org_daily_stats', $q$insert into public.org_daily_stats (organization_id, day) values (gen_random_uuid(), current_date)$q$, $q$update public.org_daily_stats set organization_id = organization_id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-org_daily_stats: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.org_daily_stats', $q$insert into public.org_daily_stats (organization_id, day) values (gen_random_uuid(), current_date)$q$, $q$update public.org_daily_stats set organization_id = organization_id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-org_daily_stats: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.outbox_events', $q$insert into public.outbox_events (organization_id, topic, aggregate_type, payload) values (gen_random_uuid(), 'x', 'x', '{}')$q$, $q$update public.outbox_events set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-outbox_events: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.outbox_events', $q$insert into public.outbox_events (organization_id, topic, aggregate_type, payload) values (gen_random_uuid(), 'x', 'x', '{}')$q$, $q$update public.outbox_events set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-outbox_events: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.putaway_moves', $q$insert into public.putaway_moves (organization_id, warehouse_id, item_id, from_bin_id, to_bin_id, qty_base, movement_type) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 'x')$q$, $q$update public.putaway_moves set id = id$q$, 'off'), 'E1=P/P/P/P E0=P/P/P/P E2=P/P/P/P NF=P/P/P/P UV=P/P/P/P SV=1/1/1/1 ',
  'K-putaway_moves: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.putaway_moves', $q$insert into public.putaway_moves (organization_id, warehouse_id, item_id, from_bin_id, to_bin_id, qty_base, movement_type) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 'x')$q$, $q$update public.putaway_moves set id = id$q$, 'on'), 'E1=P/P/P/P E0=P/P/P/P E2=P/P/P/P NF=P/P/P/P UV=P/P/P/P SV=1/1/1/1 ',
  'R-putaway_moves: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.size_count_adjustments', $q$insert into public.size_count_adjustments (session_id, organization_id, size, previous_quantity, new_quantity, delta) values (gen_random_uuid(), gen_random_uuid(), 'x', 1, 1, 1)$q$, $q$update public.size_count_adjustments set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-size_count_adjustments: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.size_count_adjustments', $q$insert into public.size_count_adjustments (session_id, organization_id, size, previous_quantity, new_quantity, delta) values (gen_random_uuid(), gen_random_uuid(), 'x', 1, 1, 1)$q$, $q$update public.size_count_adjustments set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-size_count_adjustments: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.tolerance_profiles', $q$insert into public.tolerance_profiles (organization_id) values (gen_random_uuid())$q$, $q$update public.tolerance_profiles set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-tolerance_profiles: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.tolerance_profiles', $q$insert into public.tolerance_profiles (organization_id) values (gen_random_uuid())$q$, $q$update public.tolerance_profiles set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-tolerance_profiles: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.mig_count('$pre_aal2_gate_g01_a$') || '/' || pg_temp.mig_count('$pre_aal2_gate_g01_b$') || '/' || pg_temp.mig_count('$lock_aal2_gate_g01$') || '/' || pg_temp.mig_count('$post_aal2_gate_g01_a$') || '/' || pg_temp.mig_count('$post_aal2_gate_g01_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', null) ~ '^55000:aal2_gate_g01_preflight:.*exist already on', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint aal2_gate_g01_preflight)');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_aal2_gate_g01_b$', null), 'ok/ok',
  'A2: on the tables as they were before the migration (aal2_gate removed) the preflight passes');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.activity_logs for select to authenticated using (true)') ~ '^55000:aal2_gate_g01_preflight:.* rules drifted on: activity_logs;',
          true,
  'A3: a rule of any other name on a table makes the preflight stop (the table is named)');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off(); drop policy "tolerance_profiles_select" on public.tolerance_profiles') ~ '^55000:aal2_gate_g01_preflight:.* rules drifted on: tolerance_profiles;',
          true,
  'A4: a missing existing rule makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off(); alter policy "activity_logs_select" on public.activity_logs to service_role') ~ '^55000:aal2_gate_g01_preflight:.* rules drifted on: activity_logs;',
          true,
  'A5: a changed existing rule (its roles) makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off(); alter table public.activity_logs force row level security') ~ '^55000:aal2_gate_g01_preflight:.*missing or drifted.*: activity_logs;',
          true,
  'A6: forced row level security makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off(); alter table public.tolerance_profiles disable row level security') ~ '^55000:aal2_gate_g01_preflight:.*missing or drifted.*: tolerance_profiles;',
          true,
  'A7: row level security off makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g01_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop (read from the ACL)');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:aal2_gate_g01_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:aal2_gate_g01_preflight:.*drifted \(md5',
          true,
  'A10: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', 'select pg_temp.gate_off()', 'if not r.definer or r.owner <> ''postgres'' or r.cfg <> ''search_path=""'' then', 'if true then') ~ '^55000:aal2_gate_g01_preflight:.*posture drifted',
          true,
  'A11: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');

select is(pg_temp.try_block('$pre_aal2_gate_g01_a$', null, 'like ''aal2\_gate%''', 'like ''zz\_none%''') ~ '^55000:aal2_gate_g01_preflight:.*rules drifted on',
          true,
  'A12: with the check for a second run taken out, the pinned rule lists still stop a second run (a second line of defence)');

select is(pg_temp.locks_after(pg_temp.mig('$lock_aal2_gate_g01$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.activity_logs', 'public.approvals', 'public.import_job_errors', 'public.import_jobs', 'public.inventory_stock', 'public.item_display_groups', 'public.org_daily_movement_stats', 'public.org_daily_stats', 'public.outbox_events', 'public.putaway_moves', 'public.size_count_adjustments', 'public.tolerance_profiles']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A13: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');

select is(pg_temp.try_block('$post_aal2_gate_g01_a$', null) || '/' || pg_temp.try_block('$post_aal2_gate_g01_b$', null), 'ok/ok',
  'A15: the post-check passes on the state the migration leaves');

select is(pg_temp.try_block('$post_aal2_gate_g01_a$', 'select pg_temp.gate_off()') ~ '^55000:aal2_gate_g01_postcheck:.*rules drifted on: activity_logs, approvals, import_job_errors, import_jobs, inventory_stock, item_display_groups, org_daily_movement_stats, org_daily_stats, outbox_events, putaway_moves, size_count_adjustments, tolerance_profiles;',
          true,
  'A16: the post-check stops on the tables without the new rules (all named)');

select is(pg_temp.try_block('$post_aal2_gate_g01_a$', 'drop policy aal2_gate on public.activity_logs') ~ '^55000:aal2_gate_g01_postcheck:.*rules drifted on: activity_logs;'
          and pg_temp.try_block('$post_aal2_gate_g01_a$', 'drop policy aal2_gate on public.tolerance_profiles') ~ '^55000:aal2_gate_g01_postcheck:.*rules drifted on: tolerance_profiles;',
          true,
  'A17: the post-check stops when the rule is missing on the first or on the last table');

select is(pg_temp.try_block('$post_aal2_gate_g01_a$', 'alter policy aal2_gate on public.activity_logs using (true)') ~ '^55000:aal2_gate_g01_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g01_a$', 'alter policy aal2_gate on public.tolerance_profiles with check (true)') ~ '^55000:aal2_gate_g01_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g01_a$', 'alter policy aal2_gate on public.activity_logs to public') ~ '^55000:aal2_gate_g01_postcheck:.*drifted',
          true,
  'A18: the post-check stops when the rule''s clause or role is changed');

select is(pg_temp.try_block('$post_aal2_gate_g01_a$', 'create policy zz_probe on public.tolerance_profiles as restrictive for select to authenticated using (true)') ~ '^55000:aal2_gate_g01_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g01_a$', 'alter policy "activity_logs_select" on public.activity_logs to service_role') ~ '^55000:aal2_gate_g01_postcheck:.*drifted',
          true,
  'A19: the post-check stops on an extra rule and on a changed old rule');

select is(pg_temp.try_block('$post_aal2_gate_g01_a$', 'alter table public.activity_logs disable row level security') ~ '^55000:aal2_gate_g01_postcheck:.*row level security drifted on: activity_logs'
          and pg_temp.try_block('$post_aal2_gate_g01_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g01_postcheck:.*not callable',
          true,
  'A20: the post-check stops when row level security is off and when the helper is not callable by authenticated');

select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%quiet_rows_01_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A21: the last recorded statement resets lock_timeout');

select is(pg_temp.try_block('$pre_aal2_gate_g01_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g01_preflight:.*answered blind'
          and pg_temp.try_block('$pre_aal2_gate_g01_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:aal2_gate_g01_preflight:.*answered catalog'
          and pg_temp.try_block('$pre_aal2_gate_g01_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g01_preflight:.*'
          and pg_temp.try_block('$pre_aal2_gate_g01_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A22: the readiness check stops the preflight (55000, hint aal2_gate_g01_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok');

select is(pg_temp.try_block('$post_aal2_gate_g01_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g01_postcheck:.*answered blind'
          and pg_temp.try_block('$post_aal2_gate_g01_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g01_postcheck:.*'
          and pg_temp.try_block('$post_aal2_gate_g01_b$', null) = 'ok',
          true,
  'A23: the post-check stops on the same states and passes when the state is ok');

select is(pg_temp.probe('public.activity_logs', $q$insert into public.activity_logs (organization_id, entity_type, action) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.activity_logs set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-first: with the expression widened to true in both clauses on activity_logs, the enrolled account at aal1 is no longer refused (so the assertion R-activity_logs is what refuses it)');

select is(pg_temp.probe('public.activity_logs', $q$insert into public.activity_logs (organization_id, entity_type, action) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.activity_logs set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-first: with the rule permissive instead of restrictive on activity_logs, the enrolled account at aal1 is no longer refused (so the assertion R-activity_logs is what refuses it)');

select is(pg_temp.probe('public.activity_logs', $q$insert into public.activity_logs (organization_id, entity_type, action) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.activity_logs set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-first: with the rule missing on activity_logs, the enrolled account at aal1 is no longer refused (so the assertion R-activity_logs is what refuses it)');

select is(pg_temp.probe('public.tolerance_profiles', $q$insert into public.tolerance_profiles (organization_id) values (gen_random_uuid())$q$, $q$update public.tolerance_profiles set id = id$q$, 'open'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'M-open-last: with the expression widened to true in both clauses on tolerance_profiles, the enrolled account at aal1 is no longer refused (so the assertion R-tolerance_profiles is what refuses it)');

select is(pg_temp.probe('public.tolerance_profiles', $q$insert into public.tolerance_profiles (organization_id) values (gen_random_uuid())$q$, $q$update public.tolerance_profiles set id = id$q$, 'perm'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'M-perm-last: with the rule permissive instead of restrictive on tolerance_profiles, the enrolled account at aal1 is no longer refused (so the assertion R-tolerance_profiles is what refuses it)');

select is(pg_temp.probe('public.tolerance_profiles', $q$insert into public.tolerance_profiles (organization_id) values (gen_random_uuid())$q$, $q$update public.tolerance_profiles set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'M-off-last: with the rule missing on tolerance_profiles, the enrolled account at aal1 is no longer refused (so the assertion R-tolerance_profiles is what refuses it)');

select is(pg_temp.pins('post'), '', 'Z1: after every undone attempt the rules of the tables are still the pinned ones');

select is(pg_temp.pins('pre', 'select pg_temp.gate_off()'), '', 'Z2: with aal2_gate removed (undone) the rules are exactly the ones the preflight pins');

select * from finish();
rollback;
