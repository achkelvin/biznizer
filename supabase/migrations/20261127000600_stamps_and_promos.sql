-- Stamp cards and product promos.
--
-- A product promo takes a % or an amount off one product's price between two dates. The POS
-- uses the promo price, and record_sale() already records each item at the price it was sold at.
-- A stamp card gives a customer stamps on each sale: one per item, or one per sale above a
-- minimum spend. A full card is worth a fixed amount off a later sale. record_sale() is replaced
-- again (version 5) to count stamps and check a card being used, in the same transaction.

create table public.product_promos (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  name text not null default '',
  kind text not null check (kind in ('percent', 'fixed')),
  -- A percentage (1 to 100) or an amount in rupiah, off each unit.
  value numeric(14, 2) not null check (value > 0),
  starts_on date,
  ends_on date,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (kind = 'fixed' or value <= 100),
  check (starts_on is null or ends_on is null or ends_on >= starts_on)
);

create index product_promos_store_idx on public.product_promos(store_id, product_id);

create table public.stamp_settings (
  store_id uuid primary key references public.stores(id) on delete cascade,
  enabled boolean not null default false,
  stamps_needed integer not null default 10 check (stamps_needed between 1 and 100),
  -- item: one stamp for each item bought. sale: one stamp for a sale of at least min_spend before tax.
  earn_per text not null default 'item' check (earn_per in ('item', 'sale')),
  min_spend numeric(14, 2) not null default 0 check (min_spend >= 0),
  -- What a full card takes off a sale, in rupiah.
  reward numeric(14, 2) not null default 0 check (reward >= 0),
  updated_at timestamptz not null default now()
);

alter table public.product_promos enable row level security;
alter table public.stamp_settings enable row level security;

create policy "Members can view product promos" on public.product_promos for select using (public.store_belongs_to_member(store_id));
create policy "Managers can manage product promos" on public.product_promos for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Members can view stamp settings" on public.stamp_settings for select using (public.store_belongs_to_member(store_id));
create policy "Managers can manage stamp settings" on public.stamp_settings for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));

-- A promo can only be on a product of its own store.
create or replace function public.check_promo_product()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (select 1 from public.products where id = new.product_id and store_id = new.store_id) then
    raise exception 'Product not found';
  end if;
  return new;
end;
$$;

create trigger product_promos_product_check
  before insert or update of product_id, store_id on public.product_promos
  for each row execute function public.check_promo_product();

alter table public.customers add column if not exists stamps integer not null default 0 check (stamps >= 0);

alter table public.sales
  add column if not exists stamps_earned integer not null default 0,
  add column if not exists stamps_redeemed integer not null default 0,
  add column if not exists stamp_discount numeric(12, 2) not null default 0;

-- Version 4 had 15 arguments. Calls with 15 still work: the new last one has a default.
drop function if exists public.record_sale(uuid, uuid, numeric, text, jsonb, uuid, numeric, integer, text, text, numeric, numeric, numeric, boolean, date);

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
  target_stamp_discount numeric default 0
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

  select id into open_shift from public.shifts where store_id = target_store_id and closed_at is null;

  insert into public.sales (
    id, store_id, user_id, total, payment_method, customer_id, discount, points_earned, points_redeemed, points_discount,
    note, voucher_code, voucher_discount, tax, rounding, paid_amount, shift_id, due_on, stamps_earned, stamps_redeemed, stamp_discount
  )
  values (
    target_sale_id, target_store_id, auth.uid(), target_total, target_payment_method, target_customer_id, coalesce(target_discount, 0), earned, redeemed, points_off,
    coalesce(target_note, ''), nullif(target_voucher_code, ''), coalesce(target_voucher_discount, 0), coalesce(target_tax, 0), coalesce(target_rounding, 0),
    case when coalesce(target_paid, true) then target_total else 0 end, open_shift,
    case when coalesce(target_paid, true) then null else target_due_on end,
    stamps_got, cards * coalesce(stamp_rules.stamps_needed, 0), stamp_off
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

    insert into public.sale_items (sale_id, product_id, quantity, unit_price, unit_cost)
    select target_sale_id, p.id, requested_quantity, (sale_item->>'unit_price')::numeric, p.cost
    from public.products p
    where p.id = (sale_item->>'product_id')::uuid
      and p.store_id = target_store_id;
  end loop;
end;
$$;
