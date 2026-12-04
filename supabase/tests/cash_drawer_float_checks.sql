-- Abdo's cash rule: drawer floats become the next day's physical opening; the shortage stays on the day
-- that was counted; the bank deposit is pending until it is recorded, once. Synthetic people and
-- figures only; every change rolls back. Amounts are centimes (MAD 500.00 = 50000).
begin;

create function public.cash_act_as(p_user uuid) returns void language plpgsql as $$
begin
  if p_user is null then reset role; return; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;
grant execute on function public.cash_act_as(uuid) to authenticated;

create function public.cash_expect(p_state text, p_sql text) returns void language plpgsql as $$
declare got text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics got = returned_sqlstate;
    if got <> p_state then raise exception 'expected SQLSTATE % but got % (%) for: %', p_state, got, sqlerrm, left(p_sql, 200); end if;
    return;
  end;
  raise exception 'expected SQLSTATE % but the statement succeeded: %', p_state, left(p_sql, 200);
end;
$$;
grant execute on function public.cash_expect(text, text) to authenticated, anon;

create function public.cash_day(p_date date) returns jsonb language sql as $$
  select public.app_operating_report('maarif', p_date, date_trunc('month', p_date)::date) -> 'day';
$$;
grant execute on function public.cash_day(date) to authenticated;

insert into auth.users(id, email) values
  ('ca500000-0000-4000-8000-000000000001', 'admin@cash.test'),
  ('ca500000-0000-4000-8000-000000000002', 'cashier@cash.test'),
  ('ca500000-0000-4000-8000-000000000003', 'manager@cash.test');
insert into public.employees(id, organization_id, full_name)
  select u.id, b.organization_id, 'CASH ' || split_part(u.email, '@', 1) from auth.users u cross join public.branches b
  where b.code = 'maarif' and u.email like '%@cash.test';
insert into public.staff_accounts(user_id, employee_id, organization_id, email)
  select u.id, u.id, e.organization_id, u.email from auth.users u join public.employees e on e.id = u.id where u.email like '%@cash.test';
insert into public.branch_memberships(staff_id, branch_id)
  select u.id, b.id from auth.users u join public.branches b on b.code = 'maarif'
  where u.email in ('cashier@cash.test', 'manager@cash.test');
insert into public.staff_group_assignments(staff_id, branch_id, group_key)
  select m.staff_id, m.branch_id, split_part(u.email, '@', 1)
  from public.branch_memberships m join auth.users u on u.id = m.staff_id where u.email like '%@cash.test';
insert into public.staff_group_assignments(staff_id, branch_id, group_key) values ('ca500000-0000-4000-8000-000000000001', null, 'system_admin');

-- ------------------------------------------------------------------ 1. structure
do $$
begin
  assert exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'operating_go_live'
                 and column_name in ('opening_drawer_1', 'opening_drawer_2') having count(*) = 2), 'per-drawer opening columns';
  assert has_function_privilege('authenticated', 'public.app_operating_go_live_save(text,integer,date,bigint,bigint,bigint,text)', 'execute')
     and not has_function_privilege('anon', 'public.app_operating_go_live_save(text,integer,date,bigint,bigint,bigint,text)', 'execute'),
    'only signed-in people may call the go-live save';
  assert not exists (select 1 from pg_proc where proname = 'app_operating_go_live_save' and pronargs = 6),
    'the single-figure go-live save is gone';
  assert not has_function_privilege('anon', 'app_private.operating_pending_deposit(jsonb)', 'execute');
end $$;

-- ------------------------------------------------------------------ 2. go-live opening per drawer
do $$
declare
  admin constant uuid := 'ca500000-0000-4000-8000-000000000001';
  r jsonb;
  audit jsonb;
begin
  perform public.cash_act_as(admin);
  perform public.cash_expect('22023', $q$select public.app_operating_go_live_save('maarif', 0, '2026-10-01', -1, 50000, 0, 'x')$q$);
  perform public.cash_expect('22023', $q$select public.app_operating_go_live_save('maarif', 0, '2026-10-01', null, 50000, 0, 'x')$q$);
  r := public.app_operating_go_live_save('maarif', 0, '2026-10-01', 50000, 50000, 0, 'CASH synthetic drawer count');
  r := public.app_operating_go_live('maarif');
  assert (r ->> 'openingCash')::bigint = 100000 and (r ->> 'openingDrawer1')::bigint = 50000
     and (r ->> 'openingDrawer2')::bigint = 50000, 'drawer 1 + drawer 2 = branch opening 1,000.00';
  r := public.app_operating_opening('maarif', '2026-10-01');
  assert (r ->> 'drawer1')::bigint = 50000 and (r ->> 'drawer2')::bigint = 50000 and (r ->> 'total')::bigint = 100000
     and r ->> 'source' = 'go_live', 'the first live morning shows the go-live opening per drawer';
  r := public.app_operating_opening('maarif', '2026-09-30');
  assert r ->> 'total' is null and r ->> 'drawer1' is null, 'no opening before the first live date';
  assert not has_function_privilege('anon', 'public.app_operating_opening(text,date)', 'execute');
  select changes into audit from public.audit_log where action = 'go_live.saved' order by id desc limit 1;
  assert (audit #>> '{after,opening_drawer_1}')::bigint = 50000 and (audit #>> '{after,opening_drawer_2}')::bigint = 50000
     and (audit #>> '{after,opening_cash}')::bigint = 100000, 'the audit records both drawers and the total';

  -- The table itself refuses drawers that do not reconcile to the branch total.
  reset role;
  begin
    update public.operating_go_live set opening_drawer_1 = 60000 where branch_id = (select id from public.branches where code = 'maarif');
    raise exception 'unreconciled drawers were accepted';
  exception when check_violation then null;
  end;
end $$;

-- ------------------------------------------------------------------ 3. Abdo's example: 8,520 expected, 8,500 counted
do $$
declare
  cashier constant uuid := 'ca500000-0000-4000-8000-000000000002';
  manager constant uuid := 'ca500000-0000-4000-8000-000000000003';
  d1 constant date := '2026-10-01';
  count_request constant uuid := gen_random_uuid();
  close_request constant uuid := gen_random_uuid();
  deposit_request constant uuid := gen_random_uuid();
  day jsonb;
  r jsonb;
  again jsonb;
  rows_before bigint;
begin
  perform public.cash_act_as(cashier);
  -- Opening 1,000.00 (go-live drawers) + POS cash 7,520.00 = expected 8,520.00.
  perform public.app_operating_command('maarif', d1, 'save', 0, gen_random_uuid(),
    jsonb_build_object('sales', 1000000, 'posCash', 752000, 'card', 248000, 'cashier', cashier, 'orders', 120));
  day := public.cash_day(d1);
  assert (day #>> '{summary,openingCash}')::bigint = 100000, 'the first day opens with 500 + 500';

  perform public.cash_act_as(manager);
  -- The floats are required on a live branch, both drawers, and never above the count.
  perform public.cash_expect('CT114', format($q$select public.app_operating_command('maarif', %L, 'count', 1, gen_random_uuid(),
    '{"counter":"%s","local":"2026-10-01T23:30","quantities":{"20000":42,"10000":1}}')$q$, d1, manager));
  perform public.cash_expect('CT114', format($q$select public.app_operating_command('maarif', %L, 'count', 1, gen_random_uuid(),
    '{"counter":"%s","local":"2026-10-01T23:30","quantities":{"20000":42,"10000":1},"drawer1":"50000"}')$q$, d1, manager));
  perform public.cash_expect('CT114', format($q$select public.app_operating_command('maarif', %L, 'count', 1, gen_random_uuid(),
    '{"counter":"%s","local":"2026-10-01T23:30","quantities":{"20000":42,"10000":1},"drawer1":"500000","drawer2":"400000"}')$q$, d1, manager));

  r := public.app_operating_command('maarif', d1, 'count', 1, count_request,
    jsonb_build_object('counter', manager, 'local', '2026-10-01T23:30', 'quantities', jsonb_build_object('20000', 42, '10000', 1),
      'drawer1', 50000, 'drawer2', 50000));
  -- A retried count (same request) returns the first result and writes nothing.
  select count(*) into rows_before from public.operating_day_revisions;
  again := public.app_operating_command('maarif', d1, 'count', 1, count_request,
    jsonb_build_object('counter', manager, 'local', '2026-10-01T23:30', 'quantities', jsonb_build_object('20000', 42, '10000', 1),
      'drawer1', 50000, 'drawer2', 50000));
  assert again = r and (select count(*) from public.operating_day_revisions) = rows_before, 'a retried count is recorded once';

  day := public.cash_day(d1);
  assert (day #>> '{data,count,total}')::bigint = 850000 and (day #>> '{summary,expected}')::bigint = 852000
     and (day #>> '{summary,variance}')::bigint = -2000, 'counted 8,500.00 against 8,520.00: shortage 20.00';
  assert (day #>> '{summary,drawer1}')::bigint = 50000 and (day #>> '{summary,drawer2}')::bigint = 50000
     and (day #>> '{summary,floatTotal}')::bigint = 100000 and (day #>> '{summary,pendingDeposit}')::bigint = 750000,
    'floats 500 + 500, 7,500.00 set aside for the bank';

  perform public.cash_act_as(cashier);
  perform public.app_operating_command('maarif', d1, 'submit', 2, gen_random_uuid(), '{}');
  perform public.cash_act_as(manager);
  r := public.app_operating_command('maarif', d1, 'close', 3, close_request, '{}');
  -- Retrying the close returns the same revision; a second close from another screen is a conflict.
  again := public.app_operating_command('maarif', d1, 'close', 3, close_request, '{}');
  assert again = r, 'a retried close returns the first result';
  perform public.cash_expect('40001', format($q$select public.app_operating_command('maarif', %L, 'close', 3, gen_random_uuid(), '{}')$q$, d1));
  assert (select count(*) from public.operating_day_revisions r join public.operating_days d on d.id = r.day_id
          where d.business_date = d1 and r.command = 'close') = 1, 'one close';

  -- The next morning opens with the floats: 500 + 500 = 1,000.00, not the book balance.
  perform public.cash_act_as(cashier);
  perform public.app_operating_command('maarif', d1 + 1, 'save', 0, gen_random_uuid(),
    jsonb_build_object('sales', 300000, 'posCash', 200000, 'card', 100000, 'cashier', cashier, 'orders', 40));
  day := public.cash_day(d1 + 1);
  assert (day #>> '{summary,openingCash}')::bigint = 100000, 'day two opens at 1,000.00';
  day := public.app_operating_opening('maarif', d1 + 1);
  assert (day ->> 'drawer1')::bigint = 50000 and (day ->> 'drawer2')::bigint = 50000 and (day ->> 'total')::bigint = 100000
     and day ->> 'source' = 'close' and (day ->> 'sourceDate')::date = d1, 'day two shows 500 + 500 = 1,000.00 per drawer';

  -- The deposit is recorded when it happens (the next morning), once.
  perform public.cash_act_as(manager);
  r := public.app_operating_command('maarif', d1, 'late_remittance', 4, deposit_request,
    jsonb_build_object('amount', 750000, 'local', '2026-10-02T10:15', 'reference', 'CASH-BANK-0001'));
  again := public.app_operating_command('maarif', d1, 'late_remittance', 4, deposit_request,
    jsonb_build_object('amount', 750000, 'local', '2026-10-02T10:15', 'reference', 'CASH-BANK-0001'));
  assert again = r, 'a retried deposit returns the first result';
  perform public.cash_expect('40001', format($q$select public.app_operating_command('maarif', %L, 'late_remittance', 4, gen_random_uuid(),
    '{"amount":"750000","local":"2026-10-02T10:15","reference":"CASH-BANK-0002"}')$q$, d1));
  perform public.cash_expect('23505', format($q$select public.app_operating_command('maarif', %L, 'late_remittance', 5, gen_random_uuid(),
    '{"amount":"100","local":"2026-10-02T10:20","reference":"cash-bank-0001"}')$q$, d1));
  -- Nothing is left for the bank: another deposit would take cash from the drawers.
  perform public.cash_expect('CT115', format($q$select public.app_operating_command('maarif', %L, 'late_remittance', 5, gen_random_uuid(),
    '{"amount":"100","local":"2026-10-02T10:20","reference":"CASH-BANK-0003"}')$q$, d1));

  day := public.cash_day(d1);
  assert (day #>> '{summary,remittances}')::bigint = 750000 and (day #>> '{summary,pendingDeposit}')::bigint = 0,
    'the deposit is recorded once and nothing is pending';
  assert (day #>> '{summary,variance}')::bigint = -2000, 'the prior day keeps its 20.00 shortage after the deposit';
  assert (select count(*) from public.operating_day_revisions r join public.operating_days d on d.id = r.day_id,
            jsonb_array_elements(r.data -> 'entries') e
          where d.business_date = d1 and r.effective and r.id = (select max(x.id) from public.operating_day_revisions x where x.day_id = d.id and x.effective)
            and e ->> 'kind' = 'remittance' and not (e ? 'reversedBy')) = 1, 'one active deposit';
  day := public.cash_day(d1 + 1);
  assert (day #>> '{summary,openingCash}')::bigint = 100000, 'day two still opens at 1,000.00 after the deposit';
  assert (select count(*) from public.operating_days d join public.branches b on b.id = d.branch_id
          where b.code = 'maarif' and d.business_date = d1 + 1) = 1, 'one opening for day two';
end $$;

-- ------------------------------------------------------------------ 4. a different float per drawer; a later deposit
do $$
declare
  cashier constant uuid := 'ca500000-0000-4000-8000-000000000002';
  manager constant uuid := 'ca500000-0000-4000-8000-000000000003';
  d2 constant date := '2026-10-02';
  day jsonb;
begin
  -- Day two: opening 1,000.00 + POS cash 2,000.00 = 3,000.00; counted 3,005.00 (overage 5.00).
  perform public.cash_act_as(manager);
  perform public.app_operating_command('maarif', d2, 'count', 1, gen_random_uuid(),
    jsonb_build_object('counter', manager, 'local', '2026-10-02T23:40', 'quantities', jsonb_build_object('20000', 15, '500', 1),
      'drawer1', 60000, 'drawer2', 35000));
  day := public.cash_day(d2);
  assert (day #>> '{summary,variance}')::bigint = 500 and (day #>> '{summary,floatTotal}')::bigint = 95000
     and (day #>> '{summary,pendingDeposit}')::bigint = 205500, 'floats 600 + 350; 2,055.00 set aside';
  perform public.cash_act_as(cashier);
  perform public.app_operating_command('maarif', d2, 'submit', 2, gen_random_uuid(), '{}');
  perform public.cash_act_as(manager);
  perform public.app_operating_command('maarif', d2, 'close', 3, gen_random_uuid(), '{}');

  perform public.cash_act_as(cashier);
  perform public.app_operating_command('maarif', d2 + 1, 'save', 0, gen_random_uuid(),
    jsonb_build_object('sales', 100000, 'posCash', 100000, 'card', 0, 'cashier', cashier, 'orders', 10));
  day := public.cash_day(d2 + 1);
  assert (day #>> '{summary,openingCash}')::bigint = 95000, 'day three opens at 600 + 350 = 950.00';
  day := public.app_operating_opening('maarif', d2 + 1);
  assert (day ->> 'drawer1')::bigint = 60000 and (day ->> 'drawer2')::bigint = 35000 and (day ->> 'total')::bigint = 95000,
    'day three shows 600 and 350 per drawer and 950.00 in total';
  assert (public.cash_day('2026-10-01') #>> '{summary,variance}')::bigint = -2000, 'day one keeps its shortage';

  -- A deposit made after the weekend is recorded at its real time; one beyond 31 days is refused.
  perform public.cash_act_as(manager);
  perform public.cash_expect('22023', format($q$select public.app_operating_command('maarif', %L, 'late_remittance', 4, gen_random_uuid(),
    '{"amount":"205500","local":"2026-11-03T10:00","reference":"CASH-BANK-0099"}')$q$, d2));
  perform public.app_operating_command('maarif', d2, 'late_remittance', 4, gen_random_uuid(),
    jsonb_build_object('amount', 205500, 'local', '2026-10-05T09:30', 'reference', 'CASH-BANK-0004'));
  day := public.cash_day(d2);
  assert (day #>> '{summary,pendingDeposit}')::bigint = 0 and (day #>> '{summary,variance}')::bigint = 500;
  assert (public.cash_day(d2 + 1) #>> '{summary,openingCash}')::bigint = 95000, 'the deposit does not move the next opening';
end $$;

rollback;
select 'cash drawer float checks passed';
