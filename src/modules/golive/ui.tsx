import Link from "next/link";
import type { Locale } from "@/i18n/config";
import type { Translator } from "@/i18n/dictionary";
import { formatBusinessDate, formatMad } from "@/i18n/format";
import type { GoLive } from "./data";

export type GoLiveStage = "unset" | "upcoming" | "today" | "live";

export function goLiveStage(g: GoLive): GoLiveStage {
  if (!g.configured || !g.firstLiveDate) return "unset";
  if (g.firstLiveDate > g.today) return "upcoming";
  return g.firstLiveDate === g.today ? "today" : "live";
}

/**
 * The first live business date as people see it after signing in (home page) and on the daily close.
 * It says whether the date is set, still ahead, today or past, and, when shown with `balances`, the
 * reviewed opening cash and purchasing-custody balances the first day opens with.
 */
export function GoLiveBanner({ goLive, locale, t, balances = false, manage = false }: {
  goLive: GoLive; locale: Locale; t: Translator; balances?: boolean; manage?: boolean;
}) {
  const stage = goLiveStage(goLive);
  const date = formatBusinessDate(goLive.firstLiveDate, locale);
  const message = stage === "unset" ? t("goLive.banner.unset")
    : stage === "upcoming" ? t("goLive.banner.upcoming", { date })
    : stage === "today" ? t("goLive.banner.today", { date })
    : t("goLive.banner.live", { date });
  return (
    <section className={`notice ${stage === "unset" ? "warn" : "ok"}`} data-go-live={stage} data-first-live-date={goLive.firstLiveDate ?? ""}>
      <strong>{t("goLive.banner.title")}</strong>{" "}{message}
      {balances && goLive.configured ? (
        <span className="legend" style={{ display: "block", margin: 0 }} data-go-live-balances>
          {t("goLive.banner.balances", {
            cash: formatMad(goLive.openingCash, locale),
            custody: formatMad(goLive.openingCustody, locale),
          })}
        </span>
      ) : null}
      {manage ? <>{" "}<Link href={`/${locale}/admin/go-live`}>{t("goLive.banner.manage")}</Link></> : null}
    </section>
  );
}
