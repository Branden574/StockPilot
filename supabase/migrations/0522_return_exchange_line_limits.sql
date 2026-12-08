-- How many units of each line of an order can still be exchanged, as one
-- read for the server (docket B21 part 13.15, and B109 part 1).
--
-- ── WHAT A PERSON SEES TODAY ───────────────────────────────────────────────
-- Every unit of an order line may be exchanged once. When a replacement was
-- handed over under a return that was later cancelled, the customer kept
-- that unit, so it can only be returned from then on. The return forms do
-- not know this: the requester forms (return link, customer portal, a
-- member's own order) and the staff Create return screens on the web and
-- the phone still offer Exchange on such a line, and the request is refused
-- only after it is sent ("This item already got a replacement on an earlier
-- return, so it can only be returned now." or "Only N of these can still be
-- exchanged; ..."). Nothing wrong is written; the person picks Return only
-- and sends again.
-- The reason is that only the database knows the number. It is worked out by
-- public._return_exchange_line_budget (0396), which no API role may run,
-- the service role included, and public.return_exchange_options (0397) only
-- leaves a used-up line out of the sizes it lists: it gives no number, and a
-- line with no sizes to offer is left out of it for other reasons too.
--
-- ── WHAT THIS ADDS ─────────────────────────────────────────────────────────
-- One new function, public.return_exchange_line_limits(p_order_id uuid),
-- answering jsonb:
--     [{"orderRequestLineId": <uuid>, "exchangeable": <number>}, ...]
-- one entry for every line of the order that had anything handed over, in
-- line id order. "exchangeable" is the room the create gives a new return on
-- that line today: _return_exchange_line_budget for no return (the nil uuid,
-- exactly as return_exchange_options asks it), never below 0. A line with
-- nothing handed over is left out. An unknown or missing order answers [].
-- It reads only. It changes nothing about what a return may do: the create
-- (_return_exchange_create) stays the one authority and still refuses
-- exchange_already_sent under its own lock; this number is read when a form
-- opens and may be out of date by the time the form is sent.
--
-- Posture, the same as return_exchange_options and order_id_for_return_token:
-- STABLE, SECURITY DEFINER (the budget has no EXECUTE for any API role),
-- owned by postgres, EXECUTE for the service role only. It asks no question
-- about the caller because no member, portal customer or signed-out visitor
-- can run it: the web resolves the return link, the portal customer or the
-- member and their access to the order first, and only then asks with its
-- service client. search_path is empty and every name is written in full
-- (0516's form; the two older functions have public, pg_temp).
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: the three functions this one stands on are the ones it was
--      proven against (body, security mode, settings, owner and who may run
--      each): _return_exchange_line_budget, _return_exchange_fulfilled (the
--      budget reads it) and return_exchange_options (the two must agree);
--      the two order line columns read exist; no function of this name
--      exists yet.
--   1. The function, its REVOKE and GRANT, and its comment.
--   2. Post-check: the body, mode, settings, owner, return type and the roles
--      that may run it.
-- Applied as one transaction (the CLI runs each migration file as one). No
-- row is written, changed or removed. No table, column, policy, trigger,
-- view or sequence is created, dropped or changed, and no existing function
-- is replaced or re-granted.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- CREATE FUNCTION, REVOKE, GRANT and COMMENT on a function write the
-- catalogs only, and the two checks read only the catalogs. The file takes
-- no lock on any table outside the catalogs, so it has no lock prelude: it
-- never queues behind (or in front of) a reader or writer of orders or
-- returns. scripts/db-concurrency/0522_migration_lock_footprint.sh proves
-- both on a local stack. lock_timeout 900ms bounds anything unforeseen.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint b21_preflight (drift or a second run: nothing
-- applied) or 55000 hint b21_postcheck (nothing applied). Never 40001 or
-- 40P01. The function raises nothing of its own.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Database only. No web or phone build reads or calls this function yet, so
-- nothing else ships with it and the order does not matter. The forms that
-- will read it come in their own change and must treat a missing function
-- or a failed read as "no limit known" (today's behaviour), so they are
-- safe on either side of this push.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration: drop function public.return_exchange_line_limits(uuid)
-- (after the web no longer calls it, or tolerates it missing). Nothing else
-- to put back. The migration stays recorded as applied.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_b21$
declare
  v_bad text := '';
  r     record;
begin
  -- The functions this one stands on: body, security mode, settings, owner
  -- and the exact list of roles that may run each.
  for r in
    select v.sig, v.want, v.definer, v.want_roles, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner,
           (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                              order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
              from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
      from (values
        ('public._return_exchange_line_budget(uuid,uuid)', 'a19c4994d724a227dfbb5d35b7f0d7c0', false, 'postgres'),
        ('public._return_exchange_fulfilled(uuid)',        'dc2e72b4986dca15bb400e22cc140ab6', false, 'postgres'),
        ('public.return_exchange_options(uuid)',           'fc8becfb40a84ff7746522e8c5f01838', true,  'postgres,service_role')
      ) v(sig, want, definer, want_roles)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or r.owner <> 'postgres' or r.prosecdef <> r.definer
          or r.proconfig is distinct from array['search_path=public, pg_temp'] then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, settings %s);',
                               r.sig, r.got, r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'));
    elsif r.roles is distinct from r.want_roles then
      v_bad := v_bad || format(' %s may be run by %s, not by the expected roles;', r.sig, coalesce(r.roles, 'nobody'));
    end if;
  end loop;

  -- The two order line columns the new function reads.
  if not exists (
       select 1 from pg_attribute a
        where a.attrelid = to_regclass('public.order_request_lines')
          and a.attname = 'order_request_id' and not a.attisdropped
          and a.atttypid = 'uuid'::regtype) then
    v_bad := v_bad || ' order_request_lines.order_request_id is not a uuid;';
  end if;
  if not exists (
       select 1 from pg_attribute a
        where a.attrelid = to_regclass('public.order_request_lines')
          and a.attname = 'quantity_fulfilled' and not a.attisdropped
          and a.atttypid = 'numeric'::regtype) then
    v_bad := v_bad || ' order_request_lines.quantity_fulfilled is not a numeric;';
  end if;

  -- A second run, or a function of this name from somewhere else.
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
               and p.proname = 'return_exchange_line_limits') then
    v_bad := v_bad || ' return_exchange_line_limits already exists;';
  end if;

  if v_bad <> '' then
    raise exception 'b21_preflight:%', v_bad using errcode = '55000', hint = 'b21_preflight';
  end if;
end
$pre_b21$;

-- ═══ 1. The function ═══════════════════════════════════════════════════════
-- md5(prosrc) 786e7655982afbd52d9fc9272665028b.
create function public.return_exchange_line_limits(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  -- The nil uuid names no return, so every live return counts: the room a
  -- new return's create finds on the line (return_exchange_options asks the
  -- same way). The budget may be negative; the create floors it at 0 too.
  return coalesce((
    select jsonb_agg(jsonb_build_object('orderRequestLineId', b.id, 'exchangeable', b.exchangeable) order by b.id)
      from (select l.id,
                   trim_scale(greatest(public._return_exchange_line_budget(
                                         '00000000-0000-0000-0000-000000000000'::uuid, l.id), 0)) as exchangeable
              from public.order_request_lines l
             where l.order_request_id = p_order_id
               and coalesce(l.quantity_fulfilled, 0) > 0) b), '[]'::jsonb);
end;
$$;

-- A new function starts with EXECUTE for PUBLIC plus the default grants.
revoke all on function public.return_exchange_line_limits(uuid) from public, anon, authenticated, service_role;
grant execute on function public.return_exchange_line_limits(uuid) to service_role;

comment on function public.return_exchange_line_limits(uuid) is
  'Docket B21 13.15 and B109 part 1 (0522): for an order, how many units of each line can still be exchanged, as '
  '[{"orderRequestLineId", "exchangeable"}] in line id order, one entry per line with anything handed over. '
  'exchangeable is _return_exchange_line_budget for no return (the nil uuid, as return_exchange_options asks it), '
  'floored at 0: the room the create gives a new return on that line now. 0 means the line can only be returned (its '
  'units are on other returns, or already got a replacement under a cancelled return). An unknown order answers []. '
  'Read only, for the return forms; the create stays the authority and still refuses exchange_already_sent under its '
  'lock. The server resolves the return link, portal customer or member and their access to the order before it '
  'asks. STABLE, SECURITY DEFINER, search_path '''', EXECUTE to service_role only.';

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $post_b21$
declare
  v_bad text := '';
  r     record;
begin
  select p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.provolatile, p.proconfig,
         pg_get_userbyid(p.proowner) as owner, pg_get_function_result(p.oid) as result,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
    into r
    from (select 1) one
    left join pg_proc p on p.oid = to_regprocedure('public.return_exchange_line_limits(uuid)');
  if r.poid is null then
    v_bad := v_bad || ' the function is missing;';
  else
    if r.got is distinct from '786e7655982afbd52d9fc9272665028b' then
      v_bad := v_bad || format(' the body is not the one this file states (md5 %s);', coalesce(r.got, 'none'));
    end if;
    if r.owner is distinct from 'postgres' or r.prosecdef is not true or r.provolatile is distinct from 's'
       or r.result is distinct from 'jsonb' or r.proconfig is distinct from array['search_path=""'] then
      v_bad := v_bad || format(' definer %s, volatility %s, owner %s, answers %s, settings %s;',
                               r.prosecdef, r.provolatile, r.owner, r.result, coalesce(r.proconfig::text, 'none'));
    end if;
    if r.roles is distinct from 'postgres,service_role' then
      v_bad := v_bad || format(' may be run by %s, expected postgres,service_role;', coalesce(r.roles, 'nobody'));
    end if;
  end if;
  if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
        and p.proname = 'return_exchange_line_limits') <> 1 then
    v_bad := v_bad || ' more than one function of this name;';
  end if;
  if v_bad <> '' then
    raise exception 'b21_postcheck:%', v_bad using errcode = '55000', hint = 'b21_postcheck';
  end if;
end
$post_b21$;

-- PostgREST learns the new function at commit.
notify pgrst, 'reload schema';

reset lock_timeout;
