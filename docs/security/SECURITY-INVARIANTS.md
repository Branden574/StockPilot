<!-- Provenance: compiled 2026-08-10, at the close of the security program's
     waves A-E. Every "Enforced by" and "Tested at" reference is a path in this
     repository and is checkable by opening it. Every catalog figure quoted
     (function counts, table counts, view counts, bucket flags) was read out of
     a local Postgres with migrations 0001-0323 applied, and each is
     reproducible with the query printed beside it. Claims about production row
     counts are quoted from the migration that recorded them and have NOT been
     independently re-read here; re-run the query against production before
     using one in an attestation.

     AMENDED 2026-09-06 (SP-028b): section 2 was retitled and INV-B3 added,
     because the document described this class as the anon posture only while
     the test file had grown a matching `authenticated` sweep (INV-25/26 with
     controls INV-29/30, shipped with migration 0346). The figures in INV-B3 —
     the 14 allowlist-E entries, the four functions the 0345 sweep named —
     were read out of supabase/tests/security_invariants.test.sql and migrations
     0346/0350 as they stand at that date, NOT out of a live catalog; the
     reproduce query beside INV-B3 is how you check them against one. The
     assertion counts in section 10 were re-derived from `select plan(30)` in
     the same file. Nothing else in this document was re-verified.

     AMENDED 2026-09-25 (0371, staff holdings scope): AR-2's "What it
     changes" and "Pinned at" were rewritten (staff are now narrowed too), and
     INV-B4, INV-C3 and INV-C4 were added with their assertions INV-31..36.
     The catalog facts quoted in those entries were read out of a local
     Postgres at migration 0371; the assertion count in section 10 was
     re-derived from `select plan(36)`.

     AMENDED 2026-10-24 (docket S14): INV-E5 added, with a row in section 8.
     The route counts quoted in it were read by its sweep test on that date;
     the counts in section 10 were not re-derived.

     AMENDED 2026-10-25 (docket S14 review): INV-E5's GET inventory was
     wrong (it missed /auth/session-ended and the export routes), and it
     presented the /auth/confirm login CSRF as closed for browsers that send
     Fetch Metadata. Both corrected, with the defences added for them and the
     section 8 row updated. The GET list was read from the route files on
     that date; it is not a sweep.

     AMENDED 2026-10-31 (docket S25, first of two releases): INV-E5's
     Enforced by, Tested at and "Also not covered" texts rewritten for the
     signed account reference every /auth/confirm link now carries and the
     page's press gate. The sentence on links written before the first
     release is transitional: the second release requires the reference on
     every link and removes it. Nothing else in this document was re-verified.

     AMENDED 2026-11-01 (docket S25 review): INV-E5 said the press gate meant
     a window swap "cannot land a press on it unseen". It could: another site
     can open a link in a small window scrolled to the button (the form's
     fragment id did it in Chromium, Firefox and WebKit), and the gate armed
     with the account's address never on screen. The gate now waits until
     every address the page names has been on screen through its quiet
     second, wholly or, for one taller than the window, line by line (part
     of it is not enough: a tiny window another site opens at a text
     fragment inside a long address it chose shows five of its characters),
     and the page gives no element an id; the Enforced by, Tested at and
     "Also not covered" texts say so. An email-change link whose change
     GoTrue no longer holds now gets the expired answer without the addresses.
     Nothing else in this document was re-verified.

     AMENDED 2026-11-12 (docket S25, merge of main and review): INV-E5's
     Tested at text says what the wider sweeps of confirm-landing.test.ts
     hold. Its Enforced by text says the confirmation page's button is
     disabled in the markup until the page's script has run and that POST
     refuses a press that script did not let through, and names the three
     headers that stand behind the gate as a second line (the opener policy
     and the two that refuse a frame), now pinned on that path in
     security-headers.test.ts. The sentences on links written before the
     first release were reworded. Nothing else in this document was
     re-verified.

     AMENDED 2026-11-13 (docket S25, second of two releases): INV-E5 says
     that a link without the signed account reference is refused on GET and
     POST before anything is read or spent, in its Enforced by, Tested at and
     "Also not covered" texts; the transitional sentences on links written
     before the first release were removed. Nothing else in this document was
     re-verified.

     AMENDED 2026-11-12 (docket T23): the "Tested at" fields of INV-B3,
     INV-B4 and INV-D2 were rewritten for the detectors as they now stand
     (INV-15/16 bind a CHECK to its column by conkey; INV-26 and INV-31 share
     one allowlist audit that follows calls; INV-27 sweeps public and ledger),
     INV-B5 was added, and the five-column storage-path gap that 0326 closed
     was taken out of INV-D2 and section 10. The figures in those entries
     (14 allowlist-E entries and one allowlist-F entry, 16 path columns, 18
     ledger functions of which one is on allowlist J) were read on a local
     Postgres with migrations 0001-0418 applied; the assertion count in
     section 10 was re-derived from `select plan(47)`. The 38 and 56 file
     counts beside it were not re-derived.

     AMENDED 2026-11-12 (docket T24): INV-A1, INV-A2 and INV-A5 now say
     "ordinary or partitioned" (INV-5, INV-6 and INV-11 sweep relation kinds
     r and p; controls INV-7b and INV-11b), INV-B3 and INV-B4 gained the
     side-effect arm of the allowlist audit (controls INV-30d and INV-30e),
     and INV-B6 and INV-B7 were added with INV-40b, INV-40c, INV-41b and
     INV-41c. The one allowlist-L row, the 19 allowlist-M rows and INV-A1's
     104 org-scoped tables were read on a local Postgres with migrations
     0001-0418 applied, where public holds no partitioned table; the
     assertion count in section 10 was re-derived from `select plan(55)`.

     AMENDED 2026-11-12 (dockets T23 and T24, review round): INV-B3 now
     says the audit reads writes from the raw body and from the body with
     comments removed, and which UPDATE shapes its form takes; INV-B5 gained
     the third thing its census refuses (a body the test's strip pass does
     not follow); INV-B6 and INV-B7 gained the reading of a function's own
     SET clause, and the setting-name census INV-40d with the controls
     INV-41d and INV-41e. The 45 `set_config` calls in 21 functions quoted
     in INV-B6 were read on a local Postgres with migrations 0001-0418
     applied; the assertion count in section 10 was re-derived from
     `select plan(58)`, and the two file counts beside it were counted from
     the manifests in `scripts/security-test.sh` on that date.

     AMENDED 2026-11-12 (docket S62, migration 0420): INV-C8 added. Its
     policy facts were read from migrations 0215, 0322 and 0420 and checked
     by the 0420 test on a local Postgres with migrations 0001-0418 and 0420
     applied. The two file counts in section 10 were counted again from the
     manifests in `scripts/security-test.sh`, which gain one pgTAP file and
     one vitest file with this entry; the assertion count beside them was
     not re-derived.

     AMENDED 2026-11-02, brought up to date with T23 and T24 on 2026-11-13
     (docket S49, migration 0421): INV-B1, INV-B3 and INV-B4 now say a gate
     counts only in code. INV-2, INV-25 and INV-31 match the four gate names
     as whole words (`_sec_inv_gate_re`) on the code skeleton T23's strip
     pass makes (`_sec_inv_strip_re`), the pass INV-27b holds every
     first-party body to; INV-4b and INV-29b were added, and INV-29 and
     INV-32 plant comment-only and string-only probes. INV-B3's grants
     paragraph gained the exception 0310 and 0421 use, INV-B2 names INV-22's
     string-literal residual and gives the measured current state (18
     policies, 15 gated; the figure it had carried since this document's
     first version was 19, 16 gated), and section 10 records the second
     recurrence. The census figures in those entries were read by a scratch
     pgTAP probe on a local Postgres with migrations 0001-0418 and 0421
     applied; the assertion count in section 10 was re-derived from
     `select plan(60)`, and the two file counts beside it were counted from
     the manifests in `scripts/security-test.sh` after main's 0419 and 0420
     were merged in.

     AMENDED 2026-11-14: INV-B3 and INV-B4 gained the structure-or-privilege
     arm of the allowlist audit (controls INV-30f and INV-30g) and the name
     census INV-30h (control INV-30i). That no allowlist entry runs such a
     statement, and that no first-party function has a name outside plain
     lower case, was read by the suite on a local Postgres with migrations
     0001-0423 applied; the assertion count in section 10 was re-derived
     from `select plan(64)`. The two file counts beside it were counted
     again from the manifests in `scripts/security-test.sh`.

     AMENDED 2026-12-06 (docket S67, migration 0501): INV-C10 added, carried
     from the closed PR #517 (its migration shipped as 0501). Its facts were
     checked against 0501 and its two pgTAP files as they are on main. The
     counts in section 10 were not re-derived.

     AMENDED 2026-12-12 (migration 0548): consume_mfa_recovery_code() counts
     each call of the signed-in account in rate_limit_buckets before it
     compares a code (allowlist A's reason for it says so; INV-2 still finds
     auth.uid() in its body). The two file counts in section 10 were counted
     again from the manifests in `scripts/security-test.sh`, which gain one
     pgTAP file with this entry; the assertion count was not re-derived.

     AMENDED 2026-12-12 (migration 0571): INV-B5 now reads `public`, `ledger`
     and `gate`. 0571 adds schema `gate` with two SECURITY DEFINER functions
     owned by postgres (gate.session_meets_mfa, gate.factor_read_state), so
     INV-27 judges their search_path and INV-27b accepts first-party
     functions there and reads their bodies; their posture and grants are
     pinned by the 0571 test. INV-B6 and INV-B7 (INV-40b, INV-40c and
     INV-40d) now read `gate` too, as does test 18 of
     `0359_ledger_flag_carriers.test.sql`; nothing they accept in the other
     schemas changed. No invariant was added, so no number was taken. The
     pgTAP file count in section 10 was counted from the manifest in
     `scripts/security-test.sh`, which gains the 0571 test with this entry
     (it had read 168, behind the manifest); the other two figures beside it
     were not re-derived.

     AMENDED 2026-12-13 (migration 0577): schema `gate` gains a third
     function, gate.aal2_pre_request(), SECURITY INVOKER with an empty
     search_path (INV-27 judges that pin), granted to anon, authenticated
     and service_role; it sets `response.headers` through one quoted
     literal (INV-40d). No invariant was added, so no number was taken. The
     pgTAP file count in section 10 was not re-derived; the manifest in
     `scripts/security-test.sh` gains the 0577 test with this entry.

     AMENDED 2026-12-13 (migrations 0614, 0615, 0616): gate.aal2_pre_request()
     is replaced in place by 0614 and again by 0616 (same attributes, same
     grants; no new function in schema `gate`), and 0615 adds
     public.request_api_config_reload(), a SECURITY INVOKER function with an
     empty search_path that only the service role may execute. No invariant
     was added, so no number was taken. The pgTAP file count in section 10
     was not re-derived; the manifest gains the three tests, one with each
     entry. -->

# Security invariants

The properties that must hold for this system to be considered sound. This is
the specification the tests implement, not a summary of them: when an assertion
and this document disagree, one of the two is a bug and the disagreement has to
be resolved rather than papered over.

## How to read this

Every invariant below is written so it can be **falsified**. "Tenant data is
protected" is not an invariant — nothing observable makes it false. "Every table
in `public` carrying an `organization_id` has row-level security enabled" is:
one counterexample settles it.

Each entry carries four fields.

- **Invariant** — the property, stated as something a counterexample could break.
- **Why it matters** — the concrete failure that follows if it does not hold.
  Where this program found the failure in live code, that is named.
- **Enforced by** — the mechanism that makes it true. A comment is not a
  mechanism.
- **Tested at** — where a violation is caught, with the file and the assertion
  ID. `INV-n` refers to
  [`supabase/tests/security_invariants.test.sql`](../../supabase/tests/security_invariants.test.sql),
  which is the class-wide sweep; per-fix assertions live in the numbered pgTAP
  file for their migration.

Two words are used precisely throughout. **Allowlist** means the test carries an
explicit, reasoned list of exempt members, so a _new_ member fails until someone
adds it deliberately. **Control** means an assertion whose only job is to prove
another assertion can still fail — the counter to a sweep that silently stops
selecting anything.

### The rule that shaped every test here

Assert the property, never a snapshot of current behaviour. This program removed
roughly eight tautological assertions that had been written by transcribing what
the code did, and it found **two pre-existing tests that were defending
vulnerabilities** for the same reason: each asserted the observed (vulnerable)
response instead of the required one, so the hole had a passing test sitting on
top of it. A test that cannot fail is worse than no test, because it buys
confidence without paying for it.

Mutation testing is therefore the gate for this file. Nothing in it is trusted
until a deliberate violation has been shown to turn it red. The record of the
most recent such check is in the invariant test's own header.

---

## 1. Tenant isolation

This is a multi-tenant database where `authenticated` holds table-level
`SELECT`/`INSERT`/`UPDATE`/`DELETE` on nearly every table in `public`, because
that is Supabase's default grant. Table privileges are therefore **not** the
access control. Row-level security is. A table with RLS switched off is not
"awaiting policies"; it is readable and writable by any signed-in user of any
organization from the moment it exists.

### INV-A1 — RLS is enabled on every org-scoped table

- **Invariant**: every table in schema `public`, ordinary or partitioned
  (relation kind `r` or `p`), that has a column named `organization_id` has
  `relrowsecurity = true`. A partitioned table counts in its own right: a
  query through the parent is filtered by the parent's row-level security, not
  by its partitions'.
- **Why it matters**: without it, one tenant reads and writes another's rows
  through PostgREST with no exploit required — just a different `organization_id`
  in the query string.
- **Enforced by**: `alter table ... enable row level security` in the migration
  that creates each table. There is no framework default doing this; it is a
  line someone has to write.
- **Tested at**: INV-5. **Deliberately no allowlist** — there is no defensible
  reason for an org-scoped table to run without RLS, so a failure must be closed
  by enabling RLS, not by adding an exemption. Current state: 104 org-scoped
  tables, 104 with RLS. INV-7 is the control that the `organization_id` detector
  still finds them, and INV-7b plants a partitioned table with an
  `organization_id` and RLS off, which the sweep must name.

Reproduce:

```sql
select c.relname from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attname = 'organization_id'
   and a.attnum > 0 and not a.attisdropped
 where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity;
```

### INV-A2 — RLS is enabled on every other table in `public` too

- **Invariant**: every table in `public`, ordinary or partitioned (relation
  kind `r` or `p`), has `relrowsecurity = true` unless it is on the exemption
  allowlist.
- **Why it matters**: a table without an `organization_id` can still hold data
  worth protecting — rows keyed on `auth.uid()`, platform configuration,
  per-user MFA material. "It has no org column" is not by itself a reason to be
  world-readable.
- **Enforced by**: same as INV-A1.
- **Tested at**: INV-6. The allowlist exists but is **empty**: every table in
  `public` has RLS today. A future non-tenant reference table is the plausible
  exception; adding it is a one-line diff that has to carry a reason.

### INV-A3 — no view reads through RLS as its owner

- **Invariant**: every view in `public` is defined `with (security_invoker =
true)`.
- **Why it matters**: this is the quietest tenant-isolation failure in the
  Postgres/Supabase model. A view executes with the privileges of its **owner**
  unless `security_invoker` is set, and every view here is owned by the role that
  owns the underlying tables. A view without the option therefore selects from
  the base tables with RLS bypassed — a full cross-tenant read of whatever it
  projects, available to anyone holding `SELECT` on the view. It does not error,
  does not log, and looks correct to the developer who tested it inside their own
  organization.
- **Enforced by**: the `with (security_invoker = true)` clause on each
  `create view`. Note the direction of the default: **omitting it is the unsafe
  choice**, which is the same trap as the `EXECUTE TO PUBLIC` default in section 2.
- **Tested at**: INV-8, with an empty allowlist. A view whose `reloptions` are
  null fails, which is the point. INV-10 is the control that the `reloptions`
  probe still reads the option off a real view. Current state: 6 views, all 6
  `security_invoker = true`.

### INV-A4 — no materialized view in `public`

- **Invariant**: there is no relation of kind `m` in `public`.
- **Why it matters**: Postgres does not support RLS on a materialized view at
  all. A matview over tenant tables is an unfilterable cross-tenant copy of that
  data, and its refresh runs with its owner's rights. There is no policy that can
  retrofit isolation onto it.
- **Enforced by**: nothing structural — this is a design constraint the test
  holds in place.
- **Tested at**: INV-9. If a reporting matview is ever genuinely needed it
  belongs in a schema PostgREST does not expose, and this assertion is meant to
  force that conversation rather than allow a quiet `create materialized view`.

### INV-A5 — no policy on an org-scoped table has a literal-true predicate

- **Invariant**: no row in `pg_policies` for an org-scoped table in `public` has
  `qual = 'true'` or `with_check = 'true'`.
- **Why it matters**: `using (true)` on a tenant table is an unrestricted
  cross-tenant read; a literal-true `with check` is an unrestricted cross-tenant
  write. Both are one word long and both look like a placeholder someone meant to
  come back to.
- **Enforced by**: review, plus this sweep.
- **Tested at**: INV-11, over ordinary and partitioned tables, with INV-11b as
  its control on a partitioned one (a planted `using (true)` policy must be
  named). Scoped to org-scoped tables on purpose: a literal true
  is legitimate on a global reference table — `role_default_permissions_select`
  is the live example — and an assertion that failed on that would be reflexively
  neutered, which is how a real assertion gets lost.

---

## 2. The EXECUTE posture on `SECURITY DEFINER` functions — the P0 of this program

### The mechanism, stated plainly

Postgres grants `EXECUTE TO PUBLIC` on every newly created function. `anon`
inherits `PUBLIC`. Therefore **omitting a `GRANT` does not close a function — it
opens it.** Several migrations in this repository assumed the opposite, and one
of them said so out loud: migration 0093 documented a function as "keeping it
closed" while that function was `PUBLIC`-executable for its entire life.

The reach is not theoretical. The anon (publishable) key ships inside the web
bundle and the mobile app binary, so everyone who loads the site holds it.
PostgREST exposes every `EXECUTE`-able function in `public` at
`POST /rest/v1/rpc/<name>`. `SECURITY DEFINER` then runs the body with the
owner's rights, bypassing RLS entirely. "Callable by anon" means "callable by an
unauthenticated stranger with curl, as the table owner".

On top of the `PUBLIC` default, this project runs Supabase's standard
`alter default privileges ... grant execute on functions to anon, authenticated,
service_role`, so affected functions also carry a **direct** `anon=X` ACL entry.
That determines the shape of any fix: revoking from `PUBLIC` alone does not close
`anon`. Both grantees must be named.

Scale of the finding: **95** `SECURITY DEFINER` functions in `public`, **58**
were anon-executable, **15** genuinely exploitable. Migration
[`0318`](../../supabase/migrations/0318_revoke_anon_execute_secdef.sql) closed
those 15 with grants only — zero function bodies changed — so the privilege delta
stayed small and reviewable.

### The other half of the same mechanism — `authenticated` is not a gate either

`anon` is the loud half of this class, not the whole of it. A `SECURITY
DEFINER` body bypasses RLS for a signed-in stranger from another tenant exactly
as thoroughly as it does for an unauthenticated one — and here `EXECUTE`
usually **cannot** be taken away from `authenticated`. The pattern this
repository uses for privileged arithmetic is a `SECURITY INVOKER` RPC that runs
as the user and calls a definer helper as the user (`post_cycle_count` →
0342's `apply_cycle_count_location_delta`; `post_receipt_v2` → the `ensure_*`
bucket seeders). Revoking the grant takes the legitimate caller down with the
attacker; INV-C1 in section 3 is that same fact stated from the availability
side.

**When `EXECUTE` cannot be the control, the body has to be.** A definer
function that any signed-in user may call and that authorizes nothing is a
cross-tenant primitive at `POST /rest/v1/rpc/<name>`, reachable by anyone
holding any account on the platform. No exploit is involved: the caller
supplies a uuid.

That is not a projection either. A catalog sweep of the 0345 head found
**four** functions in exactly that shape, and on 2026-09-02 each was reproduced
from a foreign tenant's session, in a rolled-back transaction:

- `apply_cycle_count_location_delta` (0342) wrote `item_stock_levels` with no
  `auth.uid()`, `has_org_role`, `item_in_org` or `location_in_org` check. A
  **viewer in a different organization** — who could not `SELECT` the holding at
  all — inflated a victim rack from 10 to 5010 and then drained it to 0, leaving
  `inventory_items.quantity_on_hand` at 10 and **zero `stock_movements` rows**.
  Cross-tenant stock corruption with no ledger trail — finding **SP-001**, this
  program's most recent P0.
- `ensure_org_placement_locations` and `ensure_warehouse_placement_locations`
  (0188/0194) let any signed-in user insert `locations` rows into an arbitrary
  tenant, and tell a real warehouse uuid from an unknown one — finding
  **SP-059**.
- `_cycle_count_location_facts` (0342) resolved **any** location uuid to its
  owning organization, warehouse, kind and `deleted_at` for any signed-in
  caller — a read RLS denies. Closed by migration
  [`0350`](../../supabase/migrations/0350_location_facts_gate_and_catalog_metadata.sql).

The first three are closed by migration
[`0346`](../../supabase/migrations/0346_gate_secdef_stock_helpers.sql). All four
shipped green: every per-migration test passed, `pnpm security:test`
passed, and this file's own sweep passed — because until INV-25 there was not
one `has_function_privilege('authenticated', …)` probe anywhere in it. Reading
section 2 as "the anon posture" is what let 0342's helper stand from 0342 to
0346. The rule is the one below, and it is stated for both roles.

### INV-B1 — no ungated SECURITY DEFINER function is anon-executable

- **Invariant**: every `SECURITY DEFINER` function in `public` that can be
  invoked as an RPC and that `anon` can execute is on an explicit allowlist, and
  every allowlist entry carries its own authorization gate inside its body.
- **Why it matters**: this is the class the P0 belonged to. The 15 exploitable
  functions included an unauthenticated cross-tenant `DELETE` of every read
  notification in every organization, an account-existence oracle that makes
  credential stuffing efficient, a rate-limit primitive that let a stranger lock
  a named victim out of password reset for weeks, and anonymous row injection of
  `locations` rows into an arbitrary tenant.
- **Enforced by**: explicit `revoke execute ... from public, anon` in migration
  0318, plus an in-body gate (`auth.uid()`, `has_org_role`, `has_permission`,
  `is_org_member`) on each function that legitimately stays open. The gate
  must be in the function's code: a name in a comment, in a quoted string or
  inside a longer name is not a gate (S49).
- **Tested at**: INV-1 (the sweep), INV-2 (the allowlist polices itself),
  INV-3 (no stale entries), INV-4 (control), INV-4b (INV-2's mutation control:
  it plants two allowlisted probes, one that names the gates only in a comment
  and a string, which must be caught, and one that calls `is_org_member` after
  a comment with a quote in it, which must not). Per-function posture for the
  15 fixed functions is pinned in
  [`0318_secdef_grants.test.sql`](../../supabase/tests/0318_secdef_grants.test.sql).

Two design points in that test are load-bearing.

**Trigger-returning functions are excluded, and it is not a loophole.** A
function returning `trigger` cannot be invoked as an RPC: PostgREST refuses to
expose it and Postgres refuses a direct call. The exclusion is a property of the
return type, not an observation about today's catalog — which is precisely why
**17 of the original 58 were never exploitable**.

**The allowlist cannot be used as a bypass.** INV-2 requires every allowlisted
function to reference an authorization gate in its own body. Adding a name to
the allowlist for an ungated function fails INV-2 instead of buying an exemption.
Since S49 the reference must be code: INV-2 reads each body through the
test's strip pass (`_sec_inv_strip_re`, which turns `--` and `/* */` comments
into a space and single-quoted strings into `''` in one left-to-right pass)
and then looks for the four names as whole words (`_sec_inv_gate_re`), so a
gate named only in a comment or an error message buys nothing. INV-2 names
its offenders in the failure output.

Current state: 42 anon-executable `SECURITY DEFINER` functions — 17
trigger-returning (not RPC-invocable) and 25 RPC-invocable with in-body gates,
each listed with its reason in the test.

Reproduce:

```sql
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       (p.prorettype = 'trigger'::regtype)       as trigger_only
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.prosecdef
   and has_function_privilege('anon', p.oid, 'execute')
 order by 3, 1;
```

`has_function_privilege` resolves inherited privileges, so that single probe
catches a direct `anon=X` grant, a `PUBLIC` grant `anon` would inherit, **and** a
null ACL — which is itself `PUBLIC`-executable, and is what a
`drop function; create function` silently reinstates.

### INV-B2 — anon/PUBLIC-reachable write policies consult identity or deny outright

- **Invariant**: every `INSERT`/`UPDATE`/`DELETE`/`ALL` policy in `public` whose
  role list includes `anon` or `public` either references an identity or
  authorization helper in its predicate, or is a literal `false`.
- **Why it matters**: a policy created without `TO <role>` applies `TO PUBLIC`,
  which includes `anon`. That is normal here and mostly harmless _because_ the
  predicates gate on identity — which means the role list is not the control, the
  predicate is. A public-role write policy whose predicate consults neither
  identity nor authorization is an unauthenticated write, and it would look
  unremarkable in a migration diff.
- **Enforced by**: the predicate on each policy.
- **Tested at**: INV-22, with INV-23 as the control that the population being
  judged is non-empty. Current state, measured on 2026-11-13 (migrations
  0001-0418 and 0421): 18 such policies — 15 gated, 3 explicit denies (the
  `mfa_recovery_codes_no_*` idiom that makes that table trigger-write-only).
  One residual, named since S49: INV-22 searches the deparsed predicate,
  which carries no comment but can carry a string literal, so an identity
  name inside a quoted string in a predicate would still count as a gate.
  INV-22 does not strip strings; a predicate is short enough that a reviewer
  reads it whole. All 15 gated policies are still gated with their strings
  removed, so none passes on a string alone.

### INV-B3 — no ungated SECURITY DEFINER function is authenticated-executable

- **Invariant**: every `SECURITY DEFINER` function in `public` that can be
  invoked as an RPC and that `authenticated` can execute either names an
  authorization gate (`auth.uid()`, `has_org_role`, `has_permission`,
  `is_org_member`) in its own code (not in a comment, a quoted string or a
  longer name, S49), or is on **allowlist E** — the
  `_sec_inv_auth_secdef_nogate_allow` table in the invariant test, every entry
  of which is a read-only predicate that writes nothing. (Go by the table name:
  the test file currently letters two blocks `E`, this one and the storage
  path-gap list.)
- **Why it matters**: it is INV-B1's failure one role along, and it produced
  this program's most recent P0 — SP-001, described above: a cross-tenant
  `item_stock_levels` write, with no movement row, callable by a viewer in
  another organization. If anything the authenticated half is the worse of the
  two: `anon` held no `EXECUTE` on any of those four functions, so the only role
  that could reach them was the one every signup hands out.
- **Enforced by**: an in-body gate, written the way 0331, 0341, 0346 and 0350
  write it. `auth.uid() is null` means a `service_role`/`postgres` connection
  and keeps the historical behaviour unchanged. That branch is not reachable
  from the internet only because each of these migrations also re-states
  `revoke all ... from public, anon` — the null-`auth.uid()` shortcut is exactly
  as safe as that revoke and no safer. Every authenticated caller must then pass
  an explicit role or ownership check. 0346's
  arithmetic helper needs **both** halves — `has_org_role(p_org_id, 'manager')`
  *and* `item_in_org`/`location_in_org` — because a role check on the
  caller-supplied org alone still lets a manager of org B write a row tagged
  org B against org A's item and rack. 0350's `_cycle_count_location_facts`
  takes no org argument at all, so it gates on the org of the **location it
  looked up**.

  Grants are not the mechanism here and must not be pressed into being one:
  revoking `EXECUTE` from `authenticated` breaks the `SECURITY INVOKER` RPC
  that legitimately calls the helper (INV-C1). That is why each of these
  migrations re-states its `grant execute ... to authenticated, service_role`
  unchanged and puts the entire fix in the body.

  The one exception is a helper that nothing evaluates as the user: no policy
  names it, no `SECURITY INVOKER` function calls it, and no app path calls it.
  Revoking `authenticated`'s `EXECUTE` on such a helper breaks nothing, so it
  may lose the grant instead of gaining a gate. 0310 did that for
  `account_is_disabled`, and 0421 (S49) for `user_can_see_item_category` once
  `categories_select` stopped calling it. The condition is checked, not
  assumed: 0421's test (S4) asserts that no policy names the function, that
  nothing depends on it and that no other function's code calls it, and S2
  and S5 that only `postgres` and `service_role` may execute it.
- **Subject gates (S53, 0508)**: `user_can_access_warehouse` and
  `user_can_access_inventory` left allowlist E. They answer only when the
  person asked about is the caller (`auth.uid()`), the caller is an admin of
  the warehouse's organization, or the request carries the service role;
  anyone else named gets false. That check is in their own code, so INV-25
  judges them on their bodies. Code that asks about another member
  (`assign_picking`'s picker check, the New order request audience in
  `_notify_order_request_changes`, the purchase order notice reader
  `_notify_po_readable_by`, and since 0524 the cycle count assignee rule
  `_cycle_count_assignee_block`) calls the definer-only twins
  `_subject_can_access_warehouse` / `_subject_can_access_inventory` (no API
  role may execute them). INV-43 holds every function body and policy to
  passing the caller (`auth.uid()` in any wrapping, or a variable the body
  declares once from it and never changes by `:=`, a `v = ...` statement,
  INTO, a FOR or FOREACH loop or a second declaration; forms the text cannot
  tell apart count as not the caller), with INV-43b as its control. INV-44
  allows only those four functions and `_return_replacement_warehouse_gate`
  (0546: the replacement's warehouse gate, which asks about the subject an
  RMA function passes it; no API role may execute it) to name a twin (no
  other function, view or policy), with INV-44b as its control. Operator SQL with no sign-in gets
  false from the public gates and should call the twins.
  The fourth is reached at the manager floor, not the admin floor of the
  public gates. No API role may execute `_cycle_count_assignee_block`, but
  two functions `authenticated` may execute reach it,
  `cycle_count_assignee_block` and `cycle_count_assignee_options` (0524), and
  both ask `has_org_role(organization, 'manager')` of their caller first, the
  floor `assign_cycle_count` asks. `assign_cycle_count` and
  `force_reassign_cycle_count` reach it too, through
  `_assert_cycle_count_assignee`, after their own manager check. So a manager
  of an organization, who is not an admin, learns for a member of that
  organization whether they can be assigned a count in given warehouses of
  it: that is, which of its warehouses a staff member can write, and whether
  a member holds `stock:adjust`. Nothing about another organization is
  answered (a person outside it is always `not_member`; a count or warehouse
  outside it is refused). This was decided for the lists that show only
  people who can count a count (docket item B93, open question 4 of its
  plan, accepted 2026-11-02).
- **Tested at**: INV-25 (the sweep), INV-26 (allowlist E polices itself: no
  stale entry, and no entry that writes), with INV-29, INV-30, INV-30b and
  INV-30c as the controls. What INV-26 judges:
  - the entry's own body **and every first-party function it reaches through
    calls**, followed until no new function appears (first-party: a
    non-extension function in `public` or `ledger`). A call is a name followed
    by `(` in the body with comments and quoted text removed; a bare name
    resolves through the caller's own pinned `search_path`;
  - the write forms `INSERT INTO`, `MERGE INTO [ONLY]`, `UPDATE [ONLY]` of a
    table in any schema (under any qualifiers, each name bare or
    double-quoted, with or without `*` or parentheses around the name),
    `DELETE FROM [ONLY]` and `TRUNCATE`, read from the raw body so a write
    inside a `format()` string counts, and from the body with comments
    removed so a comment between two words of a form is read as the space it
    is, plus `EXECUTE`;
  - a **side effect that is not a table write**: a setting changed
    (`set_config`, or a `SET` or `RESET` statement), a sequence moved
    (`setval`, `nextval`), a notification sent (`pg_notify`, `NOTIFY`) or an
    advisory lock taken, the function's name bare or double-quoted. A
    setting changed inside a helper stays changed for the rest of the
    caller's transaction, and `request.jwt.claim.sub` is what `auth.uid()`
    reads;
  - a **statement that changes structure or privileges**, where a statement
    starts: `ALTER`, `GRANT`, `REVOKE`, `CREATE`, `DROP`, `COMMENT ON`, and
    with them `REFRESH MATERIALIZED VIEW`, `REINDEX`, `LOCK`, `SECURITY
    LABEL` and `REASSIGN OWNED`. A read-only predicate runs as its owner for
    every signed-in member and has no reason to run any of them;
  - a reached function with **no first-party body** (another schema, or an
    extension member anywhere) cannot be read, so it must carry a reasoned row
    in **allowlist K** (`_sec_inv_external_callee_allow`; one row today,
    `auth.uid`). A K row whose function is gone, or that no entry reaches any
    more, fails as stale.

  The audit is one view, read by INV-26, INV-30, INV-30c, INV-30e, INV-31 and
  INV-32. INV-30b plants one probe per write form and reads that must not
  match, and INV-30d does the same for the side-effect forms. INV-30e plants
  an entry that sets `request.jwt.claim.sub`, one that reaches a notification
  two calls down and one that runs `SET LOCAL`; each must be named, and an
  entry that only reads the setting must not be. INV-30f plants one probe per
  structure-or-privilege form and reads that must not match, and INV-30g
  plants an entry that alters a table, one that reaches a `GRANT` two calls
  down and one that runs `CREATE`; each must be named, and an entry that only
  names the words must not be.
  The call walk reads a called name as a plain lower-case one, so INV-30h
  holds every first-party function in `public` and `ledger` to such a name
  (a function created under a double-quoted name with a capital letter would
  be a callee the walk does not follow), and INV-30i plants two names it must
  refuse and one it must accept.
  INV-30c plants entries whose own bodies write nothing and that reach a
  writer one, two and three calls down, a function that runs `EXECUTE`, an
  extension function in another schema, and a bare extension function through
  a callee's own `search_path`, and one entry that writes with a comment
  between the table and `SET`; each must be named. INV-29 and INV-30 plant
  their own probes
  inside the rolled-back transaction — an ungated definer function granted to
  `authenticated`, a stale allowlist row, and an allowlist row naming a
  function known to write — so INV-25 and INV-26 are proven able to fail on
  *every* run rather than once at review time. The audit reads text, through
  one pass that takes comments and quoted literals out of a body; INV-B5's
  census refuses a first-party body that pass does not follow, so for those
  bodies the text read is the code that runs. Not seen by the audit, as for
  every text census in that file: a call made through dynamic SQL (refused
  separately: `EXECUTE` in an entry or in a callee withdraws the exemption),
  an operator, a cast, a trigger or a view; of `pg_catalog`'s functions only
  the side-effect forms are judged.
  Since S49, INV-25 reads each body through the same strip pass and then
  `_sec_inv_gate_re` (comments and quoted strings do not count, the four
  names are matched as whole words) and
  names its offenders; INV-29 also plants probes that name every gate only
  in comments, only in a quoted string and only inside longer names, all of
  which must be caught, and one that calls `has_org_role` after a comment
  with a quote and a string with `--` in it, which must not; INV-29b checks
  the expression's lexical rules on ten samples, the way INV-30b checks the
  writer detector. Per-function posture is pinned
  in
  [`0346_gate_secdef_stock_helpers.test.sql`](../../supabase/tests/0346_gate_secdef_stock_helpers.test.sql)
  and
  [`0350_location_facts_gate_and_catalog_metadata.test.sql`](../../supabase/tests/0350_location_facts_gate_and_catalog_metadata.test.sql).

Three design points in that pair of assertions are load-bearing, the same way
the trigger-return exclusion and the self-policing allowlist are under INV-B1.

**The allowlist cannot be used as a bypass, and it is not a place to park a
writer.** Its 14 entries are read-only predicates — the `*_in_org` FK-org
guards, `module_enabled`, `org_can_enable_module` — that RLS
policies and other function bodies evaluate *as the user*, which is precisely
why INV-C1 requires them to keep `authenticated` `EXECUTE`. Each answers a
boolean about a caller-supplied uuid — `assert_location_in_org` returns void and
raises instead, which is the same answer with a different calling convention.
`org_effective_tier` is not on the list: only its owner and `service_role` may
run it. **None writes**, and that is the property the
exemption is bought with: INV-26 withdraws it the day one of them grows a write
or a side effect, or starts calling something that has one, and INV-30,
INV-30c and INV-30e prove INV-26 can still see that happen.

**An attribute-returning entry is a smell, not a category.**
`_cycle_count_location_facts` was the single allowlist-E entry that returned
attributes rather than a boolean — org, warehouse, kind and `deleted_at` for
any location uuid — and it leaked all four across tenants. It is no longer
exempt: 0350 gave it `post_cycle_count`'s own `has_org_role` gate, so INV-25
now judges it on its body like everything else. "Reading past RLS is the point"
justifies the `SECURITY DEFINER`; it never justified the missing authorization
check.

**A gate named in a comment is not a gate, and a predicate about a user
belongs in the zero-argument set form.** Since S49 the sweep reads a body's
code only: a gate name in a comment, a quoted string or a longer name does
not count. `user_can_see_item_category` (0310) is a predicate about the user
it is given. 0421 moved
`categories_select` onto zero-argument sets that read `auth.uid()`
themselves: the two category sets `inventory_items_select` already read
(0229) and the membership set `stock_movements_select` reads. It took
`authenticated`'s `EXECUTE` away from the function under the exception
above, so the function left INV-25's population. The lesson for the next
helper: a policy should read sets that derive the user from the session,
not pass `auth.uid()` into a function that takes a user id and that
`authenticated` may execute. The strip pass reads only bodies INV-27b
accepts: a body with a form the pass does not follow (an `E''` string with
`\'`, a dollar-quoted literal, a comment inside a comment, a quote left once
the pass is done) is refused there. And a name proves a gate is called, not
that the call decides anything.

Reproduce (the `authenticated` twin of the INV-B1 query above; the body is read
the way INV-25 reads it, comments and quoted strings removed first):

```sql
select p.proname,
       pg_get_function_identity_arguments(p.oid) as args,
       (regexp_replace(p.prosrc,
                       $re$/\*(?:[^*]|\*+[^*/])*\*+/|--[^\n\r]*|(')(?:[^']|'')*(')|("(?:[^"]|"")*")$re$,
                       ' \1\2\3 ', 'g')
          ~* $re$\m(auth\.uid|has_org_role|has_permission|is_org_member)\M$re$)
         as gated_in_body
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.prosecdef
   and p.prorettype <> 'trigger'::regtype
   and has_function_privilege('authenticated', p.oid, 'execute')
 order by 3, 1;
```

### INV-B4 — the same rule holds in the `ledger` schema

- **Invariant**: every `SECURITY DEFINER` function in `ledger` that
  `authenticated` can execute names an authorization gate in its own code (not
  in a comment or a quoted string, S49), or is on **allowlist F**
  (`_sec_inv_ledger_secdef_nogate_allow`), every entry of which is a read-only
  predicate.
- **Why it matters**: PostgREST does not publish `ledger` (0359), but that
  schema is not private. `authenticated` holds `USAGE` on it and `EXECUTE` on
  its bodies, because the `SECURITY INVOKER` public wrappers call them as the
  user. A definer function there is one invoker call away from any signed-in
  user. 0371 added the first definer WRITER there,
  `ledger.apply_holding_delta`, and INV-25 sweeps `public` only, so without
  this a future ungated ledger writer would be invisible to the suite.
- **Enforced by**: an in-body gate, the INV-B3 shape. `apply_holding_delta`
  checks, for a user caller: `ledger.active()` (so it runs only inside a
  ledger RPC), staff+ of the item's own org, the location in that org, and
  manager+ or `caller_can_write_location`. The one allowlisted entry,
  `ledger.cycle_count_line_superseded` (0369), returns a boolean, writes
  nothing, and answers only inside a ledger transaction. The four `ledger.kit_*`
  helpers of the staff hand-out path (0525: `kit_for_staff_hand_out`,
  `kit_hand_out_key`, `kit_hand_out_key_begin`, `kit_hand_out_key_done`) each
  check in their own body `ledger.active()`, the staff role in the
  organization (`has_org_role`) and `bundles:distribute` there
  (`has_permission`); none is allowlisted.
- **Tested at**: INV-31 (the sweep, reading bodies through the same strip
  pass and `_sec_inv_gate_re` as INV-25, plus allowlist F's own audit, which
  is the view INV-26 reads: no stale entry, and no entry that writes, runs
  `EXECUTE` or has a side effect, reaches a function that does, or reaches a
  function with no first-party body that allowlist K does not list) and
  INV-32 (plants an ungated definer probe in `ledger`, two that name the
  gates only in a comment or only in a quoted string, and a stale allowlist
  row; all must be caught). INV-30c plants an allowlist-F entry that reaches
  a writer, and INV-30e one that runs `SET LOCAL`. The
  helper's gate is pinned line by line in
  [`0371_holdings_staff_scope.test.sql`](../../supabase/tests/0371_holdings_staff_scope.test.sql)
  (section F), each line killed by its own live mutation.

### INV-B5 — every first-party function pins `search_path`

- **Invariant**: every non-extension function in `public`, `ledger` and `gate`
  sets `search_path` in its own definition, unless **allowlist J**
  (`_sec_inv_search_path_allow`) lists its exact signature with a reason and
  the function is `SECURITY INVOKER` with no `EXECUTE` for `anon`,
  `authenticated` or `service_role`. Every first-party function (non-extension,
  owned by `postgres`) lives in `public`, `ledger` or `gate`, and none there
  has an SQL-standard body (`BEGIN ATOMIC`, or `RETURN` with no `AS` string) or a
  body the invariant test's strip pass does not follow: a backslash-escaped
  quote inside an `E''` string, a dollar-quoted literal, a block comment
  inside a block comment, a quote left once the pass is done,
  `standard_conforming_strings` in the function's own `SET` clause, or a
  language other than SQL or PL/pgSQL.
- **Why it matters**: an unpinned function resolves unqualified names through
  its caller's `search_path`. Under `SECURITY DEFINER` that is a
  privilege-escalation primitive; under `SECURITY INVOKER` it is a correctness
  hazard. `ledger` is first-party: `authenticated` holds `USAGE` and `EXECUTE`
  there. So is `gate` (0571): `anon`, `authenticated` and `service_role` hold
  `USAGE` there, and each of its two functions is `SECURITY DEFINER` with
  `EXECUTE` for one API role; their posture and grants are pinned in
  [`0571_gate_schema_and_helper.test.sql`](../../supabase/tests/0571_gate_schema_and_helper.test.sql)
  (H1 to H6). A first-party function in a schema the sweep does not read would go
  unjudged, and a trigger function fires for a role with no `USAGE` on its
  schema, so `USAGE` is not the test. An SQL-standard body stores an empty
  `prosrc`, which every text census in the invariant test reads. Those
  censuses read a body as SQL or PL/pgSQL text, through one pass that knows
  comments, plain quoted literals and double-quoted identifiers; past a form
  it does not know, it would take code for a literal or a comment, or the
  reverse, and every census would misread the rest of that body. Each such
  form has a plain spelling the pass does follow (a doubled quote, a plain
  literal, one comment after another).
- **Enforced by**: the `SET` clause in each function's definition (0329, and
  0350 for the stragglers). Extension members are never altered: an
  `ALTER FUNCTION` on one is undone by the next `ALTER EXTENSION ... UPDATE`.
  The one exemption is `ledger._seal`
  ([`0373`](../../supabase/migrations/0373_draw_provenance.sql)): it runs only
  under its one caller, the pinned `SECURITY DEFINER` draw engine, every name
  in its body is schema-qualified, no API role may execute it, and a `SET`
  would cost a setting save and restore per recorded draw.
- **Tested at**: INV-27 (the sweep, naming offenders, plus allowlist J's own
  audit: an entry whose function is gone or pinned now, or that is
  `SECURITY DEFINER` or executable by an API role, fails), INV-27b (the
  first-party census: a function outside the three schemas, an SQL-standard
  body, or a body the strip pass does not follow, each by name), INV-28 (the
  population is not empty in `public` or in `ledger`, and the unpinned detector still
  fires on the excluded extension members) and INV-28b (plants an unpinned
  `ledger` function, an unpinned second overload of the allowlisted name,
  three bad allowlist-J rows, a function in a new schema, an SQL-standard
  body, and one function per form the pass does not follow; each must be
  named, and a function that holds only what the pass does follow, a plain
  literal that ends in a backslash among it, must not be; the language test
  cannot be planted, and is shown to fire on the extension members the
  census leaves out). Allowlist J is keyed on the full signature, so a new
  overload earns its own exemption.
  `_seal`'s posture is pinned in
  [`0373_draw_provenance.test.sql`](../../supabase/tests/0373_draw_provenance.test.sql)
  (A13).

### INV-B6 — only listed functions set an identity setting

- **Invariant**: every non-extension function in `public`, `ledger`, `storage`,
  `graphql_public` and `gate` that sets `request.jwt.*`, `role` or
  `session_authorization`, in its body (through `set_config`, or a `SET` or
  `RESET` statement) or through its own `SET` clause, is on **allowlist L**
  (`_sec_inv_identity_setter_allow`), keyed on its full signature with a
  reason, and none of them is executable by `anon` or `authenticated`. Every
  `set_config` call in those schemas names its setting with one quoted
  literal.
- **Why it matters**: `auth.uid()` reads `request.jwt.claim.sub` and
  `request.jwt.claims`, and `role` is who a statement runs as. Every RLS policy
  and every in-body gate in sections 1 to 3 answers for that identity, so a
  function that sets it decides who the rest of the transaction acts as, and
  a function created with `SET role = ...` runs its own body as that role. The
  flag censuses (`stockpilot.ledger`, `stockpilot.order_submit`,
  `stockpilot.return_exchange`, `stockpilot.draw_scope`) cover the
  `stockpilot.*` settings only.
- **Enforced by**: there is one such function,
  `public.exception_evidence_record`
  ([`0375`](../../supabase/migrations/0375_exception_evidence.sql)). It is
  `service_role` only and its body refuses `authenticated` and `anon`. It puts
  the uploader's id in the request claims for two helper calls that answer for
  `auth.uid()`, with `is_local = true`, and puts the previous values back
  before anything is written. PostgREST does not expose `set_config`, and no
  API-callable function runs dynamic SQL
  (`0359_ledger_flag_carriers.test.sql`, test 73). No function carries a
  `SET` clause that names one of these settings.
- **Tested at**: INV-40b (the census: an unlisted setter, a stale allowlist-L
  row, or a listed function that `anon` or `authenticated` may execute fails,
  each by name) and INV-41b (plants an unlisted `set_config` and an unlisted
  `SET LOCAL ROLE`, three bad allowlist-L rows, and a function that only reads
  the setting, which must not be named; and six more unlisted setters, one
  per way of writing it: a `SET role` clause, `set_config` under a
  double-quoted name, `set_config` straight after a comment, `SET LOCAL
  session_authorization`, `SET LOCAL "role"`, and `set_config` after a
  comment that a carriage return has ended). The census reads a
  function's `SET` clause from `pg_proc.proconfig`, and its body with
  comments removed and quoted text kept, so it reads a `set_config` name out
  of one quoted literal. INV-40d is what makes every name readable that way:
  it refuses a `set_config` call whose first argument is anything else (two
  literals joined, a literal continued on the next line, an `E''` string, a
  variable, a call), where test 18 of `0359_ledger_flag_carriers.test.sql`
  refuses one that does not start with a quote. All 45 calls in 21 functions
  pass one literal. INV-41d plants one function per refused shape and one
  that must not be named. INV-41e proves the `SET`-clause forms one by one
  on the text `pg_proc.proconfig` holds, because the role the tests run as
  can plant a `SET role` clause (INV-41b does) and no other of them. The
  function's own posture is pinned in
  [`0375_exception_evidence.test.sql`](../../supabase/tests/0375_exception_evidence.test.sql)
  (G7, G12).

### INV-B7 — only listed functions raise a transaction flag

- **Invariant**: every non-extension function in `public`, `ledger`, `storage`,
  `graphql_public` and `gate` that sets a `stockpilot.*` setting, in its body
  (through `set_config` with a literal name, or a `SET` statement) or through
  its own `SET` clause, is on **allowlist M** (`_sec_inv_flag_setter_allow`)
  for that flag, and every row of the list still matches a function body or
  `SET` clause.
- **Why it matters**: a `stockpilot.*` setting is a flag that a guard, a
  policy or a trigger reads to tell a write made inside one of this schema's
  functions from a direct one (the ledger guards, the `order_submissions`
  insert policy, the order top-up helper, the exchange item rule, the
  `updated_at` trigger, the `idempotency_keys` guard). A function that raises
  a flag opens that guard for whatever it then does. Four flags also have a
  census in the test of the migration that introduced them; this list holds
  all eight, and a flag invented later has to be added to it.
  `stockpilot.idempotency_write` (0464, 0466) carries the transaction id, not
  a fixed value: the `idempotency_keys` guard admits an API role's write only
  when it equals `pg_current_xact_id()`, so a value left from another
  transaction never opens it.
- **Enforced by**: each writer raises its flag around its own statements and
  puts the previous value back before it returns. No Data API identity can set
  a setting directly: PostgREST runs one statement per request and does not
  expose `set_config`, no API-callable function runs dynamic SQL
  (`0359_ledger_flag_carriers.test.sql`, test 73), and every `set_config`
  call names its setting with one quoted literal, so none takes a setting's
  name from its caller (INV-40d, described under INV-B6; test 18 of the same
  file).
- **Tested at**: INV-40c (the census, against all 23 pairs of the eight flags:
  an unlisted pair or a stale row fails, by name) and INV-41c (plants an
  unlisted `set_config`, an unlisted `SET LOCAL` of a new flag, a flag name
  finished at run time and two bad allowlist-M rows; a function that only
  reads a flag must not be named; and three more unlisted setters:
  `set_config` under a double-quoted name, `SET LOCAL` with a comment inside
  it, and a flag whose name has a third part, which is read whole). The
  `SET`-clause form is proved by INV-41e. Per flag: `0359` test 17, `0391`
  G5, `0397` A1b, INV-40, and `0464` P6 with `0466` P3 and G8.

---

## 3. RLS-versus-privilege interaction — the hazard that shapes every fix

### INV-C1 — a function named inside an RLS policy keeps `authenticated` EXECUTE

- **Invariant**: every function referenced from inside an RLS policy predicate
  retains `EXECUTE` for `authenticated`.
- **Why it matters**: **RLS policies are evaluated with the querying role's
  privileges.** Revoking `EXECUTE` on a helper that a policy names does not make
  the policy stricter — it makes every write through that policy fail with
  "permission denied for function". The `*_in_org` helpers are referenced inside
  25 or more write policies spanning stock, locations, receipts, purchase orders,
  orders and scheduling, so a single well-meaning "revoke everything from
  everyone" sweep is a total write outage.

  This is not a projection. It was proven empirically during the program: a
  mutation that added `authenticated` to the Group-2 revoke list in 0318 **took
  12 test files down**. That measurement is why 0318 is split into two groups
  with different treatments, and why the `authenticated` retentions are asserted
  as loudly as the `anon` revocations.

- **Enforced by**: the explicit `grant execute ... to authenticated, service_role`
  after each revoke in 0318. The explicit re-grant is not decoration: on a
  database where the surviving privilege happened to be `PUBLIC`-derived rather
  than direct, `revoke ... from public` would remove the very privilege the
  migration means to keep.
- **Tested at**: `0318_secdef_grants.test.sql` asserts `authenticated` **retains**
  `EXECUTE` on all 10 Group-2 functions, individually and as a sweep;
  `0322_quantity_guards_avatar_scope_override_clears.test.sql` does the same for
  `my_warehouse_ids()`, which policies added in 0321 and 0322 both name.

The generalization worth carrying forward: **a privilege change on a function
that a policy references is an availability change, not only a security change.**
Both directions need an assertion, and the outage-guard half is the one that will
actually fire.

### INV-C2 — the catalog, not the migration text, is the source of truth

- **Invariant**: any claim about whether a function is `SECURITY DEFINER` or
  `SECURITY INVOKER` is read from `pg_proc.prosecdef`.
- **Why it matters**: during 0318 two helpers were triaged as "service_role
  only" on the strength of migration comments, and closing `authenticated` on
  them would have broken stock adjustments, bundle assembly and distribution,
  cycle-count posting and PO receiving. The catalog said `SECURITY INVOKER` while
  a comment in the migration body said the opposite — migration 0292's
  `apply_level_delta` body contains the phrase "Use SECURITY DEFINER helper" in a
  comment while the function itself is declared `security invoker`.
- **Enforced by**: process, plus structural assertions that pin the precondition
  rather than leaving it in prose.
- **Tested at**: `0318_secdef_grants.test.sql` asserts `apply_level_delta` and
  `post_receipt_v2` are `SECURITY INVOKER` — the reason the `ensure_*` helpers
  must keep `authenticated` — and that all five `_notify_recipients` callers are
  `SECURITY DEFINER`, which is the reason closing `authenticated` on that helper
  is safe.

### INV-C3 — no API-callable `SECURITY INVOKER` code touches `item_stock_levels`

- **Invariant**: no function in `public` or `ledger` that `authenticated` can
  execute is `SECURITY INVOKER` and references `item_stock_levels` in its body
  (comments stripped).
- **Why it matters**: the table's SELECT is warehouse-scoped for every role
  below manager (AR-2). Invoker code runs under that scope, and a statement
  that reads the row fails in the wrong way when the row is outside it: a
  conditional `UPDATE` matches 0 rows and the RPC raises its own
  `insufficient_stock`; an `INSERT ... ON CONFLICT` raises a raw "new row
  violates row-level security policy"; a sum comes up short with no error at
  all. The failure is silent or misleading, never a clean refusal.
- **Enforced by**: every holdings statement runs in `SECURITY DEFINER` code:
  `ledger.apply_holding_delta` (0371, for `adjust_stock`/`transfer_stock`),
  `apply_level_delta` (0331), `apply_cycle_count_location_delta`,
  `_cycle_count_org_stock_sum`, `tg_seed_initial_level`,
  `compensate_opening_stock`, `open_item_stock` and `_opening_stock_location`
  (a new item's opening holding, written with its on-hand and its 'initial'
  movement). The invoker ledger bodies keep only the item lock, the
  gates, the on-hand update and the movement row.
- **Tested at**: INV-33 (the sweep) and INV-34 (plants an invoker reader,
  which must be caught, and a function that names the table only in a
  comment, which must not). Behaviourally, section E of
  [`0371_holdings_staff_scope.test.sql`](../../supabase/tests/0371_holdings_staff_scope.test.sql)
  replaces the SELECT policy with one that hides every holding from staff and
  shows staff adjust and transfer still succeed.

### INV-C4 — no `FOR ALL` policy widens a warehouse-scoped SELECT

- **Invariant**: no permissive `FOR ALL` policy exists on a table whose
  permissive SELECT policy is warehouse-scoped (its qual calls
  `my_warehouse_ids`, `user_can_access_warehouse`,
  `user_can_access_inventory`, an `rls_inv_read_*` helper or
  `rls_exc_holding_location_ids`), except the entries of **allowlist G**.
- **Why it matters**: a `FOR ALL` policy's `USING` clause also applies to
  SELECT, and permissive policies OR together. `item_stock_levels_write`
  (0202, `FOR ALL`, staff floor) therefore gave every staff member every
  warehouse's holdings while `item_stock_levels_select` looked scoped. Nothing
  in the catalog flagged it; it was found by review (2026-09-25) and closed by
  0371, which split it into `FOR INSERT` and `FOR UPDATE` policies.
- **Enforced by**: write policies on scoped tables are written per command.
  Allowlist G holds one entry: `warehouses` (its admin `USING` is narrower
  than its SELECT, so it cannot widen reads). Since 0491 `purchase_orders`
  has `purchase_orders_insert` and `purchase_orders_update`, each needing the
  writer floor (a manager or `purchase_orders:manage`),
  `purchase_orders:read` and, below manager, write access to the
  destination's warehouse (`user_can_access_warehouse(..., 'write')`, where
  the read policy asks `my_warehouse_ids()`: a viewer reads their
  warehouses' purchase orders and changes none of them), with no `DELETE`
  policy (`DELETE` is revoked, 0360). `purchase_order_items` has `_insert`,
  `_update` and `_delete`, which need the parent purchase order readable by
  the caller and, below manager, its destination's warehouse writable; the
  recurring template write policies take the same rule. Lines and templates
  stay readable by every member (`purchase_order_items_select` and
  `recurring_po_templates_select` are unchanged). A purchase order
  attachment, row and stored file, is read, added and removed only on a
  purchase order the caller may read (the writes also keep the writer
  floor), not by the write-level warehouse rule. `next_po_number` is
  `SECURITY DEFINER` with its own gate (a manager or
  `purchase_orders:manage`; with no user, only the service role and a call
  with no request claims), so PO numbers count every purchase order whatever
  the caller may read. Purchase orders are read through
  `purchase_orders_select` alone. These rules read the destination's
  warehouse from `locations.warehouse_id`, so
  `tg_location_warehouse_move_guard` (`BEFORE UPDATE OF warehouse_id` on
  `locations`) lets only a manager move a place to another warehouse.
- **Tested at**: INV-35 (the sweep, plus a stale-entry audit of allowlist G)
  and INV-36 (plants a scoped table with a `FOR ALL` policy and a stale
  allowlist row; both must be caught). 0371's own test pins the exact policy
  set on `item_stock_levels` (A1-A4), and 0491's
  ([`0491_purchase_order_access_by_warehouse.test.sql`](../../supabase/tests/0491_purchase_order_access_by_warehouse.test.sql))
  the set on `purchase_orders` and `purchase_order_items` (C2) and the
  write-level warehouse rule of every write policy (C11), with the reads and
  writes of each persona (R, W, L, V), the numbering (N) and the place-move
  guard (LM1, LM2, C12).

### INV-C5 — `order_submissions` is owner-only, and only the two writers insert into it

- **Invariant**: `order_submissions` (0391, one record per order submission
  key) has RLS on; `authenticated` holds SELECT and INSERT only, `anon` and
  PUBLIC nothing, `service_role` SELECT only. Its SELECT policy shows a member
  their own rows only (`user_id = auth.uid()` and a member of the row's
  organization). Its INSERT policy also requires
  `stockpilot.order_submit` to hold THIS transaction's id
  (`pg_current_xact_id()`), the 0359 carrier pattern, and exactly two
  functions raise that flag, inline around their one insert:
  `place_order_request` and `withdraw_order_submission`. There is no UPDATE or
  DELETE policy: a recorded outcome never changes. `user_id` has no foreign
  key, so deleting an account never fails on it.
- **Why it matters**: the record is what makes a resend of a lost order
  request answer the first outcome instead of placing a second order, and what
  makes "Don't send it" final. A caller who could insert a row directly could
  mark their own key withdrawn or placed without placing anything (harmless to
  others, but it would break the guarantee for that person), and one who could
  read another member's rows would learn their order activity. The flag rests
  on the 0359 premise: no API-callable function runs dynamic SQL or passes
  caller text to `set_config`, and `set_config` is not exposed.
- **Enforced by**: the two policies and the grants; the flag raised only
  inline (no helper function writes the table, because any helper would have
  to be executable by `authenticated` and could then be called with any
  outcome); `place_order_request` comparing the body's placer with
  `auth.uid()` before it looks at the key (a pending send left in a shared
  browser is never placed under another account). In the app (review round
  1): the New order page names its organization on every call and the
  account that sent the key on the status read and the withdraw, and
  `OrderRequestsService` refuses a mismatch (`organization_changed`,
  `placer_mismatch`) before any function runs, never settled, so a tab left
  in another workspace or under another account never settles a key it does
  not hold; every refusal names the organization that answered, and core
  `orderCallResultForOrganization` never lets an answer for another
  organization settle a key.
- **Tested at**: [`0391_place_order_request.test.sql`](../../supabase/tests/0391_place_order_request.test.sql)
  G1-G6 (grants, the two policies' text, the keys, the six functions' posture,
  the flag census, no dynamic SQL), I1-I3 (a direct insert of each outcome
  refused; `'on'` and another transaction's id refused; SELECT shows only your
  own rows), N1 (placer mismatch refused before the key) and D1-D3 (deletes);
  the 0359 census tests 17, 18 and 73 keep covering the new functions;
  `scripts/db-concurrency/0391_place_order_races.sh` proves the lock across
  two sessions; `order-requests.create.test.ts`, `order-requests.place-action.test.ts`,
  the two route tests, `order-submission.hook.test.tsx` and core
  `place-order.test.ts` cover the app's organization and account checks.

### INV-C6 — every RMA transition runs through a gated function; the database follows `returns:manage`

- **Invariant** (0394, returns RX-1): the RMA tables answer to the
  `returns:manage` permission, not to a role.
  - **Writes.** The `returns_insert`, `returns_update`, `return_lines_insert`
    and `return_lines_update` policies test
    `has_permission(organization_id, 'returns:manage')` (a revoke by
    override refuses a manager; a grant lets a staff member through) AND
    write access to the warehouse of the RMA's order
    (`user_can_access_inventory(auth.uid(), <order warehouse>, null,
    'write')`, the order read in the RMA's own organization). Because
    `returns:manage` is fully grantable, the warehouse is what bounds a
    grant: a staff member granted it for one warehouse cannot insert, approve,
    deny, receive or cancel another warehouse's RMA through PostgREST.
    `anon` and PUBLIC hold nothing on `returns`, `return_lines`,
    `return_decisions` or `return_overview`. Since 0398 (returns RX-4, the
    contract) `authenticated` holds SELECT only on `returns` and
    `return_lines`: RX-1's INSERT on both and UPDATE on the eight `returns`
    columns the old tabs' raw edges used (`status` and the approve, receive
    and deny stamps, `denial_reason`) are revoked, and no column ACL is left.
    DELETE, TRUNCATE, TRIGGER, REFERENCES and MAINTAIN were never held after
    0394. The four write policies and the two guards below stay as defence
    in depth: a grant restored by mistake still meets them (0398 K5).
  - **Guards** (`trg_returns_zz_api_guard`, `trg_return_lines_zz_api_guard`,
    INVOKER, firing only when `current_user` is `authenticated` or `anon`;
    since 0398 no API role can reach them, and they stay as defence in
    depth):
    an API insert of an RMA must be `requested`, `internal`, unstamped and
    carry no requester name or email (`return_insert_through_rpc`), and its
    RMA number is replaced by the server's; `requested_by` is the caller
    (`return_stamp_forged`); its order must be an order of the RMA's own
    organization the caller can see (`order_not_found`, P0002) in a
    warehouse the caller may write (`warehouse_write`), completed or
    delivered (`order_not_returnable`, the create functions' rule); an update moves one
    edge, sets only that edge's stamps naming the caller, with the time
    forced to `now()` (`return_stamp_forged`); no API update reaches `closed`
    (`return_close_through_rpc`); an API line insert must be unapplied and
    belong to a `requested` RMA the caller can see in the same organization
    (`return_line_insert_through_rpc`), name a line of that RMA's own order
    (`return_invalid`, so no other order loses return budget), and come from
    a caller who may write the order's warehouse (`warehouse_write`), and
    then, with the RMA held FOR SHARE (an approval, denial or cancel in
    flight is waited for and the status read again, so no line slips into an
    RMA approved a moment ago), only on an internal RMA the caller inserted
    itself that no function wrote (no decision row): a requester's RMA,
    another member's, or a function-created one takes no raw line. Between
    0394 and 0398 the old tabs' raw create, approve, deny, receive and
    cancel kept working within these rules; closing (the only edge that
    moves stock) was always function-only.
  - **The contract (0398, returns RX-4).** The raw edges are gone: an API
    insert, a status update, a line insert or update and a delete of either
    table are refused by privilege (42501) for every member, a manager with
    `returns:manage` and warehouse write included (0398 K2). No product
    code writes either table through a client
    (`returns-raw-writes.guard.test.ts`, a source scan: a literal or bound
    table name, `as const`, a chain bound to a variable, and any raw
    `/rest/v1/returns` or `/rest/v1/return_lines` URL; RX-1 deleted the last
    two writers, `RMAService.applyTransition` and the requester create's
    compensating delete).
  - **Accepted residuals after RX-4** (recorded 2026-10-11, RX4-NOTES B2 and
    B3). (1) Closed by 0516 (docket S21). The 0359 wrapper
    `public.process_return_disposition` kept EXECUTE for `authenticated`
    after RX-4 (plan 1.5, P30); 0516 revokes it, so the wrapper is run by
    its owner and `service_role` only and `close_return` (SECURITY DEFINER,
    which runs it as its owner after its own checks and appends the
    `closed` decision) is the one path a member has to a close. A direct
    call by a member answers 42501. The suites that proved the stock body
    through the wrapper now close through `close_return`
    (`0516_*.test.sql` proves the close for a returns manager and the
    refusal of a direct call; 0398 K7 pins the grant as revoked). The body
    `ledger.process_return_disposition` keeps its EXECUTE list: the
    `ledger` schema is not served by the API, and its stock writes are
    refused without the flag only the wrapper raises (`ledger_only`).
    (2) Since 0466 no API role writes `idempotency_keys` directly: the
    `trg_zz_idempotency_keys_guard` trigger refuses an insert or update by
    `authenticated` or `anon` (42501 `idempotency_key_through_rpc`) unless
    `stockpilot.idempotency_write` equals the transaction id, which only the
    four SECURITY INVOKER key functions (`ledger.post_receipt_v2`,
    `ledger.distribute_bundle`, `start_targeted_recount`,
    `draft_order_shortfall_pos`) set around their own key writes (allowlist
    M); nobody but the owner and `service_role` may delete a key row (0464).
    The SECURITY DEFINER RMA functions run as the table owner and are not
    held, and they still never trust a row they did not complete (below).
    Since 0525 the key row of a kit hand-out by a staff member is read and
    written by three SECURITY DEFINER helpers in `ledger`
    (`kit_hand_out_key` reads it, `kit_hand_out_key_begin` and
    `kit_hand_out_key_done` write it), as the table owner, only inside a
    ledger call and only for a caller who is staff or above and holds
    `bundles:distribute` in that organization; `ledger.distribute_bundle`
    uses them for a caller below manager and its own flagged statements for
    everyone else. The table's two policies are unchanged (0506 still shows
    key rows to managers and above only). 0466 G8 lists every function that
    writes the table.
    The policy `idempotency_keys_write` is unchanged (narrowing it would make
    supautils lock every policy_grants table at push time; the guard does
    the work). The read boundary is also wider than
    the app's `returns:read` gate: every member reads `returns`,
    `return_lines` and `return_overview` (requester email and the denial
    reason included); only `return_decisions` needs `returns:read` or
    `returns:manage`. MFA step-up is enforced by the web service, not inside
    the functions (plan follow-up 13.3).
  - **Decisions.** `return_decisions` is append-only (an UPDATE raises
    `return_decisions_append_only` for every role, the owner included);
    `authenticated` holds SELECT only, and its one policy shows rows to
    holders of `returns:read` or `returns:manage` (reasons and racks are
    staff information). Only the RMA functions write it.
  - **Functions.** `create_return_request`, `approve_return`, `deny_return`,
    `receive_return`, `cancel_return`, `plan_return_dispositions`,
    `close_return` and `return_restock_options` are SECURITY DEFINER with an
    in-body gate in this order: signed in, a member of the RMA's
    organization (a foreign RMA answers like a missing one, P0002), the
    Returns module on, `returns:manage`, then write access to the order's
    warehouse (`user_can_access_inventory(..., 'write')`). EXECUTE is
    granted to `authenticated` only; `create_requester_return_request` (the
    token page, the customer portal and member requesters) is EXECUTE for
    `service_role` only and copies the requester's identity from the order.
    The private helpers (`_return_*`, the three guard trigger functions) and
    the four `ledger.return_*` helpers hold no EXECUTE for PUBLIC, `anon`,
    `authenticated` or `service_role`; the `ledger` helpers are INVOKER, so
    they add nothing to 0359 test 15, which lists the DEFINER `ledger`
    functions by name: eight, the four it had (`apply_holding_delta`,
    `apply_level_delta_for`, `cycle_count_line_superseded`,
    `process_return_disposition`) and, since 0525, the four `ledger.kit_*`
    helpers of the staff hand-out path (`kit_for_staff_hand_out`,
    `kit_hand_out_key`, `kit_hand_out_key_begin`, `kit_hand_out_key_done`;
    0394 A9 pins the same list). Every
    write locks the RMA row first under `lock_timeout = '5s'`, so a blocked
    caller is refused with 55P03, and no function raises 40001 or 40P01
    (PostgREST retries those forever). The functions never trust a key row
    in `idempotency_keys` they did not write (since 0466 an API role writes
    that table only through the key functions; see residual 2 above): a
    create replays only an RMA of its own organization
    and order that the same caller created (the staff path: its
    `requested_by` and `created` decision; the requester path: a requester
    RMA created on the same channel by the same actor, the token path keyed
    per order), else `idempotency_conflict`; an approval takes over a key row
    with no `approved` decision at the next revision instead of answering
    `return_changed` or a false replay, and a replay answers the next
    revision and the exchange hook's replacement, never the stored response.
  - **The restock destination.** A restock to a rack is honoured only for a
    location the pick provenance proves (`stock_movements.draw`, 0373): the
    server offers `original` or a `source` location from the line's own
    draws of a handed-over order (an order in flight, or picks not handed
    over, are no provenance), a `source` capped at what is still unreturned
    there less the line's returns no rack leg recorded, and refuses anything
    else (`restock_location_not_offered`). `close_return` revalidates every
    destination under lock just before it moves stock (archived, no longer
    a placement, moved warehouse, inactive warehouse, deleted item) and
    refuses with `restock_location_unavailable` rather than falling back
    silently; a rack in a warehouse the closer may not stock is refused
    `restock_location_forbidden` (the holdings writer's own gate, answered
    with a hint), and a Staging or scrap leg in an item's current warehouse
    the closer may not write is refused `warehouse_write` (detail `itemId`).
    `close_return`'s legs, and the workbench, history and Staging-worklist
    reads, count ledger movements only (`via_ledger`), so a member's direct
    insert into `stock_movements` never reads as a leg of a return. The restated `ledger.process_return_disposition` keeps
    today's net-zero scrap and holdings = on hand; its bare refusals reach
    the app only with a hint (`close_return` raises them again, and the
    create does the same for the cap trigger's race-time
    `return_exceeds_fulfilled`), so nothing is mapped by its words.
  - **Account deletion** (with 0393, security slice A3). Nothing RX-1 adds
    refuses a deletion: `return_decisions.actor_user_id` has no foreign key,
    and the five RMA person columns keep 0393's SET NULL keys and
    `deleted_users` stamps (the API guard acts only for API roles, so the
    referential action and the stamp pass). The workbench and the list name
    a requester who deleted their account "Deleted user" (null and stamped,
    core `isDeletedPerson`) only when neither the RMA nor its order recorded
    a name or email, and the stamp columns' people the same way.
    `return_overview` carries `requested_by` and `deleted_users` for that.
    A requester whose account was deleted (the order's
    `requester_deleted_at`) is sent no return message, in the app or by
    email, not even at an address the order kept.
- **Why it matters**: before 0394 any member with an admin or manager role
  could PATCH an RMA straight to `closed` without the close's stock step,
  forge another person's approval, flip `return_lines.applied`, or insert an
  RMA already `received`, and `anon` kept Supabase's default table
  privileges. A permission revoked
  for one manager was ignored by the database. And a restock could only
  land in Staging; letting the client name a rack would let a caller place
  stock on any location in the organization.
- **Enforced by**: the grants (SELECT only for API roles since 0398), the
  four policies and the two guard triggers (defence in depth), the
  append-only trigger, and the in-body gates. In the app,
  `RMAService` calls only the functions (the raw edges are gone from new
  code), reads the RMA (or, for a create, the order) in the ACTIVE
  organization before any function runs and answers a miss as not found (the
  functions gate on the RMA's own organization, so a member of two
  organizations could otherwise act on the other one's RMA and have the
  audit row, the webhook and the inventory invalidation written into the
  active one), maps refusals by hint (core `return-error-map.ts`), and writes
  audit, outbox and webhooks only on `changed: true`. The list reads
  `return_overview` (security_invoker, so the caller's RLS applies) behind
  `returns:read` or `returns:manage`.
- **Tested at**: [`0394_returns_lifecycle_original_rack.test.sql`](../../supabase/tests/0394_returns_lifecycle_original_rack.test.sql)
  A (grants, the eight columns, function posture, the view's column order),
  B (unauthenticated, anon, foreign, module off, revoked by override for
  every function and for the raw policies, granted staff with and without
  warehouse write, granted staff refused on another warehouse's RMA by
  every function (B12), `returns:read` only, disabled), C (one-transaction
  create, key replay and conflict, the cap, the requester path), D (approval
  moves nothing), E to J (acceptance 36 to 40 and several sources, rule 9),
  K (every direct write refused, the old tabs' edges allowed, the raw
  paths bounded by the order's warehouse (K10) and tied to the order's
  organization and lines (K11)) and L
  (regression, organization deletion); each break named "Mutation:" in the
  file is caught by the test before it. The 0359 census (tests 15, 17, 18),
  INV-25 and the 0367 class guard cover the new functions.
  `scripts/db-concurrency/0394_return_close_races.sh` proves the close,
  approve and plan races across two sessions. The contract is
  [`0398_returns_contract.test.sql`](../../supabase/tests/0398_returns_contract.test.sql)
  (K1 grants, K2 every direct write refused, K3 reads unchanged, K4 every
  function path, K5 the guards behind a restored grant, K6 the guards and
  policies installed, K7 the wrapper residual); the 0394 and 0396 suites put
  0394's grants back inside their own transactions so the guards stay
  proven, and the 0158 suite writes its requested RMAs and line attempts as
  the owner (its caps fire for every role).
  `returns-rx4-migrations.guard.test.ts` fails any other pgTAP suite that
  writes the return tables as an API role without putting the grant back.
  RX-1's races 9a and 9b (the old tab's raw line insert) are skipped on a
  stack at or past the contract. App side: `returns-raw-writes.guard.test.ts`,
  `returns.test.ts`, `returns.requester.test.ts`, `returns.portal.test.ts`,
  the `/api/v1/returns` route tests and core `return-actions.test.ts`,
  `return-error-map.test.ts` and `restock-view.test.ts`.

### INV-C7 — an exchange's replacement order is written only by its RMA's functions, and waits for the returned item

- **Invariant** (0396, returns RX-2): a replacement order is an ordinary
  `order_requests` row linked to its RMA by `replacement_for_return_id`, and
  every write that makes, cancels, links, re-lines, moves (warehouse,
  delivery site, created_at) or closes as delivered-partial one runs inside
  the RMA's functions (security review F-1). The order path still picks,
  packs, stages, hands over and holds stock for a replacement, and edits its
  needed-by date and internal notes, each under its own gates and the
  return-first gate below.
  - **The link.** `authenticated` has no INSERT or UPDATE grant on
    `replacement_for_return_id` (0392 left it table-level SELECT and 13
    column INSERT grants; the new column gets none), so an API insert naming
    it is refused by privilege; `trg_zz_order_requests_replacement_link_ins`
    refuses it too for any API role (`replacement_link_server_only`) and
    `trg_zz_order_requests_replacement_link_upd` refuses every change of the
    column for every role, `postgres` included (`replacement_link_immutable`;
    both run `tg_order_requests_replacement_link`). The composite key
    `order_requests_replacement_return_fkey` (column, organization) keeps the
    RMA in the order's organization; a partial unique index allows one live
    (not cancelled or denied) replacement per RMA.
  - **The writers.** `_return_replacement_issue` (SECURITY DEFINER, no API
    EXECUTE) inserts the header and lines as `postgres` (the 0387 workflow
    guard exempts it; it is pinned in 0387 AL9 on purpose, critic K11) and
    approves through `approve_partial` (called, never restated): the same
    holds, the same free-stock rule (on hand minus every active hold). It
    copies the requester from the original order (member, email-only,
    portal customer, or a deleted requester's stamp), never mints a track
    token, and stamps `unit_cost_at_request` from the item. It checks
    `orders:approve` and write access to the original order's warehouse
    itself (security review F-4, defence in depth: every caller checks both
    first, so a future caller cannot forget them). The exchange
    functions (`change_return_replacement`, `cancel_return_replacement`,
    `release_return_replacement_early`) gate in this order: signed in, the
    RMA read without a lock (foreign answers like missing), the Returns and
    Orders modules, `returns:manage`, `orders:approve`, write access to the
    original order's warehouse; then the RMA row lock, then the live
    replacement's. `decline_return_replacement` ("Close as return only"
    after a replacement cancel) touches no order and gates on the Returns
    module, `returns:manage` and warehouse write, as declining an exchange at
    approval does. The hooks run inside the RX-1 functions, after their own
    gates and their RMA row lock: `approve_return` checks the Orders module
    and `orders:approve` for an exchange before its lock, while
    `_return_exchange_on_cancel` checks them for an approved exchange only
    AFTER `cancel_return`'s row lock (cancel_return is pinned and unchanged),
    so a caller without the permission can wait on that row for up to its
    5 s lock timeout before the refusal: accepted and recorded (desk check
    F8). One replacement per approved revision: the approval's key
    `<rma>:<revision>` (scope `return_approval`) and the change's (scope
    `return_replacement_change`) replay the order already issued, and another
    body at the same revision is `return_changed`. Stale screens: the
    replacement cancel and "Close as return only" need the revision the
    caller saw, and the early release names the replacement order the caller
    saw; anything newer is `return_changed` (desk check F7). The
    replacement cancel also names the replacement's status as the caller's
    screen showed it (`p_shown_status`): a replacement picked since a screen
    that showed it unpicked, or on its way since one that showed it in the
    building, is `return_changed`, so the screen reloads into its Staging and
    driver warnings (verification V1: a release, the pick, packing, staging
    and the departure never bump the revision). An API caller that names no
    status is not checked; its answer carries `drawn` and `inTransit`, and
    both screens say those after the call too.
  - **Never more out than returned, per original unit** (desk check F2;
    review S1). Every unit of an original order line is exchanged once,
    whatever RMA asks: an exchange quantity is capped by the RMA's returned
    quantity and by what the original line has left
    (`_return_exchange_line_budget`): its handed-over quantity, less every
    unit the other RMAs neither cancelled nor denied return or returned on it
    (the durable `returned_quantity` less this RMA's own applied units, and
    the others' unapplied lines), exchange or return only, less the units
    replacements already handed over for it under cancelled RMAs (the
    customer kept those units: a later RMA brings them back as a return
    only). A return only claims its units too (verification V2): units are
    alike, and one made BEFORE a cancelled hand-over cannot have brought back
    the unit that RMA replaced (RX-1's pool kept them apart), so counting
    only exchanges let that unit be exchanged a second time. The price,
    accepted: a return only made AFTER the cancel does not free another unit
    for exchange either (an exchange refused there can be handled as a return
    only plus an ordinary order). The create, the approval (approve and "Add
    a replacement"), a change and a re-issue refuse more with
    `exchange_already_sent` (detail quantity and available). Without a
    cancelled RMA's hand-over the budget never binds: it is RX-1's returnable
    pool with the RMA's own units put back. Every claim is a returned unit,
    fixed when its RMA is created, and creates on one line meet on the 0153
    cap trigger's row lock, so since V2 the line's budget lock is defence in
    depth. A replacement that handed anything over, whatever
    its status (a backorder, or one resumed into picking), is handed over:
    neither cancelled nor changed from its RMA (`replacement_handed_over`).
    A re-issue sends each exchange line at most its returned quantity minus
    what this RMA's replacements already handed over for it
    (`_return_exchange_fulfilled`), and at most the line budget.
  - **Lock order** (desk check F4; review S1, S3). Every exchange writer
    takes, before the first row naming an item, its item locks in id order
    (`_return_lock_items`): when it will insert an order, the organization's
    order-number advisory lock (the one `assign_order_request_number` takes)
    and then FOR UPDATE, so two issuing writers never hold key-share locks
    the other's FOR UPDATE needs; when it issues no order (the deny hook,
    "Close as return only", an approval that only declines), FOR KEY SHARE
    and no order-number lock (review S3: FOR UPDATE there deadlocked an
    ordinary order inserting its lines in payload order, race 13). A writer
    that may raise what an RMA claims on an original line (the create, an
    approval that approves or adds, a change, a re-issue) then takes that
    line's budget lock (`_return_lock_exchange_budget`, a transaction-scoped
    advisory lock per line, in id order) after every item lock, so no writer
    waits for an item while holding it (race 14). Accepted residual: the
    frozen RX-1 create takes key-share locks on the returned items before the
    requested ones, so a create with an exchange can still meet an id-ordered
    FOR UPDATE item locker on an order holding both items in a 40P01: the
    exchange writers, and on the order side `approve_partial`,
    `hold_order_stock`, `resume_fulfillment` and `complete_picking` (review
    S4; the window is the gap between two rows' foreign-key checks, so it is
    rare, and nothing is written). The RMA side answers it with the plain
    "Busy. Try again." (40P01, like 55P03 and 57014), and since returns RX-3
    so does the order side: every mapping place of the order service
    (`lib/order-busy.ts` `isOrderBusyError` / `orderBusyRefusal`: the named
    mappers keep their own busy words, the inline mappers of every order
    function, the gated pick-slip write, the line insert, the placement and
    the shortfall PO draft) answers 55P03, 57014 and 40P01 as a retryable
    409 instead of an internal error (`order-requests.busy.test.ts`).
  - **The return-first gate.** `trg_order_requests_zz_replacement_status`
    (SECURITY DEFINER, every role) refuses a replacement's move to
    `pick_slip_generated` (from `approved`, or a resume from `backordered`)
    unless its RMA is `received` or `closed`, or a `released_early` decision
    names THAT order (`replacement_waiting_for_return`); a substituted order
    needs its own release. It never lets one in while its RMA is cancelled
    or denied, released or not (`replacement_return_cancelled`, desk check
    F3); cancelling an RMA closes a replacement handed over in part as
    delivered-partial (`close_partial`) when it is on backorder and cancels a
    remainder already resumed into picking, so nothing more ships for a
    cancelled return. The same trigger refuses `cancelled` and `denied`
    unless the RMA's functions set the transaction-bound flag
    `stockpilot.return_exchange` (`replacement_cancel_via_return`), so a
    manager cancelling from the order page is refused and the RMA stays in
    step. The gate is SECURITY DEFINER, so it asks no role: the header guard
    below, which sorts before it, also covers a move into `cancelled` or
    `denied` and asks the role first, with the same error. The requester's
    own cancel is refused one step earlier by
    `cancel_order_request`'s pending-approval window (0395,
    `requester_pending_only`), since a replacement is approved in the
    transaction that creates it. A replacement already picked is cancelled through
    `cancel_order_request`'s drawn branch (the batch back to Staging, holds
    released) by "Cancel replacement" only: cancelling the RMA is refused
    while its replacement is picked, being packed, staged (for pickup or
    delivery) or in transit (`replacement_in_progress`, review S2), and
    "Cancel replacement" is refused when the replacement was picked or sent
    after its screen showed it (verification V1), so neither path restocks a
    unit nobody was warned about; one handed over is never cancelled
    (`replacement_handed_over`).
  - **The header guard** (security review F-1).
    `trg_order_requests_zz_replacement_header` (SECURITY INVOKER, every
    role, `postgres` included) refuses a change of a replacement's
    `warehouse_id`, `delivery_charter_id` or `created_at`, and its move from
    `backordered` to `completed` (`close_partial`, the order page's "close
    as delivered-partial"), unless an RMA function raised the
    transaction-bound flag (`replacement_cancel_via_return`): `created_at`
    orders the RMA's replacements (a re-issue inherits the newest one's
    fulfilment), and the replacement stays in the warehouse it was issued
    in. The RMA cancel raises the flag around its own `close_partial` (pinned
    by the 0396 preflight since verification V-3), and so does "Close the
    rest" (`close_return_replacement_rest`, 0397, returns RX-4; below). A
    data fix by the owner raises the flag the same way. The guard also
    covers a replacement's move into `cancelled` or `denied` (the status
    gate's flagged edge, asked here because the gate is SECURITY DEFINER),
    and the flag counts only when `current_user` is `postgres` or
    `supabase_admin` (an allowlist: an API role, `authenticator` or any role
    added later that set it itself is refused); see the flag below.
    **The replacement's warehouse** (verification V-1; docket S7). Release
    early, Cancel replacement, Change replacement, Close the rest and the RMA
    cancel ask write access to the live replacement's own warehouse through
    one helper, `_return_replacement_warehouse_gate` (INVOKER, EXECUTE for
    nobody; it asks the subject through the definer-only twin
    `_subject_can_access_inventory`, so INV-43 and INV-44 hold): before their
    first row lock, so a caller who may not act never waits on one, and again
    under the replacement's row lock (the RMA cancel in its exchange hook;
    Close the rest keeps its own 0397 check there). The original's gates
    stay, so after the original order moves to another warehouse every action
    on the replacement needs both warehouses (fail closed; a completed
    replacement counts); without a move they are the same warehouse. The
    original's warehouse is not pinned (owner question Q4): the RMA's own
    scope (receive, close, a new replacement) follows it, and stock moves at
    close stay gated on each item's own warehouse. The helper's first read
    takes no lock; the second, under the lock, keeps it fail closed. It reads
    only the live replacement (not cancelled or denied), so a cancelled one
    left in the old warehouse neither refuses staff of the new one nor lets
    staff of the old one act on the live one (0546 V-1-8, V-1-9 and M7).
    Proofs: the 0546 suite's V section and
    `scripts/db-concurrency/0546_replacement_warehouse_gate_race.sh`.
  - **Close the rest** (0397, returns RX-4; RX-2 verification V3).
    `close_return_replacement_rest` (SECURITY DEFINER, EXECUTE for
    `authenticated` only, 5 s lock timeout) ends a replacement handed over
    in part whose rest is on backorder, once its RMA is received or closed
    (an approved RMA keeps `cancel_return`'s own close). Gates before any
    lock, in the 3.3.1 order: signed in; the RMA read without a lock (a
    foreign RMA answers like a missing one); the Returns and Orders modules;
    `returns:manage`; `orders:approve`; write access to the original order's
    warehouse; a reason (1 to 1,000 characters) and the revision the caller
    saw; and (0546; S4, returns plan 13.18) write access to the live
    replacement's own warehouse, so a caller who may not act is refused
    before waiting on either row. Then the RMA row and the live replacement
    `FOR UPDATE` (the X-2 order; it names no item, so it takes no item
    lock), write access to the replacement's warehouse again, the revision
    (head kinds, unchanged:
    `return_changed`), the RMA status (`invalid_status_transition`), a
    replay (completed after an earlier close: `{changed: false}`), the
    status the caller's screen showed (`return_changed`), and a backorder
    that handed something over (`replacement_not_backordered`; a rest
    resumed into picking is out of scope). It calls the unchanged
    `close_partial` under the transaction-bound flag through the internal
    helper `_return_replacement_close_partial` (INVOKER, no EXECUTE for any
    role; it raises the flag and restores it), and appends the non-head
    decision `replacement_closed` (reason and order
    required, no revision: `return_decisions_replacement_closed_chk`), so no
    revision read changes. Nothing moves in stock; every hold on the rest is
    released. Races against itself, `resume_fulfillment`, `close_return`
    and Cancel replacement are
    `scripts/db-concurrency/0397_returns_followups_races.sh` R1 to R3 and R6.
    Its preflight pins, besides the gates and `close_partial`,
    `is_org_member`, `module_enabled` and the four `order_requests` trigger
    bodies the close relies on (the replacement ping, the replacement status
    rule, the transition table and the workflow guard), so a slice that
    restates one of them first stops this push (fix round 1, desk check
    stock S2).
  - **The flag** (security review F-5). `stockpilot.return_exchange` is the
    only barrier for SECURITY DEFINER callers of `cancel_order_request` and
    `close_partial` on a replacement, of the header guard and of the lines
    guard. It counts only when it holds the current transaction's id, and no
    API role can set it: PostgREST sets only `request.*` and the role, and no
    API-callable function sets it. Exactly three functions set it, each
    around one call of its own and each with no EXECUTE for any role:
    `_return_replacement_cancel_order`, `_return_exchange_on_cancel` and (RX-4)
    `_return_replacement_close_partial` (0397 A1b and 0546 P3 pin the list).
    They always run inside a SECURITY DEFINER RMA function, as `postgres`.
    The two INVOKER guards that read it (the header guard and the lines
    guard) also ask the writer's role, by an allowlist as 0413's guards do:
    the flag counts only when `current_user` is `postgres` (the RMA
    functions' owner) or `supabase_admin` (the superuser). An API session
    that set the flag itself is refused a direct write, and so is any other
    role, `authenticator` or one added later with the service role's rights
    included (0546 FR6, M16). The role test sits only in SECURITY INVOKER
    guards, where `current_user` is the writer: inside a SECURITY DEFINER
    function it is always the owner, so a role test there would refuse no
    one. The status gate, which is SECURITY DEFINER and asks no role, has its
    flagged edge covered by the INVOKER header guard, which fires before it
    (0546 FR1 to FR4, M1 to M3 and P8). P9 pins the roles that can log in or
    that the Data API becomes, so a role added or granted fails the suite
    until the allowlist is reviewed. Never pair the allowlist with the
    ledger, `order_submit` or `add_lines` flags: their legitimate writers run
    as `authenticated` (0546 P10). Residual: inside a SECURITY DEFINER
    function every caller is `postgres`, so no role tells a flag the RMA code
    raised from one an API session raised before calling such a function;
    there the barrier is that no API role can set it. Keep it that way: never
    add an API-callable function that sets this setting, or that takes a
    setting's name from its input. A data fix on a replacement's header,
    status or lines runs as `postgres` and raises the flag inside its own
    transaction (the statement is in the release kit's notes).
  - **Fixed lines** (every role; verification V7; docket S7).
    `trg_zz_order_request_lines_replacement_guard` fires BEFORE INSERT OR
    UPDATE. For every role: an UPDATE that changes only the workflow columns
    (`quantity_picked`, `picked_at`, `picked_by`, `quantity_packed`,
    `packed_at`, `packed_by`, `quantity_fulfilled`, `returned_quantity`),
    keeps their value rules (`quantity_fulfilled` and `returned_quantity`
    never go down, `quantity_fulfilled <= quantity_requested`,
    `returned_quantity <= quantity_fulfilled`,
    `quantity_picked <= quantity_requested`,
    `quantity_packed <= quantity_picked`) and lowers neither
    `quantity_picked` nor `quantity_packed` passes with no lookup, on any
    order. The one way down is the hand-over: both signatures move what was
    picked into what was handed over
    (`quantity_fulfilled + quantity_picked`, then `quantity_picked` null),
    and that exact shape passes. The flag passes `postgres` or
    `supabase_admin` (the one path for a data fix). Otherwise the guard reads
    the line's order (both orders of a move) through
    `_replacement_line_parents`: SECURITY DEFINER, so what the writer may
    read does not decide. It answers only for the row's own organization
    (the line's current order on an update, the order an insert names; a
    move's new order must be in it) and, for any writer but `postgres`,
    `supabase_admin` and `service_role`, only when the writer is a member of
    that organization (`is_org_member`). An order not found there (none, or
    another organization's) is refused, fail closed, with the same refusal
    whatever that order is, so another organization's replacement cannot be
    told from its ordinary order (0546 V7-12 to V7-15, M13 to M15 and M18).
    The line's item is not asked: a line of another organization's item is
    the insert policy's to refuse, and the 0377 to 0379 suites keep such
    rows as defence in depth. The parent read answers only inside a trigger
    (`trigger_only` otherwise, P7); EXECUTE is for `authenticated` and
    `service_role`, which write lines through the guard. A line of an
    ordinary order passes; an insert by `postgres` or `supabase_admin` while
    the replacement is still `pending_approval` passes (only
    `_return_replacement_issue`, in the transaction that creates and
    approves it); an API role's insert there is refused (0546 FR5 and M6).
    While the replacement is `picking_in_progress` an update within the value
    rules may lower what was picked or packed: `reopen_picking` rewinds there
    keeping `quantity_picked`, and the re-pick (`partial_pick_line`,
    `complete_picking`, `complete_picking_with_racks`) may lower it (0546
    V7-10, V7-11, V7-16, M8 to M12). Anything else on a replacement's line,
    or moving a line into or out of one, is `replacement_lines_fixed`. The
    guard reads the order with no lock, so a writer racing a status change
    can be judged on the status just before it. The comparison is the whole
    row minus the workflow columns, so a column added later is guarded. Every
    function that writes `order_request_lines` is pinned by the 0546 suite's
    census (V7-9, 13 writers, read from the catalog) and by the migration's
    preflight: a new writer fails there first. An API-role update is also
    refused by the `order_request_lines_no_update` policy (desk check F8),
    and the app refuses both before any write (`loadEditableOrderHeader`). No
    DELETE arm: `return_exchange_lines`' foreign key refuses deleting a line
    it names, for every role.
  - **Reads.** `return_exchange_lines`: members SELECT (RLS on the RMA's
    organization), no API write; `return_decisions.exchange_line_id` is a
    composite key to (exchange line, RMA). A line's decision (approved item,
    quantity, approver, replacement order and line, revision) changes only on
    a move into `approved` (`tg_return_exchange_lines_validate`, every role):
    a cancelled line, and one declined by "Close as return only", keeps the
    last replacement it named for display, and
    `return_exchange_lines_unapproved_chk` refuses a replacement on a
    `requested` line (desk check F9.2: the first CHECK also refused one on a
    declined line, so every "Close as return only" failed). `return_exchange_candidates` is
    SECURITY INVOKER (the caller's item scope applies; gate: the order
    readable, `returns:manage`); `return_exchange_options` (the requester
    tier, RX-3) is `service_role` only, and so is `return_exchange_line_limits`
    (0522; how many units of each line can still be exchanged, read when a
    return form opens; the create stays the authority). It asks nothing about
    the caller, so the web checks the caller's access to the order before
    calling it with the admin client, and passes only an order it resolved
    itself; `return_exchange_flags` answers the
    decision-log facts the security-invoker `return_overview` needs (released
    early, received at the counter, the revision; no reason, name or rack) to
    members and the service role.
  - **Notifications.** `trg_order_requests_notify` now fires only for an
    ordinary order (`WHEN replacement_for_return_id IS NULL`, the body
    unchanged); a replacement's own trigger pings nobody on insert,
    approval, cancel or denial, rewords the requester's ready, on the way,
    partly handed over and completed pings, and stays silent on ready for
    pickup after a counter receipt. Staff are never pinged for a replacement.
  - **The requester tier (RX-3).** A requester's exchange is created by
    `create_requester_return_request` (service role only) from the token
    page, the B2B portal and a member's own order (web and phone); the item
    must be one of the line's own options (`_return_exchange_item_ok`
    'requester', the same predicate as `return_exchange_options`), and any
    other item, known or not, other organization included, answers the same
    generic `exchange_item_not_eligible` 400 (no oracle). Since 0397 (RX-4;
    RX-3 security review, finding 2) the requester create key-shares only
    the named items that are options of their own line, still in id order
    before the budget lock, so a body naming any other id locks nothing of
    it (race R5a; R5b proves an option is still locked first). Since 0397
    `return_exchange_options` also leaves out a line whose exchange budget
    is used up (every unit of it already got a replacement, a cancelled RMA's
    included; RX-3 stock desk check F5), so its sizes are never offered. The
    screens still offer the warehouse-review note on such a line, as on any
    line without sizes, and the create refuses it after sending
    (`exchange_already_sent`); showing Return only there is a deferred UI
    follow-up (fix round 1, desk checks people M1 and complete C9). The
    `RETURNS_EXCHANGE_CREATE=off` switch refuses a new exchange on every
    create surface (and "Add a replacement") with `exchange_not_available`;
    a return still goes through.
  - **The requester surfaces (RX-3).** The sizes for the token page are a
    POST (`/api/v1/public/returns/options`) with the token in the BODY, never
    in a URL; every answer of it and of the public submit is
    `Cache-Control: no-store`; an unknown token, an order that cannot come
    back and the Returns module off answer one 404 shape; the limits are
    fail-closed and keyed by IP and by sha256(token), never the raw token.
    zod strips a disposition, an approved item, a status, a warehouse, an
    organization, a location and a replacement order id; the token never
    opens the catalog; `order_requests.return_token` is never read (tokens
    live only in `order_request_secrets`, read through
    `loadRequesterReturnContext` with the service role). The member routes
    (`/api/v1/orders/[id]/return-request`, its `options`) serve the caller's
    own order only (`requester_user_id` = the caller, never a portal order;
    anything else is the one 404), are module-gated, answer 401 for a
    disabled account (an account whose status cannot be read gets the
    route's own 500, no-store) and apply the MFA floor to the write. A
    requester payload carries only core's key lists
    (`requester-exchange-types.ts`); `forbiddenRequesterKeys` is run by the
    tests on every payload a requester receives (no organization, warehouse,
    rack, Staging, disposition, cost, quantity on record, note, reason or
    staff key); availability is two words, never a count. Tracking ("Your
    requests on this order") shows only the requester's own requests in core
    sentences. Photos are signed only for the order's returned items and the
    eligible options, chunked at 1,000 paths, never inside a cached
    function. The web order page shows a requester who cannot read returns
    each own request once, as tracking, never the staff card (reason,
    disposition, notes) beside it (core `requesterReturnsView`, the phone's
    rule too).
  - **The token lookup (RX-4, 0397; RX-3 security review, finding 1).**
    `orderIdForReturnToken` calls the service-role SECURITY DEFINER function
    `order_id_for_return_token` with `.rpc()`, a POST, so the raw token
    travels in the request body and never in a PostgREST query string the
    API gateway logs; a token that is not a uuid asks nothing. No product
    file filters on `return_token` (`order-secrets.test.ts`).
  - **Return links expire (docket S24, 0552).** A return code opens its order
    only while it is live: issued on or after 2026-09-21 00:00 UTC, and
    either less than 90 days ago or with a return on the order open
    (requested, approved or received). A code with no stamp is judged by its
    order's completion time, else its row's creation time. A code that is not
    live opens nothing on the token page, the public submit or the sizes read
    (`order_id_for_return_token`), and the places that hand a link out (the
    requester's order page, the tracking read, the return and replacement
    update emails) ask `order_return_token_fresh`, which never mints and
    replaces a code that is not live. "Email me a new link"
    (`POST /api/v1/public/returns/new-link`) takes only the code, in the body,
    answers one way for every code (the lookup, the per-order count and the
    email run after the answer), is limited by address, by sha256(code) and
    by sha256(order id) (fail-closed), emails only the address the order
    already holds, never to an order whose requester deleted the account or
    whose returns module is off, replaces a code that is not live exactly
    once, and writes one audit row with no code, address or name.
  - **The signature token lookup (docket S21, 0516).**
    `resolveSignatureToken` (the sign page, the sign route and the phone's
    scan lookup) calls the service-role SECURITY DEFINER function
    `order_for_signature_token` with `.rpc()`, a POST, so a presented
    signature token travels in the request body and never in a PostgREST
    query string, whether it is a link's raw token or the digest a member's
    phone posts; its sha256 is never a filter either. The function answers
    the order's id and how the value matched (`link` or `member`); the order
    is then read by that id and is a match only while its column is still
    the token the lookup matched. A lookup that fails is no match: nothing
    is asked a second way, and the failure is reported under
    `orders.signature_lookup` with the step and the error code only (never
    the error text, the presented value or its sha256). No product file of
    the web, the phone or the shared packages filters on `signature_token`
    (`order-secrets.test.ts` scans them all); `0516_*.test.sql` proves both paths and that
    no member role may call the function.
  - **Accepted residuals (RX-3, recorded; the token query string and the
    requester lock set were closed by 0397).** The app's API URLs and its
    own logs are clean (every RX-3 read and write carries the token in the
    body; `reportError` redacts). The token page's own path
    (`/returns/request/<token>`, and its refresh after a submit) is the
    emailed link by design (RX-1), so the hosting platform's request log
    records it. A comped organization with the Returns row explicitly off
    answers the member routes 404 rather than 403 (two module checks; fails
    closed). Off Vercel, `publicRequestIp` falls back to a client-settable
    `x-real-ip` (production runs on Vercel, where the platform sets
    `x-forwarded-for`). A member's web request on an order WITH a return
    token goes through the token page and is recorded as the token channel
    with no user (RX-1's design, D16); one without a token, and the phone,
    go through the member routes and record the member; moving the web's
    token path to the member routes is an owner decision.
  - **Accepted limits** (desk check F10, recorded). The kill switch is
    app-only: a `returns:manage` holder calling `create_return_request` with
    an exchange line, or `approve_return` with "add", straight through the
    API still starts an exchange (that caller already holds the permission
    the screens check; the database fallback after the first exchange is the
    forward "neutralise" migration kept with the revert kits). Cancelling a
    replacement out for delivery (`in_transit`) restocks the picked batch to
    Staging on record while the unit is still with the driver
    (`cancel_order_request`'s unchanged drawn branch); only "Cancel
    replacement" does this, its screens say to ask the driver to bring it
    back before and after the call, and a screen that showed the replacement
    before it left is refused (`return_changed`, verification V1); the RMA
    cancel is refused there (review S2).
    `return_exchange_lines.request_note`, the requester's own words, is
    readable by every member, the same posture as `returns.notes`.
    `return_exchange_candidates` (SECURITY INVOKER) checks neither the
    Returns module nor the warehouse (security review F-3): it reads items
    and holds under the caller's own RLS, so a member sees only what they
    may read already, and it writes nothing; the app gates the module. A
    part-handed-over replacement on backorder whose RMA is already received
    or closed is closed as delivered-partial only by "Close the rest" (RX-4,
    above); a rest already resumed into picking goes on through picking and
    hand-over on its order (the order page offers no cancel or close for a
    replacement). Whether such a rest can come back to backorder (a short
    pick) and then be closed is checked at the test stage.
- **Why it matters**: a replacement is stock promised to someone. Without
  these rules an exchange could be issued twice for one approval, picked and
  handed over before the item it replaces came back, cancelled from the
  order page while its RMA still promised it, edited to other items, or
  linked to another organization's RMA through the API.
- **Enforced by**: the column grants, the link, status and lines guards,
  the partial unique index, the in-body gates and the flag; in the app,
  `RMAService` (one function per action, audit, events and messages only on
  `changed: true`), `OrderRequestsService` (the hints mapped by
  `order-replacement.ts`, `loadEditableOrderHeader` refusing a
  replacement, `prepareForHandover` running each order step with its own
  gates and never signing) and the order email choke point (a replacement
  never gets the ordinary order emails).
- **Tested at**: [`0397_returns_followups.test.sql`](../../supabase/tests/0397_returns_followups.test.sql)
  (RX-4: Close the rest's posture, gates, states, the close, the replay,
  the flag restored, a closed RMA, a resumed rest; the token lookup; the
  requester lock set; used-up lines; a discontinued group and a foreign
  item on the requester tier; the decision shape; the frozen bodies) with
  `scripts/db-concurrency/0397_returns_followups_races.sh`, and
  [`0396_returns_exchange_staff.test.sql`](../../supabase/tests/0396_returns_exchange_staff.test.sql)
  (acceptance 36 end to end and 41, header inheritance, the staff tier, one
  replacement per revision, the link and lines guards, the cancel guard,
  X-1 and C-1, "Close as return only", a replacement handed over in part
  and the re-issue cap, the RMA cancel after a part hand-over, the lock
  order, stale screens, the early release, cancel and deny, the notify
  split, the status CASE, organization deletion, grants; the review fixes
  W1-W9: a second RMA on a line whose unit already got a replacement is a
  return only, the per-unit budget at the create, the approval, a change
  and a re-issue, the RMA cancel refused while the replacement is picked or
  in transit, the header guard and the issuer's own gates, with A10 and A12
  pinning the lock modes and order; each break named in the file's
  mutation table is caught by the test it names), re-pinned 0384 GO1, 0385
  Z2, 0387 AL9/AL10, 0388, 0391 and 0394;
  `scripts/db-concurrency/0396_exchange_races.sh` (two sessions: double
  approval, substitution against a pick slip, cancel against prepare,
  release against receive; two RMAs on one item, approval against approval
  and against substitution, a third session forcing the interleave: a wait,
  never 40P01; a denial against an ordinary order's lines, never waiting
  (race 13); two RMAs taking an original line's last unit, one refused after
  waiting on the budget lock (race 14)). App side:
  `returns-exchange.test.ts`, `order-requests.replacement.test.ts`,
  `order-replacement.test.ts`, `replacement-update.test.ts`, the exchange
  route tests, and core `return-actions.test.ts`, `exchange-status.test.ts`
  and `exchange-view.test.ts`.

### INV-C8 — a permission restriction changes only for someone who holds that permission

- **Invariant**: a `user_permission_overrides` or `role_permission_overrides`
  row with `granted = false` (a restriction) is changed or deleted with a
  member's own token only by an admin or owner of its organization who holds
  the permission the row is about (`has_permission`). A grant row
  (`granted = true`) may be changed or deleted by any admin, and a row
  written as a grant needs the permission too. An owner holds every
  permission, so an owner changes any row.
- **Why it matters**: this is the rule the Roles page applies
  (`assertCanGrant` in `apps/web/src/server/actions/permissions.ts`): anyone
  who configures permissions can take a permission away, but can give,
  clear or change a restriction only on a permission they hold themselves.
  The database asks the same, so the rule does not depend on which client
  wrote the row.
- **Enforced by**: each table's write rules. INSERT, and UPDATE's
  `WITH CHECK`: a grant needs the permission (0215). DELETE: a restriction
  needs it (0322). UPDATE's `USING`: the row an update starts from is read as
  the DELETE rule reads it (0420). In the app, the two single-toggle
  actions re-read the row when the database refuses re-writing a
  restriction that is already there, and answer as before (nothing changed,
  so no audit row and no broadcast).
- **Tested at**: [`0215_permission_override_no_escalation.test.sql`](../../supabase/tests/0215_permission_override_no_escalation.test.sql)
  (grants), section 3 of
  [`0322_quantity_guards_avatar_scope_override_clears.test.sql`](../../supabase/tests/0322_quantity_guards_avatar_scope_override_clears.test.sql)
  (deletes), and
  [`0420_permission_override_updates_follow_0322.test.sql`](../../supabase/tests/0420_permission_override_updates_follow_0322.test.sql)
  (updates: S1-S6 pin each UPDATE rule's `USING` to the table's DELETE rule
  and its `WITH CHECK` to the INSERT rule; R, W, H, O and N run the app's
  shapes and plain updates per persona; M1 is the mutation control). App
  side:
  `permissions.override-clear.test.ts` and
  `permissions.restriction-rewrite.test.ts`.

### INV-C10 — export events are recorded by the service role only

- **Invariant**: `public.publish_outbox`, the one writer of the connector
  export queue `outbox_events`, executes for `service_role` only, and its
  body refuses (42501 `forbidden`) every caller that is not the service
  role: a signed-in subject, the anon claim, and a session with no
  `service_role` claim. `outbox_events` has row security on, keeps its
  manager read rule (`outbox_events_select`) and has no member write rule;
  anon holds no privilege on the table and authenticated holds `SELECT`
  alone, for that rule. On the other connector tables (`connection_sync_log`,
  `connection_mappings`, `integration_deliveries`, `org_connections`,
  `integration_endpoints`, `carrier_shipments`) no function anon or
  authenticated may execute writes or names one of them, and their member
  write rules are exactly a named list, each with its reason; a separate
  change replaces those rules.
- **Why it matters**: the connector drain sends what the queue holds to the
  organization's accounting system and help desk. An event belongs in the
  queue only after the action it reports, done by someone allowed to do it.
  The app checks that action's permission and then records the event through
  its service client (`apps/web/src/server/lib/outbox-events.ts`), so the
  database leaves recording to the service role.
- **Enforced by**: the function's grants and the check at the top of its
  body, the table's privileges and its one rule (migration 0501). App side: every export event goes
  through the one helper, on the service client, after the action and its
  permission check.
- **Tested at**:
  [`0501_publish_outbox_service_role_only.test.sql`](../../supabase/tests/0501_publish_outbox_service_role_only.test.sql)
  (F: the function's grants and contract; R: every rank, anon and a
  session without claims refused, by the body too with EXECUTE granted
  back; V: the service role records each topic the app sends, once; T: the
  table's rule and privileges, an admin's insert, update, delete and
  truncate refused, a manager still reads; A: the migration's preflight and
  lock prelude),
  [`0501_export_queue_writers.test.sql`](../../supabase/tests/0501_export_queue_writers.test.sql)
  (the class, with planted probes for each detector) and the re-pinned
  [`0341_manual_writeoff_any_mode_and_outbox_secdef.test.sql`](../../supabase/tests/0341_manual_writeoff_any_mode_and_outbox_secdef.test.sql)
  (tests 8-10). App side: `src/test/outbox-publish-sites.guard.test.ts` and
  `src/server/lib/outbox-events.test.ts`.

### INV-C11 — the stock movement ledger is written only by the ledger functions

- **Invariant**: `anon` holds no `INSERT`, `UPDATE` or `DELETE` on
  `public.stock_movements`; `authenticated` holds `SELECT` and `INSERT` and
  no `UPDATE` or `DELETE`. A row guard (`trg_zz_stock_movements_guard`, which
  calls `tg_ledger_only_guard`, enabled, before every insert, update and
  delete, for each row, ahead of the `via_ledger` stamp) refuses, with 42501
  `ledger_only`, a write by `anon` or a signed-in user outside a ledger
  function. The owner, `service_role` and foreign key actions are not API
  roles and pass. A new item inserted by an API role outside a ledger
  function carries no quantity (42501, hint `opening_stock`); its stock is
  recorded by `open_item_stock`, which is `SECURITY DEFINER` with a pinned
  search path and executable by neither `anon` nor PUBLIC.
- **Why it matters**: the movement ledger is the record that every on-hand
  quantity is reconciled against. Its rows must exist only because a ledger
  function moved stock, so the table cannot be written, edited or emptied by
  a plain table write, and an item cannot appear with stock that has no
  movement behind it.
- **Enforced by**: migration 0538 (the guard, the four revokes, the item
  guard's opening-stock rule), with `authenticated` keeping `INSERT` because
  five `SECURITY INVOKER` ledger functions insert as the caller, behind the
  guard. Never roll the web back past the build that opens stock through
  `open_item_stock` (S8a).
- **Tested at**: INV-45 to INV-47 (privileges, guard, opening function, with
  a planted-grant and disabled-guard control) and
  [`0538_ledger_lockdown_step3_enforce.test.sql`](../../supabase/tests/0538_ledger_lockdown_step3_enforce.test.sql)
  (privileges, refusals, the functions that keep working, the preflight, lock
  prelude and post-check replayed from the recorded statements).

### INV-C12 — an admin writes warehouses, charters and their links only while holding organization:update

- **Invariant**: `warehouses_admin_write`, `charters_admin_write` and
  `wc_admin_write` (on `warehouse_charters`) are `FOR ALL TO authenticated`
  and ask, in `USING` and in `WITH CHECK`, `has_org_role(organization_id,
  'admin')` and `has_permission(organization_id, 'organization:update')`
  (for the link rule, on the organization of the link's charter). The owner
  and an owner-level Act-as seat hold the permission by role; a member below
  admin writes none of these tables, with or without the permission. The
  link rule's `WITH CHECK` also keeps the warehouse-in-organization and the
  organization-stamp conjuncts, and its `USING` carries no stamp term.
  Reads, `organizations_update` and every privilege are unchanged.
- **Why it matters**: the app asks the same two things before every setup
  write (`assertCanEditOrganizationSetup`), so the database follows the
  app's rule and does not depend on which client wrote the row.
- **Enforced by**: migration 0539, three rules restated whole by drop and
  create, behind a preflight, a lock prelude and a post-check.
- **Tested at**:
  [`0539_org_setup_writes_need_the_permission.test.sql`](../../supabase/tests/0539_org_setup_writes_need_the_permission.test.sql)
  (every write shape for each kind of member, reads, the rule text, the
  mutation controls, the preflight, lock prelude and post-check replayed from
  the recorded statements), with
  [`warehouse_writes_owner_admin_only.test.sql`](../../supabase/tests/warehouse_writes_owner_admin_only.test.sql)
  and the lock footprint in
  `scripts/db-concurrency/0539_migration_lock_footprint.sh`.

### INV-C13 — the sign-in policy changes only from the second sign-in level

- **Invariant**: a change of `organizations.mfa_policy`, in either direction,
  by `anon` or a signed-in user (`current_user` `authenticated` or `anon`) is
  refused (42501, hint `aal2_required`) unless the session's token is at the
  second sign-in level (`auth.jwt() ->> 'aal'` is `aal2`; a token with no
  level, or claims that are not JSON, count as the first). The guard is
  `organizations_mfa_policy_guard` (before update of `mfa_policy`, for each
  row, when the value changes), calling `tg_organizations_mfa_policy_guard`
  (`SECURITY INVOKER`, search path pinned, executable by no API role). The
  owner, `service_role` and `SECURITY DEFINER` bodies are not held. An insert
  needs no rule of its own: no API role has an `INSERT` policy on
  `organizations` (0138).
- **Why it matters**: the sign-in policy decides who must hold an
  authenticator. The web already asks for the second level before it changes
  the policy; the rule now holds for every request that carries a member's
  own token, not only for that action.
- **Enforced by**: migration 0540.
- **Tested at**: INV-48 (the guard's shape, with a disabled-guard and a
  false-condition control) and
  [`0540_sign_in_policy_change_needs_second_step.test.sql`](../../supabase/tests/0540_sign_in_policy_change_needs_second_step.test.sql)
  (refusals at the first level in both directions for an owner and an admin,
  the same changes at the second level, the roles that are not held, the
  other organization triggers, mutation controls, the preflight, lock prelude
  and post-check replayed from the recorded statements).

### INV-C14 — admin writes on invites, warehouse access, procedure categories, export presets and module rows ask the permission the app asks

- **Invariant**: `organization_invites_insert` and `_delete`, the three
  `uwa_admin_*` rules on `user_warehouse_assignments` and the three
  `procedure_categories_*` write rules ask, in `USING` and in `WITH CHECK`,
  `has_org_role(organization_id, 'admin')` and `has_permission(organization_id,
  <key>)` (`members:invite` for invites and warehouse access,
  `organization:update` for procedure categories). `export_presets_delete`
  asks membership, `items:export`, and the creator or an admin. A row trigger
  on `organization_modules`, for `anon` and `authenticated` only, refuses a
  module switch (an enabled insert, a change of `enabled`, `tier`,
  `enabled_at` or `enabled_by`, any delete) without `organization:update`,
  any change to the `maintenance_requests` settings without
  `maintenance_requests:configure`, and any move of a row between
  organizations or modules. The owner and an owner-level Act-as seat hold
  every permission by role; a member below admin writes none of these
  tables. Reads and every privilege are unchanged. A new column that
  switches a module, or a new module setting with its own permission, belongs
  in the trigger function.
- **Why it matters**: the app asks the same permission before each of these
  writes, so the database follows the app's rule and does not depend on which
  client wrote the row.
- **Enforced by**: migration 0541, nine rules restated whole by drop and
  create and one `SECURITY INVOKER` function with two triggers, behind a
  preflight, a lock prelude and a post-check.
- **Tested at**:
  [`0541_admin_writes_follow_permission.test.sql`](../../supabase/tests/0541_admin_writes_follow_permission.test.sql)
  (every write shape for each kind of member on every table, reads, the rule
  text, the function's posture, the mutation controls, the preflight, lock
  prelude and post-check replayed from the recorded statements) and the lock
  footprint in `scripts/db-concurrency/0541_migration_lock_footprint.sh`.

### INV-C15 — a portal user's invitation and acceptance times are recorded by the server

- **Invariant**: on `public.customer_users`, `accepted_at`, `invited_at`,
  `user_id` and `customer_id` are set by the server only. A row trigger
  (`trg_customer_users_server_stamps`, which calls
  `tg_customer_users_server_stamps`, enabled, before every insert and update,
  for each row, no WHEN clause, the table's only trigger) holds every writer
  except `service_role`, `postgres` and `supabase_admin` (`current_user`;
  the function is `SECURITY INVOKER`): an insert leaves `accepted_at` null
  and `invited_at` the database's `now()`, whatever the statement named, and
  an update that changes any of the four columns is refused (42501, hint
  `customer_users_server_managed`). A statement that names a column with
  the value it already holds is not a change. `email` and `invited_by` are
  not held, and who may write a row at all stays the table's own rules
  (`customer_users_write`: a manager, or a holder of `customers:manage`, of
  the customer's organization). The function is owned by `postgres`, has a
  pinned search path and is executable by no API role and not by PUBLIC.
- **Why it matters**: the portal opens the workspace of the account's
  accepted mappings, so the acceptance time must be written only by the
  portal's own server-side stamp.
- **Enforced by**: the migration that adds the function and the trigger
  (preflight, lock prelude, post-check; the trigger is never dropped; the
  prepared revert neutralises it with `WHEN (false)`).
- **Tested at**: INV-49 and INV-49b (the trigger census, with disabled and
  WHEN-narrowed controls) and
  [`0544_customer_users_server_stamps.test.sql`](../../supabase/tests/0544_customer_users_server_stamps.test.sql)
  (the refusals, every role that keeps working, the service role's stamp, the
  foreign key actions, the preflight, lock prelude and post-check replayed
  from the recorded statements).

### INV-C19 — the integration records follow Manage integrations and Manage shipping

- **Invariant**: a connection row (`org_connections`) is added and changed by
  a member who holds `shipping:manage` (the `easypost` row) or
  `integrations:manage` (every other provider), through
  `rls_orgs_with_permission` and no role floor; no signed-in role deletes one.
  A failed sync entry (`connection_sync_log`, `error` or `dead`) is set back
  to `pending` by a member who holds either key, and the new row's connection
  and queued event belong to its organization (`connection_in_org`,
  `outbox_event_in_org`). Webhook endpoints and deliveries
  (`integration_endpoints`, `integration_deliveries`) follow
  `integrations:manage`. `connection_mappings` and `carrier_shipments` have
  member read rules only; the service role writes them. For `authenticated`
  and `anon`, an update that changes a connection's `id` or `provider_id` is
  refused (42501, `trg_zz_org_connections_identity_fixed`); its organization
  (0463) and its stored secret (0465) are fixed by their own triggers.
- **Why it matters**: the app asks the same keys before every integration
  write, so the database follows the app's rule whichever client wrote the
  row, and a revoked key is revoked in the database too.
- **Enforced by**: migration 0545, five rules created and six dropped, behind
  a preflight, a lock prelude and a post-check.
- **Tested at**:
  [`0545_integration_records_follow_their_permission.test.sql`](../../supabase/tests/0545_integration_records_follow_their_permission.test.sql)
  (16 personas for every write shape, the replay rule's two terms, the
  triggers, the rule text, the preflight, lock prelude and post-check
  replayed from the recorded statements) and
  `packages/core/src/constants/permissions.integrations.test.ts` (the newest
  definition of each rule in the migrations).

### INV-C16 — a Wet signature photo has an audience; order attachments, shipments and Schedule writes hold their rules

- **Invariant**: an order attachment of kind `signature` is read and removed,
  as a row and as a stored file, only by the person who added it, by a member
  who holds `orders:approve` in the order's organization (any warehouse) and
  by the order's driver (read); other kinds keep the membership rule. A new
  attachment row names a stored file that is in the `order-attachments`
  bucket and that the caller can read, under exactly
  `{organization}/{order}/{file}` with the web's file-name rule
  (`OBJECT_FILENAME_SEGMENT`), with `uploaded_by` the caller or empty; one
  stored file is named by at most one row (`order_request_attachments_storage_path_key`).
  `anon` holds no privilege on `order_request_attachments`, `shipments` or
  `shipment_lines`; `authenticated` holds no `SELECT`, `INSERT`, `UPDATE` or
  `DELETE` on the two shipment tables, only `SELECT` and `DELETE` on
  attachments (the table has no `INSERT` rule since 0629, INV-C42) and no
  `DELETE` on `order_requests`. A `schedule_events` insert, update or delete
  asks `schedule:manage` and the Schedule module (an insert or update also a
  kit of the event's organization, `bundle_in_org`), and the insert keeps its
  member, own-event, warehouse, bundle-source-warehouse, order and
  warehouse-in-organization terms. `order_signature_photo_reader`,
  `order_attachment_object_readable` and `bundle_in_org` are `SECURITY
  DEFINER` with a pinned search path and executable by neither `anon` nor
  PUBLIC.
- **Why it matters**: a Wet signature photo is a person's signature; the
  bucket and the table are read through the member's own token, so the rule
  has to hold in both places, and a row may not point at a file it was not
  filed for. The shipment tables and `order_requests` are written by the
  service role only, and a Schedule event reaches every owner, admin and
  manager as a reminder.
- **Enforced by**: migration 0547 (the policies restated whole, the three
  helpers, the unique index, the revokes), with a preflight pinning eleven
  policies, a lock prelude and a post-check.
- **Tested at**: INV-50 and INV-51 (INV-51b is the planted control) and
  [`0547_order_photo_audience_and_grants.test.sql`](../../supabase/tests/0547_order_photo_audience_and_grants.test.sql)
  (audience, path rules, privileges, Schedule writes, helpers, policy text,
  and the preflight, lock prelude and post-check replayed from the recorded
  statements).

### INV-C17 — the default organization is a membership

- **Invariant**: a write by `anon` or a signed-in user that changes
  `user_profiles.default_organization_id` to a non-null value is refused
  (42501, hint `default_organization`) unless the account holds an accepted
  membership there that it can see; clearing it is allowed. A row guard
  (`trg_zz_user_profile_default_org`, enabled, before update, for each row,
  only when the column changes) enforces it. The owner, `service_role` and
  `SECURITY DEFINER` bodies are not API roles and pass. The completed-change
  row `user.email.changed` is filed under the account's audit organization
  (`_account_audit_organization`): its default when that is an accepted
  membership with no end time, else its oldest such membership, else none.
- **Why it matters**: the default organization is a preference the account
  writes on its own row, never proof of membership; an audit row about an
  account must never land in an organization the account is not a member of.
- **Enforced by**: migration 0550. The helper and both trigger functions are
  executable by no API role.
- **Tested at**:
  [`0550_default_organization_must_be_a_membership.test.sql`](../../supabase/tests/0550_default_organization_must_be_a_membership.test.sql)
  (refusals, kept-working writes, the helper case by case, the email-change
  flow end to end, the preflight, lock prelude and post-check replayed from
  the recorded statements, mutation controls).

### INV-C20 — retry key rows are removed only by the scheduled purge, and only past their scope's floor

- **Invariant**: `public.idempotency_keys` rows are removed by
  `public.purge_retry_keys()` and by nothing an API role can run. The function
  is `SECURITY DEFINER` with an empty search path, executable by
  `service_role` alone (called as `authenticated` or `anon` it raises 42501,
  `retry_keys_not_allowed`), and removes a row only when both of its
  timestamps are older than the floor of its scope (the numbers are written
  in `public._retry_key_floors()` and nowhere else; a scope not listed is
  never removed), oldest first, at most 5,000 rows a call, skipping a row
  another transaction holds. `anon` and `authenticated` hold no `DELETE` on
  the table. The migration removes nothing when applied.
- **Why it matters**: a retry key is how a repeated request is recognised and
  answered with its stored answer. Removing keys too early would turn a
  repeated request into a new one; never removing them would let the table
  grow without limit. The floors are wide, the removal is bounded and
  switched off by default, and no API role can run it.
- **Enforced by**: migration 0553 (the two functions, their privileges, a
  preflight and a post-check), and the daily `purge-ai-chat-history` job,
  which calls the purge only while its flag equals `on`.
- **Tested at**:
  [`0553_retry_key_retention.test.sql`](../../supabase/tests/0553_retry_key_retention.test.sql)
  (posture, gate, floors per scope, batch, replays per kind of request, the
  preflight and post-check replayed from the recorded statements) and
  `scripts/db-concurrency/0553_migration_lock_footprint.sh`.

### INV-C18 — serial numbers follow the item and the warehouse

- **Invariant**: `serial_registry` has one rule per command, each `TO
  authenticated`, and no rule for all commands. `serial_registry_select`
  returns a row to a member of its organization who may read the row's
  warehouse (manager rank and above read every warehouse) and may open its
  item (the item is read under the member's own rules); its membership and
  warehouse questions are the per-statement sets of the item read rule
  (`rls_member_org_ids`, `rls_manager_org_ids`, `rls_inv_read_full_warehouse_ids`,
  `rls_inv_read_assigned_warehouse_ids`), not a per-row function call, and give
  the answer of `has_org_role` / `user_can_access_warehouse` for every kind of
  member. `serial_registry_insert`,
  `_update` and `_delete` ask staff rank, then manager rank or write access to
  the row's warehouse, then an item of the row's own organization that the
  member may change (manager rank, or an item with no warehouse, or write
  access to the item's warehouse); inserted and changed rows also name a
  warehouse of the row's organization. The permission `items:update` is not
  part of the rule.
- **Why it matters**: the app asks the same of every serial list and save
  (`SerialsService`), so the database follows the app's rule and does not
  depend on which client wrote the row. A rule for all commands also answers
  reads, so it must not sit beside the read rule.
- **Enforced by**: migration 0558, behind a preflight, a lock prelude and a
  post-check.
- **Tested at**:
  [`0558_serial_rows_follow_item_and_warehouse_access.test.sql`](../../supabase/tests/0558_serial_rows_follow_item_and_warehouse_access.test.sql)
  (reads and writes for each kind of member, the read rule's set form against
  the per-row gates it replaces for every kind of member, the statements the
  phone's older
  versions send under the old and the new rules, the receipt functions, the
  rule text, the mutation controls, the preflight, lock prelude and
  post-check replayed from the recorded statements) and the lock footprint in
  `scripts/db-concurrency/0558_migration_lock_footprint.sh`.

### INV-C21 — receipts and purchase order lines follow the warehouse

- **Invariant**: `receipts`, `receipt_lines` and `receipt_line_lots` have one
  rule per command, each `TO authenticated`, and no rule for all commands.
  `receipts_select` returns a receipt to a member of its organization whose
  warehouses (every warehouse for manager rank and above, the assigned ones for
  staff and viewers) include the receipt's warehouse; lines and lots follow
  their receipt. The write rules ask staff rank, then manager rank or write
  access to the receipt's warehouse (a receipt also names a warehouse of its
  own organization). `purchase_order_items_select` returns a line to manager
  rank and above, or to a member who may read the line's purchase order.
- **Why it matters**: the app lists receipts and purchase order lines of the
  member's own warehouses, and the stock tables answer by warehouse; a rule that
  answers only by membership shows other warehouses' receipts to anyone in the
  organization. The set helpers keep the read rule to one answer per statement,
  not one per row.
- **Enforced by**: migration 0560, behind a preflight, a lock prelude and a
  post-check.
- **Tested at**:
  [`0560_receipts_and_po_lines_follow_warehouse_access.test.sql`](../../supabase/tests/0560_receipts_and_po_lines_follow_warehouse_access.test.sql)
  (reads and writes for each kind of member, posting and reversing a receipt,
  the purchase order page's reads, the set form against the per-row form, the
  rule text, the mutation controls, the preflight, lock prelude and post-check
  replayed from the recorded statements) and the lock footprint in
  `scripts/db-concurrency/0560_migration_lock_footprint.sh`.

### INV-C22 — an order's date moves its Schedule event only within the member's warehouses

- **Invariant**: `revise_order_needed_by` changes the order's needed-by for
  every caller it admits, and changes the order's Schedule event only when the
  event has no warehouse or the caller may write the event's warehouse
  (`user_can_access_warehouse`, write).
- **Why it matters**: the function runs with the owner's rights, so the check
  on the event's own warehouse is made in the function.
- **Enforced by**: migration 0561 (a preflight and a post-check).
- **Tested at**:
  [`0561_order_date_moves_only_events_the_member_may_write.test.sql`](../../supabase/tests/0561_order_date_moves_only_events_the_member_may_write.test.sql).

### INV-C9 — API roles hold none of TRUNCATE, REFERENCES, TRIGGER and MAINTAIN; the report functions and the attachment tables hold their rules

- **Invariant**: no relation of `public` that the migration role owns gives
  `anon` or `authenticated` any of `TRUNCATE`, `REFERENCES`, `TRIGGER` or
  `MAINTAIN`, and the migration role's default table privileges (in `public`
  and database-wide) give neither role any of them, so a new table starts
  without them. The six `report_*` functions are executable by `authenticated`
  only (not `anon`, `PUBLIC` or `service_role`), and their bodies refuse a call
  with no signed-in user whatever role makes it. `item_attachments` keeps row
  level security with no policy and the `item-attachments` bucket is gone;
  `maintenance_request_attachments` has no INSERT policy and gives neither
  `anon` nor `authenticated` INSERT (its rows are written by the server), and
  every row's `storage_path` is `{organization_id}/{maintenance_request_id}/
  {uuid}.{jpg|jpeg|png|webp}` with a `thumbnail_path` that is empty or that
  photo's own `{uuid}-thumb.webp` (a validated CHECK).
- **Why it matters**: the four privileges are for table administration, not
  for any call the apps make; the server's own role keeps them. A rule that the
  report functions answer a signed-in user only keeps the reports on the
  caller's own rows. A photo row that names only its own request's folder
  keeps every reader of the row on one path shape.
- **Enforced by**: migrations 0564 (privileges, default privileges, the report
  function bodies) and 0569 (policies, the empty bucket, the path rule), each
  behind a preflight and a post-check; 0569 also behind a lock prelude.
- **Tested at**:
  [`0564_privileges_no_caller_uses.test.sql`](../../supabase/tests/0564_privileges_no_caller_uses.test.sql),
  [`0569_unused_attachment_rules_and_photo_path_check.test.sql`](../../supabase/tests/0569_unused_attachment_rules_and_photo_path_check.test.sql)
  and `security_invariants.test.sql` INV-52, INV-53 and INV-53b (with planted
  grants as the mutation control); lock footprints in
  `scripts/db-concurrency/0564_migration_lock_footprint.sh` and
  `scripts/db-concurrency/0569_migration_lock_footprint.sh`.

### INV-C23 — membership writes ask the permission the app asks

- **Invariant**: on `public.organization_members`, `organization_members_update`
  asks the admin role and either `members:update_role` or `members:invite`, in
  both clauses, and `organization_members_delete` asks the member's own row or
  the admin role and `members:remove`. A row trigger
  (`trg_zz_organization_members_permission_guard`, which calls the
  `SECURITY INVOKER` function `_guard_organization_member_permissions`, before
  every update, for each row), for `anon` and `authenticated` only, asks
  `members:update_role` for a change of `role` or `is_delivery_driver` and
  `members:invite` for a change of `all_warehouses`, and refuses with 42501 and
  a plain sentence. It fires after the owner and column guard of 0393, which
  keeps its own refusals. The owner and an owner-level Act-as seat hold every
  permission by role; a member below admin changes no membership row. The
  service role, the table's owner and `SECURITY DEFINER` code are not held.
  `organization_members_insert` is not in use (0473) and is not touched. Reads
  and every privilege are unchanged. A new column an admin may change belongs
  in the trigger function.
- **Why it matters**: the app asks the same permission before each of these
  writes (`TeamService`), so the database follows the app's rule and does not
  depend on which client wrote the row.
- **Enforced by**: migration 0566, two rules restated whole by drop and create
  and one function with one trigger, behind a preflight, a lock prelude and a
  post-check.
- **Tested at**:
  [`0566_member_writes_follow_permission.test.sql`](../../supabase/tests/0566_member_writes_follow_permission.test.sql)
  (every write shape for each kind of member, the phone's request, a member's
  own removal, reads, the rule text, the function's posture, the mutation
  controls, the preflight, lock prelude and post-check replayed from the
  recorded statements) and the lock footprint in
  `scripts/db-concurrency/0566_migration_lock_footprint.sh`.

### INV-C24 — a portal user row is written only by the server

- **Invariant**: on `public.customer_users`, `anon` and `authenticated` hold
  no `INSERT`, no `UPDATE` and no column-level privilege of either kind, and
  PUBLIC holds nothing. `SELECT` and `DELETE` stay for them (the Customers
  page reads and removes with the member's own client; row-level security
  still decides which rows), and `service_role` holds every privilege. The
  only writer of a row is the server: the invite writes it with the
  service-role client, after the module, permission, plan and
  customer-in-organization checks, for the account GoTrue returned for the
  address it has just emailed, and only once the email provider accepted the
  email. A member's token therefore cannot create a mapping for an account
  the workspace did not invite, nor change a row's address or inviter. No
  source writes the table with a member's client (a guard test reads the
  repository).
- **Why it matters**: the portal opens the workspace of the account's
  mappings. A mapping that the invited account never received an email for
  would let a workspace place itself in another workspace's customer's
  portal; and the portal stores an acceptance only through the invitation the
  person pressed (the pass the confirm route leaves, which names one account
  and one customer), never by a visit.
- **Enforced by**: migration 0568 (a revoke, behind a preflight and a
  post-check; it takes no table lock), the stamp trigger of 0544 as depth, and
  the invite's server-client write in `CustomersService.inviteUser`.
- **Tested at**: INV-54 and INV-54b,
  [`0568_portal_user_rows_are_written_by_the_server.test.sql`](../../supabase/tests/0568_portal_user_rows_are_written_by_the_server.test.sql)
  (the grants, the refusals for every role, the kept reads, removals, stamps
  and cascades, the preflight and post-check replayed from the recorded
  statements), `src/test/customer-users-writes.guard.test.ts` and
  `src/test/portal-invite-pass.guard.test.ts`.

### INV-C25 — the per-person Realtime channels are private

- **Invariant**: `realtime.messages` carries exactly two rules, both `FOR
  SELECT TO authenticated`: `session_channel_read_own` and
  `perms_channel_read_own`. Each asks the message's extension (`broadcast`)
  and that the topic of the joined channel (`realtime.topic()`) equals
  `'user:' || auth.uid() || ':sessions'` or `':perms'`, as one exact text
  value. They call nothing in `public`, so a disabled account still receives
  the messages addressed to it. No `INSERT`, `UPDATE`, `DELETE` or `ALL` rule
  exists for any role: only the server (the service role) sends on these
  channels. The migration makes no grant or revoke.
- **Why it matters**: the messages say that a person's sessions ended and that
  their access changed; only that person's own sign-in should receive them,
  and only the server should be able to send them.
- **Enforced by**: migration 0570, behind a preflight (the table carries no
  rule yet), a lock prelude and a post-check. A rule added later on
  `realtime.messages` is a permissive rule that widens these two: the whole
  rule set is pinned by md5 in the test below.
- **Tested at**:
  [`0570_private_realtime_channels.test.sql`](../../supabase/tests/0570_private_realtime_channels.test.sql)
  (the rule set and its pinned md5, reads for each kind of caller, writes,
  mutation controls, the preflight, lock prelude and post-check replayed from
  the recorded statements) and the lock footprint in
  `scripts/db-concurrency/0570_migration_lock_footprint.sh`.

### INV-C26 — password changes and verified authenticators are recorded by the database

- **Invariant**: a change of an account's stored password value
  (`auth.users.encrypted_password`) writes one `audit_logs` row
  `auth_user.password.changed`; a factor that becomes verified (inserted
  verified, or its status moved to verified) writes `auth_factor.enrolled`; a
  verified factor that is deleted or whose status leaves verified writes
  `auth_factor.unenrolled`. The row is written in the transaction of the
  change, by a `SECURITY DEFINER` trigger function with an empty search path
  that no API role can execute; it holds the account, its audit organization
  (`_account_audit_organization`), `source` `database`, `made_as`, and for a
  factor its id and type, never a password value, secret or credential. A
  factor that was never verified, and a factor removed with its account, write
  nothing. The recorders never fail the write that fired them: an error is
  caught and logged as one server log line starting
  `account_audit_recorder_lost` (event and sqlstate only). The web's own rows
  for the same changes keep their names and are not folded.
- **Why it matters**: these changes happen inside the auth server, so a
  record kept only by the web is absent for any change that did not pass the
  web. The record is kept where the change is committed, without ever making
  sign-up, a password change or an authenticator set-up depend on it.
- **Enforced by**: migration 0572 (two functions, four `CREATE OR REPLACE
  TRIGGER` statements), behind a preflight, a lock prelude and a post-check.
- **Tested at**:
  [`0572_sign_in_changes_recorded_by_the_database.test.sql`](../../supabase/tests/0572_sign_in_changes_recorded_by_the_database.test.sql)
  and `security_invariants.test.sql` INV-55 and INV-55b (with planted
  controls); lock footprint in
  `scripts/db-concurrency/0572_migration_lock_footprint.sh`.

### INV-C27 — tables and a bucket that no app writes carry no member write rule

- **Invariant**: `import_jobs`, `inventory_stock`, `putaway_moves`,
  `size_count_adjustments` and `tolerance_profiles` keep row level security
  with their SELECT policy as the only policy, and give neither `anon` nor
  `authenticated` INSERT, UPDATE or DELETE (SELECT stays for both; the
  server's own role keeps all four privileges). `shipments`,
  `shipment_lines` and `outbox_events` give those two roles no write
  privilege either. `storage.objects` carries no INSERT, UPDATE or DELETE
  rule for the `size-count-training` or `cycle-count-scans` bucket (both are
  written only with the service-role client; their read rules stay).
- **Why it matters**: a rule or privilege no app uses is a write path only a
  hand-made request could take. The tables and buckets are written by the
  server's own role (or by nothing), so a signed-in member keeps every read
  and loses a write nothing in the web app or on the phone makes.
- **Enforced by**: migration 0575 (five policy drops, a REVOKE per table, two
  storage policy drops), behind a preflight with a lock-out guard, a lock
  prelude and a post-check.
- **Tested at**:
  [`0575_unused_table_and_bucket_writes.test.sql`](../../supabase/tests/0575_unused_table_and_bucket_writes.test.sql)
  and `security_invariants.test.sql` INV-56 and INV-56b (with planted
  controls); lock footprint in
  `scripts/db-concurrency/0575_migration_lock_footprint.sh`.

### INV-C28 — an order's attachments and a calendar event are written by the members the app lets write them

- **Invariant**: an `order_request_attachments` row is added or removed, and
  a file of the `order-attachments` bucket is added, changed or removed, only
  by a member who holds `orders:approve` while the Orders module is on and
  who may write in the order's warehouse (`user_can_access_warehouse(...,
  'write')`); a new row or file also needs the order out for delivery or
  completed, and a file name is exactly `{organization}/{order}/{file}`. The
  bucket asks it through `order_attachment_object_writable`, `SECURITY
  DEFINER` with an empty search path and executable by neither `anon` nor
  PUBLIC. A `schedule_events` update or delete asks `schedule:manage` and the
  Schedule module, and, when the event names a warehouse, write access to it
  (an update asks it of the new row as well). Reads, the other rules, every
  table privilege and every trigger are unchanged.
  Since 0629 the attachment rows are inserted by the server only (INV-C42):
  the terms above for a new row are the server's own checks.
- **Why it matters**: the web and the phone write these through the member's
  own token, so the database has to hold the same rule the app asks; a rank
  name no longer stands in for the permission that was granted or taken away.
- **Enforced by**: migration 0576 (the four table policies restated whole, the
  three bucket policies and the helper), behind a preflight, a lock prelude
  and a post-check.
- **Tested at**:
  [`0576_order_attachment_and_calendar_rules.test.sql`](../../supabase/tests/0576_order_attachment_and_calendar_rules.test.sql)
  and `security_invariants.test.sql` INV-57 and INV-57b (with planted
  controls); lock footprint in
  `scripts/db-concurrency/0576_migration_lock_footprint.sh`.

### INV-C29 — three actions need the authenticator code

- **Invariant**: `approve_po_import_commit`, `create_rental` and
  `set_user_category_access` start with
  `if not gate.session_meets_mfa() then raise exception 'Enter your
  authenticator code to continue.' using errcode = '42501', hint =
  'aal2_required'; end if;`. A session whose account has a verified factor
  and whose token is not at `aal2` is refused with that error before any other
  check of the function. A session at `aal2`, an account with no verified
  factor, and a call with no account on the request (the service role, a cron
  job, a trigger fired by a service write) reach the function's own first
  check as before. Signature, language, `SECURITY DEFINER`, `search_path`,
  owner, comment and grants (EXECUTE for `authenticated` and `service_role`
  only) are unchanged.
- **Why it matters**: the web's step-up prompt and the phone's code screen
  act on `42501` with the hint `aal2_required`; these three functions write
  with their owner's rights, so the rule has to be asked inside each of them.
- **Enforced by**: migration 0578, behind a preflight (each body is the pinned
  one, the helper is the 0571 body) and a post-check (each body is the pinned
  new body, equals its old body once the check is taken out, and starts with
  the check).
- **Tested at**:
  [`0578_three_actions_need_the_authenticator_code.test.sql`](../../supabase/tests/0578_three_actions_need_the_authenticator_code.test.sql)
  (behaviour for each kind of session, mutation controls, structure, the
  preflight and post-check replayed from the recorded statements) and
  `security_invariants.test.sql` INV-58 and INV-58b; lock footprint in
  `scripts/db-concurrency/0578_migration_lock_footprint.sh`.

### INV-C30 — ending the account's sessions needs the sign-in factors met

- **Invariant**: `public.revoke_my_other_sessions` and
  `public.revoke_my_session` begin with the check `gate.session_meets_mfa()`.
  A session that has not met its account's sign-in factors (the account has
  a verified factor and the token's `aal` is not `aal2`) is refused with
  SQLSTATE `42501`, hint `aal2_required` and the sentence "Enter your
  authenticator code to continue."; no session is ended. A session at
  `aal2`, an account with no verified factor, and a request with no account
  on it (the service role) are answered by the function's own body.
  `public.list_my_sessions` is not changed.
- **Why it matters**: ending sessions is a change to the account, so it
  follows the same sign-in rule as the other changes that need the code.
- **Enforced by**: migration 0579 (two `CREATE OR REPLACE FUNCTION`
  statements, the grants restated), behind a preflight that pins the
  earlier bodies by md5 and a post-check.
- **Tested at**:
  [`0579_session_functions_need_the_authenticator_code.test.sql`](../../supabase/tests/0579_session_functions_need_the_authenticator_code.test.sql)
  and `security_invariants.test.sql` INV-59 and INV-59b (with planted
  controls); lock footprint in
  `scripts/db-concurrency/0579_migration_lock_footprint.sh`.

### INV-C31 — a session that owes its authenticator code reads only its own membership rows

- **Invariant**: `public.organization_members` carries four `RESTRICTIVE`
  rules for `authenticated`, `aal2_gate_select`, `aal2_gate_insert`,
  `aal2_gate_update` and `aal2_gate_delete`. Each asks
  `gate.session_meets_mfa()` (true with no account on the request, at the
  second level, or for an account with no verified factor); the select rule
  also lets through a row whose `user_id` is the caller's own. The write rules
  have no such term. So a session that owes its code reads its own membership
  rows and no other member's, and inserts, updates and deletes nothing; every
  other session is unchanged. The four rules the table already carries are
  not touched. The SECURITY DEFINER helpers (`is_org_member`, `has_org_role`,
  `has_permission`, the `rls_*` functions) run as the table's owner, to which
  row level security does not apply, and answer the same for every session.
- **Why it matters**: a person who holds only the password of an account with
  an authenticator should not read the list of their colleagues' memberships
  or change any of them.
- **Enforced by**: migration 0584, behind a preflight, a lock prelude and a
  post-check. A permissive rule added later cannot widen what these rules
  refuse (they combine with it by AND); only a change to these four rules can.
- **Tested at**:
  [`0584_membership_rows_need_the_authenticator_code.test.sql`](../../supabase/tests/0584_membership_rows_need_the_authenticator_code.test.sql)
  (the rule set pinned by md5, every cell for each kind of session compared
  with the table without the four rules, the helpers, a sweep of every table
  readable by authenticated, the paths of a session that owes its code,
  mutation controls, the preflight, lock prelude and post-check replayed from
  the recorded statements); lock footprint in
  `scripts/db-concurrency/0584_migration_lock_footprint.sh`.

### INV-C32 — a session that owes its authenticator code reads only its own set-up rows and writes none

- **Invariant**: `public.user_onboarding`, `public.user_appearance` and
  `public.push_tokens` each carry four `RESTRICTIVE` rules for `authenticated`,
  `aal2_gate_select`, `aal2_gate_insert`, `aal2_gate_update` and
  `aal2_gate_delete`. Each asks `gate.session_meets_mfa()` (true with no
  account on the request, at the second level, or for an account with no
  verified factor). The select rules also let through a row whose `user_id` is
  the caller's own, and so does the `push_tokens` delete rule (a phone that
  signs out while it owes its code removes its own device token). No other
  write rule has such a term. So a session that owes its code reads its own
  rows, inserts and updates nothing, and deletes nothing but its own push
  token rows; every other session is unchanged. The seven rules the tables
  already carry are not touched, and the SECURITY DEFINER functions that name
  the tables (`register_push_token`, the push dispatch trigger) run as the
  tables' owner, to which row level security does not apply.
- **Why it matters**: a person who holds only the password of an account with
  an authenticator should not change that account's saved look, tour progress
  or push token bindings.
- **Enforced by**: migration 0585, behind a preflight, a lock prelude and a
  post-check. A permissive rule added later cannot widen what these rules
  refuse (they combine with it by AND); only a change to these twelve rules
  can.
- **Tested at**:
  [`0585_setup_rows_need_the_authenticator_code.test.sql`](../../supabase/tests/0585_setup_rows_need_the_authenticator_code.test.sql)
  (the rule sets pinned by md5, every cell for each kind of session compared
  with the tables without the twelve rules, the push token delete the phone
  sends, the functions that name the tables, a sweep of every table readable
  by a role, mutation controls, the preflight, lock prelude and post-check
  replayed from the recorded statements); lock footprint in
  `scripts/db-concurrency/0585_migration_lock_footprint.sh`.

### INV-C33 — a session that owes its authenticator code reads and writes no row of the live stock, order, notification and purchasing tables

- **Invariant**: each of `public.inventory_items`, `public.stock_movements`,
  `public.notifications`, `public.order_requests`, `public.purchase_orders`,
  `public.rentals`, `public.po_imports`, `public.stock_reservations`,
  `public.role_permission_overrides` and `public.user_permission_overrides`
  carries one `RESTRICTIVE` rule named `aal2_gate`, for all commands, to
  `authenticated`, whose `USING` and `WITH CHECK` are both
  `(select gate.session_meets_mfa())` (true with no account on the request, at
  the second level, or for an account with no verified factor). The rule has
  no exception. So a session that owes its code reads, inserts, updates and
  deletes nothing in these tables; every other session, the service role, the
  SECURITY DEFINER functions and the triggers they fire are unchanged. The
  rules each table already carries are not touched. A permissive rule added
  later cannot widen what `aal2_gate` refuses (they combine by AND).
- **Why it matters**: a person who holds only the password of an account with
  an authenticator should not read or change the stock, its movements,
  orders, purchasing rows, notifications or permission overrides.
- **Enforced by**: migrations 0589 to 0594 (one per group of tables), each
  behind a preflight, a lock prelude and a post-check.
- **Tested at**: the six tests
  `supabase/tests/0589_inventory_items_need_the_authenticator_code.test.sql`
  to `supabase/tests/0594_reservations_and_overrides_need_the_authenticator_code.test.sql`
  (the rule set pinned by md5, every cell for each kind of session compared
  with the table without the rule, dependents, a sweep of every table
  readable by authenticated, mutation controls, the preflight, lock prelude
  and post-check replayed from the recorded statements); lock footprints in
  `scripts/db-concurrency/0589_migration_lock_footprint.sh` to
  `scripts/db-concurrency/0594_migration_lock_footprint.sh`.

### INV-C34 — order, return and stock-level actions need the authenticator code

- **Invariant**: `approve_order_request`, `approve_partial`,
  `complete_picking`, `complete_picking_with_racks`, `approve_return`,
  `receive_return`, `create_return_request` and `apply_level_delta` start with
  `if not gate.session_meets_mfa() then raise exception 'Enter your
  authenticator code to continue.' using errcode = '42501', hint =
  'aal2_required'; end if;`. A session whose account has a verified factor
  and whose token is not at `aal2` is refused with that error before any other
  check of the function. A session at `aal2`, an account with no verified
  factor, and a call with no account on the request (the service role, a cron
  job, a trigger fired by a service write) reach the function's own first
  check as before. A call made inside the database (`approve_return` reaching
  `approve_partial` to issue a replacement, `ledger.post_cycle_count` reaching
  `apply_level_delta`) is made in the caller's request and meets the check
  at its first function. Signature, language, `SECURITY DEFINER`, settings,
  owner, comment and grants are unchanged.
- **Why it matters**: the web's step-up prompt and the phone's code screen
  act on `42501` with the hint `aal2_required`; these functions write with
  their owner's rights, so the rule has to be asked inside each of them.
- **Enforced by**: migration 0613, behind a preflight (each body is the pinned
  one, the helper is the 0571 body) and a post-check (each body is the pinned
  new body, equals its old body once the check is taken out, and starts with
  the check).
- **Tested at**:
  [`0613_order_and_return_actions_need_the_authenticator_code.test.sql`](../../supabase/tests/0613_order_and_return_actions_need_the_authenticator_code.test.sql)
  (behaviour for each kind of session, mutation controls, structure, the
  preflight and post-check replayed from the recorded statements) and
  `security_invariants.test.sql` INV-60 and INV-60b; lock footprint in
  `scripts/db-concurrency/0613_migration_lock_footprint.sh`.

### INV-C35 — customer-portal rows name rows of their own organization

- **Invariant**: a customer's price list, the item of a price list item and
  the item of a customer catalog entry belong to the organization of the row
  they are written on (the customer's, the price list's, the customer's). The
  new row of every insert and update is judged by this in the `WITH CHECK` of
  `customers_write`, `price_list_items_write` and `customer_catalog_write`;
  holding the right to write in two organizations does not allow a row of one to
  name a row of the other. `USING` is as it was, so a row that already names
  another organization can still be read and removed by the people who could
  before; a change to it is judged by the new terms. `customer_users_write` is
  unchanged (its only reference is the customer it sits under, and 0568 left
  the member-facing roles no insert or update privilege on it).
- **Why it matters**: the references are single-column foreign keys, so the
  database alone does not tie them to one organization.
- **Enforced by**: migration 0619, behind a preflight (helper bodies, the rules
  as they were, grants, triggers, the default permission, and a count of the
  rows that already name another organization, which must be zero) and a
  post-check (the new rule text, the comments, the helpers, grants and triggers).
- **Tested at**:
  [`0619_portal_rows_reference_own_organization.test.sql`](../../supabase/tests/0619_portal_rows_reference_own_organization.test.sql)
  (every default role over nine write shapes, the refused shapes for one
  organization and for a manager of both, legacy rows, mutation controls, the
  preflight, lock prelude and post-check replayed from the recorded statements)
  and `security_invariants.test.sql` INV-61 and INV-61b; lock footprint in
  `scripts/db-concurrency/0619_migration_lock_footprint.sh`.

### INV-C36 — three platform columns of organizations are read through the service role only

- **Invariant**: `authenticated` holds no whole-table `SELECT` on
  `public.organizations` and holds `SELECT` on 31 columns by name; it holds
  none on `billing_notes`, `custom_price_cents` and `custom_price_interval`.
  A select as a member that names one of the three, or asks for every column
  (`select *`, a `RETURNING *`, a whole-row value), is refused with `42501`.
  The platform console reads and writes the three with the service role
  client; no member read of the web or the phone app names them or asks for
  every column. `INSERT`, `UPDATE` and `DELETE` privileges, the row rules, the
  billing write guard (0218) and the grants of `anon` and `service_role` are
  unchanged. **A new column of `organizations` needs its grant decided in its
  own migration**: until it is granted by name it is not readable by
  `authenticated`, and the pgTAP pin of the column list and of the column
  grants turns red until the migration says so.
- **Why it matters**: the row rule lets any member read their own
  organization's row, and a row rule grants every column of it. The three
  columns are the platform operator's private notes and price for the
  workspace.
- **Enforced by**: migration 0620 (column-level `SELECT`, as 0311 did for
  `user_profiles`), behind a preflight (the exact column list, the privileges
  of the three roles) and a post-check.
- **Tested at**:
  [`0620_organization_platform_notes_readable_by_the_platform_only.test.sql`](../../supabase/tests/0620_organization_platform_notes_readable_by_the_platform_only.test.sql)
  (every default role keeps the request-context function, the dashboard
  organization read, the API context reads and the phone's membership embed;
  refusals; the service role; the column list and grants pinned; mutation
  controls; the preflight, lock prelude and post-check replayed from the
  recorded statements), the source guard
  [`organization-platform-columns.guard.test.ts`](../../apps/web/src/lib/auth/organization-platform-columns.guard.test.ts)
  and the lock footprint in
  `scripts/db-concurrency/0620_migration_lock_footprint.sh`.

### INV-C37 — two tables that only the server's role uses give the API roles no privilege

- **Invariant**: `inventory_stock` and `putaway_moves` give neither `anon`
  nor `authenticated` any table or column privilege (read or write). Their
  rules (the SELECT rule and `aal2_gate`) and row level security are as they
  were; the server's own role keeps SELECT, INSERT, UPDATE and DELETE. The
  put-away function (`putaway_transfer`, caller rights) is executable by the
  server's role only. No view, no foreign key, no rule of another table and
  no caller-rights function other than that one depends on either table.
- **Why it matters**: nothing a member does in the web app or on the phone
  reads or writes these tables; a privilege that no flow uses is a read path
  that only a hand-made request could take.
- **Enforced by**: migration 0621 (a REVOKE per table), behind a preflight
  (the rules are the pinned ones, the census above, a lock-out guard for the
  server's role; a second run stops) and a post-check.
- **Tested at**:
  [`0621_two_unused_warehouse_tables_closed_to_member_roles.test.sql`](../../supabase/tests/0621_two_unused_warehouse_tables_closed_to_member_roles.test.sql)
  (catalog, refusals for every default role, flows that keep working, the
  preflight and post-check replayed from the recorded statements); lock
  footprint in `scripts/db-concurrency/0621_migration_lock_footprint.sh`.

### INV-C38 — a price list stays in its organization

- **Invariant**: for the API roles (`authenticated`, `anon`) an update that
  changes `organization_id` of a row of `public.price_lists` is refused with
  `42501` ("A price list cannot be moved to another organization."), whatever
  the person's rank in either organization, by an update, an upsert or a
  bulk update. An update that leaves `organization_id` as it is (a rename, the
  same value sent again), an insert and a delete are as before for every
  default role. The service role, a `SECURITY DEFINER` body owned by the
  database owner and foreign key actions are not held (as for customers, 0463);
  no application code and no SQL function changes the column.
- **Why it matters**: the organization of a price list is the fact that its
  prices and the customers naming it are judged against (0619); the write rule
  asks for rights in the row's organization and does not itself keep the column
  fixed, so a rule on the column is what holds it.
- **Enforced by**: migration 0622 (`tg_organization_id_fixed` of 0462, bound
  `BEFORE UPDATE FOR EACH ROW ... WHEN (new.organization_id IS DISTINCT FROM
  old.organization_id)`), behind a preflight (the function's body and
  privileges, the table's one trigger, no second run) and a post-check.
- **Tested at**:
  [`0622_price_list_keeps_its_organization.test.sql`](../../supabase/tests/0622_price_list_keeps_its_organization.test.sql)
  (every persona over the move, the upsert and the bulk move, the kept shapes
  for every default role, the web's whole flow, the roles the guard does not
  hold, the catalog, mutation controls, the preflight, lock prelude and
  post-check replayed from the recorded statements) and
  `security_invariants.test.sql` INV-62 and INV-62b; lock footprint in
  `scripts/db-concurrency/0622_migration_lock_footprint.sh`.

### INV-C39 — a procedure video row holds the paths of its own organization and procedure

- **Invariant**: the video path and the poster path (when there is one) of a
  procedure video row are `{organization_id}/{procedure_id}/{file}` of the
  row's own organization and procedure, with a file name of one to 120
  letters, digits, underscores or hyphens and one to three extensions of one
  to ten letters or digits (the shape the web writes and checks). The new row
  of every insert and update by a signed-in member is judged by this in the
  `WITH CHECK` of `procedure_videos_insert` and `procedure_videos_update`;
  `USING` is as it was, so a row that already holds another path can still be
  read and removed by the people who could before; a change to it is judged by
  the new terms. The service role is not row-secured and is held to the same
  shape by the web.
- **Why it matters**: the web signs the stored path with the service role, so
  the row is the only record of which stored file a video is; the web checks
  the shape when it records and when it signs, and the database now holds the
  same rule for a member's own write.
- **Enforced by**: migration 0623, behind a preflight (helper bodies, the rules
  as they were, grants, triggers, constraints, the default permission, and a
  count of stored rows whose paths do not fit, which must be zero) and a
  post-check (the new rule text, the comments, the helpers, constraints,
  grants and triggers).
- **Tested at**:
  [`0623_procedure_video_rows_name_paths_of_their_own_procedure.test.sql`](../../supabase/tests/0623_procedure_video_rows_name_paths_of_their_own_procedure.test.sql)
  (every default role over seven write shapes, a list of paths that fit and
  paths that do not, on insert and update, legacy rows, mutation controls, the
  preflight, lock prelude and post-check replayed from the recorded
  statements) and `security_invariants.test.sql` INV-64 and INV-64b; lock
  footprint in `scripts/db-concurrency/0623_migration_lock_footprint.sh`.

### INV-C40 — reading an organization's invitations asks the admin role and members:invite

- **Invariant**: `organization_invites_select` (FOR SELECT, `authenticated`)
  accepts a row only for a person who is an admin of its organization and
  holds `members:invite`: the two terms the table's insert, update and delete
  rules ask. The owner and an owner-level Act-as seat hold every permission by
  role; the admin role holds `members:invite` by default; a member below
  admin reads none, with or without the permission. The invited person's own
  page, the sign-up and accept paths and the Perf Lab check read through the
  service role, and the removal counts through `SECURITY DEFINER` code, none
  of which the rule touches. No row, column, trigger, function or grant
  changes. A page that counts open invitations asks `members:invite` before
  it reads.
- **Why it matters**: the app lists invitations only for a person who holds
  `members:invite`; the database follows the app's rule instead of relying on
  which client asked.
- **Enforced by**: migration 0624 (one rule restated whole by drop and
  create), behind a preflight (helper bodies, the table's five rules as the
  catalog deparses them, the privileges and triggers, a lock-out guard on the
  default holders of the permission; a second run stops), a lock prelude and a
  post-check.
- **Tested at**:
  [`0624_pending_invitations_read_asks_the_invite_permission.test.sql`](../../supabase/tests/0624_pending_invitations_read_asks_the_invite_permission.test.sql)
  (every default role, a person's own setting and a role's setting, the Team
  page flow, the removal count, refusals, the rule text, mutation controls, the
  preflight, lock prelude and post-check replayed from the recorded
  statements) and the lock footprint in
  `scripts/db-concurrency/0624_migration_lock_footprint.sh`.

### INV-C41 — the upload rules of the maintenance-photos and exception-evidence buckets ask what their feature asks

- **Invariant**: `maintenance-photos org write` and `exception-evidence org write`
  (FOR INSERT, `authenticated`, on `storage.objects`) accept an object only
  when the first folder of its name is an organization in which the caller
  holds what the feature that owns the bucket asks, and the account is not
  disabled. Maintenance photos: `maintenance_requests:submit` and the
  `maintenance_requests` module being on. Exception photos: `items:read` and
  `stock:adjust` (no module: exceptions belong to the core inventory module;
  no warehouse term: that check stays with the server), and the whole name is
  still `{uuid}/{uuid}/{uuid}.(jpg|jpeg|png|webp)`. The first folder is
  compared as text in both, so a first folder that is not a uuid is a plain
  refusal. The restrictive session rule `aal2_gate` is untouched and ANDed.
  No select, update or delete rule names either bucket; the server reads and
  writes with the service role. No row, object, bucket, grant, trigger or
  function changes.
- **Why it matters**: the services that mint the upload addresses ask these
  terms; the database asks the same ones.
- **Enforced by**: migration 0625 (each rule restated whole by drop and
  create, policy statements last), behind a preflight (both rules pinned by
  md5 of the catalog's text, no other rule names either bucket, the session
  rule present, the five helpers pinned, a lock-out guard on the default
  holders of the three permissions; a second run stops), a lock prelude and a
  post-check.
- **Tested at**:
  [`0625_two_upload_rules_ask_the_feature_permission.test.sql`](../../supabase/tests/0625_two_upload_rules_ask_the_feature_permission.test.sql)
  (every default role, per-person and per-role settings, a module-off
  organization, an expired Act-as seat, a disabled and a pending account,
  foreign and non-uuid folders, the rule text, mutation controls, the
  preflight, lock prelude and post-check replayed from the recorded
  statements) and the lock footprint in
  `scripts/db-concurrency/0625_migration_lock_footprint.sh`.

### INV-C42 — the rows of po_attachments and order_request_attachments are inserted by the server only

- **Invariant**: a row of `public.po_attachments` or
  `public.order_request_attachments` is inserted by the server (the web
  services `PoAttachmentsService.add` and `OrderAttachmentsService.add`, which
  the phone's finalize routes call), with the service-role client, after its
  own checks of the caller, of the parent and of the stored file. Neither table
  has an INSERT rule, and `anon` and `authenticated` hold no INSERT privilege
  on either. Each table keeps exactly three rules: the restrictive session rule
  `aal2_gate`, the read rule and the delete rule; `authenticated` holds SELECT
  and DELETE on both and nothing else, `anon` holds nothing on
  `po_attachments`, and the service role keeps every privilege. No trigger,
  column, row or function changes.
- **Why it matters**: the checks that decide whether a row may exist (the
  stored file, its type, the caller's permission, the parent's state) are the
  server's; the database states that the server is the only writer.
- **Enforced by**: migration 0629 (the two insert rules dropped and the
  privileges revoked), behind a preflight (both tables, each of their four
  rules pinned by md5 of the catalog's text, the privileges, no trigger of the
  tables' own, no function that writes either table, the service role's
  privileges; a second run stops), a lock prelude and a post-check. A later
  change must not grant INSERT on either table to `anon` or `authenticated`
  and must not add a permissive INSERT or ALL rule to either table.
- **Tested at**:
  [`0629_attachment_rows_are_inserted_by_the_server_only.test.sql`](../../supabase/tests/0629_attachment_rows_are_inserted_by_the_server_only.test.sql)
  (the service role's insert and the whole server flow, reads and deletes
  of the people who do them, direct inserts refused for a manager, the owner
  and staff holding the override, anon and update refused, the rules and
  privileges as the catalog shows them, mutation controls, the preflight, lock
  prelude and post-check replayed from the recorded statements),
  [`attachment_rows_written_by_the_server.test.sql`](../../supabase/tests/attachment_rows_written_by_the_server.test.sql)
  and the lock footprint in
  `scripts/db-concurrency/0629_migration_lock_footprint.sh`.

### INV-C43 — a factor becomes verified only with a permission the server wrote

- **Invariant**: the status of a row of `auth.mfa_factors` changes to
  `verified` only when a row of `public.factor_confirm_permissions` names that
  factor and its account and has not ended (at most 5 minutes after it was
  made). The permission is used once: the change deletes it in the same
  statement that checks it. Without it the change is refused (`42501`, hint
  `factor_confirm_permission`) and nothing about the factor changes. The rule
  holds for every writer: the auth server, the table's owner, an
  administrator, the service role. Enrolment, any other column, a change to
  unverified and a removal are not held to it. The gate function is
  `SECURITY DEFINER` with an empty search path, no role can execute it, and it
  catches nothing. One enabled BEFORE UPDATE OF status trigger on
  `auth.mfa_factors` calls it. The permission table has row level security on
  with no policy, `anon`, `authenticated` and `PUBLIC` hold nothing on it, and
  `service_role` holds SELECT, INSERT and DELETE only (SELECT because a
  DELETE with a condition reads the columns of its condition).
- **Why it matters**: a sign-in method is confirmed only after the app's own checks. The database holds that by requiring a row that only the app's server can write.
- **Enforced by**: migration 0637 (the table, row level security, explicit
  grants, post-check) and migration 0638 (the function and the trigger),
  behind a preflight, a lock prelude and a post-check. A later change must not
  add a policy or a grant to the permission table, must not add a way to
  confirm a factor without a row, and must not change the trigger's name,
  timing or condition. The prepared revert makes the trigger inert (its
  condition replaced by `false`) and never drops it; a census of the two auth
  tables' triggers in the release kit sees any such change.
- **Tested at**:
  [`0637_factor_confirm_permissions_table.test.sql`](../../supabase/tests/0637_factor_confirm_permissions_table.test.sql),
  [`0638_factor_confirm_follows_permission.test.sql`](../../supabase/tests/0638_factor_confirm_follows_permission.test.sql)
  (the gate for each condition, one use, what is not gated, posture, the
  preflight, lock prelude and post-check replayed from the recorded
  statements, the revert statement and its re-arm, mutation controls),
  `security_invariants.test.sql` INV-65 and INV-65b (with planted controls)
  and the lock footprint in
  `scripts/db-concurrency/0638_migration_lock_footprint.sh`.

---

## 4. Storage — path shape and bucket exposure

### The mechanism (HI-8)

Five services accepted a client-supplied storage path, gated it with
`path.startsWith(orgId + '/')`, and handed it to a Supabase Storage client. A
prefix check is a **negative** guard: it asserts what the front of the string
looks like and says nothing about the rest. `@supabase/storage-js` interpolates
the path directly into a `fetch()` URL, and the WHATWG URL parser resolves `..`
segments **before the request leaves Node**, so

```
${orgId}/../../item-images/<victim-org>/<victim-item>/cover.jpg
```

passes `startsWith`, escapes the org folder **and the bucket**, and comes back as
a **service-role-signed URL that RLS never evaluated**. The traversal is
invisible if you reason only about the string you think you received, because the
normalization happens downstream of your check.

The fix is a strict **positive shape**: the path must be exactly the form the
mint produces, built from server-known ids. A denylist has to enumerate every
encoding of "go up a level"; a positive shape only has to enumerate what a
legitimate path looks like, and `..`, `%2e%2e`, `%252e%252e`, a leading `/`, a
`\`, an embedded NUL and a different-bucket hop all fall outside it for free.

### INV-D1 — a caller-supplied storage path is validated against a positive shape

- **Invariant**: no code path signs, downloads or deletes a storage object at a
  client-supplied path without first matching that path against a strict
  anchored shape built from server-known ids.
- **Why it matters**: the signing client is the **service-role** client on
  several of these paths, so RLS is not a backstop. The prefix check was the only
  guard, and it did not hold.
- **Enforced by**: [`apps/web/src/lib/storage-path.ts`](../../apps/web/src/lib/storage-path.ts) —
  two deliberately redundant layers, a segment/character denylist
  (`hasUnsafeStorageSegment`) and then the anchored shape match, composed by
  `isValidStoragePath`. Callers must go through `isValidStoragePath`; the shape
  match alone is not the entry point.
- **Tested at**: `apps/web/src/lib/storage-path.test.ts` (the validator,
  including regex-metacharacter injection through the id arguments) and
  `apps/web/src/server/services/storage-path-traversal.test.ts` (every
  bucket-writing service refuses traversal and cross-org paths).
- **Not machine-checkable generically**: "no _future_ call site forgets to call
  the validator" cannot be asserted from the database, and a source-grep
  assertion for it would be brittle enough to be worse than the review rule. The
  mitigation is INV-D2, which does not depend on the call site behaving.

### INV-D2 — the database refuses the traversal alphabet regardless of writer

- **Invariant**: every column in `public` whose name contains `path` carries a
  `CHECK` constraint refusing `..`, `%`, a leading `/`, `//`, `\`, control
  characters, over-length and empty — or is on the recorded known-gap list.
- **Why it matters**: the service-layer shape check is bypassable, because the
  service layer is not the only writer. `authenticated` holds `INSERT` on these
  tables through PostgREST and their write policies gate the _role_ and FK-org
  consistency, never the _value_ of the path. Two live examples:
  `apps/mobile/src/components/po-attachments.tsx` inserts into
  `public.po_attachments` directly through PostgREST and never calls the service;
  and `maintenance_request_attachments`' `INSERT` policy lets a request's own
  requester insert a row, so a hand-rolled request can name any path it likes.
- **Enforced by**: migration
  [`0323`](../../supabase/migrations/0323_storage_path_shape_constraints.sql) —
  nine `CHECK` constraints, written inline rather than as a helper function on
  purpose. A `CHECK` that calls a function is only as immutable as that function:
  a later `create or replace` silently changes what every constraint means with
  no re-validation.
- **Tested at**: INV-15 (sweep with a known-gap allowlist, over ordinary and
  partitioned tables), INV-16 (no stale gap entry), INV-17 and INV-18
  (controls, in both directions), INV-18b and INV-18c (a planted table). A
  `CHECK` counts for a column only when the constraint **covers that column**
  (the column is in its `conkey`) and its text refuses both `..` and `%`; the
  column's name appearing in a sibling's constraint does not count. INV-16
  reads the same binding, so a gap row is stale only when the column's own
  `CHECK` carries the whole floor. INV-18b plants a column whose only
  traversal `CHECK` covers a sibling and one whose `CHECK` refuses `..` alone;
  both must be named unguarded, and INV-18c keeps both on the gap list.
  Residual: a multi-column `CHECK` that covers a column but tests only its
  sibling would still pass; none exists (each floor `CHECK` covers exactly its
  own column).

The constraints are `NOT VALID` deliberately. Production was verified clean
before the change — 1,001 rows across the seven columns, zero `..`, zero `%`,
longest path 127 characters against a 400 cap — so a validating constraint would
very probably have succeeded. "Very probably" is the wrong risk posture for a
deploy: `add constraint` without `NOT VALID` takes an `ACCESS EXCLUSIVE` lock and
full-scans the table, and if one row disagrees the migration aborts, which in
this repo means pending migrations and crashed pages. `NOT VALID` enforces the
invariant on every new insert and update — the entire attack surface, since the
threat is a hostile write and not a legacy row. Promoting them with `validate
constraint` is a separate, safe owner step (`SHARE UPDATE EXCLUSIVE`, no read or
write block) and the re-check query is in 0323's header.

**A known gap is recorded rather than omitted.** The gap list in the invariant
test is empty today: the five columns 0323 left without the floor
(`item_attachments.storage_path`, `cycle_count_ai_scans.photo_storage_path`,
`import_jobs.storage_path`, `size_count_training_samples.image_storage_path`,
`support_tickets.attachment_path`) were constrained by migration
[`0326`](../../supabase/migrations/0326_storage_path_floor_completion.sql),
which deleted their rows in the same change. The list stays as the place a
future gap is recorded, so the exposure is visible in CI output and a _new_ path
column still fails INV-15 rather than joining a gap silently. Closing one means
deleting its row from the allowlist in the same change as the constraint
migration; INV-16 fails if that is forgotten.

### INV-D3 — bucket exposure is an allowlist

- **Invariant**: no `storage.buckets` row has `public = true` unless it is
  allowlisted, and every bucket sets a `file_size_limit`.
- **Why it matters**: a public bucket serves every object in it from an
  unauthenticated URL with **no policy evaluation** — the object key is the only
  secret, and object keys here are built from ids that appear in storage paths and
  dashboard URLs. And an uncapped bucket is a storage-exhaustion and
  cost-amplification primitive for any principal that can write to it, since the
  cap is the only limit that applies to a direct upload that never transits our
  server.
- **Enforced by**: the bucket definitions in their creating migrations.
- **Tested at**: INV-19, INV-20, with INV-21 as the control. Current state: 12
  buckets, 2 public (`org-logos`, `user-avatars` — both render in shared UI and
  outbound email), 12 with a size cap. Read scoping of `user-avatars` to the
  owning user's folder is proven end-to-end against `storage.objects` in
  `0322_quantity_guards_avatar_scope_override_clears.test.sql`, not merely as
  policy text. INV-42 (control INV-42b, from 0483) keeps every permissive
  `storage.objects` policy limited to one named bucket, no policy naming
  `held-uploads` and none on `storage.buckets`, so a private bucket with no
  policy of its own stays out of reach of anon and authenticated. The `org-logos`
  read rule (0551) is "org-logos admin read": an admin of the organization named by
  the first folder of the object name reads that folder, and nobody else reads the
  bucket's object list (an object is still served by its public address, as above).
  Proven against `storage.objects` in `0551_logo_bucket_read_rule.test.sql`.

---

## 5. Service-role boundary

The service-role key bypasses RLS completely. It is the one credential in the
system for which no database-level guard exists, so its boundary is drawn in
application structure.

### INV-E1 — the service-role key cannot reach a client bundle

- **Invariant**: no module that can be imported into a client bundle can reach
  `SUPABASE_SERVICE_ROLE_KEY`.
- **Why it matters**: a service-role key in a browser bundle is total compromise
  of every tenant's data, and it is a mistake that ships silently — the code
  works.
- **Enforced by**: mechanically, and this is the strong part. The key is only
  readable through [`apps/web/src/lib/env.ts`](../../apps/web/src/lib/env.ts),
  which begins `import 'server-only'`, so **any** client-bundle import of it is a
  **build error** rather than a review miss.
  [`apps/web/src/lib/supabase/admin.ts`](../../apps/web/src/lib/supabase/admin.ts)
  reads the key only from that module, and client components read
  `NEXT_PUBLIC_*` from `lib/env.client.ts` instead.
- **Tested at**: `pnpm build` is the test — the `server-only` guard fails the
  compile. That is a stronger enforcement than any assertion could be, and no
  unit test is added for it. Current state: zero client components reference
  `createAdminClient`.

### INV-E2 — a request-scoped read uses the caller's client, not the admin client

- **Invariant**: data returned to a user is read through the user-authenticated
  client (`ctx.supabase`) unless there is a stated reason the operation must
  bypass RLS.
- **Why it matters**: `createAdminClient()` returns rows from every tenant. Using
  it for convenience — to avoid debugging a policy, to "just make the query
  work" — converts an RLS-protected read into an unprotected one with no visible
  symptom. The legitimate uses are narrow: webhooks with no user, scheduled jobs,
  platform-admin tooling, and the few paths that must read across tenants by
  design.
- **Enforced by**: review, plus the service/context layering — `ctx.supabase` is
  the user-authed client and is what services receive.
- **Tested at**: **not covered by a generic executable assertion, and that is a
  real gap.** `createAdminClient` is referenced in 178 files in `apps/web/src`;
  no automated rule distinguishes a justified use from a lazy one, because the
  distinction is semantic. What _is_ tested is the consequence in specific
  places: AI tool reads are asserted org-scoped
  (`apps/web/src/lib/ai/tools.security.test.ts`,
  `supabase/tests/0320_semantic_search_org_scope.test.sql`), and the service-role
  storage-signing paths are asserted shape-constrained
  (`apps/web/src/server/services/public-items.test.ts`). Any new admin-client
  call site is a review item; treat "why is this not `ctx.supabase`?" as a
  required question, and the answer belongs in a comment at the call site.

### INV-E3 — a cron or webhook entry point authenticates before acting

- **Invariant**: every route that acts with service-role privileges on an
  unauthenticated inbound request validates a shared secret and fails closed if
  that secret is unset.
- **Why it matters**: these routes are the internet-facing half of the
  service-role boundary. Failing _open_ on a missing secret is the dangerous
  default, because a misconfigured deploy then exposes an unauthenticated
  privileged endpoint.
- **Enforced by**: `CRON_SECRET` / `STRIPE_WEBHOOK_SECRET` validation on every
  inbound call, both fail-closed if unset (`SECURITY.md`).
- **Tested at**: per-route gate tests (for example
  `apps/web/src/app/api/books/extract-isbns-ai/route.gates.test.ts`,
  `apps/web/src/app/api/v1/items/upc-lookup/route.gates.test.ts`). There is no
  generic sweep asserting that _every_ cron route is gated; adding one would be
  a worthwhile follow-up and is listed as such in the README.

### INV-E4 — a Bearer route reads as the caller, and an admin read waits for the caller's own perimeter

- **Invariant**: a route the phone calls with `Authorization: Bearer` makes
  every per-caller read through `ctx.supabase`, never through the cookie client
  (`@/lib/supabase/server` `createClient`), the request-cached helpers that use
  it (`getModulesForRequest`, `readWarehousesForRequest`) or a page-only helper
  (`withContext`, `requireOrgContext`). Where it reaches a shared admin-client
  read (a cached catalog, a site list, a photo map), it first checks the id it
  will read against what the caller can read with their own client. The phone
  storefront's three reads (phone ordering PO-3: `GET /api/v1/orders/storefront`,
  `/catalog`, `/catalog/photos`) are the first routes held to this by a test.
- **Why it matters**: on a Bearer request the cookie client is anonymous, and
  row level security answers an anonymous reader with nothing, not an error. A
  staff member or viewer then gets an empty warehouse list, an empty catalog,
  no kits and no Frequently ordered, silently; a test driven as a manager
  passes with the bug in place, because owner, admin and manager skip the
  catalog scope read. In the other direction, the storefront's sites loader
  reads with the admin client by warehouse id alone, so a foreign id would
  answer another organization's site names and addresses if no perimeter came
  first (`assertWarehouseAccess` returns early for full-access roles and is not
  enough).
- **Enforced by**: `OrderStorefrontService` (the gates, the kill switch, the
  warehouse perimeter from `warehouses_select` as the caller, then the loaders);
  the web loaders' optional caller parameters (`resolveCatalogScopeKey` and
  `loadCatalogItems` take the caller's client, `loadOrderKits` the caller's
  modules and client, `readFrequentlyOrdered` the caller's client), outside the
  cached callbacks, whose source text stays pinned.
- **Tested at**: `apps/web/src/app/api/v1/orders/storefront/bearer-safe.guard.test.ts`
  drives the three routes through the real service and loaders as a viewer
  with category grants and a charter-scoped assignment, with the cookie client
  and `getModulesForRequest` made to throw, and asserts the five scope helpers
  went to `ctx.supabase` and the answers are exactly the viewer's rows; the
  same file fails on any banned helper named in the routes, the service, the
  answer helper or `orders-phone-catalog.ts`.
  `apps/web/src/server/services/order-storefront.test.ts` covers the perimeter
  (a foreign, a hidden and an archived warehouse each refused before any
  shared read; an id in capitals read as the stored lower-case id) and the
  trimmed, price-free item.
- **Accepted, not enforced (same as the web)**: the photo map is signed once
  per organization and warehouse with the admin client, and every caller at
  that warehouse receives the same URL strings, each valid for 30 days from
  signing (`ORDER_PHOTO_URL_TTL_SECONDS`). The answer is filtered to the
  caller's own catalog, so a caller receives only photos of items they may
  see, but a viewer whose category grant or assignment is later removed keeps
  working URLs for the photos already received until they expire. The web
  storefront's thumbnail map behaves the same way (a 30-day sign the browser
  receives in the page payload), so the phone shows nobody anything new. The
  signer cannot be pointed at another organization's object: image row paths
  are held by 0381 (`item_image_row_path_ok` in the insert and update checks)
  and 0323 (`item_images_storage_path_safe`, `item_images_thumb_path_safe`).
  If removal must bite sooner, shorten the TTL of both maps together
  (`ORDER_PHOTO_URL_TTL_SECONDS` and the web loader's
  `THUMB_SIGNED_URL_TTL_SEC`).

### INV-E5 — a cookie-authenticated write that a browser did not send from this origin is refused

- **Invariant**: every route handler under `apps/web/src/app` that exports
  `POST`, `PUT`, `PATCH` or `DELETE` either builds its context through
  `withApiContext`, whose cookie path answers null (the route's own signed-out
  answer) for a write that carries no Bearer token unless the browser places
  it on a page of this origin: `Sec-Fetch-Site`, when present, is
  `same-origin`; `Origin`, when present, names a host the request was
  addressed to; and at least one of the two is present (a write with neither
  is refused, fail closed). Or it is on the reviewed exemption list in
  [`cookie-write-routes.guard.test.ts`](../../apps/web/src/test/cookie-write-routes.guard.test.ts),
  with how it authenticates and why it needs no cookie rule, and it imports no
  cookie-session reader. Every call of `withApiContext` or of the returns
  routes' two shared gates hands it the request it was given, or one rebuilt
  with the same URL, method and headers (changed only by `X-Organization-Id`).
- **Why it matters**: a browser attaches the session cookie to a request
  whatever page made it. The cookies are `SameSite=Lax`, which stops a page on
  another site from posting with them but not a page on a sibling subdomain
  (the same site), and Next.js checks `Origin` before a server action, never
  before a route handler. Found 2026-10-24 by the automated push review of the
  cycle-count clear route and confirmed as a class: 96 of the 150 route files
  that use `withApiContext` handled a write with the cookie session and no
  check. Only the order sign route and `/api/v1/me/release-state` refused a
  cross-site post, each with its own copy of the rule, and both skipped any
  `Authorization` header although `withApiContext` reads the cookie for anything
  but `Bearer <token>`. The same inventory found `/auth/confirm` verifying an
  emailed token posted from any site and setting the session from it, so a page
  holding a link for its own account could sign a visitor's browser into that
  account (login CSRF).
- **Enforced by**: `refusesCrossSiteCookieWrite` in
  [`cross-site-request.ts`](../../apps/web/src/lib/auth/cross-site-request.ts),
  called at the top of `withApiContext`'s cookie path, before `getUser`, and by
  the sign and release-state routes before they build a context (each keeps
  its own answer: the one 404, and 403). Never judged: a Bearer caller (the
  phone, which sends one on every signed-in call), `GET`, `HEAD` and
  `OPTIONS`. A write with neither header is refused because every browser the
  app supports (Chrome, Edge and Firefox 111+, Safari 16.4+) sends `Origin` on
  any request whose method is not `GET` or `HEAD` (the Fetch standard, "append
  a request Origin header"), so only a client, proxy or extension that strips
  both sends one; a test or script that drives a cookie write sends an
  `Origin`, as the app's own pages do. The `Origin` host is compared with the
  request URL's host, the `Host` header and the first `X-Forwarded-Host`: on
  Vercel all three name the public host, and under `next dev` the URL says
  `localhost` whatever the browser typed. `/auth/confirm` calls
  `fetchSiteIsElsewhere` before `verifyOtp`: its page is `no-referrer`, so its
  own form posts `Origin: null` and only `Sec-Fetch-Site` can be read. A post
  there with no `Sec-Fetch-Site` is verified and logged (type only), by
  decision: without that header no header tells its own post from another
  site's, so refusing would refuse every browser without Fetch Metadata on a
  page that opens on whatever device holds the email. Every link the app emails names the account it is for (docket
  S25): `r` carries the user id GoTrue returned with the token and the time
  the link was built, with an HMAC-SHA256 tag over those, the link's type and
  its token hash, keyed with a key derived from the service key under a fixed
  label ([`confirm-recipient.ts`](../../apps/web/src/lib/auth/confirm-recipient.ts);
  [`confirm-link.ts`](../../apps/web/src/lib/auth/confirm-link.ts) is the only
  code that writes such a link). The page checks `r` before anything else (a
  changed, moved or relabelled one gets the type's refused answer and one past
  65 minutes the expired answer, with no lookup), looks the account up with
  the service client and prints its full address above the form, and names
  both accounts when the browser is signed in as another one (compared by id).
  A failed or slow lookup gets a "try again" page with no form, and an
  email-change link whose change GoTrue no longer holds (completed, cancelled,
  or replaced by a newer request) gets the expired answer with neither
  address. `POST` checks `r` again before `verifyOtp`, and a session GoTrue
  made for another account than `r` names is signed out again in the same
  answer. The press counts only once the page has been visible, in front and
  quiet for a second (no press, key, scroll or resize in it), and every
  address the page names has been on screen through such a second: wholly,
  or, for one taller than the window, each of its lines
  ([`press-gate.ts`](../../apps/web/src/app/auth/confirm/press-gate.ts)); the
  page gives no element an id, so no link opens it scrolled to the button. A
  window swap (DoubleClickjacking), or a window another site opens small and
  scrolled past the line or into the middle of a long address, therefore
  gets no press before the account's address has been on screen for a
  second. The button is disabled in the markup and enabled only by that
  script, as its last step, and the script adds a field to the form when it
  lets a press through and takes it away whenever the page is not armed;
  `POST` gives a post without the field the type's refused answer (logged,
  type only) before `r` is read or `verifyOtp` is called. So nothing can be
  pressed where the script does not run, or before the end of it has
  arrived, and a browser that runs no script reads on the page that it needs
  JavaScript. A change to the CSP that stops inline scripts therefore stops
  every emailed link until the gate gets a nonce (the B17 test in
  `security-headers.test.ts` says so). Three of the app's headers stand
  behind the gate as a second line: the two that refuse a frame
  (`X-Frame-Options: DENY`, `frame-ancestors 'none'`) and the opener policy;
  [`security-headers.test.ts`](../../apps/web/src/test/security-headers.test.ts)
  holds all three to the page's path. A link without `r` gets the type's
  refused answer, on `GET` before the session is read or any account is
  looked up and on `POST` before `verifyOtp`, and is logged (type only):
  every link the app writes carries one. A link GoTrue's own mailer writes
  from a dashboard email template carries none, so it is refused as well.
  Where a link lands is fixed by its type
  ([`confirm-landing.ts`](../../apps/web/src/lib/auth/confirm-landing.ts)),
  not chosen by the link. The two `GET`s that spend something of the person's
  ask `sentFromAnotherOrigin` (`Sec-Fetch-Site` present and neither
  `same-origin` nor `none`): `/auth/session-ended` then clears only a session
  GoTrue no longer has and otherwise sends the browser to the dashboard, and
  `exportRateLimited` answers 403 before the export budget is touched.
- **Tested at**:
  [`cross-site-request.test.ts`](../../apps/web/src/lib/auth/cross-site-request.test.ts)
  (the rule: every method, both headers, neither header, `null` and malformed
  origins, Bearer and other `Authorization` schemes, local and proxied hosts);
  [`api-context.cross-site.test.ts`](../../apps/web/src/lib/auth/api-context.cross-site.test.ts)
  (the real `withApiContext` refuses before the session is read, a header-less
  cookie write included, and a same-origin write, a Bearer write and a `GET`
  still resolve);
  [`cookie-write-routes.guard.test.ts`](../../apps/web/src/test/cookie-write-routes.guard.test.ts)
  (the allowlist sweep over the route files' syntax trees, with a self-test;
  on 2026-10-24 it read 224 route files: 128 write handlers, 114 through a
  gate, 13 exempt and one re-export, and 193 gate calls); the record route's
  and release-state's `route.cross-site.test.ts` (end to end through Next's
  App Route module);
  [`auth/confirm/route.test.ts`](../../apps/web/src/app/auth/confirm/route.test.ts)
  (login CSRF: a post from another site, `r` checked on `GET` and `POST`
  before any lookup or `verifyOtp`, a link without `r` refused on both, the
  account's address and the notices, the failed lookup, a session made for another account, the gate on the
  page after a form whose one button is disabled as sent, the words for a
  browser that runs no script, a post without the gate's field refused
  before anything is spent, the fixed landing);
  [`route.recipient-session.test.ts`](../../apps/web/src/app/auth/confirm/route.recipient-session.test.ts)
  (the real `@supabase/ssr` and auth-js: a press that GoTrue answers for
  another account leaves with no session cookie, signed out of that session
  only);
  [`confirm-recipient.test.ts`](../../apps/web/src/lib/auth/confirm-recipient.test.ts)
  (the signature: a known-answer vector, every changed part refused, the issue
  time's bounds, the lab harness's copy held to the same vector);
  [`confirm-link.test.ts`](../../apps/web/src/lib/auth/confirm-link.test.ts)
  (the one link writer, and the account lookup's found, gone and failed
  answers within five seconds);
  [`press-gate.test.ts`](../../apps/web/src/app/auth/confirm/press-gate.test.ts)
  (the page's own script: the quiet second, focus, visibility, the window swap,
  every address on screen through the second at any window size or scroll,
  line by line for one taller than the window, a browser that never reports
  focus, the button enabled as the script's last step, and the field on the
  form only for a press the gate let through);
  [`route.email-change-replaced.test.ts`](../../apps/web/src/app/auth/confirm/route.email-change-replaced.test.ts)
  (the real email-change link builder and route: a link sent to a mistyped
  address, opened after the change was corrected or completed, shows neither
  address);
  [`confirm-landing.test.ts`](../../apps/web/src/lib/auth/confirm-landing.test.ts)
  (each type's landings, and sweeps over the syntax tree of every source: the
  five link builders are the only ones that ask GoTrue for a link token, each
  as many times as reviewed and each signing for the id GoTrue returned with
  its link; no source but the link writer and the page names the page's
  path; in the rest of the repository only the two sign-in harnesses do
  either, each signing `r` and waiting for the gate; and the page's `POST`
  is the only code in the repository that spends a link's token, after it
  has asked for the gate's field);
  [`security-headers.test.ts`](../../apps/web/src/test/security-headers.test.ts)
  (the opener policy header and the two headers that refuse a frame reach
  the page, each in one value; `route.test.ts` holds the page to setting
  none of the three itself);
  [`auth/session-ended/route.test.ts`](../../apps/web/src/app/auth/session-ended/route.test.ts)
  (another origin's link, image or frame leaves a live session alone and still
  clears a gone one); and
  [`export-rate-limit.test.ts`](../../apps/web/src/lib/export-rate-limit.test.ts)
  with
  [`export-routes.limit-order.test.ts`](../../apps/web/src/app/api/export-routes.limit-order.test.ts)
  (an export another origin's page asked for is refused before the budget,
  the audit row and the alert, and every export route hands the limiter its
  own request).
- **Not covered by this rule: a `GET`.** A top-level navigation from any site
  carries the `SameSite=Lax` cookie, and so does an image, script or frame a
  sibling subdomain loads (the same site), so a `GET` that changes state needs
  its own defence. The `GET` handlers that do, as read on 2026-10-25 (115 of
  the 224 route files export one), and each one's defence:
  - the cron jobs, behind `CRON_SECRET` (INV-E3);
  - the two accounting OAuth callbacks, which match their `state` against the
    pending connection row under RLS;
  - `/auth/callback`, which creates a session from a PKCE code: the code
    verifier is a cookie of the browser that started the flow, so a code from
    another browser fails;
  - `/auth/session-ended`, which ends this browser's session: for a request
    another origin's page made it clears only a session GoTrue no longer has
    (what the dashboard's own redirect sends there for), and a live one goes to
    the dashboard. The app's own link, an address typed or bookmarked (`none`)
    and a browser without Fetch Metadata sign out as before. Corrected
    2026-10-25: the first version of this entry missed it, and any page could
    sign the person out;
  - the 19 export routes (18 `GET`s and the `POST` builder): each export spends
    the person's one budget (40 an hour, fail closed), past it writes a
    `security.export_rate_limited` audit row and sends the organization's
    alert with their email, and five write an export audit row. Another page
    could lock the person out of exports for an hour and make them look like
    they were pulling data; a navigation that becomes a download leaves that
    page in place, so it can repeat. `exportRateLimited` now refuses an export
    another origin's page asked for, before all of that (also missed by the
    first version of this entry);
  - the per-minute read limits of 15 cookie `GET` routes (search, the
    dashboard value series, the ISBN and UPC lookups, bundles, product groups
    with their variants and linking suggestions, the order catalog,
    storefront, photos and submissions, staging, item history, the phone
    snapshot): each request adds one to a counter keyed by the person. A page
    on a sibling subdomain could hold one at its limit while it is open. It
    reads nothing (CORS), nothing is audited or sent, and the counters reset
    every minute, so this is accepted for now; the follow-up is a resource
    isolation rule in `withApiContext` (refuse a cookie `GET` that another
    origin's page made as anything but a top-level navigation).
  Whether a `GET` writes depends on the services it calls, so this list is a
  reading, not a sweep (section 8). Server actions are covered by Next's own
  `Origin` check, not by this rule.
- **Also not covered: login CSRF on `/auth/confirm`, which is narrowed, not
  closed.**
  - Navigate and press. Another site can send a browser to `/auth/confirm` with
    a link it holds for its own account (a reset link for its own address is
    one form away). The page must render for that navigation, because a click
    in webmail is a cross-site navigation too, and its form then posts from the
    app's own page, so `Sec-Fetch-Site` says `same-origin` and the press is
    verified. Since docket S25 the page prints the full address of the account
    the link is for before anyone presses (and both addresses when the browser
    is signed in as another account), the press counts only after a quiet
    second in front with every address it names on screen, another site can
    no longer sign the browser out first, and the link lands where its type
    says. What stays open: a person who reads another account's address and
    presses anyway; a person talked into stopping on the page and pressing
    again later, which the gate cannot tell from a real press (the address has
    then been on screen for at least a second, though the page may have been
    scrolled on since); and a lookalike address made to match the full one
    (much harder than matching a mask). A link without `r` names no account,
    and is refused before anything is read or spent. The first version of
    this entry presented the login CSRF as closed for every browser that
    sends Fetch Metadata; it was not.
  - A post from a browser that sends no `Sec-Fetch-Site` (one without Fetch
    Metadata, or one whose header an extension strips), which needs an unspent
    link for an account the attacker holds; the log line shows whether such
    posts happen.
  - A page on a sibling subdomain can also set cookies for the parent domain,
    which the browser then sends to the app beside its own. Supabase's session
    cookies do not use `__Host-` names (which a subdomain cannot set), so such
    a page may override or spoil the session cookie (a sign-out, or its own
    session) whatever the routes above check. Moving the session cookies to
    `__Host-` names is the follow-up.

---

## 6. The recurring bug patterns, as invariants

Four patterns in this codebase's ledger have each shipped at least once. They are
restated here as invariants because "remember pattern #24" is not an enforcement
mechanism.

### INV-F1 (pattern #24) — a policy change restates the whole predicate

- **Invariant**: a change to an existing policy is expressed as `drop policy`
  followed by `create policy` with **every** conjunct restated, never as
  `alter policy ... with check`.
- **Why it matters**: `alter policy ... with check` **replaces** the whole clause
  rather than amending it. The failure mode is a predicate that silently lost a
  conjunct: still valid SQL, still gated, just less gated than the author
  believed. There is no error and no log line.
- **Enforced by**: the migration convention, applied visibly — 0317, 0321 and
  0322 each carry a header explaining the drop-and-recreate and why.
- **Tested at**: **no honest generic assertion exists**, and none is faked here.
  Detecting a lost conjunct requires knowing which conjuncts were meant to be
  present, which is per-policy knowledge. It is covered two ways instead: the
  migration test for a changed policy pins its predicate — `0322` asserts
  `item_stock_levels_select`'s `qual` **text verbatim** for exactly this reason —
  and INV-11 plus INV-F2 catch the two shapes a lost conjunct most often degrades
  into (a literal true, and a self-comparison).

### INV-F2 (pattern #25) — no policy predicate contains a self-comparison

- **Invariant**: no parsed policy predicate in `public` contains
  `alias.column = alias.column` or `column = column`.
- **Why it matters**: an **unqualified** column inside a policy's `EXISTS`
  subquery binds to the **inner** relation, turning the intended cross-check into
  `organization_id = organization_id` — true for every row, gating nothing. This
  shipped once as a real **cross-tenant write hole**. It is close to invisible in
  review because the source text reads like a comparison; only the _parsed_
  predicate shows the self-comparison, which makes it detectable in the catalog
  and essentially undetectable by grepping migrations.
- **Enforced by**: qualifying every outer-table column in every policy subquery,
  stated in each affected migration's header.
- **Tested at**: INV-12, in **both** rendered forms — qualified (the `EXISTS`
  case) and unqualified (the direct case). Only the qualified leg existed at
  first; the unqualified leg was added after a mutation check showed a hand-made
  unqualified tautology sailing through. INV-13 and INV-14 are the controls that
  both legs match the bug and neither matches a legitimate comparison. Current
  state: zero hits.

### INV-F3 (pattern #23) — a filter that must include NULL rows does not use `.in()`

- **Invariant**: no PostgREST query relies on `.in()` or `.not.in()` to include
  rows whose filtered column may be NULL.
- **Why it matters**: PostgREST `.in()` / `not.in` **silently drops NULL rows**.
  The consequences here have been operational, not merely cosmetic: a
  `kind <> 'staging'` filter that dropped NULL-kind rows made stock held in site
  locations unpickable (migration 0292), and a `.in()` kind filter dropped
  NULL-kind site holdings in the set-rack path. In this schema NULL is
  **meaningful** — `locations.kind IS NULL` combined with a site-ish type _is_
  the encoding for a Site, and must never be backfilled.
- **Enforced by**: `is distinct from` in SQL, or filtering in JavaScript where
  the predicate cannot be expressed without dropping NULLs.
- **Tested at**: **not machine-checkable from the database** — this is a
  client-library behaviour in TypeScript, invisible to the catalog. Covered by
  the behavioural tests for the affected paths and by review. A lint rule banning
  `.in(` on nullable columns is not viable without type-aware analysis of the
  column's nullability; recorded as an unsolved enforcement problem rather than
  claimed as covered.

### INV-F4 (pattern #2) — a guarded write verifies it wrote

- **Invariant**: a conditional write expressed as `.update(...).eq(...)`
  terminates in `.select().maybeSingle()` (or equivalent) and the caller treats
  "no row returned" as a failure.
- **Why it matters**: `.update().eq()` **fails open**. If the `eq` matches
  nothing — because the row was already changed, or because the guard condition
  is what should have blocked the operation — PostgREST returns success with zero
  rows affected. A guard implemented this way reports that it enforced something
  it did not.
- **Enforced by**: the `.select().maybeSingle()` idiom, and services that raise
  on an empty result.
- **Tested at**: **not machine-checkable generically** (same reason as INV-F3).
  Covered by the guarded-write tests on the specific paths that use the pattern.
  Treat any new `.update().eq()` without a result check as a review blocker.

---

## 7. Accepted risks

Two fixes were **deliberately refused** during this program, with evidence.
Recording them as accepted, tracked risk — rather than leaving them off the list
as though they were done — is the point of this section. Both are pinned in
pgTAP, so a future change that quietly "fixes" one fails a test that explains why
it must not.

### AR-1 — `item_stock_levels.quantity` stays unconstrained — **RESOLVED (0327)**

- **The tempting fix**: add `check (quantity >= 0)`.
- **Why it was refused at the time**: it would convert an existing bug into a
  **mid-transaction failure**. `adjust_stock`'s explicit-location branch committed
  negatives, and `transfer_stock` wrote a negative before its guard ran.
  A `CHECK` would abort those transactions at the write instead of at the guard,
  turning a data-quality problem into a functional outage on stock adjustment and
  transfer — and the error the application maps would change from
  `insufficient_stock` (P0001) to a check violation.
- **The prerequisite, and how it was met**: migration `0327` made
  `adjust_stock`'s explicit-location draw conditional and moved
  `transfer_stock`'s sufficiency test into the draw itself (both still raise
  the same P0001 `insufficient_stock`), then added
  `item_stock_levels_quantity_nonneg` — `NOT VALID` plus an immediate
  `VALIDATE` (production checked 2026-08-11: zero negative rows) — in the
  **same change** that inverted the pins.
- **Pinned at (inverted)**: the `0322` and `0324` test files now assert
  **exactly one validated** `CHECK` constraint on that column, by name;
  [`0327_stock_rpc_integrity.test.sql`](../../supabase/tests/0327_stock_rpc_integrity.test.sql)
  asserts the behavioural halves — an over-transfer still raises
  `insufficient_stock` (P0001), **not** a 23514 from the constraint firing
  first, and an explicit-location over-draw no longer commits a negative row.

### AR-2 — `item_stock_levels_select` stays org-scoped, not warehouse-scoped — **RESOLVED (0331, completed for staff by 0371)**

- **The tempting fix**: narrow the policy to the caller's assigned warehouses,
  matching the warehouse scoping applied elsewhere in wave C.
- **Why it was refused at the time**: `post_cycle_count` derived its delta from
  a **sum over `item_stock_levels` evaluated under the caller's RLS**. Narrowing
  the policy makes that sum come up **short** for a caller with partial warehouse
  access, and the function then writes a **wrong number with no error**. That is
  silent stock corruption — strictly worse than the over-broad read it would be
  fixing, and undetectable without reconciling against physical count.
- **The prerequisite, and how it was met**: make every RPC read of the table
  independent of the caller's row visibility, then narrow the policy in the
  same change that inverts the pin. Met in three steps: `0327` routed
  `post_cycle_count`'s Σ through the `SECURITY DEFINER` helper
  `_cycle_count_org_stock_sum`; `0331` made `apply_level_delta` (its draw-down
  loops SELECT the holdings they consume) `SECURITY DEFINER` with an internal
  gate (staff+ member of the org owning the target item, derived from the item
  row; null-subject connections are the service path — anon EXECUTE is
  revoked), then recreated `item_stock_levels_select` in `0322`'s prescribed
  `purchase_orders_select` shape via the holding's location (`is_org_member`
  AND (manager+ OR the location's warehouse ∈ `my_warehouse_ids()` OR the
  location has no warehouse)); `0371` moved the last two caller-scoped
  statements — `adjust_stock`'s explicit-location upsert and conditional draw,
  and `transfer_stock`'s draw and destination upsert — into the
  `SECURITY DEFINER` `ledger.apply_holding_delta`, gated in its body
  (`ledger.active()`, staff+ of the item's org, location in that org, manager+
  or `caller_can_write_location`). The two ledger bodies stay
  `SECURITY INVOKER`: their `SELECT inventory_items ... FOR UPDATE` under the
  caller's RLS is the per-item authorization.
- **What it changes, honestly**: until 0371, `item_stock_levels_write` (0202)
  was `FOR ALL` with a **staff** `USING` floor, and permissive policies OR, so
  staff+ kept org-wide SELECT visibility through the write policy and 0331's
  narrowing bit only viewers. 0371 split that policy into
  `item_stock_levels_insert` and `item_stock_levels_update` (0202's predicates
  verbatim) which grant no SELECT, so **every role below manager, staff
  included, now sees only holdings in its assigned warehouses plus holdings at
  locations with no warehouse**. An unassigned staff member sees only the
  latter. Two gated `SECURITY DEFINER` read helpers keep screens honest:
  `item_holdings_elsewhere` gives a scoped member, per item they can read, the
  Staging / Unplaced / placed totals outside their scope, the ids of the placed
  locations holding them and how many of those are fine-grained placements
  (managers get nothing). There is no per-location quantity column, but a
  total that covers ONE location is that location's quantity (one hidden
  placed location; or the Staging or Unplaced of a single other warehouse).
  This is new information for viewers as well as staff. `location_stock_census` gives a manager or
  a `locations:manage` holder the org-wide count and total at one location for
  the archive guard. Holdings are still **charter-blind by design**:
  `my_warehouse_ids()` ignores charter scoping, so a charter-scoped member sees
  all holdings quantities at their warehouse even where item rows are
  charter-narrowed — 0322's prescription; anonymous quantities only. **Still
  open (owner decision, a follow-up)**: a null-location draw (the phone's quick
  −1, a manual removal in 'any' mode, `complete_picking`) goes through the
  frozen `apply_level_delta`, which draws the item's stock from any warehouse;
  the movement row records no from-location. **Also open (label-only parity,
  deferred by design)**: the phone's Books list, the web scanner lookup's rack
  holdings (item history dialog) and the count-sheet labels still build their
  placement LABEL from the holdings a staff member can see, with no "+N in
  other warehouses" and no "could not load" note. They never drive a write,
  but a book split between a Main crate and an Annex crate reads as Main-only
  there, while the web Books list says "+N in other warehouses". The phone
  Books list can reuse `readHoldingsElsewhere` (in parallel with
  `readRackHoldings`) when this is picked up.
- **Rollout (0371)**: the file sets `lock_timeout = '5s'` around its policy
  changes (ACCESS EXCLUSIVE on `item_stock_levels`); a push that meets a
  long-running reader fails with 55P03 and is retried, instead of queueing
  every stock read and write behind it (`holdings-migrations.guard.test.ts`
  pins this for every migration from 0370 that locks the table).
- **The web app's side (0371)**: `InventoryService.hiddenHoldingsFor` is the
  one caller of `item_holdings_elsewhere` (batches of at most 500 ids, in the
  POST body, started alongside the caller's own holdings read; skipped by
  ROLE for managers and above). It never throws: a failed read is
  `{ ok: false }`, never "nothing elsewhere". Guards FAIL CLOSED on it (the
  single and bulk item archive guards, the book crate prediction and
  reconciliation, bulk Set rack); displays say "Could not load stock in other
  warehouses" instead of printing a sum that may be missing a part (item page,
  Items and Books lists, transfer dialog). The location archive guard decides
  from `location_stock_census` and uses its own read only to name items. The
  transfer dialog offers scoped members only destinations they can write
  (owner decision Q4; `transfer_stock` still enforces it). `list()` asks only
  when the caller opts in (`withElsewhere`: the Items, Books and Rentals item
  lists), so search-as-you-type, pickers, exports and AI tools make no extra
  request; the pages that render the item tables are pinned to opt in. The
  bulk Set rack split rule and the list's split count add only hidden
  fine-grained placements (`placed_rack_locations`, classified with the same
  lists as `isRackShelfLocation`), so a Site in another warehouse no longer
  makes a single rack holding look split. The location archive refusal says
  "units in a warehouse you don't manage" when the caller cannot see the
  location's holdings at all, and "units of items you can't see" only for
  visible holdings of unreadable items. Every
  `item_stock_levels` reader under `apps/web/src/server` and `apps/web/src/app`
  is classified in `holdings-readers.guard.test.ts` (folds the hidden totals,
  complete by scope, label only, or service client), so a new reader that adds
  holdings up or decides from them cannot land without folding them in.
- **The phone's side (0371)**: `apps/mobile/src/lib/holdings-elsewhere.ts` is
  the phone's one caller of `item_holdings_elsewhere`, through the member's
  own client, with the same rules (skipped by ROLE for managers and above,
  where the role comes from `useRole`, whose shared cache is re-read once it
  is 30 s old and cleared on sign-out, so a demoted manager's phone does not
  keep skipping (`role-cache.ts`);
  batches of at most 500 ids in the POST body, started alongside the screen's
  own reads; never throws; a failure is `'unavailable'`, never "nothing
  elsewhere", and is not cached). The item screen and the scan sheet add an
  ELSEWHERE row ("+N in other warehouses") or the "Could not load stock in
  other warehouses" note, and never let holdings they know are incomplete
  refute the item's rack label. Move stock and Remove from rack name stock in
  other warehouses in their empty and partial states, say "Could not load this
  item's stock" when their own holdings read fails, and Move stock offers a
  scoped member only destinations in their assigned warehouses plus locations
  with no warehouse (Q4; read from `user_warehouse_assignments`, the rows the
  server's write check reads; a failed read narrows and says so). The phone
  writes still go through `/api/v1/items/[id]/transfer` and `remove-stock`,
  which enforce all of it. `holdings-elsewhere-wiring.test.ts` pins that no
  other phone file names the RPC.
- **Verification summaries (0374, F1-3)**: `item_verification_summaries(org,
  item ids)` is `SECURITY DEFINER` because it reads counts
  (`_latest_count_lines`, service_role only) and `stock_movements` past RLS; a
  member who can read an item but not its movements (no `activity_logs:read`
  and the item's warehouse outside `my_warehouse_ids()`) would otherwise get a
  silently low "movements since". It gates in its body (signed in,
  `is_org_member(org)`, `caller_can_read_item` per item, the item in the org),
  returns counts and the count's own facts only, never a movement row, and
  takes at most 500 ids. The item's last count and the open count holding it
  come only from a count line in the caller's warehouses
  (`cycle_count_lines_select`'s count and warehouse arms written inline, as in
  `cycle_count_line_progress`); otherwise those fields are null (0512, S48).
  Since 0513 (S93) the count tables' read rules also ask a count permission
  (`cycle_counts:read` or `stock:adjust`) and the card does not: the
  Physical count card is for every reader of the item, by design. So for a
  member who holds a count permission the card equals a direct read under the
  line rule, and a member without one (a viewer by default) still sees the
  card's count facts (the count's number, who counted and when, the counted
  and on-record quantities, the open count holding the item) though a direct
  read of the count or its lines shows nothing. Pinned for every persona in
  [`0512_cycle_count_edges.test.sql`](../../supabase/tests/0512_cycle_count_edges.test.sql),
  [`0512_cycle_count_item_page_parity.test.sql`](../../supabase/tests/0512_cycle_count_item_page_parity.test.sql)
  (P4: the viewer's card) and
  [`0513_cycle_count_helpers_follow_count_reads.test.sql`](../../supabase/tests/0513_cycle_count_helpers_follow_count_reads.test.sql)
  (K1). `location_holdings_visible(location)` is
  `item_stock_levels_select`'s location clause for one location
  (`SECURITY INVOKER`), held equal to the policy for every persona of its
  pgTAP file, so the location page says "not in your warehouses" instead of
  showing an empty location. Its open exceptions are read under the same
  location clause (`exception_occurrences` RLS, 0370), so there too it says
  they are not listed, and "none you can see" when items there are hidden
  from the reader, never "none recorded" (core `locationOpenIssuesEmptyCopy`).
  The web reader
  (`VerificationService.location`) is classified in
  `holdings-readers.guard.test.ts`. Pinned at
  [`0374_verification_summaries.test.sql`](../../supabase/tests/0374_verification_summaries.test.sql).
- **Pinned at (inverted)**: `0322`'s test asserts the **warehouse-scoped**
  `qual` verbatim;
  [`0331_ar2_warehouse_scope.test.sql`](../../supabase/tests/0331_ar2_warehouse_scope.test.sql)
  carries viewer and (since 0371, test 9 inverted) staff narrowing, RPC parity
  for a warehouse-scoped caller — now a behavioural kill for an invoker revert
  of `apply_level_delta`, because the staff caller really is narrowed — and the
  definer/grant structure of `apply_level_delta`. `0318`'s test inverted its
  `prosecdef = false` pin.
  [`0371_holdings_staff_scope.test.sql`](../../supabase/tests/0371_holdings_staff_scope.test.sql)
  pins the exact policy set, narrowing for six personas, both read helpers
  (including the complement property: visible + hidden = total), every staff
  RPC path with its error codes, the helper's gate line by line, and the
  divergence kill (a SELECT policy that hides every holding from staff, under
  which staff adjust and transfer still succeed). INV-33 and INV-35 turn the
  rule into catalog properties.

### Honest note on where these pins live

Both accepted risks are now **resolved and inverted**. AR-1's pins live in the
`0322`/`0324` tests (exactly one validated `CHECK`, by name) and `0327`'s test
(behavioral). AR-2's surviving pins live in `0322`'s test (the warehouse-scoped
`qual`, verbatim), `0331`'s test (behavioral parity + structure) and `0371`'s
test (the staff half, the helpers and the divergence kill). None are
duplicated in `security_invariants.test.sql` — duplicating would invite drift;
INV-33 and INV-35 there state the general rule, not these pins.
The cost of not duplicating should be named: **deleting a migration test file
removes its pins, and nothing in the invariant sweep would notice.** There is no
way to assert "a test file still exists" from inside pgTAP. Treat `0322`'s,
`0327`'s, `0331`'s and `0371`'s test files as load-bearing.

---

## 8. What is deliberately not covered by an executable test

Listing these is part of the deliverable. An invariants document that implies
everything is machine-checked is itself a form of overclaiming.

| Invariant                                       | Why no generic assertion                                                                                                    | What covers it instead                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| INV-D1 (every call site validates its path)     | "No future caller forgets" is not expressible in the catalog; a source-grep rule would be brittle enough to be net-negative | Per-service tests, plus INV-D2 as a writer-independent floor                                |
| INV-E2 (admin client used only where justified) | The distinction between a justified and a lazy bypass is semantic                                                           | Review, plus scoped tests on the AI and public-catalog read paths                           |
| INV-F1 (pattern #24)                            | Detecting a lost conjunct needs per-policy knowledge of the intended conjuncts                                              | Verbatim predicate pins in migration tests; INV-11 and INV-12 catch the common degradations |
| INV-F3 (pattern #23)                            | Client-library behaviour in TypeScript, invisible to Postgres; a lint rule needs column-nullability type analysis           | Behavioural tests on affected paths, review                                                 |
| INV-F4 (pattern #2)                             | Same                                                                                                                        | Guarded-write tests, review                                                                 |
| Cron-route secret gating (INV-E3)               | No sweep exists yet; one is feasible and is listed as a follow-up                                                           | Per-route gate tests                                                                        |
| A `GET` that changes state (INV-E5)             | Whether a `GET` writes depends on the services it calls, which a sweep over route files cannot read                         | The 2026-10-25 inventory in INV-E5, the export routes' sweep, review                        |

Also worth stating: `authenticated` holds table-level `INSERT`/`UPDATE`/`DELETE`
on essentially every table in `public`, because that is the Supabase default
grant. No invariant here asserts otherwise, and narrowing those grants is **not**
proposed as a quick win — RLS is the designed control, and revoking table
privileges would break PostgREST paths across the product. It is recorded so a
future reader does not mistake the absence of an assertion for an oversight.

---

## 9. Changing an invariant

The assertions are the specification. Making a red assertion green by editing the
assertion is the failure mode this document exists to prevent.

1. **A failing security assertion is a security regression until proven
   otherwise.** Establish which is wrong — the code or the invariant — before
   touching either.
2. **To add an allowlist entry**: put the reason in the `why` column, in the same
   commit as the change that needs it, and expect the reason to be challenged in
   review. An entry with no reason is a finding.
3. **To retire an invariant**: delete it here and in the test, in one commit,
   with the argument in the commit message. Do not leave a weakened assertion
   behind as a marker — a weakened assertion reads as coverage.
4. **After changing any assertion, run the mutation check.** Introduce the
   violation it is supposed to catch, confirm it goes red, revert. The recipes
   are in the invariant test's header. An assertion that has never been observed
   to fail has not been tested.

---

## 10. Confidence posture

Stated in measurable terms, because the alternative is a claim that cannot be
checked.

- **No known critical or high-severity vulnerability remains open** from waves
  A-E. The P0 (anon `EXECUTE` on ungated `SECURITY DEFINER` functions) is closed
  by migration 0318 for all 15 exploitable functions, and the class — not just
  those 15 — is now covered by an allowlist-based sweep.
- **The same class has recurred on the `authenticated` role** and is closed:
  SP-001, SP-059 and the `_cycle_count_location_facts` leak (section 2, INV-B3)
  — four definer functions any signed-in user could execute with no
  authorization in their bodies — closed by migrations 0346 and 0350 and swept
  from then on by INV-25/26. It is recorded on its own line rather than folded
  into the one above because it is the counterexample to reading that line as
  permanent: the sweep that would have caught it did not exist on the day the
  first P0 was declared closed. S49 found a second instance in the sweep
  itself: INV-25 counted a gate name in a comment as a gate. Since 0421 it
  reads code only, and `user_can_see_item_category` is no longer one of the
  functions it judges.
- **A high-assurance baseline is implemented and covered by executable
  invariants**: 66 class-wide assertions in
  `supabase/tests/security_invariants.test.sql`, plus the 196 other pgTAP
  files and the 512 vitest files on the manifests of
  `scripts/security-test.sh`, gated together as `pnpm security:test` and
  wired into CI.
- **Two risks are accepted and tracked**, not closed (section 7), each with a
  stated prerequisite and a pgTAP pin.
- **No `FOR ALL` policy sits on a warehouse-scoped table but `warehouses`'
  admin policy** (INV-C4): `purchase_orders` has `INSERT` and `UPDATE`
  policies since 0491, and allowlist G no longer lists it.
- **The tests have been mutation-checked**: a deliberate violation of six
  distinct invariants turned 10 of the 23 assertions that existed at the time
  red, and the database was restored afterwards. The recipes for repeating that
  are in the test header. INV-25 and INV-26, added later, do not rely on that
  one-off exercise: INV-29 and INV-30 plant the violating probes themselves, so
  those two assertions are mutation-checked on every run. INV-31, INV-33 and
  INV-35 (0371) follow the same pattern through INV-32, INV-34 and INV-36, and
  so do INV-15 and INV-16 (through INV-18b and INV-18c), INV-27 and INV-27b
  (through INV-28b), the call walk and the side-effect arm of INV-26 and
  INV-31 (through INV-30c, INV-30d and INV-30e), their structure-or-privilege
  arm (through INV-30f and INV-30g), INV-30h (through INV-30i), INV-5, INV-6
  and INV-11 on a
  partitioned table (through INV-7b and INV-11b), INV-40b (through INV-41b
  and INV-41e), INV-40c (through INV-41c and INV-41e) and INV-40d (through
  INV-41d).
- **What this does not establish**: no third-party penetration test has been
  performed, there is no SOC 2 or ISO 27001 process, and there is no bug bounty
  (`SECURITY.md`, "Things we haven't done"). Coverage of the invariants above is
  evidence about the properties they state, and nothing more.
