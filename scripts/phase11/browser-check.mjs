// Phase 11 browser check in Edge against the PRODUCTION build and an EMPTY, isolated local Supabase project:
//  - PWA installability as Chromium itself judges it (CDP Page.getInstallabilityErrors), the manifest, the
//    icons and the security headers;
//  - the connection banner when the browser goes offline and comes back;
//  - the go-live page in Arabic at 375 px and English on a desktop: refusal of a blank balance, save,
//    the audit entry, the cashier's home-page banner and the first-day daily close without opening fields;
//  - the error page's support code is not exercised here (it needs a failing server render).
// This is NOT an installation on a branch device: it proves the build is installable, not that a given
// phone or tablet installed and used it (see docs/phase11/LIVE_TRIAL_CHECKLIST.md, section B).
//
//   npm run build && SUPABASE_DB_CONTAINER=supabase_db_<isolated> node scripts/phase11/browser-check.mjs
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { createReporter, loadEnv, run, serviceClient, startServer, waitUp } from "../phase3/lib.mjs";

const { state, check } = createReporter();
const env = loadEnv();
const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL);
const container = process.env.SUPABASE_DB_CONTAINER;
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !container?.startsWith("supabase_db_") || container === "supabase_db_balaban-dev") {
  throw new Error("Point the check at an isolated local Supabase project using SUPABASE_DB_CONTAINER and the local API settings.");
}
const port = process.env.E2E_PORT ?? 3231;
const base = `http://127.0.0.1:${port}`;
const shots = process.env.SHOT_DIR ?? path.join(os.tmpdir(), "balaban-phase11-shots");
mkdirSync(shots, { recursive: true });
const service = serviceClient(env);

function psql(sql) {
  const result = run("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-AtX", "-v", "ON_ERROR_STOP=1"], { input: sql });
  if (result.status !== 0) throw new Error(`psql failed: ${result.stderr}`);
  return result.stdout.trim();
}
if (psql("select count(*) from public.operating_days") !== "0" || psql("select count(*) from public.operating_go_live") !== "0") {
  throw new Error("Start from an empty operating ledger without go-live settings (npx supabase db reset).");
}

async function staff(role) {
  const email = `p11-${role}-${randomBytes(4).toString("hex")}@example.test`;
  const password = `${randomBytes(12).toString("base64url")}-Aa1`;
  const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw new Error(`Could not create local ${role}`);
  const { id } = created.data.user;
  psql(`begin;
    insert into public.employees(id, organization_id, full_name) select '${id}', organization_id, 'P11 ${role}' from public.branches where code = 'maarif';
    insert into public.staff_accounts(user_id, employee_id, organization_id, email) select id, id, organization_id, '${email}' from public.employees where id = '${id}';
    insert into public.branch_memberships(staff_id, branch_id) select '${id}', id from public.branches where code = 'maarif';
    insert into public.staff_group_assignments(staff_id, branch_id, group_key)
      select '${id}', case when '${role}' = 'system_admin' then null else id end, '${role}' from public.branches where code = 'maarif';
    commit;`);
  return { id, email, password };
}

async function signIn(browser, locale, person, viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${base}/${locale}/sign-in`);
  await page.locator('input[name="email"]').fill(person.email);
  await page.locator('input[name="password"]').fill(person.password);
  await Promise.all([page.waitForURL((u) => u.pathname === `/${locale}`), page.locator('form[data-form="sign-in"] button[type="submit"]').click()]);
  return { context, page, errors };
}

const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

const server = startServer(port, { SITE_URL: base, BALABAN_DEMO_FIXTURES: "0" });
let browser;
try {
  await waitUp(base, server);
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge", headless: true });

  console.log("1. Installability, manifest, icons, headers");
  {
    const manifest = await fetch(`${base}/manifest.webmanifest`);
    const body = await manifest.json();
    check("manifest is served as a web manifest", manifest.status === 200 && /manifest\+json/.test(manifest.headers.get("content-type") ?? ""), manifest.headers.get("content-type") ?? "");
    check("manifest: name, standalone, start URL and scope", body.name && body.short_name && body.display === "standalone" && body.start_url === "/" && body.scope === "/");
    for (const icon of body.icons) {
      const r = await fetch(new URL(icon.src, base));
      check(`icon ${icon.src} (${icon.purpose}) is a PNG`, r.status === 200 && r.headers.get("content-type") === "image/png");
    }
    const page = await fetch(`${base}/en/sign-in`);
    check("security headers on pages", page.headers.get("x-frame-options") === "DENY" && page.headers.get("x-content-type-options") === "nosniff"
      && page.headers.get("referrer-policy") === "strict-origin-when-cross-origin");
    const html = await page.text();
    check("pages link the manifest, the icons and the theme colour", /rel="manifest"/.test(html) && /apple-touch-icon/.test(html) && /name="theme-color"/.test(html));

    // Chromium does not judge installability in incognito-like contexts: use a throwaway persistent profile.
    const profile = mkdtempSync(path.join(os.tmpdir(), "balaban-p11-profile-"));
    const context = await chromium.launchPersistentContext(profile, { channel: process.env.BROWSER_CHANNEL ?? "msedge", headless: true });
    const tab = context.pages()[0] ?? await context.newPage();
    await tab.goto(`${base}/en/sign-in`);
    const cdp = await context.newCDPSession(tab);
    const app = await cdp.send("Page.getAppManifest");
    check("Chromium parsed the manifest without errors", app.url.endsWith("/manifest.webmanifest") && (app.errors ?? []).length === 0, JSON.stringify(app.errors ?? []));
    let installErrors = null;
    for (let i = 0; i < 10; i += 1) {
      const result = await cdp.send("Page.getInstallabilityErrors");
      installErrors = result.installabilityErrors ?? [];
      if (installErrors.length === 0) break;
      await tab.waitForTimeout(500);
    }
    check("Chromium reports no installability errors", installErrors.length === 0, JSON.stringify(installErrors));
    await context.close();
  }

  console.log("2. Connection banner");
  {
    const context = await browser.newContext({ viewport: { width: 375, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${base}/ar/sign-in`);
    check("no banner while online", await page.locator("[data-connection]").count() === 0);
    await context.setOffline(true);
    await page.locator('[data-connection="offline"]').waitFor({ timeout: 5000 });
    check("offline: red Arabic banner says nothing is saved", /مفيش اتصال/.test(await page.locator('[data-connection="offline"]').textContent() ?? ""));
    await page.screenshot({ path: path.join(shots, "offline-ar-375.png") });
    await context.setOffline(false);
    await page.locator('[data-connection="restored"]').waitFor({ timeout: 5000 });
    check("back online: banner says reload before continuing", /حدّث الصفحة/.test(await page.locator('[data-connection="restored"]').textContent() ?? ""));
    await context.close();
  }

  console.log("3. Go-live page and banners (Arabic 375 px, English desktop)");
  const admin = await staff("system_admin");
  const cashier = await staff("cashier");
  const today = psql("select public.business_date_of(clock_timestamp(), 'Africa/Casablanca', '02:00')");
  {
    const before = await signIn(browser, "en", cashier, { width: 1280, height: 900 });
    check("cashier home: first live day not set", await before.page.locator('[data-go-live="unset"]').count() === 1);
    await before.page.goto(`${base}/en/daily-close?date=${today}`);
    check("daily close: no draft form before go-live", await before.page.locator('form[data-command="save"]').count() === 0);
    const denied = await before.page.goto(`${base}/en/admin/go-live`);
    check("cashier cannot open the go-live page", denied?.status() === 403);
    await before.context.close();

    const a = await signIn(browser, "ar", admin, { width: 375, height: 800 });
    check("admin menu lists the go-live page", await a.page.locator(`a[href="/ar/admin/go-live"]`).count() >= 1);
    await a.page.goto(`${base}/ar/admin/go-live`);
    check("go-live page is right-to-left and fits 375 px", await a.page.locator("html").getAttribute("dir") === "rtl" && await fits(a.page));
    const form = a.page.locator('form[data-form="go-live"]');
    await form.locator('[name="first_live_date"]').fill(today);
    await form.locator('[name="opening_drawer_1"]').fill("");
    await form.locator('[name="opening_drawer_2"]').fill("500");
    await form.locator('[name="opening_custody"]').fill("٠");
    await form.locator('[name="evidence"]').fill("عدّ تجريبي اصطناعي");
    // The browser itself refuses an empty required field; remove that to prove the server refuses it too.
    await form.locator('[name="opening_drawer_1"]').evaluate((el) => el.removeAttribute("required"));
    await Promise.all([a.page.waitForURL(/error=invalid_input/), form.locator('button[type="submit"]').click()]);
    check("a blank drawer 1 opening is refused by the server", await a.page.locator('[data-result="error"]').count() === 1);
    const form2 = a.page.locator('form[data-form="go-live"]');
    await form2.locator('[name="first_live_date"]').fill(today);
    await form2.locator('[name="opening_drawer_1"]').fill("١٢٣٤٫٥");
    await form2.locator('[name="opening_drawer_2"]').fill("0");
    await form2.locator('[name="opening_custody"]').fill("0");
    await form2.locator('[name="evidence"]').fill("عدّ تجريبي اصطناعي");
    await Promise.all([a.page.waitForURL(/notice=go_live_saved/), form2.locator('button[type="submit"]').click()]);
    check("saved with Arabic digits as drawer 1 1,234.50 + drawer 2 0 = 1,234.50 MAD",
      psql("select opening_drawer_1 || '/' || opening_drawer_2 || '/' || opening_cash || '/' || opening_custody || '/' || first_live_date from public.operating_go_live") === `123450/0/123450/0/${today}`);
    check("the save is audited", psql("select count(*) from public.audit_log where action = 'go_live.saved'") === "1");
    await a.page.screenshot({ path: path.join(shots, "go-live-ar-375.png"), fullPage: true });
    check("no console errors (Arabic admin)", a.errors.length === 0, a.errors.join(" | "));
    await a.context.close();

    const c = await signIn(browser, "en", cashier, { width: 1280, height: 900 });
    check("cashier home: first live day is today", await c.page.locator('[data-go-live="today"]').count() === 1);
    await c.page.goto(`${base}/en/daily-close?date=${today}`);
    check("daily close shows the reviewed balances", /1,234\.50/.test(await c.page.locator("[data-go-live-balances]").textContent() ?? ""));
    check("first-day form has no opening fields", await c.page.locator('form[data-command="save"] [name="openingCash"]').count() === 0
      && await c.page.locator('form[data-command="save"]').count() >= 1);
    await c.page.screenshot({ path: path.join(shots, "daily-close-first-day-en.png"), fullPage: true });
    check("no console errors (English cashier)", c.errors.length === 0, c.errors.join(" | "));
    await c.context.close();
  }
} catch (error) {
  check("unexpected failure", false, String(error?.stack ?? error));
} finally {
  await browser?.close();
  server.child.kill();
}
console.log(`\n${state.checks} checks, ${state.failures} failed. Screenshots: ${shots}`);
process.exit(state.failures ? 1 : 0);
