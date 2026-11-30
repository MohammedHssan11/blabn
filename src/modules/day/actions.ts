"use server";

import { redirect } from "next/navigation";
import { isBusinessDate } from "@/lib/dates";
import { parseMadInput } from "@/lib/money";
import { createUserClient } from "@/lib/supabase/server";
import { OPERATING_BRANCH_CODE } from "@/modules/access/catalog";
import { localeField, textField } from "@/modules/access/forms";
import { requireAccess } from "@/modules/access/guard";
import { parseMixSection } from "./forms";

const SOURCES = ["daily_sales", "statement", "ledger"] as const;

/** Figures from one of Abdo's sheets for the day, shown beside the app's figures. Never posted anywhere. */
export async function saveReferenceAction(data: FormData): Promise<void> {
  const locale = localeField(data);
  const date = textField(data, "date");
  const back = `/${locale}?date=${isBusinessDate(date) ? date : ""}`;
  await requireAccess({ locale, path: back, require: { permission: "daily_close.close", branch: OPERATING_BRANCH_CODE } });
  const source = textField(data, "source") as (typeof SOURCES)[number];
  const revision = Number(textField(data, "revision"));
  if (!isBusinessDate(date) || !SOURCES.includes(source) || !Number.isSafeInteger(revision) || revision < 0) redirect(`${back}&error=invalid_input#sheet-check`);
  const payload: Record<string, string | number | null> = {
    location: textField(data, "location").slice(0, 200), note: textField(data, "note").slice(0, 500),
  };
  for (const name of ["sales", "card", "deposit", "expenses"] as const) {
    const v = parseMadInput(textField(data, name));
    if (v === undefined || (v !== null && v < 0)) redirect(`${back}&error=invalid_input#sheet-check`);
    payload[name] = v;
  }
  const orders = textField(data, "orders").replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  if (orders !== "" && !/^\d{1,7}$/.test(orders)) redirect(`${back}&error=invalid_input#sheet-check`);
  payload.orders = orders === "" ? null : Number(orders);
  const db = await createUserClient();
  const { error } = await db.rpc("app_operating_reference_save", {
    p_branch: OPERATING_BRANCH_CODE, p_date: date, p_source: source, p_expected_revision: revision, p_payload: payload,
  });
  if (error) redirect(`${back}&error=${error.code === "40001" ? "reference_stale" : error.code === "42501" ? "forbidden" : "invalid_input"}#sheet-check`);
  redirect(`${back}&notice=reference_saved#sheet-check`);
}

/** One Product Mix section typed from the paper: replaces that section's lines in one transaction. */
export async function saveMixSectionAction(data: FormData): Promise<void> {
  const locale = localeField(data);
  const date = textField(data, "date");
  const back = `/${locale}/day/product-mix?date=${isBusinessDate(date) ? date : ""}`;
  await requireAccess({ locale, path: back, require: { permission: "inventory.consume", branch: OPERATING_BRANCH_CODE } });
  const parsed = parseMixSection({
    request: textField(data, "request"), version: textField(data, "version"), label: textField(data, "label"),
    total: textField(data, "total"), netSales: textField(data, "net_sales"), local: textField(data, "local"), lines: textField(data, "lines"),
  });
  if (!isBusinessDate(date) || !parsed.ok) redirect(`${back}&error=${parsed.ok ? "invalid_input" : parsed.error}`);
  const db = await createUserClient();
  const { error } = await db.rpc("app_product_mix_save_section", {
    p_branch: OPERATING_BRANCH_CODE, p_date: date, p_request: parsed.value.request, p_payload: parsed.value.payload,
  });
  if (error) {
    const code = error.code === "40001" ? "stock_stale" : error.code === "42501" ? "forbidden" : error.code === "CT111" ? "go_live_before_date"
      : error.code === "23505" ? "mix_duplicate_name" : "invalid_input";
    redirect(`${back}&error=${code}&section=${encodeURIComponent(parsed.value.payload.label)}`);
  }
  redirect(`${back}&notice=mix_section_saved&section=${encodeURIComponent(parsed.value.payload.label)}`);
}
