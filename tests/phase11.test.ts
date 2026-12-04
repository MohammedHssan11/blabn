import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditActionKey } from "@/modules/access/ui";
import { mapGoLiveError, readGoLiveForm } from "@/modules/golive/forms";
import { goLiveStage } from "@/modules/golive/ui";
import { parseGoLive, type GoLive } from "@/modules/golive/data";
import { mapStockError } from "@/modules/inventory/stock";
import { mapComparisonError } from "@/modules/comparisons/data";
import { mapPurchaseOrderError } from "@/modules/replenishment/forms";

const migrations = path.resolve(__dirname, "..", "supabase", "migrations");
const read = (file: string) => readFileSync(path.join(migrations, file), "utf8").replace(/\r\n/g, "\n");

const form = (values: Record<string, string>) => (name: string) => values[name] ?? "";
const valid = { revision: "0", first_live_date: "2026-12-01", opening_drawer_1: "1234.50", opening_drawer_2: "0", opening_custody: "0", evidence: "Count sheet of 30 Nov, checked by Abdo" };

describe("go-live form (Phase 11)", () => {
  it("reads MAD amounts as centimes and keeps an explicit zero", () => {
    expect(readGoLiveForm(form(valid))).toEqual({
      revision: 0, firstLiveDate: "2026-12-01", openingDrawer1: 123450, openingDrawer2: 0, openingCustody: 0, evidence: "Count sheet of 30 Nov, checked by Abdo",
    });
    expect(readGoLiveForm(form({ ...valid, opening_drawer_1: "١٢٣٤٫٥" }))?.openingDrawer1).toBe(123450);
    expect(readGoLiveForm(form({ ...valid, opening_drawer_1: "500", opening_drawer_2: "450.5" }))).toMatchObject({ openingDrawer1: 50000, openingDrawer2: 45050 });
  });

  it("refuses blank, negative or malformed balances, a bad date and an empty note", () => {
    for (const change of [
      { opening_drawer_1: "" }, { opening_drawer_2: "" }, { opening_custody: "" }, { opening_drawer_1: "-1" }, { opening_drawer_2: "1.234" }, { opening_drawer_1: "abc" },
      { first_live_date: "" }, { first_live_date: "2026-02-30" }, { first_live_date: "1999-12-31" },
      { evidence: "   " }, { evidence: "x".repeat(501) }, { revision: "-1" }, { revision: "x" },
    ]) {
      expect(readGoLiveForm(form({ ...valid, ...change })), JSON.stringify(change)).toBeNull();
    }
  });

  it("maps database refusals to page messages", () => {
    expect(mapGoLiveError("42501")).toBe("forbidden");
    expect(mapGoLiveError("40001")).toBe("go_live_stale");
    expect(mapGoLiveError("CT112")).toBe("go_live_locked");
    expect(mapGoLiveError("22023")).toBe("invalid_input");
    expect(mapGoLiveError("XX000")).toBe("unexpected");
    expect(mapStockError("CT111")).toBe("go_live_before_date");
    expect(mapComparisonError({ code: "CT112", message: "x" } as never)).toBe("go_live_comparison_date");
    // A receipt before the first live date or before the item's opening gets its own message, not "unavailable".
    expect(mapPurchaseOrderError("CT111")).toBe("go_live_before_date");
    expect(mapPurchaseOrderError("CT007")).toBe("stock_before_opening");
  });
});

describe("go-live stage shown after sign-in", () => {
  const base: GoLive = parseGoLive({ configured: false, revision: 0, locked: false, today: "2026-11-27" });
  it("is unset, upcoming, today or live", () => {
    expect(goLiveStage(base)).toBe("unset");
    expect(goLiveStage({ ...base, configured: true, firstLiveDate: "2026-12-01" })).toBe("upcoming");
    expect(goLiveStage({ ...base, configured: true, firstLiveDate: "2026-11-27" })).toBe("today");
    expect(goLiveStage({ ...base, configured: true, firstLiveDate: "2026-11-20" })).toBe("live");
  });
  it("needs today's business date from the database", () => {
    expect(() => parseGoLive({ configured: false })).toThrow();
  });
});

describe("go-live migration", () => {
  const sql = read("20261128120000_phase11_go_live.sql");
  it("is the only writer: no table grant beyond select, and the commands are closed to anonymous callers", () => {
    expect(sql).toMatch(/revoke all on public\.operating_go_live from public, anon, authenticated, service_role;/);
    expect(sql).toMatch(/grant select on public\.operating_go_live to authenticated;/);
    expect(sql).not.toMatch(/grant (insert|update|delete)[^;]*operating_go_live/);
    expect(sql).toMatch(/has_permission\('admin\.config\.manage'\)/);
  });
  it("locks the settings once a day exists and audits each save", () => {
    expect(sql).toMatch(/if exists \(select 1 from public\.operating_days where branch_id = b\.id\) then\s+raise exception 'The first live day has opened/);
    expect(sql).toMatch(/write_audit\(b\.organization_id, 'administration', 'go_live\.saved'/);
  });
});

describe("audit history labels", () => {
  // Every action a migration writes must have a translated label, or the audit page shows a code.
  const all = readdirSync(migrations).filter((f) => f.endsWith(".sql")).map(read).join("\n");
  const literal = [...all.matchAll(/write_audit\([^;]*?'(administration|operation|security)',\s*'([a-z_]+\.[a-z_.]+)'/g)].map((m) => m[2] ?? "");
  // The daily close writes 'daily_close.' || p_command for each command it accepts.
  const phase4 = read("20261122001556_phase4_daily_operations.sql");
  const commandLists = [...phase4.matchAll(/p_command in \(([^)]*)\)/g)].map((m) => m[1]).join(",");
  const dailyClose = [...new Set([...commandLists.matchAll(/'([a-z_]+)'/g)].map((m) => `daily_close.${m[1]}`).concat("daily_close.count"))];

  it("finds the actions", () => {
    expect(literal).toContain("go_live.saved");
    expect(literal).toContain("report_export.request");
    expect(dailyClose).toEqual(expect.arrayContaining(["daily_close.save", "daily_close.close", "daily_close.late_remittance", "daily_close.approve"]));
    expect(dailyClose.length).toBe(13);
  });

  it("has a label for every one of them", () => {
    const missing = [...new Set([...literal, ...dailyClose])].filter((action) => auditActionKey(action) === null);
    expect(missing).toEqual([]);
  });
});

describe("server error log line (Phase 11 monitoring)", () => {
  it("keeps the route, code and digest and masks figures, e-mails and tokens", async () => {
    const { describeServerError } = await import("@/lib/error-report");
    const error = Object.assign(new Error("Amount 12345.50 for cashier@example.com refused, key fake_token_ABCDEFGHIJKLMNOPQRSTUVWX"), { code: "22023", digest: "123abc" });
    const line = describeServerError(error, { path: "/ar/daily-close?date=2026-11-02&amount=500", method: "POST" },
      { routePath: "/[locale]/daily-close", routeType: "action" }, new Date("2026-11-27T10:00:00Z"));
    expect(line).toEqual({
      event: "server_error", at: "2026-11-27T10:00:00.000Z", path: "/ar/daily-close", method: "POST",
      routePath: "/[locale]/daily-close", routeType: "action", error: "Error", code: "22023", digest: "123abc",
      message: "Amount # for [email] refused, key [token]",
    });
    expect(JSON.stringify(line)).not.toMatch(/12345|example\.com|2026-11-02|ABCDEFGH/);
  });
});
