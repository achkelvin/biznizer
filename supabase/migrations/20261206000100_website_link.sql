-- Linking a website to the shop. The Vinoux store (its own site, with Midtrans for payments) sells
-- online; Biznizer keeps the stock, the customers, the sales and the books. They meet here.
--
-- The owner makes a website key on the Website page (/website). Like a connection key
-- (20261205000500_mcp_access.sql) it is made in the browser and only its SHA-256 hash is kept.
-- The website's server sends it with every call to website_call(), the one entry point:
--
--   whoami        the shop's name, to check the key while setting the website up;
--   stock         how many of each product (by SKU) the main shop has, so the website never takes
--                 money for a bottle that is not on the shelf;
--   place_order   hands over an order the website has already been paid for. It lands on the
--                 Orders page (WEB-0001 ...) and is recorded as a sale at once, at the prices and
--                 discount the customer paid (website prices include any PPN), to the customer
--                 found or added by phone. When it cannot be recorded (not enough stock, or a SKU
--                 the catalog does not have) it waits there with the reason, and Confirm records
--                 it once that is fixed;
--   order_status  how an order it handed over is going: recorded, delivered or turned down.
--
-- A connection key can only read; a website key records sales, so it is a different kind of key.
-- Website orders are always paid and always delivered (the website takes the address).

-- ---------- Website keys ----------

create table public.website_keys (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  -- The owner who made it. Sales the website records are recorded as theirs.
  user_id uuid not null references auth.users(id) on delete cascade,
  -- What it is for, e.g. "vinoux.com".
  name text not null check (char_length(btrim(name)) between 1 and 60),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  -- The last few characters of the key, to tell keys apart. Not enough to use it.
  key_hint text not null default '' check (char_length(key_hint) <= 16),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index website_keys_store_idx on public.website_keys(store_id, created_at desc);

alter table public.website_keys enable row level security;

create policy "Owners can view website keys"
  on public.website_keys for select
  using (public.store_member_role(store_id) = 'owner');

-- Made and revoked only through the functions below, and the hash is never read back.
revoke all on public.website_keys from anon, authenticated;
grant select (id, store_id, user_id, name, key_hint, created_at, last_used_at, revoked_at) on public.website_keys to authenticated;

-- ---------- Website orders ----------

alter table public.online_orders
  add column if not exists source text not null default 'shop' check (source in ('shop', 'website')),
  -- The website's own order number (Vinoux: VNX-XXXX-XXXX-XXXX-XXXX). A retried hand-over finds the same order.
  add column if not exists external_ref text check (external_ref is null or external_ref ~ '^[A-Za-z0-9._~-]{4,50}$'),
  -- How the customer paid on the website.
  add column if not exists payment_method text check (payment_method is null or payment_method in ('cash', 'card', 'qris', 'transfer', 'other')),
  -- A discount the website gave (a voucher of its own), off the goods.
  add column if not exists discount numeric(12, 2) not null default 0 check (discount >= 0),
  -- Why a website order is waiting instead of recorded. Empty once it is recorded.
  add column if not exists hold_reason text not null default '' check (length(hold_reason) <= 300);

alter table public.online_orders
  add constraint online_orders_website_check check (source = 'shop' or (external_ref is not null and payment_method is not null)),
  add constraint online_orders_discount_within_items check (discount <= items_total);

create unique index online_orders_external_ref_idx on public.online_orders(store_id, external_ref) where external_ref is not null;

-- The SKU a website line came with, so a product added to the catalog later can still be matched.
alter table public.online_order_items
  add column if not exists sku text not null default '' check (length(sku) <= 64);

-- ---------- Making and revoking keys (owner only) ----------

create or replace function public.create_website_key(target_store_id uuid, target_name text, target_key_hash text, target_key_hint text default '')
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
begin
  if coalesce(public.store_member_role(target_store_id), '') <> 'owner' then
    raise exception 'Only the owner can link a website';
  end if;

  -- One at a time per shop, so two tabs cannot both slip past the limit.
  perform 1 from public.stores where id = target_store_id for update;
  if (select count(*) from public.website_keys where store_id = target_store_id and revoked_at is null) >= 3 then
    raise exception 'A shop can have 3 website keys at most. Revoke one you no longer use first';
  end if;

  insert into public.website_keys (store_id, user_id, name, key_hash, key_hint)
  values (target_store_id, auth.uid(), btrim(coalesce(target_name, '')), target_key_hash, coalesce(target_key_hint, ''))
  returning id into new_id;
  return new_id;
end;
$$;

create or replace function public.revoke_website_key(target_store_id uuid, target_key_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.store_member_role(target_store_id), '') <> 'owner' then
    raise exception 'Only the owner can revoke a website key';
  end if;

  update public.website_keys set revoked_at = coalesce(revoked_at, now())
  where id = target_key_id and store_id = target_store_id;
  if not found then
    raise exception 'Website key not found';
  end if;
end;
$$;

-- ---------- Helpers (not callable from the app) ----------

-- The key's row, or null when the key is unknown, revoked, or its maker is no longer the owner.
create or replace function public.website_key_lookup(target_key text)
returns public.website_keys
language plpgsql
security definer
set search_path = public
as $$
declare
  match public.website_keys%rowtype;
begin
  if target_key is null or target_key !~ '^bzw_[A-Za-z0-9_-]{20,100}$' then
    return null;
  end if;

  select * into match from public.website_keys
  where key_hash = encode(sha256(convert_to(target_key, 'UTF8')), 'hex') and revoked_at is null;
  if not found then
    return null;
  end if;

  if not exists (
    select 1 from public.organization_members om
    join public.stores s on s.organization_id = om.organization_id
    where s.id = match.store_id and om.user_id = match.user_id and om.role = 'owner'
  ) then
    return null;
  end if;

  -- At most one write a minute per key.
  update public.website_keys set last_used_at = now()
  where id = match.id and (last_used_at is null or last_used_at < now() - interval '1 minute');
  return match;
end;
$$;

-- An amount of whole rupiah from the arguments: 0 when it is left out.
create or replace function public.website_amount(args jsonb, arg_name text)
returns numeric
language plpgsql
immutable
set search_path = public
as $$
declare
  raw jsonb := args -> arg_name;
  amount numeric;
begin
  if raw is null or raw = 'null'::jsonb then
    return 0;
  end if;
  if jsonb_typeof(raw) <> 'number' then
    raise exception '% must be a number of rupiah', arg_name using errcode = '22023';
  end if;
  amount := (raw #>> '{}')::numeric;
  if amount < 0 or amount <> trunc(amount) or amount > 1000000000 then
    raise exception '% must be whole rupiah, 0 or more', arg_name using errcode = '22023';
  end if;
  return amount;
end;
$$;

-- Rp 39.000, for the order's note.
create or replace function public.website_rupiah(amount numeric)
returns text
language sql
immutable
set search_path = public
as $$
  select 'Rp ' || replace(to_char(round(amount), 'FM999,999,999,990'), ',', '.');
$$;

-- Records a waiting website order as a sale: at the prices and discount the website charged, paid
-- the way the customer paid, to the customer found or added by phone, from the main shop's stock.
-- Website prices include PPN: when the shop charges tax, it is worked out of the prices, so the
-- sale still comes to what was paid. The delivery fee goes on top, as for the shop's own orders.
-- Called by website_call() (as the key's owner) and by accept_online_order() (Confirm on the
-- Orders page), so whoever runs it may record sales in the shop.
create or replace function public.website_record_sale(target_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  online_order public.online_orders%rowtype;
  shop_settings public.store_settings%rowtype;
  missing text;
  short record;
  buyer uuid;
  rate numeric;
  goods numeric;
  lines numeric;
  off numeric;
  tax numeric := 0;
  rounding numeric := 0;
  items jsonb;
  new_sale uuid := gen_random_uuid();
begin
  select * into online_order from public.online_orders where id = target_order_id for update;
  if not found or online_order.source <> 'website' then
    raise exception 'Website order not found';
  end if;
  if not public.store_belongs_to_member(online_order.store_id) then
    raise exception 'You are not a member of this store';
  end if;
  if online_order.status <> 'new' then
    raise exception 'Order % has already been %', online_order.number, online_order.status;
  end if;

  -- A SKU the catalog did not have when the order came in may have been added since.
  update public.online_order_items i
  set product_id = p.id
  from public.products p
  where i.order_id = online_order.id and i.product_id is null and i.sku <> ''
    and p.store_id = online_order.store_id and p.sku = i.sku;

  select string_agg(coalesce(nullif(sku, ''), product_name), ', ' order by product_name) into missing
  from public.online_order_items where order_id = online_order.id and product_id is null;
  if missing is not null then
    raise exception 'No product in the catalog has the SKU %. Give the product that SKU, then confirm the order', missing;
  end if;

  -- Website orders are filled from the main shop. Said plainly here, before record_sale() would.
  select p.name, sum(i.quantity) as wanted, public.main_stock(online_order.store_id, i.product_id) as on_shelf into short
  from public.online_order_items i
  join public.products p on p.id = i.product_id
  where i.order_id = online_order.id
  group by p.name, i.product_id
  having sum(i.quantity) > public.main_stock(online_order.store_id, i.product_id)
  order by p.name
  limit 1;
  if found then
    raise exception 'Not enough % at the main shop: % left, the order needs %. Add the stock, then confirm the order', short.name, greatest(short.on_shelf, 0), short.wanted;
  end if;

  select * into shop_settings from public.store_settings where store_id = online_order.store_id;
  rate := coalesce(shop_settings.tax_pct, 0) / 100;
  goods := online_order.items_total - online_order.discount;

  if rate = 0 then
    select jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity, 'unit_price', unit_price)) into items
    from public.online_order_items where order_id = online_order.id;
    lines := online_order.items_total;
    off := online_order.discount;
  else
    -- Each price without its PPN, and the discount that brings the goods to what was paid before
    -- tax. record_sale() then adds the tax back on top. If rounding each price to the rupiah
    -- leaves the lines short of that, the prices are rounded up instead, and the discount takes
    -- the few rupiah over.
    select jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity, 'unit_price', round(unit_price / (1 + rate)))),
           coalesce(sum(quantity * round(unit_price / (1 + rate))), 0)
    into items, lines
    from public.online_order_items where order_id = online_order.id;
    if lines < round(goods / (1 + rate)) then
      select jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity, 'unit_price', ceil(unit_price / (1 + rate)))),
             coalesce(sum(quantity * ceil(unit_price / (1 + rate))), 0)
      into items, lines
      from public.online_order_items where order_id = online_order.id;
    end if;
    off := greatest(lines - round(goods / (1 + rate)), 0);
    tax := round((lines - off) * rate);
  end if;

  -- What is left from working in whole rupiah. record_sale() allows 1 either way; more has to
  -- fit within the shop's rounding step.
  rounding := goods - (lines - off + tax);
  if abs(rounding) <= 1 then
    rounding := 0;
  elsif abs(rounding) > coalesce(shop_settings.rounding_step, 0) / 2.0 + 0.5 then
    raise exception 'The website''s prices do not split into a price and % percent PPN (% rupiah apart). Record this sale at the till instead', round(rate * 100, 2), rounding;
  end if;

  select id into buyer from public.customers
  where store_id = online_order.store_id and public.normalize_phone(phone) = online_order.customer_phone
  order by created_at
  limit 1;
  if buyer is null then
    insert into public.customers (store_id, name, phone, notes)
    values (online_order.store_id, online_order.customer_name, online_order.customer_phone, 'Added from website order ' || online_order.number)
    returning id into buyer;
  end if;

  perform public.record_sale(
    target_sale_id => new_sale,
    target_store_id => online_order.store_id,
    target_total => goods,
    target_payment_method => online_order.payment_method,
    target_items => items,
    target_customer_id => buyer,
    target_discount => off,
    target_note => 'Website order ' || online_order.number || ' (' || online_order.external_ref || ')',
    target_tax => tax,
    target_rounding => rounding,
    target_paid => true
  );

  -- The delivery fee goes on top of the goods, and into the payment.
  if online_order.delivery_fee > 0 then
    update public.sales
    set total = total + online_order.delivery_fee,
        delivery_fee = online_order.delivery_fee,
        paid_amount = paid_amount + online_order.delivery_fee
    where id = new_sale;
    update public.sale_payments set amount = amount + online_order.delivery_fee where sale_id = new_sale;
    if not found then
      insert into public.sale_payments (store_id, sale_id, amount, payment_method, shift_id, created_by)
      select store_id, id, online_order.delivery_fee, payment_method, shift_id, auth.uid() from public.sales where id = new_sale;
    end if;
  end if;

  update public.online_orders
  set status = 'accepted', sale_id = new_sale, customer_id = buyer, accepted_at = now(), hold_reason = ''
  where id = online_order.id;
  return new_sale;
end;
$$;

-- Records a waiting website order if it can be. If not, it keeps waiting, with the reason.
create or replace function public.website_try_record(target_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    perform public.website_record_sale(target_order_id);
    -- The main shop's stock is otherwise checked when the transaction ends, too late to catch.
    set constraints all immediate;
  exception when others then
    update public.online_orders set hold_reason = left(sqlerrm, 300) where id = target_order_id;
  end;
end;
$$;

create or replace function public.website_order_status(shop uuid, args jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  reference text := args ->> 'reference';
  found_order public.online_orders%rowtype;
begin
  if reference is null or reference !~ '^[A-Za-z0-9._~-]{4,50}$' then
    raise exception 'reference must be the website''s order number' using errcode = '22023';
  end if;
  select * into found_order from public.online_orders where store_id = shop and external_ref = reference;
  if not found then
    return jsonb_build_object('found', false);
  end if;
  return jsonb_build_object(
    'found', true,
    'number', found_order.number,
    'status', found_order.status,
    'hold_reason', found_order.hold_reason,
    'accepted_at', found_order.accepted_at,
    'completed_at', found_order.completed_at,
    'cancelled_at', found_order.cancelled_at,
    'cancel_reason', found_order.cancel_reason
  );
end;
$$;

-- What the main shop has of each SKU asked about (1 to 50 at a time). A product taken off the
-- catalog counts as none. SKUs no product has come back under "missing".
create or replace function public.website_stock(shop uuid, args jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  skus text[];
begin
  if coalesce(jsonb_typeof(args -> 'skus'), '') <> 'array' then
    raise exception 'skus must be a list of SKUs' using errcode = '22023';
  end if;
  if jsonb_array_length(args -> 'skus') not between 1 and 50 then
    raise exception 'Ask about 1 to 50 SKUs at a time' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(args -> 'skus') s where jsonb_typeof(s) <> 'string' or length(s #>> '{}') not between 1 and 64) then
    raise exception 'Each SKU must be text of 1 to 64 characters' using errcode = '22023';
  end if;
  select array_agg(distinct s) into skus from jsonb_array_elements_text(args -> 'skus') s;

  return jsonb_build_object(
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
        'sku', p.sku,
        'name', p.name,
        'price', p.price,
        'available', case when p.active then greatest(public.main_stock(shop, p.id), 0) else 0 end
      ) order by p.sku)
      from public.products p
      where p.store_id = shop and p.sku = any(skus)
    ), '[]'::jsonb),
    'missing', coalesce((
      select jsonb_agg(s order by s)
      from unnest(skus) s
      where not exists (select 1 from public.products p where p.store_id = shop and p.sku = s)
    ), '[]'::jsonb)
  );
end;
$$;

-- Hands over a paid order. Safe to send again: the website's order number finds the same order.
create or replace function public.website_place_order(shop uuid, args jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  reference text := args ->> 'reference';
  customer jsonb := args -> 'customer';
  buyer_name text;
  phone text;
  address text := btrim(coalesce(args ->> 'address', ''));
  gift text := btrim(coalesce(args ->> 'gift_note', ''));
  method text := coalesce(args ->> 'payment_method', '');
  method_label text := btrim(coalesce(args ->> 'payment_label', ''));
  discount_note text := btrim(coalesce(args ->> 'discount_note', ''));
  discount numeric;
  fee numeric;
  total numeric;
  items_total numeric := 0;
  line jsonb;
  existing public.online_orders%rowtype;
  new_order uuid := gen_random_uuid();
  next_number integer;
  order_number text;
  note text;
begin
  if reference is null or reference !~ '^[A-Za-z0-9._~-]{4,50}$' then
    raise exception 'reference must be the website''s order number: 4 to 50 letters, digits, dots, dashes, tildes or underscores' using errcode = '22023';
  end if;

  -- One hand-over at a time per shop: a retry waits for the first, then finds its order. The
  -- online store's lock too, so a website order and a shop order never get the same number.
  perform 1 from public.stores where id = shop for update;
  perform 1 from public.online_store_settings where store_id = shop for update;

  select * into existing from public.online_orders where store_id = shop and external_ref = reference;
  if found then
    if existing.status = 'new' then
      perform public.website_try_record(existing.id);
    end if;
    return public.website_order_status(shop, jsonb_build_object('reference', reference));
  end if;

  if coalesce(jsonb_typeof(customer), '') <> 'object' then
    raise exception 'customer must have a name and a phone' using errcode = '22023';
  end if;
  buyer_name := btrim(coalesce(customer ->> 'name', ''));
  if char_length(buyer_name) not between 1 and 100 then
    raise exception 'customer.name must be 1 to 100 characters' using errcode = '22023';
  end if;
  phone := public.normalize_phone(customer ->> 'phone');
  if phone !~ '^62[0-9]{7,13}$' then
    raise exception 'customer.phone must be an Indonesian phone number' using errcode = '22023';
  end if;
  if char_length(address) not between 1 and 500 then
    raise exception 'address must be 1 to 500 characters' using errcode = '22023';
  end if;
  if char_length(gift) > 300 or char_length(method_label) > 40 or char_length(discount_note) > 80 then
    raise exception 'gift_note, payment_label or discount_note is too long' using errcode = '22023';
  end if;
  if method not in ('card', 'qris', 'transfer', 'other') then
    raise exception 'payment_method must be card, qris, transfer or other' using errcode = '22023';
  end if;

  discount := public.website_amount(args, 'discount');
  fee := public.website_amount(args, 'delivery_fee');
  total := public.website_amount(args, 'total');

  if coalesce(jsonb_typeof(args -> 'items'), '') <> 'array' or jsonb_array_length(args -> 'items') not between 1 and 20 then
    raise exception 'items must be a list of 1 to 20 lines' using errcode = '22023';
  end if;
  for line in select value from jsonb_array_elements(args -> 'items')
  loop
    if jsonb_typeof(line) <> 'object'
      or coalesce(jsonb_typeof(line -> 'sku'), '') <> 'string' or char_length(btrim(line ->> 'sku')) not between 1 and 64
      or coalesce(jsonb_typeof(line -> 'name'), '') <> 'string' or char_length(btrim(line ->> 'name')) not between 1 and 100
      or coalesce(jsonb_typeof(line -> 'quantity'), '') <> 'number' or (line ->> 'quantity')::numeric not in (select generate_series(1, 99))
      or coalesce(jsonb_typeof(line -> 'unit_price'), '') <> 'number'
    then
      raise exception 'Each item needs a sku, a name, a quantity of 1 to 99 and a unit_price' using errcode = '22023';
    end if;
    items_total := items_total + (line ->> 'quantity')::integer * public.website_amount(line, 'unit_price');
  end loop;

  if discount > items_total then
    raise exception 'The discount cannot be more than the items' using errcode = '22023';
  end if;
  if total <> items_total - discount + fee then
    raise exception 'total must be the items, less the discount, plus the delivery fee: %', items_total - discount + fee using errcode = '22023';
  end if;

  -- Numbered with the shop's own online orders.
  select coalesce(max(nullif(regexp_replace(number, '\D', '', 'g'), '')::integer), 0) + 1
  into next_number
  from public.online_orders where store_id = shop;
  order_number := 'WEB-' || lpad(next_number::text, 4, '0');

  -- What the team needs while packing, on the Orders page.
  note := left(concat_ws(' ',
    'Paid on the website' || coalesce(' (' || nullif(method_label, '') || ')', '') || ', order ' || reference || '.',
    case when discount > 0 then coalesce(nullif(discount_note, ''), 'Discount') || ': ' || public.website_rupiah(discount) || ' off.' end,
    case when gift <> '' then 'Gift card: "' || regexp_replace(gift, '\s+', ' ', 'g') || '"' end
  ), 500);

  insert into public.online_orders (
    id, store_id, number, status, customer_name, customer_phone, fulfilment, address, note, items_total, delivery_fee,
    source, external_ref, payment_method, discount
  )
  values (
    new_order, shop, order_number, 'new', buyer_name, phone, 'delivery', address, note, items_total, fee,
    'website', reference, method, discount
  );

  insert into public.online_order_items (store_id, order_id, product_id, product_name, quantity, unit_price, sku)
  select shop, new_order, p.id, btrim(item.value ->> 'name'), (item.value ->> 'quantity')::integer, (item.value ->> 'unit_price')::numeric, btrim(item.value ->> 'sku')
  from jsonb_array_elements(args -> 'items') item
  left join public.products p on p.store_id = shop and p.sku = btrim(item.value ->> 'sku');

  perform public.website_try_record(new_order);
  return public.website_order_status(shop, jsonb_build_object('reference', reference));
end;
$$;

-- ---------- The one entry point ----------

-- Called by the website's server with its key. Callable without signing in (the key is the
-- sign-in). Orders are recorded as the owner who made the key, because record_sale() and the
-- functions around it check who is asking.
create or replace function public.website_call(target_key text, target_action text, target_args jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  link public.website_keys%rowtype;
  args jsonb := coalesce(target_args, '{}'::jsonb);
  caller text := current_setting('request.jwt.claim.sub', true);
  result jsonb;
begin
  link := public.website_key_lookup(target_key);
  if link.id is null then
    raise exception 'This website key is not valid, or it was revoked' using errcode = '28000';
  end if;
  if jsonb_typeof(args) <> 'object' then
    raise exception 'The arguments must be a JSON object' using errcode = '22023';
  end if;

  if target_action = 'whoami' then
    return jsonb_build_object('shop', (select name from public.stores where id = link.store_id));
  elsif target_action = 'stock' then
    return public.website_stock(link.store_id, args);
  elsif target_action = 'order_status' then
    return public.website_order_status(link.store_id, args);
  elsif target_action = 'place_order' then
    perform set_config('request.jwt.claim.sub', link.user_id::text, true);
    result := public.website_place_order(link.store_id, args);
    perform set_config('request.jwt.claim.sub', coalesce(caller, ''), true);
    return result;
  end if;
  raise exception 'Unknown action: %', coalesce(target_action, '(none)') using errcode = '22023';
end;
$$;

-- ---------- Confirm on the Orders page ----------

-- As in 20261205000200_delivery_fee.sql, plus: a website order is recorded the website's way
-- (its prices, discount and payment), whatever the paid and payment choices say.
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
  if online_order.source = 'website' then
    return public.website_record_sale(online_order.id);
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

-- The helpers take a shop or an order instead of a key, so only website_call() and
-- accept_online_order() may use them.
revoke execute on function public.website_key_lookup(text) from public, anon, authenticated;
revoke execute on function public.website_amount(jsonb, text) from public, anon, authenticated;
revoke execute on function public.website_rupiah(numeric) from public, anon, authenticated;
revoke execute on function public.website_record_sale(uuid) from public, anon, authenticated;
revoke execute on function public.website_try_record(uuid) from public, anon, authenticated;
revoke execute on function public.website_order_status(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.website_stock(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.website_place_order(uuid, jsonb) from public, anon, authenticated;

grant execute on function public.website_call(text, text, jsonb) to anon, authenticated;
