-- Delivery fee for online orders: a flat fee the shop sets, and optionally free delivery once the
-- items reach an amount. The fee is charged on top of the goods: tax and rounding are worked out
-- on the goods only, and the fee is kept apart on the sale (sales.delivery_fee) so the books show
-- it as income of its own rather than as goods sold or rounding.

alter table public.online_store_settings
  add column delivery_fee numeric(12, 2) not null default 0 check (delivery_fee >= 0),
  -- 0 means delivery is never free.
  add column free_delivery_from numeric(12, 2) not null default 0 check (free_delivery_from >= 0);

alter table public.online_orders
  add column delivery_fee numeric(12, 2) not null default 0 check (delivery_fee >= 0);

alter table public.sales
  add column delivery_fee numeric(12, 2) not null default 0 check (delivery_fee >= 0);

-- The shop's page, now with the delivery fee and when delivery is free.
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
        and pr.active
        and (pr.starts_on is null or pr.starts_on <= current_date)
        and (pr.ends_on is null or pr.ends_on >= current_date)
    ), '[]'::jsonb)
  );
end;
$$;

-- Places an order. Prices and stock are checked here, never taken from the visitor's browser.
-- Stock is not held back: the shop sees the order and accepts it. Returns the order number.
-- New here: a delivery order carries the shop's delivery fee, unless the items reach free delivery.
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
      and pr.active
      and (pr.starts_on is null or pr.starts_on <= current_date)
      and (pr.ends_on is null or pr.ends_on >= current_date)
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

-- What a visitor sees about their order, now with its delivery fee. Their phone and address are
-- not sent back.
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
    'delivery_fee', o.delivery_fee,
    'cancel_reason', o.cancel_reason,
    'created_at', o.created_at,
    'shop_name', coalesce(nullif(s.display_name, ''), st.name),
    'slug', s.slug,
    'whatsapp', s.whatsapp,
    'instructions', s.instructions,
    'tax_pct', coalesce(ss.tax_pct, 0),
    'rounding_step', coalesce(ss.rounding_step, 0),
    'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'unit_price', i.unit_price, 'promo_name', i.promo_name) order by i.product_name, i.unit_price desc) from public.online_order_items i where i.order_id = o.id), '[]'::jsonb)
  )
  from public.online_orders o
  join public.stores st on st.id = o.store_id
  left join public.online_store_settings s on s.store_id = o.store_id
  left join public.store_settings ss on ss.store_id = o.store_id
  where o.id = target_order_id;
$$;

-- Accepts an order: finds the customer by WhatsApp number (or adds them) and records the sale
-- at the prices the customer saw, with today's tax and rounding. Paid now, or owed (pay later).
-- New here: the order's delivery fee is added to the sale on top of the goods, and to its payment.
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
  paid boolean := coalesce(target_paid, true);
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
    target_paid => paid
  );

  -- The delivery fee goes on top of the goods. Points and stamps were earned on the goods only.
  if online_order.delivery_fee > 0 then
    update public.sales
    set total = total + online_order.delivery_fee,
        delivery_fee = online_order.delivery_fee,
        paid_amount = case when paid then paid_amount + online_order.delivery_fee else paid_amount end
    where id = new_sale;
    if paid then
      update public.sale_payments set amount = amount + online_order.delivery_fee where sale_id = new_sale;
      if not found then
        -- Goods that came to nothing (all free or 100% off) make no payment of their own.
        insert into public.sale_payments (store_id, sale_id, amount, payment_method, shift_id, created_by)
        select store_id, id, online_order.delivery_fee, payment_method, shift_id, auth.uid() from public.sales where id = new_sale;
      end if;
    end if;
  end if;

  update public.online_orders
  set status = 'accepted', sale_id = new_sale, customer_id = buyer, accepted_at = now()
  where id = online_order.id;
  return new_sale;
end;
$$;
