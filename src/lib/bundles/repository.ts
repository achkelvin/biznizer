// Bundles: several products sold together at one price (for example a discovery set of three
// 10ml vials). At the POS a bundle adds its products to the sale with the bundle price split
// across them, so each product's stock and profit stay correct.

import type { CatalogProduct } from "@/lib/catalog/types";
import { demoCreateBundle, demoDeleteBundle, demoGetBundles, demoUpdateBundle } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export type BundleItem = { productId: string; quantity: number };

export type Bundle = {
  id: string;
  name: string;
  /** What the customer pays for the whole bundle (rupiah). */
  price: number;
  items: BundleItem[];
  /** Inactive bundles are kept but not offered at the POS. */
  active: boolean;
};

export type BundleInput = Omit<Bundle, "id">;

type BundleRow = { id: string; name: string; price: number | string; items: Array<{ product_id: string; quantity: number }> | null; active: boolean };

function validate(input: BundleInput) {
  if (!input.name.trim()) throw new Error("Enter a bundle name.");
  if (!(input.price >= 0)) throw new Error("Enter the bundle price.");
  const items = input.items.filter((item) => item.productId);
  if (items.length === 0) throw new Error("Add at least one product.");
  if (items.some((item) => !Number.isInteger(item.quantity) || item.quantity < 1)) throw new Error("Each product needs a whole quantity of 1 or more.");
}

/** Merges repeated products and drops empty rows. */
const cleanItems = (items: BundleItem[]) => {
  const merged = new Map<string, number>();
  for (const item of items) if (item.productId && item.quantity > 0) merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
  return Array.from(merged, ([productId, quantity]) => ({ productId, quantity }));
};

export async function getBundles(): Promise<Bundle[]> {
  if (isAuthDisabled()) return demoGetBundles();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("bundles").select("id, name, price, items, active").eq("store_id", storeId).order("name");
  if (error) throw error;
  return (data as BundleRow[]).map((row) => ({ id: row.id, name: row.name, price: Number(row.price), active: row.active, items: (row.items ?? []).map((item) => ({ productId: item.product_id, quantity: Number(item.quantity) })) }));
}

export async function createBundle(input: BundleInput) {
  validate(input);
  const values = { ...input, name: input.name.trim(), items: cleanItems(input.items) };
  if (isAuthDisabled()) return demoCreateBundle(values);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before adding bundles.");
  const { error } = await createClient().from("bundles").insert({ store_id: storeId, name: values.name, price: values.price, active: values.active, items: values.items.map((item) => ({ product_id: item.productId, quantity: item.quantity })) });
  if (error) throw error;
}

export async function updateBundle(bundleId: string, input: BundleInput) {
  validate(input);
  const values = { ...input, name: input.name.trim(), items: cleanItems(input.items) };
  if (isAuthDisabled()) return demoUpdateBundle(bundleId, values);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before editing bundles.");
  const { error } = await createClient().from("bundles").update({ name: values.name, price: values.price, active: values.active, items: values.items.map((item) => ({ product_id: item.productId, quantity: item.quantity })) }).eq("store_id", storeId).eq("id", bundleId);
  if (error) throw error;
}

export async function deleteBundle(bundleId: string) {
  if (isAuthDisabled()) return demoDeleteBundle(bundleId);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before deleting bundles.");
  const { error } = await createClient().from("bundles").delete().eq("store_id", storeId).eq("id", bundleId);
  if (error) throw error;
}

/** What the bundle's products cost when bought one by one. Missing products count as 0. */
export function regularPrice(bundle: Pick<Bundle, "items">, products: CatalogProduct[]) {
  return bundle.items.reduce((sum, item) => sum + (products.find((product) => product.id === item.productId)?.price ?? 0) * item.quantity, 0);
}

/**
 * The bundle's products with the bundle price split across them in proportion to their
 * normal prices. Returns null when a product is missing, so the POS can say why it is off.
 */
export function bundleLines(bundle: Bundle, products: CatalogProduct[]) {
  const regular = regularPrice(bundle, products);
  const totalUnits = bundle.items.reduce((sum, item) => sum + item.quantity, 0);
  const lines = [];
  for (const item of bundle.items) {
    const product = products.find((row) => row.id === item.productId);
    if (!product) return null;
    // If every product is free, share the price evenly instead of dividing by zero.
    const unitPrice = regular > 0 ? (product.price * bundle.price) / regular : bundle.price / totalUnits;
    lines.push({ product, quantity: item.quantity, unitPrice });
  }
  return lines;
}
