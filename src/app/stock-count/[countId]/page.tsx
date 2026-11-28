"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useCallback, useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { getLocations, getLocationStock } from "@/lib/locations/repository";
import { getMaterials } from "@/lib/materials/repository";
import { completeStockCount, countSummary, deleteStockCount, getStockCount, lineDifference, lineKey, liveStockAt, saveStockCount, type LiveStock, type StockCount, type StockCountLine } from "@/lib/stock-counts/repository";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

type Show = "all" | "not_counted" | "differences";

/** What is typed in a count box, as a number, or null when it is empty. */
const parseCount = (value: string | undefined) => (value === undefined || value.trim() === "" ? null : Number(value));

export default function StockCountSheetPage({ params }: { params: Promise<{ countId: string }> }) {
  const { countId } = use(params);
  const router = useRouter();
  const { formatMoney, formatDate, locale, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [count, setCount] = useState<StockCount | null>(null);
  const [live, setLive] = useState<LiveStock>(new Map());
  // The name of the branch or warehouse counted; "" for the main shop.
  const [placeName, setPlaceName] = useState("");
  // What is typed in each count box, by line id. Saved only when "Save counts" or "Finish" is pressed.
  const [entries, setEntries] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [status, setStatus] = useState<Text>(text("Loading the count...", "Memuat opname..."));
  const [notice, setNotice] = useState<Text | null>(null);
  const [confirming, setConfirming] = useState<"finish" | "delete" | null>(null);
  const [isWorking, setIsWorking] = useState(false);

  const load = useCallback(async () => {
    try {
      const [currentRole, row, catalog, materials, locationRows, stockRows] = await Promise.all([getCurrentUserRole(), getStockCount(countId), refreshCatalog(), getMaterials(), getLocations(), getLocationStock()]);
      setRole(currentRole);
      setCount(row);
      // While counting, each line is compared with the stock at the place being counted.
      setLive(liveStockAt(catalog, materials, row?.locationId ?? "", stockRows));
      setPlaceName(row?.locationId ? locationRows.find((location) => location.id === row.locationId)?.name ?? "" : "");
      setEntries(Object.fromEntries((row?.lines ?? []).map((line) => [line.id, line.counted === null ? "" : String(line.counted)])));
      setStatus(row ? text("") : text("This stock count was not found.", "Stok opname tidak ditemukan."));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load the count.", "Gagal memuat opname."));
    }
  }, [countId]);

  useEffect(() => {
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
  }, [load]);

  const open = count?.status === "counting";
  // The count as it would be saved now, with what is typed in the boxes.
  const typed = useMemo<StockCount | null>(() => (count && open ? { ...count, lines: count.lines.map((line) => ({ ...line, counted: parseCount(entries[line.id]) })) } : count), [count, entries, open]);
  const changed = useMemo(() => (count && open ? count.lines.filter((line) => parseCount(entries[line.id]) !== line.counted) : []), [count, entries, open]);
  const unsaved = changed.length > 0;

  // Warn before leaving with counts that are not saved.
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const canManage = role === "owner" || role === "manager";
  const nav = <AppNav right={<Link className="nav-link" href="/stock-count">← {t("All stock counts", "Semua opname")}</Link>} subtitle={count ? `${placeName || t("Main shop", "Toko utama")} · ${open ? t(`Started ${formatDate(count.createdAt)}`, `Dimulai ${formatDate(count.createdAt)}`) : t(`Finished ${formatDate(count.completedAt ?? count.createdAt)}`, `Selesai ${formatDate(count.completedAt ?? count.createdAt)}`)}` : undefined} title={count?.name ?? t("Stock count", "Stok opname")} />;

  if (!count || !typed || !canManage) {
    const message = role !== null && !canManage ? t("Stock counts are for managers and owners.", "Stok opname hanya untuk manajer dan pemilik.") : tx(status);
    return <main className="min-h-full min-w-0 flex-1 text-ink">{nav}<div className="mx-auto max-w-2xl p-6 sm:p-10"><p className="text-sm text-muted">{message}</p></div></main>;
  }

  const summary = countSummary(typed, live);
  const quantity = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 3 });

  // Products need whole numbers; a count box that is not a usable number blocks saving.
  const invalid = count.lines.filter((line) => {
    const value = parseCount(entries[line.id]);
    return value !== null && (!Number.isFinite(value) || value < 0 || (line.itemKind === "product" && !Number.isInteger(value)));
  });

  async function save() {
    if (!count) return false;
    if (invalid.length > 0) {
      setNotice(text(`Check the count for ${invalid[0].itemName}: zero or more, and whole numbers for products.`, `Periksa jumlah ${invalid[0].itemName}: nol atau lebih, dan bilangan bulat untuk produk.`));
      return false;
    }
    if (changed.length > 0) await saveStockCount(count.id, changed.map((line) => ({ lineId: line.id, counted: parseCount(entries[line.id]) })));
    return true;
  }

  async function run(working: Text, action: () => Promise<boolean | void>, done: Text) {
    setIsWorking(true);
    setNotice(working);
    try {
      if ((await action()) === false) return;
      setConfirming(null);
      await load();
      setNotice(done);
    } catch (error) {
      setNotice(error instanceof Error ? text(error.message) : text("Something went wrong.", "Terjadi kesalahan."));
    } finally {
      setIsWorking(false);
    }
  }

  async function handleDelete() {
    if (!count) return;
    setIsWorking(true);
    try {
      await deleteStockCount(count.id);
      router.push("/stock-count");
    } catch (error) {
      setNotice(error instanceof Error ? text(error.message) : text("Could not delete.", "Gagal menghapus."));
      setIsWorking(false);
    }
  }

  const query = search.trim().toLowerCase();
  const visible = typed.lines.filter((line) => {
    if (query && !line.itemName.toLowerCase().includes(query)) return false;
    if (show === "not_counted") return line.counted === null;
    if (show === "differences") return Boolean(lineDifference(line, live)?.quantity);
    return true;
  });
  const groups: Array<{ kind: StockCountLine["itemKind"]; title: string; lines: StockCountLine[] }> = [
    { kind: "product", title: t("Products", "Produk"), lines: visible.filter((line) => line.itemKind === "product") },
    { kind: "material", title: t("Materials", "Bahan baku"), lines: visible.filter((line) => line.itemKind === "material") },
  ];
  const willChange = typed.lines.filter((line) => Boolean(lineDifference(line, live)?.quantity)).length;

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      {nav}
      <div className="mx-auto max-w-5xl space-y-4 p-6 sm:p-10">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="surface p-4"><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{t("Counted", "Dihitung")}</p><p className="mt-1 text-2xl font-semibold">{summary.counted} / {summary.total}</p></div>
          <div className="surface p-4"><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{t("Differences", "Selisih")}</p><p className={`mt-1 text-2xl font-semibold ${summary.differences > 0 ? "text-brand-strong" : ""}`}>{summary.differences}</p></div>
          <div className="surface p-4"><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{t("Missing, at cost", "Kurang, nilai HPP")}</p><p className={`mt-1 text-2xl font-semibold ${summary.loss > 0 ? "text-brand-strong" : ""}`}>{formatMoney(summary.loss)}</p></div>
          <div className="surface p-4"><p className="text-[11px] font-bold uppercase tracking-[0.14em] text-subtle">{t("Extra, at cost", "Lebih, nilai HPP")}</p><p className={`mt-1 text-2xl font-semibold ${summary.gain > 0 ? "text-success" : ""}`}>{formatMoney(summary.gain)}</p></div>
        </div>

        <section className="surface p-5 sm:p-6">
          <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3">
            <div aria-label={t("Show", "Tampilkan")} className="segmented flex text-sm" role="group">
              <button aria-pressed={show === "all"} className="px-3 py-2" onClick={() => setShow("all")} type="button">{t("All", "Semua")}</button>
              <button aria-pressed={show === "not_counted"} className="px-3 py-2" onClick={() => setShow("not_counted")} type="button">{t("Not counted", "Belum dihitung")}</button>
              <button aria-pressed={show === "differences"} className="px-3 py-2" onClick={() => setShow("differences")} type="button">{t("Differences", "Selisih")}</button>
            </div>
            <label className="sr-only" htmlFor="count-search">{t("Find an item", "Cari barang")}</label>
            <input className="field w-56 px-3 py-2 text-sm outline-none" id="count-search" placeholder={t("Find an item", "Cari barang")} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>

          {open ? <p className="no-print mb-4 text-xs leading-5 text-muted">{t("Type what you find on the shelf. \"Same\" copies the system stock when the shelf matches. Items left empty keep their stock. Differences compare with the stock right now.", "Isi jumlah yang ada di rak. \"Sama\" menyalin stok sistem jika cocok. Barang yang dikosongkan tidak diubah. Selisih dibanding stok saat ini.")}</p> : null}

          {groups.map((group) => group.lines.length === 0 ? null : (
            <div className="mb-6 last:mb-0" key={group.kind}>
              <h2 className="mb-2 text-sm font-bold uppercase tracking-[0.16em] text-subtle">{group.title}</h2>
              <div className="inset-panel overflow-x-auto">
                <table className="w-full min-w-[620px] text-sm">
                  <thead>
                    <tr className="border-b border-ink/10 bg-white/40 text-left text-[11px] font-bold uppercase tracking-[0.14em] text-muted">
                      <th className="px-4 py-3" scope="col">{t("Item", "Barang")}</th>
                      <th className="px-3 py-3 text-right" scope="col">{open ? t("In system now", "Stok sistem") : t("In system", "Stok sistem")}</th>
                      <th className="px-3 py-3" scope="col">{t("Counted", "Hasil hitung")}</th>
                      <th className="px-3 py-3 text-right" scope="col">{t("Difference", "Selisih")}</th>
                      <th className="px-4 py-3 text-right" scope="col">{t("Value", "Nilai")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.lines.map((line) => {
                      const difference = lineDifference(line, live);
                      const system = line.systemQty ?? live.get(lineKey(line))?.stock;
                      const gone = !line.itemId;
                      return (
                        <tr className="border-b border-ink/10 last:border-0" key={line.id}>
                          <td className="px-4 py-2.5">
                            <p className="font-semibold">{line.itemName}</p>
                            <p className="text-xs text-muted">{gone ? t("Deleted since", "Sudah dihapus") : line.unit}</p>
                          </td>
                          <td className="px-3 py-2.5 text-right text-muted">{system === undefined ? "—" : quantity(system)}</td>
                          <td className="px-3 py-2.5">
                            {open ? (
                              <div className="flex items-center gap-1.5">
                                <label className="sr-only" htmlFor={`count-${line.id}`}>{t(`Counted ${line.itemName}`, `Hasil hitung ${line.itemName}`)}</label>
                                <input className="field w-24 px-2 py-1.5 text-sm outline-none" disabled={gone} id={`count-${line.id}`} inputMode={line.itemKind === "product" ? "numeric" : "decimal"} min="0" step={line.itemKind === "product" ? "1" : "any"} type="number" value={entries[line.id] ?? ""} onChange={(event) => setEntries({ ...entries, [line.id]: event.target.value })} />
                                {system !== undefined && !gone ? <button aria-label={t(`Same as the system for ${line.itemName}: ${quantity(system)}`, `Sama dengan sistem untuk ${line.itemName}: ${quantity(system)}`)} className="no-print rounded-lg px-2 py-1 text-xs font-semibold text-muted transition hover:bg-white/70 hover:text-ink" onClick={() => setEntries({ ...entries, [line.id]: String(system) })} type="button">{t("Same", "Sama")}</button> : null}
                              </div>
                            ) : <span>{line.counted === null ? <span className="text-muted">{t("not counted", "tidak dihitung")}</span> : quantity(line.counted)}</span>}
                          </td>
                          <td className={`px-3 py-2.5 text-right font-semibold ${!difference || difference.quantity === 0 ? "text-muted" : difference.quantity > 0 ? "text-success" : "text-brand-strong"}`}>{!difference ? "" : difference.quantity === 0 ? "0" : `${difference.quantity > 0 ? "+" : "−"}${quantity(Math.abs(difference.quantity))}`}</td>
                          <td className={`px-4 py-2.5 text-right ${!difference || difference.value === 0 ? "text-muted" : difference.value > 0 ? "text-success" : "text-brand-strong"}`}>{!difference || difference.quantity === 0 ? "" : `${difference.value > 0 ? "+" : "−"}${formatMoney(Math.abs(difference.value))}`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
          {visible.length === 0 ? <p className="inset-panel p-6 text-sm text-muted">{t("Nothing to show with this filter.", "Tidak ada yang cocok dengan filter ini.")}</p> : null}
        </section>

        <div className="no-print surface space-y-3 p-4">
          {open ? (
            <div className="flex flex-wrap items-center gap-2">
              <button className="primary-btn px-4 py-2.5 text-sm" disabled={isWorking || summary.counted === 0} onClick={() => setConfirming("finish")} type="button">{t("Finish count", "Selesaikan opname")}</button>
              <button className="secondary-btn px-4 py-2.5 text-sm" disabled={isWorking || !unsaved} onClick={() => void run(text("Saving counts...", "Menyimpan hasil hitung..."), save, text("Counts saved", "Hasil hitung tersimpan"))} type="button">{t("Save counts", "Simpan hasil hitung")}</button>
              <button className="secondary-btn px-4 py-2.5 text-sm" onClick={() => window.print()} type="button">{t("Print sheet", "Cetak lembar")}</button>
              <button className="rounded-xl px-4 py-2.5 text-sm font-semibold text-brand-strong transition hover:bg-danger-soft" disabled={isWorking} onClick={() => setConfirming("delete")} type="button">{t("Delete count", "Hapus opname")}</button>
              {unsaved ? <span className="text-xs font-semibold text-brand-strong">{t(`${changed.length} not saved yet`, `${changed.length} belum disimpan`)}</span> : null}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button className="secondary-btn px-4 py-2.5 text-sm" onClick={() => window.print()} type="button">{t("Print", "Cetak")}</button>
              <Link className="secondary-btn px-4 py-2.5 text-sm" href="/inventory">{t("See stock movements", "Lihat pergerakan stok")}</Link>
              <span className="text-xs text-muted">{t("Finished: stock was set to the counts, and each difference is in the stock log as \"Stock take\".", "Selesai: stok sudah disesuaikan, dan setiap selisih tercatat di log stok sebagai \"Stok opname\".")}</span>
            </div>
          )}

          {confirming === "finish" ? (
            <div className="rounded-2xl border border-danger-line bg-danger-soft p-4 text-sm">
              <p className="text-ink">{t(
                `Finish "${count.name}"? ${summary.counted} counted items get the stock you counted (${willChange} change, worth −${formatMoney(summary.loss)} / +${formatMoney(summary.gain)} at cost). Items left empty keep their stock. This cannot be undone.`,
                `Selesaikan "${count.name}"? ${summary.counted} barang yang dihitung mendapat stok sesuai hitungan (${willChange} berubah, senilai −${formatMoney(summary.loss)} / +${formatMoney(summary.gain)} HPP). Barang yang kosong tidak diubah. Tidak bisa dibatalkan.`,
              )}</p>
              <div className="mt-3 flex gap-2">
                <button className="primary-btn px-4 py-2 text-sm" disabled={isWorking} onClick={() => void run(text("Finishing...", "Menyelesaikan..."), async () => { if (!(await save())) return false; await completeStockCount(count.id); }, text("Finished. Stock now matches your count.", "Selesai. Stok sekarang sesuai hitungan."))} type="button">{t("Finish count", "Selesaikan opname")}</button>
                <button className="secondary-btn px-4 py-2 text-sm" onClick={() => setConfirming(null)} type="button">{t("Cancel", "Batal")}</button>
              </div>
            </div>
          ) : null}

          {confirming === "delete" ? (
            <div className="rounded-2xl border border-danger-line bg-danger-soft p-4 text-sm">
              <p className="text-ink">{t(`Delete "${count.name}" and everything typed in it? Stock is not changed.`, `Hapus "${count.name}" beserta isinya? Stok tidak berubah.`)}</p>
              <div className="mt-3 flex gap-2">
                <button className="rounded-xl bg-brand-strong px-4 py-2 text-sm font-semibold text-white transition hover:bg-ink" disabled={isWorking} onClick={() => void handleDelete()} type="button">{t("Delete count", "Hapus opname")}</button>
                <button className="secondary-btn px-4 py-2 text-sm" onClick={() => setConfirming(null)} type="button">{t("Cancel", "Batal")}</button>
              </div>
            </div>
          ) : null}

          {notice ? <p aria-live="polite" className="text-sm text-muted">{tx(notice)}</p> : null}
        </div>
      </div>
    </main>
  );
}
