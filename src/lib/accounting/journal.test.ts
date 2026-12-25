import { describe, expect, it } from "vitest";
import type { FixedAsset } from "@/lib/assets/repository";
import type { CapitalMove } from "@/lib/capital/repository";
import type { Payable, PayablePayment } from "@/lib/debts/repository";
import type { Expense } from "@/lib/expenses/repository";
import type { InventoryMovement } from "@/lib/inventory/repository";
import type { MaterialMovement } from "@/lib/materials/repository";
import type { SaleDetail } from "@/lib/sales/history";
import type { SaleReturn } from "@/lib/sales/returns";
import type { SalePayment } from "@/lib/shifts/repository";
import { buildJournal, type AccountingSources, type JournalEntry } from "./journal";

const TODAY = "2026-03-31";
// No time zone suffix, so these are local times and the tests pass in any zone.
const at = (day: string, time = "10:00:00") => `${day}T${time}`;

const nothing: AccountingSources = {
  sales: [], payments: [], expenses: [], materialMovements: [], payables: [], payablePayments: [],
  capital: [], inventoryMovements: [], productCosts: {}, manualEntries: [], assets: [], returns: [],
};
const journal = (sources: Partial<AccountingSources>) => buildJournal({ ...nothing, ...sources }, TODAY);

/** An entry's lines as { account: debit minus credit }. */
const booked = (entry: JournalEntry) => Object.fromEntries(entry.lines.map((line) => [line.account, line.debit - line.credit]));

/** What is left on an account after every entry, debit minus credit. */
const balanceOf = (entries: JournalEntry[], account: string) =>
  entries.flatMap((entry) => entry.lines).filter((line) => line.account === account).reduce((sum, line) => sum + line.debit - line.credit, 0);

// 400,000 of goods, 40,000 off, 39,600 tax, a 15,000 delivery fee and 100 rounded down.
const sale = {
  id: "s1", createdAt: at("2026-01-10"), paymentMethod: "cash", total: 414500, discount: 40000, tax: 39600, deliveryFee: 15000,
  items: [{ productId: "rose", productName: "Rose", quantity: 4, unitPrice: 100000, unitCost: 40000 }],
} as SaleDetail;
const payment = (id: string, amount: number, method: string, paidAt: string) => ({ id, saleId: "s1", amount, method, paidAt }) as SalePayment;

describe("sales", () => {
  it("books goods, discount, tax, delivery, rounding and cost in one entry", () => {
    const [entry] = journal({ sales: [sale] });
    expect(booked(entry)).toEqual({
      cash: 414500, sales_discounts: 40000, sales: -400000, tax_payable: -39600, rounding: 100, other_income: -15000, cogs: 160000, inventory_goods: -160000,
    });
  });

  it("splits a till payment between cash and bank", () => {
    const [entry, ...rest] = journal({ sales: [sale], payments: [payment("p1", 200000, "cash", sale.createdAt), payment("p2", 214500, "qris", sale.createdAt)] });
    expect(booked(entry)).toMatchObject({ cash: 200000, bank: 214500 });
    expect(rest).toEqual([]);
  });

  it("keeps what is unpaid as owed until the customer pays", () => {
    const entries = journal({
      sales: [{ ...sale, paidAmount: 414500 }],
      payments: [payment("p1", 100000, "cash", sale.createdAt), payment("p2", 314500, "transfer", at("2026-01-20"))],
    });
    expect(booked(entries[0])).toMatchObject({ cash: 100000, receivables: 314500 });
    expect(booked(entries[1])).toEqual({ bank: 314500, receivables: -314500 });
    expect(balanceOf(entries, "receivables")).toBe(0);
  });
});

describe("returns", () => {
  const roseBack = { id: "r1", saleId: "s1", number: "RET-0001", createdAt: at("2026-01-12"), refund: 99900, refundMethod: "cash", taxBack: 9900, restock: true, items: [{ productId: "rose", productName: "Rose", quantity: 1, unitPrice: 100000, unitCost: 40000 }] } as SaleReturn;

  it("takes the refund off sales and tax, and puts the goods back at cost", () => {
    const [entry] = journal({ returns: [roseBack] });
    expect(booked(entry)).toEqual({ sales_returns: 90000, tax_payable: 9900, cash: -99900, inventory_goods: 40000, cogs: -40000 });
  });

  it("leaves the cost of damaged goods in cost of goods sold", () => {
    const [entry] = journal({ returns: [{ ...roseBack, restock: false }] });
    expect(booked(entry)).toEqual({ sales_returns: 90000, tax_payable: 9900, cash: -99900 });
  });
});

describe("expenses and owner's capital", () => {
  it("pays an expense from cash when it has no payment method", () => {
    const rent = { id: "e1", category: "rent", description: "", amount: 500000, spentOn: "2026-01-05", createdAt: at("2026-01-05") } as Expense;
    expect(booked(journal({ expenses: [rent] })[0])).toEqual({ expense_rent: 500000, cash: -500000 });
    expect(booked(journal({ expenses: [{ ...rent, paymentMethod: "transfer" }] })[0])).toEqual({ expense_rent: 500000, bank: -500000 });
  });

  it("keeps drawings apart from deposits", () => {
    const move = (id: string, kind: string, amount: number) => ({ id, kind, amount, movedOn: "2026-01-02", note: "", createdAt: at("2026-01-02") }) as CapitalMove;
    const entries = journal({ capital: [move("c1", "deposit", 900000), move("c2", "withdrawal", 200000)] });
    expect(entries.map(booked)).toEqual([{ cash: 900000, capital: -900000 }, { drawings: 200000, cash: -200000 }]);
  });
});

describe("materials and production", () => {
  const material = (id: string, reason: string, quantityDelta: number, unitCost: number, reference: string | null = null) =>
    ({ id, materialId: "alcohol", materialName: "Alcohol", unit: "ml", reason, quantityDelta, unitCost, reference, createdAt: at("2026-01-03") }) as MaterialMovement;
  const bill = { id: "b1", description: "Alcohol", amount: 100000, createdAt: at("2026-01-03"), materialMovementId: "m1" } as Payable;

  it("books a purchase on credit once, with the material and not with its bill", () => {
    const entries = journal({ materialMovements: [material("m1", "purchase", 1000, 100)], payables: [bill] });
    expect(entries.map(booked)).toEqual([{ inventory_materials: 100000, payables: -100000 }]);
  });

  it("owes the bill's amount when the unit cost was rounded, so paying it clears the debt", () => {
    // 100,000 for 30,000 ml is stored as 3.3333 per ml, which multiplies back to 99,999.
    const paid = { id: "x1", payableId: "b1", amount: 100000, method: "cash", paidAt: at("2026-01-25") } as PayablePayment;
    const entries = journal({ materialMovements: [material("m1", "purchase", 30000, 3.3333)], payables: [bill], payablePayments: [paid] });
    expect(booked(entries[0])).toEqual({ inventory_materials: 100000, payables: -100000 });
    expect(balanceOf(entries, "payables")).toBe(0);
  });

  it("turns everything used for a batch into perfume stock in one entry", () => {
    const entries = journal({ materialMovements: [material("m2", "production", -300, 100, "Batch 1"), material("m3", "production", -2, 5000, "Batch 1")] });
    expect(entries.map(booked)).toEqual([{ inventory_goods: 40000, inventory_materials: -40000 }]);
  });

  it("books waste as a loss and a count that found more as a gain", () => {
    const entries = journal({ materialMovements: [material("m4", "waste", -10, 100), material("m5", "adjustment", 10, 100)] });
    expect(entries.map(booked)).toEqual([{ stock_differences: 1000, inventory_materials: -1000 }, { inventory_materials: 1000, stock_differences: -1000 }]);
  });
});

describe("product stock and other bills", () => {
  const moved = (id: string, reason: string, quantityDelta: number, reference: string | null = null) =>
    ({ id, productId: "rose", productName: "Rose", quantityDelta, reason, reference, createdAt: at("2026-01-15") }) as InventoryMovement;
  const productCosts = { rose: 40000 };

  it("skips movements that are booked elsewhere or stay our stock", () => {
    const reasons = ["production_receipt", "sale_return", "consignment_out", "consignment_back"];
    expect(journal({ productCosts, inventoryMovements: reasons.map((reason) => moved(reason, reason, 5)) })).toEqual([]);
  });

  it("nets a whole stock count into one entry", () => {
    const entries = journal({ productCosts, inventoryMovements: [moved("i1", "stock_take", -3, "January"), moved("i2", "stock_take", 1, "January")] });
    expect(entries.map(booked)).toEqual([{ inventory_goods: -80000, stock_differences: 80000 }]);
  });

  it("puts consigned goods that sold back in stock, unlike other bills", () => {
    const bill = { id: "b1", description: "Bill", amount: 70000, createdAt: at("2026-01-15") } as Payable;
    const entries = journal({ payables: [{ ...bill, consignmentId: "k1" }, { ...bill, id: "b2" }] });
    expect(entries.map(booked)).toEqual([{ inventory_goods: 70000, payables: -70000 }, { other_purchases: 70000, payables: -70000 }]);
  });

  it("clears the debt when the bill is paid", () => {
    const bill = { id: "b1", description: "Boxes", amount: 70000, createdAt: at("2026-01-15") } as Payable;
    const paid = { id: "x1", payableId: "b1", amount: 70000, method: "transfer", paidAt: at("2026-01-25") } as PayablePayment;
    const entries = journal({ payables: [bill], payablePayments: [paid] });
    expect(booked(entries[1])).toEqual({ payables: 70000, bank: -70000 });
    expect(balanceOf(entries, "payables")).toBe(0);
  });
});

describe("fixed assets", () => {
  // 100,000 a month from January.
  const mixer = { id: "a1", name: "Mixer", acquiredOn: "2026-01-15", cost: 1200000, residualValue: 0, usefulLifeMonths: 12, method: "straight_line", paidFrom: "bank", disposedOn: null, disposalAmount: 0, disposalTo: "cash", createdAt: at("2026-01-15") } as FixedAsset;

  it("books one depreciation entry a month for all assets, up to this month", () => {
    const entries = journal({ assets: [mixer, { ...mixer, id: "a2" }] }).filter((entry) => entry.source === "depreciation");
    expect(entries.map((entry) => entry.date)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
    expect(booked(entries[0])).toEqual({ depreciation: 200000, accumulated_depreciation: -200000 });
  });

  it("clears the asset when it is sold, with the gain or the loss", () => {
    const soldFor = (disposalAmount: number) => {
      const entries = journal({ assets: [{ ...mixer, disposedOn: "2026-03-10", disposalAmount }] });
      expect(balanceOf(entries, "equipment")).toBe(0);
      expect(balanceOf(entries, "accumulated_depreciation")).toBe(0);
      return booked(entries.find((entry) => entry.id === "asset-disposal:a1")!);
    };
    expect(soldFor(1050000)).toMatchObject({ cash: 1050000, other_income: -50000 });
    expect(soldFor(0)).toEqual({ accumulated_depreciation: 200000, equipment: -1200000, expense_other: 1000000 });
  });
});

describe("the journal as a whole", () => {
  it("is in date order, whatever order the records come in", () => {
    const expense = (id: string, spentOn: string) => ({ id, category: "rent", description: "", amount: 1000, spentOn, createdAt: at("2026-02-01") }) as Expense;
    const entries = journal({ sales: [sale], expenses: [expense("late", "2026-01-31"), expense("early", "2026-01-01")] });
    expect(entries.map((entry) => entry.id)).toEqual(["expense:early", "sale:s1", "expense:late"]);
  });

  it("leaves out records without an amount", () => {
    expect(journal({ inventoryMovements: [{ id: "i1", productId: "gift", productName: "Gift", quantityDelta: 1, reason: "manual_adjustment", reference: null, createdAt: at("2026-01-15") }] })).toEqual([]);
  });
});
