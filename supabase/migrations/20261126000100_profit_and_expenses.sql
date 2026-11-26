-- Profit tracking: what each product costs to make, what each sale cost, and operating expenses.

-- Cost of one unit (HPP). Managers set it on the Catalog page; it is not shown in the POS.
alter table public.products
  add column cost numeric(12, 2) not null default 0 check (cost >= 0);

-- The product's cost at the moment of sale, so later cost changes do not rewrite past profit.
alter table public.sale_items
  add column unit_cost numeric(12, 2) not null default 0 check (unit_cost >= 0);

-- record_sale now copies the cost from the product row. The browser never sends it,
-- so a tampered request cannot change recorded profit.
create or replace function public.record_sale(
  target_sale_id uuid,
  target_store_id uuid,
  target_total numeric,
  target_payment_method text,
  target_items jsonb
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
begin
  if not public.store_belongs_to_member(target_store_id) then
    raise exception 'You are not a member of this store';
  end if;

  if exists (select 1 from public.sales where id = target_sale_id) then
    return;
  end if;

  insert into public.sales (id, store_id, user_id, total, payment_method)
  values (target_sale_id, target_store_id, auth.uid(), target_total, target_payment_method);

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
    select
      target_sale_id,
      p.id,
      requested_quantity,
      (sale_item->>'unit_price')::numeric,
      p.cost
    from public.products p
    where p.id = (sale_item->>'product_id')::uuid
      and p.store_id = target_store_id;
  end loop;
end;
$$;

-- Operating expenses: rent, salaries, marketing and so on. Material purchases are not
-- expenses here; their cost reaches profit through each product's cost.
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  category text not null default 'other' check (category in ('rent', 'salaries', 'marketing', 'utilities', 'shipping', 'supplies', 'other')),
  description text not null default '',
  amount numeric(12, 2) not null check (amount > 0),
  spent_on date not null default current_date,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create index expenses_store_spent_idx on public.expenses(store_id, spent_on desc);

alter table public.expenses enable row level security;

-- Expenses are owner and manager information, so staff cannot read them either.
create policy "Managers can view expenses"
  on public.expenses for select
  using (public.store_member_role(store_id) in ('owner', 'manager'));

create policy "Managers can manage expenses"
  on public.expenses for all
  using (public.store_member_role(store_id) in ('owner', 'manager'))
  with check (public.store_member_role(store_id) in ('owner', 'manager'));
