-- Branches and warehouses (Randu's "cabang" and "gudang"), each with its own stock, and stock
-- transfers between them.
--
-- The main shop is not a row: location_id null means the main shop everywhere (sales, shifts,
-- stock changes, stock counts), so everything recorded before this keeps its meaning.
-- inventory.quantity stays the total across every location. location_stock holds what is at
-- each branch or warehouse, and the main shop has the rest: the total minus everything elsewhere.
-- So every earlier stock path (POS sales at the main shop, production, consignment, invoices,
-- the catalog) keeps working unchanged, and a deferred check makes sure the main shop's share
-- never goes below zero.

-- ---------- Locations ----------

create table public.locations (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  -- branch: a shop with its own till. warehouse: holds stock, no selling.
  kind text not null default 'branch' check (kind in ('branch', 'warehouse')),
  address text not null default '',
  -- Switched off: no selling there and nothing moved in, but its stock and history stay.
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (store_id, name)
);

alter table public.locations enable row level security;

-- The POS lists the shops, so everyone in the store can read them. Deleting goes through delete_location().
create policy "Members can view locations"
  on public.locations for select
  using (public.store_belongs_to_member(store_id));

create policy "Managers can add locations"
  on public.locations for insert
  with check (public.store_member_role(store_id) in ('owner', 'manager'));

create policy "Managers can change locations"
  on public.locations for update
  using (public.store_member_role(store_id) in ('owner', 'manager'))
  with check (public.store_member_role(store_id) in ('owner', 'manager'));

create table public.location_stock (
  store_id uuid not null references public.stores(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  quantity integer not null default 0 check (quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (location_id, product_id)
);

create index location_stock_product_idx on public.location_stock(store_id, product_id);

alter table public.location_stock enable row level security;

-- Written only by the functions below.
create policy "Members can view location stock"
  on public.location_stock for select
  using (public.store_belongs_to_member(store_id));

-- What the main shop has of a product: the total minus what is at branches and warehouses.
create or replace function public.main_stock(target_store_id uuid, target_product_id uuid)
returns integer
language sql
stable
set search_path = public
as $$
  select (
    coalesce((select quantity from public.inventory where store_id = target_store_id and product_id = target_product_id), 0)
    - coalesce((select sum(quantity) from public.location_stock where store_id = target_store_id and product_id = target_product_id), 0)
  )::integer;
$$;

-- Checked when the transaction ends, so a function can lower a branch and the total in either order.
create or replace function public.check_main_stock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  product_name text;
begin
  if public.main_stock(new.store_id, new.product_id) < 0 then
    select name into product_name from public.products where id = new.product_id;
    raise exception 'Not enough % at the main shop: the rest is at other locations', coalesce(product_name, 'stock');
  end if;
  return null;
end;
$$;

create constraint trigger inventory_main_stock_check
  after insert or update of quantity on public.inventory
  deferrable initially deferred
  for each row execute function public.check_main_stock();

create constraint trigger location_stock_main_check
  after insert or update of quantity on public.location_stock
  deferrable initially deferred
  for each row execute function public.check_main_stock();

-- ---------- Where things happened ----------

alter table public.sales add column if not exists location_id uuid references public.locations(id) on delete restrict;
alter table public.shifts add column if not exists location_id uuid references public.locations(id) on delete restrict;
alter table public.inventory_movements add column if not exists location_id uuid references public.locations(id) on delete restrict;
alter table public.stock_counts add column if not exists location_id uuid references public.locations(id) on delete restrict;

create index if not exists sales_location_idx on public.sales(location_id) where location_id is not null;

-- One open shift per shop instead of one per store.
drop index if exists public.shifts_one_open_idx;
create unique index shifts_one_open_idx on public.shifts(store_id, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid)) where closed_at is null;

-- Checks a location for selling or keeping a till: it must be this store's, switched on, and a shop.
create or replace function public.require_branch(target_store_id uuid, target_location_id uuid)
returns void
language plpgsql
stable
set search_path = public
as $$
declare
  place public.locations%rowtype;
begin
  if target_location_id is null then
    return;
  end if;
  select * into place from public.locations where id = target_location_id and store_id = target_store_id;
  if not found then
    raise exception 'Location not found';
  end if;
  if not place.active then
    raise exception '% is switched off', place.name;
  end if;
  if place.kind <> 'branch' then
    raise exception '% is a warehouse, which has no till', place.name;
  end if;
end;
$$;

-- ---------- record_sale(), version 7 ----------

-- Version 6 had 19 arguments. Calls with 15, 17 or 19 still work: the new one has a default.
drop function if exists public.record_sale(uuid, uuid, numeric, text, jsonb, uuid, numeric, integer, text, text, numeric, numeric, numeric, boolean, date, integer, numeric, uuid, uuid);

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
  target_consignment_id uuid default null,
  -- The branch the sale was made at; its stock goes down and its open shift gets the sale. Null is the main shop.
  target_location_id uuid default null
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
  sale_location public.locations%rowtype;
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

  if target_location_id is not null then
    select * into sale_location from public.locations where id = target_location_id and store_id = target_store_id;
    if not found then
      raise exception 'Location not found';
    end if;
    if not sale_location.active then
      raise exception '% is switched off', sale_location.name;
    end if;
    if sale_location.kind <> 'branch' then
      raise exception '% is a warehouse: sell from a shop', sale_location.name;
    end if;
  end if;

  -- Each shop has its own till, so the sale goes to the shift open at its location.
  select id into open_shift from public.shifts
  where store_id = target_store_id and closed_at is null and location_id is not distinct from target_location_id;

  insert into public.sales (
    id, store_id, user_id, total, payment_method, customer_id, discount, points_earned, points_redeemed, points_discount,
    note, voucher_code, voucher_discount, tax, rounding, paid_amount, shift_id, due_on, stamps_earned, stamps_redeemed, stamp_discount,
    partner_id, partner_commission, consignment_id, location_id
  )
  values (
    target_sale_id, target_store_id, auth.uid(), target_total, target_payment_method, target_customer_id, coalesce(target_discount, 0), earned, redeemed, points_off,
    coalesce(target_note, ''), nullif(target_voucher_code, ''), coalesce(target_voucher_discount, 0), coalesce(target_tax, 0), coalesce(target_rounding, 0),
    case when coalesce(target_paid, true) then target_total else 0 end, open_shift,
    case when coalesce(target_paid, true) then null else target_due_on end,
    stamps_got, cards * coalesce(stamp_rules.stamps_needed, 0), stamp_off,
    target_partner_id, commission, target_consignment_id, target_location_id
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
      -- Sold at a branch: its own stock goes down as well as the total.
      if target_location_id is not null then
        update public.location_stock
        set quantity = quantity - requested_quantity, updated_at = now()
        where location_id = target_location_id
          and product_id = (sale_item->>'product_id')::uuid
          and quantity >= requested_quantity;
        get diagnostics updated_rows = row_count;
        if updated_rows = 0 then
          raise exception 'Not enough % at %', coalesce((select name from public.products where id = (sale_item->>'product_id')::uuid), 'stock'), sale_location.name;
        end if;
      end if;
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

-- ---------- Payments and shifts at a location ----------

drop function if exists public.record_sale_payment(uuid, uuid, numeric, text);

create or replace function public.record_sale_payment(
  target_store_id uuid,
  target_sale_id uuid,
  target_amount numeric,
  target_payment_method text,
  -- Where the money was taken, so it is counted in that shop's open shift. Null is the main shop.
  target_location_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  owed numeric;
  open_shift uuid;
begin
  if not public.store_belongs_to_member(target_store_id) then
    raise exception 'You are not a member of this store';
  end if;
  select total - paid_amount into owed from public.sales where id = target_sale_id and store_id = target_store_id for update;
  if owed is null then
    raise exception 'Sale not found';
  end if;
  if target_amount <= 0 or target_amount > owed + 0.5 then
    raise exception 'Payment must be between zero and the % still owed', owed;
  end if;

  select id into open_shift from public.shifts
  where store_id = target_store_id and closed_at is null and location_id is not distinct from target_location_id;
  insert into public.sale_payments (store_id, sale_id, amount, payment_method, shift_id, created_by)
  values (target_store_id, target_sale_id, target_amount, target_payment_method, open_shift, auth.uid());
  update public.sales set paid_amount = paid_amount + target_amount, due_on = case when paid_amount + target_amount >= total then null else due_on end where id = target_sale_id;
end;
$$;

drop function if exists public.open_shift(uuid, numeric);

create or replace function public.open_shift(target_store_id uuid, target_opening_cash numeric, target_location_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
begin
  if not public.store_belongs_to_member(target_store_id) then
    raise exception 'You are not a member of this store';
  end if;
  perform public.require_branch(target_store_id, target_location_id);
  if exists (select 1 from public.shifts where store_id = target_store_id and closed_at is null and location_id is not distinct from target_location_id) then
    raise exception 'A shift is already open here';
  end if;
  insert into public.shifts (store_id, opened_by, opening_cash, location_id)
  values (target_store_id, auth.uid(), greatest(coalesce(target_opening_cash, 0), 0), target_location_id)
  returning id into new_id;
  return new_id;
end;
$$;

drop function if exists public.add_shift_cash_move(uuid, numeric, text);

create or replace function public.add_shift_cash_move(target_store_id uuid, target_amount numeric, target_reason text, target_location_id uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  open_shift uuid;
begin
  if not public.store_belongs_to_member(target_store_id) then
    raise exception 'You are not a member of this store';
  end if;
  select id into open_shift from public.shifts
  where store_id = target_store_id and closed_at is null and location_id is not distinct from target_location_id;
  if open_shift is null then
    raise exception 'Open a shift first';
  end if;
  insert into public.shift_cash_moves (store_id, shift_id, amount, reason, created_by) values (target_store_id, open_shift, target_amount, coalesce(target_reason, ''), auth.uid());
end;
$$;

drop function if exists public.close_shift(uuid, numeric, text);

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
    + coalesce((select sum(amount) from public.shift_cash_moves where shift_id = current_shift.id), 0);
  update public.shifts
  set closed_at = now(), closed_by = auth.uid(), counted_cash = greatest(coalesce(target_counted_cash, 0), 0), expected_cash = expected, note = coalesce(target_note, '')
  where id = current_shift.id;
end;
$$;

-- ---------- Stock changes at a location ----------

drop function if exists public.adjust_inventory(uuid, uuid, integer, text, text);

create or replace function public.adjust_inventory(
  target_store_id uuid,
  target_product_id uuid,
  target_quantity_delta integer,
  target_reason text,
  target_reference text default null,
  -- The branch or warehouse whose stock changes. Null is the main shop.
  target_location_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_quantity integer;
  place public.locations%rowtype;
  updated_rows integer;
begin
  if not public.store_belongs_to_member(target_store_id) then
    raise exception 'You are not a member of this store';
  end if;
  if target_quantity_delta = 0 then
    raise exception 'Adjustment quantity must not be zero';
  end if;

  select quantity into current_quantity from public.inventory
  where store_id = target_store_id and product_id = target_product_id
  for update;
  if current_quantity is null then
    raise exception 'Inventory row not found for this product';
  end if;
  if current_quantity + target_quantity_delta < 0 then
    raise exception 'Adjustment would result in negative stock';
  end if;

  if target_location_id is not null then
    select * into place from public.locations where id = target_location_id and store_id = target_store_id;
    if not found then
      raise exception 'Location not found';
    end if;
    insert into public.location_stock (store_id, location_id, product_id, quantity)
    values (target_store_id, target_location_id, target_product_id, 0)
    on conflict (location_id, product_id) do nothing;
    update public.location_stock
    set quantity = quantity + target_quantity_delta, updated_at = now()
    where location_id = target_location_id and product_id = target_product_id and quantity + target_quantity_delta >= 0;
    get diagnostics updated_rows = row_count;
    if updated_rows = 0 then
      raise exception 'That would leave % below zero', place.name;
    end if;
  end if;

  update public.inventory
  set quantity = quantity + target_quantity_delta, updated_at = now()
  where store_id = target_store_id and product_id = target_product_id;

  insert into public.inventory_movements (store_id, product_id, quantity_delta, reason, reference, created_by, location_id)
  values (target_store_id, target_product_id, target_quantity_delta, target_reason, target_reference, auth.uid(), target_location_id);
end;
$$;

-- ---------- Transfers ----------

create table public.stock_transfers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  -- TRF-0001, TRF-0002 ... numbered by transfer_stock().
  reference text not null,
  -- Null is the main shop.
  from_location_id uuid references public.locations(id) on delete restrict,
  to_location_id uuid references public.locations(id) on delete restrict,
  transferred_on date not null default current_date,
  note text not null default '',
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (from_location_id is distinct from to_location_id),
  unique (store_id, reference)
);

create table public.stock_transfer_lines (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  transfer_id uuid not null references public.stock_transfers(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  quantity integer not null check (quantity > 0),
  unique (transfer_id, product_id)
);

create index stock_transfers_store_idx on public.stock_transfers(store_id, created_at desc);
create index stock_transfer_lines_transfer_idx on public.stock_transfer_lines(transfer_id);

alter table public.stock_transfers enable row level security;
alter table public.stock_transfer_lines enable row level security;

create policy "Managers can view stock transfers"
  on public.stock_transfers for select
  using (public.store_member_role(store_id) in ('owner', 'manager'));

create policy "Managers can view stock transfer lines"
  on public.stock_transfer_lines for select
  using (public.store_member_role(store_id) in ('owner', 'manager'));

-- A location's name for messages: "the main shop" for null.
create or replace function public.location_label(target_location_id uuid)
returns text
language sql
stable
set search_path = public
as $$
  select coalesce((select name from public.locations where id = target_location_id), 'the main shop');
$$;

-- Moves stock from one place to another. The total does not change. Returns the reference.
create or replace function public.transfer_stock(
  target_store_id uuid,
  target_transfer_id uuid,
  target_from_location_id uuid,
  target_to_location_id uuid,
  target_transferred_on date,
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
  ref text;
  next_number integer;
  updated_rows integer;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can move stock';
  end if;

  -- Sent twice (a retried request): the first one stands.
  select reference into ref from public.stock_transfers where id = target_transfer_id and store_id = target_store_id;
  if ref is not null then
    return ref;
  end if;

  if target_from_location_id is not distinct from target_to_location_id then
    raise exception 'Choose two different places';
  end if;
  if target_from_location_id is not null and not exists (select 1 from public.locations where id = target_from_location_id and store_id = target_store_id) then
    raise exception 'Location not found';
  end if;
  if target_to_location_id is not null and not exists (select 1 from public.locations where id = target_to_location_id and store_id = target_store_id and active) then
    raise exception 'Stock can only go to a location that is switched on';
  end if;
  if jsonb_array_length(coalesce(target_lines, '[]'::jsonb)) = 0 then
    raise exception 'Add at least one product';
  end if;

  select coalesce(max(nullif(regexp_replace(reference, '\D', '', 'g'), '')::integer), 0) + 1
  into next_number
  from public.stock_transfers
  where store_id = target_store_id;
  ref := 'TRF-' || lpad(next_number::text, 4, '0');

  insert into public.stock_transfers (id, store_id, reference, from_location_id, to_location_id, transferred_on, note, created_by)
  values (target_transfer_id, target_store_id, ref, target_from_location_id, target_to_location_id, coalesce(target_transferred_on, current_date), coalesce(target_note, ''), auth.uid());

  for line in select * from jsonb_array_elements(target_lines)
  loop
    qty := (line->>'quantity')::integer;
    if qty is null or qty <= 0 then
      raise exception 'Each quantity must be more than zero';
    end if;
    select * into product from public.products where id = (line->>'product_id')::uuid and store_id = target_store_id;
    if not found then
      raise exception 'Product not found';
    end if;
    if exists (select 1 from public.stock_transfer_lines where transfer_id = target_transfer_id and product_id = product.id) then
      raise exception '% is listed twice', product.name;
    end if;

    insert into public.stock_transfer_lines (store_id, transfer_id, product_id, quantity)
    values (target_store_id, target_transfer_id, product.id, qty);

    if target_from_location_id is null then
      if public.main_stock(target_store_id, product.id) < qty then
        raise exception 'Not enough % at the main shop', product.name;
      end if;
    else
      update public.location_stock
      set quantity = quantity - qty, updated_at = now()
      where location_id = target_from_location_id and product_id = product.id and quantity >= qty;
      get diagnostics updated_rows = row_count;
      if updated_rows = 0 then
        raise exception 'Not enough % at %', product.name, public.location_label(target_from_location_id);
      end if;
    end if;

    if target_to_location_id is not null then
      insert into public.location_stock (store_id, location_id, product_id, quantity)
      values (target_store_id, target_to_location_id, product.id, qty)
      on conflict (location_id, product_id) do update set quantity = public.location_stock.quantity + excluded.quantity, updated_at = now();
    end if;
  end loop;

  return ref;
end;
$$;

-- Takes a transfer back: the goods go back where they came from, if they are still there.
create or replace function public.undo_stock_transfer(target_store_id uuid, target_transfer_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  transfer public.stock_transfers%rowtype;
  line public.stock_transfer_lines%rowtype;
  product_name text;
  updated_rows integer;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can move stock';
  end if;
  select * into transfer from public.stock_transfers where id = target_transfer_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Transfer not found';
  end if;

  for line in select * from public.stock_transfer_lines where transfer_id = transfer.id
  loop
    select name into product_name from public.products where id = line.product_id;
    if transfer.to_location_id is null then
      if public.main_stock(target_store_id, line.product_id) < line.quantity then
        raise exception 'Some of % has been sold or moved at the main shop since', product_name;
      end if;
    else
      update public.location_stock
      set quantity = quantity - line.quantity, updated_at = now()
      where location_id = transfer.to_location_id and product_id = line.product_id and quantity >= line.quantity;
      get diagnostics updated_rows = row_count;
      if updated_rows = 0 then
        raise exception 'Some of % has been sold or moved at % since', product_name, public.location_label(transfer.to_location_id);
      end if;
    end if;
    if transfer.from_location_id is not null then
      insert into public.location_stock (store_id, location_id, product_id, quantity)
      values (target_store_id, transfer.from_location_id, line.product_id, line.quantity)
      on conflict (location_id, product_id) do update set quantity = public.location_stock.quantity + excluded.quantity, updated_at = now();
    end if;
  end loop;

  delete from public.stock_transfers where id = transfer.id;
end;
$$;

-- Deletes a location added by mistake: only with no stock and nothing recorded there.
create or replace function public.delete_location(target_store_id uuid, target_location_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  place public.locations%rowtype;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can change locations';
  end if;
  select * into place from public.locations where id = target_location_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Location not found';
  end if;
  if exists (select 1 from public.location_stock where location_id = place.id and quantity > 0) then
    raise exception 'Move the stock at % somewhere else first', place.name;
  end if;
  if exists (select 1 from public.sales where location_id = place.id)
    or exists (select 1 from public.shifts where location_id = place.id)
    or exists (select 1 from public.inventory_movements where location_id = place.id)
    or exists (select 1 from public.stock_counts where location_id = place.id)
    or exists (select 1 from public.stock_transfers where from_location_id = place.id or to_location_id = place.id) then
    raise exception '% has a history, so it cannot be deleted. Switch it off instead.', place.name;
  end if;
  delete from public.locations where id = place.id;
end;
$$;

-- ---------- Stock counts at a location ----------

drop function if exists public.start_stock_count(uuid, text, boolean, boolean);

-- Starts a count of one place's shelves. Materials are kept at the main shop, so only a main-shop count can include them.
create or replace function public.start_stock_count(target_store_id uuid, target_name text, target_products boolean, target_materials boolean, target_location_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_count_id uuid;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can count stock';
  end if;
  if not coalesce(target_products, false) and not coalesce(target_materials, false) then
    raise exception 'Choose products, materials or both';
  end if;
  if target_location_id is not null then
    if not exists (select 1 from public.locations where id = target_location_id and store_id = target_store_id) then
      raise exception 'Location not found';
    end if;
    if coalesce(target_materials, false) then
      raise exception 'Materials are kept at the main shop: count them there';
    end if;
  end if;

  insert into public.stock_counts (store_id, name, created_by, location_id)
  values (target_store_id, coalesce(nullif(trim(target_name), ''), 'Stock count ' || to_char(current_date, 'YYYY-MM-DD')), auth.uid(), target_location_id)
  returning id into new_count_id;

  if target_products then
    insert into public.stock_count_lines (stock_count_id, store_id, item_kind, product_id, item_name, unit)
    select new_count_id, target_store_id, 'product', p.id, p.name, 'pcs'
    from public.products p where p.store_id = target_store_id and p.active;
  end if;
  if target_materials then
    insert into public.stock_count_lines (stock_count_id, store_id, item_kind, material_id, item_name, unit)
    select new_count_id, target_store_id, 'material', m.id, m.name, m.unit
    from public.materials m where m.store_id = target_store_id;
  end if;

  return new_count_id;
end;
$$;

-- Finishes a count: each counted product's stock at the count's place becomes what was counted
-- (the total moves by the same difference), materials likewise, and each difference is logged.
create or replace function public.complete_stock_count(target_store_id uuid, target_count_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  sheet public.stock_counts%rowtype;
  line_row public.stock_count_lines%rowtype;
  on_hand numeric;
  total_qty integer;
  difference integer;
  one_unit_cost numeric;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can count stock';
  end if;

  select * into sheet from public.stock_counts where id = target_count_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Stock count not found';
  end if;
  if sheet.status <> 'counting' then
    raise exception 'This stock count is already finished';
  end if;
  if not exists (select 1 from public.stock_count_lines where stock_count_id = sheet.id and counted is not null) then
    raise exception 'Count at least one item first';
  end if;

  for line_row in select * from public.stock_count_lines where stock_count_id = sheet.id and counted is not null
  loop
    if line_row.item_kind = 'product' then
      -- The product was deleted after the count started: nothing to change.
      continue when line_row.product_id is null;
      select quantity into total_qty from public.inventory where store_id = target_store_id and product_id = line_row.product_id for update;
      if not found then
        raise exception 'No stock record for %', line_row.item_name;
      end if;
      if sheet.location_id is null then
        on_hand := public.main_stock(target_store_id, line_row.product_id);
      else
        insert into public.location_stock (store_id, location_id, product_id, quantity)
        values (target_store_id, sheet.location_id, line_row.product_id, 0)
        on conflict (location_id, product_id) do nothing;
        select quantity into on_hand from public.location_stock where location_id = sheet.location_id and product_id = line_row.product_id for update;
      end if;
      select coalesce(cost, 0) into one_unit_cost from public.products where id = line_row.product_id;
      difference := (line_row.counted - on_hand)::integer;
      if difference <> 0 then
        if sheet.location_id is not null then
          update public.location_stock set quantity = line_row.counted::integer, updated_at = now()
          where location_id = sheet.location_id and product_id = line_row.product_id;
        end if;
        update public.inventory set quantity = quantity + difference, updated_at = now()
        where store_id = target_store_id and product_id = line_row.product_id;
        insert into public.inventory_movements (store_id, product_id, quantity_delta, reason, reference, created_by, location_id)
        values (target_store_id, line_row.product_id, difference, 'stock_take', sheet.name, auth.uid(), sheet.location_id);
      end if;
    else
      continue when line_row.material_id is null;
      select stock, avg_cost into on_hand, one_unit_cost from public.materials where id = line_row.material_id and store_id = target_store_id for update;
      continue when not found;
      if line_row.counted <> on_hand then
        update public.materials set stock = line_row.counted where id = line_row.material_id;
        insert into public.material_movements (store_id, material_id, quantity_delta, unit_cost, reason, reference, created_by)
        values (target_store_id, line_row.material_id, line_row.counted - on_hand, one_unit_cost, 'adjustment', sheet.name, auth.uid());
      end if;
    end if;
    update public.stock_count_lines set system_qty = on_hand, unit_cost = one_unit_cost where id = line_row.id;
  end loop;

  update public.stock_counts set status = 'completed', completed_at = now() where id = sheet.id;
end;
$$;
