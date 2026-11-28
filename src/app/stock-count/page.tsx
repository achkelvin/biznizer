"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import type { CatalogProduct } from "@/lib/catalog/types";
import { getLocations, getLocationStock, MAIN_SHOP, type Location, type LocationStockRow } from "@/lib/locations/repository";
import { getMaterials, type Material } from "@/lib/materials/repository";
import { countSummary, getStockCounts, liveStockAt, startStockCount, type StockCount } from "@/lib/stock-counts/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

export default function StockCountsPage() {
  const router = useRouter();
  const { formatMoney, formatDate, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [counts, setCounts] = useState<StockCount[]>([]);
  // What open counts are compared with: stock now at each count's place.
  const [sources, setSources] = useState<{ catalog: CatalogProduct[]; materials: Material[]; rows: LocationStockRow[] }>({ catalog: [], materials: [], rows: [] });
  const [locations, setLocations] = useState<Location[]>([]);
  const [itemTotals, setItemTotals] = useState({ products: 0, materials: 0 });
  // locationId "" is the main shop.
  const [form, setForm] = useState({ name: "", products: true, materials: true, locationId: MAIN_SHOP });
  const [status, setStatus] = useState<Text>(text("Loading stock counts...", "Memuat stok opname..."));
  const [isSaving, setIsSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [currentRole, rows, catalog, materials, locationRows, stockRows] = await Promise.all([getCurrentUserRole(), getStockCounts(), refreshCatalog(), getMaterials(), getLocations(), getLocationStock()]);
      setRole(currentRole);
      setCounts(rows);
      setSources({ catalog, materials, rows: stockRows });
      setLocations(locationRows);
      setItemTotals({ products: catalog.length, materials: materials.length });
      setStatus(text(`${rows.length} counts`, `${rows.length} opname`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load stock counts.", "Gagal memuat stok opname."));
    } finally {
      setRoleLoaded(true);
    }
  }, []);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  async function handleStart(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    setStatus(text("Starting the count...", "Memulai opname..."));
    try {
      const name = form.name.trim() || t(`Stock count ${formatDate(new Date(), { dateStyle: "medium" })}`, `Stok opname ${formatDate(new Date(), { dateStyle: "medium" })}`);
      const id = await startStockCount(name, { products: form.products, materials: form.materials && !form.locationId }, form.locationId);
      router.push(`/stock-count/${id}`);
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not start the count.", "Gagal memulai opname."));
      setIsSaving(false);
    }
  }

  const canEdit = role === "owner" || role === "manager";
  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Stock count", "Stok opname")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Stock counts are for managers and owners.", "Stok opname hanya untuk manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Stock count", "Stok opname")} subtitle={t("Count what is on the shelves and fix the stock to match", "Hitung stok fisik dan sesuaikan stok di sistem")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Stock opname", "Stok opname")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Counts", "Daftar opname")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          <div className="space-y-2">
            {counts.length === 0 ? <p className="inset-panel p-6 text-sm text-muted">{t("No stock counts yet. Start one, count the shelves, and finish it to correct the stock.", "Belum ada stok opname. Mulai satu, hitung barang di rak, lalu selesaikan untuk membetulkan stok.")}</p> : counts.map((count) => {
              const summary = countSummary(count, liveStockAt(sources.catalog, sources.materials, count.locationId ?? MAIN_SHOP, sources.rows));
              const finished = count.status === "completed";
              return (
                <Link className="inset-panel block p-4 transition hover:bg-white/70" href={`/stock-count/${count.id}`} key={count.id}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">{count.name}{locations.length > 0 ? <span className="font-normal text-muted"> · {count.locationId ? locations.find((location) => location.id === count.locationId)?.name ?? t("Deleted location", "Lokasi terhapus") : t("Main shop", "Toko utama")}</span> : null}</p>
                      <p className="mt-0.5 text-xs text-muted">{finished && count.completedAt ? t(`Finished ${formatDate(count.completedAt)}`, `Selesai ${formatDate(count.completedAt)}`) : t(`Started ${formatDate(count.createdAt)}`, `Dimulai ${formatDate(count.createdAt)}`)}</p>
                    </div>
                    <span className={`pill text-xs ${finished ? "bg-success-soft text-success" : "bg-brand-soft text-brand-strong"}`}>{finished ? t("Finished", "Selesai") : t("Counting", "Sedang dihitung")}</span>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                    <span className="text-muted">{t(`${summary.counted} of ${summary.total} counted`, `${summary.counted} dari ${summary.total} dihitung`)}</span>
                    <span className={summary.differences > 0 ? "font-semibold text-brand-strong" : "text-muted"}>{t(`${summary.differences} differences`, `${summary.differences} selisih`)}</span>
                    {summary.loss > 0 ? <span className="text-brand-strong">{t("Missing", "Kurang")} {formatMoney(summary.loss)}</span> : null}
                    {summary.gain > 0 ? <span className="text-success">{t("Extra", "Lebih")} {formatMoney(summary.gain)}</span> : null}
                  </div>
                </Link>
              );
            })}
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6 xl:sticky xl:top-24" onSubmit={(event) => void handleStart(event)}>
          <h2 className="text-xl font-semibold text-ink">{t("New stock count", "Opname baru")}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">{t("You get a sheet listing every item. Type in what you find; stock only changes when you finish the count.", "Anda mendapat lembar berisi semua barang. Isi jumlah yang ditemukan; stok baru berubah saat opname diselesaikan.")}</p>
          <div className="mt-6 space-y-4">
            <label className="block text-sm font-semibold text-ink">
              {t("Name", "Nama")}
              <input className="input-field" placeholder={t("e.g. End of November count", "mis. Opname akhir November")} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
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
            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold text-ink">{t("What to count", "Yang dihitung")}</legend>
              <label className="flex items-center gap-2 text-sm"><input checked={form.products} className="h-4 w-4 accent-[var(--brand)]" type="checkbox" onChange={(event) => setForm({ ...form, products: event.target.checked })} />{t(`Products (${itemTotals.products})`, `Produk (${itemTotals.products})`)}</label>
              <label className="flex items-center gap-2 text-sm"><input checked={form.materials && !form.locationId} className="h-4 w-4 accent-[var(--brand)]" disabled={Boolean(form.locationId)} type="checkbox" onChange={(event) => setForm({ ...form, materials: event.target.checked })} />{t(`Materials (${itemTotals.materials})`, `Bahan baku (${itemTotals.materials})`)}</label>
              {form.locationId ? <p className="text-xs text-muted">{t("Materials are kept at the main shop, so they are counted there.", "Bahan baku disimpan di toko utama, jadi dihitung di sana.")}</p> : null}
            </fieldset>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving || (!form.products && !(form.materials && !form.locationId))} type="submit">{t("Start counting", "Mulai hitung")}</button>
        </form>
      </div>
    </main>
  );
}
