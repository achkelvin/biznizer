-- Consignment and partner commissions, following Randu's "Konsinyasi" and "Rekanan".
--
-- Consignment goes both ways:
--   out: our stock left with a customer (a shop or reseller) to sell. They pay for what sells,
--        through record_sale(), and give back what does not.
--   in:  a supplier's stock left with us to sell. The POS sells it as usual; we owe the supplier
--        for what sold (a bill on the Debts page) and give back the rest.
-- Partners (rekanan) bring sales and earn a commission on each: a % of the sale before tax, or a
-- fixed amount per sale. Paying a partner records a Commissions expense.

-- ---------- Partners ----------

create table public.partners (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  phone text not null default '',
  -- percent: a share of each sale before tax. fixed: an amount for each sale.
  commission_kind text not null default 'percent' check (commission_kind in ('percent', 'fixed')),
  commission_value numeric(14, 2) not null default 0 check (commission_value >= 0),
  active boolean not null default true,
  note text not null default '',
  created_at timestamptz not null default now(),
  check (commission_kind = 'fixed' or commission_value <= 100)
);

create index partners_store_idx on public.partners(store_id, name);

alter table public.partners enable row level security;

-- The POS lists partners, so everyone in the store can read them.
create policy "Members can view partners"
  on public.partners for select
  using (public.store_belongs_to_member(store_id));

create policy "Managers can manage partners"
  on public.partners for all
  using (public.store_member_role(store_id) in ('owner', 'manager'))
  with check (public.store_member_role(store_id) in ('owner', 'manager'));

-- Commission paid out is an expense, so profit and the books include it.
alter table public.expenses drop constraint if exists expenses_category_check;
alter table public.expenses
  add constraint expenses_category_check check (category in ('rent', 'salaries', 'marketing', 'utilities', 'shipping', 'supplies', 'commissions', 'other'));

create table public.partner_payouts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  partner_id uuid not null references public.partners(id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  paid_on date not null default current_date,
  payment_method text not null default 'cash' check (payment_method in ('cash', 'card', 'qris', 'transfer', 'other')),
  note text not null default '',
  -- The Commissions expense for this payout. Deleting it on the Expenses page takes the payout back too.
  expense_id uuid references public.expenses(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create index partner_payouts_partner_idx on public.partner_payouts(partner_id, paid_on desc);

alter table public.partner_payouts enable row level security;

-- Written only through pay_partner() and undo_partner_payout().
create policy "Managers can view partner payouts"
  on public.partner_payouts for select
  using (public.store_member_role(store_id) in ('owner', 'manager'));

-- ---------- Consignment ----------

create table public.consignments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  direction text not null check (direction in ('out', 'in')),
  -- out: the customer holding our goods. in: the supplier whose goods we hold.
  customer_id uuid references public.customers(id) on delete restrict,
  supplier_id uuid references public.suppliers(id) on delete restrict,
  -- KON-0001, KON-0002 ... numbered by create_consignment().
  reference text not null,
  started_on date not null default current_date,
  note text not null default '',
  -- Set once everything has been sold or given back.
  closed_at timestamptz,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  check ((direction = 'out' and customer_id is not null and supplier_id is null) or (direction = 'in' and supplier_id is not null and customer_id is null)),
  unique (store_id, reference)
);

create table public.consignment_lines (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  consignment_id uuid not null references public.consignments(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete restrict,
  -- out: what the partner pays us for each one sold. in: what we pay the supplier for each one sold.
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  quantity integer not null check (quantity > 0),
  sold integer not null default 0 check (sold >= 0),
  returned integer not null default 0 check (returned >= 0),
  check (sold + returned <= quantity),
  unique (consignment_id, product_id)
);

create table public.consignment_moves (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  consignment_id uuid not null references public.consignments(id) on delete cascade,
  line_id uuid not null references public.consignment_lines(id) on delete cascade,
  kind text not null check (kind in ('sold', 'returned')),
  quantity integer not null check (quantity > 0),
  -- What was sold: the sale (out) or the supplier bill (in).
  sale_id uuid references public.sales(id) on delete set null,
  payable_id uuid references public.payables(id) on delete set null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create index consignments_store_idx on public.consignments(store_id, created_at desc);
create index consignment_lines_consignment_idx on public.consignment_lines(consignment_id);
create index consignment_moves_consignment_idx on public.consignment_moves(consignment_id, created_at);

alter table public.consignments enable row level security;
alter table public.consignment_lines enable row level security;
alter table public.consignment_moves enable row level security;

-- Written only through the functions below, which keep stock and the lines in step.
create policy "Managers can view consignments"
  on public.consignments for select
  using (public.store_member_role(store_id) in ('owner', 'manager'));

create policy "Managers can view consignment lines"
  on public.consignment_lines for select
  using (public.store_member_role(store_id) in ('owner', 'manager'));

create policy "Managers can view consignment moves"
  on public.consignment_moves for select
  using (public.store_member_role(store_id) in ('owner', 'manager'));

alter table public.sales
  add column if not exists partner_id uuid references public.partners(id) on delete restrict,
  add column if not exists partner_commission numeric(12, 2) not null default 0 check (partner_commission >= 0),
  add column if not exists consignment_id uuid references public.consignments(id) on delete set null;

create index if not exists sales_partner_idx on public.sales(partner_id) where partner_id is not null;

-- A bill for consigned goods that sold (direction in) points at the consignment.
alter table public.payables
  add column if not exists consignment_id uuid references public.consignments(id) on delete set null;

-- ---------- record_sale(), version 6 ----------

-- Version 5 had 17 arguments. Calls with 15 or 17 still work: the two new ones have defaults.
drop function if exists public.record_sale(uuid, uuid, numeric, text, jsonb, uuid, numeric, integer, text, text, numeric, numeric, numeric, boolean, date, integer, numeric);

create or replace function public.record_sale(
  target_sale_id uuid,
  target_store_id uuid,
  target_total numeric,
  target_payment_method text,
  target_items jsonb,
  target_customer_id uuid default null,
  target_discount numeric default 0,
  target_points_redeemed integer default 0,
  target_note text default '',
  target_voucher_code text default null,
  target_voucher_discount numeric default 0,
  target_tax numeric default 0,
  target_rounding numeric default 0,
  target_paid boolean default true,
  target_due_on date default null,
  -- Full stamp cards used on this sale, and what they take off (part of target_discount).
  target_stamp_cards integer default 0,
  target_stamp_discount numeric default 0,
  -- The partner who brought the sale, who earns a commission on it.
  target_partner_id uuid default null,
  -- Set when a partner shop pays for goods left with them: that consignment's stock goes down, not the shelf's.
  target_consignment_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  sale_item jsonb;
  requested_quantity integer;
  updated_rows integer;
  lines_total numeric;
  loyalty public.loyalty_settings%rowtype;
  settings public.store_settings%rowtype;
  voucher public.vouchers%rowtype;
  balance integer;
  redeemed integer := coalesce(target_points_redeemed, 0);
  points_off numeric := 0;
  stamp_rules public.stamp_settings%rowtype;
  stamp_balance integer := 0;
  cards integer := coalesce(target_stamp_cards, 0);
  stamp_off numeric := 0;
  stamps_got integer := 0;
  partner public.partners%rowtype;
  commission numeric := 0;
  consignment public.consignments%rowtype;
  consigned_line uuid;
  earned integer := 0;
  expected_tax numeric;
  open_shift uuid;
  step integer;
begin
  if not public.store_belongs_to_member(target_store_id) then
    raise exception 'You are not a member of this store';
  end if;

  if exists (select 1 from public.sales where id = target_sale_id) then
    return;
  end if;

  select coalesce(sum((line->>'quantity')::numeric * (line->>'unit_price')::numeric), 0)
  into lines_total
  from jsonb_array_elements(target_items) line;

  if coalesce(target_discount, 0) < 0 or coalesce(target_discount, 0) > lines_total then
    raise exception 'Discount must be between zero and the sale amount';
  end if;

  select * into settings from public.store_settings where store_id = target_store_id;

  -- Tax is worked out on what is left after discounts.
  expected_tax := round((lines_total - coalesce(target_discount, 0)) * coalesce(settings.tax_pct, 0) / 100);
  if abs(coalesce(target_tax, 0) - expected_tax) > 1 then
    raise exception 'Tax does not match the store tax rate';
  end if;

  step := coalesce(settings.rounding_step, 0);
  if abs(coalesce(target_rounding, 0)) > step / 2.0 + 0.5 then
    raise exception 'Rounding is larger than the store rounding step';
  end if;

  -- What is paid must be the items minus discounts plus tax and rounding.
  if abs(target_total - (lines_total - coalesce(target_discount, 0) + coalesce(target_tax, 0) + coalesce(target_rounding, 0))) > 1 then
    raise exception 'Sale total does not match its items, discount, tax and rounding';
  end if;

  if target_voucher_code is not null and target_voucher_code <> '' then
    select * into voucher from public.vouchers
    where store_id = target_store_id and upper(code) = upper(target_voucher_code) and active
      and (expires_on is null or expires_on >= current_date);
    if not found then
      raise exception 'Voucher % is not valid', target_voucher_code;
    end if;
    if lines_total < voucher.min_order then
      raise exception 'Voucher % needs a larger order', target_voucher_code;
    end if;
    if coalesce(target_voucher_discount, 0) > coalesce(target_discount, 0) + 0.5 then
      raise exception 'The discount does not cover the voucher';
    end if;
  elsif coalesce(target_voucher_discount, 0) > 0 then
    raise exception 'A voucher discount needs a voucher code';
  end if;

  if target_customer_id is not null then
    select points into balance from public.customers where id = target_customer_id and store_id = target_store_id for update;
    if not found then
      raise exception 'Customer not found';
    end if;
  end if;

  if not coalesce(target_paid, true) and target_customer_id is null then
    raise exception 'Pay later needs a customer';
  end if;

  select * into loyalty from public.loyalty_settings where store_id = target_store_id;

  if redeemed < 0 then
    raise exception 'Points used cannot be negative';
  end if;

  if redeemed > 0 then
    if target_customer_id is null then
      raise exception 'Points can only be used by a customer';
    end if;
    if not coalesce(loyalty.enabled, false) then
      raise exception 'Loyalty points are switched off';
    end if;
    if balance < redeemed then
      raise exception 'The customer only has % points', balance;
    end if;
    points_off := round(redeemed * loyalty.point_value);
    if points_off + coalesce(target_voucher_discount, 0) > coalesce(target_discount, 0) + 0.5 then
      raise exception 'The discount does not cover the points used';
    end if;
  end if;

  -- Stamp cards: a full card used on this sale, and the stamps the sale earns.
  select * into stamp_rules from public.stamp_settings where store_id = target_store_id;
  if cards < 0 then
    raise exception 'Stamp cards used cannot be negative';
  end if;
  if target_customer_id is not null then
    select stamps into stamp_balance from public.customers where id = target_customer_id for update;
  end if;
  if cards > 0 then
    if target_customer_id is null then
      raise exception 'Stamp cards can only be used by a customer';
    end if;
    if not coalesce(stamp_rules.enabled, false) then
      raise exception 'Stamp cards are switched off';
    end if;
    if stamp_balance < cards * stamp_rules.stamps_needed then
      raise exception 'The customer only has % stamps', stamp_balance;
    end if;
    -- Up to the cards' value: less when the sale is smaller than the reward.
    stamp_off := round(coalesce(target_stamp_discount, 0));
    if stamp_off < 0 or stamp_off > cards * stamp_rules.reward + 0.5 then
      raise exception 'The stamp card discount is more than the card is worth';
    end if;
    if points_off + coalesce(target_voucher_discount, 0) + stamp_off > coalesce(target_discount, 0) + 0.5 then
      raise exception 'The discount does not cover the stamp card';
    end if;
  elsif coalesce(target_stamp_discount, 0) <> 0 then
    raise exception 'A stamp card discount needs a stamp card';
  end if;
  if target_customer_id is not null and coalesce(stamp_rules.enabled, false) then
    if stamp_rules.earn_per = 'sale' then
      stamps_got := case when target_total - coalesce(target_tax, 0) >= stamp_rules.min_spend then 1 else 0 end;
    else
      select coalesce(sum((line->>'quantity')::integer), 0) into stamps_got from jsonb_array_elements(target_items) line;
    end if;
  end if;

  -- Points are earned on what was spent, not on the tax.
  if target_customer_id is not null and coalesce(loyalty.enabled, false) then
    earned := floor(greatest(target_total - coalesce(target_tax, 0), 0) / loyalty.spend_per_point);
  end if;

  if target_consignment_id is not null then
    select * into consignment from public.consignments
    where id = target_consignment_id and store_id = target_store_id and direction = 'out'
    for update;
    if not found then
      raise exception 'Consignment not found';
    end if;
    if consignment.closed_at is not null then
      raise exception 'Consignment % is already settled', consignment.reference;
    end if;
    if target_customer_id is distinct from consignment.customer_id then
      raise exception 'A consignment sale must be to the customer holding the goods';
    end if;
    if redeemed > 0 or cards > 0 then
      raise exception 'Points and stamp cards cannot be used on a consignment sale';
    end if;
    -- A shop paying for consigned goods is not a shopper: no points or stamps.
    earned := 0;
    stamps_got := 0;
  end if;

  -- Commission is worked out on what was spent before tax.
  if target_partner_id is not null then
    select * into partner from public.partners where id = target_partner_id and store_id = target_store_id;
    if not found then
      raise exception 'Partner not found';
    end if;
    if not partner.active then
      raise exception 'Partner % is switched off', partner.name;
    end if;
    commission := case
      when partner.commission_kind = 'percent' then round(greatest(target_total - coalesce(target_tax, 0), 0) * partner.commission_value / 100)
      else least(partner.commission_value, greatest(target_total - coalesce(target_tax, 0), 0))
    end;
  end if;

  select id into open_shift from public.shifts where store_id = target_store_id and closed_at is null;

  insert into public.sales (
    id, store_id, user_id, total, payment_method, customer_id, discount, points_earned, points_redeemed, points_discount,
    note, voucher_code, voucher_discount, tax, rounding, paid_amount, shift_id, due_on, stamps_earned, stamps_redeemed, stamp_discount,
    partner_id, partner_commission, consignment_id
  )
  values (
    target_sale_id, target_store_id, auth.uid(), target_total, target_payment_method, target_customer_id, coalesce(target_discount, 0), earned, redeemed, points_off,
    coalesce(target_note, ''), nullif(target_voucher_code, ''), coalesce(target_voucher_discount, 0), coalesce(target_tax, 0), coalesce(target_rounding, 0),
    case when coalesce(target_paid, true) then target_total else 0 end, open_shift,
    case when coalesce(target_paid, true) then null else target_due_on end,
    stamps_got, cards * coalesce(stamp_rules.stamps_needed, 0), stamp_off,
    target_partner_id, commission, target_consignment_id
  );

  if coalesce(target_paid, true) and target_total > 0 then
    insert into public.sale_payments (store_id, sale_id, amount, payment_method, shift_id, created_by)
    values (target_store_id, target_sale_id, target_total, target_payment_method, open_shift, auth.uid());
  end if;

  if target_customer_id is not null and (redeemed > 0 or earned > 0) then
    update public.customers set points = points - redeemed + earned where id = target_customer_id;
  end if;

  if target_customer_id is not null and (cards > 0 or stamps_got > 0) then
    update public.customers set stamps = stamps - cards * coalesce(stamp_rules.stamps_needed, 0) + stamps_got where id = target_customer_id;
  end if;

  for sale_item in select * from jsonb_array_elements(target_items)
  loop
    requested_quantity := (sale_item->>'quantity')::integer;

    if target_consignment_id is not null then
      -- The goods are already off the shelf, at the partner's: count them as sold there.
      consigned_line := null;
      update public.consignment_lines
      set sold = sold + requested_quantity
      where consignment_id = target_consignment_id
        and product_id = (sale_item->>'product_id')::uuid
        and sold + returned + requested_quantity <= quantity
      returning id into consigned_line;
      if consigned_line is null then
        raise exception 'More than the partner still holds of product %', sale_item->>'product_id';
      end if;
      insert into public.consignment_moves (store_id, consignment_id, line_id, kind, quantity, sale_id, created_by)
      values (target_store_id, target_consignment_id, consigned_line, 'sold', requested_quantity, target_sale_id, auth.uid());
    else
      update public.inventory
      set quantity = quantity - requested_quantity,
          updated_at = now()
      where store_id = target_store_id
        and product_id = (sale_item->>'product_id')::uuid
        and quantity >= requested_quantity;

      get diagnostics updated_rows = row_count;
      if updated_rows = 0 then
        raise exception 'Insufficient inventory for product %', sale_item->>'product_id';
      end if;
    end if;

    insert into public.sale_items (sale_id, product_id, quantity, unit_price, unit_cost)
    select target_sale_id, p.id, requested_quantity, (sale_item->>'unit_price')::numeric, p.cost
    from public.products p
    where p.id = (sale_item->>'product_id')::uuid
      and p.store_id = target_store_id;
  end loop;

  if target_consignment_id is not null then
    update public.consignments set closed_at = now()
    where id = target_consignment_id
      and not exists (select 1 from public.consignment_lines l where l.consignment_id = target_consignment_id and l.sold + l.returned < l.quantity);
  end if;
end;
$$;

-- ---------- Consignment functions ----------

create or replace function public.create_consignment(
  target_store_id uuid,
  target_consignment_id uuid,
  target_direction text,
  target_party_id uuid,
  target_started_on date,
  target_note text,
  target_lines jsonb
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  line jsonb;
  product public.products%rowtype;
  qty integer;
  -- Not called "price": products has a price column, and the cost update below joins it.
  line_price numeric;
  ref text;
  next_number integer;
  updated_rows integer;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can record consignment';
  end if;

  -- Sent twice (a retried request): the first one stands.
  select reference into ref from public.consignments where id = target_consignment_id and store_id = target_store_id;
  if ref is not null then
    return ref;
  end if;

  if target_direction not in ('out', 'in') then
    raise exception 'Consignment goes out to a customer or comes in from a supplier';
  end if;
  if jsonb_array_length(coalesce(target_lines, '[]'::jsonb)) = 0 then
    raise exception 'Add at least one product';
  end if;
  if target_direction = 'out' and not exists (select 1 from public.customers where id = target_party_id and store_id = target_store_id) then
    raise exception 'Customer not found';
  end if;
  if target_direction = 'in' and not exists (select 1 from public.suppliers where id = target_party_id and store_id = target_store_id) then
    raise exception 'Supplier not found';
  end if;

  select coalesce(max(nullif(regexp_replace(reference, '\D', '', 'g'), '')::integer), 0) + 1
  into next_number
  from public.consignments
  where store_id = target_store_id;
  ref := 'KON-' || lpad(next_number::text, 4, '0');

  insert into public.consignments (id, store_id, direction, customer_id, supplier_id, reference, started_on, note, created_by)
  values (
    target_consignment_id, target_store_id, target_direction,
    case when target_direction = 'out' then target_party_id end,
    case when target_direction = 'in' then target_party_id end,
    ref, coalesce(target_started_on, current_date), coalesce(target_note, ''), auth.uid()
  );

  for line in select * from jsonb_array_elements(target_lines)
  loop
    qty := (line->>'quantity')::integer;
    line_price := round(coalesce((line->>'unit_price')::numeric, 0));
    if qty is null or qty <= 0 then
      raise exception 'Each quantity must be more than zero';
    end if;
    if line_price < 0 then
      raise exception 'A price cannot be below zero';
    end if;

    select * into product from public.products where id = (line->>'product_id')::uuid and store_id = target_store_id;
    if not found then
      raise exception 'Product not found';
    end if;
    if exists (select 1 from public.consignment_lines where consignment_id = target_consignment_id and product_id = product.id) then
      raise exception '% is listed twice', product.name;
    end if;

    insert into public.consignment_lines (store_id, consignment_id, product_id, unit_price, quantity)
    values (target_store_id, target_consignment_id, product.id, line_price, qty);

    if target_direction = 'out' then
      update public.inventory
      set quantity = quantity - qty, updated_at = now()
      where store_id = target_store_id and product_id = product.id and quantity >= qty;
      get diagnostics updated_rows = row_count;
      if updated_rows = 0 then
        raise exception 'Not enough stock of %', product.name;
      end if;
    else
      -- What we pay the supplier is the cost (HPP) of these, averaged with any stock already on the shelf.
      update public.products p
      set cost = round((greatest(i.quantity, 0) * p.cost + qty * line_price) / (greatest(i.quantity, 0) + qty), 2)
      from public.inventory i
      where p.id = product.id and i.product_id = p.id and i.store_id = target_store_id;

      update public.inventory
      set quantity = quantity + qty, updated_at = now()
      where store_id = target_store_id and product_id = product.id;
      get diagnostics updated_rows = row_count;
      if updated_rows = 0 then
        raise exception 'No stock row for %', product.name;
      end if;
    end if;

    insert into public.inventory_movements (store_id, product_id, quantity_delta, reason, reference, created_by)
    values (target_store_id, product.id, case when target_direction = 'out' then -qty else qty end, case when target_direction = 'out' then 'consignment_out' else 'consignment_in' end, ref, auth.uid());
  end loop;

  return ref;
end;
$$;

-- Goods given back: from the partner to our shelf (out), or from our shelf to the supplier (in).
create or replace function public.return_consignment(
  target_store_id uuid,
  target_consignment_id uuid,
  target_lines jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  consignment public.consignments%rowtype;
  item jsonb;
  line public.consignment_lines%rowtype;
  qty integer;
  given_back integer := 0;
  updated_rows integer;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can record consignment';
  end if;
  select * into consignment from public.consignments where id = target_consignment_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Consignment not found';
  end if;
  if consignment.closed_at is not null then
    raise exception 'Consignment % is already settled', consignment.reference;
  end if;

  for item in select * from jsonb_array_elements(coalesce(target_lines, '[]'::jsonb))
  loop
    qty := coalesce((item->>'quantity')::integer, 0);
    if qty < 0 then
      raise exception 'A quantity cannot be below zero';
    end if;
    continue when qty = 0;

    select * into line from public.consignment_lines where id = (item->>'line_id')::uuid and consignment_id = consignment.id for update;
    if not found then
      raise exception 'That product is not in this consignment';
    end if;
    if line.sold + line.returned + qty > line.quantity then
      raise exception 'Only % of that product are left', line.quantity - line.sold - line.returned;
    end if;

    update public.consignment_lines set returned = returned + qty where id = line.id;

    if consignment.direction = 'out' then
      update public.inventory set quantity = quantity + qty, updated_at = now()
      where store_id = target_store_id and product_id = line.product_id;
    else
      update public.inventory set quantity = quantity - qty, updated_at = now()
      where store_id = target_store_id and product_id = line.product_id and quantity >= qty;
      get diagnostics updated_rows = row_count;
      if updated_rows = 0 then
        raise exception 'There is not that much on the shelf to give back';
      end if;
    end if;

    insert into public.inventory_movements (store_id, product_id, quantity_delta, reason, reference, created_by)
    values (target_store_id, line.product_id, case when consignment.direction = 'out' then qty else -qty end, case when consignment.direction = 'out' then 'consignment_back' else 'consignment_return' end, consignment.reference, auth.uid());

    insert into public.consignment_moves (store_id, consignment_id, line_id, kind, quantity, created_by)
    values (target_store_id, consignment.id, line.id, 'returned', qty, auth.uid());

    given_back := given_back + qty;
  end loop;

  if given_back = 0 then
    raise exception 'Enter how many were given back';
  end if;

  update public.consignments set closed_at = now()
  where id = consignment.id
    and not exists (select 1 from public.consignment_lines l where l.consignment_id = consignment.id and l.sold + l.returned < l.quantity);
end;
$$;

-- A supplier's goods that sold (direction in): one bill to the supplier for them.
create or replace function public.record_consignment_sold(
  target_store_id uuid,
  target_consignment_id uuid,
  target_lines jsonb,
  target_due_on date default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  consignment public.consignments%rowtype;
  item jsonb;
  line public.consignment_lines%rowtype;
  qty integer;
  units integer := 0;
  bill_amount numeric := 0;
  bill_id uuid;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can record consignment';
  end if;
  select * into consignment from public.consignments where id = target_consignment_id and store_id = target_store_id and direction = 'in' for update;
  if not found then
    raise exception 'Consignment not found';
  end if;
  if consignment.closed_at is not null then
    raise exception 'Consignment % is already settled', consignment.reference;
  end if;

  -- First check every line and add up the bill.
  for item in select * from jsonb_array_elements(coalesce(target_lines, '[]'::jsonb))
  loop
    qty := coalesce((item->>'quantity')::integer, 0);
    if qty < 0 then
      raise exception 'A quantity cannot be below zero';
    end if;
    continue when qty = 0;
    select * into line from public.consignment_lines where id = (item->>'line_id')::uuid and consignment_id = consignment.id for update;
    if not found then
      raise exception 'That product is not in this consignment';
    end if;
    if line.sold + line.returned + qty > line.quantity then
      raise exception 'Only % of that product are left', line.quantity - line.sold - line.returned;
    end if;
    units := units + qty;
    bill_amount := bill_amount + qty * line.unit_price;
  end loop;

  if units = 0 then
    raise exception 'Enter how many were sold';
  end if;

  if bill_amount > 0 then
    insert into public.payables (store_id, supplier_id, description, amount, due_on, created_by, consignment_id)
    values (target_store_id, consignment.supplier_id, 'Consignment ' || consignment.reference || ': ' || units || ' sold', round(bill_amount), target_due_on, auth.uid(), consignment.id)
    returning id into bill_id;
  end if;

  for item in select * from jsonb_array_elements(target_lines)
  loop
    qty := coalesce((item->>'quantity')::integer, 0);
    continue when qty = 0;
    update public.consignment_lines set sold = sold + qty where id = (item->>'line_id')::uuid and consignment_id = consignment.id;
    insert into public.consignment_moves (store_id, consignment_id, line_id, kind, quantity, payable_id, created_by)
    values (target_store_id, consignment.id, (item->>'line_id')::uuid, 'sold', qty, bill_id, auth.uid());
  end loop;

  update public.consignments set closed_at = now()
  where id = consignment.id
    and not exists (select 1 from public.consignment_lines l where l.consignment_id = consignment.id and l.sold + l.returned < l.quantity);

  return bill_id;
end;
$$;

-- Takes back a consignment entered by mistake: only while nothing has been sold or given back.
create or replace function public.delete_consignment(target_store_id uuid, target_consignment_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  consignment public.consignments%rowtype;
  line public.consignment_lines%rowtype;
  updated_rows integer;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can record consignment';
  end if;
  select * into consignment from public.consignments where id = target_consignment_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Consignment not found';
  end if;
  if exists (select 1 from public.consignment_lines where consignment_id = consignment.id and (sold > 0 or returned > 0)) then
    raise exception 'Something in % has been sold or given back, so it can no longer be deleted', consignment.reference;
  end if;

  for line in select * from public.consignment_lines where consignment_id = consignment.id
  loop
    if consignment.direction = 'out' then
      update public.inventory set quantity = quantity + line.quantity, updated_at = now()
      where store_id = target_store_id and product_id = line.product_id;
    else
      update public.inventory set quantity = quantity - line.quantity, updated_at = now()
      where store_id = target_store_id and product_id = line.product_id and quantity >= line.quantity;
      get diagnostics updated_rows = row_count;
      if updated_rows = 0 then
        raise exception 'Some of these goods have been sold already: record them as sold instead';
      end if;
    end if;
    insert into public.inventory_movements (store_id, product_id, quantity_delta, reason, reference, created_by)
    values (target_store_id, line.product_id, case when consignment.direction = 'out' then line.quantity else -line.quantity end, 'consignment_cancelled', consignment.reference, auth.uid());
  end loop;

  delete from public.consignments where id = consignment.id;
end;
$$;

-- ---------- Paying partners ----------

create or replace function public.pay_partner(
  target_store_id uuid,
  target_partner_id uuid,
  target_amount numeric,
  target_payment_method text,
  target_paid_on date default null,
  target_note text default ''
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  partner public.partners%rowtype;
  owed numeric;
  new_expense uuid;
  new_payout uuid;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can pay partners';
  end if;
  select * into partner from public.partners where id = target_partner_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Partner not found';
  end if;
  if target_payment_method not in ('cash', 'card', 'qris', 'transfer', 'other') then
    raise exception 'Unknown payment method';
  end if;

  owed := coalesce((select sum(partner_commission) from public.sales where partner_id = partner.id), 0)
    - coalesce((select sum(amount) from public.partner_payouts where partner_id = partner.id), 0);
  if target_amount is null or round(target_amount) <= 0 or round(target_amount) > owed + 0.5 then
    raise exception 'Payment must be between zero and the % still owed', round(owed);
  end if;

  insert into public.expenses (store_id, created_by, category, description, amount, spent_on, payment_method)
  values (target_store_id, auth.uid(), 'commissions', 'Commission: ' || partner.name || case when coalesce(target_note, '') <> '' then ' · ' || target_note else '' end, round(target_amount), coalesce(target_paid_on, current_date), target_payment_method)
  returning id into new_expense;

  insert into public.partner_payouts (store_id, partner_id, amount, paid_on, payment_method, note, expense_id, created_by)
  values (target_store_id, partner.id, round(target_amount), coalesce(target_paid_on, current_date), target_payment_method, coalesce(target_note, ''), new_expense, auth.uid())
  returning id into new_payout;

  return new_payout;
end;
$$;

create or replace function public.undo_partner_payout(target_store_id uuid, target_payout_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  payout public.partner_payouts%rowtype;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can pay partners';
  end if;
  select * into payout from public.partner_payouts where id = target_payout_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Payment not found';
  end if;
  -- Deleting the expense deletes the payout with it.
  if payout.expense_id is not null then
    delete from public.expenses where id = payout.expense_id;
  end if;
  delete from public.partner_payouts where id = payout.id;
end;
$$;

-- ---------- A Commissions account for manual journal entries ----------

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
    'sales', 'sales_discounts', 'rounding', 'other_income',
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
