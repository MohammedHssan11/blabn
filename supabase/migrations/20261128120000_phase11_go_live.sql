-- Phase 11: the first live business date and the reviewed opening balances.
--
-- The implementation plan (Phase 11) says Abdo chooses the first live business date at handover,
-- possibly a future date; the application shows it when he signs in and uses it as the earliest date
-- for live daily records; before the first live day opens he can change it, and the change is in the
-- audit history; the first live business day opens with its reviewed balances, and earlier reference
-- days stay out of the live daily records.
--
-- Until now the first daily-close draft took its opening cash and purchasing-custody balances from
-- whoever saved it (any person with daily_close.draft), and the first saved date became the start of
-- the carry-forward chain. This migration:
--   1. stores, per operating branch, the first live business date, the opening cash and the opening
--      purchasing-custody balance, with a short evidence note (which reviewed sheet, who counted).
--      Only a person holding admin.config.manage (System Admin) can save them, and only while no
--      operating day exists for the branch. Every save is audited with the values before and after.
--   2. keeps comparison_branch_settings.live_from (Phases 7 and 8 read it) equal to that date;
--   3. requires the go-live settings for the branch's first operating day, which must be that date and
--      takes its opening balances from them; refuses any later operating day before that date;
--   4. refuses stock records (movements, counts, adjustments, Product Mix) dated before that date;
--   5. lists every order still awaiting approval or delivery on the orders page, however old (needed to
--      check outstanding orders at cutover; Phases 6-10 audit, open item 4).
-- Branches that already hold operating days and no go-live row keep working as before (test and
-- rehearsal databases); a go-live row can no longer be added to them.
-- Amounts are in centimes, as everywhere in the daily close. No business rule about which balance to
-- carry (D-1) or about back-filling (D-5) is decided here.

create table public.operating_go_live (
  branch_id uuid primary key references public.branches (id),
  first_live_date date not null check (isfinite(first_live_date) and first_live_date >= date '2000-01-01'),
  opening_cash bigint not null check (opening_cash between 0 and 99999999999999),
  opening_custody bigint not null check (opening_custody between 0 and 99999999999999),
  evidence text not null check (length(btrim(evidence)) between 1 and 500),
  revision integer not null check (revision > 0),
  updated_by uuid not null references public.staff_accounts (user_id),
  updated_at timestamptz not null default clock_timestamp()
);

alter table public.operating_go_live enable row level security;
revoke all on public.operating_go_live from public, anon, authenticated, service_role;
grant select on public.operating_go_live to authenticated;
create policy operating_go_live_read on public.operating_go_live for select to authenticated
  using (app_private.has_permission('daily_close.view', branch_id)
         or (app_private.has_permission('admin.config.manage') and app_private.can_see_branch(branch_id)));

-- ------------------------------------------------------------------ the comparison start date follows
create function app_private.go_live_keeps_live_from()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_date date;
begin
  select g.first_live_date into v_date from public.operating_go_live g where g.branch_id = new.branch_id;
  if found and new.live_from is distinct from v_date then
    raise exception 'The first live business date is set on the go-live page' using errcode = 'CT112';
  end if;
  return new;
end;
$$;
create trigger comparison_branch_settings_keep_go_live before insert or update of live_from
  on public.comparison_branch_settings for each row execute function app_private.go_live_keeps_live_from();

-- ------------------------------------------------------------------ nothing live before the first date
create function app_private.not_before_first_live_date()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.operating_go_live g
             where g.branch_id = new.branch_id and new.business_date < g.first_live_date) then
    raise exception 'This date is before the first live business date' using errcode = 'CT111';
  end if;
  return new;
end;
$$;
-- A reversal keeps the date of what it reverses and is always allowed.
create trigger stock_movements_not_before_live before insert on public.stock_movements
  for each row when (new.reverses_id is null) execute function app_private.not_before_first_live_date();
create trigger stock_counts_not_before_live before insert on public.stock_counts
  for each row execute function app_private.not_before_first_live_date();
create trigger stock_adjustments_not_before_live before insert on public.stock_adjustments
  for each row execute function app_private.not_before_first_live_date();
create trigger product_mix_reports_not_before_live before insert on public.product_mix_reports
  for each row execute function app_private.not_before_first_live_date();

-- ------------------------------------------------------------------ save (System Admin, before day one)
create function public.app_operating_go_live_save(
  p_branch text, p_expected_revision integer, p_first_live_date date,
  p_opening_cash bigint, p_opening_custody bigint, p_evidence text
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
     or p_opening_cash is null or p_opening_cash not between 0 and 99999999999999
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
    'opening_cash', g.opening_cash, 'opening_custody', g.opening_custody, 'evidence', g.evidence) end;

  if g.branch_id is null then
    insert into public.operating_go_live (branch_id, first_live_date, opening_cash, opening_custody, evidence, revision, updated_by)
    values (b.id, p_first_live_date, p_opening_cash, p_opening_custody, v_evidence, 1, auth.uid()) returning * into g;
  else
    update public.operating_go_live set first_live_date = p_first_live_date, opening_cash = p_opening_cash,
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
    'opening_custody', g.opening_custody, 'evidence', g.evidence);
  perform app_private.write_audit(b.organization_id, 'administration', 'go_live.saved', 'branch', b.id::text,
    b.code, b.id, jsonb_build_object('revision', g.revision, 'before', v_before, 'after', v_after));
  return jsonb_build_object('revision', g.revision);
end;
$$;

-- ------------------------------------------------------------------ reader (checks access, then reads)
create function public.app_operating_go_live(p_branch text)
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

-- ------------------------------------------------------------------ open orders are always listed
-- Phases 6–10 audit, open item 4: the orders page listed only the newest orders, so an older order
-- still awaiting approval or delivery could be reached only by its link. At cutover every outstanding
-- order must be visible. The list now holds the newest p_limit orders plus every proposed order and
-- every approved order with an outstanding quantity. The body is otherwise the Phase 8 body.
create or replace function public.app_purchase_orders(p_branch text, p_limit integer default 100)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  b public.branches%rowtype;
begin
  select * into b from public.branches where organization_id = app_private.current_org() and code = p_branch and operates_in_app;
  if b.id is null or not app_private.purchase_order_reader(b.id) then
    raise exception 'Purchase-order access required' using errcode = '42501';
  end if;
  return jsonb_build_object('branch', b.code,
    'today', public.business_date_of(clock_timestamp(), b.timezone, b.business_day_rollover),
    'local', to_char(clock_timestamp() at time zone b.timezone, 'YYYY-MM-DD"T"HH24:MI'),
    'orders', coalesce((select jsonb_agg(app_private.purchase_order_json(o, false) order by o.order_no desc)
      from public.purchase_orders o
      where o.branch_id = b.id
        and (o.id in (select x.id from public.purchase_orders x where x.branch_id = b.id
                      order by x.order_no desc limit least(greatest(coalesce(p_limit, 100), 1), 500))
             or o.status = 'proposed'
             or (o.status = 'approved' and exists (select 1 from public.purchase_order_lines l
                   where l.order_id = o.id and (app_private.po_line_outstanding(l.id)).n > 0)))), '[]'::jsonb));
end;
$$;

-- ------------------------------------------------------------------ the daily close, from the Phase 4 body
-- Generated from 20261122001556_phase4_daily_operations.sql; only the first-day block and one
-- declaration differ (see scripts/phase11/build_go_live_migration.py --check).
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
    day_data := jsonb_set(day_data, '{count}', jsonb_build_object('local', local_time,
      'at', actual_time, 'counter', person, 'recorder', caller, 'recorderName', actor,
      'quantities', p_payload -> 'quantities', 'total', count_total));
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
       or value <= 0 or actual_time > now_at or (actual_time at time zone b.timezone)::date not between p_date and p_date + 1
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
revoke all on function app_private.go_live_keeps_live_from(), app_private.not_before_first_live_date(),
  public.app_operating_go_live_save(text, integer, date, bigint, bigint, text), public.app_operating_go_live(text)
  from public, anon, authenticated, service_role;
grant execute on function public.app_operating_go_live_save(text, integer, date, bigint, bigint, text),
  public.app_operating_go_live(text) to authenticated;
-- operating_command keeps the owner and grants of its Phase 4 definition (create or replace keeps them).
