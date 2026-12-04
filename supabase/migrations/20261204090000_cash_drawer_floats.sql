-- Abdo's cash rule (confirmed for the Maarif pilot, December 2026): at the close Abdo counts the cash
-- and leaves an actual float in each of the two cash drawers (normally MAD 500 + MAD 500). Those
-- confirmed amounts are the next business day's physical opening. The day's shortage or overage stays on
-- the day that was counted, and the cash set aside for the bank stays separate from the drawers until the
-- deposit actually happens and is recorded.
--
-- Until now the next day opened with the cash ledger's book balance (decision D-1 in
-- docs/phase10/WEB_VALIDATION.md), so each day's variance was carried into every later day. This migration:
--   1. records the cash left in drawer 1 and drawer 2 with the physical count (count.drawers and
--      count.floatTotal inside the immutable revision). The amounts may differ from 500 and are
--      required once the go-live opening is recorded per drawer (older rehearsal databases keep the
--      earlier rule); a count may not leave more than it counted;
--   2. opens the next day with the float of the most recent closed day before it (at the report basis),
--      then adds any later closed day's book movement. Days closed without floats (every close before
--      this migration) keep the earlier book carry-forward, so historical closes and exports are unchanged;
--   3. derives the pending bank deposit: the counted cash, plus receipts and less expenses and deposits
--      after the count, less the floats. A deposit is recorded when it actually occurs (now up to 31 days
--      after the business date) and may not exceed the pending amount;
--   4. records the go-live opening cash per drawer, reconciled to the branch total.
-- Retries reuse the request identifier and the branch lock, so a close, an opening or a deposit is
-- recorded once. Amounts are centimes.

-- ------------------------------------------------------------------ 4. go-live opening per drawer
alter table public.operating_go_live
  add column opening_drawer_1 bigint check (opening_drawer_1 between 0 and 99999999999999),
  add column opening_drawer_2 bigint check (opening_drawer_2 between 0 and 99999999999999),
  add constraint operating_go_live_drawers_reconcile check (
    (opening_drawer_1 is null and opening_drawer_2 is null)
    or (opening_drawer_1 is not null and opening_drawer_2 is not null
        and opening_drawer_1 + opening_drawer_2 = opening_cash));
comment on column public.operating_go_live.opening_drawer_1 is
  'Cash confirmed in drawer 1 at the first live opening (centimes). Drawer 1 + drawer 2 = opening_cash.';
comment on column public.operating_go_live.opening_drawer_2 is
  'Cash confirmed in drawer 2 at the first live opening (centimes). Drawer 1 + drawer 2 = opening_cash.';

drop function public.app_operating_go_live_save(text, integer, date, bigint, bigint, text);

create function public.app_operating_go_live_save(
  p_branch text, p_expected_revision integer, p_first_live_date date,
  p_drawer_1 bigint, p_drawer_2 bigint, p_opening_custody bigint, p_evidence text
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  b public.branches%rowtype;
  g public.operating_go_live%rowtype;
  s public.comparison_branch_settings%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_evidence text := btrim(coalesce(p_evidence, ''));
begin
  if auth.uid() is null or not app_private.has_permission('admin.config.manage') then
    raise exception 'Configuration permission required' using errcode = '42501';
  end if;
  select * into b from public.branches
  where organization_id = app_private.current_org() and code = p_branch and operates_in_app;
  if not found then
    raise exception 'Unknown operating branch' using errcode = '22023';
  end if;
  if p_expected_revision is null or p_expected_revision < 0 or p_first_live_date is null
     or not isfinite(p_first_live_date) or p_first_live_date < date '2000-01-01'
     or p_drawer_1 is null or p_drawer_1 not between 0 and 99999999999999
     or p_drawer_2 is null or p_drawer_2 not between 0 and 99999999999999
     or p_drawer_1 + p_drawer_2 > 99999999999999
     or p_opening_custody is null or p_opening_custody not between 0 and 99999999999999
     or length(v_evidence) not between 1 and 500 then
    raise exception 'Invalid go-live settings' using errcode = '22023';
  end if;

  -- The same branch lock as the daily close, so a first day and a change cannot cross.
  perform 1 from public.branches where id = b.id for update;
  if exists (select 1 from public.operating_days where branch_id = b.id) then
    raise exception 'The first live day has opened; the go-live settings are locked' using errcode = 'CT112';
  end if;

  select * into g from public.operating_go_live where branch_id = b.id for update;
  if coalesce(g.revision, 0) <> p_expected_revision then
    raise exception 'The go-live settings changed' using errcode = '40001';
  end if;
  v_before := case when g.branch_id is null then null else jsonb_build_object('first_live_date', g.first_live_date,
    'opening_cash', g.opening_cash, 'opening_drawer_1', g.opening_drawer_1, 'opening_drawer_2', g.opening_drawer_2,
    'opening_custody', g.opening_custody, 'evidence', g.evidence) end;

  if g.branch_id is null then
    insert into public.operating_go_live (branch_id, first_live_date, opening_cash, opening_drawer_1, opening_drawer_2,
      opening_custody, evidence, revision, updated_by)
    values (b.id, p_first_live_date, p_drawer_1 + p_drawer_2, p_drawer_1, p_drawer_2,
      p_opening_custody, v_evidence, 1, auth.uid()) returning * into g;
  else
    update public.operating_go_live set first_live_date = p_first_live_date, opening_cash = p_drawer_1 + p_drawer_2,
      opening_drawer_1 = p_drawer_1, opening_drawer_2 = p_drawer_2,
      opening_custody = p_opening_custody, evidence = v_evidence, revision = g.revision + 1,
      updated_by = auth.uid(), updated_at = clock_timestamp()
    where branch_id = b.id returning * into g;
  end if;

  select * into s from public.comparison_branch_settings where branch_id = b.id for update;
  if not found then
    insert into public.comparison_branch_settings (branch_id, live_from, revision, updated_by)
    values (b.id, p_first_live_date, 1, auth.uid());
  elsif s.live_from is distinct from p_first_live_date then
    update public.comparison_branch_settings set live_from = p_first_live_date, revision = s.revision + 1,
      updated_by = auth.uid(), updated_at = now()
    where branch_id = b.id;
  end if;

  v_after := jsonb_build_object('first_live_date', g.first_live_date, 'opening_cash', g.opening_cash,
    'opening_drawer_1', g.opening_drawer_1, 'opening_drawer_2', g.opening_drawer_2,
    'opening_custody', g.opening_custody, 'evidence', g.evidence);
  perform app_private.write_audit(b.organization_id, 'administration', 'go_live.saved', 'branch', b.id::text,
    b.code, b.id, jsonb_build_object('revision', g.revision, 'before', v_before, 'after', v_after));
  return jsonb_build_object('revision', g.revision);
end;
$$;

create or replace function public.app_operating_go_live(p_branch text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  b public.branches%rowtype;
  g public.operating_go_live%rowtype;
  v_first date;
  v_name text;
begin
  select * into b from public.branches
  where organization_id = app_private.current_org() and code = p_branch and operates_in_app;
  if not found or not (app_private.has_permission('daily_close.view', b.id)
       or app_private.has_permission('admin.config.manage')) then
    raise exception 'Daily close access required' using errcode = '42501';
  end if;
  select * into g from public.operating_go_live where branch_id = b.id;
  select min(d.business_date) into v_first from public.operating_days d where d.branch_id = b.id;
  select e.full_name into v_name from public.staff_accounts s join public.employees e on e.id = s.employee_id
  where s.user_id = g.updated_by;
  return jsonb_build_object(
    'configured', g.branch_id is not null,
    'firstLiveDate', g.first_live_date,
    'openingCash', g.opening_cash,
    'openingDrawer1', g.opening_drawer_1,
    'openingDrawer2', g.opening_drawer_2,
    'openingCustody', g.opening_custody,
    'evidence', g.evidence,
    'revision', coalesce(g.revision, 0),
    'updatedBy', v_name,
    'updatedLocal', to_char(g.updated_at at time zone b.timezone, 'YYYY-MM-DD"T"HH24:MI'),
    'firstDay', v_first,
    'locked', v_first is not null,
    'today', public.business_date_of(clock_timestamp(), b.timezone, b.business_day_rollover));
end;
$$;

-- ------------------------------------------------------------------ 2. the next day opens with the floats
create or replace function app_private.operating_openings(p_branch uuid, p_date date, p_basis bigint)
returns table (cash bigint, custody bigint)
language sql stable set search_path = '' as $$
  with days as (
    select d.business_date, d.first_cash, d.first_custody, v.state, v.cash_change, v.custody_change,
           case when d.business_date < p_date and v.state in ('closed', 'corrected')
                then (v.data -> 'count' ->> 'floatTotal')::bigint end as float_total
    from public.operating_days d
    cross join lateral (
      select r.state, r.cash_change, r.custody_change, r.data
      from public.operating_day_revisions r
      where r.day_id = d.id and r.id <= p_basis and r.effective
      order by r.id desc limit 1
    ) v
    where d.branch_id = p_branch and d.business_date <= p_date
  ), anchor as (
    select x.business_date, x.float_total from days x where x.float_total is not null
    order by x.business_date desc limit 1
  )
  select coalesce((select a.float_total from anchor a), (select coalesce(sum(x.first_cash), 0) from days x))::bigint
         + coalesce((select sum(x.cash_change) from days x
             where x.business_date < p_date and x.state in ('closed', 'corrected')
               and x.business_date > coalesce((select a.business_date from anchor a), '-infinity'::date)), 0)::bigint,
         (select coalesce(sum(x.first_custody), 0) from days x)::bigint
         + coalesce((select sum(x.custody_change) from days x
             where x.business_date < p_date and x.state in ('closed', 'corrected')), 0)::bigint;
$$;

-- ------------------------------------------------------------------ 3. the cash set aside for the bank
create function app_private.operating_pending_deposit(p_data jsonb)
returns bigint language sql stable set search_path = '' as $$
  select case when p_data -> 'count' ->> 'floatTotal' is null then null
    else (p_data -> 'count' ->> 'total')::bigint - (p_data -> 'count' ->> 'floatTotal')::bigint + coalesce((
      select sum(case when row ->> 'kind' = 'cash_receipt' then (row ->> 'amount')::bigint
                      else -(row ->> 'amount')::bigint end)::bigint
      from jsonb_array_elements(p_data -> 'entries') row
      where row ->> 'kind' in ('cash_receipt', 'cash_expense', 'remittance')
        and not (row ? 'reversedBy')
        and (row ->> 'at')::timestamptz > (p_data -> 'count' ->> 'at')::timestamptz
    ), 0) end;
$$;

-- The Phase 4 summary plus the two drawer floats, their total and the pending deposit (blank when the
-- count recorded no floats). Every other figure is unchanged.
create or replace function app_private.operating_summary(p_data jsonb, p_cash bigint, p_custody bigint, p_expected bigint)
returns jsonb language sql stable set search_path = '' as $$
  with entries as (
    select row ->> 'kind' as kind, (row ->> 'amount')::bigint as amount,
           (row ->> 'at')::timestamptz as at
    from jsonb_array_elements(p_data -> 'entries') row
    where not (row ? 'reversedBy')
  ), amounts as (
    select coalesce(sum(amount) filter (where kind = 'cash_expense'), 0)::bigint as expense,
           coalesce(sum(amount) filter (where kind = 'cash_receipt'), 0)::bigint as receipt,
           coalesce(sum(amount) filter (where kind = 'remittance'), 0)::bigint as remittance,
           coalesce(sum(amount) filter (where kind = 'custody_receipt'), 0)::bigint as custody_in,
           coalesce(sum(amount) filter (where kind = 'custody_expense'), 0)::bigint as custody_out,
           coalesce(sum(amount) filter (where kind = 'cash_expense' and at <= (p_data -> 'count' ->> 'at')::timestamptz), 0)::bigint as expense_at_count
    from entries
  )
  select jsonb_build_object(
    'openingCash', p_cash, 'closingCash', p_cash + (p_data ->> 'posCash')::bigint + receipt - expense - remittance,
    'openingCustody', p_custody, 'closingCustody', p_custody + custody_in - custody_out,
    'expenses', expense, 'receipts', receipt, 'remittances', remittance,
    'custodyReceipts', custody_in, 'custodyExpenses', custody_out,
    'expected', p_expected, 'variance', (p_data -> 'count' ->> 'total')::bigint - p_expected,
    'statementTotal', (p_data -> 'count' ->> 'total')::bigint + (p_data ->> 'card')::bigint + expense_at_count,
    'average', round((p_data ->> 'sales')::numeric / nullif((p_data ->> 'orders')::numeric, 0)),
    'cardRatio', round((p_data ->> 'card')::numeric * 10000 / nullif((p_data ->> 'sales')::numeric, 0)),
    'remittanceRatio', round(remittance::numeric * 10000 / nullif((p_data ->> 'sales')::numeric, 0)),
    'drawer1', (p_data -> 'count' -> 'drawers' ->> '1')::bigint,
    'drawer2', (p_data -> 'count' -> 'drawers' ->> '2')::bigint,
    'floatTotal', (p_data -> 'count' ->> 'floatTotal')::bigint,
    'pendingDeposit', app_private.operating_pending_deposit(p_data)
  ) from amounts;
$$;

-- ------------------------------------------------------------------ 1. and 3. the daily close command
-- Generated from 20261128120000_phase11_go_live.sql; only the marked drawer-float changes differ
-- (see scripts/cash/build_drawer_float_migration.py --check).
create or replace function app_private.operating_command(
  p_branch text, p_date date, p_command text, p_expected_revision integer, p_request uuid, p_payload jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  b public.branches%rowtype;
  d public.operating_days%rowtype;
  last_row public.operating_day_revisions%rowtype;
  saved public.operating_day_revisions%rowtype;
  current_row public.operating_day_revisions%rowtype;
  caller uuid := auth.uid();
  actor text;
  action text := p_command;
  proposal boolean := p_command = 'propose';
  is_effective boolean := true;
  calc_count boolean := false;
  proposed_expected bigint;
  reason text;
  source_revision integer;
  state text;
  close_time timestamptz;
  actual_time timestamptz;
  local_time text;
  now_at timestamptz;
  today date;
  day_data jsonb;
  entry jsonb;
  line jsonb;
  updated_rows jsonb;
  denomination text;
  quantity bigint;
  count_total bigint;
  kind text;
  value bigint;
  expense_account text;
  bank_reference text;
  person_id uuid;
  person jsonb;
  start_cash bigint;
  start_custody bigint;
  expected bigint;
  metrics jsonb;
  net_sales bigint;
  cash bigint;
  card bigint;
  morning bigint;
  evening bigint;
  orders bigint;
  target text;
  request_hash bytea;
  go public.operating_go_live%rowtype;
  drawer_1 bigint;
  drawer_2 bigint;
  pending bigint;
begin
  if caller is null or p_request is null or p_date is null or not isfinite(p_date)
     or p_expected_revision is null or p_expected_revision < 0 or p_command is null
     or jsonb_typeof(p_payload) is distinct from 'object'
     or pg_column_size(p_payload) > 16384 then
    raise exception 'Invalid daily close request' using errcode = '22023';
  end if;

  select * into b from public.branches
  where organization_id = app_private.current_org() and code = p_branch and operates_in_app;
  if not found or not app_private.has_permission('daily_close.view', b.id) then
    raise exception 'Daily close access required' using errcode = '42501';
  end if;

  if p_command in ('close', 'return', 'propose', 'approve', 'reject', 'late_remittance') then
    if not app_private.has_permission('daily_close.close', b.id) then
      raise exception 'Branch close permission required' using errcode = '42501';
    end if;
  elsif p_command = 'count' then
    if not (app_private.has_permission('cash_count.enter', b.id) or app_private.has_permission('daily_close.close', b.id)) then
      raise exception 'Count permission required' using errcode = '42501';
    end if;
  elsif p_command in ('save', 'entry', 'cancel_order', 'reverse_entry', 'reverse_cancellation', 'submit') then
    if not app_private.has_permission('daily_close.draft', b.id) then
      raise exception 'Draft permission required' using errcode = '42501';
    end if;
  else
    raise exception 'Unknown daily close command' using errcode = '22023';
  end if;

  -- Branch serialization also protects the carry-forward chain when different days are edited.
  perform 1 from public.branches where id = b.id for update;
  -- Drawer floats: a branch whose go-live opening is recorded per drawer records the floats at each count.
  select * into go from public.operating_go_live where branch_id = b.id;
  now_at := clock_timestamp();
  today := public.business_date_of(now_at, b.timezone, b.business_day_rollover);
  if p_date > today or p_date < date '0001-01-01' then
    raise exception 'Business day has not started' using errcode = '22023';
  end if;

  request_hash := sha256(convert_to(p_payload::text, 'UTF8'));
  select * into d from public.operating_days where branch_id = b.id and business_date = p_date;
  select * into saved from public.operating_day_revisions where branch_id = b.id and request_id = p_request;
  if found then
    if saved.day_id is distinct from d.id or saved.actor_id <> caller or saved.command <> p_command
       or saved.request_hash <> request_hash or coalesce(saved.previous_revision, 0) <> p_expected_revision then
      raise exception 'Request identifier already used' using errcode = '23505';
    end if;
    return jsonb_build_object('revision', saved.revision, 'basis', saved.id);
  end if;

  select * into last_row from public.operating_day_revisions where day_id = d.id order by revision desc limit 1;
  if coalesce(last_row.revision, 0) <> p_expected_revision then
    raise exception 'Daily close revision has changed' using errcode = '40001';
  end if;
  select * into current_row from public.operating_day_revisions
  where day_id = d.id and effective order by revision desc limit 1;
  day_data := coalesce(current_row.data, '{"entries":[],"cancellations":[]}'::jsonb);
  state := coalesce(current_row.state, 'draft');
  close_time := current_row.closed_at;
  expected := current_row.expected_at_count;

  if d.id is null then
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
    else
      if p_date < (select min(business_date) from public.operating_days where branch_id = b.id)
         or exists (select 1 from public.operating_days x
            join public.operating_day_revisions r on r.day_id = x.id
            where x.branch_id = b.id and x.business_date > p_date and r.command = 'close') then
        raise exception 'Cannot insert a day before an already posted day' using errcode = '22023';
      end if;
      insert into public.operating_days (branch_id, business_date) values (b.id, p_date) returning * into d;
    end if;
  end if;

  if last_row.command = 'propose' and p_command not in ('approve', 'reject') then
    raise exception 'Resolve the pending correction first' using errcode = '22023';
  end if;

  if proposal then
    action := coalesce(p_payload ->> 'change', '');
    reason := btrim(coalesce(p_payload ->> 'reason', ''));
    if state not in ('closed', 'corrected') or length(reason) not between 1 and 500
       or action not in ('save', 'count', 'entry', 'reverse_entry', 'cancel_order', 'reverse_cancellation') then
      raise exception 'A posted day, correction reason and supported change are required' using errcode = '22023';
    end if;
    source_revision := current_row.revision;
    is_effective := false;
  elsif p_command in ('approve', 'reject') then
    if last_row.command is distinct from 'propose' then
      raise exception 'There is no pending correction' using errcode = '22023';
    end if;
    source_revision := last_row.revision;
    reason := last_row.reason;
    if p_command = 'approve' then
      day_data := last_row.data;
      state := 'corrected';
      expected := last_row.expected_at_count;
      calc_count := last_row.count_recomputed;
      proposed_expected := last_row.expected_at_count;
    else
      is_effective := false;
    end if;
  elsif p_command = 'late_remittance' then
    if state not in ('closed', 'corrected') then
      raise exception 'A paid bank remittance requires a posted day' using errcode = '22023';
    end if;
    action := 'entry';
    source_revision := current_row.revision;
  elsif p_command in ('save', 'entry', 'cancel_order', 'reverse_entry', 'reverse_cancellation', 'submit') and state <> 'draft' then
    raise exception 'Return the day to draft to edit it' using errcode = '22023';
  elsif p_command = 'count' and state not in ('draft', 'awaiting_review') then
    raise exception 'A posted count must be corrected' using errcode = '22023';
  end if;

  select e.full_name into actor from public.staff_accounts s join public.employees e on e.id = s.employee_id
  where s.user_id = caller;

  if action = 'save' then
    net_sales := app_private.operating_amount(p_payload, 'sales');
    morning := app_private.operating_amount(p_payload, 'morning');
    evening := app_private.operating_amount(p_payload, 'evening');
    cash := app_private.operating_amount(p_payload, 'posCash');
    card := app_private.operating_amount(p_payload, 'card');
    orders := app_private.operating_amount(p_payload, 'orders');
    if orders > 2147483647
       or (morning + evening is not null and net_sales is not null and morning + evening <> net_sales)
       or (cash + card is not null and net_sales is not null and cash + card <> net_sales)
       or (proposal and (net_sales is null or cash is null or card is null))
       or length(coalesce(p_payload ->> 'notes', '')) > 500
       or coalesce(p_payload ->> 'shift', '') not in ('', 'morning', 'evening', 'both') then
      raise exception 'Invalid sales, payments, orders or notes' using errcode = '22023';
    end if;
    person_id := nullif(p_payload ->> 'cashier', '')::uuid;
    if person_id is not null and person_id is not distinct from (day_data -> 'cashier' ->> 'id')::uuid then
      person := day_data -> 'cashier';
    elsif person_id is not null then
      select jsonb_build_object('id', x.user_id, 'name', x.name, 'role', x.role) into person
      from app_private.operating_people(b.id) x where x.user_id = person_id and x.role = 'cashier';
      if not found then raise exception 'Select a branch cashier' using errcode = '22023'; end if;
    end if;
    if proposal and person is null then
      raise exception 'A posted day needs a cashier' using errcode = '22023';
    end if;
    calc_count := (day_data ->> 'posCash')::bigint is distinct from cash
      or ((day_data ->> 'sales') is null) <> (net_sales is null);
    day_data := day_data || jsonb_build_object('sales', net_sales, 'morning', morning, 'evening', evening,
      'posCash', cash, 'card', card, 'orders', orders, 'cashier', person, 'shift', p_payload ->> 'shift',
      'notes', btrim(coalesce(p_payload ->> 'notes', '')));

  elsif action = 'count' then
    local_time := p_payload ->> 'local';
    actual_time := app_private.operating_local_instant(local_time, b.timezone);
    if actual_time > now_at or (actual_time at time zone b.timezone)::date not between p_date and p_date + 1
       or (actual_time at time zone b.timezone) < p_date + b.business_day_rollover
       or jsonb_typeof(p_payload -> 'quantities') is distinct from 'object'
       or p_payload -> 'quantities' = '{}'::jsonb then
      raise exception 'Invalid count time or denominations' using errcode = '22023';
    end if;
    if proposal and actual_time > close_time then
      raise exception 'Count time cannot follow the close' using errcode = '22023';
    end if;
    person_id := (p_payload ->> 'counter')::uuid;
    if person_id is not null and person_id = (day_data -> 'count' -> 'counter' ->> 'id')::uuid then
      person := day_data -> 'count' -> 'counter';
    else
      select jsonb_build_object('id', x.user_id, 'name', x.name, 'role', x.role) into person
      from app_private.operating_people(b.id) x where x.user_id = person_id and x.role = 'manager';
      if not found then raise exception 'Select the manager who counted' using errcode = '22023'; end if;
    end if;
    count_total := 0;
    for denomination in select jsonb_object_keys(p_payload -> 'quantities') loop
      if denomination not in ('1','5','10','20','50','100','200','500','1000','2000','5000','10000','20000') then
        raise exception 'Unknown MAD denomination' using errcode = '22023';
      end if;
      quantity := app_private.operating_amount(p_payload -> 'quantities', denomination, true);
      if quantity > 100000000 then raise exception 'Invalid denomination quantity' using errcode = '22023'; end if;
      count_total := count_total + denomination::bigint * quantity;
    end loop;
    -- Drawer floats: the actual cash left in each drawer for the next business day.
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
      'floatTotal', drawer_1 + drawer_2));
    calc_count := true;

  elsif action = 'entry' then
    kind := case when p_command = 'late_remittance' then 'remittance' else p_payload ->> 'kind' end;
    value := app_private.operating_amount(p_payload, 'amount', true);
    local_time := p_payload ->> 'local';
    actual_time := app_private.operating_local_instant(local_time, b.timezone);
    if nullif(p_payload ->> 'account', '') is not null then
      select a.code || ' · ' || a.label into expense_account from public.operating_accounts a
      where a.branch_id = b.id and a.active and a.id = (p_payload ->> 'account')::uuid
        and a.ledger = case when kind in ('custody_receipt', 'custody_expense') then 'custody' else 'cash' end;
      if not found then raise exception 'Select an active account for this ledger' using errcode = '22023'; end if;
    end if;
    bank_reference := nullif(btrim(coalesce(p_payload ->> 'reference', '')), '');
    if kind is null or kind not in ('cash_receipt', 'cash_expense', 'remittance', 'custody_receipt', 'custody_expense')
       or value <= 0 or actual_time > now_at or (actual_time at time zone b.timezone)::date not between p_date
          and p_date + (case when p_command = 'late_remittance' then 31 else 1 end)
       or (actual_time at time zone b.timezone) < p_date + b.business_day_rollover
       or length(coalesce(p_payload ->> 'note', '')) > 500 or length(expense_account) > 145
       or length(bank_reference) > 100 or (kind = 'remittance' and bank_reference is null) then
      raise exception 'Invalid ledger entry' using errcode = '22023';
    end if;
    if p_command = 'late_remittance' and actual_time <= (day_data -> 'count' ->> 'at')::timestamptz then
      raise exception 'Use a correction for a remittance through the count time' using errcode = '22023';
    end if;
    if jsonb_array_length(day_data -> 'entries') >= 250 then
      raise exception 'Too many entries on the business day' using errcode = '22023';
    end if;
    if kind = 'remittance' and exists (select 1 from jsonb_array_elements(day_data -> 'entries') x
         where x ->> 'kind' = 'remittance' and lower(x ->> 'reference') = lower(bank_reference) and not (x ? 'reversedBy')) then
      raise exception 'Bank reference already recorded' using errcode = '23505';
    end if;
    entry := jsonb_build_object('id', p_request, 'kind', kind, 'amount', value, 'local', local_time,
      'at', actual_time, 'account', expense_account, 'reference', bank_reference,
      'note', btrim(coalesce(p_payload ->> 'note', '')));
    day_data := jsonb_set(day_data, '{entries}', (day_data -> 'entries') || entry);
    calc_count := kind in ('cash_receipt', 'cash_expense', 'remittance')
      and actual_time <= (day_data -> 'count' ->> 'at')::timestamptz;

  elsif action = 'cancel_order' then
    actual_time := app_private.operating_local_instant(p_payload ->> 'local', b.timezone);
    if public.business_date_of(app_private.operating_local_instant(p_payload ->> 'originalLocal', b.timezone),
         b.timezone, b.business_day_rollover) <> p_date
       or actual_time < app_private.operating_local_instant(p_payload ->> 'originalLocal', b.timezone)
       or actual_time > now_at or (actual_time at time zone b.timezone)::date > p_date + 1
       or length(btrim(coalesce(p_payload ->> 'original', ''))) not between 1 and 80
       or length(coalesce(p_payload ->> 'replacement', '')) > 80
       or length(btrim(coalesce(p_payload ->> 'note', ''))) not between 1 and 500
       or jsonb_array_length(day_data -> 'cancellations') >= 250 then
      raise exception 'Invalid cancellation details' using errcode = '22023';
    end if;
    value := app_private.operating_amount(p_payload, 'replacementAmount');
    if (nullif(btrim(coalesce(p_payload ->> 'replacement', '')), '') is null) <> (value is null) then
      raise exception 'Record both the replacement order and its value' using errcode = '22023';
    end if;
    entry := jsonb_build_object('id', p_request, 'original', btrim(p_payload ->> 'original'),
      'originalAmount', app_private.operating_amount(p_payload, 'originalAmount', true),
      'originalLocal', p_payload ->> 'originalLocal',
      'replacement', nullif(btrim(coalesce(p_payload ->> 'replacement', '')), ''),
      'replacementAmount', value, 'local', p_payload ->> 'local', 'at', actual_time,
      'note', btrim(p_payload ->> 'note'));
    day_data := jsonb_set(day_data, '{cancellations}', (day_data -> 'cancellations') || entry);

  elsif action in ('reverse_entry', 'reverse_cancellation') then
    kind := case when action = 'reverse_entry' then 'entries' else 'cancellations' end;
    target := p_payload ->> 'target';
    updated_rows := '[]'::jsonb;
    for line in select x.item from jsonb_array_elements(day_data -> kind) x(item) loop
      if line ->> 'id' = target and not (line ? 'reversedBy') then
        entry := line;
        line := line || jsonb_build_object('reversedBy', p_request);
      end if;
      updated_rows := updated_rows || line;
    end loop;
    if entry is null then raise exception 'Entry is missing or already reversed' using errcode = '22023'; end if;
    calc_count := kind = 'entries' and entry ->> 'kind' in ('cash_receipt', 'cash_expense', 'remittance')
      and (entry ->> 'at')::timestamptz <= (day_data -> 'count' ->> 'at')::timestamptz;
    day_data := jsonb_set(day_data, array[kind], updated_rows);

  elsif action = 'submit' then
    state := 'awaiting_review';
  elsif action in ('return', 'close') then
    if state <> 'awaiting_review' then raise exception 'Day is not awaiting review' using errcode = '22023'; end if;
    if action = 'return' then
      state := 'draft';
    else
      if day_data ->> 'sales' is null or day_data ->> 'posCash' is null or day_data ->> 'card' is null
         or day_data ->> 'cashier' is null or day_data ->> 'count' is null then
        raise exception 'Sales, payments, cashier and a physical count are required' using errcode = '22023';
      end if;
      -- Drawer floats: they become the next business day's opening.
      if go.opening_drawer_1 is not null and (day_data -> 'count' ->> 'floatTotal') is null then
        raise exception 'Record the cash left in each drawer before the close' using errcode = 'CT114';
      end if;
      if exists (select 1 from public.operating_days x
        cross join lateral (select r.state from public.operating_day_revisions r
          where r.day_id = x.id and r.effective order by r.id desc limit 1) previous
        where x.branch_id = b.id and x.business_date < p_date and previous.state not in ('closed', 'corrected')) then
        raise exception 'Close the earlier day first' using errcode = '22023';
      end if;
      state := 'closed';
      close_time := now_at;
      calc_count := true;
    end if;
  end if;

  if is_effective and action in ('entry', 'approve') and exists (
    select 1 from public.operating_day_revisions r
    cross join lateral jsonb_array_elements(r.data -> 'entries') existing
    join lateral jsonb_array_elements(day_data -> 'entries') incoming
      on lower(existing ->> 'reference') = lower(incoming ->> 'reference')
    where r.branch_id = b.id and r.day_id <> d.id and r.effective
      and r.id = (select max(v.id) from public.operating_day_revisions v where v.day_id = r.day_id and v.effective)
      and existing ->> 'kind' = 'remittance' and not (existing ? 'reversedBy')
      and incoming ->> 'kind' = 'remittance' and not (incoming ? 'reversedBy')
  ) then
    raise exception 'Bank reference is already recorded on another day' using errcode = '23505';
  end if;

  -- Drawer floats: the cash set aside for the bank cannot go below zero.
  pending := app_private.operating_pending_deposit(day_data);
  if pending < 0 then
    raise exception 'The drawer floats and deposits exceed the counted cash' using errcode = 'CT115';
  end if;
  select o.cash, o.custody into start_cash, start_custody
    from app_private.operating_openings(b.id, p_date, 9223372036854775807) o;
  if d.first_cash is not null then
    start_cash := d.first_cash;
    start_custody := d.first_custody;
  end if;
  if calc_count then
    expected := app_private.operating_expected(day_data, start_cash);
    if action = 'approve' and expected is distinct from proposed_expected then
      raise exception 'The opening balance changed since review; reject and propose the correction again'
        using errcode = '40001';
    end if;
  end if;
  metrics := app_private.operating_summary(day_data, start_cash, start_custody, expected);
  if exists (select 1 from jsonb_each_text(metrics) x where abs(x.value::numeric) > 9007199254740991) then
    raise exception 'Daily totals exceed the supported range' using errcode = '22003';
  end if;

  select e.full_name into actor from public.staff_accounts s join public.employees e on e.id = s.employee_id
  where s.user_id = caller;
  insert into public.operating_day_revisions (
    day_id, branch_id, revision, previous_revision, request_id, command, request_hash, change_kind, effective,
    state, closed_at, actor_id, actor_name, reason, source_revision, data, expected_at_count, count_recomputed, cash_change, custody_change
  ) values (d.id, b.id, p_expected_revision + 1, nullif(p_expected_revision, 0), p_request, p_command, request_hash, case when proposal then action end, is_effective,
    state, close_time, caller, actor, reason, source_revision, day_data, expected, coalesce(calc_count, false),
    (metrics ->> 'closingCash')::bigint - start_cash, (metrics ->> 'closingCustody')::bigint - start_custody)
  returning * into saved;
  perform app_private.write_audit(b.organization_id, 'operation', 'daily_close.' || p_command,
     'operating_day', d.id::text, p_date::text, b.id,
     jsonb_build_object('revision', saved.revision, 'prior_revision', saved.previous_revision,
                        'source_revision', source_revision, 'state', state));
  return jsonb_build_object('revision', saved.revision, 'basis', saved.id);
end;
$$;

-- ------------------------------------------------------------------ grants
revoke all on function public.app_operating_go_live_save(text, integer, date, bigint, bigint, bigint, text),
  app_private.operating_pending_deposit(jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.app_operating_go_live_save(text, integer, date, bigint, bigint, bigint, text),
  app_private.operating_pending_deposit(jsonb) to authenticated;
-- operating_command, operating_openings, operating_summary and app_operating_go_live keep their grants
-- (create or replace keeps them).
