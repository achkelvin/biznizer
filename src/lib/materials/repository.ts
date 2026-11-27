// Raw materials (oils, alcohol, bottles, labels, boxes), suppliers, and the log of every change
// to material stock. Stock only changes through recordMaterialMovement (or by finishing a
// production batch), so every change is logged and purchases keep the average cost right.

import {
  demoCreateMaterial,
  demoCreateSupplier,
  demoDeleteMaterial,
  demoDeleteSupplier,
  demoGetMaterialMovements,
  demoGetMaterials,
  demoGetSuppliers,
  demoRecordMaterialMovement,
  demoUpdateMaterial,
  demoUpdateSupplier,
} from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import { createClient } from "@/lib/supabase/client";

export const MATERIAL_KINDS = ["oil", "alcohol", "bottle30", "bottle10", "label", "box", "other"] as const;
export type MaterialKind = (typeof MATERIAL_KINDS)[number];
export type MaterialUnit = "ml" | "g" | "pcs";
export type MovementReason = "purchase" | "production" | "adjustment" | "waste";

/** On-screen names, shaped like `Text` in src/lib/locale.tsx so `tx()` can show them. */
export const materialKindLabels: Record<MaterialKind, { en: string; id: string }> = {
  oil: { en: "Fragrance oil", id: "Minyak fragrance" },
  alcohol: { en: "Perfumer's alcohol", id: "Alkohol parfum" },
  bottle30: { en: "30ml bottle", id: "Botol 30ml" },
  bottle10: { en: "10ml vial", id: "Vial 10ml" },
  label: { en: "Label", id: "Label" },
  box: { en: "Box", id: "Kotak" },
  other: { en: "Other", id: "Lainnya" },
};

export const movementReasonLabels: Record<MovementReason, { en: string; id: string }> = {
  purchase: { en: "Purchase", id: "Pembelian" },
  production: { en: "Used in production", id: "Dipakai produksi" },
  adjustment: { en: "Stock take", id: "Stok opname" },
  waste: { en: "Waste / spill", id: "Rusak / tumpah" },
};

export type Material = {
  id: string;
  name: string;
  kind: MaterialKind;
  unit: MaterialUnit;
  stock: number;
  /** Weighted average cost of one unit (rupiah). */
  avgCost: number;
  lowStockAt: number;
};

export type MaterialInput = Pick<Material, "name" | "kind" | "unit" | "avgCost" | "lowStockAt">;

export type Supplier = { id: string; name: string; contact: string; notes: string };
export type SupplierInput = Omit<Supplier, "id">;

export type MaterialMovement = {
  id: string;
  materialId: string;
  materialName: string;
  unit: MaterialUnit;
  supplierId: string | null;
  supplierName: string | null;
  quantityDelta: number;
  /** Purchases: price paid per unit. Other movements: the average cost at the time. */
  unitCost: number;
  reason: MovementReason;
  reference: string | null;
  createdAt: string;
};

export type MovementInput = {
  materialId: string;
  quantityDelta: number;
  reason: MovementReason;
  /** Required for purchases: price paid per unit, rupiah. */
  unitCost?: number;
  supplierId?: string | null;
  reference?: string;
};

type MaterialRow = { id: string; name: string; kind: MaterialKind; unit: MaterialUnit; stock: number | string; avg_cost: number | string; low_stock_at: number | string };

function requireStore(action: string) {
  const storeId = getStoreId();
  if (!storeId) throw new Error(`Configure a valid store before ${action}.`);
  return storeId;
}

export function validateMovement(input: MovementInput) {
  if (!input.materialId) throw new Error("Choose a material.");
  if (!Number.isFinite(input.quantityDelta) || input.quantityDelta === 0) throw new Error("Enter a quantity other than zero.");
  if (input.reason === "purchase" && (input.quantityDelta < 0 || !(Number(input.unitCost) >= 0))) throw new Error("A purchase needs a positive quantity and the price paid.");
}

// ---------- Materials ----------

export async function getMaterials(): Promise<Material[]> {
  if (isAuthDisabled()) return demoGetMaterials();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("materials").select("id, name, kind, unit, stock, avg_cost, low_stock_at").eq("store_id", storeId).order("name");
  if (error) throw error;
  return (data as MaterialRow[]).map((row) => ({ id: row.id, name: row.name, kind: row.kind, unit: row.unit, stock: Number(row.stock), avgCost: Number(row.avg_cost), lowStockAt: Number(row.low_stock_at) }));
}

/** Adds a material. `stock` is what is already on the shelf, valued at `avgCost`. */
export async function createMaterial(input: MaterialInput & { stock: number }) {
  if (!input.name.trim()) throw new Error("Enter a name.");
  if (input.stock < 0 || input.avgCost < 0) throw new Error("Stock and cost cannot be negative.");
  if (isAuthDisabled()) return demoCreateMaterial(input);
  const { error } = await createClient().from("materials").insert({ store_id: requireStore("adding materials"), name: input.name.trim(), kind: input.kind, unit: input.unit, stock: input.stock, avg_cost: input.avgCost, low_stock_at: input.lowStockAt });
  if (error) throw error;
}

/** Changes a material's details. Stock is changed with recordMaterialMovement so it is logged. */
export async function updateMaterial(materialId: string, input: MaterialInput) {
  if (!input.name.trim()) throw new Error("Enter a name.");
  if (isAuthDisabled()) return demoUpdateMaterial(materialId, input);
  const { error } = await createClient().from("materials").update({ name: input.name.trim(), kind: input.kind, unit: input.unit, avg_cost: input.avgCost, low_stock_at: input.lowStockAt }).eq("store_id", requireStore("editing materials")).eq("id", materialId);
  if (error) throw error;
}

/** Deletes a material and its movement log. */
export async function deleteMaterial(materialId: string) {
  if (isAuthDisabled()) return demoDeleteMaterial(materialId);
  const { error } = await createClient().from("materials").delete().eq("store_id", requireStore("deleting materials")).eq("id", materialId);
  if (error) throw error;
}

// ---------- Suppliers ----------

export async function getSuppliers(): Promise<Supplier[]> {
  if (isAuthDisabled()) return demoGetSuppliers();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("suppliers").select("id, name, contact, notes").eq("store_id", storeId).order("name");
  if (error) throw error;
  return data as Supplier[];
}

export async function createSupplier(input: SupplierInput) {
  if (!input.name.trim()) throw new Error("Enter a name.");
  if (isAuthDisabled()) return demoCreateSupplier(input);
  const { error } = await createClient().from("suppliers").insert({ store_id: requireStore("adding suppliers"), name: input.name.trim(), contact: input.contact.trim(), notes: input.notes.trim() });
  if (error) throw error;
}

export async function updateSupplier(supplierId: string, input: SupplierInput) {
  if (!input.name.trim()) throw new Error("Enter a name.");
  if (isAuthDisabled()) return demoUpdateSupplier(supplierId, input);
  const { error } = await createClient().from("suppliers").update({ name: input.name.trim(), contact: input.contact.trim(), notes: input.notes.trim() }).eq("store_id", requireStore("editing suppliers")).eq("id", supplierId);
  if (error) throw error;
}

/** Deletes a supplier. Past purchases are kept and show no supplier. */
export async function deleteSupplier(supplierId: string) {
  if (isAuthDisabled()) return demoDeleteSupplier(supplierId);
  const { error } = await createClient().from("suppliers").delete().eq("store_id", requireStore("deleting suppliers")).eq("id", supplierId);
  if (error) throw error;
}

// ---------- Movements ----------

export async function getMaterialMovements(limit = 100): Promise<MaterialMovement[]> {
  if (isAuthDisabled()) return demoGetMaterialMovements(limit);
  const storeId = getStoreId();
  if (!storeId) return [];
  const supabase = createClient();
  const [{ data, error }, materials, suppliers] = await Promise.all([
    supabase.from("material_movements").select("id, material_id, supplier_id, quantity_delta, unit_cost, reason, reference, created_at").eq("store_id", storeId).order("created_at", { ascending: false }).limit(limit),
    getMaterials(),
    getSuppliers(),
  ]);
  if (error) throw error;
  const materialById = new Map(materials.map((material) => [material.id, material]));
  const supplierNames = new Map(suppliers.map((supplier) => [supplier.id, supplier.name]));
  return (data ?? []).map((row) => ({
    id: row.id,
    materialId: row.material_id,
    materialName: materialById.get(row.material_id)?.name ?? "Material",
    unit: materialById.get(row.material_id)?.unit ?? "pcs",
    supplierId: row.supplier_id,
    supplierName: row.supplier_id ? supplierNames.get(row.supplier_id) ?? null : null,
    quantityDelta: Number(row.quantity_delta),
    unitCost: Number(row.unit_cost),
    reason: row.reason,
    reference: row.reference,
    createdAt: row.created_at,
  }));
}

/** Changes one material's stock and logs it. Purchases also update the average cost. */
/** Changes a material's stock and logs it. Returns the id of the logged movement. */
export async function recordMaterialMovement(input: MovementInput): Promise<string> {
  validateMovement(input);
  if (isAuthDisabled()) return demoRecordMaterialMovement(input);
  const { data, error } = await createClient().rpc("record_material_movement", {
    target_store_id: requireStore("changing material stock"),
    target_material_id: input.materialId,
    target_quantity_delta: input.quantityDelta,
    target_reason: input.reason,
    target_unit_cost: input.reason === "purchase" ? input.unitCost : null,
    target_supplier_id: input.supplierId ?? null,
    target_reference: input.reference?.trim() || null,
  });
  if (error) throw error;
  return data as string;
}
