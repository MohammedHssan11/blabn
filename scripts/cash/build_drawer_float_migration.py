"""Keep the daily-close command in the drawer-float migration equal to its Phase 11 body plus the cash rule.

The drawer-float migration replaces app_private.operating_command again. Its body must be the Phase 11
go-live body with exactly these changes: three declarations, reading the go-live row under the branch
lock, the two drawer floats in the count, a 31-day window for a deposit recorded after the close, floats
required at the close of a live branch, and the pending-deposit guard. This script rebuilds that section
from the Phase 11 migration. With --check it only compares and exits with 1 when the migration differs.

Usage: python -I -X utf8 scripts/cash/build_drawer_float_migration.py [--check]
"""
from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SOURCE = ROOT / "supabase" / "migrations" / "20261128120000_phase11_go_live.sql"
TARGET = ROOT / "supabase" / "migrations" / "20261204090000_cash_drawer_floats.sql"
BEGIN = ("-- Generated from 20261128120000_phase11_go_live.sql; only the marked drawer-float changes differ\n"
         "-- (see scripts/cash/build_drawer_float_migration.py --check).\n")
END = "\n-- ------------------------------------------------------------------ grants\n"

CHANGES = [
    # Declarations.
    ("  go public.operating_go_live%rowtype;\nbegin",
     "  go public.operating_go_live%rowtype;\n  drawer_1 bigint;\n  drawer_2 bigint;\n  pending bigint;\nbegin"),
    # The go-live row decides whether floats are required; read it under the branch lock.
    ("  perform 1 from public.branches where id = b.id for update;\n",
     "  perform 1 from public.branches where id = b.id for update;\n"
     "  -- Drawer floats: a branch whose go-live opening is recorded per drawer records the floats at each count.\n"
     "  select * into go from public.operating_go_live where branch_id = b.id;\n"),
    # The count records the cash left in drawer 1 and drawer 2.
    ("""    day_data := jsonb_set(day_data, '{count}', jsonb_build_object('local', local_time,
      'at', actual_time, 'counter', person, 'recorder', caller, 'recorderName', actor,
      'quantities', p_payload -> 'quantities', 'total', count_total));""",
     """    -- Drawer floats: the actual cash left in each drawer for the next business day.
    drawer_1 := app_private.operating_amount(p_payload, 'drawer1');
    drawer_2 := app_private.operating_amount(p_payload, 'drawer2');
    if (drawer_1 is null) <> (drawer_2 is null) or (go.opening_drawer_1 is not null and drawer_1 is null)
       or drawer_1 + drawer_2 > count_total then
      raise exception 'Record the cash left in each drawer, up to the counted total' using errcode = 'CT114';
    end if;
    day_data := jsonb_set(day_data, '{count}', jsonb_build_object('local', local_time,
      'at', actual_time, 'counter', person, 'recorder', caller, 'recorderName', actor,
      'quantities', p_payload -> 'quantities', 'total', count_total,
      'drawers', case when drawer_1 is null then null else jsonb_build_object('1', drawer_1, '2', drawer_2) end,
      'floatTotal', drawer_1 + drawer_2));"""),
    # A deposit is recorded when it actually occurs, which can be after the next business day.
    ("       or value <= 0 or actual_time > now_at or (actual_time at time zone b.timezone)::date not between p_date and p_date + 1\n",
     "       or value <= 0 or actual_time > now_at or (actual_time at time zone b.timezone)::date not between p_date\n"
     "          and p_date + (case when p_command = 'late_remittance' then 31 else 1 end)\n"),
    # A live branch closes only with both floats recorded.
    ("""        raise exception 'Sales, payments, cashier and a physical count are required' using errcode = '22023';
      end if;
""",
     """        raise exception 'Sales, payments, cashier and a physical count are required' using errcode = '22023';
      end if;
      -- Drawer floats: they become the next business day's opening.
      if go.opening_drawer_1 is not null and (day_data -> 'count' ->> 'floatTotal') is null then
        raise exception 'Record the cash left in each drawer before the close' using errcode = 'CT114';
      end if;
"""),
    # The floats and the deposits after the count never exceed the cash counted.
    ("  select o.cash, o.custody into start_cash, start_custody\n",
     "  -- Drawer floats: the cash set aside for the bank cannot go below zero.\n"
     "  pending := app_private.operating_pending_deposit(day_data);\n"
     "  if pending < 0 then\n"
     "    raise exception 'The drawer floats and deposits exceed the counted cash' using errcode = 'CT115';\n"
     "  end if;\n"
     "  select o.cash, o.custody into start_cash, start_custody\n"),
]


def read(path: pathlib.Path) -> str:
    return path.read_text(encoding="utf8").replace("\r\n", "\n")


def expected_body() -> str:
    src = read(SOURCE)
    start = src.index("create or replace function app_private.operating_command(")
    end = src.index("\n-- ------------------------------------------------------------------ grants\n")
    body = src[start:end].rstrip() + "\n"
    for old, new in CHANGES:
        if body.count(old) != 1:
            raise SystemExit(f"The Phase 11 body no longer contains the expected text: {old[:60]!r}")
        body = body.replace(old, new)
    return body


def main() -> int:
    target = read(TARGET)
    head, rest = target.split(BEGIN, 1)
    _, tail = rest.split(END, 1)
    rebuilt = head + BEGIN + expected_body() + END + tail
    if "--check" in sys.argv:
        if rebuilt != target:
            print("The drawer-float migration's daily-close command differs from the generated body.")
            return 1
        print("Drawer-float migration: daily-close command matches the Phase 11 body plus the cash-rule changes.")
        return 0
    TARGET.write_text(rebuilt, encoding="utf8", newline="\n")
    print(f"Rewrote {TARGET.name}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
