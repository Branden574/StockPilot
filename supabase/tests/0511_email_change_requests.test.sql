-- supabase/tests/0511_email_change_requests.test.sql
-- pgTAP proof for migration 0511: public.email_change_requests, the app's own
-- record of each sign-in email change it starts (docket S121).
--
-- WHAT IS WORTH PINNING
--   1. The shape: one row per account (user_id is the key), the address the
--      change goes to, when it was asked for and from where (web or mobile).
--   2. No API role but the service role reaches it: row security on, no
--      policy, anon and authenticated hold no privilege at all, PUBLIC holds
--      nothing, and the service role holds exactly select, insert, update and
--      delete. A signed-in member can neither read nor write a row, their own
--      included (a member who could write their own row could mark a change
--      as started in the app).
--   3. Only the two sources and a non-empty address of a sane length are
--      stored.
--   4. The row goes with the account (ON DELETE CASCADE from auth.users).
--   5. The server's upsert (insert ... on conflict (user_id) do update) works
--      for the service role.
--
-- Namespace b0511000. Made-up addresses only. Wrapped in begin/rollback.

begin;

select plan(24);

\set userA '\'b0511000-0000-4000-8000-0000000000a1\''
\set userB '\'b0511000-0000-4000-8000-0000000000b1\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:userA, 'a-ecr@test.local', '{}'::jsonb),
  (:userB, 'b-ecr@test.local', '{}'::jsonb)
  on conflict (id) do nothing;

-- Seeded as the table owner (row security does not apply to it).
insert into public.email_change_requests (user_id, new_email, source)
  values (:userA, 'a-new@test.local', 'web');

-- ── 1. Structure ─────────────────────────────────────────────────────────────
select has_table('public', 'email_change_requests', '0511/1: the table exists');
select col_is_pk('public', 'email_change_requests', 'user_id', '0511/2: one row per account');
select columns_are('public', 'email_change_requests',
  array['user_id', 'new_email', 'requested_at', 'source'],
  '0511/3: exactly user_id, new_email, requested_at and source');
select col_not_null('public', 'email_change_requests', 'new_email', '0511/4: new_email is required');
select col_not_null('public', 'email_change_requests', 'requested_at', '0511/5: requested_at is required');
select col_has_default('public', 'email_change_requests', 'requested_at', '0511/6: requested_at defaults (to now)');
select is(
  (select confdeltype::text from pg_constraint
    where conrelid = 'public.email_change_requests'::regclass and contype = 'f'
      and confrelid = 'auth.users'::regclass),
  'c',
  '0511/7: user_id cascades from auth.users');

-- ── 2. Who reaches it ────────────────────────────────────────────────────────
select ok(
  (select c.relrowsecurity from pg_class c where c.oid = 'public.email_change_requests'::regclass),
  '0511/8: row security is on');
select is(
  (select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'email_change_requests'),
  0,
  '0511/9: no policy: no member rule of any kind');
select table_privs_are('public', 'email_change_requests', 'anon', array[]::text[],
  '0511/10: anon holds no privilege');
select table_privs_are('public', 'email_change_requests', 'authenticated', array[]::text[],
  '0511/11: authenticated holds no privilege');
select table_privs_are('public', 'email_change_requests', 'service_role',
  array['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  '0511/12: service_role holds select, insert, update and delete, and nothing else');
select is(
  (select count(*)::int from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'public.email_change_requests'::regclass and a.grantee = 0),
  0,
  '0511/13: PUBLIC holds nothing');

-- A signed-in member, their own row included.
set local role to 'authenticated';
select set_config('request.jwt.claims',
  '{"sub":"b0511000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);
select throws_ok(
  $$ select * from public.email_change_requests $$,
  '42501', null, '0511/14: a member cannot read the table, not even their own row');
select throws_ok(
  $$ insert into public.email_change_requests (user_id, new_email, source)
     values ('b0511000-0000-4000-8000-0000000000a1', 'a-other@test.local', 'web') $$,
  '42501', null, '0511/15: a member cannot write their own row');
select throws_ok(
  $$ delete from public.email_change_requests where user_id = 'b0511000-0000-4000-8000-0000000000a1' $$,
  '42501', null, '0511/16: a member cannot delete their own row');
reset role;
select set_config('request.jwt.claims', '', true);

set local role to 'anon';
select throws_ok(
  $$ select * from public.email_change_requests $$,
  '42501', null, '0511/17: a signed-out caller cannot read the table');
reset role;

-- ── 3. What is stored ────────────────────────────────────────────────────────
select throws_ok(
  $$ insert into public.email_change_requests (user_id, new_email, source)
     values ('b0511000-0000-4000-8000-0000000000b1', 'b-new@test.local', 'console') $$,
  '23514', null, '0511/18: a source other than web or mobile is refused');
select throws_ok(
  $$ insert into public.email_change_requests (user_id, new_email, source)
     values ('b0511000-0000-4000-8000-0000000000b1', '', 'web') $$,
  '23514', null, '0511/19: an empty address is refused');
select throws_ok(
  $$ insert into public.email_change_requests (user_id, new_email, source)
     values ('b0511000-0000-4000-8000-0000000000b1', repeat('x', 321) || '@test.local', 'web') $$,
  '23514', null, '0511/20: an address longer than 320 characters is refused');

-- ── 4 and 5. The service role's upsert; the cascade ─────────────────────────
set local role to 'service_role';
select lives_ok(
  $$ insert into public.email_change_requests (user_id, new_email, source)
     values ('b0511000-0000-4000-8000-0000000000a1', 'a-second@test.local', 'mobile')
     on conflict (user_id) do update
       set new_email = excluded.new_email, source = excluded.source, requested_at = excluded.requested_at $$,
  '0511/21: the service role upserts a row');
select is(
  (select new_email || '|' || source from public.email_change_requests
    where user_id = 'b0511000-0000-4000-8000-0000000000a1'),
  'a-second@test.local|mobile',
  '0511/22: the upsert replaced the one row of the account');
reset role;

delete from auth.users where id = :userA;
select is(
  (select count(*)::int from public.email_change_requests where user_id = :userA),
  0,
  '0511/23: deleting the account deletes its row');
select is(
  (select count(*)::int from public.email_change_requests where user_id = :userB),
  0,
  '0511/24: no row was written for an account by a refused insert');

select * from finish();
rollback;
