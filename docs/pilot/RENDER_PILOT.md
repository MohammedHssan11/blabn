# Free web pilot (Render + the Branch Operations Supabase project, synthetic data)

The pilot lets Abdo try the Maarif day workflow on the web before the real cutover. It was planned for a **Render Free** Node web service; because Render asked for card verification, the pilot actually runs on **Vercel Hobby** (free, no card) from the same clean `pilot/render` commit, with the same environment variables set in the Vercel project, and every "Render service" step below applies to that Vercel project. It uses the hosted Branch Operations Supabase project, which holds synthetic data only during the pilot. It never uses real workbooks or real operating figures. Attendance and desktop packaging are not part of it; Attendance keeps its own project.

## What is deployed

`npm run pilot:deploy-tree -- --source <commit>` builds a parentless commit on the local branch `pilot/render` from an allow-list: `src/`, `public/`, the package and build configuration, `render.yaml`, the report field map (metadata only), the synthetic fixtures and this page. It scans every kept file and refuses workbooks, data and environment files, JWTs, Supabase and Render keys, private keys, database URLs with passwords and the shared project ref. Because the commit has no parent, cloning that branch fetches nothing else. Check without writing: `npm run pilot:deploy-tree -- --check-only`.

Push only that branch to the repository Render reads. The development repository's other branches track source material and must not be the deployed branch.

## Supabase pilot project

The pilot uses the hosted Branch Operations project only because a read-only audit (4 December 2026, recorded in `docs/HANDOFF.md`) found it dedicated to this application and empty: its migration history and schemas are this application's only; it had no Auth users, organizations, branches, days, stock, orders, exports, storage objects, vault secrets or edge functions; and since the statistics reset on 30 November it had served no `anon` or `authenticated` request. Everything in it after the pilot starts is therefore pilot data. Without such an audit, create a separate Free project instead.

1. Link a scratch copy of `supabase/` to the project and run `supabase db push --dry-run`, then `supabase db push` (migrations only; never `--include-seed`, no catalog seed).
2. Auth settings: Site URL `https://<service>.onrender.com`; redirect URL `https://<service>.onrender.com/**`; sign-ups disabled; email confirmations as in `supabase/config.toml`. Either set them in the dashboard or run `supabase config push` from the scratch copy after changing `site_url` and `additional_redirect_urls` there (never commit that copy).
3. Create the pilot login with `node scripts/phase3/bootstrap-admin.mjs --email <pilot email> --name "Abdo (pilot)" --create-organization "Synthetic Pilot Organization" --confirm-remote`. The temporary password is typed at the hidden prompt and must be changed at the first sign-in.
4. `node scripts/pilot/finish-pilot-login.mjs --email <pilot email> --linked` adds the Maarif manager and cashier groups and the Excel designation, so one login can run a whole synthetic day.

## Removing the pilot data before the real cutover

The pilot data must be gone before Abdo's real first live day is entered in this project. Because the project held nothing before the pilot, removal returns it to that audited baseline:

1. Suspend or delete the Render pilot service, so nothing writes during the removal.
2. Delete every object in the `report-exports` bucket (Storage dashboard or the Storage API with the service role key; the files are synthetic workbooks).
3. Delete every Auth user (all are pilot logins), from the Auth dashboard or the Admin API.
4. `supabase db reset --linked --no-seed` from the linked scratch copy. It drops the application schemas, including the append-only audit history that refuses row deletes, and reapplies the committed migrations. Never add a seed.
5. Verify: the only non-empty application tables are the reference rows that the migrations insert (`catalog_units`, `comparison_sources`, `permissions`, `permission_groups`, `group_permissions`, the storage bucket row and the migration histories); `auth.users`, `public.organizations`, `public.operating_days` and `storage.objects` hold 0 rows. Record the result in `docs/HANDOFF.md`.
6. Then provision production as in `docs/phase3/ACCOUNTS_AND_PERMISSIONS.md` (Abdo's real account, SMTP, `SITE_URL`) and enter the reviewed cutover figures.

## Render service

Apply `render.yaml` as a Blueprint (or create a Free web service with the same settings): branch `pilot/render`, build `npm ci && npm run build`, start `npm run start`, health check `/en/sign-in`, Node 22. Type the four `sync: false` values in the dashboard: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server-only) and `SITE_URL` (`https://<service>.onrender.com`, no trailing slash). Then trigger a manual deploy.

The Free instance sleeps after 15 minutes without traffic; the first request after that takes up to a minute.

## Verification

From any machine, with the pilot credentials only in the environment:

```
PILOT_URL=https://<service>.onrender.com PILOT_EMAIL=… PILOT_PASSWORD=… [PILOT_NEW_PASSWORD=…] npm run pilot:hosted-check
```

It uses a fresh browser session, checks headers and cookies, refuses a wrong password, signs in, saves synthetic go-live floats (500 + 500) if go-live is still open, saves a synthetic day, reopens it in a new session, closes it and downloads its daily statement as Excel. `PILOT_ALLOW_LOCAL=1` with `http://127.0.0.1:<port>` rehearses the same steps on a local production build.

## Data rule

Everything in the pilot is synthetic and labelled so in its notes. The real first live day, drawer floats, custody, opening stock and outstanding orders come only from the workbook Abdo supplies for the agreed first live date, at the real cutover, in a different (production) project.
