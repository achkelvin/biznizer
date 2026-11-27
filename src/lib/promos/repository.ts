// Product promos (a % or an amount off one product between two dates) and the stamp card
// (stamps on each sale, a full card is worth an amount off a later sale).
//
// Promo prices are worked out here and used by the POS as the item's price, so the database
// needs no promo rules of its own: record_sale() records each item at the price it was sold at.
// Stamps are counted by record_sale() when the sale is saved, with the same rules as below.

import { demoCreatePromo, demoDeletePromo, demoGetPromos, demoGetStampSettings, demoSaveStampSettings, demoUpdatePromo } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

// ---------- Product promos ----------

export type PromoKind = "percent" | "fixed";

export type ProductPromo = {
  id: string;
  productId: string;
  /** Shown on the POS card, e.g. "Payday sale". May be empty. */
  name: string;
  kind: PromoKind;
  /** A percentage (1 to 100) or an amount in rupiah, off each unit. */
  value: number;
  /** First and last day, YYYY-MM-DD, both included. Null means no limit. */
  startsOn: string | null;
  endsOn: string | null;
  /** Switched off promos are kept but not used. */
  active: boolean;
};

export type PromoInput = Omit<ProductPromo, "id">;

export type PromoStatus = "live" | "scheduled" | "ended" | "off";

/** Whether a promo is running on a day (YYYY-MM-DD). */
export function promoStatus(promo: ProductPromo, today: string): PromoStatus {
  if (!promo.active) return "off";
  if (promo.startsOn && today < promo.startsOn) return "scheduled";
  if (promo.endsOn && today > promo.endsOn) return "ended";
  return "live";
}

/** A unit price after a promo, in whole rupiah and never below zero. */
export function promoPrice(price: number, promo: Pick<ProductPromo, "kind" | "value">) {
  const off = promo.kind === "percent" ? Math.round((price * promo.value) / 100) : Math.round(promo.value);
  return Math.max(0, price - off);
}

/** The running promo that gives a product its lowest price, or null when none is running. */
export function bestPromo(promos: ProductPromo[], productId: string, price: number, today: string): ProductPromo | null {
  let best: ProductPromo | null = null;
  for (const promo of promos) {
    if (promo.productId !== productId || promoStatus(promo, today) !== "live") continue;
    if (!best || promoPrice(price, promo) < promoPrice(price, best)) best = promo;
  }
  return best && promoPrice(price, best) < price ? best : null;
}

function validatePromo(input: PromoInput): PromoInput {
  if (!input.productId) throw new Error("Choose a product.");
  if (!(input.value > 0)) throw new Error("Enter how much the promo takes off.");
  if (input.kind === "percent" && input.value > 100) throw new Error("A percentage cannot be more than 100.");
  const startsOn = input.startsOn || null;
  const endsOn = input.endsOn || null;
  if (startsOn && endsOn && endsOn < startsOn) throw new Error("The last day must be on or after the first day.");
  return { ...input, name: input.name.trim(), value: input.kind === "fixed" ? Math.round(input.value) : input.value, startsOn, endsOn };
}

type PromoRow = { id: string; product_id: string; name: string; kind: PromoKind; value: number | string; starts_on: string | null; ends_on: string | null; active: boolean };

export async function getPromos(): Promise<ProductPromo[]> {
  if (isAuthDisabled()) return demoGetPromos();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("product_promos").select("id, product_id, name, kind, value, starts_on, ends_on, active").eq("store_id", storeId).order("created_at", { ascending: false });
  if (error) throw error;
  return (data as PromoRow[]).map((row) => ({ id: row.id, productId: row.product_id, name: row.name, kind: row.kind, value: Number(row.value), startsOn: row.starts_on, endsOn: row.ends_on, active: row.active }));
}

const toRow = (input: PromoInput) => ({ product_id: input.productId, name: input.name, kind: input.kind, value: input.value, starts_on: input.startsOn, ends_on: input.endsOn, active: input.active });

export async function createPromo(input: PromoInput) {
  const values = validatePromo(input);
  if (isAuthDisabled()) return demoCreatePromo(values);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before adding promos.");
  const { error } = await createClient().from("product_promos").insert({ store_id: storeId, ...toRow(values) });
  if (error) throw error;
}

export async function updatePromo(promoId: string, input: PromoInput) {
  const values = validatePromo(input);
  if (isAuthDisabled()) return demoUpdatePromo(promoId, values);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before changing promos.");
  const { error } = await createClient().from("product_promos").update(toRow(values)).eq("store_id", storeId).eq("id", promoId);
  if (error) throw error;
}

/** Deletes a promo. Sales already made keep the price they were sold at. */
export async function deletePromo(promoId: string) {
  if (isAuthDisabled()) return demoDeletePromo(promoId);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before deleting promos.");
  const { error } = await createClient().from("product_promos").delete().eq("store_id", storeId).eq("id", promoId);
  if (error) throw error;
}

// ---------- Stamp card ----------

export type StampSettings = {
  enabled: boolean;
  /** Stamps that fill one card. */
  stampsNeeded: number;
  /** item: one stamp for each item bought. sale: one stamp per sale of at least minSpend. */
  earnPer: "item" | "sale";
  /** For earnPer "sale": the least a sale must come to, before tax (rupiah). */
  minSpend: number;
  /** What a full card takes off a sale (rupiah). */
  reward: number;
};

/** Used when a store has not set up a stamp card: switched off, 10 stamps, one per item. */
export const DEFAULT_STAMPS: StampSettings = { enabled: false, stampsNeeded: 10, earnPer: "item", minSpend: 0, reward: 0 };

/**
 * Stamps a sale earns. `itemCount` is the number of items, `spent` what the customer pays
 * before tax. Only sales with a customer earn stamps. record_sale() works this out again.
 */
export function stampsEarned(itemCount: number, spent: number, settings: StampSettings) {
  if (!settings.enabled) return 0;
  if (settings.earnPer === "sale") return spent >= settings.minSpend ? 1 : 0;
  return Math.max(0, itemCount);
}

/** Full cards in a stamp balance. */
export function fullCards(balance: number, settings: StampSettings) {
  if (!settings.enabled || !(settings.stampsNeeded > 0)) return 0;
  return Math.floor(balance / settings.stampsNeeded);
}

export async function getStampSettings(): Promise<StampSettings> {
  if (isAuthDisabled()) return demoGetStampSettings();
  const storeId = getStoreId();
  if (!storeId) return DEFAULT_STAMPS;
  const { data, error } = await createClient().from("stamp_settings").select("enabled, stamps_needed, earn_per, min_spend, reward").eq("store_id", storeId).maybeSingle();
  if (error) throw error;
  return data ? { enabled: data.enabled, stampsNeeded: data.stamps_needed, earnPer: data.earn_per, minSpend: Number(data.min_spend), reward: Number(data.reward) } : DEFAULT_STAMPS;
}

export async function saveStampSettings(settings: StampSettings) {
  if (!(Number.isInteger(settings.stampsNeeded) && settings.stampsNeeded >= 1 && settings.stampsNeeded <= 100)) throw new Error("A card needs between 1 and 100 stamps.");
  if (!(settings.minSpend >= 0)) throw new Error("The minimum spend cannot be negative.");
  if (!(settings.reward >= 0)) throw new Error("The reward cannot be negative.");
  if (settings.enabled && !(settings.reward > 0)) throw new Error("Enter what a full card is worth.");
  const values: StampSettings = { ...settings, minSpend: Math.round(settings.minSpend), reward: Math.round(settings.reward) };
  if (isAuthDisabled()) return demoSaveStampSettings(values);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before changing the stamp card.");
  const { error } = await createClient().from("stamp_settings").upsert({ store_id: storeId, enabled: values.enabled, stamps_needed: values.stampsNeeded, earn_per: values.earnPer, min_spend: values.minSpend, reward: values.reward, updated_at: new Date().toISOString() });
  if (error) throw error;
}
