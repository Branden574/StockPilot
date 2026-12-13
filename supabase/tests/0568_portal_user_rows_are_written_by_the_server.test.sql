-- supabase/tests/0568_portal_user_rows_are_written_by_the_server.test.sql
-- Proves migration 0568: a customer_users row (a portal user) is created and
-- changed only by the server. INSERT and UPDATE on the table are revoked from
-- anon and authenticated; SELECT and DELETE stay for them; service_role keeps
-- every privilege.
--
-- Personas (made-up): oA owner, mA manager, sP staff holding the
-- customers:manage override, sA staff of organization A; mB manager of
-- organization B; acct, acct2 portal accounts. Customers c1, c2 belong to
-- organization A, cB to organization B.
--
-- PART G  (G1-G6)     The grants, read back for every API role and PUBLIC,
--                     table level and column level.
-- PART R  (R1-R11)    Refusals: every member role the table's rules admit,
--                     the portal account itself and anon cannot insert,
--                     upsert or update a row (42501, from the privilege).
-- PART K  (K1-K11)    Kept working: the member reads and removes own
--                     organization's rows, nothing of another organization's;
--                     the service role writes the invite, re-invite and the
--                     acceptance stamp under the stamp trigger; the foreign
--                     key actions of a customer, account and organization
--                     deletion.
-- PART P  (P0-P8)     The preflight, replayed from the statements the CLI
--                     recorded: passes on the state before the file, refuses
--                     a second run and names each planted drift.
-- PART A  (A1-A8)     The post-check, replayed the same way, names each
--                     planted grant.
-- PART L  (L1)        The statement takes no table lock.
-- PART Z  (Z1)        Every undone attempt changed nothing.
--
-- Fixtures are written as the test superuser. Every attempt as an API role
-- runs through pg_temp.att, which switches role and claims inside a
-- subtransaction that is always undone.
-- Namespace a8400000. Run via `supabase test db` after `supabase db reset`.

begin;
set local timezone to 'UTC';
select plan(50);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.customer_users'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orga  '\'a8400000-0000-4000-8000-00000000000a\''
\set orgb  '\'a8400000-0000-4000-8000-00000000000b\''
\set oa    '\'a8400000-0000-4000-8000-0000000000a1\''
\set ma    '\'a8400000-0000-4000-8000-0000000000a3\''
\set sp    '\'a8400000-0000-4000-8000-0000000000a4\''
\set sa    '\'a8400000-0000-4000-8000-0000000000a5\''
\set mb    '\'a8400000-0000-4000-8000-0000000000b1\''
\set acct  '\'a8400000-0000-4000-8000-000000000021\''
\set acct2 '\'a8400000-0000-4000-8000-000000000022\''
\set c1    '\'a8400000-0000-4000-8000-0000000000c1\''
\set c2    '\'a8400000-0000-4000-8000-0000000000c2\''
\set cb    '\'a8400000-0000-4000-8000-0000000000cb\''

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<rows>'
-- or 'ERR:<sqlstate>:<message>'.
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XX568', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX568' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- The same, but the statement is KEPT: for the writes whose result the next
-- lines read.
create function pg_temp.do_as(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    return 'ok:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    perform set_config('role', 'none', true);
    return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
  end;
end $$;

create function pg_temp.denied() returns text language sql as $$
  select 'ERR:42501:permission denied for table customer_users'
$$;

-- The app's invite, as the server's upsert sends it.
create function pg_temp.invite_sql(p_customer uuid, p_user uuid, p_email text, p_by uuid) returns text language sql as $$
  select format($q$insert into public.customer_users (customer_id, user_id, email, invited_by)
         values (%L, %L, %L, %L)
         on conflict (customer_id, user_id) do update
           set email = excluded.email, invited_by = excluded.invited_by$q$, p_customer, p_user, p_email, p_by)
$$;

create function pg_temp.times(p_customer uuid, p_user uuid) returns text language sql as $$
  select coalesce((select coalesce(accepted_at::text, 'null') || '|' || invited_at::text
                     from public.customer_users where customer_id = p_customer and user_id = p_user), 'none')
$$;

-- The statements the CLI recorded for the migration that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'portal_user_rows_are_written_by_the_server' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XX568', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX568' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The table locks this backend holds in public, auth, storage and realtime
-- after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  create temporary table if not exists pg_temp.locks_before568 (rel oid, mode text) on commit drop;
  truncate pg_temp.locks_before568;
  insert into pg_temp.locks_before568
    select l.relation, l.mode from pg_locks l where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted;
  begin
    execute p_sql;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and not exists (select 1 from pg_temp.locks_before568 b where b.rel = l.relation and b.mode = l.mode);
    raise exception using errcode = 'XX568', message = 'undo';
  exception when sqlstate 'XX568' then
    null;
  end;
  return v;
end $$;

-- The state before the file: the two privileges held again.
create function pg_temp.pre_state() returns text language sql as $f$
  select 'grant insert, update on table public.customer_users to anon, authenticated'
$f$;

-- ── Fixtures (as the test superuser) ────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:oa,    'wr-owner@test.local',  '{}'::jsonb),
  (:ma,    'wr-mgr@test.local',    '{}'::jsonb),
  (:sp,    'wr-staffp@test.local', '{}'::jsonb),
  (:sa,    'wr-staff@test.local',  '{}'::jsonb),
  (:mb,    'wr-mgr-b@test.local',  '{}'::jsonb),
  (:acct,  'wr-buyer@test.local',  '{}'::jsonb),
  (:acct2, 'wr-buyer2@test.local', '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  (:orga, 'Writes Org A', 'writes-a-test'),
  (:orgb, 'Writes Org B', 'writes-b-test');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orga, :oa, 'owner',   now()),
  (:orga, :ma, 'manager', now()),
  (:orga, :sp, 'staff',   now()),
  (:orga, :sa, 'staff',   now()),
  (:orgb, :mb, 'manager', now());
insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
  values (:orga, :sp, 'customers:manage', true);
insert into public.customers (id, organization_id, name) values
  (:c1, :orga, 'Harbor Elementary'),
  (:c2, :orga, 'Ridge Middle'),
  (:cb, :orgb, 'Meadow Academy');
-- Rows written as the platform would (postgres): acct accepted in A (c2) and
-- pending in B (cb); acct2 pending in A (c1).
insert into public.customer_users (customer_id, user_id, email, invited_at, accepted_at) values
  (:c2, :acct,  'wr-buyer@test.local',  '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z'),
  (:cb, :acct,  'wr-buyer@test.local',  '2026-01-03T00:00:00Z', null),
  (:c1, :acct2, 'wr-buyer2@test.local', '2026-01-05T00:00:00Z', null);

-- ═══ PART G: the grants ════════════════════════════════════════════════════
select is(
  (select string_agg(r || ':' || has_table_privilege(r, 'public.customer_users', 'INSERT')::text
                       || ':' || has_table_privilege(r, 'public.customer_users', 'UPDATE')::text, ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role']) r),
  'anon:false:false authenticated:false:false service_role:true:true',
  'G1: anon and authenticated hold neither INSERT nor UPDATE on customer_users; service_role holds both');
select is(
  (select string_agg(r || ':' || has_table_privilege(r, 'public.customer_users', 'SELECT')::text
                       || ':' || has_table_privilege(r, 'public.customer_users', 'DELETE')::text, ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role']) r),
  'anon:true:true authenticated:true:true service_role:true:true',
  'G2: SELECT and DELETE are unchanged for all three roles');
select is(
  (select string_agg(r || ':' || has_any_column_privilege(r, 'public.customer_users', 'INSERT')::text
                       || ':' || has_any_column_privilege(r, 'public.customer_users', 'UPDATE')::text, ' ' order by r)
     from unnest(array['anon', 'authenticated']) r),
  'anon:false:false authenticated:false:false',
  'G3: no column-level INSERT or UPDATE remains for anon or authenticated');
select is(
  (select count(*)::text from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    where c.oid = 'public.customer_users'::regclass and a.grantee = 0),
  '0', 'G4: PUBLIC holds no privilege on the table');
-- Re-pinned by 0564: TRUNCATE, REFERENCES and TRIGGER are removed from anon and authenticated on every public table by 0564, which is below this layer.
select is(
  (select string_agg(r || ':' || has_table_privilege(r, 'public.customer_users', 'TRUNCATE')::text
                       || ':' || has_table_privilege(r, 'public.customer_users', 'REFERENCES')::text
                       || ':' || has_table_privilege(r, 'public.customer_users', 'TRIGGER')::text, ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role']) r),
  'anon:false:false:false authenticated:false:false:false service_role:true:true:true',
  'G5: the other privileges of 0402 are untouched (another item''s)');
select is(
  (select string_agg(polname || '|' || polcmd::text, ',' order by polname)
     from pg_policy where polrelid = 'public.customer_users'::regclass),
  'customer_users_select|r,customer_users_write|*',
  'G6: the two rules of 0250 are unchanged');

-- ═══ PART R: refusals ══════════════════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :ma::uuid,
    $$insert into public.customer_users (customer_id, user_id, email)
        values ('a8400000-0000-4000-8000-0000000000c1', 'a8400000-0000-4000-8000-000000000021', 'wr-buyer@test.local')$$),
  pg_temp.denied(), 'R1: a manager of the organization cannot insert a row for any account');
select is(
  pg_temp.att('authenticated', :ma::uuid,
    pg_temp.invite_sql(:c1::uuid, :acct::uuid, 'wr-buyer@test.local', :ma::uuid)),
  pg_temp.denied(), 'R2: ... nor upsert one (the old invite)');
select is(
  pg_temp.att('authenticated', :ma::uuid,
    $$update public.customer_users set email = 'wr-other@test.local'
       where customer_id = 'a8400000-0000-4000-8000-0000000000c1'$$),
  pg_temp.denied(), 'R3: ... nor change a row''s address');
select is(
  pg_temp.att('authenticated', :ma::uuid,
    $$update public.customer_users set invited_by = null$$),
  pg_temp.denied(), 'R4: ... nor its inviter');
select is(
  pg_temp.att('authenticated', :oa::uuid,
    $$insert into public.customer_users (customer_id, user_id, email)
        values ('a8400000-0000-4000-8000-0000000000c1', 'a8400000-0000-4000-8000-000000000021', 'wr-buyer@test.local')$$),
  pg_temp.denied(), 'R5: the owner cannot insert either');
select is(
  pg_temp.att('authenticated', :sp::uuid,
    $$insert into public.customer_users (customer_id, user_id, email)
        values ('a8400000-0000-4000-8000-0000000000c1', 'a8400000-0000-4000-8000-000000000021', 'wr-buyer@test.local')$$),
  pg_temp.denied(), 'R6: ... nor staff holding customers:manage');
select is(
  pg_temp.att('authenticated', :sa::uuid,
    $$insert into public.customer_users (customer_id, user_id, email)
        values ('a8400000-0000-4000-8000-0000000000c1', 'a8400000-0000-4000-8000-000000000021', 'wr-buyer@test.local')$$),
  pg_temp.denied(), 'R7: ... nor staff without it');
select is(
  pg_temp.att('authenticated', :mb::uuid,
    $$insert into public.customer_users (customer_id, user_id, email)
        values ('a8400000-0000-4000-8000-0000000000c1', 'a8400000-0000-4000-8000-000000000021', 'wr-buyer@test.local')$$),
  pg_temp.denied(), 'R8: a manager of another organization cannot insert for this one');
select is(
  pg_temp.att('authenticated', :acct::uuid,
    $$insert into public.customer_users (customer_id, user_id, email)
        values ('a8400000-0000-4000-8000-0000000000c1', 'a8400000-0000-4000-8000-000000000021', 'wr-buyer@test.local')$$)
  || ' / ' || pg_temp.att('authenticated', :acct::uuid,
    $$update public.customer_users set accepted_at = now()$$),
  pg_temp.denied() || ' / ' || pg_temp.denied(),
  'R9: the portal account itself can neither insert nor accept a row');
select is(
  pg_temp.att('anon', null,
    $$insert into public.customer_users (customer_id, user_id, email)
        values ('a8400000-0000-4000-8000-0000000000c1', 'a8400000-0000-4000-8000-000000000021', 'wr-buyer@test.local')$$)
  || ' / ' || pg_temp.att('anon', null, $$update public.customer_users set email = 'x@test.local'$$),
  pg_temp.denied() || ' / ' || pg_temp.denied(),
  'R10: anon can neither insert nor update');
select is(
  pg_temp.att('authenticated', :ma::uuid,
    $$insert into public.customer_users (customer_id, user_id, email, accepted_at)
        values ('a8400000-0000-4000-8000-0000000000c1', 'a8400000-0000-4000-8000-000000000021', 'wr-buyer@test.local', now())
        on conflict (customer_id, user_id) do update set accepted_at = excluded.accepted_at$$),
  pg_temp.denied(), 'R11: an upsert that names a time is refused by the privilege before the stamp trigger is reached');

-- ═══ PART K: kept working ══════════════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :ma::uuid, $$select 1 from public.customer_users where customer_id = 'a8400000-0000-4000-8000-0000000000c1' having count(*) = 1$$),
  'ok:1', 'K1: a manager still reads own organization''s rows');
select is(
  pg_temp.att('authenticated', :sa::uuid, $$select 1 from public.customer_users having count(*) = 2$$),
  'ok:1', 'K2: a staff member reads own organization''s two rows and not organization B''s');
select is(
  pg_temp.att('authenticated', :mb::uuid, $$delete from public.customer_users where customer_id in ('a8400000-0000-4000-8000-0000000000c1', 'a8400000-0000-4000-8000-0000000000c2')$$),
  'ok:0', 'K3: a manager of another organization deletes nothing of this one');
select is(
  pg_temp.att('authenticated', :ma::uuid, $$delete from public.customer_users where customer_id = 'a8400000-0000-4000-8000-0000000000c1'$$),
  'ok:1', 'K4: a manager still removes own organization''s portal user');
select is(
  pg_temp.att('authenticated', :sp::uuid, $$delete from public.customer_users where customer_id = 'a8400000-0000-4000-8000-0000000000c1'$$),
  'ok:1', 'K5: staff holding customers:manage still removes one');
select is(
  pg_temp.att('authenticated', :sa::uuid, $$delete from public.customer_users where customer_id = 'a8400000-0000-4000-8000-0000000000c1'$$),
  'ok:0', 'K6: staff without it still removes nothing (the table''s own rule)');
select is(
  pg_temp.do_as('service_role', null,
    pg_temp.invite_sql(:c1::uuid, :acct::uuid, 'wr-buyer@test.local', :ma::uuid)),
  'ok:1', 'K7: the server''s invite inserts a new portal user');
select is(pg_temp.times(:c1, :acct), 'null|' || now()::text,
  'K7b: ... not accepted, invited now');
select is(
  pg_temp.do_as('service_role', null,
    pg_temp.invite_sql(:c2::uuid, :acct::uuid, 'wr-buyer-new@test.local', :oa::uuid)),
  'ok:1', 'K8: the server''s re-invite of an accepted portal user goes through');
select is(
  pg_temp.times(:c2, :acct) || ' / ' || (select email from public.customer_users where customer_id = :c2 and user_id = :acct),
  '2026-01-02 00:00:00+00|2026-01-01 00:00:00+00 / wr-buyer-new@test.local',
  'K8b: ... it changed the address and left both times of the accepted row');
select is(
  pg_temp.do_as('service_role', null,
    $$update public.customer_users set accepted_at = '2026-02-01T00:00:00Z'
       where customer_id = 'a8400000-0000-4000-8000-0000000000cb' and user_id = 'a8400000-0000-4000-8000-000000000021' and accepted_at is null$$),
  'ok:1', 'K9: the portal''s acceptance stamp (service role) still writes');
select is(pg_temp.times(:cb, :acct), '2026-02-01 00:00:00+00|2026-01-03 00:00:00+00',
  'K9b: ... and the row holds the time it named');
delete from public.customers where id = :c1;
select is(
  (select count(*)::text from public.customer_users where customer_id = :c1),
  '0', 'K10: deleting a customer still removes its portal user rows (the cascade runs as the table owner)');
delete from auth.users where id = :acct;
select is(
  (select count(*)::text from public.customer_users where user_id = :acct),
  '0', 'K11: deleting an account still removes its portal user rows');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(pg_temp.try_block('$pre568$', pg_temp.pre_state()), 'ok',
  'P0: the preflight passes on the state before the file (both privileges held again)');
select alike(pg_temp.try_block('$pre568$', null), '55000:s84_preflight:%already applied%',
  'P1: and refuses a second run (the privileges are already gone)');
select alike(
  pg_temp.try_block('$pre568$', pg_temp.pre_state() || '; alter table public.customer_users disable row level security'),
  '55000:s84_preflight:%customer_users.table drifted%', 'P2: it names a table without row security');
select alike(
  pg_temp.try_block('$pre568$', pg_temp.pre_state() || '; drop trigger trg_customer_users_server_stamps on public.customer_users'),
  '55000:s84_preflight:%customer_users.triggers drifted%', 'P3: it names a missing stamp trigger');
select alike(
  pg_temp.try_block('$pre568$', pg_temp.pre_state()
    || $q$; create function pg_temp.noop568() returns trigger language plpgsql as 'begin return new; end'$q$
    || '; create trigger zz_extra_568 before insert on public.customer_users for each row execute function pg_temp.noop568()'),
  '55000:s84_preflight:%customer_users.triggers drifted%', 'P4: it names a second trigger');
select alike(
  pg_temp.try_block('$pre568$', pg_temp.pre_state() || '; drop policy customer_users_write on public.customer_users'),
  '55000:s84_preflight:%customer_users.rules drifted%', 'P5: it names a missing rule');
select alike(
  pg_temp.try_block('$pre568$', pg_temp.pre_state() || '; revoke delete on table public.customer_users from authenticated'),
  '55000:s84_preflight:%privileges the app relies on are missing%',
  'P6: it names a lost DELETE for authenticated (the lock-out guard)');
select alike(
  pg_temp.try_block('$pre568$', pg_temp.pre_state() || '; revoke insert on table public.customer_users from service_role'),
  '55000:s84_preflight:%privileges the app relies on are missing%',
  'P7: it names a lost INSERT for service_role (the lock-out guard)');
select alike(
  pg_temp.try_block('$pre568$', pg_temp.pre_state() || '; revoke update on table public.customer_users from anon'),
  '55000:s84_preflight:%already applied%',
  'P8: it names a table already narrowed by hand');

-- ═══ PART A: the post-check, replayed ══════════════════════════════════════
select is(pg_temp.try_block('$post568$', null), 'ok', 'A1: the post-check passes on the state after the file');
select alike(pg_temp.try_block('$post568$', 'grant insert on table public.customer_users to anon'),
  '55000:s84_postcheck:% anon still holds insert or update%', 'A2: it names INSERT held by anon');
select alike(pg_temp.try_block('$post568$', 'grant update on table public.customer_users to authenticated'),
  '55000:s84_postcheck:% authenticated still holds insert or update%', 'A3: it names UPDATE held by authenticated');
select alike(pg_temp.try_block('$post568$', 'grant update (email) on table public.customer_users to authenticated'),
  '55000:s84_postcheck:% authenticated still holds insert or update%', 'A4: it names a column-level UPDATE');
select alike(pg_temp.try_block('$post568$', 'grant insert on table public.customer_users to public'),
  '55000:s84_postcheck:%PUBLIC still holds insert or update%', 'A5: it names INSERT held by PUBLIC');
select alike(pg_temp.try_block('$post568$', 'revoke delete on table public.customer_users from authenticated'),
  '55000:s84_postcheck:% authenticated lost select or delete%', 'A6: it names a lost DELETE for authenticated');
select alike(pg_temp.try_block('$post568$', 'revoke select on table public.customer_users from anon'),
  '55000:s84_postcheck:% anon lost select or delete%', 'A7: it names a lost SELECT for anon');
select alike(pg_temp.try_block('$post568$', 'revoke update on table public.customer_users from service_role'),
  '55000:s84_postcheck:%service_role lost a privilege%', 'A8: it names a lost privilege of service_role');

-- ═══ PART L: locks ═════════════════════════════════════════════════════════
select is(pg_temp.locks_after(pg_temp.pre_state() || ';' || pg_temp.mig('revoke insert, update on table public.customer_users')), 'none',
  'L1: the statement takes no table lock in public, auth, storage or realtime');

-- ═══ PART Z ════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.customers where id in (:c2, :cb)) || '/' || (select count(*)::text from public.organizations where id in (:orga, :orgb)),
  '2/2', 'Z1: every undone attempt changed nothing: the fixtures that were not deleted on purpose are all there');

select * from finish();
rollback;
