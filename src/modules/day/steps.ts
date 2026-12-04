/**
 * «يوم العمل»: the manager's checklist for one business day, derived only from what is saved.
 * Nothing here writes or calculates money that the database has not already calculated: the cash
 * figures come from app_operating_report's summary, the Product Mix check from mix_reconciliation and
 * the stock status from stock_day. This module decides only what to show and in which order.
 */
import type { OperatingDay, OperatingReport } from "@/modules/closing/operations";
import type { ProductMix, StockDay } from "@/modules/inventory/stock";

export type StepId = "cashier" | "product_mix" | "expenses" | "cash_count" | "review" | "remittance" | "stock_count" | "sheets";
export type StepState = "done" | "todo" | "attention" | "waiting" | "optional";

export interface Step {
  id: StepId;
  state: StepState;
  /** Message key suffix under day.step.<id>.<detail> describing the current state. */
  detail: string;
  params?: Record<string, string | number>;
  path: string;
}

const REQUIRED: StepId[] = ["cashier", "product_mix", "cash_count", "review", "remittance", "stock_count"];

export interface DayInputs {
  date: string;
  day: OperatingDay | null;
  mix: ProductMix | null;
  stock: StockDay | null;
}

const posted = (day: OperatingDay | null) => day?.state === "closed" || day?.state === "corrected";

export function cashierComplete(day: OperatingDay | null): boolean {
  const d = day?.data;
  return d != null && d.sales != null && d.posCash != null && d.card != null && d.orders != null && d.cashier != null;
}

export function buildSteps({ date, day, mix, stock }: DayInputs): Step[] {
  const q = `?date=${date}`;
  const d = day?.data;
  const steps: Step[] = [];

  const anyCashier = d != null && [d.sales, d.posCash, d.card, d.orders].some((v) => v != null);
  steps.push({ id: "cashier", path: `/day/cashier${q}`,
    state: cashierComplete(day) ? "done" : anyCashier ? "attention" : "todo",
    detail: cashierComplete(day) ? "done" : anyCashier ? "partial" : "todo" });

  const report = mix?.report ?? null;
  const lines = (mix?.sections ?? []).reduce((n, s) => n + s.lines.length, 0);
  steps.push({ id: "product_mix", path: `/day/product-mix${q}`,
    state: report?.state === "locked" ? "done" : report ? "attention" : "todo",
    detail: report?.state === "locked" ? "locked" : report ? (mix?.reconciliation?.ok ? "reconciled" : "notReconciled") : "todo",
    params: { lines } });

  const entries = (d?.entries ?? []).filter((e) => !e.reversedBy && e.kind !== "remittance").length;
  steps.push({ id: "expenses", path: `/daily-close${q}&section=entries#entries`, state: "optional", detail: entries ? "some" : "none", params: { n: entries } });

  steps.push({ id: "cash_count", path: `/cash-count${q}`,
    state: d?.count ? "done" : day ? "todo" : "waiting", detail: d?.count ? "done" : day ? "todo" : "waitingCashier" });

  const review: Step = { id: "review", path: `/daily-close${q}#review`, state: "waiting", detail: "waiting" };
  if (posted(day)) { review.state = "done"; review.detail = day?.state === "corrected" ? "corrected" : "closed"; }
  else if (day?.state === "awaiting_review") { review.state = "todo"; review.detail = "awaiting"; }
  else if (cashierComplete(day) && d?.count) { review.state = "todo"; review.detail = "submit"; }
  if (day?.proposal) { review.state = "attention"; review.detail = "proposal"; }
  steps.push(review);

  const remitted = day?.summary.remittances ?? 0;
  // With drawer floats, the deposit is done when nothing set aside for the bank is left.
  const left = day?.summary.pendingDeposit ?? null;
  const deposited = left === null ? remitted > 0 : left === 0 && (remitted > 0 || posted(day));
  const partial = !deposited && remitted > 0;
  steps.push({ id: "remittance", path: `/daily-close${q}${deposited ? "#ledgers" : "&section=remittance#remittance"}`,
    state: deposited ? "done" : partial ? "attention" : posted(day) ? "todo" : "waiting",
    detail: deposited ? "done" : partial ? "partial" : posted(day) ? "todo" : "waiting" });

  const due = (stock?.items ?? []).filter((i) => i.status !== "not_due");
  const missing = due.filter((i) => i.status === "missing").length;
  steps.push({ id: "stock_count", path: `/inventory${q}`,
    state: !stock || due.length === 0 ? "optional" : missing === 0 ? "done" : missing < due.length ? "attention" : "todo",
    detail: !stock || due.length === 0 ? "none" : missing === 0 ? "done" : "missing", params: { missing, due: due.length } });

  steps.push({ id: "sheets", path: `/reports/exports${q}`, state: posted(day) ? "todo" : "waiting", detail: posted(day) ? "ready" : "waiting" });
  return steps;
}

export function progress(steps: Step[]): { done: number; total: number } {
  const required = steps.filter((s) => REQUIRED.includes(s.id) && s.state !== "optional");
  return { done: required.filter((s) => s.state === "done").length, total: required.length };
}

/** The next thing to do: the first required step that is not done, in paper order. */
export function nextStep(steps: Step[]): Step | null {
  return steps.find((s) => REQUIRED.includes(s.id) && (s.state === "todo" || s.state === "attention")) ?? null;
}

// ------------------------------------------------------------------ cash, as Abdo reads it

export interface CashView {
  salesCash: number | null;
  expenses: number;
  receipts: number;
  bookOpening: number;
  expected: number | null;
  counted: number | null;
  variance: number | null;
  /** Blank (not 0) until a deposit is recorded. */
  remitted: number | null;
  /** Drawer cash after the deposit: the count, plus receipts and minus expenses and deposits after the count. */
  physicalAfter: number | null;
  /** Book balance at the end of the day (carried forward only for days closed without drawer floats). */
  bookClosing: number | null;
  /** Cash left in the two drawers at the count: the next day's opening (blank when not recorded). */
  floatTotal: number | null;
  /** Counted cash set aside for the bank and not yet deposited (blank without drawer floats). */
  pendingDeposit: number | null;
}

export function cashView(day: OperatingDay | null): CashView | null {
  if (!day) return null;
  const d = day.data;
  const s = day.summary;
  const countAt = d.count ? Date.parse(d.count.local) : null;
  let physicalAfter: number | null = null;
  if (d.count && countAt !== null) {
    physicalAfter = d.count.total;
    for (const e of d.entries) {
      if (e.reversedBy || Date.parse(e.local) <= countAt) continue;
      if (e.kind === "cash_receipt") physicalAfter += e.amount;
      if (e.kind === "cash_expense" || e.kind === "remittance") physicalAfter -= e.amount;
    }
  }
  return {
    salesCash: d.posCash ?? null, expenses: s.expenses, receipts: s.receipts, bookOpening: s.openingCash,
    expected: s.expected, counted: d.count?.total ?? null, variance: s.variance, remitted: d.entries.some((e) => e.kind === "remittance" && !e.reversedBy) ? s.remittances : null,
    physicalAfter, bookClosing: s.closingCash, floatTotal: s.floatTotal ?? null, pendingDeposit: s.pendingDeposit ?? null,
  };
}

/**
 * A variance is "large" when it is at least 1 % of the day's cash sales and at least 20 MAD. This is a
 * display aid only (which message to show first); it changes no figure and no rule.
 */
export function varianceSize(variance: number | null, salesCash: number | null): "none" | "small" | "large" | null {
  if (variance === null) return null;
  if (variance === 0) return "none";
  const limit = Math.max(2000, Math.round((salesCash ?? 0) / 100));
  return Math.abs(variance) >= limit ? "large" : "small";
}

// ------------------------------------------------------------------ the paper and the sheets side by side

export type ReferenceSource = "daily_sales" | "statement" | "ledger";
export interface Reference {
  source: ReferenceSource;
  sales: number | null; orders: number | null; card: number | null; deposit: number | null; expenses: number | null;
  location: string | null; note: string | null; revision: number;
}
export type Measure = "sales" | "orders" | "card" | "cashSales" | "deposit" | "expenses";
export interface Comparison {
  measure: Measure;
  app: number | null;
  sheets: Array<{ source: ReferenceSource; value: number | null; differs: boolean }>;
}

/** The application's figures for the same measures as the sheets (expenses = cash paid out including the deposit, as Daily Sales G). */
export function compareWithSheets(day: OperatingDay | null, refs: Reference[]): Comparison[] {
  const d = day?.data;
  const s = day?.summary;
  const app: Record<Measure, number | null> = {
    sales: d?.sales ?? null,
    orders: d?.orders ?? null,
    card: d?.card ?? null,
    cashSales: d?.posCash ?? null,
    // Before a deposit is recorded the app has no deposit figure yet: blank, not 0, so it is not shown as a difference.
    deposit: s && s.remittances > 0 ? s.remittances : null,
    expenses: s && s.remittances > 0 ? s.expenses + s.remittances : null,
  };
  const sheetValue = (r: Reference, m: Measure): number | null => {
    if (m === "cashSales") return r.sales != null && r.card != null ? r.sales - r.card : null;
    return r[m];
  };
  return (Object.keys(app) as Measure[]).map((measure) => ({
    measure, app: app[measure],
    sheets: refs.map((r) => {
      const value = sheetValue(r, measure);
      return { source: r.source, value, differs: value != null && app[measure] != null && value !== app[measure] };
    }),
  }));
}
