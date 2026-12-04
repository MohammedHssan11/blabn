-- Phase 11 acceptance cases: the first live business date and the reviewed opening balances.
-- Synthetic people and figures only; every change rolls back.
begin;

create function public.phase11_act_as(p_user uuid) returns void language plpgsql as $$
begin
  if p_user is null then reset role; return; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;
grant execute on function public.phase11_act_as(uuid) to authenticated;

create function public.phase11_expect(p_state text, p_sql text) returns void language plpgsql as $$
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
grant execute on function public.phase11_expect(text, text) to authenticated, anon;

insert into auth.users(id, email) values
  ('a1100000-0000-4000-8000-000000000001', 'admin@phase11.test'),
  ('a1100000-0000-4000-8000-000000000002', 'cashier@phase11.test'),
  ('a1100000-0000-4000-8000-000000000003', 'manager@phase11.test'),
  ('a1100000-0000-4000-8000-000000000004', 'outsider@phase11.test');
insert into public.employees(id, organization_id, full_name)
  select u.id, b.organization_id, 'P11 ' || split_part(u.email, '@', 1) from auth.users u cross join public.branches b
  where b.code = 'maarif' and u.email like '%@phase11.test';
insert into public.staff_accounts(user_id, employee_id, organization_id, email)
  select u.id, u.id, e.organization_id, u.email from auth.users u join public.employees e on e.id = u.id where u.email like '%@phase11.test';
insert into public.branch_memberships(staff_id, branch_id)
  select u.id, b.id from auth.users u join public.branches b on b.code = 'maarif'
  where u.email in ('cashier@phase11.test', 'manager@phase11.test');
insert into public.staff_group_assignments(staff_id, branch_id, group_key)
  select m.staff_id, m.branch_id, split_part(u.email, '@', 1)
  from public.branch_memberships m join auth.users u on u.id = m.staff_id where u.email like '%@phase11.test';
insert into public.staff_group_assignments(staff_id, branch_id, group_key) values ('a1100000-0000-4000-8000-000000000001', null, 'system_admin');

-- ------------------------------------------------------------------ 1. structure and grants
do $$
begin
  assert (select relrowsecurity from pg_class where oid = 'public.operating_go_live'::regclass), 'row-level security';
  assert not has_table_privilege('authenticated', 'public.operating_go_live', 'insert,update,delete,truncate')
     and not has_table_privilege('anon', 'public.operating_go_live', 'select')
     and not has_table_privilege('service_role', 'public.operating_go_live', 'insert,update,delete'),
    'go-live settings are written only through the checked command';
  assert has_function_privilege('authenticated', 'public.app_operating_go_live_save(text,integer,date,bigint,bigint,bigint,text)', 'execute')
     and not has_function_privilege('anon', 'public.app_operating_go_live_save(text,integer,date,bigint,bigint,bigint,text)', 'execute')
     and not has_function_privilege('anon', 'public.app_operating_go_live(text)', 'execute'),
    'only signed-in people may call the go-live commands';
  assert not exists (select 1 from public.operating_days d join public.branches b on b.id = d.branch_id where b.code = 'maarif'),
    'the clean database has no Maarif operating day';
end $$;

-- ------------------------------------------------------------------ 2. setting the date and balances
do $$
declare
  admin constant uuid := 'a1100000-0000-4000-8000-000000000001';
  cashier constant uuid := 'a1100000-0000-4000-8000-000000000002';
  manager constant uuid := 'a1100000-0000-4000-8000-000000000003';
  outsider constant uuid := 'a1100000-0000-4000-8000-000000000004';
  r jsonb;
  audit jsonb;
begin
  -- Without go-live settings the first day cannot open, whatever opening the draft states.
  perform public.phase11_act_as(cashier);
  perform public.phase11_expect('CT110', $q$select public.app_operating_command('maarif', '2026-10-05', 'save', 0, gen_random_uuid(),
    '{"sales":1000,"posCash":1000,"card":0,"openingCash":0,"openingCustody":0}')$q$);
  r := public.app_operating_go_live('maarif');
  assert not (r ->> 'configured')::boolean and (r ->> 'revision')::int = 0 and not (r ->> 'locked')::boolean, 'nothing configured yet';

  -- Only the configuration permission may save them.
  perform public.phase11_expect('42501', $q$select public.app_operating_go_live_save('maarif', 0, '2026-10-05', 0, 0, 0, 'x')$q$);
  perform public.phase11_act_as(manager);
  perform public.phase11_expect('42501', $q$select public.app_operating_go_live_save('maarif', 0, '2026-10-05', 0, 0, 0, 'x')$q$);
  perform public.phase11_act_as(outsider);
  perform public.phase11_expect('42501', $q$select public.app_operating_go_live('maarif')$q$);

  perform public.phase11_act_as(admin);
  perform public.phase11_expect('22023', $q$select public.app_operating_go_live_save('maarif', 0, '2026-10-05', -1, 0, 0, 'x')$q$);
  perform public.phase11_expect('22023', $q$select public.app_operating_go_live_save('maarif', 0, '2026-10-05', 0, 0, 0, '   ')$q$);
  perform public.phase11_expect('22023', $q$select public.app_operating_go_live_save('maarif', 0, 'infinity', 0, 0, 0, 'x')$q$);
  perform public.phase11_expect('22023', $q$select public.app_operating_go_live_save('alquds', 0, '2026-10-05', 0, 0, 0, 'x')$q$);
  perform public.phase11_expect('40001', $q$select public.app_operating_go_live_save('maarif', 1, '2026-10-05', 0, 0, 0, 'x')$q$);

  -- A future date is allowed (the branch may start later).
  r := public.app_operating_go_live_save('maarif', 0, '2027-01-03', 60000, 60000, 50000, 'P11 synthetic count sheet');
  assert (r ->> 'revision')::int = 1;
  r := public.app_operating_go_live('maarif');
  assert (r ->> 'firstLiveDate')::date = '2027-01-03' and (r ->> 'openingCash')::bigint = 120000
     and (r ->> 'openingCustody')::bigint = 50000 and (r ->> 'updatedBy') = 'P11 admin', 'saved settings are read back';
  assert (select c.live_from from public.comparison_branch_settings c join public.branches b on b.id = c.branch_id where b.code = 'maarif') = '2027-01-03',
    'the comparison and planning start date follows';

  -- Before the first live day opens it can change; both values are audited.
  perform public.phase11_expect('40001', $q$select public.app_operating_go_live_save('maarif', 0, '2026-10-05', 0, 0, 0, 'x')$q$);
  r := public.app_operating_go_live_save('maarif', 1, '2026-10-05', 150000, 150000, 7500, 'P11 reviewed opening, revised');
  assert (r ->> 'revision')::int = 2;
  select changes into audit from public.audit_log where action = 'go_live.saved' order by id desc limit 1;
  assert (audit #>> '{before,first_live_date}') = '2027-01-03' and (audit #>> '{after,first_live_date}') = '2026-10-05'
     and (audit #>> '{after,opening_cash}')::bigint = 300000 and (audit #>> '{before,opening_custody}')::bigint = 50000,
    'the audit history keeps the earlier and the new settings';
  assert (select count(*) from public.audit_log where action = 'go_live.saved') = 2;
  assert (select c.live_from from public.comparison_branch_settings c join public.branches b on b.id = c.branch_id where b.code = 'maarif') = '2026-10-05';

  -- The comparison settings page cannot move the date away from the go-live settings.
  perform public.phase11_expect('CT112', $q$select public.app_comparison_settings_save('maarif', 2, null, null, '2026-10-06')$q$);
  perform public.app_comparison_settings_save('maarif', 2, null, null, '2026-10-05');

  -- The cashier sees the date and balances (they appear in the daily close anyway), but cannot change them.
  perform public.phase11_act_as(cashier);
  r := public.app_operating_go_live('maarif');
  assert (r ->> 'configured')::boolean and (r ->> 'firstLiveDate')::date = '2026-10-05';
end $$;

-- ------------------------------------------------------------------ 3. the first live day and later days
do $$
declare
  admin constant uuid := 'a1100000-0000-4000-8000-000000000001';
  cashier constant uuid := 'a1100000-0000-4000-8000-000000000002';
  manager constant uuid := 'a1100000-0000-4000-8000-000000000003';
  live constant date := '2026-10-05';
  report jsonb;
  r jsonb;
  item uuid;
begin
  perform public.phase11_act_as(cashier);
  -- An earlier reference day stays out of the live records; a later date cannot be the first day.
  perform public.phase11_expect('CT111', format($q$select public.app_operating_command('maarif', %L, 'save', 0, gen_random_uuid(),
    '{"sales":1000,"posCash":1000,"card":0}')$q$, live - 1));
  perform public.phase11_expect('CT111', format($q$select public.app_operating_command('maarif', %L, 'save', 0, gen_random_uuid(),
    '{"sales":1000,"posCash":1000,"card":0}')$q$, live + 1));
  -- A draft that states other opening balances is refused; the reviewed ones are used.
  perform public.phase11_expect('CT113', format($q$select public.app_operating_command('maarif', %L, 'save', 0, gen_random_uuid(),
    '{"sales":1000,"posCash":1000,"card":0,"openingCash":0,"openingCustody":7500}')$q$, live));
  perform public.app_operating_command('maarif', live, 'save', 0, gen_random_uuid(),
    jsonb_build_object('sales', 100000, 'posCash', 70000, 'card', 30000, 'cashier', cashier, 'orders', 10));
  report := public.app_operating_report('maarif', live, date_trunc('month', live)::date);
  assert (report #>> '{day,summary,openingCash}')::bigint = 300000 and (report #>> '{day,summary,openingCustody}')::bigint = 7500,
    'the first live day opens with the reviewed balances';
  assert (report #>> '{day,summary,closingCash}')::bigint = 370000, 'opening 3,000.00 + POS cash 700.00';

  perform public.app_operating_command('maarif', live, 'count', 1, gen_random_uuid(),
    jsonb_build_object('counter', manager, 'local', to_char(live, 'YYYY-MM-DD') || 'T22:00', 'quantities', jsonb_build_object('100', 3700),
    'drawer1', 200000, 'drawer2', 170000));
  perform public.app_operating_command('maarif', live, 'submit', 2, gen_random_uuid(), '{}');
  perform public.phase11_act_as(manager);
  perform public.app_operating_command('maarif', live, 'close', 3, gen_random_uuid(), '{}');
  report := public.app_operating_report('maarif', live, date_trunc('month', live)::date);
  assert (report #>> '{day,summary,variance}')::bigint = 0, 'counted 3,700.00 = expected 3,700.00';

  -- The next day carries forward; a day before the first live date stays refused.
  perform public.phase11_act_as(cashier);
  perform public.app_operating_command('maarif', live + 1, 'save', 0, gen_random_uuid(),
    jsonb_build_object('sales', 1000, 'posCash', 1000, 'card', 0, 'cashier', cashier));
  report := public.app_operating_report('maarif', live + 1, date_trunc('month', live)::date);
  assert (report #>> '{day,summary,openingCash}')::bigint = 370000, 'day two opens with the drawer floats left at day one''s close';
  perform public.phase11_expect('CT111', format($q$select public.app_operating_command('maarif', %L, 'save', 0, gen_random_uuid(),
    '{"sales":1000,"posCash":1000,"card":0}')$q$, live - 3));

  -- Once the first live day exists, the settings are locked, also for the comparison start date.
  perform public.phase11_act_as(admin);
  r := public.app_operating_go_live('maarif');
  assert (r ->> 'locked')::boolean and (r ->> 'firstDay')::date = live;
  perform public.phase11_expect('CT112', format($q$select public.app_operating_go_live_save('maarif', 2, %L, 150000, 150000, 7500, 'late change')$q$, live));
  perform public.phase11_expect('CT112', $q$select public.app_comparison_settings_save('maarif', 3, null, null, '2026-10-01')$q$);

  -- Stock records before the first live date are refused; on the date they are accepted.
  item := public.app_catalog_save_item(null, 'ingredient', 'P11 مكون', null, null, null, 'pc', null, null, null, false, null);
  perform public.phase11_act_as(manager);
  perform public.phase11_expect('CT111', format($q$select public.app_stock_command('maarif', %L, 'opening', gen_random_uuid(),
    '{"item":"%s","quantity":"5","local":"2026-10-04T09:00"}')$q$, live - 1, item));
  perform public.app_stock_command('maarif', live, 'opening', gen_random_uuid(),
    jsonb_build_object('item', item, 'quantity', '5', 'local', to_char(live, 'YYYY-MM-DD') || 'T09:00'));
  perform public.phase11_act_as(admin);
  perform public.phase11_expect('CT111', format($q$select public.app_stock_command('maarif', %L, 'count', gen_random_uuid(),
    '{"item":"%s","quantity":"5","local":"2026-10-04T23:00"}')$q$, live - 1, item));
  assert (select count(*) from public.stock_movements m join public.branches b on b.id = m.branch_id
          where b.code = 'maarif' and m.business_date < live) = 0, 'no live stock record before the first live date';
end $$;

-- ------------------------------------------------------------------ 4. outstanding orders are always listed
do $$
declare
  admin constant uuid := 'a1100000-0000-4000-8000-000000000001';
  item uuid;
  first_order uuid;
  r jsonb;
begin
  perform public.phase11_act_as(admin);
  select id into item from public.catalog_items where name_ar = 'P11 مكون';
  r := public.app_purchase_order_command('maarif', 'create', gen_random_uuid(),
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('item', item, 'quantity', '4', 'source', 'factory'))));
  first_order := (r ->> 'order')::uuid;
  perform public.app_purchase_order_command('maarif', 'create', gen_random_uuid(),
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('item', item, 'quantity', '2', 'source', 'factory'))));
  -- A list of the single newest order still shows the older order that waits for approval.
  r := public.app_purchase_orders('maarif', 1);
  assert jsonb_array_length(r -> 'orders') = 2, 'the older proposed order is listed with the newest';
  assert exists (select 1 from jsonb_array_elements(r -> 'orders') o where (o ->> 'id')::uuid = first_order);
end $$;

-- ------------------------------------------------------------------ 5. what the first live date does not block
do $$
declare
  admin constant uuid := 'a1100000-0000-4000-8000-000000000001';
  live constant date := '2026-10-05';
  item uuid;
  ord uuid;
  ln uuid;
  r jsonb;
  at timestamptz;
begin
  -- (a) Reporting: the comparison report over the cutover shows no Maarif figure before the first live
  -- date (unavailable, not zero) and the first live day from the daily close. Maarif figures are never
  -- typed in as comparison entries (unchanged Phase 7 design: entry is for Al Quds and Bourgogne only),
  -- so pre-live Maarif sales for a report remain the open Phase 9 question, not something this blocks.
  perform public.phase11_act_as(admin);
  perform public.phase11_expect('42501', format($q$select public.app_comparison_save('maarif', gen_random_uuid(),
    '{"date":"%s","sales":"9000","orders":"3","purpose":"historical","reference":"x"}')$q$, live - 2));
  r := public.app_comparison_report('view', array['maarif'], array[live - 2, live - 1, live]);
  assert not exists (select 1 from jsonb_array_elements(r -> 'figures') x where (x ->> 'date')::date < live),
    'no Maarif figure before the first live date';
  assert exists (select 1 from jsonb_array_elements(r -> 'figures') x
                 where (x ->> 'date')::date = live and x ->> 'metric' = 'net_sales'),
    'the first live day comes from the daily close';
  assert (select count(*) from public.operating_days d join public.branches b on b.id = d.branch_id
          where b.code = 'maarif' and d.business_date < live) = 0, 'no operating day before the first live date';

  -- (b) An order outstanding at cutover: created and approved before the first live date (allowed),
  -- received after it (allowed). A receipt dated before the first live date is refused: goods that
  -- arrived before the cutover belong in the opening count.
  item := public.app_catalog_save_item(null, 'ingredient', 'P11 مكون طلبية', null, null, null, 'pc', null, null, null, false, null);
  reset role;  -- the timed internal command is closed to API roles; the JWT claims still name the admin
  at := timestamp '2026-10-03 20:00' at time zone 'Africa/Casablanca';
  r := app_private.purchase_order_command('maarif', 'create', gen_random_uuid(),
    jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('item', item, 'quantity', '6', 'source', 'factory'))), at);
  ord := (r ->> 'order')::uuid;
  assert (select business_date from public.purchase_orders where id = ord) = live - 2, 'the order keeps its pre-live business date';
  perform app_private.purchase_order_command('maarif', 'approve', gen_random_uuid(), jsonb_build_object('order', ord), at + interval '1 hour');
  select id into ln from public.purchase_order_lines where order_id = ord;
  begin
    perform app_private.purchase_order_command('maarif', 'receive', gen_random_uuid(),
      jsonb_build_object('order', ord, 'local', '2026-10-04T09:00', 'lines', jsonb_build_array(jsonb_build_object('line', ln, 'quantity', '2'))),
      timestamp '2026-10-04 10:00' at time zone 'Africa/Casablanca');
    raise exception 'a receipt before the first live date was accepted';
  exception when sqlstate 'CT111' then null;
  end;
  perform app_private.purchase_order_command('maarif', 'receive', gen_random_uuid(),
    jsonb_build_object('order', ord, 'local', '2026-10-06T09:00', 'lines', jsonb_build_array(jsonb_build_object('line', ln, 'quantity', '6'))),
    timestamp '2026-10-06 10:00' at time zone 'Africa/Casablanca');
  assert (select count(*) from public.stock_movements where item_id = item and business_date = live + 1) = 1,
    'the outstanding order is received after the first live date as one stock movement';
end $$;

rollback;
select 'phase11 database checks passed';
