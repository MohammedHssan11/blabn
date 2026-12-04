// Verifies the deployed PILOT from a fresh browser session (no stored cookies or storage):
//   1. the HTTPS sign-in page loads with the security headers and refuses a wrong password;
//   2. the pilot login signs in (System Admin + manager + cashier at Maarif, designated for Excel);
//   3. if the go-live settings are still open, saves SYNTHETIC ones (first live date yesterday, 500 + 500);
//   4. saves that synthetic day (cashier figures, a count leaving 600 + 350 in the drawers), reopens it in
//      a NEW browser session and checks the saved figures, then closes it;
//   5. in another NEW session, checks that this morning opens with 600.00 and 350.00 per drawer, 950.00 total;
//   6. downloads the day's daily statement as Excel and checks it is a real workbook with the floats.
// Credentials come only from the environment and are never printed:
//   PILOT_URL=https://….onrender.com PILOT_EMAIL=… PILOT_PASSWORD=… node scripts/pilot/hosted-check.mjs
// Synthetic figures only. Every saved value is labelled SYNTHETIC in its notes.
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { chromium } from "playwright-core";

const base = (process.env.PILOT_URL ?? "").replace(/\/+$/, "");
const email = process.env.PILOT_EMAIL ?? "";
let password = process.env.PILOT_PASSWORD ?? "";
// PILOT_ALLOW_LOCAL=1 rehearses the same steps against a local production build (http://127.0.0.1:<port>).
const local = process.env.PILOT_ALLOW_LOCAL === "1" && /^http:\/\/127\.0\.0\.1:\d+$/.test(base);
if ((!/^https:\/\/[a-z0-9.-]+$/i.test(base) && !local) || !email || !password) {
  console.error("Set PILOT_URL (https://…), PILOT_EMAIL and PILOT_PASSWORD.");
  process.exit(2);
}
const shots = process.env.SHOT_DIR ?? path.join(os.tmpdir(), "balaban-pilot-hosted");
mkdirSync(shots, { recursive: true });
let checks = 0, failures = 0;
const check = (name, ok, detail = "") => { checks += 1; if (!ok) failures += 1; console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? ` -> ${detail}` : ""}`); };
const redact = (text) => [password, process.env.PILOT_NEW_PASSWORD, email].filter(Boolean).reduce((t, x) => t.split(x).join("[redacted]"), String(text));

async function freshPage(browser, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  return { context, page, errors };
}
async function signIn(page, pass = password) {
  await page.goto(`${base}/en/sign-in`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.locator('form[data-form="sign-in"] input[name="email"]').fill(email);
  await page.locator('form[data-form="sign-in"] input[name="password"]').fill(pass);
  await page.locator('form[data-form="sign-in"] button[type="submit"]').click();
  await page.waitForLoadState("networkidle", { timeout: 60000 });
}
async function openForm(page, command) {
  const form = page.locator(`form[data-command="${command}"]`).first();
  await form.evaluate((el) => { let n = el.parentElement; while (n) { if (n instanceof HTMLDetailsElement) n.open = true; n = n.parentElement; } });
  return form;
}
async function fill(form, fields) {
  for (const [name, value] of Object.entries(fields)) {
    const control = form.locator(`[name="${name}"]`);
    if ((await control.evaluate((el) => el.tagName)) === "SELECT") await control.selectOption(String(value)); else await control.fill(String(value));
  }
}
async function submit(page, form) {
  await Promise.all([page.waitForURL((u) => u.searchParams.has("saved") || u.searchParams.has("error") || u.searchParams.has("notice"), { timeout: 60000 }),
    form.locator('button[type="submit"]').click()]);
  const u = new URL(page.url());
  return u.searchParams.get("error") ?? "saved";
}
const text = async (page, selector) => ((await page.locator(selector).first().textContent({ timeout: 10000 }).catch(() => "")) ?? "").replace(/\s+/g, " ").trim();

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge", headless: true });
try {
  console.log(`1. ${base} from a fresh browser session`);
  const first = await freshPage(browser);
  const response = await first.page.goto(`${base}/en/sign-in`, { waitUntil: "domcontentloaded", timeout: 180000 });
  const headers = response?.headers() ?? {};
  check(local ? "the sign-in page loads (local rehearsal, HTTP)" : "the sign-in page loads over HTTPS",
    response?.status() === 200 && (local || first.page.url().startsWith("https://")), `${response?.status()} ${first.page.url()}`);
  check("security headers", headers["x-frame-options"] === "DENY" && headers["x-content-type-options"] === "nosniff");
  check("a fresh session has no cookies", (await first.context.cookies()).length === 0 || !(await first.context.cookies()).some((c) => /auth-token/.test(c.name)));
  await signIn(first.page, `${password}-wrong`);
  check("a wrong password is refused", new URL(first.page.url()).pathname.endsWith("/sign-in"));
  await signIn(first.page);
  const after = new URL(first.page.url()).pathname;
  check("the pilot login signs in", !after.endsWith("/sign-in"), after);
  if (after.includes("/account/password")) {
    // First sign-in with the temporary password: the person chooses their own (PILOT_NEW_PASSWORD, never printed).
    const next = process.env.PILOT_NEW_PASSWORD;
    if (!next) throw new Error("The account still has its temporary password: set PILOT_NEW_PASSWORD or change it in the browser, then rerun.");
    const change = first.page.locator('form[data-form="change-password"]');
    await change.locator('[name="password"]').fill(next);
    await change.locator('[name="confirm"]').fill(next);
    await Promise.all([first.page.waitForURL((u) => !u.pathname.includes("/account/password"), { timeout: 60000 }), change.locator('button[type="submit"]').click()]);
    check("the temporary password is replaced at the first sign-in", !new URL(first.page.url()).pathname.includes("/account/password"));
    password = next;
  }
  const auth = (await first.context.cookies()).filter((c) => /auth-token/.test(c.name));
  check(local ? "session cookies are HttpOnly (Secure only on HTTPS)" : "session cookies are Secure and HttpOnly",
    auth.length > 0 && auth.every((c) => (local || c.secure) && c.httpOnly), JSON.stringify(auth.map((c) => [c.name, c.secure, c.httpOnly])));

  console.log("2. Go-live settings (synthetic)");
  // Today's branch business date, as the Workday shows it.
  await first.page.goto(`${base}/en`);
  const today = await first.page.locator("[data-business-date]").getAttribute("data-business-date");
  // The synthetic day is yesterday, so this morning shows the floats it left (a future date cannot be opened).
  const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  await first.page.goto(`${base}/en/admin/go-live`);
  const goLiveForm = first.page.locator('form[data-form="go-live"]');
  if (await goLiveForm.count()) {
    await fill(goLiveForm, { first_live_date: yesterday, opening_drawer_1: "500", opening_drawer_2: "500", opening_custody: "0",
      evidence: "SYNTHETIC PILOT: not Abdo's figures; the real cutover uses his reviewed workbook." });
    await Promise.all([first.page.waitForURL(/notice=go_live_saved|error=/, { timeout: 60000 }), goLiveForm.locator('button[type="submit"]').click()]);
    check("synthetic go-live saved (500 + 500)", /notice=go_live_saved/.test(first.page.url()), first.page.url());
  } else {
    check("go-live already set", await first.page.locator('[data-section="go-live-saved"]').count() === 1);
  }
  const liveDate = await first.page.locator("[data-first-live-date]").first().getAttribute("data-first-live-date");
  check("go-live opening: 500.00 in each drawer", /500\.00/.test(await text(first.page, '[data-value="opening-drawer-1"]'))
    && /500\.00/.test(await text(first.page, '[data-value="opening-drawer-2"]')));

  console.log(`3. Synthetic day ${liveDate}`);
  const date = liveDate;
  await first.page.goto(`${base}/en/day/cashier?date=${date}`);
  const paper = first.page.locator('form[data-form="cashier-paper"]');
  if (await paper.count()) {
    const me = await paper.locator('select[name="cashier"] option').nth(1).getAttribute("value");
    await fill(paper, { sales: "10000", orders: "120", posCash: "7520", card: "2480", cashier: me, notes: "SYNTHETIC PILOT DAY" });
    check("synthetic cashier figures saved", await submit(first.page, paper) === "saved");
  }
  await first.page.goto(`${base}/en/cash-count?date=${date}`);
  if (await first.page.locator('form[data-command="count"]').count()) {
    const form = await openForm(first.page, "count");
    const me = await form.locator('select[name="counter"] option').nth(1).getAttribute("value");
    const local = `${date}T23:30`;
    await fill(form, { counter: me, local, qty20000: "42", qty10000: "1", drawer1: "600", drawer2: "350" });
    const r = await submit(first.page, form);
    if (r !== "saved") {
      // Before 23:30 branch time the count cannot be in the future: count at the current branch time.
      await first.page.goto(`${base}/en/cash-count?date=${date}`);
      const again = await openForm(first.page, "count");
      const current = await again.locator('[name="local"]').inputValue();
      await fill(again, { counter: me, local: current, qty20000: "42", qty10000: "1", drawer1: "600", drawer2: "350" });
      check("synthetic count with 600 + 350 left in the drawers saved", await submit(first.page, again) === "saved");
    } else check("synthetic count with 600 + 350 left in the drawers saved", true);
  }
  await first.context.close();

  // Reopen in a NEW session: what the server saved, not what the browser kept.
  const second = await freshPage(browser);
  await signIn(second.page);
  await second.page.goto(`${base}/en/daily-close?date=${date}`);
  const statement = await text(second.page, '[data-report="daily-statement"]');
  check("reopened: sales 10,000.00 and counted 8,500.00", /10,000\.00/.test(statement) && /8,500\.00/.test(statement), statement.slice(0, 300));
  check("reopened: variance −20.00, floats 950.00, 7,550.00 set aside",
    /20\.00/.test(await text(second.page, '[data-report="daily-statement"] [data-variance]'))
      && /950\.00/.test(await text(second.page, '[data-value="float-total"]')) && /7,550\.00/.test(await text(second.page, '[data-value="pending-deposit"]')));
  for (const command of ["submit", "close"]) {
    await second.page.goto(`${base}/en/daily-close?date=${date}`);
    if (await second.page.locator(`form[data-command="${command}"]`).count()) check(`day ${command}`, await submit(second.page, await openForm(second.page, command)) === "saved");
  }
  await second.page.goto(`${base}/en?date=${date}`);
  check("Workday shows the day closed", ["closed", "corrected"].includes(await second.page.locator("[data-close-state]").getAttribute("data-close-state") ?? ""));
  await second.page.screenshot({ path: path.join(shots, "pilot-workday.png"), fullPage: true });
  await second.context.close();

  // The next business morning, in another NEW session: the opening per drawer and the branch total.
  const third = await freshPage(browser);
  await signIn(third.page);
  await third.page.goto(`${base}/en?date=${today}`);
  const amount = async (key) => ((await text(third.page, `[data-section="opening"] [data-value="${key}"]`)).match(/[\d,]+\.\d{2}/) ?? [""])[0];
  const morning = [await amount("opening-drawer-1"), await amount("opening-drawer-2"), await amount("opening-total")].join(" / ");
  check(`next morning (${today}): drawer 1 600.00, drawer 2 350.00, total 950.00`, morning === "600.00 / 350.00 / 950.00", morning);
  await third.page.screenshot({ path: path.join(shots, "pilot-next-morning.png"), fullPage: true });

  console.log("4. Excel download");
  await third.page.goto(`${base}/en/reports/exports`);
  const form = third.page.locator('form[data-form="export-daily_statement-day"]');
  await form.evaluate((el) => { let n = el.parentElement; while (n) { if (n instanceof HTMLDetailsElement) n.open = true; n = n.parentElement; } });
  await form.locator('[name="date"]').fill(date);
  await form.locator('[name="workbook_locale"]').selectOption("en");
  await Promise.all([third.page.waitForURL(/\/reports\/exports\/[0-9a-f-]{36}/, { timeout: 120000 }), form.locator('button[type="submit"]').click()]);
  const link = third.page.locator('[data-link="download"]');
  check("the export completes", await link.count() === 1);
  const [file] = await Promise.all([third.page.waitForEvent("download", { timeout: 120000 }), link.click()]);
  const target = path.join(shots, `pilot-daily-statement-${date}.xlsx`);
  await file.saveAs(target);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(target);
  const rows = new Map();
  book.eachSheet((sheet) => sheet.eachRow((row) => {
    const cells = row.values.filter((v) => v !== null && v !== undefined).map((v) => (typeof v === "object" && v && "richText" in v ? v.richText.map((r) => r.text).join("") : String(v?.result ?? v)));
    if (cells.length >= 2) rows.set(cells[0], cells[1]);
  }));
  const num = (label) => Number(String(rows.get(label) ?? "").replace(/[^0-9.-]/g, ""));
  check("the downloaded file is an Excel workbook", rows.size > 10, `${rows.size} rows`);
  check("Excel: 600.00 and 350.00 left in the drawers, next opening 950.00",
    num("Left in drawer 1") === 600 && num("Left in drawer 2") === 350 && num("Next day's opening (both drawers)") === 950,
    `${rows.get("Left in drawer 1")} / ${rows.get("Left in drawer 2")} / ${rows.get("Next day's opening (both drawers)")}`);
  check("no console errors", first.errors.length + second.errors.length + third.errors.length === 0, redact([...first.errors, ...second.errors, ...third.errors].join(" | ")));
  await third.context.close();
} catch (error) {
  check("unexpected failure", false, redact(error?.message ?? error));
} finally {
  await browser.close();
}
console.log(`\n${checks} checks, ${failures} failed. Files: ${shots}`);
process.exit(failures ? 1 : 0);
