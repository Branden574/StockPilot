-- supabase/tests/0637_factor_confirm_permissions_table.test.sql
-- pgTAP proof for the migration that creates the table of short-lived,
-- one-use permissions the server writes for a factor. Every line states what
-- the database does with the migration applied. Made-up data only; namespace
-- 63700000; begin/rollback.
--
-- T.  The table: columns and types, primary key, lifetime constraint, nothing
--     else on it, comments.
-- R.  Row level security on, not forced, no policy; privileges: service_role
--     SELECT, INSERT and DELETE only; PUBLIC, anon and authenticated nothing; what each
--     role gets when it tries.
-- Q.  The migration's post-check replayed, and the whole file run a second
--     time.
-- M.  Mutation controls: each pinned fact cut inside an undone block is seen.

begin;

select plan(28);

-- ══ Helpers ═══════════════════════════════════════════════════════════════
-- Run p_sql as the test's own role, ALWAYS undone: 'ok' or the SQLSTATE.
create function pg_temp.state_of(p_sql text) returns text language plpgsql as $$
declare v_state text;
begin
  begin
    execute p_sql;
    raise exception using errcode = 'XXF63', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
  end;
  if v_state = 'XXF63' then return 'ok'; end if;
  return v_state;
end $$;
-- Run p_sql, then the probe, ALWAYS undone, as the test's own role: the probe's text, or the SQLSTATE.
create function pg_temp.res_of(p_sql text, p_probe text) returns text language plpgsql as $$
declare v_state text; v_probe text;
begin
  begin
    execute p_sql;
    execute 'reset role';
    execute p_probe into v_probe;
    raise exception using errcode = 'XXF63', message = coalesce(v_probe, 'null');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_probe = message_text;
  end;
  if v_state = 'XXF63' then return v_probe; end if;
  return v_state;
end $$;
-- The statements the CLI recorded for the migration, by its name.
create function pg_temp.mig(p_tag text default null) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'factor_confirm_permissions_table' and (p_tag is null or position(p_tag in st) > 0)
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'factor_confirm_permissions_table' and position(p_tag in st) > 0
$$;
-- A recorded block (the whole file when p_tag is null), optionally text-replaced,
-- run after p_prep, ALWAYS undone: 'ok', or '<sqlstate>:<hint>'.
create function pg_temp.try_block(p_tag text, p_prep text, p_from text default null, p_to text default null) returns text language plpgsql as $$
declare v_state text; v_hint text; v_sql text;
begin
  v_sql := pg_temp.mig(p_tag);
  if p_from is not null then v_sql := replace(v_sql, p_from, p_to); end if;
  begin
    if p_prep is not null then execute p_prep; end if;
    execute v_sql;
    raise exception using errcode = 'XXF63', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
  end;
  if v_state = 'XXF63' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-');
end $$;

\set fa '\'63700000-0000-0000-0000-0000000000f1\''
\set ua '\'63700000-0000-0000-0000-0000000000a1\''

-- ══ T. The table ══════════════════════════════════════════════════════════
select is(
  (select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull::text || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-'),
                     ', ' order by a.attnum)
     from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attrelid = 'public.factor_confirm_permissions'::regclass and a.attnum > 0 and not a.attisdropped),
  'factor_id uuid true -, user_id uuid true -, created_at timestamp with time zone true now(), expires_at timestamp with time zone true -',
  'T1: four columns: factor_id, user_id, created_at (default now()) and expires_at, each not null, with these types and no other');
select is(
  (select string_agg(k.conname || ':' || k.contype::text || ':' || pg_get_constraintdef(k.oid), ' | ' order by k.conname)
     from pg_constraint k where k.conrelid = 'public.factor_confirm_permissions'::regclass),
  'factor_confirm_permissions_lifetime:c:CHECK (((expires_at > created_at) AND (expires_at <= (created_at + ''00:05:00''::interval)))) | factor_confirm_permissions_pkey:p:PRIMARY KEY (factor_id)',
  'T2: the primary key is the factor, and the one other constraint is the lifetime (after it was made, at most 5 minutes): no foreign key, no other check');
select is(
  (select count(*)::int from pg_index i where i.indrelid = 'public.factor_confirm_permissions'::regclass)
  || '|' || (select count(*)::int from pg_trigger t where t.tgrelid = 'public.factor_confirm_permissions'::regclass and not t.tgisinternal)
  || '|' || (select count(*)::int from pg_rewrite w where w.ev_class = 'public.factor_confirm_permissions'::regclass)
  || '|' || (select pg_get_userbyid(c.relowner)::text || ':' || c.relkind::text from pg_class c where c.oid = 'public.factor_confirm_permissions'::regclass),
  '1|0|0|postgres:r',
  'T3: one index (the primary key), no trigger, no rule; an ordinary table owned by postgres');
select is(
  pg_temp.state_of($q$insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f1', '63700000-0000-0000-0000-0000000000a1', now() + interval '90 seconds')$q$),
  'ok',
  'T4: a permission that ends 90 seconds after it was made is stored');
select is(
  pg_temp.state_of($q$insert into public.factor_confirm_permissions (factor_id, user_id, created_at, expires_at) values ('63700000-0000-0000-0000-0000000000f1', '63700000-0000-0000-0000-0000000000a1', now(), now() + interval '5 minutes')$q$),
  'ok',
  'T5: a permission that ends exactly 5 minutes after it was made is stored');
select is(
  pg_temp.state_of($q$insert into public.factor_confirm_permissions (factor_id, user_id, created_at, expires_at) values ('63700000-0000-0000-0000-0000000000f1', '63700000-0000-0000-0000-0000000000a1', now(), now())$q$)
  || ' ' || pg_temp.state_of($q$insert into public.factor_confirm_permissions (factor_id, user_id, created_at, expires_at) values ('63700000-0000-0000-0000-0000000000f1', '63700000-0000-0000-0000-0000000000a1', now(), now() - interval '1 second')$q$)
  || ' ' || pg_temp.state_of($q$insert into public.factor_confirm_permissions (factor_id, user_id, created_at, expires_at) values ('63700000-0000-0000-0000-0000000000f1', '63700000-0000-0000-0000-0000000000a1', now(), now() + interval '5 minutes 1 second')$q$),
  '23514 23514 23514',
  'T6: a permission that ends when it was made, before it, or more than 5 minutes after it is refused (23514)');
select is(
  pg_temp.state_of($q$insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f1', '63700000-0000-0000-0000-0000000000a1', now() + interval '1 minute');
                      insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f1', '63700000-0000-0000-0000-0000000000a2', now() + interval '1 minute')$q$)
  || ' ' || pg_temp.state_of($q$insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f1', null, now() + interval '1 minute')$q$)
  || ' ' || pg_temp.state_of($q$insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values (null, '63700000-0000-0000-0000-0000000000a1', now() + interval '1 minute')$q$)
  || ' ' || pg_temp.state_of($q$insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f1', '63700000-0000-0000-0000-0000000000a1', null)$q$),
  '23505 23502 23502 23502',
  'T7: a second permission for the same factor (23505), and a missing factor, account or end time (23502), are each refused');
select is(
  (select count(*)::int from public.factor_confirm_permissions where factor_id::text like '63700000-%'),
  0,
  'T8: nothing the checks above did was kept');
select is(
  (select count(*)::int from (values
      (obj_description('public.factor_confirm_permissions'::regclass, 'pg_class')),
      (col_description('public.factor_confirm_permissions'::regclass, 1)),
      (col_description('public.factor_confirm_permissions'::regclass, 2)),
      (col_description('public.factor_confirm_permissions'::regclass, 3)),
      (col_description('public.factor_confirm_permissions'::regclass, 4))) v(d)
    where v.d is not null and length(v.d) > 20),
  5,
  'T9: the table and each of its four columns carry a comment');

-- ══ R. Row level security and privileges ═════════════════════════════════
select is(
  (select c.relrowsecurity::text || '|' || c.relforcerowsecurity::text || '|' || (select count(*)::text from pg_policy p where p.polrelid = c.oid)
     from pg_class c where c.oid = 'public.factor_confirm_permissions'::regclass),
  'true|false|0',
  'R1: row level security is on, not forced, and the table has no policy');
select is(
  (select string_agg(g.who || ':' || g.privilege_type, ' ' order by g.who, g.privilege_type)
     from (select case when x.grantee = 0 then 'public' else pg_get_userbyid(x.grantee)::text end as who, x.privilege_type
             from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
            where c.oid = 'public.factor_confirm_permissions'::regclass and x.grantee <> c.relowner) g),
  'service_role:DELETE service_role:INSERT service_role:SELECT',
  'R2: apart from its owner the only grants are SELECT, INSERT and DELETE to service_role');
select is(
  (select string_agg(r.name || ':' || p.priv || '=' || has_table_privilege(r.name, 'public.factor_confirm_permissions', p.priv)::text, ' ' order by r.name, p.priv)
     from unnest(array['anon', 'authenticated']) r(name)
     cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(priv)
    where has_table_privilege(r.name, 'public.factor_confirm_permissions', p.priv)),
  null,
  'R3: anon and authenticated hold no privilege on the table at all (the seven checked)');
select is(
  (select count(*)::int from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
    where c.oid = 'public.factor_confirm_permissions'::regclass and x.grantee = 0),
  0,
  'R4: PUBLIC holds no privilege on the table');
select is(
  (select string_agg(p.priv || '=' || has_table_privilege('service_role', 'public.factor_confirm_permissions', p.priv)::text, ' ' order by p.priv)
     from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(priv)),
  'DELETE=true INSERT=true REFERENCES=false SELECT=true TRIGGER=false TRUNCATE=false UPDATE=false',
  'R5: service_role holds SELECT, INSERT and DELETE and none of UPDATE, TRUNCATE, REFERENCES, TRIGGER');
select is(
  (select count(*)::int from pg_attribute a where a.attrelid = 'public.factor_confirm_permissions'::regclass and a.attnum > 0 and a.attacl is not null),
  0,
  'R6: no column carries a privilege of its own');
select is(
  pg_temp.state_of($q$set local role authenticated; select count(*) from public.factor_confirm_permissions$q$)
  || ' ' || pg_temp.state_of($q$set local role authenticated; insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f2', '63700000-0000-0000-0000-0000000000a1', now() + interval '1 minute')$q$)
  || ' ' || pg_temp.state_of($q$set local role authenticated; delete from public.factor_confirm_permissions$q$)
  || ' ' || pg_temp.state_of($q$set local role anon; select count(*) from public.factor_confirm_permissions$q$)
  || ' ' || pg_temp.state_of($q$set local role anon; insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f2', '63700000-0000-0000-0000-0000000000a1', now() + interval '1 minute')$q$),
  '42501 42501 42501 42501 42501',
  'R7: a signed-in person and an anonymous caller get permission denied (42501) when they read, write or delete');
select is(
  pg_temp.res_of($q$set local role service_role; insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f2', '63700000-0000-0000-0000-0000000000a1', now() + interval '1 minute');
                      delete from public.factor_confirm_permissions where factor_id = '63700000-0000-0000-0000-0000000000f2'$q$,
    $p$select count(*)::text from public.factor_confirm_permissions where factor_id = '63700000-0000-0000-0000-0000000000f2'$p$)
  || ' ' || pg_temp.res_of($q$set local role service_role; insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f2', '63700000-0000-0000-0000-0000000000a1', now() + interval '1 minute');
                      delete from public.factor_confirm_permissions where user_id = '63700000-0000-0000-0000-0000000000a1' and expires_at <= now() + interval '2 minutes'$q$,
    $p$select count(*)::text from public.factor_confirm_permissions where factor_id = '63700000-0000-0000-0000-0000000000f2'$p$)
  || ' ' || pg_temp.res_of($q$set local role service_role; insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f2', '63700000-0000-0000-0000-0000000000a1', now() + interval '1 minute');
                      delete from public.factor_confirm_permissions where expires_at < now() + interval '2 minutes'$q$,
    $p$select count(*)::text from public.factor_confirm_permissions where factor_id = '63700000-0000-0000-0000-0000000000f2'$p$)
  || ' ' || pg_temp.state_of($q$set local role service_role; update public.factor_confirm_permissions set expires_at = expires_at$q$),
  '0 0 0 42501',
  'R8: service_role can write a permission and delete it by the factor, by the account and the end time, or by the end time alone (the three conditions the server uses), and is refused when it updates one (42501)');
select is(
  pg_temp.state_of($q$set local role service_role; insert into public.factor_confirm_permissions (factor_id, user_id, expires_at) values ('63700000-0000-0000-0000-0000000000f2', '63700000-0000-0000-0000-0000000000a1', now() + interval '1 minute') on conflict (factor_id) do update set expires_at = excluded.expires_at$q$),
  '42501',
  'R9: service_role cannot replace a permission in place (an upsert needs UPDATE): the server deletes, then inserts');

-- ══ Q. The recorded migration: post-check and a second run ═══════════════
select is(
  pg_temp.mig_count('$f_tbl_post$')::text || '/' || (select count(*)::text from supabase_migrations.schema_migrations m where m.name = 'factor_confirm_permissions_table'),
  '1/1',
  'Q1: the recorded migration holds one post-check');
select is(pg_temp.try_block(null, null), 'ok',
  'Q2: the whole file run a second time stops nowhere and changes nothing that the post-check pins');
select is(
  pg_temp.try_block('$f_tbl_post$', 'alter table public.factor_confirm_permissions disable row level security')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'alter table public.factor_confirm_permissions force row level security')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'create policy f63_p on public.factor_confirm_permissions for select using (true)'),
  '55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck',
  'Q3: row level security off, forced, or a policy on the table each stop the post-check (55000, hint factor_confirm_table_postcheck)');
select is(
  pg_temp.try_block('$f_tbl_post$', 'grant update on public.factor_confirm_permissions to service_role')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'revoke delete on public.factor_confirm_permissions from service_role')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'grant insert on public.factor_confirm_permissions to authenticated')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'grant select on public.factor_confirm_permissions to public')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'grant update (expires_at) on public.factor_confirm_permissions to anon'),
  '55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck',
  'Q4: an extra grant (to service_role, authenticated or PUBLIC, or one on a column), or a missing one, each stop the post-check');
select is(
  pg_temp.try_block('$f_tbl_post$', 'alter table public.factor_confirm_permissions drop constraint factor_confirm_permissions_lifetime')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'alter table public.factor_confirm_permissions drop constraint factor_confirm_permissions_lifetime, add constraint factor_confirm_permissions_lifetime check (expires_at > created_at)')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'alter table public.factor_confirm_permissions add column f63_x text')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'alter table public.factor_confirm_permissions alter column user_id drop not null')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'create index f63_i on public.factor_confirm_permissions (expires_at)'),
  '55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck',
  'Q5: a missing or weakened lifetime constraint, an extra column, a column that may be empty and an extra index each stop the post-check');
select is(
  pg_temp.try_block('$f_tbl_post$', 'alter table public.factor_confirm_permissions add constraint f63_fk foreign key (user_id) references public.user_profiles(id) not valid')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'create function pg_temp.f63_x() returns trigger language plpgsql as $f$ begin return new; end $f$; create trigger f63_t before insert on public.factor_confirm_permissions for each row execute function pg_temp.f63_x()')
  || ' / ' || pg_temp.try_block('$f_tbl_post$', 'alter table public.factor_confirm_permissions rename to f63_renamed; create table public.factor_confirm_permissions (factor_id uuid primary key)'),
  '55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck / 55000:factor_confirm_table_postcheck',
  'Q6: a foreign key, a trigger, or a different table of the same name each stop the post-check');
select is(
  pg_temp.try_block(null, 'drop table public.factor_confirm_permissions'),
  'ok',
  'Q7: the whole file on a database without the table creates it and passes its post-check');
select is(
  pg_temp.try_block(null, 'alter table public.factor_confirm_permissions add constraint f63_fk foreign key (user_id) references public.user_profiles(id) not valid'),
  '55000:factor_confirm_table_postcheck',
  'Q8: the whole file run on a table of the same name that is not this one is refused, not repaired');

-- ══ M. Mutation controls ══════════════════════════════════════════════════
select is(
  pg_temp.try_block(null, 'drop table public.factor_confirm_permissions', 'alter table public.factor_confirm_permissions enable row level security;', 'select 1;'),
  '55000:factor_confirm_table_postcheck',
  'M1: with the RLS statement cut from the file, a new table fails the post-check (the file cannot leave a table open)');
select is(
  pg_temp.try_block(null, 'drop table public.factor_confirm_permissions', 'grant select, insert, delete on table public.factor_confirm_permissions to service_role;', 'grant all on table public.factor_confirm_permissions to service_role;'),
  '55000:factor_confirm_table_postcheck',
  'M2: with the grant widened to every privilege, the post-check stops the file');

select * from finish();
rollback;
