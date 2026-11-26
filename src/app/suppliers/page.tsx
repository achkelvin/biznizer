"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { createSupplier, deleteSupplier, getMaterialMovements, getSuppliers, updateSupplier, type MaterialMovement, type Supplier } from "@/lib/materials/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
const emptyForm = { name: "", contact: "", notes: "" };

export default function SuppliersPage() {
  const { formatMoney, formatDate, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [movements, setMovements] = useState<MaterialMovement[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading suppliers...", "Memuat pemasok..."));

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      // The latest 500 movements are plenty for "what did we buy from whom" on a small business.
      const [currentRole, supplierRows, movementRows] = await Promise.all([getCurrentUserRole(), getSuppliers(), getMaterialMovements(500)]);
      setRole(currentRole);
      setSuppliers(supplierRows);
      setMovements(movementRows);
      setStatus(message ?? text(`${supplierRows.length} suppliers`, `${supplierRows.length} pemasok`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load suppliers.", "Gagal memuat pemasok."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  /** Total spent, purchase count and last purchase date for each supplier. */
  const totals = useMemo(() => {
    const bySupplier = new Map<string, { spent: number; purchases: number; last: string | null }>();
    for (const movement of movements) {
      if (movement.reason !== "purchase" || !movement.supplierId) continue;
      const row = bySupplier.get(movement.supplierId) ?? { spent: 0, purchases: 0, last: null };
      row.spent += movement.quantityDelta * movement.unitCost;
      row.purchases += 1;
      if (!row.last || movement.createdAt > row.last) row.last = movement.createdAt;
      bySupplier.set(movement.supplierId, row);
    }
    return bySupplier;
  }, [movements]);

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

  function startEdit(supplier: Supplier) {
    setConfirmingDelete(null);
    setEditingId(supplier.id);
    setForm({ name: supplier.name, contact: supplier.contact, notes: supplier.notes });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = form.name.trim();
    const saved = editingId
      ? await run(text("Saving supplier...", "Menyimpan pemasok..."), text(`${name} updated`, `${name} diperbarui`), () => updateSupplier(editingId, form))
      : await run(text("Adding supplier...", "Menambah pemasok..."), text(`${name} added`, `${name} ditambahkan`), () => createSupplier(form));
    if (saved) cancelEdit();
  }

  async function handleDelete(supplier: Supplier) {
    setConfirmingDelete(null);
    if (await run(text("Deleting supplier...", "Menghapus pemasok..."), text(`${supplier.name} deleted`, `${supplier.name} dihapus`), () => deleteSupplier(supplier.id)) && editingId === supplier.id) cancelEdit();
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Suppliers", "Pemasok")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Suppliers are restricted to managers and owners.", "Halaman pemasok hanya untuk manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Suppliers", "Pemasok")} subtitle={t("Who you buy oils, bottles and packaging from", "Tempat Anda membeli minyak, botol, dan kemasan")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Purchasing", "Pembelian")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight text-ink">{t("Suppliers", "Pemasok")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[580px]">
              <div className="grid grid-cols-[minmax(0,1fr)_120px_130px_140px] gap-3 border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("Supplier", "Pemasok")}</span>
                <span className="text-right">{t("Spent", "Belanja")}</span>
                <span className="text-right">{t("Last purchase", "Pembelian terakhir")}</span>
                <span className="text-right">{t("Actions", "Aksi")}</span>
              </div>
              {suppliers.length === 0 ? <p className="p-8 text-sm text-muted">{t("No suppliers yet. Add one, then pick it when you record a purchase on the Materials page.", "Belum ada pemasok. Tambahkan, lalu pilih saat mencatat pembelian di halaman Bahan baku.")}</p> : suppliers.map((supplier) => {
                const row = totals.get(supplier.id);
                return (
                  <div className={`grid grid-cols-[minmax(0,1fr)_120px_130px_140px] items-center gap-3 border-b border-ink/10 px-5 py-4 last:border-0 ${editingId === supplier.id ? "bg-white/70" : ""}`} key={supplier.id}>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">{supplier.name}</p>
                      <p className="mt-1 truncate text-xs text-muted">{[supplier.contact, supplier.notes].filter(Boolean).join(" · ") || t("No contact details", "Belum ada kontak")}</p>
                    </div>
                    <span className="text-right text-sm"><span className="font-semibold">{formatMoney(row?.spent ?? 0)}</span><span className="block text-xs text-muted">{t(`${row?.purchases ?? 0} purchases`, `${row?.purchases ?? 0} pembelian`)}</span></span>
                    <span className="text-right text-xs text-muted">{row?.last ? formatDate(row.last, { dateStyle: "medium" }) : "—"}</span>
                    <div className="flex justify-end gap-1">
                      {confirmingDelete === supplier.id ? (
                        <>
                          <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(supplier)} type="button">{t("Confirm", "Konfirmasi")}</button>
                          <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <>
                          <button aria-label={t(`Edit ${supplier.name}`, `Ubah ${supplier.name}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(supplier)} type="button">{t("Edit", "Ubah")}</button>
                          <button aria-label={t(`Delete ${supplier.name}`, `Hapus ${supplier.name}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(supplier.id)} type="button">{t("Delete", "Hapus")}</button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit supplier", "Ubah pemasok") : t("Add supplier", "Tambah pemasok")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("Purchases are recorded on the", "Pembelian dicatat di halaman")} <Link className="font-semibold text-brand-strong underline-offset-2 hover:underline" href="/materials">{t("Materials page", "Bahan baku")}</Link>.</p>
          <div className="mt-6 space-y-4">
            <label className="block text-sm font-semibold text-ink">
              {t("Name", "Nama")}
              <input required className="input-field" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>
            <label className="block text-sm font-semibold text-ink">
              {t("Contact", "Kontak")}
              <input className="input-field" placeholder={t("WhatsApp, email or shop link", "WhatsApp, email, atau link toko")} value={form.contact} onChange={(event) => setForm({ ...form, contact: event.target.value })} />
            </label>
            <label className="block text-sm font-semibold text-ink">
              {t("Notes", "Catatan")}
              <textarea className="input-field min-h-24 resize-none" placeholder={t("e.g. minimum order, lead time", "mis. minimal order, waktu kirim")} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} />
            </label>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add supplier", "Tambah pemasok")}</button>
          {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
        </form>
      </div>
    </main>
  );
}
