"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { createCustomer, DEFAULT_LOYALTY, deleteCustomer, getCustomers, getCustomerStats, getLoyaltySettings, saveLoyaltySettings, updateCustomer, type Customer, type CustomerStats, type LoyaltySettings } from "@/lib/customers/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { getTiers, memberDiscountPct, tierOf, tierToReach, type CustomerTier } from "@/lib/tiers/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
const emptyForm = { name: "", phone: "", notes: "", discountPct: "", tierId: "" };

export default function CustomersPage() {
  const { currency, formatMoney, formatDate, convertInput, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [tiers, setTiers] = useState<CustomerTier[]>([]);
  const [stats, setStats] = useState<Map<string, CustomerStats>>(new Map());
  const [search, setSearch] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading customers...", "Memuat pelanggan..."));
  const [loyalty, setLoyalty] = useState<LoyaltySettings>(DEFAULT_LOYALTY);
  // Only the fields being edited. Untouched fields show the saved value in the current currency.
  const [loyaltyDraft, setLoyaltyDraft] = useState<{ enabled?: boolean; spend?: string; value?: string } | null>(null);

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows, statRows, loyaltyRow, tierRows] = await Promise.all([getCurrentUserRole(), getCustomers(), getCustomerStats(), getLoyaltySettings(), getTiers()]);
      setRole(currentRole);
      setCustomers(rows);
      setTiers(tierRows);
      setStats(statRows);
      setLoyalty(loyaltyRow);
      setStatus(message ?? text(`${rows.length} customers`, `${rows.length} pelanggan`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load customers.", "Gagal memuat pelanggan."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    const rows = query ? customers.filter((customer) => `${customer.name} ${customer.phone}`.toLowerCase().includes(query)) : customers;
    // Best customers first: most spent, then name.
    return [...rows].sort((left, right) => (stats.get(right.id)?.spent ?? 0) - (stats.get(left.id)?.spent ?? 0) || left.name.localeCompare(right.name));
  }, [customers, search, stats]);

  const members = customers.filter((customer) => memberDiscountPct(customer, tiers) > 0 || tierOf(customer, tiers)).length;

  const shownMoney = (idrValue: number, digits: number) => String(Number(convertInput(idrValue).toFixed(currency === "IDR" ? 0 : digits)));
  const loyaltyForm = {
    enabled: loyaltyDraft?.enabled ?? loyalty.enabled,
    spend: loyaltyDraft?.spend ?? shownMoney(loyalty.spendPerPoint, 2),
    value: loyaltyDraft?.value ?? shownMoney(loyalty.pointValue, 4),
  };
  const draftSpend = loyaltyDraft?.spend !== undefined ? parseInput(loyaltyDraft.spend) : loyalty.spendPerPoint;
  const draftValue = loyaltyDraft?.value !== undefined ? parseInput(loyaltyDraft.value) : loyalty.pointValue;
  const backPct = draftSpend > 0 ? Math.round((draftValue / draftSpend) * 10000) / 100 : null;

  async function handleLoyalty(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const settings = { enabled: loyaltyForm.enabled, spendPerPoint: draftSpend, pointValue: draftValue };
    if (await run(text("Saving points settings...", "Menyimpan pengaturan poin..."), text("Points settings saved", "Pengaturan poin tersimpan"), () => saveLoyaltySettings(settings))) setLoyaltyDraft(null);
  }

  async function run(working: Text, done: Text, action: () => Promise<unknown>) {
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

  function startEdit(customer: Customer) {
    setConfirmingDelete(null);
    setEditingId(customer.id);
    setForm({ name: customer.name, phone: customer.phone, notes: customer.notes, discountPct: customer.discountPct ? String(customer.discountPct) : "", tierId: customer.tierId ?? "" });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { name: form.name, phone: form.phone, notes: form.notes, discountPct: Number(form.discountPct) || 0, tierId: form.tierId || null };
    const name = input.name.trim();
    const saved = editingId
      ? await run(text("Saving customer...", "Menyimpan pelanggan..."), text(`${name} updated`, `${name} diperbarui`), () => updateCustomer(editingId, input))
      : await run(text("Adding customer...", "Menambah pelanggan..."), text(`${name} added`, `${name} ditambahkan`), () => createCustomer(input));
    if (saved) cancelEdit();
  }

  /** Puts a customer in the tier their spending has reached. */
  async function moveUp(customer: Customer, tier: CustomerTier) {
    await run(text(`Moving ${customer.name} up...`, `Menaikkan ${customer.name}...`), text(`${customer.name} is now ${tier.name}`, `${customer.name} sekarang ${tier.name}`), () => updateCustomer(customer.id, { name: customer.name, phone: customer.phone, notes: customer.notes, discountPct: customer.discountPct, tierId: tier.id }));
  }

  async function handleDelete(customer: Customer) {
    setConfirmingDelete(null);
    if (await run(text("Deleting customer...", "Menghapus pelanggan..."), text(`${customer.name} deleted`, `${customer.name} dihapus`), () => deleteCustomer(customer.id)) && editingId === customer.id) cancelEdit();
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Customers", "Pelanggan")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("The customer list is restricted to managers and owners. Staff can still add a customer from the POS.", "Daftar pelanggan hanya untuk manajer dan pemilik. Staf tetap bisa menambah pelanggan dari kasir.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Customers", "Pelanggan")} subtitle={t("Regulars, members and what they buy", "Pelanggan tetap, member, dan belanja mereka")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t(`${members} members with a discount`, `${members} member dengan diskon`)}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight text-ink">{t("Customers", "Pelanggan")}</h2>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <input aria-label={t("Search customers", "Cari pelanggan")} className="field px-3 py-2 text-sm outline-none" placeholder={t("Search name or phone", "Cari nama atau telepon")} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
              <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
            </div>
          </div>

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[700px]">
              <div className="grid grid-cols-[minmax(150px,1fr)_70px_70px_110px_110px_130px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("Customer", "Pelanggan")}</span>
                <span className="text-right">{t("Points", "Poin")}</span>
                <span className="text-right">{t("Visits", "Kunjungan")}</span>
                <span className="text-right">{t("Spent", "Belanja")}</span>
                <span className="text-right">{t("Last visit", "Terakhir datang")}</span>
                <span className="text-right">{t("Actions", "Aksi")}</span>
              </div>
              {shown.length === 0 ? <p className="p-8 text-sm text-muted">{search ? t("No customer matches that search.", "Tidak ada pelanggan yang cocok.") : t("No customers yet. Add one here or from the POS.", "Belum ada pelanggan. Tambahkan di sini atau dari kasir.")}</p> : shown.map((customer) => {
                const row = stats.get(customer.id);
                const tier = tierOf(customer, tiers);
                const pct = memberDiscountPct(customer, tiers);
                const reach = tierToReach(customer, row?.spent ?? 0, tiers);
                return (
                  <div className={`grid grid-cols-[minmax(150px,1fr)_70px_70px_110px_110px_130px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0 ${editingId === customer.id ? "bg-white/70" : ""}`} key={customer.id}>
                    <div className="min-w-0">
                      <p className="font-semibold leading-snug text-ink">{customer.name}{tier || pct > 0 ? <span className="ml-2 rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-semibold text-success">{tier ? tier.name : "Member"}{pct > 0 ? ` ${pct}%` : ""}</span> : null}</p>
                      <p className="mt-1 truncate text-xs text-muted">{[customer.phone, customer.notes].filter(Boolean).join(" · ") || "—"}</p>
                      {reach ? <p className="mt-1 text-xs font-semibold text-gold">{t(`Spent enough for ${reach.name}.`, `Belanja sudah cukup untuk ${reach.name}.`)} <button className="rounded-md px-1 underline underline-offset-2 hover:bg-white/70 disabled:opacity-50" disabled={isSaving} onClick={() => void moveUp(customer, reach)} type="button">{t("Move up", "Naikkan")}</button></p> : null}
                    </div>
                    <span className="text-right text-sm font-semibold">{customer.points}{customer.stamps > 0 ? <span className="block text-[11px] font-normal text-muted">{t(`${customer.stamps} ${customer.stamps === 1 ? "stamp" : "stamps"}`, `${customer.stamps} stempel`)}</span> : null}</span>
                    <span className="text-right text-sm">{row?.visits ?? 0}</span>
                    <span className="text-right text-sm font-semibold">{formatMoney(row?.spent ?? 0)}</span>
                    <span className="text-right text-xs text-muted">{row?.lastVisit ? formatDate(row.lastVisit, { dateStyle: "medium" }) : "—"}</span>
                    <div className="flex justify-end gap-1">
                      {confirmingDelete === customer.id ? (
                        <>
                          <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(customer)} type="button">{t("Confirm", "Konfirmasi")}</button>
                          <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <>
                          <button aria-label={t(`Edit ${customer.name}`, `Ubah ${customer.name}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(customer)} type="button">{t("Edit", "Ubah")}</button>
                          <button aria-label={t(`Delete ${customer.name}`, `Hapus ${customer.name}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(customer.id)} type="button">{t("Delete", "Hapus")}</button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <div className="space-y-6 xl:sticky xl:top-24 xl:h-fit">
        <form className="surface p-5 sm:p-6" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit customer", "Ubah pelanggan") : t("Add customer", "Tambah pelanggan")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("Put a customer in a tier, or give them their own discount, to take a percentage off every sale they make.", "Masukkan pelanggan ke tier, atau beri diskon sendiri, untuk memotong persentase dari setiap belanjanya.")}</p>
          <div className="mt-6 space-y-4">
            <label className="block text-sm font-semibold text-ink">
              {t("Name", "Nama")}
              <input required className="input-field" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {t("Phone / WhatsApp", "Telepon / WhatsApp")}
                <input className="input-field" inputMode="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Own discount", "Diskon sendiri")} (%)
                <input className="input-field" max="100" min="0" placeholder="0" step="0.5" type="number" value={form.discountPct} onChange={(event) => setForm({ ...form, discountPct: event.target.value })} />
              </label>
            </div>
            <label className="block text-sm font-semibold text-ink">
              {t("Tier", "Tier")}
              <select className="input-field" value={form.tierId} onChange={(event) => setForm({ ...form, tierId: event.target.value })}>
                <option value="">{t("No tier", "Tanpa tier")}</option>
                {tiers.map((row) => <option key={row.id} value={row.id}>{row.name}{row.discountPct > 0 ? ` · ${row.discountPct}%` : ""}{row.active ? "" : ` (${t("switched off", "nonaktif")})`}</option>)}
              </select>
              <span className="mt-1 block text-xs font-normal leading-5 text-muted">{tiers.length === 0 ? t("No tiers yet. Set them up on the Customer tiers page.", "Belum ada tier. Atur di halaman Tier pelanggan.") : t("The bigger of the tier's discount and the customer's own discount is used. A tier can also give a price list.", "Dipakai diskon yang lebih besar antara diskon tier dan diskon sendiri. Tier juga bisa memberi daftar harga.")}</span>
            </label>
            <label className="block text-sm font-semibold text-ink">
              {t("Notes", "Catatan")}
              <textarea className="input-field min-h-24 resize-none" placeholder={t("e.g. favourite scents, birthday", "mis. aroma favorit, ulang tahun")} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} />
            </label>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add customer", "Tambah pelanggan")}</button>
          {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
        </form>

        <form className="surface p-5 sm:p-6" onSubmit={(event) => void handleLoyalty(event)}>
          <h2 className="text-xl font-semibold text-ink">{t("Loyalty points", "Poin loyalitas")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("Customers earn points on every sale and can spend them as a discount at the POS.", "Pelanggan mendapat poin di setiap belanja dan bisa memakainya sebagai diskon di kasir.")}</p>
          <label className="mt-5 flex items-center gap-3 text-sm font-semibold text-ink">
            <input checked={loyaltyForm.enabled} type="checkbox" onChange={(event) => setLoyaltyDraft({ ...loyaltyDraft, enabled: event.target.checked })} />
            {t("Points switched on", "Poin aktif")}
          </label>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <label className="block text-sm font-semibold text-ink">
              {t("Spend for 1 point", "Belanja per 1 poin")} ({currency})
              <input required className="input-field" min="0" step="any" type="number" value={loyaltyForm.spend} onChange={(event) => setLoyaltyDraft({ ...loyaltyDraft, spend: event.target.value })} />
            </label>
            <label className="block text-sm font-semibold text-ink">
              {t("1 point is worth", "Nilai 1 poin")} ({currency})
              <input required className="input-field" min="0" step="any" type="number" value={loyaltyForm.value} onChange={(event) => setLoyaltyDraft({ ...loyaltyDraft, value: event.target.value })} />
            </label>
          </div>
          {backPct !== null ? <p className="mt-3 text-xs text-muted">{t(`Customers get ${backPct}% of what they spend back as points.`, `Pelanggan mendapat ${backPct}% dari belanjanya kembali sebagai poin.`)}</p> : null}
          <button className="secondary-btn mt-5 w-full py-3" disabled={isSaving} type="submit">{t("Save points settings", "Simpan pengaturan poin")}</button>
        </form>
        </div>
      </div>
    </main>
  );
}
