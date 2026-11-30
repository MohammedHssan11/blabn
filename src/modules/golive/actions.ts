"use server";

import { redirect } from "next/navigation";
import { localeField, textField } from "@/modules/access/forms";
import { requireAccess } from "@/modules/access/guard";
import { saveGoLive } from "./data";
import { mapGoLiveError, readGoLiveForm } from "./forms";

/** Saves the first live business date and the reviewed opening balances (System Admin). */
export async function saveGoLiveAction(data: FormData): Promise<void> {
  const locale = localeField(data);
  const back = `/${locale}/admin/go-live`;
  await requireAccess({ locale, path: back, require: { permission: "admin.config.manage" } });
  const input = readGoLiveForm((name) => textField(data, name));
  if (!input) redirect(`${back}?error=invalid_input`);
  const { error } = await saveGoLive(input);
  if (error) redirect(`${back}?error=${mapGoLiveError(error.code)}`);
  redirect(`${back}?notice=go_live_saved`);
}
