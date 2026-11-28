"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { text, useLocale, type Text } from "@/lib/locale";
import { getLocations, getLocationStock, getTransfers, MAIN_SHOP, stockAt, transferStock, undoTransfer, type Location, type LocationStockRow, type StockTransfer } from "@/lib/locations/repository";
import { localDateKey } from "@/lib/reports/summary";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const rowActionClass = "rounded-lg px-2.5 py-1.5 text-xs font-semibold transition";

type FormLine = { key: string; productId: string; quantity: string };
const newLine = (): FormLine => ({ key: crypto.randomUUID(), productId: "", quantity: "1" });
// The main shop's id is "", so selects use this stand-in for it.
const MAIN_OPTION = "main";
const fromOption = (value: string) => (value === MAIN_OPTION ? MAIN_SHOP : value);

export default function TransfersPage() {
  const { formatDate, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [locations, setLocations] = useState<Location[]>([]);
  const [stockRows, setStockRows] = useState<LocationStockRow[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [transfers, setTransfers] = useState<StockTransfer[]>([]);
  const [form, setForm] = useState<{ fromLocationId: string; toLocationId: string | null; transferredOn: string; note: string; lines: FormLine[] }>({ fromLocationId: MAIN_SHOP, toLocationId: null, transferredOn: "", note: "", lines: [newLine()] });
  const [confirmingUndo, setConfirmingUndo] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading transfers...", "Memuat transfer..."));

  const canEdit = role === "owner" || role === "manager";

  const load = useCallback(async (message?: Text) => {
    try {
      const [currentRole, rows, stock, catalog, history] = await Promise.all([getCurrentUserRole(), getLocations(), getLocationStock(), refreshCatalog(), getTransfers()]);
      setRole(currentRole);
      setLocations(rows);
      setStockRows(stock);
      setProducts(catalog);
      setTransfers(history);
      setStatus(message ?? text(`${history.length} ${history.length === 1 ? "transfer" : "transfers"}`, `${history.length} transfer`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load transfers.", "Gagal memuat transfer."));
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

  const placeName = (locationId: string) => (locationId === MAIN_SHOP ? t("Main shop", "Toko utama") : locations.find((location) => location.id === locationId)?.name ?? t("Deleted location", "Lokasi terhapus"));
  const available = (productId: string) => {
    const product = products.find((row) => row.id === productId);
    return product ? stockAt(product.id, product.stock, form.fromLocationId, stockRows) : 0;
  };
  const setLine = (key: string, changes: Partial<FormLine>) => setForm((current) => ({ ...current, lines: current.lines.map((line) => (line.key === key ? { ...line, ...changes } : line)) }));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const toLocationId = form.toLocationId;
    if (toLocationId === null) {
      setStatus(text("Choose where the stock goes.", "Pilih tujuan stok."));
      return;
    }
    let reference = "";
    const from = placeName(form.fromLocationId);
    const to = placeName(toLocationId);
    const saved = await run(text("Moving stock...", "Memindahkan stok..."), text("Stock moved", "Stok dipindahkan"), async () => {
      reference = await transferStock({
        fromLocationId: form.fromLocationId,
        toLocationId,
        transferredOn: form.transferredOn || localDateKey(new Date()),
        note: form.note,
        lines: form.lines.filter((line) => line.productId).map((line) => ({ productId: line.productId, quantity: Number(line.quantity) })),
      });
    });
    if (saved) {
      setStatus(text(`${reference}: moved from ${from} to ${to}`, `${reference}: dipindahkan dari ${from} ke ${to}`));
      setForm({ ...form, note: "", lines: [newLine()] });
    }
  }

  async function handleUndo(transfer: StockTransfer) {
    setConfirmingUndo(null);
    await run(text("Taking the transfer back...", "Membatalkan transfer..."), text(`${transfer.reference} taken back`, `${transfer.reference} dibatalkan`), () => undoTransfer(transfer.id));
  }

  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Transfers", "Transfer stok")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Moving stock between locations is for managers and owners.", "Memindahkan stok antar lokasi hanya untuk manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const places = [{ id: MAIN_SHOP, name: t("Main shop", "Toko utama"), active: true }, ...locations.map((location) => ({ id: location.id, name: location.name, active: location.active }))];

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Transfers", "Transfer stok")} subtitle={t("Move stock between the main shop, branches and warehouses", "Pindahkan stok antara toko utama, cabang, dan gudang")} right={<Link className="secondary-btn px-3 py-2 text-xs" href="/locations">{t("Locations", "Lokasi")}</Link>} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Stock", "Stok")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Transfers", "Transfer stok")}</h2>
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>
          <p className="mb-5 max-w-2xl text-sm leading-6 text-muted">{t("A transfer moves stock from one place to another the moment it is recorded. The total does not change, so profit and the books are not affected. Undo takes it back while the goods are still where they went.", "Transfer memindahkan stok dari satu lokasi ke lokasi lain saat dicatat. Total tidak berubah, jadi laba dan pembukuan tidak terpengaruh. Batalkan untuk mengembalikannya selama barang masih di tujuan.")}</p>

          {locations.length === 0 ? <p className="inset-panel mb-5 p-5 text-sm text-muted">{t("Add a branch or warehouse on the ", "Tambahkan cabang atau gudang di halaman ")}<Link className="font-semibold text-brand-strong hover:underline" href="/locations">{t("Locations", "Lokasi")}</Link>{t(" page first.", " terlebih dahulu.")}</p> : null}

          <div className="space-y-3">
            {transfers.length === 0 ? <p className="inset-panel p-8 text-sm text-muted">{t("No stock moved yet.", "Belum ada stok yang dipindahkan.")}</p> : transfers.map((transfer) => (
              <article className="inset-panel p-4" key={transfer.id}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">{transfer.reference} · {placeName(transfer.fromLocationId)} → {placeName(transfer.toLocationId)}</p>
                    <p className="mt-1 text-xs text-muted">{formatDate(`${transfer.transferredOn}T00:00:00`, { dateStyle: "medium" })}{transfer.note ? ` · ${transfer.note}` : ""}</p>
                  </div>
                  {confirmingUndo === transfer.id ? (
                    <div className="flex gap-1">
                      <button className={`${rowActionClass} bg-brand-strong text-white hover:bg-ink`} disabled={isSaving} onClick={() => void handleUndo(transfer)} type="button">{t("Confirm undo", "Konfirmasi batal")}</button>
                      <button className={`${rowActionClass} text-muted hover:bg-white/70`} onClick={() => setConfirmingUndo(null)} type="button">{t("Cancel", "Batal")}</button>
                    </div>
                  ) : (
                    <button aria-label={t(`Undo ${transfer.reference}`, `Batalkan ${transfer.reference}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setConfirmingUndo(transfer.id)} type="button">{t("Undo", "Batalkan")}</button>
                  )}
                </div>
                <p className="mt-2 text-sm text-ink">{transfer.lines.map((line) => `${line.quantity}× ${line.productName}`).join(", ")}</p>
              </article>
            ))}
          </div>
        </section>

        <form className="surface h-fit p-5 sm:p-6" onSubmit={(event) => void handleSubmit(event)}>
          <h2 className="text-xl font-semibold text-ink">{t("Move stock", "Pindah stok")}</h2>
          <div className="mt-5 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {t("From", "Dari")}
                <select className="input-field" value={form.fromLocationId || MAIN_OPTION} onChange={(event) => { const from = fromOption(event.target.value); setForm({ ...form, fromLocationId: from, toLocationId: form.toLocationId === from ? null : form.toLocationId }); }}>
                  {places.map((place) => <option key={place.id || MAIN_OPTION} value={place.id || MAIN_OPTION}>{place.name}</option>)}
                </select>
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("To", "Ke")}
                <select required className="input-field" value={form.toLocationId === null ? "" : form.toLocationId || MAIN_OPTION} onChange={(event) => setForm({ ...form, toLocationId: fromOption(event.target.value) })}>
                  <option disabled value="">{t("Choose", "Pilih")}</option>
                  {places.filter((place) => place.id !== form.fromLocationId && place.active).map((place) => <option key={place.id || MAIN_OPTION} value={place.id || MAIN_OPTION}>{place.name}</option>)}
                </select>
              </label>
            </div>

            <div className="space-y-3">
              {form.lines.map((line, index) => (
                <div className="rounded-2xl border border-ink/10 bg-white/50 p-3" key={line.key}>
                  <div className="flex items-center gap-2">
                    <select aria-label={t(`Product ${index + 1}`, `Produk ${index + 1}`)} className="field min-w-0 flex-1 px-2 py-1.5 text-sm outline-none" value={line.productId} onChange={(event) => setLine(line.key, { productId: event.target.value })}>
                      <option value="">{t("Choose a product", "Pilih produk")}</option>
                      {products.map((product) => <option key={product.id} value={product.id}>{product.name} · {t(`${stockAt(product.id, product.stock, form.fromLocationId, stockRows)} here`, `ada ${stockAt(product.id, product.stock, form.fromLocationId, stockRows)}`)}</option>)}
                    </select>
                    <input aria-label={t(`How many of product ${index + 1}`, `Jumlah produk ${index + 1}`)} className="field w-20 px-2 py-1.5 text-right text-sm outline-none" max={line.productId ? Math.max(0, available(line.productId)) : undefined} min="1" step="1" type="number" value={line.quantity} onChange={(event) => setLine(line.key, { quantity: event.target.value })} />
                    {form.lines.length > 1 ? <button aria-label={t(`Remove product ${index + 1}`, `Hapus produk ${index + 1}`)} className={`${rowActionClass} text-brand-strong hover:bg-danger-soft`} onClick={() => setForm({ ...form, lines: form.lines.filter((row) => row.key !== line.key) })} type="button">×</button> : null}
                  </div>
                </div>
              ))}
              <button className="secondary-btn w-full py-2 text-sm" onClick={() => setForm({ ...form, lines: [...form.lines, newLine()] })} type="button">{t("Add another product", "Tambah produk lain")}</button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-ink">
                {t("Day", "Tanggal")}
                <input className="input-field" type="date" value={form.transferredOn} onChange={(event) => setForm({ ...form, transferredOn: event.target.value })} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                {t("Note", "Catatan")}
                <input className="input-field" placeholder={t("optional", "opsional")} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />
              </label>
            </div>
          </div>
          <button className="primary-btn mt-6 w-full py-4" disabled={isSaving || locations.length === 0} type="submit">{t("Move stock", "Pindahkan stok")}</button>
        </form>
      </div>
    </main>
  );
}
