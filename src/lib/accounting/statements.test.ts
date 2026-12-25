import { describe, expect, it } from "vitest";
import type { AccountKey } from "./accounts";
import { balanceSheet, cashFlow, ledger, normalBalance, profitAndLoss, stockCheck, trialBalance, type JournalEntry, type JournalSource } from "./journal";

type Side = Partial<Record<AccountKey, number>>;
const entry = (date: string, source: JournalSource, debit: Side, credit: Side) => ({
  id: `${source}:${date}`, date, at: `${date}T10:00:00`, source,
  lines: [
    ...Object.entries(debit).map(([account, amount]) => ({ account, debit: amount, credit: 0 })),
    ...Object.entries(credit).map(([account, amount]) => ({ account, debit: 0, credit: amount })),
  ],
}) as JournalEntry;

// A small shop over two years: 300 profit in 2025, then 350 in 2026.
const books = [
  entry("2025-06-01", "capital", { cash: 5000 }, { capital: 5000 }),
  entry("2025-06-02", "purchase", { inventory_goods: 2000 }, { payables: 2000 }),
  entry("2025-12-31", "sale", { cash: 500, cogs: 200 }, { sales: 500, inventory_goods: 200 }),
  entry("2026-01-01", "sale", { receivables: 900, sales_discounts: 100, cogs: 400 }, { sales: 1000, inventory_goods: 400 }),
  entry("2026-01-10", "payment", { bank: 900 }, { receivables: 900 }),
  entry("2026-01-15", "bill_payment", { payables: 1500 }, { bank: 1500 }),
  entry("2026-01-20", "expense", { expense_rent: 150 }, { cash: 150 }),
  entry("2026-01-25", "asset", { equipment: 1200 }, { cash: 1200 }),
  entry("2026-01-31", "manual", { cash: 3000 }, { loans: 3000 }),
];
const FROM = "2026-01-01";
const TO = "2026-01-31";
const amounts = (rows: Array<{ account: string; amount: number }>) => Object.fromEntries(rows.map((row) => [row.account, row.amount]));

describe("normalBalance", () => {
  it("shows a balance as positive on the account's own side", () => {
    expect(normalBalance("cash", 100)).toBe(100);
    expect(normalBalance("sales", -100)).toBe(100);
    expect(normalBalance("drawings", 100)).toBe(-100);
  });
});

describe("profitAndLoss", () => {
  it("counts only the period, first and last day included", () => {
    const report = profitAndLoss(books, FROM, TO);
    expect(amounts(report.revenue)).toEqual({ sales: 1000, sales_discounts: -100 });
    expect(report).toMatchObject({ totalRevenue: 900, totalCostOfSales: 400, grossProfit: 500, totalOperating: 150, netProfit: 350 });
  });
});

describe("balanceSheet", () => {
  it("balances, with this year's profit apart from earlier years", () => {
    const sheet = balanceSheet(books, TO);
    expect(sheet).toMatchObject({ earlierProfit: 300, yearProfit: 350, totalLiabilities: 3500, totalEquity: 5650, totalAssets: 9150, difference: 0 });
  });

  it("moves profit to earlier years on the first of January", () => {
    expect(balanceSheet(books, "2025-12-31")).toMatchObject({ earlierProfit: 0, yearProfit: 300, difference: 0 });
    expect(balanceSheet(books, "2026-01-01")).toMatchObject({ earlierProfit: 300, yearProfit: 500, difference: 0 });
  });

  it("shows the difference when an entry does not balance", () => {
    expect(balanceSheet([...books, entry("2026-01-31", "manual", { cash: 50 }, {})], TO).difference).toBe(50);
  });
});

describe("trialBalance", () => {
  it("has equal columns and leaves out accounts at zero", () => {
    const { rows, debit, credit } = trialBalance(books, TO);
    expect(debit).toBe(credit);
    expect(rows.map((row) => row.account.key)).not.toContain("receivables");
    expect(rows.find((row) => row.account.key === "bank")).toMatchObject({ debit: 0, credit: 600 });
  });
});

describe("ledger", () => {
  it("runs on from the balance before the period", () => {
    const { opening, rows, closing } = ledger(books, "cash", FROM, TO);
    expect(opening).toBe(5500);
    expect(rows.map((row) => row.balance)).toEqual([5350, 4150, 7150]);
    expect(closing).toBe(7150);
  });

  it("counts a debt up when it grows and down when it is paid", () => {
    expect(ledger(books, "payables", "2025-01-01", TO).rows.map((row) => row.balance)).toEqual([2000, 500]);
  });
});

describe("cashFlow", () => {
  const flow = cashFlow(books, FROM, TO);
  const lines = (rows: typeof flow.operating) => rows.map((row) => [row.key, row.amount]);

  it("sorts money in and out into operating, investing and financing", () => {
    expect(lines(flow.operating)).toEqual([["customers", 900], ["suppliers", -1500], ["expenses", -150]]);
    expect(lines(flow.investing)).toEqual([["assets_bought", -1200]]);
    expect(lines(flow.financing)).toEqual([["account:loans", 3000]]);
  });

  it("ends at the cash and bank on the balance sheet", () => {
    const { cash, bank } = amounts(balanceSheet(books, TO).assets);
    expect(flow).toMatchObject({ opening: 5500, net: 1050, closing: cash + bank });
  });

  it("ignores money moved between cash and bank", () => {
    expect(cashFlow([entry(FROM, "manual", { bank: 100 }, { cash: 100 })], FROM, TO)).toMatchObject({ net: 0, operating: [], financing: [] });
  });
});

describe("stockCheck", () => {
  it("is negative when there is less on the shelf than in the books", () => {
    expect(stockCheck(books, TO, { goods: 1300, materials: 0 })).toEqual({
      goods: { books: 1400, onHand: 1300, difference: -100 },
      materials: { books: 0, onHand: 0, difference: 0 },
    });
  });
});
