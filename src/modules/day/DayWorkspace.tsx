import Link from "next/link";
import type { Locale } from "@/i18n/config";
import { createTranslator, type MessageKey, type Translator } from "@/i18n/dictionary";
import { formatBusinessDate, formatCount, formatMad, formatMadSigned } from "@/i18n/format";
import { addDays } from "@/lib/dates";
import { OPERATING_BRANCH_CODE } from "@/modules/access/catalog";
import { holds, type ActiveAccess } from "@/modules/access/session";
import { isReportExportOwner } from "@/modules/exports/access";
import { GoLiveBanner } from "@/modules/golive/ui";
import type { DayData } from "./data";
import { ReferenceForm } from "./ReferenceForm";
import { buildSteps, cashView, compareWithSheets, nextStep, progress, varianceSize, type Step, type StepId, type StepState } from "./steps";

const STATE_CLASS: Record<StepState, string> = { done: "ok", todo: "todo", attention: "warn", waiting: "muted", optional: "muted" };

function Money({ value, locale, signed = false }: { value: number | null; locale: Locale; signed?: boolean }) {
  return <span className="num" dir="ltr">{value === null ? "—" : signed ? formatMadSigned(value, locale) : formatMad(value, locale)}</span>;
}

function StepRow({ step, locale, t, index, current, canOpen }: {
  step: Step; locale: Locale; t: Translator; index: number; current: boolean; canOpen: boolean;
}) {
  const content = (
    <>
      <span className="day-step-no" aria-hidden="true">{step.state === "done" ? "✓" : formatCount(index + 1, locale)}</span>
      <div className="day-step-body">
        <span className="day-step-title">{t(`day.step.${step.id}.title` as MessageKey)}</span>
        <span className="day-step-detail">{t(`day.step.${step.id}.${step.detail}` as MessageKey, step.params)}</span>
      </div>
      <span className={`badge ${STATE_CLASS[step.state]}`}>{t(`day.state.${step.state}` as MessageKey)}</span>
    </>
  );
  return (
    <li className={`day-step ${STATE_CLASS[step.state]}${current ? " current" : ""}`} data-step={step.id} data-step-state={step.state}>
      {canOpen
        ? <Link className="day-step-content" href={`/${locale}${step.path}`}>{content}</Link>
        : <div className="day-step-content">{content}</div>}
    </li>
  );
}

export async function DayWorkspace({ locale, access, data }: { locale: Locale; access: ActiveAccess; data: DayData }) {
  const t = createTranslator(locale);
  const { date, report, opening, goLive, mix, stock, references, openEarlier } = data;
  const day = report.day;
  const beforeLive = !!goLive?.firstLiveDate && date < goLive.firstLiveDate;
  const canWork = !beforeLive && date <= report.branch.today
    && (report.hasDays || (!!goLive?.configured && goLive.firstLiveDate === date));
  const canDraft = holds(access, "daily_close.draft", OPERATING_BRANCH_CODE);
  const canManage = holds(access, "daily_close.close", OPERATING_BRANCH_CODE);
  const canStock = holds(access, "inventory.view", OPERATING_BRANCH_CODE);
  const canSheets = holds(access, "reports.export", OPERATING_BRANCH_CODE) && await isReportExportOwner();
  const posted = day?.state === "closed" || day?.state === "corrected";
  const actions: Record<StepId, boolean> = {
    cashier: canWork && canDraft && (!day || day.state === "draft"),
    product_mix: canWork && canStock && holds(access, "inventory.consume", OPERATING_BRANCH_CODE),
    expenses: canWork && canDraft && day?.state === "draft",
    cash_count: canWork && !!day && !posted && (canManage || holds(access, "cash_count.enter", OPERATING_BRANCH_CODE)),
    review: canWork && (day?.proposal || day?.state === "awaiting_review" ? canManage : day?.state === "draft" && canDraft),
    remittance: canWork && canManage && posted && !day?.proposal,
    stock_count: canWork && canStock && holds(access, "inventory.count", OPERATING_BRANCH_CODE),
    sheets: canSheets && posted,
  };
  const steps = buildSteps({ date, day, mix, stock }).filter(({ id, state }) =>
    (id !== "product_mix" && id !== "stock_count" || canStock)
    && (id !== "expenses" || actions.expenses)
    && (id !== "remittance" || canManage || state === "done")
    && (id !== "sheets" || canSheets));
  const next = nextStep(steps.filter(({ id }) => actions[id]));
  const { done, total } = progress(steps);
  const cash = cashView(day);
  const size = varianceSize(cash?.variance ?? null, cash?.salesCash ?? null);
  const comparisons = references.length ? compareWithSheets(day, references) : [];
  const differing = comparisons.filter((c) => c.sheets.some((s) => s.differs));
  const isToday = date === report.branch.today;
  const calendarToday = report.branch.local.slice(0, 10);
  const afterMidnight = isToday && calendarToday > date;
  const mixProblems = mix?.reconciliation && !mix.reconciliation.ok ? mix.reconciliation.problems.length : 0;
  const blockedLines = (mix?.sections ?? []).flatMap((s) => s.lines).filter((l) => !l.posted && l.check?.status === "blocked").length;

  return (
    <div className="day-workspace" data-day={date} data-day-state={day?.state ?? "none"}>
      <header className="day-header">
        <div className="day-title">
          <p className="eyebrow">{t("day.eyebrow", { branch: locale === "ar" ? report.branch.nameAr : report.branch.nameEn })}</p>
          <h1>{t("day.title")}</h1>
          <p className="day-date" data-business-date={date}>
            <strong>{formatBusinessDate(date, locale)}</strong>
            {isToday ? <span className="badge ok">{t("day.today")}</span> : null}
            <span className={`badge ${day ? `state-${day.state}` : "muted"}`} data-close-state={day?.state ?? "none"}>
              {t(day ? (`operations.state.${day.state}` as MessageKey) : "day.notStarted")}
            </span>
          </p>
          {afterMidnight ? (
            <p className="notice warn" data-after-midnight={calendarToday}>
              {t("day.afterMidnight", { calendar: formatBusinessDate(calendarToday, locale, "short"), date: formatBusinessDate(date, locale, "short"), time: report.branch.cutoff })}
            </p>
          ) : <p className="legend">{t("day.cutoff", { time: report.branch.cutoff })}</p>}
        </div>
        <div className="day-actions">
          {next ? (
            <Link className="button primary-action" href={`/${locale}${next.path}`} data-next-step={next.id}>
              {t(`day.step.${next.id}.title` as MessageKey)}
            </Link>
          ) : actions.sheets ? (
            <Link className="button primary-action" href={`/${locale}/reports/exports?date=${date}`} data-next-step="sheets">{t("day.doneSheets")}</Link>
          ) : null}
          <nav className="day-dates" aria-label={t("day.otherDay")}>
            <Link href={`/${locale}?date=${addDays(date, -1)}`} rel="prev">{t("day.previous")}</Link>
            {isToday ? null : <Link href={`/${locale}`}>{t("day.backToday")}</Link>}
            {date < report.branch.today ? <Link href={`/${locale}?date=${addDays(date, 1)}`} rel="next">{t("day.next")}</Link> : null}
            <form method="get" className="day-pick">
              <label className="visually-hidden" htmlFor="day-date">{t("common.businessDate")}</label>
              <input id="day-date" type="date" name="date" defaultValue={date} max={report.branch.today} />
              <button type="submit" className="secondary">{t("common.show")}</button>
            </form>
          </nav>
        </div>
      </header>

      {goLive && (!goLive.locked || beforeLive) ? <GoLiveBanner goLive={goLive} locale={locale} t={t} balances manage={holds(access, "admin.config.manage")} /> : null}
      {openEarlier.length ? (
        <p className="notice warn" data-issue="open-earlier">
          {t("day.issue.openEarlier", { dates: openEarlier.map((d) => formatBusinessDate(d, locale, "short")).join("، ") })}{" "}
          <Link href={`/${locale}?date=${openEarlier[0]}`}>{t("day.open")}</Link>
        </p>
      ) : null}

      <div className="day-grid">
        <section className="card day-steps" aria-labelledby="day-steps-title">
          <h2 id="day-steps-title">{t("day.checklist")}</h2>
          <p className="legend">{t("day.progress", { done, total })}</p>
          <ol className="day-step-list">
            {steps.map((s, i) => <StepRow key={s.id} step={s} locale={locale} t={t} index={i} current={s.id === next?.id}
              canOpen={s.state === "done" || (s.state !== "waiting" && actions[s.id])} />)}
          </ol>
        </section>

        <div className="day-side">
          <section className="card day-cash" aria-labelledby="day-cash-title" data-section="cash">
            <h2 id="day-cash-title">{t("day.cash.title")}</h2>
            {opening?.total != null ? (
              <div className="day-opening" data-section="opening">
                <h3>{t("day.opening.title")}</h3>
                <dl className="cash-lines">
                  {opening.drawer1 !== null && opening.drawer2 !== null ? <>
                    <div><dt>{t("day.opening.drawer1")}</dt><dd data-value="opening-drawer-1"><Money value={opening.drawer1} locale={locale} /></dd></div>
                    <div><dt>{t("day.opening.drawer2")}</dt><dd data-value="opening-drawer-2"><Money value={opening.drawer2} locale={locale} /></dd></div>
                  </> : null}
                  <div className="sum"><dt>{t("day.opening.total")}</dt><dd data-value="opening-total"><Money value={opening.total} locale={locale} /></dd></div>
                </dl>
                <p className="legend" data-note="opening-source">
                  {opening.source === "close" && opening.sourceDate
                    ? t("day.opening.fromClose", { date: formatBusinessDate(opening.sourceDate, locale, "short") })
                    : opening.source === "go_live" ? t("day.opening.fromGoLive") : t("day.opening.noDrawers")}
                </p>
              </div>
            ) : null}
            {!cash ? <p className="legend">{t("day.cash.none")}</p> : (
              <>
                <dl className="cash-lines">
                  <div><dt>{t("day.cash.salesCash")}</dt><dd><Money value={cash.salesCash} locale={locale} /></dd></div>
                  <div><dt>{t("day.cash.bookOpening")}</dt><dd><Money value={cash.bookOpening} locale={locale} /></dd></div>
                  <div><dt>{t("day.cash.expenses")}</dt><dd><Money value={cash.expenses ? -cash.expenses : 0} locale={locale} /></dd></div>
                  <div className="sum"><dt>{t("day.cash.expected")}</dt><dd><Money value={cash.expected} locale={locale} /></dd></div>
                  <div className="sum"><dt>{t("day.cash.counted")}</dt><dd data-value="counted"><Money value={cash.counted} locale={locale} /></dd></div>
                  <div className={`sum variance ${size ?? ""}`}><dt>{t("day.cash.variance")}</dt><dd data-value="variance"><Money value={cash.variance} locale={locale} signed /></dd></div>
                  <div><dt>{t("day.cash.remitted")}</dt><dd data-value="remitted"><Money value={cash.remitted} locale={locale} /></dd></div>
                  {cash.floatTotal !== null ? <>
                    <div className="sum"><dt>{t("day.cash.floatTotal")}</dt><dd data-value="float-total"><Money value={cash.floatTotal} locale={locale} /></dd></div>
                    <div><dt>{t("day.cash.pendingDeposit")}</dt><dd data-value="pending-deposit"><Money value={cash.pendingDeposit} locale={locale} /></dd></div>
                  </> : <>
                    <div><dt>{t("day.cash.physicalAfter")}</dt><dd data-value="physical-after"><Money value={cash.physicalAfter} locale={locale} /></dd></div>
                    <div><dt>{t("day.cash.bookClosing")}</dt><dd data-value="book-closing"><Money value={cash.bookClosing} locale={locale} /></dd></div>
                  </>}
                </dl>
                {cash.counted === null ? <p className="legend">{t("day.cash.notCounted")}</p> : null}
                {cash.floatTotal !== null ? <p className="legend" data-note="float-rule">{t("day.cash.floatRule")}</p> : null}
                {cash.floatTotal === null && cash.physicalAfter !== null && cash.bookClosing !== null && cash.physicalAfter !== cash.bookClosing ? (
                  <p className="legend" data-note="book-vs-physical">{t("day.cash.bookVsPhysical")}</p>
                ) : null}
              </>
            )}
          </section>

          <section className="card day-issues" aria-labelledby="day-issues-title" data-section="issues">
            <h2 id="day-issues-title">{t("day.issues")}</h2>
            <ul className="issue-list">
              {size === "large" ? (
                <li className="issue bad" data-issue="variance-large">
                  <strong>{t("day.issue.varianceLarge", { v: formatMadSigned(cash?.variance ?? 0, locale) })}</strong>
                  <span>{t("day.issue.varianceLargeHint")}</span>
                  <Link href={`/${locale}/day/cashier?date=${date}`}>{t("day.step.cashier.title")}</Link>
                </li>
              ) : size === "small" ? (
                <li className="issue warn" data-issue="variance-small"><strong>{t("day.issue.varianceSmall", { v: formatMadSigned(cash?.variance ?? 0, locale) })}</strong></li>
              ) : null}
              {differing.length ? (
                <li className="issue bad" data-issue="sheets-differ">
                  <strong>{t("day.issue.sheetsDiffer", { n: differing.length })}</strong>
                  <a href="#sheet-check">{t("day.compare.title")}</a>
                </li>
              ) : null}
              {mixProblems ? (
                <li className="issue warn" data-issue="mix-not-reconciled">
                  <strong>{t("day.issue.mix", { n: mixProblems })}</strong>
                  <Link href={`/${locale}/day/product-mix?date=${date}`}>{t("day.open")}</Link>
                </li>
              ) : null}
              {blockedLines ? (
                <li className="issue warn" data-issue="mix-blocked">
                  <strong>{t("day.issue.blockedLines", { n: blockedLines })}</strong>
                  <span>{t("day.issue.blockedLinesHint")}</span>
                  {holds(access, "recipes.manage") ? <Link href={`/${locale}/catalog/review`}>{t("day.issue.review")}</Link> : null}
                </li>
              ) : null}
              {day?.proposal ? (
                <li className="issue warn" data-issue="proposal"><strong>{t("day.issue.proposal")}</strong>
                  <Link href={`/${locale}/daily-close?date=${date}`}>{t("day.open")}</Link></li>
              ) : null}
              {(day?.data.cancellations ?? []).filter((c) => !c.reversedBy).length ? (
                <li className="issue info" data-issue="cancellations">{t("day.issue.cancellations", { n: (day?.data.cancellations ?? []).filter((c) => !c.reversedBy).length })}</li>
              ) : null}
              {!size || size === "none" ? (differing.length || mixProblems || blockedLines || day?.proposal ? null : <li className="issue ok" data-issue="none">{t("day.issue.none")}</li>) : null}
            </ul>
          </section>
        </div>
      </div>

      <section className="card" id="sheet-check" aria-labelledby="sheet-check-title" data-section="sheet-check">
        <h2 id="sheet-check-title">{t("day.compare.title")}</h2>
        <p className="legend">{t("day.compare.intro")}</p>
        {comparisons.length ? (
          <div className="table-wrap">
            <table data-table="sheet-compare">
              <thead><tr>
                <th scope="col">{t("day.compare.measure")}</th>
                <th scope="col" className="numeric">{t("day.compare.app")}</th>
                {references.map((r) => <th key={r.source} scope="col" className="numeric">{t(`day.source.${r.source}` as MessageKey)}</th>)}
              </tr></thead>
              <tbody>
                {comparisons.map((c) => (
                  <tr key={c.measure} data-measure={c.measure} data-differs={String(c.sheets.some((s) => s.differs))}>
                    <th scope="row">{t(`day.compare.m.${c.measure}` as MessageKey)}</th>
                    <td className="numeric">{c.measure === "orders" ? (c.app === null ? "—" : formatCount(c.app, locale)) : <Money value={c.app} locale={locale} />}</td>
                    {c.sheets.map((s) => (
                      <td key={s.source} className={`numeric${s.differs ? " differs" : ""}`} data-source={s.source}>
                        {c.measure === "orders" ? (s.value === null ? "—" : formatCount(s.value, locale)) : <Money value={s.value} locale={locale} />}
                        {s.differs && s.value !== null && c.app !== null ? (
                          <span className="diff">{c.measure === "orders" ? formatCount(s.value - c.app, locale) : formatMadSigned(s.value - c.app, locale)}</span>
                        ) : null}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="plain-list legend">
              {references.map((r) => <li key={r.source}>{t(`day.source.${r.source}` as MessageKey)}: {r.location ?? "—"}{r.note ? ` · ${r.note}` : ""}</li>)}
            </ul>
          </div>
        ) : <p className="notice" data-empty="sheet-check">{t("day.compare.none")}</p>}
        {canManage ? <ReferenceForm locale={locale} date={date} references={references} /> : null}
      </section>
    </div>
  );
}
