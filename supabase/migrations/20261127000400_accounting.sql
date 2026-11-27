-- Accounting: manual journal entries, and a link from a supplier bill to the purchase it is for.
--
-- The journal is worked out in the app from what is already recorded (sales, payments,
-- expenses, purchases, bills, capital, production and stock changes), so it can never drift
-- from those records. Only what the app cannot know is stored here: manual entries such as
-- opening balances, equipment bought or a bank fee. The chart of accounts is fixed and lives
-- in src/lib/accounting/accounts.ts; the account keys allowed below must match it.

-- ---------- Unpaid purchases ----------

-- A bill made for a material purchase marked "not paid yet" points at that purchase, so the
-- books record the purchase as owed to the supplier instead of paid in cash.
alter table public.payables
  add column if not exists material_movement_id uuid references public.material_movements(id) on delete set null;

-- record_material_movement() now returns the id of the movement it logged. Same rules as before.
drop function if exists public.record_material_movement(uuid, uuid, numeric, text, numeric, uuid, text);

create function public.record_material_movement(
  target_store_id uuid,
  target_material_id uuid,
  target_quantity_delta numeric,
  target_reason text,
  target_unit_cost numeric default null,
  target_supplier_id uuid default null,
  target_reference text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  current_material public.materials%rowtype;
  next_avg numeric;
  new_movement_id uuid;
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
    target_reason, target_reference, auth.uid())
  returning id into new_movement_id;

  return new_movement_id;
end;
$$;

-- ---------- Manual journal entries ----------

create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  entry_date date not null,
  description text not null check (trim(description) <> ''),
  -- manual: typed in. opening: opening balances. correction: brings stock in the books in line with stock on hand.
  kind text not null default 'manual' check (kind in ('manual', 'opening', 'correction')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.journal_entries(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  position integer not null default 0,
  account text not null,
  debit numeric(14, 2) not null default 0 check (debit >= 0),
  credit numeric(14, 2) not null default 0 check (credit >= 0),
  note text not null default '',
  -- Each line is either a debit or a credit.
  check ((debit = 0) <> (credit = 0))
);

create index journal_entries_store_date_idx on public.journal_entries(store_id, entry_date);
create index journal_lines_entry_idx on public.journal_lines(entry_id, position);

alter table public.journal_entries enable row level security;
alter table public.journal_lines enable row level security;

-- The books show the owner's capital and drawings, so they are for the owner only.
create policy "Owners can view journal entries" on public.journal_entries for select using (public.store_member_role(store_id) = 'owner');
create policy "Owners can view journal lines" on public.journal_lines for select using (public.store_member_role(store_id) = 'owner');
-- Entries are written only through save_journal_entry(); an owner can delete one.
create policy "Owners can delete journal entries" on public.journal_entries for delete using (public.store_member_role(store_id) = 'owner');

-- Saves a manual entry. target_lines: [{ "account": key, "debit": number, "credit": number, "note": text }]
-- Debits must equal credits. Returns the new entry's id.
create or replace function public.save_journal_entry(
  target_store_id uuid,
  target_entry_date date,
  target_description text,
  target_kind text,
  target_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  allowed_accounts text[] := array[
    'cash', 'bank', 'receivables', 'inventory_goods', 'inventory_materials', 'prepaid', 'equipment', 'accumulated_depreciation',
    'payables', 'tax_payable', 'loans', 'other_liabilities',
    'capital', 'drawings', 'opening_balances', 'retained_earnings',
    'sales', 'sales_discounts', 'rounding', 'other_income',
    'cogs', 'stock_differences', 'other_purchases',
    'expense_rent', 'expense_salaries', 'expense_marketing', 'expense_utilities', 'expense_shipping', 'expense_supplies',
    'bank_fees', 'depreciation', 'tax_expense', 'expense_other'
  ];
  line jsonb;
  line_debit numeric;
  line_credit numeric;
  total_debit numeric := 0;
  total_credit numeric := 0;
  line_position integer := 0;
  new_entry_id uuid;
begin
  if public.store_member_role(target_store_id) <> 'owner' then
    raise exception 'Only the owner can write journal entries';
  end if;
  if target_entry_date is null then
    raise exception 'Choose a date';
  end if;
  if trim(coalesce(target_description, '')) = '' then
    raise exception 'Describe the entry';
  end if;
  if coalesce(target_kind, '') not in ('manual', 'opening', 'correction') then
    raise exception 'Unknown entry type';
  end if;
  if jsonb_typeof(target_lines) is distinct from 'array' or jsonb_array_length(target_lines) < 2 then
    raise exception 'An entry needs at least two lines';
  end if;

  for line in select * from jsonb_array_elements(target_lines)
  loop
    if not ((line->>'account') = any (allowed_accounts)) then
      raise exception 'Unknown account %', line->>'account';
    end if;
    line_debit := coalesce(nullif(line->>'debit', '')::numeric, 0);
    line_credit := coalesce(nullif(line->>'credit', '')::numeric, 0);
    if line_debit < 0 or line_credit < 0 or (line_debit = 0) = (line_credit = 0) then
      raise exception 'Each line needs either a debit or a credit';
    end if;
    total_debit := total_debit + line_debit;
    total_credit := total_credit + line_credit;
  end loop;

  if abs(total_debit - total_credit) >= 0.005 then
    raise exception 'Debits (%) and credits (%) must be equal', total_debit, total_credit;
  end if;

  insert into public.journal_entries (store_id, entry_date, description, kind, created_by)
  values (target_store_id, target_entry_date, trim(target_description), target_kind, auth.uid())
  returning id into new_entry_id;

  for line in select * from jsonb_array_elements(target_lines)
  loop
    insert into public.journal_lines (entry_id, store_id, position, account, debit, credit, note)
    values (new_entry_id, target_store_id, line_position, line->>'account',
      coalesce(nullif(line->>'debit', '')::numeric, 0), coalesce(nullif(line->>'credit', '')::numeric, 0), coalesce(line->>'note', ''));
    line_position := line_position + 1;
  end loop;

  return new_entry_id;
end;
$$;
