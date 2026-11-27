"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { accountByKey, ACCOUNTS, type AccountKey, type AccountType } from "@/lib/accounting/accounts";
import type { ManualEntry, ManualEntryKind } from "@/lib/accounting/journal";
import { deleteJournalEntry, getJournalEntries, saveJournalEntry } from "@/lib/accounting/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { localDateKey } from "@/lib/reports/summary";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

type LineForm = { key: string; account: AccountKey; debit: string; credit: string; note: string };
type Form = { date: string; description: string; kind: ManualEntryKind; lines: LineForm[] };

const line = (account: AccountKey): LineForm => ({ key: crypto.randomUUID(), account, debit: "", credit: "", note: "" });

/** Common entries, with the accounts filled in. The label becomes the description, in the language in use. */
const templates: Array<{ key: string; label: Text; kind: ManualEntryKind; accounts: AccountKey[] }> = [
  { key: "opening", label: text("Opening balances", "Saldo awal"), kind: "opening", accounts: ["cash", "bank", "equipment", "payables", "loans", "opening_balances"] },
  { key: "cash_to_bank", label: text("Cash put in the bank", "Setor kas ke bank"), kind: "manual", accounts: ["bank", "cash"] },
  { key: "equipment", label: text("Equipment bought", "Beli peralatan"), kind: "manual", accounts: ["equipment", "cash"] },
  { key: "bank_fee", label: text("Bank fee", "Biaya bank"), kind: "manual", accounts: ["bank_fees", "bank"] },
  { key: "ppn", label: text("PPN paid to the tax office", "Setor PPN"), kind: "manual", accounts: ["tax_payable", "bank"] },
  { key: "pph", label: text("PPh final paid", "Setor PPh final"), kind: "manual", accounts: ["tax_expense", "bank"] },
  { key: "loan", label: text("Loan received", "Terima pinjaman"), kind: "manual", accounts: ["bank", "loans"] },
];

const typeLabels: Record<AccountType, Text> = {
  asset: text("Assets", "Aset"),
  liability: text("Liabilities", "Kewajiban"),
  equity: text("Equity", "Ekuitas"),
  revenue: text("Revenue", "Pendapatan"),
  expense: text("Expenses", "Biaya"),
};

const kindLabels: Record<ManualEntryKind, Text> = {
  manual: text("Manual", "Manual"),
  opening: text("Opening balances", "Saldo awal"),
  correction: text("Stock correction", "Koreksi stok"),
};

export default function JournalEntriesPage() {
  const { currency, formatMoney, formatDate, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [entries, setEntries] = useState<ManualEntry[]>([]);
  const [form, setForm] = useState<Form>({ date: "", description: "", kind: "manual", lines: [line("cash"), line("bank")] });
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading entries...", "Memuat entri..."));

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows] = await Promise.all([getCurrentUserRole(), getJournalEntries()]);
      setRole(currentRole);
      setEntries(rows);
      setForm((current) => (current.date ? current : { ...current, date: localDateKey(new Date()) }));
      setStatus(message ?? text(`${rows.length} manual ${rows.length === 1 ? "entry" : "entries"}`, `${rows.length} entri manual`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load entries.", "Gagal memuat entri."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  if (role !== "owner") {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Journal entries", "Entri jurnal")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("The books are for the owner only.", "Pembukuan hanya untuk pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const amount = (value: string) => (value.trim() === "" ? 0 : Math.round(parseInput(value) * 100) / 100);
  const totalDebit = form.lines.reduce((sum, row) => sum + amount(row.debit), 0);
  const totalCredit = form.lines.reduce((sum, row) => sum + amount(row.credit), 0);
  const difference = Math.round((totalDebit - totalCredit) * 100) / 100;

  const updateLine = (key: string, changes: Partial<LineForm>) => setForm({ ...form, lines: form.lines.map((row) => (row.key === key ? { ...row, ...changes } : row)) });

  function applyTemplate(key: string) {
    const template = templates.find((row) => row.key === key);
    if (template) setForm({ ...form, description: tx(template.label), kind: template.kind, lines: template.accounts.map(line) });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    setStatus(text("Saving entry...", "Menyimpan entri..."));
    try {
      await saveJournalEntry({ date: form.date, description: form.description, kind: form.kind, lines: form.lines.map((row) => ({ account: row.account, debit: amount(row.debit), credit: amount(row.credit), note: row.note })) });
      setForm({ date: form.date, description: "", kind: "manual", lines: [line("cash"), line("bank")] });
      await load(text("Entry saved. It is in every report now.", "Entri tersimpan. Sudah masuk semua laporan."));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not save the entry.", "Gagal menyimpan entri."));
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDelete(entry: ManualEntry) {
    setConfirmingDelete(null);
    setIsSaving(true);
    try {
      await deleteJournalEntry(entry.id);
      await load(text(`Deleted: ${entry.description}`, `Dihapus: ${entry.description}`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not delete.", "Gagal menghapus."));
    } finally {
      setIsSaving(false);
    }
  }

  const accountLabel = (key: AccountKey) => `${accountByKey.get(key)?.code ?? ""} ${tx(accountByKey.get(key)?.name ?? text(key))}`;

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav right={<Link className="nav-link" href="/accounting">← {t("Accounting", "Akuntansi")}</Link>} subtitle={t("Opening balances and anything the app does not record by itself", "Saldo awal dan transaksi yang tidak tercatat otomatis")} title={t("Journal entries", "Entri jurnal")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_460px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Typed in by hand", "Diisi manual")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Manual entries", "Entri manual")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>
          <p className="mb-4 text-sm leading-6 text-muted">{t("Sales, payments, expenses, purchases, bills, capital, production and stock changes go into the books by themselves. Use an entry here only for what the app does not know: money you started with, equipment, loans, bank fees, tax paid, or moving cash to the bank.", "Penjualan, pembayaran, biaya, pembelian, tagihan, modal, produksi, dan perubahan stok masuk pembukuan otomatis. Pakai entri di sini hanya untuk yang tidak diketahui aplikasi: uang awal, peralatan, pinjaman, biaya bank, pajak yang disetor, atau setor kas ke bank.")}</p>

          <div className="space-y-3">
            {entries.length === 0 ? <p className="inset-panel p-6 text-sm text-muted">{t("No manual entries yet. If you started with money in the bank or equipment, record your opening balances first.", "Belum ada entri manual. Jika Anda memulai dengan uang di bank atau peralatan, catat saldo awal dulu.")}</p> : entries.map((entry) => (
              <div className="inset-panel p-4" key={entry.id}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold">{entry.description} <span className="ml-1 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand-strong">{tx(kindLabels[entry.kind])}</span></p>
                    <p className="text-xs text-muted">{formatDate(`${entry.date}T00:00:00`, { dateStyle: "medium" })}</p>
                  </div>
                  {confirmingDelete === entry.id ? (
                    <div className="flex gap-1">
                      <button className="rounded-lg bg-brand-strong px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-ink" disabled={isSaving} onClick={() => void handleDelete(entry)} type="button">{t("Confirm", "Konfirmasi")}</button>
                      <button className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-muted hover:bg-white/70" onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                    </div>
                  ) : <button aria-label={t(`Delete ${entry.description}`, `Hapus ${entry.description}`)} className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-brand-strong hover:bg-danger-soft" onClick={() => setConfirmingDelete(entry.id)} type="button">{t("Delete", "Hapus")}</button>}
                </div>
                <table className="mt-2 w-full text-xs">
                  <tbody>
                    {entry.lines.map((row, index) => <tr className="border-t border-ink/5" key={index}><td className={`py-1 pr-2 ${row.credit ? "pl-6" : ""}`}>{accountLabel(row.account)}{row.note ? <span className="text-muted"> · {row.note}</span> : null}</td><td className="w-28 py-1 pr-2 text-right">{row.debit ? formatMoney(row.debit) : ""}</td><td className="w-28 py-1 text-right">{row.credit ? formatMoney(row.credit) : ""}</td></tr>)}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{t("New entry", "Entri baru")}</h2>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {templates.map((template) => <button className="rounded-full border border-ink/10 bg-white/60 px-2.5 py-1 text-xs font-semibold text-ink transition hover:bg-white" key={template.key} onClick={() => applyTemplate(template.key)} type="button">{tx(template.label)}</button>)}
          </div>
          <div className="mt-4 grid grid-cols-[140px_minmax(0,1fr)] gap-3">
            <label className="block text-sm font-semibold text-ink">{t("Date", "Tanggal")}<input className="input-field" required type="date" value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} /></label>
            <label className="block text-sm font-semibold text-ink">{t("Description", "Keterangan")}<input className="input-field" placeholder={t("e.g. Bought a label printer", "mis. Beli printer label")} required value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
          </div>

          <div className="mt-4 grid grid-cols-[minmax(0,1fr)_96px_96px_28px] gap-1.5 px-0.5 text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">
            <span>{t("Account", "Akun")}</span><span className="text-right">Debit</span><span className="text-right">{t("Credit", "Kredit")}</span><span />
          </div>
          <div className="mt-1 space-y-1.5">
            {form.lines.map((row, index) => (
              <div className="grid grid-cols-[minmax(0,1fr)_96px_96px_28px] items-center gap-1.5" key={row.key}>
                <label><span className="sr-only">{t(`Account, line ${index + 1}`, `Akun, baris ${index + 1}`)}</span>
                  <select className="field w-full px-2 py-1.5 text-xs outline-none" value={row.account} onChange={(event) => updateLine(row.key, { account: event.target.value as AccountKey })}>
                    {(Object.keys(typeLabels) as AccountType[]).map((type) => <optgroup key={type} label={tx(typeLabels[type])}>{ACCOUNTS.filter((account) => account.type === type).map((account) => <option key={account.key} value={account.key}>{account.code} {tx(account.name)}</option>)}</optgroup>)}
                  </select>
                </label>
                <label><span className="sr-only">{t(`Debit, line ${index + 1}`, `Debit, baris ${index + 1}`)} ({currency})</span><input className="field w-full px-2 py-1.5 text-right text-xs outline-none" min="0" step="any" type="number" value={row.debit} onChange={(event) => updateLine(row.key, { debit: event.target.value, credit: event.target.value ? "" : row.credit })} /></label>
                <label><span className="sr-only">{t(`Credit, line ${index + 1}`, `Kredit, baris ${index + 1}`)} ({currency})</span><input className="field w-full px-2 py-1.5 text-right text-xs outline-none" min="0" step="any" type="number" value={row.credit} onChange={(event) => updateLine(row.key, { credit: event.target.value, debit: event.target.value ? "" : row.debit })} /></label>
                <button aria-label={t(`Remove line ${index + 1}`, `Hapus baris ${index + 1}`)} className="rounded-lg p-1 text-muted transition hover:bg-danger-soft hover:text-brand-strong disabled:opacity-40" disabled={form.lines.length <= 2} onClick={() => setForm({ ...form, lines: form.lines.filter((other) => other.key !== row.key) })} type="button">
                  <svg aria-hidden="true" className="mx-auto h-3.5 w-3.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" /></svg>
                </button>
              </div>
            ))}
          </div>
          <button className="secondary-btn mt-2 px-3 py-1.5 text-xs" onClick={() => setForm({ ...form, lines: [...form.lines, line("expense_other")] })} type="button">+ {t("Add line", "Tambah baris")}</button>

          <div className="mt-4 grid grid-cols-[minmax(0,1fr)_96px_96px_28px] gap-1.5 border-t border-ink/10 pt-2 text-xs font-semibold">
            <span>Total ({currency})</span><span className="text-right">{formatMoney(totalDebit)}</span><span className="text-right">{formatMoney(totalCredit)}</span><span />
          </div>
          <p className={`mt-2 text-xs font-semibold ${difference === 0 && totalDebit > 0 ? "text-success" : "text-brand-strong"}`}>{totalDebit === 0 ? t("Type the amounts. Debits must equal credits.", "Isi jumlahnya. Debit harus sama dengan kredit.") : difference === 0 ? t("Balanced.", "Seimbang.") : t(`Not balanced: ${formatMoney(Math.abs(difference))} more on the ${difference > 0 ? "debit" : "credit"} side.`, `Belum seimbang: ${formatMoney(Math.abs(difference))} lebih di sisi ${difference > 0 ? "debit" : "kredit"}.`)}</p>

          <button className="primary-btn mt-5 w-full py-3.5" disabled={isSaving || difference !== 0 || totalDebit === 0} type="submit">{t("Save entry", "Simpan entri")}</button>
          <p className="mt-3 text-xs leading-5 text-muted">{t("Debit: money or things coming in, and costs. Credit: where it came from, like capital, a loan, or cash going out. For opening balances, put what the business owned on the debit side, what it owed on the credit side, and the difference on Opening balances.", "Debit: uang atau barang masuk, dan biaya. Kredit: sumbernya, seperti modal, pinjaman, atau kas keluar. Untuk saldo awal, isi milik usaha di debit, utangnya di kredit, dan selisihnya di Saldo awal.")}</p>
        </form>
      </div>
    </main>
  );
}
