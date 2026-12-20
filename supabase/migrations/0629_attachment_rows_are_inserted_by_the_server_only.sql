-- 0629_attachment_rows_are_inserted_by_the_server_only.sql
--
-- Rule: the rows of public.po_attachments and public.order_request_attachments
-- are inserted by the server only. The server writes them with its own client
-- after its own checks of the caller, of the parent and of the stored file (the
-- web services PoAttachmentsService.add and OrderAttachmentsService.add, which
-- the phone's finalize routes call). This file states that in the database:
-- the member insert rule of each table and the INSERT privilege of the signed-in
-- role are removed. Nothing is read, written or removed in any row, no column,
-- index, trigger or function changes, and the read and delete rules, the
-- session rule and every privilege of the service role stay as they are.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   po_attachments                "po_attachments manage insert" is dropped.
--   order_request_attachments     "order_request_attachments manager insert" is
--                                 dropped.
-- Each table keeps exactly three rules: the restrictive session rule
-- aal2_gate (ALL), the read rule (SELECT) and the delete rule (DELETE), word
-- for word as they are (md5 of each, below). No permissive rule for INSERT or
-- ALL is left on either table, so no signed-in role can insert a row through
-- the Data API even if a privilege were granted again by mistake.
--
-- ── GRANTS (decided here) ─────────────────────────────────────────────────
-- Before: po_attachments   anon select, insert, update, delete;
--                          authenticated select, insert, update, delete.
--         order_request_attachments  authenticated select, insert, delete.
-- After:  po_attachments   anon none; authenticated select, delete.
--         order_request_attachments  authenticated select, delete.
-- The statements:
--   revoke select, insert, update, delete on po_attachments from anon;
--   revoke insert, update on po_attachments from authenticated;
--   revoke insert on order_request_attachments from authenticated.
-- Why each: INSERT is the rule above. UPDATE of po_attachments: no rule of
-- the table allows it and no code updates a row of either table. The four
-- privileges of anon on po_attachments: no code reads or writes either table
-- as anon, and every rule of both tables is for authenticated. The service
-- role keeps every privilege (it writes the rows, bypasses row level security
-- and still meets every constraint). SELECT and DELETE of authenticated stay:
-- the services and the phone list, download and delete with the member's own
-- client under the read and delete rules. The file holds no GRANT and no
-- ALTER DEFAULT PRIVILEGES: default privileges apply to tables created later,
-- never to these two, and a table created later decides its own grants (the
-- explicit-grants rule). TRUNCATE, REFERENCES, TRIGGER and MAINTAIN are not
-- read or changed (the queued clean-up of those may land before or after this
-- file).
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight (one block, catalogs only; 55000, hint
--      attachment_rows_preflight, nothing applied): both tables are plain
--      tables with row level security on and not forced, owned by postgres;
--      each holds exactly four rules, each exactly the text the migrations
--      left (md5 of name, command, kind, roles, using and check as the catalog
--      deparses them: the two insert rules, and the three rules that stay);
--      no trigger of its own and no column-level privilege; the privileges of
--      anon, authenticated and service_role are the ones listed above and
--      PUBLIC holds none; the server's writer does not depend on anything
--      removed (the service role holds INSERT and SELECT on both and bypasses
--      row level security) and no function body inserts into, updates or
--      copies into either table. A second run stops here.
--   1. The lock prelude (LOCKS below).
--   2. The two rules are dropped; the privileges are revoked.
--   3. Post-check (55000, hint attachment_rows_postcheck): each table holds
--      exactly its restrictive session rule, its read rule and its delete rule
--      as before and no permissive rule for INSERT or ALL; the privileges are
--      as listed under After; no column-level privilege; the service role
--      still inserts and reads and bypasses row level security; row level
--      security as before; no trigger of its own.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY and REVOKE take ACCESS EXCLUSIVE on their table, and through
-- supautils ACCESS EXCLUSIVE on every existing table supautils.policy_grants
-- lists for this role (auth, storage and realtime tables, auth.users and
-- auth.sessions among them), as 0514, 0541 and 0624 measured. The prelude takes
-- every lock at once, NOWAIT, retrying up to 40 times with a 50 to 150 ms
-- pause that holds nothing, and no later statement takes a new table lock: the
-- file never waits while holding one, so it cannot deadlock. Readers of the two
-- tables wait for the hold (milliseconds). lock_timeout 900ms bounds anything
-- unforeseen. The file holds no trigger statement.
-- scripts/db-concurrency/0629_migration_lock_footprint.sh measures this.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint attachment_rows_preflight or attachment_rows_postcheck: drift, or
-- a second run; nothing applied. 55P03: busy after 40 attempts, or the 900 ms
-- cap; nothing applied, run it again. Never 40001 or 40P01 (PostgREST retries
-- those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number, and only after the web release that writes the
-- rows with the server's own client (#1193) is live everywhere: a web build
-- from before it inserts as the signed-in member and is refused (42501) once
-- this file is applied. The phone calls the web routes, so it needs nothing.
-- What a deployer must not do afterwards: never grant INSERT on either table
-- to anon or authenticated again, and never add a permissive rule for INSERT
-- or ALL to either table.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_attachment_rows$
declare
  v_bad     text := '';
  v_found   jsonb;
  v_fn      text;
  v_priv    text;
  v_acl     integer;
  v_col     integer;
  v_trg     text;
  r         record;
  v_priv_want constant text :=
    'anon.po_attachments=tttt authenticated.po_attachments=tttt service_role.po_attachments=tttt '
    'anon.order_request_attachments=ffff authenticated.order_request_attachments=ttft service_role.order_request_attachments=tttt';
begin
  -- The tables: plain, row level security on and not forced, owned by postgres.
  for r in
    select v.tbl, c.oid is not null as present, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
           pg_get_userbyid(c.relowner) as owner
      from (values ('public.po_attachments'), ('public.order_request_attachments')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if not r.present then
      v_bad := v_bad || format(' %s missing;', r.tbl);
    elsif r.relkind <> 'r' or not r.relrowsecurity or r.relforcerowsecurity or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (kind %s, rls %s, forced %s, owner %s);',
                               r.tbl, r.relkind, r.relrowsecurity, r.relforcerowsecurity, r.owner);
    end if;
  end loop;

  -- The rules, as the catalog deparses them, read in a block that is always
  -- undone with search_path pinned inside it. The variables keep their values
  -- when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select coalesce(jsonb_object_agg(c.relname || '|' || pol.polname,
             md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                 || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                       from unnest(pol.polroles) x)
                 || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                 || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))), '{}'::jsonb)
      into v_found
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
     where pol.polrelid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'));
    -- A function that writes either table (its body, as written; a session's
    -- own temporary functions are not part of the database).
    select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text)
      into v_fn
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('pg_catalog', 'information_schema')
       and n.nspname !~ '^pg_(toast_)?temp_'
       and p.prokind in ('f', 'p')
       and p.prosrc ~* '(insert\s+into|update|merge\s+into|copy)\s+(only\s+)?("?public"?\.)?"?(po_attachments|order_request_attachments)"?\M';
    -- Rules of their own: triggers that are not the foreign-key ones.
    select string_agg(c.relname || '.' || t.tgname, ', ' order by c.relname, t.tgname)
      into v_trg
      from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where t.tgrelid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'))
       and not t.tgisinternal;
    raise exception using errcode = 'XU629', message = 'undo';
  exception when sqlstate 'XU629' then
    null;
  end;

  -- Each rule against the text the migrations left: the two that go, the three
  -- that stay, per table; nothing else on either table.
  for r in
    select v.tbl, v.pol, v.want, v_found ->> (v.tbl || '|' || v.pol) as got
      from (values
        ('po_attachments',            'aal2_gate',                                '81e89ffea43745eb9c4a54019a609036'),
        ('po_attachments',            'po_attachments manage delete',             '2e837db7368ae3c73a1aa8f2aef03382'),
        ('po_attachments',            'po_attachments manage insert',             '16525439d9c84f96055cffa65d009b83'),
        ('po_attachments',            'po_attachments read',                      '02e19854b3dc5a1d2fe52f533a5b4ba4'),
        ('order_request_attachments', 'aal2_gate',                                '81e89ffea43745eb9c4a54019a609036'),
        ('order_request_attachments', 'order_request_attachments manager delete', '5de3f6883cbc786af5450440223da58e'),
        ('order_request_attachments', 'order_request_attachments manager insert', 'a823a7110f4aab49dc48197a32a5e13c'),
        ('order_request_attachments', 'order_request_attachments read',           '10e23d8babe7de47e5cae5baf8088f90')
      ) v(tbl, pol, want)
  loop
    if r.got is distinct from r.want then
      v_bad := v_bad || format(' public.%s(policies) drifted (%s: found md5 %s);', r.tbl, r.pol, coalesce(r.got, 'none'));
    end if;
  end loop;
  if (select count(*) from jsonb_object_keys(v_found)) <> 8 then
    v_bad := v_bad || format(' policies drifted (%s rules on the two tables, expected 8);',
                             (select count(*) from jsonb_object_keys(v_found)));
  end if;

  -- The server's writer: the service role inserts and reads both tables and
  -- bypasses row level security, nothing writes either table but the server,
  -- and no trigger of the tables' own reads the caller.
  for r in
    select t.tbl
      from (values ('public.po_attachments'), ('public.order_request_attachments')) t(tbl)
     where to_regclass(t.tbl) is not null
       and not (has_table_privilege('service_role', t.tbl, 'insert') and has_table_privilege('service_role', t.tbl, 'select'))
  loop
    v_bad := v_bad || format(' %s(writer) drifted (service_role may not insert and read it);', r.tbl);
  end loop;
  if not exists (select 1 from pg_roles where rolname = 'service_role' and rolbypassrls) then
    v_bad := v_bad || ' service_role(writer) drifted (does not bypass row level security);';
  end if;
  if v_fn is not null then
    v_bad := v_bad || format(' functions(writers) drifted (%s write either table);', v_fn);
  end if;
  if v_trg is not null then
    v_bad := v_bad || format(' triggers drifted (%s);', v_trg);
  end if;

  -- The privileges (select, insert, update, delete): exactly the ones this file
  -- expects; PUBLIC holds none; no column-level privilege.
  select string_agg(r2.role || '.' || r2.tbl || '='
                    || case when has_table_privilege(r2.role, 'public.' || r2.tbl, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || r2.tbl, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || r2.tbl, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || r2.tbl, 'delete') then 't' else 'f' end,
                    ' ' order by r2.ord, r2.rord)
    into v_priv
    from (values (1, 1, 'po_attachments', 'anon'), (1, 2, 'po_attachments', 'authenticated'), (1, 3, 'po_attachments', 'service_role'),
                 (2, 1, 'order_request_attachments', 'anon'), (2, 2, 'order_request_attachments', 'authenticated'),
                 (2, 3, 'order_request_attachments', 'service_role')) r2(ord, rord, tbl, role)
   where to_regclass('public.' || r2.tbl) is not null;
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;
  select count(*) into v_acl
    from pg_class c, lateral aclexplode(c.relacl) a
   where c.oid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'))
     and a.grantee = 0 and a.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE');
  if v_acl <> 0 then
    v_bad := v_bad || format(' privileges(public) drifted (PUBLIC holds %s of them);', v_acl);
  end if;
  select count(*) into v_col
    from pg_attribute a
   where a.attrelid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'))
     and a.attnum > 0 and not a.attisdropped and a.attacl is not null;
  if v_col <> 0 then
    v_bad := v_bad || format(' privileges(columns) drifted (%s column-level grants);', v_col);
  end if;

  if v_bad <> '' then
    raise exception 'attachment_rows_preflight:%', v_bad using errcode = '55000', hint = 'attachment_rows_preflight';
  end if;
end
$pre_attachment_rows$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the two tables: ACCESS EXCLUSIVE;
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_attachment_rows$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.po_attachments, public.order_request_attachments
        in access exclusive mode nowait;
      if v_grants is not null then
        for v_name in
          select jsonb_array_elements_text(coalesce(v_grants::jsonb -> current_user::text, '[]'::jsonb))
        loop
          v_rel := to_regclass(v_name);
          if v_rel is not null then
            execute format('lock table only %s in access exclusive mode nowait', v_rel);
          end if;
        end loop;
      end if;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_attachment_rows$;

-- ═══ 2. The statements ══════════════════════════════════════════════════════
drop policy "po_attachments manage insert" on public.po_attachments;
drop policy "order_request_attachments manager insert" on public.order_request_attachments;

revoke select, insert, update, delete on table public.po_attachments from anon;
revoke insert, update on table public.po_attachments from authenticated;
revoke insert on table public.order_request_attachments from authenticated;

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_attachment_rows$
declare
  v_bad     text := '';
  v_found   jsonb;
  v_priv    text;
  v_col     integer;
  v_acl     integer;
  v_trg     text;
  r         record;
  v_priv_want constant text :=
    'anon.po_attachments=ffff authenticated.po_attachments=tfft service_role.po_attachments=tttt '
    'anon.order_request_attachments=ffff authenticated.order_request_attachments=tfft service_role.order_request_attachments=tttt';
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select coalesce(jsonb_object_agg(c.relname || '|' || pol.polname,
             md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                 || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                       from unnest(pol.polroles) x)
                 || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                 || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))), '{}'::jsonb)
      into v_found
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
     where pol.polrelid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'));
    select string_agg(c.relname || '.' || t.tgname, ', ' order by c.relname, t.tgname)
      into v_trg
      from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where t.tgrelid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'))
       and not t.tgisinternal;
    raise exception using errcode = 'XU629', message = 'undo';
  exception when sqlstate 'XU629' then
    null;
  end;

  -- Exactly the restrictive session rule, the read rule and the delete rule,
  -- as they were, per table; no other rule.
  if v_found is distinct from jsonb_build_object(
       'po_attachments|aal2_gate',                                '81e89ffea43745eb9c4a54019a609036',
       'po_attachments|po_attachments manage delete',             '2e837db7368ae3c73a1aa8f2aef03382',
       'po_attachments|po_attachments read',                      '02e19854b3dc5a1d2fe52f533a5b4ba4',
       'order_request_attachments|aal2_gate',                     '81e89ffea43745eb9c4a54019a609036',
       'order_request_attachments|order_request_attachments manager delete', '5de3f6883cbc786af5450440223da58e',
       'order_request_attachments|order_request_attachments read',           '10e23d8babe7de47e5cae5baf8088f90') then
    v_bad := v_bad || format(' policies drifted (found %s rules: %s);',
                             (select count(*) from jsonb_object_keys(v_found)), v_found::text);
  end if;
  -- No permissive rule for INSERT or ALL is left on either table.
  for r in
    select c.relname, pol.polname
      from pg_policy pol join pg_class c on c.oid = pol.polrelid
     where pol.polrelid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'))
       and pol.polpermissive and pol.polcmd in ('a', '*')
  loop
    v_bad := v_bad || format(' public.%s(insert) drifted (a permissive rule for insert remains: %s);', r.relname, r.polname);
  end loop;
  if (select count(*) from pg_policy pol
       where pol.polrelid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'))
         and not pol.polpermissive) <> 2 then
    v_bad := v_bad || ' policies(session_rule) drifted;';
  end if;

  -- Row level security as before.
  for r in
    select c.relname, c.relrowsecurity, c.relforcerowsecurity
      from pg_class c
     where c.oid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'))
  loop
    if not r.relrowsecurity or r.relforcerowsecurity then
      v_bad := v_bad || format(' public.%s(rls) drifted;', r.relname);
    end if;
  end loop;

  -- The privileges: after, as listed; PUBLIC none; no column-level grant; no
  -- insert (and no update of po_attachments) through any column either.
  select string_agg(r2.role || '.' || r2.tbl || '='
                    || case when has_table_privilege(r2.role, 'public.' || r2.tbl, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || r2.tbl, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || r2.tbl, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || r2.tbl, 'delete') then 't' else 'f' end,
                    ' ' order by r2.ord, r2.rord)
    into v_priv
    from (values (1, 1, 'po_attachments', 'anon'), (1, 2, 'po_attachments', 'authenticated'), (1, 3, 'po_attachments', 'service_role'),
                 (2, 1, 'order_request_attachments', 'anon'), (2, 2, 'order_request_attachments', 'authenticated'),
                 (2, 3, 'order_request_attachments', 'service_role')) r2(ord, rord, tbl, role);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;
  select count(*) into v_acl
    from pg_class c, lateral aclexplode(c.relacl) a
   where c.oid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'))
     and a.grantee = 0 and a.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE');
  if v_acl <> 0 then
    v_bad := v_bad || format(' privileges(public) drifted (PUBLIC holds %s of them);', v_acl);
  end if;
  select count(*) into v_col
    from pg_attribute a
   where a.attrelid in (to_regclass('public.po_attachments'), to_regclass('public.order_request_attachments'))
     and a.attnum > 0 and not a.attisdropped and a.attacl is not null;
  if v_col <> 0 then
    v_bad := v_bad || format(' privileges(columns) drifted (%s column-level grants);', v_col);
  end if;
  if has_any_column_privilege('authenticated', 'public.po_attachments', 'insert')
     or has_any_column_privilege('authenticated', 'public.order_request_attachments', 'insert')
     or has_any_column_privilege('anon', 'public.po_attachments', 'insert')
     or has_any_column_privilege('anon', 'public.order_request_attachments', 'insert')
     or has_any_column_privilege('authenticated', 'public.po_attachments', 'update')
     or has_any_column_privilege('anon', 'public.po_attachments', 'update') then
    v_bad := v_bad || ' privileges(any_column) drifted (a table or column grant allows insert, or update of po_attachments);';
  end if;

  -- The server's writer is as before.
  if not exists (select 1 from pg_roles where rolname = 'service_role' and rolbypassrls) then
    v_bad := v_bad || ' service_role(writer) drifted (does not bypass row level security);';
  end if;
  if v_trg is not null then
    v_bad := v_bad || format(' triggers drifted (%s);', v_trg);
  end if;

  if v_bad <> '' then
    raise exception 'attachment_rows_postcheck:%', v_bad using errcode = '55000', hint = 'attachment_rows_postcheck';
  end if;
end
$post_attachment_rows$;

reset lock_timeout;
