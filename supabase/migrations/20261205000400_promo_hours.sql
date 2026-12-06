-- Happy hours: a promo (or a "buy X get Y" offer) can run only between two times of day and
-- on chosen days of the week, for example 15:00 to 17:00 on weekdays.
--
-- Days and hours are read by the shop's own clock, store_settings.time_zone (Jakarta unless
-- changed; the three Indonesian zones are allowed). Before this the online store compared
-- promo days with the database's date, which is UTC, so a promo started and ended at 07:00 in
-- Jakarta instead of at midnight. The POS reads the same setting (shopClock in the app).

alter table public.store_settings
  add column time_zone text not null default 'Asia/Jakarta'
    check (time_zone in ('Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'));

alter table public.product_promos
  -- From and until what time of day it runs; "until" is not included. Both empty: all day.
  add column starts_at time,
  add column ends_at time,
  -- The days of the week it runs, 0 = Sunday to 6 = Saturday. Empty: every day.
  add column weekdays smallint[],
  add constraint product_promos_hours_check check (
    (starts_at is null and ends_at is null)
    or (starts_at is not null and ends_at is not null and starts_at < ends_at)
  ),
  add constraint product_promos_weekdays_check check (
    weekdays is null
    or (cardinality(weekdays) between 1 and 7 and weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[])
  );

-- Now by the shop's clock, as a time without a zone.
create or replace function public.store_local_now(target_store_id uuid)
returns timestamp
language sql
stable
security definer
set search_path = public
as $$
  select now() at time zone coalesce((select time_zone from public.store_settings where store_id = target_store_id), 'Asia/Jakarta');
$$;

-- Whether a promo runs at a moment on the shop's clock: switched on, within its first and last
-- day, on one of its weekdays and within its hours. promoStatus() in the app is the same rule.
create or replace function public.promo_runs_at(promo public.product_promos, local_at timestamp)
returns boolean
language sql
immutable
set search_path = public
as $$
  select promo.active
    and (promo.starts_on is null or promo.starts_on <= local_at::date)
    and (promo.ends_on is null or promo.ends_on >= local_at::date)
    and (promo.weekdays is null or extract(dow from local_at)::smallint = any(promo.weekdays))
    and (promo.starts_at is null or (local_at::time >= promo.starts_at and local_at::time < promo.ends_at));
$$;

-- Whether a promo is running now.
create or replace function public.promo_running(promo public.product_promos)
returns boolean
language sql
stable
set search_path = public
as $$
  select public.promo_runs_at(promo, public.store_local_now(promo.store_id));
$$;

-- A product's price online: the normal price, or the best % or amount promo running now on the
-- product or its category. Offers (buy_get) do not change the price; place_online_order() applies them.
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
    where pr.store_id = p.store_id
      and (pr.product_id = p.id or (pr.product_id is null and pr.category_id = p.category_id))
      and pr.kind in ('percent', 'fixed')
      and public.promo_running(pr)
    order by 1, pr.created_at
    limit 1
  ) best on best.price < p.price
  where p.id = target_product_id;
$$;

-- The shop's page: the offers listed are those running now, by the shop's clock.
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
    'delivery_fee', settings.delivery_fee,
    'free_delivery_from', settings.free_delivery_from,
    'instructions', settings.instructions,
    'tax_pct', coalesce(shop_settings.tax_pct, 0),
    'rounding_step', coalesce(shop_settings.rounding_step, 0),
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'category', c.name,
        'category_id', p.category_id,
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
    ), '[]'::jsonb),
    'offers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pr.id,
        'name', pr.name,
        'product_id', pr.product_id,
        'category_id', pr.category_id,
        'buy_qty', pr.buy_qty,
        'get_qty', pr.get_qty,
        'created_at', pr.created_at
      ) order by pr.created_at desc)
      from public.product_promos pr
      where pr.store_id = settings.store_id
        and pr.kind = 'buy_get'
        and public.promo_running(pr)
    ), '[]'::jsonb)
  );
end;
$$;

-- Places an order, with promos and offers running now by the shop's clock. Otherwise unchanged:
-- prices and stock are checked here, never taken from the visitor's browser.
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
  fee numeric := 0;
  next_number integer;
  ref text;
  offer public.product_promos%rowtype;
  offer_label text;
  order_line public.online_order_items%rowtype;
  claimed uuid[] := '{}';
  pool_products uuid[];
  pool_units integer;
  free_left integer;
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
  end loop;

  -- "Buy X get Y" offers, in the order the POS uses: offers on one product first, then the newest.
  for offer in
    select pr.* from public.product_promos pr
    where pr.store_id = settings.store_id
      and pr.kind = 'buy_get'
      and public.promo_running(pr)
    order by (pr.product_id is null), pr.created_at desc
  loop
    -- The items this offer covers: at their normal price, and not already counted by another offer.
    select coalesce(array_agg(distinct i.product_id), '{}'), coalesce(sum(i.quantity), 0)::integer
    into pool_products, pool_units
    from public.online_order_items i
    join public.products p on p.id = i.product_id
    where i.order_id = target_order_id
      and i.unit_price > 0
      and i.unit_price = p.price
      and (p.id = offer.product_id or (offer.product_id is null and p.category_id = offer.category_id))
      and not (p.id = any(claimed));
    claimed := claimed || pool_products;
    free_left := (pool_units / (offer.buy_qty + offer.get_qty)) * offer.get_qty;
    offer_label := coalesce(nullif(offer.name, ''), 'Buy ' || offer.buy_qty || ' get ' || offer.get_qty);

    -- The cheapest items are the free ones.
    for order_line in
      select * from public.online_order_items
      where order_id = target_order_id and product_id = any(pool_products) and unit_price > 0
      order by unit_price, product_name
    loop
      exit when free_left <= 0;
      if order_line.quantity <= free_left then
        update public.online_order_items set unit_price = 0, promo_name = offer_label where id = order_line.id;
        free_left := free_left - order_line.quantity;
      else
        update public.online_order_items set quantity = quantity - free_left where id = order_line.id;
        insert into public.online_order_items (store_id, order_id, product_id, product_name, quantity, unit_price, promo_name)
        values (settings.store_id, target_order_id, order_line.product_id, order_line.product_name, free_left, 0, offer_label);
        free_left := 0;
      end if;
    end loop;
  end loop;

  select coalesce(sum(quantity * unit_price), 0) into items_sum from public.online_order_items where order_id = target_order_id;
  -- Delivery: the shop's fee, unless the items reach free delivery (when the shop set an amount).
  if target_fulfilment = 'delivery' and not (settings.free_delivery_from > 0 and items_sum >= settings.free_delivery_from) then
    fee := settings.delivery_fee;
  end if;
  update public.online_orders set items_total = items_sum, delivery_fee = fee where id = target_order_id;
  return ref;
end;
$$;
