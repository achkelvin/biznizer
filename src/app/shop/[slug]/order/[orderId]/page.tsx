"use client";

// What a customer sees after ordering: the order, where it is, and a WhatsApp message to the
// shop. The link holds a random order id only the customer was given.

import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";

import { LanguageSwitch } from "@/components/locale-controls";
import { text, useLocale, type Text } from "@/lib/locale";
import { getPublicOrder, onlineTotals, rupiah, type OnlineOrderStatus, type PublicOrder } from "@/lib/online-store/repository";
import { whatsappLink } from "@/lib/whatsapp";

const STEPS: OnlineOrderStatus[] = ["new", "accepted", "completed"];

export default function OrderStatusPage({ params }: { params: Promise<{ slug: string; orderId: string }> }) {
  const { slug, orderId } = use(params);
  const { formatDate, t, tx } = useLocale();
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [problem, setProblem] = useState<Text | null>(null);

  const load = useCallback(async () => {
    try {
      const row = await getPublicOrder(orderId);
      setOrder(row);
      setProblem(null);
      if (row) document.title = `${row.number} · ${row.shopName}`;
    } catch (error) {
      setProblem(error instanceof Error ? text(error.message) : text("Could not load the order.", "Gagal memuat pesanan."));
    } finally {
      setLoaded(true);
    }
  }, [orderId]);

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    // While the shop is still working on it, look again every 20 seconds.
    const again = window.setInterval(() => void load(), 20000);
    return () => { window.clearTimeout(first); window.clearInterval(again); };
  }, [load]);

  const header = (
    <header className="border-b border-ink/10 bg-white/60 backdrop-blur">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <Link className="text-lg font-semibold text-ink hover:underline" href={`/shop/${slug}`}>{order?.shopName ?? t("Back to the shop", "Kembali ke toko")}</Link>
        <div className="w-56"><LanguageSwitch /></div>
      </div>
    </header>
  );

  if (!loaded) return <main className="min-h-screen text-ink">{header}<p className="mx-auto max-w-3xl px-4 py-10 text-sm text-muted sm:px-6">{t("Loading your order...", "Memuat pesanan Anda...")}</p></main>;

  if (!order) {
    return (
      <main className="min-h-screen text-ink">
        {header}
        <div className="mx-auto max-w-xl px-4 py-16 text-center sm:px-6">
          <h1 className="text-2xl font-semibold">{t("Order not found", "Pesanan tidak ditemukan")}</h1>
          <p className="mt-3 text-sm text-muted">{problem ? tx(problem) : t("Check the link, or go back to the shop.", "Periksa tautannya, atau kembali ke toko.")}</p>
          <Link className="secondary-btn mt-6 inline-block px-4 py-2 text-sm" href={`/shop/${slug}`}>{t("Back to the shop", "Kembali ke toko")}</Link>
        </div>
      </main>
    );
  }

  const totals = onlineTotals(order.itemsTotal, order.taxPct, order.roundingStep, order.deliveryFee);
  const cancelled = order.status === "cancelled";
  const stepIndex = STEPS.indexOf(order.status);
  const stepLabel = (step: OnlineOrderStatus) => {
    if (step === "new") return t("Sent to the shop", "Terkirim ke toko");
    if (step === "accepted") return t("Confirmed", "Dikonfirmasi");
    return order.fulfilment === "delivery" ? t("Delivered", "Terkirim") : t("Picked up", "Sudah diambil");
  };
  const headline = cancelled
    ? t("The shop could not take this order", "Toko tidak bisa menerima pesanan ini")
    : order.status === "new"
      ? t("Thank you! Your order is with the shop", "Terima kasih! Pesanan Anda sudah diterima toko")
      : order.status === "accepted"
        ? t("The shop has confirmed your order", "Toko sudah mengonfirmasi pesanan Anda")
        : t("All done. Enjoy!", "Selesai. Selamat menikmati!");
  const message = t(
    `Hi ${order.shopName}, I placed order ${order.number} (${order.items.map((item) => `${item.quantity}x ${item.name}`).join(", ")}, ${rupiah(totals.total)}). My name is ${order.customerName}.`,
    `Halo ${order.shopName}, saya sudah memesan ${order.number} (${order.items.map((item) => `${item.quantity}x ${item.name}`).join(", ")}, ${rupiah(totals.total)}). Nama saya ${order.customerName}.`,
  );

  return (
    <main className="min-h-screen pb-10 text-ink">
      {header}
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-6 sm:px-6">
        <section className="surface p-5 sm:p-6">
          <p className="text-sm text-muted">{t(`Order ${order.number}`, `Pesanan ${order.number}`)} · {formatDate(order.createdAt, { dateStyle: "medium", timeStyle: "short" })}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{headline}</h1>
          {cancelled ? (
            <p className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-sm text-brand-strong">{order.cancelReason ? t(`The shop said: ${order.cancelReason}`, `Pesan dari toko: ${order.cancelReason}`) : t("Contact the shop to find out more.", "Hubungi toko untuk informasi lebih lanjut.")}</p>
          ) : (
            <ol className="mt-5 grid grid-cols-3 gap-2" aria-label={t("Order progress", "Status pesanan")}>
              {STEPS.map((step, index) => {
                const done = index <= stepIndex;
                return (
                  <li aria-current={index === stepIndex ? "step" : undefined} className="flex flex-col items-center gap-2 text-center" key={step}>
                    <span className={`flex h-8 w-8 items-center justify-center rounded-full border text-sm font-semibold ${done ? "border-brand bg-brand text-white" : "border-ink/30 bg-white text-muted"}`}>{done ? "✓" : index + 1}</span>
                    <span className={`text-xs ${done ? "font-semibold text-ink" : "text-muted"}`}>{stepLabel(step)}</span>
                  </li>
                );
              })}
            </ol>
          )}
          {order.whatsapp ? (
            <a className="primary-btn mt-6 block w-full py-3 text-center text-sm" href={whatsappLink(order.whatsapp, message)} rel="noopener noreferrer" target="_blank">{order.status === "new" ? t("Send the order to the shop on WhatsApp", "Kirim pesanan ke toko lewat WhatsApp") : t("Message the shop on WhatsApp", "Hubungi toko lewat WhatsApp")}</a>
          ) : null}
          {order.status === "new" ? <p className="mt-2 text-center text-xs text-muted">{t("This page updates by itself when the shop confirms.", "Halaman ini diperbarui sendiri saat toko mengonfirmasi.")}</p> : null}
        </section>

        <section className="surface p-5 sm:p-6">
          <h2 className="text-lg font-semibold">{order.fulfilment === "delivery" ? t("To be delivered", "Akan dikirim") : t("To pick up at the shop", "Diambil di toko")}</h2>
          <ul className="mt-3 divide-y divide-ink/10 text-sm">
            {order.items.map((item, index) => (
              <li className="flex justify-between gap-3 py-2.5" key={`${item.name}-${index}`}>
                <span>{item.quantity} × {item.name}{item.promoName ? <span className="ml-1 text-xs font-semibold text-success">{item.promoName}</span> : null}</span>
                <span className={`font-semibold ${item.unitPrice === 0 ? "text-success" : ""}`}>{item.unitPrice === 0 ? t("Free", "Gratis") : rupiah(item.quantity * item.unitPrice)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-3 space-y-1 border-t border-ink/10 pt-3 text-sm">
            {totals.tax ? <div className="flex justify-between"><dt className="text-muted">{t(`Tax ${order.taxPct}%`, `Pajak ${order.taxPct}%`)}</dt><dd>{rupiah(totals.tax)}</dd></div> : null}
            {totals.rounding ? <div className="flex justify-between"><dt className="text-muted">{t("Rounding", "Pembulatan")}</dt><dd>{rupiah(totals.rounding)}</dd></div> : null}
            {totals.deliveryFee ? <div className="flex justify-between"><dt className="text-muted">{t("Delivery", "Ongkir")}</dt><dd>{rupiah(totals.deliveryFee)}</dd></div> : null}
            <div className="flex justify-between text-base font-semibold"><dt>{t("Total", "Total")}</dt><dd>{rupiah(totals.total)}</dd></div>
          </dl>
          {order.fulfilment === "delivery" && !order.deliveryFee ? <p className="mt-2 text-xs text-muted">{t("Delivery cost, if any, is agreed with the shop.", "Ongkos kirim, jika ada, disepakati dengan toko.")}</p> : null}
          {order.instructions && !cancelled ? <p className="mt-4 whitespace-pre-line rounded-xl bg-brand-soft/60 px-3 py-2 text-xs leading-5 text-ink">{order.instructions}</p> : null}
        </section>

        <Link className="secondary-btn block w-full py-3 text-center text-sm" href={`/shop/${slug}`}>{t("Back to the shop", "Kembali ke toko")}</Link>
      </div>
    </main>
  );
}
