-- Customers with a member discount, product bundles sold at a set price, and sales that
-- remember who bought and how much discount was given.

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  phone text not null default '',
  notes text not null default '',
  -- Member discount, taken off the whole sale at the POS. 0 means a regular customer.
  discount_pct numeric(5, 2) not null default 0 check (discount_pct >= 0 and discount_pct <= 100),
  created_at timestamptz not null default now()
);

create index customers_store_name_idx on public.customers(store_id, name);

create table public.bundles (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  -- What the customer pays for the whole bundle (USD).
  price numeric(12, 2) not null check (price >= 0),
  -- [{ "product_id": uuid, "quantity": integer }]
  items jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (store_id, name)
);

alter table public.sales
  add column customer_id uuid references public.customers(id) on delete set null,
  add column discount numeric(12, 2) not null default 0 check (discount >= 0);

create index sales_customer_idx on public.sales(customer_id) where customer_id is not null;

alter table public.customers enable row level security;
alter table public.bundles enable row level security;

-- Staff run the till, so they can look up and add customers and see bundles.
create policy "Members can view customers" on public.customers for select using (public.store_belongs_to_member(store_id));
create policy "Members can add customers" on public.customers for insert with check (public.store_belongs_to_member(store_id));
create policy "Managers can change customers" on public.customers for update using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can delete customers" on public.customers for delete using (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Members can view bundles" on public.bundles for select using (public.store_belongs_to_member(store_id));
create policy "Managers can manage bundles" on public.bundles for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));

-- record_sale gains a customer and a discount. The old version is dropped first so the
-- API does not have two functions with the same name to choose between.
drop function if exists public.record_sale(uuid, uuid, numeric, text, jsonb);

create or replace function public.record_sale(
  target_sale_id uuid,
  target_store_id uuid,
  target_total numeric,
  target_payment_method text,
  target_items jsonb,
  target_customer_id uuid default null,
  target_discount numeric default 0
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

  if target_customer_id is not null and not exists (select 1 from public.customers where id = target_customer_id and store_id = target_store_id) then
    raise exception 'Customer not found';
  end if;

  insert into public.sales (id, store_id, user_id, total, payment_method, customer_id, discount)
  values (target_sale_id, target_store_id, auth.uid(), target_total, target_payment_method, target_customer_id, coalesce(target_discount, 0));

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
