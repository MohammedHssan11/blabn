"""Compares the exported Phase 10 workbooks with the owner's existing workbooks (private reference JSON).

    python -I -X utf8 scripts/phase10/compare_reports.py [reference.json] [exports-folder] [output.json]

Reports every field that matches and every difference with its cell, expected value, actual value and class.
The reference holds real figures: keep the reference and the output under outputs/ (never commit them).
"""
import json
import sys
from pathlib import Path

import openpyxl

root = Path(__file__).resolve().parents[2]
ref_path = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "outputs" / "phase10" / "workbook-reference.json"
files = Path(sys.argv[2]) if len(sys.argv) > 2 else root / "outputs" / "phase10" / "files"
out_path = Path(sys.argv[3]) if len(sys.argv) > 3 else root / "outputs" / "phase10" / "comparison.json"
ref = json.loads(ref_path.read_text(encoding="utf-8"))

compared, differences = 0, []


def check(report, where, field, expected, actual, tol=0.0, note=""):
    """Record one comparison. expected/actual may be None (blank)."""
    global compared
    compared += 1
    same = (expected is None and actual is None) or (
        expected is not None and actual is not None and abs(float(expected) - float(actual)) <= tol + 1e-9)
    if not same:
        differences.append({"report": report, "cell": where, "field": field, "expected": expected, "actual": actual, "note": note})


def sheet(path, name=None):
    wb = openpyxl.load_workbook(path, data_only=True)
    return wb[name] if name else wb.worksheets[0]


# -- 1. Daily Sales, October and November (both languages) -------------------------------------------------
# Columns of daily_sales@1.1.0, as in Abdo's sheet: B sales, C orders, D average, E cancellations, F hospitality,
# G expenses incl. the deposit, H deposit («كاش»), I its ratio, J card, K card ratio.
COLS = {"B": ("sales", 0), "C": ("orders", 0), "D": ("average", 0.005), "G": ("expenses_incl_bank", 0),
        "H": ("bank_cash", 0), "I": ("bank_ratio", 0.00006), "J": ("card", 0), "K": ("card_ratio", 0.00006)}
EXTRA_DAYS = {"2026-11-03", "2026-11-07", "2026-11-10"}  # entered for the comparison/Foodics checks, not in the Daily Sales workbook
for month in ("2026-10", "2026-11"):
    book = ref["daily_sales"][month]
    for lang in ("en", "ar"):
        ws = sheet(files / f"daily_sales_{month}_{lang}.xlsx")
        rows = {}
        for row in range(3, ws.max_row + 1):
            d = ws[f"A{row}"].value
            if hasattr(d, "date"):
                rows[str(d.date())] = row
            elif isinstance(d, str) and d[:2] == "20":
                rows[d[:10]] = row
        report = f"Daily Sales {month} ({lang})"
        for date, values in book["days"].items():
            row = rows.get(date)
            for col, (key, tol) in COLS.items():
                check(report, f"{col}{row}" if row else date, f"{date} {key}", values[key], ws[f"{col}{row}"].value if row else None, tol)
        for date, row in rows.items():
            if date not in book["days"] and date not in EXTRA_DAYS:
                for col, (key, _) in COLS.items():
                    check(report, f"{col}{row}", f"{date} {key} (a day with no figure: blank, never zero)", None, ws[f"{col}{row}"].value)
        if month == "2026-10":
            total_row = max(rows.values()) + 1
            for col, (key, tol) in COLS.items():
                check(report, f"{col}{total_row}", f"total {key}", book["total"][key], ws[f"{col}{total_row}"].value, max(tol, 0.005) if key == "average" else (0.00006 if "ratio" in key else 0))

# -- 2. Daily statement of 2 November (daily_statement@1.1.0: the original cells of tab «2») -------------------
stmt = ref["statement_2026_11_02"]
ws = sheet(files / "daily_statement_2026-11-02_en.xlsx", "2")
lines = [(ws[f"E{r}"].value, ws[f"D{r}"].value) for r in range(6, 27) if ws[f"D{r}"].value is not None]
expense_lines = [l for l in lines if l[0] != "Bank remittance"]
for i, e in enumerate(e for e in stmt["expenses"] if e["label"] != "توريد بنك"):
    check("Statement 2 Nov", f"D{6 + i}", f"expense line {i + 1} amount ({e['label'][:20]})", e["amount"], expense_lines[i][1] if i < len(expense_lines) else None)
    compared += 1
    if i < len(expense_lines) and (expense_lines[i][0] or "").strip() != e["label"]:
        differences.append({"report": "Statement 2 Nov", "cell": f"E{6 + i}", "field": "expense description", "expected": e["label"], "actual": expense_lines[i][0], "note": ""})
remittance = next(e["amount"] for e in stmt["expenses"] if e["label"] == "توريد بنك")
check("Statement 2 Nov", "D (Bank remittance line)", "bank remittance", remittance, next((v for t, v in lines if t == "Bank remittance"), None))
check("Statement 2 Nov", "D28", "total expenses including bank remittance", stmt["expenses_total"], ws["D28"].value)
check("Statement 2 Nov", "I21", "expenses including bank remittance («مصروفات»)", stmt["expenses_total"], ws["I21"].value)
check("Statement 2 Nov", "I20", "card/Visa", stmt["card"], ws["I20"].value)
check("Statement 2 Nov", "I23", "total amount", stmt["grand_total"], ws["I23"].value)
check("Statement 2 Nov", "I25", "system revenue", stmt["system_revenue"], ws["I25"].value)
check("Statement 2 Nov", "I17", "over/short at the count", stmt["over_short"], ws["I17"].value,
      note="The application adds the previous days' book balance to the expected cash; the workbook starts every day at zero.")
for face, v in ref["ledger_2026_11_02"]["denominations"].items():
    r = next((r for r in range(6, 14) if isinstance(ws[f"G{r}"].value, (int, float)) and float(ws[f"G{r}"].value) == float(face)), None)
    check("Statement 2 Nov", f"H{r}", f"count of {face} MAD notes", v["count"], ws[f"H{r}"].value if r else None)
check("Statement 2 Nov", "I15", "counted cash total", ref["ledger_2026_11_02"]["counted_total"], ws["I15"].value)

# -- 3. Yawmeya of 2 November (daily_ledger@1.1.0: the original cells of tab «2») -------------------------------
led = ref["ledger_2026_11_02"]
ws = sheet(files / "daily_ledger_2026-11-02_en.xlsx", "2")
check("Yawmeya 2 Nov", "E17", "total sales", led["total_sales"], ws["E17"].value)
check("Yawmeya 2 Nov", "E16", "evening sales", led["evening_sales"], ws["E16"].value)
check("Yawmeya 2 Nov", "F20", "card/Visa", led["card"], ws["F20"].value)
check("Yawmeya 2 Nov", "E42", "cash ledger opening balance (رصيد أمس)", led["opening"], ws["E42"].value,
      note="Book balance carried from earlier days; the workbook shows zero.")
check("Yawmeya 2 Nov", "E45", "cash ledger closing balance (رصيد اليوم)", led["closing"], ws["E45"].value,
      note="Book balance after the remittance of the counted cash; the workbook shows zero.")
check("Yawmeya 2 Nov", "F19", "paid out through purchasing custody (expenses + bank remittance = عهدة مشتريات)", led["purchasing_custody"], ws["F19"].value)
check("Yawmeya 2 Nov", "E56", "purchasing custody received (عهدة مشتريات)", led["purchasing_custody"], ws["E56"].value)
check("Yawmeya 2 Nov", "M20", "counted cash total", led["counted_total"], ws["M20"].value)
over = next((ws[f"B{r}"].value for r in range(92, ws.max_row + 1) if ws[f"A{r}"].value == "Over/short"), None)
check("Yawmeya 2 Nov", "details: Over/short", "over cash (اوفر كاش)", led["over_cash"], over,
      note="Same cause as the statement: the carried balance. The original adds it at E21; the application keeps it out of the book totals (D-1).")

# -- 4. Weekly comparison of 10 November against 3 November ----------------------------------------------------
week = ref["weekly_comparison_2026_11_10"]
# sales_comparison@1.1.0: the first tab is the original block layout; the detailed table is the second.
ws = openpyxl.load_workbook(files / "sales_comparison_week_en.xlsx", data_only=True).worksheets[1]
for key, label in (("total", "Total of selected branches"), ("alquds", "Al Quds"), ("maarif", "Maarif"), ("bourgogne", "Bourgogne")):
    w = week[key]
    matching = [cell.row for cell in ws["A"] if cell.value == label]
    row = matching[0] if len(matching) == 1 else None
    for col, field, tol in (("C", "sales", 0), ("D", "orders", 0), ("G", "prior_sales", 0),
                            ("H", "prior_orders", 0), ("L", "ratio", 0.00006)):
        where = f"{col}{row}" if row else label
        check("Weekly comparison", where, f"{label} {field}", w[field], ws[where].value if row else None,
              tol, note="Expected one matching branch row" if row is None else "")

out_path.write_text(json.dumps({"compared": compared, "differences": differences}, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"{compared} comparisons, {len(differences)} differences -> {out_path}")
for d in differences:
    print(f"  {d['report']} {d['cell']} {d['field']}: expected {d['expected']!r}, actual {d['actual']!r}  {d['note']}")
