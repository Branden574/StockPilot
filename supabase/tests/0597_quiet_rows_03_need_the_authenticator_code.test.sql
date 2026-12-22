-- supabase/tests/0597_quiet_rows_03_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0597: one RESTRICTIVE rule named aal2_gate, for all
-- commands, to authenticated, on each of these 12 tables: ai_chat_sessions, customer_catalog, cycle_count_ai_scans, exception_sync_state, export_presets, lot_pick_events, mfa_recovery_codes, price_list_items, price_lists, return_exchange_lines, saved_views, size_count_events.
--   USING and WITH CHECK  (select gate.session_meets_mfa())
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads no row, writes no
-- row and has its insert refused. A session at the second level, an account
-- with no verified factor (or only an unverified one) and the service role are
-- as they were. The rules the tables already have are not touched.
--
-- NUMBER: no check reads 0597. The recorded statements are found by the
-- migration's name (quiet_rows_03_need_the_authenticator_code) and its blocks by their dollar tags, so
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
-- a0597000. begin/rollback: nothing leaks.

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
  if pg_temp.at0639('ai_chat_sessions', 'ai_chat_sessions_delete', '675e0d53b94e9b94ea480a01bbe8919a') then alter policy ai_chat_sessions_delete on public.ai_chat_sessions using (((user_id = auth.uid()) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member))); end if;
  if pg_temp.at0639('ai_chat_sessions', 'ai_chat_sessions_insert', 'c888211a7f26ad6736ba9992b3a7bf5e') then alter policy ai_chat_sessions_insert on public.ai_chat_sessions with check (((user_id = auth.uid()) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member))); end if;
  if pg_temp.at0639('ai_chat_sessions', 'ai_chat_sessions_select', '675e0d53b94e9b94ea480a01bbe8919a') then alter policy ai_chat_sessions_select on public.ai_chat_sessions using (((user_id = auth.uid()) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member))); end if;
  if pg_temp.at0639('ai_chat_sessions', 'ai_chat_sessions_update', 'f0e3f6e7d44023b85607bf39612464b3') then alter policy ai_chat_sessions_update on public.ai_chat_sessions using (((user_id = auth.uid()) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member))) with check (((user_id = auth.uid()) AND ( SELECT public.is_org_member(ai_chat_sessions.organization_id) AS is_org_member))); end if;
  if pg_temp.at0639('lot_pick_events', 'lot_pick_events_select', 'ca47b68994313b1be8fedc2801699c2e') then alter policy lot_pick_events_select on public.lot_pick_events using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = lot_pick_events.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('mfa_recovery_codes', 'mfa_recovery_codes_own', '1caab7729f194c8d4a025df49dce2a86') then alter policy mfa_recovery_codes_own on public.mfa_recovery_codes using ((user_id = auth.uid())); end if;
  if pg_temp.at0639('saved_views', 'saved_views_owner_delete', 'c4f88de68097e2838a2de744e2bf0dee') then alter policy saved_views_owner_delete on public.saved_views using (((user_id = auth.uid()) AND public.is_org_member(organization_id))); end if;
  if pg_temp.at0639('saved_views', 'saved_views_owner_insert', '211ec74dc9d275c133bb90d5f5a4e217') then alter policy saved_views_owner_insert on public.saved_views with check (((user_id = auth.uid()) AND public.is_org_member(organization_id))); end if;
  if pg_temp.at0639('saved_views', 'saved_views_owner_update', '5f993a20e973a07da64fa148788e25b6') then alter policy saved_views_owner_update on public.saved_views using (((user_id = auth.uid()) AND public.is_org_member(organization_id))) with check (((user_id = auth.uid()) AND public.is_org_member(organization_id))); end if;
  if pg_temp.at0639('saved_views', 'saved_views_visible_to_org_or_owner', 'f3fd1bc6d377cb328ec6005235ef64c9') then alter policy saved_views_visible_to_org_or_owner on public.saved_views using (((user_id = auth.uid()) OR ((is_shared = true) AND (organization_id IN ( SELECT organization_members.organization_id FROM public.organization_members WHERE ((organization_members.user_id = auth.uid()) AND (organization_members.accepted_at IS NOT NULL))))))); end if;
end $$;
select plan(61);

\set en '\'a0597000-0000-4000-8000-0000000000a1\''
\set nf '\'a0597000-0000-4000-8000-0000000000a2\''
\set uv '\'a0597000-0000-4000-8000-0000000000a3\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6g.invalid', '{}'::jsonb
  from unnest(array[:en, :nf, :uv]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0597000-0000-4000-8000-000000000f01', :en, 'f en', 'totp', 'verified',   now(), now()),
  ('a0597000-0000-4000-8000-000000000f03', :uv, 'f uv', 'totp', 'unverified', now(), now());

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
  foreach t in array array['ai_chat_sessions', 'customer_catalog', 'cycle_count_ai_scans', 'exception_sync_state', 'export_presets', 'lot_pick_events', 'mfa_recovery_codes', 'price_list_items', 'price_lists', 'return_exchange_lines', 'saved_views', 'size_count_events'] loop
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'aal2_gate') then
      execute format('drop policy aal2_gate on public.%I', t);
    end if;
  end loop;
end $$;

-- Re-pinned by 0619: the three portal write rules are put back to their text before 0619 inside the undone blocks that read the pins.
create function pg_temp.s150_back() returns void language plpgsql as $$
begin
  alter policy customers_write on public.customers using ((select public.has_org_role(customers.organization_id, 'manager')) or (select public.has_permission(customers.organization_id, 'customers:manage'))) with check ((select public.has_org_role(customers.organization_id, 'manager')) or (select public.has_permission(customers.organization_id, 'customers:manage')));
  alter policy price_list_items_write on public.price_list_items using (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id and ((select public.has_org_role(pl.organization_id, 'manager')) or (select public.has_permission(pl.organization_id, 'customers:manage'))))) with check (exists (select 1 from public.price_lists pl where pl.id = price_list_items.price_list_id and ((select public.has_org_role(pl.organization_id, 'manager')) or (select public.has_permission(pl.organization_id, 'customers:manage')))));
  alter policy customer_catalog_write on public.customer_catalog using (exists (select 1 from public.customers cu where cu.id = customer_catalog.customer_id and ((select public.has_org_role(cu.organization_id, 'manager')) or (select public.has_permission(cu.organization_id, 'customers:manage'))))) with check (exists (select 1 from public.customers cu where cu.id = customer_catalog.customer_id and ((select public.has_org_role(cu.organization_id, 'manager')) or (select public.has_permission(cu.organization_id, 'customers:manage')))));
end $$;

-- The tables whose rules do not match the pins ('post': the pins with aal2_gate,
-- 'pre': the pins before it), after p_prep, ALWAYS undone; '' when none.
create function pg_temp.pins(p_which text, p_prep text default null) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    perform pg_temp.s150_back();
    perform set_config('search_path', 'public, extensions', true);
    select coalesce(string_agg(w.tbl, ', ' order by w.tbl), '') into v
      from (values
    ('ai_chat_sessions', 'd35cce30881049f91af895fe490d6edd'),
    ('customer_catalog', '106f3322d6ba5aa816221a0641cd4de7'),
    ('cycle_count_ai_scans', '38a979d625554040c64f8ef2df429a10'),
    ('exception_sync_state', '4e7ab1233c5aa42fee59caff48eb8073'),
    ('export_presets', '90eae3c0300a2f88329b42dd79602cd5'),
    ('lot_pick_events', '3c947dde31a41a88e2091f9827773441'),
    ('mfa_recovery_codes', '0bfd71de9807b832e5c2e3daa7f2f664'),
    ('price_list_items', '2d6a021bfbcceae80c2aa6bcd7318a6e'),
    ('price_lists', 'd2ea804df6e4cbd9683b0ad56fea3b3c'),
    ('return_exchange_lines', '7885e275f4f4d3981d5758816679e262'),
    ('saved_views', '176aa25f9ad1843f36de3575e231f8b8'),
    ('size_count_events', '0d5e3eff0127eaecd2802a9a05f5009f')) as w(tbl, want_pre)
      join (values
    ('ai_chat_sessions', '3dfa5646a1f77ddb08a9798b79ce031f'),
    ('customer_catalog', 'b067f2a0066864457ae8f421194297d1'),
    ('cycle_count_ai_scans', 'd19b753fab4d83b9dcd0b9b398f0bc98'),
    ('exception_sync_state', '41e8fcaab11d7e3ba518c4ac2ab26b04'),
    ('export_presets', '0b16c42c9816a51fce5732a53a1de704'),
    ('lot_pick_events', 'bd352bac36bb449674deac470e35224e'),
    ('mfa_recovery_codes', '84bbeaaf60f5936755d648bd3ce739f4'),
    ('price_list_items', 'f2dc5b741a710dd4264bf203f99994e3'),
    ('price_lists', '5f7b8200a55bd8b996f28ec3e3d71d16'),
    ('return_exchange_lines', 'bd6c4db4878297f932a659ef51b82b71'),
    ('saved_views', '18a8a8be9f657928cad7419a2b27ee4e'),
    ('size_count_events', 'd4159244d90c963e28a72a1515e802c3')) as q(tbl, want_post) on q.tbl = w.tbl
     where case when p_which = 'pre' then w.want_pre else q.want_post end is distinct from (
            select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
              from pg_policy pol
             where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG03', message = 'undo';
  exception when sqlstate 'XXG03' then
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
   where m.name like '%quiet_rows_03_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_03_need_the_authenticator_code' and position(p_tag in st) > 0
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
    perform pg_temp.s150_back();
    execute v_text;
    raise exception using errcode = 'XXG03', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXG03' then return 'ok'; end if;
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
    raise exception using errcode = 'XXG03', message = 'undo';
  exception when sqlstate 'XXG03' then
    null;
  end;
  return v;
end $$;

select is((select string_agg(c.relname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|' || (select string_agg(x::regrole::text, ',' order by x::regrole::text) from unnest(pol.polroles) x)
                         || '|' || pg_get_expr(pol.polqual, pol.polrelid) || '|' || pg_get_expr(pol.polwithcheck, pol.polrelid), E'\n' order by c.relname)
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
           where pol.polname = 'aal2_gate' and pol.polrelid = any (array['public.ai_chat_sessions'::regclass, 'public.customer_catalog'::regclass, 'public.cycle_count_ai_scans'::regclass, 'public.exception_sync_state'::regclass, 'public.export_presets'::regclass, 'public.lot_pick_events'::regclass, 'public.mfa_recovery_codes'::regclass, 'public.price_list_items'::regclass, 'public.price_lists'::regclass, 'public.return_exchange_lines'::regclass, 'public.saved_views'::regclass, 'public.size_count_events'::regclass])),
          $r$ai_chat_sessions|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
customer_catalog|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
cycle_count_ai_scans|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
exception_sync_state|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
export_presets|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
lot_pick_events|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
mfa_recovery_codes|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
price_list_items|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
price_lists|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
return_exchange_lines|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
saved_views|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
size_count_events|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)$r$,
  'S1: aal2_gate is on exactly the 12 table(s) of this file, one RESTRICTIVE rule each, for all commands, to authenticated only, the expression one call of the helper in a sub-select in both clauses');

select is(pg_temp.pins('post'), '', 'S2: the rules of each table are the ones it had and aal2_gate (md5 of the catalog deparse, each rule''s roles sorted by name)');

select is((select count(*) from pg_policy where polname like 'aal2\_gate%' and polrelid = any (array['public.ai_chat_sessions'::regclass, 'public.customer_catalog'::regclass, 'public.cycle_count_ai_scans'::regclass, 'public.exception_sync_state'::regclass, 'public.export_presets'::regclass, 'public.lot_pick_events'::regclass, 'public.mfa_recovery_codes'::regclass, 'public.price_list_items'::regclass, 'public.price_lists'::regclass, 'public.return_exchange_lines'::regclass, 'public.saved_views'::regclass, 'public.size_count_events'::regclass])), 12::bigint,
  'S3: no rule of another name of the family is on these tables');

select is((select string_agg(c.relname, ',' order by c.relname) from pg_class c where c.oid = any (array['public.ai_chat_sessions'::regclass, 'public.customer_catalog'::regclass, 'public.cycle_count_ai_scans'::regclass, 'public.exception_sync_state'::regclass, 'public.export_presets'::regclass, 'public.lot_pick_events'::regclass, 'public.mfa_recovery_codes'::regclass, 'public.price_list_items'::regclass, 'public.price_lists'::regclass, 'public.return_exchange_lines'::regclass, 'public.saved_views'::regclass, 'public.size_count_events'::regclass]) and (not c.relrowsecurity or c.relforcerowsecurity)), null,
  'S4: row level security is on and not forced on every table');

select is((select md5(coalesce(string_agg(c.relname || ':' || coalesce(c.relacl::text, '-') || ':' || coalesce((select string_agg(a.attname || '=' || a.attacl::text, ',' order by a.attname) from pg_attribute a where a.attrelid = c.oid and a.attacl is not null), '-'), E'\n' order by c.relname), ''))
            from pg_class c where c.oid = any (array['public.ai_chat_sessions'::regclass, 'public.customer_catalog'::regclass, 'public.cycle_count_ai_scans'::regclass, 'public.exception_sync_state'::regclass, 'public.export_presets'::regclass, 'public.lot_pick_events'::regclass, 'public.mfa_recovery_codes'::regclass, 'public.price_list_items'::regclass, 'public.price_lists'::regclass, 'public.return_exchange_lines'::regclass, 'public.saved_views'::regclass, 'public.size_count_events'::regclass])), '8e1eda7521959100f783fa19a9400383',
  'S5: the grants of these tables are as before (table and column privileges, md5)');

select is((select has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage')), true,
  'S6: authenticated may call the helper and use schema gate');

select is(pg_temp.probe('public.ai_chat_sessions', $q$insert into public.ai_chat_sessions (organization_id, user_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.ai_chat_sessions set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-ai_chat_sessions: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.ai_chat_sessions', $q$insert into public.ai_chat_sessions (organization_id, user_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.ai_chat_sessions set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-ai_chat_sessions: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.customer_catalog', $q$insert into public.customer_catalog (customer_id, item_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.customer_catalog set customer_id = customer_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-customer_catalog: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.customer_catalog', $q$insert into public.customer_catalog (customer_id, item_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.customer_catalog set customer_id = customer_id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-customer_catalog: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.cycle_count_ai_scans', $q$insert into public.cycle_count_ai_scans (organization_id, cycle_count_id, photo_storage_path, model_version) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.cycle_count_ai_scans set confirmed_at = confirmed_at$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-cycle_count_ai_scans: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.cycle_count_ai_scans', $q$insert into public.cycle_count_ai_scans (organization_id, cycle_count_id, photo_storage_path, model_version) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.cycle_count_ai_scans set confirmed_at = confirmed_at$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-cycle_count_ai_scans: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.exception_sync_state', $q$insert into public.exception_sync_state (organization_id, tracking_started_at, last_evaluated_at, last_synced_at) values (gen_random_uuid(), now(), now(), now())$q$, $q$update public.exception_sync_state set organization_id = organization_id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/P ',
  'K-exception_sync_state: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.exception_sync_state', $q$insert into public.exception_sync_state (organization_id, tracking_started_at, last_evaluated_at, last_synced_at) values (gen_random_uuid(), now(), now(), now())$q$, $q$update public.exception_sync_state set organization_id = organization_id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/P ',
  'R-exception_sync_state: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.export_presets', $q$insert into public.export_presets (organization_id, name, config) values (gen_random_uuid(), 'x', '{}')$q$, $q$update public.export_presets set id = id$q$, 'off'), 'E1=1/1/P/1 E0=1/1/P/1 E2=1/1/P/1 NF=1/1/P/1 UV=1/1/P/1 SV=1/1/1/1 ',
  'K-export_presets: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.export_presets', $q$insert into public.export_presets (organization_id, name, config) values (gen_random_uuid(), 'x', '{}')$q$, $q$update public.export_presets set id = id$q$, 'on'), 'E1=0/E/P/0 E0=0/E/P/0 E2=1/1/P/1 NF=1/1/P/1 UV=1/1/P/1 SV=1/1/1/1 ',
  'R-export_presets: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.lot_pick_events', $q$insert into public.lot_pick_events (organization_id, item_id, lot_number, qty) values (gen_random_uuid(), gen_random_uuid(), 'x', 1)$q$, $q$update public.lot_pick_events set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-lot_pick_events: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.lot_pick_events', $q$insert into public.lot_pick_events (organization_id, item_id, lot_number, qty) values (gen_random_uuid(), gen_random_uuid(), 'x', 1)$q$, $q$update public.lot_pick_events set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-lot_pick_events: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.mfa_recovery_codes', $q$insert into public.mfa_recovery_codes (user_id, code_hash) values (gen_random_uuid(), 'x')$q$, $q$update public.mfa_recovery_codes set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-mfa_recovery_codes: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.mfa_recovery_codes', $q$insert into public.mfa_recovery_codes (user_id, code_hash) values (gen_random_uuid(), 'x')$q$, $q$update public.mfa_recovery_codes set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-mfa_recovery_codes: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.price_list_items', $q$insert into public.price_list_items (price_list_id, item_id, unit_price) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.price_list_items set price_list_id = price_list_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-price_list_items: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.price_list_items', $q$insert into public.price_list_items (price_list_id, item_id, unit_price) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.price_list_items set price_list_id = price_list_id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-price_list_items: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.price_lists', $q$insert into public.price_lists (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.price_lists set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-price_lists: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.price_lists', $q$insert into public.price_lists (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.price_lists set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-price_lists: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.return_exchange_lines', $q$insert into public.return_exchange_lines (organization_id, return_id, return_line_id, requested_quantity, requested_by_kind) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 'x')$q$, $q$update public.return_exchange_lines set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'K-return_exchange_lines: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.return_exchange_lines', $q$insert into public.return_exchange_lines (organization_id, return_id, return_line_id, requested_quantity, requested_by_kind) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 'x')$q$, $q$update public.return_exchange_lines set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/1 ',
  'R-return_exchange_lines: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.saved_views', $q$insert into public.saved_views (organization_id, user_id, name, scope) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.saved_views set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-saved_views: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.saved_views', $q$insert into public.saved_views (organization_id, user_id, name, scope) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.saved_views set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-saved_views: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.size_count_events', $q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.size_count_events set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-size_count_events: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.size_count_events', $q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.size_count_events set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-size_count_events: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.mig_count('$pre_aal2_gate_g03_a$') || '/' || pg_temp.mig_count('$pre_aal2_gate_g03_b$') || '/' || pg_temp.mig_count('$lock_aal2_gate_g03$') || '/' || pg_temp.mig_count('$post_aal2_gate_g03_a$') || '/' || pg_temp.mig_count('$post_aal2_gate_g03_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', null) ~ '^55000:aal2_gate_g03_preflight:.*exist already on', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint aal2_gate_g03_preflight)');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_aal2_gate_g03_b$', null), 'ok/ok',
  'A2: on the tables as they were before the migration (aal2_gate removed) the preflight passes');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.ai_chat_sessions for select to authenticated using (true)') ~ '^55000:aal2_gate_g03_preflight:.* rules drifted on: ai_chat_sessions;',
          true,
  'A3: a rule of any other name on a table makes the preflight stop (the table is named)');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off(); drop policy "size_count_events_insert" on public.size_count_events') ~ '^55000:aal2_gate_g03_preflight:.* rules drifted on: size_count_events;',
          true,
  'A4: a missing existing rule makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off(); alter policy "ai_chat_sessions_delete" on public.ai_chat_sessions to service_role') ~ '^55000:aal2_gate_g03_preflight:.* rules drifted on: ai_chat_sessions;',
          true,
  'A5: a changed existing rule (its roles) makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off(); alter table public.ai_chat_sessions force row level security') ~ '^55000:aal2_gate_g03_preflight:.*missing or drifted.*: ai_chat_sessions;',
          true,
  'A6: forced row level security makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off(); alter table public.size_count_events disable row level security') ~ '^55000:aal2_gate_g03_preflight:.*missing or drifted.*: size_count_events;',
          true,
  'A7: row level security off makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g03_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop (read from the ACL)');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:aal2_gate_g03_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:aal2_gate_g03_preflight:.*drifted \(md5',
          true,
  'A10: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', 'select pg_temp.gate_off()', 'if not r.definer or r.owner <> ''postgres'' or r.cfg <> ''search_path=""'' then', 'if true then') ~ '^55000:aal2_gate_g03_preflight:.*posture drifted',
          true,
  'A11: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');

select is(pg_temp.try_block('$pre_aal2_gate_g03_a$', null, 'like ''aal2\_gate%''', 'like ''zz\_none%''') ~ '^55000:aal2_gate_g03_preflight:.*rules drifted on',
          true,
  'A12: with the check for a second run taken out, the pinned rule lists still stop a second run (a second line of defence)');

select is(pg_temp.locks_after(pg_temp.mig('$lock_aal2_gate_g03$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.ai_chat_sessions', 'public.customer_catalog', 'public.cycle_count_ai_scans', 'public.exception_sync_state', 'public.export_presets', 'public.lot_pick_events', 'public.mfa_recovery_codes', 'public.price_list_items', 'public.price_lists', 'public.return_exchange_lines', 'public.saved_views', 'public.size_count_events']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A13: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');

select is(pg_temp.try_block('$post_aal2_gate_g03_a$', null) || '/' || pg_temp.try_block('$post_aal2_gate_g03_b$', null), 'ok/ok',
  'A15: the post-check passes on the state the migration leaves');

select is(pg_temp.try_block('$post_aal2_gate_g03_a$', 'select pg_temp.gate_off()') ~ '^55000:aal2_gate_g03_postcheck:.*rules drifted on: ai_chat_sessions, customer_catalog, cycle_count_ai_scans, exception_sync_state, export_presets, lot_pick_events, mfa_recovery_codes, price_list_items, price_lists, return_exchange_lines, saved_views, size_count_events;',
          true,
  'A16: the post-check stops on the tables without the new rules (all named)');

select is(pg_temp.try_block('$post_aal2_gate_g03_a$', 'drop policy aal2_gate on public.ai_chat_sessions') ~ '^55000:aal2_gate_g03_postcheck:.*rules drifted on: ai_chat_sessions;'
          and pg_temp.try_block('$post_aal2_gate_g03_a$', 'drop policy aal2_gate on public.size_count_events') ~ '^55000:aal2_gate_g03_postcheck:.*rules drifted on: size_count_events;',
          true,
  'A17: the post-check stops when the rule is missing on the first or on the last table');

select is(pg_temp.try_block('$post_aal2_gate_g03_a$', 'alter policy aal2_gate on public.ai_chat_sessions using (true)') ~ '^55000:aal2_gate_g03_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g03_a$', 'alter policy aal2_gate on public.size_count_events with check (true)') ~ '^55000:aal2_gate_g03_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g03_a$', 'alter policy aal2_gate on public.ai_chat_sessions to public') ~ '^55000:aal2_gate_g03_postcheck:.*drifted',
          true,
  'A18: the post-check stops when the rule''s clause or role is changed');

select is(pg_temp.try_block('$post_aal2_gate_g03_a$', 'create policy zz_probe on public.size_count_events as restrictive for select to authenticated using (true)') ~ '^55000:aal2_gate_g03_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g03_a$', 'alter policy "ai_chat_sessions_delete" on public.ai_chat_sessions to service_role') ~ '^55000:aal2_gate_g03_postcheck:.*drifted',
          true,
  'A19: the post-check stops on an extra rule and on a changed old rule');

select is(pg_temp.try_block('$post_aal2_gate_g03_a$', 'alter table public.ai_chat_sessions disable row level security') ~ '^55000:aal2_gate_g03_postcheck:.*row level security drifted on: ai_chat_sessions'
          and pg_temp.try_block('$post_aal2_gate_g03_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g03_postcheck:.*not callable',
          true,
  'A20: the post-check stops when row level security is off and when the helper is not callable by authenticated');

select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%quiet_rows_03_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A21: the last recorded statement resets lock_timeout');

select is(pg_temp.try_block('$pre_aal2_gate_g03_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g03_preflight:.*answered blind'
          and pg_temp.try_block('$pre_aal2_gate_g03_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:aal2_gate_g03_preflight:.*answered catalog'
          and pg_temp.try_block('$pre_aal2_gate_g03_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g03_preflight:.*'
          and pg_temp.try_block('$pre_aal2_gate_g03_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A22: the readiness check stops the preflight (55000, hint aal2_gate_g03_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok');

select is(pg_temp.try_block('$post_aal2_gate_g03_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g03_postcheck:.*answered blind'
          and pg_temp.try_block('$post_aal2_gate_g03_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g03_postcheck:.*'
          and pg_temp.try_block('$post_aal2_gate_g03_b$', null) = 'ok',
          true,
  'A23: the post-check stops on the same states and passes when the state is ok');

select is(pg_temp.probe('public.ai_chat_sessions', $q$insert into public.ai_chat_sessions (organization_id, user_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.ai_chat_sessions set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-first: with the expression widened to true in both clauses on ai_chat_sessions, the enrolled account at aal1 is no longer refused (so the assertion R-ai_chat_sessions is what refuses it)');

select is(pg_temp.probe('public.ai_chat_sessions', $q$insert into public.ai_chat_sessions (organization_id, user_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.ai_chat_sessions set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-first: with the rule permissive instead of restrictive on ai_chat_sessions, the enrolled account at aal1 is no longer refused (so the assertion R-ai_chat_sessions is what refuses it)');

select is(pg_temp.probe('public.ai_chat_sessions', $q$insert into public.ai_chat_sessions (organization_id, user_id) values (gen_random_uuid(), gen_random_uuid())$q$, $q$update public.ai_chat_sessions set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-first: with the rule missing on ai_chat_sessions, the enrolled account at aal1 is no longer refused (so the assertion R-ai_chat_sessions is what refuses it)');

select is(pg_temp.probe('public.size_count_events', $q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.size_count_events set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-last: with the expression widened to true in both clauses on size_count_events, the enrolled account at aal1 is no longer refused (so the assertion R-size_count_events is what refuses it)');

select is(pg_temp.probe('public.size_count_events', $q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.size_count_events set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-last: with the rule permissive instead of restrictive on size_count_events, the enrolled account at aal1 is no longer refused (so the assertion R-size_count_events is what refuses it)');

select is(pg_temp.probe('public.size_count_events', $q$insert into public.size_count_events (session_id, organization_id, idempotency_key, size) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x')$q$, $q$update public.size_count_events set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-last: with the rule missing on size_count_events, the enrolled account at aal1 is no longer refused (so the assertion R-size_count_events is what refuses it)');

select is(pg_temp.pins('post'), '', 'Z1: after every undone attempt the rules of the tables are still the pinned ones');

select is(pg_temp.pins('pre', 'select pg_temp.gate_off()'), '', 'Z2: with aal2_gate removed (undone) the rules are exactly the ones the preflight pins');

select * from finish();
rollback;
