-- 0552_return_links_expire_after_90_days.sql
--
-- A requester's return link stops opening 90 days after it was issued, unless
-- a return on the order is open, and a link issued before 2026-09-21 no longer
-- opens (docket S24). The requester asks for a new one from the page that
-- says the link is not active; the new code replaces the old one.
--
--   * order_request_secrets gains return_token_issued_at (nullable, no
--     default, no stored row changed). A code that has no stamp is judged by
--     the time its order was completed (else the time its row was created):
--     the same time, read, not written.
--   * _return_link_live(order, stamp, row created, now) is the one rule
--     (nobody but the functions below may run it; they pass now()): live when
--     the issue time is on or after 2026-09-21 00:00 UTC and either less than
--     90 days before now or a return on the order is open (requested,
--     approved or received).
--   * order_id_for_return_token (the page, the public submit and the sizes
--     read) answers null for a code that is not live.
--   * order_return_token_ensure mints as before, stamps the mint, and when the
--     code it finds is not live issues a new one in its place (it never
--     changes a live code).
--   * order_return_token_fresh(order) is the reader for the places that hand
--     a link out (the requester's order page, the tracking read, the return
--     and replacement update emails): the live code, a new one when it is not
--     live, null when the order has no code (it never mints one).
--   * order_id_for_any_return_token(code) names the order a code belongs to
--     whether or not it is live (the new-link request needs the order to
--     count its requests); order_return_link_renew(code) issues the new code
--     for a code that is not live, and answers a live code unchanged.
--
-- WHAT A DEPLOYER MUST NOT DO AFTERWARDS. Never apply the web half of this
-- change before this file (it asks for the functions below). A web build from
-- before this change keeps working against this file: its reads simply stop
-- opening a code that is not live. Do not backfill return_token_issued_at
-- from anything but the time a code was issued. Do not shorten the 90 days
-- or move 2026-09-21 without a new file. The prepared revert (outside this
-- folder, in the release kit) puts the two old function bodies back, drops
-- the four new functions and the helper, and leaves the column.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   0. Preflight: refuse (55000, hint s24_preflight, nothing applied) unless
--      the two functions are the pinned bodies (md5, security mode,
--      search_path and lock_timeout, owner, EXECUTE for service_role only),
--      the table is as 0389 and 0402 left it (its eight columns, RLS on, no
--      policy, no trigger, service_role holding exactly the four DML
--      privileges, anon, authenticated and PUBLIC none), order_requests holds
--      completed_at, returns holds order_request_id and status, and none of
--      the new names exist (a second run refuses).
--   1. Lock prelude: ACCESS EXCLUSIVE on order_request_secrets, NOWAIT, up to
--      40 tries (see LOCKS).
--   2. The column.
--   3. The helper, the two restated functions and the four new ones, each
--      with its grants decided here.
--   4. Post-check (55000, hint s24_postcheck), comments, lock_timeout reset.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- ADD COLUMN (nullable, no default: no table rewrite) takes ACCESS EXCLUSIVE
-- on order_request_secrets for the milliseconds it is held; the completion
-- path writes that table. CREATE OR REPLACE FUNCTION and the grants take no
-- table lock. The prelude takes that one lock first, NOWAIT, 40 tries 50 to
-- 150 ms apart, so the file never queues behind a long writer; after the 40th
-- busy try it raises 55P03 and nothing is applied. lock_timeout 900ms bounds
-- anything unforeseen. Proof: scripts/db-concurrency/0552_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s24_preflight: drift or a second run; nothing applied.
-- 55000 hint s24_postcheck: the file did not leave the intended state;
--   nothing applied.
-- 55P03: the table stayed busy (or the 900 ms cap); run it again.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0389 (the table and the mint), 0392, 0397 (the lookup) and 0402 (the
-- grants).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre552$
declare
  v_bad  text := '';
  v_cols text;
  v_grantees oid[];
  r      record;
  n      text;
begin
  -- The two functions this file restates.
  for r in
    select v.sig, v.want_md5, v.want_config, p.oid as poid, md5(p.prosrc) as got,
           p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.order_return_token_ensure(uuid)', 'bb1b6bd6103c3e2289c93bc914c91aeb',
          array['search_path=public, pg_temp', 'lock_timeout=5s']),
        ('public.order_id_for_return_token(uuid)', 'e76f7e511a23501fedbd5d0eda0b813b',
          array['search_path=public, pg_temp'])
      ) v(sig, want_md5, want_config)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want_md5
          or not r.prosecdef
          or r.proconfig is distinct from r.want_config
          or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, config %s, owner %s);',
                               r.sig, r.got, r.prosecdef, r.proconfig, r.owner);
    end if;
    -- Lock-out guard: service_role runs both today; nobody else does (the
    -- function's ACL names service_role, and neither anon, authenticated nor
    -- PUBLIC).
    if r.poid is not null then
      select coalesce(array_agg(a.grantee), array[]::oid[])
        into v_grantees
        from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       where p.oid = r.poid;
      if not ((select o.oid from pg_roles o where o.rolname = 'service_role') = any (v_grantees))
         or (select o.oid from pg_roles o where o.rolname = 'anon') = any (v_grantees)
         or (select o.oid from pg_roles o where o.rolname = 'authenticated') = any (v_grantees)
         or 0::oid = any (v_grantees) then
        v_bad := v_bad || format(' %s.privileges drifted (service_role only);', r.sig);
      end if;
    end if;
  end loop;

  -- The table, as 0389 and 0402 left it.
  if to_regclass('public.order_request_secrets') is null then
    v_bad := v_bad || ' public.order_request_secrets missing;';
  else
    select string_agg(a.attname, ',' order by a.attname collate "C")
      into v_cols
      from pg_attribute a
     where a.attrelid = 'public.order_request_secrets'::regclass
       and a.attnum > 0 and not a.attisdropped;
    if v_cols is distinct from 'created_at,order_request_id,organization_id,public_track_token,return_token,signature_data_url,signature_token,updated_at' then
      v_bad := v_bad || format(' order_request_secrets.columns drifted (found %s);', coalesce(v_cols, 'none'));
    end if;
    if not (select c.relrowsecurity from pg_class c where c.oid = 'public.order_request_secrets'::regclass)
       or exists (select 1 from pg_policy p where p.polrelid = 'public.order_request_secrets'::regclass) then
      v_bad := v_bad || ' order_request_secrets.rls drifted (RLS on, no policy);';
    end if;
    if exists (select 1 from pg_trigger t
                where t.tgrelid = 'public.order_request_secrets'::regclass and not t.tgisinternal) then
      v_bad := v_bad || ' order_request_secrets.triggers drifted (none expected);';
    end if;
    foreach n in array array['select', 'insert', 'update', 'delete'] loop
      if not has_table_privilege('service_role', 'public.order_request_secrets', n) then
        v_bad := v_bad || format(' order_request_secrets.privileges drifted (service_role lost %s);', n);
      end if;
    end loop;
    if has_table_privilege('anon', 'public.order_request_secrets', 'select, insert, update, delete')
       or has_table_privilege('authenticated', 'public.order_request_secrets', 'select, insert, update, delete')
       or exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                   where c.oid = 'public.order_request_secrets'::regclass and a.grantee = 0) then
      v_bad := v_bad || ' order_request_secrets.privileges drifted (anon, authenticated, PUBLIC hold none);';
    end if;
  end if;

  -- What the rule reads.
  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.order_requests'::regclass and a.attname = 'completed_at' and not a.attisdropped) then
    v_bad := v_bad || ' order_requests.completed_at missing;';
  end if;
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.returns'::regclass and a.attname in ('order_request_id', 'status')
         and not a.attisdropped) <> 2 then
    v_bad := v_bad || ' returns.columns drifted (order_request_id, status);';
  end if;

  -- None of the new names exist: this is the first run.
  if exists (select 1 from pg_attribute a
              where a.attrelid = 'public.order_request_secrets'::regclass
                and a.attname = 'return_token_issued_at' and not a.attisdropped) then
    v_bad := v_bad || ' order_request_secrets.return_token_issued_at exists;';
  end if;
  for n in select unnest(array['public._return_link_live(uuid,timestamptz,timestamptz,timestamptz)',
                               'public.order_return_token_fresh(uuid)',
                               'public.order_id_for_any_return_token(uuid)',
                               'public.order_return_link_renew(uuid)'])
  loop
    if to_regprocedure(n) is not null then
      v_bad := v_bad || format(' %s exists;', n);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'S24 preflight refused:%', v_bad
      using errcode = '55000', hint = 's24_preflight';
  end if;
end;
$pre552$;

-- ═══ 1. Lock prelude (see LOCKS) ═══════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the lock lasts until the batch commits.
do $lock552$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.order_request_secrets in access exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock552$;

-- ═══ 2. The issue time ═════════════════════════════════════════════════════
alter table public.order_request_secrets add column return_token_issued_at timestamptz;

comment on column public.order_request_secrets.return_token_issued_at is
  '0552: when the return token was issued (set at every mint and every new issue). Null on a code issued before 0552: such a code is judged by its order''s completed_at, else this row''s created_at (public._return_link_live). No stored row was changed by 0552.';

-- ═══ 3. The rule and its functions ═════════════════════════════════════════
-- 3a. The one rule. Nobody but the functions below (owner postgres) runs it.
create function public._return_link_live(p_order_id uuid, p_issued_at timestamptz, p_created_at timestamptz, p_now timestamptz)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_at timestamptz;
begin
  select coalesce(p_issued_at, o.completed_at, p_created_at)
    into v_at
    from public.order_requests o
   where o.id = p_order_id;
  if v_at is null then
    return false;
  end if;
  -- Issued before the cutoff: not live, whatever returns are open.
  if v_at < timestamptz '2026-09-21 00:00:00+00' then
    return false;
  end if;
  -- Less than 90 days since the issue: live.
  if v_at > p_now - interval '90 days' then
    return true;
  end if;
  -- Older: live only while a return on the order is open.
  return exists (select 1
                   from public.returns r
                  where r.order_request_id = p_order_id
                    and r.status in ('requested', 'approved', 'received'));
end;
$$;

comment on function public._return_link_live(uuid, timestamptz, timestamptz, timestamptz) is
  '0552: whether a return link is live at p_now (the callers pass now()). The issue time is the stamp, else the order''s completed_at, else the row''s created_at. Not live when that time is before 2026-09-21 00:00 UTC; live when it is less than 90 days before p_now; otherwise live only while a return on the order is requested, approved or received. Internal: no API role may run it.';

revoke all on function public._return_link_live(uuid, timestamptz, timestamptz, timestamptz) from public, anon, authenticated, service_role;

-- 3b. The mint: stamps what it issues, and replaces a code that is not live.
create or replace function public.order_return_token_ensure(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_org     uuid;
  v_legacy  uuid;
  v_tok     uuid;
  v_issued  timestamptz;
  v_created timestamptz;
begin
  select o.organization_id, o.return_token into v_org, v_legacy
    from public.order_requests o
   where o.id = p_order_id;
  if v_org is null then
    return null;
  end if;

  -- A row for the order, stamped. Two concurrent calls: the second waits on
  -- the first's row, finds it, and takes the same code below.
  insert into public.order_request_secrets (order_request_id, organization_id, return_token, return_token_issued_at)
  values (p_order_id, v_org, coalesce(v_legacy, gen_random_uuid()), now())
  on conflict (order_request_id) do nothing;

  select s.return_token, s.return_token_issued_at, s.created_at
    into v_tok, v_issued, v_created
    from public.order_request_secrets s
   where s.order_request_id = p_order_id
     for update;

  if v_tok is null then
    -- A row that carries a signature token and no return token yet: the
    -- order column's value (it may be in someone's inbox), else a new one.
    v_tok := coalesce(v_legacy, gen_random_uuid());
    update public.order_request_secrets
       set return_token = v_tok, return_token_issued_at = now(), updated_at = now()
     where order_request_id = p_order_id;
  elsif not public._return_link_live(p_order_id, v_issued, v_created, now()) then
    -- The code is not live: a new one takes its place; the old one opens nothing.
    v_tok := gen_random_uuid();
    update public.order_request_secrets
       set return_token = v_tok, return_token_issued_at = now(), updated_at = now()
     where order_request_id = p_order_id;
  end if;

  return v_tok;
end;
$$;

comment on function public.order_return_token_ensure(uuid) is
  'The order''s requester return token (0389, 0552): minted when the order has none (the legacy order_requests.return_token value, else a new uuid) and stamped at the mint; a live code is returned unchanged; a code that is not live (public._return_link_live) is replaced by a new one, stamped now. service_role only (the return prompt, server/email/return-prompt.ts). Null for an unknown order.';

revoke all on function public.order_return_token_ensure(uuid) from public, anon, authenticated;
grant execute on function public.order_return_token_ensure(uuid) to service_role;

-- 3c. The reader for the places that hand a link out.
create function public.order_return_token_fresh(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '5s'
as $$
begin
  -- Never mints: an order that was never handed over has no code to refresh.
  if not exists (select 1
                   from public.order_request_secrets s
                  where s.order_request_id = p_order_id
                    and s.return_token is not null) then
    return null;
  end if;
  return public.order_return_token_ensure(p_order_id);
end;
$$;

comment on function public.order_return_token_fresh(uuid) is
  '0552: the code a page or an email hands a requester for this order: the live code, a new one (stamped now) when the code is not live, null when the order has no code (never mints one). service_role only.';

revoke all on function public.order_return_token_fresh(uuid) from public, anon, authenticated, service_role;
grant execute on function public.order_return_token_fresh(uuid) to service_role;

-- 3d. The lookup: a code that is not live opens nothing.
create or replace function public.order_id_for_return_token(p_token uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_order uuid;
begin
  if p_token is null then
    return null;
  end if;
  select s.order_request_id into v_order
    from public.order_request_secrets s
   where s.return_token = p_token
     and public._return_link_live(s.order_request_id, s.return_token_issued_at, s.created_at, now());
  return v_order;
end;
$$;

comment on function public.order_id_for_return_token(uuid) is
  'The order a requester return token opens (0397, 0552): null for an unknown code and for a code that is not live (public._return_link_live). service_role only; the web calls it with .rpc() (a POST) so the code never travels in a query string.';

revoke all on function public.order_id_for_return_token(uuid) from public, anon, authenticated;
grant execute on function public.order_id_for_return_token(uuid) to service_role;

-- 3e. The new-link request: which order, then the new code.
create function public.order_id_for_any_return_token(p_token uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_order uuid;
begin
  if p_token is null then
    return null;
  end if;
  select s.order_request_id into v_order
    from public.order_request_secrets s
   where s.return_token = p_token;
  return v_order;
end;
$$;

comment on function public.order_id_for_any_return_token(uuid) is
  '0552: the order a return code belongs to, live or not (null for an unknown code). For the new-link request only, which counts the order''s requests before it issues anything. service_role only; a POST.';

revoke all on function public.order_id_for_any_return_token(uuid) from public, anon, authenticated, service_role;
grant execute on function public.order_id_for_any_return_token(uuid) to service_role;

create function public.order_return_link_renew(p_token uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_order   uuid;
  v_tok     uuid;
  v_issued  timestamptz;
  v_created timestamptz;
begin
  if p_token is null then
    return null;
  end if;
  select s.order_request_id, s.return_token, s.return_token_issued_at, s.created_at
    into v_order, v_tok, v_issued, v_created
    from public.order_request_secrets s
   where s.return_token = p_token
     for update;
  if v_order is null then
    return null;
  end if;
  -- A live code is answered unchanged (the link already in an inbox keeps
  -- working); a code that is not live is replaced, and only once: the old
  -- code is gone after this.
  if public._return_link_live(v_order, v_issued, v_created, now()) then
    return v_tok;
  end if;
  v_tok := gen_random_uuid();
  update public.order_request_secrets
     set return_token = v_tok, return_token_issued_at = now(), updated_at = now()
   where order_request_id = v_order;
  return v_tok;
end;
$$;

comment on function public.order_return_link_renew(uuid) is
  '0552: the code to email for a new-link request made with this code: a live code unchanged, a code that is not live replaced by a new one stamped now (the old one opens nothing afterwards), null for an unknown code. service_role only; a POST.';

revoke all on function public.order_return_link_renew(uuid) from public, anon, authenticated, service_role;
grant execute on function public.order_return_link_renew(uuid) to service_role;

-- ═══ 4. Post-check ═════════════════════════════════════════════════════════
do $post552$
declare
  v_bad text := '';
  v_grantees oid[];
  r     record;
begin
  if not exists (select 1 from pg_attribute a
                  where a.attrelid = 'public.order_request_secrets'::regclass
                    and a.attname = 'return_token_issued_at' and not a.attisdropped
                    and a.atttypid = 'timestamptz'::regtype and not a.attnotnull and not a.atthasdef) then
    v_bad := v_bad || ' order_request_secrets.return_token_issued_at drifted;';
  end if;

  for r in
    select v.sig, v.want_md5, v.want_config, v.want_run, p.oid as poid, md5(p.prosrc) as got,
           p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner
      from (values
        ('public._return_link_live(uuid,timestamptz,timestamptz,timestamptz)', '32bd9d678221bf3ef5398307e0b4ef51',
          array['search_path=public, pg_temp'], false),
        ('public.order_return_token_ensure(uuid)', '6bd6af159627ebcb7d85c8272dd87859',
          array['search_path=public, pg_temp', 'lock_timeout=5s'], true),
        ('public.order_return_token_fresh(uuid)', '1c83404aa5c450df8bec28e7f9cdcb76',
          array['search_path=public, pg_temp', 'lock_timeout=5s'], true),
        ('public.order_id_for_return_token(uuid)', 'daa11e64211d71c993d2c6f5877fd6ff',
          array['search_path=public, pg_temp'], true),
        ('public.order_id_for_any_return_token(uuid)', 'e76f7e511a23501fedbd5d0eda0b813b',
          array['search_path=public, pg_temp'], true),
        ('public.order_return_link_renew(uuid)', 'b0101d7ccb13fc700501ea6157f68a32',
          array['search_path=public, pg_temp', 'lock_timeout=5s'], true)
      ) v(sig, want_md5, want_config, want_run)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
      continue;
    end if;
    if r.got <> r.want_md5
       or not r.prosecdef
       or r.proconfig is distinct from r.want_config
       or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
    select coalesce(array_agg(a.grantee), array[]::oid[])
      into v_grantees
      from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where p.oid = r.poid;
    if ((select o.oid from pg_roles o where o.rolname = 'service_role') = any (v_grantees)) is distinct from r.want_run
       or (select o.oid from pg_roles o where o.rolname = 'anon') = any (v_grantees)
       or (select o.oid from pg_roles o where o.rolname = 'authenticated') = any (v_grantees)
       or 0::oid = any (v_grantees) then
      v_bad := v_bad || format(' %s.privileges drifted;', r.sig);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'S24 post-check refused:%', v_bad
      using errcode = '55000', hint = 's24_postcheck';
  end if;
end;
$post552$;

reset lock_timeout;
