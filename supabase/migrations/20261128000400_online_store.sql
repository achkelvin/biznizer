-- Online store (toko online), following Randu's web store: a public page at /shop/<address>
-- listing the products the shop chooses, where customers order without an account. An order
-- waits for the shop; accepting it records it as a normal sale through record_sale() (to the
-- customer found or added by their WhatsApp number), so stock, points, receipts and the books
-- all work as for a sale at the till. Online orders are filled from the main shop.
--
-- Visitors are not signed in, so they only reach the store through three functions that show
-- what the shop has put online: get_storefront(), place_online_order() and get_online_order().

-- ---------- Settings and what is sold online ----------

create table public.online_store_settings (
  store_id uuid primary key references public.stores(id) on delete cascade,
  enabled boolean not null default false,
  -- The page address, /shop/<slug>: lower-case letters, digits and dashes.
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  display_name text not null default '' check (length(display_name) <= 80),
  tagline text not null default '' check (length(tagline) <= 160),
  -- Shown to customers so they can message the shop about an order.
  whatsapp text not null default '',
  pickup boolean not null default true,
  delivery boolean not null default true,
  -- Shown at checkout: how to pay, where to pick up, which areas get delivery.
  instructions text not null default '' check (length(instructions) <= 1000),
  updated_at timestamptz not null default now(),
  check (pickup or delivery)
);

create unique index online_store_settings_slug_idx on public.online_store_settings(slug);

alter table public.online_store_settings enable row level security;

create policy "Members can view the online store settings"
  on public.online_store_settings for select
  using (public.store_belongs_to_member(store_id));

create policy "Managers can manage the online store settings"
  on public.online_store_settings for all
  using (public.store_member_role(store_id) in ('owner', 'manager'))
  with check (public.store_member_role(store_id) in ('owner', 'manager'));

alter table public.products
  add column if not exists sell_online boolean not null default true,
  add column if not exists online_description text not null default '' check (length(online_description) <= 1000);

-- ---------- Orders ----------

create table public.online_orders (
  id uuid primary key,
  store_id uuid not null references public.stores(id) on delete cascade,
  -- WEB-0001, WEB-0002 ... numbered by place_online_order().
  number text not null,
  -- new: waiting for the shop. accepted: recorded as a sale. completed: picked up or delivered.
  status text not null default 'new' check (status in ('new', 'accepted', 'completed', 'cancelled')),
  customer_name text not null check (length(trim(customer_name)) between 1 and 100),
  -- Digits with the country code (62...), as normalize_phone() gives it.
  customer_phone text not null,
  fulfilment text not null check (fulfilment in ('pickup', 'delivery')),
  address text not null default '' check (length(address) <= 500),
  note text not null default '' check (length(note) <= 500),
  -- What the items came to at the prices shown online, before tax.
  items_total numeric(12, 2) not null default 0 check (items_total >= 0),
  customer_id uuid references public.customers(id) on delete set null,
  sale_id uuid references public.sales(id) on delete set null,
  cancel_reason text not null default '' check (length(cancel_reason) <= 300),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  unique (store_id, number)
);

create table public.online_order_items (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  order_id uuid not null references public.online_orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  -- Kept so the order still reads correctly if the product is renamed or deleted.
  product_name text not null,
  quantity integer not null check (quantity between 1 and 99),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  promo_name text not null default ''
);

create index online_orders_store_idx on public.online_orders(store_id, created_at desc);
create index online_order_items_order_idx on public.online_order_items(order_id);

alter table public.online_orders enable row level security;
alter table public.online_order_items enable row level security;

-- The whole team handles orders, like sales at the till. Written only by the functions below.
create policy "Members can view online orders"
  on public.online_orders for select
  using (public.store_belongs_to_member(store_id));

create policy "Members can view online order items"
  on public.online_order_items for select
  using (public.store_belongs_to_member(store_id));

-- ---------- Helpers ----------

-- A phone number as digits with the country code: 0812..., 812... and +62 812... all become 62812...
create or replace function public.normalize_phone(raw text)
returns text
language sql
immutable
as $$
  select case
    when digits like '0%' then '62' || substr(digits, 2)
    when digits like '8%' then '62' || digits
    else digits
  end
  from (select regexp_replace(coalesce(raw, ''), '\D', '', 'g') as digits) cleaned;
$$;

-- A product's price online: the normal price, or the best running promo on it (same rule as
-- the POS: a percentage off rounded to whole rupiah, or a fixed amount, never below zero).
create or replace function public.online_price(target_product_id uuid)
returns table (unit_price numeric, promo_name text)
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(best.price, p.price), coalesce(best.name, '')
  from public.products p
  left join lateral (
    select greatest(0, p.price - case when pr.kind = 'percent' then round(p.price * pr.value / 100) else round(pr.value) end) as price, pr.name
    from public.product_promos pr
    where pr.product_id = p.id
      and pr.active
      and (pr.starts_on is null or pr.starts_on <= current_date)
      and (pr.ends_on is null or pr.ends_on >= current_date)
    order by 1, pr.created_at
    limit 1
  ) best on best.price < p.price
  where p.id = target_product_id;
$$;

-- ---------- For visitors ----------

-- The shop's page: its details and what it sells online, or null when the store is off.
create or replace function public.get_storefront(target_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  settings public.online_store_settings%rowtype;
  shop_settings public.store_settings%rowtype;
begin
  select * into settings from public.online_store_settings where slug = lower(trim(target_slug)) and enabled;
  if not found then
    return null;
  end if;
  select * into shop_settings from public.store_settings where store_id = settings.store_id;

  return jsonb_build_object(
    'name', coalesce(nullif(settings.display_name, ''), (select name from public.stores where id = settings.store_id)),
    'tagline', settings.tagline,
    'whatsapp', settings.whatsapp,
    'pickup', settings.pickup,
    'delivery', settings.delivery,
    'instructions', settings.instructions,
    'tax_pct', coalesce(shop_settings.tax_pct, 0),
    'rounding_step', coalesce(shop_settings.rounding_step, 0),
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'category', c.name,
        'description', p.online_description,
        'price', p.price,
        'unit_price', op.unit_price,
        'promo_name', op.promo_name,
        -- Up to 20, enough to show "only 3 left" without showing the whole stock.
        'available', least(greatest(public.main_stock(p.store_id, p.id), 0), 20)
      ) order by c.name nulls last, p.name)
      from public.products p
      left join public.categories c on c.id = p.category_id
      cross join lateral public.online_price(p.id) op
      where p.store_id = settings.store_id and p.active and p.sell_online
    ), '[]'::jsonb)
  );
end;
$$;

-- Places an order. Prices and stock are checked here, never taken from the visitor's browser.
-- Stock is not held back: the shop sees the order and accepts it. Returns the order number.
create or replace function public.place_online_order(
  target_slug text,
  target_order_id uuid,
  target_name text,
  target_phone text,
  target_fulfilment text,
  target_address text,
  target_note text,
  target_items jsonb
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.online_store_settings%rowtype;
  existing text;
  phone text;
  item jsonb;
  product public.products%rowtype;
  qty integer;
  line_price numeric;
  line_promo text;
  items_sum numeric := 0;
  next_number integer;
  ref text;
begin
  -- Locked, so two orders at once cannot get the same number.
  select * into settings from public.online_store_settings where slug = lower(trim(target_slug)) and enabled for update;
  if not found then
    raise exception 'This shop is not taking online orders';
  end if;

  -- Sent twice (the visitor pressed again, or a retry): the first one stands.
  select number into existing from public.online_orders where id = target_order_id and store_id = settings.store_id;
  if existing is not null then
    return existing;
  end if;

  if length(trim(coalesce(target_name, ''))) not between 1 and 100 then
    raise exception 'Enter your name';
  end if;
  phone := public.normalize_phone(target_phone);
  if length(phone) not between 9 and 15 then
    raise exception 'Enter a WhatsApp number the shop can reach you on';
  end if;
  if target_fulfilment not in ('pickup', 'delivery') then
    raise exception 'Choose pickup or delivery';
  end if;
  if target_fulfilment = 'pickup' and not settings.pickup then
    raise exception 'This shop does not offer pickup';
  end if;
  if target_fulfilment = 'delivery' and not settings.delivery then
    raise exception 'This shop does not deliver';
  end if;
  if target_fulfilment = 'delivery' and length(trim(coalesce(target_address, ''))) < 5 then
    raise exception 'Enter the delivery address';
  end if;
  if length(coalesce(target_address, '')) > 500 or length(coalesce(target_note, '')) > 500 then
    raise exception 'The address and the note can be at most 500 characters';
  end if;
  if jsonb_typeof(target_items) is distinct from 'array' or jsonb_array_length(target_items) = 0 then
    raise exception 'Your basket is empty';
  end if;
  if jsonb_array_length(target_items) > 30 then
    raise exception 'An order can have at most 30 different products';
  end if;
  -- A simple guard against someone filling the shop's list with orders.
  if (select count(*) from public.online_orders where store_id = settings.store_id and customer_phone = phone and status = 'new') >= 5 then
    raise exception 'You already have 5 orders waiting. Please wait for the shop to reply';
  end if;

  select coalesce(max(nullif(regexp_replace(number, '\D', '', 'g'), '')::integer), 0) + 1
  into next_number
  from public.online_orders
  where store_id = settings.store_id;
  ref := 'WEB-' || lpad(next_number::text, 4, '0');

  insert into public.online_orders (id, store_id, number, customer_name, customer_phone, fulfilment, address, note)
  values (target_order_id, settings.store_id, ref, trim(target_name), phone, target_fulfilment,
    case when target_fulfilment = 'delivery' then trim(coalesce(target_address, '')) else '' end, trim(coalesce(target_note, '')));

  for item in select * from jsonb_array_elements(target_items)
  loop
    qty := (item->>'quantity')::integer;
    if qty is null or qty < 1 or qty > 99 then
      raise exception 'Each quantity must be 1 to 99';
    end if;
    select * into product from public.products
    where id = (item->>'product_id')::uuid and store_id = settings.store_id and active and sell_online;
    if not found then
      raise exception 'A product in your basket is no longer sold online';
    end if;
    if exists (select 1 from public.online_order_items where order_id = target_order_id and product_id = product.id) then
      raise exception '% is in the basket twice', product.name;
    end if;
    if public.main_stock(settings.store_id, product.id) < qty then
      raise exception 'Only % of % left', greatest(public.main_stock(settings.store_id, product.id), 0), product.name;
    end if;
    select op.unit_price, op.promo_name into line_price, line_promo from public.online_price(product.id) op;
    insert into public.online_order_items (store_id, order_id, product_id, product_name, quantity, unit_price, promo_name)
    values (settings.store_id, target_order_id, product.id, product.name, qty, line_price, line_promo);
    items_sum := items_sum + qty * line_price;
  end loop;

  update public.online_orders set items_total = items_sum where id = target_order_id;
  return ref;
end;
$$;

-- What a visitor sees about their order. The order id is a random uuid only they were given;
-- their phone and address are not sent back.
create or replace function public.get_online_order(target_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'number', o.number,
    'status', o.status,
    'customer_name', o.customer_name,
    'fulfilment', o.fulfilment,
    'items_total', o.items_total,
    'cancel_reason', o.cancel_reason,
    'created_at', o.created_at,
    'shop_name', coalesce(nullif(s.display_name, ''), st.name),
    'slug', s.slug,
    'whatsapp', s.whatsapp,
    'instructions', s.instructions,
    'tax_pct', coalesce(ss.tax_pct, 0),
    'rounding_step', coalesce(ss.rounding_step, 0),
    'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'unit_price', i.unit_price, 'promo_name', i.promo_name) order by i.product_name) from public.online_order_items i where i.order_id = o.id), '[]'::jsonb)
  )
  from public.online_orders o
  join public.stores st on st.id = o.store_id
  left join public.online_store_settings s on s.store_id = o.store_id
  left join public.store_settings ss on ss.store_id = o.store_id
  where o.id = target_order_id;
$$;

-- ---------- For the shop ----------

-- Accepts an order: finds the customer by WhatsApp number (or adds them) and records the sale
-- at the prices the customer saw, with today's tax and rounding. Paid now, or owed (pay later).
create or replace function public.accept_online_order(
  target_store_id uuid,
  target_order_id uuid,
  target_paid boolean,
  target_payment_method text default 'transfer'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  online_order public.online_orders%rowtype;
  shop_settings public.store_settings%rowtype;
  buyer uuid;
  lines numeric;
  tax numeric;
  before_rounding numeric;
  step integer;
  rounding numeric := 0;
  new_sale uuid := gen_random_uuid();
begin
  if not public.store_belongs_to_member(target_store_id) then
    raise exception 'You are not a member of this store';
  end if;
  select * into online_order from public.online_orders where id = target_order_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Order not found';
  end if;
  if online_order.status <> 'new' then
    raise exception 'Order % has already been %', online_order.number, online_order.status;
  end if;
  if exists (select 1 from public.online_order_items where order_id = online_order.id and product_id is null) then
    raise exception 'A product on order % was deleted. Cancel the order and ask the customer to order again', online_order.number;
  end if;

  select id into buyer from public.customers
  where store_id = target_store_id and public.normalize_phone(phone) = online_order.customer_phone
  order by created_at
  limit 1;
  if buyer is null then
    insert into public.customers (store_id, name, phone, notes)
    values (target_store_id, online_order.customer_name, online_order.customer_phone, 'Added from online order ' || online_order.number)
    returning id into buyer;
  end if;

  select coalesce(sum(quantity * unit_price), 0) into lines from public.online_order_items where order_id = online_order.id;
  select * into shop_settings from public.store_settings where store_id = target_store_id;
  tax := round(lines * coalesce(shop_settings.tax_pct, 0) / 100);
  before_rounding := lines + tax;
  step := coalesce(shop_settings.rounding_step, 0);
  if step > 0 then
    rounding := round(before_rounding / step) * step - before_rounding;
  end if;

  perform public.record_sale(
    target_sale_id => new_sale,
    target_store_id => target_store_id,
    target_total => before_rounding + rounding,
    target_payment_method => coalesce(nullif(target_payment_method, ''), 'transfer'),
    target_items => (select jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity, 'unit_price', unit_price)) from public.online_order_items where order_id = online_order.id),
    target_customer_id => buyer,
    target_discount => 0,
    target_note => 'Online order ' || online_order.number,
    target_tax => tax,
    target_rounding => rounding,
    target_paid => coalesce(target_paid, true)
  );

  update public.online_orders
  set status = 'accepted', sale_id = new_sale, customer_id = buyer, accepted_at = now()
  where id = online_order.id;
  return new_sale;
end;
$$;

-- An accepted order handed over (completed), or a new one turned down (cancelled, with a reason).
create or replace function public.set_online_order_status(target_store_id uuid, target_order_id uuid, target_status text, target_reason text default '')
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  online_order public.online_orders%rowtype;
begin
  if not public.store_belongs_to_member(target_store_id) then
    raise exception 'You are not a member of this store';
  end if;
  select * into online_order from public.online_orders where id = target_order_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Order not found';
  end if;
  if target_status = 'completed' and online_order.status = 'accepted' then
    update public.online_orders set status = 'completed', completed_at = now() where id = online_order.id;
  elsif target_status = 'cancelled' and online_order.status = 'new' then
    update public.online_orders set status = 'cancelled', cancelled_at = now(), cancel_reason = left(trim(coalesce(target_reason, '')), 300) where id = online_order.id;
  else
    raise exception 'Order % is %: it cannot become %', online_order.number, online_order.status, target_status;
  end if;
end;
$$;

grant execute on function public.get_storefront(text) to anon, authenticated;
grant execute on function public.place_online_order(text, uuid, text, text, text, text, text, jsonb) to anon, authenticated;
grant execute on function public.get_online_order(uuid) to anon, authenticated;
