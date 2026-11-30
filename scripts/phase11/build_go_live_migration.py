"""Keep the daily-close command in the Phase 11 go-live migration equal to its Phase 4 body.

The go-live migration replaces app_private.operating_command. Its body must be the Phase 4 body with
exactly two changes: one added declaration and the first-day block (go-live date and balances).
This script rebuilds that section from the Phase 4 migration. With --check it only compares and exits
with 1 when the migration differs (run it after any edit to either file).

Usage: python -I -X utf8 scripts/phase11/build_go_live_migration.py [--check]
"""
from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
PHASE4 = ROOT / "supabase" / "migrations" / "20261122001556_phase4_daily_operations.sql"
TARGET = ROOT / "supabase" / "migrations" / "20261128120000_phase11_go_live.sql"
BEGIN = "-- ------------------------------------------------------------------ the daily close, from the Phase 4 body\n"
END = "\n-- ------------------------------------------------------------------ grants\n"

OLD_FIRST = """  if d.id is null then
    if p_command <> 'save' then raise exception 'Save the draft first' using errcode = '22023'; end if;
    if not exists (select 1 from public.operating_days where branch_id = b.id) then
      insert into public.operating_days (branch_id, business_date, first_cash, first_custody)
      values (b.id, p_date, app_private.operating_amount(p_payload, 'openingCash', true),
              app_private.operating_amount(p_payload, 'openingCustody', true)) returning * into d;
    else"""

NEW_FIRST = """  if d.id is null then
    if p_command <> 'save' then raise exception 'Save the draft first' using errcode = '22023'; end if;
    -- Phase 11: live records start on the first live business date with the reviewed opening balances.
    select * into go from public.operating_go_live where branch_id = b.id;
    if go.branch_id is not null and p_date < go.first_live_date then
      raise exception 'This date is before the first live business date' using errcode = 'CT111';
    end if;
    if not exists (select 1 from public.operating_days where branch_id = b.id) then
      if go.branch_id is null then
        raise exception 'Set the first live business date and opening balances first' using errcode = 'CT110';
      end if;
      if p_date <> go.first_live_date then
        raise exception 'The first live day must be the first live business date' using errcode = 'CT111';
      end if;
      -- Opening balances come only from the reviewed go-live settings. A copy sent with the first
      -- draft (older clients and scripts) is accepted only when it states the same amounts.
      if ((p_payload ->> 'openingCash') is not null and app_private.operating_amount(p_payload, 'openingCash', true) <> go.opening_cash)
         or ((p_payload ->> 'openingCustody') is not null and app_private.operating_amount(p_payload, 'openingCustody', true) <> go.opening_custody) then
        raise exception 'Opening balances come from the go-live settings' using errcode = 'CT113';
      end if;
      insert into public.operating_days (branch_id, business_date, first_cash, first_custody)
      values (b.id, p_date, go.opening_cash, go.opening_custody) returning * into d;
    else"""

OLD_DECL = "  request_hash bytea;\nbegin"
NEW_DECL = "  request_hash bytea;\n  go public.operating_go_live%rowtype;\nbegin"
HEADER = ("-- Generated from 20261122001556_phase4_daily_operations.sql; only the first-day block and one\n"
          "-- declaration differ (see scripts/phase11/build_go_live_migration.py --check).\n")


def read(path: pathlib.Path) -> str:
    return path.read_text(encoding="utf8").replace("\r\n", "\n")


def expected_body() -> str:
    src = read(PHASE4)
    start = src.index("create function app_private.operating_command(")
    end = src.index("create function public.app_operating_command(")
    body = src[start:end].rstrip() + "\n"
    for old, new in ((OLD_FIRST, NEW_FIRST), (OLD_DECL, NEW_DECL)):
        if body.count(old) != 1:
            raise SystemExit(f"The Phase 4 body no longer contains the expected text: {old[:60]!r}")
        body = body.replace(old, new)
    return body.replace("create function app_private.operating_command(",
                        "create or replace function app_private.operating_command(", 1)


def main() -> int:
    target = read(TARGET)
    head, rest = target.split(BEGIN, 1)
    _, tail = rest.split(END, 1)
    rebuilt = head + BEGIN + HEADER + expected_body() + END + tail
    if "--check" in sys.argv:
        if rebuilt != target:
            print("The go-live migration's daily-close command differs from the generated body.")
            return 1
        print("Go-live migration: daily-close command matches the Phase 4 body plus the two changes.")
        return 0
    TARGET.write_text(rebuilt, encoding="utf8", newline="\n")
    print(f"Rewrote {TARGET.name}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
