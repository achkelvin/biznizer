-- Staff, attendance and payroll.
--
-- Staff are the people who work for the shop. They do not need a login: a staff member can be
-- linked to a team member's account, so the sales that account rings up count for commission.
-- Pay settings live apart in staff_pay so only the owner can see them; managers keep the staff
-- list and attendance. A payroll run works out a payslip for each active staff member for one
-- month from attendance and sales. Paying the run records one Salaries expense per payslip, so
-- pay shows in the reports and in the books like any other expense.

-- ---------- Expenses: how they were paid ----------

-- So the books can tell money paid in cash from money paid from the bank. Older expenses are cash.
alter table public.expenses
  add column if not exists payment_method text not null default 'cash' check (payment_method in ('cash', 'card', 'qris', 'transfer', 'other'));

-- ---------- Staff ----------

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  name text not null check (trim(name) <> ''),
  phone text not null default '',
  position text not null default '',
  -- The staff member's own login, if they have one. Sales recorded under it count for commission.
  user_id uuid references auth.users(id) on delete set null,
  joined_on date,
  active boolean not null default true,
  notes text not null default '',
  created_at timestamptz not null default now()
);

create table public.staff_pay (
  staff_id uuid primary key references public.staff(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  -- monthly: base_pay is a month's salary. daily: base_pay is paid for each day worked.
  pay_type text not null default 'monthly' check (pay_type in ('monthly', 'daily')),
  base_pay numeric(14, 2) not null default 0 check (base_pay >= 0),
  -- Paid every month on top, e.g. transport and meals.
  allowance numeric(14, 2) not null default 0 check (allowance >= 0),
  overtime_rate numeric(14, 2) not null default 0 check (overtime_rate >= 0),
  -- Monthly staff: taken off for each day absent without leave.
  absence_deduction numeric(14, 2) not null default 0 check (absence_deduction >= 0),
  commission_pct numeric(5, 2) not null default 0 check (commission_pct >= 0 and commission_pct <= 100),
  updated_at timestamptz not null default now()
);

create table public.attendance (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  staff_id uuid not null references public.staff(id) on delete cascade,
  work_date date not null,
  -- present and late are days worked; sick, permission and leave are paid days off for monthly staff.
  status text not null check (status in ('present', 'late', 'sick', 'permission', 'leave', 'absent')),
  clock_in time,
  clock_out time,
  overtime_hours numeric(5, 2) not null default 0 check (overtime_hours >= 0 and overtime_hours <= 24),
  note text not null default '',
  updated_at timestamptz not null default now(),
  unique (staff_id, work_date)
);

create index staff_store_idx on public.staff(store_id, name);
create index attendance_store_date_idx on public.attendance(store_id, work_date);

-- A staff member must belong to the store of the row pointing at it.
create or replace function public.check_staff_store()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (select 1 from public.staff where id = new.staff_id and store_id = new.store_id) then
    raise exception 'Staff member not found';
  end if;
  return new;
end;
$$;

create trigger staff_pay_store_check before insert or update on public.staff_pay for each row execute function public.check_staff_store();
create trigger attendance_store_check before insert or update on public.attendance for each row execute function public.check_staff_store();

-- ---------- Payroll ----------

create table public.payroll_runs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  -- The month paid for, YYYY-MM.
  period text not null check (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status text not null default 'draft' check (status in ('draft', 'paid')),
  paid_on date,
  payment_method text check (payment_method in ('cash', 'card', 'qris', 'transfer', 'other')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (store_id, period)
);

create table public.payslips (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.payroll_runs(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  staff_id uuid references public.staff(id) on delete set null,
  -- Kept so the payslip still reads correctly if the staff member is renamed or deleted.
  staff_name text not null,
  days_worked numeric(5, 1) not null default 0,
  paid_leave_days numeric(5, 1) not null default 0,
  days_absent numeric(5, 1) not null default 0,
  overtime_hours numeric(6, 2) not null default 0,
  -- Sales (before tax) rung up under the staff member's login in the month.
  sales_total numeric(14, 2) not null default 0,
  base numeric(14, 2) not null default 0,
  allowance numeric(14, 2) not null default 0,
  overtime numeric(14, 2) not null default 0,
  commission numeric(14, 2) not null default 0,
  bonus numeric(14, 2) not null default 0,
  deductions numeric(14, 2) not null default 0,
  net numeric(14, 2) not null default 0,
  note text not null default '',
  -- The Salaries expense recorded when the run was paid.
  expense_id uuid references public.expenses(id) on delete set null,
  check (base >= 0 and allowance >= 0 and overtime >= 0 and commission >= 0 and bonus >= 0 and deductions >= 0 and net >= 0)
);

create index payslips_run_idx on public.payslips(run_id);

alter table public.staff enable row level security;
alter table public.staff_pay enable row level security;
alter table public.attendance enable row level security;
alter table public.payroll_runs enable row level security;
alter table public.payslips enable row level security;

create policy "Managers can view staff" on public.staff for select using (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can manage staff" on public.staff for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can view attendance" on public.attendance for select using (public.store_member_role(store_id) in ('owner', 'manager'));
create policy "Managers can manage attendance" on public.attendance for all using (public.store_member_role(store_id) in ('owner', 'manager')) with check (public.store_member_role(store_id) in ('owner', 'manager'));
-- Pay is for the owner's eyes only.
create policy "Owners can manage staff pay" on public.staff_pay for all using (public.store_member_role(store_id) = 'owner') with check (public.store_member_role(store_id) = 'owner');
create policy "Owners can view payroll runs" on public.payroll_runs for select using (public.store_member_role(store_id) = 'owner');
create policy "Owners can delete unpaid payroll runs" on public.payroll_runs for delete using (public.store_member_role(store_id) = 'owner' and status = 'draft');
create policy "Owners can view payslips" on public.payslips for select using (public.store_member_role(store_id) = 'owner');

-- Saves the draft payroll for a month, replacing any draft already saved for it. Returns the run id.
-- target_slips: [{ "staff_id", "staff_name", "days_worked", "paid_leave_days", "days_absent", "overtime_hours",
--                  "sales_total", "base", "allowance", "overtime", "commission", "bonus", "deductions", "net", "note" }]
create or replace function public.save_payroll_run(target_store_id uuid, target_period text, target_slips jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  run public.payroll_runs%rowtype;
  slip jsonb;
  expected numeric;
begin
  if public.store_member_role(target_store_id) <> 'owner' then
    raise exception 'Only the owner can run payroll';
  end if;
  if target_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Choose a month';
  end if;
  if jsonb_typeof(target_slips) is distinct from 'array' or jsonb_array_length(target_slips) = 0 then
    raise exception 'There is nobody to pay';
  end if;

  select * into run from public.payroll_runs where store_id = target_store_id and period = target_period for update;
  if found and run.status = 'paid' then
    raise exception 'Payroll for % is already paid. Undo the payment first', target_period;
  end if;
  if not found then
    insert into public.payroll_runs (store_id, period, created_by) values (target_store_id, target_period, auth.uid()) returning * into run;
  end if;

  delete from public.payslips where run_id = run.id;

  for slip in select * from jsonb_array_elements(target_slips)
  loop
    if nullif(slip->>'staff_id', '') is not null and not exists (select 1 from public.staff where id = (slip->>'staff_id')::uuid and store_id = target_store_id) then
      raise exception 'A staff member on this payroll no longer exists';
    end if;
    expected := coalesce((slip->>'base')::numeric, 0) + coalesce((slip->>'allowance')::numeric, 0) + coalesce((slip->>'overtime')::numeric, 0)
      + coalesce((slip->>'commission')::numeric, 0) + coalesce((slip->>'bonus')::numeric, 0) - coalesce((slip->>'deductions')::numeric, 0);
    if abs(greatest(expected, 0) - coalesce((slip->>'net')::numeric, 0)) > 1 then
      raise exception 'Net pay for % does not add up', slip->>'staff_name';
    end if;
    insert into public.payslips (run_id, store_id, staff_id, staff_name, days_worked, paid_leave_days, days_absent, overtime_hours, sales_total,
      base, allowance, overtime, commission, bonus, deductions, net, note)
    values (run.id, target_store_id, nullif(slip->>'staff_id', '')::uuid, coalesce(slip->>'staff_name', ''),
      coalesce((slip->>'days_worked')::numeric, 0), coalesce((slip->>'paid_leave_days')::numeric, 0), coalesce((slip->>'days_absent')::numeric, 0),
      coalesce((slip->>'overtime_hours')::numeric, 0), coalesce((slip->>'sales_total')::numeric, 0),
      coalesce((slip->>'base')::numeric, 0), coalesce((slip->>'allowance')::numeric, 0), coalesce((slip->>'overtime')::numeric, 0),
      coalesce((slip->>'commission')::numeric, 0), coalesce((slip->>'bonus')::numeric, 0), coalesce((slip->>'deductions')::numeric, 0),
      coalesce((slip->>'net')::numeric, 0), coalesce(slip->>'note', ''));
  end loop;

  return run.id;
end;
$$;

-- Pays a draft run: one Salaries expense per payslip, dated the day it is paid. All or nothing.
create or replace function public.pay_payroll_run(target_store_id uuid, target_run_id uuid, target_paid_on date, target_payment_method text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  run public.payroll_runs%rowtype;
  slip public.payslips%rowtype;
  new_expense_id uuid;
begin
  if public.store_member_role(target_store_id) <> 'owner' then
    raise exception 'Only the owner can pay payroll';
  end if;
  if target_paid_on is null then
    raise exception 'Choose the day it was paid';
  end if;
  if coalesce(target_payment_method, '') not in ('cash', 'card', 'qris', 'transfer', 'other') then
    raise exception 'Choose how it was paid';
  end if;

  select * into run from public.payroll_runs where id = target_run_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Payroll not found';
  end if;
  if run.status <> 'draft' then
    raise exception 'This payroll is already paid';
  end if;

  for slip in select * from public.payslips where run_id = run.id and net > 0
  loop
    insert into public.expenses (store_id, created_by, category, description, amount, spent_on, payment_method)
    values (target_store_id, auth.uid(), 'salaries', 'Salary ' || run.period || ': ' || slip.staff_name, slip.net, target_paid_on, target_payment_method)
    returning id into new_expense_id;
    update public.payslips set expense_id = new_expense_id where id = slip.id;
  end loop;

  update public.payroll_runs set status = 'paid', paid_on = target_paid_on, payment_method = target_payment_method where id = run.id;
end;
$$;

-- Undoes a payment: deletes the Salaries expenses it made and puts the run back to draft.
create or replace function public.undo_payroll_payment(target_store_id uuid, target_run_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  run public.payroll_runs%rowtype;
begin
  if public.store_member_role(target_store_id) <> 'owner' then
    raise exception 'Only the owner can change payroll';
  end if;
  select * into run from public.payroll_runs where id = target_run_id and store_id = target_store_id for update;
  if not found then
    raise exception 'Payroll not found';
  end if;
  if run.status <> 'paid' then
    raise exception 'This payroll is not paid';
  end if;

  delete from public.expenses where id in (select expense_id from public.payslips where run_id = run.id and expense_id is not null);
  update public.payroll_runs set status = 'draft', paid_on = null, payment_method = null where id = run.id;
end;
$$;
