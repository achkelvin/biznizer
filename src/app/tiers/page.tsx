"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { getCustomers, type Customer } from "@/lib/customers/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { getPriceLevels, type PriceLevel } from "@/lib/price-lists/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";
import { createTier, deleteTier, getTiers, updateTier, type CustomerTier } from "@/lib/tiers/repository";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
const emptyForm = { name: "", discountPct: "", priceLevelId: "", minSpend: "", active: true };

export default function TiersPage() {
  const { currency, formatMoney, convertInput, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [tiers, setTiers] = useState<CustomerTier[]>([]);
  const [levels, setLevels] = useState<PriceLevel[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading tiers...", "Memuat tier..."));

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows, levelRows, customerRows] = await Promise.all([getCurrentUserRole(), getTiers(), getPriceLevels(), getCustomers()]);
      setRole(currentRole);
      setTiers(rows);
      setLevels(levelRows);
      setCustomers(customerRows);
      setStatus(message ?? text(`${rows.length} ${rows.length === 1 ? "tier" : "tiers"}`, `${rows.length} tier`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load tiers.", "Gagal memuat tier."));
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

  function startEdit(tier: CustomerTier) {
    setConfirmingDelete(null);
    setEditingId(tier.id);
    setForm({ name: tier.name, discountPct: tier.discountPct ? String(tier.discountPct) : "", priceLevelId: tier.priceLevelId ?? "", minSpend: tier.minSpend ? money(tier.minSpend) : "", active: tier.active });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { name: form.name, discountPct: Number(form.discountPct) || 0, priceLevelId: form.priceLevelId || null, minSpend: form.minSpend ? Math.round(parseInput(form.minSpend)) : 0, active: form.active };
    const name = form.name.trim();
    const saved = editingId
      ? await run(text("Saving tier...", "Menyimpan tier..."), text(`${name} updated`, `${name} diperbarui`), () => updateTier(editingId, input))
      : await run(text("Adding tier...", "Menambah tier..."), text(`${name} added`, `${name} ditambahkan`), () => createTier(input));
    if (saved) cancelEdit();
  }

  async function handleDelete(tier: CustomerTier) {
    setConfirmingDelete(null);
    if (await run(text("Deleting tier...", "Menghapus tier..."), text(`${tier.name} deleted`, `${tier.name} dihapus`), () => deleteTier(tier.id)) && editingId === tier.id) cancelEdit();
  }

  const canEdit = role === "owner" || role === "manager";
  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Customer tiers", "Tier pelanggan")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Tiers are set up by managers and owners. The POS applies them for everyone.", "Tier diatur oleh manajer dan pemilik. Kasir menerapkannya untuk semua.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const levelName = (levelId: string | null) => (levelId ? levels.find((level) => level.id === levelId)?.name ?? "—" : t("Normal", "Normal"));
  const membersOf = (tierId: string) => customers.filter((customer) => customer.tierId === tierId).length;

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Customer tiers", "Tier pelanggan")} subtitle={t("Member levels with their own discount and prices", "Level member dengan diskon dan harga sendiri")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Customers", "Pelanggan")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Tiers", "Tier")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[640px]">
              <div className="grid grid-cols-[minmax(150px,1fr)_90px_120px_90px_80px_130px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("Tier", "Tier")}</span>
                <span className="text-right">{t("Discount", "Diskon")}</span>
                <span>{t("Prices", "Harga")}</span>
                <span className="text-right">{t("Customers", "Pelanggan")}</span>
                <span className="text-right">Status</span>
                <span className="text-right">{t("Actions", "Aksi")}</span>
              </div>
              {tiers.length === 0 ? <p className="p-8 text-sm text-muted">{t("No tiers yet. Add one, for example Silver at 5% and Gold at 10%, or Reseller with reseller prices.", "Belum ada tier. Tambahkan, misalnya Silver 5% dan Gold 10%, atau Reseller dengan harga reseller.")}</p> : tiers.map((tier) => (
                <div className={`grid grid-cols-[minmax(150px,1fr)_90px_120px_90px_80px_130px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0 ${editingId === tier.id ? "bg-white/70" : ""}`} key={tier.id}>
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">{tier.name}</p>
                    <p className="mt-1 truncate text-xs text-muted">{tier.minSpend > 0 ? t(`Reached after spending ${formatMoney(tier.minSpend)}`, `Tercapai setelah belanja ${formatMoney(tier.minSpend)}`) : t("Given by hand", "Diberikan manual")}</p>
                  </div>
                  <span className="text-right text-sm font-semibold">{tier.discountPct > 0 ? `${tier.discountPct}%` : "—"}</span>
                  <span className="truncate text-sm text-muted">{levelName(tier.priceLevelId)}</span>
                  <span className="text-right text-sm">{membersOf(tier.id)}</span>
                  <span className={`text-right text-xs font-semibold ${tier.active ? "text-success" : "text-brand-strong"}`}>{tier.active ? t("Active", "Aktif") : t("Off", "Nonaktif")}</span>
                  <div className="flex justify-end gap-1">
                    {confirmingDelete === tier.id ? (
                      <>
                        <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(tier)} type="button">{t("Confirm", "Konfirmasi")}</button>
                        <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                      </>
                    ) : (
                      <>
                        <button aria-label={t(`Edit ${tier.name}`, `Ubah ${tier.name}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(tier)} type="button">{t("Edit", "Ubah")}</button>
                        <button aria-label={t(`Delete ${tier.name}`, `Hapus ${tier.name}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(tier.id)} type="button">{t("Delete", "Hapus")}</button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <p className="mt-4 text-xs leading-5 text-muted">{t("Put customers in a tier on the Customers page. Customers who have spent enough for a higher tier are pointed out there, with a button to move them up.", "Masukkan pelanggan ke tier di halaman Pelanggan. Pelanggan yang belanjanya sudah cukup untuk tier lebih tinggi ditandai di sana, dengan tombol untuk menaikkannya.")}</p>
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit tier", "Ubah tier") : t("New tier", "Tier baru")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("Choosing a customer at the POS or on an invoice applies their tier's discount and prices.", "Memilih pelanggan di kasir atau di invoice langsung menerapkan diskon dan harga tiernya.")}</p>
          <div className="mt-6 space-y-4">
            <label className="block text-sm font-semibold text-ink">
              {t("Name", "Nama")}
              <input required className="input-field" placeholder={t("e.g. Gold", "mis. Gold")} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {t("Discount", "Diskon")} (%)
                <input className="input-field" max="100" min="0" placeholder="0" step="0.5" type="number" value={form.discountPct} onChange={(event) => setForm({ ...form, discountPct: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Spend to reach", "Belanja minimal")} ({currency})
                <input className="input-field" min="0" placeholder="0" step="any" type="number" value={form.minSpend} onChange={(event) => setForm({ ...form, minSpend: event.target.value })} />
              </label>
            </div>
            <label className="block text-sm font-semibold text-ink">
              {t("Prices", "Harga")}
              <select className="input-field" value={form.priceLevelId} onChange={(event) => setForm({ ...form, priceLevelId: event.target.value })}>
                <option value="">{t("Normal prices", "Harga normal")}</option>
                {levels.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}
              </select>
              <span className="mt-1 block text-xs font-normal leading-5 text-muted">{levels.length === 0 ? <>{t("No price lists yet.", "Belum ada daftar harga.")} <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href="/price-lists">{t("Make one", "Buat satu")}</Link></> : t("Customers in this tier pay these prices. Products not on the list keep their normal price.", "Pelanggan tier ini membayar harga ini. Produk yang tidak ada di daftar tetap harga normal.")}</span>
            </label>
            <label className="flex items-center gap-3 text-sm font-semibold text-ink">
              <input checked={form.active} className="h-4 w-4 accent-[var(--brand)]" type="checkbox" onChange={(event) => setForm({ ...form, active: event.target.checked })} />
              {t("Active", "Aktif")}
            </label>
            <p className="text-xs leading-5 text-muted">{t("Spend to reach is a suggestion only: nobody is moved up without a click. Leave it at 0 for a tier you give by hand, like Reseller.", "Belanja minimal hanya saran: tidak ada yang dinaikkan tanpa diklik. Biarkan 0 untuk tier yang diberikan manual, seperti Reseller.")}</p>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add tier", "Tambah tier")}</button>
          {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
        </form>
      </div>
    </main>
  );
}
