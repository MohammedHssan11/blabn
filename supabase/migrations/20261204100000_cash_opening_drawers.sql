-- The next business day shows its opening cash per drawer next to the branch total (Abdo's cash rule,
-- 20261204090000_cash_drawer_floats.sql). Read-only: no table, saved figure or command changes.
--
-- The opening per drawer is the drawer 1 and drawer 2 floats recorded by the most recent closed day
-- before the date (at the report basis). Before any day is closed it is the go-live opening per drawer,
-- from the first live date on. It is blank when that close recorded no floats (days closed before the
-- rule open with the book carry-forward, which has no split per drawer), and whenever the two drawers do
-- not add up to the branch opening total from app_private.operating_openings.

create function app_private.operating_opening_drawers(p_branch uuid, p_date date, p_basis bigint)
returns jsonb language sql stable set search_path = '' as $$
  with last_closed as (
    select d.business_date, v.data -> 'count' -> 'drawers' as drawers
    from public.operating_days d
    cross join lateral (
      select r.state, r.data from public.operating_day_revisions r
      where r.day_id = d.id and r.id <= p_basis and r.effective
      order by r.id desc limit 1
    ) v
    where d.branch_id = p_branch and d.business_date < p_date and v.state in ('closed', 'corrected')
    order by d.business_date desc limit 1
  ), source as (
    select 'close' as kind, l.business_date as source_date,
           (l.drawers ->> '1')::bigint as drawer_1, (l.drawers ->> '2')::bigint as drawer_2
    from last_closed l where jsonb_typeof(l.drawers) = 'object'
    union all
    select 'go_live', g.first_live_date, g.opening_drawer_1, g.opening_drawer_2
    from public.operating_go_live g
    where g.branch_id = p_branch and not exists (select 1 from last_closed)
      and g.opening_drawer_1 is not null and g.first_live_date <= p_date
  ), total as (
    -- Before the first live day is started its opening is the go-live opening (blank before go-live).
    select case when exists (select 1 from public.operating_days d where d.branch_id = p_branch and d.business_date <= p_date)
                then (select o.cash from app_private.operating_openings(p_branch, p_date, p_basis) o)
                else (select g.opening_cash from public.operating_go_live g
                      where g.branch_id = p_branch and g.first_live_date <= p_date) end as cash
  )
  select jsonb_build_object('total', t.cash, 'drawer1', s.drawer_1, 'drawer2', s.drawer_2,
           'source', s.kind, 'sourceDate', s.source_date)
  from total t left join source s on s.drawer_1 + s.drawer_2 = t.cash;
$$;

-- Runs as the caller: the policies on the operating tables and on operating_go_live apply.
create function public.app_operating_opening(p_branch text, p_date date)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  b public.branches%rowtype;
  basis bigint;
begin
  select * into b from public.branches where code = p_branch and operates_in_app;
  if not found or not app_private.has_permission('daily_close.view', b.id) then
    raise exception 'Daily close view permission required' using errcode = '42501';
  end if;
  select coalesce(max(id), 0) into basis from public.operating_day_revisions where branch_id = b.id;
  return app_private.operating_opening_drawers(b.id, p_date, basis);
end;
$$;

revoke all on function app_private.operating_opening_drawers(uuid, date, bigint), public.app_operating_opening(text, date)
  from public, anon, authenticated, service_role;
grant execute on function app_private.operating_opening_drawers(uuid, date, bigint), public.app_operating_opening(text, date)
  to authenticated;
