// Customers, their member discount and their tier (see src/lib/tiers/repository.ts). Visit
// counts and spend are worked out from sales, so they can never drift from what was actually sold.

import { demoCreateCustomer, demoDeleteCustomer, demoGetCustomers, demoGetCustomerSales, demoGetLoyaltySettings, demoSaveLoyaltySettings, demoUpdateCustomer } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export type Customer = {
  id: string;
  name: string;
  phone: string;
  notes: string;
  /** The customer's own member discount, 0 to 100. Their tier's discount is used instead when it is bigger. */
  discountPct: number;
  /** The customer tier, or null. */
  tierId: string | null;
  /** Loyalty points balance. Only sales change it: earned on each sale, spent as a discount. */
  points: number;
  /** Stamp card balance, full cards included. Only sales change it. */
  stamps: number;
};

export type CustomerInput = Pick<Customer, "name" | "phone" | "notes" | "discountPct"> & { tierId?: string | null };

export type CustomerStats = { visits: number; spent: number; discounts: number; lastVisit: string | null };

/** The sale fields customer stats need. */
export type CustomerSale = { customerId: string; total: number; discount: number; createdAt: string };

type CustomerRow = { id: string; name: string; phone: string; notes: string; discount_pct: number | string; points: number | null; tier_id: string | null; stamps?: number | null };

function validate(input: CustomerInput) {
  if (!input.name.trim()) throw new Error("Enter the customer's name.");
  if (!(input.discountPct >= 0 && input.discountPct <= 100)) throw new Error("The discount must be between 0 and 100%.");
}

const clean = (input: CustomerInput): CustomerInput & { tierId: string | null } => ({ name: input.name.trim(), phone: input.phone.trim(), notes: input.notes.trim(), discountPct: input.discountPct, tierId: input.tierId || null });

export async function getCustomers(): Promise<Customer[]> {
  if (isAuthDisabled()) return demoGetCustomers();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("customers").select("id, name, phone, notes, discount_pct, points, tier_id, stamps").eq("store_id", storeId).order("name");
  if (error) throw error;
  return (data as CustomerRow[]).map((row) => ({ id: row.id, name: row.name, phone: row.phone, notes: row.notes, discountPct: Number(row.discount_pct), points: Number(row.points ?? 0), tierId: row.tier_id ?? null, stamps: Number(row.stamps ?? 0) }));
}

/** Adds a customer and returns it, so the POS can select a customer it just added. */
export async function createCustomer(input: CustomerInput): Promise<Customer> {
  validate(input);
  if (isAuthDisabled()) return demoCreateCustomer(clean(input));
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before adding customers.");
  const values = clean(input);
  const { data, error } = await createClient().from("customers").insert({ store_id: storeId, name: values.name, phone: values.phone, notes: values.notes, discount_pct: values.discountPct, tier_id: values.tierId }).select("id").single();
  if (error) throw error;
  return { id: data.id, ...values, points: 0, stamps: 0 };
}

export async function updateCustomer(customerId: string, input: CustomerInput) {
  validate(input);
  if (isAuthDisabled()) return demoUpdateCustomer(customerId, clean(input));
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before editing customers.");
  const values = clean(input);
  const { error } = await createClient().from("customers").update({ name: values.name, phone: values.phone, notes: values.notes, discount_pct: values.discountPct, tier_id: values.tierId }).eq("store_id", storeId).eq("id", customerId);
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

// ---------- Loyalty points ----------

export type LoyaltySettings = {
  enabled: boolean;
  /** Spend (rupiah) that earns one point. */
  spendPerPoint: number;
  /** What one point is worth (rupiah) when spent as a discount. */
  pointValue: number;
};

/** Used when a store has not set up points yet: switched off, 1 point per Rp 10.000, worth Rp 100. */
export const DEFAULT_LOYALTY: LoyaltySettings = { enabled: false, spendPerPoint: 10000, pointValue: 100 };

/** Points a customer earns on a sale. The database works this out again when the sale is saved. */
export function pointsEarned(total: number, settings: LoyaltySettings) {
  if (!settings.enabled || !(settings.spendPerPoint > 0) || !(total > 0)) return 0;
  // The small nudge stops 9.9999999 from rounding down to 9 when the spend is an exact multiple.
  return Math.floor(total / settings.spendPerPoint + 1e-9);
}

/** The most points that can be spent: limited by the balance and by what is left to pay. */
export function maxRedeemable(amountLeft: number, balance: number, settings: LoyaltySettings) {
  if (!settings.enabled || !(settings.pointValue > 0) || !(amountLeft > 0)) return 0;
  return Math.max(0, Math.min(balance, Math.floor(amountLeft / settings.pointValue + 1e-9)));
}

export async function getLoyaltySettings(): Promise<LoyaltySettings> {
  if (isAuthDisabled()) return demoGetLoyaltySettings();
  const storeId = getStoreId();
  if (!storeId) return DEFAULT_LOYALTY;
  const { data, error } = await createClient().from("loyalty_settings").select("enabled, spend_per_point, point_value").eq("store_id", storeId).maybeSingle();
  if (error) throw error;
  return data ? { enabled: data.enabled, spendPerPoint: Number(data.spend_per_point), pointValue: Number(data.point_value) } : DEFAULT_LOYALTY;
}

export async function saveLoyaltySettings(settings: LoyaltySettings) {
  if (!(settings.spendPerPoint > 0)) throw new Error("Spend per point must be above zero.");
  if (!(settings.pointValue >= 0)) throw new Error("A point's value cannot be negative.");
  if (isAuthDisabled()) return demoSaveLoyaltySettings(settings);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before changing loyalty settings.");
  const { error } = await createClient().from("loyalty_settings").upsert({ store_id: storeId, enabled: settings.enabled, spend_per_point: settings.spendPerPoint, point_value: settings.pointValue, updated_at: new Date().toISOString() });
  if (error) throw error;
}
