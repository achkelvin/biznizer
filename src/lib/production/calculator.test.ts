import { describe, expect, it } from "vitest";
import { blendedCost, calculateProduction, type ProductionInputs, unitCostsForReceipts } from "./calculator";

const baseInputs: ProductionInputs = {
  name: "Test batch",
  numScents: 2,
  qty30: 10,
  qty10: 5,
  concentration: 20,
  buffer: 10,
  topPct: 30,
  heartPct: 50,
  basePct: 20,
  oilCostPerMl: 1000,
  alcoholCostPerL: 50000,
  bottle30Cost: 5000,
  bottle10Cost: 2000,
  labelCost: 500,
  boxCost: 3000,
  packagingBuffer: 10,
  toolsCost: 25000,
  includeTools: true,
};

describe("calculateProduction", () => {
  const result = calculateProduction(baseInputs);

  it("works out the buffered liquid and its oil/alcohol split", () => {
    // (10 x 30ml + 5 x 10ml) per scent x 2 scents x 1.10 buffer
    expect(result.totalLiquidBuffered).toBeCloseTo(770);
    expect(result.totalOil).toBeCloseTo(154);
    expect(result.totalAlcohol).toBeCloseTo(616);
    expect(result.oilTop + result.oilHeart + result.oilBase).toBeCloseTo(result.totalOil);
  });

  it("rounds packaging up after the packaging buffer", () => {
    expect(result.bottles30Needed).toBe(22);
    expect(result.bottles10Needed).toBe(11);
    expect(result.labelsNeeded).toBe(33);
    expect(result.boxesNeeded).toBe(22);
    expect(result.totalUnits).toBe(30);
  });

  it("does not order an extra bottle because of floating-point error", () => {
    // 5 x 10 x 1.1 is 55.00000000000001 in floating point, which must still mean 55 bottles.
    const batch = calculateProduction({ ...baseInputs, numScents: 10, qty30: 5, qty10: 5, packagingBuffer: 10 });
    expect(batch.bottles30Needed).toBe(55);
    expect(batch.bottles10Needed).toBe(55);
  });

  it("adds every cost line into the grand total", () => {
    const lines = result.oilCostTotal + result.alcoholCostTotal + result.bottle30CostTotal + result.bottle10CostTotal + result.labelCostTotal + result.boxCostTotal + result.toolsCostTotal;
    expect(result.alcoholCostTotal).toBeCloseTo(30800);
    expect(result.grandTotal).toBeCloseTo(lines);
    expect(result.averageCostPerUnit).toBeCloseTo(result.grandTotal / 30);
  });

  it("leaves tools out unless asked", () => {
    const withoutTools = calculateProduction({ ...baseInputs, includeTools: false });
    expect(withoutTools.toolsCostTotal).toBe(0);
    expect(result.grandTotal - withoutTools.grandTotal).toBeCloseTo(25000);
  });

  it("reports a zero unit cost for an empty batch", () => {
    const empty = calculateProduction({ ...baseInputs, qty30: 0, qty10: 0 });
    expect(empty.totalUnits).toBe(0);
    expect(empty.averageCostPerUnit).toBe(0);
  });
});

describe("unitCostsForReceipts", () => {
  it("shares liquid by volume and packaging by bottle size", () => {
    const costs = { oil: 14000, alcohol: 0, bottle30: 3000, bottle10: 1000, box: 0, label: 600 };
    // 10 x 30ml + 10 x 10ml = 400ml, so liquid is 35 per ml.
    const [large, small] = unitCostsForReceipts(costs, [{ size: 30, quantity: 10 }, { size: 10, quantity: 10 }]);
    expect(large).toBeCloseTo(30 * 35 + 300 + 30);
    expect(small).toBeCloseTo(10 * 35 + 100 + 30);
  });

  it("spreads a size's packaging over all bottles when that size was not made", () => {
    const [small] = unitCostsForReceipts({ bottle30: 500 }, [{ size: 10, quantity: 5 }]);
    expect(small).toBeCloseTo(100);
  });

  it("splits the whole batch cost across the bottles made", () => {
    const costs = { oil: 9000, alcohol: 1000, bottle30: 4000, bottle10: 600, box: 2000, label: 700, other: 300 };
    const receipts = [{ size: 30 as const, quantity: 4 }, { size: 10 as const, quantity: 6 }];
    const unitCosts = unitCostsForReceipts(costs, receipts);
    const total = receipts.reduce((sum, row, index) => sum + row.quantity * unitCosts[index], 0);
    expect(total).toBeCloseTo(17600);
  });

  it("returns zero costs when nothing was made", () => {
    expect(unitCostsForReceipts({ oil: 100 }, [{ size: 30, quantity: 0 }])).toEqual([0]);
  });
});

describe("blendedCost", () => {
  it("averages existing stock with the new units", () => {
    expect(blendedCost(100, 10, 10, 200)).toBe(150);
  });

  it("takes the new cost when there is no stock or no cost yet", () => {
    expect(blendedCost(0, 10, 5, 80)).toBe(80);
    expect(blendedCost(100, 0, 5, 80)).toBe(80);
    expect(blendedCost(100, -2, 5, 80)).toBe(80);
  });
});
