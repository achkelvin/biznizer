// Report calculations. Pure functions: they take sales that are already loaded and add
// them up. No database and no React here, so the numbers are easy to check on their own.

import type { Expense, ExpenseCategory } from "@/lib/expenses/repository";
import type { SaleDetail } from "@/lib/sales/history";
import type { SaleReturn } from "@/lib/sales/returns";

export type DayRow = { date: string; transactions: number; units: number; revenue: number };
export type ProductRow = { productId: string; productName: string; units: number; revenue: number; cost: number; profit: number; share: number };
export type PaymentRow = { method: string; transactions: number; revenue: number; share: number };

export type SalesReport = {
  revenue: number;
  /** Cost of goods sold: units x the product's cost at the time of sale. */
  cogs: number;
  grossProfit: number;
  /** Discounts given (member, voucher, points). Revenue is already after them. */
  discounts: number;
  /** PPN collected. Not part of revenue. */
  tax: number;
  /** Delivery fees charged on online orders. Not goods sold, so not part of revenue; added to profit. */
  deliveryFees: number;
  /** Revenue given back on returns made in the period (refunds without their tax). Revenue is already after it. */
  returns: number;
  returnCount: number;
  /** Units taken back on those returns. Units is already after them. */
  returnedUnits: number;
  transactions: number;
  units: number;
  averageTicket: number;
  byDay: DayRow[];
  byProduct: ProductRow[];
  byPayment: PaymentRow[];
};

/** A date as YYYY-MM-DD in the viewer's own time zone, so a sale at 11pm counts for that day. */
export function localDateKey(value: Date | string) {
  const date = typeof value === "string" ? new Date(value) : value;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Midnight at the start of a YYYY-MM-DD day, in the viewer's time zone. */
export function startOfLocalDay(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function addDays(dateKey: string, days: number) {
  const date = startOfLocalDay(dateKey);
  date.setDate(date.getDate() + days);
  return localDateKey(date);
}

/** Every day from `from` to `to` inclusive, so days with no sales still get a row. */
function daysBetween(from: string, to: string) {
  const days: string[] = [];
  for (let day = from; day <= to && days.length < 366; day = addDays(day, 1)) days.push(day);
  return days;
}

/**
 * Adds up the sales made from `from` to `to`, less the returns made in the same days: a return
 * counts on the day the goods came back, whenever they were sold.
 */
export function buildSalesReport(sales: SaleDetail[], from: string, to: string, saleReturns: SaleReturn[] = []): SalesReport {
  const dayRows = new Map<string, DayRow>(daysBetween(from, to).map((date) => [date, { date, transactions: 0, units: 0, revenue: 0 }]));
  const productRows = new Map<string, ProductRow>();
  const paymentRows = new Map<string, PaymentRow>();
  let revenue = 0;
  let cogs = 0;
  let discounts = 0;
  let tax = 0;
  let deliveryFees = 0;
  let units = 0;
  let returns = 0;
  let returnedUnits = 0;

  for (const sale of sales) {
    const saleUnits = sale.items.reduce((sum, item) => sum + item.quantity, 0);
    // Tax is collected for the tax office and a delivery fee pays for the delivery, so revenue is what is left after both.
    const net = sale.total - (sale.tax ?? 0) - (sale.deliveryFee ?? 0);
    tax += sale.tax ?? 0;
    deliveryFees += sale.deliveryFee ?? 0;
    revenue += net;
    discounts += sale.discount ?? 0;
    units += saleUnits;
    // A sale-wide discount is shared across its items, so product revenue adds up to the sale total.
    const itemsTotal = sale.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
    const paidShare = itemsTotal > 0 ? net / itemsTotal : 1;

    const dateKey = localDateKey(sale.createdAt);
    const day = dayRows.get(dateKey) ?? { date: dateKey, transactions: 0, units: 0, revenue: 0 };
    day.transactions += 1;
    day.units += saleUnits;
    day.revenue += net;
    dayRows.set(dateKey, day);

    const payment = paymentRows.get(sale.paymentMethod) ?? { method: sale.paymentMethod, transactions: 0, revenue: 0, share: 0 };
    payment.transactions += 1;
    payment.revenue += net;
    paymentRows.set(sale.paymentMethod, payment);

    for (const item of sale.items) {
      const product = productRows.get(item.productId) ?? { productId: item.productId, productName: item.productName, units: 0, revenue: 0, cost: 0, profit: 0, share: 0 };
      const lineCost = item.quantity * (item.unitCost ?? 0);
      cogs += lineCost;
      product.units += item.quantity;
      product.revenue += item.quantity * item.unitPrice * paidShare;
      product.cost += lineCost;
      product.profit = product.revenue - product.cost;
      productRows.set(item.productId, product);
    }
  }

  for (const saleReturn of saleReturns) {
    // The refund without its tax is the revenue given back; restocked goods take their cost back off.
    const net = saleReturn.refund - saleReturn.taxBack;
    const quantity = saleReturn.items.reduce((sum, item) => sum + item.quantity, 0);
    const costBack = saleReturn.restock ? saleReturn.items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0) : 0;
    revenue -= net;
    returns += net;
    tax -= saleReturn.taxBack;
    cogs -= costBack;
    units -= quantity;
    returnedUnits += quantity;

    const dateKey = localDateKey(saleReturn.createdAt);
    const day = dayRows.get(dateKey) ?? { date: dateKey, transactions: 0, units: 0, revenue: 0 };
    day.units -= quantity;
    day.revenue -= net;
    dayRows.set(dateKey, day);

    const payment = paymentRows.get(saleReturn.refundMethod) ?? { method: saleReturn.refundMethod, transactions: 0, revenue: 0, share: 0 };
    payment.revenue -= net;
    paymentRows.set(saleReturn.refundMethod, payment);

    // The refund is shared across the goods the same way a sale's discount is.
    const paidShare = saleReturn.goodsValue > 0 ? net / saleReturn.goodsValue : 0;
    for (const item of saleReturn.items) {
      const product = productRows.get(item.productId) ?? { productId: item.productId, productName: item.productName, units: 0, revenue: 0, cost: 0, profit: 0, share: 0 };
      product.units -= item.quantity;
      product.revenue -= item.quantity * item.unitPrice * paidShare;
      if (saleReturn.restock) product.cost -= item.quantity * item.unitCost;
      product.profit = product.revenue - product.cost;
      productRows.set(item.productId, product);
    }
  }

  const share = (amount: number) => (revenue > 0 ? (amount / revenue) * 100 : 0);

  return {
    revenue,
    cogs,
    grossProfit: revenue - cogs,
    discounts,
    tax,
    deliveryFees,
    returns,
    returnCount: saleReturns.length,
    returnedUnits,
    transactions: sales.length,
    units,
    averageTicket: sales.length > 0 ? revenue / sales.length : 0,
    byDay: Array.from(dayRows.values()).sort((left, right) => left.date.localeCompare(right.date)),
    byProduct: Array.from(productRows.values()).map((row) => ({ ...row, share: share(row.revenue) })).sort((left, right) => right.revenue - left.revenue),
    byPayment: Array.from(paymentRows.values()).map((row) => ({ ...row, share: share(row.revenue) })).sort((left, right) => right.revenue - left.revenue),
  };
}

export type ExpenseLine = { category: ExpenseCategory; amount: number; share: number };

export type ProfitAndLoss = {
  revenue: number;
  cogs: number;
  grossProfit: number;
  grossMargin: number;
  /** Delivery fees charged, on top of gross profit. */
  deliveryFees: number;
  expenses: number;
  byCategory: ExpenseLine[];
  netProfit: number;
  netMargin: number;
};

/** Revenue - cost of goods = gross profit; gross profit + delivery fees - operating expenses = net profit. */
export function buildProfitAndLoss(report: SalesReport, expenses: Expense[]): ProfitAndLoss {
  const totals = new Map<ExpenseCategory, number>();
  for (const expense of expenses) totals.set(expense.category, (totals.get(expense.category) ?? 0) + expense.amount);
  const expenseTotal = Array.from(totals.values()).reduce((sum, amount) => sum + amount, 0);
  const netProfit = report.grossProfit + report.deliveryFees - expenseTotal;
  const margin = (amount: number) => (report.revenue > 0 ? (amount / report.revenue) * 100 : 0);

  return {
    revenue: report.revenue,
    cogs: report.cogs,
    grossProfit: report.grossProfit,
    grossMargin: margin(report.grossProfit),
    deliveryFees: report.deliveryFees,
    expenses: expenseTotal,
    byCategory: Array.from(totals, ([category, amount]) => ({ category, amount, share: expenseTotal > 0 ? (amount / expenseTotal) * 100 : 0 })).sort((left, right) => right.amount - left.amount),
    netProfit,
    netMargin: margin(netProfit),
  };
}
