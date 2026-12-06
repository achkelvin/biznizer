-- Behaviour tests for the migrations. run.mjs (npm run test:migrations) runs this file after
-- every migration has been applied to a fresh database.
--
-- Each step acts as a signed-in user (role authenticated, auth.uid() set), so row level security
-- and the functions' own role checks apply exactly as they do for the app. Checks then read the
-- result as the admin. The first failed check stops the run. The steps build on each other (stock
-- and balances carry over), so add new checks at the end, or work out the numbers again.
--
-- Helpers: pg_temp.as_user(user, statement), pg_temp.value_as(user, query) for one value,
-- pg_temp.refused(label, user, statement, error pattern), pg_temp.eq(label, actual, expected).
-- Users: owner ...a1, manager ...a2, staff ...a3, outsider ...a4 (in no organization).
\set ON_ERROR_STOP on
\set VERBOSITY terse
set client_min_messages = notice;
\pset tuples_only on

-- ---------- Helpers ----------

-- Runs a statement as a user. Deferred checks (the main shop's stock) run before it returns.
create function pg_temp.as_user(uid uuid, statement text) returns void language plpgsql as $f$
begin
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
  execute statement;
  execute 'set constraints all immediate';
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
end
$f$;

-- Same, for a query that returns one value.
create function pg_temp.value_as(uid uuid, query text) returns text language plpgsql as $f$
declare
  result text;
begin
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
  execute query into result;
  execute 'set constraints all immediate';
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return result;
end
$f$;

-- The statement must fail with a message matching the pattern; nothing it did is kept.
create function pg_temp.refused(label text, uid uuid, statement text, pattern text) returns void language plpgsql as $f$
begin
  begin
    perform set_config('request.jwt.claim.sub', uid::text, true);
    execute 'set local role authenticated';
    execute statement;
    execute 'set constraints all immediate';
    raise exception 'NO_ERROR_RAISED';
  exception when others then
    if sqlerrm = 'NO_ERROR_RAISED' then
      raise exception 'FAIL %: it was allowed, expected an error like "%"', label, pattern;
    end if;
    if sqlerrm !~* pattern then
      raise exception 'FAIL %: got "%", expected an error like "%"', label, sqlerrm, pattern;
    end if;
  end;
  raise notice 'ok   % (refused: %)', label, (select regexp_replace(pattern, '\\', '', 'g'));
end
$f$;

create function pg_temp.eq(label text, actual text, expected text) returns void language plpgsql as $f$
begin
  if actual is distinct from expected then
    raise exception 'FAIL %: got %, expected %', label, coalesce(actual, 'null'), coalesce(expected, 'null');
  end if;
  raise notice 'ok   %', label;
end
$f$;

-- ---------- Test data (as the admin) ----------
-- Users: owner a1, manager a2, staff a3, and a4 who is in no organization.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000a2', 'manager@example.test'),
  ('00000000-0000-0000-0000-0000000000a3', 'staff@example.test'),
  ('00000000-0000-0000-0000-0000000000a4', 'outsider@example.test');
insert into public.organizations (id, name) values ('00000000-0000-0000-0000-0000000000b1', 'Test perfumes'), ('00000000-0000-0000-0000-0000000000b2', 'Another business');
insert into public.stores (id, organization_id, name) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', 'Test store'), ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b2', 'Other store');
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'owner'),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a2', 'manager'),
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a3', 'staff');
insert into public.products (id, store_id, name, sku, price, cost) values
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c1', 'Amber', 'A', 300000, 100000),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000c1', 'Cedar', 'B', 200000, 80000),
  ('00000000-0000-0000-0000-0000000000d9', '00000000-0000-0000-0000-0000000000c2', 'Someone else''s', 'Z', 100000, 50000);
insert into public.inventory (store_id, product_id, quantity) values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1', 20),
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', 10),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000d9', 5);
insert into public.customers (id, store_id, name) values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000c1', 'Sari'),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000c1', 'Toko Wangi');
insert into public.suppliers (id, store_id, name) values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000c1', 'Aroma supplier');
insert into public.store_settings (store_id, tax_pct, rounding_step) values ('00000000-0000-0000-0000-0000000000c1', 10, 0);
insert into public.loyalty_settings (store_id, enabled, spend_per_point, point_value) values ('00000000-0000-0000-0000-0000000000c1', true, 10000, 100);
insert into public.stamp_settings (store_id, enabled, stamps_needed, earn_per, min_spend, reward) values ('00000000-0000-0000-0000-0000000000c1', true, 3, 'item', 0, 50000);

\echo '== Sales, points and stamp cards (record_sale version 7 called the old way)'

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select open_shift(target_store_id => '00000000-0000-0000-0000-0000000000c1', target_opening_cash => 100000)$$);
-- Sale 1 with only the arguments version 4 had: 1 Amber at Rp 300.000 + 10% tax to Sari.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000501', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 330000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":300000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e1', target_discount => 0, target_points_redeemed => 0, target_note => '', target_voucher_code => null, target_voucher_discount => 0, target_tax => 30000, target_rounding => 0, target_paid => true, target_due_on => null)$$);
-- Sent twice (a retried sync): still one sale.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000501', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 330000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":300000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e1', target_tax => 30000)$$);
select pg_temp.eq('sale 1: Amber stock 20 -> 19, once', (select quantity::text from inventory where product_id = '00000000-0000-0000-0000-0000000000d1'), '19');
select pg_temp.eq('sale 1: one payment of Rp 330.000 in the open shift', (select count(*) || ' ' || round(sum(amount)) from sale_payments p join shifts s on s.id = p.shift_id where p.sale_id = '00000000-0000-0000-0000-000000000501' and s.location_id is null), '1 330000');
select pg_temp.eq('sale 1: product cost copied to the sale line', (select round(unit_cost)::text from sale_items where sale_id = '00000000-0000-0000-0000-000000000501'), '100000');
select pg_temp.eq('sale 1: Sari earns 30 points and 1 stamp', (select points || ' ' || stamps from customers where id = '00000000-0000-0000-0000-0000000000e1'), '30 1');
select pg_temp.eq('sale 1: main shop, no partner', (select coalesce(location_id::text, 'main') || ' ' || round(partner_commission) from sales where id = '00000000-0000-0000-0000-000000000501'), 'main 0');

update customers set stamps = 3 where id = '00000000-0000-0000-0000-0000000000e1';
-- Sale 2: 1 Cedar (Rp 200.000) with a full stamp card (Rp 50.000 off), tax on Rp 150.000.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000502', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 165000, target_payment_method => 'qris', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1,"unit_price":200000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e1', target_discount => 50000, target_tax => 15000, target_stamp_cards => 1, target_stamp_discount => 50000)$$);
select pg_temp.eq('sale 2: card uses 3 stamps, sale earns 1; points 30 + 15', (select stamps || ' ' || points from customers where id = '00000000-0000-0000-0000-0000000000e1'), '1 45');
select pg_temp.refused('stamp card without enough stamps', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000599', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 165000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1,"unit_price":200000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e1', target_discount => 50000, target_tax => 15000, target_stamp_cards => 1, target_stamp_discount => 50000)$$, 'only has 1 stamps');
select pg_temp.refused('a total that does not add up', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000599', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 1000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1,"unit_price":200000}]', target_tax => 20000)$$, 'does not match');
select pg_temp.refused('someone outside the business selling', '00000000-0000-0000-0000-0000000000a4', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000599', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 220000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1,"unit_price":200000}]', target_tax => 20000)$$, 'not a member');
select pg_temp.eq('outsider sees no products', pg_temp.value_as('00000000-0000-0000-0000-0000000000a4', 'select count(*)::text from products'), '0');

\echo '== Partners and commission'

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into partners (id, store_id, name, commission_kind, commission_value) values ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-0000000000c1', 'Salon Ayu', 'percent', 10), ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-0000000000c1', 'Dina', 'fixed', 25000)$$);
select pg_temp.refused('staff adding a partner', '00000000-0000-0000-0000-0000000000a3', $$insert into partners (store_id, name) values ('00000000-0000-0000-0000-0000000000c1', 'Sneaky')$$, 'row-level security');
select pg_temp.eq('staff can see partners for the POS', pg_temp.value_as('00000000-0000-0000-0000-0000000000a3', 'select count(*)::text from partners'), '2');
-- Sale 3: 2 Cedar with Salon Ayu (10% of Rp 400.000 before tax).
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000503', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 440000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":2,"unit_price":200000}]', target_tax => 40000, target_partner_id => '00000000-0000-0000-0000-000000000101')$$);
-- Sale 4: 1 Amber with Dina (Rp 25.000 per sale).
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000504', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 330000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":300000}]', target_tax => 30000, target_partner_id => '00000000-0000-0000-0000-000000000102')$$);
select pg_temp.eq('commission: 10% of 400.000 and a fixed 25.000', (select string_agg(round(partner_commission)::text, ' ' order by id) from sales where id in ('00000000-0000-0000-0000-000000000503', '00000000-0000-0000-0000-000000000504')), '40000 25000');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select pay_partner(target_store_id => '00000000-0000-0000-0000-0000000000c1', target_partner_id => '00000000-0000-0000-0000-000000000101', target_amount => 30000, target_payment_method => 'transfer', target_paid_on => current_date, target_note => 'November')$$);
select pg_temp.eq('paying 30.000 records a Partner commissions expense', (select category || ' ' || round(amount) || ' ' || payment_method from expenses), 'commissions 30000 transfer');
select pg_temp.refused('paying more than is owed', '00000000-0000-0000-0000-0000000000a2', $$select pay_partner(target_store_id => '00000000-0000-0000-0000-0000000000c1', target_partner_id => '00000000-0000-0000-0000-000000000101', target_amount => 20000, target_payment_method => 'cash')$$, '10000 still owed');
select pg_temp.refused('staff paying a partner', '00000000-0000-0000-0000-0000000000a3', $$select pay_partner(target_store_id => '00000000-0000-0000-0000-0000000000c1', target_partner_id => '00000000-0000-0000-0000-000000000101', target_amount => 1000, target_payment_method => 'cash')$$, 'Only managers');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select undo_partner_payout('00000000-0000-0000-0000-0000000000c1', (select id from partner_payouts limit 1))$$);
select pg_temp.eq('undo removes the payout and its expense', (select (select count(*) from partner_payouts) || ' ' || (select count(*) from expenses)), '0 0');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update partners set active = false where id = '00000000-0000-0000-0000-000000000102'$$);
select pg_temp.refused('a sale with a switched-off partner', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000599', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 330000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":300000}]', target_tax => 30000, target_partner_id => '00000000-0000-0000-0000-000000000102')$$, 'switched off');
select pg_temp.refused('deleting a partner who has sales', '00000000-0000-0000-0000-0000000000a2', $$delete from partners where id = '00000000-0000-0000-0000-000000000101'$$, 'foreign key');
select pg_temp.eq('stock after sales 1-4: Amber 18, Cedar 7', (select string_agg(quantity::text, ' ' order by product_id) from inventory where store_id = '00000000-0000-0000-0000-0000000000c1'), '18 7');

\echo '== Consignment out (our goods at a partner shop)'

select pg_temp.eq('leave 4 Amber + 2 Cedar with Toko Wangi', pg_temp.value_as('00000000-0000-0000-0000-0000000000a2', $$select create_consignment('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000201', 'out', '00000000-0000-0000-0000-0000000000e2', current_date, 'Kemang', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":4,"unit_price":250000},{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":2,"unit_price":150000}]')$$), 'KON-0001');
select pg_temp.eq('sent twice: same reference', pg_temp.value_as('00000000-0000-0000-0000-0000000000a2', $$select create_consignment('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000201', 'out', '00000000-0000-0000-0000-0000000000e2', current_date, 'Kemang', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":4,"unit_price":250000}]')$$), 'KON-0001');
select pg_temp.eq('shelf stock goes down once: Amber 14, Cedar 5', (select string_agg(quantity::text, ' ' order by product_id) from inventory where store_id = '00000000-0000-0000-0000-0000000000c1'), '14 5');
select pg_temp.refused('staff recording consignment', '00000000-0000-0000-0000-0000000000a3', $$select create_consignment('00000000-0000-0000-0000-0000000000c1', gen_random_uuid(), 'out', '00000000-0000-0000-0000-0000000000e2', current_date, '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":1}]')$$, 'Only managers');
select pg_temp.eq('staff cannot see consignments', pg_temp.value_as('00000000-0000-0000-0000-0000000000a3', 'select count(*)::text from consignments'), '0');
-- Sale 5: Toko Wangi pays later for 3 Amber + 1 Cedar at the agreed prices.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000505', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 990000, target_payment_method => 'transfer', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":3,"unit_price":250000},{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1,"unit_price":150000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e2', target_tax => 90000, target_paid => false, target_due_on => current_date + 7, target_consignment_id => '00000000-0000-0000-0000-000000000201')$$);
select pg_temp.eq('consignment sale does not lower the shelf again', (select string_agg(quantity::text, ' ' order by product_id) from inventory where store_id = '00000000-0000-0000-0000-0000000000c1'), '14 5');
select pg_temp.eq('lines count 3 Amber and 1 Cedar sold', (select string_agg(sold::text, ' ' order by product_id) from consignment_lines where consignment_id = '00000000-0000-0000-0000-000000000201'), '3 1');
select pg_temp.eq('the shop earns no points or stamps', (select points || ' ' || stamps from customers where id = '00000000-0000-0000-0000-0000000000e2'), '0 0');
select pg_temp.eq('the sale is owed in full', (select round(total - paid_amount)::text from sales where id = '00000000-0000-0000-0000-000000000505'), '990000');
select pg_temp.refused('selling more than the partner holds', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000598', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 550000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":2,"unit_price":250000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e2', target_tax => 50000, target_consignment_id => '00000000-0000-0000-0000-000000000201')$$, 'More than the partner still holds');
select pg_temp.refused('a consignment sale to someone else', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000598', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 275000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":250000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e1', target_tax => 25000, target_consignment_id => '00000000-0000-0000-0000-000000000201')$$, 'customer holding the goods');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select return_consignment('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000201', (select jsonb_agg(jsonb_build_object('line_id', id, 'quantity', 1)) from consignment_lines where consignment_id = '00000000-0000-0000-0000-000000000201'))$$);
select pg_temp.eq('the unsold 1 + 1 come back: Amber 15, Cedar 6', (select string_agg(quantity::text, ' ' order by product_id) from inventory where store_id = '00000000-0000-0000-0000-0000000000c1'), '15 6');
select pg_temp.eq('everything sold or back: settled', (select (closed_at is not null)::text from consignments where id = '00000000-0000-0000-0000-000000000201'), 'true');
select pg_temp.refused('deleting a consignment with sales', '00000000-0000-0000-0000-0000000000a2', $$select delete_consignment('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000201')$$, 'can no longer be deleted');

\echo '== Consignment in (a supplier''s goods with us)'

select pg_temp.eq('5 Cedar from the supplier at Rp 100.000', pg_temp.value_as('00000000-0000-0000-0000-0000000000a2', $$select create_consignment('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000202', 'in', '00000000-0000-0000-0000-0000000000f1', current_date, '', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":5,"unit_price":100000}]')$$), 'KON-0002');
select pg_temp.eq('Cedar stock 6 -> 11, cost averaged (6 x 80.000 + 5 x 100.000) / 11', (select i.quantity || ' ' || p.cost from inventory i join products p on p.id = i.product_id where i.product_id = '00000000-0000-0000-0000-0000000000d2'), '11 89090.91');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select record_consignment_sold('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000202', (select jsonb_agg(jsonb_build_object('line_id', id, 'quantity', 2)) from consignment_lines where consignment_id = '00000000-0000-0000-0000-000000000202'))$$);
select pg_temp.eq('2 sold make one Rp 200.000 bill to the supplier', (select count(*) || ' ' || round(sum(amount)) || ' ' || bool_and(supplier_id = '00000000-0000-0000-0000-0000000000f1') from payables where consignment_id = '00000000-0000-0000-0000-000000000202'), '1 200000 true');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select pay_payable('00000000-0000-0000-0000-0000000000c1', (select id from payables where consignment_id = '00000000-0000-0000-0000-000000000202'), 200000, 'transfer')$$);
select pg_temp.eq('the bill can be paid', (select round(paid_amount)::text from payables where consignment_id = '00000000-0000-0000-0000-000000000202'), '200000');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select return_consignment('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000202', (select jsonb_agg(jsonb_build_object('line_id', id, 'quantity', 3)) from consignment_lines where consignment_id = '00000000-0000-0000-0000-000000000202'))$$);
select pg_temp.eq('the other 3 go back: Cedar 8, settled', (select quantity || ' ' || (select (closed_at is not null)::text from consignments where id = '00000000-0000-0000-0000-000000000202') from inventory where product_id = '00000000-0000-0000-0000-0000000000d2'), '8 true');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select create_consignment('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000203', 'out', '00000000-0000-0000-0000-0000000000e2', current_date, 'mistake', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":2,"unit_price":250000}]')$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select delete_consignment('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000203')$$);
select pg_temp.eq('a mistaken consignment is deleted and stock put back', (select quantity || ' ' || (select count(*) from consignments where id = '00000000-0000-0000-0000-000000000203') from inventory where product_id = '00000000-0000-0000-0000-0000000000d1'), '15 0');

\echo '== Branches, warehouses and transfers'

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into locations (id, store_id, name, kind) values ('00000000-0000-0000-0000-000000000301', '00000000-0000-0000-0000-0000000000c1', 'Kemang', 'branch'), ('00000000-0000-0000-0000-000000000302', '00000000-0000-0000-0000-0000000000c1', 'Gudang', 'warehouse')$$);
select pg_temp.refused('staff adding a location', '00000000-0000-0000-0000-0000000000a3', $$insert into locations (store_id, name) values ('00000000-0000-0000-0000-0000000000c1', 'Sneaky')$$, 'row-level security');
select pg_temp.refused('two locations with the same name', '00000000-0000-0000-0000-0000000000a2', $$insert into locations (store_id, name) values ('00000000-0000-0000-0000-0000000000c1', 'Kemang')$$, 'duplicate key');
select pg_temp.eq('main -> Kemang: 5 Amber + 3 Cedar', pg_temp.value_as('00000000-0000-0000-0000-0000000000a2', $$select transfer_stock('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000401', null, '00000000-0000-0000-0000-000000000301', current_date, '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":5},{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":3}]')$$), 'TRF-0001');
select pg_temp.eq('sent twice: same reference', pg_temp.value_as('00000000-0000-0000-0000-0000000000a2', $$select transfer_stock('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000401', null, '00000000-0000-0000-0000-000000000301', current_date, '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":5}]')$$), 'TRF-0001');
select pg_temp.eq('Kemang holds 5 Amber + 3 Cedar', (select string_agg(quantity::text, ' ' order by product_id) from location_stock where location_id = '00000000-0000-0000-0000-000000000301'), '5 3');
select pg_temp.eq('totals unchanged (15, 8); main shop has 10 Amber, 5 Cedar', (select string_agg(i.quantity || '/' || main_stock(i.store_id, i.product_id), ' ' order by i.product_id) from inventory i where i.store_id = '00000000-0000-0000-0000-0000000000c1'), '15/10 8/5');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select transfer_stock('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000402', null, '00000000-0000-0000-0000-000000000302', current_date, '', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":2}]')$$);
select pg_temp.eq('main -> warehouse 2 Cedar: main shop Cedar 3', (select main_stock('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2')::text), '3');
select pg_temp.refused('moving more than the main shop has', '00000000-0000-0000-0000-0000000000a2', $$select transfer_stock('00000000-0000-0000-0000-0000000000c1', gen_random_uuid(), null, '00000000-0000-0000-0000-000000000301', current_date, '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":20}]')$$, 'Not enough Amber at the main shop');
select pg_temp.refused('moving to the same place', '00000000-0000-0000-0000-0000000000a2', $$select transfer_stock('00000000-0000-0000-0000-0000000000c1', gen_random_uuid(), '00000000-0000-0000-0000-000000000301', '00000000-0000-0000-0000-000000000301', current_date, '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]')$$, 'two different places');
select pg_temp.refused('staff moving stock', '00000000-0000-0000-0000-0000000000a3', $$select transfer_stock('00000000-0000-0000-0000-0000000000c1', gen_random_uuid(), null, '00000000-0000-0000-0000-000000000301', current_date, '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]')$$, 'Only managers');
select pg_temp.eq('staff cannot see transfers but can see stock per place', pg_temp.value_as('00000000-0000-0000-0000-0000000000a3', 'select (select count(*) from stock_transfers) || '' '' || (select count(*) from location_stock)'), '0 3');

-- Shifts per shop: the main shop's is open since sale 1; Kemang opens its own.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select open_shift('00000000-0000-0000-0000-0000000000c1', 50000, '00000000-0000-0000-0000-000000000301')$$);
select pg_temp.refused('a second open shift at Kemang', '00000000-0000-0000-0000-0000000000a3', $$select open_shift('00000000-0000-0000-0000-0000000000c1', 0, '00000000-0000-0000-0000-000000000301')$$, 'already open here');
select pg_temp.refused('a shift at the warehouse', '00000000-0000-0000-0000-0000000000a3', $$select open_shift('00000000-0000-0000-0000-0000000000c1', 0, '00000000-0000-0000-0000-000000000302')$$, 'warehouse');
-- Sale 7 at Kemang: 2 Amber.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000507', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 660000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":2,"unit_price":300000}]', target_tax => 60000, target_location_id => '00000000-0000-0000-0000-000000000301')$$);
select pg_temp.eq('Kemang sale: Kemang Amber 3, total 13, main shop still 10', (select (select quantity from location_stock where location_id = '00000000-0000-0000-0000-000000000301' and product_id = '00000000-0000-0000-0000-0000000000d1') || ' ' || quantity || ' ' || main_stock(store_id, product_id) from inventory where product_id = '00000000-0000-0000-0000-0000000000d1'), '3 13 10');
select pg_temp.eq('Kemang sale goes to Kemang''s shift', (select (s.location_id = '00000000-0000-0000-0000-000000000301')::text from sales x join shifts s on s.id = x.shift_id where x.id = '00000000-0000-0000-0000-000000000507'), 'true');
select pg_temp.refused('selling at the warehouse', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000597', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 330000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":300000}]', target_tax => 30000, target_location_id => '00000000-0000-0000-0000-000000000302')$$, 'is a warehouse');
select pg_temp.refused('selling at the main shop what is at Kemang (12 of 13, main has 10)', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000597', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 3960000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":12,"unit_price":300000}]', target_tax => 360000)$$, 'Not enough Amber at the main shop');
select pg_temp.refused('selling more than Kemang has', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000597', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 1320000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":4,"unit_price":300000}]', target_tax => 120000, target_location_id => '00000000-0000-0000-0000-000000000301')$$, 'Not enough Amber at Kemang');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale_payment('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000505', 500000, 'cash', '00000000-0000-0000-0000-000000000301')$$);
select pg_temp.eq('a payment taken at Kemang goes to Kemang''s shift', (select count(*)::text from sale_payments p join shifts s on s.id = p.shift_id where p.sale_id = '00000000-0000-0000-0000-000000000505' and s.location_id = '00000000-0000-0000-0000-000000000301'), '1');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select close_shift('00000000-0000-0000-0000-0000000000c1', 1210000, 'ok', '00000000-0000-0000-0000-000000000301')$$);
select pg_temp.eq('Kemang closes at 50.000 + 660.000 + 500.000; main shop still open', (select (select round(expected_cash)::text from shifts where location_id = '00000000-0000-0000-0000-000000000301') || ' ' || (select count(*) from shifts where location_id is null and closed_at is null)), '1210000 1');

-- Stock changes at a place.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select adjust_inventory('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', -1, 'damaged_goods', 'broken', '00000000-0000-0000-0000-000000000302')$$);
select pg_temp.eq('1 broken Cedar at the warehouse: warehouse 1, total 7, logged there', (select (select quantity from location_stock where location_id = '00000000-0000-0000-0000-000000000302') || ' ' || quantity || ' ' || (select count(*) from inventory_movements where location_id = '00000000-0000-0000-0000-000000000302') from inventory where product_id = '00000000-0000-0000-0000-0000000000d2'), '1 7 1');
select pg_temp.refused('taking more than the warehouse has', '00000000-0000-0000-0000-0000000000a2', $$select adjust_inventory('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', -5, 'damaged_goods', null, '00000000-0000-0000-0000-000000000302')$$, 'below zero');
select pg_temp.refused('taking from the main shop what is elsewhere', '00000000-0000-0000-0000-0000000000a2', $$select adjust_inventory('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', -4, 'damaged_goods')$$, 'Not enough Cedar at the main shop');

-- Stock counts of one place.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select start_stock_count('00000000-0000-0000-0000-0000000000c1', 'Kemang count', true, false, '00000000-0000-0000-0000-000000000301')$$);
select pg_temp.refused('counting materials at a branch', '00000000-0000-0000-0000-0000000000a2', $$select start_stock_count('00000000-0000-0000-0000-0000000000c1', 'x', true, true, '00000000-0000-0000-0000-000000000301')$$, 'Materials are kept at the main shop');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select save_stock_count('00000000-0000-0000-0000-0000000000c1', (select id from stock_counts where name = 'Kemang count'), (select jsonb_agg(jsonb_build_object('line_id', l.id, 'counted', 2)) from stock_count_lines l join stock_counts c on c.id = l.stock_count_id where c.name = 'Kemang count' and l.product_id = '00000000-0000-0000-0000-0000000000d1'))$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select complete_stock_count('00000000-0000-0000-0000-0000000000c1', (select id from stock_counts where name = 'Kemang count'))$$);
select pg_temp.eq('Kemang counted 2 Amber of 3: Kemang 2, total 12, main still 10, system 3 kept', (select (select quantity from location_stock where location_id = '00000000-0000-0000-0000-000000000301' and product_id = '00000000-0000-0000-0000-0000000000d1') || ' ' || quantity || ' ' || main_stock(store_id, product_id) || ' ' || (select round(system_qty) from stock_count_lines where product_id = '00000000-0000-0000-0000-0000000000d1' and counted is not null) from inventory where product_id = '00000000-0000-0000-0000-0000000000d1'), '2 12 10 3');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select start_stock_count('00000000-0000-0000-0000-0000000000c1', 'Main count', true, false)$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select save_stock_count('00000000-0000-0000-0000-0000000000c1', (select id from stock_counts where name = 'Main count'), (select jsonb_agg(jsonb_build_object('line_id', l.id, 'counted', 5)) from stock_count_lines l join stock_counts c on c.id = l.stock_count_id where c.name = 'Main count' and l.product_id = '00000000-0000-0000-0000-0000000000d2'))$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select complete_stock_count('00000000-0000-0000-0000-0000000000c1', (select id from stock_counts where name = 'Main count'))$$);
select pg_temp.eq('main shop counted 5 Cedar of 3: total 9, main 5, branches untouched', (select quantity || ' ' || main_stock(store_id, product_id) || ' ' || (select string_agg(quantity::text, ',' order by location_id) from location_stock where product_id = '00000000-0000-0000-0000-0000000000d2') from inventory where product_id = '00000000-0000-0000-0000-0000000000d2'), '9 5 3,1');

-- Taking transfers back, and deleting locations.
select pg_temp.refused('undoing a transfer after its goods sold', '00000000-0000-0000-0000-0000000000a2', $$select undo_stock_transfer('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000401')$$, 'sold or moved at Kemang');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select transfer_stock('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000403', '00000000-0000-0000-0000-000000000301', null, current_date, 'back', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]')$$);
select pg_temp.eq('Kemang -> main 1 Cedar: Kemang 2, main 6', (select (select quantity from location_stock where location_id = '00000000-0000-0000-0000-000000000301' and product_id = '00000000-0000-0000-0000-0000000000d2') || ' ' || main_stock('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2')), '2 6');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select undo_stock_transfer('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000403')$$);
select pg_temp.eq('undone: Kemang 3, main 5, transfer gone', (select (select quantity from location_stock where location_id = '00000000-0000-0000-0000-000000000301' and product_id = '00000000-0000-0000-0000-0000000000d2') || ' ' || main_stock('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2') || ' ' || (select count(*) from stock_transfers where id = '00000000-0000-0000-0000-000000000403')), '3 5 0');
select pg_temp.refused('deleting a location that holds stock', '00000000-0000-0000-0000-0000000000a2', $$select delete_location('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000301')$$, 'Move the stock at Kemang');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select adjust_inventory('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', -1, 'damaged_goods', null, '00000000-0000-0000-0000-000000000302')$$);
select pg_temp.refused('deleting an empty location with history', '00000000-0000-0000-0000-0000000000a2', $$select delete_location('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000302')$$, 'has a history');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into locations (id, store_id, name) values ('00000000-0000-0000-0000-000000000303', '00000000-0000-0000-0000-0000000000c1', 'Spare')$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select delete_location('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000303')$$);
select pg_temp.eq('an unused location can be deleted', (select count(*)::text from locations), '2');

\echo '== Earlier features that call record_sale or were never run'

-- An invoice is issued through record_sale with 15 positional arguments.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select save_invoice('00000000-0000-0000-0000-0000000000c1', null, 'invoice', '00000000-0000-0000-0000-0000000000e1', current_date, current_date + 14, 'fixed', 0, 'Thank you', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":300000}]')$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select issue_invoice('00000000-0000-0000-0000-0000000000c1', (select id from invoices where kind = 'invoice' and notes = 'Thank you'))$$);
select pg_temp.eq('issued invoice: pay-later sale of 330.000 at the main shop, Amber 11 (main 9)', (select i.status || ' ' || round(s.total) || ' ' || round(s.total - s.paid_amount) || ' ' || coalesce(s.location_id::text, 'main') || ' ' || (select quantity || '/' || main_stock(store_id, product_id) from inventory where product_id = '00000000-0000-0000-0000-0000000000d1') from invoices i join sales s on s.id = i.sale_id where i.notes = 'Thank you'), 'issued 330000 330000 main 11/9');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select save_journal_entry('00000000-0000-0000-0000-0000000000c1', current_date, 'Commission paid in cash', 'manual', '[{"account":"expense_commissions","debit":1000,"credit":0,"note":""},{"account":"cash","debit":0,"credit":1000,"note":""}]')$$);
select pg_temp.eq('a journal entry can use the new Partner commissions account', (select count(*)::text from journal_lines where account = 'expense_commissions'), '1');
select pg_temp.refused('a manager writing journal entries', '00000000-0000-0000-0000-0000000000a2', $$select save_journal_entry('00000000-0000-0000-0000-0000000000c1', current_date, 'x', 'manual', '[{"account":"cash","debit":1,"credit":0,"note":""},{"account":"capital","debit":0,"credit":1,"note":""}]')$$, 'owner');
select pg_temp.refused('an entry that does not balance', '00000000-0000-0000-0000-0000000000a1', $$select save_journal_entry('00000000-0000-0000-0000-0000000000c1', current_date, 'x', 'manual', '[{"account":"cash","debit":2,"credit":0,"note":""},{"account":"capital","debit":0,"credit":1,"note":""}]')$$, 'balance|equal');

insert into staff (id, store_id, name) values ('00000000-0000-0000-0000-000000000701', '00000000-0000-0000-0000-0000000000c1', 'Dewi');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select save_payroll_run('00000000-0000-0000-0000-0000000000c1', '2026-11', '[{"staff_id":"00000000-0000-0000-0000-000000000701","staff_name":"Dewi","days_worked":20,"paid_leave_days":0,"days_absent":0,"overtime_hours":0,"sales_total":0,"base":3000000,"allowance":0,"overtime":0,"commission":0,"bonus":0,"deductions":0,"net":3000000,"note":""}]')$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select pay_payroll_run('00000000-0000-0000-0000-0000000000c1', (select id from payroll_runs where period = '2026-11'), current_date, 'transfer')$$);
select pg_temp.eq('paid payroll becomes a Salaries expense', (select category || ' ' || round(amount) || ' ' || payment_method from expenses where category = 'salaries'), 'salaries 3000000 transfer');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select undo_payroll_payment('00000000-0000-0000-0000-0000000000c1', (select id from payroll_runs where period = '2026-11'))$$);
select pg_temp.eq('undoing payroll removes the expense', (select count(*)::text from expenses where category = 'salaries'), '0');

insert into materials (id, store_id, name, unit) values ('00000000-0000-0000-0000-000000000801', '00000000-0000-0000-0000-0000000000c1', 'Alcohol', 'ml');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select record_material_movement('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000801', 1000, 'purchase', 150, '00000000-0000-0000-0000-0000000000f1', 'PO-1')$$);
select pg_temp.eq('buying 1.000 ml at Rp 150', (select round(stock) || ' ' || round(avg_cost) from materials where id = '00000000-0000-0000-0000-000000000801'), '1000 150');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, name, kind, value) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1', 'Payday', 'percent', 20)$$);
select pg_temp.refused('a promo on another business''s product', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, name, kind, value) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d9', 'x', 'percent', 10)$$, 'not found|same store|product');
select pg_temp.refused('a promo over 100%', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, name, kind, value) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1', 'x', 'percent', 150)$$, 'check constraint');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into price_levels (id, store_id, name) values ('00000000-0000-0000-0000-000000000901', '00000000-0000-0000-0000-0000000000c1', 'Reseller')$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select set_level_prices('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000901', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","price":250000}]')$$);
select pg_temp.eq('a price list keeps its price', (select round(price)::text from product_prices where price_level_id = '00000000-0000-0000-0000-000000000901'), '250000');

\echo '== Points, a voucher and rounding together'

update store_settings set rounding_step = 1000 where store_id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into vouchers (store_id, code, kind, value) values ('00000000-0000-0000-0000-0000000000c1', 'HEMAT10', 'percent', 10), ('00000000-0000-0000-0000-0000000000c1', 'OLD', 'fixed', 5000)$$);
update vouchers set expires_on = current_date - 1 where code = 'OLD';
-- 1 Amber 300.000 - voucher 10% (30.000) - 45 points (4.500) = 265.500; tax 26.550; 292.050 rounded to 292.000.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000511', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 292000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":300000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e1', target_discount => 34500, target_points_redeemed => 45, target_voucher_code => 'hemat10', target_voucher_discount => 30000, target_tax => 26550, target_rounding => -50)$$);
-- Sari had 75 points and 2 stamps: 45 + 30 from the invoice issued to her above.
select pg_temp.eq('points 75 - 45 + 26 earned on 265.450; stamps 2 + 1', (select points || ' ' || stamps from customers where id = '00000000-0000-0000-0000-0000000000e1'), '56 3');
-- The code matched case-insensitively; it is stored as sent (the app always sends the voucher's own code).
select pg_temp.eq('sale keeps the voucher, points value and rounding', (select voucher_code || ' ' || round(voucher_discount) || ' ' || round(points_discount) || ' ' || round(rounding) from sales where id = '00000000-0000-0000-0000-000000000511'), 'hemat10 30000 4500 -50');
select pg_temp.refused('an expired voucher', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000596', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 325000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":300000}]', target_discount => 5000, target_voucher_code => 'OLD', target_voucher_discount => 5000, target_tax => 29500, target_rounding => 500)$$, 'not valid');
select pg_temp.refused('spending more points than the customer has', '00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000596', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 319000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1,"unit_price":300000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e1', target_discount => 10000, target_points_redeemed => 100, target_tax => 29000, target_rounding => 0)$$, 'only has 56 points');
update store_settings set rounding_step = 0 where store_id = '00000000-0000-0000-0000-0000000000c1';

\echo '== Materials: counting them at the main shop, and finishing a production batch'

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select start_stock_count('00000000-0000-0000-0000-0000000000c1', 'Materials count', false, true)$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select save_stock_count('00000000-0000-0000-0000-0000000000c1', (select id from stock_counts where name = 'Materials count'), (select jsonb_agg(jsonb_build_object('line_id', l.id, 'counted', 900)) from stock_count_lines l join stock_counts c on c.id = l.stock_count_id where c.name = 'Materials count'))$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select complete_stock_count('00000000-0000-0000-0000-0000000000c1', (select id from stock_counts where name = 'Materials count'))$$);
select pg_temp.eq('alcohol counted 900 of 1.000: stock 900, -100 logged', (select round(stock) || ' ' || (select round(quantity_delta) from material_movements where reason = 'adjustment') from materials where id = '00000000-0000-0000-0000-000000000801'), '900 -100');

insert into production_batches (store_id, created_by, name, inputs, materials, costs, total_units, total_cost)
values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000a1', 'Batch 1', '{}', '{}', '{}', 4, 240000);
-- Uses 300 ml of alcohol; 4 Cedar at Rp 60.000 each go to the main shop. adjust_inventory is
-- called with 5 arguments here, which must still reach version 2 (6 arguments, last one default).
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select complete_production_batch('00000000-0000-0000-0000-0000000000c1', (select id from production_batches where name = 'Batch 1'), '[{"material_id":"00000000-0000-0000-0000-000000000801","quantity":300}]', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":4,"unit_cost":60000}]')$$);
select pg_temp.eq('batch: alcohol 600, Cedar 8 -> 12 (main 5 -> 9), cost (8 x 89.090,91 + 4 x 60.000) / 12', (select (select round(stock) from materials where id = '00000000-0000-0000-0000-000000000801') || ' ' || i.quantity || ' ' || main_stock(i.store_id, i.product_id) || ' ' || p.cost || ' ' || (select status from production_batches where name = 'Batch 1') from inventory i join products p on p.id = i.product_id where i.product_id = '00000000-0000-0000-0000-0000000000d2'), '600 12 9 79393.94 completed');

\echo '== Fixed assets (the books work out depreciation; the table only holds the register)'

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$insert into fixed_assets (store_id, name, category, acquired_on, cost, residual_value, useful_life_months, method, paid_from) values ('00000000-0000-0000-0000-0000000000c1', 'Filling machine', 'equipment', '2026-01-15', 4800000, 0, 48, 'straight_line', 'bank')$$);
select pg_temp.eq('the owner adds an asset; who added it is kept', (select name || ' ' || round(cost) || ' ' || (created_by = '00000000-0000-0000-0000-0000000000a1') from fixed_assets), 'Filling machine 4800000 true');
select pg_temp.refused('a manager adding an asset', '00000000-0000-0000-0000-0000000000a2', $$insert into fixed_assets (store_id, name, acquired_on, cost, useful_life_months) values ('00000000-0000-0000-0000-0000000000c1', 'x', current_date, 100, 12)$$, 'row-level security');
select pg_temp.eq('staff and managers cannot see assets', pg_temp.value_as('00000000-0000-0000-0000-0000000000a2', 'select count(*)::text from fixed_assets'), '0');
select pg_temp.refused('a residual value as big as the cost', '00000000-0000-0000-0000-0000000000a1', $$insert into fixed_assets (store_id, name, acquired_on, cost, residual_value, useful_life_months) values ('00000000-0000-0000-0000-0000000000c1', 'x', current_date, 100, 100, 12)$$, 'check constraint');
select pg_temp.refused('a useful life of 0 months', '00000000-0000-0000-0000-0000000000a1', $$insert into fixed_assets (store_id, name, acquired_on, cost, useful_life_months) values ('00000000-0000-0000-0000-0000000000c1', 'x', current_date, 100, 0)$$, 'check constraint');
select pg_temp.refused('sold before it was bought', '00000000-0000-0000-0000-0000000000a1', $$update fixed_assets set disposed_on = '2025-12-31' where name = 'Filling machine'$$, 'check constraint');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$update fixed_assets set disposed_on = '2026-11-20', disposal_amount = 2500000, disposal_to = 'cash' where name = 'Filling machine'$$);
select pg_temp.eq('the owner records the sale', (select disposed_on || ' ' || round(disposal_amount) || ' ' || disposal_to from fixed_assets), '2026-11-20 2500000 cash');

\echo '== Online store: what a visitor (not signed in) can see and do'

-- A visitor is the anon role with no user id, like someone opening the shop's link.
create function pg_temp.visitor_value(query text) returns text language plpgsql as $f$
declare
  result text;
begin
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  execute query into result;
  execute 'reset role';
  return result;
end
$f$;

create function pg_temp.visitor_refused(label text, statement text, pattern text) returns void language plpgsql as $f$
begin
  begin
    perform set_config('request.jwt.claim.sub', '', true);
    execute 'set local role anon';
    execute statement;
    raise exception 'NO_ERROR_RAISED';
  exception when others then
    if sqlerrm = 'NO_ERROR_RAISED' then
      raise exception 'FAIL %: it was allowed, expected an error like "%"', label, pattern;
    end if;
    if sqlerrm !~* pattern then
      raise exception 'FAIL %: got "%", expected an error like "%"', label, sqlerrm, pattern;
    end if;
  end;
  raise notice 'ok   % (refused: %)', label, pattern;
end
$f$;

select pg_temp.eq('phone numbers written three ways become one', (select string_agg(normalize_phone(raw), ' ') from unnest(array['0812-3456-7890', '+62 812 3456 7890', '812 3456 7890']) raw), '6281234567890 6281234567890 6281234567890');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into online_store_settings (store_id, enabled, slug, display_name, whatsapp, instructions) values ('00000000-0000-0000-0000-0000000000c1', true, 'vinoux', 'Vinoux', '0812 1111 2222', 'Transfer to BCA 123')$$);
select pg_temp.refused('an address with spaces and capitals', '00000000-0000-0000-0000-0000000000a2', $$update online_store_settings set slug = 'Vinoux Shop!'$$, 'check constraint');
select pg_temp.refused('staff changing the online store', '00000000-0000-0000-0000-0000000000a3', $$insert into online_store_settings (store_id, slug) values ('00000000-0000-0000-0000-0000000000c2', 'sneaky')$$, 'row-level security');
-- Stock now: Amber 10 in all, 8 at the main shop; Cedar 12, 9 at the main shop. Amber has the 20% Payday promo.
select pg_temp.eq('the storefront lists both products, Amber at its promo price', pg_temp.visitor_value($$select string_agg((p->>'name') || ' ' || round((p->>'unit_price')::numeric) || ' ' || (p->>'promo_name') || ' ' || (p->>'available'), ', ') from jsonb_array_elements(get_storefront('vinoux')->'products') p$$), 'Amber 240000 Payday 8, Cedar 200000  9');
select pg_temp.eq('the shop''s name and tax come along', pg_temp.visitor_value($$select (get_storefront(' Vinoux ')->>'name') || ' ' || (get_storefront('vinoux')->>'tax_pct')$$), 'Vinoux 10.00');
select pg_temp.eq('an address no shop has: nothing', pg_temp.visitor_value($$select coalesce(get_storefront('nobody')::text, 'none')$$), 'none');
select pg_temp.eq('a visitor sees no products, orders or customers directly', pg_temp.visitor_value($$select (select count(*) from products) || ' ' || (select count(*) from online_orders) || ' ' || (select count(*) from customers)$$), '0 0 0');

select pg_temp.eq('a visitor orders 2 Amber + 1 Cedar for pickup', pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a01', 'Rina', '0812-3456-7890', 'pickup', '', 'Gift wrap please', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":2},{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]')$$), 'WEB-0001');
select pg_temp.eq('sent twice: one order', pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a01', 'Rina', '0812-3456-7890', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":2}]')$$) || ' ' || (select count(*) from online_orders), 'WEB-0001 1');
select pg_temp.eq('prices are the shop''s (2 x 240.000 + 200.000), the phone is stored with 62', (select round(items_total) || ' ' || customer_phone || ' ' || status from online_orders where number = 'WEB-0001'), '680000 6281234567890 new');
select pg_temp.visitor_refused('ordering more than the main shop has', $$select place_online_order('vinoux', gen_random_uuid(), 'Rina', '081234567890', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":9}]')$$, 'Only 8 of Amber left');
select pg_temp.visitor_refused('delivery without an address', $$select place_online_order('vinoux', gen_random_uuid(), 'Rina', '081234567890', 'delivery', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]')$$, 'delivery address');
select pg_temp.visitor_refused('a phone number too short', $$select place_online_order('vinoux', gen_random_uuid(), 'Rina', '123', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]')$$, 'WhatsApp number');
select pg_temp.visitor_refused('an empty basket', $$select place_online_order('vinoux', gen_random_uuid(), 'Rina', '081234567890', 'pickup', '', '', '[]')$$, 'basket is empty');
select pg_temp.visitor_refused('another business''s product', $$select place_online_order('vinoux', gen_random_uuid(), 'Rina', '081234567890', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d9","quantity":1}]')$$, 'no longer sold online');
select pg_temp.eq('the visitor can read their order, without the phone being sent back', pg_temp.visitor_value($$select (o->>'number') || ' ' || (o->>'status') || ' ' || jsonb_array_length(o->'items') || ' ' || (o ? 'customer_phone') from get_online_order('00000000-0000-0000-0000-000000000a01') o$$), 'WEB-0001 new 2 false');
select pg_temp.visitor_refused('a visitor accepting an order', $$select accept_online_order('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a01', true)$$, 'not a member');

\echo '== Online store: the shop handles the orders'

select pg_temp.eq('staff see the order', pg_temp.value_as('00000000-0000-0000-0000-0000000000a3', 'select count(*)::text from online_orders'), '1');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select accept_online_order('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a01', true, 'transfer')$$);
select pg_temp.eq('accepted: a paid sale of 680.000 + 10% tax, to a new customer Rina', (select o.status || ' ' || round(s.total) || ' ' || round(s.paid_amount) || ' ' || s.note || ' ' || c.name || ' ' || c.phone from online_orders o join sales s on s.id = o.sale_id join customers c on c.id = o.customer_id where o.number = 'WEB-0001'), 'accepted 748000 748000 Online order WEB-0001 Rina 6281234567890');
select pg_temp.eq('stock leaves the main shop: Amber 10 -> 8 (main 6), Cedar 12 -> 11 (main 8)', (select string_agg(quantity || '/' || main_stock(store_id, product_id), ' ' order by product_id) from inventory where store_id = '00000000-0000-0000-0000-0000000000c1'), '8/6 11/8');
select pg_temp.eq('Rina earns points on what she spent (680.000 / 10.000)', (select points::text from customers where name = 'Rina'), '68');
select pg_temp.refused('accepting it twice', '00000000-0000-0000-0000-0000000000a3', $$select accept_online_order('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a01', true)$$, 'already been accepted');
select pg_temp.eq('a second order from +62 812...: delivery', pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a02', 'Rina', '+62 812 3456 7890', 'delivery', 'Jl. Kemang Raya 10, Jakarta', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]')$$), 'WEB-0002');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select set_online_order_status('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a02', 'cancelled', 'Out of the 50 ml size')$$);
select pg_temp.eq('turned down, with the reason the visitor sees', pg_temp.visitor_value($$select (o->>'status') || ': ' || (o->>'cancel_reason') from get_online_order('00000000-0000-0000-0000-000000000a02') o$$), 'cancelled: Out of the 50 ml size');
select pg_temp.refused('completing a cancelled order', '00000000-0000-0000-0000-0000000000a3', $$select set_online_order_status('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a02', 'completed')$$, 'cannot become');
select pg_temp.eq('a third order, 1 Cedar', pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a03', 'Rina W.', '081234567890', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]')$$), 'WEB-0003');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select accept_online_order('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a03', false)$$);
select pg_temp.eq('pay later goes to the same customer (found by phone), owed 220.000, points 68 + 20', (select (select count(*) from customers where phone = '6281234567890') || ' ' || round(s.total - s.paid_amount) || ' ' || c.points from online_orders o join sales s on s.id = o.sale_id join customers c on c.id = o.customer_id where o.number = 'WEB-0003'), '1 220000 88');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select set_online_order_status('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a01', 'completed')$$);
select pg_temp.eq('picked up: completed', (select status from online_orders where number = 'WEB-0001'), 'completed');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update products set sell_online = false where id = '00000000-0000-0000-0000-0000000000d2'$$);
select pg_temp.eq('a product taken off the online store is not listed', pg_temp.visitor_value($$select jsonb_array_length(get_storefront('vinoux')->'products')::text$$), '1');
select pg_temp.visitor_refused('ordering a product taken off the store', $$select place_online_order('vinoux', gen_random_uuid(), 'Budi', '089911112222', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]')$$, 'no longer sold online');
select pg_temp.visitor_value($$select place_online_order('vinoux', gen_random_uuid(), 'Budi', '089911112222', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]')$$) from generate_series(1, 5);
select pg_temp.visitor_refused('a sixth order waiting from the same number', $$select place_online_order('vinoux', gen_random_uuid(), 'Budi', '089911112222', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]')$$, 'already have 5 orders waiting');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update online_store_settings set enabled = false$$);
select pg_temp.eq('switched off: the page shows nothing', pg_temp.visitor_value($$select coalesce(get_storefront('vinoux')::text, 'none')$$), 'none');
select pg_temp.visitor_refused('ordering while switched off', $$select place_online_order('vinoux', gen_random_uuid(), 'Ani', '081377778888', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]')$$, 'not taking online orders');

\echo '== Promo rules: category promos and buy X get Y'

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update online_store_settings set enabled = true$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update products set sell_online = true where id = '00000000-0000-0000-0000-0000000000d2'$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into categories (id, store_id, name) values ('00000000-0000-0000-0000-000000000c51', '00000000-0000-0000-0000-0000000000c1', 'Woody')$$);
insert into categories (id, store_id, name) values ('00000000-0000-0000-0000-000000000c52', '00000000-0000-0000-0000-0000000000c2', 'Theirs');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update products set category_id = '00000000-0000-0000-0000-000000000c51' where id in ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d2')$$);
select pg_temp.refused('a promo on a product and a category at once', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, category_id, name, kind, value) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-000000000c51', 'x', 'percent', 10)$$, 'target_check');
select pg_temp.refused('a promo on another business''s category', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, category_id, name, kind, value) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000c52', 'x', 'percent', 10)$$, 'Category not found');
select pg_temp.refused('an offer with nothing to buy', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, category_id, name, kind, value, buy_qty, get_qty) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000c51', 'x', 'buy_get', 0, 0, 1)$$, 'amount_check');
select pg_temp.refused('an offer that also takes money off', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, category_id, name, kind, value, buy_qty, get_qty) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000c51', 'x', 'buy_get', 10, 2, 1)$$, 'amount_check');
select pg_temp.refused('staff adding a promo', '00000000-0000-0000-0000-0000000000a3', $$insert into product_promos (store_id, category_id, name, kind, value) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000c51', 'x', 'percent', 10)$$, 'row-level security');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, category_id, name, kind, value) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000c51', 'Woody week', 'percent', 10)$$);
select pg_temp.eq('10% off the category: Cedar 180.000, Amber keeps the better Payday 20%', pg_temp.visitor_value($$select string_agg(concat_ws(' ', p->>'name', round((p->>'unit_price')::numeric), p->>'promo_name'), ', ' order by p->>'name') from jsonb_array_elements(get_storefront('vinoux')->'products') p$$), 'Amber 240000 Payday, Cedar 180000 Woody week');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update product_promos set active = false where name = 'Woody week'$$);

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, category_id, name, kind, value, buy_qty, get_qty) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000c51', '', 'buy_get', 0, 2, 1)$$);
select pg_temp.eq('the shop page lists the offer and each product''s category', pg_temp.visitor_value($$select jsonb_array_length(s->'offers') || ' ' || (s->'offers'->0->>'buy_qty') || '+' || (s->'offers'->0->>'get_qty') || ' ' || (s->'products'->0->>'category_id') from get_storefront('vinoux') s$$), '1 2+1 00000000-0000-0000-0000-000000000c51');
select pg_temp.eq('an offer does not change the price shown', pg_temp.visitor_value($$select (p->>'unit_price') from jsonb_array_elements(get_storefront('vinoux')->'products') p where p->>'name' = 'Cedar'$$), '200000.00');
select pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a11', 'Dewi', '081300000001', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":3},{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]')$$);
select pg_temp.eq('buy 2 get 1 on Woody: 3 Cedar, 1 free; Amber on Payday does not count', (select round(o.items_total) || ' | ' || (select string_agg(concat_ws(' ', i.product_name, i.quantity, round(i.unit_price), nullif(i.promo_name, '')), ', ' order by i.product_name, i.unit_price) from online_order_items i where i.order_id = o.id) from online_orders o where o.id = '00000000-0000-0000-0000-000000000a11'), '640000 | Amber 1 240000 Payday, Cedar 1 0 Buy 2 get 1, Cedar 2 200000');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update product_promos set active = false where name = 'Payday'$$);
select pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a12', 'Eka', '081300000002', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":2},{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]')$$);
select pg_temp.eq('a category offer mixes products: 2 Amber + 1 Cedar, the cheaper Cedar is free', (select round(o.items_total) || ' | ' || (select string_agg(concat_ws(' ', i.product_name, i.quantity, round(i.unit_price), nullif(i.promo_name, '')), ', ' order by i.product_name, i.unit_price) from online_order_items i where i.order_id = o.id) from online_orders o where o.id = '00000000-0000-0000-0000-000000000a12'), '600000 | Amber 2 300000, Cedar 1 0 Buy 2 get 1');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, name, kind, value, buy_qty, get_qty) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1', 'Amber twin', 'buy_get', 0, 1, 1)$$);
select pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a13', 'Fajar', '081300000003', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":2},{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":3}]')$$);
select pg_temp.eq('an offer on the product comes first: Amber 1+1, Cedar counts in the category offer', (select round(o.items_total) || ' | ' || (select string_agg(concat_ws(' ', i.product_name, i.quantity, round(i.unit_price), nullif(i.promo_name, '')), ', ' order by i.product_name, i.unit_price) from online_order_items i where i.order_id = o.id) from online_orders o where o.id = '00000000-0000-0000-0000-000000000a13'), '700000 | Amber 1 0 Amber twin, Amber 1 300000, Cedar 1 0 Buy 2 get 1, Cedar 2 200000');
select pg_temp.eq('the visitor sees the free lines', pg_temp.visitor_value($$select string_agg((i->>'quantity') || 'x' || round((i->>'unit_price')::numeric), ' ' order by i->>'name', (i->>'unit_price')::numeric) from jsonb_array_elements(get_online_order('00000000-0000-0000-0000-000000000a13')->'items') i$$), '1x0 1x300000 1x0 2x200000');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select accept_online_order('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a13', true)$$);
select pg_temp.eq('accepted: 700.000 + 10% tax, 2 free lines in the sale, stock Amber 6 -> 4 and Cedar 7 -> 4', (select round(s.total) || ' ' || (select count(*) from sale_items si where si.sale_id = s.id and si.unit_price = 0) || ' ' || main_stock(o.store_id, '00000000-0000-0000-0000-0000000000d1') || ' ' || main_stock(o.store_id, '00000000-0000-0000-0000-0000000000d2') from online_orders o join sales s on s.id = o.sale_id where o.id = '00000000-0000-0000-0000-000000000a13'), '770000 2 4 4');

\echo '== Delivery fee on online orders'

select pg_temp.refused('a delivery fee below zero', '00000000-0000-0000-0000-0000000000a2', $$update online_store_settings set delivery_fee = -1$$, 'check constraint');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update online_store_settings set delivery_fee = 15000, free_delivery_from = 1000000$$);
select pg_temp.eq('the shop page shows the fee and when delivery is free', pg_temp.visitor_value($$select (s->>'delivery_fee') || ' ' || (s->>'free_delivery_from') from get_storefront('vinoux') s$$), '15000.00 1000000.00');
select pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a14', 'Gita', '081300000004', 'delivery', 'Jl. Melati 12, Jakarta', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]')$$);
select pg_temp.eq('a delivery order carries the fee', (select round(items_total) || ' ' || round(delivery_fee) from online_orders where id = '00000000-0000-0000-0000-000000000a14'), '200000 15000');
select pg_temp.eq('the visitor sees the fee on their order', pg_temp.visitor_value($$select get_online_order('00000000-0000-0000-0000-000000000a14')->>'delivery_fee'$$), '15000.00');
select pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a15', 'Hadi', '081300000005', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]')$$);
select pg_temp.eq('pickup has no fee', (select round(items_total) || ' ' || round(delivery_fee) from online_orders where id = '00000000-0000-0000-0000-000000000a15'), '200000 0');
select pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a16', 'Indah', '081300000006', 'delivery', 'Jl. Mawar 3, Jakarta', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":4},{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":4}]')$$);
select pg_temp.eq('free delivery from 1.000.000: 4 Amber (2 free) + 4 Cedar (1 free) = 1.200.000', (select round(items_total) || ' ' || round(delivery_fee) from online_orders where id = '00000000-0000-0000-0000-000000000a16'), '1200000 0');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select accept_online_order('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a14', true)$$);
select pg_temp.eq('accepted and paid: 200.000 + 10% tax + 15.000 delivery, all in one payment', (select round(s.total) || ' ' || round(s.delivery_fee) || ' ' || round(s.paid_amount) || ' ' || coalesce((select round(sum(p.amount))::text from sale_payments p where p.sale_id = s.id), 'none') from online_orders o join sales s on s.id = o.sale_id where o.id = '00000000-0000-0000-0000-000000000a14'), '235000 15000 235000 235000');
select pg_temp.eq('points are earned on the goods only (200.000 / 10.000)', (select points::text from customers where phone = '6281300000004'), '20');
select pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a17', 'Joko', '081300000007', 'delivery', 'Jl. Kenanga 7, Jakarta', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]')$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select accept_online_order('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000a17', false)$$);
select pg_temp.eq('pay later: 300.000 + 10% tax + 15.000 owed, nothing paid', (select round(s.total) || ' ' || round(s.delivery_fee) || ' ' || round(s.paid_amount) || ' ' || coalesce((select round(sum(p.amount))::text from sale_payments p where p.sale_id = s.id), 'none') from online_orders o join sales s on s.id = o.sale_id where o.id = '00000000-0000-0000-0000-000000000a17'), '345000 15000 0 none');

\echo '== Returns and refunds'

create temp table before_returns as
select (select quantity from inventory where product_id = '00000000-0000-0000-0000-0000000000d1') as amber,
  (select points from customers where id = '00000000-0000-0000-0000-0000000000e1') as points;
grant select on before_returns to public;
-- Sale R1 at the main shop, paid in cash: 2 Amber at Rp 300.000 to Sari, 10% tax. Sari earns 60 points.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select record_sale(target_sale_id => '00000000-0000-0000-0000-000000000601', target_store_id => '00000000-0000-0000-0000-0000000000c1', target_total => 660000, target_payment_method => 'cash', target_items => '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":2,"unit_price":300000}]', target_customer_id => '00000000-0000-0000-0000-0000000000e1', target_tax => 60000)$$);
select pg_temp.refused('staff taking goods back', '00000000-0000-0000-0000-0000000000a3', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000611', '00000000-0000-0000-0000-000000000601', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]', 330000, 'cash')$$, 'Only an owner or manager');
select pg_temp.refused('more back than was sold', '00000000-0000-0000-0000-0000000000a2', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000611', '00000000-0000-0000-0000-000000000601', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":3}]', 0, 'cash')$$, 'Only 2 of Amber');
select pg_temp.refused('a product that is not on the sale', '00000000-0000-0000-0000-0000000000a2', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000611', '00000000-0000-0000-0000-000000000601', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]', 0, 'cash')$$, 'not on this sale');
select pg_temp.refused('a refund over what was paid', '00000000-0000-0000-0000-0000000000a2', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000611', '00000000-0000-0000-0000-000000000601', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]', 700000, 'cash')$$, 'more than the 660000');
select pg_temp.eq('refused returns change nothing', (select count(*)::text from sale_returns), '0');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000611', '00000000-0000-0000-0000-000000000601', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]', 330000, 'cash', true, 'Wrong scent')$$);
-- Sent twice (a retried request): still one return.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000611', '00000000-0000-0000-0000-000000000601', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]', 330000, 'cash', true, 'Wrong scent')$$);
select pg_temp.eq('RET-0001: 1 Amber worth 300.000, 330.000 cash back from the main shop''s open shift', (select number || ' ' || round(goods_value) || ' ' || round(refund) || ' ' || refund_method || ' ' || (shift_id is not null) || ' ' || reason from sale_returns), 'RET-0001 300000 330000 cash true Wrong scent');
select pg_temp.eq('the 10% PPN inside the refund comes back off the tax: 30.000', (select round(tax_back)::text from sale_returns where number = 'RET-0001'), '30000');
select pg_temp.eq('sold 2, 1 back on the shelf once, with a stock movement', (select (i.quantity - b.amber) || ' ' || (select count(*) || ' ' || min(m.quantity_delta) || ' ' || min(m.reference) from inventory_movements m where m.reason = 'sale_return') from inventory i, before_returns b where i.product_id = '00000000-0000-0000-0000-0000000000d1'), '-1 1 1 RET-0001');
select pg_temp.eq('half the goods back: Sari loses 30 of the 60 points', (select (c.points - b.points)::text || ' ' || (select points_back from sale_returns where number = 'RET-0001') from customers c, before_returns b where c.id = '00000000-0000-0000-0000-0000000000e1'), '30 30');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000612', '00000000-0000-0000-0000-000000000601', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]', 330000, 'transfer', false, 'Broken bottle')$$);
select pg_temp.eq('RET-0002: damaged, so not restocked; paid back by transfer, not from the till', (select number || ' ' || restock || ' ' || coalesce(shift_id::text, 'no shift') from sale_returns where number = 'RET-0002'), 'RET-0002 false no shift');
select pg_temp.eq('stock unchanged by the damaged return; all points back', (select (i.quantity - b.amber) || ' ' || (c.points - b.points) from inventory i, customers c, before_returns b where i.product_id = '00000000-0000-0000-0000-0000000000d1' and c.id = '00000000-0000-0000-0000-0000000000e1'), '-1 0');
select pg_temp.refused('nothing left to return', '00000000-0000-0000-0000-0000000000a2', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000613', '00000000-0000-0000-0000-000000000601', '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]', 0, 'cash')$$, 'Only 0 of Amber');
select pg_temp.refused('a sale still owed', '00000000-0000-0000-0000-0000000000a2', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000613', (select sale_id from online_orders where id = '00000000-0000-0000-0000-000000000a17'), '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]', 0, 'cash')$$, 'still has 345000.00 owed');
select pg_temp.refused('goods sold by a consignment partner', '00000000-0000-0000-0000-0000000000a2', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000613', (select id from sales where consignment_id is not null limit 1), '[{"product_id":"00000000-0000-0000-0000-0000000000d1","quantity":1}]', 0, 'cash')$$, 'Consignment page');

-- Sale 3 sold 2 Cedar with Salon Ayu (commission 40.000). Taking 1 back halves it.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select return_sale('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000614', '00000000-0000-0000-0000-000000000503', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]', 220000, 'cash')$$);
select pg_temp.eq('the partner''s commission goes down with the goods: 40.000 -> 20.000', (select round(s.partner_commission) || ' ' || round(r.commission_back) from sales s join sale_returns r on r.sale_id = s.id where s.id = '00000000-0000-0000-0000-000000000503'), '20000 20000');
select pg_temp.eq('staff see the returns on receipts; an outsider sees none', pg_temp.value_as('00000000-0000-0000-0000-0000000000a3', 'select count(*)::text from sale_returns') || ' ' || pg_temp.value_as('00000000-0000-0000-0000-0000000000a4', 'select count(*)::text from sale_returns'), '3 0');
select pg_temp.refused('writing a return directly', '00000000-0000-0000-0000-0000000000a2', $$insert into sale_returns (id, store_id, sale_id, number, goods_value, created_by) values (gen_random_uuid(), '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000601', 'RET-9999', 0, '00000000-0000-0000-0000-0000000000a2')$$, 'row-level security');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select close_shift('00000000-0000-0000-0000-0000000000c1', 0, 'end of day')$$);
select pg_temp.eq('closing the main shop: cash refunds (330.000 + 220.000) come out of the expected cash', (select round(s.opening_cash + (select coalesce(sum(amount), 0) from sale_payments where shift_id = s.id and payment_method = 'cash') + (select coalesce(sum(amount), 0) from shift_cash_moves where shift_id = s.id) - s.expected_cash)::text from shifts s where s.store_id = '00000000-0000-0000-0000-0000000000c1' and s.location_id is null and s.closed_at is not null order by s.closed_at desc limit 1), '550000');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select save_journal_entry('00000000-0000-0000-0000-0000000000c1', current_date, 'Return correction', 'correction', '[{"account":"sales_returns","debit":1000},{"account":"cash","credit":1000}]')$$);
select pg_temp.eq('owners can post to Sales returns by hand', (select count(*)::text from journal_lines where account = 'sales_returns'), '1');

\echo '== Happy hours and the shop''s clock'

select pg_temp.refused('a time zone outside Indonesia', '00000000-0000-0000-0000-0000000000a2', $$update store_settings set time_zone = 'Europe/London' where store_id = '00000000-0000-0000-0000-0000000000c1'$$, 'check constraint');
select pg_temp.eq('the shop''s clock is Jakarta time', (select (extract(epoch from store_local_now('00000000-0000-0000-0000-0000000000c1') - (now() at time zone 'UTC'))::integer / 3600)::text), '7');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update store_settings set time_zone = 'Asia/Makassar' where store_id = '00000000-0000-0000-0000-0000000000c1'$$);
select pg_temp.eq('a shop in Bali reads Makassar time', (select (extract(epoch from store_local_now('00000000-0000-0000-0000-0000000000c1') - (now() at time zone 'UTC'))::integer / 3600)::text), '8');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update store_settings set time_zone = 'Asia/Jakarta' where store_id = '00000000-0000-0000-0000-0000000000c1'$$);
select pg_temp.refused('hours that end before they start', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, name, kind, value, starts_at, ends_at) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', 'x', 'percent', 10, '17:00', '15:00')$$, 'hours_check');
select pg_temp.refused('a start time with no end', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, name, kind, value, starts_at) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', 'x', 'percent', 10, '15:00')$$, 'hours_check');
select pg_temp.refused('a weekday that does not exist', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, name, kind, value, weekdays) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', 'x', 'percent', 10, '{7}')$$, 'weekdays_check');
select pg_temp.refused('a promo on no days at all', '00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, name, kind, value, weekdays) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', 'x', 'percent', 10, '{}')$$, 'weekdays_check');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$insert into product_promos (store_id, product_id, name, kind, value, starts_at, ends_at, weekdays) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d2', 'Happy hour', 'percent', 25, '15:00', '17:00', '{1,2,3,4,5}')$$);
select pg_temp.eq('weekdays 15:00 to 17:00: Monday 14:59 no, 15:00 yes, 16:59:59 yes, 17:00 no, Saturday 15:30 no', (select string_agg(promo_runs_at(pr, moment)::text, ' ' order by moment) from product_promos pr cross join unnest(array['2026-12-07 14:59', '2026-12-07 15:00', '2026-12-07 16:59:59', '2026-12-07 17:00', '2026-12-12 15:30']::timestamp[]) moment where pr.name = 'Happy hour'), 'false true true false false');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update product_promos set ends_on = '2026-12-07' where name = 'Happy hour'$$);
select pg_temp.eq('the last day counts by the shop''s date', (select string_agg(promo_runs_at(pr, moment)::text, ' ' order by moment) from product_promos pr cross join unnest(array['2026-12-07 16:00', '2026-12-08 16:00']::timestamp[]) moment where pr.name = 'Happy hour'), 'true false');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update product_promos set ends_on = null, starts_at = date_trunc('hour', store_local_now(store_id))::time, ends_at = date_trunc('hour', store_local_now(store_id))::time + interval '59 minutes 59.999999 seconds', weekdays = array[extract(dow from store_local_now(store_id))::smallint] where name = 'Happy hour'$$);
select pg_temp.eq('running now: Cedar is 25% off online', pg_temp.visitor_value($$select concat_ws(' ', round((p->>'unit_price')::numeric), nullif(p->>'promo_name', '')) from jsonb_array_elements(get_storefront('vinoux')->'products') p where p->>'name' = 'Cedar'$$), '150000 Happy hour');
select pg_temp.visitor_value($$select place_online_order('vinoux', '00000000-0000-0000-0000-000000000a18', 'Kiki', '081300000008', 'pickup', '', '', '[{"product_id":"00000000-0000-0000-0000-0000000000d2","quantity":1}]')$$);
select pg_temp.eq('an order placed in the happy hour gets its price', (select round(unit_price) || ' ' || promo_name from online_order_items where order_id = '00000000-0000-0000-0000-000000000a18'), '150000 Happy hour');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update product_promos set starts_at = make_time((extract(hour from store_local_now(store_id))::integer + 12) % 24, 0, 0), ends_at = make_time((extract(hour from store_local_now(store_id))::integer + 12) % 24, 59, 59) where name = 'Happy hour'$$);
select pg_temp.eq('outside its hours: Cedar is back to its price', pg_temp.visitor_value($$select concat_ws(' ', round((p->>'unit_price')::numeric), nullif(p->>'promo_name', '')) from jsonb_array_elements(get_storefront('vinoux')->'products') p where p->>'name' = 'Cedar'$$), '200000');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update product_promos set starts_at = null, ends_at = null, weekdays = array[((extract(dow from store_local_now(store_id))::integer + 1) % 7)::smallint] where name = 'Happy hour'$$);
select pg_temp.eq('on another weekday only: not running today', pg_temp.visitor_value($$select concat_ws(' ', round((p->>'unit_price')::numeric), nullif(p->>'promo_name', '')) from jsonb_array_elements(get_storefront('vinoux')->'products') p where p->>'name' = 'Cedar'$$), '200000');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update product_promos set starts_at = make_time((extract(hour from store_local_now(store_id))::integer + 12) % 24, 0, 0), ends_at = make_time((extract(hour from store_local_now(store_id))::integer + 12) % 24, 59, 59) where name = 'Amber twin'$$);
select pg_temp.eq('the shop page leaves out an offer outside its hours', pg_temp.visitor_value($$select string_agg((o->>'buy_qty') || '+' || (o->>'get_qty'), ' ') from jsonb_array_elements(get_storefront('vinoux')->'offers') o$$), '2+1');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update product_promos set starts_at = null, ends_at = null where name = 'Amber twin'$$);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', $$update product_promos set active = false where name = 'Happy hour'$$);

\echo '== Connecting an assistant (MCP keys)'

select pg_temp.refused('a manager cannot make a connection key', '00000000-0000-0000-0000-0000000000a2', $$select create_mcp_key('00000000-0000-0000-0000-0000000000c1', 'Claude', encode(sha256(convert_to('bzk_managerKey000000000000000001', 'UTF8')), 'hex'), '')$$, 'Only the owner');
select pg_temp.refused('staff cannot make a connection key', '00000000-0000-0000-0000-0000000000a3', $$select create_mcp_key('00000000-0000-0000-0000-0000000000c1', 'Claude', encode(sha256(convert_to('bzk_staffKey00000000000000000001', 'UTF8')), 'hex'), '')$$, 'Only the owner');
select pg_temp.refused('an outsider cannot make a connection key', '00000000-0000-0000-0000-0000000000a4', $$select create_mcp_key('00000000-0000-0000-0000-0000000000c1', 'Claude', encode(sha256(convert_to('bzk_outsiderKey000000000000000001', 'UTF8')), 'hex'), '')$$, 'Only the owner');
select pg_temp.refused('a key is stored only as its hash', '00000000-0000-0000-0000-0000000000a1', $$select create_mcp_key('00000000-0000-0000-0000-0000000000c1', 'Claude', 'bzk_plainKeyNotAHash', '')$$, 'key_hash_check');
select pg_temp.refused('a key needs a name', '00000000-0000-0000-0000-0000000000a1', $$select create_mcp_key('00000000-0000-0000-0000-0000000000c1', '   ', encode(sha256(convert_to('bzk_namelessKey000000000000000001', 'UTF8')), 'hex'), '')$$, 'name_check');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select create_mcp_key('00000000-0000-0000-0000-0000000000c1', 'Claude on the laptop', encode(sha256(convert_to('bzk_ownerKeyForTheTests0000000001', 'UTF8')), 'hex'), '0001')$$);
select pg_temp.eq('the owner sees the key by its name and hint', pg_temp.value_as('00000000-0000-0000-0000-0000000000a1', $$select string_agg(name || ' ' || key_hint, ', ') from mcp_keys$$), 'Claude on the laptop 0001');
select pg_temp.refused('nobody can read a key''s hash back', '00000000-0000-0000-0000-0000000000a1', $$select key_hash from mcp_keys$$, 'permission denied');
select pg_temp.refused('keys cannot be added around the function', '00000000-0000-0000-0000-0000000000a1', $$insert into mcp_keys (store_id, user_id, name, key_hash) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000a1', 'Sneaky', encode(sha256(convert_to('bzk_sneakyKey00000000000000000001', 'UTF8')), 'hex'))$$, 'permission denied');
select pg_temp.eq('a manager does not see the keys', pg_temp.value_as('00000000-0000-0000-0000-0000000000a2', $$select count(*)::text from mcp_keys$$), '0');
select pg_temp.visitor_refused('a visitor cannot list the keys', $$select count(*) from mcp_keys$$, 'permission denied');
select pg_temp.visitor_refused('a visitor cannot use the key lookup', $$select mcp_key_store('bzk_ownerKeyForTheTests0000000001')$$, 'permission denied');
select pg_temp.visitor_refused('a visitor cannot call a tool by shop id', $$select mcp_shop_overview('00000000-0000-0000-0000-0000000000c1')$$, 'permission denied');

select pg_temp.eq('with the key, the overview names the shop', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'shop_overview', '{}')->>'shop'$$), 'Test store');
select pg_temp.eq('checking a key on connecting gives the shop and its clock', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'whoami', '{}')::text$$), '{"shop": "Test store", "time_zone": "Asia/Jakarta"}');
select pg_temp.eq('using a key marks it used', (select (last_used_at is not null)::text from mcp_keys where key_hint = '0001'), 'true');
select pg_temp.visitor_refused('a made-up key', $$select mcp_query('bzk_madeUpKeyThatWasNeverIssued00', 'shop_overview', '{}')$$, 'not valid');
select pg_temp.visitor_refused('no key at all', $$select mcp_query(null, 'shop_overview', '{}')$$, 'not valid');
select pg_temp.visitor_refused('a tool that does not exist', $$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'delete_everything', '{}')$$, 'Unknown tool');
select pg_temp.visitor_refused('a date that does not exist', $$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'sales_summary', '{"from": "2026-02-30"}')$$, 'not a real date');
select pg_temp.visitor_refused('dates the wrong way round', $$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'sales_summary', '{"from": "2026-12-05", "to": "2026-12-01"}')$$, 'on or before');
select pg_temp.visitor_refused('more than a year at once', $$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'sales_summary', '{"from": "2025-01-01", "to": "2026-12-01"}')$$, '366 days');
select pg_temp.visitor_refused('a limit that is not a number', $$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'recent_sales', '{"limit": "lots"}')$$, 'whole number');
select pg_temp.visitor_refused('an order status that does not exist', $$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'online_orders', '{"status": "lost"}')$$, 'status. must be');

select pg_temp.eq('today''s sales match the sales table', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'shop_overview', '{}')->'today'->>'sales'$$), (select count(*)::text from sales where store_id = '00000000-0000-0000-0000-0000000000c1' and created_at >= date_trunc('day', now() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta'));
select pg_temp.eq('this month''s revenue is after tax, delivery fees and returns', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'sales_summary', '{}')->>'revenue'$$), (select trim_scale((select coalesce(sum(total - tax - delivery_fee), 0) from sales where store_id = '00000000-0000-0000-0000-0000000000c1' and created_at >= date_trunc('month', now() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta') - (select coalesce(sum(refund - tax_back), 0) from sale_returns where store_id = '00000000-0000-0000-0000-0000000000c1' and created_at >= date_trunc('month', now() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta'))::text));
select pg_temp.eq('the top products add up to the sales'' revenue before returns', pg_temp.visitor_value($$select round(sum((p->>'revenue')::numeric))::text from jsonb_array_elements(mcp_query('bzk_ownerKeyForTheTests0000000001', 'sales_summary', '{}')->'top_products') p$$), (select round(sum(total - tax - delivery_fee))::text from sales where store_id = '00000000-0000-0000-0000-0000000000c1' and created_at >= date_trunc('month', now() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta'));
select pg_temp.eq('product search finds Cedar by part of its name', pg_temp.visitor_value($$select string_agg(p->>'name', ',') from jsonb_array_elements(mcp_query('bzk_ownerKeyForTheTests0000000001', 'list_products', '{"search": "CED"}')->'products') p$$), 'Cedar');
select pg_temp.eq('another shop''s products stay out', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'list_products', '{"search": "someone", "include_inactive": true}')->>'matched'$$), '0');
select pg_temp.eq('low stock lists what has 5 or fewer', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'list_products', '{"low_stock_only": true, "include_inactive": true}')->>'matched'$$), (select count(*)::text from products p left join inventory i on i.store_id = p.store_id and i.product_id = p.id where p.store_id = '00000000-0000-0000-0000-0000000000c1' and coalesce(i.quantity, 0) <= 5));
select pg_temp.eq('recent sales stop at the limit', pg_temp.visitor_value($$select jsonb_array_length(mcp_query('bzk_ownerKeyForTheTests0000000001', 'recent_sales', '{"limit": 2}')->'sales')::text$$), '2');
insert into public.customers (store_id, name, phone) values ('00000000-0000-0000-0000-0000000000c1', 'Rina Mcp', '6281299990001');
select pg_temp.eq('a customer is found by a phone number written with 0', pg_temp.visitor_value($$select string_agg(c->>'name', ',') from jsonb_array_elements(mcp_query('bzk_ownerKeyForTheTests0000000001', 'find_customers', '{"search": "0812-9999-0001"}')->'customers') c$$), 'Rina Mcp');
select pg_temp.eq('with no search, every customer counts', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'find_customers', '{}')->>'matched'$$), (select count(*)::text from customers where store_id = '00000000-0000-0000-0000-0000000000c1'));
select pg_temp.eq('online orders: all of the shop''s', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'online_orders', '{"status": "all"}')->>'matched'$$), (select count(*)::text from online_orders where store_id = '00000000-0000-0000-0000-0000000000c1'));
select pg_temp.eq('money owed by customers', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'money_owed', '{}')->>'customers_owe_total'$$), (select trim_scale(coalesce(sum(owed), 0))::text from sales where store_id = '00000000-0000-0000-0000-0000000000c1' and owed > 0));
select pg_temp.eq('money the shop owes suppliers', pg_temp.visitor_value($$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'money_owed', '{}')->>'shop_owes_total'$$), (select trim_scale(coalesce(sum(amount - paid_amount), 0))::text from payables where store_id = '00000000-0000-0000-0000-0000000000c1' and amount > paid_amount));

update public.organization_members set role = 'manager' where user_id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.visitor_refused('a key stops working once its maker is no longer the owner', $$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'shop_overview', '{}')$$, 'not valid');
update public.organization_members set role = 'owner' where user_id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.refused('a manager cannot revoke a key', '00000000-0000-0000-0000-0000000000a2', $$select revoke_mcp_key('00000000-0000-0000-0000-0000000000c1', (select id from mcp_keys where key_hint = '0001'))$$, 'Only the owner');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select revoke_mcp_key('00000000-0000-0000-0000-0000000000c1', (select id from mcp_keys where key_hint = '0001'))$$);
select pg_temp.visitor_refused('a revoked key stops working', $$select mcp_query('bzk_ownerKeyForTheTests0000000001', 'shop_overview', '{}')$$, 'not valid');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select count(create_mcp_key('00000000-0000-0000-0000-0000000000c1', 'Spare ' || n, encode(sha256(convert_to('bzk_spareKeyForTheTests00000' || n, 'UTF8')), 'hex'), '')) from generate_series(1, 10) n$$);
select pg_temp.refused('a shop has 10 keys at most (revoked ones do not count)', '00000000-0000-0000-0000-0000000000a1', $$select create_mcp_key('00000000-0000-0000-0000-0000000000c1', 'One too many', encode(sha256(convert_to('bzk_oneTooManyKey000000000000001', 'UTF8')), 'hex'), '')$$, '10 connection keys');
delete from public.mcp_keys;
delete from public.customers where name = 'Rina Mcp';

\echo '== Linking a website (website keys)'

-- Calls website_call() the way the website's server does: nobody signed in, the key in the call.
create function pg_temp.website(action text, args jsonb) returns jsonb language plpgsql as $f$
declare
  result jsonb;
begin
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  result := public.website_call('bzw_websiteKeyForTheTests0000001', action, args);
  execute 'reset role';
  return result;
end
$f$;

create function pg_temp.website_refused(label text, action text, args jsonb, pattern text) returns void language plpgsql as $f$
begin
  begin
    perform set_config('request.jwt.claim.sub', '', true);
    execute 'set local role anon';
    perform public.website_call('bzw_websiteKeyForTheTests0000001', action, args);
    raise exception 'NO_ERROR_RAISED';
  exception when others then
    if sqlerrm = 'NO_ERROR_RAISED' then
      raise exception 'FAIL %: it was allowed, expected an error like "%"', label, pattern;
    end if;
    if sqlerrm !~* pattern then
      raise exception 'FAIL %: got "%", expected an error like "%"', label, sqlerrm, pattern;
    end if;
  end;
  raise notice 'ok   % (refused: %)', label, pattern;
end
$f$;

-- A known start: 11% PPN, no rounding step, and 10 more of Amber and Cedar at the main shop.
create temp table website_saved as select tax_pct, rounding_step from public.store_settings where store_id = '00000000-0000-0000-0000-0000000000c1';
update public.store_settings set tax_pct = 11, rounding_step = 0 where store_id = '00000000-0000-0000-0000-0000000000c1';
update public.inventory set quantity = quantity + 10 where store_id = '00000000-0000-0000-0000-0000000000c1' and product_id in ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d2');
create temp table website_before as select p.id, p.sku, public.main_stock(p.store_id, p.id) as on_shelf from public.products p where p.id in ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d2');

select pg_temp.refused('a manager cannot link a website', '00000000-0000-0000-0000-0000000000a2', $$select create_website_key('00000000-0000-0000-0000-0000000000c1', 'vinoux.com', encode(sha256(convert_to('bzw_managerWebsiteKey00000000001', 'UTF8')), 'hex'), '')$$, 'Only the owner');
select pg_temp.refused('staff cannot link a website', '00000000-0000-0000-0000-0000000000a3', $$select create_website_key('00000000-0000-0000-0000-0000000000c1', 'vinoux.com', encode(sha256(convert_to('bzw_staffWebsiteKey0000000000001', 'UTF8')), 'hex'), '')$$, 'Only the owner');
select pg_temp.refused('a website key is stored only as its hash', '00000000-0000-0000-0000-0000000000a1', $$select create_website_key('00000000-0000-0000-0000-0000000000c1', 'vinoux.com', 'bzw_plainKeyNotAHash', '')$$, 'key_hash_check');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select create_website_key('00000000-0000-0000-0000-0000000000c1', 'vinoux.com', encode(sha256(convert_to('bzw_websiteKeyForTheTests0000001', 'UTF8')), 'hex'), '0001')$$);
select pg_temp.eq('the owner sees the website key by its name and hint', pg_temp.value_as('00000000-0000-0000-0000-0000000000a1', $$select string_agg(name || ' ' || key_hint, ', ') from website_keys$$), 'vinoux.com 0001');
select pg_temp.refused('nobody can read a website key''s hash back', '00000000-0000-0000-0000-0000000000a1', $$select key_hash from website_keys$$, 'permission denied');
select pg_temp.refused('website keys cannot be added around the function', '00000000-0000-0000-0000-0000000000a1', $$insert into website_keys (store_id, user_id, name, key_hash) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000a1', 'Sneaky', encode(sha256(convert_to('bzw_sneakyWebsiteKey000000000001', 'UTF8')), 'hex'))$$, 'permission denied');
select pg_temp.eq('a manager does not see website keys', pg_temp.value_as('00000000-0000-0000-0000-0000000000a2', $$select count(*)::text from website_keys$$), '0');
select pg_temp.visitor_refused('a visitor cannot list website keys', $$select count(*) from website_keys$$, 'permission denied');
select pg_temp.visitor_refused('a visitor cannot use the website key lookup', $$select website_key_lookup('bzw_websiteKeyForTheTests0000001')$$, 'permission denied');
select pg_temp.visitor_refused('a visitor cannot read stock by shop id', $$select website_stock('00000000-0000-0000-0000-0000000000c1', '{"skus": ["A"]}')$$, 'permission denied');
select pg_temp.visitor_refused('a visitor cannot hand over an order by shop id', $$select website_place_order('00000000-0000-0000-0000-0000000000c1', '{}')$$, 'permission denied');
select pg_temp.refused('staff cannot record a website order around Confirm', '00000000-0000-0000-0000-0000000000a3', $$select website_record_sale(gen_random_uuid())$$, 'permission denied');

select pg_temp.eq('with the key, the website finds the shop', pg_temp.website('whoami', '{}')::text, '{"shop": "Test store"}');
select pg_temp.eq('using a website key marks it used', (select (last_used_at is not null)::text from website_keys where key_hint = '0001'), 'true');
select pg_temp.visitor_refused('a made-up website key', $$select website_call('bzw_madeUpKeyThatWasNeverIssued00', 'whoami')$$, 'not valid');
select pg_temp.visitor_refused('a connection key is not a website key', $$select website_call('bzk_ownerKeyForTheTests0000000001', 'whoami')$$, 'not valid');
select pg_temp.visitor_refused('no website key at all', $$select website_call(null, 'whoami')$$, 'not valid');
select pg_temp.website_refused('an action that does not exist', 'refund_everything', '{}', 'Unknown action');
select pg_temp.website_refused('arguments that are not an object', 'stock', '["A"]', 'JSON object');

select pg_temp.eq('stock: what the main shop has of each SKU asked about, and the SKUs no product has', (select (select string_agg((p->>'sku') || ' ' || round((p->>'price')::numeric) || ' ' || (p->>'available'), ', ') from jsonb_array_elements(r->'products') p) || ' missing ' || (r->'missing')::text from (select pg_temp.website('stock', '{"skus": ["B", "A", "NOPE", "A"]}') as r) call), (select string_agg(b.sku || ' ' || round(p.price) || ' ' || greatest(b.on_shelf, 0), ', ' order by b.sku) || ' missing ["NOPE"]' from website_before b join products p on p.id = b.id));
select pg_temp.website_refused('stock for no SKUs', 'stock', '{"skus": []}', '1 to 50');
select pg_temp.website_refused('stock without a list', 'stock', '{"skus": "A"}', 'list of SKUs');
select pg_temp.website_refused('a SKU that is not text', 'stock', '{"skus": [1]}', '1 to 64 characters');

-- The orders the website sends. Made-up people and placeholder numbers only.
create temp table website_orders (reference text primary key, args jsonb not null);
insert into website_orders values
  ('VNX-TEST-0001', '{"reference": "VNX-TEST-0001", "customer": {"name": "Sari Contoh", "phone": "0812 7777 0001"}, "address": "Jl. Contoh No. 1, Bandung, Jawa Barat 40115", "gift_note": "Happy birthday,\nlove from us", "payment_method": "qris", "payment_label": "GoPay", "discount": 39000, "discount_note": "Sniff kit voucher", "delivery_fee": 10000, "total": 471000, "items": [{"sku": "B", "name": "Cedar 50ml", "quantity": 1, "unit_price": 200000}, {"sku": "A", "name": "Amber 50ml", "quantity": 1, "unit_price": 300000}]}'),
  ('VNX-TEST-0002', '{"reference": "VNX-TEST-0002", "customer": {"name": "Budi Contoh", "phone": "+62 812 7777 0002"}, "address": "Jl. Contoh No. 2, Jakarta", "payment_method": "card", "total": 29700000, "items": [{"sku": "A", "name": "Amber 50ml", "quantity": 99, "unit_price": 300000}]}'),
  ('VNX-TEST-0003', '{"reference": "VNX-TEST-0003", "customer": {"name": "Sari Contoh", "phone": "081277770001"}, "address": "Jl. Contoh No. 1, Bandung", "payment_method": "transfer", "payment_label": "BCA virtual account", "total": 159000, "items": [{"sku": "PINK-CLOUDS-50", "name": "Pink Clouds 50ml", "quantity": 1, "unit_price": 159000}]}'),
  ('VNX-TEST-0004', '{"reference": "VNX-TEST-0004", "customer": {"name": "Dian Contoh", "phone": "081277770004"}, "address": "Jl. Contoh No. 4, Surabaya", "payment_method": "other", "total": 3015, "items": [{"sku": "B", "name": "Cedar sample", "quantity": 3, "unit_price": 1005}]}'),
  ('VNX-TEST-0005', '{"reference": "VNX-TEST-0005", "customer": {"name": "Eko Contoh", "phone": "081277770005"}, "address": "Jl. Contoh No. 5, Medan", "payment_method": "card", "discount": 39000, "total": 161000, "items": [{"sku": "B", "name": "Cedar 50ml", "quantity": 1, "unit_price": 200000}]}');

select pg_temp.eq('a paid website order is recorded at once', (select concat_ws(' ', r->>'status', (r->>'number' ~ '^WEB-[0-9]{4}$')::text, nullif(r->>'hold_reason', '')) from (select pg_temp.website('place_order', (select args from website_orders where reference = 'VNX-TEST-0001')) as r) call), 'accepted true');
select pg_temp.eq('it is on the Orders page as a delivery from the website, to the customer added by phone', (select concat_ws(' | ', o.source, o.fulfilment, o.customer_name, o.customer_phone, o.address, c.name, c.phone) from online_orders o join customers c on c.id = o.customer_id where o.external_ref = 'VNX-TEST-0001'), 'website | delivery | Sari Contoh | 6281277770001 | Jl. Contoh No. 1, Bandung, Jawa Barat 40115 | Sari Contoh | 6281277770001');
select pg_temp.eq('its note says how it was paid, the voucher and the card to write', (select note from online_orders where external_ref = 'VNX-TEST-0001'), 'Paid on the website (GoPay), order VNX-TEST-0001. Sniff kit voucher: Rp 39.000 off. Gift card: "Happy birthday, love from us"');
select pg_temp.eq('the sale comes to what was paid, with 11% PPN worked out of the prices', (select concat_ws(' ', round(s.total), round(s.tax), round(s.discount), round(s.delivery_fee), round(s.rounding), s.payment_method, round(s.paid_amount)) from online_orders o join sales s on s.id = o.sale_id where o.external_ref = 'VNX-TEST-0001'), '471000 45685 35135 10000 0 qris 471000');
select pg_temp.eq('the sale lines are the prices without PPN', (select string_agg(p.sku || ' ' || i.quantity || ' ' || round(i.unit_price), ', ' order by p.sku) from online_orders o join sale_items i on i.sale_id = o.sale_id join products p on p.id = i.product_id where o.external_ref = 'VNX-TEST-0001'), 'A 1 270270, B 1 180180');
select pg_temp.eq('one payment of the whole amount, recorded as the owner who made the key', (select count(*) || ' ' || round(sum(sp.amount)) || ' ' || min(sp.payment_method) || ' ' || min(s.user_id::text) from online_orders o join sales s on s.id = o.sale_id join sale_payments sp on sp.sale_id = s.id where o.external_ref = 'VNX-TEST-0001'), '1 471000 qris 00000000-0000-0000-0000-0000000000a1');
select pg_temp.eq('one of each came off the main shop', (select string_agg(sku || ' ' || (on_shelf - main_stock('00000000-0000-0000-0000-0000000000c1', id)), ', ' order by sku) from website_before), 'A 1, B 1');
select pg_temp.eq('sent again (a retry): the same order, and nobody stays signed in', (select concat_ws(' ', r->>'number', coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), 'nobody')) from (select pg_temp.website('place_order', (select args from website_orders where reference = 'VNX-TEST-0001')) as r) call), (select number || ' nobody' from online_orders where external_ref = 'VNX-TEST-0001'));
select pg_temp.eq('... and still one sale', (select count(*)::text from sales where note = (select 'Website order ' || number || ' (VNX-TEST-0001)' from online_orders where external_ref = 'VNX-TEST-0001')), '1');
select pg_temp.eq('the website can ask how its order is going', (select concat_ws(' ', r->>'found', r->>'status', (r->>'accepted_at' is not null)::text) from (select pg_temp.website('order_status', '{"reference": "VNX-TEST-0001"}') as r) call), 'true accepted true');
select pg_temp.eq('an order the shop never got', pg_temp.website('order_status', '{"reference": "VNX-NEVER-SENT"}')::text, '{"found": false}');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select set_online_order_status('00000000-0000-0000-0000-0000000000c1', (select id from online_orders where external_ref = 'VNX-TEST-0001'), 'completed')$$);
select pg_temp.eq('once delivered, the website sees it', pg_temp.website('order_status', '{"reference": "VNX-TEST-0001"}')->>'status', 'completed');

select pg_temp.eq('more than the main shop has: the order waits, with the reason', (select concat_ws(' | ', r->>'status', r->>'hold_reason') from (select pg_temp.website('place_order', (select args from website_orders where reference = 'VNX-TEST-0002')) as r) call), (select 'new | Not enough Amber at the main shop: ' || greatest(main_stock(store_id, id), 0) || ' left, the order needs 99. Add the stock, then confirm the order' from products where id = '00000000-0000-0000-0000-0000000000d1'));
select pg_temp.eq('nothing was recorded for it, and no customer added', (select (o.sale_id is null)::text || ' ' || (select count(*) from customers where phone = '6281277770002') from online_orders o where o.external_ref = 'VNX-TEST-0002'), 'true 0');
select pg_temp.refused('Confirm says why it still cannot be recorded', '00000000-0000-0000-0000-0000000000a3', $$select accept_online_order('00000000-0000-0000-0000-0000000000c1', (select id from online_orders where external_ref = 'VNX-TEST-0002'), true)$$, 'Not enough Amber');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select set_online_order_status('00000000-0000-0000-0000-0000000000c1', (select id from online_orders where external_ref = 'VNX-TEST-0002'), 'cancelled', 'Out of stock, refunded on the website')$$);
select pg_temp.eq('turned down: the website sees why', (select concat_ws(' | ', r->>'status', r->>'cancel_reason') from (select pg_temp.website('order_status', '{"reference": "VNX-TEST-0002"}') as r) call), 'cancelled | Out of stock, refunded on the website');
select pg_temp.eq('sent again once turned down: still turned down, nothing recorded', (select concat_ws(' ', r->>'status', (select count(*) from online_orders where external_ref = 'VNX-TEST-0002' and sale_id is null)) from (select pg_temp.website('place_order', (select args from website_orders where reference = 'VNX-TEST-0002')) as r) call), 'cancelled 1');

select pg_temp.eq('a SKU the catalog does not have: the order waits, with the reason', (select concat_ws(' | ', r->>'status', r->>'hold_reason') from (select pg_temp.website('place_order', (select args from website_orders where reference = 'VNX-TEST-0003')) as r) call), 'new | No product in the catalog has the SKU PINK-CLOUDS-50. Give the product that SKU, then confirm the order');
insert into public.products (id, store_id, name, sku, price, cost) values ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000c1', 'Pink Clouds', 'PINK-CLOUDS-50', 159000, 60000);
insert into public.inventory (store_id, product_id, quantity) values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d3', 3);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', $$select accept_online_order('00000000-0000-0000-0000-0000000000c1', (select id from online_orders where external_ref = 'VNX-TEST-0003'), false, 'cash')$$);
select pg_temp.eq('once a product has that SKU, Confirm records it the website''s way: paid, by transfer', (select concat_ws(' ', o.status, round(s.total), round(s.tax), round(s.discount), s.payment_method, round(s.paid_amount), (o.hold_reason = '')::text) from online_orders o join sales s on s.id = o.sale_id where o.external_ref = 'VNX-TEST-0003'), 'accepted 159000 15757 0 transfer 159000 true');
select pg_temp.eq('to the same customer, found by phone', (select count(*)::text from customers where phone = '6281277770001'), '1');

select pg_temp.eq('prices that round down too far are rounded up, and the discount takes the difference', (select r->>'status' from (select pg_temp.website('place_order', (select args from website_orders where reference = 'VNX-TEST-0004')) as r) call), 'accepted');
select pg_temp.eq('... so the sale still comes to what was paid', (select concat_ws(' ', round(s.total), round(s.tax), round(s.discount), s.payment_method, (select string_agg(round(unit_price)::text, ' ') from sale_items where sale_id = s.id)) from online_orders o join sales s on s.id = o.sale_id where o.external_ref = 'VNX-TEST-0004'), '3015 299 2 other 906');

update public.store_settings set tax_pct = 0 where store_id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.eq('with no PPN set up, a website order is recorded too', (select r->>'status' from (select pg_temp.website('place_order', (select args from website_orders where reference = 'VNX-TEST-0005')) as r) call), 'accepted');
select pg_temp.eq('... at the website''s prices and discount, with no tax', (select concat_ws(' ', round(s.total), round(s.tax), round(s.discount), s.payment_method, (select string_agg(round(unit_price)::text, ' ') from sale_items where sale_id = s.id)) from online_orders o join sales s on s.id = o.sale_id where o.external_ref = 'VNX-TEST-0005'), '161000 0 39000 card 200000');

select pg_temp.website_refused('an order number with spaces', 'place_order', '{"reference": "VNX 0001"}', 'reference must be');
select pg_temp.website_refused('a phone number from another country', 'place_order', '{"reference": "VNX-TEST-0099", "customer": {"name": "Ana Contoh", "phone": "+65 8123 4567"}, "address": "Jl. Contoh", "payment_method": "card", "total": 159000, "items": [{"sku": "A", "name": "Amber", "quantity": 1, "unit_price": 159000}]}', 'Indonesian phone');
select pg_temp.website_refused('no address', 'place_order', '{"reference": "VNX-TEST-0099", "customer": {"name": "Ana Contoh", "phone": "081277770099"}, "address": "  ", "payment_method": "card", "total": 159000, "items": [{"sku": "A", "name": "Amber", "quantity": 1, "unit_price": 159000}]}', 'address must be');
select pg_temp.website_refused('cash, which a website cannot take', 'place_order', '{"reference": "VNX-TEST-0099", "customer": {"name": "Ana Contoh", "phone": "081277770099"}, "address": "Jl. Contoh", "payment_method": "cash", "total": 159000, "items": [{"sku": "A", "name": "Amber", "quantity": 1, "unit_price": 159000}]}', 'payment_method must be');
select pg_temp.website_refused('a total that does not add up', 'place_order', '{"reference": "VNX-TEST-0099", "customer": {"name": "Ana Contoh", "phone": "081277770099"}, "address": "Jl. Contoh", "payment_method": "card", "total": 150000, "items": [{"sku": "A", "name": "Amber", "quantity": 1, "unit_price": 159000}]}', 'total must be the items');
select pg_temp.website_refused('a discount larger than the items', 'place_order', '{"reference": "VNX-TEST-0099", "customer": {"name": "Ana Contoh", "phone": "081277770099"}, "address": "Jl. Contoh", "payment_method": "card", "discount": 200000, "total": 0, "items": [{"sku": "A", "name": "Amber", "quantity": 1, "unit_price": 159000}]}', 'discount cannot be more');
select pg_temp.website_refused('a line with no price', 'place_order', '{"reference": "VNX-TEST-0099", "customer": {"name": "Ana Contoh", "phone": "081277770099"}, "address": "Jl. Contoh", "payment_method": "card", "total": 0, "items": [{"sku": "A", "name": "Amber", "quantity": 1}]}', 'Each item needs');
select pg_temp.website_refused('a quantity of 0', 'place_order', '{"reference": "VNX-TEST-0099", "customer": {"name": "Ana Contoh", "phone": "081277770099"}, "address": "Jl. Contoh", "payment_method": "card", "total": 0, "items": [{"sku": "A", "name": "Amber", "quantity": 0, "unit_price": 159000}]}', 'Each item needs');
select pg_temp.website_refused('half a rupiah', 'place_order', '{"reference": "VNX-TEST-0099", "customer": {"name": "Ana Contoh", "phone": "081277770099"}, "address": "Jl. Contoh", "payment_method": "card", "total": 159000.5, "items": [{"sku": "A", "name": "Amber", "quantity": 1, "unit_price": 159000.5}]}', 'whole rupiah');
select pg_temp.website_refused('an empty order', 'place_order', '{"reference": "VNX-TEST-0099", "customer": {"name": "Ana Contoh", "phone": "081277770099"}, "address": "Jl. Contoh", "payment_method": "card", "total": 0, "items": []}', 'items must be a list');
select pg_temp.eq('refused orders leave nothing behind', (select count(*)::text from online_orders where external_ref = 'VNX-TEST-0099'), '0');

update public.organization_members set role = 'manager' where user_id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.website_refused('a website key stops working once its maker is no longer the owner', 'whoami', '{}', 'not valid');
update public.organization_members set role = 'owner' where user_id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.refused('a manager cannot revoke a website key', '00000000-0000-0000-0000-0000000000a2', $$select revoke_website_key('00000000-0000-0000-0000-0000000000c1', (select id from website_keys where key_hint = '0001'))$$, 'Only the owner');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select revoke_website_key('00000000-0000-0000-0000-0000000000c1', (select id from website_keys where key_hint = '0001'))$$);
select pg_temp.website_refused('a revoked website key stops working', 'whoami', '{}', 'not valid');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', $$select count(create_website_key('00000000-0000-0000-0000-0000000000c1', 'Spare ' || n, encode(sha256(convert_to('bzw_spareWebsiteKeyForTests000' || n, 'UTF8')), 'hex'), '')) from generate_series(1, 3) n$$);
select pg_temp.refused('a shop has 3 website keys at most (revoked ones do not count)', '00000000-0000-0000-0000-0000000000a1', $$select create_website_key('00000000-0000-0000-0000-0000000000c1', 'One too many', encode(sha256(convert_to('bzw_oneTooManyWebsiteKey00000001', 'UTF8')), 'hex'), '')$$, '3 website keys');
delete from public.website_keys;
update public.store_settings s set tax_pct = w.tax_pct, rounding_step = w.rounding_step from website_saved w where s.store_id = '00000000-0000-0000-0000-0000000000c1';

\echo '== All checks passed'
