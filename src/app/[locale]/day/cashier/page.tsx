import type { Metadata } from "next";
import Link from "next/link";
import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { isLocale } from "@/i18n/config";
import { createTranslator, type MessageKey } from "@/i18n/dictionary";
import { formatBusinessDate, formatCount, formatEventDateTime, formatMad } from "@/i18n/format";
import { isBusinessDate } from "@/lib/dates";
import { first, type SearchParams } from "@/lib/search-params";
import { OPERATING_BRANCH_CODE } from "@/modules/access/catalog";
import { requireAccess } from "@/modules/access/guard";
import { holds } from "@/modules/access/session";
import { saveOperatingCommand } from "@/modules/closing/operation-actions";
import { readOperatingPeople, readOperatingReport } from "@/modules/closing/operations";
import { DayFields } from "@/modules/closing/operation-forms";
import { readGoLive } from "@/modules/golive/data";
import { GoLiveBanner } from "@/modules/golive/ui";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  return { title: isLocale(locale) ? createTranslator(locale)("day.step.cashier.title") : undefined };
}

const ERRORS = ["invalid", "conflict", "duplicate", "denied", "unavailable", "go_live_unset", "go_live_before_date", "go_live_opening"] as const;

/**
 * Step 1 of «يوم العمل»: the Orders Summary paper the cashier prints. The fields are in the paper's
 * order (Net Sales, orders, Cash, Visa) and save through the same daily-close command as the full
 * daily-close page (same permissions, revision check and history). Morning/evening sales are not on
 * Abdo's paper (voice note of 24 Nov). Older breakdowns are kept in the revision history.
 */
export default async function CashierPaperPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<SearchParams> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const sp = await searchParams;
  const candidate = first(sp.date);
  const path = `/${locale}/day/cashier`;
  const access = await requireAccess({ locale, path, require: { permission: "daily_close.view", branch: OPERATING_BRANCH_CODE } });
  const t = createTranslator(locale);
  const probe = await readOperatingReport(isBusinessDate(candidate) ? candidate : null, null);
  const date = isBusinessDate(candidate) ? candidate : probe.branch.today;
  const [report, goLive, people] = await Promise.all([
    isBusinessDate(candidate) ? probe : readOperatingReport(date, null),
    readGoLive(),
    holds(access, "daily_close.draft", OPERATING_BRANCH_CODE) ? readOperatingPeople() : Promise.resolve([]),
  ]);
  const day = report.day;
  const d = day?.data;
  const beforeLive = !!goLive?.firstLiveDate && date < goLive.firstLiveDate;
  const firstDayBlocked = beforeLive || (!report.hasDays && (!goLive?.configured || goLive.firstLiveDate !== date));
  const canEdit = holds(access, "daily_close.draft", OPERATING_BRANCH_CODE) && (!day || day.state === "draft") && !firstDayBlocked && date <= report.branch.today;
  const error = ERRORS.find((e) => e === first(sp.error));
  const lastSaved = day?.history[0];
  const action = saveOperatingCommand.bind(null, locale, "day/cashier", date, day?.revision ?? 0, randomUUID(), "save", null);

  return (
    <div className="task-page" data-task="cashier">
      <nav className="crumbs" aria-label={t("day.title")}><Link href={`/${locale}?date=${date}`}>{t("day.backToDay")}</Link></nav>
      <header className="task-header">
        <h1>{t("day.step.cashier.title")}</h1>
        <p className="day-date"><strong>{formatBusinessDate(date, locale)}</strong>
          {day ? <span className={`badge state-${day.state}`}>{t(`operations.state.${day.state}` as MessageKey)}</span> : null}</p>
        <p className="lead">{t("day.cashier.intro")}</p>
        {lastSaved ? <p className="legend" data-last-saved>{t("day.lastSaved", { who: lastSaved.actor, at: formatEventDateTime(`${lastSaved.local}:00Z`, locale, "UTC") })}</p> : null}
      </header>
      {first(sp.saved) ? <p role="status" className="notice ok" data-result="saved">{t("day.cashier.saved")} <Link href={`/${locale}?date=${date}`}>{t("day.backToDay")}</Link></p> : null}
      {error ? <p role="alert" className="notice bad" data-result="error" data-code={error}>{t(`operations.error.${error}` as MessageKey)}</p> : null}
      {goLive && (firstDayBlocked || !report.hasDays) ? <GoLiveBanner goLive={goLive} locale={locale} t={t} balances manage={holds(access, "admin.config.manage")} /> : null}

      <div className="cashier-paper">
        {canEdit ? (
          <form id="cashier-form" action={action} className="card paper-form" data-form="cashier-paper">
            <DayFields formId="cashier-form" receipt context={{ locale, people, data: d, actor: access.userId, firstDay: !report.hasDays }} />
            <div className="row-actions"><button type="submit">{t("day.cashier.save")}</button></div>
            {day ? <p className="legend">{t("day.cashier.voidHint")} <Link href={`/${locale}/daily-close?date=${date}&section=cancellations#cancellations`}>{t("day.cashier.voidLink")}</Link></p> : null}
          </form>
        ) : (
          <section className="card" data-section="cashier-saved">
            <h2>{day ? t("day.cashier.fromPaper") : t("day.notStarted")}</h2>
            <dl className="cash-lines">
              <div><dt>{t("day.cashier.sales")}</dt><dd className="num" dir="ltr">{d?.sales == null ? "—" : formatMad(d.sales, locale)}</dd></div>
              <div><dt>{t("day.cashier.orders")}</dt><dd className="num" dir="ltr">{d?.orders == null ? "—" : formatCount(d.orders, locale)}</dd></div>
              <div><dt>{t("day.cashier.cash")}</dt><dd className="num" dir="ltr">{d?.posCash == null ? "—" : formatMad(d.posCash, locale)}</dd></div>
              <div><dt>{t("day.cashier.card")}</dt><dd className="num" dir="ltr">{d?.card == null ? "—" : formatMad(d.card, locale)}</dd></div>
            </dl>
            <p className="legend">{day?.state === "awaiting_review" ? t("day.cashier.inReview")
              : day && day.state !== "draft" ? t("day.cashier.locked")
                : firstDayBlocked ? t("day.cashier.blocked") : t("day.cashier.readOnly")}</p>
            {day && (day.state === "closed" || day.state === "corrected") && !day.proposal && holds(access, "daily_close.close", OPERATING_BRANCH_CODE)
              ? <Link href={`/${locale}/daily-close?date=${date}&section=edit-day#edit-day`}>{t("day.cashier.correct")}</Link> : null}
          </section>
        )}
      </div>
      {day && holds(access, "inventory.view", OPERATING_BRANCH_CODE) ? (
        <p className="task-next"><Link href={`/${locale}/day/product-mix?date=${date}`}>{t("day.step.product_mix.title")}</Link></p>
      ) : null}
    </div>
  );
}
