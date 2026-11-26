"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { createBundle, deleteBundle, getBundles, regularPrice, updateBundle, type Bundle } from "@/lib/bundles/repository";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { text, useLocale, type Text } from "@/lib/locale";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
type ItemDraft = { key: string; productId: string; quantity: string };
const blankItem = (): ItemDraft => ({ key: crypto.randomUUID(), productId: "", quantity: "1" });
const blankForm = () => ({ name: "", price: "", active: true, items: [blankItem(), blankItem()] });

export default function BundlesPage() {
  const { currency, formatMoney, convertInput, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [bundles, setBundles] = useState<Bundle[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [form, setForm] = useState(blankForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading bundles...", "Memuat paket..."));

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows, catalog] = await Promise.all([getCurrentUserRole(), getBundles(), refreshCatalog()]);
      setRole(currentRole);
      setBundles(rows);
      setProducts(catalog);
      setStatus(message ?? text(`${rows.length} bundles`, `${rows.length} paket`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load bundles.", "Gagal memuat paket."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const productName = (productId: string) => products.find((product) => product.id === productId)?.name ?? t("Deleted product", "Produk terhapus");
  const draftItems = form.items.map((item) => ({ productId: item.productId, quantity: Number(item.quantity) || 0 }));
  const draftRegular = regularPrice({ items: draftItems }, products);
  const draftPrice = form.price ? parseInput(form.price) : 0;
  const saving = (bundle: Pick<Bundle, "items" | "price">) => {
    const regular = regularPrice(bundle, products);
    return { regular, amount: regular - bundle.price, pct: regular > 0 ? ((regular - bundle.price) / regular) * 100 : 0 };
  };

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

  function startEdit(bundle: Bundle) {
    setConfirmingDelete(null);
    setEditingId(bundle.id);
    setForm({ name: bundle.name, price: String(Number(convertInput(bundle.price).toFixed(currency === "IDR" ? 0 : 2))), active: bundle.active, items: bundle.items.map((item) => ({ key: crypto.randomUUID(), productId: item.productId, quantity: String(item.quantity) })) });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(blankForm());
  }

  const updateItem = (index: number, patch: Partial<ItemDraft>) => setForm((current) => ({ ...current, items: current.items.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)) }));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = { name: form.name, price: draftPrice, active: form.active, items: draftItems };
    const name = form.name.trim();
    const saved = editingId
      ? await run(text("Saving bundle...", "Menyimpan paket..."), text(`${name} updated`, `${name} diperbarui`), () => updateBundle(editingId, input))
      : await run(text("Adding bundle...", "Menambah paket..."), text(`${name} added`, `${name} ditambahkan`), () => createBundle(input));
    if (saved) cancelEdit();
  }

  async function toggleActive(bundle: Bundle) {
    await run(text("Saving bundle...", "Menyimpan paket..."), bundle.active ? text(`${bundle.name} hidden from the POS`, `${bundle.name} disembunyikan dari kasir`) : text(`${bundle.name} shown in the POS`, `${bundle.name} tampil di kasir`), () => updateBundle(bundle.id, { ...bundle, active: !bundle.active }));
  }

  async function handleDelete(bundle: Bundle) {
    setConfirmingDelete(null);
    if (await run(text("Deleting bundle...", "Menghapus paket..."), text(`${bundle.name} deleted`, `${bundle.name} dihapus`), () => deleteBundle(bundle.id)) && editingId === bundle.id) cancelEdit();
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Bundles", "Paket")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Bundles are set up by managers and owners. Staff can sell them from the POS.", "Paket diatur oleh manajer dan pemilik. Staf bisa menjualnya dari kasir.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Bundles", "Paket")} subtitle={t("Sets of products sold together at one price", "Beberapa produk dijual bersama dengan satu harga")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Promotions", "Promo")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight text-ink">{t("Bundles", "Paket")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          {bundles.length === 0 ? <p className="inset-panel p-8 text-sm text-muted">{t("No bundles yet. A discovery set or a gift box is a good first one.", "Belum ada paket. Coba buat discovery set atau kotak hadiah.")}</p> : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {bundles.map((bundle) => {
                const deal = saving(bundle);
                return (
                  <article className={`inset-panel p-4 ${bundle.active ? "" : "opacity-60"} ${editingId === bundle.id ? "ring-2 ring-brand/40" : ""}`} key={bundle.id}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="font-semibold text-ink">{bundle.name}</h3>
                        <p className="mt-1 text-xs text-muted">{bundle.active ? t("Shown in the POS", "Tampil di kasir") : t("Hidden from the POS", "Disembunyikan dari kasir")}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-lg font-semibold">{formatMoney(bundle.price)}</p>
                        {deal.amount > 0 ? <p className="text-xs text-success">{t(`Saves ${formatMoney(deal.amount)} (${Math.round(deal.pct)}%)`, `Hemat ${formatMoney(deal.amount)} (${Math.round(deal.pct)}%)`)}</p> : deal.amount < 0 ? <p className="text-xs text-brand-strong">{t("Costs more than buying separately", "Lebih mahal dari beli satuan")}</p> : null}
                      </div>
                    </div>
                    <ul className="mt-3 space-y-1 text-sm">
                      {bundle.items.map((item) => <li className="flex justify-between gap-3" key={item.productId}><span className="truncate">{productName(item.productId)}</span><span className="text-muted">× {item.quantity}</span></li>)}
                    </ul>
                    <div className="mt-3 flex flex-wrap justify-end gap-1 border-t border-ink/10 pt-3">
                      {confirmingDelete === bundle.id ? (
                        <>
                          <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(bundle)} type="button">{t("Confirm", "Konfirmasi")}</button>
                          <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <>
                          <button className={`${rowActionClass} text-ink hover:bg-white/70`} disabled={isSaving} onClick={() => void toggleActive(bundle)} type="button">{bundle.active ? t("Hide", "Sembunyikan") : t("Show", "Tampilkan")}</button>
                          <button aria-label={t(`Edit ${bundle.name}`, `Ubah ${bundle.name}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(bundle)} type="button">{t("Edit", "Ubah")}</button>
                          <button aria-label={t(`Delete ${bundle.name}`, `Hapus ${bundle.name}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(bundle.id)} type="button">{t("Delete", "Hapus")}</button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit bundle", "Ubah paket") : t("New bundle", "Paket baru")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("At the POS the bundle price is split across its products, so stock and profit stay correct for each one.", "Di kasir, harga paket dibagi ke tiap produk, agar stok dan laba tiap produk tetap benar.")}</p>
          <div className="mt-6 space-y-4">
            <label className="block text-sm font-semibold text-ink">
              {t("Name", "Nama")}
              <input required className="input-field" placeholder={t("e.g. Discovery trio", "mis. Discovery trio")} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>

            <div>
              <p className="text-sm font-semibold text-ink">{t("Products", "Produk")}</p>
              <div className="mt-2 space-y-2">
                {form.items.map((item, index) => (
                  <div className="grid grid-cols-[minmax(0,1fr)_64px_32px] gap-2" key={item.key}>
                    <select aria-label={t("Product", "Produk")} className="field min-w-0 px-2 py-2 text-sm outline-none" value={item.productId} onChange={(event) => updateItem(index, { productId: event.target.value })}>
                      <option value="">{t("Choose product", "Pilih produk")}</option>
                      {products.map((product) => <option key={product.id} value={product.id}>{product.name} · {formatMoney(product.price)}</option>)}
                    </select>
                    <input aria-label={t("Quantity", "Jumlah")} className="field min-w-0 px-2 py-2 text-sm outline-none" min="1" step="1" type="number" value={item.quantity} onChange={(event) => updateItem(index, { quantity: event.target.value })} />
                    <button aria-label={t("Remove product", "Hapus produk")} className="field text-brand-strong" onClick={() => setForm((current) => ({ ...current, items: current.items.length === 1 ? [blankItem()] : current.items.filter((_, itemIndex) => itemIndex !== index) }))} type="button">×</button>
                  </div>
                ))}
              </div>
              <button className="mt-2 rounded-lg bg-white/60 px-3 py-2 text-xs font-semibold text-brand-strong" onClick={() => setForm((current) => ({ ...current, items: [...current.items, blankItem()] }))} type="button">+ {t("Add product", "Tambah produk")}</button>
            </div>

            <label className="block text-sm font-semibold text-ink">
              {t("Bundle price", "Harga paket")} ({currency})
              <input required className="input-field" min="0" step={currency === "IDR" ? "1" : "0.01"} type="number" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} />
            </label>
            <p className="text-xs text-muted">{t("Bought separately", "Jika beli satuan")}: <strong className="text-ink">{formatMoney(draftRegular)}</strong>{draftRegular > 0 && form.price ? <> · {draftPrice <= draftRegular ? t(`customer saves ${formatMoney(draftRegular - draftPrice)}`, `pelanggan hemat ${formatMoney(draftRegular - draftPrice)}`) : t("bundle costs more", "paket lebih mahal")}</> : null}</p>

            <label className="flex items-center gap-3 text-sm font-semibold text-ink">
              <input checked={form.active} type="checkbox" onChange={(event) => setForm({ ...form, active: event.target.checked })} />
              {t("Show in the POS", "Tampilkan di kasir")}
            </label>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add bundle", "Tambah paket")}</button>
          {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
        </form>
      </div>
    </main>
  );
}
