import type { Locale } from "@/i18n/config";
import { createTranslator, type MessageKey } from "@/i18n/dictionary";
import { toDecimalString } from "@/lib/money";
import { saveReferenceAction } from "./actions";
import type { Reference, ReferenceSource } from "./steps";

const SOURCES: ReferenceSource[] = ["daily_sales", "statement", "ledger"];
const money = (v: number | null | undefined) => (v == null ? "" : toDecimalString(v));

/** One small form per sheet: the figures Abdo's sheet shows for this day, to compare with the app. */
export function ReferenceForm({ locale, date, references }: { locale: Locale; date: string; references: Reference[] }) {
  const t = createTranslator(locale);
  return (
    <details className="reference-forms">
      <summary>{t("day.compare.enter")}</summary>
      <p className="legend">{t("day.compare.enterHint")}</p>
      <div className="grid-3">
        {SOURCES.map((source) => {
          const r = references.find((x) => x.source === source);
          return (
            <form key={source} action={saveReferenceAction} className="card stack" data-form={`reference-${source}`}>
              <h3>{t(`day.source.${source}` as MessageKey)}</h3>
              <input type="hidden" name="locale" value={locale} />
              <input type="hidden" name="date" value={date} />
              <input type="hidden" name="source" value={source} />
              <input type="hidden" name="revision" value={r?.revision ?? 0} />
              {(["sales", "orders", "card", "deposit", "expenses"] as const).map((f) => (
                <label key={f}>{t(`day.compare.field.${f}` as MessageKey)}
                  <input name={f} inputMode={f === "orders" ? "numeric" : "decimal"} dir="ltr" autoComplete="off"
                    defaultValue={f === "orders" ? (r?.orders ?? "") : money(r?.[f])} />
                </label>
              ))}
              <label>{t("day.compare.field.location")}<input name="location" maxLength={200} dir="auto" defaultValue={r?.location ?? ""} placeholder={t("day.compare.locationHint")} /></label>
              <label>{t("day.compare.field.note")}<input name="note" maxLength={500} dir="auto" defaultValue={r?.note ?? ""} /></label>
              <button type="submit">{t("common.save")}</button>
            </form>
          );
        })}
      </div>
    </details>
  );
}
