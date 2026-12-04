import "server-only";
import { createUserClient } from "@/lib/supabase/server";
import { isBusinessDate, type BusinessDate } from "@/lib/dates";
import { OPERATING_BRANCH_CODE } from "@/modules/access/catalog";

/**
 * Phase 11: the first live business date and the reviewed opening balances of the operating branch.
 * The database (migration 20261128120000_phase11_go_live.sql) is the authority: only a person with
 * admin.config.manage can save them, only before the first operating day exists, every save is
 * audited, and the first daily close takes its opening balances from here.
 */
export type GoLive = {
  configured: boolean;
  firstLiveDate: BusinessDate | null;
  /** Centimes: drawer 1 + drawer 2. */
  openingCash: number | null;
  /** Centimes; blank on settings saved before the opening was recorded per drawer. */
  openingDrawer1: number | null;
  openingDrawer2: number | null;
  /** Centimes. */
  openingCustody: number | null;
  evidence: string | null;
  revision: number;
  updatedBy: string | null;
  /** Branch-local "YYYY-MM-DDTHH:MM" from the database. */
  updatedLocal: string | null;
  /** The earliest operating day on record, if any. */
  firstDay: BusinessDate | null;
  locked: boolean;
  today: BusinessDate;
};

const intOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
const dateOrNull = (v: unknown): BusinessDate | null => (typeof v === "string" && isBusinessDate(v) ? v : null);

export function parseGoLive(raw: unknown): GoLive {
  const r = (raw ?? {}) as Record<string, unknown>;
  const today = dateOrNull(r.today);
  if (!today) throw new Error("The go-live settings did not include today's business date.");
  return {
    configured: r.configured === true,
    firstLiveDate: dateOrNull(r.firstLiveDate),
    openingCash: intOrNull(r.openingCash),
    openingDrawer1: intOrNull(r.openingDrawer1),
    openingDrawer2: intOrNull(r.openingDrawer2),
    openingCustody: intOrNull(r.openingCustody),
    evidence: typeof r.evidence === "string" ? r.evidence : null,
    revision: intOrNull(r.revision) ?? 0,
    updatedBy: typeof r.updatedBy === "string" ? r.updatedBy : null,
    updatedLocal: typeof r.updatedLocal === "string" ? r.updatedLocal : null,
    firstDay: dateOrNull(r.firstDay),
    locked: r.locked === true,
    today,
  };
}

/** Null when the person may not read the settings (neither daily close nor configuration access). */
export async function readGoLive(branch: string = OPERATING_BRANCH_CODE): Promise<GoLive | null> {
  const db = await createUserClient();
  const { data, error } = await db.rpc("app_operating_go_live", { p_branch: branch });
  if (error) {
    if (error.code === "42501") return null;
    throw new Error(`Go-live settings could not be read (${error.code}).`);
  }
  return parseGoLive(data);
}

export type GoLiveInput = {
  revision: number;
  firstLiveDate: BusinessDate;
  /** Centimes counted in each drawer; the branch opening cash is their sum. */
  openingDrawer1: number;
  openingDrawer2: number;
  openingCustody: number;
  evidence: string;
};

export async function saveGoLive(input: GoLiveInput, branch: string = OPERATING_BRANCH_CODE) {
  const db = await createUserClient();
  return db.rpc("app_operating_go_live_save", {
    p_branch: branch,
    p_expected_revision: input.revision,
    p_first_live_date: input.firstLiveDate,
    p_drawer_1: input.openingDrawer1,
    p_drawer_2: input.openingDrawer2,
    p_opening_custody: input.openingCustody,
    p_evidence: input.evidence,
  });
}
