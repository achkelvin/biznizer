import { describe, expect, it } from "vitest";
import type { Expense } from "@/lib/expenses/repository";
import type { SaleDetail } from "@/lib/sales/history";
import type { SaleReturn } from "@/lib/sales/returns";
import { addDays, buildProfitAndLoss, buildSalesReport } from "./summary";

const FROM = "2026-12-01";
const TO = "2026-12-03";
// No time zone suffix, so these are local times and the tests pass in any zone.
const at = (day: string) => `${day}T23:00:00`;

const rose = { productId: "rose", productName: "Rose", quantity: 2, unitPrice: 100000, unitCost: 40000 };
const oud = { productId: "oud", productName: "Oud", quantity: 1, unitPrice: 200000, unitCost: 90000 };

// 400,000 of goods, 40,000 off, 39,600 tax and a 15,000 delivery fee.
const sale = { createdAt: at(FROM), paymentMethod: "cash", total: 414600, tax: 39600, deliveryFee: 15000, discount: 40000, items: [rose, oud] } as SaleDetail;
// One of the two roses back, at the discounted price plus its tax.
const roseBack = { createdAt: at("2026-12-02"), refundMethod: "cash", refund: 99900, taxBack: 9900, goodsValue: 100000, restock: true, items: [{ ...rose, quantity: 1 }] } as SaleReturn;

describe("addDays", () => {
  it("crosses month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("buildSalesReport", () => {
  it("keeps tax and delivery fees out of revenue", () => {
    const report = buildSalesReport([sale], FROM, TO);
    expect(report).toMatchObject({ revenue: 360000, tax: 39600, deliveryFees: 15000, discounts: 40000, cogs: 170000, grossProfit: 190000, units: 3 });
  });

  it("shares a sale-wide discount across products so they add up to revenue", () => {
    const { byProduct } = buildSalesReport([sale], FROM, TO);
    expect(byProduct.map((row) => row.revenue)).toEqual([180000, 180000]);
    expect(byProduct.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(100);
  });

  it("gives every day in the range a row, even without sales", () => {
    const { byDay } = buildSalesReport([sale], FROM, TO);
    expect(byDay.map((row) => [row.date, row.revenue])).toEqual([[FROM, 360000], ["2026-12-02", 0], [TO, 0]]);
  });

  it("counts a return on the day the goods came back", () => {
    const report = buildSalesReport([sale], FROM, TO, [roseBack]);
    expect(report).toMatchObject({ revenue: 270000, returns: 90000, returnCount: 1, returnedUnits: 1, tax: 29700, units: 2 });
    expect(report.byDay.map((row) => row.revenue)).toEqual([360000, -90000, 0]);
  });

  it("takes the cost back only when returned goods are restocked", () => {
    expect(buildSalesReport([sale], FROM, TO, [roseBack]).cogs).toBe(130000);
    expect(buildSalesReport([sale], FROM, TO, [{ ...roseBack, restock: false }]).cogs).toBe(170000);
  });

  it("returns zeros, not NaN, when nothing was sold", () => {
    expect(buildSalesReport([], FROM, TO)).toMatchObject({ revenue: 0, averageTicket: 0, byProduct: [], byPayment: [] });
  });
});

describe("buildProfitAndLoss", () => {
  const expense = (category: string, amount: number) => ({ category, amount }) as Expense;

  it("adds delivery fees to gross profit and takes expenses off", () => {
    const result = buildProfitAndLoss(buildSalesReport([sale], FROM, TO), [expense("rent", 60000), expense("salaries", 30000), expense("rent", 10000)]);
    expect(result).toMatchObject({ expenses: 100000, netProfit: 105000 });
    expect(result.byCategory.map((row) => [row.category, row.amount, row.share])).toEqual([["rent", 70000, 70], ["salaries", 30000, 30]]);
    expect(result.netMargin).toBeCloseTo(29.17, 2);
  });

  it("reports a loss without dividing by zero when there is no revenue", () => {
    expect(buildProfitAndLoss(buildSalesReport([], FROM, TO), [expense("rent", 60000)])).toMatchObject({ netProfit: -60000, grossMargin: 0, netMargin: 0 });
  });
});
