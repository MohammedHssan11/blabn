"use client";

import { useEffect, useState } from "react";

const parse = (raw: string): number | null => {
  const value = raw.trim().replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15))
    .replace(/[٫,]/g, ".").replace(/[\s٬]/g, "");
  const match = /^0*(\d{1,12})(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) return null;
  const [, whole, fraction = ""] = match;
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
};

/**
 * Live check while the cashier figures are typed: cash + card should equal net sales, as on the Orders
 * Summary ("Total Payments"). It only informs; the database refuses a draft where they differ.
 * Blank fields stay blank (not counted as zero).
 */
export function PaperCheck({ formId, labels, locale }: {
  formId: string;
  locale: "ar" | "en";
  labels: { ok: string; differs: string; waiting: string; average: string };
}) {
  const [state, setState] = useState<{ sales: number | null; cash: number | null; card: number | null; orders: number | null }>({ sales: null, cash: null, card: null, orders: null });
  useEffect(() => {
    const form = document.getElementById(formId) as HTMLFormElement | null;
    if (!form) return;
    const read = () => {
      const val = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "";
      const orders = val("orders").trim().replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15));
      setState({ sales: parse(val("sales")), cash: parse(val("posCash")), card: parse(val("card")), orders: /^\d{1,10}$/.test(orders) ? Number(orders) : null });
    };
    read();
    form.addEventListener("input", read);
    return () => form.removeEventListener("input", read);
  }, [formId]);
  const fmt = (minor: number) => new Intl.NumberFormat(locale === "ar" ? "ar-MA-u-nu-latn" : "en-MA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
  const { sales, cash, card, orders } = state;
  const ready = sales !== null && cash !== null && card !== null;
  const diff = ready ? cash + card - sales : 0;
  const average = sales !== null && orders ? Math.round(sales / orders) : null;
  return (
    <div className={`paper-check ${!ready ? "waiting" : diff === 0 ? "ok" : "bad"}`} role="status" aria-live="polite" data-paper-check={!ready ? "waiting" : diff === 0 ? "ok" : "differs"}>
      <span>{!ready ? labels.waiting : diff === 0 ? labels.ok : labels.differs.replace("{diff}", `${diff > 0 ? "+" : ""}${fmt(diff)}`)}</span>
      {average !== null ? <span className="legend">{labels.average.replace("{avg}", fmt(average))}</span> : null}
    </div>
  );
}
