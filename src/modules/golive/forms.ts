import { isBusinessDate } from "@/lib/dates";
import { parseMadInput } from "@/lib/money";
import type { GoLiveInput } from "./data";

/** Messages the go-live page can show after a refused save (keys under `errors.`). */
export type GoLiveError = "forbidden" | "invalid_input" | "go_live_stale" | "go_live_locked" | "unexpected";

/**
 * Reads the go-live form. Amounts are typed in MAD (Western or Arabic digits, up to two decimals) and
 * must be zero or more; blank is refused, because an opening balance is a reviewed figure, never an
 * assumed zero. Returns null for anything the database would refuse anyway.
 */
export function readGoLiveForm(get: (name: string) => string): GoLiveInput | null {
  const revision = Number(get("revision"));
  const firstLiveDate = get("first_live_date").trim();
  const drawer1 = parseMadInput(get("opening_drawer_1"));
  const drawer2 = parseMadInput(get("opening_drawer_2"));
  const custody = parseMadInput(get("opening_custody"));
  const evidence = get("evidence").trim();
  if (!Number.isSafeInteger(revision) || revision < 0 || !isBusinessDate(firstLiveDate)
    || firstLiveDate < "2000-01-01"
    || typeof drawer1 !== "number" || drawer1 < 0 || typeof drawer2 !== "number" || drawer2 < 0
    || typeof custody !== "number" || custody < 0
    || evidence.length < 1 || evidence.length > 500) {
    return null;
  }
  return { revision, firstLiveDate, openingDrawer1: drawer1, openingDrawer2: drawer2, openingCustody: custody, evidence };
}

export function mapGoLiveError(code: string | undefined): GoLiveError {
  switch (code) {
    case "42501": return "forbidden";
    case "40001": return "go_live_stale";
    case "CT112": return "go_live_locked";
    default: return code?.startsWith("22") ? "invalid_input" : "unexpected";
  }
}
