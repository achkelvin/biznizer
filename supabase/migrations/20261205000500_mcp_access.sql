-- Connections: lets the owner link an AI assistant (Claude or any other MCP client) to the shop
-- through /api/mcp. The assistant can read the shop's figures but cannot change anything.
--
-- The owner makes a key on the Connections page. The browser makes the key and shows it once;
-- the database only ever sees its SHA-256 hash, so a copy of the database holds no working key.
-- A key stops working when it is revoked, or when the person who made it is no longer the owner.
-- Everything the assistant asks goes through mcp_query(), which works out the shop from the key.

create table public.mcp_keys (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  -- The owner who made it.
  user_id uuid not null references auth.users(id) on delete cascade,
  -- What it is for, e.g. "Claude on my laptop".
  name text not null check (char_length(btrim(name)) between 1 and 60),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  -- The last few characters of the key, to tell keys apart. Not enough to use it.
  key_hint text not null default '' check (char_length(key_hint) <= 16),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index mcp_keys_store_idx on public.mcp_keys(store_id, created_at desc);

alter table public.mcp_keys enable row level security;

create policy "Owners can view connection keys"
  on public.mcp_keys for select
  using (public.store_member_role(store_id) = 'owner');

-- Keys are made and revoked only through the functions below, and the hash is never read back.
revoke all on public.mcp_keys from anon, authenticated;
grant select (id, store_id, user_id, name, key_hint, created_at, last_used_at, revoked_at) on public.mcp_keys to authenticated;

-- ---------- Making and revoking keys (owner only) ----------

create or replace function public.create_mcp_key(target_store_id uuid, target_name text, target_key_hash text, target_key_hint text default '')
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_id uuid;
begin
  if coalesce(public.store_member_role(target_store_id), '') <> 'owner' then
    raise exception 'Only the owner can connect an assistant';
  end if;

  -- One at a time per shop, so two tabs cannot both slip past the limit.
  perform 1 from public.stores where id = target_store_id for update;
  if (select count(*) from public.mcp_keys where store_id = target_store_id and revoked_at is null) >= 10 then
    raise exception 'A shop can have 10 connection keys at most. Revoke one you no longer use first';
  end if;

  insert into public.mcp_keys (store_id, user_id, name, key_hash, key_hint)
  values (target_store_id, auth.uid(), btrim(coalesce(target_name, '')), target_key_hash, coalesce(target_key_hint, ''))
  returning id into new_id;
  return new_id;
end;
$$;

create or replace function public.revoke_mcp_key(target_store_id uuid, target_key_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.store_member_role(target_store_id), '') <> 'owner' then
    raise exception 'Only the owner can revoke a connection key';
  end if;

  update public.mcp_keys set revoked_at = coalesce(revoked_at, now())
  where id = target_key_id and store_id = target_store_id;
  if not found then
    raise exception 'Connection key not found';
  end if;
end;
$$;

-- ---------- Helpers (not callable from the app) ----------

-- The shop a key opens, or null when the key is unknown, revoked, or its maker is no longer the owner.
create or replace function public.mcp_key_store(target_key text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  match public.mcp_keys%rowtype;
begin
  if target_key is null or target_key !~ '^bzk_[A-Za-z0-9_-]{20,100}$' then
    return null;
  end if;

  select * into match from public.mcp_keys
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

  -- At most one write a minute per key, so a busy assistant does not keep rewriting the row.
  update public.mcp_keys set last_used_at = now()
  where id = match.id and (last_used_at is null or last_used_at < now() - interval '1 minute');
  return match.store_id;
end;
$$;

create or replace function public.mcp_zone(shop uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select time_zone from public.store_settings where store_id = shop), 'Asia/Jakarta');
$$;

-- A whole number argument, kept between 1 and the most allowed.
create or replace function public.mcp_limit_arg(args jsonb, fallback integer, most integer)
returns integer
language plpgsql
immutable
as $$
begin
  if args -> 'limit' is null or jsonb_typeof(args -> 'limit') = 'null' then
    return fallback;
  end if;
  if jsonb_typeof(args -> 'limit') <> 'number' or (args ->> 'limit')::numeric <> trunc((args ->> 'limit')::numeric) then
    raise exception '"limit" must be a whole number' using errcode = '22023';
  end if;
  return greatest(1, least(most, (args ->> 'limit')::numeric))::integer;
end;
$$;

create or replace function public.mcp_text_arg(args jsonb, arg_name text, longest integer)
returns text
language plpgsql
immutable
as $$
begin
  if args -> arg_name is null or jsonb_typeof(args -> arg_name) = 'null' then
    return '';
  end if;
  if jsonb_typeof(args -> arg_name) <> 'string' then
    raise exception '"%" must be text', arg_name using errcode = '22023';
  end if;
  if char_length(args ->> arg_name) > longest then
    raise exception '"%" can be % characters at most', arg_name, longest using errcode = '22023';
  end if;
  return lower(btrim(args ->> arg_name));
end;
$$;

create or replace function public.mcp_bool_arg(args jsonb, arg_name text)
returns boolean
language plpgsql
immutable
as $$
begin
  if args -> arg_name is null or jsonb_typeof(args -> arg_name) = 'null' then
    return false;
  end if;
  if jsonb_typeof(args -> arg_name) <> 'boolean' then
    raise exception '"%" must be true or false', arg_name using errcode = '22023';
  end if;
  return (args ->> arg_name)::boolean;
end;
$$;

create or replace function public.mcp_date_arg(args jsonb, arg_name text)
returns date
language plpgsql
immutable
as $$
declare
  raw text;
begin
  if args -> arg_name is null or jsonb_typeof(args -> arg_name) = 'null' then
    return null;
  end if;
  raw := args ->> arg_name;
  if jsonb_typeof(args -> arg_name) <> 'string' or raw !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception '"%" must be a date like 2026-12-31', arg_name using errcode = '22023';
  end if;
  begin
    return raw::date;
  exception when others then
    raise exception '"%" is not a real date: %', arg_name, raw using errcode = '22023';
  end;
end;
$$;

-- The figures for a stretch of time, worked out the same way as the Reports page: revenue is
-- after discounts and returns, without tax (PPN) and delivery fees.
create or replace function public.mcp_period_totals(shop uuid, start_at timestamptz, end_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with sold as (
    select count(*) as sales,
      coalesce(sum(total), 0) as takings,
      coalesce(sum(tax), 0) as tax,
      coalesce(sum(delivery_fee), 0) as delivery_fees,
      coalesce(sum(owed), 0) as still_owed
    from public.sales
    where store_id = shop and created_at >= start_at and created_at < end_at
  ),
  sold_goods as (
    select coalesce(sum(si.quantity), 0) as units, coalesce(sum(si.quantity * si.unit_cost), 0) as cost
    from public.sale_items si
    join public.sales s on s.id = si.sale_id
    where s.store_id = shop and s.created_at >= start_at and s.created_at < end_at
  ),
  returned as (
    select count(*) as returns, coalesce(sum(refund), 0) as refunds, coalesce(sum(tax_back), 0) as tax_back
    from public.sale_returns
    where store_id = shop and created_at >= start_at and created_at < end_at
  ),
  returned_goods as (
    select coalesce(sum(ri.quantity), 0) as units, coalesce(sum(ri.quantity * ri.unit_cost) filter (where r.restock), 0) as cost_back
    from public.sale_return_items ri
    join public.sale_returns r on r.id = ri.return_id
    where r.store_id = shop and r.created_at >= start_at and r.created_at < end_at
  ),
  worked as (
    select sold.*, returned.returns, returned.refunds, returned.tax_back,
      sold_goods.units - returned_goods.units as units,
      sold.takings - sold.tax - sold.delivery_fees - (returned.refunds - returned.tax_back) as revenue,
      sold_goods.cost - returned_goods.cost_back as cost_of_goods
    from sold, sold_goods, returned, returned_goods
  )
  select jsonb_build_object(
    'sales', sales,
    'units_sold', units,
    'takings', trim_scale(takings),
    'revenue', trim_scale(revenue),
    'tax', trim_scale(tax - tax_back),
    'delivery_fees', trim_scale(delivery_fees),
    'returns', returns,
    'refunds', trim_scale(refunds),
    'cost_of_goods', trim_scale(cost_of_goods),
    'gross_profit', trim_scale(revenue - cost_of_goods),
    'still_owed_on_these_sales', trim_scale(still_owed)
  )
  from worked;
$$;

-- ---------- The tools ----------

create or replace function public.mcp_shop_overview(shop uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  zone text := public.mcp_zone(shop);
  local_now timestamp := now() at time zone zone;
begin
  return jsonb_build_object(
    'shop', (select name from public.stores where id = shop),
    'currency', 'IDR',
    'time_zone', zone,
    'local_time', to_char(local_now, 'YYYY-MM-DD HH24:MI'),
    'today', public.mcp_period_totals(shop, date_trunc('day', local_now) at time zone zone, now() + interval '1 minute'),
    'this_month', public.mcp_period_totals(shop, date_trunc('month', local_now) at time zone zone, now() + interval '1 minute'),
    'products', (
      select jsonb_build_object(
        'active', count(*),
        'out_of_stock', count(*) filter (where coalesce(i.quantity, 0) <= 0),
        'low_stock', count(*) filter (where coalesce(i.quantity, 0) between 1 and 5),
        'stock_value_at_cost', trim_scale(coalesce(sum(greatest(coalesce(i.quantity, 0), 0) * coalesce(p.cost, 0)), 0)),
        'stock_value_at_price', trim_scale(coalesce(sum(greatest(coalesce(i.quantity, 0), 0) * p.price), 0))
      )
      from public.products p
      left join public.inventory i on i.store_id = p.store_id and i.product_id = p.id
      where p.store_id = shop and p.active
    ),
    'online_orders_waiting', (select count(*) from public.online_orders where store_id = shop and status in ('new', 'accepted')),
    'customers_owe', (select trim_scale(coalesce(sum(owed), 0)) from public.sales where store_id = shop and owed > 0),
    'shop_owes_suppliers', (select trim_scale(coalesce(sum(amount - paid_amount), 0)) from public.payables where store_id = shop and amount > paid_amount)
  );
end;
$$;

create or replace function public.mcp_sales_summary(shop uuid, args jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  zone text := public.mcp_zone(shop);
  today date := (now() at time zone zone)::date;
  from_day date := coalesce(public.mcp_date_arg(args, 'from'), date_trunc('month', today)::date);
  to_day date := coalesce(public.mcp_date_arg(args, 'to'), today);
  start_at timestamptz;
  end_at timestamptz;
begin
  if from_day > to_day then
    raise exception '"from" must be on or before "to"' using errcode = '22023';
  end if;
  if to_day - from_day > 366 then
    raise exception 'Ask for 366 days at most at a time' using errcode = '22023';
  end if;
  start_at := from_day::timestamp at time zone zone;
  end_at := (to_day + 1)::timestamp at time zone zone;

  return jsonb_build_object('from', from_day, 'to', to_day, 'currency', 'IDR')
    || public.mcp_period_totals(shop, start_at, end_at)
    || jsonb_build_object(
      -- Before returns, which are counted once in the totals above.
      'by_payment_method', (
        select coalesce(jsonb_agg(jsonb_build_object('method', method, 'sales', sales, 'revenue', trim_scale(revenue)) order by revenue desc), '[]'::jsonb)
        from (
          select payment_method as method, count(*) as sales, sum(total - tax - delivery_fee) as revenue
          from public.sales
          where store_id = shop and created_at >= start_at and created_at < end_at
          group by payment_method
        ) m
      ),
      -- A sale's discount is shared across its items, as on the Reports page.
      'top_products', (
        select coalesce(jsonb_agg(jsonb_build_object('product', name, 'units', units, 'revenue', trim_scale(round(revenue, 2)), 'gross_profit', trim_scale(round(revenue - cost, 2))) order by revenue desc), '[]'::jsonb)
        from (
          select p.name, sum(l.quantity) as units, sum(l.line_value * l.share) as revenue, sum(l.line_cost) as cost
          from (
            select si.product_id, si.quantity, si.quantity * si.unit_price as line_value, si.quantity * si.unit_cost as line_cost,
              coalesce((s.total - s.tax - s.delivery_fee) / nullif(sum(si.quantity * si.unit_price) over (partition by si.sale_id), 0), 0) as share
            from public.sale_items si
            join public.sales s on s.id = si.sale_id
            where s.store_id = shop and s.created_at >= start_at and s.created_at < end_at
          ) l
          join public.products p on p.id = l.product_id
          group by p.id, p.name
          order by revenue desc
          limit 10
        ) t
      ),
      'by_day', (
        select coalesce(jsonb_agg(jsonb_build_object('date', day, 'sales', sales, 'revenue', trim_scale(revenue)) order by day), '[]'::jsonb)
        from (
          select (created_at at time zone zone)::date as day, count(*) as sales, sum(total - tax - delivery_fee) as revenue
          from public.sales
          where store_id = shop and created_at >= start_at and created_at < end_at
          group by 1
        ) d
      )
    );
end;
$$;

create or replace function public.mcp_list_products(shop uuid, args jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  search text := public.mcp_text_arg(args, 'search', 100);
  low_only boolean := public.mcp_bool_arg(args, 'low_stock_only');
  with_inactive boolean := public.mcp_bool_arg(args, 'include_inactive');
  most integer := public.mcp_limit_arg(args, 50, 100);
begin
  return (
    with matched as (
      select p.name, p.sku, c.name as category, p.price, p.cost, coalesce(i.quantity, 0) as stock, p.active, p.sell_online
      from public.products p
      left join public.inventory i on i.store_id = p.store_id and i.product_id = p.id
      left join public.categories c on c.id = p.category_id
      where p.store_id = shop
        and (with_inactive or p.active)
        and (not low_only or coalesce(i.quantity, 0) <= 5)
        and (search = ''
          or position(search in lower(p.name)) > 0
          or position(search in lower(coalesce(p.sku, ''))) > 0
          or position(search in lower(coalesce(p.barcode, ''))) > 0
          or position(search in lower(coalesce(c.name, ''))) > 0)
    )
    select jsonb_build_object(
      'matched', (select count(*) from matched),
      'low_stock_means', '5 or fewer in stock',
      'products', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', name, 'sku', sku, 'category', category, 'price', trim_scale(price), 'cost', trim_scale(cost),
          'stock', stock, 'active', active, 'sells_online', sell_online
        ) order by name)
        from (select * from matched order by name limit most) m
      ), '[]'::jsonb)
    )
  );
end;
$$;

create or replace function public.mcp_recent_sales(shop uuid, args jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  zone text := public.mcp_zone(shop);
  most integer := public.mcp_limit_arg(args, 20, 50);
begin
  return jsonb_build_object('sales', (
    select coalesce(jsonb_agg(entry order by created_at desc), '[]'::jsonb)
    from (
      select s.created_at, jsonb_build_object(
        'ref', upper(left(s.id::text, 8)),
        'at', to_char(s.created_at at time zone zone, 'YYYY-MM-DD HH24:MI'),
        'total', trim_scale(s.total),
        'tax', trim_scale(s.tax),
        'discount', trim_scale(s.discount),
        'payment_method', s.payment_method,
        'customer', cu.name,
        'still_owed', trim_scale(s.owed),
        'items', (
          select string_agg(si.quantity || ' x ' || p.name, ', ' order by p.name)
          from public.sale_items si join public.products p on p.id = si.product_id
          where si.sale_id = s.id
        ),
        'has_returns', exists (select 1 from public.sale_returns r where r.sale_id = s.id)
      ) as entry
      from public.sales s
      left join public.customers cu on cu.id = s.customer_id
      where s.store_id = shop
      order by s.created_at desc
      limit most
    ) recent
  ));
end;
$$;

create or replace function public.mcp_find_customers(shop uuid, args jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  zone text := public.mcp_zone(shop);
  search text := public.mcp_text_arg(args, 'search', 100);
  -- A phone number is found however it is written: 0812..., +62 812... or 62812...
  digits text := regexp_replace(search, '\D', '', 'g');
  most integer := public.mcp_limit_arg(args, 10, 20);
begin
  return (
    with matched as (
      select cu.id, cu.name, cu.phone, cu.notes, cu.points, cu.stamps, cu.discount_pct, t.name as tier,
        (select count(*) from public.sales s where s.customer_id = cu.id) as visits,
        (select coalesce(sum(s.total), 0) from public.sales s where s.customer_id = cu.id) as spent,
        (select coalesce(sum(s.owed), 0) from public.sales s where s.customer_id = cu.id and s.owed > 0) as owes,
        (select max(s.created_at) from public.sales s where s.customer_id = cu.id) as last_visit
      from public.customers cu
      left join public.customer_tiers t on t.id = cu.tier_id
      where cu.store_id = shop
        and (search = ''
          or position(search in lower(cu.name)) > 0
          or (char_length(digits) >= 4 and (
            position(digits in regexp_replace(coalesce(cu.phone, ''), '\D', '', 'g')) > 0
            or position(regexp_replace(digits, '^0', '62') in regexp_replace(coalesce(cu.phone, ''), '\D', '', 'g')) > 0
            or position(regexp_replace(digits, '^62', '0') in regexp_replace(coalesce(cu.phone, ''), '\D', '', 'g')) > 0)))
    )
    select jsonb_build_object(
      'matched', (select count(*) from matched),
      -- With no search, the best customers first.
      'customers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', name, 'phone', phone, 'tier', tier, 'points', points, 'stamps', stamps,
          'discount_pct', trim_scale(discount_pct), 'visits', visits, 'spent', trim_scale(spent),
          'still_owes', trim_scale(owes), 'last_visit', to_char(last_visit at time zone zone, 'YYYY-MM-DD'), 'notes', notes
        ) order by case when search = '' then -spent else 0 end, name)
        from (select * from matched order by case when search = '' then -spent else 0 end, name limit most) m
      ), '[]'::jsonb)
    )
  );
end;
$$;

create or replace function public.mcp_online_orders(shop uuid, args jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  zone text := public.mcp_zone(shop);
  wanted text := coalesce(nullif(public.mcp_text_arg(args, 'status', 20), ''), 'open');
  most integer := public.mcp_limit_arg(args, 20, 50);
begin
  if wanted not in ('open', 'new', 'accepted', 'completed', 'cancelled', 'all') then
    raise exception '"status" must be open, new, accepted, completed, cancelled or all' using errcode = '22023';
  end if;

  return (
    with matched as (
      select o.*
      from public.online_orders o
      where o.store_id = shop
        and (wanted = 'all' or (wanted = 'open' and o.status in ('new', 'accepted')) or o.status = wanted)
    )
    select jsonb_build_object(
      'status', wanted,
      'matched', (select count(*) from matched),
      'orders', coalesce((
        select jsonb_agg(jsonb_build_object(
          'number', number, 'status', status, 'placed_at', to_char(created_at at time zone zone, 'YYYY-MM-DD HH24:MI'),
          'customer_name', customer_name, 'customer_phone', customer_phone, 'fulfilment', fulfilment,
          'address', nullif(address, ''), 'note', nullif(note, ''), 'items_total', trim_scale(items_total),
          'delivery_fee', trim_scale(delivery_fee), 'cancel_reason', nullif(cancel_reason, ''),
          'items', (
            select string_agg(oi.quantity || ' x ' || oi.product_name, ', ' order by oi.product_name)
            from public.online_order_items oi where oi.order_id = m.id
          )
        ) order by created_at desc)
        from (select * from matched order by created_at desc limit most) m
      ), '[]'::jsonb)
    )
  );
end;
$$;

create or replace function public.mcp_money_owed(shop uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  today date := (now() at time zone public.mcp_zone(shop))::date;
begin
  return jsonb_build_object(
    'currency', 'IDR',
    'today', today,
    'customers_owe_total', (select trim_scale(coalesce(sum(owed), 0)) from public.sales where store_id = shop and owed > 0),
    'customers_owing', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'customer', coalesce(name, 'No customer'), 'phone', phone, 'owes', trim_scale(owes), 'sales', sales,
        'earliest_due', earliest_due, 'overdue', earliest_due is not null and earliest_due < today
      ) order by owes desc), '[]'::jsonb)
      from (
        select cu.name, cu.phone, sum(s.owed) as owes, count(*) as sales, min(s.due_on) as earliest_due
        from public.sales s
        left join public.customers cu on cu.id = s.customer_id
        where s.store_id = shop and s.owed > 0
        group by cu.id, cu.name, cu.phone
        order by owes desc
        limit 20
      ) c
    ),
    'shop_owes_total', (select trim_scale(coalesce(sum(amount - paid_amount), 0)) from public.payables where store_id = shop and amount > paid_amount),
    'bills_to_pay', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'description', description, 'supplier', supplier, 'left_to_pay', trim_scale(left_to_pay),
        'due_on', due_on, 'overdue', due_on is not null and due_on < today
      ) order by due_on nulls last, left_to_pay desc), '[]'::jsonb)
      from (
        select pa.description, su.name as supplier, pa.amount - pa.paid_amount as left_to_pay, pa.due_on
        from public.payables pa
        left join public.suppliers su on su.id = pa.supplier_id
        where pa.store_id = shop and pa.amount > pa.paid_amount
        order by pa.due_on nulls last, pa.amount - pa.paid_amount desc
        limit 20
      ) b
    )
  );
end;
$$;

-- ---------- The one entry point ----------

-- Called by /api/mcp with the key from the assistant's Authorization header. Callable without
-- signing in (the key is the sign-in), and it only ever reads.
create or replace function public.mcp_query(target_key text, target_tool text, target_args jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  shop uuid;
  args jsonb := coalesce(target_args, '{}'::jsonb);
begin
  shop := public.mcp_key_store(target_key);
  if shop is null then
    raise exception 'This connection key is not valid, or it was revoked' using errcode = '28000';
  end if;
  if jsonb_typeof(args) <> 'object' then
    raise exception 'The arguments must be a JSON object' using errcode = '22023';
  end if;

  -- Checks the key when the assistant connects, before it asks for anything.
  if target_tool = 'whoami' then
    return jsonb_build_object('shop', (select name from public.stores where id = shop), 'time_zone', public.mcp_zone(shop));
  elsif target_tool = 'shop_overview' then
    return public.mcp_shop_overview(shop);
  elsif target_tool = 'sales_summary' then
    return public.mcp_sales_summary(shop, args);
  elsif target_tool = 'list_products' then
    return public.mcp_list_products(shop, args);
  elsif target_tool = 'recent_sales' then
    return public.mcp_recent_sales(shop, args);
  elsif target_tool = 'find_customers' then
    return public.mcp_find_customers(shop, args);
  elsif target_tool = 'online_orders' then
    return public.mcp_online_orders(shop, args);
  elsif target_tool = 'money_owed' then
    return public.mcp_money_owed(shop);
  end if;
  raise exception 'Unknown tool: %', coalesce(target_tool, '(none)') using errcode = '22023';
end;
$$;

-- The helpers take a shop id instead of a key, so only mcp_query() may call them.
revoke execute on function public.mcp_key_store(text) from public, anon, authenticated;
revoke execute on function public.mcp_zone(uuid) from public, anon, authenticated;
revoke execute on function public.mcp_period_totals(uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function public.mcp_shop_overview(uuid) from public, anon, authenticated;
revoke execute on function public.mcp_sales_summary(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.mcp_list_products(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.mcp_recent_sales(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.mcp_find_customers(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.mcp_online_orders(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.mcp_money_owed(uuid) from public, anon, authenticated;

grant execute on function public.mcp_query(text, text, jsonb) to anon, authenticated;
