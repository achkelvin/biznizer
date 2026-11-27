// Customer tiers (for example Silver, Gold, Reseller): a member discount and, if set, a price
// list for every customer put in the tier.
//
// A customer's discount is the bigger of their tier's discount and their own discount, so a
// personal deal is never lost by joining a tier. Spend to reach is a suggestion: the Customers
// page shows who has spent enough to move up; nobody is moved without a click.

import { demoCreateTier, demoDeleteTier, demoGetTiers, demoUpdateTier } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export type CustomerTier = {
  id: string;
  name: string;
  /** Taken off the whole sale, 0 to 100. */
  discountPct: number;
  /** The price list this tier pays, or null for normal prices. */
  priceLevelId: string | null;
  /** Total a customer should have spent (rupiah) to be moved up to this tier. 0 means given by hand. */
  minSpend: number;
  active: boolean;
};

export type TierInput = Omit<CustomerTier, "id">;

/** The fields of a customer the tier rules need. */
type Member = { tierId: string | null; discountPct: number };

/** Tiers from the first to reach to the last, then by name. */
export const sortTiers = (tiers: CustomerTier[]) => [...tiers].sort((left, right) => left.minSpend - right.minSpend || left.name.localeCompare(right.name));

/** The customer's tier, if it is switched on. */
export const tierOf = (customer: Member | null | undefined, tiers: CustomerTier[]) => (customer?.tierId ? tiers.find((tier) => tier.id === customer.tierId && tier.active) ?? null : null);

/** The member discount for this customer: the bigger of their tier's and their own. */
export const memberDiscountPct = (customer: Member | null | undefined, tiers: CustomerTier[]) => (customer ? Math.max(customer.discountPct, tierOf(customer, tiers)?.discountPct ?? 0) : 0);

/** The price list this customer pays, from their tier, or null for normal prices. */
export const customerPriceLevelId = (customer: Member | null | undefined, tiers: CustomerTier[]) => tierOf(customer, tiers)?.priceLevelId ?? null;

/**
 * The highest tier this customer has spent enough for, when it is above their current tier.
 * Null when there is nothing to suggest. Tiers with no spend to reach are never suggested.
 */
export function tierToReach(customer: Member, spent: number, tiers: CustomerTier[]) {
  const current = tierOf(customer, tiers);
  const reached = sortTiers(tiers).filter((tier) => tier.active && tier.minSpend > 0 && tier.minSpend <= spent).pop();
  if (!reached || reached.id === current?.id) return null;
  return current && current.minSpend >= reached.minSpend ? null : reached;
}

function validate(input: TierInput) {
  if (!input.name.trim()) throw new Error("Enter a name for the tier.");
  if (!(input.discountPct >= 0 && input.discountPct <= 100)) throw new Error("The discount must be between 0 and 100%.");
  if (!(input.minSpend >= 0)) throw new Error("Spend to reach cannot be negative.");
}

const clean = (input: TierInput): TierInput => ({ ...input, name: input.name.trim(), priceLevelId: input.priceLevelId || null });

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

function nameTaken(error: { code?: string } | null, name: string) {
  return error?.code === "23505" ? new Error(`A tier named ${name} already exists.`) : error;
}

type TierRow = { id: string; name: string; discount_pct: number | string; price_level_id: string | null; min_spend: number | string; active: boolean };

const toRow = (input: TierInput) => ({ name: input.name, discount_pct: input.discountPct, price_level_id: input.priceLevelId, min_spend: input.minSpend, active: input.active });

export async function getTiers(): Promise<CustomerTier[]> {
  if (isAuthDisabled()) return demoGetTiers();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("customer_tiers").select("id, name, discount_pct, price_level_id, min_spend, active").eq("store_id", storeId);
  if (error) throw error;
  return sortTiers((data as TierRow[]).map((row) => ({ id: row.id, name: row.name, discountPct: Number(row.discount_pct), priceLevelId: row.price_level_id, minSpend: Number(row.min_spend), active: row.active })));
}

export async function createTier(input: TierInput) {
  validate(input);
  const values = clean(input);
  if (isAuthDisabled()) return demoCreateTier(values);
  const { error } = await createClient().from("customer_tiers").insert({ store_id: requireStore("adding tiers"), ...toRow(values) });
  if (error) throw nameTaken(error, values.name);
}

export async function updateTier(tierId: string, input: TierInput) {
  validate(input);
  const values = clean(input);
  if (isAuthDisabled()) return demoUpdateTier(tierId, values);
  const { error } = await createClient().from("customer_tiers").update(toRow(values)).eq("store_id", requireStore("editing tiers")).eq("id", tierId);
  if (error) throw nameTaken(error, values.name);
}

/** Deletes a tier. Its customers keep their own discount and leave the tier. */
export async function deleteTier(tierId: string) {
  if (isAuthDisabled()) return demoDeleteTier(tierId);
  const { error } = await createClient().from("customer_tiers").delete().eq("store_id", requireStore("deleting tiers")).eq("id", tierId);
  if (error) throw error;
}
