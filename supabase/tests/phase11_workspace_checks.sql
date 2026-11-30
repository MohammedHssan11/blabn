-- Phase 11 workspace: sheet reference figures, and whole-section Product Mix saves.
-- Synthetic people and figures; every change rolls back.
begin;

create function public.p11w_act_as(p_user uuid) returns void language plpgsql as $$
begin
  if p_user is null then reset role; return; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;
grant execute on function public.p11w_act_as(uuid) to authenticated;
create function public.p11w_expect(p_state text, p_sql text) returns void language plpgsql as $$
declare got text;
begin
  begin execute p_sql; exception when others then
    get stacked diagnostics got = returned_sqlstate;
    if got <> p_state then raise exception 'expected % but got % (%) for: %', p_state, got, sqlerrm, left(p_sql, 160); end if;
    return;
  end;
  raise exception 'expected % but it succeeded: %', p_state, left(p_sql, 160);
end;
$$;
grant execute on function public.p11w_expect(text, text) to authenticated;

insert into auth.users(id, email) values
  ('b1100000-0000-4000-8000-000000000001', 'admin@p11w.test'), ('b1100000-0000-4000-8000-000000000002', 'cashier@p11w.test'),
  ('b1100000-0000-4000-8000-000000000003', 'keeper@p11w.test');
insert into public.employees(id, organization_id, full_name)
  select u.id, b.organization_id, 'P11W ' || split_part(u.email, '@', 1) from auth.users u cross join public.branches b where b.code = 'maarif' and u.email like '%@p11w.test';
insert into public.staff_accounts(user_id, employee_id, organization_id, email)
  select u.id, u.id, e.organization_id, u.email from auth.users u join public.employees e on e.id = u.id where u.email like '%@p11w.test';
insert into public.branch_memberships(staff_id, branch_id) select u.id, b.id from auth.users u join public.branches b on b.code = 'maarif' where u.email like '%@p11w.test';
insert into public.staff_group_assignments(staff_id, branch_id, group_key) select u.id, b.id, case split_part(u.email, '@', 1) when 'cashier' then 'cashier' else 'storekeeper' end
  from auth.users u join public.branches b on b.code = 'maarif' where u.email in ('cashier@p11w.test', 'keeper@p11w.test');
insert into public.staff_group_assignments(staff_id, branch_id, group_key) values ('b1100000-0000-4000-8000-000000000001', null, 'system_admin');

-- ------------------------------------------------------------------ 1. reference figures
do $$
declare
  admin constant uuid := 'b1100000-0000-4000-8000-000000000001';
  cashier constant uuid := 'b1100000-0000-4000-8000-000000000002';
  r jsonb;
begin
  assert not has_table_privilege('authenticated', 'public.operating_day_references', 'insert,update,delete');
  perform public.p11w_act_as(cashier);
  perform public.p11w_expect('42501', $q$select public.app_operating_reference_save('maarif', '2026-11-12', 'daily_sales', 0, '{"card":"2500000"}')$q$);
  perform public.p11w_act_as(admin);
  perform public.p11w_expect('22023', $q$select public.app_operating_reference_save('maarif', '2026-11-12', 'daily_sales', 0, '{"card":"25000.00"}')$q$);
  perform public.p11w_expect('22023', $q$select public.app_operating_reference_save('maarif', '2026-11-12', 'other', 0, '{}')$q$);
  r := public.app_operating_reference_save('maarif', '2026-11-12', 'daily_sales', 0, '{"sales":"9000000","orders":"1000","card":"2500000","deposit":null,"location":"Daily Sales!J9"}');
  assert (r ->> 'revision')::int = 1;
  perform public.p11w_expect('40001', $q$select public.app_operating_reference_save('maarif', '2026-11-12', 'daily_sales', 0, '{"card":"1"}')$q$);
  r := public.app_operating_reference_save('maarif', '2026-11-12', 'daily_sales', 1, '{"sales":"9000000","card":"2500000","deposit":"6400000"}');
  assert (r ->> 'revision')::int = 2;
  assert (select deposit from public.operating_day_references where source = 'daily_sales' and business_date = '2026-11-12') = 6400000;
  assert (select orders from public.operating_day_references where source = 'daily_sales' and business_date = '2026-11-12') is null, 'a blank stays blank';
  assert (select count(*) from public.audit_log where action = 'daily_close.reference_saved' and target_label like '2026-11-12%') = 2, 'each save is audited';
  -- Reference figures never touch the day: no operating day or cash entry was created.
  assert not exists (select 1 from public.operating_days d join public.branches b on b.id = d.branch_id where b.code = 'maarif' and d.business_date = '2026-11-12');
  perform public.p11w_act_as(cashier);
  assert (select count(*) from public.operating_day_references where business_date = '2026-11-12') = 1, 'readable with daily_close.view';
end $$;

-- ------------------------------------------------------------------ 2. a Product Mix section in one transaction
do $$
declare
  keeper constant uuid := 'b1100000-0000-4000-8000-000000000003';
  cashier constant uuid := 'b1100000-0000-4000-8000-000000000002';
  req uuid := gen_random_uuid();
  r jsonb;
  v int;
  lines jsonb := '[{"label":"P11W أ","quantity":"3","amount":"10500"},{"label":"P11W ب","quantity":"2","amount":"3000"}]';
begin
  perform public.p11w_act_as(cashier);
  perform public.p11w_expect('42501', format($q$select public.app_product_mix_save_section('maarif', '2026-11-12', gen_random_uuid(), %L)$q$,
    jsonb_build_object('label', 'P11W قسم', 'total', '13500', 'net_sales', '13500', 'local', '2026-11-12T23:00', 'lines', lines)));
  perform public.p11w_act_as(keeper);
  r := public.app_product_mix_save_section('maarif', '2026-11-12', req,
    jsonb_build_object('label', 'P11W قسم', 'total', '13500', 'net_sales', '13500', 'local', '2026-11-12T23:00', 'version', null, 'lines', lines));
  v := (r ->> 'version')::int;
  assert (select count(*) from public.product_mix_lines l join public.product_mix_reports p on p.id = l.report_id where p.business_date = '2026-11-12') = 2;
  -- A retry of the same request changes nothing.
  r := public.app_product_mix_save_section('maarif', '2026-11-12', req,
    jsonb_build_object('label', 'P11W قسم', 'total', '13500', 'net_sales', '13500', 'local', '2026-11-12T23:00', 'version', null, 'lines', lines));
  assert (r ->> 'replayed')::boolean and (r ->> 'version')::int = v;
  assert (select count(*) from public.product_mix_lines l join public.product_mix_reports p on p.id = l.report_id where p.business_date = '2026-11-12') = 2;
  -- Saving the section again replaces its lines; a stale version is refused.
  perform public.p11w_expect('40001', format($q$select public.app_product_mix_save_section('maarif', '2026-11-12', gen_random_uuid(), %L)$q$,
    jsonb_build_object('label', 'P11W قسم', 'total', '10500', 'version', v - 1, 'lines', '[{"label":"P11W أ","quantity":"3","amount":"10500"}]'::jsonb)));
  r := public.app_product_mix_save_section('maarif', '2026-11-12', gen_random_uuid(),
    jsonb_build_object('label', 'P11W قسم', 'total', '10500', 'version', v, 'lines', '[{"label":"P11W أ","quantity":"3","amount":"10500"}]'::jsonb));
  assert (select count(*) from public.product_mix_lines l join public.product_mix_reports p on p.id = l.report_id where p.business_date = '2026-11-12') = 1;
  assert (select total_amount from public.product_mix_sections where label = 'P11W قسم') = 10500;
  -- A bad line leaves the whole section as it was (one transaction).
  v := (r ->> 'version')::int;
  perform public.p11w_expect('22023', format($q$select public.app_product_mix_save_section('maarif', '2026-11-12', gen_random_uuid(), %L)$q$,
    jsonb_build_object('label', 'P11W قسم', 'total', '1', 'version', v, 'lines', '[{"label":"P11W ج","quantity":"1","amount":"100"},{"label":"P11W د","quantity":"0","amount":"0"}]'::jsonb)));
  assert (select count(*) from public.product_mix_lines l join public.product_mix_reports p on p.id = l.report_id where p.business_date = '2026-11-12') = 1;
  assert (select total_amount from public.product_mix_sections where label = 'P11W قسم') = 10500;
end $$;

rollback;
select 'phase11 workspace database checks passed';
