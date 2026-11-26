"use client";

import { useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { getRecentSales, type SaleRecord } from "@/lib/sales/history";
import { text, useLocale, type Text } from "@/lib/locale";

type Period = "today" | "sevenDays" | "recent";

function startOfDay(value: Date) {
  const day = new Date(value);
  day.setHours(0, 0, 0, 0);
  return day;
}

export default function AnalyticsPage() {
  const { formatMoney, formatDate, paymentLabel, t, tx } = useLocale();
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [period, setPeriod] = useState<Period>("sevenDays");
  const [status, setStatus] = useState<Text>(text("Loading analytics...", "Memuat analitik..."));

  async function loadSales() {
    try {
      setSales(await getRecentSales());
      setStatus(text("Updated just now", "Baru saja diperbarui"));
    } catch (error) {
      setStatus(error instanceof Error ? text(error.message) : text("Could not load analytics.", "Gagal memuat analitik."));
    }
  }

  useEffect(() => {
    const task = window.setTimeout(() => void loadSales(), 0);
    return () => window.clearTimeout(task);
  }, []);


  const visibleSales = useMemo(() => {
    const now = new Date();
    if (period === "today") {
      return sales.filter((sale) => startOfDay(new Date(sale.createdAt)).getTime() === startOfDay(now).getTime());
    }
    if (period === "sevenDays") {
      const cutoff = startOfDay(now);
      cutoff.setDate(cutoff.getDate() - 6);
      return sales.filter((sale) => new Date(sale.createdAt) >= cutoff);
    }
    return sales;
  }, [period, sales]);

  const revenue = visibleSales.reduce((sum, sale) => sum + sale.total, 0);
  const averageTicket = visibleSales.length > 0 ? revenue / visibleSales.length : 0;
  const paymentTotals = visibleSales.reduce<Record<string, number>>((totals, sale) => {
    totals[sale.paymentMethod] = (totals[sale.paymentMethod] ?? 0) + sale.total;
    return totals;
  }, {});
  const dailyRevenue = Array.from({ length: 7 }, (_, index) => {
    const day = startOfDay(new Date());
    day.setDate(day.getDate() - (6 - index));
    const total = sales
      .filter((sale) => startOfDay(new Date(sale.createdAt)).getTime() === day.getTime())
      .reduce((sum, sale) => sum + sale.total, 0);
    return { key: day.getTime(), label: formatDate(day, { weekday: "short" }), total };
  });
  const maxDailyRevenue = Math.max(...dailyRevenue.map((day) => day.total), 1);

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav title={t("Analytics", "Analitik")} subtitle={t("A quick read on store performance", "Gambaran cepat kinerja toko")} />

      <div className="mx-auto max-w-7xl p-6 sm:p-10">
        <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-sm text-muted">{t("Main store", "Toko utama")}</p>
            <h2 className="mt-1 text-3xl font-semibold tracking-tight">{t("Performance overview", "Ringkasan kinerja")}</h2>
          </div>
          <div aria-label={t("Period", "Periode")} className="segmented flex text-sm" role="group">
            {(["today", "sevenDays", "recent"] as Period[]).map((option) => (
              <button
                aria-pressed={period === option} className="px-4 py-2"
                key={option}
                onClick={() => setPeriod(option)}
                type="button"
              >
                {option === "today" ? t("Today", "Hari ini") : option === "sevenDays" ? t("7 days", "7 hari") : t("Recent", "Terbaru")}
              </button>
            ))}
          </div>
        </div>

        <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="surface p-5"><p className="text-xs uppercase tracking-[0.14em] text-muted">{t("Revenue", "Pendapatan")}</p><p className="mt-2 text-2xl font-semibold">{formatMoney(revenue)}</p><p className="mt-1 text-sm text-muted">{t("Selected period", "Periode terpilih")}</p></div>
          <div className="surface p-5"><p className="text-xs uppercase tracking-[0.14em] text-muted">{t("Transactions", "Transaksi")}</p><p className="mt-2 text-2xl font-semibold">{visibleSales.length}</p><p className="mt-1 text-sm text-muted">{t("Completed sales", "Penjualan selesai")}</p></div>
          <div className="surface p-5"><p className="text-xs uppercase tracking-[0.14em] text-muted">{t("Average ticket", "Rata-rata transaksi")}</p><p className="mt-2 text-2xl font-semibold">{formatMoney(averageTicket)}</p><p className="mt-1 text-sm text-muted">{t("Per transaction", "Per transaksi")}</p></div>
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,0.65fr)]">
          <section className="surface p-6">
            <div className="flex items-center justify-between gap-4"><div><h3 className="text-lg font-semibold">{t("Revenue rhythm", "Ritme pendapatan")}</h3><p className="mt-1 text-sm text-muted">{t("Last seven calendar days", "Tujuh hari terakhir")}</p></div><span className="text-xs text-muted">{tx(status)}</span></div>
            <div className="mt-8 flex h-56 items-end gap-2 sm:gap-4">
              {dailyRevenue.map((day) => (
                <div className="flex min-w-0 flex-1 flex-col items-center gap-2" key={day.key}>
                  <span className="text-[11px] text-muted">{day.total > 0 ? formatMoney(day.total) : "-"}</span>
                  <div className="flex h-40 w-full items-end"><div className="w-full rounded-t-lg bg-gradient-to-t from-brand to-peach transition-all" style={{ height: `${Math.max((day.total / maxDailyRevenue) * 100, day.total > 0 ? 8 : 2)}%` }} /></div>
                  <span className="text-xs text-muted">{day.label}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="surface p-6">
            <h3 className="text-lg font-semibold">{t("Payment mix", "Komposisi pembayaran")}</h3>
            <p className="mt-1 text-sm text-muted">{t("Revenue by payment method", "Pendapatan per metode pembayaran")}</p>
            <div className="mt-7 space-y-5">
              {Object.entries(paymentTotals).length === 0 ? <p className="text-sm text-muted">{t("No payment data for this period.", "Belum ada data pembayaran pada periode ini.")}</p> : Object.entries(paymentTotals).map(([method, amount]) => (
                <div key={method}><div className="mb-2 flex justify-between text-sm"><span>{paymentLabel(method)}</span><strong>{formatMoney(amount)}</strong></div><div className="h-2 overflow-hidden rounded-full bg-ink/10"><div className="h-2 rounded-full bg-ink" style={{ width: `${revenue > 0 ? (amount / revenue) * 100 : 0}%` }} /></div></div>
              ))}
            </div>
          </section>
        </div>

        <section className="mt-6 surface p-6">
          <div className="mb-4 flex items-center justify-between gap-4"><div><h3 className="text-lg font-semibold">{t("Top receipts", "Struk teratas")}</h3><p className="mt-1 text-sm text-muted">{t("Highest-value transactions in the selected period", "Transaksi bernilai tertinggi pada periode terpilih")}</p></div><button className="text-sm text-brand-strong hover:text-ink" onClick={() => void loadSales()} type="button">{t("Refresh", "Muat ulang")}</button></div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">{[...visibleSales].sort((left, right) => right.total - left.total).slice(0, 3).map((sale) => <a className="inset-panel p-4 transition hover:bg-white/80" href={`/sales/${sale.id}`} key={sale.id}><p className="font-mono text-xs text-muted">{sale.id}</p><p className="mt-3 text-xl font-semibold">{formatMoney(sale.total)}</p><p className="mt-1 text-sm text-muted">{paymentLabel(sale.paymentMethod)}</p></a>)}</div>
          {visibleSales.length === 0 ? <p className="text-sm text-muted">{t("No completed sales for this period.", "Tidak ada penjualan selesai pada periode ini.")}</p> : null}
        </section>
      </div>
    </main>
  );
}