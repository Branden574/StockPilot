-- 0502_small_rule_terms.sql
--
-- Four small rule terms (docket S103). No row of any table changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $s103_pre$): every object below is the one this file
--    was written against, or the file stops with 55000 (hint s103_pre)
--    before changing anything. A second run stops here too.
-- 1. notifications: a member updates read_at only. UPDATE is revoked from
--    anon and authenticated and granted back to authenticated on the one
--    column read_at. The rule notifications_update_own (the person's own
--    rows) is unchanged. So the organization, the recipient, the type, the
--    text, the link and the metadata of a notification stay as the database
--    wrote them; marking read works as before.
-- 2. procedure_comments: UPDATE is revoked from anon and authenticated and
--    granted back to authenticated on body, edited_at and deleted_at. The
--    rule procedure_comments_update_own (the author, or an admin) is
--    unchanged. So an edit or a soft delete works as before, and the
--    organization, the procedure, the parent and the author of a comment
--    stay as written (the insert rule checked them).
-- 3. categories_insert and categories_update (with check): a category names
--    no size scale, a system scale (no organization), or a scale of its own
--    organization. The scale is read under the caller's own rules, so a
--    scale the caller cannot see is refused exactly like one that does not
--    exist. An update may also keep the scale the row already stores, so a
--    category saved earlier with another organization's scale is not frozen
--    (renames, moves and soft deletes work as before); changing the scale
--    is checked. The term is the new helper category_size_scale_allowed
--    (a rule on categories cannot read categories itself). The rules' other
--    terms are restated unchanged.
-- 4. Category access records the signed-in person as assigned_by:
--    * user_category_assignments_write (with check): assigned_by is empty or
--      the signed-in person; the rule's other terms are restated unchanged;
--    * set_user_category_access writes auth.uid() as assigned_by. Its
--      p_caller_id parameter stays (signature unchanged, so callers keep
--      working) and is no longer read. The rest of the body is 0462's word
--      for word. md5(prosrc) 4d01697e2783ac434c8e3183c693b47f -> a41f92684454d71d39b7ca1c595ea267.
-- 5. Post-check (block $s103_post$): all of it is this file's, or 55000.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- public.notifications:      REVOKE UPDATE FROM anon, authenticated;
--                            GRANT UPDATE (read_at) TO authenticated.
-- public.procedure_comments: REVOKE UPDATE FROM anon, authenticated;
--                            GRANT UPDATE (body, edited_at, deleted_at) TO authenticated.
-- public.category_size_scale_allowed(uuid, uuid, uuid) (new): REVOKE ALL FROM
--                            PUBLIC, anon, authenticated, service_role; GRANT
--                            EXECUTE TO authenticated, service_role (the rules
--                            run it as the caller).
-- service_role keeps every privilege it holds; no other privilege changes.
-- set_user_category_access keeps its grants (CREATE OR REPLACE).
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- Nobody the apps serve. The web and the phone update a notification's
-- read_at only, and a comment's body, edited_at and deleted_at only; the web
-- writes category access with the signed-in person's own id, and the phone
-- writes none. A Data API update of another column of those two tables is
-- now refused (42501 permission denied); a category naming another
-- organization's scale, and a grant naming someone else as assigned_by, are
-- refused by the rule (42501).
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- ALTER POLICY takes ACCESS EXCLUSIVE on its table and, through supautils,
-- on every table supautils.policy_grants lists for this role (auth, storage
-- and realtime tables). Creating the rule helper checks its SQL body, which
-- opens categories (held already) and size_scales (ACCESS SHARE). GRANT and
-- REVOKE take no table lock; CREATE OR REPLACE FUNCTION of a PL/pgSQL body
-- locks only the function. So the prelude takes all of
-- those at once, NOWAIT, retrying up to 40 times with a 50 to 150 ms pause
-- that holds nothing (the 0463 pattern), and no later statement takes a new
-- table lock. lock_timeout 900ms ends the file with 55P03 and nothing
-- applied if a table stays busy; run it again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: two rules' checks and one function body restated, two tables'
-- UPDATE grants narrowed to columns, one rule helper created. No row
-- written; nothing dropped. Revert: rollout kit revert/0502.

set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $s103_pre$
declare
  v_bad text := '';
  v_txt text;
  r     record;
begin
  -- 1/2. Both tables: table-level UPDATE for anon and authenticated, and no
  -- column-level privilege on any column.
  for r in
    select t.tbl,
           (select count(*) from pg_class c, aclexplode(c.relacl) a
             where c.oid = to_regclass(t.tbl) and a.privilege_type = 'UPDATE'
               and a.grantee in ('anon'::regrole, 'authenticated'::regrole)) as n_upd,
           (select count(*) from pg_attribute at
             where at.attrelid = to_regclass(t.tbl) and at.attnum > 0 and at.attacl is not null) as n_colacl
      from (values ('public.notifications'), ('public.procedure_comments')) t(tbl)
  loop
    if to_regclass(r.tbl) is null or r.n_upd <> 2 or r.n_colacl <> 0 then
      v_bad := v_bad || format(' %s privileges differ (table UPDATE grants to anon/authenticated %s, columns with privileges %s);',
                               r.tbl, r.n_upd, r.n_colacl);
    end if;
  end loop;

  -- 3/4. The rules, deparsed in a block that is always undone, with
  -- search_path pinned inside it (variables keep their values).
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(p.polname || '|' || p.polcmd::text || '|' || p.polpermissive::text || '|'
                      || p.polroles::regrole[]::text || '|'
                      || md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '-')) || '|'
                      || md5(coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-')), E'\n' order by p.polname)
      into v_txt
      from pg_policy p
     where p.polrelid in (to_regclass('public.categories'), to_regclass('public.user_category_assignments'));
    raise exception using errcode = 'XX103', message = 'undo';
  exception when sqlstate 'XX103' then
    null;
  end;
  if v_txt is distinct from
       'categories_delete|d|true|{authenticated}|dfb240b534ee400109f54d26492186b8|336d5ebc5436534e61d16e63ddfca327' || E'\n' ||
       'categories_insert|a|true|{authenticated}|336d5ebc5436534e61d16e63ddfca327|ea9f6e999ff48b062a1cdd5be2157853' || E'\n' ||
       'categories_select|r|true|{authenticated}|ead7171c318a98333905d0b328c751bf|336d5ebc5436534e61d16e63ddfca327' || E'\n' ||
       'categories_update|w|true|{authenticated}|dfb240b534ee400109f54d26492186b8|ea9f6e999ff48b062a1cdd5be2157853' || E'\n' ||
       'user_category_assignments_select|r|true|{authenticated}|d52bd8719c06f32df66ac43742f4f742|336d5ebc5436534e61d16e63ddfca327' || E'\n' ||
       'user_category_assignments_write|*|true|{authenticated}|f4f261be7c53bf781583c6a5930c9774|7459617f68b3511dd9471d581c8254c8' then
    v_bad := v_bad || format(' the categories or category access rules differ (%s);', coalesce(v_txt, 'none'));
  end if;

  -- 4. set_user_category_access is 0462's.
  select md5(p.prosrc) as got_src, pg_get_function_result(p.oid) as got_res, p.prosecdef as got_secdef,
         p.provolatile::text as got_vol, coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
         pg_get_userbyid(p.proowner) as got_owner,
         (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as got_acl,
         (select count(*) from pg_proc q where q.pronamespace = 'public'::regnamespace
                                            and q.proname = 'set_user_category_access') as n_fn
    into r
    from pg_proc p
   where p.oid = to_regprocedure('public.set_user_category_access(uuid,uuid,uuid,uuid[])');
  if not found then
    v_bad := v_bad || ' set_user_category_access missing;';
  elsif r.got_src <> '4d01697e2783ac434c8e3183c693b47f' or r.got_res <> 'void' or not r.got_secdef or r.got_vol <> 'v'
        or r.got_cfg <> 'search_path=public' or r.got_owner <> 'postgres'
        or r.got_acl is distinct from '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' or r.n_fn <> 1 then
    v_bad := v_bad || format(' set_user_category_access differs (md5 %s, %s, definer %s, %s, %s, owner %s, grants %s, %s functions);',
                             r.got_src, r.got_res, r.got_secdef, r.got_vol, r.got_cfg, r.got_owner, r.got_acl, r.n_fn);
  end if;

  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
                                        and p.proname = 'category_size_scale_allowed') then
    v_bad := v_bad || ' category_size_scale_allowed exists already;';
  end if;

  if v_bad <> '' then
    raise exception 's103_pre:%', v_bad using errcode = '55000', hint = 's103_pre';
  end if;
end
$s103_pre$;

-- ═══ Lock prelude (see LOCKS above) ════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there); the locks last until the batch commits.
do $s103_lock$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.categories, public.user_category_assignments in access exclusive mode nowait;
      lock table only public.size_scales in access share mode nowait;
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
end $s103_lock$;

-- ═══ 1. notifications: read_at only ════════════════════════════════════════
revoke update on table public.notifications from anon, authenticated;
grant update (read_at) on table public.notifications to authenticated;

-- ═══ 2. procedure_comments: body, edited_at, deleted_at only ═══════════════
revoke update on table public.procedure_comments from anon, authenticated;
grant update (body, edited_at, deleted_at) on table public.procedure_comments to authenticated;

-- ═══ 3. A category's size scale is its organization's or a system scale ════
-- category_size_scale_allowed(category, scale, organization): true when the
-- signed-in person is a member of the organization and the scale is empty,
-- a system scale (no organization), a scale of that organization, or the
-- scale the category already stores in that organization (so a category
-- saved earlier with another organization's scale is not frozen: renames,
-- moves and soft deletes work; changing the scale is checked). The rule
-- cannot read categories itself (a rule on categories that reads
-- categories recurses), hence the helper. SECURITY DEFINER, search_path
-- public, owner postgres; it answers false for anyone who is not a member
-- of the organization, so it tells an outsider nothing.
create function public.category_size_scale_allowed(p_category_id uuid, p_scale_id uuid, p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_org_member(p_org_id)
     and (p_scale_id is null
          or exists (select 1 from public.size_scales s
                      where s.id = p_scale_id
                        and (s.organization_id is null or s.organization_id = p_org_id))
          or exists (select 1 from public.categories c
                      where c.id = p_category_id and c.organization_id = p_org_id
                        and c.size_scale_id = p_scale_id));
$$;

revoke all on function public.category_size_scale_allowed(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.category_size_scale_allowed(uuid, uuid, uuid) to authenticated, service_role;

comment on function public.category_size_scale_allowed(uuid, uuid, uuid) is
  'Rule helper for categories_insert and categories_update (0502): a member of the organization may name no size '
  'scale, a system scale, one of the organization''s scales, or the scale the category already stores. False for '
  'anyone who is not a member.';

alter policy categories_insert on public.categories
  with check (
    ((( SELECT has_org_role(categories.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(categories.organization_id, 'categories:manage'::text) AS has_permission)) AND ( SELECT category_in_org(categories.parent_id, categories.organization_id) AS category_in_org))
    and ( SELECT category_size_scale_allowed(categories.id, categories.size_scale_id, categories.organization_id) AS category_size_scale_allowed)
  );

-- The same term on updates: keeping the scale the row already stores passes
-- (see category_size_scale_allowed), any change of the scale is checked.
alter policy categories_update on public.categories
  with check (
    ((( SELECT has_org_role(categories.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(categories.organization_id, 'categories:manage'::text) AS has_permission)) AND ( SELECT category_in_org(categories.parent_id, categories.organization_id) AS category_in_org))
    and ( SELECT category_size_scale_allowed(categories.id, categories.size_scale_id, categories.organization_id) AS category_size_scale_allowed)
  );

-- ═══ 4. Category access: assigned_by is the signed-in person ═══════════════
alter policy user_category_assignments_write on public.user_category_assignments
  with check (
    (( SELECT has_org_role(user_category_assignments.organization_id, 'manager'::text) AS has_org_role) AND ( SELECT category_in_org(user_category_assignments.category_id, user_category_assignments.organization_id) AS category_in_org))
    and (user_category_assignments.assigned_by is null
         or user_category_assignments.assigned_by = ( SELECT auth.uid() AS uid))
  );

-- set_user_category_access: md5(prosrc) 4d01697e2783ac434c8e3183c693b47f -> a41f92684454d71d39b7ca1c595ea267.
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

  -- Atomic replace.
  delete from public.user_category_assignments
  where user_id = p_user_id and organization_id = p_org_id;

  -- assigned_by is the signed-in caller (the manager the check above
  -- found), not p_caller_id, which is kept for the signature only.
  if p_category_ids is not null and array_length(p_category_ids, 1) > 0 then
    insert into public.user_category_assignments
      (organization_id, user_id, category_id, assigned_by)
    select p_org_id, p_user_id, unnest(p_category_ids), auth.uid();
  end if;
end;
$$;

-- ═══ 5. Post-check ═════════════════════════════════════════════════════════
do $s103_post$
declare
  v_bad text := '';
  v_txt text;
  r     record;
begin
  -- Column privileges exactly as granted above, and no table-level UPDATE
  -- left for anon or authenticated.
  select string_agg(x, ' ' order by x) into v_txt from (
    select format('%s.%s:%s', c.relname, at.attname, pg_get_userbyid(a.grantee)) as x
      from pg_class c
      join pg_attribute at on at.attrelid = c.oid and at.attnum > 0 and at.attacl is not null
      cross join lateral aclexplode(at.attacl) a
     where c.oid in ('public.notifications'::regclass, 'public.procedure_comments'::regclass)
       and a.privilege_type = 'UPDATE') t;
  if v_txt is distinct from
       'notifications.read_at:authenticated procedure_comments.body:authenticated '
       'procedure_comments.deleted_at:authenticated procedure_comments.edited_at:authenticated' then
    v_bad := v_bad || format(' column UPDATE grants are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;
  if exists (select 1 from pg_class c, aclexplode(c.relacl) a
              where c.oid in ('public.notifications'::regclass, 'public.procedure_comments'::regclass)
                and a.privilege_type = 'UPDATE' and a.grantee in ('anon'::regrole, 'authenticated'::regrole)) then
    v_bad := v_bad || ' a table-level UPDATE for anon or authenticated is left;';
  end if;

  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(p.polname || '|' || md5(coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-')), ' ' order by p.polname)
      into v_txt
      from pg_policy p
     where (p.polrelid = 'public.categories'::regclass and p.polname in ('categories_insert', 'categories_update'))
        or (p.polrelid = 'public.user_category_assignments'::regclass and p.polname = 'user_category_assignments_write');
    raise exception using errcode = 'XX103', message = 'undo';
  exception when sqlstate 'XX103' then
    null;
  end;
  if v_txt is distinct from
       'categories_insert|9ce4e24144f1c7a4ec1aaff801127787 categories_update|9ce4e24144f1c7a4ec1aaff801127787 '
       'user_category_assignments_write|0cf5e5bc77a3b7756980f55811658b52' then
    v_bad := v_bad || format(' the rules are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  select md5(p.prosrc) as got_src, p.prosecdef as got_secdef, coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
         pg_get_userbyid(p.proowner) as got_owner,
         (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as got_acl
    into r
    from pg_proc p
   where p.oid = 'public.set_user_category_access(uuid,uuid,uuid,uuid[])'::regprocedure;
  if r.got_src <> 'a41f92684454d71d39b7ca1c595ea267' or not r.got_secdef or r.got_cfg <> 'search_path=public' or r.got_owner <> 'postgres'
     or r.got_acl is distinct from '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' then
    v_bad := v_bad || format(' set_user_category_access is not this file''s (md5 %s, definer %s, %s, owner %s, grants %s);',
                             r.got_src, r.got_secdef, r.got_cfg, r.got_owner, r.got_acl);
  end if;

  select md5(p.prosrc) as got_src, p.prosecdef as got_secdef, p.provolatile::text as got_vol,
         coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg, pg_get_userbyid(p.proowner) as got_owner,
         (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as got_acl
    into r
    from pg_proc p
   where p.oid = to_regprocedure('public.category_size_scale_allowed(uuid,uuid,uuid)');
  if not found or r.got_src <> 'af067d4a30adcad66a263663a419da43' or not r.got_secdef or r.got_vol <> 's'
     or r.got_cfg <> 'search_path=public' or r.got_owner <> 'postgres'
     or r.got_acl is distinct from '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' then
    v_bad := v_bad || format(' category_size_scale_allowed is not this file''s (md5 %s, definer %s, %s, %s, owner %s, grants %s);',
                             r.got_src, r.got_secdef, r.got_vol, r.got_cfg, r.got_owner, r.got_acl);
  end if;

  if v_bad <> '' then
    raise exception 's103_post:%', v_bad using errcode = '55000', hint = 's103_post';
  end if;
end
$s103_post$;
