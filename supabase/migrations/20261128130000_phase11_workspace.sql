-- Phase 11 manager workspace («يوم العمل»).
--
-- 1. Figures from Abdo's own sheets for a business day (Daily Sales, the daily statement, the daily
--    ledger), kept beside the day so the workspace can show where the cashier's paper and the sheets
--    disagree (for example 7 November: the receipt's card total and the Daily Sales card column).
--    They are reference figures only: they never enter a ledger, a balance, stock or a report total.
--    Only a person who may close the day (daily_close.close) saves them; every save is audited.
-- 2. Saving one Product Mix section with all its lines in one transaction, so a manager can type a
--    section from the paper as a table instead of one line per form. It calls the Phase 6 stock
--    command for every step (same permissions, version checks, request identifiers and history);
--    a retried request changes nothing and returns the current state.
-- Amounts are in centimes.

-- ------------------------------------------------------------------ 1. reference figures from the sheets
create table public.operating_day_references (
  branch_id uuid not null references public.branches (id),
  business_date date not null check (isfinite(business_date)),
  source text not null check (source in ('daily_sales', 'statement', 'ledger')),
  sales bigint check (sales between 0 and 99999999999999),
  orders integer check (orders between 0 and 1000000),
  card bigint check (card between 0 and 99999999999999),
  deposit bigint check (deposit between 0 and 99999999999999),
  expenses bigint check (expenses between 0 and 99999999999999),
  location text check (length(location) <= 200),
  note text check (length(note) <= 500),
  revision integer not null check (revision > 0),
  updated_by uuid not null references public.staff_accounts (user_id),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (branch_id, business_date, source)
);

alter table public.operating_day_references enable row level security;
revoke all on public.operating_day_references from public, anon, authenticated, service_role;
grant select on public.operating_day_references to authenticated;
create policy operating_day_references_read on public.operating_day_references for select to authenticated
  using (app_private.has_permission('daily_close.view', branch_id));

create function public.app_operating_reference_save(p_branch text, p_date date, p_source text, p_expected_revision integer, p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  b public.branches%rowtype;
  r public.operating_day_references%rowtype;
  v jsonb;
  field text;
  before jsonb;
begin
  select * into b from public.branches
  where organization_id = app_private.current_org() and code = p_branch and operates_in_app;
  if not found or auth.uid() is null or not app_private.has_permission('daily_close.close', b.id) then
    raise exception 'Branch close permission required' using errcode = '42501';
  end if;
  if p_date is null or not isfinite(p_date) or p_source not in ('daily_sales', 'statement', 'ledger')
     or p_expected_revision is null or p_expected_revision < 0 or jsonb_typeof(p_payload) is distinct from 'object'
     or length(coalesce(p_payload ->> 'location', '')) > 200 or length(coalesce(p_payload ->> 'note', '')) > 500 then
    raise exception 'Invalid reference figures' using errcode = '22023';
  end if;
  -- Every figure is optional (blank = not on that sheet) but, when given, a whole number of centimes.
  foreach field in array array['sales', 'orders', 'card', 'deposit', 'expenses'] loop
    if p_payload ? field and jsonb_typeof(p_payload -> field) <> 'null'
       and coalesce(p_payload ->> field, '') !~ '^[0-9]{1,14}$' then
      raise exception 'Invalid reference figure %', field using errcode = '22023';
    end if;
  end loop;
  perform 1 from public.branches where id = b.id for update;
  select * into r from public.operating_day_references where branch_id = b.id and business_date = p_date and source = p_source for update;
  if coalesce(r.revision, 0) <> p_expected_revision then
    raise exception 'The reference figures changed' using errcode = '40001';
  end if;
  before := case when r.branch_id is null then null else to_jsonb(r) - 'branch_id' - 'updated_by' - 'updated_at' end;
  insert into public.operating_day_references as x (branch_id, business_date, source, sales, orders, card, deposit, expenses,
    location, note, revision, updated_by)
  values (b.id, p_date, p_source, (p_payload ->> 'sales')::bigint, (p_payload ->> 'orders')::integer, (p_payload ->> 'card')::bigint,
    (p_payload ->> 'deposit')::bigint, (p_payload ->> 'expenses')::bigint, nullif(btrim(coalesce(p_payload ->> 'location', '')), ''),
    nullif(btrim(coalesce(p_payload ->> 'note', '')), ''), 1, auth.uid())
  on conflict (branch_id, business_date, source) do update set sales = excluded.sales, orders = excluded.orders, card = excluded.card,
    deposit = excluded.deposit, expenses = excluded.expenses, location = excluded.location, note = excluded.note,
    revision = x.revision + 1, updated_by = excluded.updated_by, updated_at = clock_timestamp()
  returning * into r;
  perform app_private.write_audit(b.organization_id, 'operation', 'daily_close.reference_saved', 'operating_day',
    b.id::text || ':' || p_date::text, p_date::text || ' ' || p_source, b.id,
    jsonb_build_object('revision', r.revision, 'before', before, 'after', to_jsonb(r) - 'branch_id' - 'updated_by' - 'updated_at'));
  return jsonb_build_object('revision', r.revision);
end;
$$;

-- ------------------------------------------------------------------ 2. one Product Mix section at a time
create function public.app_product_mix_save_section(p_branch text, p_date date, p_request uuid, p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  b public.branches%rowtype;
  rep public.product_mix_reports%rowtype;
  sec public.product_mix_sections%rowtype;
  ver integer;
  n integer := 0;
  ln jsonb;
  old_line record;
  v_label text := btrim(coalesce(p_payload ->> 'label', ''));
  sub uuid;
begin
  select * into b from public.branches
  where organization_id = app_private.current_org() and code = p_branch and operates_in_app;
  if not found or auth.uid() is null or not app_private.has_permission('inventory.consume', b.id) then
    raise exception 'Permission inventory.consume required' using errcode = '42501';
  end if;
  if p_request is null or jsonb_typeof(p_payload) is distinct from 'object' or jsonb_typeof(p_payload -> 'lines') is distinct from 'array'
     or jsonb_array_length(p_payload -> 'lines') > 120 or length(v_label) not between 1 and 120 then
    raise exception 'A section needs its name and its lines' using errcode = '22023';
  end if;

  select * into rep from public.product_mix_reports where branch_id = b.id and business_date = p_date;
  -- A retried request (its first step is already recorded) returns the current state and changes nothing.
  if exists (select 1 from public.stock_postings p where p.branch_id = b.id and p.request_id = md5(p_request::text || ':1')::uuid) then
    return jsonb_build_object('version', rep.version, 'replayed', true);
  end if;
  if rep.id is null then
    n := n + 1; sub := md5(p_request::text || ':' || n)::uuid;
    perform app_private.stock_command(p_branch, p_date, 'mix_save', sub,
      jsonb_build_object('net_sales', p_payload ->> 'net_sales', 'local', p_payload ->> 'local'));
    select * into rep from public.product_mix_reports where branch_id = b.id and business_date = p_date;
  elsif rep.version <> coalesce((p_payload ->> 'version')::integer, -1) then
    raise exception 'The Product Mix was changed by someone else' using errcode = '40001';
  end if;
  ver := coalesce(ver, rep.version);

  n := n + 1; sub := md5(p_request::text || ':' || n)::uuid;
  perform app_private.stock_command(p_branch, p_date, 'mix_section', sub,
    jsonb_build_object('label', v_label, 'total', p_payload ->> 'total', 'version', ver));
  ver := ver + 1;
  select * into sec from public.product_mix_sections
  where report_id = rep.id and label_key = app_private.catalog_label_key(v_label);

  -- Replace the section's lines with the ones on the paper (removed in line order, then added in order).
  for old_line in select l.line_no from public.product_mix_lines l where l.section_id = sec.id order by l.line_no loop
    n := n + 1; sub := md5(p_request::text || ':' || n)::uuid;
    perform app_private.stock_command(p_branch, p_date, 'mix_remove', sub, jsonb_build_object('line_no', old_line.line_no, 'version', ver));
    ver := ver + 1;
  end loop;
  for ln in select x from jsonb_array_elements(p_payload -> 'lines') x loop
    n := n + 1; sub := md5(p_request::text || ':' || n)::uuid;
    perform app_private.stock_command(p_branch, p_date, 'mix_line', sub, jsonb_build_object('section_no', sec.section_no,
      'label', ln ->> 'label', 'quantity', ln ->> 'quantity', 'amount', ln ->> 'amount', 'version', ver));
    ver := ver + 1;
  end loop;
  select version into ver from public.product_mix_reports where id = rep.id;
  return jsonb_build_object('version', ver, 'section_no', sec.section_no, 'lines', jsonb_array_length(p_payload -> 'lines'));
end;
$$;

revoke all on function public.app_operating_reference_save(text, date, text, integer, jsonb),
  public.app_product_mix_save_section(text, date, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.app_operating_reference_save(text, date, text, integer, jsonb),
  public.app_product_mix_save_section(text, date, uuid, jsonb) to authenticated;
