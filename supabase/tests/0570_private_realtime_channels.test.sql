-- supabase/tests/0570_private_realtime_channels.test.sql
-- Proves migration 0570 (private Realtime channels).
--
-- The per-person channels user:<id>:sessions and user:<id>:perms are private:
-- a signed-in member reads the broadcast messages of their own two topics and
-- of nobody else's, and no client role can insert on any topic. The two rules
-- (session_channel_read_own, perms_channel_read_own) are the whole rule set of
-- realtime.messages.
--
-- PART S  (S1-S9)     The rule set as the catalog holds it: names, commands,
--                     roles, the md5 of the whole set, no write rule, nothing
--                     called in public, the platform's own table state.
-- PART K  (K0-K7)     Kept working: each member reads their own two topics
--                     (broadcast only, no presence), a disabled account reads
--                     its own topics, and the service role reads and writes.
-- PART R  (R1-R9)     Refused: another member's topics, a suffix or prefix, a
--                     differently cased id, the other rule's topic, another
--                     topic of the same member, no topic, no user id, anon.
-- PART W  (W1-W3)     No client role inserts on any topic (42501); the service
--                     role does.
-- PART P  (P0-P7)     The migration's own preflight, replayed from the
--                     statements the CLI recorded.
-- PART A  (A1-A3)     The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X4)     Mutation controls: each term of each rule is the one that
--                     refuses (every mutant is built in an undone block).
-- PART Z  (Z1)        Every undone attempt changed nothing.
--
-- Rows are planted as the test superuser (a control shows it sees them). Every
-- attempt as an API role runs through pg_temp.att, which switches role and
-- claims inside a subtransaction that is always undone, so pgTAP's own
-- statements never run as an API role. A read sets realtime.topic the way
-- Realtime does when a client joins a channel. Namespace 05700000.
-- Run via `supabase test db` after `supabase db reset`.

begin;
select plan(47);

\set u_a  '\'05700000-0000-4000-8000-0000000000a1\''
\set u_b  '\'05700000-0000-4000-8000-0000000000b2\''
\set u_d  '\'05700000-0000-4000-8000-0000000000c3\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:u_a, 'a@s55.invalid', '{}'), (:u_b, 'b@s55.invalid', '{}'), (:u_d, 'd@s55.invalid', '{}');
update public.user_profiles set disabled_at = now() where id = :u_d;

-- One broadcast and one presence message on each of the six topics read below
-- (the policies look at the topic of the join, not at the row, so a planted
-- row is visible exactly when the rule passes). The marker keeps the count to
-- these rows alone.
insert into realtime.messages (topic, extension, payload, private)
select t, e, '{"marker":"s55"}'::jsonb, true
  from unnest(array['user:05700000-0000-4000-8000-0000000000a1:sessions']) t,
       unnest(array['broadcast', 'presence']) e;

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
    raise exception using errcode = 'XX570', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX570' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- What a join to p_topic reads, as p_as with p_sub's claims: 'broadcast/presence'
-- counts of the planted rows. realtime.topic is set the way Realtime sets it.
create function pg_temp.rd(p_as text, p_sub uuid, p_topic text) returns text language plpgsql as $$
declare v_b bigint; v_p bigint; v_state text; v_msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    if p_topic is not null then
      perform set_config('realtime.topic', p_topic, true);
    else
      perform set_config('realtime.topic', '', true);
    end if;
    perform set_config('role', p_as, true);
    select count(*) filter (where extension = 'broadcast'), count(*) filter (where extension = 'presence')
      into v_b, v_p
      from realtime.messages where payload ->> 'marker' = 's55';
    raise exception using errcode = 'XX570', message = 'undo:' || v_b || '/' || v_p;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX570' then
    return substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- The same read after p_mutation, ALWAYS undone (mutation controls).
create function pg_temp.rd_after(p_mutation text, p_as text, p_sub uuid, p_topic text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_mutation;
    v := pg_temp.rd(p_as, p_sub, p_topic);
    raise exception using errcode = 'XX570', message = 'undo';
  exception when sqlstate 'XX570' then
    null;
  end;
  return v;
end $$;

-- One result in short form: the rows written, or E for a refusal by a rule (42501).
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return v;
end $$;

-- The rules of the table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session).
create function pg_temp.pols() returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v
      from pg_policy pol
     where pol.polrelid = 'realtime.messages'::regclass;
    raise exception using errcode = 'XX570', message = 'undo';
  exception when sqlstate 'XX570' then
    null;
  end;
  return v;
end $$;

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

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig('0570', p_tag);
    raise exception using errcode = 'XX570', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX570' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- A recorded block with one piece of its text replaced, run after p_prep and
-- ALWAYS undone, for the checks that cannot be made false on the platform's
-- own table from here (its owner is the platform's role): the same result as
-- try_block, so a check that is live shows its refusal.
create function pg_temp.try_mutant(p_tag text, p_from text, p_to text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_text text := pg_temp.mig('0570', p_tag);
begin
  if position(p_from in v_text) = 0 then
    return 'NOT FOUND: ' || p_from;
  end if;
  begin
    execute pg_temp.pre_state();
    execute replace(v_text, p_from, p_to);
    raise exception using errcode = 'XX570', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX570' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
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
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XX570', message = 'undo';
  exception when sqlstate 'XX570' then
    null;
  end;
  return v;
end $$;

-- The table as it was before 0570: both rules dropped, in an undone block.
create function pg_temp.pre_state() returns text language sql as $f$
  select $s$drop policy session_channel_read_own on realtime.messages;
            drop policy perms_channel_read_own on realtime.messages$s$
$f$;

-- A topic of the planted member, as Realtime names it.
create function pg_temp.top(p_id text, p_kind text) returns text language sql as $$
  select 'user:' || p_id || ':' || p_kind
$$;

-- ── PART S: the rule set ────────────────────────────────────────────────────
select policies_are('realtime', 'messages', array['perms_channel_read_own', 'session_channel_read_own'],
  'S1: realtime.messages carries exactly the two private-channel rules');
select policy_cmd_is('realtime', 'messages', 'session_channel_read_own', 'SELECT',
  'S2a: session_channel_read_own is a SELECT rule');
select policy_cmd_is('realtime', 'messages', 'perms_channel_read_own', 'SELECT',
  'S2b: perms_channel_read_own is a SELECT rule');
select policy_roles_are('realtime', 'messages', 'session_channel_read_own', array['authenticated'],
  'S3a: session_channel_read_own is for authenticated only');
select policy_roles_are('realtime', 'messages', 'perms_channel_read_own', array['authenticated'],
  'S3b: perms_channel_read_own is for authenticated only');
select is(md5(pg_temp.pols()), 'dc48951e4195406fed979a0486900eb4',
  'S4: the whole rule set of realtime.messages (names, commands, roles, both clauses) is the pinned one');
select is((select count(*) from pg_policy pol
            where (pol.polrelid = 'realtime.messages'::regclass
                   or pol.polrelid in (select inhrelid from pg_inherits where inhparent = 'realtime.messages'::regclass))
              and pol.polcmd <> 'r'),
          0::bigint,
  'S5: no INSERT, UPDATE, DELETE or ALL rule on realtime.messages or any partition of it');
select is((select string_agg(distinct n.nspname || '.' || p.proname, ',' order by n.nspname || '.' || p.proname)
             from pg_policy pol
             join pg_depend d on d.classid = 'pg_policy'::regclass and d.objid = pol.oid and d.refclassid = 'pg_proc'::regclass
             join pg_proc p on p.oid = d.refobjid join pg_namespace n on n.oid = p.pronamespace
            where pol.polrelid = 'realtime.messages'::regclass),
          'auth.uid,realtime.topic',
  'S6: the rules call auth.uid and realtime.topic and nothing in public');
select is((select relrowsecurity and not relforcerowsecurity from pg_class where oid = 'realtime.messages'::regclass)
          and has_table_privilege('authenticated', 'realtime.messages', 'select')
          and to_regprocedure('realtime.topic()') is not null,
          true,
  'S7: row level security is on (not forced), authenticated holds SELECT, realtime.topic() exists');
select is((select count(*) from pg_description d join pg_policy pol on pol.oid = d.objoid and d.classoid = 'pg_policy'::regclass
            where pol.polrelid = 'realtime.messages'::regclass),
          0::bigint,
  'S8: the rules carry no comment (the platform owns the table)');
select is((select count(*) from supabase_migrations.schema_migrations where version = '0570'), 1::bigint,
  'S9: the CLI recorded migration 0570 once');

-- ── PART K: kept working ────────────────────────────────────────────────────
select is(pg_temp.rd('postgres', null, 'nothing'), '1/1',
  'K0 (control): the planted rows exist (the test superuser sees one broadcast and one presence message)');
select is(pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_a, 'sessions')), '1/0',
  'K1: a member joining their own sessions topic reads the broadcast message and no presence message');
select is(pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_a, 'perms')), '1/0',
  'K2: a member joining their own perms topic reads the broadcast message and no presence message');
select is(pg_temp.rd('authenticated', :u_b, pg_temp.top(:u_b, 'sessions')) || '|' || pg_temp.rd('authenticated', :u_b, pg_temp.top(:u_b, 'perms')), '1/0|1/0',
  'K3: another member reads their own two topics the same way');
select is(pg_temp.rd('authenticated', :u_d, pg_temp.top(:u_d, 'sessions')) || '|' || pg_temp.rd('authenticated', :u_d, pg_temp.top(:u_d, 'perms')), '1/0|1/0',
  'K4: a disabled account (valid token) still reads its own two topics');
select is(pg_temp.rd('service_role', null, null), '1/1',
  'K5: the service role reads every message');
select is(pg_temp.att('service_role', null,
          $q$insert into realtime.messages (topic, extension, payload, private) values ('user:x:sessions', 'broadcast', '{"marker":"s55w"}', true)$q$),
          'ok:1',
  'K6: the service role inserts on any topic');
select is(pg_temp.rd('authenticated', :u_a, pg_temp.top(upper(:u_a::text), 'sessions')) = '0/0'
          and :u_a::text <> upper(:u_a::text), true,
  'K7 (control for R4): the fixture id has letters, so its upper-case form is a different topic');

-- ── PART R: refused ─────────────────────────────────────────────────────────
select is(pg_temp.rd('authenticated', :u_b, pg_temp.top(:u_a, 'sessions')) || '|' || pg_temp.rd('authenticated', :u_b, pg_temp.top(:u_a, 'perms')), '0/0|0/0',
  'R1: a member joining another member''s two topics reads nothing');
select is(pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_b, 'sessions')) || '|' || pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_b, 'perms')), '0/0|0/0',
  'R2: the converse: the first member joining the second member''s two topics reads nothing');
select is(pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_a, 'sessions-x')) || '|' || pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_a, 'perms-x'))
          || '|' || pg_temp.rd('authenticated', :u_a, 'x' || pg_temp.top(:u_a, 'sessions')) || '|' || pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_a, 'sessions') || ':'),
          '0/0|0/0|0/0|0/0',
  'R3: a topic with a suffix or a prefix on the member''s own name reads nothing');
select is(pg_temp.rd('authenticated', :u_a, pg_temp.top(upper(:u_a::text), 'sessions')) || '|' || pg_temp.rd('authenticated', :u_a, pg_temp.top(upper(:u_a::text), 'perms')),
          '0/0|0/0',
  'R4: the member''s id in upper case is a different topic and reads nothing');
select is(pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_a, 'notifications')) || '|' || pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_a, 'inventory'))
          || '|' || pg_temp.rd('authenticated', :u_a, 'user:' || :u_a::text) || '|' || pg_temp.rd('authenticated', :u_a, 'perms:' || :u_a::text),
          '0/0|0/0|0/0|0/0',
  'R5: any other topic of the member, or an old-style name, reads nothing');
select is(pg_temp.rd('authenticated', :u_a, null) || '|' || pg_temp.rd('authenticated', :u_a, 'user::sessions'),
          '0/0|0/0',
  'R6: no topic, or an empty id, reads nothing');
select is(pg_temp.rd('authenticated', null, 'user::sessions') || '|' || pg_temp.rd('authenticated', null, 'user::perms') || '|' || pg_temp.rd('authenticated', null, null),
          '0/0|0/0|0/0',
  'R7: a token with no user id reads nothing, not even the empty-id topics');
select is(pg_temp.rd('anon', null, pg_temp.top(:u_a, 'sessions')) || '|' || pg_temp.rd('anon', :u_a, pg_temp.top(:u_a, 'perms')),
          '0/0|0/0',
  'R8: the anon role reads nothing, whatever claims it carries');
select is(pg_temp.rd('authenticated', :u_a, pg_temp.top(:u_a, 'sessions') || E'\n') || '|' || pg_temp.rd('authenticated', :u_a, ' ' || pg_temp.top(:u_a, 'perms')),
          '0/0|0/0',
  'R9: whitespace around the member''s own topic is a different topic');

-- ── PART W: no client inserts ───────────────────────────────────────────────
select is(pg_temp.sh('authenticated', :u_a,
          format($q$insert into realtime.messages (topic, extension, payload, private) values (%L, 'broadcast', '{"marker":"s55w"}', true)$q$, pg_temp.top(:u_a, 'sessions'))),
          'E',
  'W1: a member''s insert on their own sessions topic is refused (42501)');
select is(pg_temp.sh('authenticated', :u_a,
          format($q$insert into realtime.messages (topic, extension, payload, private) values (%L, 'broadcast', '{"marker":"s55w"}', true)$q$, pg_temp.top(:u_b, 'perms')))
          || '|' || pg_temp.sh('authenticated', :u_a, $q$insert into realtime.messages (topic, extension, payload) values ('anything', 'presence', '{}')$q$),
          'E|E',
  'W2: a member''s insert on another member''s topic, or any other topic, is refused (42501)');
select is(pg_temp.sh('anon', null, $q$insert into realtime.messages (topic, extension, payload) values ('user:x:sessions', 'broadcast', '{}')$q$)
          || '|' || pg_temp.sh('authenticated', :u_a, $q$update realtime.messages set payload = '{}' where payload ->> 'marker' = 's55'$q$)
          || '|' || pg_temp.sh('authenticated', :u_a, $q$delete from realtime.messages where payload ->> 'marker' = 's55'$q$),
          'E|0|E',
  'W3: anon''s insert is refused (42501); a member''s update and delete reach no row');

-- ── PART P: the preflight, replayed ─────────────────────────────────────────
select is(pg_temp.mig_count('0570', '$pre_private_channels$') || '/' || pg_temp.mig_count('0570', '$lock_private_channels$') || '/' || pg_temp.mig_count('0570', '$post_private_channels$'),
          '1/1/1',
  'P0: the CLI recorded 0570''s preflight, lock prelude and post-check once each (this file runs that text)');
select is(pg_temp.try_block('$pre_private_channels$', null) ~ '^55000:private_channels_preflight:.*already', true,
  'P1: run again after 0570, the preflight stops before changing anything (55000): the table already carries rules');
select is(pg_temp.try_block('$pre_private_channels$', pg_temp.pre_state()), 'ok',
  'P2: on the table as it was before 0570 (no rule) the preflight passes');
select is(pg_temp.try_block('$pre_private_channels$', pg_temp.pre_state() || $x$;create policy zz_probe on realtime.messages for select to authenticated using (false)$x$) ~ '^55000:private_channels_preflight:.*1 rule',
          true,
  'P3: a rule of any other name on the table makes the preflight stop');
select is(pg_temp.try_mutant('$pre_private_channels$', 'realtime.topic()', 'realtime.topic_x()') ~ '^55000:private_channels_preflight:.*realtime.topic.* missing',
          true,
  'P4: a missing realtime.topic() makes the preflight stop (its check, run with another name)');
select is(pg_temp.try_mutant('$pre_private_channels$', $f$? 'realtime.messages'$f$, $t$? 'realtime.nothing'$t$) ~ '^55000:private_channels_preflight:.*policy_grants',
          true,
  'P5: the running role not listed for realtime.messages in supautils.policy_grants makes the preflight stop (its check, run with another name)');
select is(pg_temp.try_mutant('$pre_private_channels$', 'c.relkind in (''r'', ''p'') and c.relrowsecurity', 'c.relkind in (''r'', ''p'') and not c.relrowsecurity') ~ '^55000:private_channels_preflight:.*rls',
          true,
  'P6: row level security off on the table makes the preflight stop (its check, run inverted)');
select is(pg_temp.try_mutant('$pre_private_channels$', $f$has_table_privilege('authenticated', 'realtime.messages', 'select')$f$, $t$has_table_privilege('pg_monitor', 'realtime.messages', 'select')$t$) ~ '^55000:private_channels_preflight:.*authenticated holds no SELECT',
          true,
  'P7: authenticated holding no SELECT makes the preflight stop (its check, run for a role with none)');

-- ── PART A: the lock prelude and the post-check, replayed ───────────────────
select is(pg_temp.locks_after(pg_temp.mig('0570', '$lock_private_channels$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select 'realtime.messages' as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on realtime.messages and on every table supautils.policy_grants lists for the role, and on no other table');
select is(pg_temp.try_block('$post_private_channels$', null), 'ok',
  'A2: the post-check passes on the state 0570 leaves');
select is(pg_temp.try_block('$post_private_channels$', pg_temp.pre_state()) ~ '^55000:private_channels_postcheck:.*drifted'
          and pg_temp.try_block('$post_private_channels$', $$drop policy perms_channel_read_own on realtime.messages$$) ~ '^55000:private_channels_postcheck:'
          and pg_temp.try_block('$post_private_channels$', $$create policy zz_probe on realtime.messages for insert to authenticated with check (true)$$) ~ '^55000:private_channels_postcheck:'
          and pg_temp.try_block('$post_private_channels$', $$alter policy session_channel_read_own on realtime.messages using (true)$$) ~ '^55000:private_channels_postcheck:'
          and pg_temp.try_block('$post_private_channels$', $$alter policy perms_channel_read_own on realtime.messages to public$$) ~ '^55000:private_channels_postcheck:',
          true,
  'A3: the post-check stops on no rules, a missing rule, an extra write rule, a changed clause and a changed role');

-- ── PART X: mutation controls ───────────────────────────────────────────────
select is(pg_temp.rd_after($m$alter policy session_channel_read_own on realtime.messages using ((select realtime.topic()) = 'user:' || (select auth.uid())::text || ':sessions')$m$,
                           'authenticated', :u_a, pg_temp.top(:u_a, 'sessions')), '1/1',
  'X1: a mutant without the broadcast term lets the member read the presence message (the term is what refuses it)');
select is(pg_temp.rd_after($m$alter policy session_channel_read_own on realtime.messages using (realtime.messages.extension = 'broadcast')$m$,
                           'authenticated', :u_a, pg_temp.top(:u_b, 'sessions')), '1/0',
  'X2: a mutant without the topic term lets a member read another member''s topic (the term is what refuses it)');
select is(pg_temp.rd_after($m$alter policy perms_channel_read_own on realtime.messages using (realtime.messages.extension = 'broadcast' and (select realtime.topic()) like 'user:' || (select auth.uid())::text || ':%')$m$,
                           'authenticated', :u_a, pg_temp.top(:u_a, 'notifications')), '1/0',
  'X3: a mutant that matches any suffix lets the member read their other topics (the exact match is what refuses them)');
select is(pg_temp.rd_after($m$alter policy session_channel_read_own on realtime.messages using (realtime.messages.extension = 'broadcast' and (select realtime.topic()) like 'user:%:sessions')$m$,
                           'authenticated', :u_b, pg_temp.top(:u_a, 'sessions')), '1/0',
  'X4: a mutant without the member''s own id lets another member read the topic (the id term is what refuses it)');

-- ── PART Z: nothing changed ─────────────────────────────────────────────────
select is(md5(pg_temp.pols()), 'dc48951e4195406fed979a0486900eb4',
  'Z1: after every undone attempt the rule set is still the pinned one');

select * from finish();
rollback;
