"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { createExpense, deleteExpense, EXPENSE_CATEGORIES, expenseCategoryLabels, getExpensesInRange, updateExpense, type Expense, type ExpenseCategory } from "@/lib/expenses/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { addDays, localDateKey } from "@/lib/reports/summary";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/sales/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";

/** First and last day of a YYYY-MM month, as YYYY-MM-DD. */
function monthRange(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const from = `${month}-01`;
  const to = addDays(localDateKey(new Date(year, monthNumber, 1)), -1);
  return { from, to };
}

const blankForm = () => ({ category: "rent" as ExpenseCategory, description: "", amount: "", spentOn: localDateKey(new Date()), paymentMethod: "cash" as PaymentMethod });

export default function ExpensesPage() {
  const { currency, formatMoney, convertInput, parseInput, formatDate, paymentLabel, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [month, setMonth] = useState(() => localDateKey(new Date()).slice(0, 7));
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [form, setForm] = useState(blankForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading expenses...", "Memuat biaya..."));

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const { from, to } = monthRange(month);
      const [currentRole, rows] = await Promise.all([getCurrentUserRole(), getExpensesInRange(from, to)]);
      setRole(currentRole);
      setExpenses(rows);
      setStatus(message ?? text(`${rows.length} expenses this month`, `${rows.length} biaya bulan ini`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load expenses.", "Gagal memuat biaya."));
    }
  }, [month]);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const totals = useMemo(() => {
    const byCategory = new Map<ExpenseCategory, number>();
    for (const expense of expenses) byCategory.set(expense.category, (byCategory.get(expense.category) ?? 0) + expense.amount);
    const total = Array.from(byCategory.values()).reduce((sum, amount) => sum + amount, 0);
    return { total, rows: Array.from(byCategory, ([category, amount]) => ({ category, amount })).sort((left, right) => right.amount - left.amount) };
  }, [expenses]);

  function startEdit(expense: Expense) {
    setConfirmingDelete(null);
    setEditingId(expense.id);
    setForm({ category: expense.category, description: expense.description, amount: String(Number(convertInput(expense.amount).toFixed(currency === "IDR" ? 0 : 2))), spentOn: expense.spentOn, paymentMethod: expense.paymentMethod ?? "cash" });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(blankForm());
  }

  async function run(working: Text, done: Text, action: () => Promise<void>) {
    setIsSaving(true);
    setStatus(working);
    try {
      await action();
      await load(done);
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Something went wrong.", "Terjadi kesalahan."));
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { category: form.category, description: form.description.trim(), amount: parseInput(form.amount), spentOn: form.spentOn, paymentMethod: form.paymentMethod };
    const saved = editingId
      ? await run(text("Saving changes...", "Menyimpan perubahan..."), text("Expense updated", "Biaya diperbarui"), () => updateExpense(editingId, input))
      : await run(text("Saving expense...", "Menyimpan biaya..."), text("Expense added", "Biaya ditambahkan"), () => createExpense(input));
    if (saved) {
      cancelEdit();
      // Show the month the expense landed in, so it does not seem to disappear.
      if (input.spentOn.slice(0, 7) !== month) setMonth(input.spentOn.slice(0, 7));
    }
  }

  async function handleDelete(expense: Expense) {
    setConfirmingDelete(null);
    if (await run(text("Deleting expense...", "Menghapus biaya..."), text("Expense deleted", "Biaya dihapus"), () => deleteExpense(expense.id)) && editingId === expense.id) cancelEdit();
  }

  if (role !== null && !canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Expenses", "Biaya")} /><div className="mx-auto max-w-2xl p-6 sm:p-10"><p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Expenses are restricted to managers and owners.", "Halaman biaya hanya untuk manajer dan pemilik.")}</p></div></main>;
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Expenses", "Biaya")} subtitle={t("Rent, salaries, ads and other running costs", "Sewa, gaji, iklan, dan biaya operasional lainnya")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Operating expenses", "Biaya operasional")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight text-ink">{formatMoney(totals.total)}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-sm font-semibold text-ink">
                <span className="sr-only">{t("Month", "Bulan")}</span>
                <input className="field px-3 py-2 text-sm outline-none" type="month" value={month} onChange={(event) => event.target.value && setMonth(event.target.value)} />
              </label>
              <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
            </div>
          </div>

          {totals.rows.length > 0 ? (
            <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {totals.rows.map((row) => (
                <div className="inset-panel p-3" key={row.category}>
                  <p className="text-xs font-semibold text-muted">{tx(expenseCategoryLabels[row.category])}</p>
                  <p className="mt-1 font-semibold text-ink">{formatMoney(row.amount)}</p>
                </div>
              ))}
            </div>
          ) : null}

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[540px]">
              <div className="grid grid-cols-[110px_minmax(0,1fr)_120px_140px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.18em] text-muted">
                <span>{t("Date", "Tanggal")}</span>
                <span>{t("Expense", "Biaya")}</span>
                <span className="text-right">{t("Amount", "Jumlah")}</span>
                <span className="text-right">{t("Actions", "Aksi")}</span>
              </div>
              {expenses.length === 0 ? (
                <p className="p-8 text-sm text-muted">{t("No expenses recorded this month.", "Belum ada biaya tercatat bulan ini.")}</p>
              ) : (
                expenses.map((expense) => (
                  <div className={`grid grid-cols-[110px_minmax(0,1fr)_120px_140px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0 ${editingId === expense.id ? "bg-white/70" : ""}`} key={expense.id}>
                    <span className="text-sm text-muted">{formatDate(`${expense.spentOn}T00:00:00`, { dateStyle: "medium" })}</span>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">{tx(expenseCategoryLabels[expense.category])}</p>
                      <p className="mt-1 truncate text-sm text-muted">{[expense.description, paymentLabel(expense.paymentMethod ?? "cash")].filter(Boolean).join(" · ")}</p>
                    </div>
                    <span className="text-right text-sm font-semibold">{formatMoney(expense.amount)}</span>
                    <div className="flex justify-end gap-1">
                      {confirmingDelete === expense.id ? (
                        <>
                          <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(expense)} type="button">{t("Confirm", "Konfirmasi")}</button>
                          <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <>
                          <button className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(expense)} type="button">{t("Edit", "Ubah")}</button>
                          <button className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(expense.id)} type="button">{t("Delete", "Hapus")}</button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit expense", "Ubah biaya") : t("Add expense", "Tambah biaya")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("Running costs only. Oils, bottles and packaging belong in each product's cost (HPP), so they are not counted twice.", "Hanya biaya operasional. Minyak, botol, dan kemasan masuk ke HPP tiap produk, agar tidak terhitung dua kali.")}</p>

          <div className="mt-6 space-y-4">
            <label className="block text-sm font-semibold text-ink">
              {t("Category", "Kategori")}
              <select className="input-field" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value as ExpenseCategory })}>
                {EXPENSE_CATEGORIES.map((category) => <option key={category} value={category}>{tx(expenseCategoryLabels[category])}</option>)}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {t("Amount", "Jumlah")} ({currency})
                <input required className="input-field" min="0" step={currency === "IDR" ? "1" : "0.01"} type="number" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Date", "Tanggal")}
                <input required className="input-field" type="date" value={form.spentOn} onChange={(event) => setForm({ ...form, spentOn: event.target.value })} />
              </label>
            </div>

            <label className="block text-sm font-semibold text-ink">
              {t("Paid with", "Dibayar dengan")}
              <select className="input-field" value={form.paymentMethod} onChange={(event) => setForm({ ...form, paymentMethod: event.target.value as PaymentMethod })}>
                {PAYMENT_METHODS.map((method) => <option key={method} value={method}>{paymentLabel(method)}</option>)}
              </select>
            </label>

            <label className="block text-sm font-semibold text-ink">
              {t("Note", "Catatan")}
              <input className="input-field" placeholder={t("e.g. Instagram ads, November", "mis. Iklan Instagram, November")} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
            </label>
          </div>

          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{isSaving ? t("Saving...", "Menyimpan...") : editingId ? t("Save changes", "Simpan perubahan") : t("Add expense", "Tambah biaya")}</button>
          {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
        </form>
      </div>
    </main>
  );
}
