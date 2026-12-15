-- 0628_members_without_authenticator_list.sql
--
-- Adds one read function: public.members_without_authenticator(organization).
-- An admin of an organization who holds the members:invite permission reads
-- the members of that organization who have no verified authenticator, and,
-- for each, whether the organization's setting asks that member's role for
-- one. No table, column, index, rule, trigger or privilege of any table
-- changes, and nothing is dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   public.members_without_authenticator(p_organization_id uuid)
--     returns table (member_id uuid, user_id uuid, role text,
--                    accepted_at timestamptz, asked boolean)
--     SECURITY DEFINER, STABLE, search_path = '' (the body qualifies every name).
-- Rows: the memberships of the organization that are accepted, that have no
-- support seat end (impersonation_expires_at is null: a live or an expired
-- support seat is not a member of the organization's own people), whose
-- account is not disabled (user_profiles.disabled_at is null), and whose
-- account has no row in auth.mfa_factors with status verified (an unverified
-- factor does not count as set up). The same population the survey query K1
-- reads. No name and no email is returned: the caller matches the ids to the
-- member list the Team page already loads.
-- asked: the organization's setting asks this role for an authenticator, by
-- the rule the apps and 0413 (set_order_catalog_visibility) use: everyone
-- under all_required, owners and admins under admins_required, no one under
-- optional; a setting that is none of the three words is read as
-- all_required (the strictest), as 0413 and packages/core enforcedMfaPolicy
-- do.
--
-- ── WHO MAY CALL ──────────────────────────────────────────────────────────
-- A signed-in account that is an admin (or owner) of the organization, holds
-- members:invite there (has_permission: the owner holds every permission by
-- role; the admin role holds it by default, an owner or admin may switch it
-- off per person or per role), and passes
-- public.security_events_reader_check(organization), the check the security
-- events reads make: where the setting asks the caller for an authenticator,
-- the session must be at the second step (hints mfa_required, aal2_required).
-- Everyone else is refused with 42501 and the message
-- members_without_authenticator_not_allowed, the style of the sibling reads
-- security_events_for_organization (0472): the role gate in the body, then
-- the check. A disabled account, an unaccepted invitation and an expired
-- support seat fail has_org_role. The function reads the caller from
-- auth.uid(), so the service role (no account) is refused as well.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: revoked from public and anon; executable by authenticated
-- and service_role (the repository convention for a function the signed-in
-- app calls with its own client).
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight (55000, hint s131_preflight, nothing applied): the three
--      helpers the body calls are the bodies this file was written against
--      (md5 of prosrc, SECURITY DEFINER, owner postgres, search_path as
--      pinned); the columns it reads exist; the function does not exist yet
--      (a second run stops here).
--   1. The function, its comment and its grants. CREATE FUNCTION takes no
--      table lock.
--   2. Post-check (55000, hint s131_postcheck): the function is as intended
--      (shape, owner, search path, grants, comment).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- Additive; nothing calls it until the web and phone changes that read it are
-- live, so it may be applied before or after them.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre628$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',              '10422b29a6e15acd003d4f11ed28e90c', array['search_path=public']),
        ('public.has_permission(uuid,text)',            'cc0accdad7e2fdf4f88aa82aa887e85f', array['search_path=public']),
        ('public.security_events_reader_check(uuid)',   'c19c9c68f5e04751b75d14836f69801b', array['search_path=""'])
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or not r.prosecdef or r.owner <> 'postgres' or r.proconfig is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.proconfig);
    end if;
  end loop;

  for r in
    select v.tbl, v.col
      from (values
        ('public.organization_members', 'impersonation_expires_at'),
        ('public.organization_members', 'accepted_at'),
        ('public.organization_members', 'role'),
        ('public.user_profiles', 'disabled_at'),
        ('public.organizations', 'mfa_policy'),
        ('auth.mfa_factors', 'status'),
        ('auth.mfa_factors', 'user_id')
      ) v(tbl, col)
     where not exists (
       select 1 from pg_attribute a
        where a.attrelid = to_regclass(v.tbl) and a.attname = v.col and not a.attisdropped)
  loop
    v_bad := v_bad || format(' %s.%s missing;', r.tbl, r.col);
  end loop;

  if to_regprocedure('public.members_without_authenticator(uuid)') is not null then
    v_bad := v_bad || ' public.members_without_authenticator(uuid) exists;';
  end if;

  if v_bad <> '' then
    raise exception 's131_preflight:%', v_bad using errcode = '55000', hint = 's131_preflight';
  end if;
end
$pre628$;

-- ═══ 1. The function ════════════════════════════════════════════════════════
create function public.members_without_authenticator(p_organization_id uuid)
returns table (
  member_id    uuid,
  user_id      uuid,
  role         text,
  accepted_at  timestamptz,
  asked        boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_policy text;
begin
  -- The role and permission gate, in this body; the check below repeats the
  -- role and adds the authenticator rule.
  if auth.uid() is null or p_organization_id is null
     or not coalesce(public.has_org_role(p_organization_id, 'admin'), false)
     or not coalesce(public.has_permission(p_organization_id, 'members:invite'), false) then
    raise exception 'members_without_authenticator_not_allowed' using errcode = '42501';
  end if;
  perform public.security_events_reader_check(p_organization_id);

  select o.mfa_policy::text into v_policy
    from public.organizations o where o.id = p_organization_id;
  if v_policy is null or v_policy not in ('optional', 'admins_required', 'all_required') then
    v_policy := 'all_required';
  end if;

  return query
    select m.id, m.user_id, m.role, m.accepted_at,
           (v_policy = 'all_required' or (v_policy = 'admins_required' and m.role in ('owner', 'admin')))
      from public.organization_members m
      join public.user_profiles p on p.id = m.user_id
                                 and p.disabled_at is null
     where m.organization_id = p_organization_id
       and m.accepted_at is not null
       and m.impersonation_expires_at is null
       and not exists (select 1 from auth.mfa_factors f
                        where f.user_id = m.user_id
                          and f.status = 'verified')
     order by m.accepted_at, m.id;
end;
$$;

revoke all on function public.members_without_authenticator(uuid) from public, anon;
grant execute on function public.members_without_authenticator(uuid) to authenticated, service_role;

comment on function public.members_without_authenticator(uuid) is
  'The members of an organization who have no verified authenticator (0628): accepted, not disabled, not a support seat; with the member id, account id, role, acceptance time and whether the organization''s setting asks that role for one. For an admin who holds members:invite, with the second step held where the setting asks it of the caller: 42501 for anyone else. No name, no email.';

-- ═══ 2. Post-check ══════════════════════════════════════════════════════════
do $post628$
declare
  v_bad text := '';
  r     record;
begin
  select p.oid, p.prosecdef, p.provolatile, p.proconfig, pg_get_userbyid(p.proowner) as owner,
         pg_get_function_result(p.oid) as res
    into r
    from pg_proc p where p.oid = to_regprocedure('public.members_without_authenticator(uuid)');
  if r.oid is null then
    v_bad := v_bad || ' public.members_without_authenticator(uuid) missing;';
  else
    if not r.prosecdef or r.provolatile <> 's' or r.owner <> 'postgres'
       or r.proconfig is distinct from array['search_path=""'] then
      v_bad := v_bad || ' public.members_without_authenticator(uuid) drifted;';
    end if;
    if r.res <> 'TABLE(member_id uuid, user_id uuid, role text, accepted_at timestamp with time zone, asked boolean)' then
      v_bad := v_bad || ' public.members_without_authenticator(uuid) result drifted;';
    end if;
    -- The only privilege a function has is the one to run it: the holders are
    -- the owner, authenticated and service_role, and neither public nor anon.
    if (select string_agg(h.holder, ',' order by h.holder)
          from (select case a.grantee when 0 then 'public' else a.grantee::regrole::text end as holder
                  from pg_proc p2, aclexplode(p2.proacl) a where p2.oid = r.oid) h)
       is distinct from 'authenticated,postgres,service_role' then
      v_bad := v_bad || ' public.members_without_authenticator(uuid) grants drifted;';
    end if;
    if obj_description(r.oid, 'pg_proc') is null then
      v_bad := v_bad || ' public.members_without_authenticator(uuid) comment missing;';
    end if;
  end if;
  if v_bad <> '' then
    raise exception 's131_postcheck:%', v_bad using errcode = '55000', hint = 's131_postcheck';
  end if;
end
$post628$;

reset lock_timeout;
