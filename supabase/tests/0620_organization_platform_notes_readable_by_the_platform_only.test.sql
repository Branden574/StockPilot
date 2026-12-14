-- supabase/tests/0620_organization_platform_notes_readable_by_the_platform_only.test.sql
-- Proves migration 0620 (three columns of organizations are read through the
-- service role only).
--
-- authenticated holds SELECT on 31 named columns of public.organizations and on
-- none of billing_notes, custom_price_cents and custom_price_interval, and no
-- table-wide SELECT. A select that names one of the three, or asks for every
-- column, is refused (42501). Every other read the apps make as a member still
-- answers for every default role, the writes of a member are as they were, and
-- the service role reads and writes all three. A new organizations column needs
-- its grant decided in its own migration: T1 and T2 turn red until it is.
--
-- PART K  (K1-K9)    Kept working, for every default role (owner, admin,
--                    manager, staff, viewer): all 31 columns, the
--                    request-context function, the dashboard organization
--                    read, the API context reads, the phone's membership embed
--                    and the web session embeds; an admin's ordinary update.
-- PART R  (R1-R8)    Refused: each of the three, every column, a filter on one,
--                    a RETURNING of one, for each default role; another
--                    organization's member and anon read no row.
-- PART S  (S1-S3)    The service role reads and writes the three; anon's
--                    column reads are as they were.
-- PART T  (T1-T6)    The column list, the column grants, the whole-table
--                    privileges, the comments.
-- PART P  (P0-P6)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X4)    Mutation controls (each built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att / pg_temp.val, which switch role and claims inside a
-- subtransaction that is always undone. Namespace 06200000.
-- Run via `supabase test db` after `supabase db reset`.

begin;
select plan(41);

\set orgA  '\'06200000-0000-4000-8000-00000000000a\''
\set orgB  '\'06200000-0000-4000-8000-00000000000b\''
\set u_own '\'06200000-0000-4000-8000-0000000000a1\''
\set u_adm '\'06200000-0000-4000-8000-0000000000a2\''
\set u_mgr '\'06200000-0000-4000-8000-0000000000a3\''
\set u_stf '\'06200000-0000-4000-8000-0000000000a4\''
\set u_vwr '\'06200000-0000-4000-8000-0000000000a5\''
\set u_bad '\'06200000-0000-4000-8000-0000000000b1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:u_own, 'own@s147.invalid', '{}'), (:u_adm, 'adm@s147.invalid', '{}'), (:u_mgr, 'mgr@s147.invalid', '{}'),
  (:u_stf, 'stf@s147.invalid', '{}'), (:u_vwr, 'vwr@s147.invalid', '{}'), (:u_bad, 'bad@s147.invalid', '{}');
insert into public.organizations (id, name, slug, billing_notes, custom_price_cents, custom_price_interval, billing_arrangement, all_modules_comp) values
  (:orgA, 'S147 Org A', 's147-org-a', 'note one', 1200, 'month', 'custom', true),
  (:orgB, 'S147 Org B', 's147-org-b', 'note two', 3400, 'year', 'custom', false);
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()), (:orgA, :u_adm, 'admin', now()), (:orgA, :u_mgr, 'manager', now()),
  (:orgA, :u_stf, 'staff', now()), (:orgA, :u_vwr, 'viewer', now()), (:orgB, :u_bad, 'admin', now());

create temp table roles (r text, sub uuid);
insert into roles values ('owner', :u_own), ('admin', :u_adm), ('manager', :u_mgr), ('staff', :u_stf), ('viewer', :u_vwr);

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<rows>' or
-- 'ERR:<sqlstate>'.
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XX620', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
  end;
  if v_state = 'XX620' then
    return 'ok';
  end if;
  return 'ERR:' || v_state;
end $$;

-- A single value: p_sql returns one text, read as p_as, then ALWAYS undone:
-- the value, or 'ERR:<sqlstate>'.
create function pg_temp.val(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_val text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v_val;
    raise exception using errcode = 'XX620', message = coalesce(v_val, '<null>');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX620' then
    return v_msg;
  end if;
  return 'ERR:' || v_state;
end $$;

-- The same for every default role (joined with ' '), each as its own member.
create function pg_temp.each_role(p_sql text) returns text language sql as $$
  select string_agg(pg_temp.val('authenticated', sub, p_sql), ' ' order by r) from roles
$$;
create function pg_temp.each_att(p_sql text) returns text language sql as $$
  select string_agg(pg_temp.att('authenticated', sub, p_sql), ' ' order by r) from roles
$$;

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

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0620', p_tag);
    raise exception using errcode = 'XX620', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX620' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;(]+(?:\([^)]*\))?) drifted', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on public tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then
      execute p_sql;
    end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname = 'public'
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XX620', message = 'undo';
  exception when sqlstate 'XX620' then
    null;
  end;
  return v;
end $$;

-- A statement as the superuser, ALWAYS undone, then the result of p_sql as p_as.
create function pg_temp.val_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.val(p_as, p_sub, p_sql);
    raise exception using errcode = 'XX620', message = 'undo';
  exception when sqlstate 'XX620' then
    null;
  end;
  return v;
end $$;

-- The state before 0620, restated in an undone block.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
revoke select on public.organizations from authenticated;
grant select on public.organizations to authenticated
$p$
$f$;

-- ── The reads the apps make as a member (select lists copied from the code) ─
-- the 31 columns
create function pg_temp.all31() returns text language sql as $$
  select 'id, name, slug, logo_url, industry, size, timezone, currency, plan, stripe_customer_id, stripe_subscription_id, trial_ends_at, created_at, updated_at, terminology, mfa_policy, public_request_token_rotated_at, public_request_blurb, po_terms, domain_pack, nav_overrides, dashboard_layout, order_status_config, access_tier, billing_arrangement, trial_started_at, trial_tier, all_modules_comp, public_request_token_hash, email_routing, order_catalog_last_hide_at'
$$;
-- the request-context function: the organization it names per membership
create function pg_temp.ctx_sql() returns text language sql as $$
  select $q$select (select string_agg((m -> 'organization' ->> 'name') || '/' || (m -> 'organization' ->> 'all_modules_comp') || '/' || (m -> 'organization' ->> 'mfa_policy'), ',')
                      from jsonb_array_elements(public.get_request_context() -> 'memberships') m)$q$
$$;
-- the dashboard organization read (apps/web/src/lib/dashboard/request-cache.ts getOrgRowForRequest)
create function pg_temp.dash_sql() returns text language sql as $$
  select format($q$select (select count(*) from (select terminology, mfa_policy, logo_url, timezone, nav_overrides, dashboard_layout, order_status_config, all_modules_comp, order_catalog_last_hide_at from public.organizations where id = %L) x)::text$q$, '06200000-0000-4000-8000-00000000000a')
$$;
-- the API context reads (apps/web/src/lib/auth/api-context.ts)
create function pg_temp.api_sql() returns text language sql as $$
  select format($q$select (select mfa_policy from public.organizations where id = %1$L) || '/' || (select all_modules_comp::text from public.organizations where id = %1$L)$q$, '06200000-0000-4000-8000-00000000000a')
$$;
-- the phone's membership embed (apps/mobile/src/lib/use-workspace.ts) and the
-- web session embeds (apps/web/src/lib/auth/session.ts), as PostgREST builds
-- them: the member's rows with the organization's named columns joined in
create function pg_temp.embed_sql() returns text language sql as $$
  select $q$select string_agg(m.role || '/' || o.name || '/' || o.mfa_policy || '/' || coalesce(o.logo_url, '-') || '/' || o.id::text, ',' order by m.organization_id)
              from public.organization_members m
              left join lateral (select o2.id, o2.name, o2.logo_url, o2.mfa_policy from public.organizations o2 where o2.id = m.organization_id) o on true
             where m.user_id = (select auth.uid()) and m.accepted_at is not null$q$
$$;

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
select is(
  pg_temp.each_att('select ' || pg_temp.all31() || ' from public.organizations'),
  'ok ok ok ok ok',
  'K1: every default role (admin, manager, owner, staff, viewer) reads all 31 columns of its own organization');
select is(
  pg_temp.each_role(pg_temp.ctx_sql()),
  'S147 Org A/true/admins_required S147 Org A/true/admins_required S147 Org A/true/admins_required S147 Org A/true/admins_required S147 Org A/true/admins_required',
  'K2: the request-context function answers for every default role, the organization with its name, all-modules flag and sign-in policy');
select is(
  pg_temp.each_role(pg_temp.dash_sql()),
  '1 1 1 1 1',
  'K3: the dashboard organization read (nine columns) answers one row for every default role');
select is(
  pg_temp.each_role(pg_temp.api_sql()),
  'admins_required/true admins_required/true admins_required/true admins_required/true admins_required/true',
  'K4: the API context reads (sign-in policy, all-modules flag) answer for every default role');
select is(
  pg_temp.each_role(pg_temp.embed_sql()),
  'admin/S147 Org A/admins_required/-/06200000-0000-4000-8000-00000000000a manager/S147 Org A/admins_required/-/06200000-0000-4000-8000-00000000000a owner/S147 Org A/admins_required/-/06200000-0000-4000-8000-00000000000a staff/S147 Org A/admins_required/-/06200000-0000-4000-8000-00000000000a viewer/S147 Org A/admins_required/-/06200000-0000-4000-8000-00000000000a',
  'K5: the phone''s membership embed and the web session embeds answer for every default role');
select is(
  pg_temp.att('authenticated', :u_adm, $q$update public.organizations set name = 'Renamed', po_terms = 'terms' where id = '06200000-0000-4000-8000-00000000000a' returning id, name$q$),
  'ok',
  'K6: an admin''s ordinary update of the organization with a RETURNING of readable columns still lands');
select is(
  pg_temp.att('authenticated', :u_adm, $q$update public.organizations set billing_notes = 'x' where id = '06200000-0000-4000-8000-00000000000a'$q$),
  'ERR:42501',
  'K7: an admin''s write to a platform column is refused as before (the billing write guard, 0218)');
select is(
  pg_temp.each_att($q$select count(*) from public.organizations$q$),
  'ok ok ok ok ok',
  'K8: a count of the organizations a member can see needs no column privilege and answers');
select is(
  pg_temp.val('authenticated', :u_adm, $q$select (select count(*) from public.organizations)::text || '/' || (select count(*) from public.organization_members)::text$q$),
  '1/5',
  'K9: a member still sees exactly the one organization and its members (the row rules are as they were)');

-- ═══ PART R: refused ════════════════════════════════════════════════════════
select is(
  pg_temp.each_att('select billing_notes from public.organizations'),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'R1: billing_notes is refused (42501) for every default role');
select is(
  pg_temp.each_att('select custom_price_cents from public.organizations') || ' / ' || pg_temp.each_att('select custom_price_interval from public.organizations'),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501 / ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'R2: custom_price_cents and custom_price_interval are refused for every default role');
select is(
  pg_temp.each_att('select * from public.organizations') || ' / ' || pg_temp.each_att('select o.* from public.organizations o'),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501 / ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'R3: a select of every column is refused for every default role');
select is(
  pg_temp.each_att($q$select id from public.organizations where billing_notes is not null$q$)
  || ' / ' || pg_temp.each_att($q$select id from public.organizations order by custom_price_cents$q$)
  || ' / ' || pg_temp.each_att($q$select to_jsonb(o) from public.organizations o$q$),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501 / ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501 / ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'R4: a filter on, an ordering by, or a whole-row value that reads a platform column is refused for every default role');
select is(
  pg_temp.att('authenticated', :u_adm, $q$update public.organizations set name = 'Again' where id = '06200000-0000-4000-8000-00000000000a' returning billing_notes$q$)
  || ' / ' || pg_temp.att('authenticated', :u_own, $q$update public.organizations set name = 'Again' where id = '06200000-0000-4000-8000-00000000000a' returning *$q$),
  'ERR:42501 / ERR:42501',
  'R5: an update that returns a platform column, or every column, is refused');
select is(
  pg_temp.att('authenticated', :u_bad, $q$select billing_notes from public.organizations$q$)
  || ' / ' || pg_temp.val('authenticated', :u_bad, $q$select count(*)::text from public.organizations where id = '06200000-0000-4000-8000-00000000000a'$q$),
  'ERR:42501 / 0',
  'R6: a member of another organization is refused the columns and reads none of this organization''s row');
select is(
  pg_temp.att('anon', null, $q$select count(*) from public.organizations$q$)
  || ' / ' || pg_temp.val('anon', null, $q$select count(*)::text from public.organizations$q$),
  'ok / 0',
  'R7: anon reads no organization row (no rule lets it)');
select is(
  pg_temp.att('authenticated', :u_adm, $q$select 1 from public.organizations o, public.organizations o2 where o2.id = o.id and o2.custom_price_interval = 'month'$q$),
  'ERR:42501',
  'R8: a join that touches a platform column is refused');

-- ═══ PART S: the service role and anon ══════════════════════════════════════
select is(
  pg_temp.val('service_role', null, $q$select billing_notes || '/' || custom_price_cents || '/' || custom_price_interval from public.organizations where id = '06200000-0000-4000-8000-00000000000a'$q$)
  || ' / ' || pg_temp.att('service_role', null, $q$select * from public.organizations$q$),
  'note one/1200/month / ok',
  'S1: the service role reads the three columns and every column');
select is(
  pg_temp.val('service_role', null, $q$update public.organizations set billing_notes = 'note three', custom_price_cents = 5600, custom_price_interval = 'year' where id = '06200000-0000-4000-8000-00000000000a' returning billing_notes || '/' || custom_price_cents || '/' || custom_price_interval$q$),
  'note three/5600/year',
  'S2: the service role writes and reads back the three columns (the platform console''s billing write)');
select is(
  (select count(*)::text from pg_attribute a
    where a.attrelid = 'public.organizations'::regclass and a.attnum > 0 and not a.attisdropped
      and has_column_privilege('anon', 'public.organizations', a.attname, 'select')),
  '34',
  'S3: anon''s column reads are as they were (every column; no row rule lets it read a row, R7)');

-- ═══ PART T: pins ═══════════════════════════════════════════════════════════
select is(
  (select string_agg(a.attname::text, ',' order by a.attname::text collate "C") from pg_attribute a
    where a.attrelid = 'public.organizations'::regclass and a.attnum > 0 and not a.attisdropped),
  'access_tier,all_modules_comp,billing_arrangement,billing_notes,created_at,currency,custom_price_cents,custom_price_interval,dashboard_layout,domain_pack,email_routing,id,industry,logo_url,mfa_policy,name,nav_overrides,order_catalog_last_hide_at,order_status_config,plan,po_terms,public_request_blurb,public_request_token_hash,public_request_token_rotated_at,size,slug,stripe_customer_id,stripe_subscription_id,terminology,timezone,trial_ends_at,trial_started_at,trial_tier,updated_at',
  'T1: the table holds exactly the 34 columns this migration names (a column added later turns this red until its grant is decided in its own migration)');
select is(
  (select string_agg(a.attname::text, ',' order by a.attname::text collate "C") from pg_attribute a
    where a.attrelid = 'public.organizations'::regclass and a.attnum > 0 and not a.attisdropped
      and has_column_privilege('authenticated', 'public.organizations', a.attname, 'select')),
  'access_tier,all_modules_comp,billing_arrangement,created_at,currency,dashboard_layout,domain_pack,email_routing,id,industry,logo_url,mfa_policy,name,nav_overrides,order_catalog_last_hide_at,order_status_config,plan,po_terms,public_request_blurb,public_request_token_hash,public_request_token_rotated_at,size,slug,stripe_customer_id,stripe_subscription_id,terminology,timezone,trial_ends_at,trial_started_at,trial_tier,updated_at',
  'T2: authenticated may read exactly the 31 columns (none of billing_notes, custom_price_cents, custom_price_interval)');
select is(
  (select string_agg(r.role || '.' || has_table_privilege(r.role, 'public.organizations', 'select')::text
                     || has_table_privilege(r.role, 'public.organizations', 'insert')::text
                     || has_table_privilege(r.role, 'public.organizations', 'update')::text
                     || has_table_privilege(r.role, 'public.organizations', 'delete')::text, ' ' order by r.role)
     from (values ('anon'), ('authenticated'), ('service_role')) r(role)),
  'anon.truetruetruetrue authenticated.falsetruetruetrue service_role.truetruetruetrue',
  'T3: the whole-table privileges: authenticated lost only the whole-table SELECT; INSERT, UPDATE, DELETE, anon and service_role are as they were');
select is(
  (select string_agg(a.attname::text, ',' order by a.attname::text collate "C") from pg_attribute a
    where a.attrelid = 'public.organizations'::regclass and a.attnum > 0 and not a.attisdropped and a.attacl is not null),
  (select string_agg(a.attname::text, ',' order by a.attname::text collate "C") from pg_attribute a
    where a.attrelid = 'public.organizations'::regclass and a.attnum > 0 and not a.attisdropped
      and has_column_privilege('authenticated', 'public.organizations', a.attname, 'select')),
  'T4: the column-level privileges held by name are exactly the readable 31');
select is(
  (select count(*)::text from pg_attribute a
    where a.attrelid = 'public.organizations'::regclass and a.attnum > 0 and not a.attisdropped
      and has_column_privilege('authenticated', 'public.organizations', a.attname, 'insert')
      and has_column_privilege('authenticated', 'public.organizations', a.attname, 'update')),
  '34',
  'T5: the write privileges of authenticated are held on all 34 columns as before');
select is(
  (select string_agg(a.attname::text, ',' order by a.attname::text collate "C")
     from pg_description d join pg_attribute a on a.attrelid = d.objoid and a.attnum = d.objsubid
    where d.objoid = 'public.organizations'::regclass and d.classoid = 'pg_class'::regclass and d.description like '0620:%'),
  'billing_notes,custom_price_cents,custom_price_interval',
  'T6: the three columns carry the comment');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('0620', '$pre620$')::text || '/' || pg_temp.mig_count('0620', '$lock620$')::text || '/' || pg_temp.mig_count('0620', '$post620$')::text,
  '1/1/1',
  'P0: the CLI recorded 0620''s preflight, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre620$', null),
  '55000:s147_preflight:authenticated(select), privileges',
  'P1: run again after 0620, the preflight stops before changing anything (55000): the whole-table SELECT is gone and the columns hold their own privileges');
select is(
  pg_temp.try_block('$pre620$', pg_temp.pre_state()),
  'ok',
  'P2: on the privileges before 0620 the preflight passes');
select is(
  pg_temp.try_block('$pre620$', pg_temp.pre_state() || $x$;alter table public.organizations add column zz_probe text$x$)
  || ' / ' || pg_temp.try_block('$pre620$', pg_temp.pre_state() || $x$;alter table public.organizations drop column industry$x$),
  '55000:s147_preflight:public.organizations(columns) / 55000:s147_preflight:public.organizations(columns)',
  'P3: a column added or dropped stops the preflight and names the column list');
select is(
  pg_temp.try_block('$pre620$', pg_temp.pre_state() || $x$;revoke insert on public.organizations from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre620$', pg_temp.pre_state() || $x$;revoke select on public.organizations from anon$x$)
  || ' / ' || pg_temp.try_block('$pre620$', pg_temp.pre_state() || $x$;revoke update on public.organizations from service_role$x$),
  '55000:s147_preflight:authenticated(insert) / 55000:s147_preflight:anon(select) / 55000:s147_preflight:service_role(update)',
  'P4: a privilege of authenticated, anon or service_role other than the ones this migration expects stops the preflight');
select is(
  pg_temp.try_block('$pre620$', pg_temp.pre_state() || $x$;grant select (id) on public.organizations to anon;revoke select on public.organizations from authenticated;grant select (id, name) on public.organizations to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre620$', pg_temp.pre_state() || $x$;alter table public.organizations force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre620$', pg_temp.pre_state() || $x$;alter table public.organizations disable row level security$x$),
  '55000:s147_preflight:authenticated(select), privileges / 55000:s147_preflight:public.organizations(rls) / 55000:s147_preflight:public.organizations(rls)',
  'P5: a column privilege held by name, or forced or disabled row level security, stops the preflight');
select is(
  pg_temp.try_block('$pre620$', pg_temp.pre_state() || $x$;alter table public.organizations add column zz_probe text;alter table public.organizations drop column industry$x$),
  '55000:s147_preflight:public.organizations(columns)',
  'P6: the column list is pinned by name: one added and one dropped is not the same list');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null) || ' / ' || pg_temp.locks_after(pg_temp.mig('0620', '$lock620$')),
  'none / public.organizations=AccessExclusiveLock',
  'A1: the lock prelude takes ACCESS EXCLUSIVE on organizations and on no other public table');
select is(
  pg_temp.try_block('$post620$', null),
  'ok',
  'A2: the post-check passes on the state 0620 leaves');
select is(
  pg_temp.try_block('$post620$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post620$', $$grant select (billing_notes) on public.organizations to authenticated$$)
  || ' / ' || pg_temp.try_block('$post620$', $$revoke select (name) on public.organizations from authenticated$$)
  || ' / ' || pg_temp.try_block('$post620$', $$revoke insert on public.organizations from authenticated$$)
  || ' / ' || pg_temp.try_block('$post620$', $$revoke select on public.organizations from anon; grant select (name) on public.organizations to anon$$)
  || ' / ' || pg_temp.try_block('$post620$', $$comment on column public.organizations.billing_notes is null$$),
  '55000:s147_postcheck:authenticated(readable platform columns 3 of 0), authenticated(whole-table select) / '
  '55000:s147_postcheck:authenticated(readable platform columns 1 of 0) / '
  '55000:s147_postcheck:authenticated(readable columns 30 of 31) / '
  '55000:s147_postcheck:authenticated(insert) / '
  '55000:s147_postcheck:anon(readable columns 1 of 34), anon(select) / '
  '55000:s147_postcheck:comments',
  'A3: the post-check stops the file when a platform column is readable, a column of the 31 is not, a write privilege is gone, anon is changed or a comment is missing');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
select is(
  pg_temp.val_after($x$grant select on public.organizations to authenticated$x$, 'authenticated', :u_stf, $q$select billing_notes || '/' || custom_price_cents || '/' || custom_price_interval from public.organizations$q$),
  'note one/1200/month',
  'X1: a mutant that leaves the whole-table SELECT lets a member read the three (the revoke is what refuses R1-R4)');
select is(
  pg_temp.val_after($x$revoke select (all_modules_comp) on public.organizations from authenticated$x$, 'authenticated', :u_stf, pg_temp.ctx_sql()),
  'ERR:42501',
  'X2: a mutant that leaves one of the 31 out refuses the request-context function (K2 is sensitive to a missing column)');
select is(
  pg_temp.val_after($x$revoke select (mfa_policy) on public.organizations from authenticated$x$, 'authenticated', :u_stf, pg_temp.api_sql())
  || ' / ' || pg_temp.val_after($x$revoke select (order_catalog_last_hide_at) on public.organizations from authenticated$x$, 'authenticated', :u_stf, pg_temp.dash_sql())
  || ' / ' || pg_temp.val_after($x$revoke select (logo_url) on public.organizations from authenticated$x$, 'authenticated', :u_stf, pg_temp.embed_sql()),
  'ERR:42501 / ERR:42501 / ERR:42501',
  'X3: a mutant that leaves out a column one of the API, dashboard or embed reads names refuses that read');
select is(
  pg_temp.val_after($x$grant select (billing_notes) on public.organizations to authenticated$x$, 'authenticated', :u_stf, $q$select billing_notes from public.organizations$q$),
  'note one',
  'X4: a mutant that grants one of the three by name lets a member read it (the 31-name list is what refuses)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select name || '/' || billing_notes || '/' || custom_price_cents || '/' || custom_price_interval || '/' || coalesce(po_terms, '-')
     from public.organizations where id = :orgA),
  'S147 Org A/note one/1200/month/-',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
