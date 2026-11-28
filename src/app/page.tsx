"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { AppNav } from "@/components/top-nav";
import { refreshCatalog } from "@/lib/catalog/repository";
import { text, useLocale, type Text } from "@/lib/locale";
import { getRecentSales, type SaleRecord } from "@/lib/sales/history";
import { getCurrentUserRole, type StoreRole } from "@/lib/supabase/auth";

const LOW_STOCK_AT = 5;

// `roles` mirrors the access rules in src/lib/supabase/proxy.ts, so staff only see links they can open.
const MANAGERS: StoreRole[] = ["owner", "manager"];

const quickActions: Array<{ title: Text; description: Text; href: string; roles?: StoreRole[] }> = [
  { title: text("Point of sale", "Kasir"), description: text("Run the counter and process transactions.", "Jalankan kasir dan proses transaksi."), href: "/pos" },
  { title: text("Sales", "Penjualan"), description: text("Review completed orders and revenue.", "Tinjau pesanan selesai dan pendapatan."), href: "/sales" },
  { title: text("Analytics", "Analitik"), description: text("Compare revenue, payment mix, and top receipts.", "Bandingkan pendapatan, metode bayar, dan struk teratas."), href: "/analytics" },
  { title: text("Catalog", "Katalog"), description: text("Manage products and what the POS sells.", "Kelola produk yang dijual di kasir."), href: "/catalog", roles: MANAGERS },
  { title: text("Inventory", "Stok"), description: text("Review stock levels and adjustments.", "Tinjau jumlah stok dan penyesuaiannya."), href: "/inventory", roles: MANAGERS },
  { title: text("Production", "Produksi"), description: text("Plan batches and track production costs.", "Rencanakan batch dan pantau biaya produksi."), href: "/production", roles: MANAGERS },
];

type LoadState = "loading" | "ready" | "error";

export default function Home() {
  const { formatMoney, formatDate, paymentLabel, t, tx } = useLocale();
  const [recentSales, setRecentSales] = useState<SaleRecord[]>([]);
  const [productCount, setProductCount] = useState(0);
  const [lowStockCount, setLowStockCount] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [role, setRole] = useState<StoreRole | null>(null);
  const [errorMessage, setErrorMessage] = useState<Text>(text(""));

  useEffect(() => {
    let active = true;

    async function loadDashboard() {
      try {
        const [sales, catalog] = await Promise.all([getRecentSales(), refreshCatalog()]);
        if (!active) return;

        setRecentSales(sales.slice(0, 5));
        setProductCount(catalog.length);
        setLowStockCount(catalog.filter((product) => product.stock <= LOW_STOCK_AT).length);
        setLoadState("ready");
      } catch (error) {
        if (!active) return;
        setErrorMessage(error instanceof Error ? text(error.message) : text("Could not load store data.", "Gagal memuat data toko."));
        setLoadState("error");
      }
    }

    void loadDashboard();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    getCurrentUserRole().then((found) => { if (active) setRole(found); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const visibleActions = quickActions.filter((action) => !action.roles || (role !== null && action.roles.includes(role)));

  const revenue = useMemo(() => recentSales.reduce((sum, sale) => sum + sale.total, 0), [recentSales]);
  const averageTicket = recentSales.length > 0 ? revenue / recentSales.length : 0;

  const stats = [
    { label: t("Revenue", "Pendapatan"), value: formatMoney(revenue), note: t(`Last ${recentSales.length} sales`, `${recentSales.length} penjualan terakhir`) },
    { label: t("Average ticket", "Rata-rata transaksi"), value: formatMoney(averageTicket), note: t("Per transaction", "Per transaksi") },
    { label: t("Products", "Produk"), value: String(productCount), note: t("In the catalog", "Di katalog") },
    { label: t("Low stock", "Stok menipis"), value: String(lowStockCount), note: t(`At or below ${LOW_STOCK_AT} units`, `${LOW_STOCK_AT} unit atau kurang`), alert: lowStockCount > 0 },
  ];

  return (
    <main className="min-h-full min-w-0 flex-1 text-ink">
      <AppNav
        title={t("Dashboard", "Dasbor")}
        subtitle={t("Sales, stock, and production in one place", "Penjualan, stok, dan produksi dalam satu tempat")}
        right={
          <span className={`pill ${loadState === "error" ? "bg-danger-soft text-brand-strong" : "bg-success-soft text-success"}`}>
            <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
            {loadState === "loading" ? t("Loading store data", "Memuat data toko") : loadState === "ready" ? t("Store snapshot updated", "Ringkasan toko diperbarui") : t("Store data unavailable", "Data toko tidak tersedia")}
          </span>
        }
      />

      <div className="mx-auto max-w-7xl space-y-6 p-5 sm:p-8 lg:p-10">
        {loadState === "error" ? <p className="break-words rounded-2xl border border-danger-line bg-danger-soft/80 px-4 py-3 text-sm text-brand-strong" role="alert">{tx(errorMessage)}</p> : null}

        <section aria-label={t("Store snapshot", "Ringkasan toko")} className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {stats.map((stat) => (
            <div className="surface p-5" key={stat.label}>
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-subtle">{stat.label}</p>
              <p className={`mt-3 truncate text-3xl font-semibold tracking-tight ${stat.alert ? "text-brand-strong" : ""}`}>{stat.value}</p>
              <p className="mt-1.5 text-sm text-muted">{stat.note}</p>
            </div>
          ))}
        </section>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,0.7fr)]">
          <section className="surface p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-4">
              <h2 className="text-lg font-semibold">{t("Recent sales", "Penjualan terbaru")}</h2>
              <Link className="text-sm font-medium text-brand-strong hover:text-ink" href="/sales">{t("View all", "Lihat semua")}</Link>
            </div>

            <div className="inset-panel overflow-hidden">
              <div className="grid grid-cols-[1fr_90px_110px] border-b border-ink/10 bg-white/40 px-4 py-3 text-[11px] font-bold uppercase tracking-[0.16em] text-muted">
                <span>{t("Receipt", "Struk")}</span>
                <span>{t("Method", "Metode")}</span>
                <span className="text-right">Total</span>
              </div>

              {recentSales.length === 0 ? (
                <p className="p-6 text-sm text-muted">{loadState === "loading" ? t("Loading sales...", "Memuat penjualan...") : t("No sales tied to this store yet.", "Belum ada penjualan di toko ini.")}</p>
              ) : (
                recentSales.map((sale) => (
                  <Link className="grid grid-cols-[1fr_90px_110px] items-center border-b border-ink/10 px-4 py-3.5 transition last:border-0 hover:bg-white/70" href={`/sales/${sale.id}`} key={sale.id}>
                    <div className="min-w-0">
                      <p className="truncate font-mono text-xs text-muted">{sale.id}</p>
                      <p className="mt-1 text-sm">{formatDate(sale.createdAt, { dateStyle: "medium" })}</p>
                    </div>
                    <span className="text-sm text-muted">{paymentLabel(sale.paymentMethod)}</span>
                    <span className="text-right font-semibold">{formatMoney(sale.total)}</span>
                  </Link>
                ))
              )}
            </div>
          </section>

          <section className="surface p-5 sm:p-6">
            <h2 className="mb-4 text-lg font-semibold">{t("Quick access", "Akses cepat")}</h2>
            <ul className="space-y-2">
              {visibleActions.map((action) => (
                <li key={action.href}>
                  <Link className="inset-panel group flex items-center justify-between gap-3 px-4 py-3 transition hover:bg-white/80" href={action.href}>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{tx(action.title)}</span>
                      <span className="mt-0.5 block truncate text-xs text-muted">{tx(action.description)}</span>
                    </span>
                    <span aria-hidden="true" className="text-subtle transition group-hover:translate-x-0.5 group-hover:text-brand-strong">→</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </main>
  );
}
