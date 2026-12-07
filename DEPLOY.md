# Deploying StockPilot to Vercel

This is a Turborepo monorepo with `apps/web` as the deployable Next.js app.
The Supabase backend is already provisioned and runs separately.

## 1. One-time Vercel project setup

Connect the repo at https://vercel.com/new and pick **the GitHub repo**, then:

| Setting | Value |
|---|---|
| Framework preset | Next.js (auto-detected) |
| **Root Directory** | `apps/web` |
| Build command | (leave default — it runs `next build`) |
| Install command | (leave default — Vercel runs `pnpm install` from repo root) |
| Output directory | (leave default) |
| Node version | 24.x (matches `.nvmrc` 24, the root engines field and CI; apps/web/package.json has no engines, so this setting is what Vercel runs) |

Vercel auto-detects pnpm monorepos and hoists installs correctly. No `vercel.json` is required.

## 2. Environment variables

Set every variable from `apps/web/.env.example` in the Vercel project's **Settings → Environment Variables**. The required ones are:

```
NEXT_PUBLIC_APP_URL=https://your-vercel-domain.vercel.app
NEXT_PUBLIC_SITE_NAME=StockPilot
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<from Supabase → Settings → API>
SUPABASE_SERVICE_ROLE_KEY=<from Supabase → Settings → API> # SECRET
```

Optional (only needed if you want those features live):

```
RESEND_API_KEY=...                 # transactional email; without it invites still work but emails are skipped
RESEND_FROM_EMAIL="StockPilot <hello@your-domain.com>"

# Stripe is not used in the internal-company build but the SDK is loaded;
# leave these blank in prod to keep the dead code dormant.
```

Set all of them for **Production**, **Preview**, and **Development** environments. The `SUPABASE_SERVICE_ROLE_KEY` and `RESEND_API_KEY` should be marked as encrypted (Vercel does this automatically for non-`NEXT_PUBLIC_` keys).

## 3. Supabase auth redirect URLs

In Supabase → **Authentication → URL Configuration**, set the production site and a local URL, and nothing else:

```
Site URL:  https://your-vercel-domain.vercel.app
Redirect URLs:
  https://your-vercel-domain.vercel.app/auth/callback
  http://localhost:3000/auth/callback   # local development
```

Never add a wildcard host such as `https://*.vercel.app/auth/callback` for preview deploys: anyone with a Vercel account can deploy a site at an address it matches, and Supabase sends a sign-in link's session to any address on this list that the link names.

## 4. Database

The database schema comes only from the migrations in `supabase/migrations`, applied in order. The hosted Supabase project gets a new migration with `supabase db push` (`pnpm db:push`) against the linked project, which applies every migration the project does not have yet. `supabase migration list` shows which ones it has.

If you ever need to start from scratch, apply the migrations: `supabase db reset` (`pnpm db:reset`) for a local database, or `supabase link` and `supabase db push` for a new, empty hosted project. There is no single-file bundle of the schema, so never build a database by pasting SQL from one. See [`supabase/setup/README.md`](./supabase/setup/README.md).

## 5. Deploying: pushing to main

Merging a pull request into `main` is the deploy. Vercel builds every push to `main` and promotes it to production; there is no separate deploy command and no second trigger to run. Pull request branches are not built: `apps/web/vercel.json` has an `ignoreCommand` that skips preview builds.

```bash
git push origin main     # normally this is the merge of a reviewed pull request
```

The build runs:

```
pnpm install --frozen-lockfile           # at repo root
cd apps/web && next build                # in the project subdir
```

Nothing else ships by itself. A change is only fully out when the parts it touches have gone out too, in this order:

1. **Database first.** A pull request that adds a migration under `supabase/migrations` needs it applied before the code that uses it goes live (see "Applying a migration" below).
2. **The website**, by the merge to `main` above.
3. **The phone app**, if the change touches `apps/mobile` or the API the phone calls (see "The phone app" below).
4. **What's New**, if people can see the change (see "What's New" below).

### Applying a migration

Checklist for `supabase db push` against the hosted project:

1. The migration is merged, its number is the next one in `supabase/migrations`, and it was written to apply in filename order. Never cherry-pick or reorder.
2. `pnpm db:test` passed against a local stack (the pgTAP suite in `supabase/tests`).
3. `supabase migration list` shows exactly which migrations the linked project has and which are pending; read it before you push.
4. Take a backup first when the migration changes or deletes data (`docs/runbooks/disaster-recovery.md`).
5. Run `pnpm db:push` (`supabase db push`) from the repository root, then run `supabase migration list` again and confirm nothing is pending.
6. When the migration changes a table or function signature, regenerate the types with `pnpm db:types` and commit them.

### The phone app

Two kinds of release, chosen by whether native code changed (`docs/runbooks/mobile-ota.md` has the rule):

- **JavaScript only: `pnpm release:ota`**, from `apps/mobile`, on an up-to-date, clean `main`. It publishes an over-the-air update. `EXPO_PUBLIC_API_URL` must reach the bundle (the script loads it with the rest of `apps/mobile/.env.local`); an update bundled without it points phones at localhost. The command also needs `EXPO_PUBLIC_LIQUID_GLASS` set to the rollout phones have now. Every step and check is in `docs/runbooks/mobile-ota.md`.
- **A new native build: `pnpm release:ios`**, from `apps/mobile`. It builds on EAS and submits to TestFlight. See `docs/runbooks/mobile-release.md`.

### What's New

A change people can see needs a release note in `apps/web/src/lib/releases/registry.ts`, published by a reviewed pull request, after the phones have the update when the change reaches the phone. The steps and the wording rules are in `docs/releases/PUBLISHING.md`.

## 6. Post-deploy smoke test

1. Sign in as the owner.
2. Go to **Settings → Organization** and confirm "Charter / Warehouse" labels render.
3. **Admin → Charters** and **Admin → Warehouses** should both load with no errors.
4. Create a warehouse, link 2 charters to it.
5. Create an item — verify the warehouse + charter pickers work and "Generic" is an option.
6. **Team** → invite a manager and a warehouse-staff user. Confirm the warehouse-staff invite requires a warehouse.
7. As that staff user, confirm they cannot see items at other warehouses.

## 7. Notes for live testing with your manager

- Public sign-up is **disabled**. Your manager must accept an invite from `/dashboard/team`.
- The role pill at the bottom-left of the sidebar shows the user's UI label (Super Admin / Manager / Warehouse User / Read-Only Auditor).
- Managers see the warehouse filter dropdown in the topbar; warehouse-scoped users do not (it's a UX dead-end for them since their queries are forced).
- Stock transfer is on the item detail page; it appears once the org has 2+ locations.
- Audit log is at `/dashboard/admin/audit` (admin-only).
