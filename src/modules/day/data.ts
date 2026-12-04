import "server-only";
import { createUserClient } from "@/lib/supabase/server";
import { OPERATING_BRANCH_CODE } from "@/modules/access/catalog";
import { holds, type ActiveAccess } from "@/modules/access/session";
import { readOpening, readOperatingReport, type OpeningDrawers, type OperatingReport } from "@/modules/closing/operations";
import { readGoLive, type GoLive } from "@/modules/golive/data";
import { readProductMix, readStockDay, type ProductMix, type StockDay } from "@/modules/inventory/stock";
import type { Reference, ReferenceSource } from "./steps";

export interface DayData {
  date: string;
  report: OperatingReport;
  /** The morning's opening cash per drawer and in total (null when it cannot be read). */
  opening: OpeningDrawers | null;
  goLive: GoLive | null;
  mix: ProductMix | null;
  stock: StockDay | null;
  references: Reference[];
  openEarlier: string[];
}

const SOURCES: ReferenceSource[] = ["daily_sales", "statement", "ledger"];

export async function readReferences(date: string): Promise<Reference[]> {
  const db = await createUserClient();
  const { data, error } = await db.from("operating_day_references")
    .select("source, sales, orders, card, deposit, expenses, location, note, revision, branches!inner(code)")
    .eq("business_date", date).eq("branches.code", OPERATING_BRANCH_CODE);
  if (error) throw new Error(`reference figures unavailable (${error.code})`);
  const rows = (data ?? []) as unknown as Array<Reference>;
  return SOURCES.flatMap((s) => rows.filter((r) => r.source === s).map((r) => ({
    source: r.source, sales: r.sales, orders: r.orders, card: r.card, deposit: r.deposit, expenses: r.expenses,
    location: r.location, note: r.note, revision: r.revision,
  })));
}

/** Everything the «يوم العمل» page shows for one business date, read as the signed-in person. */
export async function readDay(access: ActiveAccess, date: string | null): Promise<DayData> {
  const first = await readOperatingReport(date, date ? date.slice(0, 7) : null);
  const businessDate = date ?? first.branch.today;
  const report = date ? first : await readOperatingReport(businessDate, businessDate.slice(0, 7));
  const canStock = holds(access, "inventory.view", OPERATING_BRANCH_CODE);
  const [goLive, mix, stock, references, opening] = await Promise.all([
    readGoLive(),
    canStock ? readProductMix(businessDate).catch(() => null) : null,
    canStock ? readStockDay(businessDate).catch(() => null) : null,
    readReferences(businessDate),
    readOpening(businessDate).catch(() => null),
  ]);
  const openEarlier = report.days.filter((d) => d.date < businessDate && (d.state === "draft" || d.state === "awaiting_review")).map((d) => d.date);
  return { date: businessDate, report, opening, goLive, mix, stock, references, openEarlier };
}
