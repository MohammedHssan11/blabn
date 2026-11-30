import type { Metadata } from "next";
import Link from "next/link";
import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { isLocale } from "@/i18n/config";
import { createTranslator, type MessageKey } from "@/i18n/dictionary";
import { formatBusinessDate, formatMad } from "@/i18n/format";
import { isBusinessDate } from "@/lib/dates";
import { toDecimalString } from "@/lib/money";
import { first, type SearchParams } from "@/lib/search-params";
import { createUserClient } from "@/lib/supabase/server";
import { ResultMessages } from "@/components/Messages";
import { OPERATING_BRANCH_CODE } from "@/modules/access/catalog";
import { requireAccess } from "@/modules/access/guard";
import { holds } from "@/modules/access/session";
import { readOperatingReport } from "@/modules/closing/operations";
import { saveMixSectionAction } from "@/modules/day/actions";
import { MixSectionForm, type MixRow } from "@/modules/day/MixSectionForm";
import { readProductMix, type ProductMix } from "@/modules/inventory/stock";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  return { title: isLocale(locale) ? createTranslator(locale)("day.step.product_mix.title") : undefined };
}

/** The sections of the Maarif Product Mix paper, in printed order (Foodics, 7 November 2026). Used only
 *  when no earlier report exists to copy the order and the active items from. */
const PAPER_SECTIONS = ["دنيا الارز", "دنيا الاضافات", "دنيا الايس", "دنيا البمبوظه", "دنيا السلانكاتيه", "دنيا القشطوطه", "دنيا الكشري", "دنيا الكيك"];

async function previousMix(date: string): Promise<ProductMix | null> {
  const db = await createUserClient();
  const { data } = await db.from("product_mix_reports").select("business_date, branches!inner(code)")
    .eq("branches.code", OPERATING_BRANCH_CODE).lt("business_date", date).order("business_date", { ascending: false }).limit(1);
  const prev = (data ?? [])[0] as { business_date: string } | undefined;
  return prev ? readProductMix(prev.business_date) : null;
}

async function soldNames(): Promise<string[]> {
  const db = await createUserClient();
  const [{ data: labels }, { data: items }] = await Promise.all([
    db.from("catalog_source_labels").select("label").eq("source_system", "foodics").neq("status", "rejected").limit(2000),
    db.from("catalog_items").select("name_ar").eq("kind", "sold").eq("status", "active").limit(2000),
  ]);
  return [...new Set([...(labels ?? []).map((l) => String(l.label)), ...(items ?? []).map((i) => String(i.name_ar))])].sort((a, b) => a.localeCompare(b, "ar"));
}

/**
 * Step 2 of «يوم العمل»: the Product Mix paper, one section at a time, in printed order. A section is
 * saved as a whole (app_product_mix_save_section): its lines replace what was saved for it before.
 * Reconciliation (sections = lines = net sales = the cashier's net sales), mapping and posting stay
 * the Phase 6 rules; the detailed page keeps posting and locking.
 */
export default async function ProductMixPaperPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<SearchParams> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const sp = await searchParams;
  const candidate = first(sp.date);
  const path = `/${locale}/day/product-mix`;
  const access = await requireAccess({ locale, path, require: { permission: "inventory.view", branch: OPERATING_BRANCH_CODE } });
  const t = createTranslator(locale);
  const op = await readOperatingReport(isBusinessDate(candidate) ? candidate : null, null);
  const date = isBusinessDate(candidate) ? candidate : op.branch.today;
  const [mix, prev, names, close] = await Promise.all([
    readProductMix(date), previousMix(date), soldNames(),
    isBusinessDate(candidate) ? Promise.resolve(op) : readOperatingReport(date, null),
  ]);
  const report = mix.report;
  const canEdit = holds(access, "inventory.consume", OPERATING_BRANCH_CODE) && (!report || report.state === "draft") && date <= op.branch.today;
  const closeSales = close.day?.data.sales ?? null;
  const rec = mix.reconciliation;
  const savedSections = mix.sections ?? [];
  const templateSections = (prev?.sections ?? []).length ? (prev?.sections ?? []).map((s) => s.label) : PAPER_SECTIONS;
  const order = [...savedSections.map((s) => s.label), ...templateSections.filter((l) => !savedSections.some((s) => s.label.trim() === l.trim()))];
  const mad = (v: number) => toDecimalString(v);
  const local = date === op.branch.today ? op.branch.local : `${date}T23:30`;
  const hiddenBase = (extra: Record<string, string>) => ({
    locale, date, request: randomUUID(), version: report ? String(report.version) : "",
    net_sales: report ? "" : closeSales == null ? "" : mad(closeSales), local, ...extra,
  });
  const text = {
    name: t("day.mix.name"), quantity: t("day.mix.quantity"), amount: t("day.mix.amount"), total: t("day.mix.total"),
    sum: t("day.mix.sum"), printed: t("day.mix.printed"), differs: t("day.mix.differs"), matches: t("day.mix.matches"),
    addRow: t("day.mix.addRow"), save: t("day.mix.saveSection"), remove: t("day.mix.removeRow"), blankHint: t("day.mix.blankHint"),
  };

  return (
    <div className="task-page" data-task="product-mix">
      <nav className="crumbs" aria-label={t("day.title")}><Link href={`/${locale}?date=${date}`}>← {t("day.title")}</Link></nav>
      <header className="task-header">
        <h1>{t("day.step.product_mix.title")}</h1>
        <p className="day-date"><strong>{formatBusinessDate(date, locale)}</strong>
          {report ? <span className={`badge ${report.state === "locked" ? "ok" : ""}`}>{t(`stock.mix.state.${report.state}` as MessageKey)}</span> : null}</p>
        <p className="lead">{t("day.mix.intro")}</p>
      </header>
      <ResultMessages t={t} error={first(sp.error)} notice={first(sp.notice)} />

      <section className={`card mix-summary ${rec?.ok ? "ok" : ""}`} data-section="mix-summary" data-reconciled={String(rec?.ok ?? false)}>
        <dl className="cash-lines three">
          <div><dt>{t("day.mix.closeSales")}</dt><dd className="num" dir="ltr">{closeSales == null ? "—" : formatMad(closeSales, locale)}</dd></div>
          <div><dt>{t("day.mix.sectionsTotal")}</dt><dd className="num" dir="ltr">{rec ? formatMad(rec.sections_total, locale) : "—"}</dd></div>
          <div><dt>{t("day.mix.linesTotal")}</dt><dd className="num" dir="ltr">{rec ? formatMad(rec.lines_total, locale) : "—"}</dd></div>
        </dl>
        {closeSales == null ? <p className="notice warn">{t("day.mix.needCashier")} <Link href={`/${locale}/day/cashier?date=${date}`}>{t("day.step.cashier.title")}</Link></p> : null}
        {rec && !rec.ok ? <p className="legend">{t("day.mix.notYet", { n: rec.problems.length })}</p> : rec?.ok ? <p className="legend">{t("day.mix.reconciled")}</p> : null}
        <p><Link href={`/${locale}/inventory/product-mix?date=${date}`}>{t("day.mix.details")}</Link></p>
      </section>

      <datalist id="sold-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
      <div className="mix-sections">
        {order.map((label) => {
          const saved = savedSections.find((s) => s.label.trim() === label.trim());
          const rows: MixRow[] = saved
            ? saved.lines.map((l) => ({ label: l.label, quantity: l.quantity, amount: mad(l.amount) }))
            : (prev?.sections ?? []).find((s) => s.label.trim() === label.trim())?.lines.map((l) => ({ label: l.label, quantity: "", amount: "" })) ?? [];
          const blocked = saved ? saved.lines.filter((l) => !l.posted && l.check?.status === "blocked").length : 0;
          return canEdit ? (
            <div key={label} className="mix-section-wrap" id={`section-${encodeURIComponent(label)}`}>
              <MixSectionForm action={saveMixSectionAction} hidden={hiddenBase({})} label={label} rows={rows}
                printedTotal={saved ? mad(saved.total) : ""} datalistId="sold-names" text={text} locale={locale} saved={!!saved} />
              {saved ? <p className="legend" data-section-saved>{t("day.mix.savedLines", { n: saved.lines.length })}{blocked ? ` · ${t("day.mix.blocked", { n: blocked })}` : ""}</p> : null}
            </div>
          ) : saved ? (
            <section key={label} className="card" data-mix-section={label}>
              <h3 dir="auto">{label} · {formatMad(saved.total, locale)}</h3>
              <p className="legend">{t("day.mix.savedLines", { n: saved.lines.length })}</p>
            </section>
          ) : null;
        })}
      </div>
      {canEdit ? <details className="card"><summary>{t("day.mix.otherSection")}</summary>
        <MixSectionForm action={saveMixSectionAction} hidden={hiddenBase({})} label={t("day.mix.newSectionLabel")} rows={[]} printedTotal="" datalistId="sold-names" text={text} locale={locale} saved={false} editableLabel />
      </details> : null}
      <p className="task-next"><Link href={`/${locale}/cash-count?date=${date}`}>{t("day.step.cash_count.title")} ←</Link></p>
    </div>
  );
}
