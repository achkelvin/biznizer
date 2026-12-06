// The chart of accounts: a fixed list, enough for a small shop that makes and sells perfume.
//
// The keys are stored on manual journal lines, and save_journal_entry() in Supabase accepts only
// these keys (see supabase/migrations/20261127000400_accounting.sql), so add a key in both
// places. Codes follow the usual Indonesian layout: 1 assets, 2 liabilities, 3 equity,
// 4 revenue, 5 cost of goods, 6 operating expenses.

import type { ExpenseCategory } from "@/lib/expenses/repository";
import { text, type Text } from "@/lib/locale";

export type AccountType = "asset" | "liability" | "equity" | "revenue" | "expense";

export const ACCOUNT_KEYS = [
  "cash", "bank", "receivables", "inventory_goods", "inventory_materials", "prepaid", "equipment", "accumulated_depreciation",
  "payables", "tax_payable", "loans", "other_liabilities",
  "capital", "drawings", "opening_balances", "retained_earnings",
  "sales", "sales_returns", "sales_discounts", "rounding", "other_income",
  "cogs", "stock_differences", "other_purchases",
  "expense_rent", "expense_salaries", "expense_marketing", "expense_utilities", "expense_shipping", "expense_supplies", "expense_commissions",
  "bank_fees", "depreciation", "tax_expense", "expense_other",
] as const;

export type AccountKey = (typeof ACCOUNT_KEYS)[number];

export type Account = { key: AccountKey; code: string; name: Text; type: AccountType };

export const ACCOUNTS: Account[] = [
  { key: "cash", code: "1-1000", name: text("Cash", "Kas"), type: "asset" },
  { key: "bank", code: "1-1100", name: text("Bank and e-wallets (QRIS, transfer, card)", "Bank dan e-wallet (QRIS, transfer, kartu)"), type: "asset" },
  { key: "receivables", code: "1-1200", name: text("Customers owe us", "Piutang usaha"), type: "asset" },
  { key: "inventory_goods", code: "1-1300", name: text("Stock of perfumes", "Persediaan barang jadi"), type: "asset" },
  { key: "inventory_materials", code: "1-1400", name: text("Stock of materials", "Persediaan bahan baku"), type: "asset" },
  { key: "prepaid", code: "1-1500", name: text("Paid in advance", "Biaya dibayar di muka"), type: "asset" },
  { key: "equipment", code: "1-2000", name: text("Equipment", "Peralatan"), type: "asset" },
  { key: "accumulated_depreciation", code: "1-2100", name: text("Equipment worn down (depreciation)", "Akumulasi penyusutan"), type: "asset" },
  { key: "payables", code: "2-1000", name: text("We owe suppliers", "Utang usaha"), type: "liability" },
  { key: "tax_payable", code: "2-1100", name: text("Tax collected (PPN)", "Utang pajak (PPN)"), type: "liability" },
  { key: "loans", code: "2-2000", name: text("Loans", "Utang pinjaman"), type: "liability" },
  { key: "other_liabilities", code: "2-9000", name: text("Other amounts owed", "Utang lain-lain"), type: "liability" },
  { key: "capital", code: "3-1000", name: text("Owner's capital", "Modal pemilik"), type: "equity" },
  { key: "drawings", code: "3-1100", name: text("Owner's drawings", "Prive"), type: "equity" },
  { key: "opening_balances", code: "3-1200", name: text("Opening balances", "Saldo awal"), type: "equity" },
  { key: "retained_earnings", code: "3-2000", name: text("Retained earnings", "Laba ditahan"), type: "equity" },
  { key: "sales", code: "4-1000", name: text("Sales", "Penjualan"), type: "revenue" },
  { key: "sales_returns", code: "4-1050", name: text("Sales returns", "Retur penjualan"), type: "revenue" },
  { key: "sales_discounts", code: "4-1100", name: text("Sales discounts", "Potongan penjualan"), type: "revenue" },
  { key: "rounding", code: "4-2000", name: text("Rounding", "Pembulatan"), type: "revenue" },
  { key: "other_income", code: "4-9000", name: text("Other income", "Pendapatan lain"), type: "revenue" },
  { key: "cogs", code: "5-1000", name: text("Cost of goods sold (HPP)", "Harga pokok penjualan (HPP)"), type: "expense" },
  { key: "stock_differences", code: "5-1100", name: text("Stock differences", "Selisih stok"), type: "expense" },
  { key: "other_purchases", code: "5-1200", name: text("Other supplier bills", "Pembelian lain"), type: "expense" },
  { key: "expense_rent", code: "6-1000", name: text("Rent", "Sewa"), type: "expense" },
  { key: "expense_salaries", code: "6-1100", name: text("Salaries", "Gaji"), type: "expense" },
  { key: "expense_marketing", code: "6-1200", name: text("Marketing", "Pemasaran"), type: "expense" },
  { key: "expense_commissions", code: "6-1250", name: text("Partner commissions", "Komisi rekanan"), type: "expense" },
  { key: "expense_utilities", code: "6-1300", name: text("Utilities", "Listrik, air, internet"), type: "expense" },
  { key: "expense_shipping", code: "6-1400", name: text("Shipping", "Ongkos kirim"), type: "expense" },
  { key: "expense_supplies", code: "6-1500", name: text("Supplies", "Perlengkapan"), type: "expense" },
  { key: "bank_fees", code: "6-1600", name: text("Bank fees", "Biaya administrasi bank"), type: "expense" },
  { key: "depreciation", code: "6-1700", name: text("Depreciation", "Biaya penyusutan"), type: "expense" },
  { key: "tax_expense", code: "6-1800", name: text("Income tax (PPh final)", "Pajak penghasilan (PPh final)"), type: "expense" },
  { key: "expense_other", code: "6-9000", name: text("Other expenses", "Biaya lain-lain"), type: "expense" },
];

export const accountByKey = new Map(ACCOUNTS.map((account) => [account.key, account]));

/** Assets and expenses grow with a debit; liabilities, equity and revenue grow with a credit. */
export const isDebitNormal = (type: AccountType) => type === "asset" || type === "expense";

/** Cash and bank: the accounts the cash flow statement follows. */
export const CASH_ACCOUNTS: AccountKey[] = ["cash", "bank"];

/** The account each expense category on the Expenses page is booked to. */
export const expenseAccount: Record<ExpenseCategory, AccountKey> = {
  rent: "expense_rent",
  salaries: "expense_salaries",
  marketing: "expense_marketing",
  utilities: "expense_utilities",
  shipping: "expense_shipping",
  supplies: "expense_supplies",
  commissions: "expense_commissions",
  other: "expense_other",
};

export const isAccountKey = (value: string): value is AccountKey => (ACCOUNT_KEYS as readonly string[]).includes(value);
