# Free web pilot (Render + isolated Supabase, synthetic data)

The pilot lets Abdo try the Maarif day workflow on the web before the real cutover. It runs on a **Render Free** Node web service and a **separate Supabase project** that holds synthetic data only. It never uses the shared hosted project, real workbooks or real operating figures. Attendance and desktop packaging are not part of it.

## What is deployed

`npm run pilot:deploy-tree -- --source <commit>` builds a parentless commit on the local branch `pilot/render` from an allow-list: `src/`, `public/`, the package and build configuration, `render.yaml`, the report field map (metadata only), the synthetic fixtures and this page. It scans every kept file and refuses workbooks, data and environment files, JWTs, Supabase and Render keys, private keys, database URLs with passwords and the shared project ref. Because the commit has no parent, cloning that branch fetches nothing else. Check without writing: `npm run pilot:deploy-tree -- --check-only`.

Push only that branch to the repository Render reads. The development repository's other branches track source material and must not be the deployed branch.

## Supabase pilot project

1. Create a new project on the Free plan (the organization must have a free project slot). Region close to Morocco, e.g. Frankfurt.
2. Link a scratch copy of `supabase/` to it and run `supabase db push` (migrations only; no `seed.sql`, no catalog seed).
3. Auth settings: Site URL `https://<service>.onrender.com`; redirect URL `https://<service>.onrender.com/**`; sign-ups disabled; email confirmations as in `supabase/config.toml`. Either set them in the dashboard or run `supabase config push` from the scratch copy after changing `site_url` and `additional_redirect_urls` there (never commit that copy).
4. Create Abdo's pilot login with `node scripts/phase3/bootstrap-admin.mjs --email <pilot email> --name "Abdo (pilot)" --create-organization "Synthetic Pilot Organization" --confirm-remote`. The temporary password is typed at the hidden prompt and must be changed at the first sign-in.
5. `node scripts/pilot/finish-pilot-login.mjs --email <pilot email> --linked` adds the Maarif manager and cashier groups and the Excel designation, so one login can run a whole synthetic day.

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
