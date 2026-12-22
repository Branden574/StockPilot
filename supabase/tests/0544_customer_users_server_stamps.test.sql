-- supabase/tests/0544_customer_users_server_stamps.test.sql
-- Proves migration 0544: a portal user's invitation and acceptance times, and
-- the customer and the account a customer_users row joins, are recorded by
-- the server.
--
-- Personas (made-up): oA owner, aA admin, mA manager, sP staff holding the
-- customers:manage override, sA staff, vA viewer of organization A; mB
-- manager of organization B; acct, acct2, acct3 portal accounts. Customers
-- c1..c4 belong to organization A, cB to organization B.
--
-- PART I  (I1-I7)     Insert by a manager: accepted_at is null and invited_at
--                     is now(), whatever the statement names; the app's
--                     invite insert is unchanged.
-- PART U  (U1-U12)    Update by a manager: a change of accepted_at (set, move,
--                     clear), invited_at, user_id or customer_id is refused
--                     (42501, customer_users_server_managed) and the row
--                     keeps its values; upserts and multi-row writes.
-- PART K  (K1-K12)    Kept working for every role that may write the table
--                     (owner, admin, manager, staff with customers:manage):
--                     the app's invite and re-invite, an email change, a
--                     removal; the rows the table's rules refuse stay
--                     refused by those rules (staff, viewer, another
--                     organization's manager, the portal account itself,
--                     anon); the foreign key actions of an account deletion.
-- PART S  (S1-S6)     The service role (the portal's own acceptance stamp)
--                     and the owner connection write what they name.
-- PART P  (P0-P9)     The migration's preflight, replayed from the statements
--                     the CLI recorded: refuses a second run, passes on the
--                     state before the file, names each planted drift.
-- PART A  (A1-A5)     The lock prelude and the post-check, replayed the same
--                     way; the posture of the function and the trigger.
-- PART Z  (Z1)        Every undone attempt changed nothing.
--
-- Fixtures are written as the test superuser (the rule keys on current_user).
-- Every attempt as an API role runs through pg_temp.att, which switches role
-- and claims inside a subtransaction that is always undone, so pgTAP's own
-- statements never run as an API role.
-- Namespace a6400000. Run via `supabase test db` after `supabase db reset`.

begin;
set local timezone to 'UTC';
select plan(54);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.customer_users'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orga  '\'a6400000-0000-4000-8000-00000000000a\''
\set orgb  '\'a6400000-0000-4000-8000-00000000000b\''
\set oa    '\'a6400000-0000-4000-8000-0000000000a1\''
\set aa    '\'a6400000-0000-4000-8000-0000000000a2\''
\set ma    '\'a6400000-0000-4000-8000-0000000000a3\''
\set sp    '\'a6400000-0000-4000-8000-0000000000a4\''
\set sa    '\'a6400000-0000-4000-8000-0000000000a5\''
\set va    '\'a6400000-0000-4000-8000-0000000000a6\''
\set mb    '\'a6400000-0000-4000-8000-0000000000b1\''
\set acct  '\'a6400000-0000-4000-8000-000000000021\''
\set acct2 '\'a6400000-0000-4000-8000-000000000022\''
\set acct3 '\'a6400000-0000-4000-8000-000000000023\''
\set c1    '\'a6400000-0000-4000-8000-0000000000c1\''
\set c2    '\'a6400000-0000-4000-8000-0000000000c2\''
\set c3    '\'a6400000-0000-4000-8000-0000000000c3\''
\set c4    '\'a6400000-0000-4000-8000-0000000000c4\''
\set cb    '\'a6400000-0000-4000-8000-0000000000cb\''

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<rows>'
-- or 'ERR:<sqlstate>:<message>:<hint>'.
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XX544', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX544' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '') || ':' || coalesce(v_hint, '');
end $$;

-- The same, but the statement is KEPT (not undone): for the writes whose
-- result the next lines read. Returns 'ok:<rows>' or the 'ERR:' form.
create function pg_temp.do_as(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_rows bigint;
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
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
    perform set_config('role', 'none', true);
    return 'ERR:' || v_state || ':' || coalesce(v_msg, '') || ':' || coalesce(v_hint, '');
  end;
end $$;

-- The refusal the rule gives.
create function pg_temp.refused() returns text language sql as $$
  select 'ERR:42501:A portal user''s invitation and acceptance are recorded by StockPilot.:customer_users_server_managed'
$$;

-- The app's invite, as the Data API upsert sends it.
create function pg_temp.invite_sql(p_customer uuid, p_user uuid, p_email text, p_by uuid) returns text language sql as $$
  select format($q$insert into public.customer_users (customer_id, user_id, email, invited_by)
         values (%L, %L, %L, %L)
         on conflict (customer_id, user_id) do update
           set customer_id = excluded.customer_id, user_id = excluded.user_id,
               email = excluded.email, invited_by = excluded.invited_by$q$, p_customer, p_user, p_email, p_by)
$$;

-- A row's (accepted_at, invited_at) as text.
create function pg_temp.times(p_customer uuid, p_user uuid) returns text language sql as $$
  select coalesce((select coalesce(accepted_at::text, 'null') || '|' || invited_at::text
                     from public.customer_users where customer_id = p_customer and user_id = p_user), 'none')
$$;

-- The statements the CLI recorded for a migration version that contain p_tag.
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
-- The migration's version, read from its recorded name.
create function pg_temp.ver() returns text language sql stable as $$
  select version from supabase_migrations.schema_migrations where name = 'customer_users_server_stamps'
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>' (each "<subject> <verb>" the message reports, sorted).
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(pg_temp.ver(), p_tag);
    raise exception using errcode = 'XX544', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX544' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|exists)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds in public, auth, storage and realtime
-- after p_sql, ALWAYS undone.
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
       and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XX544', message = 'undo';
  exception when sqlstate 'XX544' then
    null;
  end;
  return v;
end $$;

-- The state before the migration: trigger and function gone.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop trigger trg_customer_users_server_stamps on public.customer_users;
drop function public.tg_customer_users_server_stamps()
  $p$
$f$;

-- Re-pinned by 0568: the privileges 0568 revokes are held again inside this test's own transaction (rolled back), so the stamp trigger is still proved for a member's write.
grant insert, update on table public.customer_users to anon, authenticated;

-- ── Fixtures (as the test superuser) ────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:oa,    'stamps-owner@test.local',   '{}'::jsonb),
  (:aa,    'stamps-admin@test.local',   '{}'::jsonb),
  (:ma,    'stamps-mgr@test.local',     '{}'::jsonb),
  (:sp,    'stamps-staffp@test.local',  '{}'::jsonb),
  (:sa,    'stamps-staff@test.local',   '{}'::jsonb),
  (:va,    'stamps-viewer@test.local',  '{}'::jsonb),
  (:mb,    'stamps-mgr-b@test.local',   '{}'::jsonb),
  (:acct,  'stamps-buyer@test.local',   '{}'::jsonb),
  (:acct2, 'stamps-buyer2@test.local',  '{}'::jsonb),
  (:acct3, 'stamps-buyer3@test.local',  '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  (:orga, 'Stamps Org A', 'stamps-a-test'),
  (:orgb, 'Stamps Org B', 'stamps-b-test');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orga, :oa, 'owner',   now()),
  (:orga, :aa, 'admin',   now()),
  (:orga, :ma, 'manager', now()),
  (:orga, :sp, 'staff',   now()),
  (:orga, :sa, 'staff',   now()),
  (:orga, :va, 'viewer',  now()),
  (:orgb, :mb, 'manager', now());
insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
  values (:orga, :sp, 'customers:manage', true);
insert into public.customers (id, organization_id, name) values
  (:c1, :orga, 'Harbor Elementary'),
  (:c2, :orga, 'Ridge Middle'),
  (:c3, :orga, 'Lakeside High'),
  (:c4, :orga, 'Valley Primary'),
  (:cb, :orgb, 'Meadow Academy');
-- An account accepted long ago in organization A (customer c2) and in
-- organization B (customer cb), written as the platform would (postgres).
insert into public.customer_users (customer_id, user_id, email, invited_at, accepted_at) values
  (:c2, :acct, 'stamps-buyer@test.local', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z'),
  (:cb, :acct, 'stamps-buyer@test.local', '2026-01-03T00:00:00Z', '2026-01-04T00:00:00Z');

-- ═══ PART I: insert by a manager ═══════════════════════════════════════════
select is(
  pg_temp.do_as('authenticated', :ma::uuid,
    $$insert into public.customer_users (customer_id, user_id, email, invited_by, invited_at, accepted_at)
        values ('a6400000-0000-4000-8000-0000000000c1', 'a6400000-0000-4000-8000-000000000021',
                'stamps-buyer@test.local', 'a6400000-0000-4000-8000-0000000000a3',
                '2099-01-01T00:00:00Z', '2020-01-01T00:00:00Z')$$),
  'ok:1', 'I0: a manager''s insert that names both times goes through');
select is(pg_temp.times(:c1, :acct), 'null|' || now()::text,
  'I1: ... the row is not accepted and is invited now, not at the times the statement named');
select is(
  pg_temp.do_as('authenticated', :ma::uuid,
    $$insert into public.customer_users (customer_id, user_id, email, accepted_at)
        values ('a6400000-0000-4000-8000-0000000000c2', 'a6400000-0000-4000-8000-000000000022',
                'stamps-buyer2@test.local', now())$$)
  || ' / ' || pg_temp.do_as('authenticated', :ma::uuid,
    $$insert into public.customer_users (customer_id, user_id, email, invited_at)
        values ('a6400000-0000-4000-8000-0000000000c1', 'a6400000-0000-4000-8000-000000000023',
                'stamps-buyer3@test.local', '2000-01-01T00:00:00Z')$$),
  'ok:1 / ok:1', 'I2: inserts naming only accepted_at, or only invited_at, go through');
select is(pg_temp.times(:c2, :acct2) || ' / ' || pg_temp.times(:c1, :acct3),
  'null|' || now()::text || ' / null|' || now()::text,
  'I3: ... and both rows are not accepted and are invited now');
select is(
  pg_temp.do_as('authenticated', :ma::uuid,
    pg_temp.invite_sql(:c1::uuid, :acct2::uuid, 'stamps-buyer2@test.local', :ma::uuid)),
  'ok:1', 'I4: the app''s invite inserts a new portal user');
select is(
  (select accepted_at is null and invited_at = now() and invited_by = :ma
     from public.customer_users where customer_id = :c1 and user_id = :acct2),
  true, 'I5: ... invited now, by the manager, not accepted');
select is(
  pg_temp.do_as('authenticated', :ma::uuid,
    $$insert into public.customer_users (customer_id, user_id, email, invited_at, accepted_at) values
        ('a6400000-0000-4000-8000-0000000000c4', 'a6400000-0000-4000-8000-000000000021', 'stamps-buyer@test.local', '2020-01-01T00:00:00Z', '2020-01-02T00:00:00Z'),
        ('a6400000-0000-4000-8000-0000000000c4', 'a6400000-0000-4000-8000-000000000022', 'stamps-buyer2@test.local', '2020-01-01T00:00:00Z', '2020-01-02T00:00:00Z'),
        ('a6400000-0000-4000-8000-0000000000c4', 'a6400000-0000-4000-8000-000000000023', 'stamps-buyer3@test.local', '2020-01-01T00:00:00Z', '2020-01-02T00:00:00Z')$$),
  'ok:3', 'I6: a multi-row insert naming both times goes through');
select is(
  (select count(*)::text from public.customer_users
    where customer_id = :c4 and accepted_at is null and invited_at = now()),
  '3', 'I7: ... and every row is invited now and not accepted');

-- ═══ PART U: update by a manager ═══════════════════════════════════════════
select is(
  pg_temp.att('authenticated', :ma::uuid, $$update public.customer_users set accepted_at = now()
     where customer_id = 'a6400000-0000-4000-8000-0000000000c1' and user_id = 'a6400000-0000-4000-8000-000000000021'$$),
  pg_temp.refused(), 'U1: a manager cannot mark a portal user accepted');
select is(
  pg_temp.att('authenticated', :ma::uuid, $$update public.customer_users set accepted_at = '2020-01-01T00:00:00Z'
     where customer_id = 'a6400000-0000-4000-8000-0000000000c2' and user_id = 'a6400000-0000-4000-8000-000000000021'$$)
  || ' / ' || pg_temp.att('authenticated', :ma::uuid, $$update public.customer_users set accepted_at = null
     where customer_id = 'a6400000-0000-4000-8000-0000000000c2' and user_id = 'a6400000-0000-4000-8000-000000000021'$$),
  pg_temp.refused() || ' / ' || pg_temp.refused(),
  'U2: a manager can neither move an accepted row''s acceptance earlier nor clear it');
select is(
  pg_temp.att('authenticated', :ma::uuid, $$update public.customer_users set invited_at = '2099-01-01T00:00:00Z'
     where customer_id = 'a6400000-0000-4000-8000-0000000000c1' and user_id = 'a6400000-0000-4000-8000-000000000021'$$),
  pg_temp.refused(), 'U3: a manager cannot choose an invitation time');
select is(
  pg_temp.att('authenticated', :ma::uuid, $$update public.customer_users set user_id = 'a6400000-0000-4000-8000-000000000023'
     where customer_id = 'a6400000-0000-4000-8000-0000000000c2' and user_id = 'a6400000-0000-4000-8000-000000000021'$$),
  pg_temp.refused(), 'U4: a manager cannot move a row to another account');
select is(
  pg_temp.att('authenticated', :ma::uuid, $$update public.customer_users set customer_id = 'a6400000-0000-4000-8000-0000000000c3'
     where customer_id = 'a6400000-0000-4000-8000-0000000000c2' and user_id = 'a6400000-0000-4000-8000-000000000021'$$),
  pg_temp.refused(), 'U5: a manager cannot move a row to another customer');
select is(
  pg_temp.att('authenticated', :ma::uuid, $$update public.customer_users set email = 'stamps-new@test.local', accepted_at = now()
     where customer_id = 'a6400000-0000-4000-8000-0000000000c1' and user_id = 'a6400000-0000-4000-8000-000000000021'$$),
  pg_temp.refused(), 'U6: an update that also changes the email is refused whole when it names accepted_at');
select is(
  pg_temp.att('authenticated', :ma::uuid, $$update public.customer_users set accepted_at = now()$$),
  pg_temp.refused(), 'U7: an update without a filter that would stamp a row is refused too');
select is(
  pg_temp.att('authenticated', :ma::uuid, $$insert into public.customer_users (customer_id, user_id, email, accepted_at)
     values ('a6400000-0000-4000-8000-0000000000c2', 'a6400000-0000-4000-8000-000000000021', 'stamps-buyer@test.local', now())
     on conflict (customer_id, user_id) do update set accepted_at = excluded.accepted_at$$)
  || ' / ' || pg_temp.att('authenticated', :ma::uuid, $$insert into public.customer_users (customer_id, user_id, email, invited_at)
     values ('a6400000-0000-4000-8000-0000000000c2', 'a6400000-0000-4000-8000-000000000021', 'stamps-buyer@test.local', '2099-01-01T00:00:00Z')
     on conflict (customer_id, user_id) do update set invited_at = excluded.invited_at$$),
  pg_temp.refused() || ' / ' || pg_temp.refused(),
  'U8: an upsert whose update half names accepted_at or invited_at on an existing row is refused');
select is(
  pg_temp.do_as('authenticated', :ma::uuid, $$insert into public.customer_users (customer_id, user_id, email, accepted_at)
     values ('a6400000-0000-4000-8000-0000000000c1', 'a6400000-0000-4000-8000-000000000021', 'stamps-buyer@test.local', now())
     on conflict (customer_id, user_id) do update set accepted_at = excluded.accepted_at$$)
  || ' / ' || pg_temp.times(:c1, :acct),
  'ok:1 / null|' || now()::text,
  'U9: an upsert naming accepted_at on a row that is not accepted goes through and leaves it not accepted');
select is(
  pg_temp.times(:c2, :acct) || ' / ' || pg_temp.times(:cb, :acct),
  '2026-01-02 00:00:00+00|2026-01-01 00:00:00+00 / 2026-01-04 00:00:00+00|2026-01-03 00:00:00+00',
  'U10: the refused statements left the accepted rows, in both organizations, as they were');
select is(
  pg_temp.att('authenticated', :ma::uuid, $$update public.customer_users
        set accepted_at = accepted_at, invited_at = invited_at, user_id = user_id, customer_id = customer_id
      where customer_id = 'a6400000-0000-4000-8000-0000000000c2' and user_id = 'a6400000-0000-4000-8000-000000000021'$$),
  'ok:1', 'U11: an update naming the four columns with the values they hold is not a change');
select is(
  pg_temp.att('authenticated', :mb::uuid, $$update public.customer_users set accepted_at = now()
     where customer_id = 'a6400000-0000-4000-8000-0000000000cb' and user_id = 'a6400000-0000-4000-8000-000000000021'$$),
  pg_temp.refused(),
  'U12: the same rule holds for a manager of the other organization on that organization''s own row');

-- ═══ PART K: kept working ══════════════════════════════════════════════════
-- Every role that may write the table: the app's invite (insert, then
-- re-invite of the same account), an email change and a removal.
create function pg_temp.k_flow(p_role_user uuid, p_customer uuid, p_acct uuid) returns text language plpgsql as $$
declare v text;
begin
  v := pg_temp.do_as('authenticated', p_role_user,
         pg_temp.invite_sql(p_customer, p_acct, 'stamps-kept@test.local', p_role_user));
  v := v || ' / ' || pg_temp.do_as('authenticated', p_role_user,
         pg_temp.invite_sql(p_customer, p_acct, 'stamps-kept2@test.local', p_role_user));
  v := v || ' / ' || pg_temp.do_as('authenticated', p_role_user,
         format($q$update public.customer_users set email = 'stamps-kept3@test.local' where customer_id = %L and user_id = %L$q$, p_customer, p_acct));
  v := v || ' / ' || (select email from public.customer_users where customer_id = p_customer and user_id = p_acct);
  v := v || ' / ' || pg_temp.do_as('authenticated', p_role_user,
         format($q$delete from public.customer_users where customer_id = %L and user_id = %L$q$, p_customer, p_acct));
  return v || ' / ' || (select count(*)::text from public.customer_users where customer_id = p_customer and user_id = p_acct);
end $$;
select is(pg_temp.k_flow(:oa::uuid, :c3::uuid, :acct3::uuid),
  'ok:1 / ok:1 / ok:1 / stamps-kept3@test.local / ok:1 / 0',
  'K1: an owner invites, re-invites, changes an email and removes a portal user');
select is(pg_temp.k_flow(:aa::uuid, :c3::uuid, :acct3::uuid),
  'ok:1 / ok:1 / ok:1 / stamps-kept3@test.local / ok:1 / 0',
  'K2: an admin invites, re-invites, changes an email and removes a portal user');
select is(pg_temp.k_flow(:ma::uuid, :c3::uuid, :acct3::uuid),
  'ok:1 / ok:1 / ok:1 / stamps-kept3@test.local / ok:1 / 0',
  'K3: a manager invites, re-invites, changes an email and removes a portal user');
select is(pg_temp.k_flow(:sp::uuid, :c3::uuid, :acct3::uuid),
  'ok:1 / ok:1 / ok:1 / stamps-kept3@test.local / ok:1 / 0',
  'K4: a staff member holding customers:manage invites, re-invites, changes an email and removes a portal user');

-- A re-invite of an accepted account keeps both times and takes the new inviter.
select is(
  pg_temp.do_as('authenticated', :ma::uuid,
    pg_temp.invite_sql(:c2::uuid, :acct::uuid, 'stamps-buyer@test.local', :ma::uuid))
  || ' / ' || pg_temp.times(:c2, :acct),
  'ok:1 / 2026-01-02 00:00:00+00|2026-01-01 00:00:00+00',
  'K5: the app''s re-invite of an accepted portal user keeps both times');
select is(
  (select (invited_by = :ma)::text from public.customer_users where customer_id = :c2 and user_id = :acct),
  'true', 'K5b: ... and records the new inviter');

-- What the table's own rules refuse stays refused by them.
select is(
  pg_temp.att('authenticated', :sa::uuid, pg_temp.invite_sql(:c3::uuid, :acct3::uuid, 'stamps-x@test.local', :sa::uuid))
  || ' / ' || pg_temp.att('authenticated', :va::uuid, pg_temp.invite_sql(:c3::uuid, :acct3::uuid, 'stamps-x@test.local', :va::uuid))
  || ' / ' || pg_temp.att('authenticated', :mb::uuid, pg_temp.invite_sql(:c3::uuid, :acct3::uuid, 'stamps-x@test.local', :mb::uuid)),
  'ERR:42501:new row violates row-level security policy for table "customer_users":'
  || ' / ERR:42501:new row violates row-level security policy for table "customer_users":'
  || ' / ERR:42501:new row violates row-level security policy for table "customer_users":',
  'K6: staff without the permission, a viewer and another organization''s manager cannot add a portal user (the table''s rule)');
select is(
  pg_temp.att('authenticated', :mb::uuid, $$update public.customer_users set email = 'stamps-elsewhere@test.local'
     where customer_id = 'a6400000-0000-4000-8000-0000000000c2'$$)
  || ' / ' || pg_temp.att('authenticated', :mb::uuid, $$delete from public.customer_users
     where customer_id = 'a6400000-0000-4000-8000-0000000000c2'$$)
  || ' / ' || pg_temp.att('authenticated', :sa::uuid, $$update public.customer_users set email = 'stamps-elsewhere@test.local'
     where customer_id = 'a6400000-0000-4000-8000-0000000000c2'$$)
  || ' / ' || pg_temp.att('authenticated', :acct::uuid, $$update public.customer_users set email = 'stamps-elsewhere@test.local'
     where customer_id = 'a6400000-0000-4000-8000-0000000000c2'$$)
  || ' / ' || pg_temp.att('authenticated', :acct::uuid, $$delete from public.customer_users
     where customer_id = 'a6400000-0000-4000-8000-0000000000c2'$$),
  'ok:0 / ok:0 / ok:0 / ok:0 / ok:0',
  'K7: another organization''s manager, staff without the permission and the portal account itself change and remove no row (the table''s rule)');
select is(
  pg_temp.att('anon', null, pg_temp.invite_sql(:c3::uuid, :acct3::uuid, 'stamps-x@test.local', null))
  || ' / ' || pg_temp.att('anon', null, $$update public.customer_users set accepted_at = now()$$),
  'ERR:42501:new row violates row-level security policy for table "customer_users": / ok:0',
  'K8: anon is refused by the table''s rule on insert and reaches no row on update');

-- Account deletion: the foreign key actions are not API-role writes.
insert into public.customer_users (customer_id, user_id, email, invited_by)
  values (:c3, :acct3, 'stamps-fk@test.local', :sa);
delete from auth.users where id = :sa;
select is(
  (select (invited_by is null)::text from public.customer_users where customer_id = :c3 and user_id = :acct3),
  'true', 'K9: deleting the inviter''s account still clears invited_by on the rows they invited');
delete from auth.users where id = :acct3;
select is(
  (select count(*)::text from public.customer_users where user_id = :acct3),
  '0', 'K10: deleting a portal account still removes its rows');
select is(
  (select count(*)::text from public.customer_users where user_id = :acct),
  '4', 'K11: ... and no other account''s rows (its three portal rows and the multi-row insert''s)');
delete from public.customers where id = :c4;
select is(
  (select count(*)::text from public.customer_users where customer_id = :c4),
  '0', 'K12: deleting a customer still removes its portal users');

-- ═══ PART S: the service role and the owner connection ═════════════════════
select is(
  pg_temp.do_as('service_role', null,
    $$update public.customer_users set accepted_at = '2026-05-05T00:00:00Z'
       where customer_id = 'a6400000-0000-4000-8000-0000000000c1' and user_id = 'a6400000-0000-4000-8000-000000000021'
         and accepted_at is null$$)
  || ' / ' || pg_temp.times(:c1, :acct),
  'ok:1 / 2026-05-05 00:00:00+00|' || now()::text,
  'S1: the service role stamps an acceptance (the portal''s own accept path, filtered on accepted_at is null)');
select is(
  pg_temp.do_as('service_role', null,
    $$update public.customer_users set accepted_at = '2026-05-06T00:00:00Z'
       where customer_id = 'a6400000-0000-4000-8000-0000000000c1' and user_id = 'a6400000-0000-4000-8000-000000000021'
         and accepted_at is null$$),
  'ok:0', 'S2: ... and a second stamp of the same row changes nothing');
select is(
  pg_temp.do_as('service_role', null,
    $$insert into public.customer_users (customer_id, user_id, email, invited_at, accepted_at)
        values ('a6400000-0000-4000-8000-0000000000c3', 'a6400000-0000-4000-8000-000000000022',
                'stamps-buyer2@test.local', '2026-03-01T00:00:00Z', '2026-03-02T00:00:00Z')$$)
  || ' / ' || pg_temp.times(:c3, :acct2),
  'ok:1 / 2026-03-02 00:00:00+00|2026-03-01 00:00:00+00',
  'S3: the service role inserts a row with both times');
select is(
  pg_temp.do_as('service_role', null,
    $$update public.customer_users set invited_at = '2026-02-01T00:00:00Z', customer_id = 'a6400000-0000-4000-8000-0000000000cb'
       where customer_id = 'a6400000-0000-4000-8000-0000000000c3' and user_id = 'a6400000-0000-4000-8000-000000000022'$$)
  || ' / ' || pg_temp.times(:cb, :acct2),
  'ok:1 / 2026-03-02 00:00:00+00|2026-02-01 00:00:00+00',
  'S4: the service role changes an invitation time and the customer a row joins');
select is(pg_temp.times(:c3, :acct2), 'none', 'S5: ... and the row moved with it');
update public.customer_users set accepted_at = '2026-06-06T00:00:00Z', invited_at = '2026-06-05T00:00:00Z'
 where customer_id = :c1 and user_id = :acct2;
select is(pg_temp.times(:c1, :acct2),
  '2026-06-06 00:00:00+00|2026-06-05 00:00:00+00',
  'S6: the owner connection (postgres) writes the times it names');

-- ═══ PART P: the migration's preflight, replayed ═══════════════════════════
select is(
  pg_temp.mig_count(pg_temp.ver(), '$pre544$')::text || '/' || pg_temp.mig_count(pg_temp.ver(), '$lock544$')::text
    || '/' || pg_temp.mig_count(pg_temp.ver(), '$post544$')::text,
  '1/1/1',
  'P0: the CLI recorded the preflight, the lock prelude and the post-check exactly once each (this file runs that text)');
select is(
  pg_temp.try_block('$pre544$', null),
  '55000:s64_preflight:customer_users.triggers exists, public.tg_customer_users_server_stamps exists',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the trigger and the function exist');
select is(
  pg_temp.try_block('$pre544$', pg_temp.pre_state()),
  'ok',
  'P2: on the state before the migration (trigger and function gone) the preflight passes');
select is(
  pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;
create function public.zz_probe_fn() returns trigger language plpgsql as $f$ begin return old; end $f$;
create trigger zz_probe before delete on public.customer_users for each row execute function public.zz_probe_fn()$x$)
  || ' / ' || pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;
create function public.zz_probe_fn() returns trigger language plpgsql as $f$ begin return new; end $f$;
create trigger zz_probe after insert on public.customer_users for each row execute function public.zz_probe_fn()$x$)
  || ' / ' || pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;
create function public.tg_customer_users_server_stamps(integer) returns integer language sql as $f$ select 1 $f$$x$),
  '55000:s64_preflight:customer_users.triggers exists / 55000:s64_preflight:customer_users.triggers exists / '
  '55000:s64_preflight:public.tg_customer_users_server_stamps exists',
  'P3: a trigger of any name on the table, or a function of the file''s name with other arguments, stops the preflight');
select is(
  pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;alter table public.customer_users add column zz_probe text$x$)
  || ' / ' || pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;alter table public.customer_users alter column email drop not null$x$)
  || ' / ' || pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;alter table public.customer_users alter column invited_at drop default$x$)
  || ' / ' || pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;alter table public.customer_users alter column email type varchar(300)$x$),
  '55000:s64_preflight:customer_users.columns drifted / 55000:s64_preflight:customer_users.columns drifted / '
  '55000:s64_preflight:customer_users.columns drifted / 55000:s64_preflight:customer_users.columns drifted',
  'P4: an added column, a nullability change, a lost default or a retyped column stops the preflight');
select is(
  pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;drop policy customer_users_select on public.customer_users$x$)
  || ' / ' || pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;alter policy customer_users_write on public.customer_users using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;alter policy customer_users_select on public.customer_users to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;create policy zz_probe on public.customer_users for delete using (false)$x$),
  '55000:s64_preflight:customer_users.rules drifted / 55000:s64_preflight:customer_users.rules drifted / '
  '55000:s64_preflight:customer_users.rules drifted / 55000:s64_preflight:customer_users.rules drifted',
  'P5: a dropped, loosened, re-targeted or added rule stops the preflight');
select is(
  pg_temp.try_block('$pre544$', pg_temp.pre_state() || $x$;alter table public.customer_users disable row level security$x$),
  '55000:s64_preflight:customer_users.table drifted',
  'P6: a table with row security off stops the preflight');
select is(
  (select count(*)::text from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'zz\_probe%')
  || '/' || (select count(*)::text from pg_trigger where tgrelid = 'public.customer_users'::regclass and tgname = 'zz_probe'),
  '0/0', 'P7: every planted probe was undone');

-- ═══ PART A: lock prelude, post-check, posture ═════════════════════════════
select is(
  pg_temp.locks_after(null) || ' / ' || pg_temp.locks_after(pg_temp.mig(pg_temp.ver(), '$lock544$')),
  'none / public.customer_users=ShareRowExclusiveLock',
  'A1: the lock prelude takes SHARE ROW EXCLUSIVE on customer_users and no other table lock (nothing in auth, storage or realtime)');
select is(
  pg_temp.locks_after(
    pg_temp.mig(pg_temp.ver(), '$lock544$') || E';\n' ||
    $$create or replace trigger trg_customer_users_server_stamps before insert or update on public.customer_users
      for each row execute function public.tg_customer_users_server_stamps()$$),
  'public.customer_users=ShareRowExclusiveLock',
  'A2: after the prelude, CREATE OR REPLACE TRIGGER takes no further table lock');
select is(
  pg_temp.try_block('$post544$', null),
  'ok', 'A3: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post544$', $$grant execute on function public.tg_customer_users_server_stamps() to authenticated$$)
  || ' / ' || pg_temp.try_block('$post544$', $$grant execute on function public.tg_customer_users_server_stamps() to public$$)
  || ' / ' || pg_temp.try_block('$post544$', $$alter function public.tg_customer_users_server_stamps() security definer$$)
  || ' / ' || pg_temp.try_block('$post544$', $$alter function public.tg_customer_users_server_stamps() set search_path = public$$)
  || ' / ' || pg_temp.try_block('$post544$', $$alter table public.customer_users disable trigger trg_customer_users_server_stamps$$)
  || ' / ' || pg_temp.try_block('$post544$', $$alter trigger trg_customer_users_server_stamps on public.customer_users rename to zz_probe$$)
  || ' / ' || pg_temp.try_block('$post544$', $$create trigger zz_probe before delete on public.customer_users for each row execute function public.tg_customer_users_server_stamps()$$)
  || ' / ' || pg_temp.try_block('$post544$', $$create or replace trigger trg_customer_users_server_stamps before insert or update on public.customer_users for each row when (false) execute function public.tg_customer_users_server_stamps()$$)
  || ' / ' || pg_temp.try_block('$post544$', $$drop policy customer_users_select on public.customer_users$$),
  '55000:s64_postcheck:public.tg_customer_users_server_stamps() drifted / 55000:s64_postcheck:public.tg_customer_users_server_stamps() drifted / '
  '55000:s64_postcheck:public.tg_customer_users_server_stamps() drifted / 55000:s64_postcheck:public.tg_customer_users_server_stamps() drifted / '
  '55000:s64_postcheck:triggers drifted / 55000:s64_postcheck:triggers drifted / 55000:s64_postcheck:triggers drifted / '
  '55000:s64_postcheck:triggers drifted / 55000:s64_postcheck:customer_users.rules drifted',
  'A4: the post-check stops the file when a grant, the security mode, the search_path, the trigger (disabled, renamed, added, narrowed by a WHEN) or a rule is not as intended');
select is(
  (select t.tgenabled::text || ':' || t.tgtype::text || ':' || (t.tgqual is null)::text
     from pg_trigger t where t.tgrelid = 'public.customer_users'::regclass and t.tgname = 'trg_customer_users_server_stamps'),
  'O:23:true', 'A5: one enabled BEFORE INSERT OR UPDATE row trigger with no WHEN condition');
select is(
  (select not p.prosecdef and p.proconfig = array['search_path=public, pg_temp'] and pg_get_userbyid(p.proowner) = 'postgres'
     from pg_proc p where p.oid = 'public.tg_customer_users_server_stamps()'::regprocedure)
  and not has_function_privilege('anon', 'public.tg_customer_users_server_stamps()', 'execute')
  and not has_function_privilege('authenticated', 'public.tg_customer_users_server_stamps()', 'execute')
  and not has_function_privilege('service_role', 'public.tg_customer_users_server_stamps()', 'execute'),
  true, 'A6: the function is SECURITY INVOKER, owned by postgres, and no API role may call it');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.customer_users where email like 'stamps-x@%' or email like 'stamps-elsewhere@%'),
  '0', 'Z1: the undone attempts left no row behind');

select * from finish();
rollback;
