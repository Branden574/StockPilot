-- supabase/tests/security_invariants.test.sql
-- ============================================================================
-- The machine-checkable subset of docs/security/SECURITY-INVARIANTS.md.
--
-- WHAT MAKES THIS FILE DIFFERENT FROM THE PER-MIGRATION TESTS
-- -----------------------------------------------------------
-- Every other file in this directory proves one migration: it names the objects
-- that migration touched and asserts their end state. That is the right shape
-- for a fix, and the wrong shape for an invariant — it says nothing about the
-- NEXT function, table, view or policy somebody adds.
--
-- This file is the other half. Each assertion sweeps a whole class of object,
-- states the property that must hold for every member of the class, and carries
-- an EXPLICIT ALLOWLIST of the members that are deliberately exempt. The
-- consequence is the one that matters: a new violation FAILS, because a new
-- object is not on any allowlist. Adding an exemption is a visible one-line
-- diff with a stated reason, reviewable on its own.
--
-- ASSERT THE PROPERTY, NEVER A SNAPSHOT
-- -------------------------------------
-- This program already shipped roughly eight tautological assertions once and
-- had to remove them, and it caught two PRE-EXISTING tests that were DEFENDING
-- vulnerabilities because they asserted observed behaviour instead of the
-- security property. So no assertion here is of the form "there are currently N
-- of X". Where a count appears it is a count of VIOLATIONS and the expected
-- value is 0, which stays correct as the schema grows.
--
-- VACUITY CONTROLS
-- ----------------
-- A sweep that selects nothing passes forever. Every section therefore carries
-- a control proving its detector still discriminates: that the privilege probe
-- returns true for a deliberately-open function and false for a deliberately-
-- closed one, that the tautology regex matches a synthetic tautology and not a
-- legitimate cross-relation comparison, that the constraint detector fires on a
-- constrained column and not on an unconstrained one, and that each population
-- being swept is non-empty. If a future refactor renames a catalog column or
-- breaks a regex, the control fails instead of the sweep silently passing.
--
-- HOW TO PROVE THIS FILE CAN FAIL (do this when you change it)
-- -----------------------------------------------------------
-- Introduce one violation, confirm the expected assertion goes red, revert:
--   * INV-1  create a SECURITY DEFINER function in public returning a non-
--            trigger type and leave the default PUBLIC grant in place.
--   * INV-5  create a table in public with an organization_id column and no
--            `alter table ... enable row level security`.
--   * INV-8  create a view in public WITHOUT `with (security_invoker = true)`.
--   * INV-11 create a policy on an org-scoped table with `using (true)`.
--   * INV-12 create a policy whose predicate contains `x.organization_id =
--            x.organization_id`.
--   * INV-15 add a `*_path` column to a table in public with no CHECK.
--   * INV-25 create a SECURITY DEFINER function in public, grant EXECUTE to
--            `authenticated`, and write a body with no auth.uid()/has_org_role/
--            has_permission/is_org_member in its code (this is the 0342
--            shape). Since S49 a mention in a comment, in a quoted string or
--            inside a longer name does not count (see _sec_inv_gate_re
--            below).
--   * INV-27 create a function in public, ledger or gate without `set search_path`
--            (or `alter function ... reset search_path` on an existing one).
--
-- INV-29 and INV-30 need no hand recipe: they plant their own probes and are
-- the standing proof that INV-25/26 can still fail. The same holds for
-- INV-32, INV-34 and INV-36 (0371), the controls for INV-31, INV-33 and
-- INV-35, for INV-39 (0373), the control for INV-37 and INV-38, and for
-- INV-41 (0373), the control for INV-40, and for
-- INV-18b, INV-18c, INV-28b and INV-30c (T23), the controls for INV-15, INV-16,
-- INV-27 and INV-27b, and the allowlist audit INV-26 and INV-31 share, and
-- for INV-7b, INV-11b, INV-30d, INV-30e, INV-41b and INV-41c (T24), the
-- controls for the partitioned-table arm of INV-5, INV-6 and INV-11, the
-- side-effect arm of the allowlist audit, INV-40b and INV-40c, and for
-- INV-41d and INV-41e, the controls for INV-40d and for the SET-clause forms
-- INV-40b and INV-40c read, and for INV-30f, INV-30g and INV-30i, the
-- controls for the structure-or-privilege arm of the allowlist audit and for
-- the name census INV-30h.
--
-- Pure catalog introspection — no fixtures, no seeded rows, no roles switched.
-- `begin`/`rollback` for house consistency and so the temporary allowlist
-- tables never outlive the run.
-- ============================================================================

begin;
-- Re-pinned by stack/0639: the pins follow the wrapped text of the rules (a sub-select around auth.uid() and current_setting()).

-- Re-pinned by 0578: the plan counts INV-58 and INV-58b.
-- Re-pinned by 0579: the plan counts INV-59 and INV-59b.
-- Re-pinned by 0613: the plan counts INV-60 and INV-60b.
-- Re-pinned by 0623: the plan counts INV-64 and INV-64b.
select plan(110);
-- Re-pinned by db/factor-confirm-follows-permission: the plan counts INV-65 and INV-65b.
-- Re-pinned by db/order-entry-through-placing-functions: the fixtures insert orders and lines as the signed-in role, which now needs the placing flag, so the file raises it once for its transaction (as the placing function does in the product); and the flag allowlist M gains the placing function's stockpilot.order_create.
do $order_entry$ begin perform set_config('stockpilot.order_create', pg_current_xact_id()::text, true); end $order_entry$;
-- Re-pinned by fix/attachment-rows-are-inserted-by-the-server-only: INV-50, INV-57 and INV-57b hold the state the migration 0629 leaves (no INSERT rule and no INSERT or UPDATE privilege on the attachment tables for the API roles).
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.import_jobs',
  'public.inventory_stock',
  'public.maintenance_request_attachments',
  'public.putaway_moves',
  'public.size_count_adjustments',
  'public.tolerance_profiles'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;


-- ═══════════════════════════════════════════════════════════════════════════
-- ALLOWLISTS
--
-- Each row is an exemption someone has to defend. Keep the `why` column
-- populated: it is the review artifact, and an entry with no reason is a
-- finding in itself.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── A. SECURITY DEFINER functions in `public` that anon may execute ─────────
--
-- Keyed on proname, not on the full signature: an entry therefore exempts every
-- overload of that name from INV-1, and INV-2 checks every overload's body. The
-- looser key is deliberate — a new overload should inherit the scrutiny, not the
-- exemption.
--
-- Nothing here is exempt because it is harmless to call. Every one of these
-- carries its OWN authorization gate inside its body, which INV-2 verifies
-- structurally. `anon` reaching them means `auth.uid()` is null, and each then
-- either returns false/empty or raises.
create temporary table _sec_inv_anon_secdef_allow (proname text primary key, why text not null);
insert into _sec_inv_anon_secdef_allow (proname, why) values
  -- The three authorization predicates themselves. Referenced inside RLS
  -- policies, so `authenticated` must keep EXECUTE (see 0318's outage hazard);
  -- each resolves membership through auth.uid() and is false for anon.
  ('has_org_role',              'authorization predicate; resolves auth.uid() membership, false for anon'),
  ('has_permission',            'authorization predicate; resolves auth.uid() membership, false for anon'),
  ('is_org_member',             'authorization predicate; resolves auth.uid() membership, false for anon'),
  ('user_org_role',             'authorization predicate; returns null for a caller with no membership'),
  -- Order lifecycle RPCs. Each opens with a role/permission check on the
  -- order''s own organization.
  ('approve_order_request',     'gates on has_permission for the order''s org before mutating'),
  ('approve_partial',           'gates on has_permission for the order''s org before mutating'),
  ('cancel_order_request',      'gates on has_permission for the order''s org before mutating'),
  ('close_partial',             'gates on has_permission for the order''s org before mutating'),
  ('resume_fulfillment',        'gates on has_permission for the order''s org before mutating'),
  ('confirm_physical_signature','gates on has_permission for the order''s org before mutating'),
  -- Picking claim/lock RPCs (0237, 0289-0291). Identity-bound: they compare
  -- assigned_picker_id against auth.uid().
  ('assign_picking',            'gates on has_permission; assignment compared against auth.uid()'),
  ('claim_picking',             'claims FOR auth.uid(); a null uid cannot claim'),
  ('release_picking',           'releases only the claim held by auth.uid()'),
  ('complete_picking',          'gates on has_permission for the order''s org'),
  ('reopen_picking',            'manager override; gates on has_permission and records the actor'),
  ('partial_pick_line',         'gates on has_permission for the line''s org'),
  -- Cycle-count assignee lock (0282).
  ('assign_cycle_count',        'gates on has_permission for the count''s org'),
  ('release_cycle_count',       'releases only the assignment held by auth.uid()'),
  ('force_reassign_cycle_count','manager override; gates on has_permission and requires a reason'),
  -- Per-user MFA material (0027). Scoped to auth.uid() by construction.
  ('generate_mfa_recovery_codes','issues codes for auth.uid() only; anon has no row to write'),
  -- Re-pinned by 0548: the reason now says the call is counted for auth.uid() first.
  ('consume_mfa_recovery_code', 'consumes a code belonging to auth.uid() only; counts each call of auth.uid() first'),
  -- Per-user session management (0213).
  ('revoke_my_other_sessions',  'operates on auth.uid()''s own sessions only'),
  ('revoke_my_session',         'operates on auth.uid()''s own sessions only'),
  -- Settings write.
  ('set_default_bin',           'gates on has_permission for the target org'),
  -- Movement note edit (0274/0307).
  ('edit_movement_note',        'gates on has_permission for the movement''s org');

-- ── E. SECURITY DEFINER functions in `public` that `authenticated` may execute
--       WITHOUT an authorization gate in their own body ─────────────────────
--
-- 0346 closed the class that this list exists to police: three definer
-- helpers (apply_cycle_count_location_delta, ensure_org_placement_locations,
-- ensure_warehouse_placement_locations) were executable by every signed-in
-- user with no in-body check — a viewer in another org could rewrite a victim
-- rack's holding with no ledger row. INV-25/26 below now apply to
-- `authenticated` the discipline INV-1..3 apply to anon.
--
-- Everything listed here is a READ-ONLY predicate that RLS policies and other
-- functions evaluate AS THE USER, so `authenticated` must keep EXECUTE, and
-- each exposes at most a BOOLEAN about a caller-supplied uuid. None writes.
-- Adding a name here must be defended in `why`; a function that WRITES must
-- never appear, nor one that reaches a write through what it calls (INV-26
-- follows its calls, T23), nor one with a side effect that is not a table
-- write: a setting, a sequence, a notification or an advisory lock (T24).
--
-- _cycle_count_location_facts was the one entry that exposed ATTRIBUTES rather
-- than a boolean (org, warehouse, kind, deleted_at for any location uuid) and
-- it is gone from this list: 0350 gave it post_cycle_count's own has_org_role
-- gate, so INV-25 now judges it on its body like everything else. The
-- exemption it held is the reason to distrust attribute-returning entries —
-- "reading past RLS is the point" justified the SECURITY DEFINER, never the
-- missing authorization check.
--
-- user_can_access_warehouse and user_can_access_inventory are gone from it
-- too (S53): they answered for any person a signed-in caller named, and the
-- reason they were listed (policies evaluate them AS THE USER) justified
-- keeping EXECUTE, never letting the caller choose the subject. Since S53
-- they answer only for auth.uid(), an admin of the warehouse's organization
-- or the service role, a check in their own code, so INV-25 judges them on
-- their bodies; the code that asks about another member calls the
-- definer-only twins, and INV-43 below holds every caller to that.
create temporary table _sec_inv_auth_secdef_nogate_allow (proname text primary key, why text not null);
insert into _sec_inv_auth_secdef_nogate_allow (proname, why) values
  ('item_in_org',                 'boolean FK-org predicate used by write RLS (0201-0206); null-tolerant by design'),
  ('location_in_org',             'boolean FK-org predicate used by write RLS (0201-0206)'),
  ('assert_location_in_org',      'raising variant of location_in_org used inside stock RPCs'),
  ('category_in_org',             'boolean FK-org predicate used by write RLS'),
  ('charter_in_org',              'boolean FK-org predicate used by write RLS'),
  ('supplier_in_org',             'boolean FK-org predicate used by write RLS'),
  ('warehouse_in_org',            'boolean FK-org predicate used by write RLS'),
  ('bin_in_org',                  'boolean FK-org predicate used by write RLS (inventory_stock, putaway_moves); warehouse_in_org''s body for bins'),
  ('connection_in_org',           'boolean FK-org predicate used by write RLS (connection_mappings, connection_sync_log); bin_in_org''s body for connections'),
  ('outbox_event_in_org',         'boolean FK-org predicate used by write RLS (connection_sync_log); bin_in_org''s body for queued events'),
  ('purchase_order_in_org',       'boolean FK-org predicate used by write RLS'),
  ('product_group_in_org',        'boolean FK-org predicate used by write RLS (0294+)'),
  ('module_enabled',              'boolean entitlement read (organization_modules row, OR organizations.all_modules_comp answered only to that org''s members, 0354) evaluated inside RLS/RPCs'),
  ('org_can_enable_module',       'boolean entitlement read (plan tier), answered only to a member of the organization asked about or a context with no end user (0354 form), used by module settings');

-- ── B. Tables in `public` allowed to run without RLS ───────────────────────
-- Intentionally EMPTY. Every table in this schema has RLS enabled today, and
-- there is no known class of table here that should not. A future non-tenant
-- reference table is the plausible exception — add it with a reason, and expect
-- the reason to be challenged.
create temporary table _sec_inv_rls_exempt_tables (relname text primary key, why text not null);

-- ── C. Views in `public` allowed to run without security_invoker ───────────
-- Intentionally EMPTY. A view without `security_invoker = true` executes with
-- its OWNER's privileges, so it reads straight through RLS: on this schema that
-- is a cross-tenant read of whatever it selects, available to anyone who holds
-- SELECT on the view. All six views carry the option today.
create temporary table _sec_inv_view_exempt (relname text primary key, why text not null);

-- ── D. Storage buckets allowed to be PUBLIC ────────────────────────────────
-- A public bucket serves every object in it to an unauthenticated URL with no
-- policy evaluation, so this list is the complete set of object classes we have
-- accepted as world-readable.
create temporary table _sec_inv_public_bucket_allow (id text primary key, why text not null);
insert into _sec_inv_public_bucket_allow (id, why) values
  ('org-logos',   'org logo is rendered on public order links and outbound email; not tenant data'),
  ('user-avatars','avatar is rendered in shared UI and email; READ scoping to the owner''s folder is asserted in 0322 s.2');

-- ── E. Path-bearing columns with no traversal CHECK yet (KNOWN GAP) ────────
-- EMPTY since 0326 closed the last five gaps (item_attachments,
-- cycle_count_ai_scans, import_jobs, size_count_training_samples,
-- support_tickets) — every path-bearing column in public now carries the 0323
-- predicate, and INV-15 enforces all of them with no exemptions. The table
-- stays so a future gap has somewhere visible to be recorded (and so INV-16
-- refuses a stale entry when that gap is later closed); an entry here is a
-- finding to be defended, never a default.
create temporary table _sec_inv_path_check_gap (relname text, attname text, why text not null,
  primary key (relname, attname));

-- ── The writer detector allowlists E and F are audited with (0395, L19) ────
--
-- An allowlisted entry must never write. Until 0395 the detector was
-- \m(insert\s+into|update\s+public\.|delete\s+from)\M, which missed MERGE INTO,
-- UPDATE ONLY, an unqualified UPDATE and a quoted "public". It is now 0387's
-- writer forms: INSERT INTO, MERGE INTO [ONLY], DELETE FROM [ONLY], and
-- UPDATE [ONLY] <table> [*] [alias] SET (the SET keeps "for update of" and
-- "on update cascade" out). The UPDATE arm takes a table in ANY schema
-- ("update ledger.t set" and "update auth.users set" count as much as
-- "update public.t set"), under any number of qualifiers, each name bare or
-- double-quoted, ONLY with or without parentheses, and the * that may follow
-- a table name; TRUNCATE counts (T23). The writer census of the allowlist
-- audit (INV-26, INV-30, INV-30c, INV-31) reads this one row against the raw
-- body and against the body with comments removed, so a comment between two
-- words of a form is read as the space it is. INV-30b plants a probe per
-- form.
create temporary table _sec_inv_writer_re (re text not null);
insert into _sec_inv_writer_re (re) values
  ($re$\m(insert\s+into|merge\s+into|delete\s+from|truncate)\M|\mupdate\s+(only\s*\(?\s*)?(("([^"]|"")+"|[a-z_][a-z0-9_$]*)\s*\.\s*)*("([^"]|"")+"|[a-z_][a-z0-9_$]*)(\s*\))?(\s*\*)?(\s+(as\s+)?("([^"]|"")+"|[a-z_][a-z0-9_$]*))?\s+set\M$re$);

-- The code skeleton of a body (T23), made in one left-to-right pass: each
-- comment becomes a space, each single-quoted literal becomes an empty
-- literal ('') and each double-quoted identifier is kept whole. The
-- replacement puts back the literal's two quotes (groups 1 and 2) or the
-- identifier (group 3); all three are empty for a comment. The allowlist
-- audit reads calls, EXECUTE and the side-effect forms from this text, so a
-- name in a comment or a message is not a call, and INV-40d reads from it
-- whether a set_config call names its setting with one literal. Writes are
-- not read from it: they are read from the raw body, so a write inside a
-- format() string still counts, and from the comments-only text below.
create temporary table _sec_inv_strip_re (re text not null, rep text not null);
insert into _sec_inv_strip_re (re, rep) values
  ($re$/\*(?:[^*]|\*+[^*/])*\*+/|--[^\n\r]*|(')(?:[^']|'')*(')|("(?:[^"]|"")*")$re$, ' \1\2\3 ');

-- Comments only (T24): the same pass, with each quoted literal and each
-- double-quoted identifier put back (group 1) behind a space, so a comment
-- between two words leaves them two words. The setting censuses read this
-- text, because a setting's name is a literal and must stay readable while a
-- name in a comment must not count.
create temporary table _sec_inv_comment_re (re text not null, rep text not null);
insert into _sec_inv_comment_re (re, rep) values
  ($re$/\*(?:[^*]|\*+[^*/])*\*+/|--[^\n\r]*|('(?:[^']|'')*'|"(?:[^"]|"")*")$re$, ' \1');

-- What the pass does not follow. It reads a body as SQL or PL/pgSQL text and
-- knows comments (a line comment ends at a line break or a carriage return,
-- as it does for Postgres), plain quoted literals and double-quoted
-- identifiers. Three forms of such a body put it out of step with the code
-- that runs, so that what follows them would be read as a literal or a
-- comment when it is code, or the other way round: a backslash-escaped quote
-- inside an E'' string (the string may go on across a line break), a
-- dollar-quoted literal, and a block comment inside a block comment. Each is
-- read from the raw body. INV-27b refuses a first-party function whose body
-- holds one, and with them a body in which a quote is left once the pass is
-- done, a function whose own SET clause names standard_conforming_strings
-- (with it off a plain literal takes backslash escapes too) and a function
-- written in any other language. The platform's own functions in storage
-- and graphql_public are read as they are. A plain literal that ends in a
-- backslash ('\', the LIKE escape) is none of the forms. INV-28b plants a
-- probe per form.
create temporary table _sec_inv_unread_re (form text primary key, re text not null);
insert into _sec_inv_unread_re (form, re) values
  ('a backslash-escaped quote in an E string', $re$(^|[^a-z0-9_$])e'([^'\\]|\\[^']|'(\s|--[^\n\r]*[\n\r])*')*\\'$re$),
  ('a dollar-quoted literal',                  $re$\$(([a-z_]|[^\x01-\x7f])([a-z0-9_]|[^\x01-\x7f])*)?\$$re$),
  ('a comment inside a comment',               $re$/\*([^*/]|\*+[^*/]|/+[^*/])*/+\*$re$);

-- Side effects that are not table writes (T24), read from the code skeleton:
-- a setting changed (set_config, or a SET or RESET statement), a sequence
-- moved (setval, nextval), a notification sent (pg_notify, NOTIFY) or an
-- advisory lock taken. A read-only predicate has none of them: a setting
-- changed inside a helper stays changed for the rest of the caller's
-- transaction. A function's name counts bare or double-quoted. SET, RESET
-- and NOTIFY count only where a statement starts (the start of the body,
-- after ";", THEN, ELSE, BEGIN or LOOP), so the SET of an UPDATE is left to
-- the writer forms above. INV-30d plants a probe per form.
create temporary table _sec_inv_side_effect_re (re text not null);
insert into _sec_inv_side_effect_re (re) values
  ($re$\m(set_config|setval|nextval|pg_notify|pg_(try_)?advisory_[a-z_]+)"?\s*\(|(^|;|\m(then|else|begin|loop))\s*(set|reset|notify)\M$re$);

-- A statement that changes structure or privileges, read from the code
-- skeleton where a statement starts (as SET, RESET and NOTIFY are above):
-- ALTER, GRANT, REVOKE, CREATE, DROP and COMMENT ON, and with them the other
-- utility statements that change what the database holds or who may reach
-- it: REFRESH MATERIALIZED VIEW, REINDEX, LOCK, SECURITY LABEL and REASSIGN
-- OWNED. A read-only predicate runs none of them: it is called by every
-- signed-in member, as its owner. The verb counts when a name follows it (a
-- letter or a double quote), so a variable such as drop_count, or one
-- assigned as "v_grant := ...", is not a statement. INV-30f plants a probe
-- per form.
create temporary table _sec_inv_structure_re (re text not null);
insert into _sec_inv_structure_re (re) values
  ($re$(^|;|\m(then|else|begin|loop))\s*((alter|grant|revoke|create|drop|reindex|lock)\s+["a-z]|comment\s+on\M|refresh\s+materialized\M|security\s+label\M|reassign\s+owned\M)$re$);

-- An identity setting being set (T24). `re` is read from the body with
-- comments removed and quoted text kept: set_config with the literal name
-- request.jwt.* (auth.uid() and auth.role() read these), role or
-- session_authorization, or a SET or RESET statement naming one of them,
-- bare or double-quoted. `cfg` is read from each entry of the function's own
-- SET clause (pg_proc.proconfig holds "name=value"): a function created with
-- SET role = ... runs its body as that role.
create temporary table _sec_inv_identity_set_re (re text not null, cfg text not null);
insert into _sec_inv_identity_set_re (re, cfg) values
  ($re$\mset_config"?\s*\(\s*'\s*(request\.jwt[^']*|role|session_authorization)\s*'|(^|;|\m(then|else|begin|loop))\s*(set\s+(local\s+|session\s+)?|reset\s+)("?role\M|"?session_authorization\M|session\s+authorization\M|"?request\.jwt)$re$,
   $re$^(role|session_authorization|request\.jwt[^=]*)=$re$);

-- A stockpilot.* transaction flag being set (T24). `re` is read from the
-- same text: set_config with a literal name, or a SET statement. Its one
-- group is the flag's whole name, every dotted part of it; a name finished
-- at run time ('stockpilot.' || x) reads as "stockpilot." and is on no list
-- (INV-40d names that call as well). `cfg` is read from each entry of the
-- function's own SET clause; its one group is the flag's name.
create temporary table _sec_inv_flag_set_re (re text not null, cfg text not null);
insert into _sec_inv_flag_set_re (re, cfg) values
  ($re$(?:\mset_config"?\s*\(\s*'\s*|(?:^|;|\m(?:then|else|begin|loop))\s*set\s+(?:local\s+|session\s+)?"?)(stockpilot\.[a-z0-9_.$]*)$re$,
   $re$^(stockpilot\.[^=]*)=$re$);

-- A set_config call and the name it passes, read from the code skeleton,
-- where every literal is ''. `any_re` is a call; `literal_re` is a call
-- whose first argument is one quoted literal and nothing more, then a comma.
-- The two censuses above read a setting's name out of that literal, so a
-- name they could not read whole (two literals joined, a literal continued
-- on the next line, an E'' string, a variable, a format() call, a cast) has
-- to be refused: INV-40d holds the two counts equal for every function.
create temporary table _sec_inv_setting_call_re (any_re text not null, literal_re text not null);
insert into _sec_inv_setting_call_re (any_re, literal_re) values
  ($re$\mset_config"?\s*\($re$, $re$\mset_config"?\s*\(\s*''\s*,$re$);

-- ── The gate detector INV-2, INV-25 and INV-31 share (S49) ─────────────────
--
-- A body counts as gated when one of the four gate names appears as a whole
-- word in its code skeleton: the body read through _sec_inv_strip_re above,
-- the one pass the text censuses share, which turns each comment into a space
-- and each single-quoted literal into '' and keeps a double-quoted identifier
-- whole, so the construct that starts first wins: a quote inside a comment,
-- or -- inside a string, is consumed by the construct it sits in. INV-27b
-- refuses a first-party body that pass does not follow (a backslash-escaped
-- quote in an E'' string, a dollar-quoted literal, a comment inside a
-- comment, a quote left once the pass is done), so for those bodies the
-- skeleton is the code that runs. gate_re is matched on that skeleton. A name
-- proves the gate is called, not that the call decides anything (an identity
-- comparison passes too).
create temporary table _sec_inv_gate_re (gate_re text not null);
insert into _sec_inv_gate_re (gate_re) values
  ($re$\m(auth\.uid|has_org_role|has_permission|is_org_member)\M$re$);

-- ── F. SECURITY DEFINER functions in `ledger` that `authenticated` may execute
--       WITHOUT an authorization token in their own body (0371) ──────────────
--
-- INV-25 sweeps `public` only. The `ledger` schema (0359) is not exposed by
-- PostgREST, but `authenticated` holds USAGE on it and EXECUTE on its bodies,
-- because the INVOKER public wrappers call into it as the user. A DEFINER
-- function there is reachable from any INVOKER code path the user can start,
-- so it needs its own gate exactly as a public one does (the 0346 lesson).
-- 0371 added the first DEFINER writer there (ledger.apply_holding_delta); INV-31
-- makes the rule a catalog property. Same discipline as allowlist E: an entry
-- must be read-only (INV-31 withdraws it the day it writes) and defended here.
create temporary table _sec_inv_ledger_secdef_nogate_allow (proname text primary key, why text not null);
insert into _sec_inv_ledger_secdef_nogate_allow (proname, why) values
  ('cycle_count_line_superseded', 'boolean read of other counts'' movements for ledger.post_cycle_count (0369); answers only inside a ledger transaction (ledger.active()), writes nothing');

-- ── G. Tables whose SELECT is warehouse-scoped but that carry a permissive
--       FOR ALL policy (0371) ────────────────────────────────────────────────
--
-- A FOR ALL policy's USING clause also applies to SELECT, and permissive
-- policies OR together, so a FOR ALL write policy on a table whose SELECT
-- policy is warehouse-scoped silently widens that SELECT to everyone the
-- write policy admits. That is exactly how staff read every warehouse's
-- item_stock_levels until 0371. INV-35 forbids the shape; an entry here must
-- say why its FOR ALL USING cannot widen reads.
-- purchase_orders has INSERT and UPDATE policies since 0491 (next_po_number is
-- SECURITY DEFINER, so PO numbers count every purchase order), so it has no
-- row here, and INV-35 would call one stale.
create temporary table _sec_inv_forall_on_scoped_allow (relname text primary key, why text not null);
insert into _sec_inv_forall_on_scoped_allow (relname, why) values
  -- Re-pinned by 0539 (S54): the reason names the permission term.
  ('warehouses',      'warehouses_admin_write USING is has_org_role(admin) and has_permission(organization:update), narrower than warehouses_select (member AND (manager+ OR user_can_access_warehouse read)), so it cannot widen reads');

-- ── H. Functions that still call the NON-recording public.apply_level_delta
--       (0373) ──────────────────────────────────────────────────────────────
--
-- Since 0373 every null-location draw goes through ONE engine,
-- ledger.apply_level_delta_for, which records which holdings it touched for
-- the movement id its caller passes. public.apply_level_delta passes a NULL
-- id, so a caller of it moves stock with no provenance. INV-37 makes every
-- such caller a visible, defended exception.
create temporary table _sec_inv_ald_caller_allow (fn text primary key, why text not null);
insert into _sec_inv_ald_caller_allow (fn, why) values
  ('ledger.post_cycle_count', 'F1-frozen: its residual null-location draw stays unrecorded (0373 owner Q4); pgTAP 0373 D30 pins the gap so it flips on purpose when the count slice passes a movement id');

-- ── I. Callers of the draw engine, and the arguments each passes (0373) ────
--
-- A recorded draw is only true if the draw a caller writes into a movement
-- row is the one its OWN engine call just returned, for its own drawer.
-- INV-38 holds every caller to that shape: a recorder assigns every call to
-- v_prov with (record = true, drawer = v_user) and writes v_prov into the
-- next stock_movements INSERT; the non-recording wrapper passes
-- (false, null). A new caller must be listed here with its arguments.
create temporary table _sec_inv_engine_caller_allow (fn text primary key, rec_args text not null, why text not null);
insert into _sec_inv_engine_caller_allow (fn, rec_args, why) values
  ('public.apply_level_delta',          'false, null',  'the non-recording wrapper: moves holdings exactly as before, returns no draw (its callers are INV-37''s list)'),
  ('ledger.adjust_stock',               'true, v_user', 'every null-location adjust (phone, web, AI, restore, picking, reversal, cancel restock, receipt fallback)'),
  ('ledger.distribute_bundle',          'true, v_user', 'the pre-assembled kit drain and each component draw'),
  ('ledger.assemble_bundle',            'true, v_user', 'each component draw and the kit''s Staging landing'),
  ('ledger.process_return_disposition', 'true, v_user', 'the restock landing and the scrap draw, each written into its own leg''s row');


-- ── J. First-party functions deliberately left without a search_path pin
--       (T23) ────────────────────────────────────────────────────────────────
--
-- Keyed on the full signature (to_regprocedure text), not on the name: a new
-- overload must earn its own exemption, unlike allowlist A, whose name key is
-- safe because INV-2 re-checks every overload's body. INV-27 refuses an entry
-- whose function is gone or pinned now, and one that no longer meets the terms
-- that make an unpinned function harmless here: SECURITY INVOKER, and no API
-- role (anon, authenticated, service_role) may execute it.
create temporary table _sec_inv_search_path_allow (sig text primary key, why text not null);
insert into _sec_inv_search_path_allow (sig, why) values
  ('ledger._seal(uuid,uuid,uuid,text,public.stock_draw_holding[],uuid[])',
   'SECURITY INVOKER with no EXECUTE for any API role (0373:544-545); runs only under its one caller, the SECURITY DEFINER engine ledger.apply_level_delta_for, pinned to search_path = public; every name in its body is schema-qualified; a SET would cost a GUC save and restore per recorded draw (0373:417-421); 0373 A13 pins its proconfig NULL');

-- ── K. Functions with no first-party body that an allowlist E or F entry may
--       reach (T23) ─────────────────────────────────────────────────────────
--
-- The allowlist audit reads first-party SQL and PL/pgSQL bodies in public and
-- ledger. A function anywhere else, or an extension member anywhere (a C
-- function, net.http_post), has no body the audit can judge and may still
-- write, so an entry that reaches one loses its exemption unless it is listed
-- here with its reason. Keyed on schema.name (these are not our functions;
-- an overload would be the platform's). INV-26 refuses a stale row: the
-- function is gone, or no entry reaches it any more.
create temporary table _sec_inv_external_callee_allow (fn text primary key, why text not null);
insert into _sec_inv_external_callee_allow (fn, why) values
  ('auth.uid', 'reads the caller''s JWT subject and writes nothing (module_enabled calls it, and is_org_member under it)');

-- ── L. Functions that set an identity setting (T24) ────────────────────────
--
-- request.jwt.claim.sub and request.jwt.claims are what auth.uid() reads, and
-- role and session_authorization are who the statement runs as. A function
-- that sets one, in its body or through its own SET clause, changes who the
-- rest of the transaction (or its own body) acts as, so every first-party
-- function that does is listed here with its reason, keyed on its full
-- signature like allowlist J. INV-40b refuses a function that is not listed,
-- a row whose function is gone or sets none of them any more, and a listed
-- function that anon or authenticated may execute.
create temporary table _sec_inv_identity_setter_allow (sig text primary key, why text not null);
insert into _sec_inv_identity_setter_allow (sig, why) values
  ('public.exception_evidence_record(uuid,uuid,text,text,text,bigint,timestamptz,text)',
   'service_role only, and its body refuses authenticated and anon (0375); it puts the uploader''s id in request.jwt.claim.sub and request.jwt.claim.role for two helper calls that answer for auth.uid(), with is_local = true, and puts the previous values back before anything is written (0375:514-529); pinned per function by 0375 G7 and G12');

-- ── M. Functions that raise a stockpilot.* transaction flag (T24) ──────────
--
-- A stockpilot.* setting is a flag that a guard, a policy or a trigger reads
-- to tell a write made inside one of our functions from a direct one. Four
-- of the flags have a census of their own (stockpilot.ledger in 0359 test
-- 17, stockpilot.order_submit in 0391 G5, stockpilot.return_exchange in 0397
-- A1b, stockpilot.draw_scope in INV-40). This list holds every (flag,
-- function) pair, so a new flag, and a new function that raises an existing
-- one, are both a reviewed row here. Keyed on schema.name, as those censuses
-- are. INV-40c refuses a pair that is not listed and a row that matches no
-- function body or SET clause any more.
create temporary table _sec_inv_flag_setter_allow (flag text not null, fn text not null, why text not null, primary key (flag, fn));
insert into _sec_inv_flag_setter_allow (flag, fn, why) values
  ('stockpilot.ledger', 'public.adjust_stock',                'ledger wrapper: raises the flag around its call into ledger (0359; also 0359 test 17)'),
  ('stockpilot.ledger', 'public.assemble_bundle',             'ledger wrapper (0359; also 0359 test 17)'),
  ('stockpilot.ledger', 'public.distribute_bundle',           'ledger wrapper (0359; also 0359 test 17)'),
  ('stockpilot.ledger', 'public.post_cycle_count',            'ledger wrapper (0359; also 0359 test 17)'),
  ('stockpilot.ledger', 'public.post_receipt_v2',             'ledger wrapper (0359; also 0359 test 17)'),
  ('stockpilot.ledger', 'public.process_return_disposition',  'ledger wrapper (0359; also 0359 test 17)'),
  ('stockpilot.ledger', 'public.reverse_receipt',             'ledger wrapper (0359; also 0359 test 17)'),
  ('stockpilot.ledger', 'public.transfer_stock',              'ledger wrapper (0359; also 0359 test 17)'),
  ('stockpilot.order_submit', 'public.place_order_request',       'one of the two writers of order_submissions (0391; also 0391 G5)'),
  ('stockpilot.order_create', 'public.place_order_request',       'raises the flag around its one create call and clears it after; an order header or line inserted by an API role is accepted only while it (or add_lines, for a line) holds the transaction''s id'),
  ('stockpilot.order_submit', 'public.withdraw_order_submission', 'one of the two writers of order_submissions (0391; also 0391 G5)'),
  ('stockpilot.portal_order_submit', 'public.place_portal_order_request', 'the portal''s keyed Place order: raises the flag around its one call to _record_portal_order_submission and puts the previous value back; service_role only (also portal_order_submission_key G4)'),
  ('stockpilot.return_exchange', 'public._return_exchange_on_cancel',        'no API role may execute it (0396, 0397; also 0397 A1b)'),
  ('stockpilot.return_exchange', 'public._return_replacement_cancel_order',  'no API role may execute it (0396, 0397; also 0397 A1b)'),
  ('stockpilot.return_exchange', 'public._return_replacement_close_partial', 'no API role may execute it (0397; also 0397 A1b)'),
  ('stockpilot.draw_scope', 'ledger._seal',                'the draw scope cache, not a guard; no API role may execute it (0373; also INV-40)'),
  ('stockpilot.draw_scope', 'ledger.tg_forget_draw_scope', 'clears the draw scope cache (0373; also INV-40)'),
  ('stockpilot.add_lines', 'public.add_order_request_lines', 'raises the flag around its own top-ups and new lines, and puts the previous value back; the top-up helper runs only under it (0413)'),
  ('stockpilot.exchange_kept_lines', 'public.change_return_replacement', 'names the exchange lines it keeps, one per item check, and puts the previous value back (0413)'),
  ('stockpilot.pick_from', 'public.complete_picking_with_racks', 'names the racks the picker chose for one line, keyed to its own transaction and item, around that line''s adjust_stock only, and puts the previous value back; the draw engine reads it for a recorded placed decrement of that item only (0495; also 0495 C1e, F)'),
  ('stockpilot.pick_local', 'public.complete_picking', 'names the order''s warehouse for one line''s draw, keyed to its own transaction and item, around that line''s adjust_stock only, and puts the previous value back; the draw engine reads it for a recorded placed decrement of that item only, to take only live places in that warehouse or at organization level (0496; also 0496 F)'),
  ('stockpilot.pick_local', 'public.complete_picking_with_racks', 'the same as complete_picking''s, at the same places (0496; also 0496 P2, F)'),
  ('stockpilot.derived_write', 'public.set_order_catalog_visibility', 'writes the two order catalog columns without moving updated_at, and puts the previous value back (0413)'),
  ('stockpilot.derived_write', 'public._backfill_variant_size',       'the 0303 size backfill, which leaves updated_at alone'),
  ('stockpilot.idempotency_write', 'ledger.post_receipt_v2',   'raises the flag (the transaction id) around its own retry key insert, and puts the previous value back (0464; also 0464 P6, F1)'),
  ('stockpilot.idempotency_write', 'ledger.distribute_bundle', 'raises the flag (the transaction id) around its own retry key insert and update, and puts the previous value back (0464; also 0464 P6, F1)'),
  ('stockpilot.idempotency_write', 'public.start_targeted_recount',    'raises the flag (the transaction id) around its own retry key insert and update, and puts the previous value back; the idempotency_keys guard admits an API role''s write only under it (0466; also 0466 P3)'),
  ('stockpilot.idempotency_write', 'public.draft_order_shortfall_pos', 'raises the flag (the transaction id) around its own retry key insert and update, and puts the previous value back; the idempotency_keys guard admits an API role''s write only under it (0466; also 0466 P3)'),
  ('stockpilot.idempotency_write', 'public.start_filtered_cycle_count', 'raises the flag (the transaction id) around its own retry key insert and update, and puts the previous value back; the idempotency_keys guard admits an API role''s write only under it (0536; also 0536 I1)'),
  ('stockpilot.cc_criteria_write', 'public.start_filtered_cycle_count', 'raises the flag (the transaction id) around its one header insert and its one line insert, and puts the previous value back; the filtered count guards admit an API role''s criteria and line writes only under it (0536; also 0536 C1, C1c)'),
  ('stockpilot.auto_response_set', 'public.platform_auto_response_set', 'raises the flag (the transaction id) around its one write of the automatic response state or a kind, and clears it; the two guards admit a raised mode or a released all_off only under it and only from that statement; service_role only (0484; also 0484 test)');
insert into _sec_inv_flag_setter_allow (flag, fn, why) values
  ('stockpilot.stock_operation', 'public.adjust_stock_once', 'raises the flag (the transaction id) around its one stock_operations insert, and puts the previous value back; the table''s insert rule admits an API role''s write only under it (0630; also 0630 test D1, Z3)');

-- ── N. Inlinable row predicates: an SQL-standard body and no SET clause
--       (T23, 0470) ─────────────────────────────────────────────────────────
--
-- A SET clause stops Postgres inlining a SQL function. For a predicate that
-- PostgREST filters on as a computed field, a call that is not inlined builds
-- each row's whole value first, which reads every out-of-line column (an
-- inventory record's 1536-dimension embedding, about 6 KB) on every row the
-- filter judges. An entry here is exempt from INV-27 (no search_path pin) and
-- from INV-27b's refusal of an SQL-standard body, only while all of these
-- hold (the audit view below, read by INV-27 and INV-27b; INV-28c plants
-- probes inside and outside them):
--   * its body is exactly the body a reviewer read: the md5 of
--     pg_get_function_sqlbody (the stored body, deparsed) equals body_md5.
--     This is the term that keeps the exemption narrow. The other terms
--     below cannot tell what a body does: built-in functions are pinned
--     objects and record no dependency, including those that run SQL text
--     resolved with the caller's search_path at call time (query_to_xml,
--     ts_stat, to_regclass('name')) and those with side effects
--     (set_config, advisory locks), and a subquery over a table records
--     only column dependencies, so a scan of other rows of the argument's
--     own table records nothing the terms below refuse. Any CREATE OR
--     REPLACE of an entry therefore fails INV-27 until a reviewer reads the
--     new body (pg_get_function_sqlbody) and records its md5 here. A
--     Postgres release that deparses the body differently fails the same
--     way (closed), and is fixed the same way;
--   * SECURITY INVOKER, LANGUAGE sql, IMMUTABLE, returns boolean;
--   * an SQL-standard body (RETURN or BEGIN ATOMIC): Postgres stores it
--     parsed, with every operator, function and type it names bound when the
--     function is created, so the caller's search_path cannot rebind them
--     (text a built-in runs at call time is another matter; see above);
--   * no SET clause at all;
--   * its recorded dependencies name no function, no operator, no whole
--     relation and no column of any relation but the row types it is handed
--     as arguments: a first-party function or operator it calls, a
--     shadowing operator present when it was created, or a column read
--     from another table is refused even before the body is compared.
-- Keyed on the full signature, as allowlist J is, and on the body.
create temporary table _sec_inv_inline_predicate_allow (
  sig text primary key,
  body_md5 text not null,
  why text not null
);
-- is_low_stock's body as Postgres stores it (pg_get_function_sqlbody):
--   RETURN (COALESCE(((p_item).quantity_on_hand <= (0)::numeric), false) OR COALESCE((((p_item).reorder_point > (0)::numeric) AND (COALESCE((p_item).quantity_on_hand, (0)::numeric) <= (p_item).reorder_point)), false))
insert into _sec_inv_inline_predicate_allow (sig, body_md5, why) values
  ('public.is_low_stock(public.inventory_items)', '7676dccbb78ed418b35e7793a0a17a0b',
   'the inventory list''s low-stock computed field (0470): PostgREST filters is_low_stock=eq.true on the page, its count and the plan scan, and inventory_list_value calls it per row; inlined, it is the bare comparison of two numeric columns and never reads the row''s embedding');

create temporary view _sec_inv_inline_predicate_audit as
  select a.sig, p.oid,
         coalesce(md5(pg_get_function_sqlbody(p.oid)) = a.body_md5
                  and not p.prosecdef
                  and p.prolang = (select l.oid from pg_language l where l.lanname = 'sql')
                  and p.provolatile = 'i'
                  and p.prorettype = 'boolean'::regtype
                  and p.prosqlbody is not null
                  and p.proconfig is null
                  and not exists (select 1 from pg_depend d
                                   where d.classid = 'pg_proc'::regclass and d.objid = p.oid
                                     and (d.refclassid in ('pg_proc'::regclass, 'pg_operator'::regclass)
                                          or (d.refclassid = 'pg_class'::regclass
                                              and (d.refobjsubid = 0
                                                   or d.refobjid not in (select t.typrelid from pg_type t
                                                                          where t.oid = any (p.proargtypes)
                                                                            and t.typrelid <> 0))))),
                  false) as in_terms
    from _sec_inv_inline_predicate_allow a
    left join pg_proc p on p.oid = to_regprocedure(a.sig);


-- ═══════════════════════════════════════════════════════════════════════════
-- 1. anon / PUBLIC EXECUTE POSTURE ON SECURITY DEFINER FUNCTIONS
--
-- THE P0 THIS ENCODES: Postgres grants `EXECUTE TO PUBLIC` on every new
-- function, and `anon` inherits PUBLIC, so OMITTING a grant does not close a
-- function — it opens it. PostgREST publishes every EXECUTE-able function in
-- `public` at POST /rest/v1/rpc/<name>, and the anon key ships inside the web
-- bundle and the app binary. SECURITY DEFINER then executes the body with the
-- owner's rights, bypassing RLS. 0318 closed the 15 functions that were
-- genuinely exploitable; this section is what stops the sixteenth.
--
-- WHY TRIGGER-RETURNING FUNCTIONS ARE EXCLUDED, AND WHY THAT IS NOT A LOOPHOLE:
-- a function returning `trigger` cannot be invoked as an RPC. PostgREST refuses
-- to expose it and Postgres itself refuses a direct call ("trigger functions can
-- only be called as triggers"). The exclusion is therefore a PROPERTY of the
-- return type, not an observation about today's catalog — which is exactly why
-- 17 of the 58 originally-anon-executable functions were never exploitable.
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-1. The sweep. Any SECURITY DEFINER function in `public` that anon can
-- execute and that is invocable as an RPC must be allowlisted above.
-- has_function_privilege resolves inherited privileges, so this single probe
-- catches a direct `anon=X` grant AND a PUBLIC grant anon would inherit AND a
-- null ACL (which is itself PUBLIC-executable).
select is(
  (select count(*)::int
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.prorettype <> 'trigger'::regtype
      and has_function_privilege('anon', p.oid, 'execute')
      and p.proname not in (select proname from _sec_inv_anon_secdef_allow)),
  0,
  'INV-1: every anon-EXECUTE SECURITY DEFINER function in public that is RPC-invocable is allowlisted'
);

-- INV-2. The allowlist polices itself. An entry only buys an exemption from
-- INV-1 if the function carries its own authorization gate, because that gate
-- is the entire reason the exemption is defensible. This is what stops "add the
-- name to the allowlist" from being a way to ship an ungated anon-callable
-- SECURITY DEFINER function. The gate must be in the CODE (_sec_inv_gate_re,
-- S49); offenders are named in the failure output.
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text), '')
     from _sec_inv_anon_secdef_allow a
     join pg_proc p on p.proname = a.proname
     join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
    where p.prosecdef
      and regexp_replace(p.prosrc, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
          !~* (select gate_re from _sec_inv_gate_re)),
  '',
  'INV-2: every anon-EXECUTE allowlist entry gates authorization inside its own body (in code, not a comment or a string)'
);

-- INV-3. No stale entry. An allowlist that outlives its function is dead weight
-- that makes the real exemption set unreadable, and a renamed function would
-- keep an entry that no longer describes anything.
select is(
  (select count(*)::int
     from _sec_inv_anon_secdef_allow a
    where not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = a.proname and p.prosecdef)),
  0,
  'INV-3: no stale entry in the anon-EXECUTE allowlist'
);

-- INV-4. VACUITY CONTROL for the privilege probe. If has_function_privilege
-- ever stopped discriminating — a renamed role, a changed signature, a probe
-- that silently returns null — INV-1 would pass by selecting nothing. This pins
-- both directions against two functions whose posture 0318 fixed deliberately:
-- one that MUST stay open to anon (an RLS predicate) and one that MUST stay
-- closed (the cross-tenant notification purge).
select ok(
  has_function_privilege('anon', 'public.has_org_role(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.purge_read_notifications(interval)', 'execute'),
  'INV-4 control: the anon EXECUTE probe still discriminates open from closed'
);

-- INV-4b. MUTATION CONTROL for INV-2 (S49). Until S49 nothing proved INV-2
-- could fail. Two probes are planted with allowlist-A rows: one names
-- auth.uid() and has_org_role only in a comment and has_permission only in a
-- string, and must be caught; one calls is_org_member in code after a comment
-- with a quote in it, and must not be. INV-2 judges the body, not the grant,
-- so both are revoked from PUBLIC and anon at once; they are dropped and
-- their rows deleted right after. Like INV-29, this restates INV-2's
-- predicate narrowed to the probe names.
create function public._sec_inv_probe_anon_comment_gate() returns int
  language sql
  security definer
  set search_path = public
  as $probe$
  -- gated upstream: auth.uid() and has_org_role(org, 'manager')
  select length('has_permission is the caller''s job')
$probe$;
create function public._sec_inv_probe_anon_real_gate(p_org uuid) returns boolean
  language sql
  security definer
  set search_path = public
  as $probe$
  -- the caller's org
  select public.is_org_member(p_org)
$probe$;
revoke all on function public._sec_inv_probe_anon_comment_gate() from public, anon;
revoke all on function public._sec_inv_probe_anon_real_gate(uuid) from public, anon;
insert into _sec_inv_anon_secdef_allow (proname, why) values
  ('_sec_inv_probe_anon_comment_gate', 'control probe: gate named only in a comment and a string; deleted below'),
  ('_sec_inv_probe_anon_real_gate',    'control probe: a real gate in code; deleted below');

select is(
  (select coalesce(string_agg(p.proname, ',' order by p.proname), '')
     from _sec_inv_anon_secdef_allow a
     join pg_proc p on p.proname = a.proname
     join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
    where p.prosecdef
      and regexp_replace(p.prosrc, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
          !~* (select gate_re from _sec_inv_gate_re)
      and a.proname like '\_sec\_inv\_probe\_%'),
  '_sec_inv_probe_anon_comment_gate',
  'INV-4b control: the allowlist-A gate check (INV-2) catches a gate named only in a comment or a string, and not a real call'
);

drop function public._sec_inv_probe_anon_comment_gate();
drop function public._sec_inv_probe_anon_real_gate(uuid);
delete from _sec_inv_anon_secdef_allow where why like 'control probe:%';


-- ═══════════════════════════════════════════════════════════════════════════
-- 2. TENANT ISOLATION — RLS IS ENABLED
--
-- RLS is the only thing standing between one tenant's rows and another's for
-- every PostgREST caller, and `authenticated` holds table-level SELECT/INSERT/
-- UPDATE/DELETE on this schema by Supabase's default grants. A table with an
-- organization_id and RLS switched off is therefore not "unprotected pending
-- policies" — it is world-readable and world-writable to any signed-in user of
-- any organization the moment it exists.
-- ═══════════════════════════════════════════════════════════════════════════

-- The two sweeps' detector (T24), one view so INV-7b exercises the very same
-- text: a table in public with RLS switched off. A partitioned table
-- (relkind 'p') is swept with ordinary ones: a query through the parent is
-- filtered by the parent's own row level security, not by its partitions',
-- so a parent with RLS off is open even when every partition has it on.
create temporary view _sec_inv_rls_off as
  select c.relname::text as relname,
         exists (select 1 from pg_attribute a
                  where a.attrelid = c.oid and a.attname = 'organization_id'
                    and a.attnum > 0 and not a.attisdropped) as org_scoped
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity;

-- INV-5. No allowlist, deliberately. There is no defensible reason for a table
-- that carries an organization_id to run without RLS, so this one has no escape
-- hatch: closing a failure means enabling RLS and writing policies. Offenders
-- are named.
select is(
  (select coalesce(string_agg(v.relname, ', ' order by v.relname collate "C"), '')
     from _sec_inv_rls_off v where v.org_scoped),
  '',
  'INV-5: every table in public with an organization_id, ordinary or partitioned, has RLS enabled'
);

-- INV-6. The wider sweep, with an allowlist that is currently empty. A table
-- with no organization_id can still hold data worth protecting (per-user rows
-- keyed on auth.uid(), platform-level configuration), and "it has no org
-- column" is not by itself a reason to be open.
select is(
  (select coalesce(string_agg(v.relname, ', ' order by v.relname collate "C"), '')
     from _sec_inv_rls_off v
    where v.relname not in (select relname from _sec_inv_rls_exempt_tables)),
  '',
  'INV-6: every table in public, ordinary or partitioned, has RLS enabled unless explicitly allowlisted'
);

-- INV-7. VACUITY CONTROL. INV-5 passes trivially if the organization_id
-- detector stops matching anything (a renamed catalog column, a typo). Assert
-- the population it sweeps is substantial rather than empty.
select cmp_ok(
  (select count(*)::int
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     join pg_attribute a on a.attrelid = c.oid
      and a.attname = 'organization_id' and a.attnum > 0 and not a.attisdropped
    where n.nspname = 'public' and c.relkind in ('r', 'p')),
  '>',
  50,
  'INV-7 control: the org-scoped table sweep still finds the tenant tables'
);

-- INV-7b. MUTATION CONTROL for INV-5 and INV-6 on a partitioned table (T24).
-- A planted partitioned table with an organization_id and no RLS must be
-- named by the view both sweeps read. Dropped straight after (the enclosing
-- rollback is the second belt).
create table public._sec_inv_probe_parted (id uuid not null, organization_id uuid not null)
  partition by list (organization_id);
select is(
  (select coalesce(string_agg(v.relname || ' (org-scoped: ' || v.org_scoped::text || ')', ' | ' order by v.relname collate "C"), '')
     from _sec_inv_rls_off v where v.relname like '\_sec\_inv\_probe\_%'),
  '_sec_inv_probe_parted (org-scoped: true)',
  'INV-7b control: the RLS sweeps name a partitioned table that has an organization_id and RLS switched off'
);
drop table public._sec_inv_probe_parted;


-- ═══════════════════════════════════════════════════════════════════════════
-- 3. VIEWS AND MATERIALIZED VIEWS MUST NOT BYPASS RLS
--
-- A view executes with the privileges of its OWNER unless it is created `with
-- (security_invoker = true)`. Every view here is owned by the migration role,
-- which owns the underlying tables, so a view without the option reads the base
-- tables with RLS bypassed — a full cross-tenant read of whatever it selects,
-- reachable by anyone holding SELECT on the view. This is a quiet failure mode:
-- the view works, returns rows, and looks correct to the developer who created
-- it inside their own organization.
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-8. Every view carries the option, explicitly set to true. A view whose
-- reloptions are null fails, which is the point: the DEFAULT is the unsafe one.
select is(
  (select count(*)::int
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'v'
      and coalesce(
            (select option_value from pg_options_to_table(c.reloptions)
              where option_name = 'security_invoker'),
            'unset') <> 'true'
      and c.relname not in (select relname from _sec_inv_view_exempt)),
  0,
  'INV-8: every view in public is security_invoker = true (does not read through RLS as its owner)'
);

-- INV-9. No materialized views in `public`. A matview CANNOT have RLS at all —
-- Postgres does not support it — so a matview over tenant tables is an
-- unfilterable cross-tenant copy of that data, and its refresh runs as its
-- owner. If a reporting matview is ever genuinely needed, it belongs in a
-- non-exposed schema that PostgREST does not publish, and this assertion should
-- be the thing that forces that conversation.
select is(
  (select count(*)::int
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'm'),
  0,
  'INV-9: no materialized view exists in public (a matview cannot carry RLS)'
);

-- INV-10. VACUITY CONTROL for INV-8: there are views to check, and the
-- reloptions probe can actually read the option off one of them.
select cmp_ok(
  (select count(*)::int
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'v'
      and (select option_value from pg_options_to_table(c.reloptions)
            where option_name = 'security_invoker') = 'true'),
  '>',
  0,
  'INV-10 control: the security_invoker probe still reads the option off a real view'
);


-- ═══════════════════════════════════════════════════════════════════════════
-- 4. POLICY-PREDICATE HYGIENE — THE TWO PATTERNS THAT SHIPPED REAL HOLES
--
-- Pattern #25: an UNQUALIFIED column inside a policy's EXISTS subquery binds to
-- the INNER relation, turning the intended cross-check into
-- `organization_id = organization_id` — a tautology that is always true. This
-- shipped once as a real cross-tenant WRITE hole. It is invisible in review
-- because the source text reads like a comparison; only the PARSED predicate,
-- which is what pg_policies renders, shows the self-comparison. That makes it
-- detectable here and essentially undetectable by grepping migrations.
--
-- Pattern #24 is NOT directly checkable at this level and is not faked here:
-- `alter policy ... with check` REPLACES the whole clause rather than amending
-- it, so its failure mode is a predicate that lost a conjunct — still a valid
-- expression, still gated, just less gated. Detecting that requires knowing
-- which conjuncts were meant to be there, which is per-policy knowledge and
-- lives in the migration tests (0322 pins item_stock_levels_select's predicate
-- text verbatim for exactly this reason). The enforceable rule is procedural:
-- always `drop policy` + `create policy` restating every conjunct. What this
-- section CAN do generically is catch the two shapes a lost conjunct most often
-- degrades into — a literal true, and a self-comparison.
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-11. No policy on an org-scoped table may have a literal-true predicate.
-- `using (true)` on a tenant table is an unrestricted cross-tenant read; a
-- literal-true WITH CHECK is an unrestricted cross-tenant write. Restricted to
-- org-scoped tables on purpose: a literal true is legitimate on a global
-- reference table (role_default_permissions_select is the live example), and an
-- assertion that failed on that would be reflexively neutered.
-- One view (T24), so INV-11b exercises the very same text. Partitioned
-- tables are judged with ordinary ones, for the reason given at INV-5.
create temporary view _sec_inv_literal_true_policies as
  select pol.tablename::text as relname, pol.tablename || '.' || pol.policyname as x
    from pg_policies pol
    join pg_class c on c.relname = pol.tablename
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = pol.schemaname
   where pol.schemaname = 'public'
     and c.relkind in ('r', 'p')
     and exists (select 1 from pg_attribute a
                  where a.attrelid = c.oid and a.attname = 'organization_id'
                    and a.attnum > 0 and not a.attisdropped)
     and (pol.qual = 'true' or pol.with_check = 'true');

select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '') from _sec_inv_literal_true_policies v),
  '',
  'INV-11: no policy on an org-scoped table, ordinary or partitioned, has a literal-true predicate'
);

-- INV-11b. MUTATION CONTROL for INV-11 on a partitioned table (T24): a
-- planted org-scoped partitioned table with RLS on and a using (true) policy
-- must be named. Dropped straight after.
create table public._sec_inv_probe_parted (id uuid not null, organization_id uuid not null)
  partition by list (organization_id);
alter table public._sec_inv_probe_parted enable row level security;
create policy _sec_inv_probe_open on public._sec_inv_probe_parted for select using (true);
select is(
  (select coalesce(string_agg(v.x, ' | ' order by v.x collate "C"), '')
     from _sec_inv_literal_true_policies v where v.relname like '\_sec\_inv\_probe\_%'),
  '_sec_inv_probe_parted._sec_inv_probe_open',
  'INV-11b control: the literal-true sweep names a using (true) policy on an org-scoped partitioned table'
);
drop table public._sec_inv_probe_parted;

-- INV-12. Pattern #25 sweep, in BOTH rendered forms. Which form the tautology
-- takes depends on where the unqualified column sat:
--   * inside an EXISTS subquery it binds to the inner relation and renders
--     QUALIFIED — `r.organization_id = r.organization_id`;
--   * written directly against the policy's own table it renders UNQUALIFIED —
--     `organization_id = organization_id`.
-- Only the first leg was written at first, and the second was added after a
-- mutation check showed a hand-made unqualified tautology sailing through. Both
-- legs are needed; neither is sufficient.
select is(
  (select count(*)::int
     from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '')       ~ '([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*) = \1\.\2'
        or coalesce(with_check, '') ~ '([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*) = \1\.\2'
        or coalesce(qual, '')       ~ '\m([a-z_][a-z0-9_]*) = \1\M'
        or coalesce(with_check, '') ~ '\m([a-z_][a-z0-9_]*) = \1\M')),
  0,
  'INV-12: no policy predicate in public contains a self-comparison tautology (pattern #25)'
);

-- INV-13. VACUITY CONTROL — both legs match the bug they exist for. Without
-- this, a back-reference that silently stopped working (a regex-flavour change,
-- an escaping slip) would make INV-12 pass on a schema full of tautologies. The
-- qualified leg is checked against the real rendered shape of the EXISTS form,
-- not a bare fragment.
select ok(
  '(EXISTS ( SELECT 1 FROM maintenance_requests r WHERE (r.organization_id = r.organization_id)))'
    ~ '([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*) = \1\.\2'
  and '(organization_id = organization_id)'
    ~ '\m([a-z_][a-z0-9_]*) = \1\M',
  'INV-13 control: both pattern-#25 legs match a synthetic self-comparison'
);

-- INV-14. VACUITY CONTROL — neither leg matches a correct predicate. The
-- complement matters as much: a regex that matched everything would make INV-12
-- fail permanently and get neutered. The first string is the exact CORRECT form
-- of the comparison pattern #25 corrupts; the others are the two most common
-- shapes in this schema's real policies.
select ok(
  'r.organization_id = maintenance_request_attachments.organization_id'
    !~ '([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*) = \1\.\2'
  and '(a.organization_id = b.organization_id)'
    !~ '\m([a-z_][a-z0-9_]*) = \1\M'
  and '(user_id = ( SELECT auth.uid() AS uid))'
    !~ '\m([a-z_][a-z0-9_]*) = \1\M',
  'INV-14 control: neither pattern-#25 leg matches a legitimate comparison'
);


-- ═══════════════════════════════════════════════════════════════════════════
-- 5. STORAGE PATH SHAPE — THE DATABASE FLOOR (HI-8)
--
-- The application fix for HI-8 replaced prefix checks with strict positive
-- shapes, because `path.startsWith(orgId + '/')` passes
-- `${org}/../../other-bucket/victim/x.jpg`: @supabase/storage-js interpolates
-- the path into a fetch() URL and the WHATWG parser resolves `..` before the
-- request leaves Node, escaping the org folder AND the bucket and returning a
-- service-role-signed URL that RLS never evaluated.
--
-- That fix lives in the service layer, and the service layer is not the only
-- writer: `authenticated` holds INSERT on these tables through PostgREST, and
-- at least one live client (the mobile PO-attachments screen) inserts directly.
-- 0323 is the structural floor for every writer. This invariant is what makes
-- the floor apply to the NEXT table that stores a storage path.
--
-- The check detects a constraint mentioning the column together with both the
-- `'..'` and `'%'` literals — the two clauses that refuse the traversal
-- alphabet and every percent-encoded form of it. It deliberately does not
-- fingerprint the whole predicate: pinning exact text would fail on a stricter
-- rewrite, which is the wrong thing to punish.
--
-- `strpos`, not `like`: the fingerprint being searched for CONTAINS a percent
-- sign, and in a LIKE pattern that would be a wildcard. Writing this as
-- `like '%''%''%'` silently degrades to "contains any two quotes", which every
-- constraint with a string literal satisfies — a detector that can no longer
-- fail. strpos has no metacharacters.
-- ═══════════════════════════════════════════════════════════════════════════

-- The binding (T23). A column is guarded when a CHECK constraint on its table
-- COVERS it (its attnum is in the constraint's conkey) and refuses both '..'
-- and '%'. Coverage, not the name: a column called path is not guarded by a
-- sibling photo_storage_path's CHECK because its name sits inside the
-- sibling's. INV-16 asks for the same whole floor as INV-15, so the two
-- agree about every column: a gap column with a '..'-only CHECK is still a
-- gap. INV-15 to INV-18c all read this one function. Residual: a
-- multi-column CHECK that covers a column but tests only its sibling still
-- passes; none exists (every floor CHECK covers exactly its own column).
create function pg_temp.sec_inv_path_guarded(p_rel oid, p_att int2) returns boolean
  language sql stable as $f$
  select exists (
    select 1 from pg_constraint k
     where k.conrelid = p_rel and k.contype = 'c'
       and p_att = any(k.conkey)
       and strpos(pg_get_constraintdef(k.oid), '''..''') > 0
       and strpos(pg_get_constraintdef(k.oid), '''%''') > 0)
$f$;

-- The two sweeps' detector (T23), one view so INV-18b and INV-18c exercise
-- the very same text: an unguarded path column that is not a recorded gap
-- (INV-15), and a gap row whose column is gone or guarded now (INV-16).
create temporary view _sec_inv_path_violations as
  select 'unguarded: ' || c.relname || '.' || a.attname as x, 'unguarded'::text as kind,
         c.relname::text as relname, a.attname::text as attname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
   where n.nspname = 'public' and c.relkind in ('r', 'p')
     and a.attname like '%path%'
     and not pg_temp.sec_inv_path_guarded(c.oid, a.attnum)
     and not exists (select 1 from _sec_inv_path_check_gap g
                      where g.relname = c.relname and g.attname = a.attname)
  union all
  select 'stale gap entry: ' || g.relname || '.' || g.attname, 'stale', g.relname, g.attname
    from _sec_inv_path_check_gap g
   where not exists (
     select 1 from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where n.nspname = 'public' and c.relname = g.relname and a.attname = g.attname
        and not pg_temp.sec_inv_path_guarded(c.oid, a.attnum));

-- INV-15. Every path-bearing column in public carries the traversal floor of
-- its own, unless it is on the recorded known-gap list. Offenders are named.
select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '') from _sec_inv_path_violations v where v.kind = 'unguarded'),
  '',
  'INV-15: every path-bearing column in public has a traversal-refusing CHECK of its own, or a recorded gap'
);

-- INV-16. No stale gap entry. When a gap is closed, its row here must go in
-- the same change — otherwise the list stops describing the real exposure and
-- the next reader trusts it. (This is how the original five 0323 gaps left:
-- 0326 constrained them and deleted their rows in one diff.)
select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '') from _sec_inv_path_violations v where v.kind = 'stale'),
  '',
  'INV-16: no stale entry in the storage-path known-gap list (column gone, or now guarded by a CHECK of its own)'
);

-- INV-17. VACUITY CONTROL — the constraint detector fires on a column 0323
-- constrained. If it silently stopped matching, INV-15 would pass by finding
-- nothing to complain about.
select ok(
  (select pg_temp.sec_inv_path_guarded(a.attrelid, a.attnum) from pg_attribute a
    where a.attrelid = 'public.item_images'::regclass and a.attname = 'storage_path'),
  'INV-17 control: the traversal-CHECK detector finds the constraint 0323 put on item_images.storage_path'
);

-- INV-18. VACUITY CONTROL — and does NOT fire on a column that has no such
-- constraint. inventory_items.name is chosen because it is not a path and will
-- never legitimately acquire a traversal CHECK, so this control cannot become a
-- false failure the way pointing it at a known gap would.
select ok(
  (select not pg_temp.sec_inv_path_guarded(a.attrelid, a.attnum) from pg_attribute a
    where a.attrelid = 'public.inventory_items'::regclass and a.attname = 'name'),
  'INV-18 control: the traversal-CHECK detector does not fire on an unconstrained column'
);

-- INV-18b. MUTATION CONTROL for INV-15's binding (T23). A probe table carries
-- the full floor on photo_storage_path, a '..'-only CHECK on thumb_path, and a
-- column called path with no CHECK at all. path and thumb_path are unguarded
-- and must both be named: path's name sits inside photo_storage_path, and a
-- binding by name would count the sibling's CHECK for it.
create table public._sec_inv_probe_path_cols (
  id int primary key,
  photo_storage_path text check (position('..' in photo_storage_path) = 0 and position('%' in photo_storage_path) = 0),
  thumb_path text check (position('..' in thumb_path) = 0),
  path text);
alter table public._sec_inv_probe_path_cols enable row level security;
select is(
  (select coalesce(string_agg(v.x, ' | ' order by v.x collate "C"), '')
     from _sec_inv_path_violations v where v.relname = '_sec_inv_probe_path_cols'),
  'unguarded: _sec_inv_probe_path_cols.path | unguarded: _sec_inv_probe_path_cols.thumb_path',
  'INV-18b control: a path column whose only traversal CHECK covers a sibling, and one whose CHECK lacks the percent clause, are both unguarded'
);

-- INV-18c. MUTATION CONTROL for INV-16's binding (T23): with all three probe
-- columns on the gap list, only photo_storage_path's row is stale. path's
-- row (no CHECK of its own) and thumb_path's ('..' only) are real gaps and
-- must not be called closed.
insert into _sec_inv_path_check_gap (relname, attname, why) values
  ('_sec_inv_probe_path_cols', 'photo_storage_path', 'control probe: guarded by its own CHECK, so stale; deleted below'),
  ('_sec_inv_probe_path_cols', 'thumb_path',         'control probe: a ''..''-only CHECK is a real gap; deleted below'),
  ('_sec_inv_probe_path_cols', 'path',               'control probe: no CHECK of its own is a real gap; deleted below');
select is(
  (select coalesce(string_agg(v.x, ' | ' order by v.x collate "C"), '')
     from _sec_inv_path_violations v where v.relname = '_sec_inv_probe_path_cols'),
  'stale gap entry: _sec_inv_probe_path_cols.photo_storage_path',
  'INV-18c control: the gap audit calls a row stale only when the column''s own CHECK carries the whole floor'
);
delete from _sec_inv_path_check_gap where why like 'control probe:%';
drop table public._sec_inv_probe_path_cols;


-- ═══════════════════════════════════════════════════════════════════════════
-- 6. STORAGE BUCKET EXPOSURE
--
-- `storage.buckets.public = true` serves every object in the bucket from an
-- unauthenticated URL with NO policy evaluation. The object key is the only
-- secret, and object keys in this product are derived from ids that appear in
-- URLs and storage paths. So the public flag, not the bucket's policies, is the
-- decision that matters.
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-19. No bucket becomes public without being added to the allowlist above.
select is(
  (select count(*)::int from storage.buckets b
    where b.public
      and b.id not in (select id from _sec_inv_public_bucket_allow)),
  0,
  'INV-19: no storage bucket is public unless explicitly allowlisted'
);

-- INV-20. Every bucket caps object size. An uncapped bucket is a
-- storage-exhaustion and cost-amplification primitive for any principal that
-- can write to it, and the cap is the only limit that applies to a direct
-- upload that never passes through our server.
select is(
  (select count(*)::int from storage.buckets where file_size_limit is null),
  0,
  'INV-20: every storage bucket sets a file_size_limit'
);

-- INV-21. VACUITY CONTROL. If storage.buckets were empty or unreadable from
-- this session, INV-19 and INV-20 would both pass having examined nothing.
select cmp_ok(
  (select count(*)::int from storage.buckets),
  '>',
  0,
  'INV-21 control: storage.buckets is visible and non-empty from the test session'
);

-- INV-42. No storage policy reaches a bucket it does not name (0483). A
-- private bucket with no policy of its own (held-uploads: the server alone
-- reads and writes it) is out of reach of anon and authenticated only while
-- every permissive storage.objects policy is limited to one named bucket:
-- its USING and its WITH CHECK each "(bucket_id = '<one bucket>'::text)"
-- alone or as the first term of an AND, the form 0483's preflight requires.
-- Also: no storage.objects policy names held-uploads, storage.buckets has no
-- policy, and row security is on for both. A policy over every bucket at
-- once is refused here, whatever its other terms. Offenders are named.
create temporary table _sec_inv_storage_scoped (re text not null);
insert into _sec_inv_storage_scoped (re) values
  ('^\(bucket_id = ''[a-z0-9_-]+''::text\)$|^\(\(bucket_id = ''[a-z0-9_-]+''::text\) AND ');

select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '')
     from (
       select 'storage.buckets policy ' || p.policyname as x
         from pg_policies p
        where p.schemaname = 'storage' and p.tablename = 'buckets'
       union all
       select 'storage.objects policy ' || p.policyname || ' names held-uploads'
         from pg_policies p
        where p.schemaname = 'storage' and p.tablename = 'objects'
          and strpos(coalesce(p.qual, '') || coalesce(p.with_check, ''), 'held-uploads') > 0
       union all
       select 'storage.objects policy ' || p.policyname || ' is not limited to one named bucket'
         from pg_policies p, _sec_inv_storage_scoped r
        where p.schemaname = 'storage' and p.tablename = 'objects'
          and p.permissive = 'PERMISSIVE'
          and (coalesce(p.qual, p.with_check) is null
               or (p.cmd = 'INSERT' and p.with_check is null)
               or (p.qual is not null and p.qual !~ r.re)
               or (p.with_check is not null and p.with_check !~ r.re))
       union all
       select 'row security is off on ' || c.oid::regclass::text
         from pg_class c
        where c.oid in ('storage.buckets'::regclass, 'storage.objects'::regclass)
          and not c.relrowsecurity
     ) v),
  '',
  'INV-42: every permissive storage.objects policy is limited to one named bucket, none names held-uploads, storage.buckets has no policy, and row security is on for both'
);

-- INV-42b. VACUITY + MUTATION CONTROL for INV-42: there are storage.objects
-- policies to judge, the scoped form is read as scoped (alone, and as the
-- first term of an AND), and four unscoped forms are refused: a bucket list,
-- a top-level OR, a folder test alone, and a literal true.
select ok(
  (select count(*) from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects') > 0
  and (select bool_and(t.form ~ r.re) from _sec_inv_storage_scoped r,
         (values ('(bucket_id = ''item-images''::text)'),
                 ('((bucket_id = ''item-images''::text) AND is_org_member(x))')) t(form))
  and (select bool_and(t.form !~ r.re) from _sec_inv_storage_scoped r,
         (values ('(bucket_id = ANY (ARRAY[''a''::text, ''b''::text]))'),
                 ('((bucket_id = ''a''::text) OR (bucket_id = ''b''::text))'),
                 ('((storage.foldername(name))[1] = (auth.uid())::text)'),
                 ('true')) t(form)),
  'INV-42b control: storage.objects has policies to judge, and the scoped form tells a one-bucket policy from four that are not'
);


-- ═══════════════════════════════════════════════════════════════════════════
-- 7. WRITE POLICIES REACHABLE BY anon / PUBLIC MUST BE GATED OR DENY
--
-- A policy created without `TO <role>` applies `TO PUBLIC`, which includes
-- `anon`. That is normal and mostly harmless here because the predicates gate
-- on identity — but it means the ROLE list is not the control, the PREDICATE is.
-- A public-role write policy whose predicate references no identity and no
-- authorization helper is an unauthenticated write, and it would look
-- unremarkable in a migration diff.
--
-- Two shapes are acceptable: the predicate consults identity/authorization, or
-- it is a literal `false` (the deny-all idiom used to make a table
-- append-only-by-trigger, as on mfa_recovery_codes).
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-22. The sweep.
select is(
  (select count(*)::int
     from pg_policies
    where schemaname = 'public'
      and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
      and (roles @> array['anon']::name[] or roles @> array['public']::name[])
      -- not gated
      and (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
          !~* '(auth\.uid|auth\.jwt|is_org_member|has_org_role|has_permission|current_customer|customer_user|public_link_eligible)'
      -- and not an explicit deny
      and not (coalesce(qual, 'false') = 'false' and coalesce(with_check, 'false') = 'false')),
  0,
  'INV-22: every anon/PUBLIC-reachable write policy consults identity or is an explicit deny'
);

-- INV-23. VACUITY CONTROL. The role test above is the fragile part — a change
-- in how pg_policies renders `roles` would empty the population and INV-22
-- would pass vacuously.
select cmp_ok(
  (select count(*)::int
     from pg_policies
    where schemaname = 'public'
      and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
      and (roles @> array['anon']::name[] or roles @> array['public']::name[])),
  '>',
  0,
  'INV-23 control: the anon/PUBLIC write-policy sweep still finds policies to judge'
);

-- INV-24. Every bucket pins allowed_mime_types. po-imports was the last
-- unpinned bucket (closed by 0325); an unpinned bucket accepts any
-- content-type on a presigned upload, which is exactly the surface the
-- magic-byte sniffer exists to close from the other side. This sweep makes
-- the property durable against future bucket additions. INV-21 above is the
-- vacuity control for this population too.
select is(
  (select count(*)::int from storage.buckets where allowed_mime_types is null),
  0,
  'INV-24: every storage bucket pins allowed_mime_types'
);


-- ═══════════════════════════════════════════════════════════════════════════
-- NOT ASSERTED HERE — ON PURPOSE
--
-- The ACCEPTED RISKS are pinned in
-- supabase/tests/0322_quantity_guards_avatar_scope_override_clears.test.sql,
-- next to the evidence that justifies them, and are NOT duplicated here:
--   * (RESOLVED by 0327) item_stock_levels.quantity was unconstrained while
--     adjust_stock committed negatives and transfer_stock wrote one before its
--     guard. 0327 fixed both RPCs and added the validated
--     item_stock_levels_quantity_nonneg constraint in the same change; the
--     0322/0324 pins are now INVERTED to assert exactly that constraint.
--   * (RESOLVED by 0331) item_stock_levels_select had to stay org-only while
--     apply_level_delta's draw-down selection ran under the caller's RLS.
--     0331 made apply_level_delta SECURITY DEFINER (with its own org/staff
--     gate) and warehouse-narrowed the policy in the same change; the 0322
--     pin (~line 630) is now INVERTED to assert the warehouse-scoped qual
--     verbatim, and 0331's own test carries the behavioral parity proof.
-- Duplicating those assertions would double the friction of the eventual fix
-- and invite the two copies to drift. The cost of not duplicating is real and
-- should be named: deleting that file removes the pin, and nothing in this
-- file would notice. See docs/security/SECURITY-INVARIANTS.md, "Accepted risks".
--
-- Also not asserted, because no honest generic form exists at this level:
-- pattern #23 (PostgREST `.in()`/`not.in` dropping NULL rows) and pattern #2
-- (`.update().eq()` without `.select().maybeSingle()` failing OPEN) are
-- client-library behaviours in TypeScript, invisible to the database catalog.
-- They are covered by targeted unit tests and by review; see the invariants
-- document.
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-25. The `authenticated` sweep (0346). Every SECURITY DEFINER function in
-- `public` that `authenticated` can execute and that is RPC-invocable must
-- either gate authorization inside its own body or be a defended read-only
-- predicate in allowlist E. This is the check that would have failed on the
-- 0342 head: apply_cycle_count_location_delta wrote stock for any signed-in
-- caller with none of these tokens in its body. Since S49 the token must be in
-- the CODE (_sec_inv_strip_re, then _sec_inv_gate_re). Offenders are named in
-- the failure output.
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text), '')
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.prorettype <> 'trigger'::regtype
      and has_function_privilege('authenticated', p.oid, 'execute')
      and regexp_replace(p.prosrc, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
          !~* (select gate_re from _sec_inv_gate_re)
      and p.proname not in (select proname from _sec_inv_auth_secdef_nogate_allow)),
  '',
  'INV-25: every authenticated-EXECUTE SECURITY DEFINER function in public gates in its body (in code, not a comment or a string) or is an allowlisted read-only predicate'
);

-- The allowlist audit (T23), read by INV-26 (allowlists E and K), INV-30,
-- INV-30c, INV-31 and INV-32 (allowlist F). An entry loses its exemption when
-- it is stale (no SECURITY DEFINER function of that name in its schema), when
-- its own body writes (the writer forms above, read from the raw text so a
-- write in a format() string counts, and from the text with comments
-- removed) or runs EXECUTE, when its own body has a side effect that is not
-- a table write (the side-effect forms above, T24), when its own body runs a
-- statement that changes structure or privileges (the forms of
-- _sec_inv_structure_re above), when a first-party function it reaches
-- through calls does any of these, or when it reaches a function with no
-- first-party body that is not on allowlist K.
--   * A call is a name followed by "(" in the code skeleton (the body with
--     comments and quoted text removed). A qualified name resolves to that
--     schema; a bare name to every schema on the CALLER's own pinned
--     search_path (public when it pins none), pg_catalog left out, every
--     overload counted, so a bare name can name more functions than the one
--     that runs.
--   * The walk follows first-party callees (non-extension functions in public
--     and ledger) until no new one appears: no depth limit.
--   * Anything else reached (another schema, an extension member anywhere, or
--     a qualified call into another schema that names no function yet) must
--     be on allowlist K.
--   * The writer census is the non-extension functions whose body has a
--     writer form, raw or with comments removed, or whose code skeleton runs
--     EXECUTE.
--   * The side-effect census (T24) is the non-extension functions whose
--     code skeleton has a side-effect form.
--   * The structure census is the non-extension functions whose code
--     skeleton starts a statement with one of the structure-or-privilege
--     forms.
-- This reads text. INV-27b refuses a first-party body that holds a form the
-- pass does not follow (listed at _sec_inv_unread_re above), so the skeleton
-- of a body it lets through is split into code, comments and literals the
-- way Postgres splits it. Not seen, as for every text census in this file:
-- calls made through dynamic SQL (EXECUTE in an entry is refused by 0359
-- test 73, and in a callee by the census), operators, casts, triggers and
-- views; of pg_catalog's functions only the side-effect forms are judged.
create temporary view _sec_inv_fn_scope as
  select p.oid, n.nspname::text as nspname, p.proname::text as proname,
         n.nspname || '.' || p.proname as fn, p.prosecdef,
         exists (select 1 from pg_depend d
                  where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e') as ext,
         p.prosrc as raw, p.proconfig as config,
         (select l.lanname::text from pg_language l where l.oid = p.prolang) as lang,
         regexp_replace(p.prosrc, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g') as s,
         regexp_replace(p.prosrc, (select re from _sec_inv_comment_re), (select rep from _sec_inv_comment_re), 'g') as c,
         n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as sig,
         case when exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')
              then coalesce((select array_agg(x)
                               from unnest(p.proconfig) c,
                                    unnest(string_to_array(regexp_replace(substr(c, 13), '[\s"]', '', 'g'), ',')) x
                              where c like 'search_path=%' and x not in ('', '$user', 'pg_temp', 'pg_catalog')), '{}')
              else array['public'] end as path
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and n.nspname !~ '^pg_(toast_)?temp_';

create temporary view _sec_inv_writer_census as
  select f.oid, f.fn from _sec_inv_fn_scope f
   where not f.ext
     and (f.raw ~* (select re from _sec_inv_writer_re)
       or f.c ~* (select re from _sec_inv_writer_re)
       or f.s ~* '\mexecute\M');

create temporary view _sec_inv_side_effect_census as
  select f.oid, f.fn from _sec_inv_fn_scope f
   where not f.ext
     and f.s ~* (select re from _sec_inv_side_effect_re);

create temporary view _sec_inv_structure_census as
  select f.oid, f.fn from _sec_inv_fn_scope f
   where not f.ext
     and f.s ~* (select re from _sec_inv_structure_re);

-- The call walk below reads a called name as a plain lower-case one: it takes
-- [a-z_][a-z0-9_$]* (bare or double-quoted), lower-cases it and looks that up
-- in pg_proc. A first-party function created under any other name (capital
-- letters, or a character outside that set, kept by double quotes) would not
-- be followed. INV-30h holds every first-party function to a name the walk
-- can read, so the walk reaches every function there is to reach.
create temporary view _sec_inv_unwalkable_name as
  select f.oid, f.sig from _sec_inv_fn_scope f
   where f.nspname in ('public', 'ledger') and not f.ext
     and f.proname !~ '^[a-z_][a-z0-9_$]*$';

create temporary view _sec_inv_call_edges as
  with calls as (
    select f.oid as caller, lower(coalesce(m[1], '')) as qual, lower(m[2]) as nm, f.path
      from _sec_inv_fn_scope f
      cross join lateral regexp_matches(f.s, $re$(?:"?([a-z_][a-z0-9_$]*)"?\s*\.\s*)?"?\m([a-z_][a-z0-9_$]*)"?\s*\($re$, 'gi') m
     where f.nspname in ('public', 'ledger') and not f.ext)
  select c.caller, t.oid as callee, t.fn, (t.nspname in ('public', 'ledger') and not t.ext) as first_party
    from calls c
    join _sec_inv_fn_scope t on t.proname = c.nm
     and ((c.qual <> '' and t.nspname = c.qual) or (c.qual = '' and t.nspname = any(c.path)))
  union
  select c.caller, null, c.qual || '.' || c.nm, false
    from calls c
   where c.qual not in ('', 'public', 'ledger', 'pg_catalog')
     and not exists (select 1 from _sec_inv_fn_scope t where t.nspname = c.qual and t.proname = c.nm);

create temporary view _sec_inv_allowlist_audit as
  with recursive
  listed as (
    select 'E'::text as list, a.proname::text as entry, 'public'::text as nsp from _sec_inv_auth_secdef_nogate_allow a
    union all
    select 'F', a.proname::text, 'ledger' from _sec_inv_ledger_secdef_nogate_allow a),
  reach(list, entry, root, oid) as (
    select l.list, l.entry, f.oid, f.oid
      from listed l join _sec_inv_fn_scope f
        on f.nspname = l.nsp and f.proname = l.entry and f.prosecdef and not f.ext
    union
    select w.list, w.entry, w.root, e.callee
      from reach w join _sec_inv_call_edges e on e.caller = w.oid
     where e.first_party),
  outside as (
    select distinct w.list, w.entry, e.fn
      from reach w join _sec_inv_call_edges e on e.caller = w.oid
     where not e.first_party)
  select distinct v.list, v.entry, v.x from (
    select l.list, l.entry, 'stale allowlist-' || l.list || ' entry: ' || l.entry as x
      from listed l
     where not exists (select 1 from _sec_inv_fn_scope f
                        where f.nspname = l.nsp and f.proname = l.entry and f.prosecdef and not f.ext)
    union all
    select w.list, w.entry, 'allowlist-' || w.list || ' entry writes or runs EXECUTE: ' || f.fn
      from reach w join _sec_inv_fn_scope f on f.oid = w.oid
     where w.oid = w.root and w.oid in (select c.oid from _sec_inv_writer_census c)
    union all
    select w.list, w.entry, 'allowlist-' || w.list || ' entry ' || w.entry || ' reaches a writer: ' || f.fn
      from reach w join _sec_inv_fn_scope f on f.oid = w.oid
     where w.oid <> w.root and w.oid in (select c.oid from _sec_inv_writer_census c)
    union all
    select w.list, w.entry, 'allowlist-' || w.list || ' entry has a side effect (a setting, a sequence, a notification or an advisory lock): ' || f.fn
      from reach w join _sec_inv_fn_scope f on f.oid = w.oid
     where w.oid = w.root and w.oid in (select c.oid from _sec_inv_side_effect_census c)
    union all
    select w.list, w.entry, 'allowlist-' || w.list || ' entry ' || w.entry || ' reaches a function with a side effect (a setting, a sequence, a notification or an advisory lock): ' || f.fn
      from reach w join _sec_inv_fn_scope f on f.oid = w.oid
     where w.oid <> w.root and w.oid in (select c.oid from _sec_inv_side_effect_census c)
    union all
    select w.list, w.entry, 'allowlist-' || w.list || ' entry changes structure or privileges (ALTER, GRANT, REVOKE, CREATE, DROP, COMMENT or another utility statement): ' || f.fn
      from reach w join _sec_inv_fn_scope f on f.oid = w.oid
     where w.oid = w.root and w.oid in (select c.oid from _sec_inv_structure_census c)
    union all
    select w.list, w.entry, 'allowlist-' || w.list || ' entry ' || w.entry || ' reaches a function that changes structure or privileges (ALTER, GRANT, REVOKE, CREATE, DROP, COMMENT or another utility statement): ' || f.fn
      from reach w join _sec_inv_fn_scope f on f.oid = w.oid
     where w.oid <> w.root and w.oid in (select c.oid from _sec_inv_structure_census c)
    union all
    select o.list, o.entry, 'allowlist-' || o.list || ' entry ' || o.entry || ' reaches a function with no first-party body, not on allowlist K: ' || o.fn
      from outside o
     where o.fn not in (select k.fn from _sec_inv_external_callee_allow k)
    union all
    select 'K', k.fn, 'stale allowlist-K entry: ' || k.fn
      from _sec_inv_external_callee_allow k
     where not exists (select 1 from _sec_inv_fn_scope f where f.fn = k.fn)
        or k.fn not in (select o.fn from outside o)) v;

-- INV-26. No stale entry in allowlist E, and no entry that WRITES or has a
-- side effect (T24), in its own body or through what it calls (T23); and no
-- stale entry in allowlist K. A predicate that grows a write must lose its
-- exemption the same day. Offenders are named.
select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '')
     from _sec_inv_allowlist_audit v where v.list in ('E', 'K')),
  '',
  'INV-26: allowlist E has no stale entry and no entry that writes, runs EXECUTE or has a side effect, reaches a function that does, or reaches a function with no first-party body that allowlist K does not list; allowlist K has no stale entry'
);


-- ═══════════════════════════════════════════════════════════════════════════
-- 9. EVERY FIRST-PARTY FUNCTION PINS search_path
--
-- An unpinned function resolves unqualified names through the CALLER's
-- search_path. For a SECURITY DEFINER function that is a privilege-escalation
-- primitive; for an invoker one it is still a correctness hazard the moment a
-- body stops schema-qualifying something.
--
-- 0329 pinned "every remaining unpinned first-party function" and proved it by
-- NAMING 22 of them. A name list cannot see the function it forgot:
-- next_po_number (0005) was never on it and stayed unpinned until 0350, and
-- the next `create function` that omits the pin would have been equally
-- invisible. This sweep replaces the enumeration with the property.
--
-- Extension members are excluded on purpose and this is the one exclusion that
-- must never be relaxed: citext lives in `public` because 0001 created it
-- there, and ALTERing an extension's member functions diverges them from the
-- extension's shipped state and breaks dump/restore and extension upgrades
-- (0329's header states this; its test #42 pins it from the other side).
-- ═══════════════════════════════════════════════════════════════════════════

-- The sweep's detector (T23): first-party functions in public, ledger and gate
-- (ledger, 0359, is ours: authenticated holds USAGE and EXECUTE there; so is
-- gate, 0571: anon, authenticated and service_role hold USAGE there), less
-- extension members, with no search_path in proconfig, less allowlist J and
-- the allowlist-N entries within their terms; and allowlist J's and N's own
-- audits.
create temporary view _sec_inv_search_path_violations as
  with fp as (
    select p.oid, p.oid::regprocedure::text as sig, p.prosecdef,
           exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%') as pinned
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'ledger', 'gate')
       and not exists (select 1 from pg_depend d
                        where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')),
  j as (select a.sig, to_regprocedure(a.sig) as oid from _sec_inv_search_path_allow a)
  select 'unpinned: ' || fp.sig as x, fp.sig
    from fp
   where not fp.pinned
     and fp.oid not in (select j.oid from j where j.oid is not null)
     and fp.oid not in (select i.oid from _sec_inv_inline_predicate_audit i where i.in_terms)
  union all
  select 'allowlist-N entry missing, outside its terms or with a changed body (see section N): ' || i.sig, i.sig
    from _sec_inv_inline_predicate_audit i
   where not i.in_terms
  union all
  select 'stale allowlist-J entry (no such first-party function, or pinned now): ' || j.sig, j.sig
    from j
   where not exists (select 1 from fp where fp.oid = j.oid and not fp.pinned)
  union all
  select 'allowlist-J entry outside its terms (SECURITY DEFINER, or an API role may execute it): ' || j.sig, j.sig
    from j join fp on fp.oid = j.oid
   where not fp.pinned
     and (fp.prosecdef
      or has_function_privilege('anon', fp.oid, 'execute')
      or has_function_privilege('authenticated', fp.oid, 'execute')
      or has_function_privilege('service_role', fp.oid, 'execute'));

-- The first-party census (T23). Every migration runs as postgres and none
-- hands a function to another owner, so a first-party function is a
-- non-extension function owned by postgres; the platform's own functions
-- (auth, storage, realtime, extensions) belong to its own roles, and all of
-- net and cron are pg_net and pg_cron members. Three things are refused:
--   * a first-party function in a schema INV-27 does not sweep (a new schema
--     forces the decision here). USAGE is not the test: a trigger function
--     fires for a role with no USAGE on its schema, under that role's
--     search_path;
--   * a first-party function in public, ledger or gate with an SQL-standard body
--     (BEGIN ATOMIC, or RETURN with no AS string): its prosrc is empty, and
--     every text census in this suite reads prosrc, so such a body would be
--     invisible to all of them (an allowlist-N predicate within its terms
--     excepted: its dependencies show it reads and calls nothing);
--   * a first-party function in public, ledger or gate whose body the strip pass
--     does not follow: one of the forms of _sec_inv_unread_re, a quote left
--     once the pass is done, standard_conforming_strings in the function's
--     own SET clause, or a body written in a language other than SQL or
--     PL/pgSQL. The text censuses read a body through that pass, so each of
--     them would misread what comes after such a form.
create temporary view _sec_inv_first_party_census as
  select 'unswept schema: ' || n.nspname as x, n.nspname::text as nspname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where pg_get_userbyid(p.proowner) = 'postgres'
     and n.nspname not in ('public', 'ledger', 'gate')
     and n.nspname !~ '^pg_(toast_)?temp_'
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
   group by n.nspname
  union all
  select 'sql-standard body: ' || p.oid::regprocedure::text, n.nspname::text
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'ledger', 'gate')
     and p.prosqlbody is not null
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     and p.oid not in (select i.oid from _sec_inv_inline_predicate_audit i where i.in_terms)
  union all
  select 'body the text censuses do not follow (' || u.form || '): ' || f.sig, f.nspname
    from _sec_inv_fn_scope f join _sec_inv_unread_re u on f.raw ~* u.re
   where f.nspname in ('public', 'ledger', 'gate') and not f.ext
  union all
  select 'body the text censuses do not follow (a quote left after the pass): ' || f.sig, f.nspname
    from _sec_inv_fn_scope f
   where f.nspname in ('public', 'ledger', 'gate') and not f.ext
     and position('''' in replace(f.s, '''''', '')) > 0
  union all
  select 'body the text censuses do not follow (standard_conforming_strings in its SET clause): ' || f.sig, f.nspname
    from _sec_inv_fn_scope f
   where f.nspname in ('public', 'ledger', 'gate') and not f.ext
     and exists (select 1 from unnest(f.config) k where k ~* '^standard_conforming_strings=')
  union all
  select 'body the text censuses do not follow (written in ' || f.lang || ', not SQL or PL/pgSQL): ' || f.sig, f.nspname
    from _sec_inv_fn_scope f
   where f.nspname in ('public', 'ledger', 'gate') and not f.ext
     and f.lang not in ('sql', 'plpgsql');

-- Re-pinned by 0571 (schema gate is read by INV-27, INV-27b, INV-40b, INV-40c and INV-40d).
-- INV-27. The sweep. Offenders are named.
select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '') from _sec_inv_search_path_violations v),
  '',
  'INV-27: every first-party function in public, ledger and gate pins search_path, or is on allowlist J and within its terms'
);

-- INV-27b. The census (T23): every first-party function lives in a schema
-- INV-27 sweeps, and none in public, ledger or gate hides its body from prosrc or
-- holds a form the strip pass does not follow.
select is(
  (select coalesce(string_agg(c.x, ', ' order by c.x collate "C"), '') from _sec_inv_first_party_census c),
  '',
  'INV-27b: every first-party function (non-extension, owned by postgres) lives in public, ledger or gate, and none there has an SQL-standard body or a body the text censuses do not follow'
);

-- INV-28. VACUITY CONTROL, both halves of the detector.
--   * The population is non-empty — if the pg_depend exclusion ever matched
--     everything, INV-27 would pass having judged nothing.
--   * The unpinned test still FIRES on something known to be unpinned. The
--     citext members are exactly that population (deliberately never ALTERed,
--     so their proconfig is NULL); if a catalog change broke the proconfig
--     probe so that it reported every function as pinned, this half goes red
--     instead of INV-27 going quietly green.
select ok(
  (select count(*)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not exists (select 1 from pg_depend d
                       where d.objid = p.oid and d.deptype = 'e')) > 20
  and
  (select count(*)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'ledger'
      and not exists (select 1 from pg_depend d
                       where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')) > 0
  and
  (select count(*)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and pg_get_userbyid(p.proowner) = 'postgres'
      and not exists (select 1 from pg_depend d
                       where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')) > 20
  and
  (select count(*)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and exists (select 1 from pg_depend d
                   where d.objid = p.oid and d.deptype = 'e')
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c
                       where c like 'search_path=%')) > 0,
  'INV-28 control: the search_path sweep has first-party functions to judge in public and ledger, the census''s owner test sees them, and the unpinned detector still fires on the (excluded) extension members'
);

-- INV-28b. MUTATION CONTROL for INV-27 and INV-27b (T23). Planted: a ledger
-- function with no SET clause; a second, unpinned overload of the allowlisted
-- ledger._seal (the signature key must not exempt it); allowlist-J rows for a
-- missing function, for a pinned one, and for an unpinned SECURITY DEFINER
-- function authenticated may execute; a first-party function in a new schema;
-- a pinned ledger function with an SQL-standard body; and six pinned ledger
-- functions the strip pass does not follow (an E'' string with
-- backslash-escaped quotes, the same where the escaped quotes sit in the
-- part of the string that goes on after a line break, a dollar-quoted
-- literal, a comment inside a comment, a quote inside a double-quoted
-- identifier, which is left once the pass is done, and
-- standard_conforming_strings in the SET clause). Each must be named, by its
-- own form alone. A seventh holds what the pass does follow (plain literals
-- that end in a backslash, E'' strings with no escaped quote, two comments
-- in a row, a doubled quote, a quote in a line comment) and must not be
-- named. No function in another language can be planted by the role these
-- tests run as, so the language test is shown to fire on the extension
-- members it leaves out (citext's C functions in public), the way INV-28
-- shows the unpinned test. Everything planted is removed straight after.
create function ledger._sec_inv_probe_escaped_quote() returns int
  language plpgsql set search_path = public
  as $probe$ declare v text; begin v := E'it\'s' || E'a\'b'; return 1; end; $probe$;
create function ledger._sec_inv_probe_escaped_quote_continued() returns int
  language plpgsql set search_path = public
  as $probe$ declare v text; begin v := E'one'
    'it\'s' || E'two'
    'a\'b'; return 1; end; $probe$;
create function ledger._sec_inv_probe_dollar_literal() returns int
  language plpgsql set search_path = public
  as $probe$ declare v text; begin v := $q$it's$q$ || $q$it's$q$; return 1; end; $probe$;
create function ledger._sec_inv_probe_nested_comment() returns int
  language plpgsql set search_path = public
  as $probe$ begin /* outer /* inner */ don't, won't */ return 1; end; $probe$;
create function ledger._sec_inv_probe_quote_left() returns int
  language sql set search_path = public
  as $probe$ select 1 as "it's" $probe$;
create function ledger._sec_inv_probe_scs_off() returns int
  language sql set search_path = public set standard_conforming_strings = off
  as $probe$ select 1 $probe$;
create function ledger._sec_inv_probe_readable(text) returns text
  language sql immutable set search_path = public
  as $probe$
  /* one */ /* two */ select replace(replace($1, '\', '\\'), E'\\', E'\n') || 'it''s' -- done's
  $probe$;
revoke all on function ledger._sec_inv_probe_escaped_quote(), ledger._sec_inv_probe_escaped_quote_continued(),
  ledger._sec_inv_probe_dollar_literal(),
  ledger._sec_inv_probe_nested_comment(), ledger._sec_inv_probe_quote_left(), ledger._sec_inv_probe_scs_off(),
  ledger._sec_inv_probe_readable(text) from public, anon;
create function ledger._sec_inv_probe_unpinned() returns int
  language sql
  as $probe$ select 1 $probe$;
create function ledger._seal(p_probe integer) returns int
  language sql
  as $probe$ select 1 $probe$;
create function ledger._sec_inv_probe_unpinned_definer() returns int
  language sql
  security definer
  as $probe$ select 1 $probe$;
create function ledger._sec_inv_probe_atomic() returns int
  language sql
  set search_path = public
  begin atomic
    select 1;
  end;
revoke all on function ledger._sec_inv_probe_unpinned(), ledger._seal(integer), ledger._sec_inv_probe_atomic(),
  ledger._sec_inv_probe_unpinned_definer() from public, anon;
grant execute on function ledger._sec_inv_probe_unpinned_definer() to authenticated;
insert into _sec_inv_search_path_allow (sig, why) values
  ('ledger._sec_inv_probe_absent()',           'control probe: stale, no such function; deleted below'),
  ('ledger.active()',                          'control probe: stale, the function is pinned; deleted below'),
  ('ledger._sec_inv_probe_unpinned_definer()', 'control probe: outside the terms (DEFINER, authenticated EXECUTE); deleted below');
create schema _sec_inv_probe_schema;
create function _sec_inv_probe_schema.f() returns int
  language sql
  set search_path = public
  as $probe$ select 1 $probe$;

select is(
  (select coalesce(string_agg(q.x, ' | ' order by q.x collate "C"), '') from (
     select v.x from _sec_inv_search_path_violations v
      where v.sig like '%\_sec\_inv\_probe\_%' or v.sig in ('ledger._seal(integer)', 'ledger.active()')
     union all
     select c.x from _sec_inv_first_party_census c where c.x like '%\_sec\_inv\_probe\_%') q)
  || ' | the language test fires on an extension member: ' ||
  (exists (select 1 from _sec_inv_fn_scope f
            where f.nspname = 'public' and f.ext and f.lang not in ('sql', 'plpgsql')))::text,
  'allowlist-J entry outside its terms (SECURITY DEFINER, or an API role may execute it): ledger._sec_inv_probe_unpinned_definer() | '
  'body the text censuses do not follow (a backslash-escaped quote in an E string): ledger._sec_inv_probe_escaped_quote() | '
  'body the text censuses do not follow (a backslash-escaped quote in an E string): ledger._sec_inv_probe_escaped_quote_continued() | '
  'body the text censuses do not follow (a comment inside a comment): ledger._sec_inv_probe_nested_comment() | '
  'body the text censuses do not follow (a dollar-quoted literal): ledger._sec_inv_probe_dollar_literal() | '
  'body the text censuses do not follow (a quote left after the pass): ledger._sec_inv_probe_quote_left() | '
  'body the text censuses do not follow (standard_conforming_strings in its SET clause): ledger._sec_inv_probe_scs_off() | '
  'sql-standard body: ledger._sec_inv_probe_atomic() | '
  'stale allowlist-J entry (no such first-party function, or pinned now): ledger._sec_inv_probe_absent() | '
  'stale allowlist-J entry (no such first-party function, or pinned now): ledger.active() | '
  'unpinned: ledger._seal(integer) | '
  'unpinned: ledger._sec_inv_probe_unpinned() | '
  'unswept schema: _sec_inv_probe_schema'
  ' | the language test fires on an extension member: true',
  'INV-28b control: the search_path sweep reaches ledger and keys allowlist J on the signature, J''s audit names a missing, a pinned and an out-of-terms entry, and the census names a planted schema, an SQL-standard body and each form of body the strip pass does not follow, and its language test fires'
);

delete from _sec_inv_search_path_allow where why like 'control probe:%';
drop function ledger._sec_inv_probe_escaped_quote();
drop function ledger._sec_inv_probe_escaped_quote_continued();
drop function ledger._sec_inv_probe_dollar_literal();
drop function ledger._sec_inv_probe_nested_comment();
drop function ledger._sec_inv_probe_quote_left();
drop function ledger._sec_inv_probe_scs_off();
drop function ledger._sec_inv_probe_readable(text);
drop function ledger._sec_inv_probe_unpinned();
drop function ledger._seal(integer);
drop function ledger._sec_inv_probe_unpinned_definer();
drop function ledger._sec_inv_probe_atomic();
drop function _sec_inv_probe_schema.f();
drop schema _sec_inv_probe_schema;

-- INV-28c. MUTATION CONTROL for allowlist N (0470). Unpinned ledger
-- predicates with SQL-standard bodies, each listed in N with the md5 of the
-- body it had when listed:
--   * inline_ok compares its argument with a constant and is unchanged: it
--     must be named nowhere;
--   * inline_reads reads a column of a table it is not handed, and is listed
--     with that body's own md5: the dependency terms must name it;
--   * inline_own, inline_setcfg and inline_xml are listed with an innocent
--     body and then replaced (CREATE OR REPLACE), as a later edit would be,
--     by one that reads other rows of the argument's own table, one that
--     calls set_config, and one that runs SQL text through query_to_xml.
--     Their dependencies pass every other term, so only the body md5 can
--     name them, and it must;
--   * a row naming no function at all must be named.
-- Each named one is named by N's audit, as unpinned and as an SQL-standard
-- body. Removed straight after.
create function ledger._sec_inv_probe_inline_ok(p_n integer) returns boolean
  language sql immutable
  return p_n > 0;
create function ledger._sec_inv_probe_inline_reads(p_n integer) returns boolean
  language sql immutable
  return exists (select 1 from public.organizations o where p_n > 0 and o.id is not null);
create function ledger._sec_inv_probe_inline_own(p_item public.inventory_items) returns boolean
  language sql immutable
  return p_item.reorder_point > 0;
create function ledger._sec_inv_probe_inline_setcfg(p_n integer) returns boolean
  language sql immutable
  return p_n > 0;
create function ledger._sec_inv_probe_inline_xml(p_n integer) returns boolean
  language sql immutable
  return p_n > 0;
revoke all on function ledger._sec_inv_probe_inline_ok(integer), ledger._sec_inv_probe_inline_reads(integer),
  ledger._sec_inv_probe_inline_own(public.inventory_items), ledger._sec_inv_probe_inline_setcfg(integer),
  ledger._sec_inv_probe_inline_xml(integer)
  from public, anon;
insert into _sec_inv_inline_predicate_allow (sig, body_md5, why)
select v.sig, md5(pg_get_function_sqlbody(to_regprocedure(v.sig))), v.why
  from (values
    ('ledger._sec_inv_probe_inline_ok(integer)',                     'control probe: within the terms; deleted below'),
    ('ledger._sec_inv_probe_inline_reads(integer)',                  'control probe: reads a table; deleted below'),
    ('ledger._sec_inv_probe_inline_own(public.inventory_items)',     'control probe: replaced below; deleted below'),
    ('ledger._sec_inv_probe_inline_setcfg(integer)',                 'control probe: replaced below; deleted below'),
    ('ledger._sec_inv_probe_inline_xml(integer)',                    'control probe: replaced below; deleted below')
  ) v(sig, why);
insert into _sec_inv_inline_predicate_allow (sig, body_md5, why) values
  ('ledger._sec_inv_probe_inline_absent()', md5(''), 'control probe: no such function; deleted below');
create or replace function ledger._sec_inv_probe_inline_own(p_item public.inventory_items) returns boolean
  language sql immutable
  return exists (select 1 from public.inventory_items s
                  where s.organization_id = p_item.organization_id and s.reorder_point > 0);
create or replace function ledger._sec_inv_probe_inline_setcfg(p_n integer) returns boolean
  language sql immutable
  return set_config('stockpilot.idempotency_write', p_n::text, true) is not null;
create or replace function ledger._sec_inv_probe_inline_xml(p_n integer) returns boolean
  language sql immutable
  return query_to_xml('select 1', false, false, '') is not null and p_n > 0;
select is(
  (select coalesce(string_agg(q.x, ' | ' order by q.x collate "C"), '') from (
     select v.x from _sec_inv_search_path_violations v where v.sig like '%\_sec\_inv\_probe\_inline%'
     union all
     select c.x from _sec_inv_first_party_census c where c.x like '%\_sec\_inv\_probe\_inline%') q),
  'allowlist-N entry missing, outside its terms or with a changed body (see section N): ledger._sec_inv_probe_inline_absent() | '
  'allowlist-N entry missing, outside its terms or with a changed body (see section N): ledger._sec_inv_probe_inline_own(public.inventory_items) | '
  'allowlist-N entry missing, outside its terms or with a changed body (see section N): ledger._sec_inv_probe_inline_reads(integer) | '
  'allowlist-N entry missing, outside its terms or with a changed body (see section N): ledger._sec_inv_probe_inline_setcfg(integer) | '
  'allowlist-N entry missing, outside its terms or with a changed body (see section N): ledger._sec_inv_probe_inline_xml(integer) | '
  'sql-standard body: ledger._sec_inv_probe_inline_own(inventory_items) | '
  'sql-standard body: ledger._sec_inv_probe_inline_reads(integer) | '
  'sql-standard body: ledger._sec_inv_probe_inline_setcfg(integer) | '
  'sql-standard body: ledger._sec_inv_probe_inline_xml(integer) | '
  'unpinned: ledger._sec_inv_probe_inline_own(inventory_items) | '
  'unpinned: ledger._sec_inv_probe_inline_reads(integer) | '
  'unpinned: ledger._sec_inv_probe_inline_setcfg(integer) | '
  'unpinned: ledger._sec_inv_probe_inline_xml(integer)',
  'INV-28c control: allowlist N exempts an unpinned SQL-standard predicate only with the body a reviewer listed (a later read of its own table, set_config or query_to_xml is named) and within its other terms (no other table, no function and no operator among its dependencies), and names a missing entry'
);
delete from _sec_inv_inline_predicate_allow where why like 'control probe:%';
drop function ledger._sec_inv_probe_inline_ok(integer);
drop function ledger._sec_inv_probe_inline_reads(integer);
drop function ledger._sec_inv_probe_inline_own(public.inventory_items);
drop function ledger._sec_inv_probe_inline_setcfg(integer);
drop function ledger._sec_inv_probe_inline_xml(integer);


-- ═══════════════════════════════════════════════════════════════════════════
-- 10. THE `authenticated` SWEEP MUST STILL BE ABLE TO FAIL
--
-- INV-25/26 shipped with 0346 and were green the day they landed, which is
-- also exactly what a check that has quietly stopped checking looks like.
-- Every other sweep in this file carries a control for that reason (INV-21,
-- INV-23, INV-28); these two arrived without one, and the defect class they
-- police — a SECURITY DEFINER helper holding `authenticated` EXECUTE with no
-- authorization gate in its body — is the one that kept a cross-org stock-write
-- primitive (apply_cycle_count_location_delta, 0342) reachable at
-- POST /rest/v1/rpc/ for twelve migrations while 55 green per-migration tests
-- and `pnpm security:test` reported success.
--
-- INV-29 RESTATES the predicate it exercises instead of sharing one expression
-- with INV-25. INV-30 and INV-30c read the allowlist audit view INV-26 reads
-- (T23), the way section 14's controls read its detector views: each plants
-- probes and expects their exact lines, so a view that stopped discriminating
-- fails here, and the call walk exists once instead of in copies that drift.
-- The pieces INV-29 shares with INV-25 are the strip pass (_sec_inv_strip_re,
-- T23) and the gate expression (_sec_inv_gate_re, S49), read the way INV-26
-- and INV-30 read _sec_inv_writer_re: an emptied or deleted row of either
-- turns INV-29 and INV-29b red, because each names the answer it expects. A
-- sweep that stopped reading the rows at all would not be noticed here; that
-- is a review matter.
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-29. VACUITY + MUTATION CONTROL for INV-25, both halves of the detector.
--   * The population is non-empty. `has_function_privilege('authenticated', …)`
--     is the fragile clause — a grants-posture change that emptied it would
--     leave INV-25 passing having judged nothing at all.
--   * The detector still FIRES. The first probe below is created with exactly
--     the shape 0346 closed: SECURITY DEFINER, non-trigger return type,
--     EXECUTE to `authenticated`, and not one authorization token anywhere in
--     its body. Three more (S49) name every gate only where it is not code:
--     in comments, in a quoted string, inside longer names. INV-25's predicate
--     must pick out all four. A fifth calls has_org_role after a comment with a
--     quote in it and a string with -- in it, and must NOT be picked out (the
--     stripping stops where each construct ends). The result is narrowed to
--     the probes' own names so this control stays truthful (and diagnostic) on
--     a day when INV-25 is legitimately red for some other function.
--
-- A bare `create function` grants EXECUTE to PUBLIC, which would make the probe
-- an anon-reachable definer function — the very thing INV-1 exists to catch —
-- so it is revoked immediately, then dropped once judged. The enclosing
-- `rollback` is the second belt on that.
create function public._sec_inv_probe_ungated_secdef() returns int
  language sql
  security definer
  set search_path = public
  as $probe$ select 1 $probe$;
create function public._sec_inv_probe_comment_gate_secdef() returns int
  language sql
  security definer
  set search_path = public
  as $probe$
  -- the caller's own check: auth.uid() and has_org_role(org, 'manager')
  /* has_permission and is_org_member ** are the caller's job ** */
  select 1
$probe$;
create function public._sec_inv_probe_string_gate_secdef() returns int
  language sql
  security definer
  set search_path = public
  as $probe$ select length('auth.uid() has_org_role -- it''s has_permission and is_org_member') $probe$;
create function public._sec_inv_probe_longname_gate_secdef() returns int
  language plpgsql
  security definer
  set search_path = public
  as $probe$
declare
  v_has_org_role_seen   boolean := false;
  v_has_permission_seen boolean := false;
  v_is_org_member_seen  boolean := false;
begin
  return 1;
end;
$probe$;
create function public._sec_inv_probe_real_gate_secdef(p_org uuid) returns int
  language plpgsql
  security definer
  set search_path = public
  as $probe$
begin
  -- a comment with the caller's quote in it, and a /* that never closes here
  raise notice 'a string with -- and /* in it, and it''s fine';
  if not public.has_org_role(p_org, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return 1;
end;
$probe$;
revoke all on function public._sec_inv_probe_ungated_secdef() from public, anon;
revoke all on function public._sec_inv_probe_comment_gate_secdef() from public, anon;
revoke all on function public._sec_inv_probe_string_gate_secdef() from public, anon;
revoke all on function public._sec_inv_probe_longname_gate_secdef() from public, anon;
revoke all on function public._sec_inv_probe_real_gate_secdef(uuid) from public, anon;
grant execute on function public._sec_inv_probe_ungated_secdef() to authenticated;
grant execute on function public._sec_inv_probe_comment_gate_secdef() to authenticated;
grant execute on function public._sec_inv_probe_string_gate_secdef() to authenticated;
grant execute on function public._sec_inv_probe_longname_gate_secdef() to authenticated;
grant execute on function public._sec_inv_probe_real_gate_secdef(uuid) to authenticated;

select is(
  (select coalesce(string_agg(p.proname, ',' order by p.proname), '')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.prorettype <> 'trigger'::regtype
      and has_function_privilege('authenticated', p.oid, 'execute')
      and regexp_replace(p.prosrc, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
          !~* (select gate_re from _sec_inv_gate_re)
      and p.proname not in (select proname from _sec_inv_auth_secdef_nogate_allow)
      and p.proname like '\_sec\_inv\_probe\_%')
  || '|' ||
  ((select count(*)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prosecdef
       and p.prorettype <> 'trigger'::regtype
       and has_function_privilege('authenticated', p.oid, 'execute')) > 20)::text,
  '_sec_inv_probe_comment_gate_secdef,_sec_inv_probe_longname_gate_secdef,_sec_inv_probe_string_gate_secdef,_sec_inv_probe_ungated_secdef|true',
  'INV-29 control: the authenticated sweep has definer functions to judge; its detector fires on a body with no gate and on gates named only in comments, a string or longer names, and not on a real call'
);

drop function public._sec_inv_probe_ungated_secdef();
drop function public._sec_inv_probe_comment_gate_secdef();
drop function public._sec_inv_probe_string_gate_secdef();
drop function public._sec_inv_probe_longname_gate_secdef();
drop function public._sec_inv_probe_real_gate_secdef(uuid);

-- INV-29b. MUTATION CONTROL for the gate detector's lexical rules (S49), the
-- way INV-30b controls the writer detector: one sample per rule, each read
-- through _sec_inv_strip_re and _sec_inv_gate_re exactly as INV-2, INV-25 and
-- INV-31 read a body. A detector that lost a rule (or a stripper that ran past
-- a terminator and ate the code after it) changes one of these words.
select is(
  (select string_agg(v.k || '=' || (regexp_replace(v.src, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
                                    ~* (select gate_re from _sec_inv_gate_re))::text, ', ' order by v.n)
     from (values
       (1,  'call',              $s$if not public.has_org_role(p_org, 'manager') then raise exception 'forbidden'; end if;$s$),
       (2,  'uid',               $s$v_user := auth.uid();$s$),
       (3,  'line comment',      $s$-- checked by has_org_role upstream
select 1$s$),
       (4,  'block comment',     $s$/* is_org_member ** with stars ** inside */ select 1$s$),
       (5,  'string',            $s$raise exception 'has_permission required';$s$),
       (6,  'string with quote', $s$select 'it''s auth.uid() here';$s$),
       (7,  'longer name',       $s$v_has_permission_cache := true;$s$),
       (8,  'quote in comment',  $s$-- the caller's org
if not public.is_org_member(p_org) then raise exception 'x'; end if;$s$),
       (9,  'dashes in string',  $s$select '-- not a comment' || public.has_permission(p_org, 'x')::text;$s$),
       (10, 'between comments',  $s$/* a */ select auth.uid() /* b */$s$)) v(n, k, src)),
  'call=true, uid=true, line comment=false, block comment=false, string=false, string with quote=false, '
  'longer name=false, quote in comment=true, dashes in string=true, between comments=true',
  'INV-29b control: the gate detector counts a gate name only in code: not in a -- or /* */ comment, a quoted string (with '''' inside) or a longer name, and a quote in a comment or -- in a string does not hide the code after it'
);

-- INV-30. MUTATION CONTROL for INV-26, both of ITS detectors. INV-26 is what
-- stops allowlist E from becoming a place to hide: an entry naming a function
-- that no longer exists (or was never a definer function) is stale, and an
-- entry whose body has grown a write is an exemption that was granted for a
-- read-only predicate and no longer describes one. Two probe rows are planted
-- here — one absent name, one real function known to INSERT — and both must be
-- caught. The count is narrowed to the probe names for the same reason as
-- INV-29. The rows are deleted immediately after so nothing downstream sees a
-- doctored allowlist.
insert into _sec_inv_auth_secdef_nogate_allow (proname, why) values
  ('_sec_inv_probe_absent_function',   'control probe: stale entry; deleted two statements below'),
  ('apply_cycle_count_location_delta', 'control probe: allowlisted body that WRITES; deleted two statements below');

select is(
  (select string_agg(v.x, ' | ' order by v.x collate "C")
     from _sec_inv_allowlist_audit v
    where v.entry in ('_sec_inv_probe_absent_function', 'apply_cycle_count_location_delta')
      and (v.x like 'stale %' or v.x like '% entry writes or runs EXECUTE: %')),
  'allowlist-E entry writes or runs EXECUTE: public.apply_cycle_count_location_delta | stale allowlist-E entry: _sec_inv_probe_absent_function',
  'INV-30 control: the allowlist-E audit still catches both a stale entry and an entry whose body writes'
);

delete from _sec_inv_auth_secdef_nogate_allow where why like 'control probe:%';

-- INV-30b. MUTATION CONTROL for the writer detector itself (0395, L19): one
-- probe per writer form must match, and the read-only shapes that share a
-- keyword must not. A detector that lost a form would let an allowlisted
-- predicate grow that write unnoticed.
select is(
  (select string_agg(v.form || '=' || (v.src ~* (select re from _sec_inv_writer_re))::text, ', ' order by v.n)
     from (values
       (1, 'insert into',          $s$insert into public.t (a) values (1);$s$),
       (2, 'merge into',           $s$merge into public.t x using (select 1 as a) s on x.a = s.a when matched then delete;$s$),
       (3, 'merge into only',      $s$merge into only t x using (select 1 as a) s on x.a = s.a when not matched then insert (a) values (s.a);$s$),
       (4, 'update public',        $s$update public.t set a = 1;$s$),
       (5, 'update only',          $s$update only public.t set a = 1;$s$),
       (6, 'update unqualified',   $s$update t set a = 1 where a = 2;$s$),
       (7, 'update quoted alias',  $s$update "public"."t" as x set a = 1;$s$),
       (8, 'delete from only',     $s$delete from only public.t where a = 1;$s$),
       (9, 'read: for update of',  $s$select a from public.t x where a = 1 for update of x;$s$),
       (10, 'read: on update',     $s$select 1 where 'on update cascade' is not null;$s$),
       (11, 'update ledger',       $s$update ledger.t set a = 1;$s$),
       (12, 'update auth',         $s$update auth.users set a = 1;$s$),
       (13, 'update only quoted ledger alias', $s$update only "ledger"."t" as x set a = 1;$s$),
       (14, 'insert into ledger',  $s$insert into ledger.t (a) values (1);$s$),
       (15, 'delete from auth',    $s$delete from auth.users where false;$s$),
       (16, 'truncate',            $s$truncate public.t;$s$),
       (17, 'truncate table only', $s$truncate table only ledger.t restart identity;$s$),
       (18, 'read: for no key update', $s$select a from ledger.t for no key update skip locked;$s$),
       (19, 'read: date_trunc',    $s$select date_trunc('day', now());$s$),
       (20, 'read: truncated column', $s$select x.truncated, trunc(1.5) from public.t x;$s$),
       (21, 'update star',         $s$update public.t * set a = 1;$s$),
       (22, 'update only in parentheses', $s$update only (ledger.t) set a = 1;$s$),
       (23, 'update database-qualified', $s$update postgres.public.t set a = 1;$s$),
       (24, 'update quoted name with spaces', $s$update public."my big table" as x set a = 1;$s$),
       (25, 'read: for update nowait', $s$select a from public.t for update nowait;$s$),
       (26, 'read: update in trigger words', $s$select 'after insert or update of a on public.t' as t;$s$)) v(n, form, src)),
  'insert into=true, merge into=true, merge into only=true, update public=true, update only=true, '
  'update unqualified=true, update quoted alias=true, delete from only=true, read: for update of=false, read: on update=false, '
  'update ledger=true, update auth=true, update only quoted ledger alias=true, insert into ledger=true, delete from auth=true, '
  'truncate=true, truncate table only=true, read: for no key update=false, read: date_trunc=false, read: truncated column=false, '
  'update star=true, update only in parentheses=true, update database-qualified=true, update quoted name with spaces=true, '
  'read: for update nowait=false, read: update in trigger words=false',
  'INV-30b control: the writer detector catches every write form (INSERT, MERGE [ONLY], UPDATE [ONLY] of a table in any schema, under any qualifiers, quoted or not, with or without * or parentheses, DELETE FROM [ONLY], TRUNCATE) and no read'
);

-- INV-30c. MUTATION CONTROL for the walk (T23). Seven planted entries write
-- nothing in their own bodies, and each reaches something it must not: a
-- writer by a direct call (an UPDATE of a ledger table), a writer two calls
-- down and three calls down (the walk has no depth limit), a function that
-- runs EXECUTE, net.http_post (an extension member, no body to read), and,
-- through a callee pinned to search_path = public, extensions, a bare
-- extensions function; one is an allowlist-F entry. An eighth entry writes in
-- its own body, with a comment between the table and SET, a statement only
-- the comment-removed reading holds as one form. A planted allowlist-K row
-- naming no function is stale. Each must be named. Everything planted is
-- removed straight after (the enclosing rollback is the second belt).
create function public._sec_inv_probe_split_update() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$
  begin
    update ledger._sec_inv_probe_absent_table -- a comment between the table and SET
       set a = 1 where false;
    return true;
  end; $probe$;
create function public._sec_inv_probe_writer() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin update ledger._sec_inv_probe_absent_table set a = 1 where false; end; $probe$;
create function public._sec_inv_probe_reader() returns boolean
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform public._sec_inv_probe_writer(); return true; end; $probe$;
create function public._sec_inv_probe_relay() returns boolean
  language plpgsql security invoker set search_path = public
  as $probe$ begin return _sec_inv_probe_reader(); end; $probe$;
create function public._sec_inv_probe_dynamic() returns boolean
  language plpgsql security invoker set search_path = public
  as $probe$ begin execute 'select 1'; return true; end; $probe$;
create function public._sec_inv_probe_ext_path() returns boolean
  language plpgsql security invoker set search_path = public, extensions
  as $probe$ begin perform gen_random_bytes(1); return true; end; $probe$;
create function public._sec_inv_probe_calls_writer() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin perform public._sec_inv_probe_writer(); return true; end; $probe$;
create function public._sec_inv_probe_calls_reader() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin return _sec_inv_probe_reader(); end; $probe$;
create function public._sec_inv_probe_calls_relay() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin return public._sec_inv_probe_relay(); end; $probe$;
create function public._sec_inv_probe_calls_dynamic() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin return public._sec_inv_probe_dynamic(); end; $probe$;
create function public._sec_inv_probe_calls_external() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin perform net.http_post('http://127.0.0.1/'); return true; end; $probe$;
create function public._sec_inv_probe_calls_ext_path() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin return public._sec_inv_probe_ext_path(); end; $probe$;
create function ledger._sec_inv_probe_calls_writer() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin perform public._sec_inv_probe_writer(); return true; end; $probe$;
revoke all on function public._sec_inv_probe_writer(), public._sec_inv_probe_reader(), public._sec_inv_probe_relay(),
  public._sec_inv_probe_dynamic(), public._sec_inv_probe_ext_path(), public._sec_inv_probe_calls_writer(),
  public._sec_inv_probe_calls_reader(), public._sec_inv_probe_calls_relay(), public._sec_inv_probe_calls_dynamic(),
  public._sec_inv_probe_calls_external(), public._sec_inv_probe_calls_ext_path(), ledger._sec_inv_probe_calls_writer(),
  public._sec_inv_probe_split_update()
  from public, anon;
insert into _sec_inv_auth_secdef_nogate_allow (proname, why) values
  ('_sec_inv_probe_split_update',   'control probe: writes in its own body, with a comment inside the statement; deleted below'),
  ('_sec_inv_probe_calls_writer',   'control probe: reaches a writer by a direct call; deleted below'),
  ('_sec_inv_probe_calls_reader',   'control probe: reaches a writer two calls down; deleted below'),
  ('_sec_inv_probe_calls_relay',    'control probe: reaches a writer three calls down; deleted below'),
  ('_sec_inv_probe_calls_dynamic',  'control probe: reaches a function that runs EXECUTE; deleted below'),
  ('_sec_inv_probe_calls_external', 'control probe: calls an extension member in another schema; deleted below'),
  ('_sec_inv_probe_calls_ext_path', 'control probe: reaches a bare extensions function; deleted below');
insert into _sec_inv_ledger_secdef_nogate_allow (proname, why) values
  ('_sec_inv_probe_calls_writer', 'control probe: allowlist-F entry reaching a writer; deleted below');
insert into _sec_inv_external_callee_allow (fn, why) values
  ('auth._sec_inv_probe_absent', 'control probe: stale, no such function; deleted below');

select is(
  (select coalesce(string_agg(v.x, ' | ' order by v.x collate "C"), '')
     from _sec_inv_allowlist_audit v where v.entry like '%\_sec\_inv\_probe\_%'),
  'allowlist-E entry _sec_inv_probe_calls_dynamic reaches a writer: public._sec_inv_probe_dynamic | '
  'allowlist-E entry _sec_inv_probe_calls_ext_path reaches a function with no first-party body, not on allowlist K: extensions.gen_random_bytes | '
  'allowlist-E entry _sec_inv_probe_calls_external reaches a function with no first-party body, not on allowlist K: net.http_post | '
  'allowlist-E entry _sec_inv_probe_calls_reader reaches a writer: public._sec_inv_probe_writer | '
  'allowlist-E entry _sec_inv_probe_calls_relay reaches a writer: public._sec_inv_probe_writer | '
  'allowlist-E entry _sec_inv_probe_calls_writer reaches a writer: public._sec_inv_probe_writer | '
  'allowlist-E entry writes or runs EXECUTE: public._sec_inv_probe_split_update | '
  'allowlist-F entry _sec_inv_probe_calls_writer reaches a writer: public._sec_inv_probe_writer | '
  'stale allowlist-K entry: auth._sec_inv_probe_absent',
  'INV-30c control: the allowlist audit follows calls to any depth and through a callee''s own search_path, names writers, EXECUTE and functions with no first-party body, for allowlists E and F, names a write with a comment inside the statement, and names a stale allowlist-K row'
);

delete from _sec_inv_auth_secdef_nogate_allow where why like 'control probe:%';
delete from _sec_inv_ledger_secdef_nogate_allow where why like 'control probe:%';
delete from _sec_inv_external_callee_allow where why like 'control probe:%';
drop function public._sec_inv_probe_split_update();
drop function public._sec_inv_probe_calls_writer();
drop function public._sec_inv_probe_calls_reader();
drop function public._sec_inv_probe_calls_relay();
drop function public._sec_inv_probe_calls_dynamic();
drop function public._sec_inv_probe_calls_external();
drop function public._sec_inv_probe_calls_ext_path();
drop function ledger._sec_inv_probe_calls_writer();
drop function public._sec_inv_probe_relay();
drop function public._sec_inv_probe_reader();
drop function public._sec_inv_probe_dynamic();
drop function public._sec_inv_probe_ext_path();
drop function public._sec_inv_probe_writer();

-- INV-30d. VACUITY + MUTATION CONTROL for the side-effect forms (T24), one
-- probe per form, read the way the census reads a body: comments and quoted
-- text removed first. Seven must not match: a setting read, the names in a
-- comment and in a message, an UPDATE's SET (the writer forms' business),
-- column names that contain the words, a row lock, a sequence read and a
-- double-quoted name that is none of the functions. The last one is a call
-- on the same line as a comment that a carriage return has ended: it is
-- code, and must match.
select is(
  (select string_agg(v.form || '=' ||
                     (regexp_replace(v.src, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
                        ~* (select re from _sec_inv_side_effect_re))::text, ', ' order by v.n)
     from (values
       (1, 'set_config',          $s$perform set_config('request.jwt.claim.sub', v, true);$s$),
       (2, 'setval',              $s$select setval('public.s', 1);$s$),
       (3, 'nextval',             $s$v := nextval('public.s');$s$),
       (4, 'pg_notify',           $s$perform pg_notify('ch', 'x');$s$),
       (5, 'advisory lock',       $s$perform pg_advisory_xact_lock(1);$s$),
       (6, 'try advisory lock',   $s$if pg_try_advisory_xact_lock(1, 2) then return true; end if;$s$),
       (7, 'set local',           $s$begin set local lock_timeout to '1s'; return true; end;$s$),
       (8, 'set role',            $s$if v then set role authenticated; end if;$s$),
       (9, 'reset',               $s$v := 1; reset role;$s$),
       (10, 'notify',             $s$v := 1; notify ch;$s$),
       (11, 'read: current_setting', $s$v := current_setting('request.jwt.claim.sub', true);$s$),
       (12, 'read: names in a comment and a message', $s$-- set_config( and ; set role
  v := 'pg_notify(1); reset all';$s$),
       (13, 'not a statement: update set', $s$update public.t set a = 1;$s$),
       (14, 'read: column names', $s$select t.reset_at, t.set_id, t.notify from public.t t;$s$),
       (15, 'read: for update',   $s$select 1 from public.t for update;$s$),
       (16, 'read: currval',      $s$v := currval('public.s');$s$),
       (17, 'quoted set_config',  $s$perform pg_catalog."set_config"('request.jwt.claim.sub', v, true);$s$),
       (18, 'quoted pg_notify',   $s$perform "pg_notify"('ch', 'x');$s$),
       (19, 'read: quoted position', $s$select "position"('a' in 'b');$s$),
       (20, 'set_config after a comment ended by a carriage return', E'-- a comment\rperform set_config(''a.b'', ''1'', true);')) v(n, form, src)),
  'set_config=true, setval=true, nextval=true, pg_notify=true, advisory lock=true, try advisory lock=true, '
  'set local=true, set role=true, reset=true, notify=true, read: current_setting=false, '
  'read: names in a comment and a message=false, not a statement: update set=false, read: column names=false, '
  'read: for update=false, read: currval=false, quoted set_config=true, quoted pg_notify=true, read: quoted position=false, '
  'set_config after a comment ended by a carriage return=true',
  'INV-30d control: the side-effect detector catches set_config, setval, nextval, pg_notify, an advisory lock (the function''s name bare or double-quoted) and a SET, RESET or NOTIFY statement, and no read'
);

-- INV-30e. MUTATION CONTROL for the side-effect arm of the audit (T24). Three
-- planted entries write no table: one sets request.jwt.claim.sub in its own
-- body, one reaches a function two calls down that sends a notification, and
-- an allowlist-F entry runs SET LOCAL. Each must be named. A fourth only
-- reads the setting and names the forms in a comment and a message; it must
-- not be named. Everything planted is removed straight after.
create function public._sec_inv_probe_notifier() returns boolean
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform pg_notify('_sec_inv_probe', ''); return true; end; $probe$;
create function public._sec_inv_probe_notify_relay() returns boolean
  language plpgsql security invoker set search_path = public
  as $probe$ begin return public._sec_inv_probe_notifier(); end; $probe$;
create function public._sec_inv_probe_sets_claim() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true); return true; end; $probe$;
create function public._sec_inv_probe_reaches_notify() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin return public._sec_inv_probe_notify_relay(); end; $probe$;
create function public._sec_inv_probe_reads_claim() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$
  -- set_config('request.jwt.claim.sub', ...) is only named here
  begin return current_setting('request.jwt.claim.sub', true) is distinct from 'set role; pg_notify('; end; $probe$;
create function ledger._sec_inv_probe_runs_set() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin set local lock_timeout to '1s'; return true; end; $probe$;
revoke all on function public._sec_inv_probe_notifier(), public._sec_inv_probe_notify_relay(),
  public._sec_inv_probe_sets_claim(), public._sec_inv_probe_reaches_notify(), public._sec_inv_probe_reads_claim(),
  ledger._sec_inv_probe_runs_set() from public, anon;
insert into _sec_inv_auth_secdef_nogate_allow (proname, why) values
  ('_sec_inv_probe_sets_claim',     'control probe: sets an identity setting in its own body; deleted below'),
  ('_sec_inv_probe_reaches_notify', 'control probe: reaches a notification two calls down; deleted below'),
  ('_sec_inv_probe_reads_claim',    'control probe: reads a setting and names the forms in a comment and a message; deleted below');
insert into _sec_inv_ledger_secdef_nogate_allow (proname, why) values
  ('_sec_inv_probe_runs_set', 'control probe: allowlist-F entry running SET LOCAL; deleted below');

select is(
  (select coalesce(string_agg(v.x, ' | ' order by v.x collate "C"), '')
     from _sec_inv_allowlist_audit v where v.entry like '%\_sec\_inv\_probe\_%'),
  'allowlist-E entry _sec_inv_probe_reaches_notify reaches a function with a side effect (a setting, a sequence, a notification or an advisory lock): public._sec_inv_probe_notifier | '
  'allowlist-E entry has a side effect (a setting, a sequence, a notification or an advisory lock): public._sec_inv_probe_sets_claim | '
  'allowlist-F entry has a side effect (a setting, a sequence, a notification or an advisory lock): ledger._sec_inv_probe_runs_set',
  'INV-30e control: the allowlist audit names an entry that changes a setting in its own body or reaches a notification through calls, for allowlists E and F, and leaves a setting read alone'
);

delete from _sec_inv_auth_secdef_nogate_allow where why like 'control probe:%';
delete from _sec_inv_ledger_secdef_nogate_allow where why like 'control probe:%';
drop function public._sec_inv_probe_sets_claim();
drop function public._sec_inv_probe_reaches_notify();
drop function public._sec_inv_probe_reads_claim();
drop function ledger._sec_inv_probe_runs_set();
drop function public._sec_inv_probe_notify_relay();
drop function public._sec_inv_probe_notifier();

-- INV-30f. VACUITY + MUTATION CONTROL for the structure-or-privilege forms,
-- one probe per form, read the way the census reads a body: comments and
-- quoted text removed first. Each statement must match where a statement
-- starts (the start of the body, after ";", THEN, ELSE, BEGIN or LOOP). Eight
-- must not match: the words in a comment and in a message, names that only
-- begin with a verb, a verb that is a variable being assigned, column names,
-- a verb in the middle of a statement, and an UPDATE or a SET (the business
-- of the writer and side-effect forms).
select is(
  (select string_agg(v.form || '=' ||
                     (regexp_replace(v.src, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
                        ~* (select re from _sec_inv_structure_re))::text, ', ' order by v.n)
     from (values
       (1, 'alter',               $s$begin alter table public.t enable row level security; return true; end;$s$),
       (2, 'grant',               $s$v := 1; grant select on public.t to anon;$s$),
       (3, 'revoke',              $s$if v then revoke all on public.t from authenticated; end if;$s$),
       (4, 'create',              $s$create temporary table _t (id int);$s$),
       (5, 'drop',                $s$v := 1;
  drop policy p on public.t;$s$),
       (6, 'comment on',          $s$v := 1; comment on table public.t is 'x';$s$),
       (7, 'refresh',             $s$loop refresh materialized view public.m; end loop;$s$),
       (8, 'reindex',             $s$v := 1; reindex table public.t;$s$),
       (9, 'lock',                $s$begin lock table public.t in share mode; return true; end;$s$),
       (10, 'security label',     $s$v := 1; security label on table public.t is 'x';$s$),
       (11, 'reassign owned',     $s$v := 1; reassign owned by a to b;$s$),
       (12, 'alter after else',   $s$if v then return true; else alter function public.f() owner to postgres; end if;$s$),
       (13, 'quoted name',        $s$v := 1; drop table "T";$s$),
       (14, 'after a comment',    $s$v := 1; -- then
  grant execute on function public.f() to anon;$s$),
       (15, 'read: words in a comment and a message', $s$-- ; alter table t; grant all
  v := 'x; drop table t; create role r';$s$),
       (16, 'read: names that begin with a verb', $s$drop_count := 1; created_at := now(); grant_id := v; locked := true;$s$),
       (17, 'read: a verb assigned',  $s$v := 1; comment := 'x'; lock := true;$s$),
       (18, 'read: column names', $s$select t.created, t."grant", t.lock, t.comment from public.t t;$s$),
       (19, 'read: a verb inside a statement', $s$select count(*) into v from public.t where t.kind = any (array[create_kind, drop_kind]);$s$),
       (20, 'not this form: update', $s$update public.t set a = 1;$s$),
       (21, 'not this form: set', $s$begin set local lock_timeout to '1s'; return true; end;$s$),
       (22, 'read: on update of a foreign key in a message', $s$v := 1; raise exception 'on update cascade; alter';$s$)) v(n, form, src)),
  'alter=true, grant=true, revoke=true, create=true, drop=true, comment on=true, refresh=true, reindex=true, '
  'lock=true, security label=true, reassign owned=true, alter after else=true, quoted name=true, after a comment=true, '
  'read: words in a comment and a message=false, read: names that begin with a verb=false, read: a verb assigned=false, '
  'read: column names=false, read: a verb inside a statement=false, not this form: update=false, not this form: set=false, '
  'read: on update of a foreign key in a message=false',
  'INV-30f control: the structure detector catches ALTER, GRANT, REVOKE, CREATE, DROP, COMMENT ON, REFRESH MATERIALIZED VIEW, REINDEX, LOCK, SECURITY LABEL and REASSIGN OWNED where a statement starts, and no read'
);

-- INV-30g. MUTATION CONTROL for the structure arm of the audit. Three planted
-- entries write no table and have none of the side effects above: one alters
-- a table in its own body, one reaches a function two calls down that
-- grants, and an allowlist-F entry creates a temporary table. Each must be
-- named. A fourth only names the forms in a comment and a message and
-- assigns variables whose names begin with the verbs; it must not be named.
-- A plpgsql body is not run when it is created, so nothing here is altered,
-- granted or created. Everything planted is removed straight after.
create function public._sec_inv_probe_granter() returns boolean
  language plpgsql security invoker set search_path = public
  as $probe$ begin grant select on public.organizations to anon; return true; end; $probe$;
create function public._sec_inv_probe_grant_relay() returns boolean
  language plpgsql security invoker set search_path = public
  as $probe$ begin return public._sec_inv_probe_granter(); end; $probe$;
create function public._sec_inv_probe_alters() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin alter table public.organizations disable row level security; return true; end; $probe$;
create function public._sec_inv_probe_reaches_grant() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin return public._sec_inv_probe_grant_relay(); end; $probe$;
create function public._sec_inv_probe_names_ddl() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$
  -- alter table public.organizations ...; grant all ... is only named here
  declare drop_count integer := 0; created boolean;
  begin drop_count := 1; created := true; return created and drop_count = 1 and 'x; drop table t; grant all' <> ''; end; $probe$;
create function ledger._sec_inv_probe_creates() returns boolean
  language plpgsql security definer set search_path = public
  as $probe$ begin create temporary table _sec_inv_probe_t (id integer); return true; end; $probe$;
revoke all on function public._sec_inv_probe_granter(), public._sec_inv_probe_grant_relay(),
  public._sec_inv_probe_alters(), public._sec_inv_probe_reaches_grant(), public._sec_inv_probe_names_ddl(),
  ledger._sec_inv_probe_creates() from public, anon;
insert into _sec_inv_auth_secdef_nogate_allow (proname, why) values
  ('_sec_inv_probe_alters',        'control probe: alters a table in its own body; deleted below'),
  ('_sec_inv_probe_reaches_grant', 'control probe: reaches a GRANT two calls down; deleted below'),
  ('_sec_inv_probe_names_ddl',     'control probe: names the forms in a comment and a message only; deleted below');
insert into _sec_inv_ledger_secdef_nogate_allow (proname, why) values
  ('_sec_inv_probe_creates', 'control probe: allowlist-F entry running CREATE; deleted below');

select is(
  (select coalesce(string_agg(v.x, ' | ' order by v.x collate "C"), '')
     from _sec_inv_allowlist_audit v where v.entry like '%\_sec\_inv\_probe\_%'),
  'allowlist-E entry _sec_inv_probe_reaches_grant reaches a function that changes structure or privileges (ALTER, GRANT, REVOKE, CREATE, DROP, COMMENT or another utility statement): public._sec_inv_probe_granter | '
  'allowlist-E entry changes structure or privileges (ALTER, GRANT, REVOKE, CREATE, DROP, COMMENT or another utility statement): public._sec_inv_probe_alters | '
  'allowlist-F entry changes structure or privileges (ALTER, GRANT, REVOKE, CREATE, DROP, COMMENT or another utility statement): ledger._sec_inv_probe_creates',
  'INV-30g control: the allowlist audit names an entry that alters, grants or creates in its own body or reaches a function that does, for allowlists E and F, and leaves an entry that only names the words alone'
);

delete from _sec_inv_auth_secdef_nogate_allow where why like 'control probe:%';
delete from _sec_inv_ledger_secdef_nogate_allow where why like 'control probe:%';
drop function public._sec_inv_probe_alters();
drop function public._sec_inv_probe_reaches_grant();
drop function public._sec_inv_probe_names_ddl();
drop function ledger._sec_inv_probe_creates();
drop function public._sec_inv_probe_grant_relay();
drop function public._sec_inv_probe_granter();

-- INV-30h. Every first-party function has a name the call walk can read: a
-- plain lower-case one (_sec_inv_unwalkable_name). The walk lower-cases the
-- names it reads in a body, so a function created under a double-quoted name
-- with a capital letter, or with a character a bare name cannot hold, would
-- be a callee the allowlist audit never follows. Offenders are named; rename
-- the function, or teach the walk the name before this is relaxed.
select is(
  (select coalesce(string_agg(u.sig, ', ' order by u.sig collate "C"), '') from _sec_inv_unwalkable_name u),
  '',
  'INV-30h: every first-party function in public and ledger has a plain lower-case name, so the call walk of the allowlist audit can follow a call to it'
);

-- INV-30i. MUTATION CONTROL for INV-30h. Three planted functions: one with
-- capital letters in public, one with a dash in ledger, and one plain name
-- that holds a digit, an underscore and a dollar sign. The first two must be
-- named and the third must not. Removed straight after.
create function public."_Sec_Inv_Probe_Mixed"() returns boolean
  language sql security invoker set search_path = public as $probe$ select true $probe$;
create function ledger."_sec_inv_probe-dash"() returns boolean
  language sql security invoker set search_path = public as $probe$ select true $probe$;
create function public._sec_inv_probe_plain_2$() returns boolean
  language sql security invoker set search_path = public as $probe$ select true $probe$;
revoke all on function public."_Sec_Inv_Probe_Mixed"(), ledger."_sec_inv_probe-dash"(),
  public._sec_inv_probe_plain_2$() from public, anon;

select is(
  (select coalesce(string_agg(u.sig, ' | ' order by u.sig collate "C"), '') from _sec_inv_unwalkable_name u),
  'ledger._sec_inv_probe-dash() | public._Sec_Inv_Probe_Mixed()',
  'INV-30i control: the name census names a first-party function whose name has a capital letter or a character a bare name cannot hold, in public and in ledger, and leaves a plain lower-case name alone'
);

drop function public."_Sec_Inv_Probe_Mixed"();
drop function ledger."_sec_inv_probe-dash"();
drop function public._sec_inv_probe_plain_2$();


-- ═══════════════════════════════════════════════════════════════════════════
-- 11. THE `ledger` SCHEMA IS SWEPT TOO (0371)
--
-- INV-25 looks at `public` only, because that is what PostgREST publishes. The
-- ledger schema is not published, but it is not private either: authenticated
-- holds USAGE and EXECUTE there, because the INVOKER public wrappers call the
-- ledger bodies as the user. A SECURITY DEFINER function in `ledger` with no
-- authorization in its body is therefore one INVOKER call away from any
-- signed-in user. 0371's ledger.apply_holding_delta is gated in its body; this
-- sweep is what keeps the next one honest.
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-31. The sweep, plus allowlist F's own audit (the view INV-26 reads: no
-- stale entry, and no entry that writes, runs EXECUTE or has a side effect,
-- reaches a function that does, or reaches a function with no first-party
-- body that allowlist K does not list). The gate must be in the CODE
-- (_sec_inv_gate_re, S49). Offenders are named in the failure output.
select is(
  (select coalesce(string_agg(x, ', ' order by x collate "C"), '') from (
     select 'ungated: ledger.' || p.proname as x
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'ledger'
        and p.prosecdef
        and p.prorettype <> 'trigger'::regtype
        and has_function_privilege('authenticated', p.oid, 'execute')
        and regexp_replace(p.prosrc, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
            !~* (select gate_re from _sec_inv_gate_re)
        and p.proname not in (select proname from _sec_inv_ledger_secdef_nogate_allow)
     union all
     select a.x from _sec_inv_allowlist_audit a where a.list = 'F') v),
  '',
  'INV-31: every authenticated-EXECUTE SECURITY DEFINER function in ledger gates in its body (in code, not a comment or a string) or is an allowlisted read-only predicate'
);

-- INV-32. VACUITY + MUTATION CONTROL for INV-31: the population is non-empty,
-- the ungated detector fires on a planted probe of the 0346 shape (in
-- ledger) and on two that name the gates only in a comment or only in a
-- string (S49), and the allowlist audit fires on a planted stale entry.
-- Counts are narrowed to the probe names so this stays truthful on a day
-- INV-31 is legitimately red for something else.
create function ledger._sec_inv_probe_ungated_ledger_secdef() returns int
  language sql
  security definer
  set search_path = public
  as $probe$ select 1 $probe$;
create function ledger._sec_inv_probe_comment_ledger_secdef() returns int
  language sql
  security definer
  set search_path = public
  as $probe$
  -- gated by the caller: auth.uid(), has_org_role, has_permission, is_org_member
  select 1
$probe$;
create function ledger._sec_inv_probe_string_ledger_secdef() returns int
  language sql
  security definer
  set search_path = public
  as $probe$ select length('auth.uid() has_org_role has_permission is_org_member') $probe$;
revoke all on function ledger._sec_inv_probe_ungated_ledger_secdef() from public, anon;
revoke all on function ledger._sec_inv_probe_comment_ledger_secdef() from public, anon;
revoke all on function ledger._sec_inv_probe_string_ledger_secdef() from public, anon;
grant execute on function ledger._sec_inv_probe_ungated_ledger_secdef() to authenticated;
grant execute on function ledger._sec_inv_probe_comment_ledger_secdef() to authenticated;
grant execute on function ledger._sec_inv_probe_string_ledger_secdef() to authenticated;
insert into _sec_inv_ledger_secdef_nogate_allow (proname, why) values
  ('_sec_inv_probe_absent_ledger_function', 'control probe: stale entry; deleted below');

select ok(
  (select count(*)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'ledger'
      and p.prosecdef
      and p.prorettype <> 'trigger'::regtype
      and has_function_privilege('authenticated', p.oid, 'execute')) >= 3
  and
  (select string_agg(p.proname, ',' order by p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'ledger'
      and p.prosecdef
      and p.prorettype <> 'trigger'::regtype
      and has_function_privilege('authenticated', p.oid, 'execute')
      and regexp_replace(p.prosrc, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
          !~* (select gate_re from _sec_inv_gate_re)
      and p.proname not in (select proname from _sec_inv_ledger_secdef_nogate_allow)
      and p.proname like '\_sec\_inv\_probe\_%')
    is not distinct from '_sec_inv_probe_comment_ledger_secdef,_sec_inv_probe_string_ledger_secdef,_sec_inv_probe_ungated_ledger_secdef'
  and
  (select count(*)::int
     from _sec_inv_allowlist_audit v
    where v.list = 'F' and v.entry = '_sec_inv_probe_absent_ledger_function'
      and v.x = 'stale allowlist-F entry: _sec_inv_probe_absent_ledger_function') = 1,
  'INV-32 control: the ledger sweep has definer functions to judge, its ungated detector fires on a planted probe and on gates named only in a comment or a string, and its allowlist audit fires on a stale entry'
);

drop function ledger._sec_inv_probe_ungated_ledger_secdef();
drop function ledger._sec_inv_probe_comment_ledger_secdef();
drop function ledger._sec_inv_probe_string_ledger_secdef();
delete from _sec_inv_ledger_secdef_nogate_allow where why like 'control probe:%';


-- ═══════════════════════════════════════════════════════════════════════════
-- 12. NO API-CALLABLE SECURITY INVOKER CODE TOUCHES item_stock_levels (0371)
--
-- item_stock_levels_select is warehouse-scoped for every role below manager.
-- A SECURITY INVOKER function that reads or writes the table runs under that
-- scope: a conditional UPDATE outside it matches 0 rows (a wrong
-- 'insufficient_stock'), an ON CONFLICT upsert raises a raw RLS violation, and
-- a sum comes up short with no error. 0331 made the rule (make every RPC read
-- of the table independent of the caller's row visibility, then narrow) and
-- 0371 finished it: ledger.adjust_stock / ledger.transfer_stock write through
-- the SECURITY DEFINER ledger.apply_holding_delta. This turns the rule into a
-- catalog property. Comments are stripped first (ledger.post_cycle_count
-- names the table in a comment only).
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-33. The sweep.
select is(
  (select coalesce(string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname, p.proname), '')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'ledger')
      and not p.prosecdef
      and has_function_privilege('authenticated', p.oid, 'execute')
      and regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g')
          ~* '\mitem_stock_levels\M'),
  '',
  'INV-33: no SECURITY INVOKER function authenticated can execute (public or ledger) references item_stock_levels'
);

-- INV-34. VACUITY + MUTATION CONTROL for INV-33, both directions: the
-- population is non-empty, a planted INVOKER reader of the table IS caught,
-- and a planted function that names the table only in a comment is NOT (the
-- comment stripping still works, which is what keeps post_cycle_count off the
-- list).
create function public._sec_inv_probe_invoker_holdings() returns bigint
  language sql
  security invoker
  set search_path = public
  as $probe$ select count(*) from public.item_stock_levels $probe$;
create function public._sec_inv_probe_invoker_comment_only() returns int
  language plpgsql
  security invoker
  set search_path = public
  as $probe$
begin
  -- names public.item_stock_levels in a comment only
  return 1;
end;
$probe$;
revoke all on function public._sec_inv_probe_invoker_holdings() from public, anon;
revoke all on function public._sec_inv_probe_invoker_comment_only() from public, anon;
grant execute on function public._sec_inv_probe_invoker_holdings() to authenticated;
grant execute on function public._sec_inv_probe_invoker_comment_only() to authenticated;

select is(
  (select coalesce(string_agg(p.proname, ', ' order by p.proname), '')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'ledger')
      and not p.prosecdef
      and has_function_privilege('authenticated', p.oid, 'execute')
      and regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g')
          ~* '\mitem_stock_levels\M'
      and p.proname in ('_sec_inv_probe_invoker_holdings', '_sec_inv_probe_invoker_comment_only'))
  || '|' ||
  ((select count(*)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'ledger')
       and not p.prosecdef
       and has_function_privilege('authenticated', p.oid, 'execute')) > 20)::text,
  '_sec_inv_probe_invoker_holdings|true',
  'INV-34 control: the INVOKER sweep has functions to judge, catches a planted reader, and ignores a comment-only mention'
);

drop function public._sec_inv_probe_invoker_holdings();
drop function public._sec_inv_probe_invoker_comment_only();


-- ═══════════════════════════════════════════════════════════════════════════
-- 13. NO FOR ALL POLICY WIDENS A WAREHOUSE-SCOPED SELECT (0371)
--
-- A permissive FOR ALL policy applies its USING clause to SELECT as well, and
-- permissive policies OR together. On a table whose SELECT policy is
-- warehouse-scoped, a FOR ALL write policy therefore hands everyone it admits
-- an unscoped read. item_stock_levels_write did exactly that for staff until
-- 0371 split it into INSERT and UPDATE policies. A table counts as
-- warehouse-scoped when a permissive SELECT policy's qual calls one of the
-- warehouse-scope helpers. Allowlist G holds the defended exceptions; an
-- entry that no longer matches the shape is stale.
-- ═══════════════════════════════════════════════════════════════════════════

-- INV-35. The sweep, plus allowlist G's stale-entry audit.
select is(
  (select coalesce(string_agg(x, ', ' order by x collate "C"), '') from (
     select 'FOR ALL on a warehouse-scoped table: ' || a.tablename || '.' || a.policyname as x
       from pg_policies a
      where a.schemaname = 'public'
        and a.cmd = 'ALL'
        and a.permissive = 'PERMISSIVE'
        and a.roles && array['authenticated', 'public', 'anon']::name[]
        and exists (
              select 1 from pg_policies s
               where s.schemaname = a.schemaname and s.tablename = a.tablename
                 and s.cmd = 'SELECT' and s.permissive = 'PERMISSIVE'
                 and s.qual ~* '(my_warehouse_ids|user_can_access_warehouse|user_can_access_inventory|rls_inv_read_|rls_exc_holding_location_ids)')
        and a.tablename not in (select relname from _sec_inv_forall_on_scoped_allow)
     union all
     select 'stale allowlist-G entry: ' || g.relname
       from _sec_inv_forall_on_scoped_allow g
      where not exists (
              select 1 from pg_policies a
               where a.schemaname = 'public' and a.tablename = g.relname
                 and a.cmd = 'ALL' and a.permissive = 'PERMISSIVE')
         or not exists (
              select 1 from pg_policies s
               where s.schemaname = 'public' and s.tablename = g.relname
                 and s.cmd = 'SELECT' and s.permissive = 'PERMISSIVE'
                 and s.qual ~* '(my_warehouse_ids|user_can_access_warehouse|user_can_access_inventory|rls_inv_read_|rls_exc_holding_location_ids)')) v),
  '',
  'INV-35: no permissive FOR ALL policy sits on a table whose SELECT is warehouse-scoped, except the allowlisted ones'
);

-- INV-36. VACUITY + MUTATION CONTROL for INV-35: the scoped population is
-- non-empty, a planted table with a warehouse-scoped SELECT and a FOR ALL write
-- policy IS caught, and a planted stale allowlist entry IS caught. Everything
-- planted is dropped straight after (and the enclosing rollback is the second
-- belt).
create table public._sec_inv_probe_scoped (id uuid primary key, organization_id uuid, warehouse_id uuid);
alter table public._sec_inv_probe_scoped enable row level security;
create policy _sec_inv_probe_scoped_select on public._sec_inv_probe_scoped for select to authenticated
  using (warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw));
create policy _sec_inv_probe_scoped_write on public._sec_inv_probe_scoped for all to authenticated
  using ((select public.has_org_role(organization_id, 'staff')));
insert into _sec_inv_forall_on_scoped_allow (relname, why) values
  ('_sec_inv_probe_absent_table', 'control probe: stale entry; deleted below');

select is(
  (select coalesce(string_agg(x, ', ' order by x collate "C"), '') from (
     select 'caught: ' || a.tablename as x
       from pg_policies a
      where a.schemaname = 'public'
        and a.cmd = 'ALL'
        and a.permissive = 'PERMISSIVE'
        and a.roles && array['authenticated', 'public', 'anon']::name[]
        and exists (
              select 1 from pg_policies s
               where s.schemaname = a.schemaname and s.tablename = a.tablename
                 and s.cmd = 'SELECT' and s.permissive = 'PERMISSIVE'
                 and s.qual ~* '(my_warehouse_ids|user_can_access_warehouse|user_can_access_inventory|rls_inv_read_|rls_exc_holding_location_ids)')
        and a.tablename not in (select relname from _sec_inv_forall_on_scoped_allow)
        and a.tablename = '_sec_inv_probe_scoped'
     union all
     select 'stale: ' || g.relname
       from _sec_inv_forall_on_scoped_allow g
      where g.relname = '_sec_inv_probe_absent_table'
        and not exists (
              select 1 from pg_policies a
               where a.schemaname = 'public' and a.tablename = g.relname
                 and a.cmd = 'ALL' and a.permissive = 'PERMISSIVE')
     union all
     select 'scoped tables: ' || (count(distinct s.tablename) >= 5)::text
       from pg_policies s
      where s.schemaname = 'public' and s.cmd = 'SELECT' and s.permissive = 'PERMISSIVE'
        and s.qual ~* '(my_warehouse_ids|user_can_access_warehouse|user_can_access_inventory|rls_inv_read_|rls_exc_holding_location_ids)') v),
  'caught: _sec_inv_probe_scoped, scoped tables: true, stale: _sec_inv_probe_absent_table',
  'INV-36 control: the FOR ALL sweep has scoped tables to judge, catches a planted FOR ALL on a scoped table, and catches a stale allowlist entry'
);

drop table public._sec_inv_probe_scoped;
delete from _sec_inv_forall_on_scoped_allow where why like 'control probe:%';


-- ═══════════════════════════════════════════════════════════════════════════
-- 14. DRAW PROVENANCE: ONE ENGINE, AND EVERY DRAW RIDES ON ITS OWN MOVEMENT
--     (0373)
--
-- ledger.apply_level_delta_for returns what a null-location draw touched;
-- the caller writes it into stock_movements.draw of the ONE row it inserts
-- next. Three things can make provenance lie without any error: a new
-- function drawing through the non-recording public.apply_level_delta
-- (INV-37); a caller that discards its draw, records another drawer, or
-- writes a stale draw into the wrong row (INV-38: a restock landing written
-- into the scrap row); and a function other than _seal planting the scope
-- cache (INV-40). INV-38 also keeps the read view read-only to every API role
-- and keeps every other function from writing draw: by naming it (d), or by
-- a whole-row write that never names it (d2-d4: an INSERT with no column
-- list, a stock_movements row populated from a record, or a stock_movements
-- row expanded with .*), or through MERGE (d5), whose INSERT and UPDATE
-- actions none of the other arms read. The stamp trigger lets any code
-- running inside a ledger transaction write any draw, so a whole-row insert
-- in a ledger body fed from caller jsonb would forge one; these arms keep
-- that shape out of the public and ledger schemas. (Dynamic SQL is out of
-- their reach, as it is for every text census here.)
--
-- The detectors are temporary views so INV-39 and INV-41 exercise the very
-- same text. Comments are stripped before matching.
-- ═══════════════════════════════════════════════════════════════════════════
create temporary view _sec_inv_ald_caller_violations as
  with src as (
    select n.nspname || '.' || p.proname as fn,
           regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g') as s
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'ledger')
  )
  select 'unlisted caller of public.apply_level_delta: ' || src.fn as x, src.fn
    from src
   where src.s ~* '(^|[^a-z0-9_.])(public\s*\.\s*)?apply_level_delta\s*\('
     and src.fn not in (select a.fn from _sec_inv_ald_caller_allow a)
  union all
  select 'stale allowlist-H entry: ' || a.fn, a.fn
    from _sec_inv_ald_caller_allow a
   where not exists (select 1 from src
                      where src.fn = a.fn
                        and src.s ~* '(^|[^a-z0-9_.])(public\s*\.\s*)?apply_level_delta\s*\(');

create temporary view _sec_inv_engine_violations as
  with src as (
    select n.nspname || '.' || p.proname as fn,
           regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g') as s,
           coalesce(p.proallargtypes, p.proargtypes::oid[]) as argtypes, p.proargnames as argnames
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'ledger')
  ),
  -- Per function, the names that hold a stock_movements row: variables
  -- declared as the rowtype (or its %rowtype), parameters of the rowtype, and
  -- FROM / JOIN / UPDATE aliases of the table; one regex alternation, or null.
  rowrefs as (
    select src.fn, src.s,
           (select string_agg(distinct regexp_replace(x.name, '\$', '\\$', 'g'), '|')
              from (select lower(m[1]) as name
                      from regexp_matches(src.s, '(?:^|[;\s(])(?!(?:from|into|join|update|table|only|truncate|lock|on|analyze|vacuum|references|using|delete|insert|exists)(?![a-z0-9_$]))"?([a-z_][a-z0-9_$]*)"?\s+(?:constant\s+)?(?:"?public"?\s*\.\s*)?"?stock_movements"?(?![a-z0-9_$])\s*(?:%\s*rowtype\s*)?(?:not\s+null\s*)?(?:;|:=|=|default(?![a-z0-9_$]))', 'gi') m
                    union all
                    select lower(m[1])
                      from regexp_matches(src.s, '(?:from|join|update)\s+(?:"?public"?\s*\.\s*)?"?stock_movements"?(?![a-z0-9_$])\s+(?:as\s+)?(?!(?:where|join|left|right|inner|full|cross|natural|on|using|group|order|limit|offset|fetch|for|union|except|intersect|returning|set|window|having|lateral|tablesample|only)(?![a-z0-9_$]))"?([a-z_][a-z0-9_$]*)"?', 'gi') m
                    union all
                    select lower(a.name)
                      from unnest(src.argtypes, src.argnames) a(typ, name)
                     where a.typ = 'public.stock_movements'::regtype and coalesce(a.name, '') <> '') x) as names
      from src
  ),
  listed as (
    select a.fn, a.rec_args, src.s
      from _sec_inv_engine_caller_allow a join src on src.fn = a.fn
  ),
  segs as (
    select l.fn, g.seg, g.ord
      from listed l
      cross join lateral regexp_split_to_table(l.s, 'v_prov\s*:=\s*ledger\s*\.\s*apply_level_delta_for\s*\(')
           with ordinality as g(seg, ord)
     where l.rec_args = 'true, v_user'
  )
  -- (a) the engine's callers are exactly the listed ones
  select 'unlisted engine caller: ' || src.fn as x, src.fn
    from src
   where src.s ~* 'apply_level_delta_for\s*\('
     and src.fn not in (select a.fn from _sec_inv_engine_caller_allow a)
  union all
  select 'stale allowlist-I entry: ' || a.fn, a.fn
    from _sec_inv_engine_caller_allow a
   where not exists (select 1 from src where src.fn = a.fn and src.s ~* 'apply_level_delta_for\s*\(')
  union all
  -- (b1) every engine call ends with the listed (record, drawer) arguments
  select 'engine call not passing ' || l.rec_args || ': ' || l.fn, l.fn
    from listed l
   where (select count(*) from regexp_matches(l.s, 'apply_level_delta_for\s*\(', 'gi'))
      <> (select count(*) from regexp_matches(l.s, 'apply_level_delta_for\s*\([^;]*,\s*'
                                                   || replace(l.rec_args, ', ', '\s*,\s*') || '\s*\)\s*;', 'gi'))
  union all
  -- (b2) a recorder assigns every call to v_prov (none discarded)
  select 'engine draw not assigned to v_prov: ' || l.fn, l.fn
    from listed l
   where l.rec_args = 'true, v_user'
     and (select count(*) from regexp_matches(l.s, 'apply_level_delta_for\s*\(', 'gi'))
      <> (select count(*) from regexp_matches(l.s, 'v_prov\s*:=\s*ledger\s*\.\s*apply_level_delta_for\s*\(', 'gi'))
  union all
  -- (b3) every assignment is followed, before the next one, by exactly one
  -- stock_movements INSERT that lists draw first and writes v_prov into it;
  -- no such INSERT precedes the first assignment; and no INSERT writes draw
  -- in any other shape.
  select 'unpaired draw: ' || s.fn || ' after assignment ' || (s.ord - 1), s.fn
    from segs s
   where (select count(*) from regexp_matches(s.seg, 'insert\s+into\s+public\.stock_movements\s*\(\s*draw\s*,[^;]*\)\s*values\s*\(\s*v_prov\s*,', 'gi'))
         <> case when s.ord = 1 then 0 else 1 end
      or (select count(*) from regexp_matches(s.seg, 'insert\s+into\s+(public\s*\.\s*)?stock_movements\s*\([^)]*\mdraw\M', 'gi'))
         <> (select count(*) from regexp_matches(s.seg, 'insert\s+into\s+public\.stock_movements\s*\(\s*draw\s*,[^;]*\)\s*values\s*\(\s*v_prov\s*,', 'gi'))
  union all
  -- (d) no other function writes draw (the stamp trigger refuses it outside
  -- a ledger transaction anyway; inside one, only the recorders may)
  select 'unlisted draw writer: ' || src.fn, src.fn
    from src
   where (src.s ~* 'insert\s+into\s+(public\s*\.\s*)?stock_movements\s*\([^)]*\mdraw\M'
          or src.s ~* 'update\s+(public\s*\.\s*)?stock_movements\s+set\s+[^;]*\mdraw\M\s*=')
     and src.fn not in (select a.fn from _sec_inv_engine_caller_allow a where a.rec_args = 'true, v_user')
  union all
  -- (d2) every INSERT into stock_movements names its columns (no exemption:
  -- the recorders name theirs), so no positional VALUES, SELECT *, (r).* or
  -- populated record can carry a draw in without naming it
  select 'insert into stock_movements without a column list: ' || src.fn, src.fn
    from src
   where (select count(*) from regexp_matches(src.s, 'insert\s+into\s+("?public"?\s*\.\s*)?"?stock_movements"?(?![a-z0-9_$])', 'gi'))
      <> (select count(*) from regexp_matches(src.s, 'insert\s+into\s+("?public"?\s*\.\s*)?"?stock_movements"?(?![a-z0-9_$])(\s+as\s+"?[a-z_][a-z0-9_$]*"?)?\s*\(\s*(?!(select|with|values|table)(?![a-z0-9_$]))"?[a-z_][a-z0-9_$]*"?\s*[,)]', 'gi'))
  union all
  -- (d3) no json/jsonb/hstore populate_record(set) over the stock_movements
  -- rowtype: the type named in its first argument, or a row variable,
  -- parameter or alias of it passed as the first argument
  select 'stock_movements row populated from a record: ' || r.fn, r.fn
    from rowrefs r
   where r.s ~* 'populate_record(set)?\s*\(\s*[^,;]*?("?public"?\s*\.\s*)?"?stock_movements"?(?![a-z0-9_$])'
      or (r.names is not null
          and r.s ~* ('populate_record(set)?\s*\(\s*\(?\s*"?(' || r.names || ')"?\s*\)?\s*,'))
  union all
  -- (d4) no .* over the stock_movements rowtype: the table itself, a value
  -- cast to it, or a row variable, parameter or alias of it
  select 'stock_movements row expanded with .*: ' || r.fn, r.fn
    from rowrefs r
   where r.s ~* '("?public"?\s*\.\s*)?"?stock_movements"?\s*\.\s*\*'
      or r.s ~* '(::\s*("?public"?\s*\.\s*)?"?stock_movements"?|\mas\s+("?public"?\s*\.\s*)?"?stock_movements"?\s*\))\s*\)\s*\.\s*\*'
      or (r.names is not null
          and r.s ~* ('(^|[^a-z0-9_$."])"?(' || r.names || ')"?\s*\)?\s*\.\s*\*'))
  union all
  -- (d5) no MERGE into stock_movements at all (no exemption: the recorders
  -- insert with a column list, and MERGE's WHEN NOT MATCHED THEN INSERT /
  -- WHEN MATCHED THEN UPDATE actions name no table, so arms d and d2 never
  -- see them)
  select 'merge into stock_movements: ' || src.fn, src.fn
    from src
   where src.s ~* 'merge\s+into\s+("?public"?\s*\.\s*)?"?stock_movements"?(?![a-z0-9_$])'
  union all
  -- (c) no API role can write the read view, and PUBLIC holds nothing on it
  select 'write privilege on stock_movement_holdings: ' || r.r || ' ' || pv.p, 'public.stock_movement_holdings'
    from unnest(array['anon', 'authenticated', 'service_role']) as r(r),
         unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) as pv(p)
   where has_table_privilege(r.r, 'public.stock_movement_holdings', pv.p)
      or (pv.p in ('INSERT', 'UPDATE', 'REFERENCES')
          and has_any_column_privilege(r.r, 'public.stock_movement_holdings', pv.p))
  union all
  select 'PUBLIC grant on stock_movement_holdings: ' || a.privilege_type, 'public.stock_movement_holdings'
    from pg_class c, aclexplode(c.relacl) a
   where c.oid = 'public.stock_movement_holdings'::regclass and a.grantee = 0;

-- The scope cache (stockpilot.draw_scope) is trusted like the ledger flag:
-- only set_config inside the same transaction can plant it. Its writers are
-- exactly ledger._seal and the forget trigger function.
create temporary view _sec_inv_draw_scope_writers as
  select n.nspname || '.' || p.proname as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'storage', 'graphql_public', 'ledger', 'extensions')
     and p.prosrc ~* '(set_config|set\s+(local\s+)?)[^;]*stockpilot\.draw_scope';

-- INV-37. No unlisted function draws through the non-recording wrapper.
select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '') from _sec_inv_ald_caller_violations v),
  '',
  'INV-37: every function that still calls the non-recording public.apply_level_delta is allowlisted with a reason (0373)'
);

-- INV-38. The engine's callers are the listed ones with their listed
-- arguments; every recorded draw is assigned and written into exactly the
-- next movement row; nothing else writes draw, by name, by a whole-row
-- write (an INSERT with no column list, a populated or .*-expanded
-- stock_movements row) or by a MERGE; no API role can write the view.
select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '') from _sec_inv_engine_violations v),
  '',
  'INV-38: every draw-engine caller writes its own draw, for its own drawer, into exactly the movement row it inserts next; nothing else writes draw, by name, by a whole-row write (no column list, populate_record, .*) or by MERGE; no API role can write stock_movement_holdings (0373)'
);

-- INV-39. VACUITY + MUTATION CONTROL for INV-37 and INV-38: the populations
-- are non-empty, and each detector fires on a planted probe:
--   * a new function calling public.apply_level_delta (INV-37), and a stale
--     allowlist-H entry;
--   * an unlisted engine caller (INV-38a);
--   * a listed recorder that writes a stale draw before any call, records
--     another drawer (auth.uid() instead of v_user), and discards a draw
--     (INV-38b1-b3);
--   * an unlisted function writing draw (INV-38d);
--   * an INSERT into stock_movements with no column list (INV-38d2), a
--     jsonb_populate_record over the stock_movements rowtype (INV-38d3), a
--     (row).* over a stock_movements row variable (INV-38d4) and a MERGE
--     whose INSERT action names draw (INV-38d5), each planted alone so each
--     arm is shown to fire by itself;
--   * INSERT granted to authenticated on the view (INV-38c).
-- Everything planted is removed straight after (and the enclosing rollback
-- is the second belt).
create function public._sec_inv_probe_ald_caller() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform public.apply_level_delta(null, 0); end; $probe$;
revoke all on function public._sec_inv_probe_ald_caller() from public, anon;
create function ledger._sec_inv_probe_engine_unlisted() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform ledger.apply_level_delta_for(null, 0, 'placed', false, null); end; $probe$;
revoke all on function ledger._sec_inv_probe_engine_unlisted() from public, anon;
create function ledger._sec_inv_probe_engine_unpaired() returns void
  language plpgsql security invoker set search_path = public
  as $probe$
declare
  v_prov public.stock_draw;
  v_user uuid;
begin
  -- a stale draw written before any call,
  insert into public.stock_movements (draw, organization_id, item_id, movement_type, quantity_change,
                                      previous_quantity, new_quantity)
  values (v_prov, null, null, 'adjust', 0, 0, 0);
  -- then a call for another drawer, with nothing written after it,
  v_prov := ledger.apply_level_delta_for(null, 0, 'placed', true, auth.uid());
  -- and a draw thrown away.
  perform ledger.apply_level_delta_for(null, 0, 'placed', true, v_user);
end;
$probe$;
revoke all on function ledger._sec_inv_probe_engine_unpaired() from public, anon;
create function public._sec_inv_probe_draw_writer() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin update public.stock_movements set draw = null where false; end; $probe$;
revoke all on function public._sec_inv_probe_draw_writer() from public, anon;
create function ledger._sec_inv_probe_insert_no_list() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin insert into public.stock_movements select * from public.stock_movements where false; end; $probe$;
revoke all on function ledger._sec_inv_probe_insert_no_list() from public, anon;
create function ledger._sec_inv_probe_populate(p jsonb) returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform jsonb_populate_record(null::public.stock_movements, p); end; $probe$;
revoke all on function ledger._sec_inv_probe_populate(jsonb) from public, anon;
create function public._sec_inv_probe_row_star() returns void
  language plpgsql security invoker set search_path = public
  as $probe$
declare
  v_row public.stock_movements;
begin
  perform (v_row).*;
end;
$probe$;
revoke all on function public._sec_inv_probe_row_star() from public, anon;
create function ledger._sec_inv_probe_merge(p public.stock_draw) returns void
  language plpgsql security invoker set search_path = public
  as $probe$
begin
  merge into public.stock_movements m
  using (select 1) s on false
  when not matched then insert (draw, organization_id) values (p, null);
end;
$probe$;
revoke all on function ledger._sec_inv_probe_merge(public.stock_draw) from public, anon;
insert into _sec_inv_ald_caller_allow (fn, why) values
  ('ledger._sec_inv_probe_absent_function', 'control probe: stale entry; deleted below');
insert into _sec_inv_engine_caller_allow (fn, rec_args, why) values
  ('ledger._sec_inv_probe_engine_unpaired', 'true, v_user', 'control probe: listed but unpaired; deleted below');
grant insert on table public.stock_movement_holdings to authenticated;

select is(
  (select string_agg(x, ' | ' order by x collate "C") from (
     select v.x from _sec_inv_ald_caller_violations v
      where v.fn in ('public._sec_inv_probe_ald_caller', 'ledger._sec_inv_probe_absent_function')
     union all
     select v.x from _sec_inv_engine_violations v
      where v.fn in ('ledger._sec_inv_probe_engine_unlisted', 'ledger._sec_inv_probe_engine_unpaired',
                     'public._sec_inv_probe_draw_writer', 'ledger._sec_inv_probe_insert_no_list',
                     'ledger._sec_inv_probe_populate', 'public._sec_inv_probe_row_star',
                     'ledger._sec_inv_probe_merge')
         or v.x like 'write privilege on stock_movement_holdings: authenticated INSERT'
     union all
     select 'populations: ' || (
       (select count(*) from _sec_inv_engine_caller_allow) >= 5
       and (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname in ('public', 'ledger') and p.prosrc ~* 'apply_level_delta') >= 6)::text) q),
  'engine call not passing true, v_user: ledger._sec_inv_probe_engine_unpaired | engine draw not assigned to v_prov: ledger._sec_inv_probe_engine_unpaired | insert into stock_movements without a column list: ledger._sec_inv_probe_insert_no_list | merge into stock_movements: ledger._sec_inv_probe_merge | populations: true | stale allowlist-H entry: ledger._sec_inv_probe_absent_function | stock_movements row expanded with .*: public._sec_inv_probe_row_star | stock_movements row populated from a record: ledger._sec_inv_probe_populate | unlisted caller of public.apply_level_delta: public._sec_inv_probe_ald_caller | unlisted draw writer: public._sec_inv_probe_draw_writer | unlisted engine caller: ledger._sec_inv_probe_engine_unlisted | unpaired draw: ledger._sec_inv_probe_engine_unpaired after assignment 0 | unpaired draw: ledger._sec_inv_probe_engine_unpaired after assignment 1 | write privilege on stock_movement_holdings: authenticated INSERT',
  'INV-39 control: the provenance detectors have callers to judge and fire on a planted wrapper caller, a stale entry, an unlisted engine caller, a stale draw, another drawer, a discarded draw, an unlisted draw writer, an INSERT with no column list, a populated stock_movements row, a .*-expanded stock_movements row, a MERGE into stock_movements and a write grant'
);

revoke insert on table public.stock_movement_holdings from authenticated;
drop function public._sec_inv_probe_ald_caller();
drop function ledger._sec_inv_probe_engine_unlisted();
drop function ledger._sec_inv_probe_engine_unpaired();
drop function public._sec_inv_probe_draw_writer();
drop function ledger._sec_inv_probe_insert_no_list();
drop function ledger._sec_inv_probe_populate(jsonb);
drop function public._sec_inv_probe_row_star();
drop function ledger._sec_inv_probe_merge(public.stock_draw);
delete from _sec_inv_ald_caller_allow where why like 'control probe:%';
delete from _sec_inv_engine_caller_allow where why like 'control probe:%';

-- INV-40. Exactly _seal and the forget trigger function write the scope
-- cache.
select is(
  array(select w.fn from _sec_inv_draw_scope_writers w order by 1),
  array['ledger._seal', 'ledger.tg_forget_draw_scope'],
  'INV-40: only ledger._seal and ledger.tg_forget_draw_scope write stockpilot.draw_scope (0373)'
);

-- INV-41. MUTATION CONTROL for INV-40: a planted writer is seen.
create function public._sec_inv_probe_draw_scope() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config('stockpilot.draw_scope', '', true); end; $probe$;
revoke all on function public._sec_inv_probe_draw_scope() from public, anon;
select is(
  array(select w.fn from _sec_inv_draw_scope_writers w order by 1),
  array['ledger._seal', 'ledger.tg_forget_draw_scope', 'public._sec_inv_probe_draw_scope'],
  'INV-41 control: the scope-cache census sees a planted writer'
);
drop function public._sec_inv_probe_draw_scope();


-- ═══════════════════════════════════════════════════════════════════════════
-- 15. WHO MAY SET AN IDENTITY SETTING OR RAISE A TRANSACTION FLAG (T24)
--
-- The setting censuses above and in the per-migration tests (0359 tests 17
-- and 18, 0391 G5, 0397 A1b, INV-40) cover the stockpilot.* flags. This one
-- covers the settings that say who the caller is: request.jwt.* (auth.uid()
-- reads request.jwt.claim.sub and request.jwt.claims), role and
-- session_authorization, set through set_config, through a SET or RESET
-- statement, or through the function's own SET clause (pg_proc.proconfig).
-- Every function in public, ledger, storage, graphql_public and gate that sets one
-- is on allowlist L with its reason, and none of them is executable by anon
-- or authenticated. Extension members are not judged. The second census
-- holds every stockpilot.* flag and every function that raises it (allowlist
-- M), read the same three ways. Both read a set_config name out of one
-- quoted literal, so a third census (INV-40d) refuses a set_config call
-- whose first argument is anything else: every name is then one the first
-- two read whole. (0359 test 18 refuses a first argument that does not
-- start with a quote; INV-40d also refuses one that starts with a quote and
-- goes on.)
-- ═══════════════════════════════════════════════════════════════════════════

create temporary view _sec_inv_identity_setters as
  with setters as (
    select f.oid, f.sig
      from _sec_inv_fn_scope f
     where f.nspname in ('public', 'ledger', 'storage', 'graphql_public', 'gate') and not f.ext
       and (f.c ~* (select re from _sec_inv_identity_set_re)
            or exists (select 1 from unnest(f.config) k
                        where k ~* (select cfg from _sec_inv_identity_set_re)))),
  l as (select a.sig, to_regprocedure(a.sig) as oid from _sec_inv_identity_setter_allow a)
  select 'unlisted identity setter: ' || s.sig as x, s.sig
    from setters s
   where s.oid not in (select l.oid from l where l.oid is not null)
  union all
  select 'stale allowlist-L entry (no such function, or it sets no identity setting now): ' || l.sig, l.sig
    from l
   where not exists (select 1 from setters s where s.oid = l.oid)
  union all
  select 'allowlist-L entry that anon or authenticated may execute: ' || l.sig, l.sig
    from l join setters s on s.oid = l.oid
   where has_function_privilege('anon', s.oid, 'execute')
      or has_function_privilege('authenticated', s.oid, 'execute');

-- INV-40b. The census. Offenders are named.
select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '') from _sec_inv_identity_setters v),
  '',
  'INV-40b: every function that sets request.jwt.*, role or session_authorization, in its body or through its own SET clause, is on allowlist L, and none of them is executable by anon or authenticated'
);

-- INV-41b. MUTATION CONTROL for INV-40b. Planted: a function in public that
-- sets request.jwt.claims through set_config and a ledger function that runs
-- SET LOCAL ROLE, neither listed; allowlist-L rows for a missing function,
-- for one that sets no identity setting (ledger.active()) and for a planted
-- setter authenticated may execute. Each must be named. A sixth function
-- only reads the setting and names set_config in a comment; it must not be
-- named. Six more unlisted setters, one per way of writing it, must each be
-- named: a function whose own SET clause names role (its body sets
-- nothing), set_config called under a schema-qualified, double-quoted name,
-- set_config straight after a comment with no space between, SET LOCAL
-- session_authorization (the setting's own name, with the underscore), SET
-- LOCAL "role" in double quotes, and set_config on the same line as a
-- comment that a carriage return has ended (that body is built with
-- format(), so that this file holds no bare carriage return). Everything
-- planted is removed straight after.
create function public._sec_inv_probe_role_clause() returns int
  language sql security invoker set search_path = public set role = 'authenticated'
  as $probe$ select 1 $probe$;
create function public._sec_inv_probe_quoted_call() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform pg_catalog."set_config"('request.jwt.claims', '{}', true); end; $probe$;
create function ledger._sec_inv_probe_after_comment() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform/**/set_config('role', 'authenticated', true); end; $probe$;
create function public._sec_inv_probe_sets_session_authorization() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin set local session_authorization to 'authenticated'; end; $probe$;
create function public._sec_inv_probe_sets_quoted_role() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin set local "role" to 'authenticated'; end; $probe$;
do $do$
begin
  execute format(
    'create function public._sec_inv_probe_cr_comment() returns void language plpgsql security invoker set search_path = public as %L',
    E'begin -- a comment\rperform set_config(''role'', ''authenticated'', true); end;');
end $do$;
revoke all on function public._sec_inv_probe_role_clause(), public._sec_inv_probe_quoted_call(),
  ledger._sec_inv_probe_after_comment(), public._sec_inv_probe_sets_session_authorization(),
  public._sec_inv_probe_sets_quoted_role(), public._sec_inv_probe_cr_comment() from public, anon;
create function public._sec_inv_probe_sets_claims() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config('request.jwt.claims', '{}', true); end; $probe$;
create function ledger._sec_inv_probe_sets_role() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin set local role authenticated; end; $probe$;
create function public._sec_inv_probe_listed_setter() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config('request.jwt.claim.sub', '', true); end; $probe$;
create function public._sec_inv_probe_reads_claims() returns text
  language plpgsql security invoker set search_path = public
  as $probe$
  -- set_config('request.jwt.claims', ...) is only named here
  begin return current_setting('request.jwt.claims', true); end; $probe$;
revoke all on function public._sec_inv_probe_sets_claims(), ledger._sec_inv_probe_sets_role(),
  public._sec_inv_probe_listed_setter(), public._sec_inv_probe_reads_claims() from public, anon;
grant execute on function public._sec_inv_probe_listed_setter() to authenticated;
insert into _sec_inv_identity_setter_allow (sig, why) values
  ('public._sec_inv_probe_absent()',        'control probe: stale, no such function; deleted below'),
  ('ledger.active()',                       'control probe: stale, it sets no identity setting; deleted below'),
  ('public._sec_inv_probe_listed_setter()', 'control probe: listed, and authenticated may execute it; deleted below');

select is(
  (select coalesce(string_agg(v.x, ' | ' order by v.x collate "C"), '')
     from _sec_inv_identity_setters v
    where v.sig like '%\_sec\_inv\_probe\_%' or v.sig = 'ledger.active()'),
  'allowlist-L entry that anon or authenticated may execute: public._sec_inv_probe_listed_setter() | '
  'stale allowlist-L entry (no such function, or it sets no identity setting now): ledger.active() | '
  'stale allowlist-L entry (no such function, or it sets no identity setting now): public._sec_inv_probe_absent() | '
  'unlisted identity setter: ledger._sec_inv_probe_after_comment() | '
  'unlisted identity setter: ledger._sec_inv_probe_sets_role() | '
  'unlisted identity setter: public._sec_inv_probe_cr_comment() | '
  'unlisted identity setter: public._sec_inv_probe_quoted_call() | '
  'unlisted identity setter: public._sec_inv_probe_role_clause() | '
  'unlisted identity setter: public._sec_inv_probe_sets_claims() | '
  'unlisted identity setter: public._sec_inv_probe_sets_quoted_role() | '
  'unlisted identity setter: public._sec_inv_probe_sets_session_authorization()',
  'INV-41b control: the identity-setting census names an unlisted set_config (bare, double-quoted, straight after a comment, or after a comment ended by a carriage return), an unlisted SET of role or session_authorization (bare or double-quoted) and an unlisted SET role clause, a missing, a non-setting and an API-executable allowlist-L entry, and leaves a setting read alone'
);

delete from _sec_inv_identity_setter_allow where why like 'control probe:%';
drop function public._sec_inv_probe_role_clause();
drop function public._sec_inv_probe_quoted_call();
drop function ledger._sec_inv_probe_after_comment();
drop function public._sec_inv_probe_sets_session_authorization();
drop function public._sec_inv_probe_sets_quoted_role();
drop function public._sec_inv_probe_cr_comment();
drop function public._sec_inv_probe_sets_claims();
drop function ledger._sec_inv_probe_sets_role();
drop function public._sec_inv_probe_listed_setter();
drop function public._sec_inv_probe_reads_claims();

-- The flag census (T24): every (flag, function) pair found in a function
-- body or in a function's own SET clause in the same four schemas, against
-- allowlist M.
create temporary view _sec_inv_flag_setters as
  with found as (
    select distinct lower(m[1]) as flag, f.fn
      from _sec_inv_fn_scope f
      cross join lateral regexp_matches(f.c, (select re from _sec_inv_flag_set_re), 'gi') m
     where f.nspname in ('public', 'ledger', 'storage', 'graphql_public', 'gate') and not f.ext
    union
    select lower((regexp_match(k, (select cfg from _sec_inv_flag_set_re), 'i'))[1]), f.fn
      from _sec_inv_fn_scope f
      cross join lateral unnest(f.config) k
     where f.nspname in ('public', 'ledger', 'storage', 'graphql_public', 'gate') and not f.ext
       and k ~* (select cfg from _sec_inv_flag_set_re))
  select 'unlisted flag setter: ' || d.flag || ' <- ' || d.fn as x, d.flag, d.fn
    from found d
   where not exists (select 1 from _sec_inv_flag_setter_allow a where a.flag = d.flag and a.fn = d.fn)
  union all
  select 'stale allowlist-M entry (the function is gone, or does not set the flag): ' || a.flag || ' <- ' || a.fn, a.flag, a.fn
    from _sec_inv_flag_setter_allow a
   where not exists (select 1 from found d where d.flag = a.flag and d.fn = a.fn);

-- INV-40c. The census. Offenders are named.
select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '') from _sec_inv_flag_setters v),
  '',
  'INV-40c: every function that sets a stockpilot.* transaction flag, in its body or through its own SET clause, is on allowlist M for that flag, and allowlist M has no stale entry'
);

-- INV-41c. MUTATION CONTROL for INV-40c. Planted: a function that raises a
-- listed flag through set_config, one that sets a new flag with SET LOCAL,
-- and one that finishes the flag's name at run time, none of them listed;
-- and allowlist-M rows for a missing function and for one that sets no flag
-- (ledger.active). Each must be named. A sixth function only reads a flag
-- and names set_config in a comment; it must not be named. Three more
-- unlisted setters must each be named, with the name each one really sets:
-- set_config called under a schema-qualified, double-quoted name, SET LOCAL
-- with a comment straight after SET, and a flag whose name has a third
-- part (stockpilot.add_lines.more is not stockpilot.add_lines). Everything
-- planted is removed straight after.
create function public._sec_inv_probe_flag_quoted_call() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform pg_catalog."set_config"('stockpilot.add_lines', '1', true); end; $probe$;
create function public._sec_inv_probe_flag_after_comment() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin set/**/local stockpilot.add_lines to '1'; end; $probe$;
create function public._sec_inv_probe_longer_flag() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config('stockpilot.add_lines.more', '1', true); end; $probe$;
revoke all on function public._sec_inv_probe_flag_quoted_call(), public._sec_inv_probe_flag_after_comment(),
  public._sec_inv_probe_longer_flag() from public, anon;
create function public._sec_inv_probe_raises_flag() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config('stockpilot.add_lines', '1', true); end; $probe$;
create function ledger._sec_inv_probe_new_flag() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin set local stockpilot._sec_inv_probe to 'on'; end; $probe$;
create function public._sec_inv_probe_built_flag() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config('stockpilot.' || 'add_lines', '1', true); end; $probe$;
create function public._sec_inv_probe_reads_flag() returns text
  language plpgsql security invoker set search_path = public
  as $probe$
  -- set_config('stockpilot.add_lines', ...) is only named here
  begin return current_setting('stockpilot.add_lines', true); end; $probe$;
revoke all on function public._sec_inv_probe_raises_flag(), ledger._sec_inv_probe_new_flag(),
  public._sec_inv_probe_built_flag(), public._sec_inv_probe_reads_flag() from public, anon;
insert into _sec_inv_flag_setter_allow (flag, fn, why) values
  ('stockpilot.ledger',    'public._sec_inv_probe_absent', 'control probe: stale, no such function; deleted below'),
  ('stockpilot.add_lines', 'ledger.active',                'control probe: stale, it sets no flag; deleted below');

select is(
  (select coalesce(string_agg(v.x, ' | ' order by v.x collate "C"), '')
     from _sec_inv_flag_setters v
    where v.fn like '%\_sec\_inv\_probe\_%' or v.fn = 'ledger.active'),
  'stale allowlist-M entry (the function is gone, or does not set the flag): stockpilot.add_lines <- ledger.active | '
  'stale allowlist-M entry (the function is gone, or does not set the flag): stockpilot.ledger <- public._sec_inv_probe_absent | '
  'unlisted flag setter: stockpilot. <- public._sec_inv_probe_built_flag | '
  'unlisted flag setter: stockpilot._sec_inv_probe <- ledger._sec_inv_probe_new_flag | '
  'unlisted flag setter: stockpilot.add_lines <- public._sec_inv_probe_flag_after_comment | '
  'unlisted flag setter: stockpilot.add_lines <- public._sec_inv_probe_flag_quoted_call | '
  'unlisted flag setter: stockpilot.add_lines <- public._sec_inv_probe_raises_flag | '
  'unlisted flag setter: stockpilot.add_lines.more <- public._sec_inv_probe_longer_flag',
  'INV-41c control: the flag census names an unlisted set_config (bare or double-quoted), an unlisted SET LOCAL (of a new flag, and with a comment inside it), a name finished at run time and a name with a third part, a missing and a non-setting allowlist-M entry, and leaves a flag read alone'
);

delete from _sec_inv_flag_setter_allow where why like 'control probe:%';
drop function public._sec_inv_probe_flag_quoted_call();
drop function public._sec_inv_probe_flag_after_comment();
drop function public._sec_inv_probe_longer_flag();
drop function public._sec_inv_probe_raises_flag();
drop function ledger._sec_inv_probe_new_flag();
drop function public._sec_inv_probe_built_flag();
drop function public._sec_inv_probe_reads_flag();

-- The setting-name census: the two censuses above read a setting's name out
-- of one quoted literal, so every set_config call in the same four schemas
-- has to pass its name that way. Per function, the calls that pass one
-- quoted literal as the name against all its calls, counted on the code
-- skeleton.
create temporary view _sec_inv_setting_names as
  select 'set_config call whose name is not one quoted literal (' || t.n_lit || ' of ' || t.n_all
           || ' calls pass one): ' || f.sig as x, f.sig
    from _sec_inv_fn_scope f
    cross join lateral (
      select (select count(*) from regexp_matches(f.s, r.any_re, 'gi')) as n_all,
             (select count(*) from regexp_matches(f.s, r.literal_re, 'gi')) as n_lit
        from _sec_inv_setting_call_re r) t
   where f.nspname in ('public', 'ledger', 'storage', 'graphql_public', 'gate') and not f.ext
     and t.n_all <> t.n_lit;

-- INV-40d. The census. Offenders are named.
select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '') from _sec_inv_setting_names v),
  '',
  'INV-40d: every set_config call in public, ledger, storage, graphql_public and gate names its setting with one quoted literal'
);

-- INV-41d. VACUITY + MUTATION CONTROL for INV-40d. The census has calls to
-- judge, and six planted functions must each be named: a name joined from
-- two literals (an identity setting, and a flag), a literal continued on the
-- next line, an E'' string, a variable, and a function with one good call
-- and one whose name is a format() call. A seventh passes one quoted
-- literal, under a schema-qualified, double-quoted set_config with comments
-- around the name, and names set_config in a comment and in its value; it
-- must not be named. Everything planted is removed straight after.
create function public._sec_inv_probe_name_joined() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config('request.' || 'jwt.claim.sub', '', true); end; $probe$;
create function public._sec_inv_probe_flag_joined() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config('stock' || 'pilot.ledger', '1', true); end; $probe$;
create function public._sec_inv_probe_name_continued() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config('request.jwt'
    '.claim.sub', '', true); end; $probe$;
create function public._sec_inv_probe_name_estring() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config(E'request.jwt.claim.sub', '', true); end; $probe$;
create function public._sec_inv_probe_name_variable(p_name text) returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin perform set_config(p_name, '1', true); end; $probe$;
create function public._sec_inv_probe_name_mixed() returns void
  language plpgsql security invoker set search_path = public
  as $probe$ begin
    perform set_config('sec_inv.probe', '1', true);
    perform set_config(format('%s', 'sec_inv.probe'), '1', true);
  end; $probe$;
create function ledger._sec_inv_probe_name_literal() returns void
  language plpgsql security invoker set search_path = public
  as $probe$
  -- set_config(p_name, ...) is only named here
  begin
    perform/**/pg_catalog."set_config"(/* the name */ 'sec_inv.probe' /* then the value */, 'set_config(x, 1)', true);
  end; $probe$;
revoke all on function public._sec_inv_probe_name_joined(), public._sec_inv_probe_flag_joined(),
  public._sec_inv_probe_name_continued(), public._sec_inv_probe_name_estring(),
  public._sec_inv_probe_name_variable(text), public._sec_inv_probe_name_mixed(),
  ledger._sec_inv_probe_name_literal() from public, anon;

select is(
  (select coalesce(string_agg(v.x, ' | ' order by v.x collate "C"), '')
     from _sec_inv_setting_names v where v.sig like '%\_sec\_inv\_probe\_%')
  || ' | calls to judge: ' ||
  ((select count(*) from _sec_inv_fn_scope f
     where f.nspname in ('public', 'ledger', 'storage', 'graphql_public') and not f.ext
       and f.proname not like '\_sec\_inv\_probe\_%'
       and f.s ~* (select any_re from _sec_inv_setting_call_re)) > 5)::text,
  'set_config call whose name is not one quoted literal (0 of 1 calls pass one): public._sec_inv_probe_flag_joined() | '
  'set_config call whose name is not one quoted literal (0 of 1 calls pass one): public._sec_inv_probe_name_continued() | '
  'set_config call whose name is not one quoted literal (0 of 1 calls pass one): public._sec_inv_probe_name_estring() | '
  'set_config call whose name is not one quoted literal (0 of 1 calls pass one): public._sec_inv_probe_name_joined() | '
  'set_config call whose name is not one quoted literal (0 of 1 calls pass one): public._sec_inv_probe_name_variable(text) | '
  'set_config call whose name is not one quoted literal (1 of 2 calls pass one): public._sec_inv_probe_name_mixed()'
  ' | calls to judge: true',
  'INV-41d control: the setting-name census has set_config calls to judge, names a name joined from two literals, continued on the next line, written as an E string, held in a variable or built by a call, and leaves a call that passes one quoted literal alone'
);

drop function public._sec_inv_probe_name_joined();
drop function public._sec_inv_probe_flag_joined();
drop function public._sec_inv_probe_name_continued();
drop function public._sec_inv_probe_name_estring();
drop function public._sec_inv_probe_name_variable(text);
drop function public._sec_inv_probe_name_mixed();
drop function ledger._sec_inv_probe_name_literal();

-- INV-41e. VACUITY + MUTATION CONTROL for the SET-clause forms INV-40b and
-- INV-40c read, one probe per form, on the text pg_proc.proconfig holds for
-- an entry ("name=value"). INV-41b plants a function with a SET role clause
-- and so proves the reading itself; the role these tests run as may not
-- create a function with a session_authorization, request.jwt.* or
-- stockpilot.* SET clause, so those forms are proved here. The last four
-- must be neither: the SET clauses first-party functions carry today, and
-- one more ordinary setting.
select is(
  (select string_agg(v.cfg || ' -> ' ||
                     case when v.cfg ~* (select cfg from _sec_inv_identity_set_re) then 'identity'
                          else coalesce('flag ' || lower((regexp_match(v.cfg, (select cfg from _sec_inv_flag_set_re), 'i'))[1]),
                                        'neither') end,
                     ', ' order by v.n)
     from (values
       (1, 'role=service_role'),
       (2, 'session_authorization=service_role'),
       (3, 'request.jwt.claim.sub=00000000-0000-0000-0000-000000000000'),
       (4, 'request.jwt.claims={}'),
       (5, 'stockpilot.derived_write=on'),
       (6, 'Stockpilot.Ledger=1'),
       (7, 'search_path=public, pg_temp'),
       (8, 'lock_timeout=5s'),
       (9, 'plan_cache_mode=force_custom_plan'),
       (10, 'row_security=off')) v(n, cfg)),
  'role=service_role -> identity, session_authorization=service_role -> identity, '
  'request.jwt.claim.sub=00000000-0000-0000-0000-000000000000 -> identity, request.jwt.claims={} -> identity, '
  'stockpilot.derived_write=on -> flag stockpilot.derived_write, Stockpilot.Ledger=1 -> flag stockpilot.ledger, '
  'search_path=public, pg_temp -> neither, lock_timeout=5s -> neither, plan_cache_mode=force_custom_plan -> neither, '
  'row_security=off -> neither',
  'INV-41e control: the SET-clause forms name role, session_authorization, request.jwt.* and a stockpilot.* flag, and no other setting'
);

-- INV-43. The two subject gates are asked about the caller only (S53).
-- public.user_can_access_warehouse and public.user_can_access_inventory
-- answer false when the person they are asked about is not the caller
-- (unless the caller is an admin of the warehouse's organization or the
-- service role), so code that asks them about anyone else silently gets
-- false: a missed notice or a refused assignment. Every call in every
-- first-party function body (any schema but the system ones) and every
-- policy must pass the caller: auth.uid() in any wrapping, or a variable the
-- same body declares once, as `<name> uuid := auth.uid()`, and never assigns
-- again (no `:=`, no `<name> = ...` statement, no INTO, no FOR or FOREACH
-- loop over it, no second declaration of the name in a nested block).
-- Read from text, so it fails closed: a form it cannot tell apart (a
-- `<name> = ...` inside a SQL CASE, a declaration-like phrase) counts as not
-- the caller, and the call must then move to a twin or into allowlist N.
-- Code that asks about another member calls the definer-only twins,
-- public._subject_can_access_warehouse and _subject_can_access_inventory.
-- Read from the code skeleton (_sec_inv_strip_re), so a call in a comment or
-- a string does not count. Allowlist N holds (function, argument, why) for a
-- caller that passes something else that is always the caller; it is empty
-- today, and a stale entry is named. Offenders are named.
create temporary table _sec_inv_subject_gate_allow (fn text not null, arg text not null, why text not null,
                                                    primary key (fn, arg));
create temporary view _sec_inv_subject_gate_calls as
  with src as (
    select n.nspname || '.' || p.proname || '('
           || array_to_string(array(select format_type(t.typ, null)
                                      from unnest(p.proargtypes::oid[]) with ordinality t(typ, o) order by t.o), ',')
           || ')' as fn,
           regexp_replace(p.prosrc, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g') as sk
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('pg_catalog', 'information_schema')
       and p.prolang in (select l.oid from pg_language l where l.lanname in ('sql', 'plpgsql'))
       and not exists (select 1 from pg_depend d
                        where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     union all
    select 'policy ' || pl.schemaname || '.' || pl.tablename || '.' || pl.policyname,
           coalesce(pl.qual, '') || ' ' || coalesce(pl.with_check, '')
      from pg_policies pl
  ),
  calls as (
    select s.fn, s.sk, btrim(m[2]) as arg
      from src s, regexp_matches(s.sk, '\muser_can_access_(warehouse|inventory)\s*\(\s*([^,]*?)\s*,', 'g') m
  )
  select c.fn, c.arg
    from calls c
   where c.arg !~* '^\(?\s*(select\s+)?auth\.uid\(\)(\s+as\s+uid)?\s*\)?$'
     and not (c.arg ~ '^[a-z_][a-z0-9_]*$'
              and c.sk ~* ('\m' || c.arg || '\s+uuid\s*:=\s*auth\.uid\(\)\s*;')
              and c.sk !~* ('\m' || c.arg || '\s*:=')
              and c.sk !~* ('\minto\s+(strict\s+)?([a-z0-9_.]+\s*,\s*)*' || c.arg || '\M')
              and c.sk !~* ('\mfor(each)?\s+([a-z0-9_.]+\s*,\s*)*' || c.arg || '\M')
              and c.sk !~* ('(;|\mbegin|\mthen|\melse|\mloop|>>)\s*' || c.arg || '\s*=[^=>]')
              and (select count(*) from regexp_matches(c.sk,
                     '\m' || c.arg || '\s+(constant\s+)?(?!(is|and|or|not|in|then|into|from|as|loop|else|end)\M)'
                     || '[a-z_][a-z0-9_.]*(\s*%\s*(row)?type)?(\s+not\s+null)?\s*(;|:=|=[^=]|\mdefault\M)', 'gi')) = 1);

select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '')
     from (
       select distinct c.fn || ' passes ' || c.arg as x
         from _sec_inv_subject_gate_calls c
        where not exists (select 1 from _sec_inv_subject_gate_allow a where a.fn = c.fn and a.arg = c.arg)
       union all
       select 'stale allowlist N entry ' || a.fn || ' / ' || a.arg
         from _sec_inv_subject_gate_allow a
        where not exists (select 1 from _sec_inv_subject_gate_calls c where c.fn = a.fn and c.arg = a.arg)
     ) v),
  '',
  'INV-43: every function body and policy asks user_can_access_warehouse and user_can_access_inventory about the caller only (auth.uid() or a variable set from it once); code that asks about another member calls the definer-only twins'
);

-- INV-43b. VACUITY + MUTATION CONTROL for INV-43: there are calls to judge
-- (in function bodies and in policies), and planted functions are read
-- right: one passing a parameter, one passing a variable assigned from a
-- parameter, one whose variable is set from auth.uid() and then reassigned,
-- one selecting into it, one passing a record field, one reassigning it with
-- `=`, one looping over it with FOREACH and one declaring the name again in a
-- nested block are named; one passing auth.uid(), one passing (select
-- auth.uid()), one passing a variable set from auth.uid() once, one that also
-- compares that variable (`and v = auth.uid()`, `is not null`), and one naming
-- the gate in a comment and a string only are not. The probes are dropped at
-- once.
create function public.zz_inv43_param(p uuid) returns boolean language sql stable set search_path = public
  as $f$ select public.user_can_access_warehouse(p, null, 'read') $f$;
create function public.zz_inv43_var(p uuid) returns boolean language plpgsql stable set search_path = public
  as $f$ declare v_x uuid; begin v_x := p; return public.user_can_access_inventory(v_x, null, null, 'read'); end $f$;
create function public.zz_inv43_reassigned(p uuid) returns boolean language plpgsql stable set search_path = public
  as $f$ declare v_u uuid := auth.uid(); begin v_u := p; return public.user_can_access_warehouse(v_u, null, 'read'); end $f$;
create function public.zz_inv43_into(p uuid) returns boolean language plpgsql stable set search_path = public
  as $f$ declare v_w uuid := auth.uid(); begin select p into v_w; return public.user_can_access_warehouse(v_w, null, 'read'); end $f$;
create function public.zz_inv43_field() returns boolean language plpgsql stable set search_path = public
  as $f$ declare r record; begin for r in select auth.uid() as user_id loop return public.user_can_access_warehouse(r.user_id, null, 'read'); end loop; return false; end $f$;
create function public.zz_inv43_eq(p uuid) returns boolean language plpgsql stable set search_path = public
  as $f$ declare v_e uuid := auth.uid(); begin v_e = p; return public.user_can_access_warehouse(v_e, null, 'read'); end $f$;
create function public.zz_inv43_foreach(p uuid[]) returns boolean language plpgsql stable set search_path = public
  as $f$ declare v_f uuid := auth.uid(); begin foreach v_f in array p loop return public.user_can_access_warehouse(v_f, null, 'read'); end loop; return false; end $f$;
create function public.zz_inv43_nested(p uuid) returns boolean language plpgsql stable set search_path = public
  as $f$ declare v_n uuid := auth.uid(); begin declare v_n uuid := p; begin return public.user_can_access_warehouse(v_n, null, 'read'); end; end $f$;
create function public.zz_inv43_ok_cmp() returns boolean language plpgsql stable set search_path = public
  as $f$ declare v_c uuid := auth.uid(); begin if v_c is not null and v_c = auth.uid() then return public.user_can_access_warehouse(v_c, null, 'read'); end if; return false; end $f$;
create function public.zz_inv43_ok_uid() returns boolean language sql stable set search_path = public
  as $f$ select public.user_can_access_warehouse(auth.uid(), null, 'read') $f$;
create function public.zz_inv43_ok_sel() returns boolean language sql stable set search_path = public
  as $f$ select public.user_can_access_inventory(( select auth.uid() ), null, null, 'write') $f$;
create function public.zz_inv43_ok_var() returns boolean language plpgsql stable set search_path = public
  as $f$ declare v_me uuid := auth.uid(); begin return public.user_can_access_warehouse(v_me, null, 'read'); end $f$;
create function public.zz_inv43_ok_text() returns text language sql stable set search_path = public
  as $f$ select 'public.user_can_access_warehouse(p, w, r)' -- user_can_access_inventory(p, w, c, r)
  $f$;

select is(
  (select (select count(*) from pg_policies pl
                where coalesce(pl.qual, '') || coalesce(pl.with_check, '') ~ '\muser_can_access_(warehouse|inventory)\(') > 0
          and (select count(*) from pg_proc p
                where p.prosrc ~ '\muser_can_access_(warehouse|inventory)\s*\('
                  and p.pronamespace = 'public'::regnamespace and p.proname !~ '^zz_inv43_') > 0
       )::text || ' ' ||
  (select coalesce(string_agg(c.fn || ' ' || c.arg, ', ' order by c.fn collate "C"), '')
     from _sec_inv_subject_gate_calls c where c.fn like 'public.zz_inv43_%'),
  'true public.zz_inv43_eq(uuid) v_e, public.zz_inv43_field() r.user_id, public.zz_inv43_foreach(uuid[]) v_f, '
  'public.zz_inv43_into(uuid) v_w, public.zz_inv43_nested(uuid) v_n, public.zz_inv43_param(uuid) p, '
  'public.zz_inv43_reassigned(uuid) v_u, public.zz_inv43_var(uuid) v_x',
  'INV-43b control: policies and function bodies call the gates, and the census names a parameter, a variable taken from a parameter, a variable reassigned (:= or =), selected into, looped over (FOREACH) or declared again in a nested block, and a record field, and leaves auth.uid(), (select auth.uid()), a variable set from it once (also when compared) and a mention in a comment or a string alone'
);

drop function public.zz_inv43_param(uuid), public.zz_inv43_var(uuid), public.zz_inv43_reassigned(uuid),
              public.zz_inv43_into(uuid), public.zz_inv43_field(), public.zz_inv43_ok_uid(),
              public.zz_inv43_ok_sel(), public.zz_inv43_ok_var(), public.zz_inv43_ok_text(),
              public.zz_inv43_eq(uuid), public.zz_inv43_foreach(uuid[]), public.zz_inv43_nested(uuid),
              public.zz_inv43_ok_cmp();

-- INV-44. Only four functions name the definer-only twins (S53; the fourth
-- since 0524).
-- public._subject_can_access_warehouse and _subject_can_access_inventory
-- answer about any member, so a function an API role can reach that passes
-- them a member it was given would answer "may member X use warehouse W?"
-- again. Allowlist T holds the four functions that ask about another member
-- for a reason (each answers no API role, or checks its caller first); no
-- other function body (any language, any schema but the system ones), view,
-- materialized view or policy may name a twin. Read from the code skeleton
-- (_sec_inv_strip_re), so a comment or a string does not count. Offenders
-- and stale entries are named.
create temporary table _sec_inv_subject_twin_allow (fn text primary key, why text not null);
insert into _sec_inv_subject_twin_allow (fn, why) values
  ('public.assign_picking(uuid,uuid)',
   'checks the picker it is given; requires orders:approve and warehouse write first, and the picker to be a member'),
  ('public._notify_order_request_changes()',
   'trigger function: the New order request audience; no API role may execute it'),
  ('public._notify_po_readable_by(uuid,uuid)',
   'purchase order notice reader; no API role may execute it'),
  ('public._cycle_count_assignee_block(uuid,uuid,uuid[],boolean)',
   'the cycle count assignee rule (0524): asks whether the person to be assigned can write the count''s warehouses; no API role may execute it. Two functions authenticated may execute reach it, cycle_count_assignee_block and cycle_count_assignee_options, at the manager floor (has_org_role manager of their caller first); assign_cycle_count and force_reassign_cycle_count reach it through _assert_cycle_count_assignee after their own manager check'),
  -- Re-pinned by 0546 (S7): the fifth name, the replacement's warehouse gate.
  ('public._return_replacement_warehouse_gate(uuid,uuid)',
   'the replacement warehouse gate (S7): asks whether the caller an RMA function passes it may write the live replacement''s warehouse; no API role may execute it, and its five callers are SECURITY DEFINER functions that pass auth.uid()');
create temporary view _sec_inv_subject_twin_names as
  with src as (
    select n.nspname || '.' || p.proname || '('
           || array_to_string(array(select format_type(t.typ, null)
                                      from unnest(p.proargtypes::oid[]) with ordinality t(typ, o) order by t.o), ',')
           || ')' as fn,
           regexp_replace(p.prosrc, (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g') as sk
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('pg_catalog', 'information_schema')
       and not exists (select 1 from pg_depend d
                        where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     union all
    select 'view ' || n.nspname || '.' || c.relname,
           regexp_replace(pg_get_viewdef(c.oid), (select re from _sec_inv_strip_re), (select rep from _sec_inv_strip_re), 'g')
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('v', 'm')
       and n.nspname not in ('pg_catalog', 'information_schema')
       and not exists (select 1 from pg_depend d
                        where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
     union all
    select 'policy ' || pl.schemaname || '.' || pl.tablename || '.' || pl.policyname,
           coalesce(pl.qual, '') || ' ' || coalesce(pl.with_check, '')
      from pg_policies pl
  )
  select s.fn from src s where s.sk ~* '\m_subject_can_access_(warehouse|inventory)\s*\(';

select is(
  (select coalesce(string_agg(v.x, ', ' order by v.x collate "C"), '')
     from (
       select t.fn || ' names a twin' as x
         from _sec_inv_subject_twin_names t
        where not exists (select 1 from _sec_inv_subject_twin_allow a where a.fn = t.fn)
       union all
       select 'stale allowlist T entry ' || a.fn
         from _sec_inv_subject_twin_allow a
        where not exists (select 1 from _sec_inv_subject_twin_names t where t.fn = a.fn)
     ) v),
  '',
  'INV-44: only assign_picking, _notify_order_request_changes, _notify_po_readable_by, _cycle_count_assignee_block and _return_replacement_warehouse_gate name the definer-only twins; no other function, view or policy does'
);

-- INV-44b. VACUITY + MUTATION CONTROL for INV-44: the four allowlisted
-- functions are found, and a planted function, view and policy that name a
-- twin are named, while a function naming one in a comment and a string only
-- is not. The probes are dropped at once.
create function public.zz_inv44_fn(p uuid) returns boolean language sql stable set search_path = public
  as $f$ select public._subject_can_access_warehouse(p, null, 'read') $f$;
create function public.zz_inv44_ok_text() returns text language sql stable set search_path = public
  as $f$ select 'public._subject_can_access_warehouse(p, w, r)' -- _subject_can_access_inventory(p, w, c, r)
  $f$;
create view public.zz_inv44_v as select public._subject_can_access_warehouse(null::uuid, null::uuid, 'read') as x;
create table public.zz_inv44_t (id int);
alter table public.zz_inv44_t enable row level security;
create policy zz_inv44_pol on public.zz_inv44_t for select
  using (public._subject_can_access_inventory(null::uuid, null::uuid, null::uuid, 'read'));

select is(
  (select count(*) from _sec_inv_subject_twin_names t
    where t.fn in (select a.fn from _sec_inv_subject_twin_allow a))::text || ' ' ||
  (select coalesce(string_agg(t.fn, ', ' order by t.fn collate "C"), '')
     from _sec_inv_subject_twin_names t where t.fn like '%zz_inv44%'),
  '5 policy public.zz_inv44_t.zz_inv44_pol, public.zz_inv44_fn(uuid), view public.zz_inv44_v',
  'INV-44b control: the five allowlisted functions are found, and a planted function, view and policy naming a twin are named; a mention in a comment or a string is not'
);

drop policy zz_inv44_pol on public.zz_inv44_t;
drop table public.zz_inv44_t;
drop view public.zz_inv44_v;
drop function public.zz_inv44_fn(uuid), public.zz_inv44_ok_text();

-- INV-45. The stock movement ledger is written only by the ledger functions
-- (S8b, INV-C11). anon holds no INSERT, UPDATE or DELETE on
-- public.stock_movements; authenticated holds SELECT and INSERT and no UPDATE
-- or DELETE (five SECURITY INVOKER ledger functions insert as the caller,
-- behind the row guard of INV-46); service_role is the server's own client and
-- keeps what it had. Read from the catalog, the same census for the control.
create function pg_temp.sm_privs() returns text language sql stable as $f$
  select string_agg(r || ':' || p, ',' order by r, p)
    from unnest(array['anon', 'authenticated']) r,
         unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
   where has_table_privilege(r, 'public.stock_movements', p)
$f$;
select is(
  pg_temp.sm_privs(),
  'anon:SELECT,authenticated:INSERT,authenticated:SELECT',
  'INV-45: anon holds no INSERT, UPDATE or DELETE on stock_movements, and authenticated holds SELECT and INSERT but not UPDATE or DELETE'
);

-- INV-46. The row guard is on the table: trg_zz_stock_movements_guard is
-- enabled, fires before every insert, update and delete for each row (tgtype
-- 31 = row + before + insert + delete + update; no WHEN clause), calls public.tg_ledger_only_guard, and sorts before the
-- via_ledger stamp, so the refusal comes first. The guard's function is
-- SECURITY INVOKER (a DEFINER trigger always sees the owner and never
-- enforces), and the item guard that refuses a new item with stock is
-- SECURITY INVOKER too.
create function pg_temp.sm_guard() returns text language sql stable as $f$
  select coalesce((select t.tgenabled::text || '|' || t.tgtype::text
                          || '|' || (t.tgqual is null)::text || '|' || p.proname || '|' || p.prosecdef::text
                          || '|' || (select min(o.tgname collate "C") from pg_trigger o where o.tgrelid = t.tgrelid and not o.tgisinternal)
                     from pg_trigger t join pg_proc p on p.oid = t.tgfoid
                    where t.tgrelid = 'public.stock_movements'::regclass
                      and t.tgname = 'trg_zz_stock_movements_guard'), 'missing')
$f$;
select is(
  pg_temp.sm_guard() || '|' || (select prosecdef::text from pg_proc where oid = 'public.tg_inventory_items_guard()'::regprocedure),
  'O|31|true|tg_ledger_only_guard|false|trg_zz_stock_movements_guard|false',
  'INV-46: the ledger-only guard is enabled on stock_movements, before insert, update and delete, for each row, with no WHEN clause, calls tg_ledger_only_guard (SECURITY INVOKER), fires first, and the item guard is SECURITY INVOKER'
);

-- INV-46b. VACUITY + MUTATION CONTROL for INV-45 and INV-46: a planted grant
-- to anon and a planted UPDATE grant to authenticated are seen by the same
-- census, and a disabled guard is seen by the same reading. Undone at once.
grant update on table public.stock_movements to anon;
grant delete on table public.stock_movements to authenticated;
alter table public.stock_movements disable trigger trg_zz_stock_movements_guard;
select is(
  pg_temp.sm_privs() || ' / ' || substr(pg_temp.sm_guard(), 1, 1),
  'anon:SELECT,anon:UPDATE,authenticated:DELETE,authenticated:INSERT,authenticated:SELECT / D',
  'INV-46b control: a planted UPDATE grant to anon, a planted DELETE grant to authenticated and a disabled guard are each seen'
);
revoke update on table public.stock_movements from anon;
revoke delete on table public.stock_movements from authenticated;
alter table public.stock_movements enable trigger trg_zz_stock_movements_guard;

-- INV-47. Opening stock is recorded by one definer function (S8a/S8b):
-- open_item_stock is SECURITY DEFINER with a pinned search_path, neither anon
-- nor PUBLIC can execute it, and _opening_stock_location is executable by its
-- owner only.
select is(
  (select p.prosecdef::text || '|' || array_to_string(p.proconfig, ',')
          || '|' || has_function_privilege('anon', p.oid, 'execute')::text
          || '|' || exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)::text
          || '|' || has_function_privilege('authenticated', 'public._opening_stock_location(public.inventory_items)', 'execute')::text
          || '|' || has_function_privilege('anon', 'public._opening_stock_location(public.inventory_items)', 'execute')::text
          || '|' || has_function_privilege('service_role', 'public._opening_stock_location(public.inventory_items)', 'execute')::text
     from pg_proc p where p.oid = 'public.open_item_stock(uuid,jsonb)'::regprocedure),
  'true|search_path=public|false|false|false|false|false',
  'INV-47: open_item_stock is SECURITY DEFINER with search_path pinned and neither anon nor PUBLIC can execute it; _opening_stock_location is executable by no API role'
);

-- INV-48. The sign-in policy changes only from a session at the second
-- sign-in level (0540). organizations_mfa_policy_guard is enabled, fires
-- before an update of the mfa_policy column only (tgtype 19 = row + before +
-- update; not an insert trigger), for each row, when the value changes, and
-- calls tg_organizations_mfa_policy_guard: SECURITY INVOKER (a DEFINER
-- trigger sees the owner and never enforces), search_path pinned, executable by
-- no API role and not PUBLIC.
create function pg_temp.org_policy_guard() returns text language sql stable as $f$
  select coalesce((select t.tgenabled::text || '|' || t.tgtype::text || '|' || p.proname || '|' || p.prosecdef::text
                          || '|' || coalesce(array_to_string(p.proconfig, ','), 'none')
                          || '|' || (pg_get_triggerdef(t.oid) like '%UPDATE OF mfa_policy ON%')::text
                          || '|' || (pg_get_triggerdef(t.oid) like '%WHEN ((old.mfa_policy IS DISTINCT FROM new.mfa_policy))%')::text
                          || '|' || (has_function_privilege('anon', p.oid, 'execute')
                                     or has_function_privilege('authenticated', p.oid, 'execute')
                                     or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0))::text
                     from pg_trigger t join pg_proc p on p.oid = t.tgfoid
                    where t.tgrelid = 'public.organizations'::regclass
                      and t.tgname = 'organizations_mfa_policy_guard'), 'missing')
$f$;
select is(
  pg_temp.org_policy_guard(),
  'O|19|tg_organizations_mfa_policy_guard|false|search_path=""|true|true|false',
  'INV-48: the sign-in policy guard is enabled on organizations, before update of mfa_policy for each row when the value changes, calls a SECURITY INVOKER function with a pinned search_path that no API role can execute'
);

-- INV-48b. VACUITY + MUTATION CONTROL for INV-48: a disabled guard and a guard
-- whose condition is false are each seen by the same reading. Undone at once.
alter table public.organizations disable trigger organizations_mfa_policy_guard;
select is(
  substr(pg_temp.org_policy_guard(), 1, 1),
  'D',
  'INV-48b control: a disabled sign-in policy guard is seen'
);
alter table public.organizations enable trigger organizations_mfa_policy_guard;
create or replace trigger organizations_mfa_policy_guard
  before update of mfa_policy on public.organizations
  for each row when (false) execute function public.tg_organizations_mfa_policy_guard();
select is(
  split_part(pg_temp.org_policy_guard(), '|', 7),
  'false',
  'INV-48b control: a guard whose condition was replaced by false is seen'
);
create or replace trigger organizations_mfa_policy_guard
  before update of mfa_policy on public.organizations
  for each row when (old.mfa_policy is distinct from new.mfa_policy)
  execute function public.tg_organizations_mfa_policy_guard();

-- INV-49. A portal user's invitation and acceptance times, and the customer
-- and account a customer_users row joins, are recorded by the server (S64,
-- INV-C15): trg_customer_users_server_stamps is enabled, fires before every
-- insert and update for each row (tgtype 23, no WHEN clause, no column list),
-- calls tg_customer_users_server_stamps, which is SECURITY INVOKER (a DEFINER
-- trigger always sees the owner and never enforces), is owned by postgres, has
-- a pinned search_path and is executable by no API role and not by PUBLIC; and
-- it is the table's only trigger.
create function pg_temp.cu_stamps() returns text language sql stable as $f$
  select coalesce((select t.tgenabled::text || '|' || t.tgtype::text || '|' || (t.tgqual is null)::text
                          || '|' || coalesce(nullif(t.tgattr::text, ''), '-') || '|' || p.proname || '|' || p.prosecdef::text
                          || '|' || array_to_string(p.proconfig, ',') || '|' || pg_get_userbyid(p.proowner)
                          || '|' || has_function_privilege('anon', p.oid, 'execute')::text
                          || '|' || has_function_privilege('authenticated', p.oid, 'execute')::text
                          || '|' || has_function_privilege('service_role', p.oid, 'execute')::text
                          || '|' || exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)::text
                          || '|' || (select count(*) from pg_trigger o where o.tgrelid = t.tgrelid and not o.tgisinternal)::text
                     from pg_trigger t join pg_proc p on p.oid = t.tgfoid
                    where t.tgrelid = 'public.customer_users'::regclass
                      and t.tgname = 'trg_customer_users_server_stamps'), 'missing')
$f$;
select is(
  pg_temp.cu_stamps(),
  'O|23|true|-|tg_customer_users_server_stamps|false|search_path=public, pg_temp|postgres|false|false|false|false|1',
  'INV-49: the customer_users stamp trigger is enabled, before insert and update, for each row, with no WHEN clause or column list, runs a SECURITY INVOKER function owned by postgres with a pinned search path that no API role or PUBLIC can execute, and is the table''s only trigger'
);

-- INV-49b. VACUITY + MUTATION CONTROL for INV-49: a disabled trigger and a
-- trigger narrowed by a WHEN clause are each seen by the same reading. Each
-- is undone at once.
alter table public.customer_users disable trigger trg_customer_users_server_stamps;
select is(substr(pg_temp.cu_stamps(), 1, 1), 'D', 'INV-49b control: a disabled customer_users stamp trigger is seen');
alter table public.customer_users enable trigger trg_customer_users_server_stamps;
create or replace trigger trg_customer_users_server_stamps
  before insert or update on public.customer_users
  for each row when (false) execute function public.tg_customer_users_server_stamps();
select is(substr(pg_temp.cu_stamps(), 6, 5), 'false', 'INV-49b control: a customer_users stamp trigger narrowed by a WHEN clause is seen');
create or replace trigger trg_customer_users_server_stamps
  before insert or update on public.customer_users
  for each row execute function public.tg_customer_users_server_stamps();

-- INV-50. Order photo audience and the legacy tables (S3): anon holds nothing
-- on order_request_attachments, shipments or shipment_lines; authenticated
-- holds no SELECT, INSERT, UPDATE or DELETE on the two shipment tables, no
-- UPDATE on order_request_attachments and no DELETE on order_requests.
select is(
  (select coalesce(string_agg(r || ':' || t || ':' || p, ',' order by r, t, p), 'none')
     from unnest(array['anon', 'authenticated']) r,
          unnest(array['public.order_request_attachments', 'public.shipments', 'public.shipment_lines', 'public.order_requests']) t,
          unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
    where has_table_privilege(r, t, p)
      and not (r = 'authenticated' and t = 'public.order_request_attachments' and p in ('SELECT', 'DELETE'))
      and not (r = 'authenticated' and t = 'public.order_requests' and p = 'SELECT')),
  'none',
  'INV-50: anon holds no data privilege on order_request_attachments, shipments or shipment_lines; authenticated holds none on the shipment tables, only SELECT and DELETE on attachments and no DELETE on order_requests'
);

-- INV-51. A Wet signature photo (kind signature) is read and removed only by
-- its uploader, people who hold orders:approve and the order's driver, row and
-- stored file alike; a Schedule event write asks schedule:manage and the
-- Schedule module. The three helpers are SECURITY DEFINER with a pinned
-- search_path and executable by neither anon nor PUBLIC.
select is(
  (select string_agg(x, ',' order by x) from (
     select 'att:' || policyname || ':' || (coalesce(qual, '') like '%order_signature_photo_reader(order_request_id)%')::text as x
       from pg_policies where schemaname = 'public' and tablename = 'order_request_attachments' and cmd in ('SELECT', 'DELETE')
     union all
     select 'ev:' || policyname || ':' || ((coalesce(qual, '') || coalesce(with_check, '')) like '%has_permission(schedule_events.organization_id, ''schedule:manage''::text)%'
                                          and (coalesce(qual, '') || coalesce(with_check, '')) like '%module_enabled(schedule_events.organization_id, ''schedule''::text)%')::text
       from pg_policies where schemaname = 'public' and tablename = 'schedule_events' and cmd in ('INSERT', 'UPDATE', 'DELETE')
     union all
     select 'bucket:' || policyname || ':' || (coalesce(qual, '') like '%order_attachment_object_readable(name,%')::text
       from pg_policies where schemaname = 'storage' and tablename = 'objects'
        and policyname in ('order-attachments read', 'order-attachments manager update', 'order-attachments manager delete')
     union all
     select 'fn:' || p.proname || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ','), '-') || ':'
            || has_function_privilege('anon', p.oid, 'execute')::text || ':'
            || exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)::text
       from pg_proc p where p.pronamespace = 'public'::regnamespace
        and p.proname in ('order_signature_photo_reader', 'order_attachment_object_readable', 'bundle_in_org')
   ) q),
  'att:order_request_attachments manager delete:true,att:order_request_attachments read:true,'
  'bucket:order-attachments manager delete:true,bucket:order-attachments manager update:true,bucket:order-attachments read:true,'
  'ev:schedule_events_delete:true,ev:schedule_events_insert:true,ev:schedule_events_update:true,'
  'fn:bundle_in_org:true:search_path=public:false:false,'
  'fn:order_attachment_object_readable:true:search_path=public, pg_temp:false:false,'
  'fn:order_signature_photo_reader:true:search_path=public, pg_temp:false:false',
  'INV-51: the attachment read and delete policies, the bucket policies and the three Schedule write policies carry the Wet signature, file and schedule:manage terms; the three helpers are SECURITY DEFINER, search_path pinned, executable by neither anon nor PUBLIC'
);

-- INV-51b. VACUITY + MUTATION CONTROL for INV-50 and INV-51: a planted grant
-- to anon and a policy without the Wet signature term are each seen.
grant select on table public.shipments to anon;
alter policy "order_request_attachments read" on public.order_request_attachments using (true);
select is(
  (select has_table_privilege('anon', 'public.shipments', 'SELECT')::text)
  || '|' || (select (qual like '%order_signature_photo_reader(order_request_id)%')::text
               from pg_policies where tablename = 'order_request_attachments' and policyname = 'order_request_attachments read'),
  'true|false',
  'INV-51b control: a planted SELECT grant to anon and a read policy without the Wet signature term are each seen'
);
revoke select on table public.shipments from anon;

-- INV-52. TRUNCATE, REFERENCES, TRIGGER and MAINTAIN (S9, 0564): no relation
-- of public that the migration role owns gives anon or authenticated any of
-- them, and the migration role's default table privileges (in public and
-- database-wide) give neither role any of them, so a new table starts without
-- them too.
select is(
  (select coalesce(string_agg(n.nspname || '.' || c.relname || ':' || a.grantee::regrole::text || ':' || a.privilege_type, ',' order by c.relname, a.privilege_type), 'none')
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
     cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    where c.relkind in ('r', 'p', 'v', 'm', 'f')
      and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
      and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'))
  || '|' ||
  (select coalesce(string_agg(d.defaclnamespace::text || ':' || a.grantee::regrole::text || ':' || a.privilege_type, ',' order by a.privilege_type), 'none')
     from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
    where d.defaclrole = 'postgres'::regrole and d.defaclobjtype = 'r'
      and (d.defaclnamespace = 0 or d.defaclnamespace = 'public'::regnamespace)
      and a.grantee in ('anon'::regrole, 'authenticated'::regrole)
      and a.privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')),
  'none|none',
  'INV-52: no public relation and no default privilege of the migration role gives anon or authenticated TRUNCATE, REFERENCES, TRIGGER or MAINTAIN'
);

-- INV-53. The six report functions answer a signed-in caller only (S9, 0564):
-- service_role, anon and PUBLIC hold no EXECUTE, and no body tests the calling
-- role. Attachment tables (0569): item_attachments keeps row level security
-- with no policy, the maintenance photo table has no INSERT policy and no
-- INSERT privilege for anon or authenticated, and its rows carry the path
-- rule (validated).
select is(
  (select count(*)::text from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in
          ('report_movement_type_summary', 'report_top_movers', 'report_shrinkage_totals',
           'report_item_out_movements', 'report_bundle_activity', 'report_bundle_component_value')
      and (has_function_privilege('service_role', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')
           or p.prosrc ~ 'service_role' or p.prosecdef
           or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)))
  || '|' ||
  (select count(*)::text from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'report\_%' and has_function_privilege('authenticated', p.oid, 'execute'))
  || '|' ||
  (select (relrowsecurity and not exists (select 1 from pg_policy where polrelid = c.oid))::text from pg_class c where c.oid = 'public.item_attachments'::regclass)
  || '|' ||
  (select count(*)::text from pg_policy where polrelid = 'public.maintenance_request_attachments'::regclass and polcmd in ('a', '*'))
  || '|' ||
  (select (has_table_privilege('anon', 'public.maintenance_request_attachments', 'INSERT')
           or has_table_privilege('authenticated', 'public.maintenance_request_attachments', 'INSERT'))::text)
  || '|' ||
  (select count(*)::text from pg_constraint where conrelid = 'public.maintenance_request_attachments'::regclass
      and conname = 'maintenance_request_attachments_path_in_request_folder' and convalidated),
  '0|6|true|0|false|1',
  'INV-53: the report functions are authenticated-only and name no role; item_attachments has no policy; the maintenance photo table has no INSERT policy or privilege for the API roles and carries its validated path rule'
);

-- INV-53b. VACUITY + MUTATION CONTROL for INV-52 and INV-53: a planted
-- TRUNCATE grant to authenticated, a service_role EXECUTE and an INSERT grant
-- on the maintenance table are each seen by the same reads.
grant truncate on table public.organizations to authenticated;
grant insert on table public.maintenance_request_attachments to anon;
grant execute on function public.report_top_movers(uuid, timestamptz, integer) to service_role;
select is(
  (select count(*)::text from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'public.organizations'::regclass and a.grantee = 'authenticated'::regrole and a.privilege_type = 'TRUNCATE')
  || '|' || has_table_privilege('anon', 'public.maintenance_request_attachments', 'INSERT')::text
  || '|' || has_function_privilege('service_role', 'public.report_top_movers(uuid, timestamptz, integer)', 'execute')::text,
  '1|true|true',
  'INV-53b control: a planted TRUNCATE grant, an INSERT grant on the maintenance photo table and a service_role EXECUTE on a report function are each seen'
);
revoke truncate on table public.organizations from authenticated;
revoke insert on table public.maintenance_request_attachments from anon;
revoke execute on function public.report_top_movers(uuid, timestamptz, integer) from service_role;

-- INV-54. A portal user row is written only by the server (S84, INV-C24,
-- 0568): anon and authenticated hold no INSERT, no UPDATE and no column
-- privilege of either kind on customer_users, PUBLIC holds nothing, and they
-- keep SELECT and DELETE; service_role keeps INSERT, UPDATE, SELECT and DELETE.
select is(
  (select string_agg(r || ':' || has_table_privilege(r, 'public.customer_users', 'INSERT')::text
                       || ':' || has_table_privilege(r, 'public.customer_users', 'UPDATE')::text
                       || ':' || has_any_column_privilege(r, 'public.customer_users', 'INSERT')::text
                       || ':' || has_any_column_privilege(r, 'public.customer_users', 'UPDATE')::text
                       || ':' || has_table_privilege(r, 'public.customer_users', 'SELECT')::text
                       || ':' || has_table_privilege(r, 'public.customer_users', 'DELETE')::text, ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role']) r)
  || ' public:' || (select count(*) from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                     where c.oid = 'public.customer_users'::regclass and a.grantee = 0)::text,
  'anon:false:false:false:false:true:true authenticated:false:false:false:false:true:true service_role:true:true:true:true:true:true public:0',
  'INV-54: anon and authenticated hold no INSERT or UPDATE (table or column) on customer_users and keep SELECT and DELETE; service_role holds all four; PUBLIC holds nothing'
);

-- INV-54b. VACUITY + MUTATION CONTROL for INV-54: a planted INSERT grant to
-- authenticated and a planted column UPDATE grant to anon are each seen. Each
-- is undone at once.
grant insert on table public.customer_users to authenticated;
grant update (email) on table public.customer_users to anon;
select is(
  has_table_privilege('authenticated', 'public.customer_users', 'INSERT')::text
    || '|' || has_any_column_privilege('anon', 'public.customer_users', 'UPDATE')::text,
  'true|true',
  'INV-54b control: a planted INSERT grant to authenticated and a planted column UPDATE grant to anon are each seen'
);
revoke insert on table public.customer_users from authenticated;
revoke update (email) on table public.customer_users from anon;

-- INV-55. The recorders of password and authenticator changes (S92, 0572):
-- both are SECURITY DEFINER with an empty search_path, no API role and no
-- PUBLIC entry can execute them, each catches every error of its own write
-- and logs the marker account_audit_recorder_lost, and the four triggers on
-- the two auth tables that call them are enabled AFTER row triggers.
select is(
  (select count(*)::text from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in ('tg_record_password_change', 'tg_record_factor_change')
      and p.prosecdef and p.proconfig = array['search_path=""']
      and p.prosrc ~ 'exception when others then'
      and p.prosrc ~ 'raise log ''account_audit_recorder_lost'
      and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')
      and not has_function_privilege('service_role', p.oid, 'execute')
      and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0))
  || '|' ||
  (select count(*)::text from pg_trigger t join pg_proc p on p.oid = t.tgfoid
    where t.tgrelid in ('auth.users'::regclass, 'auth.mfa_factors'::regclass) and not t.tgisinternal
      and p.proname in ('tg_record_password_change', 'tg_record_factor_change')
      and t.tgenabled = 'O' and (t.tgtype & 2) = 0 and (t.tgtype & 1) = 1),
  '2|4',
  'INV-55: both recorders are definer with an empty search_path, executable by no API role, catch every error and log the marker; four enabled AFTER row triggers call them'
);

-- INV-55b. VACUITY + MUTATION CONTROL for INV-55: a planted EXECUTE grant to
-- authenticated on a recorder and a recorder body without its catch are each
-- seen by the same reads.
grant execute on function public.tg_record_factor_change() to authenticated;
select is(
  has_function_privilege('authenticated', 'public.tg_record_factor_change()', 'execute')::text
  || '|' || (replace(pg_get_functiondef('public.tg_record_password_change()'::regprocedure), 'when others then', 'when no_data_found then') !~ 'exception when others then')::text,
  'true|true',
  'INV-55b control: a planted EXECUTE grant on a recorder and a recorder without its catch are each seen'
);
revoke execute on function public.tg_record_factor_change() from authenticated;

-- INV-56. Tables and a bucket that no app writes (S11-G, 0575): import_jobs,
-- inventory_stock, putaway_moves, size_count_adjustments and
-- tolerance_profiles keep row level security with their SELECT policy as the
-- only policy and give neither anon nor authenticated INSERT, UPDATE or
-- DELETE; shipments, shipment_lines and outbox_events give them none either;
-- storage.objects has no INSERT, UPDATE or DELETE rule for the
-- size-count-training or cycle-count-scans bucket.
select is(
  (select count(*)::text from pg_class c
    where c.oid = any (array['public.import_jobs'::regclass, 'public.inventory_stock'::regclass, 'public.putaway_moves'::regclass,
                             'public.size_count_adjustments'::regclass, 'public.tolerance_profiles'::regclass])
      and c.relrowsecurity
      and (select array_agg(p.polcmd::text) from pg_policy p where p.polrelid = c.oid) = array['r'])
  || '|' ||
  (select count(*)::text from unnest(array['import_jobs', 'inventory_stock', 'putaway_moves', 'size_count_adjustments', 'tolerance_profiles',
                                           'shipments', 'shipment_lines', 'outbox_events']) t(t),
          unnest(array['anon', 'authenticated']) r(r), unnest(array['INSERT', 'UPDATE', 'DELETE']) pr(pr)
    where has_table_privilege(r.r, format('public.%I', t.t), pr.pr))
  || '|' ||
  (select count(*)::text from pg_policy p
    where p.polrelid = 'storage.objects'::regclass and p.polcmd in ('a', 'w', 'd', '*')
      and (p.polname ~ '^(size-count-training|cycle-count-scans)'
           or coalesce(pg_get_expr(p.polqual, p.polrelid), '') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') ~ '(size-count-training|cycle-count-scans)')),
  '5|0|0',
  'INV-56: the five unused tables have only their SELECT policy and no API write privilege (nor shipments, shipment_lines, outbox_events); no write rule names the size-count-training or cycle-count-scans bucket'
);

-- INV-56b. VACUITY + MUTATION CONTROL for INV-56: a planted INSERT grant to
-- authenticated and a planted bucket write rule are each seen by the same
-- reads.
grant insert on table public.tolerance_profiles to authenticated;
create policy "size-count-training plant" on storage.objects for insert to authenticated
  with check (bucket_id = 'size-count-training');
select is(
  has_table_privilege('authenticated', 'public.tolerance_profiles', 'INSERT')::text
  || '|' || (select count(*)::text from pg_policy p
              where p.polrelid = 'storage.objects'::regclass and p.polcmd in ('a', 'w', 'd', '*')
                and p.polname ~ '^(size-count-training|cycle-count-scans)'),
  'true|1',
  'INV-56b control: a planted INSERT grant on an unused table and a planted bucket write rule are each seen'
);
revoke insert on table public.tolerance_profiles from authenticated;
drop policy "size-count-training plant" on storage.objects;

-- INV-57. An order's attachment rows and stored files are written by members
-- who hold orders:approve with the Orders module on and write access to the
-- order's warehouse (the helper answers it for the bucket); a calendar event is
-- changed or removed by members who hold schedule:manage with the Schedule
-- module on, when it has no warehouse or one they may write in.
select is(
  (select string_agg(x, ',' order by x) from (
     select 'att:' || policyname || ':' || (
              (coalesce(qual, '') || coalesce(with_check, '')) like '%rls_orgs_with_permission(''orders:approve''::text)%'
              and (coalesce(qual, '') || coalesce(with_check, '')) like '%rls_orgs_with_module(''orders''::text)%'
              and (coalesce(qual, '') || coalesce(with_check, '')) like '%user_can_access_warehouse(( SELECT auth.uid() AS uid), o.warehouse_id, ''write''::text)%')::text as x
       from pg_policies where schemaname = 'public' and tablename = 'order_request_attachments' and cmd in ('INSERT', 'DELETE')
     union all
     select 'bucket:' || policyname || ':' || ((coalesce(qual, '') || coalesce(with_check, '')) like '%order_attachment_object_writable(name,%')::text
       from pg_policies where schemaname = 'storage' and tablename = 'objects'
        and policyname in ('order-attachments manager write', 'order-attachments manager update', 'order-attachments manager delete')
     union all
     select 'ev:' || policyname || ':' || (
              (coalesce(qual, '') like '%user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, ''write''::text)%')
              and (coalesce(qual, '') like '%has_permission(schedule_events.organization_id, ''schedule:manage''::text)%')
              and (coalesce(qual, '') not like '%has_org_role%'))::text
       from pg_policies where schemaname = 'public' and tablename = 'schedule_events' and cmd in ('UPDATE', 'DELETE')
     union all
     select 'fn:' || p.proname || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ','), '-') || ':'
            || has_function_privilege('anon', p.oid, 'execute')::text || ':'
            || exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)::text
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'order_attachment_object_writable'
   ) q),
  'att:order_request_attachments manager delete:true,'
  'bucket:order-attachments manager delete:true,bucket:order-attachments manager update:true,bucket:order-attachments manager write:true,'
  'ev:schedule_events_delete:true,ev:schedule_events_update:true,'
  'fn:order_attachment_object_writable:true:search_path="":false:false',
  'INV-57: the attachment delete policy (the table has no INSERT policy), the bucket write, update and delete policies and the event update and delete policies carry the orders:approve, module, warehouse-write and schedule:manage terms; the file helper is SECURITY DEFINER, search_path empty, executable by neither anon nor PUBLIC'
);

-- INV-57b. VACUITY + MUTATION CONTROL for INV-57: a bucket rule without the
-- helper and an event rule with the role term back are each seen by the same reads.
create policy "order_request_attachments manager insert" on public.order_request_attachments for insert to authenticated with check (true);
alter policy schedule_events_delete on public.schedule_events using (public.has_org_role(organization_id, 'manager'));
select is(
  (select count(*)::text from pg_policies where schemaname = 'public' and tablename = 'order_request_attachments'
     and permissive = 'PERMISSIVE' and cmd in ('INSERT', 'ALL'))
  || '|' || (select count(*)::text from pg_policies where schemaname = 'public' and tablename = 'schedule_events'
     and policyname = 'schedule_events_delete' and coalesce(qual, '') like '%user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, ''write''::text)%'),
  '1|0',
  'INV-57b control: a permissive insert rule on the attachment table and an event delete rule without the warehouse term are each seen'
);

-- INV-58. Three actions start with the session check (0578): the first
-- statement of approve_po_import_commit, create_rental and
-- set_user_category_access, straight after the one begin of the body, is
--   if not gate.session_meets_mfa() then raise exception ... 42501 ... aal2_required
-- so a later restatement of any of them that drops or moves it fails here.
select is(
  (select string_agg(p.proname || '=' ||
            (substr(p.prosrc, position(E'\nbegin\n' in p.prosrc) + 7,
                    length($b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$)) = $b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$)::text, ', ' order by p.proname)
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('approve_po_import_commit', 'create_rental', 'set_user_category_access')),
  'approve_po_import_commit=true, create_rental=true, set_user_category_access=true',
  'INV-58: approve_po_import_commit, create_rental and set_user_category_access each start with the session check (42501, hint aal2_required)'
);

-- INV-58b. VACUITY + MUTATION CONTROL for INV-58: the same read on a body
-- with the check taken out sees it missing.
select is(
  (select (substr(x.src, position(E'\nbegin\n' in x.src) + 7,
                  length($b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$)) = $b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$)::text
     from (select replace(p.prosrc, $b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$, '') as src
             from pg_proc p where p.oid = 'public.create_rental(uuid, uuid, text, text, timestamptz, text, jsonb)'::regprocedure) x),
  'false',
  'INV-58b control: a create_rental body without the check is seen as not starting with it'
);

-- INV-59. The two functions that end the caller's sessions (0579) begin with
-- the check that the session has met its account's sign-in factors: the first
-- statement of each body is the refusal (42501, hint aal2_required), both stay
-- SECURITY DEFINER with search_path auth, public and are executable by
-- authenticated and service_role and by no anon or PUBLIC entry.
select is(
  (select count(*)::text from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in ('revoke_my_other_sessions', 'revoke_my_session')
      and p.prosecdef and p.proconfig = array['search_path=auth, public']
      and btrim(substring(p.prosrc from '(?s)begin(.*?)delete from'), E' \n\t')
          = 'if not gate.session_meets_mfa() then raise exception ''Enter your authenticator code to continue.'' using errcode = ''42501'', hint = ''aal2_required''; end if;'
      and has_function_privilege('authenticated', p.oid, 'execute') and has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
      and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)),
  '2',
  'INV-59: both session-ending functions start with the sign-in factor check and keep their posture and grants'
);

-- INV-59b. VACUITY + MUTATION CONTROL for INV-59: a body with the check made
-- inert and a planted EXECUTE grant to anon are each seen by the same reads.
select is(
  (btrim(substring(replace(pg_get_functiondef('public.revoke_my_session(uuid)'::regprocedure), 'if not gate.session_meets_mfa() then', 'if false then')
          from '(?s)begin(.*?)delete from'), E' \n\t')
     = 'if not gate.session_meets_mfa() then raise exception ''Enter your authenticator code to continue.'' using errcode = ''42501'', hint = ''aal2_required''; end if;')::text,
  'false',
  'INV-59b control: a body whose check is inert is not read as having it'
);
grant execute on function public.revoke_my_session(uuid) to anon;
select is(
  has_function_privilege('anon', 'public.revoke_my_session(uuid)', 'execute')::text,
  'true',
  'INV-59b control: a planted EXECUTE grant to anon on a session function is seen'
);
revoke execute on function public.revoke_my_session(uuid) from anon;

-- INV-60. Order, return and stock-level actions start with the session check
-- (0613): the first statement of approve_order_request, approve_partial,
-- complete_picking, complete_picking_with_racks, approve_return,
-- receive_return, create_return_request and apply_level_delta,
-- straight after the one begin of the body, is
--   if not gate.session_meets_mfa() then raise exception ... 42501 ... aal2_required
-- so a later restatement of any of them that drops or moves it fails here.
select is(
  (select string_agg(p.proname || '=' ||
            (substr(p.prosrc, position(E'\nbegin\n' in p.prosrc) + 7,
                    length($b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$)) = $b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$)::text, ', ' order by p.proname)
     from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('approve_order_request', 'approve_partial', 'complete_picking', 'complete_picking_with_racks',
                        'approve_return', 'receive_return', 'create_return_request', 'apply_level_delta')),
  'apply_level_delta=true, approve_order_request=true, approve_partial=true, approve_return=true, complete_picking=true, complete_picking_with_racks=true, create_return_request=true, receive_return=true',
  'INV-60: the eight order, return and stock-level functions each start with the session check (42501, hint aal2_required)'
);

-- INV-60b. VACUITY + MUTATION CONTROL for INV-60: the same read on a body
-- with the check taken out sees it missing.
select is(
  (select (substr(x.src, position(E'\nbegin\n' in x.src) + 7,
                  length($b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$)) = $b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$)::text
     from (select replace(p.prosrc, $b$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$b$, '') as src
             from pg_proc p where p.oid = 'public.complete_picking(uuid)'::regprocedure) x),
  'false',
  'INV-60b control: a complete_picking body without the check is seen as not starting with it'
);

-- INV-61. A customer, a price and a catalog entry name rows of their own
-- organization (0619): the WITH CHECK of the three write rules carries the
-- price list term (customers) and item_in_org (price_list_items and
-- customer_catalog), each against the organization of the row's parent.
select is(
  (select string_agg(pol.polname || '=' || (
            case pol.polname
              when 'customers_write' then pg_get_expr(pol.polwithcheck, pol.polrelid) like '%pl.organization_id = customers.organization_id%'
              when 'price_list_items_write' then pg_get_expr(pol.polwithcheck, pol.polrelid) like '%item_in_org(price_list_items.item_id, pl.organization_id)%'
              else pg_get_expr(pol.polwithcheck, pol.polrelid) like '%item_in_org(customer_catalog.item_id, cu.organization_id)%'
            end)::text, ', ' order by pol.polname collate "C")
     from pg_policy pol
    where pol.polrelid in ('public.customers'::regclass, 'public.price_list_items'::regclass, 'public.customer_catalog'::regclass)
      and pol.polname in ('customers_write', 'price_list_items_write', 'customer_catalog_write')),
  'customer_catalog_write=true, customers_write=true, price_list_items_write=true',
  'INV-61: the three customer-portal write rules ask that the item or price list a row names is the organization''s own'
);

-- INV-61b. VACUITY + MUTATION CONTROL for INV-61: the same read on the text of
-- the price rule before 0619 sees the term missing.
select is(
  ('(EXISTS ( SELECT 1 FROM price_lists pl WHERE ((pl.id = price_list_items.price_list_id) AND (( SELECT has_org_role(pl.organization_id, ''manager''::text) AS has_org_role)))))'
     like '%item_in_org(price_list_items.item_id, pl.organization_id)%')::text,
  'false',
  'INV-61b control: a price rule without the item term is seen as missing it'
);

-- INV-62. A price list stays in its organization (0622): for the API roles
-- an update that changes organization_id is refused by tg_organization_id_fixed,
-- bound BEFORE UPDATE FOR EACH ROW on public.price_lists, only when
-- organization_id changes.
select is(
  (select pg_get_triggerdef(t.oid) from pg_trigger t
    where t.tgrelid = 'public.price_lists'::regclass and t.tgname = 'trg_zz_price_lists_organization_fixed' and t.tgenabled = 'O'),
  'CREATE TRIGGER trg_zz_price_lists_organization_fixed BEFORE UPDATE ON public.price_lists FOR EACH ROW WHEN ((new.organization_id IS DISTINCT FROM old.organization_id)) EXECUTE FUNCTION tg_organization_id_fixed(''price list'')',
  'INV-62: public.price_lists carries the organization-fixed trigger, enabled'
);

-- INV-62b. VACUITY + MUTATION CONTROL for INV-62: the trigger list of the
-- table before 0622 is seen as missing it.
select is(
  ('trg_price_lists_updated_at:O' like '%trg_zz_price_lists_organization_fixed:O%')::text,
  'false',
  'INV-62b control: a trigger list without the organization-fixed trigger is seen as missing it'
);

-- INV-64. A procedure video row holds the paths of its own organization and
-- procedure (0623): the WITH CHECK of the insert and update rules carries the
-- path term for the video and for the poster, each built from the row's own
-- organization_id and procedure_id.
select is(
  (select string_agg(pol.polname || '=' || (
            pg_get_expr(pol.polwithcheck, pol.polrelid) like '%storage_path ~ ((((''^''::text || (organization_id)::text) || ''/''::text) || (procedure_id)::text)%'
            and pg_get_expr(pol.polwithcheck, pol.polrelid) like '%thumbnail_path ~ ((((''^''::text || (organization_id)::text) || ''/''::text) || (procedure_id)::text)%')::text,
          ', ' order by pol.polname collate "C")
     from pg_policy pol
    where pol.polrelid = 'public.procedure_videos'::regclass
      and pol.polname in ('procedure_videos_insert', 'procedure_videos_update')),
  'procedure_videos_insert=true, procedure_videos_update=true',
  'INV-64: the two procedure video row rules ask that the video path and the poster path are the row''s own organization and procedure folder'
);

-- INV-64b. VACUITY + MUTATION CONTROL for INV-64: the same read on the text of
-- the insert rule before 0623 sees the terms missing.
select is(
  ('((organization_id IN ( SELECT rls_orgs_with_permission(''categories:manage''::text) AS rls_orgs_with_permission)) AND (EXISTS ( SELECT 1 FROM procedures p WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))))'
     like '%storage_path ~ ((((''^''::text || (organization_id)::text) || ''/''::text) || (procedure_id)::text)%')::text,
  'false',
  'INV-64b control: a video rule without the path terms is seen as missing them'
);

-- INV-65. A factor becomes verified only with the server's permission (0637,
-- 0638): the gate function is SECURITY DEFINER with an empty search_path, no
-- API role, no PUBLIC entry and not the auth server's role can execute it, it
-- raises 42501 with the hint and catches nothing; one enabled BEFORE UPDATE OF
-- status row trigger on auth.mfa_factors calls it, with a condition that names
-- the verified status; the permission table keeps row level security on (not
-- forced) with no policy, gives anon, authenticated and PUBLIC nothing, and
-- gives service_role SELECT, INSERT and DELETE only.
select is(
  (select count(*)::text from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname = 'tg_factor_confirm_permission'
      and p.prosecdef and p.proconfig = array['search_path=""']
      and p.prosrc ~ 'errcode = ''42501''' and p.prosrc ~ 'hint = ''factor_confirm_permission''' and p.prosrc !~ 'exception when'
      and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')
      and not has_function_privilege('service_role', p.oid, 'execute') and not has_function_privilege('supabase_auth_admin', p.oid, 'execute')
      and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0))
  || '|' ||
  (select count(*)::text from pg_trigger t join pg_proc p on p.oid = t.tgfoid
    where t.tgrelid = 'auth.mfa_factors'::regclass and not t.tgisinternal and p.proname = 'tg_factor_confirm_permission'
      and t.tgname = 'trg_aa_factor_confirm_permission' and t.tgenabled = 'O' and t.tgtype = 19
      and pg_get_triggerdef(t.oid) like '%BEFORE UPDATE OF status ON auth.mfa_factors FOR EACH ROW WHEN %''verified''::text%')
  || '|' ||
  (select c.relrowsecurity::text || ':' || c.relforcerowsecurity::text || ':' || (select count(*)::text from pg_policy pol where pol.polrelid = c.oid)
          || ':' || (select count(*)::text from pg_class c2 cross join lateral aclexplode(coalesce(c2.relacl, acldefault('r', c2.relowner))) a
                      where c2.oid = c.oid and a.grantee <> c2.relowner
                        and not (a.grantee = 'service_role'::regrole and a.privilege_type in ('SELECT', 'INSERT', 'DELETE')))
     from pg_class c where c.oid = 'public.factor_confirm_permissions'::regclass)
  || '|' || (has_table_privilege('service_role', 'public.factor_confirm_permissions', 'INSERT')
             and has_table_privilege('service_role', 'public.factor_confirm_permissions', 'DELETE')
             and has_table_privilege('service_role', 'public.factor_confirm_permissions', 'SELECT'))::text,
  '1|1|true:false:0:0|true',
  'INV-65: the factor gate is definer with an empty search_path, executable by no one, refuses with 42501 and catches nothing; one enabled BEFORE UPDATE OF status trigger on auth.mfa_factors calls it on a change to verified; the permission table has row security on, no policy, and only service_role SELECT, INSERT and DELETE'
);

-- INV-65b. VACUITY + MUTATION CONTROL for INV-65: a planted SELECT grant to
-- authenticated on the permission table, a gate body without its refusal and
-- a trigger made inert (WHEN false) are each seen by the same reads. Each is
-- undone at once.
grant select on table public.factor_confirm_permissions to authenticated;
create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (false) execute function public.tg_factor_confirm_permission();
select is(
  has_table_privilege('authenticated', 'public.factor_confirm_permissions', 'SELECT')::text
  || '|' || (replace(pg_get_functiondef('public.tg_factor_confirm_permission()'::regprocedure), 'if v_n = 0 then', 'if false then') !~ 'if v_n = 0 then')::text
  || '|' || (select (pg_get_triggerdef(t.oid) like '%''verified''::text%')::text from pg_trigger t where t.tgname = 'trg_aa_factor_confirm_permission' and not t.tgisinternal),
  'true|true|false',
  'INV-65b control: a planted SELECT grant to authenticated, a gate without its refusal and a trigger made inert are each seen'
);
revoke select on table public.factor_confirm_permissions from authenticated;
create or replace trigger trg_aa_factor_confirm_permission before update of status on auth.mfa_factors for each row when (old.status::text is distinct from new.status::text and new.status::text = 'verified') execute function public.tg_factor_confirm_permission();

select * from finish();
rollback;
