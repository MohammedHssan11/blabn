import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isLocale } from "@/i18n/config";
import { createTranslator } from "@/i18n/dictionary";
import { formatBusinessDate, formatEventDateTime, formatMad } from "@/i18n/format";
import { toDecimalString } from "@/lib/money";
import { first, type SearchParams } from "@/lib/search-params";
import { ResultMessages } from "@/components/Messages";
import { requireAccess } from "@/modules/access/guard";
import { saveGoLiveAction } from "@/modules/golive/actions";
import { readGoLive } from "@/modules/golive/data";
import { GoLiveBanner } from "@/modules/golive/ui";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  return { title: isLocale(locale) ? createTranslator(locale)("goLive.title") : undefined };
}

/**
 * Phase 11 handover: the first live business date of Maarif and the reviewed opening cash and
 * purchasing-custody balances (System Admin). Editable until the first live day is saved, then
 * read-only. Opening stock and outstanding purchase orders are entered on their own pages on the
 * first live date (see the cutover runbook in docs/phase11).
 */
export default async function GoLivePage({ params, searchParams }: {
  params: Promise<{ locale: string }>; searchParams: Promise<SearchParams>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const sp = await searchParams;
  const path = `/${locale}/admin/go-live`;
  await requireAccess({ locale, path, require: { permission: "admin.config.manage" } });
  const t = createTranslator(locale);
  const goLive = await readGoLive();
  if (!goLive) notFound();
  const money = (v: number | null) => (v === null ? "" : toDecimalString(v));

  return (
    <>
      <h1>{t("goLive.title")}</h1>
      <p className="lead">{t("goLive.intro")}</p>
      <ResultMessages t={t} error={first(sp.error)} notice={first(sp.notice)} />
      <GoLiveBanner goLive={goLive} locale={locale} t={t} balances />

      {goLive.locked ? (
        <section className="card stack" data-section="go-live-locked">
          <h2>{t("goLive.lockedTitle")}</h2>
          <p>{t("goLive.locked", { date: formatBusinessDate(goLive.firstDay, locale) })}</p>
        </section>
      ) : (
        <form action={saveGoLiveAction} className="card stack" data-form="go-live" aria-label={t("goLive.title")}>
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="revision" value={goLive.revision} />
          <label>{t("goLive.firstLiveDate")}
            <input type="date" name="first_live_date" required defaultValue={goLive.firstLiveDate ?? ""} />
          </label>
          <p className="legend">{t("goLive.firstLiveDateNote", { today: formatBusinessDate(goLive.today, locale) })}</p>
          <label>{t("goLive.openingDrawer1")}
            <input name="opening_drawer_1" inputMode="decimal" dir="ltr" required placeholder="500.00" defaultValue={money(goLive.openingDrawer1)} />
          </label>
          <label>{t("goLive.openingDrawer2")}
            <input name="opening_drawer_2" inputMode="decimal" dir="ltr" required placeholder="500.00" defaultValue={money(goLive.openingDrawer2)} />
          </label>
          <p className="legend">{t("goLive.drawersNote")}</p>
          <label>{t("goLive.openingCustody")}
            <input name="opening_custody" inputMode="decimal" dir="ltr" required defaultValue={money(goLive.openingCustody)} />
          </label>
          <p className="legend">{t("goLive.balancesNote")}</p>
          <label>{t("goLive.evidence")}
            <textarea name="evidence" required maxLength={500} rows={3} defaultValue={goLive.evidence ?? ""} />
          </label>
          <p className="legend">{t("goLive.evidenceNote")}</p>
          <div className="row-actions"><button type="submit">{t("common.save")}</button></div>
        </form>
      )}

      {goLive.configured ? (
        <section className="card stack" data-section="go-live-saved">
          <h2>{t("goLive.savedTitle")}</h2>
          <dl className="kv">
            <div><dt>{t("goLive.firstLiveDate")}</dt><dd data-value="first-live-date">{formatBusinessDate(goLive.firstLiveDate, locale)}</dd></div>
            {goLive.openingDrawer1 !== null ? <>
              <div><dt>{t("goLive.openingDrawer1")}</dt><dd data-value="opening-drawer-1">{formatMad(goLive.openingDrawer1, locale)}</dd></div>
              <div><dt>{t("goLive.openingDrawer2")}</dt><dd data-value="opening-drawer-2">{formatMad(goLive.openingDrawer2, locale)}</dd></div>
            </> : null}
            <div><dt>{t("goLive.openingCash")}</dt><dd data-value="opening-cash">{formatMad(goLive.openingCash, locale)}</dd></div>
            <div><dt>{t("goLive.openingCustody")}</dt><dd data-value="opening-custody">{formatMad(goLive.openingCustody, locale)}</dd></div>
            <div><dt>{t("goLive.evidence")}</dt><dd>{goLive.evidence}</dd></div>
            <div><dt>{t("goLive.updated")}</dt>
              <dd>{goLive.updatedBy ?? "—"} · {formatEventDateTime(goLive.updatedLocal ? `${goLive.updatedLocal}:00Z` : null, locale, "UTC")} · {t("goLive.revision", { n: goLive.revision })}</dd></div>
          </dl>
        </section>
      ) : null}

      <section className="card stack" data-section="go-live-next">
        <h2>{t("goLive.nextTitle")}</h2>
        <ol>
          <li>{t("goLive.next.stock")} <Link href={`/${locale}/inventory`}>{t("nav.stock")}</Link></li>
          <li>{t("goLive.next.orders")} <Link href={`/${locale}/replenishment/orders`}>{t("nav.replenishment")}</Link></li>
          <li>{t("goLive.next.audit")} <Link href={`/${locale}/admin/audit`}>{t("nav.audit")}</Link></li>
        </ol>
      </section>
    </>
  );
}
