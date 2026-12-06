-- 0503_category_access_recorded.sql
--
-- The database writes an audit row for every change of category access, in
-- the transaction of the change, whichever way it is made (docket S111):
-- through the Data API, through set_user_category_access, or by direct SQL.
-- No stored row of any table changes, by this file or by the function it
-- creates: the recorder only inserts audit rows.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $s111_pre$): the function and trigger names are free,
--    set_user_category_access is 0502's, audit_logs is as 0467 found it
--    (owned by postgres, the role running this file; row level security on,
--    not forced, no rule other than SELECT), and the columns the recorder
--    names exist. Else 55000 (hint s111_pre), nothing applied. A second run
--    stops here too.
-- 1. public.tg_record_category_access_change(), run by
--      trg_zz_record_category_access_change AFTER INSERT OR DELETE ON
--        public.user_category_assignments FOR EACH ROW, and
--      trg_zz_record_category_access_move AFTER UPDATE ON
--        public.user_category_assignments FOR EACH ROW WHEN the member, the
--        category or the organization changes (an update of assigned_by or
--        assigned_at alone writes nothing).
--    One audit row per grant given, taken away or moved:
--      organization_id   the grant's organization (the new one for a move)
--      user_id           the token's subject when it is an account
--                        (auth.uid(), looked up in user_profiles), else null
--      event             user.category_access.changed
--      metadata          entity_type user_category_assignment, entity_id the
--                        grant's id, warehouse_id null, before / after
--                        ({category_id, user_id, organization_id}, null for
--                        the side that does not exist), reason null,
--                        source 'database', made_as (the caller's role:
--                        authenticated, service_role or anon as it is, else
--                        'direct'), aal (the token's claim, or null),
--                        target_user_id, category_id
--    The form is 0467's recorders' (the same keys the audit pages read).
--    The web's own user.category_access.updated row (one per change made in
--    the app, with the counts) is kept as it is: it is a different event, so
--    nothing is folded or dropped.
--    A grant removed as the follow-on of another deletion (its category, its
--    member's account or its organization, through the foreign keys) is not
--    recorded: for a deleted grant whose organization, category or member
--    row no longer exists the recorder writes nothing. That deletion is its
--    own event, and an organization being deleted could not take a new audit
--    row (its foreign key).
--    SECURITY DEFINER, owned by postgres, search_path empty, every name
--    schema-qualified: audit_logs takes inserts from its owner only. EXECUTE
--    is revoked from PUBLIC, anon, authenticated and service_role: it runs
--    only as a trigger. If the audit row cannot be written the change is
--    refused: the change and its record are one transaction.
-- 2. set_user_category_access writes only what changes: it deletes the
--    member's grants in the organization that are not in the list, and
--    inserts the listed categories the member does not hold. The member ends
--    with exactly the list, as before, in one transaction; a grant that is
--    kept is no longer deleted and written again, so it keeps its date and
--    its assigned_by and records nothing. Refusals are as before (forbidden,
--    not_found, a category of another organization, a null element: 23502;
--    the same new category twice: 23505). A category listed twice that the
--    member already holds is no longer an error. md5(prosrc)
--    a41f92684454d71d39b7ca1c595ea267 (0502) -> 72a6e6c232ae4e0ef823b5c61fac1d0c. Signature,
--    definer, search_path, owner and grants unchanged.
-- 3. Post-check (block $s111_post$): all of it is this file's, or 55000.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- public.tg_record_category_access_change(): REVOKE ALL FROM PUBLIC, anon,
-- authenticated, service_role (owner postgres only). No other grant changes.
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- Nobody is refused anything new. Every change of category access now has a
-- database audit row; a change made in the web app has the app's row too.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on user_category_assignments:
-- writers of that table wait for the hold (milliseconds), readers do not.
-- No rule statement, so supautils takes nothing. CREATE FUNCTION, REVOKE
-- and COMMENT take no table lock. So the prelude takes that one table,
-- NOWAIT, retrying up to 40 times with a 50 to 150 ms pause that holds
-- nothing, and no later statement takes a new table lock. lock_timeout
-- 900ms ends the file with 55P03 and nothing applied; run it again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: one function and two triggers created, one function body
-- restated. No row written by the file. Revert: rollout kit revert/0503.

set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $s111_pre$
declare
  v_bad text := '';
  v_n   integer;
  r     record;
begin
  for r in
    select p.oid::regprocedure::text as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = 'tg_record_category_access_change'
  loop
    v_bad := v_bad || format(' function %s exists already;', r.sig);
  end loop;
  for r in
    select t.tgname from pg_trigger t
     where t.tgrelid = to_regclass('public.user_category_assignments') and not t.tgisinternal
  loop
    v_bad := v_bad || format(' trigger %s on public.user_category_assignments exists already;', r.tgname);
  end loop;

  for r in
    select v.tbl, v.col
      from (values
        ('public.audit_logs', 'organization_id'), ('public.audit_logs', 'user_id'), ('public.audit_logs', 'event'),
        ('public.audit_logs', 'metadata'),
        ('public.user_category_assignments', 'id'), ('public.user_category_assignments', 'organization_id'),
        ('public.user_category_assignments', 'user_id'), ('public.user_category_assignments', 'category_id'),
        ('public.user_profiles', 'id'), ('public.organizations', 'id'), ('public.categories', 'id')
      ) v(tbl, col)
     where not exists (select 1 from pg_attribute a
                        where a.attrelid = to_regclass(v.tbl) and a.attname = v.col
                          and a.attnum > 0 and not a.attisdropped)
  loop
    v_bad := v_bad || format(' column %s.%s is missing;', r.tbl, r.col);
  end loop;

  select c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner)::text as owner
    into r
    from pg_class c
   where c.oid = to_regclass('public.audit_logs');
  if not found then
    v_bad := v_bad || ' public.audit_logs is missing;';
  elsif r.owner <> 'postgres' or r.owner <> current_user::text or not r.relrowsecurity or r.relforcerowsecurity then
    v_bad := v_bad || format(' public.audit_logs is not as expected (owner %s, this role %s, row level security %s, forced %s);',
                             r.owner, current_user::text, r.relrowsecurity, r.relforcerowsecurity);
  end if;
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('public.audit_logs') and pol.polcmd <> 'r';
  if v_n <> 0 then
    v_bad := v_bad || format(' public.audit_logs has %s rule(s) other than SELECT;', v_n);
  end if;

  select md5(p.prosrc) as got_src, p.prosecdef as got_secdef, coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
         pg_get_userbyid(p.proowner) as got_owner,
         (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as got_acl
    into r
    from pg_proc p
   where p.oid = to_regprocedure('public.set_user_category_access(uuid,uuid,uuid,uuid[])');
  if not found then
    v_bad := v_bad || ' set_user_category_access missing;';
  elsif r.got_src <> 'a41f92684454d71d39b7ca1c595ea267' or not r.got_secdef or r.got_cfg <> 'search_path=public'
        or r.got_owner <> 'postgres' or r.got_acl is distinct from '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' then
    v_bad := v_bad || format(' set_user_category_access is not 0502''s (md5 %s, definer %s, %s, owner %s, grants %s);',
                             r.got_src, r.got_secdef, r.got_cfg, r.got_owner, r.got_acl);
  end if;

  if v_bad <> '' then
    raise exception 's111_pre:%', v_bad using errcode = '55000', hint = 's111_pre';
  end if;
end
$s111_pre$;

-- ═══ Lock prelude (see LOCKS above) ════════════════════════════════════════
do $s111_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.user_category_assignments in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $s111_lock$;

-- ═══ 1. The recorder ═══════════════════════════════════════════════════════
create function public.tg_record_category_access_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- The caller's role. The role setting names it here too, where
  -- current_user is this function's owner.
  v_role   text := coalesce(nullif(current_setting('role', true), ''), 'none');
  v_actor  uuid;
  v_aal    text;
  v_before jsonb := null;
  v_after  jsonb := null;
  v_org    uuid;
  v_id     uuid;
  v_target uuid;
  v_cat    uuid;
begin
  -- The follow-on of another deletion (its category, its member's account
  -- or its organization, removed through the foreign keys) is not recorded
  -- here: when the grant goes, the row it belonged to is already gone.
  if tg_op = 'DELETE'
     and (not exists (select 1 from public.organizations o where o.id = old.organization_id)
          or not exists (select 1 from public.categories c where c.id = old.category_id)
          or not exists (select 1 from public.user_profiles p where p.id = old.user_id)) then
    return null;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    v_before := jsonb_build_object('category_id', old.category_id, 'user_id', old.user_id,
                                   'organization_id', old.organization_id);
    v_org := old.organization_id; v_id := old.id; v_target := old.user_id; v_cat := old.category_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_after := jsonb_build_object('category_id', new.category_id, 'user_id', new.user_id,
                                  'organization_id', new.organization_id);
    v_org := new.organization_id; v_id := new.id; v_target := new.user_id; v_cat := new.category_id;
  end if;

  -- The token's subject and its aal claim. A subject that is not a uuid, or
  -- claims that are not JSON, count as no actor and no aal.
  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;

  insert into public.audit_logs (organization_id, user_id, event, metadata)
  values (
    v_org,
    (select p.id from public.user_profiles p where p.id = v_actor),
    'user.category_access.changed',
    jsonb_build_object(
      'entity_type',    'user_category_assignment',
      'entity_id',      v_id,
      'warehouse_id',   null,
      'before',         v_before,
      'after',          v_after,
      'reason',         null,
      'source',         'database',
      'made_as',        case when v_role in ('authenticated', 'service_role', 'anon') then v_role else 'direct' end,
      'aal',            v_aal,
      'target_user_id', v_target,
      'category_id',    v_cat
    )
  );
  return null;
end;
$$;

revoke all on function public.tg_record_category_access_change() from public, anon, authenticated, service_role;

create trigger trg_zz_record_category_access_change
  after insert or delete on public.user_category_assignments
  for each row
  execute function public.tg_record_category_access_change();

create trigger trg_zz_record_category_access_move
  after update on public.user_category_assignments
  for each row
  when ((old.user_id, old.category_id, old.organization_id) is distinct from (new.user_id, new.category_id, new.organization_id))
  execute function public.tg_record_category_access_change();

comment on function public.tg_record_category_access_change() is
  'AFTER row trigger on user_category_assignments: writes one audit row (user.category_access.changed) per grant '
  'given, taken away or moved, in the transaction of the change: actor from the token (null for the service role and '
  'direct SQL), the grant as the entity, target_user_id, category_id, before, after, source database, made_as, aal. '
  'Writes nothing for a grant removed with its organization, category or member. SECURITY DEFINER (audit_logs takes '
  'inserts from its owner only); runs only as a trigger.';

comment on trigger trg_zz_record_category_access_change on public.user_category_assignments is
  'Records a grant given or taken away in audit_logs, in the transaction of the change.';

comment on trigger trg_zz_record_category_access_move on public.user_category_assignments is
  'Records a grant moved to another member, category or organization in audit_logs, in the transaction of the change.';

-- ═══ 2. set_user_category_access writes only what changes ══════════════════
-- md5(prosrc) a41f92684454d71d39b7ca1c595ea267 -> 72a6e6c232ae4e0ef823b5c61fac1d0c.
create or replace function public.set_user_category_access(
  p_org_id        uuid,
  p_user_id       uuid,
  p_caller_id     uuid,
  p_category_ids  uuid[]
) returns void
  language plpgsql
  security definer
  set search_path = public
as $$
begin
  -- Authorization is enforced at the service layer (assertPermission),
  -- but defense in depth: caller must be manager+ in THIS org.
  if not public.has_org_role(p_org_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Target user must be a member of THIS org.
  if not exists (
    select 1 from public.organization_members
    where user_id = p_user_id
      and organization_id = p_org_id
  ) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  -- Every category given is THIS org's (the rule's category_in_org term;
  -- this body runs past the rules).
  if exists (
    select 1 from unnest(p_category_ids) as c(id)
    where not public.category_in_org(c.id, p_org_id)
  ) then
    raise exception 'A category is not part of this organization.' using errcode = '42501';
  end if;

  -- Atomic replace, writing only what changes: the grants not in the list
  -- go, the listed categories not yet held come in. A grant that is kept is
  -- not touched (each change is recorded in audit_logs by the table's
  -- trigger). An empty or null list clears every grant.
  delete from public.user_category_assignments u
  where u.user_id = p_user_id and u.organization_id = p_org_id
    and not (u.category_id = any (coalesce(p_category_ids, '{}'::uuid[])));

  -- assigned_by is the signed-in caller (the manager the check above
  -- found), not p_caller_id, which is kept for the signature only.
  if p_category_ids is not null and array_length(p_category_ids, 1) > 0 then
    insert into public.user_category_assignments
      (organization_id, user_id, category_id, assigned_by)
    select p_org_id, p_user_id, c.id, auth.uid()
      from unnest(p_category_ids) as c(id)
     where not exists (
       select 1 from public.user_category_assignments u
        where u.user_id = p_user_id and u.organization_id = p_org_id
          and u.category_id = c.id
     );
  end if;
end;
$$;

-- ═══ 3. Post-check ═════════════════════════════════════════════════════════
do $s111_post$
declare
  v_bad text := '';
  v_txt text;
  r     record;
begin
  select md5(p.prosrc) as got_src, p.prosecdef as got_secdef, coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
         pg_get_userbyid(p.proowner) as got_owner, coalesce(array_to_string(p.proacl, ','), '') as got_acl
    into r
    from pg_proc p
   where p.oid = to_regprocedure('public.tg_record_category_access_change()');
  if not found or r.got_src <> 'fe66d1a05bd3b7fa24a65d5ae0a97176' or not r.got_secdef or r.got_cfg <> 'search_path=""'
     or r.got_owner <> 'postgres' or r.got_acl <> 'postgres=X/postgres' then
    v_bad := v_bad || format(' the recorder is not this file''s (md5 %s, definer %s, %s, owner %s, grants %s);',
                             r.got_src, r.got_secdef, r.got_cfg, r.got_owner, r.got_acl);
  end if;

  select string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' ' order by t.tgname) into v_txt
    from pg_trigger t
   where t.tgrelid = 'public.user_category_assignments'::regclass and not t.tgisinternal
     and t.tgfoid = to_regprocedure('public.tg_record_category_access_change()');
  if v_txt is distinct from 'trg_zz_record_category_access_change:13:O trg_zz_record_category_access_move:17:O' then
    v_bad := v_bad || format(' the triggers are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  select md5(p.prosrc) as got_src,
         (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as got_acl
    into r
    from pg_proc p
   where p.oid = 'public.set_user_category_access(uuid,uuid,uuid,uuid[])'::regprocedure;
  if r.got_src <> '72a6e6c232ae4e0ef823b5c61fac1d0c' or r.got_acl is distinct from '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' then
    v_bad := v_bad || format(' set_user_category_access is not this file''s (md5 %s, grants %s);', r.got_src, r.got_acl);
  end if;

  if v_bad <> '' then
    raise exception 's111_post:%', v_bad using errcode = '55000', hint = 's111_post';
  end if;
end
$s111_post$;
