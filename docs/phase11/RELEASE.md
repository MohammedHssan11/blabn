# Phase 11 operations handoff

The Workday page brings together cashier figures, sold items, expenses, the cash count, approval, the bank deposit, stock counts, and the daily sheets. The cashier and correction forms use one sales total. The existing revision history preserves earlier entries.

Use this checkout for branch operations. Employee attendance has its own application, database, and release process.

## Inventory review previews

Download the two preview files or open them from a local checkout.

- [Inventory page preview](previews/inventory-preview.html). Open it in a browser and scroll the inventory list on a laptop. Check the sticky headers and switch between Arabic and English. On a phone-sized screen, check that each value has a label. The preview uses synthetic rows and runs offline.
- [Inventory workbook preview](previews/inventory-preview.xlsx). Open it in Excel on the daily stock tab. Check the frozen date, item, and unit columns, then filter to one business date. The workbook uses the local demo export. Confirm the A4 layout on the branch printer before adopting it.

Both previews are for Abdo’s review before changes to the operations app and report exporter are applied.

## Local setup

1. Install Node.js 22 or newer and start Docker. Run `npm ci` and `npx supabase start` from the repository root.
2. Copy `.env.example` to `.env.local`. Use the local project URL, publishable key and server key shown by `npx supabase status`. Set `SITE_URL=http://127.0.0.1:3000` and leave `BALABAN_DEMO_FIXTURES` unset to open the Phase 11 workday.
3. Create the local System Admin using the [account bootstrap procedure](../phase3/ACCOUNTS_AND_PERMISSIONS.md#bootstrapping-abdo-as-the-first-system-admin). Start the app with `npm run dev`, then sign in at `/ar/sign-in` or `/en/sign-in`.
4. Use the Go-live settings page to configure a first business day and synthetic opening balances for local testing. [Daily close workflow](../phase4/OPERATING_CLOSE.md)

## Database and checks

The operations release adds these Supabase migrations in order.

- `20261128120000_phase11_go_live.sql` adds the first business date and reviewed opening balances.
- `20261128130000_phase11_workspace.sql` adds audited reference figures and saves an entire Product Mix section together.
- `20261204090000_cash_drawer_floats.sql` records the go-live opening and each close's cash left in drawer 1 and drawer 2, opens the next day at their total, and keeps the pending bank deposit apart ([cash rule](../phase4/OPERATING_CLOSE.md#cash-left-in-the-drawers)).

Run `npm run check` for types, unit tests and the production build. On a disposable local Supabase stack, run `npm run db:check:phase11` `node scripts/phase3/db-check.mjs phase11_workspace_checks.sql` and `npm run db:check:cash`. `npm run golive:check` and `npm run cash:migration:check` confirm the generated close command. The browser workflow scripts in `scripts/phase4/` and `scripts/phase11/` use an isolated test database.

## Free web pilot

The synthetic Render pilot and its isolated Supabase project are described in [RENDER_PILOT.md](../pilot/RENDER_PILOT.md).

## Live branch acceptance

Abdo’s walkthrough, the first day and reviewed opening balances, and validation of the hosted web app on the branch’s devices are pending. The carry-forward decisions for cash and counted stock and the recipe approvals are recorded in the [handover](../HANDOFF.md).
