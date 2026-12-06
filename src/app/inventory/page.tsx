"use client";

import { useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";
import { refreshCatalog } from "@/lib/catalog/repository";
import { adjustInventory, getInventoryMovements, type InventoryMovement } from "@/lib/inventory/repository";
import { getLocations, getLocationStock, MAIN_SHOP, stockAt, type Location, type LocationStockRow } from "@/lib/locations/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

// locationId "" is the main shop.
const emptyForm = { productId: "", quantityDelta: "", reason: "manual_adjustment", reference: "", locationId: MAIN_SHOP };

// What each adjustment reason is called on screen. The stored value stays the key.
const reasonLabels: Record<string, Text> = {
  manual_adjustment: text("Manual adjustment", "Penyesuaian manual"),
  production_receipt: text("Production receipt", "Hasil produksi"),
  damaged_goods: text("Damaged goods", "Barang rusak"),
  return_to_stock: text("Return to stock", "Kembali ke stok"),
  stock_take: text("Stock take", "Stok opname"),
};

// Stock changes made by other pages (Consignment, returns on a receipt). Shown in the history, not offered in the form.
const otherReasonLabels: Record<string, Text> = {
  sale_return: text("Returned by a customer", "Retur dari pelanggan"),
  consignment_out: text("Left with a partner (consignment)", "Dititipkan ke mitra (konsinyasi)"),
  consignment_back: text("Back from a partner (consignment)", "Kembali dari mitra (konsinyasi)"),
  consignment_in: text("From a supplier (consignment)", "Titipan pemasok (konsinyasi)"),
  consignment_return: text("Given back to the supplier (consignment)", "Dikembalikan ke pemasok (konsinyasi)"),
  consignment_cancelled: text("Consignment deleted", "Konsinyasi dihapus"),
};

export default function InventoryPage() {
  const { formatDate, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [products, setProducts] = useState<Array<{ id: string; name: string; stock: number }>>([]);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [stockRows, setStockRows] = useState<LocationStockRow[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [status, setStatus] = useState<Text>(text("Loading inventory...", "Memuat stok..."));

  const lowStock = useMemo(() => products.filter((product) => product.stock <= 5), [products]);

  async function loadInventory() {
    try {
      const [catalog, currentRole, movementRows, locationRows, locationStock] = await Promise.all([
        refreshCatalog(),
        getCurrentUserRole(),
        getInventoryMovements(),
        getLocations(),
        getLocationStock(),
      ]);
      setLocations(locationRows);
      setStockRows(locationStock);
      setRole(currentRole);
      setProducts(catalog.map((product) => ({ id: product.id, name: product.name, stock: product.stock })));
      setMovements(movementRows);
      setStatus(currentRole ? text(`Inventory synced for ${catalog.length} products`, `Stok tersinkron untuk ${catalog.length} produk`) : text("Could not resolve your role.", "Peran Anda tidak dapat ditentukan."));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load inventory.", "Gagal memuat stok."));
    }
  }

  useEffect(() => { const task = window.setTimeout(() => void loadInventory(), 0); return () => window.clearTimeout(task); }, []);

  async function handleAdjust(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.productId || !form.quantityDelta) return;
    try {
      setStatus(text("Updating inventory...", "Memperbarui stok..."));
      await adjustInventory(form.productId, Number(form.quantityDelta), form.reason, form.reference.trim() || undefined, form.locationId);
      setForm(emptyForm);
      await loadInventory();
      setStatus(text("Inventory updated.", "Stok diperbarui."));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not update inventory.", "Gagal memperbarui stok."));
    }
  }


  const placeName = (id: string | null | undefined) => (id ? locations.find((location) => location.id === id)?.name ?? t("Deleted location", "Lokasi terhapus") : t("Main shop", "Toko utama"));
  /** "Main shop 5 · Kemang 3": where a product's stock is, when there is more than one place. */
  const spread = (product: { id: string; stock: number }) => [{ id: MAIN_SHOP }, ...locations]
    .map((place) => ({ id: place.id, units: stockAt(product.id, product.stock, place.id, stockRows) }))
    .filter((place) => place.units !== 0 || place.id === MAIN_SHOP)
    .map((place) => `${placeName(place.id)} ${place.units}`)
    .join(" · ");

  if (role !== "owner" && role !== "manager") {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Inventory", "Stok")} /><div className="mx-auto max-w-2xl p-6 sm:p-10"><p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("This inventory workspace is restricted to managers and owners.", "Halaman stok hanya untuk manajer dan pemilik.")}</p></div></main>;
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Inventory", "Stok")} subtitle={t("Stock levels and adjustments", "Jumlah stok dan penyesuaian")} />

      <div className="mx-auto grid grid-cols-1 max-w-7xl gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface p-5 sm:p-6">
          <div className="mb-5 flex items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Current stock", "Stok saat ini")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight text-ink">{t("Inventory overview", "Ringkasan stok")}</h2>
            </div>
            <span className="rounded-full bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-strong">{tx(status)}</span>
          </div>

          <div className="mb-5 inset-panel p-4 text-sm text-muted">
            {t("Low stock alert:", "Peringatan stok menipis:")} <span className="font-semibold text-brand-strong">{lowStock.length} {t("product(s)", "produk")}</span> {t("at 5 or below.", "dengan stok 5 atau kurang.")}
          </div>

          <div className="overflow-hidden inset-panel">
            <div className="grid grid-cols-[1fr_100px_120px] border-b border-ink/10 bg-white/40 px-5 py-3 text-[11px] font-bold uppercase tracking-[0.18em] text-muted">
              <span>{t("Product", "Produk")}</span>
              <span>{t("Stock", "Stok")}</span>
              <span className="text-right">Status</span>
            </div>

            {products.length === 0 ? (
              <p className="p-8 text-sm text-muted">{t("No products in inventory yet.", "Belum ada produk di stok.")}</p>
            ) : (
              products.map((product) => (
                <div className="grid grid-cols-[1fr_100px_120px] items-center border-b border-ink/10 px-5 py-4 last:border-0" key={product.id}>
                  <div>
                    <p className="font-semibold text-ink">{product.name}</p>
                    {locations.length > 0 ? <p className="mt-1 text-xs text-muted">{spread(product)}</p> : null}
                  </div>
                  <span className="text-sm text-muted">{product.stock}</span>
                  <span className={`text-right text-sm font-semibold ${product.stock <= 5 ? "text-brand-strong" : "text-success"}`}>
                    {product.stock <= 5 ? t("Low", "Menipis") : t("Healthy", "Aman")}
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="mt-8 inset-panel p-5 sm:p-6">
            <h3 className="text-xl font-semibold text-ink">{t("Recent inventory movements", "Pergerakan stok terbaru")}</h3>
            <div className="mt-4 space-y-3">
              {movements.length === 0 ? (
                <p className="text-sm text-muted">{t("No adjustments recorded yet.", "Belum ada penyesuaian tercatat.")}</p>
              ) : (
                movements.map((movement) => (
                  <div className="flex items-center justify-between gap-4 border-b border-ink/10 pb-3 last:border-0" key={movement.id}>
                    <div>
                      <p className="font-semibold text-ink">{movement.productName}</p>
                      <p className="text-xs text-muted">{reasonLabels[movement.reason] ?? otherReasonLabels[movement.reason] ? tx(reasonLabels[movement.reason] ?? otherReasonLabels[movement.reason]) : movement.reason}{movement.reference ? ` · ${movement.reference}` : ""}{locations.length > 0 ? ` · ${placeName(movement.locationId)}` : ""}</p>
                    </div>
                    <div className="text-right">
                      <p className={`font-semibold ${movement.quantityDelta > 0 ? "text-success" : "text-brand-strong"}`}>
                        {movement.quantityDelta > 0 ? "+" : ""}{movement.quantityDelta}
                      </p>
                      <p className="text-xs text-muted">{formatDate(movement.createdAt)}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        <aside className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24">
          <h2 className="text-xl font-semibold text-ink">{t("Adjust stock", "Sesuaikan stok")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("Use this for production receipts, returns, damage write-offs, and manual reconciliations.", "Gunakan untuk hasil produksi, retur, barang rusak, dan penyesuaian manual.")}</p>

          <form className="mt-6 space-y-4" onSubmit={(event) => void handleAdjust(event)}>
            <label className="block text-sm font-semibold text-ink">
              {t("Product", "Produk")}
              <select className="input-field" value={form.productId} onChange={(event) => setForm({ ...form, productId: event.target.value })}>
                <option value="">{t("Select product", "Pilih produk")}</option>
                {products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
              </select>
            </label>

            {locations.length > 0 ? (
              <label className="block text-sm font-semibold text-ink">
                {t("Where", "Lokasi")}
                <select className="input-field" value={form.locationId || "main"} onChange={(event) => setForm({ ...form, locationId: event.target.value === "main" ? MAIN_SHOP : event.target.value })}>
                  <option value="main">{t("Main shop", "Toko utama")}</option>
                  {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
                </select>
              </label>
            ) : null}

            <label className="block text-sm font-semibold text-ink">
              {t("Quantity change", "Perubahan jumlah")}
              <input className="input-field" placeholder={t("e.g. 25 or -5", "mis. 25 atau -5")} type="number" value={form.quantityDelta} onChange={(event) => setForm({ ...form, quantityDelta: event.target.value })} />
            </label>

            <label className="block text-sm font-semibold text-ink">
              {t("Reason", "Alasan")}
              <select className="input-field" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })}>
                {Object.entries(reasonLabels).map(([value, label]) => <option key={value} value={value}>{tx(label)}</option>)}
              </select>
            </label>

            <label className="block text-sm font-semibold text-ink">
              {t("Reference", "Referensi")}
              <textarea className="input-field min-h-24 resize-none" value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} />
            </label>

            <button className="primary-btn mt-2 w-full py-4" type="submit">{t("Apply adjustment", "Terapkan penyesuaian")}</button>
          </form>
        </aside>
      </div>
    </main>
  );
}
