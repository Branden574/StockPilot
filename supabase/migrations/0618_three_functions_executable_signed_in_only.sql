-- 0618_three_functions_executable_signed_in_only.sql
--
-- Three read-only helper functions are executable by signed-in roles only
-- (docket S145). They have no signed-out purpose: the web and the phone call
-- get_dashboard_summary through a signed-in session, default_bin_for has no
-- caller, and format_cycle_count_number is called only by the SECURITY
-- DEFINER assignment trigger function, which runs as its owner. All three
-- run as the caller, so the table rules decide what a call reads; this file
-- takes the function-level grant away from PUBLIC and anon as well, so a
-- later change to a table rule cannot open them to a signed-out caller.
--
--   * public.get_dashboard_summary(uuid)
--   * public.default_bin_for(uuid, text)
--   * public.format_cycle_count_number(bigint)
--
-- Nothing else changes. No function body, no table, no policy, no trigger.
-- The constants function the permission-table guard trigger calls as the
-- writing role is deliberately not touched: no grant line names it, and the
-- test of this file pins its grants as they were.
--
-- WHAT A DEPLOYER MUST NOT DO AFTERWARDS. Do not grant EXECUTE on any of the
-- three back to PUBLIC or anon. Run the file once; a second run is refused.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   0. Preflight (55000, hint s145_preflight, nothing applied): each of the
--      three exists with the pinned identity arguments, body (md5), security
--      mode (invoker), search_path and owner; the only grantees of each are
--      PUBLIC, the owner, anon, authenticated and service_role; at least one
--      of PUBLIC and anon still holds EXECUTE on at least one of them (a
--      second run is refused); authenticated and service_role can execute
--      all three.
--   1. REVOKE EXECUTE from PUBLIC and anon; GRANT EXECUTE to authenticated
--      and service_role (restated).
--   2. Post-check (55000, hint s145_postcheck): each function's EXECUTE
--      holders are exactly the owner, authenticated and service_role; the
--      bodies are unchanged.
--   3. A PostgREST schema reload (function grants are part of its cache).
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- GRANT and REVOKE on a function take no table lock, and nothing here
-- creates a trigger or alters a policy, so there is no lock prelude (the
-- footprint is checked in the test file by reading the locks the statements
-- leave). lock_timeout 900ms bounds anything unforeseen.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s145_preflight: drift, a second run, or an unknown grantee;
--   nothing applied.
-- 55000 hint s145_postcheck: the file did not leave the intended state;
--   nothing applied.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0519 (the newest get_dashboard_summary), 0358 and 0018.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre618$
declare
  v_bad  text := '';
  v_open boolean := false;
  v_g    oid[];
  r      record;
begin
  for r in
    select v.sig, v.want_args, v.want_md5, v.want_vol, p.oid as poid,
           pg_get_function_identity_arguments(p.oid) as got_args,
           md5(p.prosrc) as got_md5, p.prosecdef, p.proconfig, p.provolatile,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.get_dashboard_summary(uuid)',     'p_org_id uuid',                          '8e948f3252f088bc9847c0d022e8f359', 's'),
        ('public.default_bin_for(uuid,text)',      'p_warehouse_id uuid, p_bin_type text',   '8d1654cf6c6739a6c6e156c15772da72', 's'),
        ('public.format_cycle_count_number(bigint)', 'p_number bigint',                      'fe9a89dbbca4e2e73175e322303bff64', 'i')
      ) v(sig, want_args, want_md5, want_vol)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
      continue;
    end if;
    if r.got_args <> r.want_args
       or r.got_md5 <> r.want_md5
       or r.prosecdef
       or r.provolatile::text <> r.want_vol
       or r.proconfig is distinct from array['search_path=public']
       or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (args %s, md5 %s, definer %s, config %s, owner %s);',
                               r.sig, r.got_args, r.got_md5, r.prosecdef, r.proconfig, r.owner);
    end if;
    -- The holders, read from the ACL (a function has one privilege).
    select coalesce(array_agg(distinct a.grantee), array[]::oid[]) into v_g
      from pg_proc p2, aclexplode(coalesce(p2.proacl, acldefault('f', p2.proowner))) a
     where p2.oid = r.poid;
    -- Only the grantees this file knows.
    if exists (select 1 from unnest(v_g) g
                where g <> 0
                  and g not in (select o.oid from pg_roles o
                                 where o.rolname in ('postgres', 'anon', 'authenticated', 'service_role'))) then
      v_bad := v_bad || format(' %s grantees drifted;', r.sig);
    end if;
    if 0 = any (v_g) or (select o.oid from pg_roles o where o.rolname = 'anon') = any (v_g) then
      v_open := true;
    end if;
    if not (0 = any (v_g) or (select o.oid from pg_roles o where o.rolname = 'authenticated') = any (v_g))
       or not (0 = any (v_g) or (select o.oid from pg_roles o where o.rolname = 'service_role') = any (v_g)) then
      v_bad := v_bad || format(' %s executable by authenticated and service_role lost;', r.sig);
    end if;
  end loop;

  if not v_open and v_bad = '' then
    v_bad := ' already applied (neither PUBLIC nor anon holds EXECUTE on any of the three);';
  end if;

  if v_bad <> '' then
    raise exception 'S145 preflight refused:%', v_bad
      using errcode = '55000', hint = 's145_preflight';
  end if;
end;
$pre618$;

-- ═══ 1. The grants ══════════════════════════════════════════════════════════
revoke execute on function public.get_dashboard_summary(uuid) from public, anon;
revoke execute on function public.default_bin_for(uuid, text) from public, anon;
revoke execute on function public.format_cycle_count_number(bigint) from public, anon;

grant execute on function public.get_dashboard_summary(uuid) to authenticated, service_role;
grant execute on function public.default_bin_for(uuid, text) to authenticated, service_role;
grant execute on function public.format_cycle_count_number(bigint) to authenticated, service_role;

-- ═══ 2. Post-check ══════════════════════════════════════════════════════════
do $post618$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.want_md5, p.oid as poid, md5(p.prosrc) as got_md5,
           (select string_agg(distinct case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end,
                              ',' order by case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end)
              from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
             ) as holders
      from (values
        ('public.get_dashboard_summary(uuid)',       '8e948f3252f088bc9847c0d022e8f359'),
        ('public.default_bin_for(uuid,text)',        '8d1654cf6c6739a6c6e156c15772da72'),
        ('public.format_cycle_count_number(bigint)', 'fe9a89dbbca4e2e73175e322303bff64')
      ) v(sig, want_md5)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.holders is distinct from 'authenticated,postgres,service_role' or r.got_md5 <> r.want_md5 then
      v_bad := v_bad || format(' %s drifted (holders %s, md5 %s);', r.sig, coalesce(r.holders, 'none'), r.got_md5);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'S145 post-check refused:%', v_bad
      using errcode = '55000', hint = 's145_postcheck';
  end if;
end;
$post618$;

notify pgrst, 'reload schema';

reset lock_timeout;
