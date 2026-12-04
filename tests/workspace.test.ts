import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import type { OperatingDay } from "@/modules/closing/operations";
import { parseMixSection } from "@/modules/day/forms";
import { buildSteps, cashView, compareWithSheets, nextStep, progress, varianceSize, type Reference } from "@/modules/day/steps";

const summary = (over: Partial<OperatingDay["summary"]> = {}): OperatingDay["summary"] => ({
  openingCash: 0, closingCash: 0, openingCustody: 0, closingCustody: 0, expenses: 0, receipts: 0, remittances: 0, custodyReceipts: 0,
  custodyExpenses: 0, expected: null, variance: null, statementTotal: null, average: null, cardRatio: null, remittanceRatio: null, ...over,
});
const day = (data: Partial<OperatingDay["data"]>, state: OperatingDay["state"] = "draft", s: Partial<OperatingDay["summary"]> = {}): OperatingDay => ({
  revision: 1, state, closedLocal: null, closedAt: null, history: [], proposal: null,
  data: { entries: [], cancellations: [], ...data }, summary: summary(s),
});
const person = { id: "p", name: "Cashier", role: "cashier" as const };

describe("«يوم العمل» steps", () => {
  it("an empty day starts at the cashier figures, with the count waiting", () => {
    const steps = buildSteps({ date: "2026-11-07", day: null, mix: null, stock: null });
    expect(nextStep(steps)?.id).toBe("cashier");
    expect(steps.find((s) => s.id === "cash_count")?.state).toBe("waiting");
    expect(progress(steps)).toEqual({ done: 0, total: 5 });
  });

  it("partial cashier figures need attention; complete ones move on to Product Mix", () => {
    const partial = buildSteps({ date: "d", day: day({ sales: 100 }), mix: null, stock: null });
    expect(partial[0]).toMatchObject({ id: "cashier", state: "attention", detail: "partial" });
    const full = buildSteps({ date: "d", day: day({ sales: 100, posCash: 60, card: 40, orders: 2, cashier: person }), mix: null, stock: null });
    expect(full[0]?.state).toBe("done");
    expect(nextStep(full)?.id).toBe("product_mix");
  });

  it("a closed day with no deposit asks for the deposit; the sheets open once closed", () => {
    const d = day({ sales: 100, posCash: 60, card: 40, orders: 2, cashier: person, count: { counter: { ...person, role: "manager" }, recorder: "r", recorderName: "r", local: "2026-11-07T23:00", total: 6000, quantities: {} } }, "closed");
    const steps = buildSteps({ date: "d", day: d, mix: { date: "d", report: { id: "r", net_sales: 100, local: "", state: "locked", version: 3 } }, stock: null });
    expect(steps.find((s) => s.id === "remittance")?.state).toBe("todo");
    expect(steps.find((s) => s.id === "sheets")?.state).toBe("todo");
    expect(nextStep(steps)?.id).toBe("remittance");
  });
});

describe("cash as Abdo reads it", () => {
  it("separates the count, the deposit after it, what is physically left and the book balance", () => {
    const d = day({
      posCash: 5000000 - 1000000, // synthetic: sales 50,000, card 10,000
      count: { counter: { ...person, role: "manager" }, recorder: "r", recorderName: "r", local: "2026-11-03T01:30", total: 3950300, quantities: {} },
      entries: [
        { id: "e", kind: "cash_expense", amount: 50000, local: "2026-11-02T21:00", account: null, reference: null, note: "" },
        { id: "b", kind: "remittance", amount: 3950300, local: "2026-11-03T03:10", account: null, reference: "x", note: "" },
      ],
    }, "closed", { openingCash: 0, expected: 3950000, variance: 300, remittances: 3950300, expenses: 50000, closingCash: -300 });
    const cash = cashView(d)!;
    expect(cash.counted).toBe(3950300);
    expect(cash.variance).toBe(300);
    expect(cash.physicalAfter).toBe(0); // everything counted was deposited after the count
    expect(cash.bookClosing).toBe(-300); // the current rule carries the book balance (D-1 open)
  });

  it("Abdo's drawer rule: 8,520 expected, 8,500 counted, 500 + 500 left, 7,500 for the bank", () => {
    const count = { counter: { ...person, role: "manager" as const }, recorder: "r", recorderName: "r", local: "2026-10-01T23:30",
      total: 850000, quantities: {}, drawers: { "1": 50000, "2": 50000 }, floatTotal: 100000 };
    const base = { sales: 1000000, posCash: 752000, card: 248000, orders: 120, cashier: person, count };
    const before = day(base, "closed", { openingCash: 100000, expected: 852000, variance: -2000, drawer1: 50000, drawer2: 50000,
      floatTotal: 100000, pendingDeposit: 750000 });
    expect(cashView(before)).toMatchObject({ variance: -2000, floatTotal: 100000, pendingDeposit: 750000, remitted: null });
    const waiting = buildSteps({ date: "d", day: before, mix: null, stock: null }).find((x) => x.id === "remittance");
    expect(waiting).toMatchObject({ state: "todo", detail: "todo" });

    const deposit = { id: "b", kind: "remittance" as const, amount: 750000, local: "2026-10-02T10:15", account: null, reference: "x", note: "" };
    const after = day({ ...base, entries: [deposit] }, "closed", { openingCash: 100000, expected: 852000, variance: -2000,
      remittances: 750000, drawer1: 50000, drawer2: 50000, floatTotal: 100000, pendingDeposit: 0 });
    expect(cashView(after)).toMatchObject({ variance: -2000, floatTotal: 100000, pendingDeposit: 0, remitted: 750000 });
    expect(buildSteps({ date: "d", day: after, mix: null, stock: null }).find((x) => x.id === "remittance")?.state).toBe("done");

    const part = day({ ...base, entries: [{ ...deposit, amount: 500000 }] }, "closed", { remittances: 500000, floatTotal: 100000, pendingDeposit: 250000 });
    expect(buildSteps({ date: "d", day: part, mix: null, stock: null }).find((x) => x.id === "remittance")).toMatchObject({ state: "attention", detail: "partial" });
  });

  it("a missing count is blank, not zero", () => {
    expect(cashView(day({ posCash: 100 }))?.counted).toBeNull();
    expect(cashView(day({ posCash: 100 }))?.remitted).toBeNull(); // no deposit recorded yet: blank, not 0.00
    expect(varianceSize(null, 100)).toBeNull();
  });

  it("variance size is a display aid: 1 % of cash sales and at least 20 MAD", () => {
    expect(varianceSize(0, 6000000)).toBe("none");
    expect(varianceSize(300, 3950300)).toBe("small");
    expect(varianceSize(2000000, 6000000)).toBe("large");
    expect(varianceSize(-1999, 0)).toBe("small");
    expect(varianceSize(-2000, 0)).toBe("large");
  });
});

describe("comparison with the sheets (synthetic figures shaped like the 7 November case)", () => {
  const app = day({ sales: 9000000, posCash: 5000000, card: 4000000, orders: 1000 }, "draft", { expenses: 50000 });
  const ref: Reference = { source: "daily_sales", sales: 9000000, orders: 1000, card: 2500000, deposit: 6400000, expenses: 6450000, location: null, note: null, revision: 1 };
  const rows = compareWithSheets(app, [ref]);
  it("flags the card and cash-sales split, not the matching sales and orders", () => {
    const by = Object.fromEntries(rows.map((r) => [r.measure, r.sheets[0]]));
    expect(by.sales?.differs).toBe(false);
    expect(by.orders?.differs).toBe(false);
    expect(by.card).toMatchObject({ value: 2500000, differs: true });
    expect(by.cashSales).toMatchObject({ value: 6500000, differs: true });
  });
  it("before a deposit is recorded the app's deposit is blank, so it is not a difference", () => {
    const deposit = rows.find((r) => r.measure === "deposit");
    expect(deposit?.app).toBeNull();
    expect(deposit?.sheets[0]?.differs).toBe(false);
  });
});

describe("Product Mix section typed from the paper", () => {
  const base = { request: "11111111-2222-4333-8444-555555555555", version: "4", label: "دنيا الايس", total: "", netSales: "", local: "" };
  it("skips blank rows, sums the printed total when blank and keeps amounts in centimes", () => {
    const r = parseMixSection({ ...base, lines: JSON.stringify([
      { label: "جيلاتوتي روما- بستاشيو", quantity: "3", amount: "105" }, { label: "", quantity: "", amount: "" }, { label: "كوب ايس صغير", quantity: "٢", amount: "30" }] ) });
    expect(r.ok && r.value.payload).toMatchObject({ version: 4, total: "13500", lines: [{ quantity: "3", amount: "10500" }, { quantity: "2", amount: "3000" }] });
  });
  it("refuses a zero quantity, a duplicate name and an empty section with their own message", () => {
    expect(parseMixSection({ ...base, lines: JSON.stringify([{ label: "x", quantity: "0", amount: "0" }]) })).toEqual({ ok: false, error: "mix_zero_quantity" });
    expect(parseMixSection({ ...base, lines: JSON.stringify([{ label: "x", quantity: "1", amount: "5" }, { label: "x", quantity: "2", amount: "5" }]) })).toEqual({ ok: false, error: "mix_duplicate_name" });
    expect(parseMixSection({ ...base, lines: "[]" })).toEqual({ ok: false, error: "mix_no_lines" });
  });
  it("the first section of a day needs the receipt's net sales", () => {
    expect(parseMixSection({ ...base, version: "", lines: JSON.stringify([{ label: "x", quantity: "1", amount: "5" }]) })).toEqual({ ok: false, error: "mix_net_sales_required" });
  });
});
