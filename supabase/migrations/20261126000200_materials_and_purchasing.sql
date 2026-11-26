-- Raw materials (oils, alcohol, bottles, labels, boxes), the suppliers they come from, and a
-- log of every change to material stock. Finishing a production batch uses up materials and
-- adds finished bottles to product stock in one transaction.

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  contact text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  unique (store_id, name)
);

create table public.materials (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  -- What the material is used for, so a production batch can pick it automatically.
  kind text not null default 'other' check (kind in ('oil', 'alcohol', 'bottle30', 'bottle10', 'label', 'box', 'other')),
  unit text not null default 'pcs' check (unit in ('ml', 'g', 'pcs')),
  stock numeric(14, 3) not null default 0 check (stock >= 0),
  -- Weighted average cost of one unit (USD), updated by every purchase.
  avg_cost numeric(14, 4) not null default 0 check (avg_cost >= 0),
  low_stock_at numeric(14, 3) not null default 0 check (low_stock_at >= 0),
  created_at timestamptz not null default now(),
  unique (store_id, name)
);

create table public.material_movements (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete cascade,
  supplier_id uuid references public.suppliers(id) on delete set null,
  quantity_delta numeric(14, 3) not null check (quantity_delta <> 0),
  -- Purchases: price paid per unit. Other movements: the average cost at the time.
  unit_cost numeric(14, 4) not null default 0 check (unit_cost >= 0),
  reason text not null check (reason in ('purchase', 'production', 'adjustment', 'waste')),
  reference text,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create index materials_store_idx on public.materials(store_id, name);
create index material_movements_store_created_idx on public.material_movements(store_id, created_at desc);
create index material_movements_supplier_idx on public.material_movements(supplier_id) where supplier_id is not null;

alter table public.suppliers enable row level security;
alter table public.materials enable row level security;
alter table public.material_movements enable row level security;

create policy "Managers can view suppliers" on public.suppliers for select using (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can manage suppliers" on public.suppliers for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can view materials" on public.materials for select using (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can manage materials" on public.materials for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));
-- Movements are only written through the functions below, so there is no insert policy.
create policy "Managers can view material movements" on public.material_movements for select using (public.store_member_role(store_id) in ('owner', 'manager'));

-- Changes one material's stock and logs it. A purchase also updates the weighted average cost:
-- (old stock x old average + bought x price) / new stock.
create or replace function public.record_material_movement(
  target_store_id uuid,
  target_material_id uuid,
  target_quantity_delta numeric,
  target_reason text,
  target_unit_cost numeric default null,
  target_supplier_id uuid default null,
  target_reference text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_material public.materials%rowtype;
  next_avg numeric;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can change material stock';
  end if;
  if target_quantity_delta = 0 then
    raise exception 'Quantity must not be zero';
  end if;
  if target_reason = 'purchase' and (target_quantity_delta < 0 or coalesce(target_unit_cost, -1) < 0) then
    raise exception 'A purchase needs a positive quantity and a price';
  end if;

  select * into current_material from public.materials where id = target_material_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Material not found';
  end if;
  if current_material.stock + target_quantity_delta < 0 then
    raise exception 'Only % % of % in stock', current_material.stock, current_material.unit, current_material.name;
  end if;

  next_avg := case
    when target_reason = 'purchase' then (current_material.stock * current_material.avg_cost + target_quantity_delta * target_unit_cost) / (current_material.stock + target_quantity_delta)
    else current_material.avg_cost
  end;

  update public.materials set stock = stock + target_quantity_delta, avg_cost = next_avg where id = target_material_id;

  insert into public.material_movements (store_id, material_id, supplier_id, quantity_delta, unit_cost, reason, reference, created_by)
  values (target_store_id, target_material_id, target_supplier_id, target_quantity_delta,
    case when target_reason = 'purchase' then target_unit_cost else current_material.avg_cost end,
    target_reason, target_reference, auth.uid());
end;
$$;

-- Finishes a planned batch: takes each listed material out of stock and adds each listed
-- product's finished units to inventory. Everything happens or nothing does.
-- target_consumptions: [{ "material_id": uuid, "quantity": number }]
-- target_receipts:     [{ "product_id": uuid, "quantity": integer }]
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
      perform public.adjust_inventory(target_store_id, (line->>'product_id')::uuid, received, 'production_receipt', batch_name);
    end if;
  end loop;

  update public.production_batches set status = 'completed' where id = target_batch_id;
end;
$$;
