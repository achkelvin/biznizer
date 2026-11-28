"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { createPayable, deletePayable, getPayables, getReceivables, payPayable, recordSalePayment, type Payable, type Receivable } from "@/lib/debts/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { getDeviceLocationId } from "@/lib/locations/repository";
import { getSuppliers, type Supplier } from "@/lib/materials/repository";
import { localDateKey } from "@/lib/reports/summary";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/sales/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

type Tab = "receivables" | "payables";
const emptyBill = { supplierId: "", description: "", amount: "", dueOn: "" };

export default function DebtsPage() {
  const { currency, formatMoney, formatDate, parseInput, paymentLabel, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>("receivables");
  const [receivables, setReceivables] = useState<Receivable[]>([]);
  const [payables, setPayables] = useState<Payable[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [paying, setPaying] = useState<{ id: string; amount: string; method: PaymentMethod } | null>(null);
  const [bill, setBill] = useState(emptyBill);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [today, setToday] = useState("");
  const [status, setStatus] = useState<Text>(text("Loading...", "Memuat..."));

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, receivableRows, payableRows, supplierRows] = await Promise.all([getCurrentUserRole(), getReceivables(), getPayables(), getSuppliers()]);
      setRole(currentRole);
      setReceivables(receivableRows);
      setPayables(payableRows);
      setSuppliers(supplierRows);
      setToday(localDateKey(new Date()));
      setStatus(message ?? text("Up to date", "Terbaru"));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load debts.", "Gagal memuat utang piutang."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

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

  async function handlePayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!paying) return;
    const amount = parseInput(paying.amount);
    const action = tab === "receivables" ? () => recordSalePayment(paying.id, amount, paying.method, getDeviceLocationId()) : () => payPayable(paying.id, amount, paying.method);
    if (await run(text("Recording payment...", "Mencatat pembayaran..."), text("Payment recorded", "Pembayaran tercatat"), action)) setPaying(null);
  }

  async function handleBill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run(text("Adding bill...", "Menambah tagihan..."), text("Bill added", "Tagihan ditambahkan"), () => createPayable({ supplierId: bill.supplierId || null, description: bill.description, amount: parseInput(bill.amount), dueOn: bill.dueOn || null }))) setBill(emptyBill);
  }

  async function handleDelete(payable: Payable) {
    setConfirmingDelete(null);
    await run(text("Deleting bill...", "Menghapus tagihan..."), text("Bill deleted", "Tagihan dihapus"), () => deletePayable(payable.id));
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Debts", "Utang piutang")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Debts are restricted to managers and owners.", "Utang piutang hanya untuk manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const owedToUs = receivables.reduce((sum, row) => sum + row.total - row.paid, 0);
  const weOwe = payables.reduce((sum, row) => sum + row.amount - row.paid, 0);
  const overdue = (dueOn: string | null) => Boolean(dueOn && today && dueOn < today);

  /** The pay form under a row, shared by both tabs. */
  const payForm = (id: string, owed: number) => paying?.id === id ? (
    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => void handlePayment(event)}>
      <label className="text-xs font-semibold">{t("Amount", "Jumlah")} ({currency})<input autoFocus required className="field mt-1 block w-32 px-2 py-1.5 text-sm outline-none" min="0" step="any" type="number" value={paying.amount} onChange={(event) => setPaying({ ...paying, amount: event.target.value })} /></label>
      <label className="text-xs font-semibold">{t("Method", "Metode")}<select className="field mt-1 block px-2 py-1.5 text-sm outline-none" value={paying.method} onChange={(event) => setPaying({ ...paying, method: event.target.value as PaymentMethod })}>{PAYMENT_METHODS.map((method) => <option key={method} value={method}>{paymentLabel(method)}</option>)}</select></label>
      <button className="primary-btn px-3 py-2 text-xs" disabled={isSaving} type="submit">{t("Save payment", "Simpan pembayaran")}</button>
      <button className="secondary-btn px-3 py-2 text-xs" onClick={() => setPaying(null)} type="button">{t("Cancel", "Batal")}</button>
      <span className="w-full text-xs text-muted">{t(`Still owed ${formatMoney(owed)}`, `Sisa ${formatMoney(owed)}`)}</span>
    </form>
  ) : null;

  const startPaying = (id: string, owed: number, method: PaymentMethod) => setPaying({ id, amount: String(Math.round(owed)), method });

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Debts", "Utang piutang")} subtitle={t("Who owes you, and who you owe", "Siapa berutang ke Anda, dan Anda berutang ke siapa")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 grid grid-cols-2 gap-3">
            <div className="inset-panel p-4"><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{t("Customers owe you", "Piutang pelanggan")}</p><p className="mt-1 text-2xl font-semibold">{formatMoney(owedToUs)}</p><p className="text-xs text-muted">{t(`${receivables.length} sales`, `${receivables.length} penjualan`)}</p></div>
            <div className="inset-panel p-4"><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{t("You owe suppliers", "Utang ke pemasok")}</p><p className="mt-1 text-2xl font-semibold">{formatMoney(weOwe)}</p><p className="text-xs text-muted">{t(`${payables.length} bills`, `${payables.length} tagihan`)}</p></div>
          </div>

          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="segmented flex text-sm" role="group" aria-label={t("Show", "Tampilkan")}>
              <button aria-pressed={tab === "receivables"} className="px-4 py-2" onClick={() => { setTab("receivables"); setPaying(null); }} type="button">{t("Receivables", "Piutang")}</button>
              <button aria-pressed={tab === "payables"} className="px-4 py-2" onClick={() => { setTab("payables"); setPaying(null); }} type="button">{t("Payables", "Utang")}</button>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          {tab === "receivables" ? (
            <div className="space-y-2">
              {receivables.length === 0 ? <p className="inset-panel p-6 text-sm text-muted">{t("Nobody owes you anything. Sales marked \"pay later\" at the POS appear here.", "Tidak ada piutang. Penjualan \"bayar nanti\" di kasir muncul di sini.")}</p> : receivables.map((row) => {
                const owed = row.total - row.paid;
                return (
                  <div className="inset-panel p-4" key={row.saleId}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold">{row.customerName ?? t("Customer", "Pelanggan")}</p>
                        <p className="text-xs text-muted">{formatDate(row.createdAt)} · <Link className="underline-offset-2 hover:underline" href={`/sales/${row.saleId}`}>{t("receipt", "struk")}</Link>{row.dueOn ? <span className={overdue(row.dueOn) ? "font-semibold text-brand-strong" : ""}> · {overdue(row.dueOn) ? t("overdue since", "lewat sejak") : t("due", "jatuh tempo")} {formatDate(`${row.dueOn}T00:00:00`, { dateStyle: "medium" })}</span> : null}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold">{formatMoney(owed)}</p>
                        <p className="text-xs text-muted">{t(`of ${formatMoney(row.total)}`, `dari ${formatMoney(row.total)}`)}</p>
                        {paying?.id !== row.saleId ? <button className="mt-1 text-xs font-semibold text-brand-strong hover:underline" onClick={() => startPaying(row.saleId, owed, "cash")} type="button">{t("Record payment", "Catat pembayaran")}</button> : null}
                      </div>
                    </div>
                    {payForm(row.saleId, owed)}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              {payables.length === 0 ? <p className="inset-panel p-6 text-sm text-muted">{t("No unpaid bills. Add one here, or tick \"not paid yet\" when recording a material purchase.", "Tidak ada tagihan. Tambahkan di sini, atau centang \"belum dibayar\" saat mencatat pembelian bahan.")}</p> : payables.map((row) => {
                const owed = row.amount - row.paid;
                return (
                  <div className="inset-panel p-4" key={row.id}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold">{row.description}</p>
                        <p className="text-xs text-muted">{row.supplierName ?? t("No supplier", "Tanpa pemasok")} · {formatDate(row.createdAt, { dateStyle: "medium" })}{row.dueOn ? <span className={overdue(row.dueOn) ? "font-semibold text-brand-strong" : ""}> · {overdue(row.dueOn) ? t("overdue since", "lewat sejak") : t("due", "jatuh tempo")} {formatDate(`${row.dueOn}T00:00:00`, { dateStyle: "medium" })}</span> : null}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold">{formatMoney(owed)}</p>
                        <p className="text-xs text-muted">{t(`of ${formatMoney(row.amount)}`, `dari ${formatMoney(row.amount)}`)}</p>
                        <div className="mt-1 flex justify-end gap-3 text-xs font-semibold">
                          {paying?.id !== row.id ? <button className="text-brand-strong hover:underline" onClick={() => startPaying(row.id, owed, "transfer")} type="button">{t("Pay", "Bayar")}</button> : null}
                          {confirmingDelete === row.id ? <><button className="text-brand-strong hover:underline" onClick={() => void handleDelete(row)} type="button">{t("Confirm delete", "Yakin hapus")}</button><button className="text-muted hover:underline" onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button></> : <button className="text-muted hover:underline" onClick={() => setConfirmingDelete(row.id)} type="button">{t("Delete", "Hapus")}</button>}
                        </div>
                      </div>
                    </div>
                    {payForm(row.id, owed)}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleBill(event)}>
          <h2 className="text-xl font-semibold">{t("Add a supplier bill", "Tambah tagihan pemasok")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("Something bought now and paid later. Material purchases can also add their bill from the Materials page.", "Barang dibeli sekarang dan dibayar nanti. Pembelian bahan juga bisa menambah tagihan dari halaman Bahan baku.")}</p>
          <div className="mt-5 space-y-4">
            <label className="block text-sm font-semibold">{t("Supplier", "Pemasok")}<select className="input-field" value={bill.supplierId} onChange={(event) => setBill({ ...bill, supplierId: event.target.value })}><option value="">{t("No supplier", "Tanpa pemasok")}</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
            <label className="block text-sm font-semibold">{t("What for", "Untuk apa")}<input required className="input-field" placeholder={t("e.g. 200 bottles, invoice 123", "mis. 200 botol, faktur 123")} value={bill.description} onChange={(event) => setBill({ ...bill, description: event.target.value })} /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold">{t("Amount", "Jumlah")} ({currency})<input required className="input-field" min="0" step="any" type="number" value={bill.amount} onChange={(event) => setBill({ ...bill, amount: event.target.value })} /></label>
              <label className="block text-sm font-semibold">{t("Due on", "Jatuh tempo")}<input className="input-field" type="date" value={bill.dueOn} onChange={(event) => setBill({ ...bill, dueOn: event.target.value })} /></label>
            </div>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{t("Add bill", "Tambah tagihan")}</button>
        </form>
      </div>
    </main>
  );
}
