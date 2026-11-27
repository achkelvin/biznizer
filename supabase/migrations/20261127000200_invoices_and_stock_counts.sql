-- Invoices and quotations for customers, and stock count sheets (stock opname).
--
-- An invoice is written as a draft, then issued. Issuing records it as a "pay later" sale
-- through record_sale(), so stock goes down, the customer owes the total on the Debts page,
-- payments go through record_sale_payment(), and reports count it like any other sale.
-- A quotation never touches stock. Once the customer agrees it can be turned into an invoice.
--
-- A stock count lists every active product and/or material. Counts are typed in as the shelves
-- are counted. Finishing the count sets each counted item's stock to what was found and logs
-- the difference: reason 'stock_take' for products, 'adjustment' for materials.

-- ---------- Invoice settings ----------

alter table public.store_settings
  -- Printed at the top of every invoice and quote: business name, address, phone.
  add column if not exists invoice_header text not null default '',
  -- How many days after the invoice date payment is due, unless changed on the invoice.
  add column if not exists invoice_due_days integer not null default 14 check (invoice_due_days between 0 and 365),
  -- Printed on every new invoice and quote, e.g. the bank account to pay into.
  add column if not exists invoice_notes text not null default '';

-- ---------- Invoices and quotations ----------

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  kind text not null check (kind in ('quote', 'invoice')),
  -- QUO-2026-0001 or INV-2026-0001, given when the document is first saved.
  number text not null,
  -- Quotes: draft, sent, accepted, declined. Invoices: draft, issued.
  status text not null default 'draft' check (status in ('draft', 'sent', 'accepted', 'declined', 'issued')),
  customer_id uuid references public.customers(id) on delete set null,
  -- Kept so the document still reads correctly if the customer is renamed or deleted.
  customer_name text not null,
  issued_on date not null default current_date,
  -- Invoices: when payment is due. Quotes: the last day the prices hold.
  due_on date,
  discount_kind text not null default 'fixed' check (discount_kind in ('percent', 'fixed')),
  discount_value numeric(14, 2) not null default 0 check (discount_value >= 0),
  notes text not null default '',
  -- Set when an invoice is issued: the sale it became, and its tax and total at that moment.
  sale_id uuid references public.sales(id) on delete set null,
  tax numeric(14, 2),
  total numeric(14, 2),
  -- The quote this invoice was made from.
  source_quote_id uuid references public.invoices(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, number),
  check (kind = 'invoice' or status in ('draft', 'sent', 'accepted', 'declined')),
  check (kind = 'quote' or status in ('draft', 'issued')),
  check (discount_kind = 'fixed' or discount_value <= 100)
);

create table public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  position integer not null default 0,
  product_id uuid references public.products(id) on delete set null,
  -- The product name when saved, so the document reads the same later.
  description text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(14, 2) not null check (unit_price >= 0)
);

create index invoices_store_created_idx on public.invoices(store_id, created_at desc);
create index invoices_source_quote_idx on public.invoices(source_quote_id) where source_quote_id is not null;
create index invoice_items_invoice_idx on public.invoice_items(invoice_id, position);

alter table public.invoices enable row level security;
alter table public.invoice_items enable row level security;

create policy "Managers can view invoices" on public.invoices for select using (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can view invoice items" on public.invoice_items for select using (public.store_member_role(store_id) in ('owner', 'manager'));
-- Documents are written only through the functions below. One that is not a sale yet can be deleted.
create policy "Managers can delete unissued invoices" on public.invoices for delete using (public.store_member_role(store_id) in ('owner', 'manager') and sale_id is null);

-- The discount in rupiah: a % of the items, or a fixed amount no larger than the items.
create or replace function public.invoice_discount(lines_total numeric, kind text, amount numeric)
returns numeric
language sql
immutable
as $$
  select case when kind = 'percent' then round(lines_total * amount / 100) else least(amount, lines_total) end;
$$;

-- The next free number for this store, kind and year: QUO-2026-0001, INV-2026-0001, ...
create or replace function public.next_invoice_number(target_store_id uuid, target_kind text)
returns text
language plpgsql
set search_path = public
as $$
declare
  prefix text := case when target_kind = 'quote' then 'QUO' else 'INV' end || '-' || to_char(current_date, 'YYYY') || '-';
  last_number integer;
begin
  -- One number at a time per store and kind, so two people saving at once cannot get the same one.
  perform pg_advisory_xact_lock(hashtext(target_store_id::text || target_kind));
  select max(substring(number from '([0-9]+)$')::integer) into last_number
  from public.invoices
  where store_id = target_store_id and kind = target_kind and number like prefix || '%';
  return prefix || lpad((coalesce(last_number, 0) + 1)::text, 4, '0');
end;
$$;

-- Creates or updates a draft invoice or a quote and replaces its lines. Returns its id.
-- target_items: [{ "product_id": uuid, "quantity": integer, "unit_price": number }]
-- With target_source_quote_id, a new invoice is made from that quote, which becomes accepted.
create or replace function public.save_invoice(
  target_store_id uuid,
  target_invoice_id uuid,
  target_kind text,
  target_customer_id uuid,
  target_issued_on date,
  target_due_on date,
  target_discount_kind text,
  target_discount_value numeric,
  target_notes text,
  target_items jsonb,
  target_source_quote_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  document public.invoices%rowtype;
  customer_label text;
  line jsonb;
  line_position integer := 0;
  product_label text;
  quantity_value numeric;
  lines_total numeric := 0;
  saved_id uuid;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can write invoices and quotes';
  end if;
  if target_kind not in ('quote', 'invoice') then
    raise exception 'Unknown document type';
  end if;

  select name into customer_label from public.customers where id = target_customer_id and store_id = target_store_id;
  if not found then
    raise exception 'Choose a customer';
  end if;

  if jsonb_typeof(target_items) is distinct from 'array' or jsonb_array_length(target_items) = 0 then
    raise exception 'Add at least one item';
  end if;
  if target_due_on is not null and target_due_on < coalesce(target_issued_on, current_date) then
    raise exception 'The due date cannot be before the document date';
  end if;
  if target_discount_kind not in ('percent', 'fixed') or coalesce(target_discount_value, 0) < 0
    or (target_discount_kind = 'percent' and target_discount_value > 100) then
    raise exception 'The discount must be 0 to 100%% or an amount of zero or more';
  end if;

  if target_invoice_id is not null then
    select * into document from public.invoices where id = target_invoice_id and store_id = target_store_id for update;
    if not found then
      raise exception 'Document not found';
    end if;
    if document.kind <> target_kind then
      raise exception 'Use "Turn into invoice" to make an invoice from a quote';
    end if;
    if document.sale_id is not null or document.status not in ('draft', 'sent') then
      raise exception 'Only drafts and quotes not yet answered can be changed';
    end if;
  end if;

  if target_source_quote_id is not null then
    if target_kind <> 'invoice' or target_invoice_id is not null then
      raise exception 'Only a new invoice can be made from a quote';
    end if;
    perform 1 from public.invoices
    where id = target_source_quote_id and store_id = target_store_id and kind = 'quote' and status <> 'declined'
    for update;
    if not found then
      raise exception 'Quote not found, or it was declined';
    end if;
    if exists (select 1 from public.invoices where source_quote_id = target_source_quote_id) then
      raise exception 'An invoice was already made from this quote';
    end if;
  end if;

  -- Check every line before writing anything.
  for line in select * from jsonb_array_elements(target_items)
  loop
    quantity_value := (line->>'quantity')::numeric;
    if quantity_value is null or quantity_value <= 0 or quantity_value <> trunc(quantity_value) then
      raise exception 'Quantities must be whole numbers above zero';
    end if;
    if coalesce((line->>'unit_price')::numeric, -1) < 0 then
      raise exception 'Prices cannot be negative';
    end if;
    if not exists (select 1 from public.products where id = (line->>'product_id')::uuid and store_id = target_store_id) then
      raise exception 'A product on this document no longer exists';
    end if;
    lines_total := lines_total + quantity_value * (line->>'unit_price')::numeric;
  end loop;

  if target_discount_kind = 'fixed' and coalesce(target_discount_value, 0) > lines_total then
    raise exception 'The discount is larger than the items';
  end if;

  if target_invoice_id is null then
    insert into public.invoices (store_id, kind, number, customer_id, customer_name, issued_on, due_on, discount_kind, discount_value, notes, source_quote_id, created_by)
    values (target_store_id, target_kind, public.next_invoice_number(target_store_id, target_kind), target_customer_id, customer_label,
      coalesce(target_issued_on, current_date), target_due_on, target_discount_kind, coalesce(target_discount_value, 0), coalesce(target_notes, ''),
      target_source_quote_id, auth.uid())
    returning id into saved_id;
  else
    update public.invoices
    set customer_id = target_customer_id, customer_name = customer_label, issued_on = coalesce(target_issued_on, issued_on), due_on = target_due_on,
      discount_kind = target_discount_kind, discount_value = coalesce(target_discount_value, 0), notes = coalesce(target_notes, ''), updated_at = now()
    where id = target_invoice_id;
    saved_id := target_invoice_id;
    delete from public.invoice_items where invoice_id = saved_id;
  end if;

  for line in select * from jsonb_array_elements(target_items)
  loop
    select name into product_label from public.products where id = (line->>'product_id')::uuid;
    insert into public.invoice_items (invoice_id, store_id, position, product_id, description, quantity, unit_price)
    values (saved_id, target_store_id, line_position, (line->>'product_id')::uuid, product_label, (line->>'quantity')::integer, (line->>'unit_price')::numeric);
    line_position := line_position + 1;
  end loop;

  if target_source_quote_id is not null then
    update public.invoices set status = 'accepted', updated_at = now() where id = target_source_quote_id;
  end if;

  return saved_id;
end;
$$;

-- Issues a draft invoice: records it as a "pay later" sale for its customer (stock goes down and
-- the customer owes the total), then keeps its tax and total. Returns the new sale's id.
create or replace function public.issue_invoice(target_store_id uuid, target_invoice_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  document public.invoices%rowtype;
  lines_total numeric;
  discount_amount numeric;
  tax_rate numeric;
  tax_amount numeric;
  short_product text;
  new_sale_id uuid := gen_random_uuid();
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can issue invoices';
  end if;

  select * into document from public.invoices where id = target_invoice_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if document.kind <> 'invoice' or document.status <> 'draft' then
    raise exception 'Only a draft invoice can be issued';
  end if;
  if document.customer_id is null then
    raise exception 'The customer on this invoice was deleted. Choose a customer and save it first';
  end if;
  if exists (select 1 from public.invoice_items where invoice_id = document.id and product_id is null) then
    raise exception 'A product on this invoice was deleted. Edit the invoice first';
  end if;

  -- A clear message naming the first item there is not enough of.
  select wanted.description into short_product
  from (
    select product_id, min(description) as description, sum(quantity) as quantity
    from public.invoice_items where invoice_id = document.id group by product_id
  ) wanted
  left join public.inventory on_shelf on on_shelf.store_id = target_store_id and on_shelf.product_id = wanted.product_id
  where coalesce(on_shelf.quantity, 0) < wanted.quantity
  limit 1;
  if short_product is not null then
    raise exception 'Not enough stock for %', short_product;
  end if;

  -- Worked out exactly as record_sale checks it: discount, then tax at the store rate, no rounding.
  select coalesce(sum(quantity * unit_price), 0) into lines_total from public.invoice_items where invoice_id = document.id;
  discount_amount := public.invoice_discount(lines_total, document.discount_kind, document.discount_value);
  select tax_pct into tax_rate from public.store_settings where store_id = target_store_id;
  tax_amount := round((lines_total - discount_amount) * coalesce(tax_rate, 0) / 100);

  perform public.record_sale(
    new_sale_id,
    target_store_id,
    lines_total - discount_amount + tax_amount,
    'transfer',
    (select jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity, 'unit_price', unit_price) order by position)
     from public.invoice_items where invoice_id = document.id),
    document.customer_id,
    discount_amount,
    0,
    'Invoice ' || document.number,
    null,
    0,
    tax_amount,
    0,
    false,
    document.due_on
  );

  update public.invoices
  set status = 'issued', sale_id = new_sale_id, tax = tax_amount, total = lines_total - discount_amount + tax_amount, updated_at = now()
  where id = document.id;

  return new_sale_id;
end;
$$;

-- Marks a quote as draft, sent, accepted or declined.
create or replace function public.set_quote_status(target_store_id uuid, target_invoice_id uuid, target_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can change quotes';
  end if;
  if target_status not in ('draft', 'sent', 'accepted', 'declined') then
    raise exception 'Unknown quote status';
  end if;
  if target_status = 'declined' and exists (select 1 from public.invoices where source_quote_id = target_invoice_id) then
    raise exception 'An invoice was already made from this quote';
  end if;
  update public.invoices set status = target_status, updated_at = now()
  where id = target_invoice_id and store_id = target_store_id and kind = 'quote';
  if not found then
    raise exception 'Quote not found';
  end if;
end;
$$;

-- ---------- Stock counts (stock opname) ----------

create table public.stock_counts (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null,
  status text not null default 'counting' check (status in ('counting', 'completed')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table public.stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  stock_count_id uuid not null references public.stock_counts(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  item_kind text not null check (item_kind in ('product', 'material')),
  -- Set to null if the item is deleted later; item_name keeps the line readable.
  product_id uuid references public.products(id) on delete set null,
  material_id uuid references public.materials(id) on delete set null,
  item_name text not null,
  unit text not null default 'pcs',
  -- What was found on the shelf. Null until counted. Lines left empty do not change stock.
  counted numeric(14, 3) check (counted >= 0),
  -- Filled in when the count is finished: the stock the system had then, and one unit's cost.
  system_qty numeric(14, 3),
  unit_cost numeric(14, 4),
  check (num_nonnulls(product_id, material_id) <= 1)
);

create index stock_counts_store_created_idx on public.stock_counts(store_id, created_at desc);
create index stock_count_lines_count_idx on public.stock_count_lines(stock_count_id);

alter table public.stock_counts enable row level security;
alter table public.stock_count_lines enable row level security;

create policy "Managers can view stock counts" on public.stock_counts for select using (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can view stock count lines" on public.stock_count_lines for select using (public.store_member_role(store_id) in ('owner', 'manager'));
-- Counts are written only through the functions below. A count not finished yet can be thrown away.
create policy "Managers can delete unfinished stock counts" on public.stock_counts for delete using (public.store_member_role(store_id) in ('owner', 'manager') and status = 'counting');

-- Starts a count with a line for every active product and/or every material. Returns its id.
create or replace function public.start_stock_count(target_store_id uuid, target_name text, target_products boolean, target_materials boolean)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_count_id uuid;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can count stock';
  end if;
  if not coalesce(target_products, false) and not coalesce(target_materials, false) then
    raise exception 'Choose products, materials or both';
  end if;

  insert into public.stock_counts (store_id, name, created_by)
  values (target_store_id, coalesce(nullif(trim(target_name), ''), 'Stock count ' || to_char(current_date, 'YYYY-MM-DD')), auth.uid())
  returning id into new_count_id;

  if target_products then
    insert into public.stock_count_lines (stock_count_id, store_id, item_kind, product_id, item_name, unit)
    select new_count_id, target_store_id, 'product', p.id, p.name, 'pcs'
    from public.products p where p.store_id = target_store_id and p.active;
  end if;
  if target_materials then
    insert into public.stock_count_lines (stock_count_id, store_id, item_kind, material_id, item_name, unit)
    select new_count_id, target_store_id, 'material', m.id, m.name, m.unit
    from public.materials m where m.store_id = target_store_id;
  end if;

  return new_count_id;
end;
$$;

-- Saves counts typed in so far. target_lines: [{ "line_id": uuid, "counted": number or null }]
create or replace function public.save_stock_count(target_store_id uuid, target_count_id uuid, target_lines jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  line jsonb;
  counted_value numeric;
  line_row public.stock_count_lines%rowtype;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can count stock';
  end if;
  perform 1 from public.stock_counts where id = target_count_id and store_id = target_store_id and status = 'counting' for update;
  if not found then
    raise exception 'This stock count is finished or was deleted';
  end if;

  for line in select * from jsonb_array_elements(target_lines)
  loop
    counted_value := nullif(line->>'counted', '')::numeric;
    select * into line_row from public.stock_count_lines where id = (line->>'line_id')::uuid and stock_count_id = target_count_id;
    if not found then
      raise exception 'A line on this count no longer exists';
    end if;
    if counted_value is not null and (counted_value < 0 or (line_row.item_kind = 'product' and counted_value <> trunc(counted_value))) then
      raise exception 'Counts must be zero or more, and whole numbers for products (%)', line_row.item_name;
    end if;
    update public.stock_count_lines set counted = counted_value where id = line_row.id;
  end loop;
end;
$$;

-- Finishes a count: every counted item's stock becomes what was counted, each difference is
-- logged, and the stock and cost at that moment are kept on the line. All or nothing.
create or replace function public.complete_stock_count(target_store_id uuid, target_count_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  sheet public.stock_counts%rowtype;
  line_row public.stock_count_lines%rowtype;
  on_hand numeric;
  one_unit_cost numeric;
begin
  if public.store_member_role(target_store_id) not in ('owner', 'manager') then
    raise exception 'Only managers and owners can count stock';
  end if;

  select * into sheet from public.stock_counts where id = target_count_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Stock count not found';
  end if;
  if sheet.status <> 'counting' then
    raise exception 'This stock count is already finished';
  end if;
  if not exists (select 1 from public.stock_count_lines where stock_count_id = sheet.id and counted is not null) then
    raise exception 'Count at least one item first';
  end if;

  for line_row in select * from public.stock_count_lines where stock_count_id = sheet.id and counted is not null
  loop
    if line_row.item_kind = 'product' then
      -- The product was deleted after the count started: nothing to change.
      continue when line_row.product_id is null;
      select quantity into on_hand from public.inventory where store_id = target_store_id and product_id = line_row.product_id for update;
      if not found then
        raise exception 'No stock record for %', line_row.item_name;
      end if;
      select coalesce(cost, 0) into one_unit_cost from public.products where id = line_row.product_id;
      if line_row.counted <> on_hand then
        update public.inventory set quantity = line_row.counted::integer, updated_at = now()
        where store_id = target_store_id and product_id = line_row.product_id;
        insert into public.inventory_movements (store_id, product_id, quantity_delta, reason, reference, created_by)
        values (target_store_id, line_row.product_id, (line_row.counted - on_hand)::integer, 'stock_take', sheet.name, auth.uid());
      end if;
    else
      continue when line_row.material_id is null;
      select stock, avg_cost into on_hand, one_unit_cost from public.materials where id = line_row.material_id and store_id = target_store_id for update;
      continue when not found;
      if line_row.counted <> on_hand then
        update public.materials set stock = line_row.counted where id = line_row.material_id;
        insert into public.material_movements (store_id, material_id, quantity_delta, unit_cost, reason, reference, created_by)
        values (target_store_id, line_row.material_id, line_row.counted - on_hand, one_unit_cost, 'adjustment', sheet.name, auth.uid());
      end if;
    end if;
    update public.stock_count_lines set system_qty = on_hand, unit_cost = one_unit_cost where id = line_row.id;
  end loop;

  update public.stock_counts set status = 'completed', completed_at = now() where id = sheet.id;
end;
$$;
