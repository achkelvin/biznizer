// Money owed both ways: customers who took goods and pay later (receivables, "piutang"), and
// supplier bills the business has not paid yet (payables, "utang").

import {
  demoCreatePayable,
  demoDeletePayable,
  demoGetPayables,
  demoGetReceivables,
  demoGetSalePayments,
  demoPayPayable,
  demoRecordSalePayment,
} from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { PaymentMethod } from "@/lib/sales/repository";
import type { SalePayment } from "@/lib/shifts/repository";
import { createClient } from "@/lib/supabase/client";

export type Receivable = {
  saleId: string;
  createdAt: string;
  customerId: string | null;
  customerName: string | null;
  total: number;
  paid: number;
  /** When the customer promised to pay, YYYY-MM-DD, or null. */
  dueOn: string | null;
};

export type Payable = {
  id: string;
  supplierId: string | null;
  supplierName: string | null;
  description: string;
  amount: number;
  paid: number;
  dueOn: string | null;
  createdAt: string;
  /** Set when the bill is for a material purchase marked "not paid yet": that purchase. */
  materialMovementId?: string | null;
  /** Set when the bill is for a supplier's consigned goods that sold: that consignment. */
  consignmentId?: string | null;
};

export type PayablePayment = { id: string; payableId: string; amount: number; method: PaymentMethod; paidAt: string };

export type PayableInput = { supplierId: string | null; description: string; amount: number; dueOn: string | null; materialMovementId?: string | null };

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

const PAGE_SIZE = 1000;

/** Sales not fully paid yet, oldest first, so the longest-waiting comes first. */
export async function getReceivables(): Promise<Receivable[]> {
  if (isAuthDisabled()) return demoGetReceivables();
  const storeId = getStoreId();
  if (!storeId) return [];
  const supabase = createClient();
  const rows: Array<{ id: string; created_at: string; customer_id: string | null; total: number | string; paid_amount: number | string; due_on: string | null }> = [];
  for (let page = 0; ; page += 1) {
    const { data, error } = await supabase.from("sales").select("id, created_at, customer_id, total, paid_amount, due_on").eq("store_id", storeId).gt("owed", 0).order("created_at").range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  const customerIds = Array.from(new Set(rows.map((row) => row.customer_id).filter((id): id is string => Boolean(id))));
  const { data: customers, error } = customerIds.length ? await supabase.from("customers").select("id, name").in("id", customerIds) : { data: [], error: null };
  if (error) throw error;
  const names = new Map((customers ?? []).map((customer) => [customer.id, customer.name]));
  return rows.map((row) => ({ saleId: row.id, createdAt: row.created_at, customerId: row.customer_id, customerName: row.customer_id ? names.get(row.customer_id) ?? null : null, total: Number(row.total), paid: Number(row.paid_amount), dueOn: row.due_on }));
}

/** Every payment taken for one sale, oldest first. */
export async function getSalePayments(saleId: string): Promise<SalePayment[]> {
  if (isAuthDisabled()) return demoGetSalePayments(saleId);
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("sale_payments").select("id, sale_id, amount, payment_method, paid_at, shift_id").eq("store_id", storeId).eq("sale_id", saleId).order("paid_at");
  if (error) throw error;
  return (data ?? []).map((row) => ({ id: row.id, saleId: row.sale_id, amount: Number(row.amount), method: row.payment_method, paidAt: row.paid_at, shiftId: row.shift_id }));
}

/** A customer paying (part of) what they still owe on a sale. Counted in the shift open at the shop it is taken at ("" is the main shop). */
export async function recordSalePayment(saleId: string, amount: number, method: PaymentMethod, locationId = "") {
  if (!(amount > 0)) throw new Error("Enter an amount above zero.");
  if (isAuthDisabled()) return demoRecordSalePayment(saleId, amount, method, locationId);
  const { error } = await createClient().rpc("record_sale_payment", { target_store_id: requireStore("recording payments"), target_sale_id: saleId, target_amount: amount, target_payment_method: method, ...(locationId ? { target_location_id: locationId } : {}) });
  if (error) throw error;
}

/** Supplier bills. With `includePaid` false, only the ones still owed. Newest first. */
export async function getPayables(includePaid = false): Promise<Payable[]> {
  if (isAuthDisabled()) return demoGetPayables(includePaid);
  const storeId = getStoreId();
  if (!storeId) return [];
  const supabase = createClient();
  let query = supabase.from("payables").select("id, supplier_id, description, amount, paid_amount, due_on, created_at").eq("store_id", storeId).order("created_at", { ascending: false }).limit(500);
  if (!includePaid) query = query.gt("owed", 0);
  const [{ data, error }, { data: suppliers, error: suppliersError }] = await Promise.all([query, supabase.from("suppliers").select("id, name").eq("store_id", storeId)]);
  if (error) throw error;
  if (suppliersError) throw suppliersError;
  const names = new Map((suppliers ?? []).map((supplier) => [supplier.id, supplier.name]));
  return (data ?? []).map((row) => ({ id: row.id, supplierId: row.supplier_id, supplierName: row.supplier_id ? names.get(row.supplier_id) ?? null : null, description: row.description, amount: Number(row.amount), paid: Number(row.paid_amount), dueOn: row.due_on, createdAt: row.created_at }));
}

export async function createPayable(input: PayableInput) {
  if (!input.description.trim()) throw new Error("Describe what the bill is for.");
  if (!(input.amount > 0)) throw new Error("Enter an amount above zero.");
  const values = { ...input, description: input.description.trim(), dueOn: input.dueOn || null, materialMovementId: input.materialMovementId ?? null };
  if (isAuthDisabled()) return demoCreatePayable(values);
  const storeId = requireStore("adding bills");
  const { data: { user } } = await createClient().auth.getUser();
  if (!user) throw new Error("Sign in before adding a bill.");
  const { error } = await createClient().from("payables").insert({ store_id: storeId, supplier_id: values.supplierId, description: values.description, amount: values.amount, due_on: values.dueOn, material_movement_id: values.materialMovementId, created_by: user.id });
  if (error) throw error;
}

/** Deletes a bill and its payments. */
export async function deletePayable(payableId: string) {
  if (isAuthDisabled()) return demoDeletePayable(payableId);
  const { error } = await createClient().from("payables").delete().eq("store_id", requireStore("deleting bills")).eq("id", payableId);
  if (error) throw error;
}

export async function payPayable(payableId: string, amount: number, method: PaymentMethod) {
  if (!(amount > 0)) throw new Error("Enter an amount above zero.");
  if (isAuthDisabled()) return demoPayPayable(payableId, amount, method);
  const { error } = await createClient().rpc("pay_payable", { target_store_id: requireStore("paying bills"), target_payable_id: payableId, target_amount: amount, target_payment_method: method });
  if (error) throw error;
}
