"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { text, useLocale, type Text } from "@/lib/locale";
import { createLocation, deleteLocation, getLocations, getLocationStock, MAIN_SHOP, stockAt, updateLocation, type Location, type LocationKind, type LocationStockRow } from "@/lib/locations/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";
const emptyForm = { name: "", kind: "branch" as LocationKind, address: "", active: true };

export default function LocationsPage() {
  const { formatMoney, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [locations, setLocations] = useState<Location[]>([]);
  const [stockRows, setStockRows] = useState<LocationStockRow[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading locations...", "Memuat lokasi..."));

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows, stock, catalog] = await Promise.all([getCurrentUserRole(), getLocations(), getLocationStock(), refreshCatalog()]);
      setRole(currentRole);
      setLocations(rows);
      setStockRows(stock);
      setProducts(catalog);
      const branches = rows.filter((row) => row.kind === "branch").length;
      setStatus(message ?? text(`${branches} ${branches === 1 ? "branch" : "branches"} · ${rows.length - branches} ${rows.length - branches === 1 ? "warehouse" : "warehouses"}`, `${branches} cabang · ${rows.length - branches} gudang`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load locations.", "Gagal memuat lokasi."));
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

  function startEdit(location: Location) {
    setConfirmingDelete(null);
    setEditingId(location.id);
    setForm({ name: location.name, kind: location.kind, address: location.address, active: location.active });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(emptyForm);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = form.name.trim();
    const saved = editingId
      ? await run(text("Saving location...", "Menyimpan lokasi..."), text(`${name} updated`, `${name} diperbarui`), () => updateLocation(editingId, form))
      : await run(text("Adding location...", "Menambah lokasi..."), text(`${name} added`, `${name} ditambahkan`), () => createLocation(form));
    if (saved) cancelEdit();
  }

  async function handleDelete(location: Location) {
    setConfirmingDelete(null);
    if (await run(text("Deleting location...", "Menghapus lokasi..."), text(`${location.name} deleted`, `${location.name} dihapus`), () => deleteLocation(location.id)) && editingId === location.id) cancelEdit();
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Locations", "Lokasi")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Branches and warehouses are set up by managers and owners. Choose which shop a till sells at on the POS.", "Cabang dan gudang diatur oleh manajer dan pemilik. Pilih toko tempat kasir berjualan di halaman Kasir.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const kindLabel = (kind: LocationKind) => (kind === "branch" ? t("Branch", "Cabang") : t("Warehouse", "Gudang"));
  // The main shop first, then every branch and warehouse.
  const places: Array<{ id: string; name: string }> = [{ id: MAIN_SHOP, name: t("Main shop", "Toko utama") }, ...locations.map((location) => ({ id: location.id, name: location.name }))];
  const totals = (locationId: string) => products.reduce((sum, product) => {
    const units = stockAt(product.id, product.stock, locationId, stockRows);
    return { units: sum.units + units, value: sum.value + units * (product.cost ?? 0) };
  }, { units: 0, value: 0 });
  const mainTotals = totals(MAIN_SHOP);

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Locations", "Lokasi")} subtitle={t("Branches and warehouses, and the stock at each", "Cabang dan gudang, serta stok di masing-masing")} right={<Link className="secondary-btn px-3 py-2 text-xs" href="/transfers">{t("Move stock", "Pindah stok")}</Link>} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Stock", "Stok")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Locations", "Lokasi")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>
          <p className="mb-5 max-w-2xl text-sm leading-6 text-muted">{t("The main shop is where production, purchases and consignment come and go. A branch is another shop with its own till, stock and shifts; a warehouse only holds stock. Move stock between them on the Transfers page. The catalog shows the total of every place.", "Toko utama adalah tempat hasil produksi, pembelian, dan konsinyasi masuk-keluar. Cabang adalah toko lain dengan kasir, stok, dan shift sendiri; gudang hanya menyimpan stok. Pindahkan stok di halaman Transfer. Katalog menampilkan total semua lokasi.")}</p>

          <div className="inset-panel overflow-x-auto">
            <div className="min-w-[440px]">
              <div className="grid grid-cols-[minmax(140px,1fr)_56px_104px_108px] gap-2 border-b border-ink/10 bg-white/40 px-4 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("Location", "Lokasi")}</span>
                <span className="text-right">{t("Units", "Unit")}</span>
                <span className="text-right">{t("At cost", "Nilai HPP")}</span>
                <span className="text-right">{t("Actions", "Aksi")}</span>
              </div>
              <div className="grid grid-cols-[minmax(140px,1fr)_56px_104px_108px] items-center gap-2 border-b border-ink/10 px-4 py-4">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-ink">{t("Main shop", "Toko utama")}</p>
                  <p className="mt-1 truncate text-xs text-muted">{t("Shop · production, purchases and consignment", "Toko · produksi, pembelian, dan konsinyasi")}</p>
                </div>
                <span className="text-right text-sm font-semibold">{mainTotals.units}</span>
                <span className="text-right text-sm">{formatMoney(mainTotals.value)}</span>
                <span />
              </div>
              {locations.length === 0 ? <p className="p-6 text-sm text-muted">{t("No branches or warehouses yet. Add one with the form.", "Belum ada cabang atau gudang. Tambahkan lewat formulir.")}</p> : locations.map((location) => {
                const here = totals(location.id);
                return (
                  <div className={`grid grid-cols-[minmax(140px,1fr)_56px_104px_108px] items-center gap-2 border-b border-ink/10 px-4 py-4 last:border-0 ${editingId === location.id ? "bg-white/70" : ""}`} key={location.id}>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">{location.name}{location.active ? null : <span className="ml-2 text-xs font-semibold text-brand-strong">{t("Off", "Nonaktif")}</span>}</p>
                      <p className="mt-1 truncate text-xs text-muted">{kindLabel(location.kind)}{location.address ? ` · ${location.address}` : ""}</p>
                    </div>
                    <span className="text-right text-sm font-semibold">{here.units}</span>
                    <span className="text-right text-sm">{formatMoney(here.value)}</span>
                    <div className="flex justify-end gap-1">
                      {confirmingDelete === location.id ? (
                        <>
                          <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleDelete(location)} type="button">{t("Confirm", "Konfirmasi")}</button>
                          <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingDelete(null)} type="button">{t("Cancel", "Batal")}</button>
                        </>
                      ) : (
                        <>
                          <button aria-label={t(`Edit ${location.name}`, `Ubah ${location.name}`)} className={`${rowActionClass} text-ink hover:bg-white/70`} onClick={() => startEdit(location)} type="button">{t("Edit", "Ubah")}</button>
                          <button aria-label={t(`Delete ${location.name}`, `Hapus ${location.name}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingDelete(location.id)} type="button">{t("Delete", "Hapus")}</button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <h3 className="mt-8 text-lg font-semibold">{t("Stock at each place", "Stok per lokasi")}</h3>
          <div className="inset-panel mt-3 overflow-x-auto">
            <table className="w-full min-w-[440px] text-sm">
              <thead>
                <tr className="border-b border-ink/10 bg-white/40 text-[11px] font-bold uppercase tracking-[0.12em] text-muted">
                  <th className="px-4 py-3 text-left" scope="col">{t("Product", "Produk")}</th>
                  {places.map((place) => <th className="px-3 py-3 text-right" key={place.id || "main"} scope="col">{place.name}</th>)}
                  <th className="px-4 py-3 text-right" scope="col">{t("Total", "Total")}</th>
                </tr>
              </thead>
              <tbody>
                {products.length === 0 ? <tr><td className="px-4 py-6 text-muted" colSpan={places.length + 2}>{t("No products yet.", "Belum ada produk.")}</td></tr> : products.map((product) => (
                  <tr className="border-b border-ink/10 last:border-0" key={product.id}>
                    <th className="px-4 py-2.5 text-left font-semibold text-ink" scope="row">{product.name}</th>
                    {places.map((place) => {
                      const units = stockAt(product.id, product.stock, place.id, stockRows);
                      return <td className={`px-3 py-2.5 text-right ${units === 0 ? "text-muted" : "text-ink"}`} key={place.id || "main"}>{units}</td>;
                    })}
                    <td className="px-4 py-2.5 text-right font-semibold">{product.stock}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{editingId ? t("Edit location", "Ubah lokasi") : t("New location", "Lokasi baru")}</h2>
          <div className="mt-5 space-y-4">
            <label className="block text-sm font-semibold text-ink">
              {t("Name", "Nama")}
              <input required className="input-field" placeholder={t("e.g. Kemang branch", "mis. Cabang Kemang")} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>
            <div className="segmented flex text-sm" role="group" aria-label={t("Type", "Jenis")}>
              <button aria-pressed={form.kind === "branch"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, kind: "branch" })} type="button">{t("Branch", "Cabang")}</button>
              <button aria-pressed={form.kind === "warehouse"} className="flex-1 px-3 py-2" onClick={() => setForm({ ...form, kind: "warehouse" })} type="button">{t("Warehouse", "Gudang")}</button>
            </div>
            <p className="text-xs leading-5 text-muted">{form.kind === "branch" ? t("A shop with its own till: choose it on the POS of the devices there.", "Toko dengan kasir sendiri: pilih di halaman Kasir pada perangkat di sana.") : t("Holds stock only. Move stock in and out with transfers.", "Hanya menyimpan stok. Pindahkan stok masuk dan keluar lewat transfer.")}</p>
            <label className="block text-sm font-semibold text-ink">
              {t("Address (optional)", "Alamat (opsional)")}
              <input className="input-field" value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} />
            </label>
            <label className="flex items-center gap-3 text-sm font-semibold text-ink">
              <input checked={form.active} type="checkbox" onChange={(event) => setForm({ ...form, active: event.target.checked })} />
              {t("Switched on", "Aktif")}
            </label>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving} type="submit">{editingId ? t("Save changes", "Simpan perubahan") : t("Add location", "Tambah lokasi")}</button>
          {editingId ? <button className="secondary-btn mt-2 w-full" onClick={cancelEdit} type="button">{t("Cancel", "Batal")}</button> : null}
          <p className="mt-3 text-xs leading-5 text-muted">{t("A switched-off location keeps its stock and history but cannot sell or receive stock. Only a location with no stock and no history can be deleted.", "Lokasi nonaktif tetap menyimpan stok dan riwayatnya, tetapi tidak bisa berjualan atau menerima stok. Hanya lokasi tanpa stok dan tanpa riwayat yang bisa dihapus.")}</p>
        </form>
      </div>
    </main>
  );
}
