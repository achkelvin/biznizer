-- Fixed assets (aset tetap) and their depreciation (penyusutan), following Randu's asset register.
--
-- Only the register is stored. Like the rest of the books, the journal works out the entries
-- from it every time (src/lib/accounting/journal.ts and src/lib/assets/repository.ts): the
-- purchase on the day it was bought, depreciation at the end of each month, and the sale or
-- write-off. So changing an asset changes its past entries too. Owner only, like the books.

create table public.fixed_assets (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  category text not null default 'equipment' check (category in ('equipment', 'furniture', 'computer', 'vehicle', 'building', 'other')),
  acquired_on date not null,
  cost numeric(14, 2) not null check (cost > 0),
  -- What it is expected to be worth at the end of its useful life. Depreciation stops there.
  residual_value numeric(14, 2) not null default 0 check (residual_value >= 0),
  useful_life_months integer not null check (useful_life_months between 1 and 600),
  -- straight_line: the same amount each month. declining_balance: twice the straight-line rate on
  -- what is left at the start of each year, the rest in the last month (Indonesian "saldo menurun").
  method text not null default 'straight_line' check (method in ('straight_line', 'declining_balance')),
  -- How it was paid for: cash, bank, the owner's own money (capital), or owned before the books
  -- started (opening balances).
  paid_from text not null default 'cash' check (paid_from in ('cash', 'bank', 'owner', 'opening')),
  note text not null default '',
  -- Set when it was sold or written off: depreciation stops the month before.
  disposed_on date,
  disposal_amount numeric(14, 2) not null default 0 check (disposal_amount >= 0),
  disposal_to text not null default 'cash' check (disposal_to in ('cash', 'bank')),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (residual_value < cost),
  check (disposed_on is null or disposed_on >= acquired_on)
);

create index fixed_assets_store_idx on public.fixed_assets(store_id, acquired_on);

alter table public.fixed_assets enable row level security;

-- The books are the owner's: assets change the balance sheet and profit.
create policy "Owners can manage fixed assets"
  on public.fixed_assets for all
  using (public.store_member_role(store_id) = 'owner')
  with check (public.store_member_role(store_id) = 'owner');
