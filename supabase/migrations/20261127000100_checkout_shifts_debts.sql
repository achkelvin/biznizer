-- Checkout extras (tax, rounding, vouchers, notes, pay later, QRIS and bank transfer), cash
-- shifts with a daily recap, money owed both ways (customers who pay later, supplier bills),
-- and the owner's own money going in and out. Amounts are rupiah.

-- ---------- Store settings ----------

create table public.store_settings (
  store_id uuid primary key references public.stores(id) on delete cascade,
  -- PPN added on top of the sale, after discounts. 0 means no tax.
  tax_pct numeric(5, 2) not null default 0 check (tax_pct >= 0 and tax_pct <= 100),
  -- Round each sale's total to the nearest 100, 500 or 1000 rupiah. 0 means no rounding.
  rounding_step integer not null default 0 check (rounding_step in (0, 100, 500, 1000)),
  receipt_footer text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.store_settings enable row level security;
create policy "Members can view store settings" on public.store_settings for select using (public.store_belongs_to_member(store_id));
create policy "Managers can manage store settings" on public.store_settings for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));

-- ---------- Vouchers ----------

create table public.vouchers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  code text not null,
  name text not null default '',
  kind text not null check (kind in ('percent', 'fixed')),
  value numeric(12, 2) not null check (value > 0),
  min_order numeric(12, 2) not null default 0 check (min_order >= 0),
  expires_on date,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (kind <> 'percent' or value <= 100)
);

create unique index vouchers_store_code_idx on public.vouchers(store_id, upper(code));

alter table public.vouchers enable row level security;
create policy "Members can view vouchers" on public.vouchers for select using (public.store_belongs_to_member(store_id));
create policy "Managers can manage vouchers" on public.vouchers for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));

-- ---------- Cash shifts ----------

create table public.shifts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  opened_by uuid not null references auth.users(id) on delete restrict,
  opened_at timestamptz not null default now(),
  opening_cash numeric(12, 2) not null default 0 check (opening_cash >= 0),
  closed_at timestamptz,
  closed_by uuid references auth.users(id) on delete restrict,
  counted_cash numeric(12, 2) check (counted_cash >= 0),
  -- What should be in the drawer when it was closed: opening cash + cash taken + cash moves.
  expected_cash numeric(12, 2),
  note text not null default ''
);

-- Only one shift can be open at a time per store.
create unique index shifts_one_open_idx on public.shifts(store_id) where closed_at is null;
create index shifts_store_opened_idx on public.shifts(store_id, opened_at desc);

-- Cash put into or taken out of the drawer during a shift, e.g. change brought in or a
-- small purchase paid from the till. Positive is in, negative is out.
create table public.shift_cash_moves (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  shift_id uuid not null references public.shifts(id) on delete cascade,
  amount numeric(12, 2) not null check (amount <> 0),
  reason text not null default '',
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

alter table public.shifts enable row level security;
alter table public.shift_cash_moves enable row level security;
-- Staff run the till, so every member can see shifts. Changes go through the functions below.
create policy "Members can view shifts" on public.shifts for select using (public.store_belongs_to_member(store_id));
create policy "Members can view shift cash moves" on public.shift_cash_moves for select using (public.store_belongs_to_member(store_id));

-- ---------- Sales: more payment methods, notes, vouchers, tax, rounding, pay later ----------

alter table public.sales drop constraint if exists sales_payment_method_check;
alter table public.sales add constraint sales_payment_method_check check (payment_method in ('cash', 'card', 'qris', 'transfer', 'other'));

alter table public.sales
  add column note text not null default '',
  add column voucher_code text,
  -- The part of `discount` that came from the voucher.
  add column voucher_discount numeric(12, 2) not null default 0 check (voucher_discount >= 0),
  add column tax numeric(12, 2) not null default 0 check (tax >= 0),
  -- Added (or taken off, if negative) to reach a round total.
  add column rounding numeric(12, 2) not null default 0,
  -- How much of `total` has been paid. Less than total means the customer still owes the rest.
  add column paid_amount numeric(12, 2) not null default 0 check (paid_amount >= 0),
  add column shift_id uuid references public.shifts(id) on delete set null,
  add column due_on date;

-- Sales made before this were all paid at the till.
update public.sales set paid_amount = total;

-- What the customer still owes, kept up to date by the database so it can be filtered on.
alter table public.sales add column owed numeric(12, 2) generated always as (total - paid_amount) stored;
create index sales_owed_idx on public.sales(store_id) where owed > 0;

-- Every payment taken for a sale: at the till, or later for a sale paid afterwards.
create table public.sale_payments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  sale_id uuid not null references public.sales(id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('cash', 'card', 'qris', 'transfer', 'other')),
  paid_at timestamptz not null default now(),
  shift_id uuid references public.shifts(id) on delete set null,
  created_by uuid not null references auth.users(id) on delete restrict
);

create index sale_payments_sale_idx on public.sale_payments(sale_id);
create index sale_payments_shift_idx on public.sale_payments(shift_id) where shift_id is not null;

alter table public.sale_payments enable row level security;
create policy "Members can view sale payments" on public.sale_payments for select using (public.store_belongs_to_member(store_id));

-- Sales made before this get one payment row each, so totals by payment method stay right.
insert into public.sale_payments (store_id, sale_id, amount, payment_method, paid_at, created_by)
select store_id, id, total, payment_method, created_at, user_id from public.sales where total > 0;

drop function if exists public.record_sale(uuid, uuid, numeric, text, jsonb, uuid, numeric, integer);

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
  target_due_on date default null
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

  -- Points are earned on what was spent, not on the tax.
  if target_customer_id is not null and coalesce(loyalty.enabled, false) then
    earned := floor(greatest(target_total - coalesce(target_tax, 0), 0) / loyalty.spend_per_point);
  end if;

  select id into open_shift from public.shifts where store_id = target_store_id and closed_at is null;

  insert into public.sales (
    id, store_id, user_id, total, payment_method, customer_id, discount, points_earned, points_redeemed, points_discount,
    note, voucher_code, voucher_discount, tax, rounding, paid_amount, shift_id, due_on
  )
  values (
    target_sale_id, target_store_id, auth.uid(), target_total, target_payment_method, target_customer_id, coalesce(target_discount, 0), earned, redeemed, points_off,
    coalesce(target_note, ''), nullif(target_voucher_code, ''), coalesce(target_voucher_discount, 0), coalesce(target_tax, 0), coalesce(target_rounding, 0),
    case when coalesce(target_paid, true) then target_total else 0 end, open_shift,
    case when coalesce(target_paid, true) then null else target_due_on end
  );

  if coalesce(target_paid, true) and target_total > 0 then
    insert into public.sale_payments (store_id, sale_id, amount, payment_method, shift_id, created_by)
    values (target_store_id, target_sale_id, target_total, target_payment_method, open_shift, auth.uid());
  end if;

  if target_customer_id is not null and (redeemed > 0 or earned > 0) then
    update public.customers set points = points - redeemed + earned where id = target_customer_id;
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

-- A customer paying (part of) what they owe on an earlier sale.
create or replace function public.record_sale_payment(
  target_store_id uuid,
  target_sale_id uuid,
  target_amount numeric,
  target_payment_method text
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

  select id into open_shift from public.shifts where store_id = target_store_id and closed_at is null;
  insert into public.sale_payments (store_id, sale_id, amount, payment_method, shift_id, created_by)
  values (target_store_id, target_sale_id, target_amount, target_payment_method, open_shift, auth.uid());
  update public.sales set paid_amount = paid_amount + target_amount, due_on = case when paid_amount + target_amount >= total then null else due_on end where id = target_sale_id;
end;
$$;

create or replace function public.open_shift(target_store_id uuid, target_opening_cash numeric)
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
  if exists (select 1 from public.shifts where store_id = target_store_id and closed_at is null) then
    raise exception 'A shift is already open';
  end if;
  insert into public.shifts (store_id, opened_by, opening_cash) values (target_store_id, auth.uid(), greatest(coalesce(target_opening_cash, 0), 0)) returning id into new_id;
  return new_id;
end;
$$;

create or replace function public.add_shift_cash_move(target_store_id uuid, target_amount numeric, target_reason text)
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
  select id into open_shift from public.shifts where store_id = target_store_id and closed_at is null;
  if open_shift is null then
    raise exception 'Open a shift first';
  end if;
  insert into public.shift_cash_moves (store_id, shift_id, amount, reason, created_by) values (target_store_id, open_shift, target_amount, coalesce(target_reason, ''), auth.uid());
end;
$$;

create or replace function public.close_shift(target_store_id uuid, target_counted_cash numeric, target_note text)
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
  select * into current_shift from public.shifts where store_id = target_store_id and closed_at is null for update;
  if not found then
    raise exception 'No shift is open';
  end if;
  expected := current_shift.opening_cash
    + coalesce((select sum(amount) from public.sale_payments where shift_id = current_shift.id and payment_method = 'cash'), 0)
    + coalesce((select sum(amount) from public.shift_cash_moves where shift_id = current_shift.id), 0);
  update public.shifts
  set closed_at = now(), closed_by = auth.uid(), counted_cash = greatest(coalesce(target_counted_cash, 0), 0), expected_cash = expected, note = coalesce(target_note, '')
  where id = current_shift.id;
end;
$$;

-- ---------- Supplier bills (payables) ----------

create table public.payables (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  supplier_id uuid references public.suppliers(id) on delete set null,
  description text not null,
  amount numeric(12, 2) not null check (amount > 0),
  paid_amount numeric(12, 2) not null default 0 check (paid_amount >= 0),
  due_on date,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table public.payable_payments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  payable_id uuid not null references public.payables(id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  payment_method text not null default 'transfer' check (payment_method in ('cash', 'card', 'qris', 'transfer', 'other')),
  paid_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id) on delete restrict
);

alter table public.payables add column owed numeric(12, 2) generated always as (amount - paid_amount) stored;
create index payables_store_idx on public.payables(store_id, created_at desc);
create index payable_payments_payable_idx on public.payable_payments(payable_id);

alter table public.payables enable row level security;
alter table public.payable_payments enable row level security;
create policy "Managers can view payables" on public.payables for select using (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can add payables" on public.payables for insert with check (public.store_member_role(store_id) in ('owner', 'manager') and paid_amount = 0);
create policy "Managers can delete payables" on public.payables for delete using (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can view payable payments" on public.payable_payments for select using (public.store_member_role(store_id) in ('owner', 'manager'));

create or replace function public.pay_payable(target_store_id uuid, target_payable_id uuid, target_amount numeric, target_payment_method text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  owed numeric;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can pay supplier bills';
  end if;
  select amount - paid_amount into owed from public.payables where id = target_payable_id and store_id = target_store_id for update;
  if owed is null then
    raise exception 'Bill not found';
  end if;
  if target_amount <= 0 or target_amount > owed + 0.5 then
    raise exception 'Payment must be between zero and the % still owed', owed;
  end if;
  insert into public.payable_payments (store_id, payable_id, amount, payment_method, created_by) values (target_store_id, target_payable_id, target_amount, target_payment_method, auth.uid());
  update public.payables set paid_amount = paid_amount + target_amount where id = target_payable_id;
end;
$$;

-- ---------- Owner's capital ----------

create table public.capital_moves (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  -- deposit: the owner puts their own money in. withdrawal: the owner takes money out for themselves.
  kind text not null check (kind in ('deposit', 'withdrawal')),
  amount numeric(12, 2) not null check (amount > 0),
  note text not null default '',
  moved_on date not null default current_date,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create index capital_moves_store_idx on public.capital_moves(store_id, moved_on desc);

alter table public.capital_moves enable row level security;
-- The owner's own money is the owner's business only.
create policy "Owners can manage capital" on public.capital_moves for all using (public.store_member_role(store_id) = 'owner') with check (public.store_member_role(store_id) = 'owner');
