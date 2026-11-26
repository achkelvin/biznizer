// Customers and their member discount. Visit counts and spend are worked out from sales,
// so they can never drift from what was actually sold.

import { demoCreateCustomer, demoDeleteCustomer, demoGetCustomers, demoGetCustomerSales, demoUpdateCustomer } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export type Customer = {
  id: string;
  name: string;
  phone: string;
  notes: string;
  /** Member discount taken off the whole sale, 0 to 100. 0 means a regular customer. */
  discountPct: number;
};

export type CustomerInput = Omit<Customer, "id">;

export type CustomerStats = { visits: number; spent: number; discounts: number; lastVisit: string | null };

/** The sale fields customer stats need. */
export type CustomerSale = { customerId: string; total: number; discount: number; createdAt: string };

type CustomerRow = { id: string; name: string; phone: string; notes: string; discount_pct: number | string };

function validate(input: CustomerInput) {
  if (!input.name.trim()) throw new Error("Enter the customer's name.");
  if (!(input.discountPct >= 0 && input.discountPct <= 100)) throw new Error("The discount must be between 0 and 100%.");
}

const clean = (input: CustomerInput): CustomerInput => ({ name: input.name.trim(), phone: input.phone.trim(), notes: input.notes.trim(), discountPct: input.discountPct });

export async function getCustomers(): Promise<Customer[]> {
  if (isAuthDisabled()) return demoGetCustomers();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("customers").select("id, name, phone, notes, discount_pct").eq("store_id", storeId).order("name");
  if (error) throw error;
  return (data as CustomerRow[]).map((row) => ({ id: row.id, name: row.name, phone: row.phone, notes: row.notes, discountPct: Number(row.discount_pct) }));
}

/** Adds a customer and returns it, so the POS can select a customer it just added. */
export async function createCustomer(input: CustomerInput): Promise<Customer> {
  validate(input);
  if (isAuthDisabled()) return demoCreateCustomer(clean(input));
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before adding customers.");
  const values = clean(input);
  const { data, error } = await createClient().from("customers").insert({ store_id: storeId, name: values.name, phone: values.phone, notes: values.notes, discount_pct: values.discountPct }).select("id").single();
  if (error) throw error;
  return { id: data.id, ...values };
}

export async function updateCustomer(customerId: string, input: CustomerInput) {
  validate(input);
  if (isAuthDisabled()) return demoUpdateCustomer(customerId, clean(input));
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before editing customers.");
  const values = clean(input);
  const { error } = await createClient().from("customers").update({ name: values.name, phone: values.phone, notes: values.notes, discount_pct: values.discountPct }).eq("store_id", storeId).eq("id", customerId);
  if (error) throw error;
}

/** Deletes a customer. Their past sales are kept and show no customer. */
export async function deleteCustomer(customerId: string) {
  if (isAuthDisabled()) return demoDeleteCustomer(customerId);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before deleting customers.");
  const { error } = await createClient().from("customers").delete().eq("store_id", storeId).eq("id", customerId);
  if (error) throw error;
}

const PAGE_SIZE = 1000;

/** Visits, spend, discount given and last visit for every customer who has bought something. */
export async function getCustomerStats(): Promise<Map<string, CustomerStats>> {
  let sales: CustomerSale[] = [];
  if (isAuthDisabled()) {
    sales = await demoGetCustomerSales();
  } else {
    const storeId = getStoreId();
    if (!storeId) return new Map();
    for (let page = 0; ; page += 1) {
      const { data, error } = await createClient().from("sales").select("customer_id, total, discount, created_at").eq("store_id", storeId).not("customer_id", "is", null).range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
      if (error) throw error;
      sales.push(...data.map((row) => ({ customerId: row.customer_id as string, total: Number(row.total), discount: Number(row.discount), createdAt: row.created_at as string })));
      if (data.length < PAGE_SIZE) break;
    }
  }

  const stats = new Map<string, CustomerStats>();
  for (const sale of sales) {
    const row = stats.get(sale.customerId) ?? { visits: 0, spent: 0, discounts: 0, lastVisit: null };
    row.visits += 1;
    row.spent += sale.total;
    row.discounts += sale.discount;
    if (!row.lastVisit || sale.createdAt > row.lastVisit) row.lastVisit = sale.createdAt;
    stats.set(sale.customerId, row);
  }
  return stats;
}
