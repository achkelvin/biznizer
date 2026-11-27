"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { localDateKey } from "@/lib/reports/summary";
import { createVoucher, deleteVoucher, getVouchers, updateVoucher, type Voucher, type VoucherKind } from "@/lib/settings/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
const emptyForm = { code: "", name: "", kind: "percent" as VoucherKind, value: "", minOrder: "", expiresOn: "", active: true };

export default function VouchersPage() {
  const { currency, formatMoney, formatDate, convertInput, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading vouchers...", "Memuat voucher..."));
  const [today, setToday] = useState("");

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows] = await Promise.all([getCurrentUserRole(), getVouchers()]);
      setRole(currentRole);
      setVouchers(rows);
      setToday(localDateKey(new Date()));
      setStatus(message ?? text(`${rows.length} vouchers`, `${rows.length} voucher`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load vouchers.", "Gagal memuat voucher."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const money = (value: number) => String(Number(convertInput(value).toFixed(currency === "IDR" ? 0 : 2)));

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

  function startEdit(voucher: Voucher) {
    setConfirmingDelete(null);
    setEditingId(voucher.id);
    setForm({ code: voucher.code, name: voucher.name, kind: voucher.kind, value: voucher.kind === "percent" ? String(voucher.value) : money(voucher.value), minOrder: voucher.minOrder ? money(voucher.minOrder) : "", expiresOn: voucher.expiresOn ?? "", active: voucher.active });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { code: form.code, name: form.name, kind: form.kind, value: form.kind === "percent" ? Number(form.value) || 0 : parseInput(form.value), minOrder: form.minOrder ? parseInput(form.minOrder) : 0, expiresOn: form.expiresOn || null, active: form.active };
    const code = form.code.trim().toUpperCase();
    const saved = editingId
      ? await run(text("Saving voucher...", "Menyimpan voucher..."), text(`${code} updated`, `${code} diperbarui`), () => updateVoucher(editingId, input))
      : await run(text("Adding voucher...", "Menambah voucher..."), text(`${code} added`, `${code} ditambahkan`), () => createVoucher(input));
    if (saved) cancelEdit();
  }

  async function handleDelete(voucher: Voucher) {
    setConfirmingDelete(null);
    if (await run(text("Deleting voucher...", "Menghapus voucher..."), text(`${voucher.code} deleted`, `${voucher.code} dihapus`), () => deleteVoucher(voucher.id)) && editingId === voucher.id) cancelEdit();
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Vouchers", "Voucher")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Vouchers are set up by managers and owners. Staff can apply them at the POS.", "Voucher diatur oleh manajer dan pemilik. Staf bisa memakainya di kasir.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const stateOf = (voucher: Voucher) => (!voucher.active ? t("Off", "Nonaktif") : voucher.expiresOn && today && voucher.expiresOn < today ? t("Expired", "Kedaluwarsa") : t("Active", "Aktif"));

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Vouchers", "Voucher")} subtitle={t("Discount codes for the POS", "Kode diskon untuk kasir")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Promotions", "Promo")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Vouchers", "Voucher")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[600px]">
              <div className="grid grid-cols-[minmax(140px,1fr)_110px_120px_100px_130px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("Code", "Kode")}</span>
                <span className="text-right">{t("Discount", "Diskon")}</span>
                <span className="text-right">{t("Min. order", "Min. belanja")}</span>
                <span className="text-right">Status</span>
                <span className="text-right">{t("Actions", "Aksi")}</span>
              </div>
              {vouchers.length === 0 ? <p className="p-8 text-sm text-muted">{t("No vouchers yet.", "Belum ada voucher.")}</p> : vouchers.map((voucher) => (
                <div className={`grid grid-cols-[minmax(140px,1fr)_110px_120px_100px_130px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0 ${editingId === voucher.id ? "bg-white/70" : ""}`} key={voucher.id}>
                  <div className="min-w-0">
                    <p className="font-mono font-semibold text-ink">{voucher.code}</p>
                    <p className="mt-1 truncate text-xs text-muted">{voucher.name || "—"}{voucher.expiresOn ? ` · ${t("until", "s.d.")} ${formatDate(`${voucher.expiresOn}T00:00:00`, { dateStyle: "medium" })}` : ""}</p>
                  </div>
                  <span className="text-right text-sm font-semibold">{voucher.kind === "percent" ? `${voucher.value}%` : formatMoney(voucher.value)}</span>
                  <span className="text-right text-sm text-muted">{voucher.minOrder ? formatMoney(voucher.minOrder) : "—"}</span>
                  <span className={`text-right text-xs font-semibold ${stateOf(voucher) === t("Active", "Aktif") ? "text-success" : "text-brand-strong"}`}>{stateOf(voucher)}</span>
                  <div className="flex justify-end gap-1">
                    {confirmingDelete === voucher.id ? (
                      <>
                        <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(voucher)} type="button">{t("Confirm", "Konfirmasi")}</button>
                        <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                      </>
                    ) : (
                      <>
                        <button aria-label={t(`Edit ${voucher.code}`, `Ubah ${voucher.code}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(voucher)} type="button">{t("Edit", "Ubah")}</button>
                        <button aria-label={t(`Delete ${voucher.code}`, `Hapus ${voucher.code}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(voucher.id)} type="button">{t("Delete", "Hapus")}</button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit voucher", "Ubah voucher") : t("New voucher", "Voucher baru")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("The cashier types the code at the POS. It comes off after the member discount.", "Kasir mengetik kode di kasir. Diskon dihitung setelah diskon member.")}</p>
          <div className="mt-6 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {t("Code", "Kode")}
                <input required className="input-field font-mono uppercase" placeholder="PAYDAY" value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Name", "Nama")}
                <input className="input-field" placeholder={t("e.g. Payday sale", "mis. Promo gajian")} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
              </label>
            </div>
            <div className="segmented flex text-sm" role="group" aria-label={t("Discount type", "Jenis diskon")}>
              <button aria-pressed={form.kind === "percent"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, kind: "percent" })} type="button">{t("Percentage", "Persentase")}</button>
              <button aria-pressed={form.kind === "fixed"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, kind: "fixed" })} type="button">{t("Fixed amount", "Nominal")}</button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {form.kind === "percent" ? `${t("Discount", "Diskon")} (%)` : `${t("Discount", "Diskon")} (${currency})`}
                <input required className="input-field" max={form.kind === "percent" ? "100" : undefined} min="0" step="any" type="number" value={form.value} onChange={(event) => setForm({ ...form, value: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Min. order", "Min. belanja")} ({currency})
                <input className="input-field" min="0" placeholder="0" step="any" type="number" value={form.minOrder} onChange={(event) => setForm({ ...form, minOrder: event.target.value })} />
              </label>
            </div>
            <label className="block text-sm font-semibold text-ink">
              {t("Last day (optional)", "Berlaku sampai (opsional)")}
              <input className="input-field" type="date" value={form.expiresOn} onChange={(event) => setForm({ ...form, expiresOn: event.target.value })} />
            </label>
            <label className="flex items-center gap-3 text-sm font-semibold text-ink">
              <input checked={form.active} type="checkbox" onChange={(event) => setForm({ ...form, active: event.target.checked })} />
              {t("Can be used now", "Bisa dipakai sekarang")}
            </label>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add voucher", "Tambah voucher")}</button>
          {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
        </form>
      </div>
    </main>
  );
}
