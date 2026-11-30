import type { Family } from "./model";

/**
 * Versions recorded with every export.
 *
 * TEMPLATE_VERSIONS: the layout of each family (sheets, columns, labels, number formats). A change to
 * a template changes its fingerprint (tests/exports.test.ts recomputes it from the template spec and
 * the labels it uses) and must come with a new version here, so an earlier file's layout stays
 * identifiable from its record.
 *
 * CALC_RULES_VERSION: the calculation rules the workbook applies on top of the saved values
 * (docs/phase9/EXCEL_REPORTS.md, "Calculation rules"). Change it with any rule.
 */
export const TEMPLATE_VERSIONS: Readonly<Record<Family, string>> = {
  sales_comparison: "sales_comparison@1.1.0",
  daily_sales: "daily_sales@1.1.0",
  daily_statement: "daily_statement@1.1.0",
  daily_ledger: "daily_ledger@1.1.0",
  inventory: "inventory@1.1.0",
};

/** Pinned fingerprints of the template specs (see tests/exports.test.ts, "templates are versioned"). */
export const TEMPLATE_FINGERPRINTS: Readonly<Record<Family, string>> = {
  sales_comparison: "db9c07a72bfe08cd",
  daily_sales: "a7bd07d5d3f6397e",
  daily_statement: "76a0a715e9db10e0",
  daily_ledger: "fcbf941399851db5",
  inventory: "c97181f304bd4a5a",
};

export const CALC_RULES_VERSION = "p9-calc-2026.11.25";
