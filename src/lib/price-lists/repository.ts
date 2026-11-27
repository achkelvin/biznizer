// Price lists: other prices for the same products, for example a reseller or marketplace price.
//
// A product with no price on a list sells at its normal (catalog) price. The POS and invoices
// use the price list of the customer's tier, and the cashier can also pick one by hand. A sale
// records each item at the price it was sold at, so changing a list later does not change
// past sales.

import { demoCreatePriceLevel, demoDeletePriceLevel, demoGetPriceLevels, demoRenamePriceLevel, demoSaveLevelPrices } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export type PriceLevel = {
  id: string;
  name: string;
  /** Rupiah price by product id. Products not in here sell at their normal price. */
  prices: Record<string, number>;
};

/** What a product costs on a price list, or its normal price with no list or no list price. */
export const levelPrice = (product: { id: string; price: number }, level: PriceLevel | null | undefined) => level?.prices[product.id] ?? product.price;

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

/** Supabase reports a taken name as a unique violation; say it plainly. */
function nameTaken(error: { code?: string } | null, name: string) {
  return error?.code === "23505" ? new Error(`A price list named ${name} already exists.`) : error;
}

type LevelRow = { id: string; name: string; product_prices: Array<{ product_id: string; price: number | string }> };

export async function getPriceLevels(): Promise<PriceLevel[]> {
  if (isAuthDisabled()) return demoGetPriceLevels();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("price_levels").select("id, name, product_prices(product_id, price)").eq("store_id", storeId).order("name");
  if (error) throw error;
  return (data as unknown as LevelRow[]).map((row) => ({ id: row.id, name: row.name, prices: Object.fromEntries(row.product_prices.map((price) => [price.product_id, Number(price.price)])) }));
}

export async function createPriceLevel(name: string): Promise<string> {
  const clean = name.trim();
  if (!clean) throw new Error("Enter a name for the price list.");
  if (isAuthDisabled()) return demoCreatePriceLevel(clean);
  const { data, error } = await createClient().from("price_levels").insert({ store_id: requireStore("adding price lists"), name: clean }).select("id").single();
  if (error) throw nameTaken(error, clean);
  return data.id as string;
}

export async function renamePriceLevel(levelId: string, name: string) {
  const clean = name.trim();
  if (!clean) throw new Error("Enter a name for the price list.");
  if (isAuthDisabled()) return demoRenamePriceLevel(levelId, clean);
  const { error } = await createClient().from("price_levels").update({ name: clean }).eq("store_id", requireStore("renaming price lists")).eq("id", levelId);
  if (error) throw nameTaken(error, clean);
}

/** Deletes a price list and its prices. Tiers that used it go back to normal prices. */
export async function deletePriceLevel(levelId: string) {
  if (isAuthDisabled()) return demoDeletePriceLevel(levelId);
  const { error } = await createClient().from("price_levels").delete().eq("store_id", requireStore("deleting price lists")).eq("id", levelId);
  if (error) throw error;
}

/** Sets prices on one list. A null price takes the product off the list (normal price again). */
export async function saveLevelPrices(levelId: string, entries: Array<{ productId: string; price: number | null }>) {
  if (entries.some((entry) => entry.price !== null && !(entry.price >= 0))) throw new Error("Prices cannot be negative.");
  if (entries.length === 0) return;
  if (isAuthDisabled()) return demoSaveLevelPrices(levelId, entries);
  const { error } = await createClient().rpc("set_level_prices", { target_store_id: requireStore("changing prices"), target_price_level_id: levelId, target_prices: entries.map((entry) => ({ product_id: entry.productId, price: entry.price })) });
  if (error) throw error;
}
