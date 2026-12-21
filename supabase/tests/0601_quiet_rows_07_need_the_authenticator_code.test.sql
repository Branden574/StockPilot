-- supabase/tests/0601_quiet_rows_07_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0601: one RESTRICTIVE rule named aal2_gate, for all
-- commands, to authenticated, on each of these 12 tables: api_keys, bundles, connection_sync_log, cycle_count_lines, exception_occurrences, integration_endpoints, maintenance_request_attachments, notification_preferences, organization_invites, po_import_lines, product_groups, purchase_order_items.
--   USING and WITH CHECK  (select gate.session_meets_mfa())
-- A session that still owes its authenticator code (an account with a verified
-- factor, at the first level or with no level claim) reads no row, writes no
-- row and has its insert refused. A session at the second level, an account
-- with no verified factor (or only an unverified one) and the service role are
-- as they were. The rules the tables already have are not touched.
--
-- NUMBER: no check reads 0601. The recorded statements are found by the
-- migration's name (quiet_rows_07_need_the_authenticator_code) and its blocks by their dollar tags, so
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
-- a0601000. begin/rollback: nothing leaks.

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
  if pg_temp.at0639('notification_preferences', 'notification_preferences_self', 'a100217ac3a8d3b7a6076e34239d0012') then alter policy notification_preferences_self on public.notification_preferences using ((user_id = auth.uid())) with check ((user_id = auth.uid())); end if;
  if pg_temp.at0639('po_import_lines', 'po_import_lines_select', '57820e672208554c9a663a3d61c8b71f') then alter policy po_import_lines_select on public.po_import_lines using ((EXISTS ( SELECT 1 FROM public.po_imports i WHERE ((i.id = po_import_lines.po_import_id) AND (EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = i.organization_id) AND (m.accepted_at IS NOT NULL)))))))); end if;
  if pg_temp.at0639('purchase_order_items', 'purchase_order_items_delete', 'e7f93e9bac2375873f7c4e54e7c95ac4') then alter policy purchase_order_items_delete on public.purchase_order_items using (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1 FROM public.purchase_orders p WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text))))))))))); end if;
  if pg_temp.at0639('purchase_order_items', 'purchase_order_items_insert', 'cf5065e034705d172828ef52d5053217') then alter policy purchase_order_items_insert on public.purchase_order_items with check (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1 FROM public.purchase_orders p WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text))))))))))); end if;
  if pg_temp.at0639('purchase_order_items', 'purchase_order_items_update', '40fb3c2867c05424ee759935faf671c2') then alter policy purchase_order_items_update on public.purchase_order_items using (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1 FROM public.purchase_orders p WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text))))))))))) with check (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1 FROM public.purchase_orders p WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text))))))))))); end if;
end $$;
select plan(61);

\set en '\'a0601000-0000-4000-8000-0000000000a1\''
\set nf '\'a0601000-0000-4000-8000-0000000000a2\''
\set uv '\'a0601000-0000-4000-8000-0000000000a3\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6g.invalid', '{}'::jsonb
  from unnest(array[:en, :nf, :uv]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0601000-0000-4000-8000-000000000f01', :en, 'f en', 'totp', 'verified',   now(), now()),
  ('a0601000-0000-4000-8000-000000000f03', :uv, 'f uv', 'totp', 'unverified', now(), now());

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
  foreach t in array array['api_keys', 'bundles', 'connection_sync_log', 'cycle_count_lines', 'exception_occurrences', 'integration_endpoints', 'maintenance_request_attachments', 'notification_preferences', 'organization_invites', 'po_import_lines', 'product_groups', 'purchase_order_items'] loop
    if exists (select 1 from pg_policy where polrelid = ('public.' || t)::regclass and polname = 'aal2_gate') then
      execute format('drop policy aal2_gate on public.%I', t);
    end if;
  end loop;
end $$;

-- Re-pinned by 0624: the invite read rule asks members:invite from there on; the replays and the pre pins below put the rule 0601 saw back first (undone blocks only), and the post pin of organization_invites is the text after 0624.
create function pg_temp.m24_undo() returns text language sql as $f$
  select $p$
drop policy if exists organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') ))
$p$
$f$;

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
    ('api_keys', 'c0c1595ed3f34e171721c1e0e5e55a7d'),
    ('bundles', '8a31b015b30ae3398acf2041d71b4fa7'),
    ('connection_sync_log', '3095dd5d118d1c8699b10874a8deabba'),
    ('cycle_count_lines', '8221307d117489389258a6bf460a0d72'),
    ('exception_occurrences', '7e9ce38c04209bd39a38323be1d4b746'),
    ('integration_endpoints', 'bed412d232747b1b4b6e9b06208f2c02'),
    ('maintenance_request_attachments', '0752bce18ac1bf123cb556fc403c07b0'),
    ('notification_preferences', '864329c170d350e29dacc7888607ac24'),
    ('organization_invites', '05dd5cd76631a37e0a862094bb67abd2'),
    ('po_import_lines', '0b979f607f47305045bfe723e2abf0cf'),
    ('product_groups', '387f8208518029030a1da16a893811c8'),
    ('purchase_order_items', '8a54c15c78cf35b7fbd6898def92f722')) as w(tbl, want_pre)
      join (values
    ('api_keys', '7841e656949714b8a82de850729b4ad1'),
    ('bundles', '6e46ccfa00663c50733a8753abd998f4'),
    ('connection_sync_log', 'ac791a48200f469773124eef4c6438f9'),
    ('cycle_count_lines', '91483d99db1eddef41854d2526c2b68e'),
    ('exception_occurrences', '83f94343cd89d1195888e1052eaf9920'),
    ('integration_endpoints', 'c8c991e302d2d55adf4851046639395e'),
    ('maintenance_request_attachments', '910c91104a874037f1a1002747e5469a'),
    ('notification_preferences', '6c9e9e5a459d50bf4f6ad8e99978f9e2'),
    ('organization_invites', '086e12788a440e1d10e5664f764f2a38'),
    ('po_import_lines', 'ef64c2a373985ab3e5d19d4f100c71a9'),
    ('product_groups', '4e487e6b4eadba55b2c2388fe5a3c235'),
    ('purchase_order_items', 'd0a47edd72fa6b2883dc291d3ce998f9')) as q(tbl, want_post) on q.tbl = w.tbl
     where case when p_which = 'pre' then w.want_pre else q.want_post end is distinct from (
            select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
              from pg_policy pol
             where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG07', message = 'undo';
  exception when sqlstate 'XXG07' then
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
   where m.name like '%quiet_rows_07_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%quiet_rows_07_need_the_authenticator_code' and position(p_tag in st) > 0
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
    execute pg_temp.m24_undo();
    if p_prep is not null then execute p_prep; end if;
    execute v_text;
    raise exception using errcode = 'XXG07', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXG07' then return 'ok'; end if;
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
    raise exception using errcode = 'XXG07', message = 'undo';
  exception when sqlstate 'XXG07' then
    null;
  end;
  return v;
end $$;

select is((select string_agg(c.relname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|' || (select string_agg(x::regrole::text, ',' order by x::regrole::text) from unnest(pol.polroles) x)
                         || '|' || pg_get_expr(pol.polqual, pol.polrelid) || '|' || pg_get_expr(pol.polwithcheck, pol.polrelid), E'\n' order by c.relname)
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
           where pol.polname = 'aal2_gate' and pol.polrelid = any (array['public.api_keys'::regclass, 'public.bundles'::regclass, 'public.connection_sync_log'::regclass, 'public.cycle_count_lines'::regclass, 'public.exception_occurrences'::regclass, 'public.integration_endpoints'::regclass, 'public.maintenance_request_attachments'::regclass, 'public.notification_preferences'::regclass, 'public.organization_invites'::regclass, 'public.po_import_lines'::regclass, 'public.product_groups'::regclass, 'public.purchase_order_items'::regclass])),
          $r$api_keys|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
bundles|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
connection_sync_log|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
cycle_count_lines|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
exception_occurrences|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
integration_endpoints|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
maintenance_request_attachments|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
notification_preferences|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
organization_invites|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
po_import_lines|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
product_groups|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)
purchase_order_items|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)$r$,
  'S1: aal2_gate is on exactly the 12 table(s) of this file, one RESTRICTIVE rule each, for all commands, to authenticated only, the expression one call of the helper in a sub-select in both clauses');

select is(pg_temp.pins('post'), '', 'S2: the rules of each table are the ones it had and aal2_gate (md5 of the catalog deparse, each rule''s roles sorted by name)');

select is((select count(*) from pg_policy where polname like 'aal2\_gate%' and polrelid = any (array['public.api_keys'::regclass, 'public.bundles'::regclass, 'public.connection_sync_log'::regclass, 'public.cycle_count_lines'::regclass, 'public.exception_occurrences'::regclass, 'public.integration_endpoints'::regclass, 'public.maintenance_request_attachments'::regclass, 'public.notification_preferences'::regclass, 'public.organization_invites'::regclass, 'public.po_import_lines'::regclass, 'public.product_groups'::regclass, 'public.purchase_order_items'::regclass])), 12::bigint,
  'S3: no rule of another name of the family is on these tables');

select is((select string_agg(c.relname, ',' order by c.relname) from pg_class c where c.oid = any (array['public.api_keys'::regclass, 'public.bundles'::regclass, 'public.connection_sync_log'::regclass, 'public.cycle_count_lines'::regclass, 'public.exception_occurrences'::regclass, 'public.integration_endpoints'::regclass, 'public.maintenance_request_attachments'::regclass, 'public.notification_preferences'::regclass, 'public.organization_invites'::regclass, 'public.po_import_lines'::regclass, 'public.product_groups'::regclass, 'public.purchase_order_items'::regclass]) and (not c.relrowsecurity or c.relforcerowsecurity)), null,
  'S4: row level security is on and not forced on every table');

select is((select md5(coalesce(string_agg(c.relname || ':' || coalesce(c.relacl::text, '-') || ':' || coalesce((select string_agg(a.attname || '=' || a.attacl::text, ',' order by a.attname) from pg_attribute a where a.attrelid = c.oid and a.attacl is not null), '-'), E'\n' order by c.relname), ''))
            from pg_class c where c.oid = any (array['public.api_keys'::regclass, 'public.bundles'::regclass, 'public.connection_sync_log'::regclass, 'public.cycle_count_lines'::regclass, 'public.exception_occurrences'::regclass, 'public.integration_endpoints'::regclass, 'public.maintenance_request_attachments'::regclass, 'public.notification_preferences'::regclass, 'public.organization_invites'::regclass, 'public.po_import_lines'::regclass, 'public.product_groups'::regclass, 'public.purchase_order_items'::regclass])), '61d33fee7a982e036791d22d8691aa0a',
  'S5: the grants of these tables are as before (table and column privileges, md5)');

select is((select has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage')), true,
  'S6: authenticated may call the helper and use schema gate');

select is(pg_temp.probe('public.api_keys', $q$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values (gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.api_keys set revoked_at = revoked_at$q$, 'off'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'K-api_keys: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.api_keys', $q$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values (gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.api_keys set revoked_at = revoked_at$q$, 'on'), 'E1=0/E/0/P E0=0/E/0/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'R-api_keys: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.bundles', $q$insert into public.bundles (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.bundles set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-bundles: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.bundles', $q$insert into public.bundles (organization_id, name) values (gen_random_uuid(), 'x')$q$, $q$update public.bundles set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-bundles: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.connection_sync_log', $q$insert into public.connection_sync_log (connection_id, organization_id, outbox_event_id, topic) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.connection_sync_log set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-connection_sync_log: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.connection_sync_log', $q$insert into public.connection_sync_log (connection_id, organization_id, outbox_event_id, topic) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x')$q$, $q$update public.connection_sync_log set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-connection_sync_log: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.cycle_count_lines', $q$insert into public.cycle_count_lines (cycle_count_id, item_id, expected_quantity) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.cycle_count_lines set counted_quantity = counted_quantity$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-cycle_count_lines: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.cycle_count_lines', $q$insert into public.cycle_count_lines (cycle_count_id, item_id, expected_quantity) values (gen_random_uuid(), gen_random_uuid(), 1)$q$, $q$update public.cycle_count_lines set counted_quantity = counted_quantity$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-cycle_count_lines: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.exception_occurrences', $q$insert into public.exception_occurrences (organization_id, occurrence_number, rule, item_id, first_seen_at, last_seen_at) values (gen_random_uuid(), 1, 'x', gen_random_uuid(), now(), now())$q$, $q$update public.exception_occurrences set id = id$q$, 'off'), 'E1=1/P/P/P E0=1/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/P ',
  'K-exception_occurrences: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.exception_occurrences', $q$insert into public.exception_occurrences (organization_id, occurrence_number, rule, item_id, first_seen_at, last_seen_at) values (gen_random_uuid(), 1, 'x', gen_random_uuid(), now(), now())$q$, $q$update public.exception_occurrences set id = id$q$, 'on'), 'E1=0/P/P/P E0=0/P/P/P E2=1/P/P/P NF=1/P/P/P UV=1/P/P/P SV=1/1/1/P ',
  'R-exception_occurrences: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.integration_endpoints', $q$insert into public.integration_endpoints (organization_id, type, url) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.integration_endpoints set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-integration_endpoints: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.integration_endpoints', $q$insert into public.integration_endpoints (organization_id, type, url) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.integration_endpoints set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-integration_endpoints: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.maintenance_request_attachments', $q$insert into public.maintenance_request_attachments (organization_id, maintenance_request_id, storage_path, original_filename, safe_filename, mime_type, byte_size) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x', 'x', 1)$q$, $q$update public.maintenance_request_attachments set id = id$q$, 'off'), 'E1=1/P/1/1 E0=1/P/1/1 E2=1/P/1/1 NF=1/P/1/1 UV=1/P/1/1 SV=1/1/1/1 ',
  'K-maintenance_request_attachments: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.maintenance_request_attachments', $q$insert into public.maintenance_request_attachments (organization_id, maintenance_request_id, storage_path, original_filename, safe_filename, mime_type, byte_size) values (gen_random_uuid(), gen_random_uuid(), 'x', 'x', 'x', 'x', 1)$q$, $q$update public.maintenance_request_attachments set id = id$q$, 'on'), 'E1=0/P/0/0 E0=0/P/0/0 E2=1/P/1/1 NF=1/P/1/1 UV=1/P/1/1 SV=1/1/1/1 ',
  'R-maintenance_request_attachments: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.notification_preferences', $q$insert into public.notification_preferences (user_id) values (gen_random_uuid())$q$, $q$update public.notification_preferences set user_id = user_id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-notification_preferences: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.notification_preferences', $q$insert into public.notification_preferences (user_id) values (gen_random_uuid())$q$, $q$update public.notification_preferences set user_id = user_id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-notification_preferences: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.organization_invites', $q$insert into public.organization_invites (organization_id, email, role, token, expires_at) values (gen_random_uuid(), 'x', 'x', 'x', now())$q$, $q$update public.organization_invites set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-organization_invites: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.organization_invites', $q$insert into public.organization_invites (organization_id, email, role, token, expires_at) values (gen_random_uuid(), 'x', 'x', 'x', now())$q$, $q$update public.organization_invites set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-organization_invites: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.po_import_lines', $q$insert into public.po_import_lines (po_import_id, line_number) values (gen_random_uuid(), 1)$q$, $q$update public.po_import_lines set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-po_import_lines: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.po_import_lines', $q$insert into public.po_import_lines (po_import_id, line_number) values (gen_random_uuid(), 1)$q$, $q$update public.po_import_lines set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-po_import_lines: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.product_groups', $q$insert into public.product_groups (organization_id, name, group_key) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.product_groups set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-product_groups: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.product_groups', $q$insert into public.product_groups (organization_id, name, group_key) values (gen_random_uuid(), 'x', 'x')$q$, $q$update public.product_groups set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-product_groups: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.probe('public.purchase_order_items', $q$insert into public.purchase_order_items (organization_id, purchase_order_id, item_id, quantity_ordered, unit_cost) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 1)$q$, $q$update public.purchase_order_items set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'K-purchase_order_items: without aal2_gate the enrolled account at aal1 and with no level claim, at aal2, an account with no factor, one with an unverified factor and the service role are all as they were (control)');

select is(pg_temp.probe('public.purchase_order_items', $q$insert into public.purchase_order_items (organization_id, purchase_order_id, item_id, quantity_ordered, unit_cost) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 1)$q$, $q$update public.purchase_order_items set id = id$q$, 'on'), 'E1=0/E/0/0 E0=0/E/0/0 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'R-purchase_order_items: the enrolled account at aal1 and with no level claim reads nothing, writes nothing and its insert is refused by aal2_gate; at aal2, with no factor, with an unverified factor and as the service role everything works');

select is(pg_temp.mig_count('$pre_aal2_gate_g07_a$') || '/' || pg_temp.mig_count('$pre_aal2_gate_g07_b$') || '/' || pg_temp.mig_count('$lock_aal2_gate_g07$') || '/' || pg_temp.mig_count('$post_aal2_gate_g07_a$') || '/' || pg_temp.mig_count('$post_aal2_gate_g07_b$'), '1/1/1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', null) ~ '^55000:aal2_gate_g07_preflight:.*exist already on', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint aal2_gate_g07_preflight)');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off()') || '/' || pg_temp.try_block('$pre_aal2_gate_g07_b$', null), 'ok/ok',
  'A2: on the tables as they were before the migration (aal2_gate removed) the preflight passes');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off(); create policy zz_probe on public.api_keys for select to authenticated using (true)') ~ '^55000:aal2_gate_g07_preflight:.* rules drifted on: api_keys;',
          true,
  'A3: a rule of any other name on a table makes the preflight stop (the table is named)');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off(); drop policy "purchase_order_items_delete" on public.purchase_order_items') ~ '^55000:aal2_gate_g07_preflight:.* rules drifted on: purchase_order_items;',
          true,
  'A4: a missing existing rule makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off(); alter policy "api_keys_admin_all" on public.api_keys to service_role') ~ '^55000:aal2_gate_g07_preflight:.* rules drifted on: api_keys;',
          true,
  'A5: a changed existing rule (its roles) makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off(); alter table public.api_keys force row level security') ~ '^55000:aal2_gate_g07_preflight:.*missing or drifted.*: api_keys;',
          true,
  'A6: forced row level security makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off(); alter table public.purchase_order_items disable row level security') ~ '^55000:aal2_gate_g07_preflight:.*missing or drifted.*: purchase_order_items;',
          true,
  'A7: row level security off makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g07_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop (read from the ACL)');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:aal2_gate_g07_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:aal2_gate_g07_preflight:.*drifted \(md5',
          true,
  'A10: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', 'select pg_temp.gate_off()', 'if not r.definer or r.owner <> ''postgres'' or r.cfg <> ''search_path=""'' then', 'if true then') ~ '^55000:aal2_gate_g07_preflight:.*posture drifted',
          true,
  'A11: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');

select is(pg_temp.try_block('$pre_aal2_gate_g07_a$', null, 'like ''aal2\_gate%''', 'like ''zz\_none%''') ~ '^55000:aal2_gate_g07_preflight:.*rules drifted on',
          true,
  'A12: with the check for a second run taken out, the pinned rule lists still stop a second run (a second line of defence)');

select is(pg_temp.locks_after(pg_temp.mig('$lock_aal2_gate_g07$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select unnest(array['public.api_keys', 'public.bundles', 'public.connection_sync_log', 'public.cycle_count_lines', 'public.exception_occurrences', 'public.integration_endpoints', 'public.maintenance_request_attachments', 'public.notification_preferences', 'public.organization_invites', 'public.po_import_lines', 'public.product_groups', 'public.purchase_order_items']) as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A13: the lock prelude takes ACCESS EXCLUSIVE on the tables of this file and on every table supautils.policy_grants lists for the role, and on no other table');

select is(pg_temp.try_block('$post_aal2_gate_g07_a$', null) || '/' || pg_temp.try_block('$post_aal2_gate_g07_b$', null), 'ok/ok',
  'A15: the post-check passes on the state the migration leaves');

select is(pg_temp.try_block('$post_aal2_gate_g07_a$', 'select pg_temp.gate_off()') ~ '^55000:aal2_gate_g07_postcheck:.*rules drifted on: api_keys, bundles, connection_sync_log, cycle_count_lines, exception_occurrences, integration_endpoints, maintenance_request_attachments, notification_preferences, organization_invites, po_import_lines, product_groups, purchase_order_items;',
          true,
  'A16: the post-check stops on the tables without the new rules (all named)');

select is(pg_temp.try_block('$post_aal2_gate_g07_a$', 'drop policy aal2_gate on public.api_keys') ~ '^55000:aal2_gate_g07_postcheck:.*rules drifted on: api_keys;'
          and pg_temp.try_block('$post_aal2_gate_g07_a$', 'drop policy aal2_gate on public.purchase_order_items') ~ '^55000:aal2_gate_g07_postcheck:.*rules drifted on: purchase_order_items;',
          true,
  'A17: the post-check stops when the rule is missing on the first or on the last table');

select is(pg_temp.try_block('$post_aal2_gate_g07_a$', 'alter policy aal2_gate on public.api_keys using (true)') ~ '^55000:aal2_gate_g07_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g07_a$', 'alter policy aal2_gate on public.purchase_order_items with check (true)') ~ '^55000:aal2_gate_g07_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g07_a$', 'alter policy aal2_gate on public.api_keys to public') ~ '^55000:aal2_gate_g07_postcheck:.*drifted',
          true,
  'A18: the post-check stops when the rule''s clause or role is changed');

select is(pg_temp.try_block('$post_aal2_gate_g07_a$', 'create policy zz_probe on public.purchase_order_items as restrictive for select to authenticated using (true)') ~ '^55000:aal2_gate_g07_postcheck:.*drifted'
          and pg_temp.try_block('$post_aal2_gate_g07_a$', 'alter policy "api_keys_admin_all" on public.api_keys to service_role') ~ '^55000:aal2_gate_g07_postcheck:.*drifted',
          true,
  'A19: the post-check stops on an extra rule and on a changed old rule');

select is(pg_temp.try_block('$post_aal2_gate_g07_a$', 'alter table public.api_keys disable row level security') ~ '^55000:aal2_gate_g07_postcheck:.*row level security drifted on: api_keys'
          and pg_temp.try_block('$post_aal2_gate_g07_a$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:aal2_gate_g07_postcheck:.*not callable',
          true,
  'A20: the post-check stops when row level security is off and when the helper is not callable by authenticated');

select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%quiet_rows_07_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A21: the last recorded statement resets lock_timeout');

select is(pg_temp.try_block('$pre_aal2_gate_g07_b$', 'select pg_temp.gate_off(); create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g07_preflight:.*answered blind'
          and pg_temp.try_block('$pre_aal2_gate_g07_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:aal2_gate_g07_preflight:.*answered catalog'
          and pg_temp.try_block('$pre_aal2_gate_g07_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g07_preflight:.*'
          and pg_temp.try_block('$pre_aal2_gate_g07_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A22: the readiness check stops the preflight (55000, hint aal2_gate_g07_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok');

select is(pg_temp.try_block('$post_aal2_gate_g07_b$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:aal2_gate_g07_postcheck:.*answered blind'
          and pg_temp.try_block('$post_aal2_gate_g07_b$', 'drop function gate.factor_read_state()') ~ '^55000:aal2_gate_g07_postcheck:.*'
          and pg_temp.try_block('$post_aal2_gate_g07_b$', null) = 'ok',
          true,
  'A23: the post-check stops on the same states and passes when the state is ok');

select is(pg_temp.probe('public.api_keys', $q$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values (gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.api_keys set revoked_at = revoked_at$q$, 'open'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'M-open-first: with the expression widened to true in both clauses on api_keys, the enrolled account at aal1 is no longer refused (so the assertion R-api_keys is what refuses it)');

select is(pg_temp.probe('public.api_keys', $q$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values (gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.api_keys set revoked_at = revoked_at$q$, 'perm'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'M-perm-first: with the rule permissive instead of restrictive on api_keys, the enrolled account at aal1 is no longer refused (so the assertion R-api_keys is what refuses it)');

select is(pg_temp.probe('public.api_keys', $q$insert into public.api_keys (organization_id, name, key_hash, key_prefix) values (gen_random_uuid(), 'x', 'x', 'x')$q$, $q$update public.api_keys set revoked_at = revoked_at$q$, 'off'), 'E1=1/1/1/P E0=1/1/1/P E2=1/1/1/P NF=1/1/1/P UV=1/1/1/P SV=1/1/1/1 ',
  'M-off-first: with the rule missing on api_keys, the enrolled account at aal1 is no longer refused (so the assertion R-api_keys is what refuses it)');

select is(pg_temp.probe('public.purchase_order_items', $q$insert into public.purchase_order_items (organization_id, purchase_order_id, item_id, quantity_ordered, unit_cost) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 1)$q$, $q$update public.purchase_order_items set id = id$q$, 'open'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-open-last: with the expression widened to true in both clauses on purchase_order_items, the enrolled account at aal1 is no longer refused (so the assertion R-purchase_order_items is what refuses it)');

select is(pg_temp.probe('public.purchase_order_items', $q$insert into public.purchase_order_items (organization_id, purchase_order_id, item_id, quantity_ordered, unit_cost) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 1)$q$, $q$update public.purchase_order_items set id = id$q$, 'perm'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-perm-last: with the rule permissive instead of restrictive on purchase_order_items, the enrolled account at aal1 is no longer refused (so the assertion R-purchase_order_items is what refuses it)');

select is(pg_temp.probe('public.purchase_order_items', $q$insert into public.purchase_order_items (organization_id, purchase_order_id, item_id, quantity_ordered, unit_cost) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, 1)$q$, $q$update public.purchase_order_items set id = id$q$, 'off'), 'E1=1/1/1/1 E0=1/1/1/1 E2=1/1/1/1 NF=1/1/1/1 UV=1/1/1/1 SV=1/1/1/1 ',
  'M-off-last: with the rule missing on purchase_order_items, the enrolled account at aal1 is no longer refused (so the assertion R-purchase_order_items is what refuses it)');

select is(pg_temp.pins('post'), '', 'Z1: after every undone attempt the rules of the tables are still the pinned ones');

select is(pg_temp.pins('pre', 'select pg_temp.gate_off(); ' || pg_temp.m24_undo()), '', 'Z2: with aal2_gate removed (undone) the rules are exactly the ones the preflight pins');

select * from finish();
rollback;
