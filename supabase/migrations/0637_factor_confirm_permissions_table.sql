-- 0637_factor_confirm_permissions_table.sql
--
-- THE RULE
--   A short-lived, one-use permission is a row the server writes, naming one
--   authenticator factor and the account it belongs to, with the time it ends
--   (at most 5 minutes after it was made). This file creates the table that
--   holds those rows and nothing else: nothing reads the table yet and no
--   server writes it yet.
--
-- ── WHAT CHANGES ──────────────────────────────────────────────────────────
--   * One new table, public.factor_confirm_permissions:
--       factor_id   uuid         primary key (one live permission per factor)
--       user_id     uuid         not null
--       created_at  timestamptz  not null default now()
--       expires_at  timestamptz  not null
--     and the constraint factor_confirm_permissions_lifetime:
--       expires_at > created_at and expires_at <= created_at + 5 minutes.
--     No foreign key: the factor lives in a table owned by the auth server,
--     and the account's profile is kept out of the deletion paths. A row lives
--     about a minute and a half; a row nothing used is swept by the server.
--     No index beyond the primary key: the table stays tiny.
--   * Row level security ON (not forced) and NO policy: no API role reads or
--     writes a row through its own rights. service_role (which bypasses row
--     level security) holds SELECT, INSERT and DELETE and nothing else: the
--     server writes a permission and removes it. SELECT is held because a
--     DELETE with a condition reads the columns of its condition, and the
--     server's deletes name the factor, the account or the end time.
--   * Privileges (the explicit-grants rule of 2026-10-30): everything is
--     revoked from PUBLIC, anon, authenticated and service_role, then
--     service_role gets SELECT, INSERT and DELETE by name, so the table ends the same
--     under either set of default privileges.
--   * Comments on the table and on each column.
--   No function, no trigger, no other table, no stored row is touched: tier A.
--
-- ── RUNNING IT TWICE ──────────────────────────────────────────────────────
-- Safe. CREATE TABLE IF NOT EXISTS leaves an existing table alone; the RLS,
-- REVOKE, GRANT and COMMENT statements restate the same state; the post-check
-- then pins the exact shape (owner, columns and types, primary key, the
-- lifetime constraint, no other constraint, index, trigger or policy, row
-- level security on and not forced, privileges, no column privilege) and stops
-- with 55000 (hint factor_confirm_table_postcheck) when anything differs, so a
-- table of the same name that is not this one is never accepted. Rows already
-- in the table are never read, changed or removed.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE TABLE locks no existing table. On a second run the ALTER TABLE
-- (row level security), REVOKE and GRANT take a lock on this one new table
-- only (a writer of the server's own permission rows waits for milliseconds);
-- lock_timeout 900ms ends the file with 55P03 and nothing applied; run it
-- again. No Auth table is touched.
--
-- ── REVERT ────────────────────────────────────────────────────────────────
-- drop table public.factor_confirm_permissions; nothing else depends on it
-- until the migration after this one is applied.

set lock_timeout = '900ms';

-- ═══ 1. The table ══════════════════════════════════════════════════════════
create table if not exists public.factor_confirm_permissions (
  factor_id  uuid        primary key,
  user_id    uuid        not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  constraint factor_confirm_permissions_lifetime
    check (expires_at > created_at and expires_at <= created_at + interval '5 minutes')
);

-- ═══ 2. Row level security and privileges ══════════════════════════════════
-- RLS on and no policy: no API role reads or writes a row except service_role,
-- which bypasses row level security and is limited by privilege below.
alter table public.factor_confirm_permissions enable row level security;

revoke all on table public.factor_confirm_permissions from public, anon, authenticated, service_role;
grant select, insert, delete on table public.factor_confirm_permissions to service_role;

-- ═══ 3. Comments ═══════════════════════════════════════════════════════════
comment on table public.factor_confirm_permissions is
  'Short-lived, one-use permission naming a factor and its account, written by the server; deleted when used; service_role only (select, insert and delete).';
comment on column public.factor_confirm_permissions.factor_id is
  'The factor this permission is for (an auth.mfa_factors id). One live permission per factor.';
comment on column public.factor_confirm_permissions.user_id is
  'The account the factor belongs to.';
comment on column public.factor_confirm_permissions.created_at is
  'When the permission was written.';
comment on column public.factor_confirm_permissions.expires_at is
  'When the permission ends: after created_at and at most 5 minutes after it.';

-- ═══ 4. Post-check ═════════════════════════════════════════════════════════
do $f_tbl_post$
declare
  v_bad text := '';
  v_oid oid := to_regclass('public.factor_confirm_permissions');
  v_txt text;
  r     record;
begin
  if v_oid is null then
    raise exception 'factor_confirm_table_postcheck: public.factor_confirm_permissions is missing'
      using errcode = '55000', hint = 'factor_confirm_table_postcheck';
  end if;

  -- Owner, kind, row level security on and not forced.
  select pg_get_userbyid(c.relowner)::text || ':' || c.relkind::text || ':' || c.relrowsecurity::text || ':' || c.relforcerowsecurity::text
    into v_txt from pg_class c where c.oid = v_oid;
  if v_txt is distinct from 'postgres:r:true:false' then
    v_bad := v_bad || format(' owner, kind or row level security is not as expected (%s);', v_txt);
  end if;

  -- The columns, their types, null rule and default, in order, and no other.
  select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull::text || ' '
                    || coalesce(pg_get_expr(d.adbin, d.adrelid), '-')
                    || case when a.attgenerated <> '' or a.attidentity <> '' then ' generated' else '' end,
                    ', ' order by a.attnum)
    into v_txt
    from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = v_oid and a.attnum > 0 and not a.attisdropped;
  if v_txt is distinct from 'factor_id uuid true -, user_id uuid true -, created_at timestamp with time zone true now(), expires_at timestamp with time zone true -' then
    v_bad := v_bad || format(' the columns are not as expected (%s);', v_txt);
  end if;

  -- The constraints: the primary key on factor_id and the lifetime check, validated, and no other.
  select string_agg(k.conname || ':' || k.contype::text || ':' || k.convalidated::text || ':' || pg_get_constraintdef(k.oid), ' | ' order by k.conname)
    into v_txt from pg_constraint k where k.conrelid = v_oid;
  if v_txt is distinct from 'factor_confirm_permissions_lifetime:c:true:CHECK (((expires_at > created_at) AND (expires_at <= (created_at + ''00:05:00''::interval)))) | factor_confirm_permissions_pkey:p:true:PRIMARY KEY (factor_id)' then
    v_bad := v_bad || format(' the constraints are not as expected (%s);', v_txt);
  end if;

  -- No index but the primary key, no trigger, no rule, no policy.
  if (select count(*) from pg_index i where i.indrelid = v_oid) <> 1 then
    v_bad := v_bad || ' the table has an index other than its primary key;';
  end if;
  if exists (select 1 from pg_trigger t where t.tgrelid = v_oid and not t.tgisinternal) then
    v_bad := v_bad || ' the table has a trigger;';
  end if;
  if exists (select 1 from pg_rewrite w where w.ev_class = v_oid) then
    v_bad := v_bad || ' the table has a rule;';
  end if;
  if exists (select 1 from pg_policy p where p.polrelid = v_oid) then
    v_bad := v_bad || ' the table has a policy;';
  end if;

  -- Privileges: apart from its owner, service_role holds SELECT, INSERT and DELETE and
  -- nothing else, grantable by no one; PUBLIC, anon and authenticated hold
  -- nothing; no column carries a privilege of its own.
  select coalesce(string_agg(g.who || ':' || g.privilege_type || ':' || g.is_grantable::text, ' ' order by g.who, g.privilege_type), '')
    into v_txt
    from (select case when x.grantee = 0 then 'public' else pg_get_userbyid(x.grantee)::text end as who,
                 x.privilege_type, x.is_grantable
            from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
           where c.oid = v_oid and x.grantee <> c.relowner) g;
  if v_txt is distinct from 'service_role:DELETE:false service_role:INSERT:false service_role:SELECT:false' then
    v_bad := v_bad || format(' the privileges are not as expected (%s);', v_txt);
  end if;
  for r in
    select a.attname from pg_attribute a where a.attrelid = v_oid and a.attnum > 0 and a.attacl is not null
  loop
    v_bad := v_bad || format(' column %s carries a privilege of its own;', r.attname);
  end loop;
  for r in
    select v.role_name from unnest(array['anon', 'authenticated', 'service_role']) v(role_name)
     where case v.role_name when 'service_role' then not (has_table_privilege(v.role_name, v_oid, 'INSERT') and has_table_privilege(v.role_name, v_oid, 'DELETE') and has_table_privilege(v.role_name, v_oid, 'SELECT'))
                            else has_table_privilege(v.role_name, v_oid, 'INSERT') end
  loop
    v_bad := v_bad || format(' role %s does not hold the expected right;', r.role_name);
  end loop;

  if v_bad <> '' then
    raise exception 'factor_confirm_table_postcheck:%', v_bad using errcode = '55000', hint = 'factor_confirm_table_postcheck';
  end if;
end
$f_tbl_post$;

reset lock_timeout;
