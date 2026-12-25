// The journal and the accounting reports, worked out from what the shop has recorded.
//
// Nothing here touches the database. buildJournal() turns sales, payments, expenses, purchases,
// supplier bills, capital, production and stock changes into balanced double-entry journal
// entries, adds the manual entries, and the report functions below add them up. Because the
// journal is rebuilt from the records every time, it always agrees with them.
//
// How each record is booked (debit / credit):
//   Sale             customers owe us (or cash / bank when paid at the till) and sales discounts
//                    / sales, tax collected, rounding; plus cost of goods sold / stock of perfumes
//   Later payment    cash or bank / customers owe us
//   Return           sales returns and tax collected / cash or bank (the refund); goods back on
//                    the shelf: stock of perfumes / cost of goods sold, at their cost on the sale
//   Expense          the expense / cash or bank (older expenses without a payment method: cash)
//   Material bought  stock of materials / cash, or we owe suppliers when its bill is not paid
//   Production       stock of perfumes / stock of materials, at the materials' cost
//   Stock change     stock differences / stock (or the other way round for a gain), at cost
//   Other bill       other supplier bills / we owe suppliers
//   Consignment      not booked when goods go to a partner or come from a supplier: ours stay our
//                    stock, theirs never were. A bill for a supplier's goods that sold puts back the
//                    stock their sale took off: stock of perfumes / we owe suppliers
//   Bill paid        we owe suppliers / cash or bank
//   Owner's capital  cash / owner's capital; drawings: owner's drawings / cash
//   Fixed asset      equipment / cash, bank, owner's capital or opening balances; at each month's
//                    end, depreciation / equipment worn down (all assets in one entry); sold:
//                    cash or bank and worn down / equipment, the gain to other income or the
//                    loss to other expenses

import { depreciationSchedule, disposalResult, monthEnd, type AssetFunding, type FixedAsset } from "@/lib/assets/repository";
import type { CapitalMove } from "@/lib/capital/repository";
import type { Payable, PayablePayment } from "@/lib/debts/repository";
import { expenseCategoryLabels, type Expense } from "@/lib/expenses/repository";
import type { InventoryMovement } from "@/lib/inventory/repository";
import { text, type Text } from "@/lib/locale";
import { movementReasonLabels, type MaterialMovement } from "@/lib/materials/repository";
import { localDateKey } from "@/lib/reports/summary";
import type { SaleDetail } from "@/lib/sales/history";
import type { SaleReturn } from "@/lib/sales/returns";
import type { PaymentMethod } from "@/lib/sales/repository";
import type { SalePayment } from "@/lib/shifts/repository";

import { accountByKey, ACCOUNTS, CASH_ACCOUNTS, expenseAccount, isDebitNormal, type AccountKey, type AccountType } from "./accounts";

export type ManualEntryKind = "manual" | "opening" | "correction";

export type ManualLine = { account: AccountKey; debit: number; credit: number; note: string };

export type ManualEntry = {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  description: string;
  kind: ManualEntryKind;
  createdAt: string;
  lines: ManualLine[];
};

/** Everything the journal is built from, for all dates up to now. */
export type AccountingSources = {
  sales: SaleDetail[];
  payments: SalePayment[];
  expenses: Expense[];
  materialMovements: MaterialMovement[];
  payables: Payable[];
  payablePayments: PayablePayment[];
  capital: CapitalMove[];
  inventoryMovements: InventoryMovement[];
  /** Cost (HPP) of one unit of each product now, for valuing stock changes. */
  productCosts: Record<string, number>;
  manualEntries: ManualEntry[];
  /** The fixed asset register; depreciation is worked out from it. */
  assets: FixedAsset[];
  /** Goods taken back from sales, and the money given back. */
  returns: SaleReturn[];
};

export type JournalSource = "sale" | "payment" | "return" | "expense" | "purchase" | "production" | "material_stock" | "bill" | "bill_payment" | "capital" | "product_stock" | "asset" | "depreciation" | "manual";

export type JournalLine = { account: AccountKey; debit: number; credit: number };

export type JournalEntry = {
  id: string;
  /** YYYY-MM-DD, in the shop's local time. */
  date: string;
  /** When it happened, for ordering entries on the same day. */
  at: string;
  source: JournalSource;
  description: Text;
  /** The page where the record behind the entry can be seen. */
  href: string | null;
  /** Set for manual entries, which can be deleted. */
  manualId: string | null;
  lines: JournalLine[];
};

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Payments taken within this long of the sale are booked as part of it, paid at the till. */
const AT_THE_TILL_MS = 2 * 60 * 1000;

const moneyAccount = (method: PaymentMethod): AccountKey => (method === "cash" ? "cash" : "bank");

const productReasonLabels: Record<string, Text> = {
  manual_adjustment: text("manual adjustment", "penyesuaian manual"),
  damaged_goods: text("damaged goods", "barang rusak"),
  return_to_stock: text("returned to stock", "kembali ke stok"),
  stock_take: text("stock count", "stok opname"),
};

/** Builds one entry, dropping empty lines. Debit and credit each become a positive amount. */
function makeEntry(entry: Omit<JournalEntry, "lines">, lines: Array<{ account: AccountKey; amount: number; side: "debit" | "credit" }>): JournalEntry | null {
  const kept: JournalLine[] = [];
  for (const line of lines) {
    const amount = round2(line.amount);
    if (Math.abs(amount) < 0.005) continue;
    // A negative amount goes on the other side, e.g. rounding down.
    const side = amount > 0 ? line.side : line.side === "debit" ? "credit" : "debit";
    kept.push({ account: line.account, debit: side === "debit" ? Math.abs(amount) : 0, credit: side === "credit" ? Math.abs(amount) : 0 });
  }
  return kept.length >= 2 ? { ...entry, lines: kept } : null;
}

const dr = (account: AccountKey, amount: number) => ({ account, amount, side: "debit" as const });
const cr = (account: AccountKey, amount: number) => ({ account, amount, side: "credit" as const });

/** `today` (YYYY-MM-DD) sets the last month depreciation is booked for: depreciation of the current month is dated its last day. */
export function buildJournal(sources: AccountingSources, today: string = localDateKey(new Date())): JournalEntry[] {
  const entries: JournalEntry[] = [];
  const push = (entry: JournalEntry | null) => {
    if (entry) entries.push(entry);
  };

  // ---------- Sales and the payments for them ----------
  const paymentsBySale = new Map<string, SalePayment[]>();
  for (const payment of sources.payments) paymentsBySale.set(payment.saleId, [...(paymentsBySale.get(payment.saleId) ?? []), payment]);

  for (const sale of sources.sales) {
    const itemsTotal = sale.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
    const cost = sale.items.reduce((sum, item) => sum + item.quantity * (item.unitCost ?? 0), 0);
    const discount = sale.discount ?? 0;
    const tax = sale.tax ?? 0;
    // Online orders: delivery is charged on top of the goods and booked as other income, not sales.
    const deliveryFee = sale.deliveryFee ?? 0;
    // Rounding is whatever is left between the items and the total.
    const rounding = round2(sale.total - (itemsTotal - discount + tax + deliveryFee));
    const payments = paymentsBySale.get(sale.id) ?? [];
    const saleTime = new Date(sale.createdAt).getTime();
    const atTill = payments.filter((payment) => Math.abs(new Date(payment.paidAt).getTime() - saleTime) <= AT_THE_TILL_MS);
    const later = payments.filter((payment) => !atTill.includes(payment));
    // Sales recorded before payments were logged one by one have none; their paid part was paid at the till.
    const logged = payments.reduce((sum, payment) => sum + payment.amount, 0);
    const unlogged = Math.max(0, (sale.paidAmount ?? sale.total) - logged);
    const paidAtTill = new Map<AccountKey, number>();
    for (const payment of atTill) paidAtTill.set(moneyAccount(payment.method), (paidAtTill.get(moneyAccount(payment.method)) ?? 0) + payment.amount);
    if (unlogged > 0.5) paidAtTill.set(moneyAccount(sale.paymentMethod), (paidAtTill.get(moneyAccount(sale.paymentMethod)) ?? 0) + unlogged);
    const paidNow = Array.from(paidAtTill.values()).reduce((sum, amount) => sum + amount, 0);

    const who = sale.customerName ? ` · ${sale.customerName}` : "";
    const note = sale.note ? ` · ${sale.note}` : "";
    push(makeEntry(
      { id: `sale:${sale.id}`, date: localDateKey(sale.createdAt), at: sale.createdAt, source: "sale", description: text(`Sale${who}${note}`, `Penjualan${who}${note}`), href: `/sales/${sale.id}`, manualId: null },
      [
        ...Array.from(paidAtTill.entries()).map(([account, amount]) => dr(account, amount)),
        dr("receivables", sale.total - paidNow),
        dr("sales_discounts", discount),
        cr("sales", itemsTotal),
        cr("tax_payable", tax),
        cr("rounding", rounding),
        cr("other_income", deliveryFee),
        dr("cogs", cost),
        cr("inventory_goods", cost),
      ],
    ));

    for (const payment of later) {
      push(makeEntry(
        { id: `payment:${payment.id}`, date: localDateKey(payment.paidAt), at: payment.paidAt, source: "payment", description: text(`Payment received${who}`, `Pembayaran diterima${who}`), href: `/sales/${sale.id}`, manualId: null },
        [dr(moneyAccount(payment.method), payment.amount), cr("receivables", payment.amount)],
      ));
    }
  }

  // ---------- Returns: the refund comes off sales and the tax collected ----------
  for (const saleReturn of sources.returns ?? []) {
    const cost = saleReturn.restock ? saleReturn.items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0) : 0;
    const what = saleReturn.items.map((item) => `${item.quantity} ${item.productName}`).join(", ");
    push(makeEntry(
      { id: `return:${saleReturn.id}`, date: localDateKey(saleReturn.createdAt), at: saleReturn.createdAt, source: "return", description: text(`Return ${saleReturn.number}: ${what}`, `Retur ${saleReturn.number}: ${what}`), href: `/sales/${saleReturn.saleId}`, manualId: null },
      [
        dr("sales_returns", saleReturn.refund - saleReturn.taxBack),
        dr("tax_payable", saleReturn.taxBack),
        cr(moneyAccount(saleReturn.refundMethod), saleReturn.refund),
        // Damaged goods are not restocked: their cost stays in cost of goods sold.
        dr("inventory_goods", cost),
        cr("cogs", cost),
      ],
    ));
  }

  // ---------- Expenses ----------
  for (const expense of sources.expenses) {
    const label = expenseCategoryLabels[expense.category];
    const detail = expense.description ? `: ${expense.description}` : "";
    push(makeEntry(
      { id: `expense:${expense.id}`, date: expense.spentOn, at: expense.createdAt, source: "expense", description: text(`${label.en}${detail}`, `${label.id}${detail}`), href: "/expenses", manualId: null },
      [dr(expenseAccount[expense.category], expense.amount), cr(moneyAccount(expense.paymentMethod ?? "cash"), expense.amount)],
    ));
  }

  // ---------- Materials: purchases, production and stock changes ----------
  const billForMovement = new Map(sources.payables.filter((bill) => bill.materialMovementId).map((bill) => [bill.materialMovementId as string, bill]));
  const productionGroups = new Map<string, { at: string; reference: string; value: number }>();

  for (const movement of sources.materialMovements) {
    const value = Math.abs(movement.quantityDelta) * movement.unitCost;
    const amountText = `${Math.abs(movement.quantityDelta)} ${movement.unit} ${movement.materialName}`;
    if (movement.reason === "purchase") {
      const bill = billForMovement.get(movement.id);
      const onCredit = bill !== undefined;
      // The unit cost is stored rounded, so a bill's own amount is what is really owed.
      const cost = bill?.amount ?? value;
      const from = movement.supplierName ? ` · ${movement.supplierName}` : "";
      push(makeEntry(
        { id: `purchase:${movement.id}`, date: localDateKey(movement.createdAt), at: movement.createdAt, source: "purchase", description: onCredit ? text(`Bought ${amountText}, not paid yet${from}`, `Beli ${amountText}, belum dibayar${from}`) : text(`Bought ${amountText}${from}`, `Beli ${amountText}${from}`), href: "/materials", manualId: null },
        [dr("inventory_materials", cost), cr(onCredit ? "payables" : "cash", cost)],
      ));
    } else if (movement.reason === "production") {
      // One entry per batch: everything used for it, made into perfume stock at cost.
      const key = `${movement.reference ?? ""}@${movement.createdAt.slice(0, 16)}`;
      const group = productionGroups.get(key) ?? { at: movement.createdAt, reference: movement.reference ?? "", value: 0 };
      productionGroups.set(key, { ...group, value: group.value + value });
    } else {
      const reason = movementReasonLabels[movement.reason];
      const gain = movement.quantityDelta > 0;
      push(makeEntry(
        { id: `material:${movement.id}`, date: localDateKey(movement.createdAt), at: movement.createdAt, source: "material_stock", description: text(`Material stock ${gain ? "up" : "down"}: ${amountText} (${reason.en.toLowerCase()})`, `Stok bahan ${gain ? "naik" : "turun"}: ${amountText} (${reason.id.toLowerCase()})`), href: "/materials", manualId: null },
        gain ? [dr("inventory_materials", value), cr("stock_differences", value)] : [dr("stock_differences", value), cr("inventory_materials", value)],
      ));
    }
  }

  for (const [key, group] of productionGroups) {
    const name = group.reference ? ` ${group.reference}` : "";
    push(makeEntry(
      { id: `production:${key}`, date: localDateKey(group.at), at: group.at, source: "production", description: text(`Production${name}: materials made into perfume`, `Produksi${name}: bahan jadi parfum`), href: "/production", manualId: null },
      [dr("inventory_goods", group.value), cr("inventory_materials", group.value)],
    ));
  }

  // ---------- Product stock changes (production receipts are covered above) ----------
  const countGroups = new Map<string, { at: string; reference: string; value: number }>();
  for (const movement of sources.inventoryMovements) {
    if (movement.reason === "production_receipt") continue;
    // Consigned goods moving: ours are still our stock at the partner's, a supplier's are not ours.
    if (movement.reason.startsWith("consignment_")) continue;
    // Goods back from a return are booked with the return, at their cost on the sale.
    if (movement.reason === "sale_return") continue;
    const value = movement.quantityDelta * (sources.productCosts[movement.productId] ?? 0);
    if (movement.reason === "stock_take") {
      // A stock count changes many products at once: one entry for the whole count.
      const key = `${movement.reference ?? ""}@${movement.createdAt.slice(0, 16)}`;
      const group = countGroups.get(key) ?? { at: movement.createdAt, reference: movement.reference ?? "", value: 0 };
      countGroups.set(key, { ...group, value: group.value + value });
      continue;
    }
    const reason = productReasonLabels[movement.reason] ?? text(movement.reason);
    const amountText = `${Math.abs(movement.quantityDelta)} ${movement.productName}`;
    push(makeEntry(
      { id: `stock:${movement.id}`, date: localDateKey(movement.createdAt), at: movement.createdAt, source: "product_stock", description: text(`Stock ${value >= 0 ? "up" : "down"}: ${amountText} (${reason.en})`, `Stok ${value >= 0 ? "naik" : "turun"}: ${amountText} (${reason.id})`), href: "/inventory", manualId: null },
      [dr("inventory_goods", value), cr("stock_differences", value)],
    ));
  }
  for (const [key, group] of countGroups) {
    push(makeEntry(
      { id: `count:${key}`, date: localDateKey(group.at), at: group.at, source: "product_stock", description: text(`Stock count${group.reference ? `: ${group.reference}` : ""}`, `Stok opname${group.reference ? `: ${group.reference}` : ""}`), href: "/stock-count", manualId: null },
      [dr("inventory_goods", group.value), cr("stock_differences", group.value)],
    ));
  }

  // ---------- Supplier bills and payments ----------
  const billById = new Map(sources.payables.map((bill) => [bill.id, bill]));
  for (const bill of sources.payables) {
    // A bill for a material purchase is already booked with the purchase.
    if (bill.materialMovementId) continue;
    const from = bill.supplierName ? ` · ${bill.supplierName}` : "";
    push(makeEntry(
      { id: `bill:${bill.id}`, date: localDateKey(bill.createdAt), at: bill.createdAt, source: "bill", description: text(`Supplier bill: ${bill.description}${from}`, `Tagihan pemasok: ${bill.description}${from}`), href: "/debts", manualId: null },
      // A supplier's consigned goods that sold: their sale took them off our stock at cost, the bill puts that back.
      [dr(bill.consignmentId ? "inventory_goods" : "other_purchases", bill.amount), cr("payables", bill.amount)],
    ));
  }
  for (const payment of sources.payablePayments) {
    const bill = billById.get(payment.payableId);
    const what = bill ? `: ${bill.description}` : "";
    push(makeEntry(
      { id: `bill-payment:${payment.id}`, date: localDateKey(payment.paidAt), at: payment.paidAt, source: "bill_payment", description: text(`Paid supplier${what}`, `Bayar pemasok${what}`), href: "/debts", manualId: null },
      [dr("payables", payment.amount), cr(moneyAccount(payment.method), payment.amount)],
    ));
  }

  // ---------- Owner's capital ----------
  for (const move of sources.capital) {
    const note = move.note ? `: ${move.note}` : "";
    const deposit = move.kind === "deposit";
    push(makeEntry(
      { id: `capital:${move.id}`, date: move.movedOn, at: move.createdAt, source: "capital", description: deposit ? text(`Owner put money in${note}`, `Pemilik setor modal${note}`) : text(`Owner took money out${note}`, `Pemilik ambil uang (prive)${note}`), href: "/capital", manualId: null },
      deposit ? [dr("cash", move.amount), cr("capital", move.amount)] : [dr("drawings", move.amount), cr("cash", move.amount)],
    ));
  }

  // ---------- Fixed assets ----------
  const fundedFrom: Record<AssetFunding, AccountKey> = { cash: "cash", bank: "bank", owner: "capital", opening: "opening_balances" };
  const thisMonth = today.slice(0, 7);
  const depreciationByMonth = new Map<string, { amount: number; assets: number }>();
  for (const asset of sources.assets) {
    const opening = asset.paidFrom === "opening";
    push(makeEntry(
      { id: `asset:${asset.id}`, date: asset.acquiredOn, at: asset.createdAt, source: "asset", description: opening ? text(`Already owned: ${asset.name}`, `Sudah dimiliki: ${asset.name}`) : text(`Bought ${asset.name}`, `Beli ${asset.name}`), href: "/assets", manualId: null },
      [dr("equipment", asset.cost), cr(fundedFrom[asset.paidFrom], asset.cost)],
    ));
    // A sold asset's months all come before the sale; otherwise up to this month.
    for (const row of depreciationSchedule(asset)) {
      if (!asset.disposedOn && row.month > thisMonth) break;
      const month = depreciationByMonth.get(row.month) ?? { amount: 0, assets: 0 };
      depreciationByMonth.set(row.month, { amount: month.amount + row.amount, assets: month.assets + 1 });
    }
    if (asset.disposedOn) {
      const result = disposalResult(asset);
      const sold = asset.disposalAmount > 0;
      push(makeEntry(
        { id: `asset-disposal:${asset.id}`, date: asset.disposedOn, at: `${asset.disposedOn}T23:59:59`, source: "asset", description: sold ? text(`Sold ${asset.name}`, `Jual ${asset.name}`) : text(`Wrote off ${asset.name}`, `Hapus buku ${asset.name}`), href: "/assets", manualId: null },
        [
          dr(asset.disposalTo, asset.disposalAmount),
          dr("accumulated_depreciation", result.accumulated),
          cr("equipment", asset.cost),
          result.gain >= 0 ? cr("other_income", result.gain) : dr("expense_other", -result.gain),
        ],
      ));
    }
  }
  for (const [month, total] of depreciationByMonth) {
    const date = monthEnd(month);
    const [year, monthNumber] = month.split("-").map(Number);
    const when = (locale: string) => new Date(Date.UTC(year, monthNumber - 1, 1)).toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" });
    push(makeEntry(
      { id: `depreciation:${month}`, date, at: `${date}T23:59:59`, source: "depreciation", description: text(`Depreciation for ${when("en-GB")} (${total.assets} ${total.assets === 1 ? "asset" : "assets"})`, `Penyusutan ${when("id-ID")} (${total.assets} aset)`), href: "/assets", manualId: null },
      [dr("depreciation", total.amount), cr("accumulated_depreciation", total.amount)],
    ));
  }

  // ---------- Manual entries ----------
  for (const manual of sources.manualEntries) {
    entries.push({ id: `manual:${manual.id}`, date: manual.date, at: manual.createdAt, source: "manual", description: text(manual.description), href: null, manualId: manual.id, lines: manual.lines.map((line) => ({ account: line.account, debit: line.debit, credit: line.credit })) });
  }

  return entries.sort((left, right) => left.date.localeCompare(right.date) || left.at.localeCompare(right.at));
}

// ---------- Adding it up ----------

/** Debits minus credits for each account, over the entries given. */
function totals(entries: JournalEntry[]) {
  const sums = new Map<AccountKey, number>();
  for (const entry of entries) for (const line of entry.lines) sums.set(line.account, (sums.get(line.account) ?? 0) + line.debit - line.credit);
  return sums;
}

/** An account's balance on its normal side: debit minus credit for assets and expenses, credit minus debit otherwise. */
export function normalBalance(account: AccountKey, debitMinusCredit: number) {
  const type = accountByKey.get(account)?.type ?? "asset";
  return round2(isDebitNormal(type) ? debitMinusCredit : -debitMinusCredit);
}

export const entriesBetween = (entries: JournalEntry[], from: string, to: string) => entries.filter((entry) => entry.date >= from && entry.date <= to);
export const entriesUpTo = (entries: JournalEntry[], to: string) => entries.filter((entry) => entry.date <= to);

/** Every account's balance (debit minus credit) at the end of a day. */
export const balancesAt = (entries: JournalEntry[], to: string) => totals(entriesUpTo(entries, to));

export type LedgerRow = { entry: JournalEntry; debit: number; credit: number; balance: number };

/** One account's lines between two dates, with the running balance on its normal side. */
export function ledger(entries: JournalEntry[], account: AccountKey, from: string, to: string) {
  const before = entries.filter((entry) => entry.date < from);
  let running = normalBalance(account, totals(before).get(account) ?? 0);
  const opening = running;
  const debitNormal = isDebitNormal(accountByKey.get(account)?.type ?? "asset");
  const rows: LedgerRow[] = [];
  for (const entry of entriesBetween(entries, from, to)) {
    for (const line of entry.lines) {
      if (line.account !== account) continue;
      running = round2(running + (debitNormal ? line.debit - line.credit : line.credit - line.debit));
      rows.push({ entry, debit: line.debit, credit: line.credit, balance: running });
    }
  }
  return { opening, rows, closing: running };
}

/** Every account with a balance at the end of a day, in the debit or the credit column. */
export function trialBalance(entries: JournalEntry[], to: string) {
  const sums = balancesAt(entries, to);
  const rows = Array.from(accountByKey.values())
    .map((account) => {
      const balance = round2(sums.get(account.key) ?? 0);
      return { account, debit: balance > 0 ? balance : 0, credit: balance < 0 ? -balance : 0 };
    })
    .filter((row) => row.debit > 0 || row.credit > 0);
  return { rows, debit: round2(rows.reduce((sum, row) => sum + row.debit, 0)), credit: round2(rows.reduce((sum, row) => sum + row.credit, 0)) };
}

export type StatementRow = { account: AccountKey; amount: number };

const rowsFor = (sums: Map<AccountKey, number>, keys: AccountKey[]) => keys.map((account) => ({ account, amount: normalBalance(account, sums.get(account) ?? 0) })).filter((row) => Math.abs(row.amount) >= 0.005);
const sum = (rows: StatementRow[]) => round2(rows.reduce((total, row) => total + row.amount, 0));

// Taken from the chart of accounts, in its order, so a new account always shows up in the reports.
const accountsOfType = (type: AccountType) => ACCOUNTS.filter((account) => account.type === type).map((account) => account.key);
const REVENUE: AccountKey[] = accountsOfType("revenue");
const COST_OF_SALES: AccountKey[] = ["cogs", "stock_differences", "other_purchases"];
const OPERATING: AccountKey[] = accountsOfType("expense").filter((key) => !COST_OF_SALES.includes(key));

/** Profit and loss between two dates (both included). */
export function profitAndLoss(entries: JournalEntry[], from: string, to: string) {
  const sums = totals(entriesBetween(entries, from, to));
  const revenue = rowsFor(sums, REVENUE);
  const costOfSales = rowsFor(sums, COST_OF_SALES);
  const operating = rowsFor(sums, OPERATING);
  const totalRevenue = sum(revenue);
  const totalCostOfSales = sum(costOfSales);
  const grossProfit = round2(totalRevenue - totalCostOfSales);
  const totalOperating = sum(operating);
  return { revenue, totalRevenue, costOfSales, totalCostOfSales, grossProfit, operating, totalOperating, netProfit: round2(grossProfit - totalOperating) };
}

/** Net profit of the entries given: revenue minus every expense. */
function netProfitOf(entries: JournalEntry[]) {
  const sums = totals(entries);
  let profit = 0;
  for (const [account, value] of sums) {
    const type = accountByKey.get(account)?.type;
    if (type === "revenue" || type === "expense") profit -= value;
  }
  return round2(profit);
}

const ASSETS: AccountKey[] = accountsOfType("asset");
const LIABILITIES: AccountKey[] = accountsOfType("liability");
const EQUITY: AccountKey[] = accountsOfType("equity");

/**
 * The balance sheet at the end of a day. Profit is not closed into equity by an entry; it is
 * shown as profit of earlier years and profit of this year up to the date.
 */
export function balanceSheet(entries: JournalEntry[], asOf: string) {
  const sums = balancesAt(entries, asOf);
  const assets = rowsFor(sums, ASSETS);
  const liabilities = rowsFor(sums, LIABILITIES);
  const equity = rowsFor(sums, EQUITY);
  const yearStart = `${asOf.slice(0, 4)}-01-01`;
  const earlierProfit = netProfitOf(entries.filter((entry) => entry.date < yearStart));
  const yearProfit = netProfitOf(entriesBetween(entries, yearStart, asOf));
  const totalAssets = sum(assets);
  const totalLiabilities = sum(liabilities);
  const totalEquity = round2(sum(equity) + earlierProfit + yearProfit);
  return { assets, totalAssets, liabilities, totalLiabilities, equity, earlierProfit, yearProfit, totalEquity, difference: round2(totalAssets - totalLiabilities - totalEquity) };
}

export type CashSection = "operating" | "investing" | "financing";
export type CashFlowRow = { key: string; section: CashSection; label: Text; amount: number };

const FINANCING: AccountKey[] = ["loans", "other_liabilities", "capital", "drawings", "opening_balances", "retained_earnings"];
const INVESTING: AccountKey[] = ["equipment", "accumulated_depreciation"];

/** Which line of the cash flow statement an entry's money belongs to. */
function cashFlowLine(entry: JournalEntry, cashChange: number): Omit<CashFlowRow, "amount"> {
  switch (entry.source) {
    case "sale":
    case "payment":
      return { key: "customers", section: "operating", label: text("Received from customers", "Diterima dari pelanggan") };
    case "return":
      return { key: "refunds", section: "operating", label: text("Refunded to customers", "Dikembalikan ke pelanggan") };
    case "expense":
      return { key: "expenses", section: "operating", label: text("Expenses paid", "Biaya dibayar") };
    case "purchase":
      return { key: "materials", section: "operating", label: text("Materials bought", "Pembelian bahan baku") };
    case "bill_payment":
      return { key: "suppliers", section: "operating", label: text("Paid to suppliers", "Dibayar ke pemasok") };
    case "asset":
      return cashChange < 0 ? { key: "assets_bought", section: "investing", label: text("Equipment bought", "Pembelian aset tetap") } : { key: "assets_sold", section: "investing", label: text("Equipment sold", "Penjualan aset tetap") };
    case "capital":
      return cashChange >= 0 ? { key: "capital_in", section: "financing", label: text("Owner put money in", "Setoran modal pemilik") } : { key: "capital_out", section: "financing", label: text("Owner took money out", "Prive pemilik") };
    default: {
      // Manual entries: named after the biggest line that is not cash or bank.
      const other = entry.lines.filter((line) => !CASH_ACCOUNTS.includes(line.account)).sort((left, right) => right.debit + right.credit - (left.debit + left.credit))[0];
      const account = other ? accountByKey.get(other.account) : undefined;
      if (!account) return { key: "other", section: "operating", label: text("Other", "Lainnya") };
      const section: CashSection = INVESTING.includes(account.key) ? "investing" : FINANCING.includes(account.key) ? "financing" : "operating";
      return { key: `account:${account.key}`, section, label: account.name };
    }
  }
}

/** Money in and out of cash and bank between two dates, grouped by where it came from or went. */
export function cashFlow(entries: JournalEntry[], from: string, to: string) {
  const cashAt = (list: JournalEntry[]) => {
    const sums = totals(list);
    return round2(CASH_ACCOUNTS.reduce((total, account) => total + (sums.get(account) ?? 0), 0));
  };
  const opening = cashAt(entries.filter((entry) => entry.date < from));
  const rows = new Map<string, CashFlowRow>();
  for (const entry of entriesBetween(entries, from, to)) {
    const change = round2(entry.lines.filter((line) => CASH_ACCOUNTS.includes(line.account)).reduce((total, line) => total + line.debit - line.credit, 0));
    // Moving money between cash and bank changes neither total.
    if (Math.abs(change) < 0.005) continue;
    const line = cashFlowLine(entry, change);
    const row = rows.get(line.key) ?? { ...line, amount: 0 };
    rows.set(line.key, { ...row, amount: round2(row.amount + change) });
  }
  const list = Array.from(rows.values());
  const section = (name: CashSection) => list.filter((row) => row.section === name);
  const net = round2(list.reduce((total, row) => total + row.amount, 0));
  return { opening, operating: section("operating"), investing: section("investing"), financing: section("financing"), net, closing: round2(opening + net) };
}

/** Stock in the books next to stock on hand at today's cost, and the difference. */
export function stockCheck(entries: JournalEntry[], asOf: string, onHand: { goods: number; materials: number }) {
  const sums = balancesAt(entries, asOf);
  const booksGoods = round2(sums.get("inventory_goods") ?? 0);
  const booksMaterials = round2(sums.get("inventory_materials") ?? 0);
  return {
    goods: { books: booksGoods, onHand: round2(onHand.goods), difference: round2(onHand.goods - booksGoods) },
    materials: { books: booksMaterials, onHand: round2(onHand.materials), difference: round2(onHand.materials - booksMaterials) },
  };
}
