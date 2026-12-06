-- 0506_retry_keys_read_by_managers.sql
--
-- Retry-key rows are read by an organization's managers and above (docket
-- S104). No row of any table changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $s104_pre$): the table's two rules, its privileges and
--    the readers below (public and ledger) are the ones this file was
--    written against; else 55000 (hint s104_pre) before anything changes. A
--    second run stops here too (the read rule is no longer the one pinned).
-- 1. idempotency_keys_select is restated: for signed-in callers only, and
--    the row's organization must be one where the caller is a manager or
--    above (has_org_role(organization_id, 'manager'): accepted, not
--    disabled, no expired act-as seat). It was any accepted member. The
--    write rule (managers) is unchanged.
-- 2. Post-check (block $s104_post$): the rule is this file's, or 55000.
--
-- Readers, checked in the preflight (every function in the public and ledger
-- schemas whose body names the table): the four that read it as the caller
-- are pinned by md5. public.draft_order_shortfall_pos,
-- public.start_targeted_recount and ledger.distribute_bundle refuse anyone
-- below manager before they read it; ledger.post_receipt_v2 reads it FOR
-- UPDATE, which the write rule (managers and above) already limits to
-- managers, and then refuses anyone below manager. The four return
-- functions that read it are SECURITY DEFINER (they read as their owner);
-- the web reads it only with the service role (the weekly digest's claim);
-- the phone never.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- None change. The table keeps SELECT, INSERT and UPDATE for authenticated
-- and all for service_role; anon holds none.
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- Staff and viewers, through the Data API only: they now read no retry-key
-- rows (an empty list, as for any row a rule hides). No app screen reads
-- them.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- ALTER POLICY takes ACCESS EXCLUSIVE on idempotency_keys and, through
-- supautils, on every table supautils.policy_grants lists for this role
-- (auth, storage and realtime tables). The prelude takes all of those at
-- once, NOWAIT, retrying up to 40 times with a 50 to 150 ms pause that holds
-- nothing (the 0463 pattern); no later statement takes a new table lock.
-- lock_timeout 900ms ends the file with 55P03 and nothing applied if a
-- table stays busy; run it again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: one read rule restated. No row written; nothing dropped. Revert:
-- rollout kit revert/0506.

set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $s104_pre$
declare
  v_bad text := '';
  v_txt text;
begin
  -- The two rules, deparsed in a block that is always undone, with
  -- search_path pinned inside it (variables keep their values).
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(p.polname || '|' || p.polcmd::text || '|' || p.polpermissive::text || '|'
                      || p.polroles::regrole[]::text || '|'
                      || md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '-')) || '|'
                      || md5(coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-')), E'\n' order by p.polname)
      into v_txt
      from pg_policy p
     where p.polrelid = to_regclass('public.idempotency_keys');
    raise exception using errcode = 'XX104', message = 'undo';
  exception when sqlstate 'XX104' then
    null;
  end;
  if v_txt is distinct from
       'idempotency_keys_select|r|true|{-}|9d9e7ad57287a610c4fca6129ac89acc|336d5ebc5436534e61d16e63ddfca327' || E'\n' ||
       'idempotency_keys_write|*|true|{authenticated}|1e45d3bed706126e5ed46728e7423543|336d5ebc5436534e61d16e63ddfca327' then
    v_bad := v_bad || format(' the idempotency_keys rules differ (%s);', coalesce(v_txt, 'none'));
  end if;

  select (select array_agg(a::text order by a::text) from unnest(c.relacl) a)::text
    into v_txt
    from pg_class c where c.oid = to_regclass('public.idempotency_keys');
  if v_txt is distinct from '{authenticated=arw/postgres,postgres=arwdDxtm/postgres,service_role=arwdDxtm/postgres}' then
    v_bad := v_bad || format(' the idempotency_keys privileges differ (%s);', coalesce(v_txt, 'none'));
  end if;

  -- The functions in public and ledger that name the table: the four
  -- caller-run ones are the manager-gated bodies read for this file, the
  -- rest are definers. Names are printed with search_path pinned (public,
  -- extensions) in a block that is always undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(p.oid::regprocedure::text || '|' || p.prosecdef::text
                      || case when p.prosecdef then '' else '|' || md5(p.prosrc) end, E'\n' order by p.oid::regprocedure::text)
      into v_txt
      from pg_proc p
     where p.pronamespace in ('public'::regnamespace, 'ledger'::regnamespace)
       and p.prosrc ~* 'idempotency_keys'
       and p.proname not in ('tg_idempotency_keys_guard');
    raise exception using errcode = 'XX104', message = 'undo';
  exception when sqlstate 'XX104' then
    null;
  end;
  if v_txt is distinct from
       'approve_return(uuid,integer,jsonb,boolean)|true' || E'\n' ||
       'change_return_replacement(uuid,integer,jsonb,text,text,jsonb)|true' || E'\n' ||
       'create_requester_return_request(uuid,jsonb,uuid,jsonb)|true' || E'\n' ||
       'create_return_request(uuid,jsonb,uuid)|true' || E'\n' ||
       'draft_order_shortfall_pos(uuid,jsonb,text)|false|7434557682c40aa984ef27d90fa77e22' || E'\n' ||
       'ledger.distribute_bundle(uuid,numeric,uuid,boolean,uuid,text,text)|false|52aa32489d62af5c89355b67f6493ea3' || E'\n' ||
       'ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text)|false|43d8753704c547012befef950747b965' || E'\n' ||
       'start_targeted_recount(uuid,uuid[],uuid[],text,text)|false|5096548529d92d7a7e8aec2b4791e305' then
    v_bad := v_bad || format(' the functions that read idempotency_keys differ (%s);', coalesce(v_txt, 'none'));
  end if;

  if v_bad <> '' then
    raise exception 's104_pre:%', v_bad using errcode = '55000', hint = 's104_pre';
  end if;
end
$s104_pre$;

-- ═══ Lock prelude (see LOCKS above) ════════════════════════════════════════
do $s104_lock$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.idempotency_keys in access exclusive mode nowait;
      if v_grants is not null then
        for v_name in
          select jsonb_array_elements_text(coalesce(v_grants::jsonb -> current_user::text, '[]'::jsonb))
        loop
          v_rel := to_regclass(v_name);
          if v_rel is not null then
            execute format('lock table only %s in access exclusive mode nowait', v_rel);
          end if;
        end loop;
      end if;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $s104_lock$;

-- ═══ 1. The read rule: managers and above ══════════════════════════════════
alter policy idempotency_keys_select on public.idempotency_keys
  to authenticated
  using (( SELECT has_org_role(idempotency_keys.organization_id, 'manager'::text) AS has_org_role));

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $s104_post$
declare
  v_txt text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(p.polname || '|' || p.polcmd::text || '|' || p.polpermissive::text || '|'
                      || p.polroles::regrole[]::text || '|'
                      || md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '-')) || '|'
                      || md5(coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-')), E'\n' order by p.polname)
      into v_txt
      from pg_policy p
     where p.polrelid = 'public.idempotency_keys'::regclass;
    raise exception using errcode = 'XX104', message = 'undo';
  exception when sqlstate 'XX104' then
    null;
  end;
  if v_txt is distinct from
       'idempotency_keys_select|r|true|{authenticated}|1e45d3bed706126e5ed46728e7423543|336d5ebc5436534e61d16e63ddfca327' || E'\n' ||
       'idempotency_keys_write|*|true|{authenticated}|1e45d3bed706126e5ed46728e7423543|336d5ebc5436534e61d16e63ddfca327' then
    raise exception 's104_post: the rules are not this file''s (%)', coalesce(v_txt, 'none')
      using errcode = '55000', hint = 's104_post';
  end if;
end
$s104_post$;
