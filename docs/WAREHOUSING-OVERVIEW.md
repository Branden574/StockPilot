# StockPilot — Warehousing Overview

A briefing for warehouse operations leaders evaluating the system as an operating platform for distribution work.

**Last updated:** 2026-12-08 (checked against the main branch at commit efdfc751c)

**How to read the Source column.** Every capability claim in this document ends with a `file:line` that points at the code (or the database migration) on the main branch where the capability lives. A claim without a source was removed in this refresh. Anything under "Roadmap" is not built.

---

## Executive summary

StockPilot is a warehouse and inventory operating system for organizations that run on spreadsheets, paper pick lists and disconnected purchasing tools. It covers the whole floor loop:

> **receive → put away → reserve → pick → pack → stage → ship → sign → count → report**

It does this with three things most homegrown systems lack: live visibility across multiple warehouses, an append-only record of every quantity change, and a role-based permission model that is enforced in the database and not only in the screens.

It runs in the cloud. Staff use it in a browser or on the iPhone and iPad app,, with no special hardware beyond the phone camera.

---

## What it solves, in operations terms

| Pain point | How StockPilot handles it | Source |
| --- | --- | --- |
| **"Where is the canopy?"** | A Rentals ledger tracks every checkout: who has it, when it is due back. Overdue rentals are flagged on the list. | `apps/web/src/app/(dashboard)/dashboard/rentals/page.tsx:20` |
| **"Did we actually ship that order?"** | A delivery driver is assigned to an order, the order moves to in transit, and the receiver signs on a phone or tablet at handoff. | `apps/web/src/server/services/order-requests.ts:5008`, `:5100`; `apps/web/src/app/api/orders/sign/route.ts:60` |
| **"Who took that and didn't write it down?"** | Every quantity change is a row in the stock movement ledger with user, time and reference. Members have no policy that edits or deletes ledger rows. | `supabase/migrations/0003_rls.sql:195-199` |
| **"Did somebody pull from the wrong warehouse?"** | Staff are limited to the warehouses they are assigned to, in the database as well as in the screens. | `supabase/migrations/0007_internal_company.sql:202` |
| **"What do we need to reorder?"** | A Reorder forecast report lists items below their reorder point. Purchase orders can be created from it, or on a schedule. | `apps/web/src/app/(dashboard)/dashboard/reports/page.tsx:60`; `apps/web/src/server/services/recurring-pos.ts:5` |
| **"What is slow-moving?"** | A Dead stock report and a Velocity classes (ABC) report. | `apps/web/src/app/(dashboard)/dashboard/reports/page.tsx:78-84` |
| **"What got picked but did not ship?"** | Orders place soft holds on stock (reservations) that are released when the order ships or is cancelled. | `supabase/migrations/0044_order_requests.sql:7` |
| **"Did the count match?"** | Cycle counts compute variance against the quantity recorded at the moment each line was counted, and posting applies the differences atomically. | `supabase/migrations/0339_cycle_count_rebase_expected_at_count_time.sql:1`; `supabase/migrations/0023_cycle_counts.sql:101` |
| **"Whose request is this?"** | A public request link lets people without an account ask for items. A manager approves; the warehouse picks. | `apps/web/src/app/r/[token]/page.tsx` |

---

## A day in the life — on the floor

### Receiving and putting away

Purchase orders are received against their lines. A put-away step then places received stock into a rack or crate; stock that has been received but not yet placed shows on a Staging worklist.

Source: `apps/web/src/server/services/receiving.ts:250` (posting a receipt); `apps/web/src/app/(dashboard)/dashboard/inventory/staging/page.tsx:47` (put-away worklist).

### Approving, picking and packing

An order moves through a fixed set of states: pending approval, approved, pick slip generated, picking, picking complete, packing slip generated, staged for pickup or delivery, in transit, completed. It can also be denied, cancelled, or backordered when units are still owed. The state machine rejects any other jump, so an order cannot ship before it is picked.

- Approving, generating the pick slip, and staging are separate service steps: `apps/web/src/server/services/order-requests.ts:3290`, `:3912`, `:4888`.
- The allowed moves: `packages/core/src/order-state-machine.ts:39`.
- Pick slips and two packing slips (a warehouse copy and a customer copy) are generated as PDFs: `apps/web/src/lib/pdf/pick-slip.tsx:1`, `apps/web/src/lib/pdf/packing-slip-warehouse.tsx:32`, `apps/web/src/lib/pdf/packing-slip-customer.tsx`.
- Partial fulfillment: an order with units still owed goes to backordered and can be picked again later: `packages/core/src/order-state-machine.ts:27`, `:46`.

### Shipping and signature

For deliveries, a manager assigns a driver (`order-requests.ts:5008`), the order moves to in transit (`order-requests.ts:5100`), and the receiver signs on the phone. The requester is emailed when the order completes.

Source: `apps/web/src/app/api/orders/sign/route.ts:60`; `apps/web/src/lib/email/order-requests.ts:634`.

### Returns

Returns and exchanges are handled as their own records tied to the original order, with a Returns area in the dashboard.

Source: `apps/web/src/server/services/returns.ts:30`; `apps/web/src/app/(dashboard)/dashboard/returns`.

---

## What is in the box

### Multi-warehouse, with scope enforcement

A single workspace can hold any number of warehouses. Staff are scoped to assigned warehouses, and that scope is applied by database policy, so a request for another warehouse's rows returns nothing rather than relying on a hidden button.

Source: `supabase/migrations/0007_internal_company.sql:202` (`my_warehouse_ids`); `supabase/migrations/0229_inventory_select_rls_hashed_sets.sql:89`.

### Items, locations and sizes

- Items carry quantity on hand, reorder point, unit cost and photos.
- Locations include racks and crates, and stock is held per location (a holdings model), with an Unplaced and a Staging place for stock that has no rack yet: `apps/web/src/server/services/inventory.ts:3275` (placement breakdown).
- Apparel can be created in one step across sizes XS through XXXXXL: `packages/core/src/inventory/apparel-sizes.ts:30-39`.
- Item labels can be printed from the Labels page: `apps/web/src/app/(dashboard)/dashboard/inventory/labels/page.tsx:4`.

### Bundles (kits)

Several items can be grouped into a bundle. Distributing bundles draws each component from stock inside a single concurrency-safe database function; a component that is short is reported.

Source: `supabase/migrations/0040_bundles.sql:11`, `:345`.

### Orders: request, approve, pick, ship, sign

The public request link accepts requests without an account; the workspace can rotate the link's token, and that rotation is recorded in the audit log. Every status change is recorded on the order.

Source: `apps/web/src/app/r/[token]/page.tsx`; `apps/web/src/server/services/audit.ts:434` (token rotation event).

### Rentals

A separate catalog and ledger for items that go out and come back. A rental reserves the items instead of reducing on-hand stock, so availability is the quantity not already reserved. The borrower can be a team member or a name entered by hand. Overdue rentals are listed, and a daily job handles overdue reminders.

Source: `apps/web/src/server/services/rentals.ts:340` (reservation model), `:33` (borrower), `:392` (mark returned); `apps/web/vercel.json:9` (daily overdue job).

### Procedures (standard operating procedures)

A procedure library lives inside the app, with categories, written steps and uploaded video (MP4, MOV or WebM) and threaded discussion.

Source: `apps/web/src/server/services/procedures.ts:30`; `apps/web/src/components/procedures/video-uploader.tsx:26`.

### Cycle counts and AI shelf scan

A cycle count has a scope (a warehouse, categories or a selection), is counted on the phone, and is posted to produce adjustment movements. The AI shelf scan reads a photo of a shelf and proposes line matches with a confidence value; matches at or above 0.85 are pre-filled and lower ones need an explicit tap to confirm.

Source: `apps/web/src/server/services/cycle-counts.ts:19`; `apps/web/src/lib/ai/shelf-scan.ts:19` (threshold); `apps/web/src/app/api/cycle-counts/[id]/ai-scan/route.ts`.

### Stock movements: the ledger

Every quantity change writes a movement row (receipt, pick, transfer, adjustment, initial load, and so on) with the item, the change, the previous and new quantity, the user and the reference. Members can read and insert ledger rows through policy and cannot edit or delete them; a correction is a new offsetting row.

Source: `supabase/migrations/0003_rls.sql:195-199`; `packages/core/src/inventory/movement-history.test.ts:198` (movement titles).

### Purchase orders and import

- Draft purchase orders can be created from the reorder list (`apps/web/src/server/services/purchase-orders.ts:2275`), on a recurring schedule, or by an automatic reorder job: `apps/web/src/server/services/recurring-pos.ts:5`; `apps/web/vercel.json:37`, `:41`.
- PO import reads a vendor's emailed PDF or file with an AI step and creates a draft purchase order with its lines for review: `apps/web/src/server/services/po-imports.ts:64`.

### Reports

The Reports page lists these reports: Inventory valuation, Stock movement summary, Reorder forecast, Shrinkage and adjustments, Supplier scorecard, Velocity classes (ABC), Dead stock, Bundle activity, Bundle shortages, Item cost history, plus Book order totals, Aging and expiry, and Recall / lot trace where those modules are on. Reports can be downloaded as CSV and PDF.

Source: `apps/web/src/app/(dashboard)/dashboard/reports/page.tsx:46-141`; `apps/web/src/app/api/reports/[slug]/csv/route.ts`; `apps/web/src/app/api/reports/[slug]/pdf/route.tsx`.

### Mobile

An iPhone and iPad app (the app is configured for tablets) built with Expo and React Native. It has a scan tab. An Android build is configured in the project but has not been released.

Source: `apps/mobile/app.config.ts:129` (tablet support), `:163` (Android section); `apps/mobile/app/(drawer)/(tabs)/scan.tsx:53`.

### Live updates across devices

The inventory screens subscribe to a per-workspace Realtime channel, so a change made on one device appears on others without a manual refresh.

Source: `apps/web/src/components/realtime/inventory-realtime.tsx:339`.

### Email and notifications

Order emails go out for the main status changes (confirmation request, submitted, approved, denied, in transit, completed, cancelled). A weekly digest email and scheduled reminder jobs also exist.

Source: `apps/web/src/lib/email/order-requests.ts:598-640`; `apps/web/src/app/api/cron/weekly-digest/route.ts:8`; `apps/web/vercel.json:17`, `:69`.

### Workspace settings

- **Timezone**: `apps/web/src/components/settings/org-timezone-editor.tsx`
- **Terminology** (rename the words the app uses): `apps/web/src/components/settings/terminology-editor.tsx`
- **Purchase order terms** printed on purchase orders: `apps/web/src/components/settings/po-terms-editor.tsx`
- **MFA policy**: optional, required for admins, or required for everyone: `supabase/migrations/0009_mfa_policy.sql:4-8`
- **Restore points** that an admin can create and a scheduled job also creates: `apps/web/src/app/(dashboard)/dashboard/settings/restore-points/page.tsx:7`; `apps/web/vercel.json:45`

### Roles and permissions

Five roles: owner, admin, manager, staff and viewer (`packages/core/src/constants/roles.ts:1`). Permissions are checked in the screens, in the server code, and by database policy. A viewer can be limited to chosen categories (`supabase/migrations/0128_viewer_category_access.sql:1`).

### Customers and integrations

- A customer portal lets business customers order against their own catalog: `apps/web/src/server/services/customers.ts:10`.
- A public API with API keys and webhooks covers items, orders, purchase orders and webhook endpoints: `apps/web/src/app/api/public/v1/items/route.ts`, `apps/web/src/app/api/public/v1/orders/route.ts`, `apps/web/src/app/api/public/v1/hooks/[id]/route.ts:40`.
- QuickBooks and Sage Intacct connections are managed on the Integrations settings page: `apps/web/src/app/(dashboard)/dashboard/settings/integrations/page.tsx:46`, `:99`.

---

## What makes it different from the alternatives

### Versus spreadsheets and email

A spreadsheet can hold an inventory list. It cannot limit who edits what, keep a history of each change, or show several people one live view. The ledger, roles and live updates above are what replace that.

### Versus large warehouse management systems

Large systems are built for companies with full-time analysts and long implementations. StockPilot covers the operational core (receive, put away, pick, ship, count, report) and is opinionated about how those steps work.

### Versus point-of-sale inventory add-ons

Point-of-sale inventory is built around the register. StockPilot adds multi-warehouse scope, reservations, counts and public request links. It can sit next to a point-of-sale or accounting system, and the Integrations page above lists the accounting connections that exist today.

### Versus paper

A paper pick slip cannot show live stock or be corrected after it is printed. Here the pick slip is generated from the approved order and confirmations are recorded as the work happens.

---

## Security and accountability

- Every quantity change is a ledger row: `supabase/migrations/0003_rls.sql:195-199`.
- Privileged actions (role changes, category access changes, token rotation and similar) write audit events: `apps/web/src/server/services/audit.ts:433-434`; the audit tables are created in `supabase/migrations/0002_inventory.sql:292` and `:307`.
- The workspace MFA policy is enforced for members: `supabase/migrations/0009_mfa_policy.sql:4-8`.
- Row-level security keeps each organization's rows separate, and viewers can be limited by category: `supabase/migrations/0128_viewer_category_access.sql:1`.
- The public request link uses a token that an admin can rotate: `apps/web/src/server/services/audit.ts:434`.

---

## Hardware and IT requirements

| What | Required? | Notes | Source |
| --- | --- | --- | --- |
| Computer with a modern browser | Yes | No installed software. | (web application) |
| iPhone or iPad for floor staff | Recommended | The scan tab uses the camera. | `apps/mobile/app.config.ts:129`; `apps/mobile/app/(drawer)/(tabs)/scan.tsx:53` |
| Label printer | Optional | Labels print from the Labels page. | `apps/web/src/app/(dashboard)/dashboard/inventory/labels/page.tsx:4` |

There is no on-premise server to install.

---

## Roadmap

Nothing in this section is built. Each item was searched for in the code on main and not found, and the list is for the owner to review before the document is shared.

- Bulk return for rentals
- A calendar or availability view for rentals
- A printable rental slip
- A photo taken at rental return
- Transfers between warehouses with an in-transit state
- Scheduled, recurring cycle counts
- Re-slotting suggestions based on item velocity
- A one-click export of everything audit-relevant for a date range

---

## What this system is not

- **Not a general ledger.** It connects to accounting tools; it does not replace them.
- **Not a shipping carrier integration.** It records that an order shipped and captures a signature; it does not print carrier labels or rate-shop.
- **Not a manufacturing system.** Bundles are a light kit-assembly tool, not production scheduling.
- **Not a point of sale.** There is no cash drawer or tax calculation.
- **Not infinitely configurable.** It makes opinionated choices about the floor workflow.

---

**For more depth:**

- Engineering-level walkthrough: `docs/SYSTEM-GUIDE.md`
- Active implementation roadmap: `BLUEPRINT.md`
