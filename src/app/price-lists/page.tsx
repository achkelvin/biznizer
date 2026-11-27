"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { text, useLocale, type Text } from "@/lib/locale";
import { createPriceLevel, deletePriceLevel, getPriceLevels, renamePriceLevel, saveLevelPrices, type PriceLevel } from "@/lib/price-lists/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";
import { getTiers, type CustomerTier } from "@/lib/tiers/repository";

/** "1 price", "2 prices". Indonesian nouns do not change. */
const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

export default function PriceListsPage() {
  const { currency, formatMoney, convertInput, parseInput, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [levels, setLevels] = useState<PriceLevel[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [tiers, setTiers] = useState<CustomerTier[]>([]);
  const [selectedId, setSelectedId] = useState("");
  // What is typed in each price box for the selected list, by product id. "" means the normal price.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [bulkPct, setBulkPct] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [status, setStatus] = useState<Text>(text("Loading price lists...", "Memuat daftar harga..."));

  // A stored amount (rupiah) as the text in a money box, in the chosen currency.
  const money = (value: number) => String(Number(convertInput(value).toFixed(currency === "IDR" ? 0 : 2)));
  // Loading fills the boxes once; it must not start again when the exchange rate arrives.
  const toInput = useRef(money);
  useEffect(() => {
    toInput.current = money;
  });

  const selectedRef = useRef("");
  useEffect(() => {
    selectedRef.current = selectedId;
  });

  const fillDrafts = useCallback((level: PriceLevel | undefined) => {
    setDrafts(level ? Object.fromEntries(Object.entries(level.prices).map(([productId, price]) => [productId, toInput.current(price)])) : {});
  }, []);

  const load = useCallback(async (message?: Text, select?: string) => {
    try {
      const [currentRole, levelRows, catalog, tierRows] = await Promise.all([getCurrentUserRole(), getPriceLevels(), refreshCatalog(), getTiers()]);
      setRole(currentRole);
      setLevels(levelRows);
      setProducts(catalog);
      setTiers(tierRows);
      // Stay on the list that was open, unless asked to open another or it is gone.
      const current = selectedRef.current;
      const next = select ?? (levelRows.some((level) => level.id === current) ? current : levelRows[0]?.id ?? "");
      setSelectedId(next);
      fillDrafts(levelRows.find((level) => level.id === next));
      setStatus(message ?? text(count(levelRows.length, "price list", "price lists"), `${levelRows.length} daftar harga`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load price lists.", "Gagal memuat daftar harga."));
    } finally {
      setRoleLoaded(true);
    }
  }, [fillDrafts]);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const selected = levels.find((level) => level.id === selectedId);

  // Products whose box differs from what is saved on the list.
  const changes = useMemo(() => {
    if (!selected) return [];
    const toRupiah = (value: string) => (value.trim() === "" ? null : Math.round(parseInput(value)));
    return products
      .map((product) => ({ productId: product.id, price: toRupiah(drafts[product.id] ?? "") }))
      .filter((entry) => entry.price !== (selected.prices[entry.productId] ?? null));
  }, [drafts, products, selected, parseInput]);

  const toRupiah = (value: string) => (value.trim() === "" ? null : Math.round(parseInput(value)));

  async function run(working: Text, done: Text, action: () => Promise<string | void>) {
    setIsSaving(true);
    setStatus(working);
    try {
      const id = await action();
      await load(done, typeof id === "string" ? id : undefined);
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Something went wrong.", "Terjadi kesalahan."));
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  function choose(levelId: string) {
    if (changes.length > 0) {
      setStatus(text("Save or undo the price changes first.", "Simpan atau batalkan perubahan harga dulu."));
      return;
    }
    setSelectedId(levelId);
    setRenaming(null);
    setConfirmingDelete(false);
    fillDrafts(levels.find((level) => level.id === levelId));
  }

  async function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (changes.length > 0) {
      setStatus(text("Save or undo the price changes first.", "Simpan atau batalkan perubahan harga dulu."));
      return;
    }
    const name = newName.trim();
    if (await run(text("Adding price list...", "Menambah daftar harga..."), text(`${name} added. Type its prices below.`, `${name} ditambahkan. Isi harganya di bawah.`), () => createPriceLevel(name))) setNewName("");
  }

  async function handleRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || renaming === null) return;
    const name = renaming.trim();
    if (await run(text("Renaming...", "Mengganti nama..."), text(`Renamed to ${name}`, `Nama diganti menjadi ${name}`), () => renamePriceLevel(selected.id, name))) setRenaming(null);
  }

  async function handleDelete() {
    if (!selected) return;
    setConfirmingDelete(false);
    await run(text("Deleting price list...", "Menghapus daftar harga..."), text(`${selected.name} deleted`, `${selected.name} dihapus`), async () => {
      await deletePriceLevel(selected.id);
      setDrafts({});
    });
  }

  async function handleSave() {
    if (!selected || changes.length === 0) return;
    await run(text("Saving prices...", "Menyimpan harga..."), text(`${count(changes.length, "price", "prices")} saved on ${selected.name}`, `${changes.length} harga tersimpan di ${selected.name}`), () => saveLevelPrices(selected.id, changes));
  }

  /** Fills every box with the normal price minus a percentage, rounded to the nearest Rp 1.000. */
  function fillFromNormal() {
    const pct = Number(bulkPct);
    if (bulkPct.trim() === "" || !(pct >= 0 && pct < 100)) {
      setStatus(text("Enter a percentage from 0 to 99.", "Isi persentase 0 sampai 99."));
      return;
    }
    setDrafts(Object.fromEntries(products.map((product) => [product.id, money(Math.round((product.price * (100 - pct)) / 100 / 1000) * 1000)])));
    setStatus(text("Filled in. Check the prices, then save.", "Sudah diisi. Periksa harganya, lalu simpan."));
  }

  const canEdit = role === "owner" || role === "manager";
  if (!canEdit) {
    return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Price lists", "Daftar harga")} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Price lists are set up by managers and owners.", "Daftar harga diatur oleh manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}</div></main>;
  }

  const usedBy = (levelId: string) => tiers.filter((tier) => tier.priceLevelId === levelId).map((tier) => tier.name);

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Price lists", "Daftar harga")} subtitle={t("Other prices for the same products, like reseller prices", "Harga lain untuk produk yang sama, seperti harga reseller")} />

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 sm:p-10 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section className="surface min-w-0 p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t("Price list", "Daftar harga")}</p>
              <h2 className="mt-1 text-3xl font-semibold tracking-tight">{selected?.name ?? t("No price list yet", "Belum ada daftar harga")}</h2>
              {selected ? <p className="mt-1 text-xs text-muted">{usedBy(selected.id).length > 0 ? t(`Used by the ${usedBy(selected.id).join(", ")} tier`, `Dipakai tier ${usedBy(selected.id).join(", ")}`) : t("Not used by any tier yet. It can still be picked by hand at the POS.", "Belum dipakai tier mana pun. Tetap bisa dipilih manual di kasir.")}</p> : null}
            </div>
            <span aria-live="polite" className="pill bg-brand-soft text-brand-strong">{tx(status)}</span>
          </div>

          {!selected ? (
            <p className="inset-panel p-6 text-sm leading-6 text-muted">{t("A price list gives products a second price, for example for resellers or for a marketplace. Add one on the right, type its prices, then give it to a customer tier or pick it at the POS.", "Daftar harga memberi produk harga kedua, misalnya untuk reseller atau marketplace. Tambahkan di kanan, isi harganya, lalu berikan ke tier pelanggan atau pilih di kasir.")}</p>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-end gap-2 text-sm">
                <label className="text-xs font-semibold text-ink">
                  {t("Normal price minus", "Harga normal dikurangi")} (%)
                  <input className="field mt-1 block w-24 px-2 py-1.5 text-sm outline-none" max="99" min="0" placeholder="25" step="1" type="number" value={bulkPct} onChange={(event) => setBulkPct(event.target.value)} />
                </label>
                <button className="secondary-btn px-3 py-2 text-xs" onClick={fillFromNormal} type="button">{t("Fill in every product", "Isi semua produk")}</button>
                <button className="rounded-lg px-3 py-2 text-xs font-semibold text-muted transition hover:bg-white/70" onClick={() => setDrafts({})} type="button">{t("Clear every box", "Kosongkan semua")}</button>
              </div>

              <div className="inset-panel overflow-x-auto">
                <table className="w-full min-w-[620px] text-sm">
                  <thead>
                    <tr className="border-b border-ink/10 bg-white/40 text-left text-[11px] font-bold uppercase tracking-[0.14em] text-muted">
                      <th className="px-4 py-3" scope="col">{t("Product", "Produk")}</th>
                      <th className="px-3 py-3 text-right" scope="col">{t("Cost (HPP)", "HPP")}</th>
                      <th className="px-3 py-3 text-right" scope="col">{t("Normal price", "Harga normal")}</th>
                      <th className="px-3 py-3" scope="col">{selected.name} ({currency})</th>
                      <th className="px-4 py-3 text-right" scope="col">{t("Margin", "Margin")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {products.length === 0 ? <tr><td className="px-4 py-6 text-muted" colSpan={5}>{t("No products in the catalog yet.", "Belum ada produk di katalog.")}</td></tr> : products.map((product) => {
                      const draft = drafts[product.id] ?? "";
                      const listPrice = toRupiah(draft);
                      const price = listPrice ?? product.price;
                      const cost = product.cost ?? 0;
                      const margin = price > 0 ? Math.round(((price - cost) / price) * 100) : null;
                      return (
                        <tr className="border-b border-ink/10 last:border-0" key={product.id}>
                          <td className="px-4 py-2.5"><p className="font-semibold">{product.name}</p><p className="text-xs text-muted">{product.sku}</p></td>
                          <td className="px-3 py-2.5 text-right text-muted">{formatMoney(cost)}</td>
                          <td className="px-3 py-2.5 text-right text-muted">{formatMoney(product.price)}</td>
                          <td className="px-3 py-2.5">
                            <label className="sr-only" htmlFor={`price-${product.id}`}>{t(`${selected.name} price for ${product.name}`, `Harga ${selected.name} untuk ${product.name}`)}</label>
                            <input className="field w-32 px-2 py-1.5 text-sm outline-none" id={`price-${product.id}`} min="0" placeholder={money(product.price)} step="any" type="number" value={draft} onChange={(event) => setDrafts({ ...drafts, [product.id]: event.target.value })} />
                            {listPrice === null ? <span className="ml-2 text-xs text-muted">{t("normal", "normal")}</span> : null}
                          </td>
                          <td className={`px-4 py-2.5 text-right font-semibold ${margin !== null && margin < 0 ? "text-brand-strong" : margin !== null && margin < 20 ? "text-gold" : "text-success"}`}>{margin === null ? "—" : `${margin}%`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button className="primary-btn px-5 py-2.5 text-sm" disabled={isSaving || changes.length === 0} onClick={() => void handleSave()} type="button">{t("Save prices", "Simpan harga")}</button>
                <button className="secondary-btn px-4 py-2.5 text-sm" disabled={changes.length === 0} onClick={() => fillDrafts(selected)} type="button">{t("Undo changes", "Batalkan perubahan")}</button>
                {changes.length > 0 ? <span className="text-xs font-semibold text-brand-strong">{t(`${changes.length} not saved yet`, `${changes.length} belum disimpan`)}</span> : null}
              </div>
              <p className="mt-3 text-xs leading-5 text-muted">{t("Leave a box empty to sell that product at its normal price on this list. Past sales keep the price they were sold at.", "Kosongkan kotak agar produk itu tetap harga normal di daftar ini. Penjualan lama tetap memakai harga saat terjual.")}</p>
            </>
          )}
        </section>

        <aside className="space-y-6 xl:sticky xl:top-24 xl:h-fit">
          <div className="surface p-5 sm:p-6">
            <h2 className="text-xl font-semibold text-ink">{t("Price lists", "Daftar harga")}</h2>
            <div className="mt-4 space-y-1.5">
              {levels.length === 0 ? <p className="text-sm text-muted">{t("None yet.", "Belum ada.")}</p> : levels.map((level) => (
                <button aria-pressed={level.id === selectedId} className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm transition ${level.id === selectedId ? "bg-ink text-on-dark" : "hover:bg-white/70"}`} key={level.id} onClick={() => choose(level.id)} type="button">
                  <span className="font-semibold">{level.name}</span>
                  <span className={`text-xs ${level.id === selectedId ? "text-on-dark-muted" : "text-muted"}`}>{t(count(Object.keys(level.prices).length, "price", "prices"), `${Object.keys(level.prices).length} harga`)}</span>
                </button>
              ))}
            </div>

            {selected ? (
              <div className="mt-4 border-t border-ink/10 pt-4">
                {renaming !== null ? (
                  <form className="flex gap-2" onSubmit={(event) => void handleRename(event)}>
                    <label className="sr-only" htmlFor="rename-level">{t("New name", "Nama baru")}</label>
                    <input autoFocus className="field min-w-0 flex-1 px-3 py-2 text-sm outline-none" id="rename-level" required value={renaming} onChange={(event) => setRenaming(event.target.value)} />
                    <button className="primary-btn px-3 py-2 text-xs" disabled={isSaving} type="submit">{t("Save", "Simpan")}</button>
                    <button className="secondary-btn px-3 py-2 text-xs" onClick={() => setRenaming(null)} type="button">{t("Cancel", "Batal")}</button>
                  </form>
                ) : confirmingDelete ? (
                  <div className="rounded-2xl border border-danger-line bg-danger-soft p-3 text-sm">
                    <p>{t(`Delete ${selected.name} and its prices? Tiers using it go back to normal prices. Past sales are not changed.`, `Hapus ${selected.name} beserta harganya? Tier yang memakainya kembali ke harga normal. Penjualan lama tidak berubah.`)}</p>
                    <div className="mt-2 flex gap-2">
                      <button className="rounded-xl bg-brand-strong px-3 py-2 text-xs font-semibold text-white transition hover:bg-ink" disabled={isSaving} onClick={() => void handleDelete()} type="button">{t("Delete", "Hapus")}</button>
                      <button className="secondary-btn px-3 py-2 text-xs" onClick={() => setConfirmingDelete(false)} type="button">{t("Cancel", "Batal")}</button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <button className="secondary-btn px-3 py-2 text-xs" onClick={() => setRenaming(selected.name)} type="button">{t(`Rename ${selected.name}`, `Ganti nama ${selected.name}`)}</button>
                    <button className="rounded-lg px-3 py-2 text-xs font-semibold text-brand-strong transition hover:bg-danger-soft" onClick={() => setConfirmingDelete(true)} type="button">{t("Delete", "Hapus")}</button>
                  </div>
                )}
              </div>
            ) : null}
          </div>

          <form className="surface p-5 sm:p-6" onSubmit={(event) => void handleAdd(event)}>
            <h2 className="text-xl font-semibold text-ink">{t("New price list", "Daftar harga baru")}</h2>
            <label className="mt-4 block text-sm font-semibold text-ink">
              {t("Name", "Nama")}
              <input className="input-field" placeholder={t("e.g. Reseller", "mis. Reseller")} required value={newName} onChange={(event) => setNewName(event.target.value)} />
            </label>
            <button className="primary-btn mt-4 w-full py-3" disabled={isSaving} type="submit">{t("Add price list", "Tambah daftar harga")}</button>
          </form>
        </aside>
      </div>
    </main>
  );
}
