-- Price lists and customer tiers.
--
-- A price list (for example "Reseller" or "Marketplace") gives some products a price of their
-- own. A product with no price on a list sells at its normal price. A customer tier (for example
-- Silver, Gold, Reseller) gives its customers a member discount and, if set, a price list. The
-- POS and invoices use the tier of the customer chosen. Spend to reach is how much a customer
-- should have spent before being moved up to the tier; the app suggests it, it does not move
-- anyone by itself.
--
-- record_sale() is unchanged: it already records each item at the price it was sold at.

create table public.price_levels (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null check (trim(name) <> ''),
  created_at timestamptz not null default now()
);

create unique index price_levels_store_name_idx on public.price_levels(store_id, lower(name));

create table public.product_prices (
  price_level_id uuid not null references public.price_levels(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  price numeric(14, 2) not null check (price >= 0),
  primary key (price_level_id, product_id)
);

create table public.customer_tiers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null check (trim(name) <> ''),
  -- Taken off the whole sale, like a member discount. A customer's own discount is used instead when it is bigger.
  discount_pct numeric(5, 2) not null default 0 check (discount_pct >= 0 and discount_pct <= 100),
  -- The price list this tier pays, or null for normal prices.
  price_level_id uuid references public.price_levels(id) on delete set null,
  -- Total a customer should have spent to be moved up to this tier. 0 means it is given by hand.
  min_spend numeric(14, 2) not null default 0 check (min_spend >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create unique index customer_tiers_store_name_idx on public.customer_tiers(store_id, lower(name));

alter table public.customers
  add column if not exists tier_id uuid references public.customer_tiers(id) on delete set null;

create index if not exists customers_tier_idx on public.customers(tier_id) where tier_id is not null;

alter table public.price_levels enable row level security;
alter table public.product_prices enable row level security;
alter table public.customer_tiers enable row level security;

-- Everyone at the till needs the prices and tiers; only managers and owners change them.
create policy "Members can view price lists" on public.price_levels for select using (public.store_belongs_to_member(store_id));
create policy "Managers can manage price lists" on public.price_levels for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Members can view list prices" on public.product_prices for select using (public.store_belongs_to_member(store_id));
-- List prices are written only through set_level_prices().
create policy "Members can view customer tiers" on public.customer_tiers for select using (public.store_belongs_to_member(store_id));
create policy "Managers can manage customer tiers" on public.customer_tiers for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));

-- A tier can only use a price list of its own store.
create or replace function public.check_tier_price_level()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.price_level_id is not null and not exists (select 1 from public.price_levels where id = new.price_level_id and store_id = new.store_id) then
    raise exception 'Price list not found';
  end if;
  return new;
end;
$$;

create trigger customer_tiers_price_level_check
  before insert or update of price_level_id on public.customer_tiers
  for each row execute function public.check_tier_price_level();

-- A customer can only be put in a tier of their own store.
create or replace function public.check_customer_tier()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.tier_id is not null and not exists (select 1 from public.customer_tiers where id = new.tier_id and store_id = new.store_id) then
    raise exception 'Tier not found';
  end if;
  return new;
end;
$$;

create trigger customers_tier_check
  before insert or update of tier_id on public.customers
  for each row execute function public.check_customer_tier();

-- Sets prices on one price list. target_prices: [{ "product_id": uuid, "price": number or null }]
-- A null price takes the product off the list, so it sells at its normal price again.
create or replace function public.set_level_prices(target_store_id uuid, target_price_level_id uuid, target_prices jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  entry jsonb;
  new_price numeric;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can change prices';
  end if;
  perform 1 from public.price_levels where id = target_price_level_id and store_id = target_store_id;
  if not found then
    raise exception 'Price list not found';
  end if;

  for entry in select * from jsonb_array_elements(target_prices)
  loop
    if not exists (select 1 from public.products where id = (entry->>'product_id')::uuid and store_id = target_store_id) then
      raise exception 'A product on this price list no longer exists';
    end if;
    new_price := nullif(entry->>'price', '')::numeric;
    if new_price is null then
      delete from public.product_prices where price_level_id = target_price_level_id and product_id = (entry->>'product_id')::uuid;
    elsif new_price < 0 then
      raise exception 'Prices cannot be negative';
    else
      insert into public.product_prices (price_level_id, product_id, store_id, price)
      values (target_price_level_id, (entry->>'product_id')::uuid, target_store_id, new_price)
      on conflict (price_level_id, product_id) do update set price = excluded.price;
    end if;
  end loop;
end;
$$;
