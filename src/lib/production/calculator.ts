import type { MaterialKind } from "@/lib/materials/repository";

export type ProductionInputs = {
  name: string;
  numScents: number;
  qty30: number;
  qty10: number;
  concentration: number;
  buffer: number;
  topPct: number;
  heartPct: number;
  basePct: number;
  oilCostPerMl: number;
  alcoholCostPerL: number;
  bottle30Cost: number;
  bottle10Cost: number;
  labelCost: number;
  boxCost: number;
  packagingBuffer: number;
  toolsCost: number;
  includeTools: boolean;
};

export type ProductionResults = {
  splitTotal: number;
  totalLiquidBuffered: number;
  totalOil: number;
  totalAlcohol: number;
  oilTop: number;
  oilHeart: number;
  oilBase: number;
  bottles30Needed: number;
  bottles10Needed: number;
  labelsNeeded: number;
  boxesNeeded: number;
  totalUnits: number;
  oilCostTotal: number;
  alcoholCostTotal: number;
  bottle30CostTotal: number;
  bottle10CostTotal: number;
  labelCostTotal: number;
  boxCostTotal: number;
  toolsCostTotal: number;
  grandTotal: number;
  averageCostPerUnit: number;
};

/**
 * Rounds a count of items up to a whole number, ignoring the tiny floating-point error that
 * multiplying by a percentage leaves behind (5 x 10 x 1.1 is 55.00000000000001, not 56 bottles).
 */
function wholeItemsNeeded(count: number) {
  return Math.ceil(Number(count.toFixed(6)));
}

export function calculateProduction(inputs: ProductionInputs): ProductionResults {
  const concentration = inputs.concentration / 100;
  const buffer = 1 + inputs.buffer / 100;
  const packagingBuffer = 1 + inputs.packagingBuffer / 100;
  const splitTotal = inputs.topPct + inputs.heartPct + inputs.basePct;
  const liquidPerScent = inputs.qty30 * 30 + inputs.qty10 * 10;
  const totalLiquidBuffered = liquidPerScent * inputs.numScents * buffer;
  const totalOil = totalLiquidBuffered * concentration;
  const totalAlcohol = totalLiquidBuffered - totalOil;
  const bottles30Needed = wholeItemsNeeded(inputs.qty30 * inputs.numScents * packagingBuffer);
  const bottles10Needed = wholeItemsNeeded(inputs.qty10 * inputs.numScents * packagingBuffer);
  const labelsNeeded = bottles30Needed + bottles10Needed;
  const boxesNeeded = bottles30Needed;
  const oilCostTotal = totalOil * inputs.oilCostPerMl;
  const alcoholCostTotal = totalAlcohol / 1000 * inputs.alcoholCostPerL;
  const bottle30CostTotal = bottles30Needed * inputs.bottle30Cost;
  const bottle10CostTotal = bottles10Needed * inputs.bottle10Cost;
  const labelCostTotal = labelsNeeded * inputs.labelCost;
  const boxCostTotal = boxesNeeded * inputs.boxCost;
  const toolsCostTotal = inputs.includeTools ? inputs.toolsCost : 0;
  const grandTotal = oilCostTotal + alcoholCostTotal + bottle30CostTotal + bottle10CostTotal + labelCostTotal + boxCostTotal + toolsCostTotal;
  const totalUnits = (inputs.qty30 + inputs.qty10) * inputs.numScents;

  return {
    splitTotal,
    totalLiquidBuffered,
    totalOil,
    totalAlcohol,
    oilTop: totalOil * inputs.topPct / 100,
    oilHeart: totalOil * inputs.heartPct / 100,
    oilBase: totalOil * inputs.basePct / 100,
    bottles30Needed,
    bottles10Needed,
    labelsNeeded,
    boxesNeeded,
    totalUnits,
    oilCostTotal,
    alcoholCostTotal,
    bottle30CostTotal,
    bottle10CostTotal,
    labelCostTotal,
    boxCostTotal,
    toolsCostTotal,
    grandTotal,
    averageCostPerUnit: totalUnits > 0 ? grandTotal / totalUnits : 0,
  };
}

export type ReceiptSize = 30 | 10;

/**
 * Splits a batch's material cost over its finished bottles and returns what one bottle cost to
 * make, for each receipt row. Liquid (oil and alcohol) is shared by volume, 30ml bottles and
 * boxes go to 30ml bottles, 10ml vials to 10ml bottles, labels and anything else to every bottle.
 * If a batch has no bottles of a size, that size's packaging is shared by all bottles.
 */
export function unitCostsForReceipts(costs: Partial<Record<MaterialKind, number>>, receipts: Array<{ size: ReceiptSize; quantity: number }>): number[] {
  const unitsOf = (size?: ReceiptSize) => receipts.reduce((sum, row) => sum + (size === undefined || row.size === size ? row.quantity : 0), 0);
  const allUnits = unitsOf();
  if (allUnits <= 0) return receipts.map(() => 0);
  const cost = (kind: MaterialKind) => costs[kind] ?? 0;
  const volume = receipts.reduce((sum, row) => sum + row.quantity * row.size, 0);
  const perMl = (cost("oil") + cost("alcohol")) / volume;
  const share = (amount: number, size: ReceiptSize) => {
    const count = unitsOf(size);
    return { onlySize: count > 0 ? size : undefined, each: amount / (count > 0 ? count : allUnits) };
  };
  const large = share(cost("bottle30") + cost("box"), 30);
  const small = share(cost("bottle10"), 10);
  const everyBottle = (cost("label") + cost("other")) / allUnits;
  const applies = (part: { onlySize?: ReceiptSize }, size: ReceiptSize) => part.onlySize === undefined || part.onlySize === size;
  return receipts.map((row) => row.size * perMl + (applies(large, row.size) ? large.each : 0) + (applies(small, row.size) ? small.each : 0) + everyBottle);
}

/**
 * A product's new cost after new units arrive: the weighted average of the stock already on hand
 * and the new units. A product with no cost yet (or no stock) simply takes the new cost.
 */
export function blendedCost(currentCost: number, currentStock: number, received: number, unitCost: number) {
  if (!(currentCost > 0) || !(currentStock > 0)) return unitCost;
  return (currentStock * currentCost + received * unitCost) / (currentStock + received);
}
