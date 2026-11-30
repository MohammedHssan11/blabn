"use client";

import { useParams } from "next/navigation";

/**
 * Phase 11 support: what a person sees when a page fails on the server. It gives no technical detail
 * (production errors carry only a digest), tells the person their last confirmed save is what counts,
 * and shows the support code that matches the server's log line (src/instrumentation.ts).
 * The text is inline so the error page does not depend on the translation catalogs loading.
 */
const TEXT = {
  ar: {
    title: "حصلت مشكلة في الصفحة",
    body: "ما اتحفظش أي حاجة جديدة من الصفحة دي. آخر حفظ ظهر لك بتأكيد هو المحفوظ. جرّب تاني، ولو المشكلة فضلت ابعت للدعم الكود ده والوقت واسم الصفحة.",
    code: "كود الدعم",
    retry: "حاول تاني",
    home: "الصفحة الرئيسية",
  },
  en: {
    title: "Something went wrong on this page",
    body: "Nothing new was saved from this page. The last save you saw confirmed is what is stored. Try again; if it keeps failing, send support this code, the time and the page name.",
    code: "Support code",
    retry: "Try again",
    home: "Home page",
  },
} as const;

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const params = useParams<{ locale?: string }>();
  const locale = params?.locale === "en" ? "en" : "ar";
  const t = TEXT[locale];
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  return (
    <section className="card stack" role="alert" data-error-page>
      <h1>{t.title}</h1>
      <p>{t.body}</p>
      {digest ? <p>{t.code}: <code dir="ltr" data-error-digest>{digest}</code></p> : null}
      <div className="row-actions">
        <button type="button" onClick={() => retry()}>{t.retry}</button>
        <a href={`/${locale}`}>{t.home}</a>
      </div>
    </section>
  );
}
