// Stock counts (stock opname): count what is really on the shelves and set the stock to match.
//
// Starting a count lists every active product and/or material. Counts are typed in and saved as
// the shelves are counted; nothing changes until the count is finished. Finishing it sets each
// counted item's stock to the count and logs the difference ("Stock take" in the inventory and
// materials logs). Items left empty keep the stock they have.

import { demoCompleteStockCount, demoDeleteStockCount, demoGetStockCount, demoGetStockCounts, demoSaveStockCount, demoStartStockCount } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { stockAt, type LocationStockRow } from "@/lib/locations/repository";
import { createClient } from "@/lib/supabase/client";

export type StockItemKind = "product" | "material";

export type StockCountLine = {
  id: string;
  itemKind: StockItemKind;
  /** The product or material, or null if it was deleted since. */
  itemId: string | null;
  itemName: string;
  /** pcs for products; ml, g or pcs for materials. */
  unit: string;
  /** What was found. Null until counted. */
  counted: number | null;
  /** Filled in when the count is finished: the stock the system had then, and one unit's cost. */
  systemQty: number | null;
  unitCost: number | null;
};

export type StockCount = {
  id: string;
  name: string;
  status: "counting" | "completed";
  createdAt: string;
  completedAt: string | null;
  /** The branch or warehouse counted. Null or missing is the main shop. */
  locationId?: string | null;
  lines: StockCountLine[];
};

/** Stock and the cost of one unit now, keyed by `lineKey`. Used while a count is still open. */
export type LiveStock = Map<string, { stock: number; cost: number }>;

export const lineKey = (line: Pick<StockCountLine, "itemKind" | "itemId">) => `${line.itemKind}:${line.itemId}`;

/** Stock now at the place being counted ("" is the main shop), for an open count. Materials are only at the main shop. */
export function liveStockAt(products: Array<{ id: string; stock: number; cost?: number | null }>, materials: Array<{ id: string; stock: number; avgCost: number }>, locationId: string, rows: LocationStockRow[]): LiveStock {
  return new Map([
    ...products.map((product) => [`product:${product.id}`, { stock: stockAt(product.id, product.stock, locationId, rows), cost: product.cost ?? 0 }] as const),
    ...(locationId ? [] : materials.map((material) => [`material:${material.id}`, { stock: material.stock, cost: material.avgCost }] as const)),
  ]);
}

/** Materials are counted to three decimals (ml, g), products in whole units. */
const roundQuantity = (value: number) => Math.round(value * 1000) / 1000;

/**
 * How far the count is from the system, and what that is worth at cost. A finished count compares
 * with the stock when it was finished; an open one with the stock now. Null when not counted.
 */
export function lineDifference(line: StockCountLine, live?: LiveStock) {
  if (line.counted === null) return null;
  const now = live?.get(lineKey(line));
  const system = line.systemQty ?? now?.stock;
  if (system === undefined) return null;
  const quantity = roundQuantity(line.counted - system);
  return { system, quantity, value: quantity * (line.unitCost ?? now?.cost ?? 0) };
}

/** Lines counted, lines that differ, and the value found (gain) and missing (loss) at cost. */
export function countSummary(count: StockCount, live?: LiveStock) {
  let counted = 0;
  let differences = 0;
  let gain = 0;
  let loss = 0;
  for (const line of count.lines) {
    if (line.counted === null) continue;
    counted += 1;
    const difference = lineDifference(line, live);
    if (!difference || difference.quantity === 0) continue;
    differences += 1;
    if (difference.value > 0) gain += difference.value;
    else loss -= difference.value;
  }
  return { total: count.lines.length, counted, differences, gain, loss, net: gain - loss };
}

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

const SELECT = "id, name, status, created_at, completed_at, location_id, stock_count_lines(id, item_kind, product_id, material_id, item_name, unit, counted, system_qty, unit_cost)";

type StockCountRow = {
  id: string;
  name: string;
  status: StockCount["status"];
  created_at: string;
  completed_at: string | null;
  location_id?: string | null;
  stock_count_lines: Array<{ id: string; item_kind: StockItemKind; product_id: string | null; material_id: string | null; item_name: string; unit: string; counted: number | string | null; system_qty: number | string | null; unit_cost: number | string | null }>;
};

const numberOrNull = (value: number | string | null) => (value === null ? null : Number(value));

/** Products first, then materials, each by name. */
export function sortLines(lines: StockCountLine[]) {
  return [...lines].sort((left, right) => (left.itemKind === right.itemKind ? left.itemName.localeCompare(right.itemName) : left.itemKind === "product" ? -1 : 1));
}

function fromRow(row: StockCountRow): StockCount {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    locationId: row.location_id ?? null,
    lines: sortLines(row.stock_count_lines.map((line) => ({
      id: line.id,
      itemKind: line.item_kind,
      itemId: line.item_kind === "product" ? line.product_id : line.material_id,
      itemName: line.item_name,
      unit: line.unit,
      counted: numberOrNull(line.counted),
      systemQty: numberOrNull(line.system_qty),
      unitCost: numberOrNull(line.unit_cost),
    }))),
  };
}

/** The newest 50 counts. */
export async function getStockCounts(): Promise<StockCount[]> {
  if (isAuthDisabled()) return demoGetStockCounts();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("stock_counts").select(SELECT).eq("store_id", storeId).order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  return (data as unknown as StockCountRow[]).map(fromRow);
}

export async function getStockCount(countId: string): Promise<StockCount | null> {
  if (isAuthDisabled()) return demoGetStockCount(countId);
  const storeId = getStoreId();
  if (!storeId) return null;
  const { data, error } = await createClient().from("stock_counts").select(SELECT).eq("store_id", storeId).eq("id", countId).maybeSingle();
  if (error) throw error;
  return data ? fromRow(data as unknown as StockCountRow) : null;
}

/** Starts a count of every active product and/or every material. Returns its id. */
/** Starts a count of one place's shelves ("" is the main shop). Materials are only counted at the main shop. */
export async function startStockCount(name: string, scope: { products: boolean; materials: boolean }, locationId = ""): Promise<string> {
  if (!scope.products && !scope.materials) throw new Error("Choose products, materials or both.");
  if (locationId && scope.materials) throw new Error("Materials are kept at the main shop: count them there.");
  if (isAuthDisabled()) return demoStartStockCount(name.trim(), scope.products, scope.materials, locationId);
  const { data, error } = await createClient().rpc("start_stock_count", { target_store_id: requireStore("counting stock"), target_name: name.trim(), target_products: scope.products, target_materials: scope.materials, ...(locationId ? { target_location_id: locationId } : {}) });
  if (error) throw error;
  return data as string;
}

/** Saves the counts typed in so far. A null count clears it. */
export async function saveStockCount(countId: string, entries: Array<{ lineId: string; counted: number | null }>) {
  if (entries.some((entry) => entry.counted !== null && !(entry.counted >= 0))) throw new Error("Counts cannot be negative.");
  if (isAuthDisabled()) return demoSaveStockCount(countId, entries);
  const { error } = await createClient().rpc("save_stock_count", { target_store_id: requireStore("counting stock"), target_count_id: countId, target_lines: entries.map((entry) => ({ line_id: entry.lineId, counted: entry.counted })) });
  if (error) throw error;
}

/** Sets every counted item's stock to its count and logs the differences. Cannot be undone. */
export async function completeStockCount(countId: string) {
  if (isAuthDisabled()) return demoCompleteStockCount(countId);
  const { error } = await createClient().rpc("complete_stock_count", { target_store_id: requireStore("counting stock"), target_count_id: countId });
  if (error) throw error;
}

/** Throws away a count that is not finished. Stock is not touched. */
export async function deleteStockCount(countId: string) {
  if (isAuthDisabled()) return demoDeleteStockCount(countId);
  const { error } = await createClient().from("stock_counts").delete().eq("store_id", requireStore("deleting stock counts")).eq("id", countId).eq("status", "counting");
  if (error) throw error;
}
