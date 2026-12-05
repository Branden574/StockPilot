-- supabase/tests/0502_small_rule_terms.test.sql
-- pgTAP proof for 0502 (docket S103):
--   * a member updates only read_at of their own notifications: the
--     organization, the recipient and the text stay as written;
--   * a comment's author or an admin updates only body, edited_at and
--     deleted_at of a procedure comment: the organization, the procedure,
--     the parent and the author stay as written;
--   * a category names only a size scale of its own organization or a
--     system scale (no organization);
--   * category access records the signed-in person as assigned_by, through
--     set_user_category_access and through the table's write rule.
-- Each write runs as the person (authenticated) and is always undone.
-- Made-up data only; namespace 52000000; begin/rollback.

begin;

select plan(19);

\set orgA '\'52000000-0000-0000-0000-00000000000a\''
\set orgB '\'52000000-0000-0000-0000-00000000000b\''
\set own  '\'52000000-0000-0000-0000-0000000000a1\''
\set two  '\'52000000-0000-0000-0000-0000000000a2\''
\set adm  '\'52000000-0000-0000-0000-0000000000a3\''
\set mgr  '\'52000000-0000-0000-0000-0000000000a4\''
\set tgt  '\'52000000-0000-0000-0000-0000000000a5\''
\set cA1  '\'52000000-0000-0000-0000-0000000000c1\''
\set cA2  '\'52000000-0000-0000-0000-0000000000c2\''
\set cB   '\'52000000-0000-0000-0000-0000000000c3\''
\set sA   '\'52000000-0000-0000-0000-0000000000d1\''
\set sB   '\'52000000-0000-0000-0000-0000000000d2\''
\set sSys '\'52000000-0000-0000-0000-0000000000d3\''
\set pA   '\'52000000-0000-0000-0000-0000000000e1\''
\set pA2  '\'52000000-0000-0000-0000-0000000000e2\''
\set cm1  '\'52000000-0000-0000-0000-0000000000f1\''
\set cm2  '\'52000000-0000-0000-0000-0000000000f2\''
\set n1   '\'52000000-0000-0000-0000-0000000000b1\''
\set n2   '\'52000000-0000-0000-0000-0000000000b2\''
\set cA3  '\'52000000-0000-0000-0000-0000000000c4\''
\set sB2  '\'52000000-0000-0000-0000-0000000000d4\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 's103-own@s103.test', '{}'::jsonb),
  (:two, 's103-two@s103.test', '{}'::jsonb),
  (:adm, 's103-adm@s103.test', '{}'::jsonb),
  (:mgr, 's103-mgr@s103.test', '{}'::jsonb),
  (:tgt, 's103-tgt@s103.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'S103 Org A', 's103-org-a'),
  (:orgB, 'S103 Org B', 's103-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner',   now()),
  (:orgA, :two, 'staff',   now()),
  (:orgB, :two, 'staff',   now()),
  (:orgA, :adm, 'admin',   now()),
  (:orgA, :mgr, 'manager', now()),
  (:orgA, :tgt, 'staff',   now());
insert into public.size_scales (id, organization_id, key, name, kind) values
  (:sA,   :orgA, 's103-a',   'S103 Scale A',   'custom'),
  (:sB,   :orgB, 's103-b',   'S103 Scale B',   'custom'),
  (:sSys, null,  's103-sys', 'S103 System',    'custom'),
  (:sB2,  :orgB, 's103-b2',  'S103 Scale B2',  'custom');
insert into public.categories (id, organization_id, name) values
  (:cA1, :orgA, 'S103 Cat A1'),
  (:cA2, :orgA, 'S103 Cat A2'),
  (:cB,  :orgB, 'S103 Cat B');
-- A category saved before 0502 with another organization's scale (written
-- here by the test as the table's owner).
insert into public.categories (id, organization_id, name, size_scale_id) values
  (:cA3, :orgA, 'S103 Cat A3 legacy', :sB);
-- A staff member of A who holds categories:manage.
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :tgt, 'categories:manage', true);
insert into public.procedures (id, organization_id, title) values
  (:pA,  :orgA, 'S103 Procedure'),
  (:pA2, :orgA, 'S103 Procedure Two');
insert into public.procedure_comments (id, procedure_id, organization_id, author_id, body) values
  (:cm1, :pA, :orgA, :two, 'S103 first comment'),
  (:cm2, :pA, :orgA, :mgr, 'S103 second comment');
insert into public.notifications (id, organization_id, user_id, type, title) values
  (:n1, :orgA, :own, 's103', 'S103 notice one'),
  (:n2, :orgA, :two, 's103', 'S103 notice two');

-- One statement as p_uid (authenticated), always undone: 'ok:<rows>' or
-- '<sqlstate>|<message>'. When p_probe is given, it runs after the
-- statement as the test's own role, inside the same undone block, and its
-- text is returned after 'ok:<rows>|'.
create function pg_temp.as_(p_uid uuid, p_sql text, p_probe text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_n bigint; v_probe text; v_out text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_uid::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    execute p_sql;
    get diagnostics v_n = row_count;
    perform set_config('role', 'none', true);
    if p_probe is not null then execute p_probe into v_probe; end if;
    v_out := 'ok:' || v_n || coalesce('|' || v_probe, '');
    raise exception using errcode = 'XXS13', message = v_out;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  if v_state = 'XXS13' then return v_msg; end if;
  return v_state || '|' || v_msg;
end $$;

-- == Notifications ==========================================================
select is(
  pg_temp.as_(:own, $q$update public.notifications set organization_id = '52000000-0000-0000-0000-00000000000b' where id = '52000000-0000-0000-0000-0000000000b1'$q$),
  '42501|permission denied for table notifications',
  'N1: a member cannot file their own notification under an organization they do not belong to');
select is(
  pg_temp.as_(:two, $q$update public.notifications set organization_id = '52000000-0000-0000-0000-00000000000b' where id = '52000000-0000-0000-0000-0000000000b2'$q$),
  '42501|permission denied for table notifications',
  'N2: nor under another organization they do belong to');
select is(
  pg_temp.as_(:own, $q$update public.notifications set title = 'changed', link = '/x', user_id = '52000000-0000-0000-0000-0000000000a2' where id = '52000000-0000-0000-0000-0000000000b1'$q$),
  '42501|permission denied for table notifications',
  'N3: the text, the link and the recipient are not changed through the Data API either');
select is(
  pg_temp.as_(:own, $q$update public.notifications set read_at = now() where id = '52000000-0000-0000-0000-0000000000b1'$q$)
  || ' / ' ||
  pg_temp.as_(:own, $q$update public.notifications set read_at = now() where id = '52000000-0000-0000-0000-0000000000b2'$q$),
  'ok:1 / ok:0',
  'N4: marking one''s own notification read works as before; another person''s is not touched');

-- == Procedure comments =====================================================
select is(
  pg_temp.as_(:two, $q$update public.procedure_comments set organization_id = '52000000-0000-0000-0000-00000000000b' where id = '52000000-0000-0000-0000-0000000000f1'$q$),
  '42501|permission denied for table procedure_comments',
  'P1: an author who belongs to two organizations cannot move their comment to the other one');
select is(
  pg_temp.as_(:adm, $q$update public.procedure_comments set author_id = '52000000-0000-0000-0000-0000000000a5' where id = '52000000-0000-0000-0000-0000000000f2'$q$),
  '42501|permission denied for table procedure_comments',
  'P2: an admin cannot put another member''s name on a comment');
select is(
  pg_temp.as_(:two, $q$update public.procedure_comments set procedure_id = '52000000-0000-0000-0000-0000000000e2', parent_id = '52000000-0000-0000-0000-0000000000f2' where id = '52000000-0000-0000-0000-0000000000f1'$q$),
  '42501|permission denied for table procedure_comments',
  'P3: nor move a comment to another procedure or under another comment');
select is(
  pg_temp.as_(:two, $q$update public.procedure_comments set body = 'edited', edited_at = now() where id = '52000000-0000-0000-0000-0000000000f1'$q$)
  || ' / ' ||
  pg_temp.as_(:two, $q$update public.procedure_comments set body = '(deleted)', deleted_at = now() where id = '52000000-0000-0000-0000-0000000000f1'$q$)
  || ' / ' ||
  pg_temp.as_(:adm, $q$update public.procedure_comments set body = 'moderated', edited_at = now() where id = '52000000-0000-0000-0000-0000000000f1'$q$)
  || ' / ' ||
  pg_temp.as_(:two, $q$update public.procedure_comments set body = 'not mine', edited_at = now() where id = '52000000-0000-0000-0000-0000000000f2'$q$),
  'ok:1 / ok:1 / ok:1 / ok:0',
  'P4: the author edits and deletes their comment and an admin edits it, as before; a staff member does not edit another person''s');

-- == Category size scale ====================================================
select is(
  pg_temp.as_(:mgr, $q$insert into public.categories (organization_id, name, size_scale_id) values ('52000000-0000-0000-0000-00000000000a', 'S103 new', '52000000-0000-0000-0000-0000000000d2')$q$),
  '42501|new row violates row-level security policy for table "categories"',
  'S1: a new category cannot name another organization''s size scale');
select is(
  pg_temp.as_(:mgr, $q$update public.categories set size_scale_id = '52000000-0000-0000-0000-0000000000d2' where id = '52000000-0000-0000-0000-0000000000c1'$q$),
  '42501|new row violates row-level security policy for table "categories"',
  'S2: nor can a category be pointed at one');
select is(
  pg_temp.as_(:mgr, $q$update public.categories set size_scale_id = '52000000-0000-0000-0000-0000000000a9' where id = '52000000-0000-0000-0000-0000000000c1'$q$),
  '42501|new row violates row-level security policy for table "categories"',
  'S3: a scale id that does not exist is refused the same way (the answer does not say which)');
select is(
  pg_temp.as_(:mgr, $q$update public.categories set size_scale_id = '52000000-0000-0000-0000-0000000000d1' where id = '52000000-0000-0000-0000-0000000000c1'$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$update public.categories set size_scale_id = '52000000-0000-0000-0000-0000000000d3' where id = '52000000-0000-0000-0000-0000000000c1'$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$insert into public.categories (organization_id, name, size_scale_id) values ('52000000-0000-0000-0000-00000000000a', 'S103 new', '52000000-0000-0000-0000-0000000000d1')$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$insert into public.categories (organization_id, name) values ('52000000-0000-0000-0000-00000000000a', 'S103 plain')$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$update public.categories set name = 'renamed', size_scale_id = null where id = '52000000-0000-0000-0000-0000000000c1'$q$),
  'ok:1 / ok:1 / ok:1 / ok:1 / ok:1',
  'S4: the organization''s own scale, a system scale, and no scale are accepted as before');

select is(
  pg_temp.as_(:mgr, $q$update public.categories set name = 'S103 renamed' where id = '52000000-0000-0000-0000-0000000000c4'$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$update public.categories set parent_id = '52000000-0000-0000-0000-0000000000c1' where id = '52000000-0000-0000-0000-0000000000c4'$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$update public.categories set deleted_at = now() where id = '52000000-0000-0000-0000-0000000000c4'$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$update public.categories set size_scale_id = '52000000-0000-0000-0000-0000000000d1' where id = '52000000-0000-0000-0000-0000000000c4'$q$),
  'ok:1 / ok:1 / ok:1 / ok:1',
  'S5: a category saved earlier with another organization''s scale is not frozen: it is renamed, moved, deleted and given its own scale as before');
select is(
  pg_temp.as_(:mgr, $q$update public.categories set size_scale_id = '52000000-0000-0000-0000-0000000000d4' where id = '52000000-0000-0000-0000-0000000000c4'$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$update public.categories set size_scale_id = '52000000-0000-0000-0000-0000000000d2', name = 'x' where id = '52000000-0000-0000-0000-0000000000c1'$q$),
  '42501|new row violates row-level security policy for table "categories"'
  || ' / 42501|new row violates row-level security policy for table "categories"',
  'S6: changing it to another foreign scale is refused, and the kept-scale allowance does not carry a foreign scale to another row');
select is(
  pg_temp.as_(:tgt, $q$insert into public.categories (organization_id, name, size_scale_id) values ('52000000-0000-0000-0000-00000000000a', 'S103 by permission', '52000000-0000-0000-0000-0000000000d3')$q$)
  || ' / ' ||
  pg_temp.as_(:tgt, $q$update public.categories set size_scale_id = '52000000-0000-0000-0000-0000000000d3' where id = '52000000-0000-0000-0000-0000000000c2'$q$)
  || ' / ' ||
  pg_temp.as_(:tgt, $q$insert into public.categories (organization_id, name, size_scale_id) values ('52000000-0000-0000-0000-00000000000a', 'S103 by permission', '52000000-0000-0000-0000-0000000000d2')$q$),
  'ok:1 / ok:1 / 42501|new row violates row-level security policy for table "categories"',
  'S7: a staff member holding categories:manage writes a category with a system scale as before, and is refused another organization''s scale');

-- == Category access: assigned_by ===========================================
select is(
  pg_temp.as_(:mgr,
    $q$select public.set_user_category_access('52000000-0000-0000-0000-00000000000a', '52000000-0000-0000-0000-0000000000a5', '52000000-0000-0000-0000-0000000000a3', array['52000000-0000-0000-0000-0000000000c1']::uuid[])$q$,
    $p$select string_agg(assigned_by::text, ',') from public.user_category_assignments where user_id = '52000000-0000-0000-0000-0000000000a5'$p$),
  'ok:1|52000000-0000-0000-0000-0000000000a4',
  'U1: set_user_category_access records the signed-in manager as assigned_by, whatever id the call names');
select is(
  pg_temp.as_(:mgr, $q$insert into public.user_category_assignments (organization_id, user_id, category_id, assigned_by) values ('52000000-0000-0000-0000-00000000000a', '52000000-0000-0000-0000-0000000000a5', '52000000-0000-0000-0000-0000000000c1', '52000000-0000-0000-0000-0000000000a3')$q$),
  '42501|new row violates row-level security policy for table "user_category_assignments"',
  'U2: a direct grant that names someone else as assigned_by is refused');
select is(
  pg_temp.as_(:mgr, $q$insert into public.user_category_assignments (organization_id, user_id, category_id, assigned_by) values ('52000000-0000-0000-0000-00000000000a', '52000000-0000-0000-0000-0000000000a5', '52000000-0000-0000-0000-0000000000c1', '52000000-0000-0000-0000-0000000000a4')$q$)
  || ' / ' ||
  pg_temp.as_(:mgr, $q$insert into public.user_category_assignments (organization_id, user_id, category_id) values ('52000000-0000-0000-0000-00000000000a', '52000000-0000-0000-0000-0000000000a5', '52000000-0000-0000-0000-0000000000c2')$q$),
  'ok:1 / ok:1',
  'U3: a direct grant naming oneself, or naming no one (the phone''s form), is accepted as before');
select is(
  pg_temp.as_(:tgt,
    $q$select public.set_user_category_access('52000000-0000-0000-0000-00000000000a', '52000000-0000-0000-0000-0000000000a5', '52000000-0000-0000-0000-0000000000a4', array['52000000-0000-0000-0000-0000000000c1']::uuid[])$q$),
  '42501|forbidden',
  'U4: a staff member is still refused by set_user_category_access');

select * from finish();
rollback;
