// Branches and warehouses (cabang and gudang), and moving stock between them.
//
// The main shop is not stored as a location: "" here (null in the database) means the main shop.
// A product's stock in the catalog is the total across every place. Branches and warehouses keep
// their own share in location_stock, and the main shop has the rest (see stockAt). Sales,
// shifts, stock changes and stock counts record the location they happened at.

import {
  demoCreateLocation,
  demoDeleteLocation,
  demoGetLocations,
  demoGetLocationStock,
  demoGetTransfers,
  demoTransferStock,
  demoUndoTransfer,
  demoUpdateLocation,
} from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export type LocationKind = "branch" | "warehouse";

export type Location = {
  id: string;
  name: string;
  /** branch: a shop with its own till. warehouse: holds stock, no selling. */
  kind: LocationKind;
  address: string;
  /** Switched off: no selling there and nothing moved in, but its stock and history stay. */
  active: boolean;
  createdAt: string;
};

export type LocationInput = Omit<Location, "id" | "createdAt">;

/** How many of a product a branch or warehouse holds. The main shop has no rows. */
export type LocationStockRow = { locationId: string; productId: string; quantity: number };

/** The main shop's id in the app. It is null in the database. */
export const MAIN_SHOP = "";

/** What one place holds of a product. The main shop has the total minus everything elsewhere. */
export function stockAt(productId: string, total: number, locationId: string, rows: LocationStockRow[]) {
  if (locationId === MAIN_SHOP) return total - rows.filter((row) => row.productId === productId).reduce((sum, row) => sum + row.quantity, 0);
  return rows.find((row) => row.locationId === locationId && row.productId === productId)?.quantity ?? 0;
}

export function validateLocation(input: LocationInput): LocationInput {
  const name = input.name.trim();
  if (!name) throw new Error("Give the location a name.");
  return { ...input, name, address: input.address.trim() };
}

// ---------- The location this device sells at ----------

const DEVICE_KEY = "biznizer.location";

/** The shop this device's till is at, chosen on the POS. "" is the main shop. Kept in this browser. */
export function getDeviceLocationId(): string {
  try {
    return window.localStorage.getItem(DEVICE_KEY) ?? MAIN_SHOP;
  } catch {
    return MAIN_SHOP;
  }
}

export function setDeviceLocationId(locationId: string) {
  try {
    if (locationId) window.localStorage.setItem(DEVICE_KEY, locationId);
    else window.localStorage.removeItem(DEVICE_KEY);
  } catch {
    // Private browsing: the choice lasts until the page is closed.
  }
}

/** The device's location if it is still a switched-on branch, otherwise the main shop. */
export function usableDeviceLocation(locations: Location[]) {
  const id = getDeviceLocationId();
  return locations.some((location) => location.id === id && location.active && location.kind === "branch") ? id : MAIN_SHOP;
}

// ---------- Reading and changing locations ----------

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

/** "" in the app is null in the database. */
const toDb = (locationId: string) => locationId || null;

type LocationRow = { id: string; name: string; kind: LocationKind; address: string | null; active: boolean; created_at: string };

export async function getLocations(): Promise<Location[]> {
  if (isAuthDisabled()) return demoGetLocations();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("locations").select("id, name, kind, address, active, created_at").eq("store_id", storeId).order("name");
  if (error) throw error;
  return (data as LocationRow[]).map((row) => ({ id: row.id, name: row.name, kind: row.kind, address: row.address ?? "", active: row.active, createdAt: row.created_at }));
}

export async function createLocation(input: LocationInput) {
  const values = validateLocation(input);
  if (isAuthDisabled()) return demoCreateLocation(values);
  const { error } = await createClient().from("locations").insert({ store_id: requireStore("adding locations"), name: values.name, kind: values.kind, address: values.address, active: values.active });
  if (error?.code === "23505") throw new Error("There is already a location with that name.");
  if (error) throw error;
}

export async function updateLocation(locationId: string, input: LocationInput) {
  const values = validateLocation(input);
  if (isAuthDisabled()) return demoUpdateLocation(locationId, values);
  const { error } = await createClient().from("locations").update({ name: values.name, kind: values.kind, address: values.address, active: values.active }).eq("store_id", requireStore("changing locations")).eq("id", locationId);
  if (error?.code === "23505") throw new Error("There is already a location with that name.");
  if (error) throw error;
}

/** Only for a location with no stock and nothing recorded there. Otherwise switch it off. */
export async function deleteLocation(locationId: string) {
  if (isAuthDisabled()) return demoDeleteLocation(locationId);
  const { error } = await createClient().rpc("delete_location", { target_store_id: requireStore("deleting locations"), target_location_id: locationId });
  if (error) throw error;
}

const PAGE_SIZE = 1000;

/** Every branch's and warehouse's stock. */
export async function getLocationStock(): Promise<LocationStockRow[]> {
  if (isAuthDisabled()) return demoGetLocationStock();
  const storeId = getStoreId();
  if (!storeId) return [];
  const supabase = createClient();
  const rows: LocationStockRow[] = [];
  for (let page = 0; ; page += 1) {
    const { data, error } = await supabase.from("location_stock").select("location_id, product_id, quantity").eq("store_id", storeId).gt("quantity", 0).order("location_id").order("product_id").range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...data.map((row) => ({ locationId: row.location_id, productId: row.product_id, quantity: row.quantity })));
    if (data.length < PAGE_SIZE) break;
  }
  return rows;
}

// ---------- Transfers ----------

export type StockTransfer = {
  id: string;
  /** TRF-0001, TRF-0002 ... */
  reference: string;
  /** "" is the main shop. */
  fromLocationId: string;
  toLocationId: string;
  /** YYYY-MM-DD. */
  transferredOn: string;
  note: string;
  createdAt: string;
  lines: Array<{ productId: string; productName: string; quantity: number }>;
};

export type TransferInput = {
  fromLocationId: string;
  toLocationId: string;
  transferredOn: string;
  note: string;
  lines: Array<{ productId: string; quantity: number }>;
};

export function validateTransfer(input: TransferInput): TransferInput {
  if (input.fromLocationId === input.toLocationId) throw new Error("Choose two different places.");
  const lines = input.lines.filter((line) => line.productId);
  if (lines.length === 0) throw new Error("Add at least one product.");
  const seen = new Set<string>();
  for (const line of lines) {
    if (seen.has(line.productId)) throw new Error("A product is listed twice. Put it on one line.");
    seen.add(line.productId);
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) throw new Error("Each quantity must be a whole number above zero.");
  }
  return { ...input, note: input.note.trim(), lines };
}

/** The newest 100 transfers. */
export async function getTransfers(): Promise<StockTransfer[]> {
  if (isAuthDisabled()) return demoGetTransfers();
  const storeId = getStoreId();
  if (!storeId) return [];
  const supabase = createClient();
  const { data, error } = await supabase.from("stock_transfers").select("id, reference, from_location_id, to_location_id, transferred_on, note, created_at, stock_transfer_lines(product_id, quantity)").eq("store_id", storeId).order("created_at", { ascending: false }).limit(100);
  if (error) throw error;
  const rows = data as Array<{ id: string; reference: string; from_location_id: string | null; to_location_id: string | null; transferred_on: string; note: string | null; created_at: string; stock_transfer_lines: Array<{ product_id: string; quantity: number }> }>;
  const productIds = Array.from(new Set(rows.flatMap((row) => row.stock_transfer_lines.map((line) => line.product_id))));
  const { data: products, error: productsError } = productIds.length ? await supabase.from("products").select("id, name").in("id", productIds) : { data: [], error: null };
  if (productsError) throw productsError;
  const names = new Map((products ?? []).map((product) => [product.id, product.name]));
  return rows.map((row) => ({
    id: row.id,
    reference: row.reference,
    fromLocationId: row.from_location_id ?? MAIN_SHOP,
    toLocationId: row.to_location_id ?? MAIN_SHOP,
    transferredOn: row.transferred_on,
    note: row.note ?? "",
    createdAt: row.created_at,
    lines: row.stock_transfer_lines.map((line) => ({ productId: line.product_id, productName: names.get(line.product_id) ?? "Deleted product", quantity: line.quantity })),
  }));
}

/** Moves stock from one place to another; the total does not change. Returns the reference. */
export async function transferStock(input: TransferInput): Promise<string> {
  const values = validateTransfer(input);
  if (isAuthDisabled()) return demoTransferStock(values);
  const { data, error } = await createClient().rpc("transfer_stock", {
    target_store_id: requireStore("moving stock"),
    target_transfer_id: crypto.randomUUID(),
    target_from_location_id: toDb(values.fromLocationId),
    target_to_location_id: toDb(values.toLocationId),
    target_transferred_on: values.transferredOn || null,
    target_note: values.note,
    target_lines: values.lines.map((line) => ({ product_id: line.productId, quantity: line.quantity })),
  });
  if (error) throw error;
  return String(data);
}

/** Takes a transfer back, if the goods are still where they went. */
export async function undoTransfer(transferId: string) {
  if (isAuthDisabled()) return demoUndoTransfer(transferId);
  const { error } = await createClient().rpc("undo_stock_transfer", { target_store_id: requireStore("moving stock"), target_transfer_id: transferId });
  if (error) throw error;
}
