import { parseMadInput } from "@/lib/money";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toWestern = (v: string) => v.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).replace(/[٫,]/g, ".").trim();

export type MixSectionError = "invalid_input" | "mix_zero_quantity" | "mix_duplicate_name" | "mix_no_lines" | "mix_net_sales_required";

export interface MixSectionPayload {
  version: number | null;
  label: string;
  total: string;
  net_sales?: string;
  local?: string;
  lines: Array<{ label: string; quantity: string; amount: string }>;
}

/**
 * A Product Mix section as typed from the paper. Rows whose quantity AND amount are blank are not on
 * the paper and are skipped; a row with a name needs both. A quantity of 0 is refused with its own
 * message: Foodics prints only items that sold, so a 0 line is a typing slip, not a figure to keep.
 * The section total defaults to the sum of its lines when left blank.
 */
export function parseMixSection(input: {
  request: string; version: string; label: string; total: string; netSales: string; local: string; lines: string;
}): { ok: true; value: { request: string; payload: MixSectionPayload } } | { ok: false; error: MixSectionError } {
  if (!UUID.test(input.request)) return { ok: false, error: "invalid_input" };
  const label = input.label.trim();
  if (label.length < 1 || label.length > 120) return { ok: false, error: "invalid_input" };
  let raw: unknown;
  try { raw = JSON.parse(input.lines || "[]"); } catch { return { ok: false, error: "invalid_input" }; }
  if (!Array.isArray(raw) || raw.length > 120) return { ok: false, error: "invalid_input" };
  const lines: MixSectionPayload["lines"] = [];
  const names = new Set<string>();
  let sum = 0;
  for (const row of raw as Array<Record<string, unknown>>) {
    const name = String(row?.label ?? "").trim();
    const qty = toWestern(String(row?.quantity ?? ""));
    const amountText = String(row?.amount ?? "");
    if (qty === "" && amountText.trim() === "") continue;
    if (!name || name.length > 200) return { ok: false, error: "invalid_input" };
    if (!/^\d{1,9}(\.\d{1,3})?$/.test(qty)) return { ok: false, error: "invalid_input" };
    if (Number(qty) === 0) return { ok: false, error: "mix_zero_quantity" };
    const amount = parseMadInput(amountText);
    if (amount === undefined || amount === null || amount < 0) return { ok: false, error: "invalid_input" };
    const key = name.replace(/\s+/g, " ");
    if (names.has(key)) return { ok: false, error: "mix_duplicate_name" };
    names.add(key);
    sum += amount;
    lines.push({ label: name, quantity: qty, amount: String(amount) });
  }
  if (lines.length === 0) return { ok: false, error: "mix_no_lines" };
  const total = input.total.trim() === "" ? sum : parseMadInput(input.total);
  if (total === undefined || total === null || total < 0) return { ok: false, error: "invalid_input" };
  const version = input.version.trim() === "" ? null : Number(input.version);
  if (version !== null && (!Number.isSafeInteger(version) || version < 0)) return { ok: false, error: "invalid_input" };
  const payload: MixSectionPayload = { version, label, total: String(total), lines };
  if (version === null) {
    const net = parseMadInput(input.netSales);
    if (net === undefined || net === null || net < 0 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input.local)) return { ok: false, error: "mix_net_sales_required" };
    payload.net_sales = String(net);
    payload.local = input.local;
  }
  return { ok: true, value: { request: input.request.toLowerCase(), payload } };
}
