// Operating expenses (rent, salaries, marketing ...). Material purchases are not entered here:
// their cost reaches profit through each product's cost (HPP) instead.

import { demoCreateExpense, demoDeleteExpense, demoGetExpensesInRange, demoUpdateExpense } from "@/lib/demo/store";
import { getStoreId, isAuthDisabled } from "@/lib/env";
import type { PaymentMethod } from "@/lib/sales/repository";
import { createClient } from "@/lib/supabase/client";

export const EXPENSE_CATEGORIES = ["rent", "salaries", "marketing", "utilities", "shipping", "supplies", "commissions", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

/** On-screen names, shaped like `Text` in src/lib/locale.tsx so `tx()` can show them. */
export const expenseCategoryLabels: Record<ExpenseCategory, { en: string; id: string }> = {
  rent: { en: "Rent", id: "Sewa" },
  salaries: { en: "Salaries", id: "Gaji" },
  marketing: { en: "Marketing & ads", id: "Pemasaran & iklan" },
  utilities: { en: "Utilities & internet", id: "Listrik, air & internet" },
  shipping: { en: "Shipping", id: "Ongkos kirim" },
  supplies: { en: "Office & tools", id: "Perlengkapan & alat" },
  commissions: { en: "Partner commissions", id: "Komisi rekanan" },
  other: { en: "Other", id: "Lainnya" },
};

export type Expense = {
  id: string;
  category: ExpenseCategory;
  description: string;
  /** Rupiah, like every other amount in the app. */
  amount: number;
  /** The day the money was spent, YYYY-MM-DD. */
  spentOn: string;
  /** How it was paid. Missing on expenses recorded before this was asked; those count as cash. */
  paymentMethod?: PaymentMethod;
  createdAt: string;
};

export type ExpenseInput = Pick<Expense, "category" | "description" | "amount" | "spentOn" | "paymentMethod">;

type ExpenseRow = { id: string; category: ExpenseCategory; description: string; amount: number | string; spent_on: string; payment_method?: PaymentMethod | null; created_at: string };

function validate(input: ExpenseInput) {
  if (!(input.amount > 0)) throw new Error("Enter an amount above zero.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.spentOn)) throw new Error("Choose a date.");
}

/** Expenses spent from `fromKey` to `toKey`, both YYYY-MM-DD and both included. Newest first. */
export async function getExpensesInRange(fromKey: string, toKey: string): Promise<Expense[]> {
  if (isAuthDisabled()) return demoGetExpensesInRange(fromKey, toKey);
  const storeId = getStoreId();
  if (!storeId) return [];

  const { data, error } = await createClient()
    .from("expenses")
    .select("id, category, description, amount, spent_on, payment_method, created_at")
    .eq("store_id", storeId)
    .gte("spent_on", fromKey)
    .lte("spent_on", toKey)
    .order("spent_on", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw error;

  return (data as ExpenseRow[]).map((row) => ({ id: row.id, category: row.category, description: row.description, amount: Number(row.amount), spentOn: row.spent_on, paymentMethod: row.payment_method ?? "cash", createdAt: row.created_at }));
}

export async function createExpense(input: ExpenseInput) {
  validate(input);
  if (isAuthDisabled()) return demoCreateExpense(input);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before adding expenses.");
  const { data: { user } } = await createClient().auth.getUser();
  if (!user) throw new Error("Sign in before adding an expense.");

  const { error } = await createClient().from("expenses").insert({ store_id: storeId, created_by: user.id, category: input.category, description: input.description, amount: input.amount, spent_on: input.spentOn, payment_method: input.paymentMethod ?? "cash" });
  if (error) throw error;
}

export async function updateExpense(expenseId: string, input: ExpenseInput) {
  validate(input);
  if (isAuthDisabled()) return demoUpdateExpense(expenseId, input);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before editing expenses.");

  const { error } = await createClient().from("expenses").update({ category: input.category, description: input.description, amount: input.amount, spent_on: input.spentOn, payment_method: input.paymentMethod ?? "cash" }).eq("store_id", storeId).eq("id", expenseId);
  if (error) throw error;
}

export async function deleteExpense(expenseId: string) {
  if (isAuthDisabled()) return demoDeleteExpense(expenseId);
  const storeId = getStoreId();
  if (!storeId) throw new Error("Configure a valid store before deleting expenses.");

  const { error } = await createClient().from("expenses").delete().eq("store_id", storeId).eq("id", expenseId);
  if (error) throw error;
}
