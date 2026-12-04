import { averageMinor, ratioBp, type Blank } from "@/lib/money";
import { daysInMonth } from "@/lib/dates";
import type { CashEntry, OperatingDay, OperatingReport, DayState } from "@/modules/closing/operations";
import {
  blank, date, int, L, local, money, name, pending, ratio, userText, weekdayKey,
  type Cell, type Row, type SheetModel, type WorkbookModel,
} from "../model";
import type { LabelKey } from "../labels";
import { isPending, requireField } from "@/modules/reports/field-map";

/**
 * Daily Sales Maarief (DS-01–DS-11), Daily statement (ST-01–ST-09) and Yawmeya (LG-01–LG-11).
 * All three read the same saved daily-close revisions (Phase 4), pinned to one report basis, so a
 * figure shared by the three reports is the same number in each. Days that are not closed are left
 * blank unless the export includes drafts (and the person may export drafts).
 */

export interface DailyInput {
  branch: { code: string; nameAr: string; nameEn: string };
  period: { mode: "month"; month: string } | { mode: "day"; date: string };
  includeDrafts: boolean;
  /** The month report (`app_operating_report`) at one basis. */
  report: OperatingReport;
  /** Full day records at the same basis, for the statement and the Yawmeya. */
  details: Record<string, OperatingDay>;
}

type DayRow = OperatingReport["days"][number];

const CLOSED: readonly DayState[] = ["closed", "corrected"];
export const isIncluded = (state: DayState, drafts: boolean) => CLOSED.includes(state) || drafts;

const branchName = (input: DailyInput) => name(input.branch.nameAr, input.branch.nameEn);
const monthOf = (input: DailyInput) => (input.period.mode === "month" ? input.period.month : input.period.date.slice(0, 7));

function sumPresent(values: Array<Blank<number>>): Blank<number> {
  const present = values.filter((v): v is number => v !== null);
  return present.length === 0 ? null : present.reduce((a, b) => a + b, 0);
}

/** Status of a business date: its saved state, not started, or not entered. */
function stateKey(row: DayRow | undefined, day: string, today: string, drafts: boolean): LabelKey {
  if (!row) return day > today ? "dayState.future" : "dayState.not_entered";
  if (!isIncluded(row.state, drafts)) return "dayState.excluded_draft";
  return `dayState.${row.state}` as LabelKey;
}

const draftStyle = (state: DayState): Row["style"] => (CLOSED.includes(state) ? undefined : "draft");

/**
 * The revision a day's figures come from. A proposed or rejected correction is a later revision that
 * changes nothing; `record.revision` is that latest one, while the figures are the effective one's.
 */
export function effectiveRevision(record: OperatingDay): number {
  return record.history.find((h) => h.command !== "propose" && h.command !== "reject")?.revision ?? record.revision;
}

/** Sum of the original values of the orders recorded as cancelled (not reversed) in a day's close; null when none. */
function cancellationsOf(day: OperatingDay | undefined): number | null {
  const active = (day?.data.cancellations ?? []).filter((c) => !c.reversedBy);
  return active.length ? active.reduce((t, c) => t + c.originalAmount, 0) : null;
}

// ------------------------------------------------------------------ Daily Sales (DS)

export function buildDailySales(input: DailyInput): WorkbookModel {
  const month = monthOf(input);
  const today = input.report.branch.today;
  const byDate = new Map(input.report.days.map((d) => [d.date, d]));
  const included: DayRow[] = [];
  const rows: Row[] = daysInMonth(month).map((day) => {
    const row = byDate.get(day);
    const state = L(stateKey(row, day, today, input.includeDrafts));
    if (!row || !isIncluded(row.state, input.includeDrafts)) {
      return { cells: [date(day), money(null), int(null), money(null), money(null), money(null), money(null), money(null), ratio(null), money(null), ratio(null), state],
        style: "muted" };
    }
    included.push(row);
    const s = row.summary;
    // DS-06 is blank when no remittance is recorded (a recorded remittance is always above 0).
    const remittance = s.remittances > 0 ? s.remittances : null;
    // E «الالغاءات»: the value of the orders recorded as cancelled in the day's close (blank when none is
    // recorded, never an assumed 0). F «الضيافات»: hospitality is recorded as stock quantities, not as a
    // MAD value, so the column stays blank until its meaning in money is confirmed.
    const cancelled = cancellationsOf(input.details[day]);
    return {
      cells: [date(day), money(row.sales), int(row.orders), money(s.average), money(cancelled), money(null), money(s.expenses + s.remittances),
        money(remittance), ratio(remittance === null ? null : s.remittanceRatio), money(row.card), ratio(s.cardRatio), state],
      style: draftStyle(row.state),
    };
  });

  // DS-10: sums of the included days; period average = total sales ÷ total orders; ratios on the totals.
  const sales = sumPresent(included.map((d) => d.sales));
  const orders = sumPresent(included.map((d) => d.orders));
  const card = sumPresent(included.map((d) => d.card));
  const expenses = included.length ? included.reduce((t, d) => t + d.summary.expenses + d.summary.remittances, 0) : null;
  const remitted = included.reduce((t, d) => t + d.summary.remittances, 0);
  const remittance = remitted > 0 ? remitted : null;
  const started = daysInMonth(month).filter((d) => d <= today).length;
  const withoutOrders = included.filter((d) => d.orders === null && (d.sales ?? 0) > 0).length;
  const cancelledDays = included.map((d) => cancellationsOf(input.details[d.date])).filter((v): v is number => v !== null);
  rows.push({
    cells: [L("ds.totalRow"), money(sales), int(orders), money(averageMinor(sales, orders)),
      money(cancelledDays.length ? cancelledDays.reduce((a, b) => a + b, 0) : null), money(null), money(expenses),
      money(remittance), ratio(remittance === null ? null : ratioBp(remittance, sales)), money(card), ratio(ratioBp(card, sales)),
      L("common.daysIncluded", { n: included.length, of: started })],
    style: "total",
  });

  const sheet: SheetModel = {
    key: "daily_sales", name: L("ds.sheet"), landscape: true, widths: [12, 15, 12, 11, 12, 11, 15, 14, 11, 14, 11, 22],
    blocks: [
      { kind: "title", size: "large", cells: [titleCell("ds.title", input, { month })] },
      {
        kind: "table", main: true,
        // Columns A–K in the positions of Abdo's Daily Sales sheet (row 2 of «Daily Sales Maarief»); L is the day's state.
        header: [L("ds.date"), L("ds.sales"), L("ds.orders"), L("ds.average"), L("ds.cancellations"), L("ds.hospitality"), L("ds.expenses"),
          L("ds.cash"), L("ds.cashRatio"), L("ds.card"), L("ds.cardRatio"), L("common.state")],
        fields: ["DS-01", "DS-02", "DS-03", "DS-04", null, null, "DS-05", "DS-06", "DS-07", "DS-08", "DS-09", null],
        rows,
      },
      { kind: "gap" },
      { kind: "title", cells: [L("ds.periodAverageRule")] },
      { kind: "title", cells: [L("ds.legacyColumns")] },
      // As on the daily-close page: sales without an order count make the period average too high.
      ...(withoutOrders > 0 ? [{ kind: "title" as const, cells: [L("ds.ordersMissing", { days: withoutOrders })] }] : []),
    ],
  };
  return { family: "daily_sales", draft: input.includeDrafts, sheets: [sheet], fields: ["DS-01", "DS-02", "DS-03", "DS-04", "DS-05", "DS-06", "DS-07", "DS-08", "DS-09", "DS-10", "DS-11"] };
}

/** A title with the branch name in the workbook's language. */
function titleCell(key: LabelKey, input: DailyInput, params: Record<string, string> = {}): Cell {
  return { t: "label", k: key, p: { ...params, branch: { ar: input.branch.nameAr, en: input.branch.nameEn } } };
}

// ------------------------------------------------------------------ shared day pieces

const DENOMINATION_ORDER = [20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 1];

function denominationRows(day: OperatingDay): Row[] {
  const count = day.data.count;
  if (!count) return [{ cells: [L("common.notCounted"), blank, blank], style: "muted" }];
  const rows: Row[] = DENOMINATION_ORDER.filter((d) => count.quantities[String(d)] !== undefined).map((d) => {
    const quantity = Number(count.quantities[String(d)]);
    return { cells: [money(d), int(quantity), money(d * quantity)] };
  });
  rows.push({ cells: [L("common.total"), blank, money(count.total)], style: "total" });
  return rows;
}

const activeEntries = (day: OperatingDay): CashEntry[] => day.data.entries.filter((e) => !e.reversedBy);

function peopleRows(day: OperatingDay): Cell[][] {
  const count = day.data.count;
  return [
    [L("st.counter"), count ? userText(count.counter.name) : blank, ...(isPending(requireField("ST-09")) ? [pending(["P1-19"])] : [])],
    [L("st.counterRole"), count ? L(`role.${count.counter.role}` as LabelKey) : blank],
    [L("st.cashier"), day.data.cashier ? userText(day.data.cashier.name) : blank],
    [L("st.shift"), day.data.shift ? L(`shift.${day.data.shift}` as LabelKey) : blank],
    [L("st.recorder"), count ? userText(count.recorderName) : blank],
    [L("st.countTime"), count ? local(count.local) : blank],
  ];
}

// ------------------------------------------------------------------ Daily statement (ST)

/** Day-of-month tab name, as in Abdo's statement workbook (tabs «1»…«31»). */
const dayTab = (day: string) => String(Number(day.slice(8, 10)));

/** Denominations in the rows of the original statement (G6:G13), largest first; smaller coins go on row 14. */
const STATEMENT_FACES = [20000, 10000, 5000, 2000, 1000, 500, 200, 100];

/**
 * One business day in the layout of Abdo's «بيان يومى» (sheet `2` of the November workbook): title in D3,
 * «التاريخ:» H3/I3, people on row 4, the expense lines D/E from row 6 (the bank deposit is a line, as
 * he writes it), denominations G6:I14, then «الاجمالى النقدى» I15, «اوفركاش او عجز» I17, «فيزا» I20,
 * «مصروفات» I21, «اجمالي المبلغ» I23, «اجمالي الايراد ( سيستم )» I25, «اجمالى المصروفات» D28 and the
 * signature row 32. Values only: no formulas. Everything else the close recorded follows below row 34.
 */
function statementSheet(input: DailyInput, day: string, record: OperatingDay | undefined, row: DayRow | undefined): SheetModel {
  const today = input.report.branch.today;
  const widths = [4, 4, 4, 13, 34, 13, 18, 10, 15];
  const head = (included: boolean): Array<{ ref: string; cell: Cell; bold?: boolean; box?: boolean; size?: number }> => [
    { ref: "D3", cell: titleCell("st.title", input), bold: true, size: 13 },
    { ref: "H3", cell: L("st.dateColon"), bold: true },
    { ref: "I3", cell: date(day), bold: true },
    ...(included ? [] : [{ ref: "D5", cell: L("st.notIncluded"), bold: true }]),
  ];
  if (!record || !row || !isIncluded(row.state, input.includeDrafts)) {
    return { key: day, name: { t: "text", v: dayTab(day) }, landscape: false, widths, blocks: [{ kind: "grid", rows: 6, cells: head(false) }] };
  }
  const entries = activeEntries(record);
  const expenses = entries.filter((e) => e.kind === "cash_expense");
  const remittances = entries.filter((e) => e.kind === "remittance");
  const s = record.summary;
  const count = record.data.count;
  const lines = [
    ...expenses.map((e) => ({ amount: e.amount, text: userText(e.note), ref: userText(e.account) })),
    ...remittances.map((e) => ({ amount: e.amount, text: L("st.remittanceLine"), ref: userText(e.reference) })),
  ];
  // Rows 6–26 hold the lines (21 rows, as D28 = SUM(D6:D26) in the original); any beyond are summed on row 26.
  const shown = lines.length > 21 ? [...lines.slice(0, 20), { amount: lines.slice(20).reduce((t, l) => t + l.amount, 0), text: L("st.moreLines", { n: lines.length - 20 }), ref: blank }] : lines;
  const cells: Array<{ ref: string; cell: Cell; bold?: boolean; box?: boolean }> = [
    ...head(true),
    { ref: "D4", cell: L("st.counterColon"), bold: true }, { ref: "E4", cell: count ? userText(count.counter.name) : blank },
    { ref: "F4", cell: L("st.shiftColon"), bold: true }, { ref: "G4", cell: L("st.cashierColon"), bold: true },
    { ref: "H4", cell: record.data.cashier ? userText(record.data.cashier.name) : blank },
    { ref: "E5", cell: L("st.descriptionHead"), bold: true, box: true }, { ref: "F5", cell: L("st.permit"), bold: true, box: true },
    { ref: "G5", cell: L("st.denomination"), bold: true, box: true }, { ref: "H5", cell: L("st.quantity"), bold: true, box: true },
    { ref: "I5", cell: L("st.value"), bold: true, box: true },
    ...shown.flatMap((l, i) => [
      { ref: `D${6 + i}`, cell: money(l.amount), box: true }, { ref: `E${6 + i}`, cell: l.text, box: true }, { ref: `F${6 + i}`, cell: l.ref, box: true },
    ]),
  ];
  if (count) {
    STATEMENT_FACES.forEach((face, i) => {
      const q = count.quantities[String(face)];
      cells.push({ ref: `G${6 + i}`, cell: money(face), box: true }, { ref: `H${6 + i}`, cell: int(q === undefined ? null : Number(q)), box: true },
        { ref: `I${6 + i}`, cell: money(q === undefined ? null : face * Number(q)), box: true });
    });
    const small = Object.entries(count.quantities).filter(([face]) => Number(face) < 100).reduce((t, [face, q]) => t + Number(face) * Number(q), 0);
    cells.push({ ref: "G14", cell: L("st.smallCoins"), box: true }, { ref: "I14", cell: money(small || null), box: true });
  } else {
    cells.push({ ref: "G6", cell: L("common.notCounted") });
  }
  cells.push(
    { ref: "G15", cell: L("st.countedCash"), bold: true, box: true }, { ref: "I15", cell: money(count?.total ?? null), bold: true, box: true },
    { ref: "G17", cell: L("st.variance"), bold: true, box: true }, { ref: "I17", cell: money(s.variance), bold: true, box: true },
    { ref: "G20", cell: L("st.card"), bold: true, box: true }, { ref: "I20", cell: money(record.data.card ?? null), box: true },
    { ref: "G21", cell: L("st.expensesCol"), bold: true, box: true }, { ref: "I21", cell: money(s.expenses + s.remittances), box: true },
    { ref: "G23", cell: L("st.statementTotal"), bold: true, box: true }, { ref: "I23", cell: money(s.statementTotal), box: true },
    { ref: "G25", cell: L("st.systemRevenueOriginal"), bold: true, box: true }, { ref: "I25", cell: money(record.data.sales ?? null), box: true },
    { ref: "D28", cell: money(lines.reduce((t, l) => t + l.amount, 0)), bold: true, box: true }, { ref: "E28", cell: L("st.totalExpenses"), bold: true, box: true },
    { ref: "E32", cell: L("st.managerSignature"), bold: true }, { ref: "H32", cell: L("st.cashierSignature"), bold: true },
  );
  const laterRemittance = count ? remittances.filter((e) => e.local > count.local).reduce((t, e) => t + e.amount, 0) : null;
  const expensesAtCount = count && s.statementTotal !== null && record.data.card != null ? s.statementTotal - count.total - record.data.card : null;
  const blocks: SheetModel["blocks"] = [
    { kind: "grid", rows: 33, cells },
    { kind: "title", cells: [L("st.appDetails")] },
    { kind: "kv", rows: [
      [L("common.state"), L(stateKey(row, day, today, input.includeDrafts))],
      ...peopleRows(record),
      [L("st.expensesAtCount"), money(expensesAtCount)],
      [L("st.expected"), money(s.expected)],
      [L("st.laterRemittance"), money(laterRemittance === 0 ? null : laterRemittance)],
      // Abdo's cash rule: the drawer floats are the next day's opening; the rest waits for the bank.
      ...(s.floatTotal != null ? [
        [L("st.drawer1"), money(s.drawer1)],
        [L("st.drawer2"), money(s.drawer2)],
        [L("st.floatTotal"), money(s.floatTotal)],
        [L("st.pendingDeposit"), money(s.pendingDeposit)],
      ] : []),
    ] },
  ];
  return { key: day, name: { t: "text", v: dayTab(day) }, landscape: false, widths, blocks };
}

function selectedDays(input: DailyInput): string[] {
  if (input.period.mode === "day") return [input.period.date];
  return input.report.days.filter((d) => isIncluded(d.state, input.includeDrafts)).map((d) => d.date);
}

export function buildDailyStatement(input: DailyInput): WorkbookModel {
  const byDate = new Map(input.report.days.map((d) => [d.date, d]));
  const sheets: SheetModel[] = [];
  if (input.period.mode === "month") {
    const today = input.report.branch.today;
    const rows: Row[] = daysInMonth(input.period.month).map((day) => {
      const row = byDate.get(day);
      const shown = row && isIncluded(row.state, input.includeDrafts);
      return {
        cells: [date(day), L(weekdayKey(day)), L(stateKey(row, day, today, input.includeDrafts)), money(shown ? row.sales : null),
          money(shown ? row.card : null), money(shown ? row.summary.expenses : null), money(shown ? row.summary.statementTotal : null),
          money(shown ? row.summary.variance : null)],
        style: shown ? draftStyle(row.state) : "muted",
      };
    });
    sheets.push({
      key: "index", name: L("st.index"), landscape: true, widths: [12, 11, 20, 15, 14, 14, 15, 14],
      blocks: [
        { kind: "title", size: "large", cells: [titleCell("st.title", input)] },
        { kind: "title", cells: [branchName(input)] },
        { kind: "table", main: true, header: [L("st.date"), L("common.day"), L("common.state"), L("st.systemRevenue"), L("st.card"),
          L("st.totalExpenses"), L("st.statementTotal"), L("st.variance")], fields: ["ST-01", null, null, "ST-07", "ST-05", "ST-03", "ST-06", "ST-08"], rows },
      ],
    });
  }
  const days = selectedDays(input).map((day) => statementSheet(input, day, input.details[day], byDate.get(day)));
  sheets.splice(0, 0, ...days);
  return { family: "daily_statement", draft: input.includeDrafts, sheets,
    fields: ["ST-01", "ST-02", "ST-03", "ST-04", "ST-05", "ST-06", "ST-07", "ST-08", "ST-09"] };
}

// ------------------------------------------------------------------ Yawmeya (LG)

function ledgerRows(record: OperatingDay, ledger: "cash" | "custody"): Row[] {
  const s = record.summary;
  const entries = activeEntries(record).filter((e) => (ledger === "cash"
    ? ["cash_receipt", "cash_expense", "remittance"] : ["custody_receipt", "custody_expense"]).includes(e.kind));
  const inbound = (e: CashEntry) => e.kind === "cash_receipt" || e.kind === "custody_receipt";
  const rows: Row[] = [{ cells: [blank, blank, L("lg.opening"), money(ledger === "cash" ? s.openingCash : s.openingCustody), blank, blank], style: "section" }];
  let totalIn = 0;
  let totalOut = 0;
  if (ledger === "cash" && record.data.posCash != null) {
    rows.push({ cells: [blank, blank, L("lg.posCashLine"), money(record.data.posCash), blank, blank] });
    totalIn += record.data.posCash;
  }
  for (const e of entries) {
    const isIn = inbound(e);
    if (isIn) totalIn += e.amount; else totalOut += e.amount;
    rows.push({ cells: [local(e.local), userText(e.account), e.kind === "remittance" ? L("lg.remittance") : userText(e.note),
      money(isIn ? e.amount : null), money(isIn ? null : e.amount), userText(e.reference)] });
  }
  rows.push({ cells: [blank, blank, L("lg.totals"), money(totalIn), money(totalOut), blank], style: "total" });
  rows.push({ cells: [blank, blank, L("lg.closing"), money(ledger === "cash" ? s.closingCash : s.closingCustody), blank, blank], style: "section" });
  return rows;
}

function resultCell(record: OperatingDay): Cell {
  const v = record.summary.variance;
  if (!record.data.count || v === null) return L("common.notCounted");
  if (v === 0) return L("lg.match");
  const amount = (Math.abs(v) / 100).toFixed(2);
  return L(v > 0 ? "lg.over" : "lg.short", { amount });
}

type GridCell = { ref: string; cell: Cell; bold?: boolean; box?: boolean };

/** Faces in the count block K10:M18 of Abdo's Yawmeya, largest first; smaller coins are summed on row 19. */
const LEDGER_FACES = [20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50];

/**
 * One business day in the layout of Abdo's «يومية» (sheet `2` of the November workbook). Cash part: branch C4,
 * date G4, weekday G6, headers row 8, shift labels D9:D15, morning E12, evening E16, «إجمالي المبيعات» E17,
 * «عهدة مشتريات» F19 (everything paid out of the drawer, deposit included, passed to purchasing custody as the
 * workbook does it — D-2 is still open), «VISA» F20, other cash receipts from row 22, totals row 41 and
 * «رصيد أمس / الوارد / المنصرف / رصيد اليوم» E42:E45. Count block K8:Q20 with the result in O14; cancellations
 * I24:Q24 (no customer contact columns, by decision). Custody part from row 51: E56 the amount passed in, each
 * expense and the bank deposit as a line from row 57, totals row 86 and balances E87:E90. Values only.
 * «رصيد اليوم» is the application's book balance (the current D-1 rule); the over/short stays out of the totals.
 */
function ledgerSheet(input: DailyInput, day: string, record: OperatingDay | undefined, row: DayRow | undefined): SheetModel {
  const today = input.report.branch.today;
  const widths = [2, 14, 20, 36, 16, 16, 30, 12, 14, 12, 10, 10, 12, 14, 14, 16, 18];
  const head: GridCell[] = [
    { ref: "B4", cell: L("lg.branchHead"), bold: true }, { ref: "C4", cell: branchName(input) },
    { ref: "D4", cell: L("lg.settlement"), bold: true }, { ref: "D5", cell: L("lg.cashLedger"), bold: true },
    { ref: "F4", cell: L("common.date"), bold: true }, { ref: "G4", cell: date(day) },
    { ref: "F6", cell: L("common.day"), bold: true }, { ref: "G6", cell: L(weekdayKey(day)) },
  ];
  const appDetails: Array<Array<Cell>> = [
    [L("common.state"), L(stateKey(row, day, today, input.includeDrafts))],
    ...(record ? [[L("common.revision"), int(effectiveRevision(record))]] : []),
  ];
  if (!record || !row || !isIncluded(row.state, input.includeDrafts)) {
    return { key: day, name: { t: "text", v: dayTab(day) }, landscape: true, widths, blocks: [
      { kind: "grid", rows: 7, cells: head }, { kind: "kv", rows: appDetails }, { kind: "title", cells: [L("st.notIncluded")] }] };
  }
  const d = record.data;
  const s = record.summary;
  const entries = activeEntries(record);
  const paidOut = entries.filter((e) => e.kind === "cash_expense" || e.kind === "remittance");
  const receipts = entries.filter((e) => e.kind === "cash_receipt");
  const custody = entries.filter((e) => e.kind === "custody_receipt" || e.kind === "custody_expense");
  const passed = paidOut.reduce((t, e) => t + e.amount, 0);
  const cells: GridCell[] = [
    ...head,
    { ref: "B6", cell: L("lg.entryNo"), bold: true }, { ref: "C6", cell: int(effectiveRevision(record)) },
    ...(["lg.account", "lg.description", "lg.in", "lg.out", "lg.cashierName"] as LabelKey[]).map((k, i) => ({ ref: `${"BCEFG"[i]}8`, cell: L(k), bold: true, box: true })),
    { ref: "D9", cell: L("lg.morningShift", { n: 1 }) }, { ref: "D10", cell: L("lg.morningShift", { n: 2 }) }, { ref: "D11", cell: L("lg.morningShift", { n: 3 }) },
    { ref: "C12", cell: L("lg.morning"), bold: true }, { ref: "E12", cell: money(d.morning ?? null), box: true },
    { ref: "D13", cell: L("lg.eveningShift", { n: 1 }) }, { ref: "D14", cell: L("lg.eveningShift", { n: 2 }) }, { ref: "D15", cell: L("lg.eveningShift", { n: 3 }) },
    { ref: "C16", cell: L("lg.evening"), bold: true }, { ref: "E16", cell: money(d.evening ?? null), box: true },
    { ref: "G9", cell: d.cashier ? userText(d.cashier.name) : blank },
    { ref: "D17", cell: L("lg.salesTotal"), bold: true }, { ref: "E17", cell: money(d.sales ?? null), box: true },
    { ref: "D18", cell: L("lg.adminDeposit") },
    { ref: "D19", cell: L("lg.custodyLedger") }, { ref: "F19", cell: money(passed || null), box: true },
    { ref: "D20", cell: L("lg.card") }, { ref: "F20", cell: money(d.card ?? null), box: true },
    { ref: "D21", cell: L("lg.overCash") }, { ref: "G21", cell: s.variance === null ? blank : L("lg.varianceNote", { amount: (s.variance / 100).toFixed(2) }) },
  ];
  // Other cash receipts, rows 22–40 (the last row sums any beyond).
  const fit = <T extends { amount: number }>(list: T[], slots: number) => (list.length > slots
    ? { shown: list.slice(0, slots - 1), rest: list.slice(slots - 1) } : { shown: list, rest: [] as T[] });
  const r = fit(receipts, 19);
  r.shown.forEach((e, i) => cells.push({ ref: `B${22 + i}`, cell: userText(e.account) }, { ref: `D${22 + i}`, cell: userText(e.note) },
    { ref: `E${22 + i}`, cell: money(e.amount) }, { ref: `G${22 + i}`, cell: userText(e.reference) }));
  if (r.rest.length) cells.push({ ref: "D40", cell: L("st.moreLines", { n: r.rest.length }) }, { ref: "E40", cell: money(r.rest.reduce((t, e) => t + e.amount, 0)) });
  const cashIn = (d.sales ?? 0) + receipts.reduce((t, e) => t + e.amount, 0);
  const cashOut = passed + (d.card ?? 0);
  cells.push(
    { ref: "C41", cell: L("lg.totalHead"), bold: true }, { ref: "E41", cell: money(cashIn), bold: true, box: true }, { ref: "F41", cell: money(cashOut), bold: true, box: true },
    { ref: "B43", cell: L("lg.signatures") },
    { ref: "D42", cell: L("lg.opening"), bold: true }, { ref: "E42", cell: money(s.openingCash), box: true },
    { ref: "D43", cell: L("lg.in"), bold: true }, { ref: "E43", cell: money(cashIn), box: true },
    { ref: "D44", cell: L("lg.out"), bold: true }, { ref: "E44", cell: money(cashOut), box: true },
    { ref: "D45", cell: L("lg.closing"), bold: true }, { ref: "E45", cell: money(s.closingCash), bold: true, box: true },
  );
  // Count block.
  const count = d.count;
  cells.push(
    { ref: "M4", cell: L("lg.count"), bold: true }, { ref: "M5", cell: L("lg.cashLedger"), bold: true },
    { ref: "K8", cell: L("lg.counterColon"), bold: true }, { ref: "L8", cell: count ? userText(count.counter.name) : blank },
    { ref: "M8", cell: L("lg.roleColon"), bold: true }, { ref: "N8", cell: count ? L(`role.${count.counter.role}` as LabelKey) : blank },
    { ref: "P8", cell: L("lg.cashierColon"), bold: true }, { ref: "Q8", cell: d.cashier ? userText(d.cashier.name) : blank },
    { ref: "K9", cell: L("st.quantity"), bold: true, box: true }, { ref: "L9", cell: L("st.denomination"), bold: true, box: true }, { ref: "M9", cell: L("st.value"), bold: true, box: true },
  );
  if (count) {
    LEDGER_FACES.forEach((face, i) => {
      const q = count.quantities[String(face)];
      cells.push({ ref: `K${10 + i}`, cell: int(q === undefined ? null : Number(q)), box: true }, { ref: `L${10 + i}`, cell: money(face), box: true },
        { ref: `M${10 + i}`, cell: money(q === undefined ? null : face * Number(q)), box: true });
    });
    const small = Object.entries(count.quantities).filter(([face]) => Number(face) < 50).reduce((t, [face, q]) => t + Number(face) * Number(q), 0);
    cells.push({ ref: "L19", cell: L("lg.smallerCoins"), box: true }, { ref: "M19", cell: money(small || null), box: true });
  }
  cells.push(
    { ref: "K20", cell: L("lg.totalHead"), bold: true, box: true }, { ref: "M20", cell: money(count?.total ?? null), bold: true, box: true },
    { ref: "O12", cell: L("lg.foundOnCount"), bold: true }, { ref: "O14", cell: resultCell(record), bold: true },
    { ref: "O16", cell: L("lg.cashierSignature"), bold: true }, { ref: "Q16", cell: L("lg.counterSignature"), bold: true },
    { ref: "O19", cell: L("lg.notesColon"), bold: true },
  );
  // Cancellations (customer contact columns R:S of the original are not kept).
  const cancellations = d.cancellations.filter((c) => !c.reversedBy);
  cells.push({ ref: "N23", cell: L("lg.cancellationsReport"), bold: true });
  (["common.branch", "common.date", "lg.orderStart", "lg.cancelTime", "lg.oldOrder", "lg.oldValue", "lg.newOrder", "lg.newValue", "lg.reason"] as LabelKey[])
    .forEach((k, i) => cells.push({ ref: `${"IJKLMNOPQ"[i]}24`, cell: L(k === "common.branch" ? "lg.branchHead" : k === "common.date" ? "common.date" : k), bold: true, box: true }));
  const shownCancellations = cancellations.slice(0, 26);
  shownCancellations.forEach((c, i) => {
    const n = 25 + i;
    cells.push({ ref: `I${n}`, cell: branchName(input) }, { ref: `J${n}`, cell: date(day) }, { ref: `K${n}`, cell: local(c.originalLocal) },
      { ref: `L${n}`, cell: local(c.local) }, { ref: `M${n}`, cell: userText(c.original) }, { ref: `N${n}`, cell: money(c.originalAmount) },
      { ref: `O${n}`, cell: userText(c.replacement) }, { ref: `P${n}`, cell: money(c.replacementAmount) }, { ref: `Q${n}`, cell: userText(c.note) });
  });
  // Custody part.
  cells.push(
    { ref: "D51", cell: L("lg.settlement"), bold: true }, { ref: "D52", cell: L("lg.purchases"), bold: true },
    { ref: "F51", cell: L("common.date"), bold: true }, { ref: "G51", cell: date(day) },
    { ref: "B53", cell: L("lg.entryNo"), bold: true }, { ref: "C53", cell: int(effectiveRevision(record)) },
    { ref: "F53", cell: L("common.day"), bold: true }, { ref: "G53", cell: L(weekdayKey(day)) },
    ...(["lg.account", "lg.description", "lg.in", "lg.out", "lg.notes"] as LabelKey[]).map((k, i) => ({ ref: `${"BCEFG"[i]}55`, cell: L(k), bold: true, box: true })),
    { ref: "D56", cell: L("lg.custodyLedger") }, { ref: "E56", cell: money(passed || null), box: true },
  );
  const lines = [
    ...paidOut.map((e) => ({ amount: e.amount, inbound: false, account: userText(e.account), text: e.kind === "remittance" ? L("lg.remittance") : userText(e.note), ref: userText(e.reference) })),
    ...custody.map((e) => ({ amount: e.amount, inbound: e.kind === "custody_receipt", account: userText(e.account), text: userText(e.note), ref: userText(e.reference) })),
  ];
  const c = fit(lines, 29);
  c.shown.forEach((l, i) => cells.push({ ref: `B${57 + i}`, cell: l.account }, { ref: `D${57 + i}`, cell: l.text },
    { ref: `${l.inbound ? "E" : "F"}${57 + i}`, cell: money(l.amount), box: true }, { ref: `G${57 + i}`, cell: l.ref }));
  if (c.rest.length) {
    const net = c.rest.reduce((t, l) => t + (l.inbound ? 0 : l.amount), 0);
    const inbound = c.rest.reduce((t, l) => t + (l.inbound ? l.amount : 0), 0);
    cells.push({ ref: "D85", cell: L("st.moreLines", { n: c.rest.length }) }, { ref: "E85", cell: money(inbound || null) }, { ref: "F85", cell: money(net || null) });
  }
  const custodyIn = passed + s.custodyReceipts;
  const custodyOut = passed + s.custodyExpenses;
  cells.push(
    { ref: "C86", cell: L("lg.totalHead"), bold: true }, { ref: "E86", cell: money(custodyIn), bold: true, box: true }, { ref: "F86", cell: money(custodyOut), bold: true, box: true },
    { ref: "D87", cell: L("lg.opening"), bold: true }, { ref: "E87", cell: money(s.openingCustody), box: true },
    { ref: "D88", cell: L("lg.in"), bold: true }, { ref: "E88", cell: money(custodyIn), box: true },
    { ref: "D89", cell: L("lg.out"), bold: true }, { ref: "E89", cell: money(custodyOut), box: true },
    { ref: "D90", cell: L("lg.closing"), bold: true }, { ref: "E90", cell: money(s.closingCustody), bold: true, box: true },
  );
  // What is physically left after the count: the counted cash, plus receipts and minus payments made after it (as «يوم العمل» shows it).
  const physicalAfter = count ? entries.filter((e) => e.local > count.local && e.kind !== "custody_receipt" && e.kind !== "custody_expense")
    .reduce((t, e) => t + (e.kind === "cash_receipt" ? e.amount : -e.amount), count.total) : null;
  appDetails.push(
    [L("lg.posCash"), money(d.posCash ?? null)],
    [L("st.expected"), money(s.expected)],
    [L("st.variance"), money(s.variance)],
    [L("lg.physicalAfter"), money(physicalAfter)],
    [L("lg.bookRule"), money(s.closingCash)],
    ...peopleRows(record),
  );
  return { key: day, name: { t: "text", v: dayTab(day) }, landscape: true, widths, blocks: [
    { kind: "grid", rows: 91, cells },
    { kind: "title", cells: [L("st.appDetails")] },
    { kind: "kv", rows: appDetails },
  ] };
}

export function buildDailyLedger(input: DailyInput): WorkbookModel {
  const byDate = new Map(input.report.days.map((d) => [d.date, d]));
  const sheets: SheetModel[] = [];
  const days = selectedDays(input);
  if (input.period.mode === "month") {
    const month = input.period.month;
    const today = input.report.branch.today;
    // LG-10: one row per day of the month from the saved entries.
    const summaryRows: Row[] = daysInMonth(month).map((day) => {
      const row = byDate.get(day);
      const record = input.details[day];
      if (!row || !record || !isIncluded(row.state, input.includeDrafts)) {
        return { cells: [date(day), L(stateKey(row, day, today, input.includeDrafts)), blank, blank, blank, blank, blank, blank, blank, blank], style: "muted" };
      }
      const s = record.summary;
      const cancelled = record.data.cancellations.filter((c) => !c.reversedBy).reduce((t, c) => t + c.originalAmount, 0);
      return {
        cells: [date(day), L(`dayState.${row.state}` as LabelKey), money(s.openingCash), money((record.data.posCash ?? 0) + s.receipts),
          money(s.expenses + s.remittances), money(s.closingCash), money(s.custodyReceipts), money(s.custodyExpenses), money(s.closingCustody),
          money(cancelled)],
        style: draftStyle(row.state),
      };
    });
    // LG-11: totals by account (as recorded on each entry) and ledger.
    const accounts = new Map<string, { ledger: "cash" | "custody"; account: string | null; n: number; inbound: number; outbound: number }>();
    for (const day of days) {
      const record = input.details[day];
      if (!record) continue;
      for (const e of activeEntries(record)) {
        const ledger = e.kind.startsWith("custody") ? "custody" : "cash";
        const key = `${ledger}|${e.account ?? ""}|${e.kind === "remittance" ? "remittance" : ""}`;
        const item = accounts.get(key) ?? { ledger, account: e.kind === "remittance" && !e.account ? null : e.account, n: 0, inbound: 0, outbound: 0 };
        item.n += 1;
        if (e.kind === "cash_receipt" || e.kind === "custody_receipt") item.inbound += e.amount; else item.outbound += e.amount;
        accounts.set(key, item);
      }
    }
    const accountRows: Row[] = [...accounts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, a]) => ({
      cells: [L(a.ledger === "cash" ? "lg.ledgerCash" : "lg.ledgerCustody"),
        a.account ? userText(a.account) : key.endsWith("|remittance") ? L("lg.remittance") : L("lg.noAccount"),
        int(a.n), money(a.inbound || null), money(a.outbound || null)],
    }));
    if (accountRows.length === 0) accountRows.push({ cells: [L("common.nothingRecorded"), blank, blank, blank, blank], style: "muted" });
    sheets.push({
      key: "summary", name: L("lg.summarySheet"), landscape: true, widths: [12, 18, 15, 14, 14, 15, 14, 14, 15, 15],
      blocks: [
        { kind: "title", size: "large", cells: [L("lg.summaryTitle", { month })] },
        { kind: "title", cells: [branchName(input)] },
        { kind: "table", main: true, header: [L("common.date"), L("common.state"), L("lg.openingCash"), L("lg.cashIn"), L("lg.cashOut"),
          L("lg.closingCash"), L("lg.custodyIn"), L("lg.custodyOut"), L("lg.closingCustody"), L("lg.cancelledValue")],
          fields: ["LG-10", null, "LG-06", "LG-10", "LG-10", "LG-06", "LG-07", "LG-07", "LG-07", "LG-10"], rows: summaryRows },
        { kind: "gap" },
        { kind: "title", cells: [L("lg.carryRule")] },
      ],
    }, {
      key: "accounts", name: L("lg.accountsSheet"), landscape: false, widths: [14, 34, 12, 15, 15],
      blocks: [
        { kind: "title", size: "large", cells: [L("lg.accountsTitle", { month })] },
        { kind: "table", main: true, header: [L("lg.ledger"), L("lg.account"), L("lg.entries"), L("lg.in"), L("lg.out")],
          fields: [null, "LG-11", "LG-11", "LG-11", "LG-11"], rows: accountRows },
      ],
    });
  }
  // Day tabs first («1», «2», …) as in the original workbook; the month summaries follow.
  sheets.splice(0, 0, ...days.map((day) => ledgerSheet(input, day, input.details[day], byDate.get(day))));
  return { family: "daily_ledger", draft: input.includeDrafts, sheets,
    fields: ["LG-01", "LG-02", "LG-03", "LG-04", "LG-05", "LG-06", "LG-07", "LG-08", "LG-09", ...(input.period.mode === "month" ? ["LG-10", "LG-11"] : [])] };
}
