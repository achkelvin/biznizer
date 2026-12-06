"use client";

import { useEffect, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { getLocations, type Location } from "@/lib/locations/repository";
import { getRecentSales, type SaleRecord } from "@/lib/sales/history";
import { getRefundTotals } from "@/lib/sales/returns";
import { text, useLocale, type Text } from "@/lib/locale";

export default function SalesPage() {
  const { formatMoney, formatDate, paymentLabel, t, tx } = useLocale();
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [status, setStatus] = useState<Text>(text("Loading sales...", "Memuat penjualan..."));
  const [range, setRange] = useState<"today" | "recent">("today");
  const [locations, setLocations] = useState<Location[]>([]);
  // "all", "main" or a location id.
  const [place, setPlace] = useState("all");
  // Money given back on returns, for each listed sale that had one.
  const [refunds, setRefunds] = useState<Record<string, number>>({});

  async function loadSales() {
    try {
      const [records, rows] = await Promise.all([getRecentSales(), getLocations()]);
      setSales(records);
      setLocations(rows);
      setRefunds(await getRefundTotals(records.map((record) => record.id)).catch(() => ({})));
      setStatus(text(`${records.length} recent sales`, `${records.length} penjualan terbaru`));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load sales.", "Gagal memuat penjualan."));
    }
  }

  useEffect(() => {
    const task = window.setTimeout(() => void loadSales(), 0);
    return () => window.clearTimeout(task);
  }, []);


  const inPeriod = range === "today" ? sales.filter((sale) => new Date(sale.createdAt).toDateString() === new Date().toDateString()) : sales;
  const visibleSales = place === "all" ? inPeriod : inPeriod.filter((sale) => (sale.locationId ?? "main") === place);
  const placeName = (id: string | null | undefined) => (id ? locations.find((location) => location.id === id)?.name ?? t("Deleted location", "Lokasi terhapus") : t("Main shop", "Toko utama"));
  const total = visibleSales.reduce((sum, sale) => sum + sale.total, 0);
  const averageTicket = visibleSales.length > 0 ? total / visibleSales.length : 0;
  const paymentTotals = visibleSales.reduce<Record<string, number>>((totals, sale) => ({ ...totals, [sale.paymentMethod]: (totals[sale.paymentMethod] ?? 0) + sale.total }), {});

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Sales", "Penjualan")} subtitle={t("Completed orders and revenue", "Pesanan selesai dan pendapatan")} />
      <div className="mx-auto max-w-5xl p-6 sm:p-10">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4"><div>{locations.length > 0 ? <select aria-label={t("Location", "Lokasi")} className="field px-2 py-1 text-sm text-ink outline-none" value={place} onChange={(event) => setPlace(event.target.value)}><option value="all">{t("All locations", "Semua lokasi")}</option><option value="main">{t("Main shop", "Toko utama")}</option>{locations.filter((location) => location.kind === "branch").map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select> : <p className="text-sm text-muted">{t("Main shop", "Toko utama")}</p>}<h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Sales report", "Laporan penjualan")}</h2></div><div aria-label={t("Period", "Periode")} className="segmented flex text-sm" role="group"><button aria-pressed={range === "today"} className="px-4 py-2" onClick={() => setRange("today")} type="button">{t("Today", "Hari ini")}</button><button aria-pressed={range === "recent"} className="px-4 py-2" onClick={() => setRange("recent")} type="button">{t("Recent", "Terbaru")}</button></div></div>
        <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3"><div className="surface p-5"><p className="text-xs uppercase tracking-[0.14em] text-muted">{t("Revenue", "Pendapatan")}</p><p className="mt-2 text-2xl font-semibold">{formatMoney(total)}</p></div><div className="surface p-5"><p className="text-xs uppercase tracking-[0.14em] text-muted">{t("Transactions", "Transaksi")}</p><p className="mt-2 text-2xl font-semibold">{visibleSales.length}</p></div><div className="surface p-5"><p className="text-xs uppercase tracking-[0.14em] text-muted">{t("Average ticket", "Rata-rata transaksi")}</p><p className="mt-2 text-2xl font-semibold">{formatMoney(averageTicket)}</p></div></div>
        <div className="mb-4 flex items-center justify-between text-sm text-muted"><span>{tx(status)} · {range === "today" ? t("today", "hari ini") : t("last 50 sales", "50 penjualan terakhir")}</span><button className="text-brand-strong hover:text-ink" onClick={() => void loadSales()} type="button">{t("Refresh", "Muat ulang")}</button></div>
        <div className="mb-6 flex gap-5 text-sm text-muted">{Object.entries(paymentTotals).map(([method, amount]) => <span key={method}>{paymentLabel(method)}: <strong className="text-ink">{formatMoney(amount)}</strong></span>)}</div>
        <div className="overflow-hidden surface"><div className="grid grid-cols-[minmax(0,1fr)_76px_92px] gap-3 sm:grid-cols-[minmax(0,1fr)_150px_110px] border-b border-ink/10 px-5 py-3 text-xs font-bold uppercase tracking-[0.14em] text-muted"><span>{t("Sale", "Penjualan")}</span><span>{t("Payment", "Pembayaran")}</span><span className="text-right">Total</span></div>{visibleSales.length === 0 ? <p className="p-8 text-sm text-muted">{t("No completed sales for this period.", "Tidak ada penjualan selesai pada periode ini.")}</p> : visibleSales.map((sale) => <a className="grid grid-cols-[minmax(0,1fr)_76px_92px] gap-3 sm:grid-cols-[minmax(0,1fr)_150px_110px] items-center border-b border-ink/10 px-5 py-4 transition last:border-0 hover:bg-white/60" href={`/sales/${sale.id}`} key={sale.id}><div className="min-w-0"><p className="truncate font-mono text-xs text-muted">{sale.id}</p><p className="mt-1 text-sm">{formatDate(sale.createdAt)}{locations.length > 0 ? <span className="text-xs text-muted"> · {placeName(sale.locationId)}</span> : null}{refunds[sale.id] !== undefined ? <span className="text-xs text-brand-strong"> · {refunds[sale.id] > 0 ? t(`returned, ${formatMoney(refunds[sale.id])} given back`, `diretur, ${formatMoney(refunds[sale.id])} dikembalikan`) : t("returned", "diretur")}</span> : null}</p></div><span className="text-sm">{paymentLabel(sale.paymentMethod)}</span><span className="text-right font-semibold">{formatMoney(sale.total)}</span></a>)}</div>
      </div>
    </main>
  );
}
