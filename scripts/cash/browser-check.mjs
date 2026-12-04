// Browser acceptance for Abdo's cash rule on the PRODUCTION build and an EMPTY, isolated local Supabase project.
// Synthetic people and figures only. It signs in a System Admin (designated for Excel), a cashier and a
// manager, then:
//   1. sign-in refusal, page permissions (cashier: no go-live page, no close, no deposit, no Excel);
//   2. the go-live opening per drawer (500 + 500), the cashier's Arabic day entry at 375 px;
//   3. Abdo's example: 8,520 expected, 8,500 counted, 500 left in each drawer, closed from two screens at
//      once (one close), the next morning opens at 1,000 once, the 7,500 deposit recorded from two screens at
//      once (one deposit), a further deposit refused, the 20 shortage kept;
//   4. a different float per drawer (600 + 350) and the day after opening at 950;
//   5. the daily statement Excel download showing the floats and nothing pending.
//
//   npm run build && SUPABASE_DB_CONTAINER=supabase_db_<isolated> node scripts/cash/browser-check.mjs
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { chromium } from "playwright-core";
import { createReporter, loadEnv, run, serviceClient, startServer, waitUp } from "../phase3/lib.mjs";

const { state, check } = createReporter();
const env = loadEnv();
const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL);
const container = process.env.SUPABASE_DB_CONTAINER;
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !container?.startsWith("supabase_db_") || container === "supabase_db_balaban-dev") {
  throw new Error("Point the check at an isolated local Supabase project using SUPABASE_DB_CONTAINER and the local API settings.");
}
const port = process.env.E2E_PORT ?? 3241;
const base = `http://127.0.0.1:${port}`;
const shots = process.env.SHOT_DIR ?? path.join(os.tmpdir(), "balaban-cash-shots");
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

async function staff(role, name, designate = false) {
  const email = `cash-${role}-${randomBytes(4).toString("hex")}@example.test`;
  const password = `${randomBytes(12).toString("base64url")}-Aa1`;
  const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw new Error(`Could not create local ${role}`);
  const { id } = created.data.user;
  psql(`begin;
    insert into public.employees(id, organization_id, full_name) select '${id}', organization_id, '${name}' from public.branches where code = 'maarif';
    insert into public.staff_accounts(user_id, employee_id, organization_id, email) select id, id, organization_id, '${email}' from public.employees where id = '${id}';
    insert into public.branch_memberships(staff_id, branch_id) select '${id}', id from public.branches where code = 'maarif';
    insert into public.staff_group_assignments(staff_id, branch_id, group_key)
      select '${id}', case when '${role}' = 'system_admin' then null else id end, '${role}' from public.branches where code = 'maarif';
    ${designate ? `insert into app_private.report_export_owners(organization_id, staff_id)
      select organization_id, '${id}' from public.branches where code = 'maarif'
      on conflict (organization_id) do update set staff_id = excluded.staff_id;` : ""}
    commit;`);
  return { id, email, password, name };
}

async function signIn(browser, locale, person, viewport) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`${base}/${locale}/sign-in`);
  await page.locator('form[data-form="sign-in"] input[name="email"]').fill(person.email);
  await page.locator('form[data-form="sign-in"] input[name="password"]').fill(person.password);
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/sign-in")), page.locator('form[data-form="sign-in"] button[type="submit"]').click()]);
  return { context, page, errors };
}

const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
async function openForm(page, command, change = "") {
  const form = page.locator(`form[data-command="${command}"]${change ? `[data-change="${change}"]` : ""}`).first();
  await form.evaluate((element) => { let node = element.parentElement; while (node) { if (node instanceof HTMLDetailsElement) node.open = true; node = node.parentElement; } });
  return form;
}
async function fill(form, fields) {
  for (const [name, value] of Object.entries(fields)) {
    const control = form.locator(`[name="${name}"]`);
    if ((await control.evaluate((el) => el.tagName)) === "SELECT") await control.selectOption(String(value)); else await control.fill(String(value));
  }
}
/** Submits a form and waits for the redirect that carries saved=1 or error=…; returns that query. */
async function submit(page, form, { noValidate = false } = {}) {
  if (noValidate) await form.evaluate((f) => { f.noValidate = true; });
  await Promise.all([
    page.waitForURL((u) => u.searchParams.has("saved") || u.searchParams.has("error"), { timeout: 20000 }),
    form.locator('button[type="submit"]').click(),
  ]);
  const u = new URL(page.url());
  return u.searchParams.get("error") ?? "saved";
}
const value = async (page, selector) => (await page.locator(selector).first().textContent() ?? "").replace(/\s+/g, " ").trim();
/** The Workday's opening block: drawer 1, drawer 2 and the branch total as shown (e.g. "600.00"). */
async function openingShown(page, date) {
  await page.goto(`${base}/en?date=${date}`);
  const amount = async (key) => ((await value(page, `[data-section="opening"] [data-value="${key}"]`)).match(/[\d,]+\.\d{2}/) ?? [""])[0];
  return [await amount("opening-drawer-1"), await amount("opening-drawer-2"), await amount("opening-total")].join(" / ");
}
const day = (date) => JSON.parse(psql(`select public.cash_check_day('${date}')`));

// A read-only helper for the assertions: the effective summary of a day, as the report computes it.
psql(`create or replace function public.cash_check_day(p date) returns jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object('summary', app_private.operating_summary(v.data, o.cash, o.custody, v.expected_at_count),
    'days', (select count(*) from public.operating_days x where x.branch_id = d.branch_id and x.business_date = p),
    'closes', (select count(*) from public.operating_day_revisions r where r.day_id = d.id and r.command = 'close'))
  from public.operating_days d join public.branches b on b.id = d.branch_id and b.code = 'maarif'
  cross join lateral (select * from public.operating_day_revisions r where r.day_id = d.id and r.effective order by r.id desc limit 1) v
  cross join lateral app_private.operating_openings(d.branch_id, p, 9223372036854775807) o
  where d.business_date = p $$;
  revoke all on function public.cash_check_day(date) from public, anon, authenticated;`);

const server = startServer(port, { SITE_URL: base, BALABAN_DEMO_FIXTURES: "0" });
let browser;
try {
  await waitUp(base, server);
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge", headless: true });
  const today = psql("select public.business_date_of(clock_timestamp(), 'Africa/Casablanca', '02:00')");
  const add = (n) => psql(`select date '${today}' + ${n}`);
  const d1 = add(-2), d2 = add(-1), d3 = today;
  const admin = await staff("system_admin", "CASH Abdo", true);
  const cashier = await staff("cashier", "CASH Cashier");
  const manager = await staff("manager", "CASH Manager");

  console.log("1. Sign-in and permissions");
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const home = await page.goto(`${base}/en`);
    check("a signed-out visitor is sent to sign-in", new URL(page.url()).pathname === "/en/sign-in", `${home?.status()} ${page.url()}`);
    await page.locator('form[data-form="sign-in"] input[name="email"]').fill(cashier.email);
    await page.locator('form[data-form="sign-in"] input[name="password"]').fill("wrong-password-Aa1");
    await page.locator('form[data-form="sign-in"] button[type="submit"]').click();
    await page.waitForLoadState("networkidle");
    check("a wrong password is refused", new URL(page.url()).pathname.endsWith("/sign-in"));
    await context.close();

    const c = await signIn(browser, "en", cashier, { width: 1280, height: 900 });
    check("the cashier signs in", new URL(c.page.url()).pathname === "/en");
    check("cashier: no go-live page", (await c.page.goto(`${base}/en/admin/go-live`))?.status() === 403);
    await c.page.goto(`${base}/en/reports/exports`);
    check("cashier: no Excel export forms", await c.page.locator('form[data-form^="export-"], form[data-form^="quick-"]').count() === 0);
    await c.context.close();
  }

  console.log("2. Go-live per drawer (English desktop)");
  {
    const a = await signIn(browser, "en", admin, { width: 1280, height: 900 });
    await a.page.goto(`${base}/en/admin/go-live`);
    const form = a.page.locator('form[data-form="go-live"]');
    await fill(form, { first_live_date: d1, opening_drawer_1: "500", opening_drawer_2: "500", opening_custody: "0", evidence: "CASH synthetic drawer count" });
    await Promise.all([a.page.waitForURL(/notice=go_live_saved/), form.locator('button[type="submit"]').click()]);
    check("go-live saved: drawer 1 500 + drawer 2 500 = 1,000.00",
      psql("select opening_drawer_1 || '/' || opening_drawer_2 || '/' || opening_cash from public.operating_go_live") === "50000/50000/100000");
    check("the go-live page shows both drawers", /500\.00/.test(await value(a.page, '[data-value="opening-drawer-1"]'))
      && /1,000\.00/.test(await value(a.page, '[data-value="opening-cash"]')));
    check("no console errors (admin)", a.errors.length === 0, a.errors.join(" | "));
    await a.context.close();
  }

  console.log("3. Abdo's example: 8,520 expected, 8,500 counted");
  {
    // Arabic day entry at 375 px: the cashier's receipt figures.
    const c = await signIn(browser, "ar", cashier, { width: 375, height: 800 });
    await c.page.goto(`${base}/ar/day/cashier?date=${d1}`);
    check("Arabic cashier page is right-to-left and fits 375 px", await c.page.locator("html").getAttribute("dir") === "rtl" && await fits(c.page));
    const receipt = c.page.locator('form[data-form="cashier-paper"]');
    await fill(receipt, { sales: "١٠٠٠٠", orders: "١٢٠", posCash: "٧٥٢٠", card: "٢٤٨٠", cashier: cashier.id });
    check("Arabic digits saved", await submit(c.page, receipt) === "saved");
    check("the day opens with the go-live drawers (1,000.00)", day(d1).summary.openingCash === 100000);
    await c.page.screenshot({ path: path.join(shots, "cashier-ar-375.png"), fullPage: true });
    check("no console errors (Arabic cashier)", c.errors.length === 0, c.errors.join(" | "));
    await c.context.close();

    const m = await signIn(browser, "en", manager, { width: 1280, height: 900 });
    await m.page.goto(`${base}/en/cash-count?date=${d1}`);
    let form = await openForm(m.page, "count");
    check("the count form asks for both drawers", await form.locator('[name="drawer1"][required]').count() === 1 && await form.locator('[name="drawer2"][required]').count() === 1);
    await fill(form, { counter: manager.id, local: `${d1}T23:30`, qty20000: "42", qty10000: "1", drawer1: "500", drawer2: "" });
    check("the server refuses a count without drawer 2", await submit(m.page, form, { noValidate: true }) === "drawer_floats");
    await m.page.goto(`${base}/en/cash-count?date=${d1}`);
    form = await openForm(m.page, "count");
    await fill(form, { counter: manager.id, local: `${d1}T23:30`, qty20000: "42", qty10000: "1", drawer1: "500", drawer2: "500" });
    check("count saved with 500 + 500", await submit(m.page, form) === "saved");
    const s1 = day(d1).summary;
    check("shortage 20.00 against 8,520.00", s1.expected === 852000 && s1.variance === -2000, JSON.stringify(s1));
    check("floats 1,000.00, 7,500.00 set aside for the bank", s1.floatTotal === 100000 && s1.pendingDeposit === 750000);
    check("the statement shows the floats and the pending deposit", /1,000\.00/.test(await value(m.page, '[data-value="float-total"]'))
      && /7,500\.00/.test(await value(m.page, '[data-value="pending-deposit"]')));
    await m.context.close();

    const c2 = await signIn(browser, "en", cashier, { width: 1280, height: 900 });
    await c2.page.goto(`${base}/en/daily-close?date=${d1}`);
    check("cashier submits the day", await submit(c2.page, await openForm(c2.page, "submit")) === "saved");
    await c2.page.goto(`${base}/en/daily-close?date=${d1}`);
    check("cashier: no close and no deposit form", await c2.page.locator('form[data-command="close"]').count() === 0
      && await c2.page.locator('form[data-command="late_remittance"]').count() === 0);
    await c2.context.close();

    // Two screens close the same day at the same time: one close, the other is told the day changed.
    const m1 = await signIn(browser, "en", manager, { width: 1280, height: 900 });
    const m2 = await signIn(browser, "en", manager, { width: 1280, height: 900 });
    await Promise.all([m1.page.goto(`${base}/en/daily-close?date=${d1}`), m2.page.goto(`${base}/en/daily-close?date=${d1}`)]);
    const closes = await Promise.all([submit(m1.page, await openForm(m1.page, "close")), submit(m2.page, await openForm(m2.page, "close"))]);
    check("two simultaneous closes: one saved, one conflict", closes.sort().join(",") === "conflict,saved", closes.join(","));
    check("the day has one close", day(d1).closes === 1);

    // The next morning.
    const c3 = await signIn(browser, "en", cashier, { width: 1280, height: 900 });
    const morning = await openingShown(c3.page, d2);
    check("next morning, before any entry: drawer 1 500.00, drawer 2 500.00, total 1,000.00", morning === "500.00 / 500.00 / 1,000.00", morning);
    await c3.page.goto(`${base}/en/day/cashier?date=${d2}`);
    const next = c3.page.locator('form[data-form="cashier-paper"]');
    await fill(next, { sales: "3000", orders: "40", posCash: "2000", card: "1000", cashier: cashier.id });
    check("next day saved", await submit(c3.page, next) === "saved");
    check("the next morning opens at 500 + 500 = 1,000.00, once", day(d2).summary.openingCash === 100000 && day(d2).days === 1);
    await c3.context.close();

    // The deposit happens the next morning; two screens record it at once.
    await Promise.all([m1.page.goto(`${base}/en/daily-close?date=${d1}&section=remittance`), m2.page.goto(`${base}/en/daily-close?date=${d1}&section=remittance`)]);
    const deposits = await Promise.all([m1, m2].map(async ({ page }) => {
      const f = await openForm(page, "late_remittance");
      await fill(f, { amount: "7500", local: `${d2}T10:15`, reference: "CASH-SLIP-0001" });
      return submit(page, f);
    }));
    check("two simultaneous deposits: one recorded", deposits.filter((x) => x === "saved").length === 1, deposits.join(","));
    await m1.page.goto(`${base}/en/daily-close?date=${d1}&section=remittance`);
    check("one deposit form refreshed after the race", new URL(m1.page.url()).searchParams.get("error") === null);
    const more = await openForm(m1.page, "late_remittance");
    await fill(more, { amount: "100", local: `${d2}T10:20`, reference: "CASH-SLIP-0002" });
    check("a further deposit beyond the cash set aside is refused", await submit(m1.page, more) === "deposit_exceeds");
    const after = day(d1).summary;
    check("deposit 7,500.00 recorded once, nothing pending", after.remittances === 750000 && after.pendingDeposit === 0, JSON.stringify(after));
    check("the prior day keeps its 20.00 shortage", after.variance === -2000);
    check("the next day still opens at 1,000.00", day(d2).summary.openingCash === 100000);
    await m1.page.goto(`${base}/en?date=${d1}`);
    check("Workday: deposit step done, floats shown", await m1.page.locator('[data-step="remittance"][data-step-state="done"]').count() === 1
      && /1,000\.00/.test(await value(m1.page, '[data-section="cash"] [data-value="float-total"]')));
    await m1.page.screenshot({ path: path.join(shots, "workday-en.png"), fullPage: true });
    check("no console errors (manager)", m1.errors.length + m2.errors.length === 0, [...m1.errors, ...m2.errors].join(" | "));
    await m2.context.close();

    console.log("4. A different float per drawer");
    await m1.page.goto(`${base}/en/cash-count?date=${d2}`);
    const count2 = await openForm(m1.page, "count");
    // Opening 1,000 + POS cash 2,000 = 3,000 expected; counted 3,005; leave 600 + 350.
    await fill(count2, { counter: manager.id, local: `${d2}T23:40`, qty20000: "15", qty500: "1", drawer1: "600", drawer2: "350" });
    check("count saved with 600 + 350", await submit(m1.page, count2) === "saved");
    const c4 = await signIn(browser, "en", cashier, { width: 1280, height: 900 });
    await c4.page.goto(`${base}/en/daily-close?date=${d2}`);
    await submit(c4.page, await openForm(c4.page, "submit"));
    await m1.page.goto(`${base}/en/daily-close?date=${d2}`);
    check("day two closed", await submit(m1.page, await openForm(m1.page, "close")) === "saved");
    const morning3 = await openingShown(c4.page, d3);
    check("next morning after 600 + 350: drawer 1 600.00, drawer 2 350.00, total 950.00", morning3 === "600.00 / 350.00 / 950.00", morning3);
    await c4.page.screenshot({ path: path.join(shots, "opening-600-350.png"), fullPage: true });
    await c4.page.goto(`${base}/en/day/cashier?date=${d3}`);
    const third = c4.page.locator('form[data-form="cashier-paper"]');
    await fill(third, { sales: "1000", orders: "10", posCash: "1000", card: "0", cashier: cashier.id });
    await submit(c4.page, third);
    check("day three opens at 600 + 350 = 950.00", day(d3).summary.openingCash === 95000);
    check("day two keeps its 5.00 overage", day(d2).summary.variance === 500);
    const later = await openingShown(c4.page, d3);
    check("after the cashier's entry the morning still shows 600.00 / 350.00 / 950.00, once", later === "600.00 / 350.00 / 950.00" && day(d3).days === 1, later);
    await c4.context.close();
    await m1.context.close();
  }

  console.log("5. Excel download (designated System Admin)");
  {
    const a = await signIn(browser, "en", admin, { width: 1280, height: 900 });
    await a.page.goto(`${base}/en/reports/exports`);
    const form = a.page.locator('form[data-form="export-daily_statement-day"]');
    await form.evaluate((element) => { let node = element.parentElement; while (node) { if (node instanceof HTMLDetailsElement) node.open = true; node = node.parentElement; } });
    await form.locator('[name="date"]').fill(d1);
    await form.locator('[name="workbook_locale"]').selectOption("en");
    await Promise.all([a.page.waitForURL(/\/reports\/exports\/[0-9a-f-]{36}/, { timeout: 60000 }), form.locator('button[type="submit"]').click()]);
    const link = a.page.locator('[data-link="download"]');
    check("the export completes", await link.count() === 1);
    const [file] = await Promise.all([a.page.waitForEvent("download"), link.click()]);
    const target = path.join(shots, `daily-statement-${d1}.xlsx`);
    await file.saveAs(target);
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(target);
    const rows = new Map();
    book.eachSheet((sheet) => sheet.eachRow((row) => {
      const cells = row.values.filter((v) => v !== null && v !== undefined).map((v) => (typeof v === "object" && v && "richText" in v ? v.richText.map((r) => r.text).join("") : String(v?.result ?? v)));
      if (cells.length >= 2) rows.set(cells[0], cells[1]);
    }));
    const num = (label) => Number(String(rows.get(label) ?? "").replace(/[^0-9.-]/g, ""));
    check("the workbook downloads", rows.size > 10, `${rows.size} rows`);
    check("Excel: drawer 1 and drawer 2 at 500.00", num("Left in drawer 1") === 500 && num("Left in drawer 2") === 500, `${rows.get("Left in drawer 1")} / ${rows.get("Left in drawer 2")}`);
    check("Excel: next day's opening 1,000.00, nothing pending",
      num("Next day's opening (both drawers)") === 1000 && num("Set aside for the bank, not yet deposited") === 0);
    await a.context.close();
  }
} catch (error) {
  check("unexpected failure", false, String(error?.stack ?? error));
} finally {
  await browser?.close();
  server.child.kill();
  try { psql("drop function if exists public.cash_check_day(date)"); } catch { /* the stack may be gone */ }
}
console.log(`\n${state.checks} checks, ${state.failures} failed. Screenshots: ${shots}`);
process.exit(state.failures ? 1 : 0);
