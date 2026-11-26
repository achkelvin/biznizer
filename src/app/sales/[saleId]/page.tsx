"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";

import { getSaleDetail, type SaleDetail } from "@/lib/sales/history";
import { AppNav } from "@/components/top-nav";
import { text, useLocale, type Text } from "@/lib/locale";

export default function SaleDetailPage({ params }: { params: Promise<{ saleId: string }> }) {
  const { saleId } = use(params);
  const { formatMoney, formatDate, paymentLabel, t, tx } = useLocale();
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [status, setStatus] = useState<Text>(text("Loading receipt...", "Memuat struk..."));

  useEffect(() => {
    const task = window.setTimeout(() => {
      void getSaleDetail(saleId).then((record) => {
        setSale(record);
        setStatus(record ? text("Completed sale", "Penjualan selesai") : text("Sale not found", "Penjualan tidak ditemukan"));
      }).catch((error: unknown) => setStatus(error instanceof Error ? text(error.message) : text("Could not load sale.", "Gagal memuat penjualan.")));
    }, 0);
    return () => window.clearTimeout(task);
  }, [saleId]);


  return <main className="min-h-full min-w-0 flex-1 text-ink"><AppNav title={t("Sale receipt", "Struk penjualan")} right={<Link className="nav-link" href="/sales">← {t("Sales history", "Riwayat penjualan")}</Link>} /><div className="mx-auto max-w-2xl p-6 sm:p-10">{sale ? <section className="surface p-6 sm:p-10"><div className="flex items-start justify-between border-b border-ink/10 pb-6"><div><p className="text-sm text-muted">{t("Completed sale", "Penjualan selesai")}</p><p className="mt-2 font-mono text-xs text-muted">{sale.id}</p></div><p className="text-right text-sm text-muted">{formatDate(sale.createdAt)}<br /><span>{t("Paid by", "Dibayar dengan")} {paymentLabel(sale.paymentMethod)}</span>{sale.customerName ? <><br /><span>{t("Customer", "Pelanggan")}: {sale.customerName}</span></> : null}</p></div><div className="py-5">{sale.items.map((item, index) => <div className="flex justify-between border-b border-ink/10 py-3 text-sm" key={`${item.productId}-${index}`}><div><p className="font-semibold">{item.productName}</p><p className="text-muted">{item.quantity} x {formatMoney(item.unitPrice)}</p></div><span>{formatMoney(item.quantity * item.unitPrice)}</span></div>)}</div>{sale.discount ? <div className="space-y-1 pb-3 text-sm text-muted"><div className="flex justify-between"><span>{t("Subtotal", "Subtotal")}</span><span>{formatMoney(sale.total + sale.discount)}</span></div><div className="flex justify-between text-success"><span>{t("Member discount", "Diskon member")}</span><span>−{formatMoney(sale.discount)}</span></div></div> : null}<div className="flex justify-between border-t border-ink/10 pt-5 text-xl font-semibold"><span>Total</span><span>{formatMoney(sale.total)}</span></div></section> : <p className="text-sm text-muted">{tx(status)}</p>}</div></main>;
}