-- Loyalty points (earned on every sale, spent as a discount) and product cost (HPP) worked out
-- from finished production batches.

-- ---------- Loyalty points ----------

create table public.loyalty_settings (
  store_id uuid primary key references public.stores(id) on delete cascade,
  enabled boolean not null default false,
  -- Spend (rupiah) that earns one point.
  spend_per_point numeric(14, 2) not null default 10000 check (spend_per_point > 0),
  -- What one point is worth (rupiah) when it is used as a discount.
  point_value numeric(14, 2) not null default 100 check (point_value >= 0),
  updated_at timestamptz not null default now()
);

alter table public.loyalty_settings enable row level security;

-- Staff need to read the rules at the till; only managers and owners change them.
create policy "Members can view loyalty settings" on public.loyalty_settings for select using (public.store_belongs_to_member(store_id));
create policy "Managers can manage loyalty settings" on public.loyalty_settings for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));

-- A customer's balance. It only changes inside record_sale.
alter table public.customers add column points integer not null default 0 check (points >= 0);

-- Staff can still add customers from the POS, but not with a points balance already on them.
drop policy if exists "Members can add customers" on public.customers;
create policy "Members can add customers" on public.customers for insert with check (public.store_belongs_to_member(store_id) and points = 0);

alter table public.sales
  add column points_earned integer not null default 0 check (points_earned >= 0),
  add column points_redeemed integer not null default 0 check (points_redeemed >= 0),
  -- The part of `discount` that came from points. The rest is the member discount.
  add column points_discount numeric(12, 2) not null default 0 check (points_discount >= 0);

-- record_sale gains points. The previous version is dropped so there is only one to call.
drop function if exists public.record_sale(uuid, uuid, numeric, text, jsonb, uuid, numeric);

create or replace function public.record_sale(
  target_sale_id uuid,
  target_store_id uuid,
  target_total numeric,
  target_payment_method text,
  target_items jsonb,
  target_customer_id uuid default null,
  target_discount numeric default 0,
  target_points_redeemed integer default 0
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
  settings public.loyalty_settings%rowtype;
  balance integer;
  redeemed integer := coalesce(target_points_redeemed, 0);
  points_off numeric := 0;
  earned integer := 0;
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

  -- What is paid must be the items minus the discount, so a sale cannot be saved for less.
  if abs(target_total - (lines_total - coalesce(target_discount, 0))) > 0.01 then
    raise exception 'Sale total does not match its items and discount';
  end if;

  if target_customer_id is not null then
    select points into balance from public.customers where id = target_customer_id and store_id = target_store_id for update;
    if not found then
      raise exception 'Customer not found';
    end if;
  end if;

  select * into settings from public.loyalty_settings where store_id = target_store_id;

  if redeemed < 0 then
    raise exception 'Points used cannot be negative';
  end if;

  if redeemed > 0 then
    if target_customer_id is null then
      raise exception 'Points can only be used by a customer';
    end if;
    if not coalesce(settings.enabled, false) then
      raise exception 'Loyalty points are switched off';
    end if;
    if balance < redeemed then
      raise exception 'The customer only has % points', balance;
    end if;
    points_off := round(redeemed * settings.point_value);
    if points_off > coalesce(target_discount, 0) + 0.005 then
      raise exception 'The discount does not cover the points used';
    end if;
  end if;

  if target_customer_id is not null and coalesce(settings.enabled, false) then
    earned := floor(target_total / settings.spend_per_point);
  end if;

  insert into public.sales (id, store_id, user_id, total, payment_method, customer_id, discount, points_earned, points_redeemed, points_discount)
  values (target_sale_id, target_store_id, auth.uid(), target_total, target_payment_method, target_customer_id, coalesce(target_discount, 0), earned, redeemed, points_off);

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

-- ---------- Product cost from production ----------

-- Same as before, plus: a receipt line may carry "unit_cost" (what one finished bottle cost to
-- make). The product's cost becomes the weighted average of the stock it already had and the
-- new bottles; a product with no cost yet simply takes the new one.
-- target_receipts: [{ "product_id": uuid, "quantity": integer, "unit_cost": number (optional) }]
create or replace function public.complete_production_batch(
  target_store_id uuid,
  target_batch_id uuid,
  target_consumptions jsonb,
  target_receipts jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  batch_status text;
  batch_name text;
  line jsonb;
  received integer;
  new_cost numeric;
  current_cost numeric;
  current_stock integer;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can complete production';
  end if;

  select status, name into batch_status, batch_name from public.production_batches where id = target_batch_id and store_id = target_store_id for update;
  if batch_status is null then
    raise exception 'Batch not found';
  end if;
  if batch_status <> 'planned' then
    raise exception 'Only a planned batch can be completed';
  end if;

  for line in select * from jsonb_array_elements(coalesce(target_consumptions, '[]'::jsonb))
  loop
    if (line->>'quantity')::numeric > 0 then
      perform public.record_material_movement(target_store_id, (line->>'material_id')::uuid, -(line->>'quantity')::numeric, 'production', null, null, batch_name);
    end if;
  end loop;

  for line in select * from jsonb_array_elements(coalesce(target_receipts, '[]'::jsonb))
  loop
    received := (line->>'quantity')::integer;
    if received > 0 then
      if line->>'unit_cost' is not null then
        new_cost := (line->>'unit_cost')::numeric;
        if new_cost < 0 then
          raise exception 'Unit cost cannot be negative';
        end if;

        select p.cost, coalesce(i.quantity, 0) into current_cost, current_stock
        from public.products p
        left join public.inventory i on i.product_id = p.id and i.store_id = p.store_id
        where p.id = (line->>'product_id')::uuid and p.store_id = target_store_id;

        update public.products
        set cost = case
              when coalesce(current_cost, 0) > 0 and current_stock > 0
                then round((current_stock * current_cost + received * new_cost) / (current_stock + received), 2)
              else round(new_cost, 2)
            end,
            updated_at = now()
        where id = (line->>'product_id')::uuid and store_id = target_store_id;
      end if;

      perform public.adjust_inventory(target_store_id, (line->>'product_id')::uuid, received, 'production_receipt', batch_name);
    end if;
  end loop;

  update public.production_batches set status = 'completed' where id = target_batch_id;
end;
$$;
