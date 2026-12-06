"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import type { CatalogProduct } from "@/lib/catalog/types";
import { expenseCategoryLabels, getExpensesInRange, type Expense } from "@/lib/expenses/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { getLocations, type Location } from "@/lib/locations/repository";
import { getProductionBatches, type ProductionBatch } from "@/lib/production/repository";
import { downloadCsv } from "@/lib/reports/csv";
import { addDays, buildProfitAndLoss, buildSalesReport, localDateKey, startOfLocalDay } from "@/lib/reports/summary";
import { getSalesInRange, type SaleDetail } from "@/lib/sales/history";
import { getReturnsInRange, type SaleReturn } from "@/lib/sales/returns";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const LOW_STOCK_AT = 5;

type Preset = "today" | "7d" | "30d" | "month" | "custom";
const presets: Array<{ id: Preset; label: Text }> = [
  { id: "today", label: text("Today", "Hari ini") },
  { id: "7d", label: text("7 days", "7 hari") },
  { id: "30d", label: text("30 days", "30 hari") },
  { id: "month", label: text("This month", "Bulan ini") },
  { id: "custom", label: text("Custom", "Pilih tanggal") },
];

/** The first and last day (YYYY-MM-DD) a preset covers, counted back from today. */
function presetRange(preset: Exclude<Preset, "custom">, today: string) {
  if (preset === "today") return { from: today, to: today };
  if (preset === "7d") return { from: addDays(today, -6), to: today };
  if (preset === "30d") return { from: addDays(today, -29), to: today };
  return { from: `${today.slice(0, 8)}01`, to: today };
}

function ReportSection({ title, note, onExport, children }: { title: string; note?: string; onExport?: () => void; children: ReactNode }) {
  const { t } = useLocale();
  return (
    <section className="surface p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">{title}</h3>
          {note ? <p className="mt-1 text-sm text-muted">{note}</p> : null}
        </div>
        {onExport ? <button className="secondary-btn no-print px-3 py-2 text-xs" onClick={onExport} type="button">{t("Export CSV", "Ekspor CSV")}</button> : null}
      </div>
      {children}
    </section>
  );
}

const headClass = "border-b border-ink/10 bg-white/40 text-[11px] font-bold uppercase tracking-[0.14em] text-muted";
const cellClass = "px-4 py-3";

export default function ReportsPage() {
  const { currency, formatMoney, convertInput, formatDate, paymentLabel, t, tx } = useLocale();
  const [role, setRole] = useState<StoreRole | null>(null);
  const [roleLoaded, setRoleLoaded] = useState(false);
  // Today's date is read after the page appears, so the server and browser never disagree about it.
  const [today, setToday] = useState<string | null>(null);
  const [preset, setPreset] = useState<Preset>("7d");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [sales, setSales] = useState<SaleDetail[]>([]);
  const [saleReturns, setSaleReturns] = useState<SaleReturn[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [batches, setBatches] = useState<ProductionBatch[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [status, setStatus] = useState<Text>(text("Loading report...", "Memuat laporan..."));
  const [locations, setLocations] = useState<Location[]>([]);
  // "all", "main" (the main shop) or a branch id.
  const [place, setPlace] = useState("all");

  const canView = role === "owner" || role === "manager";
  const formatDay = (dateKey: string) => formatDate(startOfLocalDay(dateKey), { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  // Stock states are kept as English keys; these give the words shown on screen and in exports.
  const stateLabel = (state: string) => (state === "Out of stock" ? t("Out of stock", "Stok habis") : state === "Low" ? t("Low", "Menipis") : t("Healthy", "Aman"));
  const batchStatusLabel = (status: string) => (status === "planned" ? t("Planned", "Direncanakan") : status === "completed" ? t("Completed", "Selesai") : t("Cancelled", "Dibatalkan"));

  const range = useMemo(() => {
    if (!today) return null;
    if (preset !== "custom") return presetRange(preset, today);
    if (!custom.from || !custom.to || custom.from > custom.to) return null;
    return custom;
  }, [custom, preset, today]);

  useEffect(() => {
    const task = window.setTimeout(() => {
      const now = localDateKey(new Date());
      setToday(now);
      setCustom({ from: addDays(now, -6), to: now });
      void getCurrentUserRole().then(setRole).catch(() => setRole(null)).finally(() => setRoleLoaded(true));
    }, 0);
    return () => window.clearTimeout(task);
  }, []);

  useEffect(() => {
    if (!range || !canView) return;
    let active = true;
    const task = window.setTimeout(() => {
      setStatus(text("Loading report...", "Memuat laporan..."));
      // The range ends at midnight after the last day, so that whole day is included.
      Promise.all([getSalesInRange(startOfLocalDay(range.from), startOfLocalDay(addDays(range.to, 1))), refreshCatalog(), getProductionBatches(), getExpensesInRange(range.from, range.to), getLocations(), getReturnsInRange(startOfLocalDay(range.from), startOfLocalDay(addDays(range.to, 1)))])
        .then(([saleRows, catalog, batchRows, expenseRows, locationRows, returnRows]) => {
          if (!active) return;
          setSales(saleRows);
          setSaleReturns(returnRows);
          setLocations(locationRows);
          setProducts(catalog);
          setBatches(batchRows);
          setExpenses(expenseRows);
          const returnNote = returnRows.length > 0 ? text(` and ${returnRows.length} ${returnRows.length === 1 ? "return" : "returns"}`, ` dan ${returnRows.length} retur`) : text("", "");
          setStatus(text(`${saleRows.length} sales${returnNote.en} in this period`, `${saleRows.length} penjualan${returnNote.id} pada periode ini`));
        })
        .catch((error: unknown) => { if (active) setStatus(error instanceof Error ? text(error.message) : text("Could not load the report.", "Gagal memuat laporan.")); });
    }, 0);
    return () => { active = false; window.clearTimeout(task); };
  }, [canView, range]);

  // One location's sales, or all of them. Expenses belong to the whole business, so only "all" counts them.
  const shownSales = useMemo(() => (place === "all" ? sales : sales.filter((sale) => (sale.locationId ?? "main") === place)), [place, sales]);
  // A return counts at the shop the goods were sold from.
  const shownReturns = useMemo(() => (place === "all" ? saleReturns : saleReturns.filter((row) => (row.locationId ?? "main") === place)), [place, saleReturns]);
  const report = useMemo(() => (range ? buildSalesReport(shownSales, range.from, range.to, shownReturns) : null), [range, shownReturns, shownSales]);
  const pnl = useMemo(() => (report ? buildProfitAndLoss(report, place === "all" ? expenses : []) : null), [expenses, place, report]);
  const placeName = (id: string | null | undefined) => (id ? locations.find((location) => location.id === id)?.name ?? t("Deleted location", "Lokasi terhapus") : t("Main shop", "Toko utama"));
  // Revenue (before tax), cost and profit for each place that sold something.
  const byLocation = useMemo(() => {
    const rows = new Map<string, { id: string | null; transactions: number; revenue: number; cost: number }>();
    for (const sale of sales) {
      const key = sale.locationId ?? "main";
      const row = rows.get(key) ?? { id: sale.locationId ?? null, transactions: 0, revenue: 0, cost: 0 };
      rows.set(key, { ...row, transactions: row.transactions + 1, revenue: row.revenue + sale.total - (sale.tax ?? 0) - (sale.deliveryFee ?? 0), cost: row.cost + sale.items.reduce((sum, item) => sum + item.quantity * (item.unitCost ?? 0), 0) });
    }
    for (const saleReturn of saleReturns) {
      const key = saleReturn.locationId ?? "main";
      const row = rows.get(key) ?? { id: saleReturn.locationId ?? null, transactions: 0, revenue: 0, cost: 0 };
      const costBack = saleReturn.restock ? saleReturn.items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0) : 0;
      rows.set(key, { ...row, revenue: row.revenue - (saleReturn.refund - saleReturn.taxBack), cost: row.cost - costBack });
    }
    return Array.from(rows.values()).sort((left, right) => right.revenue - left.revenue);
  }, [saleReturns, sales]);
  // Units sold with no cost recorded make profit look higher than it is, so the report says so.
  const unitsWithoutCost = useMemo(() => shownSales.reduce((sum, sale) => sum + sale.items.filter((item) => !item.unitCost).reduce((lineSum, item) => lineSum + item.quantity, 0), 0), [shownSales]);

  const stock = useMemo(() => {
    const rows = products.map((product) => ({ ...product, value: product.stock * product.price, costValue: product.stock * (product.cost ?? 0), state: product.stock === 0 ? "Out of stock" : product.stock <= LOW_STOCK_AT ? "Low" : "Healthy" }));
    return { rows, units: rows.reduce((sum, row) => sum + row.stock, 0), value: rows.reduce((sum, row) => sum + row.value, 0), costValue: rows.reduce((sum, row) => sum + row.costValue, 0), low: rows.filter((row) => row.state !== "Healthy").length };
  }, [products]);

  const production = useMemo(() => {
    if (!range) return { rows: [] as ProductionBatch[], cost: 0, units: 0 };
    const rows = batches.filter((batch) => batch.status !== "cancelled" && localDateKey(batch.createdAt) >= range.from && localDateKey(batch.createdAt) <= range.to);
    return { rows, cost: rows.reduce((sum, batch) => sum + batch.totalCost, 0), units: rows.reduce((sum, batch) => sum + batch.totalUnits, 0) };
  }, [batches, range]);

  // Money in exports is a plain number in the selected currency, so a spreadsheet can add it up.
  const money = (idrValue: number) => Number(convertInput(idrValue).toFixed(currency === "IDR" ? 0 : 2));
  const fileName = (name: string) => `biznizer-${name}-${range?.from}_to_${range?.to}.csv`;

  if (!canView) {
    return (
      <main className="min-h-full min-w-0 flex-1 text-ink">
        <AppNav title={t("Reports", "Laporan")} />
        <div className="mx-auto max-w-2xl p-6 sm:p-10">
          {roleLoaded ? <p className="rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t("Reports are restricted to managers and owners.", "Laporan hanya untuk manajer dan pemilik.")}</p> : <p className="text-sm text-muted">{t("Loading...", "Memuat...")}</p>}
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Reports", "Laporan")} subtitle={t("Profit, sales, stock and production for a period", "Laba, penjualan, stok, dan produksi untuk satu periode")} right={<button className="secondary-btn px-3 py-2 text-xs" onClick={() => window.print()} type="button">{t("Print", "Cetak")}</button>} />

      <div className="mx-auto max-w-7xl space-y-6 p-5 sm:p-8 lg:p-10">
        <div className="print-only">
          <h1 className="text-2xl font-semibold">{t("Biznizer report", "Laporan Biznizer")}</h1>
          <p className="mt-1 text-sm">{range ? `${formatDay(range.from)} ${t("to", "s.d.")} ${formatDay(range.to)}` : ""} · {t("amounts in", "nilai dalam")} {currency}</p>
        </div>

        <div className="no-print flex flex-wrap items-end justify-between gap-4">
          <div>
            {locations.length > 0 ? (
              <select aria-label={t("Location", "Lokasi")} className="field px-2 py-1 text-sm text-ink outline-none" value={place} onChange={(event) => setPlace(event.target.value)}>
                <option value="all">{t("All locations", "Semua lokasi")}</option>
                <option value="main">{t("Main shop", "Toko utama")}</option>
                {locations.filter((location) => location.kind === "branch").map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
              </select>
            ) : <p className="text-sm text-muted">{t("Main shop", "Toko utama")}</p>}
            <h2 className="mt-1 text-3xl font-semibold tracking-tight">{range ? (range.from === range.to ? formatDay(range.from) : `${formatDay(range.from)} ${t("to", "s.d.")} ${formatDay(range.to)}`) : t("Choose a period", "Pilih periode")}</h2>
            <p aria-live="polite" className="mt-2 text-sm text-muted">{range ? tx(status) : t("Pick a start date that is on or before the end date.", "Pilih tanggal mulai yang sama atau sebelum tanggal akhir.")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div aria-label={t("Report period", "Periode laporan")} className="segmented flex flex-wrap text-sm" role="group">
              {presets.map((option) => <button aria-pressed={preset === option.id} className="px-3 py-2" key={option.id} onClick={() => setPreset(option.id)} type="button">{tx(option.label)}</button>)}
            </div>
            {preset === "custom" ? (
              <div className="flex items-center gap-2 text-sm">
                <input aria-label={t("From date", "Dari tanggal")} className="field px-2 py-2 outline-none" max={custom.to || undefined} type="date" value={custom.from} onChange={(event) => setCustom({ ...custom, from: event.target.value })} />
                <span className="text-muted">{t("to", "s.d.")}</span>
                <input aria-label={t("To date", "Sampai tanggal")} className="field px-2 py-2 outline-none" max={today ?? undefined} min={custom.from || undefined} type="date" value={custom.to} onChange={(event) => setCustom({ ...custom, to: event.target.value })} />
              </div>
            ) : null}
          </div>
        </div>

        {report && pnl && range ? (
          <>
            <section aria-label={t("Summary", "Ringkasan")} className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {[
                { label: t("Revenue", "Pendapatan"), value: formatMoney(report.revenue), note: t(`${report.transactions} transactions`, `${report.transactions} transaksi`) },
                { label: t("Gross profit", "Laba kotor"), value: formatMoney(pnl.grossProfit), note: t(`${pnl.grossMargin.toFixed(1)}% of revenue, after product cost`, `${pnl.grossMargin.toFixed(1)}% dari pendapatan, setelah HPP`) },
                { label: t("Net profit", "Laba bersih"), value: formatMoney(pnl.netProfit), note: t(`After ${formatMoney(pnl.expenses)} expenses`, `Setelah biaya ${formatMoney(pnl.expenses)}`) },
                { label: t("Units sold", "Unit terjual"), value: String(report.units), note: report.returnedUnits > 0 ? t(`After ${report.returnedUnits} returned · average ticket ${formatMoney(report.averageTicket)}`, `Setelah ${report.returnedUnits} diretur · rata-rata transaksi ${formatMoney(report.averageTicket)}`) : t(`Average ticket ${formatMoney(report.averageTicket)}`, `Rata-rata transaksi ${formatMoney(report.averageTicket)}`) },
              ].map((card) => (
                <div className="surface p-5" key={card.label}>
                  <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-subtle">{card.label}</p>
                  <p className={`mt-3 truncate text-3xl font-semibold tracking-tight ${card.value.startsWith("-") ? "text-brand-strong" : ""}`}>{card.value}</p>
                  <p className="mt-1.5 text-sm text-muted">{card.note}</p>
                </div>
              ))}
            </section>

            <ReportSection
              note={t("Revenue minus product cost (HPP) gives gross profit; minus operating expenses gives net profit. Expenses come from the Expenses page.", "Pendapatan dikurangi HPP menjadi laba kotor; dikurangi biaya operasional menjadi laba bersih. Biaya diambil dari halaman Biaya.")}
              title={t("Profit and loss", "Laba rugi")}
              onExport={() => downloadCsv(fileName("profit-and-loss"), [t("Line", "Baris"), `${t("Amount", "Jumlah")} (${currency})`], [
                [t("Revenue", "Pendapatan"), money(pnl.revenue)],
                [t("Cost of goods sold", "Harga pokok penjualan"), -money(pnl.cogs)],
                [t("Gross profit", "Laba kotor"), money(pnl.grossProfit)],
                ...(pnl.deliveryFees > 0 ? [[t("Delivery fees charged", "Ongkir dari pelanggan"), money(pnl.deliveryFees)]] : []),
                ...pnl.byCategory.map((line) => [tx(expenseCategoryLabels[line.category]), -money(line.amount)]),
                [t("Total expenses", "Total biaya"), -money(pnl.expenses)],
                [t("Net profit", "Laba bersih"), money(pnl.netProfit)],
              ])}
            >
              {place !== "all" ? <p className="mb-4 rounded-2xl bg-white/60 px-4 py-3 text-sm text-muted">{t(`Sales at ${place === "main" ? placeName(null) : placeName(place)} only. Expenses are for the whole business, so they are left out: net profit here is before expenses.`, `Hanya penjualan di ${place === "main" ? placeName(null) : placeName(place)}. Biaya berlaku untuk seluruh usaha, jadi tidak dihitung: laba bersih di sini sebelum biaya.`)}</p> : null}
              {unitsWithoutCost > 0 ? <p className="mb-4 rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-brand-strong">{t(`${unitsWithoutCost} unit(s) were sold with no cost (HPP) recorded, so profit is overstated. Set each product's cost on the Catalog page; later sales will use it.`, `${unitsWithoutCost} unit terjual tanpa HPP, sehingga laba terlihat lebih besar. Isi HPP tiap produk di halaman Katalog; penjualan berikutnya akan memakainya.`)}</p> : null}
              <div className="inset-panel max-w-2xl overflow-hidden text-sm">
                <div className="flex justify-between px-4 py-3"><span>{t("Revenue", "Pendapatan")}{report.discounts > 0 ? <span className="block text-xs text-muted">{t(`After ${formatMoney(report.discounts)} in discounts and points`, `Setelah diskon dan poin ${formatMoney(report.discounts)}`)}</span> : null}{report.returns > 0 ? <span className="block text-xs text-muted">{t(`After ${formatMoney(report.returns)} given back on ${report.returnCount} ${report.returnCount === 1 ? "return" : "returns"}`, `Setelah ${formatMoney(report.returns)} dikembalikan pada ${report.returnCount} retur`)}</span> : null}{report.tax > 0 ? <span className="block text-xs text-muted">{t(`Tax collected ${formatMoney(report.tax)} is not counted as revenue`, `Pajak terkumpul ${formatMoney(report.tax)} tidak dihitung sebagai pendapatan`)}</span> : null}</span><span className="font-semibold">{formatMoney(pnl.revenue)}</span></div>
                <div className="flex justify-between border-t border-ink/10 px-4 py-3 text-muted"><span>− {t("Cost of goods sold (HPP)", "Harga pokok penjualan (HPP)")}</span><span>{formatMoney(pnl.cogs)}</span></div>
                <div className="flex justify-between border-t border-ink/10 bg-white/50 px-4 py-3 font-semibold"><span>{t("Gross profit", "Laba kotor")} <span className="font-normal text-muted">· {pnl.grossMargin.toFixed(1)}%</span></span><span>{formatMoney(pnl.grossProfit)}</span></div>
                {pnl.deliveryFees > 0 ? <div className="flex justify-between border-t border-ink/10 px-4 py-3 text-muted"><span>+ {t("Delivery fees charged", "Ongkir dari pelanggan")}</span><span>{formatMoney(pnl.deliveryFees)}</span></div> : null}
                {pnl.byCategory.length === 0 ? <div className="border-t border-ink/10 px-4 py-3 text-muted">{t("No expenses recorded in this period.", "Tidak ada biaya tercatat pada periode ini.")}</div> : pnl.byCategory.map((line) => (
                  <div className="flex justify-between border-t border-ink/10 px-4 py-3 text-muted" key={line.category}><span>− {tx(expenseCategoryLabels[line.category])}</span><span>{formatMoney(line.amount)}</span></div>
                ))}
                <div className={`flex justify-between border-t border-ink/20 bg-white/60 px-4 py-4 text-base font-semibold ${pnl.netProfit < 0 ? "text-brand-strong" : "text-success"}`}><span>{pnl.netProfit < 0 ? t("Net loss", "Rugi bersih") : t("Net profit", "Laba bersih")} <span className="text-sm font-normal text-muted">· {pnl.netMargin.toFixed(1)}%</span></span><span>{formatMoney(pnl.netProfit)}</span></div>
              </div>
            </ReportSection>

            {locations.length > 0 && place === "all" ? (
              <ReportSection
                note={t("Revenue is before tax; profit is revenue minus product cost (HPP), before expenses.", "Pendapatan sebelum pajak; laba adalah pendapatan dikurangi HPP, sebelum biaya.")}
                title={t("Sales by location", "Penjualan per lokasi")}
                onExport={() => downloadCsv(fileName("sales-by-location"), [t("Location", "Lokasi"), t("Transactions", "Transaksi"), `${t("Revenue", "Pendapatan")} (${currency})`, `${t("Cost", "HPP")} (${currency})`, `${t("Profit", "Laba")} (${currency})`], byLocation.map((row) => [placeName(row.id), row.transactions, money(row.revenue), money(row.cost), money(row.revenue - row.cost)]))}
              >
                <div className="inset-panel overflow-x-auto">
                  <table className="w-full min-w-[480px] border-collapse text-sm">
                    <thead><tr className={headClass}><th className={`${cellClass} text-left`}>{t("Location", "Lokasi")}</th><th className={`${cellClass} text-right`}>{t("Transactions", "Transaksi")}</th><th className={`${cellClass} text-right`}>{t("Revenue", "Pendapatan")}</th><th className={`${cellClass} text-right`}>{t("Profit", "Laba")}</th><th className={`${cellClass} text-right`}>{t("Share", "Porsi")}</th></tr></thead>
                    <tbody>
                      {byLocation.length === 0 ? <tr><td className="p-6 text-muted" colSpan={5}>{t("No sales in this period.", "Tidak ada penjualan pada periode ini.")}</td></tr> : byLocation.map((row) => (
                        <tr className="border-b border-ink/10 last:border-0" key={row.id ?? "main"}>
                          <td className={`${cellClass} font-medium`}>{placeName(row.id)}</td>
                          <td className={`${cellClass} text-right`}>{row.transactions}</td>
                          <td className={`${cellClass} text-right font-semibold`}>{formatMoney(row.revenue)}</td>
                          <td className={`${cellClass} text-right ${row.revenue - row.cost < 0 ? "text-brand-strong" : ""}`}>{formatMoney(row.revenue - row.cost)}</td>
                          <td className={`${cellClass} text-right text-muted`}>{report.revenue > 0 ? `${((row.revenue / report.revenue) * 100).toFixed(1)}%` : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </ReportSection>
            ) : null}

            <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,0.6fr)]">
              <ReportSection
                note={t("Ranked by revenue. Share is each product's part of total revenue.", "Diurutkan menurut pendapatan. Porsi adalah bagian tiap produk dari total pendapatan.")}
                title={t("Sales by product", "Penjualan per produk")}
                onExport={() => downloadCsv(fileName("sales-by-product"), [t("Product", "Produk"), t("Units sold", "Unit terjual"), `${t("Revenue", "Pendapatan")} (${currency})`, `${t("Cost", "HPP")} (${currency})`, `${t("Profit", "Laba")} (${currency})`, t("Share of revenue (%)", "Porsi pendapatan (%)")], report.byProduct.map((row) => [row.productName, row.units, money(row.revenue), money(row.cost), money(row.profit), Number(row.share.toFixed(1))]))}
              >
                <div className="inset-panel overflow-x-auto">
                  <table className="w-full min-w-[520px] border-collapse text-sm">
                    <thead><tr className={headClass}><th className={`${cellClass} text-left`}>{t("Product", "Produk")}</th><th className={`${cellClass} text-right`}>{t("Units", "Unit")}</th><th className={`${cellClass} text-right`}>{t("Revenue", "Pendapatan")}</th><th className={`${cellClass} text-right`}>{t("Profit", "Laba")}</th><th className={`${cellClass} text-right`}>{t("Share", "Porsi")}</th></tr></thead>
                    <tbody>
                      {report.byProduct.length === 0 ? <tr><td className="p-6 text-muted" colSpan={5}>{t("No products sold in this period.", "Tidak ada produk terjual pada periode ini.")}</td></tr> : report.byProduct.map((row) => (
                        <tr className="border-b border-ink/10 last:border-0" key={row.productId}>
                          <td className={`${cellClass} font-medium`}>{row.productName}</td>
                          <td className={`${cellClass} text-right`}>{row.units}</td>
                          <td className={`${cellClass} text-right font-semibold`}>{formatMoney(row.revenue)}</td>
                          <td className={`${cellClass} text-right ${row.profit < 0 ? "text-brand-strong" : ""}`}>{formatMoney(row.profit)}</td>
                          <td className={`${cellClass} text-right text-muted`}>{row.share.toFixed(1)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </ReportSection>

              <ReportSection
                note={t("How customers paid.", "Cara pelanggan membayar.")}
                title={t("Payment methods", "Metode pembayaran")}
                onExport={() => downloadCsv(fileName("payment-methods"), [t("Method", "Metode"), t("Transactions", "Transaksi"), `${t("Revenue", "Pendapatan")} (${currency})`, t("Share of revenue (%)", "Porsi pendapatan (%)")], report.byPayment.map((row) => [paymentLabel(row.method), row.transactions, money(row.revenue), Number(row.share.toFixed(1))]))}
              >
                {report.byPayment.length === 0 ? <p className="text-sm text-muted">{t("No payments in this period.", "Tidak ada pembayaran pada periode ini.")}</p> : (
                  <div className="space-y-4">
                    {report.byPayment.map((row) => (
                      <div key={row.method}>
                        <div className="mb-1.5 flex justify-between gap-3 text-sm"><span>{paymentLabel(row.method)} <span className="text-muted">· {row.transactions}</span></span><strong>{formatMoney(row.revenue)}</strong></div>
                        <div className="h-2 overflow-hidden rounded-full bg-ink/10"><div className="h-2 rounded-full bg-ink" style={{ width: `${row.share}%` }} /></div>
                      </div>
                    ))}
                  </div>
                )}
              </ReportSection>
            </div>

            <ReportSection
              note={t("One row per day, including days with no sales.", "Satu baris per hari, termasuk hari tanpa penjualan.")}
              title={t("Sales by day", "Penjualan per hari")}
              onExport={() => downloadCsv(fileName("sales-by-day"), [t("Date", "Tanggal"), t("Transactions", "Transaksi"), t("Units sold", "Unit terjual"), `${t("Revenue", "Pendapatan")} (${currency})`], report.byDay.map((row) => [row.date, row.transactions, row.units, money(row.revenue)]))}
            >
              <div className="inset-panel overflow-x-auto">
                <table className="w-full min-w-[420px] border-collapse text-sm">
                  <thead><tr className={headClass}><th className={`${cellClass} text-left`}>{t("Date", "Tanggal")}</th><th className={`${cellClass} text-right`}>{t("Transactions", "Transaksi")}</th><th className={`${cellClass} text-right`}>{t("Units", "Unit")}</th><th className={`${cellClass} text-right`}>{t("Revenue", "Pendapatan")}</th></tr></thead>
                  <tbody>
                    {report.byDay.map((row) => (
                      <tr className={`border-b border-ink/10 ${row.transactions === 0 ? "text-subtle" : ""}`} key={row.date}>
                        <td className={cellClass}>{formatDay(row.date)}</td>
                        <td className={`${cellClass} text-right`}>{row.transactions}</td>
                        <td className={`${cellClass} text-right`}>{row.units}</td>
                        <td className={`${cellClass} text-right font-semibold`}>{formatMoney(row.revenue)}</td>
                      </tr>
                    ))}
                    <tr className="bg-white/50 font-semibold"><td className={cellClass}>Total</td><td className={`${cellClass} text-right`}>{report.transactions}</td><td className={`${cellClass} text-right`}>{report.units}</td><td className={`${cellClass} text-right`}>{formatMoney(report.revenue)}</td></tr>
                  </tbody>
                </table>
              </div>
            </ReportSection>

            <ReportSection
              note={t(`Stock as it is right now, not for the period. Retail value is stock x selling price; cost value is stock x HPP. ${stock.low} product(s) low or out of stock.`, `Stok saat ini, bukan untuk periode. Nilai jual = stok x harga jual; nilai HPP = stok x HPP. ${stock.low} produk menipis atau habis.`)}
              title={t("Stock on hand", "Stok tersedia")}
              onExport={() => downloadCsv(`biznizer-stock-${today}.csv`, [t("Product", "Produk"), "SKU", t("Category", "Kategori"), t("Stock", "Stok"), `${t("Price", "Harga")} (${currency})`, `${t("Retail value", "Nilai jual")} (${currency})`, `${t("Cost value", "Nilai HPP")} (${currency})`, "Status"], stock.rows.map((row) => [row.name, row.sku, row.category === "Uncategorized" ? t("Uncategorized", "Tanpa kategori") : row.category, row.stock, money(row.price), money(row.value), money(row.costValue), stateLabel(row.state)]))}
            >
              <div className="inset-panel overflow-x-auto">
                <table className="w-full min-w-[660px] border-collapse text-sm">
                  <thead><tr className={headClass}><th className={`${cellClass} text-left`}>{t("Product", "Produk")}</th><th className={`${cellClass} text-left`}>SKU</th><th className={`${cellClass} text-right`}>{t("Stock", "Stok")}</th><th className={`${cellClass} text-right`}>{t("Price", "Harga")}</th><th className={`${cellClass} text-right`}>{t("Retail value", "Nilai jual")}</th><th className={`${cellClass} text-right`}>{t("Cost value", "Nilai HPP")}</th><th className={`${cellClass} text-right`}>Status</th></tr></thead>
                  <tbody>
                    {stock.rows.length === 0 ? <tr><td className="p-6 text-muted" colSpan={7}>{t("No products in the catalog.", "Belum ada produk di katalog.")}</td></tr> : stock.rows.map((row) => (
                      <tr className="border-b border-ink/10" key={row.id}>
                        <td className={`${cellClass} font-medium`}>{row.name}<span className="block text-xs font-normal text-muted">{row.category === "Uncategorized" ? t("Uncategorized", "Tanpa kategori") : row.category}</span></td>
                        <td className={`${cellClass} text-muted`}>{row.sku}</td>
                        <td className={`${cellClass} text-right`}>{row.stock}</td>
                        <td className={`${cellClass} text-right`}>{formatMoney(row.price)}</td>
                        <td className={`${cellClass} text-right font-semibold`}>{formatMoney(row.value)}</td>
                        <td className={`${cellClass} text-right`}>{formatMoney(row.costValue)}</td>
                        <td className={`${cellClass} text-right font-semibold ${row.state === "Healthy" ? "text-success" : "text-brand-strong"}`}>{stateLabel(row.state)}</td>
                      </tr>
                    ))}
                    <tr className="bg-white/50 font-semibold"><td className={cellClass} colSpan={2}>Total</td><td className={`${cellClass} text-right`}>{stock.units}</td><td className={cellClass} /><td className={`${cellClass} text-right`}>{formatMoney(stock.value)}</td><td className={`${cellClass} text-right`}>{formatMoney(stock.costValue)}</td><td className={cellClass} /></tr>
                  </tbody>
                </table>
              </div>
            </ReportSection>

            <ReportSection
              note={t("Batches saved in this period, leaving out cancelled ones.", "Batch yang disimpan pada periode ini, tanpa yang dibatalkan.")}
              title={t("Production", "Produksi")}
              onExport={() => downloadCsv(fileName("production"), ["Batch", t("Date", "Tanggal"), "Status", t("Units", "Unit"), `${t("Cost", "Biaya")} (${currency})`], production.rows.map((batch) => [batch.name, localDateKey(batch.createdAt), batchStatusLabel(batch.status), batch.totalUnits, money(batch.totalCost)]))}
            >
              <div className="inset-panel overflow-x-auto">
                <table className="w-full min-w-[480px] border-collapse text-sm">
                  <thead><tr className={headClass}><th className={`${cellClass} text-left`}>Batch</th><th className={`${cellClass} text-left`}>{t("Date", "Tanggal")}</th><th className={`${cellClass} text-left`}>Status</th><th className={`${cellClass} text-right`}>{t("Units", "Unit")}</th><th className={`${cellClass} text-right`}>{t("Cost", "Biaya")}</th></tr></thead>
                  <tbody>
                    {production.rows.length === 0 ? <tr><td className="p-6 text-muted" colSpan={5}>{t("No production batches in this period.", "Tidak ada batch produksi pada periode ini.")}</td></tr> : production.rows.map((batch) => (
                      <tr className="border-b border-ink/10 last:border-0" key={batch.id}>
                        <td className={`${cellClass} font-medium`}>{batch.name}</td>
                        <td className={cellClass}>{formatDay(localDateKey(batch.createdAt))}</td>
                        <td className={`${cellClass} `}>{batchStatusLabel(batch.status)}</td>
                        <td className={`${cellClass} text-right`}>{batch.totalUnits}</td>
                        <td className={`${cellClass} text-right font-semibold`}>{formatMoney(batch.totalCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </ReportSection>
          </>
        ) : null}
      </div>
    </main>
  );
}
