-- The return disposition is applied through close_return only, and a
-- presented order link code is looked up by POST (docket S21).
--
-- ── THE TWO RULES ──────────────────────────────────────────────────────────
-- 1. public.process_return_disposition (the 0359 wrapper) is run by
--    close_return and by nothing else. close_return is SECURITY DEFINER,
--    owned by postgres, and calls the wrapper as its owner after its own
--    checks (member, the Returns module, returns:manage, write access to the
--    order's warehouse, the status, the plan the caller saw); it then appends
--    the 'closed' decision and its caller writes the audit row and tells the
--    requester. No screen, API route, phone build or other database function
--    calls the wrapper (the web's last caller went with returns RX-1, 0394;
--    no phone build ever called it), so EXECUTE for authenticated is taken
--    away. The owner and service_role keep it. This closes the residual
--    recorded at returns RX-4 (0398 K7; SECURITY-INVARIANTS INV-C6).
--    The body ledger.process_return_disposition is not touched: the ledger
--    schema is not served by the API, the body's writes are refused without
--    the flag only the wrapper raises (ledger_only), and its EXECUTE list is
--    part of the ledger fingerprint other suites pin.
-- 2. public.order_for_signature_token(p_token text) is new: the order a
--    presented signature token opens, and how it matched. The web asks it
--    with .rpc(), a POST, so the presented value travels in the request body
--    and is never part of a request address, as the return token lookup has
--    done since 0397 (order_id_for_return_token). It answers
--      {"orderId": <uuid>, "via": "link"}    sha256(p_token) is an order's
--                                            signature_token column: the raw
--                                            token of a printed QR or the
--                                            order page's link
--      {"orderId": <uuid>, "via": "member"}  p_token itself is the column: the
--                                            digest every member reads, which
--                                            installed phones post with their
--                                            sign-in
--      null                                  no order, or a value that is not
--                                            64 hex characters
--    A link is tried first, as the web did. The column is unique
--    (order_requests_signature_token_idx), so at most one order matches each
--    way. What a caller may then do with the order is decided by the web, as
--    before (a link needs no session; the member path needs an entitled
--    signed-in member), and confirm_order_signature still compares the column
--    under its own lock. STABLE, SECURITY DEFINER, search_path '', owner
--    postgres, EXECUTE for service_role only (the web's admin client; the
--    lookup has no member session to check).
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: the wrapper, its body and close_return are the ones this
--      file was proven against (body, security mode, owner, and the exact
--      roles that may run each); close_return is still SECURITY DEFINER; the
--      functions whose text names process_return_disposition are exactly the
--      wrapper and close_return; the unique index on the token column is
--      there; the new name is free.
--   1. order_for_signature_token created, with its grants and comment.
--   2. EXECUTE on public.process_return_disposition(uuid) revoked from
--      authenticated (PUBLIC and anon hold none: stated again), granted to
--      service_role (it holds it: stated again). Its comment says so.
--   3. Post-check: the wrapper and the new function may be run by exactly
--      the owner and service_role; the body's and close_return's lists are as
--      they were (authenticated keeps close_return).
--   4. notify pgrst, 'reload schema' (PostgREST learns the new function and
--      the changed grants at commit).
-- Applied as one transaction (the CLI runs each migration file as one). No
-- row is written, changed or removed; no table, column, policy, trigger, view
-- or sequence is created, dropped or changed; no function body changes.
-- Tier A.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- GRANT, REVOKE, COMMENT and CREATE FUNCTION write the catalogs only. The new
-- function is plpgsql with no row type in its header or declarations, so
-- creating it opens no table. The file takes no lock on any table outside the
-- catalogs, so it has no lock prelude: there is nothing for one to take, and
-- it never queues behind (or in front of) a reader or writer of orders,
-- returns or stock. A close_return or a sign-in in flight is not delayed.
-- scripts/db-concurrency/0516_migration_lock_footprint.sh proves both on the
-- local stack. lock_timeout 900ms bounds anything unforeseen.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint s21_preflight (drift or a second run: nothing
-- applied) or 55000 hint s21_postcheck (nothing applied). Never 40001 or
-- 40P01. A direct call of the wrapper by a member answers 42501 (permission
-- denied for function), as any function they may not run.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Database first, then the web. The web that reads through
-- order_for_signature_token answers every signature link "not found" until
-- the function exists; the web before it never calls the function and never
-- called process_return_disposition, so the database half changes nothing
-- for it.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- Web first (back to the build that does not call the function), then a
-- forward migration: grant execute on the wrapper to authenticated, put its
-- 0359 comment back and drop order_for_signature_token. The migration stays
-- recorded as applied.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_s21$
declare
  v_bad   text := '';
  v_names text;
  r       record;
begin
  -- The three functions: body, security mode, owner, and the exact list of
  -- roles that may run each (a function's only privilege): the wrapper's
  -- changes below, its body's and close_return's do not. Anything else is
  -- drift.
  for r in
    select v.sig, v.want, v.definer, v.want_roles, p.oid as poid, md5(p.prosrc) as got, p.prosecdef,
           pg_get_userbyid(p.proowner) as owner,
           (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                              order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
              from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
      from (values
        ('public.process_return_disposition(uuid)', '7ec76cc98b9cefc31707590071ac14d9', false,
         'authenticated,postgres,service_role'),
        ('ledger.process_return_disposition(uuid)', '69e46c8163600cb55ae70246ca3a85d3', true,
         'authenticated,postgres,service_role'),
        -- the one caller: it must run the wrapper as its owner
        ('public.close_return(uuid,jsonb,bigint)',  'dfdb2be52dfb3be08b42b0cdb6ca2d6e', true,
         'authenticated,postgres')
      ) v(sig, want, definer, want_roles)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or r.owner <> 'postgres' or r.prosecdef <> r.definer then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s);', r.sig, r.got, r.prosecdef, r.owner);
    elsif r.roles is distinct from r.want_roles then
      v_bad := v_bad || format(' %s may be run by %s, not by the expected roles;', r.sig, coalesce(r.roles, 'nobody'));
    end if;
  end loop;

  -- Every function whose text names process_return_disposition: the wrapper
  -- (it calls the body) and close_return (it calls the wrapper, as postgres).
  -- A third one would be a caller this file was not proven against.
  select string_agg(n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')', '; '
                    order by n.nspname, p.proname, oidvectortypes(p.proargtypes)) into v_names
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prokind in ('f', 'p')
     and p.prosrc ilike '%process_return_disposition%';
  if v_names is distinct from 'public.close_return(uuid, jsonb, bigint); public.process_return_disposition(uuid)' then
    v_bad := v_bad || format(' the functions naming process_return_disposition are not the expected ones (%s);',
                             coalesce(v_names, 'none'));
  end if;

  -- The lookup reads the token column through its unique index.
  if not exists (
       select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
        where c.oid = to_regclass('public.order_requests_signature_token_idx')
          and i.indrelid = 'public.order_requests'::regclass and i.indisunique and i.indisvalid) then
    v_bad := v_bad || ' the unique index order_requests_signature_token_idx is missing;';
  end if;

  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
               and p.proname = 'order_for_signature_token') then
    v_bad := v_bad || ' order_for_signature_token already exists;';
  end if;

  if v_bad <> '' then
    raise exception 's21_preflight:%', v_bad using errcode = '55000', hint = 's21_preflight';
  end if;
end
$pre_s21$;

-- ═══ 1. order_for_signature_token ══════════════════════════════════════════
create function public.order_for_signature_token(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_digest text;
  v_order  uuid;
begin
  -- 64 hex characters: the shape of every signature token and of every
  -- digest. Anything else is no order, and nothing is read.
  if p_token is null or p_token !~ '^[0-9A-Fa-f]{64}$' then
    return null;
  end if;

  -- A link: the column holds sha256(raw token) as 64 lowercase hex (the mint
  -- since 0389; every older token since 0392).
  v_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8')), 'hex');
  select o.id into v_order
    from public.order_requests o
   where o.signature_token = v_digest;
  if v_order is not null then
    return pg_catalog.jsonb_build_object('orderId', v_order, 'via', 'link');
  end if;

  -- The member path: the presented value is the column itself.
  select o.id into v_order
    from public.order_requests o
   where o.signature_token = p_token;
  if v_order is not null then
    return pg_catalog.jsonb_build_object('orderId', v_order, 'via', 'member');
  end if;

  return null;
end;
$$;

-- A new function starts with EXECUTE for PUBLIC plus the default grants.
revoke all on function public.order_for_signature_token(text) from public, anon, authenticated, service_role;
grant execute on function public.order_for_signature_token(text) to service_role;

comment on function public.order_for_signature_token(text) is
  'Docket S21 (0516): the order a presented signature token opens and how it matched, as {"orderId", "via"}: via '
  '"link" when sha256(p_token) is the order''s signature_token column (the raw token of a printed QR or the order '
  'page''s link), else via "member" when p_token is the column itself (the digest every member reads, which '
  'installed phones post with their sign-in); null for no order or a value that is not 64 hex characters. Called by '
  'the web''s admin client with .rpc() (a POST), so the presented value never reaches a URL or a query string. What '
  'the caller may do with the order is the web''s rule, and confirm_order_signature compares the column again under '
  'its lock. STABLE, SECURITY DEFINER, search_path '''', EXECUTE to service_role only.';

-- ═══ 2. The disposition wrapper: close_return is the one path ══════════════
revoke all on function public.process_return_disposition(uuid) from public, anon, authenticated;
grant execute on function public.process_return_disposition(uuid) to service_role;

comment on function public.process_return_disposition(uuid) is
  'Stock-ledger RPC (0359 wrapper): raises stockpilot.ledger for the call, runs ledger.process_return_disposition as '
  'the caller, then restores the previous value. Its one caller is close_return (SECURITY DEFINER), which runs it as '
  'its owner after its own checks and records the close. Since 0516 (docket S21) no member may run it directly: '
  'EXECUTE to service_role only (authenticated revoked; no screen, API route or phone build calls it). Name, '
  'signature, return type and INVOKER are unchanged.';

-- ═══ 3. Post-check ═════════════════════════════════════════════════════════
-- The roles that may run each function, exactly.
do $post_s21$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.want_roles,
           (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                              order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
              from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
      from (values
        ('public.process_return_disposition(uuid)', 'postgres,service_role'),
        ('public.order_for_signature_token(text)',  'postgres,service_role'),
        -- unchanged: the body, and the one path members keep
        ('ledger.process_return_disposition(uuid)', 'authenticated,postgres,service_role'),
        ('public.close_return(uuid,jsonb,bigint)',  'authenticated,postgres')
      ) v(sig, want_roles)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.roles is distinct from r.want_roles then
      v_bad := v_bad || format(' %s may be run by %s, expected %s;', r.sig, coalesce(r.roles, 'nobody'), r.want_roles);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's21_postcheck:%', v_bad using errcode = '55000', hint = 's21_postcheck';
  end if;
end
$post_s21$;

-- PostgREST learns the new function and the changed grants at commit.
notify pgrst, 'reload schema';

reset lock_timeout;
