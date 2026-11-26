import { demoCompleteProductionBatch, demoCreateProductionBatch, demoDeleteProductionBatch, demoGetProductionBatches, demoSetProductionBatchStatus } from "@/lib/demo/store";
import type { MaterialKind } from "@/lib/materials/repository";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { ProductionInputs, ProductionResults } from "@/lib/production/calculator";
import { createClient } from "@/lib/supabase/client";

export type ProductionBatch = {
  id: string;
  name: string;
  status: "planned" | "completed" | "cancelled";
  totalUnits: number;
  totalCost: number;
  createdAt: string;
  /** How much of each kind of material the batch needs (ml for liquids, pieces otherwise). Missing on very old demo batches. */
  requirements?: Partial<Record<MaterialKind, number>>;
  /** Units per scent, used to suggest how many finished bottles to add to stock. */
  plan?: { numScents: number; qty30: number; qty10: number };
};

/** One material taken out of stock when a batch is finished. */
export type BatchConsumption = { materialId: string; quantity: number };
/** Finished units of one product added to stock when a batch is finished. */
export type BatchReceipt = { productId: string; quantity: number };

type StoredMaterials = { totalOil?: number; totalAlcohol?: number; bottles30Needed?: number; bottles10Needed?: number; labelsNeeded?: number; boxesNeeded?: number };

/** Turns a batch's saved results into material needs, keyed by material kind. */
export function batchRequirements(materials: StoredMaterials): Partial<Record<MaterialKind, number>> {
  return { oil: materials.totalOil ?? 0, alcohol: materials.totalAlcohol ?? 0, bottle30: materials.bottles30Needed ?? 0, bottle10: materials.bottles10Needed ?? 0, label: materials.labelsNeeded ?? 0, box: materials.boxesNeeded ?? 0 };
}

export async function getProductionBatches(): Promise<ProductionBatch[]> {
  if (isAuthDisabled()) return demoGetProductionBatches();
  const storeId = getStoreId();
  if (!storeId) return [];
  const { data, error } = await createClient().from("production_batches").select("id, name, status, total_units, total_cost, created_at, materials, inputs").eq("store_id", storeId).order("created_at", { ascending: false }).limit(50);
  if (error) throw error;
  return (data ?? []).map((batch) => ({
    id: batch.id,
    name: batch.name,
    status: batch.status,
    totalUnits: batch.total_units,
    totalCost: Number(batch.total_cost),
    createdAt: batch.created_at,
    requirements: batchRequirements(batch.materials ?? {}),
    plan: batch.inputs ? { numScents: Number(batch.inputs.numScents) || 0, qty30: Number(batch.inputs.qty30) || 0, qty10: Number(batch.inputs.qty10) || 0 } : undefined,
  }));
}

export async function createProductionBatch(inputs: ProductionInputs, results: ProductionResults) {
  if (isAuthDisabled()) return demoCreateProductionBatch(inputs, results);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before saving production batches.");
  const { data: { user } } = await createClient().auth.getUser();
  if (!user) throw new Error("Sign in before saving a production batch.");

  const { error } = await createClient().from("production_batches").insert({
    store_id: storeId,
    created_by: user.id,
    name: inputs.name,
    inputs,
    materials: {
      totalLiquidBuffered: results.totalLiquidBuffered,
      totalOil: results.totalOil,
      totalAlcohol: results.totalAlcohol,
      oilTop: results.oilTop,
      oilHeart: results.oilHeart,
      oilBase: results.oilBase,
      bottles30Needed: results.bottles30Needed,
      bottles10Needed: results.bottles10Needed,
      labelsNeeded: results.labelsNeeded,
      boxesNeeded: results.boxesNeeded,
    },
    costs: {
      oil: results.oilCostTotal,
      alcohol: results.alcoholCostTotal,
      bottle30: results.bottle30CostTotal,
      bottle10: results.bottle10CostTotal,
      labels: results.labelCostTotal,
      boxes: results.boxCostTotal,
      tools: results.toolsCostTotal,
    },
    total_units: results.totalUnits,
    total_cost: results.grandTotal,
  });
  if (error) throw error;
}

/**
 * Finishes a planned batch in one step: takes the listed materials out of stock, adds the
 * finished units to product stock (logged as production receipts), and marks it completed.
 */
export async function completeProductionBatch(batchId: string, consumptions: BatchConsumption[], receipts: BatchReceipt[]) {
  const usedMaterials = consumptions.filter((line) => line.materialId && line.quantity > 0);
  const received = receipts.filter((line) => line.productId && line.quantity > 0);
  if (received.some((line) => !Number.isInteger(line.quantity))) throw new Error("Finished units must be whole numbers.");
  if (isAuthDisabled()) return demoCompleteProductionBatch(batchId, usedMaterials, received);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before completing production.");
  const { error } = await createClient().rpc("complete_production_batch", {
    target_store_id: storeId,
    target_batch_id: batchId,
    target_consumptions: usedMaterials.map((line) => ({ material_id: line.materialId, quantity: line.quantity })),
    target_receipts: received.map((line) => ({ product_id: line.productId, quantity: line.quantity })),
  });
  if (error) throw error;
}

export async function setProductionBatchStatus(batchId: string, status: ProductionBatch["status"]) {
  if (isAuthDisabled()) return demoSetProductionBatchStatus(batchId, status);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before updating production batches.");
  const { error } = await createClient().from("production_batches").update({ status }).eq("store_id", storeId).eq("id", batchId);
  if (error) throw error;
}

export async function deleteProductionBatch(batchId: string) {
  if (isAuthDisabled()) return demoDeleteProductionBatch(batchId);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before deleting production batches.");
  const { error } = await createClient().from("production_batches").delete().eq("store_id", storeId).eq("id", batchId);
  if (error) throw error;
}
