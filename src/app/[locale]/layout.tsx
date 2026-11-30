import { usesDemoFixtures } from "@/modules/closing/operations";
import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import "../globals.css";
import { directions, isLocale, locales, otherLocale } from "@/i18n/config";
import { createTranslator } from "@/i18n/dictionary";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import { MainNav, type NavItem } from "@/components/MainNav";
import { ConnectionStatus } from "@/components/ConnectionStatus";
import { getAccessContext, holds } from "@/modules/access/session";
import { ALL_BRANCH_CODES, COMPARISON_BRANCH_CODES, OPERATING_BRANCH_CODE } from "@/modules/access/catalog";
import { signOutAction } from "@/modules/access/auth-actions";
import { isReportExportOwner } from "@/modules/exports/access";

export const dynamicParams = false;

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1245c9" };

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const t = createTranslator(locale);
  return {
    title: { default: `${t("app.name")} · ${t("app.tagline")}`, template: `%s · ${t("app.name")}` },
    robots: { index: false, follow: false },
    // Phase 11: installable on the branch devices (the manifest is src/app/manifest.ts).
    icons: { icon: "/icons/favicon-32.png", apple: "/icons/apple-touch-icon.png" },
    appleWebApp: { capable: true, title: t("app.name"), statusBarStyle: "default" },
  };
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const t = createTranslator(locale);
  const other = otherLocale(locale);
  // The label is the name of the other language, written in that language.
  const switchLabel = t("nav.switchTo");

  // Menu entries are a convenience: they only list what the person holds. Every page checks again.
  const access = await getAccessContext();
  const showExcelReports = access.state === "active"
    && (holds(access, "reports.export", OPERATING_BRANCH_CODE) || ALL_BRANCH_CODES.some((code) => holds(access, "comparison.export", code)))
    && await isReportExportOwner();
  // Phase 11: task entries the manager uses every day, the rest under «المزيد». Entries only list
  // what the person holds; every page checks again.
  const active = access.state === "active";
  const can = (permission: Parameters<typeof holds>[1], branch: string | null = OPERATING_BRANCH_CODE) => active && holds(access, permission, branch);
  const comparisonHref = ALL_BRANCH_CODES.every((code) => can("comparison.view", code))
    ? `/${locale}/comparison`
    : `/${locale}/comparison?branches=${ALL_BRANCH_CODES.filter((code) => can("comparison.view", code)).join(",")}`;
  const primary: NavItem[] = !active ? [] : [
    { href: `/${locale}`, label: can("daily_close.view") ? t("nav.day") : t("nav.home") },
    ...(can("inventory.view") ? [{ href: `/${locale}/inventory`, label: t("nav.stock") }] : []),
    ...(can("inventory.view") ? [{ href: `/${locale}/replenishment/orders`, label: t("nav.orders") }] : []),
    ...(showExcelReports ? [{ href: `/${locale}/reports/exports`, label: t("nav.sheets") }] : []),
  ];
  const more: NavItem[] = !active ? [] : [
    ...(can("daily_close.view") ? [
      { href: `/${locale}/daily-close`, label: t("nav.dailyClose") },
      { href: `/${locale}/cash-count`, label: t("nav.cashCount") },
    ] : []),
    ...(can("inventory.view") ? [{ href: `/${locale}/inventory/product-mix`, label: t("nav.productMix") }] : []),
    ...(can("inventory.view") ? [{ href: `/${locale}/replenishment`, label: t("nav.replenishment") }] : []),
    ...(can("inventory.adjust") ? [{ href: `/${locale}/inventory/adjustments`, label: t("nav.inventoryAdjustments") }] : []),
    ...(ALL_BRANCH_CODES.some((code) => can("comparison.view", code)) ? [{ href: comparisonHref, label: t("nav.comparison") }] : []),
    ...(COMPARISON_BRANCH_CODES.some((code) => can("comparison.enter", code)) ? [{ href: `/${locale}/comparison/entry`, label: t("nav.comparisonEntry") }] : []),
    ...(can("reports.view") ? [{ href: `/${locale}/reports`, label: t("nav.reportMap") }] : []),
    ...(can("recipes.manage", null) ? [{ href: `/${locale}/catalog`, label: t("nav.catalog") }] : []),
    ...(can("admin.users.manage", null) ? [{ href: `/${locale}/admin/staff`, label: t("nav.staff") }] : []),
    ...(can("admin.audit.view", null) ? [{ href: `/${locale}/admin/audit`, label: t("nav.audit") }] : []),
    ...(can("admin.config.manage", null) ? [{ href: `/${locale}/admin/go-live`, label: t("nav.goLive") }] : []),
  ];
  // People who hold none of the task entries see their pages directly, as before.
  const items = primary.length > 1 ? primary : [...primary, ...more];
  const moreItems = primary.length > 1 ? more : [];

  return (
    <html lang={locale} dir={directions[locale]}>
      <body>
        <a className="skip-link" href="#content">
          {t("app.skipToContent")}
        </a>
        <header className="site-header">
          <div className="header-inner">
            <a className="brand" href={`/${locale}`}>
              <span className="brand-mark" lang="ar" aria-hidden="true">ب</span>
              <span className="brand-label">
                <strong>{t("app.name")}</strong>
                <small>{t("app.tagline")}</small>
              </span>
            </a>
            {access.state === "active" ? (
              <form className="account" action={signOutAction} data-form="sign-out">
                <input type="hidden" name="locale" value={locale} />
                <span className="who" data-testid="signed-in-as">
                  {t("auth.signedInAs", { name: access.fullName })}
                </span>
                <button type="submit" className="link">
                  {t("auth.signOut")}
                </button>
              </form>
            ) : null}
            <LanguageSwitch target={other} label={switchLabel} title={t("nav.language")} />
          </div>
          {items.length > 0 ? (
            <div className="nav-strip">
              <MainNav items={items} more={moreItems} moreLabel={t("nav.more")} label={t("nav.label")} />
            </div>
          ) : null}
        </header>
        {usesDemoFixtures() ? <div className="banner" role="note">
          {t("app.prototypeBanner")}
        </div> : null}
        <ConnectionStatus offline={t("connection.offline")} restored={t("connection.restored")} />
        <main id="content">{children}</main>
      </body>
    </html>
  );
}
