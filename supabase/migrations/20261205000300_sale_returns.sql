-- Returns and refunds on a sale.
--
-- A return takes some or all of a sale's goods back, puts them back on the shelf (unless they
-- are damaged) and records the money given back. The sale itself is left as it was, so its
-- receipt still shows what happened; reports and the books subtract a return in the period it
-- was made. A cash refund comes out of the till, so the shift open at the sale's shop expects
-- that much less cash when it closes.

create table public.sale_returns (
  id uuid primary key,
  store_id uuid not null references public.stores(id) on delete cascade,
  sale_id uuid not null references public.sales(id) on delete restrict,
  -- RET-0001, RET-0002 ... numbered by return_sale().
  number text not null,
  -- The returned goods at the price paid on the sale, before the sale's discount and tax.
  goods_value numeric(12, 2) not null check (goods_value >= 0),
  -- The money given back. 0 when nothing was paid back (goods taken back as a favour, say).
  refund numeric(12, 2) not null default 0 check (refund >= 0),
  refund_method text not null default 'cash' check (refund_method in ('cash', 'card', 'qris', 'transfer', 'other')),
  -- The PPN inside the refund (the sale's tax share of what was paid), which goes back off the tax owed.
  tax_back numeric(12, 2) not null default 0 check (tax_back >= 0),
  -- Whether the goods went back into stock. Damaged goods are written off instead.
  restock boolean not null default true,
  reason text not null default '',
  -- Loyalty points and partner commission taken back with the goods.
  points_back integer not null default 0 check (points_back >= 0),
  commission_back numeric(12, 2) not null default 0 check (commission_back >= 0),
  -- The shop the sale was made at (null is the main shop), and the shift whose till paid a cash refund.
  location_id uuid references public.locations(id) on delete restrict,
  shift_id uuid references public.shifts(id) on delete set null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (store_id, number)
);

create table public.sale_return_items (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.sale_returns(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete restrict,
  quantity integer not null check (quantity > 0),
  -- The average price paid and cost of this product on the sale.
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  unit_cost numeric(12, 2) not null default 0 check (unit_cost >= 0),
  unique (return_id, product_id)
);

create index sale_returns_store_created_idx on public.sale_returns(store_id, created_at desc);
create index sale_returns_sale_idx on public.sale_returns(sale_id);
create index sale_returns_shift_idx on public.sale_returns(shift_id) where shift_id is not null;
create index sale_return_items_return_idx on public.sale_return_items(return_id);

alter table public.sale_returns enable row level security;
alter table public.sale_return_items enable row level security;

-- Written only through return_sale(), which keeps stock, points and the till in step.
create policy "Members can view sale returns"
  on public.sale_returns for select
  using (public.store_belongs_to_member(store_id));

create policy "Members can view sale return items"
  on public.sale_return_items for select
  using (public.store_belongs_to_member(store_id));

-- ---------- Taking goods back ----------

create or replace function public.return_sale(
  target_store_id uuid,
  target_return_id uuid,
  target_sale_id uuid,
  -- [{"product_id": "...", "quantity": 1}, ...]
  target_items jsonb,
  target_refund numeric,
  target_refund_method text,
  target_restock boolean default true,
  target_reason text default ''
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  sale public.sales%rowtype;
  existing_number text;
  wanted record;
  sold_line record;
  already_returned integer;
  goods numeric := 0;
  items_total numeric;
  refunded_before numeric;
  points_given_back integer;
  commission_given_back numeric;
  points_to_take integer := 0;
  commission_to_take numeric := 0;
  customer_points integer;
  next_number integer;
  ref text;
  open_shift uuid;
begin
  if coalesce(public.store_member_role(target_store_id), '') not in ('owner', 'manager') then
    raise exception 'Only an owner or manager can take goods back';
  end if;

  -- Sent twice (a retried request): the first one stands.
  select number into existing_number from public.sale_returns where id = target_return_id and store_id = target_store_id;
  if existing_number is not null then
    return existing_number;
  end if;

  select * into sale from public.sales where id = target_sale_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Sale not found';
  end if;
  if sale.consignment_id is not null then
    raise exception 'These goods were sold by a consignment partner: take them back on the Consignment page';
  end if;
  if sale.total - sale.paid_amount > 0 then
    raise exception 'This sale still has % owed: record its payment before taking goods back', sale.total - sale.paid_amount;
  end if;
  if coalesce(target_refund_method, '') not in ('cash', 'card', 'qris', 'transfer', 'other') then
    raise exception 'Choose how the money was given back';
  end if;
  if target_refund is null or target_refund < 0 then
    raise exception 'The refund cannot be negative';
  end if;
  if jsonb_typeof(target_items) is distinct from 'array' or jsonb_array_length(target_items) = 0 then
    raise exception 'Choose at least one item to take back';
  end if;

  select coalesce(sum(quantity * unit_price), 0) into items_total from public.sale_items where sale_id = sale.id;

  -- Number it first so the lines can point at it; the checks below roll everything back if they fail.
  select coalesce(max(nullif(regexp_replace(number, '\D', '', 'g'), '')::integer), 0) + 1
  into next_number
  from public.sale_returns
  where store_id = target_store_id;
  ref := 'RET-' || lpad(next_number::text, 4, '0');

  -- A cash refund comes out of the till open at the sale's shop.
  select id into open_shift from public.shifts
  where store_id = target_store_id and closed_at is null and location_id is not distinct from sale.location_id;

  insert into public.sale_returns (id, store_id, sale_id, number, goods_value, refund, refund_method, restock, reason, location_id, shift_id, created_by)
  values (target_return_id, target_store_id, sale.id, ref, 0, round(target_refund, 2), target_refund_method, coalesce(target_restock, true),
    trim(coalesce(target_reason, '')), sale.location_id, case when target_refund_method = 'cash' then open_shift end, auth.uid());

  for wanted in
    select (item->>'product_id')::uuid as product_id, sum((item->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(target_items) item
    group by 1
  loop
    if wanted.quantity is null or wanted.quantity <= 0 then
      raise exception 'Each item needs a quantity of at least 1';
    end if;

    select sum(quantity)::integer as quantity,
      sum(quantity * unit_price) / sum(quantity) as unit_price,
      sum(quantity * coalesce(unit_cost, 0)) / sum(quantity) as unit_cost
    into sold_line
    from public.sale_items
    where sale_id = sale.id and product_id = wanted.product_id;
    if sold_line.quantity is null then
      raise exception 'That product is not on this sale';
    end if;

    select coalesce(sum(i.quantity), 0)::integer into already_returned
    from public.sale_return_items i join public.sale_returns r on r.id = i.return_id
    where r.sale_id = sale.id and i.product_id = wanted.product_id and r.id <> target_return_id;
    if already_returned + wanted.quantity > sold_line.quantity then
      raise exception 'Only % of % can still be returned', sold_line.quantity - already_returned,
        coalesce((select name from public.products where id = wanted.product_id), 'this product');
    end if;

    insert into public.sale_return_items (return_id, store_id, product_id, quantity, unit_price, unit_cost)
    values (target_return_id, target_store_id, wanted.product_id, wanted.quantity, round(sold_line.unit_price, 2), round(sold_line.unit_cost, 2));
    goods := goods + wanted.quantity * round(sold_line.unit_price, 2);

    if coalesce(target_restock, true) then
      update public.inventory set quantity = quantity + wanted.quantity, updated_at = now()
      where store_id = target_store_id and product_id = wanted.product_id;
      if sale.location_id is not null then
        insert into public.location_stock (store_id, location_id, product_id, quantity)
        values (target_store_id, sale.location_id, wanted.product_id, wanted.quantity)
        on conflict (location_id, product_id) do update set quantity = public.location_stock.quantity + excluded.quantity, updated_at = now();
      end if;
      insert into public.inventory_movements (store_id, product_id, quantity_delta, reason, reference, created_by, location_id)
      values (target_store_id, wanted.product_id, wanted.quantity, 'sale_return', ref, auth.uid(), sale.location_id);
    end if;
  end loop;

  -- No more money back than was paid, less what earlier returns gave back.
  select coalesce(sum(refund), 0) into refunded_before from public.sale_returns where sale_id = sale.id and id <> target_return_id;
  if round(target_refund, 2) > sale.paid_amount - refunded_before then
    raise exception 'The refund is more than the % left to give back on this sale', sale.paid_amount - refunded_before;
  end if;

  -- Points and partner commission go back in proportion to the goods returned.
  if items_total > 0 then
    select coalesce(sum(points_back), 0), coalesce(sum(commission_back), 0)
    into points_given_back, commission_given_back
    from public.sale_returns where sale_id = sale.id and id <> target_return_id;

    if sale.customer_id is not null and sale.points_earned > 0 then
      points_to_take := least(round(sale.points_earned * goods / items_total)::integer, sale.points_earned - points_given_back);
      select points into customer_points from public.customers where id = sale.customer_id for update;
      -- Points already spent cannot be taken back.
      points_to_take := greatest(least(points_to_take, coalesce(customer_points, 0)), 0);
      if points_to_take > 0 then
        update public.customers set points = points - points_to_take where id = sale.customer_id;
      end if;
    end if;

    if sale.partner_id is not null and sale.partner_commission > 0 then
      commission_to_take := least(round((sale.partner_commission + commission_given_back) * goods / items_total), sale.partner_commission);
      if commission_to_take > 0 then
        update public.sales set partner_commission = partner_commission - commission_to_take where id = sale.id;
      end if;
    end if;
  end if;

  update public.sale_returns
  set goods_value = goods, points_back = points_to_take, commission_back = greatest(commission_to_take, 0),
    tax_back = case when sale.tax > 0 and sale.total - coalesce(sale.delivery_fee, 0) > 0
      then least(round(round(target_refund, 2) * sale.tax / (sale.total - coalesce(sale.delivery_fee, 0)), 2), round(target_refund, 2)) else 0 end
  where id = target_return_id;

  return ref;
end;
$$;

-- ---------- Closing a shift: cash refunds came out of the till ----------

create or replace function public.close_shift(target_store_id uuid, target_counted_cash numeric, target_note text, target_location_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_shift public.shifts%rowtype;
  expected numeric;
begin
  if not public.store_belongs_to_member(target_store_id) then
    raise exception 'You are not a member of this store';
  end if;
  select * into current_shift from public.shifts
  where store_id = target_store_id and closed_at is null and location_id is not distinct from target_location_id
  for update;
  if not found then
    raise exception 'No shift is open here';
  end if;
  expected := current_shift.opening_cash
    + coalesce((select sum(amount) from public.sale_payments where shift_id = current_shift.id and payment_method = 'cash'), 0)
    + coalesce((select sum(amount) from public.shift_cash_moves where shift_id = current_shift.id), 0)
    - coalesce((select sum(refund) from public.sale_returns where shift_id = current_shift.id and refund_method = 'cash'), 0);
  update public.shifts
  set closed_at = now(), closed_by = auth.uid(), counted_cash = greatest(coalesce(target_counted_cash, 0), 0), expected_cash = expected, note = coalesce(target_note, '')
  where id = current_shift.id;
end;
$$;

-- ---------- A Sales returns account for manual journal entries ----------

create or replace function public.save_journal_entry(
  target_store_id uuid,
  target_entry_date date,
  target_description text,
  target_kind text,
  target_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  allowed_accounts text[] := array[
    'cash', 'bank', 'receivables', 'inventory_goods', 'inventory_materials', 'prepaid', 'equipment', 'accumulated_depreciation',
    'payables', 'tax_payable', 'loans', 'other_liabilities',
    'capital', 'drawings', 'opening_balances', 'retained_earnings',
    'sales', 'sales_returns', 'sales_discounts', 'rounding', 'other_income',
    'cogs', 'stock_differences', 'other_purchases',
    'expense_rent', 'expense_salaries', 'expense_marketing', 'expense_utilities', 'expense_shipping', 'expense_supplies', 'expense_commissions',
    'bank_fees', 'depreciation', 'tax_expense', 'expense_other'
  ];
  line jsonb;
  line_debit numeric;
  line_credit numeric;
  total_debit numeric := 0;
  total_credit numeric := 0;
  line_position integer := 0;
  new_entry_id uuid;
begin
  if public.store_member_role(target_store_id) <> 'owner' then
    raise exception 'Only the owner can write journal entries';
  end if;
  if target_entry_date is null then
    raise exception 'Choose a date';
  end if;
  if trim(coalesce(target_description, '')) = '' then
    raise exception 'Describe the entry';
  end if;
  if coalesce(target_kind, '') not in ('manual', 'opening', 'correction') then
    raise exception 'Unknown entry type';
  end if;
  if jsonb_typeof(target_lines) is distinct from 'array' or jsonb_array_length(target_lines) < 2 then
    raise exception 'An entry needs at least two lines';
  end if;

  for line in select * from jsonb_array_elements(target_lines)
  loop
    if not ((line->>'account') = any (allowed_accounts)) then
      raise exception 'Unknown account %', line->>'account';
    end if;
    line_debit := coalesce(nullif(line->>'debit', '')::numeric, 0);
    line_credit := coalesce(nullif(line->>'credit', '')::numeric, 0);
    if line_debit < 0 or line_credit < 0 or (line_debit = 0) = (line_credit = 0) then
      raise exception 'Each line needs either a debit or a credit';
    end if;
    total_debit := total_debit + line_debit;
    total_credit := total_credit + line_credit;
  end loop;

  if abs(total_debit - total_credit) >= 0.005 then
    raise exception 'Debits (%) and credits (%) must be equal', total_debit, total_credit;
  end if;

  insert into public.journal_entries (store_id, entry_date, description, kind, created_by)
  values (target_store_id, target_entry_date, trim(target_description), target_kind, auth.uid())
  returning id into new_entry_id;

  for line in select * from jsonb_array_elements(target_lines)
  loop
    insert into public.journal_lines (entry_id, store_id, position, account, debit, credit, note)
    values (new_entry_id, target_store_id, line_position, line->>'account',
      coalesce(nullif(line->>'debit', '')::numeric, 0), coalesce(nullif(line->>'credit', '')::numeric, 0), coalesce(line->>'note', ''));
    line_position := line_position + 1;
  end loop;

  return new_entry_id;
end;
$$;
