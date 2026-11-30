"use client";

import { useMemo, useRef, useState } from "react";

export interface MixRow { label: string; quantity: string; amount: string }

const toMinor = (raw: string): number | null => {
  const v = raw.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[٫,]/g, ".").replace(/\s/g, "");
  if (v === "" || !/^\d+(\.\d{1,2})?$/.test(v)) return null;
  return Math.round(Number(v) * 100);
};
const toQty = (raw: string): number | null => {
  const v = raw.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[٫,]/g, ".");
  return v === "" || !/^\d+(\.\d{1,3})?$/.test(v) ? null : Number(v);
};

/**
 * One Product Mix section as a table, the way it is printed: name, quantity, amount, then the printed
 * section Total. Tab moves along the row; Enter on the last amount adds a row. Rows left blank are not
 * on the paper and are not saved. The live sum shows any difference from the printed Total before saving.
 */
export function MixSectionForm({ action, hidden, label, rows: initial, printedTotal, datalistId, text, locale, saved, editableLabel = false }: {
  action: (data: FormData) => Promise<void>;
  hidden: Record<string, string>;
  label: string;
  rows: MixRow[];
  printedTotal: string;
  datalistId: string;
  locale: "ar" | "en";
  saved: boolean;
  editableLabel?: boolean;
  text: { name: string; quantity: string; amount: string; total: string; sum: string; printed: string; differs: string; matches: string; addRow: string; save: string; remove: string; blankHint: string };
}) {
  const [rows, setRows] = useState<MixRow[]>(initial.length ? initial : [{ label: "", quantity: "", amount: "" }]);
  const [total, setTotal] = useState(printedTotal);
  const tableRef = useRef<HTMLTableSectionElement>(null);
  const fmt = (minor: number) => new Intl.NumberFormat(locale === "ar" ? "ar-MA-u-nu-latn" : "en-MA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);

  const sums = useMemo(() => rows.reduce((acc, r) => {
    const a = toMinor(r.amount); const q = toQty(r.quantity);
    return { amount: acc.amount + (a ?? 0), quantity: acc.quantity + (q ?? 0), filled: acc.filled + (a !== null || q !== null ? 1 : 0) };
  }, { amount: 0, quantity: 0, filled: 0 }), [rows]);
  const printed = toMinor(total);
  const diff = printed === null ? null : sums.amount - printed;

  const update = (i: number, key: keyof MixRow, value: string) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  const addRow = (focus = true) => {
    setRows((rs) => [...rs, { label: "", quantity: "", amount: "" }]);
    if (focus) setTimeout(() => (tableRef.current?.querySelector("tr:last-child input") as HTMLInputElement | null)?.focus(), 0);
  };

  return (
    <form action={action} className={`mix-section card${saved ? " saved" : ""}`} data-form="mix-section" data-section-label={label}>
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {editableLabel ? null : <input type="hidden" name="label" value={label} />}
      <input type="hidden" name="lines" value={JSON.stringify(rows)} />
      <div className="mix-section-head">
        {editableLabel ? <label className="mix-label">{label}<input name="label" required maxLength={120} dir="auto" /></label> : <h3 dir="auto">{label}</h3>}
        <span className={`badge ${diff === null ? "" : diff === 0 ? "ok" : "bad"}`} data-section-check={diff === null ? "no-total" : diff === 0 ? "ok" : "differs"}>
          {text.sum}: <span dir="ltr">{fmt(sums.amount)}</span>{diff === null ? "" : diff === 0 ? ` · ${text.matches}` : ` · ${text.differs} ${diff > 0 ? "+" : ""}${fmt(diff)}`}
        </span>
      </div>
      <div className="table-wrap">
        <table className="entry-table">
          <thead><tr><th scope="col">{text.name}</th><th scope="col" className="numeric">{text.quantity}</th><th scope="col" className="numeric">{text.amount}</th><th scope="col"><span className="visually-hidden">{text.remove}</span></th></tr></thead>
          <tbody ref={tableRef}>
            {rows.map((r, i) => (
              <tr key={i} data-row={i}>
                <td><input aria-label={text.name} list={datalistId} value={r.label} dir="auto" onChange={(e) => update(i, "label", e.target.value)} maxLength={200} /></td>
                <td><input aria-label={text.quantity} inputMode="decimal" dir="ltr" className="numeric" value={r.quantity} onChange={(e) => update(i, "quantity", e.target.value)} /></td>
                <td><input aria-label={text.amount} inputMode="decimal" dir="ltr" className="numeric" value={r.amount}
                  onChange={(e) => update(i, "amount", e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && i === rows.length - 1) { e.preventDefault(); addRow(); } }} /></td>
                <td><button type="button" className="link" aria-label={text.remove} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>×</button></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr>
            <th scope="row">{text.total}</th>
            <td className="numeric" dir="ltr">{sums.quantity}</td>
            <td><label className="visually-hidden" htmlFor={`total-${label}`}>{text.printed}</label>
              <input id={`total-${label}`} name="total" inputMode="decimal" dir="ltr" className="numeric" placeholder={text.printed} value={total} onChange={(e) => setTotal(e.target.value)} /></td>
            <td />
          </tr></tfoot>
        </table>
      </div>
      <p className="legend">{text.blankHint}</p>
      <div className="row-actions">
        <button type="button" className="secondary" onClick={() => addRow()}>{text.addRow}</button>
        <button type="submit">{text.save}</button>
      </div>
    </form>
  );
}
