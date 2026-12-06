-- supabase/tests/0483_held_uploads.test.sql
-- Proves migration 0483, held files (security tools part 6, stage 6b, the database half):
--   public.held_uploads, held_upload_events, held_upload_refusals; the bucket held-uploads
--   service_role: held_upload_record, held_upload_list, held_upload_counts, held_upload_history, held_upload_claim,
--                 held_upload_mark_released, held_upload_mark_removed, held_upload_abandon,
--                 held_upload_purge_claim, held_upload_purge_confirm, held_upload_unheld
--
-- WHAT IS WORTH PINNING
--   1. Shape: the designed columns (no file name, no bytes), keys and what each foreign key does on delete,
--      checks, indexes and triggers; RLS on and no policy; the foreign keys' internal triggers are the only
--      thing added to an existing table.
--   2. Privileges for every role on every object: no API role holds anything on the tables; EXECUTE to
--      service_role on the eleven functions only, to nobody on the private helpers; a grant that slipped to
--      authenticated or anon is refused in the body; INV-25 would name every one of them.
--   3. The bucket: private, 25 MiB, application/octet-stream only, no policy; an object in it is invisible
--      and unwritable to anon and authenticated, even under their own organization's folder.
--   4. The record: every refusal writes nothing; the strict key forms (anything an uploader could have named is
--      refused); one row per path: the same hold again answers its row and adds nothing, any other file there is
--      refused (held_other) and the row is never changed, too large comes first; held again only after it was
--      closed; the caps (uploader, organization, everything; rows and bytes; exact, in order) and the refusal
--      counts; the locks (the organization and the account KEY SHARE before the advisory lock).
--   5. The console: the list and its cursor (rows that share a time to the microsecond are never skipped or
--      repeated); the summary; the history; claims (busy, the lease and its takeover, a lost claim, the wrong
--      claim), release, removal, giving up.
--   6. Retention, two steps: the claim (oldest first, bounded, skips a live claim, takes over a lapsed one) and
--      the confirm (only rows of that claim; a crash leaves the row held and claimed again later); and the sweep
--      (which of the bucket's keys no held row leads to; bounded; reads only).
--   7. Append only: no delete, no change but the designed ones, no TRUNCATE, whoever writes (the owner too).
--   8. Deletions: an organization's deletion keeps its held files (no organization, no put-back place) and the
--      purge takes them at once; an account's deletion empties the person, and its own avatar and support
--      screenshot go at the next purge.
--   9. The preflight, replayed from the recorded statements: refuses every name taken, a storage policy not
--      limited to one bucket, a policy naming the bucket, a lock key named elsewhere; passes on the schema
--      without the migration. The lock prelude takes exactly its three locks; the file resets its lock_timeout.
-- (Two sessions at once: scripts/db-concurrency/0483_held_uploads_race.sh.)
--
-- now() is fixed for the whole transaction and every function uses it. A time in the past is made by moving a
-- row's own time back, as its owner, with its guard switched off for that one statement. Every organization,
-- account, name and object is made up. Wrapped in begin/rollback: nothing leaks. Run via `supabase test db`
-- after `supabase db reset`.

begin;

select plan(124);

set local timezone = 'UTC';

select has_table('public', 'held_uploads', '0483/1: held_uploads exists');
select has_table('public', 'held_upload_events', '0483/2: held_upload_events exists');
select has_table('public', 'held_upload_refusals', '0483/3: held_upload_refusals exists');

\set orgA '\'a0483000-0000-0000-0000-0000000000a1\''
\set orgB '\'a0483000-0000-0000-0000-0000000000b1\''
\set orgC '\'a0483000-0000-0000-0000-0000000000c1\''
\set upA '\'a0483000-0000-0000-0000-0000000000d1\''
\set upB '\'a0483000-0000-0000-0000-0000000000d2\''
\set upGone '\'a0483000-0000-0000-0000-0000000000d3\''
\set upCap '\'a0483000-0000-0000-0000-0000000000d4\''
\set adm1 '\'a0483000-0000-0000-0000-0000000000e1\''
\set adm2 '\'a0483000-0000-0000-0000-0000000000e2\''
\set admGone '\'a0483000-0000-0000-0000-0000000000e3\''
\set softGone '\'a0483000-0000-0000-0000-0000000000e4\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:upA,      'held-uploader-a@test.local',     '{"full_name": "Held Uploader A"}'::jsonb),
  (:upB,      'held-uploader-b@test.local',     '{"full_name": "Held Uploader B"}'::jsonb),
  (:upGone,   'held-uploader-gone@test.local',  '{"full_name": "Held Uploader Gone"}'::jsonb),
  (:upCap,    'held-uploader-cap@test.local',   '{"full_name": "Held Uploader Cap"}'::jsonb),
  (:adm1,     'held-admin-one@test.local',      '{"full_name": "Held Admin One"}'::jsonb),
  (:adm2,     'held-admin-two@test.local',      '{"full_name": "Held Admin Two"}'::jsonb),
  (:admGone,  'held-admin-gone@test.local',     '{"full_name": "Held Admin Gone"}'::jsonb),
  (:softGone, 'held-admin-soft-gone@test.local', '{"full_name": "Held Admin Soft Gone"}'::jsonb);
-- An account being deleted (the profile is marked first, then the account goes): not a live actor.
update public.user_profiles set deleted_at = now() where id = :softGone;

insert into public.organizations (id, name, slug) values
  (:orgA, 'Held Org A', 'a0483000-org-a'),
  (:orgB, 'Held Org B', 'a0483000-org-b'),
  (:orgC, 'Held Org C', 'a0483000-org-c');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :upA,    'staff', now() - interval '10 days'),
  (:orgB, :upB,    'staff', now() - interval '10 days'),
  (:orgA, :upGone, 'staff', now() - interval '10 days'),
  (:orgC, :upGone, 'staff', now() - interval '10 days');

-- Named ids: the fixtures above, and the rows and claims made below.
create temporary table ids (k text primary key, v uuid not null);
insert into ids values
  ('orgA', :orgA), ('orgB', :orgB), ('orgC', :orgC), ('upA', :upA), ('upB', :upB), ('upGone', :upGone),
  ('upCap', :upCap), ('adm1', :adm1), ('adm2', :adm2), ('admGone', :admGone), ('softGone', :softGone);
create temporary table answers (k text primary key, a jsonb);

-- ── Helpers ─────────────────────────────────────────────────────────────────
create function pg_temp.v(p_k text) returns uuid language sql stable as $$ select v from ids where k = p_k $$;
create function pg_temp.keep(p_k text, p_v uuid) returns uuid language sql as $$
  insert into ids values (p_k, p_v) returning v;
$$;
create function pg_temp.put(p_k text, p_a jsonb) returns jsonb language sql as $$
  insert into answers values (p_k, p_a) returning a;
$$;
create function pg_temp.a(p_k text) returns jsonb language sql stable as $$ select a from answers where k = p_k $$;
-- This file's functions.
create function pg_temp.is_ours(p oid) returns boolean language sql stable as $$
  select exists (select 1 from pg_proc x
                  where x.oid = p and x.pronamespace = 'public'::regnamespace
                    and (x.proname like 'held\_upload%' or x.proname like '\_held\_upload%'));
$$;
-- Every grant on a function other than its owner's, as role:privilege.
create function pg_temp.grants_of(p regprocedure) returns text[] language sql as $$
  select coalesce(array_agg(case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end
                            || ':' || x.privilege_type order by 1), '{}'::text[])
    from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
   where pr.oid = p and x.grantee <> pr.proowner;
$$;
-- Every grant on a table other than its owner's.
create function pg_temp.table_grants(p regclass) returns text[] language sql as $$
  select coalesce(array_agg(case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end
                            || ':' || x.privilege_type order by 1), '{}'::text[])
    from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
   where c.oid = p and x.grantee <> c.relowner;
$$;
-- security_invariants INV-25 over this file's functions: its conditions, its strip pass and its gate words,
-- word for word. The names it would report.
create function pg_temp.inv25_names() returns text language sql as $$
  select coalesce(string_agg(p.proname, ', ' order by p.proname), '')
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and p.prorettype <> 'trigger'::regtype
     and has_function_privilege('authenticated', p.oid, 'execute')
     and regexp_replace(p.prosrc, $re$/\*(?:[^*]|\*+[^*/])*\*+/|--[^\n\r]*|(')(?:[^']|'')*(')|("(?:[^"]|"")*")$re$, ' \1\2\3 ', 'g')
         !~* $re$\m(auth\.uid|has_org_role|has_permission|is_org_member)\M$re$
     and pg_temp.is_ours(p.oid);
$$;
-- Runs one statement that returns one jsonb value as p_role, signed in as p_user: its answer, or
-- {"error": SQLSTATE, "hint"}. Nothing it raises stops the file; what it wrote stays.
create function pg_temp.as_(p_user uuid, p_sql text, p_role text) returns jsonb language plpgsql as $$
declare
  v jsonb; s text; h text;
begin
  perform set_config('request.jwt.claims',
    case when p_role = 'anon' then json_build_object('role', 'anon')::text
         else json_build_object('sub', p_user, 'role', p_role, 'aal', 'aal1')::text end, true);
  begin
    execute format('set local role %I', p_role);
    execute p_sql into v;
    reset role;
  exception when others then
    get stacked diagnostics s = returned_sqlstate, h = pg_exception_hint;
    if h like 'Grant the required privileges%' then h := null; end if;
    v := jsonb_build_object('error', s, 'hint', nullif(h, ''));
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
-- The same as service_role, the one caller.
create function pg_temp.svc(p_sql text) returns jsonb language sql as $$
  select pg_temp.as_(null, p_sql, 'service_role');
$$;
-- Runs a statement as p_role ('postgres' for the tables' owner) and undoes it: 'ok', or 'SQLSTATE|hint:constraint'.
create function pg_temp.try_as(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare
  s text; h text; c text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  begin
    if p_role <> 'postgres' then
      execute format('set local role %I', p_role);
    end if;
    execute p_sql;
    raise exception 'pg_temp.try_as: undone';
  exception when others then
    get stacked diagnostics s = returned_sqlstate, h = pg_exception_hint, c = constraint_name;
    if h like 'Grant the required privileges%' then h := null; end if;
    perform set_config('request.jwt.claims', '', true);
    if sqlerrm = 'pg_temp.try_as: undone' then
      return 'ok';
    end if;
    return s || coalesce('|' || nullif(h, ''), '') || coalesce(':' || nullif(c, ''), '');
  end;
end;
$$;
-- Runs p_prep and then p_sql (one jsonb value) as the owner, and undoes both: the answer.
create function pg_temp.undone(p_prep text, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute p_sql into v;
    raise exception 'pg_temp.undone: undone';
  exception when others then
    if sqlerrm <> 'pg_temp.undone: undone' then
      return jsonb_build_object('error', sqlstate, 'message', sqlerrm);
    end if;
  end;
  return v;
end;
$$;
-- The refused word of an answer, 'none' when it was not refused, or the error.
create function pg_temp.word(p jsonb) returns text language sql immutable as $$
  select case when p ? 'error' then 'error:' || (p ->> 'error') || coalesce('|' || (p ->> 'hint'), '')
              else coalesce(p ->> 'refused', 'none') end;
$$;
-- The keys of an object, in byte order.
create function pg_temp.keys_of(p jsonb) returns text[] language sql immutable as $$
  select coalesce(array_agg(k order by k collate "C"), '{}'::text[])
    from jsonb_object_keys(case when jsonb_typeof(p) = 'object' then p else '{}'::jsonb end) k;
$$;
create function pg_temp.alen(p jsonb) returns integer language sql immutable as $$
  select case when jsonb_typeof(p) = 'array' then jsonb_array_length(p) end;
$$;
create function pg_temp.columns_of(p regclass) returns text[] language sql as $$
  select array_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text
                   || ':' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-') order by a.attnum)
    from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = p and a.attnum > 0 and not a.attisdropped;
$$;

-- Made-up uuids (lower case), object references and keys in the strict forms.
create function pg_temp.x(p_n integer) returns text language sql immutable as $$
  select 'a0483000-0000-4000-8000-' || lpad(to_hex(p_n), 12, '0');
$$;
create function pg_temp.ref(p_bucket text, p_key text) returns text language sql immutable as $$
  select encode(sha256(convert_to(p_bucket || '/' || p_key, 'UTF8')), 'hex');
$$;
create function pg_temp.oref(p_n integer) returns text language sql immutable as $$
  select pg_temp.ref('made-up', 'object-' || p_n);
$$;
create function pg_temp.ik(p_org text, p_n integer) returns text language sql immutable as $$
  select p_org || '/items/' || pg_temp.x(p_n) || '/' || pg_temp.x(p_n + 1) || '.png';
$$;
create function pg_temp.pk(p_org text, p_n integer) returns text language sql immutable as $$
  select p_org || '/' || pg_temp.x(p_n) || '/' || pg_temp.x(p_n + 1) || '.pdf';
$$;
create function pg_temp.vk(p_org text, p_n integer) returns text language sql immutable as $$
  select p_org || '/' || pg_temp.x(p_n) || '/' || pg_temp.x(p_n + 1) || '.mp4';
$$;

-- The functions, as service_role.
create function pg_temp.rec(p_org uuid, p_surface text, p_size bigint, p_by uuid, p_ref text, p_key text default null,
                            p_kind text default 'pdf', p_reason text default 'upload_wrong_type')
returns jsonb language sql as $$
  select pg_temp.svc(format(
    'select public.held_upload_record(%L::uuid, %L::text, %L::text, %L::bigint, %L::text, %L::uuid, %L::text, %L::text)',
    p_org, p_surface, p_kind, p_size, p_reason, p_by, p_ref, p_key));
$$;
create function pg_temp.lst(p_state text default 'held', p_limit integer default null, p_cursor text default null)
returns jsonb language sql as $$
  select pg_temp.svc(format('select public.held_upload_list(%L::text, %L::integer, %L::text)', p_state, p_limit, p_cursor));
$$;
create function pg_temp.cnt() returns jsonb language sql as $$
  select pg_temp.svc('select public.held_upload_counts()');
$$;
create function pg_temp.hist(p_id uuid) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.held_upload_history(%L::uuid)', p_id));
$$;
create function pg_temp.claim(p_id uuid, p_action text, p_actor uuid) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.held_upload_claim(%L::uuid, %L::text, %L::uuid)', p_id, p_action, p_actor));
$$;
create function pg_temp.rel(p_id uuid, p_claim uuid, p_actor uuid) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.held_upload_mark_released(%L::uuid, %L::uuid, %L::uuid)', p_id, p_claim, p_actor));
$$;
create function pg_temp.rem(p_id uuid, p_claim uuid, p_actor uuid) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.held_upload_mark_removed(%L::uuid, %L::uuid, %L::uuid)', p_id, p_claim, p_actor));
$$;
create function pg_temp.ab(p_id uuid, p_claim uuid, p_actor uuid, p_why text) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.held_upload_abandon(%L::uuid, %L::uuid, %L::uuid, %L::text)', p_id, p_claim, p_actor, p_why));
$$;
create function pg_temp.pclaim(p_limit integer) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.held_upload_purge_claim(%L::integer)', p_limit));
$$;
create function pg_temp.pconf(p_claim uuid, p_ids uuid[]) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.held_upload_purge_confirm(%L::uuid, %L::uuid[])', p_claim, p_ids));
$$;
create function pg_temp.unh(p_keys text[]) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.held_upload_unheld(%L::text[])', p_keys));
$$;
-- The claim id of a stored answer.
create function pg_temp.cid(p_k text) returns uuid language sql stable as $$
  select (pg_temp.a(p_k) ->> 'claim_id')::uuid;
$$;
-- A held file's history rows, as event:actor:detail, sorted (every row of this transaction has the same time).
create function pg_temp.evs(p_id uuid) returns text[] language sql stable as $$
  select coalesce(array_agg(r.t order by r.t collate "C"), '{}'::text[])
    from (select e.event || ':' ||
                 coalesce((select i.k from ids i where i.v = e.actor_user_id and i.k like 'adm%'),
                          case when e.actor_user_id is null then '-' else '?' end)
                 || ':' || e.detail::text as t
            from public.held_upload_events e where e.held_upload_id = p_id) r;
$$;
-- One list item by id.
create function pg_temp.item(p_state text, p_id uuid) returns jsonb language sql as $$
  select x from jsonb_array_elements(pg_temp.lst(p_state, 200) -> 'items') x where x ->> 'id' = p_id::text;
$$;
-- Moves a held file's time back (its guard off for that statement).
create function pg_temp.age(p_id uuid, p_by interval) returns void language plpgsql as $$
begin
  alter table public.held_uploads disable trigger held_uploads_guard;
  update public.held_uploads set held_at = held_at - p_by where id = p_id;
  alter table public.held_uploads enable trigger held_uploads_guard;
end;
$$;

-- The eleven functions, a call of each that refuses or reads (for the role tests), and the private ones.
create function pg_temp.api() returns regprocedure[] language sql stable as $$
  select array['public.held_upload_record(uuid, text, text, bigint, text, uuid, text, text)',
               'public.held_upload_list(text, integer, text)',
               'public.held_upload_counts()',
               'public.held_upload_history(uuid)',
               'public.held_upload_claim(uuid, text, uuid)',
               'public.held_upload_mark_released(uuid, uuid, uuid)',
               'public.held_upload_mark_removed(uuid, uuid, uuid)',
               'public.held_upload_abandon(uuid, uuid, uuid, text)',
               'public.held_upload_purge_claim(integer)',
               'public.held_upload_purge_confirm(uuid, uuid[])',
               'public.held_upload_unheld(text[])']::regprocedure[];
$$;
create function pg_temp.api_calls() returns text[] language sql immutable as $$
  select array['select public.held_upload_record(null, null, null, null, null, null, null, null)',
               'select public.held_upload_list()',
               'select public.held_upload_counts()',
               'select public.held_upload_history(null)',
               'select public.held_upload_claim(null, null, null)',
               'select public.held_upload_mark_released(null, null, null)',
               'select public.held_upload_mark_removed(null, null, null)',
               'select public.held_upload_abandon(null, null, null, null)',
               'select public.held_upload_purge_claim()',
               'select public.held_upload_purge_confirm(null, null)',
               'select public.held_upload_unheld(null)'];
$$;
create function pg_temp.private() returns regprocedure[] language sql stable as $$
  select array['public._held_upload_limits()', 'public._held_upload_bucket_of(text)',
               'public._held_upload_key_ok(text, text)',
               'public._held_upload_purge_why(timestamptz, uuid, uuid, text, timestamptz)',
               'public._held_upload_event_detail_ok(text, jsonb)',
               'public._held_upload_view(public.held_uploads, timestamptz)',
               'public._held_upload_close(uuid, uuid, uuid, text)',
               'public._held_uploads_guard()', 'public._held_upload_events_guard()',
               'public._held_upload_refuse_truncate()']::regprocedure[];
$$;
-- Each call as p_role, undone.
create function pg_temp.each_as(p_role text) returns text[] language plpgsql as $$
declare
  v text[] := '{}';
  c text;
begin
  foreach c in array pg_temp.api_calls() loop
    v := v || pg_temp.try_as(p_role, null, c);
  end loop;
  return v;
end;
$$;
-- Each call as p_role after its EXECUTE was granted to p_role, undone: what the body says.
create function pg_temp.slipped(p_role text) returns text[] language plpgsql as $$
declare
  v text[] := '{}';
  i integer;
  s text;
  h text;
  v_call text;
  v_fn text;
begin
  for i in 1 .. cardinality(pg_temp.api()) loop
    v_call := (pg_temp.api_calls())[i];
    v_fn := (pg_temp.api())[i]::text;
    begin
      execute format('grant execute on function %s to %I', v_fn, p_role);
      perform set_config('request.jwt.claims', json_build_object('sub', 'a0483000-0000-0000-0000-0000000000d1', 'role', p_role)::text, true);
      execute format('set local role %I', p_role);
      execute v_call;
      v := v || 'no error'::text;
      raise exception 'pg_temp.slipped: undone';
    exception when others then
      get stacked diagnostics s = returned_sqlstate, h = pg_exception_hint;
      if sqlerrm <> 'pg_temp.slipped: undone' then
        v := v || (s || coalesce('|' || nullif(h, ''), ''));
      end if;
    end;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
-- INV-25's names if EXECUTE on the eleven reached authenticated (undone).
create function pg_temp.inv25_if_granted() returns text language plpgsql as $$
declare
  v text;
  i integer;
begin
  begin
    for i in 1 .. cardinality(pg_temp.api()) loop
      execute format('grant execute on function %s to authenticated', (pg_temp.api())[i]::text);
    end loop;
    v := pg_temp.inv25_names();
    raise exception 'pg_temp.inv25_if_granted: undone';
  exception when others then
    if sqlerrm <> 'pg_temp.inv25_if_granted: undone' then
      return 'raised:' || sqlstate;
    end if;
  end;
  return v;
end;
$$;
-- This transaction's advisory locks on the two keys, and after a statement (undone). The keys are written as
-- sums: the preflight replayed below refuses any function whose source names them, temporary ones included.
create function pg_temp.adv() returns text language sql as $$
  select 'record:' || count(*) filter (where l.objid = 4830000 + 1) || ' purge:' || count(*) filter (where l.objid = 4830000 + 2)
    from pg_locks l
   where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.classid = 0 and l.objsubid = 1;
$$;
create function pg_temp.adv_after(p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  begin
    execute p_sql;
    v := pg_temp.adv();
    raise exception 'pg_temp.adv_after: undone';
  exception when others then
    if sqlerrm <> 'pg_temp.adv_after: undone' then
      return 'raised:' || sqlstate;
    end if;
  end;
  return v;
end;
$$;
-- The migration's own statements, as the CLI recorded them, by the tag of their DO block.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'held_uploads' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'held_uploads' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
-- The first or the last statement the CLI recorded for the file, without its comments and its final semicolon
-- (the closing ROLLBACK block is comments only, so it is no statement).
create function pg_temp.mig_first_last(p_first boolean) returns text language sql stable as $$
  select t.st
    from (select btrim(regexp_replace(regexp_replace(st, '--[^\n]*', '', 'g'), ';\s*$', ''), E' \n\t') as st, o
            from supabase_migrations.schema_migrations m,
                 unnest(m.statements) with ordinality u(st, o)
           where m.name = 'held_uploads') t
   where t.st <> ''
   order by case when p_first then t.o else -t.o end
   limit 1
$$;
-- The locks the recorded prelude adds on organizations, user_profiles and storage.buckets (undone).
-- The prelude takes its locks NOWAIT with a bounded number of tries, so on a busy test database (other
-- test files running at the same time) it can give up with 55P03, which says nothing about the locks it
-- takes. Only that answer is tried again, up to 20 more times with a short pause; any other answer, and a
-- 55P03 on the last try, is returned as before.
create function pg_temp.prelude_locks() returns text language plpgsql as $$
declare
  v_sql text := pg_temp.mig('$held_uploads_lock$');
  v_before text[];
  v_after text[];
  v_try integer := 0;
begin
  if v_sql = '' then
    return 'missing';
  end if;
  select coalesce(array_agg(c.relname || ':' || l.mode), '{}') into v_before
    from pg_locks l join pg_class c on c.oid = l.relation
   where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
     and c.oid in ('public.organizations'::regclass, 'public.user_profiles'::regclass, 'storage.buckets'::regclass);
  loop
    v_try := v_try + 1;
    begin
      execute v_sql;
      select coalesce(array_agg(c.relname || ':' || l.mode), '{}') into v_after
        from pg_locks l join pg_class c on c.oid = l.relation
       where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
         and c.oid in ('public.organizations'::regclass, 'public.user_profiles'::regclass, 'storage.buckets'::regclass);
      raise exception 'pg_temp.prelude_locks: undone';
    exception when others then
      if sqlerrm = 'pg_temp.prelude_locks: undone' then
        exit;
      elsif sqlstate = '55P03' and v_try <= 20 then
        perform pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.2);
      else
        return 'raised:' || sqlstate;
      end if;
    end;
  end loop;
  return (select string_agg(x, ', ' order by x collate "C") from unnest(v_after) x where x <> all (v_before));
end;
$$;
-- The migration's preflight run again after p_prep, ALWAYS undone: 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_pre(p_prep text) returns text language plpgsql as $$
declare
  v_state text;
  v_msg text;
  v_hint text;
  v_pre text := pg_temp.mig('$held_uploads_preflight$');
begin
  if v_pre = '' then
    return 'missing';
  end if;
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute v_pre;
    raise exception using errcode = 'XX483', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX483' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || v_msg;
end;
$$;
-- Everything the migration made, dropped (the ROLLBACK block's drops, and its bucket row with any object in it).
create function pg_temp.drops() returns text language sql immutable as $$
  select $d$
    drop function public.held_upload_unheld(text[]);
    drop function public.held_upload_purge_confirm(uuid, uuid[]);
    drop function public.held_upload_purge_claim(integer);
    drop function public.held_upload_abandon(uuid, uuid, uuid, text);
    drop function public.held_upload_mark_removed(uuid, uuid, uuid);
    drop function public.held_upload_mark_released(uuid, uuid, uuid);
    drop function public._held_upload_close(uuid, uuid, uuid, text);
    drop function public.held_upload_claim(uuid, text, uuid);
    drop function public.held_upload_history(uuid);
    drop function public.held_upload_counts();
    drop function public.held_upload_list(text, integer, text);
    drop function public.held_upload_record(uuid, text, text, bigint, text, uuid, text, text);
    drop function public._held_upload_view(public.held_uploads, timestamptz);
    drop table public.held_upload_refusals;
    drop table public.held_upload_events;
    drop table public.held_uploads;
    drop function public._held_upload_refuse_truncate();
    drop function public._held_upload_events_guard();
    drop function public._held_uploads_guard();
    drop function public._held_upload_event_detail_ok(text, jsonb);
    drop function public._held_upload_purge_why(timestamptz, uuid, uuid, text, timestamptz);
    drop function public._held_upload_key_ok(text, text);
    drop function public._held_upload_bucket_of(text);
    drop function public._held_upload_limits();
    set local storage.allow_delete_query = 'true';
    delete from storage.objects where bucket_id = 'held-uploads';
    delete from storage.buckets where id = 'held-uploads';
  $d$;
$$;

-- ── 1. Shape ─────────────────────────────────────────────────────────────────
select is(
  pg_temp.columns_of('public.held_uploads'),
  array['id:uuid:true:gen_random_uuid()', 'organization_id:uuid:false:-', 'surface:text:true:-', 'kind:text:true:-',
        'size_bytes:bigint:true:-', 'reason:text:true:-', 'uploaded_by:uuid:false:-',
        'held_at:timestamp with time zone:true:now()', 'object_ref:text:true:-', 'original_bucket:text:true:-',
        'original_key:text:false:-', 'state:text:true:''held''::text', 'closed_at:timestamp with time zone:false:-',
        'closed_by:uuid:false:-', 'expired_why:text:false:-', 'claim_id:uuid:false:-', 'claim_action:text:false:-',
        'claimed_at:timestamp with time zone:false:-'],
  '0483/4: held_uploads has exactly its designed columns (no file name, no bytes of the file)');
select is(
  pg_temp.columns_of('public.held_upload_events'),
  array['id:uuid:true:gen_random_uuid()', 'held_upload_id:uuid:true:-', 'event:text:true:-', 'actor_user_id:uuid:false:-',
        'happened_at:timestamp with time zone:true:now()', 'detail:jsonb:true:''{}''::jsonb'],
  '0483/5: held_upload_events has exactly its designed columns');
select is(
  pg_temp.columns_of('public.held_upload_refusals'),
  array['organization_id:uuid:true:-', 'day:date:true:-', 'reason:text:true:-', 'refused:bigint:true:-',
        'last_refused_at:timestamp with time zone:true:-'],
  '0483/6: held_upload_refusals has exactly its designed columns');
select is(
  (select array_agg(c.relname || '.' || co.conname || ':' || co.contype::text order by c.relname collate "C", co.conname collate "C")
     from pg_constraint co join pg_class c on c.oid = co.conrelid
    where co.conrelid in ('public.held_uploads'::regclass, 'public.held_upload_events'::regclass, 'public.held_upload_refusals'::regclass)),
  array['held_upload_events.held_upload_events_actor:c', 'held_upload_events.held_upload_events_actor_user_id_fkey:f',
        'held_upload_events.held_upload_events_detail:c', 'held_upload_events.held_upload_events_event:c',
        'held_upload_events.held_upload_events_held_upload_id_fkey:f', 'held_upload_events.held_upload_events_pkey:p',
        'held_upload_refusals.held_upload_refusals_organization_id_fkey:f', 'held_upload_refusals.held_upload_refusals_pkey:p',
        'held_upload_refusals.held_upload_refusals_reason:c', 'held_upload_refusals.held_upload_refusals_refused:c',
        'held_uploads.held_uploads_claim:c', 'held_uploads.held_uploads_closed:c', 'held_uploads.held_uploads_closed_by_fkey:f',
        'held_uploads.held_uploads_kind:c', 'held_uploads.held_uploads_object_ref:c',
        'held_uploads.held_uploads_organization_id_fkey:f', 'held_uploads.held_uploads_original_bucket:c',
        'held_uploads.held_uploads_original_key:c', 'held_uploads.held_uploads_original_key_floor:c',
        'held_uploads.held_uploads_pkey:p', 'held_uploads.held_uploads_reason:c', 'held_uploads.held_uploads_size:c',
        'held_uploads.held_uploads_state:c', 'held_uploads.held_uploads_surface:c', 'held_uploads.held_uploads_uploaded_by_fkey:f'],
  '0483/7: the three tables have exactly their designed keys and checks');
select is(
  (select array_agg(co.conname || ':' || (select r.relname from pg_class r where r.oid = co.confrelid) || ':' || co.confdeltype::text
                    order by co.conname collate "C")
     from pg_constraint co
    where co.contype = 'f'
      and co.conrelid in ('public.held_uploads'::regclass, 'public.held_upload_events'::regclass, 'public.held_upload_refusals'::regclass)),
  array['held_upload_events_actor_user_id_fkey:user_profiles:n', 'held_upload_events_held_upload_id_fkey:held_uploads:a',
        'held_upload_refusals_organization_id_fkey:organizations:c', 'held_uploads_closed_by_fkey:user_profiles:n',
        'held_uploads_organization_id_fkey:organizations:n', 'held_uploads_uploaded_by_fkey:user_profiles:n'],
  '0483/8: deleting an account empties its person columns, deleting an organization empties its held files'' organization and deletes its refusal counts, and a held file is never deleted from under its history');
select is(
  (select array_agg(i.indexname || ':' || case when i.indexdef like 'CREATE UNIQUE%' then 'unique ' else '' end
                    || regexp_replace(i.indexdef, '^.* USING ', '') order by i.indexname collate "C")
     from pg_indexes i
    where i.schemaname = 'public' and i.tablename in ('held_uploads', 'held_upload_events', 'held_upload_refusals')),
  array['held_upload_events_actor_idx:btree (actor_user_id) WHERE (actor_user_id IS NOT NULL)',
        'held_upload_events_held_upload_idx:btree (held_upload_id, happened_at DESC, id DESC)',
        'held_upload_events_pkey:unique btree (id)',
        'held_upload_refusals_day_idx:btree (day)',
        'held_upload_refusals_pkey:unique btree (organization_id, day, reason)',
        'held_uploads_closed_at_idx:btree (closed_at) WHERE (state <> ''held''::text)',
        'held_uploads_closed_by_idx:btree (closed_by) WHERE (closed_by IS NOT NULL)',
        'held_uploads_held_at_idx:btree (held_at DESC, id DESC)',
        'held_uploads_held_idx:btree (held_at DESC, id DESC) WHERE (state = ''held''::text)',
        'held_uploads_one_held_object:unique btree (object_ref) WHERE (state = ''held''::text)',
        'held_uploads_organization_idx:btree (organization_id) WHERE (organization_id IS NOT NULL)',
        'held_uploads_pkey:unique btree (id)',
        'held_uploads_uploaded_by_idx:btree (uploaded_by) WHERE (uploaded_by IS NOT NULL)'],
  '0483/9: the indexes: one held row per object, the list''s order, the closes'' time, and every foreign key''s own column');
select is(
  (select array_agg(c.relname || '.' || t.tgname || ':' || p.proname order by c.relname collate "C", t.tgname collate "C")
     from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
    where not t.tgisinternal
      and t.tgrelid in ('public.held_uploads'::regclass, 'public.held_upload_events'::regclass, 'public.held_upload_refusals'::regclass)),
  array['held_upload_events.held_upload_events_guard:_held_upload_events_guard',
        'held_upload_events.held_upload_events_no_truncate:_held_upload_refuse_truncate',
        'held_uploads.held_uploads_guard:_held_uploads_guard',
        'held_uploads.held_uploads_no_truncate:_held_upload_refuse_truncate'],
  '0483/10: the guards and the TRUNCATE refusals are the only triggers of their own');
select is(
  (select count(*)::text || ' ' || bool_and(t.tgisinternal)::text
     from pg_trigger t
    where t.tgrelid in ('public.organizations'::regclass, 'public.user_profiles'::regclass)
      and t.tgconstrrelid in ('public.held_uploads'::regclass, 'public.held_upload_events'::regclass, 'public.held_upload_refusals'::regclass)),
  '10 true',
  '0483/11: on the existing tables, only the five foreign keys'' internal triggers (two each) were added');
select is(
  (select array_agg(c.relname || ':' || c.relrowsecurity || ':' || c.relforcerowsecurity order by c.relname collate "C")
     from pg_class c
    where c.oid in ('public.held_uploads'::regclass, 'public.held_upload_events'::regclass, 'public.held_upload_refusals'::regclass))
  || array[(select count(*)::text from pg_policies p
             where p.schemaname = 'public' and p.tablename in ('held_uploads', 'held_upload_events', 'held_upload_refusals'))],
  array['held_upload_events:true:false', 'held_upload_refusals:true:false', 'held_uploads:true:false', '0'],
  '0483/12: RLS is on for the three tables and no policy is written for them');

-- ── 2. Privileges ────────────────────────────────────────────────────────────
select is(
  array[array_to_string(pg_temp.table_grants('public.held_uploads'), ','),
        array_to_string(pg_temp.table_grants('public.held_upload_events'), ','),
        array_to_string(pg_temp.table_grants('public.held_upload_refusals'), ',')],
  array['', '', ''],
  '0483/13: no role but the owner holds any privilege on the three tables (PUBLIC, anon, authenticated, service_role: none)');
select is(
  array[pg_temp.try_as('anon', null, 'select 1 from public.held_uploads limit 1'),
        pg_temp.try_as('anon', null, 'select 1 from public.held_upload_events limit 1'),
        pg_temp.try_as('anon', null, 'select 1 from public.held_upload_refusals limit 1'),
        pg_temp.try_as('anon', null, 'insert into public.held_upload_refusals (organization_id, day, reason, refused, last_refused_at) values (''a0483000-0000-0000-0000-0000000000a1'', current_date, ''too_large'', 1, now())')],
  array['42501', '42501', '42501', '42501'],
  '0483/14: anon can neither read nor write any of them');
select is(
  array[pg_temp.try_as('authenticated', :upA, 'select 1 from public.held_uploads limit 1'),
        pg_temp.try_as('authenticated', :upA, 'select 1 from public.held_upload_events limit 1'),
        pg_temp.try_as('authenticated', :upA, 'select 1 from public.held_upload_refusals limit 1'),
        pg_temp.try_as('authenticated', :upA, 'update public.held_uploads set state = state'),
        pg_temp.try_as('authenticated', :upA, 'delete from public.held_upload_events')],
  array['42501', '42501', '42501', '42501', '42501'],
  '0483/15: authenticated can neither read nor write any of them');
select is(
  array[pg_temp.try_as('service_role', null, 'select 1 from public.held_uploads limit 1'),
        pg_temp.try_as('service_role', null, 'select 1 from public.held_upload_events limit 1'),
        pg_temp.try_as('service_role', null, 'select 1 from public.held_upload_refusals limit 1'),
        pg_temp.try_as('service_role', null, 'insert into public.held_uploads (organization_id) values (null)'),
        pg_temp.try_as('service_role', null, 'update public.held_uploads set state = state'),
        pg_temp.try_as('service_role', null, 'delete from public.held_upload_events'),
        pg_temp.try_as('service_role', null, 'truncate public.held_upload_refusals')],
  array['42501', '42501', '42501', '42501', '42501', '42501', '42501'],
  '0483/16: service_role reaches the tables only through the functions (it bypasses row security, so the missing grant is what keeps it out)');
select is(
  (select array_agg(array_to_string(pg_temp.grants_of(f), ',') order by o) from unnest(pg_temp.api()) with ordinality u(f, o)),
  array_fill('service_role:EXECUTE'::text, array[11]),
  '0483/17: each of the eleven functions is EXECUTE to service_role and to nobody else (not PUBLIC, anon or authenticated)');
select is(
  (select array_agg(array_to_string(pg_temp.grants_of(f), ',') order by o) from unnest(pg_temp.private()) with ordinality u(f, o)),
  array_fill(''::text, array[10]),
  '0483/18: the private helpers and the trigger functions are EXECUTE to nobody but their owner');
select is(
  (select count(*)::text || ' ' || count(*) filter (where p.prosecdef)::text || ' ' ||
          count(*) filter (where not ('search_path=""' = any (coalesce(p.proconfig, '{}'))))::text
     from pg_proc p where pg_temp.is_ours(p.oid)) || ' ' ||
  (select bool_and(p.prosecdef)::text from unnest(pg_temp.api()) f join pg_proc p on p.oid = f) || ' ' ||
  (select bool_or(p.prosecdef)::text from unnest(pg_temp.private()) f join pg_proc p on p.oid = f),
  '21 11 0 true false',
  '0483/19: twenty-one functions in all; the eleven are SECURITY DEFINER and the rest are not; every one pins an empty search_path');
select is(
  pg_temp.each_as('anon'),
  array_fill('42501'::text, array[11]),
  '0483/20: anon may execute none of the eleven');
select is(
  pg_temp.each_as('authenticated'),
  array_fill('42501'::text, array[11]),
  '0483/21: authenticated may execute none of the eleven');
select is(
  pg_temp.each_as('service_role'),
  array_fill('ok'::text, array[11]),
  '0483/22: service_role may execute every one of the eleven (each answers, none raises for an argument)');
select is(
  pg_temp.slipped('authenticated'),
  array_fill('42501|held_uploads_not_allowed'::text, array[11]),
  '0483/23: a grant that slipped to authenticated is refused in each body (the second lock)');
select is(
  pg_temp.slipped('anon'),
  array_fill('42501|held_uploads_not_allowed'::text, array[11]),
  '0483/24: a grant that slipped to anon is refused in each body too');
select is(pg_temp.inv25_names(), '', '0483/25: INV-25 names none of them as they are');
select is(
  pg_temp.inv25_if_granted(),
  'held_upload_abandon, held_upload_claim, held_upload_counts, held_upload_history, held_upload_list, held_upload_mark_released, held_upload_mark_removed, held_upload_purge_claim, held_upload_purge_confirm, held_upload_record, held_upload_unheld',
  '0483/26: if EXECUTE ever reached authenticated, INV-25 would name every one of the eleven (no body names a gate: the grant is the gate)');

-- ── 3. The limits, the surfaces and the history's words ──────────────────────
select is(
  public._held_upload_limits(),
  '{"max_object_bytes": 26214400, "uploader_rows": 20, "uploader_bytes": 104857600, "organization_rows": 100,
    "organization_bytes": 524288000, "global_rows": 2000, "global_bytes": 5368709120, "keep_days": 30,
    "claim_minutes": 15, "refusal_days": 90}'::jsonb,
  '0483/27: the limits: 25 MiB an object; 20 files and 100 MiB an account; 100 files and 500 MiB an organization; 2,000 files and 5 GiB in all; 30 days; a 15-minute claim; refusal counts kept 90 days');
select is(
  array[(select file_size_limit::text from storage.buckets where id = 'held-uploads'),
        public._held_upload_limits() ->> 'max_object_bytes',
        (select substring(pg_get_constraintdef(oid) from '[0-9]{6,}') from pg_constraint where conname = 'held_uploads_size')],
  array['26214400', '26214400', '26214400'],
  '0483/28: the bucket''s own limit, the limits'' max_object_bytes and the size check agree');
select is(
  (select array_agg(s || ':' || coalesce(public._held_upload_bucket_of(s), 'none') order by o)
     from unnest(array['item_photo', 'item_photo_thumb', 'avatar', 'org_logo', 'support_screenshot', 'maintenance_photo',
                       'exception_evidence', 'procedure_video', 'procedure_poster', 'po_import_file', 'po_attachment',
                       'order_attachment', 'book_cover', 'po_scan', 'cycle_count_scan', 'size_count_scan',
                       'size_count_training', 'identify_photo', 'isbn_file', 'order_signature', null]) with ordinality u(s, o)
    where s is not null) || array[coalesce(public._held_upload_bucket_of(null), 'none')],
  array['item_photo:item-images', 'item_photo_thumb:item-images', 'avatar:user-avatars', 'org_logo:org-logos',
        'support_screenshot:support-attachments', 'maintenance_photo:maintenance-photos',
        'exception_evidence:exception-evidence', 'procedure_video:procedure-videos', 'procedure_poster:procedure-videos',
        'po_import_file:po-imports', 'po_attachment:po-attachments', 'order_attachment:order-attachments',
        'book_cover:none', 'po_scan:none', 'cycle_count_scan:none', 'size_count_scan:none', 'size_count_training:none',
        'identify_photo:none', 'isbn_file:none', 'order_signature:none', 'none'],
  '0483/29: the twelve stored surfaces map to their buckets; a surface refused before anything is stored is not a surface here');
select is(
  array[public._held_upload_key_ok('item_photo', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)),
        public._held_upload_key_ok('item_photo', 'a0483000-0000-0000-0000-0000000000a1/items/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.heif'),
        public._held_upload_key_ok('item_photo_thumb', 'a0483000-0000-0000-0000-0000000000a1/items/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '-thumb.webp'),
        public._held_upload_key_ok('maintenance_photo', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.jpg'),
        public._held_upload_key_ok('exception_evidence', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.webp'),
        public._held_upload_key_ok('procedure_video', pg_temp.vk('a0483000-0000-0000-0000-0000000000a1', 1)),
        public._held_upload_key_ok('procedure_poster', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.poster.jpg'),
        public._held_upload_key_ok('po_import_file', 'a0483000-0000-0000-0000-0000000000a1/po-imports/' || pg_temp.x(1) || '.csv'),
        public._held_upload_key_ok('po_import_file', 'a0483000-0000-0000-0000-0000000000a1/po-imports/' || pg_temp.oref(1) || '.pdf'),
        public._held_upload_key_ok('po_attachment', pg_temp.pk('a0483000-0000-0000-0000-0000000000a1', 1)),
        public._held_upload_key_ok('order_attachment', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '/' || pg_temp.x(2)),
        public._held_upload_key_ok('order_attachment', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.heic')],
  array_fill(true, array[12]),
  '0483/30: each strict form is accepted: lowercase uuids, fixed words, an extension from the list');
select is(
  array[public._held_upload_key_ok('item_photo', 'a0483000-0000-0000-0000-0000000000a1/items/' || pg_temp.x(1) || '/invoice-final.png'),
        public._held_upload_key_ok('item_photo', upper(pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1))),
        public._held_upload_key_ok('item_photo', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1) || '.exe'),
        public._held_upload_key_ok('item_photo', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1) || E'\n'),
        public._held_upload_key_ok('item_photo', 'a0483000-0000-0000-0000-0000000000a1/items/' || pg_temp.x(1) || '/sub/' || pg_temp.x(2) || '.png'),
        public._held_upload_key_ok('item_photo', 'a0483000-0000-0000-0000-0000000000a1/items/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.exe'),
        public._held_upload_key_ok('po_attachment', 'a0483000-0000-0000-0000-0000000000a1/../' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.pdf'),
        public._held_upload_key_ok('po_attachment', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '%2e.pdf'),
        public._held_upload_key_ok('order_attachment', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.docx'),
        public._held_upload_key_ok('maintenance_photo', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.heic'),
        public._held_upload_key_ok('procedure_poster', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '/' || pg_temp.x(2) || '.poster.png'),
        public._held_upload_key_ok('po_import_file', 'a0483000-0000-0000-0000-0000000000a1/imports/' || pg_temp.x(1) || '.pdf'),
        public._held_upload_key_ok('avatar', 'a0483000-0000-0000-0000-0000000000d1/' || pg_temp.x(1) || '.png'),
        public._held_upload_key_ok('org_logo', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '.png'),
        public._held_upload_key_ok('support_screenshot', 'a0483000-0000-0000-0000-0000000000d1/' || pg_temp.x(1) || '.png'),
        public._held_upload_key_ok('po_scan', pg_temp.pk('a0483000-0000-0000-0000-0000000000a1', 1)),
        public._held_upload_key_ok('item_photo', null)],
  array_fill(false, array[17]),
  '0483/31: anything else is refused: a name, capitals, a second extension, a line end, another folder or extension, "..", "%", an avatar, a logo or a screenshot at all, not a surface');
select is(
  array[public._held_upload_purge_why(now() - interval '30 days', :orgA, :upA, 'po_attachment', now()),
        public._held_upload_purge_why(now() - interval '30 days' + interval '1 microsecond', :orgA, :upA, 'po_attachment', now()),
        public._held_upload_purge_why(now(), null, :upA, 'po_attachment', now()),
        public._held_upload_purge_why(now(), :orgA, null, 'avatar', now()),
        public._held_upload_purge_why(now(), :orgA, null, 'support_screenshot', now()),
        public._held_upload_purge_why(now(), :orgA, null, 'item_photo', now()),
        public._held_upload_purge_why(now() - interval '40 days', null, null, 'avatar', now())],
  array['retention', null, 'organization_deleted', 'account_deleted', 'account_deleted', null, 'organization_deleted'],
  '0483/32: due after 30 days to the microsecond, at once after the organization''s deletion, and at once after the account''s deletion for its own avatar or screenshot only');
select is(
  array[public._held_upload_event_detail_ok('held', '{}'), public._held_upload_event_detail_ok('held', '{"x": 1}'),
        public._held_upload_event_detail_ok('expired', '{"why": "retention"}'),
        public._held_upload_event_detail_ok('expired', '{"why": "other"}'),
        public._held_upload_event_detail_ok('expired', '{"why": "retention", "x": 1}'),
        public._held_upload_event_detail_ok('abandoned', '{"action": "release", "why": "check_refused"}'),
        public._held_upload_event_detail_ok('abandoned', '{"action": "remove", "why": "check_refused"}'),
        public._held_upload_event_detail_ok('abandoned', '{"action": "remove", "why": "cancelled"}'),
        public._held_upload_event_detail_ok('abandoned', '{"action": "purge", "why": "cancelled"}'),
        public._held_upload_event_detail_ok('nope', '{}'), public._held_upload_event_detail_ok('held', null),
        public._held_upload_event_detail_ok('held', '[]')],
  array[true, false, true, false, false, true, false, true, false, false, false, false],
  '0483/33: a history row''s detail holds exactly its event''s keys and words');

-- ── 4. The advisory locks and the lock prelude ───────────────────────────────
-- Before anything here records: each lock is read inside the statement that takes it, then undone.
select is(
  array[pg_temp.adv(),
        pg_temp.adv_after(format('select public.held_upload_record(%L, ''po_scan'', ''pdf'', 10, ''upload_wrong_type'', %L, %L)', :orgA, :upA, pg_temp.oref(1))),
        pg_temp.adv_after('select public.held_upload_list()'),
        pg_temp.adv_after('select public.held_upload_counts()'),
        pg_temp.adv_after(format('select public.held_upload_record(%L, ''po_attachment'', ''pdf'', 10, ''upload_wrong_type'', %L, %L)', :orgA, :upA, pg_temp.oref(1))),
        pg_temp.adv_after(format('select public.held_upload_record(%L, ''po_attachment'', ''pdf'', 26214401, ''upload_wrong_type'', %L, %L)', :orgA, :upA, pg_temp.oref(1))),
        pg_temp.adv_after('select public.held_upload_purge_claim()'),
        pg_temp.adv_after(format('select public.held_upload_claim(%L, ''remove'', %L)', pg_temp.x(999), :adm1))],
  array['record:0 purge:0', 'record:0 purge:0', 'record:0 purge:0', 'record:0 purge:0', 'record:1 purge:0',
        'record:0 purge:0', 'record:0 purge:1', 'record:0 purge:0'],
  '0483/34: a hold takes advisory lock 4830001 (and a refusal of its arguments or a file too large takes none), the purge claim takes 4830002, the reads and the claim take neither');
select is(
  pg_temp.mig_count('$held_uploads_lock$')::text || ' ' || pg_temp.prelude_locks(),
  '1 buckets:RowExclusiveLock, organizations:ShareRowExclusiveLock, user_profiles:ShareRowExclusiveLock',
  '0483/35: the recorded prelude takes exactly SHARE ROW EXCLUSIVE on organizations and user_profiles and ROW EXCLUSIVE on storage.buckets');

-- ── 5. The bucket ────────────────────────────────────────────────────────────
select is(
  (select array[b.name, b.public::text, b.file_size_limit::text, array_to_string(b.allowed_mime_types, ',')]
     from storage.buckets b where b.id = 'held-uploads'),
  array['held-uploads', 'false', '26214400', 'application/octet-stream'],
  '0483/36: the bucket held-uploads is private, 25 MiB an object, declared application/octet-stream only');
select is(
  (select count(*)::integer from pg_policies p
    where p.schemaname = 'storage'
      and (p.tablename = 'buckets'
           or strpos(coalesce(p.qual, '') || coalesce(p.with_check, ''), 'held-uploads') > 0)),
  0,
  '0483/37: no storage policy names the bucket, and storage.buckets has none');
insert into storage.objects (bucket_id, name) values ('held-uploads', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(7));
select is(
  array[pg_temp.as_(:upA, $$select to_jsonb(count(*)) from storage.objects where bucket_id = 'held-uploads'$$, 'authenticated') #>> '{}',
        pg_temp.as_(:upA, $$with u as (update storage.objects set name = name where bucket_id = 'held-uploads' returning 1) select to_jsonb(count(*)) from u$$, 'authenticated') #>> '{}',
        pg_temp.try_as('authenticated', :upA, format('insert into storage.objects (bucket_id, name) values (''held-uploads'', %L)', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(8))),
        pg_temp.try_as('authenticated', :upA, format('insert into storage.objects (bucket_id, name) values (''held-uploads'', %L)', 'a0483000-0000-0000-0000-0000000000d1/' || pg_temp.x(8))),
        pg_temp.as_(null, $$select to_jsonb(count(*)) from storage.objects where bucket_id = 'held-uploads'$$, 'anon') #>> '{}',
        pg_temp.try_as('anon', null, format('insert into storage.objects (bucket_id, name) values (''held-uploads'', %L)', pg_temp.x(8))),
        pg_temp.svc($$select to_jsonb(count(*)) from storage.objects where bucket_id = 'held-uploads'$$) #>> '{}'],
  array['0', '0', '42501', '42501', '0', '42501', '1'],
  '0483/38: an object in the bucket is invisible and unwritable to a member, even under their own organization''s or account''s folder, and to anon; the server sees it');

-- ── 6. The hold ──────────────────────────────────────────────────────────────
select is(
  array[pg_temp.word(pg_temp.rec(null, 'item_photo', 10, :upA, pg_temp.oref(1))),
        pg_temp.word(pg_temp.rec(:orgA, 'book_cover', 10, :upA, pg_temp.oref(1))),
        pg_temp.word(pg_temp.rec(:orgA, 'po_scan', 10, :upA, pg_temp.oref(1))),
        pg_temp.word(pg_temp.rec(:orgA, 'order_signature', 10, :upA, pg_temp.oref(1))),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, pg_temp.oref(1), null, 'exe')),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, pg_temp.oref(1), null, 'png', 'upload_refused_in_use')),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, pg_temp.oref(1), null, 'png', 'upload_too_large')),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 0, :upA, pg_temp.oref(1))),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', null, :upA, pg_temp.oref(1))),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, 'abc')),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, upper(pg_temp.oref(1)))),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, null, pg_temp.oref(1))),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, pg_temp.oref(1), 'a0483000-0000-0000-0000-0000000000a1/items/' || pg_temp.x(1) || '/invoice-final.png')),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000b1', 1)), pg_temp.ik('a0483000-0000-0000-0000-0000000000b1', 1))),
        pg_temp.word(pg_temp.rec(:orgA, 'avatar', 10, :upA, pg_temp.oref(1), 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(1) || '.png')),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, pg_temp.oref(1), upper(pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)))),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, pg_temp.oref(1), 'a0483000-0000-0000-0000-0000000000a1/items/../' || pg_temp.x(1) || '.png')),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, :upA, pg_temp.oref(1), pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1))),
        pg_temp.word(pg_temp.rec(pg_temp.x(900)::uuid, 'item_photo', 10, :upA, pg_temp.oref(1))),
        pg_temp.word(pg_temp.rec(:orgA, 'item_photo', 10, pg_temp.x(901)::uuid, pg_temp.oref(1)))],
  array['no_organization', 'not_a_surface', 'not_a_surface', 'not_a_surface', 'not_a_kind', 'not_a_reason', 'not_a_reason',
        'not_a_size', 'not_a_size', 'not_an_object_ref', 'not_an_object_ref', 'no_uploader', 'not_a_key', 'not_a_key',
        'not_a_key', 'not_a_key', 'not_a_key', 'not_an_object_ref', 'unknown_organization', 'unknown_uploader'],
  '0483/39: the hold refuses each argument it will not take with its word: no organization, a surface refused before storing, a kind, a verdict that keeps the object, a size, a reference, no uploader, a key not in its strict form or of another organization, a key on a remove-only surface, a reference not of the key, an unknown organization or account');
select is(
  array[(select count(*) from public.held_uploads)::integer, (select count(*) from public.held_upload_events)::integer,
        (select count(*) from public.held_upload_refusals)::integer],
  array[0, 0, 0],
  '0483/40: a refused argument writes nothing (no row, no history, no count)');

-- The rows the rest of the file works with.
select pg_temp.put('item1', pg_temp.rec(:orgA, 'item_photo', 2048, :upA,
  pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)), pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)));
select pg_temp.keep('item1', (pg_temp.a('item1') ->> 'id')::uuid);
select is(
  pg_temp.keys_of(pg_temp.a('item1')),
  array['already_held', 'held', 'held_at', 'held_bucket', 'held_key', 'id', 'original_bucket', 'refused', 'releasable'],
  '0483/41: the hold answers exactly its designed keys');
select is(
  (select array[a ->> 'held', a ->> 'already_held', a ->> 'refused', a ->> 'held_bucket', (a ->> 'held_key' = a ->> 'id')::text,
                a ->> 'original_bucket', a ->> 'releasable', ((a ->> 'held_at')::timestamptz = now())::text]
     from (select pg_temp.a('item1') a) s),
  array['true', 'false', null, 'held-uploads', 'true', 'item-images', 'true', 'true'],
  '0483/42: a hold answers where to write the object: the bucket held-uploads, at the row''s own id (a key the server made)');
select is(
  (select array[h.organization_id::text, h.surface, h.kind, h.size_bytes::text, h.reason, h.uploaded_by::text,
                (h.object_ref = pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)))::text,
                h.original_bucket, (h.original_key = pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1))::text, h.state,
                (h.held_at = now())::text, coalesce(h.closed_at::text, 'open'), coalesce(h.claim_id::text, 'unclaimed')]
     from public.held_uploads h where h.id = pg_temp.v('item1')),
  array['a0483000-0000-0000-0000-0000000000a1', 'item_photo', 'pdf', '2048', 'upload_wrong_type',
        'a0483000-0000-0000-0000-0000000000d1', 'true', 'item-images', 'true', 'held', 'true', 'open', 'unclaimed'],
  '0483/43: the row holds what the finalize knew, the strict key and the reference; nothing else');
select is(pg_temp.evs(pg_temp.v('item1')), array['held:-:{}'], '0483/44: the hold is in the history, made by the server (no person)');
select pg_temp.put('item1_again', pg_temp.rec(:orgA, 'item_photo', 2048, :upA,
  pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)), pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)));
select is(
  (select array[a ->> 'held', a ->> 'already_held', (a ->> 'id' = pg_temp.v('item1')::text)::text, a ->> 'held_key']
     from (select pg_temp.a('item1_again') a) s)
  || array[(select count(*)::text from public.held_uploads where object_ref = pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1))),
           (select count(*)::text from public.held_upload_events where held_upload_id = pg_temp.v('item1')),
           (select size_bytes::text from public.held_uploads where id = pg_temp.v('item1')),
           (select count(*)::text from public.held_upload_refusals)],
  array['true', 'true', 'true', pg_temp.v('item1')::text, '1', '1', '2048', '0'],
  '0483/45: the same hold again (a retried or doubled finalize: same path, size, kind, verdict, surface, organization and uploader) answers its row and adds nothing');
-- Another file at the held path: each way it can differ, and one too large (undone, so nothing below moves).
select is(
  pg_temp.undone(
    $p$select pg_temp.put('o_size', pg_temp.rec(pg_temp.v('orgA'), 'item_photo', 2049, pg_temp.v('upA'),
         pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)), pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)));
       select pg_temp.put('o_kind', pg_temp.rec(pg_temp.v('orgA'), 'item_photo', 2048, pg_temp.v('upA'),
         pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)), pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1), 'png'));
       select pg_temp.put('o_reason', pg_temp.rec(pg_temp.v('orgA'), 'item_photo', 2048, pg_temp.v('upA'),
         pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)), pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1), 'pdf', 'upload_hidden_file'));
       select pg_temp.put('o_uploader', pg_temp.rec(pg_temp.v('orgA'), 'item_photo', 2048, pg_temp.v('upB'),
         pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)), pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)));
       select pg_temp.put('o_org', pg_temp.rec(pg_temp.v('orgB'), 'item_photo', 2048, pg_temp.v('upA'),
         pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1))));
       select pg_temp.put('o_surface', pg_temp.rec(pg_temp.v('orgA'), 'item_photo_thumb', 2048, pg_temp.v('upA'),
         pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1))));
       select pg_temp.put('o_too_large', pg_temp.rec(pg_temp.v('orgA'), 'item_photo', 26214401, pg_temp.v('upA'),
         pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)), pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)))$p$,
    $s$select jsonb_build_object(
         'answers', (select jsonb_agg(substr(k, 3) || ':' || pg_temp.word(a) || ':' || (a ->> 'held') || ':' || (a ->> 'already_held')
                                      order by k collate "C") from answers where k like 'o\_%'),
         'row', (select jsonb_build_array(h.size_bytes, h.kind, h.reason, h.surface, h.uploaded_by = pg_temp.v('upA'),
                                          h.organization_id = pg_temp.v('orgA'), h.state)
                   from public.held_uploads h where h.id = pg_temp.v('item1')),
         'rows_at_path', (select count(*) from public.held_uploads
                           where object_ref = pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1))),
         'history', (select count(*) from public.held_upload_events where held_upload_id = pg_temp.v('item1')),
         'refused', (select jsonb_object_agg(substr(o.organization_id::text, 35) || ':' || o.reason, o.refused)
                       from public.held_upload_refusals o))$s$),
  '{"answers": ["kind:held_other:false:false", "org:held_other:false:false", "reason:held_other:false:false",
                "size:held_other:false:false", "surface:held_other:false:false", "too_large:too_large:false:false",
                "uploader:held_other:false:false"],
    "row": [2048, "pdf", "upload_wrong_type", "item_photo", true, true, "held"],
    "rows_at_path": 1, "history": 1,
    "refused": {"a1:held_other": 5, "a1:too_large": 1, "b1:held_other": 1}}'::jsonb,
  '0483/46: another file at a held path (another size, kind, verdict, uploader, organization or surface) is refused held_other and counted; one too large is refused too_large first; the held row is never changed');
-- A 1-byte hold, then a 25 MiB file at the same path: refused, and the bytes counted stay the bytes held.
select is(
  pg_temp.undone(
    format($p$select pg_temp.put('tiny', pg_temp.rec(%L, 'po_attachment', 1, %L, %L));
              select pg_temp.put('big', pg_temp.rec(%L, 'po_attachment', 26214400, %L, %L));
              select pg_temp.put('big_again', pg_temp.rec(%L, 'po_attachment', 26214400, %L, %L))$p$,
           :orgB, :upCap, pg_temp.oref(400), :orgB, :upCap, pg_temp.oref(400), :orgB, :upCap, pg_temp.oref(400)),
    format($s$select jsonb_build_array(
                pg_temp.word(pg_temp.a('tiny')), pg_temp.a('tiny') ->> 'held',
                pg_temp.word(pg_temp.a('big')), pg_temp.a('big') ->> 'already_held',
                pg_temp.word(pg_temp.a('big_again')), pg_temp.a('big_again') ->> 'already_held',
                (select jsonb_agg(h.size_bytes) from public.held_uploads h where h.object_ref = %L),
                (select sum(h.size_bytes) from public.held_uploads h where h.uploaded_by = %L and h.state = 'held'),
                (select o.refused from public.held_upload_refusals o where o.organization_id = %L and o.reason = 'held_other'))$s$,
           pg_temp.oref(400), :upCap, :orgB)),
  '["none", "true", "held_other", "false", "held_other", "false", [1], 1, 2]'::jsonb,
  '0483/47: a 1-byte hold, then a 25 MiB file at the same path: never already_held, the row stays 1 byte, the account''s counted bytes stay exact');

select pg_temp.put('avatar', pg_temp.rec(:orgA, 'avatar', 4096, :upGone, pg_temp.oref(10), null, 'jpeg', 'upload_active_content'));
select pg_temp.put('nokey', pg_temp.rec(:orgB, 'item_photo', 100, :upB, pg_temp.oref(11), null, 'png', 'upload_could_not_check'));
select pg_temp.put('too_large', pg_temp.rec(:orgB, 'po_attachment', 26214401, :upB, pg_temp.oref(12)));
select pg_temp.put('po', pg_temp.rec(:orgA, 'po_attachment', 5000, :upB,
  pg_temp.ref('po-attachments', pg_temp.pk('a0483000-0000-0000-0000-0000000000a1', 20)), pg_temp.pk('a0483000-0000-0000-0000-0000000000a1', 20), 'pdf', 'upload_active_content'));
select pg_temp.put('proc', pg_temp.rec(:orgA, 'procedure_video', 7000, :upB,
  pg_temp.ref('procedure-videos', pg_temp.vk('a0483000-0000-0000-0000-0000000000a1', 30)), pg_temp.vk('a0483000-0000-0000-0000-0000000000a1', 30), 'mp4', 'upload_hidden_file'));
select pg_temp.put('rm', pg_temp.rec(:orgB, 'support_screenshot', 300, :upB, pg_temp.oref(13), null, 'png'));
select pg_temp.put('gone_item', pg_temp.rec(:orgA, 'item_photo', 800, :upGone,
  pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 40)), pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 40), 'heic'));
select pg_temp.put('orgC_rel', pg_temp.rec(:orgC, 'po_import_file', 900, :upB,
  pg_temp.ref('po-imports', 'a0483000-0000-0000-0000-0000000000c1/po-imports/' || pg_temp.x(50) || '.pdf'),
  'a0483000-0000-0000-0000-0000000000c1/po-imports/' || pg_temp.x(50) || '.pdf'));
select pg_temp.put('orgC_plain', pg_temp.rec(:orgC, 'order_attachment', 600, :upGone,
  pg_temp.ref('order-attachments', 'a0483000-0000-0000-0000-0000000000c1/' || pg_temp.x(60) || '/' || pg_temp.x(61)),
  'a0483000-0000-0000-0000-0000000000c1/' || pg_temp.x(60) || '/' || pg_temp.x(61)));
insert into ids select k, (a ->> 'id')::uuid from answers
 where k in ('avatar', 'nokey', 'po', 'proc', 'rm', 'gone_item', 'orgC_rel', 'orgC_plain');
select is(
  (select array_agg(k || ':' || pg_temp.word(a) || ':' || coalesce(a ->> 'releasable', '-') || ':' || coalesce(a ->> 'original_bucket', '-')
                    order by k collate "C")
     from answers where k in ('avatar', 'nokey', 'too_large', 'po', 'proc', 'rm', 'gone_item', 'orgC_rel', 'orgC_plain')),
  array['avatar:none:false:user-avatars', 'gone_item:none:true:item-images', 'nokey:none:false:item-images',
        'orgC_plain:none:true:order-attachments', 'orgC_rel:none:true:po-imports', 'po:none:true:po-attachments',
        'proc:none:true:procedure-videos', 'rm:none:false:support-attachments', 'too_large:too_large:false:-'],
  '0483/48: a strict key makes a file releasable; an avatar, a screenshot or a key not kept can only be removed; over 25 MiB is not held');
select is(
  (select array_agg(o.organization_id || ':' || o.reason || ':' || o.refused || ':' || (o.day = (now() at time zone 'UTC')::date)::text)
     from public.held_upload_refusals o),
  array['a0483000-0000-0000-0000-0000000000b1:too_large:1:true'],
  '0483/49: a file too large is counted by organization, UTC day and reason');

-- The uploader cap: account A fills its twenty places.
create function pg_temp.fill_a() returns integer language plpgsql as $$
declare
  i integer;
  n integer := 0;
  v jsonb;
begin
  for i in 2 .. 20 loop
    v := pg_temp.rec(pg_temp.v('orgA'), 'po_attachment', 1000, pg_temp.v('upA'), pg_temp.oref(100 + i), null, 'docx');
    if (v ->> 'held') = 'true' then
      n := n + 1;
      perform pg_temp.keep('fill' || i, (v ->> 'id')::uuid);
    end if;
  end loop;
  return n;
end;
$$;
select is(pg_temp.fill_a(), 19, '0483/50: an account holds its first twenty files');
select is(
  array[pg_temp.word(pg_temp.rec(:orgA, 'po_attachment', 1000, :upA, pg_temp.oref(200))),
        pg_temp.word(pg_temp.rec(:orgA, 'po_attachment', 1000, :upA, pg_temp.oref(201))),
        pg_temp.word(pg_temp.rec(:orgB, 'po_attachment', 1000, :upA, pg_temp.oref(202))),
        pg_temp.rec(:orgA, 'item_photo', 2048, :upA, pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)),
                    pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 1)) ->> 'already_held'],
  array['uploader_cap', 'uploader_cap', 'uploader_cap', 'true'],
  '0483/51: its 21st file is refused (uploader_cap), in any organization; an object it already holds still answers its row');
select is(
  (select array_agg(o.organization_id || ':' || o.reason || ':' || o.refused order by o.organization_id, o.reason)
     from public.held_upload_refusals o),
  array['a0483000-0000-0000-0000-0000000000a1:uploader_cap:2', 'a0483000-0000-0000-0000-0000000000b1:too_large:1',
        'a0483000-0000-0000-0000-0000000000b1:uploader_cap:1'],
  '0483/52: refusals add to one count a day per organization and reason, never a row each');
select is(
  pg_temp.undone(
    format($p$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket)
              select %L, 'po_attachment', 'pdf', 26214400, 'upload_wrong_type', %L, pg_temp.ref('filler-bytes', g::text), 'po-attachments'
                from generate_series(1, 3) g;
              select public.held_upload_record(%L, 'po_attachment', 'pdf', 26214400, 'upload_wrong_type', %L, %L)$p$,
           :orgB, :upCap, :orgB, :upCap, pg_temp.oref(300)),
    format($s$select jsonb_build_object('held', (select count(*) from public.held_uploads where uploaded_by = %L and state = 'held'),
                                        'next', public.held_upload_record(%L, 'po_attachment', 'pdf', 1, 'upload_wrong_type', %L, %L) ->> 'refused')$s$,
           :upCap, :orgB, :upCap, pg_temp.oref(301))),
  '{"held": 4, "next": "uploader_cap"}'::jsonb,
  '0483/53: an account holds 100 MiB exactly (four files of 25 MiB) and not one byte more');
select is(
  pg_temp.undone(
    format($p$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket)
              select %L, 'po_attachment', 'pdf', 10, 'upload_wrong_type', %L, pg_temp.ref('filler-rows', g::text), 'po-attachments'
                from generate_series(1, 100 - (select count(*) from public.held_uploads where organization_id = %L and state = 'held')) g$p$,
           :orgB, :upB, :orgB),
    format($s$select jsonb_build_array(public.held_upload_record(%L, 'po_attachment', 'pdf', 10, 'upload_wrong_type', %L, %L) ->> 'refused',
                                       public.held_upload_record(%L, 'po_attachment', 'pdf', 10, 'upload_wrong_type', %L, %L) ->> 'refused',
                                       (select count(*) from public.held_uploads where organization_id = %L and state = 'held'))$s$,
           :orgB, :upCap, pg_temp.oref(302), :orgB, :upA, pg_temp.oref(303), :orgB)),
  '["organization_cap", "uploader_cap", 100]'::jsonb,
  '0483/54: an organization holds 100 files and no more (and an account at its own cap is told uploader_cap first)');
select is(
  pg_temp.undone(
    format($p$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket)
              select %L, 'po_attachment', 'pdf', 26214400, 'upload_wrong_type', %L, pg_temp.ref('filler-org-bytes', g::text), 'po-attachments'
                from generate_series(1, 20) g$p$, :orgB, :upB),
    format($s$select to_jsonb(public.held_upload_record(%L, 'po_attachment', 'pdf', 1, 'upload_wrong_type', %L, %L) ->> 'refused')$s$,
           :orgB, :upCap, pg_temp.oref(304))),
  '"organization_cap"'::jsonb,
  '0483/55: an organization holds 500 MiB and not one byte more');
select is(
  pg_temp.undone(
    format($p$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket)
              select %L, 'po_attachment', 'pdf', 1, 'upload_wrong_type', %L, pg_temp.ref('filler-global', g::text), 'po-attachments'
                from generate_series(1, 2000 - (select count(*) from public.held_uploads where state = 'held')) g$p$, :orgB, :upB),
    format($s$select jsonb_build_array(public.held_upload_record(%L, 'po_attachment', 'pdf', 1, 'upload_wrong_type', %L, %L) ->> 'refused',
                                       (select count(*) from public.held_uploads where state = 'held'))$s$,
           :orgA, :upCap, pg_temp.oref(305))),
  '["global_cap", 2000]'::jsonb,
  '0483/56: everything together holds 2,000 files and no more, whatever the account and organization');
select is(
  pg_temp.undone(
    format($p$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket)
              select %L, 'po_attachment', 'pdf', 26214400, 'upload_wrong_type', %L, pg_temp.ref('filler-global-bytes', g::text), 'po-attachments'
                from generate_series(1, 204) g$p$, :orgB, :upB),
    format($s$select jsonb_build_array(public.held_upload_record(%L, 'po_attachment', 'pdf', 26214400, 'upload_wrong_type', %L, %L) ->> 'refused',
                                       public.held_upload_record(%L, 'po_attachment', 'pdf', 1, 'upload_wrong_type', %L, %L) ->> 'held')$s$,
           :orgA, :upCap, pg_temp.oref(306), :orgA, :upCap, pg_temp.oref(307))),
  '["global_cap", "true"]'::jsonb,
  '0483/57: everything together holds 5 GiB: a 25 MiB file past it is refused, a small one under it is held');
select is(
  (select array_agg(o.organization_id || ':' || o.reason || ':' || o.refused order by o.organization_id, o.reason)
     from public.held_upload_refusals o),
  array['a0483000-0000-0000-0000-0000000000a1:uploader_cap:2', 'a0483000-0000-0000-0000-0000000000b1:too_large:1',
        'a0483000-0000-0000-0000-0000000000b1:uploader_cap:1'],
  '0483/58: (the undone cap tests left nothing behind)');

-- ── 7. The summary, the list and its cursor ──────────────────────────────────
select pg_temp.put('counts1', pg_temp.cnt());
select is(
  (select array[c -> 'held' ->> 'rows', c -> 'held' ->> 'bytes', c -> 'held' ->> 'organizations', c -> 'held' ->> 'releasable',
                c -> 'held' ->> 'purge_due', c -> 'held' ->> 'busy', c -> 'held' ->> 'expiring_within_7_days',
                ((c -> 'held' ->> 'oldest_held_at')::timestamptz = now())::text]
     from (select pg_temp.a('counts1') c) s),
  array['28', '39844', '3', '6', '0', '0', '0', 'true'],
  '0483/59: the summary counts the held files, their bytes and organizations, the releasable ones, the due, the busy, the expiring and the oldest');
select is(
  (select jsonb_build_array(c -> 'held' -> 'by_surface', c -> 'held' -> 'by_reason') from (select pg_temp.a('counts1') c) s),
  '[{"avatar": 1, "item_photo": 3, "po_attachment": 20, "order_attachment": 1, "po_import_file": 1, "procedure_video": 1, "support_screenshot": 1},
    {"upload_hidden_file": 1, "upload_wrong_type": 24, "upload_active_content": 2, "upload_could_not_check": 1}]'::jsonb,
  '0483/60: by surface and by verdict');
select is(
  (select jsonb_build_array(c -> 'refused_today', c -> 'refused_last_7_days', c -> 'closed_last_30_days', c -> 'at_limit', c -> 'limits')
     from (select pg_temp.a('counts1') c) s),
  jsonb_build_array('{"too_large": 1, "global_cap": 0, "held_other": 0, "uploader_cap": 3, "organization_cap": 0}'::jsonb,
                    '{"too_large": 1, "global_cap": 0, "held_other": 0, "uploader_cap": 3, "organization_cap": 0}'::jsonb,
                    '{"expired": 0, "removed": 0, "released": 0}'::jsonb,
                    '{"global": false, "uploaders": 1, "organizations": 0}'::jsonb,
                    public._held_upload_limits()),
  '0483/61: the refused holds today and this week by reason, the closes of the last 30 days, who is at a limit, the limits');

-- Times to the microsecond: two rows a microsecond back, one two; every other row shares now().
select pg_temp.age(pg_temp.v('item1'), interval '1 microsecond');
select pg_temp.age(pg_temp.v('nokey'), interval '1 microsecond');
select pg_temp.age(pg_temp.v('avatar'), interval '2 microseconds');
create function pg_temp.walk(p_state text, p_limit integer) returns jsonb language plpgsql as $$
declare
  v_ids uuid[] := '{}';
  v_cursor text;
  v jsonb;
  v_pages integer := 0;
begin
  loop
    v := pg_temp.lst(p_state, p_limit, v_cursor);
    v_pages := v_pages + 1;
    if v ? 'error' or v ->> 'refused' is not null or v_pages > 100 then
      return jsonb_build_object('error', v);
    end if;
    v_ids := v_ids || coalesce((select array_agg((x ->> 'id')::uuid order by o)
                                  from jsonb_array_elements(v -> 'items') with ordinality t(x, o)), '{}');
    v_cursor := v ->> 'next_cursor';
    exit when v_cursor is null;
  end loop;
  return jsonb_build_object('ids', to_jsonb(v_ids), 'pages', v_pages);
end;
$$;
select is(
  pg_temp.walk('held', 3),
  jsonb_build_object('ids', (select to_jsonb(array_agg(h.id order by h.held_at desc, h.id desc)) from public.held_uploads h where h.state = 'held'),
                     'pages', 10),
  '0483/62: page by page, three at a time, the cursor gives every held file exactly once, newest first, though most share one microsecond');
select is(
  pg_temp.walk('all', 7),
  jsonb_build_object('ids', (select to_jsonb(array_agg(h.id order by h.held_at desc, h.id desc)) from public.held_uploads h),
                     'pages', 4),
  '0483/63: the same over every state, seven at a time (the last page full: no extra page)');
select is(
  (select array[pg_temp.keys_of(l)::text, pg_temp.alen(l -> 'items')::text, (l ->> 'next_cursor' is null)::text, l ->> 'state',
                (l ->> 'next_cursor' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z\|[0-9a-f-]{36}$')::text]
     from (select pg_temp.lst('held', 2) l) s),
  array['{generated_at,items,next_cursor,refused,state}', '2', 'false', 'held', 'true'],
  '0483/64: a page answers its keys, its items and a cursor of the time to the microsecond, in UTC, and the id');
select is(
  pg_temp.keys_of(pg_temp.item('held', pg_temp.v('avatar'))),
  array['busy', 'busy_action', 'closed_at', 'closed_by', 'closer_deleted', 'expired_why', 'expires_at', 'held_at', 'id', 'kind',
        'organization_deleted', 'organization_id', 'organization_name', 'original_bucket', 'purge_due', 'reason', 'releasable',
        'size_bytes', 'state', 'surface', 'uploaded_by', 'uploader_deleted'],
  '0483/65: a list item has exactly its designed keys: never the original key, the object reference or a claim id');
select is(
  (select array[i ->> 'organization_name', i ->> 'surface', i ->> 'kind', i ->> 'size_bytes', i ->> 'reason', i ->> 'state',
                i ->> 'original_bucket', i ->> 'releasable', i ->> 'busy', coalesce(i ->> 'purge_due', '-'), i ->> 'uploader_deleted',
                i ->> 'organization_deleted', ((i ->> 'expires_at')::timestamptz = (i ->> 'held_at')::timestamptz + interval '30 days')::text]
     from (select pg_temp.item('held', pg_temp.v('avatar')) i) s),
  array['Held Org A', 'avatar', 'jpeg', '4096', 'upload_active_content', 'held', 'user-avatars', 'false', 'false', '-', 'false',
        'false', 'true'],
  '0483/66: a list item says what the console shows: the organization, the surface, the kind, the size, the verdict, the 30 days');
select is(
  array[pg_temp.word(pg_temp.lst('pending')), pg_temp.word(pg_temp.lst('held', 5, 'abc')),
        pg_temp.word(pg_temp.lst('held', 5, '2026-11-28T10:00:00.000000Z|nope')),
        pg_temp.word(pg_temp.lst('held', 5, '2026-13-45T10:00:00.000000Z|' || pg_temp.x(1))),
        pg_temp.word(pg_temp.lst('held', 5, '2026-11-28 10:00:00|' || pg_temp.x(1))),
        pg_temp.alen(pg_temp.lst('held', 0) -> 'items')::text, pg_temp.alen(pg_temp.lst('held', -5) -> 'items')::text,
        pg_temp.alen(pg_temp.lst('all', 500) -> 'items')::text, pg_temp.alen(pg_temp.lst(null) -> 'items')::text],
  array['not_a_state', 'not_a_cursor', 'not_a_cursor', 'not_a_cursor', 'not_a_cursor', '1', '1', '28', '28'],
  '0483/67: the list refuses a state or a cursor it does not know; a page is 1 to 200 (default 50) and no state means held');

-- ── 8. Release, Remove, giving up ────────────────────────────────────────────
select is(
  array[pg_temp.word(pg_temp.claim(pg_temp.v('po'), 'release', null)),
        pg_temp.word(pg_temp.claim(pg_temp.v('po'), 'purge', :adm1)),
        pg_temp.word(pg_temp.claim(pg_temp.v('po'), null, :adm1)),
        pg_temp.word(pg_temp.claim(pg_temp.v('po'), 'release', pg_temp.x(902)::uuid)),
        pg_temp.word(pg_temp.claim(pg_temp.v('po'), 'release', :softGone)),
        pg_temp.word(pg_temp.claim(pg_temp.x(903)::uuid, 'release', :adm1)),
        pg_temp.word(pg_temp.claim(null, 'release', :adm1)),
        pg_temp.word(pg_temp.claim(pg_temp.v('avatar'), 'release', :adm1)),
        pg_temp.word(pg_temp.claim(pg_temp.v('nokey'), 'release', :adm1)),
        pg_temp.word(pg_temp.claim(pg_temp.v('rm'), 'release', :adm1))],
  array['no_actor', 'not_an_action', 'not_an_action', 'unknown_actor', 'unknown_actor', 'not_found', 'not_found',
        'not_releasable', 'not_releasable', 'not_releasable'],
  '0483/68: a claim refuses no person, an action but release or remove (the purge is the server''s), an account that is gone or going, a file it cannot find, and a release of a file with no kept key');
select is(
  (select count(*)::integer from public.held_uploads where claim_id is not null),
  0,
  '0483/69: (a refused claim claims nothing)');
select pg_temp.put('c1', pg_temp.claim(pg_temp.v('po'), 'release', :adm1));
select is(
  pg_temp.keys_of(pg_temp.a('c1')),
  array['action', 'busy_action', 'claim_expires_at', 'claim_id', 'claimed', 'held_bucket', 'held_key', 'id', 'kind', 'organization_id',
        'original_bucket', 'original_key', 'refused', 'size_bytes', 'state', 'surface'],
  '0483/70: a claim answers exactly its designed keys');
select is(
  (select array[a ->> 'claimed', a ->> 'refused', a ->> 'action', (a ->> 'claim_id' is not null)::text, a ->> 'held_bucket',
                a ->> 'held_key', a ->> 'original_bucket', a ->> 'original_key',
                ((a ->> 'claim_expires_at')::timestamptz = now() + interval '15 minutes')::text, a ->> 'state', a ->> 'surface',
                a ->> 'kind', a ->> 'size_bytes', a ->> 'organization_id']
     from (select pg_temp.a('c1') a) s),
  array['true', null, 'release', 'true', 'held-uploads', pg_temp.v('po')::text, 'po-attachments',
        pg_temp.pk('a0483000-0000-0000-0000-0000000000a1', 20), 'true', 'held', 'po_attachment', 'pdf', '5000',
        'a0483000-0000-0000-0000-0000000000a1'],
  '0483/71: a release claim says where the object is and where it goes back to, for 15 minutes');
select is(
  (select array[h.claim_id::text, h.claim_action, (h.claimed_at = now())::text] from public.held_uploads h where h.id = pg_temp.v('po')),
  array[pg_temp.cid('c1')::text, 'release', 'true'],
  '0483/72: the row is claimed');
select is(
  (select array[pg_temp.word(b1), b1 ->> 'busy_action', ((b1 ->> 'claim_expires_at')::timestamptz = now() + interval '15 minutes')::text,
                pg_temp.word(b2), (b1 ->> 'claim_id' is null)::text, (b1 ->> 'original_key' is null)::text,
                i ->> 'busy', i ->> 'busy_action']
     from (select pg_temp.claim(pg_temp.v('po'), 'remove', :adm2) b1, pg_temp.claim(pg_temp.v('po'), 'release', :adm2) b2,
                  pg_temp.item('held', pg_temp.v('po')) i) s),
  array['busy', 'release', 'true', 'busy', 'true', 'true', 'true', 'release'],
  '0483/73: while the claim lives, every other claim is told busy (with what and until when) and the list shows it busy');
select is(
  array[pg_temp.word(pg_temp.rem(pg_temp.v('po'), pg_temp.cid('c1'), :adm1)),
        pg_temp.word(pg_temp.rel(pg_temp.v('po'), pg_temp.x(904)::uuid, :adm1)),
        pg_temp.word(pg_temp.rel(pg_temp.v('po'), null, :adm1)),
        pg_temp.word(pg_temp.rel(pg_temp.v('po'), pg_temp.cid('c1'), null)),
        pg_temp.word(pg_temp.rel(pg_temp.v('po'), pg_temp.cid('c1'), :softGone)),
        pg_temp.word(pg_temp.rel(pg_temp.x(905)::uuid, pg_temp.cid('c1'), :adm1)),
        pg_temp.word(pg_temp.ab(pg_temp.v('po'), pg_temp.cid('c1'), :adm1, 'bogus')),
        pg_temp.word(pg_temp.ab(pg_temp.v('po'), pg_temp.cid('c1'), null, 'cancelled'))],
  array['wrong_claim', 'claim_lost', 'claim_lost', 'no_actor', 'unknown_actor', 'not_found', 'not_a_why', 'no_actor'],
  '0483/74: a close refuses the wrong action''s close, another claim id, no claim, no person, a person who is going, a file it cannot find, a why it does not know');
select pg_temp.put('rel1', pg_temp.rel(pg_temp.v('po'), pg_temp.cid('c1'), :adm1));
select is(
  (select array[a ->> 'closed', a ->> 'refused', a ->> 'state', ((a ->> 'closed_at')::timestamptz = now())::text]
     from (select pg_temp.a('rel1') a) s)
  || (select array[h.state, h.closed_by::text, coalesce(h.claim_id::text, 'unclaimed'), coalesce(h.expired_why, '-')]
        from public.held_uploads h where h.id = pg_temp.v('po'))
  || pg_temp.evs(pg_temp.v('po')),
  array['true', null, 'released', 'true', 'released', 'a0483000-0000-0000-0000-0000000000e1', 'unclaimed', '-',
        'held:-:{}', 'released:adm1:{}'],
  '0483/75: the release is closed with its claim: released, by the acting admin, the claim dropped, in the history');
select is(
  array[pg_temp.word(pg_temp.rel(pg_temp.v('po'), pg_temp.cid('c1'), :adm1)),
        pg_temp.rel(pg_temp.v('po'), pg_temp.cid('c1'), :adm1) ->> 'state',
        pg_temp.word(pg_temp.claim(pg_temp.v('po'), 'remove', :adm1)),
        pg_temp.claim(pg_temp.v('po'), 'remove', :adm1) ->> 'state',
        pg_temp.word(pg_temp.ab(pg_temp.v('po'), pg_temp.cid('c1'), :adm1, 'cancelled'))],
  array['not_held', 'released', 'not_held', 'released', 'not_held'],
  '0483/76: a closed file is closed: a second close, a new claim or giving up is told not_held, with the state');

-- Remove only, giving up and claiming again.
select pg_temp.put('c2', pg_temp.claim(pg_temp.v('rm'), 'remove', :adm1));
select is(
  (select array[a ->> 'claimed', a ->> 'held_key', coalesce(a ->> 'original_bucket', '-'), coalesce(a ->> 'original_key', '-')]
     from (select pg_temp.a('c2') a) s)
  || array[pg_temp.word(pg_temp.ab(pg_temp.v('rm'), pg_temp.cid('c2'), :adm1, 'check_refused')),
           pg_temp.word(pg_temp.rel(pg_temp.v('rm'), pg_temp.cid('c2'), :adm1))],
  array['true', pg_temp.v('rm')::text, '-', '-', 'wrong_claim', 'wrong_claim'],
  '0483/77: a removal claim says only where the held copy is; it cannot be closed as a release, nor given up as a failed check');
-- (Each step is its own statement: a statement does not see what a function it calls wrote.)
select pg_temp.put('c2_ab', pg_temp.ab(pg_temp.v('rm'), pg_temp.cid('c2'), :adm1, 'storage_error'));
select is(
  array[pg_temp.word(pg_temp.a('c2_ab')),
        (select coalesce(h.claim_id::text, 'unclaimed') || ':' || h.state from public.held_uploads h where h.id = pg_temp.v('rm'))],
  array['none', 'unclaimed:held'],
  '0483/78: giving up drops the claim and the file stays held');
select pg_temp.put('c3', pg_temp.claim(pg_temp.v('rm'), 'remove', :adm2));
select pg_temp.put('c2_rem', pg_temp.rem(pg_temp.v('rm'), pg_temp.cid('c2'), :adm2));
select pg_temp.put('c3_rem', pg_temp.rem(pg_temp.v('rm'), pg_temp.cid('c3'), :adm2));
select is(
  array[pg_temp.a('c3') ->> 'claimed', (pg_temp.cid('c3') <> pg_temp.cid('c2'))::text,
        pg_temp.word(pg_temp.a('c2_rem')), pg_temp.word(pg_temp.a('c3_rem')),
        (select h.state || ':' || h.closed_by from public.held_uploads h where h.id = pg_temp.v('rm'))]
  || pg_temp.evs(pg_temp.v('rm')),
  array['true', 'true', 'claim_lost', 'none', 'removed:a0483000-0000-0000-0000-0000000000e2',
        'abandoned:adm1:{"why": "storage_error", "action": "remove"}', 'held:-:{}', 'removed:adm2:{}'],
  '0483/79: it can be claimed again at once (an old claim id is lost) and removed; the history keeps who gave up, why, and who removed it');

-- The lease: a claim older than 15 minutes is taken over; its holder's close is then lost.
select pg_temp.put('c4', pg_temp.claim(pg_temp.v('proc'), 'release', :adm1));
update public.held_uploads set claimed_at = now() - interval '15 minutes' + interval '1 second' where id = pg_temp.v('proc');
select is(pg_temp.word(pg_temp.claim(pg_temp.v('proc'), 'remove', :adm2)), 'busy', '0483/80: a claim 14 minutes 59 seconds old is still live');
update public.held_uploads set claimed_at = now() - interval '15 minutes' where id = pg_temp.v('proc');
select pg_temp.put('c5', pg_temp.claim(pg_temp.v('proc'), 'remove', :adm2));
select pg_temp.put('c4_rel', pg_temp.rel(pg_temp.v('proc'), pg_temp.cid('c4'), :adm1));
select pg_temp.put('c4_ab', pg_temp.ab(pg_temp.v('proc'), pg_temp.cid('c4'), :adm1, 'cancelled'));
select pg_temp.put('c5_rem', pg_temp.rem(pg_temp.v('proc'), pg_temp.cid('c5'), :adm2));
select is(
  array[pg_temp.a('c5') ->> 'claimed', pg_temp.word(pg_temp.a('c4_rel')), pg_temp.word(pg_temp.a('c4_ab')),
        pg_temp.word(pg_temp.a('c5_rem')), (select h.state from public.held_uploads h where h.id = pg_temp.v('proc'))],
  array['true', 'claim_lost', 'claim_lost', 'none', 'removed'],
  '0483/81: at 15 minutes the claim is taken over: the late holder is told claim_lost (and must take back what it put back), the new one closes');

-- A release whose check refuses the file again.
select pg_temp.put('c6', pg_temp.claim(pg_temp.v('item1'), 'release', :adm1));
select pg_temp.put('c6_ab', pg_temp.ab(pg_temp.v('item1'), pg_temp.cid('c6'), :adm1, 'check_refused'));
select is(
  array[pg_temp.word(pg_temp.a('c6_ab')),
        (select coalesce(h.claim_id::text, 'unclaimed') || ':' || h.state from public.held_uploads h where h.id = pg_temp.v('item1'))]
  || pg_temp.evs(pg_temp.v('item1')),
  array['none', 'unclaimed:held', 'abandoned:adm1:{"why": "check_refused", "action": "release"}', 'held:-:{}'],
  '0483/82: a release the check refuses again is given up, and the file stays held');

-- A place freed, and the same object held again.
select pg_temp.put('c7', pg_temp.claim(pg_temp.v('fill2'), 'remove', :adm1));
select pg_temp.rem(pg_temp.v('fill2'), pg_temp.cid('c7'), :adm1);
select pg_temp.put('again', pg_temp.rec(:orgA, 'po_attachment', 1000, :upA, pg_temp.oref(102)));
select is(
  array[pg_temp.a('again') ->> 'held', pg_temp.a('again') ->> 'already_held', (pg_temp.a('again') ->> 'id' <> pg_temp.v('fill2')::text)::text,
        (select string_agg(h.state, ',' order by h.state) from public.held_uploads h where h.object_ref = pg_temp.oref(102)),
        pg_temp.word(pg_temp.rec(:orgA, 'po_attachment', 1000, :upA, pg_temp.oref(203)))],
  array['true', 'false', 'true', 'held,removed', 'uploader_cap'],
  '0483/83: a removal frees the account''s place; the same object refused again is held again as a new row; then the cap holds again');

-- ── 9. Retention, two steps ──────────────────────────────────────────────────
select pg_temp.age(pg_temp.v('fill3'), interval '31 days');
select pg_temp.age(pg_temp.v('fill4'), interval '32 days');
select pg_temp.age(pg_temp.v('fill5'), interval '33 days');
select pg_temp.age(pg_temp.v('nokey'), interval '29 days');
insert into public.held_upload_refusals (organization_id, day, reason, refused, last_refused_at) values
  (:orgA, (now() at time zone 'UTC')::date - 91, 'too_large', 5, now() - interval '91 days'),
  (:orgA, (now() at time zone 'UTC')::date - 90, 'too_large', 4, now() - interval '90 days'),
  (:orgA, (now() at time zone 'UTC')::date - 89, 'too_large', 3, now() - interval '89 days');
select pg_temp.put('p1', pg_temp.pclaim(2));
select is(
  (select array[pg_temp.keys_of(a)::text, a ->> 'busy', (a ->> 'claim_id' is not null)::text, a ->> 'more',
                a ->> 'refusal_rows_deleted', ((a ->> 'claimed_at')::timestamptz = now())::text]
     from (select pg_temp.a('p1') a) s)
  || (select array_agg((x ->> 'id' = pg_temp.v('fill' || n)::text)::text || ':' || (x ->> 'held_key' = x ->> 'id')::text || ':' || (x ->> 'why')
                       order by o)
        from jsonb_array_elements(pg_temp.a('p1') -> 'claimed') with ordinality t(x, o),
             lateral (select case o when 1 then 5 else 4 end as n) m),
  array['{busy,claim_id,claimed,claimed_at,more,refusal_rows_deleted}', 'false', 'true', 'true', '1', 'true',
        'true:true:retention', 'true:true:retention'],
  '0483/84: the purge claims the due files oldest first, at most the limit, says there are more, and deletes refusal counts older than 90 days');
select is(
  (select array_agg(o.day - (now() at time zone 'UTC')::date order by o.day) from public.held_upload_refusals o
    where o.organization_id = :orgA and o.reason = 'too_large'),
  array[-90, -89],
  '0483/85: (a count 90 days old is kept, one 91 days old is gone)');
select is(
  (select array_agg(h.claim_action || ':' || (h.claim_id = pg_temp.cid('p1'))::text order by h.held_at)
     from public.held_uploads h where h.id in (pg_temp.v('fill4'), pg_temp.v('fill5'))),
  array['purge:true', 'purge:true'],
  '0483/86: both rows carry the batch''s one claim id');
select is(
  array[pg_temp.word(pg_temp.claim(pg_temp.v('fill5'), 'remove', :adm1)), pg_temp.claim(pg_temp.v('fill5'), 'remove', :adm1) ->> 'busy_action',
        pg_temp.word(pg_temp.rem(pg_temp.v('fill5'), pg_temp.cid('p1'), :adm1)),
        pg_temp.word(pg_temp.ab(pg_temp.v('fill5'), pg_temp.cid('p1'), :adm1, 'cancelled'))],
  array['busy', 'purge', 'wrong_claim', 'wrong_claim'],
  '0483/87: a file being purged is busy for the console, and its purge claim cannot be closed or given up from there');
select pg_temp.put('p2', pg_temp.pclaim(10));
select is(
  (select array[a ->> 'more', (pg_temp.cid('p2') <> pg_temp.cid('p1'))::text] from (select pg_temp.a('p2') a) s)
  || (select array_agg(x ->> 'id') from jsonb_array_elements(pg_temp.a('p2') -> 'claimed') x),
  array['false', 'true', pg_temp.v('fill3')::text],
  '0483/88: the next run claims only what nobody holds (a live claim is skipped; 29 days is not due)');
select is(
  array[pg_temp.pconf(pg_temp.cid('p1'), array[pg_temp.v('fill5')]),
        pg_temp.pconf(pg_temp.cid('p1'), array[pg_temp.v('fill4'), pg_temp.v('fill3'), pg_temp.v('fill4')]),
        pg_temp.pconf(pg_temp.x(906)::uuid, array[pg_temp.v('fill3')]),
        pg_temp.pconf(null, array[pg_temp.v('fill3')]),
        pg_temp.pconf(pg_temp.cid('p2'), (select array_agg(pg_temp.x(1000 + g)::uuid) from generate_series(1, 501) g)),
        pg_temp.pconf(pg_temp.cid('p2'), '{}'),
        pg_temp.pconf(pg_temp.cid('p2'), null)],
  array['{"expired": 1, "refused": null, "not_expired": 0}', '{"expired": 1, "refused": null, "not_expired": 1}',
        '{"expired": 0, "refused": null, "not_expired": 1}', '{"expired": 0, "refused": "no_claim", "not_expired": 0}',
        '{"expired": 0, "refused": "too_many_ids", "not_expired": 501}', '{"expired": 0, "refused": null, "not_expired": 0}',
        '{"expired": 0, "refused": null, "not_expired": 0}']::jsonb[],
  '0483/89: the confirm expires only the rows of its own claim among the ids storage saw gone, each once; at most 500 ids');
select is(
  (select array[h.state, h.expired_why, coalesce(h.closed_by::text, 'nobody'), (h.closed_at = now())::text, coalesce(h.claim_id::text, 'unclaimed')]
     from public.held_uploads h where h.id = pg_temp.v('fill5'))
  || pg_temp.evs(pg_temp.v('fill5')),
  array['expired', 'retention', 'nobody', 'true', 'unclaimed', 'expired:-:{"why": "retention"}', 'held:-:{}'],
  '0483/90: an expired file says why, was closed by the server (no person), and is in the history');
-- A crash after the claim: nobody confirms, the claim lapses, the next run takes the row again.
update public.held_uploads set claimed_at = now() - interval '15 minutes' where id = pg_temp.v('fill3');
select pg_temp.put('p3', pg_temp.pclaim(10));
select pg_temp.put('p2_late', pg_temp.pconf(pg_temp.cid('p2'), array[pg_temp.v('fill3')]));
select pg_temp.put('p3_conf', pg_temp.pconf(pg_temp.cid('p3'), array[pg_temp.v('fill3')]));
select is(
  array[(select string_agg(x ->> 'id', ',') from jsonb_array_elements(pg_temp.a('p3') -> 'claimed') x),
        (pg_temp.cid('p3') <> pg_temp.cid('p2'))::text,
        pg_temp.a('p2_late') ->> 'expired', pg_temp.a('p3_conf') ->> 'expired',
        (select h.state from public.held_uploads h where h.id = pg_temp.v('fill3'))],
  array[pg_temp.v('fill3')::text, 'true', '0', '1', 'expired'],
  '0483/91: a purge that died after its claim loses nothing: 15 minutes on the row is claimed again, and only the new claim confirms it');
create function pg_temp.three_due() returns text language sql stable as $$
  select format('select pg_temp.age(%L, interval ''40 days''); select pg_temp.age(%L, interval ''40 days''); select pg_temp.age(%L, interval ''40 days'')',
                pg_temp.v('fill6'), pg_temp.v('fill7'), pg_temp.v('fill8'));
$$;
select is(
  array[pg_temp.undone(pg_temp.three_due(), 'select to_jsonb(jsonb_array_length(public.held_upload_purge_claim(0) -> ''claimed''))'),
        pg_temp.undone(pg_temp.three_due(), 'select to_jsonb(jsonb_array_length(public.held_upload_purge_claim(null) -> ''claimed''))')],
  array['1'::jsonb, '3'::jsonb],
  '0483/92: a purge batch is at least one file, and 100 when no limit is given');

-- The sweep: which of the bucket's keys no held row leads to.
select is(
  pg_temp.unh(array[pg_temp.v('item1')::text, pg_temp.v('po')::text, pg_temp.v('rm')::text, pg_temp.v('fill5')::text,
                    pg_temp.x(908), 'not-a-row-id', upper(pg_temp.v('nokey')::text), null, pg_temp.v('item1')::text,
                    pg_temp.v('nokey')::text, pg_temp.v('fill6')::text]),
  jsonb_build_object('refused', null, 'checked', 9,
                     'unheld', (select jsonb_agg(k order by k collate "C")
                                  from unnest(array[pg_temp.v('po')::text, pg_temp.v('rm')::text, pg_temp.v('fill5')::text,
                                                    pg_temp.x(908), 'not-a-row-id', upper(pg_temp.v('nokey')::text)]) k)),
  '0483/93: the sweep names the keys no held row leads to (a released, a removed or an expired row''s, one no row ever had, anything not a lower-case row id), each once, in byte order; a held row''s key is never named');
select is(
  array[pg_temp.word(pg_temp.unh((select array_agg(pg_temp.x(2000 + g)) from generate_series(1, 1001) g))),
        pg_temp.unh((select array_agg(pg_temp.x(2000 + g)) from generate_series(1, 1001) g)) ->> 'checked',
        pg_temp.unh((select array_agg(pg_temp.x(2000 + g)) from generate_series(1, 1000) g)) ->> 'checked',
        pg_temp.alen(pg_temp.unh((select array_agg(pg_temp.x(2000 + g)) from generate_series(1, 1000) g)) -> 'unheld')::text,
        pg_temp.unh('{}')::text, pg_temp.unh(null)::text,
        (select p.provolatile::text from pg_proc p where p.oid = 'public.held_upload_unheld(text[])'::regprocedure)],
  array['too_many_keys', '0', '1000', '1000', '{"unheld": [], "checked": 0, "refused": null}',
        '{"unheld": [], "checked": 0, "refused": null}', 's'],
  '0483/94: the sweep takes at most 1000 keys (one storage list page), answers an empty list for none, and only reads (STABLE)');

-- ── 10. Append only, whoever writes ──────────────────────────────────────────
select is(
  array[pg_temp.try_as('postgres', null, format('delete from public.held_uploads where id = %L', pg_temp.v('po'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set size_bytes = 1 where id = %L', pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set state = ''held'', closed_at = null, closed_by = null where id = %L', pg_temp.v('po'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set state = ''removed'' where id = %L', pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set state = ''expired'', closed_at = now(), expired_why = ''retention'', closed_by = %L where id = %L', :adm1, pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set organization_id = null where id = %L', pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set uploaded_by = null where id = %L', pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set original_key = null where id = %L', pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set claim_id = gen_random_uuid(), claim_action = ''purge'', claimed_at = now() where id = %L', pg_temp.v('po'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set closed_by = %L where id = %L', :adm2, pg_temp.v('po'))),
        pg_temp.try_as('postgres', null, format('update public.held_uploads set expired_why = ''organization_deleted'' where id = %L', pg_temp.v('fill5')))],
  array['55000|held_upload_kept'] || array_fill('55000|held_upload_changed_wrongly'::text, array[10]),
  '0483/95: the owner itself cannot delete a held file, change what was recorded, reopen or half-close one, close one wrongly, empty a live organization, account or key, claim a closed file, or change a closed one');
select is(
  array[pg_temp.try_as('postgres', null, format($i$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket, state, closed_at, closed_by)
                                                 values (%L, 'avatar', 'png', 1, 'upload_wrong_type', %L, %L, 'user-avatars', 'released', now(), %L)$i$, :orgA, :upB, pg_temp.oref(500), :adm1)),
        pg_temp.try_as('postgres', null, format($i$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket)
                                                 values (null, 'avatar', 'png', 1, 'upload_wrong_type', %L, %L, 'user-avatars')$i$, :upB, pg_temp.oref(500))),
        pg_temp.try_as('postgres', null, format($i$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket)
                                                 values (%L, 'avatar', 'png', 1, 'upload_wrong_type', null, %L, 'user-avatars')$i$, :orgA, pg_temp.oref(500))),
        pg_temp.try_as('postgres', null, format($i$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket, claim_id, claim_action, claimed_at)
                                                 values (%L, 'avatar', 'png', 1, 'upload_wrong_type', %L, %L, 'user-avatars', gen_random_uuid(), 'remove', now())$i$, :orgA, :upB, pg_temp.oref(500)))],
  array_fill('55000|held_upload_changed_wrongly'::text, array[4]),
  '0483/96: a held file is recorded only held, with its organization and its uploader, unclaimed');
select is(
  array[pg_temp.try_as('postgres', null, format('update public.held_upload_events set detail = ''{}'' where held_upload_id = %L', pg_temp.v('fill5'))),
        pg_temp.try_as('postgres', null, format('update public.held_upload_events set actor_user_id = null where held_upload_id = %L', pg_temp.v('po'))),
        pg_temp.try_as('postgres', null, format('update public.held_upload_events set happened_at = now() - interval ''1 day'' where held_upload_id = %L', pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('delete from public.held_upload_events where held_upload_id = %L', pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('insert into public.held_upload_events (held_upload_id, event) values (%L, ''released'')', pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('insert into public.held_upload_events (held_upload_id, event, actor_user_id) values (%L, ''held'', %L)', pg_temp.v('item1'), :adm1)),
        pg_temp.try_as('postgres', null, 'truncate public.held_upload_events'),
        pg_temp.try_as('postgres', null, 'truncate public.held_uploads, public.held_upload_events'),
        pg_temp.try_as('postgres', null, 'truncate public.held_uploads cascade')],
  array_fill('55000|held_upload_event_append_only'::text, array[6])
  || array_fill('55000|held_upload_truncate_refused'::text, array[3]),
  '0483/97: the history is append only for the owner too (no change, no delete, a person exactly where one acted); neither table can be truncated');
create function pg_temp.ins(p_surface text, p_bucket text, p_key text, p_ref text, p_size bigint default 10, p_kind text default 'png',
                            p_reason text default 'upload_wrong_type') returns text language sql as $$
  select pg_temp.try_as('postgres', null, format(
    $i$insert into public.held_uploads (organization_id, surface, kind, size_bytes, reason, uploaded_by, object_ref, original_bucket, original_key)
       values (%L, %L, %L, %L, %L, %L, %L, %L, %L)$i$,
    pg_temp.v('orgA'), p_surface, p_kind, p_size, p_reason, pg_temp.v('upB'), p_ref, p_bucket, p_key));
$$;
select is(
  array[pg_temp.ins('item_photo', 'item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 600),
                    pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 600))),
        pg_temp.ins('item_photo', 'item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000b1', 600),
                    pg_temp.ref('item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000b1', 600))),
        pg_temp.ins('item_photo', 'item-images', upper(pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 600)),
                    pg_temp.ref('item-images', upper(pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 600)))),
        pg_temp.ins('item_photo', 'item-images', pg_temp.ik('a0483000-0000-0000-0000-0000000000a1', 600), pg_temp.oref(600)),
        pg_temp.ins('avatar', 'user-avatars', 'a0483000-0000-0000-0000-0000000000a1/' || pg_temp.x(600) || '.png', pg_temp.oref(600)),
        pg_temp.ins('item_photo', 'po-attachments', null, pg_temp.oref(600)),
        pg_temp.ins('item_photo', 'item-images', null, pg_temp.oref(600), 0),
        pg_temp.ins('item_photo', 'item-images', null, pg_temp.oref(600), 26214401),
        pg_temp.ins('item_photo', 'item-images', null, pg_temp.oref(600), 10, 'exe'),
        pg_temp.ins('po_scan', 'item-images', null, pg_temp.oref(600)),
        pg_temp.ins('item_photo', 'item-images', null, pg_temp.oref(600), 10, 'png', 'upload_refused_in_use'),
        pg_temp.ins('item_photo', 'item-images', null, 'abc'),
        pg_temp.ins('po_attachment', 'po-attachments', null, pg_temp.oref(106))],
  array['ok', '23514:held_uploads_original_key', '23514:held_uploads_original_key', '23514:held_uploads_original_key',
        '23514:held_uploads_original_key', '23514:held_uploads_original_bucket', '23514:held_uploads_size',
        '23514:held_uploads_size', '23514:held_uploads_kind', '23514:held_uploads_surface', '23514:held_uploads_reason',
        '23514:held_uploads_object_ref', '23505:held_uploads_one_held_object'],
  '0483/98: the checks hold for the owner too: a key only in its strict form, of its own organization and its own reference; the bucket of the surface; the size, kind, surface, verdict and reference; one held row per object');
select is(
  array[pg_temp.try_as('postgres', null, format('insert into public.held_upload_events (held_upload_id, event, detail) values (%L, ''expired'', ''{"why": "other"}'')', pg_temp.v('item1'))),
        pg_temp.try_as('postgres', null, format('insert into public.held_upload_events (held_upload_id, event, actor_user_id, detail) values (%L, ''abandoned'', %L, ''{}'')', pg_temp.v('item1'), :adm1)),
        pg_temp.try_as('postgres', null, format('insert into public.held_upload_events (held_upload_id, event, actor_user_id) values (%L, ''viewed'', %L)', pg_temp.v('item1'), :adm1)),
        pg_temp.try_as('postgres', null, format('insert into public.held_upload_refusals (organization_id, day, reason, refused, last_refused_at) values (%L, current_date, ''too_large'', 0, now())', :orgA)),
        pg_temp.try_as('postgres', null, format('insert into public.held_upload_refusals (organization_id, day, reason, refused, last_refused_at) values (%L, current_date, ''other'', 1, now())', :orgA))],
  array['23514:held_upload_events_detail', '23514:held_upload_events_detail', '55000|held_upload_event_append_only',
        '23514:held_upload_refusals_refused', '23514:held_upload_refusals_reason'],
  '0483/99: a history row holds only its event''s words; a refusal count is a positive count of a known reason');

-- ── 11. An account deleted; an organization deleted ─────────────────────────
-- Before: a removal and a step given up by an admin whose account then goes; a release claim on a file of C.
select pg_temp.put('gone_close', pg_temp.rec(:orgA, 'order_attachment', 500, :upB, pg_temp.oref(310)));
select pg_temp.keep('gone_close', (pg_temp.a('gone_close') ->> 'id')::uuid);
select pg_temp.put('c10', pg_temp.claim(pg_temp.v('gone_close'), 'remove', :admGone));
select pg_temp.rem(pg_temp.v('gone_close'), pg_temp.cid('c10'), :admGone);
select pg_temp.put('c11', pg_temp.claim(pg_temp.v('gone_item'), 'release', :admGone));
select pg_temp.ab(pg_temp.v('gone_item'), pg_temp.cid('c11'), :admGone, 'cancelled');
select pg_temp.put('c9', pg_temp.claim(pg_temp.v('orgC_rel'), 'release', :adm1));
create temporary table before_accounts as
  select h.id, to_jsonb(h) - array['uploaded_by', 'closed_by'] as j from public.held_uploads h;
create temporary table before_events as
  select e.id, to_jsonb(e) - 'actor_user_id' as j from public.held_upload_events e;
delete from auth.users where id in (:upGone, :admGone);
select is(
  (select count(*)::integer from public.held_uploads h join before_accounts b on b.id = h.id
    where (to_jsonb(h) - array['uploaded_by', 'closed_by']) = b.j) || ' ' ||
  (select count(*) from before_accounts) || ' ' ||
  (select count(*)::integer from public.held_upload_events e join before_events b on b.id = e.id
    where (to_jsonb(e) - 'actor_user_id') = b.j) || ' ' ||
  (select count(*) from before_events) || ' ' ||
  (select count(*) from public.held_uploads where uploaded_by is null) || ' ' ||
  (select count(*) from public.held_uploads where closed_by is null and state in ('released', 'removed')) || ' ' ||
  (select count(*) from public.held_upload_events where actor_user_id is null and event in ('released', 'removed', 'abandoned')),
  '30 30 41 41 3 1 2',
  '0483/100: deleting two accounts keeps every held file and history row as it was but the person, which is emptied');
select is(
  (select array[i ->> 'uploader_deleted', coalesce(i ->> 'purge_due', '-'), i ->> 'state'] from (select pg_temp.item('held', pg_temp.v('avatar')) i) s)
  || (select array[i ->> 'uploader_deleted', coalesce(i ->> 'purge_due', '-'), i ->> 'releasable'] from (select pg_temp.item('held', pg_temp.v('gone_item')) i) s)
  || (select array[i ->> 'closer_deleted', coalesce(i ->> 'closed_by', '-')] from (select pg_temp.item('removed', pg_temp.v('gone_close')) i) s),
  array['true', 'account_deleted', 'held', 'true', '-', 'true', 'true', '-'],
  '0483/101: the account''s own avatar is due at once; a file of its organization keeps its 30 days and can still be released; a removal by a deleted admin says so');
select is(
  (select array_agg(e ->> 'event' || ':' || (e ->> 'actor_deleted') || ':' || coalesce(e ->> 'actor_user_id', '-') order by e ->> 'event')
     from jsonb_array_elements(pg_temp.hist(pg_temp.v('gone_close')) -> 'events') e)
  || (select array[h ->> 'refused', h ->> 'truncated'] from (select pg_temp.hist(pg_temp.v('gone_close')) h) s)
  || array[pg_temp.hist(pg_temp.x(907)::uuid) ->> 'refused'],
  array['held:false:-', 'removed:true:-', null, 'false', 'not_found'],
  '0483/102: the history names a deleted admin''s step as one (and knows no file it cannot find)');

insert into public.held_upload_refusals (organization_id, day, reason, refused, last_refused_at)
values (:orgC, (now() at time zone 'UTC')::date, 'too_large', 2, now());
create temporary table before_org as
  select h.id, to_jsonb(h) - array['organization_id', 'original_key'] as j from public.held_uploads h where h.organization_id = :orgC;
select is(
  pg_temp.try_as('postgres', null, format('delete from public.organizations where id = %L', 'a0483000-0000-0000-0000-0000000000c1')),
  'ok', '0483/103: an organization with held files can still be deleted');
delete from public.organizations where id = :orgC;
select is(
  (select count(*)::integer from public.held_uploads h join before_org b on b.id = h.id
    where (to_jsonb(h) - array['organization_id', 'original_key']) = b.j and h.organization_id is null and h.original_key is null
      and h.state = 'held') || ' ' ||
  (select count(*) from before_org) || ' ' ||
  (select count(*) from public.held_upload_events where held_upload_id in (select id from before_org)) || ' ' ||
  (select count(*) from public.held_upload_refusals where organization_id = :orgC),
  '2 2 2 0',
  '0483/104: its held files stay held and tracked, with no organization and no place to put them back; their history stays; its refusal counts go');
select is(
  array[pg_temp.word(pg_temp.rel(pg_temp.v('orgC_rel'), pg_temp.cid('c9'), :adm1)),
        pg_temp.word(pg_temp.claim(pg_temp.v('orgC_plain'), 'release', :adm1))]
  || (select array[i ->> 'organization_deleted', coalesce(i ->> 'organization_name', '-'), i ->> 'releasable', i ->> 'purge_due']
        from (select pg_temp.item('held', pg_temp.v('orgC_plain')) i) s),
  array['not_releasable', 'not_releasable', 'true', '-', 'false', 'organization_deleted'],
  '0483/105: a release claimed before the deletion cannot close (put back nothing, or take back what was put back), a new one is refused; the file is due at once');
select pg_temp.put('p4', pg_temp.pclaim(50));
select is(
  (select array_agg((select i.k from ids i where i.v = (x ->> 'id')::uuid) || ':' || (x ->> 'why') order by o)
     from jsonb_array_elements(pg_temp.a('p4') -> 'claimed') with ordinality t(x, o)),
  array['avatar:account_deleted', 'orgC_plain:organization_deleted'],
  '0483/106: the purge takes them at its next run, oldest first, and skips the one still claimed');
select pg_temp.ab(pg_temp.v('orgC_rel'), pg_temp.cid('c9'), :adm1, 'cancelled');
select pg_temp.put('p5', pg_temp.pclaim(50));
select pg_temp.put('p4_conf', pg_temp.pconf(pg_temp.cid('p4'), array[pg_temp.v('avatar'), pg_temp.v('orgC_plain')]));
select pg_temp.put('p5_conf', pg_temp.pconf(pg_temp.cid('p5'), array[pg_temp.v('orgC_rel')]));
select is(
  array[(select string_agg((select i.k from ids i where i.v = (x ->> 'id')::uuid) || ':' || (x ->> 'why'), ',') from jsonb_array_elements(pg_temp.a('p5') -> 'claimed') x),
        pg_temp.a('p4_conf') ->> 'expired', pg_temp.a('p5_conf') ->> 'expired']
  || (select array_agg(h.expired_why order by h.expired_why) from public.held_uploads h
       where h.id in (pg_temp.v('avatar'), pg_temp.v('orgC_plain'), pg_temp.v('orgC_rel')))
  || pg_temp.evs(pg_temp.v('orgC_rel')),
  array['orgC_rel:organization_deleted', '2', '1', 'account_deleted', 'organization_deleted', 'organization_deleted',
        'abandoned:adm1:{"why": "cancelled", "action": "release"}', 'expired:-:{"why": "organization_deleted"}', 'held:-:{}'],
  '0483/107: once given up it is taken too; each expires with its own why');

-- ── 12. The summary after all of it ──────────────────────────────────────────
select is(
  (select jsonb_build_array(c -> 'held' -> 'rows', c -> 'held' -> 'bytes', c -> 'held' -> 'releasable', c -> 'held' -> 'purge_due',
                            c -> 'held' -> 'busy', c -> 'closed_last_30_days', c -> 'at_limit')
     from (select pg_temp.cnt() c) s),
  jsonb_build_array((select count(*) from public.held_uploads where state = 'held'),
                    (select sum(size_bytes) from public.held_uploads where state = 'held'),
                    (select count(*) from public.held_uploads where state = 'held' and original_key is not null and organization_id is not null),
                    0, 0, '{"expired": 6, "removed": 4, "released": 1}'::jsonb,
                    '{"global": false, "uploaders": 0, "organizations": 0}'::jsonb),
  '0483/108: the summary follows every close (account A is under its cap again: three of its files expired)');
select is(
  (select array[count(*)::text, count(*) filter (where e.event = 'held')::text] from public.held_upload_events e)
  || array[(select count(*)::text from public.held_uploads)],
  array['45', '30', '30'],
  '0483/109: one held row per held file, and every step since in the history');

-- ── 13. The preflight, replayed ──────────────────────────────────────────────
select is(pg_temp.mig_count('$held_uploads_preflight$'), 1::bigint, '0483/110: the CLI recorded the preflight once');
select is(
  pg_temp.try_pre(null),
  '55000:held_uploads_preflight:held_uploads_preflight: a table, index or type name this file creates is taken (or this file already ran); a function name this file creates is taken (or this file already ran); another function already names the advisory lock key 4830001; another function already names the advisory lock key 4830002; the bucket held-uploads already exists;',
  '0483/111: on the schema as it is, the preflight refuses: every name is taken, both lock keys are named, the bucket exists');
select is(pg_temp.try_pre(pg_temp.drops()), 'ok', '0483/112: on the schema without the migration (everything it made dropped, the bucket row too), the preflight passes');
select is(
  array[pg_temp.try_pre(pg_temp.drops() || '; create table public.held_upload_other (x integer)'),
        pg_temp.try_pre(pg_temp.drops() || '; create function public.held_uploads_now() returns integer language sql as ''select 1'''),
        pg_temp.try_pre(pg_temp.drops() || '; create function public.not_ours() returns void language sql as ''select pg_advisory_xact_lock(4830001)'''),
        pg_temp.try_pre(pg_temp.drops() || $q$; insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('held-uploads', 'held-uploads', false, 1, array['application/octet-stream'])$q$)],
  array['55000:held_uploads_preflight:held_uploads_preflight: a table, index or type name this file creates is taken (or this file already ran);',
        '55000:held_uploads_preflight:held_uploads_preflight: a function name this file creates is taken (or this file already ran);',
        '55000:held_uploads_preflight:held_uploads_preflight: another function already names the advisory lock key 4830001;',
        '55000:held_uploads_preflight:held_uploads_preflight: the bucket held-uploads already exists;'],
  '0483/113: each name taken alone is refused: a table, a function, a lock key, the bucket');
select is(
  array[pg_temp.try_pre(pg_temp.drops() || '; create policy held_test_wide on storage.objects for select to authenticated using (true)'),
        pg_temp.try_pre(pg_temp.drops() || $q$; create policy held_test_or on storage.objects for select to authenticated using (bucket_id = 'item-images' or true)$q$),
        pg_temp.try_pre(pg_temp.drops() || $q$; create policy held_test_insert on storage.objects for insert to authenticated with check (true)$q$),
        pg_temp.try_pre(pg_temp.drops() || $q$; create policy held_test_named on storage.objects for select to authenticated using (bucket_id = 'held-uploads')$q$),
        pg_temp.try_pre(pg_temp.drops() || $q$; create policy held_test_buckets on storage.buckets for select to authenticated using (true)$q$),
        pg_temp.try_pre(pg_temp.drops() || $q$; create policy held_test_scoped on storage.objects for select to authenticated using (bucket_id = 'item-images' and owner = auth.uid())$q$),
        pg_temp.try_pre(pg_temp.drops() || $q$; create policy held_test_narrow on storage.objects as restrictive for select to authenticated using (true)$q$)],
  array['55000:held_uploads_preflight:held_uploads_preflight: the storage.objects policy held_test_wide is not limited to one named bucket;',
        '55000:held_uploads_preflight:held_uploads_preflight: the storage.objects policy held_test_or is not limited to one named bucket;',
        '55000:held_uploads_preflight:held_uploads_preflight: the storage.objects policy held_test_insert is not limited to one named bucket;',
        '55000:held_uploads_preflight:held_uploads_preflight: the storage.objects policy held_test_named names held-uploads;',
        '55000:held_uploads_preflight:held_uploads_preflight: storage.buckets has the policy held_test_buckets (none is expected);',
        'ok', 'ok'],
  '0483/114: a storage policy that could reach a new bucket is refused (not limited to one bucket, an OR, an open insert, naming this one, any on storage.buckets); one limited to its bucket, or a restrictive one, is not');
select is(
  array[pg_temp.try_pre(pg_temp.drops() || $q$; create policy held_test_insert_ok on storage.objects for insert to authenticated with check (bucket_id = 'item-images')$q$),
        pg_temp.try_pre(pg_temp.drops() || $q$; create policy held_test_all on storage.objects for all to authenticated using (bucket_id = 'item-images')$q$),
        pg_temp.try_pre(pg_temp.drops() || $q$; create policy held_test_mixed on storage.objects for update to authenticated using (bucket_id = 'item-images') with check (true)$q$)],
  array['ok', 'ok',
        '55000:held_uploads_preflight:held_uploads_preflight: the storage.objects policy held_test_mixed is not limited to one named bucket;'],
  '0483/115: an insert or an all-commands policy limited to its bucket passes; an update whose check is open is refused');

-- ── 14. What the migration left alone ────────────────────────────────────────
select is(
  (select count(*)::integer from storage.buckets where id = 'held-uploads'),
  1,
  '0483/116: (the replays above were undone: the bucket is still there)');
select is(
  (select count(*)::integer from pg_proc p where pg_temp.is_ours(p.oid)),
  21,
  '0483/117: (and so is every function)');
select is(
  (select coalesce(string_agg(p.proname, ', ' order by p.proname), '') from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prosrc ~ '\m483000[12]\M' and not pg_temp.is_ours(p.oid)),
  '',
  '0483/118: no other function names this file''s lock keys');
select is(
  (select array_agg(p.proname || ':' || (p.prosrc ~ ('\m' || k || '\M'))::text order by p.proname)
     from pg_proc p, (values ('held_upload_record', '4830001'), ('held_upload_purge_claim', '4830002')) v(n, k)
    where p.pronamespace = 'public'::regnamespace and p.proname = v.n),
  array['held_upload_purge_claim:true', 'held_upload_record:true'],
  '0483/119: the hold names key 4830001 and the purge claim 4830002');
select is(
  (select array[position('for key share' in p.prosrc) > 0,
                position('for key share' in p.prosrc) < position('pg_advisory_xact_lock' in p.prosrc),
                (select count(*) from regexp_matches(p.prosrc, 'for key share', 'g')) = 2]
     from pg_proc p where p.oid = 'public.held_upload_record(uuid, text, text, bigint, text, uuid, text, text)'::regprocedure),
  array[true, true, true],
  '0483/120: the hold locks the organization''s and the account''s rows KEY SHARE before its cap lock (a deletion in progress makes it wait there, not while it holds the lock every hold needs)');
select is(
  (select count(*)::integer from pg_proc p where pg_temp.is_ours(p.oid) and p.prosrc ~* '\m(auth\.uid|has_org_role|has_permission|is_org_member)\M'),
  0,
  '0483/121: no body names a gate (the grant is the gate, as INV-25 above relies on)');
select is(
  (select count(*)::integer from pg_proc p where pg_temp.is_ours(p.oid) and p.prosecdef
      and p.prosrc !~ 'current_setting\(''role'', true\)'),
  0,
  '0483/122: every SECURITY DEFINER body reads the role setting (the second lock)');
select is(
  (select array_agg(p.proname || ':' || coalesce((select c from unnest(p.proconfig) c where c like 'lock_timeout=%'), '-')
                    order by p.proname)
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prosecdef and pg_temp.is_ours(p.oid)
      and p.provolatile = 'v'),
  array['held_upload_abandon:lock_timeout=2s', 'held_upload_claim:lock_timeout=2s', 'held_upload_mark_released:lock_timeout=2s',
        'held_upload_mark_removed:lock_timeout=2s', 'held_upload_purge_claim:lock_timeout=2s',
        'held_upload_purge_confirm:lock_timeout=2s', 'held_upload_record:lock_timeout=2s'],
  '0483/123: every function that writes waits for a lock at most 2 seconds');
select is(
  (select array[pg_temp.mig_first_last(true), pg_temp.mig_first_last(false)]),
  array['set lock_timeout = ''900ms''', 'reset lock_timeout'],
  '0483/124: the file sets its lock_timeout first and resets it last, so the setting does not carry into a later file of the same push');

select * from finish();
rollback;
